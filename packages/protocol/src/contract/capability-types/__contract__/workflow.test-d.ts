/**
 * The workflow run listing as a compile-time tripwire.
 *
 * Same contract as the topic read's tripwire: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read
 * by `tsc`, and its only job is to fail the build when the shape of the workflow
 * read changes.
 *
 * The capability table registers `workflow.executionsList`; the snapshot carries
 * its request fields; but neither notices when the typed row drifts. Adding,
 * removing or renaming a field makes `Equal` resolve to `false`, and
 * `Expect<false>` is a compile error.
 *
 * To see it fail: drop `retention_ms` from `WorkflowExecutionsListOutput` and
 * run the package typecheck; restore it and the typecheck is green again.
 */

import type {
  WorkflowAgent,
  WorkflowExecution,
  WorkflowExecutionsListInput,
  WorkflowExecutionsListOutput,
  WorkflowIo,
  WorkflowPhase,
} from "../workflow.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** No body beyond the scope the sender attaches: the row is a read. */
type InputEmpty = Expect<Equal<keyof WorkflowExecutionsListInput, never>>;

/** Every reply field, including the refusal's `error` and the retention window. */
type OutputKeys = "error" | "retention_ms" | "runs" | "success";

type OutputExact = Expect<Equal<keyof WorkflowExecutionsListOutput, OutputKeys>>;

/** The list is always present and read-only, so an empty window is `[]`. */
type RunsAlwaysPresent = Expect<
  Equal<WorkflowExecutionsListOutput["runs"], readonly WorkflowExecution[]>
>;

/** The reply is a read, not a write: `success` stays a plain boolean. */
type SuccessBoolean = Expect<Equal<WorkflowExecutionsListOutput["success"], boolean>>;

/** The window is milliseconds on every reply, failures included. */
type RetentionIsNumber = Expect<Equal<WorkflowExecutionsListOutput["retention_ms"], number>>;

/** A finished run reports its end; a running one reports `null`. */
type FinishedAtMayBeNull = Expect<Equal<WorkflowExecution["finished_at_ms"], number | null>>;

/** Only terminal statuses exist beyond the live one. */
type StatusMembers = Expect<Equal<WorkflowExecution["status"], "completed" | "failed" | "running">>;

/** The per-agent status is the launch lifecycle, not the run's. */
type AgentStatusMembers = Expect<
  Equal<WorkflowAgent["status"], "done" | "error" | "queued" | "running">
>;

/** A run hands back its phases, each with the agents that reported it. */
type PhasesCarryAgents = Expect<Equal<WorkflowPhase["agents"], readonly WorkflowAgent[]>>;

/** The typed rows are keyed by the capability names the table registers. */
type RowKeyed = Expect<Equal<keyof WorkflowIo, "workflow.executionsList">>;

type RowShape = Expect<Equal<keyof WorkflowIo["workflow.executionsList"], "input" | "output">>;

export type WorkflowIoContractTripwire =
  | InputEmpty
  | OutputExact
  | RunsAlwaysPresent
  | SuccessBoolean
  | RetentionIsNumber
  | FinishedAtMayBeNull
  | StatusMembers
  | AgentStatusMembers
  | PhasesCarryAgents
  | RowKeyed
  | RowShape;
