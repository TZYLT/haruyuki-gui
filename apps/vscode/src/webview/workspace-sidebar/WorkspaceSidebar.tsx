/**
 * The mixed sidebar's drawing.
 *
 * One surface, four regions: the agent header, the four-cell status band, the
 * five page entries, and the external action that sits apart from them. The
 * document is a view in the editor's sidebar, so it is narrow by nature and has
 * no frame of its own.
 *
 * ## Why the component is data-in
 *
 * Every visible word arrives in {@link WorkspaceSidebarState}, already resolved
 * by the host. This file owns layout and interaction only: no catalogue import,
 * no subscription, no message spelling. That is what lets the same component be
 * rendered from a provider's state in a test without a second copy of the facts
 * that produced it.
 *
 * ## The four layouts
 *
 * - **loading** — the agent header and the band are skeletons, and the band's
 *   cells carry no stale figures. The page entries are host facts, not engine
 *   facts, so they stay reachable while the engine is still starting.
 * - **ready** — every region is drawn from the state.
 * - **empty** — the host answered that there is no agent. The band cells say
 *   unknown rather than zero, and the page entries stay reachable.
 * - **error** — the host's own failure sentence and a retry control. The band
 *   again says unknown, because an answer from before the failure is not this
 *   connection's answer.
 *
 * Narrow widths are a layout rule in `sidebar.css`, not a second component: the
 * band becomes one column and the header keeps its description on one line.
 *
 * ## Keyboard and names
 *
 * Available entries and the agent switch are native buttons, so Tab reaches
 * them, Enter and Space press them, and `:focus-visible` draws the shared ring.
 * An unavailable entry is a plain row, not a disabled button: it has no action,
 * and a disabled button would either be skipped by Tab or announce an action
 * that cannot happen. Its title, the unavailable chip and the reason are read
 * in order, which is the whole explanation.
 */

import { useId, useState, type ReactElement, type ReactNode } from "react";

import {
  Button,
  ContextChip,
  ErrorState,
  hasContextFigure,
  Icon,
  Skeleton,
  Tag,
} from "@haruyuki/ui";

import {
  WORKSPACE_SIDEBAR_COMMAND,
  type WorkspaceSidebarCommandMessage,
  type WorkspaceSidebarPageView,
  type WorkspaceSidebarPermissionReceipt,
  type WorkspaceSidebarState,
} from "../../shared/workspace-sidebar.js";

/** Props of {@link WorkspaceSidebar}. */
export interface WorkspaceSidebarProps {
  /** The state the host last posted. */
  readonly state: WorkspaceSidebarState;
  /** Post one command to the host. */
  readonly onCommand: (command: WorkspaceSidebarCommandMessage) => void;
  /** The host's answer to the last permission request, when it answered one. */
  readonly receipt?: WorkspaceSidebarPermissionReceipt | null;
}

/** The band cells, in reading order. */
const BAND_CELLS = [
  { key: "permissionMode", labelKey: "permissionLabel" },
  { key: "context", labelKey: "contextLabel" },
  { key: "pendingApprovals", labelKey: "approvalsLabel" },
  { key: "concurrency", labelKey: "concurrencyLabel" },
] as const;

/** One band cell descriptor. */
type BandCell = (typeof BAND_CELLS)[number];

/**
 * The value of one count cell.
 *
 * @param value the measured count, or `null`
 * @param unknown the word for an unreported value
 * @returns the figure or the unknown word
 */
function countText(value: number | null, unknown: string): string {
  return value === null ? unknown : String(value);
}

/**
 * The agent header.
 *
 * A drawing, not a chooser: the switch button asks the host to open the real
 * switcher, because a list here would be a second place that selects an agent.
 *
 * @param props the state and the command sink
 * @returns the header for the state's layout
 */
function AgentHeader({
  state,
  onCommand,
}: {
  readonly state: WorkspaceSidebarState;
  readonly onCommand: (command: WorkspaceSidebarCommandMessage) => void;
}): ReactElement {
  const headingId = useId();
  const { copy } = state;

  if (state.phase === "loading") {
    return (
      <section
        className="hz-workspace-sidebar__agent"
        aria-label={copy.agentLabel}
        aria-busy="true"
        data-testid="workspace-sidebar-agent-loading"
      >
        <Skeleton width="70%" />
        <Skeleton width="90%" />
      </section>
    );
  }

  if (state.phase === "empty") {
    return (
      <section
        className="hz-workspace-sidebar__agent"
        aria-label={copy.agentLabel}
        data-testid="workspace-sidebar-agent-empty"
      >
        <h2 className="hz-workspace-sidebar__agent-heading" id={headingId}>
          {copy.agentLabel}
        </h2>
        <p className="hz-workspace-sidebar__status" role="status">
          {copy.empty}
        </p>
      </section>
    );
  }

  if (state.phase === "error") {
    const reselect = state.recovery === "reselect";
    // A lost connection is not a failed agent listing: the heading names the
    // connection and the one control asks the runtime to connect again, which
    // is the retry command's own behaviour.
    const reconnect = state.recovery === "reconnect";

    return (
      <section
        className="hz-workspace-sidebar__agent"
        aria-label={copy.agentLabel}
        data-testid="workspace-sidebar-agent-error"
      >
        {reselect ? (
          <div className="hz-workspace-sidebar__failure" role="alert">
            <p className="hz-workspace-sidebar__failure-title">{copy.errorTitle}</p>
            {state.error === null ? null : (
              <p className="hz-workspace-sidebar__failure-detail">{state.error}</p>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onCommand({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "switch-agent" });
              }}
            >
              {copy.switchAgent}
            </Button>
          </div>
        ) : reconnect ? (
          <div className="hz-workspace-sidebar__failure" role="alert">
            <p className="hz-workspace-sidebar__failure-title">{copy.reconnectTitle}</p>
            {state.error === null ? null : (
              <p className="hz-workspace-sidebar__failure-detail">{state.error}</p>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onCommand({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "retry" });
              }}
            >
              {copy.reconnectAction}
            </Button>
          </div>
        ) : (
          <ErrorState
            title={copy.errorTitle}
            {...(state.error === null ? {} : { detail: state.error })}
            onRetry={() => {
              onCommand({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "retry" });
            }}
          />
        )}
      </section>
    );
  }

  const agent = state.agent;

  return (
    <section
      className="hz-workspace-sidebar__agent"
      aria-labelledby={headingId}
      data-testid="workspace-sidebar-agent"
    >
      <div className="hz-workspace-sidebar__agent-row">
        <h2 className="hz-workspace-sidebar__agent-name" id={headingId}>
          {agent?.name ?? copy.agentLabel}
        </h2>
        <button
          type="button"
          className="hz-workspace-sidebar__switch"
          aria-label={copy.switchAgent}
          title={copy.switchAgent}
          onClick={() => {
            onCommand({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "switch-agent" });
          }}
          data-testid="workspace-sidebar-switch-agent"
        >
          <Icon name="chevronDown" />
        </button>
      </div>
      {agent?.description == null ? null : (
        <p className="hz-workspace-sidebar__agent-description" title={agent.description}>
          {agent.description}
        </p>
      )}
    </section>
  );
}

/**
 * The status band.
 *
 * A definition list rather than four loose rows: each label and its figure are
 * one term/description pair, which is what makes a screen reader read the word
 * and the value together instead of as eight unrelated lines.
 *
 * @param props the state
 * @returns the band, with skeletons while loading
 */
function StatusBand({
  state,
  onCommand,
}: {
  readonly state: WorkspaceSidebarState;
  readonly onCommand: (command: WorkspaceSidebarCommandMessage) => void;
}): ReactElement {
  const { copy, band } = state;
  // One id for the permission cell's explanation, shared by the value that is
  // described and the sentence that describes it.
  const permissionReasonId = useId();

  if (state.phase === "loading") {
    return (
      <div
        className="hz-workspace-sidebar__band"
        role="group"
        aria-label={copy.statusLabel}
        aria-busy="true"
        data-testid="workspace-sidebar-band-loading"
      >
        {BAND_CELLS.map((cell) => (
          <Skeleton key={cell.key} height={12} />
        ))}
      </div>
    );
  }

  return (
    <dl className="hz-workspace-sidebar__band" aria-label={copy.statusLabel}>
      {BAND_CELLS.map((cell) => (
        <div className="hz-workspace-sidebar__band-cell" key={cell.key}>
          <dt className="hz-workspace-sidebar__band-label">{copy[cell.labelKey]}</dt>
          <dd
            className={
              cell.key === "permissionMode"
                ? "hz-workspace-sidebar__band-value hz-workspace-sidebar__band-value--permission"
                : "hz-workspace-sidebar__band-value"
            }
          >
            {bandCell(cell.key, state, onCommand, permissionReasonId)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Draw one band cell's value.
 *
 * @param key which cell
 * @param state the state that carries the figures
 * @param onCommand the command sink, for the one cell that is a control
 * @param permissionReasonId the id of the permission cell's explanation
 * @returns the cell's content
 */
function bandCell(
  key: BandCell["key"],
  state: WorkspaceSidebarState,
  onCommand: (command: WorkspaceSidebarCommandMessage) => void,
  permissionReasonId: string,
): ReactNode {
  const { copy, band } = state;

  if (key === "context") {
    // The reading can exist without a figure: a stated window and no usage
    // report still reach this band. Ask the chip's own rule whether there is a
    // number to draw, so an unmatched reading says Unknown instead of leaving
    // the cell empty -- and never becomes a zero nobody measured.
    return hasContextFigure(band.context) ? (
      <ContextChip view={band.context} />
    ) : (
      <span>{copy.unknown}</span>
    );
  }

  if (key === "permissionMode") {
    const mode = band.permissionMode ?? copy.unknown;

    // A tier that cannot be changed here is a fact, not an unknown figure: the
    // row keeps the reported value and says why there is no control, instead of
    // offering a button that would do nothing. The explanation is visible text
    // and the value is described by it, so a reader who cannot hover still gets
    // the reason -- an unknown tier keeps its connection reason the same way.
    if (!band.permissionWritable) {
      const reason = band.permissionReason;

      return (
        <>
          <span
            title={reason ?? undefined}
            {...(reason === null ? {} : { "aria-describedby": permissionReasonId })}
          >
            {mode}
          </span>
          {reason === null ? null : (
            <span className="hz-workspace-sidebar__permission-reason" id={permissionReasonId}>
              {reason}
            </span>
          )}
        </>
      );
    }

    return (
      <Button
        variant="ghost"
        size="sm"
        className="hz-workspace-sidebar__permission"
        // The visible word is the tier; the name states both the tier and the
        // action, because a control named only "Change" would hide what it
        // changes and one named only the tier would offer no action.
        aria-label={`${copy.permissionAction}: ${mode}`}
        title={copy.permissionAction}
        onClick={() => {
          onCommand({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "open-permission" });
        }}
        data-testid="workspace-sidebar-permission"
      >
        {mode}
      </Button>
    );
  }

  if (key === "pendingApprovals") {
    return <span>{countText(band.pendingApprovals, copy.unknown)}</span>;
  }

  return <span>{countText(band.concurrency, copy.unknown)}</span>;
}

/**
 * One navigable entry.
 *
 * @param props the entry, whether it sits outside the page list, and the sink
 * @returns a button for an available entry, a readable row otherwise
 */
function EntryRow({
  entry,
  external,
  copy,
  onActivate,
}: {
  readonly entry: WorkspaceSidebarPageView;
  readonly external: boolean;
  readonly copy: WorkspaceSidebarState["copy"];
  readonly onActivate: (entryId: string) => void;
}): ReactElement {
  const reasonId = useId();
  const [expanded, setExpanded] = useState(false);
  const classes = [
    "hz-workspace-sidebar__entry",
    external ? "hz-workspace-sidebar__entry--external" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");

  const content = (
    <>
      <span className="hz-workspace-sidebar__entry-icon" aria-hidden="true">
        <Icon name={entry.icon} />
      </span>
      <span className="hz-workspace-sidebar__entry-title">{entry.title}</span>
      {entry.available ? null : <Tag text={copy.unavailable} />}
    </>
  );

  if (entry.available) {
    return (
      <li className="hz-workspace-sidebar__entry-item" data-available="true" data-entry={entry.id}>
        <button
          type="button"
          className={classes}
          onClick={() => {
            onActivate(entry.id);
          }}
          data-testid={`workspace-sidebar-entry-${entry.id}`}
        >
          {content}
        </button>
      </li>
    );
  }

  if (entry.reason === null) {
    return (
      <li
        className="hz-workspace-sidebar__entry-item hz-workspace-sidebar__entry-item--unavailable"
        data-available="false"
        data-entry={entry.id}
        data-testid={`workspace-sidebar-entry-${entry.id}`}
      >
        <div className={classes}>{content}</div>
      </li>
    );
  }

  // The row is a disclosure, not a destination: pressing it opens the short
  // reason in place and never sends a command, so it cannot open a page or an
  // external window. `aria-describedby` exposes the explanation before expansion.
  return (
    <li
      className="hz-workspace-sidebar__entry-item hz-workspace-sidebar__entry-item--unavailable"
      data-available="false"
      data-entry={entry.id}
      data-testid={`workspace-sidebar-entry-${entry.id}`}
    >
      <button
        type="button"
        className={`${classes} hz-workspace-sidebar__entry--disclosure`}
        aria-expanded={expanded}
        aria-controls={reasonId}
        aria-describedby={reasonId}
        onClick={() => {
          setExpanded((previous) => !previous);
        }}
      >
        {content}
      </button>
      <p
        className="hz-workspace-sidebar__entry-reason"
        id={reasonId}
        data-expanded={expanded ? "true" : "false"}
        hidden={!expanded}
      >
        {entry.reason}
      </p>
    </li>
  );
}

/**
 * Draw the mixed sidebar.
 *
 * @param props the state and the command sink
 * @returns the sidebar
 */
export function WorkspaceSidebar({
  state,
  onCommand,
  receipt,
}: WorkspaceSidebarProps): ReactElement {
  const { copy } = state;
  const activate = (entryId: string): void => {
    onCommand({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "activate-entry", entryId });
  };

  const failedPermission =
    receipt?.status === "unavailable" ? (receipt.reason ?? copy.permissionReadOnly) : null;

  return (
    <aside
      className="hz-workspace-sidebar"
      aria-label={copy.navigationLabel}
      aria-busy={state.phase === "loading" ? true : undefined}
      data-phase={state.phase}
      data-testid="workspace-sidebar"
    >
      <AgentHeader state={state} onCommand={onCommand} />
      <StatusBand state={state} onCommand={onCommand} />
      {failedPermission === null ? null : (
        <p className="hz-workspace-sidebar__receipt" role="status">
          {failedPermission}
        </p>
      )}
      {state.pages.length === 0 ? null : (
        <nav className="hz-workspace-sidebar__pages" aria-label={copy.pagesLabel}>
          <ul className="hz-workspace-sidebar__entry-list">
            {state.pages.map((entry) => (
              <EntryRow
                key={entry.id}
                entry={entry}
                external={false}
                copy={copy}
                onActivate={activate}
              />
            ))}
          </ul>
        </nav>
      )}
      {state.external === null ? null : (
        <section className="hz-workspace-sidebar__external" aria-label={copy.externalLabel}>
          <h2 className="hz-workspace-sidebar__section-title">{copy.externalLabel}</h2>
          <ul className="hz-workspace-sidebar__entry-list">
            <EntryRow entry={state.external} external copy={copy} onActivate={activate} />
          </ul>
        </section>
      )}
    </aside>
  );
}
