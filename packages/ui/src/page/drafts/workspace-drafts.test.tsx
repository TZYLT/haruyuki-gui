// @vitest-environment jsdom
/**
 * The draft lifecycle's sharp edges, driven through the page and its composer.
 *
 * The happy path -- type, mirror, debounce, write -- is covered where the page is
 * tested. What needs its own cases is what happens around a send and around the
 * last view closing, because those are the moments a wrong clear or a missing
 * release is invisible until a reader loses text or a window keeps a
 * conversation's attachments alive. Each case fails when its guard is removed.
 */

import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Block } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import { createDraftShare, type DraftShare } from "./draft-share.js";
import type { AttachmentMemoryPort, DraftKeyOf } from "./workspace-drafts.js";
import type { SendOutcome } from "../use-composer.js";

import { useConversationLive } from "../pages/conversation-live.js";

/** Short enough that a test does not wait out the product's own delay. */
const DRAFT_DELAY_MS = 5;

/** The live half's history input, which these cases do not exercise. */
const NO_BLOCKS: readonly Block[] = [];

/**
 * The text the "edit" control writes while a send is in flight.
 *
 * A send disables the box, so the only way to change the draft during the wait is
 * through the page -- another panel, a command, a restored value. The control is
 * that writer, and it is the page's own `setDraft`.
 */
const EDITED_DURING_SEND = "edited while the send was in flight";

/** The transport verbs one mounting needs, with what the shell recorded. */
interface Shell {
  readonly readDraft: (persistKey: string) => Promise<string | null>;
  readonly writeDraft: (persistKey: string, text: string) => Promise<void>;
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
    readonly readDraft?: (persistKey: string) => Promise<string | null>;
    readonly writeDraft?: (persistKey: string, text: string) => Promise<void>;
    readonly send?: (text: string) => Promise<SendOutcome>;
  } = {},
): Shell {
  const sent: string[] = [];
  const written: Array<[string, string]> = [];

  return {
    readDraft: options.readDraft ?? (() => Promise.resolve<string | null>(null)),
    writeDraft:
      options.writeDraft ??
      ((persistKey, text) => {
        written.push([persistKey, text]);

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
  readonly share: DraftShare;
  readonly active: boolean;
  readonly conversationId: string | null;
  readonly shell: Shell;
  readonly agentId?: string | null;
  readonly draftKeyOf?: DraftKeyOf;
  readonly attachments?: AttachmentMemoryPort;
  readonly compactionBusy?: boolean;
  /** Whether the panel offers the "write through the page" control. */
  readonly editableDuringSend?: boolean;
  /** The text that control writes, for a case about the same text retyped. */
  readonly editText?: string;
  /** How long the write waits; a case about a closing window must not wait it out. */
  readonly draftDelayMs?: number;
}

/**
 * One panel: the live half plus the composer it feeds.
 *
 * @param props the store, the identity and the focus flag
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
      drafts: share,
      draftDelayMs: props.draftDelayMs ?? DRAFT_DELAY_MS,
      agentId: props.agentId,
      ...(props.draftKeyOf === undefined ? {} : { draftKeyOf: props.draftKeyOf }),
      ...(props.attachments === undefined ? {} : { attachments: props.attachments }),
      ...(props.compactionBusy === undefined ? {} : { compactionBusy: props.compactionBusy }),
    },
    NO_BLOCKS,
  );

  return (
    <section data-testid={id}>
      <span data-testid={`${id}-role`}>{live.locked ? "reader" : "writer"}</span>
      {props.editableDuringSend === true ? (
        <button
          type="button"
          data-testid={`${id}-edit`}
          onClick={() => live.setDraft(props.editText ?? EDITED_DURING_SEND)}
        >
          edit
        </button>
      ) : null}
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

/** Mount one panel with the locale its composer reads. */
function mountPanel(props: PanelProps): ReactElement {
  return (
    <LocaleProvider locale="zh-CN">
      <Panel {...props} />
    </LocaleProvider>
  );
}

/** The textarea inside one panel. */
function inputOf(id: string): HTMLTextAreaElement {
  return within(screen.getByTestId(id)).getByTestId("composer-input") as HTMLTextAreaElement;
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

/** Press Enter in one panel, the way the reader sends. */
async function pressEnter(id: string): Promise<void> {
  await act(async () => {
    inputOf(id).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

/**
 * What a confirmed send is allowed to clear.
 *
 * The engine's answer arrives after the keystroke. Only the exact version that
 * was submitted may be cleared; anything the reader did in the meantime is a new
 * draft, and a failed, rejected or blocked send never submitted anything at all.
 */
describe("what a confirmed send clears", () => {
  it("keeps a draft edited while the send was in flight", async () => {
    const share = createDraftShare();
    const written: Array<[string, string]> = [];
    let settle: ((outcome: SendOutcome) => void) | undefined;

    const verbs = shell({
      readDraft: () => Promise.resolve<string | null>("first"),
      writeDraft: (persistKey, text) => {
        written.push([persistKey, text]);

        return Promise.resolve();
      },
      send: () =>
        new Promise<SendOutcome>((resolve) => {
          settle = resolve;
        }),
    });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
        editableDuringSend: true,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").value).toBe("first");
    });

    await pressEnter("only");

    expect(inputOf("only").disabled).toBe(true);

    // The reader (or another writer on this page) changes the draft before the
    // engine answers. This is the text that must survive the acknowledgement.
    act(() => {
      screen.getByTestId("only-edit").click();
    });

    await waitFor(() => {
      expect(inputOf("only").value).toBe(EDITED_DURING_SEND);
    });

    await act(async () => {
      settle?.({ kind: "accepted" });
      await Promise.resolve();
    });

    expect(inputOf("only").value).toBe(EDITED_DURING_SEND);
    expect(share.get("conv-1")).toBe(EDITED_DURING_SEND);
    expect(written).not.toContainEqual(["conv-1", ""]);
  });

  it("keeps the same text when the reader typed it again during the send", async () => {
    const share = createDraftShare();
    const written: Array<[string, string]> = [];
    let settle: ((outcome: SendOutcome) => void) | undefined;

    const verbs = shell({
      readDraft: () => Promise.resolve<string | null>("first"),
      writeDraft: (persistKey, text) => {
        written.push([persistKey, text]);

        return Promise.resolve();
      },
      send: () =>
        new Promise<SendOutcome>((resolve) => {
          settle = resolve;
        }),
    });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
        editableDuringSend: true,
        // The reader deletes the sentence and types exactly the same words
        // again: the text is equal, but it is not the version that was sent.
        editText: "first",
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").value).toBe("first");
    });

    await pressEnter("only");

    act(() => {
      screen.getByTestId("only-edit").click();
    });

    await act(async () => {
      settle?.({ kind: "accepted" });
      await Promise.resolve();
    });

    expect(inputOf("only").value).toBe("first");
    expect(share.get("conv-1")).toBe("first");
    expect(written).not.toContainEqual(["conv-1", ""]);
  });

  it("keeps the text when the engine refused the send", async () => {
    const share = createDraftShare();
    const verbs = shell({
      readDraft: () => Promise.resolve<string | null>("please retry"),
      send: () => Promise.resolve<SendOutcome>({ kind: "failed", reason: "the engine refused" }),
    });

    render(mountPanel({ id: "only", share, active: true, conversationId: "conv-1", shell: verbs }));

    await waitFor(() => {
      expect(inputOf("only").value).toBe("please retry");
    });

    await pressEnter("only");

    await waitFor(() => {
      expect(screen.getByTestId("composer-hint").textContent).toContain("the engine refused");
    });

    expect(inputOf("only").value).toBe("please retry");
    expect(share.get("conv-1")).toBe("please retry");
    expect(verbs.written).not.toContainEqual(["conv-1", ""]);
  });

  it("keeps the text when the send was cancelled by the transport", async () => {
    const share = createDraftShare();
    const verbs = shell({
      readDraft: () => Promise.resolve<string | null>("still mine"),
      send: () => Promise.reject(new Error("the request was cancelled")),
    });

    render(mountPanel({ id: "only", share, active: true, conversationId: "conv-1", shell: verbs }));

    await waitFor(() => {
      expect(inputOf("only").value).toBe("still mine");
    });

    await pressEnter("only");

    await waitFor(() => {
      expect(screen.getByTestId("composer-hint").textContent).toContain("cancelled");
    });

    expect(inputOf("only").value).toBe("still mine");
    expect(share.get("conv-1")).toBe("still mine");
    expect(verbs.written).not.toContainEqual(["conv-1", ""]);
  });

  it("keeps the text while a compaction is in flight", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("held") });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
        compactionBusy: true,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").value).toBe("held");
    });

    expect(inputOf("only").readOnly).toBe(true);

    await pressEnter("only");

    // The history the box would send into is being rewritten: nothing was sent
    // and nothing may be cleared.
    expect(verbs.sent).toEqual([]);
    expect(inputOf("only").value).toBe("held");
    expect(share.get("conv-1")).toBe("held");
  });
});

/**
 * The attachment memory a view holds.
 *
 * The attachments belong to another module; this page only says when a view of a
 * pair opens and closes, and the last view to close is the one that lets the
 * memory go.
 */
describe("the attachment memory of a conversation", () => {
  it("retains once for two views and releases when the last one closes", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });
    const port = { retain: vi.fn(), release: vi.fn() };
    const pair = { agentId: "agent-ana", conversationId: "default" };

    const tree = (withMirror: boolean): ReactElement => (
      <>
        {mountPanel({
          id: "left",
          share,
          active: true,
          conversationId: "default",
          agentId: pair.agentId,
          shell: verbs,
          attachments: port,
        })}
        {withMirror
          ? mountPanel({
              id: "right",
              share,
              active: false,
              conversationId: "default",
              agentId: pair.agentId,
              shell: verbs,
              attachments: port,
            })
          : null}
      </>
    );

    const { rerender, unmount } = render(tree(true));

    await waitFor(() => {
      expect(inputOf("left").value).toBe("");
      expect(inputOf("right").value).toBe("");
    });

    // Two views, one memory: the second panel shares what the first retained
    // rather than asking the host to hold the pair twice.
    expect(port.retain).toHaveBeenCalledTimes(1);
    expect(port.retain).toHaveBeenCalledWith(pair);
    expect(port.release).not.toHaveBeenCalled();

    // Closing the mirror is not the last view: the conversation is still open,
    // and its attachments must still be there for the panel that remains.
    rerender(tree(false));

    expect(port.release).not.toHaveBeenCalled();

    unmount();

    expect(port.release).toHaveBeenCalledTimes(1);
    expect(port.release).toHaveBeenCalledWith(pair);
  });

  it("pairs every open with one close, with nothing left behind", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });
    const port = { retain: vi.fn(), release: vi.fn() };

    const open = (): ReturnType<typeof render> =>
      render(
        mountPanel({
          id: "only",
          share,
          active: true,
          conversationId: "conv-1",
          agentId: "agent-ana",
          shell: verbs,
          attachments: port,
        }),
      );

    const first = open();

    await waitFor(() => {
      expect(port.retain).toHaveBeenCalledTimes(1);
    });

    first.unmount();

    expect(port.release).toHaveBeenCalledTimes(1);

    // Reopening a conversation the memory was released for retains it again
    // instead of trusting a count that outlived the view.
    const second = open();

    await waitFor(() => {
      expect(port.retain).toHaveBeenCalledTimes(2);
    });

    expect(port.release).toHaveBeenCalledTimes(1);

    second.unmount();

    expect(port.release).toHaveBeenCalledTimes(2);
  });

  it("does nothing when the host injected no memory", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });

    const { unmount } = render(
      mountPanel({ id: "only", share, active: true, conversationId: "conv-1", shell: verbs }),
    );

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("empty");
    });

    // No port is the ordinary case for a host that keeps no attachment memory:
    // mounting and closing the view must not throw or wait on one.
    expect(() => unmount()).not.toThrow();
  });
});

/**
 * The host's draft key mapping.
 *
 * A host decides what a draft is called, and its own snapshot writes use that
 * same name: the store slot and the file key are one decision. A host that
 * injects nothing keeps the conversation id it has always used, whether or not
 * the page can name the conversation's owner.
 */
describe("the host's draft key mapping", () => {
  it("stores the draft under the host's key in memory and on disk", async () => {
    const share = createDraftShare();
    const readKeys: string[] = [];
    const written: Array<[string, string]> = [];
    const draftKeyOf: DraftKeyOf = (pair) => `${pair.agentId ?? "unowned"}#${pair.conversationId}`;

    const verbs = shell({
      readDraft: (persistKey) => {
        readKeys.push(persistKey);

        return Promise.resolve<string | null>("stored");
      },
      writeDraft: (persistKey, text) => {
        written.push([persistKey, text]);

        return Promise.resolve();
      },
    });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "default",
        agentId: "agent-ana",
        shell: verbs,
        draftKeyOf,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").value).toBe("stored");
    });

    typeInto("only", "typed here");

    await waitFor(() => {
      expect(written).toContainEqual(["agent-ana#default", "typed here"]);
    });

    expect(readKeys).toEqual(["agent-ana#default"]);
    // The slot is the host's key: the same string its own snapshot writes use.
    expect(share.get(draftKeyOf({ agentId: "agent-ana", conversationId: "default" }))).toBe(
      "typed here",
    );
    expect(share.get("default")).toBeUndefined();
  });

  it("keeps the conversation id when the host injects no mapping and the page names an owner", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "default",
        agentId: "agent-ana",
        shell: verbs,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    act(() => {
      share.set("default", "a draft the host restored");
    });

    // The owner on the page does not rename the slot: a host that keys drafts
    // by conversation id publishes and reads one key, and the page reads it.
    await waitFor(() => {
      expect(inputOf("only").value).toBe("a draft the host restored");
    });

    expect(share.get("default")).toBe("a draft the host restored");
  });

  it("hands the host the pair with a null owner when the page cannot name one", async () => {
    const share = createDraftShare();
    const pairs: Array<{ agentId: string | null; conversationId: string }> = [];
    const draftKeyOf: DraftKeyOf = (pair) => {
      pairs.push({ ...pair });

      return pair.conversationId;
    };

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: shell(),
        draftKeyOf,
      }),
    );

    await waitFor(() => {
      expect(pairs.length).toBeGreaterThan(0);
    });

    // `undefined` reaches the host as `null`: one spelling for "no owner", so a
    // mapping never has to branch on two.
    expect(pairs[0]).toEqual({ agentId: null, conversationId: "conv-1" });
  });
});

/**
 * The draft a closing window must not lose.
 *
 * Closing the window destroys the renderer, so a write still inside the 500 ms
 * debounce is the reader's last sentence. Both moments a page gets on the way out
 * are covered: `pagehide` for an unload, and `visibilitychange` to hidden for a
 * window that is put away without a page teardown. Either one has to hand the
 * newest text to the host's existing draft channel immediately. There is no
 * second channel and no synchronous one, so the submission is best effort by
 * design -- the page may be gone before the main process answers, which is why
 * the main process also drains the draft store on the way out.
 */
describe("the draft a closing window submits", () => {
  /** Long enough that no case below can wait the debounce out by accident. */
  const NEVER_SOON_MS = 60_000;

  it("writes the pending draft immediately when the page is unloaded", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
        draftDelayMs: NEVER_SOON_MS,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    typeInto("only", "the last sentence before the window closed");

    // Nothing reached the host yet: this is the write the old lifecycle dropped
    // when the renderer went away with the timer still armed.
    expect(verbs.written).toEqual([]);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(verbs.written).toEqual([["conv-1", "the last sentence before the window closed"]]);
  });

  it("submits the newest text, not the text the debounce was scheduled with", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
        draftDelayMs: NEVER_SOON_MS,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    typeInto("only", "a first sentence");
    typeInto("only", "a first sentence, and then one more");

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(verbs.written).toEqual([["conv-1", "a first sentence, and then one more"]]);
  });

  it("does not bring back a draft a confirmed send already cleared", async () => {
    const share = createDraftShare();
    const verbs = shell({
      readDraft: () => Promise.resolve<string | null>("the sentence that was sent"),
      send: () => Promise.resolve<SendOutcome>({ kind: "accepted" }),
    });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
        draftDelayMs: NEVER_SOON_MS,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").value).toBe("the sentence that was sent");
    });

    await pressEnter("only");

    await waitFor(() => {
      expect(share.get("conv-1")).toBe("");
    });

    // The clear is the only write that has happened; the unload must not add the
    // sent sentence back to the file.
    expect(verbs.written).toEqual([["conv-1", ""]]);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(verbs.written).toEqual([["conv-1", ""]]);
  });

  it("writes nothing and blocks nothing when no draft is waiting", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    const { unmount } = render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
        draftDelayMs: NEVER_SOON_MS,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(verbs.written).toEqual([]);
    expect(() => unmount()).not.toThrow();
  });

  it("writes the pending draft when the page is hidden, not only when it is torn down", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
        draftDelayMs: NEVER_SOON_MS,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    typeInto("only", "typed while the window had focus");

    expect(verbs.written).toEqual([]);

    const ownVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });

    try {
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    } finally {
      if (ownVisibility === undefined) {
        delete (document as unknown as Record<string, unknown>)["visibilityState"];
      } else {
        Object.defineProperty(document, "visibilityState", ownVisibility);
      }
    }

    expect(verbs.written).toEqual([["conv-1", "typed while the window had focus"]]);
  });
});
