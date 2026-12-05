/**
 * The memory page's local, UI-only state: what is being edited, which dangerous
 * action is waiting for its second click, one request in flight, and the
 * sentence the last request left behind.
 *
 * ## Why this is a hook and the readings are props
 *
 * The list, the file and the history belong to the host: it owns the adapter,
 * the scope and the re-read. What the page owns is the draft a reader typed, the
 * confirmation it opened, and whether a request is on its way. Keeping that split
 * means a host can re-render with fresh readings without the page rebuilding
 * state it does not own, and this module never starts a read by itself.
 *
 * ## Why one request and one confirmation at a time
 *
 * Deleting and writing both commit to the memory folder's git history, so a
 * second click that issued a second request would be a second commit of the same
 * change. The guards are therefore synchronous: an in-flight flag lives in a ref
 * (a state update is only visible on the next render, which is exactly too late
 * for a double click in one tick), the armed confirmation is replaced by the
 * request it started, and a confirmation that belongs to a file the reader has
 * left is not drawn at all.
 *
 * ## Why the local state carries the identity it belongs to
 *
 * The host may change the selected file, or the home, without remounting the
 * page. A draft typed for one path must not appear under another, and a
 * confirmation opened for one file must not be aimed at the next. Every field
 * therefore remembers the file key it was created under, and a field whose key
 * no longer matches is treated as absent rather than cleared in an effect -- an
 * effect would paint the old value for one frame first.
 *
 * ## Why an accepted answer still asks the host to re-read
 *
 * The ack says the request was accepted, not what the folder now contains. The
 * page prints the ack's own words and calls the matching reload verb, so the
 * drawn file comes from a read rather than from a write's receipt.
 */

import { useRef, useState } from "react";

import { memoryFileSelectionOf, memoryScopeKeyOf } from "./memory-state.js";
import type { MemoryAck, MemoryNotice, MemoryPageInjection } from "./types.js";

/** The two dangerous verbs the page can send. */
export type MemoryWriteKind = "save" | "delete";

/** Separator between the scope key and the selected path inside one file key. */
const FILE_KEY_SEPARATOR = "\u0000";

/** The state before a reader has done anything. */
interface LocalState {
  /** The file identity every field below belongs to. */
  readonly fileKey: string;
  /** The content the reader typed, or `null` when it still matches the file. */
  readonly draft: string | null;
  /** The confirmation that is open, or `null`. */
  readonly armed: MemoryWriteKind | null;
  /** The request that is in flight, or `null`. */
  readonly busy: MemoryWriteKind | null;
  /** The scope key the notice belongs to. */
  readonly noticeScope: string;
  /** The sentence the last request left behind, or `null`. */
  readonly notice: MemoryNotice | null;
}

/** The idle state: no file, no draft, no request, no notice. */
const IDLE: LocalState = {
  fileKey: "",
  draft: null,
  armed: null,
  busy: null,
  noticeScope: "",
  notice: null,
};

/** The fields the page draws, already masked to the current identity. */
interface ScopedState {
  readonly draft: string | null;
  readonly armed: MemoryWriteKind | null;
  readonly busy: MemoryWriteKind | null;
  readonly notice: MemoryNotice | null;
}

/**
 * Read the fields that belong to the current identity.
 *
 * @param state the stored state
 * @param fileKey the identity being drawn
 * @param scopeKey the scope being drawn
 * @returns the fields, with a stale field treated as absent
 */
function scopedStateOf(state: LocalState, fileKey: string, scopeKey: string): ScopedState {
  const sameFile = state.fileKey === fileKey;

  return {
    draft: sameFile ? state.draft : null,
    armed: sameFile ? state.armed : null,
    busy: sameFile ? state.busy : null,
    notice: state.noticeScope === scopeKey ? state.notice : null,
  };
}

/**
 * Apply a patch to the state of one file identity.
 *
 * When the stored identity differs, the fields that belonged to it are dropped
 * rather than carried over; the notice survives, because it is tied to the scope
 * and names the path it was about.
 *
 * @param previous the stored state
 * @param fileKey the identity the patch belongs to
 * @param patch the fields to replace
 * @returns the next state
 */
function patchForFile(
  previous: LocalState,
  fileKey: string,
  patch: Partial<Pick<LocalState, "draft" | "armed" | "busy">>,
): LocalState {
  const base: LocalState =
    previous.fileKey === fileKey
      ? previous
      : { ...IDLE, noticeScope: previous.noticeScope, notice: previous.notice };

  return { ...base, fileKey, ...patch };
}

/**
 * Read a thrown value as text.
 *
 * @param error whatever an injected action rejected with
 * @returns the message, or the value's own spelling
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Build the sentence one settled request leaves behind.
 *
 * @param kind the verb that was sent
 * @param path the file it was sent for
 * @param ack what the host answered
 * @returns the notice
 */
function noticeOf(kind: MemoryWriteKind, path: string, ack: MemoryAck): MemoryNotice {
  if (!ack.ok) {
    return { kind: "action-failed", path, failure: ack.failure };
  }

  return kind === "save"
    ? { kind: "save-accepted", path, committed: ack.committed, commitSha: ack.commitSha }
    : { kind: "delete-accepted", path, committed: ack.committed, commitSha: ack.commitSha };
}

/** What the page body draws for the editing controls. */
export interface MemoryActionsController {
  /**
   * The content the editor shows: the draft when there is one, otherwise the
   * file as read. `null` when no write verb was injected or no file is open.
   */
  readonly draft: string | null;
  /** Whether the draft differs from the file as read. */
  readonly dirty: boolean;
  /** The confirmation that is open for the current file, or `null`. */
  readonly armed: MemoryWriteKind | null;
  /** The request that is in flight for the current file, or `null`. */
  readonly busy: MemoryWriteKind | null;
  /** The sentence the last request left behind, or `null`. */
  readonly notice: MemoryNotice | null;
  /** Whether the host injected write verbs and a file is open. */
  readonly editable: boolean;
  /** Replace the draft with what the reader typed. */
  readonly edit: (content: string) => void;
  /** Drop the draft and show the file as read again. */
  readonly discard: () => void;
  /** Open the second confirmation for one verb. A no-op when one is already open. */
  readonly arm: (kind: MemoryWriteKind) => void;
  /** Close the open confirmation without sending anything. */
  readonly keep: () => void;
  /** Send the armed verb, once. A no-op when nothing is armed or a request is running. */
  readonly confirm: () => void;
  /** Dismiss the notice. */
  readonly dismissNotice: () => void;
}

/**
 * Drive the memory page's editing controls.
 *
 * @param injection the host's injection; only `actions.writes` is used from it
 * @returns the controller the page draws
 */
export function useMemoryActions(injection: MemoryPageInjection): MemoryActionsController {
  const [state, setState] = useState<LocalState>(IDLE);
  const stateRef = useRef(state);
  const inFlight = useRef(false);

  stateRef.current = state;

  const scopeKey = memoryScopeKeyOf(injection.scope);
  const selectedPath = memoryFileSelectionOf(injection.readings.file);
  const fileKey = `${scopeKey}${FILE_KEY_SEPARATOR}${selectedPath ?? ""}`;
  const scoped = scopedStateOf(state, fileKey, scopeKey);
  const readyFile = injection.readings.file.kind === "ready" ? injection.readings.file.file : null;
  const editable = injection.writes !== undefined && readyFile !== null;
  const draft = editable && readyFile !== null ? (scoped.draft ?? readyFile.content) : null;
  const dirty = readyFile !== null && scoped.draft !== null && scoped.draft !== readyFile.content;

  /**
   * Replace the draft with what the reader typed.
   *
   * @param content the editor's new value
   */
  function edit(content: string): void {
    setState((previous) => patchForFile(previous, fileKey, { draft: content }));
  }

  /** Drop the draft and show the file as read again. */
  function discard(): void {
    setState((previous) => patchForFile(previous, fileKey, { draft: null }));
  }

  /**
   * Open the confirmation for one verb.
   *
   * @param kind the verb to confirm
   */
  function arm(kind: MemoryWriteKind): void {
    if (!editable || inFlight.current) {
      return;
    }

    setState((previous) => {
      const current = scopedStateOf(previous, fileKey, scopeKey);

      // One confirmation at a time: a second arming while one is open would
      // replace the sentence the reader is deciding from.
      return current.armed === null ? patchForFile(previous, fileKey, { armed: kind }) : previous;
    });
  }

  /** Close the open confirmation without sending anything. */
  function keep(): void {
    setState((previous) => patchForFile(previous, fileKey, { armed: null }));
  }

  /** Dismiss the notice. */
  function dismissNotice(): void {
    setState((previous) => ({ ...previous, notice: null }));
  }

  /** Send the armed verb, once. */
  function confirm(): void {
    const writes = injection.writes;
    const file = injection.readings.file;

    if (writes === undefined || file.kind !== "ready") {
      return;
    }

    const current = scopedStateOf(stateRef.current, fileKey, scopeKey);

    // A stray or replayed confirmation is not a request.
    if (current.armed === null || inFlight.current) {
      return;
    }

    const kind = current.armed;
    const path = file.file.path;
    const content = current.draft ?? file.file.content;

    // Synchronous, so a second click in the same tick cannot pass the guard.
    inFlight.current = true;
    setState((previous) => patchForFile(previous, fileKey, { armed: null, busy: kind }));

    void (async (): Promise<void> => {
      let ack: MemoryAck;

      try {
        ack =
          kind === "save"
            ? await writes.saveFile({ path, content })
            : await writes.deleteFile({ path });
      } catch (error) {
        ack = { ok: false, failure: { kind: "transport", message: messageOf(error) } };
      }

      inFlight.current = false;

      setState((previous) => {
        // The reader left this file or this scope while the request was out.
        // Its answer is not about what is on screen, so it is dropped.
        if (previous.fileKey !== fileKey) {
          return previous;
        }

        return {
          ...previous,
          busy: null,
          draft: kind === "save" && ack.ok ? null : previous.draft,
          noticeScope: scopeKey,
          notice: noticeOf(kind, path, ack),
        };
      });

      if (!ack.ok) {
        return;
      }

      // The ack is not the new state: the host re-reads and the page draws that.
      if (kind === "save") {
        injection.actions?.reloadFile?.();
      } else {
        injection.actions?.reloadList?.();
      }
    })();
  }

  return {
    draft,
    dirty,
    armed: scoped.armed,
    busy: scoped.busy,
    notice: scoped.notice,
    editable,
    edit,
    discard,
    arm,
    keep,
    confirm,
    dismissNotice,
  };
}
