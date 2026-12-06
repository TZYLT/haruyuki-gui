/**
 * The words `/config mcp` and `/config hooks` accept, their argument reading and
 * the receipts they report in the editor shell.
 *
 * Why the grammar follows the terminal's
 *   `/config mcp add` is the terminal's own word, down to the flags it offers
 *   (`--transport`, `--header`, `--env`, `--cwd`). A reader who learned the word
 *   there should not have to learn a second spelling here. The row this module
 *   builds is the settings page's `McpServerConfig`, because the whole-list save
 *   is the page's own verb rather than a second writer.
 *
 * Why `--auth-env` is the one terminal option not carried
 *   The terminal turns it into a header value that names an environment variable
 *   and lets its own client resolve it. The committed settings verb stores a
 *   header value verbatim, and nothing in this shell proves the engine expands an
 *   environment reference, so offering the option would store a value whose
 *   meaning this host cannot state. The refusal says exactly that.
 *
 * Why a receipt counts secrets and never prints one
 *   The list read carries `env` and `headers` values exactly as stored so an
 *   untouched row can be written back unchanged. The transcript is a different
 *   surface: it prints how many values a row carries, and no value itself.
 *
 * Why the change summary is computed here
 *   The page's own summary reads an editor draft and is not part of the package's
 *   exported surface. A command line compares two stored layers instead, so it
 *   derives the same three numbers from the same rule: flatten each layer to its
 *   `{event, matcher, hooks}` entries and count the multiset difference.
 */

import {
  HOOKS_CONFIG_SCOPES,
  type HooksConfigScope,
  type HooksLayerConfig,
  type McpServerConfig,
} from "@haruyuki/core";

/** The three layers the engine stores, in selector order. */
export const HOOKS_LAYERS: readonly HooksConfigScope[] = HOOKS_CONFIG_SCOPES;

/** What a save would change, as the host's confirmation is asked about it. */
export interface HooksChangeSummary {
  readonly added: number;
  readonly removed: number;
  readonly disabledChanged: boolean;
}

/** The usage line every MCP refusal repeats. */
export const SETTINGS_MCP_USAGE = [
  "usage: /config mcp",
  "       /config mcp list",
  "       /config mcp add --transport <stdio|http|sse> <name> <url|command> [args...]",
  '                        [--header "Key: value"]... [--env KEY=VALUE]... [--cwd <dir>]',
  "       /config mcp remove <name>",
  "       /config mcp help",
].join("\n");

/** The hooks word's usage line. */
export const SETTINGS_HOOKS_USAGE = [
  "usage: /config hooks",
  "       /config hooks list",
  "       /config hooks get <user|project|project-local>",
  "       /config hooks save <user|project|project-local> <json object>",
  "       /config hooks help",
].join("\n");

/** The sentence the auth-env option is refused with. */
const AUTH_ENV_NOT_WIRED =
  "the settings verbs store a header value verbatim and this shell cannot prove the engine expands an environment reference, so --auth-env is not offered; pass the value with --header and let the page's editor manage it.";

/** The hint line every MCP receipt ends with. */
const MCP_HINT = "words: /config mcp list | add ... | remove <name> | help";

/** One parsed `add` line. */
export type McpAddLine =
  | { readonly ok: true; readonly row: McpServerConfig }
  | { readonly ok: false; readonly reason: string };

/** @param value a transport word @returns the row's transport, or `null` */
function transportOf(value: string): McpServerConfig["transport"] | null {
  return value === "stdio" || value === "http" || value === "sse" ? value : null;
}

/** Read one `--header` value: `Key: value` or `Key=value`. */
function headerOf(value: string): { readonly key: string; readonly value: string } | null {
  const colon = /^([^:]+):\s*(.+)$/u.exec(value);

  if (colon?.[1] !== undefined && colon[2] !== undefined) {
    return { key: colon[1].trim(), value: colon[2].trim() };
  }

  const equals = /^([^=]+)=(.+)$/u.exec(value);

  if (equals?.[1] !== undefined && equals[2] !== undefined) {
    return { key: equals[1].trim(), value: equals[2].trim() };
  }

  return null;
}

/** Read one `--env` value: `KEY=VALUE` with a non-empty key. */
function envPairOf(value: string): { readonly key: string; readonly value: string } | null {
  const separator = value.indexOf("=");

  if (separator <= 0) return null;

  return { key: value.slice(0, separator), value: value.slice(separator + 1) };
}

/**
 * Read one `/config mcp add` line in the terminal's own option grammar.
 *
 * @param words the line's words, quotes already removed
 * @returns the row to append, or the sentence the line is refused with
 */
export function readMcpAdd(words: readonly string[]): McpAddLine {
  let transport: McpServerConfig["transport"] | null = null;
  let name: string | null = null;
  let target: string | null = null;
  let cwd: string | null = null;
  const extra: string[] = [];
  const headers: { key: string; value: string }[] = [];
  const env: { key: string; value: string }[] = [];

  let index = 0;

  while (index < words.length) {
    const word = words[index] ?? "";
    const next = words[index + 1];

    if (word === "--transport" || word === "-t") {
      if (next === undefined) return { ok: false, reason: SETTINGS_MCP_USAGE };

      transport = transportOf(next);

      if (transport === null) {
        return {
          ok: false,
          reason: `unknown transport: ${next}. Use stdio, http or sse.`,
        };
      }

      index += 2;
      continue;
    }

    if (word === "--header" || word === "-h") {
      if (next === undefined) return { ok: false, reason: SETTINGS_MCP_USAGE };

      const header = headerOf(next);

      if (header === null) {
        return {
          ok: false,
          reason: 'a --header value must be "Key: value" or "Key=value".',
        };
      }

      headers.push(header);
      index += 2;
      continue;
    }

    if (word === "--env" || word === "-e") {
      if (next === undefined) return { ok: false, reason: SETTINGS_MCP_USAGE };

      const pair = envPairOf(next);

      if (pair === null) {
        return { ok: false, reason: "a --env value must be KEY=VALUE." };
      }

      env.push(pair);
      index += 2;
      continue;
    }

    if (word === "--cwd") {
      if (next === undefined || next === "") return { ok: false, reason: SETTINGS_MCP_USAGE };

      cwd = next;
      index += 2;
      continue;
    }

    if (word === "--auth-env") return { ok: false, reason: AUTH_ENV_NOT_WIRED };

    if (word.startsWith("--")) {
      return { ok: false, reason: `unknown option: ${word}. ${SETTINGS_MCP_USAGE}` };
    }

    if (name === null) {
      name = word;
      index += 1;
      continue;
    }

    if (target === null) {
      target = word;
      index += 1;
      continue;
    }

    // The terminal allows a stdio command's own arguments after the command.
    // For a remote transport a third positional is not part of the row, and the
    // engine would be given a value the reader did not mean.
    if (transport === "stdio") {
      extra.push(word);
      index += 1;
      continue;
    }

    return { ok: false, reason: SETTINGS_MCP_USAGE };
  }

  if (transport === null || name === null || name === "" || target === null) {
    return { ok: false, reason: SETTINGS_MCP_USAGE };
  }

  if (transport === "stdio") {
    if (headers.length > 0) {
      return { ok: false, reason: "--header applies to http and sse, not stdio." };
    }

    return {
      ok: true,
      row: {
        name,
        transport,
        command: target,
        ...(extra.length === 0 ? {} : { args: extra }),
        ...(cwd === null ? {} : { cwd }),
        ...(env.length === 0
          ? {}
          : { env: Object.fromEntries(env.map((pair) => [pair.key, pair.value])) }),
      },
    };
  }

  if (extra.length > 0) {
    return { ok: false, reason: `an ${transport} row takes one url and no command arguments.` };
  }

  if (env.length > 0 || cwd !== null) {
    return { ok: false, reason: `--env and --cwd apply to stdio, not ${transport}.` };
  }

  return {
    ok: true,
    row: {
      name,
      transport,
      url: target,
      ...(headers.length === 0
        ? {}
        : { headers: Object.fromEntries(headers.map((pair) => [pair.key, pair.value])) }),
    },
  };
}

/**
 * One server row as the transcript may print it.
 *
 * @param row one stored server
 * @param position the row's 1-based place in the list
 * @returns the receipt's line
 */
function mcpRowLine(row: McpServerConfig, position: number): string {
  const target = row.transport === "stdio" ? row.command : row.url;
  const filled = row.transport === "stdio" ? (row.env ?? {}) : (row.headers ?? {});
  const count = Object.keys(filled).length;
  const label = row.transport === "stdio" ? "env" : "headers";
  const secret = count === 0 ? `no ${label}` : `${String(count)} ${label} set, values not printed`;

  return `  ${String(position)}. ${row.name} (${row.transport}) ${target}; ${secret}`;
}

/**
 * One stored MCP list, as a receipt.
 *
 * @param servers the list the engine read
 * @param scopeText the pair the receipt is filed under
 * @returns the receipt
 */
export function mcpListReceipt(servers: readonly McpServerConfig[], scopeText: string): string {
  const head = `MCP servers for ${scopeText}: ${String(servers.length)} stored`;
  const body = servers.map((row, index) => mcpRowLine(row, index + 1));

  return [head, ...body, MCP_HINT].join("\n");
}

/**
 * A list the engine read back after a write.
 *
 * @param servers the list the store holds afterwards
 * @param action the write the reader asked for, in English
 * @param scopeText the pair the receipt is filed under
 * @returns the receipt
 */
export function mcpSaveReceipt(
  servers: readonly McpServerConfig[],
  action: string,
  scopeText: string,
): string {
  return [
    `${action}; the engine now reads ${String(servers.length)} server${servers.length === 1 ? "" : "s"} for ${scopeText}`,
    "read back from the engine:",
    ...servers.map((row, index) => mcpRowLine(row, index + 1)),
    MCP_HINT,
  ].join("\n");
}

/**
 * How many event entries and hooks one stored layer holds.
 *
 * @param config one stored layer
 * @returns the counts the layer lines print
 */
function hooksCountsOf(config: HooksLayerConfig): {
  readonly events: number;
  readonly hooks: number;
} {
  let events = 0;
  let hooks = 0;

  for (const value of Object.values(config)) {
    if (!Array.isArray(value)) continue;

    events += value.length;

    for (const entry of value) {
      if (typeof entry === "object" && entry !== null && Array.isArray(entry.hooks)) {
        hooks += entry.hooks.length;
      }
    }
  }

  return { events, hooks };
}

/**
 * One layer's stored state, without the layer name.
 *
 * @param config one stored layer
 * @returns the state sentence the layer receipts share
 */
function hooksStateLine(config: HooksLayerConfig): string {
  const { events, hooks } = hooksCountsOf(config);
  const state = config.disabled === true ? "disabled" : "enabled";

  return `${String(events)} event entr${events === 1 ? "y" : "ies"}, ${String(hooks)} hook${hooks === 1 ? "" : "s"}, ${state}`;
}

/** One layer's read, as the listing receipt takes it. */
export interface HooksLayerReading {
  readonly layer: HooksConfigScope;
  readonly answer:
    | { readonly ok: true; readonly value: HooksLayerConfig }
    | { readonly ok: false; readonly failure: { readonly detail: string | null } };
}

/**
 * The three layers as one receipt.
 *
 * A layer the engine could not read keeps its own sentence; the other two are
 * still printed, because a partial answer is what the engine gave.
 *
 * @param readings each layer's settled read, in selector order
 * @returns the receipt
 */
export function hooksLayersReceipt(readings: readonly HooksLayerReading[]): string {
  const lines = readings.map(({ layer, answer }) =>
    answer.ok
      ? `  ${layer}: ${hooksStateLine(answer.value)}`
      : `  ${layer}: not read: ${answer.failure.detail ?? "the engine gave no reason"}`,
  );

  return ["hooks configuration layers, read from the engine:", ...lines, SETTINGS_HOOKS_USAGE].join(
    "\n",
  );
}

/**
 * One whole layer as the reader can inspect and re-save it.
 *
 * @param layer the layer named
 * @param config the layer the engine read
 * @returns the receipt
 */
export function hooksLayerReceipt(layer: HooksConfigScope, config: HooksLayerConfig): string {
  return [
    `hooks layer ${layer}: ${hooksStateLine(config)}`,
    "stored layer, as the engine reads it:",
    JSON.stringify(config, null, 2),
  ].join("\n");
}

/**
 * A layer the store read back after a save.
 *
 * @param layer the layer written
 * @param config the layer the store holds afterwards
 * @param changes what the save changed, as the confirmation stated it
 * @returns the receipt
 */
export function hooksSaveReceipt(
  layer: HooksConfigScope,
  config: HooksLayerConfig,
  changes: HooksChangeSummary,
): string {
  const change = [`${String(changes.added)} added`, `${String(changes.removed)} removed`];

  if (changes.disabledChanged) change.push("the layer switch flipped");

  return [
    `hooks layer ${layer} saved: ${change.join(", ")}`,
    "read back from the engine:",
    `  ${hooksStateLine(config)}`,
    JSON.stringify(config, null, 2),
  ].join("\n");
}

/**
 * One value with its object keys sorted, so two spellings of one entry compare
 * equal.
 *
 * @param value any JSON value
 * @returns its canonical text
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;

  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, member]) => member !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`);

    return `{${entries.join(",")}}`;
  }

  return JSON.stringify(value) ?? "null";
}

/**
 * Compare two stored layers the way the page's change summary does.
 *
 * A saved entry's identity is its event, matcher and hook list, so editing any
 * of the three counts as one entry removed and one added -- the same accounting
 * the page's own summary uses when it asks its host to confirm a draft.
 *
 * @param baseline the layer the store held before the save
 * @param next the layer the reader asked to store
 * @returns the added, removed and switch counts the confirmation is asked about
 */
export function hooksLayerChanges(
  baseline: HooksLayerConfig,
  next: HooksLayerConfig,
): HooksChangeSummary {
  /** One entry's identity: its event, matcher and hooks, in a stable order. */
  const signatures = (config: HooksLayerConfig): readonly string[] => {
    const rows: string[] = [];

    for (const [event, value] of Object.entries(config)) {
      if (!Array.isArray(value)) continue;

      for (const entry of value) {
        if (typeof entry !== "object" || entry === null) continue;

        const record = entry as { readonly matcher?: unknown; readonly hooks?: unknown };

        rows.push(
          canonicalJson([
            event,
            typeof record.matcher === "string" ? record.matcher : "",
            Array.isArray(record.hooks) ? record.hooks : [],
          ]),
        );
      }
    }

    return rows;
  };

  const remaining = new Map<string, number>();

  for (const signature of signatures(baseline)) {
    remaining.set(signature, (remaining.get(signature) ?? 0) + 1);
  }

  let added = 0;

  for (const signature of signatures(next)) {
    const count = remaining.get(signature) ?? 0;

    if (count > 0) remaining.set(signature, count - 1);
    else added += 1;
  }

  let removed = 0;

  for (const count of remaining.values()) removed += count;

  return {
    added,
    removed,
    disabledChanged: (baseline.disabled === true) !== (next.disabled === true),
  };
}
