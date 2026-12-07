/**
 * The one `commands` slot a pane reads: its session verbs and its agent verbs.
 *
 * Why the composition has its own module
 *   The host that renders the page is at its size limit, and the two transports
 *   have to agree on one binding: the same home, the same activation and the same
 *   agent are what both the session receipt and the agent request are filed
 *   under, so composing them in one place keeps the two spellings from drifting.
 *   Keeping the session half out of the agent wiring also keeps the agent module
 *   free of the session transport's page imports, so a test of the agent commands
 *   does not have to load a settings page to run.
 *
 * Why the agent switch is read from the window's registration
 *   Loading a saved profile locates an agent and has to move the window to it.
 *   That move belongs to the window -- it owns the switcher's selection and the
 *   frame layout that follows it -- so it is registered by the window and read
 *   here when the command runs. Reading it at press time rather than composing
 *   it in keeps the first render, which happens before the window registers,
 *   from capturing "no navigation" for the rest of the pane's life.
 *
 * @param input the window's bridge, the pane's facts, its claim and its sinks
 * @returns the transport the page reads, or `undefined` when neither half exists
 */

import { conversationCommandScopeKey, type ConversationCommandTransport } from "@haruyuki/ui";
import type { SubagentEntity } from "@haruyuki/protocol";

import { readAgentCommandNavigation } from "./agent-command-navigation-sink.js";
import {
  buildAgentCommandSection,
  type AgentCommandBridge,
} from "./agent-command-transport-wiring.js";
import { composePaneCommands, sectionOf } from "./conversation-command-composition.js";
import { buildDreamCommandSection } from "./dream-commands.js";
import { buildDreamConfigCommandSection } from "./dream-config-command.js";
import { buildAutostartCommandSection } from "./autostart-commands.js";
import { buildFeedbackCommandSection } from "./feedback-command.js";
import { buildMaintenanceWorkflowsSection } from "./maintenance-command-workflows.js";
import { buildMaintenanceRecordsSection } from "./maintenance-records-commands.js";
import { buildMemoryStoreCommandSection } from "./memory-command.js";
import { buildMemoryConfigCommandSection } from "./memory-config-command.js";
import { buildRecallCommandSection } from "./recall-commands.js";
import { buildRecallEmbeddingCommandSection } from "./recall-command-embedding.js";
import { createRenderMathCommand } from "./render-math-command.js";
import { buildScheduleCommandSection } from "./schedule-commands.js";
import { buildSearchCommandSection } from "./search-command.js";
import { buildSettingsMcpHooksCommandSection } from "./settings-mcp-hooks-commands.js";
import { createSystemReminderCommand } from "./system-reminder-command.js";
import { buildTopicCommandSection } from "./topic-commands.js";
import { buildWindowMaintenanceCommandTransport } from "./workspace-maintenance-command-wiring.js";
import type { MaintenanceCommandDeclaration } from "./workspace-maintenance-commands.js";
import {
  buildConversationCommandTransport,
  type SessionCommandBinding,
  type SessionCommandPorts,
} from "./workspace-session-command-transport.js";
import type { AgentDirectoryReading } from "./workspace-agent-command-transport.js";

/** Everything one pane's command slot needs from its window. */
export interface PaneCommandInput {
  /**
   * The session verbs this pane may run, when its window offers them.
   *
   * They carry this pane's target fact (`followsWindow`): the host narrows the
   * window's shared verbs per pane, so a pinned pane's commands act on its own
   * binding rather than on the workspace the rail shows.
   */
  readonly session: SessionCommandPorts | undefined;
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: AgentCommandBridge | null;
  /** The agent this pane shows, or `null` before one is bound. */
  readonly agentId: string | null;
  /** The conversation this pane shows, or `null` before one is bound. */
  readonly conversationId: string | null;
  /** The engine home token the runtime published, or `null` before one. */
  readonly home: string | null;
  /** The activation the window is serving, or `null` before one. */
  readonly generation: number | null;
  /** The pane claim presenting this pane, read at request time. */
  readonly claim: () => string | null;
  /**
   * The runtime's published subagent runs for one conversation.
   *
   * A projection owned by the window: the page's agent commands read the same
   * table the transcript draws, and a window that has not published one offers
   * no subagent command instead of drawing an invented list.
   */
  readonly subagents?: (conversationId: string) => readonly SubagentEntity[] | null;
  /**
   * Ask the window to re-read its topic index for one conversation.
   *
   * A mark is a write, and the page's blocks come from a separate read: without
   * this the index the page draws would still be the one from before the mark, so
   * a topic the engine accepted would have no block to appear in. Absent when the
   * window has no topic store, in which case a mark still reports its own receipt
   * and the page simply draws nothing new.
   */
  readonly refreshTopics?: (conversationId: string) => void;
  /** Open the settings page at its toolset control, when the window can navigate. */
  readonly focusToolset?: () => void;
  /**
   * What the runtime advertises for one agent, from this pane's own reading.
   *
   * Absent when the window has no supported-command store: the maintenance half
   * is then not built at all, and the page draws its own "not wired" sentence
   * rather than a command whose missing declaration nobody can name.
   */
  readonly maintenanceDeclaration?: (agentId: string) => MaintenanceCommandDeclaration;
  /** Repaint sink for the directory every agent write carries back. */
  readonly onDirectory?: (reading: AgentDirectoryReading) => void;
}

/**
 * Build the `commands` slot one page reads.
 *
 * @param input the window's bridge, the pane's facts, its claim and its sinks
 * @returns the merged transport, or `undefined` when neither half can run
 */
export function buildPaneCommandTransports(
  input: PaneCommandInput,
): ConversationCommandTransport | undefined {
  const binding: SessionCommandBinding | null =
    input.agentId === null
      ? null
      : {
          homeId: input.home,
          connectionGeneration: input.generation === null ? null : String(input.generation),
          agentId: input.agentId,
          conversationId: input.conversationId,
        };

  const session =
    binding === null || input.session === undefined
      ? undefined
      : buildConversationCommandTransport({
          binding,
          ports: input.session,
          scopeKey: conversationCommandScopeKey(binding),
        });

  /**
   * Move the window to the agent a loaded profile names.
   *
   * The registration lands after this transport is built -- the window owns the
   * action and mounts above the page -- so the port asks at press time rather
   * than capturing what the first render saw. `null` is this window offering no
   * navigation: the shared transport then reports the profile it located and
   * claims no switch.
   */
  const activateAgent = (agentId: string): boolean | null => {
    const navigation = readAgentCommandNavigation();

    return navigation === null ? null : navigation(agentId);
  };

  const agent =
    input.bridge === null
      ? undefined
      : buildAgentCommandSection({
          bridge: input.bridge,
          claim: input.claim,
          currentAgentId: () => input.agentId,
          activateAgent,
          agentId: input.agentId,
          home: input.home,
          generation: input.generation,
          conversationId: input.conversationId,
          ...(input.subagents === undefined ? {} : { subagents: input.subagents }),
          ...(input.focusToolset === undefined ? {} : { focusToolset: input.focusToolset }),
          ...(input.onDirectory === undefined ? {} : { onDirectory: input.onDirectory }),
        });

  // The maintenance half needs a complete binding: an agent and conversation the
  // runtime settled on, the home that pair belongs to, its activation, and the
  // pane's own reading of what the runtime advertises for that agent. Any missing
  // half is not defaulted -- a target captured from a guess would name a
  // connection nobody bound.
  const agentId = input.agentId;
  const conversationId = input.conversationId;
  const home = input.home;
  const generation = input.generation;
  const declaration = input.maintenanceDeclaration;

  const maintenance =
    input.bridge === null ||
    declaration === undefined ||
    agentId === null ||
    conversationId === null ||
    home === null ||
    generation === null
      ? undefined
      : buildWindowMaintenanceCommandTransport({
          bridge: input.bridge,
          agentId,
          conversationId,
          home,
          generation,
          claim: input.claim,
          currentAgentId: () => input.agentId,
          currentConversationId: () => input.conversationId,
          readDeclaration: declaration,
          scopeKey: conversationCommandScopeKey({
            homeId: home,
            connectionGeneration: String(generation),
            agentId,
            conversationId,
          }),
        });

  return composePaneCommands(
    {
      homeId: input.home,
      connectionGeneration: input.generation === null ? null : String(input.generation),
      agentId: input.agentId,
      conversationId: input.conversationId,
    },
    sectionOf(session),
    sectionOf(agent),
    sectionOf(maintenance),
    /**
     * The reminder display switch. It is a host-owned preference rather than an
     * engine command, so it needs only the preload bridge -- not a binding, a
     * home or a claim -- and it is offered before a conversation is chosen: what
     * the window draws is a decision a reader can take first.
     */
    input.bridge === null ? undefined : createSystemReminderCommand({ bridge: input.bridge }),
    /**
     * The formula display switch, beside the reminder one and for the same reason:
     * it is a host-owned preference rather than an engine command, so it needs
     * only the preload bridge and is offered before a conversation is chosen.
     */
    input.bridge === null ? undefined : createRenderMathCommand({ bridge: input.bridge }),
    /**
     * The Windows login item (`/schedule autostart on|off|status`). It is a fact
     * about this machine and the home the runtime published, not about one
     * conversation, so it needs only the preload bridge: the section drives the
     * same route and the same main-process host the settings page's autostart
     * switch drives, and therefore adds no verb and no second reading.
     */
    input.bridge === null ? undefined : buildAutostartCommandSection({ bridge: input.bridge }),
    // The recall family needs the same confirmed binding the maintenance half
    // does -- an agent, a conversation, the home they belong to and its
    // activation -- plus the pane's claim, which the settings route re-checks.
    // It reaches the engine through the route the settings page already mounts,
    // so it adds no main-process verb and no second copy of the status.
    agentId === null ||
      conversationId === null ||
      home === null ||
      generation === null ||
      input.bridge === null
      ? undefined
      : buildRecallCommandSection({
          bridge: input.bridge,
          binding: { agentId, conversationId, generation },
          claim: input.claim,
        }),
    /**
     * The vector-index words (`/recall embedding …`): the index's own status,
     * lifecycle, config, device and stored spaces. They need the same confirmed
     * binding and the same claim as the lexical half, and they reach the engine
     * through the vector-index routes the settings page already mounts.
     */
    agentId === null ||
      conversationId === null ||
      home === null ||
      generation === null ||
      input.bridge === null
      ? undefined
      : buildRecallEmbeddingCommandSection({
          bridge: input.bridge,
          binding: { agentId, conversationId, generation },
          claim: input.claim,
        }),
    /**
     * The maintenance surfaces: the pane's background processes and the settings
     * page's read-only hidden records. They need the bridge, the confirmed
     * binding and the pane's claim, and nothing the runtime advertises: a list of
     * running processes is a device fact rather than a remote command, so gating
     * it on `supported_commands` would hide a real reading behind an unrelated
     * advertisement.
     */
    input.bridge === null ||
      input.agentId === null ||
      input.conversationId === null ||
      input.home === null ||
      input.generation === null
      ? undefined
      : buildMaintenanceRecordsSection({
          bridge: input.bridge,
          binding: {
            agentId: input.agentId,
            conversationId: input.conversationId,
            home: input.home,
            generation: input.generation,
          },
          claim: input.claim,
        }),
    /**
     * The workflow view: `/maintenance workflows` reads the retained runs of the
     * conversation on screen through the workflow-run crossing the footer already
     * mounts, under this pane's claim. The route re-resolves the claim and stamps
     * the reading with the pair it verified, so the section needs the bridge, the
     * confirmed pair and the claim -- not a home, a generation, or anything the
     * runtime advertises: the engine's run list is a fact the connection states,
     * not a command the runtime has to declare.
     */
    input.bridge === null || input.agentId === null || input.conversationId === null
      ? undefined
      : buildMaintenanceWorkflowsSection({
          bridge: input.bridge,
          pair: { agentId: input.agentId, conversationId: input.conversationId },
          claim: input.claim,
        }),
    /**
     * The local feedback report: one export and the folder it went to. It needs
     * the pane's confirmed binding and its claim, and nothing the runtime
     * advertises: a report is a fact about this machine and this window, so
     * gating it on `supported_commands` would hide a write the host can perform
     * behind an advertisement about the engine.
     */
    /**
     * The topic words: `/topic show` reads one marker's rebuilt span through the
     * topic page's own route, and its `--out` form writes through the same export
     * operation the page's control sends. The route re-checks the pane claim, so
     * the section needs the claim and the confirmed binding, not the home.
     */
    input.bridge === null || input.agentId === null || input.conversationId === null
      ? undefined
      : buildTopicCommandSection({
          bridge: input.bridge,
          binding: { agentId: input.agentId, conversationId: input.conversationId },
          claim: input.claim,
          ...(input.refreshTopics === undefined
            ? {}
            : { onMarked: () => input.refreshTopics?.(input.conversationId ?? "") }),
        }),
    /**
     * The search word: one query, sent through the route the search page already
     * mounts, under this pane's claim. It needs the bridge, the confirmed pair and
     * the claim token -- the route re-resolves the token and answers a pair that
     * moved with `claim-mismatch` -- and nothing the runtime advertises: a search
     * is a question to the engine, not a command the child declares. The section
     * holds no scope of its own, so the ordinary word can only search as the agent
     * this conversation belongs to.
     */
    input.bridge === null || input.agentId === null || input.conversationId === null
      ? undefined
      : buildSearchCommandSection({
          bridge: input.bridge,
          binding: { agentId: input.agentId, conversationId: input.conversationId },
          claim: input.claim,
        }),
    /**
     * The dream words: `/dream status`, `run`, `on`, `off`, the note queue and the
     * two queue mutations. They travel over the route the dream page already
     * mounts, under this pane's claim, so the section needs the bridge and the
     * confirmed pair rather than a home or a generation of its own.
     */
    input.bridge === null || input.agentId === null || input.conversationId === null
      ? undefined
      : buildDreamCommandSection({
          bridge: input.bridge,
          binding: { agentId: input.agentId, conversationId: input.conversationId },
          claim: input.claim,
        }),
    /**
     * The dream record (`/dream config`). It reads the resolved settings and
     * writes one knob at a time, over the pane's own command client rather than
     * the dream route: the route carries the three knobs the dream page draws,
     * while this word addresses the whole record. The pair is the confirmed one
     * the other sections use, so the write is filed under the agent the reader
     * is talking to.
     */
    input.bridge === null || input.agentId === null || input.conversationId === null
      ? undefined
      : buildDreamConfigCommandSection({
          bridge: input.bridge,
          binding: { agentId: input.agentId, conversationId: input.conversationId },
        }),
    /**
     * The schedule words: the listing, one task, the create line, the four writes
     * and the run history. They read and write through the route the schedule page
     * mounts, so the section needs the same bridge, pair and claim the topic
     * section does and no second listing of its own.
     */
    input.bridge === null || input.agentId === null || input.conversationId === null
      ? undefined
      : buildScheduleCommandSection({
          bridge: input.bridge,
          binding: { agentId: input.agentId, conversationId: input.conversationId },
          claim: input.claim,
        }),
    input.bridge === null ||
      input.agentId === null ||
      input.conversationId === null ||
      input.home === null ||
      input.generation === null
      ? undefined
      : buildFeedbackCommandSection({
          bridge: input.bridge,
          binding: {
            agentId: input.agentId,
            conversationId: input.conversationId,
            home: input.home,
            generation: input.generation,
          },
          claim: input.claim,
          currentAgentId: () => input.agentId,
          currentConversationId: () => input.conversationId,
        }),
    /**
     * The MCP and hooks words. They read and replace the same two settings
     * groups the settings page mounts -- the list and the layer -- under this
     * pane's claim and generation, so no second read of either configuration
     * exists in this shell. A hooks save asks the page's own native question
     * before anything is stored.
     */
    input.bridge === null || agentId === null || conversationId === null || generation === null
      ? undefined
      : buildSettingsMcpHooksCommandSection({
          bridge: input.bridge,
          binding: { agentId, conversationId, generation },
          claim: input.claim,
        }),
    /**
     * The two memory-store words (`/memory memfs …`, `/memory remote …`). They
     * drive the same lifecycle wire the memory page mounts -- the page's own
     * transport, its own answer decoder and its own receipts -- under this pane's
     * claim, so the store has one route in this shell and not two. A write asks
     * the window's native question first, in the page's own words; a bare word is
     * answered with its usage line and sends nothing.
     */
    input.bridge === null || agentId === null || conversationId === null
      ? undefined
      : buildMemoryStoreCommandSection({
          bridge: input.bridge,
          binding: { agentId, conversationId },
          claim: input.claim,
        }),
    /**
     * The sleep-time reflection record (`/memory config`). It reads and writes two
     * command-layer capabilities through the pane's own command client, so it
     * needs the bridge and the confirmed pair and nothing else: no claim (the
     * record is per agent, not per page state), no home and no activation.
     */
    input.bridge === null || agentId === null || conversationId === null
      ? undefined
      : buildMemoryConfigCommandSection({
          bridge: input.bridge,
          binding: { agentId, conversationId },
        }),
  );
}
