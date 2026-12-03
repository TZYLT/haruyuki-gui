import type { REASONING_EFFORTS, CapabilityInput } from "@haruyuki/protocol";

export type ModelEffort = (typeof REASONING_EFFORTS)[number];
export type ModelSelection = Pick<
  CapabilityInput<"model.update">["payload"],
  "reasoning_effort"
> & {
  readonly model_id: string;
  readonly model_handle: string;
};

export interface ConversationModel {
  readonly handle: string | null;
  readonly effort: ModelEffort | null;
  readonly scope: "agent" | "conversation";
}

export interface ConversationModelOption {
  readonly id: string;
  readonly handle: string;
  readonly label: string;
  readonly effort: ModelEffort | null;
  readonly effortOverrides: readonly (ModelEffort | null)[];
  readonly isDefault: boolean;
}

export type ConversationModelResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

export interface ConversationModelTransport {
  readonly read: () => Promise<ConversationModelResult<ConversationModel>>;
  readonly list: () => Promise<ConversationModelResult<readonly ConversationModelOption[]>>;
  readonly write: (
    selection: ModelSelection,
  ) => Promise<ConversationModelResult<ConversationModel>>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly isWriting: () => boolean;
}
