/**
 * The workspace's reading of the mod commands a runtime declared, and the one
 * entry that asks the main process to run one.
 *
 * Why the reading is a projection of the real selector
 *   The declarations arrive on the device frames and are folded by the session
 *   store into `view.modCommands`, scoped to one agent and one conversation. That
 *   selector is the only source this module reads: a copy folded here from raw
 *   device frames would be a second answer to "what did this runtime declare",
 *   and the two would disagree the first time a reload moved one of them. So the
 *   module submits the same `session.subscribe` a page submits, keeps the
 *   highest revision it has applied, and republishes what the selector answered.
 *
 * Why nothing here decides whether a command may run
 *   That decision needs the live connection generation, the current declaration
 *   and the engine's capability answer, and all three are the main process's. The
 *   only authority is the shared mod command actions behind the run channel. This
 *   module's job stops at the surface: it shows the projection, disables an entry
 *   it has no current reading for, and translates the answer back into the three
 *   states a page draws. A local check that this module *has* a reading is not a
 *   second opinion about the connection: it is the same "do not offer what I
 *   cannot describe" rule the projection follows.
 *
 * The three answers a page must tell apart
 *   `completed` is a receipt: the runtime answered this exact request and said
 *   yes. It is the command's own result for an output-style mod and only turn
 *   admission for a mod that injects a prompt, so the surface may say the runtime
 *   accepted it and never that the agent finished.
 *   `refused` is definite: nothing about the command may be presented as done.
 *   The reason says which gate closed -- an engine too old to answer this request
 *   id, a connection that moved, a declaration that went away, a name the
 *   application owns, another request already in flight, or the runtime's own no.
 *   `unknown` is neither: the request may have left, no attributable answer came
 *   back, and the input is kept. A reconnect is `unknown`, never `completed` and
 *   never retried: the old request is not re-posted onto the new link.
 *
 * Why an engine without the receipt flag is a visible reason, not a wait
 *   Such a build runs the command and never answers this request's id, so a page
 *   that waited would hang on a slow mod forever. The main process refuses before
 *   the send and this module maps that refusal to `engine-too-old`, which the
 *   surface can explain. Nothing is simulated as success.
 *
 * What this module deliberately owns no part of
 *   No channel literal (the shell passes the run channel), no request id, no
 *   retry, no queue, no timer, and no second catalog. A frame for another
 *   instance, another selector, an older revision or another target is ignored,
 *   and a broken value is not a withdrawal: the last good reading stands.
 */

import type { ModCatalogSnapshot, ModCommandDeclaration } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/**
 * One declared command, as the catalogue states it.
 *
 * Spelled from the snapshot rather than imported by name because the core exposes
 * the catalogue's shapes and not its members: a renderer that could import the
 * member type would invite a second constructor for it.
 */
type ModCommand = ModCatalogSnapshot["commands"][number];

/** One declaration the runtime stated whose name the application owns. */
type ModBlockedCommand = ModCatalogSnapshot["blocked"][number];

/** The selector this module subscribes to, as the protocol spells it. */
const MOD_COMMANDS_SELECTOR = "view.modCommands";

/** Why a mod command entry is not offered, or its run did not complete. */
export const MOD_COMMAND_REASONS = [
  "not-claimed",
  "not-declared",
  "declaration-gone",
  "engine-not-ready",
  "engine-too-old",
  "connection-moved",
  "name-reserved",
  "busy",
  "runtime-refused",
  "channel-unavailable",
  "catalog-unavailable",
  "outcome-unknown",
  "bad-request",
  "refused",
] as const;

/** One reason from {@link MOD_COMMAND_REASONS}. */
export type ModCommandReason = (typeof MOD_COMMAND_REASONS)[number];

/** One target's projection: what the runtime stated, or what is known instead. */
export type ModCommandView = {
  /**
   * `unstated` is "nothing has been stated yet", `withdrawn` is "a reading this
   * window held was taken away" (a reload or a connection boundary), and they are
   * kept apart because a page that draws them the same way would tell a reader
   * the runtime has no mods when it may simply not have answered.
   */
  readonly phase: "unstated" | "declared" | "withdrawn" | "unreadable";
  /** The connection generation the reading was stated on, when there is one. */
  readonly connection: number | null;
  /** Declarations the surface may offer, in the runtime's order. */
  readonly commands: readonly ModCommand[];
  /** Declarations whose name the application already owns. */
  readonly blocked: readonly ModBlockedCommand[];
  /** Ids the runtime stated more than once. */
  readonly repeated: readonly string[];
};

/** Before anything is known about a target. */
export const EMPTY_MOD_COMMAND_VIEW: ModCommandView = Object.freeze({
  phase: "unstated",
  connection: null,
  commands: Object.freeze([]),
  blocked: Object.freeze([]),
  repeated: Object.freeze([]),
});

/** One target, as the page names it. */
export interface ModCommandViewTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What a run needs from the page: the pair, and the pane claim it holds. */
export interface ModCommandRunTarget extends ModCommandViewTarget {
  /** The pane claim the main process issued for this conversation. */
  readonly token: string;
}

/** A settled run: the runtime answered this request and said yes. */
export interface ModCommandRunCompleted {
  readonly state: "completed";
  readonly commandId: string;
  readonly requestId: string;
  /** The runtime's output text for the command, as it stated it. */
  readonly output: string;
  /** Always a receipt; never a claim that the agent finished. */
  readonly settlement: "receipt";
  /**
   * Whether the target still declares the command after the answer.
   *
   * `withdrawn` means the answer stands but the declaration that authorized it is
   * gone; a later run of the same id must wait for the runtime to state it again.
   */
  readonly declaration: "unchanged" | "withdrawn";
}

/** A definite no: nothing may be presented as done. */
export interface ModCommandRunRefused {
  readonly state: "refused";
  readonly commandId: string;
  readonly code: string;
  readonly reason: ModCommandReason;
  /** English ASCII detail from the host; for diagnostics, never translated. */
  readonly detail: string;
  /** The runtime's own words, when its refusal carried them. */
  readonly engineText?: string;
  /** The reader's input must stay in place; this module never re-sends it. */
  readonly keepInput: true;
}

/** The request may have left, and no attributable answer came back. */
export interface ModCommandRunUnknown {
  readonly state: "unknown";
  readonly commandId: string;
  readonly code: string;
  readonly reason: ModCommandReason;
  readonly detail: string;
  readonly engineText?: string;
  readonly keepInput: true;
}

/** One run's answer, as a page draws it. */
export type ModCommandRunResult =
  ModCommandRunCompleted | ModCommandRunRefused | ModCommandRunUnknown;

/** What the shell hands this module; every member is the shell's own channel. */
export interface ModCommandWiringOptions {
  /** The preload bridge's `invoke`, or `null` when it did not load. */
  readonly invoke: ((channel: string, payload?: unknown) => Promise<unknown>) | null;
  /** The instance id these subscriptions belong to. */
  readonly instanceId: string;
  /** The main process's run channel, as the shell's catalogue names it. */
  readonly runChannel: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle a command surface holds. */
export interface WorkspaceModCommands {
  /** The current projection for the watched target. */
  view(): ModCommandView;
  /** Watch one target; the current projection is not re-delivered. */
  subscribe(listener: () => void): () => void;
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /** Follow one target; a different target replaces the subscription. */
  watch(target: ModCommandViewTarget): void;
  /**
   * Drop the projection without closing the subscription.
   *
   * The shell calls this when the connection behind the window is replaced: the
   * declarations belonged to the link that ended, so waiting for the next frame
   * would keep offering them. The watched subscription stays open, the revision
   * counter starts over, and the first frame for the target refills the view. It
   * is safe to call when nothing is held, and it never sends anything.
   */
  clear(): void;
  /** Release the subscription, keeping the last projection. */
  unwatch(): void;
  /**
   * Ask the main process to run one declared command.
   *
   * @param target the pair and the pane claim the page holds
   * @param declaration the declaration the page drew
   * @param args the argument text after the command word, or absent
   * @returns a receipt, a definite refusal, or an unknown outcome
   */
  run(
    target: ModCommandRunTarget,
    declaration: ModCommandDeclaration,
    args?: string,
  ): Promise<ModCommandRunResult>;
}

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId?: unknown;
  readonly selector?: unknown;
  readonly revision?: unknown;
  readonly value?: unknown;
  readonly params?: unknown;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextRequest = 0;

/** @returns a fresh id for one request frame */
function nextRequestId(): string {
  nextRequest += 1;

  return `mod-commands-${String(nextRequest)}`;
}

/** @param value any value @returns whether it is a plain record */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns whether it is a non-blank string */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** @param value any value @returns whether it is a non-negative integer */
function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * Read one normalized declaration, or `null` when it is not displayable.
 *
 * The device catalogue normalizes these already; this is the renderer's own
 * defence against a value that crossed a process boundary and may not be what the
 * catalogue promised.
 *
 * @param raw one element of the snapshot's `commands` or `blocked`
 * @returns the declaration, or `null`
 */
function readDeclaration(raw: unknown): ModCommand | null {
  const record = asRecord(raw);

  if (record === null) return null;

  const id = record["id"];
  const description = record["description"];
  const usage = record["usage"];

  if (!isText(id) || !isText(description) || (usage !== null && typeof usage !== "string")) {
    return null;
  }

  return { id, description, usage: usage === null ? null : usage };
}

/** One target's projection, or "could not read it". */
type SnapshotReading =
  | { readonly kind: "none" }
  | { readonly kind: "snapshot"; readonly snapshot: ModCatalogSnapshot }
  | { readonly kind: "unreadable" };

/**
 * Read one selector answer.
 *
 * A `null` value is the runtime's "nothing stated", which is a fact about the
 * target. An unreadable value proves nothing and is reported separately, because
 * clearing the candidates on it would revoke a declaration the runtime may still
 * hold.
 *
 * @param value whatever the selector answered
 * @returns the reading
 */
function readSnapshot(value: unknown): SnapshotReading {
  if (value === null) return { kind: "none" };

  const record = asRecord(value);

  if (record === null) return { kind: "unreadable" };

  const connection = record["connection"];
  const commands = record["commands"];
  const blocked = record["blocked"];
  const repeated = record["repeated"];

  if (
    !isGeneration(connection) ||
    !Array.isArray(commands) ||
    !Array.isArray(blocked) ||
    !Array.isArray(repeated)
  ) {
    return { kind: "unreadable" };
  }

  const free: ModCommand[] = [];

  for (const raw of commands) {
    const command = readDeclaration(raw);

    if (command === null) return { kind: "unreadable" };

    free.push(command);
  }

  const owned: ModBlockedCommand[] = [];

  for (const raw of blocked) {
    const command = readDeclaration(raw);

    if (command === null) return { kind: "unreadable" };

    owned.push({ ...command, reason: "reserved-name" });
  }

  const ids: string[] = [];

  for (const raw of repeated) {
    if (!isText(raw)) return { kind: "unreadable" };

    ids.push(raw);
  }

  const target = asRecord(record["target"]);
  const agentId = target === null ? null : target["agentId"];
  const conversationId = target === null ? null : target["conversationId"];

  return {
    kind: "snapshot",
    snapshot: {
      target: {
        agentId: isText(agentId) ? agentId : "",
        conversationId: isText(conversationId) ? conversationId : "",
      },
      connection,
      commands: free,
      blocked: owned,
      repeated: ids,
    },
  };
}

/** @param a one projection @param b another @returns whether they draw the same */
function sameView(a: ModCommandView, b: ModCommandView): boolean {
  if (a.phase !== b.phase || a.connection !== b.connection) return false;

  if (a.commands.length !== b.commands.length) return false;

  for (let index = 0; index < a.commands.length; index += 1) {
    const left = a.commands[index];
    const right = b.commands[index];

    if (
      left === undefined ||
      right === undefined ||
      left.id !== right.id ||
      left.description !== right.description ||
      left.usage !== right.usage
    ) {
      return false;
    }
  }

  if (a.blocked.length !== b.blocked.length) return false;

  for (let index = 0; index < a.blocked.length; index += 1) {
    const left = a.blocked[index];
    const right = b.blocked[index];

    if (left === undefined || right === undefined || left.id !== right.id) return false;
  }

  if (a.repeated.length !== b.repeated.length) return false;

  return a.repeated.every((id, index) => b.repeated[index] === id);
}

/**
 * Whether a page may offer one entry.
 *
 * Only a current declaration is offerable: an entry the window has no reading for
 * cannot be run, and one the runtime stated but the application owns must be
 * explained instead. The main process re-checks all of it; this is the surface's
 * "do not offer what I cannot describe" rule.
 *
 * @param view the projection being drawn
 * @param id the wire id, without a leading slash
 * @returns whether the entry may be pressed
 */
export function canRunModCommand(view: ModCommandView, id: string): boolean {
  return view.phase === "declared" && view.commands.some((command) => command.id === id);
}

/**
 * The surface reason for one host failure code.
 *
 * The codes are the shared actions' own vocabulary plus this route's three; a
 * code this build does not know is `refused`, because "no" is the safe reading of
 * an answer that cannot be classified. `unknown` outcomes are passed through
 * their own codes and never arrive here as a refusal.
 *
 * @param code the host's failure code
 * @returns the reason the surface explains
 */
export function reasonForModCommandCode(code: string): ModCommandReason {
  switch (code) {
    case "NOT_CLAIMED":
      return "not-claimed";
    case "COMMAND_BAD_PAYLOAD":
    case "INVALID_TARGET":
      return "bad-request";
    case "CATALOG_UNAVAILABLE":
      return "catalog-unavailable";
    case "NOT_READY":
      return "engine-not-ready";
    case "RECEIPTS_UNAVAILABLE":
      return "engine-too-old";
    case "STALE_CONNECTION":
    case "RECONNECTED":
      return "connection-moved";
    case "UNDECLARED":
    case "DECLARATION_CHANGED":
      return "declaration-gone";
    case "BLOCKED_NAME":
      return "name-reserved";
    case "BUSY":
      return "busy";
    case "ENGINE_REFUSED":
      return "runtime-refused";
    case "UNKNOWN_CAPABILITY":
    case "CHANNEL_UNAVAILABLE":
      return "channel-unavailable";
    case "NO_RECEIPT":
    case "UNATTRIBUTED":
    case "MALFORMED_RESPONSE":
    case "SEND_THREW":
      return "outcome-unknown";
    default:
      return "refused";
  }
}

/**
 * Build the workspace's mod command surface.
 *
 * @param options the bridge, the instance id, the run channel and the log sink
 * @returns the handle, ready to be handed to the command surface
 */
export function createWorkspaceModCommands(options: ModCommandWiringOptions): WorkspaceModCommands {
  const log = options.log ?? ((): void => undefined);

  let watched: ModCommandViewTarget | null = null;
  let held: ModCommandView = EMPTY_MOD_COMMAND_VIEW;
  /** The highest revision applied, so a late frame cannot go back. */
  let seen = -1;

  const listeners = new Set<() => void>();

  /** Publish a new projection, but only when it differs. */
  function commit(next: ModCommandView): void {
    if (sameView(next, held)) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(frame: string): void {
    if (options.invoke === null) {
      log("modCommands.noBridge", {});
      return;
    }

    void options.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => {
      // A subscription that did not leave leaves the projection unstated, and the
      // next target change re-sends it. There is nothing to show: "no mods" and
      // "the request did not go" draw the same list, and a notice for the second
      // would cry wolf after a reload.
      log("modCommands.submitFailed", {});
    });
  }

  /** Build the frame text for one subscribe/unsubscribe pair. */
  function frameOf(
    type: "session.subscribe" | "session.unsubscribe",
    target: ModCommandViewTarget | null,
  ): string {
    return JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: type,
      body: {
        instanceId: options.instanceId,
        selector: MOD_COMMANDS_SELECTOR,
        params:
          target === null ? {} : { agentId: target.agentId, conversationId: target.conversationId },
      },
      reqId: nextRequestId(),
    });
  }

  /** Whether the projection still declares one command for the request's target. */
  function stillDeclared(connection: number, commandId: string): boolean {
    return (
      held.phase === "declared" &&
      held.connection === connection &&
      held.commands.some((command) => command.id === commandId)
    );
  }

  /**
   * One definite refusal this surface raises without a round trip.
   *
   * The reason is stated rather than derived from the code, because two local
   * conditions share a host code and mean different things to a reader: a window
   * that never had a reading is `not-declared`, while a declaration that was
   * there and is gone is `declaration-gone`.
   *
   * @param commandId the command the reader asked for
   * @param code the host-shaped code for the same condition
   * @param reason the surface reason
   * @param detail the English sentence for a log
   * @returns the refusal
   */
  function localRefusal(
    commandId: string,
    code: string,
    reason: ModCommandReason,
    detail: string,
  ): ModCommandRunRefused {
    return {
      state: "refused",
      commandId,
      code,
      reason,
      detail,
      keepInput: true,
    };
  }

  /**
   * Translate one run-channel answer.
   *
   * The reply is read field by field because it crossed a process boundary: a
   * `completed` without a receipt, an id that is not a string or an arm this
   * build does not know is an unreadable answer, never a success.
   *
   * @param raw what the run channel answered
   * @param connection the generation the request was sent under
   * @param commandId the command that was asked for
   * @returns the result the surface draws
   */
  function readReply(raw: unknown, connection: number, commandId: string): ModCommandRunResult {
    const bag = asRecord(raw);

    if (bag === null) {
      return {
        state: "unknown",
        commandId,
        code: "UNREADABLE_REPLY",
        reason: "outcome-unknown",
        detail: "the run channel answered with something that is not a reply record.",
        keepInput: true,
      };
    }

    if (bag["ok"] === false) {
      const code = isText(bag["code"]) ? bag["code"] : "UNKNOWN";

      return {
        state: "refused",
        commandId,
        code,
        reason: reasonForModCommandCode(code),
        detail: typeof bag["detail"] === "string" ? bag["detail"] : "",
        keepInput: true,
      };
    }

    if (bag["ok"] !== true) {
      return {
        state: "unknown",
        commandId,
        code: "UNREADABLE_REPLY",
        reason: "outcome-unknown",
        detail:
          "the run channel answer carried no verdict, so it proves nothing about the request.",
        keepInput: true,
      };
    }

    const outcome = asRecord(bag["outcome"]);

    if (outcome === null) {
      return {
        state: "unknown",
        commandId,
        code: "UNREADABLE_REPLY",
        reason: "outcome-unknown",
        detail: "the run channel answer carried no outcome.",
        keepInput: true,
      };
    }

    const state = outcome["state"];
    const answerId = isText(outcome["commandId"]) ? outcome["commandId"] : commandId;
    const engineText = typeof outcome["engineText"] === "string" ? outcome["engineText"] : null;

    if (state === "completed") {
      const requestId = outcome["requestId"];
      const output = outcome["output"];

      if (!isText(requestId) || typeof output !== "string") {
        return {
          state: "unknown",
          commandId: answerId,
          code: "UNREADABLE_REPLY",
          reason: "outcome-unknown",
          detail: "a completed answer without its request id or output cannot be attributed.",
          keepInput: true,
        };
      }

      const declared = outcome["declaration"];

      return {
        state: "completed",
        commandId: answerId,
        requestId,
        output,
        settlement: "receipt",
        declaration:
          declared === "unchanged" && stillDeclared(connection, answerId)
            ? "unchanged"
            : "withdrawn",
      };
    }

    const code = isText(outcome["code"]) ? outcome["code"] : "UNKNOWN";
    const detail = typeof outcome["detail"] === "string" ? outcome["detail"] : "";
    const reason = reasonForModCommandCode(code);

    if (state === "refused") {
      return {
        state: "refused",
        commandId: answerId,
        code,
        reason,
        detail,
        ...(engineText === null ? {} : { engineText }),
        keepInput: true,
      };
    }

    if (state === "unknown") {
      return {
        state: "unknown",
        commandId: answerId,
        code,
        reason,
        detail,
        ...(engineText === null ? {} : { engineText }),
        keepInput: true,
      };
    }

    // An arm this build does not know is not a success and not a refusal it can
    // explain: the request may have left, so it is reported as unknown.
    return {
      state: "unknown",
      commandId: answerId,
      code: "UNKNOWN_OUTCOME_ARM",
      reason: "outcome-unknown",
      detail: "the outcome named an arm this build does not know.",
      keepInput: true,
    };
  }

  return {
    view(): ModCommandView {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }

      const frame = asRecord(parsed);

      if (frame === null || frame["t"] !== "session.view") return;

      const body = asRecord(frame["body"]);

      if (body === null) return;

      const view = body as SessionViewBody;

      if (view.selector !== MOD_COMMANDS_SELECTOR) return;
      if (view.instanceId !== options.instanceId) return;

      const revision = view.revision;

      if (typeof revision !== "number") return;

      // A frame older than one already applied is a reordering, not news:
      // applying it would put a withdrawn declaration back.
      if (revision < seen) return;

      const reading = readSnapshot(view.value);

      if (reading.kind === "unreadable") {
        // A broken value is a version skew, not a statement of zero. The last
        // good reading stands; only a window that never had one says so.
        log("modCommands.unreadable", {});

        if (held.phase === "unstated") {
          commit({ ...EMPTY_MOD_COMMAND_VIEW, phase: "unreadable" });
        }

        return;
      }

      seen = revision;

      if (reading.kind === "none") {
        commit({
          ...EMPTY_MOD_COMMAND_VIEW,
          phase: held.phase === "declared" ? "withdrawn" : "unstated",
        });

        return;
      }

      const { snapshot } = reading;

      // The selector restates the target it was scoped to. A reading for another
      // pair is not this window's and must not replace what it is drawing.
      if (
        watched === null ||
        snapshot.target.agentId !== watched.agentId ||
        snapshot.target.conversationId !== watched.conversationId
      ) {
        return;
      }

      commit({
        phase: "declared",
        connection: snapshot.connection,
        commands: snapshot.commands,
        blocked: snapshot.blocked,
        repeated: snapshot.repeated,
      });
    },

    watch(target: ModCommandViewTarget): void {
      if (
        watched !== null &&
        watched.agentId === target.agentId &&
        watched.conversationId === target.conversationId
      ) {
        return;
      }

      if (watched !== null) {
        submit(frameOf("session.unsubscribe", null));
      }

      watched = { agentId: target.agentId, conversationId: target.conversationId };
      seen = -1;
      held = EMPTY_MOD_COMMAND_VIEW;

      submit(frameOf("session.subscribe", target));
    },

    clear(): void {
      seen = -1;
      commit(EMPTY_MOD_COMMAND_VIEW);
    },

    unwatch(): void {
      if (watched === null) return;

      submit(frameOf("session.unsubscribe", null));
      watched = null;
    },

    async run(target, declaration, args?: string): Promise<ModCommandRunResult> {
      const commandId = declaration.id;

      if (!isText(target.agentId) || !isText(target.conversationId) || !isText(commandId)) {
        return localRefusal(
          commandId,
          "INVALID_TARGET",
          "bad-request",
          "the target or the declaration does not name a runnable mod command.",
        );
      }

      if (!isText(target.token)) {
        return localRefusal(
          commandId,
          "NOT_CLAIMED",
          "not-claimed",
          "this page holds no pane claim for the conversation, so no request can be authorized.",
        );
      }

      if (
        watched === null ||
        watched.agentId !== target.agentId ||
        watched.conversationId !== target.conversationId
      ) {
        return localRefusal(
          commandId,
          "UNDECLARED",
          "not-declared",
          "this window is not watching the target the page asked about.",
        );
      }

      if (held.phase !== "declared" || held.connection === null) {
        return localRefusal(
          commandId,
          "UNDECLARED",
          "not-declared",
          "this window holds no current declaration for the target.",
        );
      }

      if (!held.commands.some((command) => command.id === commandId)) {
        return localRefusal(
          commandId,
          "UNDECLARED",
          "declaration-gone",
          "the runtime is not declaring this mod command for the target right now.",
        );
      }

      if (options.invoke === null) {
        return {
          state: "unknown",
          commandId,
          code: "CHANNEL_UNAVAILABLE",
          reason: "channel-unavailable",
          detail: "the preload bridge is unavailable, so the request has nowhere to go.",
          keepInput: true,
        };
      }

      const connection = held.connection;
      const trimmed = args?.trim() ?? "";

      let raw: unknown;

      try {
        raw = await options.invoke(options.runChannel, {
          token: target.token,
          agentId: target.agentId,
          conversationId: target.conversationId,
          connection,
          declaration,
          ...(trimmed === "" ? {} : { args: trimmed }),
        });
      } catch {
        return {
          state: "unknown",
          commandId,
          code: "SEND_THREW",
          reason: "outcome-unknown",
          detail:
            "the run channel threw instead of answering; nothing proves whether the request left.",
          keepInput: true,
        };
      }

      return readReply(raw, connection, commandId);
    },
  };
}
