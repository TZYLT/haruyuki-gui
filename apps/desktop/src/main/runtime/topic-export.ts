/**
 * Exporting one rebuilt topic text to a file: the save target, the confirmation
 * that names what will be written where, the write, and the read-back.
 *
 * ## Why the write lives in the host
 *
 * The data plane assembles the complete text and measures it; deciding where the
 * bytes go is a host action. The renderer never receives a file path to write,
 * and no renderer string is trusted as the file's content: this flow is handed
 * the complete text the data plane rebuilt for the verified claim, so the bytes
 * in the file and the bytes the confirmation named are the same assembly.
 *
 * ## What the confirmation must say
 *
 * Before anything is written the reader is told three facts in one sentence: the
 * absolute target, whether that target already exists (so the write replaces a
 * file), and the byte count. A cancelled dialog, a cancelled confirmation, or a
 * target that is not absolute writes nothing and answers `cancelled` /
 * `invalid-target`.
 *
 * ## What a write reports
 *
 * The byte count is measured from the UTF-8 encoding of the text, never from a
 * character count, and the file is re-stated after the write: the flow reads the
 * size back and reports the actual bytes on disk. A size that differs from what
 * was written is a failure that names both numbers rather than a success, and no
 * file is deleted on a failure -- the reader is told the real state of the
 * target instead.
 *
 * ## Electron is loaded lazily
 *
 * The pure flow takes its dialogs and file calls as ports, so its tests need no
 * Electron. The desktop adapter that supplies the real ones imports `electron`
 * on first use, which keeps this module loadable (and testable) in a process
 * that has no application instance.
 */

import { access, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/** Longest file-name slug built from a topic title. */
const TOPIC_EXPORT_SLUG_MAX_CHARS = 48;

/** The extension the exported file carries. */
const TOPIC_EXPORT_EXTENSION = "md";

/** Why an export wrote nothing. */
export const TOPIC_EXPORT_FAILURE_CODES = [
  /** The save dialog or the confirmation was dismissed. */
  "cancelled",
  /** The chosen target is not a usable absolute path. */
  "invalid-target",
  /** The write or its read-back did not produce the stated bytes. */
  "write-failed",
  /**
   * The claim or the target moved after the reader confirmed; nothing was written.
   *
   * A confirmed write is only the same write if the conversation it was read from
   * and the target it named still are: a pane that re-bound, or a file that
   * appeared or vanished while a dialog was open, would otherwise be written on a
   * reading the reader never saw.
   */
  "stale",
] as const;

/** One export failure code. */
export type TopicExportFailureCode = (typeof TOPIC_EXPORT_FAILURE_CODES)[number];

/** What the exporter needs: the complete text and the facts the file name uses. */
export interface TopicExportRequest {
  /** The data plane's complete text; written verbatim, no trailing newline added. */
  readonly completeText: string;
  /** The marker's title, used only for the suggested file name. */
  readonly title: string;
  /** `#n`, used only for the suggested file name. */
  readonly markerNumber: number;
  /** The conversation the topic belongs to, for the diagnostic sink only. */
  readonly conversationId: string;
  /**
   * An absolute target named before the flow started, instead of a save dialog.
   *
   * Present when a command names the file (`--out <path>`): the flow then skips
   * the choice dialog but keeps every other step -- the existence fact, the
   * native confirmations, the guard, the write and the size read-back. Absent is
   * the page's ordinary export, where the save dialog picks the file.
   */
  readonly target?: string;
  /**
   * Re-checked immediately before the write, whatever the reader confirmed.
   *
   * Answers a sentence when the fact the write was confirmed against has moved
   * (the pane re-bound, the conversation changed); `null` means nothing moved.
   * The flow runs it after the dialogs and before the first byte is written, so a
   * confirmed write cannot land on a conversation the reader has left.
   */
  readonly guard?: () => string | null;
}

/** One finished export: the absolute path and the bytes that are on disk. */
export interface TopicExportReceipt {
  readonly ok: true;
  readonly path: string;
  readonly bytes: number;
  /** True when the target existed before this write and was replaced. */
  readonly overwritten: boolean;
}

/** One failed export: nothing was written, or the write did not match its report. */
export interface TopicExportFailure {
  readonly ok: false;
  readonly code: TopicExportFailureCode;
  /** English sentence, for the reader; never translated in this module. */
  readonly detail: string;
}

/** The export's answer. */
export type TopicExportOutcome = TopicExportReceipt | TopicExportFailure;

/** One save-dialog request, as the flow asks for it. */
export interface TopicExportSaveOptions {
  readonly title: string;
  readonly defaultPath: string;
  readonly filters: readonly { readonly name: string; readonly extensions: readonly string[] }[];
}

/** The save dialog's answer. */
export interface TopicExportSaveResult {
  readonly canceled: boolean;
  readonly filePath?: string | null;
}

/** One confirmation, as the flow asks for it. */
export interface TopicExportConfirmOptions {
  readonly type: "warning";
  readonly title: string;
  /** The one sentence naming target, overwrite and byte count. */
  readonly message: string;
  readonly buttons: readonly string[];
  readonly defaultId: number;
  readonly cancelId: number;
}

/** The confirmation's answer: `0` is the write button. */
export interface TopicExportConfirmResult {
  readonly response: number;
}

/** One post-write report, as the flow asks for it. */
export interface TopicExportReportOptions {
  readonly type: "info";
  readonly title: string;
  readonly message: string;
  readonly buttons: readonly string[];
}

/** The prose the flow shows; a shell may translate it by supplying its own. */
export interface TopicExportLabels {
  readonly saveTitle: string;
  readonly filterName: string;
  readonly createMessage: (target: string, bytes: number) => string;
  readonly overwriteMessage: (target: string, bytes: number) => string;
  /** The second, replacement-specific permission an existing target needs. */
  readonly replaceMessage: (target: string, bytes: number) => string;
  readonly writeButton: string;
  /** The button that allows replacing an existing file. */
  readonly replaceButton: string;
  readonly cancelButton: string;
  readonly reportTitle: string;
  readonly reportMessage: (target: string, bytes: number) => string;
  readonly failureTitle: string;
  readonly failureMessage: (detail: string) => string;
}

/** The default English prose. */
export const TOPIC_EXPORT_LABELS: TopicExportLabels = {
  saveTitle: "Export topic",
  filterName: "Markdown",
  createMessage: (target, bytes) => `Write ${bytes.toLocaleString("en-US")} bytes to ${target}?`,
  overwriteMessage: (target, bytes) =>
    `Write ${bytes.toLocaleString("en-US")} bytes to ${target}? That file already exists and will be replaced.`,
  replaceMessage: (target, bytes) =>
    `${target} already exists and its current contents would be lost. Replace it with ${bytes.toLocaleString("en-US")} bytes?`,
  writeButton: "Write",
  replaceButton: "Replace",
  cancelButton: "Cancel",
  reportTitle: "Topic exported",
  reportMessage: (target, bytes) => `Wrote ${bytes.toLocaleString("en-US")} bytes to ${target}.`,
  failureTitle: "Topic not exported",
  failureMessage: (detail) => `The topic was not written: ${detail}`,
};

/** Everything the flow reaches outside itself, injected so tests need no Electron. */
export interface TopicExportDeps {
  readonly showSaveDialog: (options: TopicExportSaveOptions) => Promise<TopicExportSaveResult>;
  readonly confirm: (options: TopicExportConfirmOptions) => Promise<TopicExportConfirmResult>;
  readonly exists: (target: string) => Promise<boolean>;
  readonly write: (target: string, data: Buffer) => Promise<void>;
  readonly sizeOf: (target: string) => Promise<number | null>;
  /** Best-effort post-write notice; a throw or absence never changes the receipt. */
  readonly report?: (options: TopicExportReportOptions) => Promise<unknown>;
  readonly labels?: TopicExportLabels;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The one action a route drives. */
export type TopicExporter = (request: TopicExportRequest) => Promise<TopicExportOutcome>;

/* ------------------------------------------------------------------------- */
/* The suggested file name                                                   */
/* ------------------------------------------------------------------------- */

/** A file-name slug: lowercase ASCII words joined by hyphens. */
function slugOf(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, TOPIC_EXPORT_SLUG_MAX_CHARS)
    .replace(/-+$/g, "");

  return slug === "" ? "topic" : slug;
}

/**
 * The suggested file name for one export: `topic-<n>-<title>.md`.
 *
 * The number is the marker's write-order number, so two exports of the same
 * title in one conversation cannot silently overwrite each other by default.
 *
 * @param request the export's facts
 * @returns a file name with no directory part
 */
export function topicExportFileName(request: TopicExportRequest): string {
  return `topic-${request.markerNumber}-${slugOf(request.title)}.${TOPIC_EXPORT_EXTENSION}`;
}

/* ------------------------------------------------------------------------- */
/* The flow                                                                  */
/* ------------------------------------------------------------------------- */

/** One failure value. */
function failure(code: TopicExportFailureCode, detail: string): TopicExportFailure {
  return { ok: false, code, detail };
}

/**
 * Build the export flow over the injected ports.
 *
 * @param deps the dialogs and the file calls
 * @returns the action a route drives
 */
export function createTopicExporter(deps: TopicExportDeps): TopicExporter {
  const labels = deps.labels ?? TOPIC_EXPORT_LABELS;
  const log = deps.log ?? ((): void => undefined);

  /**
   * The last steps of every export, whatever chose the target: re-check the fact
   * the reader confirmed against, write, read the size back, report.
   *
   * The guard runs first and the target's existence is re-read second, both after
   * the dialogs and before the write. A pane that re-bound or a file that appeared
   * or vanished while a dialog was open is not the write the reader agreed to, and
   * announcing that state is the only honest answer: nothing is deleted, nothing
   * is truncated, and the reader is told what actually happened.
   *
   * @param request the export being written
   * @param target the resolved absolute path
   * @param existedBefore whether the target existed when the reader confirmed
   * @param bytes the UTF-8 size of the text
   * @param overwritten whether this write replaces a file
   * @returns the receipt, or the classified failure
   */
  async function writeChecked(
    request: TopicExportRequest,
    target: string,
    existedBefore: boolean,
    bytes: number,
    overwritten: boolean,
  ): Promise<TopicExportOutcome> {
    const moved = request.guard === undefined ? null : request.guard();

    if (moved !== null) {
      log("topic.export.stale");

      return failure("stale", moved);
    }

    let existsNow: boolean;

    try {
      existsNow = await deps.exists(target);
    } catch {
      log("topic.export.target-unreadable");

      return failure(
        "invalid-target",
        "The chosen target could not be inspected, so nothing was written.",
      );
    }

    if (existsNow !== existedBefore) {
      log("topic.export.target-changed");

      return failure(
        "stale",
        existedBefore
          ? "The file the reader agreed to replace is gone, so nothing was written."
          : "A file appeared at that target while the reader was confirming, so nothing was written.",
      );
    }

    try {
      await deps.write(target, Buffer.from(request.completeText, "utf8"));
    } catch (error) {
      log("topic.export.write-failed");

      return failure("write-failed", `The write failed: ${messageOf(error)}.`);
    }

    let written: number | null;

    try {
      written = await deps.sizeOf(target);
    } catch {
      written = null;
    }

    if (written !== bytes) {
      log("topic.export.readback-mismatch");

      return failure(
        "write-failed",
        written === null
          ? `The file was written but its size could not be read back; ${bytes} bytes were requested.`
          : `The file holds ${written} bytes after a ${bytes}-byte write.`,
      );
    }

    if (deps.report !== undefined) {
      try {
        await deps.report({
          type: "info",
          title: labels.reportTitle,
          message: labels.reportMessage(target, written),
          buttons: ["OK"],
        });
      } catch {
        // A notice that cannot be shown does not change what is on disk.
      }
    }

    log("topic.export.written", { bytes });

    return { ok: true, path: target, bytes: written, overwritten };
  }

  /**
   * Ask one confirmation, or answer nothing when it could not be shown.
   *
   * @param options the confirmation
   * @returns its answer, or `null` when showing it failed
   */
  async function ask(options: TopicExportConfirmOptions): Promise<TopicExportConfirmResult | null> {
    try {
      return await deps.confirm(options);
    } catch {
      log("topic.export.confirm-failed");

      return null;
    }
  }

  /**
   * Write to a target the command named, without the choice dialog.
   *
   * The reader is asked twice at most, and the two questions are two permissions:
   * the first allows the write and names the absolute target, whether it exists
   * and the exact byte count; the second is asked only when the target exists and
   * is the replacement permission on its own. Either refusal writes nothing.
   *
   * The target must be absolute. A relative one is refused instead of resolved,
   * because resolving it here would guess a base directory the reader never named.
   *
   * @param request the export being written
   * @param named the target the command named
   * @param bytes the UTF-8 size of the text
   * @returns the receipt, or the classified failure
   */
  async function toNamedTarget(
    request: TopicExportRequest,
    named: string,
    bytes: number,
  ): Promise<TopicExportOutcome> {
    if (named.trim() === "") {
      log("topic.export.no-target");

      return failure("invalid-target", "No target was named, so nothing was written.");
    }

    if (!path.isAbsolute(named)) {
      log("topic.export.relative-target");

      return failure(
        "invalid-target",
        "The named target is not an absolute path, so nothing was written.",
      );
    }

    const target = path.resolve(named);

    let overwritten: boolean;

    try {
      overwritten = await deps.exists(target);
    } catch {
      log("topic.export.target-unreadable");

      return failure(
        "invalid-target",
        "The chosen target could not be inspected, so nothing was written.",
      );
    }

    const written = await ask({
      type: "warning",
      title: labels.saveTitle,
      message: overwritten
        ? labels.overwriteMessage(target, bytes)
        : labels.createMessage(target, bytes),
      buttons: [labels.writeButton, labels.cancelButton],
      // Replacing a file is the destructive arm, so the safe button is the default
      // one there; a new file defaults to writing it.
      defaultId: overwritten ? 1 : 0,
      cancelId: 1,
    });

    if (written === null) {
      return failure("cancelled", "The confirmation could not be shown, so nothing was written.");
    }

    if (written.response !== 0) {
      log("topic.export.declined");

      return failure("cancelled", "The reader declined the write.");
    }

    if (overwritten) {
      const replaced = await ask({
        type: "warning",
        title: labels.saveTitle,
        message: labels.replaceMessage(target, bytes),
        buttons: [labels.replaceButton, labels.cancelButton],
        // The file already exists, so the safe answer is to keep it.
        defaultId: 1,
        cancelId: 1,
      });

      if (replaced === null) {
        return failure(
          "cancelled",
          "The replacement confirmation could not be shown, so nothing was written.",
        );
      }

      if (replaced.response !== 0) {
        log("topic.export.replace-declined");

        return failure("cancelled", "The reader declined to replace the existing file.");
      }
    }

    return writeChecked(request, target, overwritten, bytes, overwritten);
  }

  /**
   * The page's arm: the save dialog chooses the target, then one confirmation.
   *
   * @param request the export being written
   * @param bytes the UTF-8 size of the text
   * @returns the receipt, or the classified failure
   */
  async function toChosenTarget(
    request: TopicExportRequest,
    bytes: number,
  ): Promise<TopicExportOutcome> {
    let picked: TopicExportSaveResult;

    try {
      picked = await deps.showSaveDialog({
        title: labels.saveTitle,
        defaultPath: topicExportFileName(request),
        filters: [{ name: labels.filterName, extensions: [TOPIC_EXPORT_EXTENSION] }],
      });
    } catch {
      log("topic.export.save-dialog-failed");

      return failure("cancelled", "The save dialog could not be shown.");
    }

    if (picked.canceled) {
      log("topic.export.cancelled");

      return failure("cancelled", "The reader cancelled before choosing a file.");
    }

    const chosen = picked.filePath;

    if (typeof chosen !== "string" || chosen.trim() === "") {
      log("topic.export.no-target");

      return failure("invalid-target", "The save dialog returned no path to write.");
    }

    if (!path.isAbsolute(chosen)) {
      log("topic.export.relative-target");

      return failure(
        "invalid-target",
        "The chosen target is not an absolute path, so nothing was written.",
      );
    }

    const target = path.resolve(chosen);

    let overwritten: boolean;

    try {
      overwritten = await deps.exists(target);
    } catch {
      log("topic.export.target-unreadable");

      return failure(
        "invalid-target",
        "The chosen target could not be inspected, so nothing was written.",
      );
    }

    const answer = await ask({
      type: "warning",
      title: labels.saveTitle,
      message: overwritten
        ? labels.overwriteMessage(target, bytes)
        : labels.createMessage(target, bytes),
      buttons: [labels.writeButton, labels.cancelButton],
      // Replacing a file is the destructive arm, so the safe button is the default
      // one there; a new file defaults to writing it.
      defaultId: overwritten ? 1 : 0,
      cancelId: 1,
    });

    if (answer === null) {
      return failure("cancelled", "The confirmation could not be shown, so nothing was written.");
    }

    if (answer.response !== 0) {
      log("topic.export.declined");

      return failure("cancelled", "The reader declined the write.");
    }

    return writeChecked(request, target, overwritten, bytes, overwritten);
  }

  return async (request) => {
    const bytes = Buffer.byteLength(request.completeText, "utf8");
    const named = request.target;

    return named === undefined
      ? toChosenTarget(request, bytes)
      : toNamedTarget(request, named, bytes);
  };
}

/** The message of a thrown value, without letting a bad one throw again. */
function messageOf(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "unknown error";
  }
}

/* ------------------------------------------------------------------------- */
/* The desktop adapter                                                       */
/* ------------------------------------------------------------------------- */

/** The slice of Electron's dialog module this flow uses. */
interface ElectronDialog {
  showSaveDialog(options: unknown): Promise<{ canceled: boolean; filePath?: string }>;
  showMessageBox(options: unknown): Promise<{ response: number }>;
}

/** What `import("electron")` resolves to in this build; both shapes are accepted. */
type ElectronNamespace = { readonly dialog?: ElectronDialog } & {
  readonly default?: { readonly dialog?: ElectronDialog };
};

/** Whether a target exists, through the same filesystem the write will use. */
async function fileExists(target: string): Promise<boolean> {
  try {
    await access(target);

    return true;
  } catch {
    return false;
  }
}

/** The target's size in bytes, or `null` when it cannot be read. */
async function fileSize(target: string): Promise<number | null> {
  try {
    return (await stat(target)).size;
  } catch {
    return null;
  }
}

/**
 * Build the desktop's exporter over Electron's real dialogs and Node's fs.
 *
 * The adapter is resolved on first use and cached: a panel that never exports
 * never loads `electron`, which keeps a test process and a headless start free
 * of an application-only module.
 *
 * @returns the action the topic show route drives for an export
 */
export function createDesktopTopicExporter(): TopicExporter {
  let built: TopicExporter | null = null;

  return async (request) => {
    if (built === null) {
      const namespace = (await import("electron")) as unknown as ElectronNamespace;
      const dialogs = namespace.dialog ?? namespace.default?.dialog;

      if (dialogs === undefined) {
        return failure("write-failed", "This build has no Electron dialogs to confirm an export.");
      }

      built = createTopicExporter({
        showSaveDialog: (options) => dialogs.showSaveDialog(options),
        confirm: (options) => dialogs.showMessageBox(options),
        exists: fileExists,
        write: (target, data) => writeFile(target, data),
        sizeOf: fileSize,
        report: (options) => dialogs.showMessageBox(options),
      });
    }

    return built(request);
  };
}
