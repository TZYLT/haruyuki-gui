/**
 * The memory page's store-lifecycle section: what state the store is in, the
 * verbs that change it, the remote it pushes to, and what the last one reported.
 *
 * ## What this section exists to keep apart
 *
 * The memory body already draws a folder. A reader still needs to know whether
 * that folder is *on*: a disabled store keeps its files and its git history, but
 * the features that write through it stop running, each with the gate's own
 * reason. The section therefore draws the state, what a disable kept, and what
 * stopped — instead of letting a disabled store read as an empty folder.
 *
 * ## Why a dangerous verb is confirmed in place
 *
 * Disabling, resetting and every remote write are confirmed where the control
 * is. The confirmation states the target and the effect before anything is sent:
 * a reset names the agent, what it replaces and where the copy goes; a remote
 * write names the URL it stores or clears. While a confirmation is open the
 * verb's own control is gone, so it cannot be armed twice, and the hook keeps one
 * request in flight.
 *
 * ## Why a control may be absent
 *
 * A verb is drawn only when the host injected it and the state allows it. A shell
 * that cannot perform a reset does not draw reset; there is no disabled button
 * standing in for a wiring gap. That is the same structural rule the write
 * controls follow: absence is the fact, not a greyed-out promise.
 *
 * ## Why the reset shows a plan before it is confirmed
 *
 * A reset's effect is a number of commits and the location of a copy, and both
 * belong to the store rather than to the page. The panel therefore asks the hook
 * for the host's plan, draws it, and only then offers the confirming control.
 */

import type { ReactElement } from "react";

import { Alert, Button, Input, Tag } from "../../components/index.js";
import type { MemoryCopyKey, MemoryTranslator } from "./copy.js";
import type {
  MemoryLifecycleArmedVerb,
  MemoryLifecycleFacts,
  MemoryLifecycleNotice,
  MemoryLifecycleOutcome,
  MemoryLifecycleState,
  MemoryRemoteView,
} from "./lifecycle.js";
import { memoryLifecycleFailureKeyOf } from "./lifecycle.js";
import type { MemoryPageInjection } from "./types.js";
import type { MemoryLifecycleController } from "./use-memory-lifecycle.js";

/** Props of {@link MemoryLifecyclePanel}. */
export interface MemoryLifecyclePanelProps {
  /** The page injection: the copy, the verbs and the facts. */
  readonly injection: MemoryPageInjection;
  /** The page's own confirmation/request state. */
  readonly controller: MemoryLifecycleController;
  /** The state derived from the last read and the last settled request. */
  readonly state: MemoryLifecycleState;
  /** The facts the last read and the last settled request reported. */
  readonly facts: MemoryLifecycleFacts | null;
}

/** The heading key each state draws. */
const STATE_TITLES: Readonly<Record<MemoryLifecycleState["kind"], MemoryCopyKey>> = {
  enabled: "page.memory.lifecycleEnabled",
  disabled: "page.memory.lifecycleDisabled",
  blocked: "page.memory.lifecycleBlocked",
  unknown: "page.memory.lifecycleUnknown",
};

/** The sentence key each blocked reason draws. */
const BLOCKED_TEXT: Readonly<Record<"disconnected" | "no-agent" | "cleared", MemoryCopyKey>> = {
  disconnected: "page.memory.lifecycleBlockedDisconnected",
  "no-agent": "page.memory.lifecycleBlockedNoAgent",
  cleared: "page.memory.lifecycleBlockedCleared",
};

/** The label key of each unavailable feature. */
const FEATURE_TITLES: Readonly<Record<"reflection" | "memory_sync", MemoryCopyKey>> = {
  reflection: "page.memory.lifecycleReflection",
  memory_sync: "page.memory.lifecycleMemorySync",
};

/** The confirmation heading of each confirmable verb. */
const CONFIRM_TITLES: Readonly<Record<MemoryLifecycleArmedVerb, MemoryCopyKey>> = {
  disable: "page.memory.lifecycleConfirmDisableTitle",
  reset: "page.memory.lifecycleConfirmResetTitle",
  "remote-set": "page.memory.lifecycleConfirmRemoteSetTitle",
  "remote-unset": "page.memory.lifecycleConfirmRemoteUnsetTitle",
  "remote-push": "page.memory.lifecycleConfirmRemotePushTitle",
};

/** The confirmation body of each confirmable verb. */
const CONFIRM_BODIES: Readonly<Record<MemoryLifecycleArmedVerb, MemoryCopyKey>> = {
  disable: "page.memory.lifecycleConfirmDisableBody",
  reset: "page.memory.lifecycleConfirmResetBody",
  "remote-set": "page.memory.lifecycleConfirmRemoteSetBody",
  "remote-unset": "page.memory.lifecycleConfirmRemoteUnsetBody",
  "remote-push": "page.memory.lifecycleConfirmRemotePushBody",
};

/** Draw one labelled fact row. */
function factRow(label: MemoryCopyKey, value: string, t: MemoryTranslator): ReactElement {
  return (
    <p className="hz-memory__working" data-testid="memory-lifecycle-fact">
      {t(label)} <span>{value}</span>
    </p>
  );
}

/** The count as text, or the "not reported" sentence. */
function countText(value: number | null, t: MemoryTranslator): string {
  return value === null ? t("page.memory.lifecycleNotReported") : String(value);
}

/** The flag as text, or the "not reported" sentence. */
function flagText(value: boolean | null, t: MemoryTranslator): string {
  if (value === null) return t("page.memory.lifecycleNotReported");
  return value ? t("page.memory.lifecycleKept") : t("page.memory.lifecycleNotKept");
}

/**
 * Draw the store's state and what a disable kept.
 *
 * @param state the derived state
 * @param t the translator
 * @returns the state block
 */
function stateBlock(state: MemoryLifecycleState, t: MemoryTranslator): ReactElement {
  return (
    <div data-testid="memory-lifecycle-state" data-state={state.kind}>
      <Tag
        text={t(STATE_TITLES[state.kind])}
        tone={
          state.kind === "enabled" ? "success" : state.kind === "disabled" ? "danger" : "neutral"
        }
        data-testid="memory-lifecycle-state-tag"
      />
      {state.kind === "blocked" ? (
        <p className="hz-memory__working">{t(BLOCKED_TEXT[state.reason])}</p>
      ) : null}
      {state.kind === "enabled" || state.kind === "disabled"
        ? state.memoryDirectory === null
          ? null
          : factRow("page.memory.lifecycleDirectory", state.memoryDirectory, t)
        : null}
      {state.kind === "disabled" ? (
        <>
          {factRow("page.memory.lifecycleFilesKept", countText(state.filesKept, t), t)}
          {factRow("page.memory.lifecycleHistoryKept", flagText(state.gitHistoryKept, t), t)}
          {factRow("page.memory.lifecycleCommitsKept", countText(state.commitsKept, t), t)}
          {state.unavailable.length === 0 ? null : (
            <div data-testid="memory-lifecycle-unavailable">
              <p>{t("page.memory.lifecycleUnavailableTitle")}</p>
              <ul className="hz-memory__file-rows">
                {state.unavailable.map((feature) => (
                  <li key={feature.feature} data-testid="memory-lifecycle-unavailable-row">
                    <span>{t(FEATURE_TITLES[feature.feature])}</span>{" "}
                    <span className="hz-memory__engine-text">{feature.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

/**
 * Draw the confirmation of one dangerous verb, with its concrete target.
 *
 * @param props the panel props plus the verb
 * @returns the confirmation block
 */
function confirmBlock(
  props: MemoryLifecyclePanelProps,
  verb: MemoryLifecycleArmedVerb,
): ReactElement {
  const { controller, injection, state } = props;
  const t = injection.t;
  const reset = verb === "reset" ? controller.plan : null;

  return (
    <div className="hz-memory__write" data-testid={`memory-lifecycle-confirm-${verb}`}>
      <p className="hz-memory__working">{t(CONFIRM_TITLES[verb])}</p>
      <p className="hz-memory__engine-text">{t(CONFIRM_BODIES[verb])}</p>
      {reset === null ? null : (
        <div data-testid="memory-lifecycle-plan">
          {factRow("page.memory.lifecyclePlanAgent", reset.agentId, t)}
          {factRow("page.memory.lifecyclePlanFiles", countText(reset.files, t), t)}
          {factRow(
            "page.memory.lifecyclePlanRepo",
            reset.repoPresent
              ? t("page.memory.lifecyclePlanRepoPresent")
              : t("page.memory.lifecyclePlanRepoAbsent"),
            t,
          )}
          {factRow("page.memory.lifecyclePlanBackupRoot", reset.backupRoot, t)}
        </div>
      )}
      {verb === "remote-set" ? (
        <p className="hz-memory__working" data-testid="memory-lifecycle-confirm-target">
          {t("page.memory.lifecycleRemoteTarget")} <span>{controller.remoteUrl.trim()}</span>
        </p>
      ) : null}
      {verb === "remote-unset" || verb === "remote-push" ? (
        <p className="hz-memory__working" data-testid="memory-lifecycle-confirm-target">
          {t("page.memory.lifecycleRemoteTarget")}{" "}
          <span>{props.facts?.remote?.url ?? t("page.memory.lifecycleNotReported")}</span>
        </p>
      ) : null}
      <div className="hz-memory__controls">
        <Button
          variant="secondary"
          size="sm"
          onClick={controller.keep}
          data-testid="memory-lifecycle-confirm-keep"
        >
          {t("page.memory.lifecycleConfirmKeep")}
        </Button>
        <Button
          variant="danger"
          size="sm"
          onClick={controller.confirm}
          data-testid="memory-lifecycle-confirm-action"
        >
          {t("page.memory.lifecycleConfirmAction")}
        </Button>
      </div>
    </div>
  );
}

/** Draw what the last settled request reported. */
function outcomeBlock(outcome: MemoryLifecycleOutcome, t: MemoryTranslator): ReactElement {
  return (
    <div data-testid="memory-lifecycle-outcome">
      <p className="hz-memory__working">{t(outcomeTitleKey(outcome))}</p>
      {outcome.kind === "disabled" ? (
        <>
          {factRow("page.memory.lifecycleFilesKept", String(outcome.filesKept), t)}
          {factRow(
            "page.memory.lifecycleHistoryKept",
            outcome.gitHistoryKept
              ? t("page.memory.lifecycleKept")
              : t("page.memory.lifecycleNotKept"),
            t,
          )}
        </>
      ) : null}
      {outcome.kind === "synced" ? (
        <>
          {factRow("page.memory.lifecyclePlanCommits", String(outcome.commits), t)}
          {factRow("page.memory.lifecyclePlanDirty", String(outcome.dirtyFiles), t)}
          {outcome.problems.length === 0 ? null : (
            <ul className="hz-memory__file-rows" data-testid="memory-lifecycle-problems">
              {outcome.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          )}
        </>
      ) : null}
      {outcome.kind === "reset" ? (
        <>
          {outcome.backupPath === null ? null : (
            <p className="hz-memory__engine-text" data-testid="memory-lifecycle-backup-path">
              {t("page.memory.lifecycleBackupPath")} <span>{outcome.backupPath}</span>
            </p>
          )}
          {outcome.engineBackupPath === null ? null : (
            <p className="hz-memory__working" data-testid="memory-lifecycle-engine-backup-path">
              {t("page.memory.lifecycleEngineBackupPath")} <span>{outcome.engineBackupPath}</span>
            </p>
          )}
          {factRow("page.memory.lifecycleFilesCopied", String(outcome.filesCopied), t)}
          {factRow("page.memory.lifecycleFilesRemoved", String(outcome.filesRemoved), t)}
        </>
      ) : null}
      {outcome.kind === "remote" ? (
        <>
          {factRow(
            "page.memory.lifecycleRemoteTarget",
            outcome.url ?? t("page.memory.lifecycleRemoteNone"),
            t,
          )}
          {outcome.pushLog === "" ? null : (
            <p className="hz-memory__engine-text" data-testid="memory-lifecycle-push-log">
              {outcome.pushLog}
            </p>
          )}
        </>
      ) : null}
      {outcome.kind === "remote-set" ? (
        <p className="hz-memory__working" data-testid="memory-lifecycle-remote-url">
          {outcome.url ?? t("page.memory.lifecycleRemoteNone")}
        </p>
      ) : null}
      {outcome.kind === "remote-unset" ? (
        <p className="hz-memory__working" data-testid="memory-lifecycle-remote-unset">
          {outcome.cleared
            ? (outcome.previousUrl ?? t("page.memory.lifecycleRemoteNone"))
            : t("page.memory.lifecycleRemoteNone")}
        </p>
      ) : null}
      {outcome.kind === "remote-push" ? (
        <div data-testid="memory-lifecycle-push-result">
          <p className="hz-memory__working">
            {outcome.ok
              ? t("page.memory.lifecyclePushAccepted")
              : t("page.memory.lifecyclePushRejected")}
          </p>
          {factRow(
            "page.memory.lifecycleRemoteBranch",
            outcome.branch ?? t("page.memory.lifecycleNotReported"),
            t,
          )}
          <p className="hz-memory__engine-text">{outcome.output}</p>
        </div>
      ) : null}
    </div>
  );
}

/** The heading key one settled outcome draws. */
function outcomeTitleKey(outcome: MemoryLifecycleOutcome): MemoryCopyKey {
  switch (outcome.kind) {
    case "enabled":
      return "page.memory.lifecycleEnabledNotice";
    case "disabled":
      return "page.memory.lifecycleDisabledNotice";
    case "synced":
      return "page.memory.lifecycleSyncedNotice";
    case "reset":
      return "page.memory.lifecycleResetNotice";
    case "remote":
      return "page.memory.lifecycleRemoteNotice";
    case "remote-set":
      return "page.memory.lifecycleRemoteSetNotice";
    case "remote-unset":
      return "page.memory.lifecycleRemoteUnsetNotice";
    case "remote-push":
      return "page.memory.lifecycleRemotePushNotice";
  }
}

/** Draw the notice a settled request left behind. */
function noticeBlock(notice: MemoryLifecycleNotice, t: MemoryTranslator): ReactElement {
  if (notice.kind === "settled") {
    return (
      <Alert tone="success" data-testid="memory-lifecycle-notice">
        {outcomeBlock(notice.outcome, t)}
      </Alert>
    );
  }

  return (
    <Alert tone="warning" data-testid="memory-lifecycle-notice">
      <p>{t(memoryLifecycleFailureKeyOf(notice.failure.code))}</p>
      {notice.failure.message === "" ? null : (
        <p className="hz-memory__engine-text">{notice.failure.message}</p>
      )}
    </Alert>
  );
}

/**
 * Draw the lifecycle section.
 *
 * @param props the injection, the page controller and the derived state
 * @returns the section, or nothing when the host injected no lifecycle verbs
 */
export function MemoryLifecyclePanel(props: MemoryLifecyclePanelProps): ReactElement | null {
  const { controller, facts, injection, state } = props;
  const lifecycle = injection.lifecycle;
  const t = injection.t;

  // No verbs means this shell cannot perform any of it: drawing the section
  // would promise operations that are not there.
  if (lifecycle === undefined) return null;

  const busy = controller.busy !== null || controller.planning;
  const armed = controller.armed;
  const remote = facts?.remote ?? null;

  return (
    <section
      className="hz-memory__history"
      aria-label={t("page.memory.lifecycleTitle")}
      data-testid="memory-lifecycle"
    >
      <h3>{t("page.memory.lifecycleTitle")}</h3>

      {stateBlock(state, t)}

      {state.kind === "blocked" ? null : (
        <div className="hz-memory__controls" data-testid="memory-lifecycle-controls">
          {state.kind === "disabled" && lifecycle.enable !== undefined ? (
            <Button
              variant="primary"
              size="sm"
              loading={controller.busy === "enable"}
              disabled={busy}
              onClick={controller.enable}
              data-testid="memory-lifecycle-enable"
            >
              {t("page.memory.lifecycleEnableAction")}
            </Button>
          ) : null}
          {state.kind === "enabled" && lifecycle.disable !== undefined ? (
            <Button
              variant="secondary"
              size="sm"
              loading={controller.busy === "disable"}
              disabled={busy || armed !== null}
              onClick={() => controller.arm("disable")}
              data-testid="memory-lifecycle-disable"
            >
              {t("page.memory.lifecycleDisableAction")}
            </Button>
          ) : null}
          {lifecycle.sync === undefined ? null : (
            <Button
              variant="secondary"
              size="sm"
              loading={controller.busy === "sync"}
              disabled={busy}
              onClick={controller.sync}
              data-testid="memory-lifecycle-sync"
            >
              {t("page.memory.lifecycleSyncAction")}
            </Button>
          )}
          {state.kind === "enabled" &&
          lifecycle.reset !== undefined &&
          lifecycle.planReset !== undefined ? (
            <Button
              variant="danger"
              size="sm"
              loading={controller.planning || controller.busy === "reset"}
              disabled={busy || armed !== null}
              onClick={() => controller.arm("reset")}
              data-testid="memory-lifecycle-reset"
            >
              {t("page.memory.lifecycleResetAction")}
            </Button>
          ) : null}
        </div>
      )}

      {controller.planning ? (
        <p className="hz-memory__working" data-testid="memory-lifecycle-planning">
          {t("page.memory.lifecyclePlanning")}
        </p>
      ) : null}

      {armed === null ? null : confirmBlock(props, armed)}

      {lifecycle.remoteStatus === undefined && lifecycle.remoteSet === undefined
        ? null
        : remoteBlock(props, remote)}

      {controller.notice === null ? null : noticeBlock(controller.notice, t)}

      {state.kind === "enabled" && state.memoryDirectory === null ? (
        <p className="hz-memory__working" data-testid="memory-lifecycle-directory-unknown">
          {t("page.memory.lifecycleDirectoryUnknownBody")}
        </p>
      ) : null}
    </section>
  );
}

/** Draw the remote's state and its three confirmed writes. */
function remoteBlock(
  props: MemoryLifecyclePanelProps,
  remote: MemoryRemoteView | null,
): ReactElement {
  const { controller, injection, state } = props;
  const lifecycle = injection.lifecycle;
  const t = injection.t;
  const busy = controller.busy !== null || controller.planning;
  const armed = controller.armed;

  return (
    <div data-testid="memory-lifecycle-remote">
      <h4>{t("page.memory.lifecycleRemoteTitle")}</h4>
      {remote === null ? (
        <p className="hz-memory__working">{t("page.memory.lifecycleRemoteUnknown")}</p>
      ) : (
        <>
          <p className="hz-memory__working" data-testid="memory-lifecycle-remote-state">
            {remote.configured
              ? t("page.memory.lifecycleRemoteConfigured")
              : t("page.memory.lifecycleRemoteNotConfigured")}
            {remote.url === null ? null : <span> {remote.url}</span>}
          </p>
          {remote.repoPresent ? null : (
            <p className="hz-memory__working">{t("page.memory.lifecycleRemoteRepoAbsent")}</p>
          )}
          {remote.pushLog === "" ? null : (
            <p className="hz-memory__engine-text" data-testid="memory-lifecycle-remote-log">
              {remote.pushLog}
            </p>
          )}
        </>
      )}

      {lifecycle?.remoteStatus === undefined ? null : (
        <Button
          variant="secondary"
          size="sm"
          loading={controller.busy === "remote-status"}
          disabled={busy}
          onClick={controller.readRemote}
          data-testid="memory-lifecycle-remote-read"
        >
          {t("page.memory.lifecycleRemoteRead")}
        </Button>
      )}

      {state.kind === "blocked" ? null : (
        <>
          {lifecycle?.remoteSet === undefined ? null : (
            <div className="hz-memory__write" data-testid="memory-lifecycle-remote-set">
              <Input
                value={controller.remoteUrl}
                onChange={controller.setRemoteUrl}
                placeholder={t("page.memory.lifecycleRemoteUrlPlaceholder")}
                aria-label={t("page.memory.lifecycleRemoteUrlLabel")}
                data-testid="memory-lifecycle-remote-url-field"
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={busy || controller.remoteUrl.trim() === "" || armed !== null}
                onClick={() => controller.arm("remote-set")}
                data-testid="memory-lifecycle-remote-set-action"
              >
                {t("page.memory.lifecycleRemoteSetAction")}
              </Button>
            </div>
          )}
          {lifecycle?.remoteUnset === undefined || remote?.configured !== true ? null : (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy || armed !== null}
              onClick={() => controller.arm("remote-unset")}
              data-testid="memory-lifecycle-remote-unset"
            >
              {t("page.memory.lifecycleRemoteUnsetAction")}
            </Button>
          )}
          {lifecycle?.remotePush === undefined || remote?.configured !== true ? null : (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy || armed !== null}
              onClick={() => controller.arm("remote-push")}
              data-testid="memory-lifecycle-remote-push"
            >
              {t("page.memory.lifecycleRemotePushAction")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
