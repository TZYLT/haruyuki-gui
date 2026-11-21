#!/usr/bin/env node
/**
 * message-list - the history read: one request, one response, no model turn.
 *
 * This is the cheapest scenario in the catalogue and the only one that does not
 * need provider credentials: `conversation_messages_list` reads the records in
 * `HARUYUKI_HOME` and answers. Point it at the home
 * scripts/engine/fixtures-home.mjs generates (`record.mjs --home <dir>`) and the
 * response is the five-message conversation that home seeds; against the default
 * empty throwaway home the same command answers `messages: []`, which is valid
 * but shows a consumer nothing.
 *
 * The agent is named in `query.agent_id`: the wire command carries no `runtime`
 * field, so `conversation_id: "default"` alone does not say whose conversation
 * that is.
 */
import { AGENT_ID, CONVERSATION_ID } from "../fixtures-home.mjs";

export const name = "message-list";
export const description =
  "Read the five-message conversation of the generated fixture home; proves conversation_messages_list_response.";
export const commands = [
  {
    type: "conversation_messages_list",
    request_id: "r-1",
    conversation_id: CONVERSATION_ID,
    query: { agent_id: AGENT_ID, limit: 50 },
  },
];
export default { name, description, commands };
