# 工具与集成

> Last updated: 2026-08

## 概述

Chatbox Pro 通过工具系统扩展 AI 的能力，使 AI 不仅能生成文本，还能执行搜索、读取文件、查询知识库、调用第三方服务等操作。

## 网页搜索与读取

启用网页浏览后，AI 可以在对话中调用两类工具：

- **网页搜索（Web Search）**：根据查询从互联网获取最新信息
- **读取网页（Read Webpage）**：解析指定 URL 的可读正文，用于深入理解某个网页

不同搜索提供方支持的工具能力有差异：

| 提供方 | 网页搜索 | 读取网页 | 说明 |
|--------|---------|---------|------|
| Chatbox AI | ✓ | ✓ | 内置搜索，开箱即用 |
| Bing | ✓ | ✗ | 免费使用，覆盖国际内容 |
| Tavily | ✓ | ✓ | 高质量 AI 搜索，需自备 API Key |
| BoCha | ✓ | ✗ | 国内搜索 API，需自备 API Key |
| Querit | ✓ | ✗ | 多源聚合搜索，需自备 API Key |

设置页（设置 → 网页搜索）会在所选提供方下方明确列出该提供方支持哪些工具，便于用户选择。

使用方式：在会话中开启"网页浏览"模式，AI 在需要搜索或读取网页时会自动调用对应工具。如果当前提供方不支持读取网页（例如 Bing），AI 不会被注入 `parse_link` 工具，避免出现"调用了但失败"的情况。

### 工具失败时的引导

当工具因为缺少配置而失败（例如选择了 Tavily 但没有填写 API Key、或选择了 Chatbox AI 但没有 license），消息中的工具气泡会自动展开，显示本地化的错误说明，并提供一键跳转链接（前往设置页输入 API Key、打开 license 页面、升级账户等），不再只是"工具调用失败"的红色提示。

## MCP 工具扩展

[MCP（Model Context Protocol）](https://modelcontextprotocol.io/) 是一种开放协议，允许 AI 通过标准化接口调用外部工具。

### 内置 MCP 服务

Chatbox 预置了一组云端 MCP 服务（付费功能），无需配置即可使用：

| 服务 | 功能 |
|------|------|
| Fetch | 抓取网页内容 |
| EdgeOne Pages | 将 HTML 部署为公开网页 |
| arXiv | 学术论文检索 |
| Context7 | 编程库文档与代码示例检索 |

### 自定义 MCP 服务器

用户可以添加自己的 MCP 服务器，扩展 AI 的能力边界。支持两种连接方式：

| 方式 | 说明 | 适用平台 |
|------|------|---------|
| 本地进程 (Stdio) | 在电脑上运行 MCP 服务器程序 | 仅桌面端 |
| HTTP | 通过网络连接远程 MCP 服务器 | 所有平台 |

新添加、从推荐列表安装或通过 JSON 导入的服务器默认使用 **Auto（推荐）** 协议模式，可自动连接新版 MCP，并在服务端支持时兼容旧版协议。升级前已有的服务器继续使用 **Legacy**，避免改变现有连接行为；如自动协商失败，可在编辑服务器时切换到 Legacy。

#### 示例：在搜索服务暂时不可用时查找来源

如果希望在一次工具调用中尝试多个搜索服务，桌面端可以选用 [WebRouter](https://github.com/Nimbleway/webrouter) 的 `search` 工具。它按顺序尝试可用的后端，返回结果的标题和 URL。这个工具需要在对话中启用，和内置网页搜索分开使用。

在 macOS 或 Linux 上，用 Python 3.11 或更高版本在独立虚拟环境中安装 `webrouter[mcp]==0.17.0`，激活环境后运行以下命令。先将自己生成的本地连接令牌放入 `CHATBOX_SEARCH_TOKEN`。这个令牌只用于 Chatbox 连接本机服务。

```sh
(
  set -eu
  server_bin=$(command -v web-router-mcp)
  search_home=$(mktemp -d)
  trap 'rmdir "$search_home" 2>/dev/null || true' EXIT
  cd "$search_home"
  env -i HOME="$search_home" PATH="$PATH" WEB_ROUTER_MCP_TOOLS=search \
    WEB_ROUTER_MCP_LOAD_ENV=off WEB_ROUTER_MCP_CWD_ENV=off WEB_ROUTER_MCP_REMEMBERED_ENV=off \
    WEB_ROUTER_MCP_TOKEN="${CHATBOX_SEARCH_TOKEN:?}" "$server_bin" --transport http --host 127.0.0.1 --port 8765
)
```

在「设置 → MCP」中添加 HTTP 服务器，地址为 `http://127.0.0.1:8765/mcp`，请求头为 `Authorization: Bearer <本地连接令牌>`。保持终端运行，启用该服务器的 `search` 工具，再请支持工具调用的模型查找来源。查询会发送给第三方搜索服务。如果各后端都未返回结果，应保留未找到来源的状态。[WebRouter MCP 文档](https://docs.webrouter.net/mcp-server)

## Agent Skills

Agent Skills 是基于 agentskills.io 规范的指令技能系统，适合把高频任务沉淀成可复用能力包（例如翻译、代码审查、写作、数据分析）。

产品侧提供两级控制：

- **全局级**：在设置页统一启用/禁用技能
- **会话级**：在输入框 Skills 菜单按会话覆盖启用列表

对话时，模型先获得技能目录元数据，再按需调用 `load_skill` 加载完整技能指令，避免把所有技能全文一次性注入上下文。

### 技能来源

Chatbox 支持多种技能来源：

| 来源 | 说明 |
|------|------|
| Chatbox Skills | 通过设置页 Spotlight 搜索安装，或在对话中让 AI 安装 |
| Claude Code Skills | 自动发现 `~/.claude/skills/` 目录中的技能 |

当两个来源的技能同名时，Chatbox Skills 优先。

### 在对话中安装技能

在 Agent Mode 开启时，AI 可以通过 `install_skill` 工具安装新技能：在沙箱中下载准备技能文件，然后安装到本地。安装后自动启用。

### 命令执行（user_exec）

On 模式下，AI 可在任务需要用户真实环境时通过 `user_exec` 执行命令，不要求先加载 Skill。该工具受分层审批机制保护：安全只读命令可通过本地白名单，符合条件的低风险命令可由 AI 安全评估自动通过，其余命令暂停等待用户确认；Full Access 会跳过逐次审批。

> Skills 当前为桌面端能力，Web/移动端不显示相关入口。

详见 [Agent Skills](./agent-skills.md)。

## 代码执行

在 Chat 模式下，通过 Agent Mode 启用代码执行后，AI 可以在桌面端运行 Node.js 或平台可用的 Shell（Windows 优先 PowerShell，Bash 可选）、处理上传文件、生成可下载文件和 HTML 预览。核心文件工具不依赖 Bash 或 WSL。该能力聚焦简单文件处理和数据计算，不预装 Python 科学计算栈，也不鼓励安装大型依赖包。详见 [Chat 代码执行](./code-execution.md)。

## 文件读取

用户在对话中上传的文件，AI 可以直接读取和分析：

- 小文件（500 行以内）：完整内容直接发送给 AI
- 大文件（超过 500 行）：AI 先看到文件摘要，需要时通过工具读取完整内容

支持上传代码、文档、数据文件等多种格式。

## 知识库查询

当会话关联了知识库时，AI 会自动获得知识库查询工具，可以：

- 对知识库进行语义搜索
- 查看文件列表和元信息
- 按块读取特定文档内容

详见 [知识库](./knowledge-base.md)。
