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

import type { ViewerFileReader } from "@haruyuki/ui";
import { viewerFailureKindOf } from "./workspace-file-open.js";
import { claimPane } from "./reload-command.js";
import { memoryFileContentOf, memoryListReadingOf } from "./memory-page-state.js";
import {
  createMemoryTransport,
  type MemoryBridgeSurface,
  type MemoryPaneClaim,
  type MemoryTransportReply,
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

/** The claims this module has verified, by agent and conversation. */
const claims = new Map<string, MemoryPaneClaim>();

/** Drop every cached claim. For a reconnect, or a test. */
export function forgetFilesMemoryClaims(): void {
  claims.clear();
}

/** Both the tree and viewer address relative paths through the same authorized pane. */
async function readMemory(
  options: FilesMemoryListOptions,
  path?: string,
): Promise<MemoryTransportReply<"list" | "read">> {
  const log = options.log ?? ((): void => undefined);
  const unclaimed = { ok: false, code: "not-claimed", detail: "", engineText: null } as const;
  const bridge = options.bridge;

  if (bridge === null) return { ...unclaimed, code: "unsupported" };

  const conversationId = options.conversationId();

  if (conversationId === null) return unclaimed;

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

      return unclaimed;
    }

    claim = { token: outcome.token, agentId: options.agentId, conversationId };
    claims.set(key, claim);
  }

  const transport = createMemoryTransport({ bridge, claim, log });
  const reply = path === undefined ? await transport.list() : await transport.read({ path });

  if (
    !reply.ok &&
    (reply.code === "not-claimed" || reply.code === "claim-mismatch" || reply.code === "stale") &&
    claims.get(key) === claim
  ) {
    claims.delete(key);
  }

  return reply;
}

/** Open a memory file without treating its path as relative to the workspace. */
export function createFilesMemoryReader(options: FilesMemoryListOptions): ViewerFileReader {
  return {
    async read(path) {
      const reply = await readMemory(options, path);
      if (!reply.ok) {
        const message = reply.engineText ?? reply.detail;
        const kind =
          reply.code === "permission-denied" || reply.code === "outside-root"
            ? "permission"
            : viewerFailureKindOf(reply.code, message);
        return { ok: false, failure: { kind, message } };
      }
      const file = memoryFileContentOf(reply.reading);
      return file === null
        ? { ok: false, failure: { kind: "transport", message: "" } }
        : { ok: true, file: { ...file, mediaType: null } };
    },
  };
}

/** List one agent's memory repository through its current conversation. */
export function createFilesMemoryList(options: FilesMemoryListOptions): FilesMemoryList {
  return async (): Promise<FilesMemorySettled> => {
    const reply = await readMemory(options);
    if (!reply.ok) {
      const failure: FilesMemoryFailure = {
        code: reply.code,
        message: reply.engineText ?? (reply.detail || null),
      };
      return { ok: false, failure };
    }

    const reading = memoryListReadingOf(reply.reading);

    if (reading === null)
      return { ok: false, failure: { code: "unreadable-answer", message: null } };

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
