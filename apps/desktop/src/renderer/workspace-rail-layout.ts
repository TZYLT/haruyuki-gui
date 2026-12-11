/**
 * The workspace rails' card layout, stored in the layout document's `extras` bag.
 *
 * Why the model lives in its own module
 *   The rails are a view over one small document: which cards exist, which side
 *   each sits on, and whether it is collapsed or hidden. The view needs that
 *   model to render, the shell needs it to persist, and the layout document only
 *   knows it as an opaque key. Keeping the shape and its rules here means the
 *   component never parses JSON and the shell never learns the card vocabulary.
 *
 * Why the shape is two ordered arrays and not one array with a `side` field
 *   A card's side and its order are the two facts the rail renders, and the
 *   right rail is empty most of the time. Two arrays make "this side's order" the
 *   array itself, so a move is one splice and an empty rail is an empty array
 *   rather than a filter over a mostly-foreign list. The cost is that a card's
 *   side has to be moved by removing it from one array and inserting it into the
 *   other, which the mutators below are the only code allowed to do.
 *
 * Why reading is strict about the version and tolerant about everything else
 *   A value this build writes is version 1. A value with no version, or with a
 *   version above 1, was written by another build, and rewriting it would delete
 *   whatever that build knew that this one does not. `read` therefore reports it
 *   as read-only instead of returning a layout, and `write` refuses to replace
 *   it: the bytes survive until a person asks for a reset. Inside a version-1
 *   value the opposite rule applies -- unknown ids, unknown fields on a known
 *   card and unknown siblings in `extras` are all kept exactly as they were,
 *   because those are the cases forward compatibility is actually for.
 *
 * The structure card
 *   `agent-sessions` is the one card the layout must always have and must never
 *   have twice. It is the Agent header plus the conversation list, a single
 *   movable and collapsible unit that is never hidden: hiding it would remove
 *   the whole group from the rail and leave the restore list as the only way
 *   back. Reading a value that duplicates it, omits it or hides it corrects the
 *   model instead of failing the read; the corrected value is what gets written
 *   next. Normalisation keeps the first occurrence in document order (left
 *   before right), so a duplicate cannot silently teleport the group to the
 *   other rail.
 */

/** Which edge a rail sits on. */
export type WorkspaceRailSide = "left" | "right";

/** What a card is: the structure group, or one independent information card. */
export type WorkspaceRailCardKind = "structure" | "info";

/** The `extras` key this module owns; nothing else may read or write it. */
export const WORKSPACE_RAIL_EXTRAS_KEY = "workspace.rails";

/** The only layout version this build writes. */
export const WORKSPACE_RAIL_LAYOUT_VERSION = 1 as const;

/** The one card every layout carries: the Agent header and conversation list. */
export const STRUCTURE_CARD_ID = "agent-sessions";

/**
 * One rail card's state.
 *
 * `extras` is the card-level forward-compatibility bag: every field the reader
 * does not know about. It is required in the model (an empty object when there
 * is nothing) so no caller has to distinguish "absent" from "empty" when it
 * writes the value back.
 */
export interface WorkspaceRailCard {
  readonly id: string;
  readonly kind: WorkspaceRailCardKind;
  readonly collapsed: boolean;
  readonly hidden: boolean;
  readonly extras: Readonly<Record<string, unknown>>;
}

/**
 * The whole rail layout.
 *
 * `left` and `right` are the render order of each side. `extras` is the
 * value-level bag for fields a newer build wrote beside `version`/`left`/
 * `right`; the rails' widths live there too, under `<side>Width`. A width is
 * written and read back through this module: the window reads it from the
 * returned layout's `extras` and writes a resized value by handing the same bag
 * back to {@link writeWorkspaceRailLayout}. This module carries the value without
 * interpreting it -- clamping and defaulting belong to the rail -- but it does
 * preserve it across every read and write, so a saved width survives the round
 * trip through the layout document's `extras` bag.
 */
export interface WorkspaceRailLayout {
  readonly version: typeof WORKSPACE_RAIL_LAYOUT_VERSION;
  readonly left: readonly WorkspaceRailCard[];
  readonly right: readonly WorkspaceRailCard[];
  readonly extras: Readonly<Record<string, unknown>>;
}

/** Why a stored value could not be read as this build's layout. */
export type WorkspaceRailReadReason = "unversioned" | "unsupported" | "invalid";

/** The result of reading `extras[WORKSPACE_RAIL_EXTRAS_KEY]`. */
export type WorkspaceRailRead =
  | { readonly status: "ok"; readonly layout: WorkspaceRailLayout }
  | { readonly status: "absent" }
  | {
      readonly status: "read-only";
      readonly reason: WorkspaceRailReadReason;
      readonly version?: number;
    };

/** The result of writing the layout back into an `extras` bag. */
export type WorkspaceRailWrite =
  | { readonly status: "written"; readonly extras: Record<string, unknown> }
  | { readonly status: "refused"; readonly reason: WorkspaceRailReadReason };

/** Fields the card reader owns; everything else on a card is an extra. */
const CARD_FIELDS: ReadonlySet<string> = new Set(["id", "kind", "collapsed", "hidden"]);

/** Fields the value reader owns; everything else beside them is an extra. */
const VALUE_FIELDS: ReadonlySet<string> = new Set(["version", "left", "right"]);

/**
 * Whether a value is a plain record.
 *
 * Arrays are rejected on purpose: `typeof [] === "object"`, and a card array
 * reaching the value reader would otherwise be walked as if it were a bag.
 *
 * @param value any decoded JSON value
 * @returns true when the value is a non-array object
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Copy the fields of a record the reader does not own.
 *
 * The copy is shallow by design: a value a newer build wrote is preserved as the
 * same decoded JSON, not deep-cloned into a different shape.
 *
 * @param record the decoded record
 * @param known the fields the reader owns
 * @returns a fresh bag of everything else
 */
function unknownFields(
  record: Record<string, unknown>,
  known: ReadonlySet<string>,
): Record<string, unknown> {
  const extras: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (!known.has(key)) extras[key] = value;
  }

  return extras;
}

/** @returns the fresh structure card every layout starts from */
function structureCard(): WorkspaceRailCard {
  return {
    id: STRUCTURE_CARD_ID,
    kind: "structure",
    collapsed: false,
    hidden: false,
    extras: {},
  };
}

/**
 * Build one info card in its default state.
 *
 * @param id the caller's stable card id
 * @returns the card, on the left and visible
 */
function infoCard(id: string): WorkspaceRailCard {
  return { id, kind: "info", collapsed: false, hidden: false, extras: {} };
}

/**
 * Put a layout back into the shape every caller may assume.
 *
 * The rules: one `agent-sessions` card, first occurrence wins and left beats
 * right; duplicate ids are dropped after their first appearance; every card's
 * kind is derived from its id (only `agent-sessions` is the structure group), so
 * a stored kind cannot create a second group; and the structure card is always
 * visible, because that group has no hidden state a reader could restore.
 *
 * @param layout the layout to correct
 * @returns the corrected layout, or the same object when it was already valid
 */
export function normalizeWorkspaceRailLayout(layout: WorkspaceRailLayout): WorkspaceRailLayout {
  const seen = new Set<string>();
  const left: WorkspaceRailCard[] = [];
  const right: WorkspaceRailCard[] = [];
  let structure: WorkspaceRailCard | null = null;

  for (const side of ["left", "right"] as const) {
    const target = side === "left" ? left : right;

    for (const card of layout[side]) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);

      const kind: WorkspaceRailCardKind = card.id === STRUCTURE_CARD_ID ? "structure" : "info";
      const next: WorkspaceRailCard =
        kind === "structure" ? { ...card, kind, hidden: false } : { ...card, kind };

      if (kind === "structure") {
        if (structure !== null) continue;
        structure = next;
      }

      target.push(next);
    }
  }

  if (structure === null) left.unshift(structureCard());

  if (
    layout.left.length === left.length &&
    layout.right.length === right.length &&
    layout.left.every((card, index) => card === left[index]) &&
    layout.right.every((card, index) => card === right[index])
  ) {
    return layout;
  }

  return { version: WORKSPACE_RAIL_LAYOUT_VERSION, left, right, extras: layout.extras };
}

/**
 * The side an info card starts on when a layout has to be built for it.
 *
 * The file tree is the one card whose natural home is the right edge: it is the
 * "files of this project" column beside the conversation, and every other info card
 * describes the conversation itself and belongs with the navigation on the left.
 * A stored layout still wins -- this table only decides what a reader who has never
 * moved the card sees, and what a build that added the card completes an older
 * document with.
 */
export const RAIL_CARD_DEFAULT_SIDES: ReadonlyMap<string, WorkspaceRailSide> = new Map<
  string,
  WorkspaceRailSide
>([["files", "right"]]);

/**
 * The side one info card starts on.
 *
 * @param id the card's id
 * @returns the side it belongs on by default
 */
function defaultSideOf(id: string): WorkspaceRailSide {
  return RAIL_CARD_DEFAULT_SIDES.get(id) ?? "left";
}

/**
 * The layout a workspace starts with: the structure group, then the caller's
 * info cards, each on its default side.
 *
 * A card the user never moved appears where this build placed it; the right rail
 * is empty of everything else on purpose: it is on demand, and a card the user did
 * not move there would be a card that appeared by default.
 *
 * @param infoCardIds the info cards the caller has real data for, in order
 * @returns a valid, normalised layout
 */
export function defaultWorkspaceRailLayout(
  infoCardIds: readonly string[] = [],
): WorkspaceRailLayout {
  const left: WorkspaceRailCard[] = [structureCard()];
  const right: WorkspaceRailCard[] = [];

  for (const id of infoCardIds) {
    if (id === STRUCTURE_CARD_ID) continue;

    (defaultSideOf(id) === "right" ? right : left).push(infoCard(id));
  }

  return normalizeWorkspaceRailLayout({
    version: WORKSPACE_RAIL_LAYOUT_VERSION,
    left,
    right,
    extras: {},
  });
}

/**
 * Read one stored card.
 *
 * A malformed entry (not an object, no usable id) is skipped rather than failing
 * the whole value: one card a newer build wrote badly must not cost the user the
 * order of every other card. Fields this build does not know stay in `extras`.
 *
 * @param value one array entry from a stored value
 * @returns the card, or null when the entry cannot name one
 */
function readCard(value: unknown): WorkspaceRailCard | null {
  if (!isRecord(value)) return null;

  const id = value["id"];
  if (typeof id !== "string" || id === "") return null;

  return {
    id,
    kind: id === STRUCTURE_CARD_ID ? "structure" : "info",
    collapsed: value["collapsed"] === true,
    hidden: value["hidden"] === true,
    extras: unknownFields(value, CARD_FIELDS),
  };
}

/**
 * Read the arrays of a version-1 value and let the caller's known info cards
 * complete it.
 *
 * @param value the version-1 record
 * @param infoCardIds info cards the caller has content for today
 * @returns the normalised layout, or null when either side is not an array
 */
function readVersionOne(
  value: Record<string, unknown>,
  infoCardIds: readonly string[],
): WorkspaceRailLayout | null {
  const storedLeft = value["left"];
  const storedRight = value["right"];

  if (!Array.isArray(storedLeft) || !Array.isArray(storedRight)) return null;

  const read = (entries: readonly unknown[]): WorkspaceRailCard[] =>
    entries.map(readCard).filter((card): card is WorkspaceRailCard => card !== null);

  const left = read(storedLeft);
  const right = read(storedRight);
  const known = new Set([...left, ...right].map((card) => card.id));

  for (const id of infoCardIds) {
    if (id === STRUCTURE_CARD_ID || known.has(id)) continue;
    known.add(id);
    (defaultSideOf(id) === "right" ? right : left).push(infoCard(id));
  }

  return normalizeWorkspaceRailLayout({
    version: WORKSPACE_RAIL_LAYOUT_VERSION,
    left,
    right,
    extras: unknownFields(value, VALUE_FIELDS),
  });
}

/**
 * Read the rail layout from a layout document's `extras` bag.
 *
 * An absent key is "no layout yet" -- the caller should use its default and must
 * not write it just because it read. A malformed, unversioned or newer value is
 * read-only: the caller still renders its default, but the stored bytes are not
 * this build's to replace.
 *
 * @param extras the document's extras bag, or undefined when it has none
 * @param infoCardIds info cards the caller has content for today
 * @returns the read result
 */
export function readWorkspaceRailLayout(
  extras: Record<string, unknown> | undefined,
  infoCardIds: readonly string[] = [],
): WorkspaceRailRead {
  if (extras === undefined || !isRecord(extras)) {
    return extras === undefined ? { status: "absent" } : { status: "read-only", reason: "invalid" };
  }

  if (!(WORKSPACE_RAIL_EXTRAS_KEY in extras)) return { status: "absent" };

  const value = extras[WORKSPACE_RAIL_EXTRAS_KEY];
  if (value === undefined) return { status: "absent" };
  if (!isRecord(value)) return { status: "read-only", reason: "invalid" };

  const version = value["version"];

  if (version === undefined) return { status: "read-only", reason: "unversioned" };
  if (typeof version !== "number" || !Number.isInteger(version)) {
    return { status: "read-only", reason: "invalid" };
  }
  if (version > WORKSPACE_RAIL_LAYOUT_VERSION) {
    return { status: "read-only", reason: "unsupported", version };
  }
  if (version !== WORKSPACE_RAIL_LAYOUT_VERSION) {
    return { status: "read-only", reason: "invalid" };
  }

  const layout = readVersionOne(value, infoCardIds);

  return layout === null ? { status: "read-only", reason: "invalid" } : { status: "ok", layout };
}

/**
 * Serialise a layout into the plain value stored under the extras key.
 *
 * Normalisation happens here as well as on read, so the invariants hold on both
 * sides of the file: a caller that hands in a duplicate structure card writes
 * exactly one. Unknown fields are spread first so the fields this version owns
 * always win a collision.
 *
 * @param layout the layout to store
 * @returns the decoded JSON value for `extras["workspace.rails"]`
 */
export function serializeWorkspaceRailLayout(layout: WorkspaceRailLayout): Record<string, unknown> {
  const normalized = normalizeWorkspaceRailLayout(layout);

  return {
    ...normalized.extras,
    version: WORKSPACE_RAIL_LAYOUT_VERSION,
    left: normalized.left.map(serializeCard),
    right: normalized.right.map(serializeCard),
  };
}

/**
 * Serialise one card.
 *
 * @param card the card to store
 * @returns a plain record for the stored array
 */
function serializeCard(card: WorkspaceRailCard): Record<string, unknown> {
  return {
    ...card.extras,
    id: card.id,
    kind: card.kind,
    collapsed: card.collapsed,
    hidden: card.hidden,
  };
}

/**
 * Write a layout back into an `extras` bag.
 *
 * Every other key in the bag is kept. The one exception to "always write" is a
 * stored value this build did not write: an unversioned or newer value is refused
 * rather than replaced, and an explicitly malformed version-1 value is refused
 * for the same reason. Recovery is `resetWorkspaceRailLayout`, which is a user
 * action, never a read side effect.
 *
 * @param extras the document's extras bag, or undefined
 * @param layout the layout to store
 * @returns the written bag, or the refusal
 */
export function writeWorkspaceRailLayout(
  extras: Record<string, unknown> | undefined,
  layout: WorkspaceRailLayout,
): WorkspaceRailWrite {
  const bag = extras !== undefined && isRecord(extras) ? extras : {};
  const existing = bag[WORKSPACE_RAIL_EXTRAS_KEY];

  if (existing !== undefined) {
    if (!isRecord(existing)) return { status: "refused", reason: "invalid" };

    const version = existing["version"];

    if (version === undefined) return { status: "refused", reason: "unversioned" };
    if (typeof version !== "number" || !Number.isInteger(version)) {
      return { status: "refused", reason: "invalid" };
    }
    if (version > WORKSPACE_RAIL_LAYOUT_VERSION) {
      return { status: "refused", reason: "unsupported" };
    }
    if (version !== WORKSPACE_RAIL_LAYOUT_VERSION) {
      return { status: "refused", reason: "invalid" };
    }
    if (!Array.isArray(existing["left"]) || !Array.isArray(existing["right"])) {
      return { status: "refused", reason: "invalid" };
    }
  }

  return {
    status: "written",
    extras: { ...bag, [WORKSPACE_RAIL_EXTRAS_KEY]: serializeWorkspaceRailLayout(layout) },
  };
}

/**
 * Drop this module's key from an `extras` bag, the only explicit way past a
 * read-only value.
 *
 * This is a reset, not a write: it removes the stored layout so the next default
 * layout can be written into the same bag. No read path calls it.
 *
 * @param extras the document's extras bag, or undefined
 * @returns a fresh bag without `workspace.rails`
 */
export function resetWorkspaceRailLayout(
  extras: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...(extras !== undefined && isRecord(extras) ? extras : {}),
  };
  delete next[WORKSPACE_RAIL_EXTRAS_KEY];

  return next;
}

/**
 * The card with this id, wherever it sits.
 *
 * @param layout the current layout
 * @param cardId the card to find
 * @returns its side, index and card, or undefined when the layout has no such card
 */
function locate(
  layout: WorkspaceRailLayout,
  cardId: string,
):
  | { readonly side: WorkspaceRailSide; readonly index: number; readonly card: WorkspaceRailCard }
  | undefined {
  const left = layout.left.find((card) => card.id === cardId);
  if (left !== undefined) {
    return { side: "left", index: layout.left.indexOf(left), card: left };
  }

  const right = layout.right.find((card) => card.id === cardId);
  if (right !== undefined) {
    return { side: "right", index: layout.right.indexOf(right), card: right };
  }

  return undefined;
}

/**
 * Move a card to a position on a side.
 *
 * The index is a position in the destination side *without* the card, which is
 * what a drop between two existing cards names; an absent index appends. Moving a
 * card within its own side is a reorder, moving it to the other side is a side
 * change, and a move that changes nothing returns the same layout so a caller can
 * skip the write.
 *
 * @param layout the current layout
 * @param cardId the card to move
 * @param side the destination edge
 * @param index the destination position, or absent to append
 * @returns the next layout, or the same one when nothing moved
 */
export function moveWorkspaceRailCard(
  layout: WorkspaceRailLayout,
  cardId: string,
  side: WorkspaceRailSide,
  index?: number,
): WorkspaceRailLayout {
  const found = locate(layout, cardId);
  if (found === undefined) return layout;

  const without = {
    left: found.side === "left" ? layout.left.filter((_, at) => at !== found.index) : layout.left,
    right:
      found.side === "right" ? layout.right.filter((_, at) => at !== found.index) : layout.right,
  };
  const target = without[side];
  const at =
    index === undefined ? target.length : Math.max(0, Math.min(Math.trunc(index), target.length));

  if (found.side === side && at === found.index) return layout;

  const moved = [...target.slice(0, at), found.card, ...target.slice(at)];

  return {
    version: WORKSPACE_RAIL_LAYOUT_VERSION,
    left: side === "left" ? moved : without.left,
    right: side === "right" ? moved : without.right,
    extras: layout.extras,
  };
}

/**
 * Move a card one position within its own side.
 *
 * The keyboard reorder buttons use this: a move past either end is a no-op that
 * returns the same layout, so the disabled state and the implementation agree.
 *
 * @param layout the current layout
 * @param cardId the card to move
 * @param delta -1 towards the start, 1 towards the end
 * @returns the next layout, or the same one when the card cannot move
 */
export function nudgeWorkspaceRailCard(
  layout: WorkspaceRailLayout,
  cardId: string,
  delta: -1 | 1,
): WorkspaceRailLayout {
  const found = locate(layout, cardId);
  if (found === undefined) return layout;

  const next = found.index + delta;
  if (next < 0 || next >= layout[found.side].length) return layout;

  return moveWorkspaceRailCard(layout, cardId, found.side, next);
}

/**
 * Replace one card's state without moving it.
 *
 * @param layout the current layout
 * @param cardId the card to change
 * @param change the field to set
 * @param value the new value
 * @returns the next layout, or the same one when the field already had this value
 */
function setCardField(
  layout: WorkspaceRailLayout,
  cardId: string,
  change: "collapsed" | "hidden",
  value: boolean,
): WorkspaceRailLayout {
  const found = locate(layout, cardId);
  if (found === undefined || found.card[change] === value) return layout;

  const changed: WorkspaceRailCard = { ...found.card, [change]: value } as WorkspaceRailCard;
  const list = layout[found.side].map((card, at) => (at === found.index ? changed : card));

  return {
    version: WORKSPACE_RAIL_LAYOUT_VERSION,
    left: found.side === "left" ? list : layout.left,
    right: found.side === "right" ? list : layout.right,
    extras: layout.extras,
  };
}

/**
 * Set whether a card is collapsed.
 *
 * @param layout the current layout
 * @param cardId the card to change
 * @param collapsed the new state
 * @returns the next layout
 */
export function setWorkspaceRailCardCollapsed(
  layout: WorkspaceRailLayout,
  cardId: string,
  collapsed: boolean,
): WorkspaceRailLayout {
  return setCardField(layout, cardId, "collapsed", collapsed);
}

/**
 * Set whether a card is hidden.
 *
 * Hiding is a state change, not a deletion: an info card keeps its id, side and
 * position, and a later `false` brings it back where it was. The structure
 * group is the exception: it is the rail's whole purpose and has no restore
 * entry, so a request to hide it is refused and the same layout comes back.
 *
 * @param layout the current layout
 * @param cardId the card to change
 * @param hidden the new state
 * @returns the next layout, or the same one when the card is the structure group
 */
export function setWorkspaceRailCardHidden(
  layout: WorkspaceRailLayout,
  cardId: string,
  hidden: boolean,
): WorkspaceRailLayout {
  const found = locate(layout, cardId);
  if (found === undefined || cardId === STRUCTURE_CARD_ID || found.card.kind === "structure") {
    return layout;
  }

  return setCardField(layout, cardId, "hidden", hidden);
}
