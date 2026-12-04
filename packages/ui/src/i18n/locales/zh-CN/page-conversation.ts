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
  "page.composer.slashInvalidParams": "去掉参数后再试。",
  "page.composer.slashUnsupported": "当前引擎不支持重载。",
  "page.composer.slashUnconfirmed": "尚未确认此会话能否重载。",
  "page.composer.slashSendAsMessage": "按普通消息发送",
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
};
