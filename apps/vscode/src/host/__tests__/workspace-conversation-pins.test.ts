/**
 * Pinned workspace conversations: the domain they belong to, the row a pin is
 * resolved to, and the order the visible list takes.
 *
 * The engine is the shared workspace fixture and the first page in the
 * re-entry cases is read through the real `listConversationPage`, so a pin that
 * is not on that page is fetched through the same retrieve shape production
 * uses rather than through a hand-made row.
 *
 * The claims:
 *
 * - a pin belongs to one home and one agent, survives a reload of the storage,
 *   and a damaged document is an empty list instead of a refused start;
 * - an explicit pin or unpin command reports the state read back, and a write
 *   that could not land says so without losing the in-memory decision;
 * - a pinned row is lifted only within its own domain, ordered by the engine's
 *   activity rule with an unknown time left empty and pin order breaking ties;
 * - a pin older than the first page is fetched on re-entry, a target the engine
 *   no longer returns is dropped, and a transient failure keeps the pin;
 * - the direct `default` conversation never goes through the unscoped retrieve,
 *   and a named record is checked for its id, its agent and its hidden flag.
 */

import { describe, expect, it } from "vitest";

import { listConversationPage, type CommandCall, type CommandReply } from "@haruyuki/core";
import type { ConversationListRow, ConversationTarget } from "@haruyuki/core";

import {
  AGENT_A_ID,
  AGENT_B_ID,
  AGENT_B_CONVERSATION_ID,
  DEFAULT_CONVERSATION_ID,
  DELETED_CONVERSATION_ID,
  HIDDEN_CONVERSATION_ID,
  answered,
  conversationGetReply,
  createEngine,
  disconnectedReply,
  engineInstant,
  generatedConversationId,
  refused,
  smallWorld,
  type FixtureConversationRow,
  type FixtureEngine,
} from "./support/workspace-fixtures.js";

import type { WorkspaceConversationScope } from "../workspace-conversation-navigation.js";
import {
  WORKSPACE_PIN_PREFS_KEY,
  WORKSPACE_PIN_STATE_VERSION,
  createConversationRowReader,
  createPrefsWorkspacePinStorage,
  createWorkspaceConversationPins,
  orderConversationRows,
  resolvePinnedConversationRows,
  type PinPrefsPort,
  type WorkspacePinChange,
  type WorkspacePinRead,
  type WorkspacePinReaderRuntime,
  type WorkspacePinStorage,
  type WorkspacePinsState,
} from "../workspace-conversation-pins.js";

const HOME = "/tmp/engine-home";
const SCOPE: WorkspaceConversationScope = { home: HOME, agentId: AGENT_A_ID };
const SAME_HOME_OTHER_AGENT: WorkspaceConversationScope = { home: HOME, agentId: AGENT_B_ID };
const OTHER_HOME: WorkspaceConversationScope = { home: "/tmp/other-home", agentId: AGENT_A_ID };

/** A storage double that keeps a JSON copy, the way a file would. */
interface StorageRig {
  readonly storage: WorkspacePinStorage;
  readonly saved: WorkspacePinsState[];
  current(): unknown;
}

/**
 * @param initial the value the first load answers
 * @returns the storage, the saves it saw and the value now persisted
 */
function memoryStorage(initial?: unknown): StorageRig {
  let value = initial;
  const saved: WorkspacePinsState[] = [];

  return {
    storage: {
      load: () => value,
      save: (state) => {
        value = JSON.parse(JSON.stringify(state)) as unknown;
        saved.push(state);
      },
    },
    saved,
    current: () => value,
  };
}

/** A storage whose first read is delayed, the way the preference file's is. */
interface GatedStorageRig {
  readonly storage: WorkspacePinStorage;
  readonly saved: WorkspacePinsState[];
  /** Make the stored value readable and settle the ready promise. */
  resolve(): void;
  /** The value the file holds now. */
  stored(): unknown;
}

/**
 * @param initial the value the file holds while the read is still pending
 * @returns the storage and the gate its test opens
 */
function gatedStorage(initial?: unknown): GatedStorageRig {
  let stored = initial;
  let readable = false;
  let settle!: () => void;
  const ready = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const saved: WorkspacePinsState[] = [];

  return {
    storage: {
      ready,
      load: () => (readable ? stored : undefined),
      save: (state) => {
        stored = JSON.parse(JSON.stringify(state)) as unknown;
        saved.push(state);
      },
    },
    saved,
    resolve(): void {
      readable = true;
      settle();
    },
    stored: () => stored,
  };
}

/**
 * One listed row for the order and known-page cases.
 *
 * @param conversationId the id
 * @param activityAt the activity instant, or omitted for an unknown time
 * @param agentId the owner
 * @returns the row
 */
function row(
  conversationId: string,
  activityAt?: string,
  agentId: string = AGENT_A_ID,
): ConversationListRow {
  return {
    agentId,
    conversationId,
    title: conversationId,
    ...(activityAt === undefined ? {} : { activityAt }),
  };
}

/** @param row a fixture row @returns the listed shape the reader should produce */
function listed(row: FixtureConversationRow): ConversationListRow {
  const stated = row.last_message_at ?? row.updated_at ?? row.created_at;

  return {
    agentId: row.agent_id,
    conversationId: row.id,
    title: row.title ?? row.summary ?? null,
    ...(typeof stated === "string" && Number.isFinite(Date.parse(stated))
      ? { activityAt: stated }
      : {}),
  };
}

/** The runtime slice the pin reader takes, over a fixture engine. */
function engineRuntime(engine: FixtureEngine): WorkspacePinReaderRuntime {
  return {
    invoke: (_home: string, call: CommandCall): Promise<CommandReply> => engine.invoke(call),
  };
}

/** One promise a case resolves when it chooses. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

/** @returns a promise plus its resolver */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

describe("the pin document", () => {
  it("keeps one list per home and agent", () => {
    const pins = createWorkspaceConversationPins({ storage: memoryStorage().storage });

    expect(pins.pin(SCOPE, "conversation-1")).toBe(true);
    expect(pins.pin(SCOPE, "conversation-2")).toBe(true);
    expect(pins.ids(SCOPE)).toEqual(["conversation-2", "conversation-1"]);

    expect(pins.isPinned(SCOPE, "conversation-1")).toBe(true);
    expect(pins.isPinned(SAME_HOME_OTHER_AGENT, "conversation-1")).toBe(false);
    expect(pins.isPinned(OTHER_HOME, "conversation-1")).toBe(false);
    expect(pins.ids(SAME_HOME_OTHER_AGENT)).toEqual([]);
    expect(pins.ids(OTHER_HOME)).toEqual([]);

    expect(pins.toggle(SCOPE, "conversation-2")).toBe(false);
    expect(pins.ids(SCOPE)).toEqual(["conversation-1"]);
    expect(pins.unpin(SCOPE, "conversation-1")).toBe(true);
    expect(pins.unpin(SCOPE, "conversation-1")).toBe(false);
    expect(pins.ids(SCOPE)).toEqual([]);
  });

  it("reads the list back from the injected storage", () => {
    const rig = memoryStorage();
    const first = createWorkspaceConversationPins({ storage: rig.storage });

    first.pin(SCOPE, "conversation-1");
    first.pin(SCOPE, "conversation-2");

    expect(rig.saved).toHaveLength(2);
    expect(rig.saved[1]?.version).toBe(WORKSPACE_PIN_STATE_VERSION);

    const reloaded = createWorkspaceConversationPins({ storage: rig.storage });

    expect(reloaded.ids(SCOPE)).toEqual(["conversation-2", "conversation-1"]);
    expect(reloaded.state().domains["garbage"]).toBeUndefined();
  });

  it("treats a damaged document as an empty list and drops unreadable entries", () => {
    const key = JSON.stringify([HOME, AGENT_A_ID]);
    const pins = createWorkspaceConversationPins({
      storage: memoryStorage({
        version: 1,
        domains: {
          [key]: ["kept", "", "kept"],
          garbage: ["x"],
          "[not json": ["y"],
          [JSON.stringify([HOME, AGENT_B_ID])]: "not a list",
        },
      }).storage,
    });

    expect(pins.ids(SCOPE)).toEqual(["kept"]);
    expect(pins.state().domains["garbage"]).toBeUndefined();
    expect(pins.state().domains["[not json"]).toBeUndefined();
  });

  it("starts empty when the storage itself cannot be read", () => {
    const codes: string[] = [];
    const pins = createWorkspaceConversationPins({
      storage: {
        load: () => {
          throw new Error("the file is unreadable");
        },
        save: () => undefined,
      },
      log: (code) => codes.push(code),
    });

    expect(pins.ids(SCOPE)).toEqual([]);
    expect(codes).toEqual(["WORKSPACE_PINS_LOAD_FAILED"]);
  });
});

describe("a store whose first read has not landed", () => {
  it("keeps an early click without overwriting another home or agent", async () => {
    const otherKey = JSON.stringify([OTHER_HOME.home, OTHER_HOME.agentId]);
    const rig = gatedStorage({
      version: WORKSPACE_PIN_STATE_VERSION,
      domains: { [otherKey]: ["other-1"] },
    });
    const pins = createWorkspaceConversationPins({ storage: rig.storage });

    // The file has not been read, so the handle starts empty.
    expect(pins.ids(OTHER_HOME)).toEqual([]);

    const change = pins.setPinned(SCOPE, "clicked-1", true);

    expect(change).toMatchObject({ ok: true, pinned: true, changed: true, persisted: false });
    expect(pins.isPinned(SCOPE, "clicked-1")).toBe(true);
    expect(rig.saved).toEqual([]);

    rig.resolve();
    await pins.ready;

    expect(pins.ids(SCOPE)).toEqual(["clicked-1"]);
    expect(pins.ids(OTHER_HOME)).toEqual(["other-1"]);
    expect(rig.saved).toHaveLength(1);
    expect(pins.isPinned(SCOPE, "clicked-1")).toBe(true);

    const reloaded = createWorkspaceConversationPins({
      storage: memoryStorage(rig.stored()).storage,
    });

    await reloaded.ready;

    expect(reloaded.ids(SCOPE)).toEqual(["clicked-1"]);
    expect(reloaded.ids(OTHER_HOME)).toEqual(["other-1"]);
  });

  it("keeps the lists of two agents under one home apart", async () => {
    const otherHomeKey = JSON.stringify([OTHER_HOME.home, OTHER_HOME.agentId]);
    const rig = gatedStorage({
      version: WORKSPACE_PIN_STATE_VERSION,
      domains: { [otherHomeKey]: ["other-1"] },
    });
    const pins = createWorkspaceConversationPins({ storage: rig.storage });

    pins.pin(SCOPE, "agent-a-pin");
    pins.pin(SAME_HOME_OTHER_AGENT, "agent-b-pin");

    rig.resolve();
    await pins.ready;

    expect(pins.ids(SCOPE)).toEqual(["agent-a-pin"]);
    expect(pins.ids(SAME_HOME_OTHER_AGENT)).toEqual(["agent-b-pin"]);
    expect(pins.ids(OTHER_HOME)).toEqual(["other-1"]);
  });

  it("replays an early pin and unpin in order", async () => {
    const otherKey = JSON.stringify([OTHER_HOME.home, OTHER_HOME.agentId]);
    const rig = gatedStorage({
      version: WORKSPACE_PIN_STATE_VERSION,
      domains: { [otherKey]: ["other-1"] },
    });
    const pins = createWorkspaceConversationPins({ storage: rig.storage });

    pins.pin(SCOPE, "temporary");
    expect(pins.unpin(SCOPE, "temporary")).toBe(true);

    rig.resolve();
    await pins.ready;

    expect(pins.ids(SCOPE)).toEqual([]);
    expect(pins.ids(OTHER_HOME)).toEqual(["other-1"]);
    expect(rig.saved).toEqual([]);
  });

  it("works from an empty start and resolves ready without touching the file", async () => {
    const rig = gatedStorage();
    const pins = createWorkspaceConversationPins({ storage: rig.storage });

    expect(pins.ids(SCOPE)).toEqual([]);

    rig.resolve();
    await pins.ready;

    expect(pins.ids(SCOPE)).toEqual([]);
    expect(rig.saved).toEqual([]);

    expect(pins.pin(SCOPE, "conversation-1")).toBe(true);
    expect(pins.ids(SCOPE)).toEqual(["conversation-1"]);
    expect(rig.saved).toHaveLength(1);
  });
});

describe("an explicit pin command", () => {
  it("reports the state read back and is idempotent", () => {
    const rig = memoryStorage();
    const pins = createWorkspaceConversationPins({ storage: rig.storage });

    const pinned = pins.setPinned(SCOPE, "conversation-1", true);

    expect(pinned).toEqual({ ok: true, pinned: true, changed: true, persisted: true });
    expect(pins.isPinned(SCOPE, "conversation-1")).toBe(true);

    const again = pins.setPinned(SCOPE, "conversation-1", true);

    expect(again).toEqual({ ok: true, pinned: true, changed: false, persisted: true });

    const removed = pins.setPinned(SCOPE, "conversation-1", false);

    expect(removed).toEqual({ ok: true, pinned: false, changed: true, persisted: true });
    expect(pins.isPinned(SCOPE, "conversation-1")).toBe(false);
  });

  it("refuses an incomplete domain or an empty id with a reason", () => {
    const pins = createWorkspaceConversationPins({ storage: memoryStorage().storage });

    const badScope: WorkspacePinChange = pins.setPinned(
      { home: "", agentId: AGENT_A_ID },
      "conversation-1",
      true,
    );
    const badId = pins.setPinned(SCOPE, "  ", true);

    expect(badScope.ok).toBe(false);
    expect(badScope.pinned).toBe(false);
    expect(badScope.reason).toBeTruthy();
    expect(badId.ok).toBe(false);
    expect(badId.reason).toBeTruthy();
  });

  it("keeps the in-memory decision when the write cannot land", () => {
    const pins = createWorkspaceConversationPins({
      storage: {
        load: () => undefined,
        save: () => {
          throw new Error("the disk is full");
        },
      },
    });

    const result = pins.setPinned(SCOPE, "conversation-1", true);

    expect(result.ok).toBe(true);
    expect(result.pinned).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.persisted).toBe(false);
    expect(result.reason).toBe("the disk is full");
    expect(pins.isPinned(SCOPE, "conversation-1")).toBe(true);
  });
});

describe("the visible order", () => {
  it("lifts only this domain's pins, by activity, above the page order", () => {
    const visible = orderConversationRows({
      scope: SCOPE,
      baseRows: [
        row("base-new", engineInstant(9)),
        row("base-old", engineInstant(1)),
        row("other-agent", engineInstant(10), AGENT_B_ID),
      ],
      pinnedRows: [row("pin-old", engineInstant(2)), row("pin-new", engineInstant(3))],
      pinOrder: ["pin-old", "pin-new"],
    });

    expect(visible.map((entry) => [entry.conversationId, entry.pinned])).toEqual([
      ["pin-new", true],
      ["pin-old", true],
      ["base-new", false],
      ["base-old", false],
    ]);
  });

  it("leaves an unknown time empty and orders it after the timed pins", () => {
    const unknown = row("pin-unknown");
    const visible = orderConversationRows({
      scope: SCOPE,
      baseRows: [],
      pinnedRows: [unknown, row("pin-timed", engineInstant(4))],
      pinOrder: ["pin-unknown", "pin-timed"],
    });

    expect(visible.map((entry) => entry.conversationId)).toEqual(["pin-timed", "pin-unknown"]);
    expect("activityAt" in (visible[1] ?? {})).toBe(false);
    expect(visible.every((entry) => entry.pinned)).toBe(true);
  });

  it("breaks an activity tie by pin order and keeps unpinned rows in engine order", () => {
    const visible = orderConversationRows({
      scope: SCOPE,
      baseRows: [
        row("third", engineInstant(1)),
        row("first", engineInstant(5)),
        row("second", engineInstant(3)),
      ],
      pinnedRows: [row("pin-b", engineInstant(4)), row("pin-a", engineInstant(4))],
      pinOrder: ["pin-b", "pin-a"],
    });

    expect(visible.map((entry) => entry.conversationId)).toEqual([
      "pin-b",
      "pin-a",
      "third",
      "first",
      "second",
    ]);
  });

  it("does not duplicate a pinned row that is already on the page", () => {
    const pinned = row("pin-known", engineInstant(8));
    const visible = orderConversationRows({
      scope: SCOPE,
      baseRows: [row("base", engineInstant(2)), pinned],
      pinnedRows: [pinned],
      pinOrder: ["pin-known"],
    });

    expect(visible.map((entry) => entry.conversationId)).toEqual(["pin-known", "base"]);
    expect(visible.filter((entry) => entry.conversationId === "pin-known")).toHaveLength(1);
  });
});

describe("resolving pins when the workspace is entered", () => {
  it("fetches a pinned conversation that is older than the first page", async () => {
    const engine = createEngine(smallWorld());
    const pins = createWorkspaceConversationPins({ storage: memoryStorage().storage });
    const target = generatedConversationId(0);

    pins.pin(SCOPE, target);

    const page = await listConversationPage(
      (call) => engine.invoke(call),
      { agentId: AGENT_A_ID },
      null,
    );

    if (!page.ok) throw new Error(page.reason);

    expect(page.rows.some((entry) => entry.conversationId === target)).toBe(false);

    const read = createConversationRowReader({ runtime: engineRuntime(engine) });
    const resolved = await resolvePinnedConversationRows({
      scope: SCOPE,
      pins,
      knownRows: page.rows,
      read,
    });

    expect(resolved.stale).toBe(false);
    expect(resolved.missing).toEqual([]);
    expect(resolved.failed).toEqual([]);
    expect(resolved.rows).toHaveLength(1);

    const fetched = resolved.rows[0];

    expect(fetched?.conversationId).toBe(target);
    expect(fetched?.agentId).toBe(AGENT_A_ID);
    expect(fetched?.title).toBe("Conversation 0001");
    expect(fetched?.activityAt).toBe(engineInstant(0));

    const retrieve = engine.calls.find((call) => call.capability === "conversation.get");

    expect(retrieve?.body["conversation_id"]).toBe(target);

    const visible = orderConversationRows({
      scope: SCOPE,
      baseRows: page.rows,
      pinnedRows: resolved.rows,
      pinOrder: pins.ids(SCOPE),
    });

    expect(visible[0]?.conversationId).toBe(target);
    expect(visible[0]?.pinned).toBe(true);
    expect(visible).toHaveLength(page.rows.length + 1);
  });

  it("drops a pin whose target is gone, hidden or owned by another agent", async () => {
    const engine = createEngine(smallWorld());
    const pins = createWorkspaceConversationPins({ storage: memoryStorage().storage });
    const targets = [
      DELETED_CONVERSATION_ID,
      HIDDEN_CONVERSATION_ID,
      AGENT_B_CONVERSATION_ID,
      "not-in-this-world",
    ];

    for (const target of targets) pins.pin(SCOPE, target);

    const read = createConversationRowReader({ runtime: engineRuntime(engine) });
    const resolved = await resolvePinnedConversationRows({
      scope: SCOPE,
      pins,
      knownRows: [],
      read,
    });

    expect(resolved.rows).toEqual([]);
    expect(resolved.failed).toEqual([]);
    expect([...resolved.missing].sort()).toEqual([...targets].sort());
    expect(pins.ids(SCOPE)).toEqual([]);
  });

  it("keeps a pin when the read failed and reports the reason", async () => {
    const pins = createWorkspaceConversationPins({ storage: memoryStorage().storage });

    pins.pin(SCOPE, "conversation-1");

    const resolved = await resolvePinnedConversationRows({
      scope: SCOPE,
      pins,
      knownRows: [],
      read: async () => ({ kind: "failed", reason: "the channel is not connected" }),
    });

    expect(resolved.rows).toEqual([]);
    expect(resolved.missing).toEqual([]);
    expect(resolved.failed).toEqual([
      { conversationId: "conversation-1", reason: "the channel is not connected" },
    ]);
    expect(pins.isPinned(SCOPE, "conversation-1")).toBe(true);
  });

  it("answers stale and prunes nothing when the scope moved during a read", async () => {
    const pins = createWorkspaceConversationPins({ storage: memoryStorage().storage });
    const gate = deferred<WorkspacePinRead>();
    let current = true;

    pins.pin(SCOPE, "conversation-1");

    const pending = resolvePinnedConversationRows({
      scope: SCOPE,
      pins,
      knownRows: [],
      read: () => gate.promise,
      isCurrent: () => current,
    });

    current = false;
    gate.resolve({ kind: "found", row: row("conversation-1") });

    expect(await pending).toEqual({ rows: [], missing: [], failed: [], stale: true });
    expect(pins.isPinned(SCOPE, "conversation-1")).toBe(true);
  });
});

describe("the retrieve reader", () => {
  const named: FixtureConversationRow = {
    id: "named-conversation",
    agent_id: AGENT_A_ID,
    summary: "Named conversation",
    created_at: engineInstant(0),
    updated_at: engineInstant(1),
    last_message_at: engineInstant(2),
  };

  it("maps a named record with the listing's activity rule", async () => {
    const calls: { home: string; call: CommandCall }[] = [];
    const read = createConversationRowReader({
      runtime: {
        invoke: (home, call) => {
          calls.push({ home, call });
          return Promise.resolve(conversationGetReply(named));
        },
      },
    });

    const reading = await read(HOME, { agentId: AGENT_A_ID, conversationId: named.id });

    expect(reading).toEqual({ kind: "found", row: listed(named) });
    expect(calls[0]?.home).toBe(HOME);
    expect(calls[0]?.call.capability).toBe("conversation.get");
    expect(calls[0]?.call.body).toEqual({ conversation_id: named.id });
  });

  it("classifies a refusal, a null record and a hidden record", async () => {
    const rejected = createConversationRowReader({
      runtime: { invoke: () => Promise.resolve(refused("REJECTED", "conversation not found")) },
    });
    const offline = createConversationRowReader({
      runtime: { invoke: () => Promise.resolve(disconnectedReply()) },
    });
    const nullRecord = createConversationRowReader({
      runtime: { invoke: () => Promise.resolve(conversationGetReply(null)) },
    });
    const noRecord = createConversationRowReader({
      runtime: { invoke: () => Promise.resolve(answered({})) },
    });
    const hidden = createConversationRowReader({
      runtime: { invoke: () => Promise.resolve(conversationGetReply({ ...named, hidden: true })) },
    });
    const otherAgent = createConversationRowReader({
      runtime: {
        invoke: () => Promise.resolve(conversationGetReply({ ...named, agent_id: AGENT_B_ID })),
      },
    });
    const target: ConversationTarget = { agentId: AGENT_A_ID, conversationId: named.id };

    expect(await rejected(HOME, target)).toEqual({ kind: "missing" });
    expect((await offline(HOME, target)).kind).toBe("failed");
    expect(await nullRecord(HOME, target)).toEqual({ kind: "missing" });
    expect((await noRecord(HOME, target)).kind).toBe("failed");
    expect(await hidden(HOME, target)).toEqual({ kind: "missing", hidden: true });
    expect(await otherAgent(HOME, target)).toEqual({ kind: "missing" });
  });

  it("leaves the time empty when the first stated value cannot be parsed", async () => {
    const read = createConversationRowReader({
      runtime: {
        invoke: () =>
          Promise.resolve(
            conversationGetReply({
              ...named,
              last_message_at: "not a timestamp",
              updated_at: engineInstant(9),
            }),
          ),
      },
    });

    const reading = await read(HOME, { agentId: AGENT_A_ID, conversationId: named.id });

    expect(reading.kind).toBe("found");
    if (reading.kind !== "found") return;

    expect("activityAt" in reading.row).toBe(false);
  });

  it("reports a thrown call and a non-answered reply as failures", async () => {
    const thrown = createConversationRowReader({
      runtime: {
        invoke: () => Promise.reject(new Error("the pipe closed")),
      },
    });
    const accepted = createConversationRowReader({
      runtime: { invoke: () => Promise.resolve({ ok: true, completion: "accepted" }) },
    });
    const target: ConversationTarget = { agentId: AGENT_A_ID, conversationId: named.id };

    expect((await thrown(HOME, target)).kind).toBe("failed");
    expect((await accepted(HOME, target)).kind).toBe("failed");
  });

  it("never sends the direct conversation through the unscoped retrieve", async () => {
    const calls: CommandCall[] = [];
    const runtime: WorkspacePinReaderRuntime = {
      invoke: (_home, call) => {
        calls.push(call);
        return Promise.resolve(answered({ conversation: null }));
      },
    };
    const withoutPrimary = createConversationRowReader({ runtime });
    const target: ConversationTarget = {
      agentId: AGENT_A_ID,
      conversationId: DEFAULT_CONVERSATION_ID,
    };

    const refusedReading = await withoutPrimary(HOME, target);

    expect(refusedReading.kind).toBe("failed");
    expect(calls).toEqual([]);

    const contexts: { home: string; target: ConversationTarget }[] = [];
    const withPrimary = createConversationRowReader({
      runtime,
      readPrimary: async (home, primaryTarget) => {
        contexts.push({ home, target: primaryTarget });

        return {
          kind: "found",
          row: {
            agentId: primaryTarget.agentId,
            conversationId: primaryTarget.conversationId,
            title: null,
          },
        };
      },
    });

    const reading = await withPrimary(HOME, target);

    expect(reading.kind).toBe("found");
    expect(contexts).toEqual([{ home: HOME, target }]);
    expect(calls).toEqual([]);
  });

  it("rejects a primary answer for another agent", async () => {
    const read = createConversationRowReader({
      runtime: { invoke: () => Promise.resolve(answered({})) },
      readPrimary: async () => ({
        kind: "found",
        row: row(DEFAULT_CONVERSATION_ID, undefined, AGENT_B_ID),
      }),
    });

    expect(
      await read(HOME, { agentId: AGENT_A_ID, conversationId: DEFAULT_CONVERSATION_ID }),
    ).toMatchObject({ kind: "failed" });
  });
});

describe("the prefs adapter", () => {
  it("stores the document under one key", () => {
    const values = new Map<string, unknown>();
    const prefs: PinPrefsPort = {
      get<T = unknown>(key: string): T | undefined {
        return values.get(key) as T | undefined;
      },
      set(key: string, value: unknown): void {
        values.set(key, value);
      },
    };
    const storage = createPrefsWorkspacePinStorage(prefs);
    const state: WorkspacePinsState = {
      version: WORKSPACE_PIN_STATE_VERSION,
      domains: { [JSON.stringify([HOME, AGENT_A_ID])]: ["conversation-1"] },
    };

    storage.save(state);

    expect(values.get(WORKSPACE_PIN_PREFS_KEY)).toBe(state);
    expect(storage.load()).toBe(state);
  });

  it("forwards the preference store's first read to the pin module", () => {
    const values = new Map<string, unknown>();
    const ownReady = Promise.resolve();
    const prefs: PinPrefsPort = {
      ready: ownReady,
      get<T = unknown>(key: string): T | undefined {
        return values.get(key) as T | undefined;
      },
      set(key: string, value: unknown): void {
        values.set(key, value);
      },
    };

    expect(createPrefsWorkspacePinStorage(prefs).ready).toBe(ownReady);

    const explicit = Promise.resolve();

    expect(createPrefsWorkspacePinStorage(prefs, { ready: explicit }).ready).toBe(explicit);
  });
});
