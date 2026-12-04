/**
 * The skill listing's projection and the two frozen prompt compositions.
 *
 * The failures this suite exists to catch:
 *   - drawing one target's declaration under another after an agent switch, or
 *     drawing a late reading for the previous conversation as the current one;
 *   - collapsing "not stated yet", "stated zero" and "no target" into one
 *     sentence, which claims a fact about an agent nobody read;
 *   - sending a skill-creation or mod-environment prompt without its template,
 *     which asks the agent to act without instructions;
 *   - dropping, trimming or re-spacing the reader's own words on the way into
 *     the template.
 *
 * The compositions are pinned against the frozen client's submit path: one
 * `<system-reminder>` around the skill-creation instructions plus the
 * description line, and one `<skill_content>` around the mod environment skill
 * plus the request line.
 */

import { describe, expect, it } from "vitest";

import { readConversationCommand } from "../conversation-command-tree.js";

import {
  runSkillAction,
  skillListOf,
  type DeclaredSkillRow,
  type SkillActionInput,
  type SkillDeclarationReading,
} from "./conversation-skill-actions.js";

const TARGET = { agentId: "agent-a", conversationId: "conv-a" } as const;
const OTHER = { agentId: "agent-b", conversationId: "conv-a" } as const;

/** A declared row with only the fields a case cares about overridden. */
function row(overrides: Partial<DeclaredSkillRow> = {}): DeclaredSkillRow {
  return {
    id: "review",
    name: "Review",
    description: "Review a change",
    source: "project",
    path: "C:/skills/review/SKILL.md",
    ...overrides,
  };
}

/** One held declaration for a target. */
function reading(overrides: Partial<SkillDeclarationReading> = {}): SkillDeclarationReading {
  return {
    target: TARGET,
    skills: [row()],
    repeated: [],
    ...overrides,
  };
}

/** The template seam a build that carries both assets would pass. */
const TEMPLATES = {
  skillCreator: "# Skill Creation Mode\n\nHelp the reader design a skill.",
  generatingModEnvs: "# generating-mod-envs\n\nBuild a mod learning env.",
} as const;

/** What one action input looks like before a case overrides it. */
function input(overrides: Partial<SkillActionInput> = {}): SkillActionInput {
  return {
    path: "skill list",
    args: [],
    rawArgs: "",
    target: TARGET,
    declared: reading(),
    templates: TEMPLATES,
    ...overrides,
  };
}

describe("the listing is a projection of the declaration, or a named absence", () => {
  it("says the page has no target before it says anything about skills", () => {
    expect(skillListOf(reading(), null)).toEqual({ kind: "no-target" });
    expect(skillListOf(null, null)).toEqual({ kind: "no-target" });
  });

  it("keeps 'not stated yet' apart from 'stated zero'", () => {
    // Red when: a runtime that is still connecting draws "no skills". The one
    // claims nothing; the other claims the runtime answered.
    expect(skillListOf(null, TARGET)).toEqual({ kind: "unstated" });
    expect(skillListOf(reading({ skills: [] }), TARGET)).toEqual({ kind: "empty", target: TARGET });
  });

  it("refuses a reading that belongs to another target instead of drawing it", () => {
    // Red when: a late frame or a previous agent's reading is shown under the
    // current one. The rows are real; they are just not this conversation's.
    const declared = reading({ target: OTHER });

    expect(skillListOf(declared, TARGET)).toEqual({ kind: "other-target", stated: OTHER });
  });

  it("refuses a reading filed under another conversation of the same agent", () => {
    const declared = reading({ target: { agentId: TARGET.agentId, conversationId: "conv-b" } });

    expect(skillListOf(declared, TARGET)).toEqual({
      kind: "other-target",
      stated: { agentId: TARGET.agentId, conversationId: "conv-b" },
    });
  });

  it("draws the declared rows in the runtime's order, nothing added", () => {
    const declared = reading({
      skills: [
        row({ id: "first", name: "First" }),
        row({ id: "second", name: "Second", source: "bundled", path: null }),
      ],
      repeated: ["second"],
    });

    expect(skillListOf(declared, TARGET)).toEqual({
      kind: "rows",
      target: TARGET,
      rows: declared.skills,
      repeated: ["second"],
    });
  });

  it("draws no row of a hidden skill, because the runtime did not state one", () => {
    // Red when: the page starts scanning a skills directory of its own to fill
    // the list. A skill the runtime withheld from the model is not a skill this
    // page may claim the agent has.
    const declared = reading({ skills: [row({ id: "visible" })] });

    const list = skillListOf(declared, TARGET);

    expect(list.kind === "rows" ? list.rows.map((entry) => entry.id) : []).toEqual(["visible"]);
  });

  it("draws the new agent's reading after a switch", () => {
    const afterSwitch = reading({ target: OTHER, skills: [row({ id: "other-skill" })] });

    expect(skillListOf(afterSwitch, OTHER)).toEqual({
      kind: "rows",
      target: OTHER,
      rows: afterSwitch.skills,
      repeated: [],
    });
    // The previous reading must not leak into the new target.
    expect(skillListOf(reading(), OTHER)).toEqual({ kind: "other-target", stated: TARGET });
  });
});

describe("the skill-creation injection is the frozen composition", () => {
  it("wraps the template and the description in one reminder", () => {
    // Red when: the template arrives unwrapped, the description arrives outside
    // the reminder, or the wrapper text drifts from the frozen client's.
    const outcome = runSkillAction(
      input({ path: "skill skill-creator", args: ["a", "skill", "that", "lints"] }),
    );

    expect(outcome).toEqual({
      kind: "inject",
      promptKind: "skill-creator",
      target: TARGET,
      request: "a skill that lints",
      prompt: `<system-reminder>\n${TEMPLATES.skillCreator}\n\nUser-provided skill description:\na skill that lints\n</system-reminder>`,
    });
  });

  it("asks for the description when the bare command was typed", () => {
    // Red when: the bare command sends an empty request or invents a
    // description. The frozen client asked the agent to ask the reader.
    const outcome = runSkillAction(input({ path: "skill skill-creator" }));

    expect(outcome).toEqual({
      kind: "inject",
      promptKind: "skill-creator",
      target: TARGET,
      request: null,
      prompt: `<system-reminder>\n${TEMPLATES.skillCreator}\n\nThe user did not provide a description with /skill-creator. Ask what kind of skill they want to create before proceeding.\n</system-reminder>`,
    });
  });

  it("rejoins the reader's words with single spaces, as the frozen client did", () => {
    // The tree splits arguments on whitespace; the frozen client rejoined the
    // tokens, so keystroke spacing never reaches the agent.
    const outcome = runSkillAction(
      input({
        path: "skill skill-creator",
        args: ["an", "image", "editor"],
        rawArgs: "an    image\teditor",
      }),
    );

    expect(outcome.kind === "inject" ? outcome.request : null).toBe("an image editor");
  });

  it("passes a description in another script through verbatim", () => {
    // Red when: the composition normalizes, transliterates or drops non-Latin
    // text. The reader's words are the request; only spacing is normalized.
    const outcome = runSkillAction(
      input({ path: "skill skill-creator", args: ["一个", "检查", "技能"] }),
    );

    expect(outcome.kind === "inject" ? outcome.request : null).toBe("一个 检查 技能");
    expect(outcome.kind === "inject" ? outcome.prompt : "").toContain("一个 检查 技能");
  });

  it("keeps a dollar sign in the reader's words", () => {
    // Red when: the composition is built with a string replacement that reads
    // `$&` as a capture reference and rewrites the text.
    const outcome = runSkillAction(
      input({ path: "skill skill-creator", args: ["cost", "$&", "editor"] }),
    );

    expect(outcome.kind === "inject" ? outcome.prompt : "").toContain("cost $& editor");
  });

  it("refuses, by name, when this build carries no skill-creation template", () => {
    // Red when: an empty prompt is sent as if it were the frozen request.
    expect(runSkillAction(input({ path: "skill skill-creator", templates: {} }))).toEqual({
      kind: "refused",
      reason: "skill-creator-template-missing",
    });
    expect(
      runSkillAction(input({ path: "skill skill-creator", templates: { skillCreator: "" } })),
    ).toEqual({ kind: "refused", reason: "skill-creator-template-missing" });
  });

  it("does not trim the host's template", () => {
    const outcome = runSkillAction(
      input({ path: "skill skill-creator", templates: { skillCreator: "  T\n" } }),
    );

    expect(outcome.kind === "inject" ? outcome.prompt : "").toContain("<system-reminder>\n  T\n");
  });

  it("refuses when the page cannot name the target", () => {
    // Red when: the prompt is sent into "whatever conversation is open". The
    // frozen client always sent it to the agent the command belonged to.
    expect(runSkillAction(input({ path: "skill skill-creator", target: null }))).toEqual({
      kind: "refused",
      reason: "no-target",
    });
  });
});

describe("the mod environment injection is the frozen composition", () => {
  it("wraps the rendered skill first and the request in a reminder second", () => {
    const outcome = runSkillAction(input({ path: "config mods", args: ["generate-env"] }));

    expect(outcome).toEqual({
      kind: "inject",
      promptKind: "mods-generate-env",
      target: TARGET,
      request: null,
      prompt: `<skill_content name="generating-mod-envs">\n${TEMPLATES.generatingModEnvs}\n</skill_content>\n\n<system-reminder>\nThe user ran \`/config mods generate-env\` without arguments. Use the loaded skill's bare behavior for mod learning env generation.\n</system-reminder>`,
    });
  });

  it("keeps the request exactly as typed after the subcommand", () => {
    // Red when: the request is rebuilt from split arguments, which loses the
    // spacing of a path or a sentence. The frozen client sliced the line.
    const outcome = runSkillAction(
      input({
        path: "config mods",
        args: ["generate-env", "memory-citations", "--model", "current"],
        rawArgs: "generate-env memory-citations  --model current",
      }),
    );

    expect(outcome.kind === "inject" ? outcome.request : null).toBe(
      "memory-citations  --model current",
    );
    expect(outcome.kind === "inject" ? outcome.prompt : "").toContain(
      "The user ran `/config mods generate-env memory-citations  --model current`.",
    );
    expect(outcome.kind === "inject" ? outcome.prompt : "").toContain(
      "Use the loaded skill to help them generate, review, validate, or improve a mod learning env JSON.",
    );
  });

  it("refuses, by name, when this build cannot read the mod environment skill", () => {
    // Red when: a `<skill_content>` wrapper with nothing inside is sent, which
    // tells the agent to use a skill it was never given.
    expect(
      runSkillAction(input({ path: "config mods", args: ["generate-env"], templates: {} })),
    ).toEqual({ kind: "refused", reason: "mod-env-skill-missing" });
    expect(
      runSkillAction(
        input({ path: "config mods", args: ["generate-env"], templates: { skillCreator: "x" } }),
      ),
    ).toEqual({ kind: "refused", reason: "mod-env-skill-missing" });
  });

  it("refuses mod learning as a local command-line pipeline", () => {
    // Red when: the action pretends a learning run started. There is no wire
    // command for it and this build has no local launcher, so the only honest
    // answer is the reason.
    expect(runSkillAction(input({ path: "config mods", args: ["learn"] }))).toEqual({
      kind: "refused",
      reason: "mods-learn-local-only",
    });
    expect(
      runSkillAction(
        input({
          path: "config mods",
          args: ["learn", "memory-citations", "--model", "auto"],
          rawArgs: "learn memory-citations --model auto",
        }),
      ),
    ).toEqual({ kind: "refused", reason: "mods-learn-local-only" });
  });
});

describe("dispatch stays inside its own paths", () => {
  it("answers both spellings of the listing", () => {
    for (const path of ["skill", "skill list"]) {
      expect(runSkillAction(input({ path }))).toEqual({
        kind: "list",
        list: {
          kind: "rows",
          target: TARGET,
          rows: reading().skills,
          repeated: [],
        },
      });
    }
  });

  it("requires one of the two mod subcommands", () => {
    expect(runSkillAction(input({ path: "config mods" }))).toEqual({
      kind: "refused",
      reason: "mods-subcommand-required",
    });
    expect(runSkillAction(input({ path: "config mods", args: ["unknown"] }))).toEqual({
      kind: "refused",
      reason: "mods-unknown-subcommand",
    });
  });

  it("hands a path it does not own back to the caller", () => {
    expect(runSkillAction(input({ path: "reload" }))).toEqual({ kind: "none" });
    expect(runSkillAction(input({ path: "config experiments" }))).toEqual({ kind: "none" });
  });

  it("carries the target it was given, not the reading's target", () => {
    // Red when: the injection is addressed by the declaration instead of the
    // conversation the reader was in.
    const outcome = runSkillAction(
      input({ path: "skill skill-creator", declared: reading({ target: OTHER }) }),
    );

    expect(outcome.kind === "inject" ? outcome.target : null).toEqual(TARGET);
  });
});

describe("the command tree's readings are the inputs this module expects", () => {
  /** The action input the submit path would build from one typed line. */
  function actionFor(text: string, target: SkillActionInput["target"] = TARGET): SkillActionInput {
    const command = readConversationCommand(text, () => undefined);

    if (command.kind !== "command") {
      throw new Error(`expected a command reading for ${text}, got ${command.kind}`);
    }

    return input({
      path: command.path,
      args: command.args,
      rawArgs: command.rawArgs,
      target,
    });
  }

  it("routes both listing spellings to the listing", () => {
    // Red when: the canonical path or the migrated spelling changes shape and
    // the action silently stops matching either.
    for (const typed of ["/skill", "/skill list", "/skills"]) {
      expect(runSkillAction(actionFor(typed)).kind, typed).toBe("list");
    }
  });

  it("routes the skill-creation path and keeps the description", () => {
    const outcome = runSkillAction(actionFor("/skill skill-creator a skill that lints"));

    expect(outcome).toEqual({
      kind: "inject",
      promptKind: "skill-creator",
      target: TARGET,
      request: "a skill that lints",
      prompt: `<system-reminder>\n${TEMPLATES.skillCreator}\n\nUser-provided skill description:\na skill that lints\n</system-reminder>`,
    });
  });

  it("routes the migrated mod command to the canonical mod path", () => {
    // `/mods generate-env` is a moved spelling; the tree rewrites it to the
    // canonical path, and the action must not see the retired word.
    const outcome = runSkillAction(actionFor("/mods generate-env memory-citations"));

    expect(outcome.kind).toBe("inject");
    expect(outcome.kind === "inject" ? outcome.request : null).toBe("memory-citations");
    expect(outcome.kind === "inject" ? outcome.prompt : "").toContain(
      "The user ran `/config mods generate-env memory-citations`.",
    );
  });

  it("routes the bare mod word to the subcommand question", () => {
    expect(runSkillAction(actionFor("/config mods"))).toEqual({
      kind: "refused",
      reason: "mods-subcommand-required",
    });
  });

  it("routes mod learning to its refusal without pretending it ran", () => {
    expect(runSkillAction(actionFor("/config mods learn"))).toEqual({
      kind: "refused",
      reason: "mods-learn-local-only",
    });
  });
});
