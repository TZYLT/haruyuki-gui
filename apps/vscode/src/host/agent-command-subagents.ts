/**
 * The bounded projection of the session's subagent runs the agent command reads.
 *
 * Why this is a projection
 *   `entity.subagents` is an on-demand selector, not a pushed one, and the agent
 *   dispatcher asks synchronously. This module asks the child once per
 *   conversation, caches the runs the answer named, and re-reads when a
 *   `view.subagentTree` frame says the conversation's tree moved. An unanswered
 *   or unreadable read stays `null`, which the dispatcher reports as unavailable
 *   rather than as an empty delegation.
 *
 * Why the connection and the request id are both fences
 *   The cache belongs to one home and one connection generation: a run table
 *   read under a replaced child says nothing about the new one. The request id
 *   makes "the newest read for this conversation" the only one that may settle
 *   it, so an answer that arrives after a newer ask is dropped instead of
 *   painting an older list under the same conversation.
 *
 * Why the map is bounded
 *   A command may name a conversation per keypress. Keeping every conversation
 *   forever would turn a command surface into an unbounded cache; the oldest
 *   entry is evicted and its pending timer cleared.
 */

import type { SubagentEntity } from "@haruyuki/protocol";

import { sessionRequestFrame } from "../shared/session-request.js";
import {
  DEFAULT_TIMERS,
  countOf,
  liveConnectionOf,
  messageOf,
  recordOf,
  textOf,
  type AgentCommandConnection,
  type AgentCommandConnectionSource,
  type AgentCommandFrame,
  type AgentCommandLog,
  type AgentCommandTimers,
} from "./agent-command-wire.js";

/** The pushed tree whose change means the cached runs are worth re-reading. */
const SUBAGENT_TREE_SELECTOR = "view.subagentTree";

/** The on-demand selector that returns one conversation's runs. */
const SUBAGENT_SELECTOR = "entity.subagents";

/** How long one read may stay unanswered before the cache stays unknown. */
const DEFAULT_SUBAGENT_TIMEOUT_MS = 10_000;

/** The most conversations this projection keeps; older entries are evicted. */
const MAX_TRACKED_CONVERSATIONS = 16;

/** What this projection needs from the host. */
export interface AgentCommandSubagentDeps {
  /** The runtime's live connection. */
  readonly source: AgentCommandConnectionSource;
  /** Carry one session request to the child serving a home. */
  readonly sessionRequest: (home: string, payload: string) => boolean;
  /** Diagnostic sink; codes and ids only. */
  readonly log?: AgentCommandLog;
  /** Timer seam; defaults to the environment's own. */
  readonly timers?: AgentCommandTimers;
  /** Budget for one read; defaults to {@link DEFAULT_SUBAGENT_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

/** The table the dispatcher injects, plus the frame reader that maintains it. */
export interface AgentCommandSubagentProjection {
  /** The runtime's published runs for one conversation, or `null` when unpublished. */
  readonly read: (conversationId: string) => readonly SubagentEntity[] | null;
  /** Take one frame; the projection only settles its own reads. */
  ingest(frame: AgentCommandFrame, connection: AgentCommandConnection): void;
  /** Clear the cache, the pending reads and their timers. */
  dispose(): void;
}

/** One conversation's cached runs and its read state. */
interface SubagentEntry {
  readonly home: string;
  readonly generation: number;
  reqId: string | null;
  rows: readonly SubagentEntity[] | null;
  seen: boolean;
  epoch: number;
  revision: number;
  timer: unknown;
}

/**
 * Read one `entity.subagents` value into the runs a surface may draw, or `null`.
 *
 * `null` is "not understood", never "nothing was delegated": the dispatcher
 * reports the first as unavailable and must not state the second.
 *
 * @param value the answer's value
 * @returns the runs, when the value is a list of them
 */
function subagentRowsOf(value: unknown): readonly SubagentEntity[] | null {
  if (!Array.isArray(value)) return null;

  const runs: SubagentEntity[] = [];

  for (const entry of value) {
    const row = recordOf(entry);

    if (row === null) return null;
    if (textOf(row["subagentId"]) === null) return null;

    const status = row["status"];

    if (
      status !== "pending" &&
      status !== "running" &&
      status !== "completed" &&
      status !== "error"
    ) {
      return null;
    }

    runs.push(row as unknown as SubagentEntity);
  }

  return runs;
}

/**
 * Build the projection over the runtime's session frames.
 *
 * @param deps the live connection, the session request path and the timer seam
 * @returns the table and its frame reader
 */
export function createAgentCommandSubagentProjection(
  deps: AgentCommandSubagentDeps,
): AgentCommandSubagentProjection {
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const budget = deps.timeoutMs ?? DEFAULT_SUBAGENT_TIMEOUT_MS;
  const entries = new Map<string, SubagentEntry>();
  /** Which conversation one request id belongs to; the answer names only the id. */
  const requests = new Map<string, string>();
  let sequence = 0;

  /** @param code the diagnostic code @param detail optional structured fields */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink must never fail a read.
    }
  }

  /** Keep the map bounded, oldest insertion first. */
  function trim(): void {
    while (entries.size > MAX_TRACKED_CONVERSATIONS) {
      const oldest = entries.keys().next();

      if (oldest.done === true) return;

      const entry = entries.get(oldest.value);

      if (entry !== undefined && entry.timer !== null) timers.clearTimeout(entry.timer);

      entries.delete(oldest.value);
    }
  }

  /**
   * Ask the child once for one conversation's runs.
   *
   * @param conversationId the conversation to read
   * @param entry the cache row this read refines
   * @param connection the connection the read is made under
   */
  function request(
    conversationId: string,
    entry: SubagentEntry,
    connection: AgentCommandConnection,
  ): void {
    sequence += 1;

    const reqId = `agent-subagents-${sequence}`;
    let sent = false;

    try {
      sent = deps.sessionRequest(
        connection.home,
        sessionRequestFrame("session.select", {
          instanceId: "",
          selector: SUBAGENT_SELECTOR,
          params: { conversationId },
          reqId,
        }),
      );
    } catch {
      sent = false;
    }

    if (!sent) {
      entry.seen = true;
      report("AGENT_COMMAND_SUBAGENTS_REFUSED", { conversationId });
      return;
    }

    entry.reqId = reqId;
    requests.set(reqId, conversationId);
    entry.timer = timers.setTimeout(() => {
      if (entry.reqId !== reqId) return;

      entry.reqId = null;
      entry.timer = null;
      entry.seen = true;
      requests.delete(reqId);
      report("AGENT_COMMAND_SUBAGENTS_TIMEOUT", { conversationId });
    }, budget);
  }

  /**
   * @param entry the cache row @param epoch the answer's epoch
   * @param revision the answer's revision
   * @returns whether the pair is newer than the row's last accepted one
   */
  function isNewer(entry: SubagentEntry, epoch: number, revision: number): boolean {
    return (
      !entry.seen || epoch > entry.epoch || (epoch === entry.epoch && revision > entry.revision)
    );
  }

  const read = (conversationId: string): readonly SubagentEntity[] | null => {
    const connection = liveConnectionOf(deps.source);

    if (connection === null || conversationId === "") return null;

    const existing = entries.get(conversationId);

    if (
      existing !== undefined &&
      existing.home === connection.home &&
      existing.generation === connection.generation
    ) {
      // A read in flight keeps the last real answer visible: it is still what
      // this conversation published, and the new read only refines it.
      if (existing.reqId !== null) return existing.rows;

      if (existing.rows !== null) return existing.rows;
      if (existing.seen) return null;

      request(conversationId, existing, connection);

      return null;
    }

    const entry: SubagentEntry = {
      home: connection.home,
      generation: connection.generation,
      reqId: null,
      rows: null,
      seen: false,
      epoch: -1,
      revision: -1,
      timer: null,
    };

    entries.set(conversationId, entry);
    trim();
    request(conversationId, entry, connection);

    return null;
  };

  /** Take one pushed tree frame: if it is about a tracked conversation, re-read. */
  function ingestTree(
    body: Readonly<Record<string, unknown>>,
    connection: AgentCommandConnection,
  ): void {
    const params = recordOf(body["params"]);
    const conversationId = params === null ? null : textOf(params["conversationId"]);

    if (conversationId === null) return;

    const entry = entries.get(conversationId);

    if (entry === undefined) return;
    if (connection.phase !== undefined && connection.phase !== "connected") return;
    if (connection.home !== entry.home || connection.generation !== entry.generation) return;

    const epoch = countOf(body["epoch"]);
    const revision = countOf(body["revision"]);

    if (epoch === null || revision === null) return;
    if (!isNewer(entry, epoch, revision)) return;

    entry.epoch = epoch;
    entry.revision = revision;

    // A newer tree supersedes a read still in flight: the older answer may
    // predate the change the frame just reported, so the newest request wins.
    request(conversationId, entry, connection);
  }

  /** Take one answered select; only the newest request for a conversation settles it. */
  function ingestResult(
    message: Readonly<Record<string, unknown>>,
    connection: AgentCommandConnection,
  ): void {
    const body = recordOf(message["body"]);
    const reqId = textOf(message["reqId"]);

    if (body === null || reqId === null) return;

    const conversationId = requests.get(reqId);

    if (conversationId === undefined) return;

    const entry = entries.get(conversationId);

    if (entry === undefined || entry.reqId !== reqId) {
      requests.delete(reqId);
      return;
    }

    timers.clearTimeout(entry.timer);
    requests.delete(reqId);
    entry.timer = null;
    entry.reqId = null;
    entry.seen = true;

    if (connection.phase !== undefined && connection.phase !== "connected") return;
    if (connection.home !== entry.home || connection.generation !== entry.generation) return;
    if (body["selector"] !== SUBAGENT_SELECTOR || body["ok"] !== true) return;

    const epoch = countOf(body["epoch"]);
    const revision = countOf(body["revision"]);

    if (epoch === null || revision === null || !isNewer(entry, epoch, revision)) return;

    entry.epoch = epoch;
    entry.revision = revision;
    entry.rows = subagentRowsOf(body["value"]);
  }

  return {
    read,
    ingest(frame, connection) {
      const message = messageOf(frame);

      if (message === null) return;

      const type = message["t"];

      if (type === "session.result") {
        ingestResult(message, connection);
        return;
      }

      if (type === "session.view") {
        const body = recordOf(message["body"]);

        if (body !== null && body["selector"] === SUBAGENT_TREE_SELECTOR) {
          ingestTree(body, connection);
        }
      }
    },
    dispose() {
      for (const entry of entries.values()) {
        if (entry.timer !== null) timers.clearTimeout(entry.timer);
      }

      entries.clear();
      requests.clear();
    },
  };
}
