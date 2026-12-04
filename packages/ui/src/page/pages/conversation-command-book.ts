/**
 * The command book one conversation page reads: the settings entries it can
 * reach, the skill commands it can type, and the one readiness answer the submit
 * path asks before it refuses a line.
 *
 * Why this is a module of its own
 *   The extraction is the point: the page file had grown a block of wiring that
 *   is not about drawing a conversation at all. It resolves a settings scope,
 *   wraps the host's transport twice, and answers one question -- "can this path
 *   run here?" -- from three sources that must agree. Read here, the three
 *   sources are visible together; read inside the page's hook, they competed with
 *   the composer, the feed and the follow decision for the same function.
 *
 * Why readiness is one answer and not three
 *   A path can be runnable because the host's transport carries it, because the
 *   settings page owns the section it opens, or because this build's own routing
 *   says it is wired. The submit path must not learn three spellings: it asks one
 *   question and gets `undefined` (runnable) or a reason code. A page that asked
 *   the sources separately would eventually let one of them disagree, and the
 *   reader would see a command offered in the menu and refused on submit.
 *
 * Why the settings transport is wrapped rather than replaced
 *   The settings hook already owns the section map and the one verb it adds
 *   (`cd`); the skill wrapper adds four prompt paths. Both are wrappers over the
 *   host's transport, so the object the page holds keeps the host's own
 *   `scopeKey`, `supports` and `runtimeWords` for everything else. Nothing here
 *   creates a transport, a binding or a second copy of the settings state.
 */

import { useCallback, useMemo } from "react";

import type { Translator } from "../../i18n/index.js";
import type { CommandSupport } from "../conversation-commands.js";
import type { ConversationCommandTransport } from "../conversation-transport.js";
import type { SettingsSectionId } from "../settings/settings-layout.js";
import type { SendOutcome } from "../use-composer.js";
import { conversationCommandAvailability } from "./conversation-command-routing.js";
import { useConversationSettingsCommands } from "./conversation-settings-commands.js";
import { withConversationSkillCommands } from "./conversation-skill-transport.js";

/** What the page supplies from its own options and its own reading. */
export interface ConversationCommandBookOptions {
  /** The host's transport, or `undefined` when this build wired none. */
  readonly commands: ConversationCommandTransport | undefined;
  /** The agent this page shows, for the skill target and the settings scope. */
  readonly agentId: string | null;
  /** The conversation this page shows, for the same two reasons. */
  readonly conversationId: string | null;
  /** Whether an approval blocks a prompt injection right now. */
  readonly hasPendingApproval: boolean;
  /** Whether the box holds attachments, which a prompt injection refuses. */
  readonly hasAttachments: boolean;
  /** The conversation's own send path, for the skill prompts. */
  readonly send: (text: string) => Promise<SendOutcome>;
  /** Whether `/reload` is offered, as the host advertised it. */
  readonly reloadSupport: CommandSupport;
  /** Whether the page can open a model picker. */
  readonly hasModelPicker: boolean;
  /** The catalogue's translator, for the wrapped verbs' own sentences. */
  readonly t: Translator;
}

/** What the submit path and the menu read. */
export interface ConversationCommandBook {
  /** The transport the page runs a typed line through. */
  readonly commands: ConversationCommandTransport | undefined;
  /** The settings section a path opens, when it opens one. */
  readonly sectionFor: (path: string) => SettingsSectionId | undefined;
  /** `undefined` when the path can run here, otherwise the reason it cannot. */
  readonly readiness: (path: string) => string | undefined;
}

/**
 * Resolve the command book for one page instance.
 *
 * @param options the host's transport, the page's scope and its own two readings
 * @returns the composed transport, the section map and the readiness answer
 */
export function useConversationCommandBook(
  options: ConversationCommandBookOptions,
): ConversationCommandBook {
  const { agentId, commands: host, conversationId, hasModelPicker, reloadSupport, t } = options;
  const { sectionFor, transport: base } = useConversationSettingsCommands(
    host,
    agentId,
    conversationId,
  );

  const commands = useMemo(
    () =>
      base && agentId && conversationId
        ? withConversationSkillCommands(base, {
            target: { agentId, conversationId },
            declared: base.availableSkills ?? null,
            hasPendingApproval: options.hasPendingApproval,
            hasAttachments: options.hasAttachments,
            send: options.send,
            t,
          })
        : base,
    [
      agentId,
      base,
      conversationId,
      options.hasAttachments,
      options.hasPendingApproval,
      options.send,
      t,
    ],
  );

  const readiness = useCallback(
    (path: string) =>
      commands?.supports(path) === true || sectionFor(path) !== undefined
        ? undefined
        : conversationCommandAvailability(path, reloadSupport, hasModelPicker),
    [commands, hasModelPicker, reloadSupport, sectionFor],
  );

  return { commands, sectionFor, readiness };
}
