/**
 * What the panel does with a restore identity.
 *
 * The shape itself is not owned here: the one whitelist both bundles read lives
 * in `../shared/panel-restore-state.ts`, because the extension host has to decode
 * exactly what this side wrote. This module owns the page-side consequences:
 *
 * - **The saved value is a hint, the host is the authority.** `getState()` is
 *   read once on mount so the entry can pick the page identity and instance it
 *   was last drawn with; it seeds a binding only when the document itself
 *   corroborates the page and the home it names. The identity that is
 *   authoritative -- the page, its engine home, the conversation and the
 *   instance id -- arrives in `{kind:"panel.restoreIdentity", state}` from the
 *   host, which is also the one process that can check the home against the
 *   engine it serves now.
 *
 * - **Nothing is written until confirmed.** A state is persisted only from an
 *   accepted host identity, or from the host's own published conversation pair
 *   once history has a binding. A value read back on mount is never written
 *   again: the previous window already confirmed it, and rewriting a guess would
 *   give the next reload a claim nobody checked.
 *
 * - **A resend is not a new fact.** The host posts the identity when the panel is
 *   adopted and again whenever the document announces itself with `ready`, so a
 *   message that arrives twice (or after this module already holds it) is
 *   applied idempotently and is not written twice.
 *
 * - **A refusal is a recovery, not a crash.** A saved or delivered identity this
 *   build cannot read, a page mismatch, another home scope, or a binding the
 *   document disagrees with all leave the page on its skeleton and expose
 *   {@link RestoreIdentitySnapshot.refused}, which the entry turns into a
 *   recovery entry. The panel keeps running.
 */

import {
  isPageOnlyRestoreState,
  PANEL_RESTORE_ACTIONS as RESTORE_RECOVERY_ACTIONS,
  PANEL_RESTORE_REASONS as RESTORE_REFUSAL_REASONS,
  PANEL_RESTORE_REFUSED_KIND,
  PANEL_RESTORE_VERSION,
  decodePanelRestoreState,
  type PanelConversationTarget,
  type PanelRestoreAction as RestoreRecoveryAction,
  type PanelRestoreRefusalReason as RestoreRefusalReason,
  type PanelRestoreRefusedMessage as RestoreRefusalMessage,
  type PanelRestoreState,
} from "../shared/panel-restore-state.js";

/**
 * The code the recovery entry names.
 *
 * A code rather than a sentence: the sentence belongs to the message catalogue,
 * and this module has no way to add a key to it.
 */
export const RESTORE_REFUSED_CODE = "PANEL_RESTORE_REFUSED";

export { RESTORE_RECOVERY_ACTIONS };
export type { RestoreRecoveryAction, RestoreRefusalReason };

/** Webview to host: one recovery action, on the bridge's existing action channel. */
export interface RestoreRecoveryMessage {
  readonly kind: "action";
  readonly action: RestoreRecoveryAction;
}

/** The entry's two buttons, sharing one send guard. */
export interface RestoreRecovery {
  /** Whether the notice is still on screen, i.e. whether a send is meaningful. */
  readonly available: boolean;
  /**
   * Ask the host for one recovery action.
   *
   * The same action is sent once: a second press is the same request, and a
   * notice that has gone away sends nothing at all.
   *
   * @param action the one of the two the user chose
   * @returns whether this press put a message on the wire
   */
  send(action: RestoreRecoveryAction): boolean;
}

/** What the entry needs to send one action. */
export interface RestoreRecoveryOptions {
  /** Whether the notice is still on screen. */
  readonly available: () => boolean;
  /** Whether the notice currently offers one particular action. */
  readonly allows?: (action: RestoreRecoveryAction) => boolean;
  /** Put one action on the bridge's action channel. */
  readonly post: (message: RestoreRecoveryMessage) => void;
}

/**
 * Build the send guard behind the recovery buttons.
 *
 * Kept out of the component so the two rules that matter are provable without a
 * DOM: one press is one message, and a press with no notice on screen is none.
 *
 * @param options where the action goes and whether it may go
 * @returns the entry's send guard
 */
export function createRestoreRecovery(options: RestoreRecoveryOptions): RestoreRecovery {
  /** The actions already sent while this notice has been up. */
  const sent = new Set<RestoreRecoveryAction>();

  return {
    get available(): boolean {
      return options.available();
    },

    send(action: RestoreRecoveryAction): boolean {
      if (!options.available()) {
        // The notice this press belonged to is gone; the next one starts clean.
        sent.clear();

        return false;
      }

      if (options.allows !== undefined && !options.allows(action)) return false;

      if (sent.has(action)) return false;

      options.post({ kind: "action", action });
      sent.add(action);

      return true;
    },
  };
}

/** Why a restore identity was not applied. */
export type RestoreFallback =
  /** Nothing was saved and no identity has arrived yet: an ordinary first open. */
  | "missing"
  /** A saved state exists but the document did not name its home, so the host
   * must confirm it before the binding is trusted. */
  | "pending"
  /** Saved by a build speaking a version this one does not read. */
  | "version"
  /** Not a shape the shared decoder accepts. */
  | "shape"
  /** Saved for another page than the document shows. */
  | "page"
  /** Saved in another home scope than the document names. */
  | "home"
  /** The saved binding disagrees with the binding the document carries. */
  | "target"
  /** The host said the restore could not be honoured, and named why. */
  | "refused";

/** The document facts a restore identity is checked against. */
export interface RestoreContext {
  /** The page the document itself shows. */
  readonly pageId: string;
  /** The engine home the document says it is in, or `undefined` when it names none. */
  readonly home: string | undefined;
  /** The binding the document carries, when the host wrote both ids. */
  readonly target: PanelConversationTarget | null;
  /** The instance id the document names, or one minted for a document that names none. */
  readonly instanceId: string;
}

/** What the entry should draw, and which identity it may apply before asking for history. */
export interface RestorePlan {
  /** The page to draw: the restored one, or the document's own. */
  readonly pageId: string;
  /** The engine home the identity belongs to, when one is known. */
  readonly home: string | null | undefined;
  /** The instance id to keep; stable across reloads of one panel. */
  readonly instanceId: string;
  /** The confirmed binding to apply, when there is one. */
  readonly target: PanelConversationTarget | null;
  /** Whether a host-confirmed identity was applied. */
  readonly restored: boolean;
  /** Why it was not applied, when it was not. Absent for a restored plan. */
  readonly reason?: RestoreFallback;
}

/** The value the entry renders and writes from. */
export interface RestoreIdentitySnapshot {
  /** What to draw and which identity may be applied. */
  readonly plan: RestorePlan;
  /** Whether a real identity was refused and the recovery entry should be shown. */
  readonly refused: boolean;
  /** Why the notice is shown, when it is. A code, never a sentence. */
  readonly reason: RestoreRefusalReason | null;
  /** Which recovery buttons the notice offers; empty when it is not shown. */
  readonly actions: readonly RestoreRecoveryAction[];
  /**
   * Whether a delivered identity has been accepted.
   *
   * False for a value read back on mount: that is the previous window's claim,
   * and the entry may draw it, but only a host-confirmed identity (or a history
   * answer that bound the conversation) may be written again.
   */
  readonly authoritative: boolean;
}

/** The fields one write must name. */
export interface RestoreWrite {
  /** The page the panel shows. */
  readonly pageId: string;
  /** The engine home it is drawn in, when one is known. */
  readonly home: string | null | undefined;
  /** The instance id to keep. */
  readonly instanceId: string;
  /** The binding the host has confirmed, when there is one. */
  readonly target: PanelConversationTarget | null;
}

/** What the store needs to run. */
export interface RestoreIdentityStoreOptions {
  /** The document facts every message is checked against. */
  readonly context: RestoreContext;
  /** Whatever `getState()` answered on mount. */
  readonly saved: unknown;
  /** Write one accepted identity through the page handle. */
  readonly persist: (state: PanelRestoreState) => boolean;
}

/** The page-side restore session: one per mounted document. */
export interface RestoreIdentityStore {
  /** The value React reads; stable between changes. */
  getSnapshot(): RestoreIdentitySnapshot;
  /** Observe changes; returns an idempotent unsubscribe. */
  subscribe(listener: (snapshot: RestoreIdentitySnapshot) => void): () => void;
  /**
   * Take one window message.
   *
   * @param raw whatever arrived on the message event
   * @returns whether the message belonged to this family
   */
  receive(raw: unknown): boolean;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the value when it is a non-empty string */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the value when it is a non-empty string */
function homeOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * @param left one target
 * @param right the other
 * @returns whether both name the same conversation
 */
function sameTarget(left: PanelConversationTarget, right: PanelConversationTarget): boolean {
  return left.agentId === right.agentId && left.conversationId === right.conversationId;
}

/**
 * Whether one message belongs to the restore family.
 *
 * The kind is the shared contract's own literal, so a message from a host that
 * speaks another family is left for the transport to route.
 *
 * @param raw one untrusted window message
 * @returns whether it is a restore identity message
 */
function isRestoreIdentityMessage(raw: unknown): raw is Record<string, unknown> {
  return isRecord(raw) && raw["kind"] === "panel.restoreIdentity";
}

/**
 * Read the identity one host message carries.
 *
 * @param raw one untrusted window message
 * @returns the decoded identity, or `null` when this is not one or it is unusable
 */
export function readPanelRestoreIdentityMessage(raw: unknown): PanelRestoreState | null {
  if (!isRestoreIdentityMessage(raw)) return null;

  return decodePanelRestoreState(raw["state"]);
}

/**
 * Whether one message is the host's refusal of a restore.
 *
 * A separate family from the identity message: the host says the panel could not
 * be brought back, and names why and what the entry may do about it. It never
 * carries an identity, because an unverified one is exactly what the restore
 * contract refuses to apply.
 *
 * @param raw one untrusted window message
 * @returns whether it is a restore refusal
 */
function isRestoreRefusalMessage(raw: unknown): raw is Record<string, unknown> {
  return isRecord(raw) && raw["kind"] === PANEL_RESTORE_REFUSED_KIND;
}

/**
 * @param value one untrusted reason
 * @returns a reason this build can show
 */
function readRefusalReason(value: unknown): RestoreRefusalReason {
  return typeof value === "string" && (RESTORE_REFUSAL_REASONS as readonly string[]).includes(value)
    ? (value as RestoreRefusalReason)
    : "unknown";
}

/**
 * The actions that suit one reason when the host named none this build can use.
 *
 * A connection failure is worth retrying; a panel whose page, home or target can
 * no longer be honoured is not, so the safe fallback is the fresh conversation
 * the host can always open.
 *
 * @param reason the refusal reason
 * @returns the actions the notice may offer
 */
function fallbackActions(reason: RestoreRefusalReason): readonly RestoreRecoveryAction[] {
  return reason === "engine" || reason === "disconnected"
    ? ["reconnect", "newConversation"]
    : ["newConversation"];
}

/**
 * Read the actions one refusal offers.
 *
 * Only the two names the entry may send survive, deduplicated in the host's
 * order. A refusal that names none this build can offer still has to give the
 * user one way out, so the reason's fallback is used instead.
 *
 * @param value the untrusted actions member
 * @param reason the refusal reason
 * @returns the actions the notice may offer
 */
function readRefusalActions(
  value: unknown,
  reason: RestoreRefusalReason,
): readonly RestoreRecoveryAction[] {
  if (!Array.isArray(value)) return fallbackActions(reason);

  const actions: RestoreRecoveryAction[] = [];

  for (const candidate of value) {
    if (typeof candidate !== "string") continue;
    if (!(RESTORE_RECOVERY_ACTIONS as readonly string[]).includes(candidate)) continue;
    if (actions.includes(candidate as RestoreRecoveryAction)) continue;

    actions.push(candidate as RestoreRecoveryAction);
  }

  return actions.length === 0 ? fallbackActions(reason) : actions;
}

/**
 * Read the refusal one host message carries.
 *
 * @param raw one untrusted window message
 * @returns the refusal, or `null` when this is not one
 */
export function readPanelRestoreRefusalMessage(raw: unknown): RestoreRefusalMessage | null {
  if (!isRestoreRefusalMessage(raw)) return null;

  const reason = readRefusalReason(raw["reason"]);

  return {
    kind: PANEL_RESTORE_REFUSED_KIND,
    reason,
    actions: readRefusalActions(raw["actions"], reason),
  };
}

/**
 * Read the restore context out of one document's page id and params.
 *
 * The host writes the page id and the params before the bundle runs. A params
 * member it wrote half of is not a binding; an absent home is "the document did
 * not say", which is deliberately not the same as a scope.
 *
 * @param pageId the page the document shows
 * @param params the params the document carries
 * @param fallbackInstanceId the instance id to use when the document names none
 * @returns the context a restore identity is checked against
 */
export function restoreContextOf(
  pageId: string,
  params: Readonly<Record<string, unknown>>,
  fallbackInstanceId: string,
): RestoreContext {
  const agentId = idOf(params["agentId"]);
  const conversationId = idOf(params["conversationId"]);

  return {
    pageId,
    home: homeOf(params["home"]),
    target: agentId === null || conversationId === null ? null : { agentId, conversationId },
    instanceId: idOf(params["instanceId"]) ?? fallbackInstanceId,
  };
}

/**
 * Build the identity a panel persists.
 *
 * The object is constructed from the whitelisted fields only and read back
 * through the shared decoder before it is returned, so a value this side writes
 * is by construction a value both sides can read. A page whose identity needs an
 * engine binding is not written without one, and the settings page is written
 * with no home and no binding.
 *
 * @param write the fields to save
 * @returns the shared identity, or `null` when the fields cannot form one
 */
export function panelRestoreStateOf(write: RestoreWrite): PanelRestoreState | null {
  if (write.instanceId === "") return null;

  if (write.pageId === "settings") {
    return decodePanelRestoreState({
      version: PANEL_RESTORE_VERSION,
      pageId: "settings",
      home: null,
      target: null,
      instanceId: write.instanceId,
    });
  }

  if (write.pageId !== "conversation" && write.pageId !== "context") return null;
  if (write.home === undefined || write.home === null || write.home === "") return null;
  if (write.target === null) return null;

  return decodePanelRestoreState({
    version: PANEL_RESTORE_VERSION,
    pageId: write.pageId,
    home: write.home,
    target: { agentId: write.target.agentId, conversationId: write.target.conversationId },
    instanceId: write.instanceId,
  });
}

/**
 * The plan that starts from the document instead of a saved identity.
 *
 * @param context the document facts
 * @param reason why no saved identity is applied
 * @returns the plan the entry draws
 */
function startPlan(context: RestoreContext, reason: RestoreFallback): RestorePlan {
  return {
    pageId: context.pageId,
    home: context.home,
    instanceId: context.instanceId,
    target: context.target,
    restored: false,
    reason,
  };
}

/**
 * The plan an accepted identity produces.
 *
 * @param state one decoded identity
 * @returns the plan the entry draws
 */
function restoredPlan(state: PanelRestoreState): RestorePlan {
  return {
    pageId: state.pageId,
    home: state.home,
    instanceId: state.instanceId,
    target: state.target,
    restored: true,
  };
}

/**
 * Whether a plan that is not restored should be shown as a refused identity.
 *
 * A missing state is an ordinary first open, and a pending one is waiting for
 * the host to confirm the home. Everything else had an identity that this panel
 * could not use, which is the case the recovery entry exists for.
 *
 * @param plan the plan to judge
 * @param context the document facts
 * @returns whether the recovery entry should be shown
 */
function refusedOf(plan: RestorePlan, context: RestoreContext): boolean {
  switch (plan.reason) {
    case undefined:
    case "missing":
    case "pending":
      return false;
    case "home":
      return context.home !== undefined;
    default:
      return true;
  }
}

/**
 * Check one decoded identity against the document.
 *
 * A page whose identity is the page alone -- settings, search, the scheduled
 * tasks -- carries no engine scope: it is restored from its page and instance
 * with nothing bound, on mount as well as from the host, which is also why it
 * never rewrites a conversation target.
 *
 * @param state one decoded identity
 * @param context the document facts
 * @param source whether the state was read back on mount or delivered by the host
 * @returns the plan to draw
 */
function planAgainstDocument(
  state: PanelRestoreState,
  context: RestoreContext,
  source: "saved" | "host",
): RestorePlan {
  if (state.pageId !== context.pageId) return startPlan(context, "page");

  if (isPageOnlyRestoreState(state)) return restoredPlan(state);

  if (context.home === undefined) {
    // The document named no scope, so the saved home cannot be checked here. On
    // mount that means waiting for the host, which knows the home it serves; a
    // state the host itself sends has already been through that check.
    if (source === "saved") return startPlan(context, "pending");
  } else if (context.home !== state.home) {
    return startPlan(context, "home");
  }

  if (context.target !== null && !sameTarget(context.target, state.target)) {
    return startPlan(context, "target");
  }

  return restoredPlan(state);
}

/**
 * Plan from whatever `getState()` answered on mount.
 *
 * This is only a hint: a conversation or context state cannot prove its home
 * from the document alone, so it waits for the host's identity message
 * ({@link planHostRestore}) before the binding is applied.
 *
 * @param raw the saved value, unvalidated
 * @param context the document facts
 * @returns the plan to draw until the host speaks
 */
export function planSavedRestore(raw: unknown, context: RestoreContext): RestorePlan {
  if (raw === undefined || raw === null) return startPlan(context, "missing");

  const state = decodePanelRestoreState(raw);

  if (state === null) {
    const versioned = isRecord(raw) && "version" in raw && raw["version"] !== PANEL_RESTORE_VERSION;

    return startPlan(context, versioned ? "version" : "shape");
  }

  return planAgainstDocument(state, context, "saved");
}

/**
 * Plan from an identity the host delivered.
 *
 * The host decoded the same whitelist and compared the home against the engine
 * it serves, so the page check here is the one that still belongs to the
 * document; a document that named a scope or a binding is cross-checked.
 *
 * @param state the decoded identity
 * @param context the document facts
 * @returns the plan to draw
 */
export function planHostRestore(state: PanelRestoreState, context: RestoreContext): RestorePlan {
  return planAgainstDocument(state, context, "host");
}

/**
 * One identity's comparison key, so a resend is not written twice.
 *
 * @param state one decoded identity
 * @returns a string naming every field that would change the saved value
 */
function stateKey(state: PanelRestoreState): string {
  const target =
    state.target === null ? "-" : `${state.target.agentId}\u0000${state.target.conversationId}`;

  return [String(state.version), state.pageId, state.home ?? "-", state.instanceId, target].join(
    "\u0000",
  );
}

/**
 * Whether two plans describe the same drawn value.
 *
 * @param left one plan
 * @param right the other
 * @returns whether every rendered field agrees
 */
function samePlan(left: RestorePlan, right: RestorePlan): boolean {
  if (
    left.pageId !== right.pageId ||
    left.home !== right.home ||
    left.instanceId !== right.instanceId ||
    left.restored !== right.restored ||
    left.reason !== right.reason
  ) {
    return false;
  }

  if (left.target === null || right.target === null) return left.target === right.target;

  return sameTarget(left.target, right.target);
}

/** The actions a saved-value refusal offers: only the fresh conversation. */
const LOCAL_REFUSAL_ACTIONS: readonly RestoreRecoveryAction[] = ["newConversation"];

/**
 * The reason code a saved-value refusal names.
 *
 * A scope the document contradicted keeps its own code; every other local
 * mismatch is one this side cannot explain further.
 *
 * @param plan a plan this side refused
 * @returns the reason code the notice names
 */
function localReasonOf(plan: RestorePlan): RestoreRefusalReason {
  return plan.reason === "home" ? "home" : "unknown";
}

/**
 * @param left one action list
 * @param right the other
 * @returns whether both lists name the same actions in the same order
 */
function sameActions(
  left: readonly RestoreRecoveryAction[],
  right: readonly RestoreRecoveryAction[],
): boolean {
  return left.length === right.length && left.every((action, index) => action === right[index]);
}

/**
 * Build the restore session for one document.
 *
 * @param options the document facts, the saved value and the writer
 * @returns the store the entry and the message listener share
 */
export function createRestoreIdentityStore(
  options: RestoreIdentityStoreOptions,
): RestoreIdentityStore {
  const context = options.context;
  const initialPlan = planSavedRestore(options.saved, context);
  const initialRefused = refusedOf(initialPlan, context);

  let snapshot: RestoreIdentitySnapshot = {
    plan: initialPlan,
    refused: initialRefused,
    reason: initialRefused ? localReasonOf(initialPlan) : null,
    actions: initialRefused ? LOCAL_REFUSAL_ACTIONS : [],
    authoritative: false,
  };

  const listeners = new Set<(value: RestoreIdentitySnapshot) => void>();
  /** The identity last written, so the host's resend does not rewrite it. */
  let written: string | null = null;

  /**
   * Show one plan, waking readers only when the drawn value moved.
   *
   * @param plan the plan to show
   * @param authoritative whether the host, rather than the saved value, produced it
   * @param refusal the host's refusal of the restore, when it sent one
   */
  function show(
    plan: RestorePlan,
    authoritative: boolean,
    refusal: RestoreRefusalMessage | null,
  ): void {
    const local = refusedOf(plan, context);
    const refused = refusal !== null || local;
    const reason = refusal === null ? (local ? localReasonOf(plan) : null) : refusal.reason;
    const actions: readonly RestoreRecoveryAction[] =
      refusal === null ? (local ? LOCAL_REFUSAL_ACTIONS : []) : refusal.actions;

    if (
      samePlan(snapshot.plan, plan) &&
      snapshot.refused === refused &&
      snapshot.reason === reason &&
      sameActions(snapshot.actions, actions) &&
      snapshot.authoritative === authoritative
    ) {
      return;
    }

    snapshot = { plan, refused, reason, actions, authoritative };

    for (const listener of [...listeners]) {
      try {
        listener(snapshot);
      } catch {
        // One reader's bug must not skip the others; there is no log here.
      }
    }
  }

  return {
    getSnapshot(): RestoreIdentitySnapshot {
      return snapshot;
    },

    subscribe(listener: (value: RestoreIdentitySnapshot) => void): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    receive(raw: unknown): boolean {
      if (isRestoreRefusalMessage(raw)) {
        const refusal = readPanelRestoreRefusalMessage(raw);

        if (refusal === null) return false;

        // The host said it could not bring this panel back. No identity is
        // applied; the page keeps its skeleton and the notice offers exactly the
        // actions the host named.
        show(startPlan(context, "refused"), false, refusal);

        return true;
      }

      if (!isRestoreIdentityMessage(raw)) return false;

      const state = readPanelRestoreIdentityMessage(raw);

      if (state === null) {
        // The message was this family but named no identity this build can read:
        // a host that spoke another version, or a body that lost its shape.
        show(startPlan(context, "shape"), false, null);

        return true;
      }

      const plan = planHostRestore(state, context);

      show(plan, plan.restored, null);

      if (plan.restored) {
        const key = stateKey(state);

        if (written !== key) {
          written = key;
          options.persist(state);
        }
      }

      return true;
    },
  };
}
