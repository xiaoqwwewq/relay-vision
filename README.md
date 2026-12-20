# 中转模型多模态、上下文与备份配置（relay-vision）

一个 Kimi Code 插件：在本机 `127.0.0.1` 启动一个本地 Web 页面，用来**手动**管理你在 Kimi Code "模型提供商"里添加的自定义提供商（`config.toml` 里的 `[providers.<id>]`）及其模型：

- 多模态能力：`image_in`（图片输入）、`video_in`（视频输入）、`audio_in`（音频输入）
- 上下文大小：`max_context_size`，常见档位预设（4K / 8K / 16K / 32K / 64K / 128K / 200K / 256K / 512K / 1M）+ 自定义 token 数
- 批量操作：多选模型，或点击某个供应商进入批量设置，批量改上下文、批量开关能力
- 删除模型：单个或批量删除（需确认，默认模型不可删除）
- 提供商设置：查看并编辑提供商字段 `display_name`、`type`、`base_url`、`api_key`（**api_key 脱敏显示**，留空不修改）
- 备份与恢复：每次改动前自动备份 `config.toml`；页面可查看备份列表、**整份回滚**到任一备份、手动删除备份、设置"只保留最近 N 份"

**不会自动批量修改任何模型**，所有变更只作用于你在页面里明确选中的目标；误操作可以通过备份一键恢复。

## 它解决什么问题

- Kimi Code 根据 `~/.kimi-code/config.toml` 里每个 `[models.<别名>]` 的 `capabilities` 决定要不要把图片发给模型。自定义中转 provider 的模型名不在内置自动识别范围内，通常只有 `tool_use` 和 `thinking`，于是发图时图片会被替换成 `[image omitted: the current model does not support image input]`。
- 每个模型的 `max_context_size`、`base_url`、`api_key` 如果接错了，需要逐个翻文件改；现在可以在页面里选预设/填自定义值、按供应商整批改、或直接编辑 provider 字段。
- 不再使用的模型可以手动删除；删错/改错可以用自动备份整份恢复。

## 环境要求

- Kimi Code（桌面端 / CLI，插件安装到 `~/.kimi-code/plugins/managed/`）
- 本机有 `node` 命令，建议 Node.js ≥ 18（MCP 服务用 Node 编写，零 npm 依赖）

## 安装

在 Kimi Code 里执行（按你的实际路径/地址选一种）：

```
/plugins install E:\测试\atomdns\relay-vision
```

或使用打包好的 zip：

```
/plugins install https://your-host/relay-vision-1.4.3.zip
```

或 GitHub 仓库：

```
/plugins install https://github.com/<owner>/<repo>
```

安装完成后：

1. 执行 `/reload`，或新开一个会话（当前会话不会自动加载新插件）；
2. 确认插件的 MCP 服务已启用：`/plugins mcp enable relay-vision relay-vision`（默认是启用的；`/plugins info relay-vision` 或 `/plugins` 的 Installed 页可查看状态）；
3. 插件会在 MCP 服务启动时自动监听 `http://127.0.0.1:17321/`（端口被占用会自动顺延到 17322~17341，以工具返回的地址为准）。

## 使用方法

### 怎么知道当前是哪个地址/端口

插件页面右上角有 **「启动与说明」** 按钮，点开就能看到：所有打开方式（自动打开 / 斜杠命令 / 对话 / 桌面快捷方式 / `open-ui` 命令 / 当前页面地址 / 端口文件）、自动打开开关、安装更新与管理命令、本地文件位置，每条命令旁边都有“复制”按钮。

插件服务可能跑在 17321、17322 或系统临时端口上，不用记，用下面任意一种方式：

- **双击桌面快捷方式 `Kimi Code中转模型配置`**（指向插件目录 `open-ui.cmd`；macOS/Linux 用 `./open-ui.sh`）：自动探测当前运行的 relay-vision 实例并打开默认浏览器。只想知道地址不打开浏览器：`node scripts/open-ui.mjs --print`
- **看页面顶栏**：页面右上角直接显示 `v1.4.3 · 端口 17321`
- **看状态文件**：`~/.kimi-code/relay-vision-port`，里面有 `{ port, url, pid, version }`
- **问 AI / 命令**：`/relay-vision:ui` 或“打开中转模型多模态与上下文配置页面”，返回并自动打开实际地址
- 新版本启动时如果发现 17321 被**旧版本** relay-vision 占着，会请旧实例退出并**自动接管 17321**（旧版本不支持让位时才会顺延到下一个端口）

### 自动打开（可选，默认关闭）

**默认不会自动弹出浏览器**——Kimi Code 启动、新开会话、恢复/归档会话时都不会弹窗，插件服务只是在后台提供页面。如果确实想要启动时自动打开，可以在页面「备份与恢复」里勾选“启动时自动打开配置页面”（`autoOpen: true`）；开启后，每次 Kimi Code 启动或新会话首次拉起插件服务时会用系统默认浏览器打开配置页面，30 分钟内重复启动不会重复弹窗。环境变量 `RELAY_VISION_AUTO_OPEN=0` 可强制关闭（即使设置为开启）。

浏览器关掉了想再开：直接访问收藏的 `http://127.0.0.1:17321/`，或输入 `/relay-vision:ui`（会弹出浏览器），或双击桌面快捷方式，或对 AI 说“打开中转模型多模态与上下文配置页面”。

### 手动打开方式

- 斜杠命令：`/relay-vision:ui` —— 调用 `open_config_ui` 工具，**自动用默认浏览器打开页面**，同时在对话里返回网址
- 或直接对 AI 说：**“打开中转模型多模态与上下文配置页面”**
- 或者在浏览器里直接打开/收藏固定地址 `http://127.0.0.1:17321/`（仅本机可访问；只要 Kimi Code 正在运行且插件 MCP 服务已启动就能访问）
- Kimi Code 的 `/plugins` 详情页里也附了 `tryPrompts`（如“打开中转模型多模态与上下文配置页面”），点击后由 AI 调用 `open_config_ui` 弹出页面

> 说明：Kimi Code 的插件清单目前不支持在 `/plugins` 面板里放自定义按钮或自定义设置页，所以“按钮”是通过斜杠命令/菜单、固定网址收藏、桌面快捷方式、页面里的「启动与说明」和 tryPrompts 来实现的；自动打开默认关闭，可在页面里开启。

### 单个模型

1. 左侧按 provider 分组列出 `config.toml` 里的全部模型；可搜索，勾选“只看中转 provider”过滤。
2. 点击模型名称进入详情（页面默认选中默认模型，但不会改任何东西）。
3. 右侧显示该模型的 `provider`、上游模型 ID、`base_url`，以及主配置 / `overrides` / 当前生效的 `capabilities` 和 `max_context_size`。
4. **上下文大小**：点击预设按钮（4K ~ 1M），或在输入框里填自定义正整数 token 数。
5. **多模态能力**：手动勾选/取消 `image_in`、`video_in`、`audio_in`。
6. 可选勾选“同步写入 overrides”：同时写 `[models."<别名>".overrides]`，防止 `/provider refresh` 刷新目录时把 `capabilities` 覆盖回去。如果该模型本来就有 overrides 里的 `capabilities` / `max_context_size`，会自动一起更新。
7. 点击 **保存到这个模型**。页面会显示变更前后对比、备份路径，并提醒 `/reload` 或新开会话。
8. 需要删除该模型时，点击 **删除此模型** → 弹窗确认 → 自动备份后从 `config.toml` 移除（包括它的 overrides 小节）。默认模型不能删除。

### 批量操作（按供应商或按勾选）

- **按供应商**：在左侧点击供应商名称（例如 `zzzxin xin（zzzxin.xin） … 批量设置 →`），进入“批量设置”面板，该 provider 下所有模型默认全选，可在列表里取消勾选其中某些。
- **按勾选**：在左侧模型列表里勾选任意多个模型 → 底部出现“已选 N 个模型” → 点击 **批量设置**。
- 批量面板里可以：
  - 点击 **全选 / 全不选**；
  - 选择上下文预设或输入自定义值（留空 = 不修改上下文）；
  - 对 `image_in` / `video_in` / `audio_in` 分别选择 **不修改 / 开启 / 关闭**；
  - 勾选“同步写入 overrides”；
  - 点击 **应用到所选模型**：整批修改一次性写入（只写一次文件、只生成一份备份）；
  - 或点击 **删除所选模型**：弹窗确认后批量删除（包含默认模型时会整批拒绝并提示先切换默认模型）。

### 提供商设置（自定义 provider 字段）

左侧每个供应商标题下方有 **编辑提供商** 按钮，点击进入提供商详情：

- 显示 provider id、模型数量、`api_key` 脱敏值（例如 `sk-…ctSJ`；完整 key 不会回传到页面）。
- 可编辑字段：
  - `display_name`（文本）
  - `type`（下拉：`openai`、`openai_responses`、`kimi`、`anthropic`、`google-genai`、`vertexai`、`bedrock`，当前值不在列表时自动补上）
  - `base_url`（文本，需以 `http://` 或 `https://` 开头）
  - `api_key`（文本框，**留空表示不修改**，输入新值才会替换；placeholder 显示当前脱敏值）
- 点击 **保存提供商设置**：只改动有变化的字段，写入前自动备份（reason = `provider-edit`），保存后显示变更字段、当前值和备份路径。

### 备份与恢复（防误操作）

顶栏 **备份与恢复** 按钮进入备份面板：

- **自动备份**：每次单模型保存（`model-save`）、批量修改（`batch-update`）、删除模型（`delete`）、修改提供商（`provider-edit`）、恢复备份之前（`pre-restore`）都会自动把当时的 `config.toml` 备份到 `~/.kimi-code/backups/`，文件名形如 `config.toml.<时间戳>.<原因>.bak`。旧格式 `config.toml.<时间戳>.bak` 也会被列出（标记为“历史备份”）。
- **备份列表**：按时间倒序显示，每条包含来源标签、文件名、时间、当时模型数量、当时默认模型、文件大小；内容无效的备份会标记且禁用恢复。
- **恢复**：点击某条备份的 **恢复** → 弹窗确认 → 先把**当前**配置自动备份一份（`pre-restore`）→ 用备份内容**整份覆盖**当前 `config.toml` → 校验能正常解析 → 重新读取状态并提示 `/reload` 或新开会话。恢复动作本身也能通过 `pre-restore` 备份撤回；正在恢复的那份备份在清理时受保护，不会被删掉。
- **手动删除**：每条备份有 **删除** 按钮，确认后删除该备份文件（不可恢复）。
- **保留策略**：可设置“只保留最近 N 份备份”（1–500，默认 20，保存在 `~/.kimi-code/relay-vision-settings.json`）。每次新建备份后自动清理超出 N 份的最旧备份；把 N 调小会立即触发清理。手动删除会直接删掉对应文件，不要求它是最旧的。
- **启动自动打开**：同一个面板里可勾选/取消“启动时自动打开配置页面”（存为 `autoOpen`，**默认关闭**，避免新会话/恢复归档会话时弹出打扰）；开启后 30 分钟内重复启动不会重复弹窗。环境变量 `RELAY_VISION_AUTO_OPEN=0` 可强制关闭。

## 写入内容示例

修改前：

```toml
[providers."zzzxin xin"]
display_name = "zzzxin.xin"
base_url = "https://zzzxin.xin/v1"
type = "openai"
api_key = "sk-...真实key..."

[models."zzzxin xin/deepseek-v4.1-flash-1214"]
provider = "zzzxin xin"
model = "deepseek-v4.1-flash-1214"
max_context_size = 256000
capabilities = [ "tool_use", "thinking" ]
adaptive_thinking = true
```

在页面里把 `base_url` 改为 `https://zzzxin.xin/v2`、上下文选 512K、只勾选“图片输入”保存后：

```toml
[providers."zzzxin xin"]
display_name = "zzzxin.xin"
base_url = "https://zzzxin.xin/v2"
type = "openai"
api_key = "sk-...真实key..."

[models."zzzxin xin/deepseek-v4.1-flash-1214"]
provider = "zzzxin xin"
model = "deepseek-v4.1-flash-1214"
max_context_size = 524288
capabilities = [ "tool_use", "thinking", "image_in" ]
adaptive_thinking = true
```

勾选“同步写入 overrides”时，文件末尾还会多出：

```toml
[models."zzzxin xin/deepseek-v4.1-flash-1214".overrides]
capabilities = [ "tool_use", "thinking", "image_in" ]
```

编辑器按文本块做定点替换，不会重排或重写其他小节；写入前后都会重新解析并校验（模型数、provider 数、目标模型生效的 capabilities 和 max_context_size、provider 字段必须与预期一致），校验不通过就中止写入。用 `\r\n` 的文件保持 `\r\n`。删除模型时整块移除 `[models."<别名>"]` 与 `[models."<别名>".overrides]`（如果存在），保留其他模型、provider、注释与顶层设置；不允许删除 `default_model` 指向的模型。

## 备份与回滚（文件位置）

- 备份目录：`~/.kimi-code/backups/`（若设置了 `KIMI_CODE_HOME`，则是 `$KIMI_CODE_HOME/backups/`）
- 保留策略与自动打开设置：`~/.kimi-code/relay-vision-settings.json`（如 `{ "backupKeep": 20, "autoOpen": false }`；`autoOpen` 默认 `false`）
- 自动打开节流时间戳：`~/.kimi-code/relay-vision-last-open`
- 当前服务端口记录：`~/.kimi-code/relay-vision-port`（`{ port, url, pid, version, reused }`，服务退出时若自己是监听方会清理）
- 也可以在命令行手动回滚：

```powershell
Copy-Item ~/.kimi-code/backups/config.toml.2026-12-20T11-30-00-000Z.delete.bak ~/.kimi-code/config.toml -Force
```

## 端口被占用了会怎样

- 首选 `http://127.0.0.1:17321/`。启动时先探测这个端口：
  - 如果上面跑着**同版本**的 relay-vision 配置页面（比如另一个 Kimi Code 会话已经启动了插件服务），直接**复用**它的地址，不会再起第二个 HTTP 服务；
  - 如果上面是**旧版本** relay-vision 实例：先请求旧实例让出端口（`/api/shutdown`）并**接管该端口**；旧实例不支持让位时才顺延到下一个端口；
  - 如果被**其他程序**占用，自动顺延尝试 `17322`、`17323` … 一直到 `17341`；
  - 如果 17321~17341 全被占用，就请操作系统分配一个临时空闲端口（端口号不固定，以 `open_config_ui` 返回的地址 / 自动打开的浏览器地址 / `open-ui.cmd` 探测结果为准）。
- 实际地址会写在 `~/.kimi-code/relay-vision-port`（`{ port, url, pid, version, reused }`），也可以随时问 AI“打开中转模型多模态与上下文配置页面”拿到当前地址。
- 也可以先用环境变量 `RELAY_VISION_PORT=18000` 指定起始端口（插件服务继承 Kimi Code 进程的环境变量）。
- 更新插件后如果发现地址变成了 17322/17323：通常是旧版本会话留下的 relay-vision 实例还占着 17321。彻底退出并重启 Kimi Code（或结束旧会话）后，新版会重新占用 17321；新版之间会自动复用同一个地址，不再堆积。

## 安全说明

- Web 服务只监听 `127.0.0.1`，不对外网开放，不发起任何外部网络请求。
- 页面内嵌一次性 CSRF token，所有 POST 接口校验 `x-csrf-token` 和 `Origin`，防止其他网页跨站调用。
- 唯一会写的文件是 `config.toml`、`backups/` 下的备份、以及保留策略设置文件 `relay-vision-settings.json`。
- **完整 `api_key` 不会回传到页面**：`/api/state`、`/api/provider` 等返回的都只是脱敏值（如 `sk-…ctSJ`）；更新 api_key 时页面只发新值，不回显旧值。
- 删除模型、删除备份、恢复备份在页面上都有确认弹窗；MCP 侧对应工具也需要你明确要求才会被调用（Skill 中做了约束）。
- 备份文件名校验严格限制在备份目录内（拒绝路径穿越、符号链接等）。

## 插件提供的 MCP 工具

| 工具 | 说明 |
| --- | --- |
| `open_config_ui` | 启动/复用本地 Web 页面，自动用默认浏览器打开，并返回 URL |
| `list_models` | 只读列出 provider、模型及当前生效的 `max_context_size` 与 capabilities |
| `batch_update_models` | 批量修改指定 `aliases` 的 `context_size` 和/或 `image_in`/`video_in`/`audio_in`（可选 `write_overrides`），一次写入、写前自动备份 |
| `set_model_capabilities` | 只修改指定 `alias` 一个模型的多模态能力（可选 `write_overrides`） |
| `delete_models` | 删除指定 `aliases` 的模型配置（含 overrides）；默认模型不可删除；写前自动备份 |
| `update_provider` | 修改指定 provider 的 `display_name` / `type` / `base_url` / `api_key`（api_key 留空表示不修改）；写前自动备份 |
| `list_backups` | 列出备份文件（时间、原因、模型数量、大小）和保留数量设置 |
| `restore_backup` | 把整份 `config.toml` 回滚到指定备份；恢复前自动生成 `pre-restore` 备份 |
| `delete_backup` | 手动删除指定备份文件 |

本地 HTTP API（仅 `127.0.0.1`，POST 需带页面里的 `x-csrf-token`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/` | 配置页面 |
| GET | `/api/state` | 读取 provider / 模型 / 能力 / 上下文状态（api_key 仅脱敏值） |
| GET | `/api/health` | 健康检查 |
| GET | `/api/backups` | 备份列表、备份目录、保留数量 |
| POST | `/api/models/batch` | `{ aliases, contextSize?, toggles?: {image_in, video_in, audio_in}, writeOverrides? }` |
| POST | `/api/models/delete` | `{ aliases }` |
| POST | `/api/model/capabilities` | 旧版单模型接口 `{ alias, toggles, writeOverrides }`（兼容保留） |
| POST | `/api/providers/update` | `{ provider, displayName?, type?, baseUrl?, apiKey? }` |
| POST | `/api/backups/restore` | `{ name }` 整份回滚 |
| POST | `/api/backups/delete` | `{ name }` 手动删除备份 |
| POST | `/api/backups/settings` | `{ keep }` 设置保留最近 N 份（1–500） |

## 打包分发

在插件目录运行：

```bash
node scripts/pack.mjs
```

会在 `dist/relay-vision-<version>.zip` 生成可分发的 zip（Windows 用 `Compress-Archive`，macOS/Linux 用 `zip`）。把 zip 发给别人，对方在 Kimi Code 里 `/plugins install <zip 路径或 URL>`，然后 `/reload` 或新开会话即可。

也可以把整个目录推到 GitHub 仓库（或作为 release 资产），用 `/plugins install https://github.com/<owner>/<repo>` 安装。

## 目录结构

```
relay-vision/
├── kimi.plugin.json        # 插件清单（MCP 服务、skill、command、界面文案）
├── locales/                # zh-CN / en-US 界面文案
├── skills/relay-vision/    # Skill：告诉 AI 何时以及如何用本插件
├── commands/ui.md          # 斜杠命令 /relay-vision:ui
├── mcp/server.mjs          # MCP stdio 服务 + 本地 HTTP 服务
├── lib/config.mjs          # config.toml 解析、定点编辑、上下文/能力批量更新、provider 编辑、删除、备份/恢复/保留策略、校验
├── web/                    # 配置页面（index.html / app.js / style.css）
├── scripts/pack.mjs        # 打包 zip
├── scripts/open-ui.mjs     # 查找并打开当前配置页面（--print 只打印地址）
├── open-ui.cmd / open-ui.sh # 双击启动脚本（Windows / macOS·Linux）
├── package.json
├── LICENSE
└── README.md
```

## 常见问题

- **AI 说找不到 `open_config_ui` 工具**：插件安装后需要 `/reload` 或新会话；再检查 `/plugins mcp enable relay-vision relay-vision` 是否启用。
- **提示 MCP 服务启动失败 / 找不到 node**：确认 `node --version` ≥ 18，并确保安装 Kimi Code 的用户 PATH 里能找到 `node`。
- **每次都要手动打开太麻烦**：直接收藏 `http://127.0.0.1:17321/`（只要 Kimi Code 开着就能点开），或双击桌面快捷方式 `Kimi Code中转模型配置`，或在 Kimi Code 输入 `/relay-vision:ui`。如果确实想要启动时自动弹页面，可在「备份与恢复」里勾选“启动时自动打开配置页面”（默认关闭，避免恢复/归档会话时被弹窗打扰；`RELAY_VISION_AUTO_OPEN=0` 可强制关闭）。
- **页面打不开**：默认端口 17321 被占用时会顺延（同版本实例会复用，其他程序占用则依次尝试 17322~17341，全占满则用系统临时端口）；请用 `/relay-vision:ui`、桌面快捷方式 `Kimi Code中转模型配置`（或 `node scripts/open-ui.mjs --print`），或问 AI 返回的实际地址；实际端口记录在 `~/.kimi-code/relay-vision-port`。页面 token 每次服务启动都会更换，服务重启后刷新一下页面。
- **改了配置但发图仍被替换**：配置改动只在 `/reload` 或新会话后生效；另外确认上游中转接口本身真的支持 `image_url`（可用一张纯色测试图验证）。
- **改完 provider 的 base_url 后连不上**：用备份恢复（页面“备份与恢复”里找到 `provider-edit` 之前的那份备份恢复，或恢复 `pre-restore`），然后 `/reload`。
- **删错模型 / 改错上下文**：打开“备份与恢复”，把对应操作之前的备份恢复即可；恢复前系统会自动再备份当前配置，所以恢复后反悔也能再撤销。
- **找不到某份旧备份了**：备份只保留最近 N 份（默认 20），可在“备份与恢复”里调大 N；被自动清理或手动删除的备份无法找回。
- **删除模型时报“不能删除默认模型”**：先把 `config.toml` 里的 `default_model` 改成别的模型。
- **已知边界**：解析器面向常规 `config.toml` 写法（`[models."别名"]`、`[providers.xxx]`、单行或多行字符串数组形式的 `capabilities`）；不支持在 `capabilities` 数组里写跨行字符串、内联表等非常规写法，也假设一个模型只有一个 `[models."别名"]` 小节。遇到无法解析时保存会校验失败并中止写入，不会破坏文件。
- **`/provider refresh` 后能力或上下文被覆盖**：在页面里对该模型（或整批）再次保存并勾选“同步写入 overrides”，或者之前保存时就勾选它。

## 许可

MIT
