/**
 * The command's export: an explicit absolute target, the reader's two permissions,
 * the committed export flow and its size read-back.
 *
 * ## Why the target is resolved here
 *
 * The command may name a relative file (`--out notes/topic.md`), and a relative
 * path means nothing without a directory to resolve it against. The only directory
 * this shell can vouch for is the conversation's working directory -- the folder the
 * engine child was started in -- so it is passed in, the target is resolved against
 * it, and every sentence the reader sees afterwards names the resulting absolute
 * path. A window with no such directory refuses a relative target instead of
 * guessing one.
 *
 * ## Why there are two permissions
 *
 * Creating a file and replacing one are different decisions. The first sentence
 * names the absolute target, whether it exists and the exact UTF-8 size; the second
 * is asked only when the target exists and is the replacement decision on its own,
 * with the safe answer as the default. Either refusal writes nothing.
 *
 * ## Why the committed flow does the writing
 *
 * The order -- choose, check the target is absolute, read whether it exists,
 * confirm, write, read the size back, report -- belongs to the export module the
 * page already uses. This module builds the port that narrowly replaces the choice
 * dialog with the target the reader typed, and measures the guard between the
 * confirmation and the write: a pane that re-bound, or a target whose existence
 * changed while a modal was open, must not be written on a reading the reader never
 * confirmed.
 */

import path from "node:path";

import {
  writeTopicExport,
  type TopicPageExportOutcome,
  type TopicPageExportRequest,
  type TopicPageSaveFile,
  type TopicPageSaveRequest,
} from "./topic-page-export.js";

/** The three facts a confirmation names, in both sentences. */
export interface TopicCommandConfirmRequest {
  /** The absolute target, already resolved. */
  readonly path: string;
  /** The UTF-8 size of the complete text. */
  readonly bytes: number;
  /** True when the write would replace a file that is already there. */
  readonly overwritten: boolean;
}

/** What resolving the reader's `--out` value came to. */
export type TopicExportTargetReading =
  { readonly ok: true; readonly target: string } | { readonly ok: false; readonly reason: string };

/** The refusal for a named target that is empty. */
const EMPTY_TARGET = "no file was named, so nothing was written.";

/** The refusal for a relative target in a window with no working directory. */
const NO_WORKING_DIRECTORY =
  "this window has no confirmed working directory, so the relative target cannot be resolved; nothing was written.";

/**
 * Resolve the reader's `--out` value against the conversation's working directory.
 *
 * An absolute path is taken as it stands (normalised, so the receipt and the
 * confirmation agree on one spelling). A relative one is resolved against the
 * trusted directory when there is one, and refused with the reason when there is
 * not -- resolving it against the process directory would write somewhere nobody
 * named.
 *
 * @param raw what the reader typed
 * @param workingDirectory the conversation's directory, or `null`
 * @returns the absolute target, or the refusal sentence
 */
export function resolveTopicExportTarget(
  raw: string,
  workingDirectory: string | null,
): TopicExportTargetReading {
  const trimmed = raw.trim();

  if (trimmed === "") return { ok: false, reason: EMPTY_TARGET };

  if (path.isAbsolute(trimmed)) return { ok: true, target: path.resolve(trimmed) };

  if (workingDirectory === null || workingDirectory.trim() === "") {
    return { ok: false, reason: `${NO_WORKING_DIRECTORY} ${trimmed}` };
  }

  return { ok: true, target: path.resolve(workingDirectory, trimmed) };
}

/** What one explicit-target export needs from the shell. */
export interface TopicExplicitSaveOptions {
  /** The absolute target the reader named. */
  readonly target: string;
  /** Ask the write permission; `true` means write it. */
  readonly confirm: (request: TopicCommandConfirmRequest) => Promise<boolean>;
  /** Ask the replacement permission; `true` means replace it. */
  readonly confirmReplace: (request: TopicCommandConfirmRequest) => Promise<boolean>;
  readonly exists: (target: string) => Promise<boolean>;
  readonly write: (target: string, text: string) => Promise<number>;
  readonly report?: (request: {
    readonly path: string;
    readonly bytes: number;
  }) => Promise<unknown>;
  /**
   * Run immediately before the first byte: answers a sentence when the fact the
   * write was confirmed against moved.
   */
  readonly guard?: () => string | null;
}

/** The port the committed flow drives, plus the sentence its own guard produced. */
export interface TopicExplicitSaveFile extends TopicPageSaveFile {
  /**
   * Why the port refused, when it did.
   *
   * The committed flow reports its own sentence for a throwing write, so the caller
   * asks here for the reason the port actually threw: a claim that moved is not a
   * size mismatch, and the reader must not be told it was.
   */
  refusal(): string | null;
}

/**
 * Build the save-file port over an explicit target.
 *
 * `choose` answers the target and shows no dialog: the reader already named the
 * file, and a second picker would silently override what they typed. Everything
 * else is the committed flow's own order.
 *
 * @param options the target, the two permissions, the file calls and the guard
 * @returns the port and its recorded refusal
 */
export function createExplicitTargetSaveFile(
  options: TopicExplicitSaveOptions,
): TopicExplicitSaveFile {
  let refusal: string | null = null;
  let existedAtConfirm = false;

  return {
    async choose(): Promise<string> {
      return options.target;
    },

    exists: options.exists,

    async confirm(request: TopicPageSaveRequest): Promise<boolean> {
      existedAtConfirm = request.overwritten;

      const allowed = await options.confirm({
        path: request.path,
        bytes: request.bytes,
        overwritten: request.overwritten,
      });

      if (!allowed) return false;

      if (!request.overwritten) return true;

      return options.confirmReplace({
        path: request.path,
        bytes: request.bytes,
        overwritten: true,
      });
    },

    async write(target: string, text: string): Promise<number> {
      const moved = options.guard?.() ?? null;

      if (moved !== null) {
        refusal = moved;

        throw new Error(moved);
      }

      const existsNow = await options.exists(target);

      if (existsNow !== existedAtConfirm) {
        refusal = existsNow
          ? "a file appeared at that target while the reader was confirming, so nothing was written."
          : "the file the reader agreed to replace is gone, so nothing was written.";

        throw new Error(refusal);
      }

      return options.write(target, text);
    },

    ...(options.report === undefined ? {} : { report: options.report }),

    refusal(): string | null {
      return refusal;
    },
  };
}

/**
 * Write one rebuilt text through the committed flow, keeping the port's reason.
 *
 * @param saveFile the port built for this target
 * @param request the text and the facts its suggested name uses
 * @returns the receipt, the dismissal, or the sentence that explains the failure
 */
export async function writeCommandTopicExport(
  saveFile: TopicExplicitSaveFile,
  request: TopicPageExportRequest,
): Promise<TopicPageExportOutcome> {
  const outcome = await writeTopicExport(saveFile, request);
  const refusal = saveFile.refusal();

  return outcome.kind === "failed" && refusal !== null
    ? { kind: "failed", message: refusal }
    : outcome;
}

/* ------------------------------------------------------------------------- */
/* The VS Code adapter                                                       */
/* ------------------------------------------------------------------------- */

/** The button labels the two modal confirmations offer. */
const WRITE_BUTTON = "Write";
const REPLACE_BUTTON = "Replace";

/** The module name, kept in one constant so a test never resolves it. */
const VSCODE_MODULE = "vscode";

/**
 * Build the explicit-target port over the editor's own modals and file calls.
 *
 * The write, the existence check and the report are the committed adapter's, so
 * the bytes and the size read-back are the same code the page's export runs; only
 * the two permissions and the choice dialog differ, because the target is already
 * known.
 *
 * @param target the absolute target the command named
 * @param guard the check that runs immediately before the write
 * @returns the port the committed flow drives
 */
export function createVscodeExplicitTargetSaveFile(
  target: string,
  guard: () => string | null,
): TopicExplicitSaveFile {
  /**
   * Resolve one `vscode` module, whichever shape its loader answers.
   *
   * @returns the editor API
   */
  async function api(): Promise<typeof import("vscode")> {
    const loaded = (await import(/* @vite-ignore */ VSCODE_MODULE)) as typeof import("vscode") & {
      readonly default?: typeof import("vscode");
    };

    return loaded.default ?? loaded;
  }

  /** Ask one modal question and report whether the reader answered yes. */
  async function ask(sentence: string, button: string): Promise<boolean> {
    const vscode = await api();
    const answer = await vscode.window.showWarningMessage(sentence, { modal: true }, button);

    return answer === button;
  }

  const size = (bytes: number): string => bytes.toLocaleString("en-US");

  return createExplicitTargetSaveFile({
    target,
    confirm: async (request) =>
      ask(
        request.overwritten
          ? `Write ${size(request.bytes)} bytes to ${request.path}? That file already exists and will be replaced.`
          : `Write ${size(request.bytes)} bytes to ${request.path}?`,
        WRITE_BUTTON,
      ),
    confirmReplace: async (request) =>
      ask(
        `${request.path} already exists and its current contents would be lost. Replace it with ${size(
          request.bytes,
        )} bytes?`,
        REPLACE_BUTTON,
      ),
    exists: async (file) => {
      const vscode = await api();

      try {
        await vscode.workspace.fs.stat(vscode.Uri.file(file));

        return true;
      } catch {
        return false;
      }
    },
    write: async (file, text) => {
      const vscode = await api();
      const uri = vscode.Uri.file(file);

      await vscode.workspace.fs.writeFile(uri, Buffer.from(text, "utf8"));

      return (await vscode.workspace.fs.stat(uri)).size;
    },
    report: async (request) => {
      const vscode = await api();

      await vscode.window.showInformationMessage(
        `Wrote ${size(request.bytes)} bytes to ${request.path}.`,
      );
    },
    guard,
  });
}
