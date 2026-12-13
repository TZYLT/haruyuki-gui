# Haruyuki Desktop（春雪桌面端）

[English](README.en.md) · 简体中文

> [!WARNING]
> **AIGC 声明与使用说明**
>
> 本项目的代码与文档大量由 AI 辅助生成，再由人类维护者审阅、裁决与验证。AI 生成的内容可能包含逻辑错误、过时信息或安全缺陷；本项目按 **"AS IS"** 提供，使用或再分发前请自行审查、测试与评估风险。发现问题欢迎在仓库 issue 中反馈。

## 1. 这个项目是什么

**Haruyuki Desktop 是本地陪伴型 Agent 运行时 [Haruyuki](https://github.com/TZYLT/haruyuki) 的官方桌面应用（Electron）与 VS Code 扩展，两个端共享同一套核心协议、会话状态与页面正文。**

Haruyuki 面向长期相处与本地自持设计，具备前缀冻结、话题裁切、MemFS 记忆仓、被动召回与后台反思/Dream 等机制，纯命令行 TUI 难以长期承载全部工作流。本项目为它提供直观、可定制的图形工作区，让你能在桌面窗口或编辑器内完成日常对话、记忆浏览、成本洞察与系统管理。

### 我们的目标

| 目标                       | 含义                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **全能易用的双端工作区**   | 不仅是一个聊天窗口：覆盖对话、多栏布局、记忆图谱、话题、排程、Dream、检索、终端与设置，Desktop 与 VS Code 共享同一套页面实现。 |
| **完全本地自持**           | 不依赖任何云服务，不上传遥测或诊断信息；Agent 状态、记忆、密钥、草稿与日志全部保存在本机目录。                                 |
| **清晰的可视化与日常美感** | 提供主题色调预设、可读的消息与公式排版，以及面向 GUI 设计的上下文成分、费用热力图、MemFS 与回合状态可视化。                    |

### 核心亮点

| 特性                           | 说明                                                                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **统一双端架构**               | Electron 桌面应用与 VS Code 编辑器扩展共享 `@haruyuki/protocol`、`@haruyuki/core` 与 `@haruyuki/ui`；VS Code 侧栏与编辑器页签与桌面端读同一份本地历史。    |
| **直观的上下文与成本洞察**     | 输入框下方实时展示三项占比条；「上下文与成本」页提供英雄数字、近 4 周活跃热力图、嵌字比例条与明细表；Desktop 侧轨支持「上下文与回合」与「MemFS」实时卡片。 |
| **自由的工作区与多栏对照**     | Desktop 支持多 Agent 切换、自定义左右侧轨卡片、分栏/分屏阅读同一次对话并自动记忆滚动位置；VS Code 支持多编辑器组打开与重连恢复。                           |
| **对话流、工具审批与数学公式** | 流式 Markdown 与 KaTeX 数学公式排版、长回复折叠、工具执行与阻塞审批确认（区分"仅本次允许"与常设规则二次确认）、子任务只读回看与引擎提醒内联开关。          |
| **记忆、话题、召回与自动化**   | 原生图形化与斜杠命令联动：MemFS 记忆文件夹与图谱浏览/备份重置、话题标记与预览式 `/compact` 压缩、向量召回构建与空间重置、定时排程与 Dream 按需运行。       |
| **多主题与色调预设**           | 「设置 → 显示」提供浅色/深色/对比度切换与 Neutral / Warm / Snow 三种色调预设，Windows 桌面端集成无原生菜单栏的主题同步标题栏。                             |

## 2. 当前状态

本段对应主分支 `main@65276803`（版本 `1.1.0`），完整变更记录见 [`CHANGELOG.md`](CHANGELOG.md)。每条能力严格归入以下三档之一：

- **已可用**——在打包产物或开发构建中可直接打开并使用；
- **有壳未接线**——界面或代码存在，但尚未接到真实数据或入口；
- **未开始**——尚未实现。

**已可用**

- **Electron 桌面工作区与 VS Code 扩展**：支持从空目录选择或创建引擎主目录、配置模型供应商（如 DeepSeek 等）、创建/切换 Agent 与多会话管理；支持拖拽或粘贴图片与 UTF-8 文本预览附带发送；支持按 Agent 独立持久化工作区布局（标签、分栏、侧轨卡片、滚动位置与草稿）。
- **完整日常对话与命令体系**：支持 Enter 发送 / Shift+Enter 换行（中文输入法选字不误发）、生成中止、历史分页回溯（含压缩前历史与自动滚顶加载）、话题分隔线、审批交互，以及以 `/` 浏览与执行的完整斜杠命令集（`/compact`、`/context`、`/usage`、`/topic`、`/search`、`/memory`、`/recall`、`/schedule`、`/dream`、`/config`、`/cd`、`/reload`、`/maintenance` 等）。
- **可视化领域页面与侧轨状态卡**：Search、Schedule、Memory（Desktop 另有记忆图谱与带备份保护的重置；VS Code 的 Memory 页是只读的、没有重置控件）、Topics（预览与全文导出）、Dream、Context & Cost 与分组式 Settings（含向量索引设置、MCP 服务器与 hooks 管理、主目录排程自启）已在双端接线；Terminal 只有 Desktop 有页面（VS Code 对应的是「Open Terminal in Session Directory」原生命令）；Desktop 左右侧轨集成「上下文与回合」及「MemFS」信息卡。
- **桌面文件树与记忆**：可从分层文件树直接打开当前 Agent 的记忆文件。记忆图谱在调整窗口大小时保持缩放比例，下方文件列表可独立滚动。
- **独立打包与自检**：Windows 可通过一条命令产出桌面目录包与 `.zip`（含随包引擎与完整性锁），并可构建 VS Code `.vsix` 扩展包；应用内置离线「关于」窗口、本地法务入口与按需检查更新。
- **搜索页的日期范围与条件复述**：Search 页可用「起始日期」与「结束日期」限定检索，任一端留空即半开区间；无法解析的日期与「起始晚于结束」在发送前被拒并就地提示，「清除日期」一键去掉两端日期，再次搜索便回到不带日期的条件。无命中与失败时，页面用一行复述本次的搜索词、范围与日期条件；结果行可按 Enter 打开该消息所在的会话并定位到该消息，消息已不存在时明确报错而不跳转。
- **话题在会话中的定位打开**：Topics 页每条话题都有「打开」，切到对应会话并滚到该话题的消息处；标记锚点已不在当前页时退到引擎给出的话题边界并说明原因，话题已无法打开时报错且不移动读者。
- **排程任务的编辑、运行记录与上次结果**：任务行可编辑名称、描述、调度表达式、时区、重复、会话、权限、补执行、超时、等待与提示词/命令，只发送改动过的字段，接受后从引擎读回刷新；每个任务都可打开运行记录（时间、结果、运行 id、引擎给出的原因或摘要与耗时，分页浏览），任务行给出上次运行的四态（成功、失败、已跳过、无记录）与累计失败次数，双端都能从运行记录直接打开某一次运行（普通记录打开对应会话，隐藏记录打开只读阅读器）；任务行、新建与编辑表单都写明定时运行无人值守——需要审批的工具会被拒绝，时区在发送前按运行时已知的 IANA 库校验。
- **上下文与成本页的额度、待应用变更与 MemFS**：「套餐配额」节只在读得到可靠来源时显示套餐名、各窗口的已用比例与重置时间，以及账号实际报告的额度与支出上限，未连接账号、目标不支持、被拒或读取失败时只给出说明，不臆造数字；「待应用的上下文变更」节比对实时工具声明与已冻结的上下文前缀，并报告记忆部分是否登记了变更、记忆工作区的未提交改动不计入其中；双端均显示 MemFS 的记忆库大小、近 7 天提交数与最近提交的文件。
- **Desktop 文件树与只读查看、双端并发工作页与记忆差异**：Desktop 右轨「文件」卡片支持项目与记忆两源切换、按层展开与定位，点选文件直接打开中区只读查看页，也可一键升格为中区文件页；双端「并发」页（VS Code 可通过命令面板 `haruyuki.openConcurrency` 打开）均列出等待中回合（可逐个移除并区分已出队、已取消与已不在队列）与运行中子代理（token、耗时与只读记录），Desktop 右轨「并发」卡同步给出计数；Desktop 的 Memory 页可为选中文件列出提交历史与版本差异。VS Code 没有文件树与只读查看页，相关操作走原生命令（在会话目录打开终端、打开 Agent 记忆目录）。
- **Desktop 终端的工作目录与回收**：终端在首个进程创建前解析并显示工作目录（优先该会话的工作目录，没有会话时用引擎主目录），工具栏展示该路径；可新建终端，切回终端标签时把键盘焦点交给终端输入，关闭标签即回收该终端进程，工具栏保留停止与重新打开。
- **跨壳主目录占用接管与重连**：当引擎主目录被另一宿主占用时，Desktop 提供启动前检测对话框、冲突页持有者详情、内联二次确认接管（仅终止对方 `enginePid`）与重连；VS Code 提供 `haruyuki.takeOverHome` 接管流与被接管断连提示；缺少 `enginePid` 或遇到边界条件时给出明确拒绝提示且支持双语展示。
- **VS Code 的原生命令与可操作通知**：命令面板可「Open Terminal in Session Directory」在会话工作目录打开编辑器终端（同目录已有终端则聚焦它）、「Open Agent Memory Folder」打开该 Agent 的 MemFS 记忆目录，以及「Open Haruyuki Logs」把扩展的 Haruyuki 输出通道调到前台，缺少引擎、Agent 或可用路径时给出说明；待审批、排程运行失败、Dream 完成、引擎不可用与新版本五类事件会发出可操作通知，默认开启、可按事件静音（静音只压弹窗，仍保留记录），点击可跳到对应会话、排程页、重连、输出通道或发布页；其中排程失败与 Dream 完成两类通知由低频后台读取发出，不需要先把对应页面打开；更新检查保持手动、没有后台轮询。

**有壳未接线**

- **示例占位页面**：框架内保留的导航示例页明确标注为示例数据，未接入真实业务路由；旧的静态文件树示例页签已由真实文件页取代，同一页 id 现在打开的是真实文件树。
- **VS Code 多视图安排**：面板内不内置第二层分栏或嵌套标签栏，窗口与编辑器组排布由 VS Code 自身管理；累计用量读取、审批交互与新近领域页在真实桌面窗口之外仍以宿主/组件测试验证为主。
- **VS Code 的打开文件与并排差异命令**：两条命令已能打开任意文件与按左右两侧打开差异，但配置为不出现在命令面板中，当前仅作内部/编程入口。

**未开始**

- 在内置文件页中编辑并保存文件（当前文件树与文件页都是只读的）。
- 将 GUI 窗口本身注册为系统开机自启项（设置中的自启仅针对该主目录的后台排程 tick 任务）。
- 单次跨全主目录任意 Agent 的无授权范围搜索（搜索仅支持宿主核对过的 Agent 集合）。
- 自动后台下载或静默自动更新。

## 3. 快速开始

### 如果你只想直接使用（使用者路径）

- **Desktop（Windows）**：下载 Release 中的 `Haruyuki-1.1.0-win-x64.zip`，解压到一个空目录后双击 `Haruyuki.exe` 启动。首次运行若触发 Windows SmartScreen，点击「更多信息 → 仍要运行」即可。
- **Desktop（Linux）**：v1.1.0 未提供 AppImage，可参照下方构建说明自行打包。
- **VS Code 扩展**：下载 `haruyuki-1.1.0.vsix`，在 VS Code 扩展视图选择「从 VSIX 安装...」或运行 `code --install-extension haruyuki-1.1.0.vsix`；若引擎未自动在 `PATH` 中发现，请在 VS Code 设置中配置 `haruyuki.enginePath`。

**首次上手三步**：

1. 打开 **设置（Settings）**（Desktop 点击左侧设置图标，VS Code 运行 **Open Haruyuki Settings**）确认引擎主目录，并在 **供应商（Providers）** 添加你的模型 API Key。
2. 在 **Agent** 中选择或新建一个 Agent 并指定默认模型。
3. 打开 **对话（Conversation）** 页即可开始交谈；在输入框输入 `/` 可浏览全部斜杠命令，或使用左下角模型/思考强度选择器与上下文占比条。

### 如果你想从源码运行或打包（维护者路径）

1. **克隆仓库并安装依赖**（Node >= 24，pnpm `10.24.0`）：

   ```bash
   git clone https://github.com/TZYLT/haruyuki-gui.git && cd haruyuki-gui
   corepack enable pnpm --install-directory "$(dirname "$(command -v node)")"
   pnpm install --frozen-lockfile
   ```

2. **开发启动或构建扩展**：

   ```bash
   pnpm --filter @haruyuki/desktop build && pnpm --filter @haruyuki/desktop start
   pnpm vscode:build
   ```

3. **打包发布产物**：

   ```bash
   node apps/desktop/scripts/release.mjs --win-only        # Windows：产物 + 清单 + 校验和
   node apps/desktop/scripts/release.mjs --skip-bundle     # 只准备运行时树与锁
   bash apps/desktop/scripts/verify-linux-package.sh       # Linux AppImage（在容器内构建）
   ```

   > 在 Windows 上打包请勿省略 `--win-only`，也不要与 `--linux-not-built=...` 同时使用。Desktop 产物生成于 `apps/desktop/release/`，包含 `Haruyuki-<版本>-win-x64.zip`、`SHA256SUMS` 与 `release-manifest.json`。建 tag、发布 Release 与上传附件需由维护者手工执行。

### 命令速查

<!-- BEGIN GENERATED:commands -->

**包脚本（根 `package.json` 与 `apps/*/package.json` 的 `scripts`，按声明顺序）**

| 命令                                                      | 用途                                                                                                               | 退出码                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                          | 工作区各包与门禁脚本的类型检查                                                                                     | `0` 通过；非 `0` 有类型错误或配置错误（tsc 自己的退出码）                                                |
| `pnpm lint`                                               | ESLint 扫全仓                                                                                                      | `0` 通过；`1` 有告警或错误；`2` ESLint 自身的配置或参数错误                                              |
| `pnpm verify`                                             | 全部门禁，一条命令跑完默认段                                                                                       | `0` 全绿；`1` 至少一段失败；`2` 聚合器自身坏了                                                           |
| `pnpm verify:full`                                        | 再加三项仓库纪律检查（文件体积、循环依赖、模块归属）                                                               | 同上                                                                                                     |
| `pnpm contract:update`                                    | 从引擎源码重生成契约快照；必须显式给 `--engine <dir>`，`package.json` 里的别名没带这个参数，直接跑会按用法错误退出 | `0` 写出并通过自检；`2` 输入坏、缺参数或快照降级（什么都没写）                                           |
| `pnpm contract:check`                                     | 契约产物与真源一致（另有 `contract:diff`、`contract:generate`）                                                    | `0` 一致；`1` 有不一致；`2` 输入或用法错误                                                               |
| `pnpm tokens:check`                                       | 设计令牌与调色板的一致性                                                                                           | `0` 干净；`1` 发现违规；`2` 门禁自身坏了                                                                 |
| `pnpm i18n:check`                                         | 文案目录的完整性与一致性                                                                                           | `0` 干净；`1` 发现违规；`2` 门禁自身坏了                                                                 |
| `pnpm fixtures:check`                                     | 录制样本的格式与头部                                                                                               | `0` 干净；`1` 发现违规；`2` 门禁自身坏了（`--help` 退 `0`）                                              |
| `pnpm ui:e2e`                                             | 浏览器里的布局与本地化检查                                                                                         | `0` 干净；`1` 发现违规；`2` 没有可用浏览器或脚本坏了                                                     |
| `pnpm ui:shots`                                           | 用 Edge 给样板间截图（四态 × 主题 × 密度），可选与入库基线逐字节比对                                               | `0` 截图完成或与基线一致；`1` 与基线有差异；`2` 没有可用浏览器、基线缺失或浏览器版本与基线记录的版本不同 |
| `pnpm ui:shots:compare`                                   | 截图并直接与 `fixtures/page/shots/` 里的基线比对，输出写进 `.tmp/`                                                 | 同 `ui:shots`                                                                                            |
| `pnpm perf:check`                                         | 五项性能基线；超过目标 1.5 倍是警告，超过 2 倍才失败                                                               | `0` 没有超 2 倍；`1` 有指标超 2 倍；`2` 脚本自身坏了                                                     |
| `pnpm contract:diff`                                      | 打印两份契约快照的差异；给一个参数表示与本仓已提交的快照比                                                         | `0` 无差异；`1` 有差异；`2` 输入或用法错误                                                               |
| `pnpm contract:generate`                                  | 由已提交的契约输入重生成能力名到 wire id 的映射表                                                                  | `0` 写出；`2` 能力表不合法或输入坏（什么都没写）                                                         |
| `pnpm test`                                               | 单元测试（vitest）                                                                                                 | `0` 全过；`1` 有用例失败                                                                                 |
| `pnpm desktop:smoke:supervision`                          | 在真机上跑监督探针（转到 `@haruyuki/desktop` 的 `smoke:supervision`）                                              | `0` 全部通过；`1` 有失败或跳过；`2` 前置产物缺失（Electron 二进制、引擎包等）                            |
| `pnpm release:verify`                                     | 判已打包的产物能否启动并画出窗口，以及引擎能否就绪                                                                 | `0` 判过；`1` 判不过；`2` 脚本或输入坏；`3` 树里没有可判的产物                                           |
| `pnpm vscode:build`                                       | 构建编辑器扩展（转到 `@haruyuki/vscode` 的 `build`）                                                               | `0` 每个目标都写出了产物；`1` 至少一个目标失败                                                           |
| `pnpm vscode:test`                                        | 只跑编辑器扩展的测试                                                                                               | `0` 全过；`1` 有用例失败                                                                                 |
| `pnpm hooks:install`                                      | 让 git 指向版本化的提交钩子（重复运行无害）                                                                        | `0` 已装或已存在；`1` 不在仓库里或钩子目录不可用；`2` 环境坏                                             |
| `pnpm record`                                             | 把一次真实的引擎会话录成回放样本（需要本机引擎与凭据）                                                             | `0` 录完；`1` 这次运行失败或没录完；`2` 用法错误或缺少要用的产物                                         |
| `pnpm b2:demo`                                            | 跑引擎客户端的验收演示（一套剧本式的端到端用例）                                                                   | `0` 通过；`1` 失败                                                                                       |
| `pnpm terminal:probe`                                     | 终端栈的版本与接线回归探针（四个 xterm 包、样式表、滚动缓冲）                                                      | `0` 全部成立；`1` 有一条不成立                                                                           |
| `pnpm --filter @haruyuki/desktop setup:electron`          | 手动下载 Electron 二进制（本仓的依赖没有 postinstall）                                                             | `0` 已就位；非 `0` 下载失败                                                                              |
| `pnpm --filter @haruyuki/desktop build`                   | 构建主进程、渲染层与探针三份产物                                                                                   | `0` 三个都写出；非 `0` 至少一个失败                                                                      |
| `pnpm --filter @haruyuki/desktop build:main`              | 只构建主进程（esbuild）                                                                                            | `0` 写出；非 `0` 构建失败                                                                                |
| `pnpm --filter @haruyuki/desktop build:renderer`          | 只构建渲染层（vite）                                                                                               | `0` 写出；非 `0` 构建失败                                                                                |
| `pnpm --filter @haruyuki/desktop start`                   | 用本机构建产物开窗；安装的运行时若无法从本检出启动，自动改用检出之外的运行时副本再试一次（开发者路径）             | Electron 进程的退出码                                                                                    |
| `pnpm --filter @haruyuki/desktop typecheck`               | 只对这个应用做类型检查                                                                                             | `0` 通过；非 `0` 有类型错误或配置错误（tsc 自己的退出码）                                                |
| `pnpm --filter @haruyuki/desktop build:probe`             | 只构建监督探针                                                                                                     | `0` 写出；非 `0` 构建失败                                                                                |
| `pnpm --filter @haruyuki/desktop package:dir`             | 用 electron-builder 打 Windows 目录包（不含压缩与清单）                                                            | `0` 成功；其余由 electron-builder 决定                                                                   |
| `pnpm --filter @haruyuki/desktop smoke:engine`            | 判随包引擎能否被找到并起得来                                                                                       | `0` 通过；`1` 失败；`2` 引擎产物缺失                                                                     |
| `pnpm --filter @haruyuki/desktop smoke:supervision`       | 在真机上构建并运行监督探针，判引擎退出后的收尾                                                                     | `0` 全部通过；`1` 有失败或跳过；`2` 前置产物缺失                                                         |
| `pnpm --filter @haruyuki/desktop verify:gui-host`         | 在真实主进程里跑宿主接口的断言                                                                                     | `0` 全部通过；`1` 有一条失败；`2` 产物缺失                                                               |
| `pnpm --filter @haruyuki/desktop verify:bridge-transport` | 判渲染桥的三条通道是否按帧正确投递                                                                                 | `0` 全部通过；`1` 有一条失败；`2` 产物缺失                                                               |
| `pnpm --filter @haruyuki/desktop verify:bootstrap-error`  | 判启动失败时错误页是否撑住、窗口是否还在                                                                           | `0` 撑住了；`1` 没撑住；`2` 产物缺失                                                                     |
| `pnpm --filter @haruyuki/desktop verify:media`            | 判媒体与内容面的断言（真实主进程，不靠截图）                                                                       | `0` 全部通过；`1` 有一条失败；`2` 产物缺失                                                               |
| `pnpm --filter @haruyuki/desktop verify:host-port`        | 在真实主进程里判宿主接口的实现（目录、通知、路径）                                                                 | `0` 全部通过；`1` 有一条失败；`2` 产物缺失                                                               |
| `pnpm --filter @haruyuki/vscode typecheck`                | 只对编辑器扩展做类型检查                                                                                           | `0` 通过；非 `0` 有类型错误或配置错误（tsc 自己的退出码）                                                |
| `pnpm --filter @haruyuki/vscode build`                    | 构建扩展包与它的 webview 产物                                                                                      | `0` 每个目标都写出；`1` 至少一个目标失败                                                                 |
| `pnpm --filter @haruyuki/vscode test`                     | 只跑扩展的测试                                                                                                     | `0` 全过；`1` 有用例失败                                                                                 |

**仓库内脚本文件（不经过 `package.json`，只由 `command-notes.json` 登记）**

| 命令                                                | 用途                                            | 退出码                                                         |
| --------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------- |
| `node apps/desktop/scripts/manifest.mjs`            | 单独重写发布清单与校验和（单一产出者）          | `0` 写出且两张表一致；`2` 输入不足以描述一次构建               |
| `node apps/desktop/scripts/release.mjs`             | 一条命令出产物与清单（退出码语义见下面的散文）  | `0` / `1` / `2` / `3`                                          |
| `node apps/desktop/scripts/verify-artifacts.mjs`    | 判有没有解包树与至少一个压缩包                  | `0` 有；`1` 没有；`2` 发布目录不存在                           |
| `bash apps/desktop/scripts/verify-linux-package.sh` | 在容器里产出 Linux 单文件包，并做存活与绘制探针 | `0` 通过；`1` 产物起不来；`3` 这台机器做不了（没有 Docker 等） |
| `node apps/desktop/scripts/verify-manifest.mjs`     | 判清单与磁盘是否逐条相符、两处哈希是否一致      | `0` 相符；`1` 不相符；`2` 没有清单可判                         |
| `node apps/desktop/scripts/verify-round-one.mjs`    | 判“运行时树与锁是否就位”                        | 与 `release.mjs` 同一套                                        |

<!-- END GENERATED:commands -->

## 4. 环境要求

从源码构建与打包时需满足以下实测环境要求：

| 要求           | 推荐值 / 命令                    | 说明                                                                                                            |
| -------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Node.js        | `>= 24`（实测 `24.22.3`）        | 由根 `package.json` 的 `engines` 声明                                                                           |
| pnpm           | `10.24.0`                        | 由 `packageManager` 钉住，需配合 `corepack enable pnpm --install-directory <node 目录>`                         |
| Electron       | 按需下载                         | 依赖无 `postinstall`；需要时运行 `pnpm --filter @haruyuki/desktop setup:electron`                               |
| 引擎产物       | 与 `snapshot.json` 契约一致      | 使用克隆源引擎时，打包前须在 `_research/engine-<版本>/` 备好构建及 `PROVENANCE.json`                            |
| Docker Desktop | `>= 27.5.1`（WSL2 后端）         | 仅构建 Linux `AppImage` 时需要（默认使用 `docker.m.daocloud.io/library/node:24-bookworm-slim` 与 GUI 构建依赖） |
| 网络访问       | npmjs / GitHub / Electron 发布源 | 用于安装依赖与拉取 Electron 二进制                                                                              |

## 5. 目录结构

- `apps/` — 两个应用壳：`desktop/`（Electron 桌面端）与 `vscode/`（VS Code 扩展）
- `packages/` — 三个共享包：`core/`（会话与引擎对接）、`protocol/`（消息与契约）、`ui/`（组件、页面正文与样式令牌）
- `scripts/` — 门禁校验脚本与自测（`pnpm verify` / `pnpm verify:full` 入口）
- `fixtures/` — 门禁与 UI 截图回归样本（非产品运行数据）
- 维护文档与法务 — `ARCHITECTURE.md`、`CONTRIBUTING.md`、`AGENTS.md`、`CHANGELOG.md`、`LICENSE`、`NOTICE`、`THIRD-PARTY`

本地构建与发布产物（`apps/desktop/dist/`、`apps/desktop/runtime/`、`apps/desktop/release/`、`apps/vscode/dist/`）不纳入 Git 版本库。

## 6. 产物、校验与已知限制

- **产物命名**：Windows 为 `Haruyuki-1.1.0-win-x64.zip`（根含 `Haruyuki.exe`），Linux 为 `Haruyuki-1.1.0-linux-x86_64.AppImage`，VS Code 扩展为 `haruyuki-1.1.0.vsix`。
- **校验下载文件**：使用发布页的 `SHA256SUMS` 逐一核对文件哈希（Windows 可用 `Get-FileHash .\Haruyuki-<版本>-win-x64.zip -Algorithm SHA256`，Linux 可用 `sha256sum -c SHA256SUMS`）。本项目产物未进行代码签名，哈希仅用于校验下载完整性。
- **Windows SmartScreen 与 Linux `libfuse2`**：Windows 首次启动未签名包时点击「更多信息 → 仍要运行」；Linux 若缺少 `libfuse2`，可安装 `libfuse2` 或使用 `--appimage-extract` 解开后运行 `./squashfs-root/AppRun`。
- **已知限制**：
  - Linux `AppImage` 仅在构建容器内完成存活与解包探测，尚未在真实桌面发行版（如桌面环境、FUSE、托盘集成）上逐项实机点击走查；另一台全新 Windows 机器上的首次启动也尚待独立环境验证。
  - 若使用远程向量嵌入端点，每轮被动召回会将查询文本发往你配置的地址；内置或回环端点不出网。

## 7. 数据隐私与文档说明

- **完全本地**：所有会话历史、记忆仓、诊断与反馈日志、工作区布局及本地偏好均存储在本机目录，绝不收集遥测数据或自动上传错误报告。
- **文档规范**：[`README.md`](README.md) 与 [`README.en.md`](README.en.md) 面向用户与贡献者，契约级条款保持中英一致，不引用任何内部编号；维护文档（`ARCHITECTURE.md`、`CONTRIBUTING.md`、`AGENTS.md`、`CHANGELOG.md`）仅维护英文单份以免双份漂移。

## 8. 许可与声明

本项目以 **Apache License 2.0** 授权，详见 [LICENSE](LICENSE)。

- [NOTICE](NOTICE) 记录须随分发保留的版权与第三方署名声明。
- [THIRD-PARTY](THIRD-PARTY) 记录实际随产物分发的第三方组件清单（不含仅开发期依赖）。
- 桌面包根目录随附 `LICENSE.electron.txt` 与 `LICENSES.chromium.html`，`resources/engine/` 下随附引擎自身的 `LICENSE`、`NOTICE` 与 `THIRD-PARTY-NOTICES.md`；Desktop「关于」窗口提供离线只读入口。

在适用法律允许的范围内，本软件按 **"AS IS"** 基础提供，不附带任何明示或暗示的担保。
