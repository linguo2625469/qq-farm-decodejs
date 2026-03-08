const fs = require("fs");
const path = require("path");

const ROOT = process.cwd();
const INPUT = path.join(ROOT, "deobfuscated", "subpackages", "main", "game.js");
const OUT_DIR = path.join(
  ROOT,
  "deobfuscated",
  "subpackages",
  "main",
  "modules",
);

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
  throw new Error(`Unterminated template at ${index}`);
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
        return { start: index, end: i + 1, text: source.slice(index, i + 1) };
      }
    }
    i += 1;
  }
  throw new Error(`Unterminated balanced block at ${index}`);
}

function splitTopLevelArgs(innerText) {
  const args = [];
  let start = 0;
  let round = 0;
  let square = 0;
  let curly = 0;
  for (let i = 0; i < innerText.length; i += 1) {
    const char = innerText[i];
    const next = innerText[i + 1];
    if (char === "'" || char === '"') {
      i = readQuoted(innerText, i) - 1;
      continue;
    }
    if (char === "`") {
      i = readTemplate(innerText, i) - 1;
      continue;
    }
    if (char === "/" && next === "/") {
      i = skipLineComment(innerText, i) - 1;
      continue;
    }
    if (char === "/" && next === "*") {
      i = skipBlockComment(innerText, i) - 1;
      continue;
    }
    if (char === "(") round += 1;
    else if (char === ")") round -= 1;
    else if (char === "[") square += 1;
    else if (char === "]") square -= 1;
    else if (char === "{") curly += 1;
    else if (char === "}") curly -= 1;
    else if (char === "," && round === 0 && square === 0 && curly === 0) {
      args.push(innerText.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(innerText.slice(start).trim());
  return args;
}

function sanitizeName(name) {
  return (
    name
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 80) || "module"
  );
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeRegisterModuleText(text) {
  let output = text;
  const callbackMatch = output.match(
    /^(System\.register\([\s\S]*?,\s*)(function\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{)([\s\S]*)(\)\s*)$/m,
  );

  if (callbackMatch) {
    const exportParam = callbackMatch[3];
    if (exportParam !== "exports") {
      output =
        callbackMatch[1] +
        callbackMatch[2].replace(
          new RegExp(`\\b${escapeRegExp(exportParam)}\\b`),
          "exports",
        ) +
        callbackMatch[4].replace(
          new RegExp(`\\b${escapeRegExp(exportParam)}\\s*\\(`, "g"),
          "exports(",
        ) +
        callbackMatch[5];
    }
  }

  output = output.replace(
    /var([\s\S]*?),\s*([A-Za-z_$][\w$]*)\s*=\s*\{\};\s*return\s*\(\s*\(\2\.setters\s*=\s*([\s\S]*?)\)\s*,\s*\(\2\.execute\s*=\s*([\s\S]*?)\)\s*,\s*\2\s*\);/g,
    (_, varsPart, stateName, settersExpr, executeExpr) => {
      const varsText = `var${varsPart};`;
      return [
        varsText,
        "        return {",
        `          setters: ${settersExpr.trim()},`,
        `          execute: ${executeExpr.trim()},`,
        "        };",
      ].join("\n");
    },
  );

  return output;
}

function extractModules(source) {
  const modules = [];
  const marker = "System.register(";
  let cursor = 0;
  while (true) {
    const start = source.indexOf(marker, cursor);
    if (start === -1) {
      break;
    }
    const openParen = source.indexOf("(", start);
    const call = readBalanced(source, openParen, "(", ")");
    let end = call.end;
    while (end < source.length && /\s/.test(source[end])) {
      end += 1;
    }
    if (source[end] === ";") {
      end += 1;
    }
    const args = splitTopLevelArgs(call.text.slice(1, -1));
    modules.push({
      start,
      end,
      text: source.slice(start, end),
      nameExpr: args[0] || "unknown",
      depsExpr: args[1] || "[]",
    });
    cursor = end;
  }
  return modules;
}

function main() {
  const source = fs.readFileSync(INPUT, "utf8");
  const modules = extractModules(source);
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const manifest = [];
  for (let i = 0; i < modules.length; i += 1) {
    const item = modules[i];
    const baseName = `${String(i + 1).padStart(3, "0")}_${sanitizeName(item.nameExpr)}.js`;
    const outPath = path.join(OUT_DIR, baseName);
    const normalizedText = normalizeRegisterModuleText(item.text);
    const depsComment = item.depsExpr
      .split(/\r?\n/)
      .map((line, index) =>
        index === 0 ? `// depsExpr: ${line}` : `// ${line}`,
      )
      .join("\n");
    const header =
      `// Module ${i + 1}\n` +
      `// nameExpr: ${item.nameExpr}\n` +
      `${depsComment}\n\n`;
    fs.writeFileSync(outPath, header + normalizedText + "\n", "utf8");
    manifest.push(`${baseName} | ${item.nameExpr} | ${item.depsExpr}`);
  }

  fs.writeFileSync(
    path.join(OUT_DIR, "_manifest.txt"),
    manifest.join("\n") + "\n",
    "utf8",
  );

  console.log(`extracted ${modules.length} modules to ${OUT_DIR}`);
}

main();
