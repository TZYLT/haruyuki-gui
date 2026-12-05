/**
 * The local feedback report route over a fake window and a real temporary disk.
 *
 * The directory is a real one because the route's whole job is a file: a mocked
 * file system would let a broken path, a failed write or an overwritten report
 * pass. What is faked is the window: the claim registry, the sender ledger and
 * the folder opener.
 *
 * The cases are the ones that would make this route unsafe or dishonest:
 *
 * - a request without a current claim, or naming another pair, writes nothing;
 * - an exported report lands in the documented folder, is reported by its
 *   absolute path and byte count, and its text carries no credential and no
 *   absolute user path even when the log did;
 * - a refused write answers with the operating system's own sentence and no
 *   report;
 * - the reveal opens the documented folder and nothing a renderer names.
 */

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  FEEDBACK_FOLDER_NAME,
  type FeedbackAppFacts,
  type FeedbackEngineFacts,
} from "@haruyuki/core";

import {
  FEEDBACK_REPORT_CHANNEL,
  type FeedbackReply,
  type FeedbackWireRequest,
} from "../../../shared/channels/feedback.js";
import {
  registerFeedbackReportIpc,
  type FeedbackReportIpcDeps,
  type FeedbackReportIpcMain,
} from "../feedback-ipc.js";
import { feedbackFolderOf } from "../feedback-export.js";
import { logFilePath } from "../../log.js";

/** The instant every case pins, so the report's name is comparable. */
const AT = new Date("2026-12-05T13:45:00.123Z");

/** The report's expected name for {@link AT}. */
const REPORT_NAME = "feedback-2026-12-05T13-45-00-123Z.txt";

/** A provider-shaped token, so the report has something it must remove. */
const FAKE_TOKEN = "sk-live-0123456789abcdef";

/** The pair the fake claim was verified for. */
const PANE = { agentId: "agent-ada", conversationId: "conv-1" } as const;

/** The target a valid request names. */
const TARGET = {
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
  scope: { home: "dh-1", generation: 2 },
} as const;

/** The app facts every case states. */
const APP: FeedbackAppFacts = {
  version: "0.7.0",
  electron: "39.0.0",
  node: "24.11.0",
  platform: "win32",
  arch: "x64",
  locale: "zh-CN",
};

/** The engine facts every case states. */
const ENGINE: FeedbackEngineFacts = {
  version: "0.7.0",
  protocolVersion: "0.7.0",
  backend: "haruyuki",
  watchdog: "connected",
  degradations: null,
};

/** One captured handler and the opener's calls. */
interface Harness {
  readonly deps: FeedbackReportIpcDeps;
  /** Invoke the registered handler once. */
  ask(request: unknown): Promise<unknown>;
  /** The folder paths the opener was asked to open. */
  readonly opened: string[];
}

/**
 * Build the route over a fake window.
 *
 * @param options the override slots a case needs
 * @returns the harness
 */
function harnessOf(options: {
  readonly userData: string;
  readonly logDir: string;
  readonly claim?: { readonly agentId: string; readonly conversationId: string } | null;
  readonly claimToken?: string | null;
  readonly openPath?: (target: string) => Promise<string>;
}): Harness {
  let listener: ((event: unknown, request?: unknown) => unknown) | null = null;
  const opened: string[] = [];

  const ipc: FeedbackReportIpcMain = {
    handle(channel, registered) {
      expect(channel).toBe(FEEDBACK_REPORT_CHANNEL);
      listener = registered;
    },
    removeHandler() {
      listener = null;
    },
  };

  const deps: FeedbackReportIpcDeps = {
    ipc,
    bindings: {
      resolve(_senderKey, _generation, token) {
        const expected = options.claimToken ?? "claim-1";

        return token === expected ? (options.claim ?? PANE) : null;
      },
    },
    ledger: {
      keyOf: () => "sender-1",
      generationOf: () => 2,
    },
    paths: () => ({ userData: options.userData, logDir: options.logDir }),
    app: () => APP,
    engine: () => ENGINE,
    openPath:
      options.openPath ??
      ((target) => {
        opened.push(target);

        return Promise.resolve("");
      }),
    now: () => AT,
  };

  registerFeedbackReportIpc(deps);

  return {
    deps,
    opened,
    async ask(request: unknown): Promise<unknown> {
      if (listener === null) throw new Error("the route did not register");

      return listener({ sender: { id: 1 } }, request);
    },
  };
}

/** One valid export request. */
function exportRequest(overrides: Partial<FeedbackWireRequest> = {}): FeedbackWireRequest {
  return { verb: "export", claim: "claim-1", target: TARGET, ...overrides };
}

/** The report file's text, read back from disk. */
function readReport(userData: string): string {
  return readFileSync(path.join(feedbackFolderOf(userData), REPORT_NAME), "utf8");
}

/** The report folder's entries, or an empty list when it does not exist. */
function folderEntries(userData: string): string[] {
  try {
    return readdirSync(feedbackFolderOf(userData));
  } catch {
    return [];
  }
}

let root: string;
let userData: string;
let logDir: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "feedback-route-"));
  userData = path.join(root, "profile");
  logDir = path.join(root, "logs");
  mkdirSync(userData, { recursive: true });
  mkdirSync(logDir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Write one day of shell log for {@link AT}. */
function writeLog(lines: readonly unknown[]): void {
  const file = logFilePath(logDir, AT);
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
}

describe("exporting one report", () => {
  it("writes one file to the documented folder and answers its path and size", async () => {
    writeLog([
      { time: "2026-12-05T13:00:00.000Z", level: "info", event: "shell.start", detail: {} },
      { time: "2026-12-05T13:01:00.000Z", level: "error", event: "shell.failed", detail: {} },
      {
        time: "2026-12-05T13:02:00.000Z",
        level: "info",
        event: "renderer.page.bounds",
        detail: {},
      },
    ]);

    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask(exportRequest())) as FeedbackReply;

    expect(reply.ok).toBe(true);
    if (!reply.ok || reply.verb !== "export") throw new Error("expected an export reply");

    expect(reply.report.path).toBe(path.join(feedbackFolderOf(userData), REPORT_NAME));
    expect(reply.report.bytes).toBeGreaterThan(0);
    expect(folderEntries(userData)).toEqual([REPORT_NAME]);
    expect(reply.report.contents).toMatchObject({
      logRecords: 3,
      errors: 1,
      warnings: 0,
      rendererEntries: 1,
      crashRecords: 0,
      omittedRecords: 0,
    });
    expect(reply.report.description).toContain("masked: credentials and absolute paths");

    const text = readReport(userData);

    expect(text).toContain("Haruyuki GUI local feedback report");
    expect(text).toContain("scope: agent agent-ada, conversation conv-1");
    expect(text).toContain("shell.failed");
    expect(text).toContain("renderer.page.bounds");
  });

  it("writes no credential and no absolute user path, even when the log carried both", async () => {
    writeLog([
      {
        time: "2026-12-05T13:00:00.000Z",
        level: "error",
        event: "shell.provider",
        detail: {
          url: `https://api.example.com/v1?key=${FAKE_TOKEN}`,
          home: "C:\\Users\\ana\\app",
        },
      },
    ]);

    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask(exportRequest())) as FeedbackReply;

    expect(reply.ok).toBe(true);

    const text = readReport(userData);

    // The red case: this fails the moment the route stops masking.
    expect(text).not.toContain(FAKE_TOKEN);
    expect(text).not.toContain("ana");
    expect(text).toContain("[redacted]");
    expect(text).toContain("<path>");
  });

  it("answers the operating system's own sentence when the folder cannot be created", async () => {
    // A file where the folder must be: mkdir fails, and the route must say so.
    writeFileSync(feedbackFolderOf(userData), "not a folder", "utf8");
    writeLog([{ time: "2026-12-05T13:00:00.000Z", level: "info", event: "shell.start" }]);

    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask(exportRequest())) as FeedbackReply;

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("expected a refusal");

    expect(reply.code).toBe("write-failed");
    expect(reply.detail).toContain("could not be written");
    expect(reply.detail).toMatch(/exist|EEXIST|ENOTDIR|not a directory/i);
    expect(folderEntries(userData)).toEqual([]);
  });

  it("reports an empty log instead of failing when no log file exists", async () => {
    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask(exportRequest())) as FeedbackReply;

    expect(reply.ok).toBe(true);
    if (!reply.ok || reply.verb !== "export") throw new Error("expected an export reply");

    expect(reply.report.contents.logRecords).toBe(0);
    expect(readReport(userData)).toContain("- no shell log records were readable");
  });
});

describe("the claim fence", () => {
  it("refuses a request with no claim and writes nothing", async () => {
    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask({ verb: "export", target: TARGET })) as FeedbackReply;

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("expected a refusal");

    expect(reply.code).toBe("invalid-request");
    expect(folderEntries(userData)).toEqual([]);
  });

  it("refuses a claim this window does not hold and writes nothing", async () => {
    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask({ ...exportRequest(), claim: "claim-9" })) as FeedbackReply;

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("expected a refusal");

    expect(reply.code).toBe("not-claimed");
    expect(folderEntries(userData)).toEqual([]);
  });

  it("refuses a target the claim does not own and writes nothing", async () => {
    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask({
      ...exportRequest(),
      target: { ...TARGET, conversationId: "conv-2" },
    })) as FeedbackReply;

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("expected a refusal");

    expect(reply.code).toBe("claim-mismatch");
    expect(folderEntries(userData)).toEqual([]);
  });

  it("refuses a request that is not a feedback operation", async () => {
    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask({ verb: "erase", claim: "claim-1" })) as FeedbackReply;

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("expected a refusal");

    expect(reply.code).toBe("invalid-request");
    expect(reply.verb).toBe(null);
  });
});

describe("opening the location", () => {
  it("creates and opens the documented folder, and ignores any path a renderer sends", async () => {
    const harness = harnessOf({ userData, logDir });
    const reply = (await harness.ask({
      verb: "reveal",
      claim: "claim-1",
      target: TARGET,
      path: "C:\\Windows",
    })) as FeedbackReply;

    expect(reply.ok).toBe(true);
    if (!reply.ok || reply.verb !== "reveal") throw new Error("expected a reveal reply");

    const folder = path.join(userData, FEEDBACK_FOLDER_NAME);

    expect(reply.path).toBe(folder);
    expect(harness.opened).toEqual([folder]);
    expect(folderEntries(userData)).toEqual([]);
  });

  it("answers the opener's message when it refuses", async () => {
    const harness = harnessOf({
      userData,
      logDir,
      openPath: () => Promise.resolve("the file manager refused"),
    });
    const reply = (await harness.ask({
      verb: "reveal",
      claim: "claim-1",
      target: TARGET,
    })) as FeedbackReply;

    expect(reply.ok).toBe(false);
    if (reply.ok) throw new Error("expected a refusal");

    expect(reply.code).toBe("reveal-failed");
    expect(reply.detail).toContain("the file manager refused");
  });
});
