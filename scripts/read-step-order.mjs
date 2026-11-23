#!/usr/bin/env node
/**
 * Read the shell log of one run and report whether each step's text arrived at
 * that step or waited for the turn to end.
 *
 * The engine now sends content the provider only reported in its final message,
 * so the question is not "how many delta frames" — a provider that does not
 * shard cannot produce more — but whether a step's text reached the page before
 * the next message started.
 *
 * Usage: node scripts/read-step-order.mjs [--log <path>] [--since <HH:MM:SS>]
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_LOG_DIR = join(process.env["APPDATA"] ?? "", "Haruyuki", "logs");

function parseArgs(argv) {
  const out = { log: null, since: null, until: null };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];

    if (flag === "--log" && next !== undefined) {
      out.log = next;
      i += 1;
    } else if (flag === "--since" && next !== undefined) {
      out.since = next;
      i += 1;
    } else if (flag === "--until" && next !== undefined) {
      out.until = next;
      i += 1;
    }
  }

  return out;
}

/** The newest `shell-*.jsonl`, or the one named on the command line. */
function pickLog(named) {
  if (named !== null) return named;

  const files = readdirSync(DEFAULT_LOG_DIR)
    .filter((name) => name.startsWith("shell-") && name.endsWith(".jsonl"))
    .sort();

  const last = files.at(-1);

  if (last === undefined) {
    throw new Error(`no shell log in ${DEFAULT_LOG_DIR}`);
  }

  return join(DEFAULT_LOG_DIR, last);
}

/**
 * Replay the log into one row per message: when its first block arrived, when
 * its last did, and whether it ever streamed.
 */
function collect(path, since, until) {
  const rows = new Map();
  const order = [];

  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;

    let entry;

    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (entry.event !== "CONTENT_UPSERTS") continue;

    const at = String(entry.time ?? "").slice(11, 23);

    if (since !== null && at < since) continue;
    if (until !== null && at > until) continue;

    const detail = entry.detail ?? {};
    const id = String(detail.messageId ?? "");
    const kind = String(detail.kind ?? "");

    if (id === "") continue;

    let row = rows.get(id);

    if (row === undefined) {
      row = { id, kind, first: at, last: at, deltas: 0, completes: 0, finals: 0 };
      rows.set(id, row);
      order.push(id);
    }

    row.last = at;

    if (kind === "message.delta") {
      row.deltas += 1;
      row.kind = "delta";
    } else if (kind === "message.complete") {
      row.completes += 1;
    } else if (kind === "message.final") {
      row.finals += 1;
    }
  }

  return { rows, order };
}

/**
 * Report the reading order the page was given, and call out any message whose
 * text only showed up at the end.
 *
 * @param rows one row per message id
 * @param order the ids in first-arrival order
 */
function report(rows, order) {
  const lines = [];

  lines.push("first-to-last arrival, in the order the page received them:");

  for (const id of order) {
    const row = rows.get(id);

    if (row === undefined) continue;

    const shape =
      row.deltas > 0
        ? `${row.deltas} delta, streamed`
        : row.finals > 0
          ? "whole message, never streamed"
          : `closed without content`;

    lines.push(`  ${row.first} → ${row.last}  ${id.padEnd(22)} ${shape}`);
  }

  // A step that never streamed is the defect this run is looking for, but only
  // when it is not the last thing in the turn: the final step has nothing after
  // it, so arriving at its own close is correct.
  const silent = order.filter((id) => {
    const row = rows.get(id);

    return row !== undefined && row.deltas === 0 && row.finals === 0;
  });

  lines.push("");

  if (silent.length === 0) {
    lines.push("every message streamed or arrived as its own closing update");
  } else {
    lines.push(`never streamed: ${silent.join(", ")}`);

    const last = order.at(-1);

    if (silent.length === 1 && silent[0] === last) {
      lines.push("(only the final message, which has nothing after it)");
    }
  }

  return lines.join("\n");
}

const args = parseArgs(process.argv.slice(2));
const path = pickLog(args.log);
const collected = collect(path, args.since, args.until);

process.stdout.write(`${path}\n\n`);
process.stdout.write(`${report(collected.rows, collected.order)}\n`);
