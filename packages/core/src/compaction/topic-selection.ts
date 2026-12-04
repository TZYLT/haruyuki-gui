/**
 * Choosing the cut point a numbered compaction request names, from the
 * conversation's own topic index.
 *
 * Why this lives in the core package
 *   Both shells ask the engine the same question and receive the same answer, so
 *   which block a number names is a property of the wire, not of the window that
 *   asked. A copy in each shell would be two answers to "what is block 3", and
 *   the two would disagree the first time the engine numbered a list
 *   differently.
 *
 * Why the live index, and not the dividers a page draws
 *   A page draws a divider before the second block onwards: the first block's
 *   boundary is the first message of the context, so a divider there would
 *   announce a topic whose content is the whole conversation. One shell
 *   therefore drops the first block when it narrows the index for display, and
 *   the remaining rows no longer carry the engine's numbering. Selecting from
 *   that array would report a number the engine does not have -- and the first
 *   number is a real request: it keeps the whole context, which the engine then
 *   cuts down to the compression rate's own point. The selection is therefore
 *   built from the index the shell read, first block included, and the number is
 *   the block's 1-based position in that oldest-first list.
 *
 * Why the identity, and not the number, survives the preview
 *   The preview the summarizer produces renumbers its own table, and the
 *   summarizer may add a block of its own. A number read before the preview
 *   therefore names a row in a table that no longer exists; the message the
 *   block keeps does not move. The selection carries both: the number describes
 *   the request, the identity is what the answered preview is searched for.
 *
 * Why every failure is a value and never an alternative selection
 *   A request that cannot be honoured has to be answered with the reason, not
 *   with a nearby block: the reader chose a cut point, and substituting another
 *   one would compact at a boundary nobody asked for, irreversibly. Each
 *   function here therefore returns either the one row it was asked for or a
 *   refusal that names what was wrong. A refusal never carries a selection.
 */

import type { TopicBlockView } from "../conversation/topics.js";
import type { CompactionBlockView } from "./types.js";

/**
 * The ways a numbered cut point can fail to be named, as a walkable tuple.
 *
 * The tuple is the single source of truth for {@link TopicSelectionFailureCode},
 * so a switch can be checked exhaustively and a test can iterate the whole set.
 *
 * - `topic-list-unavailable` - the topic query itself did not answer: the engine
 *   refused, the call failed, or the reply was unreadable. This is a different
 *   fact from an index with no blocks, and a surface that drew both as "no
 *   topics" would claim an absence nobody stated.
 * - `out-of-range` - the number is not a 1-based whole number, or it is past the
 *   last block the table has. An empty table has no row to name.
 * - `first-block` - the request names the whole-context block (number 1) and the
 *   identity of the context's first message cannot be established: the live
 *   index's first row carries none, or the answered preview no longer has a row
 *   for it. The number itself is legal; it is naming it that failed.
 * - `duplicate-identity` - two rows carry the same boundary message. The table
 *   cannot say which row the identity means, so no row is returned.
 * - `list-changed` - the identity the caller read is no longer where it was:
 *   gone from the table, or carried by a different number after a re-read. The
 *   request is refused rather than renumbered, because the number the reader saw
 *   would then describe a different topic.
 * - `unidentified` - the table projects no identity at all where one is needed,
 *   so no row can be named or located. This is kept apart from `list-changed`:
 *   nothing moved, the answer simply cannot be expressed as a message.
 */
export const TOPIC_SELECTION_FAILURE_CODES = [
  "topic-list-unavailable",
  "out-of-range",
  "first-block",
  "duplicate-identity",
  "list-changed",
  "unidentified",
] as const;

/** The closed set of numbered-cut-point failure codes (see above). */
export type TopicSelectionFailureCode = (typeof TOPIC_SELECTION_FAILURE_CODES)[number];

/**
 * A cut point named before the preview existed.
 *
 * The field names are the panel's own selection value on purpose: a caller hands
 * this object straight to the panel without projecting it, so the two cannot
 * drift into different spellings of the same pair. The type is declared here
 * rather than imported from the renderer because the dependency points the other
 * way -- the core may not reach into a surface.
 */
export interface TopicBlockSelection {
  /** The block's 1-based position in the oldest-first list the caller read. */
  readonly number: number;
  /** The first message the block keeps; the row's stable identity. */
  readonly boundaryMessageId: string;
}

/**
 * What the topic query produced, refusal included.
 *
 * A caller that has not asked yet has no reading at all and must not pass an
 * empty list for it: an empty list is a stated "this conversation has no blocks
 * yet", while `unavailable` is "nobody answered". The two need opposite repairs,
 * so they are different values rather than one value with an empty array.
 */
export type TopicIndexReading =
  | { readonly kind: "read"; readonly blocks: readonly TopicBlockView[] }
  | { readonly kind: "unavailable"; readonly engineText: string | null };

/**
 * One refusal, with the facts needed to explain it without prose.
 *
 * No sentence is built here: a surface chooses the wording, and the engine's own
 * words travel verbatim in `engineText` when a read was refused. `matches` is
 * the list of 1-based positions a named identity was found at, which is what
 * tells a duplicate apart from a row that moved, or from no row at all.
 */
export interface TopicSelectionFailure {
  readonly code: TopicSelectionFailureCode;
  /** The 1-based number the request named, when one could be read. */
  readonly number: number | null;
  /** The message identity the request named, when one could be read. */
  readonly boundaryMessageId: string | null;
  /** 1-based positions carrying that identity; `[]` when none did. */
  readonly matches: readonly number[];
  /** How many rows the table had, when the table itself was readable. */
  readonly blockCount: number | null;
  /** The engine's refusal, verbatim; `null` when this side judged the table. */
  readonly engineText: string | null;
}

/** The one-row outcome of naming a cut point. */
export type TopicSelectionOutcome =
  | { readonly kind: "selected"; readonly selection: TopicBlockSelection }
  | { readonly kind: "refused"; readonly failure: TopicSelectionFailure };

/** The one-row outcome of locating a named cut point in an answered preview. */
export type TopicRowOutcome =
  | { readonly kind: "row"; readonly index: number }
  | { readonly kind: "refused"; readonly failure: TopicSelectionFailure };

/** @param value any string @returns whether it is empty or only whitespace */
function isBlank(value: string): boolean {
  return value.trim() === "";
}

/** @param value a number @returns whether it is a 1-based whole number */
function isBlockNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 1;
}

/**
 * Build one refusal with the fields a caller may not have.
 *
 * @param code the failure classification
 * @param fields the facts that could be read, all optional
 * @returns the refusal
 */
function refusal(
  code: TopicSelectionFailureCode,
  fields: {
    readonly number?: number | null;
    readonly boundaryMessageId?: string | null;
    readonly matches?: readonly number[];
    readonly blockCount?: number | null;
    readonly engineText?: string | null;
  } = {},
): TopicSelectionFailure {
  return {
    code,
    number: fields.number ?? null,
    boundaryMessageId: fields.boundaryMessageId ?? null,
    matches: fields.matches ?? [],
    blockCount: fields.blockCount ?? null,
    engineText: fields.engineText ?? null,
  };
}

/**
 * The first identity carried by more than one row, and every row carrying it.
 *
 * Duplicates are looked for across the whole table rather than only at the named
 * row: a table that repeats an identity cannot answer a search for it, so a
 * later lookup would be ambiguous no matter which row the request named.
 *
 * @param identities one identity per row, `null` where a row projects none
 * @returns the first repeated identity with its 1-based positions, or `null`
 */
function repeatedIdentity(
  identities: readonly (string | null)[],
): { readonly identity: string; readonly matches: readonly number[] } | null {
  const positions = new Map<string, number[]>();

  identities.forEach((identity, offset) => {
    if (identity === null || isBlank(identity)) return;

    const found = positions.get(identity);

    if (found === undefined) {
      positions.set(identity, [offset + 1]);
    } else {
      found.push(offset + 1);
    }
  });

  for (const [identity, found] of positions) {
    if (found.length > 1) return { identity, matches: found };
  }

  return null;
}

/** @param identities one identity per row @param identity the identity to find @returns 1-based positions */
function positionsOf(identities: readonly (string | null)[], identity: string): readonly number[] {
  const matches: number[] = [];

  identities.forEach((candidate, offset) => {
    if (candidate === identity) matches.push(offset + 1);
  });

  return matches;
}

/**
 * Name the cut point one number refers to, from the index the shell just read.
 *
 * The number is the block's 1-based position in the oldest-first list, which is
 * also how the engine resolves a numbered request; the identity is the message
 * the block keeps, which is what the later preview is searched for. Number 1 is
 * a legal request: it names the block that keeps the whole context.
 *
 * @param reading the index the shell read, or the refusal it received instead
 * @param number the 1-based block number the reader named
 * @returns the stable selection, or why it cannot be named
 */
export function selectTopicBlock(
  reading: TopicIndexReading,
  number: number,
): TopicSelectionOutcome {
  if (reading.kind === "unavailable") {
    return {
      kind: "refused",
      failure: refusal("topic-list-unavailable", { number, engineText: reading.engineText }),
    };
  }

  const blocks = reading.blocks;

  if (!isBlockNumber(number) || number > blocks.length) {
    return {
      kind: "refused",
      failure: refusal("out-of-range", { number, blockCount: blocks.length }),
    };
  }

  const duplicated = repeatedIdentity(blocks.map((block) => block.boundaryMessageId));

  if (duplicated !== null) {
    return {
      kind: "refused",
      failure: refusal("duplicate-identity", {
        number,
        boundaryMessageId: duplicated.identity,
        matches: duplicated.matches,
        blockCount: blocks.length,
      }),
    };
  }

  const chosen = blocks[number - 1];

  // The bounds check above guarantees the row exists; the guard is what makes
  // the read total under `noUncheckedIndexedAccess` without a cast.
  if (chosen === undefined) {
    return {
      kind: "refused",
      failure: refusal("out-of-range", { number, blockCount: blocks.length }),
    };
  }

  const identity = chosen.boundaryMessageId;

  if (isBlank(identity)) {
    return {
      kind: "refused",
      failure: refusal(number === 1 ? "first-block" : "unidentified", {
        number,
        blockCount: blocks.length,
      }),
    };
  }

  return { kind: "selected", selection: { number, boundaryMessageId: identity } };
}

/**
 * Check one earlier selection against a freshly read index.
 *
 * A reader can leave the panel open while a turn adds a topic marker, which
 * renumbers and can replace the block they chose. The identity is looked up
 * again, and both halves must still agree: a selection whose identity moved to a
 * different number is refused as changed rather than quietly renumbered, because
 * the reader's number would then name another topic.
 *
 * @param reading the index read again, or the refusal received instead
 * @param selection the cut point named before the re-read
 * @returns the selection as the current list states it, or why it no longer holds
 */
export function revalidateTopicSelection(
  reading: TopicIndexReading,
  selection: TopicBlockSelection,
): TopicSelectionOutcome {
  if (reading.kind === "unavailable") {
    return {
      kind: "refused",
      failure: refusal("topic-list-unavailable", {
        number: selection.number,
        boundaryMessageId: selection.boundaryMessageId,
        engineText: reading.engineText,
      }),
    };
  }

  const blocks = reading.blocks;

  if (!isBlockNumber(selection.number)) {
    return {
      kind: "refused",
      failure: refusal("out-of-range", { number: selection.number, blockCount: blocks.length }),
    };
  }

  if (isBlank(selection.boundaryMessageId)) {
    return {
      kind: "refused",
      failure: refusal("unidentified", { number: selection.number, blockCount: blocks.length }),
    };
  }

  const duplicated = repeatedIdentity(blocks.map((block) => block.boundaryMessageId));

  if (duplicated !== null) {
    return {
      kind: "refused",
      failure: refusal("duplicate-identity", {
        number: selection.number,
        boundaryMessageId: duplicated.identity,
        matches: duplicated.matches,
        blockCount: blocks.length,
      }),
    };
  }

  const matches = positionsOf(
    blocks.map((block) => block.boundaryMessageId),
    selection.boundaryMessageId,
  );

  if (matches.length === 0) {
    return {
      kind: "refused",
      failure: refusal("list-changed", {
        number: selection.number,
        boundaryMessageId: selection.boundaryMessageId,
        blockCount: blocks.length,
      }),
    };
  }

  if (matches[0] !== selection.number) {
    return {
      kind: "refused",
      failure: refusal("list-changed", {
        number: selection.number,
        boundaryMessageId: selection.boundaryMessageId,
        matches,
        blockCount: blocks.length,
      }),
    };
  }

  return {
    kind: "selected",
    selection: { number: selection.number, boundaryMessageId: selection.boundaryMessageId },
  };
}

/**
 * Find the answered preview's row for one named cut point.
 *
 * The number is deliberately not compared with the row's own `index`: the
 * preview renumbers its table, so only the message identity can say which segment
 * the caller meant. The returned value is the row's own `index`, which is what a
 * commit names -- never the array position, which a renumbered table does not
 * share.
 *
 * @param preview the answered preview's rows, in the order the engine sent them
 * @param selection the cut point named before the preview was asked for
 * @returns the row to send back, or why it cannot be found
 */
export function locateTopicSelectionRow(
  preview: readonly CompactionBlockView[],
  selection: TopicBlockSelection,
): TopicRowOutcome {
  if (!isBlockNumber(selection.number)) {
    return {
      kind: "refused",
      failure: refusal("out-of-range", {
        number: selection.number,
        blockCount: preview.length,
      }),
    };
  }

  if (isBlank(selection.boundaryMessageId)) {
    return {
      kind: "refused",
      failure: refusal("unidentified", { number: selection.number, blockCount: preview.length }),
    };
  }

  if (preview.length === 0) {
    return {
      kind: "refused",
      failure: refusal("list-changed", {
        number: selection.number,
        boundaryMessageId: selection.boundaryMessageId,
        blockCount: 0,
      }),
    };
  }

  const identities = preview.map((block) => block.boundaryMessageId ?? null);
  const duplicated = repeatedIdentity(identities);

  if (duplicated !== null) {
    return {
      kind: "refused",
      failure: refusal("duplicate-identity", {
        number: selection.number,
        boundaryMessageId: duplicated.identity,
        matches: duplicated.matches,
        blockCount: preview.length,
      }),
    };
  }

  const matches = positionsOf(identities, selection.boundaryMessageId);

  if (matches.length === 0) {
    // A preview that projects no identity at all cannot be searched, which is a
    // different fact from a preview whose rows are named and simply do not
    // include this one.
    const projected = identities.some((identity) => identity !== null && !isBlank(identity));

    return {
      kind: "refused",
      failure: refusal(
        projected ? (selection.number === 1 ? "first-block" : "list-changed") : "unidentified",
        {
          number: selection.number,
          boundaryMessageId: selection.boundaryMessageId,
          blockCount: preview.length,
        },
      ),
    };
  }

  const position = matches[0];
  const row = position === undefined ? undefined : preview[position - 1];

  if (row === undefined || !isBlockNumber(row.index)) {
    return {
      kind: "refused",
      failure: refusal("unidentified", {
        number: selection.number,
        boundaryMessageId: selection.boundaryMessageId,
        matches,
        blockCount: preview.length,
      }),
    };
  }

  return { kind: "row", index: row.index };
}
