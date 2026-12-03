#!/usr/bin/env node
/**
 * Capability names must not be copied into the desktop shell.
 *
 * The shell reaches capabilities through the command envelope, never by naming
 * one: adding a capability must not require a shell change. A string literal in
 * `apps/desktop/src` that equals a real capability name is therefore a shell
 * wiring smell.
 *
 * There is one deliberate exception: the command sample page. It has to name a
 * request/response command and an untracked command to demonstrate the two
 * completion shapes. The exception is per FILE, and every capability-shaped
 * literal in an excepted file is still checked against `capabilities.json`, so
 * the exception cannot hide a misspelling.
 *
 * Exit 0 clean, 1 violations, 2 the gate itself could not run.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP = path.join(ROOT, "apps", "desktop", "src");
const PANEL = path.join(ROOT, "apps", "vscode", "src");
const CAPABILITIES = path.join(
  ROOT,
  "packages",
  "protocol",
  "src",
  "contract",
  "capabilities.json",
);
const ALLOWLIST = new Map([
  ["apps/desktop/src/renderer/CommandSample.tsx", ["device.info", "terminal.kill"]],
  // The conversation view reads two listings and one message page by name: which
  // conversation to show is a product decision, not a generic dispatch, so the
  // shell has to say what it asks for. The exception is per file, and the names
  // are still checked against `capabilities.json`, so a misspelling stays red.
  // The message read checks whether the selected agent has legacy history that
  // its conversation list omits.
  [
    "apps/desktop/src/main/runtime/conversation.ts",
    ["agent.list", "conversation.list", "message.list"],
  ],
  // Reading one conversation's message page is a product read path: the page the
  // renderer draws is the engine's page for that conversation, not a generic
  // dispatch target, so the module that issues the call is the one place the
  // name belongs. The name is still checked against the table like every other.
  ["apps/desktop/src/main/runtime/conversation-history.ts", ["message.list"]],
  // Creating a conversation and recognising the empty one an agent already has
  // is one product write path -- a create followed by the listing and message
  // reads that decide whether it left a duplicate -- so the sequence lives in
  // one module and names its three calls there. The names are checked against
  // the table like every other entry.
  [
    "apps/desktop/src/main/runtime/workspace-conversation-create.ts",
    ["conversation.create", "conversation.list", "message.list"],
  ],
  // Stopping a turn is a click handler's job, and its reply is one sentence to
  // show: a generic dispatch here would mean every shell writing its own
  // reading of the reply. The name is checked against the table like the rest.
  ["apps/desktop/src/renderer/turn-abort.ts", ["message.abort"]],
  // Compacting a conversation is three commands with a preview handle between
  // them, and the handle is the reason they cannot ride the generic dispatch:
  // `prepare` mints an id that `commit` and `cancel` must spend, so the module
  // that sends them is the one place that knows the sequence. The names are
  // checked against the table like every other entry here.
  [
    "apps/vscode/src/host/compaction-commands.ts",
    ["compaction.prepare", "compaction.commit", "compaction.cancel"],
  ],
  // The desktop shell's own copy of the same three steps. Both shells issue these
  // rather than one calling the other: the panel host and the desktop main process
  // cannot reach each other's command client, so the sequence is written twice and
  // the wire body is the contract between them.
  [
    "apps/desktop/src/main/runtime/compaction.ts",
    ["compaction.prepare", "compaction.commit", "compaction.cancel"],
  ],
  // Sending is the one call a page makes on its own behalf, and both shells make
  // it from one module each so the wire body is written once per shell. Binding a
  // runtime is a separate module because it happens once per conversation while
  // sending happens once per message.
  ["apps/desktop/src/main/runtime/conversation-start.ts", ["conversation.switch"]],
  ["apps/desktop/src/main/runtime/conversation-send.ts", ["message.send"]],
  // The settings create path's one compensation: an agent created at the engine
  // whose durable marker could not be written is deleted before its id is
  // exposed, so a local failure does not leave an agent no route can initialize.
  ["apps/desktop/src/main/command/settings-cleanup.ts", ["agent.delete"]],
  ["apps/vscode/src/host/conversation-send.ts", ["conversation.switch", "message.send"]],
  ["apps/vscode/src/host/panel-abort.ts", ["message.abort"]],
  // The panel reaches the same three calls through one module, so the names stay
  // in one place there too.
  [
    "apps/vscode/src/host/conversation-commands.ts",
    ["agent.list", "conversation.list", "message.list"],
  ],
  // Reading a conversation's topic index is one call per shell, and its answer is
  // parsed in the core package, so the name lives in the module that builds the
  // request rather than in the renderer that asks for it. The panel cannot name it
  // from the webview: the command layer is the only place a wire name belongs, and
  // the panel's page asks by message kind instead.
  ["apps/vscode/src/host/topic-commands.ts", ["topic.list"]],
  // The desktop reaches the engine from its main process, so the same read lives
  // there. Both shells ask for the same wire name from one module each, and the
  // answer is parsed once in the core package.
  ["apps/desktop/src/main/runtime/topics.ts", ["topic.list"]],
  // Writing a conversation's context window. The engine keeps the window on two
  // entities, and which one applies decides both the capability and the body, so
  // the module that makes the decision is the one place that names them. The
  // agent one is settings-only on the renderer's channel, which is exactly why
  // the write cannot ride the generic dispatch and needs a route of its own.
  [
    "apps/desktop/src/main/runtime/context-limit-action.ts",
    ["agent.update", "conversation.update"],
  ],
  // One conversation's pending-prefix report. A read with no caller-supplied
  // body: the pair comes from the pane's binding, which is where "which
  // conversation is this page showing" is decided. The name lives in the module
  // that issues the call, and the reply's shape (refused, no answer, or a report)
  // is what keeps an empty list from being read as a clean prefix.
  ["apps/desktop/src/main/runtime/context-pending.ts", ["context.pending"]],
]);
const SOURCE = /\.(ts|tsx)$/;

/** @param dir directory @returns files below it, recursively */
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : walk(full);

    return SOURCE.test(entry.name) ? [full] : [];
  });
}

/** @param text source @returns {literal, line} for every quoted literal */
function literals(text) {
  const found = [];
  const pattern = /(["'`])((?:\\.|(?!\1).)*)\1/g;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    const line = text.slice(0, match.index).split(/\r?\n/).length;

    found.push({ literal: match[2], line });
  }

  return found;
}

const table = JSON.parse(readFileSync(CAPABILITIES, "utf8"));
const known = new Set(table.capabilities.map((item) => item.name));
const violations = [];
let allowed = 0;

for (const file of [...walk(DESKTOP), ...walk(PANEL)]) {
  const relative = path.relative(ROOT, file).split(path.sep).join("/");
  const text = readFileSync(file, "utf8");
  const expected = ALLOWLIST.get(relative);
  const seen = new Set();

  for (const item of literals(text)) {
    if (expected !== undefined) {
      if (!expected.includes(item.literal)) continue;

      seen.add(item.literal);

      if (!known.has(item.literal)) {
        violations.push(
          `${relative}:${String(item.line)} allowlisted capability "${item.literal}" is not in capabilities.json`,
        );
      } else {
        allowed += 1;
      }

      continue;
    }

    if (!known.has(item.literal)) continue;

    violations.push(
      `${relative}:${String(item.line)} capability name "${item.literal}" belongs in the command layer`,
    );
  }

  if (expected !== undefined) {
    for (const name of expected) {
      if (!seen.has(name)) {
        violations.push(`${relative} allowlists "${name}" but the file no longer names it`);
      }
    }
  }
}

if (allowed === 0) {
  violations.push("the allowlist matched no capability literals; remove a stale exception");
}

if (violations.length > 0) {
  for (const violation of violations) console.error(`FAIL ${violation}`);
  console.error(`FAIL: ${String(violations.length)} violation(s)`);
  process.exitCode = 1;
} else {
  console.log(
    `PASS: ${String(allowed)} capability literals, all in capabilities.json, all in an allowed file`,
  );
}
