/**
 * The `topic.list` IO shape as a compile-time tripwire.
 *
 * Same contract as the frame body's tripwire: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read
 * by `tsc`, and its only job is to fail the build when the shape of the topic
 * read changes.
 *
 * The capability table registers `topic.list`; the snapshot carries its fields;
 * but neither of those notices when the typed row drifts. Adding, removing or
 * renaming a field makes `Equal` resolve to `false`, and `Expect<false>` is a
 * compile error -- which is the difference between a signed surface and a
 * checklist nobody reads.
 *
 * To see it fail: delete `context_message_count` from `TopicListOutput` and run
 * the package typecheck; restore it and the typecheck is green again.
 */

import type {
  TopicBlock,
  TopicIo,
  TopicListInput,
  TopicListOutput,
  TopicMarker,
} from "../topic.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** Every request field the wire accepts, spelled out in one place. */
type InputKeys = "agent_id" | "conversation_id";

type InputExact = Expect<Equal<keyof TopicListInput, InputKeys>>;

/** `agent_id` is optional: a listed conversation resolves its own owner. */
type AgentIdOptional = Expect<Equal<TopicListInput["agent_id"], string | undefined>>;

/** `conversation_id` is the one field a read cannot do without. */
type ConversationIdRequired = Expect<Equal<TopicListInput["conversation_id"], string>>;

/** Every reply field, including the refusal's `error`. */
type OutputKeys =
  "blocks" | "context_message_count" | "conversation_id" | "error" | "markers" | "success";

type OutputExact = Expect<Equal<keyof TopicListOutput, OutputKeys>>;

/** Both lists are always present and read-only, never `undefined`. */
type MarkersAlwaysPresent = Expect<Equal<TopicListOutput["markers"], readonly TopicMarker[]>>;

type BlocksAlwaysPresent = Expect<Equal<TopicListOutput["blocks"], readonly TopicBlock[]>>;

/** The reply is a read, not a write: `success` stays a plain boolean. */
type SuccessBoolean = Expect<Equal<TopicListOutput["success"], boolean>>;

/** The typed rows are keyed by the capability names the table registers. */
type RowKeyed = Expect<Equal<keyof TopicIo, "topic.index" | "topic.list" | "topic.mark">>;

type RowShape = Expect<Equal<keyof TopicIo["topic.list"], "input" | "output">>;

export type TopicIoContractTripwire =
  | InputExact
  | AgentIdOptional
  | ConversationIdRequired
  | OutputExact
  | MarkersAlwaysPresent
  | BlocksAlwaysPresent
  | SuccessBoolean
  | RowKeyed
  | RowShape;
