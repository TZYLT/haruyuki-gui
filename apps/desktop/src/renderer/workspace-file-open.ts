/**
 * The desktop's project-file reader: the channel's answer in the viewer's vocabulary.
 *
 * ## What it maps
 *
 * The file viewer takes one injected reader and draws four failure kinds: a
 * missing path, a permission refusal, a file too large to open, and a transport
 * fault. The workspace channel answers with the engine client's classified codes,
 * which keep the operating system's refusal apart from the agent layer's. This
 * module is that one meeting, written as two total functions so neither side
 * learns the other's spelling.
 *
 * ## Why "too large" is a classification and not a measurement
 *
 * The page does not measure a file and this adapter does not either: the engine
 * refuses an oversized read with its own sentence, and the only evidence a host
 * has is that sentence. A refusal that names a size is classified as `too-large`
 * so the page can offer the right advice; every other refusal stays `transport`,
 * which claims no cause the engine did not state.
 */

import type { ViewerFailureKind, ViewerFileReader, ViewerReadResult } from "@haruyuki/ui";

import { WORKSPACE_TREE_CHANNELS } from "../shared/channels/workspace-tree.js";
import { workspaceFileSettledOf, type WorkspaceTreeBridgeSurface } from "./files-tree-port.js";

/** The sentence a rejected invoke is reported with. */
const UNREACHABLE = "The file channel is not available in this window.";

/** Words an engine refusal uses when a file is over its read limit. */
const TOO_LARGE_MARKERS: readonly string[] = ["too large", "too big", "size limit", "exceeds"];

/**
 * Classify one refused read into the viewer's vocabulary.
 *
 * @param code the engine client's classified code
 * @param message the engine's own sentence, or this side's account
 * @returns the viewer's failure kind
 */
export function viewerFailureKindOf(code: string, message: string): ViewerFailureKind {
  switch (code) {
    case "not-found":
      return "missing";
    case "os-permission-denied":
    case "agent-permission-denied":
      return "permission";
    case "refused": {
      const lower = message.toLowerCase();

      return TOO_LARGE_MARKERS.some((marker) => lower.includes(marker)) ? "too-large" : "transport";
    }
    default:
      return "transport";
  }
}

/**
 * Build the viewer's reader over the workspace file channel.
 *
 * @param bridge the preload surface
 * @returns a reader that never rejects
 */
export function createWorkspaceFileReader(bridge: WorkspaceTreeBridgeSurface): ViewerFileReader {
  return {
    read: async (path: string): Promise<ViewerReadResult> => {
      let raw: unknown;

      try {
        raw = await bridge.invoke(WORKSPACE_TREE_CHANNELS.file, { path, encoding: "utf8" });
      } catch {
        return { ok: false, failure: { kind: "transport", message: UNREACHABLE } };
      }

      const settled = workspaceFileSettledOf(raw);

      if (!settled.ok) {
        return {
          ok: false,
          failure: {
            kind: viewerFailureKindOf(settled.failure.code, settled.failure.message),
            message: settled.failure.message,
          },
        };
      }

      return {
        ok: true,
        file: {
          path: settled.value.path,
          content: settled.value.content,
          encoding: settled.value.encoding,
          // The channel does not state a media type: the page decides how to draw
          // the file from its own extension rule, which is the one place that rule
          // lives.
          mediaType: null,
          truncated: false,
        },
      };
    },
  };
}
