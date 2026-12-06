/**
 * The panel's `/config mcp` and `/config hooks` words, bound to the extension
 * host's live connection and the settings page's own action family.
 *
 * Why the words go through the settings route, not a second implementation
 *
 *   The MCP server list and the hooks layers are the settings page's own two
 *   groups. The page's document sends `settings.action` requests to the child's
 *   settings host, which owns the pair, the generation and the read-back. A
 *   command that reached the engine by another path would be a second answer to
 *   the same question, and the first one to disagree would be the one on screen.
 *   This dispatcher builds the same request the page builds, through the client
 *   beside it, and it adds no engine capability and no file access of its own.
 *
 * Why only these two words, and what the rest of the line means
 *
 *   The terminal's `/config mcp` opens an interactive manager and `/config hooks`
 *   opens an interactive editor; a command line has neither. What the committed
 *   settings verbs can actually honour is the list read and a whole-list replace
 *   for MCP, and a layer read and a whole-layer replace for hooks. The words
 *   below therefore carry argument forms of those two verbs: `list`, `add`,
 *   `remove` for MCP, and `list`, `get`, `save` for hooks. Anything else the
 *   terminal manager offered -- connecting a server, enabling a server's tools,
 *   editing one hook row -- is refused with the reason this host cannot do it,
 *   because a word that silently did nothing would teach the reader it worked.
 *
 * Why the receipt is the engine's read-back
 *
 *   A save answers with the list or layer the store holds afterwards, not with
 *   the request echoed. This dispatcher prints that answer. A save the engine
 *   refused keeps the reader's line and prints the engine's own sentence; a
 *   request whose answer may have been lost is reported as unanswered, because
 *   claiming it did not happen is the one claim a reader would act on.
 *
 * Why the hooks save asks first
 *
 *   A stored hook is an instruction the engine may run later, so the page asks
 *   its host before it stores a layer. This dispatcher reuses that host answer --
 *   the same native modal, the same sentence, the same change summary -- and a
 *   declined answer sends nothing at all.
 */

import type { CommandReply } from "@haruyuki/core";

import { answerHooksConfirmation, type HooksSaveConfirmer } from "./settings-hooks-confirm.js";
import { HOOKS_CONFIRM_SETTINGS_ACTION } from "../shared/settings-panel.js";
import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import {
  liveConnectionOf,
  type AgentCommandConnectionSource,
  type AgentCommandFrame,
  type AgentCommandLog,
  type AgentCommandTimers,
} from "./agent-command-wire.js";
import {
  createSettingsCommandClient,
  type SettingsCommandCaller,
} from "./settings-command-client.js";
import {
  HOOKS_LAYERS,
  SETTINGS_HOOKS_USAGE,
  SETTINGS_MCP_USAGE,
  hooksLayerChanges,
  hooksLayerReceipt,
  hooksLayersReceipt,
  hooksSaveReceipt,
  mcpListReceipt,
  mcpSaveReceipt,
  readMcpAdd,
  type HooksChangeSummary,
  type HooksLayerReading,
} from "./settings-mcp-hooks-words.js";
import type { HooksConfigScope, HooksLayerConfig, McpServerConfig } from "@haruyuki/core";
import type { Settled, SettingsFailurePhase } from "@haruyuki/ui";

/** The canonical paths, in the spellings the command tree declares. */
export const SETTINGS_MCP_HOOKS_COMMAND_PATHS = Object.freeze({
  mcp: "config mcp",
  hooks: "config hooks",
} as const);

/** The panel's owner id for these rows. */
export const SETTINGS_MCP_HOOKS_COMMAND_OWNER = "settings" as const;

/** The paths the panel's whitelist must carry for these words to arrive. */
export const SETTINGS_MCP_HOOKS_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(SETTINGS_MCP_HOOKS_COMMAND_PATHS),
);

/** The sentence a word the settings verbs do not back is refused with. */
const MCP_NOT_WIRED = {
  connect:
    "no committed settings verb connects an MCP server or reports its tools, so /config mcp cannot run that word; it can read the stored list and replace it whole.",
  tools:
    "enabling or disabling one server's tools is not a settings verb this build carries, so /config mcp cannot run that word; the stored list is readable, and the settings page still manages the servers.",
  reveal:
    "the stored values are already read verbatim and this command line never prints a secret, so /config mcp has no reveal word; the settings page reveals one row behind its own control.",
} as const;

/** The sentence a hooks word outside the two verbs is refused with. */
const HOOKS_NOT_WIRED =
  "editing one hook row is the settings page's hooks editor, not a command word; /config hooks reads a layer and replaces one whole layer.";

/** The sentence a host that cannot reach the engine says. */
const NOT_CONNECTED = "the engine is not connected, so the settings request was not sent.";

/** What this dispatcher needs from the extension host. */
export interface SettingsMcpHooksCommandDeps {
  /** The runtime's live connection, read when a word runs. */
  readonly source: AgentCommandConnectionSource;
  /** Carry one session request to the child serving a home. */
  readonly sessionRequest?: (home: string, payload: string) => boolean;
  /** Observe the child's frames, for the client this dispatcher builds. */
  readonly onFrame?: (listener: (frame: AgentCommandFrame) => void) => () => void;
  /** The caller, when the host supplies one; otherwise it is built here. */
  readonly call?: SettingsCommandCaller;
  /** The native confirmation, or `undefined` for the editor's own modal. */
  readonly confirm?: HooksSaveConfirmer;
  /** Diagnostic sink; codes and ids only. */
  readonly log?: AgentCommandLog;
  /** Timer seam; defaults to the environment's own. */
  readonly timers?: AgentCommandTimers;
  /** Budget for one settings action. */
  readonly timeoutMs?: number;
}

/** The dispatcher half of the owner entry. */
export interface SettingsMcpHooksCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** The one owner entry the panel command chain registers. */
export interface SettingsMcpHooksCommandOwner {
  /** The owner id the action table's rows name. */
  readonly owner: typeof SETTINGS_MCP_HOOKS_COMMAND_OWNER;
  /** The dispatcher, read when a path is routed. */
  readonly current: () => SettingsMcpHooksCommandDispatch;
  /** Release the frame subscription and fail any action still in flight. */
  dispose(): void;
}

/** One refusal that proves nothing was sent. */
function refused(sentence: string): CommandReply {
  return { ok: false, code: "REJECTED", engineText: sentence };
}

/** One lost answer: the request may have left, so the page keeps it unknown. */
function unanswered(sentence: string): CommandReply {
  return { ok: false, code: "TIMEOUT", detail: sentence };
}

/** One receipt for the input area. */
function completed(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/**
 * Turn one settled settings answer into the panel's reply.
 *
 * A refusal's sentence is the engine's own, and the reader's line stays where it
 * was. An answer this host could not confirm is `TIMEOUT` rather than a refusal,
 * because the write may have landed and the reader is told to read it back.
 *
 * @param answer the settings answer
 * @param fallback the sentence to use when the engine gave none
 * @returns the panel's reply
 */
function replyOf<T>(answer: Settled<T>, fallback: string): CommandReply {
  if (answer.ok) return unanswered(fallback);

  if (answer.failure.phase === "effect") {
    return unanswered(answer.failure.detail ?? fallback);
  }

  return refused(answer.failure.detail ?? fallback);
}

/**
 * Split a line into words, keeping quoted values whole.
 *
 * @param line the raw argument text
 * @returns the words, or `null` when a quote never closes
 */
function wordsOf(line: string): readonly string[] | null {
  const words: string[] = [];
  let current = "";
  let quoted: '"' | "'" | null = null;
  let started = false;

  for (const character of line) {
    if (quoted !== null) {
      if (character === quoted) quoted = null;
      else current += character;
      continue;
    }

    if (character === '"' || character === "'") {
      quoted = character;
      started = true;
      continue;
    }

    if (/\s/u.test(character)) {
      if (started) {
        words.push(current);
        current = "";
        started = false;
      }
      continue;
    }

    current += character;
    started = true;
  }

  if (quoted !== null) return null;

  if (started) words.push(current);

  return words;
}

/** @param value a caught value @returns whether it is a plain object */
function plainObjectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** What one word run may read from the live connection. */
type LiveStamp =
  | { readonly ok: true; readonly generation: number; readonly home: string }
  | { readonly ok: false; readonly reply: CommandReply };

/**
 * Build the owner the panel command chain registers.
 *
 * @param deps the live connection, the child wire and the host's confirmation
 * @returns the owner entry and its teardown
 */
export function createSettingsMcpHooksCommandOwner(
  deps: SettingsMcpHooksCommandDeps,
): SettingsMcpHooksCommandOwner {
  const log = deps.log ?? ((): void => undefined);

  /**
   * The settings caller.
   *
   * A host that passes one (a test, or a build with its own wire) keeps it; the
   * production path builds the same client over the child's `session.action`
   * family the settings page uses.
   */
  const client =
    deps.call === undefined && deps.sessionRequest !== undefined
      ? createSettingsCommandClient({
          source: deps.source,
          sessionRequest: deps.sessionRequest,
          ...(deps.log === undefined ? {} : { log: deps.log }),
          ...(deps.timers === undefined ? {} : { timers: deps.timers }),
          ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
        })
      : undefined;

  const call: SettingsCommandCaller =
    deps.call ??
    client?.call ??
    (<T>(_action: string, _params: unknown, phase: SettingsFailurePhase) =>
      Promise.resolve<Settled<T>>({
        ok: false,
        failure: { phase, detail: "this host has no settings wire to the engine." },
      }));

  const unsubscribe =
    client !== undefined && deps.onFrame !== undefined
      ? deps.onFrame((frame) => {
          client.ingest(frame);
        })
      : (): void => undefined;

  /** Read the live connection a request must be stamped with. */
  const stamp = (): LiveStamp => {
    const live = liveConnectionOf(deps.source);

    if (live === null || (live.phase !== undefined && live.phase !== "connected")) {
      return { ok: false, reply: refused(NOT_CONNECTED) };
    }

    return { ok: true, generation: live.generation, home: live.home };
  };

  /**
   * Run the MCP path.
   *
   * A bare word lists the stored servers: that is the reading the terminal's
   * manager opens with, and it is the only thing the host can state without a
   * choice from the reader.
   */
  async function runMcp(scope: PanelCommandScope, args: string): Promise<CommandReply> {
    const words = wordsOf(args.trim());

    if (words === null) return refused(SETTINGS_MCP_USAGE);

    const word = words[0] ?? "";

    if (word === "") return listMcp(scope);
    if (word === "list") return words.length === 1 ? listMcp(scope) : refused(SETTINGS_MCP_USAGE);

    if (word === "help") {
      return words.length === 1 ? completed(SETTINGS_MCP_USAGE) : refused(SETTINGS_MCP_USAGE);
    }

    if (word === "add") return addMcp(scope, words.slice(1));
    if (word === "remove") return removeMcp(scope, words.slice(1));

    if (word === "connect" || word === "check") return refused(MCP_NOT_WIRED.connect);
    if (word === "tools") return refused(MCP_NOT_WIRED.tools);
    if (word === "reveal") return refused(MCP_NOT_WIRED.reveal);

    return refused(`unknown MCP word: ${word}. ${SETTINGS_MCP_USAGE}`);
  }

  /** Read the panel's stored list and print it. */
  async function listMcp(scope: PanelCommandScope): Promise<CommandReply> {
    const live = stamp();

    if (!live.ok) return live.reply;

    const answer = await call<readonly McpServerConfig[]>(
      "readMcpServers",
      { agentId: scope.agentId, generation: live.generation },
      "read",
    );

    if (!answer.ok) return replyOf(answer, "the engine refused the server read.");

    return completed(mcpListReceipt(answer.value, `${scope.agentId}/${scope.conversationId}`));
  }

  /** Append one server through the page's whole-list save. */
  async function addMcp(
    scope: PanelCommandScope,
    parameters: readonly string[],
  ): Promise<CommandReply> {
    const parsed = readMcpAdd(parameters);

    if (!parsed.ok) return refused(parsed.reason);

    const live = stamp();

    if (!live.ok) return live.reply;

    const read = await call<readonly McpServerConfig[]>(
      "readMcpServers",
      { agentId: scope.agentId, generation: live.generation },
      "read",
    );

    if (!read.ok) return replyOf(read, "the engine refused the server read.");

    if (read.value.some((row) => row.name === parsed.row.name)) {
      return refused(
        `the stored list already has a server named "${parsed.row.name}"; remove it before adding it again.`,
      );
    }

    const answer = await call<readonly McpServerConfig[]>(
      "saveMcpServers",
      {
        agentId: scope.agentId,
        generation: live.generation,
        servers: [...read.value, parsed.row],
      },
      "save",
    );

    if (!answer.ok) return replyOf(answer, "the engine refused the server list write.");

    return completed(
      mcpSaveReceipt(
        answer.value,
        `added MCP server "${parsed.row.name}" (${parsed.row.transport})`,
        `${scope.agentId}/${scope.conversationId}`,
      ),
    );
  }

  /** Remove one server through the same whole-list save. */
  async function removeMcp(
    scope: PanelCommandScope,
    parameters: readonly string[],
  ): Promise<CommandReply> {
    if (parameters.length !== 1) return refused(SETTINGS_MCP_USAGE);

    const name = parameters[0] ?? "";

    if (name === "") return refused(SETTINGS_MCP_USAGE);

    const live = stamp();

    if (!live.ok) return live.reply;

    const read = await call<readonly McpServerConfig[]>(
      "readMcpServers",
      { agentId: scope.agentId, generation: live.generation },
      "read",
    );

    if (!read.ok) return replyOf(read, "the engine refused the server read.");

    if (!read.value.some((row) => row.name === name)) {
      const names = read.value.map((row) => row.name);

      return refused(
        `the stored list has no server named "${name}"${names.length === 0 ? "; the list is empty" : `; stored: ${names.join(", ")}`}.`,
      );
    }

    const answer = await call<readonly McpServerConfig[]>(
      "saveMcpServers",
      {
        agentId: scope.agentId,
        generation: live.generation,
        servers: read.value.filter((row) => row.name !== name),
      },
      "save",
    );

    if (!answer.ok) return replyOf(answer, "the engine refused the server list write.");

    return completed(
      mcpSaveReceipt(
        answer.value,
        `removed MCP server "${name}"`,
        `${scope.agentId}/${scope.conversationId}`,
      ),
    );
  }

  /** @param value a candidate layer @returns whether the engine stores it */
  const isLayer = (value: string): value is HooksConfigScope =>
    (HOOKS_LAYERS as readonly string[]).includes(value);

  /** Read one layer, or the panel's refusal when the engine could not answer. */
  async function readHooks(
    layer: HooksConfigScope,
    generation: number,
  ): Promise<Settled<HooksLayerConfig>> {
    return await call<HooksLayerConfig>("readHooksConfig", { layer, generation }, "read");
  }

  /** Read all three layers and print their states. */
  async function listHooks(): Promise<CommandReply> {
    const live = stamp();

    if (!live.ok) return live.reply;

    const readings: HooksLayerReading[] = [];

    for (const layer of HOOKS_LAYERS) {
      readings.push({ layer, answer: await readHooks(layer, live.generation) });
    }

    return completed(hooksLayersReceipt(readings));
  }

  /** Read one layer and print the stored object. */
  async function getHooks(parameters: readonly string[]): Promise<CommandReply> {
    if (parameters.length !== 1) return refused(SETTINGS_HOOKS_USAGE);

    const name = parameters[0] ?? "";

    if (!isLayer(name)) {
      return refused(`a hooks layer is user, project or project-local, not "${name}".`);
    }

    const live = stamp();

    if (!live.ok) return live.reply;

    const answer = await readHooks(name, live.generation);

    if (!answer.ok) return replyOf(answer, "the engine refused the layer read.");

    return completed(hooksLayerReceipt(name, answer.value));
  }

  /** Replace one whole layer behind the page's own confirmation. */
  async function saveHooks(line: string): Promise<CommandReply> {
    const reading = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(line.trim());

    if (reading === null) return refused(SETTINGS_HOOKS_USAGE);

    const name = reading[1] ?? "";
    const body = reading[2] ?? "";

    if (!isLayer(name)) {
      return refused(`a hooks layer is user, project or project-local, not "${name}".`);
    }

    if (body.trim() === "") {
      return refused(
        `the whole layer is required: /config hooks save ${name} <json object>. ${SETTINGS_HOOKS_USAGE}`,
      );
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(body);
    } catch {
      return refused("the layer body is not valid JSON, so nothing was sent.");
    }

    const next = plainObjectOf(parsed);

    if (next === null) {
      return refused("the layer body must be a JSON object, so nothing was sent.");
    }

    const live = stamp();

    if (!live.ok) return live.reply;

    const baseline = await readHooks(name, live.generation);

    if (!baseline.ok) return replyOf(baseline, "the engine refused the layer read.");

    const nextLayer = next as unknown as HooksLayerConfig;
    const changes: HooksChangeSummary = hooksLayerChanges(baseline.value, nextLayer);

    const answer = await answerHooksConfirmation(
      HOOKS_CONFIRM_SETTINGS_ACTION,
      { layer: name, changes },
      deps.confirm,
    );

    if (answer.kind !== "answered") {
      return refused("the hooks confirmation could not be read, so nothing was written.");
    }

    // A declined confirmation is the reader's answer: nothing is sent, and the
    // run ends as a receipt rather than as a failure.
    if (!answer.approved) {
      return completed(
        `nothing was written: the request to save the ${name} hooks layer was declined.`,
      );
    }

    const saved = await call<HooksLayerConfig>(
      "saveHooksConfig",
      { layer: name, generation: live.generation, hooks: nextLayer },
      "save",
    );

    if (!saved.ok) return replyOf(saved, "the engine refused the hooks write.");

    return completed(hooksSaveReceipt(name, saved.value, changes));
  }

  /**
   * Run the hooks path.
   *
   * A bare word lists the three layers: that is the reading the terminal's
   * editor opens with, and it is the only thing the host can state without a
   * choice from the reader.
   */
  async function runHooks(args: string): Promise<CommandReply> {
    const trimmed = args.trim();

    if (trimmed === "" || trimmed === "list" || trimmed === "help") {
      return trimmed === "help" ? completed(SETTINGS_HOOKS_USAGE) : listHooks();
    }

    const word = trimmed.split(/\s+/u)[0] ?? "";

    if (word === "get") {
      const words = wordsOf(trimmed.slice("get".length).trim());

      return words === null ? refused(SETTINGS_HOOKS_USAGE) : getHooks(words);
    }

    if (word === "save") return saveHooks(trimmed.slice("save".length).trim());

    return refused(`unknown hooks word: ${word}. ${HOOKS_NOT_WIRED} ${SETTINGS_HOOKS_USAGE}`);
  }

  const dispatch: SettingsMcpHooksCommandDispatch = {
    handles(path: string): boolean {
      return (
        path === SETTINGS_MCP_HOOKS_COMMAND_PATHS.mcp ||
        path === SETTINGS_MCP_HOOKS_COMMAND_PATHS.hooks
      );
    },

    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      if (path === SETTINGS_MCP_HOOKS_COMMAND_PATHS.mcp) return runMcp(scope, args);

      if (path === SETTINGS_MCP_HOOKS_COMMAND_PATHS.hooks) return runHooks(args);

      log("SETTINGS_COMMAND_UNKNOWN_PATH", {});

      return refused("this dispatcher does not carry that settings word");
    },
  };

  return {
    owner: SETTINGS_MCP_HOOKS_COMMAND_OWNER,
    current: () => dispatch,
    dispose(): void {
      unsubscribe();
      client?.dispose();
    },
  };
}
