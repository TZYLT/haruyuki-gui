/**
 * What `/skill ...` and `/config mods ...` do once the command tree accepted
 * them: the skill listing's projection, and the two prompt injections the frozen
 * client performed with its own system-reminder wrapper.
 *
 * Why this is its own module
 *   The grammar has already decided what the reader typed (`skill list`,
 *   `skill skill-creator`, `config mods learn`, ...). What remains is two
 *   different kinds of answer -- a list projected from the runtime's device
 *   snapshot, and one user message composed from a fixed template plus the
 *   reader's own words -- and neither is the page's business to invent. Read
 *   here, both can be followed without a transport; read in the hook, they
 *   would compete with the send path for the same lines.
 *
 * What a listing is, and is not
 *   The runtime publishes the skills it will offer the current agent
 *   (`current_available_skills` on its device status). That declaration is the
 *   only thing this module projects. It is not a directory listing: the runtime
 *   already filtered the list (a skill marked `disable-model-invocation` is not
 *   in it), so an empty declaration means "this runtime stated none", never
 *   "this agent has no skills installed". A surface wording the empty case has
 *   to keep that difference, exactly as it keeps "not stated yet" apart from
 *   "stated zero".
 *
 * What an injection is, and is not
 *   The frozen client read a template from its own assets or from the runtime's
 *   skills directory, wrapped it in `<system-reminder>` (and, for the mod
 *   environment request, in `<skill_content>`), appended the reader's request,
 *   and sent the whole thing as one user message. It never sent the reader's
 *   words alone, and it never sent an empty prompt. This module reproduces that
 *   composition around the two texts it bundles from
 *   `conversation-skill-templates.ts`; a caller may substitute its own copy, and
 *   one that substitutes nothing is refused with a stated reason instead of
 *   sending a prompt that would ask the agent to do something without its
 *   instructions.
 *
 * What leaves here
 *   Values only. An injection outcome names the target it belongs to and the
 *   exact text to send; the host sends it through the conversation's own send
 *   path (so it lands in the transcript as the reader's message), draws its
 *   receipt in the input area, and clears the draft only after the send was
 *   accepted. Nothing here draws, sends, stores, or clears anything.
 */

import { SKILL_PROMPT_TEMPLATES } from "./conversation-skill-templates.js";

/** The conversation binding an action belongs to. */
export interface SkillActionTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/** One declared skill, as the runtime stated it. */
export interface DeclaredSkillRow {
  /** The runtime's stable identifier. It may contain `/`, unlike a mod id. */
  readonly id: string;
  /** The display name. */
  readonly name: string;
  /** What the skill does; empty when the frame carried no usable text. */
  readonly description: string;
  /** Where the skill was discovered, when the wire named one of the sources. */
  readonly source: string | null;
  /** The file the runtime loaded, when the wire carried a usable path. */
  readonly path: string | null;
}

/**
 * The declaration currently held for one target.
 *
 * The shape is the one the session store publishes for a target; this module
 * reads it structurally so a page needs no import from the package that owns
 * the store. `skills` empty with a held declaration means "stated zero".
 */
export interface SkillDeclarationReading {
  readonly target: SkillActionTarget;
  readonly skills: readonly DeclaredSkillRow[];
  /** Ids the runtime stated more than once; the later value is the one shown. */
  readonly repeated: readonly string[];
}

/**
 * What a listing has to say.
 *
 * Five arms, not three. "This page has no target", "this runtime has not stated
 * anything yet", "this reading belongs to a different target", "it stated none"
 * and "here they are" are five different sentences, and a page that collapsed
 * any two of them would state a fact about an agent it never read.
 */
export type SkillListOutcome =
  | { readonly kind: "no-target" }
  | { readonly kind: "unstated" }
  | { readonly kind: "other-target"; readonly stated: SkillActionTarget }
  | { readonly kind: "empty"; readonly target: SkillActionTarget }
  | {
      readonly kind: "rows";
      readonly target: SkillActionTarget;
      readonly rows: readonly DeclaredSkillRow[];
      readonly repeated: readonly string[];
    };

/**
 * The prompt assets a caller can substitute for the embedded ones.
 *
 * The frozen client bundled the skill-creation instructions and read the mod
 * environment skill from the runtime's skills directory; this build carries
 * both as text constants in `conversation-skill-templates.ts` instead. The
 * override exists for a host that renders its own copy, and a caller that
 * supplies an empty one is refused by name -- never papered over with an empty
 * template.
 */
export interface SkillPromptTemplates {
  /**
   * The skill-creation instructions the frozen client kept beside its prompts
   * (`skill_creator_mode.md`), rendered as text.
   */
  readonly skillCreator?: string;
  /**
   * The rendered `generating-mod-envs` skill content the frozen client read from
   * the runtime's skills directory before wrapping it in `<skill_content>`.
   *
   * The skill is published with model invocation disabled, so the frozen client
   * loaded it with its disabled-model allowance on; a host that renders it the
   * ordinary way gets no text and must refuse rather than send an empty wrapper.
   * The skill's own text also names companion files beside it (a validator
   * script and an env template); a build that carries the text without them
   * still describes them, and this module makes no claim that they exist.
   */
  readonly generatingModEnvs?: string;
}

/** Which frozen composition an injection reproduces. */
export type SkillInjectionKind = "skill-creator" | "mods-generate-env";

/** One message the host should send as the reader's turn. */
export interface SkillInjection {
  readonly kind: "inject";
  readonly promptKind: SkillInjectionKind;
  /** The target the reader was looking at when the command ran. */
  readonly target: SkillActionTarget;
  /** The reader's own words, or `null` for the bare form of the command. */
  readonly request: string | null;
  /**
   * The exact text to send.
   *
   * It is one user message, not a system one: the frozen client sent the same
   * text through its conversation queue, and the wrapper is part of the prompt
   * the agent reads.
   */
  readonly prompt: string;
}

/** Why an action cannot run here. Codes, so the page owns the wording. */
export type SkillActionRefusal =
  /** The page cannot name the agent and conversation the command belongs to. */
  | "no-target"
  /** This build carries no skill-creation instructions. */
  | "skill-creator-template-missing"
  /** This build cannot read the runtime's `generating-mod-envs` skill. */
  | "mod-env-skill-missing"
  /** Mod learning is a local command-line pipeline with no wire path here. */
  | "mods-learn-local-only"
  /** `/config mods` needs one of its two subcommands. */
  | "mods-subcommand-required"
  /** The word after `/config mods` is neither subcommand. */
  | "mods-unknown-subcommand";

/** What one skill action came to. */
export type SkillCommandOutcome =
  | { readonly kind: "list"; readonly list: SkillListOutcome }
  | SkillInjection
  | { readonly kind: "refused"; readonly reason: SkillActionRefusal }
  /** Not one of this module's paths; the caller keeps its own dispatch. */
  | { readonly kind: "none" };

/** What one accepted command hands the action layer. */
export interface SkillActionInput {
  /** The canonical path the command tree resolved (`skill list`, `config mods`). */
  readonly path: string;
  /** The whitespace-split arguments after the longest path the tree recognised. */
  readonly args: readonly string[];
  /** The line exactly as typed after that path, spaces and quotes intact. */
  readonly rawArgs: string;
  /** The conversation the command was typed into, when the host can name it. */
  readonly target: SkillActionTarget | null;
  /** The declaration the store holds for that target, or `null` when unstated. */
  readonly declared: SkillDeclarationReading | null;
  /** An override for the embedded templates, when a host renders its own. */
  readonly templates?: SkillPromptTemplates;
}

/** The frozen client's reminder wrapper; both compositions are wrapped in it. */
const SYSTEM_REMINDER_OPEN = "<system-reminder>";
const SYSTEM_REMINDER_CLOSE = "</system-reminder>";

/** The skill name in the frozen client's mod environment wrapper. */
const MOD_ENV_SKILL_NAME = "generating-mod-envs";

/** The request line the frozen client appended after its mod environment skill. */
const MOD_ENV_REQUEST_WITH_ARGS =
  "The user ran `/config mods generate-env {request}`. Use the loaded skill to help them generate, review, validate, or improve a mod learning env JSON.";

/** The request line the frozen client appended for the bare command. */
const MOD_ENV_REQUEST_BARE =
  "The user ran `/config mods generate-env` without arguments. Use the loaded skill's bare behavior for mod learning env generation.";

/** The line the frozen client appended to the skill-creation prompt. */
const SKILL_CREATOR_DESCRIPTION_WITH_ARGS = "\n\nUser-provided skill description:\n{request}";

/** The line the frozen client appended when no description was typed. */
const SKILL_CREATOR_DESCRIPTION_BARE =
  "\n\nThe user did not provide a description with /skill-creator. Ask what kind of skill they want to create before proceeding.";

/** Escape text for an XML-like wrapper's attribute value, as the frozen client did. */
function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The frozen client's skill-content wrapper.
 *
 * @param name the skill's own name
 * @param content the rendered skill text
 * @returns the wrapped text, exactly as the runtime's own loader writes it
 */
function wrapSkillContent(name: string, content: string): string {
  return `<skill_content name="${escapeAttribute(name)}">\n${content}\n</skill_content>`;
}

/** The words after the first one, exactly as typed. */
function afterFirstWord(rawArgs: string): string {
  const match = /^\S+/.exec(rawArgs);

  if (match === null) {
    return "";
  }

  return rawArgs.slice(match[0].length).trim();
}

/**
 * Project the skill listing for one target.
 *
 * The declaration is used only when it belongs to the target the page is
 * showing: a late reading for the previous agent or conversation must never be
 * drawn as if it described the current one.
 *
 * @param declared the held declaration, or `null` before one was stated
 * @param target the conversation the page is showing, or `null` when it has none
 * @returns the listing arm to draw
 */
export function skillListOf(
  declared: SkillDeclarationReading | null,
  target: SkillActionTarget | null,
): SkillListOutcome {
  if (target === null) {
    return { kind: "no-target" };
  }

  if (declared === null) {
    return { kind: "unstated" };
  }

  if (
    declared.target.agentId !== target.agentId ||
    declared.target.conversationId !== target.conversationId
  ) {
    return { kind: "other-target", stated: declared.target };
  }

  if (declared.skills.length === 0) {
    return { kind: "empty", target };
  }

  return {
    kind: "rows",
    target,
    rows: declared.skills,
    repeated: declared.repeated,
  };
}

/**
 * Compose the frozen client's skill-creation message.
 *
 * @param template the skill-creation instructions this build carries
 * @param description the reader's description, or `null` for the bare command
 * @returns one user message
 */
function skillCreatorPrompt(template: string, description: string | null): string {
  const descriptionLine =
    description === null
      ? SKILL_CREATOR_DESCRIPTION_BARE
      : // A function replacement, not a pattern: the reader's own words may
        // contain `$` sequences, and a string replacement would read them as
        // capture references and silently rewrite the text.
        SKILL_CREATOR_DESCRIPTION_WITH_ARGS.replace("{request}", () => description);

  return `${SYSTEM_REMINDER_OPEN}\n${template}${descriptionLine}\n${SYSTEM_REMINDER_CLOSE}`;
}

/**
 * Compose the frozen client's mod environment request.
 *
 * @param skillContent the rendered `generating-mod-envs` skill text
 * @param request the reader's words after the subcommand, or `null` for none
 * @returns one user message
 */
function modEnvsPrompt(skillContent: string, request: string | null): string {
  const requestLine =
    request === null
      ? MOD_ENV_REQUEST_BARE
      : MOD_ENV_REQUEST_WITH_ARGS.replace("{request}", () => request);

  return `${wrapSkillContent(MOD_ENV_SKILL_NAME, skillContent)}\n\n${SYSTEM_REMINDER_OPEN}\n${requestLine}\n${SYSTEM_REMINDER_CLOSE}`;
}

/** The response for a command whose subject is the skill listing. */
function listOutcome(input: SkillActionInput): SkillCommandOutcome {
  return { kind: "list", list: skillListOf(input.declared, input.target) };
}

/**
 * Compose one skill-creation injection, or name why this build cannot.
 *
 * The description is the reader's own words, normalized the way the frozen
 * client normalized them: tokens rejoined with single spaces, so the prompt does
 * not carry the keystroke spacing of the line. An empty description is the bare
 * form, which is a different request in the frozen template.
 */
function planSkillCreator(input: SkillActionInput): SkillCommandOutcome {
  if (input.target === null) {
    return { kind: "refused", reason: "no-target" };
  }

  const template = (input.templates ?? SKILL_PROMPT_TEMPLATES).skillCreator;

  if (template === undefined || template === "") {
    return { kind: "refused", reason: "skill-creator-template-missing" };
  }

  const description = input.args.join(" ").trim();

  return {
    kind: "inject",
    promptKind: "skill-creator",
    target: input.target,
    request: description === "" ? null : description,
    prompt: skillCreatorPrompt(template, description === "" ? null : description),
  };
}

/**
 * Compose one mod environment request, or name why this build cannot.
 *
 * The request keeps its internal spacing: the frozen client sliced the rest of
 * the line and trimmed only its ends, so a path or a sentence reaches the agent
 * as the reader wrote it.
 */
function planModEnvs(input: SkillActionInput): SkillCommandOutcome {
  if (input.target === null) {
    return { kind: "refused", reason: "no-target" };
  }

  const skillContent = (input.templates ?? SKILL_PROMPT_TEMPLATES).generatingModEnvs;

  if (skillContent === undefined || skillContent === "") {
    return { kind: "refused", reason: "mod-env-skill-missing" };
  }

  const request = afterFirstWord(input.rawArgs);
  const requestText = request === "" ? null : request;

  return {
    kind: "inject",
    promptKind: "mods-generate-env",
    target: input.target,
    request: requestText,
    prompt: modEnvsPrompt(skillContent, requestText),
  };
}

/**
 * Run one accepted skill command.
 *
 * The paths are the tree's canonical ones; an alias was already resolved before
 * this call. `/config mods learn` is refused by name rather than routed: in the
 * frozen client it is a local command-line learning pipeline that writes
 * artifacts and needs a launcher and headless environment, and no GUI build here
 * has a wire or a local path for it. Refusing keeps the reader informed instead
 * of sending them a prompt that pretends the pipeline ran.
 *
 * @param input the accepted command and the seams the page can supply
 * @returns what to draw, what to send, or why neither is possible
 */
export function runSkillAction(input: SkillActionInput): SkillCommandOutcome {
  switch (input.path) {
    // A bare `/skill` is the listing, as it was in the frozen client.
    case "skill":
    case "skill list":
      return listOutcome(input);

    case "skill skill-creator":
      return planSkillCreator(input);

    case "config mods": {
      const subcommand = input.args[0];

      if (subcommand === undefined) {
        return { kind: "refused", reason: "mods-subcommand-required" };
      }

      if (subcommand === "generate-env") {
        return planModEnvs(input);
      }

      if (subcommand === "learn") {
        return { kind: "refused", reason: "mods-learn-local-only" };
      }

      return { kind: "refused", reason: "mods-unknown-subcommand" };
    }

    default:
      return { kind: "none" };
  }
}
