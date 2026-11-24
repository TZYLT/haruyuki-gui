/**
 * The panel's page host: one page instance, drawn straight into the panel.
 *
 * The editor is the dock here. A panel is one tab in VS Code's own tab strip, so
 * the webview draws exactly one page and has no zones, no split, no pinned rail
 * and no tab bar of its own. This module is what replaces the shared frame host
 * in that world: it looks a page up by id, assembles the page contract's verbs,
 * and gives the page a box of definite height.
 *
 * Why the page contract is assembled here rather than in the page
 *
 *   A page must not know whether a stacked dock or an editor panel is drawing it.
 *   It receives an instance id, its params, the two visibility flags and five
 *   host verbs, and every one of those is answered by whichever shell mounted it.
 *   The shared host answers them from a dock panel handle; this one answers them
 *   from callbacks the entry injects, so the same page body runs unchanged.
 *
 * Why callbacks are injected instead of reached for
 *
 *   `setTitle`, `openPage` and `close` are questions only the extension host can
 *   answer -- they become `panel.title`, a second panel, a `dispose`. A webview
 *   knows none of those, and a page host that imported a bridge would be a second
 *   place that speaks the wire. So the entry passes callbacks down, and this
 *   module stays renderable in a test with nothing but plain functions.
 *
 * The error boundary is a copy, not an import
 *
 *   The shared boundary lives in a module that also imports the dock's panel
 *   props type, so importing it would put the dock back into the panel's source
 *   graph. What matters is the behaviour -- one broken page must not take the
 *   shell with it, and the retry must remount rather than re-render into the same
 *   broken state -- so the behaviour is repeated here, with the shared error
 *   component and a translated heading rather than a new vocabulary.
 */

import {
  Component,
  Fragment,
  useCallback,
  useRef,
  useSyncExternalStore,
  type ComponentType,
  type ErrorInfo,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  EMPTY_APPROVALS,
  EmptyState,
  ErrorState,
  NO_APPROVALS_SUBSCRIPTION,
  NO_QUEUE_COUNT_SUBSCRIPTION,
  QUEUED_COUNT_UNKNOWN,
  scopeOfApprovalAnswer,
  sessionFactsOf,
  useFrameApprovals,
  useFrameQueueCount,
  useT,
  type ApprovalAnswer,
  type PageDefinition,
  type PageProps,
  type PageRegistry,
} from "@haruyuki/ui";

import { createRegistry } from "./registry.js";
import { usePanelSubagents } from "./subagents-host.js";
import { usePanelTopics } from "./topics-host.js";
import { usePanelTranscript } from "./transcript-host.js";
import type { SessionViewsStore } from "./session-views.js";
import type { ConversationFeedStore } from "./transport.js";

/**
 * The page a panel shows when nothing tells it otherwise.
 *
 * The conversation is the page the panel exists for: a user who opens the panel
 * without naming a page wants their conversation, not a gallery.
 */
export const DEFAULT_PAGE_ID = "conversation";

/** The document attribute a host may use to choose the page. */
export const PAGE_ID_ATTRIBUTE = "data-page-id";

/**
 * Decide which page this document shows.
 *
 * A whole small function rather than a constant because choosing the page is a
 * host decision: a panel opened from a command, a restored serializer or a link
 * each name a different page, and the message family will carry that answer. The
 * document attribute is read because it is the one channel the host already fills
 * in before the bundle runs -- `boot` arrives later, and a page that flashed the
 * conversation and then swapped would be a panel that looked like it lost its
 * place. Anything unrecognised falls back to the default: an unknown id already
 * draws the placeholder, which is a better answer than refusing to mount.
 *
 * @param doc the document to read, defaults to the ambient one
 * @returns the page id to draw
 */
export function resolvePageId(doc?: Document): string {
  const target = doc ?? globalThis.document;
  const named = target?.documentElement.getAttribute(PAGE_ID_ATTRIBUTE)?.trim() ?? "";

  return named === "" ? DEFAULT_PAGE_ID : named;
}

/**
 * One page instance this panel was asked to show and could not.
 *
 * The record exists because `openPage` has to answer with an id even when this
 * build can only draw one page: a page that opened a second one and received
 * nothing would have to invent an id or give up. Keeping the requests here means
 * the answer is the id of a real recorded request, and the host-side work that
 * makes them into panels can replay the list instead of guessing what the user
 * clicked.
 */
export interface OpenedPage {
  /** The id handed back to the page that asked. */
  readonly instanceId: string;
  /** The page the caller asked for. */
  readonly pageId: string;
  /** The params the caller passed with it. */
  readonly params: Readonly<Record<string, unknown>>;
}

/** Requests `openPage` made, oldest first; see {@link OpenedPage}. */
const opened: OpenedPage[] = [];

/** Source of local instance ids; never persisted, so a counter is enough. */
let nextLocalInstance = 1;

/**
 * The page openings this panel recorded.
 *
 * A copy on every call, because the list is module state and a caller that held
 * the array could append to it without going through `openPage`.
 *
 * @returns the recorded requests, in the order they were made
 */
export function readOpenedPages(): readonly OpenedPage[] {
  return [...opened];
}

/** Indicator counts by instance id; see {@link PageHost}'s `setBadge`. */
const badges = new Map<string, number>();

/**
 * The badge a instance published, or `null` when it published none.
 *
 * Read by the host-side work that draws the panel badge. Nothing in this build
 * calls it, and that is deliberate: a count the page can set is the part of the
 * contract this wave owes, while drawing it belongs with the code that can also
 * draw a tab.
 *
 * @param instanceId the instance to read
 * @returns its count, or `null`
 */
export function readBadge(instanceId: string): number | null {
  return badges.get(instanceId) ?? null;
}

/**
 * Catch one page's render failure.
 *
 * A class because React only offers an error boundary as a class. The heading
 * arrives already translated, because a class component cannot call the
 * translator hook and the caller can.
 */
class PageBoundary extends Component<
  { readonly children: ReactNode; readonly title: string },
  { readonly failed: boolean; readonly attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // The page's own error is the useful detail here; what the shell needs to
    // know is that this page is broken and nothing else is.
    console.error("page render failed", error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <ErrorState
          title={this.props.title}
          onRetry={() => this.setState((state) => ({ failed: false, attempt: state.attempt + 1 }))}
        />
      );
    }

    // The key moves only on retry, so an ordinary re-render keeps the page
    // mounted and a retry remounts it with exactly the props it had.
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}

/** Props of {@link PageHost}. */
export interface PageHostProps {
  /** The page to draw; a registered id, or the placeholder for anything else. */
  readonly pageId: string;
  /**
   * This instance's identity.
   *
   * The panel's own id once the extension host reports it; a constant until the
   * message family carries one. Pages only ever use it as a key for themselves,
   * so a stable value is all this build owes.
   */
  readonly instanceId: string;
  /** Params restored from the host's document; absent means "nothing known". */
  readonly params?: Readonly<Record<string, unknown>>;
  /** The registry to look the id up in. Defaults to the panel's own. */
  readonly registry?: PageRegistry;
  /** Called when the page overrides its title; the entry maps it to the tab. */
  readonly onTitle?: (title: string) => void;
  /** Called when the page asks for another page; see the default below. */
  readonly onOpenPage?: (pageId: string, params: Record<string, unknown> | undefined) => string;
  /** Called when the page asks to be closed. */
  readonly onClose?: () => void;
  /**
   * The session views store, for the facts this page reads beyond its props.
   *
   * Optional: a test that mounts this host alone has no subscription machinery,
   * and every fact below degrades to "not answered" rather than crashing. The
   * composition root passes the one store the document owns.
   */
  readonly views?: SessionViewsStore;
  /** The conversation on screen, or `null` before the host resolved one. */
  readonly conversationId?: string | null;
  /** The agent that owns it, or `null` before the host resolved one. */
  readonly agentId?: string | null;
  /** The history route, for a run's own transcript. */
  readonly conversation?: ConversationFeedStore;
}

/**
 * Render one registered page.
 *
 * `active` and `visible` are both `true`, always. A webview is one page in one
 * editor tab: while the panel is on screen that page is the front page of its
 * container and it is visible, and when the panel is hidden the whole document
 * stops running, so there is no state in which either flag should be false. The
 * two are kept apart in the contract for a host that can split a container --
 * that host would answer them from its own layout, not from this constant.
 *
 * @param props the page, its instance, its params and the injected verbs
 * @returns the page inside its box
 */
export function PageHost({
  pageId,
  instanceId,
  params = {},
  registry,
  onTitle,
  onOpenPage,
  onClose,
  views,
  conversationId = null,
  agentId = null,
  conversation,
}: PageHostProps): ReactElement {
  const t = useT();
  const pages = registry ?? createRegistry();
  const definition: PageDefinition | undefined = pages.get(pageId);
  const Component: ComponentType<PageProps> | undefined = definition?.component;

  const setTitle = useCallback(
    (title: string): void => {
      onTitle?.(title);
    },
    [onTitle],
  );

  const setBadge = useCallback(
    (count: number | null): void => {
      // Stored, not drawn: the badge is the panel tab's, and the code that can
      // draw a tab is on the extension side. Storing it here keeps the count
      // available to whoever draws it, instead of dropping what the page said.
      if (count === null) {
        badges.delete(instanceId);

        return;
      }

      badges.set(instanceId, count);
    },
    [instanceId],
  );

  const openPage = useCallback(
    (nextPageId: string, nextParams?: Record<string, unknown>): string => {
      if (onOpenPage !== undefined) return onOpenPage(nextPageId, nextParams);

      // The default answer for this build: one webview can only show one page,
      // so the request is recorded and given a local id. This is the seam the
      // extension side fills in -- it holds the panel map, so it is the only
      // side that can decide whether "open" means a new panel or a reveal.
      const request: OpenedPage = {
        instanceId: `local-${String(nextLocalInstance)}`,
        pageId: nextPageId,
        params: nextParams ?? {},
      };

      nextLocalInstance += 1;
      opened.push(request);

      return request.instanceId;
    },
    [onOpenPage],
  );

  const close = useCallback((): void => {
    // Closing is `panel.dispose()` on a handle this document does not hold. An
    // injected callback is the whole contract; silence is the honest answer
    // until the host supplies one.
    onClose?.();
  }, [onClose]);

  // The approval seam, read as an external store for the same reason the shared
  // host does: a push arrives between a render and its effect, and React state
  // set from the listener would lose it. A tree with no seam — every test that
  // mounts this host without one — subscribes to nothing and reads the empty set.
  const approvals = useFrameApprovals();
  const pendingApprovals = useSyncExternalStore(
    approvals?.subscribe ?? NO_APPROVALS_SUBSCRIPTION,
    approvals?.get ?? (() => EMPTY_APPROVALS),
  );

  /**
   * The set the bars on screen were drawn from.
   *
   * A ref rather than a read at press time: the store can drop a request between
   * the render and the click (another window answered it), and a lookup against
   * the newer set would find nothing and drop the press with no sign it was
   * ignored.
   */
  const drawn = useRef(pendingApprovals);

  drawn.current = pendingApprovals;

  const onAnswerApproval =
    approvals === null
      ? undefined
      : (answer: ApprovalAnswer): void => {
          const scope = scopeOfApprovalAnswer(answer, drawn.current);

          if (scope === null) return;

          approvals.answer(answer, scope);
        };

  // The queue count, read the same way the shared host reads it: the same hook,
  // the same "unknown is not zero" rule, so a panel and a window cannot disagree
  // about whether the engine has answered yet. `null` adds no `queuedCount` key
  // to the page's props below -- never a zero, which is a real answer.
  const queueCount = useFrameQueueCount();
  const queuedCount = useSyncExternalStore(
    queueCount?.subscribe ?? NO_QUEUE_COUNT_SUBSCRIPTION,
    queueCount?.get ?? (() => QUEUED_COUNT_UNKNOWN),
  );

  // The three facts this panel now reads beyond the pushed views. Each one adds
  // nothing to the page's props until it is answered: an absent key is "nobody
  // has told me", which every one of these page props already draws differently
  // from an empty answer.
  //
  // Both hooks are called unconditionally, with a null seam when this host was
  // mounted without one. A conditional call would change the hook count between
  // renders, which React reports as a crash rather than as a stale value.
  const subagents = usePanelSubagents(views ?? null, conversationId);
  const topicBoundaries = usePanelTopics(views ?? null, conversationId, agentId);
  const { onOpenTranscript, transcript } = usePanelTranscript({
    subagents,
    conversation: conversation ?? null,
  });

  // `sessionFactsOf` rather than five conditional spreads: the omit-don't-pass-
  // empty rule lives in that helper, and hand-writing the spreads is how one of
  // them gets lost on the next edit.
  const facts = sessionFactsOf({
    ...(queuedCount === null ? {} : { queuedCount }),
    ...(subagents === undefined ? {} : { subagents }),
    ...(topicBoundaries === undefined ? {} : { topicBoundaries }),
    onOpenTranscript,
    ...(transcript === undefined ? {} : { transcript }),
  });

  return (
    // The page's box. The editor sizes the webview, and the webview's body is
    // the last thing that can give a page a definite height: a page surface
    // resolves its own height from this element, so without it a page would
    // either collapse to its content or grow past the panel. Deliberately no
    // `overflow` and no `tabIndex`: the page owns the single scroll axis and the
    // surface adds no tab stop of its own.
    <div className="hz-panel-page">
      {Component === undefined ? (
        <EmptyState
          title={t("page.frame.unknown.title", { id: pageId })}
          description={t("page.frame.unknown.description")}
          icon="info"
        />
      ) : (
        <PageBoundary title={t("page.frame.error.title")}>
          {/*
            The pair is spread only when this tree has a seam: this build compiles
            with `exactOptionalPropertyTypes`, where "the key is absent" and "the
            key holds undefined" are different statements, and the page's own
            check is `!== undefined`. A page handed the keys holding nothing would
            be given a bar with no verb to send it through.
          */}
          <Component
            instanceId={instanceId}
            params={params}
            active
            visible
            setTitle={setTitle}
            setBadge={setBadge}
            openPage={openPage}
            close={close}
            {...(onAnswerApproval === undefined ? {} : { pendingApprovals, onAnswerApproval })}
            {...facts}
          />
        </PageBoundary>
      )}
    </div>
  );
}
