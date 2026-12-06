/**
 * The `schtasks` process boundary: one command's bytes turned into text.
 *
 * Both shells start `schtasks.exe` for every operation and hand the result to the
 * XML reader in `./task-xml`. The tool writes its `/Query /XML` answer as UTF-16
 * with a byte-order mark, while the convenience of asking `child_process` for
 * `encoding: "utf8"` decodes the stream as UTF-8: every ASCII character arrives
 * as itself followed by a NUL, and every non-ASCII character -- an account name,
 * a user-data path with an accent -- arrives as a replacement character or as two
 * unrelated ASCII bytes (the pair its UTF-16 code unit happened to spell). The
 * reader's NUL-dropping tolerates the first kind and cannot recover the second,
 * so the decode has to happen here, once, before either shell sees text.
 *
 * Four rules shape it.
 *
 * - **A byte-order mark names the encoding.** UTF-16LE, UTF-16BE and UTF-8 are
 *   recognised by their marks and decoded with the encoding the mark names. A
 *   stream without a mark is decoded as UTF-8, which is what the boundary did
 *   before this module existed, so an unmarked payload reads exactly as it used
 *   to. Nothing sniffs NUL interleaving: an unmarked stream carries no statement
 *   about its encoding, and a guess that is wrong is a corrupted account name.
 *
 * - **A marked stream that cannot be decoded is refused, not guessed.** An odd
 *   number of bytes after a UTF-16 mark, or bytes that are not valid in the
 *   encoding the mark names, produce a refusal: the shell then reports that it
 *   has no reading rather than a plausible wrong one.
 *
 * - **Nothing here spawns a process.** The shell supplies its own call
 *   (`spawnSync` in both shells), which keeps `child_process` out of this package
 *   and keeps every test on an injected fake.
 *
 * - **The exit status is passed through unchanged.** A stream that cannot be
 *   decoded is the only reason this boundary raises an error; a command that ran
 *   and failed keeps its own status and its own text.
 */

import type { AutostartRunner } from "./autostart";

/** The Task Scheduler command-line tool both shells start. */
export const SCHTASKS_COMMAND = "schtasks.exe";

/** Exit status and byte streams of one injected process call. */
export interface SchtasksSpawnResult {
  /** Set only when the process could not be started at all. */
  readonly error?: Error | undefined;
  /** Exit status, or `null` when the process died without one. */
  readonly status: number | null;
  /** The command's standard output, still encoded. */
  readonly stdout: Uint8Array | null;
  /** The command's standard error, still encoded. */
  readonly stderr: Uint8Array | null;
}

/**
 * One injected process call: the shell's own `spawnSync`, narrowed to the one
 * invocation this boundary makes.
 */
export type SchtasksSpawn = (
  command: string,
  args: readonly string[],
  options: { readonly windowsHide: true },
) => SchtasksSpawnResult;

/** The encoding a byte-order mark named, or the unmarked UTF-8 default. */
export type TaskOutputEncoding = "utf-8" | "utf-16le" | "utf-16be";

/** The decode of one stream, or the reason the stream cannot be decoded. */
export type TaskOutputDecoding =
  | { readonly ok: true; readonly text: string; readonly encoding: TaskOutputEncoding }
  | { readonly ok: false; readonly detail: string };

/** UTF-8 byte-order mark, as Windows tools write it. */
const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;

/** UTF-16 little-endian byte-order mark; the one `schtasks` writes. */
const UTF16LE_BOM = [0xff, 0xfe] as const;

/** UTF-16 big-endian byte-order mark. */
const UTF16BE_BOM = [0xfe, 0xff] as const;

/**
 * Decode one output stream of a Task Scheduler command.
 *
 * The decision is made from the bytes alone, so a caller can use the same
 * function for standard output and for standard error and get the same answer
 * for the same stream.
 *
 * @param bytes the stream as the process wrote it
 * @returns the text and the encoding that produced it, or why it cannot be read
 */
export function decodeScheduledTaskOutput(bytes: Uint8Array): TaskOutputDecoding {
  if (startsWith(bytes, UTF16LE_BOM)) {
    return decodeUtf16(bytes.subarray(UTF16LE_BOM.length), "utf-16le", "little-endian");
  }

  if (startsWith(bytes, UTF16BE_BOM)) {
    return decodeUtf16(bytes.subarray(UTF16BE_BOM.length), "utf-16be", "big-endian");
  }

  if (startsWith(bytes, UTF8_BOM)) {
    return decodeStrict(bytes.subarray(UTF8_BOM.length), "utf-8", "UTF-8");
  }

  // Unmarked: the previous behaviour, verbatim. A lossy decode is what
  // `spawnSync({ encoding: "utf8" })` did, and it is kept for the two streams
  // that carry no self-description -- a diagnostic from a non-English Windows is
  // in the machine's ANSI code page, and refusing it would replace the command's
  // own explanation with a decoding error.
  return { ok: true, text: new TextDecoder("utf-8").decode(bytes), encoding: "utf-8" };
}

/**
 * Build the runner both shells inject into the autostart plan.
 *
 * The command, the hidden window and the decoding live here; the process call is
 * the shell's. A launch failure is thrown rather than reported as an exit code,
 * because the plan quotes a runner that could not start and a made-up status
 * would read as a command that ran and failed.
 *
 * @param spawn the shell's process call
 * @returns the runner the core plan invokes
 */
export function createScheduledTaskRunner(spawn: SchtasksSpawn): AutostartRunner {
  return (args) => {
    const result = spawn(SCHTASKS_COMMAND, [...args], { windowsHide: true });

    if (result.error !== undefined) throw result.error;

    return {
      code: result.status ?? -1,
      stdout: decodeStream("standard output", result.stdout),
      stderr: decodeStream("standard error", result.stderr),
    };
  };
}

/** One stream, refused with a sentence when the mark's encoding cannot read it. */
function decodeStream(stream: string, bytes: Uint8Array | null): string {
  const decoding = decodeScheduledTaskOutput(bytes ?? new Uint8Array(0));

  if (decoding.ok) return decoding.text;

  throw new Error(
    `The ${stream} of "${SCHTASKS_COMMAND}" could not be decoded (${decoding.detail}), so the shell has no reading to report`,
  );
}

/** True when the stream begins with exactly `prefix`. */
function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;

  return prefix.every((byte, index) => bytes[index] === byte);
}

/**
 * Decode a UTF-16 stream whose byte-order mark was already removed.
 *
 * The length check comes first because the decoder would otherwise silently drop
 * a trailing half code unit, which is exactly the guessing this module refuses.
 */
function decodeUtf16(
  body: Uint8Array,
  encoding: "utf-16le" | "utf-16be",
  order: string,
): TaskOutputDecoding {
  if (body.length % 2 !== 0) {
    return {
      ok: false,
      detail: `its UTF-16 ${order} byte-order mark is followed by an odd number of bytes, so the last character is truncated`,
    };
  }

  return decodeStrict(body, encoding, `UTF-16 ${order}`);
}

/** Strict decode; invalid bytes are a refusal rather than replacement characters. */
function decodeStrict(
  body: Uint8Array,
  encoding: TaskOutputEncoding,
  label: string,
): TaskOutputDecoding {
  try {
    return { ok: true, text: new TextDecoder(encoding, { fatal: true }).decode(body), encoding };
  } catch {
    return {
      ok: false,
      detail: `its ${label} byte-order mark is followed by bytes that are not valid ${label} text`,
    };
  }
}
