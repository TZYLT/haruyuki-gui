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
  it("allows more than one instance", () => {
    expect(conversationPage.allowMultiple).toBe(true);
  });

  it("gives the same conversation the same key, and its split view another", () => {
    const key = (params: ConversationPageParams): string | null =>
      conversationPage.instanceKey?.(params) ?? null;

    expect(key({ conversationId: "conv-a" })).toBe("conv-a");
    expect(key({ conversationId: "conv-a" })).toBe(key({ conversationId: "conv-a" }));
    expect(key({ conversationId: "conv-a", split: true })).not.toBe(
      key({ conversationId: "conv-a" }),
    );
    // Two split views are different intents too, which is what `splitOf` names.
    expect(key({ conversationId: "conv-a", split: true, splitOf: "right" })).not.toBe(
      key({ conversationId: "conv-a", split: true }),
    );
  });

  it("names no instance when the params name no conversation", () => {
    expect(conversationPage.instanceKey?.({})).toBeNull();
    expect(conversationPage.instanceKey?.({ split: true })).toBeNull();
  });

  it("focuses the open tab on a plain reopen and opens beside it on a split", () => {
    const open: PanelIdentity[] = [
      {
        id: "conversation-1",
        params: { pageId: "conversation", conversationId: "conv-a" },
        api: { setActive: vi.fn() },
      },
    ];
    // The definition is typed for its own params; the host reads it erased.
    const definition = conversationPage as unknown as PageDefinition;

    expect(instanceOf(open, definition, { conversationId: "conv-a" })).toBe(open[0]);
    expect(instanceOf(open, definition, { conversationId: "conv-a", split: true })).toBeUndefined();

    expect(
      sameInstance(definition, { conversationId: "conv-a" }, { conversationId: "conv-a" }),
    ).toBe(true);
    expect(
      sameInstance(
        definition,
        { conversationId: "conv-a" },
        { conversationId: "conv-a", split: true },
      ),
    ).toBe(false);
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
