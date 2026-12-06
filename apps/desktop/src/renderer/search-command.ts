/**
 * The desktop pane's `/search` section: one query, sent through the route the
 * search page already mounts, and the receipt the input area draws.
 *
 * ## Why it drives the page's own transport
 *
 * The main process answers a search only for a conversation the sending pane has
 * verified, and it re-resolves that claim through the same ledger every other
 * route uses. A slash command that reached the engine by another path would be a
 * second answer to the same question, and the first one to disagree would be the
 * one on screen. So the section builds the renderer's search transport over the
 * pane's bridge and hands it the pane's claim — it composes no scope of its own,
 * derives no agent from the query, and never sends a request without a claim.
 *
 * ## Why the claim is read at press time
 *
 * A re-bind replaces the token, and a token captured when the section was built
 * would be the one for a conversation the reader has left. The pane supplies a
 * reader, not a value, exactly as the topic and dream sections do.
 *
 * ## What this shell cannot project, and why it says so
 *
 * A search hit carries the whole message, and what part of it a reader may see is
 * one pure projection that lives in the engine client. The renderer may not
 * value-import that package — it reaches `node:module` through the engine
 * transport, and the bundle that pulled it once loaded no page at all — and no
 * browser-safe subpath publishes the projection yet. The search page's container
 * has the same limit and takes the projection as an injected port. This section
 * takes one too, so a window that supplies it gets snippets and a window that
 * does not gets each match's address, its time and its kind, with the receipt
 * stating that no text was projected. It never guesses which text is visible.
 *
 * ## Why the two failures look different
 *
 * A request this module will not send (a bare word, a widening, a missing claim)
 * is refused with this shell's sentence and the reader's line stays in front of
 * them. A failure the main process classified is refused with the host's own
 * sentence, verbatim: it is the only text that can say what to change. A
 * successful answer with no rows is neither — it is an empty search, which the
 * receipt states as such.
 */

import {
  createDomainActionCatalog,
  readSearchCommandArguments,
  searchCommandMatchOf,
  searchCommandReceipt,
  SEARCH_COMMAND_PATH,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
  type SearchCommandArguments,
  type SearchCommandMatch,
  type SearchCommandReading,
  type SearchCommandScope,
  type SearchCommandText,
} from "@haruyuki/ui";

import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import {
  createMessageSearchTransport,
  type MessageSearchTransport,
} from "./message-search-transport.js";
import type { MessageSearchClaim } from "../shared/channels/message-search.js";

/** The canonical paths, in the spellings the command tree declares. */
export const SEARCH_COMMAND_PATHS = Object.freeze({
  run: SEARCH_COMMAND_PATH,
} as const);

/** The words this build runs. The path is a leaf, so it is also the hub. */
const SEARCH_ACTIONS: DomainActionGroup = {
  domain: "search",
  actions: [{ action: "run", kind: "read", path: SEARCH_COMMAND_PATHS.run }],
};

/** The typed table this section advertises. */
export const DESKTOP_SEARCH_COMMAND_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(SEARCH_ACTIONS);

/** The one member of the preload bridge this section uses. */
export interface SearchCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The confirmed pair the request is filed under, and the receipt names. */
export interface SearchCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the window supplies to build one pane's section. */
export interface SearchCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: SearchCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: SearchCommandBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
  /**
   * The visible-text projection, when this window has one.
   *
   * Absent is not "the text is empty": it is "this shell cannot project text",
   * and the receipt says so instead of drawing bare rows without explanation.
   */
  readonly textOf?: (raw: unknown) => SearchCommandText;
}

/** The sentence a pane without a claim is refused with. */
const NO_CLAIM_TEXT =
  "this pane has no confirmed conversation claim, so the search was not sent. Open the conversation in this pane, then run the command again.";

/** The sentence a result this build cannot address is refused with. */
const UNADDRESSABLE_TEXT =
  "the engine answered a result this window cannot address, so no receipt was drawn. Run the search again from the search page.";

/** What a projection that keeps no text answers. */
function noText(): SearchCommandText {
  return { text: "", truncated: false };
}

/**
 * Turn the route's answer into the receipt's own reading.
 *
 * The route forwards the shared decoder's hits untouched, so every row is read
 * strictly here: an element without its three identifiers, without a time, or
 * with an unreadable kind refuses the whole answer instead of being trimmed off
 * the list. A list with a hole would read as complete while being wrong for
 * exactly the hit that was lost.
 *
 * @param hits the transported hits
 * @param textOf the visible-text projection
 * @returns the reading, or `null` when one element cannot be addressed
 */
function readingOf(
  hits: readonly unknown[],
  textOf: (raw: unknown) => SearchCommandText,
): SearchCommandReading | null {
  const matches: SearchCommandMatch[] = [];

  for (const hit of hits) {
    const match = searchCommandMatchOf(hit, textOf);

    if (match === null) return null;

    matches.push(match);
  }

  return { matches, hidden: 0, unattributed: 0 };
}

/**
 * Build one pane's `/search` section.
 *
 * @param input the pane's bridge, its confirmed binding, its claim reader and
 *   the visible-text projection when the window has one
 * @returns the section to hand {@link composePaneCommands}, or `undefined` when
 *   this pane cannot run a search at all
 */
export function buildSearchCommandSection(
  input: SearchCommandSectionInput,
): PaneCommandSection | undefined {
  if (input.bridge === null) return undefined;

  const transport: MessageSearchTransport = createMessageSearchTransport({
    bridge: input.bridge,
  });
  const textOf = input.textOf ?? noText;

  /**
   * Send one parsed search under the pane's claim and draw its receipt.
   *
   * @param args the line's request
   * @returns the receipt, or the host's sentence for refusing it
   */
  async function send(args: SearchCommandArguments): Promise<ReloadCommandResult> {
    const binding = input.binding;
    const token = input.claim();

    if (binding === null || token === null) {
      return { kind: "refused", reason: NO_CLAIM_TEXT };
    }

    // The claim is the pane's own token plus the pair this pane is bound to. The
    // main process re-resolves it through the ledger every route uses, so a pair
    // that moved since the bind is answered `claim-mismatch` rather than sent
    // under a scope nobody verified.
    const claim: MessageSearchClaim = {
      token,
      agentId: binding.agentId,
      conversationId: binding.conversationId,
    };

    const reply = await transport.search({
      query: args.query,
      claim,
      ...(args.mode === null ? {} : { search_mode: args.mode }),
      ...(args.limit === null ? {} : { limit: args.limit }),
      ...(args.from === null ? {} : { start_date: args.from }),
      ...(args.to === null ? {} : { end_date: args.to }),
    });

    // The engine's own sentence is the one that says what to change; the route's
    // detail stands in when the failure was classified here rather than there.
    if (!reply.ok) return { kind: "refused", reason: reply.engineText ?? reply.detail };

    const reading = readingOf(reply.reading.hits, textOf);

    if (reading === null) return { kind: "refused", reason: UNADDRESSABLE_TEXT };

    const scope: SearchCommandScope = {
      agentId: binding.agentId,
      conversationId: binding.conversationId,
    };

    return {
      kind: "completed",
      output: searchCommandReceipt(
        args,
        { ...reading, hidden: reply.reading.hidden, unattributed: reply.reading.unattributed },
        scope,
      ),
    };
  }

  return domainActionSection({
    catalog: DESKTOP_SEARCH_COMMAND_CATALOG,
    run: async (_action: DomainAction, args: string): Promise<ReloadCommandResult> => {
      const reading = readSearchCommandArguments(args);

      if (!reading.ok) return { kind: "refused", reason: reading.reason };

      return send(reading.args);
    },
  });
}
