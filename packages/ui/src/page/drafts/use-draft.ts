/**
 * The React binding for the draft share.
 *
 * Why `useSyncExternalStore`
 *   A draft can be written between a render and the effect that would subscribe
 *   to it -- a hydration landing, another panel's keystroke -- and a value copied
 *   into `useState` from a listener loses exactly that write. `useSyncExternalStore`
 *   reads during render and wakes the component after, so a change in the gap is
 *   either already in the snapshot or reported afterwards.
 *
 * Why the two methods are memoised per conversation
 *   React subscribes with `subscribe`'s identity, so an inline arrow would
 *   unsubscribe and resubscribe on every render. The memo key is the share and
 *   the conversation, which is exactly when the identity read has to change.
 *
 * Why the snapshot is returned as-is
 *   The store's value is a primitive and already carries the three states. A
 *   hook that turned `undefined` into `""` would be the one place where a
 *   completed read and a box nobody has read yet became indistinguishable -- and
 *   it would hide that loss from every component above it.
 */

import { useCallback, useSyncExternalStore } from "react";

import type { DraftShare, DraftValue } from "./draft-share.js";

/**
 * Read one conversation's draft, re-rendering when it changes.
 *
 * @param share the renderer's shared drafts
 * @param conversationId the conversation whose box is being drawn
 * @returns the same three states as {@link DraftShare.get}
 */
export function useDraft(share: DraftShare, conversationId: string): DraftValue {
  const subscribe = useCallback(
    (listener: () => void): (() => void) => share.subscribe(conversationId, listener),
    [share, conversationId],
  );

  const getSnapshot = useCallback(
    (): DraftValue => share.get(conversationId),
    [share, conversationId],
  );

  // The snapshot is plain data with no browser-only source, so a server render
  // reads the same store. The store must still not be driven during that render;
  // driving it is the page's job, after mount.
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
