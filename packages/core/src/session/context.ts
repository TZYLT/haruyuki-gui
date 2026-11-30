/**
 * Context pressure: the numerator a provider reports, the ceiling it is divided
 * by, and the share of each component.
 *
 * Three rulings live here, and each one is a place where the obvious
 * implementation is wrong:
 *
 * 1. **The ceiling comes from four places, in order.** A conversation may carry
 *    its own limit, the agent's effective configuration may carry one, the
 *    agent's `llm_config` may state one, and the model catalog may know the
 *    model's window. The first one that exists wins. When none of them exists the
 *    limit is `null` -- "no ceiling" -- and never a number made up to fill the
 *    gap. A page renders that as the absolute figure with no ratio, which is the
 *    honest reading; a fabricated denominator would show a model with a very
 *    large window as nearly full.
 *
 * 2. **A window is trusted by the layer that states it, never by its value.**
 *    A model whose window really is 128k is an ordinary model, and a ceiling the
 *    engine states for it is a ceiling. No layer is skipped because of what its
 *    number might equal: a value of 128000 from `llm_config.context_window` is
 *    read exactly like any other number, because the engine itself reads that
 *    field as a ceiling and a user-set 128k limit is indistinguishable from the
 *    engine's own default at this distance. This module asks only whether a value
 *    is a window at all -- finite and positive. Refusing a number because of what
 *    it equals would report a stated 128k ceiling as "unknown", which is a wrong
 *    answer rather than a cautious one.
 *
 * 3. **The share denominator is not the sum of the parts.** The parts are a
 *    four-bytes-per-token estimate; the provider's `context_tokens` is the
 *    measured occupancy, and it is the only denominator a share may use. The
 *    estimate is only supposed to *approach* the measured figure; dividing the
 *    parts by their own sum would force them to total one hundred percent by
 *    construction and hide exactly the error the estimate admits. With no
 *    measured occupancy there is no share to draw, so there is no fallback to
 *    the sum.
 *
 * Nothing here performs I/O and nothing here reads a model catalog: the four
 * candidates are supplied by the caller, which is the only layer that can look
 * them up. That also keeps this module a pure function, so a store can call it
 * on every usage report without a cache.
 *
 * No input is trusted. Usage frames carry different subsets, a resumed report can
 * arrive with a string where a count belongs, and a caller may hand in `null`:
 * every such field is read as absent rather than coerced, and nothing throws.
 */

import type { ContextView } from "@haruyuki/protocol";

import { asRecord } from "../merge/envelope.js";

/** Where a ceiling came from, using the view's own closed set. */
export type ContextLimitSource = ContextView["source"];

/**
 * The four places a ceiling may come from, highest priority first.
 *
 * Each is `null`/absent when that layer has nothing to say. Which layers are
 * asked at all, and which field feeds each one, is the collecting caller's
 * decision.
 *
 * The order is the engine's own: a conversation's `context_window_limit`, then
 * the agent's `model_settings.context_window_limit`, then the agent's
 * `llm_config.context_window`, then the catalog entry's `updateArgs.context_window`.
 * The last two are the layers that answer "the user set nothing, but the model
 * is known": the agent's `llm_config` carries the window the engine resolved for
 * it, and the catalog carries the window the model itself declares.
 *
 * `agentConfig` and `llmConfig` are two fields of one agent, and they share one
 * label in the view ({@link ContextView} has a closed source set with no
 * `llm-config` member), so both resolve to `"agent-config"`. They stay separate
 * candidates rather than one merged value because their priority is a fact about
 * the engine's fields: `model_settings.context_window_limit` outranks
 * `llm_config.context_window` even when both are present.
 */
export type ContextLimitCandidates = {
  /** The conversation's own override, when that conversation was given one. */
  readonly conversationOverride?: number | null;
  /** The agent's effective configuration value (`model_settings.context_window_limit`). */
  readonly agentConfig?: number | null;
  /** The agent's `llm_config.context_window`, one step below its model settings. */
  readonly llmConfig?: number | null;
  /** The model catalog's window for the model the agent uses. */
  readonly modelCatalog?: number | null;
};

/** The ceiling and where it came from; both are derived together on purpose. */
export type ResolvedContextLimit = {
  /** The ceiling to divide by, or `null` when no layer offered one. */
  readonly limit: number | null;
  /** Which layer answered; `"none"` when none did. */
  readonly source: ContextLimitSource;
};

/** The components of one request, as estimated tokens. `system` includes memory. */
export type ContextParts = {
  readonly system: number;
  readonly tools: number;
  readonly messages: number;
};

/**
 * One layer's name, its field, and the source label it resolves to.
 *
 * `agentConfig` and `llmConfig` carry the same label because the view's source
 * set has no member for "the agent's llm_config": they are two fields of one
 * agent, and the label names the agent, not the field. Their order inside the
 * shared label is still the engine's, which is why they are two entries.
 */
const LAYERS = [
  { key: "conversationOverride", source: "conversation-override" },
  { key: "agentConfig", source: "agent-config" },
  { key: "llmConfig", source: "agent-config" },
  { key: "modelCatalog", source: "model-catalog" },
] as const;

/**
 * Whether a value is a window at all.
 *
 * A finite positive number is one. Nothing else is, and nothing here reads which
 * layer the number came from: a value's provenance decides whether it is a
 * ceiling, and that decision belongs to whoever collected the candidate.
 *
 * @param value the raw candidate
 * @returns the ceiling, or `null` when the value is not a window
 */
export function usableContextWindow(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  return value;
}

/**
 * The four-layer fallback.
 *
 * Each layer is tried in order and the first one that states a window wins. A
 * layer holding no window -- absent, `null`, a string, a zero -- is passed over,
 * so the search continues downwards; if every layer is empty the answer is `null`
 * with source `"none"`, and never a number made up to fill the gap.
 *
 * @param candidates the ceilings the caller could find, highest priority first
 * @returns the ceiling and the layer that supplied it
 */
export function resolveContextLimit(
  candidates: ContextLimitCandidates | null | undefined = {},
): ResolvedContextLimit {
  // A caller with a malformed envelope can hand in anything; a primitive simply
  // has no layers, which resolves to "no ceiling" like an empty object does.
  const supplied = asRecord(candidates);

  for (const layer of LAYERS) {
    const window = usableContextWindow(supplied?.[layer.key]);
    if (window !== null) {
      return { limit: window, source: layer.source };
    }
  }

  return { limit: null, source: "none" };
}

/** A finite non-negative count, or `null`; strings and `null` are not counts. */
function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The record a usage report lives on.
 *
 * A caller may hand over the snapshot the merger built (already renamed) or the
 * engine's raw delta, which nests the same fields under `delta`. Reading both
 * costs one lookup and means the two callers cannot disagree about where the
 * numbers are.
 */
function usageRecord(usage: unknown): Record<string, unknown> | null {
  const supplied = asRecord(usage);
  return asRecord(supplied?.["delta"]) ?? supplied;
}

/** The provider's measured occupancy, or `null` when it was not reported. */
export function readContextTokens(usage: unknown): number | null {
  const record = usageRecord(usage);
  return readCount(record?.["contextTokens"]) ?? readCount(record?.["context_tokens"]);
}

/**
 * The three estimated components, or `null` when the report did not carry all
 * three.
 *
 * The engine writes the three `context*_tokens` fields as one group: a report
 * carries either all of them or none of them, and the compaction path is the one
 * that sends a total with no breakdown at all. A report carrying only some of
 * the three is therefore not a request whose other components measured zero --
 * it is a breakdown this reader cannot decompose, and the honest answer is
 * `null`. Filling the gap with `0` would turn "not reported" into "measured as
 * zero", which is the distinction the caller exists to keep. Negative or
 * non-finite fields are treated as not reported, so they make the group
 * incomplete the same way an absent field does.
 */
export function readContextParts(usage: unknown): ContextParts | null {
  const record = usageRecord(usage);
  if (!record) return null;

  const system =
    readCount(record["contextSystemTokens"]) ?? readCount(record["context_system_tokens"]);
  const messages =
    readCount(record["contextMessagesTokens"]) ?? readCount(record["context_messages_tokens"]);
  const tools =
    readCount(record["contextToolsTokens"]) ?? readCount(record["context_tools_tokens"]);

  // All three or nothing: see the note above. A partial group becomes `null`
  // rather than a group with zeroes nobody measured.
  if (system === null || messages === null || tools === null) {
    return null;
  }

  return Object.freeze({ system, tools, messages });
}

/**
 * Build one conversation's context view.
 *
 * The numerator is the provider's figure; with no report it stays `null`, never
 * zero. The denominator is the four-layer fallback. The ratio exists only when
 * both do -- with no ceiling there is nothing to be a percentage *of*, so it is
 * `null` rather than zero. It is a percentage (0-100), not a fraction, and it is
 * not clamped: an occupancy above the ceiling is a real state worth seeing.
 *
 * The view is frozen: it is published through the snapshot and several readers
 * share it, so a second copy with a different rule cannot appear.
 *
 * @param usage one usage report, as a snapshot or as the engine's raw delta
 * @param candidates the ceilings the caller could find
 * @returns the derived view
 */
export function deriveContextView(
  usage: unknown,
  candidates: ContextLimitCandidates | null | undefined = {},
): ContextView {
  const tokens = readContextTokens(usage);
  const parts = readContextParts(usage);
  const { limit, source } = resolveContextLimit(candidates);
  const percentage = tokens !== null && limit !== null ? (tokens / limit) * 100 : null;

  return Object.freeze({
    tokens,
    limit,
    source,
    // Zero to one hundred, and deliberately not clamped: the engine caps its own
    // figure at 100 for the percentage badge it draws, but this is data, and an
    // occupancy above the ceiling is a real state worth showing.
    //
    // `(tokens / limit) * 100` and nothing else. The rendering end recomputes the
    // share from the two figures it prints instead of reading this field, so this
    // is the reference value for consumers that do not render the number. The two
    // implementations must agree: the drift guard in context.test.ts recomputes
    // the same expression, so changing either formula alone turns that case red.
    percentage,
    parts,
    // True when this view carries the three estimates -- they are always
    // estimates (a four-bytes-per-token heuristic), so carrying them is what
    // makes the view estimated, even when the occupancy itself was measured.
    estimated: parts !== null,
  });
}
