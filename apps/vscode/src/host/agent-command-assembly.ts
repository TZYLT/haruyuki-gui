/**
 * The production assembly of the panel's agent commands: the shared dispatcher
 * bound to the extension host's own connection, preference file, settings action
 * wire and live session frames.
 *
 * Why this module exists
 *   The dispatcher in `./agent-command-dispatch.ts` chooses and parses; it owns
 *   no host. The owner in `./agent-command-owner.ts` owns the preference file.
 *   This module is the composition root between them: it supplies the two ports
 *   the dispatcher cannot build itself (the session-settings toolset writer and
 *   the subagent table), adds the reader-visible sentence to proved answers, and
 *   joins the agent paths with the session paths so one panel command channel
 *   carries both.
 *
 * Why the helpers are separate modules
 *   The toolset writer, the subagent projection and the visible-result adapter
 *   each own a wire discipline the dispatcher must not learn. Keeping them beside
 *   this file, rather than inside it, keeps every file inside the repository's
 *   size rule and each discipline reviewable on its own.
 *
 * Why the toolset writer goes through the settings action family
 *   Writing a toolset is the settings page's own child action. Sending it as a
 *   raw capability would be a second implementation of a write the child already
 *   owns, so the writer builds the same `settings.action` request the settings
 *   page sends and correlates the same `session.result` answer.
 *
 * What this module deliberately does not do
 *   It does not confirm, pick, focus or write a preference. Those are host-native
 *   acts handed in by the entry, exactly as the dispatcher declares them. It
 *   reads no secret.
 */

import type { AgentPreferencePort, AgentToolsetWriter } from "@haruyuki/core";
import type { SubagentEntity } from "@haruyuki/protocol";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import {
  createAgentCommandDispatch,
  type AgentCommandDispatch,
  type AgentNativeConfirm,
  type AgentPresetPicker,
  type AgentSettingsFocus,
} from "./agent-command-dispatch.js";
import {
  createHostAgentCommandOwner,
  type AgentCommandSource,
  type HostAgentCommandOwner,
} from "./agent-command-owner.js";
import {
  createAgentCommandSubagentProjection,
  type AgentCommandSubagentProjection,
} from "./agent-command-subagents.js";
import { createAgentCommandToolsetWriter } from "./agent-command-toolset-writer.js";
import { createVisibleAgentDispatch } from "./agent-command-visible-results.js";
import {
  type AgentCommandConnection,
  type AgentCommandFrame,
  type AgentCommandLog,
  type AgentCommandTimers,
} from "./agent-command-wire.js";

export type { AgentCommandConnection, AgentCommandFrame, AgentCommandTimers };

/** Everything the assembly needs from the extension host. */
export interface AgentCommandAssemblyDeps {
  /** The workspace runtime's live connection and validated command port. */
  readonly source: AgentCommandSource;
  /** The one preference store this activation owns; the pinned set lives in it. */
  readonly preferences: AgentPreferencePort;
  /** Carry one session request to the child serving a home. */
  readonly sessionRequest: (home: string, payload: string) => boolean;
  /** Observe the child's frames with the connection they arrived under. */
  readonly onFrame: (
    listener: (frame: AgentCommandFrame, connection: AgentCommandConnection) => void,
  ) => () => void;
  /** Native confirmation, when this build has one. */
  readonly confirm?: AgentNativeConfirm;
  /** Native preset choice, when this build has one. */
  readonly pickPreset?: AgentPresetPicker;
  /** Native "open the settings control", when this build has one. */
  readonly focus?: AgentSettingsFocus;
  /** Tell the shell's own lists that a write changed a row. */
  readonly refresh?: () => void;
  /** Diagnostic sink; codes and ids only, never a preference value. */
  readonly log?: AgentCommandLog;
  /** Timer seam; defaults to the environment's own. */
  readonly timers?: AgentCommandTimers;
  /** Budget for one toolset write. */
  readonly toolsetTimeoutMs?: number;
  /** Budget for one subagent read. */
  readonly subagentTimeoutMs?: number;
}

/** What one activation owns, and what its teardown releases. */
export interface AgentCommandAssembly {
  /** The shared agent verbs bound to this host. */
  readonly owner: HostAgentCommandOwner;
  /**
   * The dispatcher the panel command channel runs the agent paths through.
   *
   * Its proved answers carry the reader-visible sentence beside the structured
   * payload; the payload itself is unchanged.
   */
  readonly dispatch: AgentCommandDispatch;
  /** Release the frame subscription, the pending reads and their timers. */
  dispose(): void;
}

/** A dispatcher that declares which paths it carries. */
interface PathAwareDispatch extends PanelCommandDispatch {
  handles(path: string): boolean;
}

/**
 * Join the agent paths and the session paths into one panel command channel.
 *
 * The two path sets do not overlap, so the order is fixed rather than a vote:
 * the agent dispatcher first, the session dispatcher second, and anything else
 * refused with the panel vocabulary's unknown-capability code. A surface that
 * asks for a path neither carries gets a sentence, not silence.
 *
 * @param agent the agent dispatcher, when this activation built one
 * @param session the current session dispatcher, read lazily
 * @returns the dispatcher the panel command channel runs
 */
export function createComposedPanelCommandDispatch(
  agent: PathAwareDispatch | undefined,
  session: () => PathAwareDispatch | undefined,
): PathAwareDispatch {
  return {
    handles(path: string): boolean {
      if (agent !== undefined && agent.handles(path)) return true;

      return session()?.handles(path) === true;
    },

    async run(scope: PanelCommandScope, path: string, args: string) {
      if (agent !== undefined && agent.handles(path)) return agent.run(scope, path, args);

      const current = session();

      if (current !== undefined && current.handles(path)) return current.run(scope, path, args);

      return {
        ok: false as const,
        code: "COMMAND_UNKNOWN_CAPABILITY" as const,
        detail: "no command dispatcher in this shell carries that path",
      };
    },
  };
}

/**
 * Build the production agent command assembly.
 *
 * @param deps the runtime source, the preference store, the child paths and the
 *   host-native ports
 * @returns the owner, the dispatcher and the teardown
 */
export function createAgentCommandAssembly(deps: AgentCommandAssemblyDeps): AgentCommandAssembly {
  const report = (code: string, detail?: Record<string, unknown>): void => {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink must never fail a command.
    }
  };

  const toolsetWriter = createAgentCommandToolsetWriter({
    source: deps.source,
    sessionRequest: deps.sessionRequest,
    ...(deps.log === undefined ? {} : { log: deps.log }),
    ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    ...(deps.toolsetTimeoutMs === undefined ? {} : { timeoutMs: deps.toolsetTimeoutMs }),
  });

  const projection: AgentCommandSubagentProjection = createAgentCommandSubagentProjection({
    source: deps.source,
    sessionRequest: deps.sessionRequest,
    ...(deps.log === undefined ? {} : { log: deps.log }),
    ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    ...(deps.subagentTimeoutMs === undefined ? {} : { timeoutMs: deps.subagentTimeoutMs }),
  });

  let disposed = false;

  const stopFrames = deps.onFrame((frame, connection) => {
    if (disposed) return;

    try {
      toolsetWriter.ingest(frame);
      projection.ingest(frame, connection);
    } catch (thrown: unknown) {
      report("AGENT_COMMAND_FRAME_FAILED", {
        detail: thrown instanceof Error ? thrown.message : "the frame could not be read",
      });
    }
  });

  const owner = createHostAgentCommandOwner({
    source: deps.source,
    preferences: deps.preferences,
    ...(deps.refresh === undefined ? {} : { refresh: deps.refresh }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  const writeToolset: AgentToolsetWriter = toolsetWriter.write;
  const subagents: (conversationId: string) => readonly SubagentEntity[] | null = projection.read;

  const dispatch = createVisibleAgentDispatch(
    createAgentCommandDispatch({
      owner,
      source: deps.source,
      writeToolset,
      subagents,
      ...(deps.confirm === undefined ? {} : { confirm: deps.confirm }),
      ...(deps.pickPreset === undefined ? {} : { pickPreset: deps.pickPreset }),
      ...(deps.focus === undefined ? {} : { focus: deps.focus }),
      ...(deps.refresh === undefined ? {} : { refresh: deps.refresh }),
      ...(deps.log === undefined ? {} : { log: deps.log }),
    }),
  );

  return {
    owner,
    dispatch,
    dispose() {
      if (disposed) return;

      disposed = true;

      try {
        stopFrames();
      } catch {
        report("AGENT_COMMAND_UNSUBSCRIBE_FAILED", {});
      }

      toolsetWriter.dispose();
      projection.dispose();
    },
  };
}
