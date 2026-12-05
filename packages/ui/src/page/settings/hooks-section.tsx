/**
 * The hooks settings section: three stored layers, their event entries, and a
 * save that only happens after the host's own confirmation.
 *
 * ## What the reader can reach
 *
 * A layer selector, a layer-wide `disabled` switch, and one group per event the
 * layer stores. A tool event's group shows its matcher and its hooks; a
 * lifecycle event's group shows only hooks. Rows can be added, edited and
 * removed. Nothing here runs a hook, resolves a command or previews a prompt.
 *
 * ## Why the save asks first
 *
 * A stored hook is an instruction the engine may run later, so whether it is
 * acceptable is a decision only the host user can make. The section therefore
 * hands the host a confirmation request naming the layer and what the save would
 * change, and sends the write only after the host answers yes. A declined
 * confirmation sends nothing and leaves the draft untouched, which is what makes
 * "cancel" mean no change rather than a draft that quietly became the stored
 * layer.
 *
 * ## Read-only layers
 *
 * A layer the host does not allow writing is drawn read-only: the stored hooks
 * and the host's reason, with no save control. It is still read, because the
 * reader may need to know what is configured; it is never drawn with a disabled
 * save, because a control that can never act is not a control.
 *
 * ## Unavailable is its own state
 *
 * A host that supplies no verbs at all gets the unavailable sentence rather than
 * an empty layer: an empty layer is a fact the store reported, and this surface
 * has not asked.
 */

import {
  useCallback,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type ReactElement,
} from "react";

import { Button, EmptyState, ErrorState, Input, Switch } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import { ensureSettingsGapStyles } from "./settings-gap-styles.js";
import {
  HOOKS_LAYERS,
  HOOK_EVENT_NAMES,
  addHooksHook,
  confirmHooksSave,
  emptyHookItem,
  emptyHooksEntry,
  hooksChangeSummary,
  hooksConfigOfDraft,
  hooksDraftChanged,
  hooksReducer,
  hooksSaveBlocker,
  initialHooksState,
  isToolEvent,
  readHooksLayer,
  removeHooksEntry,
  removeHooksHook,
  saveHooksLayer,
  updateHooksEntry,
  updateHooksHook,
  type HooksActions,
  type HooksChangeSummary,
  type HooksDraftProblem,
  type HooksEntryDraft,
  type HooksEventName,
  type HooksHookDraft,
  type HooksLayer,
  type HooksLayerAccess,
  type HooksLayerConfig,
  type HooksSaveBlocker,
  type HooksState,
} from "./hooks-state.js";

/** Props of {@link HooksSection}. */
export interface HooksSectionProps {
  /**
   * The host's verbs.
   *
   * Absent means this host cannot reach the hook layers; the section draws the
   * unavailable sentence instead of three empty layers.
   */
  readonly actions?: HooksActions;
  /**
   * Per-layer access. A layer not named here is treated as writable, which is
   * the host's own decision to make; an entry with `readOnly: true` hides the
   * save control and draws `reason`.
   */
  readonly layers?: readonly HooksLayerAccess[];
}

/** The selector's sentence for one layer. */
function layerText(layer: HooksLayer, t: ReturnType<typeof useT>): string {
  switch (layer) {
    case "user":
      return t("page.settings.hooks.layerUser");
    case "project":
      return t("page.settings.hooks.layerProject");
    case "project-local":
      return t("page.settings.hooks.layerProjectLocal");
  }
}

/** One save blocker as a sentence, or `null` when no sentence is needed. */
function blockerText(blocker: HooksSaveBlocker | null, t: ReturnType<typeof useT>): string | null {
  if (blocker === null) return null;

  switch (blocker.kind) {
    case "notRead":
      return t("page.settings.hooks.saveNotRead");
    case "noVerb":
      return t("page.settings.hooks.saveNoVerb");
    case "busy":
      return t("page.settings.hooks.saveBusy");
    case "unchanged":
      return null;
    case "invalid":
      return problemText(blocker.problem, t);
  }
}

/** One draft problem as a sentence. */
function problemText(problem: HooksDraftProblem, t: ReturnType<typeof useT>): string {
  switch (problem.kind) {
    case "emptyEntry":
      return t("page.settings.hooks.problemEmptyEntry", { event: problem.event });
    case "missingCommand":
      return t("page.settings.hooks.problemMissingCommand", { event: problem.event });
    case "missingPrompt":
      return t("page.settings.hooks.problemMissingPrompt", { event: problem.event });
    case "duplicateMatcher":
      return t("page.settings.hooks.problemDuplicateMatcher", {
        event: problem.event,
        matcher: problem.matcher,
      });
  }
}

/** One hook's stored text, for the read-only presentation. */
function hookSummary(hook: HooksHookDraft, t: ReturnType<typeof useT>): string {
  return hook.type === "command"
    ? t("page.settings.hooks.commandSummary", { command: hook.command })
    : t("page.settings.hooks.promptSummary", { prompt: hook.prompt });
}

/** The unavailable state, drawn when the host supplies no verbs at all. */
function UnavailableSection(): ReactElement {
  const t = useT();
  const headingId = useId();

  return (
    <section className="hz-gap-panel" aria-labelledby={headingId} data-testid="settings-page-hooks">
      <header className="hz-gap-panel__header">
        <div>
          <h4 className="hz-gap-panel__heading" id={headingId}>
            {t("page.settings.hooks.title")}
          </h4>
          <p className="hz-gap-panel__description">{t("page.settings.hooks.description")}</p>
        </div>
      </header>
      <div className="hz-gap-panel__state" data-testid="hooks-unavailable">
        <p className="hz-gap-panel__row-title">{t("page.settings.hooks.unavailable")}</p>
        <p className="hz-gap-panel__hint">{t("page.settings.hooks.unavailableHint")}</p>
      </div>
    </section>
  );
}

/** One read-only layer: the stored hooks, the host's reason, no save control. */
function ReadOnlyLayer({
  layer,
  config,
  reason,
}: {
  readonly layer: HooksLayer;
  readonly config: HooksLayerConfig | null;
  readonly reason: string | undefined;
}): ReactElement {
  const t = useT();

  return (
    <div className="hz-gap-panel__state" data-testid="hooks-read-only">
      <p className="hz-gap-panel__row-title">{t("page.settings.hooks.readOnly")}</p>
      <p className="hz-gap-panel__hint">
        {reason === undefined ? t("page.settings.hooks.readOnlyReason") : reason}
      </p>
      <p className="hz-gap-panel__row-meta">
        {layerText(layer, t)} ·{" "}
        {config?.disabled === true
          ? t("page.settings.hooks.disabledOn")
          : t("page.settings.hooks.disabledOff")}
      </p>
      <ul className="hz-gap-panel__list" aria-label={t("page.settings.hooks.entriesLabel")}>
        {(config === null ? [] : HOOK_EVENT_NAMES).flatMap((event) => {
          const entries = config?.[event];

          if (entries === undefined) return [];

          return entries.map((entry, index) => (
            <li key={`${event}-${index}`} className="hz-gap-panel__scope-item">
              <span className="hz-gap-panel__scope-term">
                {event}
                {"matcher" in entry ? ` · ${entry.matcher}` : ""}
              </span>
              <span className="hz-gap-panel__scope-value">
                {entry.hooks
                  .map((hook) =>
                    hook.type === "command"
                      ? t("page.settings.hooks.commandSummary", { command: hook.command })
                      : t("page.settings.hooks.promptSummary", { prompt: hook.prompt }),
                  )
                  .join(" · ")}
              </span>
            </li>
          ));
        })}
      </ul>
    </div>
  );
}

/** One hook's editor row. */
function HookRow({
  hook,
  readOnly,
  onChange,
  onRemove,
}: {
  readonly hook: HooksHookDraft;
  readonly readOnly: boolean;
  readonly onChange: (patch: {
    command?: string;
    prompt?: string;
    model?: string;
    timeoutText?: string;
    quiet?: boolean;
  }) => void;
  readonly onRemove: () => void;
}): ReactElement {
  const t = useT();
  const fieldId = useId();

  if (readOnly) {
    return <li className="hz-gap-panel__scope-item">{hookSummary(hook, t)}</li>;
  }

  return (
    <li className="hz-gap-panel__row" data-testid="hooks-hook-row">
      <div className="hz-gap-panel__fields">
        <label className="hz-gap-panel__field" htmlFor={`${fieldId}-command`}>
          <span className="hz-gap-panel__field-label">
            {hook.type === "command"
              ? t("page.settings.hooks.command")
              : t("page.settings.hooks.prompt")}
          </span>
          <Input
            id={`${fieldId}-command`}
            value={hook.type === "command" ? hook.command : hook.prompt}
            onChange={(value) =>
              onChange(hook.type === "command" ? { command: value } : { prompt: value })
            }
          />
        </label>
        {hook.type === "prompt" ? (
          <label className="hz-gap-panel__field" htmlFor={`${fieldId}-model`}>
            <span className="hz-gap-panel__field-label">{t("page.settings.hooks.model")}</span>
            <Input
              id={`${fieldId}-model`}
              value={hook.model}
              onChange={(model) => onChange({ model })}
            />
          </label>
        ) : null}
        <label className="hz-gap-panel__field" htmlFor={`${fieldId}-timeout`}>
          <span className="hz-gap-panel__field-label">{t("page.settings.hooks.timeout")}</span>
          <Input
            id={`${fieldId}-timeout`}
            inputMode="numeric"
            value={hook.timeoutText}
            onChange={(timeoutText) => onChange({ timeoutText })}
          />
        </label>
      </div>
      <div className="hz-gap-panel__row-actions">
        <Switch
          checked={hook.quiet}
          onChange={(quiet) => onChange({ quiet })}
          label={t("page.settings.hooks.quiet")}
        />
        <Button variant="danger" size="sm" onClick={onRemove}>
          {t("page.settings.hooks.removeHook")}
        </Button>
      </div>
    </li>
  );
}

/** One event entry's editor. */
function EntryBlock({
  entry,
  readOnly,
  onChange,
  onRemove,
  onAddHook,
  onChangeHook,
  onRemoveHook,
}: {
  readonly entry: HooksEntryDraft;
  readonly readOnly: boolean;
  readonly onChange: (patch: { event?: HooksEventName; matcher?: string }) => void;
  readonly onRemove: () => void;
  readonly onAddHook: (type: HooksHookDraft["type"]) => void;
  readonly onChangeHook: (
    hookId: string,
    patch: {
      command?: string;
      prompt?: string;
      model?: string;
      timeoutText?: string;
      quiet?: boolean;
    },
  ) => void;
  readonly onRemoveHook: (hookId: string) => void;
}): ReactElement {
  const t = useT();
  const fieldId = useId();
  const toolEntry = isToolEvent(entry.event);

  return (
    <div className="hz-gap-panel__form" data-testid={`hooks-entry-${entry.id}`}>
      {readOnly ? null : (
        <div className="hz-gap-panel__fields">
          <label className="hz-gap-panel__field" htmlFor={`${fieldId}-event`}>
            <span className="hz-gap-panel__field-label">{t("page.settings.hooks.event")}</span>
            <select
              id={`${fieldId}-event`}
              value={entry.event}
              onChange={(event) => onChange({ event: event.target.value as HooksEventName })}
            >
              {HOOK_EVENT_NAMES.map((event) => (
                <option key={event} value={event}>
                  {event}
                </option>
              ))}
            </select>
          </label>
          {toolEntry ? (
            <label className="hz-gap-panel__field" htmlFor={`${fieldId}-matcher`}>
              <span className="hz-gap-panel__field-label">{t("page.settings.hooks.matcher")}</span>
              <Input
                id={`${fieldId}-matcher`}
                value={entry.matcher}
                onChange={(matcher) => onChange({ matcher })}
              />
            </label>
          ) : null}
          <Button variant="danger" size="sm" onClick={onRemove}>
            {t("page.settings.hooks.removeEntry")}
          </Button>
        </div>
      )}
      <ul className="hz-gap-panel__list" aria-label={t("page.settings.hooks.hooksLabel")}>
        {entry.hooks.map((hook) => (
          <HookRow
            key={hook.id}
            hook={hook}
            readOnly={readOnly}
            onChange={(patch) => onChangeHook(hook.id, patch)}
            onRemove={() => onRemoveHook(hook.id)}
          />
        ))}
      </ul>
      {readOnly ? null : (
        <div className="hz-gap-panel__row-actions">
          <Button variant="secondary" size="sm" onClick={() => onAddHook("command")}>
            {t("page.settings.hooks.addCommandHook")}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onAddHook("prompt")}>
            {t("page.settings.hooks.addPromptHook")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The editor, mounted only when the host supplied the read verb. */
function HooksEditor({
  layer,
  actions,
  readOnly,
  reason,
}: {
  readonly layer: HooksLayer;
  readonly actions: HooksActions;
  readonly readOnly: boolean;
  readonly reason: string | undefined;
}): ReactElement {
  ensureSettingsGapStyles();
  const t = useT();
  const [state, dispatch] = useReducer(hooksReducer, layer, initialHooksState);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const [attempt, setAttempt] = useState(0);
  const [newEvent, setNewEvent] = useState<HooksEventName>("PreToolUse");
  const nextId = useRef(0);
  const launched = useRef<number | null>(null);

  useEffect(() => {
    if (launched.current === attempt) return;

    launched.current = attempt;
    let live = true;
    dispatch({ type: "read-begin" });
    void readHooksLayer(actionsRef.current, layer).then((outcome) => {
      if (live) dispatch({ type: "read-settle", outcome });
    });

    return () => {
      live = false;
    };
  }, [layer, attempt]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  const setDraft = useCallback(
    (next: HooksState["draft"]) => dispatch({ type: "draft", draft: next }),
    [],
  );

  const addEntry = useCallback(() => {
    const entry = emptyHooksEntry(`hooks-entry-new-${nextId.current}`, newEvent);
    nextId.current += 1;
    setDraft({ ...state.draft, entries: [...state.draft.entries, entry] });
  }, [newEvent, setDraft, state.draft]);

  const save = useCallback(async () => {
    if (hooksSaveBlocker(state, actions.saveConfig !== undefined) !== null) return;

    const hooks = hooksConfigOfDraft(state.draft);
    const changes: HooksChangeSummary =
      state.baseline === null
        ? { added: 0, removed: 0, disabledChanged: false }
        : hooksChangeSummary(state.baseline, hooks);

    dispatch({ type: "confirm-begin" });
    const accepted = await confirmHooksSave(actions, { layer, hooks, changes });

    if (!accepted) {
      dispatch({ type: "confirm-declined" });

      return;
    }

    dispatch({ type: "save-begin" });
    const outcome = await saveHooksLayer(actions, { layer, hooks });
    dispatch({ type: "save-settle", outcome });
  }, [actions, layer, state]);

  if (state.read.phase === "failed") {
    return (
      <div className="hz-gap-panel__state" data-testid="hooks-read-failed">
        <ErrorState
          title={t("page.settings.hooks.readFailed")}
          {...(state.read.failure?.detail == null ? {} : { detail: state.read.failure.detail })}
          onRetry={retry}
        />
      </div>
    );
  }

  if (readOnly) {
    return <ReadOnlyLayer layer={layer} config={state.baseline} reason={reason} />;
  }

  const blocker = hooksSaveBlocker(state, actions.saveConfig !== undefined);
  const hint = blockerText(blocker, t);
  const changed = hooksDraftChanged(state);

  return (
    <>
      {state.read.phase === "loading" || state.read.phase === "idle" ? (
        <div className="hz-gap-panel__state" data-testid="hooks-loading">
          <p className="hz-gap-panel__working">{t("page.settings.hooks.loading")}</p>
        </div>
      ) : null}

      {state.read.phase === "ready" && state.baseline !== null ? (
        <>
          <div className="hz-gap-panel__row">
            <div className="hz-gap-panel__row-main">
              <Switch
                checked={state.draft.disabled}
                onChange={(disabled) => setDraft({ ...state.draft, disabled })}
                label={t("page.settings.hooks.disabled")}
                data-testid="hooks-disabled"
              />
              <p className="hz-gap-panel__hint">{t("page.settings.hooks.disabledHint")}</p>
            </div>
          </div>

          {state.draft.entries.length === 0 ? (
            <div data-testid="hooks-empty">
              <EmptyState
                title={t("page.settings.hooks.empty")}
                description={t("page.settings.hooks.emptyHint")}
              />
            </div>
          ) : (
            HOOK_EVENT_NAMES.map((event) => {
              const entries = state.draft.entries.filter((entry) => entry.event === event);

              if (entries.length === 0) return null;

              return (
                <div key={event} data-testid={`hooks-event-${event}`}>
                  <h5 className="hz-gap-panel__form-title">{event}</h5>
                  {entries.map((entry) => (
                    <EntryBlock
                      key={entry.id}
                      entry={entry}
                      readOnly={false}
                      onChange={(patch) => {
                        // A lifecycle event has no matcher, so switching an entry
                        // to one drops the pattern instead of storing a value the
                        // engine would ignore.
                        const nextEvent = patch.event ?? entry.event;
                        const matcher = isToolEvent(nextEvent)
                          ? (patch.matcher ?? entry.matcher)
                          : "";
                        setDraft(
                          updateHooksEntry(state.draft, entry.id, {
                            ...(patch.event === undefined ? {} : { event: patch.event }),
                            matcher,
                          }),
                        );
                      }}
                      onRemove={() => setDraft(removeHooksEntry(state.draft, entry.id))}
                      onAddHook={(type) => {
                        const hook = emptyHookItem(`hooks-hook-new-${nextId.current}`, type);
                        nextId.current += 1;
                        setDraft(addHooksHook(state.draft, entry.id, hook));
                      }}
                      onChangeHook={(hookId, patch) =>
                        setDraft(updateHooksHook(state.draft, entry.id, hookId, patch))
                      }
                      onRemoveHook={(hookId) =>
                        setDraft(removeHooksHook(state.draft, entry.id, hookId))
                      }
                    />
                  ))}
                </div>
              );
            })
          )}

          <div className="hz-gap-panel__fields">
            <label className="hz-gap-panel__field" htmlFor="hooks-new-event">
              <span className="hz-gap-panel__field-label">{t("page.settings.hooks.event")}</span>
              <select
                id="hooks-new-event"
                value={newEvent}
                onChange={(event) => setNewEvent(event.target.value as HooksEventName)}
                data-testid="hooks-new-event"
              >
                {HOOK_EVENT_NAMES.map((event) => (
                  <option key={event} value={event}>
                    {event}
                  </option>
                ))}
              </select>
            </label>
            <Button variant="secondary" size="sm" onClick={addEntry} data-testid="hooks-add-entry">
              {t("page.settings.hooks.addEntry")}
            </Button>
          </div>

          {state.write.kind === "confirmed" ? (
            <p className="hz-gap-panel__working" role="status" data-testid="hooks-saved">
              {t("page.settings.hooks.saved")}
            </p>
          ) : null}

          {state.write.kind === "failed" ? (
            <p
              className="hz-gap-panel__notice hz-gap-panel__notice--danger"
              role="alert"
              data-testid="hooks-save-failed"
            >
              {t("page.settings.hooks.saveFailed")}
              {state.write.failure.detail === null ? null : ` ${state.write.failure.detail}`}
            </p>
          ) : null}

          <div className="hz-gap-panel__row-actions">
            <Button
              size="sm"
              onClick={() => void save()}
              disabled={blocker !== null}
              loading={state.write.kind === "saving" || state.write.kind === "confirming"}
              data-testid="hooks-save"
            >
              {state.write.kind === "saving"
                ? t("page.settings.hooks.saving")
                : t("page.settings.hooks.save")}
            </Button>
            {changed ? (
              <span className="hz-gap-panel__hint" data-testid="hooks-unsaved">
                {t("page.settings.hooks.unsaved")}
              </span>
            ) : null}
          </div>
          {hint === null ? null : (
            <p className="hz-gap-panel__hint" data-testid="hooks-save-blocked">
              {hint}
            </p>
          )}
        </>
      ) : null}
    </>
  );
}

/**
 * Draw the hooks section.
 *
 * @param props the host's verbs and its per-layer access
 * @returns the section, or the unavailable state when the host supplies no verbs
 */
export function HooksSection({ actions, layers }: HooksSectionProps): ReactElement {
  ensureSettingsGapStyles();
  const t = useT();
  const headingId = useId();
  const [layer, setLayer] = useState<HooksLayer>("user");

  if (actions === undefined) return <UnavailableSection />;

  const access = layers?.find((entry) => entry.layer === layer);
  const readOnly = access?.readOnly === true;

  return (
    <section className="hz-gap-panel" aria-labelledby={headingId} data-testid="settings-page-hooks">
      <header className="hz-gap-panel__header">
        <div>
          <h4 className="hz-gap-panel__heading" id={headingId}>
            {t("page.settings.hooks.title")}
          </h4>
          <p className="hz-gap-panel__description">{t("page.settings.hooks.description")}</p>
        </div>
        <div className="hz-gap-panel__field">
          <label className="hz-gap-panel__field-label" htmlFor="hooks-layer">
            {t("page.settings.hooks.layerLabel")}
          </label>
          <select
            id="hooks-layer"
            value={layer}
            onChange={(event) => setLayer(event.target.value as HooksLayer)}
            data-testid="hooks-layer"
          >
            {HOOKS_LAYERS.map((option) => (
              <option key={option} value={option}>
                {layerText(option, t)}
              </option>
            ))}
          </select>
        </div>
      </header>
      <HooksEditor
        key={layer}
        layer={layer}
        actions={actions}
        readOnly={readOnly}
        reason={access?.reason}
      />
    </section>
  );
}

/** The section's own layer name, for diagnostics. */
export const HOOKS_SECTION_LAYER = "page/settings/hooks-section" as const;
