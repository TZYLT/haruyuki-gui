/**
 * The hidden-record entry: open the settings page's read-only record list for
 * the conversation a panel command was run in.
 *
 * Why the entry checks the page's subject first
 *   The settings page shows the records of the conversation pane it follows.
 *   Opening it for a conversation other than that pane would put one agent's
 *   hidden records under another conversation's heading, which is the
 *   cross-agent leak the read-only surface exists to prevent. The desktop shell
 *   refuses the same case for the same reason, so this entry answers `false`
 *   and the command reports that nothing was opened instead of opening the page
 *   and hoping.
 *
 * Why every entry mints its own request token
 *   The settings page applies one location request as one event: the same token
 *   drawn twice is the same landing and moves nobody. A reader who runs the
 *   command twice expects to be moved twice, so each accepted entry carries a
 *   token no earlier entry used.
 *
 * Why the opener is injected
 *   This module binds no editor API: the page host, the active conversation
 *   pane and the terminal action are the composition root's, and a test drives
 *   all three through plain values.
 */

/** The conversation a page is showing, as the host confirmed it. */
export interface RecordsEntryScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What one entry needs from the shell it runs in. */
export interface RecordsEntryDeps {
  /**
   * The conversation pane the settings page follows, or `null` before one is
   * confirmed.
   *
   * Read at press time: a reader may have moved to another conversation since
   * the page was built, and the entry must compare against the page's subject
   * now rather than the one that existed then.
   */
  readonly activeScope: () => RecordsEntryScope | null;
  /** Open the settings page at its record list with the entry's own token. */
  readonly openSettings: (params: {
    readonly section: "records";
    readonly request: string;
  }) => void;
}

/** The opener a maintenance command calls. */
export interface RecordsEntry {
  /**
   * @param agentId the agent the command's binding verified
   * @param conversationId the conversation the same binding verified
   * @returns whether the page was opened for that pair
   */
  open(agentId: string, conversationId: string): boolean;
}

/** @param scope a page subject @returns whether it names a usable pair */
function isUsable(scope: RecordsEntryScope): boolean {
  return (
    typeof scope.agentId === "string" &&
    scope.agentId !== "" &&
    typeof scope.conversationId === "string" &&
    scope.conversationId !== ""
  );
}

/**
 * Build the entry over the shell's own page host.
 *
 * @param deps the page subject reader and the terminal open action
 * @returns the opener the maintenance command calls
 */
export function createRecordsEntry(deps: RecordsEntryDeps): RecordsEntry {
  let sequence = 0;

  return {
    open(agentId: string, conversationId: string): boolean {
      let active: RecordsEntryScope | null;

      try {
        active = deps.activeScope();
      } catch {
        return false;
      }

      if (active === null || !isUsable(active)) return false;

      // The page is bound to the pane it follows. Another conversation is
      // another agent's records, and nothing is opened for it.
      if (active.agentId !== agentId || active.conversationId !== conversationId) return false;

      sequence += 1;

      try {
        deps.openSettings({
          section: "records",
          request: `maintenance-sessions:${agentId}:${conversationId}:${String(Date.now())}:${String(sequence)}`,
        });
      } catch {
        return false;
      }

      return true;
    },
  };
}
