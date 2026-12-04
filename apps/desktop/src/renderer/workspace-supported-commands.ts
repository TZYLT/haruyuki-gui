/**
 * The window's reading of the remote commands one runtime advertised for one
 * agent.
 *
 * Why this is a projection of the real selector
 *   The advertisement arrives on the device frames and the session store folds it
 *   into `view.supportedCommands`, scoped to one agent. That selector is the only
 *   source this module reads. A list folded here from raw frames would be a second
 *   answer to "what did this runtime state", and the two would disagree the first
 *   time a reload moved one of them. So this module submits the same
 *   `session.subscribe` a page submits and republishes what the selector answered.
 *
 * Why the reading is per agent and not per conversation
 *   The advertisement belongs to the connection behind an agent, not to one
 *   conversation that agent owns: the same list answers every conversation of the
 *   agent, and the selector is scoped by the agent for that reason. The reading is
 *   therefore keyed by the agent alone, and a pane that switches agent withdraws
 *   the answer and asks for the new one.
 *
 * The three answers a reader must tell apart
 *   `unstated` is "nothing has been stated for this agent yet"; `declared` is the
 *   runtime's own list; `unreadable` is a value that cannot be read at all. They
 *   are kept apart because a surface that drew them the same way would tell a
 *   reader the runtime supports no command when it may simply not have answered --
 *   and an empty `declared` list is the runtime's own "supports none", which only
 *   the runtime's own empty array means.
 *
 * What this module deliberately does not own
 *   No command table, no channel literal for a command, no retry, no timer and no
 *   second copy of the advertisement. A frame for another instance, another
 *   selector, an older revision or another agent is ignored, and a broken value is
 *   not a withdrawal: the last good reading stands.
 */

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import type { MaintenanceCommandDeclaration } from "./workspace-maintenance-commands.js";

/** The selector this module subscribes to, as the protocol spells it. */
const SUPPORTED_COMMANDS_SELECTOR = "view.supportedCommands";

/** Which of the three readings one agent is in. */
export type SupportedCommandsPhase = "unstated" | "declared" | "unreadable";

/** One agent's projection: what the runtime stated, or what is known instead. */
export interface SupportedCommandsReading {
  /** Which of the three readings this is. */
  readonly phase: SupportedCommandsPhase;
  /** The agent this reading was filed under, or `null` before one was watched. */
  readonly agentId: string | null;
  /** The advertised ids, in the runtime's own order and spelling. */
  readonly commands: readonly string[];
  /** The highest subscription revision applied, or `-1` before one. */
  readonly revision: number;
  /** Increments whenever the reading changes, for a consumer that compares. */
  readonly generation: number;
}

/** Before anything is known about an agent. */
export const EMPTY_SUPPORTED_COMMANDS: SupportedCommandsReading = Object.freeze({
  phase: "unstated",
  agentId: null,
  commands: Object.freeze([]),
  revision: -1,
  generation: 0,
});

/** The one member of the preload surface this module uses. */
export interface SupportedCommandsBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the window supplies; every member is the shell's own channel. */
export interface WorkspaceSupportedCommandsOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: SupportedCommandsBridge | null;
  /**
   * The instance id this subscription belongs to.
   *
   * The pane's own, not the window's: two panes follow two agents, and one
   * instance answering for both would let one pane's frame overwrite the other's
   * reading.
   */
  readonly instanceId: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle the maintenance wiring holds. */
export interface WorkspaceSupportedCommands {
  /** The current reading. */
  get(): SupportedCommandsReading;
  /** Observe changes; the listener runs after the reading moved. */
  subscribe(listener: () => void): () => void;
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /** Follow one agent; a different agent replaces the subscription and clears. */
  watch(agentId: string | null): void;
  /** Release the subscription and forget the reading. */
  unwatch(): void;
}

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId?: unknown;
  readonly selector?: unknown;
  readonly params?: unknown;
  readonly revision?: unknown;
  readonly epoch?: unknown;
  readonly value?: unknown;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextRequest = 0;

/** @returns a fresh id for one request frame */
function nextRequestId(): string {
  nextRequest += 1;

  return `supported-commands-${String(nextRequest)}`;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Build the frame text for one subscribe/unsubscribe pair.
 *
 * `seq` is zero, as it is for every renderer-originated control frame: numbering
 * what a renderer sends would collide with the numbers the core issues on the
 * same channel.
 *
 * @param type the request type
 * @param instanceId the instance the subscription belongs to
 * @param agentId the agent to scope it to, for a subscription
 * @returns the JSON text the main process hands to the wiring
 */
function frameOf(
  type: "session.subscribe" | "session.unsubscribe",
  instanceId: string,
  agentId: string | null,
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: type,
    body: {
      instanceId,
      selector: SUPPORTED_COMMANDS_SELECTOR,
      params: agentId === null ? {} : { agentId },
    },
    reqId: nextRequestId(),
  });
}

/** One selector value, read. */
type CommandsReading =
  | { readonly kind: "none" }
  | { readonly kind: "declared"; readonly commands: readonly string[] }
  | { readonly kind: "unreadable" };

/**
 * Read one selector answer.
 *
 * A `null` value is the runtime's "nothing stated for this agent", which is a
 * fact. A list is the runtime's own advertisement, and an entry that is not a
 * non-blank string makes the whole value unreadable: picking the strings out of
 * a mixed list would present an advertisement nobody stated.
 *
 * @param value whatever the selector answered
 * @returns the reading
 */
function readCommands(value: unknown): CommandsReading {
  if (value === null) return { kind: "none" };

  if (!Array.isArray(value)) return { kind: "unreadable" };

  const commands: string[] = [];

  for (const entry of value) {
    if (typeof entry !== "string" || entry === "") return { kind: "unreadable" };

    commands.push(entry);
  }

  return { kind: "declared", commands };
}

/**
 * Read one projection as the maintenance adapter's declaration.
 *
 * A reading filed under another agent is not this agent's, and an unreadable
 * value proves nothing, so neither is handed on as "the runtime stated none".
 *
 * @param reading the current projection
 * @param agentId the agent the command names
 * @returns the declaration the adapter gates on
 */
export function supportedDeclarationOf(
  reading: SupportedCommandsReading,
  agentId: string,
): MaintenanceCommandDeclaration {
  if (reading.agentId !== agentId) return { kind: "unstated" };

  if (reading.phase === "declared") {
    return { kind: "declared", commands: reading.commands };
  }

  return reading.phase === "unreadable" ? { kind: "unreadable" } : { kind: "unstated" };
}

/**
 * Build the window's supported-command reading.
 *
 * @param options the bridge, the instance id and the log sink
 * @returns the handle the maintenance wiring reads
 */
export function createWorkspaceSupportedCommands(
  options: WorkspaceSupportedCommandsOptions,
): WorkspaceSupportedCommands {
  const log = options.log ?? ((): void => undefined);

  let held: SupportedCommandsReading = EMPTY_SUPPORTED_COMMANDS;
  let watched: string | null = null;
  /** The highest revision applied for the current subscription. */
  let seen = -1;
  /** The highest connection epoch applied, for the same reason across a reconnect. */
  let epoch = -1;

  const listeners = new Set<() => void>();

  /** Publish a new reading, but only when it differs. */
  function commit(next: Omit<SupportedCommandsReading, "generation">): void {
    const sameList =
      held.commands.length === next.commands.length &&
      held.commands.every((command, index) => next.commands[index] === command);

    if (held.phase === next.phase && held.agentId === next.agentId && sameList) return;

    held = { ...next, generation: held.generation + 1 };

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(frame: string): void {
    if (options.bridge === null) {
      log("supportedCommands.noBridge", {});
      return;
    }

    void options.bridge.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => {
      // A subscription that did not leave leaves the reading unstated, and the
      // next agent change re-sends it. Nothing is shown for it: there is nothing
      // to say, and the refusal a command shows already names the missing list.
      log("supportedCommands.submitFailed", {});
    });
  }

  return {
    get(): SupportedCommandsReading {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
      if (watched === null) return;

      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }

      if (!isRecord(parsed) || parsed["t"] !== "session.view") return;

      const body = parsed["body"];

      if (!isRecord(body)) return;

      const view = body as SessionViewBody;

      if (view.selector !== SUPPORTED_COMMANDS_SELECTOR) return;
      if (view.instanceId !== options.instanceId) return;

      const params = isRecord(view.params) ? view.params : null;

      if (params === null || params["agentId"] !== watched) return;

      if (typeof view.revision !== "number") return;

      // A frame from a connection that has since been replaced is not news: the
      // advertisement is a statement about one link, and a link that ended cannot
      // describe the one now open.
      const frameEpoch = typeof view.epoch === "number" ? view.epoch : null;
      /** The epoch this frame belongs to, for frames that do not carry one. */
      const effective = frameEpoch ?? epoch;

      if (frameEpoch !== null && frameEpoch < epoch) return;

      // A revision is only comparable within one subscription, and an agent
      // switch starts a new one; `watch` resets both counters for that reason.
      if (effective === epoch && view.revision < seen) return;

      const reading = readCommands(view.value);

      if (reading.kind === "unreadable") {
        // A broken value is a version skew, not an empty advertisement. The last
        // good reading stands; a window that never had one says it cannot read.
        log("supportedCommands.unreadable", {});

        if (held.phase === "unstated") {
          commit({
            ...EMPTY_SUPPORTED_COMMANDS,
            phase: "unreadable",
            agentId: watched,
          });
        }

        return;
      }

      if (frameEpoch !== null) epoch = frameEpoch;

      seen = view.revision;

      if (reading.kind === "none") {
        commit({
          phase: "unstated",
          agentId: watched,
          commands: [],
          revision: seen,
        });

        return;
      }

      commit({
        phase: "declared",
        agentId: watched,
        commands: reading.commands,
        revision: seen,
      });
    },

    watch(agentId: string | null): void {
      if (watched === agentId) return;

      if (watched !== null) {
        submit(frameOf("session.unsubscribe", options.instanceId, null));
      }

      watched = agentId;
      seen = -1;
      epoch = -1;

      // A different agent's answer starts at the beginning, and its reading
      // starts unstated: a revision and an epoch are only comparable within one
      // subscription, and the previous agent's advertisement is not this one's.
      commit({ phase: "unstated", agentId, commands: [], revision: -1 });

      if (agentId !== null) {
        submit(frameOf("session.subscribe", options.instanceId, agentId));
      }
    },

    unwatch(): void {
      if (watched === null) return;

      watched = null;
      seen = -1;
      epoch = -1;

      // Nothing is being watched, so nothing is known: leaving the last answer
      // standing would keep refusing on a statement about an agent this window
      // no longer follows.
      commit({ phase: "unstated", agentId: null, commands: [], revision: -1 });

      submit(frameOf("session.unsubscribe", options.instanceId, null));
    },
  };
}
