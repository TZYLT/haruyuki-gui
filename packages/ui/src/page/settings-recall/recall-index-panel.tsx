/**
 * The recall index body: status, enablement and the build, side by side.
 *
 * ## What it draws, and what it refuses to conclude
 *
 * The panel draws one authoritative status read and the sentence that belongs
 * beside it. Enablement and the build are two sections, never one combined
 * badge: a disabled switch with vectors still on disk and a running build beside
 * an enabled switch are both real, and merging them is how a page tells a reader
 * that turning the switch off stopped a build (it does not).
 *
 * A completed build renders the engine's phase and the observable chunk counts,
 * then says in words that the engine does not expose per-conversation failures
 * here. That sentence is not decoration: a build that failed every unit still
 * reports `completed` on the wire, so "completed" is a statement about the
 * engine's own report, not a claim that every conversation was indexed.
 *
 * ## Why cancellation is an inline confirmation
 *
 * Cancelling is destructive enough to need a second click and not destructive
 * enough to deserve a dialog that covers the status the reader is deciding from.
 * The confirmation opens in place, states that committed chunks are kept, and
 * offers the way back. Escape closes it. Confirming sends the cancel; the panel
 * still does not claim the build stopped -- the hook re-reads, and the notice
 * beside the new status reports what that read said.
 *
 * ## Why every control is a real button
 *
 * Tab reaches every control, Enter and Space run it, and focus-visible is the
 * shared focus ring. The panel has no clickable glyphs and no controls that are
 * disabled without a sentence explaining why: a busy request disables the
 * actions and a "working" line names it.
 */

import { useId, type KeyboardEvent, type ReactElement } from "react";

import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  Skeleton,
  Switch,
  Tag,
} from "../../components/index.js";
import { resolveRecallCopy, type RecallCopy, type RecallCopyOverrides } from "./copy.js";
import type { RecallBusy, RecallNotice } from "./index-state.js";
import type { RecallIndexController } from "./use-recall-index.js";
import type {
  RecallBuildPhase,
  RecallBuildView,
  RecallCalibrationView,
  RecallDeviceView,
  RecallScope,
  RecallSpaceView,
} from "./types.js";
import { ensureSettingsRecallStyles } from "./styles.js";

/** Props of {@link RecallIndexPanel}. */
export interface RecallIndexPanelProps {
  /** The agent and conversation this status belongs to. */
  readonly scope: RecallScope;
  /** The hook's controller. The panel draws; the hook talks to the host. */
  readonly controller: RecallIndexController;
  /** Copy-package overrides. Unsupplied keys keep the module's English defaults. */
  readonly copy?: RecallCopyOverrides;
}

/**
 * The tone one build phase is drawn in.
 *
 * @param phase the engine's phase
 * @returns the tag tone
 */
function phaseTone(phase: RecallBuildPhase): "neutral" | "accent" | "success" | "danger" {
  switch (phase) {
    case "running":
      return "accent";
    case "completed":
      return "success";
    case "cancelled":
      return "neutral";
    case "failed":
      return "danger";
  }
}

/**
 * The label one build phase is drawn with.
 *
 * @param phase the engine's phase
 * @param copy the resolved copy map
 * @returns the label
 */
function phaseLabel(phase: RecallBuildPhase, copy: RecallCopy): string {
  switch (phase) {
    case "running":
      return copy["page.recall.buildRunning"];
    case "completed":
      return copy["page.recall.buildCompleted"];
    case "cancelled":
      return copy["page.recall.buildCancelled"];
    case "failed":
      return copy["page.recall.buildFailed"];
  }
}

/**
 * The sentence one notice is drawn with.
 *
 * @param notice the notice
 * @param copy the resolved copy map
 * @returns the sentence
 */
function noticeText(notice: RecallNotice, copy: RecallCopy): string {
  switch (notice.kind) {
    case "enabled":
      return copy["page.recall.notice.enabled"];
    case "disabled":
      return copy["page.recall.notice.disabled"];
    case "enable-started-build":
      return copy["page.recall.notice.enableStartedBuild"];
    case "build-started":
      return copy["page.recall.notice.buildStarted"];
    case "build-not-started":
      return `${copy["page.recall.notice.buildNotStarted"]} ${
        notice.reason ?? copy["page.recall.notice.actionFailedFallback"]
      }`;
    case "cancel-outcome":
      switch (notice.phase) {
        case "cancelled":
          return copy["page.recall.notice.cancelCancelled"];
        case "running":
          return copy["page.recall.notice.cancelRunning"];
        case "completed":
          return copy["page.recall.notice.cancelCompleted"];
        case "failed":
          return copy["page.recall.notice.cancelFailed"];
        case null:
          return copy["page.recall.notice.cancelNone"];
      }
    case "cancel-read-failed":
      return copy["page.recall.notice.cancelReadFailed"];
    case "action-failed":
      return `${copy["page.recall.notice.actionFailed"]} ${
        notice.message ?? copy["page.recall.notice.actionFailedFallback"]
      }`;
  }
}

/**
 * The tone one notice is drawn in.
 *
 * A refused command is a fault; an unconfirmed cancel and a still-running build
 * are warnings, because the state is readable and the reader has a next action.
 *
 * @param notice the notice
 * @returns the alert tone
 */
function noticeTone(notice: RecallNotice): "info" | "success" | "warning" | "danger" {
  switch (notice.kind) {
    case "cancel-read-failed":
      return "warning";
    case "cancel-outcome":
      return notice.phase === "running" ? "warning" : "info";
    case "action-failed":
      return "danger";
    case "build-not-started":
      return "warning";
    default:
      return "success";
  }
}

/**
 * Draw one optional scalar, with a stated default for "not reported".
 *
 * @param value the engine's value, or `null`
 * @param copy the resolved copy map
 * @returns the text to draw
 */
function scalar(value: number | string | null, copy: RecallCopy): string {
  return value === null ? copy["page.recall.unknownValue"] : String(value);
}

/**
 * Draw one optional coverage fraction as a percentage.
 *
 * @param coverage the fraction in `0..1`, or `null`
 * @param copy the resolved copy map
 * @returns the text to draw
 */
function coverageText(coverage: number | null, copy: RecallCopy): string {
  return coverage === null ? copy["page.recall.unknownValue"] : `${Math.round(coverage * 100)}%`;
}

/**
 * Draw the engine's own fractional progress as a percentage.
 *
 * The fraction is the engine's field, not a derivation from the two counts, so
 * the page never recomputes it.
 *
 * @param progress the fraction in `0..1`, or `null`
 * @param copy the resolved copy map
 * @returns the text to draw
 */
function progressText(progress: number | null, copy: RecallCopy): string {
  return progress === null ? copy["page.recall.unknownValue"] : `${Math.round(progress * 100)}%`;
}

/**
 * Draw a wall-clock estimate.
 *
 * @param etaMs milliseconds, or `null` before the runner has a rate
 * @param copy the resolved copy map
 * @returns the text to draw
 */
function etaText(etaMs: number | null, copy: RecallCopy): string {
  if (etaMs === null) {
    return copy["page.recall.unknownValue"];
  }
  if (etaMs < 1000) {
    return `${Math.round(etaMs)} ms`;
  }
  if (etaMs < 60_000) {
    return `${Math.round(etaMs / 1000)} s`;
  }
  return `${Math.round(etaMs / 60_000)} min`;
}

/**
 * Draw one measured latency as milliseconds.
 *
 * @param value milliseconds, or `null`
 * @param copy the resolved copy map
 * @returns the text to draw
 */
function latencyText(value: number | null, copy: RecallCopy): string {
  return value === null ? copy["page.recall.unknownValue"] : `${Math.round(value)} ms`;
}

/**
 * Draw one throughput figure per second.
 *
 * @param value operations per second, or `null`
 * @param copy the resolved copy map
 * @returns the text to draw
 */
function throughputText(value: number | null, copy: RecallCopy): string {
  return value === null ? copy["page.recall.unknownValue"] : `${Math.round(value)}/s`;
}

/** One definition-list row. */
function field(term: string, value: string): ReactElement {
  return (
    <div className="hz-recall-panel__field">
      <dt className="hz-recall-panel__field-term">{term}</dt>
      <dd className="hz-recall-panel__field-value">{value}</dd>
    </div>
  );
}

/**
 * Draw the calibration block the engine reported.
 *
 * A reported `null` is not a zero: the section says the engine reported no
 * calibration pass instead of drawing empty measurements, and every absent
 * member inside a reported pass draws the module's "Not reported".
 *
 * @param calibration the decoded block, or `null`
 * @param copy the resolved copy map
 * @returns the section
 */
function calibrationSection(
  titleId: string,
  calibration: RecallCalibrationView | null,
  copy: RecallCopy,
): ReactElement {
  return (
    <section className="hz-recall-panel__section" aria-labelledby={titleId}>
      <h4 id={titleId} className="hz-recall-panel__section-title">
        {copy["page.recall.calibrationTitle"]}
      </h4>
      {calibration === null ? (
        <p className="hz-recall-panel__reported" data-testid="recall-calibration-none">
          {copy["page.recall.calibrationNone"]}
        </p>
      ) : (
        <dl className="hz-recall-panel__grid" data-testid="recall-calibration">
          {field(copy["page.recall.calibrationFingerprint"], scalar(calibration.fingerprint, copy))}
          {field(copy["page.recall.calibrationMeasuredAt"], scalar(calibration.measuredAt, copy))}
          {field(
            copy["page.recall.calibrationLatencyP50"],
            latencyText(calibration.queryLatencyP50Ms, copy),
          )}
          {field(
            copy["page.recall.calibrationLatencyP90"],
            latencyText(calibration.queryLatencyP90Ms, copy),
          )}
          {field(
            copy["page.recall.calibrationThroughput"],
            throughputText(calibration.batchThroughputPerS, copy),
          )}
          {field(copy["page.recall.deviceGpu"], scalar(calibration.gpuRole, copy))}
          {field(copy["page.recall.deviceThreads"], scalar(calibration.threads, copy))}
          {field(copy["page.recall.deviceQuantization"], scalar(calibration.quantization, copy))}
          {field(copy["page.recall.calibrationGpuReason"], scalar(calibration.gpuReason, copy))}
        </dl>
      )}
    </section>
  );
}

/**
 * Draw the configured device block.
 *
 * The contract has no top-level device object; these are the resolved
 * `settings.gpu`, `settings.threads` and `settings.quantization` the status
 * carries. An omitted member is drawn as "Not reported", never as a zero.
 *
 * @param device the decoded device facts, or `null`
 * @param copy the resolved copy map
 * @returns the section
 */
function deviceSection(
  titleId: string,
  device: RecallDeviceView | null,
  copy: RecallCopy,
): ReactElement {
  return (
    <section className="hz-recall-panel__section" aria-labelledby={titleId}>
      <h4 id={titleId} className="hz-recall-panel__section-title">
        {copy["page.recall.deviceTitle"]}
      </h4>
      <dl className="hz-recall-panel__grid" data-testid="recall-device">
        {field(copy["page.recall.deviceGpu"], scalar(device?.gpu ?? null, copy))}
        {field(copy["page.recall.deviceThreads"], scalar(device?.threads ?? null, copy))}
        {field(copy["page.recall.deviceQuantization"], scalar(device?.quantization ?? null, copy))}
      </dl>
    </section>
  );
}

/**
 * Draw the egress statement.
 *
 * This is the engine's configured fact -- an endpoint backend on a non-loopback
 * URL -- so it is drawn as one plain sentence rather than a warning: in the
 * local-endpoint configuration it is simply false.
 *
 * @param egress whether query text can leave the machine
 * @param copy the resolved copy map
 * @returns the section
 */
function egressSection(titleId: string, egress: boolean, copy: RecallCopy): ReactElement {
  return (
    <section className="hz-recall-panel__section" aria-labelledby={titleId}>
      <h4 id={titleId} className="hz-recall-panel__section-title">
        {copy["page.recall.egressTitle"]}
      </h4>
      <p
        className="hz-recall-panel__reported"
        data-testid="recall-egress"
        data-egress={egress ? "leaves" : "stays"}
      >
        {egress ? copy["page.recall.egressLeaves"] : copy["page.recall.egressStays"]}
      </p>
    </section>
  );
}

/**
 * Draw the index-space fields.
 *
 * @param space the reported space
 * @param copy the resolved copy map
 * @returns the definition list
 */
function spaceFields(space: RecallSpaceView, copy: RecallCopy): ReactElement {
  return (
    <dl className="hz-recall-panel__grid" data-testid="recall-space">
      <div className="hz-recall-panel__field">
        <dt className="hz-recall-panel__field-term">{copy["page.recall.spaceModel"]}</dt>
        <dd className="hz-recall-panel__field-value">{space.model}</dd>
      </div>
      <div className="hz-recall-panel__field">
        <dt className="hz-recall-panel__field-term">{copy["page.recall.spaceDimensions"]}</dt>
        <dd className="hz-recall-panel__field-value">{scalar(space.dimensions, copy)}</dd>
      </div>
      <div className="hz-recall-panel__field">
        <dt className="hz-recall-panel__field-term">{copy["page.recall.spaceChunks"]}</dt>
        <dd className="hz-recall-panel__field-value">{scalar(space.chunks, copy)}</dd>
      </div>
      <div className="hz-recall-panel__field">
        <dt className="hz-recall-panel__field-term">{copy["page.recall.spaceConversations"]}</dt>
        <dd className="hz-recall-panel__field-value">{scalar(space.conversations, copy)}</dd>
      </div>
      <div className="hz-recall-panel__field">
        <dt className="hz-recall-panel__field-term">{copy["page.recall.spaceMemoryFiles"]}</dt>
        <dd className="hz-recall-panel__field-value">{scalar(space.memoryFiles, copy)}</dd>
      </div>
      <div className="hz-recall-panel__field">
        <dt className="hz-recall-panel__field-term">{copy["page.recall.spaceCoverage"]}</dt>
        <dd className="hz-recall-panel__field-value">{coverageText(space.coverage, copy)}</dd>
      </div>
      <div className="hz-recall-panel__field">
        <dt className="hz-recall-panel__field-term">{copy["page.recall.spaceBuiltAt"]}</dt>
        <dd className="hz-recall-panel__field-value">{scalar(space.builtAt, copy)}</dd>
      </div>
    </dl>
  );
}

/**
 * Draw the build section.
 *
 * @param build the reported build, or `null`
 * @param busy the request in flight
 * @param cancelArmed whether the confirmation is open
 * @param controller the hook's controller
 * @param copy the resolved copy map
 * @returns the section
 */
function buildSection(
  titleId: string,
  build: RecallBuildView | null,
  busy: RecallBusy | null,
  cancelArmed: boolean,
  controller: RecallIndexController,
  copy: RecallCopy,
): ReactElement {
  const running = build?.phase === "running";

  /**
   * Close the confirmation with Escape, the same way the visible control does.
   *
   * @param event the key event
   */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Escape" || busy !== null) {
      return;
    }

    event.stopPropagation();
    controller.keepBuilding();
  }

  return (
    <section className="hz-recall-panel__section" aria-labelledby={titleId}>
      <h4 id={titleId} className="hz-recall-panel__section-title">
        {copy["page.recall.buildTitle"]}
      </h4>

      {build === null ? (
        <p className="hz-recall-panel__reported" data-testid="recall-build-none">
          {copy["page.recall.buildNone"]}
        </p>
      ) : (
        <div className="hz-recall-panel__build" data-testid="recall-build" data-phase={build.phase}>
          <p className="hz-recall-panel__phase">
            <Tag text={phaseLabel(build.phase, copy)} tone={phaseTone(build.phase)} />
            <span>{copy["page.recall.buildProgress"]}</span>
            <span>
              {build.processedChunks} / {build.totalChunks}
            </span>
            <span data-testid="recall-build-percent">{progressText(build.progress, copy)}</span>
          </p>
          {running ? (
            <p className="hz-recall-panel__reported" data-testid="recall-build-eta">
              {copy["page.recall.buildEta"]}: {etaText(build.etaMs, copy)}
            </p>
          ) : null}
          {running ? (
            <p className="hz-recall-panel__reported" data-testid="recall-build-refresh-hint">
              {copy["page.recall.buildRefreshHint"]}
            </p>
          ) : null}
          {build.failure === null ? null : (
            <p className="hz-recall-panel__failure" data-testid="recall-build-failure">
              {copy["page.recall.buildEngineFailure"]}: {build.failure}
            </p>
          )}
          {build.phase === "completed" ? (
            <p className="hz-recall-panel__reported" data-testid="recall-build-reported">
              {copy["page.recall.buildReportedOnly"]}
            </p>
          ) : null}
        </div>
      )}

      <div className="hz-recall-panel__actions">
        {running ? (
          <Button
            variant="danger"
            size="sm"
            iconLeft="close"
            disabled={busy !== null}
            onClick={controller.requestCancel}
            data-testid="recall-cancel"
          >
            {copy["page.recall.cancel"]}
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            iconLeft="refresh"
            loading={busy === "build"}
            disabled={busy !== null}
            onClick={controller.build}
            data-testid="recall-build-button"
          >
            {build === null ? copy["page.recall.build"] : copy["page.recall.rebuild"]}
          </Button>
        )}
      </div>

      {cancelArmed ? (
        <div
          className="hz-recall-panel__cancel-confirm"
          data-testid="recall-cancel-confirm"
          onKeyDown={onKeyDown}
        >
          <p className="hz-recall-panel__cancel-title">{copy["page.recall.cancelConfirmTitle"]}</p>
          <p className="hz-recall-panel__cancel-body">{copy["page.recall.cancelConfirmBody"]}</p>
          <div className="hz-recall-panel__cancel-actions">
            <Button
              variant="danger"
              size="sm"
              autoFocus
              loading={busy === "cancel"}
              disabled={busy !== null}
              onClick={controller.confirmCancel}
              data-testid="recall-confirm-cancel"
            >
              {copy["page.recall.cancelConfirm"]}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy !== null}
              onClick={controller.keepBuilding}
              data-testid="recall-keep-building"
            >
              {copy["page.recall.cancelKeep"]}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/**
 * Draw the recall index body.
 *
 * @param props the scope, the controller and the copy overrides
 * @returns the section
 */
export function RecallIndexPanel({
  scope,
  controller,
  copy: overrides,
}: RecallIndexPanelProps): ReactElement {
  ensureSettingsRecallStyles();

  const copy = resolveRecallCopy(overrides);
  const titleId = useId();
  const spaceId = useId();
  const buildId = useId();
  const calibrationId = useId();
  const deviceId = useId();
  const egressId = useId();
  const read = controller.read;

  return (
    <section
      className="hz-recall-panel"
      data-testid="recall-index-panel"
      aria-labelledby={titleId}
      aria-busy={controller.busy !== null}
    >
      <header className="hz-recall-panel__header">
        <div>
          <h3 id={titleId} className="hz-recall-panel__heading">
            {copy["page.recall.title"]}
          </h3>
          <p className="hz-recall-panel__description">{copy["page.recall.description"]}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          iconLeft="refresh"
          loading={controller.busy === "read"}
          disabled={controller.busy !== null}
          onClick={controller.refresh}
          data-testid="recall-refresh"
        >
          {copy["page.recall.refresh"]}
        </Button>
      </header>

      <dl className="hz-recall-panel__scope" data-testid="recall-scope">
        <div className="hz-recall-panel__scope-item">
          <dt className="hz-recall-panel__scope-term">{copy["page.recall.agentLabel"]}</dt>
          <dd className="hz-recall-panel__scope-value">{scope.agentId}</dd>
        </div>
        <div className="hz-recall-panel__scope-item">
          <dt className="hz-recall-panel__scope-term">{copy["page.recall.conversationLabel"]}</dt>
          <dd className="hz-recall-panel__scope-value">{scope.conversationId}</dd>
        </div>
      </dl>

      {controller.notice === null ? null : (
        <Alert
          tone={noticeTone(controller.notice)}
          onDismiss={controller.dismissNotice}
          data-testid="recall-notice"
        >
          {noticeText(controller.notice, copy)}
        </Alert>
      )}

      {read.kind === "loading" ? (
        <div className="hz-recall-panel__state" data-testid="recall-loading">
          <Skeleton count={3} />
          <p className="hz-recall-panel__working" role="status">
            {copy["page.recall.loading"]}
          </p>
        </div>
      ) : read.kind === "error" ? (
        <ErrorState
          title={copy["page.recall.loadFailed"]}
          detail={
            read.error.message === ""
              ? copy["page.recall.notice.actionFailedFallback"]
              : read.error.message
          }
          onRetry={controller.refresh}
          data-testid="recall-error"
        />
      ) : (
        <div className="hz-recall-panel__state" data-testid="recall-status">
          <div className="hz-recall-panel__summary">
            <Tag
              text={
                read.status.enabled ? copy["page.recall.enabled"] : copy["page.recall.disabled"]
              }
              tone={read.status.enabled ? "success" : "neutral"}
            />
            <Switch
              label={copy["page.recall.toggle"]}
              checked={read.status.enabled}
              onChange={controller.setEnabled}
              disabled={controller.busy !== null}
              data-testid="recall-toggle"
            />
          </div>

          <p className="hz-recall-panel__status" data-testid="recall-backend-summary">
            <span>
              {read.status.ready ? copy["page.recall.ready"] : copy["page.recall.notReady"]}
            </span>
            <span>{copy["page.recall.backendLabel"]}</span>
            <span>{read.status.backend}</span>
            <span>{read.status.model}</span>
          </p>

          {read.status.failure === null ? null : (
            <p className="hz-recall-panel__failure" data-testid="recall-status-failure">
              {read.status.failure}
            </p>
          )}

          {controller.busy === null ? null : (
            <p className="hz-recall-panel__working" role="status">
              {copy["page.recall.working"]}
            </p>
          )}

          <section className="hz-recall-panel__section" aria-labelledby={spaceId}>
            <h4 id={spaceId} className="hz-recall-panel__section-title">
              {copy["page.recall.spaceTitle"]}
            </h4>
            {read.status.space === null ? (
              <EmptyState
                title={copy["page.recall.emptyTitle"]}
                description={copy["page.recall.emptyDescription"]}
                data-testid="recall-empty"
              />
            ) : (
              spaceFields(read.status.space, copy)
            )}
          </section>

          {buildSection(
            buildId,
            read.status.build,
            controller.busy,
            controller.cancelArmed,
            controller,
            copy,
          )}

          {calibrationSection(calibrationId, read.status.calibration, copy)}

          {deviceSection(deviceId, read.status.device, copy)}

          {egressSection(egressId, read.status.egress, copy)}
        </div>
      )}
    </section>
  );
}
