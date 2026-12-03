/** The engine owner and id needed to address a conversation. */
export interface ConversationTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The title can be absent for a conversation that has no summary yet. */
export interface ConversationListRow extends ConversationTarget {
  readonly title: string | null;
  /** Timestamp used by the engine for its default activity order. */
  readonly activityAt?: string;
}

export type ConversationListPage =
  | {
      readonly ok: true;
      readonly rows: readonly ConversationListRow[];
      readonly next: string | null;
    }
  | { readonly ok: false; readonly reason: string };
