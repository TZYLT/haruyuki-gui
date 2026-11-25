/**
 * The one composer input that is a command rather than a message.
 *
 * Why exactly one literal
 *   The command surface is a later increment; this one needs a single entry
 *   point and nothing else. Reading only `/compact` keeps that increment's
 *   arrival a replacement of this function's body instead of a rewrite of the
 *   page, and it keeps every other slash word on the ordinary path -- `/help`,
 *   `/model` and `/compactx` are messages today because nobody has decided what
 *   running them would mean.
 *
 * Why a full match, not a prefix
 *   "The first word is `/compact`" would swallow `/compact is a long word` and
 *   any sentence that starts that way. The rule the reader can rely on is the
 *   whole trimmed input; a trailing argument makes it a message, not a command
 *   with an argument this version cannot honour.
 *
 * Why there is no escape
 *   Sending the literal text `/compact` is not supported, and that is a design
 *   decision rather than a gap: `//compact`, `\/compact` and friends are other
 *   strings with other meanings, and pretending one of them is an escape would
 *   invent a grammar nobody asked for. The later command surface owns that
 *   question; today only the exact input is the command.
 *
 * Why the trim happens here
 *   The page already trims before it sends, and a reader who types a trailing
 *   space should not get a different outcome. Trimming in the parser rather than
 *   at the call site keeps "what counts as the command" in one place, so the
 *   rule can be tested without a component.
 */

/** What a composer input asks the page to do. */
export type CompactionEntry = "prepare";

/**
 * What a host said when the page asked for a preview.
 *
 * A value rather than a throw, matching every other verb on the transport: a
 * window with no engine yet is an ordinary state the page already draws, and a
 * rejected promise there would be a crash rather than a sentence.
 *
 * `accepted` means the request left this window. It does not mean a preview
 * exists -- the phase arrives from the host that owns the engine, and a page that
 * drew a preview on `accepted` would be claiming an effect it cannot see.
 */
export type CompactionEntryOutcome =
  { readonly kind: "accepted" } | { readonly kind: "failed"; readonly reason: string };

/** The one input that is a command. */
const COMPACT_COMMAND = "/compact";

/**
 * Read one composer input as a compaction entry.
 *
 * Pure: no state, no transport, no copy. The caller decides what "prepare" means
 * and who runs it.
 *
 * @param text the draft as the reader wrote it
 * @returns `"prepare"` for exactly `/compact` after trimming, `null` otherwise
 */
export function parseCompactionEntry(text: string): CompactionEntry | null {
  return text.trim() === COMPACT_COMMAND ? "prepare" : null;
}
