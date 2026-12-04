/**
 * The settings message family a conversation document can ask its host.
 *
 * Why a conversation document needs it at all
 *   The settings page and a conversation are sibling documents. Each panel gets
 *   one link, and today only the settings page's link answers the settings
 *   message family, so a conversation command that needs the page's own working
 *   directory verb can open the page but cannot use the write. This module
 *   composes the settings link under the conversation link: the write is still
 *   the settings page's own action, checked against the trusted pair and the
 *   connection generation and confirmed by the engine's read-back, so there is
 *   one authorisation path and no second, weaker write beside it.
 *
 * Why the family is routed by message kind
 *   A document posts one message per action and the two families share the
 *   document and nothing else. A message whose `kind` starts with `settings.`
 *   belongs to the settings link; every other message is the page's own and is
 *   handed over unchanged, so this composition cannot change an action it does
 *   not own.
 *
 * Why it is its own module
 *   The conversation page link is built in one place for every page, and the
 *   settings link is built by its own factory. This module is the join and
 *   nothing else: it leaves both files untouched, and a later command that needs
 *   the same scope can ask here instead of growing a second copy of the family.
 *
 * Why the scope is readable
 *   The settings link fences a write with the pair and generation the host
 *   verified, not with anything a document states. Exposing that reading keeps a
 *   caller that needs the same fence from re-deriving it from a message.
 */

import type { PanelLink } from "./panel.js";
import type { SettingsContext } from "./settings-coordinator.js";
import {
  createSettingsLink,
  type NativeSettingEditor,
  type SettingsPanelDeps,
} from "./settings-panel.js";

/** The panel's webview, as the settings link needs to post its answers. */
type PanelWebview = Parameters<PanelLink["receive"]>[0] & {
  readonly webview: { postMessage(message: unknown): void };
};

/** The one namespace this composition claims; everything else is the page's. */
const SETTINGS_FAMILY_PREFIX = "settings.";

/**
 * @param raw one message from the document, unvalidated
 * @returns whether it belongs to the settings family
 */
function isSettingsFamilyMessage(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;

  const kind = (raw as { readonly kind?: unknown }).kind;

  return typeof kind === "string" && kind.startsWith(SETTINGS_FAMILY_PREFIX);
}

/**
 * Build the settings family one conversation document can be answered on.
 *
 * @param deps the settings link's injected actions, stores and log
 * @param concrete the panel's webview, through which answers are posted
 * @param editor the editor surface the settings link may use, when present
 * @returns the settings link this document's family messages go to
 */
export function createConversationSettingsLink(
  deps: SettingsPanelDeps,
  concrete: PanelWebview,
  editor?: NativeSettingEditor,
): PanelLink {
  return createSettingsLink(deps, concrete, editor);
}

/**
 * Answer one document with both families, settings first by message kind.
 *
 * Both links are disposed together: a panel has one document, so releasing it
 * must release both of that document's answer paths.
 *
 * @param conversation the page's own link, which owns every other message
 * @param settings the settings family link built for the same document
 * @returns the composed link the panel host installs
 */
export function withSettingsFamily(conversation: PanelLink, settings: PanelLink): PanelLink {
  let disposed = false;

  return {
    receive(raw: unknown): void {
      if (disposed) return;

      if (isSettingsFamilyMessage(raw)) settings.receive(raw);
      else conversation.receive(raw);
    },
    dispose(): void {
      if (disposed) return;

      disposed = true;
      settings.dispose();
      conversation.dispose();
    },
  };
}

/**
 * Compose the settings family under one conversation page link.
 *
 * The family link is built on the first message that needs it, not when the
 * panel is created. A page that never asks the settings family then costs its
 * document no subscription: the settings link observes the child's answers for
 * as long as it lives, and a panel that never opens the settings page should not
 * add that observation to the panel's own wiring.
 *
 * @param conversation the page's own link, already built
 * @param deps the settings link's injected actions, stores and log
 * @param concrete the panel's webview, through which answers are posted
 * @param editor the editor surface the settings link may use, when present
 * @returns the composed link the panel host installs
 */
export function withConversationSettings(
  conversation: PanelLink,
  deps: SettingsPanelDeps,
  concrete: PanelWebview,
  editor?: NativeSettingEditor,
): PanelLink {
  let settings: PanelLink | null = null;
  let disposed = false;

  /** @returns the family link, built the first time this document asks */
  function family(): PanelLink {
    settings ??= createConversationSettingsLink(deps, concrete, editor);

    return settings;
  }

  return {
    receive(raw: unknown): void {
      if (disposed) return;

      if (isSettingsFamilyMessage(raw)) family().receive(raw);
      else conversation.receive(raw);
    },
    dispose(): void {
      if (disposed) return;

      disposed = true;
      settings?.dispose();
      conversation.dispose();
    },
  };
}

/**
 * The pair and generation a settings write from this document is fenced with.
 *
 * @param deps the settings link's injected actions, stores and log
 * @returns the host's live context, or `null` when this build has no engine port
 */
export function conversationSettingsScope(deps: SettingsPanelDeps): SettingsContext | null {
  return deps.settings?.context() ?? null;
}
