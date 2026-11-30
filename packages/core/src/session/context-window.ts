/**
 * Where a context window is stated on the wire, and how to read it without
 * inventing one.
 *
 * The denominator a page divides by is not produced here - the four-layer
 * fallback and the question of what counts as a window live in `./context.ts`.
 * What lives here is the other half: which fields actually carry a window, and
 * what an absent field means. Without this half the resolver is correct and never
 * runs, which is a worse defect than a wrong number because nothing is wrong on
 * screen; there is simply no ratio.
 *
 * Three readings, each learned from the engine's own answers:
 *
 * 1. **A stated key is a statement; an absent key is silence.** A conversation
 *    record carries `context_window_limit` only when that conversation was
 *    created with one - when it was not, the key is missing rather than `null`.
 *    The two are kept apart here ({@link ContextWindowReading}) because they
 *    mean different things to a store: a stated value is that conversation's
 *    newest answer and replaces what an earlier answer said, while an absent key
 *    leaves the lower-priority layers standing.
 *
 * 2. **`llm_config.context_window` is the agent's second field, and it is read.**
 *    It sits one step below `model_settings.context_window_limit` and one step
 *    above the catalog, which is the engine's own order: the model settings are
 *    the agent's effective configuration, and `llm_config` is the model
 *    configuration the engine resolved for it. A value there is a ceiling like
 *    any other, 128000 included - an earlier version of this module skipped the
 *    field on the theory that its 128000 is always a fallback, but the engine
 *    reads it as a ceiling and a user who set 128k states exactly the same
 *    number, so skipping it reported a known window as unknown. The two fields
 *    share one source label ({@link StatedContextLimitSource} has no member for
 *    `llm_config`), so the agent layer is one answer: model settings first, then
 *    `llm_config`.
 *
 * 3. **A number is a number.** A string, a negative, a zero or a non-finite
 *    value is stated but unusable: the reading says the key was there and that
 *    it names no ceiling, rather than coercing it into a plausible number. A
 *    caller filing such a value clears its layer instead of keeping a bad one.
 *
 * The catalogue layer is not read here: a model's declared window lives on a
 * `model.list` entry, and reading it is `../engine/client/model-catalog-window.ts`,
 * which owns the entry's shape and files the answer into the same layer.
 *
 * Nothing here is a resolver and nothing here touches a store: the readings and
 * the write list are values a caller files through
 * `SessionStore.setContextLimit`, which is the one place a denominator is
 * written.
 */

import type { ContextView } from "@haruyuki/protocol";

import { asRecord } from "../merge/envelope.js";

/**
 * The wire field both a conversation record and an agent's model settings spell
 * their window with.
 *
 * One name for both, deliberately: two constants would be two chances for the
 * snake_case to drift, and a drifted name is indistinguishable from an absent
 * key - the exact failure this module exists to end.
 */
const WINDOW_FIELD = "context_window_limit";

/**
 * The field the agent's `llm_config` spells its window with.
 *
 * A different name from {@link WINDOW_FIELD} on purpose: these are two different
 * fields of the engine, not two spellings of one, and one name for both would let
 * a reader silently answer with the wrong one.
 */
const LLM_CONFIG_WINDOW_FIELD = "context_window";

/** A layer a reply or a record can state, in the resolver's own vocabulary. */
export type StatedContextLimitSource = Exclude<ContextView["source"], "none">;

/**
 * What one place said about a window.
 *
 * `stated: false` is "this place does not mention a window at all". `stated: true`
 * with `window: null` is "it mentioned one and the value names no ceiling". Both
 * are refused as ceilings by the resolver; only the first leaves another layer in
 * charge, which is why they cannot collapse into one `null`.
 */
export type ContextWindowReading =
  { readonly stated: false } | { readonly stated: true; readonly window: number | null };

/** One layer's answer, ready to be filed. */
export type ContextLimitWrite = {
  /** The ceiling this layer states; `null` clears the layer. */
  readonly limit: number | null;
  /** Which layer said it. */
  readonly source: StatedContextLimitSource;
};

/** The write a store method performs: one conversation, one layer, one value. */
export type ContextLimitWriter = (
  conversationId: string,
  limit: number | null,
  source: StatedContextLimitSource,
) => void;

/** No window is known, so there is nothing to file. */
const NOT_STATED: ContextWindowReading = Object.freeze({ stated: false });

/**
 * Read the window at one path, distinguishing absent from unusable.
 *
 * Every step before the last must be an object; a primitive in the path is
 * "nothing is stated there", which is the same answer as a missing parent.
 *
 * @param payload the value to read, untrusted
 * @param path the field names from the root to the window, at least one
 * @returns whether the window was stated, and its usable value when it was
 */
function windowAt(payload: unknown, path: readonly string[]): ContextWindowReading {
  let current = asRecord(payload);

  for (const key of path.slice(0, -1)) {
    current = current === null ? null : asRecord(current[key]);
  }

  const field = path[path.length - 1];

  if (current === null || field === undefined) {
    return NOT_STATED;
  }

  // `hasOwnProperty` rather than a value comparison: a key stated as `null` is a
  // statement about that layer, while an absent key is silence, and `null` read
  // as a value would turn the first into the second.
  if (!Object.prototype.hasOwnProperty.call(current, field)) {
    return NOT_STATED;
  }

  const value = current[field];
  const usable = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

  return { stated: true, window: usable };
}

/**
 * The window a conversation row states.
 *
 * The listing, the create receipt and the on-disk record all use this field, and
 * all of them omit it when the conversation was given no window of its own.
 *
 * @param row one conversation row, untrusted
 * @returns the reading, never a thrown error
 */
export function conversationWindow(row: unknown): ContextWindowReading {
  return windowAt(row, [WINDOW_FIELD]);
}

/**
 * The window a `runtime_start` answer states for the agent it started.
 *
 * Two fields of that agent answer the agent layer, and the engine's own order
 * decides between them: `model_settings.context_window_limit` first, then
 * `llm_config.context_window`. Both are read here because the view has one label
 * for the agent layer, so a caller cannot file them as two layers - the merged
 * answer is the agent layer, and merging it here is what keeps the engine's order
 * inside that one label.
 *
 * A caller may hand in the whole answer or the `agent` object it carries - both
 * are the same reading, and telling them apart would be one more shape to keep in
 * step.
 *
 * @param payload the answer's payload, or the agent object inside it
 * @returns the reading, never a thrown error
 */
export function agentWindow(payload: unknown): ContextWindowReading {
  const readings = [
    windowAt(payload, ["agent", "model_settings", WINDOW_FIELD]),
    windowAt(payload, ["model_settings", WINDOW_FIELD]),
    windowAt(payload, ["agent", "llm_config", LLM_CONFIG_WINDOW_FIELD]),
    windowAt(payload, ["llm_config", LLM_CONFIG_WINDOW_FIELD]),
  ];

  // The first field that was stated at all answers the layer, even when it names
  // no usable ceiling: the engine said something about that field, and a lower
  // field does not outrank it just because its number looks better.
  return readings.find((reading) => reading.stated) ?? NOT_STATED;
}

/**
 * The window a `runtime_start` answer states for its conversation.
 *
 * A start answer echoes the conversation it bound; when that conversation was
 * created with its own window, the echo carries it, and it outranks the agent's
 * configuration the same way the listing row does.
 *
 * @param payload the answer's payload, untrusted
 * @returns the reading, never a thrown error
 */
export function conversationWindowOfStart(payload: unknown): ContextWindowReading {
  return windowAt(payload, ["conversation", WINDOW_FIELD]);
}

/**
 * The writes one `runtime_start` payload calls for, highest-priority layer first.
 *
 * The order is the resolver's order, so a caller can file them in sequence and a
 * later layer never overwrites a higher-priority one that already answered. A
 * layer that stated no window contributes nothing at all: an absent key is not
 * an instruction to clear what an earlier answer put there.
 *
 * @param payload the answer's payload, untrusted
 * @returns the writes, frozen; empty when the answer names no window
 */
export function contextLimitWrites(payload: unknown): readonly ContextLimitWrite[] {
  const writes: ContextLimitWrite[] = [];
  const conversation = conversationWindowOfStart(payload);

  if (conversation.stated) {
    writes.push({ limit: conversation.window, source: "conversation-override" });
  }

  const agent = agentWindow(payload);

  if (agent.stated) {
    writes.push({ limit: agent.window, source: "agent-config" });
  }

  return Object.freeze(writes);
}

/**
 * File every window a page of conversation rows states.
 *
 * This is the production path a listing takes: the rows arrive from the engine,
 * the ones that state a window are filed through the store's own writing entry,
 * and the rest are left alone. A row that cannot be read - no id, not an object -
 * is skipped rather than refused, because one unreadable row is not a reason to
 * drop the denominators of its neighbours.
 *
 * @param rows one page of conversation rows, untrusted
 * @param write the store's writing entry, already bound to the store
 * @returns how many rows stated a window
 */
export function fileConversationWindows(
  rows: readonly unknown[],
  write: ContextLimitWriter,
): number {
  let filed = 0;

  for (const row of rows) {
    const record = asRecord(row);
    const id = record?.["id"];

    if (typeof id !== "string" || id === "") {
      continue;
    }

    const reading = conversationWindow(record);

    if (!reading.stated) {
      continue;
    }

    write(id, reading.window, "conversation-override");
    filed += 1;
  }

  return filed;
}
