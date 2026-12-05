/**
 * The agents one engine home lists, as the search scope policy reads them.
 *
 * ## Why this is a read, not a value the page supplies
 *
 * A widened search is only allowed to cover agents this host can see. The page
 * that asked for the widening knows which agents the *previous* answer happened
 * to mention, which is not the same thing: a home that lists three agents may
 * have shown a result for one of them, and an agent the page never saw is still
 * one the engine lists. The listing is therefore read here, from the home in
 * force, and nothing about it comes from the document.
 *
 * ## Why the row reading is the shared decoder
 *
 * The engine's answer is a list of agent records, and `decodeAgentList` in the
 * core package already states what a readable answer is: a row without an id
 * refuses the whole listing instead of quietly dropping that agent, because a
 * partially read listing would let a policy claim a home has fewer agents than
 * it does. Reading the answer a second way here would be a second rule for the
 * same question.
 *
 * ## Why an unreadable listing is an answer, not an empty list
 *
 * "This engine lists no agent" and "this host could not read the listing" are
 * different facts, and only the first may narrow a search to nothing. The
 * caller receives the reason, so a policy can refuse a widening with a sentence
 * that names the failure instead of pretending the home is empty.
 *
 * ## Why the connection is read before and after the call
 *
 * A reply is only about the child that answered it. When the home or the child
 * activation moves while the listing is in flight, the rows describe an engine
 * the host is no longer serving, and applying a scope from them would name
 * agents of another home. The read therefore checks the connection on both ends
 * and reports `stale` when it moved.
 */

import { decodeAgentList, type CommandCall, type CommandReply } from "@haruyuki/core";

import { AGENT_LIST } from "./conversation-commands.js";

/** One agent the engine listed. */
export interface HostAgent {
  /** The engine's id for the agent; the identity a scope names. */
  readonly id: string;
  /** The engine's display name, falling back to the id when it named none. */
  readonly name: string;
  /** The agent's own description, when the engine reported one. */
  readonly description?: string;
}

/** Why a host could not read which agents its home lists. */
export type HostAgentListingFailure =
  /** The command was not answered: the channel threw or had no engine. */
  | "request-failed"
  /** The engine answered with its own refusal. */
  | "refused"
  /** The engine accepted the call but never answered it. */
  | "no-answer"
  /** The answer was not a listing this build can read. */
  | "malformed"
  /** The home or the child activation changed while the listing was read. */
  | "stale"
  /** The host has no home to read a listing from. */
  | "home-unknown";

/**
 * What one listing read produced.
 *
 * A failure carries the host's detail so a caller can name the failure in a
 * sentence: `agents` is never an empty array standing in for a read that did
 * not happen.
 */
export type HostAgentListing =
  | { readonly ok: true; readonly agents: readonly HostAgent[] }
  | {
      readonly ok: false;
      readonly reason: HostAgentListingFailure;
      /** Non-empty: what could not be read, in English ASCII. */
      readonly detail: string;
    };

/** A diagnostic sink: codes and counts, never agent content. */
export type HostAgentLog = (code: string, detail?: Record<string, unknown>) => void;

/** The message of a caught value, or a fallback when it carries none. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}

/** @param reason the failure @param detail the host's account @returns the failure */
function failed(reason: HostAgentListingFailure, detail: string): HostAgentListing {
  return { ok: false, reason, detail };
}

/**
 * Read one agent listing reply as the agents a home lists.
 *
 * Pure, and total: a missing answer, a refusal, a receipt without an answer and
 * an answer the shared decoder refuses each become their own failure instead of
 * an exception or an empty listing.
 *
 * @param reply the command's answer, or `null` when the call did not return one
 * @returns the listing, or why it could not be read
 */
export function readHostAgentListing(reply: CommandReply | null): HostAgentListing {
  if (reply === null) return failed("request-failed", "the agent listing request failed");

  if (!reply.ok) {
    return failed("refused", reply.engineText ?? reply.detail ?? reply.code);
  }

  if (reply.completion !== "answered") {
    return failed("no-answer", "the engine accepted the agent listing but sent no answer");
  }

  const decoded = decodeAgentList(reply.data);

  if (!decoded.ok) {
    return failed("malformed", "the engine sent an agent listing this host could not read");
  }

  const agents: HostAgent[] = decoded.value.map((agent) => ({
    id: agent.id,
    name: agent.name,
    ...(agent.description === undefined ? {} : { description: agent.description }),
  }));

  return { ok: true, agents };
}

/**
 * The slice of the workspace runtime a listing read needs.
 *
 * Structural on purpose: this module never names the controller contract, and a
 * production composition passes the runtime it already owns while a test passes
 * a fake. The home and generation are the ones the running child serves.
 */
export interface SearchScopeAgentSource {
  /** The home and activation the running child actually serves. */
  connection(): { readonly home: string; readonly generation: number; readonly phase: string };
  /** Send one call to the child serving `home`; the runtime fences the home. */
  invoke(home: string, call: CommandCall): Promise<CommandReply>;
}

/** One read of the agents in force, as the scope policy asks for them. */
export type HostAgentLister = () => Promise<HostAgentListing>;

/** What one lister is built from. */
export interface HostAgentListerOptions {
  /** The workspace runtime the listing is read through. */
  readonly source: SearchScopeAgentSource;
  /** Diagnostic sink. */
  readonly log?: HostAgentLog;
}

/**
 * Build the listing read the scope policy consults before it offers a widening.
 *
 * Nothing is cached: a scope is confirmed against the listing of the home in
 * force at that moment, and a cached listing would let a home that lost an
 * agent keep offering it.
 *
 * @param options the workspace runtime and the diagnostic sink
 * @returns a function that reads one listing, answering failures as values
 */
export function createHostAgentLister(options: HostAgentListerOptions): HostAgentLister {
  const log = options.log ?? ((): void => undefined);

  return async (): Promise<HostAgentListing> => {
    let before: { readonly home: string; readonly generation: number };

    try {
      before = options.source.connection();
    } catch {
      return failed("home-unknown", "the engine connection could not be read");
    }

    if (typeof before.home !== "string" || before.home.trim() === "") {
      return failed("home-unknown", "no engine home is in force");
    }

    let reply: CommandReply;

    try {
      reply = await options.source.invoke(before.home, { capability: AGENT_LIST, body: {} });
    } catch (error) {
      return failed("request-failed", messageOf(error, "the agent listing request failed"));
    }

    let after: { readonly home: string; readonly generation: number };

    try {
      after = options.source.connection();
    } catch {
      return failed("home-unknown", "the engine connection could not be read");
    }

    if (after.home !== before.home || after.generation !== before.generation) {
      log("SEARCH_SCOPE_AGENTS_STALE", {});

      return failed(
        "stale",
        "the engine home or connection changed while the agent listing was read",
      );
    }

    const listing = readHostAgentListing(reply);

    if (!listing.ok) log("SEARCH_SCOPE_AGENTS_UNREADABLE", { reason: listing.reason });

    return listing;
  };
}
