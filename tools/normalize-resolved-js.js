const fs = require("fs");
const path = require("path");

const ROOT = process.cwd();
const TARGETS = [
  path.join(ROOT, "deobfuscated", "subpackages", "main", "game.resolved.js"),
  path.join(ROOT, "deobfuscated", "subpackages", "main", "modules-resolved"),
];

const DOT_PROPERTY_PATTERN =
  /([A-Za-z_$][\w$]*|\)|\]|\})\s*\[\s*"([A-Za-z_$][\w$]*)"\s*\]/g;
const KEYWORD_GLUE_PATTERNS = [
  {
    pattern: /([A-Za-z_$][\w$.\])]*)instanceof(\s+[A-Za-z_$][\w$]*)/g,
    replacement: "$1 instanceof$2",
  },
  {
    pattern: /([A-Za-z_$][\w$.\])]*)in(\s+(?:this|[A-Z_$][\w$]*))/g,
    replacement: "$1 in$2",
  },
];

function normalizeSource(source) {
  let replacements = 0;
  let content = source;
  while (true) {
    let changed = 0;
    content = content.replace(DOT_PROPERTY_PATTERN, (_, left, right) => {
      changed += 1;
      return `${left}.${right}`;
    });
    replacements += changed;
    if (changed === 0) {
      break;
    }
  }

  for (const item of KEYWORD_GLUE_PATTERNS) {
    let changed = 0;
    content = content.replace(item.pattern, (...args) => {
      changed += 1;
      return args[0].replace(item.pattern, item.replacement);
    });
    replacements += changed;
  }

  return { content, replacements };
}

function normalizeFile(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const result = normalizeSource(source);
  fs.writeFileSync(filePath, result.content, "utf8");
  return result.replacements;
}

function main() {
  let totalFiles = 0;
  let totalReplacements = 0;

  for (const target of TARGETS) {
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(target)) {
        if (!name.endsWith(".js")) {
          continue;
        }
        totalReplacements += normalizeFile(path.join(target, name));
        totalFiles += 1;
      }
      continue;
    }

    totalReplacements += normalizeFile(target);
    totalFiles += 1;
  }

  console.log(`normalized files: ${totalFiles}`);
  console.log(`dot-property replacements: ${totalReplacements}`);
}

main();
