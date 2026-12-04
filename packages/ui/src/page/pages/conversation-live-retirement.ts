/**
 * What a compaction's authoritative read retired, for one conversation page.
 *
 * Why this is a module of its own
 *   The page's hook had grown a whole second subject: the ids a fold replaced,
 *   the snapshot that decides them, the verdict other pages read, and the three
 *   effects that keep all of it inside one scope. None of it draws a conversation
 *   and none of it touches the composer; read inside the hook, it sat between the
 *   live feed and the box the reader types into and made one function that had
 *   two reasons to change.
 *
 * What a retirement is
 *   A commit asks the engine to fold part of the transcript, then re-reads it. The
 *   ids that were on screen when the commit started and are no longer in that
 *   reading are the ones the fold consumed: they must stop drawing, or the reader
 *   sees both the fold and its leftovers. The snapshot is taken when the commit
 *   starts and applied only when the read lands, so a block that finished
 *   afterwards -- new content that was never inside the fold -- survives.
 *
 * Why the snapshot is not a clock
 *   The store publishes one phase object per transition and the page bumps one
 *   read generation per landed reload, so both ends are identities. Time would
 *   decide a race between a frame and a read that nothing orders.
 *
 * Why the verdict is published, not derived
 *   Only the page that ran the commit knows the boundary. A mirror page never sees
 *   the phase, so it reads the verdict from the shared store instead of inferring
 *   one from the history: a message that arrived while the other page was writing
 *   is not in that verdict and therefore survives. The last page to leave drops
 *   it, because the verdict belongs to the conversation only while somebody is
 *   looking at it.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { Block } from "@haruyuki/protocol";

import {
  holdRetired,
  NO_BLOCK_IDS,
  pruneRetired,
  publishRetired,
  retiredFor,
  subscribeRetired,
} from "../live-commit-boundary.js";

/**
 * Whether a block has stopped growing.
 *
 * Not every block carries a status -- an image is finished the moment it exists --
 * so a missing one means settled, and only an explicit `streaming` is unfinished.
 *
 * @param block one block of the live turn
 * @returns true when no further frame can change it
 */
function isSettled(block: Block): boolean {
  return !("status" in block) || block.status === "complete";
}

/** What one page supplies: the scope it draws and the two commit readings. */
export interface ConversationRetirementOptions {
  /** The agent whose conversation this page draws. */
  readonly agentId: string | null;
  /** The conversation this page draws. */
  readonly conversationId: string | null;
  /** The history as the feed read it; the read's own record of what survived. */
  readonly history: readonly Block[];
  /** The live turn's blocks, as the store published them this render. */
  readonly blocks: readonly Block[];
  /** The commit's phase object, while one is writing, or `undefined`. */
  readonly compactionCommitting: unknown;
  /** The read generation a landed reload bumped, or `undefined`. */
  readonly compactionRead: unknown;
}

/** The two readings the page draws and merges with. */
export interface ConversationRetirement {
  /** The live ids this page's own commit retired. */
  readonly superseded: ReadonlySet<string>;
  /** The ids another page on this conversation already retired. */
  readonly retiredElsewhere: ReadonlySet<string>;
}

/**
 * Follow one conversation's retirement verdict.
 *
 * @param options the scope this page draws and its two commit readings
 * @returns the ids this page retired, and the ids another page did
 */
export function useConversationRetirement(
  options: ConversationRetirementOptions,
): ConversationRetirement {
  const { agentId, blocks, compactionCommitting, compactionRead, conversationId, history } =
    options;

  /**
   * The live ids a commit's authoritative read has replaced.
   *
   * The snapshot is taken when the commit starts and applied only when the read
   * it asks for has landed. Everything settled and on screen at that start belongs
   * to the history about to be read; a block that finishes afterwards is new
   * content and was never in the snapshot, so it survives.
   */
  const commitSnapshot = useRef<ReadonlySet<string> | null>(null);
  const snapshotFrom = useRef<unknown>(null);
  const appliedRead = useRef<unknown>(null);
  const [superseded, setSuperseded] = useState<ReadonlySet<string>>(NO_BLOCK_IDS);

  // A page can be switched from one conversation -- or one agent's `default` to
  // another's -- so a snapshot and the ids it retired describe the previous
  // scope and must not leak into this one.
  useEffect(() => {
    commitSnapshot.current = null;
    snapshotFrom.current = null;
    appliedRead.current = null;
    setSuperseded(NO_BLOCK_IDS);
  }, [agentId, conversationId]);

  useEffect(() => {
    if (
      compactionCommitting === undefined ||
      compactionCommitting === null ||
      snapshotFrom.current === compactionCommitting
    ) {
      return;
    }

    snapshotFrom.current = compactionCommitting;
    // Only what has finished: an answer still growing was not part of the fold,
    // and anything that finishes after this point is newer than it.
    commitSnapshot.current = new Set(blocks.filter(isSettled).map((block) => block.id));
  }, [blocks, compactionCommitting]);

  useEffect(() => {
    if (compactionRead === undefined || appliedRead.current === compactionRead) return;

    appliedRead.current = compactionRead;

    const snapshot = commitSnapshot.current;

    // Nothing was armed, or a commit was cancelled before it wrote anything.
    if (snapshot === null) return;

    commitSnapshot.current = null;

    const present = new Set(history.map((block) => block.id));
    const next = new Set([...superseded].filter((id) => !present.has(id)));

    for (const id of snapshot) {
      // A folded-away id is retired; one the read kept is replaced by history
      // under its own id, which the merge already prefers.
      if (!present.has(id)) next.add(id);
    }

    if (next.size !== superseded.size || [...next].some((id) => !superseded.has(id))) {
      setSuperseded(next);
      // A second page on this conversation reads the same live store and needs
      // the same verdict; publishing it here is what keeps two panes agreeing
      // without either of them guessing from the history alone.
      publishRetired({ agentId, conversationId }, next);
    }
  }, [agentId, conversationId, history, compactionRead, superseded]);

  /*
   * One page drawing the conversation, for as long as it is mounted: the verdict
   * belongs to the conversation while somebody is looking at it, and the last
   * page to leave drops it.
   */
  useEffect(() => holdRetired({ agentId, conversationId }), [agentId, conversationId]);

  /* Keep the verdict inside the live store: an id it dropped draws nothing. */
  useEffect(() => {
    pruneRetired({ agentId, conversationId }, new Set(blocks.map((block) => block.id)));
  }, [agentId, conversationId, blocks]);

  const retiredElsewhere = useSyncExternalStore(subscribeRetired, () =>
    retiredFor({ agentId, conversationId }),
  );

  return { superseded, retiredElsewhere };
}
