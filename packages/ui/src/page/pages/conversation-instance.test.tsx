// @vitest-environment jsdom
/**
 * The conversation page's instance identity and per-instance params.
 *
 * Two things make two conversation tabs usable: the host has to know when a
 * request is a copy of an open tab (so it focuses instead of duplicating) and
 * the page has to know which conversation it shows (so its title and its live
 * subscription are about that conversation). The params are the only input both
 * read, so these cases pin the params -> identity and params -> title hops
 * separately, and pin the fallback that keeps a host which has not learned the
 * pair yet from drawing a blank page.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { instanceOf, sameInstance, type PanelIdentity } from "../../frame/instance.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { CompactionTransport } from "../conversation-transport.js";
import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type ConversationTransport,
} from "../conversation-transport.js";
import type { PageDefinition, PageProps } from "../types.js";

import { conversationPage, type ConversationPageParams } from "./conversation.js";

/** The conversation the window is bound to in these cases. */
const WINDOW_ID = "conv-window-11112222";

/** The conversation a host names in the params, which has to win. */
const PARAMS_ID = "conv-params-33334444";

/** A feed with no history, so nothing but the page's own states draws. */
const EMPTY_FEED: ConversationFeedValue = {
  status: "empty",
  blocks: [],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/**
 * Build the props a host hands a page instance.
 *
 * @param params the instance's own params
 * @param setTitle the title sink under test
 * @returns the page props
 */
function pageProps(
  params: ConversationPageParams,
  setTitle: (title: string) => void,
  active: boolean,
): PageProps<ConversationPageParams> {
  return {
    instanceId: "conversation-1",
    params,
    active,
    visible: true,
    setTitle,
    setBadge: () => undefined,
    openPage: () => "next",
    close: () => undefined,
  };
}

/**
 * Mount the page under the two providers it reads.
 *
 * @param params the instance's own params
 * @param transport the shell transport; its conversation id is the window's
 * @param active whether this instance is the focused one
 * @returns the title sink, so a case can read what the page asked for
 */
function renderPage(
  params: ConversationPageParams,
  transport: ConversationTransport,
  active = true,
): { readonly setTitle: ReturnType<typeof vi.fn<(title: string) => void>> } {
  const setTitle = vi.fn<(title: string) => void>();
  const Component = conversationPage.component;

  render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={transport}>
        <ConversationFeedProvider value={EMPTY_FEED}>
          <Component {...pageProps(params, setTitle, active)} />
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );

  return { setTitle };
}

/** @param overrides the verbs this case drives @returns a transport over them */
function transport(overrides: Partial<ConversationTransport> = {}): ConversationTransport {
  return { ...UNAVAILABLE_TRANSPORT, ...overrides };
}

describe("the conversation instance key", () => {
  /** The key the host compares for one set of params. */
  const key = (params: ConversationPageParams): string | null =>
    conversationPage.instanceKey?.(params) ?? null;

  /** The definition as the host reads it: typed for its params, erased. */
  const definition = conversationPage as unknown as PageDefinition;

  /** One open tab, with the params the host built it from. */
  const panel = (id: string, params: Record<string, unknown>): PanelIdentity => ({
    id,
    params: { pageId: "conversation", ...params },
    api: { setActive: vi.fn() },
  });

  it("allows more than one instance", () => {
    expect(conversationPage.allowMultiple).toBe(true);
  });

  it("never returns null, so no params shape is left without an identity", () => {
    // The contract pairs a null key with `allowMultiple: false`; this page allows
    // several instances, so it has to name one for every request it can receive.
    const shapes: ConversationPageParams[] = [
      {},
      { conversationId: "conv-a" },
      { followsWindow: true, conversationId: "conv-a" },
      { split: true },
      { conversationId: "conv-a", split: true },
      { conversationId: "conv-a", split: true, splitOf: "right" },
    ];

    for (const params of shapes) expect(key(params)).toEqual(expect.any(String));
  });

  it("gives the same conversation the same key, and a named split view another", () => {
    expect(key({ conversationId: "conv-a" })).toBe("conv-a");
    expect(key({ conversationId: "conv-a" })).toBe(key({ conversationId: "conv-a" }));

    // `splitOf` is what names a second view; without it there is nothing stable to
    // anchor a second identity to.
    expect(key({ conversationId: "conv-a", split: true, splitOf: "right" })).not.toBe(
      key({ conversationId: "conv-a" }),
    );
    expect(key({ conversationId: "conv-a", split: true, splitOf: "left" })).not.toBe(
      key({ conversationId: "conv-a", split: true, splitOf: "right" }),
    );
    expect(key({ conversationId: "conv-a", split: true, splitOf: "right" })).toBe(
      key({ conversationId: "conv-a", split: true, splitOf: "right" }),
    );
  });

  it("keeps two conversations apart", () => {
    expect(key({ conversationId: "conv-a" })).not.toBe(key({ conversationId: "conv-b" }));
  });

  it("gives a tab that follows the window the same identity as a request that names none", () => {
    // The shell marks the tab it filled; the picker opens with no params at all.
    // They are the same instance, and the key has to say so or every picker click
    // opens a duplicate of the tab that is already on screen.
    expect(key({ followsWindow: true, conversationId: "conv-a" })).toBe(key({}));

    // A conversation an opener pinned is a different instance, whatever the window
    // is bound to.
    expect(key({ conversationId: "conv-a" })).not.toBe(key({}));
  });

  it("focuses the tab already showing the window when the picker opens with no params", () => {
    const restored = panel("conversation-1", {
      conversationId: "conv-a",
      agentId: "agent-a",
      followsWindow: true,
    });
    const pinned = panel("conversation-2", { conversationId: "conv-b" });

    // The second open lands on the instance that is already there, rather than
    // creating a third tab that would show the same conversation.
    expect(instanceOf([restored, pinned], definition, {})).toBe(restored);

    // And a request that names nothing does not land on a pinned tab.
    expect(instanceOf([pinned], definition, {})).toBeUndefined();

    expect(sameInstance(definition, {}, {})).toBe(true);
  });

  it("focuses on a plain reopen or an unnamed split, and opens beside on a named one", () => {
    const open: PanelIdentity[] = [panel("conversation-1", { conversationId: "conv-a" })];

    expect(instanceOf(open, definition, { conversationId: "conv-a" })).toBe(open[0]);

    // An unnamed split is the conversation again: with no second name to key on, it
    // must focus rather than mint a tab whose identity would move after a restart.
    expect(instanceOf(open, definition, { conversationId: "conv-a", split: true })).toBe(open[0]);

    // A named split is a different instance, so the host opens beside it.
    expect(
      instanceOf(open, definition, { conversationId: "conv-a", split: true, splitOf: "right" }),
    ).toBeUndefined();
  });
});

describe("the conversation the page shows", () => {
  it("takes the conversation from params when the host names one", async () => {
    const readDraft = vi.fn(async () => null);
    const { setTitle } = renderPage(
      { conversationId: PARAMS_ID },
      transport({ conversationId: WINDOW_ID, readDraft }),
    );

    expect(setTitle).toHaveBeenCalledWith("Conversation · 33334444");
    await waitFor(() => expect(readDraft).toHaveBeenCalledWith(PARAMS_ID));
    expect(readDraft).not.toHaveBeenCalledWith(WINDOW_ID);
  });

  it("follows the window when params name no conversation", async () => {
    const readDraft = vi.fn(async () => null);
    const { setTitle } = renderPage({}, transport({ conversationId: WINDOW_ID, readDraft }));

    expect(setTitle).toHaveBeenCalledWith("Conversation · 11112222");
    await waitFor(() => expect(readDraft).toHaveBeenCalledWith(WINDOW_ID));
  });

  it("preserves the full title of a selected conversation", () => {
    const { setTitle } = renderPage(
      { conversationId: PARAMS_ID, title: "Closure test conversation" },
      transport({ conversationId: WINDOW_ID }),
    );

    expect(setTitle).toHaveBeenCalledWith("Conversation · Closure test conversation");
  });

  it("marks a split view in its title so two tabs of one conversation differ", () => {
    const { setTitle } = renderPage(
      { conversationId: PARAMS_ID, split: true },
      transport({ conversationId: WINDOW_ID }),
    );

    expect(setTitle).toHaveBeenCalledWith("Conversation · 33334444 ⧉");
  });

  it("draws its normal states and leaves the default title when no conversation is known", () => {
    const { setTitle } = renderPage({}, transport({ conversationId: null }));

    expect(screen.getByText("No conversation yet")).toBeDefined();
    expect(setTitle).not.toHaveBeenCalled();
  });
});

describe("the focused instance is the only writer", () => {
  /** @returns the composer's textarea */
  function composerInput(): HTMLTextAreaElement {
    return screen.getByTestId("composer-input") as HTMLTextAreaElement;
  }

  it("leaves the composer writable on the focused instance", () => {
    renderPage({}, transport({ conversationId: WINDOW_ID }), true);

    expect(composerInput().readOnly).toBe(false);
  });

  it("locks the composer on an instance that does not have focus", () => {
    renderPage({}, transport({ conversationId: WINDOW_ID }), false);

    // The lock is the page's answer to its own `active` prop: the other panel of
    // the same conversation stays readable, and this is the one it must not write.
    expect(composerInput().readOnly).toBe(true);
  });
});

describe("a pane that names its own pair compacts its own conversation", () => {
  it("prepares with the owner from its params, not the window's", async () => {
    // A second pane carries its own `{conversationId, agentId}`. The engine
    // resolves the implicit conversation from the owner, so a prepare that named
    // this pane's conversation and the window's agent would ask about a pair that
    // does not exist -- and be refused for a reason nobody could see from here.
    const prepared: Array<{ readonly conversationId: string; readonly agentId?: string }> = [];
    const compact: CompactionTransport = {
      prepare: (target) => {
        prepared.push(target);

        return Promise.resolve({ kind: "idle" } as const);
      },
      commit: () => Promise.resolve({ kind: "idle" } as const),
      cancel: () => Promise.resolve({ kind: "idle" } as const),
    };

    renderPage(
      { conversationId: "conv-params-33334444", agentId: "agent-of-params" },
      transport({ conversationId: WINDOW_ID, compact }),
    );

    // The word is the only way in; the composer is the only door.
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    await waitFor(() => {
      expect(box.readOnly).toBe(false);
    });

    fireEvent.change(box, { target: { value: "/compact" } });
    fireEvent.click(screen.getByTestId("composer-send"));

    await waitFor(() => {
      expect(prepared).toEqual([
        { conversationId: "conv-params-33334444", agentId: "agent-of-params" },
      ]);
    });
  });
});
