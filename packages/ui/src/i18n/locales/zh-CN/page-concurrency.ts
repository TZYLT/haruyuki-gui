/**
 * 并发工作页。
 *
 * 两个面共用这个分片，因为它们回答同一个问题——当前正在读的回合之外还在发生
 * 什么：等待运行的回合队列，以及正在运行或已经结束的委派运行。
 *
 * 文案保留页面拒绝混淆的区别：回合离开队列不等于回合被取消；引擎执行的移除
 * 不等于宿主执行的移除，因此每种答复各有句子。此宿主无法读取子代理记录时会
 * 明说，而不是悄悄画出一份空记录。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const pageConcurrency = {
  "page.concurrency.queue.heading": "排队中的回合",
  "page.concurrency.queue.show": "显示队列（{count}）",
  "page.concurrency.queue.hide": "隐藏队列",
  "page.concurrency.queue.loading": "正在读取队列…",
  "page.concurrency.queue.emptyTitle": "没有等待中的回合",
  "page.concurrency.queue.emptyBody": "在另一回合运行期间发送的回合会在此等待。",
  "page.concurrency.queue.errorTitle": "无法读取队列",
  "page.concurrency.queue.paused": "因中断而暂停",
  "page.concurrency.queue.remove": "移除",
  "page.concurrency.queue.removing": "正在移除…",
  "page.concurrency.queue.removeName": "移除队列中的回合：{excerpt}",
  "page.concurrency.queue.removedDequeued": "引擎已将那个回合出队。",
  "page.concurrency.queue.removedCancelled": "引擎已取消那个回合。",
  "page.concurrency.queue.removedPlain": "那个回合已离开队列。",
  "page.concurrency.queue.alreadyGone": "那个回合已不在队列中；队列已重新读取。",
  "page.concurrency.queue.removeFailed": "无法移除那个回合。",
  "page.concurrency.queue.noRemovableId": "引擎未给出该回合的可移除标识，因此无法在此移除。",
  "page.concurrency.queue.unavailable": "此宿主无法移除排队中的回合。",
  "page.concurrency.subagents.heading": "子代理运行",
  "page.concurrency.subagents.loading": "正在读取子代理运行…",
  "page.concurrency.subagents.emptyTitle": "没有子代理运行",
  "page.concurrency.subagents.emptyBody": "被委派的任务在运行期间及结束后会显示在此。",
  "page.concurrency.subagents.errorTitle": "无法读取子代理运行",
  // 运行状态的四种取值，每项一个词，读起来是状态而不是句子；四种状态互不借用措辞。
  "page.concurrency.subagents.pending": "待处理",
  "page.concurrency.subagents.running": "运行中",
  "page.concurrency.subagents.completed": "已完成",
  "page.concurrency.subagents.error": "失败",
  "page.concurrency.subagents.tokens": "{count} 个 token",
  "page.concurrency.subagents.tokensUnknown": "未报告 token 数",
  "page.concurrency.subagents.duration": "{seconds} 秒",
  "page.concurrency.subagents.durationUnknown": "未报告时长",
  "page.concurrency.subagents.nested": "嵌套运行",
  "page.concurrency.subagents.readTranscript": "读取记录",
  "page.concurrency.subagents.readTranscriptName": "读取 {label} 的记录",
  "page.concurrency.subagents.transcriptUnavailable": "此宿主无法读取子代理记录。",
  "page.concurrency.subagents.readFailed": "无法读取记录。",
};
