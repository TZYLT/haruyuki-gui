/**
 * The command that opens an agent's memory folder in a window of its own.
 *
 * Why a new window and never the current one
 *   The memory folder is a repository the agent maintains for itself. Adding it
 *   to the window's folder list would make global search and the source-control
 *   view walk it, and the editor would then offer to save a multi-root
 *   workspace: the reader asked to browse one folder, not to change the project
 *   they are in. The window-opening call therefore takes exactly one option,
 *   `forceNewWindow`, and this module has no access to the folder-list call at
 *   all, so a second behaviour cannot be wired here by accident.
 *
 * Why the path comes from a read-only query and never from a sync
 *   The engine reports an agent's memory folder as part of operations that also
 *   change the store: turning the store on, validating or creating its
 *   repository, or resetting it. A browse command must not write, so the path
 *   arrives through {@link MemoryDirectoryQuery}, whose contract is read-only;
 *   the engine's own validator, which creates the repository when none exists,
 *   is not a fallback this module may use. When the read cannot answer, the
 *   command says which fact was missing instead of opening a folder nobody
 *   confirmed.
 *
 * Why existence and permission are checked before the window opens
 *   The editor's own open-folder call on a path that is not there leaves the
 *   reader in a window with no explanation, and a folder the process may not
 *   read is reported later as an empty tree. Both are facts this command can
 *   state in one sentence before asking the editor for a window.
 *
 * Why this module registers nothing
 *   Registering a command needs the editor's command API, and this module is
 *   reachable from a plain `node` test. The composition root binds the command
 *   id, the editor's URI factory, the window-opening call and the probe; the
 *   factory below decides what one call does.
 */

import type { ShellLog } from "./log.js";
import { readAbsolutePath } from "./native-file-commands.js";

/** The URI members this command needs; `vscode.Uri` satisfies it as it stands. */
export interface MemoryFolderUriLike {
  toString(): string;
}

/** Command that opens the memory folder in a new window. Declared in the manifest. */
export const COMMAND_OPEN_MEMORY_FOLDER = "haruyuki.openMemoryFolder";

/**
 * The one option the window-opening call is made with.
 *
 * Frozen and exported so the composition root binds the editor call with this
 * value as it stands: a window that reuses the current one is the exact
 * behaviour this command exists to avoid.
 */
export const MEMORY_FOLDER_OPEN_OPTIONS: { readonly forceNewWindow: true } = Object.freeze({
  forceNewWindow: true,
});

/** Why the read-only query could not name a folder. */
export type MemoryDirectoryUnavailableCode =
  /** No engine is connected, so no memory folder can be read. */
  | "NO_ENGINE"
  /** No agent is selected, so there is no folder to open. */
  | "NO_AGENT"
  /** The agent's memory store is off, so it has no folder. */
  | "STORE_OFF"
  /** A read answered, but named no directory. */
  | "NOT_REPORTED"
  /** The read itself failed before it could name a directory. */
  | "READ_FAILED";

/** What the read-only query answered. */
export type MemoryDirectoryReading =
  | { readonly kind: "ready"; readonly directory: string }
  | { readonly kind: "unavailable"; readonly code: MemoryDirectoryUnavailableCode };

/**
 * The read-only directory query the composition root supplies.
 *
 * `read` must not create, validate or reset the store: this command opens a
 * folder to browse it, and browsing must not change what is browsed. An
 * implementation that cannot answer without a write reports the missing fact as
 * an {@link MemoryDirectoryReading} instead.
 */
export interface MemoryDirectoryQuery {
  /** @returns the folder the engine reported, or the reason none was reported */
  read(): Promise<MemoryDirectoryReading>;
}

/** What one probe of the reported path found. */
export type MemoryFolderProbe =
  | { readonly kind: "directory" }
  | { readonly kind: "missing" }
  | { readonly kind: "denied" }
  | { readonly kind: "not-directory" }
  | { readonly kind: "unknown" };

/** Why the command did not open a window. */
export type MemoryFolderRefusalCode =
  | MemoryDirectoryUnavailableCode
  | "INVALID_PATH"
  | "NOT_FOUND"
  | "NOT_A_DIRECTORY"
  | "PERMISSION"
  | "PROBE_FAILED"
  | "OPEN_FAILED";

/** One finished call. */
export type MemoryFolderOutcome =
  | { readonly kind: "opened"; readonly directory: string }
  | {
      readonly kind: "refused";
      readonly code: MemoryFolderRefusalCode;
      readonly directory: string;
    };

/** The sentence a reader is shown for each refusal. */
export const MEMORY_FOLDER_NOTICES: Readonly<Record<MemoryFolderRefusalCode, string>> =
  Object.freeze({
    NO_ENGINE:
      "The memory folder needs a connected engine. Connect it, then run the command again.",
    NO_AGENT:
      "The memory folder belongs to one agent. Select an agent in the workspace view, then run the command again.",
    STORE_OFF:
      "This agent's memory store is off, so there is no memory folder to open. Turn it on from the memory page first.",
    NOT_REPORTED: "The engine answered without a memory folder path, so nothing was opened.",
    READ_FAILED:
      "The memory folder path could not be read, so nothing was opened. See the Haruyuki output channel for details.",
    INVALID_PATH:
      "The engine's memory folder path is not an absolute directory path, so nothing was opened.",
    NOT_FOUND: "The memory folder is not on disk, so nothing was opened.",
    NOT_A_DIRECTORY: "The memory folder path names a file, not a folder, so nothing was opened.",
    PERMISSION:
      "The system denied access to the memory folder, so it could not be opened. Check the folder's permissions and try again.",
    PROBE_FAILED:
      "The memory folder could not be read, so nothing was opened. See the Haruyuki output channel for details.",
    OPEN_FAILED: "The editor could not open the memory folder in a new window.",
  });

/** What ONE memory-folder command needs from the editor and from the log. */
export interface MemoryFolderCommandDeps {
  /** The read-only source of the folder path. */
  readonly directory: MemoryDirectoryQuery;
  /** The editor's file-URI factory, bound by the composition root. */
  readonly toUri: (path: string) => MemoryFolderUriLike;
  /** The editor's window-opening call, bound to a new window by its one option. */
  readonly openFolder: (
    uri: MemoryFolderUriLike,
    options: { readonly forceNewWindow: true },
  ) => Promise<void> | void;
  /** One probe of the reported path. */
  readonly probe: (path: string) => Promise<MemoryFolderProbe>;
  /** Show one sentence to the reader. */
  readonly notify: (message: string) => void;
  /** Diagnostic sink: codes only. */
  readonly log?: ShellLog;
}

/** The handler the command id is registered with. */
export type MemoryFolderCommand = () => Promise<MemoryFolderOutcome>;

/** The error codes a thrown probe or window call may carry. */
const NOT_FOUND_CODES = new Set(["ENOENT", "ENOTDIR"]);
const PERMISSION_CODES = new Set(["EACCES", "EPERM"]);

/**
 * Read the code an error carries.
 *
 * @param error whatever was thrown
 * @returns its `code`, when it is a string, and its `name`
 */
function identifiersOf(error: unknown): { readonly code: string; readonly name: string } {
  if (typeof error !== "object" || error === null) return { code: "", name: "" };

  const record = error as Record<string, unknown>;

  return {
    code: typeof record["code"] === "string" ? record["code"] : "",
    name: typeof record["name"] === "string" ? record["name"] : "",
  };
}

/**
 * Turn one probe into a refusal code, or `undefined` when the probe answered a
 * readable folder.
 *
 * @param probe the probe's answer
 * @returns the refusal code, or `undefined` for a readable folder
 */
function probeRefusal(probe: MemoryFolderProbe): MemoryFolderRefusalCode | undefined {
  switch (probe.kind) {
    case "missing":
      return "NOT_FOUND";
    case "denied":
      return "PERMISSION";
    case "not-directory":
      return "NOT_A_DIRECTORY";
    case "unknown":
      return "PROBE_FAILED";
    case "directory":
      return undefined;
  }
}

/**
 * Turn a thrown probe error into this module's vocabulary.
 *
 * @param error whatever was thrown
 * @returns the refusal code the error proves
 */
function probeFailureOf(error: unknown): MemoryFolderRefusalCode {
  const { code, name } = identifiersOf(error);

  if (NOT_FOUND_CODES.has(code) || name === "EntryNotFound") return "NOT_FOUND";
  if (PERMISSION_CODES.has(code) || name === "NoPermissions") return "PERMISSION";

  return "PROBE_FAILED";
}

/**
 * Build the handler behind the memory-folder command.
 *
 * @param deps the read-only directory query, the editor's URI factory and
 *   window-opening call, the probe, the notification surface and the log
 * @returns the command handler
 */
export function createOpenMemoryFolderCommand(deps: MemoryFolderCommandDeps): MemoryFolderCommand {
  /**
   * Report one refusal: one log code, one sentence.
   *
   * @param code the cause
   * @param directory the path the call was about
   * @returns the refusal the handler answers with
   */
  function refuse(code: MemoryFolderRefusalCode, directory: string): MemoryFolderOutcome {
    deps.log?.event("MEMORY_FOLDER_REFUSED", { code });
    deps.notify(MEMORY_FOLDER_NOTICES[code]);

    return { kind: "refused", code, directory };
  }

  return async (): Promise<MemoryFolderOutcome> => {
    let reading: MemoryDirectoryReading;

    try {
      reading = await deps.directory.read();
    } catch (error) {
      deps.log?.failure("MEMORY_FOLDER_READ_FAILED", error);

      return refuse("READ_FAILED", "");
    }

    if (reading.kind === "unavailable") return refuse(reading.code, "");

    const accepted = readAbsolutePath(reading.directory);

    if (!accepted.ok) return refuse("INVALID_PATH", accepted.path);

    const directory = accepted.path;

    let probe: MemoryFolderProbe;

    try {
      probe = await deps.probe(directory);
    } catch (error) {
      deps.log?.failure("MEMORY_FOLDER_PROBE_FAILED", error);

      return refuse(probeFailureOf(error), directory);
    }

    const refusal = probeRefusal(probe);

    if (refusal !== undefined) return refuse(refusal, directory);

    try {
      await deps.openFolder(deps.toUri(directory), MEMORY_FOLDER_OPEN_OPTIONS);
    } catch (error) {
      deps.log?.failure("MEMORY_FOLDER_OPEN_FAILED", error);

      return refuse("OPEN_FAILED", directory);
    }

    return { kind: "opened", directory };
  };
}
