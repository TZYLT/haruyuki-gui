/**
 * The open-file and diff commands: the editor calls they make and the sentence
 * each refusal produces.
 *
 * The editor is a double, not a running window. Each handler is built by its own
 * factory over a probe, a URI factory and one editor call, because that is the
 * whole surface these commands use; what is pinned here is the call they make on
 * success and the cause they report on every failure, including the editor's own
 * refusal read back into this module's vocabulary.
 */

import { describe, expect, it } from "vitest";

import type { ShellLog } from "../log.js";
import {
  createOpenDiffCommand,
  createOpenFileInEditorCommand,
  NATIVE_DIFF_TITLE_SEPARATOR,
  nativeDiffNotice,
  nativeDiffTitle,
  nativeFileNotice,
  type NativeDiffCommandDeps,
  type NativeFileCommandDeps,
  type NativeFileProbe,
  type NativeUriLike,
} from "../native-file-commands.js";

/** One fake URI, with the path it was built from kept for the assertions. */
interface FakeUri extends NativeUriLike {
  readonly path: string;
}

/** The engine home the cases treat as one machine's storage root. */
const HOME = "J:\\engine-home";

/** One file under the home. */
const NOTES = `${HOME}\\agents\\agent-ada\\memory\\notes.md`;

/** A second file, so a diff has two distinct sides. */
const OLD_NOTES = `${HOME}\\agents\\agent-ada\\memory\\notes.old.md`;

/** A POSIX spelling, which is absolute on the platform that produced it. */
const POSIX_NOTES = "/home/agents/agent-ada/memory/notes.md";

/** A file that the probe reports as readable. */
const READABLE: NativeFileProbe = { kind: "file", size: 128 };

/** A log that keeps the codes a case asserts on. */
function recordingLog(): ShellLog & { readonly codes: string[] } {
  const codes: string[] = [];

  return {
    codes,
    write: () => undefined,
    event: (code) => {
      codes.push(code);
    },
    failure: () => undefined,
    show: () => undefined,
    droppedLines: 0,
  };
}

/**
 * Build one fake URI.
 *
 * @param path the absolute path the URI names
 * @returns the URI double
 */
function uriOf(path: string): FakeUri {
  return { path, toString: () => `file:///${path.replace(/\\/gu, "/")}` };
}

/** One probe answer: what the probe reports, or the error it throws. */
type ProbeAnswer = NativeFileProbe | Error;

/** One open-file harness: the command, its editor double and its log. */
interface OpenHarness {
  readonly run: (
    argument?: unknown,
  ) => Promise<Awaited<ReturnType<ReturnType<typeof createOpenFileInEditorCommand>>>>;
  readonly notified: string[];
  readonly shown: { readonly uri: FakeUri; readonly options: unknown }[];
  readonly probed: string[];
  readonly uris: string[];
  readonly log: ShellLog & { readonly codes: string[] };
}

/**
 * Build the open-file command over one probe table.
 *
 * @param answers probe answers by path
 * @param options the large-file limit and the reveal's own failure
 * @returns the harness
 */
function openHarness(
  answers: Readonly<Record<string, ProbeAnswer>>,
  options: { readonly maxBytes?: number; readonly revealThrows?: unknown } = {},
): OpenHarness {
  const notified: string[] = [];
  const shown: { uri: FakeUri; options: unknown }[] = [];
  const probed: string[] = [];
  const uris: string[] = [];
  const log = recordingLog();

  const deps: NativeFileCommandDeps = {
    toUri: (path) => {
      uris.push(path);

      return uriOf(path);
    },
    probe: async (path) => {
      probed.push(path);

      const answer = answers[path];

      if (answer === undefined) throw new Error(`unexpected probe of ${path}`);
      if (answer instanceof Error) throw answer;

      return answer;
    },
    showDocument: async (uri, revealOptions) => {
      if (options.revealThrows !== undefined) throw options.revealThrows;

      shown.push({ uri: uri as FakeUri, options: revealOptions });
    },
    notify: (message) => {
      notified.push(message);
    },
    log,
    ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
  };

  return { run: createOpenFileInEditorCommand(deps), notified, shown, probed, uris, log };
}

/** One diff harness: the command, its editor double and its log. */
interface DiffHarness {
  readonly run: (
    argument?: unknown,
  ) => Promise<Awaited<ReturnType<ReturnType<typeof createOpenDiffCommand>>>>;
  readonly notified: string[];
  readonly diffs: { readonly left: FakeUri; readonly right: FakeUri; readonly title: string }[];
  readonly probed: string[];
  readonly log: ShellLog & { readonly codes: string[] };
}

/**
 * Build the diff command over one probe table.
 *
 * @param answers probe answers by path
 * @param options the diff call's own failure
 * @returns the harness
 */
function diffHarness(
  answers: Readonly<Record<string, ProbeAnswer>>,
  options: { readonly diffThrows?: unknown } = {},
): DiffHarness {
  const notified: string[] = [];
  const diffs: { left: FakeUri; right: FakeUri; title: string }[] = [];
  const probed: string[] = [];
  const log = recordingLog();

  const deps: NativeDiffCommandDeps = {
    toUri: uriOf,
    probe: async (path) => {
      probed.push(path);

      const answer = answers[path];

      if (answer === undefined) throw new Error(`unexpected probe of ${path}`);
      if (answer instanceof Error) throw answer;

      return answer;
    },
    diff: async (left, right, title) => {
      if (options.diffThrows !== undefined) throw options.diffThrows;

      diffs.push({ left: left as FakeUri, right: right as FakeUri, title });
    },
    notify: (message) => {
      notified.push(message);
    },
    log,
  };

  return { run: createOpenDiffCommand(deps), notified, diffs, probed, log };
}

describe("the open-file command", () => {
  it("reveals the engine's real path in a permanent editor tab", async () => {
    const harness = openHarness({ [NOTES]: READABLE });

    await expect(harness.run(NOTES)).resolves.toEqual({ kind: "opened", path: NOTES });
    expect(harness.uris).toEqual([NOTES]);
    expect(harness.shown).toHaveLength(1);
    expect(harness.shown[0]?.uri.path).toBe(NOTES);
    expect(harness.shown[0]?.options).toEqual({ preview: false });
    expect(harness.notified).toEqual([]);
    expect(harness.log.codes).toEqual([]);
  });

  it("accepts a POSIX absolute path on the platform that spells it that way", async () => {
    const harness = openHarness({ [POSIX_NOTES]: READABLE });

    await expect(harness.run(POSIX_NOTES)).resolves.toEqual({
      kind: "opened",
      path: POSIX_NOTES,
    });
  });

  it("trims a path that was pasted with a trailing newline", async () => {
    const harness = openHarness({ [NOTES]: READABLE });

    await harness.run(`${NOTES}\n`);

    expect(harness.uris).toEqual([NOTES]);
  });

  it.each([
    ["no argument", undefined],
    ["a non-string argument", 42],
    ["an empty string", "   "],
    ["a relative path", "notes.md"],
    ["a path with a control character", `${NOTES}\u0000`],
  ])("refuses %s before asking the editor", async (_case, argument) => {
    const harness = openHarness({});

    const outcome = await harness.run(argument);

    expect(outcome.kind).toBe("refused");
    expect(outcome).toMatchObject({ code: "INVALID_PATH" });
    expect(harness.shown).toEqual([]);
    expect(harness.probed).toEqual([]);
    expect(harness.notified).toEqual([nativeFileNotice("INVALID_PATH", "")]);
    expect(harness.log.codes).toEqual(["NATIVE_FILE_REFUSED"]);
  });

  it("names a file that is not on disk", async () => {
    const harness = openHarness({ [NOTES]: { kind: "missing" } });

    await expect(harness.run(NOTES)).resolves.toEqual({
      kind: "refused",
      code: "NOT_FOUND",
      path: NOTES,
    });
    expect(harness.notified[0]).toContain(NOTES);
    expect(harness.notified[0]).toContain("not on disk");
    expect(harness.shown).toEqual([]);
  });

  it("names a file the system denies access to", async () => {
    const harness = openHarness({ [NOTES]: { kind: "denied" } });

    await expect(harness.run(NOTES)).resolves.toMatchObject({ code: "PERMISSION" });
    expect(harness.notified[0]).toContain(NOTES);
    expect(harness.notified[0]).toContain("denied access");
    expect(harness.shown).toEqual([]);
  });

  it("refuses a file over the editor's large-file limit", async () => {
    const harness = openHarness({ [NOTES]: { kind: "file", size: 4096 } }, { maxBytes: 1024 });

    await expect(harness.run(NOTES)).resolves.toMatchObject({ code: "TOO_LARGE" });
    expect(harness.notified[0]).toContain("too large");
    expect(harness.shown).toEqual([]);
  });

  it("refuses a path that names a folder", async () => {
    const harness = openHarness({ [NOTES]: { kind: "directory" } });

    await expect(harness.run(NOTES)).resolves.toMatchObject({ code: "NOT_A_FILE" });
    expect(harness.notified[0]).toContain("folder");
  });

  it("reads the editor's own refusal back into the same causes", async () => {
    const missing = new Error("the file is gone");
    missing.name = "FileNotFound";
    const denied = new Error("the file may not be read");
    denied.name = "NoPermissions";

    await expect(
      openHarness({ [NOTES]: READABLE }, { revealThrows: missing }).run(NOTES),
    ).resolves.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      openHarness({ [NOTES]: READABLE }, { revealThrows: denied }).run(NOTES),
    ).resolves.toMatchObject({ code: "PERMISSION" });
    await expect(
      openHarness({ [NOTES]: READABLE }, { revealThrows: new Error("the editor is closing") }).run(
        NOTES,
      ),
    ).resolves.toMatchObject({ code: "OPEN_FAILED" });
  });

  it("reports a probe that could not answer", async () => {
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });

    await expect(openHarness({ [NOTES]: denied }).run(NOTES)).resolves.toMatchObject({
      code: "PERMISSION",
    });
    await expect(
      openHarness({ [NOTES]: new Error("no answer") }).run(NOTES),
    ).resolves.toMatchObject({
      code: "PROBE_FAILED",
    });
  });
});

describe("the diff command", () => {
  it("opens both sides at the editor's file URIs, with the caller's labels", async () => {
    const harness = diffHarness({ [OLD_NOTES]: READABLE, [NOTES]: READABLE });

    const outcome = await harness.run({
      left: { path: OLD_NOTES, label: "notes.md @ abc123" },
      right: { path: NOTES, label: "notes.md (working tree)" },
    });

    expect(outcome).toEqual({
      kind: "opened",
      title: `notes.md @ abc123${NATIVE_DIFF_TITLE_SEPARATOR}notes.md (working tree)`,
    });
    expect(harness.diffs).toHaveLength(1);
    expect(harness.diffs[0]?.left.path).toBe(OLD_NOTES);
    expect(harness.diffs[0]?.right.path).toBe(NOTES);
    expect(harness.diffs[0]?.title).toContain(NATIVE_DIFF_TITLE_SEPARATOR);
    expect(harness.notified).toEqual([]);
  });

  it("defaults each side's label to its last path segment", () => {
    expect(nativeDiffTitle({ path: OLD_NOTES }, { path: NOTES })).toBe(
      `notes.old.md${NATIVE_DIFF_TITLE_SEPARATOR}notes.md`,
    );
    expect(nativeDiffTitle({ path: "/a/b/one.md" }, { path: "C:\\b\\two.md" })).toBe(
      `one.md${NATIVE_DIFF_TITLE_SEPARATOR}two.md`,
    );
  });

  it.each([
    ["no argument", undefined],
    ["an object with one side", { left: { path: NOTES } }],
    ["a side with no path", { left: { path: NOTES }, right: { label: "after" } }],
  ])("refuses %s", async (_case, argument) => {
    const harness = diffHarness({});

    await expect(harness.run(argument)).resolves.toMatchObject({
      kind: "refused",
      code: "INVALID_REQUEST",
      side: null,
    });
    expect(harness.diffs).toEqual([]);
    expect(harness.notified).toEqual([nativeDiffNotice("INVALID_REQUEST", null, "")]);
  });

  it("names the side that is not on disk", async () => {
    const harness = diffHarness({ [NOTES]: READABLE, [OLD_NOTES]: { kind: "missing" } });

    const outcome = await harness.run({ left: { path: OLD_NOTES }, right: { path: NOTES } });

    expect(outcome).toMatchObject({ kind: "refused", code: "NOT_FOUND", side: "left" });
    expect(harness.notified[0]).toContain("left side");
    expect(harness.notified[0]).toContain(OLD_NOTES);
    expect(harness.diffs).toEqual([]);
  });

  it("names the side the system denied", async () => {
    const harness = diffHarness({ [NOTES]: { kind: "denied" }, [OLD_NOTES]: READABLE });

    const outcome = await harness.run({ left: { path: OLD_NOTES }, right: { path: NOTES } });

    expect(outcome).toMatchObject({ kind: "refused", code: "PERMISSION", side: "right" });
    expect(harness.notified[0]).toContain("right side");
  });

  it("refuses a side that is not an absolute path", async () => {
    const harness = diffHarness({ [NOTES]: READABLE });

    const outcome = await harness.run({ left: { path: NOTES }, right: { path: "notes.md" } });

    expect(outcome).toMatchObject({ kind: "refused", code: "INVALID_PATH", side: "right" });
    expect(harness.probed).toEqual([]);
  });

  it("reports a diff the editor could not open", async () => {
    const harness = diffHarness(
      { [OLD_NOTES]: READABLE, [NOTES]: READABLE },
      { diffThrows: new Error("the editor is closing") },
    );

    await expect(
      harness.run({ left: { path: OLD_NOTES }, right: { path: NOTES } }),
    ).resolves.toMatchObject({ kind: "refused", code: "OPEN_FAILED" });
    expect(harness.notified).toEqual([nativeDiffNotice("OPEN_FAILED", "left", OLD_NOTES)]);
    expect(harness.log.codes).toEqual(["NATIVE_DIFF_REFUSED"]);
  });
});
