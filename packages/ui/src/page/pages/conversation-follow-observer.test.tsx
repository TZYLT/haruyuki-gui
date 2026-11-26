// @vitest-environment jsdom
/**
 * What the page watches for growth.
 *
 * The follower decides whether to follow but watches nothing, so the page has to
 * report growth. Reporting it needs something that actually grows: the scroll
 * container is a fixed-height box whose own size never changes when an answer
 * grows -- only its `scrollHeight` does -- so an observer on it never fires. That
 * mistake is why following still did nothing after the report was wired at all.
 */

import { describe, expect, it, afterEach } from "vitest";
import { render } from "@testing-library/react";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { ConversationTransportProvider, UNAVAILABLE_TRANSPORT } from "../conversation-transport.js";

import { conversationPage } from "./conversation.js";

/** Targets the observer was asked to watch. */
const seen: Element[] = [];

/** A stand-in that records its targets; jsdom has no ResizeObserver. */
class RecordingObserver {
  observe(target: Element): void {
    seen.push(target);
  }

  disconnect(): void {
    // Nothing to release in the stand-in.
  }

  unobserve(): void {
    // Nothing to release in the stand-in.
  }
}

/** A loaded, empty conversation: the branch that mounts the scroller. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  error: null,
  loadOlder: async () => undefined,
  reload: async () => undefined,
};

/** No live blocks; the observer setup does not depend on them. */
function liveValue(): LiveFeedValue {
  return {
    blocks: [],
    streaming: false,
    late: 0,
    apply: () => undefined,
    reset: () => undefined,
    composer: {
      state: "idle",
      error: null,
      notice: null,
      failedText: null,
      send: async () => ({ kind: "accepted" as const }),
      stop: () => undefined,
      dismiss: () => undefined,
      turnStarted: () => undefined,
      turnEnded: () => undefined,
      awaitingApproval: () => undefined,
      readDraft: async () => null,
      writeDraft: async () => undefined,
    },
    draft: "",
    setDraft: () => undefined,
    jumpToLatest: () => undefined,
    hasUnseen: false,
    scrollRef: { current: null },
  } as unknown as LiveFeedValue;
}

describe("the page's growth observer", () => {
  afterEach(() => {
    seen.length = 0;
  });

  it("watches the content column, not the scroll container", () => {
    const original = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = RecordingObserver;

    try {
      const Page = conversationPage.component as unknown as (props: {
        readonly instanceId: string;
        readonly params: Readonly<Record<string, never>>;
        readonly active: boolean;
        readonly visible: boolean;
        readonly setTitle: (title: string) => void;
        readonly setBadge: (badge: number) => void;
        readonly openPage: (id: string) => string;
        readonly close: () => void;
      }) => React.ReactElement;

      render(
        <LocaleProvider locale="zh-CN">
          <ConversationFeedProvider value={FEED}>
            <LiveFeedProvider value={liveValue()}>
              <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
                <Page
                  instanceId="test"
                  params={{}}
                  active
                  visible
                  setTitle={() => undefined}
                  setBadge={() => undefined}
                  openPage={() => ""}
                  close={() => undefined}
                />
              </ConversationTransportProvider>
            </LiveFeedProvider>
          </ConversationFeedProvider>
        </LocaleProvider>,
      );

      // The bug this pins: watching the scroller looks right and never fires,
      // because a scroller's own box does not change when its content grows.
      expect(seen.length).toBeGreaterThan(0);

      for (const target of seen) {
        expect(target.getAttribute("data-testid")).not.toBe("conversation-scroller");
      }
    } finally {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = original;
    }
  });
});
