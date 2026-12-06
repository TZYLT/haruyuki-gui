/**
 * The conversation surface - the Chinese catalogue.
 *
 * The conversation's empty and unavailable states, the message list's fold and
 * the composer.
 *
 * One part of the Chinese catalogue; `zhCN` in `../zh-CN.js` spreads it. The
 * English part of the same name holds the reference key set, and `zh-CN.js`
 * alone enforces that the two agree.
 */

export const pageConversation = {
  "page.conversation.model.title": "模型与思考强度",
  "page.conversation.model.modelLabel": "模型",
  "page.conversation.model.effortLabel": "思考强度",
  "page.conversation.model.defaultEffort": "模型默认",
  "page.conversation.model.agentScope":
    "此旧式会话使用 Agent 的模型。修改也会影响继承该模型的会话。",
  "page.conversation.model.sessionScope": "修改仅应用于当前会话。",
  "page.conversation.model.retryCurrent": "重新读取当前模型",
  "page.conversation.model.select": "选择模型",
  "page.conversation.model.empty": "当前没有可用模型。",
  "page.conversation.model.kept": "保存后，引擎返回了不同的模型或思考强度。",
  "page.conversation.model.apply": "应用",
  "page.conversation.model.applying": "正在应用…",
  "page.conversation.model.effortNone": "关闭",
  "page.conversation.model.effortMinimal": "极低",
  "page.conversation.model.effortLow": "低",
  "page.conversation.model.effortMedium": "中",
  "page.conversation.model.effortHigh": "高",
  "page.conversation.model.effortXhigh": "很高",
  "page.conversation.model.effortMax": "最高",
  "page.conversation.model.keptEngine": "引擎报告的是 {model}，思考强度为 {effort}。",
  "page.conversation.files.attach": "添加附件",
  "page.conversation.files.attachments": "附件",
  "page.conversation.files.remove": "移除",
  "page.conversation.files.showText": "查看全文",
  "page.conversation.files.hideText": "收起全文",
  "page.conversation.files.confirmText": "确认随消息发送此文本",
  "page.conversation.files.confirmedText": "已确认文本",
  "page.conversation.files.dismiss": "关闭提示",
  "page.conversation.files.image": "{name} 的预览",
  "page.conversation.files.attachmentLimit": "{name} 超过附件限制。",
  "page.conversation.files.attachmentInvalid":
    "无法添加 {name}。请选择支持的图片或 UTF-8 文本文件。",
  "page.conversation.files.confirmBeforeSending": "发送文本附件前，请先确认预览内容。",
  "page.conversation.files.attachmentUnknown": "引擎已接受消息，附件是否已写入历史暂未确认。",
  "page.conversation.files.vision": "模型是否能读取图片取决于其能力。",
  "page.conversation.empty.title": "还没有对话",
  "page.conversation.empty.description": "开始输入以创建对话",
  "page.conversation.unavailable.title": "对话记录暂不可用",
  "page.conversation.unavailable.description": "这个窗口还没有可读取历史的引擎连接。",
  "page.conversation.loadOlder": "加载更早的消息",
  "page.conversation.retryLater": "请稍后重试",
  "page.conversation.queued": "已收到，正在开始这一轮…",
  "page.conversation.queuedCount": "{count, plural, other {# 个回合排队中}}",
  "page.conversation.jumpLatest": "回到最新",
  // 长回答在消息列表里折叠。按钮写的是读者的动作，后面的数字说明还藏着多少行。
  "page.message.collapse.expand": "展开全文",
  "page.message.collapse.collapse": "收起",
  "page.message.collapse.hidden": "{count, plural, other {还有 # 行}}",
  "page.composer.placeholder": "说点什么…（Enter 发送，Shift+Enter 换行）",
  "page.composer.commandMenu": "命令",
  "page.composer.slashCompactDesc": "压缩此会话",
  "page.composer.slashContextDesc": "打开上下文与成本页",
  "page.composer.slashContextLimitDesc": "设置或重置本会话的上下文窗口",
  "page.composer.slashContextPendingDesc": "查看已登记但尚未应用的上下文变更",
  "page.composer.slashHelpDesc": "列出当前可用命令",
  "page.composer.slashSettingsDesc": "打开 Haruyuki 设置",
  "page.composer.slashReloadDesc": "重载设置与本地 mods",
  "page.composer.slashUsageDesc": "打开上下文与成本页的用量一节",
  "page.composer.slashUnknown": "未知命令",
  "page.composer.slashTerminalOnly": "此命令用于终端界面。",
  "page.composer.slashHostNative": "请使用窗口或编辑器自带的控件。",
  "page.composer.slashBackendOnly": "当前连接的后端不提供此命令所需的功能。",
  "page.composer.slashClearUnconfirmed": "尚未确认此后端上等效的消息清空方式。",
  "page.composer.slashRemoved": "此命令已退役。",
  "page.composer.slashNotWired": "此版本尚未接通这项操作。",
  "page.composer.slashTryPath": "可尝试 {path}。",
  "page.composer.slashRenameTarget": "选择重命名目标",
  "page.composer.slashRenameAgent": "重命名当前 Agent",
  "page.composer.slashRenameConversation": "重命名当前会话",
  "page.composer.slashRenameCancel": "取消",
  "page.composer.slashCompactHelp":
    "预览压缩效果。输入话题编号可用该段首条消息作为保留边界。确认预览后才会压缩。",
  "page.composer.slashCompactTopicsUnavailable": "无法读取当前会话的话题索引。",
  "page.composer.slashCommandPending": "正在执行命令…",
  "page.composer.slashCommandCompleted": "命令已完成。",
  "page.composer.slashCommandRefused": "命令被拒绝。",
  "page.composer.slashCommandUnknown": "命令结果未知。请先检查实际结果，再决定是否重试。",
  "page.composer.slashInvalidParams": "去掉参数后再试。",
  "page.composer.slashUnsupported": "当前引擎不支持重载。",
  "page.composer.slashUnconfirmed": "尚未确认此会话能否重载。",
  "page.composer.slashReloadPending": "正在重载…",
  "page.composer.slashReloadCompleted": "已重载。",
  "page.composer.slashReloadRefused": "重载请求被拒绝，可以重试。",
  "page.composer.slashReloadUnknown": "重载可能已经完成。请先检查效果，再决定是否重试。",
  // 设定与重置是两件不同的事，各自一句话；数字由目录格式化，和上下文页的每个数字一样。
  "page.composer.slashContextLimitApplied": "上下文窗口已设为 {limit, number} tokens。",
  "page.composer.slashContextLimitReset":
    "上下文窗口已重置为这个模型的默认值：{limit, number} tokens。",
  // 三种被拒各说一件事：数字太小、数字超过模型默认、这个构建根本没有写入通道。
  "page.composer.slashContextLimitBelowMinimum":
    "上下文窗口至少要 {minimum, number} tokens；加 --override 才能设更小的值。",
  "page.composer.slashContextLimitAboveDefault":
    "这个模型的默认窗口是 {default, number} tokens；加 --override 才能设更大的值。",
  "page.composer.slashContextLimitUnwired": "这个构建还不能在输入框里设置上下文窗口。",
  // 七种结果不能合并成两句：没有冻结前缀时"没有待应用变更"本身无意义，
  // 引擎没回答也不等于引擎明说不提供；"没有已登记变更"一律限定在最近一次报告。
  "page.composer.slashContextPendingNone": "截至最近一次报告，没有已登记的上下文变更。",
  "page.composer.slashContextPendingFound": "本会话有已登记但尚未应用的上下文变更。",
  "page.composer.slashContextPendingNoSnapshot": "本会话还没有冻结前缀，无从比较。",
  "page.composer.slashContextPendingDirty": "memory 有未提交的改动；提交前不会被应用。",
  "page.composer.slashContextPendingUnknown": "报告的 memory 部分无法读取，因此答案是未知。",
  "page.composer.slashContextPendingRefused": "引擎拒绝了该报告：{reason}",
  "page.composer.slashContextPendingNoAnswer": "引擎没有回答，无法判断是否有待应用的变更。",
  // "没问过"不等于"引擎答不了"：没有路由时引擎什么都没说，这句话不能替它表态。
  "page.composer.slashContextPendingNoRoute": "这个构建还不能向引擎查询待应用的上下文变更。",
  "page.composer.slashContextPendingUnavailable": "这个引擎版本不提供 prefix 变更报告。",
  "page.composer.send": "发送",
  "page.composer.stop": "中断",
  "page.composer.streaming": "正在回答…",
  "page.composer.stopped": "已中断这一轮",
  "page.conversation.title": "对话",
  // 提醒是引擎注入的上下文，这里只决定读者是否看到它，不改变引擎收到什么。
  "page.conversation.systemReminder.label": "引擎提醒",
  "page.conversation.systemReminder.explanation":
    "这段上下文由引擎注入到发送给 Agent 的那一轮中，因此无论本窗口如何显示，Agent 都会收到它。这里的开关只影响显示：它改变你看到的画面，不改变 Agent 收到的内容。",
  "page.conversation.systemReminder.show": "显示系统提醒",
  "page.conversation.systemReminder.reveal": "展开此提醒",
  "page.conversation.systemReminder.hide": "收起此提醒",
  "page.conversation.systemReminder.defaultOff":
    "默认关闭。尚未读到已保存的选择，因此这里是构建的默认值，而不是你设置过的选项。",
  "page.composer.slashModsUnstated": "引擎尚未报告当前会话的 Mod 命令。",
  "page.composer.slashModsDocs": "Haruyuki Mod 命令文档",
  "page.composer.slashModsEmpty": "引擎未公布当前会话的 Mod 命令。",
  "page.composer.slashSkillUnavailable": "当前会话无法执行此技能操作。",
  "page.composer.slashSkillsEmpty": "引擎未公布当前会话的可用技能。",
  "page.composer.slashSkillsUnstated": "引擎尚未报告当前会话的技能。",
  "page.composer.slashSkillApproval": "请先处理待审批的操作。",
  "page.composer.slashSkillAttachments": "请先移除附件，再运行此命令。",
  "page.composer.slashSkillSent": "已向当前会话提交技能请求。",
  // 会话页脚的工作流运行条：运行的状态词与描述是引擎的数据，按原文显示；
  // 以下是页面自己的标签，以及空列表、离开列表的运行与引擎保留窗口的说明。
  "page.conversation.workflowRunsTitle": "此会话中的工作流运行",
  "page.conversation.workflowRunsAgents": "Agent",
  "page.conversation.workflowRunsDone": "完成",
  "page.conversation.workflowRunsRunning": "运行中",
  "page.conversation.workflowRunsFailed": "失败",
  "page.conversation.workflowRunsScheduled": "已调度",
  "page.conversation.workflowRunsTokens": "令牌",
  "page.conversation.workflowRunsNoProgress": "引擎没有报告此运行的进度",
  "page.conversation.workflowRunsVanishedHeading": "不再列出",
  "page.conversation.workflowRunsVanishedBody":
    "引擎不再为此会话列出这些运行。已结束的运行会在结束后保留一段时间，而引擎重启后则什么都不列出，因此本页无法说明某个运行为何离开。",
  "page.conversation.workflowRunsEmpty": "引擎没有为此会话列出任何运行。",
  "page.conversation.workflowRunsEmptyWithWindow": "引擎没有为此会话列出任何运行。{window}",
  "page.conversation.workflowRunsRetentionMinutes":
    "已结束的运行会在结束后保留 {count, plural, other {# 分钟}}，随后被丢弃。",
  "page.conversation.workflowRunsRetentionSeconds":
    "已结束的运行会在结束后保留 {count, plural, other {# 秒}}，随后被丢弃。",
  "page.conversation.workflowRunsScopeAgent": "Agent",
  "page.conversation.workflowRunsScopeConversation": "会话",
  "page.conversation.workflowRunsScopeHome": "主目录",
  "page.conversation.workflowRunsScopeConnection": "连接",
  // 工作流运行条带的唯一控件：只在本页关闭一行，不改动引擎。
  "page.conversation.workflowRunsDismissLabel": "关闭",
  "page.conversation.workflowRunsDismissRun": "关闭 {run}",
};
