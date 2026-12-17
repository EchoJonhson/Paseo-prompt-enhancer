<div align="center">

# ◇ Paseo Prompt Enhancer

**在发送前，把一句模糊的想法整理成能验收的需求。**

A full Paseo Bots fork that helps you clarify, preview and refine prompts before sending.

[示例 · Demo](#示例) · [安装 · Install](#本地安装) · [项目 · Setup](#开启项目) · [隐私 · Privacy](#隐私边界) · [回滚 · Rollback](docs/backup-and-rollback.md) · [开发 · Dev](#开发与测试)

</div>

在 Paseo 或 Bots 输入框写下草稿，点 **◇**。可以直接改写，也可以先回答关键问题。**采纳只替换草稿，发送由你决定。**

> [!IMPORTANT]
> 这是包含 Bots 原有聊天、记忆、团队、例行任务、技能和工具的完整扩展版。沿用插件 ID `paseo-bots`，同一主机只能配置一份。已安装 Bots 的用户请先看[备份与回滚](docs/backup-and-rollback.md)。上游 npm 包不包含本仓库的扩展。

## 示例

下面用一次「智能」优化演示交互，文案为示意，模型实际回答会有差异。

| 步骤 | 你会看到什么 |
| :--- | :--- |
| **01　输入** | 帮我给订单列表加个导出。 |
| **02　澄清** | 导出哪些订单？　**当前页** / **全部筛选结果** / **勾选项** |
| **03　补充** | 选「全部筛选结果」。导出 CSV，只要订单号、下单时间和实付金额，别改列表。 |
| **04　预览** | 在订单列表增加 CSV 导出。沿用当前筛选条件，包含所有匹配订单，跨页也要导出。只保留订单号、下单时间和实付金额三列。保持列表现有的展示和分页行为。验收时，筛选出 37 条、每页显示 20 条，导出的文件应有 37 行数据，且不含筛选范围外的订单。 |

预览可以直接编辑、复制、重新生成或继续完善。不想回答时可点 **跳过并生成**，留意「待确认草案」。优化期间若改过原文，采纳前会再次确认。采纳后、继续编辑前可以 **撤销**。取消或生成失败时保留原稿。

## 选哪个模式

| 模式 | 什么时候用 | 如何处理 |
| :--- | :--- | :--- |
| **快速 · Quick** | 目标明确，只想把话说清楚 | 直接给出结果，不追问，不取工作区文件、历史或联网资料。 |
| **智能 · Smart**（默认） | 不确定还缺哪些信息 | 遇到影响结果的歧义才追问，复杂需求可转入深度讨论。 |
| **深度 · Deep** | 范围、约束和验收标准要分几次确认 | 在独立面板逐轮补充，可随时选择「直接生成预览」。 |

三种模式都需要模型服务。信息已足够时可能返回「无需改写」。快速模式仍会发送本次输入和已有的优化问答。

### 找到正确的入口

- **Paseo 官方输入框**　已有 Agent 对话优先点输入框上方的 **◇ 胶囊**。工具栏按钮只有在能唯一匹配当前输入框时才使用项目上下文。新草稿、分屏归属不明时，请看面板提示。
- **Bots 普通聊天**　点输入框工具栏的 **◇**。完整模式要求本地主机上的当前对话能关联到已启用的工作区。远程 Bot、未关联项目或项目未开启时，需要主动选择「纯文字快速优化」。
- **项目需求架构师**　适合单独聊清需求，再把结果复制到目标对话。每个工作区按需创建并复用独立助手，这类聊天隐藏 ◇，避免重复优化。

## 本地安装

在运行 Paseo daemon 的主机上操作。示例适用于 macOS / Linux 的 Bash 或 Zsh。需要 Git、Node.js 和 npm，建议使用与 CI 一致的 Node.js 24。插件清单要求 Paseo ≥ 0.18.0，官方输入框入口还依赖客户端提供对应插件接口。本地核对使用 Paseo CLI 0.21.5。

**1. 确认主机，下载本仓库。** 在 Paseo 设置中启用插件。安装前请审查来源，Paseo 插件能以主机用户权限运行代码。

```bash
paseo --version
paseo daemon status
paseo plugin ls
git clone --branch main https://github.com/EchoJonhson/Paseo-prompt-enhancer.git
cd Paseo-prompt-enhancer
npm ci
git rev-parse HEAD
```

**2. 仅首次安装时执行。** 若列表中已有 `paseo-bots`，跳到[备份与回滚](docs/backup-and-rollback.md)。目录安装直接引用当前路径，请保留该目录和依赖。

```bash
paseo plugin install "$PWD" --id paseo-bots
paseo plugin ls paseo-bots
paseo plugin logs paseo-bots
```

确认状态为 `running` 且来源指向刚克隆的目录。重新打开客户端中的会话。若只更新了同一目录的代码，先备份，在没有活动任务时运行 `npm ci` 和 `paseo plugin reload paseo-bots`。

**3. 选择一个可用的 CLI。** 用运行 daemon 的同一系统账户检查登录，并确保 daemon 的 PATH 能找到所选程序。只需登录你要使用的那一个。

| 提供商 | 检查 | 未登录时执行 |
| :--- | :--- | :--- |
| Claude Code | `claude auth status` | `claude auth login` |
| Codex | `codex login status` | `codex login` |

在 Paseo 中启用对应提供商。◇ 使用需求架构师模板所选的提供商、模型和思考强度，可能与当前聊天不同。认证失败会提示处理，不会自动切换提供商。不要把令牌写进项目或贴到问题报告中。

## 开启项目

1. 在 Paseo 命令中心搜索 **项目需求架构师设置**。在「全局模板」选择 Claude 或 Codex，模型可留空使用提供商默认值，点 **保存模板**。同一主机上已启用的项目共享模板，修改会影响它们。
2. 在「项目管理」中开启指定项目。新项目默认关闭。展开项目后，点工作区旁的 **打开** 可进入独立的需求架构师聊天，也可在当前工作区用命令 **打开项目需求架构师**。
3. 在 **设置 → 插件 → Bots → 提示词优化** 检查总开关和默认模式。按需读取历史和联网核实默认开启，可分别关闭。
4. 回到普通 Agent 输入框，输入示例并点 ◇。看到「已连接项目」后再使用智能或深度。若只想处理文字，可在未关联项目时明确选择 **纯文字快速优化**。

## 隐私边界

**本地 CLI 会把请求交给配置的模型服务。** 原稿、补充回答、模板和选取的上下文都可能进入模型请求。请先移除密钥、个人信息和不允许外发的内容。关闭联网核实仍会调用模型。

| ◇ 可以参考什么 | 范围与限制 |
| :--- | :--- |
| 工作区 | 服务端复核项目、工作区与传入的 Agent 归属。智能和深度只取当前工作区根目录 `README.md`、`AGENTS.md` 的有限摘录，以及至多 3 个已审核且内容校验通过的模板技能说明。 |
| 历史 | 允许读取且原稿提到前文时，最多选取当前对话最近 4 条符合条件的消息摘录。附件保留在输入框，优化请求不上传附件内容。 |
| 公开资料 | 仅对版本或兼容性问题，用预设包名查询 npm 注册表，如 React、Vite、TypeScript。查询地址不包含草稿或项目路径。没有通用网页搜索或任意链接抓取。 |
| 执行能力 | ◇ 在临时目录调用 CLI。Claude 禁用工具。Codex 请求只读沙箱、禁止审批并尝试关闭工具，尚未验证能否完全隔离所有工具。仅支持内置 Claude、Codex 路径，CLI 必须支持所需隔离参数。自定义提供商及 Claude 的 Bedrock、Vertex、Foundry 环境不适用。 |

以上限制针对 **◇ 优化请求**。需求架构师聊天使用独立的 Agent 流程，普通 Bots 还可按配置使用工具、记忆和例行任务。请分别审查权限。若 CLI 参数不兼容，请更新 CLI。单次优化约 50 秒超时，失败后可以缩短输入再试。

## 备份与回滚

同 ID 安装无法直接覆盖。请等活动任务结束，保留旧版来源和目录，并将数据与设置备份到仓库外。确认备份可用后再切换。

[查看备份、切换及回滚步骤](docs/backup-and-rollback.md)

## 开发与测试

```bash
npm ci
npm run typecheck
npm test
npm run check:release
```

- 入口见 [客户端](index.client.tsx) 和 [服务端](index.server.ts)。[面板与草稿状态](client/enhance/) 处理预览、取消和撤销，[优化服务](server/enhance.ts) 组装上下文并调用 CLI，[项目绑定](server/project-bots.ts) 校验工作区归属。
- [界面测试](tests/enhance-ui.test.tsx) 和 [服务端测试](tests/enhance-server.test.ts) 覆盖关键交互。发布检查执行 npm 打包预检，核对版本和资源，不发布 npm 包。
- 本分支保留上游包名及版本元数据。识别扩展版请检查安装来源和 Git 提交。GitHub Actions 的发布任务仅在上游仓库运行。

## 致谢与许可

基于 Ondrej Rehacek 的 [oliexe/paseo-bots v0.6.0](https://github.com/oliexe/paseo-bots/tree/v0.6.0) 扩展，感谢上游提供完整的 Bots 实现与界面资源。沿用 [MIT 许可证](LICENSE)，保留原作者版权声明。原有 Bots 功能介绍见[中文概览](OVERVIEW.zh-CN.md)和 [English overview](OVERVIEW.md)。
