/**
 * The one hook both surfaces read the tree store through.
 *
 * `useSyncExternalStore` rather than a subscription copied into `useState`: an
 * expansion, a selection or a read can settle between a render and its effect, and
 * a value copied in a callback loses exactly that update. Reading the store while
 * rendering means the change is either already in the snapshot or wakes the
 * listener afterwards.
 *
 * The store owns snapshot identity (a new object only when something changed), so
 * there is no selector and no comparator here: either would be a second opinion
 * about "did this change", and the two answers would disagree on the first frame
 * the store considered news.
 *
 * @param store the tree store to read; both of its methods are stable for its life
 * @returns the store's current snapshot
 */

import { useSyncExternalStore } from "react";

import type { FilesTreeState, FilesTreeStore } from "./store.js";

export function useFilesTree(store: FilesTreeStore): FilesTreeState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
