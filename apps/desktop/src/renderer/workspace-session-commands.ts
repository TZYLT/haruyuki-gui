/**
 * The workspace's session actions: creating a conversation and resolving a resume
 * target, in one place for every entry that asks.
 *
 * Why one place
 *   The rail's new-conversation button, the window's first-launch request and the
 *   slash command that means the same thing all ask the main process for the same
 *   thing. Everything that makes those requests safe lives here rather than on a
 *   surface: one request per agent at a time, the generation the request was made
 *   under, and the refusal question a later retry has to answer. A second copy of
 *   that bookkeeping on the command path would be a second answer for one press.
 *
 * What a create answers
 *   The main process answers with a conversation to open or with a closed refusal
 *   code, and the bridge can fail on the way. Every way that ends is one of three
 *   statuses, so a caller can draw or ignore an outcome without reading a raw
 *   receipt: `created` names the conversation, `refused` says this attempt
 *   produced none, and `unknown` says the outcome could not be established --
 *   including the case where the reader moved to another agent while the answer
 *   travelled, which must neither open the old agent's conversation here nor claim
 *   the attempt failed.
 *
 * What a resume answers
 *   A bare resume has no target, so the answer is the listing a surface already
 *   shows, with the rows the engine listed for the agent the request is scoped to:
 *   the pane's own confirmed binding when its surface passes it, and the window's
 *   current agent otherwise. A resume that names a conversation is resolved
 *   against that same listing rather than trusted: the id is looked up in pages
 *   read for the owning agent, a row that states another agent is ignored, and
 *   only a row that read back is returned as a target. Opening that target,
 *   focusing a tab and binding a runtime stay the host's decisions, which is why
 *   nothing here touches a layout.
 *
 * What is deliberately absent
 *   No wire vocabulary and no capability call: the two functions a caller passes
 *   in are the page's own channels, so this module stays testable without a
 *   bridge and the shell keeps owning its IPC. Renaming and forking a conversation
 *   are not here either: neither has a Desktop route yet, and a second surface
 *   that guessed one would be the wire this module must not re-create.
 */

import { isRecord, readPageAnswer, readRow } from "./workspace-conversation-list-reading.js";
import type {
  ConversationListRequest,
  ConversationOpenTarget,
} from "./workspace-conversation-list-state.js";

/**
 * The most listing pages one resume reads before it stops.
 *
 * The main process decides a page's size; the bound is a page count so that a
 * listing whose cursor never ends still ends the search. A conversation older
 * than the bound is reported as not found rather than searched forever.
 */
const MAX_RESUME_PAGES = 20;

/** Why a create produced no conversation on this attempt. */
export type WorkspaceCreateRefusal = "no-agent" | "unavailable" | "in-flight" | "locked" | "failed";

/** Why a create's outcome could not be established. */
export type WorkspaceCreateUnknown = "uncertain" | "transport" | "malformed" | "target-changed";

/** What one create request did, in the three states a surface can act on. */
export type WorkspaceCreateOutcome =
  | {
      readonly status: "created";
      readonly agentId: string;
      readonly conversationId: string;
      /** Whether the creator adopted an empty conversation instead of writing one. */
      readonly reused: boolean;
    }
  | {
      readonly status: "refused";
      readonly agentId: string | null;
      readonly code: WorkspaceCreateRefusal;
    }
  | {
      readonly status: "unknown";
      readonly agentId: string;
      readonly code: WorkspaceCreateUnknown;
    };

/** One listed conversation a bare resume offers back to its surface. */
export interface WorkspaceResumeRow {
  /** The agent the listing was read for; the owner a target is stamped with. */
  readonly agentId: string;
  /** The engine's conversation id within that agent. */
  readonly conversationId: string;
  /** The listing's title, or `null` when the engine has no summary yet. */
  readonly title: string | null;
}

/** Why a resume read no target. */
export type WorkspaceResumeRefusal = "no-agent" | "unavailable" | "read-refused";

/** Why a resume could not establish its target. */
export type WorkspaceResumeUnknown = "transport" | "malformed" | "target-changed";

/** What one resume request did. */
export type WorkspaceResumeOutcome =
  | {
      readonly status: "resolved";
      /** The confirmed pair: the listing row's owner and the conversation it names. */
      readonly target: ConversationOpenTarget;
      readonly title: string | null;
    }
  | {
      readonly status: "choices";
      readonly agentId: string;
      readonly rows: readonly WorkspaceResumeRow[];
      readonly hasMore: boolean;
    }
  | {
      readonly status: "not-found";
      readonly agentId: string;
      readonly conversationId: string;
    }
  | {
      readonly status: "refused";
      readonly agentId: string | null;
      readonly code: WorkspaceResumeRefusal;
      /** The listing's own refusal sentence, for the one code that carries one. */
      readonly reason: string | null;
    }
  | {
      readonly status: "unknown";
      readonly agentId: string | null;
      readonly code: WorkspaceResumeUnknown;
    };

/** One create request, in the shape the page's channel already takes. */
export interface WorkspaceCreateRequest {
  readonly agentId: string;
  /** Whether the main process should forget a previous unattributed attempt. */
  readonly retry: boolean;
}

/** What the session actions need from outside; every function is already live. */
export interface WorkspaceSessionCommandOptions {
  /** Hand one create request to the main process; its answer stays untrusted. */
  readonly createConversation: (request: WorkspaceCreateRequest) => Promise<unknown>;
  /** Read one page of the listing the rail reads, for one agent. */
  readonly readConversations: (request: ConversationListRequest) => Promise<unknown>;
  /**
   * The agent the window shows now, or `null` when it shows none.
   *
   * This is the scope a resume falls back to when its surface names no pane owner;
   * a pinned pane passes its own confirmed binding instead.
   */
  readonly currentAgentId: () => string | null;
  /**
   * A counter that moves when the window's target does.
   *
   * Compared before and after every request, so an answer that arrives after the
   * reader switched agents is never applied to the new one.
   */
  readonly generation: () => number;
  /** Whether this window can reach the main process at all; defaults to yes. */
  readonly available?: (() => boolean) | undefined;
  /** Told when create work starts and when the last request ends. */
  readonly onBusyChange?: ((busy: boolean) => void) | undefined;
  /** Diagnostic sink; codes only, never a receipt's log sentence. */
  readonly log?: ((code: string, detail?: Readonly<Record<string, unknown>>) => void) | undefined;
}

/** The handle a surface holds for the lifetime of one window. */
export interface WorkspaceSessionCommands {
  /**
   * Ask for one agent's conversation.
   *
   * One request per agent travels at a time: a second caller while the first is
   * in flight is answered `refused`/`in-flight` and sends nothing, so a repeated
   * trigger cannot create twice.
   *
   * @param agentId the agent the request belongs to, or `null` when none is shown
   * @returns what the request did
   */
  create(agentId: string | null): Promise<WorkspaceCreateOutcome>;
  /**
   * Resolve a resume argument against the conversations one agent lists.
   *
   * The agent is the scope of the read: the pane's own confirmed binding when a
   * surface passes it (a pinned pane's owner is not the window's), and the
   * window's current agent when it does not. There is no second target rule: the
   * owner is the target, and every row this returns is stamped with it.
   *
   * A bare request (`null`, `undefined` or blank) offers the first page back as
   * choices. A named one is looked up by conversation id across the pages that
   * owner lists, and only a row read back for that owner becomes a target.
   *
   * @param query the conversation id a surface received, already tokenised
   * @param agentId the pane binding's confirmed owner, or `null` to use the window's
   * @returns the target, the choices, or why neither could be produced
   */
  resolveResume(query?: string | null, agentId?: string | null): Promise<WorkspaceResumeOutcome>;
  /** Whether one agent's create is travelling right now. */
  isCreating(agentId: string): boolean;
  /** Make every later receipt a no-op; the window that owned this is gone. */
  dispose(): void;
}

/** @param value any value @returns the trimmed non-empty string it is, or `null` */
function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const text = value.trim();

  return text === "" ? null : text;
}

/** @param value any value @returns the trimmed agent id it is, or `null` */
function agentIdOf(value: unknown): string | null {
  return textOf(value);
}

/**
 * Read one create answer into the three states a caller can act on.
 *
 * The main process's receipt is `{ ok: true, conversationId, reused }` or
 * `{ ok: false, code, detail }`. `detail` is its English log sentence and is not
 * carried here: a translated surface draws catalogue copy for `code`, and keeping
 * the sentence would invite it into a Chinese alert. `uncertain` is the result-
 * unknown arm rather than a refusal -- the create may have happened -- and it is
 * the one answer that makes the next request ask the main process to forget it.
 *
 * @param value the untrusted answer
 * @param agentId the agent the request named
 * @returns the created conversation, the refusal, or the unknown outcome
 */
function createOutcomeOf(value: unknown, agentId: string): WorkspaceCreateOutcome {
  if (!isRecord(value)) return { status: "unknown", agentId, code: "malformed" };

  if (value["ok"] === true) {
    const conversationId = textOf(value["conversationId"]);

    if (conversationId === null) return { status: "unknown", agentId, code: "malformed" };

    return { status: "created", agentId, conversationId, reused: value["reused"] === true };
  }

  if (value["ok"] === false) {
    const code = value["code"];

    if (code === "uncertain") return { status: "unknown", agentId, code: "uncertain" };
    if (code === "locked") return { status: "refused", agentId, code: "locked" };

    // Any other closed refusal means this attempt produced nothing. A code this
    // build has not seen is still a refusal, not an unknown result: the main
    // process said the create did not happen.
    return { status: "refused", agentId, code: "failed" };
  }

  return { status: "unknown", agentId, code: "malformed" };
}

/** One page of the listing, as this module reads it. */
type PageReading =
  | {
      readonly kind: "page";
      readonly rows: readonly WorkspaceResumeRow[];
      readonly next: string | null;
    }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "unknown"; readonly code: "transport" | "malformed" };

/**
 * Build the session actions for one window.
 *
 * Nothing is read or written here: the caller decides when a surface asks, which
 * is what keeps this a seam rather than an owner of I/O.
 *
 * @param options the channels, the live target and the busy sink
 * @returns the handle every entry calls
 */
export function createWorkspaceSessionCommands(
  options: WorkspaceSessionCommandOptions,
): WorkspaceSessionCommands {
  const log = options.log ?? ((): void => undefined);
  const available = options.available ?? ((): boolean => true);

  /** The create in flight per agent; one entry means one request. */
  const pending = new Map<string, Promise<WorkspaceCreateOutcome>>();
  /** Agents whose last create left a question open, so the next one retries. */
  const retryNeeded = new Set<string>();
  let disposed = false;

  /** Tell the surface whether any create is travelling. */
  function publishBusy(): void {
    options.onBusyChange?.(pending.size > 0);
  }

  /** Whether the window's target moved, or the handle was released, since `epoch`. */
  function stale(epoch: number): boolean {
    return disposed || options.generation() !== epoch;
  }

  /** One create, after the single-flight and target guards. */
  async function performCreate(agentId: string, epoch: number): Promise<WorkspaceCreateOutcome> {
    let reply: unknown;

    try {
      reply = await options.createConversation({ agentId, retry: retryNeeded.has(agentId) });
    } catch {
      return stale(epoch)
        ? { status: "unknown", agentId, code: "target-changed" }
        : { status: "unknown", agentId, code: "transport" };
    }

    // Attribute the answer before the target guard: the question a later retry
    // must answer belongs to the agent the request named, even when this window
    // moved on while it travelled.
    const outcome = createOutcomeOf(reply, agentId);

    if (outcome.status === "unknown" && outcome.code === "uncertain") retryNeeded.add(agentId);
    else if (outcome.status === "created") retryNeeded.delete(agentId);

    if (stale(epoch)) return { status: "unknown", agentId, code: "target-changed" };

    return outcome;
  }

  /** Read one page of one agent's listing, narrowed to rows that owner names. */
  async function readPage(agentId: string, after: string | null): Promise<PageReading> {
    let reply: unknown;

    try {
      reply = await options.readConversations({ agentId, after });
    } catch {
      return { kind: "unknown", code: "transport" };
    }

    const answer = readPageAnswer(reply);

    if (answer === null) return { kind: "unknown", code: "malformed" };
    if (!answer.ok) return { kind: "refused", reason: answer.reason };

    const rows: WorkspaceResumeRow[] = [];

    for (const value of answer.rows) {
      const row = readRow(value, agentId);

      if (row === null) continue;

      // A row that states another agent is not this listing's row, even when the
      // id matches: every agent calls its primary conversation `default`.
      if (row.agentId !== agentId) {
        log("SESSION_RESUME_FOREIGN_ROW", { agentId: row.agentId });

        continue;
      }

      rows.push({
        agentId: row.agentId,
        conversationId: row.conversationId,
        title: row.title,
      });
    }

    return { kind: "page", rows, next: answer.next };
  }

  return {
    async create(agentId) {
      const owner = agentIdOf(agentId);

      if (owner === null) return { status: "refused", agentId: null, code: "no-agent" };
      if (!available()) return { status: "refused", agentId: owner, code: "unavailable" };
      if (disposed) return { status: "unknown", agentId: owner, code: "target-changed" };
      if (pending.has(owner)) return { status: "refused", agentId: owner, code: "in-flight" };

      const epoch = options.generation();
      const request = performCreate(owner, epoch);

      pending.set(owner, request);
      publishBusy();

      try {
        return await request;
      } finally {
        pending.delete(owner);
        if (!disposed) publishBusy();
      }
    },

    async resolveResume(query = null, owner = null) {
      if (!available()) {
        return { status: "refused", agentId: null, code: "unavailable", reason: null };
      }

      // The pane's confirmed owner wins over the window's live agent: a pinned
      // conversation lists and resolves its own agent's conversations even while
      // the rail names another workspace, and the window's agent is then only the
      // witness a following pane has. An absent owner keeps the window's answer.
      const agentId = agentIdOf(owner) ?? agentIdOf(options.currentAgentId());

      if (agentId === null) {
        return { status: "refused", agentId: null, code: "no-agent", reason: null };
      }

      if (disposed) return { status: "unknown", agentId, code: "target-changed" };

      const wanted = textOf(query);
      const epoch = options.generation();
      let reading = await readPage(agentId, null);

      if (stale(epoch)) return { status: "unknown", agentId, code: "target-changed" };
      if (reading.kind === "refused") {
        return { status: "refused", agentId, code: "read-refused", reason: reading.reason };
      }
      if (reading.kind === "unknown") return { status: "unknown", agentId, code: reading.code };

      // A bare resume names no conversation: the caller shows the list it
      // already has, so the rows it needs are the first page and nothing else.
      if (wanted === null) {
        return {
          status: "choices",
          agentId,
          rows: reading.rows,
          hasMore: reading.next !== null,
        };
      }

      let pages = 1;

      for (;;) {
        const found = reading.rows.find((row) => row.conversationId === wanted);

        if (found !== undefined) {
          return {
            status: "resolved",
            target: { agentId: found.agentId, conversationId: found.conversationId },
            title: found.title,
          };
        }

        if (reading.next === null || pages >= MAX_RESUME_PAGES) break;

        reading = await readPage(agentId, reading.next);
        pages += 1;

        if (stale(epoch)) return { status: "unknown", agentId, code: "target-changed" };
        if (reading.kind === "refused") {
          return { status: "refused", agentId, code: "read-refused", reason: reading.reason };
        }
        if (reading.kind === "unknown") return { status: "unknown", agentId, code: reading.code };
      }

      return { status: "not-found", agentId, conversationId: wanted };
    },

    isCreating(agentId) {
      const owner = agentIdOf(agentId);

      return owner !== null && pending.has(owner);
    },

    dispose() {
      disposed = true;
      pending.clear();
    },
  };
}
