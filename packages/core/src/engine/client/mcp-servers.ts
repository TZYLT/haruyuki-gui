/**
 * One agent's stored MCP server list: the read a settings surface starts from
 * and the whole-list write it saves.
 *
 * ## What this module is, and is not
 *
 * The two capabilities it names store configuration. Reading answers the list
 * the engine holds for one agent; writing replaces that list in one step.
 * Neither call connects a server, starts a process or probes a command: the
 * engine's own contract states that saving is configuration only, and this
 * module adds no connection attempt of its own, so no answer here is evidence
 * that a server is reachable.
 *
 * ## A write is a replacement, and its proof is the reply
 *
 * The store has no per-entry identity, so a partial update cannot be expressed:
 * a caller reads the list, edits it and sends the whole list back. What the
 * engine answers is the list it now holds -- read from the store, not echoed
 * from the request -- and that answer is the only value this module returns for
 * a write. A reply that reports success without a readable list is
 * `malformed-reply`, never "it worked": a page that painted its own request
 * would show a list nobody confirmed. A refused write persists nothing, and its
 * reply still carries the list the engine holds, so the refusal answer keeps
 * that list beside the reason instead of dropping it.
 *
 * ## Secrets are values, not a presentation problem
 *
 * `env` and `headers` come back exactly as stored, and masking them is a UI
 * rule: the settings surface draws a fixed mask and reveals a value through a
 * host verb. This module therefore never rewrites, trims or replaces either
 * one. The list a caller read can be sent back untouched, and its env and
 * headers reach the engine exactly as they left it -- which is the only
 * behaviour that lets an unrelated edit preserve a stored token. A masked
 * placeholder in the request is the caller's bug: it would overwrite a stored
 * secret, and no code here can tell the two apart.
 *
 * ## The scope is the agent, and the channel already belongs to it
 *
 * Both capabilities are agent-scoped, and their wire takes the agent id as a
 * flat field with no conversation slot. The send path writes only `agent_id`
 * (the capability table decides that), so the runtime object built here
 * supplies the empty conversation placeholder the frozen `RuntimeScope` type
 * requires and the wire never reads it. A caller naming a different agent than
 * the one this channel belongs to is refused before anything is sent: the
 * request would address another engine scope than the connection.
 *
 * ## Names, never wire ids
 *
 * Every action names a capability; the send path resolves the wire. Nothing
 * below spells one.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import type { EngineClientErrorCode } from "./errors";
import type { Channel, CommandRequest, CommandResult, RuntimeScope } from "./types";

/* ------------------------------------------------------------------------- */
/* Capabilities and bounds                                                   */
/* ------------------------------------------------------------------------- */

/** The two capability names this module sends, for tests and route tables. */
export const MCP_SERVERS_CAPABILITIES = {
  /** Read one agent's stored list. */
  read: "settings.mcpServersGet",
  /** Replace one agent's list and answer the list as stored. */
  write: "settings.mcpServersSet",
} as const satisfies Readonly<Record<string, CapabilityName>>;

/** Longest server name this build carries; names are opaque and only bounded. */
export const MCP_SERVERS_NAME_MAX_CHARS = 256;

/** Longest agent id this module forwards; ids are opaque and only bounded. */
const AGENT_ID_MAX_CHARS = 256;

/* ------------------------------------------------------------------------- */
/* The stored shapes, as the contract declares them                          */
/* ------------------------------------------------------------------------- */

/** A server the engine launches as a child process. */
export interface McpStdioServerConfig {
  /** Unique within one agent's list; this is what the manager keys on. */
  readonly name: string;
  readonly transport: "stdio";
  readonly command: string;
  readonly args?: readonly string[];
  /** Environment added to the child; returned as stored, sent back verbatim. */
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
}

/** A server the engine reaches over HTTP or SSE. */
export interface McpRemoteServerConfig {
  readonly name: string;
  readonly transport: "http" | "sse";
  readonly url: string;
  /** Request headers; returned as stored, sent back verbatim. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** One stored MCP server, in either transport family. */
export type McpServerConfig = McpStdioServerConfig | McpRemoteServerConfig;

/* ------------------------------------------------------------------------- */
/* Port and results                                                          */
/* ------------------------------------------------------------------------- */

/** What these actions need from the channel: the agent it belongs to and send. */
export type McpServersPort = Pick<Channel, "agentId" | "send">;

/** Why one MCP server list operation produced no value. */
export type McpServersFailureCode =
  "invalid-input" | "scope-mismatch" | "malformed-reply" | "refused" | "command-failed";

/** One failed operation, in this module's vocabulary. */
export interface McpServersFailure {
  readonly code: McpServersFailureCode;
  /**
   * One English sentence. The engine's own when it refused, so a reader sees
   * the reason the engine gave; otherwise a sentence this module wrote.
   */
  readonly detail: string;
  /** The client code behind a transport failure; `null` otherwise. */
  readonly clientCode: EngineClientErrorCode | null;
  /** The engine's sentence verbatim when it refused; `null` otherwise. */
  readonly engineText: string | null;
}

/**
 * The outcome of one verb.
 *
 * `returned` carries the list the reply stated even when the operation failed:
 * a refusal answers the list the engine still holds, and a surface that said
 * "nothing was written" while hiding that list would be telling half the
 * answer. It is `null` only when no readable list came back at all.
 */
export type McpServersResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: McpServersFailure;
      readonly returned: readonly McpServerConfig[] | null;
    };

/** A decode either produced a value or names the field it could not read. */
export type McpServersDecoded<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly field: string };

/* ------------------------------------------------------------------------- */
/* Small readers                                                             */
/* ------------------------------------------------------------------------- */

/** A plain object, or `null`. Local so the client barrel cannot grow a cycle. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Refuse prototype-hook keys: assigning one would change the object's shape. */
function isPlainKey(key: string): boolean {
  return key !== "__proto__";
}

/** A non-empty string, or `null`; the original spelling is never trimmed. */
function readString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A non-blank, bounded server name, or `null`; the value is not rewritten. */
function readName(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > MCP_SERVERS_NAME_MAX_CHARS
  ) {
    return null;
  }
  return /[\u0000-\u001f\u007f]/.test(value) ? null : value;
}

/** A bounded, non-blank agent id, or `null`. */
function readAgentId(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "" || value.length > AGENT_ID_MAX_CHARS) {
    return null;
  }
  return /[\u0000-\u001f\u007f]/.test(value) ? null : value;
}

/** A list of strings, or `null` when any entry is not one. */
function readStringList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const entries: string[] = [];
  for (const entry of value as readonly unknown[]) {
    if (typeof entry !== "string") return null;
    entries.push(entry);
  }
  return entries;
}

/** A record of string values, or `null` when any value or key is unreadable. */
function readStringMap(value: unknown): Readonly<Record<string, string>> | null {
  const record = asRecord(value);
  if (record === null) return null;
  const entries: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (!isPlainKey(key) || typeof entry !== "string") return null;
    entries[key] = entry;
  }
  return entries;
}

/* ------------------------------------------------------------------------- */
/* Decoding                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Read one stored server.
 *
 * The transport decides which fields exist: a `stdio` entry carrying a URL, or a
 * remote entry carrying a command, is a shape this build cannot represent, so
 * it is refused rather than half-read. Unknown fields beyond those are ignored:
 * a newer engine may add one, and dropping it here is what lets an older build
 * still read the list.
 *
 * @param value one entry of the reply's `servers` array
 * @param where the entry's position, for the failure
 * @returns the stored server, or the field that could not be read
 */
function decodeServer(value: unknown, where: string): McpServersDecoded<McpServerConfig> {
  const record = asRecord(value);
  if (record === null) return { ok: false, field: where };

  const name = readName(record["name"]);
  if (name === null) return { ok: false, field: `${where}.name` };

  const transport = record["transport"];

  if (transport === "stdio") {
    if (record["url"] !== undefined || record["headers"] !== undefined) {
      return { ok: false, field: `${where}.transport` };
    }

    const command = readString(record["command"]);
    if (command === null) return { ok: false, field: `${where}.command` };

    const args = record["args"] === undefined ? null : readStringList(record["args"]);
    if (record["args"] !== undefined && args === null) {
      return { ok: false, field: `${where}.args` };
    }

    const env = record["env"] === undefined ? null : readStringMap(record["env"]);
    if (record["env"] !== undefined && env === null) {
      return { ok: false, field: `${where}.env` };
    }

    const cwd = record["cwd"] === undefined ? null : readString(record["cwd"]);
    if (record["cwd"] !== undefined && cwd === null) {
      return { ok: false, field: `${where}.cwd` };
    }

    return {
      ok: true,
      value: {
        name,
        transport: "stdio",
        command,
        ...(args === null ? {} : { args }),
        ...(env === null ? {} : { env }),
        ...(cwd === null ? {} : { cwd }),
      },
    };
  }

  if (transport === "http" || transport === "sse") {
    if (
      record["command"] !== undefined ||
      record["args"] !== undefined ||
      record["env"] !== undefined ||
      record["cwd"] !== undefined
    ) {
      return { ok: false, field: `${where}.transport` };
    }

    const url = readString(record["url"]);
    if (url === null) return { ok: false, field: `${where}.url` };

    const headers = record["headers"] === undefined ? null : readStringMap(record["headers"]);
    if (record["headers"] !== undefined && headers === null) {
      return { ok: false, field: `${where}.headers` };
    }

    return {
      ok: true,
      value: {
        name,
        transport,
        url,
        ...(headers === null ? {} : { headers }),
      },
    };
  }

  return { ok: false, field: `${where}.transport` };
}

/**
 * Read a whole stored list.
 *
 * A missing list is not an empty one: the reply's `servers` member is required
 * by the contract, and a reply without it is refused by the caller rather than
 * read as "this agent has none". Duplicate names are refused too: the store is
 * keyed on the name, and a list this build cannot key is not a list it can
 * round-trip.
 *
 * @param value the reply's `servers` member, or a caller's list
 * @returns the list, or the field that could not be read
 */
export function decodeMcpServers(value: unknown): McpServersDecoded<readonly McpServerConfig[]> {
  if (!Array.isArray(value)) return { ok: false, field: "servers" };

  const rows = value as readonly unknown[];
  const servers: McpServerConfig[] = [];
  const names = new Set<string>();

  for (let index = 0; index < rows.length; index += 1) {
    const decoded = decodeServer(rows[index], `servers[${index}]`);
    if (!decoded.ok) return decoded;

    // The name is the entry's identity in the store, so a repeated one is a
    // list whose second entry could never be addressed.
    if (names.has(decoded.value.name)) {
      return { ok: false, field: `servers[${index}].name` };
    }

    names.add(decoded.value.name);
    servers.push(decoded.value);
  }

  return { ok: true, value: servers };
}

/**
 * Validate a caller's list before it is sent.
 *
 * The list is normalised through the same reader the reply uses, so a write
 * carries only the fields the contract declares: an unknown field a caller's
 * object happened to hold is dropped (it is not part of the representation),
 * while a malformed entry, a missing transport field or a duplicate name is
 * refused before any request. Nothing is sent for a refusal, so a caller always
 * learns about its own list without spending a round trip.
 *
 * @param value the list the caller wants stored
 * @returns the exact list that would be sent, or why it will not be sent
 */
export function readMcpServerList(
  value: unknown,
):
  | { readonly ok: true; readonly value: readonly McpServerConfig[] }
  | { readonly ok: false; readonly detail: string } {
  const decoded = decodeMcpServers(value);
  if (!decoded.ok) {
    return {
      ok: false,
      detail: `the MCP server list is not one this build can send (${decoded.field}); nothing was sent`,
    };
  }
  return decoded;
}

/* ------------------------------------------------------------------------- */
/* Failures                                                                  */
/* ------------------------------------------------------------------------- */

/** One failure this module constructs. */
function failure(
  code: McpServersFailureCode,
  detail: string,
  clientCode: EngineClientErrorCode | null = null,
  engineText: string | null = null,
): McpServersFailure {
  return { code, detail, clientCode, engineText };
}

/** A reply this build cannot read; the field is named, the payload is not echoed. */
function malformed(field: string): McpServersResult<never> & { readonly returned: null } {
  return {
    ok: false,
    error: failure(
      "malformed-reply",
      `the engine's MCP server list answer has no readable ${field}; no list was assumed`,
    ),
    returned: null,
  };
}

/* ------------------------------------------------------------------------- */
/* The send path                                                             */
/* ------------------------------------------------------------------------- */

/**
 * The runtime object an agent-only wire needs.
 *
 * The two capabilities here take `agent_id` as a flat field and have no
 * `conversation_id` slot, which the capability table knows; the send path writes
 * the agent and drops the second id, so the empty placeholder below never
 * reaches the wire. It exists because the frozen `RuntimeScope` type requires
 * both members.
 *
 * @param agentId the agent this channel belongs to
 * @returns the runtime the send path accepts
 */
function agentRuntime(agentId: string): RuntimeScope {
  return { agent_id: agentId, conversation_id: "" };
}

/** One send outcome, before it becomes an action's answer. */
type SendOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: McpServersFailure };

/**
 * Send one request and classify its failure.
 *
 * A `REJECTED` answer is the engine's own refusal at the command layer, so it
 * keeps the engine's sentence the same way a `success: false` payload does. The
 * other codes are transport facts and stay `command-failed` with their client
 * code, because a timeout and an unreachable socket say nothing about the list.
 *
 * @param port the channel-shaped send path
 * @param request the capability, body and runtime to send
 * @returns the decoded data, or the classified failure
 */
async function send(port: McpServersPort, request: CommandRequest): Promise<SendOutcome> {
  let result: CommandResult;
  try {
    result = await port.send(request);
  } catch {
    return {
      ok: false,
      error: failure("command-failed", "the command port threw instead of answering"),
    };
  }

  if (result.ok) return { ok: true, data: result.data };

  const { code, detail, engineText } = result.error;
  const text = engineText ?? null;

  if (code === "REJECTED") {
    return {
      ok: false,
      error: failure("refused", text ?? detail, code, text),
    };
  }

  return { ok: false, error: failure("command-failed", detail, code, text) };
}

/**
 * Read one list reply.
 *
 * The verdict is read first because "the engine refused" is not "the list is
 * empty": a refusal still carries the stored list, and a successful reply that
 * cannot be read is a malformed answer rather than an empty one.
 *
 * A reply that reached this function through a shell's command layer has already
 * lost the verdict: the transport answers an unsuccessful frame as a classified
 * failure and forwards only the payload of a successful correlated answer, so
 * `servers` with no `success` member is the ordinary shape. The removed flag
 * therefore decides one thing -- an answer arrived. An explicit `false`, or a
 * non-empty `error` sentence with no flag, is a refusal and keeps the engine's
 * own words; a non-boolean verdict is unreadable.
 *
 * Whatever the arm, `servers` is still required. In particular a write receipt
 * without a readable list is never a success: a surface that painted its own
 * request would show a list nobody confirmed.
 *
 * @param data the reply body
 * @param what the verb, for a refusal that gave no sentence
 * @returns the stored list, or the refusal with the list it carried
 */
function decodeReply(
  data: unknown,
  what: "read" | "write",
): McpServersResult<readonly McpServerConfig[]> {
  const record = asRecord(data);
  if (record === null) return malformed("payload");

  const success = record["success"];
  if (success !== undefined && typeof success !== "boolean") return malformed("success flag");

  const text = readString(record["error"]);

  if (success === false || (success === undefined && text !== null)) {
    // A refusal answers the list the engine still holds; when the reply carried
    // no readable one the refusal stands on its own and `returned` stays null.
    const carried = decodeMcpServers(record["servers"]);
    return {
      ok: false,
      error: failure(
        "refused",
        text ?? `the engine refused the ${what} request without a reason`,
        null,
        text,
      ),
      returned: carried.ok ? carried.value : null,
    };
  }

  const decoded = decodeMcpServers(record["servers"]);
  if (!decoded.ok) return malformed(decoded.field);

  return { ok: true, value: decoded.value };
}

/* ------------------------------------------------------------------------- */
/* Actions                                                                   */
/* ------------------------------------------------------------------------- */

/** The verbs a settings surface injects. Every method resolves. */
export interface McpServersActions {
  /** Read one agent's stored list. Never rejects. */
  readonly read: (agentId: string) => Promise<McpServersResult<readonly McpServerConfig[]>>;
  /**
   * Replace one agent's whole list.
   *
   * The answer is the list the engine reports it now holds, decoded from the
   * reply; a refusal answers the list that is still stored. Never rejects.
   */
  readonly write: (
    agentId: string,
    servers: readonly McpServerConfig[],
  ) => Promise<McpServersResult<readonly McpServerConfig[]>>;
}

/** A caller's agent id, or the failure that stops the request. */
type BoundAgent =
  | { readonly ok: true; readonly agentId: string }
  | { readonly ok: false; readonly error: McpServersFailure };

/**
 * Decide whether this channel may address `agentId`.
 *
 * @param port the channel-shaped send path
 * @param agentId the caller's agent id
 * @returns the forwarded id, or the failure to answer with
 */
function bindAgent(port: McpServersPort, agentId: string): BoundAgent {
  const agent = readAgentId(agentId);
  if (agent === null) {
    return { ok: false, error: failure("invalid-input", "an agent id is required") };
  }
  if (agent !== port.agentId) {
    return {
      ok: false,
      error: failure(
        "scope-mismatch",
        "the agent id names a different agent than the channel this action is bound to",
      ),
    };
  }
  return { ok: true, agentId: agent };
}

/**
 * Build the two actions over one agent's channel.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * no list is cached and no request is retried.
 *
 * @param port the channel (or a shell adapter) for one agent
 * @returns the read and the whole-list write
 */
export function createMcpServers(port: McpServersPort): McpServersActions {
  return {
    async read(agentId) {
      const bound = bindAgent(port, agentId);
      if (!bound.ok) return { ok: false, error: bound.error, returned: null };

      const outcome = await send(port, {
        capability: MCP_SERVERS_CAPABILITIES.read,
        body: {} satisfies CapabilityInput<"settings.mcpServersGet">,
        runtime: agentRuntime(bound.agentId),
      });
      if (!outcome.ok) return { ok: false, error: outcome.error, returned: null };

      return decodeReply(outcome.data, "read");
    },

    async write(agentId, servers) {
      const bound = bindAgent(port, agentId);
      if (!bound.ok) return { ok: false, error: bound.error, returned: null };

      const typed = readMcpServerList(servers);
      if (!typed.ok) {
        return { ok: false, error: failure("invalid-input", typed.detail), returned: null };
      }

      const outcome = await send(port, {
        capability: MCP_SERVERS_CAPABILITIES.write,
        body: { servers: typed.value } satisfies CapabilityInput<"settings.mcpServersSet">,
        runtime: agentRuntime(bound.agentId),
      });
      if (!outcome.ok) return { ok: false, error: outcome.error, returned: null };

      // The reply is the stored list, so it is decoded rather than echoed: a
      // receipt with no readable list is not a success this module can report.
      return decodeReply(outcome.data, "write");
    },
  };
}
