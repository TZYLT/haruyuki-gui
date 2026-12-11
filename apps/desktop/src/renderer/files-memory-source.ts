/**
 * The desktop's memory listing, as the shared file tree's second source.
 *
 * ## Why the listing is one port
 *
 * The shared tree assembles a folder level from one flat listing of the memory
 * repository. The memory route answers that listing for one pane at a time, and
 * the renderer may not build the pane's claim itself from nothing: the main
 * process issues a token only after it has verified the pair. This module therefore
 * owns exactly that seam -- claim the conversation the window shows, ask the
 * route's list operation, and project `entries[].path` / `truncated` / `total` onto
 * the shape the tree's source asks for.
 *
 * ## Why the claim is cached and dropped on refusal
 *
 * A folder level costs one listing, and a tree expands several folders: re-claiming
 * on every level would turn one expansion into a bind storm. The claim is kept per
 * agent and conversation, and a route refusal that says the claim is gone or
 * belongs elsewhere drops it so the next read claims again instead of replaying a
 * token the main process no longer honours.
 *
 * ## Why a missing conversation is its own failure
 *
 * The memory route authorizes a pane, and a window with no conversation has no pane
 * to authorize. That is not a permission refusal: nothing was refused. The tree has
 * a state for "this host cannot reach the source", and this module says that.
 */

import { claimPane } from "./reload-command.js";
import { memoryListReadingOf } from "./memory-page-state.js";
import {
  createMemoryTransport,
  type MemoryBridgeSurface,
  type MemoryPaneClaim,
} from "./memory-transport.js";
import type {
  FilesMemoryFailure,
  FilesMemoryList,
  FilesMemorySettled,
} from "./files-tree-source.js";

/** The bridge as this module uses it: an invoke and nothing more. */
export type FilesMemoryBridge = MemoryBridgeSurface;

/** What one listing port needs. */
export interface FilesMemoryListOptions {
  /** The preload surface, or `null` when it did not load. */
  readonly bridge: FilesMemoryBridge | null;
  /** The agent whose memory repository this tree describes. */
  readonly agentId: string;
  /** The conversation the window is showing, read at call time. */
  readonly conversationId: () => string | null;
  /** Diagnostic sink; codes only, never a path or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One failure the tree explains. */
function failure(code: string, message: string | null): FilesMemorySettled {
  return { ok: false, failure: { code, message } satisfies FilesMemoryFailure };
}

/** The claims this module has verified, by agent and conversation. */
const claims = new Map<string, MemoryPaneClaim>();

/** Drop every cached claim. For a reconnect, or a test. */
export function forgetFilesMemoryClaims(): void {
  claims.clear();
}

/**
 * Read one memory listing, claiming the presented conversation when needed.
 *
 * @param options the bridge, the agent and the conversation lookup
 * @returns the listing port the tree's memory source calls
 */
export function createFilesMemoryList(options: FilesMemoryListOptions): FilesMemoryList {
  const log = options.log ?? ((): void => undefined);

  return async (): Promise<FilesMemorySettled> => {
    const bridge = options.bridge;

    if (bridge === null) return failure("unsupported", null);

    const conversationId = options.conversationId();

    if (conversationId === null) return failure("unsupported", null);

    const key = `${options.agentId}\u0000${conversationId}`;
    let claim = claims.get(key);

    if (claim === undefined) {
      const outcome = await claimPane(bridge, {
        // One claim per agent: two levels of one expansion then present one pane,
        // and a conversation change replaces the record rather than adding one.
        tabId: `files-memory-${options.agentId}`,
        agentId: options.agentId,
        conversationId,
      });

      if (outcome.kind !== "claimed") {
        log("files.memory.claim-refused");

        return failure("not-claimed", null);
      }

      claim = { token: outcome.token, agentId: options.agentId, conversationId };
      claims.set(key, claim);
    }

    const transport = createMemoryTransport({ bridge, claim, log });
    const reply = await transport.list();

    if (!reply.ok) {
      if (
        reply.code === "not-claimed" ||
        reply.code === "claim-mismatch" ||
        reply.code === "stale"
      ) {
        claims.delete(key);
      }

      return failure(reply.code, reply.engineText ?? reply.detail);
    }

    const reading = memoryListReadingOf(reply.reading);

    if (reading === null) return failure("unreadable-answer", null);

    return {
      ok: true,
      value: {
        entries: reading.entries.map((entry) => ({ path: entry.path, kind: "file" })),
        // The route's own ceiling flag: a truncated listing is a prefix of the
        // repository, and opening a deeper folder cannot reveal what it never
        // returned.
        truncated: reply.reading["truncated"] === true,
        total: reading.total,
      },
    };
  };
}
