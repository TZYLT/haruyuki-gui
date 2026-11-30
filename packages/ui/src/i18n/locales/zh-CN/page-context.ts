/**
 * The context and cost page - the Chinese catalogue.
 *
 * Token pressure, the usage reading and the share bar's own vocabulary.
 *
 * One part of the Chinese catalogue; `zhCN` in `../zh-CN.js` spreads it. The
 * English part of the same name holds the reference key set, and `zh-CN.js`
 * alone enforces that the two agree.
 */

export const pageContext = {
  // 上下文与成本页。四项一组：引擎上报的量、上限、占上限的比例、上限来自哪一层。
  // 文案刻意不说"占用"：这个数字含输出与缓存读，是引擎自己的计法，不是精确占位。
  "page.context.title": "上下文与成本",
  "page.context.ratio.heading": "上下文（引擎上报）",
  "page.context.ratio.used": "上报总量",
  "page.context.ratio.usedNote": "引擎在这一步上报的上下文总量，含输出与缓存读。",
  "page.context.ratio.limit": "上限",
  "page.context.ratio.percentage": "占上限",
  "page.context.ratio.source": "上限来源",
  "page.context.ratio.limitUnknown": "上限未知",
  "page.context.ratio.notReported": "未上报",
  "page.context.ratio.estimated": "含估算",
  "page.context.ratio.estimatedNote": "三项分解是估算值；总量是引擎自己的数字。",
  "page.context.source.conversation": "会话覆盖",
  "page.context.source.agent": "agent 配置",
  "page.context.source.model": "模型目录",
  "page.context.source.none": "无",
  // 三项分解。分子是估算，分母只可能是引擎上报的总量；两项分母都不认的时候不画百分比。
  "page.context.parts.heading": "三项分解",
  "page.context.parts.system": "系统（含记忆）",
  "page.context.parts.tools": "工具",
  "page.context.parts.messages": "消息",
  "page.context.parts.absent": "这次上报没有三项分解。",
  "page.context.parts.difference": "三项之和与总量有差额：缓存命中与输出也计入总量。",
  // 用量分项。引擎回执可用时给累计量；这个数字按 agent 累计，不按单个对话累计，
  // 所以三句文案都写明范围——数字对、口径也得对。
  "page.context.usage.heading": "用量分项",
  "page.context.usage.total": "这个 agent 的累计用量",
  "page.context.usage.scope": "统计范围",
  "page.context.usage.includesPerRun": "含单次运行",
  "page.context.usage.excludesPerRun": "不含单次运行",
  "page.context.usage.empty": "这个 agent 还没有用量记录",
  "page.context.usage.emptyHint": "引擎上报用量后，这里会显示这个 agent 的累计用量。",
  "page.context.usage.error": "用量没能读出来",
  // 压缩入口。这一页只负责打开面板，准备与提交都在面板里。
  "page.context.compaction.heading": "压缩",
  "page.context.compaction.hint": "压缩在对话页的压缩面板里进行；这里只负责打开它。",
  "page.context.compaction.open": "打开压缩面板",
  // 四态。空态说的是本会话的上下文读数；同一页的用量分项按 agent 累计，
  // 这里若说"没有用量"，就会和那一节空回执时的句子互相打架。
  "page.context.empty.title": "本会话还没有上下文数字",
  "page.context.empty.description":
    "引擎会为这个会话上报上下文总量。发一条消息并等它跑完，这里就会出现本会话的数字。",
  "page.context.error.title": "上下文数字没能读出来",
  "page.context.unavailable.title": "这里没有上下文数字",
  "page.context.unavailable.description":
    "这个壳不提供这一页要读的上下文数字，所以这里不显示任何数字。",
  // 数字本身。千分位与百分号交给 ICU，两种语言各自排版。
  "page.context.unit.tokens": "{value, plural, other {# tokens}}",
  "page.context.unit.percent": "{value, number}%",
};
