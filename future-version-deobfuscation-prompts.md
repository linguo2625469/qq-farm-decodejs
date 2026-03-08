# 小程序游戏后续版本还原提示词

这份文档是给“以后版本升级”准备的，不是只服务当前 `1.7.0.5`。

目标只有一个：

- 让 AI 在新版本里自己找入口
- 自己验证 wasm / seed / 字符串表 / 模块壳
- 优先产出可重复运行的脚本，而不是一次性分析结论

建议使用方式：

- 优先把整份“主提示词”一次性发给 AI
- 如果 AI 卡住，再按“分阶段提示词”逐段推进
- 要求 AI 把脚本直接写进当前工作区，不要只口头描述
- 每一阶段都要求 AI 输出文件路径、统计信息、失败点

---

## 先给 AI 的上下文补充

每次你把提示词发给 AI 时，建议额外补这几条真实约束，减少它跑偏：

```text
当前工作区通常具备这些结构特征：
- 根目录有超大入口文件 `game.js`
- 可能有 `subContext.js`
- 子包常见于 `subpackages/main/game.js`、`subpackages/internal/game.js`
- 还原脚本通常放在 `tools/`
- 输出目录统一放在 `deobfuscated/`
- wasm 常见依赖可能位于 `.tmp/acesdk.wasm` 或其他临时导出位置

要求：
- 不要覆盖原始文件
- 优先脚本化，不要只做人肉分析
- 每一步都要说明输入文件、输出文件、验证方式
```

---

## 主提示词

把下面整段直接发给 AI：

```text
你现在要做的是：还原这个小游戏/小程序包里的混淆代码，并把流程做成以后版本仍可复用的脚本。

工作要求：
1. 不要先猜结论，先在代码库里自己找入口。
2. 优先定位以下关键点：
   - 自定义 VM / 字节码解释器入口
   - 字符串表解码函数
   - wasm 加载位置与实例化代码
   - wasm 导出函数
   - appid / seed / key 注入逻辑
   - `System.register` / `define` / `require` 这一层模块壳
3. 重点搜索并验证是否存在以下“同类结构”，不要只盯着旧符号名：
   - 类似 `_Аce_7716` 的 VM 调度器
   - 类似 `_Аce_9d59` 的字符串表解码函数
   - 类似 `_Аce_b6c8.exports._Аce_47b1(...)` 的 wasm 字符串块入口
   - 类似 `_Аce_ae34(...)` 的 seed 初始化函数
   - `WXWebAssembly.instantiate(...)` 或其他 wasm 实例化逻辑
4. 不要只做格式化。必须尽量完成：
   - 别名变量展开
   - 字符串索引还原成真实字符串
   - 模块名和依赖名还原
   - 大文件拆分成模块文件
5. 必须优先输出“可复用脚本”，而不是只输出分析过程。
6. 原始文件不要覆盖，输出到新目录，例如 `deobfuscated/`。
7. 每完成一层都做验证，例如：
   - `node --check`
   - 统计替换数量
   - 输出 manifest
   - 记录失败位置
8. 如果当前版本机制和旧版本不同，不要硬套旧脚本；你要先说明变化点，再适配。

你需要遵循这个执行顺序：

第一阶段：入口发现
- 搜索所有可疑混淆入口、wasm 加载点、字符串解码点。
- 列出最可能的 3 条还原链路。
- 判断哪条是“主包字符串表 -> 模块名/依赖名”的关键链路。

第二阶段：验证链路
- 用最小执行环境在 Node 里复现字符串解码链。
- 如果需要 mock `wx`、`WXWebAssembly`、`__wxConfig`、`canvas`、`System` 等对象，请自己补齐最小 mock。
- 重点验证：
  - wasm 导出函数有哪些
  - seed 是怎么注入的
  - 字符串表解码是否依赖 appid / accountInfo / platform

第三阶段：脚本化
- 生成脚本，至少包含：
  - 别名展开脚本
  - 字符串表解码脚本
  - 模块拆分脚本
  - 可读化清理脚本
- 每个脚本都要能单独运行。

第四阶段：结果输出
- 输出：
  - 可读版总文件
  - 已拆分模块目录
  - 字符串表 json
  - manifest
- 告诉我哪些步骤是稳定可复用的，哪些步骤可能因版本变化失效。

分析时优先关注这些信号：
- 超大数组 / 字符串表
- 形如 `globalThis.xxx = function(){...}();`
- 自定义 base64 / 变体字典解码
- wasm `.br`、`.wasm`、`memory.buffer`
- `Uint8Array(memory.buffer, ...)`
- `Uint16Array(memory.buffer, ...)`
- `System.register(...)`
- `define("subpackages/main/game.js", ...)`

输出要求：
- 先告诉我新增/修改了哪些脚本
- 再给我输出文件路径
- 再说明当前版本和旧版本相比有没有壳变化
- 如果失败，必须明确卡在哪个环节：VM、wasm、seed、字符串头、模块壳、运行时依赖
```

---

## 分阶段提示词

### 1. 入口定位提示词

```text
先不要改代码。请你先在当前工作区定位这套混淆的真实入口。

你的任务：
1. 搜索自定义 VM 入口、字符串表解码函数、wasm 加载位置。
2. 找出最关键的几个符号名和调用链。
3. 优先确认是否存在以下链路：
   - VM 调度器 -> 别名展开
   - wasm 导出 -> 块指针 -> 字符串表解码
   - appid / seed -> wasm 初始化
4. 你必须给出明确文件路径和调用关系，不要只给模糊猜测。

重点查找：
- `globalThis.xxx = function(){...}();`
- `WXWebAssembly.instantiate`
- `memory.buffer`
- `Uint8Array(...)`
- `Uint16Array(...)`
- `System.register`
- `define("subpackages/main/game.js"...`

输出格式：
1. 入口函数名
2. 入口所在文件
3. 上下游调用链
4. 哪个函数最值得先复现
```

### 2. wasm / 字符串表提示词

```text
请你只处理“字符串表还原”这条链路，不要分心做 UI 或业务逻辑分析。

任务：
1. 找到 wasm 实例化代码。
2. 列出 wasm 导出函数。
3. 找到 seed / appid / 初始化参数的注入位置。
4. 在 Node 中构造最小运行环境，复现：
   - wasm 初始化
   - 字符串块定位
   - 字符串表解码
5. 最终输出一个脚本，把 `STRINGS[...]` 还原成真实字符串。

要求：
- 如果字符串表解码失败，必须打印：
  - seed 值
  - wasm 导出名
  - 指针值
  - 头部字节/字值
  - 失败原因
- 如果版本机制变化，明确说明是：
  - seed 变化
  - 头部协议变化
  - wasm 导出变化
  - 解码函数变化
```

### 3. 别名 / 模块壳提示词

```text
请你只处理“JS 壳层可读化”：

目标：
1. 展开 VM 生成的别名变量
2. 把 `System[xxx]`、`obj[xxx]` 还原为正常形式
3. 把总文件拆成独立模块
4. 模块文件名尽量使用真实模块名

要求：
- 原文件不覆盖
- 输出到 `deobfuscated/`
- 生成 manifest
- 统计替换次数
- 用 `node --check` 验证输出文件
```

### 4. 手工收尾提示词

```text
当前版本的大结构已经解开，但还有很多“包装器对象”影响可读性。

请你专门清理以下模式：
- `var N = { foo: function(a,b){ return a===b; }, bar: "undefined" }`
- `if (N.foo(x, N.bar))`
- `var X = {}; X.a = "..."; X.b = function(...) { ... }`

你的目标：
1. 只内联那些 100% 可静态判断的包装器：
   - 字符串常量
   - `===`
   - `!==`
   - `instanceof`
   - `>`
   - `<`
   - `>=`
   - `<=`
   - `>>`
2. 不要碰复杂闭包
3. 每次修改后必须重新做语法校验
4. 如果自动规则误伤，停下来列出误伤点，不要继续扩大替换
```

---

## 让 AI 优先复用旧脚本的补充提示

如果你希望 AI 优先沿用这次已经跑通的方法，可以额外补一句：

```text
你可以优先参考当前工作区里已有脚本的思路，但不能盲信旧脚本。你必须先验证当前版本是否仍然存在相同机制，再决定复用、适配还是改写。

优先检查这些已有脚本是否还能复用：
- tools/deobfuscate-readable.js
- tools/decode-main-strings.js
- tools/extract-main-resolved-modules.js
- tools/normalize-resolved-js.js
- tools/inline-wrapper-objects.js

如果复用失败，请明确告诉我是哪一层机制变了，并指出是输入结构变化、wasm 变化、seed 变化，还是模块壳变化。
```

---

## 当前版本推荐执行顺序

如果以后新版本结构接近本版本，可以先让 AI 按这个顺序验证旧脚本还能不能跑：

```text
1. node tools/deobfuscate-readable.js
2. node tools/decode-main-strings.js
3. node tools/extract-main-resolved-modules.js
4. node tools/normalize-resolved-js.js
5. node tools/inline-wrapper-objects.js
```

建议再要求 AI 额外做这几类检查：

- 对 `deobfuscated/subpackages/main/game.resolved.js` 执行 `node --check`
- 对 `deobfuscated/subpackages/main/modules-resolved/*.js` 抽样做语法检查
- 输出替换数量、模块数量、字符串数量
- 如果某一步失败，立即停下并说明失败阶段，不要继续盲跑

---

## AI 应该优先寻找的稳定特征

后续版本即使改名，也通常会保留这些结构特征：

- 一个极大的入口文件 `game.js`
- `define("subpackages/main/game.js", ...)`
- `System.register(...)` 模块体系
- 一个或多个 wasm 文件
- 使用 `memory.buffer` 的字节 / 字符串搬运
- 有一个 seed 初始化调用发生在 wasm 实例创建之后
- 业务模块仍然依赖字符串表来还原模块名、依赖名、属性名

所以提示 AI 时，不要只说找 `_Аce_7716` 这种具体名字，也要强调去找“结构同类项”。

---

## 失败时让 AI 怎么汇报

如果 AI 没还原出来，你应该要求它按这个格式汇报：

```text
失败阶段：
- 入口定位 / wasm 初始化 / seed 注入 / 字符串表头部 / VM 调度器 / 模块拆分

已确认事实：
- ...

未确认事实：
- ...

最可能的变化点：
- ...

下一步需要做什么：
- ...
```

这样以后换版本时，不会又回到“只会说看起来像混淆”这种低质量结论。

---

## 当前版本里值得优先复用的脚本

当前工作区 `D:\nodejs_code\qq经典农场游戏代码\1.7.0.5` 中，优先级最高的是：

- `tools/deobfuscate-readable.js`
- `tools/decode-main-strings.js`
- `tools/extract-main-resolved-modules.js`
- `tools/normalize-resolved-js.js`
- `tools/inline-wrapper-objects.js`

这些脚本分别覆盖：

- VM 别名块展开
- Node 下最小运行时 + wasm 字符串表解码
- `System.register` 模块拆分
- `obj["x"] -> obj.x` 这类规范化
- 简单包装器对象内联

后续版本升级时，先让 AI 验证这些脚本“还能不能跑”，再决定是否适配。

---

## 最短可复用说法

如果你以后只想给 AI 发一小段，可以直接发这段：

```text
请你在当前工作区中自己定位这套小游戏混淆的入口，优先确认 VM 调度器、wasm 实例化、seed 注入、字符串表解码、System.register 模块壳，并把还原流程做成可重复执行的 Node 脚本，输出到 deobfuscated/，不要覆盖原文件。

优先检查并验证这些已有脚本是否还能复用：
- tools/deobfuscate-readable.js
- tools/decode-main-strings.js
- tools/extract-main-resolved-modules.js
- tools/normalize-resolved-js.js
- tools/inline-wrapper-objects.js

如果失败，必须按“失败阶段 / 已确认事实 / 未确认事实 / 最可能变化点 / 下一步”汇报。
```
