/**
 * The settings body: the provider, model and agent sections the first-run body
 * also owns, plus the session section, which is the part that is mostly read.
 *
 * ## The three zones of this page, and why they are drawn differently
 *
 * - **Stored configuration** -- a provider row, a model handle, an agent name.
 *   These are facts about files the engine wrote. They are drawn as stored and
 *   never upgraded to "working": a stored key may have expired and a stored
 *   handle may name a model the provider retired, and only the host can run the
 *   deep check that would tell.
 * - **The confirmed session reading** -- the permission mode, the rules, the
 *   working directory, the toolset. These come from one authoritative status
 *   frame for one `(agent, conversation)`, and the state machine above this
 *   component drops any answer that does not name the pair on screen.
 * - **What the reader typed** -- a directory, a toolset choice, a tier, an agent
 *   name. These live in this component and are sent only by the control that owns
 *   them.
 *
 * ## Rules read only, three writes gated by the engine
 *
 * The permission rules are drawn and never offered: they are decided by approvals,
 * and this surface has no business competing with the run that answers them. The
 * tier, the directory and the toolset are writable because the engine accepts them
 * per session and answers with a re-read, so this page can tell "applied" from
 * "accepted and unconfirmed".
 *
 * The tier carries one gate the other two do not: the engine reports whether it
 * would accept a change (`permissionModeLock`), and only `unlocked` draws a
 * control. A pinned tier - a run with nobody to answer an approval - is drawn as
 * the tier in force with the read-only sentence, never as a switch the page then
 * discovers it cannot throw. Choosing the allow-everything tier also asks for a
 * second, explicit confirmation every time, because that is the one write that
 * removes every later prompt and nothing in the product unsays it.
 *
 * ## Refusing to draw what is not known
 *
 * A rule list this build could not read is not "no rules", and a toolset
 * catalogue the engine did not report is not "no toolsets". Both have their own
 * sentence. An absent reading is neither: nothing has been read yet, and the
 * section says so rather than asserting a permission fact it does not hold.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { AgentSection } from "./agent-section.js";
import { AllowAllNotice } from "./allow-all-notice.js";
import { FailureDetail, failureDetailProps } from "./failure-detail.js";
import { failureSentence } from "./failure-copy.js";
import { ProviderSection, type ProviderPresentation } from "./provider-section.js";
import { PermissionModeControl } from "./permission-mode-control.js";
import { modeEditorOffered } from "./mode-editor-state.js";
import { Button } from "../../components/Button.js";
import { EmptyState } from "../../components/EmptyState.js";
import { ErrorState } from "../../components/ErrorState.js";
import { Input } from "../../components/Input.js";
import { useT } from "../../i18n/index.js";

import type {
  AgentRow,
  ModelEntry,
  ProviderRow,
  RuleList,
  SessionScope,
  SettingsFailure,
  SettingsMainActions,
  SettingsMainCopy,
  Settled,
  ToolsetList,
} from "./contract.js";
import { type Section } from "./first-run.js";
import {
  beginWrite,
  cwdWriteRequest,
  initialSessionState,
  modeWriteRequest,
  readRequest,
  selectScope,
  settleRead,
  settleWrite,
  toolsetWriteRequest,
  type SessionSettingsState,
} from "./session-state.js";
import { ensureSettingsMainStyles } from "./styles.js";

/** Props of {@link SettingsBody}. */
export interface SettingsBodyProps {
  /** The specific section requested by desktop navigation. */
  readonly view?: "providers" | "agents" | "session";
  /** The host's narrow actions. */
  readonly actions: SettingsMainActions;
  /** The injected wording. */
  readonly copy: SettingsMainCopy;
  /**
   * The pair whose session settings are shown.
   *
   * A host that has not bound a runtime passes `null`; the session section then
   * says nothing has been read rather than asking about a scope it cannot name.
   */
  readonly scope: SessionScope | null;
  /**
   * The connection generation, owned by the host.
   *
   * The page compares it rather than inventing one: only the connection owner
   * knows when a boundary was crossed, and a page that counted its own would
   * disagree with the host after a reconnect.
   */
  readonly generation: number;
  /**
   * How the provider section presents the providers a reader can connect.
   *
   * Omitted means `forms`, the presentation this body has always drawn: one
   * credential form per connectable provider, all open. `compact` draws one
   * disclosure row per provider and opens a single form at a time. The choice
   * belongs to the host; nothing else about the provider section changes with it.
   */
  readonly providerPresentation?: ProviderPresentation;
}

/**
 * Fold a rejected read into a settled failure.
 *
 * An injected action is a network hop on the other side of a seam, so a rejection
 * there is an ordinary outcome. Without this, one rejected promise would leave every
 * section in `loading` for as long as the panel is open.
 *
 * @param promise the action's promise
 * @returns the same result, or a read failure
 */
async function settledRead<T>(promise: Promise<Settled<T>>): Promise<Settled<T>> {
  try {
    return await promise;
  } catch {
    return { ok: false, failure: { phase: "read", detail: null } };
  }
}

/**
 * Turn one settled read into the section the components draw.
 *
 * @param result the settled read
 * @returns a ready or failed section
 */
function sectionOf<T>(result: Settled<T>): Section<T> {
  return result.ok
    ? { state: "ready", value: result.value }
    : { state: "failed", failure: result.failure };
}

/**
 * The rule list, as three separate answers.
 *
 * A listed-but-empty list is drawn as "no rules", an unreadable one as its own
 * sentence, and a list that was never read is not drawn at all. Collapsing the
 * second into the first would tell a reader their permissions are clear when the
 * build simply could not parse them.
 *
 * @param props the reading and the wording
 * @returns the list element
 */
function RuleList({
  rules,
  copy,
}: {
  readonly rules: RuleList;
  readonly copy: SettingsMainCopy;
}): ReactElement {
  switch (rules.state) {
    case "none":
      return (
        <p className="hz-settings-main__status" data-testid="settings-main-rules-none">
          {copy.rulesNone}
        </p>
      );
    case "unreadable":
      return (
        <p
          className="hz-settings-main__status"
          data-tone="warning"
          data-testid="settings-main-rules-unreadable"
        >
          {copy.rulesUnreadable}
        </p>
      );
    case "listed":
      return (
        <ul className="hz-settings-main__rules" data-testid="settings-main-rules">
          {rules.rules.map((rule, index) => (
            <li
              className="hz-settings-main__rule"
              key={`${rule.scope}:${rule.type}:${String(index)}`}
            >
              <span className="hz-settings-main__rule-scope">{`${rule.scope}/${rule.type}`}</span>{" "}
              {rule.rule}
            </li>
          ))}
        </ul>
      );
  }
}

/**
 * The session section: one scope's confirmed settings, with the two writable
 * fields and the two read-only ones.
 */
function SessionSection({
  scope,
  generation,
  actions,
  copy,
}: {
  readonly scope: SessionScope | null;
  readonly generation: number;
  readonly actions: SettingsMainActions;
  readonly copy: SettingsMainCopy;
}): ReactElement {
  const t = useT();
  const cwdId = useId();
  const [state, setState] = useState<SessionSettingsState>(() => initialSessionState());
  const [cwdDraft, setCwdDraft] = useState("");
  // Which field's write was accepted and still shows its previous value.
  const [kept, setKept] = useState<"cwd" | "toolset" | "mode" | null>(null);

  // The generation and scope a request must be stamped with are read from here
  // rather than from the render's closure: an event handler can run after a
  // render that has already moved the section to another pair, and stamping a
  // write with the pair the reader was looking at a keystroke ago would address
  // the wrong conversation.
  const stateRef = useRef(state);
  stateRef.current = state;

  /** Replace the state in one place, so the ref cannot fall behind it. */
  const commit = useCallback((next: SessionSettingsState): void => {
    stateRef.current = next;
    setState(next);
  }, []);

  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const refresh = useCallback(() => {
    const ticket = readRequest(stateRef.current);

    if (ticket === null) return;

    commit({ ...stateRef.current, load: "loading", failure: null });

    void (async () => {
      const result = await actionsRef.current.readSession(ticket.request);
      commit(settleRead(stateRef.current, ticket, result));
    })();
  }, [commit]);

  // A scope change (or a reconnect, which bumps the generation) discards the
  // confirmed reading and asks again. The read is started here rather than inside
  // the state updater because an updater must stay pure: React may call it twice,
  // and a doubled read would be a doubled request on the wire.
  useEffect(() => {
    const next = selectScope(stateRef.current, scope, generation);

    if (next === stateRef.current) return;

    stateRef.current = { ...next, load: "loading", failure: null };
    setState(stateRef.current);

    const ticket = readRequest(stateRef.current);

    if (ticket === null) return;

    void (async () => {
      const result = await actionsRef.current.readSession(ticket.request);
      commit(settleRead(stateRef.current, ticket, result));
    })();
  }, [commit, generation, scope]);

  const reading = state.reading;
  const cwdValue = reading?.cwd ?? null;

  const applyCwd = useCallback(() => {
    commit(beginWrite(stateRef.current, "cwd"));

    const ticket = cwdWriteRequest(stateRef.current, cwdDraft.trim());

    if (ticket === null) {
      commit({ ...stateRef.current, pending: "none" });
      return;
    }

    void (async () => {
      const result = await actionsRef.current.writeCwd(ticket.request);
      commit(settleWrite(stateRef.current, ticket, "cwd", result));

      // The engine may accept a directory change and still keep the old one; the
      // re-read is the only evidence, so the panel compares and says so instead of
      // leaving the field looking as though it did nothing.
      setKept(result.ok && (result.value.cwd ?? null) !== ticket.request.cwd ? "cwd" : null);

      // A confirmed write means the engine re-read the directory; clearing the
      // typed value makes the row show the value in force instead of the one that
      // was asked for. A refused or unconfirmed write keeps the text so a retry
      // is one click away.
      if (result.ok) setCwdDraft("");
    })();
  }, [commit, cwdDraft]);

  // Incremented whenever a toolset write settles, so the control drops its
  // optimistic pick and shows the value the engine re-read. Without this a kept
  // choice would stay selected and the panel would claim a toolset that is not in
  // force.
  const [toolsetSettles, setToolsetSettles] = useState(0);

  // The same token for the tier control: a kept or refused tier must drop the
  // reader's pick, or the selected row would name a level the session is not on.
  const [modeSettles, setModeSettles] = useState(0);

  const applyMode = useCallback(
    (mode: string) => {
      const write = actionsRef.current.writePermissionMode;

      // No verb, no write: a host built before this one keeps the row read only.
      if (write === undefined) return;

      commit(beginWrite(stateRef.current, "mode"));

      const ticket = modeWriteRequest(stateRef.current, mode);

      if (ticket === null) {
        commit({ ...stateRef.current, pending: "none" });
        return;
      }

      void (async () => {
        const result = await write(ticket.request);
        commit(settleWrite(stateRef.current, ticket, "mode", result));
        setModeSettles((current) => current + 1);
        // The engine may accept the command and still report another tier - a run
        // that pinned the session between the read and the click does exactly
        // that - so the panel compares the re-read and says so rather than leaving
        // the control looking as though the click did nothing.
        setKept(
          result.ok && (result.value.permissionMode ?? null) !== ticket.request.mode
            ? "mode"
            : null,
        );
      })();
    },
    [commit],
  );

  const applyToolset = useCallback(
    (preference: string) => {
      commit(beginWrite(stateRef.current, "toolset"));

      const ticket = toolsetWriteRequest(stateRef.current, preference);

      if (ticket === null) {
        commit({ ...stateRef.current, pending: "none" });
        return;
      }

      void (async () => {
        const result = await actionsRef.current.writeToolset(ticket.request);
        commit(settleWrite(stateRef.current, ticket, "toolset", result));
        setToolsetSettles((current) => current + 1);
        setKept(
          result.ok && (result.value.toolsetPreference ?? null) !== ticket.request.preference
            ? "toolset"
            : null,
        );
      })();
    },
    [commit],
  );

  if (scope === null) {
    return (
      <section className="hz-settings-main__section" data-testid="settings-main-session">
        <h3 className="hz-settings-main__section-title">{copy.sessionTitle}</h3>
        <EmptyState title={copy.scopeLabel} />
      </section>
    );
  }

  return (
    <section className="hz-settings-main__section" data-testid="settings-main-session">
      <h3 className="hz-settings-main__section-title">{copy.sessionTitle}</h3>

      <div className="hz-settings-main__row">
        <span className="hz-settings-main__label">{copy.scopeLabel}</span>
        <span className="hz-settings-main__value" data-testid="settings-main-scope">
          {`${scope.agentId} / ${scope.conversationId}`}
        </span>
      </div>

      {state.load === "failed" && state.failure !== null ? (
        <ErrorState
          title={failureSentence(state.failure, copy)}
          {...failureDetailProps(state.failure, t)}
          onRetry={refresh}
        />
      ) : null}

      {state.load === "loading" ? (
        <p className="hz-settings-main__status">{t("common.state.loading")}</p>
      ) : null}

      {state.discarded === null ? null : (
        <p
          className="hz-settings-main__status"
          data-tone="warning"
          data-testid="settings-main-stale"
        >
          {copy.staleDiscarded}
        </p>
      )}

      {kept === null ? null : (
        <p
          className="hz-settings-main__status"
          data-tone="warning"
          data-testid="settings-main-kept"
        >
          {copy.applyKept}
        </p>
      )}

      {state.unconfirmed === null ? null : (
        <p
          className="hz-settings-main__status"
          data-tone="warning"
          data-testid="settings-main-unconfirmed"
        >
          {copy.effectUnconfirmed}
        </p>
      )}

      {reading === null ? null : (
        <>
          <AllowAllNotice
            key={scope.agentId}
            agentId={scope.agentId}
            permissionMode={reading.permissionMode}
            actions={actions}
            copy={copy}
          />

          <div className="hz-settings-main__row">
            <span className="hz-settings-main__label">{copy.permissionModeLabel}</span>
            <div className="hz-settings-main__value">
              <p className="hz-settings-main__value" data-testid="settings-main-permission-mode">
                {reading.permissionMode ?? copy.permissionModeUnknown}
              </p>

              {/* The control is offered only when the engine reported that this
                  session's tier may change, and only when the host supplied the
                  sentences a write needs. Both are gates rather than defaults: a
                  missing lock and a missing warning each keep the row read only. */}
              {copy.permissionModeEditor === undefined ||
              actions.writePermissionMode === undefined ? null : (
                <PermissionModeControl
                  key={`${scope.agentId}/${scope.conversationId}/${String(generation)}`}
                  confirmed={reading.permissionMode}
                  lock={reading.permissionModeLock ?? "unreported"}
                  busy={state.pending !== "none"}
                  resetToken={modeSettles}
                  copy={copy}
                  editor={copy.permissionModeEditor}
                  onApply={applyMode}
                />
              )}

              {modeEditorOffered(reading.permissionModeLock ?? "unreported") &&
              copy.permissionModeEditor !== undefined &&
              actions.writePermissionMode !== undefined ? null : (
                <p className="hz-settings-main__hint" data-testid="settings-main-mode-readonly">
                  {copy.permissionReadOnly}
                </p>
              )}
            </div>
          </div>

          {/* Two separate statements, and neither claims to know why the level is
              what it is: this body never reads whether a run is in flight. */}
          <p className="hz-settings-main__hint" data-testid="settings-main-mode-scope">
            {copy.permissionScopeNote}
          </p>

          <div className="hz-settings-main__row">
            <span className="hz-settings-main__label">{copy.rulesLabel}</span>
            <RuleList rules={reading.rules} copy={copy} />
          </div>

          <div className="hz-settings-main__row">
            <span className="hz-settings-main__label">
              <label htmlFor={cwdId}>{copy.cwdLabel}</label>
            </span>
            <div className="hz-settings-main__value">
              <p className="hz-settings-main__value" data-testid="settings-main-cwd">
                {cwdValue ?? <span className="hz-settings-main__value--absent">—</span>}
              </p>
              <div className="hz-settings-main__controls">
                <div className="hz-settings-main__field">
                  <Input
                    id={cwdId}
                    value={cwdDraft}
                    disabled={state.pending !== "none"}
                    onChange={setCwdDraft}
                  />
                </div>
                <Button
                  variant="secondary"
                  disabled={cwdDraft.trim() === "" || state.pending !== "none"}
                  loading={state.pending === "cwd"}
                  onClick={() => void applyCwd()}
                >
                  {state.pending === "cwd" ? copy.cwdApplying : copy.cwdApply}
                </Button>
              </div>
            </div>
          </div>

          <div className="hz-settings-main__row">
            <span className="hz-settings-main__label">{copy.toolsetLabel}</span>
            <div className="hz-settings-main__value">
              <ToolsetControl
                toolsets={reading.toolsets}
                preference={reading.toolsetPreference}
                pending={state.pending === "toolset"}
                disabled={state.pending !== "none"}
                resetToken={toolsetSettles}
                copy={copy}
                onApply={applyToolset}
              />
            </div>
          </div>
        </>
      )}

      {state.failure !== null && state.load !== "failed" ? (
        <>
          <p className="hz-settings-main__status" data-tone="danger" role="alert">
            {failureSentence(state.failure, copy)}
          </p>
          <FailureDetail failure={state.failure} />
        </>
      ) : null}
    </section>
  );
}

/**
 * The toolset control: the closed list the engine offered, with an explicit
 * apply.
 *
 * A closed list, not a free-form field: the engine drops an id outside its own
 * catalogue without answering at all, so a value this page never saw could never
 * be confirmed by anything. The list is drawn as radios rather than as a dropdown
 * because it is short and the current value has to stay visible next to the one
 * about to be chosen; a popup would hide the value it is being compared with.
 *
 * A catalogue that was absent or unreadable draws its own sentence and no
 * control at all -- neither is "it offers none".
 */
function ToolsetControl({
  toolsets,
  preference,
  pending,
  disabled,
  resetToken,
  copy,
  onApply,
}: {
  readonly toolsets: ToolsetList;
  readonly preference: string | null;
  readonly pending: boolean;
  readonly disabled: boolean;
  /** Changes when a write settles, which drops the optimistic pick. */
  readonly resetToken: number;
  readonly copy: SettingsMainCopy;
  readonly onApply: (preference: string) => void;
}): ReactElement {
  const [draft, setDraft] = useState<string | null>(null);

  // The draft is discarded when a write settles (and whenever the authoritative
  // preference changes), so the selected radio always names a value in force.
  useEffect(() => {
    setDraft(null);
  }, [preference, resetToken]);

  if (toolsets.state === "absent") {
    return (
      <p className="hz-settings-main__status" data-testid="settings-main-toolset-absent">
        {copy.toolsetAbsent}
      </p>
    );
  }

  if (toolsets.state === "unreadable") {
    return (
      <p
        className="hz-settings-main__status"
        data-tone="warning"
        data-testid="settings-main-toolset-unreadable"
      >
        {copy.toolsetUnreadable}
      </p>
    );
  }

  const selected = draft ?? preference;
  const changed = draft !== null && draft !== preference;

  return (
    <div>
      <ul className="hz-settings-main__list" data-testid="settings-main-toolsets">
        {toolsets.choices.map((choice) => (
          <li className="hz-settings-main__choice" key={choice.id}>
            <label>
              <input
                type="radio"
                name="settings-main-toolset"
                value={choice.id}
                checked={selected === choice.id}
                disabled={disabled}
                onChange={() => {
                  setDraft(choice.id);
                }}
              />{" "}
              {choice.label}
            </label>
            <span className="hz-settings-main__choice-handle">{choice.id}</span>
          </li>
        ))}
      </ul>

      <div className="hz-settings-main__controls">
        <Button
          variant="secondary"
          disabled={!changed || disabled}
          loading={pending}
          onClick={() => {
            if (draft !== null) onApply(draft);
          }}
        >
          {pending ? copy.toolsetApplying : copy.toolsetApply}
        </Button>
      </div>
    </div>
  );
}

/**
 * The settings body.
 *
 * ## Why the stored sections resync on the generation
 *
 * Providers, models and agents are properties of one home and one engine
 * connection. When the host reports a new generation -- a home switch, a restart,
 * a reconnect -- what this body read before is a description of somewhere else. So
 * the three reads run again, and an answer stamped with an older generation is
 * dropped instead of painted: without that, the slowest read of the old connection
 * would arrive after the new one and quietly replace it.
 *
 * They do not wait for each other, though. Each read settles on its own once its own
 * guard passes: a shared barrier looked tidy, but it kept the provider rows in
 * "loading" for as long as a model catalogue took to come back over the network,
 * which is exactly the moment a reader wants to disconnect or reconnect. The
 * generation guard is what keeps the panel consistent -- an answer for the old home
 * is dropped whether or not the other two have arrived -- so nothing is gained by
 * making them share a lock.
 *
 * @param props the injected actions, wording and session pair
 * @returns the body
 */
export function SettingsBody({
  actions,
  copy,
  scope,
  generation,
  providerPresentation,
  view,
}: SettingsBodyProps): ReactElement {
  ensureSettingsMainStyles();

  const [providers, setProviders] = useState<Section<readonly ProviderRow[]>>({ state: "idle" });
  const [models, setModels] = useState<Section<readonly ModelEntry[]>>({ state: "idle" });
  const [agents, setAgents] = useState<Section<readonly AgentRow[]>>({ state: "idle" });

  // Kept in a ref so an inline action object cannot re-trigger the reads on every
  // render. See the same note in the first-run body.
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  // The generation the screen is on. Every answer is compared against it, so an
  // answer for a connection that no longer exists cannot land.
  const generationRef = useRef(generation);
  generationRef.current = generation;

  // Which model catalogue is current. A connect or a disconnect starts a fresh
  // read, and only the newest one may paint: the read it overtook describes a
  // connection that no longer exists.
  const modelsTicket = useRef(0);

  // Whether this body orders provider answers at all.
  //
  // Only the compact list does: it is the presentation that keeps a single mutation
  // in flight, so an accepted write there is newer than a provider read already
  // travelling and that read is dropped. The default presentation keeps the rule it
  // has always used -- a read paints unless its mount or its generation is gone --
  // and a write's catalogue is drawn exactly when it lands, in arrival order.
  const orderProviderWrites = useRef(
    providerPresentation !== undefined && providerPresentation !== "forms",
  );
  orderProviderWrites.current =
    providerPresentation !== undefined && providerPresentation !== "forms";

  // The newest provider reading asked for, used only when the ordering above is on.
  const providersTicket = useRef(0);

  // Whether this body is still mounted. A read that answers after the panel closed
  // must not call a state setter, and unlike the generation this cannot be inferred
  // from the props: the last generation a closed body saw is still its last.
  const liveRef = useRef(true);

  /**
   * Read the model catalogue again.
   *
   * The catalogue belongs to the connection: connecting a provider can list models
   * that were not there, and disconnecting one can remove them. Agents do not depend
   * on it and are not re-read here -- a connect does not change what agents exist,
   * and re-reading them would throw away the reader's selection for no reason.
   *
   * This is the only model read in the body. The catalogue resync calls it too, so
   * one rule decides which answer may paint instead of two copies of that rule.
   *
   * @param expected the generation the caller is reading for
   */
  const refreshModels = useCallback((expected: number = generationRef.current): void => {
    const ticket = modelsTicket.current + 1;
    modelsTicket.current = ticket;

    setModels({ state: "loading" });

    void (async () => {
      const result = await settledRead(actionsRef.current.readModels());

      // Any answer produced for a body that is gone, a home that was replaced, or a
      // newer read is dropped. The three guards are the same on every read here.
      if (!liveRef.current) return;
      if (modelsTicket.current !== ticket) return;
      if (generationRef.current !== expected) return;

      setModels(sectionOf(result));
    })();
  }, []);

  const readStored = useCallback(
    (expected: number): void => {
      if (!liveRef.current || generationRef.current !== expected) return;
      const loading = { state: "loading" } as const;

      if (view === undefined || view === "providers") {
        setProviders(loading);
        const providerTicket = orderProviderWrites.current ? ++providersTicket.current : null;
        void (async () => {
          const result = await settledRead(actionsRef.current.readProviders());
          if (!liveRef.current || generationRef.current !== expected) return;
          if (providerTicket !== null && providersTicket.current !== providerTicket) return;
          setProviders(sectionOf(result));
        })();
      }

      if (view === undefined || view === "agents") {
        setAgents(loading);
        void (async () => {
          const result = await settledRead(actionsRef.current.readAgents());
          if (!liveRef.current || generationRef.current !== expected) return;
          setAgents(sectionOf(result));
        })();
        refreshModels(expected);
      }
    },
    [refreshModels, view],
  );

  useEffect(() => {
    liveRef.current = true;
    readStored(generation);

    return () => {
      liveRef.current = false;
      // Invalidate a model read still travelling: its ticket would otherwise still be
      // the newest one, and it would paint into a body that is gone.
      modelsTicket.current += 1;
    };
  }, [generation, readStored]);

  return (
    <div className="hz-settings-main" data-testid="settings-main">
      {view === undefined ? (
        <h2 className="hz-settings-main__title">{copy.settingsTitle}</h2>
      ) : null}

      {view === undefined || view === "providers" ? (
        <ProviderSection
          providers={providers}
          actions={actions}
          copy={copy}
          presentation={providerPresentation ?? "forms"}
          onRows={(rows) => {
            // A write accepted by the compact list is newer than any provider read
            // already travelling. The default presentation lets that read land, as it
            // always has.
            if (orderProviderWrites.current) providersTicket.current += 1;
            setProviders({ state: "ready", value: rows });
            // A different stored connection can list a different catalogue.
            if (view === undefined) refreshModels();
          }}
          onRetry={() => {
            readStored(generationRef.current);
          }}
        />
      ) : null}

      {view === undefined || view === "agents" ? (
        <AgentSection
          models={models}
          agents={agents}
          actions={actions}
          copy={copy}
          compact={view === "agents"}
          onRetryModels={() => {
            refreshModels();
          }}
          onRetryAgents={() => {
            readStored(generationRef.current);
          }}
        />
      ) : null}

      {view === undefined || view === "session" ? (
        <SessionSection scope={scope} generation={generation} actions={actions} copy={copy} />
      ) : null}
    </div>
  );
}
