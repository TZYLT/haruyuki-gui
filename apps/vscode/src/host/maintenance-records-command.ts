/**
 * The panel's two record paths: the background-process reading with the stop it
 * enables, and the read-only hidden-record entry.
 *
 * Why this module exists
 *   `/maintenance bg` and `/maintenance sessions` are not engine slash commands:
 *   the first is a projection of one device-status frame, the second opens a page
 *   this shell already draws. Both therefore belong to the extension host rather
 *   than to the shared maintenance verbs, and both need the same facts the
 *   dispatcher holds: the pair the host verified, the connection generation the
 *   run is stamped with, the port that sends one command, and the host's native
 *   acts.
 *
 * Why the reading is the shared projection, not a local decoder
 *   `@haruyuki/core` owns what a device frame means: the four row kinds, the
 *   bounds, the duplicate refusal and the "a missing frame is unknown, never an
 *   empty list" rule. This file feeds that projection a change stream and a
 *   scoped replay request, exactly as the desktop's main process does, and it
 *   formats the rows it gets back. It never decodes a frame, never invents a row
 *   and never sorts one.
 *
 * Why a stop re-reads before it asks anyone
 *   The confirmation has to name the process a person is about to end, and only
 *   the engine's own list can name it. A stop therefore reads the list first,
 *   finds the id in it, and refuses an id that is not running in this
 *   conversation; the confirmation then describes the row the engine just
 *   reported rather than a value a page remembered. After the request, the same
 *   source is read again, so the receipt states what remains instead of what was
 *   sent.
 *
 * Why the hidden-record entry only opens a page
 *   The settings page owns the read-only record list, its per-agent narrowing
 *   and its transcript view. This command's whole job is to put that surface in
 *   front of the reader for the agent the conversation is bound to; it reads no
 *   transcript, holds no record and offers no write, because a second reader of
 *   the same hidden data would be a second place to get the exclusion rule wrong.
 *
 * What this module deliberately does not do
 *   It imports no editor API, keeps no list between requests, re-sends no stop
 *   whose answer was lost, and turns a missing source into a sentence rather than
 *   an empty list.
 */

import {
  backgroundProcessSyncRequest,
  readBackgroundProcesses,
  stopBackgroundProcess,
  type BackgroundChangeStream,
  type BackgroundProcessEnding,
  type BackgroundProcessRow,
  type BackgroundProcessStopConfirmation,
  type BackgroundProcessTimers,
  type BackgroundProcessesReadOutcome,
  type CommandCall,
  type CommandReply,
  type RuntimeScope,
} from "@haruyuki/core";

/** The two canonical tree paths this module carries. */
export const MAINTENANCE_RECORDS_PATHS = Object.freeze({
  bg: "maintenance bg",
  sessions: "maintenance sessions",
} as const);

/** One record verb this module carries. */
export type MaintenanceRecordsName = keyof typeof MAINTENANCE_RECORDS_PATHS;

/** The path-to-verb lookup, built once because every run asks once. */
const RECORDS_BY_PATH: ReadonlyMap<string, MaintenanceRecordsName> = new Map(
  (Object.entries(MAINTENANCE_RECORDS_PATHS) as readonly [MaintenanceRecordsName, string][]).map(
    ([name, path]) => [path, name],
  ),
);

/**
 * @param path a canonical tree path
 * @returns the record verb this module carries, or `null` for any other path
 */
export function maintenanceRecordsCommandOfPath(path: string): MaintenanceRecordsName | null {
  return RECORDS_BY_PATH.get(path) ?? null;
}

/** The paths a panel whitelist must carry for these commands to reach the host. */
export const MAINTENANCE_RECORDS_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(MAINTENANCE_RECORDS_PATHS),
);

/**
 * The usage line a malformed background command is refused with.
 *
 * Spelled out because the refusal is drawn where the reader typed the line, and
 * a bare "invalid" would not say which form is accepted.
 */
const BG_USAGE = "usage: /maintenance bg | /maintenance bg stop <process id>";

/** The usage line the hidden-record entry answers a surplus argument with. */
const SESSIONS_USAGE = "usage: /maintenance sessions";

/** What one record run needs from the extension host. */
export interface MaintenanceRecordsPorts {
  /** The agent the host's binding verified. */
  readonly agentId: string;
  /** The conversation the same binding verified. */
  readonly conversationId: string;
  /** The connection generation the run is stamped with. */
  readonly generation: number;
  /**
   * The merged change stream a forced replay arrives on.
   *
   * Absent means this build has no device-state source at all, which the bg
   * reading answers as a sentence: an empty list would claim the engine stated
   * one.
   */
  readonly changes?: BackgroundChangeStream | undefined;
  /** Send one command, already stamped for the live home. */
  readonly send: (call: CommandCall) => Promise<CommandReply>;
  /** The host's own clock for a replay's settle window. */
  readonly timers?: BackgroundProcessTimers | undefined;
  /** The host's current generation, read before a request is written. */
  readonly currentGeneration?: (() => number) | undefined;
  /**
   * The editor's native stop confirmation.
   *
   * Absent means this build cannot ask a person, and a stop is refused with a
   * visible sentence instead of being sent without consent.
   */
  readonly confirmStop?: ((request: BackgroundProcessStopConfirmation) => Promise<boolean>) | null;
  /**
   * Open the settings page at its read-only record list for one agent.
   *
   * Absent means this build cannot open that page, which the entry answers with
   * its own sentence.
   */
  readonly openRecords?: ((agentId: string, conversationId: string) => boolean) | undefined;
  /** Diagnostic sink; codes and ids only. */
  readonly log?: ((code: string, detail?: Record<string, unknown>) => void) | undefined;
}

/**
 * The ports a caller supplies for a run whose pair and connection are stamped by
 * the dispatcher.
 *
 * The three omitted facts are the run's target, and a page-like caller cannot
 * name them: the pair is the host's verified binding and the generation is read
 * from the live connection at the moment of the run.
 */
export type MaintenanceRecordsHostPorts = Omit<
  MaintenanceRecordsPorts,
  "agentId" | "conversationId" | "generation"
>;

/** The timers the reading uses when the host supplies none. */
const SYSTEM_TIMERS: BackgroundProcessTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

/** One refusal in the panel's vocabulary; the arm a failed run answers with. */
type RecordsRefusal = Extract<CommandReply, { readonly ok: false }>;

/** @param detail the English diagnostic @returns one answered reply */
function answered(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/** @param detail the English diagnostic @returns one bad-request refusal */
function badPayload(detail: string): RecordsRefusal {
  return { ok: false, code: "COMMAND_BAD_PAYLOAD", detail };
}

/** @param detail the English diagnostic @returns the unavailable refusal */
function unavailable(detail: string): RecordsRefusal {
  return { ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE", detail };
}

/** @param detail the English diagnostic @returns the re-read refusal */
function reRead(detail: string): RecordsRefusal {
  return { ok: false, code: "TIMEOUT", detail };
}

/**
 * Describe one row as the receipt's own line.
 *
 * @param row one projected process
 * @returns one English line naming the process, its state and what it is
 */
function rowLine(row: BackgroundProcessRow): string {
  const since =
    row.startedAtMs === null ? "" : `, since ${new Date(row.startedAtMs).toISOString()}`;
  const ending = row.ending;

  if (ending.kind === "shell-command") {
    return `- ${row.processId} [shell command] ${row.status}${since}: ${ending.command}`;
  }

  if (ending.kind === "monitor") {
    const persistent = ending.persistent ? ", persistent" : "";

    return `- ${row.processId} [monitor] ${row.status}${since}: ${ending.description} (source ${ending.source}${persistent})`;
  }

  if (ending.kind === "workflow") {
    const progress =
      ending.progress === null
        ? ""
        : ` (${ending.progress.agentsDone}/${ending.progress.agentsTotal} agents done, ${ending.progress.totalTokens} tokens)`;

    return `- ${row.processId} [workflow] ${row.status}${since}: ${ending.description}${progress}`;
  }

  const subagent = ending.subagentId === null ? "" : ` (subagent ${ending.subagentId})`;
  const error = ending.error === null ? "" : `; reported: ${ending.error}`;

  return `- ${row.processId} [${ending.taskType} task] ${row.status}${since}: ${ending.description}${subagent}${error}`;
}

/**
 * Turn one reading into the receipt the page draws.
 *
 * An empty list is stated as such rather than drawn as a blank receipt: nothing
 * running is an answer the engine gave, and a reader who saw nothing at all could
 * not tell it from a route that never answered.
 *
 * @param rows the projected rows the engine reported
 * @param scopeLabel the `agent/conversation` pair the reading is about
 * @returns one receipt, one line per process
 */
export function backgroundProcessesReceipt(
  rows: readonly BackgroundProcessRow[],
  scopeLabel: string,
): string {
  if (rows.length === 0) {
    return `maintenance bg: no background processes are running for ${scopeLabel}`;
  }

  const header = `maintenance bg: ${rows.length} background process${
    rows.length === 1 ? "" : "es"
  } for ${scopeLabel}`;
  const lines = rows.map(rowLine);

  return `${header}\n${lines.join("\n")}\nStop one with: /maintenance bg stop <process id>`;
}

/**
 * Describe one process for a sentence, in the terms the engine reported.
 *
 * @param ending what the row reported
 * @returns one English phrase naming the process
 */
export function describeEnding(ending: BackgroundProcessEnding): string {
  if (ending.kind === "shell-command") return `a shell command (${ending.command})`;
  if (ending.kind === "monitor") return `a background monitor (${ending.description})`;
  if (ending.kind === "workflow") return `a workflow run (${ending.description})`;

  return `a ${ending.taskType} task (${ending.description})`;
}

/**
 * Carry one read outcome that produced no rows into the panel's vocabulary.
 *
 * @param outcome the read's outcome
 * @param scopeLabel the pair that was asked about
 * @returns the refusal to answer with
 */
function readRefusal(
  outcome: Exclude<BackgroundProcessesReadOutcome, { kind: "read" }>,
  scopeLabel: string,
): RecordsRefusal {
  if (outcome.kind === "rejected") {
    return {
      ok: false,
      code: "MALFORMED_RESPONSE",
      detail: `the status frame for ${scopeLabel} carried a process list this build cannot read (${outcome.problem}).`,
    };
  }

  if (outcome.kind === "refused") {
    return {
      ok: false,
      code: outcome.code,
      detail: outcome.detail ?? "the engine did not accept the status replay request.",
      ...(outcome.engineText === null ? {} : { engineText: outcome.engineText }),
    };
  }

  if (outcome.kind === "stale") {
    return reRead("the connection moved before the status replay was answered.");
  }

  return reRead(
    `the engine did not replay a status for ${scopeLabel}. Run /maintenance bg again to read the processes that are running.`,
  );
}

/** What one list read came to: rows, or the refusal that stands in for them. */
type ListReading =
  | { readonly ok: true; readonly rows: readonly BackgroundProcessRow[] }
  | { readonly ok: false; readonly refusal: RecordsRefusal };

/**
 * Read the bound conversation's processes from the shared projection.
 *
 * @param ports the ports the command was given, with the live pair already stamped
 * @param scopeLabel the pair a sentence names
 * @returns the rows or the refusal
 */
async function readList(ports: MaintenanceRecordsPorts, scopeLabel: string): Promise<ListReading> {
  if (ports.changes === undefined) {
    return {
      ok: false,
      refusal: unavailable(
        "this shell has no device-state source, so the background processes were not read.",
      ),
    };
  }

  const scope: RuntimeScope = {
    agent_id: ports.agentId,
    conversation_id: ports.conversationId,
  };

  const outcome = await readBackgroundProcesses(
    {
      changes: ports.changes,
      send: async () => {
        try {
          return await ports.send(backgroundProcessSyncRequest(scope));
        } catch {
          return {
            ok: false,
            code: "SEND_FAILED",
            detail: "the status replay request could not be sent.",
          } as CommandReply;
        }
      },
      timers: ports.timers ?? SYSTEM_TIMERS,
      ...(ports.currentGeneration === undefined
        ? {}
        : { currentGeneration: ports.currentGeneration }),
    },
    { scope, generation: ports.generation },
  );

  if (outcome.kind !== "read") {
    return { ok: false, refusal: readRefusal(outcome, scopeLabel) };
  }

  // The reading names the connection it belongs to. A receipt drawn from a
  // connection this panel left would describe an engine that is gone.
  if (outcome.reading.generation !== ports.generation) {
    return {
      ok: false,
      refusal: reRead(
        "the connection moved while the processes were being read. Run /maintenance bg again once this panel is bound to the live connection.",
      ),
    };
  }

  // The projection holds no rows between reads, but the connection can move
  // while one read is in flight: a home switch or a child restart replaces the
  // engine between the replay and its answer. The rows that arrived belong to
  // the engine before the move, so they are never handed to a reader looking at
  // the connection after it -- the second read is the one that may report rows.
  if (ports.currentGeneration !== undefined) {
    let live: number;

    try {
      live = ports.currentGeneration();
    } catch {
      live = -1;
    }

    if (live !== ports.generation) {
      return {
        ok: false,
        refusal: reRead(
          "the connection moved while the processes were being read, so those rows belong to the engine before it. Run /maintenance bg again.",
        ),
      };
    }
  }

  return { ok: true, rows: outcome.reading.rows };
}

/** @param query what the reader typed after the path @returns its words */
function wordsOf(args: string): string[] {
  const trimmed = args.trim();

  return trimmed === "" ? [] : trimmed.split(/\s+/);
}

/**
 * Answer the background list, or the stop of one process the list named.
 *
 * @param ports the ports the command was given @param scopeLabel the pair a
 *   sentence names @param args what the reader typed after the path
 * @returns the receipt or the refusal
 */
async function background(
  ports: MaintenanceRecordsPorts,
  scopeLabel: string,
  args: string,
): Promise<CommandReply> {
  const words = wordsOf(args);

  if (words.length === 0) {
    const listed = await readList(ports, scopeLabel);

    return listed.ok
      ? answered(backgroundProcessesReceipt(listed.rows, scopeLabel))
      : listed.refusal;
  }

  if (words[0] !== "stop" || words.length !== 2) return badPayload(BG_USAGE);

  const processId = words[1] as string;

  // The confirmation may only describe a row the engine reports now, so the list
  // is read before the reader is asked: an id that is not running is refused with
  // the engine's own current state as the reason.
  const listed = await readList(ports, scopeLabel);

  if (!listed.ok) {
    return {
      ...listed.refusal,
      detail: `the process list could not be read, so no stop was sent: ${listed.refusal.detail}`,
    };
  }

  const row = listed.rows.find((entry) => entry.processId === processId);

  if (row === undefined) {
    return {
      ok: false,
      code: "REJECTED",
      detail: `no background process "${processId}" is running for ${scopeLabel}.`,
    };
  }

  const confirmStop = ports.confirmStop;

  if (confirmStop === undefined || confirmStop === null) {
    return unavailable("this shell has no native confirmation, so the stop was not sent.");
  }

  const outcome = await stopBackgroundProcess(
    {
      invoke: (call) => ports.send(call),
      confirm: confirmStop,
      ...(ports.currentGeneration === undefined
        ? {}
        : { currentGeneration: ports.currentGeneration }),
    },
    {
      scope: { agent_id: ports.agentId, conversation_id: ports.conversationId },
      generation: ports.generation,
      row,
    },
  );

  if (outcome.kind === "stale") {
    return reRead("the connection moved before the stop was sent, so nothing was written.");
  }

  if (outcome.kind === "unconfirmed") {
    return {
      ok: false,
      code: "REJECTED",
      detail: "the stop was not confirmed, so nothing was sent.",
    };
  }

  if (outcome.kind === "refused") {
    return {
      ok: false,
      code: outcome.code,
      detail: outcome.detail ?? "the stop was refused",
      ...(outcome.engineText === null ? {} : { engineText: outcome.engineText }),
    };
  }

  const sentence =
    outcome.kind === "stopped"
      ? `stopped background process ${outcome.processId} for ${scopeLabel}`
      : outcome.kind === "not-stopped"
        ? `the engine did not stop background process ${outcome.processId} for ${scopeLabel}${
            outcome.engineText === null ? "" : `: ${outcome.engineText}`
          }`
        : `the stop of background process ${outcome.processId} is unknown: its answer did not arrive, so it may or may not have been applied`;

  // The result is re-read from the same source, so the receipt states what is
  // running now rather than resting on the request that may have landed.
  const after = await readList(ports, scopeLabel);

  return answered(
    after.ok
      ? `${sentence}.\nWhat is running now:\n${backgroundProcessesReceipt(after.rows, scopeLabel)}`
      : `${sentence}.\nThe process list could not be read again: ${after.refusal.detail}`,
  );
}

/**
 * Open the settings page's read-only records for the bound agent.
 *
 * @param ports the ports the command was given @param args what the reader typed
 * @returns the receipt or the refusal
 */
function sessions(ports: MaintenanceRecordsPorts, args: string): CommandReply {
  if (args.trim() !== "") return badPayload(SESSIONS_USAGE);

  const openRecords = ports.openRecords;

  if (openRecords === undefined) {
    return unavailable(
      "this shell cannot open the settings page, so the hidden records were not opened.",
    );
  }

  let opened = false;

  try {
    opened = openRecords(ports.agentId, ports.conversationId);
  } catch {
    opened = false;
  }

  if (!opened) {
    return {
      ok: false,
      code: "REJECTED",
      detail: "the settings page did not open at its hidden records.",
    };
  }

  return answered(
    `opened the read-only hidden records for ${ports.agentId} in the settings page. It lists this agent's hidden conversations, and opening one shows its transcript; nothing there can be edited or deleted.`,
  );
}

/**
 * Run one record verb for one checked binding.
 *
 * @param name the verb @param ports the ports and the checked pair @param args
 *   what the reader typed after the path
 * @returns the receipt, or a mapped refusal
 */
export function runMaintenanceRecordsCommand(
  name: MaintenanceRecordsName,
  ports: MaintenanceRecordsPorts,
  args: string,
): Promise<CommandReply> {
  const scopeLabel = `${ports.agentId}/${ports.conversationId}`;

  if (name === "sessions") return Promise.resolve(sessions(ports, args));

  return background(ports, scopeLabel, args);
}
