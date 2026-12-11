/**
 * The one place the panel turns a bridge status into a fault page.
 *
 * The transport owns the store; this owns the decision. Keeping them apart means
 * the rule "a failed phase with a failure is a page, and nothing else is" is one
 * readable line rather than a condition spread through the React tree, and the
 * page itself stays a pure function of the failure it is handed.
 */

import type { FaultInput, HomeOwner } from "./model.js";

export type { FaultInput, HomeOwner, ShellFaultAction } from "./model.js";

/** The failure a status message may carry; the bridge declares it as its own. */
export type StatusFailure = FaultInput;

/** What a consumer reads about the shell's last status. */
export interface ShellFaultSource {
  /** The phase the host last reported. */
  readonly phase: string | null;
  /** Why it is `failed`, when the host said. */
  readonly failure: FaultInput | undefined;
}

/**
 * The failure the page should render, or `undefined` while there is none.
 *
 * A phase of `failed` without a failure renders nothing rather than an empty
 * page: the host refuses that combination on the way out, so it means a bug, and
 * a heading with no facts under it would look like a rendering fault instead.
 *
 * @param source the phase and failure the bridge last accepted
 * @returns the failure to render
 */
export function faultOf(source: ShellFaultSource): FaultInput | undefined {
  if (source.phase !== "failed") return undefined;

  return source.failure;
}

/**
 * Rebuild one status failure, field by field.
 *
 * Every member is copied explicitly rather than spread, because a spread would
 * forward any key the host happened to send and, worse, would keep working after
 * a field was added to the message and not to this list. A list is copied element
 * by element for the same reason: the message is untrusted input.
 *
 * It lives with the fault rather than in the bridge because this is the module
 * that reads the fields: putting it next to the message type would mean the
 * reader and the writer of "which facts a page can see" are two files apart.
 *
 * @param raw the untrusted `failure` member of a status message
 * @returns the narrowed failure, or `undefined` when it is not one
 */
export function narrowStatusFailure(raw: unknown): StatusFailure | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;

  const fields = raw as Record<string, unknown>;
  const kind = fields["kind"];
  const detail = fields["detail"];

  if (typeof kind !== "string" || kind.length === 0) return undefined;
  if (typeof detail !== "string") return undefined;

  const logPath = optionalString(fields["logPath"]);
  const candidateDir = optionalString(fields["candidateDir"]);
  const expectedVersion = optionalString(fields["expectedVersion"]);
  const actualVersion = optionalString(fields["actualVersion"]);
  const homeDir = optionalString(fields["homeDir"]);
  const homeInUse = homeInUseOf(fields["homeInUse"]);
  const searchedPaths = optionalStrings(fields["searchedPaths"]);
  const missingEntries = optionalStrings(fields["missingEntries"]);

  return {
    kind,
    detail,
    ...(logPath === undefined ? {} : { logPath }),
    ...(searchedPaths === undefined ? {} : { searchedPaths }),
    ...(missingEntries === undefined ? {} : { missingEntries }),
    ...(candidateDir === undefined ? {} : { candidateDir }),
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
    ...(actualVersion === undefined ? {} : { actualVersion }),
    ...(homeDir === undefined ? {} : { homeDir }),
    ...(homeInUse === undefined ? {} : { homeInUse }),
  };
}

/**
 * Read the held-home marker the host adds to a refused start.
 *
 * The host, not the core child, produces this field: the child reports the
 * refusal as a plain start failure. An object without a non-empty `homeDir` is
 * dropped rather than half-carried, because a page that named no directory would
 * be showing the cause without the one fact that explains it.
 *
 * Every other member is optional and is dropped when it is not the shape the
 * page draws: a pid that is not a positive integer, an instant that is not a
 * finite number, a shell neither product ships. A dropped field reads as "not
 * recorded", which is what the page says for it -- inventing a value here would
 * let the page offer a takeover of a process the claim never named.
 *
 * @param value the untrusted `homeInUse` member
 * @returns the narrowed marker, or `undefined` when it is not one
 */
function homeInUseOf(value: unknown): HomeOwner | undefined {
  if (typeof value !== "object" || value === null) return undefined;

  const fields = value as Record<string, unknown>;
  const homeDir = fields["homeDir"];

  if (typeof homeDir !== "string" || homeDir.length === 0) return undefined;

  const shell = homeShellOf(fields["shell"]);
  const hostPid = optionalPid(fields["hostPid"]);
  const enginePid = optionalPid(fields["enginePid"]);
  const startedAt = optionalInstant(fields["startedAt"]);
  const heartbeatAt = optionalBeat(fields["heartbeatAt"]);
  const alive = optionalBoolean(fields["alive"]);
  const stale = optionalBoolean(fields["stale"]);
  const legacy = optionalBoolean(fields["legacy"]);

  return {
    homeDir,
    ...(shell === undefined ? {} : { shell }),
    ...(hostPid === undefined ? {} : { hostPid }),
    ...(enginePid === undefined ? {} : { enginePid }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(heartbeatAt === undefined ? {} : { heartbeatAt }),
    ...(alive === undefined ? {} : { alive }),
    ...(stale === undefined ? {} : { stale }),
    ...(legacy === undefined ? {} : { legacy }),
  };
}

/**
 * Read the shell family of a holder.
 *
 * `null` is carried rather than dropped: the claim says the record does not name
 * a shell, and the page has a sentence for exactly that ("unknown shell"). Only
 * a value neither product ships is dropped.
 *
 * @param value the untrusted `shell` member
 * @returns the family, `null` when the record named none, else `undefined`
 */
function homeShellOf(value: unknown): "desktop" | "vscode" | null | undefined {
  if (value === null) return null;

  return value === "desktop" || value === "vscode" ? value : undefined;
}

/** @returns the pid when it names a process, else `undefined` */
function optionalPid(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** @returns the instant when it is one, else `undefined` */
function optionalInstant(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Read the heartbeat instant, which the claim may report as absent.
 *
 * `null` is a fact -- no beat was read -- and is kept, because the page says so
 * in words instead of drawing a blank row.
 *
 * @param value the untrusted `heartbeatAt` member
 * @returns the instant, `null` when absent, else `undefined`
 */
function optionalBeat(value: unknown): number | null | undefined {
  if (value === null) return null;

  return optionalInstant(value);
}

/** @returns the flag when it is one, else `undefined` */
function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** @returns the string, or `undefined` when it is absent or not one */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** @returns a fresh list of strings, or `undefined` when it is not one */
function optionalStrings(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const kept = value.filter((entry: unknown): entry is string => typeof entry === "string");

  // An empty list is dropped rather than carried: "searched nowhere" is the
  // absence of the fact, and a page would render an empty bullet list for it.
  return kept.length === 0 ? undefined : kept;
}
