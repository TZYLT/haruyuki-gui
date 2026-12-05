/**
 * The panel's `/maintenance feedback` command in the extension host.
 *
 * These cases pin what this dispatcher decides on its own:
 *
 * - the fence: no live connection, no confirmed pair and a moved activation are
 *   refused with the host's sentence and leave no file behind;
 * - the report: one file under the extension's own storage, built by the shared
 *   module, with the credential-shaped value and the absolute path masked before
 *   they reach the disk;
 * - the write: the byte count in the receipt matches the file, and a second run
 *   in the same millisecond writes a second file instead of replacing the first;
 * - the reveal: the folder is composed from the host's storage root, never from a
 *   word the panel sent.
 *
 * The writes run against a real temporary directory: the only way to prove "this
 * never overwrote that" is to look at both files afterwards.
 */

import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandReply, FeedbackAppFacts } from "@haruyuki/core";

import {
  FEEDBACK_COMMAND_PATH,
  createFeedbackCommandDispatch,
} from "../feedback-command-dispatch.js";
import {
  FEEDBACK_WRITE_ATTEMPTS,
  ensureFeedbackFolder,
  feedbackFolderOf,
} from "../feedback-export.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import type { PanelCommandScope } from "../../shared/panel-command-messages.js";

const HOME = "C:\\Users\\ada\\AppData\\Roaming\\Haruyuki\\engine-home";
const GENERATION = 3;

/** The instant every report in this file is pinned to. */
const AT = new Date("2026-01-02T03:04:05.678Z");

/** The report name the shared builder derives from {@link AT}. */
const REPORT_NAME = "feedback-2026-01-02T03-04-05-678Z.txt";

const SCOPE: PanelCommandScope = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

const APP: FeedbackAppFacts = {
  version: "0.1.0 (VS Code 1.144.0)",
  electron: "45.3.2",
  node: "24.0.0",
  platform: "win32",
  arch: "x64",
  locale: "en",
};

/** One live connection state, in the shape the workspace source answers. */
interface ConnectionState {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
}

/** A source that answers one fixed connection and refuses every engine call. */
function sourceOf(connection: ConnectionState): AgentCommandSource {
  return {
    connection: () => connection,
    invoke: async (): Promise<CommandReply> => ({
      ok: false,
      code: "REJECTED",
      detail: "this fake answers no engine command",
    }),
  };
}

/** The live connection every well-bound case runs under. */
const CONNECTED: ConnectionState = { home: HOME, generation: GENERATION, phase: "connected" };

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "haruyuki-feedback-cmd-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** What one dispatch run needs, with the well-bound defaults. */
interface RunOptions {
  readonly scope?: PanelCommandScope;
  readonly connection?: ConnectionState;
  readonly app?: () => FeedbackAppFacts;
  readonly reveal?: (folder: string) => Promise<unknown>;
}

/**
 * Run one command against the temporary storage root.
 *
 * @param options overrides for the well-bound default
 * @param args what the reader typed after the path
 * @returns the reply and the folder the reports go to
 */
async function run(
  options: RunOptions = {},
  args = "",
): Promise<{ reply: CommandReply; folder: string }> {
  const folder = feedbackFolderOf(root);
  const dispatch = createFeedbackCommandDispatch({
    source: sourceOf(options.connection ?? CONNECTED),
    storageRoot: () => root,
    app: options.app ?? (() => APP),
    reveal: options.reveal ?? ((target: string) => Promise.resolve(target)),
    now: () => AT,
  });

  return {
    reply: await dispatch.run(options.scope ?? SCOPE, FEEDBACK_COMMAND_PATH, args),
    folder,
  };
}

/**
 * The report path and byte count one receipt names.
 *
 * @param reply a completed reply
 * @returns the two facts the receipt printed
 */
function receiptOf(reply: CommandReply): { readonly path: string; readonly bytes: number } {
  if (!reply.ok || reply.completion !== "answered") {
    throw new Error("expected a completed reply");
  }

  const body = reply.data as {
    readonly path?: unknown;
    readonly bytes?: unknown;
    readonly output?: unknown;
  };
  const data = body;
  const output = body.output;

  if (typeof data.path !== "string" || typeof data.bytes !== "number") {
    throw new Error("the reply carries no report facts");
  }

  if (typeof output !== "string") throw new Error("the reply carries no receipt text");

  return { path: data.path, bytes: data.bytes };
}

/** @param reply a completed reply @returns the receipt text it carries */
function receiptTextOf(reply: CommandReply): string {
  if (!reply.ok || reply.completion !== "answered") {
    throw new Error("expected a completed reply");
  }

  return String((reply.data as { readonly output?: unknown }).output);
}

describe("the export", () => {
  it("writes one report into the documented folder and names it in the receipt", async () => {
    const { reply, folder } = await run();
    const { path, bytes } = receiptOf(reply);

    expect(path).toBe(join(folder, REPORT_NAME));
    expect(await readFile(path, "utf8")).toContain("Haruyuki GUI local feedback report");
    expect((await stat(path)).size).toBe(bytes);
    expect(await readdir(folder)).toEqual([REPORT_NAME]);

    const receipt = receiptTextOf(reply);

    expect(
      receipt.startsWith(`saved a local feedback report to ${path} (${String(bytes)} bytes)`),
    ).toBe(true);
    expect(receipt).toContain("nothing was sent anywhere");
    expect(receipt).toContain("masked: credentials and absolute paths");
  });

  it("states the pane's scope and the facts this shell can read", async () => {
    const { reply } = await run();
    const text = await readFile(receiptOf(reply).path, "utf8");

    expect(text).toContain(`generated: ${AT.toISOString()}`);
    expect(text).toContain("app: 0.1.0 (VS Code 1.144.0)");
    expect(text).toContain("agent-ada");
    expect(text).toContain("conv-1");
    expect(text).toContain(`generation ${String(GENERATION)}`);
    // The editor shell keeps no log file and no crash records, and the report says
    // so in the shared builder's own words rather than pretending it read one.
    expect(text).toContain("no shell log records were readable");
    expect(text).toContain("none recorded");
  });

  it("masks a credential-shaped value and an absolute path before the write", async () => {
    const app = (): FeedbackAppFacts => ({
      ...APP,
      version: "0.1.0 --apiKey=sk-live-0123456789abcdef",
      electron: "C:\\Users\\ada\\AppData\\Local\\haruyuki\\electron.exe",
    });
    const { reply } = await run({ app });
    const text = await readFile(receiptOf(reply).path, "utf8");

    // The two shapes a reader must never paste into an issue.
    expect(text).not.toContain("sk-live-0123456789abcdef");
    expect(text).not.toContain("C:\\Users\\ada");

    // Both markers are present, so the report still says something was removed.
    expect(text).toContain("[redacted]");
    expect(text).toContain("<path>");

    // The pane's home is an absolute path on this host and is masked like the rest.
    expect(text).not.toContain(HOME);
  });

  it("writes a second file instead of replacing the first report", async () => {
    const first = receiptOf((await run()).reply);
    const firstText = await readFile(first.path, "utf8");
    const second = receiptOf((await run()).reply);

    expect(second.path).not.toBe(first.path);
    expect(second.path.endsWith("-2.txt")).toBe(true);
    expect(await readFile(first.path, "utf8")).toBe(firstText);
    expect(await readdir(feedbackFolderOf(root))).toHaveLength(2);
  });

  it("reports the operating system's refusal when the folder cannot be created", async () => {
    // A file where the folder belongs: the write cannot happen, so no receipt may
    // claim one and the reader's line stays where it was typed.
    await writeFile(join(root, "feedback"), "not a folder", "utf8");

    const { reply } = await run();

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) expect(reply.detail).toContain("the feedback report could not be written:");

    const entries = await readdir(root);

    expect(entries).toContain("feedback");
    expect(entries).toHaveLength(1);
  });
});

describe("the reveal", () => {
  it("opens the folder the host composed, and nothing else", async () => {
    const reveal = vi.fn((target: string): Promise<unknown> => Promise.resolve(target));
    const { reply, folder } = await run({ reveal }, "open");

    expect(reveal).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledWith(folder);
    expect(receiptTextOf(reply)).toBe(`opened the local feedback folder: ${folder}`);
    // Creating the folder is all a reveal may do: no report appears with it.
    expect(await readdir(folder)).toEqual([]);
  });

  it("refuses a path after the word instead of opening it", async () => {
    const reveal = vi.fn((target: string): Promise<unknown> => Promise.resolve(target));
    const { reply, folder } = await run({ reveal }, "open C:\\Windows\\System32");

    expect(reveal).not.toHaveBeenCalled();
    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) expect(reply.detail).toContain("usage: /maintenance feedback");
    await expect(stat(folder)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("answers a refusal when the editor's reveal command fails", async () => {
    const reveal = (): Promise<unknown> => Promise.reject(new Error("the file manager refused"));
    const { reply } = await run({ reveal }, "open");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) {
      expect(reply.detail).toBe(
        "the feedback folder could not be opened: the file manager refused",
      );
    }
  });
});

describe("the fence", () => {
  it("refuses with the host's sentence when no connection is live", async () => {
    const { reply, folder } = await run({
      connection: { home: HOME, generation: GENERATION, phase: "starting" },
    });

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) expect(reply.detail).toContain("not bound to a live engine connection");
    await expect(stat(folder)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses when the pane named no agent", async () => {
    const { reply, folder } = await run({
      scope: { agentId: " ", conversationId: "conv-1" },
    });

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    await expect(stat(folder)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses when the activation the page captured has moved", async () => {
    const { reply, folder } = await run({
      scope: {
        ...SCOPE,
        origin: { homeId: HOME, connectionGeneration: String(GENERATION - 1) },
      },
    });

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) expect(reply.detail).toContain("the connection moved since this page read it");
    await expect(stat(folder)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a path this dispatcher does not carry", async () => {
    const dispatch = createFeedbackCommandDispatch({
      source: sourceOf(CONNECTED),
      storageRoot: () => root,
      app: () => APP,
      reveal: (target: string) => Promise.resolve(target),
    });

    expect(dispatch.handles(FEEDBACK_COMMAND_PATH)).toBe(true);
    expect(dispatch.handles("maintenance bg")).toBe(false);
    expect(await dispatch.run(SCOPE, "maintenance bg", "")).toMatchObject({
      ok: false,
      code: "COMMAND_UNKNOWN_CAPABILITY",
    });
  });
});

describe("the shared writer's limits", () => {
  it("resolves a name collision without overwriting", () => {
    // Guards the expectation above: the writer's own budget is what makes a second
    // export possible, and a zero-attempt writer would fail the same case.
    expect(FEEDBACK_WRITE_ATTEMPTS).toBeGreaterThan(1);
  });

  it("keeps the folder creation idempotent for a reveal after an export", async () => {
    await run();
    const folder = await ensureFeedbackFolder(root);

    expect(basename(folder)).toBe("feedback");
    expect(await readdir(folder)).toHaveLength(1);
  });
});
