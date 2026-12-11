/**
 * 话题页正文。
 *
 * 共用话题页绘制的文案，位于 `page.topic.` 前缀下。三种列表形态分开命名，因为
 * 它们是不同的事实：当前上下文的话题块、按上下文顺序排列的标记，以及逐个会话
 * 读取后拼装的 agent 范围视图。标记显示的数字是它的写入顺序，不是话题块序号，
 * 文案对此有明确说明。
 *
 * agent 范围「为什么不是一次快照」的说明句声明在 `page.topic.reason.*`：每句对应
 * 这次读取的一项局限，页面把它们画在基准说明下面。
 *
 * `page.topic.title` 命名该页，`page.topic.notWired` 是构建未接入话题读取时
 * 壳所显示的句子。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const pageTopic = {
  "page.topic.title": "话题",
  "page.topic.notWired": "当前构建尚未接入话题标记。",
  "page.topic.modeLabel": "话题列表形态",
  "page.topic.mode.blocks": "话题块",
  "page.topic.mode.context": "标记",
  "page.topic.mode.all": "Agent 范围",
  "page.topic.modeHint.blocks":
    "话题块编号来自压缩序列。#n 标记是话题标记的写入顺序，预览也按它打开。",
  "page.topic.modeHint.context": "标记按上下文顺序排列。即使位置变化，行仍保留其写入顺序 #n。",
  "page.topic.modeHint.all": "Agent 范围的标记按最新在前排列。每个 #n 只在其所属会话内计数。",
  "page.topic.loading": "正在读取话题…",
  "page.topic.idleTitle": "没有打开的会话",
  "page.topic.idleDescription": "打开一个会话以读取它的话题块与标记。",
  "page.topic.retry": "重新读取",
  "page.topic.errorTitle": "无法读取话题",
  "page.topic.refusedTitle": "引擎拒绝了话题请求",
  "page.topic.blocks.summary": "当前上下文的话题块（{messages} 条消息）",
  "page.topic.context.summary": "按上下文顺序排列的标记（上下文中 {messages} 条消息）",
  "page.topic.all.summary": "本次 agent 范围读取返回的标记，按最新在前排列（{count} 个）",
  "page.topic.block.label": "话题块 {index}",
  "page.topic.block.untitled": "未命名话题块",
  "page.topic.block.absorbed": "已吸收：{titles}",
  "page.topic.block.sparse": "稀疏",
  "page.topic.marker.label": "#{number}",
  "page.topic.marker.untitled": "未命名话题",
  "page.topic.row.messages": "{count} 条消息",
  "page.topic.row.tokens": "{count} tokens",
  "page.topic.row.anchor": "锚点 {id}",
  "page.topic.row.previewAction": "预览",
  "page.topic.row.previewName": "预览 {label}",
  "page.topic.conversation.label": "会话 {id}",
  "page.topic.author.agent": "由 agent 写入",
  "page.topic.author.user": "由用户写入",
  "page.topic.author.summarizer": "由摘要器写入",
  "page.topic.author.unknown": "未报告作者",
  "page.topic.blocks.emptyTitle": "还没有话题块",
  "page.topic.blocks.emptyDescription": "引擎尚未把当前上下文划分为话题块。",
  "page.topic.context.emptyTitle": "没有记录的话题",
  "page.topic.context.emptyDescription": "该会话尚未写入任何话题标记。",
  "page.topic.all.emptyTitle": "该 agent 没有话题",
  "page.topic.all.emptyDescription": "本次读取能看到的会话都没有话题标记。",
  "page.topic.all.baseline":
    "此列表不是一次引擎快照。引擎没有 agent 范围的话题列表，因此它是逐个会话读取后拼装的。",
  "page.topic.reason.noAgentWideWire": "引擎没有提供按 agent 列出话题的通道。",
  "page.topic.reason.perConversationReads":
    "每一行都来自各自的一次读取，因此读一个会话时另一个会话可能已经变化。",
  "page.topic.reason.defaultConversationNotListed": "隐式默认会话无法枚举，因此它的话题可能缺失。",
  "page.topic.reason.visibilityDecidedByHost":
    "可见性由宿主决定：隐藏会话不会被枚举，而本次读取能看见哪些会话由宿主选择。",
  "page.topic.reason.enumerationTruncated": "会话列表被截断，因此有些会话未被读取。",
  "page.topic.all.unreadableTitle": "无法读取的会话（{count}）",
  "page.topic.all.unreadableRow": "{conversationId}：{message}",
  "page.topic.show.title": "话题预览",
  "page.topic.show.close": "关闭预览",
  "page.topic.show.loading": "正在重建话题正文…",
  "page.topic.show.refusedTitle": "引擎拒绝了话题预览",
  "page.topic.show.errorTitle": "无法重建话题正文",
  "page.topic.show.markerLabel": "标记 #{number}",
  "page.topic.show.untitled": "未命名话题",
  "page.topic.show.bytes": "{bytes} / {budget} 字节",
  "page.topic.show.completeBytes": "完整正文为 {bytes} 字节。",
  "page.topic.show.truncated": "预览在字节预算处截断，导出文本是完整的。",
  "page.topic.show.messagesShown": "已显示 {shown} / {total} 条消息",
  "page.topic.show.evicted": "锚点消息已不在上下文中。",
  "page.topic.show.export": "导出",
  "page.topic.show.exportNote": "由宿主把完整正文写入文件。",
  "page.topic.mark.title": "标记话题",
  "page.topic.mark.description": "为刚结束的话题命名。标记会写入到最新的一条消息上。",
  "page.topic.mark.titleLabel": "话题标题",
  "page.topic.mark.submit": "写入标记",
  "page.topic.mark.titleEmpty": "话题标题是必填的。",
  "page.topic.mark.titleTooLong": "标题为 {count} 个字符，上限为 {max}。",
  "page.topic.mark.charCount": "{count}/{max} 个字符",
  "page.topic.mark.saving": "正在写入标记…",
  "page.topic.mark.written": "引擎已写入标记。",
  "page.topic.mark.writtenDetail": "标记 {id}。",
  "page.topic.mark.writtenFirst": "标记 {id}；这是该会话的第一个标记。",
  "page.topic.mark.refusedTitle": "引擎拒绝了该标记",
  "page.topic.mark.failedTitle": "标记写入未能完成",
  "page.topic.mark.unavailable": "此宿主未提供写入标记的动作，因此不显示写入表单。",
  "page.topic.mark.readOnly": "该会话为只读，因此无法在此写入标记。",
  // 从标记跳转到它的消息。四种答复分开：跳转进行中、跳转完成、落在话题边界而
  // 非标记处，以及会话已不再持有该标记。
  "page.topic.row.jumpAction": "打开",
  "page.topic.row.jumpName": "在会话中打开 {label}",
  "page.topic.jump.pending": "正在打开该话题处的会话…",
  "page.topic.jump.landed": "会话已打开到该话题处。",
  "page.topic.jump.boundary": "该标记的锚点不在当前页，因此使用了话题边界。",
  "page.topic.jump.unavailableTitle": "此话题已无法打开",
  "page.topic.jump.unavailableFallback": "会话已不再持有此话题指向的消息。",
  "page.topic.jump.failedTitle": "无法打开该话题",
};
