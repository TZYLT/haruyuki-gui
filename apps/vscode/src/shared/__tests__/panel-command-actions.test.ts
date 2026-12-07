/**
 * The channel's action table: the whitelist, the owner lookup and the typed kind
 * all come from one declaration.
 *
 * The cases pin two things. First, the table carries exactly the paths this
 * transport carried before it was a table, so making it generated changed no
 * behaviour. Second, each row's path is the one the owner that answers it
 * declares for itself: the table and the dispatchers cannot drift apart without
 * this file failing.
 */

import { describe, expect, it } from "vitest";

import { AGENT_COMMAND_PATHS } from "../../host/agent-command-dispatch.js";
import { FEEDBACK_COMMAND_ACTION_PATHS } from "../../host/feedback-command-dispatch.js";
import { MAINTENANCE_COMMAND_ACTION_PATHS } from "../../host/maintenance-command-dispatch.js";
import { MEMORY_COMMAND_ACTION_PATHS } from "../../host/memory-command-store.js";
import { RECALL_COMMAND_ACTION_PATHS } from "../../host/recall-command-dispatch.js";
import { SEARCH_COMMAND_ACTION_PATHS } from "../../host/search-command-dispatch.js";
import { MEMORY_CONFIG_PATH } from "../../host/memory-config-command.js";
import { RENDER_MATH_COMMAND_ACTION_PATHS } from "../../host/render-math-command.js";
import { SETTINGS_MCP_HOOKS_COMMAND_ACTION_PATHS } from "../../host/settings-mcp-hooks-command.js";
import { SYSTEM_REMINDER_COMMAND_ACTION_PATHS } from "../../host/system-reminder-command.js";
import { TOPIC_COMMAND_ACTION_PATHS } from "../../host/topic-command-dispatch.js";
import {
  PANEL_COMMAND_ACTIONS,
  PANEL_COMMAND_ACTION_DECLARATIONS,
  PANEL_COMMAND_CATALOG,
  panelCommandKindOf,
  panelCommandOwnerOf,
  type PanelCommandAction,
} from "../panel-command-actions.js";
import { isPanelCommandPath } from "../panel-command-messages.js";

/**
 * The paths the hand-written list carried before it became a table.
 *
 * Kept here as the behavioural record, not as a second source: the assertions
 * below compare the table against it once, and a row added later belongs in the
 * table only.
 */
const PREVIOUS_WHITELIST = [
  "new",
  "resume",
  "fork",
  "btw",
  "session rename",
  "agent rename",
  "agent list",
  "agent pinned",
  "agent describe",
  "agent pin",
  "agent unpin",
  "agent profile",
  "agent personality",
  "agent system",
  "agent toolset",
  "agent subagents",
  "compact.select-topic",
  "doctor",
  "reflect",
  "recompile",
  "maintenance bg",
  "maintenance sessions",
  "maintenance workflows",
  "maintenance feedback",
  "session id",
  "messages history",
  "clear",
  "recall status",
  "recall on",
  "recall off",
  "recall build",
  "recall config",
  "recall now",
  "memory recall status",
  "memory recall on",
  "memory recall off",
  "memory recall build",
  "memory recall config",
  "memory recall now",
  "dream status",
  "dream run",
  "dream on",
  "dream off",
  "dream note",
  "dream note remove",
  "dream notes",
  "schedule",
  "schedule list",
  "schedule show",
  "schedule add",
  "schedule run",
  "schedule pause",
  "schedule resume",
  "schedule delete",
  "schedule logs",
  "topic show",
  "topic",
  "config system-reminders",
] as const;

/**
 * The paths added after the table replaced the hand-written list.
 *
 * The record above stays the historical list; a later row belongs here, so the
 * exact-set assertion below can still prove the table carries nothing else.
 */
const ADDED_WHITELIST = [
  "config mcp",
  "config hooks",
  "config render-math",
  "topic list",
  "topic search",
  "topic mark",
  "schedule autostart",
  "search",
  "memory init",
  "memory memfs",
  "memory remote",
  "memory config",
  "dream config",
] as const;

/**
 * The vector-index words the panel's recall owner carries.
 *
 * Both spellings, because the tree mirrors the recall family under the memory
 * hub; the owner delegates each of them to the vector-index dispatcher.
 */
const EMBEDDING_WHITELIST = [
  "recall embedding status",
  "recall embedding on",
  "recall embedding off",
  "recall embedding build",
  "recall embedding connect",
  "recall embedding model",
  "recall embedding reset",
  "recall embedding config",
  "recall embedding device",
  "memory recall embedding status",
  "memory recall embedding on",
  "memory recall embedding off",
  "memory recall embedding build",
  "memory recall embedding connect",
  "memory recall embedding model",
  "memory recall embedding reset",
  "memory recall embedding config",
  "memory recall embedding device",
] as const;

/** Every declared row, flattened. */
const ROWS: readonly PanelCommandAction[] = PANEL_COMMAND_ACTION_DECLARATIONS.flatMap(
  (domain) => domain.actions,
);

/** @param owner the owner whose paths are wanted @returns the paths it answers */
function pathsOf(owner: PanelCommandAction["owner"]): string[] {
  return ROWS.filter((row) => row.owner === owner)
    .map((row) => row.path)
    .sort();
}

/** @param values the paths to sort @returns the same paths, sorted */
function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

describe("the panel command action table", () => {
  it("carries exactly the paths the transport carried before, plus the added rows", () => {
    const expected = [...PREVIOUS_WHITELIST, ...ADDED_WHITELIST, ...EMBEDDING_WHITELIST];

    expect(sorted(PANEL_COMMAND_ACTIONS)).toEqual(sorted(expected));
    expect(PANEL_COMMAND_ACTIONS).toHaveLength(expected.length);
  });

  it("answers the whitelist question from the same rows", () => {
    for (const path of PANEL_COMMAND_ACTIONS) {
      expect(isPanelCommandPath(path)).toBe(true);
    }

    expect(isPanelCommandPath("reload")).toBe(false);
    expect(isPanelCommandPath("mod.my-command")).toBe(true);
    expect(isPanelCommandPath("not a command")).toBe(false);
  });

  it("declares a typed kind for every row, and one owner", () => {
    for (const group of PANEL_COMMAND_ACTION_DECLARATIONS) {
      for (const row of group.actions) {
        expect(["read", "write", "open-page"]).toContain(row.kind);
        expect(PANEL_COMMAND_CATALOG.get(row.path)?.kind).toBe(row.kind);
        expect(panelCommandKindOf(row.path)).toBe(row.kind);
        expect(panelCommandOwnerOf(row.path)).toBe(row.owner);
        expect(PANEL_COMMAND_CATALOG.pathOf(group.domain, row.action)).toBe(row.path);
      }
    }
  });

  it("keeps every agent row on the agent dispatcher's own path table", () => {
    expect(pathsOf("agent")).toEqual(sorted(Object.values(AGENT_COMMAND_PATHS)));
  });

  it("keeps every maintenance row on the maintenance dispatcher's own path table", () => {
    expect(pathsOf("maintenance")).toEqual(sorted(MAINTENANCE_COMMAND_ACTION_PATHS));
  });

  it("keeps every feedback row on the feedback dispatcher's own path table", () => {
    expect(pathsOf("feedback")).toEqual(sorted(FEEDBACK_COMMAND_ACTION_PATHS));
  });

  it("keeps every recall row on the recall dispatcher's own path table", () => {
    expect(pathsOf("recall")).toEqual(sorted(RECALL_COMMAND_ACTION_PATHS));
  });

  it("keeps every topic row on the topic dispatcher's own path table", () => {
    expect(pathsOf("topic")).toEqual(sorted(TOPIC_COMMAND_ACTION_PATHS));
  });

  it("keeps the search row on the search dispatcher's own path table", () => {
    expect(pathsOf("search")).toEqual(sorted(SEARCH_COMMAND_ACTION_PATHS));
  });

  it("keeps every memory store row on the memory dispatcher's own path table", () => {
    expect(pathsOf("memory")).toEqual(sorted(MEMORY_COMMAND_ACTION_PATHS));
  });

  it("keeps the reflection row on the memory-config dispatcher's own path", () => {
    expect(pathsOf("memory-config")).toEqual([MEMORY_CONFIG_PATH]);
  });

  it("keeps every config row on a display-switch command's own path table", () => {
    expect(pathsOf("config")).toEqual(
      sorted([...SYSTEM_REMINDER_COMMAND_ACTION_PATHS, ...RENDER_MATH_COMMAND_ACTION_PATHS]),
    );
  });

  it("keeps every settings row on the settings dispatcher's own path table", () => {
    expect(pathsOf("settings")).toEqual(sorted(SETTINGS_MCP_HOOKS_COMMAND_ACTION_PATHS));
  });

  it("keeps every session row on the session verbs' path table", () => {
    // The session module owns the `vscode` host API, so its table cannot be
    // imported here. The five canonical paths are the shared tree's own words;
    // a change to either side that forgot the other would still disagree with
    // `PANEL_COMMAND_ACTIONS` above.
    expect(pathsOf("session")).toEqual(sorted(["new", "resume", "session rename", "fork", "btw"]));
  });

  it("keeps every controller row on a path the controller answers itself", () => {
    // The controller's paths are branches inside one `run`, not a table. These
    // four are the ones it answers before it reaches the chain.
    expect(pathsOf("controller")).toEqual(
      sorted(["compact.select-topic", "session id", "messages history", "clear"]),
    );
  });

  it("names no action path outside the declared kind vocabulary", () => {
    expect(PANEL_COMMAND_CATALOG.byKind("read").length).toBeGreaterThan(0);
    expect(PANEL_COMMAND_CATALOG.byKind("write").length).toBeGreaterThan(0);
    expect(PANEL_COMMAND_CATALOG.byKind("open-page").map((action) => action.path)).toEqual([
      "resume",
      "maintenance sessions",
    ]);
  });
});
