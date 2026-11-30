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
  "page.composer.slashHelpDesc": "列出当前可用命令",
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
  "page.composer.send": "发送",
  "page.composer.stop": "中断",
  "page.composer.streaming": "正在回答…",
  "page.composer.stopped": "已中断这一轮",
  "page.conversation.title": "对话",
};
