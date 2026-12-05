/**
 * One agent's MCP server list as an editable value: what was read, what the
 * reader is changing, and what a save actually proved.
 *
 * ## Why the stored list and the draft are two values
 *
 * The engine stores servers per agent as one list with no per-entry identity, so
 * a save is a whole-list replace: the client edits what it read and sends the
 * list back in full. That makes two questions distinct -- "what is stored" and
 * "what would be sent" -- and a surface that kept one value would announce a
 * save by painting the draft over the stored answer. This module keeps both: the
 * stored list is only ever replaced by a read or by a save's own answer, and the
 * draft changes only when the reader changes it. A failed save therefore leaves
 * the draft exactly as it was.
 *
 * ## Why masking is a display rule and not a storage one
 *
 * The engine answers `env` and `headers` verbatim, and the client masks them
 * when it draws them. An edit that does not touch an existing secret must send
 * the original value back, because the list is replaced in full and a masked
 * placeholder would overwrite the stored value with bullets. So the draft keeps
 * the values it read, the DOM shows a fixed mask, and the revealed text comes
 * from an explicit host verb rather than from the read.
 *
 * ## Why the save waits for a read back
 *
 * A save answers with the list the store holds afterwards. This module treats
 * that answer as the new stored list -- it is the engine's own read back, not
 * the request echoed -- and a save that is refused keeps the draft in place with
 * the failure beside it. `confirmed` therefore means "the write answered with a
 * list", never "the request was sent".
 *
 * ## Why a row id exists
 *
 * A server is keyed by its name, and the reader may rename it while editing.
 * Draft rows carry a client identity that does not change with the name, so a
 * revealed row and a busy row stay the row they were while the name is typed.
 */

import type { SettingsFailure, Settled } from "../settings-main/contract.js";

/** Identifies this module in diagnostics. */
export const MCP_SERVERS_STATE_LAYER = "page/settings/mcp-servers-state" as const;

/** The transports a stored server may use. */
export type McpTransport = "stdio" | "http" | "sse";

/** The value the DOM draws in place of a stored secret. */
export const MCP_SECRET_MASK = "••••";

/** A server launched as a child process. */
export interface McpStdioServerRow {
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
export interface McpRemoteServerRow {
  readonly name: string;
  readonly transport: "http" | "sse";
  readonly url: string;
  /** Request headers; values are returned as stored. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** One stored server, in either transport family. */
export type McpServerRow = McpStdioServerRow | McpRemoteServerRow;

/** One secret a host chose to show for one row. */
export interface McpVisibleSecret {
  /** The name of the environment variable or header. */
  readonly key: string;
  /** Its stored value, as the host chose to reveal it. */
  readonly value: string;
}

/** One stored secret, as the draft keeps it so an untouched row is sent back. */
export interface McpSecretDraft {
  readonly key: string;
  readonly value: string;
}

/** One row being edited. */
export interface McpServerDraft {
  /** Client identity; survives a rename. */
  readonly id: string;
  readonly name: string;
  readonly transport: McpTransport;
  /** The command line for `stdio`; unused otherwise. */
  readonly command: string;
  /** The arguments as the store answered them, kept for an untouched row. */
  readonly args: readonly string[];
  /** Arguments as the reader typed them; compared with {@link args} on save. */
  readonly argsText: string;
  /** Environment pairs for `stdio`. */
  readonly env: readonly McpSecretDraft[];
  /** Working directory for `stdio`; empty means the engine default. */
  readonly cwd: string;
  /** The endpoint for `http` and `sse`; unused otherwise. */
  readonly url: string;
  /** Header pairs for `http` and `sse`. */
  readonly headers: readonly McpSecretDraft[];
}

/** One whole-list save request, as the host receives it. */
export interface McpServersSaveRequest {
  readonly agentId: string;
  /** The complete list; the store has no per-entry identity to merge on. */
  readonly servers: readonly McpServerRow[];
}

/** The verbs a host injects for this surface. */
export interface McpServersActions {
  /** Read one agent's stored list. A host without the capability rejects. */
  readonly readServers: (agentId: string) => Promise<Settled<readonly McpServerRow[]>>;
  /**
   * Replace one agent's list and answer with the list the store holds afterwards.
   *
   * Optional so a host that can show the stored rows but cannot write them still
   * mounts this section; the save control is then disabled and says why.
   */
  readonly saveServers?: (
    request: McpServersSaveRequest,
  ) => Promise<Settled<readonly McpServerRow[]>>;
  /**
   * Show one row's secret values.
   *
   * Optional: a host may keep the values out of the page entirely or require a
   * second consent step. Without it the rows stay masked and no reveal control
   * is drawn.
   */
  readonly revealSecrets?: (request: {
    readonly agentId: string;
    readonly server: string;
  }) => Promise<Settled<readonly McpVisibleSecret[]>>;
}

/** What the list read is doing. */
export interface McpServersReadState {
  readonly phase: "idle" | "loading" | "ready" | "failed";
  readonly failure: SettingsFailure | null;
}

/** What the save is doing, in the order a save moves through it. */
export type McpServersWriteState =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | { readonly kind: "confirmed" }
  | { readonly kind: "failed"; readonly failure: SettingsFailure };

/** The whole editable surface. */
export interface McpServersState {
  /** The agent this surface is mounted for. */
  readonly agentId: string;
  /** The last list the store was read back as; `null` before the first read. */
  readonly stored: readonly McpServerRow[] | null;
  /** The rows the reader is editing. */
  readonly draft: readonly McpServerDraft[];
  readonly read: McpServersReadState;
  readonly write: McpServersWriteState;
  /** Values the host revealed, keyed by draft row id. */
  readonly revealed: Readonly<Record<string, readonly McpVisibleSecret[]>>;
  /** The row whose reveal is outstanding, or `null`. */
  readonly revealing: string | null;
  /** Why the last reveal failed, until another reveal is asked for. */
  readonly revealFailure: SettingsFailure | null;
}

/** One event the surface applies to its state. */
export type McpServersEvent =
  | { readonly type: "read-begin" }
  | { readonly type: "read-settle"; readonly outcome: Settled<readonly McpServerRow[]> }
  | { readonly type: "draft"; readonly draft: readonly McpServerDraft[] }
  | { readonly type: "save-begin" }
  | { readonly type: "save-settle"; readonly outcome: Settled<readonly McpServerRow[]> }
  | { readonly type: "reveal-begin"; readonly rowId: string }
  | { readonly type: "reveal-clear"; readonly rowId: string }
  | {
      readonly type: "reveal-settle";
      readonly rowId: string;
      readonly outcome: Settled<readonly McpVisibleSecret[]>;
    }
  | { readonly type: "notice-dismiss" };

/** The state before any read. */
export function initialMcpServersState(agentId: string): McpServersState {
  return {
    agentId,
    stored: null,
    draft: [],
    read: { phase: "idle", failure: null },
    write: { kind: "idle" },
    revealed: {},
    revealing: null,
    revealFailure: null,
  };
}

/**
 * Turn one stored server into an editable row.
 *
 * @param row the stored server
 * @param index its position, used to give the draft row a stable client id
 * @returns the draft row
 */
export function mcpDraftOfRow(row: McpServerRow, index: number): McpServerDraft {
  const id = `mcp-row-${index}`;
  const secrets = (pairs: Readonly<Record<string, string>> | undefined): McpSecretDraft[] =>
    Object.entries(pairs ?? {}).map(([key, value]) => ({ key, value }));

  if (row.transport === "stdio") {
    return {
      id,
      name: row.name,
      transport: "stdio",
      command: row.command,
      args: row.args ?? [],
      argsText: (row.args ?? []).join(" "),
      env: secrets(row.env),
      cwd: row.cwd ?? "",
      url: "",
      headers: [],
    };
  }

  return {
    id,
    name: row.name,
    transport: row.transport,
    command: "",
    args: [],
    argsText: "",
    env: [],
    cwd: "",
    url: row.url,
    headers: secrets(row.headers),
  };
}

/**
 * Turn a stored list into draft rows.
 *
 * @param rows the stored list
 * @returns one draft row per stored server, in stored order
 */
export function mcpDraftOfRows(rows: readonly McpServerRow[]): readonly McpServerDraft[] {
  return rows.map(mcpDraftOfRow);
}

/**
 * The draft row a reader adds.
 *
 * @param id the client identity for the new row
 * @returns an empty `stdio` row: the transport a local server usually uses
 */
export function emptyMcpServerDraft(id: string): McpServerDraft {
  return {
    id,
    name: "",
    transport: "stdio",
    command: "",
    args: [],
    argsText: "",
    env: [],
    cwd: "",
    url: "",
    headers: [],
  };
}

/**
 * Serialise one draft row for a save.
 *
 * Empty optional fields are omitted rather than sent as empty strings, so an
 * untouched server is written back in the shape it was read in.
 *
 * @param draft the row being edited
 * @returns the stored shape of that row
 */
export function mcpServerOfDraft(draft: McpServerDraft): McpServerRow {
  const pairs = (
    secrets: readonly McpSecretDraft[],
  ): Readonly<Record<string, string>> | undefined => {
    const kept = secrets.filter(({ key }) => key.trim() !== "");

    if (kept.length === 0) return undefined;

    const record: Record<string, string> = {};
    for (const { key, value } of kept) record[key.trim()] = value;

    return record;
  };

  if (draft.transport === "stdio") {
    // An untouched argument list is sent back exactly as it was read; a text
    // edit is split on whitespace, which is the only way a hand-typed line can
    // become arguments.
    const untouched = draft.argsText === draft.args.join(" ");
    const args = untouched
      ? draft.args
      : draft.argsText.trim() === ""
        ? []
        : draft.argsText.trim().split(/\s+/);
    const env = pairs(draft.env);

    return {
      name: draft.name.trim(),
      transport: "stdio",
      command: draft.command.trim(),
      ...(args.length === 0 ? {} : { args }),
      ...(env === undefined ? {} : { env }),
      ...(draft.cwd.trim() === "" ? {} : { cwd: draft.cwd.trim() }),
    };
  }

  const headers = pairs(draft.headers);

  return {
    name: draft.name.trim(),
    transport: draft.transport,
    url: draft.url.trim(),
    ...(headers === undefined ? {} : { headers }),
  };
}

/**
 * The whole list a save would send.
 *
 * @param draft the rows being edited
 * @returns the list in draft order
 */
export function mcpServersOfDraft(draft: readonly McpServerDraft[]): readonly McpServerRow[] {
  return draft.map(mcpServerOfDraft);
}

/** Why one draft row is not a server the engine could store. */
export type McpDraftProblem =
  | { readonly kind: "missingName" }
  | { readonly kind: "duplicateName"; readonly name: string }
  | { readonly kind: "missingCommand"; readonly name: string }
  | {
      readonly kind: "missingUrl";
      readonly name: string;
      readonly transport: "http" | "sse";
    };

/**
 * Find the first row that cannot be sent.
 *
 * A row with no name, no command (stdio) or no endpoint (http/sse) is not a
 * server the engine could store, so the save stays out of reach instead of
 * sending a request that would be refused. Duplicate names are refused by the
 * engine too, and catching it here keeps the reader from losing the draft to a
 * predictable rejection.
 *
 * @param draft the rows being edited
 * @returns the first problem, or `null`
 */
export function mcpDraftProblem(draft: readonly McpServerDraft[]): McpDraftProblem | null {
  const names = new Set<string>();

  for (const row of draft) {
    const name = row.name.trim();

    if (name === "") return { kind: "missingName" };
    if (names.has(name)) return { kind: "duplicateName", name };
    names.add(name);

    if (row.transport === "stdio" && row.command.trim() === "") {
      return { kind: "missingCommand", name };
    }

    if (row.transport !== "stdio" && row.url.trim() === "") {
      return { kind: "missingUrl", name, transport: row.transport };
    }
  }

  return null;
}

/**
 * Whether the draft differs from what the store holds.
 *
 * @param state the surface state
 * @returns `true` when a save would send a different list
 */
export function mcpDraftChanged(state: McpServersState): boolean {
  if (state.stored === null) return false;

  return JSON.stringify(mcpServersOfDraft(state.draft)) !== JSON.stringify(state.stored);
}

/** Why the save control is out of reach. */
export type McpSaveBlocker =
  | { readonly kind: "notRead" }
  | { readonly kind: "noVerb" }
  | { readonly kind: "saving" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "invalid"; readonly problem: McpDraftProblem };

/**
 * Whether the save control may be pressed.
 *
 * @param state the surface state
 * @param hasSaveVerb whether the host supplied a save action at all
 * @returns what keeps the control out of reach, or `null` when it is live
 */
export function mcpSaveBlocker(
  state: McpServersState,
  hasSaveVerb: boolean,
): McpSaveBlocker | null {
  if (state.stored === null) return { kind: "notRead" };
  if (!hasSaveVerb) return { kind: "noVerb" };
  if (state.write.kind === "saving") return { kind: "saving" };

  const problem = mcpDraftProblem(state.draft);

  if (problem !== null) return { kind: "invalid", problem };

  return mcpDraftChanged(state) ? null : { kind: "unchanged" };
}

/**
 * Ask the host for one agent's stored list, folding a rejection into the
 * outcome the reducer settles.
 *
 * @param actions the host's verbs
 * @param agentId the agent whose list is read
 * @returns the list, or a failure naming the read phase
 */
export async function readMcpServers(
  actions: McpServersActions,
  agentId: string,
): Promise<Settled<readonly McpServerRow[]>> {
  try {
    return await actions.readServers(agentId);
  } catch (error) {
    return { ok: false, failure: { phase: "read", detail: messageOf(error) } };
  }
}

/**
 * Ask the host to replace one agent's list, folding a rejection the same way.
 *
 * @param actions the host's verbs
 * @param request the whole list
 * @returns the list the store holds afterwards, or a failure naming the save phase
 */
export async function saveMcpServers(
  actions: McpServersActions,
  request: McpServersSaveRequest,
): Promise<Settled<readonly McpServerRow[]>> {
  if (actions.saveServers === undefined) {
    return { ok: false, failure: { phase: "save", detail: null } };
  }

  try {
    return await actions.saveServers(request);
  } catch (error) {
    return { ok: false, failure: { phase: "save", detail: messageOf(error) } };
  }
}

/**
 * Ask the host to show one row's secret values.
 *
 * @param actions the host's verbs
 * @param agentId the agent whose list this row belongs to
 * @param server the stored name of the row
 * @returns the revealed pairs, or a failure naming the read phase
 */
export async function revealMcpSecrets(
  actions: McpServersActions,
  agentId: string,
  server: string,
): Promise<Settled<readonly McpVisibleSecret[]>> {
  if (actions.revealSecrets === undefined) {
    return { ok: false, failure: { phase: "read", detail: null } };
  }

  try {
    return await actions.revealSecrets({ agentId, server });
  } catch (error) {
    return { ok: false, failure: { phase: "read", detail: messageOf(error) } };
  }
}

/** The message of a caught value, without rewriting it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Apply one event to the surface state.
 *
 * @param state the current state
 * @param event the event
 * @returns the next state
 */
export function mcpServersReducer(state: McpServersState, event: McpServersEvent): McpServersState {
  switch (event.type) {
    case "read-begin":
      return { ...state, read: { phase: "loading", failure: null } };

    case "read-settle":
      if (!event.outcome.ok) {
        return { ...state, read: { phase: "failed", failure: event.outcome.failure } };
      }

      return {
        ...state,
        stored: event.outcome.value,
        draft: mcpDraftOfRows(event.outcome.value),
        read: { phase: "ready", failure: null },
        write: { kind: "idle" },
        revealed: {},
        revealing: null,
        revealFailure: null,
      };

    case "draft":
      return {
        ...state,
        draft: event.draft,
        // An edit starts a new draft, so the previous save's read back no longer
        // describes what is on screen. The one state that survives is a save in
        // flight: clearing it would let a second request out.
        write: state.write.kind === "saving" ? state.write : { kind: "idle" },
        revealed: {},
        revealFailure: null,
      };

    case "save-begin":
      return { ...state, write: { kind: "saving" } };

    case "save-settle":
      if (!event.outcome.ok) {
        // The draft stays exactly where the reader left it: a refused save is
        // not a reason to replace their work with the stored list.
        return { ...state, write: { kind: "failed", failure: event.outcome.failure } };
      }

      return {
        ...state,
        stored: event.outcome.value,
        draft: mcpDraftOfRows(event.outcome.value),
        write: { kind: "confirmed" },
        revealed: {},
        revealing: null,
        revealFailure: null,
      };

    case "reveal-begin":
      return { ...state, revealing: event.rowId, revealFailure: null };

    case "reveal-clear": {
      const revealed = { ...state.revealed };
      delete revealed[event.rowId];

      return { ...state, revealed };
    }

    case "reveal-settle":
      if (state.revealing !== event.rowId) return state;

      if (!event.outcome.ok) {
        return {
          ...state,
          revealing: null,
          revealFailure: event.outcome.failure,
        };
      }

      return {
        ...state,
        revealing: null,
        revealed: { ...state.revealed, [event.rowId]: event.outcome.value },
      };

    case "notice-dismiss":
      return { ...state, revealFailure: null, write: { kind: "idle" } };
  }
}
