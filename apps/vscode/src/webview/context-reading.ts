/**
 * The context figures a pushed `view.context` answer carries, narrowed for the
 * page.
 *
 * Why the shell reads the wire instead of handing it over
 *   The value crossed a process boundary as JSON, and a core that answers a
 *   different shape is a version skew. Handing it straight to the page would let
 *   the page throw inside a bridge listener, or draw a set of zeroes that nobody
 *   measured. Everything here is a narrowing: a value this reader cannot read
 *   becomes the page's "unavailable" arm, never a figure.
 *
 * Why the figures are kept raw and the percentage is never derived here
 *   The page divides `tokens` by `limit` itself, so the ratio it draws can be
 *   checked against the two figures printed beside it. A shell that computed a
 *   share would be a second place the ratio is decided, and the number on screen
 *   would stop being derivable from the page. The wire's own `percentage` field is
 *   carried through unchanged and is not what the page draws -- a forged value
 *   there changes nothing on screen, which the page's own cases and this shell's
 *   case both pin.
 *
 * Why the reader lives in the shell and not in the page
 *   The page has no idea whether its input came off a wire, a fixture or a
 *   desktop bridge. Narrowing is the transport's business, so both shells narrow
 *   at their own boundary and the shared page stays one body.
 *
 * The state vocabulary is the page's own, so this module answers in it:
 * `unavailable` when the answer cannot be read, `empty` when the engine answered
 * "nothing reported", and `error` only when the core named a failure code. A
 * failed run is never read as `empty`: "we could not ask" and "the answer is
 * nothing" are different facts.
 */

import { SESSION_UNAVAILABLE } from "@haruyuki/protocol";

import type { ContextPageView, ContextReading } from "@haruyuki/ui";

/** The selector this shell reads the context pressure from. */
export const CONTEXT_VIEW_SELECTOR = "view.context";

/**
 * The engine's implicit conversation id, which every agent shares.
 *
 * Every agent calls its primary conversation `default`, so an answer about this
 * id names no owner on its own. Every other id is allocated once for the home and
 * is therefore unique across agents, which is why only this one needs its owner
 * beside it before a reading may be drawn.
 */
export const IMPLICIT_CONVERSATION_ID = "default";

/** The reading before any answer: this panel is not reporting on a conversation. */
export const CONTEXT_UNAVAILABLE: ContextReading = Object.freeze({ status: "unavailable" });

/** The page's skeleton, used while a subscription is in flight. */
export const CONTEXT_LOADING: ContextReading = Object.freeze({ status: "loading" });

/** The engine answered that this conversation has reported nothing yet. */
export const CONTEXT_EMPTY: ContextReading = Object.freeze({ status: "empty" });

/** The four layers a ceiling can come from, as the protocol spells them. */
const SOURCES: ReadonlySet<string> = new Set([
  "conversation-override",
  "agent-config",
  "model-catalog",
  "none",
]);

/** The three components the page reads, in its own order. */
const PART_NAMES = ["system", "tools", "messages"] as const;

/** One `session.view` body, as far as this module reads it. */
interface ContextAnswerBody {
  /** The params the answer was asked with; a scoped selector restates its scope. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** A failure code, carried by a run that produced no value. */
  readonly code?: unknown;
  /** The selector's value; absent on a failed run. */
  readonly value?: unknown;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether an answer is about the conversation, and the agent, this panel shows.
 *
 * The selector is scoped by conversation, so an answer restates the params it was
 * asked with. A frame naming a different conversation is an answer that overtook
 * a switch: applying it would put a stranger's figures on this page, and a wrong
 * number looks exactly like a right one.
 *
 * Every agent calls its primary conversation `default`, so the conversation id
 * alone cannot say whose reading arrived. A caller that names an agent therefore
 * requires the answer to restate it; an answer with no readable owner is not
 * applied, because accepting it would attribute a figure the pair never proved.
 * A caller that names no agent keeps the older id-only rule, so a request written
 * before the pair existed behaves exactly as it did.
 *
 * @param params the answer's params, as the frame carried them
 * @param conversationId the conversation this panel is showing, or `null`
 * @param agentId the agent this panel is showing, when it names one
 * @returns whether the answer may be applied
 */
export function isContextAnswerOf(
  params: Readonly<Record<string, unknown>> | undefined,
  conversationId: string | null,
  agentId: string | null = null,
): boolean {
  if (params === undefined) return agentId === null;

  const named = params["conversationId"];

  if (typeof named === "string" && named !== "" && named !== conversationId) return false;

  if (agentId === null) return true;

  const namedAgent = params["agentId"];

  return typeof namedAgent === "string" && namedAgent !== "" && namedAgent === agentId;
}

/**
 * Read the three-way estimate the page accepts.
 *
 * An unusable component is left out rather than read as zero: the page's honesty
 * rule is that a report carrying two of the three names the third instead of
 * zeroing it.
 *
 * @param value the frame's `parts`
 * @returns the partial estimate, `null` for none; `undefined` when unreadable
 */
function readParts(value: unknown): ContextPageView["parts"] | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;

  const parts: Partial<Record<(typeof PART_NAMES)[number], number>> = {};

  for (const name of PART_NAMES) {
    const count = value[name];

    if (typeof count === "number" && Number.isFinite(count) && count >= 0) parts[name] = count;
  }

  return Object.keys(parts).length === 0 ? null : parts;
}

/** @param value a token count @returns it when usable, `null` when absent or unusable */
function countOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** @param value a ceiling @returns it when usable, `null` when absent or unusable */
function limitOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Read one `view.context` value into the view the page draws.
 *
 * The key names are the protocol's `ContextView`; the page's own contract relaxes
 * only `parts`. A value that is not that shape is `null`, never a set of zeroes.
 *
 * @param value the frame's `value`
 * @returns the view, or `null` when the value is not one
 */
export function readContextView(value: unknown): ContextPageView | null {
  if (!isRecord(value)) return null;

  const source = value["source"];

  if (typeof source !== "string" || !SOURCES.has(source)) return null;

  const estimated = value["estimated"];
  const tokens = value["tokens"];
  const limit = value["limit"];
  const percentage = value["percentage"];

  if (typeof estimated !== "boolean") return null;
  if (tokens !== null && typeof tokens !== "number") return null;
  if (limit !== null && typeof limit !== "number") return null;
  if (percentage !== null && typeof percentage !== "number") return null;

  const parts = readParts(value["parts"]);

  if (parts === undefined) return null;

  return {
    // A ceiling of zero is not a ceiling to divide by, so it reads as absent; the
    // page then says the limit is unknown rather than drawing a ratio.
    limit: limitOrNull(limit),
    source: source as ContextPageView["source"],
    // A negative or non-finite count names no measurement; the page prints "not
    // reported" for it rather than a figure nobody measured.
    tokens: countOrNull(tokens),
    // Carried, never drawn: the page divides the two figures above.
    percentage: typeof percentage === "number" && Number.isFinite(percentage) ? percentage : null,
    parts,
    estimated,
  };
}

/**
 * Read one answer into the reading the page draws.
 *
 * @param answer the frame body, already known to be this panel's selector
 * @returns the page's own state for this answer
 */
export function readContextReading(answer: ContextAnswerBody): ContextReading {
  const code = answer.code;

  // A failed run carries a code and no value. Reading its value as the empty
  // state would turn a version skew or an offline core into "this conversation
  // reported nothing", which is a different fact.
  if (typeof code === "string") {
    return code === SESSION_UNAVAILABLE ? CONTEXT_UNAVAILABLE : { status: "error", detail: code };
  }

  if (!("value" in answer)) {
    return CONTEXT_UNAVAILABLE;
  }

  if (answer.value === null) {
    // The conversation is known and has published no pressure yet: the page's own
    // explanation of what produces figures, not an error.
    return CONTEXT_EMPTY;
  }

  const view = readContextView(answer.value);

  return view === null ? CONTEXT_UNAVAILABLE : { status: "ready", view };
}
