const fs = require("fs");
const path = require("path");
const parser = require("@babel/parser");
const traverse = require("@babel/traverse").default;
const t = require("@babel/types");
const generate = require("@babel/generator").default;

const ROOT = process.cwd();
const DEFAULT_TARGETS = [
  path.join(ROOT, "deobfuscated", "subpackages", "main", "game.resolved.js"),
  path.join(ROOT, "deobfuscated", "subpackages", "main", "modules-resolved"),
];

function collectFiles(targetPath) {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    return [targetPath];
  }

  const files = [];
  for (const name of fs.readdirSync(targetPath)) {
    const fullPath = path.join(targetPath, name);
    const childStat = fs.statSync(fullPath);
    if (childStat.isDirectory()) {
      files.push(...collectFiles(fullPath));
      continue;
    }
    if (name.endsWith(".js")) {
      files.push(fullPath);
    }
  }
  return files;
}

function parseSource(source, filename) {
  return parser.parse(source, {
    sourceType: "unambiguous",
    allowReturnOutsideFunction: true,
    errorRecovery: false,
    plugins: [
      "asyncGenerators",
      "classProperties",
      "classPrivateProperties",
      "classPrivateMethods",
      "dynamicImport",
      "objectRestSpread",
      "optionalCatchBinding",
      "optionalChaining",
      "nullishCoalescingOperator",
      "numericSeparator",
      "logicalAssignment",
      "topLevelAwait",
    ],
    sourceFilename: filename,
  });
}

function sanitizePart(value) {
  let text = String(value || "")
    .replace(/^chunks:\/\/\/_virtual\//, "")
    .replace(/^\.\/+/, "")
    .replace(/\.(?:js|ts|mjs)$/, "")
    .replace(/[^A-Za-z0-9_$]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!text) {
    text = "value";
  }
  if (/^\d/.test(text)) {
    text = `_${text}`;
  }
  return text;
}

function isLikelyMinifiedName(name) {
  return (
    name.length <= 2 ||
    /^M\d+$/.test(name) ||
    /^[A-Za-z]\d+$/.test(name) ||
    /^[A-Z]$/.test(name) ||
    /^[a-z]$/.test(name)
  );
}

function getMemberPropertyName(node) {
  if (!t.isMemberExpression(node)) {
    return null;
  }
  if (t.isIdentifier(node.property) && !node.computed) {
    return node.property.name;
  }
  if (t.isStringLiteral(node.property)) {
    return node.property.value;
  }
  return null;
}

function chooseName(scope, oldName, baseName) {
  let name = sanitizePart(baseName);
  if (!t.isValidIdentifier(name)) {
    name = `ref_${name}`;
  }

  const oldBinding = scope.getBinding(oldName);
  if (!oldBinding) {
    return null;
  }

  if (name === oldName) {
    return null;
  }

  let suffix = 2;
  while (true) {
    const existing = scope.getBinding(name);
    if (!existing || existing.identifier === oldBinding.identifier) {
      return name;
    }
    name = `${sanitizePart(baseName)}_${suffix}`;
    suffix += 1;
  }
}

function collectSetterAssignments(expression, setterParamName, out) {
  if (!expression) {
    return;
  }

  if (t.isSequenceExpression(expression)) {
    for (const item of expression.expressions) {
      collectSetterAssignments(item, setterParamName, out);
    }
    return;
  }

  if (
    t.isAssignmentExpression(expression) &&
    expression.operator === "=" &&
    t.isIdentifier(expression.left) &&
    t.isMemberExpression(expression.right) &&
    t.isIdentifier(expression.right.object, { name: setterParamName })
  ) {
    const propertyName = getMemberPropertyName(expression.right);
    if (propertyName) {
      out.push({
        alias: expression.left.name,
        propertyName,
      });
    }
  }
}

function renameBinding(scope, oldName, desiredBaseName, stats) {
  if (!isLikelyMinifiedName(oldName)) {
    return;
  }

  const nextName = chooseName(scope, oldName, desiredBaseName);
  if (!nextName) {
    return;
  }

  scope.rename(oldName, nextName);
  stats.renamed += 1;
}

function processRegisterCallback(callbackPath, deps, stats) {
  const callbackScope = callbackPath.scope;

  callbackPath.traverse({
    AssignmentExpression(path) {
      if (!path.parentPath.isExpressionStatement()) {
        return;
      }

      const left = path.node.left;
      const right = path.node.right;
      if (
        !t.isMemberExpression(left) ||
        getMemberPropertyName(left) !== "setters" ||
        !t.isArrayExpression(right)
      ) {
        return;
      }

      right.elements.forEach((element, index) => {
        if (!t.isFunctionExpression(element) && !t.isArrowFunctionExpression(element)) {
          return;
        }
        if (element.params.length !== 1 || !t.isIdentifier(element.params[0])) {
          return;
        }

        const setterParamName = element.params[0].name;
        const depName = sanitizePart(deps[index] || `dep_${index}`);
        const assignments = [];

        if (t.isBlockStatement(element.body)) {
          for (const statement of element.body.body) {
            if (t.isExpressionStatement(statement)) {
              collectSetterAssignments(statement.expression, setterParamName, assignments);
            }
          }
        }

        for (const item of assignments) {
          const baseName =
            item.propertyName === "default"
              ? `${depName}_default`
              : `${depName}_${item.propertyName}`;
          renameBinding(callbackScope, item.alias, baseName, stats);
        }
      });
    },
  });

  callbackPath.traverse({
    VariableDeclarator(path) {
      if (!t.isIdentifier(path.node.id) || !t.isMemberExpression(path.node.init)) {
        return;
      }

      const objectNode = path.node.init.object;
      const propertyName = getMemberPropertyName(path.node.init);
      if (!t.isIdentifier(objectNode) || !propertyName) {
        return;
      }

      const objectName = sanitizePart(objectNode.name).replace(/^_+/, "") || "ref";
      const baseName = `${objectName}_${propertyName}`;
      renameBinding(path.scope, path.node.id.name, baseName, stats);
    },
    ExpressionStatement(path) {
      const expr = path.node.expression;
      if (!t.isCallExpression(expr) || !t.isMemberExpression(expr.callee)) {
        return;
      }
      if (!t.isIdentifier(expr.callee.property)) {
        return;
      }
      const methodName = expr.callee.property.name;
      if (methodName !== "push" && methodName !== "pop") {
        return;
      }
      if (
        !t.isMemberExpression(expr.callee.object) ||
        !t.isIdentifier(expr.callee.object.property, { name: "_RF" })
      ) {
        return;
      }
      path.remove();
      stats.removedRfCalls += 1;
    },
  });
}

function enhanceAst(ast, stats) {
  traverse(ast, {
    CallExpression(path) {
      if (
        !t.isMemberExpression(path.node.callee) ||
        !t.isIdentifier(path.node.callee.object, { name: "System" }) ||
        !t.isIdentifier(path.node.callee.property, { name: "register" })
      ) {
        return;
      }

      const depsNode = path.node.arguments[1];
      const callbackNode = path.node.arguments[2];
      if (!t.isArrayExpression(depsNode) || !t.isFunctionExpression(callbackNode)) {
        return;
      }

      const deps = depsNode.elements.map((item) =>
        t.isStringLiteral(item) ? item.value : "dep",
      );
      const callbackPath = path.get("arguments.2");
      processRegisterCallback(callbackPath, deps, stats);
    },
  });
}

function enhanceFile(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const ast = parseSource(source, filePath);
  const stats = {
    renamed: 0,
    removedRfCalls: 0,
  };

  enhanceAst(ast, stats);

  const result = generate(
    ast,
    {
      comments: true,
      compact: false,
      concise: false,
      jsescOption: {
        minimal: true,
      },
      retainLines: false,
    },
    source,
  );

  fs.writeFileSync(filePath, `${result.code}\n`, "utf8");
  return stats;
}

function main() {
  const inputTargets = process.argv.slice(2);
  const targets = inputTargets.length
    ? inputTargets.map((item) => path.resolve(ROOT, item))
    : DEFAULT_TARGETS;

  const files = [];
  for (const target of targets) {
    files.push(...collectFiles(target));
  }

  let totalRenamed = 0;
  let totalRemovedRfCalls = 0;

  for (const filePath of files) {
    const stats = enhanceFile(filePath);
    totalRenamed += stats.renamed;
    totalRemovedRfCalls += stats.removedRfCalls;
    console.log(
      `enhanced: ${path.relative(ROOT, filePath)} renamed=${stats.renamed} removedRfCalls=${stats.removedRfCalls}`,
    );
  }

  console.log(`enhanced files: ${files.length}`);
  console.log(`renamed aliases: ${totalRenamed}`);
  console.log(`removed _RF calls: ${totalRemovedRfCalls}`);
}

main();
