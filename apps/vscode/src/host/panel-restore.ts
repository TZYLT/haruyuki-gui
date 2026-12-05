/**
 * The serializer: how a panel survives a window reload.
 *
 * The editor keeps a webview panel only if the extension registered a serializer
 * for its view type, and it restores it by handing the panel back -- already
 * created, with the state the document last saved. This module turns that
 * hand-back into a decision, and every decision but a confirmed one keeps the tab
 * where the user put it.
 *
 * 1. **The state is read by the one reader both halves share.** The identity
 *    contract and its decoder live in `../shared/panel-restore-state.ts`, so the
 *    page that writes a state and the host that reads it cannot disagree about
 *    its shape, its version or which pages may come back. Nothing here restates
 *    the whitelist or fills in a missing identity.
 * 2. **The skeleton comes first, and it stays.** The document, its subscriptions
 *    and its disposal hook are installed as soon as the editor hands the panel
 *    back. Nothing that is not yet loaded -- the persisted home choice, the
 *    engine -- may turn that into a silently closed tab or a blank page.
 * 3. **Only a confirmed target is bound.** The engine and the target are checked
 *    before the two directions are built, and the check names the agent
 *    explicitly: a state whose conversation the engine no longer has is never
 *    rebound to whatever the current agent serves.
 * 4. **A different home is a refusal, not a rewrite.** After the user switches
 *    homes, the new engine can hold a conversation with the same id and the same
 *    name; a save from the old home is refused with the recovery notice instead
 *    of being drawn as the new home's conversation.
 * 5. **A failure is stated as a failure.** Every arm that cannot restore posts
 *    the one refusal message, which names the reason and the two actions the
 *    notice may offer. Nothing here fabricates an identity to make a document
 *    draw that notice: a restored panel is either bound to a verified target or
 *    explicitly refused.
 * 6. **A retry needs a real trigger.** A waiting panel re-checks its original
 *    target when the engine's connection changes, or when the reader presses the
 *    notice's reconnect button. A `ready` announcement is only a document
 *    saying it listens -- never a reason to check again, and never a boot loop.
 *
 * The two recovery actions the page may ask for are the only two commands this
 * module runs, and both are commands the shell already declares:
 * `haruyuki.reconnect` and `haruyuki.newConversation`. The page never names an
 * arbitrary command, so the notice is not a command surface.
 *
 * What this module does not own
 *   It does not start the engine, read its conversations or decide what a
 *   verified target is: those are the composition root's (`currentHome`,
 *   `waitForEngine`, `onConnectionChanged`, `verifyTarget`). It does not create a
 *   panel either -- adoption is the host's one creation-free path. And it does
 *   not write the state: the document does, through the page-side persistence
 *   that keeps this contract.
 */

import * as vscode from "vscode";

import {
  decodePanelRestoreState,
  type PanelRestoreAction,
  type PanelRestoreRefusalReason,
  type PanelRestoreState,
} from "../shared/panel-restore-state.js";
import { COMMAND_NEW_CONVERSATION, COMMAND_RECONNECT } from "../shared/channels.js";
import { PANEL_VIEW_TYPE, type PanelHost, type PanelLog } from "./panel.js";
import { actionOf } from "./panel-messages.js";
import type { PanelAdoption, PanelRestoreFailure } from "./panel-recovery-view.js";
import { canonicalHomeKey } from "./settings-first-tier.js";

/** The two action names the notice may send; both are commands' own names. */
const RECONNECT_ACTION: PanelRestoreAction = "reconnect";
const NEW_CONVERSATION_ACTION: PanelRestoreAction = "newConversation";

/**
 * The pages a state this build cannot read may still have been saved for.
 *
 * The list is the pages whose registration this build always has, so a state
 * written by another build for one of them can still be filled with a skeleton
 * and refused honestly. A page outside it has nothing to draw, and its tab is
 * left exactly as the editor made it.
 */
const DRAWABLE_PAGES = [
  "conversation",
  "context",
  "settings",
  "search",
  "schedule",
  "memory",
  "topics",
  "dream",
] as const;

/** One page id a restored document may be filled with. */
type DrawablePage = (typeof DRAWABLE_PAGES)[number];

/**
 * How the engine behind the restored panels is doing.
 *
 * Two arms rather than a boolean because "not started yet" and "will not start"
 * are the same word in a boolean and different recoveries here: a disconnect
 * keeps the tab and a retry, while an unavailable engine is reported to the
 * reader without closing anything.
 */
export type EngineConnection = { readonly kind: "connected" } | { readonly kind: "unavailable" };

/**
 * What the engine says about one restored target.
 *
 * Five arms because the recoveries differ: `ok` binds the panel and confirms its
 * identity, `missing` and `hidden` (a conversation that was deleted or hidden)
 * show the recovery notice and stop, `home-mismatch` does the same, and
 * `disconnected` keeps the tab and re-checks the same target when the connection
 * comes back.
 */
export type RestoreTargetCheck =
  | { readonly kind: "ok" }
  | { readonly kind: "missing" }
  | { readonly kind: "hidden" }
  | { readonly kind: "home-mismatch" }
  | { readonly kind: "disconnected" };

/**
 * What the composition root hands the serializer.
 *
 * Every member is injected because this module binds no engine: the panel host,
 * the home the window serves, and the engine questions are the assembly's, and a
 * second implementation of any of them here would be a second answer to the same
 * question.
 */
export interface PanelRestorePorts {
  /** The host that takes the restored panel over; `adopt` must not create one. */
  readonly host: Pick<PanelHost, "adopt">;
  /**
   * The engine home this window serves now, as an absolute directory.
   *
   * Asynchronous on purpose: the persisted home choice is read at activation, and
   * a restore that compared before that read settled would refuse a target the
   * window is about to serve. Resolve it after the read, never from a value that
   * has not loaded.
   */
  readonly currentHome: () => Promise<string>;
  /**
   * Wait until the engine behind the restored panels is usable.
   *
   * The signal is aborted when the panel is disposed, and a wait that honours it
   * stops reading there. `retry` is for a check a reader explicitly asked for:
   * it may start an engine that a plain connect would leave failed, and an
   * ordinary check never sets it.
   */
  readonly waitForEngine?: (signal: AbortSignal, retry?: boolean) => Promise<EngineConnection>;
  /**
   * Run one listener whenever the engine's connection changes.
   *
   * The composition root already watches the lifecycle for the sidebar; this is
   * the same signal, so a waiting panel learns about a recovery without polling.
   * Omitted means this build cannot tell a panel that the engine came back, and
   * only the reader's reconnect can move a waiting panel.
   *
   * @param listener what to run after the change
   * @returns a function that removes the listener
   */
  readonly onConnectionChanged?: (listener: () => void) => () => void;
  /**
   * Confirm the restored target still exists before binding it.
   *
   * The read must name the agent explicitly -- a read that names only a
   * conversation can answer another agent's conversation with the same id -- and
   * must check the returned record's own agent and its hidden flag before saying
   * `ok`. A conversation that was never named by an agent (the engine's primary
   * conversation) is read through the agent instead. Until this answers `ok`, the
   * panel is not bound to any engine direction, so a state whose conversation the
   * engine no longer has cannot end up showing another one.
   *
   * Omitted means this build has no verification yet: the panel is bound once the
   * engine is ready, and the document is not sent a confirmed identity it was
   * never given.
   */
  readonly verifyTarget?: (
    target: PanelRestoreState,
    signal: AbortSignal,
  ) => Promise<RestoreTargetCheck>;
  /** Diagnostic sink: codes only, never a state or a path. */
  readonly log?: PanelLog;
}

/** The serializer and the two facts the entry needs to register it. */
export interface PanelRestorer {
  /**
   * The activation event that must be declared for the editor to call this at
   * all: `onWebviewPanel:<view type>`.
   */
  readonly activationEvent: string;
  /** Decode one state; `null` when it names nothing this build may restore. */
  decode(raw: unknown): PanelRestoreState | null;
  /**
   * The object `vscode.window.registerWebviewPanelSerializer` takes.
   *
   * Typed over `unknown` rather than over {@link PanelRestoreState}: the editor
   * hands back whatever JSON the document wrote, and the shared decoder is the
   * reader that decides whether it is that shape.
   */
  readonly serializer: vscode.WebviewPanelSerializer<unknown>;
}

/**
 * Whether two homes name the same directory.
 *
 * The editor writes the home it was given, and the window later reports the one
 * it serves; the two spellings can differ by a trailing separator, by case on
 * Windows or by a relative segment while naming one directory. The host already
 * canonicalizes homes for its own per-home files, so this comparison uses that
 * one rule rather than a second normalization that could disagree with it.
 *
 * @param left one home
 * @param right another home
 * @returns whether they name the same directory
 */
export function sameHome(left: string, right: string): boolean {
  return canonicalHomeKey(left) === canonicalHomeKey(right);
}

/**
 * Whether one raw message is the document's `ready` announcement.
 *
 * Declared structurally, like every other message this host reads: the webview's
 * bridge is the authority on the shape, and importing it here would put the
 * renderer's module graph into the extension bundle.
 *
 * @param raw one message from the document
 * @returns whether it announces that the document is listening
 */
function isReady(raw: unknown): boolean {
  return (
    typeof raw === "object" && raw !== null && (raw as Record<string, unknown>)["kind"] === "ready"
  );
}

/**
 * What a state this build cannot read may still name.
 *
 * The shared decoder is the only reader allowed to trust a state, so this is not
 * a second decoder: it reads the two fields a document needs to be drawn at all,
 * and only when they name one of the pages this shell has. The rest of the state
 * is deliberately not read -- an unconfirmed home or binding is what the refusal
 * exists to avoid guessing at.
 *
 * @param raw whatever the editor handed back
 * @returns the page to fill and the instance to file it under, or `null`
 */
function unreadablePageOf(
  raw: unknown,
): { readonly pageId: DrawablePage; readonly instanceId: string } | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;
  const pageId = record["pageId"];
  const page = DRAWABLE_PAGES.find((candidate) => candidate === pageId);

  if (page === undefined) return null;

  const instanceId = record["instanceId"];

  return {
    pageId: page,
    instanceId: typeof instanceId === "string" && instanceId !== "" ? instanceId : "unreadable",
  };
}

/**
 * The actions one refusal may offer.
 *
 * A transient engine failure can be answered by reconnecting; every other reason
 * is about a target that no longer exists where it was saved, and the one
 * recovery that can always be offered is a new conversation.
 *
 * @param reason why the restore failed
 * @returns the actions the notice may offer, in the page's own order
 */
function actionsFor(reason: PanelRestoreRefusalReason): readonly PanelRestoreAction[] {
  return reason === "engine" || reason === "disconnected"
    ? [RECONNECT_ACTION, NEW_CONVERSATION_ACTION]
    : [NEW_CONVERSATION_ACTION];
}

/**
 * @param reason why a restore is waiting or refused
 * @returns the refusal the document is told
 */
function failureFor(reason: PanelRestoreRefusalReason): PanelRestoreFailure {
  return { reason, actions: actionsFor(reason) };
}

/**
 * Build the serializer and the two facts the entry registers it with.
 *
 * The returned serializer is stateless: every restore is one panel, and two
 * restores of one conversation are two independent adoptions, because their
 * states carry different instance ids.
 *
 * @param ports the panel host, the window's home and the engine questions
 * @returns the decoder, the registration fact and the serializer
 */
export function createPanelRestore(ports: PanelRestorePorts): PanelRestorer {
  const log = ports.log ?? ((): void => undefined);

  /**
   * Take one restored panel over, or tell its document why it could not.
   *
   * Nothing here disposes the panel: the editor restored a tab the user had, and
   * the only thing a failed check may take away is its engine directions.
   *
   * @param panel the panel the editor restored
   * @param raw the state it kept
   */
  async function restore(panel: vscode.WebviewPanel, raw: unknown): Promise<void> {
    const state = decodePanelRestoreState(raw);

    if (state === null) {
      await restoreUnreadable(panel, raw);

      return;
    }

    const adoption = adoptState(panel, state);

    if (adoption === null) return;

    await run(panel, adoption, state);
  }

  /**
   * Take a panel over when its saved state names no identity this build can use.
   *
   * The state cannot be trusted, so neither its home nor its binding is carried
   * into the document: the page is drawn without either, the refusal says the
   * state was unreadable, and the reader is offered a fresh conversation. A state
   * that does not even name a page this shell draws has nothing to fill, so the
   * tab is left exactly as the editor made it and the refusal goes to the log
   * only.
   *
   * @param panel the panel the editor restored
   * @param raw the state it kept
   */
  async function restoreUnreadable(panel: vscode.WebviewPanel, raw: unknown): Promise<void> {
    const page = unreadablePageOf(raw);

    if (page === null) {
      log("PANEL_RESTORE_REFUSED", { reason: "state" });

      return;
    }

    const adoption =
      ports.host.adopt?.(panel, {
        pageId: page.pageId,
        params: {},
        home: null,
        instanceId: page.instanceId,
      }) ?? null;

    if (adoption === null) {
      log("PANEL_RESTORE_REFUSED", { reason: "state" });

      return;
    }

    await run(panel, adoption, null);
  }

  /**
   * Ask the host for one restored panel, filing it as the state names it.
   *
   * @param panel the panel the editor restored
   * @param state the decoded identity
   * @returns the adoption, or `null` when the host cannot honour it
   */
  function adoptState(panel: vscode.WebviewPanel, state: PanelRestoreState): PanelAdoption | null {
    const adoption =
      ports.host.adopt?.(panel, {
        pageId: state.pageId,
        params:
          state.target === null
            ? {}
            : { agentId: state.target.agentId, conversationId: state.target.conversationId },
        home: state.home,
        instanceId: state.instanceId,
      }) ?? null;

    if (adoption === null) {
      // A host that cannot take the panel over still must not close it: the
      // editor restored it, and the reader can close it themselves.
      log("PANEL_RESTORE_REFUSED", { reason: "target" });
    }

    return adoption;
  }

  /**
   * Drive one adopted panel from its skeleton to a confirmed binding, a refusal,
   * or a wait for the engine.
   *
   * @param panel the panel the editor restored
   * @param adoption the host's handle over it
   * @param state the decoded identity, or `null` when nothing usable was saved
   */
  async function run(
    panel: vscode.WebviewPanel,
    adoption: PanelAdoption,
    state: PanelRestoreState | null,
  ): Promise<void> {
    const cancelled = new AbortController();

    /** The three answers this restore can settle on. */
    let phase: "checking" | "waiting" | "refused" | "bound" = "checking";
    /** The refusal the document is currently showing, when it shows one. */
    let failure: PanelRestoreFailure | null = null;
    /** Whether a check is in flight, so two triggers cannot overlap. */
    let checking = false;
    /** Whether the connection changed while a check was in flight. */
    let connectionMoved = false;
    /** Whether a reader's reconnect is in flight. */
    let reconnecting = false;
    /** Whether the new-conversation command is in flight. */
    let opening = false;

    let inbound: { dispose(): void } | null = null;
    let unsubscribeConnection: (() => void) | null = null;

    /** @returns whether the panel is still there to be driven */
    const alive = (): boolean => !cancelled.signal.aborted && !adoption.disposed;

    const stopConnection = (): void => {
      unsubscribeConnection?.();
      unsubscribeConnection = null;
    };

    adoption.onDispose(() => {
      cancelled.abort();
      stopConnection();
      inbound?.dispose();
      inbound = null;
    });

    /** Bind the original target and tell the document its confirmed identity. */
    const confirm = (): void => {
      phase = "bound";
      stopConnection();
      inbound?.dispose();
      inbound = null;
      // Only a verified target is announced, and a build without a verifier
      // announces none: the panel is drawn, but no identity is claimed.
      adoption.bind(ports.verifyTarget === undefined ? null : state);
      log("PANEL_RESTORED", { page: state?.pageId ?? "unknown" });
    };

    /** Show the refusal for one reason and stop re-checking for it. */
    const refuse = (reason: PanelRestoreRefusalReason): void => {
      phase = "refused";
      failure = failureFor(reason);
      stopConnection();
      adoption.refuse(failure);
      log("PANEL_RESTORE_REFUSED", { reason });
    };

    /**
     * Keep the tab and wait for a real trigger: a connection change or the
     * reader's reconnect. A waiting panel announces nothing and boots nothing, so
     * the wait cannot become a loop.
     */
    const wait = (reason: PanelRestoreRefusalReason): void => {
      if (phase === "bound" || phase === "refused") return;

      phase = "waiting";

      if (failure === null || failure.reason !== reason) {
        failure = failureFor(reason);
        adoption.refuse(failure);
        log("PANEL_RESTORE_RETRY", { reason });
      }

      if (unsubscribeConnection !== null || ports.onConnectionChanged === undefined) return;

      try {
        unsubscribeConnection = ports.onConnectionChanged(() => {
          if (!alive() || phase !== "waiting") return;

          if (checking) {
            // The change is a real fact even though a check is already running;
            // it is re-read once that check lets go rather than dropped.
            connectionMoved = true;

            return;
          }

          if (state === null) return;

          void check(false, state);
        });
      } catch (error) {
        log("PANEL_RESTORE_CONNECTION_FAILED", {
          reason: error instanceof Error ? error.name : "unknown",
        });
      }
    };

    /**
     * Check the original target once and either bind it, wait for it, or refuse
     * it.
     *
     * @param retry whether a reader explicitly asked, so the engine may be forced
     *   to start where a plain connect would leave it failed
     * @param target the identity the panel was restored from
     */
    const check = async (retry: boolean, target: PanelRestoreState): Promise<void> => {
      if (!alive() || checking || phase === "bound" || phase === "refused") return;

      checking = true;

      try {
        const engine =
          ports.waitForEngine === undefined
            ? ({ kind: "connected" } as const)
            : await ports.waitForEngine(cancelled.signal, retry);

        if (!alive()) return;

        if (engine.kind !== "connected") {
          wait("engine");

          return;
        }

        const answer =
          ports.verifyTarget === undefined
            ? ({ kind: "ok" } as const)
            : await ports.verifyTarget(target, cancelled.signal);

        if (!alive()) return;

        switch (answer.kind) {
          case "ok":
            confirm();

            return;

          case "disconnected":
            // A disconnect is not a deletion: the tab keeps its skeleton and the
            // same target is checked again when a real trigger says the engine
            // is back.
            wait("disconnected");

            return;

          case "missing":
            refuse("missing");

            return;

          case "hidden":
            refuse("hidden");

            return;

          case "home-mismatch":
            refuse("home");

            return;
        }
      } catch (error) {
        if (!alive()) return;

        log("PANEL_RESTORE_FAILED", {
          reason: error instanceof Error ? error.name : "unknown",
        });
        wait("disconnected");
      } finally {
        checking = false;

        if (connectionMoved && alive() && phase === "waiting") {
          connectionMoved = false;
          void check(false, target);
        }
      }
    };

    /**
     * Run one of the two commands the notice is allowed to reach.
     *
     * @param command one of the shell's own command ids
     */
    const runCommand = async (command: string): Promise<void> => {
      try {
        // No argument: both commands refuse one, and the notice names no target
        // the reader did not already see.
        await vscode.commands.executeCommand(command);
      } catch (error) {
        log("PANEL_RESTORE_COMMAND_FAILED", {
          reason: error instanceof Error ? error.name : "unknown",
        });
      }
    };

    /**
     * Answer the reader's reconnect: run the command the shell already has, then
     * check the original target once more. A refusal the reader explicitly asks
     * to retry is reopened here; nothing else reopens a terminal refusal.
     */
    const reconnect = async (): Promise<void> => {
      if (!alive() || reconnecting) return;

      reconnecting = true;

      try {
        await runCommand(COMMAND_RECONNECT);

        // An unreadable state has no target to check, so the command is the
        // whole answer; the notice only offered a new conversation there.
        if (!alive() || state === null) return;

        if (phase === "refused") phase = "checking";

        await check(true, state);
      } finally {
        reconnecting = false;
      }
    };

    /** Answer the reader's new-conversation request with the shell's command. */
    const openNewConversation = async (): Promise<void> => {
      if (!alive() || opening) return;

      opening = true;

      try {
        await runCommand(COMMAND_NEW_CONVERSATION);
      } finally {
        opening = false;
      }
    };

    const onMessage = (raw: unknown): void => {
      if (!alive()) return;

      if (isReady(raw)) {
        // A document that (re)loads was not there for the first refusal; the
        // message is repeated without checking anything again.
        if (failure !== null && phase !== "bound") adoption.refuse(failure);

        return;
      }

      const action = actionOf(raw);

      if (action === RECONNECT_ACTION) {
        void reconnect();

        return;
      }

      if (action === NEW_CONVERSATION_ACTION) void openNewConversation();
    };

    try {
      inbound = panel.webview.onDidReceiveMessage(onMessage);
    } catch (error) {
      log("PANEL_RESTORE_LISTEN_FAILED", {
        reason: error instanceof Error ? error.name : "unknown",
      });
    }

    if (state === null) {
      // Nothing in the state may be trusted, so the document was filled with no
      // home and no binding; only a new conversation is offered.
      refuse("unknown");

      return;
    }

    // A page whose identity is the page alone -- settings and the domain pages --
    // is not home-scoped and has no conversation binding: it takes over its own
    // assembly directly, without waiting for an engine or a target this contract
    // never gave it.
    if (state.home === null) {
      confirm();

      return;
    }

    // The home first, after the persisted choice has been read. A restore that
    // compared before that read would refuse a home the window is about to
    // serve.
    let current: string;

    try {
      current = await ports.currentHome();
    } catch (error) {
      log("PANEL_RESTORE_FAILED", {
        reason: error instanceof Error ? error.name : "unknown",
      });
      wait("engine");

      return;
    }

    if (!alive()) return;

    if (!sameHome(state.home, current)) {
      // The new engine may hold a conversation with the same id; the tab is kept
      // and the notice says why, rather than being rebound or closed.
      refuse("home");

      return;
    }

    await check(false, state);
  }

  return {
    activationEvent: `onWebviewPanel:${PANEL_VIEW_TYPE}`,
    decode: (raw: unknown): PanelRestoreState | null => decodePanelRestoreState(raw),
    serializer: {
      deserializeWebviewPanel(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
        return restore(panel, state);
      },
    },
  };
}
