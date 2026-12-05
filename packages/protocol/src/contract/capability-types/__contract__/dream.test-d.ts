/**
 * The dream rows as compile-time tripwires.
 *
 * Same contract as the topic read's tripwire: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read
 * by `tsc`, and its only job is to fail the build when a dream row, its reply or
 * a dream settings field changes.
 *
 * The dream surface has no domain of its own in the closed capability
 * vocabulary: its three settings-managed wires are registered as
 * `settings.getDreamStatus` / `settings.getDream` / `settings.setDream`, and its
 * three queue operations as `queue.dreamNotesList` / `queue.dreamNoteAppend` /
 * `queue.dreamNoteRemove`. This file proves those six names are exactly the rows
 * present, so a row cannot quietly move to another domain or disappear.
 *
 * To see it fail: add a field to `DreamSettingsPatch` and run the package
 * typecheck; remove it and the typecheck is green again.
 */

import type {
  DreamNote,
  QueueDreamNoteAppendInput,
  QueueDreamNoteRemoveInput,
  QueueDreamNotesListInput,
  QueueIo,
} from "../queue.js";
import type {
  DreamSettingsPatch,
  DreamSettingsSnapshot,
  DreamStatusSnapshot,
  SettingsGetDreamInput,
  SettingsGetDreamOutput,
  SettingsGetDreamStatusInput,
  SettingsGetDreamStatusOutput,
  SettingsIo,
  SettingsSetDreamInput,
  SettingsSetDreamOutput,
} from "../settings.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** The three settings-managed dream rows are registered under their names. */
type SettingsRows = Expect<
  Equal<
    Extract<
      keyof SettingsIo,
      "settings.getDream" | "settings.getDreamStatus" | "settings.setDream"
    >,
    "settings.getDream" | "settings.getDreamStatus" | "settings.setDream"
  >
>;

/** The three queue rows are registered under their names. */
type QueueRows = Expect<
  Equal<
    Extract<
      keyof QueueIo,
      "queue.dreamNoteAppend" | "queue.dreamNoteRemove" | "queue.dreamNotesList"
    >,
    "queue.dreamNoteAppend" | "queue.dreamNoteRemove" | "queue.dreamNotesList"
  >
>;

/** Both reads send nothing but the runtime scope (envelope). */
type StatusBodyEmpty = Expect<Equal<keyof SettingsGetDreamStatusInput, never>>;

type SettingsBodyEmpty = Expect<Equal<keyof SettingsGetDreamInput, never>>;

type NotesBodyEmpty = Expect<Equal<keyof QueueDreamNotesListInput, never>>;

/** A patch may name the storage layer; the settings body is required. */
type SetBodyKeys = Expect<Equal<keyof SettingsSetDreamInput, "scope" | "settings">>;

/** The reply is always the resolved snapshot, and it may be `null` on a refusal. */
type GetSettingsReplyKeys = Expect<
  Equal<keyof SettingsGetDreamOutput, "success" | "settings" | "error">
>;

type GetSettingsMayBeNull = Expect<
  Equal<SettingsGetDreamOutput["settings"], DreamSettingsSnapshot | null>
>;

type SetSettingsMayBeNull = Expect<
  Equal<SettingsSetDreamOutput["settings"], DreamSettingsSnapshot | null>
>;

type StatusReplyKeys = Expect<
  Equal<keyof SettingsGetDreamStatusOutput, "success" | "status" | "error">
>;

type StatusMayBeNull = Expect<
  Equal<SettingsGetDreamStatusOutput["status"], DreamStatusSnapshot | null>
>;

/** The status answer carries the switch, the live run, the next wake and the last run. */
type StatusSnapshotKeys = Expect<
  Equal<keyof DreamStatusSnapshot, "enabled" | "running" | "nextEligibleAt" | "lastRun">
>;

/** A patch covers every knob the read snapshot has, except the agent it names. */
type PatchKeys = Expect<
  Equal<
    keyof DreamSettingsPatch,
    | "enabled"
    | "permissionMode"
    | "idleWindows"
    | "silenceMinutes"
    | "pressureThreshold"
    | "budgetFactor"
    | "maxPerRun"
    | "maxPerDay"
    | "timeLimitMinutes"
    | "tiers"
    | "autoTrigger"
    | "overBudgetApprovals"
  >
>;

/** Each patch field is optional, so a caller writes only what it changes. */
type PatchIsPartial = Expect<Equal<DreamSettingsPatch["enabled"], boolean | undefined>>;

/** Notes: an append carries text, a remove carries the id. */
type AppendKeys = Expect<Equal<keyof QueueDreamNoteAppendInput, "text">>;

type RemoveKeys = Expect<Equal<keyof QueueDreamNoteRemoveInput, "note_id">>;

/** The stored note keeps the queue's own field names. */
type NoteKeys = Expect<
  Equal<
    keyof DreamNote,
    | "version"
    | "id"
    | "createdAt"
    | "author"
    | "text"
    | "source"
    | "claimedByRunId"
    | "claimedAt"
    | "lastAttemptRunId"
    | "lastOutcome"
  >
>;

export type DreamIoContractTripwire =
  | SettingsRows
  | QueueRows
  | StatusBodyEmpty
  | SettingsBodyEmpty
  | NotesBodyEmpty
  | SetBodyKeys
  | GetSettingsReplyKeys
  | GetSettingsMayBeNull
  | SetSettingsMayBeNull
  | StatusReplyKeys
  | StatusMayBeNull
  | StatusSnapshotKeys
  | PatchKeys
  | PatchIsPartial
  | AppendKeys
  | RemoveKeys
  | NoteKeys;
