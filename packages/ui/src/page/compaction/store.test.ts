/**
 * The compaction store, hop by hop.
 *
 * Every case here drives the store through the three injected commands as
 * promises, because the failures this store prevents are all ordering failures:
 * a second preview racing the first, a handle used twice, an answer written after
 * the reader left. A test that resolved everything immediately would pass while
 * none of those held.
 *
 * The six rules this file exists for are named in their own tests:
 *
 * 1. one prepare in flight, at most;
 * 2. a commit carries the preview handle and the chosen row, and refuses locally
 *    when there is no row to carry;
 * 3. an expired handle is reported, never retried;
 * 4. "nothing to compact" and "cancelled" stay results, not unknown faults;
 * 5. a receipt triggers no further command;
 * 6. a commit consumes the preview, success or failure.
 */

import type {
  CompactionBlockView,
  CompactionPhase,
  CompactionPreviewView,
  CompactionReceiptView,
} from "@haruyuki/core/compaction";
import { describe, expect, it, vi } from "vitest";

import type {
  CompactionCancelTarget,
  CompactionCommitTarget,
  CompactionPrepareTarget,
  CompactionStoreDiagnostic,
} from "./store.js";
import { createCompactionStore } from "./store.js";

/** One cut-point row the preview draws. */
function block(overrides: Partial<CompactionBlockView> = {}): CompactionBlockView {
  return {
    index: 1,
    title: "Session start and greeting",
    createdBy: "summarizer",
    messageCount: 2,
    tokens: 456,
    startsAt: "2026-11-25T10:44:54.290Z",
    sparse: false,
    ...overrides,
  };
}

/** The preview every case starts from, with row 2 suggested. */
function preview(overrides: Partial<CompactionPreviewView> = {}): CompactionPreviewView {
  return {
    prepareId: "prep-1",
    model: "deepseek/deepseek-flash",
    overview: "## Open threads",
    blocks: [block({ index: 1 }), block({ index: 2, title: "Double bass background" })],
    suggestionIndex: 2,
    degraded: null,
    ...overrides,
  };
}

/** The receipt a successful commit answers with. */
function receipt(overrides: Partial<CompactionReceiptView> = {}): CompactionReceiptView {
  return {
    executed: true,
    foldedTopics: ["Session start and greeting"],
    messagesBefore: 8,
    messagesAfter: 7,
    requestedTitle: "Double bass background",
    ...overrides,
  };
}

const PREVIEW: CompactionPhase = { kind: "preview", preview: preview() };

/**
 * One preview row that also carries the message it keeps.
 *
 * The shared view is being extended with that identity; the store reads it
 * without the type naming it yet, so a fixture attaches it the way a build that
 * carries the field delivers it.
 */
function identified(block: CompactionBlockView, boundaryMessageId: string): CompactionBlockView {
  return { ...block, boundaryMessageId } as CompactionBlockView;
}

/** The preview whose rows name the messages they keep. */
const IDENTIFIED_PREVIEW: CompactionPhase = {
  kind: "preview",
  preview: preview({
    blocks: [
      identified(block({ index: 1 }), "msg-1"),
      identified(block({ index: 2, title: "Double bass background" }), "msg-2"),
    ],
    suggestionIndex: 2,
  }),
};
const PREVIEW_WITHOUT_SUGGESTION: CompactionPhase = {
  kind: "preview",
  preview: preview({ suggestionIndex: null }),
};
const RECEIPT: CompactionPhase = { kind: "receipt", receipt: receipt() };
const IDLE: CompactionPhase = { kind: "idle" };
const EXPIRED: CompactionPhase = {
  kind: "failed",
  failure: {
    kind: "prepare-expired",
    commandCode: "REJECTED",
    engineText:
      "prepare_expired: this compaction preview is no longer pending (it expired, was cancelled, or was already committed). Run compaction_prepare again to get a fresh preview.",
  },
};
const NOTHING_TO_COMPACT: CompactionPhase = {
  kind: "failed",
  failure: {
    kind: "nothing-to-compact",
    commandCode: "REJECTED",
    engineText:
      "Nothing to trim: this conversation is too short to summarize. Nothing was written.",
  },
};
const CANCELLED: CompactionPhase = {
  kind: "failed",
  failure: {
    kind: "cancelled",
    commandCode: "REJECTED",
    engineText: "Cancelled: the context is unchanged.",
  },
};
/** The outcome a successful prepare with no rows answers, and its pending handle. */
const NOTHING_TO_COMPACT_WITH_HANDLE: CompactionPhase = {
  kind: "failed",
  failure: {
    kind: "nothing-to-compact",
    commandCode: null,
    engineText: null,
    pendingPrepareId: "prep-empty",
  },
};

/** One promise a test resolves when it decides the answer should arrive. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

/**
 * A promise the test settles by hand.
 *
 * @returns the promise and its resolver
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** One store plus the calls and diagnostics it produced. */
interface Harness {
  readonly store: ReturnType<typeof createCompactionStore>;
  readonly prepareReply: { current: () => Promise<CompactionPhase> };
  readonly commitReply: { current: () => Promise<CompactionPhase> };
  readonly cancelReply: { current: () => Promise<CompactionPhase> };
  readonly calls: {
    readonly prepare: CompactionPrepareTarget[];
    readonly commit: CompactionCommitTarget[];
    readonly cancel: CompactionCancelTarget[];
  };
  readonly diagnostics: CompactionStoreDiagnostic[];
}

/**
 * Build one store whose three commands record their targets.
 *
 * @returns the harness
 */
function harness(): Harness {
  const prepareReply = { current: async (): Promise<CompactionPhase> => PREVIEW };
  const commitReply = { current: async (): Promise<CompactionPhase> => RECEIPT };
  const cancelReply = { current: async (): Promise<CompactionPhase> => IDLE };
  const calls = {
    prepare: [] as CompactionPrepareTarget[],
    commit: [] as CompactionCommitTarget[],
    cancel: [] as CompactionCancelTarget[],
  };
  const diagnostics: CompactionStoreDiagnostic[] = [];

  const store = createCompactionStore({
    commands: {
      prepare: async (target) => {
        calls.prepare.push(target);

        return prepareReply.current();
      },
      commit: async (target) => {
        calls.commit.push(target);

        return commitReply.current();
      },
      cancel: async (target) => {
        calls.cancel.push(target);

        return cancelReply.current();
      },
    },
    log: (code) => {
      diagnostics.push(code);
    },
  });

  return { store, prepareReply, commitReply, cancelReply, calls, diagnostics };
}

/** Run the prepare that produces the default preview. */
async function reachPreview(h: Harness): Promise<void> {
  await h.store.prepare("conv-1", "agent-1");
}

describe("compaction store prepare", () => {
  it("publishes preparing and then the preview, and keeps the snapshot stable", async () => {
    const h = harness();
    const seen: string[] = [];

    h.store.subscribe(() => {
      seen.push(h.store.getSnapshot().kind);
    });

    const before = h.store.getSnapshot();

    expect(h.store.getSnapshot()).toBe(before);

    await h.store.prepare("conv-1", "agent-1");

    expect(seen).toEqual(["preparing", "preview"]);
    expect(h.store.getSnapshot()).toBe(PREVIEW);
    expect(h.calls.prepare).toEqual([{ conversationId: "conv-1", agentId: "agent-1" }]);
  });

  it("stops notifying after the only subscriber unsubscribes", async () => {
    const h = harness();
    const listener = vi.fn();
    const unsubscribe = h.store.subscribe(listener);

    unsubscribe();
    await h.store.prepare("conv-1", "agent-1");

    expect(listener).not.toHaveBeenCalled();
  });

  it("ignores a second prepare while the first is still in flight", async () => {
    const h = harness();
    const answer = deferred<CompactionPhase>();

    h.prepareReply.current = () => answer.promise;

    const first = h.store.prepare("conv-1", "agent-1");
    const second = h.store.prepare("conv-1", "agent-1");

    // The preparing phase is published synchronously, before either command
    // settles: the panel has something to draw on the same tick as the keypress,
    // and the duplicate is refused by that very state.
    expect(h.store.getSnapshot().kind).toBe("preparing");

    // Both `prepare` calls return the same preparing phase; only one reached the
    // command. A second preview can never race the first.
    expect(h.calls.prepare).toHaveLength(1);

    answer.resolve(PREVIEW);
    await Promise.all([first, second]);

    expect(h.store.getSnapshot()).toBe(PREVIEW);
    expect(h.calls.prepare).toHaveLength(1);
    expect(h.diagnostics).toContain("COMPACTION_PREPARE_IN_FLIGHT");
  });

  it("folds a rejected command into the failed arm instead of staying in preparing", async () => {
    const h = harness();

    h.prepareReply.current = async () => {
      throw new Error("the transport is gone");
    };

    const result = await h.store.prepare("conv-1", "agent-1");

    expect(result.kind).toBe("failed");
    expect(h.store.getSnapshot()).toBe(result);
    expect(h.diagnostics).toContain("COMPACTION_TRANSPORT_REJECTED");

    if (result.kind === "failed") {
      expect(result.failure.kind).toBe("unknown");
      expect(result.failure.commandCode).toBeNull();
    }
  });
});

describe("compaction store cut-point selection", () => {
  it("locates the selection by the message it keeps, not by its number", async () => {
    const h = harness();

    h.prepareReply.current = async () => IDENTIFIED_PREVIEW;

    // The number is the caller's description of what it read; only the message
    // survives the preview's renumbering, so only it decides the row.
    await h.store.prepare("conv-1", "agent-1", { number: 9, boundaryMessageId: "msg-1" });

    expect(h.store.getSnapshot()).toBe(IDENTIFIED_PREVIEW);
    expect(h.store.getPreselectedBlockIndex()).toBe(1);
  });

  it("clears the located row for a later preview asked for the engine's suggestion", async () => {
    const h = harness();

    h.prepareReply.current = async () => IDENTIFIED_PREVIEW;
    await h.store.prepare("conv-1", "agent-1", { number: 2, boundaryMessageId: "msg-2" });

    expect(h.store.getPreselectedBlockIndex()).toBe(2);

    // A bare prepare is the engine's own suggestion again: a selection belongs to
    // one request, not to the panel.
    h.prepareReply.current = async () => PREVIEW;
    await h.store.prepare("conv-1", "agent-1");

    expect(h.store.getPreselectedBlockIndex()).toBeNull();
  });

  it("sends nothing on the strength of a selection", async () => {
    const h = harness();

    h.prepareReply.current = async () => IDENTIFIED_PREVIEW;
    await h.store.prepare("conv-1", "agent-1", { number: 1, boundaryMessageId: "msg-1" });

    // The located row is a default selection, not a decision: the commit is the
    // reader's confirm, and nothing has pressed it.
    expect(h.calls.commit).toHaveLength(0);
    expect(h.calls.cancel).toHaveLength(0);
  });

  it("refuses a selection whose message the preview does not carry, releasing the handle", async () => {
    const h = harness();

    h.prepareReply.current = async () => IDENTIFIED_PREVIEW;

    const phase = await h.store.prepare("conv-1", "agent-1", {
      number: 1,
      boundaryMessageId: "msg-gone",
    });

    expect(phase.kind).toBe("failed");

    if (phase.kind === "failed") {
      // Nothing is committed and no other row is selected in its place: the
      // reader asked for one segment, and it is not in this preview.
      expect(phase.failure.kind).toBe("block-index-out-of-range");
      expect(phase.failure.commandCode).toBeNull();
      expect(phase.failure.engineText).toBeNull();
    }

    expect(h.calls.commit).toHaveLength(0);
    expect(h.calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-1" }]);
    expect(h.diagnostics).toContain("COMPACTION_PREVIEW_BLOCK_MISSING");
    expect(h.store.getPreselectedBlockIndex()).toBeNull();
  });

  it("refuses when the answered preview projects no identity at all", async () => {
    const h = harness();

    // The view in this build carries no message identity for its rows, so no
    // selection can be located. The temporary guard refuses instead of guessing.
    const phase = await h.store.prepare("conv-1", "agent-1", {
      number: 1,
      boundaryMessageId: "msg-1",
    });

    expect(phase.kind).toBe("failed");
    expect(h.calls.prepare).toHaveLength(1);
    expect(h.calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-1" }]);
    expect(h.diagnostics).toContain("COMPACTION_PRESELECT_UNIDENTIFIED");
    expect(h.store.getPreselectedBlockIndex()).toBeNull();
  });

  it("refuses an identity two rows carry", async () => {
    const h = harness();

    h.prepareReply.current = async (): Promise<CompactionPhase> => ({
      kind: "preview",
      preview: preview({
        blocks: [
          identified(block({ index: 1 }), "msg-shared"),
          identified(block({ index: 2, title: "Double bass background" }), "msg-shared"),
        ],
      }),
    });

    const phase = await h.store.prepare("conv-1", "agent-1", {
      number: 1,
      boundaryMessageId: "msg-shared",
    });

    expect(phase.kind).toBe("failed");
    expect(h.calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-1" }]);
    expect(h.diagnostics).toContain("COMPACTION_PRESELECT_AMBIGUOUS");
  });

  it("refuses a selection without a usable identity before asking the engine", async () => {
    const h = harness();

    const phase = await h.store.prepare("conv-1", "agent-1", {
      number: 0,
      boundaryMessageId: "msg-1",
    });

    // No command was sent: a request that cannot name a segment would be answered
    // by the rate, which is a different decision from the one asked for.
    expect(h.calls.prepare).toHaveLength(0);
    expect(h.calls.cancel).toHaveLength(0);
    expect(phase.kind).toBe("failed");
    expect(h.diagnostics).toContain("COMPACTION_PRESELECT_UNRESOLVED");

    const empty = await h.store.prepare("conv-1", "agent-1", {
      number: 1,
      boundaryMessageId: "   ",
    });

    expect(empty.kind).toBe("failed");
    expect(h.calls.prepare).toHaveLength(0);
  });

  it("drops a preview this store replaces when a selection cannot be asked", async () => {
    const h = harness();

    await reachPreview(h);

    // A live preview exists. The next ask carries no usable identity, so no new
    // request will replace it; releasing it is the only way it stops being held.
    const phase = await h.store.prepare("conv-1", "agent-1", {
      number: 1,
      boundaryMessageId: "",
    });

    expect(phase.kind).toBe("failed");
    expect(h.calls.prepare).toHaveLength(1);
    expect(h.calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-1" }]);
  });

  it("does not let an ignored prepare move the selection", async () => {
    const h = harness();
    const answer = deferred<CompactionPhase>();

    h.prepareReply.current = () => answer.promise;

    const first = h.store.prepare("conv-1", "agent-1", { number: 1, boundaryMessageId: "msg-1" });
    const ignored = h.store.prepare("conv-1", "agent-1", {
      number: 2,
      boundaryMessageId: "msg-2",
    });

    answer.resolve(IDENTIFIED_PREVIEW);
    await Promise.all([first, ignored]);

    // The duplicate was refused, so the row it named is not the one the preview
    // that arrives was asked for.
    expect(h.diagnostics).toContain("COMPACTION_PREPARE_IN_FLIGHT");
    expect(h.store.getPreselectedBlockIndex()).toBe(1);
  });

  it("drops the located row when the preview is left", async () => {
    const h = harness();

    h.prepareReply.current = async () => IDENTIFIED_PREVIEW;

    await h.store.prepare("conv-1", "agent-1", { number: 1, boundaryMessageId: "msg-1" });
    await h.store.cancel();

    expect(h.store.getPreselectedBlockIndex()).toBeNull();

    await h.store.prepare("conv-1", "agent-1", { number: 2, boundaryMessageId: "msg-2" });
    await h.store.commit(2);

    expect(h.store.getPreselectedBlockIndex()).toBeNull();
  });
});

describe("compaction store commit", () => {
  it("sends the preview handle and the suggested row when the caller names none", async () => {
    const h = harness();

    await reachPreview(h);
    await h.store.commit();

    expect(h.calls.commit).toEqual([
      { conversationId: "conv-1", prepareId: "prep-1", blockIndex: 2 },
    ]);
    expect(h.store.getSnapshot()).toBe(RECEIPT);
  });

  it("sends the row the caller names instead of the suggestion", async () => {
    const h = harness();

    await reachPreview(h);
    await h.store.commit(1);

    expect(h.calls.commit[0]?.blockIndex).toBe(1);
  });

  it("refuses locally, with a visible failure, when there is no row to commit", async () => {
    const h = harness();

    h.prepareReply.current = async () => PREVIEW_WITHOUT_SUGGESTION;
    await h.store.prepare("conv-1", "agent-1");

    const result = await h.store.commit();

    expect(h.calls.commit).toHaveLength(0);
    expect(result.kind).toBe("failed");
    expect(h.store.getSnapshot()).toBe(result);
    expect(h.diagnostics).toContain("COMPACTION_COMMIT_NO_ROW");

    if (result.kind === "failed") {
      // A refusal this side made, named as such: nothing failed, the reader still
      // has to pick a row, so the panel can guide instead of report a fault.
      expect(result.failure.kind).toBe("no-row-chosen");
      expect(result.failure.commandCode).toBeNull();
      expect(result.failure.engineText).toBeNull();
    }
  });

  it("sends one commit when two arrive before the answer does", async () => {
    const h = harness();
    const answer = deferred<CompactionPhase>();

    await reachPreview(h);
    h.commitReply.current = () => answer.promise;

    const first = h.store.commit();
    const second = h.store.commit();

    expect(h.calls.commit).toHaveLength(1);

    answer.resolve(RECEIPT);
    await Promise.all([first, second]);

    expect(h.store.getSnapshot()).toBe(RECEIPT);
  });

  it("does not retry after the engine answers that the preview expired", async () => {
    const h = harness();

    await reachPreview(h);
    h.commitReply.current = async () => EXPIRED;

    const result = await h.store.commit();

    expect(result).toBe(EXPIRED);
    expect(h.store.getSnapshot()).toBe(EXPIRED);
    // The retry is the reader's next act (prepare again), never this store's.
    expect(h.calls.prepare).toHaveLength(1);
    expect(h.calls.commit).toHaveLength(1);
  });

  it("keeps nothing-to-compact and cancelled as results rather than unknown faults", async () => {
    for (const result of [NOTHING_TO_COMPACT, CANCELLED]) {
      const h = harness();

      h.prepareReply.current = async () => result;

      const phase = await h.store.prepare("conv-1", "agent-1");

      expect(phase.kind).toBe("failed");

      if (phase.kind === "failed" && result.kind === "failed") {
        // The core classification is copied through untouched: the panel paints
        // these two neutrally because it still sees which outcome it got.
        expect(phase.failure.kind).toBe(result.failure.kind);
      }
    }
  });

  it("sends nothing after a commit receipt", async () => {
    const h = harness();

    await reachPreview(h);
    await h.store.commit();

    const commits = h.calls.commit.length;

    // Let any accidentally scheduled continuation run before checking.
    await Promise.resolve();
    await Promise.resolve();

    expect(h.store.getSnapshot()).toBe(RECEIPT);
    expect(h.calls.prepare).toHaveLength(1);
    expect(h.calls.commit).toHaveLength(commits);
    expect(h.calls.cancel).toHaveLength(0);
  });

  it("invalidates the preview after a commit, success or failure", async () => {
    for (const ending of [RECEIPT, EXPIRED]) {
      const h = harness();

      await reachPreview(h);
      h.commitReply.current = async () => ending;
      await h.store.commit();

      // The handle is spent: a second commit sends nothing and changes nothing.
      const again = await h.store.commit();

      expect(again).toBe(ending);
      expect(h.calls.commit).toHaveLength(1);

      // A new preview is the only way back to committing again.
      await h.store.prepare("conv-1", "agent-1");
      await h.store.commit();

      expect(h.calls.commit).toHaveLength(2);
    }
  });
});

describe("compaction store cancel", () => {
  it("releases the pending preview by its handle", async () => {
    const h = harness();

    await reachPreview(h);
    await h.store.cancel();

    expect(h.calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-1" }]);
    expect(h.store.getSnapshot()).toBe(IDLE);
  });

  it("leaves a finished panel without sending a command", async () => {
    const h = harness();

    await reachPreview(h);
    await h.store.commit();
    await h.store.cancel();

    expect(h.calls.cancel).toHaveLength(0);
    expect(h.store.getSnapshot()).toEqual(IDLE);
  });

  it("sends one cancel when two arrive before the answer does", async () => {
    const h = harness();
    const answer = deferred<CompactionPhase>();

    await reachPreview(h);
    h.cancelReply.current = () => answer.promise;

    const first = h.store.cancel();
    const second = h.store.cancel();

    expect(h.calls.cancel).toHaveLength(1);

    answer.resolve(IDLE);
    await Promise.all([first, second]);

    expect(h.store.getSnapshot()).toBe(IDLE);
  });

  it("leaves at once while preparing and releases the preview that arrives late", async () => {
    const h = harness();
    const answer = deferred<CompactionPhase>();

    h.prepareReply.current = () => answer.promise;

    const preparing = h.store.prepare("conv-1", "agent-1");

    await h.store.cancel();

    expect(h.store.getSnapshot()).toEqual(IDLE);

    answer.resolve(PREVIEW);
    await preparing;

    // The panel is closed, so the preview must not be resurrected; it is released
    // instead of being left pending in the engine.
    expect(h.calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-1" }]);
    expect(h.store.getSnapshot()).toEqual(IDLE);
    expect(h.diagnostics).toContain("COMPACTION_STALE_PREVIEW_DISCARDED");
  });

  it("reports an expired handle instead of treating the cancel as successful", async () => {
    const h = harness();

    await reachPreview(h);
    h.cancelReply.current = async () => EXPIRED;

    const result = await h.store.cancel();

    expect(result).toBe(EXPIRED);
    expect(h.calls.prepare).toHaveLength(1);
  });

  it("releases the handle a zero-row prepare left pending, with one cancel", async () => {
    const h = harness();

    // The shape the parser produces for a successful prepare with no rows: an
    // outcome rather than a preview, and the handle the engine still holds.
    h.prepareReply.current = async () => NOTHING_TO_COMPACT_WITH_HANDLE;

    const phase = await h.store.prepare("conv-1", "agent-1");

    expect(phase).toBe(NOTHING_TO_COMPACT_WITH_HANDLE);
    expect(h.calls.prepare).toHaveLength(1);
    expect(h.calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-empty" }]);
    expect(h.diagnostics).toContain("COMPACTION_UNUSED_PREVIEW_RELEASED");

    // The panel still draws one outcome, not an empty picker.
    expect(phase.kind).toBe("failed");

    // Nothing else spends the handle, so no second release is attempted.
    await h.store.cancel();

    expect(h.calls.cancel).toHaveLength(1);
    expect(h.store.getSnapshot()).toEqual(IDLE);
  });

  it("sends no cancel when a prepare answers an outcome with no handle", async () => {
    const h = harness();

    h.prepareReply.current = async () => NOTHING_TO_COMPACT;

    await h.store.prepare("conv-1", "agent-1");

    // The refusal spelling names no handle: there is nothing to release, and a
    // cancel for nobody's preview would be a command sent on a guess.
    expect(h.calls.cancel).toHaveLength(0);
    expect(h.diagnostics).not.toContain("COMPACTION_UNUSED_PREVIEW_RELEASED");
  });

  it("ignores a prepare that arrives while a cancel is in flight", async () => {
    const h = harness();
    const answer = deferred<CompactionPhase>();

    await reachPreview(h);
    h.cancelReply.current = () => answer.promise;

    const cancelling = h.store.cancel();
    const during = await h.store.prepare("conv-1", "agent-1");

    expect(h.diagnostics).toContain("COMPACTION_PREPARE_DURING_CANCEL");
    expect(h.calls.prepare).toHaveLength(1);
    expect(h.calls.cancel).toHaveLength(1);
    // The refused prepare changed nothing: the phase is still the one the cancel
    // published, and the caller got that same value back.
    expect(during).toBe(h.store.getSnapshot());

    answer.resolve(IDLE);
    await cancelling;

    expect(h.calls.prepare).toHaveLength(1);
  });

  it("publishes a waiting phase for the duration of a cancel, then the answer", async () => {
    const h = harness();
    const answer = deferred<CompactionPhase>();
    const seen: string[] = [];

    await reachPreview(h);
    h.cancelReply.current = () => answer.promise;

    h.store.subscribe(() => {
      seen.push(h.store.getSnapshot().kind);
    });

    const cancelling = h.store.cancel();

    // The handle is being spent, so the preview's controls must not stay on
    // offer: the waiting arm is what the page derives its busy flag from.
    expect(h.store.getSnapshot()).toEqual({ kind: "preparing" });

    answer.resolve(IDLE);
    await cancelling;

    expect(seen).toEqual(["preparing", "idle"]);
    expect(h.store.getSnapshot()).toEqual(IDLE);
  });

  it("drops everything on reset without sending a command", async () => {
    const h = harness();

    await reachPreview(h);
    h.store.reset();

    expect(h.store.getSnapshot()).toEqual(IDLE);
    expect(h.calls.cancel).toHaveLength(0);
  });
});
