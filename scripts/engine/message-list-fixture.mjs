#!/usr/bin/env node
/**
 * message-list-fixture.mjs - derive, or re-check, the committed message.list fixture.
 *
 * The conversation page renders a `conversation_messages_list_response`, so it
 * needs that response in the shape the real engine produces, not a shape guessed
 * from the protocol types. This script produces exactly that:
 *
 *   1. write the deterministic home (scripts/engine/fixtures-home.mjs),
 *   2. record the message-list scenario against it with the real recorder
 *      (`record.mjs --home`), into a temporary file,
 *   3. keep the request and response frames, drop the wire envelope (its `at`
 *      and `recordedAt` values change every run),
 *   4. scrub and refuse machine-specific content, then write the JSON fixture.
 *
 * `--check` performs the same derivation and compares the result with the
 * committed file byte for byte, so the fixture cannot drift away from the
 * generator or from the engine build that produced it.
 *
 * ## Why the fixture is JSON in a subdirectory of fixtures/content/
 *
 * Every top-level `*.json` under fixtures/content/ is loaded by the content
 * package's fixture test as a hand-written `{note, cases}` input, and a top-level
 * wire fixture would make that suite fail on a missing `cases` field. A
 * subdirectory is not walked by that loader, so the recording sits next to the
 * content shape it explains without pretending to be one of its cases.
 *
 * ## What "scrubbed" means here
 *
 * The payload comes from a home whose every value is a constant, so the known
 * machine values are the recording machine's temp home, user name and host name.
 * Those are replaced with `<home>`, `user` and `synthetic-host`. Anything else
 * that would identify a machine - an absolute path outside the synthetic roots,
 * an email address, a bearer/64-hex/provider key - is a refusal rather than a
 * rewrite: a silent substitution would hide a real leak in the engine's answer
 * and change the shape a consumer is supposed to see.
 *
 * ## Determinism
 *
 * Nothing in the payload is read from a clock, a random source or the host: the
 * ids, dates and bodies are the generated home's constants. Two recordings of
 * the same request against two freshly generated homes were byte-identical. The
 * only varying values are the wire envelope's `at` offsets and the header's
 * `recordedAt`, and neither is part of the fixture.
 *
 * Usage:
 *   node scripts/engine/message-list-fixture.mjs              # rewrite the fixture
 *   node scripts/engine/message-list-fixture.mjs --check      # exit 1 on drift
 *   node scripts/engine/message-list-fixture.mjs --out <file> # another destination
 *   node scripts/engine/message-list-fixture.mjs --help
 *
 * Exit codes: 0 recorded or matching, 1 drift, 2 refusal, missing engine or bad usage.
 */
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { ENGINE_BUNDLE_PATH } from "./engine-artifact.mjs";
import { writeHome } from "./fixtures-home.mjs";
import messageList from "./scenarios/message-list.mjs";

const SELF_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), "..", "..");
const RECORD_SCRIPT = path.join(REPO_ROOT, "scripts", "engine", "record.mjs");
const BUNDLE_PATH = ENGINE_BUNDLE_PATH;
const FETCH_HINT = "node scripts/engine/fetch-engine.mjs";
const DEFAULT_OUT = path.join(
  REPO_ROOT,
  "fixtures",
  "content",
  "message-list",
  "message-list-fixture-home.json",
);
const RECORD_TIMEOUT_MS = 120_000;
const HOME_DIR_NAME = "home";
const RAW_FILE_NAME = "raw.jsonl";
const SEND_FILE_NAME = "send.json";
const HOME_PLACEHOLDER = "<home>";
const USER_PLACEHOLDER = "user";
const HOST_PLACEHOLDER = "synthetic-host";
/** The only absolute-path roots the corpus treats as synthetic. */
const SYNTHETIC_PATH_ROOTS = ["c:/work", "/tmp/x"];
/** A Windows drive path; the lookbehind keeps it out of URLs. */
const WINDOWS_ABSOLUTE_PATH = /(?<![\w:/\\])[A-Za-z]:[\\/][^\s"'<>|,;]*/g;
/** A POSIX path candidate; boundaries are judged in `hasForeignAbsolutePath`. */
const POSIX_PATH_CANDIDATE = /\/[\w.-]+(?:\/[\w.-]+)*/g;
const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i;
const HEX_TOKEN = /(?<![0-9A-Za-z])[0-9a-fA-F]{64}(?![0-9A-Za-z])/;
const PROVIDER_KEY = /(?<![0-9A-Za-z])sk-[A-Za-z0-9_-]{16,}/;
const NOTE =
  "Real conversation_messages_list_response for the five-message conversation the fixture " +
  "home seeds. Re-derive or check it with node scripts/engine/message-list-fixture.mjs " +
  "[--check]. Ids, dates and bodies come from the fixed home generator, not from a clock.";

const out = (text) => process.stdout.write(text);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Expected refusals: bad usage, a missing artifact, or a payload that is not synthetic. */
export class FixtureRefusal extends Error {}

/** JSON a reader sees: two-space indent and a trailing newline, like the other fixtures. */
export function serializeFixture(fixture) {
  return `${JSON.stringify(fixture, null, 2)}\n`;
}

/**
 * Replace every occurrence of a value in every string of a JSON-like tree.
 *
 * Case-insensitive because Windows paths and host names are, and the engine may
 * echo either casing. `null` replacements keep the tree shape.
 */
function substitute(value, pairs, counts) {
  if (typeof value === "string") {
    let text = value;
    for (const [needle, replacement, rule] of pairs) {
      if (needle === "") continue;
      const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
      const found = text.match(pattern);
      if (found !== null) {
        counts[rule] = (counts[rule] ?? 0) + found.length;
        text = text.replace(pattern, replacement);
      }
    }
    return text;
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, pairs, counts));
  if (value !== null && typeof value === "object") {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = substitute(item, pairs, counts);
    }
    return result;
  }
  return value;
}

/** True when `candidate` is one of the synthetic roots or sits below it. */
function isSyntheticPath(candidate) {
  const normalized = candidate.replace(/\\/g, "/").toLowerCase();
  return SYNTHETIC_PATH_ROOTS.some(
    (root) => normalized === root || normalized.startsWith(`${root}/`),
  );
}

/**
 * Is there an absolute path in `text` that is not a synthetic-root path?
 *
 * Boundaries are judged by hand rather than with a lookbehind: a POSIX-looking
 * run inside a closing tag (`</task-notification>`) is a tag, not a path, and a
 * lookbehind that excludes every word character would flag it. A run right after
 * a colon is skipped too, because that is the tail of a Windows drive path
 * (`C:/work/...`) or of a URL scheme (`https://...`), not a path of its own.
 */
function hasForeignAbsolutePath(text) {
  for (const match of text.matchAll(WINDOWS_ABSOLUTE_PATH)) {
    if (!isSyntheticPath(match[0])) return true;
  }
  for (const match of text.matchAll(POSIX_PATH_CANDIDATE)) {
    const before = match.index === 0 ? "" : text[match.index - 1];
    const after = text[match.index + match[0].length] ?? "";
    if (after === ">") continue;
    if (before !== "" && !/[\s"'`=(\[{,]/.test(before)) continue;
    if (!isSyntheticPath(match[0])) return true;
  }
  return false;
}

/** Walk every string once, collecting rule names instead of the offending values. */
function collectProblems(value, homeNeedle, problems) {
  if (typeof value === "string") {
    if (homeNeedle !== "" && value.replace(/\\/g, "/").toLowerCase().includes(homeNeedle)) {
      problems.add("machine-path");
    }
    if (hasForeignAbsolutePath(value)) problems.add("machine-path");
    if (EMAIL_ADDRESS.test(value)) problems.add("email");
    if (BEARER_TOKEN.test(value) || HEX_TOKEN.test(value) || PROVIDER_KEY.test(value)) {
      problems.add("credential");
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectProblems(item, homeNeedle, problems);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectProblems(item, homeNeedle, problems);
  }
}

/**
 * Scrub the payload and refuse it when a machine-specific value survives.
 *
 * @returns {{ value: unknown, counts: Record<string, number> }}
 * @throws {FixtureRefusal} when a value the scrubber cannot attribute remains
 */
export function scrubPayload(payload, { homeDir, userNames, hostNames }) {
  const homeNeedle = homeDir === null ? "" : homeDir.replace(/\\/g, "/").toLowerCase();
  const pairs = [];
  if (homeDir !== null) {
    pairs.push([homeDir, HOME_PLACEHOLDER, "home"]);
    pairs.push([homeDir.replace(/\\/g, "/"), HOME_PLACEHOLDER, "home"]);
  }
  for (const name of userNames) {
    if (name !== "" && name.toLowerCase() !== USER_PLACEHOLDER) {
      pairs.push([name, USER_PLACEHOLDER, "user"]);
    }
  }
  for (const name of hostNames) {
    if (name !== "") pairs.push([name, HOST_PLACEHOLDER, "host"]);
  }
  const counts = {};
  const value = substitute(payload, pairs, counts);
  const problems = new Set();
  collectProblems(value, homeNeedle, problems);
  if (problems.size > 0) {
    throw new FixtureRefusal(
      `recorded payload still identifies a machine (${[...problems].sort().join(", ")}); ` +
        "the recorder will not commit an unattributed value",
    );
  }
  return { value, counts };
}

/** The machine values the scrubber knows: this run's home and the caller's identity. */
function machineIdentity(homeDir) {
  const userNames = [currentUserName(), process.env["USERNAME"] ?? "", process.env["USER"] ?? ""];
  return {
    homeDir,
    userNames: [...new Set(userNames.filter((name) => typeof name === "string"))],
    hostNames: [os.hostname()],
  };
}

/** `os.userInfo()` throws in containers whose uid has no name; that is not fatal here. */
function currentUserName() {
  try {
    return os.userInfo().username;
  } catch {
    return "";
  }
}

/** Read the recording and return the one request and the one response it holds. */
export function readRecording(text) {
  const lines = text.split(/\r?\n/).filter((line) => line !== "");
  if (lines.length === 0) throw new FixtureRefusal("the recording is empty");
  let header;
  try {
    header = JSON.parse(lines[0]);
  } catch {
    throw new FixtureRefusal("the recording header is not JSON");
  }
  if (header === null || typeof header !== "object" || header.kind !== "wire") {
    throw new FixtureRefusal("the recording has no wire header");
  }
  const requests = [];
  const responses = [];
  for (const line of lines.slice(1)) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      throw new FixtureRefusal("a recording line is not JSON");
    }
    if (row === null || typeof row !== "object") {
      throw new FixtureRefusal("a recording line is not an object");
    }
    if (
      row.dir === "c2s" &&
      typeof row.msg === "object" &&
      row.msg !== null &&
      row.msg.type === "conversation_messages_list"
    ) {
      requests.push(row.msg);
    }
    if (
      row.dir === "s2c" &&
      typeof row.msg === "object" &&
      row.msg !== null &&
      row.msg.type === "conversation_messages_list_response"
    ) {
      responses.push(row.msg);
    }
  }
  if (requests.length !== 1 || responses.length !== 1) {
    throw new FixtureRefusal(
      `expected one request and one response, found ${requests.length} and ${responses.length}`,
    );
  }
  const request = requests[0];
  const response = responses[0];
  if (request.request_id !== response.request_id) {
    throw new FixtureRefusal("the response does not answer the request");
  }
  if (response.success !== true) {
    throw new FixtureRefusal(
      `the engine refused the request: success is ${String(response.success)}`,
    );
  }
  return { engine: header.engine ?? null, request, response };
}

/** The committed fixture, in the order a reader wants it: why, origin, both frames. */
export function buildFixture({ engine, request, response }) {
  return {
    note: NOTE,
    origin: {
      engine,
      recipe:
        "scripts/engine/fixtures-home.mjs --out <home>, then " +
        "scripts/engine/record.mjs --scenario message-list --home <home>",
    },
    request,
    response,
  };
}

/** Run the recorder for the scenario against `home` and return the parsed frames. */
async function deriveRecording(home, runRoot) {
  const sendPath = path.join(runRoot, SEND_FILE_NAME);
  const rawPath = path.join(runRoot, RAW_FILE_NAME);
  writeFileSync(sendPath, `${JSON.stringify(messageList.commands, null, 2)}\n`, "utf8");
  try {
    await promisify(execFile)(
      process.execPath,
      [
        RECORD_SCRIPT,
        "--scenario",
        messageList.name,
        "--send",
        sendPath,
        "--home",
        home,
        "--out",
        rawPath,
      ],
      { cwd: REPO_ROOT, timeout: RECORD_TIMEOUT_MS, windowsHide: true },
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const stderr = error !== null && typeof error === "object" ? String(error.stderr ?? "") : "";
    throw new FixtureRefusal(
      `the recorder failed: ${detail}${stderr === "" ? "" : `\n${stderr.trim()}`}`,
    );
  }
  return readRecording(readFileSync(rawPath, "utf8"));
}

/**
 * One tree removal with single-path operations only: unlink every file, rmdir
 * bottom-up. The root is a temp directory this script alone created.
 */
function removeTreePointwise(rootDir) {
  const failures = [];
  const attempt = (target, action) => {
    try {
      action();
      return true;
    } catch (error) {
      if (!error || error.code !== "ENOENT") failures.push((error && error.code) || "ERROR");
      return false;
    }
  };
  const walk = (dir) => {
    let entries = [];
    attempt(dir, () => {
      entries = readdirSync(dir, { withFileTypes: true });
    });
    for (const entry of entries) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(target);
      else attempt(target, () => unlinkSync(target));
    }
    attempt(dir, () => rmdirSync(dir));
  };
  walk(path.resolve(rootDir));
  return failures;
}

/** Remove the temp tree, retrying briefly for handles Windows has not dropped. */
async function cleanupTemp(rootDir, attempts = 4) {
  let failures = [];
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    failures = removeTreePointwise(rootDir);
    if (failures.length === 0) break;
    await sleep(150);
  }
  return failures;
}

const USAGE = `message-list fixture recorder

Usage:
  node scripts/engine/message-list-fixture.mjs [--out <file>]
  node scripts/engine/message-list-fixture.mjs --check [--out <file>]

Modes:
  (default)  Record the message-list scenario against a freshly generated home and
             write the scrubbed JSON fixture to --out.
  --check    Do the same recording in a temp tree and compare it with --out;
             exit 1 when the committed fixture no longer matches.
  --help     Print this text and exit 0.

Default --out: ${DEFAULT_OUT}
Exit codes: 0 recorded or matching, 1 drift, 2 refusal, missing engine or bad usage.
`;

/** Parse the CLI; anything unrecognised is a refusal. */
function parseArgs(argv) {
  const options = { out: DEFAULT_OUT, check: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") options.check = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--out") {
      const value = argv[(index += 1)];
      if (value === undefined || value.startsWith("--")) {
        throw new FixtureRefusal("--out requires a value");
      }
      options.out = path.resolve(process.cwd(), value);
    } else {
      throw new FixtureRefusal(`unknown argument: ${arg}`);
    }
  }
  return options;
}

/** Derive the fixture once and return its bytes and the scrub report. */
async function deriveFixture() {
  const runRoot = mkdtempSync(path.join(os.tmpdir(), "haruyuki-message-list-fixture-"));
  try {
    const home = path.join(runRoot, HOME_DIR_NAME);
    writeHome({ out: home });
    const recorded = await deriveRecording(home, runRoot);
    const { value, counts } = scrubPayload(recorded.response, machineIdentity(home));
    const fixture = buildFixture({
      engine: recorded.engine,
      request: recorded.request,
      response: value,
    });
    return { text: serializeFixture(fixture), counts };
  } finally {
    const failures = await cleanupTemp(runRoot);
    if (failures.length > 0) {
      process.stderr.write(
        `warning: ${failures.length} temp entries could not be removed below ${runRoot}\n`,
      );
    }
  }
}

/** Format the scrub report; zero substitutions is the normal case. */
function scrubReport(counts) {
  const parts = ["home", "user", "host"].map((rule) => `${rule} ${counts[rule] ?? 0}`);
  return `scrub: ${parts.join(", ")}`;
}

/** Entry point; returns the process exit code. */
async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    out(USAGE);
    return 0;
  }
  if (!existsSync(BUNDLE_PATH)) {
    throw new FixtureRefusal(`engine bundle not found: ${BUNDLE_PATH}\nrun: ${FETCH_HINT}`);
  }
  const { text, counts } = await deriveFixture();
  if (options.check) {
    let actual;
    try {
      actual = readFileSync(options.out, "utf8");
    } catch {
      process.stderr.write(`missing: ${options.out}\n`);
      return 1;
    }
    if (actual !== text) {
      process.stderr.write(`changed: ${options.out}\n`);
      process.stderr.write(`drift: ${options.out} does not match a fresh recording\n`);
      return 1;
    }
    out(`ok: ${options.out} matches a fresh recording (${scrubReport(counts)})\n`);
    return 0;
  }
  mkdirSync(path.dirname(options.out), { recursive: true });
  writeFileSync(options.out, text, "utf8");
  out(`wrote ${options.out} (${Buffer.byteLength(text, "utf8")} bytes, ${scrubReport(counts)})\n`);
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SELF_PATH) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(
        `[message-list-fixture] ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = error instanceof FixtureRefusal ? 2 : 1;
    });
}
