/**
 * The panel's vector-index commands: the words the engine's `/recall embedding`
 * family backs, bound to the extension host's live connection.
 *
 * Why a module of its own beside the lexical dispatcher
 *   The two halves reach different capabilities and answer different questions.
 *   Keeping them apart means a receipt cannot describe the wrong store, and the
 *   panel's recall owner can carry both without either half's vocabulary leaking
 *   into the other's table.
 *
 * Why the actions are the shared core factories
 *   `createRecallSettingsActions` and `createEmbeddingSettingsActions` already
 *   own the request bodies, the decoders, the scope binding and the read-back
 *   after every write. This module chooses a word, stamps the live scope and
 *   turns one answer into the panel's reply vocabulary. It implements no request
 *   and no decode of its own.
 *
 * Why the words live in two files
 *   The printable text, the six-key table and the parsers are in
 *   `recall-command-embedding-receipts.ts`; this module exports the whole
 *   surface so a caller imports one path.
 *
 * Why `--json` prints the action's value
 *   The flag exists so a script reads what the shell read. It serialises the
 *   value the core action answered for that word, with nothing added here. A write
 *   acknowledgement loses this client's own `rereadRequired` constant, because
 *   that is a rule of this side rather than an engine field. Every word below has
 *   a structured answer.
 */

import {
  createEmbeddingSettingsActions,
  createEmbeddingSpaceResetActions,
  createRecallSettingsActions,
} from "@haruyuki/core";
import type {
  CommandCall,
  CommandReply,
  RecallCommandPort,
  RecallIndexStatus,
  RecallScope,
} from "@haruyuki/core";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import {
  nativeSpaceResetConfirmation,
  type SpaceResetConfirmer,
} from "./settings-space-reset-confirm.js";

export * from "./recall-command-embedding-receipts.js";

import {
  CONNECT_USAGE,
  DELETE_REFUSED,
  DEPTH_RANGE,
  EMBEDDING_CONFIG_KEY_LIST,
  WEIGHT_RANGE,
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
  engineAckDocument,
  isEmbeddingConfigWord,
  parseBuildWords,
  parseConfigWrite,
  parseEmbeddingArgs,
  parseModelWords,
  parseResetWords,
  RESET_DECLINED,
  wholeNumber,
} from "./recall-command-embedding-receipts.js";

/** The canonical paths the panel's table carries. */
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

/** The one action each path carries. */
export type EmbeddingCommandVerb =
  "status" | "on" | "off" | "build" | "connect" | "model" | "reset" | "config" | "device";

const VERB_BY_PATH: ReadonlyMap<string, EmbeddingCommandVerb> = new Map([
  [EMBEDDING_COMMAND_PATHS.status, "status"],
  [EMBEDDING_COMMAND_PATHS.on, "on"],
  [EMBEDDING_COMMAND_PATHS.off, "off"],
  [EMBEDDING_COMMAND_PATHS.build, "build"],
  [EMBEDDING_COMMAND_PATHS.connect, "connect"],
  [EMBEDDING_COMMAND_PATHS.model, "model"],
  [EMBEDDING_COMMAND_PATHS.reset, "reset"],
  [EMBEDDING_COMMAND_PATHS.config, "config"],
  [EMBEDDING_COMMAND_PATHS.device, "device"],
  [EMBEDDING_COMMAND_PATHS.memoryStatus, "status"],
  [EMBEDDING_COMMAND_PATHS.memoryOn, "on"],
  [EMBEDDING_COMMAND_PATHS.memoryOff, "off"],
  [EMBEDDING_COMMAND_PATHS.memoryBuild, "build"],
  [EMBEDDING_COMMAND_PATHS.memoryConnect, "connect"],
  [EMBEDDING_COMMAND_PATHS.memoryModel, "model"],
  [EMBEDDING_COMMAND_PATHS.memoryReset, "reset"],
  [EMBEDDING_COMMAND_PATHS.memoryConfig, "config"],
  [EMBEDDING_COMMAND_PATHS.memoryDevice, "device"],
]);

/**
 * The paths the panel's whitelist must carry for these commands to arrive.
 *
 * Both spellings, because the tree mirrors the recall family under the memory
 * hub and a page may type either; a path the table omits is refused before any
 * dispatcher sees it.
 */
export const EMBEDDING_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(EMBEDDING_COMMAND_PATHS),
);

/**
 * @param path a canonical tree path
 * @returns the verb this dispatcher carries for it, or `null` for any other path
 */
export function embeddingCommandVerbOf(path: string): EmbeddingCommandVerb | null {
  return VERB_BY_PATH.get(path) ?? null;
}

/* The dispatcher ------------------------------------------------------------ */

/** What the dispatcher needs from the extension host. */
export interface EmbeddingCommandDispatchDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink; codes only, never the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** The editor's consent question, or `undefined` for the editor's own modal. */
  readonly confirmReset?: SpaceResetConfirmer;
}

/** The panel channel's half of the vector-index commands. */
export interface EmbeddingCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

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
      detail: reply.detail ?? "the command layer refused the vector-index request",
      ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
    },
  };
}

/** One failed action answer as the panel's reply. */
function failureReply(failure: {
  readonly reason: string;
  readonly clientCode?: string | null;
  readonly message: string;
  readonly engineText: string | null;
}): CommandReply {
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
}

/** Build the dispatcher over the workspace runtime. */
export function createEmbeddingCommandDispatch(
  deps: EmbeddingCommandDispatchDeps,
): EmbeddingCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  /** The command port for one agent over the live child. */
  const portFor = (agentId: string): RecallCommandPort => ({
    agentId,
    send: async (request) => {
      const live = deps.source.connection();
      const body = request.body;

      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return {
          ok: false,
          error: { code: "REJECTED", detail: "the vector-index request carried no body" },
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
              error: {
                code: "TIMEOUT",
                detail: "the engine wrote the request but sent no answer",
              },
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
      return "the engine is not connected, so the vector-index request was not sent";
    }

    if (origin.homeId !== live.home || origin.connectionGeneration !== String(live.generation)) {
      return "the connection moved since this page read it, so the vector-index request was not sent. Run the command again once the panel is bound to the live connection.";
    }

    return null;
  };

  const refused = (detail: string): CommandReply => ({ ok: false, code: "REJECTED", detail });

  const completed = (output: string): CommandReply => ({
    ok: true,
    completion: "answered",
    data: { output },
  });

  /** The failure shape both core action groups share, read structurally. */
  type ActionFailure = {
    readonly reason: string;
    readonly clientCode: string | null;
    readonly message: string;
    readonly engineText: string | null;
  };

  /** Unwrap one action answer, or the panel's refusal. */
  function unwrap<T>(
    result:
      | { readonly ok: true; readonly value: T }
      | { readonly ok: false; readonly error: ActionFailure },
  ):
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly reply: CommandReply } {
    return result.ok
      ? { ok: true, value: result.value }
      : { ok: false, reply: failureReply(result.error) };
  }

  /** The usage line one word's argument window is refused with. */
  const usageOf = (path: string, verb: EmbeddingCommandVerb): string => {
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
  };

  return {
    handles(path: string): boolean {
      return embeddingCommandVerbOf(path) !== null;
    },

    async run(scope, path, args): Promise<CommandReply> {
      const verb = embeddingCommandVerbOf(path);

      if (verb === null) {
        return {
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this dispatcher does not carry that path",
        };
      }

      const parsed = parseEmbeddingArgs(args);

      if ((verb === "status" || verb === "on" || verb === "off") && parsed.words.length > 0) {
        return refused(usageOf(path, verb));
      }

      const stale = staleReason(scope);
      if (stale !== null) return refused(stale);

      const target: RecallScope = {
        agentId: scope.agentId,
        conversationId: scope.conversationId,
      };
      const scopeText = `${scope.agentId}/${scope.conversationId}`;
      const port = portFor(target.agentId);
      const lifecycle = createRecallSettingsActions(port);
      const settings = createEmbeddingSettingsActions(port);

      /** One status read, as both the switch and the build words report it. */
      const readStatus = async (): Promise<
        | { readonly ok: true; readonly value: RecallIndexStatus }
        | { readonly ok: false; readonly reply: CommandReply }
      > => unwrap(await lifecycle.readStatus(target));

      log("recall.embedding.command", { verb });

      switch (verb) {
        case "status": {
          const read = await readStatus();
          if (!read.ok) return read.reply;

          return completed(
            parsed.json
              ? JSON.stringify(read.value, null, 2)
              : embeddingStatusReceipt(read.value, scopeText),
          );
        }

        case "on":
        case "off": {
          const ack = unwrap(await lifecycle.setEnabled(target, verb === "on"));
          if (!ack.ok) return ack.reply;

          const read = await readStatus();
          if (!read.ok) return read.reply;

          return completed(
            parsed.json
              ? JSON.stringify(engineAckDocument(ack.value), null, 2)
              : embeddingSwitchReceipt(path, ack.value, read.value, scopeText),
          );
        }

        case "build": {
          const buildWords = parseBuildWords(parsed.words);
          if (!buildWords.ok) return refused(buildWords.detail);

          if (buildWords.build.cancel) {
            const ack = unwrap(await lifecycle.cancel(target));
            if (!ack.ok) return ack.reply;

            const read = await readStatus();
            if (!read.ok) return read.reply;

            return completed(
              parsed.json
                ? JSON.stringify(engineAckDocument(ack.value), null, 2)
                : embeddingCancelReceipt(path, ack.value, read.value, scopeText),
            );
          }

          const ack = unwrap(
            await lifecycle.build(target, {
              full: buildWords.build.full,
              ...(buildWords.build.keepAfterExit ? { keepAfterExit: true } : {}),
            }),
          );
          if (!ack.ok) return ack.reply;

          const read = await readStatus();
          if (!read.ok) return read.reply;

          return completed(
            parsed.json
              ? JSON.stringify(engineAckDocument(ack.value), null, 2)
              : embeddingBuildReceipt(
                  ack.value,
                  read.value,
                  scopeText,
                  buildWords.build.keepAfterExit,
                ),
          );
        }

        case "reset": {
          const resetWords = parseResetWords(parsed.words);
          if (!resetWords.ok) return refused(resetWords.detail);

          const resets = createEmbeddingSpaceResetActions(port);
          const request =
            resetWords.reset.model === null
              ? { target: resetWords.reset.target }
              : { target: resetWords.reset.target, model: resetWords.reset.model };

          const preview = await resets.resetSpace(target, request);

          if (!preview.ok) {
            return preview.kind === "target-changed"
              ? refused(embeddingResetChangedReceipt(path, preview, scopeText))
              : failureReply(preview.error);
          }

          const reading = preview.value;

          if (!resetWords.reset.confirm) {
            return completed(
              parsed.json
                ? JSON.stringify(reading, null, 2)
                : embeddingResetPreviewReceipt(path, reading, scopeText),
            );
          }

          // The destructive call needs the ids the preview returned; with none
          // matched there is nothing to confirm, so nothing destructive is sent.
          if (reading.matched.length === 0) {
            return completed(embeddingResetNothingReceipt(path, reading, scopeText));
          }

          const expectedSpaces = reading.matched.map((fact) => fact.spaceId);
          const ask = deps.confirmReset ?? nativeSpaceResetConfirmation;
          let approved = false;

          try {
            approved = await ask({
              target: resetWords.reset.target,
              model: resetWords.reset.model,
              matched: [...reading.matched],
            });
          } catch {
            approved = false;
          }

          if (!approved) return refused(RESET_DECLINED);

          const confirmed = await resets.resetSpace(target, {
            ...request,
            confirm: true,
            expectedSpaces,
          });

          if (!confirmed.ok) {
            return confirmed.kind === "target-changed"
              ? refused(embeddingResetChangedReceipt(path, confirmed, scopeText))
              : failureReply(confirmed.error);
          }

          return completed(
            parsed.json
              ? JSON.stringify(confirmed.value, null, 2)
              : embeddingResetConfirmedReceipt(path, confirmed.value, scopeText),
          );
        }

        case "connect": {
          let weight: number | undefined;
          let depth: number | undefined;

          for (let cursor = 0; cursor < parsed.words.length; cursor += 1) {
            const flag = parsed.words[cursor];

            if (flag !== "--weight" && flag !== "--depth") {
              return refused(usageOf(path, "connect"));
            }

            const raw = parsed.words[cursor + 1];

            if (flag === "--weight") {
              const value = raw === undefined ? Number.NaN : Number(raw);

              if (!Number.isFinite(value) || value < 0 || value > 1) return refused(WEIGHT_RANGE);

              weight = value;
            } else {
              const value = wholeNumber(raw);

              if (value === null || value < 1) return refused(DEPTH_RANGE);

              depth = value;
            }

            cursor += 1;
          }

          if (weight === undefined && depth === undefined) return refused(CONNECT_USAGE);

          const answer = unwrap(
            await settings.connect(target, {
              ...(weight === undefined ? {} : { weight }),
              ...(depth === undefined ? {} : { candidateDepth: depth }),
            }),
          );
          if (!answer.ok) return answer.reply;

          return completed(
            parsed.json
              ? JSON.stringify(answer.value, null, 2)
              : embeddingConnectReceipt(
                  answer.value,
                  {
                    ...(weight === undefined ? {} : { weight }),
                    ...(depth === undefined ? {} : { depth }),
                  },
                  scopeText,
                ),
          );
        }

        case "model": {
          if (parsed.words[0] === "--delete" || parsed.words.includes("--confirm")) {
            return refused(DELETE_REFUSED);
          }

          const model = parseModelWords(parsed.words);
          if (!model.ok) return refused(model.detail);

          if (model.model.action === "list") {
            const answer = unwrap(await settings.listProfiles(target));
            if (!answer.ok) return answer.reply;

            return completed(
              parsed.json
                ? JSON.stringify(answer.value, null, 2)
                : embeddingProfilesReceipt(answer.value, scopeText),
            );
          }

          if (model.model.action === "select") {
            const index = model.model.index;
            const answer = unwrap(await settings.selectProfile(target, { index }));
            if (!answer.ok) return answer.reply;

            return completed(
              parsed.json
                ? JSON.stringify(answer.value, null, 2)
                : embeddingSelectReceipt(answer.value, index, scopeText),
            );
          }

          const pinned = model.model.action === "pin";
          const index = model.model.index;
          const answer = unwrap(await settings.pinProfile(target, { index, pinned }));
          if (!answer.ok) return answer.reply;

          return completed(
            parsed.json
              ? JSON.stringify(answer.value, null, 2)
              : embeddingPinReceipt(answer.value, index, pinned, scopeText),
          );
        }

        case "config": {
          const [word] = parsed.words;

          if (word === undefined) {
            const answer = unwrap(await settings.readConfig(target));
            if (!answer.ok) return answer.reply;

            return completed(
              parsed.json
                ? JSON.stringify(answer.value, null, 2)
                : embeddingConfigTableReceipt(answer.value, scopeText),
            );
          }

          if (!isEmbeddingConfigWord(word)) {
            return refused(
              `unknown index config key: ${word}. Keys: ${EMBEDDING_CONFIG_KEY_LIST}.`,
            );
          }

          if (parsed.words.length === 1) {
            const answer = unwrap(await settings.readConfig(target));
            if (!answer.ok) return answer.reply;

            return completed(
              parsed.json
                ? JSON.stringify(answer.value, null, 2)
                : embeddingConfigKeyReceipt(answer.value, word, scopeText),
            );
          }

          const write = parseConfigWrite(parsed.words);
          if (!write.ok) return refused(write.detail);

          const answer = unwrap(
            await settings.writeConfig(target, {
              key: write.write.key,
              value: write.write.value,
            }),
          );
          if (!answer.ok) return answer.reply;

          return completed(
            parsed.json
              ? JSON.stringify(answer.value, null, 2)
              : embeddingConfigWriteReceipt(answer.value, write.write, scopeText),
          );
        }

        case "device": {
          const test = parsed.words[0] === "--test";

          if (parsed.words.length > (test ? 1 : 0)) return refused(usageOf(path, "device"));

          if (test) {
            const answer = unwrap(await settings.testDevice(target));
            if (!answer.ok) return answer.reply;

            return completed(
              parsed.json
                ? JSON.stringify(answer.value, null, 2)
                : embeddingDeviceTestReceipt(answer.value.calibration, scopeText),
            );
          }

          const answer = unwrap(await settings.readDevice(target));
          if (!answer.ok) return answer.reply;

          return completed(
            parsed.json
              ? JSON.stringify(answer.value, null, 2)
              : embeddingDeviceReceipt(answer.value, scopeText),
          );
        }
      }
    },
  };
}
