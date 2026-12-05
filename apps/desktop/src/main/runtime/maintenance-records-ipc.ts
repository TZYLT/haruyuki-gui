/**
 * The desktop shell's route over the maintenance records: the background-process
 * list, and the stop that list enables.
 *
 * Why the route exists
 *   The shared projection in `@haruyuki/core` knows how to read one device frame
 *   and how to send one stop, but it knows nothing about panes. Every tab of one
 *   window arrives over the same `event.sender`, so a request that named only an
 *   agent and a conversation could not be attributed to the pane the reader is
 *   looking at. This route is that attribution: the request must present the
 *   claim the pane's own bind issued, the target it names must be the pair that
 *   claim was verified for, and the connection it names must be the one this
 *   process is serving. Anything else is refused before a byte moves.
 *
 * Why the list is a forced replay rather than a remembered value
 *   A device status is a pushed state frame: the engine sends it when something
 *   changes, and there is no request/reply pairing to wait on. The one wire that
 *   answers "what is running now" is a scoped replay request, so the route sends
 *   it and waits on the merged change stream for the frame that both names this
 *   scope and decodes. A frame that never arrives is `unknown`, never an empty
 *   list: "nothing is running" is a fact only the engine can state.
 *
 * Why the stop re-reads before it asks anyone
 *   The confirmation has to name the process a person is about to end, and the
 *   only trustworthy source for that is the engine's own list. A stop therefore
 *   reads the list first, finds the id in it, and refuses an id that is not
 *   running in this scope - which is also the honest answer to a stale receipt:
 *   the process is gone, and the fresh list is the readback. The confirmation then
 *   names the row the engine just reported, not a value the page remembered.
 *
 * Why an unknown stop is not a success
 *   The stop capability echoes the process it stopped, and that echo is the only
 *   confirmation the engine gives. A request whose answer never arrived may have
 *   been applied, so the route answers `unknown`, the page offers the list again,
 *   and nothing is ever reported as stopped on the strength of having sent it.
 *
 * Why every answer is re-checked against the claim
 *   A read or a stop can outlive the pane that asked: the reader switches
 *   conversation, the tab re-binds, the window reloads. The effect still happened,
 *   so the answer cannot pretend nothing was sent; it reports `stale`, which tells
 *   the surface to re-read rather than to confirm the result against the pane now
 *   on screen.
 *
 * What this module deliberately does not do
 *   It owns no socket, store or timer, and it reads no transcript. It never
 *   fabricates a row, never sorts one, and never turns a missing frame into an
 *   empty list. Hidden records are not here: those are the settings surface's own
 *   read-only route, and this one has no verb that could write them.
 */

import {
  backgroundProcessSyncRequest,
  readBackgroundProcesses,
  stopBackgroundProcess,
  type BackgroundChangeStream,
  type BackgroundProcessStopConfirmation,
  type BackgroundProcessTimers,
  type BackgroundProcessesReadOutcome,
} from "@haruyuki/core";
import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { PaneBindingRegistry, SenderLedger } from "./conversation.js";
import {
  MAINTENANCE_RECORDS_CHANNEL,
  type BackgroundProcessesView,
  type BackgroundStopView,
  type MaintenanceRecordsFailureCode,
  type MaintenanceRecordsRefusal,
  type MaintenanceRecordsReply,
  type MaintenanceRecordsTarget,
  type MaintenanceRecordsVerb,
} from "../../shared/channels/maintenance-records.js";

/** The slice of `ipcMain` this route needs. */
export interface MaintenanceRecordsIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The connection this window is serving, as the runtime published it. */
export interface MaintenanceRecordsConnection {
  readonly home: string;
  readonly generation: number;
}

/** What the route needs from the process that owns it. */
export interface MaintenanceRecordsIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: MaintenanceRecordsIpcMain;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: Pick<PaneBindingRegistry, "resolve">;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: Pick<SenderLedger, "keyOf" | "generationOf">;
  /** Send one command on the live connection. */
  readonly send: (call: CommandCall) => Promise<CommandReply>;
  /** The merged change stream a forced replay arrives on. */
  readonly changes: BackgroundChangeStream;
  /** The connection this process is serving, or `null` before one is live. */
  readonly live: () => MaintenanceRecordsConnection | null;
  /**
   * The host's native stop confirmation.
   *
   * Absent means this build cannot ask a person, and a stop is refused with a
   * visible sentence instead of being sent without consent.
   */
  readonly confirm?: (request: BackgroundProcessStopConfirmation) => Promise<boolean>;
  /** The timers the replay's deadline uses; the host's own timers fit. */
  readonly timers?: BackgroundProcessTimers;
  /** Override the channel name; defaults to the shared declaration's. */
  readonly channel?: string;
  /** Diagnostic sink; codes and ids only, never the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** Longest agent id, conversation id or claim this route accepts. */
const MAX_ID = 512;

/** Longest process id this route accepts. */
const MAX_PROCESS_ID = 256;

/** The process timers, used when a caller injects none. */
const SYSTEM_TIMERS: BackgroundProcessTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a bounded non-blank string */
function idOf(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" || trimmed.length > max ? null : trimmed;
}

/** One refusal, with every field the receipt needs. */
function refusal(
  code: MaintenanceRecordsFailureCode,
  detail: string,
  verb: MaintenanceRecordsVerb | null,
  sent: boolean,
  engineText: string | null = null,
  problem: MaintenanceRecordsRefusal["problem"] = null,
): MaintenanceRecordsRefusal {
  return { ok: false, code, detail, verb, sent, engineText, problem };
}

/** A decoded request: one verb and the target it names. */
type DecodedRequest =
  | { readonly verb: "bgList"; readonly target: MaintenanceRecordsTarget }
  | {
      readonly verb: "bgStop";
      readonly target: MaintenanceRecordsTarget;
      readonly processId: string;
    };

/**
 * The target a request names, or `null` when any quarter is unusable.
 *
 * The generation is a positive safe integer: an activation is counted from one,
 * and a zero, a fraction or a string is a caller bug this route refuses rather
 * than rounds. The home token travels as the opaque string the runtime published;
 * this route never parses it into a path.
 *
 * @param value the request's `target` field
 * @returns the target, or `null`
 */
function targetOf(value: unknown): MaintenanceRecordsTarget | null {
  if (!isRecord(value)) return null;

  const agentId = idOf(value["agentId"], MAX_ID);
  const conversationId = idOf(value["conversationId"], MAX_ID);
  const scope = value["scope"];
  const home = isRecord(scope) ? idOf(scope["home"], MAX_ID) : null;
  const generation = isRecord(scope) ? scope["generation"] : null;

  if (
    agentId === null ||
    conversationId === null ||
    home === null ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  ) {
    return null;
  }

  return { agentId, conversationId, scope: { home, generation } };
}

/**
 * Decode the verb and the fields that verb needs.
 *
 * @param value the request, unvalidated
 * @returns the decoded request, or the refusal this route answers with
 */
function decodeRequest(value: Record<string, unknown>): DecodedRequest | MaintenanceRecordsRefusal {
  const target = targetOf(value["target"]);
  const verb = value["verb"];

  if (verb === "bgList") {
    return target === null
      ? refusal(
          "invalid-request",
          "the request needs an agent, a conversation and the connection they were read under",
          "bgList",
          false,
        )
      : { verb, target };
  }

  if (verb === "bgStop") {
    if (target === null) {
      return refusal(
        "invalid-request",
        "the request needs an agent, a conversation and the connection they were read under",
        "bgStop",
        false,
      );
    }

    const processId = idOf(value["processId"], MAX_PROCESS_ID);

    return processId === null
      ? refusal("invalid-request", "the request names no background process", "bgStop", false)
      : { verb, target, processId };
  }

  return refusal("invalid-request", "the request names no known maintenance verb", null, false);
}

/**
 * Classify one read outcome that is not a reading.
 *
 * @param outcome the read's outcome
 * @param target the pair that was asked about
 * @returns the refusal to answer with
 */
function readRefusal(
  outcome: Exclude<BackgroundProcessesReadOutcome, { kind: "read" }>,
  target: MaintenanceRecordsTarget,
): MaintenanceRecordsRefusal {
  if (outcome.kind === "rejected") {
    return refusal(
      "unreadable-answer",
      "the status frame for this conversation carried a process list this build cannot read",
      "bgList",
      false,
      null,
      outcome.problem,
    );
  }

  if (outcome.kind === "refused") {
    return refusal(
      "refused",
      outcome.detail ?? "the engine did not accept the status replay request",
      "bgList",
      false,
      outcome.engineText,
    );
  }

  if (outcome.kind === "stale") {
    return refusal(
      "stale",
      "the connection moved before the status replay was answered",
      "bgList",
      true,
    );
  }

  return refusal(
    "unknown",
    `the engine did not replay a status for ${target.agentId}/${target.conversationId}`,
    "bgList",
    true,
  );
}

/**
 * Register the renderer route, and return the unregister.
 *
 * @param deps the `ipcMain` pair, the claim readers, the sender and the dialog
 * @returns the function that removes the handler
 */
export function registerMaintenanceRecordsIpc(deps: MaintenanceRecordsIpcDeps): () => void {
  const channel = deps.channel ?? MAINTENANCE_RECORDS_CHANNEL;
  const log = deps.log ?? ((): void => undefined);
  const timers = deps.timers ?? SYSTEM_TIMERS;
  const confirm = deps.confirm;

  /** Whether the pane that asked still holds the pair it named. */
  const claimHolds = (
    senderKey: string,
    generation: number,
    claim: string,
    pane: {
      readonly agentId: string;
      readonly conversationId: string;
    },
  ): boolean => {
    const held = deps.bindings.resolve(senderKey, generation, claim);

    return (
      held !== null && held.agentId === pane.agentId && held.conversationId === pane.conversationId
    );
  };

  /** Read the pane's list, or the refusal that stands in for one. */
  const readList = async (
    target: MaintenanceRecordsTarget,
  ): Promise<
    | { readonly ok: true; readonly rows: BackgroundProcessesView["rows"] }
    | { readonly ok: false; readonly refusal: MaintenanceRecordsRefusal }
  > => {
    const scope = {
      agent_id: target.agentId,
      conversation_id: target.conversationId,
    } as const;

    // The reader opens its subscription before this closure sends anything, which
    // is what keeps the forced replay - emitted ahead of the sync reply - from
    // arriving before there is a window to take it.
    const outcome = await readBackgroundProcesses(
      {
        changes: deps.changes,
        send: async () => {
          try {
            return await deps.send(backgroundProcessSyncRequest(scope));
          } catch {
            return {
              ok: false,
              code: "SEND_FAILED",
              detail: "the status replay request could not be sent",
            } as CommandReply;
          }
        },
        timers,
        currentGeneration: () => {
          const live = deps.live();

          return live === null ? -1 : live.generation;
        },
      },
      { scope, generation: target.scope.generation },
    );

    return outcome.kind === "read"
      ? { ok: true, rows: outcome.reading.rows }
      : { ok: false, refusal: readRefusal(outcome, target) };
  };

  deps.ipc.handle(channel, async (event, raw): Promise<MaintenanceRecordsReply> => {
    const sender = isRecord(event) ? event["sender"] : null;
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) {
      log("maintenance.records.sender-refused");

      return refusal(
        "not-claimed",
        "the request did not come from a window this process tracks",
        null,
        false,
      );
    }

    if (!isRecord(raw)) {
      return refusal("invalid-request", "the request is not an object", null, false);
    }

    const claim = idOf(raw["claim"], MAX_ID);

    if (claim === null) {
      log("maintenance.records.claim-missing");

      return refusal("not-claimed", "the request presents no pane claim", null, false);
    }

    const generation = deps.ledger.generationOf(sender);
    const pane = deps.bindings.resolve(senderKey, generation, claim);

    if (pane === null) {
      log("maintenance.records.claim-refused");

      return refusal("not-claimed", "the pane claim is not current in this window", null, false);
    }

    const decoded = decodeRequest(raw);

    if ("ok" in decoded) {
      log("maintenance.records.bad-request", { detail: decoded.detail });

      return decoded;
    }

    const verb = decoded.verb;

    // The claim verified a pair. A request for another agent or another
    // conversation is not a malformed request: the reader may have switched, and
    // acting on the pair this window no longer shows is the one mistake this
    // route exists to prevent.
    if (
      decoded.target.agentId !== pane.agentId ||
      decoded.target.conversationId !== pane.conversationId
    ) {
      log("maintenance.records.claim-mismatch", { verb });

      return refusal("claim-mismatch", "the claim belongs to another conversation", verb, false);
    }

    // The read belongs to one connection. A request stamped for a connection this
    // process no longer serves would read a list the pane cannot vouch for.
    const live = deps.live();

    if (
      live === null ||
      live.home !== decoded.target.scope.home ||
      live.generation !== decoded.target.scope.generation
    ) {
      log("maintenance.records.not-live", { verb });

      return refusal(
        "not-live",
        "the connection this request was stamped for is no longer the live one",
        verb,
        false,
      );
    }

    const target = decoded.target;

    /** Whether the connection this request was stamped for is still the live one. */
    const targetLive = (): boolean => {
      const now = deps.live();

      return (
        now !== null && now.home === target.scope.home && now.generation === target.scope.generation
      );
    };

    const listed = await readList(target);

    if (!listed.ok) {
      // The read's own verbs are named by its refusal; a stop that could not read
      // the list it needs names the stop, because that is what the reader asked.
      if (verb === "bgList") return listed.refusal;

      log("maintenance.records.stop-list-failed", { code: listed.refusal.code });

      return {
        ...listed.refusal,
        verb: "bgStop",
        detail: `the process list could not be read: ${listed.refusal.detail}`,
      };
    }

    if (!claimHolds(senderKey, generation, claim, pane)) {
      log("maintenance.records.claim-lost", { verb });

      return refusal("stale", "the pane claim ended before the list was read", verb, true);
    }

    if (!targetLive()) {
      log("maintenance.records.connection-moved", { verb });

      return refusal("stale", "the connection moved while the list was being read", verb, true);
    }

    if (verb === "bgList") {
      return {
        ok: true,
        verb: "bgList",
        reading: {
          state: "read",
          generation: target.scope.generation,
          rows: listed.rows,
        },
      };
    }

    const row = listed.rows.find((entry) => entry.processId === decoded.processId);

    if (row === undefined) {
      log("maintenance.records.stop-not-listed", { processId: decoded.processId });

      return refusal(
        "not-listed",
        `no background process "${decoded.processId}" is running in this conversation`,
        "bgStop",
        false,
      );
    }

    if (confirm === undefined) {
      log("maintenance.records.confirm-unwired");

      return refusal(
        "unconfirmed",
        "this shell has no native confirmation, so the stop was not sent.",
        "bgStop",
        false,
      );
    }

    const outcome = await stopBackgroundProcess(
      {
        invoke: deps.send,
        confirm,
        currentGeneration: () => {
          const current = deps.live();

          return current === null ? -1 : current.generation;
        },
      },
      {
        scope: { agent_id: target.agentId, conversation_id: target.conversationId },
        generation: target.scope.generation,
        row,
      },
    );

    if (outcome.kind === "stale") {
      return refusal("stale", "the connection moved before the stop was sent", "bgStop", false);
    }

    if (outcome.kind === "unconfirmed") {
      log("maintenance.records.stop-unconfirmed");

      return refusal(
        "unconfirmed",
        "the reader did not confirm the stop, so nothing was sent.",
        "bgStop",
        false,
      );
    }

    if (outcome.kind === "refused") {
      log("maintenance.records.stop-refused", { code: outcome.code, sent: outcome.sent });

      return refusal(
        "refused",
        outcome.detail ?? "the stop was refused",
        "bgStop",
        outcome.sent,
        outcome.engineText,
      );
    }

    // A sent request may outlive the claim that asked for it: the effect is still
    // the engine's answer, but the surface must re-read rather than confirm it
    // against the pane now on screen.
    if (!claimHolds(senderKey, generation, claim, pane)) {
      log("maintenance.records.claim-lost", { verb });

      return refusal("stale", "the pane claim ended before the stop answered", "bgStop", true);
    }

    if (!targetLive()) {
      log("maintenance.records.connection-moved", { verb });

      return refusal(
        "stale",
        "the connection moved while the stop was being answered",
        "bgStop",
        true,
      );
    }

    const stop: BackgroundStopView =
      outcome.kind === "stopped"
        ? { state: "stopped", processId: outcome.processId }
        : outcome.kind === "not-stopped"
          ? {
              state: "not-stopped",
              processId: outcome.processId,
              engineText: outcome.engineText,
            }
          : { state: "unknown", processId: outcome.processId };

    return { ok: true, verb: "bgStop", stop };
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(channel);
  };
}
