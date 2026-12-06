/**
 * The settings IPC boundary: who may call, which pair they may name, and which
 * connection generation their request belongs to.
 *
 * The fake actions record every call, so a refusal is proven by both the reply
 * and the absence of an engine-facing call. That distinction is the point of
 * this module: a page must not be able to read or write another session merely
 * by restating its ids.
 */

import { describe, expect, it, vi } from "vitest";

import os from "node:os";
import path from "node:path";

import type { SettingsActions } from "../settings-actions.js";
import { createSettingsActions } from "../settings-actions.js";
import {
  bumpSettingsGeneration,
  currentSettingsGeneration,
  registerSettingsActionsIpc,
  setSettingsGenerationSink,
} from "../settings-actions-ipc.js";

/** One registered handler, with the two methods the registrar uses. */
class FakeIpc {
  readonly handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();

  handle(channel: string, listener: (event: unknown, payload?: unknown) => unknown): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  async invoke(payload: unknown, sender: unknown = { id: 1 }): Promise<unknown> {
    const handler = this.handlers.get("bridge:control.settings.invoke");

    if (handler === undefined) throw new Error("settings handler is not registered");

    return await handler({ sender }, payload);
  }
}

/** The pair every allowed test request names. */
const SCOPE = { agentId: "agent-1", conversationId: "default" } as const;

/** A full action set whose engine-facing verbs are spies. */
function fakeActions(): SettingsActions {
  const settled = { ok: true, value: [] } as const;

  return {
    context: () => ({ scope: SCOPE, generation: 3 }),
    readProviders: vi.fn(async () => settled),
    connectProvider: vi.fn(async () => settled),
    disconnectProvider: vi.fn(async () => settled),
    readModels: vi.fn(async () => settled),
    readAgents: vi.fn(async () => settled),
    createAgent: vi.fn(async () => ({ ok: true, value: { agentId: "agent-1", name: "N" } })),
    readAllowAllNotice: vi.fn(async () => ({ ok: true, value: "open" })),
    dismissAllowAllNotice: vi.fn(async () => ({ ok: true, value: "dismissed" })),
    readSession: vi.fn(async () => ({
      ok: false,
      failure: { phase: "read", detail: "unused" },
    })),
    writeCwd: vi.fn(async () => ({
      ok: false,
      failure: { phase: "save", detail: "unused" },
    })),
    writeToolset: vi.fn(async () => ({
      ok: false,
      failure: { phase: "save", detail: "unused" },
    })),
    writePermissionMode: vi.fn(async () => ({
      ok: false,
      failure: { phase: "save", detail: "unused" },
    })),
    recallRead: vi.fn(async () => ({
      ok: false as const,
      error: { code: "unused", message: "unused" },
    })),
    recallSetEnabled: vi.fn(async () => ({
      ok: false,
      error: { code: "unused", message: "unused" },
    })),
    recallBuild: vi.fn(async () => ({ ok: false, error: { code: "unused", message: "unused" } })),
    recallCancel: vi.fn(async () => ({ ok: false, error: { code: "unused", message: "unused" } })),
    hiddenList: vi.fn(async () => ({
      ok: false as const,
      error: { code: "unused", message: "unused" },
    })),
    hiddenRead: vi.fn(async () => ({
      ok: false as const,
      error: { code: "unused", message: "unused" },
    })),
    bindAgent: vi.fn(async () => ({ ok: true as const, pair: SCOPE })),
    secrets: {
      readSecrets: vi.fn(async () => ({ ok: true as const, value: [{ key: "ALPHA" }] })),
      applySecrets: vi.fn(async () => ({ ok: true as const, value: ["ALPHA"] })),
    },
    experiments: {
      readExperiments: vi.fn(async () => ({ ok: true as const, value: [] })),
      setExperiment: vi.fn(async () => ({ ok: true as const, value: [] })),
    },
    embedding: {
      readConfig: vi.fn(async () => ({ ok: true as const, value: { config: {}, keys: [] } })),
      writeConfig: vi.fn(async () => ({ ok: true as const, value: { config: {}, keys: [] } })),
      readDevice: vi.fn(async () => ({ ok: true as const, value: null })),
      testDevice: vi.fn(async () => ({ ok: true as const, value: { calibration: null } })),
      connect: vi.fn(async () => ({ ok: true as const, value: { config: {}, keys: [] } })),
      listProfiles: vi.fn(async () => ({ ok: true as const, value: [] })),
      selectProfile: vi.fn(async () => ({ ok: true as const, value: { config: {}, keys: [] } })),
      deleteProfile: vi.fn(async () => ({ ok: true as const, value: { profiles: [] } })),
      pinProfile: vi.fn(async () => ({ ok: true as const, value: [] })),
    },
    recallCorpus: vi.fn(() => ({
      build: vi.fn(async () => ({
        ok: true as const,
        summary: {
          conversations: 0,
          indexed: 0,
          records: 0,
          skipped: 0,
          failures: [],
          elapsedMs: 0,
          timedOut: false,
        },
      })),
    })),
    mcpServers: {
      readServers: vi.fn(async () => ({ ok: true as const, value: [] })),
      saveServers: vi.fn(async () => ({ ok: true as const, value: [] })),
      revealSecrets: vi.fn(async () => ({ ok: true as const, value: [] })),
    },
    hooks: {
      readConfig: vi.fn(async () => ({ ok: true as const, value: {} })),
      saveConfig: vi.fn(async () => ({ ok: true as const, value: {} })),
    },
  } as unknown as SettingsActions;
}

/** Mount the registrar over one fake IPC and action set. */
function mount(
  actions: SettingsActions = fakeActions(),
  serving = 3,
): {
  readonly ipc: FakeIpc;
  readonly actions: SettingsActions;
  readonly dispose: () => void;
} {
  const ipc = new FakeIpc();
  const dispose = registerSettingsActionsIpc({
    ipc,
    actions,
    ledger: { keyOf: (sender) => (sender === null ? null : "window-1") },
    currentScope: () => SCOPE,
    generation: () => serving,
  });

  return { ipc, actions, dispose };
}

describe("sender and action authorisation", () => {
  it("refuses a sender this process does not track", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({ action: "readProviders" }, null);

    expect(reply).toMatchObject({ ok: false });
    expect(actions.readProviders).not.toHaveBeenCalled();
  });

  it("refuses an action outside the closed set", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({ action: "provider.connect" });

    expect(reply).toMatchObject({ ok: false });
    expect(actions.readProviders).not.toHaveBeenCalled();
  });

  it("answers the context with the pair and generation it serves", async () => {
    const { ipc } = mount();

    expect(await ipc.invoke({ action: "context" })).toEqual({ scope: SCOPE, generation: 3 });
  });
});

describe("scoped compaction configuration", () => {
  it("uses the current pane claim for each read of the target", async () => {
    const ipc = new FakeIpc();
    const selected = { agentId: "agent-2", conversationId: "conversation-3" };
    const request = { agentId: selected.agentId, scope: { home: "fixture-home", generation: 3 } };
    const readings: (string | null)[] = [];
    let live = true;
    const read = vi.fn();
    registerSettingsActionsIpc({
      ipc,
      actions: fakeActions(),
      ledger: { keyOf: () => "window-1" },
      currentScope: () => SCOPE,
      generation: () => 3,
      resolveClaim: (_sender, _key, token) => (live && token === "pane-token" ? selected : null),
      compaction: (agentId) => ({
        readCompactionSettings: async (payload) => {
          read(payload);
          readings.push(agentId());
          live = false;
          readings.push(agentId());
          return { ok: false, failure: { phase: "read", code: "STALE", detail: "claim ended" } };
        },
        writeCompactionSettings: async () => {
          throw new Error("unexpected write");
        },
      }),
    });

    await expect(
      ipc.invoke({
        action: "readCompactionSettings",
        claim: "pane-token",
        request,
      }),
    ).resolves.toMatchObject({ ok: false, failure: { code: "STALE" } });
    expect(read).toHaveBeenCalledExactlyOnceWith(request);
    expect(readings).toEqual([selected.agentId, null]);
  });
});

describe("scoped session requests", () => {
  it("uses a verified pane for settings and refuses another pair or a released claim", async () => {
    const ipc = new FakeIpc();
    const actions = fakeActions();
    const selected = { agentId: "agent-2", conversationId: "conversation-3" };
    let live = true;
    registerSettingsActionsIpc({
      ipc,
      actions,
      ledger: { keyOf: () => "window-1" },
      currentScope: () => SCOPE,
      generation: () => 3,
      resolveClaim: (_sender, key, token) =>
        live && key === "window-1" && token === "pane-token" ? selected : null,
    });
    const request = (scope: typeof selected) =>
      ipc.invoke({ action: "readSession", claim: "pane-token", request: { scope, generation: 3 } });

    await request(selected);
    expect(actions.readSession).toHaveBeenCalledExactlyOnceWith(
      { scope: selected, generation: 3 },
      selected,
    );
    await expect(request(SCOPE)).resolves.toMatchObject({ ok: false });
    live = false;
    await expect(request(selected)).resolves.toMatchObject({ ok: false });
    expect(actions.readSession).toHaveBeenCalledTimes(1);
  });

  it("refuses a pair this window is not showing before the action runs", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "readSession",
      request: {
        scope: { agentId: "agent-other", conversationId: "default" },
        generation: 3,
      },
    });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "read" } });
    expect(actions.readSession).not.toHaveBeenCalled();
  });

  it("refuses a request stamped with the previous connection generation", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "writeCwd",
      request: { scope: SCOPE, generation: 2, cwd: "C:\\work" },
    });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(actions.writeCwd).not.toHaveBeenCalled();
  });

  it("passes an authorised write through with the same pair and generation", async () => {
    const { ipc, actions } = mount();

    await ipc.invoke({
      action: "writePermissionMode",
      request: { scope: SCOPE, generation: 3, mode: "strict" },
    });

    expect(actions.writePermissionMode).toHaveBeenCalledWith({
      scope: SCOPE,
      generation: 3,
      mode: "strict",
    });
  });

  it("refuses a tier outside the engine's four without calling the action", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "writePermissionMode",
      request: { scope: SCOPE, generation: 3, mode: "everything" },
    });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(actions.writePermissionMode).not.toHaveBeenCalled();
  });
});

describe("provider and agent payloads", () => {
  it("refuses a credential map with a non-string value before the action runs", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "connectProvider",
      request: { providerId: "deepseek", fields: { apiKey: 7 } },
    });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(actions.connectProvider).not.toHaveBeenCalled();
  });

  it("refuses a credential field that names a prototype hook", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "connectProvider",
      request: {
        providerId: "deepseek",
        fields: { apiKey: "key", ["__proto__"]: "polluted" },
      },
    });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(actions.connectProvider).not.toHaveBeenCalled();
  });

  it("refuses a personality outside the engine's set", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "createAgent",
      request: { personality: "invented", modelHandle: "h" },
    });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "save" } });
    expect(actions.createAgent).not.toHaveBeenCalled();
  });

  it("binds only an explicit non-empty agent id", async () => {
    const { ipc, actions } = mount();

    const refused = await ipc.invoke({ action: "bindAgent", request: { agentId: "  " } });

    expect(refused).toMatchObject({ ok: false });
    expect(actions.bindAgent).not.toHaveBeenCalled();

    const bound = await ipc.invoke({
      action: "bindAgent",
      request: { agentId: "agent-1" },
    });

    expect(bound).toMatchObject({ ok: true, pair: SCOPE });
    expect(actions.bindAgent).toHaveBeenCalledWith("agent-1");
  });

  it("returns a bind failure as the detail the Composer seam reads", async () => {
    const actions = {
      ...fakeActions(),
      bindAgent: vi.fn(async () => ({ ok: false as const, detail: "the tier was not verified" })),
    } as unknown as SettingsActions;
    const { ipc } = mount(actions);

    await expect(
      ipc.invoke({ action: "bindAgent", request: { agentId: "agent-1" } }),
    ).resolves.toEqual({ ok: false, detail: "the tier was not verified" });
  });
});

describe("recall and hidden-record scope", () => {
  it("refuses a recall scope for another conversation", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "recallRead",
      request: {
        scope: { agentId: "agent-1", conversationId: "other" },
        generation: 3,
      },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(actions.recallRead).not.toHaveBeenCalled();
  });

  it("refuses hidden records that belong to another agent", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "hiddenList",
      request: { agentId: "agent-other", generation: 3 },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(actions.hiddenList).not.toHaveBeenCalled();
  });

  it("passes a hidden conversation id that is not the live one through the agent guard", async () => {
    const { ipc, actions } = mount();

    await ipc.invoke({
      action: "hiddenRead",
      request: { agentId: "agent-1", conversationId: "hidden-1", generation: 3 },
    });

    expect(actions.hiddenRead).toHaveBeenCalledWith("agent-1", "hidden-1", 3);
  });

  it("refuses a recall request stamped for the previous connection", async () => {
    const { ipc, actions } = mount(fakeActions(), 4);

    const reply = await ipc.invoke({
      action: "recallRead",
      request: {
        scope: { agentId: "agent-1", conversationId: "default" },
        generation: 3,
      },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(actions.recallRead).not.toHaveBeenCalled();
  });

  it("refuses a hidden read stamped for the previous connection", async () => {
    const { ipc, actions } = mount(fakeActions(), 4);

    const reply = await ipc.invoke({
      action: "hiddenList",
      request: { agentId: "agent-1", generation: 3 },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(actions.hiddenList).not.toHaveBeenCalled();
  });

  it("refuses a notice dismissal for another agent", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "dismissAllowAllNotice",
      request: { agentId: "agent-other" },
    });

    expect(reply).toMatchObject({ ok: false });
    expect(actions.dismissAllowAllNotice).not.toHaveBeenCalled();
  });
});

describe("a device-wide read while the command channel dials", () => {
  it("answers the roster read on the settings IPC route", async () => {
    // The route the renderer uses: one settings action, over the same production
    // action set, with the command path refusing its first frame because the
    // control socket is still dialling.
    const calls: string[] = [];
    let refused = false;

    const actions = createSettingsActions({
      invoke: async (call) => {
        calls.push(call.capability);

        if (!refused) {
          refused = true;

          return { ok: false, code: "NOT_CONNECTED", detail: "engine has not become ready" };
        }

        return { ok: true, completion: "answered", data: { agents: [] } };
      },
      changes: { subscribe: () => () => undefined },
      currentScope: () => SCOPE,
      generation: () => 3,
      rememberConversation: () => undefined,
      noticePath: path.join(os.tmpdir(), `haruyuki-notices-ipc-${String(Date.now())}.json`),
      pendingPath: path.join(os.tmpdir(), `haruyuki-pending-ipc-${String(Date.now())}.json`),
    });
    const { ipc } = mount(actions);

    const reply = await ipc.invoke({ action: "readAgents" });

    expect(reply).toEqual({ ok: true, value: [] });
    expect(calls).toEqual(["agent.list", "agent.list"]);
  });
});

describe("connection generation push", () => {
  it("moves the generation forward and wakes the installed sink", () => {
    const seen: number[] = [];

    setSettingsGenerationSink((generation) => seen.push(generation));

    const before = currentSettingsGeneration();
    const after = bumpSettingsGeneration();

    expect(after).toBe(before + 1);
    expect(seen).toEqual([after]);

    setSettingsGenerationSink(null);
  });
});

describe("advanced settings verbs", () => {
  it("reads secret names only for the agent this window shows", async () => {
    const { ipc, actions } = mount();

    expect(
      await ipc.invoke({ action: "readSecretNames", request: { agentId: "agent-1" } }),
    ).toEqual({ ok: true, value: [{ key: "ALPHA" }] });
    expect(actions.secrets.readSecrets).toHaveBeenCalledWith("agent-1");

    const refused = await ipc.invoke({
      action: "readSecretNames",
      request: { agentId: "agent-2" },
    });

    expect(refused).toMatchObject({ ok: false });
    expect(actions.secrets.readSecrets).toHaveBeenCalledTimes(1);
  });

  it("carries one secret batch to the action and refuses a malformed one", async () => {
    const { ipc, actions } = mount();

    expect(
      await ipc.invoke({
        action: "applySecrets",
        request: { agentId: "agent-1", set: { ALPHA: "synthetic" }, unset: ["OLD"] },
      }),
    ).toEqual({ ok: true, value: ["ALPHA"] });
    expect(actions.secrets.applySecrets).toHaveBeenCalledWith({
      agentId: "agent-1",
      set: { ALPHA: "synthetic" },
      unset: ["OLD"],
    });

    const refused = await ipc.invoke({
      action: "applySecrets",
      request: { agentId: "agent-1", set: {}, unset: [] },
    });

    expect(refused).toMatchObject({ ok: false });
    expect(actions.secrets.applySecrets).toHaveBeenCalledTimes(1);
  });

  it("runs the device-wide experiment verbs with no scope on the request", async () => {
    const { ipc, actions } = mount();

    expect(await ipc.invoke({ action: "readExperiments" })).toEqual({ ok: true, value: [] });
    expect(actions.experiments.readExperiments).toHaveBeenCalledWith();

    expect(
      await ipc.invoke({ action: "setExperiment", request: { id: "ui_v2", enabled: true } }),
    ).toEqual({ ok: true, value: [] });
    expect(actions.experiments.setExperiment).toHaveBeenCalledWith({ id: "ui_v2", enabled: true });

    const refused = await ipc.invoke({ action: "setExperiment", request: { id: "ui_v2" } });

    expect(refused).toMatchObject({ ok: false });
    expect(actions.experiments.setExperiment).toHaveBeenCalledTimes(1);
  });
});

describe("the vector-index settings route", () => {
  it("answers a read for the pair and generation this process serves", async () => {
    const { ipc, actions } = mount();

    expect(
      await ipc.invoke({
        action: "embeddingReadConfig",
        request: { scope: SCOPE, generation: 3 },
      }),
    ).toEqual({ ok: true, value: { config: {}, keys: [] } });

    expect(actions.embedding.readConfig).toHaveBeenCalledWith(SCOPE, 3, undefined);
  });

  it("refuses another pair before the engine is reached", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "embeddingListProfiles",
      request: {
        scope: { agentId: "agent-1", conversationId: "other" },
        generation: 3,
      },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(actions.embedding.listProfiles).not.toHaveBeenCalled();
  });

  it("refuses a request stamped with an older connection", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "embeddingTestDevice",
      request: { scope: SCOPE, generation: 2 },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(actions.embedding.testDevice).not.toHaveBeenCalled();
  });

  it("refuses a write whose fields are malformed", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({
      action: "embeddingWriteConfig",
      request: { scope: SCOPE, generation: 3, key: "weight", value: Number.NaN },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-request" } });
    expect(actions.embedding.writeConfig).not.toHaveBeenCalled();
  });

  it("passes a pin through with the row number and the state", async () => {
    const { ipc, actions } = mount();

    await ipc.invoke({
      action: "embeddingPinProfile",
      request: { scope: SCOPE, generation: 3, index: 2, pinned: true },
    });

    expect(actions.embedding.pinProfile).toHaveBeenCalledWith(
      SCOPE,
      { index: 2, pinned: true },
      3,
      undefined,
    );
  });

  it("passes a confirmed delete through and refuses an unknown scope", async () => {
    const { ipc, actions } = mount();

    await ipc.invoke({
      action: "embeddingDeleteProfile",
      request: { scope: SCOPE, generation: 3, deleteScope: "all", confirm: true },
    });

    expect(actions.embedding.deleteProfile).toHaveBeenCalledWith(
      SCOPE,
      { scope: "all", confirm: true },
      3,
      undefined,
    );

    // The delete scope travels under its own field name; a value the engine does
    // not declare is refused rather than forwarded.
    const refused = await ipc.invoke({
      action: "embeddingDeleteProfile",
      request: { scope: SCOPE, generation: 3, deleteScope: "everything", index: 1 },
    });

    expect(refused).toMatchObject({ ok: false, error: { code: "invalid-request" } });
    expect(actions.embedding.deleteProfile).toHaveBeenCalledTimes(1);
  });

  it("refuses an action outside the closed set even when the family matches", async () => {
    const { ipc, actions } = mount();

    const reply = await ipc.invoke({ action: "embeddingRebuild" });

    expect(reply).toMatchObject({ ok: false });
    expect(actions.embedding.readConfig).not.toHaveBeenCalled();
  });
});

describe("the transcript-index build route", () => {
  /** The summary a successful fake pass answers. */
  const SUMMARY = {
    conversations: 3,
    indexed: 2,
    records: 40,
    skipped: 1,
    failures: [],
    elapsedMs: 1250,
    timedOut: false,
  };

  /** A fake action set whose corpus verb records how it was built. */
  function corpusActions() {
    const build = vi.fn(async () => ({ ok: true as const, summary: SUMMARY }));
    const agents: string[] = [];
    const actions = {
      ...fakeActions(),
      recallCorpus: (agentId: string) => {
        agents.push(agentId);
        return { build };
      },
    } as unknown as SettingsActions;

    return { actions, build, agents };
  }

  it("answers a build for the pair and generation this process serves", async () => {
    const { actions, build, agents } = corpusActions();
    const { ipc } = mount(actions);

    const reply = await ipc.invoke({
      action: "recallBuildCorpus",
      request: { scope: SCOPE, generation: 3, timeoutMs: 2500 },
    });

    expect(reply).toEqual({ ok: true, summary: SUMMARY });
    // The verb is built for the pair this process serves, never for the id the
    // request names; the pair the request carried is re-checked by the fence.
    expect(agents).toEqual([SCOPE.agentId]);
    expect(build).toHaveBeenCalledExactlyOnceWith(SCOPE, 2500);
  });

  it("omits the budget when the request names none", async () => {
    const { actions, build } = corpusActions();
    const { ipc } = mount(actions);

    await ipc.invoke({
      action: "recallBuildCorpus",
      request: { scope: SCOPE, generation: 3 },
    });

    expect(build).toHaveBeenCalledExactlyOnceWith(SCOPE, undefined);
  });

  it("refuses another pair before the verb is built", async () => {
    const { actions, agents } = corpusActions();
    const { ipc } = mount(actions);

    const reply = await ipc.invoke({
      action: "recallBuildCorpus",
      request: {
        scope: { agentId: "agent-1", conversationId: "other" },
        generation: 3,
      },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(agents).toEqual([]);
  });

  it("refuses a request stamped with an older connection", async () => {
    const { actions, agents } = corpusActions();
    const { ipc } = mount(actions);

    const reply = await ipc.invoke({
      action: "recallBuildCorpus",
      request: { scope: SCOPE, generation: 2 },
    });

    expect(reply).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(agents).toEqual([]);
  });

  it("refuses a malformed budget before the verb is built", async () => {
    for (const timeoutMs of [-1, 1.5, "1000"]) {
      const { actions, agents } = corpusActions();
      const { ipc } = mount(actions);

      const reply = await ipc.invoke({
        action: "recallBuildCorpus",
        request: { scope: SCOPE, generation: 3, timeoutMs },
      });

      expect(reply, String(timeoutMs)).toMatchObject({
        ok: false,
        error: { code: "invalid-request" },
      });
      expect(agents).toEqual([]);
    }
  });
});

describe("the vector-index build route", () => {
  /** The request a pane sends: the pair, the activation and one build option. */
  const request = (extra: Record<string, unknown> = {}) => ({
    scope: SCOPE,
    generation: 3,
    full: true,
    ...extra,
  });

  it("carries the detach opt-in only when the pane asked for it", async () => {
    const actions = fakeActions();
    const { ipc } = mount(actions);

    await ipc.invoke({ action: "recallBuild", request: request({ keepAfterExit: true }) });
    await ipc.invoke({ action: "recallBuild", request: request() });

    // The first call carries both fields; the second omits the key entirely,
    // because writing `false` would restate the engine's own default.
    expect(actions.recallBuild).toHaveBeenNthCalledWith(
      1,
      SCOPE,
      { full: true, keepAfterExit: true },
      3,
    );
    expect(actions.recallBuild).toHaveBeenNthCalledWith(2, SCOPE, { full: true }, 3);
  });

  it("refuses a present non-boolean opt-in before the action", async () => {
    for (const keepAfterExit of ["true", 1, {}]) {
      const actions = fakeActions();
      const { ipc } = mount(actions);

      const reply = await ipc.invoke({
        action: "recallBuild",
        request: request({ keepAfterExit }),
      });

      expect(reply, String(keepAfterExit)).toMatchObject({
        ok: false,
        error: { code: "invalid-request" },
      });
      expect(actions.recallBuild).not.toHaveBeenCalled();
    }
  });
});

describe("the MCP-server and hooks family", () => {
  /** The new verbs, with the spies kept beside the full action set. */
  function mcpHooksActions() {
    const spies = {
      readServers: vi.fn(async () => ({ ok: true as const, value: [] })),
      saveServers: vi.fn(async () => ({ ok: true as const, value: [] })),
      revealSecrets: vi.fn(async () => ({ ok: true as const, value: [] })),
      readConfig: vi.fn(async () => ({ ok: true as const, value: {} })),
      saveConfig: vi.fn(async () => ({ ok: true as const, value: {} })),
    };
    const actions = {
      ...fakeActions(),
      mcpServers: {
        readServers: spies.readServers,
        saveServers: spies.saveServers,
        revealSecrets: spies.revealSecrets,
      },
      hooks: { readConfig: spies.readConfig, saveConfig: spies.saveConfig },
    } as unknown as SettingsActions;

    return { actions, spies };
  }

  it("routes a list read with the pair and generation it decoded", async () => {
    const { actions, spies } = mcpHooksActions();
    const { ipc } = mount(actions);

    const reply = await ipc.invoke({
      action: "mcpReadServers",
      request: { scope: SCOPE, generation: 3 },
    });

    expect(reply).toEqual({ ok: true, value: [] });
    expect(spies.readServers).toHaveBeenCalledExactlyOnceWith(SCOPE, 3, undefined);
  });

  it("routes a whole-list save and a reveal with the same pair", async () => {
    const { actions, spies } = mcpHooksActions();
    const { ipc } = mount(actions);
    const servers = [
      { name: "local-tools", transport: "stdio", command: "node", env: { TOKEN: "stored" } },
    ];

    await ipc.invoke({
      action: "mcpSaveServers",
      request: { scope: SCOPE, generation: 3, servers },
    });
    await ipc.invoke({
      action: "mcpRevealSecrets",
      request: { scope: SCOPE, generation: 3, server: "local-tools" },
    });

    expect(spies.saveServers).toHaveBeenCalledExactlyOnceWith(SCOPE, servers, 3, undefined);
    expect(spies.revealSecrets).toHaveBeenCalledExactlyOnceWith(SCOPE, "local-tools", 3, undefined);
  });

  it("refuses a hooks layer that is a path before any verb", async () => {
    const { actions, spies } = mcpHooksActions();
    const { ipc } = mount(actions);

    const reply = await ipc.invoke({
      action: "hooksReadConfig",
      request: { scope: SCOPE, generation: 3, layer: "/home/someone/settings.json" },
    });

    expect(reply).toMatchObject({ ok: false, failure: { phase: "read" } });
    expect(spies.readConfig).not.toHaveBeenCalled();
  });
});
