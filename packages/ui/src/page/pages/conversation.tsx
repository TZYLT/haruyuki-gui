/**
 * The conversation page.
 *
 * The page draws one of the feed's five states and nothing else. A composer and a
 * live stream are deliberately absent: this increment is the history surface, and
 * adding either here would decide how a turn is sent before the increment that
 * owns sending.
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
import { useConversationFeed } from "../conversation-feed.js";
import { MessageBlockList } from "../message/index.js";
import type { PageDefinition, PageProps } from "../types.js";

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

/** Keeps the history control centred under the reading column. */
const OLDER_ROW: CSSProperties = {
  display: "flex",
  justifyContent: "center",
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
  const [loadingOlder, setLoadingOlder] = useState(false);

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

  if (feed.status === "loading") {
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
        <MessageBlockList blocks={feed.blocks} />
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
        <MessageBlockList blocks={feed.blocks} />
        {feed.hasMore ? (
          <div style={OLDER_ROW}>
            <Button variant="secondary" loading={loadingOlder} onClick={requestOlder}>
              {t("page.conversation.loadOlder")}
            </Button>
          </div>
        ) : null}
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
    <PageSurface title={t("page.conversation.title")} scroll="page">
      <section aria-label={t("page.conversation.title")} style={PAGE_BODY}>
        {body}
      </section>
    </PageSurface>
  );
}

/** Registration for the main conversation page. */
export const conversationPage: PageDefinition = {
  id: "conversation",
  titleKey: "page.conversation.title",
  icon: "info",
  component: ConversationPage,
};
