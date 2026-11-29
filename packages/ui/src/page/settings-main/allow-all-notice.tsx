/**
 * The once-per-agent allow-everything notice, as it appears on the settings body.
 *
 * It is a statement, not a control over permissions: the only button closes the
 * notice, and closing it records that the reader has seen this agent's level. No
 * action here changes the level, and none is offered -- a reader who wants it
 * changed has to do that where the level is decided, which is not this panel.
 *
 * The wording is injected. That matters more here than elsewhere: this sentence is
 * the one that must not claim to know *why* the session is set this way, because
 * this body never reads that.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import { Button } from "../../components/Button.js";

import {
  beginDismiss,
  beginNoticeRead,
  initialAllowAllNotice,
  noticeNeedsRead,
  noticeVisible,
  pointAtAgent,
  settleDismiss,
  settleNoticeRead,
  type AllowAllNoticeModel,
} from "./allow-all-notice-state.js";
import type { SettingsMainActions, SettingsMainCopy } from "./contract.js";
import { ensureSettingsMainStyles } from "./styles.js";

/** Props of {@link AllowAllNotice}. */
export interface AllowAllNoticeProps {
  /** The agent whose record is read and written. */
  readonly agentId: string;
  /**
   * The tier the session reported.
   *
   * Passed in rather than re-read here: the section already holds the confirmed
   * reading, and a second read could disagree with the row beside it.
   */
  readonly permissionMode: string | null;
  /** The host's narrow actions. */
  readonly actions: SettingsMainActions;
  /** The injected wording. */
  readonly copy: SettingsMainCopy;
}

/**
 * The notice, or nothing.
 *
 * Nothing is drawn for three different reasons and each is on purpose: the tier is
 * not the allow-everything one (the notice would be a non-sequitur), the reader
 * already closed it for this agent (the record says so), or the record could not be
 * read (repeating at the reader is worse than silence, and the tier is still stated
 * by the section above it).
 *
 * @param props the agent, tier, actions and wording
 * @returns the notice or `null`
 */
export function AllowAllNotice({
  agentId,
  permissionMode,
  actions,
  copy,
}: AllowAllNoticeProps): ReactElement | null {
  ensureSettingsMainStyles();

  const [model, setModel] = useState<AllowAllNoticeModel>(() => initialAllowAllNotice());
  const headingId = `settings-main-allow-all-${agentId}`;

  // Read through a ref so an inline action object cannot re-trigger the read on
  // every render; whether a read is needed is decided by the state machine.
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const modelRef = useRef(model);
  modelRef.current = model;

  const commit = useCallback((next: AllowAllNoticeModel): void => {
    modelRef.current = next;
    setModel(next);
  }, []);

  useEffect(() => {
    const pointed = pointAtAgent(modelRef.current, agentId);

    if (pointed !== modelRef.current) commit(pointed);

    if (!noticeNeedsRead(pointed, agentId, permissionMode)) return;

    commit(beginNoticeRead(pointed));

    void (async () => {
      const result = await actionsRef.current.readAllowAllNotice({ agentId });
      commit(settleNoticeRead(modelRef.current, agentId, result));
    })();
  }, [agentId, commit, permissionMode]);

  const visible = noticeVisible(model, permissionMode);

  const dismiss = useCallback(() => {
    if (!visible) return;

    commit(beginDismiss(modelRef.current));

    void (async () => {
      const result = await actionsRef.current.dismissAllowAllNotice({ agentId });
      commit(settleDismiss(modelRef.current, agentId, result));
    })();
  }, [agentId, commit, visible]);

  if (!visible) return null;

  return (
    <aside
      className="hz-settings-main__notice"
      data-testid="settings-main-allow-all"
      aria-labelledby={headingId}
    >
      <h4 className="hz-settings-main__notice-title" id={headingId}>
        {copy.allowAllTitle}
      </h4>
      <p className="hz-settings-main__notice-body">{copy.allowAllBody}</p>
      <p className="hz-settings-main__notice-once">{copy.allowAllOnce}</p>

      <div className="hz-settings-main__controls">
        <Button variant="secondary" size="sm" loading={model.dismissing} onClick={dismiss}>
          {model.dismissing ? copy.allowAllDismissing : copy.allowAllDismiss}
        </Button>
      </div>

      {model.dismissFailure === null ? null : (
        <p
          className="hz-settings-main__status"
          data-tone="warning"
          role="status"
          data-testid="settings-main-allow-all-failed"
        >
          {copy.allowAllDismissFailed}
        </p>
      )}
    </aside>
  );
}
