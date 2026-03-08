const fs = require("fs");
const path = require("path");
const vm = require("vm");
const zlib = require("zlib");

const ROOT = process.cwd();
const BOOTSTRAP = path.join(ROOT, "game.js");
const MAIN_INPUT = path.join(
  ROOT,
  "deobfuscated",
  "subpackages",
  "main",
  "game.js",
);
const MAIN_OUTPUT = path.join(
  ROOT,
  "deobfuscated",
  "subpackages",
  "main",
  "game.resolved.js",
);
const STRINGS_OUTPUT = path.join(
  ROOT,
  "deobfuscated",
  "subpackages",
  "main",
  "strings.main.json",
);
const WASM_CANDIDATES = [
  path.join(ROOT, ".tmp", "acesdk.wasm"),
  path.join(ROOT, "tsdk", "acesdk.wasm"),
  path.join(ROOT, "tsdk", "acesdk.wasm.br"),
  path.join(ROOT, ".tmp", "tsdk.wasm"),
  path.join(ROOT, "tsdk", "tsdk.wasm"),
  path.join(ROOT, "tsdk", "tsdk.wasm.br"),
];

function loadWasmBytes() {
  for (const candidate of WASM_CANDIDATES) {
    if (!fs.existsSync(candidate)) {
      continue;
    }
    const bytes = fs.readFileSync(candidate);
    if (candidate.endsWith(".br")) {
      return {
        wasmPath: candidate,
        wasmBytes: zlib.brotliDecompressSync(bytes),
      };
    }
    return {
      wasmPath: candidate,
      wasmBytes: bytes,
    };
  }

  const searched = WASM_CANDIDATES.map((item) => path.relative(ROOT, item)).join(
    ", ",
  );
  throw new Error(`Unable to find wasm input. searched: ${searched}`);
}

function makeModuleSystem(context) {
  const modules = new Map();

  context.define = function define(name, factory) {
    modules.set(name, { factory, exports: {}, loaded: false });
  };

  context.require = function requireLocal(name) {
    const candidates = [name, `${name}.js`, `${name}/index.js`];
    for (const candidate of candidates) {
      if (!modules.has(candidate)) {
        continue;
      }
      const mod = modules.get(candidate);
      if (!mod.loaded) {
        mod.loaded = true;
        const module = { exports: mod.exports };
        mod.factory(context.require, module, module.exports);
        mod.exports = module.exports;
      }
      return mod.exports;
    }

    try {
      return require(name);
    } catch {
      return {};
    }
  };

  return modules;
}

function makeWxMock(context) {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "getDeviceInfo" || prop === "getSystemInfoSync") {
          return () => ({
            platform: "ios",
            system: "iOS 16.0",
            model: "iPhone 14 Pro",
            pixelRatio: 3,
            windowWidth: 375,
            windowHeight: 667,
            screenWidth: 390,
            screenHeight: 844,
            brand: "iPhone",
            language: "zh_CN",
            version: "8.0.0",
            fontSizeSetting: 16,
            SDKVersion: "2.30.0",
            benchmarkLevel: 1,
            deviceOrientation: "portrait",
          });
        }

        if (prop === "getAccountInfoSync") {
          return () => ({
            miniProgram: {
              appId: "wx5306c5978fdb76e4",
            },
          });
        }

        if (prop === "getAppBaseInfo") {
          return () => ({
            enableDebug: false,
          });
        }

        if (prop === "getFileSystemManager") {
          return () => ({
            accessSync() {},
            readFile(options) {
              if (options && typeof options.success === "function") {
                options.success({ data: "" });
              }
            },
            writeFile() {},
            unlink() {},
            unlinkSync() {},
            statSync() {
              return {};
            },
            readCompressedFile() {
              return new ArrayBuffer(0);
            },
          });
        }

        if (prop === "request") {
          return (options) => {
            if (options && typeof options.success === "function") {
              options.success({ data: {} });
            }
          };
        }

        if (prop === "downloadFile") {
          return (options) => {
            if (options && typeof options.success === "function") {
              options.success({ tempFilePath: "", statusCode: 200 });
            }
          };
        }

        if (prop === "createWorker") {
          return () => ({
            postMessage() {},
            onMessage() {},
            terminate() {},
          });
        }

        if (prop === "createImage") {
          return () => ({});
        }

        if (prop === "createCanvas") {
          return () => context.canvas;
        }

        if (prop === "getUpdateManager") {
          return () => ({
            onCheckForUpdate() {},
            onUpdateReady() {},
            onUpdateFailed() {},
            applyUpdate() {},
          });
        }

        if (prop === "env") {
          return {
            USER_DATA_PATH: path.join(ROOT, ".tmp", "_ace_temp"),
          };
        }

        return () => ({});
      },
    },
  );
}

async function buildRuntime() {
  const bootstrapSource = fs.readFileSync(BOOTSTRAP, "utf8");
  const { wasmBytes, wasmPath } = loadWasmBytes();

  const context = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    TextEncoder,
    TextDecoder,
    URL,
    decodeURIComponent,
    encodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    Date,
    Promise,
    Map,
    Set,
    Object,
    Math,
    JSON,
    Array,
    String,
    Number,
    Boolean,
    Error,
    TypeError,
    WeakMap,
    Reflect,
    Symbol,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int8Array,
    Int16Array,
    Int32Array,
    Float32Array,
    Float64Array,
    DataView,
    ArrayBuffer,
    Buffer,
    process,
    window: {},
    document: {},
    navigator: {},
    location: {},
    performance: { now: () => 0 },
    GameGlobal: {},
    reportedUrls: [],
    _typeof2: (value) => typeof value,
    _readOnlyError2: (name) => {
      throw new Error(`"${name}" is read-only`);
    },
    __wxConfig: {
      accountInfo: {
        appId: "wx5306c5978fdb76e4",
      },
    },
    canvas: {
      width: 100,
      height: 100,
      getContext() {
        return {};
      },
    },
    System: {
      register() {},
      import() {
        return Promise.resolve({});
      },
      set() {},
      get() {
        return Promise.resolve({});
      },
    },
  };

  makeModuleSystem(context);

  context.WXWebAssembly = {
    instantiate() {
      return WebAssembly.instantiate(wasmBytes, {}).then((result) => ({
        instance: result.instance,
        module: result.module,
      }));
    },
  };

  context.global = context;
  context.globalThis = context;
  context.window = context;
  context.self = context;
  context.wx = makeWxMock(context);

  vm.createContext(context);

  try {
    vm.runInContext(bootstrapSource, context, {
      filename: BOOTSTRAP,
      timeout: 20_000,
    });
  } catch (error) {
    // The bootstrap keeps loading extra modules that are irrelevant here.
    // The string decoder globals are initialized before those later failures.
  }

  await new Promise((resolve) => setTimeout(resolve, 100));
  context.__decodeMainStringsWasmPath = wasmPath;
  return context;
}

function getKeyBySuffix(object, suffix) {
  return Object.keys(object).find((key) => key.includes(suffix));
}

function readMainStringSpec() {
  const source = fs.readFileSync(MAIN_INPUT, "utf8");
  const match = source.match(
    /globalThis\.(?<decode>_[^(]+)\(\s*globalThis\.(?<instance>_[^.]+)\.exports\.(?<export>_[^(]+)\((?<seed>\d+)\)\s*\)/,
  );
  if (!match || !match.groups) {
    throw new Error("Unable to locate main string decode chain in source");
  }
  return {
    decodeKey: match.groups.decode,
    instanceKey: match.groups.instance,
    wasmDecodeKey: match.groups.export,
    seed: Number(match.groups.seed),
  };
}

function decodeMainStrings(context) {
  const spec = readMainStringSpec();
  const instanceKey =
    context[spec.instanceKey] !== undefined
      ? spec.instanceKey
      : getKeyBySuffix(context, spec.instanceKey.slice(-4));
  const decodeKey =
    context[spec.decodeKey] !== undefined
      ? spec.decodeKey
      : getKeyBySuffix(context, spec.decodeKey.slice(-4));
  if (!instanceKey || !decodeKey) {
    throw new Error("Missing runtime globals for main string decoding");
  }

  const instance = context[instanceKey];
  const exportsObject = instance.exports;
  const wasmDecodeKey =
    exportsObject[spec.wasmDecodeKey] !== undefined
      ? spec.wasmDecodeKey
      : getKeyBySuffix(exportsObject, spec.wasmDecodeKey.slice(-4));
  if (!wasmDecodeKey) {
    throw new Error("Missing wasm string block export");
  }

  const pointer = exportsObject[wasmDecodeKey](spec.seed);
  const strings = context[decodeKey](pointer);
  if (!Array.isArray(strings)) {
    throw new Error("Decoded main strings are not an array");
  }

  return { strings, pointer, spec, instanceKey, decodeKey, wasmDecodeKey };
}

function resolveMainSource(source, strings) {
  let replacements = 0;
  const usedIndexes = new Set();

  let output = source.replace(
    /\bSTRINGS\s*\[\s*(\d+)\s*\]/g,
    (match, indexText) => {
      const index = Number(indexText);
      if (!Number.isInteger(index) || index < 0 || index >= strings.length) {
        return match;
      }
      usedIndexes.add(index);
      replacements += 1;
      return JSON.stringify(strings[index]);
    },
  );

  output = output.replace(
    /var STRINGS = globalThis\._[^\n]+\n\s*globalThis\._[^\n]+\n\s*\);\n?/,
    `/* resolved STRINGS table: ${strings.length} entries */\n`,
  );

  output = output.replace(
    /\/\* resolved STRINGS table: \d+ entries \*\/[\s\S]*?System\.register\(/,
    `/* resolved STRINGS table: ${strings.length} entries */\nSystem.register(`,
  );

  return {
    content: output,
    replacements,
    usedIndexes: [...usedIndexes].sort((a, b) => a - b),
  };
}

async function main() {
  const context = await buildRuntime();
  const decoded = decodeMainStrings(context);
  const strings = decoded.strings;

  fs.mkdirSync(path.dirname(MAIN_OUTPUT), { recursive: true });
  fs.writeFileSync(STRINGS_OUTPUT, JSON.stringify(strings, null, 2), "utf8");

  const mainSource = fs.readFileSync(MAIN_INPUT, "utf8");
  const resolved = resolveMainSource(mainSource, strings);
  fs.writeFileSync(MAIN_OUTPUT, resolved.content, "utf8");

  console.log(`decoded strings: ${strings.length}`);
  console.log(`replaced STRINGS[...] references: ${resolved.replacements}`);
  console.log(`string seed: ${decoded.spec.seed}`);
  console.log(`string pointer: ${decoded.pointer}`);
  console.log(`decode function: ${decoded.decodeKey}`);
  console.log(`wasm export: ${decoded.wasmDecodeKey}`);
  console.log(`wasm input: ${context.__decodeMainStringsWasmPath}`);
  console.log(`wrote: ${MAIN_OUTPUT}`);
  console.log(`wrote: ${STRINGS_OUTPUT}`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
