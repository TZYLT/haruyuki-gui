/**
 * The model control the conversation page renders, as a narrow transport.
 *
 * Why the reading types live in the core package
 *   Which field of which entity states a model is a property of the wire, not
 *   of this renderer: both shells must read the engine's three places the same
 *   way. `@haruyuki/core` owns that reading and its types; this module re-exports
 *   them so page code keeps importing one module, and keeps the transport
 *   interface, which is this renderer's own contract with whichever shell
 *   mounted it.
 *
 * Why the subpath rather than the package root
 *   The root entry also publishes the supervision and engine surfaces, whose
 *   modules need Node's globals. A renderer type-check would then have to know
 *   them for a page that only names a model. The subpath is the reading alone.
 *
 * Why the selection type is renamed on the way out
 *   The core package already publishes a `ModelSelection` for the provider
 *   settings picker, which is a different value (an answer about a provider's
 *   model list). The conversation's selection keeps its page-facing name here so
 *   the page contract did not move when the implementation did.
 */

import type {
  ConversationModel,
  ConversationModelOption,
  ConversationModelResult,
  ConversationModelSelection as ModelSelection,
} from "@haruyuki/core/conversation/model";

export type {
  ConversationModel,
  ConversationModelOption,
  ConversationModelResult,
  ModelEffort,
  ConversationModelSelection as ModelSelection,
} from "@haruyuki/core/conversation/model";

/** The verbs a model picker calls, answered by the shell that mounted it. */
export interface ConversationModelTransport {
  readonly read: () => Promise<ConversationModelResult<ConversationModel>>;
  readonly list: () => Promise<ConversationModelResult<readonly ConversationModelOption[]>>;
  readonly write: (
    selection: ModelSelection,
  ) => Promise<ConversationModelResult<ConversationModel>>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly isWriting: () => boolean;
}
