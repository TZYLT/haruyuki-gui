/**
 * One device frame, projected onto the eight facts a page may draw.
 *
 * The engine's device payload is a settings page wearing a state frame's name:
 * `available_toolsets`, `experiments`, `supported_commands`, `reflection_settings`
 * and friends, thirteen kilobytes of it, none of which a session view needs. A
 * frame that size does not fit one frame of the renderer's channel, so the
 * payload is never forwarded whole. Eight fields survive the projection, and they
 * are the contract's eight, not a convenient subset: renaming one here would
 * break every consumer that reads the contract rather than this file.
 *
 * Two rules decide what happens to a payload that is not what the engine promised:
 *
 * 1. **Nothing is invented.** A nullable field the payload does not name stays
 *    `null`; a count that is not reported is never `0`. On a device panel, `0`
 *    background processes and "the engine did not say" are different facts, and
 *    only one of them is a reason to draw an empty list.
 * 2. **A row that cannot answer is a row, not an exception.** Four of the eight
 *    fields are non-nullable in the contract (the two flags and the two counts),
 *    so there is nothing honest to put there when the payload omits or mistypes
 *    them: the whole row becomes unreadable and says why in a machine code. It
 *    never throws, and one bad payload never clears the last good one.
 *
 * The byte ceiling is enforced here too, because the caller's next step is a
 * frame. Nothing is truncated to make a row fit: an over-long value is dropped
 * like any other unreadable one, and a row that still cannot fit - an identity
 * from a malformed envelope will do it - is refused as oversized rather than
 * handed to a channel that would cut it. A silently halved identity is worse
 * than a visible code.
 */

import type { DeviceEntity } from "@haruyuki/protocol";

import { asRecord } from "../merge/envelope.js";
import type { MergerChange } from "../merge/types.js";
import { createModCatalog, type ModCatalog, type ModTarget } from "./mod-commands.js";
import { createSkillCatalog, type SkillCatalog, type SkillTarget } from "./skill-declarations.js";

/** Most bytes the projected entity may take; the frame budget it has to fit. */
export const DEVICE_VIEW_BYTES = 512;

/** Longest string field kept. A longer one is dropped, not truncated. */
const FIELD_CHAR_LIMIT = 200;

/**
 * Why a payload produced no entity.
 *
 * - `not-a-device-change` - the caller handed in another kind; a misuse, not
 *   malformed data.
 * - `no-agent` - no usable agent identity, so there is no key to file the row
 *   under.
 * - `no-payload` - the change's value is not an object at all.
 * - `missing-fields` - a field the contract cannot express as `null` was absent.
 * - `wrong-type` - such a field was present with the wrong type.
 * - `oversized` - the row would not fit {@link DEVICE_VIEW_BYTES}.
 * - `unreadable` - reading the payload itself failed; a hostile object can throw
 *   from a property access and that must not escape a read path.
 */
export type DeviceProblem =
  | "not-a-device-change"
  | "no-agent"
  | "no-payload"
  | "missing-fields"
  | "wrong-type"
  | "oversized"
  | "unreadable";

/** One payload's outcome: an entity, or the code that explains its absence. */
export type DeviceReading = {
  readonly entity: DeviceEntity | null;
  readonly problem: DeviceProblem | null;
};

/**
 * One applied change: the row reading, plus the agent whose advertisement moved.
 *
 * The id exists for the store, which has to know whether a change it folded also
 * moved a value that is not in the snapshot. The publication rule is "publish
 * once, from `ingest`", and this is the one fact that lets `ingest` report the
 * movement without reading the frame a second time.
 */
export type DeviceApplyReading = DeviceReading & {
  /**
   * The agent whose answer changed, or `null` when it did not.
   *
   * The agent is named because the publication has to reach that agent's
   * subscribers and no one else's; the change's own envelope already names it,
   * and this is where that fact survives the projection.
   */
  readonly advertAgentId: string | null;
  /**
   * The target whose mod declaration moved, or `null` when it did not.
   *
   * The target is a pair, not an agent, because the declaration is filed under
   * the agent and conversation the device snapshot was scoped to. It is reported
   * separately from {@link advertAgentId} because the two readings move
   * independently: a frame can state commands without a usable command list, or
   * the other way around.
   */
  readonly modTarget: ModTarget | null;
  readonly skillTarget: SkillTarget | null;
};

/** A value read off the payload, with the reason when it is not usable. */
type Read<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: "absent" | "type" };

/**
 * Read the engine state out of a change's value.
 *
 * The change's `value` is the engine's frame as the merger received it. In the
 * recorded corpus that is the whole message, with the state nested under its own
 * key; a caller that already unwrapped it passes the state itself and works the
 * same. Reading one level of nesting is the difference between the two shapes,
 * so it is done here rather than demanded of every caller.
 *
 * @param raw the change's value
 * @returns the state record, or `null` when there is none
 */
function payloadOf(raw: unknown): Record<string, unknown> | null {
  const value = asRecord(raw);

  if (value === null) {
    return null;
  }

  return asRecord(value["device_status"]) ?? value;
}

/**
 * The agent this payload belongs to.
 *
 * The envelope's author is preferred because it is the identity the merge layer
 * already resolved; the connection's agent is the fallback. An empty string is
 * the merger's spelling of "the envelope named no connection", so it is treated
 * as absent rather than as an id.
 *
 * @param change the change being projected
 * @returns the id, or `null` when neither field names one
 */
function agentIdOf(change: MergerChange): string | null {
  if (change.authorAgentId !== null && change.authorAgentId !== "") {
    return change.authorAgentId;
  }

  return change.runtimeAgentId === "" ? null : change.runtimeAgentId;
}

/** A required boolean. */
function readFlag(record: Record<string, unknown>, key: string): Read<boolean> {
  const value = record[key];

  if (value === undefined) {
    return { ok: false, reason: "absent" };
  }

  return typeof value === "boolean" ? { ok: true, value } : { ok: false, reason: "type" };
}

/** A required array, reported as its length. */
function readCount(record: Record<string, unknown>, key: string): Read<number> {
  const value = record[key];

  if (value === undefined) {
    return { ok: false, reason: "absent" };
  }

  return Array.isArray(value) ? { ok: true, value: value.length } : { ok: false, reason: "type" };
}

/**
 * An optional string field.
 *
 * Empty, non-string and over-long values all become `null`: the shape has one
 * slot for "no value", and a half-shown path or a truncated toolset id would
 * read as a real value to the page.
 *
 * @param record the payload
 * @param key the engine's field name
 * @returns the value, or `null`
 */
function readText(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];

  if (typeof value !== "string" || value === "" || value.length > FIELD_CHAR_LIMIT) {
    return null;
  }

  return value;
}

/** Which problem a refused required field deserves. */
function problemOf(reason: "absent" | "type"): DeviceProblem {
  return reason === "absent" ? "missing-fields" : "wrong-type";
}

/**
 * Compose the entity and check it against the byte ceiling.
 *
 * @param agentId the row's key
 * @param payload the device state
 * @param loop the agent's loop state, supplied by the caller (see {@link projectDevice})
 * @returns the entity, or the code for a row that would not fit
 */
function compose(
  agentId: string,
  payload: Record<string, unknown>,
  loop: string | null,
): DeviceReading {
  const online = readFlag(payload, "is_online");
  if (!online.ok) {
    return { entity: null, problem: problemOf(online.reason) };
  }

  const processing = readFlag(payload, "is_processing");
  if (!processing.ok) {
    return { entity: null, problem: problemOf(processing.reason) };
  }

  const approvals = readCount(payload, "pending_control_requests");
  if (!approvals.ok) {
    return { entity: null, problem: problemOf(approvals.reason) };
  }

  const processes = readCount(payload, "background_processes");
  if (!processes.ok) {
    return { entity: null, problem: problemOf(processes.reason) };
  }

  // The loop state is not in this payload: it travels as its own change kind,
  // so it cannot be read here without this module folding two kinds together.
  // It arrives as an argument instead, and an absent one stays `null` - "the
  // caller has not seen a loop frame" is a fact, not an empty state.
  const entity: DeviceEntity = {
    agentId,
    view: {
      isOnline: online.value,
      isProcessing: processing.value,
      permissionMode: readText(payload, "current_permission_mode"),
      cwd: readText(payload, "current_working_directory"),
      toolsetPreference: readText(payload, "current_toolset_preference"),
      pendingApprovals: approvals.value,
      backgroundProcesses: processes.value,
      loop,
    },
  };

  if (JSON.stringify(entity).length > DEVICE_VIEW_BYTES) {
    return { entity: null, problem: "oversized" };
  }

  return { entity, problem: null };
}

/**
 * Normalize a loop state handed in by the display assembly.
 *
 * The merge layer keeps every loop state verbatim and never collapses them, so
 * this only rejects what is not a state at all: empty strings and non-strings
 * become `null` rather than being shown as a value.
 *
 * @param loop whatever the caller observed
 * @returns the state, or `null` when the caller has none
 */
export function readLoop(loop: unknown): string | null {
  return typeof loop === "string" && loop !== "" ? loop : null;
}

/**
 * The one fact of the engine's command advertisement a session page may draw.
 *
 * The device payload lists every command the runtime offers, a list that grows
 * with the engine's own settings and mods and that belongs to the connection
 * which sent it, not to the conversation a page is showing. What a page needs to
 * decide "may I offer reload?" is one normalized answer, so that is the only
 * thing projected:
 *
 * - `unknown` - no usable advertisement has been read on the current
 *   connection: before the first device frame, and after a connection boundary
 *   withdrew the last one. A page hides reload rather than guessing.
 * - `supported` - the runtime listed `reload` in `supported_commands`.
 * - `unsupported` - the runtime listed its commands explicitly and `reload` was
 *   not one of them; the empty list is the clearest case, not the only one.
 */
export type ReloadAvailability = "unknown" | "supported" | "unsupported";

/** One normalized reading, scoped to the agent whose device row carried it. */
export type ReloadAvailabilityUpdate = {
  /** The agent the device row was filed under. */
  readonly agentId: string;
  /** The normalized answer; never carries the engine's list. */
  readonly availability: ReloadAvailability;
  /**
   * Which connection generation the reading belongs to.
   *
   * A listener compares it with {@link ReloadAdvertisement.generation} to tell a
   * reading taken before a connection boundary from one taken after it.
   */
  readonly generation: number;
};

/**
 * The subscribable contact for reload availability.
 *
 * It exists for the shell side of the answer: the menu that decides whether to
 * offer reload, and the check before a submit, each need one question per agent.
 * The session snapshot has no slot for the fact - putting it on
 * {@link DeviceEntity} would have put the engine's advertisement into the
 * session contract - so the core also exposes it as the internal selector
 * `view.reloadAvailability`, which is what a subscription uses to hear about a
 * change. This contact stays the direct, synchronous read; the store feeds both
 * from the same `state.device` change every other device fact comes from.
 *
 * Nothing here throws: a listener that fails is one listener's problem, and the
 * store is a socket callback path.
 */
export interface ReloadAdvertisement {
  /**
   * The current answer for one agent.
   *
   * @param agentId the agent whose runtime was asked
   * @returns `unknown` until a usable frame for that agent has been read
   */
  availabilityOf(agentId: string): ReloadAvailability;

  /** Command ids from the current agent connection, or null before it advertised. */
  commandsOf(agentId: string): readonly string[] | null;

  /**
   * Watch one agent's answer; the current value is delivered immediately.
   *
   * The immediate call is what lets a page that mounts after the advertisement
   * arrived draw the right menu on its first render, instead of waiting for the
   * next device frame.
   *
   * @param agentId the agent to watch
   * @param listener called with the current value now, then on every change
   * @returns an idempotent unsubscribe
   */
  subscribe(agentId: string, listener: (update: ReloadAvailabilityUpdate) => void): () => void;

  /**
   * Withdraw one agent's advertisement: its connection ended.
   *
   * The narrow half of {@link rebind}: one agent socket closing says nothing
   * about the other runtimes in the session, so only that agent's answer is
   * withdrawn and the generation does not move. A caller that cannot name the
   * closed agent, or that saw the whole engine go away, uses `rebind` instead.
   *
   * The call is synchronous and publishes through the owner's one publication
   * path: a live subscription is answered before this returns, so a page cannot
   * keep offering a command whose connection just went away. Withdrawing a
   * reload answer that is already `unknown` normally costs no frame; the one
   * exception is a mod declaration filed under the same agent, which this call
   * also withdraws and whose movement still has to be published.
   *
   * @param agentId the agent whose link ended
   */
  withdraw(agentId: string): void;

  /**
   * Withdraw every advertisement: a connection boundary has been crossed.
   *
   * The next device frame on the new connection re-confirms the answer. Nothing
   * observed before the boundary is allowed to keep a command visible after it,
   * because the engine that advertised it is not the engine now being asked.
   * The mod declarations cross the same boundary: they were statements about the
   * link that just ended.
   */
  rebind(): void;

  /** How many connection boundaries this projection has crossed. */
  readonly generation: number;
}

/** One advertisement read off a device change, before it is folded. */
export type ReloadAdvertReading = {
  readonly agentId: string;
  readonly availability: ReloadAvailability;
};

/**
 * The command id whose availability is projected.
 *
 * The engine spells command ids itself, and this one is the recorded spelling of
 * the reload command. A near miss (`Reload`, `reload `) is not that id, so the
 * match is exact: a page that offered it on a guess would send a command the
 * runtime never listed.
 */
const RELOAD_COMMAND = "reload";

/**
 * Read the advertisement out of one device change.
 *
 * Independent of the row: a frame whose unrelated status fields are unusable
 * still carries a usable command list, and a frame without the list still folds
 * into a row. The two readings answer different questions and neither is
 * invented from the other.
 *
 * A missing or malformed list is not an advertisement, so the caller keeps the
 * last good answer: "the engine did not say this time" is not "the engine said
 * it offers nothing". A list that names any non-string is refused whole, because
 * a mixed list means this frame is not the shape the recorder shows and picking
 * the strings out of it would be guessing which half to trust.
 *
 * @param change the change being read
 * @returns the reading, or `null` when the change carries no usable list
 */
function readCommandAdvert(
  change: MergerChange,
): { agentId: string; commands: readonly string[] } | null {
  if (change.kind !== "state.device") {
    return null;
  }

  try {
    const agentId = agentIdOf(change);

    if (agentId === null) {
      return null;
    }

    const payload = payloadOf(change.value);

    if (payload === null) {
      return null;
    }

    const commands = payload["supported_commands"];

    if (!Array.isArray(commands)) {
      return null;
    }

    for (const command of commands) {
      if (typeof command !== "string") {
        return null;
      }
    }

    return { agentId, commands: Object.freeze([...new Set<string>(commands)]) };
  } catch {
    // Same standing as the row projection: a proxy or a throwing getter costs
    // one advertisement, never the socket callback.
    return null;
  }
}

export function readReloadAdvert(change: MergerChange): ReloadAdvertReading | null {
  const reading = readCommandAdvert(change);
  if (reading === null) return null;
  return { agentId: reading.agentId, availability: reloadAvailability(reading.commands) };
}

function reloadAvailability(commands: readonly string[]): ReloadAvailability {
  return commands.includes(RELOAD_COMMAND) ? "supported" : "unsupported";
}

/**
 * The connection-scoped readings the advertisement's lifecycle also governs.
 *
 * A device frame feeds more than the `supported_commands` answer: the mod
 * declaration list is scoped to the same link and has to end with it. The
 * reload contact is already the object every existing caller reaches for a
 * connection boundary (the store rebases through it, both shells withdraw one
 * agent through it), so the catalog follows the same calls rather than growing a
 * second surface that a caller could forget. Each hook reports whether the other
 * reading moved, so one boundary still costs one publication.
 */
type AdvertisementLifecycle = {
  /** One agent's link ended; answers whether its mod declarations moved. */
  readonly onAgentWithdrawn?: (agentId: string) => boolean;
  /** A whole-connection boundary was crossed; answers which agents had mods. */
  readonly onBoundary?: () => readonly string[];
};

/**
 * Build the contact the store hands out, plus the fold's private write path.
 *
 * @param connection the projector's connection generation, shared so every
 *   connection-scoped reading stamps the same boundary
 * @param onWithdrawn called synchronously after one or more answers were
 *   withdrawn; the owner uses it to publish the movement through its one
 *   publication path, so a withdrawal needs no second notification route.
 * @param lifecycle the other readings a withdrawal or a boundary must also clear
 */
function createReloadAdvertisement(
  connection: { value: number },
  onWithdrawn?: (agentIds: readonly string[]) => void,
  lifecycle?: AdvertisementLifecycle,
): {
  readonly advert: ReloadAdvertisement;
  /** Record one reading; answers whether it changed the held answer. */
  observe(agentId: string, commands: readonly string[]): boolean;
} {
  const held = new Map<string, readonly string[]>();
  const availabilityOf = (agentId: string): ReloadAvailability => {
    const commands = held.get(agentId);
    return commands === undefined ? "unknown" : reloadAvailability(commands);
  };
  const listeners = new Map<string, Set<(update: ReloadAvailabilityUpdate) => void>>();

  /** Tell one agent's listeners; each call is isolated from the others. */
  const emit = (agentId: string): void => {
    const watchers = listeners.get(agentId);

    if (watchers === undefined || watchers.size === 0) {
      return;
    }

    const update: ReloadAvailabilityUpdate = Object.freeze({
      agentId,
      availability: availabilityOf(agentId),
      generation: connection.value,
    });

    for (const listener of watchers) {
      try {
        listener(update);
      } catch {
        // A listener that fails must not take the store's ingest path with it.
      }
    }
  };

  return {
    observe(agentId, commands) {
      const previous = held.get(agentId);
      if (
        previous?.length === commands.length &&
        previous.every((id, index) => id === commands[index])
      ) {
        // The engine repeats its whole snapshot on every status frame; a list
        // that says the same thing is not a change, and a menu that re-rendered
        // on it would flicker at frame rate.
        return false;
      }

      const priorAvailability = availabilityOf(agentId);
      held.set(agentId, commands);
      if (priorAvailability !== availabilityOf(agentId)) emit(agentId);

      return true;
    },

    advert: {
      get generation(): number {
        return connection.value;
      },

      availabilityOf,
      commandsOf: (agentId) => held.get(agentId) ?? null,

      subscribe(agentId, listener) {
        let watchers = listeners.get(agentId);

        if (watchers === undefined) {
          watchers = new Set();
          listeners.set(agentId, watchers);
        }

        watchers.add(listener);

        // Answer immediately, like the subscription table does: a page that
        // mounts after the frame must not start blank.
        const current: ReloadAvailabilityUpdate = Object.freeze({
          agentId,
          availability: availabilityOf(agentId),
          generation: connection.value,
        });

        try {
          listener(current);
        } catch {
          // The subscription is still registered; the caller's error is its own.
        }

        return () => {
          const currentWatchers = listeners.get(agentId);

          if (currentWatchers === undefined) {
            return;
          }

          currentWatchers.delete(listener);

          if (currentWatchers.size === 0) {
            listeners.delete(agentId);
          }
        };
      },

      withdraw(agentId: string): void {
        // The lifecycle runs first and unconditionally: a link ending is the
        // fact being reported, not this contact's own answer moving.
        const modsMoved = lifecycle?.onAgentWithdrawn?.(agentId) === true;

        if (!held.has(agentId)) {
          // Already unknown: there is no answer to withdraw and no reason to
          // wake a listener that would be told the value it already has. The
          // other connection-scoped reading may still have moved, and moving it
          // without publishing would leave a surface showing withdrawn commands.
          if (modsMoved) {
            onWithdrawn?.([agentId]);
          }

          return;
        }

        held.delete(agentId);
        emit(agentId);

        // The owner publishes from here, synchronously: the answer a selector
        // reads moved, and a live subscription has to hear it before this
        // returns. Nothing is published when no reading moved.
        onWithdrawn?.([agentId]);
      },

      rebind(): void {
        connection.value += 1;

        // Only the agents holding an answer see a change; an agent that was
        // already `unknown` stays `unknown`, which is the value a listener of it
        // already has.
        const stale = [...held.keys()];
        held.clear();

        for (const agentId of stale) {
          emit(agentId);
        }

        // The mod declarations are scoped to the link that just ended, so they
        // cross the same boundary. Reporting them together keeps one connection
        // boundary at one publication rather than two.
        const modAgents = lifecycle?.onBoundary?.() ?? [];
        const moved = [...new Set([...stale, ...modAgents])];

        if (moved.length > 0) {
          // One call for the whole batch: the owner carries every withdrawal in
          // one publication, so a connection boundary costs one revision rather
          // than one per agent. A repeated call has nothing left to report.
          onWithdrawn?.(moved);
        }
      },
    },
  };
}

/**
 * Project one change onto a device entity.
 *
 * Total: every input answers, nothing throws, and a non-device change is refused
 * by code rather than by exception.
 *
 * The device payload carries no removal delta, unlike the queue payload: it is a
 * whole snapshot of what is true now, and the contract's entity has no slot for
 * departed entries. Nothing is left stranded by not applying one, so none is
 * looked for.
 *
 * @param change the change to project
 * @param loop the agent's loop state if the caller has one; `null` when not
 * @returns the entity, or the code explaining why there is none
 */
export function projectDevice(change: MergerChange, loop: string | null = null): DeviceReading {
  if (change.kind !== "state.device") {
    return { entity: null, problem: "not-a-device-change" };
  }

  try {
    const agentId = agentIdOf(change);

    if (agentId === null) {
      return { entity: null, problem: "no-agent" };
    }

    const payload = payloadOf(change.value);

    if (payload === null) {
      return { entity: null, problem: "no-payload" };
    }

    return compose(agentId, payload, loop);
  } catch {
    // A payload can be a proxy, a throwing getter or a revoked object. The
    // caller is a socket callback: costing one row is the acceptable failure,
    // and the next frame still flows.
    return { entity: null, problem: "unreadable" };
  }
}

/**
 * What the projector has seen so far.
 *
 * Every applied change counts exactly once, and the refusal reasons stay apart
 * because a page maps each one to its own readable code: "the engine sent no
 * such field" and "the engine sent it as the wrong type" are different repairs,
 * and rolling them into one `unreadable` count would make the diagnostic say
 * less than the reading already knows.
 */
export type DeviceProjectionStats = {
  /** Rows that produced an entity. */
  readonly readable: number;
  /** Rows refused because a required field was absent. */
  readonly missingFields: number;
  /** Rows refused because a required field had the wrong type. */
  readonly wrongType: number;
  /** Rows refused because they would not fit one frame. */
  readonly oversized: number;
  /** Rows refused for every other reason: no payload, no identity, unreadable. */
  readonly unreadable: number;
};

/** Folds a stream of changes into the latest device row, plus counts. */
export interface DeviceProjector {
  /** The most recent readable entity, or `null` before any; a bad row never clears it. */
  readonly latest: DeviceEntity | null;
  readonly stats: DeviceProjectionStats;
  /**
   * The command availability the same frames advertise.
   *
   * Kept beside the row rather than inside it: the row is the contract's eight
   * fields, and the advertisement is a connection fact the contract has no slot
   * for. It is fed from the same change, so nothing has to be subscribed twice.
   */
  readonly reload: ReloadAdvertisement;
  /**
   * The mod command declarations the same frames state, per target.
   *
   * Kept beside the row for the same reason as the advertisement: a declaration
   * list is a connection fact, not one of the contract's eight fields. The
   * catalog is fed from the same change and follows the advertisement's
   * connection boundary, so a caller cannot leave it claiming a declaration from
   * a link that has ended.
   */
  readonly mods: ModCatalog;
  readonly skills: SkillCatalog;
  /**
   * Record the agent's loop state.
   *
   * The loop state is observed on its own change kind, by the assembly layer
   * that sees both. Feeding it here keeps this module a single-kind projection:
   * it never reaches into another change to complete this one.
   *
   * @param loop the latest loop state; `null` when the caller has none
   */
  setLoop(loop: string | null): void;
  /**
   * Project one change and record its outcome.
   *
   * @param change the change to project
   * @param receivedOnGeneration the connection generation the frame arrived on,
   *   when the caller knows it; a mod reading stamped older than the projector's
   *   generation is refused rather than folded. Without the stamp the caller is
   *   saying it cannot distinguish a late frame from a current one, and the mod
   *   reading is taken as current.
   * @returns the reading {@link projectDevice} would give, plus the connection
   *   readings the change moved
   */
  apply(change: MergerChange, receivedOnGeneration?: number): DeviceApplyReading;
}

/** What a projector is configured with. */
export interface DeviceProjectorOptions {
  /**
   * Called after one or more answers were withdrawn, so the owner can publish
   * the movement through its one publication path.
   *
   * Withdrawal is the only way an answer moves without a device frame, and the
   * owner cannot learn about it from the stream; reporting it here is what keeps
   * one publication route instead of a second notification channel.
   */
  readonly onWithdrawn?: (agentIds: readonly string[]) => void;
  /**
   * The command surface's own name test, injected here for the catalog.
   *
   * The reserved-name table belongs to the command tree, not to this package:
   * discovery must not import a page module to learn which words are built in.
   * A name the predicate owns is reported in the snapshot's `blocked` list
   * instead of its `commands`, so the completion path cannot offer a mod under a
   * name the application already owns while the surface can still explain it.
   */
  readonly isReservedCommandName?: (id: string) => boolean;
}

/**
 * Build a projector.
 *
 * The state is the latest row only. A device frame is a full snapshot of what is
 * true now, so folding older frames on top of it would resurrect values the
 * engine has already replaced; that is also why feeding every frame and feeding
 * only the last one land on the same row.
 *
 * The loop state is remembered across frames and applied to each row, so a row
 * projected after `setLoop` carries it whether or not the device frame itself
 * mentioned it. Calling `setLoop` again does not rewrite the row already handed
 * out; it applies to the next `apply`, which is what keeps the published value
 * as immutable as the contract says.
 *
 * @returns a projector over consecutive device changes
 */
export function createDeviceProjector(options: DeviceProjectorOptions = {}): DeviceProjector {
  let latest: DeviceEntity | null = null;
  let loop: string | null = null;

  // One boundary counter for every connection-scoped reading. The advertisement
  // stamps its updates with it and the mod catalog reads it, so a page cannot
  // see one reading on the new connection beside another still on the old one.
  const connection = { value: 0 };
  const mods = createModCatalog({
    connection: () => connection.value,
    ...(options.isReservedCommandName === undefined
      ? {}
      : { isReservedName: options.isReservedCommandName }),
  });
  const skills = createSkillCatalog({ connection: () => connection.value });
  const { advert: reload, observe: observeReload } = createReloadAdvertisement(
    connection,
    options.onWithdrawn,
    {
      onAgentWithdrawn: (agentId) => {
        const removedMods = mods.withdrawAgent(agentId);
        const removedSkills = skills.withdrawAgent(agentId);
        return removedMods || removedSkills;
      },
      onBoundary: () => [...new Set([...mods.rebind(), ...skills.rebind()])],
    },
  );
  let readable = 0;
  let missingFields = 0;
  let wrongType = 0;
  let oversized = 0;
  let unreadable = 0;

  return {
    get latest(): DeviceEntity | null {
      return latest;
    },
    get stats(): DeviceProjectionStats {
      return { readable, missingFields, wrongType, oversized, unreadable };
    },
    reload,
    mods: mods.catalog,
    skills: skills.catalog,
    setLoop(next: string | null): void {
      loop = readLoop(next);
    },
    apply(change: MergerChange, receivedOnGeneration?: number): DeviceApplyReading {
      // The advertisement is read before the row because the two outcomes are
      // independent: a row refused for an unrelated field must not throw away a
      // command list the engine did state, and a row that lands does not make a
      // missing list mean "nothing is offered".
      const current =
        receivedOnGeneration === undefined || receivedOnGeneration === connection.value;
      const advert = current ? readCommandAdvert(change) : null;
      let advertAgentId: string | null = null;

      if (advert !== null && observeReload(advert.agentId, advert.commands)) {
        advertAgentId = advert.agentId;
      }

      // The declaration list has the same standing as the advertisement: it is
      // read from the frame whether or not the row survives the projection, so a
      // malformed status field cannot hide commands the runtime did state.
      const modTarget = mods.observe(change, receivedOnGeneration);
      const skillTarget = skills.observe(change, receivedOnGeneration);

      const reading = projectDevice(change, loop);

      if (reading.entity !== null) {
        latest = reading.entity;
        readable += 1;

        return { ...reading, advertAgentId, modTarget, skillTarget };
      }

      switch (reading.problem) {
        case "missing-fields":
          missingFields += 1;
          break;
        case "wrong-type":
          wrongType += 1;
          break;
        case "oversized":
          oversized += 1;
          break;
        default:
          unreadable += 1;
          break;
      }

      return { ...reading, advertAgentId, modTarget, skillTarget };
    },
  };
}

/**
 * The mod discovery vocabulary, re-exported where the projector is imported.
 *
 * A caller that constructs a projector already holds this module's seam; making
 * it import a second file for the reading types would split one contract across
 * two imports for no gain.
 */
export type {
  ModBlockedCommand,
  ModCatalog,
  ModCatalogSnapshot,
  ModCommand,
  ModCommandBlockReason,
  ModDeclaration,
  ModTarget,
} from "./mod-commands.js";
