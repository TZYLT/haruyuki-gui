/**
 * The recovery view: taking over a panel the editor restored, and the entry the
 * reader gets when that panel cannot be brought back.
 *
 * A restore is not a creation. The editor builds the panel from its memory of
 * the window and hands it back, so the host's ordinary `open` path -- which
 * creates a tab -- is the wrong shape here. This module is the creation-free
 * path: it files a restored panel in the host's own map under an instance key,
 * fills its document, installs the disposal hook and hands back the small handle
 * the serializer drives.
 *
 * The handle is a state machine over one tab, and every arm but a confirmed one
 * keeps the tab where the user put it:
 *
 * - **bind** builds the engine directions and tells the document the identity the
 *   host confirmed. It is the only arm that subscribes to an engine.
 * - **refuse** tells the document, in its own message, that the restore could
 *   not be honoured: which reason, and which of the two recovery actions the
 *   entry may offer. It never claims an identity, so a failure is never drawn as
 *   a restored panel. The tab and its document stay.
 * - **abandon** closes the tab, and is only for a user who closed it or a state
 *   nothing can represent.
 *
 * Nothing here creates a panel, starts an engine or decides what a verified
 * target is: those belong to the host and the composition root. This module only
 * turns "the editor kept this panel" into one of those three arms.
 */

import * as vscode from "vscode";

import type { PageId } from "@haruyuki/ui";

import { COMMAND_NEW_CONVERSATION } from "../shared/channels.js";
import {
  assemblePanel,
  type AssembledPanel,
  type PanelAssemblyInput,
  type PanelLinkFactory,
  type PanelLog,
} from "./panel-assembly.js";
import {
  isPageOnlyRestorePageId,
  PANEL_RESTORE_REFUSED_KIND,
  PANEL_RESTORE_VERSION,
  type PanelRestoreAction,
  type PanelRestoreRefusalReason,
  type PanelRestoreRefusedMessage,
  type PanelRestoreState,
} from "../shared/panel-restore-state.js";
import { actionOf } from "./panel-messages.js";

/** Keep an invalidated tab available for recovery after its engine link is released. */
export function retainConversationRefusal(
  panel: vscode.WebviewPanel,
  reason: "missing" | "hidden",
  log: PanelLog,
): void {
  const message: PanelRestoreRefusedMessage = {
    kind: PANEL_RESTORE_REFUSED_KIND,
    reason,
    actions: ["newConversation"],
  };
  const post = (): void => {
    void Promise.resolve(panel.webview.postMessage(message)).catch(() => {
      log("PANEL_RESTORE_REFUSAL_POST_FAILED", { reason });
    });
  };
  const listener = panel.webview.onDidReceiveMessage((raw: unknown) => {
    if (typeof raw === "object" && raw !== null && "kind" in raw && raw.kind === "ready") post();
    if (actionOf(raw) === "newConversation") {
      void Promise.resolve(vscode.commands.executeCommand(COMMAND_NEW_CONVERSATION)).catch(() => {
        log("PANEL_RESTORE_RECOVERY_COMMAND_FAILED", { reason });
      });
    }
  });
  panel.onDidDispose(() => listener.dispose());
  post();
}

/** One refusal the serializer decided on. */
export interface PanelRestoreFailure {
  /** Why the original target could not be bound. */
  readonly reason: PanelRestoreRefusalReason;
  /** The actions the notice may offer for this reason. */
  readonly actions: readonly PanelRestoreAction[];
}

/**
 * The one panel a restore asks the host to take over.
 *
 * The state that crosses the serializer boundary is decoded into this shape
 * before it reaches the host: a target with a confirmed agent and conversation,
 * a home the panel belonged to, and the instance id that keeps two restored
 * views of one scope apart.
 */
export interface PanelAdoptTarget {
  /** The page the restored document must draw. */
  readonly pageId: PageId;
  /** The page's params, including the confirmed `agentId` and `conversationId`. */
  readonly params: Readonly<Record<string, unknown>>;
  /**
   * The engine home the panel belonged to when the editor kept it, or `null`
   * when the page is not home-scoped (settings and the domain pages).
   */
  readonly home: string | null;
  /** The view's own id, so two restores of one scope stay separate instances. */
  readonly instanceId: string;
}

/** One confirmed conversation binding, together with the home it belongs to. */
export interface PanelConversationScope {
  /** The engine home the panel was opened in. */
  readonly home: string;
  /** The agent the conversation belongs to. */
  readonly agentId: string;
  /** The conversation the panel shows. */
  readonly conversationId: string;
}

/** One restored panel, from the moment the host takes it over. */
export interface PanelAdoption {
  /** Whether the panel has been disposed; a pending engine wait must stop. */
  readonly disposed: boolean;
  /**
   * Build the engine directions, tell the document its confirmed identity and
   * announce the versions now.
   *
   * Deferred until the restored panel's engine is behind it and its target has
   * been checked: a `boot` posted before a link can answer it is a `ready`
   * nobody hears, and an identity posted before the check would be a claim this
   * host had not verified. Idempotent.
   *
   * @param state the identity the caller confirmed for this panel, or `null`
   *   when this build has no way to confirm one
   */
  bind(state: PanelRestoreState | null): void;
  /**
   * Give the panel up without claiming it was restored.
   *
   * Only for a user who closed it, or a state nothing can represent: a tab the
   * reader still has is not closed behind them.
   */
  abandon(): void;
  /**
   * Tell the document the restore could not be honoured.
   *
   * The message names the reason and the actions the notice may offer; no
   * identity is sent, so the panel is never drawn as one this host restored.
   * The panel is not disposed and no engine direction is built: a tab that lost
   * its conversation keeps showing where the reader was.
   *
   * @param failure why the target could not be bound, and what may be offered
   */
  refuse(failure: PanelRestoreFailure): void;
  /**
   * Run a listener once the panel is gone.
   *
   * @param listener what to run; called immediately when already disposed
   * @returns a function that removes the listener
   */
  onDispose(listener: () => void): () => void;
}

/** What the recovery view needs from the host that owns the panel map. */
export interface PanelRecoveryDeps {
  /** The host's open panels, page id then instance key. */
  readonly panels: Map<PageId, Map<string, AssembledPanel>>;
  /** The host's assembly, so a restored panel gets the same document and links. */
  readonly assemble: (input: PanelAssemblyInput) => AssembledPanel;
  /** The host's instance-key rule, so a restored slot means the same as an open. */
  readonly instanceKeyOf: (
    pageId: PageId,
    params: Readonly<Record<string, unknown>>,
  ) => string | null;
  /** Fill one panel's document with the page and its params. */
  readonly fillDocument: PanelAssemblyInput["fillDocument"];
  /** The host's link factory, when this build has a core behind the panels. */
  readonly createLink?: PanelLinkFactory;
  /** Diagnostic sink for the lifecycle this module owns. */
  readonly log: PanelLog;
}

/**
 * The identity this host can confirm for a panel it is about to show.
 *
 * Two shapes exist. A conversation or context page opened on an explicit pair
 * saves the home and the binding it was opened with, both known at the creation
 * site. A page whose identity is the page itself -- settings and the domain pages
 * -- saves the page and its instance with no home and no binding, because it is
 * drawn from the build rather than from an agent's work. A page opened without a
 * pair follows the window, and nothing about its binding is confirmed here --
 * claiming one would be exactly the guess the restore contract exists to prevent.
 *
 * @param input the page, its params, its home, instance key and minted id
 * @returns the identity to tell the document, or `null` when none is confirmed
 */
export function openedIdentity(input: {
  readonly pageId: PageId;
  readonly params: Readonly<Record<string, unknown>>;
  readonly home: string | null;
  readonly instanceKey: string | null;
  readonly mintedInstanceId: string;
}): PanelRestoreState | null {
  if (isPageOnlyRestorePageId(input.pageId)) {
    return {
      version: PANEL_RESTORE_VERSION,
      pageId: input.pageId,
      home: null,
      target: null,
      instanceId: input.mintedInstanceId,
    };
  }

  // The conversation and context pages are the two opened against a home by
  // this shell; another page's tab carries no home binding to confirm. A context
  // page opened from a front conversation carries the same confirmed pair, so it
  // writes the same v1 identity; one opened without a pair follows the window and
  // claims nothing.
  if (
    (input.pageId !== "conversation" && input.pageId !== "context") ||
    input.home === null ||
    input.instanceKey === null
  ) {
    return null;
  }

  const agentId = input.params["agentId"];
  const conversationId = input.params["conversationId"];

  if (
    typeof agentId !== "string" ||
    agentId === "" ||
    typeof conversationId !== "string" ||
    conversationId === ""
  ) {
    return null;
  }

  return {
    version: PANEL_RESTORE_VERSION,
    pageId: input.pageId,
    home: input.home,
    target: { agentId, conversationId },
    instanceId: input.instanceKey,
  };
}

/**
 * Take one restored panel over, filing it as its own instance.
 *
 * The panel itself was created by the editor; nothing here reaches
 * `createWebviewPanel`.
 *
 * @param deps the host's map, assembly, instance rule and document filler
 * @param panel the panel the editor restored
 * @param target the page, params, home and instance the state named
 * @returns the adoption, or `null` when the target cannot be honoured
 */
export function adoptRestoredPanel(
  deps: PanelRecoveryDeps,
  panel: vscode.WebviewPanel,
  target: PanelAdoptTarget,
): PanelAdoption | null {
  const { pageId, params, home, instanceId } = target;
  const agentId = params["agentId"];
  const conversationId = params["conversationId"];
  const hasTarget =
    typeof agentId === "string" &&
    agentId !== "" &&
    typeof conversationId === "string" &&
    conversationId !== "";

  // A home-scoped panel was opened on a pair that was in use, never on a pair
  // this host has to guess: without one, the document would be bound to whatever
  // the window serves now, which is exactly another conversation of the current
  // agent. A page that is not home-scoped (settings and the domain pages) carries
  // no binding and is adopted as it is.
  if (
    typeof instanceId !== "string" ||
    instanceId === "" ||
    (home !== null && (home === "" || !hasTarget))
  ) {
    deps.log("PANEL_RESTORE_REFUSED", { page: pageId, reason: "target" });

    return null;
  }

  const byPage = deps.panels.get(pageId) ?? new Map<string, AssembledPanel>();
  const targetKey = deps.instanceKeyOf(pageId, params);
  const base = targetKey ?? "";

  // A restored view is its own instance even when it shows the same page and the
  // same conversation as another view: the state's instance id is what keeps two
  // restored documents of one scope from filing themselves under one key, which
  // would let the second replace the first on screen.
  let instanceKey = `${base}\u0000restored:${instanceId}`;
  let suffix = 1;

  while (byPage.has(instanceKey)) {
    suffix += 1;
    instanceKey = `${base}\u0000restored:${instanceId}#${String(suffix)}`;
  }

  const live = deps.assemble({
    panel,
    pageId,
    params,
    instanceKey,
    home,
    targetKey,
    log: deps.log,
    fillDocument: deps.fillDocument,
    ...(deps.createLink === undefined ? {} : { createLink: deps.createLink, deferLink: true }),
  });

  byPage.set(instanceKey, live);
  deps.panels.set(pageId, byPage);

  let disposed = false;
  let bound = false;
  const disposeListeners = new Set<() => void>();

  panel.onDidDispose(() => {
    const open = deps.panels.get(pageId);
    const current = open?.get(instanceKey);

    if (current?.panel !== panel) return;

    open?.delete(instanceKey);

    if (open !== undefined && open.size === 0) deps.panels.delete(pageId);

    current.release();
    disposed = true;

    for (const listener of [...disposeListeners]) listener();

    disposeListeners.clear();
    deps.log("PANEL_DISPOSED", { page: pageId });
  });

  deps.log("PANEL_RESTORE_ADOPTED", { page: pageId });

  return {
    get disposed(): boolean {
      return disposed;
    },
    bind(state: PanelRestoreState | null): void {
      if (disposed || bound) return;

      bound = true;
      live.bind();

      // The identity goes out only through the document's own assembly: the same
      // post and the same `ready` resend as a freshly opened panel. A restore
      // this build could not confirm sends nothing.
      if (state !== null) live.identify(state);

      live.activate();
    },
    abandon(): void {
      if (disposed) return;

      live.release();
      // The dismissal runs the listener above, which removes the entry and
      // releases what had already been released -- both are idempotent.
      panel.dispose();
    },
    refuse(failure: PanelRestoreFailure): void {
      if (disposed) return;

      const message: PanelRestoreRefusedMessage = {
        kind: PANEL_RESTORE_REFUSED_KIND,
        reason: failure.reason,
        actions: failure.actions,
      };

      try {
        // The refusal travels as its own message family, not as an identity: a
        // document that receives this knows the restore failed, and the notice
        // it draws never claims the target was confirmed.
        void panel.webview.postMessage(message);
      } catch {
        // A disposed panel refuses the message; there is nothing to retry.
        deps.log("PANEL_RESTORE_REFUSAL_POST_FAILED", { page: pageId, reason: failure.reason });
      }
    },
    onDispose(listener: () => void): () => void {
      if (disposed) {
        listener();

        return (): void => undefined;
      }

      disposeListeners.add(listener);

      return (): void => {
        disposeListeners.delete(listener);
      };
    },
  };
}
