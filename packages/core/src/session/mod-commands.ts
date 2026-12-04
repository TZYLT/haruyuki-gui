/**
 * The slash commands a runtime's loaded mods contribute, read off its device
 * snapshot and withdrawn with the link that stated them.
 *
 * A mod command announcement is not a device fact the page contract can hold:
 * `DeviceEntity.view` is the eight agreed fields, while this list belongs to one
 * runtime and one target, changes when mods load or unload, and must vanish the
 * moment the connection that advertised it ends. It is kept beside the row - the
 * same place the reload advertisement lives - and read through the catalog
 * contact below.
 *
 * Two rules make the reading trustworthy, and both differ from the narrower
 * `supported_commands` advertisement next door:
 *
 * 1. **A device frame is a whole snapshot, so an absent field is a zero.** The
 *    runtime omits `mod_commands` when no mod contributes a command, which makes
 *    "this frame did not name the field" the statement "this target has none".
 *    The `supported_commands` list is instead a narrower advertisement whose
 *    absence means "not stated this time" and must keep the previous answer; the
 *    two rules are not interchangeable and are deliberately implemented apart.
 * 2. **Only the same target may replace or clear a reading.** Another change
 *    kind, another agent's frame, or another conversation's frame says nothing
 *    about this target. A snapshot that is present but not an array is not a
 *    statement of zero either: a broken frame is not a withdrawal, so the last
 *    good declaration stands.
 *
 * A frame may carry the connection generation it was received on. A reading
 * stamped with an older generation is refused rather than folded: a late frame
 * from a link that has already ended must not revive declarations the
 * connection boundary withdrew. The projector's generation counter is the
 * authority; the caller that saw the frame supplies the stamp.
 *
 * Availability is stated narrowly on purpose. A {@link ModCommand} only says
 * the runtime declared the command; it is never a claim that the command will
 * execute, because execution depends on permissions, busy state and the mod's
 * own handler. The reserved name table belongs to the command surface, not to
 * this package, so it is injected at composition as a predicate. A collision is
 * kept out of the candidate list and reported in a separate `blocked` list: the
 * surface's completion path structurally cannot pick it up, while the surface
 * still has the declaration it needs to explain the collision.
 */

import { asRecord } from "../merge/envelope.js";
import type { MergerChange } from "../merge/types.js";

/**
 * The target a declaration belongs to.
 *
 * The runtime scopes its device snapshot by both identities, so a reading is
 * filed under the pair. Keying by the agent alone would let one conversation's
 * frame stand in for another's; the engine happens to build the current mod list
 * from the same registry for every conversation of an agent, but a reader that
 * relied on that would be encoding an implementation detail as a scope.
 */
export type ModTarget = {
  readonly agentId: string;
  readonly conversationId: string;
};

/** One mod command as the runtime declared it, normalized for display. */
export type ModCommand = {
  /** The wire id, without a leading slash. */
  readonly id: string;
  readonly description: string;
  /**
   * The runtime's own argument hint (its `args` field), or `null`.
   *
   * This is usage text, not a parsed schema: the surface shows it beside the
   * name and never derives "which arguments are valid" from it.
   */
  readonly usage: string | null;
};

/** Why a declared command must not be offered. */
export type ModCommandBlockReason = "reserved-name";

/**
 * A declaration whose name the application already owns.
 *
 * Kept out of {@link ModCatalogSnapshot.commands} on purpose: a candidate list
 * that received it by accident would offer a mod under a word whose behavior
 * belongs to the application. The declaration still carries its description so
 * the surface can explain the collision instead of reporting an unknown command.
 */
export type ModBlockedCommand = ModCommand & {
  readonly reason: ModCommandBlockReason;
};

/** One target's announcement, frozen. */
export type ModCatalogSnapshot = {
  readonly target: ModTarget;
  /** The connection generation the snapshot was stated on. */
  readonly connection: number;
  /**
   * Declarations the command surface may consider, in the runtime's order.
   *
   * A repeated id keeps its first position. Reserved-name collisions are not
   * here; they are in {@link blocked} so a candidate merge cannot pick them up.
   */
  readonly commands: readonly ModCommand[];
  /** Declarations the surface must explain rather than offer, in wire order. */
  readonly blocked: readonly ModBlockedCommand[];
  /**
   * Ids the snapshot declared more than once.
   *
   * The engine's registry is a map, so a later declaration replaces an earlier
   * one while keeping the first insertion position; this list makes that
   * overwrite explainable instead of silent.
   */
  readonly repeated: readonly string[];
};

/**
 * What one device change says about a target's mod commands.
 *
 * `omitted` and `malformed` are kept apart because a whole snapshot's silence
 * is a statement while a broken field is not: the first clears, the second
 * leaves the last good reading standing.
 */
export type ModDeclaration =
  | {
      readonly target: ModTarget;
      readonly state: "declared";
      readonly commands: readonly ModCommand[];
      readonly repeated: readonly string[];
    }
  | {
      readonly target: ModTarget;
      readonly state: "omitted";
    }
  | {
      readonly target: ModTarget;
      readonly state: "malformed";
    };

/**
 * The read contact handed to the command surface.
 *
 * `snapshotOf` answers `null` for "this connection has not stated anything for
 * the target yet" and an empty `commands` array for "it stated that there are
 * none". A page that draws both the same way cannot tell a runtime that is still
 * connecting from one that loaded no mods.
 */
export interface ModCatalog {
  /** How many connection boundaries this catalog has crossed. */
  readonly connection: number;

  /**
   * The current snapshot for one target, or `null` before the first statement.
   *
   * @param agentId the agent whose runtime was asked
   * @param conversationId the conversation the device frame was scoped to
   */
  snapshotOf(agentId: string, conversationId: string): ModCatalogSnapshot | null;

  /**
   * Watch one target; the current snapshot (or `null`) is delivered immediately.
   *
   * The immediate call is what lets a surface that mounts after the frame draw
   * the right candidates on its first render.
   *
   * @param target the agent and conversation to watch
   * @param listener called with the current snapshot now, then on every change
   * @returns an idempotent unsubscribe
   */
  subscribe(target: ModTarget, listener: (snapshot: ModCatalogSnapshot | null) => void): () => void;
}

/** What a catalog fold needs from its owner. */
export type ModCatalogOptions = {
  /** The projector's connection generation; read on every observation. */
  readonly connection: () => number;
  /**
   * The command surface's own name test, injected at composition.
   *
   * The table lives wherever the command tree lives; a discovery reader has no
   * business inventing which words are built in, and this package must not
   * depend on that tree. The predicate receives an exact wire id (no leading
   * slash) and answers whether the surface already owns that name.
   */
  readonly isReservedName?: (id: string) => boolean;
};

/**
 * The fold itself: the read contact plus the writes the projector performs.
 *
 * `observe` is the only writer a device frame reaches. The withdrawal methods
 * exist because the catalog is also a link-scoped fact: a closed agent link and
 * a whole-engine boundary each have to clear it without waiting for a frame
 * that may never come.
 */
export type ModCatalogFold = {
  readonly catalog: ModCatalog;
  /**
   * Read one change and fold it.
   *
   * @param change the change being projected
   * @param receivedOnGeneration the connection the frame arrived on, when the
   *   caller knows it; a stale stamp is refused
   * @returns the target whose reading moved, or `null`
   */
  observe(change: MergerChange, receivedOnGeneration?: number): ModTarget | null;
  /**
   * Withdraw every target of one agent: its link ended.
   *
   * @param agentId the agent whose connection closed
   * @returns whether a reading was actually removed
   */
  withdrawAgent(agentId: string): boolean;
  /**
   * Withdraw every target: a connection boundary was crossed.
   *
   * @returns the agents that had a reading, for the owner's one publication
   */
  rebind(): readonly string[];
};

/** Longest id kept; a longer one is a declaration this reader cannot show. */
const ID_CHAR_LIMIT = 100;

/** Longest description or usage hint kept. */
const TEXT_CHAR_LIMIT = 300;

/** Most entries one snapshot may contribute; the rest are ignored. */
const LIST_LIMIT = 100;

/**
 * The engine's own id grammar: a lowercase slug, never slash-prefixed.
 *
 * The runtime validates a mod's registration against this before it can appear
 * in a snapshot, so a frame that carries anything else is not a declaration the
 * command surface could safely offer.
 */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** The signature of a reading with no declarations, for change detection. */
const EMPTY_SIGNATURE = JSON.stringify([[], [], []]);

/** The agent the change belongs to, with the envelope's empty string as absent. */
function agentOf(change: MergerChange): string | null {
  if (change.authorAgentId !== null && change.authorAgentId !== "") {
    return change.authorAgentId;
  }

  return change.runtimeAgentId === "" ? null : change.runtimeAgentId;
}

/**
 * The device state out of a change's value, one nesting level deep.
 *
 * @param value the change's value
 * @returns the state record, or `null` when there is none
 */
function payloadOf(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value);

  if (record === null) {
    return null;
  }

  return asRecord(record["device_status"]) ?? record;
}

/**
 * Read one declaration, or `null` when it is not one.
 *
 * The required fields decide whether the declaration exists. A missing or empty
 * description is not displayable text and is refused rather than shown as a
 * blank row; a malformed optional usage hint is dropped while the command stays,
 * because the hint is not what the command is.
 *
 * @param raw one element of the snapshot's list
 * @returns the normalized declaration, or `null`
 */
function readCommand(raw: unknown): ModCommand | null {
  const record = asRecord(raw);

  if (record === null) {
    return null;
  }

  const id = record["id"];

  if (typeof id !== "string" || id.length > ID_CHAR_LIMIT || !ID_PATTERN.test(id)) {
    return null;
  }

  const description = record["description"];

  if (
    typeof description !== "string" ||
    description.trim() === "" ||
    description.length > TEXT_CHAR_LIMIT
  ) {
    return null;
  }

  const args = record["args"];
  const usage =
    typeof args === "string" && args !== "" && args.length <= TEXT_CHAR_LIMIT ? args : null;

  return Object.freeze({ id, description, usage });
}

/**
 * Normalize one snapshot's list.
 *
 * Malformed items are ignored one at a time, never the whole list: the list is
 * the runtime's statement, and one unreadable element does not revoke the
 * others. A repeated id follows the engine's map: the later declaration wins the
 * value while the id keeps its first position.
 *
 * @param raw the snapshot's `mod_commands`
 * @returns the declarations and the ids declared more than once
 */
function normalizeDeclarations(raw: readonly unknown[]): {
  readonly commands: readonly ModCommand[];
  readonly repeated: readonly string[];
} {
  const byId = new Map<string, ModCommand>();
  const repeated: string[] = [];
  let seen = 0;

  for (const item of raw) {
    if (seen >= LIST_LIMIT) {
      break;
    }

    seen += 1;

    const command = readCommand(item);

    if (command === null) {
      continue;
    }

    if (byId.has(command.id) && !repeated.includes(command.id)) {
      repeated.push(command.id);
    }

    byId.set(command.id, command);
  }

  return {
    commands: Object.freeze([...byId.values()]),
    repeated: Object.freeze(repeated),
  };
}

/**
 * Read what one change says about a target's mod commands.
 *
 * Independent of the row: a frame whose unrelated status fields are unusable
 * still names commands, and a frame without a command list still folds into a
 * row. Neither reading is invented from the other.
 *
 * @param change the change being read
 * @returns the reading, or `null` when the change names no readable target
 */
export function readModDeclarations(change: MergerChange): ModDeclaration | null {
  if (change.kind !== "state.device") {
    return null;
  }

  try {
    const agentId = agentOf(change);

    if (agentId === null) {
      return null;
    }

    const payload = payloadOf(change.value);

    if (payload === null) {
      return null;
    }

    const target: ModTarget = Object.freeze({
      agentId,
      conversationId: change.conversationId,
    });

    const raw = payload["mod_commands"];

    if (raw === undefined) {
      return Object.freeze({ target, state: "omitted" });
    }

    if (!Array.isArray(raw)) {
      return Object.freeze({ target, state: "malformed" });
    }

    const { commands, repeated } = normalizeDeclarations(raw);

    return Object.freeze({ target, state: "declared", commands, repeated });
  } catch {
    // A payload can be a proxy, a throwing getter or a revoked object. The
    // caller is a socket callback: costing one reading is the acceptable
    // failure, and unlike a broken field this is not even a statement about the
    // target, so nothing is cleared.
    return null;
  }
}

/** The signature a snapshot is compared by, for change detection. */
function signatureOf(snapshot: ModCatalogSnapshot): string {
  return JSON.stringify([
    snapshot.commands.map((command) => [command.id, command.description, command.usage]),
    snapshot.blocked.map((command) => [
      command.id,
      command.description,
      command.usage,
      command.reason,
    ]),
    snapshot.repeated,
  ]);
}

/**
 * Build the catalog fold.
 *
 * @param options the connection generation source and the reserved name table
 * @returns the read contact and its write path
 */
export function createModCatalog(options: ModCatalogOptions): ModCatalogFold {
  const isReservedName = (id: string): boolean => {
    try {
      return options.isReservedName?.(id) === true;
    } catch {
      // A surface predicate that throws must not cost the socket callback its
      // reading. Treating the name as free keeps the declaration visible; the
      // surface's own merge still has the final word about candidates.
      return false;
    }
  };

  /** One held reading: the frozen snapshot and the signature it was compared by. */
  type Held = {
    readonly snapshot: ModCatalogSnapshot;
    readonly signature: string;
  };

  const held = new Map<string, Held>();
  const listeners = new Map<string, Set<(snapshot: ModCatalogSnapshot | null) => void>>();

  const keyOf = (agentId: string, conversationId: string): string =>
    `${agentId}\u0000${conversationId}`;

  const heldAt = (key: string): ModCatalogSnapshot | null => held.get(key)?.snapshot ?? null;

  const emit = (key: string, snapshot: ModCatalogSnapshot | null): void => {
    const watchers = listeners.get(key);

    if (watchers === undefined || watchers.size === 0) {
      return;
    }

    for (const listener of watchers) {
      try {
        listener(snapshot);
      } catch {
        // A listener that fails must not take the store's ingest path with it.
      }
    }
  };

  const compose = (
    target: ModTarget,
    commands: readonly ModCommand[],
    repeated: readonly string[],
  ): ModCatalogSnapshot => {
    const free: ModCommand[] = [];
    const blocked: ModBlockedCommand[] = [];

    for (const command of commands) {
      if (isReservedName(command.id)) {
        blocked.push(
          Object.freeze({
            id: command.id,
            description: command.description,
            usage: command.usage,
            reason: "reserved-name",
          }),
        );
      } else {
        free.push(command);
      }
    }

    return Object.freeze({
      target,
      connection: options.connection(),
      commands: Object.freeze(free),
      blocked: Object.freeze(blocked),
      repeated: Object.freeze([...repeated]),
    });
  };

  const observe = (change: MergerChange, receivedOnGeneration?: number): ModTarget | null => {
    if (receivedOnGeneration !== undefined && receivedOnGeneration !== options.connection()) {
      // A frame from a connection that already ended. Folding it would let the
      // old link's declaration reappear after the boundary withdrew it.
      return null;
    }

    const reading = readModDeclarations(change);

    if (reading === null || reading.state === "malformed") {
      return null;
    }

    const { target } = reading;
    const key = keyOf(target.agentId, target.conversationId);
    const snapshot =
      reading.state === "declared"
        ? compose(target, reading.commands, reading.repeated)
        : compose(target, [], []);

    const signature = reading.state === "declared" ? signatureOf(snapshot) : EMPTY_SIGNATURE;
    const previous = held.get(key);

    if (previous !== undefined && previous.signature === signature) {
      // The runtime repeats its whole snapshot on every status frame; a list
      // that says the same thing is not a change.
      return null;
    }

    held.set(key, { snapshot, signature });
    emit(key, snapshot);

    return target;
  };

  const withdrawAgent = (agentId: string): boolean => {
    let moved = false;

    for (const [key, entry] of held) {
      if (entry.snapshot.target.agentId !== agentId) {
        continue;
      }

      held.delete(key);
      emit(key, null);
      moved = true;
    }

    return moved;
  };

  const rebind = (): readonly string[] => {
    const moved: string[] = [];

    for (const [key, entry] of held) {
      held.delete(key);
      emit(key, null);

      if (!moved.includes(entry.snapshot.target.agentId)) {
        moved.push(entry.snapshot.target.agentId);
      }
    }

    return moved;
  };

  const catalog: ModCatalog = {
    get connection(): number {
      return options.connection();
    },

    snapshotOf(agentId: string, conversationId: string): ModCatalogSnapshot | null {
      return heldAt(keyOf(agentId, conversationId));
    },

    subscribe(target, listener) {
      const key = keyOf(target.agentId, target.conversationId);
      let watchers = listeners.get(key);

      if (watchers === undefined) {
        watchers = new Set();
        listeners.set(key, watchers);
      }

      watchers.add(listener);

      try {
        listener(heldAt(key));
      } catch {
        // The subscription is still registered; the caller's error is its own.
      }

      return () => {
        const currentWatchers = listeners.get(key);

        if (currentWatchers === undefined) {
          return;
        }

        currentWatchers.delete(listener);

        if (currentWatchers.size === 0) {
          listeners.delete(key);
        }
      };
    },
  };

  return { catalog, observe, withdrawAgent, rebind };
}
