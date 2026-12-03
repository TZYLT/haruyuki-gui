/**
 * The desktop's draft key mapping.
 *
 * Invariant: within one engine home, a named conversation id is unique across
 * agents -- the engine allocates those ids from the home's own monotonic
 * counter, so one id names one conversation and no two agents can share it.
 * `default` is the only per-agent fixed alias, which is why it is the only id
 * this mapping scopes: every named id is stored as itself, exactly as the
 * default `draftKeyOf` would store it.
 *
 * A key space shared by several engine homes is outside this module's scope.
 * The draft store belongs to one home, and a second home belongs in its own
 * directory rather than in a second key shape here.
 */

const prefix = "desktop:agent-default:";

export function workspaceDraftKey(pair: {
  readonly agentId: string | null;
  readonly conversationId: string;
}): string {
  return pair.conversationId === "default" && pair.agentId
    ? prefix + encodeURIComponent(pair.agentId)
    : pair.conversationId;
}

export function scopedDefaultDraftOwner(key: string): string | null {
  if (!key.startsWith(prefix)) return null;
  try {
    const encoded = key.slice(prefix.length);
    const owner = decodeURIComponent(encoded);
    return owner !== "" && encodeURIComponent(owner) === encoded ? owner : null;
  } catch {
    return null;
  }
}
