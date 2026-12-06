import type { useT } from "../../i18n/index.js";
import type { CommandSupport, LocalCommandAction } from "../conversation-commands.js";
import { listConversationCommands } from "../conversation-command-tree.js";

const localActions = new Map<string, LocalCommandAction>([
  ["compact", "compaction"],
  ["context", "context-page"],
  ["context limit", "context-limit"],
  ["context pending", "context-pending"],
  ["help", "command-list"],
  ["memory palace", "memory-page"],
  ["settings", "settings-page"],
  ["usage", "usage-section"],
]);

const helpPaths = new Set(
  listConversationCommands()
    .filter((entry) => entry.defaultAction?.kind === "help")
    .map((entry) => entry.path),
);

export function localConversationCommand(path: string): LocalCommandAction | undefined {
  return localActions.get(path);
}

export function opensCommandHelp(path: string): boolean {
  return helpPaths.has(path);
}

export function conversationCommandAvailability(
  path: string,
  reload: CommandSupport,
  hasModel: boolean,
): string | undefined {
  if (path === "reload") {
    if (reload === "unknown") return "reload-unconfirmed";
    return reload === "unsupported" ? "reload-unsupported" : undefined;
  }
  if (path === "model") return hasModel ? undefined : "not-wired";

  if (localActions.has(path) || helpPaths.has(path)) {
    return undefined;
  }
  return "not-wired";
}

export function conversationCommandReason(reason: string, t: ReturnType<typeof useT>): string {
  switch (reason) {
    case "reload-unconfirmed":
      return t("page.composer.slashUnconfirmed");
    case "reload-unsupported":
      return t("page.composer.slashUnsupported");
    case "shell-only":
      return t("page.composer.slashTerminalOnly");
    case "host-native":
      return t("page.composer.slashHostNative");
    case "backend-only":
      return t("page.composer.slashBackendOnly");
    case "unproven-backend":
      return t("page.composer.slashClearUnconfirmed");
    case "removed":
      return t("page.composer.slashRemoved");
    case "compact-help":
      return t("page.composer.slashCompactHelp");
    case "compact-topic-unavailable":
      return t("page.composer.slashCompactTopicsUnavailable");
    default:
      return t("page.composer.slashNotWired");
  }
}
