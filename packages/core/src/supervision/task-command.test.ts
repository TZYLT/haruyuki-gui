/**
 * The `schtasks` process boundary: bytes in, text out.
 *
 * `schtasks /Query /XML` writes the task definition as UTF-16LE with a
 * byte-order mark. These cases build that stream for real -- Node encodes the
 * document, nothing here is a string that was never encoded -- and then read it
 * twice: once the way the shells used to (a UTF-8 decode of the same bytes, which
 * is what `spawnSync({ encoding: "utf8" })` did) and once through the runner both
 * shells now inject. The first reading is shown to be wrong or refused; the
 * second is compared with the document the payload encodes.
 *
 * Every case uses an injected spawn: no test spawns `schtasks` and no test
 * touches a scheduled task.
 */

import { describe, expect, it } from "vitest";

import {
  createScheduledTaskRunner,
  decodeScheduledTaskOutput,
  SCHTASKS_COMMAND,
  type SchtasksSpawn,
  type SchtasksSpawnResult,
} from "./task-command";
import { parseScheduledTaskRegistration, type ScheduledTaskRegistration } from "./task-xml";

const WSCRIPT = String.raw`C:\Windows\System32\wscript.exe`;

/**
 * The account the payload stores: a German/Scandinavian name with two accented
 * letters, escaped so this source file stays ASCII.
 */
const ACCOUNT = "WINSRV\\Zo\u00EB \u00C5ngstr\u00F6m";

/** The launcher path the payload references; non-ASCII on purpose. */
const LAUNCHER = "C:\\Users\\Zo\u00EB\\AppData\\Roaming\\Haruyuki\\autostart\\4f2c9a1b7e3d5062.vbs";

/** Escape a value for XML text, as the string is what `schtasks` stored. */
function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * A whole `/Query /XML` answer, in the shape `schtasks` writes it.
 *
 * The sections are the ones the reader consumes: the account, the one-minute
 * repetition, the definition switch and the action that names the launcher.
 */
function taskDocument(userId: string, launcherPath: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    `<RegistrationInfo><Author>${xmlEscape(userId)}</Author></RegistrationInfo>`,
    "<Triggers><TimeTrigger><Repetition>",
    "<Interval>PT1M</Interval>",
    "<Duration>P1D</Duration>",
    "<StopAtDurationEnd>false</StopAtDurationEnd>",
    "</Repetition>",
    "<StartBoundary>2026-01-05T09:00:00</StartBoundary>",
    "<Enabled>true</Enabled>",
    "</TimeTrigger></Triggers>",
    `<Principals><Principal id="Author"><UserId>${xmlEscape(userId)}</UserId>`,
    "<LogonType>InteractiveToken</LogonType>",
    "<RunLevel>LeastPrivilege</RunLevel></Principal></Principals>",
    "<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "<DisallowStartIfOnBatteries>true</DisallowStartIfOnBatteries>",
    "<Enabled>true</Enabled><Hidden>false</Hidden></Settings>",
    `<Actions Context="Author"><Exec><Command>${xmlEscape(WSCRIPT)}</Command>`,
    `<Arguments>${xmlEscape(`"${launcherPath}"`)}</Arguments></Exec></Actions>`,
    "</Task>",
  ].join("");
}

/** The document these cases use, with the accented account and launcher. */
const DOCUMENT = taskDocument(ACCOUNT, LAUNCHER);

/** One stream encoded as UTF-16LE behind its byte-order mark, as the tool writes it. */
function utf16LittleEndian(text: string): Uint8Array {
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
}

/** The same text encoded as UTF-16BE behind its byte-order mark. */
function utf16BigEndian(text: string): Uint8Array {
  const body = Buffer.from(text, "utf16le");

  body.swap16();

  return new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), body]));
}

/** The same text encoded as UTF-8 behind a UTF-8 byte-order mark. */
function utf8WithMark(text: string): Uint8Array {
  return new Uint8Array(
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]),
  );
}

/** The payload the UTF-16LE stream really carries, read as the document it is. */
function documentOf(payload: string): ScheduledTaskRegistration {
  const parsed = parseScheduledTaskRegistration(payload);

  expect(parsed, "the payload was rejected").not.toBeNull();
  if (parsed === null) throw new Error("the payload was rejected");

  return parsed;
}

/** A spawn that answers one recorded stream pair and records what it was asked. */
function spawnAnswering(answer: Partial<SchtasksSpawnResult>): SchtasksSpawn & {
  readonly calls: { command: string; args: readonly string[]; options: unknown }[];
} {
  const calls: { command: string; args: readonly string[]; options: unknown }[] = [];

  const spawn = ((command: string, args: readonly string[], options: unknown) => {
    calls.push({ command, args, options });

    return {
      status: 0,
      stdout: null,
      stderr: new Uint8Array(0),
      ...answer,
    } satisfies SchtasksSpawnResult;
  }) as SchtasksSpawn & {
    readonly calls: { command: string; args: readonly string[]; options: unknown }[];
  };

  return Object.assign(spawn, { calls });
}

/** The query arguments the core plan builds for one task name. */
const QUERY = ["/Query", "/XML", "/TN", "Haruyuki Schedule Tick 4f2c9a1b7e3d5062"] as const;

describe("the old boundary, a UTF-8 decode of a UTF-16 stream", () => {
  it("loses an accented account name and still reports a reading", () => {
    const bytes = utf16LittleEndian(DOCUMENT);

    // Exactly what `spawnSync(..., { encoding: "utf8" })` produced: the bytes are
    // UTF-16LE, the decode is UTF-8, so the mark becomes replacement characters
    // and the accented letter becomes a replacement character inside the name.
    const decodedAsUtf8 = Buffer.from(bytes).toString("utf8");

    expect(decodedAsUtf8.startsWith("\uFFFD")).toBe(true);

    const registration = documentOf(decodedAsUtf8);

    // The reading is not refused; it is wrong. Each accented letter of the
    // account became a replacement character, and the launcher path lost the same
    // letter, which is what makes the ownership comparison fail.
    expect(registration.principal.runAs).toBe("WINSRV\\Zo\uFFFD \uFFFDngstr\uFFFDm");
    expect(registration.principal.runAs).not.toBe(ACCOUNT);
    expect(registration.action.launcher).toContain("\uFFFD");
  });

  it("silently invents an ASCII account for a CJK user name", () => {
    // U+5F20 U+4F1F spell two UTF-16LE code units whose halves are printable
    // ASCII, so the wrong decode produces a plausible name with no marker at all.
    const document = taskDocument("\u5F20\u4F1F", LAUNCHER);
    const decodedAsUtf8 = Buffer.from(utf16LittleEndian(document)).toString("utf8");
    const registration = documentOf(decodedAsUtf8);

    expect(registration.principal.runAs).toBe("_\u001FO");
    expect(registration.principal.runAs).not.toBe("\u5F20\u4F1F");
    expect(registration.principal.runAs).not.toContain("\uFFFD");
  });
});

describe("the decoded stream", () => {
  it("names the encoding a byte-order mark states", () => {
    expect(decodeScheduledTaskOutput(utf16LittleEndian(DOCUMENT))).toEqual({
      ok: true,
      text: DOCUMENT,
      encoding: "utf-16le",
    });

    expect(decodeScheduledTaskOutput(utf16BigEndian(DOCUMENT))).toEqual({
      ok: true,
      text: DOCUMENT,
      encoding: "utf-16be",
    });

    expect(decodeScheduledTaskOutput(utf8WithMark(DOCUMENT))).toEqual({
      ok: true,
      text: DOCUMENT,
      encoding: "utf-8",
    });
  });

  it("reads the accented account, the minute period and the enabled switch", async () => {
    const bytes = utf16LittleEndian(DOCUMENT);
    const runner = createScheduledTaskRunner(spawnAnswering({ stdout: bytes }));

    const result = await runner(QUERY);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");

    const registration = documentOf(result.stdout);

    expect(registration.principal.runAs).toBe(ACCOUNT);
    expect(registration.principal.runAsKind).toBe("user");
    expect(registration.principal.logonType).toBe("InteractiveToken");
    expect(registration.trigger?.repetition?.interval).toBe("PT1M");
    expect(registration.trigger?.repetition?.duration).toBe("P1D");
    expect(registration.definitionEnabled).toBe(true);
    expect(registration.action.launcher).toBe(LAUNCHER);
  });

  it("starts the one command both shells share, with its window hidden", async () => {
    const spawn = spawnAnswering({ stdout: utf16LittleEndian(DOCUMENT) });

    await createScheduledTaskRunner(spawn)(QUERY);

    expect(spawn.calls).toEqual([
      { command: SCHTASKS_COMMAND, args: [...QUERY], options: { windowsHide: true } },
    ]);
    expect(SCHTASKS_COMMAND).toBe("schtasks.exe");
  });
});

describe("a payload the decoding must not guess at", () => {
  it("keeps an unmarked UTF-8 payload exactly as it was read before", () => {
    const unmarked = new Uint8Array(Buffer.from(DOCUMENT, "utf8"));

    expect(decodeScheduledTaskOutput(unmarked)).toEqual({
      ok: true,
      text: DOCUMENT,
      encoding: "utf-8",
    });
    expect(documentOf(DOCUMENT).principal.runAs).toBe(ACCOUNT);
  });

  it("keeps the previous lossy reading for an unmarked stream that is not UTF-8", () => {
    // A diagnostic in a Windows ANSI code page carries no byte-order mark, so
    // there is no encoding to decode it with; the reading stays what it was.
    const ansi = new Uint8Array([0xb2, 0xe2, 0xca, 0xd4]);

    const decoding = decodeScheduledTaskOutput(ansi);

    expect(decoding.ok).toBe(true);
    expect(decoding.ok && decoding.text).toBe("\uFFFD\uFFFD\uFFFD\uFFFD");
  });

  it("refuses a UTF-16 mark whose payload ends mid character", () => {
    const bytes = utf16LittleEndian(DOCUMENT);
    const truncated = bytes.subarray(0, bytes.length - 1);

    expect(decodeScheduledTaskOutput(truncated)).toEqual({
      ok: false,
      detail: expect.stringContaining("odd number of bytes"),
    });
  });

  it("refuses a UTF-16 mark whose payload holds an unpaired surrogate", () => {
    // U+D800 is a high surrogate with no low half after it: valid bytes, not text.
    const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0xd8]);

    expect(decodeScheduledTaskOutput(bytes)).toEqual({
      ok: false,
      detail: expect.stringContaining("not valid UTF-16"),
    });
  });

  it("refuses a UTF-8 mark whose payload is not valid UTF-8", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0xeb, 0x00]);

    expect(decodeScheduledTaskOutput(bytes)).toEqual({
      ok: false,
      detail: expect.stringContaining("not valid UTF-8"),
    });
  });

  it("raises instead of handing a partial reading to the reader", () => {
    const bytes = utf16LittleEndian(DOCUMENT);
    const runner = createScheduledTaskRunner(
      spawnAnswering({ stdout: bytes.subarray(0, bytes.length - 1) }),
    );

    expect(() => runner(QUERY)).toThrow(/could not be decoded/u);
    expect(() => runner(QUERY)).toThrow(/standard output/u);
  });
});

describe("the runner's status and launch failure", () => {
  it("passes a failed exit status and its own diagnostic through", async () => {
    const stderr = utf16LittleEndian("ERROR: The system cannot find the file specified.");
    const runner = createScheduledTaskRunner(
      spawnAnswering({ status: 1, stdout: new Uint8Array(0), stderr }),
    );

    const result = await runner(QUERY);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("ERROR: The system cannot find the file specified.");
  });

  it("throws the launch error unchanged, rather than inventing a status", () => {
    const error = new Error("spawnSync schtasks.exe ENOENT");
    const runner = createScheduledTaskRunner(spawnAnswering({ error }));

    expect(() => runner(QUERY)).toThrow(error);
  });
});
