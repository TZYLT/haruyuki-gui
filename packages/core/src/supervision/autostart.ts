/**
 * Windows per-home schedule autostart.
 *
 * The engine already registers one scheduled task under a fixed name for the
 * machine it runs on, and that registration is the engine's business. This
 * module is the shell half: a GUI shell may host several engine homes at once
 * (a work profile and a personal one, for example), so each home needs its own
 * task, its own launcher and a name that cannot collide with the engine's.
 *
 * Three rules shape the file.
 *
 * - **The task name is derived from the home, never from the shell.** The home
 *   is resolved to a real path and case-folded (Windows paths are
 *   case-insensitive), and the token is a digest of that canonical string. The
 *   same directory therefore names the same task no matter how the caller
 *   spelled it, while two different homes never share a task. The name is
 *   always `Haruyuki Schedule Tick <token>`, which can never equal the engine's
 *   fixed `Haruyuki Schedule Tick`.
 *
 * - **The launcher lives in the shell's own data directory.** The engine's
 *   launcher is `<home>/bin/schedule-tick.vbs`; writing there would put shell
 *   state inside the engine's home and would let two shells overwrite each
 *   other. The path is derived from an injected userData directory and carries
 *   the home token, so homes do not overwrite each other either.
 *
 * - **Every system call is injected and every decision is read back.** This
 *   module never spawns `schtasks` and never touches the filesystem by itself:
 *   the caller supplies `run` and `writeLauncher`. That is what makes the
 *   ownership and refusal rules testable without creating a real task. After a
 *   write the status is re-read from the task XML rather than assumed.
 *
 * Ownership is decided from the task's own definition: `/Query ... /XML` is
 * parsed for the `<Command>`/`<Arguments>` pair, and the launcher that pair
 * names must equal this identity's launcher path. A task under our name that
 * points somewhere else is `stale` and is never deleted: the shell may only
 * remove a task it can prove it wrote. A task whose XML cannot be parsed or
 * whose query fails with anything but "not found" is `unknown`, and removal
 * refuses just the same.
 *
 * The same payload also states which account the task runs as, which trigger it
 * uses and whether its definition is enabled. Those facts are read by
 * `./task-xml` and reported through {@link AutostartStatus.registration}; they
 * never decide ownership, because a task under our name that names another
 * launcher is `stale` no matter which account or period it also carries.
 *
 * The launcher is VBScript encoded as UTF-16LE with a byte-order mark. Two
 * reasons: `wscript.exe` is a GUI-subsystem host, so the every-minute tick
 * opens no console window (the engine reached the same conclusion), and a
 * BOM-marked UTF-16 script is read as Unicode by every Windows Script Host
 * version, so a userData or home path containing non-ASCII characters survives.
 * A UTF-8 file without a BOM is read as ANSI by the same host, which is the
 * silent corruption this encoding avoids.
 */

import { createHash } from "node:crypto";
import { win32 } from "node:path";

import {
  describeScheduledTaskRegistration,
  parseScheduledTaskRegistration,
  type ScheduledTaskRegistration,
} from "./task-xml";

/** Shared prefix of every name this module derives. */
export const AUTOSTART_TASK_NAME_PREFIX = "Haruyuki Schedule Tick";

/**
 * The engine's one fixed task name.
 *
 * The shell only reads this name to report it. It is not derived from a home,
 * it may point at a launcher this module did not write, and deleting it would
 * race the engine's own registration, so no function here creates or removes
 * it. Keeping the literal in one place means the read-only observation cannot
 * drift away from the name it observes.
 */
export const AUTOSTART_FIXED_TASK_NAME = AUTOSTART_TASK_NAME_PREFIX;

/** Hex characters per token: 64 bits, well inside Task Scheduler's limit. */
export const AUTOSTART_TOKEN_LENGTH = 16;

/** The token's alphabet; the task name must stay a plain ASCII identifier. */
export const AUTOSTART_TOKEN_PATTERN = /^[0-9a-z-]+$/;

/** Directory under the shell's userData directory that holds the launchers. */
export const AUTOSTART_LAUNCHER_SUBDIRECTORY = "autostart";

/** Launcher extension; VBScript is the host that runs without a console. */
export const AUTOSTART_LAUNCHER_EXTENSION = ".vbs";

/** GUI-subsystem script host: no console window for a one-minute tick. */
export const AUTOSTART_SCRIPT_HOST = "wscript.exe";

/** Arguments appended to the engine entry; matches the engine's own launcher. */
export const AUTOSTART_TICK_ARGUMENTS = ["schedule", "tick"] as const;

/** Task Scheduler schedule unit and interval: once a minute. */
export const AUTOSTART_SCHEDULE_UNIT = "MINUTE";
export const AUTOSTART_SCHEDULE_INTERVAL = "1";

/** Exit status and streams of one injected command. */
export interface AutostartRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Injected process runner. Tests supply a fake; the caller's wiring is the only
 * place that may spawn a process. A synchronous fake is allowed, which keeps the
 * test double a plain function.
 */
export type AutostartRunner = (
  args: readonly string[],
) => AutostartRunResult | Promise<AutostartRunResult>;

/** Everything a shell has to provide for this module to act on the machine. */
export interface AutostartDeps {
  run: AutostartRunner;
  /**
   * Writes the encoded launcher. The parent directory may not exist yet, so
   * the wiring creates it; this module never touches the filesystem itself.
   */
  writeLauncher: (path: string, bytes: Uint8Array) => void;
}

/** Input of {@link createAutostartIdentity}. */
export interface AutostartIdentityInput {
  /** The engine home this shell is hosting, as the caller knows it. */
  home: string;
  /** The shell's own data directory (its userData path), not the engine home. */
  userDataDir: string;
  /** Resolves junctions and short names; production passes `realpathSync`. */
  resolveRealPath: (path: string) => string;
}

/** The stable identity of one home's autostart registration. */
export interface AutostartIdentity {
  /** Real path of the home; written into the launcher's `HARUYUKI_HOME`. */
  home: string;
  /** Case-folded canonical path the token is derived from; never written out. */
  homeKey: string;
  /** Digest of {@link homeKey}; `[0-9a-f]`, a subset of the allowed alphabet. */
  token: string;
  /** `Haruyuki Schedule Tick <token>`. */
  taskName: string;
  /** Launcher under the shell's userData directory; unique per home. */
  launcherPath: string;
}

/** Input of {@link buildAutostartLauncher}. */
export interface AutostartLauncherInput {
  /** Real home path, normally {@link AutostartIdentity.home}. */
  home: string;
  /** The Electron executable the launcher starts in Node mode. */
  electronExecutable: string;
  /** The engine entry script inside the packaged application. */
  engineEntry: string;
}

/**
 * What one query found out about a task name.
 *
 * The three outcomes are deliberately separate: "absent" is the only state that
 * allows a removal to be skipped as already done, and "unknown" must never be
 * treated as "not found" because that would let a broken query look like a
 * clean removal.
 */
type TaskQuery =
  { kind: "present"; xml: string } | { kind: "absent" } | { kind: "unknown"; detail: string };

/** State of one home's own registration, as read back from Task Scheduler. */
export type AutostartState = "registered" | "absent" | "stale" | "unknown";

/** Read-only observation of the engine's fixed-name task. */
export type FixedNameTaskState = "present" | "absent" | "unknown";

/**
 * The task under this name, as the status report states it.
 *
 * The structured fields are the parsed definition; `summary` is one English
 * sentence naming the action, the run-as account and the stored period, so a
 * surface can show what was read without re-deriving it from the XML.
 */
export interface AutostartRegistration extends ScheduledTaskRegistration {
  /** One sentence naming the action, the account and the period. */
  summary: string;
}

/** Full status of one home's registration. */
export interface AutostartStatus {
  state: AutostartState;
  taskName: string;
  launcherPath: string;
  /** Launcher the task actually references; `null` when it is absent/unreadable. */
  registeredLauncher: string | null;
  /** True only for `registered`: the task references this identity's launcher. */
  owned: boolean;
  /** The engine's fixed-name task; observed, never modified. */
  fixedNameTask: FixedNameTaskState;
  /**
   * What the task XML states the task really is: action, run-as account, stored
   * trigger and definition switch, plus one sentence saying them.
   *
   * Present for `registered` and for `stale` -- a same-named task that runs
   * another launcher is still a definition worth reporting. `null` for `absent`
   * and for both kinds of `unknown`, because a failed query or an unreadable
   * payload must never be presented as a task definition.
   */
  registration: AutostartRegistration | null;
  /** Actionable English for a human; empty when nothing needs doing. */
  detail: string;
}

/** Result of registering one home. */
export interface AutostartRegisterResult {
  outcome: "registered" | "failed";
  /** `null` when the launcher write failed and no query was made. */
  status: AutostartStatus | null;
  detail: string;
}

/** Result of removing one home. */
export interface AutostartRemoveResult {
  outcome: "removed" | "already-absent" | "refused" | "failed";
  /** `null` only when no query could be made at all. */
  status: AutostartStatus | null;
  detail: string;
}

// ── Identity ───────────────────────────────────────────────────────

/**
 * Canonical form of a Windows path, for comparison and hashing.
 *
 * Separators become `\`, `..`/`.` segments are resolved, surrounding quotes are
 * dropped and trailing separators are removed. Case is preserved; callers that
 * need the case-insensitive form fold it with `toLowerCase`.
 */
export function normalizeWindowsPath(value: string): string {
  const unquoted = stripOuterQuotes(value.trim());
  if (unquoted.length === 0) return "";

  const normalized = win32.normalize(unquoted).replaceAll("/", "\\");
  const withoutTrailing = normalized.replace(/\\+$/u, "");
  return withoutTrailing.length === 0 ? normalized : withoutTrailing;
}

/** True when two Windows paths name the same location, ignoring case. */
export function sameWindowsPath(left: string, right: string): boolean {
  const leftPath = normalizeWindowsPath(left).toLowerCase();
  const rightPath = normalizeWindowsPath(right).toLowerCase();
  return leftPath.length > 0 && leftPath === rightPath;
}

/**
 * Derive one home's task identity.
 *
 * The same directory always produces the same token: the injected resolver
 * removes junctions and short names, and the case fold removes the spelling
 * difference Windows itself ignores. Two directories that really are different
 * produce different tokens because the digest input differs.
 *
 * Throws instead of returning a status: an unusable home or userData path is a
 * wiring bug, not a machine state, and there is no task to report on yet.
 */
export function createAutostartIdentity(input: AutostartIdentityInput): AutostartIdentity {
  const requestedHome = input.home.trim();
  if (requestedHome.length === 0) {
    throw new Error("Autostart identity needs a non-empty engine home path.");
  }

  const userDataDir = input.userDataDir.trim();
  if (userDataDir.length === 0) {
    throw new Error("Autostart identity needs a non-empty shell userData directory.");
  }

  let resolvedHome: string;
  try {
    resolvedHome = input.resolveRealPath(requestedHome).trim();
  } catch (error) {
    throw new Error(
      `Cannot resolve engine home "${requestedHome}" to a real path: ${messageOf(error)}`,
    );
  }
  if (resolvedHome.length === 0) {
    throw new Error(`Resolving engine home "${requestedHome}" produced an empty path.`);
  }

  assertSingleLine(resolvedHome, "The resolved engine home");
  assertSingleLine(userDataDir, "The shell userData directory");

  const homeKey = normalizeWindowsPath(resolvedHome).toLowerCase();
  if (homeKey.length === 0) {
    throw new Error(`Engine home "${requestedHome}" has no usable canonical path.`);
  }

  const token = createHash("sha256")
    .update(homeKey, "utf8")
    .digest("hex")
    .slice(0, AUTOSTART_TOKEN_LENGTH);

  const launcherPath = win32.join(
    userDataDir,
    AUTOSTART_LAUNCHER_SUBDIRECTORY,
    `${token}${AUTOSTART_LAUNCHER_EXTENSION}`,
  );
  assertSingleLine(launcherPath, "The derived launcher path");

  return {
    home: resolvedHome,
    homeKey,
    token,
    taskName: `${AUTOSTART_TASK_NAME_PREFIX} ${token}`,
    launcherPath,
  };
}

// ── Launcher ───────────────────────────────────────────────────────

/**
 * Build the VBScript body of the per-home launcher.
 *
 * The body pins both environment variables the tick needs (`HARUYUKI_HOME`
 * selects the home, `ELECTRON_RUN_AS_NODE=1` makes the Electron binary run the
 * entry as plain Node), quotes every path through `Chr(34)` so spaces work, and
 * runs the command hidden and without waiting, exactly as the engine's own
 * launcher does.
 */
export function buildAutostartLauncher(input: AutostartLauncherInput): string {
  assertSingleLine(input.home, "The launcher home");
  assertSingleLine(input.electronExecutable, "The launcher executable");
  assertSingleLine(input.engineEntry, "The launcher engine entry");

  const quote = (value: string): string => `Chr(34) & ${vbString(value)} & Chr(34)`;
  const commandLine = [
    quote(input.electronExecutable),
    quote(input.engineEntry),
    vbString(` ${AUTOSTART_TICK_ARGUMENTS.join(" ")}`),
  ].join(" & ");

  return [
    "' Haruyuki per-home schedule autostart launcher.",
    "' Generated by the desktop shell; it is replaced when the task is re-registered.",
    'Set shell = CreateObject("WScript.Shell")',
    `shell.Environment("Process")("HARUYUKI_HOME") = ${vbString(input.home)}`,
    'shell.Environment("Process")("ELECTRON_RUN_AS_NODE") = "1"',
    `command = ${commandLine}`,
    "shell.Run command, 0, False",
    "",
  ].join("\r\n");
}

/**
 * Encode a launcher body as UTF-16LE with a byte-order mark.
 *
 * Windows Script Host reads a BOM-less file as ANSI, so a non-ASCII path would
 * be misread byte by byte. The BOM is what makes the encoding explicit and is
 * why the file is not written as UTF-8.
 */
export function encodeAutostartLauncher(script: string): Uint8Array {
  const bytes = new Uint8Array(2 + script.length * 2);
  bytes[0] = 0xff;
  bytes[1] = 0xfe;
  for (let index = 0; index < script.length; index += 1) {
    const code = script.charCodeAt(index);
    bytes[2 + index * 2] = code & 0xff;
    bytes[3 + index * 2] = code >> 8;
  }
  return bytes;
}

// ── schtasks command construction ──────────────────────────────────

/** Arguments of the owning task's XML query. */
export function buildSchtasksQueryArguments(taskName: string): readonly string[] {
  return ["/Query", "/TN", taskName, "/XML"];
}

/**
 * Arguments that create or replace one home's task.
 *
 * `/F` makes the call idempotent: the same home re-registering replaces the one
 * task instead of failing, and a changed launcher or entry takes effect. The
 * `/TR` value stays quoted because both the userData path and the home path may
 * contain spaces; `schtasks` stores `Command` and `Arguments` separately, which
 * is what {@link parseScheduledTaskXml} reads back.
 */
export function buildSchtasksCreateArguments(
  identity: Pick<AutostartIdentity, "taskName" | "launcherPath">,
): readonly string[] {
  return [
    "/Create",
    "/F",
    "/SC",
    AUTOSTART_SCHEDULE_UNIT,
    "/MO",
    AUTOSTART_SCHEDULE_INTERVAL,
    "/TN",
    identity.taskName,
    "/TR",
    `${AUTOSTART_SCRIPT_HOST} "${identity.launcherPath}"`,
  ];
}

/** Arguments that delete one home's task; the name is always the derived one. */
export function buildSchtasksDeleteArguments(taskName: string): readonly string[] {
  return ["/Delete", "/TN", taskName, "/F"];
}

// ── Task XML ───────────────────────────────────────────────────────

/**
 * The reading itself lives in `./task-xml`, next to the rest of the schema it
 * interprets; it is re-exported here so the supervision entry keeps one name
 * for the whole autostart surface and existing importers do not move.
 */
export {
  describeScheduledTaskRegistration,
  parseScheduledTaskRegistration,
  parseScheduledTaskXml,
  type ScheduledTaskAction,
  type ScheduledTaskPrincipal,
  type ScheduledTaskRegistration,
  type ScheduledTaskRepetition,
  type ScheduledTaskTrigger,
} from "./task-xml";

// ── Reading the registration ───────────────────────────────────────

/**
 * Read one home's status, plus the read-only observation of the engine's
 * fixed-name task.
 *
 * The shell's own task is queried first; the fixed name is a separate query
 * because a failure to observe it must not turn a healthy registration into an
 * error.
 */
export async function readAutostartStatus(
  deps: AutostartDeps,
  identity: AutostartIdentity,
): Promise<AutostartStatus> {
  const own = await queryTask(deps, identity.taskName);
  const fixed = await queryTask(deps, AUTOSTART_FIXED_TASK_NAME);

  const fixedNameTask: FixedNameTaskState =
    fixed.kind === "present" ? "present" : fixed.kind === "absent" ? "absent" : "unknown";

  if (own.kind === "absent") {
    return {
      state: "absent",
      taskName: identity.taskName,
      launcherPath: identity.launcherPath,
      registeredLauncher: null,
      owned: false,
      fixedNameTask,
      registration: null,
      detail: "",
    };
  }

  if (own.kind === "unknown") {
    return {
      state: "unknown",
      taskName: identity.taskName,
      launcherPath: identity.launcherPath,
      registeredLauncher: null,
      owned: false,
      fixedNameTask,
      registration: null,
      detail: own.detail,
    };
  }

  const parsed = parseScheduledTaskRegistration(own.xml);
  if (parsed === null) {
    return {
      state: "unknown",
      taskName: identity.taskName,
      launcherPath: identity.launcherPath,
      registeredLauncher: null,
      owned: false,
      fixedNameTask,
      registration: null,
      detail: `Task "${identity.taskName}" exists but its XML has no executable action, so the shell cannot tell which script it runs. Nothing was changed.`,
    };
  }

  const action = parsed.action;
  const registration: AutostartRegistration = {
    ...parsed,
    summary: describeScheduledTaskRegistration(parsed),
  };

  const owned = action.launcher !== null && sameWindowsPath(action.launcher, identity.launcherPath);
  if (owned) {
    return {
      state: "registered",
      taskName: identity.taskName,
      launcherPath: identity.launcherPath,
      registeredLauncher: action.launcher,
      owned: true,
      fixedNameTask,
      registration,
      detail: "",
    };
  }

  return {
    state: "stale",
    taskName: identity.taskName,
    launcherPath: identity.launcherPath,
    registeredLauncher: action.launcher,
    owned: false,
    fixedNameTask,
    registration,
    detail: `Task "${identity.taskName}" runs "${action.launcher ?? "(no readable launcher)"}" instead of "${identity.launcherPath}". The shell will not delete a task it cannot prove it wrote; remove it by hand if it is stale.`,
  };
}

// ── Register and remove ────────────────────────────────────────────

/**
 * Write the launcher and create or replace this home's task.
 *
 * Idempotent: the name is derived, `/F` replaces, and the launcher is rewritten
 * to the current invocation. A same-name task that points elsewhere is replaced
 * rather than refused, because the name is derived from the home alone: another
 * launcher under this exact name is an older registration of the same home (the
 * shell's data directory moved, or another shell registered the same home last).
 * Removal is stricter because it has to prove what it deletes.
 *
 * A failure to write the launcher stops before any `schtasks` call, so a task
 * never points at a file that was not produced. The result is read back, so
 * `registered` means the XML proves ownership rather than "the command returned
 * zero".
 */
export async function registerAutostart(
  deps: AutostartDeps,
  identity: AutostartIdentity,
  launcher: AutostartLauncherInput,
): Promise<AutostartRegisterResult> {
  const script = buildAutostartLauncher({ ...launcher, home: identity.home });
  const bytes = encodeAutostartLauncher(script);

  try {
    deps.writeLauncher(identity.launcherPath, bytes);
  } catch (error) {
    return {
      outcome: "failed",
      status: null,
      detail: `The autostart launcher for "${identity.home}" could not be written to "${identity.launcherPath}": ${messageOf(error)}. No scheduled task was created. Check that the shell's userData directory is writable, then retry.`,
    };
  }

  const args = buildSchtasksCreateArguments(identity);
  let result: AutostartRunResult;
  try {
    result = await deps.run(args);
  } catch (error) {
    return {
      outcome: "failed",
      status: null,
      detail: `The autostart task for "${identity.home}" was not created because ${formatCommand(args)} could not start: ${messageOf(error)}. Check that Task Scheduler is reachable, then retry.`,
    };
  }

  const status = await readAutostartStatus(deps, identity);

  if (result.code !== 0) {
    return {
      outcome: "failed",
      status,
      detail: commandFailureDetail(
        `Creating the autostart task "${identity.taskName}"`,
        args,
        result,
      ),
    };
  }

  if (status.state !== "registered") {
    return {
      outcome: "failed",
      status,
      detail:
        `The autostart task command reported success, but reading "${identity.taskName}" back found state "${status.state}". ${status.detail}`.trim(),
    };
  }

  return { outcome: "registered", status, detail: "" };
}

/**
 * Remove this home's task, and only after the task XML proves it is ours.
 *
 * A task that is absent, unreadable, or points at a different launcher is never
 * deleted: the first needs no action, and the other two cannot be proven to be
 * this home's. The refusal runs no command at all, so a mismatched task is left
 * exactly as it was.
 */
export async function removeAutostart(
  deps: AutostartDeps,
  identity: AutostartIdentity,
): Promise<AutostartRemoveResult> {
  const before = await readAutostartStatus(deps, identity);

  if (before.state === "absent") {
    return { outcome: "already-absent", status: before, detail: "" };
  }

  if (before.state !== "registered" || !before.owned) {
    return {
      outcome: "refused",
      status: before,
      detail:
        before.detail.length > 0
          ? before.detail
          : `Task "${identity.taskName}" is not owned by this home, so it was not deleted.`,
    };
  }

  const args = buildSchtasksDeleteArguments(identity.taskName);
  let result: AutostartRunResult;
  try {
    result = await deps.run(args);
  } catch (error) {
    const status = await readAutostartStatus(deps, identity);
    return {
      outcome: "failed",
      status,
      detail: `Deleting the autostart task "${identity.taskName}" could not start: ${messageOf(error)}. The task was not verified as removed.`,
    };
  }

  if (result.code !== 0) {
    const status = await readAutostartStatus(deps, identity);
    return {
      outcome: "failed",
      status,
      detail: commandFailureDetail(
        `Deleting the autostart task "${identity.taskName}"`,
        args,
        result,
      ),
    };
  }

  const after = await readAutostartStatus(deps, identity);
  if (after.state === "absent") {
    return { outcome: "removed", status: after, detail: "" };
  }

  return {
    outcome: "failed",
    status: after,
    detail:
      `The delete command reported success, but "${identity.taskName}" still reads as "${after.state}". ${after.detail}`.trim(),
  };
}

// ── Internals ──────────────────────────────────────────────────────

/** Query failure text that means "this task name does not exist". */
const MISSING_TASK_PATTERN =
  /cannot find|can't find|does not exist|doesn't exist|not exist|no such task|not find the task/i;

/** Query/command failure text that names an access problem. */
const PERMISSION_PATTERN = /access is denied|permission denied|denied|privilege/i;

async function queryTask(deps: AutostartDeps, taskName: string): Promise<TaskQuery> {
  const args = buildSchtasksQueryArguments(taskName);
  let result: AutostartRunResult;
  try {
    result = await deps.run(args);
  } catch (error) {
    return {
      kind: "unknown",
      detail: `The task query for "${taskName}" could not start: ${messageOf(error)}. Check that Task Scheduler is reachable, then retry.`,
    };
  }

  if (result.code === 0) {
    return { kind: "present", xml: result.stdout };
  }

  const output = `${result.stderr}\n${result.stdout}`.trim();
  if (MISSING_TASK_PATTERN.test(output)) return { kind: "absent" };

  return {
    kind: "unknown",
    detail:
      `The task query for "${taskName}" failed with exit code ${result.code} and the shell cannot tell whether the task exists.${
        output.length > 0 ? ` The command reported: ${output}` : ""
      } ${PERMISSION_PATTERN.test(output) ? "Task Scheduler refused access; run the shell as the task's owner or inspect the task by hand, then retry." : "Inspect the task by hand, then retry."}`.trim(),
  };
}

function commandFailureDetail(
  action: string,
  args: readonly string[],
  result: AutostartRunResult,
): string {
  const output = (result.stderr || result.stdout).trim();
  const suffix =
    output.length > 0 ? ` The command reported: ${output}` : " The command wrote no diagnostic.";
  if (PERMISSION_PATTERN.test(output)) {
    return `${action} failed because Task Scheduler refused access (exit code ${result.code}).${suffix} Run the shell as the task's owner or change the task by hand, then retry.`;
  }
  return `${action} failed with exit code ${result.code} when the shell ran ${formatCommand(args)}.${suffix}`;
}

/** VBScript string literal: a quote is escaped by doubling it. */
function vbString(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function formatCommand(args: readonly string[]): string {
  return `schtasks ${args.join(" ")}`;
}

/** A VBScript string cannot span lines, and a task `/TR` value cannot either. */
function assertSingleLine(value: string, label: string): void {
  if (/[\r\n]/u.test(value)) {
    throw new Error(`${label} must be a single line.`);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
