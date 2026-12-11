/**
 * The host element for one page instance.
 *
 * Dockview mounts this component once per tab and keeps it mounted while the
 * tab is inactive, so page state survives a switch. The page itself is chosen
 * from the registry here; an unknown id becomes the placeholder instead of a
 * thrown render, because a layout written by a newer build must still open.
 *
 * This is also the one place the full `PageProps` contract is assembled: the
 * page receives its instance id, its persisted params, the two visibility flags
 * and the four host verbs, and nothing about the dock it happens to live in.
 *
 * The error boundary retries by remounting the page: a page that threw during
 * render usually threw from state that a plain re-render would reproduce, and
 * the retry has to keep the same props. Remounting is therefore expressed as a
 * changing React key over the same element, not as a different element.
 *
 * The component also owns the page's box. The dock sizes its own panel wrapper,
 * not this mount point, so this element is the one guarantee a page gets: a
 * filled area of a definite height that cannot grow with the page. It draws
 * nothing and scrolls nothing; the page still composes its own surface inside
 * it, which is what keeps one page from looking like a second shell.
 */

import {
  Component,
  Fragment,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ErrorInfo,
  type ReactElement,
  type ReactNode,
} from "react";
import type { IDockviewPanelProps } from "dockview-react";

import { ErrorState } from "../components/ErrorState.js";
import { useT } from "../i18n/index.js";
import type { ApprovalAnswer } from "../page/message/approval-bar.js";

import {
  EMPTY_APPROVALS,
  NO_APPROVALS_SUBSCRIPTION,
  scopeOfApprovalAnswer,
  useFrameApprovals,
} from "./approvals.js";
import {
  NO_CONTEXT_VIEW,
  NO_CONTEXT_VIEW_SUBSCRIPTION,
  useFrameContextView,
} from "./context-view-channel.js";
import { useFrameHost } from "./host-context.js";
import { pageIdOfPanel, pageParamsOf, type PagePanelParams } from "./instance.js";
import {
  NO_QUEUE_COUNT_SUBSCRIPTION,
  QUEUED_COUNT_UNKNOWN,
  useFrameQueueCount,
} from "./queue-count.js";
import { useFrameSessionFacts } from "./session-facts.js";
import { UnknownPage } from "./UnknownPage.js";

/** Catches a page render failure so the rest of the frame keeps working. */
class PageBoundary extends Component<
  { readonly children: ReactNode; readonly title: string },
  { readonly failed: boolean; readonly attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // The page's own error is the useful detail; the frame only needs to know
    // that this tab is broken and the others are not.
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

    // The key only changes on retry, so an ordinary re-render keeps the page
    // mounted; a retry remounts it with exactly the props it had.
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}

/** Render one registered page, or the unknown-page placeholder. */
export function PageHost(props: IDockviewPanelProps<PagePanelParams>): ReactElement {
  const Scope = useFrameHost().pageScope;

  if (Scope === undefined) return <ScopedPageHost {...props} />;

  return (
    <Scope
      pageId={pageIdOfPanel(props)}
      instanceId={props.api.id}
      params={pageParamsOf(props.params)}
    >
      <ScopedPageHost {...props} />
    </Scope>
  );
}

function ScopedPageHost(props: IDockviewPanelProps<PagePanelParams>): ReactElement {
  const host = useFrameHost();
  const t = useT();
  const pageId = pageIdOfPanel(props);
  const definition = host.registry.get(pageId);
  const tabId = props.api.id;
  const Component = definition?.component;

  // The approval seam, read as an external store: a push arrives between a
  // render and its effect, and React state set from the listener would lose it.
  // A tree with no seam subscribes to nothing and reads the empty set, which is
  // the same drawing a shell with nothing waiting produces.
  const approvals = useFrameApprovals();
  const pendingApprovals = useSyncExternalStore(
    approvals?.subscribe ?? NO_APPROVALS_SUBSCRIPTION,
    approvals?.get ?? (() => EMPTY_APPROVALS),
  );

  /**
   * The set the bars on screen were drawn from.
   *
   * Held in a ref rather than read from the store at press time so an answer is
   * scoped to the request the reader actually saw: the store can drop that
   * request between the render and the click (another window decided it), and a
   * lookup against the newer set would then find nothing and drop the press on
   * the floor with no sign it was ignored.
   */
  const drawn = useRef(pendingApprovals);

  drawn.current = pendingApprovals;

  const onAnswerApproval =
    approvals === null
      ? undefined
      : (answer: ApprovalAnswer): void => {
          const scope = scopeOfApprovalAnswer(answer, drawn.current);

          // No scope means the row was never in a set this host drew, which is a
          // store bug rather than a refusal: sending it unscoped would answer
          // some other agent's request.
          if (scope === null) return;

          approvals.answer(answer, scope);
        };

  // The queue-count seam, read the same way and for the same reason. `null` from
  // the store is "the engine has not answered yet" and is not a count: the spread
  // below therefore adds no `queuedCount` key at all, never a zero. Zero is the
  // engine saying nothing is waiting, and the two must not draw alike.
  const queueCount = useFrameQueueCount();
  const queuedCount = useSyncExternalStore(
    queueCount?.subscribe ?? NO_QUEUE_COUNT_SUBSCRIPTION,
    queueCount?.get ?? (() => QUEUED_COUNT_UNKNOWN),
  );

  // The context seam, read the same way. The chip's figure is the engine's
  // `view.context` answer for the conversation this page shows, and the shell is
  // the only thing that has it: a page cannot ask the engine, and a figure
  // rebuilt here would be a second answer to one question. `null` means there is
  // nothing to draw -- no subscription, or an answer that is not a reading --
  // and the spread below then adds no `contextView` key at all, which is the
  // shape the page already treats as "no chip".
  const contextView = useFrameContextView();
  const shownContextView = useSyncExternalStore(
    contextView?.subscribe ?? NO_CONTEXT_VIEW_SUBSCRIPTION,
    contextView?.get ?? (() => NO_CONTEXT_VIEW),
  );

  // The facts that arrive with a verb as well as a value: the subagent runs, the
  // topic boundaries a divider is drawn from, and the pair that opens a run's
  // transcript. They travel through one seam because they only make sense
  // together -- a `transcript` with no `onOpenTranscript` is a panel with no way
  // to open it, and an anchor over an empty `subagents` claims a delegation that
  // did not happen.
  //
  // Every field is spread only when known. `exactOptionalPropertyTypes` catches a
  // key holding `undefined`, but it does not catch a host writing `[]` as a
  // placeholder -- and an empty list is a real answer, not an unanswered one.
  const facts = useFrameSessionFacts();
  const [active, setActive] = useState(props.api.isActive);
  const [visible, setVisible] = useState(props.api.isVisible);

  useEffect(() => {
    setActive(props.api.isActive);
    setVisible(props.api.isVisible);

    const activeDisposable = props.api.onDidActiveChange?.((event) => {
      setActive(event.isActive);
    });
    const visibleDisposable = props.api.onDidVisibilityChange?.((event) => {
      setVisible(event.isVisible);
    });

    return () => {
      activeDisposable?.dispose();
      visibleDisposable?.dispose();
    };
  }, [props.api]);

  return (
    // Dockview fills its own part wrapper, but the page root would still be
    // measured against a parent whose height it does not control. This box does
    // control it: `height: 100%` gives the page a definite area and
    // `min-height: 0` stops a long page from growing it, so the page's own
    // surface scrolls instead of stretching the panel. Deliberately no
    // `overflow` and no `tabIndex`: the page owns the single scroll axis and
    // the surface adds no tab stop of its own.
    <div className="hz-page-host">
      {Component === undefined ? (
        <UnknownPage pageId={pageId} onHide={() => host.hideTab(tabId)} />
      ) : (
        <PageBoundary title={t("page.frame.error.title")}>
          {/*
            The pair is spread, not passed as `undefined`, and only when this
            tree has a seam: this build compiles with
            `exactOptionalPropertyTypes`, where "the key is absent" and "the key
            holds undefined" are different statements. A page that received the
            keys holding nothing would be handed a bar with no verb to send it
            through, which is the one shape the pair exists to prevent.
          */}
          <Component
            instanceId={tabId}
            params={pageParamsOf(props.params)}
            active={active}
            visible={visible}
            setTitle={(title) => props.api.setTitle(title)}
            setBadge={(count) => host.badges.set(tabId, count)}
            openPage={(next, nextParams) => host.openPage(next, nextParams)}
            close={() => host.closeTab(tabId)}
            {...(onAnswerApproval === undefined ? {} : { pendingApprovals, onAnswerApproval })}
            {...(queuedCount === null ? {} : { queuedCount })}
            {...(shownContextView === null ? {} : { contextView: shownContextView })}
            {...(facts?.subagents === undefined ? {} : { subagents: facts.subagents })}
            {...(facts?.topicBoundaries === undefined
              ? {}
              : { topicBoundaries: facts.topicBoundaries })}
            {...(facts?.onOpenTranscript === undefined
              ? {}
              : { onOpenTranscript: facts.onOpenTranscript })}
            {...(facts?.transcript === undefined ? {} : { transcript: facts.transcript })}
          />
        </PageBoundary>
      )}
    </div>
  );
}
