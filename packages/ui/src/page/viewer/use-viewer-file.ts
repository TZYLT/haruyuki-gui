/**
 * The viewer's one open request: what was asked for, what came back, and how to
 * ask again.
 *
 * ## Why an effect starts the open
 *
 * The page is mounted for a path the host already decided to open -- a click in
 * a tree, a tab restored at startup -- so the read follows from the props rather
 * than from a second decision inside the page. A changed path opens the new file;
 * a retry repeats the current one.
 *
 * ## Why the reader is read from a ref
 *
 * A host may rebuild its reader object on any render, and a dependency on the
 * object's identity would then re-open the file on every render. The effect
 * depends on whether a reader exists at all and on the request counter, and
 * takes the current reader when it runs. A host that swaps the reader for a new
 * scope is expected to change the path too, which is what actually re-opens.
 *
 * ## Why a late answer is dropped
 *
 * Two opens can be in flight when a reader switches files quickly. The request
 * counter lets only the latest settle the state, so an older answer cannot paint
 * one file under another path's heading.
 */

import { useEffect, useRef, useState } from "react";

import type { ViewerFailure, ViewerFileReader, ViewerFileState } from "./types.js";
import { viewerStateOf } from "./viewer-state.js";

/** The state a page is mounted with: no file, no reader, nothing read. */
const INITIAL: ViewerFileState = { kind: "idle" };

/** The state the hook reads. */
export interface ViewerFileHookInput {
  /** The file to open, or `null` when none is open. */
  readonly path: string | null;
  /** The reader, or `undefined` when this shell has none. */
  readonly reader: ViewerFileReader | undefined;
}

/** What the page draws, and how it asks again. */
export interface ViewerFileController {
  /** The open's state. */
  readonly state: ViewerFileState;
  /** Ask for the current path again, after a failure. */
  readonly retry: () => void;
}

/**
 * Read one thrown value as a failure the page can draw.
 *
 * A reader that rejects broke its promise to answer; the page still draws that
 * as a failed open so the section does not stay loading forever.
 *
 * @param error the rejected value
 * @returns a transport failure carrying the thrown sentence
 */
function failureOf(error: unknown): ViewerFailure {
  return {
    kind: "transport",
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Drive the viewer's open request.
 *
 * @param input the requested path and the injected reader
 * @returns the state and the retry verb
 */
export function useViewerFile(input: ViewerFileHookInput): ViewerFileController {
  const [state, setState] = useState<ViewerFileState>(INITIAL);
  const [attempt, setAttempt] = useState(0);
  const readerRef = useRef(input.reader);
  const request = useRef(0);

  readerRef.current = input.reader;

  const path = input.path;
  const hasReader = input.reader !== undefined;

  useEffect(() => {
    if (path === null) {
      setState({ kind: "idle" });
      return;
    }

    const reader = readerRef.current;

    if (reader === undefined) {
      setState({ kind: "unavailable" });
      return;
    }

    const sequence = request.current + 1;

    request.current = sequence;
    setState({ kind: "loading", path });

    void (async (): Promise<void> => {
      let next: ViewerFileState;

      try {
        next = viewerStateOf(path, await reader.read(path));
      } catch (error) {
        next = { kind: "failed", path, failure: failureOf(error) };
      }

      if (sequence !== request.current) return;

      setState(next);
    })();
  }, [path, hasReader, attempt]);

  return {
    state,
    retry: () => {
      setAttempt((previous) => previous + 1);
    },
  };
}
