/**
 * The "locate in tree" operation both file surfaces offer, as one unit.
 *
 * Why a `reveal` has state and not just a call
 *   Revealing a path is how a location arrives from outside the tree: a file the
 *   window is showing, a link that named a path, a page opened for one file. The
 *   store expands the ancestors and selects the row, and the answer says whether
 *   the tree held that path at all. A surface that dropped the answer would leave
 *   a reader pressing "locate" on a path that is not there with nothing to read,
 *   so the result is kept and drawn beside the tree.
 *
 * Why one hook rather than the same effect in both surfaces
 *   The card and the page must behave identically here -- a path that opens its
 *   ancestors in one has to open them in the other, and a path that is missing has
 *   to be reported the same way. Writing the effect once is what keeps a
 *   difference from appearing as a difference in the product.
 *
 * Why the wording is a key rather than a sentence
 *   This module names the state and the copy module owns the words; a surface
 *   that injects its own translator changes the sentence without touching the
 *   decision of which sentence applies.
 */

import { useCallback, useEffect, useState } from "react";

import type { FilesRevealResult, FilesTreeStore } from "@haruyuki/ui";

import type { FilesSurfaceCopyKey } from "./files-tree-copy.js";

/** What a surface draws from one reveal: the answer, the verb and the words. */
export interface FilesRevealState {
  /** The last reveal's answer, or `null` before one settled. */
  readonly result: FilesRevealResult | null;
  /** Reveal one path; the answer arrives through {@link FilesRevealState.result}. */
  readonly locate: (path: string) => void;
  /** The sentence key to draw, or `null` when there is nothing to say. */
  readonly noticeKey: FilesSurfaceCopyKey | null;
}

/**
 * The sentence one reveal answer earns.
 *
 * A revealed path is stated by the tree itself -- the row is selected and its
 * ancestors are open -- so it draws nothing. The two failures a reader can act on
 * differently are "the tree does not hold that path" and "the read refused it";
 * an invalid path is the first, because nothing in the tree can ever match it.
 *
 * @param result the reveal's answer, or `null`
 * @returns the copy key to draw, or `null`
 */
export function filesRevealNoticeKeyOf(
  result: FilesRevealResult | null,
): FilesSurfaceCopyKey | null {
  if (result === null) return null;

  switch (result.kind) {
    case "revealed":
      return null;
    case "missing":
    case "invalid":
      return "page.files.locateMissing";
    case "failed":
      return "page.files.locateFailed";
  }
}

/**
 * Reveal a host-named path, and reveal a later one on request.
 *
 * The effect follows the host's path: a card that is handed a new path as the
 * window moves reveals it without a second wiring decision. The verb is for the
 * reader -- a collapsed tree needs a way back to the named path that does not
 * require the host to name it again.
 *
 * @param store the shared store both surfaces read
 * @param path the host's path to locate, or `null` for none
 * @param source the viewer's original source, when locating a file from its tab
 * @returns the last answer, the verb and the sentence key
 */
export function useFilesReveal(
  store: FilesTreeStore,
  path: string | null,
  source?: "memory" | "project",
): FilesRevealState {
  const [result, setResult] = useState<FilesRevealResult | null>(null);

  useEffect(() => {
    if (path === null || path === "") {
      setResult(null);
      return undefined;
    }

    if (source !== undefined) store.setSource(source);
    let live = true;
    void store.revealPath(path).then((answer) => {
      if (live) setResult(answer);
    });

    return () => {
      live = false;
    };
  }, [store, path, source]);

  const locate = useCallback(
    (next: string): void => {
      setResult(null);
      void store.revealPath(next).then(setResult);
    },
    [store],
  );

  return { result, locate, noticeKey: filesRevealNoticeKeyOf(result) };
}
