/**
 * The conversation page.
 *
 * The page draws one of the feed's five states, the blocks that are arriving, and
 * the box they are typed into. Those three are one screen to the reader, so they
 * are composed here; what each of them *is* lives in its own module (the feed, the
 * live store, the composer) and this file only decides their order.
 *
 * Why the page keeps the scroll (`scroll="page"`)
 *   A conversation is the page that owns its own scrolling and its bottom
 *   anchoring, so the surface must not add a second scroller above it. The
 *   surface still gives the body a bounded box; the section below fills that box
 *   and scrolls its own content, which is what lets a future composer sit against
 *   the bottom instead of floating at the end of the text.
 *
 * Why every state is drawn inside the surface
 *   Loading, empty and error are still the conversation page: a host that swapped
 *   the whole page out for a bare spinner would lose the title and the scroll
 *   policy, and a user would see the page move when a result arrived.
 */

import { useCallback, useRef, useState, type CSSProperties, type ReactElement } from "react";

import { Button, EmptyState, ErrorState, Skeleton } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import { PageSurface } from "../PageSurface.js";
import { Composer } from "../composer/index.js";
import { useConversationTransport } from "../conversation-transport.js";
import { useConversationFeed } from "../conversation-feed.js";
import { MessageBlockList } from "../message/index.js";
import type { PageDefinition, PageProps } from "../types.js";
import { useConversationLive } from "./conversation-live.js";

/**
 * The page body fills the bounded box the surface hands down.
 *
 * `overflowY` is layout, not a second scroll policy: the page mode deliberately
 * gives the body no overflow of its own, so the page has to say where its content
 * scrolls. Colours, type and spacing stay in the component and token layers.
 */
const PAGE_BODY: CSSProperties = {
  height: "100%",
  overflowY: "auto",
};

/** The ready layout: blocks in reading order, then the history control. */
const READY_STACK: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-4)",
};

/** Keeps the history control centred over the reading column. */
const OLDER_ROW: CSSProperties = {
  display: "flex",
  justifyContent: "center",
};

/**
 * The page's own box, so an overlay can be anchored to the page rather than to
 * the window.
 *
 * A page is drawn inside a host panel, not over the whole window: anchoring to the
 * viewport put the control over whatever sits below the panel.
 */
const BODY_BOX: CSSProperties = {
  position: "relative",
  height: "100%",
  minHeight: 0,
};

/**
 * Floats the "back to newest" control in the corner of the reading column, just
 * above the footer.
 *
 * Three placements were tried. As a row in the scroller it is part of the reading
 * order, so at the end of a long conversation it sits below the fold. `sticky`
 * stops sticking once the content runs out — precisely the moment it is wanted.
 * `fixed` is anchored to the window, which in a docked panel puts the control over
 * the neighbouring pane. Anchoring it to this box is what all three got wrong.
 *
 * The layer ignores the pointer; only the button takes clicks, so it never covers
 * a link in the answer behind it.
 */
const JUMP_LAYER: CSSProperties = {
  position: "absolute",
  right: "var(--ui-space-6)",
  bottom: "var(--ui-space-4)",
  display: "flex",
  justifyContent: "flex-end",
  pointerEvents: "none",
  zIndex: 2,
};

/** Re-enables the pointer for the control inside the overlay. */
const JUMP_BUTTON: CSSProperties = {
  pointerEvents: "auto",
};

/**
 * Render the conversation page.
 *
 * The pending flag is local rather than part of the feed: "a page already asked
 * for the next page" is a fact about this control, not about the conversation,
 * and putting it in the context would make every page that reads history carry a
 * second consumer's loading state.
 *
 * @returns the conversation page
 */
function ConversationPage(_props: PageProps) {
  const t = useT();
  const feed = useConversationFeed();
  const transport = useConversationTransport();
  const [loadingOlder, setLoadingOlder] = useState(false);

  /** The element the conversation scrolls in, so the follow logic can watch it. */
  const scroller = useRef<HTMLElement | null>(null);

  const live = useConversationLive(
    {
      conversationId: transport.conversationId,
      send: transport.send,
      stop: transport.stop,
      readDraft: transport.readDraft,
      writeDraft: transport.writeDraft,
      scrollRef: scroller,
    },
    feed.blocks,
  );

  // A ref as well as the state: two clicks can arrive before React commits the
  // disabled attribute, and the ref is the check that closes that window. The
  // state is only what paints the pending control.
  const pending = useRef(false);

  const requestOlder = useCallback((): void => {
    if (pending.current) return;

    pending.current = true;
    setLoadingOlder(true);

    void (async () => {
      try {
        await feed.loadOlder();
      } catch {
        // The feed promises not to reject and owns the error state. A throw here
        // would be a host bug, and letting it escape a click handler would turn
        // it into an unhandled rejection instead of the visible state next door.
      } finally {
        pending.current = false;
        setLoadingOlder(false);
      }
    })();
  }, [feed.loadOlder]);

  let body: ReactElement;

  // A turn that is arriving is content, whatever the history says. The history of
  // a conversation created by the send itself is empty until the turn is written,
  // so gating the live blocks on it would leave the one thing the reader just
  // asked for invisible -- the page showed "no conversation yet" over an answer
  // that had already been produced.
  if (live.blocks.length > 0 && (feed.status === "loading" || feed.status === "empty")) {
    body = (
      <div style={READY_STACK}>
        <MessageBlockList blocks={live.blocks} />
      </div>
    );
  } else if (feed.status === "loading") {
    // The skeleton carries its own screen-reader announcement, so the wait is
    // not silent and the page does not add a second "loading" sentence.
    body = <Skeleton count={4} height={20} />;
  } else if (feed.status === "empty") {
    body = (
      <EmptyState
        title={t("page.conversation.empty.title")}
        description={t("page.conversation.empty.description")}
      />
    );
  } else if (feed.status === "error" && feed.blocks.length > 0) {
    // A failure while loading older messages must not take away what the reader
    // was already reading: keep the list, and put the failure beside the control
    // that caused it, where the retry is.
    body = (
      <div style={READY_STACK}>
        <MessageBlockList blocks={live.blocks} />
        <div style={OLDER_ROW}>
          <ErrorState
            title={t("common.state.error")}
            {...(feed.error === null ? {} : { detail: feed.error })}
            onRetry={requestOlder}
          />
        </div>
      </div>
    );
  } else if (feed.status === "error") {
    body = (
      <ErrorState
        title={t("common.state.error")}
        {...(feed.error === null ? {} : { detail: feed.error })}
        onRetry={requestOlder}
      />
    );
  } else if (feed.status === "ready") {
    body = (
      <div style={READY_STACK}>
        {feed.hasMore ? (
          <div style={OLDER_ROW}>
            <Button variant="secondary" loading={loadingOlder} onClick={requestOlder}>
              {t("page.conversation.loadOlder")}
            </Button>
          </div>
        ) : null}
        <MessageBlockList blocks={live.blocks} />
      </div>
    );
  } else {
    // No provider, or a host without an engine identity. This is a state, not an
    // exception: the panel shell mounts the page with no feed by design.
    body = (
      <EmptyState
        title={t("page.conversation.unavailable.title")}
        description={t("page.conversation.unavailable.description")}
        icon="info"
      />
    );
  }

  return (
    <PageSurface
      title={t("page.conversation.title")}
      scroll="page"
      // The composer is the surface's footer, not part of the body: it has to stay
      // put while the conversation scrolls under it. Passing it as a child put it
      // inside the scrolling box, where a long conversation pushed it out of sight
      // -- which is the one control the page exists for.
      footer={
        <Composer
          value={live.draft}
          onChange={live.setDraft}
          onSend={live.submit}
          onStop={live.composer.stop}
          state={live.composer.state}
          error={live.composer.error}
          notice={noticeText(live.composer.notice, t)}
        />
      }
    >
      <div style={BODY_BOX}>
        <section
          ref={scroller}
          aria-label={t("page.conversation.title")}
          style={PAGE_BODY}
          data-testid="conversation-scroller"
        >
          {body}
        </section>
        {live.following ? null : (
          <div style={JUMP_LAYER} data-testid="jump-layer">
            {/* Shown whenever the reader is not at the bottom, which is the only
                thing the reader needs: it says "there is more below" without
                claiming anything about whether it is new. Newness belongs to the
                tab title. */}
            <span style={JUMP_BUTTON}>
              <Button variant="secondary" onClick={live.jumpToLatest} data-testid="jump-latest">
                {t("page.conversation.jumpLatest")}
              </Button>
            </span>
          </div>
        )}
      </div>
    </PageSurface>
  );
}

/**
 * The sentence for a notice code.
 *
 * The codes are the state machine's, the words are the page's: keeping them apart
 * is what lets one state machine serve two shells whose phrasing may differ.
 *
 * @param notice the code, or `null`
 * @param t the translator
 * @returns the sentence, or `null` when there is no notice
 */
function noticeText(
  notice: ReturnType<typeof useConversationLive>["composer"]["notice"],
  t: ReturnType<typeof useT>,
): string | null {
  switch (notice) {
    case "queued":
      // The message was accepted; it is waiting for its turn to start. Telling
      // the reader to "try again" describes a failure that did not happen.
      return t("page.conversation.queued");
    case "stopped":
      return t("page.composer.stopped");
    case "stopping":
      return t("page.composer.streaming");
    case "awaiting-approval":
      return t("page.conversation.retryLater");
    default:
      return null;
  }
}

/** Registration for the main conversation page. */
export const conversationPage: PageDefinition = {
  id: "conversation",
  titleKey: "page.conversation.title",
  icon: "info",
  component: ConversationPage,
};
