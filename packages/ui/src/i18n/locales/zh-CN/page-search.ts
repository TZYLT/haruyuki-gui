/**
 * 搜索页正文。
 *
 * 共用搜索页正文绘制的文案，位于 `page.search.` 前缀下。语种间必须保持的区别
 * 与页面本身一致：范围句区分「只搜当前 agent」与「已宽化到全部 agent」；
 * 空结果是一次成功搜索没有匹配，而不是失败；引擎写下的拒绝句另起标题，
 * 与搜索本身出错分开。
 *
 * `page.search.title` 与 `page.search.unavailable` 在 `page-frame.ts` 中，
 * 属于随页面框架引入的键。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const pageSearch = {
  "page.search.label": "搜索词",
  "page.search.submit": "搜索",
  "page.search.scopeAgent": "仅搜索当前 agent 的会话。",
  "page.search.scopeAllAgents": "已搜索全部 agent 的会话。",
  "page.search.scopeRestricted": "正在搜索 agent：{agents}。",
  "page.search.scopeTitle": "搜索范围",
  "page.search.scopeChoose": "选择 agent…",
  "page.search.scopeLoading": "正在读取本窗口可搜索的 agent…",
  "page.search.scopeApply": "应用 agent 集合",
  "page.search.scopeChooseAll": "本列表中的全部 agent",
  "page.search.coverageAnswered": "已搜索：{agents}。",
  "page.search.coverageFailed": "未搜索 agent {agentId}：{reason}",
  "page.search.coverageWithHits": "Agent {agentId}：{count} 条匹配消息。",
  "page.search.coverageNoHits": "Agent {agentId}：已搜索，没有匹配消息。",
  "page.search.coverageUnreportedReason": "未报告原因",
  "page.search.coverageConfirmedList":
    "本覆盖说明反映应用范围时确认的 {count} 个 agent；此后新建的 agent 不在其中。",
  "page.search.idleTitle": "搜索会话",
  "page.search.idleDescription": "输入关键词并按回车，搜索当前 agent 的消息。",
  "page.search.searching": "正在搜索 {query}…",
  "page.search.resultsLabel": "搜索结果",
  "page.search.openHint": "按 Enter 打开这条消息",
  "page.search.agentGroup": "Agent {agentId}",
  "page.search.conversationGroup": "会话 {conversationId}",
  "page.search.emptyTitle": "没有匹配结果",
  "page.search.emptyDescriptionAgent": "当前 agent 没有消息匹配该查询。",
  "page.search.emptyDescriptionAgents": "所选 agent 没有消息匹配该查询。",
  "page.search.emptyDescriptionAllAgents": "所有 agent 都没有消息匹配该查询。",
  "page.search.hidden": "有 {count} 条结果因当前读者无权查看而被隐藏。",
  "page.search.unattributed": "有 {count} 条结果无法归属到具体 agent 与会话。",
  "page.search.errorTitle": "搜索失败",
  "page.search.refusedTitle": "引擎拒绝了本次搜索",
  // 日期边界，以及复述一次读取所依据条件的句子。无法读成日期的输入会被拒绝，
  // 不会被猜测；起止颠倒的一对会说明哪一端在前。
  "page.search.dateStartLabel": "起始日期",
  "page.search.dateEndLabel": "结束日期",
  "page.search.dateClear": "清除日期",
  "page.search.dateUnreadable": "无法读取该日期。请输入日历日期，例如 2026-01-31。",
  "page.search.dateReversed": "起始日期晚于结束日期。",
  "page.search.conditionsQuery": "搜索词：{query}",
  "page.search.conditionsScope": "范围：{scope}",
  "page.search.conditionsDatesRange": "日期：{start} 至 {end}",
  "page.search.conditionsDatesFrom": "日期：自 {start} 起",
  "page.search.conditionsDatesUntil": "日期：截至 {end}",
  "page.search.conditionsDatesNone": "日期：无",
};
