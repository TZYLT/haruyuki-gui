/**
 * The embedded prompt texts, and the two commands that send them.
 *
 * The failures this suite exists to catch:
 *   - a constant that drifted from the frozen source -- a shortened body, a
 *     changed line -- while still reading like the real template;
 *   - a command that composes its own copy instead of the bundled one, so the
 *     text this test reads is not the text the reader's turn carries;
 *   - a wrapper that loses, reorders or re-spaces the description line or the
 *     request line around the template.
 *
 * The frozen sources are not in this repository, so the proof of the copies is
 * the digest recorded with each source: the test recomputes it over the
 * constants. The command cases omit the template override -- that is how a host
 * runs them -- so their assertions are about the real injection.
 */

import { describe, expect, it } from "vitest";

import { readConversationCommand } from "../conversation-command-tree.js";

import { runSkillAction, type SkillActionInput } from "./conversation-skill-actions.js";
import {
  GENERATING_MOD_ENVS_TEMPLATE,
  GENERATING_MOD_ENVS_TEMPLATE_SOURCE,
  SKILL_CREATOR_TEMPLATE,
  SKILL_CREATOR_TEMPLATE_SOURCE,
  SKILL_PROMPT_TEMPLATES,
  skillTemplateDefects,
} from "./conversation-skill-templates.js";

/** The conversation binding a command ran in. */
const TARGET = { agentId: "agent-a", conversationId: "conv-a" } as const;

/**
 * What an action input looks like before a case overrides it.
 *
 * `templates` is deliberately absent: the command layer must reach the embedded
 * constants on its own, which is the path a host takes.
 */
function input(overrides: Partial<SkillActionInput> = {}): SkillActionInput {
  return {
    path: "skill skill-creator",
    args: [],
    rawArgs: "",
    target: TARGET,
    declared: null,
    ...overrides,
  };
}

/** SHA-256 of a text's UTF-8 bytes, the form the provenance record stores. */
async function digest(text: string): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("the embedded copies are the frozen sources", () => {
  it("recomputes each recorded digest over the embedded text", async () => {
    // Red when: the constant is edited, shortened or reflowed. The recorded
    // digest is the only statement in this repository about the original bytes.
    expect(await digest(SKILL_CREATOR_TEMPLATE)).toBe(SKILL_CREATOR_TEMPLATE_SOURCE.sha256);
    expect(await digest(GENERATING_MOD_ENVS_TEMPLATE)).toBe(
      GENERATING_MOD_ENVS_TEMPLATE_SOURCE.sha256,
    );
  });

  it("records the source path, commit, license and both copyright holders", () => {
    for (const source of [SKILL_CREATOR_TEMPLATE_SOURCE, GENERATING_MOD_ENVS_TEMPLATE_SOURCE]) {
      expect(source.commit).toBe("aca46e95");
      expect(source.license).toBe("Apache-2.0");
      expect(source.attribution).toContain("TZYLT");
      expect(source.attribution).toContain("Letta authors");
      expect(source.path).toMatch(/^src\//);
    }

    expect(SKILL_CREATOR_TEMPLATE_SOURCE.path).toBe("src/agent/prompts/skill_creator_mode.md");
    expect(GENERATING_MOD_ENVS_TEMPLATE_SOURCE.path).toBe(
      "src/skills/builtin/generating-mod-envs/SKILL.md",
    );
  });

  it("keeps each source's own opening, body and ending lines", () => {
    // Red when: a copy is reassembled from memory instead of read from the file.
    expect(SKILL_CREATOR_TEMPLATE.startsWith("# Skill Creation Mode\n\n")).toBe(true);
    expect(SKILL_CREATOR_TEMPLATE).toContain(
      "The user has invoked the `/skill` command. Your task is to help them **design and create a new Skill** for this project.",
    );
    expect(SKILL_CREATOR_TEMPLATE).toContain(
      "## 3. Ask upfront clarifying questions (using AskUserQuestion)",
    );
    expect(
      SKILL_CREATOR_TEMPLATE.endsWith(
        "4. Leave the user with a ready-to-use skill that can be invoked with the `Skill` tool.\n",
      ),
    ).toBe(true);

    expect(GENERATING_MOD_ENVS_TEMPLATE.startsWith("---\nname: generating-mod-envs\n")).toBe(true);
    expect(GENERATING_MOD_ENVS_TEMPLATE).toContain("disable-model-invocation: true");
    expect(GENERATING_MOD_ENVS_TEMPLATE).toContain(
      "Use this skill to create JSON envs consumed by `/mods learn --env=<path>`",
    );
    expect(GENERATING_MOD_ENVS_TEMPLATE.endsWith("```\n")).toBe(true);
  });

  it("keeps the trailing newline the source file stores", () => {
    // Red when: a copy is trimmed, which changes the spacing the frozen client
    // produced between its template and the line it appended.
    expect(SKILL_CREATOR_TEMPLATE.endsWith("\n")).toBe(true);
    expect(GENERATING_MOD_ENVS_TEMPLATE.endsWith("\n")).toBe(true);
    expect(SKILL_CREATOR_TEMPLATE.length).toBe(5867);
    expect(GENERATING_MOD_ENVS_TEMPLATE.length).toBe(6133);
  });

  it("validates the embedded set as whole", () => {
    expect(skillTemplateDefects()).toEqual([]);
    expect(skillTemplateDefects(SKILL_PROMPT_TEMPLATES)).toEqual([]);
  });

  it("names a missing or truncated copy instead of accepting it", () => {
    // Red when: a build ships an empty slot, or a copy cut at the head, and the
    // command layer sends a prompt that pretends the instructions are there.
    expect(skillTemplateDefects({})).toEqual([
      "skill-creator-missing",
      "generating-mod-envs-missing",
    ]);
    expect(skillTemplateDefects({ skillCreator: "", generatingModEnvs: "   " })).toEqual([
      "skill-creator-missing",
      "generating-mod-envs-missing",
    ]);
    expect(skillTemplateDefects({ skillCreator: SKILL_CREATOR_TEMPLATE.slice(0, 120) })).toEqual([
      "skill-creator-incomplete",
      "generating-mod-envs-missing",
    ]);
    expect(
      skillTemplateDefects({
        generatingModEnvs: GENERATING_MOD_ENVS_TEMPLATE.replace("## Workflow", "## Work"),
      }),
    ).toEqual(["skill-creator-missing", "generating-mod-envs-incomplete"]);
  });
});

describe("the skill-creation command sends the embedded text", () => {
  it("wraps the template and the description in one reminder, verbatim", () => {
    // Red when: the composition stops using the bundled text, adds a heading of
    // its own, or moves the description line outside the wrapper.
    const outcome = runSkillAction(
      input({
        path: "skill skill-creator",
        args: ["an", "image", "editor"],
        rawArgs: "an image editor",
      }),
    );

    expect(outcome).toEqual({
      kind: "inject",
      promptKind: "skill-creator",
      target: TARGET,
      request: "an image editor",
      prompt: `<system-reminder>\n${SKILL_CREATOR_TEMPLATE}\n\nUser-provided skill description:\nan image editor\n</system-reminder>`,
    });
  });

  it("asks for the description when the bare command was typed", () => {
    const outcome = runSkillAction(input({ path: "skill skill-creator" }));

    expect(outcome).toEqual({
      kind: "inject",
      promptKind: "skill-creator",
      target: TARGET,
      request: null,
      prompt: `<system-reminder>\n${SKILL_CREATOR_TEMPLATE}\n\nThe user did not provide a description with /skill-creator. Ask what kind of skill they want to create before proceeding.\n</system-reminder>`,
    });
  });

  it("carries the confirmed ranges of the frozen template into the prompt", () => {
    // The ranges are quoted from the frozen source, not reworded: the prompt the
    // agent reads must contain the workflow steps the source states.
    const outcome = runSkillAction(
      input({ path: "skill skill-creator", args: ["a", "skill", "that", "lints"] }),
    );
    const prompt = outcome.kind === "inject" ? outcome.prompt : "";

    expect(prompt).toContain("## 1. Invoke the creating-skills Skill (if available)");
    expect(prompt).toContain("## 5. Create or update the skill files");
    expect(prompt).toContain(
      "When writing `SKILL.md`, follow the conventions used by existing skills in this repository:",
    );
    expect(prompt).toContain(
      "4. Leave the user with a ready-to-use skill that can be invoked with the `Skill` tool.",
    );
  });
});

describe("the mod environment command sends the embedded skill", () => {
  it("wraps the skill content first and the bare request in a reminder second", () => {
    const outcome = runSkillAction(input({ path: "config mods", args: ["generate-env"] }));

    expect(outcome).toEqual({
      kind: "inject",
      promptKind: "mods-generate-env",
      target: TARGET,
      request: null,
      prompt: `<skill_content name="generating-mod-envs">\n${GENERATING_MOD_ENVS_TEMPLATE}\n</skill_content>\n\n<system-reminder>\nThe user ran \`/config mods generate-env\` without arguments. Use the loaded skill's bare behavior for mod learning env generation.\n</system-reminder>`,
    });
  });

  it("keeps the request exactly as typed and carries the skill's confirmed text", () => {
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

    const prompt = outcome.kind === "inject" ? outcome.prompt : "";

    expect(
      prompt.startsWith(
        `<skill_content name="generating-mod-envs">\n${GENERATING_MOD_ENVS_TEMPLATE}\n</skill_content>`,
      ),
    ).toBe(true);
    expect(prompt).toContain(
      "The user ran `/config mods generate-env memory-citations  --model current`.",
    );
    for (const line of [
      "name: generating-mod-envs",
      "disable-model-invocation: true",
      "Use this skill to create JSON envs consumed by `/mods learn --env=<path>`",
      "- Keep requirements behavioral; put fragile implementation details in `modApiHints` only when needed.",
    ]) {
      expect(prompt).toContain(line);
    }
  });

  it("still refuses an explicit empty override by name", () => {
    // The override remains a seam for a host that renders its own copy; an empty
    // one is a build statement, not a template, and keeps the frozen refusal.
    expect(runSkillAction(input({ path: "skill skill-creator", templates: {} }))).toEqual({
      kind: "refused",
      reason: "skill-creator-template-missing",
    });
    expect(
      runSkillAction(input({ path: "config mods", args: ["generate-env"], templates: {} })),
    ).toEqual({ kind: "refused", reason: "mod-env-skill-missing" });
  });
});

describe("a typed line reaches the embedded text through the command tree", () => {
  /** The action input the submit path builds from one typed line. */
  function actionFor(text: string): SkillActionInput {
    const command = readConversationCommand(text, () => undefined);

    if (command.kind !== "command") {
      throw new Error(`expected a command reading for ${text}, got ${command.kind}`);
    }

    return input({ path: command.path, args: command.args, rawArgs: command.rawArgs });
  }

  it("composes the skill-creation prompt from the typed description", () => {
    const outcome = runSkillAction(actionFor("/skill skill-creator a skill that lints"));

    expect(outcome).toEqual({
      kind: "inject",
      promptKind: "skill-creator",
      target: TARGET,
      request: "a skill that lints",
      prompt: `<system-reminder>\n${SKILL_CREATOR_TEMPLATE}\n\nUser-provided skill description:\na skill that lints\n</system-reminder>`,
    });
  });

  it("composes the mod environment prompt from the migrated spelling", () => {
    const outcome = runSkillAction(actionFor("/mods generate-env memory-citations"));
    const prompt = outcome.kind === "inject" ? outcome.prompt : "";

    expect(outcome.kind === "inject" ? outcome.request : null).toBe("memory-citations");
    expect(prompt).toContain(
      `<skill_content name="generating-mod-envs">\n${GENERATING_MOD_ENVS_TEMPLATE}\n</skill_content>`,
    );
    expect(prompt).toContain("The user ran `/config mods generate-env memory-citations`.");
  });
});
