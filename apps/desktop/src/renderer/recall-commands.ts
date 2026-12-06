/**
 * The recall family's command section for a desktop pane: the lexical words the
 * engine backs, their receipts, and the one route both the settings page and
 * this section use.
 *
 * Why the words are the lexical family
 *   The terminal's `/recall` is *passive* recall: the switch and the ten scalar
 *   knobs a real turn consults, read and written through the passive-recall read and
 *   write verbs, with the engine's dry run as the `now` word. The vector
 *   index's status, switch and build are a different feature with its own
 *   capabilities; nothing here presents one as the other. `weight` and `depth`
 *   are printed beside the ten values because the terminal prints them too, and
 *   they belong to the index: reading them is this section's business, and
 *   writing them is the vector connect patch's, which the sibling
 *   `recall-command-embedding.ts` owns. The `config` word therefore splits its
 *   write by key owner instead of refusing the two it cannot send lexically.
 *
 * Why one route and not a second one
 *   The settings page already mounts the shared actions over the settings
 *   channel, and that channel carries the claim, the scope and the connection
 *   generation the main process re-checks. A command that reached the engine by
 *   another path would be a second answer to the same question, and the first one
 *   to disagree would be the one on screen. This section therefore composes the
 *   page's own `passiveRecall` and `embedding` adapters over the pane's bridge; it
 *   adds no main-process verb of its own and caches no reading.
 *
 * Why the receipt is composed here and not translated
 *   The shared toolbar draws a receipt verbatim, and the maintenance section
 *   already sets the rule: a machine receipt is English ASCII so a log and a page
 *   read the same text. These sentences name the engine's own reading and never a
 *   state this side inferred.
 *
 * Why a write always ends in a read
 *   The engine's answer to a write is a receipt. The shared action reads the
 *   settings back after the write and hands out that readback; this section
 *   prints the readback, never the request. Nothing here says "applied" before it
 *   has been read.
 *
 * Why `/recall build` is in the table, and what it is not
 *   The word rebuilds the transcript index passive recall searches, through the
 *   settings channel's own build verb on the engine's transcript-corpus build
 *   capability. It is not the vector index's build: that one rebuilds an embedding
 *   space under `/recall embedding build`, and this section never sends it for
 *   this word. The receipt is the engine's pass summary -- the counts, the
 *   per-conversation failures and whether the budget cut the walk short -- and it
 *   claims nothing about what is on disk afterwards.
 *
 * Why a refusal is not a completed run
 *   The page clears the submitted line only for `completed`, so a refusal keeps
 *   the reader's words in front of them. A request whose answer may have been lost
 *   is `unknown` rather than refused, because claiming it did not happen is the
 *   one claim a reader would act on by retrying.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type EmbeddingConnectReadingView,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import { SETTINGS_CHANNELS } from "../shared/channels/settings.js";
import type {
  PassiveRecallNowAnswer,
  PassiveRecallReadAnswer,
  PassiveRecallVectorReading,
  PassiveRecallWriteAnswer,
  RecallCorpusBuildAnswer,
  RecallCorpusBuildRequest,
} from "../shared/channels/settings.js";
import type {
  PassiveRecallNowReading,
  PassiveRecallPatch,
  PassiveRecallSnapshot,
  RecallCorpusSummary,
} from "@haruyuki/core";

import { createDesktopSettingsActions, type SettingsActionsBridge } from "./settings-actions.js";
import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import { isVectorOwnedKey, parseVectorKnob } from "./recall-command-embedding-receipts.js";

/** The canonical paths, in the spellings the command tree declares. */
export const RECALL_COMMAND_PATHS = Object.freeze({
  status: "recall status",
  on: "recall on",
  off: "recall off",
  build: "recall build",
  config: "recall config",
  now: "recall now",
  memoryStatus: "memory recall status",
  memoryOn: "memory recall on",
  memoryOff: "memory recall off",
  memoryBuild: "memory recall build",
  memoryConfig: "memory recall config",
  memoryNow: "memory recall now",
} as const);

/** The one action id each path carries. */
type RecallCommandVerb = "status" | "on" | "off" | "build" | "config" | "now";

/** The words the engine backs, in both spellings the tree declares. */
const RECALL_ACTIONS: DomainActionGroup = {
  domain: "recall",
  actions: [
    { action: "status", kind: "read", path: RECALL_COMMAND_PATHS.status },
    { action: "on", kind: "write", path: RECALL_COMMAND_PATHS.on },
    { action: "off", kind: "write", path: RECALL_COMMAND_PATHS.off },
    { action: "build", kind: "write", path: RECALL_COMMAND_PATHS.build },
    { action: "config", kind: "write", path: RECALL_COMMAND_PATHS.config },
    { action: "now", kind: "read", path: RECALL_COMMAND_PATHS.now },
  ],
};

/**
 * The same words under the memory hub.
 *
 * The tree declares them as one family under two spellings, so the section
 * advertises both rather than leaving a reader's `/memory recall` refused by a
 * transport that only knows the shorter name.
 */
const MEMORY_RECALL_ACTIONS: DomainActionGroup = {
  domain: "memory-recall",
  actions: [
    { action: "status", kind: "read", path: RECALL_COMMAND_PATHS.memoryStatus },
    { action: "on", kind: "write", path: RECALL_COMMAND_PATHS.memoryOn },
    { action: "off", kind: "write", path: RECALL_COMMAND_PATHS.memoryOff },
    { action: "build", kind: "write", path: RECALL_COMMAND_PATHS.memoryBuild },
    { action: "config", kind: "write", path: RECALL_COMMAND_PATHS.memoryConfig },
    { action: "now", kind: "read", path: RECALL_COMMAND_PATHS.memoryNow },
  ],
};

/** The typed table this section advertises. */
export const RECALL_COMMAND_CATALOG: DomainActionCatalog = createDomainActionCatalog(
  RECALL_ACTIONS,
  MEMORY_RECALL_ACTIONS,
);

/** The one member of the preload bridge this section uses. */
export interface RecallCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The confirmed binding a request is filed under. */
export interface RecallCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
  /** The activation of the home the pane is serving. */
  readonly generation: number;
}

/** What the window supplies to build one pane's section. */
export interface RecallCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: RecallCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: RecallCommandBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
}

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

/** Whether a typed word names a tuning key. */
export function isRecallConfigKey(value: string | undefined): value is RecallConfigKey {
  return value !== undefined && (RECALL_CONFIG_KEYS as readonly string[]).includes(value);
}

/** The vector index's two knobs, as this section reports them. */
interface Reading {
  readonly snapshot: PassiveRecallSnapshot;
  readonly vector: PassiveRecallVectorReading | null;
  readonly vectorUnavailable: string | null;
}

/** One printable value per tuning key. */
export function configRows(reading: Reading): Record<RecallConfigKey, string> {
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

/** One line naming every lexical value. */
export function recallSettingsLine(snapshot: PassiveRecallSnapshot): string {
  return `limit ${snapshot.limit} · excerpt ${snapshot.excerptCharacters}/${snapshot.totalCharacters} chars · ratio ${snapshot.minScoreRatio} · diversity ${snapshot.diversity} · dedup ${snapshot.dedupTurns} turns · timeout ${
    snapshot.timeoutMs === 0 ? "none" : `${snapshot.timeoutMs}ms`
  } · display ${snapshot.display}`;
}

/**
 * The receipt for `/recall status`.
 *
 * The terminal's status word also reports the trip breaker, the failure count,
 * the last decision and the transcript-index coverage. The lexical settings read
 * carries none of them, and the receipt says so instead of inventing them.
 *
 * @param reading the lexical values and the index's two knobs
 * @param scope the pair the read was filed under
 * @returns the receipt the input area draws
 */
export function recallStatusReceipt(reading: Reading, scope: string): string {
  return [
    `recall status for ${scope}: passive recall is ${reading.snapshot.enabled ? "on" : "off"}`,
    `  ${recallSettingsLine(reading.snapshot)}`,
    ...(reading.vector === null
      ? []
      : [
          `  vector index: ${reading.vector.enabled ? "on" : "off"}, weight ${reading.vector.weight}, depth ${reading.vector.candidateDepth} (owned by the vector index)`,
        ]),
    "  the terminal's status word also reports the breaker and the transcript-index coverage; the lexical settings read does not carry them",
  ].join("\n");
}

/** The receipt for an accepted lexical write. */
export function recallSwitchReceipt(path: string, reading: Reading, scope: string): string {
  return [
    `${path} for ${scope}: the engine accepted the write; the readback is passive recall ${
      reading.snapshot.enabled ? "on" : "off"
    }`,
    `  ${recallSettingsLine(reading.snapshot)}`,
  ].join("\n");
}

/** The receipt for `/recall config`, as a table or as one key. */
export function recallConfigReceipt(
  reading: Reading,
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

/**
 * The receipt for one vector-owned tuning write (`/recall config weight|depth`).
 *
 * The value belongs to the index, so the write goes through the connect patch and
 * the index's route reads the config back afterwards. The receipt prints that
 * read-back, names the two knobs beside it, and says which keys stay lexical.
 *
 * @param path the canonical path the reader typed
 * @param key the vector-owned tuning key
 * @param label the knob's name, for the sentence
 * @param request the validated patch the reader asked for
 * @param reading the connect route's read-back
 * @param scope the agent and conversation the write was filed under
 * @returns the run's completed arm
 */
export function vectorKnobReceipt(
  path: string,
  key: "weight" | "depth",
  label: string,
  request: { readonly weight?: number; readonly candidateDepth?: number },
  reading: EmbeddingConnectReadingView,
  scope: string,
): ReloadCommandResult {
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

  return { kind: "completed", output: lines.join("\n") };
}

/** The receipt for one accepted config write. */
export function recallWriteReceipt(
  path: string,
  label: string,
  reading: Reading,
  scope: string,
): string {
  return [
    `${path} ${label} for ${scope}: the engine accepted the write; the readback is`,
    `  ${recallSettingsLine(reading.snapshot)}`,
  ].join("\n");
}

/**
 * The receipt for `/recall now`.
 *
 * The engine's dry run writes neither the dedup window nor a transcript, so the
 * receipt states what would be injected, never what was.
 */
export function recallNowReceipt(reading: PassiveRecallNowReading, scope: string): string {
  const lines = [
    `recall now for ${scope}: dry run: a real turn would inject these passages`,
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
function singleLine(value: string): string {
  const flattened = value.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim();
  return flattened.length <= 160 ? flattened : `${flattened.slice(0, 157)}...`;
}

/**
 * The receipt for `/recall build`.
 *
 * The answer is the engine's own whole-pass summary, so this prints the counts
 * it reported and never a state this side inferred. A partial pass keeps its
 * failure rows beside the counts instead of becoming "failed": the rows name the
 * conversation and the engine's reason, and a timed-out pass says the counters
 * describe only the slice it reached. The last line is the boundary of the
 * claim: the receipt does not assert what is on disk, and it does not claim the
 * pass wrote nothing either.
 *
 * @param summary the engine's pass summary
 * @param scope the pair the pass was filed under
 * @returns the receipt the input area draws
 */
export function recallBuildReceipt(summary: RecallCorpusSummary, scope: string): string {
  const lines = [
    `recall build for ${scope}: the engine reported the transcript index pass`,
    `  conversations ${summary.conversations} · indexed ${summary.indexed} · skipped ${summary.skipped} · records ${summary.records} · failed ${summary.failures.length} · elapsed ${summary.elapsedMs} ms`,
  ];

  if (summary.failures.length > 0) {
    lines.push("  conversations the pass could not index:");
    for (const row of summary.failures) {
      lines.push(`  — ${singleLine(row.conversationKey)}: ${singleLine(row.reason)}`);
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
 * Send one transcript-index build over the settings channel.
 *
 * The verb is the command section's own, so it stamps the pane's claim, the
 * confirmed pair and the generation the main process re-checks just as the
 * page's adapter does for its verbs. A rejection is reported as a transport
 * failure, which the run arm draws as `unknown`: the request may have reached
 * the engine before the answer was lost.
 *
 * @param bridge the pane's preload bridge
 * @param claimToken the verified claim this pane holds
 * @param scope the confirmed pair
 * @param generation the activation the pane is serving
 * @returns the typed answer, or a transport failure
 */
async function sendRecallBuild(
  bridge: RecallCommandBridge,
  claimToken: string,
  scope: { readonly agentId: string; readonly conversationId: string },
  generation: number,
): Promise<RecallCorpusBuildAnswer> {
  const request: RecallCorpusBuildRequest = { scope, generation };

  try {
    return (await bridge.invoke(SETTINGS_CHANNELS.invoke, {
      action: "recallBuildCorpus",
      request,
      claim: claimToken,
    })) as RecallCorpusBuildAnswer;
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "transport",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

/** The sentence a value this family cannot write is refused with. */
const VECTOR_OWNED =
  "weight and depth belong to the vector index: the lexical settings write does not accept them, and the command writes them through the vector connect patch instead. This refusal is only reached when that route was skipped.";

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
  if (key === "weight" || key === "depth") return { ok: false, detail: VECTOR_OWNED };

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
      return value === "none" || value === "file" || value === "split"
        ? { ok: true, patch: { diversity: value }, label: "diversity" }
        : { ok: false, detail: "`/recall config diversity` needs one of: none, file, split" };
    }
    case "display": {
      const value = one();
      return value === "silent" || value === "summary" || value === "full"
        ? { ok: true, patch: { display: value }, label: "display" }
        : { ok: false, detail: "`/recall config display` needs one of: silent, summary, full" };
    }
  }
}

/**
 * Whether one refused answer proves nothing was sent.
 *
 * The route classifies its own failures; the classifications that prove nothing
 * reached the engine are the validation and scope ones. A transport or decode
 * failure may have happened after the write left, so it is not a refusal.
 */
function provenNotSent(code: string): boolean {
  return (
    code === "refused" ||
    code === "invalid-input" ||
    code === "invalid-scope" ||
    code === "scope-mismatch" ||
    code === "runtime-unavailable"
  );
}

/** The usage line one path's argument window is refused with. */
function usageOf(path: string, verb: RecallCommandVerb): string {
  if (verb === "now") return `usage: /${path} <query>`;
  if (verb === "config") return `usage: /${path} [<key> [value]]`;
  return `usage: /${path}`;
}

/**
 * Build the recall section one pane contributes to its command slot.
 *
 * @param input the window's bridge, the pane's binding and its claim
 * @returns the section, or `undefined` when this pane cannot reach the engine
 */
export function buildRecallCommandSection(
  input: RecallCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const scopeText = `${binding.agentId}/${binding.conversationId}`;
  const scope = { agentId: binding.agentId, conversationId: binding.conversationId };

  /**
   * The settings bridge the page's own passive-recall adapter reads.
   *
   * The claim and the scope are getters, so the token presented is the one this
   * pane holds when the press happens rather than the one it held at build time.
   */
  const settingsBridge: SettingsActionsBridge = {
    invoke: (channel, payload) => bridge.invoke(channel, payload),
    on: () => () => undefined,
    get scopeClaim() {
      const token = input.claim();

      return token === null ? undefined : { token, agentId: scope.agentId };
    },
  };
  const passiveRecall = createDesktopSettingsActions(settingsBridge, () => undefined).passiveRecall;
  const embedding = createDesktopSettingsActions(settingsBridge, () => undefined).embedding;

  /** The sentence a pane without a verified claim is refused with. */
  const claimReason = "this pane has no verified claim yet, so the recall request was not sent.";

  /** The one refusal no request may pass: a pane without a verified claim. */
  const claim = (): ReloadCommandResult | null =>
    input.claim() === null ? { kind: "refused", reason: claimReason } : null;

  /** Turn one failed answer into the run's arm. */
  const failure = (answer: {
    readonly error: { readonly code: string; readonly message: string };
  }): ReloadCommandResult =>
    provenNotSent(answer.error.code)
      ? { kind: "refused", reason: answer.error.message }
      : { kind: "unknown" };

  const read = async (): Promise<ReloadCommandResult | Reading> => {
    const answer: PassiveRecallReadAnswer = await passiveRecall.read(scope, binding.generation);

    if (!answer.ok) return failure(answer);

    return {
      snapshot: answer.snapshot,
      vector: answer.vector,
      vectorUnavailable: answer.vectorUnavailable,
    };
  };

  const status = async (args: string, path: string): Promise<ReloadCommandResult> => {
    if (args.trim() !== "") return { kind: "refused", reason: usageOf(path, "status") };

    const blocked = claim();
    if (blocked !== null) return blocked;

    const reading = await read();
    if ("kind" in reading) return reading;

    return { kind: "completed", output: recallStatusReceipt(reading, scopeText) };
  };

  const switchTo = async (
    enabled: boolean,
    verb: RecallCommandVerb,
    args: string,
    path: string,
  ): Promise<ReloadCommandResult> => {
    if (args.trim() !== "") return { kind: "refused", reason: usageOf(path, verb) };

    const blocked = claim();
    if (blocked !== null) return blocked;

    const answer: PassiveRecallWriteAnswer = await passiveRecall.write(
      scope,
      { enabled },
      binding.generation,
    );

    if (!answer.ok) return failure(answer);

    return {
      kind: "completed",
      output: recallSwitchReceipt(path, answer, scopeText),
    };
  };

  const now = async (args: string, path: string): Promise<ReloadCommandResult> => {
    const query = args.trim();
    if (query === "") return { kind: "refused", reason: usageOf(path, "now") };

    const blocked = claim();
    if (blocked !== null) return blocked;

    const answer: PassiveRecallNowAnswer = await passiveRecall.now(
      scope,
      query,
      binding.generation,
    );

    return answer.ok
      ? { kind: "completed", output: recallNowReceipt(answer.reading, scopeText) }
      : failure(answer);
  };

  /**
   * Run the transcript-index build.
   *
   * The word takes no argument: the engine's pass is whole-store by design, and
   * a typed flag here would invent a selector the capability does not have. A
   * refusal keeps the reader's line, because the run arm is `refused`; an answer
   * that may have been lost is `unknown`, because the pass may have run.
   */
  const corpus = async (args: string, path: string): Promise<ReloadCommandResult> => {
    if (args.trim() !== "") return { kind: "refused", reason: usageOf(path, "build") };

    const token = input.claim();
    if (token === null) return { kind: "refused", reason: claimReason };

    const answer = await sendRecallBuild(settingsBridge, token, scope, binding.generation);

    return answer.ok
      ? { kind: "completed", output: recallBuildReceipt(answer.summary, scopeText) }
      : failure(answer);
  };

  const config = async (args: string, path: string): Promise<ReloadCommandResult> => {
    const words = args.trim() === "" ? [] : args.trim().split(/\s+/);
    const key = words[0];

    if (key !== undefined && !isRecallConfigKey(key)) {
      return {
        kind: "refused",
        reason: `unknown recall config key: ${key}. Keys: ${RECALL_CONFIG_KEYS.join(", ")}.`,
      };
    }

    const blocked = claim();
    if (blocked !== null) return blocked;

    if (key === undefined || words.length === 1) {
      const reading = await read();
      if ("kind" in reading) return reading;
      return {
        kind: "completed",
        output: recallConfigReceipt(reading, scopeText, key),
      };
    }

    // `weight` and `depth` belong to the vector index: the lexical settings
    // verb does not accept them and the index's config verb does not carry
    // them, so they are written through the index's connect patch and the
    // receipt prints the config that patch read back.
    if (isVectorOwnedKey(key)) {
      const knob = parseVectorKnob(key, words.slice(1));
      if (!knob.ok) return { kind: "refused", reason: knob.detail };

      const answer = await embedding.connect(scope, knob.patch, binding.generation);

      if (!answer.ok) return failure(answer);

      return vectorKnobReceipt(path, key, knob.label, knob.patch, answer.value, scopeText);
    }

    const patch = configPatchOf(key, words.slice(1));
    if (!patch.ok) return { kind: "refused", reason: patch.detail };

    const answer: PassiveRecallWriteAnswer = await passiveRecall.write(
      scope,
      patch.patch,
      binding.generation,
    );

    if (!answer.ok) return failure(answer);

    // The write's answer already carries the readback, so this is the value the
    // engine read after the write -- never the patch the reader typed.
    const reading: Reading = {
      snapshot: answer.snapshot,
      vector: answer.vector,
      vectorUnavailable: answer.vectorUnavailable,
    };

    return {
      kind: "completed",
      output:
        recallWriteReceipt(path, `<${key}>`, reading, scopeText) +
        `\n  ${key} is now ${configRows(reading)[key]}`,
    };
  };

  /**
   * Run one declared action for this pane.
   *
   * The verb is read off the typed action rather than the raw path, so a
   * declaration and its handler cannot disagree about which word was declared.
   */
  const run = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    const verb = action.action as RecallCommandVerb;

    if (verb === "status") return status(args, action.path);
    if (verb === "on") return switchTo(true, verb, args, action.path);
    if (verb === "off") return switchTo(false, verb, args, action.path);
    if (verb === "build") return corpus(args, action.path);
    if (verb === "now") return now(args, action.path);

    return config(args, action.path);
  };

  return domainActionSection({ catalog: RECALL_COMMAND_CATALOG, run });
}
