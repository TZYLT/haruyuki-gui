/**
 * The settings panel's host half: the native home actions a document can ask for.
 *
 * Why this is a link rather than a second panel host
 *   The editor already owns one `WebviewPanel` per page instance, its document,
 *   its policy and its view-state flags (`./panel.ts`). A settings panel is one
 *   more page in that same strip; giving it a second host would be a second
 *   `vscode` composition root, two panel maps and two ownership rules for one
 *   tab. This module therefore answers only the messages that are specific to
 *   the settings page; everything about the tab stays where it already is.
 *
 * Why the host performs the picker and the confirmation
 *   A webview cannot open a native directory dialog, and it must not be able to
 *   name a directory the user never saw. The request is therefore "choose", not
 *   a path: the extension host opens `showOpenDialog`, the extension host asks
 *   the user to confirm the directory, and only then does this module call
 *   {@link SettingsPanelActions.selectHome}. Declining the dialog or the
 *   confirmation answers `cancelled` and calls nothing, so the current home and
 *   its sessions are untouched.
 *
 * Why every message is bounded and refused rather than repaired
 *   The document is untrusted input. A malformed request is dropped with one
 *   log line, a malformed answer is never posted, and every sentence posted back
 *   is a fixed string or the child's already-redacted failure detail. The
 *   shared reader in `../shared/settings-panel.ts` is the only place a message
 *   shape is decided.
 */

import type { HomeDiscovery } from "@haruyuki/core/engine";
import type { AutostartActions } from "@haruyuki/ui";

import {
  autostartActions,
  isAutostartSettingsAction,
  runAutostartSettingsAction,
  AUTOSTART_UNAVAILABLE_SENTENCE,
} from "./autostart-actions.js";
import type { HomeSelectionOutcome } from "./controller-contract.js";
import {
  isCompactionSettingsAction,
  runCompactionSettingsAction,
  type CompactionSettingsVerbs,
} from "./compaction-settings-dispatch.js";
import type { PanelLink } from "./panel.js";
import type { ShellLog } from "./log.js";
import { answerHooksConfirmation, type HooksSaveConfirmer } from "./settings-hooks-confirm.js";
import { spaceResetConsentOf, type SpaceResetConfirmer } from "./settings-space-reset-confirm.js";
import { settingsHomeOutcomeOf, settingsHomeStateOf } from "./settings-home-view.js";
import {
  HOOKS_CONFIRM_SETTINGS_ACTION,
  isGenerationScopedSettingsAction,
  isNativeSettingKey,
  readSettingsPanelMessage,
  readSettingsPanelRequest,
  SETTINGS_PANEL_MAX_ID,
  SETTINGS_PANEL_MAX_MESSAGE,
  type SettingsActionName,
  type SettingsContextMessage,
  type SettingsNativeSettingKey,
  type SettingsPanelMessage,
} from "../shared/settings-panel.js";

/** The two controller verbs a home action needs. */
export interface SettingsPanelActions {
  /** Observe the active home and its candidates. Never changes or starts one. */
  inspectHomes(pickedHome?: string): Promise<HomeDiscovery>;
  /** Try one confirmed home and report which home is active afterwards. */
  selectHome(home: string): Promise<HomeSelectionOutcome>;
}

/**
 * The engine side of the settings page, as the link sees it.
 *
 * The action host itself lives in the core child; this port only carries one
 * text request in and one answer out. A host without the port (a test, or a
 * build before the child is ready) refuses actions rather than opening a page
 * of controls that cannot do anything.
 */
export interface SettingsPanelBackend {
  /** Carry one action request text to the child. `false` means it did not go. */
  request(payload: string): boolean;
  /** Observe the child's answers; returns an idempotent unsubscribe. */
  onReply(listener: (message: SettingsPanelMessage) => void): () => void;
  /**
   * Resolve once the child is ready to answer, or `false` when this start failed.
   *
   * A settings document mounts before the engine finishes starting. Its first
   * reads must wait for that start instead of racing it and painting a failure
   * for a boot that was still in progress.
   */
  ready(): Promise<boolean>;
  /** The pair the page draws and the generation its actions are tagged with. */
  context(): {
    readonly scope: { readonly agentId: string; readonly conversationId: string } | null;
    readonly generation: number;
  };
  /**
   * Tell the document when the verified pair or connection generation moved.
   *
   * A settings page can stay open across a home change or a child restart. It
   * needs the new context immediately, not only when it happens to send the
   * next action.
   */
  onContextChange?(listener: () => void): () => void;
  /** Hand one explicit agent to the ordinary conversation composer. */
  openComposer(agentId: string): void;
  /**
   * Whether a conversation may open now.
   *
   * False while a home transition owns the core: `open` would drop the request,
   * so the page must hear a refusal instead of a success result.
   */
  conversationAvailable?(): boolean;
  /** The engine home a create request is being sent for. */
  currentHome?(): string;
  /**
   * The live engine home and connection generation, when one is connected.
   *
   * Read from the host's own runtime, not from the document and not from a
   * cached value: the compaction section stamps its requests with this pair, and
   * a cached one would let a page write settings in a home it is not looking at.
   * `null` means no engine is connected and the section must not be offered.
   */
  compactionScope?(): { readonly home: string; readonly generation: number } | null;
  /**
   * Persist a first-tier marker before the created agent's id reaches the page.
   *
   * The home is the one captured when the create was sent, so a home switch
   * while its reply is in flight cannot re-home the marker.
   */
  createdAgent?(agentId: string, home?: string): Promise<boolean>;
  /**
   * Whether this agent still has an unverified first-tier marker.
   *
   * While true the settings surface must not write a permission mode: a later
   * bind would state the safe tier again and overwrite the reader's choice.
   */
  permissionModeLocked?(agentId: string): Promise<boolean>;
}

/**
 * The persisted allow-everything acknowledgement for one bound agent.
 *
 * The child's in-memory set is lost on every child start and every editor
 * reload, which turns a notice the reader already dismissed into a new warning.
 * This store lives in the host's preference file, and the link validates the
 * agent against the host-confirmed scope before reading or writing it.
 */
export interface SettingsNoticeStore {
  read(agentId: string): Promise<"open" | "dismissed">;
  dismiss(agentId: string): Promise<"open" | "dismissed">;
}

/** Everything the settings link needs, all injected. */
export interface SettingsPanelDeps {
  /** The shell's home queries. */
  readonly actions: SettingsPanelActions;
  /** The engine actions, when this build has them. */
  readonly settings?: SettingsPanelBackend;
  /**
   * The compaction verbs, when this build carries the section.
   *
   * They run in this process because they read the workspace runtime's own home
   * and generation; the rest of the page's engine actions travel to the core
   * child. Absent means the two action names are refused rather than answered
   * with a value no engine produced.
   */
  readonly compaction?: CompactionSettingsVerbs;
  /**
   * The per-home login item, when this build has the machine route.
   *
   * It runs in this process because the shell owns the Task Scheduler write and
   * the executable the launcher starts; the core child has neither. Absent means
   * the two action names answer "not available" instead of a reading no machine
   * produced. Production fills it from the installed seam; a test may pass one
   * directly.
   */
  readonly autostart?: AutostartActions;
  /** The persistent per-agent notice store; absent falls back to the child. */
  readonly notices?: SettingsNoticeStore;
  /** `vscode.window.showOpenDialog`; absent means this build has no native picker. */
  readonly pickDirectory?: () => Promise<string | undefined>;
  /**
   * One explicit confirmation of a directory.
   *
   * The sentence and the buttons belong to the entry, because only it owns the
   * editor's native surface. A host that leaves this out cannot adopt anything:
   * there is no silent fallback.
   */
  readonly confirmHome?: (home: string) => Promise<boolean>;
  /** Ask the user to accept one hook layer; a test or alternate-root seam. */
  readonly confirmHooksSave?: HooksSaveConfirmer;
  /** Ask the user to accept one vector-space reset; a test or alternate-root seam. */
  readonly confirmSpaceReset?: SpaceResetConfirmer;
  /** The diagnostic sink; never handed a directory or a message body. */
  readonly log: ShellLog;
  /**
   * Open the editor's own settings UI on one static extension setting.
   *
   * This is an editor surface, not an engine verb, so the link answers it here
   * and never forwards it to the child. Absent means this build has no editor
   * settings surface wired, and the page is told so explicitly.
   */
  readonly openNativeSetting?: (key: SettingsNativeSettingKey) => void;
}

/** The sentence a failed action shows; fixed, so no caught error is echoed. */
const FAILED_SENTENCE = "The home could not be changed.";

/** The sentence for a host build that has no native selection wired. */
const UNAVAILABLE_SENTENCE = "Native home selection is not available in this build.";

/** Refusal for an action that was tagged with a connection the page no longer draws. */
const STALE_SENTENCE = "This settings page is showing an older connection. Read it again.";

/** The sentence for a second action while one is already running. */
const BUSY_SENTENCE = "Another home action is already running.";

/** One concrete panel's post channel, as the panel host shapes it. */
type Concrete = Parameters<PanelLink["receive"]>[0] & {
  readonly webview: { postMessage(message: unknown): void };
};

/**
 * The editor seam the settings link may ask for a native settings surface.
 *
 * Structural rather than imported from the composition root: this module must
 * stay testable without the editor type, and the one member it reads is the one
 * the root binds.
 */
export interface NativeSettingEditor {
  /** Open the editor's own Settings UI on one static extension setting. */
  openNativeSetting?(key: SettingsNativeSettingKey): void;
}

/**
 * Build the settings document's link.
 *
 * @param deps the injected actions, native surfaces and log
 * @param concrete the panel's webview, through which answers are posted
 * @param editor the editor seam, when this build has one
 * @returns the link the panel host installs
 */
/** How long one settings action may stay unanswered before the page is told. */
const ACTION_TIMEOUT_MS = 60_000;

export function createSettingsLink(
  deps: SettingsPanelDeps,
  concrete: Concrete,
  editor?: NativeSettingEditor,
): PanelLink {
  // The editor surface is a host fact, not an engine verb: resolving it here
  // keeps the link's deps built in one place by the composition root while the
  // action stays answered by the host.
  const openNativeSetting = editor?.openNativeSetting?.bind(editor);

  if (openNativeSetting !== undefined) deps = { ...deps, openNativeSetting };

  let disposed = false;
  let mutating = false;

  /** Actions waiting for the child's answer, by the page's request id. */
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  /** The action name behind each pending id, for the create result below. */
  const pendingActions = new Map<string, SettingsActionName>();
  /** One page-visible agent list entry and the home/generation that produced it. */
  const agentOrigins = new Map<string, { readonly home: string; readonly generation: number }>();
  /** The origin of a create or agent-list request, captured at dispatch. */
  const pendingOrigins = new Map<string, { readonly home: string; readonly generation: number }>();
  let unlisten: (() => void) | null = null;
  let unlistenContext: (() => void) | null = null;
  /** The last context this document was told, so a repeated event is silent. */
  let lastContext = "";

  /** Release one pending action, if it is still waiting. */
  function settle(requestId: string): void {
    const timer = pending.get(requestId);

    if (timer === undefined) return;

    clearTimeout(timer);
    pending.delete(requestId);
    pendingActions.delete(requestId);
    pendingOrigins.delete(requestId);
  }

  /** Post the action family's fixed failure sentence. */
  function actionFailed(requestId: string, sentence = FAILED_SENTENCE): void {
    post({
      kind: "settings.action.failed",
      requestId,
      message: sentence.slice(0, SETTINGS_PANEL_MAX_MESSAGE),
    });
  }

  /** Observe the child's answers for as long as this document lives. */
  if (deps.settings !== undefined) {
    unlisten = deps.settings.onReply(async (raw) => {
      const message = readSettingsPanelMessage(raw);

      if (message === null) {
        deps.log.event("SETTINGS_PANEL_MESSAGE_REFUSED", {});
        return;
      }

      if (message.kind !== "settings.action.result" && message.kind !== "settings.action.failed") {
        return;
      }

      if (!pending.has(message.requestId)) return;

      // The origin of the request that produced this answer. A home adoption or
      // a child restart while the answer was in flight makes it stale: the page
      // must not be handed an id or list that belongs to the previous engine.
      const origin = pendingOrigins.get(message.requestId) ?? null;

      if (
        message.kind === "settings.action.result" &&
        pendingActions.get(message.requestId) === "readAgents" &&
        origin !== null
      ) {
        const value = message.value as { readonly ok?: unknown; readonly value?: unknown } | null;
        const rows = value?.ok === true && Array.isArray(value.value) ? value.value : null;

        if (rows !== null) {
          const current = deps.settings?.currentHome?.();
          const generation = deps.settings?.context().generation ?? 0;

          if (current !== origin.home || generation !== origin.generation) {
            settle(message.requestId);
            actionFailed(
              message.requestId,
              "The home or connection changed while the agent list was loading.",
            );
            return;
          }

          agentOrigins.clear();

          for (const row of rows) {
            const id =
              typeof row === "object" && row !== null
                ? (row as { readonly id?: unknown }).id
                : undefined;

            if (typeof id === "string" && id !== "") agentOrigins.set(id, origin);
          }
        }
      }

      // A successful preset create names the agent the first Composer will bind.
      // Remember it here, on the host that owns the hand-off, so the settings
      // document never has to repeat the id or claim a mode itself.
      if (
        message.kind === "settings.action.result" &&
        pendingActions.get(message.requestId) === "createAgent"
      ) {
        const value = message.value as {
          readonly ok?: unknown;
          readonly value?: { readonly agentId?: unknown };
        } | null;

        if (value?.ok === true && typeof value.value?.agentId === "string") {
          // Persist the marker before the page hears the id. If the editor
          // reloads in the next instant, the next host still knows this pair
          // has never been bound and must start at the safe tier.
          const recorded = await deps.settings?.createdAgent?.(value.value.agentId, origin?.home);

          if (recorded === false) {
            settle(message.requestId);
            actionFailed(
              message.requestId,
              "The new agent was created but its safe tier could not be recorded.",
            );
            return;
          }

          if (origin !== null) {
            const current = deps.settings?.currentHome?.();
            const generation = deps.settings?.context().generation ?? 0;

            // The durable marker is in the origin home. If the shell moved while
            // the child was creating, this page is no longer the one that may
            // expose or open the id.
            if (current !== origin.home || generation !== origin.generation) {
              settle(message.requestId);
              actionFailed(
                message.requestId,
                "The home or connection changed while the agent was being created.",
              );
              return;
            }

            agentOrigins.set(value.value.agentId, origin);
          }
        }
      }

      settle(message.requestId);
      post(message);
    });
  }

  /**
   * The live compaction scope, or `null` when no engine is connected.
   *
   * The reading comes from the runtime's own connection on every call, so a
   * context push after a home change carries the new home and a document that
   * still holds the old one is told to re-read instead of being confirmed
   * against a boundary it no longer has.
   */
  function currentCompactionScope(): {
    readonly home: string;
    readonly generation: number;
  } | null {
    try {
      return deps.settings?.compactionScope?.() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The one answer to "what is this page bound to".
   *
   * Every publication goes through here -- the initial read, a context push and
   * the refresh before an action -- because the document replaces its whole
   * context with each answer. A publication that left the engine home out would
   * retract the compaction section's scope mid-page: the reader would be looking
   * at a page that had shown it, click an action, and watch the section turn
   * into "open a conversation". One producer is what keeps the three answers
   * from disagreeing about which engine is serving.
   *
   * @param requestId the request being answered
   * @returns a context message with the live compaction scope when there is one
   */
  function contextMessage(requestId: string): SettingsContextMessage {
    const { scope, generation } =
      deps.settings?.context() ?? ({ scope: null, generation: 0 } as const);
    const compactionScope = currentCompactionScope();

    return {
      kind: "settings.context",
      requestId,
      scope,
      generation,
      ...(compactionScope === null ? {} : { compactionScope }),
    };
  }

  // A home change or child restart can move the verified pair while this
  // document is open. Push the new context then, rather than waiting for a click
  // the reader has not made; the next action still has to carry this generation,
  // so an immediate push is not an authorization.
  unlistenContext =
    deps.settings?.onContextChange?.(() => {
      const message = contextMessage("context-push");
      const key = JSON.stringify([message.scope, message.generation, message.compactionScope]);

      if (key === lastContext) return;
      lastContext = key;

      post(message);
    }) ?? null;

  /** Answer one context read with the pair, generation and engine home owned here. */
  function readContext(requestId: string): void {
    post(contextMessage(requestId));
  }

  /**
   * Carry one action to the child, or refuse when this build has no engine
   * action host.
   *
   * The composer hand-off is the one action that stays in the extension host:
   * it opens a panel, and only the host owns the panel map.
   */
  async function runAction(
    requestId: string,
    action: SettingsActionName,
    params: unknown,
  ): Promise<void> {
    // The login item is a machine setting, not an engine command: it is answered
    // in this process and never forwarded to the child, and it stays answerable
    // before the first child starts because the home it belongs to is a host
    // fact. A build with no port answers "not available" rather than inventing a
    // reading no Task Scheduler query produced.
    if (isAutostartSettingsAction(action)) {
      const autostart = deps.autostart ?? autostartActions();

      if (autostart === null) {
        actionFailed(requestId, AUTOSTART_UNAVAILABLE_SENTENCE);
        return;
      }

      try {
        const value = await runAutostartSettingsAction(autostart, action, params);

        post({ kind: "settings.action.result", requestId, value: value ?? null });
      } catch {
        actionFailed(requestId);
      }

      return;
    }

    // The hooks consent prompt is an editor surface, not an engine verb: it is
    // answered here, before readiness and the child port, and never forwarded.
    // The name is checked synchronously so every other action keeps the timing
    // it had: a refusal answered without a host must still be posted before the
    // caller looks.
    // The reset's consent prompt is an editor surface, like the hooks question:
    // answered before readiness and the child port, never forwarded.
    const resetConsent = spaceResetConsentOf(
      action,
      params,
      deps.confirmSpaceReset,
      (value) => post({ kind: "settings.action.result", requestId, value }),
      (sentence) => actionFailed(requestId, sentence),
    );

    if (resetConsent !== null) {
      await resetConsent;

      return;
    }

    if (action === HOOKS_CONFIRM_SETTINGS_ACTION) {
      const confirmation = await answerHooksConfirmation(action, params, deps.confirmHooksSave);

      if (confirmation.kind === "malformed") {
        actionFailed(requestId, "That hooks save could not be read.");
        return;
      }

      if (confirmation.kind === "answered") {
        post({
          kind: "settings.action.result",
          requestId,
          value: { approved: confirmation.approved },
        });
        return;
      }
    }

    if (deps.settings === undefined) {
      actionFailed(requestId, UNAVAILABLE_SENTENCE);
      return;
    }

    // The native-settings verb names an editor surface, not the child. It is
    // answered here, before readiness and scope checks, and is never forwarded.
    if (action === "openNativeSetting") {
      const record =
        typeof params === "object" && params !== null ? (params as Record<string, unknown>) : null;
      const key = record?.["key"];

      if (!isNativeSettingKey(key)) {
        actionFailed(requestId, "That editor setting cannot be opened from this page.");
        return;
      }

      if (deps.openNativeSetting === undefined) {
        actionFailed(requestId, UNAVAILABLE_SENTENCE);
        return;
      }

      deps.openNativeSetting(key);
      post({ kind: "settings.action.result", requestId, value: null });
      return;
    }

    if (action === "openComposer") {
      const record =
        typeof params === "object" && params !== null ? (params as Record<string, unknown>) : null;
      const agentId = record?.["agentId"];

      if (typeof agentId !== "string" || agentId === "" || agentId.length > SETTINGS_PANEL_MAX_ID) {
        actionFailed(requestId, "An agent is required.");
        return;
      }

      if (deps.settings.conversationAvailable?.() === false) {
        actionFailed(requestId, "Another home change is in progress.");
        return;
      }

      const currentHome = deps.settings.currentHome?.();

      if (currentHome !== undefined) {
        const origin = agentOrigins.get(agentId);
        const generation = deps.settings.context().generation;

        if (
          origin === undefined ||
          origin.home !== currentHome ||
          origin.generation !== generation
        ) {
          actionFailed(requestId, "This agent list is from an older connection. Read it again.");
          return;
        }
      }

      deps.settings.openComposer(agentId);
      post({ kind: "settings.action.result", requestId, value: null });
      return;
    }

    // The compaction verbs are answered in this process: they read the
    // workspace runtime's own home and generation, which the core child does
    // not hold. They are never forwarded, and a build without them answers the
    // page's ordinary unavailable failure instead of inventing a value.
    if (isCompactionSettingsAction(action)) {
      if (deps.compaction === undefined) {
        actionFailed(requestId, UNAVAILABLE_SENTENCE);
        return;
      }

      try {
        const value = await runCompactionSettingsAction(deps.compaction, action, params);

        post({ kind: "settings.action.result", requestId, value: value ?? null });
      } catch {
        actionFailed(requestId);
      }

      return;
    }

    if (
      deps.notices !== undefined &&
      (action === "readAllowAllNotice" || action === "dismissAllowAllNotice")
    ) {
      const record =
        typeof params === "object" && params !== null ? (params as Record<string, unknown>) : null;
      const agentId = record?.["agentId"];

      // A notice belongs to the session this document is actually bound to. An
      // id from anywhere else is refused rather than persisted, so one agent's
      // acknowledgement cannot silence another agent's warning.
      if (
        typeof agentId !== "string" ||
        agentId === "" ||
        agentId.length > SETTINGS_PANEL_MAX_ID ||
        deps.settings.context().scope?.agentId !== agentId
      ) {
        actionFailed(requestId, "This settings page is not bound to that agent.");
        return;
      }

      const state =
        action === "readAllowAllNotice"
          ? await deps.notices.read(agentId)
          : await deps.notices.dismiss(agentId);

      post({ kind: "settings.action.result", requestId, value: { ok: true, value: state } });
      return;
    }

    // The vector-index family travels to the child like the other engine
    // actions: the child owns the nine verbs and their read-back, and its own
    // failure sentence is what the page draws. The generation fence above
    // already refused a request stamped with another connection.
    if (!(await deps.settings.ready())) {
      actionFailed(requestId, "The engine is not ready.");
      return;
    }

    // Secrets belong to the agent this document is bound to. The child checks
    // the same thing again; this early refusal keeps a page that is showing one
    // agent from asking the child about another, and it answers with the page's
    // own sentence rather than a wire failure.
    if (action === "readSecretNames" || action === "applySecrets") {
      const record =
        typeof params === "object" && params !== null ? (params as Record<string, unknown>) : null;
      const agentId = record?.["agentId"];

      if (typeof agentId !== "string" || deps.settings.context().scope?.agentId !== agentId) {
        actionFailed(requestId, "This settings page is not bound to that agent.");
        return;
      }
    }

    // A page that mounted before the child was ready read generation 0, and a
    // child restart moves the generation again. Publish the current context
    // before every action so the document can correct itself, but never use
    // this publication as permission to run an action tagged with an older
    // generation: that would let a stale click authorize a write. The engine
    // home travels with it too, or hearing this answer would retract the
    // compaction section the page is drawing while the action runs.
    const context = contextMessage(`${requestId}-context`);

    post(context);

    const scoped =
      action === "readSession" ||
      action === "writeCwd" ||
      action === "writeToolset" ||
      action === "writePermissionMode";
    const generationScoped = isGenerationScopedSettingsAction(action);

    if (generationScoped) {
      const record =
        typeof params === "object" && params !== null ? (params as Record<string, unknown>) : null;

      if (record?.["generation"] !== context.generation) {
        actionFailed(requestId, STALE_SENTENCE);
        return;
      }
    }

    if (scoped) {
      const record =
        typeof params === "object" && params !== null ? (params as Record<string, unknown>) : null;
      const requested = record?.["scope"];
      const requestedScope =
        typeof requested === "object" && requested !== null
          ? (requested as Record<string, unknown>)
          : null;
      const scopeMatches =
        context.scope === null
          ? requestedScope === null
          : requestedScope?.["agentId"] === context.scope.agentId &&
            requestedScope?.["conversationId"] === context.scope.conversationId;

      if (record?.["generation"] !== context.generation || !scopeMatches) {
        actionFailed(requestId, STALE_SENTENCE);
        return;
      }
    }

    if (action === "writePermissionMode" && deps.settings.permissionModeLocked !== undefined) {
      const record =
        typeof params === "object" && params !== null ? (params as Record<string, unknown>) : null;
      const requested = record?.["scope"];
      const requestedScope =
        typeof requested === "object" && requested !== null
          ? (requested as Record<string, unknown>)
          : null;
      const agentId = requestedScope?.["agentId"];

      if (
        typeof agentId === "string" &&
        agentId !== "" &&
        (await deps.settings.permissionModeLocked(agentId))
      ) {
        actionFailed(
          requestId,
          "This agent is still finishing its safe first start; try again shortly.",
        );
        return;
      }
    }

    if (
      (action === "createAgent" || action === "readAgents") &&
      deps.settings.currentHome !== undefined
    ) {
      const home = deps.settings.currentHome();

      pendingOrigins.set(requestId, {
        home,
        generation: deps.settings.context().generation,
      });
    }

    let payload: string;

    try {
      payload = JSON.stringify({
        kind: "settings.action",
        requestId,
        action,
        params,
      });
    } catch {
      actionFailed(requestId);
      return;
    }

    if (!deps.settings.request(payload)) {
      actionFailed(requestId, UNAVAILABLE_SENTENCE);
      return;
    }

    const timer = setTimeout(() => {
      pending.delete(requestId);
      actionFailed(requestId, "The settings action did not answer in time.");
    }, ACTION_TIMEOUT_MS);

    pending.set(requestId, timer);
    pendingActions.set(requestId, action);
  }

  /** Post one already-validated message. A disposed document is not an error. */
  function post(message: SettingsPanelMessage): void {
    if (disposed) return;

    try {
      concrete.webview.postMessage(message);
    } catch {
      // A closed panel refuses the message. There is nothing to retry and the
      // page is gone; the action itself has already completed.
    }
  }

  /** Post the fixed failure sentence for one request. */
  function failed(requestId: string): void {
    post({
      kind: "settings.home.failed",
      requestId,
      message: FAILED_SENTENCE.slice(0, SETTINGS_PANEL_MAX_MESSAGE),
    });
  }

  /** Post a fixed sentence, for a refusal that is not about a caught error. */
  function refused(requestId: string, sentence: string): void {
    post({
      kind: "settings.home.failed",
      requestId,
      message: sentence.slice(0, SETTINGS_PANEL_MAX_MESSAGE),
    });
  }

  /** Answer one read with the current discovery. */
  async function read(requestId: string): Promise<void> {
    try {
      const discovery = await deps.actions.inspectHomes();

      post({
        kind: "settings.home.state",
        requestId,
        state: settingsHomeStateOf(discovery),
      });
    } catch (error) {
      deps.log.failure("SETTINGS_HOME_READ_FAILED", error);
      failed(requestId);
    }
  }

  /**
   * Ask the user for a directory and, only after a confirmation, try it.
   *
   * @param requestId the page's correlation id
   */
  async function choose(requestId: string): Promise<void> {
    if (deps.pickDirectory === undefined || deps.confirmHome === undefined) {
      refused(requestId, UNAVAILABLE_SENTENCE);

      return;
    }

    if (mutating) {
      refused(requestId, BUSY_SENTENCE);

      return;
    }

    mutating = true;

    try {
      const picked = await deps.pickDirectory();

      if (picked === undefined) {
        post({ kind: "settings.home.result", requestId, outcome: { kind: "cancelled" } });

        return;
      }

      if (!(await deps.confirmHome(picked))) {
        post({ kind: "settings.home.result", requestId, outcome: { kind: "cancelled" } });

        return;
      }

      const outcome = await deps.actions.selectHome(picked);

      post({
        kind: "settings.home.result",
        requestId,
        outcome: settingsHomeOutcomeOf(outcome),
      });
    } catch (error) {
      deps.log.failure("SETTINGS_HOME_CHOOSE_FAILED", error);
      failed(requestId);
    } finally {
      mutating = false;
    }
  }

  /**
   * Adopt a candidate the host already reported.
   *
   * The exact path is sent back, but the host does not trust it: the
   * confirmation happens here and the controller inspects the path again before
   * it starts anything.
   *
   * @param requestId the page's correlation id
   * @param home the candidate path the page was shown
   */
  async function adopt(requestId: string, home: string): Promise<void> {
    if (deps.confirmHome === undefined) {
      refused(requestId, UNAVAILABLE_SENTENCE);

      return;
    }

    if (mutating) {
      refused(requestId, BUSY_SENTENCE);

      return;
    }

    mutating = true;

    try {
      if (!(await deps.confirmHome(home))) {
        post({ kind: "settings.home.result", requestId, outcome: { kind: "cancelled" } });

        return;
      }

      const outcome = await deps.actions.selectHome(home);

      post({
        kind: "settings.home.result",
        requestId,
        outcome: settingsHomeOutcomeOf(outcome),
      });
    } catch (error) {
      deps.log.failure("SETTINGS_HOME_ADOPT_FAILED", error);
      failed(requestId);
    } finally {
      mutating = false;
    }
  }

  /** Route one validated request. */
  function handle(raw: unknown): void {
    const request = readSettingsPanelRequest(raw);

    if (request === null) {
      deps.log.event("SETTINGS_PANEL_MESSAGE_REFUSED", {});
      return;
    }

    switch (request.kind) {
      case "settings.home.read":
        void read(request.requestId);
        return;

      case "settings.home.choose":
        void choose(request.requestId);
        return;

      case "settings.home.adopt":
        void adopt(request.requestId, request.home);
        return;

      case "settings.context.read":
        readContext(request.requestId);
        return;

      case "settings.action":
        void runAction(request.requestId, request.action, request.params);
        return;
    }
  }

  return {
    receive(raw: unknown): void {
      if (disposed) return;

      handle(raw);
    },
    dispose(): void {
      disposed = true;

      for (const timer of pending.values()) clearTimeout(timer);

      pending.clear();
      pendingActions.clear();
      pendingOrigins.clear();
      agentOrigins.clear();
      unlisten?.();
      unlistenContext?.();
      unlisten = null;
    },
  };
}
