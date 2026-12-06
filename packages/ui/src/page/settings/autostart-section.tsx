/**
 * The per-home autostart section of the settings page: one switch, its home, and
 * the host's own words when it has something to explain.
 *
 * ## Why the switch is drawn only for a supported platform
 *
 * On a platform the host does not implement, there is no login item to read or
 * write. Drawing a disabled switch would suggest the capability is one setting
 * away; the section instead draws the host's reason and no control, which is the
 * product rule for a capability that is absent rather than switched off.
 *
 * ## Why a reading with a reason can still have a switch
 *
 * A supported platform can still answer "the task exists but is not provably
 * yours" or "the stored preference says on while the machine has no task". Those
 * are states the reader can act on by turning the setting off and on again, so
 * the switch stays and the host's sentence is drawn beside it. Only the
 * unsupported answer removes the control, because there nothing could happen.
 *
 * ## Why the last write's answer is drawn, not its request
 *
 * The section never flips the switch optimistically. A press sends the request,
 * the control stays on the last confirmed reading, and the answer -- including a
 * refusal expressed as a reading -- replaces what is drawn. The companion
 * failure notice quotes the rejection's own message; nothing here softens a
 * refusal into "off".
 *
 * ## Why the scope is a prop
 *
 * Autostart belongs to one engine home, so the host supplies its identity for
 * the home (and connection generation) it is showing. A change re-reads, and a
 * late answer for the home the reader left is dropped rather than drawn under
 * the new one.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { Button, ErrorState, Skeleton, Switch } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import { ensureSettingsGapStyles } from "./settings-gap-styles.js";
import {
  autostartCanToggle,
  autostartChecked,
  autostartDrawnState,
  autostartReason,
  beginAutostartRead,
  beginAutostartToggle,
  initialAutostartState,
  readAutostart,
  selectAutostartScope,
  settleAutostartRead,
  settleAutostartToggle,
  writeAutostart,
  type AutostartActions,
  type AutostartDrawnState,
  type AutostartNotice,
  type AutostartState,
} from "./autostart-state.js";

/** Props of {@link AutostartSection}. */
export interface AutostartSectionProps {
  /** The two host verbs this section drives. */
  readonly actions: AutostartActions;
  /**
   * The host's identity for the engine home shown.
   *
   * A new value re-reads the setting. The empty string is the honest answer for
   * a host that tracks no home: the read then reports the missing home itself.
   */
  readonly scopeKey?: string;
}

/** The wording one notice draws. */
function noticeText(notice: AutostartNotice, t: ReturnType<typeof useT>): string {
  return notice.kind === "confirmed"
    ? t("page.settings.autostart.confirmed")
    : t("page.settings.autostart.changeFailed");
}

/**
 * The sentence that states what the machine is in.
 *
 * One arm per word {@link autostartDrawnState} can return, so a state the host
 * can name is never silently drawn as another one. `unstated` exists because a
 * host that published no verdict has not said the task is missing.
 *
 * @param drawn the state the reading is in
 * @param t the catalogue
 * @returns the sentence beside the switch
 */
function stateText(drawn: AutostartDrawnState, t: ReturnType<typeof useT>): string {
  switch (drawn) {
    case "registered":
      return t("page.settings.autostart.enabledNote");
    case "absent":
      return t("page.settings.autostart.disabledNote");
    case "stale":
      return t("page.settings.autostart.staleNote");
    case "unknown":
      return t("page.settings.autostart.unknownNote");
    default:
      return t("page.settings.autostart.unstatedNote");
  }
}

/**
 * Draw the autostart section.
 *
 * @param props the host verbs and the home identity
 * @returns the section
 */
export function AutostartSection({ actions, scopeKey = "" }: AutostartSectionProps): ReactElement {
  ensureSettingsGapStyles();
  const t = useT();
  const headingId = useId();
  const [state, setState] = useState<AutostartState>(() => initialAutostartState(scopeKey));
  // Read the latest verbs through a ref: the host may rebuild its injection
  // object on every render, and that is not a reason to re-read the machine.
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  // A new home is a new question, and the previous answer is about another
  // entry. Adjusting during render (rather than in an effect) means the first
  // paint after a switch already belongs to the new home.
  if (state.scope !== scopeKey) {
    setState(selectAutostartScope(state, scopeKey));
  }

  const [attempt, setAttempt] = useState(0);
  const readKey = JSON.stringify([scopeKey, attempt]);
  const launched = useRef<string | null>(null);

  useEffect(() => {
    if (launched.current === readKey) return;
    launched.current = readKey;
    let live = true;
    setState((current) => beginAutostartRead(current));
    void readAutostart(actionsRef.current).then((outcome) => {
      if (live) setState((current) => settleAutostartRead(current, outcome));
    });

    return () => {
      live = false;
    };
  }, [readKey]);

  const retry = useCallback(() => {
    launched.current = null;
    setAttempt((current) => current + 1);
  }, []);

  const toggle = useCallback(
    (enabled: boolean) => {
      const started = beginAutostartToggle(state, enabled);

      if (started === state) return;

      const scope = state.scope;
      setState(started);
      void writeAutostart(actions, enabled).then((outcome) => {
        setState((current) =>
          current.scope === scope ? settleAutostartToggle(current, outcome) : current,
        );
      });
    },
    [actions, state],
  );

  const view = state.view;
  const reason = autostartReason(state);
  const canToggle = autostartCanToggle(state);
  const drawn = autostartDrawnState(state);
  const notice = state.notice;

  return (
    <section className="hz-gap-panel" aria-labelledby={headingId} data-testid="settings-autostart">
      <header className="hz-gap-panel__header">
        <div>
          <h4 className="hz-gap-panel__heading" id={headingId}>
            {t("page.settings.autostart.title")}
          </h4>
          <p className="hz-gap-panel__description">{t("page.settings.autostart.description")}</p>
        </div>
      </header>

      {state.phase === "loading" ? (
        <div className="hz-gap-panel__state">
          <p className="hz-gap-panel__working">{t("page.settings.autostart.loading")}</p>
          <Skeleton count={2} />
        </div>
      ) : null}

      {state.phase === "failed" ? (
        <div className="hz-gap-panel__state" data-testid="settings-autostart-read-failed">
          <ErrorState
            title={t("page.settings.autostart.readFailed")}
            {...(state.failure === null || state.failure === "" ? {} : { detail: state.failure })}
          />
          <div className="hz-gap-panel__row-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={retry}
              data-testid="settings-autostart-retry"
            >
              {t("page.settings.autostart.retry")}
            </Button>
          </div>
        </div>
      ) : null}

      {state.phase === "ready" && view !== null ? (
        <>
          {view.supported ? (
            <div className="hz-gap-panel__row">
              <div className="hz-gap-panel__row-main">
                <Switch
                  checked={autostartChecked(state)}
                  onChange={toggle}
                  label={t("page.settings.autostart.toggle")}
                  disabled={!canToggle}
                  data-testid="settings-autostart-toggle"
                />
                <p
                  className="hz-gap-panel__row-meta"
                  data-testid="settings-autostart-state"
                  data-state={drawn}
                >
                  {stateText(drawn, t)}
                </p>
                {view.home === "" ? null : (
                  <dl className="hz-gap-panel__scope">
                    <div className="hz-gap-panel__scope-item">
                      <dt className="hz-gap-panel__scope-term">
                        {t("page.settings.autostart.homeLabel")}
                      </dt>
                      <dd className="hz-gap-panel__scope-value">{view.home}</dd>
                    </div>
                  </dl>
                )}
              </div>
            </div>
          ) : (
            <div className="hz-gap-panel__state" data-testid="settings-autostart-unsupported">
              <p className="hz-gap-panel__row-title">
                {t("page.settings.autostart.unsupportedTitle")}
              </p>
            </div>
          )}
        </>
      ) : null}

      {state.phase === "ready" && reason !== null ? (
        <p className="hz-gap-panel__row-description" data-testid="settings-autostart-reason">
          {t("page.settings.autostart.reasonLabel", { detail: reason })}
        </p>
      ) : null}

      {notice === null ? null : (
        <div
          className={
            notice.kind === "failed"
              ? "hz-gap-panel__notice hz-gap-panel__notice--danger"
              : "hz-gap-panel__notice"
          }
          data-testid="settings-autostart-notice"
          data-notice={notice.kind}
          role={notice.kind === "failed" ? "alert" : "status"}
        >
          <span>{noticeText(notice, t)}</span>
          {notice.kind === "failed" && notice.detail !== "" ? (
            <p className="hz-gap-panel__notice-detail" data-testid="settings-autostart-detail">
              {notice.detail}
            </p>
          ) : null}
        </div>
      )}

      {state.busy ? (
        <p className="hz-gap-panel__working" data-testid="settings-autostart-working">
          {t("page.settings.autostart.working")}
        </p>
      ) : null}
    </section>
  );
}
