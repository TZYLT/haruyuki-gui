/**
 * The vector-index family's command section for a desktop pane.
 *
 * Why this is a section beside `recall-commands.ts` and not part of it
 *   The terminal splits the same way: `/recall …` is the *passive* recall switch
 *   and its lexical knobs, `/recall embedding …` is the vector index's own
 *   status, lifecycle, config, device and stored spaces. The two families answer
 *   different questions from different capabilities, so one module each keeps a
 *   receipt from describing the wrong store.
 *
 * Why the routes are the settings page's own
 *   The settings page already mounts the vector index's settings verbs and the
 *   four lifecycle verbs over the settings channel, behind the claim, the pair
 *   and the generation the main process re-checks. This section composes that
 *   same adapter over the pane's bridge; it adds no main-process verb and no
 *   second projection.
 *
 * Why the words live in two files
 *   The printable text, the six-key table and the parsers are in
 *   `recall-command-embedding-receipts.ts`, so a receipt can be tested against a
 *   decoded answer and both files stay under the size ceiling. This module
 *   exports the whole surface, so a caller imports one path.
 *
 * Why `--json` prints the route's answer and not a new document
 *   It prints `JSON.stringify` of exactly the value the route answered for that
 *   word, minus the route's own `ok` envelope and any constant this shell adds:
 *   what remains is the engine's. The two switch words print the status read the
 *   route performs after the write, because their own answer is an
 *   acknowledgement with no machine fields in this shell; the cancel word refuses
 *   the flag, because its route carries no machine answer at all.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
} from "@haruyuki/ui";
import type { RecallAck, RecallReadResult, RecallStatusView } from "@haruyuki/ui";

import { createDesktopSettingsActions } from "./settings-actions.js";
import type { SettingsActionsBridge } from "./settings-actions.js";
import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import type { RecallCommandSectionInput } from "./recall-commands.js";

export * from "./recall-command-embedding-receipts.js";

import {
  EMBEDDING_CONFIG_KEY_LIST,
  embeddingBuildReceipt,
  embeddingCancelReceipt,
  embeddingConfigKeyReceipt,
  embeddingConfigTableReceipt,
  embeddingConfigWriteReceipt,
  embeddingConnectReceipt,
  embeddingDeviceReceipt,
  embeddingDeviceTestReceipt,
  embeddingPinReceipt,
  embeddingProfilesReceipt,
  embeddingResetChangedReceipt,
  embeddingResetConfirmedReceipt,
  embeddingResetNothingReceipt,
  embeddingResetPreviewReceipt,
  embeddingSelectReceipt,
  embeddingStatusReceipt,
  embeddingSwitchReceipt,
  isEmbeddingConfigWord,
  jsonAnswer,
  parseBuildWords,
  parseConfigWrite,
  parseEmbeddingArgs,
  parseModelWords,
  parseResetWords,
  parseVectorKnob,
  RESET_DECLINED,
  wholeNumber,
} from "./recall-command-embedding-receipts.js";

export const EMBEDDING_COMMAND_PATHS = Object.freeze({
  status: "recall embedding status",
  on: "recall embedding on",
  off: "recall embedding off",
  build: "recall embedding build",
  connect: "recall embedding connect",
  model: "recall embedding model",
  reset: "recall embedding reset",
  config: "recall embedding config",
  device: "recall embedding device",
  memoryStatus: "memory recall embedding status",
  memoryOn: "memory recall embedding on",
  memoryOff: "memory recall embedding off",
  memoryBuild: "memory recall embedding build",
  memoryConnect: "memory recall embedding connect",
  memoryModel: "memory recall embedding model",
  memoryReset: "memory recall embedding reset",
  memoryConfig: "memory recall embedding config",
  memoryDevice: "memory recall embedding device",
} as const);

/** The one action id each path carries. */
export type EmbeddingCommandVerb =
  "status" | "on" | "off" | "build" | "connect" | "model" | "reset" | "config" | "device";

const RECALL_EMBEDDING_ACTIONS: DomainActionGroup = {
  domain: "recall-embedding",
  actions: [
    { action: "status", kind: "read", path: EMBEDDING_COMMAND_PATHS.status },
    { action: "on", kind: "write", path: EMBEDDING_COMMAND_PATHS.on },
    { action: "off", kind: "write", path: EMBEDDING_COMMAND_PATHS.off },
    { action: "build", kind: "write", path: EMBEDDING_COMMAND_PATHS.build },
    { action: "connect", kind: "write", path: EMBEDDING_COMMAND_PATHS.connect },
    { action: "model", kind: "write", path: EMBEDDING_COMMAND_PATHS.model },
    { action: "reset", kind: "write", path: EMBEDDING_COMMAND_PATHS.reset },
    { action: "config", kind: "write", path: EMBEDDING_COMMAND_PATHS.config },
    { action: "device", kind: "write", path: EMBEDDING_COMMAND_PATHS.device },
  ],
};

/**
 * The same words under the memory hub.
 *
 * The tree mirrors the whole recall family there, so the section advertises both
 * spellings rather than leaving a reader's `/memory recall embedding …` refused by
 * a transport that only knows the shorter name.
 */
const MEMORY_RECALL_EMBEDDING_ACTIONS: DomainActionGroup = {
  domain: "memory-recall-embedding",
  actions: [
    { action: "status", kind: "read", path: EMBEDDING_COMMAND_PATHS.memoryStatus },
    { action: "on", kind: "write", path: EMBEDDING_COMMAND_PATHS.memoryOn },
    { action: "off", kind: "write", path: EMBEDDING_COMMAND_PATHS.memoryOff },
    { action: "build", kind: "write", path: EMBEDDING_COMMAND_PATHS.memoryBuild },
    { action: "connect", kind: "write", path: EMBEDDING_COMMAND_PATHS.memoryConnect },
    { action: "model", kind: "write", path: EMBEDDING_COMMAND_PATHS.memoryModel },
    { action: "reset", kind: "write", path: EMBEDDING_COMMAND_PATHS.memoryReset },
    { action: "config", kind: "write", path: EMBEDDING_COMMAND_PATHS.memoryConfig },
    { action: "device", kind: "write", path: EMBEDDING_COMMAND_PATHS.memoryDevice },
  ],
};

/** The typed table this section advertises. */
export const EMBEDDING_COMMAND_CATALOG: DomainActionCatalog = createDomainActionCatalog(
  RECALL_EMBEDDING_ACTIONS,
  MEMORY_RECALL_EMBEDDING_ACTIONS,
);

/* Copy ---------------------------------------------------------------------- */

/** The sentence a destructive model operation is refused with. */
const DELETE_REFUSED =
  "deleting a stored vector space by row is destructive and is not wired here: /recall embedding model lists the spaces, and /recall embedding reset deletes them by target after the preview and the shell's own confirmation.";

/** The sentence a bare `connect` is answered with. */
const CONNECT_USAGE =
  "this shell has no connect wizard: the settings page's vector-index section chooses a backend, a model or an endpoint. The index's own knobs are writable here: /recall embedding connect --weight <0..1> --depth <n>.";

/** The sentence the desktop cancel route's `--json` is refused with. */
const CANCEL_JSON_REFUSED =
  "the cancel route in this shell answers only that the request was accepted, so it has no machine answer to print; /recall embedding status --json prints the engine's state after the cancel.";

/** The weight the connect patch accepts. */
const WEIGHT_RANGE = "weight must be a number from 0 to 1, e.g. --weight 0.5.";

/** The candidate depth the connect patch accepts. */
const DEPTH_RANGE = "depth must be a whole number greater than zero, e.g. --depth 50.";

/* The section --------------------------------------------------------------- */

/** Whether a failure proves nothing was sent. */
function provenNotSent(code: string): boolean {
  return (
    code === "refused" ||
    code === "invalid-input" ||
    code === "invalid-scope" ||
    code === "scope-mismatch" ||
    code === "runtime-unavailable"
  );
}

/** The run arm one failed answer becomes. */
function failureOf(error: {
  readonly code: string;
  readonly message: string;
}): ReloadCommandResult {
  return provenNotSent(error.code)
    ? { kind: "refused", reason: error.message }
    : { kind: "unknown" };
}

/** One failed switch or build acknowledgement, whose error arm is optional. */
function ackFailure(ack: RecallAck): ReloadCommandResult {
  return ack.error === undefined ? { kind: "unknown" } : failureOf(ack.error);
}

/**
 * The route's engine fields, without the route's own envelope.
 *
 * The desktop route answers `{ ok, …engine fields }`; `ok` is the transport's
 * success flag, not an engine value, so a `--json` document must not present it
 * as one. What remains is exactly what the engine answered.
 */
function withoutEnvelope(answer: RecallAck): Record<string, unknown> {
  return Object.fromEntries(Object.entries(answer).filter(([key]) => key !== "ok"));
}

/** The usage line one word's argument window is refused with. */ function usageOf(
  path: string,
  verb: EmbeddingCommandVerb,
): string {
  switch (verb) {
    case "build":
      return `usage: /${path} [--full] [--cancel] [--keep-after-exit] [--json]`;
    case "connect":
      return `usage: /${path} [--weight <0..1>] [--depth <n>] [--json]`;
    case "model":
      return `usage: /${path} [--select|--pin|--unpin <n>] [--json]`;
    case "reset":
      return `usage: /${path} [current|model|all] [--model <id>] [--confirm] [--json]`;
    case "config":
      return `usage: /${path} [<key> [<value>]] [--json]`;
    case "device":
      return `usage: /${path} [--test] [--json]`;
    default:
      return `usage: /${path} [--json]`;
  }
}

function claimOf(
  input: RecallCommandSectionInput,
  agentId: string,
): { readonly token: string; readonly agentId: string } | undefined {
  const token = input.claim();

  return token === null ? undefined : { token, agentId };
}

/**
 * Build the section one pane contributes for the vector-index words.
 *
 * @param input the window's bridge, the pane's binding and its claim
 * @returns the section, or `undefined` when this pane cannot reach the engine
 */
export function buildRecallEmbeddingCommandSection(
  input: RecallCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const scopeText = `${binding.agentId}/${binding.conversationId}`;
  const scope = { agentId: binding.agentId, conversationId: binding.conversationId };

  /**
   * The settings bridge the page's own vector-index adapter reads.
   *
   * The claim and the pair are getters, so the token presented is the one this
   * pane holds when the press happens rather than the one it held when the
   * section was built.
   */
  const settingsBridge: SettingsActionsBridge = {
    invoke: (channel, payload) => bridge.invoke(channel, payload),
    on: () => () => undefined,
    get scopeClaim() {
      return claimOf(input, scope.agentId);
    },
  };

  const actions = createDesktopSettingsActions(settingsBridge, () => undefined);
  const { recall, embedding } = actions;

  /** The sentence a pane without a verified claim is refused with. */
  const claimReason =
    "this pane has no verified claim yet, so the vector-index request was not sent.";

  /** The one refusal no request may pass: a pane without a verified claim. */
  const claim = (): ReloadCommandResult | null =>
    input.claim() === null ? { kind: "refused", reason: claimReason } : null;

  /** One completed receipt. */
  const completed = (output: string): ReloadCommandResult => ({ kind: "completed", output });

  /** One status read, as the receipt and the `--json` form both need it. */
  const readStatus = async (): Promise<ReloadCommandResult | RecallStatusView> => {
    const answer: RecallReadResult = await recall.read(scope, binding.generation);

    return answer.ok ? answer.status : failureOf(answer.error);
  };

  const status = async (json: boolean): Promise<ReloadCommandResult> => {
    const reading = await readStatus();

    if ("kind" in reading) return reading;

    return completed(json ? jsonAnswer(reading) : embeddingStatusReceipt(reading, scopeText));
  };

  /** The switch words: write, then print the read-back. */
  const switchTo = async (
    path: string,
    verb: EmbeddingCommandVerb,
    enabled: boolean,
    words: readonly string[],
    json: boolean,
  ): Promise<ReloadCommandResult> => {
    if (words.length > 0) return { kind: "refused", reason: usageOf(path, verb) };

    const ack: RecallAck = await recall.setEnabled(scope, enabled, binding.generation);

    if (!ack.ok) return ackFailure(ack);

    const reading = await readStatus();
    if ("kind" in reading) return reading;

    return completed(
      json ? jsonAnswer(reading) : embeddingSwitchReceipt(path, ack, reading, scopeText),
    );
  };

  const build = async (
    path: string,
    words: readonly string[],
    json: boolean,
  ): Promise<ReloadCommandResult> => {
    const parsed = parseBuildWords(words);

    if (!parsed.ok) return { kind: "refused", reason: parsed.detail };

    if (json && parsed.build.cancel) return { kind: "refused", reason: CANCEL_JSON_REFUSED };

    if (parsed.build.cancel) {
      const ack = await recall.cancel(scope, binding.generation);

      return ack.ok ? completed(embeddingCancelReceipt(path, scopeText)) : ackFailure(ack);
    }

    const ack = await recall.build(
      scope,
      { full: parsed.build.full, ...(parsed.build.keepAfterExit ? { keepAfterExit: true } : {}) },
      binding.generation,
    );

    if (!ack.ok) return ackFailure(ack);

    // The acknowledgement says whether a build started; the status read states
    // what the engine records. Both are printed, and neither is called a result.
    const statusNow = await readStatus();
    if ("kind" in statusNow) return statusNow;

    return completed(
      json
        ? jsonAnswer(withoutEnvelope(ack))
        : embeddingBuildReceipt(ack, statusNow, scopeText, parsed.build.keepAfterExit),
    );
  };

  /** The index's own knobs, written through the connect patch. */
  const connect = async (
    path: string,
    words: readonly string[],
    json: boolean,
  ): Promise<ReloadCommandResult> => {
    let weight: number | undefined;
    let depth: number | undefined;

    for (let cursor = 0; cursor < words.length; cursor += 1) {
      const flag = words[cursor];

      if (flag !== "--weight" && flag !== "--depth") {
        return { kind: "refused", reason: usageOf(path, "connect") };
      }

      const raw = words[cursor + 1];

      if (flag === "--weight") {
        const value = raw === undefined ? Number.NaN : Number(raw);

        if (!Number.isFinite(value) || value < 0 || value > 1) {
          return { kind: "refused", reason: WEIGHT_RANGE };
        }

        weight = value;
      } else {
        const value = wholeNumber(raw);

        if (value === null || value < 1) return { kind: "refused", reason: DEPTH_RANGE };

        depth = value;
      }

      cursor += 1;
    }

    if (weight === undefined && depth === undefined) {
      return { kind: "refused", reason: CONNECT_USAGE };
    }

    const answer = await embedding.connect(
      scope,
      {
        ...(weight === undefined ? {} : { weight }),
        ...(depth === undefined ? {} : { candidateDepth: depth }),
      },
      binding.generation,
    );

    if (!answer.ok) return failureOf(answer.error);

    return completed(
      json
        ? jsonAnswer(answer.value)
        : embeddingConnectReceipt(
            answer.value,
            {
              ...(weight === undefined ? {} : { weight }),
              ...(depth === undefined ? {} : { depth }),
            },
            scopeText,
          ),
    );
  };

  const model = async (words: readonly string[], json: boolean): Promise<ReloadCommandResult> => {
    // Destructive rows are named and refused before anything is sent, so the
    // terminal's spelling is answered rather than silently treated as a typo.
    if (words[0] === "--delete" || words.includes("--confirm")) {
      return { kind: "refused", reason: DELETE_REFUSED };
    }

    const parsed = parseModelWords(words);

    if (!parsed.ok) return { kind: "refused", reason: parsed.detail };

    if (parsed.model.action === "list") {
      const answer = await embedding.listProfiles(scope, binding.generation);

      return answer.ok
        ? completed(
            json ? jsonAnswer(answer.value) : embeddingProfilesReceipt(answer.value, scopeText),
          )
        : failureOf(answer.error);
    }

    if (parsed.model.action === "select") {
      const index = parsed.model.index;
      const answer = await embedding.selectProfile(scope, { index }, binding.generation);

      return answer.ok
        ? completed(
            json
              ? jsonAnswer(answer.value)
              : embeddingSelectReceipt(answer.value, index, scopeText),
          )
        : failureOf(answer.error);
    }

    const pinned = parsed.model.action === "pin";
    const index = parsed.model.index;
    const answer = await embedding.pinProfile(scope, { index, pinned }, binding.generation);

    return answer.ok
      ? completed(
          json
            ? jsonAnswer(answer.value)
            : embeddingPinReceipt(answer.value, index, pinned, scopeText),
        )
      : failureOf(answer.error);
  };

  /**
   * The reset word: a preview by default, and a confirmed call only after the
   * window's own confirmation names the same spaces the preview matched.
   */
  const reset = async (
    path: string,
    words: readonly string[],
    json: boolean,
  ): Promise<ReloadCommandResult> => {
    const parsed = parseResetWords(words);

    if (!parsed.ok) return { kind: "refused", reason: parsed.detail };

    const request =
      parsed.reset.model === null
        ? { target: parsed.reset.target }
        : { target: parsed.reset.target, model: parsed.reset.model };

    const preview = await embedding.resetSpace(scope, request, binding.generation);

    if (!preview.ok) {
      return preview.kind === "target-changed"
        ? { kind: "refused", reason: embeddingResetChangedReceipt(path, preview, scopeText) }
        : failureOf(preview.error);
    }

    const reading = preview.value;

    if (!parsed.reset.confirm) {
      return completed(
        json ? jsonAnswer(reading) : embeddingResetPreviewReceipt(path, reading, scopeText),
      );
    }

    // A confirmed call has to name the ids the preview returned. With none
    // matched there is nothing to confirm, so no destructive call is sent.
    if (reading.matched.length === 0) {
      return completed(embeddingResetNothingReceipt(path, reading, scopeText));
    }

    const expectedSpaces = reading.matched.map((fact) => fact.spaceId);

    const approved = await embedding.confirmResetSpace(
      scope,
      { target: parsed.reset.target, model: parsed.reset.model, matched: reading.matched },
      binding.generation,
    );

    if (!approved) return { kind: "refused", reason: RESET_DECLINED };

    const confirmed = await embedding.resetSpace(
      scope,
      { ...request, confirm: true, expectedSpaces },
      binding.generation,
    );

    if (!confirmed.ok) {
      return confirmed.kind === "target-changed"
        ? { kind: "refused", reason: embeddingResetChangedReceipt(path, confirmed, scopeText) }
        : failureOf(confirmed.error);
    }

    return completed(
      json
        ? jsonAnswer(confirmed.value)
        : embeddingResetConfirmedReceipt(path, confirmed.value, scopeText),
    );
  };

  const config = async (
    path: string,
    words: readonly string[],
    json: boolean,
  ): Promise<ReloadCommandResult> => {
    const [word] = words;

    if (word === undefined) {
      const answer = await embedding.readConfig(scope, binding.generation);

      return answer.ok
        ? completed(
            json ? jsonAnswer(answer.value) : embeddingConfigTableReceipt(answer.value, scopeText),
          )
        : failureOf(answer.error);
    }

    if (!isEmbeddingConfigWord(word)) {
      return {
        kind: "refused",
        reason: `unknown index config key: ${word}. Keys: ${EMBEDDING_CONFIG_KEY_LIST}.`,
      };
    }

    if (words.length === 1) {
      const answer = await embedding.readConfig(scope, binding.generation);

      return answer.ok
        ? completed(
            json
              ? jsonAnswer(answer.value)
              : embeddingConfigKeyReceipt(answer.value, word, scopeText),
          )
        : failureOf(answer.error);
    }

    const write = parseConfigWrite(words);

    if (!write.ok) return { kind: "refused", reason: write.detail };

    const answer = await embedding.writeConfig(
      scope,
      { key: write.write.key, value: write.write.value },
      binding.generation,
    );

    return answer.ok
      ? completed(
          json
            ? jsonAnswer(answer.value)
            : embeddingConfigWriteReceipt(answer.value, write.write, scopeText),
        )
      : failureOf(answer.error);
  };

  const device = async (
    path: string,
    words: readonly string[],
    json: boolean,
  ): Promise<ReloadCommandResult> => {
    const test = words[0] === "--test";

    if (words.length > (test ? 1 : 0)) return { kind: "refused", reason: usageOf(path, "device") };

    if (test) {
      const answer = await embedding.testDevice(scope, binding.generation);

      return answer.ok
        ? completed(
            json ? jsonAnswer(answer.value) : embeddingDeviceTestReceipt(answer.value, scopeText),
          )
        : failureOf(answer.error);
    }

    const answer = await embedding.readDevice(scope, binding.generation);

    return answer.ok
      ? completed(json ? jsonAnswer(answer.value) : embeddingDeviceReceipt(answer.value, scopeText))
      : failureOf(answer.error);
  };

  const runWord = (
    verb: EmbeddingCommandVerb,
    path: string,
    args: string,
  ): Promise<ReloadCommandResult> => {
    const parsed = parseEmbeddingArgs(args);

    const blocked = claim();
    if (blocked !== null) return Promise.resolve(blocked);

    switch (verb) {
      case "status":
        return parsed.words.length === 0
          ? status(parsed.json)
          : Promise.resolve({ kind: "refused", reason: usageOf(path, verb) });
      case "on":
        return switchTo(path, verb, true, parsed.words, parsed.json);
      case "off":
        return switchTo(path, verb, false, parsed.words, parsed.json);
      case "build":
        return build(path, parsed.words, parsed.json);
      case "connect":
        return connect(path, parsed.words, parsed.json);
      case "model":
        return model(parsed.words, parsed.json);
      case "reset":
        return reset(path, parsed.words, parsed.json);
      case "config":
        return config(path, parsed.words, parsed.json);
      case "device":
        return device(path, parsed.words, parsed.json);
    }
  };

  const run = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    const verb = action.action as EmbeddingCommandVerb;

    return runWord(verb, action.path, args);
  };

  return domainActionSection({ catalog: EMBEDDING_COMMAND_CATALOG, run });
}
