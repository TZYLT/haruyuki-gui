/**
 * The memory folder of one Agent, composed read-only from the engine home.
 *
 * ## What this is and is not
 *
 * The memory-folder command opens a directory in a new editor window so the
 * reader can browse what their agent keeps. It asks this module where that
 * directory is; it never asks the engine to create one. The store's validating
 * read initialises a repository as part of confirming it, so calling that read to
 * answer "where is the folder" would turn a browse into a write -- and a browse
 * of a folder that does not exist yet must be a sentence, not a store the reader
 * did not ask for.
 *
 * ## Which layout, and why this one
 *
 * This shell's panels run against the local backend, and the local backend keeps
 * its tree under `<storage>/memfs`, one directory per Agent, with that Agent's
 * memory at `<storage>/memfs/<agentId>/memory`. The storage directory is
 * `LETTA_LOCAL_BACKEND_DIR` when that variable is set and
 * `<engine home>/lc-local-backend` otherwise. The upstream naming and comments
 * that state this are `src/utils/local-backend-paths.ts` in the engine source:
 * the storage getter at lines 16-28, and the agent-tree root whose own comment
 * says "Each agent's memory lives at `<this>/<agentId>/memory`" at lines 33-48.
 *
 * The `~/.haruyuki/agents/<agentId>/memory` layout belongs to the **API** backend
 * and is not what a GUI window serves. An earlier revision of this module used
 * it; the comment above is the correction, so the next reader does not undo it.
 *
 * ## Why the path is composed rather than read back
 *
 * Composing it from the home the host serves, the storage override when there is
 * one, and the Agent the workspace selected is exactly the pair the reader is
 * looking at, and it costs no round trip. The trade is that a future layout
 * change would make this module wrong while the store's own validating read would
 * still be right, so the constants live here, named, and one test pins the shape.
 *
 * ## Why the Agent id is validated as a single segment
 *
 * The id arrives from a selection and is joined into a path. An id that carried a
 * separator, a drive prefix or a `..` would make the join leave the storage tree:
 * `C:` on Windows and a leading `\\` would name another volume entirely, and a
 * nested segment would silently address a path the engine never writes. The
 * validation refuses all of them rather than resolving one; this command opens a
 * window, and a window at an unexpected path is worse than a refusal.
 */

import { isAbsolute, join, resolve } from "node:path";

import type { MemoryDirectoryReading } from "./memory-folder-command.js";

/** The storage directory a local backend uses when no override names one. */
export const LOCAL_BACKEND_DIR_NAME = "lc-local-backend";

/** The agent tree inside the local backend's storage. */
export const MEMFS_DIR_NAME = "memfs";

/** The per-agent directory holding that agent's memory repository. */
export const MEMORY_DIR_NAME = "memory";

/** What the composition root knows when the command runs. */
export interface MemoryDirectoryFacts {
  /** The shell's connection phase, as `workspace.connection()` reports it. */
  readonly phase: string;
  /** The canonical engine home the running child serves. */
  readonly home: string;
  /** The Agent the workspace has selected, or `null` when none is. */
  readonly agentId: string | null;
  /**
   * `LETTA_LOCAL_BACKEND_DIR`, when the window was started with one.
   *
   * The engine resolves its local backend storage from the same variable, so an
   * override here is the only way the composed path can follow the engine to a
   * storage tree outside the home. Absent (or empty) means the engine's own
   * default under the home.
   */
  readonly localBackendDir?: string | undefined;
}

/**
 * Whether one Agent id can be used as a single path segment.
 *
 * @param agentId the engine's id for the Agent
 * @returns whether joining it into a path stays inside the storage tree
 */
export function isUsableAgentSegment(agentId: string): boolean {
  if (agentId === "" || agentId === "." || agentId === "..") return false;
  if (agentId.includes("/") || agentId.includes("\\") || agentId.includes("\0")) return false;

  // A drive-letter prefix and a UNC share root are absolute on Windows even
  // without a separator after them, so `join` would leave the storage tree.
  return !/^[A-Za-z]:/u.test(agentId);
}

/**
 * The local backend's storage directory, or `null` when the window cannot name
 * one the engine would use.
 *
 * @param facts the home and the storage override
 * @returns the absolute storage directory
 */
function storageDirOf(facts: MemoryDirectoryFacts): string | null {
  const configured = facts.localBackendDir?.trim() ?? "";

  // The override is the engine's own storage setting, so it is used verbatim
  // (resolved like any path). It is expected to be absolute; a relative value
  // resolves against this process's working directory, which is the documented
  // behaviour of `path.resolve` and not a second guess about the engine's.
  if (configured !== "") return resolve(configured);

  // A home is always absolute once one was chosen; anything else is a value that
  // never reached the connection, and joining it would resolve against this
  // process's working directory instead of the engine's.
  if (facts.home === "" || !isAbsolute(facts.home)) return null;

  return join(facts.home, LOCAL_BACKEND_DIR_NAME);
}

/**
 * Compose the memory folder one reading names, or say why it cannot.
 *
 * The answer is a reading rather than a throw: every arm is a sentence the
 * command shows, and "no engine" is a state of the window, not a failure of this
 * function.
 *
 * @param facts the connection, the home it serves, the storage override and the
 *   selected Agent
 * @returns the directory, or the reason there is none to open
 */
export function memoryDirectoryOf(facts: MemoryDirectoryFacts): MemoryDirectoryReading {
  // No connected child means no engine answered "which home is running", so the
  // composed path would name a directory this window is not serving.
  if (facts.phase !== "connected") return { kind: "unavailable", code: "NO_ENGINE" };

  const storage = storageDirOf(facts);

  if (storage === null) return { kind: "unavailable", code: "NO_ENGINE" };

  const agentId = facts.agentId;

  // A missing or unusable Agent is the NO_AGENT arm: the memory belongs to one
  // Agent, and there is no folder to open until the workspace names one.
  if (agentId === null || !isUsableAgentSegment(agentId)) {
    return { kind: "unavailable", code: "NO_AGENT" };
  }

  return {
    kind: "ready",
    directory: join(storage, MEMFS_DIR_NAME, agentId, MEMORY_DIR_NAME),
  };
}
