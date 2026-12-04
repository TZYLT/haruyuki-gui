/**
 * The panel shell's agent owner: the shared agent verbs bound to the extension
 * host's own connection, preference file and list refresh.
 *
 * Why the verbs run in the extension host
 *   The two facts these verbs need are split across the editor shell: the
 *   command port lives on the host side of the pipe and reaches the core child,
 *   while the preference file (`prefs-vscode.json`) belongs to the extension
 *   host and never travels to the child. Running the verbs here means the pinned
 *   set is written exactly once, by the process that owns the file, and no
 *   preference round-trip is invented to carry it into the child and back. The
 *   child therefore gains no agent action: this module asks it the same
 *   capability calls the rest of the shell already asks.
 *
 * Why the source is the workspace runtime's own port
 *   `WorkspaceAgentSource` already answers the two questions a write needs:
 *   which home and generation is live, and one validated command for that home.
 *   A second accessor would be a second opinion about whether the connection is
 *   current, and the one that is wrong would be the one that writes. The
 *   connection read here is the same value the workspace agent selector stamps
 *   its reads with, so a page's captured pair and this side's fence cannot
 *   disagree about which activation is being served.
 *
 * Why a write ends with a list refresh
 *   A rename changes the row an agent picker is drawing, and a pin changes the
 *   order a rail draws. The verb's own read-back proves what the engine now
 *   states; picking that change up in the surfaces that already hold a list is
 *   the caller's refresh, not a new event. This module calls the sink once after
 *   a confirmed write and never touches the connection generation: that number
 *   is the trust boundary every open document stamps its requests with, and a
 *   local preference write is not a reconnect. A shell that has a dedicated
 *   list-refresh signal wires it to the sink; one that does not leaves the sink
 *   out and the caller re-reads.
 *
 * Why the pinned set is resolved against the live listing
 *   The preference file stores ids only, for the same reason it does in the
 *   desktop shell: a name in that file would be the file describing itself, and
 *   it would be false the moment an agent was renamed. Every name a surface
 *   draws, and every name a profile verb addresses, comes from the engine's
 *   listing for the current home. Ids the listing does not return are reported
 *   as dropped and left in the file, so a home that is briefly unreadable does
 *   not delete a reader's choices on the next launch.
 *
 * What this module deliberately does not do
 *   It does not create, delete or switch an agent, and it does not carry the
 *   toolset, the personality, the system prompt or the subagent listing. It adds
 *   no message family of its own: the editor's native agent surface is host-side
 *   code, so it calls these verbs directly, and the page's route to them stays
 *   the host's decision rather than a second transport invented here.
 */

import {
  deleteAgentProfile,
  describeAgent,
  listAgentRecords,
  loadAgentProfile,
  pinAgent,
  pinnedAgentRecords,
  renameAgent,
  saveAgentProfile,
  unpinAgent,
} from "@haruyuki/core";
import type {
  AgentCommandPort,
  AgentCommandResult,
  AgentCommandTarget,
  AgentConnection,
  AgentPinOptions,
  AgentPinSuccess,
  AgentPreferencePort,
  AgentProfileSuccess,
  AgentRecord,
  AgentUnpinSuccess,
  AgentWriteSuccess,
  PinnedAgentReading,
} from "@haruyuki/core";

import type { WorkspaceAgentSource } from "./workspace-agent-selection.js";

/**
 * The slice of the workspace runtime these verbs read.
 *
 * Structural and narrow on purpose: the owner needs the live connection and one
 * validated command, and nothing about the status bar, the phase or the editor's
 * pickers. A host that supplies a fake in a test satisfies the same two members.
 */
export type AgentCommandSource = Pick<WorkspaceAgentSource, "connection" | "invoke">;

/** Everything the owner needs from the extension host. */
export interface HostAgentCommandDeps {
  /** The workspace runtime's live connection and validated command port. */
  readonly source: AgentCommandSource;
  /** The panel shell's preference store; the pinned set lives in its own file. */
  readonly preferences: AgentPreferencePort;
  /**
   * Called once after a write the engine confirmed.
   *
   * The caller's own reply already states the new record, so this sink is for
   * the lists a surface is not holding: the agent selector's snapshot and any
   * document that has to re-read the agent list. A shell with no such signal
   * leaves it out; nothing here invents a generation change to stand in for it.
   */
  readonly refresh?: () => void;
  /** Optional diagnostic sink; never receives a preference value. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The verbs the extension host reaches. */
export interface HostAgentCommandOwner {
  /** Read the agent directory of the live home. */
  read(): Promise<AgentCommandResult<readonly AgentRecord[]>>;
  /** Read the pinned agents of this home, and the ids it did not resolve. */
  pinned(): Promise<AgentCommandResult<PinnedAgentReading>>;
  /** Rename one agent and read the new name back. */
  rename(target: AgentCommandTarget, name: string): Promise<AgentCommandResult<AgentWriteSuccess>>;
  /** Replace one agent's description and read it back. */
  describe(
    target: AgentCommandTarget,
    description: string,
  ): Promise<AgentCommandResult<AgentWriteSuccess>>;
  /** Pin one agent, optionally renaming it first. */
  pin(
    target: AgentCommandTarget,
    options?: AgentPinOptions,
  ): Promise<AgentCommandResult<AgentPinSuccess>>;
  /** Forget one pinned agent. */
  unpin(target: AgentCommandTarget): Promise<AgentCommandResult<AgentUnpinSuccess>>;
  /** Save the current agent as a profile: rename, then pin. */
  saveProfile(
    target: AgentCommandTarget,
    name: string,
  ): Promise<AgentCommandResult<AgentPinSuccess>>;
  /** Locate the agent a saved profile name refers to. */
  loadProfile(name: string): Promise<AgentCommandResult<AgentProfileSuccess>>;
  /** Forget a saved profile: drop its entry, leave the agent alone. */
  deleteProfile(name: string): Promise<AgentCommandResult<AgentProfileSuccess>>;
}

/**
 * Build the owner over the workspace runtime and the preference store.
 *
 * The port is assembled once: its connection getter is read at every fence, so
 * a home adoption or a child restart between a page's capture and its write is
 * answered as stale rather than written under the new activation.
 *
 * @param deps the source, the preference store and the refresh sink
 * @returns the verbs the extension host reaches
 */
export function createHostAgentCommandOwner(deps: HostAgentCommandDeps): HostAgentCommandOwner {
  const log = deps.log ?? ((): void => undefined);
  const live = (): AgentConnection => {
    const connection = deps.source.connection();

    return { home: connection.home, generation: connection.generation };
  };

  const port: AgentCommandPort = {
    // The home is read at call time, not captured when the verb started: the
    // runtime refuses a call for a home it no longer serves, and this side must
    // not hand it a home from before the switch it is being asked to notice.
    invoke: (call) => deps.source.invoke(deps.source.connection().home, call),
    preferences: deps.preferences,
    connection: live,
  };

  /**
   * Tell the shell's own lists that a confirmed write changed a row.
   *
   * A sink is a notice, not the work: a surface that has been disposed must not
   * turn a rename the engine confirmed into a failure the reader retries.
   *
   * @param verb the verb that landed, for the log only
   * @param settled the shared verb's answer
   * @returns nothing
   */
  function announce(verb: string, settled: { readonly ok: boolean }): void {
    if (!settled.ok || deps.refresh === undefined) return;

    try {
      deps.refresh();
    } catch (thrown: unknown) {
      log("agent.command.refresh.failed", {
        verb,
        detail: thrown instanceof Error ? thrown.message : String(thrown),
      });
    }
  }

  return {
    read() {
      return listAgentRecords(port);
    },

    pinned() {
      return pinnedAgentRecords(port);
    },

    async rename(target, name) {
      const settled = await renameAgent(port, target, name);

      announce("rename", settled);

      return settled;
    },

    async describe(target, description) {
      const settled = await describeAgent(port, target, description);

      announce("describe", settled);

      return settled;
    },

    async pin(target, options) {
      const settled = await pinAgent(port, target, options ?? {});

      announce("pin", settled);

      return settled;
    },

    async unpin(target) {
      const settled = await unpinAgent(port, target);

      announce("unpin", settled);

      return settled;
    },

    async saveProfile(target, name) {
      const settled = await saveAgentProfile(port, target, name);

      announce("saveProfile", settled);

      return settled;
    },

    async loadProfile(name) {
      const settled = await loadAgentProfile(port, name);

      // A load is a read that locates a record: nothing was written, so no list
      // changed and no sink is called.
      return settled;
    },

    async deleteProfile(name) {
      const settled = await deleteAgentProfile(port, name);

      announce("deleteProfile", settled);

      return settled;
    },
  };
}
