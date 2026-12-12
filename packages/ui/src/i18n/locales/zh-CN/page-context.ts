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
  // 堆叠条的读屏名称。"总量去向"而不是"总量的构成"：三项只是估算，说的是它们占了
  // 引擎那个数字的多少，不是那个数字由什么组成。
  "page.context.parts.chart": "上报总量的去向",
  // 用量分项。引擎回执可用时给累计量；这个数字按 agent 累计，不按单个对话累计，
  // 所以三句文案都写明范围——数字对、口径也得对。
  "page.context.usage.heading": "用量分项",
  // 数据来源。两个壳读的是同一个引擎能力，所以只在这里写一次。
  "page.context.usage.source": "数据来源：引擎用量账本（usage.aggregate）。",
  "page.context.usage.total": "这个 agent 的累计用量",
  // 读数的维度，以及它没有的那个维度。缺按运行的拆分要明说，不能画一张空表：
  // 账本保存会话 id，不记录 run id，所以没有任何数字能归到某次运行。
  "page.context.usage.dimension": "维度：这个 agent 的累计账本行。",
  "page.context.usage.runsUnrecorded":
    "未记录运行维度：账本保存会话 id，没有 run id，因此没有任何数字归到某次运行。",
  "page.context.usage.runsIncluded": "该总量包含按运行统计的数字。",
  "page.context.usage.runsExcluded": "该总量不含按运行统计的数字。",
  // 从未读到不等于零：还没有任何回答，所以只说这件事，不说这个 agent 没有用量。
  "page.context.usage.empty": "还没有用量读数",
  "page.context.usage.emptyHint": "引擎用量账本尚未返回这个 agent 的读数；这不是零用量。",
  "page.context.usage.error": "引擎用量账本不可用",
  // 总量由这四个计费桶相加而成，顺序即回执顺序。名字说的是引擎按什么计费，
  // 不是把算式念一遍。reasoning 不在其中：它已经算在输出里，多一行就是重复计数。
  "page.context.usage.chart": "按计费桶拆分的用量",
  "page.context.usage.prompt": "未命中缓存的输入",
  "page.context.usage.cachedInput": "缓存读",
  "page.context.usage.cacheWrite": "缓存写入",
  "page.context.usage.completion": "输出",
  // 引擎自己的花费估算。只有引擎给这次读数定过价才显示；未定价时改用一句说明，
  // 免得空着的费用行被读成零花费。
  "page.context.usage.cost": "估算花费",
  "page.context.usage.costNote": "引擎自己估算的这些 token 的花费。",
  "page.context.usage.unbilled":
    "引擎未返回这些 token 的价格，因此不显示费用数字；这不等于零费用。",
  "page.context.usage.tabsLabel": "用量视图",
  "page.context.usage.tabOverview": "概览",
  "page.context.usage.tabDetail": "明细",
  "page.context.usage.todayTokens": "今日用量",
  "page.context.usage.hitRate": "缓存命中率",
  "page.context.usage.streak": "连续活跃",
  "page.context.usage.daysUnit": "{count, plural, other {# 天}}",
  "page.context.usage.turns": "轮次",
  "page.context.usage.steps": "模型调用",
  "page.context.usage.reasoning": "推理",
  "page.context.usage.wallTime": "总耗时",
  "page.context.usage.apiTime": "API 耗时",
  "page.context.usage.heatmapTitle": "近 4 周活跃度",
  "page.context.usage.heatmapLess": "少",
  "page.context.usage.heatmapMore": "多",
  "page.context.usage.weekNow": "本周",
  "page.context.usage.weekOffset": "-{count}周",
  "page.context.usage.heatmapTooltip": "{date}：{tokens} tokens · {turns} 轮{cost}",
  "page.context.usage.historyTooltip":
    "{date}：{total} tokens（{promptLabel} {prompt}，{hitLabel} {hit}，{writeLabel} {write}，{outLabel} {out}）",
  "page.context.usage.weekdayMon": "一",
  "page.context.usage.weekdayTue": "二",
  "page.context.usage.weekdayWed": "三",
  "page.context.usage.weekdayThu": "四",
  "page.context.usage.weekdayFri": "五",
  "page.context.usage.weekdaySat": "六",
  "page.context.usage.weekdaySun": "日",
  "page.context.usage.costTableTitle": "计费分项明细",
  "page.context.usage.historyTitle": "近 14 天趋势与明细",
  "page.context.usage.historyEmpty": "近 14 天暂无按日记录的用量分桶。",
  "page.context.usage.colBucket": "计费桶",
  "page.context.usage.colTokens": "Tokens",
  "page.context.usage.colShare": "占比",
  "page.context.usage.colCost": "估算花费",
  "page.context.usage.colTotal": "合计",
  "page.context.usage.colDate": "日期",
  "page.context.usage.colMiss": "未命中",
  "page.context.usage.colHit": "缓存读",
  "page.context.usage.colWrite": "缓存写",
  "page.context.usage.colOut": "输出",
  "page.context.usage.colTurns": "轮次",
  // 压缩入口。这一页只负责打开面板，准备与提交都在面板里。
  "page.context.compaction.heading": "压缩",
  "page.context.compaction.hint": "压缩在对话页的压缩面板里进行；这里只负责打开它。",
  "page.context.compaction.open": "打开压缩面板",
  // 四态。空态说的是本会话的上下文读数；同一页的用量分项按 agent 累计，
  // 这里若说"没有用量"，就会和那一节空回执时的句子互相打架。
  "page.context.empty.title": "本会话还没有上下文数字",
  "page.context.empty.description":
    "引擎会为这个会话上报上下文总量。发一条消息并等它跑完，这里就会出现本会话的数字。",
  // 同一个空状态，但没有指定会话：页面被打开时没有带会话，所以不声称任何会话，只画按智能体统计的费用。
  "page.context.costOnly.title": "未选择会话",
  "page.context.costOnly.description":
    "打开一个会话就能看到它的上下文数字。没有会话时，这一页仍能给出该智能体的累计费用。",
  "page.context.error.title": "上下文数字没能读出来",
  "page.context.unavailable.title": "这里没有上下文数字",
  "page.context.unavailable.description":
    "这个壳不提供这一页要读的上下文数字，所以这里不显示任何数字。",
  // 数字本身。千分位与百分号交给 ICU，两种语言各自排版。
  "page.context.unit.tokens": "{value, plural, other {# tokens}}",
  "page.context.unit.percent": "{value, number}%",
  // 标题栏徽标的读屏名称。可见文字只是一个数字，所以名字要说清按下它打开什么。
  "a11y.contextChip.open": "打开上下文与成本页",
  // 套餐配额分区。未报告数值的窗口不等于用量为零，因此“未报告”是独立句子；
  // 没有按量计费窗口的账号会明确说明，而不是画出一个 0%。
  "page.context.quota.heading": "套餐配额",
  "page.context.quota.source": "来源：ChatGPT 套餐用量读取（usage.chatgpt）。",
  "page.context.quota.loading": "正在读取套餐用量…",
  "page.context.quota.plan": "套餐",
  "page.context.quota.planUnknown": "未报告套餐",
  "page.context.quota.limitReached": "已达上限",
  "page.context.quota.rateLimitedBy": "受 {type} 限制",
  "page.context.quota.windowUsed": "已用",
  "page.context.quota.windowReset": "重置时间",
  "page.context.quota.windowLength": "窗口长度",
  "page.context.quota.notReported": "未报告",
  "page.context.quota.percent": "{value}%",
  "page.context.quota.durationMinutes": "{count} 分钟",
  "page.context.quota.durationHours": "{count} 小时",
  "page.context.quota.durationDays": "{count} 天",
  "page.context.quota.incomplete": "没有任何窗口报告完整数值。下方各行列出账号实际报告的内容。",
  "page.context.quota.unbilled": "账号未报告按量计费的配额窗口，因此没有可衡量的用量数值。",
  "page.context.quota.credits": "额度",
  "page.context.quota.creditsUnlimited": "无限制",
  "page.context.quota.creditsAvailable": "可用 {count}",
  "page.context.quota.creditsBalance": "余额 {balance}",
  "page.context.quota.creditsNone": "无可用额度",
  "page.context.quota.individualLimit": "支出上限",
  "page.context.quota.individualLimitValue": "{used} / {limit}",
  "page.context.quota.individualRemainingLabel": "剩余",
  "page.context.quota.individualRemaining": "剩余 {percent}%",
  "page.context.quota.notConnectedTitle": "未连接 ChatGPT 账号",
  "page.context.quota.notConnectedDescription":
    "为此提供方存储连接 ChatGPT 账号，即可查看其套餐的使用情况。",
  "page.context.quota.unsupportedTitle": "此目标无法报告套餐配额",
  "page.context.quota.unsupportedDescription":
    "引擎答复称，此读取所指的提供方存储不提供套餐用量读取。",
  "page.context.quota.refusedTitle": "套餐用量读取被拒绝",
  "page.context.quota.errorTitle": "无法读取套餐用量",
  // 待应用变更分区。“没有待应用的内容”是实测答复而不是缺失答复，两者各有标题；
  // 无法读取的记忆部分会明确说明，而不会计为干净。
  "page.context.pending.heading": "待应用的上下文变更",
  "page.context.pending.loading": "正在检查待应用的内容…",
  "page.context.pending.waitingTitle": "有变更等待应用",
  "page.context.pending.waitingDescription":
    "会话登记了变更，但其已冻结的上下文前缀尚未应用这些变更。",
  "page.context.pending.clearTitle": "没有待应用的内容",
  "page.context.pending.clearDescription": "已冻结的上下文前缀与实时声明一致。",
  "page.context.pending.noSnapshotTitle": "尚无已冻结的上下文前缀",
  "page.context.pending.noSnapshotDescription":
    "此会话尚未冻结上下文前缀，因此没有可比对已登记变更的对象。",
  "page.context.pending.toolsHeading": "工具声明",
  "page.context.pending.toolsChanged": "实时工具声明与已冻结的声明不同。",
  "page.context.pending.toolsUnchanged": "工具声明与已冻结的声明一致。",
  "page.context.pending.toolsAdded": "新增：{names}",
  "page.context.pending.toolsRemoved": "移除：{names}",
  "page.context.pending.memoryHeading": "记忆",
  "page.context.pending.memoryPending": "已登记一项记忆变更。",
  "page.context.pending.memoryClean": "未登记记忆变更。",
  "page.context.pending.memoryUnknown": "无法读取记忆部分，因此差异未知。",
  "page.context.pending.memoryUnattributed": "报告未说明等待中的变更是否属于记忆部分。",
  "page.context.pending.memoryOff": "此 Agent 已关闭记忆，因此不在本报告范围内。",
  "page.context.pending.dirty": "记忆工作区有未提交的变更。这些变更不计为待应用。",
  "page.context.pending.unansweredTitle": "无人应答待应用读取",
  "page.context.pending.unsupportedTitle": "此后端无法报告待应用的变更",
  "page.context.pending.refusedTitle": "引擎拒绝待应用读取",
};
