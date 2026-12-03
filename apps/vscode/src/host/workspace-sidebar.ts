/**
 * The workspace sidebar's host-side provider.
 *
 * The sidebar is a webview view beside the editor. This module owns the facts
 * and the message family; it does not create the view, read an HTML template,
 * start the core child or open a panel. Those belong to the extension entry and
 * the composition root, which hand this module plain seams instead:
 *
 *   runtime     the existing `WorkspaceRuntime` connection and its retry verb.
 *   selection   the current agent and conversation, subscribed once.
 *   status     the four band figures, read from the shell's existing facts.
 *   pages      the command layer's entries, already named by catalogue key.
 *   execute    the editor's command executor, so a click reaches a real command.
 *   webview    the resolved view's post/listen pair, attached when it exists.
 *
 * Why the provider does not subscribe to session frames here
 *   The band's figures come from facts the shell already folds (device state,
 *   context reading, approval counts), and the layer that owns those facts is
 *   the one that knows when they move. Making this module subscribe to a second
 *   copy of that store would be a second answer to "what is the current
 *   permission tier". It reads the injected status source and is refreshed by
 *   whoever owns those events; the one subscription it does own is the agent and
 *   scope selection, because every state needs that pair and re-reading it on
 *   each refresh would be a poll.
 *
 * Why a message is validated here and dropped rather than thrown
 *   The webview's message event is a browser door: a stale document, an
 *   injected script or a reload race can deliver a shape this build does not
 *   know. A provider that threw would take the extension host down over one bad
 *   message, so every unknown or malformed message returns `false` and is
 *   reported under a fixed log code. The document already guards its own side
 *   with the same family's strict readers.
 *
 * Why the state carries resolved labels
 *   The host owns the catalogue and the editor's language. Resolving page titles
 *   and unavailable reasons here keeps this document free of translation keys
 *   and keeps one sentence per concept: the command layer names a key, this
 *   module resolves it, the document draws it.
 */

import type { ContextView } from "@haruyuki/protocol";

import type { WorkspaceConnection } from "./controller-contract.js";
import { presentWorkspaceSidebar } from "./workspace-sidebar-presentation.js";
import type { WorkspaceSidebarRunnable } from "./workspace-sidebar-presentation.js";
import {
  WORKSPACE_SIDEBAR_COMMAND,
  WORKSPACE_SIDEBAR_RECEIPT,
  WORKSPACE_SIDEBAR_STATE,
  isWorkspaceSidebarReady,
  readWorkspaceSidebarCommand,
  type WorkspaceSidebarCommandMessage,
  type WorkspaceSidebarCopy,
  type WorkspaceSidebarPageEntry,
  type WorkspaceSidebarPermissionReceipt,
  type WorkspaceSidebarRecovery,
  type WorkspaceSidebarState,
} from "../shared/workspace-sidebar.js";

/** The permission tier, context, approvals and concurrency a state carries. */
export interface WorkspaceSidebarStatusReading {
  /** The engine's permission mode, or `null` when nobody reported one. */
  readonly permissionMode: string | null;
  /**
   * Whether this shell can open the tier's settings target.
   *
   * A tier can be known and still not writable here; that is a different fact
   * from an unknown tier, and the two are drawn differently.
   */
  readonly permissionWritable: boolean;
  /** Catalogue key explaining why the tier cannot be changed, when it cannot. */
  readonly permissionReasonKey: string | null;
  /** The conversation's context reading, or `null` when there is none. */
  readonly context: ContextView | null;
  /** Waiting approval count, or `null` when nobody reported one. */
  readonly pendingApprovals: number | null;
  /** Concurrent work, or `null` when nobody reported it. */
  readonly concurrency: number | null;
}

/**
 * Where the band's figures come from.
 *
 * `subscribe` is optional: a shell that pushes its facts through a different
 * event path calls {@link WorkspaceSidebarProvider.refresh} instead, and a test
 * can drive the provider by rewriting the reading and refreshing it.
 */
export interface WorkspaceSidebarStatusSource {
  read(): WorkspaceSidebarStatusReading;
  subscribe?(listener: () => void): () => void;
}

/** One agent as the header draws it. */
export interface WorkspaceSidebarAgentFact {
  /** The engine's id; also the fallback when the agent has no name. */
  readonly id: string;
  /** The agent's name, or `null` when it was created without one. */
  readonly name: string | null;
  /** The engine's description, or `null` when it sent none. */
  readonly description: string | null;
}

/** The four layouts a selection state projects onto. */
export type WorkspaceSidebarSelectionPhase = "loading" | "empty" | "ready" | "error";

/**
 * The current selection, including the phase that says why it has no agent.
 *
 * A `null` agent alone cannot tell "the listing is still resolving" from "the
 * engine has no agents" from "the read failed", and the difference is exactly
 * what the sidebar draws. The phase is therefore part of the reading, projected
 * from the agent-scope owner's own state:
 *
 *   resolving/idle -> `loading`   empty -> `empty`
 *   ready          -> `ready`     failed/unknown/lost -> `error`
 *
 * The projection lives with the shell that owns the scope owner; the provider
 * only reads the four values and never guesses from a missing agent.
 */
export interface WorkspaceSidebarSelectionReading {
  /** The chosen agent, or `null` when none is chosen or the listing has no row. */
  readonly agent: WorkspaceSidebarAgentFact | null;
  /** The stable id of the chosen agent, or `null`. */
  readonly agentId: string | null;
  /** The conversation the workspace targets, or `null` when it targets none. */
  readonly conversationId: string | null;
  /** Which of the four layouts the selection owner's state projects onto. */
  readonly phase: WorkspaceSidebarSelectionPhase;
  /** The owner's own sentence when the phase is not ready. */
  readonly detail?: string;
  /** What the owner says the reader can do; absent when it says nothing. */
  readonly recovery?: WorkspaceSidebarRecovery;
}

/**
 * The agent and scope facts, and their one subscription.
 *
 * One `subscribe` call per provider is the rule: the id, the display fields and
 * the phase travel together in one reading, so two subscriptions would be two
 * chances for the header to show one agent while the band reads another.
 */
export interface WorkspaceSidebarSelection {
  current(): WorkspaceSidebarSelectionReading;
  subscribe(listener: (reading: WorkspaceSidebarSelectionReading) => void): () => void;
}

/**
 * The part of the shell's workspace runtime this provider uses.
 *
 * Deliberately narrower than `WorkspaceRuntime`: the sidebar does not invoke a
 * capability or observe frames, and naming only what it reads keeps the provider
 * testable with a three-method fake.
 */
export interface WorkspaceSidebarRuntime {
  connection(): WorkspaceConnection;
  connect(retry?: boolean): Promise<WorkspaceConnection>;
  onConnectionChanged(listener: () => void): () => void;
}

/**
 * The home, agent and conversation a permission request is about.
 */
export interface WorkspaceSidebarPermissionScope {
  /** The adopted engine home the runtime is connected to. */
  readonly home: string;
  /** The agent whose settings own the permission tier. */
  readonly agentId: string;
  /** The conversation whose settings target is selected. */
  readonly conversationId: string;
}

/** The executor a click reaches. `vscode.commands.executeCommand` fits it. */
export interface WorkspaceSidebarCommandExecutor {
  (command: string, args: readonly unknown[]): unknown;
}

/** The members of a resolved webview this provider drives. */
export interface WorkspaceSidebarWebview {
  /** Post one message into the document. */
  postMessage(message: unknown): unknown;
  /** Listen for the document's messages. */
  onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void };
}

/** One resolved sidebar view; the actual `vscode.WebviewView` fits it. */
export interface WorkspaceSidebarViewLike {
  readonly webview: WorkspaceSidebarWebview;
}

/** Diagnostic sink: a code and non-payload fields, never a message body. */
export type WorkspaceSidebarLog = (code: string, detail?: Record<string, unknown>) => void;

/** Everything the provider needs, all injected. */
export interface WorkspaceSidebarProviderOptions {
  /** The existing workspace connection. */
  readonly runtime: WorkspaceSidebarRuntime;
  /** The agent and scope facts. Subscribed once, here. */
  readonly selection: WorkspaceSidebarSelection;
  /** The four band figures. */
  readonly status: WorkspaceSidebarStatusSource;
  /**
   * The entries the command layer publishes.
   *
   * A function rather than a snapshot so a build that changes its command table
   * while the window is open is read fresh on every state, without this module
   * holding a copy that can drift.
   */
  readonly pages: () => readonly WorkspaceSidebarPageEntry[];
  /** Resolve one catalogue key. The host binds its own translator. */
  readonly translate: (key: string) => string;
  /** Every visible word that is not an entry title. */
  readonly copy: WorkspaceSidebarCopy;
  /** `vscode.env.language`, for shared components that format figures. */
  readonly locale: string;
  /** Run one editor command; never creates a panel itself. */
  readonly executeCommand: WorkspaceSidebarCommandExecutor;
  /**
   * Open the real settings target for this view's own scope.
   *
   * The scope is read here from the runtime's connection and the selection --
   * never from the document's message -- so a click can only act on the pair the
   * host is already showing. The entry binds this to the controller's
   * conversation-settings opener, whose permission path performs and reads back
   * the write.
   */
  readonly openPermission?: (scope: WorkspaceSidebarPermissionScope) => unknown;
  /** Open the real agent switcher, when this build has one. */
  readonly switchAgent?: () => unknown;
  /** Diagnostic sink. */
  readonly log?: WorkspaceSidebarLog;
}

/** The handle the extension entry keeps. */
export interface WorkspaceSidebarProvider {
  /**
   * Attach one resolved view.
   *
   * Called from `resolveWebviewView`. The returned disposable releases this
   * view's message listener; the provider's own subscriptions live until
   * {@link WorkspaceSidebarProvider.dispose}, so a view hidden and resolved
   * again reuses the same facts instead of building a second store.
   *
   * @param view the resolved webview view
   * @returns this attachment's disposable
   */
  attach(view: WorkspaceSidebarViewLike): { dispose(): void };
  /** The state the provider would post now, without posting it. */
  state(): WorkspaceSidebarState;
  /**
   * Re-read every fact and publish if the reading moved.
   *
   * The entry calls it after a session or settings event the status source does
   * not subscribe to. Done twice with the same facts, it posts nothing.
   *
   * @returns the state it read
   */
  refresh(): WorkspaceSidebarState;
  /**
   * Offer one message from the document.
   *
   * @param raw the message, unvalidated
   * @returns whether it belonged to this family
   */
  receive(raw: unknown): boolean;
  /** Stop every subscription and detach the view. Idempotent. */
  dispose(): void;
}

/** Log code: a message of an unknown family arrived. */
export const WORKSPACE_SIDEBAR_MESSAGE_DROPPED = "WORKSPACE_SIDEBAR_MESSAGE_DROPPED";

/** Log code: a known message carried a malformed body. */
export const WORKSPACE_SIDEBAR_COMMAND_DROPPED = "WORKSPACE_SIDEBAR_COMMAND_DROPPED";

/** Log code: a command named an entry the current state does not contain. */
export const WORKSPACE_SIDEBAR_ENTRY_UNKNOWN = "WORKSPACE_SIDEBAR_ENTRY_UNKNOWN";

/** Log code: an unavailable entry was activated anyway. */
export const WORKSPACE_SIDEBAR_ENTRY_UNAVAILABLE = "WORKSPACE_SIDEBAR_ENTRY_UNAVAILABLE";

/** Log code: an available entry has no command to run. */
export const WORKSPACE_SIDEBAR_COMMAND_MISSING = "WORKSPACE_SIDEBAR_COMMAND_MISSING";

/** Log code: the editor refused or failed a command. */
export const WORKSPACE_SIDEBAR_COMMAND_FAILED = "WORKSPACE_SIDEBAR_COMMAND_FAILED";

/** Log code: no agent switcher is bound in this build. */
export const WORKSPACE_SIDEBAR_SWITCH_UNBOUND = "WORKSPACE_SIDEBAR_SWITCH_UNBOUND";

/** Log code: the bound agent switcher refused or failed. */
export const WORKSPACE_SIDEBAR_SWITCH_FAILED = "WORKSPACE_SIDEBAR_SWITCH_FAILED";

/** Log code: no permission opener is bound in this build. */
export const WORKSPACE_SIDEBAR_PERMISSION_UNBOUND = "WORKSPACE_SIDEBAR_PERMISSION_UNBOUND";

/** Log code: the permission opener has no complete host scope to act on. */
export const WORKSPACE_SIDEBAR_PERMISSION_SCOPE_MISSING =
  "WORKSPACE_SIDEBAR_PERMISSION_SCOPE_MISSING";

/** Log code: the bound permission opener refused or failed. */
export const WORKSPACE_SIDEBAR_PERMISSION_FAILED = "WORKSPACE_SIDEBAR_PERMISSION_FAILED";

/** Log code: the runtime's retry verb failed. */
export const WORKSPACE_SIDEBAR_RETRY_FAILED = "WORKSPACE_SIDEBAR_RETRY_FAILED";

/** Log code: a fact source threw while being read. */
export const WORKSPACE_SIDEBAR_FACTS_UNREADABLE = "WORKSPACE_SIDEBAR_FACTS_UNREADABLE";

/** Log code: posting a state into the document failed. */
export const WORKSPACE_SIDEBAR_POST_FAILED = "WORKSPACE_SIDEBAR_POST_FAILED";

/** Log code: the view's message listener could not be installed. */
export const WORKSPACE_SIDEBAR_ATTACH_FAILED = "WORKSPACE_SIDEBAR_ATTACH_FAILED";

/**
 * A non-empty string, or `null`.
 *
 * @param value an untrusted field
 * @returns the trimmed text, when it has some
 */
function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" ? null : trimmed;
}

/**
 * A count that is safe to draw, or `null`.
 *
 * @param value an untrusted field
 * @returns the count, or `null`
 */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Whether two readings render the same state, ignoring the revision.
 *
 * @param state the state about to be posted
 * @returns its fingerprint
 */
function fingerprintOf(state: WorkspaceSidebarState): string {
  return JSON.stringify({ ...state, revision: 0 });
}

/**
 * Invoke a sink that may return a promise, without letting a rejection escape.
 *
 * @param run the sink
 * @param onFailure reported when it throws or rejects
 */
function settle(run: () => unknown, onFailure: () => void): void {
  try {
    const result = run();

    if (
      typeof result === "object" &&
      result !== null &&
      typeof (result as { then?: unknown }).then === "function"
    ) {
      void Promise.resolve(result).catch(onFailure);
    }
  } catch {
    onFailure();
  }
}

/**
 * The layout one connection and one selection answer.
 *
 * The selection's own phase is read before the agent: an engine that connected
 * while the agent listing is still resolving is not "empty", and a listing that
 * failed is not "no agent". Only the connected arm lets the selection decide
 * between ready, empty and error.
 *
 * @param connection the runtime's current connection
 * @param selection the agent-scope owner's projected reading
 * @returns the layout
 */
function phaseOf(
  connection: WorkspaceConnection,
  selection: WorkspaceSidebarSelectionReading,
): WorkspaceSidebarState["phase"] {
  if (connection.phase === "failed" || connection.phase === "disconnected") return "error";
  if (connection.phase !== "connected") return "loading";

  switch (selection.phase) {
    case "ready":
      return selection.agent !== null || selection.agentId !== null ? "ready" : "empty";
    case "empty":
      return "empty";
    case "loading":
      return "loading";
    case "error":
      return "error";
    default:
      return "error";
  }
}

/**
 * Build the provider.
 *
 * @param options the injected seams
 * @returns the provider
 */
export function createWorkspaceSidebarProvider(
  options: WorkspaceSidebarProviderOptions,
): WorkspaceSidebarProvider {
  const log: WorkspaceSidebarLog = options.log ?? ((): void => undefined);

  /** Report one diagnostic without letting a hostile sink break the provider. */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      log(code, detail);
    } catch {
      // A logger that throws is a broken logger, not a broken sidebar.
    }
  }

  /** The resolved command for each entry id, rebuilt with every state. */
  let commands: ReadonlyMap<string, WorkspaceSidebarRunnable> = new Map();

  /** The view currently attached, and its listener. */
  let attachment: {
    readonly view: WorkspaceSidebarViewLike;
    readonly listener: { dispose(): void } | null;
  } | null = null;

  /** Whether the current document announced itself and may be posted to. */
  let ready = false;

  /** The fingerprint last posted, so an unchanged reading posts nothing twice. */
  let lastFingerprint: string | null = null;

  /** Monotonic state revision. */
  let revision = 0;

  let disposed = false;

  /** @returns the current selection reading, or an empty one when it cannot be read */
  function readSelection(): WorkspaceSidebarSelectionReading {
    try {
      return options.selection.current();
    } catch {
      report(WORKSPACE_SIDEBAR_FACTS_UNREADABLE, { fact: "selection" });

      return {
        agent: null,
        agentId: null,
        conversationId: null,
        phase: "error",
      };
    }
  }

  /**
   * @returns the current connection, or a failed one when the runtime refused
   */
  function readConnection(): WorkspaceConnection {
    try {
      return options.runtime.connection();
    } catch {
      report(WORKSPACE_SIDEBAR_FACTS_UNREADABLE, { fact: "connection" });

      return { home: "", generation: 0, phase: "failed" };
    }
  }

  /** @returns the band reading, all unknown when the source cannot be read */
  function readStatus(): WorkspaceSidebarStatusReading {
    try {
      const reading = options.status.read();

      return {
        permissionMode: textOf(reading.permissionMode),
        permissionWritable: reading.permissionWritable === true,
        permissionReasonKey: textOf(reading.permissionReasonKey),
        context: reading.context,
        pendingApprovals: countOf(reading.pendingApprovals),
        concurrency: countOf(reading.concurrency),
      };
    } catch {
      report(WORKSPACE_SIDEBAR_FACTS_UNREADABLE, { fact: "status" });

      return {
        permissionMode: null,
        permissionWritable: false,
        permissionReasonKey: null,
        context: null,
        pendingApprovals: null,
        concurrency: null,
      };
    }
  }

  /**
   * Resolve one catalogue key, falling back to the key when the translator fails.
   *
   * @param key the catalogue key
   * @returns the sentence, or the key itself
   */
  function resolve(key: string): string {
    try {
      return options.translate(key);
    } catch {
      report(WORKSPACE_SIDEBAR_FACTS_UNREADABLE, { fact: "translate" });

      return key;
    }
  }

  /** @returns the page entries, the external action and the runnable commands */
  function readPages(): ReturnType<typeof presentWorkspaceSidebar> {
    let entries: readonly WorkspaceSidebarPageEntry[];

    try {
      entries = options.pages();
    } catch {
      report(WORKSPACE_SIDEBAR_FACTS_UNREADABLE, { fact: "pages" });

      return { pages: [], external: null, commands: new Map() };
    }

    return presentWorkspaceSidebar({
      entries,
      resolve,
      unavailable: options.copy.unavailable,
    });
  }

  /**
   * Build the state from the current facts.
   *
   * @returns the state, with a fresh revision
   */
  function build(): WorkspaceSidebarState {
    const connection = readConnection();
    const selection = readSelection();
    const phase = phaseOf(connection, selection);
    const read = readStatus();
    const listed = readPages();

    commands = listed.commands;
    revision += 1;

    const agentId = textOf(selection.agentId) ?? textOf(selection.agent?.id);
    const agent =
      phase === "ready" && agentId !== null
        ? {
            name: textOf(selection.agent?.name) ?? agentId,
            description: textOf(selection.agent?.description),
          }
        : null;

    const permissionReason = !read.permissionWritable
      ? read.permissionReasonKey === null
        ? phase === "ready"
          ? textOf(options.copy.permissionReadOnly)
          : null
        : (textOf(resolve(read.permissionReasonKey)) ?? textOf(options.copy.permissionReadOnly))
      : null;

    // A lost connection is its own arm: name its detail and ask for a
    // reconnection even when the selection still remembers a listing failure.
    // A connected engine's listing failure keeps the selection's arm and retry.
    const lost = connection.phase === "failed" || connection.phase === "disconnected";
    const failure =
      phase !== "error"
        ? null
        : lost
          ? {
              detail: textOf(connection.detail) ?? textOf(selection.detail),
              recovery: "reconnect" as const,
            }
          : {
              detail: textOf(selection.detail) ?? textOf(connection.detail),
              recovery: selection.recovery ?? "retry",
            };
    const error = failure === null ? null : failure.detail;
    const recovery = failure === null ? null : failure.recovery;

    return {
      kind: WORKSPACE_SIDEBAR_STATE,
      revision,
      phase,
      locale: options.locale,
      copy: options.copy,
      agent,
      band: {
        permissionMode: phase === "ready" ? read.permissionMode : null,
        permissionWritable: phase === "ready" && read.permissionWritable,
        permissionReason: permissionReason ?? null,
        context: phase === "ready" ? read.context : null,
        pendingApprovals: phase === "ready" ? read.pendingApprovals : null,
        concurrency: phase === "ready" ? read.concurrency : null,
      },
      pages: listed.pages,
      external: listed.external,
      error,
      recovery,
    };
  }

  /**
   * Post the state into the attached document, when one is ready.
   *
   * @param force post even when the reading has not moved
   * @returns the state that was built
   */
  function publish(force: boolean): WorkspaceSidebarState {
    const state = build();

    if (!ready || attachment === null || disposed) return state;

    const fingerprint = fingerprintOf(state);

    if (!force && fingerprint === lastFingerprint) return state;

    lastFingerprint = fingerprint;

    try {
      attachment.view.webview.postMessage(state);
    } catch {
      report(WORKSPACE_SIDEBAR_POST_FAILED, {});
    }

    return state;
  }

  /**
   * Run one entry's command through the injected executor.
   *
   * @param command the command id
   * @param args the arguments the command layer supplied
   */
  function run(command: string, args: readonly unknown[]): void {
    settle(
      () => options.executeCommand(command, args),
      () => {
        report(WORKSPACE_SIDEBAR_COMMAND_FAILED, { command });
      },
    );
  }

  /**
   * The host's own selected scope, or `null` when it is not complete.
   *
   * Read from the runtime and the selection, never from a message. A document
   * cannot name a target, so a stray command cannot select another agent's
   * settings.
   *
   * @returns the three identities the settings opener needs
   */
  function permissionScope(): WorkspaceSidebarPermissionScope | null {
    const connection = readConnection();
    const selection = readSelection();
    const home = textOf(connection.home);
    const agentId = textOf(selection.agentId) ?? textOf(selection.agent?.id);
    const conversationId = textOf(selection.conversationId);

    if (home === null || agentId === null || conversationId === null) return null;

    return { home, agentId, conversationId };
  }

  /**
   * Post one permission receipt, when a document is ready to receive it.
   *
   * @param receipt the answer to one permission request
   */
  function postReceipt(receipt: WorkspaceSidebarPermissionReceipt): void {
    if (!ready || attachment === null || disposed) return;

    try {
      attachment.view.webview.postMessage(receipt);
    } catch {
      report(WORKSPACE_SIDEBAR_POST_FAILED, {});
    }
  }

  /** @param command one validated command from the document */
  function handleCommand(command: WorkspaceSidebarCommandMessage): void {
    if (command.command === "retry") {
      try {
        const result = options.runtime.connect(true);

        if (
          typeof result === "object" &&
          result !== null &&
          typeof (result as { then?: unknown }).then === "function"
        ) {
          void Promise.resolve(result).then(
            () => {
              publish(false);
            },
            () => {
              report(WORKSPACE_SIDEBAR_RETRY_FAILED, {});
              publish(false);
            },
          );
        } else {
          publish(false);
        }
      } catch {
        report(WORKSPACE_SIDEBAR_RETRY_FAILED, {});
        publish(false);
      }

      return;
    }

    if (command.command === "open-permission") {
      const opener = options.openPermission;

      if (opener === undefined) {
        report(WORKSPACE_SIDEBAR_PERMISSION_UNBOUND, {});
        postReceipt({
          kind: WORKSPACE_SIDEBAR_RECEIPT,
          command: "open-permission",
          status: "unavailable",
          reason: textOf(options.copy.permissionReadOnly),
        });

        return;
      }

      const scope = permissionScope();

      if (scope === null) {
        report(WORKSPACE_SIDEBAR_PERMISSION_SCOPE_MISSING, {});
        postReceipt({
          kind: WORKSPACE_SIDEBAR_RECEIPT,
          command: "open-permission",
          status: "unavailable",
          reason: textOf(options.copy.permissionReadOnly),
        });

        return;
      }

      try {
        const result = opener(scope);

        if (
          typeof result === "object" &&
          result !== null &&
          typeof (result as { then?: unknown }).then === "function"
        ) {
          void Promise.resolve(result).then(
            () => {
              postReceipt({
                kind: WORKSPACE_SIDEBAR_RECEIPT,
                command: "open-permission",
                status: "opened",
                reason: null,
              });
            },
            () => {
              report(WORKSPACE_SIDEBAR_PERMISSION_FAILED, {});
              postReceipt({
                kind: WORKSPACE_SIDEBAR_RECEIPT,
                command: "open-permission",
                status: "unavailable",
                reason: textOf(options.copy.permissionReadOnly),
              });
            },
          );
        } else {
          postReceipt({
            kind: WORKSPACE_SIDEBAR_RECEIPT,
            command: "open-permission",
            status: "opened",
            reason: null,
          });
        }
      } catch {
        report(WORKSPACE_SIDEBAR_PERMISSION_FAILED, {});
        postReceipt({
          kind: WORKSPACE_SIDEBAR_RECEIPT,
          command: "open-permission",
          status: "unavailable",
          reason: textOf(options.copy.permissionReadOnly),
        });
      }

      return;
    }

    if (command.command === "switch-agent") {
      const switcher = options.switchAgent;

      if (switcher === undefined) {
        report(WORKSPACE_SIDEBAR_SWITCH_UNBOUND, {});

        return;
      }

      settle(
        () => switcher(),
        () => {
          report(WORKSPACE_SIDEBAR_SWITCH_FAILED, {});
        },
      );

      return;
    }

    const state = build();
    const entry =
      state.pages.find((candidate) => candidate.id === command.entryId) ??
      (state.external?.id === command.entryId ? state.external : null);

    if (entry === null) {
      report(WORKSPACE_SIDEBAR_ENTRY_UNKNOWN, { entry: command.entryId });

      return;
    }

    if (!entry.available) {
      report(WORKSPACE_SIDEBAR_ENTRY_UNAVAILABLE, { entry: command.entryId });

      return;
    }

    const commandToRun = commands.get(command.entryId);

    if (commandToRun === undefined) {
      report(WORKSPACE_SIDEBAR_COMMAND_MISSING, { entry: command.entryId });

      return;
    }

    run(commandToRun.command, commandToRun.arguments);
  }

  // The one selection subscription. It carries both the agent and the scope, so
  // the header and the band cannot be updated by two different reads.
  let stopSelection: (() => void) | null = null;

  try {
    stopSelection = options.selection.subscribe(() => {
      publish(false);
    });
  } catch {
    report(WORKSPACE_SIDEBAR_FACTS_UNREADABLE, { fact: "selection.subscribe" });
  }

  let stopConnection: (() => void) | null = null;

  try {
    stopConnection = options.runtime.onConnectionChanged(() => {
      publish(false);
    });
  } catch {
    report(WORKSPACE_SIDEBAR_FACTS_UNREADABLE, { fact: "connection.subscribe" });
  }

  let stopStatus: (() => void) | null = null;

  if (options.status.subscribe !== undefined) {
    try {
      stopStatus = options.status.subscribe(() => {
        publish(false);
      });
    } catch {
      report(WORKSPACE_SIDEBAR_FACTS_UNREADABLE, { fact: "status.subscribe" });
    }
  }

  /** Release the attached document's listener. */
  function detach(): void {
    if (attachment === null) return;

    try {
      attachment.listener?.dispose();
    } catch {
      // A view that already disposed its listener has nothing left to release.
    }

    attachment = null;
    ready = false;
    lastFingerprint = null;
  }

  const provider: WorkspaceSidebarProvider = {
    attach(view: WorkspaceSidebarViewLike): { dispose(): void } {
      if (disposed) return { dispose: (): void => undefined };

      detach();

      let listener: { dispose(): void } | null = null;

      try {
        listener = view.webview.onDidReceiveMessage((raw: unknown) => {
          provider.receive(raw);
        });
      } catch {
        report(WORKSPACE_SIDEBAR_ATTACH_FAILED, {});
      }

      attachment = { view, listener };

      // A new document has not announced itself yet. The ready message is what
      // releases the first state, so a view that is still loading its HTML is
      // not sent a state it would never receive.
      ready = false;

      return {
        dispose: (): void => {
          if (attachment?.view !== view) return;

          detach();
        },
      };
    },

    state(): WorkspaceSidebarState {
      return build();
    },

    refresh(): WorkspaceSidebarState {
      return publish(false);
    },

    receive(raw: unknown): boolean {
      if (disposed) return false;

      try {
        if (isWorkspaceSidebarReady(raw)) {
          ready = true;
          publish(true);

          return true;
        }

        const kind = (raw as { readonly kind?: unknown } | null)?.kind;

        if (kind === WORKSPACE_SIDEBAR_COMMAND) {
          const command = readWorkspaceSidebarCommand(raw);

          if (command === null) {
            report(WORKSPACE_SIDEBAR_COMMAND_DROPPED, {});

            return false;
          }

          handleCommand(command);

          return true;
        }

        report(WORKSPACE_SIDEBAR_MESSAGE_DROPPED, {
          kind: typeof kind === "string" ? kind : typeof kind,
        });

        return false;
      } catch {
        report(WORKSPACE_SIDEBAR_COMMAND_DROPPED, {});

        return false;
      }
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      detach();

      for (const stop of [stopSelection, stopConnection, stopStatus]) {
        if (stop === null) continue;

        try {
          stop();
        } catch {
          // A subscription that has already ended is not a reason to refuse the
          // rest of the teardown.
        }
      }

      stopSelection = null;
      stopConnection = null;
      stopStatus = null;
    },
  };

  return provider;
}
