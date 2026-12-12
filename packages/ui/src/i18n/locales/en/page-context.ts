/**
 * The context and cost page.
 *
 * Token pressure, the usage reading and the share bar's own vocabulary.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const pageContext = {
  // The context page. Four figures together: the engine's own report, the
  // ceiling, the share of it, and which layer supplied the ceiling. The wording
  // avoids "occupancy" -- the figure also counts output and cache reads.
  "page.context.title": "Context and cost",
  "page.context.ratio.heading": "Context (engine-reported)",
  "page.context.ratio.used": "Reported total",
  "page.context.ratio.usedNote":
    "The context total the engine reported for this step; it also counts output and cache reads.",
  "page.context.ratio.limit": "Upper limit",
  "page.context.ratio.percentage": "Share of the limit",
  "page.context.ratio.source": "Limit from",
  "page.context.ratio.limitUnknown": "Upper limit unknown",
  "page.context.ratio.notReported": "Not reported",
  "page.context.ratio.estimated": "Includes estimates",
  "page.context.ratio.estimatedNote":
    "The three-part breakdown is estimated; the total is the engine's own figure.",
  "page.context.source.conversation": "Conversation override",
  "page.context.source.agent": "Agent configuration",
  "page.context.source.model": "Model catalog",
  "page.context.source.none": "None",
  // The breakdown: an estimate over the engine's reported total, never over its
  // own sum, and no percentage at all when that total is absent.
  "page.context.parts.heading": "Where it goes",
  "page.context.parts.system": "System (including memory)",
  "page.context.parts.tools": "Tools",
  "page.context.parts.messages": "Messages",
  "page.context.parts.absent": "This report carried no three-part breakdown.",
  "page.context.parts.difference":
    "The three parts do not add up to the total: cache reads and output count in the total too.",
  // The bar's accessible name. "Where the reported total went" rather than
  // "composition of the total": the parts are an estimate of how much of the
  // engine's own figure they account for, not of what that figure is made of.
  "page.context.parts.chart": "Where the reported total went",
  // The usage section, drawn only when the engine's receipt is available. The
  // figure is cumulative for this agent rather than for the conversation, so
  // every sentence here names that scope: the number is right, and so is what
  // the page says about it.
  "page.context.usage.heading": "Usage breakdown",
  // Where the figures come from. Both shells read the same engine capability, so
  // the sentence names it once here rather than per shell.
  "page.context.usage.source": "Source: the engine's usage ledger (usage.aggregate).",
  "page.context.usage.total": "This agent's cumulative usage",
  // The dimension the reading has, and the one it does not. A missing per-run
  // breakdown is stated rather than drawn as an empty table: the ledger keeps a
  // session id and records no run id, so no figure can be attributed to a run.
  "page.context.usage.dimension": "Dimension: this agent's cumulative ledger rows.",
  "page.context.usage.runsUnrecorded":
    "No run dimension is recorded: the ledger keeps a session id but no run id, so no figure is attributed to a run.",
  "page.context.usage.runsIncluded": "The total includes the per-run figures.",
  "page.context.usage.runsExcluded": "The total excludes the per-run figures.",
  // Never-read is not a zero measurement: nothing has answered yet, so the
  // section says exactly that instead of claiming the agent used nothing.
  "page.context.usage.empty": "No usage reading yet",
  "page.context.usage.emptyHint":
    "The engine's usage ledger has not answered for this agent. This is not a zero total.",
  "page.context.usage.error": "The engine's usage ledger is unavailable",
  // The four billed buckets the total is the sum of, in receipt order. They are
  // the receipt's own counters, so the labels name what the engine charges for
  // rather than restating the math. `reasoning` is not among them: it is part of
  // the output figure, and a fifth row would count those tokens twice.
  "page.context.usage.chart": "Usage by bucket",
  "page.context.usage.prompt": "Uncached input",
  "page.context.usage.cachedInput": "Cached input (read)",
  "page.context.usage.cacheWrite": "Cache write",
  "page.context.usage.completion": "Output",
  // The engine's own money estimate. It is shown only when the engine priced the
  // reading; an unpriced one is stated instead, so the absence of a figure is
  // never read as a zero cost.
  "page.context.usage.cost": "Estimated cost",
  "page.context.usage.costNote": "The engine's own estimate of what these tokens cost.",
  "page.context.usage.unbilled":
    "No price was reported for these tokens, so no cost figure is shown. This is not a zero cost.",
  "page.context.usage.tabsLabel": "Usage view",
  "page.context.usage.tabOverview": "Overview",
  "page.context.usage.tabDetail": "Detail",
  "page.context.usage.todayTokens": "Today",
  "page.context.usage.hitRate": "Cache hit rate",
  "page.context.usage.streak": "Active streak",
  "page.context.usage.daysUnit": "{count, plural, one {# day} other {# days}}",
  "page.context.usage.turns": "Turns",
  "page.context.usage.steps": "Model steps",
  "page.context.usage.reasoning": "Reasoning",
  "page.context.usage.wallTime": "Wall time",
  "page.context.usage.apiTime": "API time",
  "page.context.usage.heatmapTitle": "4-week activity",
  "page.context.usage.heatmapLess": "Less",
  "page.context.usage.heatmapMore": "More",
  "page.context.usage.weekNow": "now",
  "page.context.usage.weekOffset": "-{count}w",
  "page.context.usage.heatmapTooltip":
    "{date}: {tokens} tokens · {turns, plural, one {# turn} other {# turns}}{cost}",
  "page.context.usage.historyTooltip":
    "{date}: {total} tokens ({promptLabel} {prompt}, {hitLabel} {hit}, {writeLabel} {write}, {outLabel} {out})",
  "page.context.usage.weekdayMon": "Mon",
  "page.context.usage.weekdayTue": "Tue",
  "page.context.usage.weekdayWed": "Wed",
  "page.context.usage.weekdayThu": "Thu",
  "page.context.usage.weekdayFri": "Fri",
  "page.context.usage.weekdaySat": "Sat",
  "page.context.usage.weekdaySun": "Sun",
  "page.context.usage.costTableTitle": "Billing breakdown",
  "page.context.usage.historyTitle": "Last 14 days",
  "page.context.usage.historyEmpty": "No daily ledger buckets recorded in the last 14 days.",
  "page.context.usage.colBucket": "Bucket",
  "page.context.usage.colTokens": "Tokens",
  "page.context.usage.colShare": "Share",
  "page.context.usage.colCost": "Est. cost",
  "page.context.usage.colTotal": "Total",
  "page.context.usage.colDate": "Day",
  "page.context.usage.colMiss": "Miss",
  "page.context.usage.colHit": "Hit",
  "page.context.usage.colWrite": "Write",
  "page.context.usage.colOut": "Out",
  "page.context.usage.colTurns": "Turns",
  // The compaction entry opens the panel; preparing and committing a cut both
  // happen inside it.
  "page.context.compaction.heading": "Compaction",
  "page.context.compaction.hint":
    "Compaction happens in the conversation's compaction panel; this entry only opens it.",
  "page.context.compaction.open": "Open the compaction panel",
  // The four states. The empty one is about the conversation's context reading:
  // the usage section on this page is scoped to the agent, so "no usage" here
  // would contradict the sentence that section draws when its receipt is empty.
  "page.context.empty.title": "No context figures for this conversation yet",
  "page.context.empty.description":
    "The engine reports the context total for this conversation. Send a message and let it finish, and the figures appear here.",
  // The same arm when no conversation is named: the page was opened without
  // one, so it states no conversation and draws the agent-scoped cost alone.
  "page.context.costOnly.title": "No conversation selected",
  "page.context.costOnly.description":
    "Open a conversation to see its context figures. This page can still state the agent's cumulative cost without one.",
  "page.context.error.title": "The context figures could not be read",
  "page.context.unavailable.title": "Context figures are unavailable here",
  "page.context.unavailable.description":
    "This shell does not supply the context figures this page reads, so no numbers are shown.",
  // Grouping and the percent sign belong to the ICU formatter, not this file.
  "page.context.unit.tokens": "{value, plural, one {# token} other {# tokens}}",
  "page.context.unit.percent": "{value, number}%",
  // The title-band chip's accessible name. Its visible text is a figure, so the
  // name has to say what pressing the chip opens rather than repeat the number.
  "a11y.contextChip.open": "Open the context and cost page",
  // The plan quota section. A window that reported no figure is not a window with
  // zero usage, so "not reported" is its own sentence, and an account with no
  // metered window says that instead of drawing a 0%.
  "page.context.quota.heading": "Plan quota",
  "page.context.quota.source": "Source: the ChatGPT plan usage read (usage.chatgpt).",
  "page.context.quota.loading": "Reading the plan usage…",
  "page.context.quota.plan": "Plan",
  "page.context.quota.planUnknown": "Plan not reported",
  "page.context.quota.limitReached": "Limit reached",
  "page.context.quota.rateLimitedBy": "Limited by {type}",
  "page.context.quota.windowUsed": "Used",
  "page.context.quota.windowReset": "Resets",
  "page.context.quota.windowLength": "Window length",
  "page.context.quota.notReported": "Not reported",
  "page.context.quota.percent": "{value}%",
  "page.context.quota.durationMinutes": "{count} min",
  "page.context.quota.durationHours": "{count} h",
  "page.context.quota.durationDays": "{count} d",
  "page.context.quota.incomplete":
    "No window reported a complete figure. The lines below carry what the account did report.",
  "page.context.quota.unbilled":
    "The account reports no metered quota window, so there is no usage figure to measure.",
  "page.context.quota.credits": "Credits",
  "page.context.quota.creditsUnlimited": "Unlimited",
  "page.context.quota.creditsAvailable": "{count} available",
  "page.context.quota.creditsBalance": "Balance {balance}",
  "page.context.quota.creditsNone": "None available",
  "page.context.quota.individualLimit": "Spend limit",
  "page.context.quota.individualLimitValue": "{used} of {limit}",
  "page.context.quota.individualRemainingLabel": "Remaining",
  "page.context.quota.individualRemaining": "{percent}% remaining",
  "page.context.quota.notConnectedTitle": "No ChatGPT account is connected",
  "page.context.quota.notConnectedDescription":
    "Connect a ChatGPT account for this provider store to see how much of its plan is used.",
  "page.context.quota.unsupportedTitle": "This target cannot report plan quota",
  "page.context.quota.unsupportedDescription":
    "The engine answers that the provider store this read names does not serve the plan usage read.",
  "page.context.quota.refusedTitle": "The plan usage read was refused",
  "page.context.quota.errorTitle": "The plan usage could not be read",
  // The pending-changes section. "Nothing is waiting" is a measured answer, not an
  // absent one, and the two are separate titles; a memory half that could not be
  // read says so rather than counting as clean.
  "page.context.pending.heading": "Pending context changes",
  "page.context.pending.loading": "Checking what is waiting to apply…",
  "page.context.pending.waitingTitle": "Changes are waiting to apply",
  "page.context.pending.waitingDescription":
    "The conversation registered changes that its frozen context prefix has not applied yet.",
  "page.context.pending.clearTitle": "Nothing waiting to apply",
  "page.context.pending.clearDescription":
    "The frozen context prefix and the live declarations agree.",
  "page.context.pending.noSnapshotTitle": "No frozen context prefix yet",
  "page.context.pending.noSnapshotDescription":
    "This conversation has not frozen a context prefix, so there is nothing to compare a registered change against.",
  "page.context.pending.toolsHeading": "Tool declarations",
  "page.context.pending.toolsChanged": "The live tool declarations differ from the frozen ones.",
  "page.context.pending.toolsUnchanged": "The tool declarations match the frozen ones.",
  "page.context.pending.toolsAdded": "Added: {names}",
  "page.context.pending.toolsRemoved": "Removed: {names}",
  "page.context.pending.memoryHeading": "Memory",
  "page.context.pending.memoryPending": "A memory change is registered.",
  "page.context.pending.memoryClean": "No memory change is registered.",
  "page.context.pending.memoryUnknown":
    "The memory half could not be read, so the difference is unknown.",
  "page.context.pending.memoryUnattributed":
    "The report does not say whether the waiting change is in the memory half.",
  "page.context.pending.memoryOff":
    "Memory is off for this agent, so it is not part of this report.",
  "page.context.pending.dirty":
    "The memory working tree has uncommitted changes. These are not counted as pending.",
  "page.context.pending.unansweredTitle": "Nobody answered the pending read",
  "page.context.pending.unsupportedTitle": "This backend cannot report pending changes",
  "page.context.pending.refusedTitle": "The engine refused the pending read",
};
