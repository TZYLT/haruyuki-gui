/**
 * MCP server settings: the stored-list types for one agent's local servers.
 *
 * Split out of `settings.ts` so both modules stay inside the source-size limit;
 * the settings family still owns these rows, and `SettingsIo` composes them next
 * to its other rows. Values are returned as stored, including `env` and
 * `headers`, which can hold tokens: masking them is a client presentation rule,
 * because the wire is the local socket and a client that hides a value must still
 * send the real one back on an unrelated edit - the write replaces the whole list.
 */

/** The three transports the engine connects an MCP server over. */
export type McpTransportWire = "stdio" | "http" | "sse";

/** A server launched as a child process. */
export interface McpStdioServer {
  /** Unique within one agent's list; this is what the manager keys on. */
  readonly name: string;
  readonly transport: "stdio";
  readonly command: string;
  readonly args?: readonly string[];
  /** Environment added to the child; values are returned as stored. */
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
}

/** A server reached over HTTP or SSE. */
export interface McpRemoteServer {
  readonly name: string;
  readonly transport: "http" | "sse";
  readonly url: string;
  /** Request headers; values are returned as stored. */
  readonly headers?: Readonly<Record<string, string>>;
}

export type McpServerWire = McpStdioServer | McpRemoteServer;

export type SettingsMcpServersGetInput = Record<never, never>;

/**
 * The stored list, oldest entry first (its stored order). `servers` is always
 * present: an agent with none configured is `success: true, servers: []`.
 */
export interface SettingsMcpServersGetOutput {
  readonly success: boolean;
  readonly servers: readonly McpServerWire[];
  readonly error?: string;
}

export interface SettingsMcpServersSetInput {
  /**
   * The whole list, not a merge: the engine's store has no per-entry identity,
   * so a client edits the list it read and sends it back in full.
   */
  readonly servers: readonly McpServerWire[];
}

/**
 * The list as stored after the write, answered from the store rather than echoed
 * from the request. A rejected list is `success: false` with the previous list
 * and an `error`, and nothing is written in that case.
 */
export interface SettingsMcpServersSetOutput {
  readonly success: boolean;
  readonly servers: readonly McpServerWire[];
  readonly error?: string;
}

/** The MCP rows of the settings family. */
export interface SettingsMcpRows {
  readonly "settings.mcpServersGet": {
    readonly input: SettingsMcpServersGetInput;
    readonly output: SettingsMcpServersGetOutput;
  };
  readonly "settings.mcpServersSet": {
    readonly input: SettingsMcpServersSetInput;
    readonly output: SettingsMcpServersSetOutput;
  };
}
