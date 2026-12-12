// @vitest-environment jsdom
/**
 * What a page draws after a compaction commit.
 *
 * A commit rewrites the conversation on disk and serves the kept messages under
 * the engine's own ids, while the live store still holds the ids the renderer
 * minted for the same sentences. Merging the two by id alone therefore draws a
 * message twice and brings back one the fold removed.
 *
 * The two ends of the mechanism are identities, not clocks: the commit's own
 * start (`committing`) arms a snapshot of what had finished by then, and the
 * authoritative read that follows the receipt applies it. These cases pin both
 * ends with ids taken from a recorded wire: two copies of one sentence have
 * different ids, and a message the reader genuinely sent twice has different ones
 * too.
 */

import { act, render, screen } from "@testing-library/react";
import { StrictMode, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import type { Block } from "@haruyuki/protocol";

import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider } from "../../i18n/index.js";
import type { ConversationTransport } from "../conversation-transport.js";
import type { SendOutcome } from "../use-composer.js";
import { mergeBlocks } from "./conversation-history-live.js";
import { useConversationLive } from "./conversation-live.js";

/** A finished text block, the shape a stream leaves behind. */
function text(
  id: string,
  messageId: string,
  body: string,
  role: "user" | "assistant" = "assistant",
): Block {
  return {
    id,
    messageId,
    runId: "run-1",
    role,
    type: "text",
    text: body,
    flavor: "markdown",
    status: "complete",
  };
}

/** The shell's verbs, none of which these cases drive. */
function transport(): { readonly value: ConversationTransport } {
  return {
    value: {
      conversationId: "conv-1",
      send: () => Promise.resolve<SendOutcome>({ kind: "accepted" }),
      stop: (): void => undefined,
      readDraft: () => Promise.resolve(null),
      writeDraft: () => Promise.resolve(),
    },
  };
}

/** A live store holding exactly the blocks a case seeds. */
function liveWith(blocks: readonly Block[]): LiveFeedValue {
  return {
    blocks,
    streaming: false,
    late: 0,
    apply: (): void => undefined,
    reset: (): void => undefined,
  };
}

/** One commit's phase object, the way the store publishes one transition. */
const COMMITTING = { kind: "committing" };

/** A second commit's phase, a different identity. */
const COMMITTING_AGAIN = { kind: "committing" };

/**
 * The block list of a page whose history swaps under it, drawn as ids.
 *
 * @param props the history, the live blocks and the two ends of the commit
 * @returns the ids the page would draw, in reading order
 */
function IdsProbe(props: {
  readonly conversationId?: string;
  readonly history: readonly Block[];
  readonly live: readonly Block[];
  readonly committing: unknown;
  readonly read: number | undefined;
}): ReactElement {
  const shell = transport();
  const live = useConversationLive(
    {
      ...shell.value,
      ...(props.conversationId === undefined ? {} : { conversationId: props.conversationId }),
      compactionCommitting: props.committing,
      compactionRead: props.read,
    },
    props.history,
  );

  return <div data-testid="ids">{live.blocks.map((block) => block.id).join(",")}</div>;
}

/** The four messages the engine's own read returns after the fixture compaction. */
const COMMITTED_HISTORY: readonly Block[] = [
  text("ui-msg-11:text:0", "ui-msg-11", "juniper"),
  text("ui-msg-10:text:0", "ui-msg-10", "juniper task", "user"),
  text("ui-msg-9:text:0", "ui-msg-9", "amber"),
  {
    id: "ui-msg-12:summary:0",
    messageId: "ui-msg-12",
    runId: null,
    role: "assistant",
    type: "summary",
    summary: "summary",
    raw: { id: "ui-msg-12", message_type: "compaction" },
  },
];

/**
 * The live store the desktop keeps across the commit.
 *
 * The two user blocks carry the ids the renderer minted when it sent them; the
 * engine will never serve those ids, which is why a merge by id appends a second
 * copy of the sentence.
 */
const PRE_COMMIT_LIVE: readonly Block[] = [
  text(
    "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0",
    "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f",
    "amber",
  ),
  text("ui-msg-9:text:0", "ui-msg-9", "amber"),
  text(
    "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0",
    "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09",
    "juniper task",
  ),
  text("ui-msg-11:text:0", "ui-msg-11", "juniper"),
];

/** Mount the probe and hand back a re-render that takes new props. */
function mountIds(history: readonly Block[], live: readonly Block[], conversationId = "conv-test") {
  const element = (props: {
    readonly conversationId?: string;
    readonly history: readonly Block[];
    readonly live: readonly Block[];
    readonly committing: unknown;
    readonly read: number | undefined;
  }): ReactElement => (
    <LocaleProvider locale="en">
      {/* The provider is rebuilt per render so a case can hand the page a new
          live store, the way the desktop boundary does when a pane switches. */}
      <LiveFeedProvider value={liveWith(props.live)}>
        <IdsProbe {...props} />
      </LiveFeedProvider>
    </LocaleProvider>
  );

  const view = render(
    element({ conversationId, history, live, committing: undefined, read: undefined }),
  );

  return {
    ids: (): string => screen.getByTestId("ids").textContent ?? "",
    unmount: (): void => {
      view.unmount();
    },
    show: (next: {
      readonly conversationId?: string;
      readonly history: readonly Block[];
      readonly live: readonly Block[];
      readonly committing: unknown;
      readonly read: number | undefined;
    }): void => {
      // Staying in the same conversation is the default: a case that wants a
      // switch names the other one.
      view.rerender(element({ ...next, conversationId: next.conversationId ?? conversationId }));
    },
  };
}

describe("engine user echoes", () => {
  const prompt = text("ui-msg-1:text:0", "ui-msg-1", "Repeat me", "user");
  const reply = text("ui-msg-2:text:0", "ui-msg-2", "A reply");
  const echo = text("user-msg-uuid:text:0", "user-msg-uuid", "Repeat me", "user");

  it("draws one copy when the durable reply anchors the user echo", () => {
    expect(mergeBlocks([prompt, reply], [echo, reply])).toEqual([prompt, reply]);
  });

  it("keeps a new identical prompt without a shared reply", () => {
    expect(mergeBlocks([prompt, reply], [echo])).toEqual([prompt, reply, echo]);
  });

  it("drops a user echo when history carries an engine recall block and leading whitespace differs", () => {
    const recall: Block = {
      id: "ui-msg-1:recall:0",
      messageId: "ui-msg-1",
      runId: "run-1",
      role: "user",
      type: "recall",
      items: 2,
      transcript: 1,
      memory: 1,
      text: "Automatic recall body",
    };
    const storedPrompt = text("ui-msg-1:text:1", "ui-msg-1", "\nRepeat me", "user");
    const liveEcho = text("user-msg-uuid:text:0", "user-msg-uuid", "Repeat me ", "user");

    expect(mergeBlocks([recall, storedPrompt, reply], [liveEcho, reply])).toEqual([
      recall,
      storedPrompt,
      reply,
    ]);
  });

  it("drops a user echo when both history and live carry the same recall block", () => {
    const recallHistory: Block = {
      id: "ui-msg-1:recall:0",
      messageId: "ui-msg-1",
      runId: "run-1",
      role: "user",
      type: "recall",
      items: 1,
      transcript: 1,
      memory: 0,
      text: "Recalled note",
    };
    const recallLive: Block = {
      id: "user-msg-uuid:recall:0",
      messageId: "user-msg-uuid",
      runId: "run-1",
      role: "user",
      type: "recall",
      items: 1,
      transcript: 1,
      memory: 0,
      text: "Recalled note",
    };

    expect(mergeBlocks([recallHistory, prompt, reply], [recallLive, echo, reply])).toEqual([
      recallHistory,
      prompt,
      reply,
    ]);
  });
});

describe("the history a commit hands back", () => {
  it("replaces the live copies that never carry the engine's ids", () => {
    // The unfiltered merge, for the record: every local id is appended because
    // no read ever served it.
    expect(mergeBlocks(COMMITTED_HISTORY, PRE_COMMIT_LIVE).map((block) => block.id)).toEqual([
      "ui-msg-11:text:0",
      "ui-msg-10:text:0",
      "ui-msg-9:text:0",
      "ui-msg-12:summary:0",
      "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0",
      "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0",
    ]);

    const view = mountIds([], PRE_COMMIT_LIVE, "conv-a");

    // The commit starts: what had finished by then is the snapshot.
    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: COMMITTING, read: undefined });
    });

    // The read it asked for lands.
    act(() => {
      view.show({
        history: COMMITTED_HISTORY,
        live: PRE_COMMIT_LIVE,
        committing: COMMITTING,
        read: 1,
      });
    });

    expect(view.ids()).toBe(
      "ui-msg-11:text:0,ui-msg-10:text:0,ui-msg-9:text:0,ui-msg-12:summary:0",
    );
  });

  it("keeps a block that finished while the commit was being written", () => {
    /** A message that arrived after the commit started and already closed. */
    const during = text("user-msg-mid:text:0", "user-msg-mid", "sent during the commit");

    const view = mountIds([], PRE_COMMIT_LIVE, "conv-b");

    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: COMMITTING, read: undefined });
    });

    // It finishes after the snapshot was taken and is not in the read's page.
    act(() => {
      view.show({
        history: COMMITTED_HISTORY,
        live: [...PRE_COMMIT_LIVE, during],
        committing: COMMITTING,
        read: 1,
      });
    });

    // New content: nothing may retire it, because the fold never saw it.
    expect(view.ids()).toBe(
      "ui-msg-11:text:0,ui-msg-10:text:0,ui-msg-9:text:0,ui-msg-12:summary:0,user-msg-mid:text:0",
    );
  });

  it("keeps the live copies when the compaction was only cancelled", () => {
    const view = mountIds([], PRE_COMMIT_LIVE, "conv-c");

    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: undefined, read: undefined });
    });

    act(() => {
      view.show({
        history: COMMITTED_HISTORY,
        live: PRE_COMMIT_LIVE,
        committing: undefined,
        read: undefined,
      });
    });

    expect(view.ids()).toBe(
      "ui-msg-11:text:0,ui-msg-10:text:0,ui-msg-9:text:0,ui-msg-12:summary:0," +
        "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0," +
        "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0",
    );
  });

  it("applies on the read that follows, even when an earlier one failed", () => {
    const view = mountIds([], PRE_COMMIT_LIVE, "conv-d");

    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: COMMITTING, read: undefined });
    });

    // The read failed: no generation is published, so nothing may be retired.
    expect(view.ids()).toBe(
      "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0,ui-msg-9:text:0," +
        "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0,ui-msg-11:text:0",
    );

    act(() => {
      view.show({
        history: COMMITTED_HISTORY,
        live: PRE_COMMIT_LIVE,
        committing: COMMITTING,
        read: 1,
      });
    });

    expect(view.ids()).toBe(
      "ui-msg-11:text:0,ui-msg-10:text:0,ui-msg-9:text:0,ui-msg-12:summary:0",
    );
  });

  it("does nothing when a history change is not a commit's read", () => {
    const view = mountIds([], PRE_COMMIT_LIVE, "conv-e");

    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: COMMITTING, read: undefined });
    });

    // A paging answer, a loading state, a short-circuited reload: the history
    // changes and no read generation is published. The armed snapshot must stay
    // armed and nothing may be retired.
    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: COMMITTING, read: undefined });
    });

    expect(view.ids()).toBe(
      "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0,ui-msg-9:text:0," +
        "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0,ui-msg-11:text:0",
    );
  });

  it("does not arm when the commit never started", () => {
    const view = mountIds([], PRE_COMMIT_LIVE, "conv-f");

    // A commit that failed before its request was published publishes no
    // `committing` frame. A read generation that arrives anyway must consume
    // nothing, or a later page would silently lose the live copies.
    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: undefined, read: 1 });
    });

    expect(view.ids()).toBe(
      "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0,ui-msg-9:text:0," +
        "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0,ui-msg-11:text:0",
    );
  });

  it("does not carry one commit's snapshot into the next", () => {
    /** The second fold's page: a new summary and one kept assistant message. */
    const secondPage: readonly Block[] = [
      text("ui-msg-11:text:0", "ui-msg-11", "juniper"),
      {
        id: "ui-msg-20:summary:0",
        messageId: "ui-msg-20",
        runId: null,
        role: "assistant",
        type: "summary",
        summary: "second",
        raw: { id: "ui-msg-20", message_type: "compaction" },
      },
    ];

    const view = mountIds([], PRE_COMMIT_LIVE, "conv-g");

    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: COMMITTING, read: undefined });
    });

    act(() => {
      view.show({
        history: COMMITTED_HISTORY,
        live: PRE_COMMIT_LIVE,
        committing: COMMITTING,
        read: 1,
      });
    });

    // The second commit starts with the live store unchanged: its snapshot is
    // taken again, from what has finished at that moment.
    act(() => {
      view.show({
        history: COMMITTED_HISTORY,
        live: PRE_COMMIT_LIVE,
        committing: COMMITTING_AGAIN,
        read: 1,
      });
    });

    act(() => {
      view.show({
        history: secondPage,
        live: PRE_COMMIT_LIVE,
        committing: COMMITTING_AGAIN,
        read: 2,
      });
    });

    expect(view.ids()).toBe("ui-msg-11:text:0,ui-msg-20:summary:0");
  });

  it("filters a retired id even when no history has arrived yet", () => {
    const retired = "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0";

    // The else-branch this pins: a commit can land while the history is still
    // empty, and the local copy it replaced must not come back just because there
    // is nothing to merge it into.
    expect(mergeBlocks([], PRE_COMMIT_LIVE, new Set([retired])).map((block) => block.id)).toEqual([
      "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0",
      "ui-msg-9:text:0",
      "ui-msg-11:text:0",
    ]);
  });

  it("keeps a mirror page's verdict across that page's strict remount", () => {
    /**
     * One conversation, two pages: the first commits, the second mounts under
     * StrictMode, which runs every effect twice (mount, cleanup, mount). A page
     * count that reached zero on the cleanup would delete the first page's
     * verdict, and the second page would reappear with its stale copies.
     */
    const tree = (history: readonly Block[], read: number | undefined): ReactElement => (
      <LocaleProvider locale="en">
        <LiveFeedProvider value={liveWith(PRE_COMMIT_LIVE)}>
          <IdsProbe
            conversationId="conv-strict"
            history={history}
            live={PRE_COMMIT_LIVE}
            committing={COMMITTING}
            read={read}
          />
          <StrictMode>
            <IdsProbe
              conversationId="conv-strict"
              history={[]}
              live={PRE_COMMIT_LIVE}
              committing={undefined}
              read={undefined}
            />
          </StrictMode>
        </LiveFeedProvider>
      </LocaleProvider>
    );

    const view = render(tree([], undefined));

    act(() => {
      view.rerender(tree(COMMITTED_HISTORY, 1));
    });

    const drawn = screen.getAllByTestId("ids").map((node) => node.textContent);

    // The committing page draws the read, and the mirror page -- which never saw
    // the phase -- draws the same retired set instead of its local copies.
    expect(drawn).toEqual([
      "ui-msg-11:text:0,ui-msg-10:text:0,ui-msg-9:text:0,ui-msg-12:summary:0",
      "ui-msg-9:text:0,ui-msg-11:text:0",
    ]);
  });

  it("does not carry a retired set into a later mount of the same conversation", () => {
    const first = mountIds([], PRE_COMMIT_LIVE, "conv-shared");

    act(() => {
      first.show({ history: [], live: PRE_COMMIT_LIVE, committing: COMMITTING, read: undefined });
    });

    act(() => {
      first.show({
        history: COMMITTED_HISTORY,
        live: PRE_COMMIT_LIVE,
        committing: COMMITTING,
        read: 1,
      });
    });

    expect(first.ids()).toBe(
      "ui-msg-11:text:0,ui-msg-10:text:0,ui-msg-9:text:0,ui-msg-12:summary:0",
    );

    first.unmount();

    // A fresh mount of the same conversation is a new page with its own history.
    // Nothing it never committed may be retired for it.
    const second = mountIds([], PRE_COMMIT_LIVE, "conv-shared");

    console.log("SECOND", second.ids());

    expect(second.ids()).toBe(
      "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0,ui-msg-9:text:0," +
        "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0,ui-msg-11:text:0",
    );
  });

  it("does not infer a fold from the history alone", () => {
    /** A message a mirror pane sent while the other page compacted. */
    const during = text("user-msg-mid:text:0", "user-msg-mid", "sent during the commit");

    const view = mountIds([], PRE_COMMIT_LIVE, "conv-mirror");

    // A second page never sees the commit phase. A history that grew a summary
    // row is not by itself proof that this page's blocks are stale, and guessing
    // would retire a message the other pane sent while the engine was writing.
    act(() => {
      view.show({
        history: COMMITTED_HISTORY,
        live: [...PRE_COMMIT_LIVE, during],
        committing: undefined,
        read: undefined,
      });
    });

    expect(view.ids()).toBe(
      "ui-msg-11:text:0,ui-msg-10:text:0,ui-msg-9:text:0,ui-msg-12:summary:0," +
        "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0," +
        "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0,user-msg-mid:text:0",
    );
  });

  it("still merges pages after a commit's read", () => {
    const older: readonly Block[] = [text("ui-msg-1:text:0", "ui-msg-1", "oldest")];

    const view = mountIds([], PRE_COMMIT_LIVE, "conv-i");

    act(() => {
      view.show({ history: [], live: PRE_COMMIT_LIVE, committing: COMMITTING, read: undefined });
    });

    act(() => {
      view.show({
        history: COMMITTED_HISTORY,
        live: PRE_COMMIT_LIVE,
        committing: COMMITTING,
        read: 1,
      });
    });

    // Paging still works: an older page is prepended and the retired ids stay out.
    act(() => {
      view.show({
        history: [...older, ...COMMITTED_HISTORY],
        live: PRE_COMMIT_LIVE,
        committing: COMMITTING,
        read: 1,
      });
    });

    expect(view.ids()).toBe(
      "ui-msg-1:text:0,ui-msg-11:text:0,ui-msg-10:text:0,ui-msg-9:text:0,ui-msg-12:summary:0",
    );
  });
});
