/**
 * The panel's recall commands: the lexical words the engine backs, bound to the
 * extension host's live connection and to the shared passive-recall actions.
 *
 * Why the words are the lexical family
 *   The terminal's `/recall` is *passive* recall: the switch and the ten scalar
 *   knobs a real turn consults, read and written through the passive-recall read and
 *   write verbs, with the engine's dry run as the `now` word. The vector
 *   index is a different feature with its own status, switch and build
 *   (the vector index's capabilities), reached by `/recall embedding`; nothing here may present
 *   one as the other. `weight` and `depth` are printed beside the ten values
 *   because the terminal prints them too, and they belong to the index: reading
 *   them is this dispatcher's business, and writing them goes through the
 *   index's connect patch, which the sibling `recall-command-embedding.ts`
 *   owns. The `config` word therefore splits its write by key owner instead of
 *   refusing the two it cannot send lexically.
 *
 * Why the verbs are not re-implemented
 *   The request, the readback and the failure classification already live in the
 *   shared action module, which the settings page mounts. This module chooses a
 *   path, stamps the live scope and turns one answer into the panel's reply
 *   vocabulary; it owns no decision of its own, so a command and a settings page
 *   cannot disagree about what the engine reported.
 *
 * Why every write ends in a read
 *   The engine's answer to a switch or a settings patch is a receipt. The shared
 *   action reads the settings back after the write and hands out that readback as
 *   the value, and this module prints the readback — never the request — as the
 *   new state. Nothing here says "applied" before it has been read.
 *
 * Why `/recall build` sends the transcript index's own action
 *   The word rebuilds the lexical corpus passive recall searches, through the
 *   shared action over the contract's transcript-index build row. It is not the vector
 *   index's build: that one rebuilds an embedding space under
 *   `/recall embedding build`, and this dispatcher never sends it for this word.
 *   The receipt is the engine's pass summary -- the counts, the per-conversation
 *   failures and whether the budget cut the walk short -- and it claims nothing
 *   about what is on disk afterwards.
 *
 * Why an unknown answer is not a refusal
 *   A timeout, a link that closed in flight, an answer that decoded into
 *   nothing attributable: this side reports them as unknown, so the page keeps
 *   the reader's line and invites a read rather than a blind retry.
 */

import {
  createEmbeddingSettingsActions,
  createPassiveRecall,
  createRecallCorpus,
  PASSIVE_RECALL_DISPLAYS,
  PASSIVE_RECALL_DIVERSITIES,
  readPassiveRecallQuery,
  readPassiveRecallPatch,
} from "@haruyuki/core";
import type {
  CommandReply,
  CommandCall,
  EmbeddingConnectReading,
  PassiveRecallNowReading,
  PassiveRecallPatch,
  PassiveRecallSnapshot,
  RecallCommandPort,
  RecallCorpusSummary,
  RecallScope,
} from "@haruyuki/core";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import {
  createEmbeddingCommandDispatch,
  EMBEDDING_COMMAND_ACTION_PATHS,
  isVectorOwnedKey,
  parseVectorKnob,
  type EmbeddingCommandDispatch,
} from "./recall-command-embedding.js";
import type { SpaceResetConfirmer } from "./settings-space-reset-confirm.js";

/** The canonical paths the panel's table carries today. */
export const RECALL_COMMAND_PATHS = Object.freeze({
  status: "recall status",
  on: "recall on",
  off: "recall off",
  build: "recall build",
  memoryStatus: "memory recall status",
  memoryOn: "memory recall on",
  memoryOff: "memory recall off",
  memoryBuild: "memory recall build",
} as const);

/**
 * The two lexical words the panel's table does not carry yet.
 *
 * They are declared here so the dispatcher is complete and testable, and kept out
 * of {@link RECALL_COMMAND_ACTION_PATHS} because that list is compared with the
 * panel's own declaration table: a path this module claims but the table omits
 * would be refused before any dispatcher saw it. Adding the four rows
 * (`recall config`, `recall now` and their `memory recall` spellings) to that
 * table is what makes these reachable; nothing in this module changes.
 */
export const RECALL_LEXICAL_PATHS = Object.freeze({
  config: "recall config",
  now: "recall now",
  memoryConfig: "memory recall config",
  memoryNow: "memory recall now",
} as const);

/** The one action each path carries. */
type RecallCommandVerb = "status" | "on" | "off" | "config" | "now" | "build";

/** Every canonical path this dispatcher carries, by verb. */
const VERB_BY_PATH: ReadonlyMap<string, RecallCommandVerb> = new Map(
  [...Object.entries(RECALL_COMMAND_PATHS), ...Object.entries(RECALL_LEXICAL_PATHS)].map(
    ([key, path]) => {
      const bare = key.startsWith("memory")
        ? key.slice("memory".length).toLowerCase()
        : key.toLowerCase();

      return [path, bare as RecallCommandVerb];
    },
  ),
);

/**
 * The paths the panel's whitelist must carry for these commands to arrive.
 *
 * The vector-index family's eighteen spellings travel with the lexical ones
 * because the panel's recall owner carries both halves, and a path the table
 * omits would be refused before any dispatcher saw it.
 */
export const RECALL_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze([
  ...Object.values(RECALL_COMMAND_PATHS),
  ...Object.values(RECALL_LEXICAL_PATHS),
  ...EMBEDDING_COMMAND_ACTION_PATHS,
]);

/**
 * @param path a canonical tree path
 * @returns the verb this dispatcher carries for it, or `null` for any other path
 */
export function recallCommandVerbOf(path: string): RecallCommandVerb | null {
  return VERB_BY_PATH.get(path) ?? null;
}

/** What the dispatcher needs from the extension host. */
export interface RecallCommandDispatchDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink; codes only, never the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** The editor's consent question, or `undefined` for the editor's own modal. */
  readonly confirmReset?: SpaceResetConfirmer;
}

/** The panel channel's half of the recall commands. */
export interface RecallCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/* Copy ---------------------------------------------------------------------- */

/** The ten keys `/recall config` prints, in the engine's own order. */
export const RECALL_CONFIG_KEYS = [
  "timeout",
  "dedup",
  "limit",
  "excerpt",
  "chars",
  "ratio",
  "diversity",
  "display",
  "weight",
  "depth",
] as const;

/** One tuning key. */
export type RecallConfigKey = (typeof RECALL_CONFIG_KEYS)[number];

/** The eight keys the lexical settings verb owns. */
const WRITABLE_KEYS = new Set<RecallConfigKey>([
  "timeout",
  "dedup",
  "limit",
  "excerpt",
  "chars",
  "ratio",
  "diversity",
  "display",
]);

/** The two keys the vector index owns; this family only reads them. */
const VECTOR_KEYS = new Set<RecallConfigKey>(["weight", "depth"]);

/** The vector index's two knobs, as the index's own config read reports them. */
export interface RecallVectorKnobs {
  readonly enabled: boolean;
  readonly weight: number;
  readonly candidateDepth: number;
}

/** What the panel prints for one scoped read. */
interface RecallReading {
  readonly snapshot: PassiveRecallSnapshot;
  readonly vector: RecallVectorKnobs | null;
  readonly vectorUnavailable: string | null;
}

/** One line per scalar, plus the two the vector index owns. */
export function recallSettingsLines(reading: RecallReading): string[] {
  const { snapshot } = reading;
  const lines = [
    `  switch ${snapshot.enabled ? "on" : "off"} · timeout ${
      snapshot.timeoutMs === 0 ? "none" : `${snapshot.timeoutMs}ms`
    } · dedup ${snapshot.dedupTurns} turns · limit ${snapshot.limit}`,
    `  excerpt ${snapshot.excerptCharacters}/${snapshot.totalCharacters} chars · ${snapshot.excerptLines} lines around a hit · ratio ${snapshot.minScoreRatio}`,
    `  diversity ${snapshot.diversity} · display ${snapshot.display}`,
  ];

  if (reading.vector !== null) {
    const vector = reading.vector;
    lines.push(
      `  weight ${vector.weight} · depth ${vector.candidateDepth} (vector index ${
        vector.enabled ? "on" : "off"
      }; owned by the vector index, not by the lexical settings)`,
    );
  } else if (reading.vectorUnavailable !== null) {
    lines.push(`  ${reading.vectorUnavailable}`);
  }

  return lines;
}

/**
 * The receipt for `/recall status`.
 *
 * The terminal's status word also reports the trip breaker, the consecutive
 * failure count, the last decision and the transcript-index coverage. Those come
 * from the in-process runtime and the local corpus, and the lexical settings read
 * carries none of them: the receipt says what it read and does not invent the
 * rest.
 *
 * @param reading the lexical values and the index's two knobs
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt the input area draws
 */
export function recallStatusReceipt(reading: RecallReading, scope: string): string {
  return [
    `recall status for ${scope}: passive recall is ${reading.snapshot.enabled ? "on" : "off"}`,
    ...recallSettingsLines(reading),
    "  the terminal's status word also reports the breaker and the transcript-index coverage; the lexical settings read does not carry them",
  ].join("\n");
}

/**
 * The receipt for `/recall on` and `/recall off`.
 *
 * @param path the canonical path the reader typed
 * @param reading the values read back after the write
 * @param scope the agent and conversation the write was filed under
 * @returns the receipt the input area draws
 */
export function recallSwitchReceipt(path: string, reading: RecallReading, scope: string): string {
  return [
    `${path} for ${scope}: the engine accepted the write; the readback is passive recall ${
      reading.snapshot.enabled ? "on" : "off"
    }`,
    ...recallSettingsLines(reading),
  ].join("\n");
}

/**
 * The receipt for `/recall config`.
 *
 * @param reading the ten lexical values and the index's two knobs
 * @param scope the agent and conversation the read was filed under
 * @param key one key to print, or omitted for the table
 * @returns the receipt the input area draws
 */
export function recallConfigReceipt(
  reading: RecallReading,
  scope: string,
  key?: RecallConfigKey,
): string {
  const rows = configRows(reading);

  if (key !== undefined) {
    return [
      `recall config ${key} for ${scope}: ${rows[key]}`,
      key === "weight" || key === "depth"
        ? "  this key belongs to the vector index; it is written through the vector connect patch: /recall config weight <0..1> | /recall config depth <n>"
        : `  set it with /recall config ${key} <value>`,
    ].join("\n");
  }

  return [
    `recall config for ${scope}`,
    ...RECALL_CONFIG_KEYS.map((name) => `  ${name.padEnd(10)} ${rows[name]}`),
    ...(reading.vectorUnavailable === null ? [] : [`  ${reading.vectorUnavailable}`]),
    "  lexical keys: timeout, dedup, limit, excerpt, chars, ratio, diversity, display; weight and depth belong to the vector index and are written through its connect patch",
    "  set one with /recall config <key> <value>",
  ].join("\n");
}

/** One printable value per tuning key. */
export function configRows(reading: RecallReading): Record<RecallConfigKey, string> {
  const { snapshot } = reading;
  return {
    timeout: snapshot.timeoutMs === 0 ? "0 ms (no limit)" : `${snapshot.timeoutMs} ms`,
    dedup: `${snapshot.dedupTurns} turns`,
    limit: `${snapshot.limit}`,
    excerpt: `${snapshot.excerptLines} lines`,
    chars: `${snapshot.excerptCharacters} / ${snapshot.totalCharacters}`,
    ratio: `${snapshot.minScoreRatio}`,
    diversity: snapshot.diversity,
    display: snapshot.display,
    weight:
      reading.vector === null
        ? "not read"
        : `${reading.vector.weight}${reading.vector.enabled ? "" : " (vector index off)"}`,
    depth: reading.vector === null ? "not read" : `${reading.vector.candidateDepth}`,
  };
}

/** The receipt for one accepted lexical write. */
export function recallWriteReceipt(
  path: string,
  label: string,
  reading: RecallReading,
  scope: string,
): string {
  return [
    `${path} ${label} for ${scope}: the engine accepted the write; the readback is`,
    ...recallSettingsLines(reading),
  ].join("\n");
}

/**
 * The receipt for one vector-owned tuning write (`/recall config weight|depth`).
 *
 * The value belongs to the index, so the write goes through the index's connect
 * patch and that route reads the config back afterwards. The receipt prints the
 * read-back, names the two knobs beside it, and says which keys stay lexical.
 */
export function vectorKnobReceipt(
  path: string,
  key: "weight" | "depth",
  label: string,
  request: { readonly weight?: number; readonly candidateDepth?: number },
  reading: EmbeddingConnectReading,
  scope: string,
): string {
  const readBack = key === "weight" ? reading.config.weight : reading.config.candidateDepth;
  const requested = key === "weight" ? request.weight : request.candidateDepth;

  const lines = [
    `${path} ${key} for ${scope}: the vector connect patch read the ${label} back as ${readBack}`,
    `  vector index ${reading.config.enabled ? "on" : "off"} · weight ${reading.config.weight} · depth ${reading.config.candidateDepth}`,
  ];

  if (requested !== undefined && requested !== readBack) {
    lines.push(
      `  the requested ${key} was ${requested}; the read-back is the state the engine keeps`,
    );
  }

  if (reading.requiresRebuild) {
    lines.push("  the read-back asks for a rebuild: /recall embedding build --full");
  }

  lines.push(
    "  weight and depth belong to the vector index; timeout, dedup, limit, excerpt, chars, ratio, diversity and display belong to lexical recall",
  );

  return lines.join("\n");
}

/** Words that make the dry run unmistakable. */
const DRY_RUN = "dry run: a real turn would inject these passages";

/**
 * The receipt for `/recall now`.
 *
 * The engine's dry run never writes the dedup window, a reminder or a
 * transcript, so the receipt states what would be injected rather than what was.
 *
 * @param reading the engine's verdict and passages
 * @param scope the agent and conversation the search was filed under
 * @param query the query the reader typed
 * @returns the receipt the input area draws
 */
export function recallNowReceipt(
  reading: PassiveRecallNowReading,
  scope: string,
  query: string,
): string {
  const lines = [
    `recall now for ${scope}: ${DRY_RUN}`,
    `  verdict ${reading.status}; ${reading.passages.length} passage${
      reading.passages.length === 1 ? "" : "s"
    }${reading.timedOut ? "; the budget cut the search short" : ""}`,
  ];

  if (reading.reason !== null) lines.push(`  engine reason: ${reading.reason}`);

  for (const passage of reading.passages) {
    lines.push(`  — ${passage.source}: ${passage.header}`, `    ${passage.text}`);
  }

  if (reading.passages.length === 0) {
    lines.push("  the engine returned no passage; nothing would be injected");
  }

  return lines.join("\n");
}

/** One engine-supplied string, kept to one bounded line of a receipt. */
function corpusLine(value: string): string {
  const flattened = value.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim();
  return flattened.length <= 160 ? flattened : `${flattened.slice(0, 157)}...`;
}

/**
 * The receipt for `/recall build`.
 *
 * The engine answers one whole pass with its own summary, so this prints the
 * counts it reported and never a state this side inferred. A partial pass keeps
 * its failure rows beside the counts instead of becoming "failed": each row names
 * the conversation and the engine's reason, and a timed-out pass says its
 * counters describe only the slice it reached. The final line is the boundary of
 * the claim: the receipt does not assert what is on disk, and it does not claim
 * the pass wrote nothing either.
 *
 * @param summary the engine's pass summary
 * @param scope the agent and conversation the pass was filed under
 * @returns the receipt the input area draws
 */
export function recallCorpusReceipt(summary: RecallCorpusSummary, scope: string): string {
  const lines = [
    `recall build for ${scope}: the engine reported the transcript index pass`,
    `  conversations ${summary.conversations} · indexed ${summary.indexed} · skipped ${summary.skipped} · records ${summary.records} · failed ${summary.failures.length} · elapsed ${summary.elapsedMs} ms`,
  ];

  if (summary.failures.length > 0) {
    lines.push("  conversations the pass could not index:");
    for (const row of summary.failures) {
      lines.push(`  — ${corpusLine(row.conversationKey)}: ${corpusLine(row.reason)}`);
    }
  }

  if (summary.timedOut) {
    lines.push(
      "  the budget cut the pass short: these counters describe only the conversations it reached",
      "  the pass is not rolled back, so running it again re-ingests every conversation",
    );
  }

  lines.push("  this is the engine's summary; what the sidecars contain now is not claimed here");

  return lines.join("\n");
}

/**
 * A key's value written through the lexical settings verb.
 *
 * @param key one of the ten tuning keys
 * @param words the words after the key
 * @returns the patch, or the reason the value was refused
 */
export function configPatchOf(
  key: RecallConfigKey,
  words: readonly string[],
):
  | { readonly ok: true; readonly patch: PassiveRecallPatch; readonly label: string }
  | { readonly ok: false; readonly detail: string } {
  if (VECTOR_KEYS.has(key)) {
    return {
      ok: false,
      detail: `${key} belongs to the vector index: the lexical settings write does not accept it, and the command writes it through the vector connect patch instead. This refusal is only reached when that route was skipped.`,
    };
  }

  if (!WRITABLE_KEYS.has(key)) return { ok: false, detail: `unknown recall config key: ${key}` };

  const one = (): string | undefined => (words.length === 1 ? words[0] : undefined);
  const count = (): number | null => {
    const value = one();
    if (value === undefined || !/^\d+$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  };
  const ratio = (): number | null => {
    const value = one();
    if (value === undefined) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : null;
  };

  switch (key) {
    case "timeout": {
      const value = count();
      return value === null
        ? {
            ok: false,
            detail: "`/recall config timeout` needs milliseconds, e.g. 1000 (0 = no limit)",
          }
        : { ok: true, patch: { timeoutMs: value }, label: "timeout" };
    }
    case "dedup": {
      const value = count();
      return value === null
        ? {
            ok: false,
            detail: "`/recall config dedup` needs a number of turns, e.g. 10 (0 = no window)",
          }
        : { ok: true, patch: { dedupTurns: value }, label: "dedup window" };
    }
    case "limit": {
      const value = count();
      return value === null
        ? {
            ok: false,
            detail: "`/recall config limit` needs a number of passages, e.g. 3 (0 = none)",
          }
        : { ok: true, patch: { limit: value }, label: "limit" };
    }
    case "excerpt": {
      const value = count();
      return value === null
        ? {
            ok: false,
            detail: "`/recall config excerpt` needs a line count, e.g. 2 (0 = the hit line only)",
          }
        : { ok: true, patch: { excerptLines: value }, label: "excerpt lines" };
    }
    case "chars": {
      const per = words.length >= 1 ? Number(words[0]) : Number.NaN;
      if (!Number.isSafeInteger(per) || per < 0) {
        return {
          ok: false,
          detail: "`/recall config chars` needs a per-passage budget, e.g. 400 [total]",
        };
      }
      if (words.length === 1) {
        return { ok: true, patch: { excerptCharacters: per }, label: "excerpt characters" };
      }
      const total = Number(words[1]);
      if (words.length > 2 || !Number.isSafeInteger(total) || total < 0) {
        return {
          ok: false,
          detail: "`/recall config chars` takes at most two non-negative numbers",
        };
      }
      return {
        ok: true,
        patch: { excerptCharacters: per, totalCharacters: total },
        label: "character budget",
      };
    }
    case "ratio": {
      const value = ratio();
      return value === null
        ? { ok: false, detail: "`/recall config ratio` needs a number from 0 to 1, e.g. 0.35" }
        : { ok: true, patch: { minScoreRatio: value }, label: "score ratio" };
    }
    case "diversity": {
      const value = one();
      const match = PASSIVE_RECALL_DIVERSITIES.find((mode) => mode === value);
      return match === undefined
        ? {
            ok: false,
            detail: `\`/recall config diversity\` needs one of: ${PASSIVE_RECALL_DIVERSITIES.join(", ")}`,
          }
        : { ok: true, patch: { diversity: match }, label: "diversity" };
    }
    case "display": {
      const value = one();
      const match = PASSIVE_RECALL_DISPLAYS.find((tier) => tier === value);
      return match === undefined
        ? {
            ok: false,
            detail: `\`/recall config display\` needs one of: ${PASSIVE_RECALL_DISPLAYS.join(", ")}`,
          }
        : { ok: true, patch: { display: match }, label: "display" };
    }
    default:
      return { ok: false, detail: `unknown recall config key: ${key}` };
  }
}

/** Whether a typed word names a tuning key. */
export function isRecallConfigKey(value: string | undefined): value is RecallConfigKey {
  return value !== undefined && (RECALL_CONFIG_KEYS as readonly string[]).includes(value);
}

/* Sending ------------------------------------------------------------------- */

/** The engine-side codes the command layer adds, mapped onto the client's set. */
const ENGINE_CODE_OF: Readonly<Record<string, "UNKNOWN_COMMAND" | "REJECTED" | "NOT_CONNECTED">> = {
  COMMAND_UNKNOWN_CAPABILITY: "UNKNOWN_COMMAND",
  COMMAND_CAPABILITY_UNAVAILABLE: "UNKNOWN_COMMAND",
  COMMAND_SCOPE_REQUIRED: "REJECTED",
  COMMAND_BAD_PAYLOAD: "REJECTED",
  COMMAND_CHANNEL_UNAVAILABLE: "NOT_CONNECTED",
};

/** The engine-client codes this module passes through unchanged. */
const CLIENT_CODES: ReadonlySet<string> = new Set([
  "TIMEOUT",
  "UNKNOWN_COMMAND",
  "REJECTED",
  "NOT_CONNECTED",
  "SEND_FAILED",
  "MALFORMED_RESPONSE",
  "AUTH_FAILED",
]);

/**
 * Read one command-layer failure as the shared action's send answer.
 *
 * @param reply the command layer's failure
 * @returns the send answer the shared action expects
 */
function sendFailure(reply: Extract<CommandReply, { readonly ok: false }>): {
  readonly ok: false;
  readonly error: {
    readonly code: "TIMEOUT" | "UNKNOWN_COMMAND" | "REJECTED" | "NOT_CONNECTED";
    readonly detail: string;
    readonly engineText?: string;
  };
} {
  const mapped = ENGINE_CODE_OF[reply.code];
  const code = CLIENT_CODES.has(reply.code)
    ? (reply.code as "TIMEOUT" | "UNKNOWN_COMMAND" | "REJECTED" | "NOT_CONNECTED")
    : (mapped ?? "REJECTED");

  return {
    ok: false,
    error: {
      code,
      detail: reply.detail ?? "the command layer refused the recall request",
      ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
    },
  };
}

/* The dispatcher ------------------------------------------------------------ */

/**
 * Build the dispatcher over the workspace runtime.
 *
 * @param deps the live connection and the log sink
 * @returns the panel channel's half of the recall commands
 */
export function createRecallCommandDispatch(
  deps: RecallCommandDispatchDeps,
): RecallCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  /**
   * The vector-index half, over the same live connection.
   *
   * It is a dispatcher of its own because its words reach different
   * capabilities; this owner delegates a path to it when it claims one.
   */
  const embeddingCommands: EmbeddingCommandDispatch = createEmbeddingCommandDispatch(deps);

  /** The command port for one agent over the live child. */
  const portFor = (agentId: string): RecallCommandPort => ({
    agentId,
    send: async (request) => {
      const live = deps.source.connection();
      const body = request.body;

      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return {
          ok: false,
          error: { code: "REJECTED", detail: "the recall request carried no body" },
        };
      }

      const call: CommandCall = {
        capability: request.capability,
        body: body as Record<string, unknown>,
        ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
      };
      const reply = await deps.source.invoke(live.home, call);

      if (reply.ok) {
        return reply.completion === "answered"
          ? { ok: true, data: reply.data, raw: reply }
          : {
              ok: false,
              error: { code: "TIMEOUT", detail: "the engine wrote the request but sent no answer" },
            };
      }

      return sendFailure(reply);
    },
  });

  /** The sentence a page stamped under another activation is refused with. */
  const staleReason = (scope: PanelCommandScope): string | null => {
    const origin = scope.origin;

    if (origin === undefined) return null;

    const live = deps.source.connection();

    if (live.phase !== "connected" || live.home === "") {
      return "the engine is not connected, so the recall request was not sent";
    }

    if (origin.homeId !== live.home || origin.connectionGeneration !== String(live.generation)) {
      return "the connection moved since this page read it, so the recall request was not sent. Run the command again once the panel is bound to the live connection.";
    }

    return null;
  };

  /** One refusal that proves nothing was sent. */
  const refused = (detail: string): CommandReply => ({ ok: false, code: "REJECTED", detail });

  /** One receipt for the input area. */
  const completed = (output: string): CommandReply => ({
    ok: true,
    completion: "answered",
    data: { output },
  });

  /** Turn one failed action answer into the panel's reply. */
  const failureReply = (failure: {
    readonly reason: string;
    readonly clientCode?: string | null;
    readonly message: string;
    readonly engineText: string | null;
  }): CommandReply => {
    const notSent =
      failure.reason === "invalid-input" ||
      failure.reason === "scope-mismatch" ||
      failure.reason === "runtime-unavailable" ||
      failure.reason === "refused" ||
      failure.clientCode === "REJECTED";

    return notSent
      ? {
          ok: false,
          code: "REJECTED",
          detail: failure.message,
          ...(failure.engineText === null ? {} : { engineText: failure.engineText }),
        }
      : {
          ok: false,
          code: "TIMEOUT",
          detail: failure.message,
          ...(failure.engineText === null ? {} : { engineText: failure.engineText }),
        };
  };

  /** Read the lexical values, plus the index's two knobs, for one scope. */
  const readAll = async (scope: RecallScope): Promise<RecallReading | CommandReply> => {
    const port = portFor(scope.agentId);
    const passive = await createPassiveRecall(port).read(scope);

    if (!passive.ok) return failureReply(passive.error);

    const vectorReading = await createEmbeddingSettingsActions(port).readConfig(scope);

    if (!vectorReading.ok) {
      return {
        snapshot: passive.value,
        vector: null,
        vectorUnavailable: `weight and depth are not shown: the vector index's own config could not be read (${vectorReading.error.message})`,
      };
    }

    return {
      snapshot: passive.value,
      vector: {
        enabled: vectorReading.value.config.enabled,
        weight: vectorReading.value.config.weight,
        candidateDepth: vectorReading.value.config.candidateDepth,
      },
      vectorUnavailable: null,
    };
  };

  /** Whether a value is a receipt rather than a reading. */
  const isReply = (value: RecallReading | CommandReply): value is CommandReply => "ok" in value;

  return {
    handles(path: string): boolean {
      return recallCommandVerbOf(path) !== null || embeddingCommands.handles(path);
    },

    async run(scope, path, args): Promise<CommandReply> {
      if (embeddingCommands.handles(path)) return embeddingCommands.run(scope, path, args);

      const verb = recallCommandVerbOf(path);

      if (verb === null) {
        return {
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this dispatcher does not carry that path",
        };
      }

      const words = args.trim() === "" ? [] : args.trim().split(/\s+/);

      const usage =
        verb === "now"
          ? `usage: /${path} <query>`
          : verb === "config"
            ? `usage: /${path} [<key> [value]]`
            : `usage: /${path}`;

      if (verb === "status" || verb === "on" || verb === "off") {
        if (words.length > 0) return refused(usage);
      } else if (verb === "now") {
        if (words.length === 0) return refused(usage);
      } else if (verb === "build") {
        // The pass is whole-store by design; a flag here would invent a selector
        // the capability does not have.
        if (words.length > 0) return refused(usage);
      }

      const stale = staleReason(scope);
      if (stale !== null) return refused(stale);

      const target: RecallScope = {
        agentId: scope.agentId,
        conversationId: scope.conversationId,
      };
      const scopeText = `${scope.agentId}/${scope.conversationId}`;

      log("recall.command", { verb });

      if (verb === "build") {
        const corpus = await createRecallCorpus(portFor(target.agentId)).build(target);
        return corpus.ok
          ? completed(recallCorpusReceipt(corpus.value, scopeText))
          : failureReply(corpus.error);
      }

      if (verb === "status") {
        const reading = await readAll(target);
        if (isReply(reading)) return reading;
        return completed(recallStatusReceipt(reading, scopeText));
      }

      if (verb === "on" || verb === "off") {
        const passive = createPassiveRecall(portFor(target.agentId));
        const written = await passive.write(target, { enabled: verb === "on" });

        if (!written.ok) return failureReply(written.error);

        const reading = await readAll(target);
        if (isReply(reading)) return reading;
        return completed(recallSwitchReceipt(path, reading, scopeText));
      }

      if (verb === "now") {
        const query = readPassiveRecallQuery(words.join(" "));
        if (!query.ok) return refused(query.error.message);

        const passive = createPassiveRecall(portFor(target.agentId));
        const reading = await passive.now(target, query.value);

        return reading.ok
          ? completed(recallNowReceipt(reading.value, scopeText, query.value))
          : failureReply(reading.error);
      }

      // `config`: print the table, print one key, or write one of the eight
      // lexical keys and print the readback.
      const key = words[0];
      if (key !== undefined && !isRecallConfigKey(key)) {
        return refused(
          `unknown recall config key: ${key}. Keys: ${RECALL_CONFIG_KEYS.join(", ")}.`,
        );
      }

      if (key !== undefined && words.length === 1) {
        const reading = await readAll(target);
        if (isReply(reading)) return reading;
        return completed(recallConfigReceipt(reading, scopeText, key));
      }

      if (key === undefined) {
        const reading = await readAll(target);
        if (isReply(reading)) return reading;
        return completed(recallConfigReceipt(reading, scopeText));
      }

      // `weight` and `depth` belong to the vector index: the lexical settings
      // verb does not accept them and the index's config verb does not carry
      // them, so they are written through its connect patch and the receipt
      // prints the config that patch read back.
      if (isVectorOwnedKey(key)) {
        const knob = parseVectorKnob(key, words.slice(1));
        if (!knob.ok) return refused(knob.detail);

        const vector = await createEmbeddingSettingsActions(portFor(target.agentId)).connect(
          target,
          knob.patch,
        );

        if (!vector.ok) return failureReply(vector.error);

        return completed(
          vectorKnobReceipt(path, key, knob.label, knob.patch, vector.value, scopeText),
        );
      }

      const patch = configPatchOf(key, words.slice(1));
      if (!patch.ok) return refused(patch.detail);

      const typed = readPassiveRecallPatch(patch.patch);
      if (!typed.ok) return refused(typed.error.message);

      const passive = createPassiveRecall(portFor(target.agentId));
      const written = await passive.write(target, typed.value);

      if (!written.ok) return failureReply(written.error);

      const reading = await readAll(target);
      if (isReply(reading)) return reading;

      return completed(
        recallWriteReceipt(path, `<${key}>`, reading, scopeText) +
          `\n  ${key} is now ${configRows(reading)[key]}`,
      );
    },
  };
}
