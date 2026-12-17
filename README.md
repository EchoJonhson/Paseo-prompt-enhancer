<div align="center">

<img src="docs/readme/hero-banner.svg" alt="◇ Prompt Enhancer" width="100%" />

<br /><br />

<p>
  <img src="https://img.shields.io/badge/PASEO-%E2%89%A5%200.18.0-0B1226?style=for-the-badge&labelColor=050814&color=0EA5E9" alt="Paseo >= 0.18.0" />
  <img src="https://img.shields.io/badge/NODE-24%20LTS-0B1226?style=for-the-badge&labelColor=050814&color=6366F1" alt="Node 24" />
  <img src="https://img.shields.io/badge/LOCAL%20CLI-Codex%20%C2%B7%20Claude-0B1226?style=for-the-badge&labelColor=050814&color=8B5CF6" alt="Local CLI: Codex and Claude Code" />
  <img src="https://img.shields.io/badge/DIRECT%20API-Responses%20%C2%B7%20Chat%20%C2%B7%20Messages-0B1226?style=for-the-badge&labelColor=050814&color=10B981" alt="Direct API Protocols" />
  <img src="https://img.shields.io/badge/LICENSE-MIT-0B1226?style=for-the-badge&labelColor=050814&color=475569" alt="MIT License" />
</p>

<h1>◇ 提示词优化 · Prompt Enhancer</h1>

<p>
  <strong>在 Paseo 或 Bots 输入框点击 ◇，直接改写草稿，或先澄清关键细节。</strong><br />
  采纳后只替换草稿，由你决定何时发送。<br />
  <sub>Refine your draft in Paseo or Bots, review it and send it when you’re ready.</sub>
</p>

<p>
  <a href="#demo"><code>01 · 交互示例</code></a> ·
  <a href="#modes"><code>02 · 优化模式</code></a> ·
  <a href="#models"><code>03 · 模型连接</code></a> ·
  <a href="#install"><code>04 · 本地安装</code></a> ·
  <a href="#setup"><code>05 · 开启项目</code></a> ·
  <a href="#privacy"><code>06 · 隐私边界</code></a> ·
  <a href="docs/backup-and-rollback.md"><code>07 · 备份回滚</code></a> ·
  <a href="#dev"><code>08 · 开发测试</code></a>
</p>

</div>

> [!IMPORTANT]
> **1.0.0 使用独立插件 ID `paseo-prompt-enhancer`。** 本插件基于 Bots 扩展，包含聊天、记忆、团队、例行任务、技能与工具。无需预装原版 Bots。本插件独立保存数据和设置，不迁移原版或早期扩展版（`paseo-bots`）的内容，请保留原安装并查看[备份与回滚指南](docs/backup-and-rollback.md)。

<p align="center">
  <img src="docs/readme/divider.svg" alt="" width="100%" />
</p>

<a id="demo"></a>

## ◇ `01 // SIGNAL REFRACTION` · 交互示例

<p align="center">
  <img src="docs/readme/signal-flow.svg" alt="Signal Refraction Pipeline: Raw Draft -> Prism Probe -> Constraint Lock -> Verified Spec" width="100%" />
</p>

下面以一次 **智能（Smart）** 优化为例。文案为示意，实际输出会随上下文变化。

| 阶段 | 状态标识 | 交互与输出 |
| :--- | :--- | :--- |
| **01 · 原始输入** | `RAW DRAFT` | `帮我给订单列表加个导出。` |
| **02 · 歧义探测** | `PRISM PROBE` | 导出哪些订单？　**当前页** / **全部筛选结果** / **勾选项** |
| **03 · 边界锁定** | `CONSTRAINT LOCK` | 选「全部筛选结果」。导出 CSV，只要订单号、下单时间和实付金额，别改列表。 |
| **04 · 规范预览** | `VERIFIED SPEC` | 在订单列表增加 CSV 导出。沿用当前筛选条件，包含所有匹配订单，跨页也要导出。只保留订单号、下单时间和实付金额三列。保持列表现有的展示和分页行为。验收时，筛选出 37 条、每页显示 20 条，导出的文件应有 37 行数据，且不含筛选范围外的订单。 |

> **人机协同保障（Human-in-the-Loop）**
> - 预览结果支持**直接编辑、复制、重新生成或继续完善**；不想回答追问时可点 **跳过并生成**（留意「待确认草案」提示）。
> - 优化期间若修改过原文，采纳前会**再次确认**；采纳后、继续编辑前可一键 **撤销**；取消或生成失败时**完整保留原稿**。

<p align="center">
  <img src="docs/readme/divider.svg" alt="" width="100%" />
</p>

<a id="modes"></a>

## ◇ `02 // PRISM MODES` · 三态优化模式与入口

<table width="100%">
  <thead>
    <tr>
      <th width="33%" align="left">⚡ <code>MODE 01</code> · 快速（Quick）</th>
      <th width="34%" align="left">◇ <code>MODE 02</code> · 智能（Smart · 默认）</th>
      <th width="33%" align="left">🛰️ <code>MODE 03</code> · 深度（Deep）</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td valign="top">
        <strong>适用场景</strong><br />
        目标已经明确，只想把表达整理得更清晰、可执行。<br /><br />
        <strong>运行机制</strong><br />
        直接输出改写结果，<strong>不追问</strong>，不读取工作区文件、历史对话或联网资料（仍会发送本次输入与已有优化问答）。
      </td>
      <td valign="top">
        <strong>适用场景</strong><br />
        想法还不够具体，不确定遗漏了哪些边界条件。<br /><br />
        <strong>运行机制</strong><br />
        仅在存在<strong>影响实现结果的歧义</strong>时追问；若需求过于复杂，自动建议转入深度讨论。
      </td>
      <td valign="top">
        <strong>适用场景</strong><br />
        范围、约束、异常流和验收标准需要多轮对齐。<br /><br />
        <strong>运行机制</strong><br />
        在独立面板中逐轮补充细节，任何时候均可点击<strong>「直接生成预览」</strong>收敛输出。
      </td>
    </tr>
  </tbody>
</table>

> 三种模式均依赖模型服务；若原稿信息已足够完整，可能直接返回「无需改写」。

### 精准选择触发入口

| 入口位置 | 触发方式 | 上下文与项目归属规则 |
| :--- | :--- | :--- |
| **Paseo 官方输入框** | 已有 Agent 对话优先点击输入框上方 **◇ 胶囊** | 工具栏按钮仅在能唯一匹配当前输入框时使用项目上下文；新草稿或分屏归属不明时请查看面板提示。 |
| **Bots 普通聊天** | 点击输入框工具栏中的 **◇** | 完整模式要求本地主机当前对话已关联到启用项目的工作区；远程 Bot、未关联或未开启项目时，需主动选择「纯文字快速优化」。 |
| **项目需求架构师** | 独立工作区助手聊天 | 适合先彻底聊清复杂需求再复制到目标对话。每个工作区按需创建并复用独立助手，此界面隐藏 `◇` 避免循环优化。 |

<p align="center">
  <img src="docs/readme/divider.svg" alt="" width="100%" />
</p>

<a id="models"></a>

## ◇ `03 // MODEL CONNECTIONS` · 双通道模型连接

<p align="center">
  <img src="docs/readme/architecture-matrix.svg" alt="Dual-Channel Model Connection Matrix: Follow Template, Local CLI Sandbox, Direct HTTP API" width="100%" />
</p>

在 Paseo 命令中心打开 **项目需求架构师设置 → ◇ 优化模型连接**。此处的配置**仅作用于 ◇ 提示词优化**，不会修改需求架构师或普通聊天的模型。

> [!TIP]
> **本地已配置 Codex / Claude Code 第三方中转？**
> 无需重新登录官方账号，也无需重复填写 API Key。保持默认的 **跟随模板**，确认模板已选定对应 CLI，点击 **重新检测** 查看配置来源，再点 **真实测试** 即可验证。测试支持直接对未保存表单发起一次最小真实请求（可能产生少量模型费用）；确认无误后点击 **保存连接** 生效。

| 连接通道 | 路由机制与模型优先级 | 典型场景 |
| :--- | :--- | :--- |
| **`CH-01` 跟随模板**（默认） | 沿用全局模板的 Provider 与思考强度。模型按 **模板指定 → CLI 用户配置 → CLI 默认值** 依次回落。 | 开箱即用，直接复用现有 CLI 或中转站 |
| **`CH-02` 本地 CLI** | 独立指定 Codex 或 Claude Code、模型与思考强度。模型留空时优先取 CLI 用户配置，再取 CLI 默认值。 | 优化模型与日常对话模型分离 |
| **`CH-03` 自定义 API** | Paseo daemon 直接发起 HTTP 请求，**无需安装本地 CLI**。支持手填任意自定义模型 ID，或在服务支持时点 **获取模型**。 | 独立 API Key、无 CLI 环境、第三方中转网关 |

### `CH-02` · 复用本地 CLI（官方账号 / 第三方中转）

前两种模式均读取 **运行 Paseo daemon 的系统账户** 的用户级配置文件；当存在可用中转凭据时，无需官方 CLI 登录：

- **Codex**：读取 `~/.codex/config.toml`（支持 `CODEX_HOME`）。第三方中转通过顶层 `model_provider` 指向具名 Responses 服务，凭据支持 `env_key` 或 `experimental_bearer_token`，额外请求头仅允许 `X-OpenAI-Actor-Authorization`（凭据仅通过子进程专用环境变量传递）。暂不支持 profile 或认证命令。
- **Claude Code**：读取 `~/.claude/settings.json`（支持 `CLAUDE_CONFIG_DIR`）。中转地址与单一 `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` 须同在文件 `env` 或同在 daemon 环境中。不支持认证脚本、Bedrock、Vertex、Foundry 及受管路由覆盖。

> 官方账户可通过 `claude auth status` / `codex login status` 自检，按需执行 `claude auth login` / `codex login`。连接失败时请优先核查 daemon 的 `PATH`、配置来源与模型 ID；优化器**绝不会自动降级或静默切换至其他供应商**。

### `CH-03` · 自定义 API 直连协议与密钥管理

选择协议与鉴权方式（`Bearer` 或 `x-api-key`），填写 HTTPS 地址并核对面板实时计算的 **最终请求地址**（HTTP 仅限本机回环地址）。仅填域名时自动补全 `/v1`，自定义中转路径前缀会完整保留。

| API 协议 | 默认规范化端点 | 典型兼容服务 |
| :--- | :--- | :--- |
| **OpenAI Responses** | `/v1/responses` | OpenAI Responses API、Codex 兼容中转站 |
| **OpenAI Chat Completions** | `/v1/chat/completions` | OpenAI 兼容网关与主流第三方聚合 API |
| **Anthropic Messages** | `/v1/messages` | Anthropic 官方 API、Claude Code 兼容网关 |

| 凭据模式 | 存储与生命周期 | 适用方式 |
| :--- | :--- | :--- |
| **会话内存（Session）** | 仅驻留插件进程内存，**不写入磁盘或普通设置**；密钥绑定目标端点、协议与鉴权方式，插件重载或 daemon 重启后需重新输入。点击 **清除** 可移除连接与会话密钥并恢复跟随模板。 | 临时调试、快速体验 |
| **环境变量（Daemon）** | 在 daemon 启动环境中同时注入两个固定变量，密钥与目标路径严格绑定（界面地址规范化后必须一致）。 | 长期稳定运行 |

```bash
export PASEO_ENHANCER_BASE_URL="https://gateway.example.com/v1"
export PASEO_ENHANCER_API_KEY="<由运行环境安全注入>"
```

> **端点隔离保护**：若密钥仅绑定完整生成端点（如 `.../v1/responses`），插件会自动拦截向同级 `/models` 发送该密钥的请求，请直接手填模型 ID 并执行真实测试。切勿在 URL、模型名、仓库或 Issue 中写入密钥。

<p align="center">
  <img src="docs/readme/divider.svg" alt="" width="100%" />
</p>

<a id="install"></a>

## ◇ `04 // DEPLOYMENT` · 本地安装

在运行 Paseo daemon 的主机上操作（示例适用于 macOS / Linux 的 Bash 或 Zsh）。需具备 Git、Node.js 与 npm（建议使用与 CI 一致的 **Node.js 24**）。插件清单要求 **Paseo ≥ 0.18.0**（官方输入框入口依赖客户端提供对应插件接口；本地核对版本为 Paseo CLI `0.21.5`）。

先在 Paseo 设置中启用插件。插件代码使用主机账户的权限运行，安装前请审查来源。确认目标主机，并检查是否已安装 `paseo-prompt-enhancer`。

```bash
paseo --version
paseo daemon status
paseo plugin ls
```

**首次安装时二选一。** 如果列表中已有 `paseo-prompt-enhancer`，请先看[更新与回滚](docs/backup-and-rollback.md)。如果只有 `paseo-bots`，可保留它。请为新插件使用独立目录和下方的新 ID。

**方式 A · 托管 Git 安装**　Paseo 根据清单执行 `npm ci --omit=dev --ignore-scripts`，按 `npm-shrinkwrap.json` 准备运行依赖。

```bash
paseo plugin install git:https://github.com/EchoJonhson/Paseo-prompt-enhancer.git --id paseo-prompt-enhancer
```

**方式 B · 本地目录安装**　目录由你维护。使用独立路径并保留源码、依赖和当前提交号。

```bash
git clone --branch main https://github.com/EchoJonhson/Paseo-prompt-enhancer.git
cd Paseo-prompt-enhancer
git rev-parse HEAD
npm ci --omit=dev --ignore-scripts
paseo plugin install "$PWD" --id paseo-prompt-enhancer
```

**核对安装**　确认状态为 `running`，来源与所选方式一致。重新打开客户端会话，在[模型连接](#models)中核对目标服务。

```bash
paseo plugin ls paseo-prompt-enhancer
paseo plugin logs paseo-prompt-enhancer
```

<p align="center">
  <img src="docs/readme/divider.svg" alt="" width="100%" />
</p>

<a id="setup"></a>

## ◇ `05 // WORKSPACE INIT` · 开启项目

1. **配置全局模板**：在 Paseo 命令中心搜索 **项目需求架构师设置** → 在「全局模板」选择 Claude 或 Codex（模型可留空，选用优先级见 [模型连接](#models)）→ 点击 **保存模板**（同主机已启用项目共享该模板）。
2. **启用目标项目**：在「项目管理」中打开指定项目（新项目默认关闭）。展开项目后可点击工作区旁的 **打开** 进入独立需求架构师聊天，或在当前工作区运行命令 **打开项目需求架构师**。
3. **检查增强开关**：在 **设置 → 插件** 中找到本插件的「提示词优化」设置 核对总开关与默认模式；按需读取历史与联网核实默认开启，可按需单独关闭。
4. **验证工作流**：回到普通 Agent 输入框，输入需求草稿并点击 `◇`。确认面板显示「已连接项目」后再使用智能或深度模式；若仅需文字润色，未关联项目时可显式选择 **纯文字快速优化**。

<p align="center">
  <img src="docs/readme/divider.svg" alt="" width="100%" />
</p>

<a id="privacy"></a>

## ◇ `06 // SECURITY & PRIVACY` · 隐私边界与隔离策略

> [!CAUTION]
> **本地 CLI 与直连 API 均会将请求发送至你所选定的模型服务（包括第三方中转站）。** 草稿原文、补充回答、模板与所选上下文均可能包含在请求中。请在触发优化前移除密钥、个人隐私或禁止外发的机密信息；关闭联网核实仍会调用模型服务。

| 边界维度 | 严格范围与技术限制 |
| :--- | :--- |
| **工作区上下文** | 服务端复核项目、工作区与传入 Agent 的真实归属。智能与深度模式仅摘录当前工作区根目录的 `README.md`、`AGENTS.md`（有限截断），以及至多 **3 个** 已审核且内容校验通过的模板技能说明。 |
| **对话历史** | 仅在允许读取且原稿明确提及前文时，最多提取当前对话最近 **4 条** 符合条件的消息摘录。附件保留在输入框，**优化请求不上传附件内容**。 |
| **公开版本核实** | 仅在涉及版本或兼容性问题时，按预设包名查询 npm 注册表（如 React、Vite、TypeScript）。查询地址不含草稿或项目路径，**无通用网页搜索或任意链接抓取**。 |
| **沙箱与执行能力** | 使用本地 CLI 时，`◇` 在临时目录中运行。Claude 禁用工具；Codex 请求只读沙箱、禁止审批并尝试关闭工具（尚未验证能否完全隔离所有工具）。仅支持内置 Claude / Codex 路径且需 CLI 支持所需隔离参数，不支持 Paseo 自定义提供商。直连 API 不启动任何 CLI 进程。 |

<sub>以上限制针对 <strong>◇ 提示词优化请求</strong>。需求架构师聊天使用独立 Agent 流程，普通 Bots 可按配置使用工具、记忆与例行任务，请分别审查权限。单次优化超时约 50 秒，如遇 CLI 参数不兼容请升级 CLI，超时后可精简输入重试。</sub>

<p align="center">
  <img src="docs/readme/divider.svg" alt="" width="100%" />
</p>

<a id="dev"></a>

## ◇ `07 // OPERATIONS & DEV` · 备份、回滚与开发测试

### 备份与回滚

更新前等待活动任务结束，记录来源和提交号，按插件 ID 分开备份。要回到原版 Bots，可停用本插件并重新启用先前保留的原版，无需复制数据。

👉 **[查看完整备份、切换与回滚步骤 (`docs/backup-and-rollback.md`)](docs/backup-and-rollback.md)**

### 本地开发与验收指令

```bash
npm ci
npm run typecheck
npm test
npm run check:release
```

<details>
<summary><strong>📂 展开源码架构索引 · Source Map</strong></summary>

<br />

| 模块路径 | 职责说明 |
| :--- | :--- |
| [index.client.tsx](index.client.tsx) / [index.server.ts](index.server.ts) | 插件客户端与服务端主入口 |
| [client/enhance/](client/enhance/) | `◇` 面板交互、模型连接设置界面与草稿预览 / 取消 / 撤销状态机 |
| [server/enhance.ts](server/enhance.ts) | 提示词优化核心编排与上下文组装 |
| [server/enhance/connection.ts](server/enhance/connection.ts) | 双通道模型连接管理、凭据绑定与连接探测 |
| [server/project-bots.ts](server/project-bots.ts) | 项目与工作区归属绑定校验 |
| [tests/enhance-ui.test.tsx](tests/enhance-ui.test.tsx) / [tests/enhance-server.test.ts](tests/enhance-server.test.ts) | 核心前端交互与服务端回归测试 |

- `npm run check:release` 仅执行 npm 打包预检，核对版本与发布资源，**不会发布 npm 包**。
- 插件 ID 和包名均为 `paseo-prompt-enhancer`，首版为 `1.0.0`。GitHub Actions 自动发布任务仅在上游仓库运行。

</details>

<p align="center">
  <img src="docs/readme/divider.svg" alt="" width="100%" />
</p>

<div align="center">

### 致谢与开源许可

基于 Ondrej Rehacek 的 [oliexe/paseo-bots v0.6.0](https://github.com/oliexe/paseo-bots/tree/v0.6.0) 扩展，感谢上游提供完整的 Bots 实现与界面资源。<br />
沿用 [MIT 许可证](LICENSE)，完整保留原作者版权声明。本插件的功能、权限与数据说明见 [中文概览](OVERVIEW.zh-CN.md) 与 [English Overview](OVERVIEW.md)。

<br />

<sub><code>◇ PASEO PROMPT ENHANCER · OPTICAL REQUIREMENT REFINEMENT FOR PASEO</code></sub>

</div>
