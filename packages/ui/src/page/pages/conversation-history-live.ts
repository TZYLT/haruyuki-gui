import type { Block } from "@haruyuki/protocol";
import { groupByMessage } from "../message/grouping.js";
import { NO_BLOCK_IDS } from "../live-commit-boundary.js";

function isUserAuthoredBlock(block: Block): boolean {
  return block.type === "text" || block.type === "code" || block.type === "image";
}

function sameBody(left: Block, right: Block | undefined): boolean {
  if (right === undefined || left.role !== "user" || right.role !== "user") return false;
  if (left.type === "text" && right.type === "text") return left.text.trim() === right.text.trim();
  if (left.type === "code" && right.type === "code") {
    return left.text === right.text && left.info === right.info && left.closed === right.closed;
  }
  if (left.type === "recall" && right.type === "recall") {
    return (
      left.items === right.items &&
      left.transcript === right.transcript &&
      left.memory === right.memory &&
      left.text.trim() === right.text.trim()
    );
  }
  if (left.type === "notice" && right.type === "notice") {
    return (
      left.category === right.category &&
      left.title === right.title &&
      left.text.trim() === right.text.trim()
    );
  }
  if (left.type !== "image" || right.type !== "image") return false;
  const a = left.source;
  const b = right.source;
  if (a.kind === "url" && b.kind === "url") return a.url === b.url;
  return (
    a.kind === "base64" && b.kind === "base64" && a.mediaType === b.mediaType && a.data === b.data
  );
}

/** Match transient engine user echoes only when the next durable message anchors both copies. */
export function storedUserEchoes(
  history: readonly Block[],
  live: readonly Block[],
): ReadonlySet<string> {
  const echoes = new Set<string>();
  if (!live.some((block) => block.role === "user" && block.messageId.startsWith("user-msg-")))
    return echoes;
  const stored = groupByMessage(history);
  const storedIndex = new Map(stored.map((group, index) => [group.messageId, index]));
  const streamed = groupByMessage(live);
  for (const [index, echo] of streamed.entries()) {
    if (!echo.messageId.startsWith("user-msg-")) continue;
    const next = streamed[index + 1];
    if (next === undefined || next.blocks[0]?.role === "user") continue;
    const anchor = storedIndex.get(next.messageId);
    if (anchor === undefined || anchor === 0) continue;
    const copy = stored[anchor - 1];
    if (copy === undefined || copy.messageId === echo.messageId) continue;
    const copyBlocks = echo.blocks.every(isUserAuthoredBlock)
      ? copy.blocks.filter(isUserAuthoredBlock)
      : copy.blocks;
    if (copyBlocks.length !== echo.blocks.length) continue;
    if (echo.blocks.every((block, part) => sameBody(block, copyBlocks[part])))
      echoes.add(echo.messageId);
  }
  return echoes;
}

/**
 * Merge the history and the live turn into one list.
 *
 * A live block whose id already exists replaces it where it stands; anything new
 * is appended. Appending a replacement would draw the same paragraph twice, once
 * as history and once as it grows.
 *
 * @param history the blocks read from the engine
 * @param live the blocks of the turn in flight
 * @param superseded the live ids a committed compaction's own read replaced; a
 *   block whose id is here and absent from `history` is dropped instead of
 *   appended. Blocks outside this set are always kept, so an answer that is still
 *   arriving, or one a second pane sent after the commit, survives the merge.
 * @returns one list in reading order
 */
export function mergeBlocks(
  history: readonly Block[],
  live: readonly Block[],
  superseded: ReadonlySet<string> = NO_BLOCK_IDS,
): readonly Block[] {
  if (live.length === 0) return history;
  // Nothing read yet: the live turn is the whole list, but a block a commit's
  // read has replaced is still gone -- the reader sent it, the fold rewrote it.
  if (history.length === 0) {
    return superseded.size === 0 ? live : live.filter((block) => !superseded.has(block.id));
  }

  const byId = new Map(live.map((block) => [block.id, block] as const));
  const merged: Block[] = [];

  for (const block of history) merged.push(byId.get(block.id) ?? block);

  const seen = new Set(history.map((block) => block.id));
  const echoes = storedUserEchoes(history, live);

  for (const block of live) {
    if (seen.has(block.id) || echoes.has(block.messageId)) continue;
    // A block the authoritative history has since replaced: it is not in the
    // list, but keeping the live copy would draw the same sentence again or
    // resurrect a message the fold removed.
    if (superseded.has(block.id)) continue;

    merged.push(block);
  }

  return merged;
}
