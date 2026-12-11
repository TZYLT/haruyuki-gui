/**
 * The vector-index settings section: what the engine stores, drawn honestly.
 */

import { useId, useState, type FormEvent, type ReactElement, type ReactNode } from "react";

import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  Input,
  Skeleton,
  Tag,
} from "../../components/index.js";
import {
  DEFAULT_EMBEDDING_COPY,
  resolveEmbeddingCopy,
  type EmbeddingCopy,
  type EmbeddingCopyOverrides,
} from "./embedding-copy.js";
import { EmbeddingResetBlock } from "./embedding-reset-section.js";
import { ensureEmbeddingSettingsStyles } from "./embedding-styles.js";
import {
  isUnavailable,
  useEmbeddingSection,
  type EmbeddingActions,
  type EmbeddingCalibrationView,
  type EmbeddingConfigReadingView,
  type EmbeddingConfigRowView,
  type EmbeddingConfigView,
  type EmbeddingConnectPatchView,
  type EmbeddingDeviceView,
  type EmbeddingNotice,
  type EmbeddingProfileView,
  type EmbeddingScope,
  type EmbeddingSectionController,
} from "./embedding-state.js";

/** What the section needs to draw. */
export interface EmbeddingSectionProps {
  /** The agent and conversation the settings belong to. */
  readonly scope: EmbeddingScope;
  /** The host's nine verbs. */
  readonly actions: EmbeddingActions;
  /** The host's connection generation, stamped on every request. */
  readonly generation: number;
  /** The host's wording, when it has one for the active locale. */
  readonly copy?: EmbeddingCopyOverrides;
}

function Fact({
  label,
  value,
}: {
  readonly label: string;
  readonly value: ReactNode;
}): ReactElement {
  return (
    <div className="hz-embedding-fact" data-testid="embedding-fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function unreported(copy: EmbeddingCopy): ReactElement {
  return <span data-testid="embedding-unreported">{copy.unreported}</span>;
}

function amount(copy: EmbeddingCopy, value: number | null, suffix = ""): ReactElement {
  return value === null ? unreported(copy) : <span>{`${value}${suffix}`}</span>;
}

function NoticeLine({
  copy,
  notice,
  onDismiss,
}: {
  readonly copy: EmbeddingCopy;
  readonly notice: EmbeddingNotice;
  readonly onDismiss: () => void;
}): ReactElement {
  const sentences: Record<EmbeddingNotice["kind"], string> = {
    applied: copy.noticeApplied,
    refused: copy.noticeRefused,
    failed: copy.noticeFailed,
    unconfirmed: copy.noticeUnconfirmed,
    stale: copy.stale,
  };

  const tone =
    notice.kind === "applied"
      ? "success"
      : notice.kind === "failed" || notice.kind === "refused"
        ? "danger"
        : "warning";

  return (
    <div data-testid="embedding-notice" data-kind={notice.kind}>
      <Alert tone={tone} onDismiss={onDismiss}>
        {notice.message === "" ? sentences[notice.kind] : notice.message}
        {notice.rebuildRequired === true ? ` ${copy.rebuildRequired}` : null}
      </Alert>
    </div>
  );
}

function ConfigBlock({
  copy,
  reading,
  requiresRebuild,
}: {
  readonly copy: EmbeddingCopy;
  readonly reading: EmbeddingConfigReadingView;
  readonly requiresRebuild: boolean;
}): ReactElement {
  const config: EmbeddingConfigView = reading.config;

  return (
    <section className="hz-embedding-card" data-testid="embedding-config">
      <div className="hz-embedding-card__head">
        <h3 className="hz-embedding-card__title">{copy.configTitle}</h3>
        <Tag
          tone={config.enabled ? "success" : "neutral"}
          text={config.enabled ? copy.configEnabledOn : copy.configEnabledOff}
        />
      </div>
      <dl className="hz-embedding-facts">
        <Fact
          label={copy.configEnabled}
          value={config.enabled ? copy.configEnabledOn : copy.configEnabledOff}
        />
        <Fact label={copy.configBackend} value={config.backend} />
        <Fact label={copy.configModel} value={config.model} />
        {config.endpoint === null ? (
          <Fact label={copy.configEndpoint} value={copy.configEndpointNone} />
        ) : (
          <>
            <Fact label={copy.configEndpoint} value={config.endpoint.kind} />
            <Fact label={copy.configEndpointUrl} value={config.endpoint.baseUrl} />
            <Fact label={copy.configEndpointModel} value={config.endpoint.model} />
            <Fact
              label={copy.configEndpointDimensions}
              value={String(config.endpoint.dimensions)}
            />
            <Fact
              label={copy.configEndpointTimeout}
              value={amount(copy, config.endpoint.timeoutMs, " ms")}
            />
          </>
        )}
        <Fact label={copy.configWeight} value={String(config.weight)} />
        <Fact label={copy.configDepth} value={String(config.candidateDepth)} />
        <Fact
          label={copy.configChunk}
          value={`${config.chunkTarget} / ${config.chunkMax} / ${config.chunkOverlap}`}
        />
        <Fact label={copy.configMaxChunks} value={String(config.maxChunksPerMessage)} />
        <Fact label={copy.configThreads} value={String(config.threads)} />
        <Fact label={copy.configGpu} value={config.gpu} />
        <Fact label={copy.configQuantization} value={config.quantization} />
        <Fact label={copy.configKeepSpaces} value={String(config.keepSpaces)} />
      </dl>
      {requiresRebuild ? (
        <div data-testid="embedding-rebuild-required">
          <Alert tone="warning">{copy.rebuildRequired}</Alert>
        </div>
      ) : null}
    </section>
  );
}

function DeviceBlock({
  copy,
  device,
  answered,
  error,
  busy,
  onTest,
  onRetry,
}: {
  readonly copy: EmbeddingCopy;
  readonly device: EmbeddingDeviceView | null;
  readonly answered: boolean;
  readonly error: { readonly message: string } | null;
  readonly busy: boolean;
  readonly onTest: () => void;
  readonly onRetry: () => void;
}): ReactElement {
  return (
    <section className="hz-embedding-card" data-testid="embedding-device">
      <div className="hz-embedding-card__head">
        <h3 className="hz-embedding-card__title">{copy.deviceTitle}</h3>
        <Button type="button" variant="secondary" size="sm" onClick={onTest} disabled={busy}>
          {busy ? copy.testing : copy.testAction}
        </Button>
      </div>
      {error !== null ? (
        <div role="alert" data-testid="embedding-device-failed">
          <ErrorState title={copy.deviceNone} detail={error.message} onRetry={onRetry} />
        </div>
      ) : answered && device === null ? (
        <p className="hz-embedding-card__hint" data-testid="embedding-device-absent">
          {copy.deviceNone}
        </p>
      ) : device === null ? (
        <div className="hz-embedding-skeleton-stack" data-testid="embedding-device-loading">
          <p className="hz-embedding-card__hint">{copy.loading}</p>
          <Skeleton count={3} />
        </div>
      ) : (
        <dl className="hz-embedding-facts">
          <Fact label={copy.deviceBackend} value={device.backend} />
          <Fact
            label={copy.deviceRequested}
            value={device.requested.join(", ") || copy.unreported}
          />
          <Fact
            label={copy.deviceInitialized}
            value={device.initialized.join(", ") || copy.unreported}
          />
          <Fact label={copy.deviceGpu} value={device.gpu ? copy.deviceYes : copy.deviceNo} />
          <Fact
            label={copy.deviceDegraded}
            value={device.degraded ? copy.deviceYes : copy.deviceNo}
          />
          {device.degraded ? (
            <Fact
              label={copy.deviceDegradedReason}
              value={device.degradedReason ?? copy.unreported}
            />
          ) : null}
          <Fact label={copy.deviceThreads} value={String(device.threads)} />
          <Fact label={copy.deviceWarmup} value={`${device.warmupMs} ms`} />
          <Fact label={copy.deviceMeasuredAt} value={device.measuredAt} />
        </dl>
      )}
    </section>
  );
}

function TestBlock({
  copy,
  calibration,
  read,
  error,
}: {
  readonly copy: EmbeddingCopy;
  readonly calibration: EmbeddingCalibrationView | null;
  readonly read: string;
  readonly error: { readonly message: string } | null;
}): ReactElement | null {
  if (read === "idle") return null;

  if (read === "loading") {
    return (
      <section className="hz-embedding-card" data-testid="embedding-test-loading">
        <p className="hz-embedding-card__hint">{copy.testing}</p>
        <Skeleton count={2} />
      </section>
    );
  }

  if (error !== null) {
    return (
      <div data-testid="embedding-test-failed">
        <Alert tone="danger">{error.message}</Alert>
      </div>
    );
  }

  if (calibration === null) {
    return (
      <section className="hz-embedding-card" data-testid="embedding-test-none">
        <p className="hz-embedding-card__hint">{copy.testNone}</p>
      </section>
    );
  }

  return (
    <section className="hz-embedding-card" data-testid="embedding-test-result">
      <h3 className="hz-embedding-card__title">{copy.testTitle}</h3>
      <dl className="hz-embedding-facts">
        <Fact label={copy.testLatencyP50} value={amount(copy, calibration.latencyP50Ms, " ms")} />
        <Fact label={copy.testLatencyP90} value={amount(copy, calibration.latencyP90Ms, " ms")} />
        <Fact
          label={copy.testThroughput}
          value={amount(copy, calibration.throughputPerSec, " /s")}
        />
        <Fact label={copy.testGpuRole} value={calibration.gpuRole ?? copy.unreported} />
        <Fact label={copy.testGpuReason} value={calibration.gpuReason ?? copy.unreported} />
      </dl>
    </section>
  );
}

function ProfileRow({
  copy,
  profile,
  busy,
  onSelect,
  onPin,
  onDelete,
  selected,
}: {
  readonly copy: EmbeddingCopy;
  readonly profile: EmbeddingProfileView;
  readonly busy: boolean;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onPin: () => void;
  readonly onDelete: () => void;
}): ReactElement {
  return (
    <tr data-testid="embedding-profile" data-index={profile.index} data-selected={selected}>
      <td className="hz-embedding-table__mono">{profile.index}</td>
      <td className="hz-embedding-table__mono">{profile.model}</td>
      <td className="hz-embedding-table__mono">
        {profile.dimensions === null
          ? unreported(copy)
          : `${profile.dimensions} / ${profile.quantization ?? copy.unreported}`}
      </td>
      <td className="hz-embedding-table__mono">{profile.chunks}</td>
      <td className="hz-embedding-table__mono">
        {profile.bytes === null ? unreported(copy) : profile.bytes}
      </td>
      <td className="hz-embedding-table__mono">{profile.builtAt ?? unreported(copy)}</td>
      <td>
        <div className="hz-embedding-table__tags">
          {profile.active ? <Tag tone="success" text={copy.profilesActive} /> : null}
          {profile.pinned ? <Tag tone="accent" text={copy.profilesPinned} /> : null}
          {profile.legacy ? <Tag tone="neutral" text={copy.profilesLegacy} /> : null}
        </div>
      </td>
      <td>
        <div className="hz-embedding-table__actions">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onSelect}
            disabled={busy || profile.legacy}
            title={profile.legacy ? copy.profilesLegacyHint : undefined}
          >
            {copy.select}
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={onPin} disabled={busy}>
            {profile.pinned ? copy.unpin : copy.pin}
          </Button>
          <Button type="button" variant="danger" size="sm" onClick={onDelete} disabled={busy}>
            {copy.delete}
          </Button>
        </div>
      </td>
    </tr>
  );
}

function ProfilesBlock({
  copy,
  controller,
}: {
  readonly copy: EmbeddingCopy;
  readonly controller: EmbeddingSectionController;
}): ReactElement {
  const { state } = controller;
  const [pendingDelete, setPendingDelete] = useState<EmbeddingProfileView | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const busy = state.busy !== null || asking;

  const ask = async (confirm: boolean): Promise<void> => {
    if (asking || pendingDelete === null) return;
    setAsking(true);
    try {
      const reading = await controller.deleteProfile({ spaceId: pendingDelete.spaceId }, confirm);
      if (reading === null) return;
      if (!confirm) {
        setPreview(reading.preview ?? "");
        return;
      }
      setPendingDelete(null);
      setPreview(null);
      setReceipt(reading.removedSpaces);
    } finally {
      setAsking(false);
    }
  };

  return (
    <section className="hz-embedding-card" data-testid="embedding-profiles">
      <div className="hz-embedding-card__head">
        <h3 className="hz-embedding-card__title">{copy.profilesTitle}</h3>
      </div>
      {receipt === null ? null : (
        <div data-testid="embedding-delete-receipt">
          <Alert tone="success">
            {copy.deleteReceipt}: {receipt}
          </Alert>
        </div>
      )}
      {state.profilesError !== null ? (
        <div role="alert" data-testid="embedding-profiles-failed">
          <ErrorState
            title={copy.profilesFailed}
            detail={state.profilesError.message}
            onRetry={controller.readProfilesAgain}
          />
        </div>
      ) : state.profiles === null ? (
        <div className="hz-embedding-skeleton-stack" data-testid="embedding-profiles-loading">
          <p className="hz-embedding-card__hint">{copy.loading}</p>
          <Skeleton count={3} />
        </div>
      ) : state.profiles.length === 0 ? (
        <EmptyState title={copy.profilesEmpty} data-testid="embedding-profiles-empty" />
      ) : (
        <div className="hz-embedding-table-wrap">
          <table className="hz-embedding-table">
            <thead>
              <tr>
                <th>{copy.profilesIndex}</th>
                <th>{copy.profilesModel}</th>
                <th>{copy.profilesDimensions}</th>
                <th>{copy.profilesChunks}</th>
                <th>{copy.profilesBytes}</th>
                <th>{copy.profilesBuiltAt}</th>
                <th>{copy.profilesActive}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {state.profiles.map((profile) => (
                <ProfileRow
                  key={`${profile.index}-${profile.spaceId}`}
                  copy={copy}
                  profile={profile}
                  busy={busy}
                  selected={profile.active}
                  onSelect={() => controller.selectProfile({ index: profile.index })}
                  onPin={() => controller.pinProfile({ index: profile.index }, !profile.pinned)}
                  onDelete={() => {
                    setPendingDelete(profile);
                    setPreview(null);
                    setReceipt(null);
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pendingDelete === null ? null : (
        <div
          role="group"
          className="hz-embedding-confirm-box"
          data-testid="embedding-delete-confirm"
        >
          <p className="hz-embedding-card__hint">{copy.deleteConfirm}</p>
          {preview === null ? null : (
            <p className="hz-embedding-card__hint" data-testid="embedding-delete-preview">
              {copy.deletePreview}: {preview === "" ? copy.unreported : preview}
            </p>
          )}
          <div className="hz-embedding-actions">
            {preview === null ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void ask(false)}
              >
                {copy.deletePreviewAction}
              </Button>
            ) : (
              <Button
                type="button"
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() => void ask(true)}
              >
                {copy.deleteConfirmAction}
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setPendingDelete(null);
                setPreview(null);
              }}
            >
              {copy.deleteKeep}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function ConnectForm({
  copy,
  controller,
}: {
  readonly copy: EmbeddingCopy;
  readonly controller: EmbeddingSectionController;
}): ReactElement {
  const [backend, setBackend] = useState("");
  const [model, setModel] = useState("");
  const [endpointKind, setEndpointKind] = useState("");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [endpointModel, setEndpointModel] = useState("");
  const [endpointDimensions, setEndpointDimensions] = useState("");
  const [weight, setWeight] = useState("");
  const [depth, setDepth] = useState("");
  const [depthProblem, setDepthProblem] = useState<string | null>(null);
  const [gpu, setGpu] = useState("");
  const [quantization, setQuantization] = useState("");
  const [threads, setThreads] = useState("");
  const formId = useId();
  const busy = controller.state.busy !== null;

  const numberOrNull = (value: string): number | null => {
    if (value.trim() === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();

    if (depth.trim() !== "" && !/^[1-9][0-9]*$/.test(depth.trim())) {
      setDepthProblem(copy.connectDepthInvalid);
      return;
    }

    setDepthProblem(null);

    const patch: Record<string, unknown> = {};
    if (backend !== "") patch["backend"] = backend;
    if (model !== "") patch["model"] = model;
    if (weight !== "") patch["weight"] = numberOrNull(weight) ?? weight;
    if (depth.trim() !== "") patch["candidateDepth"] = Number(depth.trim());
    if (gpu !== "") patch["gpu"] = gpu;
    if (quantization !== "") patch["quantization"] = quantization;
    if (threads !== "") patch["threads"] = numberOrNull(threads) ?? 0;
    if (endpointUrl !== "" || endpointKind !== "") {
      patch["endpoint"] = {
        kind: endpointKind === "" ? "openai" : endpointKind,
        baseUrl: endpointUrl,
        model: endpointModel,
        dimensions: numberOrNull(endpointDimensions) ?? 0,
      };
    }

    controller.connect(patch as EmbeddingConnectPatchView);
  };

  return (
    <section className="hz-embedding-card" data-testid="embedding-connect">
      <div className="hz-embedding-card__head">
        <h3 className="hz-embedding-card__title">{copy.connectTitle}</h3>
      </div>
      <p className="hz-embedding-card__hint">{copy.connectHint}</p>
      <form id={formId} className="hz-embedding-form" onSubmit={submit}>
        <div className="hz-embedding-form__grid">
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectBackend}</span>
            <select
              className="hz-embedding-select"
              value={backend}
              onChange={(event) => setBackend(event.target.value)}
            >
              <option value="">{copy.unreported}</option>
              <option value="builtin">builtin</option>
              <option value="endpoint">endpoint</option>
            </select>
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectModel}</span>
            <Input value={model} onChange={setModel} />
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectEndpointKind}</span>
            <select
              className="hz-embedding-select"
              value={endpointKind}
              onChange={(event) => setEndpointKind(event.target.value)}
            >
              <option value="">{copy.unreported}</option>
              <option value="openai">openai</option>
              <option value="ollama">ollama</option>
            </select>
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectEndpointUrl}</span>
            <Input value={endpointUrl} onChange={setEndpointUrl} />
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectEndpointModel}</span>
            <Input value={endpointModel} onChange={setEndpointModel} />
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectEndpointDimensions}</span>
            <Input
              value={endpointDimensions}
              onChange={setEndpointDimensions}
              inputMode="numeric"
            />
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectWeight}</span>
            <Input value={weight} onChange={setWeight} />
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectDepth}</span>
            <Input value={depth} onChange={setDepth} inputMode="numeric" />
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectGpu}</span>
            <select
              className="hz-embedding-select"
              value={gpu}
              onChange={(event) => setGpu(event.target.value)}
            >
              <option value="">{copy.unreported}</option>
              <option value="auto">auto</option>
              <option value="off">off</option>
              <option value="index-only">index-only</option>
            </select>
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectQuantization}</span>
            <select
              className="hz-embedding-select"
              value={quantization}
              onChange={(event) => setQuantization(event.target.value)}
            >
              <option value="">{copy.unreported}</option>
              <option value="float32">float32</option>
              <option value="int8">int8</option>
            </select>
          </label>
          <label className="hz-embedding-field">
            <span className="hz-embedding-field__label">{copy.connectThreads}</span>
            <Input value={threads} onChange={setThreads} inputMode="numeric" />
          </label>
        </div>
        {depthProblem === null ? null : (
          <div data-testid="embedding-connect-depth-invalid">
            <Alert tone="danger">{depthProblem}</Alert>
          </div>
        )}
        <div className="hz-embedding-actions">
          <Button type="submit" variant="primary" size="sm" disabled={busy}>
            {busy ? copy.connecting : copy.connectApply}
          </Button>
        </div>
      </form>
    </section>
  );
}

function ConfigValueForm({
  copy,
  rows,
  controller,
}: {
  readonly copy: EmbeddingCopy;
  readonly rows: readonly EmbeddingConfigRowView[];
  readonly controller: EmbeddingSectionController;
}): ReactElement {
  const [key, setKey] = useState(rows[0]?.key ?? "");
  const [value, setValue] = useState("");
  const busy = controller.state.busy !== null;

  return (
    <section className="hz-embedding-card" data-testid="embedding-config-value">
      <div className="hz-embedding-card__head">
        <h3 className="hz-embedding-card__title">{copy.configEditTitle}</h3>
      </div>
      {rows.length === 0 ? (
        <p className="hz-embedding-card__hint">{copy.configKeysEmpty}</p>
      ) : (
        <form
          className="hz-embedding-form"
          onSubmit={(event) => {
            event.preventDefault();
            const asNumber = Number(value);
            controller.writeConfig(
              key,
              value.trim() !== "" && Number.isFinite(asNumber) ? asNumber : value,
            );
          }}
        >
          <div className="hz-embedding-form__grid">
            <label className="hz-embedding-field">
              <span className="hz-embedding-field__label">{copy.configKey}</span>
              <select
                className="hz-embedding-select"
                value={key}
                onChange={(event) => setKey(event.target.value)}
              >
                {rows.map((row) => (
                  <option key={row.key} value={row.key}>
                    {row.key} = {String(row.value)}
                  </option>
                ))}
              </select>
            </label>
            <label className="hz-embedding-field">
              <span className="hz-embedding-field__label">{copy.configValue}</span>
              <Input value={value} onChange={setValue} />
            </label>
          </div>
          <div className="hz-embedding-actions">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={busy || value.trim() === ""}
            >
              {busy ? copy.configSaving : copy.configApply}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

/**
 * Render the vector-index settings section.
 */
export function EmbeddingSettingsSection({
  scope,
  actions,
  generation,
  copy: overrides,
}: EmbeddingSectionProps): ReactElement {
  ensureEmbeddingSettingsStyles();
  const copy = resolveEmbeddingCopy(overrides);
  const controller = useEmbeddingSection(scope, actions, generation);
  const { state } = controller;

  return (
    <section
      className="hz-settings-page__section hz-embedding-panel"
      data-testid="settings-page-embedding"
    >
      <header className="hz-embedding-toolbar">
        <p className="hz-embedding-toolbar__lead">{copy.description}</p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={controller.refresh}
          disabled={state.busy !== null}
        >
          {copy.refresh}
        </Button>
      </header>
      {state.notice === null ? null : (
        <NoticeLine copy={copy} notice={state.notice} onDismiss={controller.dismissNotice} />
      )}
      {state.read === "loading" && state.config === null ? (
        <div className="hz-embedding-skeleton-stack" data-testid="embedding-loading">
          <p className="hz-embedding-card__hint">{copy.loading}</p>
          <Skeleton count={4} />
        </div>
      ) : state.read === "failed" && state.error !== null ? (
        <div role="alert" data-testid="embedding-unavailable">
          <ErrorState
            title={isUnavailable(state.error) ? copy.unavailable : copy.loadFailed}
            detail={state.error.message}
            onRetry={controller.readConfigAgain}
          />
        </div>
      ) : state.config === null ? (
        <div className="hz-embedding-skeleton-stack" data-testid="embedding-loading">
          <p className="hz-embedding-card__hint">{copy.loading}</p>
          <Skeleton count={4} />
        </div>
      ) : (
        <>
          <ConfigBlock copy={copy} reading={state.config} requiresRebuild={state.requiresRebuild} />
          <ConfigValueForm copy={copy} rows={state.config.keys} controller={controller} />
          <DeviceBlock
            copy={copy}
            device={state.device}
            answered={state.deviceAnswered}
            error={state.deviceError}
            busy={state.busy === "test"}
            onTest={controller.testDevice}
            onRetry={controller.readDeviceAgain}
          />
          <TestBlock
            copy={copy}
            calibration={state.test}
            read={state.testRead}
            error={state.testError}
          />
          <ConnectForm copy={copy} controller={controller} />
          <ProfilesBlock copy={copy} controller={controller} />
          <EmbeddingResetBlock
            copy={copy}
            scope={scope}
            actions={actions}
            generation={generation}
            onApplied={() => {
              controller.readProfilesAgain();
              controller.readConfigAgain();
            }}
          />
        </>
      )}
    </section>
  );
}

/** The section's own layer name, for diagnostics. */
export const EMBEDDING_SECTION_LAYER = "page/settings/embedding-section" as const;

export { DEFAULT_EMBEDDING_COPY };
