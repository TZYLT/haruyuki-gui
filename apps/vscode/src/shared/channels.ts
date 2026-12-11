/**
 * The identifiers this shell declares to VS Code, in one place.
 *
 * VS Code resolves a contribution by name: a command id in `package.json`, the
 * id the code registers, the id the tree item points at, and the key a setting
 * is read from may all be spelled independently, and nothing checks that they
 * agree. A typo in one of them is a command that does nothing when clicked, or
 * a setting nobody reads -- reported by none of the gates.
 *
 * These constants are therefore the code side of that contract, and a test
 * reads `package.json` and compares the two. Changing a name is then one edit
 * in two places with a failing test to say when the second was forgotten.
 *
 * The frame channel names (`control`/`stream`/`bulk`) are not here: they belong
 * to the protocol package and are spelled in `core/ipc.ts`.
 */

/** Command that opens the panel. Declared in `package.json` `contributes.commands`. */
export const COMMAND_OPEN_PANEL = "haruyuki.openPanel";

/**
 * Command that opens a second panel beside the first.
 *
 * Declared in `package.json` `contributes.commands` like the one above. It is a
 * separate command rather than a flag on the first because the two ask for
 * different things: one is "show me the conversation", the other is "show me the
 * same conversation again, in a column of its own", and a single command would
 * have to guess which one a click meant.
 */
export const COMMAND_OPEN_PANEL_BESIDE = "haruyuki.openPanelBeside";

/** Command that opens the settings page in a panel. Declared in `package.json`. */
export const COMMAND_OPEN_SETTINGS = "haruyuki.openSettings";

/**
 * Command that opens the search page at the conversation the window is on.
 *
 * Declared in `package.json` like the ones above. It is not a second spelling of
 * {@link COMMAND_OPEN_PAGE}: that one opens a page the caller names and carries
 * whatever params the caller has, while this one reads which Agent and
 * conversation the window is on and refuses when it cannot confirm them. A row
 * that already knows its scope keeps pointing at the page command.
 */
export const COMMAND_OPEN_SEARCH = "haruyuki.openSearch";

/**
 * Command that opens the dream page at the conversation the window is on.
 *
 * Declared in `package.json` like the one above, and for the same reason: it is
 * not a second spelling of {@link COMMAND_OPEN_PAGE}. The page command opens the
 * page a caller names with whatever params the caller has; this one reads which
 * Agent and conversation the window is on and refuses when it cannot confirm
 * them, because a dream status and a note queue opened over an unconfirmed scope
 * would belong to nobody in particular.
 */
export const COMMAND_OPEN_DREAM = "haruyuki.openDream";

/**
 * Command that opens the schedule page at the conversation the window is on.
 *
 * Declared in `package.json` like the ones above, and for the same reason: it is
 * not a second spelling of {@link COMMAND_OPEN_PAGE}. The page command opens the
 * page a caller names with whatever params the caller has; this one reads which
 * Agent and conversation the window is on and refuses when it cannot confirm
 * them, because a task list opened over an unconfirmed scope would belong to
 * nobody in particular.
 */
export const COMMAND_OPEN_SCHEDULE = "haruyuki.openSchedule";

/**
 * Command that opens the memory page at the conversation the window is on.
 *
 * Declared in `package.json` like the one above. Memory is per Agent and its
 * folder belongs to one home, so the same confirmed scope the schedule and dream
 * commands read is what decides which memory the reader is shown.
 */
export const COMMAND_OPEN_MEMORY = "haruyuki.openMemory";

/**
 * Command that opens the topics page at the conversation the window is on.
 *
 * Declared in `package.json` like the one above. A topic index belongs to one
 * conversation, so this command is the palette's way of opening the page at the
 * conversation already in front rather than at a page the caller names.
 */
export const COMMAND_OPEN_TOPICS = "haruyuki.openTopics";

/**
 * Command that opens the concurrent-work page at the conversation the window is on.
 *
 * Declared in `package.json` like the ones above, and for the same reason: it is
 * not a second spelling of {@link COMMAND_OPEN_PAGE}. The page command opens a
 * page a caller names with whatever params the caller has; this one reads which
 * Agent and conversation the window is on and refuses when it cannot confirm
 * them, because a queue and a run list opened over an unconfirmed scope would
 * belong to nobody in particular -- and the page's one verb writes to that
 * conversation's queue.
 */
export const COMMAND_OPEN_CONCURRENCY = "haruyuki.openConcurrency";

/**
 * Command that opens one page, or offers the page picker when it is given no id.
 *
 * Declared in `package.json` `contributes.commands`. The palette calls it with no
 * argument, and a sidebar row calls it with its page id, so "open a page" has one
 * implementation and one list of pages. The list itself is
 * `./panel-pages.js`; only the identifier lives here.
 */
export const COMMAND_OPEN_PAGE = "haruyuki.openPage";

export const COMMAND_OPEN_CONVERSATION = "haruyuki.openConversation";
export const COMMAND_NEW_CONVERSATION = "haruyuki.newConversation";
export const COMMAND_RECONNECT = "haruyuki.reconnect";

/**
 * Command that reveals the log a failure notice is talking about.
 *
 * Declared in `package.json` `contributes.commands`, like the commands above. It
 * is the second action on the engine crash and disconnect notices: the notice
 * names a failure and offers the one recoverable step, and this is the step that
 * explains a failure that cannot be recovered by trying again.
 */
export const COMMAND_OPEN_LOGS = "haruyuki.openLogs";

export const COMMAND_OPEN_CONVERSATION_IN_GROUP = "haruyuki.openConversationInGroup";
export const COMMAND_RENAME_CONVERSATION = "haruyuki.renameConversation";
export const COMMAND_FORK_CONVERSATION = "haruyuki.forkConversation";
export const COMMAND_DELETE_CONVERSATION = "haruyuki.deleteConversation";
export const COMMAND_PIN_CONVERSATION = "haruyuki.pinConversation";
export const COMMAND_UNPIN_CONVERSATION = "haruyuki.unpinConversation";

export const VIEW_WORKSPACE = "haruyuki.workspace";

/**
 * The activity-bar view. The activity-bar container itself cannot carry a
 * command, so this id is what the tree view is created with and the click
 * handler lives on the tree item.
 */
export const VIEW_LAUNCHER = "haruyuki.launcher";

/**
 * Name of the output channel.
 *
 * A display name, not an id: VS Code shows it verbatim in the Output dropdown,
 * so it is the one string a user reads.
 */
export const OUTPUT_CHANNEL_NAME = "Haruyuki";
