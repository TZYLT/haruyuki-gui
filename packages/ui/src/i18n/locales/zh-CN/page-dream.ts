/**
 * 梦境页正文。
 *
 * 共用梦境页绘制的文案，位于 `page.dream.` 前缀下。页面自身表里的分组键不带
 * 命名空间（`status.heading`、`run.refused`、`validation.noteTooLong`）；本分片
 * 就是那张表加上目录前缀，宿主解析这些键即可得到页面措辞，不需要第二种拼写。
 *
 * 文案区分页面拒绝合并的状态：引擎拒绝的运行不是运行失败；后续状态无法读取的
 * 运行不算已确认开始；超长笔记会被拒绝，绝不会被截短；保存后无法读回新值时，
 * 句子会说明这一点。
 *
 * `page.dream.title` 命名该页，`page.dream.notWired` 是构建未接入梦境运行时
 * 壳所显示的句子。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const pageDream = {
  "page.dream.title": "梦境",
  "page.dream.unknown": "未知",
  "page.dream.retry": "重试",
  "page.dream.notWired": "当前构建尚未接入梦境运行。",
  "page.dream.status.heading": "状态",
  "page.dream.status.enabled": "梦境运行",
  "page.dream.status.on": "已启用",
  "page.dream.status.off": "已禁用",
  "page.dream.status.running": "当前运行",
  "page.dream.status.runningSince": "自 {at} 起运行",
  "page.dream.status.runningUsage": "已用 tokens",
  "page.dream.status.runningTier": "档位",
  "page.dream.status.notRunning": "当前没有运行",
  "page.dream.status.lastRun": "最近一次运行",
  "page.dream.status.lastRunEntry": "{status}（{trigger}）· {at}",
  "page.dream.status.noLastRun": "没有运行记录",
  "page.dream.status.nextEligible": "下次可运行",
  "page.dream.status.nextEligibleAt": "{at}",
  "page.dream.status.noNextEligible": "暂无到期的空闲窗口",
  "page.dream.status.refresh": "刷新状态",
  // 打开上次运行的记录。记录是隐藏会话，打开后即为只读；记录已不存在的运行会
  // 明说，而不是画出一份空记录。
  "page.dream.status.openRun": "打开该次运行",
  "page.dream.status.opening": "正在打开…",
  "page.dream.status.openedRun": "已打开该次运行的记录。该记录为只读：其中内容无法发送或审批。",
  "page.dream.status.openMissing": "没有与此运行匹配的隐藏记录；它可能已被删除，或已不再隐藏。",
  "page.dream.status.openFailed": "无法打开该次运行的记录。",
  "page.dream.settings.heading": "设置",
  "page.dream.settings.enabled": "允许该 agent 运行梦境",
  "page.dream.settings.budget": "每次运行的 token 预算",
  "page.dream.settings.budgetHint": "需为大于零的整数 tokens。",
  "page.dream.settings.tiers": "档位",
  "page.dream.settings.save": "保存设置",
  "page.dream.settings.saving": "正在保存…",
  "page.dream.settings.saved": "已保存；下面的值已读回。",
  "page.dream.settings.unconfirmed": "已保存，但无法读回新值。",
  "page.dream.settings.saveFailed": "无法保存设置。",
  "page.dream.settings.unavailable": "此宿主不提供保存梦境设置的方式。",
  "page.dream.notes.heading": "下次运行的笔记",
  "page.dream.notes.label": "笔记",
  "page.dream.notes.hint": "1 到 {limit} 个字符。超长笔记会被拒绝，绝不会被截短。",
  "page.dream.notes.placeholder": "下次梦境运行应该记住什么？",
  "page.dream.notes.add": "添加笔记",
  "page.dream.notes.adding": "正在添加…",
  "page.dream.notes.remove": "移除",
  "page.dream.notes.removing": "正在移除…",
  "page.dream.notes.counter": "{used} / {limit} 个字符",
  "page.dream.notes.refresh": "刷新笔记",
  "page.dream.notes.emptyTitle": "没有排队的笔记",
  "page.dream.notes.emptyBody": "下次梦境运行会读取该队列。",
  "page.dream.notes.added": "笔记已入队。",
  "page.dream.notes.alreadyGone": "队列中已没有该笔记；已重新读取列表。",
  "page.dream.notes.clear": "清空笔记",
  "page.dream.notes.clearing": "正在清空…",
  "page.dream.notes.cleared": "已清空 {count} 条笔记；已重新读取队列。",
  "page.dream.notes.clearFailed": "无法清空笔记。",
  "page.dream.notes.addFailed": "无法将笔记加入队列。",
  "page.dream.notes.removeFailed": "无法移除该笔记。",
  "page.dream.notes.unavailable": "此宿主不提供梦境笔记。",
  "page.dream.run.heading": "手动运行",
  "page.dream.run.budget": "本次运行的预算（tokens，可选）",
  "page.dream.run.budgetHint": "留空则使用该 agent 的每次运行预算。运行报告的预算从引擎读取。",
  "page.dream.run.start": "立即运行",
  "page.dream.run.running": "正在运行…",
  "page.dream.run.inProgress": "已有运行正在进行。",
  "page.dream.run.started": "运行已开始。",
  "page.dream.run.startedUnread": "运行已开始，但部分后续状态无法读取。",
  "page.dream.run.runId": "运行 ID：{id}",
  "page.dream.run.refused": "引擎拒绝了本次运行；没有启动任何运行。",
  "page.dream.run.failed": "运行请求失败。",
  "page.dream.run.outcomeNote": "上面的状态已重新读取；这是判断运行是否在进行的唯一证据。",
  "page.dream.run.unavailable": "此宿主不提供手动梦境运行。",
  "page.dream.validation.budget": "预算必须是大于零的整数 tokens；未发送任何内容。",
  "page.dream.validation.budgetTooLarge": "梦境运行最多可使用 {limit} tokens；未发送任何内容。",
  "page.dream.validation.noteEmpty": "添加笔记前请先写下要记住的内容。",
  "page.dream.validation.noteTooLong": "笔记最多 {limit} 个字符；未保存，也未截短。",
  "page.dream.validation.queueFull": "队列已满（上限 {limit} 条笔记）；请先移除一条再加。",
  "page.dream.failure.refused": "引擎拒绝了该请求。",
  "page.dream.failure.transport": "请求无法送达引擎。",
  "page.dream.failure.permission": "引擎出于权限原因拒绝了该请求。",
  "page.dream.failure.engine": "引擎报告了错误。",
  "page.dream.failure.invalid": "请求在发送前即被拒绝。",
  "page.dream.failure.malformed": "无法解析引擎的应答。",
};
