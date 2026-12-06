/**
 * The vector-index settings section: what the engine stores, drawn honestly.
 *
 * ## What this section draws
 *
 * Four blocks, each from one read of the engine:
 *
 * - **Resolved settings** — the switch, the backend, the model, the endpoint when
 *   there is one, and the build knobs. Every value is what the config read
 *   answered; the section adds no default of its own.
 * - **Device** — the block the last build recorded, or the sentence for "the
 *   engine recorded none". A degraded device says so with the engine's own
 *   reason; the section never describes a device the engine did not report.
 * - **Stored spaces** — the profile list with select, pin and delete. A legacy
 *   space is listed and cannot be selected, and the row says so.
 * - **Device test and a single stored value** — the two write surfaces this
 *   surface owns. A test shows the calibration it measured or that none came
 *   back; a stored value is read back before the section says it applied.
 *
 * ## What it deliberately does not draw
 *
 * No badge claims the index is ready. Readiness is the status read's fact and it
 * lives in the index section; a second spelling here would be a second answer to
 * the same question, and the first one to go stale would be the one on screen.
 * For the same reason the section offers no build button: it links the reader to
 * the block that already owns that verb.
 *
 * ## States
 *
 * Loading, unavailable, failed and busy each have their own sentence. A refusal
 * keeps the engine's own words; a write whose read-back did not arrive says the
 * effect is unknown rather than "saved".
 */

import { useId, useState, type FormEvent, type ReactElement, type ReactNode } from "react";

import {
  DEFAULT_EMBEDDING_COPY,
  resolveEmbeddingCopy,
  type EmbeddingCopy,
  type EmbeddingCopyOverrides,
} from "./embedding-copy.js";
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
import { EmbeddingResetBlock } from "./embedding-reset-section.js";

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

/** One labelled fact. `value` is already display text. */
function Fact({
  label,
  value,
}: {
  readonly label: string;
  readonly value: ReactNode;
}): ReactElement {
  return (
    <div className="hz-settings-page__fact" data-testid="embedding-fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/** The sentence for a member the engine did not report. */
function unreported(copy: EmbeddingCopy): ReactElement {
  return <span data-testid="embedding-unreported">{copy.unreported}</span>;
}

/** Draw a number the engine reported, or the "not reported" sentence. */
function amount(copy: EmbeddingCopy, value: number | null, suffix = ""): ReactElement {
  return value === null ? unreported(copy) : <span>{`${value}${suffix}`}</span>;
}

/** The notice line, when a write reported something. */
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

  return (
    <p role="status" data-testid="embedding-notice" data-kind={notice.kind}>
      {notice.message === "" ? sentences[notice.kind] : notice.message}
      {notice.rebuildRequired === true ? ` ${copy.rebuildRequired}` : null}{" "}
      <button type="button" onClick={onDismiss}>
        {copy.noticeDismiss}
      </button>
    </p>
  );
}

/** The resolved settings block. */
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
    <section data-testid="embedding-config">
      <h3>{copy.configTitle}</h3>
      <dl>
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
        <p data-testid="embedding-rebuild-required">{copy.rebuildRequired}</p>
      ) : null}
    </section>
  );
}

/** The device block. */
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
    <section data-testid="embedding-device">
      <h3>{copy.deviceTitle}</h3>
      {error !== null ? (
        <p role="alert" data-testid="embedding-device-failed">
          {copy.deviceNone} {error.message}{" "}
          <button type="button" onClick={onRetry}>
            {copy.retry}
          </button>
        </p>
      ) : answered && device === null ? (
        <p data-testid="embedding-device-absent">{copy.deviceNone}</p>
      ) : device === null ? (
        <p data-testid="embedding-device-loading">{copy.loading}</p>
      ) : (
        <dl>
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
      <button type="button" onClick={onTest} disabled={busy}>
        {busy ? copy.testing : copy.testAction}
      </button>
    </section>
  );
}

/** The calibration block, when a test reported one. */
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
    return <p data-testid="embedding-test-loading">{copy.testing}</p>;
  }

  if (error !== null) {
    return (
      <p role="alert" data-testid="embedding-test-failed">
        {error.message}
      </p>
    );
  }

  if (calibration === null) {
    return <p data-testid="embedding-test-none">{copy.testNone}</p>;
  }

  return (
    <section data-testid="embedding-test-result">
      <h3>{copy.testTitle}</h3>
      <dl>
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

/** One stored space row and its three verbs. */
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
      <td>{profile.index}</td>
      <td>{profile.model}</td>
      <td>
        {profile.dimensions === null
          ? unreported(copy)
          : `${profile.dimensions} / ${profile.quantization ?? copy.unreported}`}
      </td>
      <td>{profile.chunks}</td>
      <td>{profile.bytes === null ? unreported(copy) : profile.bytes}</td>
      <td>{profile.builtAt ?? unreported(copy)}</td>
      <td>
        {profile.active ? copy.profilesActive : null}
        {profile.pinned ? ` ${copy.profilesPinned}` : null}
        {profile.legacy ? ` ${copy.profilesLegacy}` : null}
      </td>
      <td>
        <button
          type="button"
          onClick={onSelect}
          disabled={busy || profile.legacy}
          title={profile.legacy ? copy.profilesLegacyHint : undefined}
        >
          {copy.select}
        </button>
        <button type="button" onClick={onPin} disabled={busy}>
          {profile.pinned ? copy.unpin : copy.pin}
        </button>
        <button type="button" onClick={onDelete} disabled={busy}>
          {copy.delete}
        </button>
      </td>
    </tr>
  );
}

/** The stored-space list, its two-step delete, and its states. */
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

  /**
   * Ask the engine to preview, or to remove, the space the reader picked.
   *
   * The draft is the row captured when the reader opened this dialog, so the
   * selector is that row's id and never a row number that a refreshed list
   * could re-point. A refusal resolves `null`, and the dialog stays open with
   * the same draft so the reader can read the engine's words and cancel.
   */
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
    <section data-testid="embedding-profiles">
      <h3>{copy.profilesTitle}</h3>
      {receipt === null ? null : (
        <p data-testid="embedding-delete-receipt">
          {copy.deleteReceipt}: {receipt}
        </p>
      )}
      {state.profilesError !== null ? (
        <p role="alert" data-testid="embedding-profiles-failed">
          {copy.profilesFailed} {state.profilesError.message}{" "}
          <button type="button" onClick={controller.readProfilesAgain}>
            {copy.retry}
          </button>
        </p>
      ) : state.profiles === null ? (
        <p data-testid="embedding-profiles-loading">{copy.loading}</p>
      ) : state.profiles.length === 0 ? (
        <p data-testid="embedding-profiles-empty">{copy.profilesEmpty}</p>
      ) : (
        <table>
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
      )}
      {pendingDelete === null ? null : (
        <div role="group" data-testid="embedding-delete-confirm">
          <p>{copy.deleteConfirm}</p>
          {preview === null ? null : (
            <p data-testid="embedding-delete-preview">
              {copy.deletePreview}: {preview === "" ? copy.unreported : preview}
            </p>
          )}
          {preview === null ? (
            // Nothing has been sent yet: cancelling here costs no request. The
            // first button asks the engine what the removal would do.
            <button type="button" disabled={busy} onClick={() => void ask(false)}>
              {copy.deletePreviewAction}
            </button>
          ) : (
            // The engine said what the removal would do; the destructive call
            // is this second, separate answer.
            <button type="button" disabled={busy} onClick={() => void ask(true)}>
              {copy.deleteConfirmAction}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setPendingDelete(null);
              setPreview(null);
            }}
          >
            {copy.deleteKeep}
          </button>
        </div>
      )}
    </section>
  );
}

/** The connect form: only the fields the reader fills in are sent. */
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

    // The engine's candidate depth is a positive whole number; a zero, a
    // negative or a fraction would be refused after a round trip, so the form
    // states the problem and sends nothing instead.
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
    <section data-testid="embedding-connect">
      <h3>{copy.connectTitle}</h3>
      <p>{copy.connectHint}</p>
      <form id={formId} onSubmit={submit}>
        <label>
          {copy.connectBackend}
          <select value={backend} onChange={(event) => setBackend(event.target.value)}>
            <option value="">{copy.unreported}</option>
            <option value="builtin">builtin</option>
            <option value="endpoint">endpoint</option>
          </select>
        </label>
        <label>
          {copy.connectModel}
          <input value={model} onChange={(event) => setModel(event.target.value)} />
        </label>
        <label>
          {copy.connectEndpointKind}
          <select value={endpointKind} onChange={(event) => setEndpointKind(event.target.value)}>
            <option value="">{copy.unreported}</option>
            <option value="openai">openai</option>
            <option value="ollama">ollama</option>
          </select>
        </label>
        <label>
          {copy.connectEndpointUrl}
          <input value={endpointUrl} onChange={(event) => setEndpointUrl(event.target.value)} />
        </label>
        <label>
          {copy.connectEndpointModel}
          <input value={endpointModel} onChange={(event) => setEndpointModel(event.target.value)} />
        </label>
        <label>
          {copy.connectEndpointDimensions}
          <input
            value={endpointDimensions}
            onChange={(event) => setEndpointDimensions(event.target.value)}
            inputMode="numeric"
          />
        </label>
        <label>
          {copy.connectWeight}
          <input value={weight} onChange={(event) => setWeight(event.target.value)} />
        </label>
        <label>
          {copy.connectDepth}
          <input
            value={depth}
            onChange={(event) => setDepth(event.target.value)}
            inputMode="numeric"
          />
        </label>
        {depthProblem === null ? null : (
          <p role="alert" data-testid="embedding-connect-depth-invalid">
            {depthProblem}
          </p>
        )}
        <label>
          {copy.connectGpu}
          <select value={gpu} onChange={(event) => setGpu(event.target.value)}>
            <option value="">{copy.unreported}</option>
            <option value="auto">auto</option>
            <option value="off">off</option>
            <option value="index-only">index-only</option>
          </select>
        </label>
        <label>
          {copy.connectQuantization}
          <select value={quantization} onChange={(event) => setQuantization(event.target.value)}>
            <option value="">{copy.unreported}</option>
            <option value="float32">float32</option>
            <option value="int8">int8</option>
          </select>
        </label>
        <label>
          {copy.connectThreads}
          <input
            value={threads}
            onChange={(event) => setThreads(event.target.value)}
            inputMode="numeric"
          />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? copy.connecting : copy.connectApply}
        </button>
      </form>
    </section>
  );
}

/** The single-value form over the knob rows the config read reported. */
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
    <section data-testid="embedding-config-value">
      <h3>{copy.configEditTitle}</h3>
      {rows.length === 0 ? (
        <p>{copy.configKeysEmpty}</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const asNumber = Number(value);
            controller.writeConfig(
              key,
              value.trim() !== "" && Number.isFinite(asNumber) && value.trim() !== ""
                ? asNumber
                : value,
            );
          }}
        >
          <label>
            {copy.configKey}
            <select value={key} onChange={(event) => setKey(event.target.value)}>
              {rows.map((row) => (
                <option key={row.key} value={row.key}>
                  {row.key} = {String(row.value)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {copy.configValue}
            <input value={value} onChange={(event) => setValue(event.target.value)} />
          </label>
          <button type="submit" disabled={busy || value.trim() === ""}>
            {busy ? copy.configSaving : copy.configApply}
          </button>
        </form>
      )}
    </section>
  );
}

/**
 * Render the section.
 *
 * @param props the pair, the host's verbs, the generation and the wording
 * @returns the section, or its honest loading/unavailable/failed state
 */
export function EmbeddingSettingsSection({
  scope,
  actions,
  generation,
  copy: overrides,
}: EmbeddingSectionProps): ReactElement {
  const copy = resolveEmbeddingCopy(overrides);
  const controller = useEmbeddingSection(scope, actions, generation);
  const { state } = controller;

  return (
    <section className="hz-settings-page__section" data-testid="settings-page-embedding">
      <header>
        <h2>{copy.title}</h2>
        <p>{copy.description}</p>
        <button type="button" onClick={controller.refresh} disabled={state.busy !== null}>
          {copy.refresh}
        </button>
      </header>
      {state.notice === null ? null : (
        <NoticeLine copy={copy} notice={state.notice} onDismiss={controller.dismissNotice} />
      )}
      {state.read === "loading" && state.config === null ? (
        <p data-testid="embedding-loading">{copy.loading}</p>
      ) : state.read === "failed" && state.error !== null ? (
        <p role="alert" data-testid="embedding-unavailable">
          {isUnavailable(state.error) ? copy.unavailable : copy.loadFailed} {state.error.message}{" "}
          <button type="button" onClick={controller.readConfigAgain}>
            {copy.retry}
          </button>
        </p>
      ) : state.config === null ? (
        <p data-testid="embedding-loading">{copy.loading}</p>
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
              // A removal changes the stored list and can invalidate the space
              // the settings address, so both are read again rather than assumed.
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
