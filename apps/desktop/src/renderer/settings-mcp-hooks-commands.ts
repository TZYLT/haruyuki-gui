/**
 * The desktop pane's `/config mcp` and `/config hooks` command words.
 *
 * Why the words go through the settings route, not a second implementation
 *
 *   The MCP server list and the hooks layers are the settings page's own two
 *   groups: the page mounts `createMcpHooksActions` over the settings channel,
 *   and that channel carries the pair, the connection generation and the pane's
 *   verified claim the main process re-checks. A command that reached the engine
 *   by another path would be a second answer to the same question, and the first
 *   one to disagree would be the one on screen. This section therefore composes
 *   the page's own groups over the pane's bridge and adds no main-process verb.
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
 *   the request echoed. This section prints that answer. A save that the engine
 *   refused leaves the reader's line in place and prints the engine's own
 *   sentence, so a refusal is a refusal rather than a completed run.
 *
 * Why secrets are stored verbatim and never printed
 *
 *   The list read carries `env` and `headers` values exactly as stored, and the
 *   whole-list replace sends every untouched row back unchanged: masking here
 *   would overwrite a stored secret with bullets. The receipt is a different
 *   surface -- the conversation transcript -- so it prints only how many values
 *   a row carries and never a value itself.
 *
 * Why the hooks save asks first
 *
 *   A stored hook is an instruction the engine may run later, so the page asks
 *   its host before it stores a layer. This section uses that same confirmation:
 *   the request is the page's own change summary, the question is the page's own
 *   sentence, and a declined answer sends nothing. The command line never
 *   invents a consent step and never skips one.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
  type Settled,
} from "@haruyuki/ui";

import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import {
  createMcpHooksActions,
  type DesktopMcpHooksActions,
  type NativeConfirm,
} from "./settings-mcp-hooks-actions.js";
import type { SettingsActionsBridge } from "./settings-actions.js";
import {
  HOOKS_LAYERS,
  type HooksChangeSummary,
  type HooksConfirmRequest,
  type HooksLayer,
  type HooksLayerConfig,
  type McpServerRow,
} from "./settings-mcp-hooks-contract.js";
import {
  SETTINGS_MCP_USAGE,
  mcpListReceipt,
  mcpSaveReceipt,
  readMcpAdd,
} from "./settings-mcp-command-line.js";
import {
  SETTINGS_HOOKS_USAGE,
  hooksLayerChanges,
  hooksLayerReceipt,
  hooksLayersReceipt,
  hooksSaveReceipt,
} from "./settings-hooks-command-line.js";

/** The canonical paths, in the spellings the command tree declares. */
export const SETTINGS_MCP_HOOKS_COMMAND_PATHS = Object.freeze({
  mcp: "config mcp",
  hooks: "config hooks",
} as const);

/** The two words, as the shared catalogue's typed actions. */
const SETTINGS_MCP_HOOKS_ACTIONS: DomainActionGroup = {
  domain: "config-mcp-hooks",
  actions: [
    // The MCP word writes when its add or remove form is used, so a write is the
    // strongest gate it can need. A listing still passes a write gate, which is
    // the safe direction for a gate to be wrong in.
    { action: "mcp", kind: "write", path: SETTINGS_MCP_HOOKS_COMMAND_PATHS.mcp },
    { action: "hooks", kind: "write", path: SETTINGS_MCP_HOOKS_COMMAND_PATHS.hooks },
  ],
};

/** The typed table this section advertises. */
export const DESKTOP_SETTINGS_MCP_HOOKS_CATALOG: DomainActionCatalog = createDomainActionCatalog(
  SETTINGS_MCP_HOOKS_ACTIONS,
);

/**
 * The sentence a word the settings verbs do not back is refused with.
 *
 * It names what the host actually owns rather than pretending the word does not
 * exist: the reader typed a word the terminal manager taught them, and the
 * reason it cannot run here is a fact about this host.
 */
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

/** The sentence a pane without a verified claim is refused with. */
const NO_CLAIM = "this pane has no verified claim yet, so the configuration request was not sent.";

/** The sentence a host without the MCP save verb is refused with. */
const NO_MCP_WRITE =
  "this host does not expose a whole-list MCP save verb, so the list was not written.";

/** The sentence a host without the hooks save verb is refused with. */
const NO_HOOKS_WRITE = "this host does not expose a hooks save verb, so the layer was not written.";

/* ------------------------------------------------------------------------- */
/* Reading one argument line                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Split a line into words, keeping quoted values whole.
 *
 * A header value or a JSON body may contain spaces, and quoting is the only way
 * a whitespace split can carry one. A quote that never closes is the reader's
 * unfinished word rather than text with a quote in it, so it is refused.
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

/** One refusal sentence with no request behind it. */
function refusal(reason: string): ReloadCommandResult {
  return { kind: "refused", reason };
}

/**
 * Turn a settled read or save into the answer the receipt prints.
 *
 * A failure's sentence is the engine's own, and the reader's line stays where it
 * was. That is the page's rule for a refused save too, so the two surfaces agree
 * about what an engine refusal means.
 */
function failureOf<T>(answer: Settled<T>, fallback: string): ReloadCommandResult {
  return refusal(answer.ok ? fallback : (answer.failure.detail ?? fallback));
}

/** @param answer a layer read @returns the layer, or the run's refusal arm */
function layerOf(answer: Settled<HooksLayerConfig>): HooksLayerConfig | ReloadCommandResult {
  return answer.ok
    ? answer.value
    : { kind: "refused", reason: answer.failure.detail ?? "the engine refused the layer read." };
}

/** @param answer a list read @returns the list, or the run's refusal arm */
function serversOf(
  answer: Settled<readonly McpServerRow[]>,
): readonly McpServerRow[] | ReloadCommandResult {
  return answer.ok
    ? answer.value
    : { kind: "refused", reason: answer.failure.detail ?? "the engine refused the server read." };
}

/** @param value a caught value @returns whether it is a plain object */
function plainObjectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value a caught value @returns whether it is a run result */
function isResult(value: unknown): value is ReloadCommandResult {
  return typeof value === "object" && value !== null && "kind" in value;
}

/* ------------------------------------------------------------------------- */
/* The section                                                               */
/* ------------------------------------------------------------------------- */

/** The pane's confirmed binding, as the settings route states it. */
export interface SettingsMcpHooksBinding {
  readonly agentId: string;
  readonly conversationId: string;
  /** The connection generation the page was given. */
  readonly generation: number;
}

/** What the window supplies to build one pane's section. */
export interface SettingsMcpHooksCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: { invoke(channel: string, payload?: unknown): Promise<unknown> } | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: SettingsMcpHooksBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
  /** The modal this host raises; defaults to the page's own native question. */
  readonly confirm?: NativeConfirm;
}

/** The groups the page's own adapter builds, once its pair is bound. */
interface BoundGroups {
  readonly mcp: NonNullable<DesktopMcpHooksActions["mcpServers"]>;
  readonly hooks: NonNullable<DesktopMcpHooksActions["hooks"]>;
}

/**
 * Build the MCP and hooks section one pane contributes to its command slot.
 *
 * @param input the window's bridge, the pane's binding, its claim and its modal
 * @returns the section, or `undefined` when this pane cannot reach the settings route
 */
export function buildSettingsMcpHooksCommandSection(
  input: SettingsMcpHooksCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const scope = { agentId: binding.agentId, conversationId: binding.conversationId };
  const scopeText = `${scope.agentId}/${scope.conversationId}`;

  /**
   * The settings bridge the page's own adapter reads.
   *
   * The claim is a getter, so the token presented is the one this pane holds when
   * the press happens rather than the one it held when the section was built.
   */
  const settingsBridge: SettingsActionsBridge = {
    invoke: (channel, payload) => bridge.invoke(channel, payload),
    on: () => () => undefined,
    get scopeClaim() {
      const token = input.claim();

      return token === null ? undefined : { token, agentId: scope.agentId };
    },
  };

  const built: DesktopMcpHooksActions = createMcpHooksActions({
    bridge: settingsBridge,
    scope,
    generation: binding.generation,
    ...(input.confirm === undefined ? {} : { confirm: input.confirm }),
  });

  // Both groups are present because a pair is bound; the check is structural and
  // states the impossibility rather than widening the run's return type.
  if (built.mcpServers === undefined || built.hooks === undefined) return undefined;

  const groups: BoundGroups = { mcp: built.mcpServers, hooks: built.hooks };

  /** The one refusal no request may pass: a pane without a verified claim. */
  const claim = (): ReloadCommandResult | null =>
    input.claim() === null ? refusal(NO_CLAIM) : null;

  /* --------------------------------------------------------------------- */
  /* MCP                                                                    */
  /* --------------------------------------------------------------------- */

  /** Read this pane's stored list. */
  const readMcp = async (): Promise<readonly McpServerRow[] | ReloadCommandResult> => {
    const blocked = claim();
    if (blocked !== null) return blocked;

    return serversOf(await groups.mcp.readServers(scope.agentId));
  };

  const mcpList = async (): Promise<ReloadCommandResult> => {
    const servers = await readMcp();

    return isResult(servers)
      ? servers
      : { kind: "completed", output: mcpListReceipt(servers, scopeText) };
  };

  const mcpAdd = async (words: readonly string[]): Promise<ReloadCommandResult> => {
    const parsed = readMcpAdd(words);

    if (!parsed.ok) return refusal(parsed.reason);

    if (groups.mcp.saveServers === undefined) return refusal(NO_MCP_WRITE);

    const stored = await readMcp();
    if (isResult(stored)) return stored;

    if (stored.some((row) => row.name === parsed.row.name)) {
      return refusal(
        `the stored list already has a server named "${parsed.row.name}"; remove it before adding it again.`,
      );
    }

    const answer = await groups.mcp.saveServers({
      agentId: scope.agentId,
      servers: [...stored, parsed.row],
    });

    return answer.ok
      ? {
          kind: "completed",
          output: mcpSaveReceipt(
            answer.value,
            `added MCP server "${parsed.row.name}" (${parsed.row.transport})`,
            scopeText,
          ),
        }
      : failureOf(answer, "the engine refused the server list write.");
  };

  const mcpRemove = async (words: readonly string[]): Promise<ReloadCommandResult> => {
    if (words.length !== 1) return refusal(SETTINGS_MCP_USAGE);

    const name = words[0] ?? "";

    if (name === "") return refusal(SETTINGS_MCP_USAGE);

    if (groups.mcp.saveServers === undefined) return refusal(NO_MCP_WRITE);

    const stored = await readMcp();
    if (isResult(stored)) return stored;

    if (!stored.some((row) => row.name === name)) {
      const names = stored.map((row) => row.name);
      return refusal(
        `the stored list has no server named "${name}"${names.length === 0 ? "; the list is empty" : `; stored: ${names.join(", ")}`}.`,
      );
    }

    const answer = await groups.mcp.saveServers({
      agentId: scope.agentId,
      servers: stored.filter((row) => row.name !== name),
    });

    return answer.ok
      ? {
          kind: "completed",
          output: mcpSaveReceipt(answer.value, `removed MCP server "${name}"`, scopeText),
        }
      : failureOf(answer, "the engine refused the server list write.");
  };

  /**
   * The MCP path.
   *
   * A bare word lists the stored servers: that is the reading the terminal's
   * manager opens with, and it is the only thing the host can state without a
   * choice from the reader.
   */
  const runMcp = async (args: string): Promise<ReloadCommandResult> => {
    const words = wordsOf(args.trim());

    if (words === null) return refusal(SETTINGS_MCP_USAGE);
    if (words.length === 0) return mcpList();

    const word = words[0] ?? "";

    if (word === "list") return words.length === 1 ? mcpList() : refusal(SETTINGS_MCP_USAGE);

    if (word === "help") {
      return words.length === 1
        ? { kind: "completed", output: SETTINGS_MCP_USAGE }
        : refusal(SETTINGS_MCP_USAGE);
    }

    if (word === "add") return mcpAdd(words.slice(1));
    if (word === "remove") return mcpRemove(words.slice(1));

    if (word === "connect" || word === "check") return refusal(MCP_NOT_WIRED.connect);
    if (word === "tools") return refusal(MCP_NOT_WIRED.tools);
    if (word === "reveal") return refusal(MCP_NOT_WIRED.reveal);

    return refusal(`unknown MCP word: ${word}. ${SETTINGS_MCP_USAGE}`);
  };

  /* --------------------------------------------------------------------- */
  /* Hooks                                                                  */
  /* --------------------------------------------------------------------- */

  /** @param value a candidate layer @returns whether the engine stores it */
  const isLayer = (value: string): value is HooksLayer =>
    (HOOKS_LAYERS as readonly string[]).includes(value);

  /** Read one layer, or say why the line names no layer the engine stores. */
  const readHooks = async (layer: HooksLayer): Promise<HooksLayerConfig | ReloadCommandResult> => {
    const blocked = claim();
    if (blocked !== null) return blocked;

    return layerOf(await groups.hooks.readConfig(layer));
  };

  const hooksLayersList = async (): Promise<ReloadCommandResult> => {
    const blocked = claim();
    if (blocked !== null) return blocked;

    const readings: {
      layer: HooksLayer;
      answer: Settled<HooksLayerConfig>;
    }[] = [];

    for (const layer of HOOKS_LAYERS) {
      readings.push({ layer, answer: await groups.hooks.readConfig(layer) });
    }

    return { kind: "completed", output: hooksLayersReceipt(readings) };
  };

  const hooksGet = async (words: readonly string[]): Promise<ReloadCommandResult> => {
    if (words.length !== 1) return refusal(SETTINGS_HOOKS_USAGE);

    const name = words[0] ?? "";

    if (!isLayer(name)) {
      return refusal(`a hooks layer is user, project or project-local, not "${name}".`);
    }

    const layer = await readHooks(name);

    return isResult(layer) ? layer : { kind: "completed", output: hooksLayerReceipt(name, layer) };
  };

  const hooksSave = async (line: string): Promise<ReloadCommandResult> => {
    const reading = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(line.trim());

    if (reading === null) return refusal(SETTINGS_HOOKS_USAGE);

    const name = reading[1] ?? "";
    const body = reading[2] ?? "";

    if (!isLayer(name)) {
      return refusal(`a hooks layer is user, project or project-local, not "${name}".`);
    }

    if (body.trim() === "") {
      return refusal(
        `the whole layer is required: /config hooks save ${name} <json object>. ${SETTINGS_HOOKS_USAGE}`,
      );
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(body);
    } catch {
      return refusal("the layer body is not valid JSON, so nothing was sent.");
    }

    const next = plainObjectOf(parsed);

    if (next === null) {
      return refusal("the layer body must be a JSON object, so nothing was sent.");
    }

    if (groups.hooks.saveConfig === undefined) return refusal(NO_HOOKS_WRITE);

    const baseline = await readHooks(name);
    if (isResult(baseline)) return baseline;

    const nextLayer = next as unknown as HooksLayerConfig;
    const changes: HooksChangeSummary = hooksLayerChanges(baseline, nextLayer);
    const request: HooksConfirmRequest = { layer: name, hooks: nextLayer, changes };
    const approved = await groups.hooks.confirm(request);

    // A declined confirmation is the reader's answer: nothing is sent, and the
    // run ends as a receipt rather than as a failure.
    if (!approved) {
      return {
        kind: "completed",
        output: `nothing was written: the request to save the ${name} hooks layer was declined.`,
      };
    }

    const answer = await groups.hooks.saveConfig({ layer: name, hooks: nextLayer });

    return answer.ok
      ? { kind: "completed", output: hooksSaveReceipt(name, answer.value, changes) }
      : failureOf(answer, "the engine refused the hooks write.");
  };

  const runHooks = async (args: string): Promise<ReloadCommandResult> => {
    const trimmed = args.trim();

    if (trimmed === "" || trimmed === "list" || trimmed === "help") {
      return trimmed === "help"
        ? { kind: "completed", output: SETTINGS_HOOKS_USAGE }
        : hooksLayersList();
    }

    const word = trimmed.split(/\s+/u)[0] ?? "";

    if (word === "get") {
      const words = wordsOf(trimmed.slice("get".length).trim());

      return words === null ? refusal(SETTINGS_HOOKS_USAGE) : hooksGet(words);
    }

    if (word === "save") return hooksSave(trimmed.slice("save".length).trim());

    return refusal(`unknown hooks word: ${word}. ${HOOKS_NOT_WIRED} ${SETTINGS_HOOKS_USAGE}`);
  };

  /* --------------------------------------------------------------------- */
  /* The run                                                                */
  /* --------------------------------------------------------------------- */

  /**
   * Run one declared action for this pane.
   *
   * The verb is read off the typed action rather than the raw path, so a
   * declaration and its handler cannot disagree about which word was declared.
   */
  const run = (action: DomainAction, args: string): Promise<ReloadCommandResult> =>
    action.action === "mcp" ? runMcp(args) : runHooks(args);

  return domainActionSection({ catalog: DESKTOP_SETTINGS_MCP_HOOKS_CATALOG, run });
}
