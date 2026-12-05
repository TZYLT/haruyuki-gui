/**
 * The topic export's file flow for the VS Code shell: the target, the
 * confirmation that names it, the write, and the size read-back.
 *
 * The panel link owns attribution -- which conversation's rebuild is being
 * written -- and this module owns the order of the platform calls. Keeping the
 * two apart is what lets the flow be tested without a panel and the panel be
 * tested without a filesystem.
 *
 * ## What the confirmation must say
 *
 * Before anything is written, the reader is told the absolute target, whether
 * that target already exists (so the write replaces a file), and the byte count.
 * A dismissed dialog, a declined confirmation, or a target that is not absolute
 * writes nothing and answers `cancelled` / `failed`.
 *
 * ## What a write reports
 *
 * The byte count is measured from the UTF-8 encoding of the text, never from a
 * character count, and the file's size is read back after the write. A size that
 * differs is a failure naming both numbers, not a success; nothing is deleted on
 * a failure, so the reader is told the real state of the target.
 */

import os from "node:os";
import path from "node:path";

/** Longest title slug the suggested file name carries. */
const EXPORT_SLUG_MAX_CHARS = 48;

/** The extension an exported topic carries. */
const EXPORT_EXTENSION = "md";

/** The export produced no file because the write did not match its report. */
const EXPORT_MISMATCH = "the written file's size does not match the complete text";

/** The export's chosen target is not a usable absolute path. */
const EXPORT_RELATIVE = "the chosen target is not an absolute path, so nothing was written";

/** One file the reader chose for an export, with the bytes that will go in it. */
export interface TopicPageSaveRequest {
  /** The absolute target the reader chose. */
  readonly path: string;
  /** UTF-8 bytes the complete text occupies. */
  readonly bytes: number;
  /** True when the target already exists and the write would replace it. */
  readonly overwritten: boolean;
}

/**
 * The host's file write for one export.
 *
 * A host that cannot write a file omits the port, and the page then draws no
 * export control.
 */
export interface TopicPageSaveFile {
  /** Show the native save dialog; `null` means the reader dismissed it. */
  choose(defaultName: string): Promise<string | null>;
  /** Whether the target exists, so the confirmation can say it will be replaced. */
  exists(path: string): Promise<boolean>;
  /** Ask the reader to allow the write; `true` means write it. */
  confirm(request: TopicPageSaveRequest): Promise<boolean>;
  /** Write the text as UTF-8 and answer the file's size after the write. */
  write(path: string, text: string): Promise<number>;
  /** Best-effort post-write notice; a throw or absence never changes the receipt. */
  report?(request: { readonly path: string; readonly bytes: number }): Promise<unknown>;
}

/** The three facts an export needs: the text and the two name components. */
export interface TopicPageExportRequest {
  readonly completeText: string;
  readonly title: string;
  readonly markerNumber: number;
}

/** What one export settled to. */
export type TopicPageExportOutcome =
  | {
      readonly kind: "written";
      readonly path: string;
      readonly bytes: number;
      readonly overwritten: boolean;
    }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly message: string };

/** The suggested file name: `topic-<n>-<title>.md`, with no directory part. */
function exportFileName(request: TopicPageExportRequest): string {
  const slug = request.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, EXPORT_SLUG_MAX_CHARS)
    .replace(/-+$/g, "");

  return `topic-${String(request.markerNumber)}-${slug === "" ? "topic" : slug}.${EXPORT_EXTENSION}`;
}

/**
 * Write one rebuilt text to a file the reader chooses.
 *
 * @param saveFile the host's platform calls
 * @param request the text and the facts its suggested name uses
 * @returns the receipt, a dismissal, or the sentence explaining a real failure
 */
export async function writeTopicExport(
  saveFile: TopicPageSaveFile,
  request: TopicPageExportRequest,
): Promise<TopicPageExportOutcome> {
  const bytes = Buffer.byteLength(request.completeText, "utf8");

  let chosen: string | null;

  try {
    chosen = await saveFile.choose(exportFileName(request));
  } catch {
    return { kind: "failed", message: "the save dialog could not be shown" };
  }

  if (chosen === null) return { kind: "cancelled" };

  if (!path.isAbsolute(chosen)) {
    return { kind: "failed", message: EXPORT_RELATIVE };
  }

  const target = path.resolve(chosen);

  let overwritten: boolean;

  try {
    overwritten = await saveFile.exists(target);
  } catch {
    return { kind: "failed", message: EXPORT_RELATIVE };
  }

  let allowed: boolean;

  try {
    allowed = await saveFile.confirm({ path: target, bytes, overwritten });
  } catch {
    return { kind: "cancelled" };
  }

  if (!allowed) return { kind: "cancelled" };

  let written: number;

  try {
    written = await saveFile.write(target, request.completeText);
  } catch {
    return { kind: "failed", message: EXPORT_MISMATCH };
  }

  if (written !== bytes) {
    return {
      kind: "failed",
      message: `${EXPORT_MISMATCH}: the file holds ${String(written)} bytes, the text is ${String(bytes)}.`,
    };
  }

  if (saveFile.report !== undefined) {
    try {
      await saveFile.report({ path: target, bytes: written });
    } catch {
      // A notice that cannot be shown does not change what is on disk.
    }
  }

  return { kind: "written", path: target, bytes: written, overwritten };
}

/* ------------------------------------------------------------------------- */
/* The VS Code adapter                                                       */
/* ------------------------------------------------------------------------- */

/** The button label the modal confirmation offers when the reader may write. */
const WRITE_BUTTON = "Write";

/**
 * The module name, kept in one constant so a test process that never calls the
 * adapter never tries to resolve it.
 */
const VSCODE_MODULE = "vscode";

/**
 * Build the export's file write over the editor's own dialogs and filesystem.
 *
 * The module is loaded on first use and not at import time: a unit test drives
 * {@link writeTopicExport} with its own ports, and only a running extension host
 * has a `vscode` module to load.
 *
 * @returns the save-file port the panel link drives for an export
 */
export function createVscodeTopicSaveFile(): TopicPageSaveFile {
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

  return {
    async choose(defaultName: string): Promise<string | null> {
      const vscode = await api();
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
      const base = folder ?? vscode.Uri.file(os.homedir());
      const picked = await vscode.window.showSaveDialog({
        saveLabel: "Export topic",
        defaultUri: vscode.Uri.joinPath(base, defaultName),
        filters: { Markdown: ["md"] },
      });

      return picked === undefined ? null : picked.fsPath;
    },

    async exists(target: string): Promise<boolean> {
      const vscode = await api();

      try {
        await vscode.workspace.fs.stat(vscode.Uri.file(target));

        return true;
      } catch {
        return false;
      }
    },

    async confirm(request: TopicPageSaveRequest): Promise<boolean> {
      const vscode = await api();
      const size = request.bytes.toLocaleString("en-US");
      const sentence = request.overwritten
        ? `Write ${size} bytes to ${request.path}? That file already exists and will be replaced.`
        : `Write ${size} bytes to ${request.path}?`;
      const answer = await vscode.window.showWarningMessage(
        sentence,
        { modal: true },
        WRITE_BUTTON,
      );

      return answer === WRITE_BUTTON;
    },

    async write(target: string, text: string): Promise<number> {
      const vscode = await api();
      const uri = vscode.Uri.file(target);

      await vscode.workspace.fs.writeFile(uri, Buffer.from(text, "utf8"));

      return (await vscode.workspace.fs.stat(uri)).size;
    },

    async report(request): Promise<void> {
      const vscode = await api();

      await vscode.window.showInformationMessage(
        `Wrote ${request.bytes.toLocaleString("en-US")} bytes to ${request.path}.`,
      );
    },
  };
}
