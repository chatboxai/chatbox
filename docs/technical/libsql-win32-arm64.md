# Windows ARM64 libsql 原生模块

知识库与会话附件 RAG 通过 `@libsql/client` → `libsql` 加载 Neon 原生模块 `@libsql/<target>`。libsql 官方只发布 `win32-x64-msvc`，没有 `win32-arm64-msvc` 包，因此 Windows ARM64 使用仓库内自编译的二进制。

## 二进制来源

| 项目 | 值 |
|------|----|
| 位置 | `native/libsql-win32-arm64-msvc/index.node`（包名 `@libsql/win32-arm64-msvc`，`private`） |
| 源码 | [tursodatabase/libsql-js](https://github.com/tursodatabase/libsql-js) tag `v0.5.22`（与 `release/app/package.json` 的 `overrides.libsql` 一致） |
| 目标 | `aarch64-pc-windows-msvc`，按 libsql-js 自带 `rust-toolchain.toml` 与 `Cargo.lock`（`--locked`）构建 |
| 构建脚本 | `scripts/libsql/build-win32-arm64-msvc.ps1` |
| 校验 | `package.json` 的 `sha256` 字段；`src/main/libsql-native.test.ts` 校验 PE 机器类型为 ARM64 且哈希一致 |
| 许可 | libsql-js MIT（`LICENSE`），打包时一并复制为 `resources/libsql/LICENSE.libsql-js` |

社区包 `@strongtz/win32-arm64-msvc`（Cherry Studio 在使用 libsql 时采用）基于 libsql-js 0.4.7，缺少 0.5.x JS 层调用的 `databaseOpenWithSync`、`databaseInterrupt`、`databaseAuthorizer`、`statementInterrupt`，不能与 libsql 0.5.22 配套使用。

## 加载方式

`libsql/index.js` 与 `libsql/promise.js` 的 `requireNative()` 被 patch 为：

1. `require('@libsql/<target>')`；
2. 找不到时加载 `process.resourcesPath/libsql/<target>.node`；
3. 两者都没有时打印 `[libsql] Native module @libsql/<target> not found` 并返回空对象，知识库初始化失败但应用继续运行。

同一段 loader 有两个来源，内容必须一致（测试会比对）：

- 开发环境：pnpm patch `patches/libsql@0.5.22.patch`。根 `package.json` 的 `optionalDependencies` 以 `link:native/libsql-win32-arm64-msvc` 安装 `@libsql/win32-arm64-msvc`，走第 1 步。
- 安装包：`beforePack` 用 `npm ci` 重新安装 `release/app` 依赖（未打补丁），`afterPack` 中 `.erb/scripts/copy-libsql-native.cjs` 仅对 `win32` + `arm64` 把二进制复制到 `resources/libsql/win32-arm64-msvc.node`，随后 `.erb/scripts/patch-libsql.cjs` 改写 `app.asar.unpacked` 中的 loader，走第 2 步。

## VC++ 运行库

x64 与 ARM64 的 libsql 二进制都导入 `VCRUNTIME140.dll`。安装器不再下载 Visual C++ Redistributable，`afterPack` 中 `.erb/scripts/copy-vc-runtime.cjs` 从 Visual Studio 的可再分发目录（或 `VCToolsRedistDir`）取对应架构的 `vcruntime140.dll`，复制到 libsql 二进制所在目录：

- x64：`resources/app.asar.unpacked/node_modules/@libsql/win32-x64-msvc/`
- ARM64：`resources/libsql/`

Node 以 `LoadLibraryExW(LOAD_WITH_ALTERED_SEARCH_PATH)` 加载原生模块，依赖 DLL 从模块所在目录解析，不查 `Chatbox.exe` 所在目录，所以运行库必须与二进制放在一起。打包机缺少对应架构的运行库或 libsql 二进制时，打包直接失败。

## 升级 libsql

升级 `libsql` 版本时必须同步重建本二进制，否则 JS 层与原生模块的导出函数可能不匹配：

1. 修改 `scripts/libsql/build-win32-arm64-msvc.ps1` 中的 `$LibsqlJsVersion`。
2. 在 Windows ARM64 机器上（需要 rustup、Git、Visual Studio 2022 Build Tools：MSVC ARM64 工具、C++ CMake 工具、C++ Clang 工具、Windows 11 SDK）运行脚本，输出写入 `native/libsql-win32-arm64-msvc/`。
3. 更新 `native/libsql-win32-arm64-msvc/package.json` 的 `version` 与 `sha256`，并重新生成 `patches/libsql@<version>.patch`。
4. `pnpm exec vitest run src/main/libsql-native.test.ts`，并在 Windows ARM64 上确认知识库可以初始化。
