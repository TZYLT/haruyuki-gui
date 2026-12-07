/**
 * Capability IO for the `message` family.
 *
 * `message.send` is the product's core action: its wire is `input` and its
 * acknowledgement is `input_accepted` (the one reply whose suffix is not
 * `_response`). Sending is `answered`; the turn itself continues as frames.
 */

import type { MessageCreate } from "@letta-ai/letta-client/resources/agents/agents";
import type { Message, MessageListParams } from "@letta-ai/letta-client/resources/agents/messages";

import type { ApprovalResponseBody } from "./engine-domain.js";

/** One message to create; the client id lets a UI reconcile its optimistic row. */
export type CreateMessagePayload = MessageCreate & {
  readonly client_message_id?: string;
};

/** What `message.send` accepts (`protocol_v2.ts:679-710`). */
export type InputPayload =
  | {
      readonly kind: "create_message";
      readonly messages: readonly CreateMessagePayload[];
      readonly image_failure_mode?: "strict" | "drop";
      readonly client_tool_allowlist?: readonly string[];
    }
  | ({ readonly kind: "approval_response" } & ApprovalResponseBody);

export interface MessageAbortInput {
  readonly run_id?: string | null;
}

export type MessageListQuery = MessageListParams & {
  /** Include messages outside the active context window (for example pre-compaction history). */
  readonly include_out_of_context?: boolean;
};

export interface MessageListInput {
  readonly conversation_id: string;
  readonly query?: MessageListQuery;
}

export interface MessageSendInput {
  readonly payload: InputPayload;
}

export interface MessageAbortOutput {
  /** True when an active turn or pending approval was interrupted. */
  readonly aborted: boolean;
}

export interface MessageListOutput {
  readonly messages: readonly Message[];
  /** Oldest message id, for loading older history. */
  readonly next_before: string | null;
  readonly has_more: boolean;
}

export type MessageSendOutput = {
  readonly accepted: boolean;
  readonly disposition?: "started" | "queued";
};

/** The three search modes the engine's inbound guard accepts. */
export type MessageSearchMode = "fts" | "vector" | "hybrid";

/**
 * What `message.search` accepts.
 *
 * The runtime object is not part of this body: the scope is attached by the
 * sender, and the wire deliberately has no top-level `agent_id` so a client
 * cannot widen the search silently. `all_agents` is that widening and only the
 * literal `true` asks for it; `conversation_id` narrows rather than widens.
 */
export interface MessageSearchInput {
  readonly query: string;
  readonly search_mode?: MessageSearchMode;
  readonly limit?: number;
  readonly conversation_id?: string;
  readonly start_date?: string;
  readonly end_date?: string;
  readonly all_agents?: boolean;
}

export interface MessageSearchOutput {
  /** Whole messages, in the engine's own order; the wire does not project them. */
  readonly results: readonly Message[];
}

export interface MessageIo {
  readonly "message.abort": {
    readonly input: MessageAbortInput;
    readonly output: MessageAbortOutput;
  };
  readonly "message.list": { readonly input: MessageListInput; readonly output: MessageListOutput };
  readonly "message.search": {
    readonly input: MessageSearchInput;
    readonly output: MessageSearchOutput;
  };
  readonly "message.send": { readonly input: MessageSendInput; readonly output: MessageSendOutput };
}
