const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "deobfuscated");
const INPUT_FILES = [
  "game.js",
  "subContext.js",
  path.join("subpackages", "internal", "game.js"),
  path.join("subpackages", "main", "game.js"),
];

function readFile(filePath) {
  return fs.readFileSync(path.join(ROOT, filePath), "utf8");
}

function writeFile(filePath, content) {
  const outPath = path.join(OUT_DIR, filePath);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, content, "utf8");
}

function isWhitespace(char) {
  return /\s/.test(char);
}

function skipWhitespace(source, index) {
  while (index < source.length && isWhitespace(source[index])) {
    index += 1;
  }
  return index;
}

function readQuoted(source, index) {
  const quote = source[index];
  let i = index + 1;
  let escaped = false;
  while (i < source.length) {
    const char = source[i];
    if (escaped) {
      escaped = false;
      i += 1;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      i += 1;
      continue;
    }
    if (char === quote) {
      return i + 1;
    }
    i += 1;
  }
  throw new Error(`Unterminated string at ${index}`);
}

function readTemplate(source, index) {
  let i = index + 1;
  let escaped = false;
  while (i < source.length) {
    const char = source[i];
    if (escaped) {
      escaped = false;
      i += 1;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      i += 1;
      continue;
    }
    if (char === "`") {
      return i + 1;
    }
    if (char === "$" && source[i + 1] === "{") {
      i = readBalanced(source, i + 1, "{", "}").end;
      continue;
    }
    i += 1;
  }
  throw new Error(`Unterminated template literal at ${index}`);
}

function skipLineComment(source, index) {
  let i = index + 2;
  while (i < source.length && source[i] !== "\n") {
    i += 1;
  }
  return i;
}

function skipBlockComment(source, index) {
  let i = index + 2;
  while (i < source.length) {
    if (source[i] === "*" && source[i + 1] === "/") {
      return i + 2;
    }
    i += 1;
  }
  throw new Error(`Unterminated block comment at ${index}`);
}

function readBalanced(source, index, openChar, closeChar) {
  if (source[index] !== openChar) {
    throw new Error(`Expected ${openChar} at ${index}`);
  }
  let depth = 0;
  let i = index;
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "'" || char === '"') {
      i = readQuoted(source, i);
      continue;
    }
    if (char === "`") {
      i = readTemplate(source, i);
      continue;
    }
    if (char === "/" && next === "/") {
      i = skipLineComment(source, i);
      continue;
    }
    if (char === "/" && next === "*") {
      i = skipBlockComment(source, i);
      continue;
    }
    if (char === openChar) {
      depth += 1;
    } else if (char === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return {
          start: index,
          end: i + 1,
          text: source.slice(index, i + 1),
        };
      }
    }
    i += 1;
  }
  throw new Error(`Unterminated ${openChar}${closeChar} block at ${index}`);
}

function splitTopLevelArgs(innerText) {
  const args = [];
  let start = 0;
  let i = 0;
  let round = 0;
  let square = 0;
  let curly = 0;
  while (i < innerText.length) {
    const char = innerText[i];
    const next = innerText[i + 1];
    if (char === "'" || char === '"') {
      i = readQuoted(innerText, i);
      continue;
    }
    if (char === "`") {
      i = readTemplate(innerText, i);
      continue;
    }
    if (char === "/" && next === "/") {
      i = skipLineComment(innerText, i);
      continue;
    }
    if (char === "/" && next === "*") {
      i = skipBlockComment(innerText, i);
      continue;
    }
    if (char === "(") {
      round += 1;
    } else if (char === ")") {
      round -= 1;
    } else if (char === "[") {
      square += 1;
    } else if (char === "]") {
      square -= 1;
    } else if (char === "{") {
      curly += 1;
    } else if (char === "}") {
      curly -= 1;
    } else if (char === "," && round === 0 && square === 0 && curly === 0) {
      args.push(innerText.slice(start, i).trim());
      start = i + 1;
    }
    i += 1;
  }
  const tail = innerText.slice(start).trim();
  if (tail) {
    args.push(tail);
  }
  return args;
}

function extractFunctionAssignment(source, functionName) {
  const marker = `globalThis.${functionName} = function () {`;
  const start = source.indexOf(marker);
  if (start === -1) {
    return null;
  }
  const openBrace = source.indexOf("{", start);
  const body = readBalanced(source, openBrace, "{", "}");
  let end = skipWhitespace(source, body.end);
  if (source.slice(end, end + 4) === "();;") {
    end += 4;
  } else if (source.slice(end, end + 3) === "();") {
    end += 3;
  }
  return source.slice(start, end);
}

function findAceCallFunctionName(source) {
  const match = source.match(
    /globalThis\.(_.{0,8}7716)\s*=\s*function\s*\(\)\s*\{/u,
  );
  return match ? match[1] : null;
}

function parseAceInvocation(source, startIndex, functionName) {
  const prefix = `globalThis.${functionName}`;
  if (!source.startsWith(prefix, startIndex)) {
    return null;
  }

  let index = startIndex + prefix.length;
  index = skipWhitespace(source, index);
  if (source[index] !== "(") {
    return null;
  }
  const call1 = readBalanced(source, index, "(", ")");
  index = skipWhitespace(source, call1.end);
  if (source[index] !== "(") {
    return null;
  }
  const call2 = readBalanced(source, index, "(", ")");
  index = skipWhitespace(source, call2.end);
  if (source[index] !== "(") {
    return null;
  }
  const call3 = readBalanced(source, index, "(", ")");
  index = skipWhitespace(source, call3.end);
  if (source[index] === ";") {
    index += 1;
  }

  return {
    start: startIndex,
    end: index,
    text: source.slice(startIndex, index),
    args1: splitTopLevelArgs(call1.text.slice(1, -1)),
    args2: splitTopLevelArgs(call2.text.slice(1, -1)),
    args3: splitTopLevelArgs(call3.text.slice(1, -1)),
  };
}

function evaluateSimpleExpression(expression) {
  return vm.runInNewContext(expression, {});
}

function makeDecoderRunner(source) {
  let functionName = findAceCallFunctionName(source);
  let assignment = functionName
    ? extractFunctionAssignment(source, functionName)
    : null;

  if (!assignment) {
    const bootstrapSource = readFile("game.js");
    functionName = findAceCallFunctionName(bootstrapSource);
    assignment = functionName
      ? extractFunctionAssignment(bootstrapSource, functionName)
      : null;
  }

  if (!functionName || !assignment) {
    return null;
  }

  const context = {
    console,
    Int8Array,
    _typeof2: (value) => typeof value,
    _readOnlyError2: (name) => {
      throw new Error(`readOnly ${name}`);
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(assignment, context);

  return {
    functionName,
    run(encoded, flag, args) {
      return context.globalThis[functionName](encoded, flag)(...args);
    },
  };
}

function buildSimpleReplacement(invocation, decoderRunner, asExpression) {
  if (invocation.args1.length < 2 || invocation.args2.length < 5) {
    return null;
  }

  const encodedLiteral = invocation.args1[0];
  const flagLiteral = invocation.args1[1];
  const scopeLiteral = invocation.args2[2];
  const arg0Literal = invocation.args2[0];
  const arg1Literal = invocation.args2[1];
  const arg3Literal = invocation.args2[3];
  const arg4Literal = invocation.args2[4];
  const finalCallArgs = invocation.args3.join("").trim();

  if (finalCallArgs !== "") {
    return null;
  }

  const keys = [...scopeLiteral.matchAll(/get\s+([A-Za-z0-9_$]+)/g)].map(
    (match) => match[1],
  );
  if (keys.length === 0) {
    return null;
  }

  const state = Object.create(null);
  const scope = {};
  const statements = [];

  for (const key of keys) {
    state[key] = key;
    Object.defineProperty(scope, key, {
      configurable: true,
      enumerable: true,
      get() {
        return state[key];
      },
      set(value) {
        if (typeof value !== "string") {
          throw new Error(`Unsupported non-string symbolic value for ${key}`);
        }
        statements.push(`${key} = ${value}`);
        state[key] = key;
      },
    });
  }

  const args = [
    evaluateSimpleExpression(arg0Literal),
    evaluateSimpleExpression(arg1Literal),
    scope,
    evaluateSimpleExpression(arg3Literal),
    evaluateSimpleExpression(arg4Literal),
  ];

  const encoded = JSON.parse(encodedLiteral);
  const flag = evaluateSimpleExpression(flagLiteral);

  const executor = decoderRunner.run(encoded, flag, args);
  executor();

  if (statements.length === 0) {
    return null;
  }

  if (asExpression) {
    return `(/* deobfuscated _Аce_7716 alias block */ ${statements.join(", ")}, void 0)`;
  }

  return [
    "/* deobfuscated _Аce_7716 alias block */",
    ...statements.map((item) => `${item};`),
  ].join("\n");
}

function deobfuscateSource(source) {
  const decoderRunner = makeDecoderRunner(source);
  if (!decoderRunner) {
    return { content: source, stats: { total: 0, replaced: 0, skipped: 0 } };
  }

  const { functionName } = decoderRunner;
  const prefix = `globalThis.${functionName}`;
  let cursor = 0;
  let output = "";
  let total = 0;
  let replaced = 0;
  let skipped = 0;

  while (true) {
    const start = source.indexOf(prefix, cursor);
    if (start === -1) {
      output += source.slice(cursor);
      break;
    }

    const beforeChar = start > 0 ? source[start - 1] : "";
    if (beforeChar === "=") {
      output += source.slice(cursor, start + prefix.length);
      cursor = start + prefix.length;
      continue;
    }

    const invocation = parseAceInvocation(source, start, functionName);
    if (!invocation) {
      output += source.slice(cursor, start + prefix.length);
      cursor = start + prefix.length;
      continue;
    }

    total += 1;
    output += source.slice(cursor, start);

    try {
      const nextNonSpaceIndex = skipWhitespace(source, invocation.end);
      const replacement = buildSimpleReplacement(
        invocation,
        decoderRunner,
        source[nextNonSpaceIndex] === ",",
      );
      if (replacement) {
        output += replacement;
        replaced += 1;
      } else {
        output += invocation.text;
        skipped += 1;
      }
    } catch (error) {
      output += invocation.text;
      skipped += 1;
    }

    cursor = invocation.end;
  }

  return {
    content: output,
    stats: { total, replaced, skipped },
  };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveAlias(name, directMap, aliasMap, visiting = new Set()) {
  if (directMap.has(name)) {
    return directMap.get(name);
  }
  if (!aliasMap.has(name) || visiting.has(name)) {
    return null;
  }
  visiting.add(name);
  const resolved = resolveAlias(
    aliasMap.get(name),
    directMap,
    aliasMap,
    visiting,
  );
  visiting.delete(name);
  return resolved;
}

function simplifyMainSubpackageSource(source) {
  const systemIndex = source.indexOf("System[");
  if (systemIndex === -1) {
    return source;
  }

  const prefix = source.slice(0, systemIndex);
  const directCallMap = new Map();
  const aliasMap = new Map();

  for (const match of prefix.matchAll(
    /\b([A-Za-z_$][\w$]*)\s*=\s*\(\)\s*=>\s*([A-Za-z_$][\w$]*)/g,
  )) {
    directCallMap.set(match[1], match[2]);
  }

  for (const match of prefix.matchAll(
    /\b([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\b/g,
  )) {
    aliasMap.set(match[1], match[2]);
  }

  let output = source;
  for (const name of new Set([...directCallMap.keys(), ...aliasMap.keys()])) {
    const resolved = resolveAlias(name, directCallMap, aliasMap);
    if (!resolved) {
      continue;
    }
    output = output.replace(
      new RegExp(`\\b${escapeRegExp(name)}\\(\\)`, "g"),
      resolved,
    );
  }

  const stringRoots = [
    ...prefix.matchAll(
      /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*[^;]*_Аce_9d59\([^;]*_Аce_47b1\(/g,
    ),
  ].map((match) => match[1]);

  for (const stringRoot of stringRoots) {
    const directStringMap = new Map([[stringRoot, stringRoot]]);
    const aliases = new Set([stringRoot]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [lhs, rhs] of aliasMap.entries()) {
        if (aliases.has(rhs) && !aliases.has(lhs)) {
          aliases.add(lhs);
          directStringMap.set(lhs, stringRoot);
          changed = true;
        }
      }
    }
    for (const alias of aliases) {
      if (alias === stringRoot) {
        continue;
      }
      output = output.replace(
        new RegExp(`\\b${escapeRegExp(alias)}\\s*\\[`, "g"),
        `${stringRoot}[`,
      );
    }
  }

  output = output.replace(
    /new\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\(/g,
    "new $1(",
  );

  if (stringRoots.length > 0) {
    const primaryRoot = stringRoots[0];
    output = output.replace(
      new RegExp(`\\bvar\\s+${escapeRegExp(primaryRoot)}\\s*=`, "g"),
      "var STRINGS =",
    );
    output = output.replace(
      new RegExp(`\\b${escapeRegExp(primaryRoot)}\\s*\\[`, "g"),
      "STRINGS[",
    );
    output = output.replace(
      new RegExp(`\\b${escapeRegExp(primaryRoot)}\\b`, "g"),
      "STRINGS",
    );
  }

  output = output.replace(/System\s*\[\s*STRINGS\s*\[\s*10\s*\]\s*\]\s*\(/g, "System.register(");
  output = output.replace(
    /([A-Za-z_$][\w$]*)\s*\[\s*STRINGS\s*\[\s*28\s*\]\s*\]\s*=/g,
    "$1.setters =",
  );
  output = output.replace(
    /([A-Za-z_$][\w$]*)\s*\[\s*STRINGS\s*\[\s*27\s*\]\s*\]\s*=/g,
    "$1.execute =",
  );

  return output;
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const summary = [];
  for (const file of INPUT_FILES) {
    const source = readFile(file);
    const result = deobfuscateSource(source);
    const content =
      file === path.join("subpackages", "main", "game.js")
        ? simplifyMainSubpackageSource(result.content)
        : result.content;
    writeFile(file, content);
    summary.push({ file, ...result.stats });
  }

  for (const item of summary) {
    console.log(
      `${item.file}: total=${item.total}, replaced=${item.replaced}, skipped=${item.skipped}`,
    );
  }
}

main();
