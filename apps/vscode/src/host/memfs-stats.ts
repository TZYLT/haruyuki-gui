/**
 * The context page's memory statistics: three values read from the agent's store.
 *
 * ## What is read, and in what order
 *
 * The size comes from the folder listing - the sum of the entries' own sizes,
 * which is the only place the engine states a file's size - and the commit
 * figures come from the repository history, whose newest entry names the commit
 * that "latest file" is about. The file itself is read from that commit's diff:
 * a history row carries a sha and a message but no paths, so the diff is the one
 * read that can name a file without guessing one from a filename pattern.
 *
 * ## Why a partial listing is not a size
 *
 * The folder listing answers in chunks, and a host that cannot route every chunk
 * is told so by the reading's own `truncated` flag. Summing a partial tree would
 * print a number smaller than the store and look exactly like a correct one, so
 * a truncated listing is reported as unread rather than drawn.
 *
 * ## Why each absence keeps its own arm
 *
 * A store that is off, a folder with no files, a permission the child refused and
 * a read that failed are four different facts. None is drawn as a zero: `0 B`
 * is a measured empty store, while "we could not read it" has no size at all.
 * The commit count is a measurement even when it is zero, so a store with files
 * and no recent commits stays a reading.
 *
 * ## Why the answer names its request
 *
 * A document can have a second read in flight - a retry pressed twice, a tab
 * reopened - and an answer for any id but the one now being waited for is not
 * news about the store. The id is echoed here so the document can drop it.
 */

import { createMemoryActions, type MemoryActions, type MemoryCommitView } from "@haruyuki/core";
import type { CommandCall, CommandReply } from "@haruyuki/core";

import { commandCallOf, commandResultOf } from "./quota-send.js";

/** The kind a document posts to ask for the agent's memory statistics. */
export const MEMFS_REQUEST_KIND = "context.memfs.request" as const;

/** The kind the host posts back, under the request's own id. */
export const MEMFS_RESULT_KIND = "context.memfs.result" as const;

/** The window the commit count covers, in days. */
export const MEMFS_RECENT_WINDOW_DAYS = 7;

/** The number of history rows this route asks for. */
const MEMFS_HISTORY_LIMIT = 100;

/** Webview to host: one statistics read, named so its answer can be matched. */
export interface MemfsPanelRequest {
  readonly kind: typeof MEMFS_REQUEST_KIND;
  readonly requestId: string;
}

/**
 * What one read produced, as the wire carries it.
 *
 * The shapes are this host's statement of the page's own state; the document
 * narrows them with the page's boundary reader, so a payload this build cannot
 * draw hides the section rather than printing a half-read value.
 */
export type MemfsPanelState =
  | { readonly status: "loading" }
  | { readonly status: "empty"; readonly reason: "no-files" | "no-commits" }
  | {
      readonly status: "unavailable";
      readonly reason: "no-route" | "permission";
      readonly detail: string;
    }
  | { readonly status: "error"; readonly detail: string }
  | {
      readonly status: "ready";
      readonly reading: {
        readonly totalBytes: number;
        readonly recentCommits: number;
        readonly lastFilePath: string | null;
      };
    };

/** Host to webview: the answer to one named read. */
export interface MemfsResultMessage {
  readonly kind: typeof MEMFS_RESULT_KIND;
  readonly requestId: string;
  readonly state: MemfsPanelState;
}

/**
 * Read one request off the document's message.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @returns the request, or `null` when this direction does not own the message
 */
export function readMemfsPanelRequest(raw: unknown): MemfsPanelRequest | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== MEMFS_REQUEST_KIND) return null;

  const requestId = record["requestId"];

  return typeof requestId === "string" && requestId !== ""
    ? { kind: MEMFS_REQUEST_KIND, requestId }
    : null;
}

/**
 * The answer to one request, in the envelope the document correlates by.
 *
 * @param requestId the id the ask named
 * @param state what the read produced
 * @returns the message to post
 */
export function memfsResultMessage(requestId: string, state: MemfsPanelState): MemfsResultMessage {
  return { kind: MEMFS_RESULT_KIND, requestId, state };
}

/**
 * The first file path a unified diff mentions.
 *
 * The post-image line is preferred, because a deletion's first mention is a file
 * that no longer exists; the `diff --git` header is the fallback for a diff that
 * carries no post-image line this build can read. `/dev/null` is not a file.
 *
 * @param diff the commit's diff text
 * @returns the path, or `null` when the diff names none
 */
export function firstPathInDiff(diff: string): string | null {
  for (const line of diff.split("\n")) {
    const post = /^\+\+\+ b\/(.+)$/.exec(line.trim());

    if (post?.[1] !== undefined && post[1] !== "/dev/null") return post[1];
  }

  for (const line of diff.split("\n")) {
    const header = /^diff --git a\/(.+?) b\//.exec(line);

    if (header?.[1] !== undefined) return header[1];
  }

  return null;
}

/**
 * One commit's timestamp in milliseconds, or `null` when the engine's text is not
 * a date this build can read.
 *
 * A timestamp this build cannot parse is left out of the window rather than
 * counted as "now": counting it would inflate a figure nothing measured.
 *
 * @param commit the history row
 * @returns the instant, or `null`
 */
function commitInstantOf(commit: MemoryCommitView): number | null {
  const parsed = Date.parse(commit.timestamp);

  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The newest commit in a history reading.
 *
 * The engine's order is not guaranteed to be the order this section counts in, so
 * the list is scanned for the greatest readable instant rather than trusting the
 * first row.
 *
 * @param commits the history rows
 * @returns the newest row, or `null` when none carries a readable instant
 */
export function newestCommitOf(commits: readonly MemoryCommitView[]): MemoryCommitView | null {
  let newest: MemoryCommitView | null = null;
  let newestInstant = Number.NEGATIVE_INFINITY;

  for (const commit of commits) {
    const instant = commitInstantOf(commit);

    if (instant === null || instant <= newestInstant) continue;

    newest = commit;
    newestInstant = instant;
  }

  return newest;
}

/**
 * Count the commits inside the recent window.
 *
 * @param commits the history rows
 * @param now the instant the window ends at, in milliseconds
 * @returns the count
 */
export function recentCommitCount(commits: readonly MemoryCommitView[], now: number): number {
  const since = now - MEMFS_RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000;

  return commits.filter((commit) => {
    const instant = commitInstantOf(commit);

    return instant !== null && instant >= since;
  }).length;
}

/** The actions this route needs from the shared memory surface. */
export type MemfsActions = Pick<MemoryActions, "list" | "history" | "commitDiff">;

/**
 * Read the three values for one agent.
 *
 * @param actions the shared memory actions over this shell's sender
 * @param agentId the agent whose store is read
 * @param now the instant the recent window ends at, in milliseconds
 * @returns the state to hand the page
 */
export async function readMemfsStats(
  actions: MemfsActions,
  agentId: string,
  now: number,
): Promise<MemfsPanelState> {
  const listing = await actions.list({ agentId });

  if (!listing.ok) {
    return listing.failure.code === "permission-denied"
      ? { status: "unavailable", reason: "permission", detail: listing.failure.message }
      : { status: "error", detail: listing.failure.message };
  }

  if (listing.value.memfsEnabled === false) {
    return {
      status: "unavailable",
      reason: "permission",
      detail: "The memory store is off for this agent.",
    };
  }

  if (listing.value.truncated) {
    return {
      status: "error",
      detail: "The memory listing was truncated, so the store's size is unknown.",
    };
  }

  if (listing.value.entries.length === 0) {
    return { status: "empty", reason: "no-files" };
  }

  const totalBytes = listing.value.entries.reduce((sum, entry) => sum + entry.size, 0);
  const history = await actions.history({ agentId, limit: MEMFS_HISTORY_LIMIT });

  if (!history.ok) {
    return history.failure.code === "permission-denied"
      ? { status: "unavailable", reason: "permission", detail: history.failure.message }
      : { status: "error", detail: history.failure.message };
  }

  const newest = newestCommitOf(history.value.commits);

  if (newest === null) {
    // The store has files but no readable commit: the size is still a
    // measurement, so it is drawn and the commit figures say there are none.
    return {
      status: "ready",
      reading: { totalBytes, recentCommits: 0, lastFilePath: null },
    };
  }

  const diff = await actions.commitDiff({ agentId, sha: newest.sha });
  const lastFilePath = diff.ok ? firstPathInDiff(diff.value.diff) : null;

  return {
    status: "ready",
    reading: {
      totalBytes,
      recentCommits: recentCommitCount(history.value.commits, now),
      lastFilePath,
    },
  };
}

/** What one document's memory-statistics route needs. */
export interface MemfsStatsDeps {
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The pair the host confirmed for this document, or `null` before one. */
  readonly binding: () => { readonly agentId: string } | null;
  /** Post one message into this document. */
  readonly post: (message: MemfsResultMessage) => void;
  /** The clock, for the recent window. */
  readonly now?: () => number;
  /** Diagnostic sink: codes only, never a reading. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One document's answerer for the memory-statistics family. */
export interface MemfsStats {
  /**
   * Offer one inbound document message.
   *
   * @param raw the message, unvalidated
   * @returns whether the message belonged to this family
   */
  receive(raw: unknown): boolean;
  /** Stop answering. Idempotent. */
  dispose(): void;
}

/**
 * Build the memory-statistics answerer for one document.
 *
 * @param deps the command route, the binding and the poster
 * @returns the channel the page link hands inbound messages to
 */
export function createMemfsStats(deps: MemfsStatsDeps): MemfsStats {
  const log = deps.log ?? ((): void => undefined);
  const now = deps.now ?? ((): number => Date.now());

  let closed = false;

  const actions: MemfsActions = createMemoryActions({
    send: async (request) => commandResultOf(await deps.invoke(commandCallOf(request))),
  });

  /**
   * Answer one ask, unless this document is gone.
   *
   * @param requestId the id the document named
   * @param state what the read produced
   */
  function answer(requestId: string, state: MemfsPanelState): void {
    if (closed) return;

    deps.post(memfsResultMessage(requestId, state));
  }

  return {
    receive(raw: unknown): boolean {
      if (closed) return false;

      const request = readMemfsPanelRequest(raw);

      if (request === null) return false;

      const binding = deps.binding();

      if (binding === null) {
        log("PANEL_MEMFS_NO_BINDING", {});
        answer(request.requestId, {
          status: "unavailable",
          reason: "no-route",
          detail: "This panel is not bound to an agent yet.",
        });

        return true;
      }

      void readMemfsStats(actions, binding.agentId, now()).then(
        (state) => answer(request.requestId, state),
        () => {
          log("PANEL_MEMFS_READ_REJECTED", {});
          answer(request.requestId, {
            status: "error",
            detail: "The memory statistics read threw instead of answering.",
          });
        },
      );

      return true;
    },

    dispose(): void {
      closed = true;
    },
  };
}
