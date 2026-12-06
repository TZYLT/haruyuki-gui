/**
 * The hooks configuration actions: what each verb sends, what proves it, and
 * what this module refuses to pass on.
 *
 * Two properties shape the cases. First, a write must answer the layer the
 * *reply* stated, never the request echoed back; the fake engine therefore
 * answers a layer that differs from the request, and a mutant that returned its
 * own input would be red. Second, a refusal must keep the layer that is still
 * stored and classify the engine's reason -- without repeating the engine's
 * sentence, which can embed the resolved file path.
 *
 * One case reads this module's own source. "Saving runs nothing" is a claim
 * about what the module can reach, and the honest proof is that its imports are
 * types only: no executor, no child process, no filesystem module. The case
 * fails if a runtime import ever appears.
 *
 * Every value here is synthetic; nothing reaches a real engine or a real home.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  HOOKS_CONFIG_CAPABILITIES,
  HOOKS_CONFIG_SCOPES,
  createHooksConfig,
  isHooksConfigScope,
  readHooksLayerConfig,
} from "./hooks-config.js";
import type { HooksLayerConfig } from "./hooks-config.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** A layer with one hook of each type and every optional field filled in. */
function fullLayer(): Record<string, unknown> {
  return {
    disabled: false,
    PreToolUse: [
      {
        matcher: "Bash",
        hooks: [{ type: "command", command: "printf syn", timeout: 250, quiet: true }],
      },
    ],
    Stop: [
      {
        hooks: [{ type: "prompt", prompt: "Summarise $ARGUMENTS", model: "synthetic-model" }],
      },
    ],
  };
}

/** A lifecycle layer with nothing configured. */
function emptyLayer(): Record<string, unknown> {
  return {};
}

/** A command answer carrying `data`. */
function okReply(data: unknown): CommandResult {
  return { ok: true, data, raw: { type: "fixture", data } };
}

/**
 * A port over one fake engine.
 *
 * `calls` is the request sequence in order, so a validation case can prove no
 * request was made. `answer` overrides the stateful behaviour for one case.
 */
interface FakeEngine {
  readonly port: { readonly send: (request: CommandRequest) => Promise<CommandResult> };
  readonly calls: CommandRequest[];
  stored: Record<string, unknown>;
  answer: ((request: CommandRequest) => CommandResult) | null;
  throwNext: boolean;
}

/** Build the fake engine with one stored layer per scope. */
function createFakeEngine(initial: Record<string, unknown> = emptyLayer()): FakeEngine {
  const calls: CommandRequest[] = [];
  const layers = new Map<string, Record<string, unknown>>([
    ["user", structuredClone(initial)],
    ["project", structuredClone(initial)],
    ["project-local", structuredClone(initial)],
  ]);

  const engine: FakeEngine = {
    stored: structuredClone(initial),
    port: {
      send: async (request: CommandRequest): Promise<CommandResult> => {
        calls.push(request);

        if (engine.throwNext) {
          engine.throwNext = false;
          throw new Error("synthetic socket close");
        }

        if (engine.answer !== null) return engine.answer(request);

        const body = request.body as {
          readonly scope?: string;
          readonly hooks?: Record<string, unknown>;
        };
        const scope = body.scope ?? "user";

        if (request.capability === HOOKS_CONFIG_CAPABILITIES.read) {
          return okReply({ success: true, scope, hooks: structuredClone(layers.get(scope) ?? {}) });
        }

        if (request.capability === HOOKS_CONFIG_CAPABILITIES.write) {
          const written = structuredClone(body.hooks ?? {});
          layers.set(scope, written);
          engine.stored = written;
          return okReply({ success: true, scope, hooks: structuredClone(written) });
        }

        throw new Error(`synthetic engine: unexpected capability ${request.capability}`);
      },
    },
    calls,
    answer: null,
    throwNext: false,
  };

  return engine;
}

/** Collect every path-shaped key at any depth, for the no-path assertion. */
function pathShapedKeys(value: unknown, where = "value"): string[] {
  const found: string[] = [];
  const forbidden = new Set([
    "path",
    "paths",
    "file",
    "filePath",
    "file_path",
    "cwd",
    "workdir",
    "working_directory",
    "directory",
    "home",
  ]);

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      found.push(...pathShapedKeys(value[index], `${where}[${index}]`));
    }
    return found;
  }

  if (value !== null && typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (forbidden.has(key)) found.push(`${where}.${key}`);
      found.push(...pathShapedKeys(entry, `${where}.${key}`));
    }
  }

  return found;
}

/* ------------------------------------------------------------------------- */
/* Read                                                                      */
/* ------------------------------------------------------------------------- */

describe("hooks configuration read", () => {
  it("sends the read capability with the scope as the whole body", async () => {
    const engine = createFakeEngine(fullLayer());
    const actions = createHooksConfig(engine.port);

    const result = await actions.read("user");

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual(fullLayer());
    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]?.capability).toBe(HOOKS_CONFIG_CAPABILITIES.read);
    expect(engine.calls[0]?.body).toEqual({ scope: "user" });
    // Both rows are unscoped: no runtime object travels with the request.
    expect("runtime" in (engine.calls[0] ?? {})).toBe(false);
  });

  it("keeps every optional field and ignores a field it does not declare", async () => {
    const engine = createFakeEngine();
    engine.answer = () =>
      okReply({
        success: true,
        scope: "project",
        hooks: {
          disabled: false,
          PreToolUse: [
            {
              matcher: "",
              hooks: [{ type: "command", command: "printf syn", note: "newer engine" }],
            },
          ],
        },
      });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("project");

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual({
      disabled: false,
      PreToolUse: [{ matcher: "", hooks: [{ type: "command", command: "printf syn" }] }],
    });
  });

  it("keeps an omitted optional field absent, rather than present and undefined", async () => {
    const engine = createFakeEngine();
    engine.answer = () =>
      okReply({
        success: true,
        scope: "user",
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              // The first hook's optionals were omitted on the wire; the second
              // states `quiet: false`, which is a value and has to survive.
              hooks: [
                { type: "command", command: "printf bare" },
                { type: "command", command: "printf loud", quiet: false },
              ],
            },
          ],
          Stop: [{ hooks: [{ type: "prompt", prompt: "Summarise", model: "synthetic-model" }] }],
        },
      });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // `toStrictEqual`, not `toEqual`: only the strict form fails on a key whose
    // value is `undefined`, which is the difference an omitted optional field has
    // to keep. A decoder that always wrote `timeout`/`quiet` is red here.
    expect(result.value).toStrictEqual({
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [
            { type: "command", command: "printf bare" },
            { type: "command", command: "printf loud", quiet: false },
          ],
        },
      ],
      Stop: [{ hooks: [{ type: "prompt", prompt: "Summarise", model: "synthetic-model" }] }],
    });
  });

  it.each([
    ["hooks that are not an object", "none"],
    ["an unknown event key", { PreTooluse: [] }],
    ["an event that is not an array", { Stop: {} }],
    ["a tool matcher that is not a string", { PreToolUse: [{ matcher: 1, hooks: [] }] }],
    ["a matcher on a lifecycle event", { Stop: [{ matcher: "*", hooks: [] }] }],
    ["an unknown hook type", { Stop: [{ hooks: [{ type: "script" }] }] }],
    ["a command hook with no command", { Stop: [{ hooks: [{ type: "command" }] }] }],
    ["a prompt hook with no prompt", { Stop: [{ hooks: [{ type: "prompt" }] }] }],
    ["a zero timeout", { Stop: [{ hooks: [{ type: "command", command: "x", timeout: 0 }] }] }],
    [
      "a non-boolean quiet",
      { Stop: [{ hooks: [{ type: "command", command: "x", quiet: "yes" }] }] },
    ],
    ["a non-boolean disabled", { disabled: "yes" }],
  ])("treats %s as malformed-reply", async (_label, hooks) => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ success: true, scope: "user", hooks });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.stored).toBeNull();
  });

  it("reads a layer the command layer forwarded, which carries no verdict", async () => {
    // Red when: the decoder requires a boolean `success` member. A shell reaches
    // the engine through the command layer, which forwards only the payload of a
    // successful correlated answer and removes the verdict, so the real answer
    // has `scope` and `hooks` in it and no `success` at all.
    const engine = createFakeEngine();
    engine.answer = () => okReply({ scope: "user", hooks: fullLayer() });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual(fullLayer());
  });

  it("reads a forwarded empty layer as measured empty, not as unreadable", async () => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ scope: "user", hooks: {} });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual({});
  });

  it("treats an empty record as unreadable, not as an empty layer", async () => {
    // The removed verdict says an answer arrived, nothing more: with no scope
    // and no hooks there is no reading, and reporting an empty layer would claim
    // the engine said so.
    const engine = createFakeEngine();
    engine.answer = () => okReply({});

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.stored).toBeNull();
  });

  it("treats a reply that states an error as a refusal even without the verdict", async () => {
    // A payload carrying the engine's sentence is not a success just because the
    // transport removed the verdict; the sentence is classified, not repeated.
    const engine = createFakeEngine();
    engine.answer = () =>
      okReply({
        scope: "user",
        error: "hooks_config_unavailable: the settings store is not initialized",
      });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("unavailable");
    expect(result.stored).toBeNull();
  });

  it("treats a verdict that is not a boolean as unreadable", async () => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ success: "yes", scope: "user", hooks: {} });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.stored).toBeNull();
  });

  it.each([
    ["a payload that is not an object", ["hooks"]],
    ["a missing hooks member", { success: true, scope: "user" }],
    ["a missing scope", { success: true, hooks: {} }],
    ["a reply about another layer", { success: true, scope: "project", hooks: {} }],
  ])("treats %s as malformed-reply", async (_label, reply) => {
    const engine = createFakeEngine();
    engine.answer = () => okReply(reply);

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.stored).toBeNull();
  });

  it("keeps the stored layer beside a refusal and classifies its token", async () => {
    const engine = createFakeEngine(fullLayer());
    engine.answer = () =>
      okReply({
        success: false,
        scope: "user",
        hooks: fullLayer(),
        error: "hooks_config_unavailable: the settings store is not initialized",
      });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("unavailable");
    expect(result.error.reason).toBeNull();
    expect(result.stored).toEqual(fullLayer());
  });

  it("classifies an unwritable layer and never repeats the engine's path", async () => {
    const path = "/home/synthetic/.haruyuki/settings.json";
    const engine = createFakeEngine();
    engine.answer = () =>
      okReply({
        success: false,
        scope: "user",
        hooks: {},
        error: `hooks_config_unwritable: the user layer is not writable (read-only): EPERM: operation not permitted, open '${path}'`,
      });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("unwritable");
    expect(result.error.reason).toBe("read-only");
    // No path belongs on this surface, and the engine's sentence can quote one.
    expect(JSON.stringify(result)).not.toContain(path);
    expect(JSON.stringify(result)).not.toContain("/home/");
  });

  it.each([
    ["invalid_hooks_scope: scope must be user, project or project-local", "invalid-scope"],
    ["invalid_hooks_request: this command takes a scope, not a path", "invalid-request"],
    ["invalid_hooks_config: hooks.Stop[0]: expected an object", "invalid-config"],
    ["hooks_config_unavailable: the listener has no trusted working directory", "unavailable"],
    ["hooks_config_unwritable: the layer did not persist", "unwritable"],
    ["something else entirely", "refused"],
  ])("classifies %s as %s", async (sentence, code) => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ success: false, scope: "project", hooks: {}, error: sentence });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("project");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe(code);
  });

  it.each([
    ["permission", "permission"],
    ["read-only", "read-only"],
    ["path", "path"],
    ["unknown", "unknown"],
  ])("reads the %s class out of an unwritable sentence", async (token, reason) => {
    const engine = createFakeEngine();
    engine.answer = () =>
      okReply({
        success: false,
        scope: "project",
        hooks: {},
        error: `hooks_config_unwritable: the project layer is not writable (${token}): detail`,
      });

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("project");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.reason).toBe(reason);
  });
});

/* ------------------------------------------------------------------------- */
/* Write                                                                     */
/* ------------------------------------------------------------------------- */

describe("hooks configuration write", () => {
  it("sends the whole layer and answers the layer the engine read back", async () => {
    const engine = createFakeEngine();
    const readBack = {
      disabled: true,
      Stop: [{ hooks: [{ type: "command", command: "printf read-back" }] }],
    };
    engine.answer = () => okReply({ success: true, scope: "project-local", hooks: readBack });

    const actions = createHooksConfig(engine.port);
    const requested: HooksLayerConfig = { disabled: false };
    const result = await actions.write("project-local", requested);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // The reply is the value, not the request: a write that echoed its input
    // would report `{disabled:false}` here and hide that the store disagreed.
    expect(result.value).toEqual(readBack);
    expect(result.value).not.toEqual(requested);

    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]?.capability).toBe(HOOKS_CONFIG_CAPABILITIES.write);
    expect(engine.calls[0]?.body).toEqual({ scope: "project-local", hooks: requested });
    expect("runtime" in (engine.calls[0] ?? {})).toBe(false);
  });

  it("round-trips a full layer with its optional fields", async () => {
    const engine = createFakeEngine(fullLayer());
    const actions = createHooksConfig(engine.port);

    const written = await actions.write("user", fullLayer() as HooksLayerConfig);

    expect(written.ok).toBe(true);
    if (!written.ok) return;

    expect(written.value).toEqual(fullLayer());
  });

  it("reads the receipt a forwarded save answers, and still requires the layer", async () => {
    // A shell's command layer removes the verdict from a successful receipt, so
    // the real save answer is the read-back layer and the echoed scope on their
    // own. Both members stay required: without them there is no proof of what
    // the store now holds.
    const engine = createFakeEngine();
    const readBack = { disabled: true };
    engine.answer = () => okReply({ scope: "user", hooks: readBack });

    const actions = createHooksConfig(engine.port);
    const result = await actions.write("user", { disabled: false });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual(readBack);
  });

  it("refuses a forwarded save receipt that carries no layer", async () => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ scope: "user" });

    const actions = createHooksConfig(engine.port);
    const result = await actions.write("user", { disabled: false });

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.stored).toBeNull();
  });

  it("refuses a forwarded save receipt that echoes another layer", async () => {
    const engine = createFakeEngine();
    engine.answer = () => okReply({ scope: "project", hooks: {} });

    const actions = createHooksConfig(engine.port);
    const result = await actions.write("user", { disabled: false });

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("malformed-reply");
    expect(result.stored).toBeNull();
  });

  it("refuses an out-of-range scope before sending", async () => {
    const engine = createFakeEngine();
    const actions = createHooksConfig(engine.port);

    const result = await actions.read("global" as never);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("invalid-scope");
    expect(engine.calls).toHaveLength(0);
  });

  it.each([
    ["an unknown event key", { PreTooluse: [] }],
    ["a matcher with no hooks", { PreToolUse: [{ matcher: "Bash" }] }],
    ["a matcher on a lifecycle event", { Stop: [{ matcher: "*", hooks: [] }] }],
    ["an unknown hook type", { Stop: [{ hooks: [{ type: "script" }] }] }],
    ["a command hook with no command", { Stop: [{ hooks: [{ type: "command" }] }] }],
    ["a prompt hook with no prompt", { Stop: [{ hooks: [{ type: "prompt" }] }] }],
    ["a negative timeout", { Stop: [{ hooks: [{ type: "command", command: "x", timeout: -1 }] }] }],
    ["a matcher that is not a string", { PreToolUse: [{ matcher: 1, hooks: [] }] }],
    [
      "duplicate matchers in one event",
      {
        PreToolUse: [
          { matcher: "Bash", hooks: [] },
          { matcher: "Bash", hooks: [] },
        ],
      },
    ],
  ])("refuses %s before sending anything", async (_label, layer) => {
    const engine = createFakeEngine();
    const actions = createHooksConfig(engine.port);

    const result = await actions.write("user", layer as HooksLayerConfig);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("invalid-input");
    expect(result.stored).toBeNull();
    expect(engine.calls).toHaveLength(0);
  });

  it("keeps the stored layer beside a refused write", async () => {
    const stored = fullLayer();
    const engine = createFakeEngine(stored);
    engine.answer = () =>
      okReply({
        success: false,
        scope: "project",
        hooks: stored,
        error: "invalid_hooks_config: hooks.Stop[0]: prompt hooks are not supported on Stop",
      });

    const actions = createHooksConfig(engine.port);
    const result = await actions.write("project", { disabled: true });

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("invalid-config");
    expect(result.stored).toEqual(stored);
  });

  it("passes a transport failure through with its client code", async () => {
    const engine = createFakeEngine();
    engine.answer = () => ({
      ok: false,
      error: { code: "NOT_CONNECTED", detail: "engine has not become ready" },
    });

    const actions = createHooksConfig(engine.port);
    const result = await actions.write("user", {});

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("command-failed");
    expect(result.error.clientCode).toBe("NOT_CONNECTED");
    expect(result.stored).toBeNull();
  });

  it("answers a port that throws instead of rejecting the caller", async () => {
    const engine = createFakeEngine();
    engine.throwNext = true;

    const actions = createHooksConfig(engine.port);
    const result = await actions.read("user");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("command-failed");
    expect(result.error.clientCode).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The surface: scope only, and saving runs nothing                          */
/* ------------------------------------------------------------------------- */

describe("hooks configuration surface", () => {
  it("sends no path anywhere in either request", async () => {
    const engine = createFakeEngine();
    const actions = createHooksConfig(engine.port);

    await actions.read("user");
    await actions.write("project", fullLayer() as HooksLayerConfig);

    expect(engine.calls).toHaveLength(2);
    for (const call of engine.calls) {
      expect(pathShapedKeys(call.body)).toEqual([]);
    }
    expect(engine.calls[0]?.body).toEqual({ scope: "user" });
    expect(engine.calls[1]?.body).toEqual({ scope: "project", hooks: fullLayer() });
  });

  it("imports types only, so no runner can be reached from this module", () => {
    const source = readFileSync(new URL("./hooks-config.ts", import.meta.url), "utf8");

    const imports = source.match(/^import .*$/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);

    for (const statement of imports) {
      // A type-only import cannot start a process: it is erased before runtime.
      expect(statement.startsWith("import type ")).toBe(true);
    }

    const specifiers = imports.map((statement) => /from "([^"]+)";$/.exec(statement)?.[1] ?? "");
    expect(new Set(specifiers)).toEqual(new Set(["./errors", "./types", "@haruyuki/protocol"]));

    // The words a runner would need, in the places they would be called from.
    expect(source).not.toMatch(/\bchild_process\b/);
    expect(source).not.toMatch(/\bspawn\s*\(/);
    expect(source).not.toMatch(/\bexec\w*\s*\(/);
    expect(source).not.toMatch(/\bprocess\./);
  });

  it("exposes the scope vocabulary and its runtime guard", () => {
    expect(HOOKS_CONFIG_SCOPES).toEqual(["user", "project", "project-local"]);
    expect(isHooksConfigScope("user")).toBe(true);
    expect(isHooksConfigScope("project-local")).toBe(true);
    expect(isHooksConfigScope("global")).toBe(false);
    expect(isHooksConfigScope(3)).toBe(false);
  });

  it("validates a caller's layer through the same walk the reply uses", () => {
    expect(readHooksLayerConfig(fullLayer())).toEqual({ ok: true, value: fullLayer() });
    expect(readHooksLayerConfig({ PreTooluse: [] })).toEqual({
      ok: false,
      field: "hooks.PreTooluse",
    });
  });
});
