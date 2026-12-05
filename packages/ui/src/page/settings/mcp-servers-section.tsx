/**
 * The per-agent MCP servers section: the stored list, an edit surface for it,
 * and the read back a save has to answer with.
 *
 * ## What a row shows
 *
 * The server's name, its transport, and the target the engine would use: a
 * command for `stdio`, an endpoint for `http` and `sse`. Environment variables
 * and request headers are listed by name with a fixed mask in place of every
 * value. The host may supply a reveal verb for one row; until it answers, the
 * value stays masked, and the DOM never receives it from the list read.
 *
 * ## Why the edit keeps the stored values
 *
 * A save replaces the whole list, so an untouched secret has to travel back in
 * the request or the engine would store the mask. The draft therefore keeps what
 * it read while the DOM draws only the mask, and the reader replaces a value by
 * removing the pair and adding it again rather than by editing a field this
 * surface would have to fill with plaintext.
 *
 * ## What the save does and does not claim
 *
 * Pressing save sends the whole list. The section draws the list the store
 * answers with afterwards, under a heading that says it was read back; a refused
 * save leaves the draft exactly where the reader left it and quotes the failure.
 * There is no optimistic row and no sentence that says "saved" before an answer
 * arrived. When the host supplies no save verb the control is out of reach and
 * says so; when nothing changed it is out of reach too.
 *
 * ## Unavailable is a state, not an empty list
 *
 * A host that supplies no actions at all gets the unavailable sentence: this
 * surface has nothing to read and must not draw an empty agent as if the store
 * had answered "none".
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

import { Button, EmptyState, ErrorState, Input } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import { ensureSettingsGapStyles } from "./settings-gap-styles.js";
import {
  MCP_SECRET_MASK,
  emptyMcpServerDraft,
  initialMcpServersState,
  mcpDraftChanged,
  mcpSaveBlocker,
  mcpServersOfDraft,
  mcpServersReducer,
  readMcpServers,
  revealMcpSecrets,
  saveMcpServers,
  type McpDraftProblem,
  type McpSaveBlocker,
  type McpSecretDraft,
  type McpServerDraft,
  type McpServersActions,
  type McpServersState,
  type McpVisibleSecret,
} from "./mcp-servers-state.js";

/** Props of {@link McpServersSection}. */
export interface McpServersSectionProps {
  /** The agent whose stored servers are edited. */
  readonly agentId: string;
  /**
   * The host's verbs.
   *
   * Absent means this host cannot reach the stored list at all; the section then
   * draws the unavailable sentence instead of an empty list.
   */
  readonly actions?: McpServersActions;
}

/** One editable secret pair, before it is added to a row. */
interface PendingSecret {
  readonly key: string;
  readonly value: string;
}

/** The sentence a save blocker draws, or `null` when no sentence is needed. */
function blockerText(blocker: McpSaveBlocker | null, t: ReturnType<typeof useT>): string | null {
  if (blocker === null) return null;

  switch (blocker.kind) {
    case "notRead":
      return t("page.settings.mcp.saveNotRead");
    case "noVerb":
      return t("page.settings.mcp.saveNoVerb");
    case "saving":
      return t("page.settings.mcp.saving");
    case "unchanged":
      return null;
    case "invalid":
      return problemText(blocker.problem, t);
  }
}

/** One draft problem as a sentence. */
function problemText(problem: McpDraftProblem, t: ReturnType<typeof useT>): string {
  switch (problem.kind) {
    case "missingName":
      return t("page.settings.mcp.problemMissingName");
    case "duplicateName":
      return t("page.settings.mcp.problemDuplicateName", { name: problem.name });
    case "missingCommand":
      return t("page.settings.mcp.problemMissingCommand", { name: problem.name });
    case "missingUrl":
      return t("page.settings.mcp.problemMissingUrl", { name: problem.name });
  }
}

/** A transport's reader-facing name. */
function transportLabel(
  transport: McpServerDraft["transport"],
  t: ReturnType<typeof useT>,
): string {
  switch (transport) {
    case "stdio":
      return t("page.settings.mcp.transportStdio");
    case "http":
      return t("page.settings.mcp.transportHttp");
    case "sse":
      return t("page.settings.mcp.transportSse");
  }
}

/** The target a row would connect to, as display text. */
function targetText(row: McpServerDraft): string {
  if (row.transport === "stdio") return [row.command, row.argsText].filter(Boolean).join(" ");

  return row.url;
}

/** One stored pair with its mask, or its revealed value. */
function SecretValue({
  pairs,
  revealed,
}: {
  readonly pairs: readonly McpSecretDraft[];
  readonly revealed: Readonly<Record<string, string>>;
}): ReactElement | null {
  if (pairs.length === 0) return null;

  return (
    <ul className="hz-gap-panel__list" data-testid="mcp-secret-list">
      {pairs.map(({ key }) => (
        <li key={key} className="hz-gap-panel__scope-item">
          <span className="hz-gap-panel__scope-term">{key}</span>
          {revealed[key] === undefined ? (
            <span className="hz-gap-panel__tag" data-testid="mcp-secret-masked">
              {MCP_SECRET_MASK}
            </span>
          ) : (
            <code className="hz-gap-panel__scope-value" data-testid="mcp-secret-value">
              {revealed[key]}
            </code>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The sentence a reveal failure draws. */
function RevealFailure({ detail }: { readonly detail: string | null }): ReactElement {
  const t = useT();

  return (
    <p className="hz-gap-panel__hint" role="alert" data-testid="mcp-reveal-failed">
      {t("page.settings.mcp.revealFailed")}
      {detail === null ? null : ` ${detail}`}
    </p>
  );
}

/** The unavailable state, drawn when the host supplies no verbs at all. */
function UnavailableSection(): ReactElement {
  const t = useT();
  const headingId = useId();

  return (
    <section
      className="hz-gap-panel"
      aria-labelledby={headingId}
      data-testid="settings-page-mcp-servers"
    >
      <header className="hz-gap-panel__header">
        <div>
          <h4 className="hz-gap-panel__heading" id={headingId}>
            {t("page.settings.mcp.title")}
          </h4>
          <p className="hz-gap-panel__description">{t("page.settings.mcp.description")}</p>
        </div>
      </header>
      <div className="hz-gap-panel__state" data-testid="mcp-servers-unavailable">
        <p className="hz-gap-panel__row-title">{t("page.settings.mcp.unavailable")}</p>
        <p className="hz-gap-panel__hint">{t("page.settings.mcp.unavailableHint")}</p>
      </div>
    </section>
  );
}

/** The editor, mounted only when the host supplied the read verb. */
function McpServersEditor({
  agentId,
  actions,
}: {
  readonly agentId: string;
  readonly actions: McpServersActions;
}): ReactElement {
  ensureSettingsGapStyles();
  const t = useT();
  const headingId = useId();
  const fieldPrefix = useId();
  const [state, dispatch] = useReducer(mcpServersReducer, agentId, initialMcpServersState);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingSecret>({ key: "", value: "" });
  const nextId = useRef(0);
  const launched = useRef<number | null>(null);

  useEffect(() => {
    if (launched.current === attempt) return;

    launched.current = attempt;
    let live = true;
    dispatch({ type: "read-begin" });
    void readMcpServers(actionsRef.current, agentId).then((outcome) => {
      if (live) dispatch({ type: "read-settle", outcome });
    });

    return () => {
      live = false;
    };
  }, [agentId, attempt]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  const openRow = useCallback((id: string | null) => {
    setEditing(id);
    setPending({ key: "", value: "" });
  }, []);

  const updateRow = useCallback(
    (id: string, patch: Partial<McpServerDraft>) => {
      dispatch({
        type: "draft",
        draft: state.draft.map((row) => (row.id === id ? { ...row, ...patch } : row)),
      });
    },
    [state.draft],
  );

  const removeRow = useCallback(
    (id: string) => {
      dispatch({
        type: "draft",
        draft: state.draft.filter((row) => row.id !== id),
      });
      if (editing === id) openRow(null);
    },
    [editing, openRow, state.draft],
  );

  const addRow = useCallback(() => {
    const row = emptyMcpServerDraft(`mcp-row-new-${nextId.current}`);
    nextId.current += 1;
    dispatch({ type: "draft", draft: [...state.draft, row] });
    openRow(row.id);
  }, [openRow, state.draft]);

  const addSecret = useCallback(
    (row: McpServerDraft) => {
      const key = pending.key.trim();

      if (key === "") return;

      const secret: McpSecretDraft = { key, value: pending.value };
      const pairs = row.transport === "stdio" ? row.env : row.headers;
      const next = [...pairs.filter((pair) => pair.key !== key), secret];
      updateRow(row.id, row.transport === "stdio" ? { env: next } : { headers: next });
      setPending({ key: "", value: "" });
    },
    [pending, updateRow],
  );

  const removeSecret = useCallback(
    (row: McpServerDraft, key: string) => {
      const pairs = row.transport === "stdio" ? row.env : row.headers;
      const next = pairs.filter((pair) => pair.key !== key);
      updateRow(row.id, row.transport === "stdio" ? { env: next } : { headers: next });
    },
    [updateRow],
  );

  const save = useCallback(() => {
    if (mcpSaveBlocker(state, actions.saveServers !== undefined) !== null) return;

    dispatch({ type: "save-begin" });
    void saveMcpServers(actions, {
      agentId,
      servers: mcpServersOfDraft(state.draft),
    }).then((outcome) => dispatch({ type: "save-settle", outcome }));
  }, [actions, agentId, state]);

  const reveal = useCallback(
    (row: McpServerDraft) => {
      if (state.revealed[row.id] !== undefined) {
        dispatch({ type: "reveal-clear", rowId: row.id });
        return;
      }

      dispatch({ type: "reveal-begin", rowId: row.id });
      void revealMcpSecrets(actions, agentId, row.name.trim()).then((outcome) => {
        dispatch({ type: "reveal-settle", rowId: row.id, outcome });
      });
    },
    [actions, agentId, state.revealed],
  );

  const blocker = mcpSaveBlocker(state, actions.saveServers !== undefined);
  const changed = mcpDraftChanged(state);
  const hint = blockerText(blocker, t);
  const canReveal = actions.revealSecrets !== undefined;

  return (
    <section
      className="hz-gap-panel"
      aria-labelledby={headingId}
      data-testid="settings-page-mcp-servers"
    >
      <header className="hz-gap-panel__header">
        <div>
          <h4 className="hz-gap-panel__heading" id={headingId}>
            {t("page.settings.mcp.title")}
          </h4>
          <p className="hz-gap-panel__description">{t("page.settings.mcp.description")}</p>
        </div>
      </header>

      {state.read.phase === "loading" || state.read.phase === "idle" ? (
        <div className="hz-gap-panel__state" data-testid="mcp-servers-loading">
          <p className="hz-gap-panel__working">{t("page.settings.mcp.loading")}</p>
        </div>
      ) : null}

      {state.read.phase === "failed" ? (
        <div className="hz-gap-panel__state" data-testid="mcp-servers-read-failed">
          <ErrorState
            title={t("page.settings.mcp.readFailed")}
            {...(state.read.failure?.detail == null ? {} : { detail: state.read.failure.detail })}
            onRetry={retry}
          />
        </div>
      ) : null}

      {state.read.phase === "ready" && state.stored !== null ? (
        <>
          {state.stored.length === 0 && state.draft.length === 0 ? (
            <div data-testid="mcp-servers-empty">
              <EmptyState
                title={t("page.settings.mcp.empty")}
                description={t("page.settings.mcp.emptyHint")}
                action={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={addRow}
                    data-testid="mcp-server-add"
                  >
                    {t("page.settings.mcp.add")}
                  </Button>
                }
              />
            </div>
          ) : (
            <>
              <ul
                className="hz-gap-panel__list"
                aria-label={t("page.settings.mcp.listLabel")}
                data-testid="mcp-servers-list"
              >
                {state.draft.map((row) => {
                  const revealed = state.revealed[row.id];
                  const revealedPairs: Readonly<Record<string, string>> = Object.fromEntries(
                    (revealed ?? []).map((pair) => [pair.key, pair.value]),
                  );
                  const pairs = row.transport === "stdio" ? row.env : row.headers;
                  const open = editing === row.id;

                  return (
                    <li
                      key={row.id}
                      className="hz-gap-panel__row"
                      data-testid={`mcp-server-row-${row.id}`}
                    >
                      <div className="hz-gap-panel__row-main">
                        <p className="hz-gap-panel__row-title">
                          {row.name.trim() === "" ? t("page.settings.mcp.unnamed") : row.name}
                          <span className="hz-gap-panel__tag">
                            {transportLabel(row.transport, t)}
                          </span>
                        </p>
                        <p className="hz-gap-panel__row-meta">{targetText(row)}</p>
                        <SecretValue pairs={pairs} revealed={revealedPairs} />
                        <div className="hz-gap-panel__row-actions">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => openRow(open ? null : row.id)}
                            data-testid={`mcp-server-edit-${row.id}`}
                          >
                            {open ? t("page.settings.mcp.done") : t("page.settings.mcp.edit")}
                          </Button>
                          {canReveal && pairs.length > 0 ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              loading={state.revealing === row.id}
                              onClick={() => reveal(row)}
                              data-testid={`mcp-server-reveal-${row.id}`}
                            >
                              {revealed === undefined
                                ? t("page.settings.mcp.reveal")
                                : t("page.settings.mcp.hide")}
                            </Button>
                          ) : null}
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => removeRow(row.id)}
                            data-testid={`mcp-server-remove-${row.id}`}
                          >
                            {t("page.settings.mcp.remove")}
                          </Button>
                        </div>
                      </div>

                      {open ? (
                        <div
                          className="hz-gap-panel__form"
                          data-testid={`mcp-server-form-${row.id}`}
                        >
                          <div className="hz-gap-panel__fields">
                            <label
                              className="hz-gap-panel__field"
                              htmlFor={`${fieldPrefix}-${row.id}-name`}
                            >
                              <span className="hz-gap-panel__field-label">
                                {t("page.settings.mcp.name")}
                              </span>
                              <Input
                                id={`${fieldPrefix}-${row.id}-name`}
                                value={row.name}
                                onChange={(name) => updateRow(row.id, { name })}
                              />
                            </label>
                            <label
                              className="hz-gap-panel__field"
                              htmlFor={`${fieldPrefix}-${row.id}-transport`}
                            >
                              <span className="hz-gap-panel__field-label">
                                {t("page.settings.mcp.transport")}
                              </span>
                              <select
                                id={`${fieldPrefix}-${row.id}-transport`}
                                value={row.transport}
                                onChange={(event) =>
                                  updateRow(row.id, {
                                    transport: event.target.value as McpServerDraft["transport"],
                                  })
                                }
                              >
                                <option value="stdio">{transportLabel("stdio", t)}</option>
                                <option value="http">{transportLabel("http", t)}</option>
                                <option value="sse">{transportLabel("sse", t)}</option>
                              </select>
                            </label>
                          </div>

                          {row.transport === "stdio" ? (
                            <div className="hz-gap-panel__fields">
                              <label
                                className="hz-gap-panel__field"
                                htmlFor={`${fieldPrefix}-${row.id}-command`}
                              >
                                <span className="hz-gap-panel__field-label">
                                  {t("page.settings.mcp.command")}
                                </span>
                                <Input
                                  id={`${fieldPrefix}-${row.id}-command`}
                                  value={row.command}
                                  onChange={(command) => updateRow(row.id, { command })}
                                />
                              </label>
                              <label
                                className="hz-gap-panel__field"
                                htmlFor={`${fieldPrefix}-${row.id}-args`}
                              >
                                <span className="hz-gap-panel__field-label">
                                  {t("page.settings.mcp.args")}
                                </span>
                                <Input
                                  id={`${fieldPrefix}-${row.id}-args`}
                                  value={row.argsText}
                                  onChange={(argsText) => updateRow(row.id, { argsText })}
                                />
                              </label>
                              <label
                                className="hz-gap-panel__field"
                                htmlFor={`${fieldPrefix}-${row.id}-cwd`}
                              >
                                <span className="hz-gap-panel__field-label">
                                  {t("page.settings.mcp.cwd")}
                                </span>
                                <Input
                                  id={`${fieldPrefix}-${row.id}-cwd`}
                                  value={row.cwd}
                                  onChange={(cwd) => updateRow(row.id, { cwd })}
                                />
                              </label>
                            </div>
                          ) : (
                            <label
                              className="hz-gap-panel__field"
                              htmlFor={`${fieldPrefix}-${row.id}-url`}
                            >
                              <span className="hz-gap-panel__field-label">
                                {t("page.settings.mcp.url")}
                              </span>
                              <Input
                                id={`${fieldPrefix}-${row.id}-url`}
                                value={row.url}
                                onChange={(url) => updateRow(row.id, { url })}
                              />
                            </label>
                          )}

                          <div className="hz-gap-panel__state">
                            <p className="hz-gap-panel__hint">
                              {t("page.settings.mcp.secretHint")}
                            </p>
                            {pairs.length === 0 ? null : (
                              <ul className="hz-gap-panel__list">
                                {pairs.map((pair) => (
                                  <li key={pair.key} className="hz-gap-panel__scope-item">
                                    <span className="hz-gap-panel__scope-term">{pair.key}</span>
                                    <span className="hz-gap-panel__tag">{MCP_SECRET_MASK}</span>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => removeSecret(row, pair.key)}
                                      data-testid={`mcp-secret-remove-${row.id}-${pair.key}`}
                                    >
                                      {t("page.settings.mcp.secretRemove")}
                                    </Button>
                                  </li>
                                ))}
                              </ul>
                            )}
                            <div className="hz-gap-panel__fields">
                              <label
                                className="hz-gap-panel__field"
                                htmlFor={`${fieldPrefix}-${row.id}-secret-key`}
                              >
                                <span className="hz-gap-panel__field-label">
                                  {t("page.settings.mcp.secretKey")}
                                </span>
                                <Input
                                  id={`${fieldPrefix}-${row.id}-secret-key`}
                                  value={pending.key}
                                  onChange={(key) => setPending((current) => ({ ...current, key }))}
                                />
                              </label>
                              <label
                                className="hz-gap-panel__field"
                                htmlFor={`${fieldPrefix}-${row.id}-secret-value`}
                              >
                                <span className="hz-gap-panel__field-label">
                                  {t("page.settings.mcp.secretValue")}
                                </span>
                                <Input
                                  id={`${fieldPrefix}-${row.id}-secret-value`}
                                  type="password"
                                  autoComplete="off"
                                  value={pending.value}
                                  onChange={(value) =>
                                    setPending((current) => ({ ...current, value }))
                                  }
                                />
                              </label>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => addSecret(row)}
                                data-testid={`mcp-secret-add-${row.id}`}
                              >
                                {t("page.settings.mcp.secretAdd")}
                              </Button>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>

              <div className="hz-gap-panel__row-actions">
                <Button variant="secondary" size="sm" onClick={addRow} data-testid="mcp-server-add">
                  {t("page.settings.mcp.add")}
                </Button>
              </div>
            </>
          )}

          {state.revealFailure === null ? null : (
            <RevealFailure detail={state.revealFailure.detail} />
          )}

          {state.write.kind === "confirmed" ? (
            <p className="hz-gap-panel__working" role="status" data-testid="mcp-servers-saved">
              {t("page.settings.mcp.saved")}
            </p>
          ) : null}

          {state.write.kind === "failed" ? (
            <p
              className="hz-gap-panel__notice hz-gap-panel__notice--danger"
              role="alert"
              data-testid="mcp-servers-save-failed"
            >
              {t("page.settings.mcp.saveFailed")}
              {state.write.failure.detail === null ? null : ` ${state.write.failure.detail}`}
            </p>
          ) : null}

          {state.write.kind === "confirmed" && state.stored !== null ? (
            <div className="hz-gap-panel__state" data-testid="mcp-servers-readback">
              <p className="hz-gap-panel__row-title">{t("page.settings.mcp.readback")}</p>
              {state.stored.length === 0 ? (
                <p className="hz-gap-panel__hint">{t("page.settings.mcp.readbackEmpty")}</p>
              ) : (
                <ul className="hz-gap-panel__list">
                  {state.stored.map((server) => (
                    <li key={server.name} className="hz-gap-panel__scope-item">
                      <span className="hz-gap-panel__scope-term">{server.name}</span>
                      <span className="hz-gap-panel__tag">
                        {transportLabel(server.transport, t)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <div className="hz-gap-panel__row-actions">
            <Button
              size="sm"
              onClick={save}
              disabled={blocker !== null}
              loading={state.write.kind === "saving"}
              data-testid="mcp-server-save"
            >
              {state.write.kind === "saving"
                ? t("page.settings.mcp.saving")
                : t("page.settings.mcp.save")}
            </Button>
            {changed ? (
              <span className="hz-gap-panel__hint" data-testid="mcp-servers-unsaved">
                {t("page.settings.mcp.unsaved")}
              </span>
            ) : null}
          </div>
          {hint === null ? null : (
            <p className="hz-gap-panel__hint" data-testid="mcp-servers-save-blocked">
              {hint}
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}

/**
 * Draw the MCP servers section.
 *
 * @param props the agent and the host's verbs
 * @returns the section, or the unavailable state when the host supplies no verbs
 */
export function McpServersSection({ agentId, actions }: McpServersSectionProps): ReactElement {
  if (actions === undefined) return <UnavailableSection />;

  return <McpServersEditor key={agentId} agentId={agentId} actions={actions} />;
}

/** The section's own layer name, for diagnostics. */
export const MCP_SERVERS_SECTION_LAYER = "page/settings/mcp-servers-section" as const;

/** Re-exported so a host can type the reveal answer from one module. */
export type { McpVisibleSecret };
