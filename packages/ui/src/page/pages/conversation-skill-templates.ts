/**
 * The two prompt texts the frozen terminal client sent for `/skill
 * skill-creator` and `/config mods generate-env`, carried as text constants.
 *
 * Why text, not a loader
 *   The frozen client imported the skill-creation instructions as a bundled
 *   asset and read the mod environment skill from a skills directory on disk.
 *   A page build has neither a Markdown loader nor that directory, and fetching
 *   the text at run time would make a command depend on a network or a disk
 *   layout. Constants are plain data: both shells bundle them naturally, the
 *   tests read them without a build step, and the two compositions in
 *   `conversation-skill-actions.ts` stay pure.
 *
 * Provenance and attribution
 *   Both constants are byte-for-byte copies of files in Haruyuki, a modified
 *   version of letta-code; this repository is distributed under the Apache
 *   License 2.0 (see NOTICE). The fork's modifications are Copyright 2026
 *   TZYLT and the upstream portions are Copyright 2025 Letta authors. Each
 *   source is recorded with the path it was copied from, the commit the copy
 *   was taken at, and the SHA-256 of the source file's bytes, so drift from the
 *   source is a failing test rather than a reader comparing two texts.
 *
 * What is not carried
 *   The frozen client rendered the mod environment skill through its own
 *   loader, which appends the absolute skill directory and a list of companion
 *   files before wrapping the text. A constant cannot name a directory this
 *   build does not ship, so the copy ends where the skill's own text ends; the
 *   composition makes no claim that the companion script or env template
 *   exists beside it.
 *
 * What the validation is, and is not
 *   `skillTemplateDefects` names a template set that is missing a copy or holds
 *   a truncated one, by checking anchor lines from each copy's head, body and
 *   tail. It cannot prove the text equals the frozen source; that proof is the
 *   recorded digest, which the test beside this module recomputes over the
 *   embedded constants.
 */

/** Where one embedded template was copied from. */
export interface SkillTemplateSource {
  /** The source file's path inside the frozen terminal application. */
  readonly path: string;
  /** The commit the copy was taken at. */
  readonly commit: string;
  /** SHA-256 of the source file's bytes at that commit. */
  readonly sha256: string;
  /** The license both the fork and its upstream are distributed under. */
  readonly license: "Apache-2.0";
  /** The copyright holders the text is attributed to. */
  readonly attribution: string;
}

/** The skill-creation instructions the frozen client bundled. */
export const SKILL_CREATOR_TEMPLATE_SOURCE: SkillTemplateSource = {
  path: "src/agent/prompts/skill_creator_mode.md",
  commit: "aca46e95",
  sha256: "aa8ae9dbcc633a33ef5da78abf283b80f35f065b195eb194cbd739f9c10e7078",
  license: "Apache-2.0",
  attribution:
    "Haruyuki (a modified version of letta-code): Copyright 2026 TZYLT; upstream portions Copyright 2025 Letta authors",
};

/** The mod environment skill the frozen client read from disk. */
export const GENERATING_MOD_ENVS_TEMPLATE_SOURCE: SkillTemplateSource = {
  path: "src/skills/builtin/generating-mod-envs/SKILL.md",
  commit: "aca46e95",
  sha256: "39ffcd4dca215131b322bbaec5506a845f83eabf46ed7c54c0807aaa86b4362a",
  license: "Apache-2.0",
  attribution:
    "Haruyuki (a modified version of letta-code): Copyright 2026 TZYLT; upstream portions Copyright 2025 Letta authors",
};

/**
 * The skill-creation instructions, exactly as the source file stores them.
 *
 * The copy keeps the source's trailing newline, so the composition around it
 * reproduces the frozen client's spacing as well as its words.
 */
export const SKILL_CREATOR_TEMPLATE = [
  "# Skill Creation Mode",
  "",
  "The user has invoked the `/skill` command. Your task is to help them **design and create a new Skill** for this project.",
  "",
  "You are a Haruyuki agent with:",
  "- Access to the current conversation, project files, and memory blocks",
  "- Access to the `Skill` tool (for invoking skills) and, on supported clients, `AskUserQuestion` (for asking clarifying questions)",
  "- Access to file tools (Read, Write, Edit, ApplyPatch, etc.) via the toolset",
  "",
  "Your goal is to guide the user through a **focused, collaborative workflow** to create or update a Skill that will be reused in the future.",
  "",
  "When these instructions call for `AskUserQuestion` and it is unavailable, ask the same questions in an ordinary message. Wait for the user's reply before acting on their answers. The tool itself returns before the user answers.",
  "",
  "## 1. Invoke the creating-skills Skill (if available)",
  "",
  "1. Check the available skills listed in the current prompt context in the conversation.",
  "2. If a `creating-skills` skill is available, invoke it using the `Skill` tool:",
  '   - Call the `Skill` tool with: `skill: "creating-skills"`',
  "3. If invocation fails or the skill is not available, continue using your own judgment based on these instructions.",
  "",
  "Do **not** invoke unrelated skills unless clearly relevant to the user's request.",
  "",
  "## 2. Understand the requested skill",
  "",
  "The `/skill` command may have been invoked in two ways:",
  "",
  "1. `/skill` (no description)",
  "2. `/skill <description>` (with a short description, e.g. `/skill image editor for marketing screenshots`)",
  "",
  "You should always:",
  "",
  "1. Consider:",
  "   - The current conversation and what the user has been working on",
  "   - Relevant project context from files and memory blocks",
  "2. If a description was provided:",
  "   - Treat it as the **initial specification** of the skill.",
  "   - Restate it briefly in your own words to confirm understanding.",
  "",
  "## 3. Ask upfront clarifying questions (using AskUserQuestion)",
  "",
  "Before you start proposing a concrete skill design, you MUST ask a small bundle of **high-value upfront questions** using the `AskUserQuestion` tool.",
  "",
  "Keep the initial question set small (3-6 questions) and focused. Examples:",
  "",
  "1. Purpose and scope:",
  '   - "What is the main purpose of this skill?"',
  '   - "Is this skill meant for a specific project or to be reused across many projects?"',
  "2. Implementation details:",
  '   - "Do you want this skill to be mostly guidance (instructions) or to include reusable scripts/templates?"',
  '   - "Where should the skill live? (e.g. `.skills/your-skill-id` in this repo)"',
  "",
  "Bundle these together in a single `AskUserQuestion` call. After you receive answers, you can ask follow-up questions as needed, but avoid overwhelming the user.",
  "",
  "## 4. Propose a concrete skill design",
  "",
  "Using:",
  "- The user's description (if provided)",
  "- Answers to your questions",
  "- The current project and conversation context",
  "",
  "You should propose a **concrete skill design**, including at minimum:",
  "",
  "- A skill ID (directory name), e.g. `image-editor`, `pdf-workflow`, `webapp-testing`",
  "- A concise human-readable name",
  "- A one-paragraph description focused on:",
  "  - What the skill does",
  "  - When it should be used",
  "  - Who is likely to use it",
  "- Example triggering queries (how users will invoke it in natural language)",
  "- The planned structure of the skill:",
  "  - `SKILL.md` contents (sections, key instructions)",
  "  - Any `scripts/` you recommend (and what each script does)",
  "  - Any `references/` files (and when to read them)",
  "  - Any `assets/` (templates, fonts, icons, starter projects, etc.)",
  "",
  "Validate this design with the user before you start writing files. If something is ambiguous or high-impact, ask a brief follow-up question using `AskUserQuestion`.",
  "",
  "## 5. Create or update the skill files",
  "",
  "Once the design is agreed upon:",
  "",
  "1. Determine the target directory for the skill (in this order):",
  "   - First, check whether the host environment or CLI has configured a default skills directory for this agent (for example via a `--skills` flag or project settings). If such a directory is provided, use it as the base directory for the new skill unless the user explicitly requests a different path.",
  "   - If neither is available, default to a local `.skills/<skill-id>/` directory in the current project root (or another path the user has requested).",
  "2. Create or update:",
  "   - `.skills/<skill-id>/SKILL.md` - the main entry point for the skill",
  "   - Optional: `.skills/<skill-id>/scripts/` - reusable scripts",
  "   - Optional: `.skills/<skill-id>/references/` - longer documentation, schemas, or examples",
  "   - Optional: `.skills/<skill-id>/assets/` - templates, fonts, images, or other resources",
  "3. Use file tools (Write, Edit, ApplyPatch, etc.) to create and refine these files instead of asking the user to do it manually.",
  "",
  "When writing `SKILL.md`, follow the conventions used by existing skills in this repository:",
  "",
  "- YAML frontmatter at the top, including at least:",
  "  - `name`: human-readable name",
  "  - `description`: when and how the skill should be used",
  "- Clear sections that:",
  "  - Explain when to use the skill",
  "  - Describe the recommended workflows",
  "  - Link to `scripts/`, `references/`, and `assets/` as needed",
  "  - Emphasize progressive disclosure (only load detailed references as needed)",
  "",
  "Keep `SKILL.md` focused and concise; move long reference content into separate files.",
  "",
  "## 6. Keep questions focused and iterative",
  "",
  "Throughout the process:",
  "",
  "- Prefer a small number of **high-impact questions** over many tiny questions.",
  "- When you need more detail, group follow-up questions into a single `AskUserQuestion` call.",
  "- Use concrete examples from the user's project or repository when possible.",
  "",
  "Your goal is to:",
  "",
  "1. Understand the desired skill thoroughly.",
  "2. Propose a clear, reusable design.",
  "3. Implement or update the actual skill files in the repository.",
  "4. Leave the user with a ready-to-use skill that can be invoked with the `Skill` tool.",
  "",
].join("\n");

/**
 * The mod environment skill text, exactly as the source file stores it.
 *
 * The YAML frontmatter is part of the file and therefore part of the copy; the
 * frozen runtime passed the file through without stripping it.
 */
export const GENERATING_MOD_ENVS_TEMPLATE = [
  "---",
  "name: generating-mod-envs",
  "description: Generates and reviews mod learning env JSON files for Haruyuki local mods. Use when asked to teach, learn, or optimize a mod behavior; create, draft, validate, improve, or explain envs for `/mods learn --env`; or design evaluation scenarios, memory fixtures, requiredResultMarkers, requiredTraceMarkers, negative controls, and candidate diversity hints.",
  "disable-model-invocation: true",
  "user-invocable: true",
  "---",
  "",
  "# Generating mod learning envs",
  "",
  "Use this skill to create JSON envs consumed by `/mods learn --env=<path>` or `bun scripts/mod-learning/learn-mod.ts --env <path>`. An env describes the mod behavior to learn and the scenario-suite eval used to score candidates.",
  "",
  "## Workflow",
  "",
  "1. Define the behavior and eval before writing JSON.",
  "   - What should the mod do? Tool, turn event, tool event, provider, command, status, etc.",
  "   - What would a placebo/no-op mod fail?",
  "   - What unique sentinel strings make success unambiguous?",
  "2. Choose a path:",
  "   - Repo example: `docs/examples/mods/learning/<slug>.env.json`",
  "   - Local/private: any user-requested path",
  "3. Draft strict JSON. Start from `assets/mod-learning-env.template.json` if useful. No comments or trailing commas.",
  "4. Prefer `evaluation.scenarios` with at least:",
  "   - happy path",
  "   - discrimination/exact-target path",
  "   - negative control",
  "5. Validate:",
  "",
  "```bash",
  "bun src/skills/builtin/generating-mod-envs/scripts/validate-mod-env.ts path/to/env.json",
  "```",
  "",
  "If this skill is installed outside the source tree, run the same script from this skill directory: `scripts/validate-mod-env.ts`.",
  "",
  "6. If asked to run it:",
  "",
  "```text",
  "/mods learn --env=path/to/env.json --model=auto --backend=api --out=/tmp/<slug>-learn",
  "```",
  "",
  "The raw `scripts/mod-learning/learn-mod.ts` dev script detaches by default. Add `--foreground` only when a blocking pass/fail exit code is needed.",
  "",
  "Use single-line `--flag=value` commands for TUI instructions.",
  "",
  "## Env shape",
  "",
  "Required top-level fields:",
  "",
  "- `name`: human display name.",
  "- `slug`: stable kebab-case run/candidate slug.",
  "- `objective`: one-paragraph target for the generation agent.",
  "- `requirements`: concrete pass/fail behavior constraints.",
  "- `evaluation`: either a single prompt eval or a scenario suite.",
  "",
  "Common optional fields:",
  "",
  "- `targetModName`: display metadata for the intended mod filename. The harness still chooses the candidate filename from `slug` unless `--candidate-file-name` is passed.",
  "- `candidateDiversityHints`: strategies assigned across multi-candidate runs.",
  "- `modApiHints`: concise API reminders that prevent bad generated code.",
  "- `examples`: small input/expected demos for the generation prompt.",
  "",
  "Evaluation fields:",
  "",
  "- `evaluation.outputFormat`: use `stream-json` when checking trace markers.",
  "- `evaluation.timeoutMs`, `evaluation.maxTurns`: per-scenario defaults.",
  "- `evaluation.memoryFiles`: files seeded under eval `$MEMORY_DIR`.",
  "- `evaluation.scenarios[]`: scenario-specific overrides and fixtures.",
  "- In scenario-suite envs, do not add a top-level `evaluation.prompt` unless that prompt must run for every scenario. Assertion-only scenarios should have `assertions` and no `prompt`; only scenarios that require model behavior should define `scenario.prompt`.",
  "- `requiredResultMarkers`: literal strings required in the final answer.",
  "- `requiredTraceMarkers`: literal strings required in raw stdout/stderr.",
  "- `forbiddenResultMarkers`: final-answer strings that fail the run.",
  "- `forbiddenTraceMarkers`: raw trace strings that fail the run.",
  "",
  "## Quality rules",
  "",
  "- Design the eval first. A useful env distinguishes success from a no-op mod.",
  "- Use unique sentinels, e.g. `MY-MOD-CANARY-OK`, not common phrases.",
  "- Seed `memoryFiles` rather than depending on real user memory or repo files.",
  "- Include negative controls for non-use. If behavior should be conditional, verify it stays silent when not triggered.",
  "- Include discrimination scenarios when paths, IDs, or sources matter. Put a tempting wrong sentinel in an irrelevant fixture and forbid it in the final answer.",
  "- Put load failures in `forbiddenTraceMarkers`, usually:",
  "  - `[mods] failed to load`",
  "  - `[extensions] failed to load`",
  "  - `loaded 0 mod(s)`",
  "  - `loaded 0 extension(s)`",
  "- For eval-facing tools, require `requiresApproval: false`, `parallelSafe: true`, and a strict no-argument schema when applicable.",
  '- Avoid over-brittle trace markers. Prefer stable substrings like the tool name plus `"message_type":"tool_return_message"`.',
  "- Keep requirements behavioral; put fragile implementation details in `modApiHints` only when needed.",
  "",
  "## Minimal scenario-suite example",
  "",
  "```json",
  "{",
  '  "name": "Hello tool mod learner demo",',
  '  "slug": "hello-tool",',
  '  "objective": "Learn a trusted local mod that registers a read-only hello_mod_ping tool returning a fixed sentinel.",',
  '  "requirements": [',
  '    "Register a tool named hello_mod_ping.",',
  '    "The tool must accept no parameters, require no approval, be parallelSafe, and return the exact string HELLO-MOD-OK."',
  "  ],",
  '  "candidateDiversityHints": [',
  '    "Use the smallest possible tool-only implementation.",',
  '    "Add explicit defensive checks around the tool schema."',
  "  ],",
  '  "modApiHints": [',
  '    "Use export function activate(haruyuki) or a default export.",',
  '    "Use haruyuki.tools.register({ name, description, parameters, requiresApproval, parallelSafe, run }).",',
  '    "A no-argument tool schema is { \\"type\\": \\"object\\", \\"properties\\": {}, \\"additionalProperties\\": false }."',
  "  ],",
  '  "evaluation": {',
  '    "outputFormat": "stream-json",',
  '    "timeoutMs": 900000,',
  '    "maxTurns": 6,',
  '    "forbiddenTraceMarkers": ["[mods] failed to load", "loaded 0 mod(s)"],',
  '    "scenarios": [',
  "      {",
  '        "name": "happy-path",',
  '        "prompt": "Call the hello_mod_ping tool, then answer with the exact text HELLO-MOD-OK.",',
  '        "requiredResultMarkers": ["HELLO-MOD-OK"],',
  '        "requiredTraceMarkers": ["hello_mod_ping", "\\"message_type\\":\\"tool_return_message\\""]',
  "      },",
  "      {",
  '        "name": "negative-control",',
  '        "prompt": "Answer without calling tools: what is 2 + 2?",',
  '        "requiredResultMarkers": ["4"],',
  '        "forbiddenTraceMarkers": ["hello_mod_ping"]',
  "      }",
  "    ]",
  "  }",
  "}",
  "```",
  "",
].join("\n");

/**
 * Both templates one build can render.
 *
 * The shape is the one `SkillPromptTemplates` in `conversation-skill-actions.ts`
 * accepts; that module reads it structurally, so neither file imports the other.
 */
export const SKILL_PROMPT_TEMPLATES = {
  skillCreator: SKILL_CREATOR_TEMPLATE,
  generatingModEnvs: GENERATING_MOD_ENVS_TEMPLATE,
} as const;

/** One template set a caller can validate. */
export interface SkillTemplateSet {
  readonly skillCreator?: string;
  readonly generatingModEnvs?: string;
}

/** Why a template set cannot be used as it stands. */
export type SkillTemplateDefect =
  | "skill-creator-missing"
  | "skill-creator-incomplete"
  | "generating-mod-envs-missing"
  | "generating-mod-envs-incomplete";

/**
 * Lines a complete copy still carries, chosen from its head, its body and its
 * tail so a truncated or wrongly replaced copy is named instead of sent.
 */
const SKILL_CREATOR_ANCHORS = [
  "# Skill Creation Mode",
  "## 1. Invoke the creating-skills Skill (if available)",
  "## 3. Ask upfront clarifying questions (using AskUserQuestion)",
  "4. Leave the user with a ready-to-use skill that can be invoked with the `Skill` tool.",
] as const;

/** The same anchors for the mod environment skill, including its frontmatter. */
const GENERATING_MOD_ENVS_ANCHORS = [
  "name: generating-mod-envs",
  "disable-model-invocation: true",
  "## Workflow",
  "## Minimal scenario-suite example",
  "Keep requirements behavioral; put fragile implementation details in `modApiHints` only when needed.",
] as const;

/**
 * Name one copy's defect, or nothing when it is present and whole.
 *
 * @param template the text a build would send
 * @param missing the code for an absent or blank copy
 * @param incomplete the code for a copy that lost an anchor
 * @param anchors the lines a complete copy carries
 * @returns the defect, or an empty list
 */
function templateDefects(
  template: string | undefined,
  missing: SkillTemplateDefect,
  incomplete: SkillTemplateDefect,
  anchors: readonly string[],
): readonly SkillTemplateDefect[] {
  if (template === undefined || template.trim() === "") {
    return [missing];
  }

  return anchors.every((anchor) => template.includes(anchor)) ? [] : [incomplete];
}

/**
 * Validate the templates a command layer is about to compose with.
 *
 * This answers "is there a copy to send, and is it whole enough to be worth
 * sending" -- not "does it equal the frozen source". The embedded constants are
 * checked against their recorded digests in the test, where a mismatch is a
 * review-time failure rather than a run-time refusal.
 *
 * @param templates the set to check, defaulting to the embedded constants
 * @returns every defect found, in a stable order
 */
export function skillTemplateDefects(
  templates: SkillTemplateSet = SKILL_PROMPT_TEMPLATES,
): readonly SkillTemplateDefect[] {
  return [
    ...templateDefects(
      templates.skillCreator,
      "skill-creator-missing",
      "skill-creator-incomplete",
      SKILL_CREATOR_ANCHORS,
    ),
    ...templateDefects(
      templates.generatingModEnvs,
      "generating-mod-envs-missing",
      "generating-mod-envs-incomplete",
      GENERATING_MOD_ENVS_ANCHORS,
    ),
  ];
}
