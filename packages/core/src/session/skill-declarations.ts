/**
 * The skills a runtime states its current agent can use, read off its device
 * snapshot and withdrawn with the link that stated them.
 *
 * A skill declaration is not a device fact the page contract can hold:
 * `DeviceEntity.view` is the eight agreed fields, while this list belongs to one
 * runtime and one target, changes when skills are added or removed on disk, and
 * must vanish the moment the connection that advertised it ends. It is kept
 * beside the row -- the same place the reload advertisement and the mod command
 * catalog live -- and read through the catalog contact below.
 *
 * Two rules make the reading trustworthy, and they are the *whole-snapshot*
 * rules next door rather than the narrower advertisement's:
 *
 * 1. **A device frame is a whole snapshot, so an absent field is a zero.** The
 *    pinned runtime fills `current_available_skills` on every scoped status
 *    frame (an empty list when nothing is available), so a frame that does not
 *    name the field is a runtime that states none -- not a runtime that merely
 *    said nothing this time. The `supported_commands` list is the narrow
 *    advertisement whose absence means "not restated"; the two rules are not
 *    interchangeable and are implemented apart.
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
 * What the list is not
 *   A claim that a skill will load, run, or still be on disk when a turn starts.
 *   The runtime filters the list it publishes (a skill marked as hidden from
 *   model invocation is not in it), so an empty list means "this runtime stated
 *   none", never "this agent has no skills installed". A surface that words the
 *   empty case must keep that difference.
 */

import { asRecord } from "../merge/envelope.js";
import type { MergerChange } from "../merge/types.js";

/**
 * The target a declaration belongs to.
 *
 * The runtime scopes its device snapshot by both identities, so a reading is
 * filed under the pair. Keying by the agent alone would let one conversation's
 * frame stand in for another's: the engine happens to build the list from the
 * same skill directories for every conversation of an agent, but a reader that
 * relied on that would be encoding an implementation detail as a scope.
 */
export type SkillTarget = {
  readonly agentId: string;
  readonly conversationId: string;
};

/** The four places the runtime discovers skills. */
export const SKILL_SOURCES = ["bundled", "global", "agent", "project"] as const;

/** One discovery source, as the wire spells it. */
export type SkillSource = (typeof SKILL_SOURCES)[number];

/** Whether a wire string is one of the four sources. */
export function isSkillSource(value: unknown): value is SkillSource {
  return typeof value === "string" && (SKILL_SOURCES as readonly string[]).includes(value);
}

/** One skill as the runtime declared it, normalized for display. */
export type AvailableSkill = {
  /** The runtime's stable identifier, without a leading slash. May contain `/`. */
  readonly id: string;
  /** The display name; the runtime derives one when the file does not name it. */
  readonly name: string;
  /**
   * What the skill does, as the runtime rendered it.
   *
   * A description longer than the display budget is cut, never invented; an
   * empty string means the frame carried no usable text and the row stands on
   * its name alone.
   */
  readonly description: string;
  /** Where the skill was found, when the frame named one of the four sources. */
  readonly source: SkillSource | null;
  /** The file the runtime loaded, when the frame carried a usable path. */
  readonly path: string | null;
};

/** One target's announcement, frozen. */
export type SkillCatalogSnapshot = {
  readonly target: SkillTarget;
  /** The connection generation the snapshot was stated on. */
  readonly connection: number;
  /**
   * The declarations the runtime stated, in its own order.
   *
   * A repeated id keeps its first position and the later declaration's value,
   * which is the runtime's own discovery order; the ids that were stated more
   * than once are listed separately so the overwrite is explainable.
   */
  readonly skills: readonly AvailableSkill[];
  /** Ids the snapshot declared more than once. */
  readonly repeated: readonly string[];
};

/**
 * What one device change says about a target's skills.
 *
 * `omitted` and `malformed` are kept apart because a whole snapshot's silence
 * is a statement while a broken field is not: the first clears, the second
 * leaves the last good reading standing.
 */
export type SkillDeclaration =
  | {
      readonly target: SkillTarget;
      readonly state: "declared";
      readonly skills: readonly AvailableSkill[];
      readonly repeated: readonly string[];
    }
  | {
      readonly target: SkillTarget;
      readonly state: "omitted";
    }
  | {
      readonly target: SkillTarget;
      readonly state: "malformed";
    };

/**
 * The read contact handed to the page.
 *
 * `snapshotOf` answers `null` for "this connection has not stated anything for
 * the target yet" and an empty `skills` array for "it stated that there are
 * none". A page that draws both the same way cannot tell a runtime that is
 * still connecting from one whose agent has no skills to offer.
 */
export interface SkillCatalog {
  /** How many connection boundaries this catalog has crossed. */
  readonly connection: number;

  /**
   * The current snapshot for one target, or `null` before the first statement.
   *
   * @param agentId the agent whose runtime was asked
   * @param conversationId the conversation the device frame was scoped to
   */
  snapshotOf(agentId: string, conversationId: string): SkillCatalogSnapshot | null;

  /**
   * Watch one target; the current snapshot (or `null`) is delivered immediately.
   *
   * The immediate call is what lets a surface that mounts after the frame draw
   * the right list on its first render.
   *
   * @param target the agent and conversation to watch
   * @param listener called with the current snapshot now, then on every change
   * @returns an idempotent unsubscribe
   */
  subscribe(
    target: SkillTarget,
    listener: (snapshot: SkillCatalogSnapshot | null) => void,
  ): () => void;
}

/** What a catalog fold needs from its owner. */
export type SkillCatalogOptions = {
  /** The projector's connection generation; read on every observation. */
  readonly connection: () => number;
};

/**
 * The fold itself: the read contact plus the writes the projector performs.
 *
 * `observe` is the only writer a device frame reaches. The withdrawal methods
 * exist because the catalog is also a link-scoped fact: a closed agent link and
 * a whole-engine boundary each have to clear it without waiting for a frame
 * that may never come.
 */
export type SkillCatalogFold = {
  readonly catalog: SkillCatalog;
  /**
   * Read one change and fold it.
   *
   * @param change the change being projected
   * @param receivedOnGeneration the connection the frame arrived on, when the
   *   caller knows it; a stale stamp is refused
   * @returns the target whose reading moved, or `null`
   */
  observe(change: MergerChange, receivedOnGeneration?: number): SkillTarget | null;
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

/** Longest id or name kept; a longer one is a declaration this reader cannot show. */
const NAME_CHAR_LIMIT = 200;

/**
 * Longest description kept.
 *
 * The runtime can carry a whole usage paragraph here, and this projection is
 * read in a composer receipt; a longer description is cut rather than dropped,
 * because the row's identity is its name and a cut sentence still says what the
 * skill is for.
 */
const DESCRIPTION_CHAR_LIMIT = 500;

/** Longest path kept; a longer one is not a file path this reader can show. */
const PATH_CHAR_LIMIT = 1024;

/** Most entries one snapshot may contribute; the rest are ignored. */
const LIST_LIMIT = 200;

/** The signature of a reading with no declarations, for change detection. */
const EMPTY_SIGNATURE = JSON.stringify([[], []]);

/** A string this reader can use as a declaration's identity, or `null`. */
function readName(value: unknown): string | null {
  if (typeof value !== "string" || value === "" || value.length > NAME_CHAR_LIMIT) {
    return null;
  }

  // Leading or trailing whitespace makes an id no other frame will match, and a
  // control character is not displayable text. Both are refusals, not cleanups:
  // silently trimming an id would let this reader answer for a skill the
  // runtime named differently.
  if (value.trim() !== value) {
    return null;
  }

  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;

    if (code < 0x20 || code === 0x7f) {
      return null;
    }
  }

  return value;
}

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
 * The identity fields decide whether the declaration exists: without an id and
 * a name there is no row to show, and a row this reader could not name must not
 * appear. The description, source and path are display facts -- a broken one is
 * dropped while the skill stays, because none of them is what the skill is.
 *
 * @param raw one element of the snapshot's list
 * @returns the normalized declaration, or `null`
 */
function readSkill(raw: unknown): AvailableSkill | null {
  const record = asRecord(raw);

  if (record === null) {
    return null;
  }

  const id = readName(record["id"]);
  const name = readName(record["name"]);

  if (id === null || name === null) {
    return null;
  }

  const rawDescription = record["description"];
  const description =
    typeof rawDescription === "string"
      ? rawDescription.trim().slice(0, DESCRIPTION_CHAR_LIMIT)
      : "";

  const rawPath = record["path"];
  const path =
    typeof rawPath === "string" && rawPath !== "" && rawPath.length <= PATH_CHAR_LIMIT
      ? rawPath
      : null;

  const rawSource = record["source"];
  const source = isSkillSource(rawSource) ? rawSource : null;

  return Object.freeze({ id, name, description, source, path });
}

/**
 * Normalize one snapshot's list.
 *
 * Malformed items are ignored one at a time, never the whole list: the list is
 * the runtime's statement, and one unreadable element does not revoke the
 * others. A repeated id keeps the later declaration's value and the id's first
 * position, mirroring a discovery map where a later source replaces an earlier
 * one without moving the entry.
 *
 * @param raw the snapshot's `current_available_skills`
 * @returns the declarations and the ids declared more than once
 */
function normalizeDeclarations(raw: readonly unknown[]): {
  readonly skills: readonly AvailableSkill[];
  readonly repeated: readonly string[];
} {
  const byId = new Map<string, AvailableSkill>();
  const repeated: string[] = [];
  let seen = 0;

  for (const item of raw) {
    if (seen >= LIST_LIMIT) {
      break;
    }

    seen += 1;

    const skill = readSkill(item);

    if (skill === null) {
      continue;
    }

    if (byId.has(skill.id) && !repeated.includes(skill.id)) {
      repeated.push(skill.id);
    }

    byId.set(skill.id, skill);
  }

  return {
    skills: Object.freeze([...byId.values()]),
    repeated: Object.freeze(repeated),
  };
}

/**
 * Read what one change says about a target's available skills.
 *
 * Independent of the row: a frame whose unrelated status fields are unusable
 * still names skills, and a frame without a skill list still folds into a row.
 * Neither reading is invented from the other.
 *
 * @param change the change being read
 * @returns the reading, or `null` when the change names no readable target
 */
export function readAvailableSkillDeclarations(change: MergerChange): SkillDeclaration | null {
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

    const target: SkillTarget = Object.freeze({
      agentId,
      conversationId: change.conversationId,
    });

    const raw = payload["current_available_skills"];

    if (raw === undefined) {
      return Object.freeze({ target, state: "omitted" });
    }

    if (!Array.isArray(raw)) {
      return Object.freeze({ target, state: "malformed" });
    }

    const { skills, repeated } = normalizeDeclarations(raw);

    return Object.freeze({ target, state: "declared", skills, repeated });
  } catch {
    // A payload can be a proxy, a throwing getter or a revoked object. The
    // caller is a socket callback: costing one reading is the acceptable
    // failure, and unlike a broken field this is not even a statement about the
    // target, so nothing is cleared.
    return null;
  }
}

/** The signature a snapshot is compared by, for change detection. */
function signatureOf(snapshot: SkillCatalogSnapshot): string {
  return JSON.stringify([
    snapshot.skills.map((skill) => [
      skill.id,
      skill.name,
      skill.description,
      skill.source,
      skill.path,
    ]),
    snapshot.repeated,
  ]);
}

/**
 * Build the catalog fold.
 *
 * @param options the connection generation source
 * @returns the read contact and its write path
 */
export function createSkillCatalog(options: SkillCatalogOptions): SkillCatalogFold {
  /** One held reading: the frozen snapshot and the signature it was compared by. */
  type Held = {
    readonly snapshot: SkillCatalogSnapshot;
    readonly signature: string;
  };

  const held = new Map<string, Held>();
  const listeners = new Map<string, Set<(snapshot: SkillCatalogSnapshot | null) => void>>();

  const keyOf = (agentId: string, conversationId: string): string =>
    `${agentId}\u0000${conversationId}`;

  const heldAt = (key: string): SkillCatalogSnapshot | null => held.get(key)?.snapshot ?? null;

  const emit = (key: string, snapshot: SkillCatalogSnapshot | null): void => {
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
    target: SkillTarget,
    skills: readonly AvailableSkill[],
    repeated: readonly string[],
  ): SkillCatalogSnapshot =>
    Object.freeze({
      target,
      connection: options.connection(),
      skills: Object.freeze([...skills]),
      repeated: Object.freeze([...repeated]),
    });

  const observe = (change: MergerChange, receivedOnGeneration?: number): SkillTarget | null => {
    if (receivedOnGeneration !== undefined && receivedOnGeneration !== options.connection()) {
      // A frame from a connection that already ended. Folding it would let the
      // old link's declaration reappear after the boundary withdrew it.
      return null;
    }

    const reading = readAvailableSkillDeclarations(change);

    if (reading === null || reading.state === "malformed") {
      return null;
    }

    const { target } = reading;
    const key = keyOf(target.agentId, target.conversationId);
    const snapshot =
      reading.state === "declared"
        ? compose(target, reading.skills, reading.repeated)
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

  const catalog: SkillCatalog = {
    get connection(): number {
      return options.connection();
    },

    snapshotOf(agentId: string, conversationId: string): SkillCatalogSnapshot | null {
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
