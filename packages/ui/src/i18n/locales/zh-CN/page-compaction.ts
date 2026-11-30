/**
 * The compaction panel - the Chinese catalogue.
 *
 * Collapse and summarise the conversation's older turns.
 *
 * One part of the Chinese catalogue; `zhCN` in `../zh-CN.js` spreads it. The
 * English part of the same name holds the reference key set, and `zh-CN.js`
 * alone enforces that the two agree.
 */

export const pageCompaction = {
  "page.compaction.title": "上下文压缩",
  "page.compaction.preparing": "正在准备压缩…",
  "page.compaction.committing": "正在压缩…",
  "page.compaction.cancel": "取消",
  "page.compaction.confirm": "确认压缩",
  "page.compaction.retry": "重试",
  "page.compaction.reprepare": "重新准备",
  "page.compaction.close": "关闭",
  "page.compaction.overview.heading": "概览",
  "page.compaction.overview.expand": "展开",
  "page.compaction.overview.collapse": "收起",
  "page.compaction.boundary.kept": "此处往后的内容保留",
  "page.compaction.failedHeading": "压缩未能完成",
  "page.compaction.failure.nothingToCompact": "没有可压缩的历史",
  "page.compaction.failure.cancelled": "压缩已取消，上下文没有任何变化",
  "page.compaction.failure.prepareExpired": "预览已过期，需要重新准备",
  "page.compaction.failure.blockIndexOutOfRange": "选中的起点不在这次预览里",
  "page.compaction.failure.backendUnsupported": "当前引擎不支持压缩",
  "page.compaction.failure.busy": "已经有一次压缩在进行",
  "page.compaction.failure.unknown": "压缩没有完成",
  "page.compaction.failure.noRowChosen": "请先选一个保留起点",
  "page.compaction.degraded.refusal": "本次摘要降级：模型拒绝或不可用",
  "page.compaction.degraded.format": "本次摘要降级：结构化输出两次不可用",
  "page.compaction.degraded.unknown": "本次摘要降级，原因未知",
  "page.compaction.receipt.executed": "压缩完成",
  "page.compaction.receipt.notExecuted": "本次没有写入任何内容",
  "page.compaction.receipt.requested": "你选择的起点：{title}",
  "page.compaction.receipt.folded": "已折叠的话题",
  "page.compaction.receipt.messages": "消息数：{before} → {after}",
  "page.compaction.column.index": "#",
  "page.compaction.column.title": "标题",
  "page.compaction.column.messages": "消息数",
  "page.compaction.column.tokens": "Token",
  "page.compaction.column.by": "谁标记",
  "page.compaction.column.startsAt": "开始时间",
  "page.compaction.untitled": "当前话题（未标记结束）",
  "page.compaction.suggested": "建议",
  "page.compaction.sparse": "只有 1 条消息，单独压缩收益很小",
  "page.compaction.by.agent": "Agent",
  "page.compaction.by.user": "你",
  "page.compaction.by.summarizer": "摘要器",
};
