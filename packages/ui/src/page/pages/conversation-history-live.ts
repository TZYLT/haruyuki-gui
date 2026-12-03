import type { Block } from "@haruyuki/protocol";
import { groupByMessage } from "../message/grouping.js";

function sameBody(left: Block, right: Block | undefined): boolean {
  if (right === undefined || left.role !== "user" || right.role !== "user") return false;
  if (left.type === "text" && right.type === "text") return left.text === right.text;
  if (left.type === "code" && right.type === "code") {
    return left.text === right.text && left.info === right.info && left.closed === right.closed;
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
    if (
      copy === undefined ||
      copy.messageId === echo.messageId ||
      copy.blocks.length !== echo.blocks.length
    )
      continue;
    if (echo.blocks.every((block, part) => sameBody(block, copy.blocks[part])))
      echoes.add(echo.messageId);
  }
  return echoes;
}
