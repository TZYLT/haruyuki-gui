/**
 * The shapes the recall settings surface draws.
 *
 * ## Why these are view shapes and not engine types
 *
 * The renderer may not value-import the engine client and may not know a wire
 * id. A host that can reach the engine decodes one answer and hands the panel a
 * value from this file; the panel then owns only what it can prove from that
 * answer. Keeping the decode on the host side also means this module compiles
 * and is tested without a socket, which is what lets it be written before the
 * capability registration and the shell wiring land.
 *
 * ## Why unknown is `null`, not zero
 *
 * The engine reports a space only after a build created one. A field the engine
 * did not report and a field the engine reported as `0` are different facts, and
 * a settings page that turns the first into the second tells a reader a
 * conversation count that never existed. Every optional number is therefore
 * `number | null`, and the panel draws its own "not reported" sentence for
 * `null` rather than a zero.
 *
 * ## Why a command's answer is not the outcome
 *
 * An enable or a cancel is a request. The measured behaviour is that a cancel
 * can be refused while a build keeps running, and that enable writes the switch
 * but does not stop a build. The authoritative state is therefore always the
 * next status read; {@link RecallAck} carries only what the request itself
 * reported, and the surface is written so no view derives a result from it.
 */

import type { Block } from "@haruyuki/protocol";

/** The agent and conversation an index status is read for. */
export interface RecallScope {
  /** The selected agent's engine id. Never empty in a rendered scope. */
  readonly agentId: string;
  /** The conversation the request runs in; the engine scopes status by it. */
  readonly conversationId: string;
}

/** The four build phases the engine reports. */
export type RecallBuildPhase = "running" | "completed" | "cancelled" | "failed";

/** One build as the engine reported it. */
export interface RecallBuildView {
  /** The phase at the moment of the read. */
  readonly phase: RecallBuildPhase;
  /** Chunks the engine reported processed when the snapshot was taken. */
  readonly processedChunks: number;
  /** Chunks the engine reported in scope when the snapshot was taken. */
  readonly totalChunks: number;
  /**
   * The engine's own `0..1` progress, or `null` when it did not report one.
   * Distinct from the two counts: a page that derived it from them would be
   * answering a question the engine already answered.
   */
  readonly progress: number | null;
  /** The engine's wall-clock estimate in ms, or `null` until it has a rate. */
  readonly etaMs: number | null;
  /** The engine's own failure sentence, for a failed phase. Passed through. */
  readonly failure: string | null;
}

/** The calibration pass the last build recorded. */
export interface RecallCalibrationView {
  /** Hardware/runtime fingerprint. */
  readonly fingerprint: string | null;
  /** ISO timestamp the calibration measured at. */
  readonly measuredAt: string | null;
  /** Query latency p50 in ms. */
  readonly queryLatencyP50Ms: number | null;
  /** Query latency p90 in ms. */
  readonly queryLatencyP90Ms: number | null;
  /** Batch throughput per second. */
  readonly batchThroughputPerS: number | null;
  /** The measured acceleration role. */
  readonly gpuRole: string | null;
  /** The measured thread count. */
  readonly threads: number | null;
  /** The measured storage precision. */
  readonly quantization: string | null;
  /** Why a probed GPU was not used, as the engine worded it. */
  readonly gpuReason: string | null;
}

/** The device settings the engine resolved. */
export interface RecallDeviceView {
  /** The configured acceleration role, or `null` when not reported. */
  readonly gpu: string | null;
  /** The configured thread count, or `null` when not reported. */
  readonly threads: number | null;
  /** The configured storage precision, or `null` when not reported. */
  readonly quantization: string | null;
}

/** The index space one agent has on disk, if any. */
export interface RecallSpaceView {
  /** The model the space was built with. */
  readonly model: string;
  /** The embedding width, or `null` when the engine did not report it. */
  readonly dimensions: number | null;
  /** Chunks in the space, or `null` when the engine did not report it. */
  readonly chunks: number | null;
  /** Conversations folded into the space, or `null`. */
  readonly conversations: number | null;
  /** Memory files folded into the space, or `null`. */
  readonly memoryFiles: number | null;
  /** Coverage as a fraction in `0..1`, or `null` when not reported. */
  readonly coverage: number | null;
  /** ISO timestamp of the build that produced the space, or `null`. */
  readonly builtAt: string | null;
}

/** One authoritative status read. */
export interface RecallStatusView {
  /** Whether the vector index is switched on. Independent of `ready`. */
  readonly enabled: boolean;
  /** Whether queries can use the index. Stays true while disabled if a space exists. */
  readonly ready: boolean;
  /** The configured backend id. */
  readonly backend: string;
  /** The configured model id. */
  readonly model: string;
  /** Whether query text can leave this machine (endpoint on a non-loopback URL). */
  readonly egress: boolean;
  /** The last recorded calibration pass, or `null` when none was reported. */
  readonly calibration: RecallCalibrationView | null;
  /** The configured device facts, or `null` when the host could not obtain them. */
  readonly device: RecallDeviceView | null;
  /** The space, or `null` when this agent has none. */
  readonly space: RecallSpaceView | null;
  /** The current or last build, or `null` when none ran for this agent. */
  readonly build: RecallBuildView | null;
  /** The engine's own status-level failure sentence, or `null`. */
  readonly failure: string | null;
}

/** One failed read or action, with the engine's sentence kept intact. */
export interface RecallFailure {
  /** A stable classification the host assigned; the panel branches on it. */
  readonly code: string;
  /** The engine's text, or the host's sentence when the engine named none. */
  readonly message: string;
}

/** The answer to a status read. */
export type RecallReadResult =
  | { readonly ok: true; readonly status: RecallStatusView }
  | { readonly ok: false; readonly error: RecallFailure };

/**
 * What one command request reported about itself.
 *
 * `started` is the engine's `started` for a build (and `build_started` for an
 * enable). `reason` is the engine's own refusal sentence, which the panel shows
 * rather than replacing with a generic failure. Nothing here is the resulting
 * state: the caller re-reads the status and draws that.
 */
export interface RecallAck {
  /** Whether the request itself was accepted. */
  readonly ok: boolean;
  /** Whether the engine reported that a build started. */
  readonly started?: boolean;
  /** The engine's own explanation when it accepted the request but did nothing. */
  readonly reason?: string | null;
  /** The classification and text of a refused request. */
  readonly error?: RecallFailure;
}

/**
 * The narrow actions a host injects.
 *
 * Deliberately four verbs and no status subscription: the engine only pushes a
 * progress summary when it emits a status frame, so a page that promised live
 * progress would be promising something the engine does not deliver. The host
 * may poll and call `read` again, or call it after a push; this module draws
 * whatever answer it is handed.
 *
 * ## Why every verb takes the connection generation last
 *
 * A read issued over one connection can answer after the host reconnected. That
 * answer describes an engine the page is no longer talking to, and the pair did
 * not change, so a scope check cannot tell it apart. The host's generation is
 * therefore part of every request: the adapter stamps it on the IPC call and
 * refuses one it did not issue, which is the same rule the session machine
 * follows.
 *
 * It is the final argument and it is required. Final keeps the existing
 * positional arguments stable, so a host callback that ignores it -- written
 * before the generation was carried -- stays assignable while that host is still
 * being wired. Required is what makes it part of the contract rather than a hint:
 * an optional field is one a new adapter can omit and never notice.
 */
export interface RecallActions {
  /** Read the authoritative status for `scope` at `generation`. Never rejects in a correct host. */
  readonly read: (scope: RecallScope, generation: number) => Promise<RecallReadResult>;
  /** Ask the engine to switch vector recall on or off. */
  readonly setEnabled: (
    scope: RecallScope,
    enabled: boolean,
    generation: number,
  ) => Promise<RecallAck>;
  /** Ask for a build. `full` starts from scratch instead of resuming a checkpoint. */
  readonly build: (
    scope: RecallScope,
    options: { readonly full: boolean },
    generation: number,
  ) => Promise<RecallAck>;
  /** Ask for a running build to stop at its next checkpoint. */
  readonly cancel: (scope: RecallScope, generation: number) => Promise<RecallAck>;
}

/* ------------------------------------------------------------------------- */
/* Hidden conversations                                                      */
/* ------------------------------------------------------------------------- */

/**
 * Where the engine says a hidden record came from.
 *
 * The words are the engine's own. `unknown` is also what a record written
 * before the field existed says about itself, so it is a value rather than a
 * missing field; a host that did not carry the field at all omits it instead.
 */
export type HiddenConversationOrigin =
  "reflection" | "dream" | "background" | "external" | "unknown";

/** Which origins a list filter can show. `other` is every word but the two runs. */
export type HiddenOriginFilter = "all" | "reflection" | "dream" | "other";

/** One hidden conversation in the settings list. */
export interface HiddenConversationSummary {
  /** The engine's conversation id. */
  readonly id: string;
  /**
   * The agent the record belongs to.
   *
   * Carried on every row so the panel can refuse an answer that mixes agents,
   * instead of trusting the query it sent. The engine filters by the query's
   * `agent_id`, not by the connection, so the check here is the product's own
   * boundary rather than a restatement of an engine guarantee.
   */
  readonly agentId: string;
  /** The record's title, or the engine's fallback title. */
  readonly title: string;
  /** ISO timestamp of the last update, or `null` when not reported. */
  readonly updatedAt: string | null;
  /** Messages in the record, or `null` when not reported. */
  readonly messageCount: number | null;
  /**
   * The producer the engine recorded.
   *
   * Absent means this host did not carry the field, not that the record has no
   * origin: an engine record written before the field existed says `unknown`.
   */
  readonly origin?: HiddenConversationOrigin;
  /** The run that produced this record, or `null`/absent when none was stated. */
  readonly runId?: string | null;
  /** The engine's own status word for that run, or `null`/absent when none. */
  readonly runStatus?: string | null;
  /** When that run started, in milliseconds since the epoch. */
  readonly startedAt?: number | null;
  /** When that run ended, in milliseconds since the epoch. */
  readonly endedAt?: number | null;
}

/** One hidden conversation's read-only transcript. */
export interface HiddenConversationRecord extends HiddenConversationSummary {
  /** Parsed message blocks, oldest first. */
  readonly blocks: readonly Block[];
}

/** The answer to listing an agent's hidden conversations. */
export type HiddenListResult =
  | {
      readonly ok: true;
      readonly conversations: readonly HiddenConversationSummary[];
      /**
       * The cursor for the next page, or `null` for the last one.
       *
       * Absent means the host does not report a cursor at all, which this panel
       * reads as "no further page": a list a host cannot page must not draw a
       * control that asks it to.
       */
      readonly nextCursor?: string | null;
    }
  | { readonly ok: false; readonly error: RecallFailure };

/** The answer to reading one hidden conversation. */
export type HiddenReadResult =
  | { readonly ok: true; readonly conversation: HiddenConversationRecord }
  | { readonly ok: false; readonly error: RecallFailure };

/**
 * A record an entry asked this panel to open.
 *
 * At least one identifier is expected. A host that resolved the run already
 * fills `conversationId`; a host that only knows the run fills `runId` and the
 * run's own instants, and the panel matches it against the list it read.
 */
export interface HiddenRecordsTarget {
  /** The record to open, when the entry already knows it. */
  readonly conversationId?: string | null;
  /** The run whose transcript the entry wants, when the id is not known. */
  readonly runId?: string | null;
  /** The producer the entry expects; the time fallback only matches it. */
  readonly origin?: HiddenConversationOrigin;
  /** When that run started, in milliseconds since the epoch. */
  readonly startedAt?: number | null;
  /** When that run ended, in milliseconds since the epoch. */
  readonly endedAt?: number | null;
}

/**
 * The two read-only actions a host injects for hidden records.
 *
 * There is no send, approval, hide or unhide verb, and this is deliberate: the
 * engine itself allows a hidden conversation to be renamed and unhidden, so the
 * only thing that keeps the settings surface read-only is that it has no way to
 * ask. A disabled control would still be a promise; an absent action is not.
 *
 * Both verbs take the connection generation second, for the reason stated beside
 * {@link RecallActions}: a record read over a connection that has since gone
 * still answers, and the agent id cannot tell the two apart.
 *
 * `after` is the listing cursor and comes last on purpose: every host written
 * before the listing was paged keeps its arguments and simply receives a third
 * one it does not read, where inserting the cursor before the generation would
 * hand the generation slot to a value no host meant as one.
 */
export interface HiddenRecordsActions {
  /** List hidden conversations for exactly `agentId`, at `generation`. */
  readonly list: (
    agentId: string,
    generation: number,
    after?: string | null,
  ) => Promise<HiddenListResult>;
  /** Read one conversation belonging to exactly `agentId`. */
  readonly read: (
    agentId: string,
    conversationId: string,
    generation: number,
  ) => Promise<HiddenReadResult>;
  /**
   * The record an entry asked for, when this mount is a landing.
   *
   * It travels with the injection because it is a property of this mount, not of
   * a page route the shared settings layout owns; the host that routed here sets
   * it and a host that did not omits it, in which case the panel behaves exactly
   * as it did before.
   */
  readonly target?: HiddenRecordsTarget;
}
