# Changelog

All notable changes to this project are recorded here.

## How this file is maintained

- **Newest first, one section per version.** A version gets its section when it
  is released; `Unreleased` collects work that is already on the main line but
  not part of a released version yet.
- **Released sections are append-only.** Never edit the entries of a version
  that has already been published; add a new section instead. Rewriting history
  here defeats the purpose of keeping it.
- **Write for a reader of the artifact.** Describe what a user can now do, or
  what was broken and is no longer. Internal identifiers, private notes and
  commit-level detail do not belong here.
- **Never invent** links, dates, issue numbers or release locations. If a
  version has no tag or download yet, say so.
- The version in this file must match `version` in the root `package.json`.

The format follows the spirit of Keep a Changelog. The sections are `Added`,
`Changed`, `Fixed`, `Removed`, `Security` and `Not yet`; use only the ones a
release needs.

## [Unreleased]

Work landed after `1.1.0` will collect here.

## [1.1.0] — 2026-12-13

This release includes the Windows x64 desktop archive and the VS Code extension.

### Added

- **Edit a scheduled task from the Schedule page.** The row's edit form prefills the task's current name, description, expression, zone, recurrence, conversation, permission, catch-up, timeout and wait; it sends only the fields that changed, and refreshes the row from the engine's read-back once the change is accepted.
- **The Schedule page states each task's last result.** A row now draws one of four states — succeeded, failed, skipped or no record — beside the engine's own failure sentence and its counted failed runs, and every row and the create/edit forms say that a scheduled run cannot approve a tool that requires approval.
- **Search by a date range and open a result at its message.** The Search page takes a start and an end date, refuses a date it cannot read and a range whose start falls after its end before sending, clears both dates with one control, and repeats the query, scope and dates in one line beside an empty or failed search; Enter on a result opens its conversation at that message, and a message that is gone is reported instead of moving the reader.
- **Open a topic in the conversation.** Each Topics row has an Open action that switches to the conversation and lands on the topic's message, falls back to the engine's topic boundary with an explanation when the marker's anchor is no longer on the page, and reports a topic that can no longer be opened without moving the reader.
- **Run records for a scheduled task.** Every task opens its runs — time, outcome, run id, the engine's own reason or summary and duration, twenty at a time — and the desktop opens a chosen run in its conversation, or in the read-only reader when the record is a hidden one.
- **Quota, pending context changes and MemFS readings on the Context & Cost page.** A Plan quota section appears only when a reliable source is readable and otherwise explains why it has no figures; a Pending context changes section compares the live tool declarations with the frozen context prefix, reports the memory half and notes that uncommitted memory changes are not counted; the VS Code side also shows the MemFS memory size, the last seven days' commits and the latest committed file.
- **Desktop files, read-only viewer and concurrent work.** The Desktop right rail's Files card switches between the project and memory sources, expands folders level by level, locates a path and promotes to the center `tree` Files page sharing the same scope store; selecting a file opens the read-only Viewer page, and the Files page can locate the file it shows back in the tree, with its own reading, empty, partly readable, permission and failure states. The Concurrent work page lists and removes queued turns by the engine's answer and lists running subagents with their tokens, duration and transcript. The Memory page lists a file's commits with short sha, message, time and author and renders version diffs, and the Context & Cost page reads MemFS repository stats.
- **The Desktop terminal names its directory and recycles on close.** A terminal resolves and shows its working directory before the first process starts — the conversation's directory first, the engine home otherwise — hands keyboard focus back when its tab is reactivated, can be opened again as a new terminal, and has its process killed when the tab closes.
- **Native terminal and memory-folder commands in VS Code.** The command palette opens an editor terminal in the conversation's working directory (focusing one already open there), opens the agent's MemFS memory folder, and brings the extension's own Haruyuki output channel on screen, explaining instead of failing silently when no engine, agent or usable path exists.
- **Actionable VS Code notifications and a manual update check.** A pending approval, a failed scheduled run, a completed dream, an unavailable engine and a new version raise notifications that are on by default, mutable per event, and clickable through to the conversation, the Schedule page, a reconnect, the output channel or the release page; a failed run and a completed dream are noticed by a low-frequency background read instead of only while their page is open, and checking for updates stays a manual command with no background polling.
- **Cross-shell home-directory takeover with a second confirmation.** When another host holds the engine home, Desktop shows the holder's recorded facts, asks a startup question, and on the conflict page offers an inline takeover that states which engine process it will stop before stopping that process alone, plus reconnect; VS Code registers `haruyuki.takeOverHome` and drives the same question and confirmation through the editor's own modals. A window that loses the directory is told another Haruyuki took it over and is offered reconnect or another directory.
- **Concurrent work, queue removal and scheduled run navigation in VS Code.** Added the Concurrent work panel page (`haruyuki.openConcurrency`) with live queued-turn removal and departure tracking alongside running subagents, plus opening ordinary or hidden scheduled run records from the Schedule page. The workspace sidebar's status band reports the selected conversation's running work count (open turns and running subagents).
- **Collapsible recall block in conversation stream.** Parsed `<recall-injected>` reminders into dedicated `RecallBlock` items and rendered them as collapsed-by-default disclosure cards in the conversation stream.

### Changed

- The desktop file tree shows nested folders with branch guides. The memory graph keeps a stable scale when the pane changes size, and the file list scrolls independently.
- The Context & Turn bar uses reported usage for its total width. Estimated categories divide that width proportionally.
- **Desktop sample page picker.** Removed the static sample `tree` page registration from the Desktop frame registry; the real Files page now serves that page id, so a saved layout that names it opens a real file tree instead of the unknown-page placeholder.
- **Schedule timezone pre-validation.** Added client-side IANA timezone validation in the schedule request layer so invalid timezones are rejected before sending.
- **Takeover copy follows the shell's language.** The sentences the takeover surface asks and refuses with — the question, its impact, the second confirmation, each refusal reason, the stale-claim and taken-over notices — are shared catalogue entries rather than a fixed English table, so the desktop dialog and the VS Code takeover flow read them in the shell's language.
- **Dynamic terminal height and interactive Memory graph layout.** Added flex container styles and font-size refit so the terminal fills and resizes with its panel rather than staying at 24 rows; stacked the Memory page file selector and viewer vertically, and upgraded the Memory graph to an interactive force-directed layout with node dragging and neighbor highlighting.
- **Vector index settings UI.** Rewrote the Settings → Vector index settings sub-page with token-based styling, structured cards, responsive form grids, styled profile tables, and standard design-system feedback components.

### Fixed

- Opening a memory file in the tree reads from the selected agent's memory repository. Returning to the tree keeps the file source.
- The cost panel follows the agent shown in the workspace when conversations change.
- Closing tabs quickly no longer lets an earlier save restore a closed tab. The agent list waits for the engine and bridge to be ready on startup.

- **English-only copy on the Memory version panel, the concurrent-work run states and the Topics degradation notes.** Those sentences were drawn from module defaults that no catalogue carried, so a Chinese window showed English there; they are catalogue entries now and follow the shell's language, the same way the rest of each surface does.
- **Desktop file reads are limited to the window's own engine home.** The file-tree and file-read routes now attribute the request to a window, resolve the home through the token the runtime published for the running activation, and require the requested path to stay inside it: a `..` that climbs out, an absolute path outside the home, an extended-length or device spelling, and a UNC share the window never opened are refused with the shell's own scope answer instead of being forwarded to the engine. The same sender, home and containment rules answer the listing probe the tree now asks before it calls a folder empty.
- **A takeover stops only an engine it can prove is its.** The home claim records the engine's image path and spawn instant in the same atomic write as its pid, and the takeover compares both against the process it measured before stopping it: a claim that records no identity, whose measured image is a different program, or whose spawn instant disagrees is refused rather than killed, and a claim written before those fields existed is answered with the instruction to close the other window by hand.
- **One terminal's frames no longer end another terminal.** The engine's spawn confirmation and exit frames now name their terminal, so a signal for a sibling terminal is ignored and a pending kill is keyed to the engine that owns the session. The terminal page also takes the shell's readiness state as a lifecycle event, so a disconnect is reported instead of leaving a stale running view — a state the panel could previously only reach from a test.
- **A second VS Code window can take over the home from its error page.** The page states which engine process the takeover will stop, asks for the impact before doing it, and disables the action with its reason when the claim names no engine or names the window's own process; an unavailable-engine notice offers the same takeover instead of a reconnect when another shell took the home, and offers opening the extension's log beside it.
- **Queue removal asks again while the engine link is still coming up.** A window whose link is not ready yet no longer answers that the removal failed: it waits for readiness and asks the engine again, while a refusal the shell itself issued keeps its own permanent sentence.
- **Search results draw the matched snippet on the Desktop.** The search reply projects each hit's visible text before answering, so a result row shows what matched instead of only the message's time; text cut at the length ceiling says so with a trailing ellipsis, and a message whose visible text the projection withheld stays a hit with an empty row rather than a dropped match.
- **A folder the engine could not open is no longer drawn as empty.** The engine's subtree read answers "no rows, no failure" for a directory it cannot read, so the Desktop tree now asks the engine for that directory's child count before calling it empty: a folder holding entries is drawn as partly unreadable with the count, a folder reporting none as empty, and a probe that cannot be asked leaves the emptiness unconfirmed instead of inventing an answer. The memory source draws the same unconfirmed state when its listing was cut short.
- **Desktop Search tab keeps its pane claim and Memory tree resolves the active agent's conversation.** Opening the Search tab now pins the active conversation pair instead of dropping it when focus leaves the conversation tab, and the file tree's Memory source resolves a conversation belonging to the selected agent and retries once available rather than locking into an unavailable state.
- **Workspace layout saves heal nested empty `extras` chains and preserve revision order.** Sanitized recursive empty `extras` nesting in `workspace.agentLayouts` on both load and serialization, synced `layoutWriter` revision before home-switch saves fire, and preserved real save error codes in diagnostics.
- **Sent user messages are no longer duplicated when recall blocks are present.** Ignored engine-injected recall/notice blocks and trimmed reminder whitespace when matching transient user echoes against durable history.
- **File tree selection contrast and Context & Cost Chinese localization.** Raised selected tree row text contrast to `--ui-color-neutral-1` with an accent bar, wired `useContextCopy()` to fall back to the active locale catalogue, and localized heatmap/history tooltips.
- **Engine child process `NODE_OPTIONS` isolation.** Cleared the injected watchdog `--require` entry from `process.env.NODE_OPTIONS` upon preload and skipped attaching `stdin` listeners in Electron-as-Node mode so grandchild processes (`image-resize-worker.js` and `stdin`-driven subagents such as `/reflect`) receive their full `stdin` payload without interference.
- **Conversation scroll position across tab switches.** Made `PageHost` reactively track Dockview visibility/active state and restored the remembered conversation scroll offset when returning to a hidden tab, while ignoring `0`-height detached scroll events.
- **Last displayed agent persistence.** Preserved the restored active agent from `desktop.json` across startup runtime conversation bindings and hydrated the header agent selector once the saved layout loads.
- **Spurious workspace layout save warning.** Gated premature pre-hydration layout saves, added bounded stale-revision retries and Windows `atomicWrite` rename retries, avoided duplicate `"main"` panel IDs on empty split branches, and deferred initial layout publishing until `did-finish-load`.

## [1.0.0] — unreleased

First release candidate prepared locally from the main line (version bumped from
`0.1.0` to `1.0.0`; no git tag or published download exists yet). Collects the
work ready on main since the `0.1.0` baseline below:

### Added

- **Desktop side-rail MemFS and Context & Turn cards.** Added a **MemFS** card
  (latest commit message, `+`/`-` diff counts, 7-day commits, and exact repository
  size in bytes) and a **Context & Turn** card (last-call context occupancy,
  three-part breakdown, reasoning tokens, and live turn steps/clock/in/out
  counters) to the Desktop workspace side rails.
- **Enhanced Context & Usage visualization and composer ContextChip bar.** Added a
  three-part context occupancy bar below the conversation composer, a hero
  cumulative-usage readout, a 4-week daily activity heatmap, and embedded
  proportion bars with Overview and Detail views on the Context & Cost page.

### Changed

- **Desktop domain page launchers, aligned domain page styling, and VS Code fault/theme polish.**
  Added entries for **Search**, **Schedule**, **Memory folder**, **Topics**, and
  **Dream** to the Desktop left icon tray (`PageTray`) and top command palette,
  preserving the active conversation claim when opening conversation-scoped
  domain tabs and wiring host locale translations across those pages; aligned the
  Search, Schedule, Memory, Topics, and Dream page stylesheets with the updated
  card/border/motion tokens; added styling for the VS Code engine-unavailable
  fault view, restore notice bar, and workspace sidebar, and synced tone preset
  selection (`ui.theme.preset`) in VS Code display preferences.

- **Refined desktop UI/UX, tone presets, and integrated window chrome.**
  Introduced subtle border, hover surface, shadow, and motion tokens alongside
  three selectable tone presets (**Neutral**, **Warm**, **Snow**) under
  **Settings → Display**; redesigned base components, the floating composer card,
  message/reasoning disclosures, the Context & Cost summary cards, and the
  Settings navigation/provider layout with CSS micro-interactions that respect
  `prefers-reduced-motion`; hid the native desktop menu bar and integrated a
  theme-synced `titleBarOverlay` into the top bar on Windows.

- **Display switches moved to Settings and engine reminders moved inline.** The
  system-reminder and math-formula switches now live under **Settings → Display**
  instead of the conversation footer. When system reminders are enabled, each turn's
  reminders are rendered collapsed inline beside that turn in the conversation stream.

- **Pre-compaction history remains reachable and auto-loads on scroll.** History
  queries now pass `include_out_of_context: true` so turns before a compaction
  boundary stay visible and pageable back to the first message, and scrolling near
  the top of the conversation automatically loads older pages while keeping the
  "Load older messages" button as a fallback.

- **Live refresh for compaction, topic markers, and new agents' first conversations.**
  Compaction boundaries and topic markers refresh automatically after turns and
  across panes without closing and reopening the tab, and sending the first message
  in a newly created agent's conversation preserves its assigned conversation id.

- **Collapsed long Markdown messages render partial Markdown.** Long Markdown
  answers folded at the 40-line threshold now render their visible 40-line preview
  as Markdown instead of raw syntax.

- **A Markdown answer now typesets its formulas.** Text written between `$…$` or
  `$$…$$` is drawn with real mathematical symbols in both shells, through KaTeX; the
  formula stylesheet and fonts ship with the package. Rendering is on by default and
  belongs to the reader: the switch beside the system-reminder switch in the
  conversation footer and the word `/config render-math on`, `off` and `status`
  change the same choice, which is read back after a restart. Turning it off changes
  only what is drawn: the engine's text is untouched, and a formula is shown as the
  source the author typed instead of being typeset.

- **The model control reports the model the engine actually runs.** The picker below
  the composer shows the engine's own reading after a change settles, so what it
  displays is what the next turn will use, and the same holds after the tab is
  reopened. A disagreement is now two different sentences: one for an answer that
  really names another model (it names that model), and nothing left over from an
  earlier read once a newer read succeeded. Changing an agent's model lives here and
  only here: the settings page lists each agent's model as a read-only fact.

- **An early provider failure no longer leaves "received, starting the turn" on
  screen.** When a turn fails on the provider before any text arrives, the queued
  notice for that send is withdrawn. A failure that belongs to another turn leaves
  it alone, and a message the engine reported as queued keeps the queue as its
  terminal.

- **`/recall status` reads the engine's answer.** The recall settings read, the
  status read and the switch, build and cancel receipts no longer report an
  unreadable answer for a reply the engine accepted; the engine's own refusal still
  survives as a refusal.

- **A conversation's workflow runs can be dismissed one row at a time.** Closing a
  row hides it on this page only: nothing is sent to the engine, and reopening the
  conversation shows the run again. An empty workflow-run list no longer prints a
  line saying the engine lists no runs, nor the retention window beside it; the
  strip draws nothing, the same as before the engine has answered. A run that left
  the list is still named under "No longer listed", and a read that failed still
  draws its own sentence.

- **The conversation page states what an engine reminder is and offers the switch.**
  The reminders the engine injects into the turn it sends to the agent are drawn only
  when the reader asks; the page says they are injected and that the switch changes
  only what the window shows, reports the off-by-default value the host stored (or
  says the host has not answered yet), and puts the switch beside the composer in
  both shells instead of leaving it to a typed command.

- **The sidebar's context row opens the conversation this window can vouch for.**
  The context entry opens on the most recent conversation under the same home and
  agent that this window already opened and the host verified. With none, the page
  shows the cost figure alone and names no conversation, in both shells.

- **A topic divider no longer disappears in the editor shell.** The editor host
  handed the page the engine's topic blocks already shifted, so the page paired them
  twice: the same conversation could lose a separator or place it a turn late. The
  host now passes the blocks unchanged and both shells mark the same messages.

- **`/search` runs in both shells.** The conversation command `/search <query>` now
  searches this conversation's agent's messages by text and date range, drawing
  the engine's matches or an honest empty answer. A bare `/search` prints its
  usage, and `--all-agents` is refused with the sentence that says this build
  holds no whole-agent grant. The command menu no longer marks the word
  unavailable.

- **The memory words the engine answers now run from the conversation.** `/memory
init` asks the engine to initialize this agent's memory through its own `init`
  command and prints the engine's answer; the receipt does not claim the memory
  was rebuilt. `/memory memfs` (`enable`, `disable`, `sync`, `reset`) and
  `/memory remote` (`set <url>`, `unset`, `status`, `push`) drive the same
  lifecycle route the memory page mounts: a bare word prints its usage, a
  changing verb asks in the memory page's own words first and a dismissed
  question sends nothing, a reset prints the backup the host verified and a push
  prints the engine's own answer. A disabled store is reported from the disable
  answer, never from a folder listing. A refusal keeps the reader's line with the
  host's sentence.

- **Search every agent in a verified list in one step.** The search page's scope
  control can request every agent in the host-verified listing with one press, as
  the same per-agent search it already sends, and it states each confirmed agent's
  coverage separately: matched, searched without a match, or not searched with the
  host's reason. The coverage note says it reflects the list as confirmed, so an
  agent created afterwards is not implied to be included. A long agent list is no
  longer refused as an unreadable request.

- **The sleep-time reflection record runs from the conversation.** A bare
  `/memory config` reads the record the engine holds and prints its values; a word
  that names a key and a value writes that one value and prints what the engine
  read back. A value the record does not state is shown as not reported rather
  than as zero or false, and a write that could not be read back says it was not
  confirmed instead of claiming it took effect.

- **The autostart receipt names the definition the system holds.** `/schedule
autostart status` and the settings switch now quote the scheduled task's own
  definition: which action it runs, which account it runs as, which period it
  repeats and whether the definition is enabled. A value the definition does not
  state is reported as unstated rather than filled in with a default, and a
  same-named task running another launcher still says so while also naming the
  account and period it was found with.

- **The dream record is read and written from the conversation.** A bare
  `/dream config` reads this agent's resolved dream settings -- the switch,
  permission mode, idle windows, silence requirement, pressure threshold, budget
  factor, per-run and per-day caps, time limit, tier switches, automatic trigger
  and over-budget allowance -- and prints every value the engine answered with. A
  word that names a setting and a value writes that one value into this agent's
  layer, reads the record again and prints what the engine now holds; a read-back
  that disagrees is reported as a disagreement, and a write whose read did not
  answer says it was written but not read back. An unknown setting, an empty patch
  and an out-of-bounds value are refused before anything is sent. The word no
  longer claims to open a settings section, because there is none to open.

- **The memory page draws this agent's memory graph.** `/memory palace` opens the
  memory page and draws the agent's memory files with the links the engine itself
  resolved between them: nodes are the listing's entries, edges are the
  references the engine returned for them, and a node opens the file through the
  page's own reader. The graph is only built from an answer read with the
  references asked for, so an answer that states no links is reported as
  unreadable rather than drawn as a store with none, and a referenced file that
  is not in the listing is reported instead of being invented as a node. A
  partial answer, a refused path or a truncated listing is stated rather than
  drawn as a complete graph.
- **A page opened from a conversation keeps that conversation.** A domain page
  opened from a conversation tab now presents the pair it was opened for instead
  of the window's, which names no conversation while a non-conversation tab is in
  front; the claim is still issued by the main process from a real bind, so a pair
  that no longer binds draws the reason rather than another scope's files. A tab
  that carries only half a pair falls back to the window as a whole and never
  mixes the two.

### Added

- **Desktop autostart switch.** Settings offers a per-home autostart switch for
  the scheduled-task launcher. The switch shows the state it read back, and a
  registration the system refuses is reported in the system's own words.
- **Desktop domain pages read from the engine.** Search, Memory, Topics, Schedule
  and Dream mount in the Desktop window and read through the main process; a
  missing claim shows a failure instead of an empty page.
- Open the Schedule, Memory and Topics pages from the VS Code Command Palette
  with **Schedule**, **Memory** and **Topics**, beside the existing **Search
  Conversations** and **Dream** commands. The sidebar rows open the same pages.

- Browse nested conversation commands, flags, and availability in the Desktop
  and VS Code composer. Command results appear in the composer. Moved commands
  lead to their new action, and retired commands explain where to go.
- Open an agent's compaction configuration with `/compact config`. The settings
  page reads the current value and verifies a saved change against the engine.
- Open Haruyuki settings with `/settings` in the Desktop or VS Code composer.
  Use `/config secret` or `/config experiments` to open the corresponding section.
- Change the current conversation's working directory with `/cd <path>`. The
  Execution settings open at the working directory and show the confirmed path.
- **VS Code workspace.** Switch agents from the Haruyuki activity-bar view and
  manage their conversations in a native tree. Open a conversation in another
  editor group to read it beside the original. Window reload restores the
  conversation tabs, and the focused view edits the shared draft. Search, Schedule, Memory, Topics
  and Dream open their own pages, which mount the shared page bodies and read
  from the engine through the panel host, and those page tabs come back in their
  groups after a window reload.
- **Desktop workspace.** Choose an agent in the top bar, then open its history
  or create a conversation in the sidebar. Use the sidebar handles to show or
  hide the sidebars. Drag cards by their titles to place them or use their move
  buttons to send them to the opposite sidebar. Use Ctrl+B and Ctrl+Shift+B
  to toggle the left and right sidebars, Ctrl+Shift+P to search actions, and
  Alt+arrow keys on a focused card handle to move the card.
- **Desktop setup guide.** On a fresh profile, the guide resumes at the next
  missing setup step and can be skipped and resumed from Settings.
- **Desktop conversation and settings.** The context reading appears below the
  composer, and the context page groups the reported usage, limit and share.
  Settings lists configured providers first and opens a single new provider
  form at a time.
- **Desktop conversation attachments.** Attach images and preview and confirm
  UTF-8 files before sending. The composer keeps attachments and draft text when
  storage cannot be confirmed. Each message can carry up to four images
  and four text files. Image limits are 4 MiB per image, 8 MiB combined and
  2,000 pixels per side. The combined text limit is 128 KiB.

- **Two composer commands that act on the context window, in both shells.**
  `/context-limit <tokens> [--override]` sets this conversation's maximum
  context window: it changes the engine's setting, writes the result back to
  local state, and the context page shows the new limit without a restart. With
  no number it resets to the model catalogue's default; `--override` is the only
  way past the two guards, a 30000-token floor and the model's own default.
  `/context pending` reports which prefix changes the conversation registered but
  has not applied. When a question cannot be answered the page says which of the
  four reasons applies — this build cannot ask, the engine did not answer, the
  engine says it does not offer the report, or the memory part could not be read
  — so none of them is reported as "no changes". The desktop shell answers both
  from its main process, and the VS Code panel now answers both through its core
  child instead of reporting that this build has no route.

- **The context and cost page shows shapes, not only numbers.** The share of the
  limit is drawn as a bar; the three-part split of the context is drawn as a
  stacked bar with a legend, scaled by the total the engine measured so a
  remainder stays visibly empty instead of being spread over the parts; and the
  desktop usage section draws its four billing buckets as a second stacked bar
  with a legend. Every segment carries its figure as text as well, so the
  picture is never the only way to read a number. When the engine estimates a
  cost, the usage section adds a cost row; when it does not, no row appears.

- **The context and cost page in Desktop.** Opening it from the launcher strip
  shows the figures for the conversation on screen: the context total the engine
  reported, the upper limit it could determine, how the two compare, and the
  three-part split of that context. Where no layer states a limit, the page says
  the limit is unknown and shows no percentage rather than a made-up one. The
  page also shows the agent's cumulative usage when the shell can read the
  engine's usage receipt; that figure is the agent's, not this conversation's.

- **The context and cost page in VS Code.** Opening the page from the command
  palette or the sidebar now shows the same context figures as the desktop shell
  for the conversation shown in that panel; the agent's cumulative usage section
  is not carried into this shell yet.

- **A page picker in VS Code.** `Haruyuki: Open Haruyuki Page` lists the pages
  this build can show and opens the chosen one. The context and cost page also
  has a row in the sidebar, so it can be reached without the command palette.

- **A page launcher strip in Desktop.** The window's leftmost column now holds
  fixed page entry points: the terminal, the context and cost page and settings.
  Clicking an entry whose page is already open brings its tab forward instead of
  opening a second copy.

- **Settings in Desktop and VS Code.** Connect DeepSeek with an API key,
  pick an engine-listed model and select or create an agent before opening the
  conversation composer. The settings page also lets you choose an engine home
  and saves the choice after a successful start.
- **Settings for the selected conversation.** View permission rules, change the
  working directory or toolset, and change the permission level when the engine
  reports that it is unlocked. The level that bypasses approvals requires
  separate confirmation. Where supported, manage the recall index and view
  hidden conversations for the selected agent in a read-only transcript.

- **Conversation slash commands.** Type `/` or submit `/help` to find commands in
  the composer. `/compact` opens the existing compaction preview. When the engine
  advertises `/reload`, its reply appears in the conversation that started the
  request. Unknown commands stay in the draft and can be sent as messages.

- **Context compaction.** A conversation can be folded in place. A preview lists
  the points a compaction could start from — how many messages and tokens each
  one covers, who marked it, and which one the engine suggests — together with
  the engine's own overview of what will be kept. Confirming reports what was
  folded, the message list marks where the history was folded, and the summary
  stays readable in the transcript as plain text with the message counts it
  recorded. The conversation is re-read after a compaction instead of needing a
  window reload, and what was already on screen stays: a fold removes messages
  from the page the engine serves, not from the transcript, so the stretch a
  reader had scrolled to is still there and older history can still be asked for.

- **A conversation can be open in two panes at once.** A tab's menu offers
  "Open in split right": the new pane shows the same conversation beside the
  one it was opened from, both panes stream the same answer as it arrives, and
  each pane scrolls on its own. Typing in either pane updates the shared draft,
  but only the pane that has focus can send, so an answer is asked for once.
  Closing one pane leaves the other intact.

- **A long answer is folded rather than drawn whole.** An answer past forty
  lines shows its opening lines and a control that names how many are hidden;
  opening it shows the rest and a control to put it away again. The choice is
  remembered per pane, so two panes of one conversation can disagree about what
  they have opened.

- **The editor extension can open a second panel** for the same conversation,
  instead of revealing the one it already had.

- **Conversation selection in both shells.** Open a conversation from the
  desktop tab menu or the VS Code sidebar, then choose its column. The previous
  tab stays open. History and conversation actions stay with their own session.
- **Live drafts across VS Code panels.** Two panels showing the same
  conversation mirror the focused panel's draft. An accepted send clears the
  draft, and a refused send preserves the text.

- **The VS Code pages read from the engine.** The Search, Schedule, Memory,
  Topics and Dream pages now read through the panel host instead of stating
  that their data is not connected; a missing claim or a dropped link shows a
  failure rather than an empty page, and a focused search result opens its
  conversation at the message it names.
- **Search states its scope.** The search page says in text what it is
  searching: the current agent by default, or a set of agents the host
  verified. A widening the host cannot verify is refused with its own sentence
  instead of being attempted silently, and results are grouped by agent and
  conversation.
- **Schedule page: create a task and read its history.** One line of `add`
  flags, which the grammar checks before anything is sent, creates a scheduled
  task, and a task's own run history lists one entry per run with the outcome
  the engine recorded.
- **Memory page: reset behind a backup.** Replacing an agent's memory store
  first copies the directory, Git history included, to a backup location and
  reads it back. A backup that cannot be made or read back leaves the store
  unchanged, and the page says which of the two happened rather than reporting
  a reset it did not perform.
- **Dream page: run on demand and clear the queue.** Start a Dream run within a
  token budget the reader can leave to the agent's own, and clear every queued
  note at once. A refused run and a budget the engine will not accept each say
  so, and a clear reports how many notes it removed from the queue it re-read.
- **Topic page: read one topic and export it.** Rebuild one topic's text from
  its marker and write the complete text to a file the reader picks; the
  preview says when it stopped at the byte budget while the export did not.
- **Vector-index settings, and a reset that asks twice.** Settings now has a
  vector-index section: the resolved configuration, the device, the stored
  spaces and the index's six build keys, with the engine's new value read back
  after a write. Resetting vector spaces first asks the engine for a preview
  that lists every matched space, deletes nothing before the reader confirms,
  and deletes exactly the set of ids that was confirmed; a set that changed in
  between is refused as a whole, so nothing is deleted.
- **MCP servers and hooks are editable on the settings page.** The agent's
  stored MCP servers can be added, edited and removed, with stored values shown
  or hidden, and the hooks configuration can be edited for the user, project
  and project-local layers. A save reads the stored list back; a layer the host
  cannot write is drawn read-only, and a host with no write verb says so
  instead of drawing a control that does nothing.
- **Recall words run from the composer in both shells.** `/recall` and
  `/memory recall` answer `status`, `on`, `off`, `build` (the transcript index
  passive search reads) and `config`, and `/recall embedding` answers its
  switch, status, connection (weight and depth), stored spaces, build, six build
  keys and device, with `--json` printing the engine's own structured answer.
  Both shells run the same words and print the same refusals for the ones this
  build does not run.
- **The maintenance words reach their records.** `/maintenance feedback` builds
  one masked report from recorded diagnostics and saves it to the local log;
  `bg` lists the engine's background shells and offers the stop; `workflows`
  lists the retained runs with their agents and token usage; `sessions` opens
  the hidden records read-only.
- **The usage section says what it is and what it is not.** It names the
  engine's usage ledger as its source and the agent's cumulative ledger rows as
  its dimension, says the ledger keeps no run id so no figure belongs to a run,
  and states that a missing cost figure is not zero cost. A shell that cannot
  read the ledger says the capability is missing instead of hiding the section.
- **A conversation footer lists its workflow runs.** The conversation page
  draws the runs the engine retains for it; when the engine lists none the
  footer draws nothing, and a run it no longer lists is named as such instead
  of disappearing silently.
- **Engine system reminders are a display preference.** The reminder blocks the
  engine injects are hidden by default; `/config system-reminders on` shows
  them, `off` hides them and `status` reads the stored value. The engine
  receives the reminders either way, so this changes what the window draws and
  never what the agent sees.
- **The reminder switch is reachable without the composer.** Both shells now
  draw it in the conversation footer, beside the blocks it governs. It is drawn
  while the preference is off as well, because the default is off and a control
  that appeared only with the blocks would leave no way back. The footer paints
  only the value the host read back -- a refused write leaves the switch where
  it was, with the host's sentence beside it -- and says the value is this
  build's default until a stored one has been read.
- **A vector-index build can outlast the window.** In both shells,
  `/recall embedding build --keep-after-exit` (also
  `/memory recall embedding build`) asks the engine to keep building after the
  window closes. The signed build input declares only the build mode, so the
  option travels as the wire field `keep_after_exit`, and the build
  acknowledgement has no field that repeats it: the receipt says the request
  carried the option and does not claim the engine honoured it. The option is
  refused together with `--cancel`.
- **Stored vector spaces can be reset from the command line.**
  `/recall embedding reset [current|model|all] [--model <id>] [--confirm]`
  works in both shells. Without `--confirm` it asks the engine for a preview and
  deletes nothing. The confirm form first shows the shell's own native
  confirmation, then sends the same target and model with exactly the ids the
  preview returned; a target whose set changed in between is refused as a whole,
  and the command prints both id sets and says to preview again. A model target
  needs `--model`, and a call that removed nothing says so.

### Changed

- **Agent is a product term.** The setup guide, settings and recall pages keep
  "Agent" untranslated in Chinese; "subagent" keeps its existing term.
- **Desktop workspace upgrade.** The page tray and action search take over
  from the window's general page picker. On startup, old starter layouts
  remove sample tabs and keep recoverable user tabs. Sidebar visibility
  moves into Desktop preferences.
- **The Desktop developer start works on a workspace the Electron runtime cannot
  start from.** On some protected trees the installed runtime exits with
  `STATUS_BREAKPOINT` before any application code runs, while the same binary
  started from a copy elsewhere works. The start command now retries once from a
  cached copy of the runtime kept outside the checkout; the build, its data paths
  and the engine stay where they were, and a normal machine keeps the single
  launch it had.

- **Desktop settings.** Navigate by app and engine, agent, or conversation.
  Providers shows saved connections and lets you search the catalogue when
  adding a connection. Choose an initial model when creating an agent.
  Opening Settings from a conversation identifies it as the settings target.
- **Desktop composer.** The row below the input offers model and reasoning
  controls alongside the attachment button and context reading. The legacy
  default conversation uses the agent model, and the picker identifies that
  scope before applying changes.
- **Desktop agent switcher.** The top bar uses the agent name on one line.
  The dropdown labels its purpose and marks the selected agent.
- **Desktop agent layouts.** Tabs, splits and sidebar arrangements are saved
  for each agent in each engine home. A card's arrow points to its destination.
- **The conversation, settings and context pages are one body in both shells.**
  The VS Code panel now draws the same reading column as Desktop for a
  conversation, the same grouped App & engine / Current agent / Current
  conversation settings page, and the same grouped context reading. A page is
  changed in one place instead of two drawings kept in step by hand.

### Added

- Open the Search page from the Desktop command palette with **Search
  conversations**. The page opens as the focused tab with no conversation
  pinned, and choosing the entry again focuses that tab instead of opening a
  second one.

### Changed

- **The settings autostart switch says which state the machine is in.** Every
  `enabled: false` reading used to be drawn as "no task is registered", which also
  covered a failed Task Scheduler query and a same-name task owned by another
  launcher. The section now draws the machine's own verdict — registered, absent,
  stale or unknown — and says "cannot tell" when the host reported no state,
  quoting the host's sentence beside it. `enabled` is unchanged for callers that
  still read it.

- **A page refilled for another conversation now reads that conversation.** In the
  editor, a page panel refilled with a different conversation's parameters kept the
  directions it built when it was first opened, so a page opened for one
  conversation and then for another kept reading and stamping the first one --
  the memory page drew the first conversation's agent and graph with no warning.
  A refill that changes the pair a page presents now replaces those directions
  before the reloaded document is announced, and a refill inside the same
  conversation keeps them.

### Fixed

- **Memory codec, topic divider anchoring, proportion bar overflow, layout saving,
  and conversation scroll restoration.** Fixed memory-list codec decoding when
  envelopes are unwrapped, corrected topic divider placement relative to turns,
  prevented narrow proportion-bar slices from overflowing or cluttering tight
  segments, resolved Dockview-to-`LayoutDoc` serialization rejections on split
  trees and duplicate hidden tab ids (with validation failure logging), and
  preserved conversation scroll positions when switching away and back.
- Commands typed in a pinned conversation act on that conversation. Rename,
  fork, branch-and-ask and `/resume` use the pinned pane's own agent even while
  the window shows another agent, instead of refusing or resolving against the
  window's list.
- Loading an agent profile switches the window to the agent the profile names,
  and says so when the window does not move.
- Free text that contains flag-shaped words, such as `--force` in a sentence, is
  no longer rejected as an unknown flag; declared options are still validated.
- **`/schedule autostart on`, `off` and `status` run.** The word was declared but
  refused. It now reads the login item, registers it, or removes it, through the
  same host the settings page uses, and reports the host's own three states
  honestly: registered, not registered, and unknown when the task query itself
  fails, which is no longer shown as "not registered". A write counts only when
  the read-back matches what was asked.
- **The queued notice clears when the turn really ends.** "Received, starting this
  turn" used to stay on screen after a turn that failed before its first token,
  because the only thing that cleared it was the text growing a streaming block.
  It now clears when the engine reports that conversation's queue is empty, so a
  failure, a late failure from an earlier turn, and a history page load no longer
  leave it behind.
- **`/topic list`, `/topic search` and `/topic mark` run.** The three words were
  declared but refused; they now read this conversation's topic markers, search
  every topic the agent has recorded, and write the signed `/topic <title>
[summary]` marker, in both shells. A quoted title may be followed by a
  summary, and an unquoted line is the whole title. A write reads the marker
  list back and says whether the marker the engine named is in it; a refusal
  keeps the host's own sentence.
- Enter in the message box sends the message instead of accepting the highlighted
  completion, in a command name, after a command and a space, or anywhere else.
  Tab, a click, or the arrow keys followed by an explicit accept still complete,
  Shift+Enter still starts a newline, and Enter during an input-method
  composition still belongs to the input method.
- A settings page opened from a conversation keeps answering for that
  conversation after a window reload or when the reader switches between open
  conversations, instead of falling back to the window's own conversation.

- A Mod command that only prints output leaves the conversation idle after
  completion. The VS Code conversation tree and concurrent-work count reflect
  actual conversation turns.

- **Workspace unread badges.** Desktop and VS Code keep unread counts separate
  when agents have legacy conversations with the same identifier.
- **VS Code conversation tree.** Pinned conversations count toward the 500-row
  limit, keep their priority, and leave a search availability explanation when
  more conversations exist.
- **VS Code conversation drafts.** Rejected sends preserve the draft, and a
  delayed draft response cannot replace the text of another conversation.
- **Desktop first message.** Creating a conversation from the workspace
  initializes a new agent's first conversation before opening the composer.
- **Desktop settings.** The model list shows each model the engine offers once,
  rather than one row per reasoning-effort variant that reads the same. When the
  engine refuses a change, the screen shows the engine's reason instead of only
  a generic refusal. The setup guide and settings translate their engine-home
  messages instead of showing English placeholders.
- **Desktop first chat.** After setup opens a conversation, the guide closes
  and focus moves to its composer. Tabs show conversation names when available,
  and context readings stay with the selected conversation and agent. Startup
  waits for the initial settings reads when the engine is still connecting.
  Setup opens one provider connection form at a time.
- **Desktop drafts and attachments.** A normal quit saves the latest draft edit.
  Switching engine homes keeps each home's drafts separate.
  Text files accepted by the file picker can be previewed before sending, and an
  attachment still loading is cleared when its conversation's last view closes.
- **Conversation controls.** A delayed send acknowledgement leaves Stop
  available while a response streams. The Desktop agent picker and overflow
  menu return keyboard focus to their trigger when dismissed.
- **The context page's "open the compaction panel" entry opens the panel and it
  stays open.** It used to flash and vanish: opening the conversation page
  activated its tab, the shell saved that as a layout change, and the frame
  rebuilt the whole dock from the saved document, which remounted the page and
  dropped the one-shot request. Bringing a tab to the front no longer rebuilds
  the dock, so a page keeps its state when its tab is activated.
- **The "context x%" figure in a conversation opens the context
  page.** It is a real control now: Tab reaches it, it draws the shared focus
  ring, Enter or Space works, and it carries both the figure and the action as
  its accessible name. It used to be a bordered figure that looked pressable and
  did nothing.
- **The usage section keeps up with the conversation.** A turn ending is the
  moment the engine's ledger row is written, and the read issued on that edge
  could reach the engine first and show the previous total. One follow-up read a
  moment later closes the gap, so an open context page shows a finished turn's
  usage without reopening it.
- **In the editor extension, the context page belongs to the conversation it was
  opened from.** `/context` and `/usage` typed in a second conversation's tab used
  to show the window's primary conversation's figures; each conversation now gets
  its own context tab and its own reading. The page also offers the compaction
  entry, and hides the usage section when the shell cannot read the aggregate
  instead of drawing an untranslated error.
- **A context-window write is refused unless the pane asking for it is the pane
  bound to that conversation.** The route used to validate only the shape of the
  request.
- **A context share is never divided by an engine fallback.** The ceiling now
  comes only from a conversation's own setting, the agent's model settings, or the
  model catalogue; the engine's `llm_config` default (128000) is no longer read,
  so a known window is not replaced by a number nobody set.
- **A scheduled-task reading survives a non-English account or path.** The
  autostart read decodes the task definition from the byte-order mark the system
  writes instead of assuming UTF-8, so a home under an accented or CJK user-data
  path is read back as its own registration rather than as another launcher's
  task. A definition that cannot be decoded is reported as unreadable instead of
  as a different account.
- **The context page agrees with the window a turn is actually given.** The
  ceiling is now the tightest window any layer states — the conversation's own
  setting, the model catalogue, or the agent's recorded configuration — because a
  turn cannot be given more than the smallest of them; for a local endpoint the
  engine computes it as the smaller of the configured window and the served one.
  The source row names the layer that supplied the number. Where the agent's
  record said 128000 while every turn was served 4096, the page used to draw an
  exceeded turn as a quarter of a window it never had. Where no layer states a
  window, the page still says the limit is unknown rather than inventing one.
- **Provider changes refresh the model list.** Connect, disconnect, or replace a key
  in Settings to see the updated model list without reopening the window.
- **Opening a first conversation in Desktop** handles the initial connection delay
  when the engine has yet to receive the request.
- **Composer keyboard input.** Submitting a command with invalid arguments
  keeps the draft intact and explains the error. Chinese input method
  candidates stay in the focused composer until the reader chooses one.
- **Windows engine restarts** recover profiles left with a read-only engine
  token. The token remains accessible only to its owner.
- **A window that sent the first message in a fresh home** kept reporting its
  conversation as unavailable until it was reloaded.
- **A compaction answer whose verdict was not a real boolean** was read as
  success, so a refused compaction could be shown as a preview of nothing.
- **Streamed text no longer doubles** when the same frame reaches the renderer
  twice.
- **A draft still waiting out its debounce is written** when the conversation
  changes, instead of being dropped.
- **The window's conversation is no longer saved into the layout**, so a restored
  tab follows the window it is in rather than the one before it.
- **Shared drafts are bounded**, so a long session no longer holds every
  conversation it ever showed.
- **The VS Code first-run guide keeps the engine-home controls.** With no agent
  yet, the guide shows the current home and can adopt the terminal home or
  choose another folder, alongside the editor's own Engine path and Notification
  settings. The agent-list read that chooses the guide is bounded now, so a read
  that never answers opens the ordinary settings page with the failure and a
  retry instead of a loading line that looks like a hang. The ordinary grouped
  page still has exactly one engine-home location, inside its Engine group.
- **VS Code conversation model picker.** The composer now loads the engine's
  model list and reads back the active model after a change.
- **The Desktop autostart switch now reads the state of the engine home the
  window actually opened.** It used to report that it could not resolve the
  home, so the switch never showed whether that home's scheduled tick was
  registered.

### Removed

- **The editor panel's separate page bodies.** The flat settings page, the
  classic conversation list and the classic context arrangement it used to draw
  are gone; both shells mount the shared body for those pages. The same provider
  form, conversation actions and context figures remain reachable; only the
  second drawing was removed.

## [0.1.0] — unreleased

The version the current build produces. No tag has been created for it yet:
this section was written when the file was introduced and summarises the
history up to `903e27f` (2026-11-19). It is the only section that is a summary
rather than a release note; every later section is appended at release time.

### Added

- **Pattern gallery.** One page shows every basic component in the four states a
  page chooses between, plus the four surface slots and the shared empty,
  loading and error blocks. Its toolbar switches theme, contrast and text size;
  the choice applies to both pages at once and survives a restart.
- **Conversation history.** The conversation page reads one page of messages for
  the conversation the running engine reports and offers "load older", with
  explicit loading, empty and error states. Reading only: there is no composer
  and nothing streams.
- **Message rendering.** A turn, a fenced code block that wraps, a collapsed tool
  call with its arguments one expansion away, collapsed reasoning, an error's
  original text, and a visible placeholder for a block type this version does not
  recognise.
- **A waiting approval can be answered.** The engine asks before it changes
  anything on the machine, and a strip now appears with the tool it wants to run,
  its raw arguments, the path it says is blocked, which tool call above the
  request belongs to, the options the engine itself offered, and a separate
  deny. A request the engine attached no option to can still be allowed for that
  one call. Refusing lets the turn continue; approving runs the command. Working
  in the desktop shell; the editor panel has the same wiring but has not been
  walked through the same steps.
- **A directory in use is explained.** Starting a second instance on a home
  another instance holds names that instance and the directory, and offers
  "choose another directory" or "quit"; the first instance is unaffected. The
  editor shell reports the same cause in its fault surface.
- **Screenshot comparison.** `pnpm ui:shots` captures the gallery in a real
  browser, and `pnpm ui:shots:compare` compares the capture byte-for-byte with a
  committed baseline, refusing to call a browser upgrade a regression.
- **One display-density axis.** Small, medium and large text sizes, with spacing
  that scales with them, stored per shell and applied before the first paint.
- **The panel shell reads history too.** The editor shell's panel resolves the
  same conversation, reads a page of messages in its host process and shows them
  in the same page, with the same gallery and the same three axes. It takes its
  engine directory from the `haruyuki.enginePath` setting.
- **Desktop shell (Electron).** Opens a window that verifies its bundled engine
  at start-up; a dockable page frame whose layout survives a restart, with panes
  registered for navigation, conversation, files and terminal (the first three
  are samples with example content); a crash page and a diagnostics surface; a
  menu with the standard edit and help entries.
- **Terminal page.** Each terminal tab is one engine session; input and output
  travel over the render bridge's command channel and its stream channel, and a
  session starts when the engine is ready. With no engine the page says so
  instead of showing a blank surface.
- **About window.** Application version, engine version and origin, the result
  of the last start-up verification, the runtime environment, local entry
  points for the licence documents, and the repository and feedback links. It
  works offline.
- **Check for updates.** A button in the about window that goes online only
  when clicked and distinguishes its outcomes, including "quota exhausted" and
  "network unavailable"; neither of those is reported as "up to date".
- **Engine hosting.** Spawn or attach to the engine program, discover its port,
  authenticate with a short-lived token, complete the handshake, watch it for
  silence and unexpected exit, and shut it down without leaving orphans.
  Failures are classified (spawn, port, authentication, protocol, timeout) so a
  surface can say what happened.
- **Reconnect and replay.** A bounded reconnect state machine per agent, with a
  replay pass after a resync, a visible gap record when content may be missing,
  and a degraded state that allows reading while refusing sends.
- **Command dispatch.** Callers name a capability; the wire command id is
  resolved from a generated map, so a shell never spells one.
- **Render bridge.** A flat JSON frame envelope on three channels (control,
  stream, bulk), a single sequencer, a handshake, and a byte-count
  acknowledgement path for terminal output.
- **Session model.** One immutable store folding engine events into entity
  maps, read through selectors; idempotent ingestion and stale-frame rejection;
  an approval table keyed by request id with pending, decided and expired rows.
- **Editor shell (VS Code).** An activity-bar view, a panel, a webview host and
  a forked core child process that owns the engine; a fault surface that says
  why the panel has no engine and keeps the frame; editor theme and locale are
  followed.
- **Design system and localisation.** Shared components, design tokens, and two
  translation catalogues checked for completeness and agreement.
- **Packaging and release.** One command builds the Windows directory package
  and zip; the Linux single-file package is produced inside a container with
  survival and paint probes; a manifest records every artifact and two hash
  tables that must agree; a packaged build can be verified end to end.
- **Gates.** Package boundaries, import direction, module ownership and cycles,
  private-identifier leaks, frame type literals, capability ids in shells,
  contract artifacts against their generators, design tokens, catalogues,
  recorded fixtures, file size, coverage numbers, and the gates' own red/green
  fixtures.
- **Public documentation.** Bilingual READMEs, and the maintainer documents
  this file belongs to: `ARCHITECTURE.md`, `CONTRIBUTING.md` and `AGENTS.md`,
  with the generated command tables and the public-docs check behind them.

### Fixed

- The editor shell answers the panel's handshake, keeps a dead engine visible
  instead of leaving the frame silent, offers a retry when a stopped engine
  comes back, and gives a refused folder its own kind of failure.
- The application menu no longer opens with a divider, and there is one way into
  the about window instead of two.
- The release command refuses contradictory platform flags instead of producing
  a manifest that answers the same question twice.
- The window no longer stays blank when the renderer bundle pulls a
  Node-only module in through a value import.
- Choosing another directory after a refusal now restarts the runtime and the
  window learns about it, instead of leaving the application believing the
  engine is down until a reload.
- Switching the theme from a page recolours the dock as well, instead of leaving
  light text on light panels.
- A failed "load older" keeps the conversation on screen and reports the failure
  next to the control that caused it.
- Switching theme, contrast or text size inside a page now repaints the dock too,
  and the panel paints the pair it remembers even when the host answers before
  the panel's first frame.
- A step of an answer that the engine resends from the start keeps the place the
  reader first saw it in, instead of moving to the end of the conversation and
  putting an intermediate step after the step that followed it.
- Approving a request no longer leaves the strip saying it is still being
  approved. The answer ends the wait when it is given, rather than when the tool
  happens to finish, and a waiting request is no longer discarded because a
  device snapshot stopped mentioning it while the engine was between states.
- "Allow just this once" is offered even when the engine attached its own standing
  option, instead of only when it attached none.
- A tool call that needs no approval is drawn as running rather than as waiting
  for an approval that will never appear.
- A tool call's result is drawn when it arrives. The card used to stay on
  "running" for good, because the engine marks the call's message finished when
  the call is asked about, so the result arrived for a message already closed.
- A call that is still running can be expanded to read its arguments, so a command
  that hangs can be looked at instead of leaving only a label on screen. A call
  still waiting for approval stays one line: it has produced nothing yet, and its
  arguments are already on the strip.
- A topic divider is drawn where the marker was set, not at the position the
  engine rewinds to when it decides where to cut the context.
- In the desktop shell, a turn that produces no streamed text now refreshes the
  subagent runs and the topic index when the turn ends, so a divider appears
  without a restart. The panel still refreshes on the text edge; see "Not yet".

### Not yet

- The file tree and editor, and the settings page.
- The main window's top bar is mounted, but its check-for-updates entry is not
  wired; the check is reachable from the Help menu.
- The navigation and file-tree pages are sample pages with example content, not
  real data. The conversation page reads history and can send; what it still
  cannot do is show a topic drawer, a subagent tree, a compression panel, or
  expand the queue — each belongs to a later increment.
- An approval whose answer the engine is still holding is asked again after a
  restart, but the six-step walkthrough in the panel shell has not been done: the
  approval strip is exercised by tests there, not by a person.
- A turn that produces no streamed content does not make the panel re-read the
  subagent runs and the topic index, because that refresh hangs off the edge from
  streaming to not-streaming. The next conversation switch catches it up.
- The panel's arrangement lives in memory only: closing the panel or reloading
  the window returns to the default one. Its theme, contrast and text size are
  remembered.
- The editor shell's webview keeps its layout in memory only; a reload returns
  to the default document.
- Automatic updates, automatic downloads and automatic restarts are not
  implemented and are not planned; the update check runs once, on request.
- The Linux single-file package is unverified on a real desktop: only the
  container build, process survival and unpacking have been checked.
