/**
 * The selection, the two reads behind it and the two drawing choices, for the
 * memory page's version panel.
 *
 * ## Why the reads are started here rather than by a host
 *
 * A version exists only for the row a reader selected, so the selection is page
 * state rather than host state. The hook starts one `fileAtRef` read and one
 * `commitDiff` read per selection, keeps each one's loading/answer/failure
 * separately -- so retrying the diff does not re-read the content -- and drops a
 * settled answer whose selection or scope is no longer on screen.
 *
 * ## Why a stale answer is dropped by the key, not by a ref flag
 *
 * A host may switch the agent, the connection or the file while a read is in
 * flight. The answer then describes a version the page no longer draws. The key
 * folds the scope, the generated connection and the path into one string, so the
 * comparison is against the same value the render uses and there is no frame in
 * which one file's version is painted under another file's heading.
 *
 * ## Why the drawing choices survive the selection
 *
 * A reader who switches to side-by-side wants the next commit drawn that way
 * too. Only the selection is cleared when the scope or path moves; the layout
 * and the range are preferences about the drawing, not facts about the answer.
 */

import { useRef, useState } from "react";

import type { MemoryFailure, MemoryScope } from "./contract.js";
import {
  memoryDiffStateOf,
  memoryVersionKeyOf,
  memoryVersionStateOf,
  type MemoryDiffLayout,
  type MemoryDiffRange,
  type MemoryDiffState,
  type MemoryVersionReader,
  type MemoryVersionState,
} from "./versions.js";

/** The page state the hook reads. */
export interface MemoryVersionsHookInput {
  /** The scope the page draws. */
  readonly scope: MemoryScope;
  /** The selected file, or `null` when no file is open. */
  readonly path: string | null;
  /** The injected readers, or `undefined` when the host has none. */
  readonly reader: MemoryVersionReader | undefined;
}

/** The state one key owns: the selection and the two answers about it. */
interface VersionLocalState {
  /** The scope and path this selection was made in. */
  readonly key: string;
  /** The selected commit's sha, or `null` before anything was selected. */
  readonly selected: string | null;
  /** The content read at the selected ref. */
  readonly version: MemoryVersionState;
  /** The selected commit's diff. */
  readonly diff: MemoryDiffState;
}

const IDLE: VersionLocalState = {
  key: "",
  selected: null,
  version: { kind: "idle" },
  diff: { kind: "idle" },
};

/** What the version panel draws, and the controls it offers. */
export interface MemoryVersionController {
  /** The file the current selection belongs to, or `null`. */
  readonly path: string | null;
  /** Whether a history row can be selected at all in this shell. */
  readonly canSelect: boolean;
  /** The selected commit's sha, or `null`. */
  readonly selected: string | null;
  /** The content read at the selected ref. */
  readonly version: MemoryVersionState;
  /** The selected commit's diff. */
  readonly diff: MemoryDiffState;
  /** The drawing the diff is offered in. */
  readonly layout: MemoryDiffLayout;
  /** Which part of the commit's diff is drawn. */
  readonly range: MemoryDiffRange;
  /** Select one commit and read it back. */
  readonly select: (sha: string) => void;
  /** Re-read the selected version's content. */
  readonly reloadVersion: () => void;
  /** Re-read the selected commit's diff. */
  readonly reloadDiff: () => void;
  /** Choose the drawing the diff is offered in. */
  readonly setLayout: (layout: MemoryDiffLayout) => void;
  /** Choose which part of the commit's diff is drawn. */
  readonly setRange: (range: MemoryDiffRange) => void;
}

/**
 * Read a thrown value as a failure the page can draw.
 *
 * @param error the rejected value
 * @returns a transport failure carrying the thrown sentence
 */
function failureOf(error: unknown): MemoryFailure {
  return {
    kind: "transport",
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Drive the version panel's selection and reads.
 *
 * @param input the page's scope, selected path and injected readers
 * @returns the controller the panel draws
 */
export function useMemoryVersions(input: MemoryVersionsHookInput): MemoryVersionController {
  const [state, setState] = useState<VersionLocalState>(IDLE);
  const [layout, setLayout] = useState<MemoryDiffLayout>("unified");
  const [range, setRange] = useState<MemoryDiffRange>("file");
  const versionRequest = useRef(0);
  const diffRequest = useRef(0);
  const readerRef = useRef(input.reader);
  const pathRef = useRef(input.path);

  readerRef.current = input.reader;
  pathRef.current = input.path;

  const key = memoryVersionKeyOf(input.scope, input.path);
  const visible = state.key === key ? state : IDLE;

  /**
   * Read one version's content.
   *
   * The loading state is written first so the panel never shows the previous
   * commit's content under the newly selected sha while the answer is out.
   */
  function startVersion(sentKey: string, path: string, ref: string): void {
    const reader = readerRef.current;

    if (reader === undefined) return;

    const request = versionRequest.current + 1;

    versionRequest.current = request;
    setState((previous) =>
      previous.key === sentKey ? { ...previous, version: { kind: "loading", ref } } : previous,
    );

    void (async (): Promise<void> => {
      let next: MemoryVersionState;

      try {
        next = memoryVersionStateOf(await reader.fileAtRef({ path, ref }));
      } catch (error) {
        next = { kind: "failed", failure: failureOf(error) };
      }

      if (request !== versionRequest.current) return;

      setState((previous) =>
        previous.key === sentKey ? { ...previous, version: next } : previous,
      );
    })();
  }

  /** Read one commit's diff. */
  function startDiff(sentKey: string, sha: string): void {
    const reader = readerRef.current;

    if (reader === undefined) return;

    const request = diffRequest.current + 1;

    diffRequest.current = request;
    setState((previous) =>
      previous.key === sentKey ? { ...previous, diff: { kind: "loading", sha } } : previous,
    );

    void (async (): Promise<void> => {
      let next: MemoryDiffState;

      try {
        next = memoryDiffStateOf(await reader.commitDiff({ sha }));
      } catch (error) {
        next = { kind: "failed", failure: failureOf(error) };
      }

      if (request !== diffRequest.current) return;

      setState((previous) => (previous.key === sentKey ? { ...previous, diff: next } : previous));
    })();
  }

  /** Select one commit and read it back. */
  function select(sha: string): void {
    const path = pathRef.current;

    if (readerRef.current === undefined || path === null || key === "") return;

    setState({ key, selected: sha, version: { kind: "idle" }, diff: { kind: "idle" } });
    startVersion(key, path, sha);
    startDiff(key, sha);
  }

  /** Re-read the selected version's content. */
  function reloadVersion(): void {
    const path = pathRef.current;

    if (visible.selected === null || path === null) return;
    startVersion(key, path, visible.selected);
  }

  /** Re-read the selected commit's diff. */
  function reloadDiff(): void {
    if (visible.selected === null) return;
    startDiff(key, visible.selected);
  }

  return {
    path: input.path,
    canSelect: input.reader !== undefined && input.path !== null,
    selected: visible.selected,
    version: visible.version,
    diff: visible.diff,
    layout,
    range,
    select,
    reloadVersion,
    reloadDiff,
    setLayout,
    setRange,
  };
}
