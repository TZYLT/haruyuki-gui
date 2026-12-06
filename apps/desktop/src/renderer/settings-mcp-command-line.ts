/**
 * The MCP half of `/config mcp`: its usage line, its `add` grammar and the
 * receipts a list read or a write reports.
 *
 * Why the grammar follows the terminal's
 *   `/config mcp add` is the terminal's own word, down to the flags it offers
 *   (`--transport`, `--header`, `--env`, `--cwd`). A reader who learned the word
 *   there should not have to learn a second spelling here. The row this module
 *   builds is the settings page's `McpServerRow`, because the whole-list save is
 *   the page's own verb rather than a second writer.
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
 */

import type { McpServerRow } from "./settings-mcp-hooks-contract.js";

/** The usage line every refusal repeats. */
export const SETTINGS_MCP_USAGE = [
  "usage: /config mcp",
  "       /config mcp list",
  "       /config mcp add --transport <stdio|http|sse> <name> <url|command> [args...]",
  '                        [--header "Key: value"]... [--env KEY=VALUE]... [--cwd <dir>]',
  "       /config mcp remove <name>",
  "       /config mcp help",
].join("\n");

/** The sentence the auth-env option is refused with. */
const AUTH_ENV_NOT_WIRED =
  "the settings verbs store a header value verbatim and this shell cannot prove the engine expands an environment reference, so --auth-env is not offered; pass the value with --header and let the page's editor manage it.";

/** The hint line every MCP receipt ends with. */
const MCP_HINT = "words: /config mcp list | add ... | remove <name> | help";

/** One parsed `add` line. */
export type McpAddLine =
  | { readonly ok: true; readonly row: McpServerRow }
  | { readonly ok: false; readonly reason: string };

/** @param value a transport word @returns the row's transport, or `null` */
function transportOf(value: string): McpServerRow["transport"] | null {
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
  let transport: McpServerRow["transport"] | null = null;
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
function mcpRowLine(row: McpServerRow, position: number): string {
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
export function mcpListReceipt(servers: readonly McpServerRow[], scopeText: string): string {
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
  servers: readonly McpServerRow[],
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
