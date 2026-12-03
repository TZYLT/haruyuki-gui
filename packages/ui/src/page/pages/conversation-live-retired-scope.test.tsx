// @vitest-environment jsdom
/**
 * Which page may see which retired verdict.
 *
 * A compaction retire is a fact about one conversation, learned by the page that
 * ran the commit and reread by every other page drawing that conversation. The
 * engine gives every agent its own implicit conversation called `default`, so a
 * bare conversation id is not a conversation: a verdict published for one agent's
 * `default` must not retire a block in another agent's `default`, while the two
 * panes of *one* pair must still see one verdict.
 *
 * These cases drive the real hook rather than the store, because the defect they
 * pin lived in the wiring: the hook handed the store the bare conversation id,
 * so two unrelated `default` conversations shared one bucket.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import type { Block } from "@haruyuki/protocol";

import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider } from "../../i18n/index.js";
import type { SendOutcome } from "../use-composer.js";

import { useConversationLive } from "./conversation-live.js";

/** A finished text block, the shape a stream leaves behind. */
function text(id: string, body: string): Block {
  return {
    id,
    messageId: id.split(":")[0] ?? id,
    runId: "run-1",
    role: "assistant",
    type: "text",
    text: body,
    flavor: "markdown",
    status: "complete",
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

/** What one pane must be told to draw its live half. */
interface PaneProps {
  /** A distinct test id, so a case can read each pane separately. */
  readonly label: string;
  readonly conversationId: string;
  /** Omitted means the host cannot name the owner, the legacy path. */
  readonly agentId?: string | null;
  readonly history: readonly Block[];
  /** The commit's start, for the one pane that runs the commit. */
  readonly committing?: unknown;
  /** The read generation the commit's own read publishes, once it lands. */
  readonly read?: number;
}

/** The live half of a page, drawn as the ids it would show. */
function Pane(props: PaneProps): ReactElement {
  const live = useConversationLive(
    {
      conversationId: props.conversationId,
      ...(props.agentId === undefined ? {} : { agentId: props.agentId }),
      send: () => Promise.resolve<SendOutcome>({ kind: "accepted" }),
      stop: (): void => undefined,
      readDraft: () => Promise.resolve(null),
      writeDraft: () => Promise.resolve(),
      ...(props.committing === undefined ? {} : { compactionCommitting: props.committing }),
      ...(props.read === undefined ? {} : { compactionRead: props.read }),
    },
    props.history,
  );

  return <div data-testid={props.label}>{live.blocks.map((block) => block.id).join(",")}</div>;
}

/**
 * Mount a group of panes on one live store and expose the commit's landing.
 *
 * The first render is the state before any commit's read lands; `showCommit`
 * rerenders the same trees with generation 1 published, which is the moment the
 * committing page publishes its verdict.
 *
 * @param blocks the live blocks every pane draws
 * @param panes the pane elements, given the read generation (undefined: none)
 * @returns the ids each pane draws, and the rerender that lands the read
 */
function mountPanes(
  blocks: readonly Block[],
  panes: (read: number | undefined) => ReactElement,
): { readonly showCommit: () => void; readonly ids: (label: string) => string } {
  const tree = (read: number | undefined): ReactElement => (
    <LocaleProvider locale="en">
      <LiveFeedProvider value={liveWith(blocks)}>{panes(read)}</LiveFeedProvider>
    </LocaleProvider>
  );

  const view = render(tree(undefined));

  return {
    showCommit: (): void => {
      act(() => {
        view.rerender(tree(1));
      });
    },
    ids: (label: string): string => screen.getByTestId(label).textContent ?? "",
  };
}

describe("one retired verdict per agent and conversation", () => {
  it("keeps one agent's `default` commit out of another agent's `default`", () => {
    /** The block the committing page's live store holds and the fold replaced. */
    const folded = text("block-of-agent-a:text:0", "folded away");

    const view = mountPanes([folded], (read) => (
      <>
        <Pane
          label="agent-a"
          conversationId="default"
          agentId="agent-a"
          history={[]}
          committing={COMMITTING}
          {...(read === undefined ? {} : { read })}
        />
        <Pane label="agent-b" conversationId="default" agentId="agent-b" history={[]} />
      </>
    ));

    view.showCommit();

    // The committing page retires the block its own read replaced...
    expect(view.ids("agent-a")).toBe("");

    // ...and the other agent's `default` page, which never ran a commit and
    // never saw a read, still draws its own live block.
    expect(view.ids("agent-b")).toBe("block-of-agent-a:text:0");
  });

  it("gives two panes of one pair the same verdict", () => {
    const folded = text("block-of-one-pair:text:0", "folded away");

    const view = mountPanes([folded], (read) => (
      <>
        <Pane
          label="pane-one"
          conversationId="default"
          agentId="agent-a"
          history={[]}
          committing={COMMITTING}
          {...(read === undefined ? {} : { read })}
        />
        <Pane label="pane-two" conversationId="default" agentId="agent-a" history={[]} />
      </>
    ));

    view.showCommit();

    // The mirror page never sees the commit's phase; the shared verdict is how
    // it learns the fold replaced its copy.
    expect(view.ids("pane-one")).toBe("");
    expect(view.ids("pane-two")).toBe("");
  });

  it("keeps the conversation-wide verdict while no owner is named", () => {
    const folded = text("block-unowned:text:0", "folded away");

    const view = mountPanes([folded], (read) => (
      <>
        <Pane
          label="unnamed"
          conversationId="default"
          history={[]}
          committing={COMMITTING}
          {...(read === undefined ? {} : { read })}
        />
        {/* `null` is the page saying it does not know the owner yet. It shares
            the same legacy key as a page that was never taught to pass one. */}
        <Pane label="no-owner-yet" conversationId="default" agentId={null} history={[]} />
      </>
    ));

    view.showCommit();

    expect(view.ids("unnamed")).toBe("");
    expect(view.ids("no-owner-yet")).toBe("");
  });
});
