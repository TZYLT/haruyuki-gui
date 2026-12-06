// @vitest-environment node
/**
 * The hooks editor's serialiser, tested without React.
 *
 * The one property these cases exist for is the stored shape's optional fields.
 * `timeout`, `quiet` and `model` are omitted when the reader leaves them empty,
 * and `quiet: false` is omitted because it means the same thing as an absent key
 * to the engine. An editor that wrote `timeout: undefined` instead would answer a
 * value whose JSON differs from the layer it read, so `hooksDraftChanged` would
 * report a change nobody made and the save control would never go quiet.
 *
 * `toStrictEqual` is deliberate: it is the only matcher that fails on a present
 * key whose value is `undefined`, which is the exact difference being pinned.
 */

import { describe, expect, it } from "vitest";

import {
  hookItemOfDraft,
  hooksConfigOfDraft,
  hooksDraftChanged,
  hooksDraftOfConfig,
  hooksReducer,
  initialHooksState,
  type HooksHookDraft,
  type HooksLayerConfig,
} from "./hooks-state.js";

/** One command hook draft with every field stated. */
function commandDraft(overrides: Partial<Extract<HooksHookDraft, { type: "command" }>> = {}) {
  const draft: Extract<HooksHookDraft, { type: "command" }> = {
    id: "hook-item-0",
    type: "command",
    command: "printf done",
    timeoutText: "",
    quiet: false,
    ...overrides,
  };

  return draft;
}

/** One prompt hook draft with every field stated. */
function promptDraft(overrides: Partial<Extract<HooksHookDraft, { type: "prompt" }>> = {}) {
  const draft: Extract<HooksHookDraft, { type: "prompt" }> = {
    id: "hook-item-0",
    type: "prompt",
    prompt: "Summarise $ARGUMENTS",
    model: "",
    timeoutText: "",
    quiet: false,
    ...overrides,
  };

  return draft;
}

describe("hookItemOfDraft", () => {
  it("writes only the required fields when the optionals are empty", () => {
    expect(hookItemOfDraft(commandDraft())).toStrictEqual({
      type: "command",
      command: "printf done",
    });
    expect(hookItemOfDraft(promptDraft())).toStrictEqual({
      type: "prompt",
      prompt: "Summarise $ARGUMENTS",
    });
  });

  it("writes every optional field the reader filled in, trimmed", () => {
    expect(
      hookItemOfDraft(
        commandDraft({ command: "  printf done  ", timeoutText: " 250 ", quiet: true }),
      ),
    ).toStrictEqual({ type: "command", command: "printf done", timeout: 250, quiet: true });

    expect(
      hookItemOfDraft(
        promptDraft({ prompt: "  Summarise  ", model: " synthetic-model ", timeoutText: "250" }),
      ),
    ).toStrictEqual({
      type: "prompt",
      prompt: "Summarise",
      model: "synthetic-model",
      timeout: 250,
    });
  });

  it("keeps `quiet: false` out of the stored shape rather than storing a false key", () => {
    const stored = hookItemOfDraft(commandDraft({ quiet: false }));

    expect(stored).toStrictEqual({ type: "command", command: "printf done" });
    expect("quiet" in stored).toBe(false);
  });

  it("treats a timeout that is not a positive integer as absent", () => {
    for (const timeoutText of ["", "   ", "0", "-1", "2.5", "soon"]) {
      const stored = hookItemOfDraft(commandDraft({ timeoutText }));

      expect(stored).toStrictEqual({ type: "command", command: "printf done" });
      expect("timeout" in stored).toBe(false);
    }
  });

  it("drops a model that is only whitespace, keeping the prompt hook's other fields", () => {
    const stored = hookItemOfDraft(promptDraft({ model: "   ", timeoutText: "500", quiet: true }));

    expect(stored).toStrictEqual({
      type: "prompt",
      prompt: "Summarise $ARGUMENTS",
      timeout: 500,
      quiet: true,
    });
    expect("model" in stored).toBe(false);
  });
});

describe("hooksConfigOfDraft", () => {
  it("groups rows back into the stored layer and leaves empty events out", () => {
    const config = hooksConfigOfDraft({
      disabled: false,
      entries: [
        {
          id: "entry-0",
          event: "PreToolUse",
          matcher: "Bash",
          hooks: [commandDraft({ timeoutText: "250" })],
        },
        { id: "entry-1", event: "Stop", matcher: "", hooks: [promptDraft()] },
      ],
    });

    expect(config).toStrictEqual({
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [{ type: "command", command: "printf done", timeout: 250 }],
        },
      ],
      Stop: [{ hooks: [{ type: "prompt", prompt: "Summarise $ARGUMENTS" }] }],
    });
  });

  it("serialises a layer it just read back to the same JSON", () => {
    const stored: HooksLayerConfig = {
      PreToolUse: [
        {
          matcher: "*",
          hooks: [{ type: "command", command: "echo old", timeout: 250, quiet: true }],
        },
      ],
      Stop: [{ hooks: [{ type: "prompt", prompt: "Summarise", model: "fast" }] }],
    };

    expect(hooksConfigOfDraft(hooksDraftOfConfig(stored))).toStrictEqual(stored);
  });
});

describe("hooksDraftChanged", () => {
  it("reports no change for a draft that only reproduces the baseline", () => {
    const baseline: HooksLayerConfig = {
      Stop: [{ hooks: [{ type: "prompt", prompt: "Summarise", model: "fast", quiet: true }] }],
    };
    const state = hooksReducer(initialHooksState("user"), {
      type: "read-settle",
      outcome: { ok: true, value: baseline },
    });

    expect(hooksDraftChanged(state)).toBe(false);
  });

  it("reports a change once a hook's optional field is filled in", () => {
    const baseline: HooksLayerConfig = {
      Stop: [{ hooks: [{ type: "command", command: "echo old" }] }],
    };
    const read = hooksReducer(initialHooksState("user"), {
      type: "read-settle",
      outcome: { ok: true, value: baseline },
    });

    const edited = hooksReducer(read, {
      type: "draft",
      draft: {
        disabled: false,
        entries: read.draft.entries.map((entry) => ({
          ...entry,
          hooks: entry.hooks.map((hook) => ({ ...hook, timeoutText: "250" })),
        })),
      },
    });

    expect(hooksDraftChanged(edited)).toBe(true);
  });
});
