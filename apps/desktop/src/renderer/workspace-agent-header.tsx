/**
 * The workspace rail's agent header: the one agent the reader is about.
 *
 * Why one identity and not a list
 *   The top bar's switcher already owns the choice: it draws the directory and
 *   announces a switch, and the container moves every surface that follows the
 *   window from that one announcement. A list here would be a second control for
 *   the same decision -- a row that looks chosen on a surface that cannot choose,
 *   and a second place to keep in step with the engine. So this header draws only
 *   the current agent: the name first, then the engine's description and the
 *   host's icon when the row carries them. Nothing here is a button.
 *
 * Why the identity is looked up rather than passed as its own prop
 *   The snapshot already answers the two questions this header asks -- which
 *   read arrived, and which id the container points at -- and splitting the row
 *   out would make the caller decide what "the current row" means. The lookup
 *   lives here, so a ready read whose current id is missing still draws something
 *   true (the id itself) instead of an empty line.
 *
 * Why every word is a prop
 *   The shell is the only layer that knows the running locale, and the catalogue
 *   it draws from is not the renderer's to import. So the title, the three
 *   status lines and the retry label all travel in `copy`: no visible string is
 *   written here, and the same markup renders in every language the shell
 *   supports.
 *
 * Why a missing name is drawn as the id
 *   The engine reports `name: null` for an agent created without one. The id is
 *   then the only true thing there is to show: a placeholder sentence would be
 *   wording this component invented, and an empty row would look like a bug. The
 *   id is the same handle the selection signal carries, so what is shown and what
 *   is drawn cannot drift apart.
 *
 * Why no identity is drawn while loading or failed
 *   A read replaces the previous answer, so a row from the read being replaced is
 *   not that read's answer. Keeping it under a loading skeleton or a failure
 *   banner would leave the previous agent on screen as if it were still true,
 *   which is the residue this surface must not leave. Empty has no current row by
 *   definition, so it leaves the status sentence alone too.
 */

import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";

import type {
  AgentReadFailure,
  AgentRowFields,
  AgentSelectionSnapshot,
} from "./workspace-agent-selection.js";

/**
 * A row as this header draws it.
 *
 * The contract's own row carries an id and a name; the engine also knows the
 * model an agent was created with, and this optional field is where a
 * description arrives when the row gains one. It is optional on purpose: a row
 * without a description is a complete row for this surface, and a header that
 * required one could not draw the contract's rows at all.
 *
 * `icon` is host-supplied decoration rather than an engine field: the engine's
 * agent rows carry no icon today, so it is absent for every real row and the
 * header draws no placeholder for it. It exists so a host that has one can pass
 * it without this component inventing a shape the data does not have.
 */
export interface AgentHeaderRow extends AgentRowFields {
  /** The engine's description of the agent, when it sent one. */
  readonly description?: string | null;
  /** Drawn before the name when the host has one; absent draws nothing. */
  readonly icon?: ReactNode;
}

/**
 * Every word the header shows.
 *
 * Injected as one object rather than as five props so a caller cannot supply half
 * a translation: a header with a translated title and an untranslated retry
 * button is the failure this shape prevents.
 */
export interface AgentHeaderCopy {
  /** The section heading. */
  readonly title: string;
  /** Shown while a read is travelling. */
  readonly loading: string;
  /** Shown when the read answered with no agents at all. */
  readonly empty: string;
  /** Shown when the read failed, above the engine's own words. */
  readonly failure: string;
  /** The label of the button that asks again. */
  readonly retry: string;
}

/** Props of {@link WorkspaceAgentHeader}. */
export interface WorkspaceAgentHeaderProps {
  /** The read's state and the current choice, as the container published them. */
  readonly snapshot: AgentSelectionSnapshot<AgentHeaderRow>;
  /** The wording for every state. */
  readonly copy: AgentHeaderCopy;
  /**
   * Ask again, or omit to hide the retry entry.
   *
   * Both this and the failure's own `retryable` flag have to allow it: a failure
   * the seam marked as final gets no button even where a sink exists.
   */
  readonly onRetry?: () => void;
}

/**
 * The engine's words for one failed read.
 *
 * @param failure the failure arm the seam published
 * @returns the detail when the engine sent one, or `null`
 */
function failureDetail(failure: AgentReadFailure): string | null {
  const detail = failure.detail?.trim() ?? "";

  return detail === "" ? null : detail;
}

/**
 * Draw the workspace rail's current agent.
 *
 * The header is a drawing, not a chooser: it looks the current id up in the read
 * it was given and draws that one row, or the engine's status sentence when
 * there is no row to draw. It never enumerates the other agents, so a loading or
 * failed read cannot leave an earlier row behind as if it were still the answer.
 *
 * @param props the snapshot, the wording and the retry sink
 * @returns the header, in whichever state the snapshot names
 */
export function WorkspaceAgentHeader({
  snapshot,
  copy,
  onRetry,
}: WorkspaceAgentHeaderProps): ReactElement {
  const titleId = useId();
  const { state, currentAgentId } = snapshot;
  const detail = state.status === "failed" ? failureDetail(state.failure) : null;
  const canRetry = state.status === "failed" && state.failure.retryable && onRetry !== undefined;
  const current =
    state.status === "ready" && currentAgentId !== null
      ? state.agents.find((agent) => agent.id === currentAgentId)
      : undefined;
  const name = current?.name ?? currentAgentId;
  const description = current?.description?.trim() ?? "";
  const icon = current?.icon ?? null;
  const hasIdentity = state.status === "ready" && name !== null;

  return (
    <section
      className="workspace-agent-header"
      data-status={state.status}
      data-testid="workspace-agent-header"
      aria-labelledby={titleId}
      aria-busy={state.status === "loading"}
    >
      {hasIdentity ? null : (
        <h2 className="workspace-agent-header__title" id={titleId}>
          {copy.title}
        </h2>
      )}

      {state.status === "loading" ? (
        <p className="workspace-agent-header__status" role="status">
          {copy.loading}
        </p>
      ) : null}

      {state.status === "empty" ? (
        <p className="workspace-agent-header__status" role="status">
          {copy.empty}
        </p>
      ) : null}

      {state.status === "failed" ? (
        <div className="workspace-agent-header__failure" role="alert">
          <p className="workspace-agent-header__status">{copy.failure}</p>
          {detail === null ? null : <p className="workspace-agent-header__detail">{detail}</p>}
          {canRetry ? (
            <button
              className="workspace-agent-header__retry"
              type="button"
              onClick={onRetry}
              data-testid="workspace-agent-header-retry"
            >
              {copy.retry}
            </button>
          ) : null}
        </div>
      ) : null}

      {hasIdentity ? (
        <div
          className="workspace-agent-header__identity"
          data-testid="workspace-agent-identity"
          data-agent-id={currentAgentId ?? ""}
        >
          {icon === null ? null : (
            <span className="workspace-agent-header__icon" aria-hidden="true">
              {icon}
            </span>
          )}
          <div className="workspace-agent-header__text">
            <h2 className="workspace-agent-header__name" id={titleId}>
              {name}
            </h2>
            {description === "" ? null : (
              <p className="workspace-agent-header__description">{description}</p>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------ the switcher -- */

/**
 * A row as the switcher card draws it.
 *
 * The same contract row the rail header uses, icon included; the name is kept
 * apart so a caller reading the switcher's props does not have to know which
 * surface first declared the shape.
 */
export type AgentSwitcherRow = AgentHeaderRow;

/** Every word the switcher card and its panel show. */
export interface AgentSwitcherCopy {
  /** Accessible name of the panel. */
  readonly label: string;
  /** Accessible name of the agent list, and the prompt when nothing is chosen. */
  readonly selectLabel: string;
  readonly loading: string;
  readonly empty: string;
  readonly failure: string;
  readonly retry: string;
}

/** Props of {@link WorkspaceAgentSwitcher}. */
export interface WorkspaceAgentSwitcherProps {
  /** The directory read and the current choice, as the workspace publishes them. */
  readonly snapshot: AgentSelectionSnapshot<AgentSwitcherRow>;
  readonly copy: AgentSwitcherCopy;
  /**
   * Point the workspace at an agent; the switcher binds, opens and moves nothing.
   *
   * The workspace's own header and conversation list already follow this choice,
   * so this is the only thing a switch does here.
   */
  readonly onSelect: (agentId: string) => void;
  /** Ask the directory again; absent draws no retry entry. */
  readonly onRetry?: () => void;
}

/**
 * The workspace's current agent in the top bar, and the agent list under it.
 *
 * The card draws exactly what the directory holds for the chosen agent: its name
 * (the id when the engine sent no name, the same fallback the rail header uses),
 * its description and its icon when the data carries them. An absent field draws
 * nothing rather than a placeholder sentence, and the only non-data word on the
 * card is the catalogue's own selection prompt, drawn when nothing is chosen.
 *
 * The panel is the switcher: one row per agent, `aria-pressed` on the chosen
 * one, and the engine's own detail plus a retry entry when the read failed. A
 * chosen row closes the panel and hands focus back to the card, the way a menu
 * ends after a choice. It deliberately carries nothing else. Starting a
 * conversation and the current agent's conversation list belong to the rail's
 * structure card, which is the surface that owns navigation; drawing them here
 * too would put the same action in two places with two chances to disagree.
 *
 * @param props the snapshot, the wording and the two sinks
 * @returns the card and, when opened, the agent list
 */
export function WorkspaceAgentSwitcher(props: WorkspaceAgentSwitcherProps): ReactElement {
  const { snapshot, copy } = props;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const card = useRef<HTMLButtonElement | null>(null);
  const { state, currentAgentId } = snapshot;

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent): void => {
      if (!(event.target instanceof Node) || root.current?.contains(event.target) === true) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setOpen(false);
      card.current?.focus();
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const current =
    state.status === "ready"
      ? state.agents.find((agent) => agent.id === currentAgentId)
      : undefined;
  const name =
    state.status === "loading"
      ? copy.loading
      : state.status === "empty"
        ? copy.empty
        : state.status === "failed"
          ? copy.failure
          : current !== undefined
            ? (current.name ?? current.id)
            : currentAgentId !== null
              ? currentAgentId
              : copy.selectLabel;
  const description = current?.description?.trim() ?? "";
  const icon = current?.icon ?? null;
  const canRetry =
    state.status === "failed" && state.failure.retryable && props.onRetry !== undefined;

  return (
    <div
      className="hz-workspace-agent-switcher"
      data-testid="workspace-agent-switcher"
      data-status={state.status}
      ref={root}
    >
      <button
        type="button"
        className="hz-workspace-agent-switcher__card"
        data-testid="workspace-agent-switcher-card"
        data-agent-id={currentAgentId ?? ""}
        aria-expanded={open}
        aria-busy={state.status === "loading"}
        ref={card}
        onClick={() => {
          setOpen((previous) => !previous);
        }}
      >
        {icon === null ? null : (
          <span className="hz-workspace-agent-switcher__icon" aria-hidden="true">
            {icon}
          </span>
        )}
        <span className="hz-workspace-agent-switcher__text">
          <span className="hz-workspace-agent-switcher__name">{name}</span>
          {description === "" ? null : (
            <span className="hz-workspace-agent-switcher__description">{description}</span>
          )}
        </span>
        <span className="hz-workspace-agent-switcher__chevron" aria-hidden="true">
          {"▾"}
        </span>
      </button>

      {open ? (
        <div
          className="hz-workspace-agent-switcher__panel"
          data-testid="workspace-agent-switcher-panel"
          data-status={state.status}
          role="group"
          aria-label={copy.label}
        >
          {state.status === "loading" ? (
            <p className="hz-workspace-agent-switcher__status" role="status">
              {copy.loading}
            </p>
          ) : null}

          {state.status === "empty" ? (
            <p className="hz-workspace-agent-switcher__status" role="status">
              {copy.empty}
            </p>
          ) : null}

          {state.status === "failed" ? (
            <div className="hz-workspace-agent-switcher__failure" role="alert">
              <p className="hz-workspace-agent-switcher__status">{copy.failure}</p>
              {failureDetail(state.failure) === null ? null : (
                <p className="hz-workspace-agent-switcher__status">
                  {failureDetail(state.failure)}
                </p>
              )}
              {canRetry ? (
                <button
                  type="button"
                  className="hz-workspace-agent-switcher__action"
                  onClick={props.onRetry}
                >
                  {copy.retry}
                </button>
              ) : null}
            </div>
          ) : null}

          {state.status === "ready" ? (
            <ul className="hz-workspace-agent-switcher__agents" aria-label={copy.selectLabel}>
              {state.agents.map((agent) => {
                const agentName = agent.name ?? agent.id;
                const agentDescription = agent.description?.trim() ?? "";

                return (
                  <li key={agent.id}>
                    <button
                      type="button"
                      className="hz-workspace-agent-switcher__agent"
                      data-testid={`workspace-agent-switcher-agent-${agent.id}`}
                      data-agent-id={agent.id}
                      aria-pressed={agent.id === currentAgentId}
                      onClick={() => {
                        props.onSelect(agent.id);
                        // The panel is a single-select menu: choosing a row ends
                        // the choice and returns the reader to the trigger, so a
                        // keyboard user is not left on a control the press removed.
                        setOpen(false);
                        card.current?.focus();
                      }}
                    >
                      {agent.icon === undefined ? null : (
                        <span className="hz-workspace-agent-switcher__icon" aria-hidden="true">
                          {agent.icon}
                        </span>
                      )}
                      <span className="hz-workspace-agent-switcher__name">{agentName}</span>
                      {agentDescription === "" ? null : (
                        <span className="hz-workspace-agent-switcher__description">
                          {agentDescription}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
