/**
 * `haruyuki.openTerminal`: open the editor's own terminal where the conversation
 * works.
 *
 * Why the command exists
 *   A conversation's work happens in a directory, and the panel renders that
 *   conversation in a webview the editor does not own. The editor's terminal is a
 *   different surface: it carries the user's profiles, shell integration and key
 *   handling. This command is the one step between them: it opens a native
 *   terminal in the directory the current conversation works in, and does nothing
 *   else.
 *
 * Why the session directory is read first, then the workspace folder
 *   The engine addresses a working directory per conversation, so that directory
 *   is the one the reader means. It is supplied by the composition root from the
 *   settings read that knows the conversation's directory, and read at command
 *   time: a conversation can change, and a path captured at activation would open
 *   the previous one's directory. Only when there is no session directory -- no
 *   conversation is connected, or the read could not complete -- does the first
 *   workspace folder answer instead. That folder is the directory the engine
 *   child runs in, so it is still the window's own choice rather than a guess.
 *   With neither, the command refuses and says why: it never starts a terminal in
 *   an application directory the user never picked.
 *
 * Why nothing is injected into the shell
 *   The editor runs the user's default profile and integrates its own shell
 *   support into it. Passing a shell path, shell arguments or an environment
 *   would override that configuration, and sending a `cd` command would race the
 *   shell's own startup and could be echoed into the buffer. The start directory
 *   therefore travels as the terminal's `cwd` option, which is the editor's
 *   supported way to start a shell in a directory, and the module sends no text
 *   at all. This is also why the command declares no keybinding: it must not take
 *   a key the editor already uses for its terminal, so it is reachable from the
 *   palette and from any caller that invokes it explicitly.
 *
 * Why an existing terminal is focused instead of a second one created
 *   Pressing a command twice should not stack two shells on one directory. A
 *   terminal whose creation options name the same directory is the one this
 *   command would have created, so it is shown again. A terminal whose directory
 *   the editor does not expose (created by another caller, or through a profile
 *   that reports none) is matched by the name this command would give it -- but
 *   only in that case: a same-named terminal recorded in another directory is a
 *   different worktree, not a duplicate.
 *
 * Why a path is validated instead of trusted
 *   The directory can arrive as a command argument, and a command is reachable
 *   from other extensions and from the palette, so the value is not necessarily
 *   one this shell wrote. A relative path would silently resolve against the
 *   extension host's process directory, and a path that does not exist would
 *   start a shell that immediately fails in a directory nobody can name. Both are
 *   refused with one sentence that quotes what was refused; a path that is a file
 *   rather than a directory is refused separately so the message says which
 *   mistake it was.
 *
 * Why this module does not import the editor
 *   The terminal calls, the open-terminal list, the folder list and the
 *   notification surface arrive as ports, so the module runs in a plain `node`
 *   test and the composition root binds the editor in one place. The one command
 *   this module owns is then the same handler the palette reaches, not a copy
 *   rebuilt beside the registration.
 */

import { statSync, type Stats } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

import type { ShellLog } from "./log.js";

/** Command that opens a native terminal in the conversation's directory. */
export const COMMAND_OPEN_TERMINAL = "haruyuki.openTerminal";

/**
 * One workspace folder, narrowed to the member this module reads.
 *
 * Structural because the editor's `WorkspaceFolder` is not available without an
 * editor, and `uri.fsPath` is the only part a start directory needs.
 */
export interface TerminalWorkspaceFolderLike {
  readonly uri: { readonly fsPath: string };
}

/**
 * The options one terminal is created with.
 *
 * Exactly the two members this command decides: the tab name and the start
 * directory. The editor's own option type has many more, and this module
 * deliberately passes none of them, so a shell profile the user configured stays
 * in charge of everything except where the shell starts.
 */
export interface TerminalStartOptions {
  /** The tab name; derived from the directory so two shells are told apart. */
  readonly name: string;
  /** The absolute directory the shell starts in. */
  readonly cwd: string;
}

/**
 * One open terminal, narrowed to the members this command reads.
 *
 * `vscode.Terminal` satisfies this as it stands, so the composition root binds
 * the editor's own objects without an adapter.
 */
export interface TerminalLike {
  /** The tab name the editor shows. */
  readonly name: string;
  /**
   * The options the terminal was created with.
   *
   * Read structurally rather than through the editor's unions: this module only
   * asks whether a directory was recorded, and a terminal the editor started
   * itself may carry no options at all.
   */
  readonly creationOptions: unknown;
  /** Bring the terminal in front of the reader. */
  show(): void;
}

/**
 * What one terminal command needs from the editor and from the log.
 *
 * The editor half is a port, not an import. Every member is a call the
 * composition root can bind to the editor in one line, and a test replaces it
 * with a double; nothing here needs an editor process.
 */
export interface OpenTerminalCommandDeps {
  /**
   * Create one terminal and return it.
   *
   * Bound to the editor's `window.createTerminal`. A terminal this call does not
   * show is still a created shell, so the command shows it itself.
   */
  readonly createTerminal: (options: TerminalStartOptions) => TerminalLike;
  /** The window's open terminals, read when the command runs. */
  readonly terminals: () => readonly TerminalLike[];
  /** The window's folder list, read when the command runs. */
  readonly workspaceFolders: () => readonly TerminalWorkspaceFolderLike[] | undefined;
  /**
   * The current conversation's working directory, read when the command runs.
   *
   * Supplied by the composition root because only it has the settings read that
   * knows the directory; the command itself never derives one. `null` means this
   * window has no session directory, and the workspace folder answers instead.
   */
  readonly sessionWorkingDirectory?: () => string | null | Promise<string | null>;
  /** Show one sentence to the reader: a refusal, or where the terminal opened. */
  readonly notify: (message: string) => void;
  /** Diagnostic sink; a refusal is logged rather than thrown. */
  readonly log?: ShellLog;
}

/** Where the directory a terminal opened in came from. */
export type OpenTerminalSource = "argument" | "session" | "workspace";

/** Why the command did not open a terminal. */
export type OpenTerminalRefusalCode =
  | "BAD_ARGUMENT"
  | "NOT_ABSOLUTE"
  | "MISSING_DIRECTORY"
  | "NOT_A_DIRECTORY"
  | "NO_DIRECTORY"
  | "CREATE_FAILED";

/** One finished call. */
export type OpenTerminalOutcome =
  | {
      /** A terminal is open at the directory: created now, or focused from before. */
      readonly kind: "opened";
      /** The absolute directory the shell starts in. */
      readonly directory: string;
      /** Which answer supplied the directory. */
      readonly source: OpenTerminalSource;
      /** `true` when an existing terminal was focused, `false` when one was created. */
      readonly focused: boolean;
    }
  | {
      /** Nothing was opened, and the reader was told why. */
      readonly kind: "refused";
      /** The cause, for the log and for tests. */
      readonly code: OpenTerminalRefusalCode;
      /** The value the refusal is about; empty when no directory was named. */
      readonly directory: string;
    };

/** The handler one command id is registered with. */
export type OpenTerminalCommand = (requested?: unknown) => Promise<OpenTerminalOutcome>;

/** Why a candidate directory cannot be used. */
interface DirectoryRefusal {
  /** Stable machine code, for the log and for tests. */
  readonly code: "NOT_ABSOLUTE" | "MISSING_DIRECTORY" | "NOT_A_DIRECTORY";
  /** The value as it was read or resolved, quoted back in the sentence. */
  readonly path: string;
}

/** One directory candidate, accepted as an absolute existing directory or refused. */
type DirectoryReading =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly refusal: DirectoryRefusal };

/**
 * The sentences this command shows.
 *
 * Functions rather than templates because every one of them quotes the value it
 * is about; a shared literal would make the reader guess which path was refused.
 */
const MESSAGES = {
  /** The argument was not a path this command can read. */
  badArgument: (): string =>
    "Cannot open a terminal: the argument must be a path string or an object with a string `cwd`.",
  /** A relative or empty value, which cannot be resolved to a directory. */
  notAbsolute: (value: string): string =>
    value === ""
      ? "Cannot open a terminal: no directory was given."
      : `Cannot open a terminal: "${value}" is not an absolute path.`,
  /** An absolute path with nothing at it. */
  missingDirectory: (path: string): string =>
    `Cannot open a terminal: there is no directory at "${path}".`,
  /** An absolute path that exists but is a file or another non-directory. */
  notADirectory: (path: string): string => `Cannot open a terminal: "${path}" is not a directory.`,
  /** Neither a session directory nor a workspace folder is available. */
  noDirectory: (): string =>
    "Cannot open a terminal: no working directory is available. Open a folder, or start a conversation whose working directory the window can read.",
  /** The chosen directory is outside every open workspace folder. */
  outsideWorkspace: (path: string): string =>
    `Opened the terminal in "${path}", which is outside the workspace folder.`,
  /** No folder is open, so the session directory is the only directory there is. */
  noWorkspace: (path: string): string =>
    `No workspace folder is open; opened the terminal in "${path}".`,
  /** A session directory the shell can no longer use; the fallback is the folder. */
  staleSession: (path: string): string =>
    `The session working directory "${path}" is not available; opened the terminal in the workspace folder instead.`,
  /** The editor refused to start a shell process. */
  createFailed: (detail: string): string => `Cannot open a terminal: ${detail}`,
} as const;

/**
 * Read one command argument as a directory request.
 *
 * The palette invokes the command with nothing, a caller may name the directory
 * it wants, and both shapes are accepted: a bare path string, or a request object
 * carrying `cwd`. Anything else is refused rather than coerced, because a
 * directory derived from an unexpected value is a directory nobody named.
 *
 * @param requested whatever the command was invoked with
 * @returns the path to use, no request, or the fact that the argument is unusable
 */
function readRequestedDirectory(
  requested: unknown,
):
  | { readonly kind: "path"; readonly value: string }
  | { readonly kind: "none" }
  | { readonly kind: "bad-argument" } {
  if (requested === undefined || requested === null) return { kind: "none" };

  if (typeof requested === "string") {
    return requested.trim() === "" ? { kind: "none" } : { kind: "path", value: requested };
  }

  if (typeof requested !== "object") return { kind: "bad-argument" };

  const cwd = (requested as { readonly cwd?: unknown }).cwd;

  if (cwd === undefined) return { kind: "none" };
  if (typeof cwd !== "string") return { kind: "bad-argument" };

  return cwd.trim() === "" ? { kind: "none" } : { kind: "path", value: cwd };
}

/**
 * Check one candidate against the directory rules.
 *
 * The absolute-path check comes first because resolving a relative value would
 * answer with the extension host's own working directory, which nobody named.
 *
 * @param candidate the directory path as read
 * @returns the resolved directory, or why it cannot be used
 */
function readDirectory(candidate: string): DirectoryReading {
  const trimmed = candidate.trim();

  if (trimmed === "" || !isAbsolute(trimmed)) {
    return { ok: false, refusal: { code: "NOT_ABSOLUTE", path: trimmed } };
  }

  const absolute = resolve(trimmed);
  let stats: Stats;

  try {
    stats = statSync(absolute);
  } catch {
    return { ok: false, refusal: { code: "MISSING_DIRECTORY", path: absolute } };
  }

  return stats.isDirectory()
    ? { ok: true, path: absolute }
    : { ok: false, refusal: { code: "NOT_A_DIRECTORY", path: absolute } };
}

/**
 * The sentence one refusal is shown with.
 *
 * @param refusal the code and the value it is about
 * @returns one sentence naming the mistake
 */
function refusalMessage(refusal: DirectoryRefusal): string {
  switch (refusal.code) {
    case "NOT_ABSOLUTE":
      return MESSAGES.notAbsolute(refusal.path);
    case "MISSING_DIRECTORY":
      return MESSAGES.missingDirectory(refusal.path);
    case "NOT_A_DIRECTORY":
      return MESSAGES.notADirectory(refusal.path);
  }
}

/**
 * The refusal code one directory reading maps to.
 *
 * @param refusal the directory refusal
 * @returns the command's own code for it
 */
function refusalCodeFor(refusal: DirectoryRefusal): OpenTerminalRefusalCode {
  return refusal.code;
}

/**
 * Read the session's directory through the composition root's seam.
 *
 * A read that throws is a channel whose other end is gone, not a refusal the
 * reader has to answer: the workspace folder is a legitimate answer, so the
 * failure is logged and the fallback continues.
 *
 * @param read the composition root's reader, when it supplied one
 * @param log diagnostic sink
 * @returns the directory, or `null` when the window has none to offer
 */
async function readSessionDirectory(
  read: OpenTerminalCommandDeps["sessionWorkingDirectory"],
  log: ShellLog | undefined,
): Promise<string | null> {
  if (read === undefined) return null;

  try {
    const value: unknown = await read();

    return typeof value === "string" && value.trim() !== "" ? value : null;
  } catch (error) {
    log?.failure("OPEN_TERMINAL_SESSION_DIRECTORY_FAILED", error);

    return null;
  }
}

/**
 * The folders a start directory can come from.
 *
 * A folder with no path is not a directory the window can work in, so it is
 * dropped here rather than resolved to the process directory later.
 *
 * @param folders the window's folder list, as the editor reports it
 * @returns the folders that name a path
 */
function usableFolders(
  folders: readonly TerminalWorkspaceFolderLike[] | undefined,
): readonly TerminalWorkspaceFolderLike[] {
  return (folders ?? []).filter((folder) => folder.uri.fsPath.trim() !== "");
}

/**
 * Whether a directory is inside one of the given workspace folders.
 *
 * Used only to explain where the terminal opened, never to refuse: a
 * conversation's directory can legitimately sit outside the window's folder.
 *
 * @param directory the absolute directory
 * @param folders the folders that name a path
 * @returns whether one folder contains the directory
 */
function isInsideWorkspace(
  directory: string,
  folders: readonly TerminalWorkspaceFolderLike[],
): boolean {
  const target = resolve(directory);

  return folders.some((folder) => {
    const relativePath = relative(resolve(folder.uri.fsPath.trim()), target);

    // An empty relative path is the directory itself. A path that leaves the
    // folder is either `..` or begins with `..<separator>`; a sibling named
    // `..cache` must not be read as an escape.
    return (
      relativePath === "" ||
      (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
    );
  });
}

/**
 * The directory a terminal recorded when it was created.
 *
 * The editor documents `creationOptions` as readable precisely so a consumer can
 * tell which folder a terminal started in. It can be a URI as well as a string,
 * and it is absent for terminals the editor did not start from an options object.
 *
 * @param terminal one open terminal
 * @returns the absolute directory, or `null` when the editor reports none
 */
function recordedDirectory(terminal: TerminalLike): string | null {
  const options: unknown = terminal.creationOptions;

  if (typeof options !== "object" || options === null) return null;

  const cwd = (options as { readonly cwd?: unknown }).cwd;

  if (typeof cwd === "string") return cwd.trim() === "" ? null : cwd;

  if (typeof cwd === "object" && cwd !== null) {
    const fsPath = (cwd as { readonly fsPath?: unknown }).fsPath;

    return typeof fsPath === "string" && fsPath.trim() !== "" ? fsPath : null;
  }

  return null;
}

/**
 * The key two directory spellings are compared by.
 *
 * Windows treats a path's case as insignificant, so a terminal recorded as
 * `C:\Work` and a session reporting `c:\work` are the same directory there. Both
 * sides go through the same normalisation, so the comparison stays one rule.
 *
 * @param directory any absolute directory
 * @returns the comparison key
 */
function directoryKey(directory: string): string {
  const absolute = resolve(directory);

  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

/**
 * The name a terminal opened by this command carries.
 *
 * @param directory the terminal's directory
 * @returns a tab name that says which directory it is
 */
function terminalName(directory: string): string {
  const name = basename(directory);

  return name === "" ? "Haruyuki" : `Haruyuki: ${name}`;
}

/**
 * Find the terminal this command would otherwise have opened.
 *
 * @param terminals the window's open terminals
 * @param directory the desired start directory
 * @param name the tab name this command would give a new terminal
 * @returns the terminal to focus, or `undefined` when none is a duplicate
 */
function findDuplicate(
  terminals: readonly TerminalLike[],
  directory: string,
  name: string,
): TerminalLike | undefined {
  const wanted = directoryKey(directory);

  for (const terminal of terminals) {
    const recorded = recordedDirectory(terminal);

    if (recorded !== null) {
      if (directoryKey(recorded) === wanted) return terminal;

      continue;
    }

    // Only a terminal whose directory the editor does not report is matched by
    // name: a same-named terminal recorded elsewhere is another worktree.
    if (terminal.name === name) return terminal;
  }

  return undefined;
}

/**
 * Describe a thrown value for a message.
 *
 * @param error whatever the editor threw
 * @returns the actionable half, never an empty string
 */
function thrownDetail(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;

  const text = String(error);

  return text === "" || text === "[object Object]" ? "the editor refused to start a shell" : text;
}

/**
 * Build the handler behind the terminal command.
 *
 * @param deps the editor's terminal calls, the session reader, the notification
 *   surface and the log
 * @returns the command handler
 */
export function createOpenTerminalCommand(deps: OpenTerminalCommandDeps): OpenTerminalCommand {
  /**
   * Report one refusal: one log code, one sentence, one outcome.
   *
   * @param code the cause
   * @param directory the value the refusal is about, or `""` for a bad argument
   * @returns the refusal the handler answers with
   */
  function refuse(code: OpenTerminalRefusalCode, directory: string): OpenTerminalOutcome {
    deps.log?.event("OPEN_TERMINAL_REFUSED", { code });

    return { kind: "refused", code, directory };
  }

  return async (requested?: unknown): Promise<OpenTerminalOutcome> => {
    const requestedDirectory = readRequestedDirectory(requested);

    if (requestedDirectory.kind === "bad-argument") {
      deps.notify(MESSAGES.badArgument());

      return refuse("BAD_ARGUMENT", "");
    }

    const folders = usableFolders(deps.workspaceFolders());
    let directory: string;
    let source: OpenTerminalSource;

    if (requestedDirectory.kind === "path") {
      const reading = readDirectory(requestedDirectory.value);

      if (!reading.ok) {
        deps.notify(refusalMessage(reading.refusal));

        return refuse(refusalCodeFor(reading.refusal), reading.refusal.path);
      }

      directory = reading.path;
      source = "argument";
    } else {
      const session = await readSessionDirectory(deps.sessionWorkingDirectory, deps.log);
      const sessionReading = session === null ? null : readDirectory(session);
      const workspaceRoot = folders[0]?.uri.fsPath ?? null;

      if (sessionReading !== null && sessionReading.ok) {
        directory = sessionReading.path;
        source = "session";
      } else if (workspaceRoot === null) {
        deps.notify(MESSAGES.noDirectory());

        return refuse("NO_DIRECTORY", session === null ? "" : session);
      } else {
        const rootReading = readDirectory(workspaceRoot);

        if (!rootReading.ok) {
          deps.notify(refusalMessage(rootReading.refusal));

          return refuse(refusalCodeFor(rootReading.refusal), rootReading.refusal.path);
        }

        directory = rootReading.path;
        source = "workspace";

        // The session directory was named and could not be used. The terminal
        // still opens, but in a directory the reader did not ask for, so the
        // fallback is stated instead of left to be noticed.
        if (sessionReading !== null) {
          deps.log?.event("OPEN_TERMINAL_SESSION_DIRECTORY_UNUSABLE", {
            code: sessionReading.refusal.code,
          });
          deps.notify(MESSAGES.staleSession(sessionReading.refusal.path));
        }
      }
    }

    const name = terminalName(directory);
    const duplicate = findDuplicate(deps.terminals(), directory, name);

    if (duplicate !== undefined) {
      duplicate.show();
      deps.log?.event("OPEN_TERMINAL_FOCUSED", { directory, source });

      return { kind: "opened", directory, source, focused: true };
    }

    let terminal: TerminalLike;

    try {
      terminal = deps.createTerminal({ name, cwd: directory });
    } catch (error) {
      deps.log?.failure("OPEN_TERMINAL_CREATE_FAILED", error);
      deps.notify(MESSAGES.createFailed(thrownDetail(error)));

      return refuse("CREATE_FAILED", directory);
    }

    terminal.show();
    deps.log?.event("OPEN_TERMINAL_CREATED", { directory, source });

    // A directory outside every open folder is still a working directory, so it
    // is explained rather than refused. The sentence names it so the reader can
    // tell where the shell started without inspecting the tab.
    if (!isInsideWorkspace(directory, folders)) {
      deps.notify(
        folders.length === 0
          ? MESSAGES.noWorkspace(directory)
          : MESSAGES.outsideWorkspace(directory),
      );
    }

    return { kind: "opened", directory, source, focused: false };
  };
}
