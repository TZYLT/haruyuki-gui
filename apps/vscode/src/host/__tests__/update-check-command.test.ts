/**
 * The manual update check and its two commands.
 *
 * The transport half is exercised against a fake `fetch`, so the table of
 * answers -- a newer tag, the same tag, a refused request, an unreachable host,
 * a timeout -- is asserted without a socket. The command half runs against the
 * notification service over a recording window, which is the only way to see the
 * difference between a popup, a direct answer and a muted record.
 *
 * The last block asserts the negative the feature exists for: construction and
 * idle time issue no request and create no timer. A clock advanced by ten
 * minutes must not produce a check.
 */

import { describe, expect, it, vi } from "vitest";

import {
  COMMAND_OPEN_RELEASE_PAGE,
  createNotificationService,
  type NotificationKind,
  type NotificationWindowLike,
} from "../notifications.js";
import { createUpdateNotificationSource } from "../notification-sources.js";
import {
  checkForUpdate,
  COMMAND_CHECK_FOR_UPDATES,
  createOpenReleasePageHandler,
  createUpdateCheckCommand,
  OPEN_RELEASE_FAILED_MESSAGE,
  OPEN_RELEASE_REFUSED_MESSAGE,
  UPDATE_COMMANDS,
  UPDATE_ENDPOINT,
  UPDATE_PAGE_URL,
  UPDATE_TIMEOUT_MS,
  upToDateMessage,
  updateFailureMessage,
  type UpdateCheckDeps,
  type UpdateCheckResult,
  type UpdateFetch,
  type UpdateResponseLike,
} from "../update-check-command.js";

/** One message the recording window was asked to show. */
interface Shown {
  readonly level: "info" | "warn";
  readonly message: string;
  readonly labels: readonly string[];
}

/** One command a clicked button ran. */
interface Executed {
  readonly command: string;
  readonly args: readonly unknown[];
}

/** A transport double: records what it was asked and answers one canned reply. */
interface Transport {
  readonly fetch: UpdateFetch;
  readonly calls: { readonly url: string; readonly signal: AbortSignal }[];
}

/** @param url one request address @param init the request options */
function transportOf(
  reply: (url: string) => PromiseLike<UpdateResponseLike> | UpdateResponseLike,
): Transport {
  const calls: { readonly url: string; readonly signal: AbortSignal }[] = [];
  const fetch: UpdateFetch = async (url, init) => {
    calls.push({ url, signal: init.signal });

    return reply(url);
  };

  return { fetch, calls };
}

/** One canned JSON release response. */
function release(body: unknown, status = 200): UpdateResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

/** One response whose body is not JSON at all. */
function notJson(status = 200): UpdateResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.reject(new SyntaxError("unexpected token")),
  };
}

/** The editor parts of one command case. */
interface Harness {
  readonly command: ReturnType<typeof createUpdateCheckCommand>;
  readonly shown: Shown[];
  readonly executed: Executed[];
  readonly snapshot: ReturnType<typeof createNotificationService>["snapshot"];
  advance(ms: number): void;
}

/**
 * Build the command over a recording window and a real notification service.
 *
 * @param options the canned check or transport, the labels the user clicks, the
 *   muted families and the installed version
 * @returns the command and what the editor was asked to do
 */
function harness(
  options: {
    readonly check?: (deps: UpdateCheckDeps) => Promise<UpdateCheckResult>;
    readonly fetch?: UpdateFetch;
    readonly answers?: readonly (string | undefined)[];
    readonly muted?: readonly NotificationKind[];
    readonly current?: string;
  } = {},
): Harness {
  const shown: Shown[] = [];
  const executed: Executed[] = [];
  const answers = [...(options.answers ?? [])];
  const muted = new Set<NotificationKind>(options.muted ?? []);
  let clock = 1_000;

  const window: NotificationWindowLike = {
    showInformationMessage(message: string, ...items: string[]) {
      shown.push({ level: "info", message, labels: items });

      return Promise.resolve(answers.shift());
    },
    showWarningMessage(message: string, ...items: string[]) {
      shown.push({ level: "warn", message, labels: items });

      return Promise.resolve(answers.shift());
    },
  };

  const service = createNotificationService({
    window,
    isMuted: (kind) => muted.has(kind),
    executeCommand: (command, args) => {
      executed.push({ command, args });
    },
    now: () => clock,
  });

  const command = createUpdateCheckCommand({
    source: createUpdateNotificationSource(),
    notify: (event) => service.notify(event),
    window,
    current: () => options.current ?? "1.0.0",
    ...(options.check === undefined ? {} : { check: options.check }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  return {
    command,
    shown,
    executed,
    snapshot: () => service.snapshot(),
    advance: (ms) => {
      clock += ms;
    },
  };
}

/** One check answer, as the command's four branches read it. */
const AVAILABLE: UpdateCheckResult = {
  state: "available",
  current: "1.0.0",
  latest: "1.2.0",
  pageUrl: UPDATE_PAGE_URL,
};

describe("the release check against GitHub", () => {
  it("asks the releases endpoint once and reports a newer tag normalized", async () => {
    const transport = transportOf(() => release({ tag_name: "v1.2.0" }));

    const result = await checkForUpdate({ current: () => "1.0.0", fetch: transport.fetch });

    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]?.url).toBe(UPDATE_ENDPOINT);
    expect(transport.calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      state: "available",
      current: "1.0.0",
      latest: "1.2.0",
      pageUrl: UPDATE_PAGE_URL,
    });
  });

  it("reports the same release for a tag and a version that differ only by the prefix", async () => {
    const transport = transportOf(() => release({ tag_name: "v1.0.0" }));

    expect(await checkForUpdate({ current: () => "1.0.0", fetch: transport.fetch })).toEqual({
      state: "up-to-date",
      current: "1.0.0",
    });
  });

  it("keeps the three no-conclusion reasons apart", async () => {
    const missing = transportOf(() => release({}, 404));
    const limited = transportOf(() => release({}, 403));
    const gateway = transportOf(() => release({}, 500));

    expect(await checkForUpdate({ current: () => "1.0.0", fetch: missing.fetch })).toMatchObject({
      state: "failed",
      reason: "no-release",
    });
    expect(await checkForUpdate({ current: () => "1.0.0", fetch: limited.fetch })).toMatchObject({
      state: "failed",
      reason: "rate-limit",
    });
    expect(await checkForUpdate({ current: () => "1.0.0", fetch: gateway.fetch })).toMatchObject({
      state: "failed",
      reason: "network",
    });
  });

  it("reads a non-JSON body and an unreachable host as a network failure", async () => {
    const portal = transportOf(() => notJson());
    const offline = transportOf(() => Promise.reject(new Error("getaddrinfo ENOTFOUND")));

    expect(await checkForUpdate({ current: () => "1.0.0", fetch: portal.fetch })).toEqual({
      state: "failed",
      reason: "network",
      detail: "response was not JSON",
    });
    expect(await checkForUpdate({ current: () => "1.0.0", fetch: offline.fetch })).toEqual({
      state: "failed",
      reason: "network",
      detail: "getaddrinfo ENOTFOUND",
    });
  });

  it("treats an empty tag as no release rather than as up to date", async () => {
    const transport = transportOf(() => release({}));

    expect(await checkForUpdate({ current: () => "1.0.0", fetch: transport.fetch })).toEqual({
      state: "failed",
      reason: "no-release",
      detail: "release has no tag",
    });
  });

  it("gives up on a transport that never answers, and clears its deadline", async () => {
    vi.useFakeTimers();

    try {
      const never = transportOf(() => new Promise<UpdateResponseLike>(() => undefined));
      const pending = checkForUpdate({
        current: () => "1.0.0",
        fetch: never.fetch,
        timeoutMs: 50,
      });

      await vi.advanceTimersByTimeAsync(60);

      expect(await pending).toEqual({
        state: "failed",
        reason: "network",
        detail: "no response within 50 ms",
      });
      // The deadline timer is cleared on every branch, so an answered check
      // leaves no clock behind for the editor to keep.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the manual check command", () => {
  it("offers the release page when a newer build exists", async () => {
    const case_ = harness({ check: async () => AVAILABLE, answers: ["Open Release Page"] });

    const result = await case_.command.run();

    expect(result).toEqual(AVAILABLE);
    expect(case_.shown).toEqual([
      {
        level: "info",
        message: "Haruyuki 1.2.0 is available; this build is 1.0.0.",
        labels: ["Open Release Page"],
      },
    ]);
    expect(case_.executed).toEqual([
      { command: COMMAND_OPEN_RELEASE_PAGE, args: [UPDATE_PAGE_URL] },
    ]);
  });

  it("answers 'up to date' directly, without a notification", async () => {
    const case_ = harness({
      check: async () => ({ state: "up-to-date", current: "1.0.0" }),
    });

    expect(await case_.command.run()).toEqual({ state: "up-to-date", current: "1.0.0" });
    expect(case_.shown).toEqual([{ level: "info", message: upToDateMessage("1.0.0"), labels: [] }]);
    expect(case_.snapshot()).toHaveLength(0);
  });

  it("names the reason a failed check failed for", async () => {
    const case_ = harness({
      check: async () => ({ state: "failed", reason: "network", detail: "HTTP 500" }),
    });

    expect(await case_.command.run()).toMatchObject({ state: "failed", reason: "network" });
    expect(case_.shown).toEqual([
      {
        level: "warn",
        message: updateFailureMessage("network", "HTTP 500"),
        labels: [],
      },
    ]);
  });

  it("stays silent in the popup when the family is muted, and keeps the record", async () => {
    const case_ = harness({ check: async () => AVAILABLE, muted: ["updateAvailable"] });

    const result = await case_.command.run();

    expect(result).toEqual(AVAILABLE);
    expect(case_.shown).toHaveLength(0);
    expect(case_.snapshot()).toHaveLength(1);
    expect(case_.snapshot()[0]).toMatchObject({ kind: "updateAvailable", muted: true });
  });

  it("announces one release once, and keeps answering the click", async () => {
    const case_ = harness({ check: async () => AVAILABLE, answers: [undefined, undefined] });

    await case_.command.run();
    case_.advance(60_000);
    await case_.command.run();

    expect(case_.shown).toHaveLength(1);
    expect(case_.snapshot()).toHaveLength(1);
    expect(case_.snapshot()[0]?.occurrences).toBe(1);
  });

  it("joins a check already on the wire instead of asking twice", async () => {
    let answer: ((result: UpdateCheckResult) => void) | undefined;
    const case_ = harness({
      check: () =>
        new Promise<UpdateCheckResult>((resolve) => {
          answer = resolve;
        }),
    });

    const first = case_.command.run();
    const second = case_.command.run();

    answer?.(AVAILABLE);

    expect(await first).toEqual(AVAILABLE);
    expect(await second).toEqual(AVAILABLE);
    expect(answer).toBeDefined();
  });
});

describe("the open release page command", () => {
  /** @param options the platform's answer and the user's clicks */
  function opener(options: { readonly opened?: boolean; readonly throws?: boolean } = {}) {
    const shown: Shown[] = [];
    const opened: string[] = [];
    const window: NotificationWindowLike = {
      showInformationMessage: () => Promise.resolve(undefined),
      showWarningMessage(message: string, ...items: string[]) {
        shown.push({ level: "warn", message, labels: items });

        return Promise.resolve(undefined);
      },
    };
    const handler = createOpenReleasePageHandler({
      window,
      openExternal: (url) => {
        opened.push(url);

        if (options.throws === true) return Promise.reject(new Error("no browser"));

        return Promise.resolve(options.opened ?? true);
      },
    });

    return { handler, shown, opened };
  }

  it("opens the release page when the button carries no address", async () => {
    const case_ = opener();

    await case_.handler();

    expect(case_.opened).toEqual([UPDATE_PAGE_URL]);
    expect(case_.shown).toHaveLength(0);
  });

  it("opens the address the notification carried", async () => {
    const case_ = opener();

    await case_.handler("https://example.test/releases/latest");

    expect(case_.opened).toEqual(["https://example.test/releases/latest"]);
  });

  it("refuses an address that is not http or https", async () => {
    const case_ = opener();

    await case_.handler("file:///etc/passwd");

    expect(case_.opened).toHaveLength(0);
    expect(case_.shown).toEqual([
      { level: "warn", message: OPEN_RELEASE_REFUSED_MESSAGE, labels: [] },
    ]);
  });

  it("reports a platform that refused the open, and never claims a page was shown", async () => {
    const refused = opener({ opened: false });
    const broken = opener({ throws: true });

    await refused.handler();
    await broken.handler();

    expect(refused.shown).toEqual([
      { level: "warn", message: OPEN_RELEASE_FAILED_MESSAGE, labels: [] },
    ]);
    expect(broken.shown).toEqual([
      { level: "warn", message: OPEN_RELEASE_FAILED_MESSAGE, labels: [] },
    ]);
  });
});

describe("the command ids and the clock", () => {
  it("serves the two commands the notifier names", () => {
    expect(UPDATE_COMMANDS.checkForUpdates).toBe(COMMAND_CHECK_FOR_UPDATES);
    expect(UPDATE_COMMANDS.openReleasePage).toBe(COMMAND_OPEN_RELEASE_PAGE);
    expect(COMMAND_CHECK_FOR_UPDATES).not.toBe(COMMAND_OPEN_RELEASE_PAGE);
  });

  it("has a budget a slow connection can still meet", () => {
    expect(UPDATE_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000);
  });

  it("checks nothing on its own: no request and no timer until the command runs", async () => {
    vi.useFakeTimers();

    try {
      const transport = transportOf(() => release({ tag_name: "v1.2.0" }));
      const case_ = harness({ fetch: transport.fetch });

      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(transport.calls).toHaveLength(0);
      expect(case_.shown).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);

      await case_.command.run();

      expect(transport.calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
