import { useCallback, useRef, useSyncExternalStore } from "react";

import type {
  ReloadCommandResult,
  ReloadCommandState,
  ReloadTransport,
} from "../conversation-transport.js";
import type { DraftShare } from "../drafts/index.js";

interface ReloadSlot {
  state: ReloadCommandState | null;
  readonly listeners: Set<() => void>;
}

const slotsByShare = new WeakMap<DraftShare, Map<string, ReloadSlot>>();
const MAX_RETAINED_RECEIPTS = 64;

function slotFor(share: DraftShare, key: string): ReloadSlot {
  let slots = slotsByShare.get(share);
  if (slots === undefined) {
    slots = new Map();
    slotsByShare.set(share, slots);
  }

  const held = slots.get(key);
  if (held !== undefined) return held;

  const slot: ReloadSlot = { state: null, listeners: new Set() };
  slots.set(key, slot);

  for (const [candidate, row] of slots) {
    if (slots.size <= MAX_RETAINED_RECEIPTS) break;
    if (candidate === key || row.listeners.size > 0 || row.state?.kind === "pending") continue;
    slots.delete(candidate);
  }

  return slot;
}

function report(slot: ReloadSlot, state: ReloadCommandState): void {
  slot.state = state;
  for (const listener of [...slot.listeners]) listener();
}

/** Keep one reload receipt for every conversation binding in this draft share. */
export function useConversationReload(
  share: DraftShare,
  draftKey: string,
  transport: ReloadTransport | undefined,
  clearDraft: () => void,
): { readonly state: ReloadCommandState | null; readonly run: () => void } {
  const ownScope = transport?.receipt === undefined ? transport?.scopeKey : undefined;
  const forwarded = useRef(new Set<string>());
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (ownScope === undefined) return () => undefined;
      const { listeners } = slotFor(share, ownScope);
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    [share, ownScope],
  );
  const read = useCallback(
    () => (ownScope === undefined ? null : (slotsByShare.get(share)?.get(ownScope)?.state ?? null)),
    [share, ownScope],
  );
  const state = useSyncExternalStore(subscribe, read, read);

  const run = useCallback((): void => {
    if (transport?.availability !== "supported") return;
    const { scopeKey, receipt } = transport;
    const slot = receipt === undefined ? slotFor(share, scopeKey) : null;
    if (slot?.state?.kind === "pending" || receipt?.state?.kind === "pending") return;
    if (slot === null && forwarded.current.has(scopeKey)) return;

    const submitted = share.get(draftKey);
    let edited = false;
    const stopWatching = share.subscribe(draftKey, () => {
      edited = true;
    });

    if (slot === null) forwarded.current.add(scopeKey);
    else report(slot, { kind: "pending" });

    void (async () => {
      let reply: ReloadCommandResult;
      try {
        reply = await transport.run();
      } catch {
        reply = { kind: "unknown" };
      }

      stopWatching();
      if (reply.kind === "completed" && !edited && share.get(draftKey) === submitted) clearDraft();
      if (slot === null) forwarded.current.delete(scopeKey);
      else report(slot, reply);
    })();
  }, [clearDraft, draftKey, share, transport]);

  return { state: transport?.receipt === undefined ? state : transport.receipt.state, run };
}
