/**
 * The workspace conversation rail: a controlled drawing of the list store.
 *
 * What "controlled" buys
 *   The component decides nothing about the data. Rows, their order, their
 *   badges and the five states arrive as a {@link ConversationListReading}; the
 *   legacy entry arrives beside it as its own reading. Re-reading, paging,
 *   retrying and opening are callbacks. A drawing that fetched for itself would
 *   be a second place where the list is decided, and the two would disagree the
 *   moment either changed.
 *
 * Why every sentence is a prop
 *   The rail is mounted by hosts with different catalogues, and this module is
 *   the one place where a sentence is drawn rather than looked up. The defaults
 *   below are the English a bare mount shows; a host passes its own copy -- from
 *   whatever catalogue it uses -- and none of it reaches a locale directory.
 *
 * Why the legacy entry is drawn apart from the rows
 *   It is not a listed conversation: it has no page, no badge and no place in
 *   the engine's order. Drawing it in the list would make it participate in an
 *   order it is not part of; it is a separate entry at the foot of the rail.
 *
 * Keyboard reach
 *   Every row, the legacy entry, retry and "load more" are buttons, so Tab
 *   reaches them and Enter or Space activates them with no handler of ours. The
 *   open row is marked with `aria-current` and the badge carries its count in
 *   its accessible name, because a number alone is not a sentence.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";

import type {
  ConversationListItem,
  ConversationListReading,
  ConversationOpenTarget,
  LegacyConversationReading,
} from "./workspace-conversation-list-state.js";

/** The badge ceiling drawn for a capped reading; the core's own cap is 99. */
const DEFAULT_BADGE_CAP = 99;

/**
 * One conversation the rail asks its host to open.
 *
 * The pair is the conversation's identity, exactly as the store hands it over.
 * `title` is the text the row already draws, passed along so the tab can show the
 * same name instead of the tail of the id; `null` is the engine's "not named
 * yet", not an empty name, and a host leaves the key out of the tab's params
 * rather than claiming the conversation is called "".
 */
export interface ConversationOpenChoice extends ConversationOpenTarget {
  /** The listing page's title; `null` when the engine has no summary yet. */
  readonly title: string | null;
}

/** Every word the rail can draw; a host overrides any subset of it. */
export interface ConversationListCopy {
  /** The rail's accessible name, and the name a screen reader lands in. */
  readonly label: string;
  /** Drawn for a row whose conversation has no title yet. */
  readonly untitled: string;
  /** Drawn when the engine listed no conversations. */
  readonly empty: string;
  /** Drawn while the first page is in flight. */
  readonly loading: string;
  /** The retry action's label. */
  readonly retry: string;
  /** The next-page action's label. */
  readonly loadMore: string;
  /** The optional new-conversation action's label. */
  readonly create: string;
  /** The word after a badge's count in its accessible name. */
  readonly badge: string;
  /** The marker on the row the reader has open. */
  readonly open: string;
  /** The marker on a row whose conversation is still writing. */
  readonly activity: string;
  /** The legacy entry's label. */
  readonly legacy: string;
  /** The action that re-reads a refused legacy conversation. */
  readonly legacyRetry: string;
  /** The context-menu action label to delete a conversation. */
  readonly deleteAction?: string;
}

/** The English a bare mount draws; every field is overridable by `props.copy`. */
export const DEFAULT_CONVERSATION_LIST_COPY: ConversationListCopy = Object.freeze({
  label: "Conversations",
  untitled: "Untitled conversation",
  empty: "No conversations yet.",
  loading: "Loading conversations",
  retry: "Try again",
  loadMore: "Load more",
  create: "New conversation",
  badge: "unread",
  open: "Open",
  activity: "Active",
  legacy: "Legacy conversation",
  legacyRetry: "Check the legacy conversation again",
  deleteAction: "Delete conversation",
});

/** Props of {@link WorkspaceConversationList}. */
export interface WorkspaceConversationListProps {
  /** What the list store holds for the current scope. */
  readonly reading: ConversationListReading;
  /** What the legacy probe found; absent draws no entry at all. */
  readonly legacy?: LegacyConversationReading;
  /** Overrides for any of the rail's sentences. */
  readonly copy?: Partial<ConversationListCopy>;
  /** The badge ceiling, drawn capped as `<cap>+`; defaults to the core's 99. */
  readonly badgeCap?: number;
  /** Where a clicked conversation goes, carrying the title the row draws. */
  readonly onOpen?: (target: ConversationOpenChoice) => void;
  /** Re-read the first page after a refusal. */
  readonly onRetry?: () => void;
  /** Ask for the next page. */
  readonly onLoadMore?: () => void;
  /** The optional new-conversation seam; absent draws no action. */
  readonly onCreate?: () => void;
  readonly creating?: boolean;
  /** Open the legacy conversation; absent draws no entry. */
  readonly onOpenLegacy?: () => void;
  /** Re-read a refused legacy conversation. */
  readonly onRetryLegacy?: () => void;
  /** Ask to delete a listed conversation from the context menu. */
  readonly onDelete?: (target: ConversationOpenChoice) => void;
  /** Id of the conversation currently being deleted, if any. */
  readonly deletingConversationId?: string | null;
  /** Extra class names for the rail's box. */
  readonly className?: string;
}

/** @returns the badge's drawn text: the count, or the ceiling in capped form */
function badgeText(item: ConversationListItem, cap: number): string {
  if (item.badgeCapped) return `${String(cap)}+`;

  return String(item.badge);
}

/** Join the rail's own class with a host's, when it gave one. */
function classes(extra: string | undefined): string {
  const base = "hz-workspace-conversation-list";

  return extra === undefined || extra === "" ? base : `${base} ${extra}`;
}

/** One clickable conversation row. */
function Row({
  item,
  copy,
  cap,
  onOpen,
  onOpenMenu,
}: {
  readonly item: ConversationListItem;
  readonly copy: ConversationListCopy;
  readonly cap: number;
  readonly onOpen: ((target: ConversationOpenChoice) => void) | undefined;
  readonly onOpenMenu: ((target: ConversationOpenChoice, x: number, y: number) => void) | undefined;
}): ReactElement {
  const text = item.badge > 0 ? badgeText(item, cap) : null;

  return (
    <li className="hz-workspace-conversation-list__item">
      <button
        type="button"
        className="hz-workspace-conversation-list__row"
        aria-current={item.open ? "true" : undefined}
        onClick={() => {
          onOpen?.({
            agentId: item.agentId,
            conversationId: item.conversationId,
            title: item.title,
          });
        }}
        onContextMenu={
          onOpenMenu === undefined
            ? undefined
            : (event) => {
                event.preventDefault();
                onOpenMenu(
                  {
                    agentId: item.agentId,
                    conversationId: item.conversationId,
                    title: item.title,
                  },
                  event.clientX,
                  event.clientY,
                );
              }
        }
      >
        <span className="hz-workspace-conversation-list__title" title={item.title ?? copy.untitled}>
          {item.title ?? copy.untitled}
        </span>
        {item.open ? (
          <span className="hz-workspace-conversation-list__marker">{copy.open}</span>
        ) : null}
        {item.streaming ? (
          <span className="hz-workspace-conversation-list__activity" aria-label={copy.activity}>
            {copy.activity}
          </span>
        ) : null}
        {text === null ? null : (
          <span
            className="hz-workspace-conversation-list__badge"
            aria-label={`${text} ${copy.badge}`}
            data-badge={item.badge}
            data-capped={item.badgeCapped ? "true" : undefined}
          >
            {text}
          </span>
        )}
      </button>
    </li>
  );
}

/** The skeleton the first page is read under. */
function Skeleton({ copy }: { readonly copy: ConversationListCopy }): ReactElement {
  return (
    <div className="hz-workspace-conversation-list__loading" role="status" aria-busy="true">
      <p>{copy.loading}</p>
      <ul className="hz-workspace-conversation-list__skeleton" aria-hidden="true">
        <li />
        <li />
        <li />
      </ul>
    </div>
  );
}

/**
 * Draw one workspace conversation rail.
 *
 * @param props the reading, the legacy reading, the sentences and the callbacks
 * @returns the rail, or `null` while no scope is being followed
 */
interface RowContextMenuState {
  readonly target: ConversationOpenChoice;
  readonly x: number;
  readonly y: number;
}

export function WorkspaceConversationList(
  props: WorkspaceConversationListProps,
): ReactElement | null {
  const [menu, setMenu] = useState<RowContextMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const reading = props.reading;

  useEffect(() => {
    if (menu === null) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [menu]);

  // No scope is followed yet: there is nothing to say about a list nobody
  // asked for, and a skeleton would claim a request that was never made.
  if (reading.status === "idle") return null;

  const copy: ConversationListCopy = { ...DEFAULT_CONVERSATION_LIST_COPY, ...props.copy };
  const legacy = props.legacy ?? { status: "absent" };
  const cap = props.badgeCap ?? DEFAULT_BADGE_CAP;
  const openMenu =
    props.onDelete === undefined
      ? undefined
      : (target: ConversationOpenChoice, clientX: number, clientY: number) => {
          const maxX =
            typeof window !== "undefined" ? Math.max(0, window.innerWidth - 180) : clientX;
          const maxY =
            typeof window !== "undefined" ? Math.max(0, window.innerHeight - 60) : clientY;
          setMenu({
            target,
            x: Math.max(0, Math.min(clientX, maxX)),
            y: Math.max(0, Math.min(clientY, maxY)),
          });
        };

  return (
    <section
      className={classes(props.className)}
      aria-label={copy.label}
      data-status={reading.status}
    >
      {reading.status === "loading" ? <Skeleton copy={copy} /> : null}

      {reading.status === "failed" ? (
        <div className="hz-workspace-conversation-list__failure" role="alert">
          <p>{reading.reason}</p>
          {props.onRetry === undefined ? null : (
            <button
              type="button"
              className="hz-workspace-conversation-list__action"
              onClick={props.onRetry}
            >
              {copy.retry}
            </button>
          )}
        </div>
      ) : null}

      {reading.status === "empty" || reading.status === "ready" ? (
        <div className="hz-workspace-conversation-list__empty" role="status">
          {reading.status === "empty" && legacy.status !== "available" ? <p>{copy.empty}</p> : null}
          {props.onCreate === undefined ? null : (
            <button
              type="button"
              className="hz-workspace-conversation-list__action"
              onClick={props.onCreate}
              disabled={props.creating === true}
              aria-busy={props.creating === true}
            >
              {copy.create}
            </button>
          )}
        </div>
      ) : null}

      {reading.status === "ready" ? (
        <>
          <ul className="hz-workspace-conversation-list__rows" aria-label={copy.label}>
            {reading.rows.map((item) => (
              <Row
                key={item.conversationId}
                item={item}
                copy={copy}
                cap={cap}
                onOpen={props.onOpen}
                onOpenMenu={openMenu}
              />
            ))}
          </ul>
          {reading.hasMore ? (
            <button
              type="button"
              className="hz-workspace-conversation-list__action"
              onClick={props.onLoadMore}
              disabled={reading.loadingMore}
              aria-busy={reading.loadingMore ? "true" : undefined}
            >
              {copy.loadMore}
            </button>
          ) : null}
        </>
      ) : null}

      {legacy.status === "available" && props.onOpenLegacy !== undefined ? (
        <button
          type="button"
          className="hz-workspace-conversation-list__legacy"
          onClick={props.onOpenLegacy}
        >
          {copy.legacy}
        </button>
      ) : null}

      {legacy.status === "failed" ? (
        <div className="hz-workspace-conversation-list__legacy-failure" role="alert">
          <p>{legacy.reason}</p>
          {props.onRetryLegacy === undefined ? null : (
            <button
              type="button"
              className="hz-workspace-conversation-list__action"
              onClick={props.onRetryLegacy}
            >
              {copy.legacyRetry}
            </button>
          )}
        </div>
      ) : null}

      {menu !== null && props.onDelete !== undefined ? (
        <div
          ref={menuRef}
          className="hz-workspace-context-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
        >
          <button
            type="button"
            role="menuitem"
            className="hz-workspace-context-menu__item hz-workspace-context-menu__item--danger"
            disabled={props.deletingConversationId === menu.target.conversationId}
            onClick={() => {
              const target = menu.target;
              setMenu(null);
              props.onDelete?.(target);
            }}
          >
            {copy.deleteAction ?? DEFAULT_CONVERSATION_LIST_COPY.deleteAction}
          </button>
        </div>
      ) : null}
    </section>
  );
}
