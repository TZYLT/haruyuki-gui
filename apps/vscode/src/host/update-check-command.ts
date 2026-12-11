/**
 * `haruyuki.checkForUpdates`: the manual update check, and the button it offers.
 *
 * ## Why the check is a command and never a background job
 *
 * GitHub counts the release API per source address, so a check on activation or
 * on a timer spends the same quota over and over for an answer nobody asked for.
 * The repository's desktop shell already keeps its check manual for that reason,
 * and this module repeats the rule for the editor shell: nothing here runs until
 * a user invokes the command or clicks a notification button, and the module
 * holds no interval, no activation hook and no cached answer.
 *
 * ## Why the result keeps its "I do not know" answers apart
 *
 * "There is no newer release", "GitHub refused the request" and "GitHub could
 * not be reached" are one answer to a caller that keeps a boolean, and telling a
 * reader "you are up to date" because the network was down is the one failure
 * this button cannot afford. The result is therefore the union the desktop check
 * answers with -- the same field names, the same three failure reasons, the same
 * page -- so the two shells cannot disagree about what "available" means. The
 * page URL and the endpoint are the desktop's own: a release is published once,
 * and both shells point at that one repository.
 *
 * ## Why the shown answer differs per branch
 *
 * A newer release is news and goes through the host notification service, which
 * owns the merge window and the mute switch: an explicit check that the user
 * muted stays silent in the popup and still lands in the record a status surface
 * reads. "Up to date" and a failure are answers to the click itself, so they are
 * shown directly -- suppressing those would leave the button looking broken.
 *
 * ## Why opening the page is a command of its own
 *
 * The notification's button carries a command id rather than a URL-handling
 * closure: a message the user can click minutes later must run something this
 * activation still has registered. The handler validates the address it is
 * handed, because a command is reachable from another extension or a keybinding,
 * and opens only `http(s)` through the editor's `openExternal`. A refused open
 * reports itself; it never claims a page was shown.
 */

import type { ManualUpdateCheckResult, UpdateNotificationSource } from "./notification-sources.js";
import {
  COMMAND_OPEN_RELEASE_PAGE,
  type NotificationEvent,
  type NotificationWindowLike,
} from "./notifications.js";

/**
 * Command that runs one update check.
 *
 * Declared here, next to the handler: the manifest contribution and the
 * registration in the composition root point at this id.
 */
export const COMMAND_CHECK_FOR_UPDATES = "haruyuki.checkForUpdates";

/** Where the "open the release page" button sends the reader. */
export const UPDATE_PAGE_URL = "https://github.com/TZYLT/haruyuki-gui/releases/latest";

/** The release endpoint. `/latest` answers 404 while the repository has no release. */
export const UPDATE_ENDPOINT = "https://api.github.com/repos/TZYLT/haruyuki-gui/releases/latest";

/**
 * How long one check may take.
 *
 * A check that never resolves cannot be told apart from a hung editor, so a slow
 * connection is reported as `network` rather than left waiting. Eight seconds
 * covers a slow-but-working answer; anything slower did not arrive.
 */
export const UPDATE_TIMEOUT_MS = 8_000;

/** The three "no conclusion" reasons. Kept apart on purpose. */
export type UpdateFailureReason = "rate-limit" | "network" | "no-release";

/**
 * What the check answers.
 *
 * Structurally the desktop shell's result union -- the field names are the
 * contract between the two shells, so a result read in one reads the same in the
 * other.
 */
export type UpdateCheckResult = ManualUpdateCheckResult;

/** The sentence shown for each failure reason, so a reason never goes unnamed. */
const UPDATE_FAILURE_SENTENCES: Readonly<Record<string, string>> = {
  "rate-limit":
    "GitHub refused the update check: this connection has used up its rate limit. Try again later.",
  network: "The update check could not reach GitHub. Check the connection and try again.",
  "no-release": "No release has been published yet, so there is nothing to compare against.",
};

/** The sentence a "no newer release" answer is shown with. */
export function upToDateMessage(current: string): string {
  return `You are running the newest release (${current}).`;
}

/**
 * The sentence one failure is shown with.
 *
 * The transport detail, when the check has one, is appended in parentheses: it
 * is the only place a proxy or a captive portal is named, and the reason alone
 * would leave the reader guessing which of the three failures happened.
 *
 * @param reason one of {@link UpdateFailureReason}, or a reason a caller passed
 * @param detail transport text, already reduced to one ASCII line
 */
export function updateFailureMessage(reason: string, detail?: string): string {
  const sentence = UPDATE_FAILURE_SENTENCES[reason] ?? UPDATE_FAILURE_SENTENCES["network"];

  return detail === undefined ? (sentence as string) : `${sentence as string} (${detail})`;
}

/** The sentence a refused page open is reported with. */
export const OPEN_RELEASE_FAILED_MESSAGE = "The release page could not be opened.";

/** The sentence a command argument that is not an address is refused with. */
export const OPEN_RELEASE_REFUSED_MESSAGE =
  "Only an http or https address can be opened from here.";

/** The part of a `fetch` response this module reads. */
export interface UpdateResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

/**
 * The transport, narrowed to the one request shape the check makes.
 *
 * Narrowed rather than `typeof fetch` so a test double is a plain object and the
 * deadline signal is visible in the signature.
 */
export type UpdateFetch = (
  url: string,
  init: {
    readonly method: "GET";
    readonly signal: AbortSignal;
    readonly headers: Readonly<Record<string, string>>;
  },
) => PromiseLike<UpdateResponseLike>;

/** Diagnostic sink: codes and words, never a whole response body. */
export type UpdateLog = (code: string, detail?: Record<string, unknown>) => void;

/** Everything one check needs; all of it injectable so no test opens a socket. */
export interface UpdateCheckDeps {
  /** The installed version, read at call time rather than at import time. */
  readonly current: () => string;
  /** The transport, or a double that records the call and answers a canned reply. */
  readonly fetch?: UpdateFetch;
  /** Budget override for tests; production never passes it. */
  readonly timeoutMs?: number;
}

/** Strip the decoration a tag may carry, so `v1.2.0` and `1.2.0` are one release. */
function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/iu, "");
}

/** Turn a failed request into the reason the reader can act on. */
function failureFor(
  status: number | null,
  detail: string | undefined,
): Extract<ManualUpdateCheckResult, { state: "failed" }> {
  const reason: UpdateFailureReason =
    status === 403 || status === 429 ? "rate-limit" : status === 404 ? "no-release" : "network";

  return detail === undefined ? { state: "failed", reason } : { state: "failed", reason, detail };
}

/**
 * Read a response body as a JSON object.
 *
 * `null` means the body was not a JSON object at all: something other than the
 * releases API answered (a captive portal, a proxy's error page), which belongs
 * to `network`. An object with no tag is a different fact -- nothing has ever
 * been published -- and is handled by the caller.
 */
async function readJson(response: UpdateResponseLike): Promise<Record<string, unknown> | null> {
  let body: unknown;

  try {
    body = await response.json();
  } catch {
    return null;
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;

  return body as Record<string, unknown>;
}

/** Keep a transport message on one ASCII line; it is shown, not translated. */
function describe(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);

  const ascii = raw
    .replace(/[^\x20-\x7E]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

  return ascii === "" ? "unknown error" : ascii;
}

/**
 * Ask GitHub whether a newer release exists.
 *
 * Never throws and never caches: every call is one request with one deadline and
 * no retry. The only timer it creates is that deadline, and it is cleared before
 * the result is returned, so a resolved check leaves no clock behind.
 *
 * @param deps the installed version, the transport and (in tests) the budget
 */
export async function checkForUpdate(deps: UpdateCheckDeps): Promise<UpdateCheckResult> {
  const current = deps.current();
  const timeoutMs = deps.timeoutMs ?? UPDATE_TIMEOUT_MS;
  const request = deps.fetch ?? (globalThis.fetch as unknown as UpdateFetch);

  // One timer does both jobs: it aborts the request through the signal and it
  // settles this promise even against a transport that ignores the signal. Two
  // clocks would leave one alive after a fast answer.
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`no response within ${String(timeoutMs)} ms`));
    }, timeoutMs);
  });

  try {
    const response = await Promise.race([
      request(UPDATE_ENDPOINT, {
        method: "GET",
        signal: controller.signal,
        headers: { accept: "application/vnd.github+json" },
      }),
      deadline,
    ]);

    if (!response.ok) return failureFor(response.status, `HTTP ${String(response.status)}`);

    const body = await readJson(response);

    // Not JSON at all: something answered, but it was not the releases API. That
    // is `network`, not `no-release` -- a captive portal must never be reported
    // as "this software has never been released".
    if (body === null) {
      return { state: "failed", reason: "network", detail: "response was not JSON" };
    }

    const tag = typeof body["tag_name"] === "string" ? body["tag_name"] : "";

    if (tag.trim() === "") {
      return { state: "failed", reason: "no-release", detail: "release has no tag" };
    }

    if (normalizeVersion(tag) === normalizeVersion(current)) {
      return { state: "up-to-date", current };
    }

    return { state: "available", current, latest: normalizeVersion(tag), pageUrl: UPDATE_PAGE_URL };
  } catch (error) {
    return failureFor(null, describe(error));
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** What the check command needs from the shell. */
export interface UpdateCheckCommandDeps {
  /** This shell's update source: the one place an announced release is remembered. */
  readonly source: UpdateNotificationSource;
  /** Raise one event through the host notification service. */
  readonly notify: (event: NotificationEvent) => PromiseLike<unknown>;
  /** The editor messages the "no newer release" and failure branches are shown in. */
  readonly window: NotificationWindowLike;
  /** The installed version at the moment of the click. */
  readonly current: () => string;
  /** Transport override for tests; production leaves it out. */
  readonly fetch?: UpdateFetch;
  /** Budget override for tests; production leaves it out. */
  readonly timeoutMs?: number;
  /** The check itself; injectable so a test can answer without a transport. */
  readonly check?: (deps: UpdateCheckDeps) => Promise<UpdateCheckResult>;
  readonly log?: UpdateLog;
}

/** The handle the composition root keeps. */
export interface UpdateCheckCommand {
  /** Run one check and show its answer. Coalesced while one is in flight. */
  run(): Promise<UpdateCheckResult>;
}

/**
 * Tell the reader one sentence, and never let the message call break the command.
 *
 * A dismissed message resolves `undefined`; a message API that throws (no window,
 * a disposed item) must not turn a check that concluded into a rejected command,
 * so the throw is reported and the result is still returned.
 *
 * @param window the editor's message surface
 * @param level `warn` for a failure, `info` for an answer
 * @param message the one line to show
 * @param log the diagnostic sink
 */
async function show(
  window: NotificationWindowLike,
  level: "info" | "warn",
  message: string,
  log: UpdateLog,
): Promise<void> {
  try {
    if (level === "warn") {
      await window.showWarningMessage(message);
    } else {
      await window.showInformationMessage(message);
    }
  } catch (error) {
    log("UPDATE_CHECK_MESSAGE_FAILED", {
      name: error instanceof Error ? error.name : "unknown",
    });
  }
}

/**
 * Build the manual update check.
 *
 * Nothing is started here: constructing the command registers no timer and
 * issues no request, and a second click while one is in flight joins the first
 * instead of spending a second request on the same question.
 *
 * @param deps the source, the message surface, the version reader and the transport
 * @returns the command the registration calls
 */
export function createUpdateCheckCommand(deps: UpdateCheckCommandDeps): UpdateCheckCommand {
  const log = deps.log ?? ((): void => undefined);
  const check = deps.check ?? checkForUpdate;
  let running: Promise<UpdateCheckResult> | undefined;

  /** One check: the result, plus the answer the reader is shown for it. */
  async function perform(): Promise<UpdateCheckResult> {
    const result = await check({
      current: deps.current,
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
    });

    switch (result.state) {
      case "available": {
        const events = deps.source.observe(result);

        if (events.length === 0) {
          // The same release was already announced in this session. The popup is
          // news, and a second check of the same tag is not; the record stays
          // readable from the notification snapshot either way.
          log("UPDATE_CHECK_ALREADY_ANNOUNCED", { latest: result.latest });

          return result;
        }

        log("UPDATE_CHECK_AVAILABLE", { current: result.current, latest: result.latest });

        for (const event of events) await deps.notify(event);

        return result;
      }

      case "up-to-date": {
        log("UPDATE_CHECK_UP_TO_DATE", { current: result.current });
        await show(deps.window, "info", upToDateMessage(result.current), log);

        return result;
      }

      case "failed": {
        log("UPDATE_CHECK_FAILED", {
          reason: result.reason,
          ...(result.detail === undefined ? {} : { detail: result.detail }),
        });
        await show(deps.window, "warn", updateFailureMessage(result.reason, result.detail), log);

        return result;
      }

      case "checking":
        // This command resolves once, so this arm is unreachable; it exists
        // because the shared union names the interval a progress surface draws.
        return result;
    }
  }

  return {
    async run(): Promise<UpdateCheckResult> {
      if (running !== undefined) {
        log("UPDATE_CHECK_COALESCED");
        return running;
      }

      const started = perform();

      running = started;

      try {
        return await started;
      } finally {
        running = undefined;
      }
    },
  };
}

/** What opening the release page needs from the shell. */
export interface OpenReleasePageDeps {
  /** The editor's `env.openExternal`; `true` when the platform accepted the address. */
  readonly openExternal: (url: string) => PromiseLike<boolean>;
  /** The editor message surface a refused open is reported in. */
  readonly window: NotificationWindowLike;
  readonly log?: UpdateLog;
}

/** @param argument the command argument @returns the release address, or null */
function releaseUrlOf(argument: unknown): string | null {
  if (argument === undefined) return UPDATE_PAGE_URL;
  if (typeof argument !== "string" || argument.trim() === "") return null;

  let parsed: URL;

  try {
    parsed = new URL(argument);
  } catch {
    return null;
  }

  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
}

/**
 * Build the command the "open release page" button runs.
 *
 * The address is read from the argument and validated, and the default is the
 * page the notification was planned for: a button click arrives with the URL the
 * event carried, while a palette invocation without one opens the release page.
 * A refused address is reported as a refusal, and a platform that reports it
 * could not open the page is reported as a failure -- neither is silent.
 *
 * @param deps the external opener, the message surface and the log
 * @returns the command handler
 */
export function createOpenReleasePageHandler(
  deps: OpenReleasePageDeps,
): (argument?: unknown) => Promise<void> {
  const log = deps.log ?? ((): void => undefined);

  return async (argument?: unknown): Promise<void> => {
    const url = releaseUrlOf(argument);

    if (url === null) {
      log("OPEN_RELEASE_PAGE_REFUSED");
      await show(deps.window, "warn", OPEN_RELEASE_REFUSED_MESSAGE, log);

      return;
    }

    let opened: boolean;

    try {
      opened = await deps.openExternal(url);
    } catch (error) {
      log("OPEN_RELEASE_PAGE_FAILED", {
        name: error instanceof Error ? error.name : "unknown",
      });
      await show(deps.window, "warn", OPEN_RELEASE_FAILED_MESSAGE, log);

      return;
    }

    if (!opened) {
      log("OPEN_RELEASE_PAGE_FAILED", { reason: "platform-refused" });
      await show(deps.window, "warn", OPEN_RELEASE_FAILED_MESSAGE, log);

      return;
    }

    log("OPEN_RELEASE_PAGE_OPENED");
  };
}

/** The two commands this module serves, in the order the registration adds them. */
export const UPDATE_COMMANDS = Object.freeze({
  checkForUpdates: COMMAND_CHECK_FOR_UPDATES,
  openReleasePage: COMMAND_OPEN_RELEASE_PAGE,
} as const);
