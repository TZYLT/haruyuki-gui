// @vitest-environment jsdom
/**
 * Which slot a page reads: the key its host publishes under.
 *
 * The draft store must be keyed by the same string the host writes, or a draft
 * the host restores is silently ignored. The desktop's file layout puts the
 * owner into an implicit `default` key, so the desktop injects a scoped mapping
 * and two agents' boxes are two drafts. The editor keys its files by
 * conversation id alone and publishes snapshots under that id, so a page that
 * names the owner still reads the one slot the host writes.
 *
 * These cases drive the page through the store: the second agent's box must not
 * show the first agent's sentence, a draft typed before the owner was known must
 * not be lost when it arrives, the editor's slot must stay the bare id, and a
 * remount must land on the same slot the host wrote.
 *
 * The panel harness is repeated here rather than imported from
 * `conversation-draft-panels.test.tsx`: importing a test file from a test file
 * would register that file's cases a second time. The panel-behaviour cases stay
 * in that file; this one owns the key-mapping cases.
 */

import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import type { Block } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import { UNCONNECTED_DRAFT_KEY as UNCONNECTED_SCOPE_KEY } from "../drafts/draft-scope.js";
import { createDraftShare, type DraftShare } from "../drafts/index.js";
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

/** Put text into a box the way typing would. */
function typeInto(id: string, text: string): void {
  const box = inputOf(id);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

  act(() => {
    setter?.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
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

describe("the draft slot follows the host's key mapping", () => {
  /** The desktop shell's mapping: the owner is part of a `default` key. */
  const scopedDraftKeyOf: DraftKeyOf = (pair) =>
    `${pair.agentId ?? "unowned"}#${pair.conversationId}`;

  it("keeps two agents' default conversations in two drafts", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });

    render(
      <>
        {mountPanel({
          id: "ana",
          share,
          active: true,
          conversationId: "default",
          agentId: "agent-ana",
          draftKeyOf: scopedDraftKeyOf,
          shell: verbs,
        })}
        {mountPanel({
          id: "bo",
          share,
          active: true,
          conversationId: "default",
          agentId: "agent-bo",
          draftKeyOf: scopedDraftKeyOf,
          shell: verbs,
        })}
      </>,
    );

    await waitFor(() => {
      expect(inputOf("ana").getAttribute("data-draft-state")).toBe("empty");
      expect(inputOf("bo").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("ana", "for ana only");

    await waitFor(() => {
      expect(inputOf("ana").value).toBe("for ana only");
    });

    // The second agent's default conversation is a different draft, not a
    // mirror: the same conversation id must not put one agent's sentence in
    // another agent's box.
    expect(inputOf("bo").value).toBe("");
    expect(share.get(scopedDraftKeyOf({ agentId: "agent-ana", conversationId: "default" }))).toBe(
      "for ana only",
    );
    expect(share.get(scopedDraftKeyOf({ agentId: "agent-bo", conversationId: "default" }))).toBe(
      "",
    );
  });

  it("moves a draft typed before the owner was known onto that owner", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });

    const tree = (agentId: string | null): ReactElement =>
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "default",
        agentId,
        draftKeyOf: scopedDraftKeyOf,
        shell: verbs,
      });

    const { rerender } = render(tree(null));

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    typeInto("only", "typed while the agent was unknown");

    await waitFor(() => {
      expect(share.get(scopedDraftKeyOf({ agentId: null, conversationId: "default" }))).toBe(
        "typed while the agent was unknown",
      );
    });

    // The identity arrives. The text is the only copy, and it belongs to this
    // page's view of the conversation: it moves into the scoped slot rather
    // than being lost when the key changes.
    rerender(tree("agent-ana"));

    await waitFor(() => {
      expect(inputOf("only").value).toBe("typed while the agent was unknown");
    });

    expect(share.get(scopedDraftKeyOf({ agentId: "agent-ana", conversationId: "default" }))).toBe(
      "typed while the agent was unknown",
    );
    // The placeholder does not keep a copy another unnamed page could inherit.
    expect(share.get(scopedDraftKeyOf({ agentId: null, conversationId: "default" }))).toBe("");
  });

  it("does not move one agent's draft onto another agent", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });

    const tree = (agentId: string): ReactElement =>
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "default",
        agentId,
        draftKeyOf: scopedDraftKeyOf,
        shell: verbs,
      });

    const { rerender } = render(tree("agent-ana"));

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("only", "ana's sentence");

    await waitFor(() => {
      expect(inputOf("only").value).toBe("ana's sentence");
    });

    rerender(tree("agent-bo"));

    // The other agent's box shows that agent's own draft -- the completed read
    // of an empty one -- and the sentence stays with its author.
    await waitFor(() => {
      expect(inputOf("only").value).toBe("");
    });

    expect(share.get(scopedDraftKeyOf({ agentId: "agent-ana", conversationId: "default" }))).toBe(
      "ana's sentence",
    );
    expect(share.get(scopedDraftKeyOf({ agentId: "agent-bo", conversationId: "default" }))).toBe(
      "",
    );
  });

  it("shares one scoped draft between two panes of the same pair", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });

    render(
      <>
        {mountPanel({
          id: "left",
          share,
          active: true,
          conversationId: "default",
          agentId: "agent-ana",
          draftKeyOf: scopedDraftKeyOf,
          shell: verbs,
        })}
        {mountPanel({
          id: "right",
          share,
          active: false,
          conversationId: "default",
          agentId: "agent-ana",
          draftKeyOf: scopedDraftKeyOf,
          shell: verbs,
        })}
      </>,
    );

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("empty");
      expect(inputOf("right").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("left", "one pair, one draft");

    // Two panes of one pair are two views of one draft, not two drafts: the
    // scoped key must not split them.
    await waitFor(() => {
      expect(inputOf("right").value).toBe("one pair, one draft");
    });

    expect(share.get(scopedDraftKeyOf({ agentId: "agent-ana", conversationId: "default" }))).toBe(
      "one pair, one draft",
    );
  });

  it("keeps a scoped draft when one of its panes closes", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });
    const key = scopedDraftKeyOf({ agentId: "agent-ana", conversationId: "default" });

    const tree = (both: boolean): ReactElement => (
      <>
        {mountPanel({
          id: "left",
          share,
          active: true,
          conversationId: "default",
          agentId: "agent-ana",
          draftKeyOf: scopedDraftKeyOf,
          shell: verbs,
        })}
        {both
          ? mountPanel({
              id: "right",
              share,
              active: false,
              conversationId: "default",
              agentId: "agent-ana",
              draftKeyOf: scopedDraftKeyOf,
              shell: verbs,
            })
          : null}
      </>
    );

    const { rerender } = render(tree(true));

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("empty");
      expect(inputOf("right").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("left", "kept for the pane that stays");

    await waitFor(() => {
      expect(inputOf("right").value).toBe("kept for the pane that stays");
    });

    rerender(tree(false));

    await waitFor(() => {
      expect(inputOf("left").value).toBe("kept for the pane that stays");
    });

    // Closing a pane is not emptying the box: no clear may be written for a
    // draft the remaining pane is still showing.
    await waitFor(() => {
      expect(verbs.written).toContainEqual([key, "kept for the pane that stays"]);
    });
    expect(verbs.written).not.toContainEqual([key, ""]);
    expect(share.get(key)).toBe("kept for the pane that stays");
  });

  it("keeps a named conversation's existing key instead of scoping it", async () => {
    // A scoped mapping splits only the implicit `default`: named conversation
    // ids are already unique, and the host's stored files use the id alone. The
    // page's slot must follow that layout, so the old files stay reachable.
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });
    const legacyCompatibleDraftKeyOf: DraftKeyOf = (pair) =>
      pair.conversationId === "default" && pair.agentId !== null
        ? `${pair.agentId}#default`
        : pair.conversationId;

    render(
      <>
        {mountPanel({
          id: "left",
          share,
          active: true,
          conversationId: "conv-1",
          agentId: "agent-ana",
          draftKeyOf: legacyCompatibleDraftKeyOf,
          shell: verbs,
        })}
        {mountPanel({
          id: "right",
          share,
          active: false,
          conversationId: "conv-1",
          agentId: "agent-bo",
          draftKeyOf: legacyCompatibleDraftKeyOf,
          shell: verbs,
        })}
      </>,
    );

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("empty");
      expect(inputOf("right").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("left", "typed in the named conversation");

    await waitFor(() => {
      expect(inputOf("right").value).toBe("typed in the named conversation");
    });
    await waitFor(() => {
      expect(verbs.written).toContainEqual(["conv-1", "typed in the named conversation"]);
    });

    expect(share.get("conv-1")).toBe("typed in the named conversation");
    expect(share.get("agent-ana#conv-1")).toBeUndefined();
  });

  it("still shows the editor host's draft after its pane is remounted", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>(null) });
    const tree = (): ReactElement =>
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "default",
        agentId: "agent-ana",
        shell: verbs,
      });

    const first = render(tree());

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("absent");
    });

    act(() => {
      share.set("default", "restored by the host");
    });

    await waitFor(() => {
      expect(inputOf("only").value).toBe("restored by the host");
    });

    // A host that closes and reopens the view reads the same slot again: the
    // store belongs to the renderer, so nothing is lost with the component.
    first.unmount();
    render(tree());

    await waitFor(() => {
      expect(inputOf("only").value).toBe("restored by the host");
    });

    expect(share.get("default")).toBe("restored by the host");
  });

  it("remounts a scoped pair onto its own draft and not another agent's", async () => {
    const share = createDraftShare();
    const verbs = shell({ readDraft: () => Promise.resolve<string | null>("") });
    const tree = (agentId: string): ReactElement =>
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "default",
        agentId,
        draftKeyOf: scopedDraftKeyOf,
        shell: verbs,
      });
    const anaKey = scopedDraftKeyOf({ agentId: "agent-ana", conversationId: "default" });

    const first = render(tree("agent-ana"));

    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("empty");
    });

    typeInto("only", "ana's own draft");

    await waitFor(() => {
      expect(inputOf("only").value).toBe("ana's own draft");
    });

    first.unmount();
    const second = render(tree("agent-bo"));

    // Another owner's view is another draft: it reads its own completed read
    // and never the sentence the previous pane left in its slot.
    await waitFor(() => {
      expect(inputOf("only").getAttribute("data-draft-state")).toBe("empty");
    });
    expect(inputOf("only").value).toBe("");
    expect(share.get(anaKey)).toBe("ana's own draft");

    second.unmount();
    render(tree("agent-ana"));

    await waitFor(() => {
      expect(inputOf("only").value).toBe("ana's own draft");
    });
  });

  it("reads the editor host's snapshot by the conversation id even when the page names an owner", async () => {
    // The editor opens a conversation from its tree with the agent on the
    // params, and its host keeps one draft per conversation id: it publishes
    // `share.set(conversationId, text)`. A page that keyed the same draft by the
    // pair would ignore every snapshot and show an empty box.
    const share = createDraftShare();
    const readKeys: string[] = [];
    const verbs = shell({
      readDraft: (persistKey) => {
        readKeys.push(persistKey);

        return Promise.resolve<string | null>(null);
      },
    });

    render(
      <>
        {mountPanel({
          id: "left",
          share,
          active: true,
          conversationId: "default",
          agentId: "agent-ana",
          shell: verbs,
        })}
        {mountPanel({
          id: "right",
          share,
          active: false,
          conversationId: "default",
          agentId: "agent-ana",
          shell: verbs,
        })}
      </>,
    );

    await waitFor(() => {
      expect(inputOf("left").getAttribute("data-draft-state")).toBe("absent");
      expect(inputOf("right").getAttribute("data-draft-state")).toBe("absent");
    });

    act(() => {
      share.set("default", "a draft the editor host restored");
    });

    // Both panes of the conversation read the one slot the host writes.
    await waitFor(() => {
      expect(inputOf("left").value).toBe("a draft the editor host restored");
      expect(inputOf("right").value).toBe("a draft the editor host restored");
    });

    typeInto("left", "typed here");

    await waitFor(() => {
      expect(verbs.written).toContainEqual(["default", "typed here"]);
    });

    expect(share.get("default")).toBe("typed here");
    // One conversation id, one key: naming the owner does not move the slot or
    // rewrite the host's file layout.
    expect(readKeys.every((key) => key === "default")).toBe(true);
  });

  it("keeps the unnamed path keyed exactly as it always was", async () => {
    const share = createDraftShare();
    const readKeys: string[] = [];
    const verbs = shell({
      readDraft: (conversationId) => {
        readKeys.push(conversationId);

        return Promise.resolve<string | null>("stored");
      },
    });

    // The editor's panel passes no owner and no key mapping: this is the case a
    // file-layout change would break.
    render(
      mountPanel({
        id: "only",
        share,
        active: true,
        conversationId: "conv-1",
        shell: verbs,
      }),
    );

    await waitFor(() => {
      expect(inputOf("only").value).toBe("stored");
    });

    typeInto("only", "stored!");

    await waitFor(() => {
      expect(verbs.written).toContainEqual(["conv-1", "stored!"]);
    });

    // The one key is the conversation id, both for the store and for the
    // transport: no owner is invented and no disk key is rewritten.
    expect(readKeys).toEqual(["conv-1"]);
    expect(share.get("conv-1")).toBe("stored!");

    // The unconnected key is one sentinel, not one per consumer.
    expect(UNCONNECTED_SCOPE_KEY).toBe(UNCONNECTED_DRAFT_KEY);
  });
});
