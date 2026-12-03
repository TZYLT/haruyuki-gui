// @vitest-environment jsdom
/**
 * Two panels of one conversation, and the single writer between them.
 *
 * The page still mounts one panel per instance, so the behaviour that matters
 * cannot be seen from a single page test: a keystroke in the focused panel has
 * to reach the other panel on the next frame, the unfocused one must not accept
 * typing, and handing focus over must take effect without a confirmation step.
 * Those are properties of the live half plus the composer, so this file drives
 * the hook directly with two mountings that share one draft store.
 *
 * The other half is what the draft is allowed to be at each moment: unread is
 * marked rather than drawn as an empty box, a composing string never reaches the
 * store, and a send clears the shared text at once instead of after the typing
 * debounce.
 *
 * Which slot a draft lives in -- the host's key mapping, the owner on a scoped
 * key, and the editor's bare id -- is a separate concern with its own file,
 * `conversation-draft-panels-scope.test.tsx`. The harness below carries the
 * owner and mapping options so both files mount the same panel.
 */

import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import type { Block } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import { createDraftShare, DraftShareProvider, type DraftShare } from "../drafts/index.js";
import type { DraftKeyOf } from "../drafts/workspace-drafts.js";
import type { SendOutcome } from "../use-composer.js";

import { UNCONNECTED_DRAFT_KEY, useConversationLive } from "./conversation-live.js";

/** Short enough that a test does not wait out the product's own delay. */
const DRAFT_DELAY_MS = 5;

/** The live half's history input, which these cases do not exercise. */
const NO_BLOCKS: readonly Block[] = [];

/** The transport verbs one mounting needs, with what the shell recorded. */
interface Shell {
  readonly readDraft: (conversationId: string) => Promise<string | null>;
  readonly writeDraft: (conversationId: string, text: string) => Promise<void>;
  readonly send: (text: string) => Promise<SendOutcome>;
  readonly stop: () => void;
  readonly sent: string[];
  readonly written: Array<[string, string]>;
}

/**
 * A shell that records what the page asked for.
 *
 * @param options overrides for the read, the write and the send
 * @returns the verbs plus the recordings the assertions read
 */
function shell(
  options: {
    readonly readDraft?: (conversationId: string) => Promise<string | null>;
    readonly writeDraft?: (conversationId: string, text: string) => Promise<void>;
    readonly send?: (text: string) => Promise<SendOutcome>;
  } = {},
): Shell {
  const sent: string[] = [];
  const written: Array<[string, string]> = [];

  return {
    readDraft: options.readDraft ?? (() => Promise.resolve<string | null>(null)),
    writeDraft:
      options.writeDraft ??
      ((conversationId, text) => {
        written.push([conversationId, text]);

        return Promise.resolve();
      }),
    send:
      options.send ??
      ((text) => {
        sent.push(text);

        return Promise.resolve<SendOutcome>({ kind: "accepted" });
      }),
    stop: () => undefined,
    sent,
    written,
  };
}

/** Props of one mounted panel. */
interface PanelProps {
  readonly id: string;
  /** The share to pass explicitly, or `null` to take the provided one. */
  readonly share: DraftShare | null;
  readonly active: boolean;
  readonly conversationId: string | null;
  readonly shell: Shell;
  /** The owner of the conversation, when this case names one. */
  readonly agentId?: string | null;
  /** The host's key mapping, when this case is the desktop shell's. */
  readonly draftKeyOf?: DraftKeyOf;
}

/**
 * One panel: the live half plus the composer it feeds.
 *
 * @param props the identity, the shared store and the focus flag
 * @returns the panel element
 */
function Panel(props: PanelProps): ReactElement {
  const { id, share, active, conversationId, shell: verbs } = props;
  const live = useConversationLive(
    {
      conversationId,
      send: verbs.send,
      stop: verbs.stop,
      readDraft: verbs.readDraft,
      writeDraft: verbs.writeDraft,
      active,
      drafts: share ?? undefined,
      draftDelayMs: DRAFT_DELAY_MS,
      // `undefined` is the page that has not been told about owners: the editor's
      // panel. A case that names an owner is the desktop's path.
      agentId: props.agentId,
      ...(props.draftKeyOf === undefined ? {} : { draftKeyOf: props.draftKeyOf }),
    },
    NO_BLOCKS,
  );

  return (
    <section data-testid={id}>
      <span data-testid={`${id}-role`}>{live.locked ? "reader" : "writer"}</span>
      <Composer
        value={live.draft}
        onChange={live.setDraft}
        onSend={live.submit}
        onStop={live.composer.stop}
        state={live.composer.state}
        locked={live.locked}
        error={live.composer.error}
      />
    </section>
  );
}

/** The textarea inside one panel. */
function inputOf(id: string): HTMLTextAreaElement {
  return within(screen.getByTestId(id)).getByTestId("composer-input") as HTMLTextAreaElement;
}

/** What one panel is allowed to do. */
function roleOf(id: string): string | null {
  return screen.getByTestId(`${id}-role`).textContent;
}

/** Put text into a box the way typing would. */
function typeInto(id: string, text: string): void {
  const box = inputOf(id);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

  act(() => {
    setter?.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Start a composition with a candidate string, as an IME would. */
function composeInto(id: string, candidate: string): void {
  const box = inputOf(id);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

  act(() => {
    box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });

  act(() => {
    setter?.call(box, candidate);
    // The candidate is compose-time text, and the event says so: a change
    // without that flag is the reader's committed text and is written.
    box.dispatchEvent(
      new InputEvent("input", { bubbles: true, data: candidate, isComposing: true }),
    );
  });
}

/** Commit the candidate, as the IME does when the reader picks it. */
function commitComposition(id: string, committed: string): void {
  const box = inputOf(id);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

  act(() => {
    setter?.call(box, committed);
    box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
}

/** Mount one panel with the locale its composer reads. */
function mountPanel(props: PanelProps): ReactElement {
  return (
    <LocaleProvider locale="zh-CN">
      <Panel {...props} />
    </LocaleProvider>
  );
}

describe("two panels of one conversation", () => {
  it("mirrors the draft and lets only the focused panel write", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });

    render(
      <>
        {mountPanel({ id: "left", share, active: true, conversationId: "conv-1", shell: verbs })}
        {mountPanel({ id: "right", share, active: false, conversationId: "conv-1", shell: verbs })}
      </>,
    );

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("empty");
    });

    expect(roleOf("left")).toBe("writer");
    expect(roleOf("right")).toBe("reader");
    expect(inputOf("left").readOnly).toBe(false);
    expect(inputOf("right").readOnly).toBe(true);

    typeInto("left", "hello");

    // The unfocused panel is a mirror, not a copy that fills a moment later: it
    // reads the same store, so one write is one render on both sides.
    await waitFor(() => {
      expect(inputOf("right").value).toBe("hello");
    });

    expect(inputOf("left").value).toBe("hello");
    expect(share.get("conv-1")).toBe("hello");
  });

  it("hands the writing over when focus moves, with nothing to confirm", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });

    const tree = (leftHasFocus: boolean): ReactElement => (
      <>
        {mountPanel({
          id: "left",
          share,
          active: leftHasFocus,
          conversationId: "conv-1",
          shell: verbs,
        })}
        {mountPanel({
          id: "right",
          share,
          active: !leftHasFocus,
          conversationId: "conv-1",
          shell: verbs,
        })}
      </>
    );

    const { rerender } = render(tree(true));

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("empty");
    });

    expect(inputOf("right").readOnly).toBe(true);

    rerender(tree(false));

    await waitFor(() => {
      expect(inputOf("right").readOnly).toBe(false);
    });

    expect(inputOf("left").readOnly).toBe(true);

    typeInto("right", "now mine");

    await waitFor(() => {
      expect(inputOf("left").value).toBe("now mine");
    });

    // Focus is the confirmation. A "the input moved" sentence would be a second
    // explanation for something the reader can see.
    expect(screen.queryByTestId("composer-hint")).toBeNull();
  });

  it("keeps a composing string out of the other panel until it is committed", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    render(
      <>
        {mountPanel({ id: "left", share, active: true, conversationId: "conv-1", shell: verbs })}
        {mountPanel({ id: "right", share, active: false, conversationId: "conv-1", shell: verbs })}
      </>,
    );

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("absent");
    });

    composeInto("left", "nihao");

    // Half-typed pinyin is the IME's candidate, not the draft: it stays in the
    // box that is composing and reaches neither the store nor the other panel.
    expect(inputOf("right").value).toBe("");
    expect(share.get("conv-1")).toBeNull();

    commitComposition("left", "你好");

    await waitFor(() => {
      expect(inputOf("right").value).toBe("你好");
    });

    expect(share.get("conv-1")).toBe("你好");
  });

  it("leaves a failed read usable and marked instead of claiming an empty draft", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.reject(new Error("no channel")) });

    render(mountPanel({ id: "only", share, active: true, conversationId: "conv-1", shell: verbs }));

    // Let the rejection land: the read is over and failed, and the state must
    // stay "unread" rather than becoming "none stored" (which a later read
    // could no longer fill).
    await act(async () => undefined);

    expect(inputOf("only").getAttribute("data-draft-state")).toBe("unread");
    expect(inputOf("only").readOnly).toBe(false);

    typeInto("only", "typed anyway");

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("text");
    });

    expect(share.get("conv-1")).toBe("typed anyway");
  });

  it("clears the shared draft and writes the clear at once after a send", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("hi") });

    render(mountPanel({ id: "only", share, active: true, conversationId: "conv-1", shell: verbs }));

    await waitFor(() => {
      expect(inputOf("only").value).toBe("hi");
    });

    await act(async () => {
      inputOf("only").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(verbs.sent).toEqual(["hi"]);
    expect(share.get("conv-1")).toBe("");

    await waitFor(() => {
      expect(inputOf("only").value).toBe("");
    });

    // The clear is written immediately rather than through the typing debounce:
    // a reader who sends and closes at once must not get the sentence back.
    expect(verbs.written).toContainEqual(["conv-1", ""]);
  });

  it("does not send from a panel that does not have the focus", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("held") });

    render(
      mountPanel({ id: "only", share, active: false, conversationId: "conv-1", shell: verbs }),
    );

    await waitFor(() => {
      expect(inputOf("only").value).toBe("held");
    });

    expect(inputOf("only").readOnly).toBe(true);

    await act(async () => {
      inputOf("only").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(verbs.sent).toEqual([]);
  });

  it("writes the draft once the typing pauses", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    render(mountPanel({ id: "only", share, active: true, conversationId: "conv-1", shell: verbs }));

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    typeInto("only", "a");
    typeInto("only", "ab");

    await waitFor(() => {
      expect(verbs.written).toContainEqual(["conv-1", "ab"]);
    });

    // One timer for the burst, and it carries the last text, not the first.
    expect(verbs.written.some(([, text]) => text === "a")).toBe(false);
  });

  it("hands text typed before a conversation exists to the conversation that appears", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("stored") });

    const tree = (conversationId: string | null): ReactElement =>
      mountPanel({ id: "only", share, active: true, conversationId, shell: verbs });

    const { rerender } = render(tree(null));

    typeInto("only", "before the conversation");

    expect(share.get(UNCONNECTED_DRAFT_KEY)).toBe("before the conversation");

    rerender(tree("conv-1"));

    // The typed text is the only copy, so it wins over the stored draft.
    await waitFor(() => {
      expect(inputOf("only").value).toBe("before the conversation");
    });

    expect(share.get("conv-1")).toBe("before the conversation");
  });

  it("takes the share from the provider when the page was not handed one", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });

    render(
      <LocaleProvider locale="zh-CN">
        <DraftShareProvider share={share}>
          <Panel id="left" share={null} active conversationId="conv-1" shell={verbs} />
          <Panel id="right" share={null} active={false} conversationId="conv-1" shell={verbs} />
        </DraftShareProvider>
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("left", "through the provider");

    await waitFor(() => {
      expect(inputOf("right").value).toBe("through the provider");
    });

    expect(inputOf("right").readOnly).toBe(true);
  });

  it("prefers an explicitly passed share over the provided one", async () => {
    const provided = createDraftShare();
    const explicit = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    render(
      <LocaleProvider locale="zh-CN">
        <DraftShareProvider share={provided}>
          <Panel id="only" share={explicit} active conversationId="conv-1" shell={verbs} />
        </DraftShareProvider>
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    typeInto("only", "explicit");

    await waitFor(() => {
      expect(explicit.get("conv-1")).toBe("explicit");
    });

    expect(provided.get("conv-1")).toBeUndefined();
  });

  it("keeps a page writable when it has not been told about focus", () => {
    const share = createDraftShare();
    const verbs = shell();

    function Unwired(): ReactElement {
      const live = useConversationLive(
        {
          conversationId: "conv-1",
          send: verbs.send,
          stop: verbs.stop,
          readDraft: verbs.readDraft,
          writeDraft: verbs.writeDraft,
          drafts: share,
        },
        NO_BLOCKS,
      );

      return <span data-testid="role">{live.locked ? "reader" : "writer"}</span>;
    }

    render(<Unwired />);

    // A page whose host has not learned to pass `active` must keep working: a
    // missing fact is not "unfocused", and locking on it would make an update a
    // silent outage.
    expect(screen.getByTestId("role").textContent).toBe("writer");
  });

  it("keeps two pages without a provider apart instead of pretending to share", async () => {
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });

    render(
      <LocaleProvider locale="zh-CN">
        <Panel id="left" share={null} active conversationId="conv-1" shell={verbs} />
        <Panel id="right" share={null} active={false} conversationId="conv-1" shell={verbs} />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("left", "private");

    await waitFor(() => {
      expect(inputOf("left").value).toBe("private");
    });

    // Each page fell back to its own store, so the second panel stays where its
    // own read left it. This is the degraded path, and the assertion states its
    // limit rather than hiding it: only a provided share makes panels agree.
    expect(inputOf("right").value).toBe("");
  });
});

/**
 * What a page does with a draft whose write is still ticking.
 *
 * The write is debounced so a fast typist does not write the file once per key.
 * The debounce must never be the reason a sentence is lost: moving the box to
 * another conversation is not the reader deleting what they typed there.
 */
describe("a pending draft write across conversations", () => {
  /** Mount one panel whose conversation the case can change. */
  const tree = (conversationId: string, share: DraftShare, verbs: Shell): ReactElement =>
    mountPanel({ id: "only", share, active: true, conversationId, shell: verbs });

  it("writes the old conversation's draft before the page moves to another", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });
    const { rerender } = render(tree("conv-a", share, verbs));

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("only", "typed in a");
    rerender(tree("conv-b", share, verbs));

    // The keystroke below is what used to discard the old write: scheduling the new
    // conversation's debounce cancelled the pending one. The switch has to have
    // flushed it already.
    typeInto("only", "typed in b");

    await waitFor(() => {
      expect(verbs.written).toContainEqual(["conv-a", "typed in a"]);
    });

    await waitFor(() => {
      expect(verbs.written).toContainEqual(["conv-b", "typed in b"]);
    });
  });

  it("moves to the new conversation when the flush fails", async () => {
    const share = createDraftShare();
    const verbs = shell({
      readDraft: () => Promise.resolve<string | null>(""),
      writeDraft: () => Promise.reject(new Error("the disk is gone")),
    });
    const { rerender } = render(tree("conv-a", share, verbs));

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("only", "a text");
    rerender(tree("conv-b", share, verbs));
    typeInto("only", "b text");

    // A failed flush is a lost draft on disk, not a page that refuses to move: the
    // reader's new conversation is still theirs to type into.
    await waitFor(() => {
      expect(share.get("conv-b")).toBe("b text");
    });

    expect(inputOf("only").value).toBe("b text");
  });
});
