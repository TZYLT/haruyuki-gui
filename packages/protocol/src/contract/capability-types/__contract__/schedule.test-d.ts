/**
 * The `schedule` IO shapes as compile-time tripwires.
 *
 * Same contract as the topic read's tripwire: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read
 * by `tsc`, and its only job is to fail the build when the shape of a schedule
 * row changes.
 *
 * The capability table registers the ten rows and the snapshot carries their
 * request fields, but neither notices when the typed row drifts. Adding,
 * removing or renaming a field makes `Equal` resolve to `false`, and
 * `Expect<false>` is a compile error.
 *
 * To see it fail: add a field to `ScheduleDeleteInput` and run the package
 * typecheck; remove it and the typecheck is green again.
 */

import type {
  ScheduleAddInput,
  ScheduleDeleteAllInput,
  ScheduleDeleteInput,
  ScheduleIo,
  ScheduleListInput,
  ScheduleListOutput,
  ScheduleResumeInput,
  ScheduleRunsInput,
  ScheduleTask,
  ScheduleTaskIdInput,
  ScheduleTriggerOutput,
  ScheduleUpdateInput,
} from "../schedule.js";
import type { CapabilityInput, CapabilityOutput } from "../types.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** Every row the table registers, keyed exactly as the capabilities are named. */
type RowKeyed = Expect<
  Equal<
    keyof ScheduleIo,
    | "schedule.add"
    | "schedule.delete"
    | "schedule.deleteAll"
    | "schedule.get"
    | "schedule.list"
    | "schedule.pause"
    | "schedule.resume"
    | "schedule.runs"
    | "schedule.trigger"
    | "schedule.update"
  >
>;

/** Every row is an input/output pair. */
type RowShape = Expect<Equal<keyof ScheduleIo["schedule.add"], "input" | "output">>;

/** `cron_list`'s two filters are optional, so a bare list reads the whole store. */
type ListFiltersOptional = Expect<
  Equal<ScheduleListInput["agent_id"] | ScheduleListInput["conversation_id"], string | undefined>
>;

/** `cron_add` requires the owning agent: it is a body field, not a runtime scope. */
type AddAgentRequired = Expect<Equal<ScheduleAddInput["agent_id"], string>>;

/** `cron_update` is a partial patch: only the id survives as a requirement. */
type UpdateIdOnlyRequired = Expect<
  Equal<
    keyof ScheduleUpdateInput,
    | "task_id"
    | "name"
    | "description"
    | "conversation_id"
    | "cron"
    | "timezone"
    | "recurring"
    | "prompt"
    | "scheduled_for"
    | "task_type"
    | "payload"
    | "target"
    | "permission"
    | "catch_up"
    | "timeout_minutes"
    | "wait_minutes"
  >
>;

/** The six rows that name one task carry nothing else but the resume instant. */
type TaskIdKeys = Expect<Equal<keyof ScheduleTaskIdInput, "task_id">>;

type DeleteIdKeys = Expect<Equal<keyof ScheduleDeleteInput, "task_id">>;

type ResumeKeys = Expect<Equal<keyof ScheduleResumeInput, "task_id" | "scheduled_for">>;

/** A whole-store delete takes the agent id the store is keyed by. */
type DeleteAllKeys = Expect<Equal<keyof ScheduleDeleteAllInput, "agent_id">>;

/** The run log is paged and the last page says so with `nextOffset: null`. */
type RunsKeys = Expect<Equal<keyof ScheduleRunsInput, "task_id" | "limit" | "offset" | "run_id">>;

/** `tasks` is always present, so a list refusal still reads one shape. */
type ListTasksAlwaysPresent = Expect<Equal<ScheduleListOutput["tasks"], readonly ScheduleTask[]>>;

/** A read-time projection: a plain write receipt never carries it. */
type NextRunIsOptional = Expect<Equal<ScheduleTask["next_run_at"], string | null | undefined>>;

/**
 * The trigger receipt names the run it produced, in the same vocabulary the run
 * log filters by, and carries the post-run task projection.
 */
type TriggerReplyKeys = Expect<
  Equal<keyof ScheduleTriggerOutput, "success" | "found" | "task" | "run_id" | "error">
>;

type TriggerRunIdOptional = Expect<Equal<ScheduleTriggerOutput["run_id"], string | undefined>>;

type TriggerRunIdIsRunFilter = Expect<
  Equal<ScheduleTriggerOutput["run_id"], ScheduleRunsInput["run_id"]>
>;

type TriggerTaskMayBeAbsent = Expect<
  Equal<ScheduleTriggerOutput["task"], ScheduleTask | undefined>
>;

/** The trigger row keeps the bare task-id body: the run id is an answer, not a field. */
type TriggerBodyKeys = Expect<Equal<keyof CapabilityInput<"schedule.trigger">, "task_id">>;

type TriggerOutputIsPublic = Expect<
  Equal<CapabilityOutput<"schedule.trigger">, ScheduleTriggerOutput>
>;

/** The agent-scoped delete-all reply echoes the agent and the count. */
type DeleteAllReplyKeys = Expect<
  Equal<
    keyof ScheduleIo["schedule.deleteAll"]["output"],
    "success" | "agent_id" | "deleted" | "error"
  >
>;

export type ScheduleIoContractTripwire =
  | RowKeyed
  | RowShape
  | ListFiltersOptional
  | AddAgentRequired
  | UpdateIdOnlyRequired
  | TaskIdKeys
  | DeleteIdKeys
  | ResumeKeys
  | DeleteAllKeys
  | RunsKeys
  | ListTasksAlwaysPresent
  | NextRunIsOptional
  | DeleteAllReplyKeys
  | TriggerReplyKeys
  | TriggerRunIdOptional
  | TriggerRunIdIsRunFilter
  | TriggerTaskMayBeAbsent
  | TriggerBodyKeys
  | TriggerOutputIsPublic;
