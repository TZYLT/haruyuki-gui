/**
 * Who may widen a message search past one agent, and what a returned hit must
 * still prove before a surface shows or opens it.
 *
 * Why the rule is a module of its own
 *   The renderer route already asks one question -- "did the host grant the
 *   widening?" -- and answers `all-agents-not-authorized` when the answer is no.
 *   What the route cannot own is how the host arrives at that answer: the request
 *   must have been explicit, the host must know which home it is authorizing, and
 *   the permission port for that home must confirm that every agent there is
 *   readable. Written as a closure inside one shell's wiring, that rule drifts the
 *   moment the other shell needs it, so it lives here as data and pure functions.
 *   Nothing below imports Electron, a renderer module or the command layer, so
 *   another host can make the same decision without copying it.
 *
 * Why both keys are required
 *   Neither half grants on its own. A flag in a payload is not a reader asking
 *   for a wider answer, and a permission port says only that the home may be read
 *   that way -- never that this reader chose it. The flag half is read strictly at
 *   the route (a literal `all_agents: true`; an omitted or non-boolean value is
 *   not a request for a widening), so this module takes it as an input instead of
 *   parsing a payload. The result names the missing half, so a host can log a
 *   reason instead of guessing one.
 *
 * Why the grant is a factory over a getter
 *   A window can switch homes, and the permission belongs to the home in force
 *   when the search is asked for. The factory therefore reads the home on every
 *   call instead of capturing one string at composition time, so a grant composed
 *   before the first runtime came up is still correct afterwards, and a stale home
 *   cannot keep a widening open.
 *
 * What "restricted" means here
 *   The shared search action answers for one agent or, when widened, for every
 *   agent; it has no form for "this set of visible agents". A request without the
 *   grant therefore stays in the one agent the pane's claim verified, and a stated
 *   widening without the grant is refused rather than silently narrowed. The host
 *   does not split the search into one query per agent it can see: that would be a
 *   transport loop pretending to be the capability's restricted form, and its
 *   result order would no longer be the engine's. A host that needs that shape
 *   must first add it to the shared action; this module will not fake it.
 *
 * Why a frame the engine accepts is not a grant
 *   The engine does not verify that a widened request was authorized by anyone: a
 *   frame carrying no agent is answered as long as the rest of it is well formed.
 *   That is a property of the far end, not a permission. Sending a widening under
 *   a scope nobody granted -- an empty runtime, a made-up conversation id, the
 *   built-in `default` conversation borrowed from one agent, or any other scope
 *   whose only purpose is to make the engine answer -- would return every agent's
 *   messages to a reader who only ever chose one. It is therefore forbidden here
 *   even in the cases where it would work: the grant has to come from the reader
 *   stating the widening and the permission port confirming that this home may be
 *   read that way, and from nothing else. A build that has no such grant does not
 *   search every agent; it says so and searches the one agent it was given.
 *
 * Why a hit's triple is re-read after the answer
 *   The route forwards a reading without rebuilding its hits, and a surface
 *   navigates to a hit by the agent, conversation and message it names. A hit that
 *   does not prove all three can be neither attributed nor opened, so it is
 *   dropped and counted in the reading's `unattributed` total rather than shown
 *   with a guessed owner. It is deliberately not counted as `hidden`: hidden means
 *   the reader may not see it, while unattributed means this build cannot say
 *   where it belongs.
 */

/* ------------------------------------------------------------------------- */
/* The decision                                                              */
/* ------------------------------------------------------------------------- */

/** Why a widening was not authorized. */
export type SearchAllAgentsDenial =
  /** The caller never stated `all_agents: true`; nothing was widened. */
  | "not-selected"
  /** The host does not know which home the search would run in. */
  | "home-unknown"
  /** The host has no permission port, so no home can be confirmed. */
  | "permission-port-absent"
  /** The permission port answered that the home is not readable this way. */
  | "permission-refused"
  /** The permission port could not answer; an unanswered policy is a refusal. */
  | "permission-failed";

/**
 * One decision: both keys were present and the permission granted, or the one
 * fact that was missing.
 */
export type SearchAllAgentsDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly denial: SearchAllAgentsDenial };

/**
 * The host's answer for one home.
 *
 * The host supplies whatever it already trusts: an account capability, a policy
 * file, a settings choice. This module only calls it, so the permission keeps one
 * definition per host instead of one per search surface.
 */
export interface SearchAllAgentsPermissionPort {
  /** @param home the engine home the search would run in @returns whether every agent there is readable */
  readonly isAllAgentsReadable: (home: string) => boolean;
}

/** The three facts one decision is made from. */
export interface SearchAllAgentsInputs {
  /** `true` only when the request stated the widening literally. */
  readonly declared: boolean;
  /** The home the search would run in, or `null` when the host has none. */
  readonly home: string | null;
  /** The permission port for that home, or `null` when the host wired none. */
  readonly permissions: SearchAllAgentsPermissionPort | null;
}

/**
 * @param denial the missing key
 * @returns the refusal naming it
 */
function denied(denial: SearchAllAgentsDenial): SearchAllAgentsDecision {
  return { allowed: false, denial };
}

/**
 * Decide one request for a widened search.
 *
 * Pure: every value of the three fields is either a grant or a named refusal, so
 * a caller never has to interpret a boolean. The order of the checks is part of
 * the answer: an unasked widening is reported as unasked even when the host also
 * has no home, because the reader's missing choice is the fact the surface can
 * act on.
 *
 * A permission port that throws is a refusal, never a grant: a policy that cannot
 * answer must not widen a search, and a throw is not an implicit yes.
 *
 * @param inputs the request's declaration and the host's permission facts
 * @returns the grant or the refusal naming the missing half
 */
export function decideSearchAllAgents(inputs: SearchAllAgentsInputs): SearchAllAgentsDecision {
  if (inputs.declared !== true) return denied("not-selected");

  const home = inputs.home;

  if (typeof home !== "string" || home.trim() === "") return denied("home-unknown");

  const permissions = inputs.permissions;

  if (permissions === null) return denied("permission-port-absent");

  try {
    return permissions.isAllAgentsReadable(home) === true
      ? { allowed: true }
      : denied("permission-refused");
  } catch {
    return denied("permission-failed");
  }
}

/* ------------------------------------------------------------------------- */
/* The injectable grant                                                      */
/* ------------------------------------------------------------------------- */

/**
 * What the injectable grant reads on every call.
 *
 * The getter, rather than a home string, keeps a home switch meaningful: the
 * grant a surface may use now is the grant for the home that is current now.
 */
export interface SearchAllAgentsPolicyPorts {
  /** @returns the home in force, or `null` before one is known */
  readonly home: () => string | null;
  /** The permission port for that home, or `null` when the host wired none. */
  readonly permissions: SearchAllAgentsPermissionPort | null;
}

/**
 * Build the function the search route and the action both consult.
 *
 * The callers of this grant (the route's `allAgentsAllowed` and the action's)
 * only ever ask after a payload stated the widening literally, so the declaration
 * key is already established at that seam and is passed as `true` here. A caller
 * that needs the whole rule -- including an unasked request -- calls
 * {@link decideSearchAllAgents} instead.
 *
 * A throwing home getter reads as an unknown home; a permission port that throws
 * reads as a refusal. Both are `false`, so an unanswerable host can never widen.
 *
 * @param ports the current home and its permission port
 * @returns a function that answers whether the host grants the widening
 */
export function createSearchAllAgentsPolicy(ports: SearchAllAgentsPolicyPorts): () => boolean {
  return () => {
    let home: string | null = null;

    try {
      const current: unknown = ports.home();
      home = typeof current === "string" ? current : null;
    } catch {
      home = null;
    }

    return decideSearchAllAgents({ declared: true, home, permissions: ports.permissions }).allowed;
  };
}

/* ------------------------------------------------------------------------- */
/* The returned hit                                                          */
/* ------------------------------------------------------------------------- */

/**
 * The one identity a hit must prove: agent, conversation, message.
 *
 * The same three ids a reader needs to attribute a row and to open it, and the
 * same triple the shared decoder builds. A hit missing any of them is not a
 * narrower hit; it is a hit this build cannot place.
 */
export interface SearchHitTriple {
  readonly agentId: string;
  readonly conversationId: string;
  readonly messageId: string;
}

/**
 * @param value the value to read @returns the non-blank string, or `null`
 */
function readId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Read the triple a returned hit proves.
 *
 * The hit is the action's decoded shape (`{ triple, createdAt, ... }`), not the
 * engine's raw result record: a raw record is the decoder's input, and reading
 * the ids from it here would create a second decode with its own rules. A value
 * that is not a record, or whose triple is not a record of three non-blank
 * strings, answers `null` -- never a partially filled triple.
 *
 * Length ceilings stay with the decoder that reads the wire; this function's job
 * is attribution, and a blank id is the only emptiness that matters here.
 *
 * @param hit the value a reading carried
 * @returns the triple, or `null` when the hit cannot prove one
 */
export function readSearchHitTriple(hit: unknown): SearchHitTriple | null {
  if (typeof hit !== "object" || hit === null || Array.isArray(hit)) return null;

  const triple = (hit as Record<string, unknown>)["triple"];

  if (typeof triple !== "object" || triple === null || Array.isArray(triple)) return null;

  const record = triple as Record<string, unknown>;
  const agentId = readId(record["agentId"]);
  const conversationId = readId(record["conversationId"]);
  const messageId = readId(record["messageId"]);

  if (agentId === null || conversationId === null || messageId === null) return null;

  return { agentId, conversationId, messageId };
}

/**
 * The reading fields this attribution step reads and answers.
 *
 * Structural, not imported from the route: a host can apply the same re-check to
 * a reading it forwards itself, and the module stays free of the route's types.
 * `hits` is `unknown` on purpose -- the point of the re-check is that a value
 * crossing a port is not trusted by its declared type.
 */
export interface SearchReadingAttribution {
  readonly hits: readonly unknown[];
  readonly empty: boolean;
  readonly hidden: number;
  readonly unattributed: number;
}

/**
 * Keep only the hits that prove their triple, and count the rest.
 *
 * Kept hits are passed through untouched (the same objects, in the engine's
 * order): this step does not decode, trim or rebuild what the action already
 * read. A dropped hit increments `unattributed`, so the loss stays visible to
 * the surface instead of becoming "the engine matched nothing". `empty` is
 * recomputed from what survived, matching the decoder's own rule that `empty`
 * describes the hits a reader can see, not the raw result count.
 *
 * @param reading the reading a search settled to
 * @returns the reading with only attributable hits
 */
export function searchReadingWithAttributableHits(
  reading: SearchReadingAttribution,
): SearchReadingAttribution {
  const hits: unknown[] = [];
  let dropped = 0;

  for (const hit of reading.hits) {
    if (readSearchHitTriple(hit) === null) {
      dropped += 1;
      continue;
    }

    hits.push(hit);
  }

  return {
    hits,
    empty: hits.length === 0,
    hidden: reading.hidden,
    unattributed: reading.unattributed + dropped,
  };
}
