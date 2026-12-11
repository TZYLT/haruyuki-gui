/**
 * What the desktop search route's action port speaks, and how an answer becomes
 * the reading the page draws.
 *
 * ## Why this vocabulary has a module of its own
 *
 * The renderer route owns attribution: it decodes a payload, re-resolves the
 * pane claim and refuses what a moved pane asked for. What it deliberately does
 * not own is the shape of the action's answer or the reading projected from it.
 * Those are the same facts the wiring passes into the route, so keeping them
 * here leaves the route file to its dispatch and fences, and lets the reading be
 * tested without an IPC handler, a claim registry or a route around it.
 *
 * ## What the projection keeps
 *
 * The hits are forwarded untouched: decoding a whole message and applying the
 * visibility fact is the shared action's job. `empty` is a successful answer
 * with nothing in it, not a failure. A coverage record travels beside the rows
 * when the applied scope covered a chosen set, so a partial answer is never
 * drawn as a complete one.
 *
 * ## Why the shape is restated instead of imported
 *
 * These types mirror the shared search action's product shapes, restated because
 * this shell build does not reach that module through the package entry. The
 * wiring passes the action's `search` straight in, so a drift between the two
 * shapes is a type error at the composition site instead of a runtime surprise.
 */

/* ------------------------------------------------------------------------- */
/* The action's request                                                      */
/* ------------------------------------------------------------------------- */

/**
 * The three search modes the capability accepts.
 *
 * The action re-validates them; the list exists here because the route decodes a
 * typed request, and an unknown mode must be a bad payload rather than a value
 * the action has to guess about.
 */
export const SEARCH_MODES = ["fts", "vector", "hybrid"] as const;

/** One wire-legal search mode. */
export type MessageSearchMode = (typeof SEARCH_MODES)[number];

/**
 * One search in the action's own vocabulary.
 *
 * The runtime is built from the verified claim, never from the page. A granted
 * widening omits the agent so the request cannot carry a scope that narrows it
 * again.
 */
export interface MessageSearchActionRequest {
  /** Free text to search for; the action decides what a usable query is. */
  readonly query: string;
  /** Omitted lets the action apply its own default. */
  readonly searchMode?: MessageSearchMode;
  /** Omitted lets the action apply its own page size and bounds. */
  readonly limit?: number;
  /** Lower bound; the action validates it. */
  readonly startDate?: string;
  /** Upper bound; the action validates it. */
  readonly endDate?: string;
  /** The trusted runtime the search runs in. */
  readonly runtime?: {
    readonly agentId?: string;
    readonly conversationId?: string;
  };
  /** The one explicit widening; only `true` reaches the action. */
  readonly allAgents?: boolean;
}

/* ------------------------------------------------------------------------- */
/* The reading                                                               */
/* ------------------------------------------------------------------------- */

/** One agent a multi-agent search could not read, and the host's sentence why. */
export interface MessageSearchCoverageFailureView {
  readonly agentId: string;
  readonly message: string;
}

/** Which agents a multi-agent search actually covered. */
export interface MessageSearchCoverageView {
  readonly requested: readonly string[];
  readonly answered: readonly string[];
  readonly failed: readonly MessageSearchCoverageFailureView[];
}

/**
 * One successful reading, in the shape the shared action produces.
 *
 * The hits are what the action decoded, and this module does not decode them
 * again: the reply that puts the reading on the wire projects each hit's visible
 * text into a snippet (`withWireSnippets`), because the renderer may not read a
 * whole message. The type stays `unknown[]` on purpose -- the projection belongs
 * to the reply, and a second decode here would be a second opinion about the
 * same message.
 */
export interface MessageSearchReadingView {
  readonly hits: readonly unknown[];
  readonly empty: boolean;
  /** Results the action's visibility re-check removed. */
  readonly hidden: number;
  /** Results dropped because they named no agent or no conversation. */
  readonly unattributed: number;
  /**
   * Which agents answered, when the applied scope covered a chosen set.
   *
   * Absent for a single-agent search: there is nothing to compare, and a
   * coverage line naming one agent would repeat the scope sentence.
   */
  readonly coverage?: MessageSearchCoverageView;
}

/** What one action call settled to: the reading, or a classified failure. */
export type MessageSearchActionOutcome =
  | { readonly ok: true; readonly reading: MessageSearchReadingView }
  | {
      readonly ok: false;
      readonly failure: { readonly code: string; readonly message: string };
    };

/** The action port the route drives. */
export type MessageSearchAction = (
  request: MessageSearchActionRequest,
) => Promise<MessageSearchActionOutcome>;

/* ------------------------------------------------------------------------- */
/* Reading an answer                                                         */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns every string in the array, or `null` */
function readStringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;

  const items: string[] = [];

  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") return null;

    items.push(item);
  }

  return items;
}

/**
 * Read one coverage record.
 *
 * A record that names no requested agent, no answered agent or a failure without
 * an agent and a sentence is not read as an empty coverage: an unreadable
 * coverage is an unreadable answer, and the route refuses it whole.
 *
 * @param value any value @returns the coverage, or `null` when unreadable
 */
function readCoverage(value: unknown): MessageSearchCoverageView | null {
  if (!isRecord(value)) return null;

  const requested = readStringArray(value["requested"]);
  const answered = readStringArray(value["answered"]);
  const rawFailed = value["failed"];

  if (requested === null || answered === null || !Array.isArray(rawFailed)) return null;

  const failed: MessageSearchCoverageFailureView[] = [];

  for (const entry of rawFailed) {
    if (!isRecord(entry)) return null;

    const agentId = entry["agentId"];
    const message = entry["message"];

    if (typeof agentId !== "string" || typeof message !== "string") return null;

    failed.push({ agentId, message });
  }

  return { requested, answered, failed };
}

/**
 * Read one action answer as the reading the page draws.
 *
 * Total: any value is either a reading or `null`, and a coverage member that is
 * present but malformed refuses the answer instead of being dropped, because a
 * reading without its coverage would read as a complete single-agent answer.
 *
 * @param value what the action answered
 * @returns the reading, or `null` when it is not one
 */
export function readReading(value: unknown): MessageSearchReadingView | null {
  if (!isRecord(value)) return null;

  const hits = value["hits"];
  const empty = value["empty"];
  const hidden = value["hidden"];
  const unattributed = value["unattributed"];

  if (
    !Array.isArray(hits) ||
    typeof empty !== "boolean" ||
    typeof hidden !== "number" ||
    typeof unattributed !== "number"
  ) {
    return null;
  }

  const coverage = value["coverage"];

  if (coverage === undefined) return { hits, empty, hidden, unattributed };

  const read = readCoverage(coverage);

  return read === null ? null : { hits, empty, hidden, unattributed, coverage: read };
}
