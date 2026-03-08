const fs = require("fs");
const path = require("path");
const parser = require("@babel/parser");
const generate = require("@babel/generator").default;

const ROOT = process.cwd();
const DEFAULT_TARGETS = [
  path.join(ROOT, "deobfuscated", "subpackages", "main", "game.resolved.js"),
  path.join(ROOT, "deobfuscated", "subpackages", "main", "modules-resolved"),
];

function collectFiles(targetPath) {
  if (!fs.existsSync(targetPath)) {
    throw new Error(`Target does not exist: ${targetPath}`);
  }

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

function formatFile(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const ast = parseSource(source, filePath);
  const result = generate(
    ast,
    {
      comments: true,
      compact: false,
      concise: false,
      jsescOption: {
        minimal: true,
      },
      retainFunctionParens: false,
      retainLines: false,
    },
    source,
  );
  fs.writeFileSync(filePath, `${result.code}\n`, "utf8");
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

  for (const filePath of files) {
    formatFile(filePath);
    console.log(`formatted: ${path.relative(ROOT, filePath)}`);
  }

  console.log(`formatted files: ${files.length}`);
}

main();
