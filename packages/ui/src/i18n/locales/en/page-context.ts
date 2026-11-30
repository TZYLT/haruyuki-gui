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
  // The usage section, drawn only when the engine's receipt is available. The
  // figure is cumulative for this agent rather than for the conversation, so
  // every sentence here names that scope: the number is right, and so is what
  // the page says about it.
  "page.context.usage.heading": "Usage breakdown",
  "page.context.usage.total": "This agent's cumulative usage",
  "page.context.usage.scope": "Scope",
  "page.context.usage.includesPerRun": "Includes per-run turns",
  "page.context.usage.excludesPerRun": "Excludes per-run turns",
  "page.context.usage.empty": "No usage recorded for this agent yet",
  "page.context.usage.emptyHint":
    "This agent's cumulative total appears here once the engine reports usage.",
  "page.context.usage.error": "Usage could not be read",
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
  "page.context.error.title": "The context figures could not be read",
  "page.context.unavailable.title": "Context figures are unavailable here",
  "page.context.unavailable.description":
    "This shell does not supply the context figures this page reads, so no numbers are shown.",
  // Grouping and the percent sign belong to the ICU formatter, not this file.
  "page.context.unit.tokens": "{value, plural, one {# token} other {# tokens}}",
  "page.context.unit.percent": "{value, number}%",
};
