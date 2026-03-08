const fs = require("fs");
const path = require("path");

const ROOT = process.cwd();
const TARGETS = [
  path.join(ROOT, "deobfuscated", "subpackages", "main", "modules-resolved"),
  path.join(ROOT, "deobfuscated", "subpackages", "main", "game.resolved.js"),
];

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
        return {
          start: index,
          end: i + 1,
          text: source.slice(index, i + 1),
        };
      }
    }
    i += 1;
  }
  throw new Error(`Unterminated balanced block at ${index}`);
}

function splitTopLevel(text) {
  const parts = [];
  let start = 0;
  let round = 0;
  let square = 0;
  let curly = 0;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    if (char === "'" || char === '"') {
      i = readQuoted(text, i) - 1;
      continue;
    }
    if (char === "`") {
      i = readTemplate(text, i) - 1;
      continue;
    }
    if (char === "/" && next === "/") {
      i = skipLineComment(text, i) - 1;
      continue;
    }
    if (char === "/" && next === "*") {
      i = skipBlockComment(text, i) - 1;
      continue;
    }
    if (char === "(") round += 1;
    else if (char === ")") round -= 1;
    else if (char === "[") square += 1;
    else if (char === "]") square -= 1;
    else if (char === "{") curly += 1;
    else if (char === "}") curly -= 1;
    else if (char === "," && round === 0 && square === 0 && curly === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }

  const tail = text.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

function parseLiteral(expr) {
  const value = expr.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return { type: "literal", code: JSON.stringify(value.slice(1, -1)) };
  }
  if (/^(?:true|false|null)$/.test(value)) {
    return { type: "literal", code: value };
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    return { type: "literal", code: value };
  }
  return null;
}

function parseFunctionWrapper(expr) {
  const match = expr.match(
    /^function\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*\{\s*return\s+([\s\S]*?)\s*;\s*\}$/u,
  );
  if (!match) {
    return null;
  }

  const left = match[1];
  const right = match[2];
  const body = match[3].trim();
  const escapedLeft = left.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedRight = right.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  for (const operator of [
    "instanceof",
    "===",
    "!==",
    ">=",
    "<=",
    ">",
    "<",
    ">>",
    "<<",
    "\\+",
    "-",
    "\\*",
    "/",
    "%",
    "&&",
    "\\|\\|",
  ]) {
    const regex = new RegExp(
      `^${escapedLeft}\\s*${operator}\\s*${escapedRight}$`,
      "u",
    );
    if (regex.test(body)) {
      return {
        type: "binary",
        operator: operator.replace(/\\/g, ""),
      };
    }
  }

  return null;
}

function parseObjectLiteralMembers(text) {
  const members = new Map();
  for (const part of splitTopLevel(text)) {
    const match = part.match(/^([A-Za-z_$][\w$]*)\s*:\s*([\s\S]+)$/u);
    if (!match) {
      return null;
    }
    const key = match[1];
    const valueExpr = match[2].trim();
    const literal = parseLiteral(valueExpr);
    if (literal) {
      members.set(key, literal);
      continue;
    }
    const wrapper = parseFunctionWrapper(valueExpr);
    if (wrapper) {
      members.set(key, wrapper);
      continue;
    }
    return null;
  }
  return members;
}

function replaceWrapperUses(source, wrapperName, members) {
  let output = source;
  let replacements = 0;

  for (const [key, descriptor] of members.entries()) {
    if (descriptor.type === "literal") {
      const before = output;
      output = output.replace(
        new RegExp(`\\b${wrapperName}\\.${key}\\b`, "g"),
        descriptor.code,
      );
      if (output !== before) {
        replacements += 1;
      }
      continue;
    }

    if (descriptor.type === "binary") {
      const prefix = `${wrapperName}.${key}`;
      let cursor = 0;
      let rebuilt = "";

      while (true) {
        const start = output.indexOf(prefix, cursor);
        if (start === -1) {
          rebuilt += output.slice(cursor);
          break;
        }

        let parenIndex = start + prefix.length;
        while (parenIndex < output.length && /\s/.test(output[parenIndex])) {
          parenIndex += 1;
        }
        if (output[parenIndex] !== "(") {
          rebuilt += output.slice(cursor, start + prefix.length);
          cursor = start + prefix.length;
          continue;
        }

        const call = readBalanced(output, parenIndex, "(", ")");
        const args = splitTopLevel(call.text.slice(1, -1));
        if (args.length !== 2) {
          rebuilt += output.slice(cursor, call.end);
          cursor = call.end;
          continue;
        }

        rebuilt += output.slice(cursor, start);
        rebuilt += `(${args[0].trim()} ${descriptor.operator} ${args[1].trim()})`;
        cursor = call.end;
        replacements += 1;
      }

      output = rebuilt;
    }
  }

  return { content: output, replacements };
}

function inlineObjectLiteralWrappers(source) {
  let output = source;
  let replacements = 0;

  const declarationPattern = /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*\{/g;
  const wrappers = [];
  let match;

  while ((match = declarationPattern.exec(source))) {
    const name = match[1];
    const openBraceIndex = source.indexOf("{", match.index);
    const objectBlock = readBalanced(source, openBraceIndex, "{", "}");
    const members = parseObjectLiteralMembers(objectBlock.text.slice(1, -1));
    if (!members || members.size === 0) {
      continue;
    }
    let end = objectBlock.end;
    while (end < source.length && /\s/.test(source[end])) {
      end += 1;
    }
    if (source[end] === ";") {
      end += 1;
    }
    wrappers.push({
      name,
      start: match.index,
      end,
      text: source.slice(match.index, end),
      members,
    });
  }

  wrappers.sort((a, b) => b.start - a.start);

  for (const wrapper of wrappers) {
    const aliases = new Set([wrapper.name]);
    const aliasPattern = new RegExp(
      `\\bvar\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${wrapper.name}\\s*;`,
      "g",
    );
    let aliasMatch;
    while ((aliasMatch = aliasPattern.exec(output))) {
      aliases.add(aliasMatch[1]);
    }

    for (const alias of aliases) {
      const result = replaceWrapperUses(output, alias, wrapper.members);
      output = result.content;
      replacements += result.replacements;
    }
  }

  return { content: output, replacements };
}

function cleanupUnusedWrapperDeclarations(source) {
  let output = source;

  output = output.replace(
    /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*\{[\s\S]*?\};\s*/g,
    (full, name, offset) => {
      const before = output.slice(0, offset);
      const rest = output.slice(offset + full.length);
      if (
        new RegExp(`\\b${name}\\b`).test(before) ||
        new RegExp(`\\b${name}\\b`).test(rest)
      ) {
        return full;
      }
      return "";
    },
  );

  output = output.replace(
    /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;\s*/g,
    (full, alias, _target, offset) => {
      const before = output.slice(0, offset);
      const rest = output.slice(offset + full.length);
      if (
        new RegExp(`\\b${alias}\\b`).test(before) ||
        new RegExp(`\\b${alias}\\b`).test(rest)
      ) {
        return full;
      }
      return "";
    },
  );

  return output;
}

function cleanupTrailingCommaExpressions(source) {
  let output = source.replace(
    /\(\s*(typeof\s+globalThis\.tsdk\s*===\s*"undefined")\s*,\s*\)/g,
    "($1)",
  );
  output = output.replace(
    /\(\s*(typeof\s+globalThis\.tsdk\s*!==\s*"undefined")\s*,\s*\)/g,
    "($1)",
  );
  return output;
}

function transformFile(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const inlined = inlineObjectLiteralWrappers(source);
  const fixed = cleanupTrailingCommaExpressions(inlined.content);
  const cleaned = cleanupUnusedWrapperDeclarations(fixed);
  fs.writeFileSync(filePath, cleaned, "utf8");
  return inlined.replacements;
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
        totalReplacements += transformFile(path.join(target, name));
        totalFiles += 1;
      }
      continue;
    }

    totalReplacements += transformFile(target);
    totalFiles += 1;
  }

  console.log(`processed files: ${totalFiles}`);
  console.log(`wrapper replacements: ${totalReplacements}`);
}

main();
