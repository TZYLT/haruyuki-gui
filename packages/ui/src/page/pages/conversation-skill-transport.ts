import type { Translator } from "../../i18n/index.js";
import type {
  ConversationCommandTransport,
  ReloadCommandResult,
} from "../conversation-transport.js";
import type { SendOutcome } from "../use-composer.js";
import {
  runSkillAction,
  type SkillActionTarget,
  type SkillDeclarationReading,
} from "./conversation-skill-actions.js";

const SKILL_COMMANDS = new Set(["skill", "skill list", "skill skill-creator", "config mods"]);

interface SkillCommandPorts {
  readonly target: SkillActionTarget;
  readonly declared: SkillDeclarationReading | null;
  readonly hasPendingApproval: boolean;
  readonly hasAttachments: boolean;
  readonly send: (text: string) => Promise<SendOutcome>;
  readonly t: Translator;
}

export function withConversationSkillCommands(
  commands: ConversationCommandTransport,
  ports: SkillCommandPorts,
): ConversationCommandTransport {
  return {
    ...commands,
    supports: (path) => SKILL_COMMANDS.has(path) || commands.supports(path),
    run: async (path, rawArgs) => {
      if (!SKILL_COMMANDS.has(path)) return commands.run(path, rawArgs);
      const args = rawArgs === "" ? [] : rawArgs.split(/\s+/);
      if (path === "config mods" && args.length === 0) {
        const words = commands.runtimeWords;
        return words === undefined
          ? { kind: "refused", reason: ports.t("page.composer.slashModsUnstated") }
          : {
              kind: "completed",
              reference: "mods",
              output:
                words.length === 0
                  ? ports.t("page.composer.slashModsEmpty")
                  : words.map(({ id, description }) => "/" + id + " · " + description).join("\n"),
            };
      }
      const result = runSkillAction({
        path,
        args,
        rawArgs,
        target: ports.target,
        declared: ports.declared,
      });
      switch (result.kind) {
        case "none":
          return commands.run(path, rawArgs);
        case "refused":
          return {
            kind: "refused",
            reason:
              result.reason === "mods-learn-local-only"
                ? ports.t("page.composer.slashTerminalOnly")
                : ports.t("page.composer.slashSkillUnavailable"),
          };
        case "list":
          return result.list.kind === "rows"
            ? {
                kind: "completed",
                output: result.list.rows
                  .map(({ name, description }) =>
                    description === "" ? name : name + " · " + description,
                  )
                  .join("\n"),
              }
            : result.list.kind === "empty"
              ? { kind: "completed", output: ports.t("page.composer.slashSkillsEmpty") }
              : { kind: "refused", reason: ports.t("page.composer.slashSkillsUnstated") };
        case "inject":
          if (ports.hasPendingApproval || ports.hasAttachments) {
            return {
              kind: "refused",
              reason: ports.hasPendingApproval
                ? ports.t("page.composer.slashSkillApproval")
                : ports.t("page.composer.slashSkillAttachments"),
            };
          }
          return sendSkillPrompt(ports, result.prompt);
      }
    },
  };
}

async function sendSkillPrompt(
  ports: SkillCommandPorts,
  prompt: string,
): Promise<ReloadCommandResult> {
  const sent = await ports.send(prompt);
  if (sent.kind === "failed") return { kind: "refused", reason: sent.reason };
  if (sent.retainDraft === true) return { kind: "unknown" };
  return { kind: "completed", output: ports.t("page.composer.slashSkillSent") };
}
