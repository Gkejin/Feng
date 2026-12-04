# MCP 服务器配置：Claude Code、Antigravity 和 Codex 的官方写法

给设置页「Gemini 网页版」里那段「给别的 AI 客户端接上」的可粘贴配置做依据：各家认哪个文件名、放在哪、每项能写哪些字段。
结论全部取自各家官方文档页面（2026-12-05 用 curl 抓的 markdown 原文，不带浏览器），字段名照原文，示例只留官方给的通用路径。

- Claude Code：<https://code.claude.com/docs/en/mcp>（`docs.claude.com/en/docs/claude-code/mcp` 跳到这里，抓 `.md` 原文）
- Antigravity：<https://antigravity.google/docs/mcp>（页面上「View Markdown」对应 `.md`）
- Codex：<https://developers.openai.com/codex/mcp>（页面加 `.md` 即得 markdown 原文；仓库里的 `docs/config.md`、`docs/example-config.md` 现在只跳到这里和 <https://developers.openai.com/codex/config-sample>，不再自带正文）

## 结论速览

| 客户端 | 配置文件 | 写法 |
| - | - | - |
| Claude Code 项目级 | 项目根 `.mcp.json` | 根对象 `mcpServers`，每项 `type`+`command`/`args`/`env` 或 `type`+`url`/`headers` |
| Claude Code 用户级 | `~/.claude.json` 顶层 `mcpServers`（local 级在同文件的 `projects["<项目路径>"].mcpServers`） | 同上 |
| Antigravity | `~/.gemini/config/mcp_config.json`（全局）、`<workspace>/.agents/mcp_config.json`（工作区）、`<plugin-root>/mcp_config.json`（插件） | 根对象 `mcpServers`，每项 `command`+`args`/`env`（本机）或 `serverUrl`+`headers`（远程）；**没有 `type` 字段** |
| Codex | `~/.codex/config.toml`（默认），项目级 `.codex/config.toml`（只受信任项目） | TOML 表 `[mcp_servers.<server-name>]`，stdio 项写 `command`+`args`/`env`/`cwd`，远程项写 `url`；**没有 `mcpServers` 这个键** |

写法不通用：Claude Code 和 Antigravity 认 `mcpServers`（JSON），Codex 认 `[mcp_servers.<名字>]`（TOML）。一个只写 `command`+`args`+`env` 的项，在 Claude Code 和 Antigravity 里能直接用，在 Codex 里要包进 TOML 表（见文末「对风的用处」）。

## Claude Code

### 三个作用域和各自的文件

原文（MCP installation scopes 一节的表）：

> | Scope | Loads in | Shared with team | Stored in |
> | - | - | - | - |
> | Local | Current project only | No | `~/.claude.json` |
> | Project | Current project only | Yes, via version control | `.mcp.json` in project root |
> | User | All your projects | No | `~/.claude.json` |

- 项目级：「Project-scoped servers enable team collaboration by storing configurations in a `.mcp.json` file at your project's root directory.」
- 用户级：「User-scoped servers are stored in `~/.claude.json` and provide cross-project accessibility, making them available across all projects on your machine while remaining private to your user account.」
- local 级（默认）：「Claude Code stores it in `~/.claude.json` under that project's path.」

### 项目级 `.mcp.json` 原文示例

> The resulting `.mcp.json` file follows a standardized format:

```json
{
  "mcpServers": {
    "shared-server": {
      "type": "http",
      "url": "https://example.com/mcp"
    }
  }
}
```

### 用户级 / local 级 `~/.claude.json` 原文示例

> The command writes the server into the entry for your current project inside `~/.claude.json`. The example below shows the result when you run it from `/path/to/your/project`:

```json
{
  "projects": {
    "/path/to/your/project": {
      "mcpServers": {
        "stripe": {
          "type": "http",
          "url": "https://mcp.stripe.com"
        }
      }
    }
  }
}
```

用户级就是同一个文件的顶层 `mcpServers`（官方用 `claude mcp add --scope user` 写进去，不给 JSON 片段）。

### 每项支持的字段

官方没有一张「每项字段」总表，字段按原文散在几处，合起来是：

| 字段 | 用在 | 原文 |
| - | - | - |
| `type` | 所有项 | `"type": "http"` / `"sse"` / `"ws"`；stdio 项可省：「Claude Code reads an entry with no `type` as a stdio server, so a `url` entry without a `type` fails.」 |
| `command` | stdio | 「the `command` field must reference the Claude Code executable」；「give the script as an absolute path or put it on `PATH`」 |
| `args` | stdio | 命令行参数，如 `["-y", "<MCP_SERVER_PACKAGE>"]` |
| `env` | stdio | 环境变量键值，如 `{"CACHE_DIR":"/tmp"}`；`claude mcp add --env KEY=value` 写的就是它 |
| `url` | 远程 | 「A JSON entry that has a `url` but no `type` is a configuration error」 |
| `headers` | 远程 | 「pass a static token in `headers`」 |
| `headersHelper` | 远程 | 连接时生成认证头的命令 |
| `oauth` | 远程 | `{"clientId":"…","callbackPort":8080}` |
| `timeout` | 所有项 | 每次工具调用的硬上限 |

stdio 一项的原文示例（`claude mcp add-json` 一节的例子）：

```text
{"type":"stdio","command":"/path/to/weather-cli","args":["--api-key","abc123"],"env":{"CACHE_DIR":"/tmp"}}
```

### Windows 上 `command` 写 `.exe` 绝对路径

官方只写到「完整路径」，没点名 `.exe`。原文：

> **Configuring the executable path**: the `command` field must reference the Claude Code executable. If the `claude` command is not in your system's PATH, you'll need to specify the full path to the executable.
>
> Then use the full path in your configuration:

```json
{
  "mcpServers": {
    "claude-code": {
      "type": "stdio",
      "command": "/full/path/to/claude",
      "args": ["mcp", "serve"],
      "env": {}
    }
  }
}
```

- 能确定的：`command` 收可执行文件的完整路径（不在 `PATH` 上就写全路径），失败时报 `spawn claude ENOENT`。
- `.exe` 后缀：官方文档未查到专门说明（示例是 macOS 的 `/full/path/to/claude`，没有 Windows 例子）。
- 另外官方有 `/path/to/weather-cli` 这类示例，说明 `command` 可以是任意本机可执行文件，不限于 `claude`。

## Antigravity

### 配置文件叫什么、在哪

原文（Global and workspace server configs 一节）：

> Antigravity CLI loads MCP server definitions from two configuration files:
>
> - **Global configuration**: `~/.gemini/config/mcp_config.json`, which applies to all your projects.
> - **Workspace configuration**: `<workspace>/.agents/mcp_config.json`, which applies only to that workspace.
>
> Enabled plugins can also add MCP servers (defined in a plugin's `<plugin-root>/mcp_config.json` file; see Build plugins).

IDE 里同一份：「The configuration file is located globally at `~/.gemini/config/mcp_config.json` (or locally in your workspace under `.agents/mcp_config.json`).」
App 里在 Customizations → Installed → MCP Servers 管，节点头上有「Copy Config File Path」按出这份文件的位置。

### 是不是 `mcpServers` 写法

是。原文：

> Whether configuring custom servers for the Antigravity App, Antigravity IDE, Antigravity CLI, or a plugin (`<plugin-root>/mcp_config.json`), `mcp_config.json` follows a standardized JSON schema. The root object contains an `mcpServers` map where each key is a unique server identifier:

```json
{
  "mcpServers": {
    "sqlite-explorer": {
      "command": "node",
      "args": ["/usr/local/bin/sqlite-mcp-server.js"],
      "env": {
        "SQLITE_DB_PATH": "/var/data/app.db"
      }
    },
    "my-remote-server": {
      "serverUrl": "https://api.example.com/mcp/",
      "headers": {
        "Authorization": "Bearer YOUR_API_TOKEN"
      }
    }
  }
}
```

### 每项支持的字段（官方原表）

> Each server entry under `mcpServers` must specify **one transport property** (`command` for a local `stdio` server, or `serverUrl` for a remote Streamable HTTP server) and can include any of the optional properties below:

| 字段 | 类型 | 默认 | 说明 |
| - | - | - | - |
| `command` | string | stdio 必填 | 「Executable path or command name used to launch a local `stdio` MCP server process.」 |
| `serverUrl` | string | 远程必填 | 「Endpoint URL of a remote MCP server that uses the Streamable HTTP transport. You can also use `url`.」 |
| `args` | string[] | `[]` | 传给 `command` 的参数（只 stdio） |
| `env` | object | `{}` | 注入 stdio 进程的环境变量 |
| `cwd` | string | — | 起 stdio 进程时的工作目录 |
| `headers` | object | `{}` | 远程连接的请求头 |
| `authProviderType` | string | — | `"google_credentials"` 用 Google ADC |
| `oauth` | object | — | 手填 OAuth client（`clientId`、可选 `clientSecret`） |
| `disabled` | boolean | `false` | 写 true 停用但保留配置 |
| `enabledTools` | string[] | — | 只放出这些工具 |
| `disabledTools` | string[] | `[]` | 藏掉这些工具 |
| `tools` | object | — | 按工具名的设置（`eager`、`background`） |
| `timeoutSeconds` | integer | 每次调用 180、连接 300 | 连接和每次调用的超时 |

要点：

- **没有 `type` 字段**。用 `command` 还是 `serverUrl` 就决定了是本机 stdio 还是远程。
- 远程只认 Streamable HTTP：「Remote MCP servers must use the Streamable HTTP transport. Set the server's endpoint in `serverUrl` (`url` also works). The legacy HTTP+SSE transport and the `httpUrl` field aren't supported.」
- 多余字段会不会被拒，官方没写，未查到。

## Codex

### 配置文件叫什么、在哪

原文（Connect Codex to an MCP server 一节）：

> Codex stores MCP configuration in `config.toml` alongside other Codex configuration settings. By default this is `~/.codex/config.toml`, but you can also scope MCP servers to a project with `.codex/config.toml` (trusted projects only).

### 表名格式

原文（Configure with config.toml 一节）：

> Configure each MCP server with a `[mcp_servers.<server-name>]` table in the configuration file.

不是 `mcpServers`，也没有 `type`：写 `command` 就是本机 stdio，写 `url` 就是远程 Streamable HTTP。

### stdio 一项的字段（官方原文）

原文（STDIO servers 一节）：

> - `command` (required): The command that starts the server.
> - `args` (optional): Arguments to pass to the server.
> - `env` (optional): Environment variables to set for the server.
> - `env_vars` (optional): Environment variables to allow and forward.
> - `cwd` (optional): Working directory to start the server from.

官方给的 config.toml 示例（config.toml examples 一节，原样）：

```toml
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env_vars = ["LOCAL_TOKEN"]

[mcp_servers.context7.env]
MY_ENV_VAR = "MY_ENV_VALUE"
```

config-sample 页给的 STDIO 写法（原样，注释是官方的）：

```toml
[mcp_servers]
# --- Example: STDIO transport ---
# [mcp_servers.docs]
# enabled = true # optional; default true
# required = true # require this server to be ready at startup
# command = "docs-server" # required
# args = ["--port", "4000"] # optional
# env = { "API_KEY" = "value" } # optional key/value pairs copied as-is
# env_vars = ["ANOTHER_SECRET"] # optional: forward local parent env vars
# cwd = "/path/to/server" # optional working directory override
```

### 三个字段怎么写

| 字段 | 类型 | 原文 |
| - | - | - |
| `command` | string，stdio 必填 | 「The command that starts the server.」；仓库 schema 里 `command` 是 `string` |
| `args` | string 数组，可选 | 「Arguments to pass to the server.」；仓库 schema 里 `args` 是 `array<string>` |
| `env` | 字符串键值（内联表），可选 | 「Environment variables to set for the server.」；仓库 schema 里 `env` 是 `object`（值全为 string） |

- **`env` 是内联表（或同层子表），不是数组，也不是 `env_vars`**。官方两种写法都给：内联表 `env = { "API_KEY" = "value" }`（config-sample），子表 `[mcp_servers.<名字>.env]` 加 `MY_ENV_VAR = "MY_ENV_VALUE"`（mcp 页）。键值都是字符串。
- **`env_vars` 和 `env` 不是一回事**：`env` 是给这个服务器进程设的环境变量，`env_vars` 是「allow and forward」——转发 Codex 自己已有的变量，值不写在配置里。
- 远程（Streamable HTTP）项不写这三个，写 `url`（必填）加 `bearer_token_env_var`、`http_headers` 等。
- 字段类型取自仓库 `codex-rs/core/config.schema.json` 的 `RawMcpServerConfig`（`command`: string、`args`: array of string、`env`: object 且值全为 string、`cwd`: string），和官方文档一致。

### Windows 路径要不要转义

**官方未查到专门说明**：`codex/mcp`、`config-reference`、`config-advanced`、`config-sample` 四个页面和仓库 `docs/` 里都没有讲 Windows 路径或反斜杠怎么写的段落，示例全是 `/path/to/...` 这类 POSIX 路径。

能定的只有 TOML 本身的规则：TOML 里双引号是基本字符串，反斜杠是转义字符，Windows 路径 `C:\Users\...` 写进去必须写成 `"C:\\Users\\..."`；单引号是字面量字符串，反斜杠原样，`'C:\Users\...'` 不用转义。官方示例一律用双引号（`command = "npx"`），没给单引号的例子。设置页现有代码 `plugins/gemini-bridge/client/ui/client-config.ts` 的 `tomlString()` 用单引号字面量写 Windows 路径，属于 TOML 合法写法，不在官方文档的明确范围内。

## 本机核对（只看键名，没抄值、没改文件）

- `~/.claude.json`：顶层有 `mcpServers` 键，和官方说的用户级位置一致。
- `~/.gemini/config/mcp_config.json`：文件在，0 字节（没装过服务器）；`~/.gemini/antigravity/` 下没有 `mcp_config.json`，任务卡里提到的那个位置不对，官方写的是 `~/.gemini/config/mcp_config.json`。

## 对风的用处

设置页「Gemini 网页版」→「给别的 AI 客户端接上」那两个配置框由 `plugins/gemini-bridge/client/ui/client-config.ts` 生成：`jsonConfig()` 出 `{"mcpServers":{"gemini":{"command":…,"args":[…],"env":{…}}}}`，`tomlConfig()` 出 Codex 的 TOML。

对照三家官方写法：

- Claude Code：省掉 `type` 的项按 stdio 读，`command`+`args`+`env` 够用，可以直接粘进项目根 `.mcp.json` 或 `~/.claude.json` 顶层。
- Antigravity：`command`+`args`+`env` 就是它表里的 stdio 写法，能直接粘进 `~/.gemini/config/mcp_config.json`；它没有 `type` 字段，所以**不要**给这段配置加 `type`。
- Codex：`tomlConfig()` 生成的 `[mcp_servers.gemini]` + `command`/`args`/`env` 内联表，与官方 `[mcp_servers.<server-name>]` 表名、`command`/`args`/`env` 三个字段、`env` 内联表写法一致，可直接粘进 `~/.codex/config.toml`；**不要**把 `env_vars` 写进这段（官方说它是转发已有变量，不是设值）。
- `command` 写风的程序绝对路径符合三家原文（Claude「give the script as an absolute path」；Antigravity「Executable path or command name」；Codex「The command that starts the server」，另有可选 `cwd`），Windows 的 `.exe` 后缀官方都没点名，保留现在的完整路径写法即可。
- Windows 路径：Codex 官方未查到专门说明。`tomlConfig()` 用单引号字面量（`'C:\...'`）不转义，是 TOML 合法写法；若以后改成双引号，反斜杠要写成 `\\`。
