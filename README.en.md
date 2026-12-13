# Haruyuki Desktop

English · [简体中文](README.md)

> [!WARNING]
> **AIGC Statement & Usage Notice**
>
> Large parts of this project's code and documentation are generated with AI assistance and then reviewed, adjudicated, and verified by human maintainers. AI-generated content may contain logic errors, stale details, or security defects; this project is provided **"AS IS"**. Please review, test, and evaluate risks yourself before use or redistribution, and report issues in the repository's issue tracker.

## 1. What This Project Is

**Haruyuki Desktop provides the official Electron desktop application and VS Code extension for the local-first companion agent runtime [Haruyuki](https://github.com/TZYLT/haruyuki), built over one shared protocol, session core, and UI package.**

Haruyuki is designed around long-term companionship and local ownership—featuring prefix freezing, topic-guided compaction, a Git-backed MemFS memory store, passive/vector recall, and background reflection/Dreaming. Because a terminal UI alone becomes crowded for extended daily workflows, Haruyuki Desktop turns the runtime into a visual workspace for chatting, inspecting memory and context cost, and managing agents entirely on your own machine.

### Goals

| Goal                                   | What it means                                                                                                                                                                                       |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Capable, everyday dual shells**      | More than a plain chat window: covers conversation, split reading, memory palace, topics, schedule, Dream, search, terminal, and settings, sharing the same page bodies across Desktop and VS Code. |
| **100% local and self-contained**      | Zero cloud services and zero outbound telemetry. Agent state, memory repositories, secrets, drafts, and diagnostic logs stay on your machine.                                                       |
| **Clear visualization & daily polish** | Ships theme tone presets, crisp Markdown/math rendering, and GUI-first visualizations for context composition, usage heatmaps, MemFS commits, and per-turn metrics.                                 |

### Core Highlights

| Feature                                      | Summary                                                                                                                                                                                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unified Desktop & VS Code shells**         | Electron Desktop and the VS Code extension share `@haruyuki/protocol`, `@haruyuki/core`, and `@haruyuki/ui`, reading the same local history and engine homes.                                                                                                    |
| **Visual Context, Usage & Turn insights**    | Shows a 3-part context composition bar below the composer; the **Context & Cost** page renders a hero usage figure, a 4-week activity heatmap, proportion bars, and detailed breakdowns; Desktop side rails feature live **Context & Turn** and **MemFS** cards. |
| **Flexible workspace & split reading**       | Desktop supports fast agent switching, draggable side-rail cards, split panes for the same conversation with scroll-position restoration, and per-agent layouts/drafts; VS Code restores open conversations and domain tabs across reloads.                      |
| **Rich conversation & safety controls**      | Streaming Markdown with KaTeX mathematical typesetting, collapsible long replies, tool execution details with explicit single-use vs. confirmed standing approvals, read-only subagent transcripts, and inline system-reminder toggles.                          |
| **Memory, topics, recall & automation**      | Built-in UI and slash commands for MemFS browsing, memory palace graph & backup-guarded reset, topic markers & preview-first `/compact`, vector recall builds/resets, scheduled tasks, and on-demand Dream runs.                                                 |
| **Themes, tone presets & integrated chrome** | **Settings → Display** includes light/dark, contrast modes, and Neutral / Warm / Snow tone presets, paired with an integrated theme-synced window titlebar on Windows.                                                                                           |

## 2. Current Status

This section reflects `main@65276803` on the main branch (version `1.1.0`). Full release details are recorded in [`CHANGELOG.md`](CHANGELOG.md). Every item sits in one of three states:

- **Available** — implemented, wired, and usable in packaged artifacts or local builds;
- **Shell only, not wired** — UI or layout scaffold exists without live backing data or entry;
- **Not started** — not implemented yet.

**Available**

- **Electron Desktop workspace & VS Code extension**: choose or create an engine home directory, connect model providers (e.g., DeepSeek) in Settings, create/switch agents, manage conversations, attach images or previewed UTF-8 files, and retain per-agent tabs, splits, rail layouts, scroll positions, and drafts.
- **Full conversation & slash-command workflow**: Enter-to-send / Shift+Enter newline (IME-safe), stream cancellation, pre-compaction history paging with auto-load on scroll-to-top, topic dividers, tool approval confirmation, and the full `/` command tree (`/compact`, `/context`, `/usage`, `/topic`, `/search`, `/memory`, `/recall`, `/schedule`, `/dream`, `/config`, `/cd`, `/reload`, `/maintenance`, etc.).
- **Domain pages & side-rail cards**: Search, Schedule, Memory (Desktop adds the palace graph and the backup-guarded reset; the VS Code Memory page is read-only and draws no reset control), Topics (with preview and export), Dream, Context & Cost, and grouped Settings (recall, vector index, MCP servers, hooks, and scheduled-tick autostart) are wired in both shells; a Terminal page exists in Desktop only (VS Code offers the native **Open Terminal in Session Directory** command instead), and Desktop side rails include live **Context & Turn** and **MemFS** cards.
- **Desktop file tree and memory** — open memory files for the current agent directly from the folder tree. The graph keeps its scale when the pane resizes, and the file list below scrolls independently.
- **Reproducible packaging & offline diagnostics**: single-command Windows Desktop `.zip` packaging (with bundled verified engine) and VS Code `.vsix` build, offline About dialog with local legal documents, and on-demand update checking.
- **Search date range and the conditions an empty result restates**: the Search page narrows a search with a start and an end date, either of which may stay empty for a half-open range; a date it cannot read and a start that falls after the end are refused before sending with an inline message, Clear dates drops both, and searching again returns to the conditions without dates. An empty or failed search repeats the query, scope and dates in one line; a result opens its conversation at that message with Enter, and a message that no longer exists is reported instead of moving the reader.
- **Opening a topic where it sits in the conversation**: every Topics row offers Open, which switches to that conversation and lands on the topic's message; when the marker's anchor is no longer on the current page the shell falls back to the engine's topic boundary and says so, and a topic that can no longer be opened is reported without moving the reader.
- **Editing a scheduled task, its run records and its last result**: a task row edits name, description, schedule expression, zone, recurrence, conversation, permission, catch-up, timeout, wait and prompt/command, sends only the fields that changed and refreshes from the engine's read-back. Every task opens its run records (time, outcome, run id, the engine's own reason or summary, duration, paged), and the row states one of four last-result values (succeeded, failed, skipped, no record) plus a counted failure total; both shells open a chosen run directly (an ordinary record opens its conversation, a hidden record opens the read-only reader). Rows and both forms say a scheduled run is unattended — a tool that needs approval is refused — and the zone is checked against the IANA names this runtime knows before sending.
- **Quota, pending context changes and MemFS on the Context & Cost page**: the Plan quota section appears only when the host reads a reliable source, then shows the plan, each window's used percentage and reset time, and whatever credits and spend limit the account actually reports; an unconnected account, an unsupported target, a refusal or a failed read is explained without inventing figures. Pending context changes compares the live tool declarations with the frozen context prefix, reports whether the memory half registered a change and states that uncommitted memory working-tree changes are not counted; both shells also show the MemFS memory size, the last seven days' commits and the latest commit's file.
- **Desktop file tree and read-only viewer, both shells' concurrent-work page and memory diff**: the Desktop right rail's Files card switches between the project and memory sources, expands folders level by level and locates a path, opens the read-only Viewer page on file selection and promotes directly to the center Files page; both shells' Concurrent work pages (opened via `haruyuki.openConcurrency` in VS Code) list queued turns (each removable, distinguishing a dequeue, a cancellation and a turn no longer queued by the engine's answer) and running subagents (tokens and duration, with a readable transcript), while the Desktop rail card shows both counts; the Desktop Memory page lists a selected file's commits and renders version diffs. VS Code has no file tree or read-only viewer; those operations are native commands (open a terminal in the session directory, open the agent's memory folder).
- **Desktop terminal working directory and recycle**: before the first process is created the terminal resolves and shows its working directory — the conversation's own directory first, the engine home when there is no conversation — and the toolbar displays that path; a new terminal can be created, switching back to the terminal tab hands it keyboard focus, and closing the tab recycles that terminal's process, with stop and reopen kept in the toolbar.
- **Cross-shell home-directory takeover and reconnect**: when another host holds the engine home, Desktop surfaces startup holder dialogs, the conflict page's holder details, inline two-step confirmation to take over (killing only the holder's `enginePid`) and reconnect; VS Code wires `haruyuki.takeOverHome`, the takeover flow and taken-over disconnect guidance; bilingual error copy covers missing `enginePid` and refusal states.
- **Native VS Code commands and actionable notifications**: the command palette opens an editor terminal in the conversation's working directory (focusing an existing one for that directory), opens the agent's MemFS memory folder, and brings the extension's Haruyuki output channel on screen (`haruyuki.openLogs`), explaining when no engine, agent or usable path exists; five events — a pending approval, a failed scheduled run, a completed dream, an unavailable engine and a new version — raise actionable notifications, on by default and mutable per event (muting suppresses the toast but keeps the record), and a click opens the conversation, the Schedule page, a reconnect, the output channel or the release page; the failed-run and completed-dream notices come from a low-frequency background read rather than from an open page; update checking stays manual with no background polling.

**Shell only, not wired**

- **Sample placeholder pages**: the navigation demo page registered in the frame renders labeled sample data; the old static sample file-tree tab is now served by the real Files page, so that page id opens a real tree.
- **VS Code inner tab/split chrome**: panel arrangement stays delegated to VS Code editor groups; several secondary surfaces (such as the VS Code cumulative usage section, panel approval flow, and real-window walkthroughs of domain pages) rely on host/component test coverage rather than an interactive desktop walkthrough.
- **VS Code open-file and side-by-side-diff commands**: both commands open any file and a two-sided diff, but they are configured to stay hidden from the command palette for programmatic use only.

**Not started**

- Editing and saving files inside the built-in file page (the tree and the Files page are read-only today).
- Registering the GUI window itself as an OS login item (Settings autostart manages only the engine home's scheduled-tick task).
- Unscoped cross-home search across all arbitrary agents (search widens only to host-verified agent sets).
- Automatic background downloads or silent self-updates.

## 3. Quick Start

### End Users

- **Desktop (Windows)**: download `Haruyuki-1.1.0-win-x64.zip` from Releases, extract it to an empty folder, and double-click `Haruyuki.exe`. If Windows SmartScreen prompts on first launch, choose **More info → Run anyway**.
- **Desktop (Linux)**: No AppImage is included in v1.1.0. See the build instructions below.
- **VS Code Extension**: install `haruyuki-1.1.0.vsix` via **Extensions → Install from VSIX...** or `code --install-extension haruyuki-1.1.0.vsix`. Set `haruyuki.enginePath` in VS Code settings if the engine is not on `PATH`.

**First-time setup in 3 steps**:

1. Open **Settings** (gear icon on Desktop, or **Open Haruyuki Settings** in VS Code) to confirm your engine home and add a model API key under **Providers**.
2. Select or create an agent under **Agents** and pick its initial model.
3. Open a **Conversation** tab and start chatting; type `/` to explore available commands, or inspect model, reasoning effort, and context occupancy below the composer.

### Maintainers / Build from Source

1. **Clone and install dependencies** (Node >= 24, pnpm `10.24.0`):

   ```bash
   git clone https://github.com/TZYLT/haruyuki-gui.git && cd haruyuki-gui
   corepack enable pnpm --install-directory "$(dirname "$(command -v node)")"
   pnpm install --frozen-lockfile
   ```

2. **Run in development or build the extension**:

   ```bash
   pnpm --filter @haruyuki/desktop build && pnpm --filter @haruyuki/desktop start
   pnpm vscode:build
   ```

3. **Build release packages**:

   ```bash
   node apps/desktop/scripts/release.mjs --win-only        # Windows zip + manifest + checksums
   node apps/desktop/scripts/release.mjs --skip-bundle     # stop after runtime tree and lock
   bash apps/desktop/scripts/verify-linux-package.sh       # Linux AppImage inside container
   ```

   > On Windows, pass `--win-only` and do not combine it with `--linux-not-built=...`. Packaged outputs land under `apps/desktop/release/` (`Haruyuki-<version>-win-x64.zip`, `SHA256SUMS`, `release-manifest.json`). Creating tags and uploading GitHub Releases is performed manually by maintainers.

### Command reference

<!-- BEGIN GENERATED:commands -->

**Package scripts (the `scripts` of the root `package.json` and of every `apps/*/package.json`, in declaration order)**

| Command                                                   | Purpose                                                                                                                                                                                | Exit code                                                                                                                                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                          | type-checking for every workspace package plus the gate scripts                                                                                                                        | `0` clean; non-zero type or config errors (tsc's own code)                                                                                                                                      |
| `pnpm lint`                                               | ESLint over the whole repository                                                                                                                                                       | `0` clean; `1` warnings or errors; `2` ESLint's own config or argument error                                                                                                                    |
| `pnpm verify`                                             | every gate, the default segments, in one run                                                                                                                                           | `0` all green; `1` at least one segment failed; `2` the aggregator itself is broken                                                                                                             |
| `pnpm verify:full`                                        | adds the three repository discipline checks (file size, cycles, module ownership)                                                                                                      | same as `verify`                                                                                                                                                                                |
| `pnpm contract:update`                                    | regenerate the contract snapshot from an engine tree; it needs an explicit `--engine <dir>`, and the alias in `package.json` supplies none, so running it as-is exits as a usage error | `0` written and self-checked; `2` bad input, a missing flag or a degraded snapshot (nothing written)                                                                                            |
| `pnpm contract:check`                                     | contract artifacts still match their truth sources (`contract:diff` and `contract:generate` also exist)                                                                                | `0` consistent; `1` a drift was found; `2` bad input or a usage error                                                                                                                           |
| `pnpm tokens:check`                                       | design-token and palette consistency                                                                                                                                                   | `0` clean; `1` a violation; `2` the gate itself is broken                                                                                                                                       |
| `pnpm i18n:check`                                         | catalogue completeness and consistency                                                                                                                                                 | `0` clean; `1` a violation; `2` the gate itself is broken                                                                                                                                       |
| `pnpm fixtures:check`                                     | shape and header of the recorded fixtures                                                                                                                                              | `0` clean; `1` a violation; `2` the gate itself is broken (`--help` exits `0`)                                                                                                                  |
| `pnpm ui:e2e`                                             | layout and localisation checks in a browser                                                                                                                                            | `0` clean; `1` a violation; `2` no usable browser, or the script is broken                                                                                                                      |
| `pnpm ui:shots`                                           | capture the pattern gallery with Edge (states × themes × densities), optionally comparing byte-for-byte against the committed baseline                                                 | `0` captured, or identical to the baseline; `1` a difference from the baseline; `2` no usable browser, a missing baseline, or a browser version that differs from the one the baseline recorded |
| `pnpm ui:shots:compare`                                   | capture and compare directly against the baseline in `fixtures/page/shots/`, writing the capture under `.tmp/`                                                                         | the same codes as `ui:shots`                                                                                                                                                                    |
| `pnpm perf:check`                                         | five performance baselines; over 1.5x the target is a warning, over 2x is a failure                                                                                                    | `0` nothing over 2x; `1` a measurement is over 2x; `2` the script itself is broken                                                                                                              |
| `pnpm contract:diff`                                      | print the difference between two contract snapshots; one argument compares against the committed one                                                                                   | `0` no difference; `1` a difference; `2` bad input or a usage error                                                                                                                             |
| `pnpm contract:generate`                                  | regenerate the capability-to-wire-id map from the committed contract inputs                                                                                                            | `0` written; `2` the capability table is invalid or the input is broken (nothing written)                                                                                                       |
| `pnpm test`                                               | unit tests (vitest)                                                                                                                                                                    | `0` all passed; `1` a test failed                                                                                                                                                               |
| `pnpm desktop:smoke:supervision`                          | run the supervision probe on a real machine (forwards to `smoke:supervision` in `@haruyuki/desktop`)                                                                                   | `0` every required id passed; `1` a failure or a skip; `2` an artifact is missing (Electron binary, engine bundle, ...)                                                                         |
| `pnpm release:verify`                                     | judge whether a packaged artifact starts, paints a window and brings the engine to ready                                                                                               | `0` judged and passed; `1` judged and failed; `2` the script or its inputs are broken; `3` there is no packaged artifact to judge                                                               |
| `pnpm vscode:build`                                       | build the editor extension (forwards to `build` in `@haruyuki/vscode`)                                                                                                                 | `0` every target wrote its artifacts; `1` at least one target failed                                                                                                                            |
| `pnpm vscode:test`                                        | run only the editor extension's tests                                                                                                                                                  | `0` all passed; `1` a test failed                                                                                                                                                               |
| `pnpm hooks:install`                                      | point git at the versioned commit hooks (running it twice is a no-op)                                                                                                                  | `0` installed or already present; `1` not in a repository or the hook directory is unusable; `2` broken environment                                                                             |
| `pnpm record`                                             | record one real engine session as a replay fixture (needs a local engine and credentials)                                                                                              | `0` recorded; `1` the run failed or stayed incomplete; `2` a usage error or a missing artifact                                                                                                  |
| `pnpm b2:demo`                                            | run the engine client's acceptance demo (one scripted end-to-end scenario)                                                                                                             | `0` passed; `1` failed                                                                                                                                                                          |
| `pnpm terminal:probe`                                     | the terminal stack's version and wiring regression probe (the four xterm packages, the stylesheet, scrollback)                                                                         | `0` every claim held; `1` one did not                                                                                                                                                           |
| `pnpm --filter @haruyuki/desktop setup:electron`          | download the Electron binary by hand (the dependency here has no postinstall)                                                                                                          | `0` in place; non-zero the download failed                                                                                                                                                      |
| `pnpm --filter @haruyuki/desktop build`                   | build all three targets: main process, renderer and probe                                                                                                                              | `0` all three written; non-zero at least one failed                                                                                                                                             |
| `pnpm --filter @haruyuki/desktop build:main`              | build only the main process (esbuild)                                                                                                                                                  | `0` written; non-zero the build failed                                                                                                                                                          |
| `pnpm --filter @haruyuki/desktop build:renderer`          | build only the renderer (vite)                                                                                                                                                         | `0` written; non-zero the build failed                                                                                                                                                          |
| `pnpm --filter @haruyuki/desktop start`                   | open the window from a local build; when the installed runtime cannot start from this checkout, retry once from a copy outside it (developer path)                                     | the Electron process exit code                                                                                                                                                                  |
| `pnpm --filter @haruyuki/desktop typecheck`               | type-check this application alone                                                                                                                                                      | `0` clean; non-zero type or config errors (tsc's own code)                                                                                                                                      |
| `pnpm --filter @haruyuki/desktop build:probe`             | build only the supervision probe                                                                                                                                                       | `0` written; non-zero the build failed                                                                                                                                                          |
| `pnpm --filter @haruyuki/desktop package:dir`             | produce the Windows directory package with electron-builder (no archive, no manifest)                                                                                                  | `0` succeeded; anything else is electron-builder's own code                                                                                                                                     |
| `pnpm --filter @haruyuki/desktop smoke:engine`            | judge whether the bundled engine can be found and started                                                                                                                              | `0` passed; `1` failed; `2` the engine artifact is missing                                                                                                                                      |
| `pnpm --filter @haruyuki/desktop smoke:supervision`       | build and run the supervision probe on a real machine, judging the cleanup after an engine exit                                                                                        | `0` every required id passed; `1` a failure or a skip; `2` an artifact is missing                                                                                                               |
| `pnpm --filter @haruyuki/desktop verify:gui-host`         | run the host-API assertions inside a real main process                                                                                                                                 | `0` all passed; `1` one failed; `2` an artifact is missing                                                                                                                                      |
| `pnpm --filter @haruyuki/desktop verify:bridge-transport` | judge whether the render bridge delivers on all three channels frame by frame                                                                                                          | `0` all passed; `1` one failed; `2` an artifact is missing                                                                                                                                      |
| `pnpm --filter @haruyuki/desktop verify:bootstrap-error`  | judge whether the error surface holds and the window survives a failed start                                                                                                           | `0` it held; `1` it did not; `2` an artifact is missing                                                                                                                                         |
| `pnpm --filter @haruyuki/desktop verify:media`            | run the media and content-surface assertions in a real main process, without screenshots                                                                                               | `0` all passed; `1` one failed; `2` an artifact is missing                                                                                                                                      |
| `pnpm --filter @haruyuki/desktop verify:host-port`        | judge the host-port implementation in a real main process (directories, notifications, paths)                                                                                          | `0` all passed; `1` one failed; `2` an artifact is missing                                                                                                                                      |
| `pnpm --filter @haruyuki/vscode typecheck`                | type-check the editor extension alone                                                                                                                                                  | `0` clean; non-zero type or config errors (tsc's own code)                                                                                                                                      |
| `pnpm --filter @haruyuki/vscode build`                    | build the extension bundle and its webview artifacts                                                                                                                                   | `0` every target wrote its artifacts; `1` at least one target failed                                                                                                                            |
| `pnpm --filter @haruyuki/vscode test`                     | run the extension's tests only                                                                                                                                                         | `0` all passed; `1` a test failed                                                                                                                                                               |

**Repository script files (not reached through `package.json`; registered in `command-notes.json`)**

| Command                                             | Purpose                                                                                          | Exit code                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `node apps/desktop/scripts/manifest.mjs`            | rewrite the release manifest and the checksums alone (the single producer)                       | `0` written and both tables agree; `2` the inputs cannot describe a build                    |
| `node apps/desktop/scripts/release.mjs`             | one command, artifacts plus manifest (the exit-code semantics are in the prose below)            | `0` / `1` / `2` / `3`                                                                        |
| `node apps/desktop/scripts/verify-artifacts.mjs`    | judge whether there is an unpacked tree and at least one archive                                 | `0` present; `1` absent; `2` the release directory does not exist                            |
| `bash apps/desktop/scripts/verify-linux-package.sh` | produce the Linux single-file package inside a container, then run the survival and paint probes | `0` passed; `1` the artifact does not start; `3` this machine cannot do it (no Docker, etc.) |
| `node apps/desktop/scripts/verify-manifest.mjs`     | judge that the manifest matches the disk claim by claim and that both hash tables agree          | `0` they agree; `1` they do not; `2` there is no manifest to judge                           |
| `node apps/desktop/scripts/verify-round-one.mjs`    | judge whether the runtime tree and its lock are in place                                         | the same set as `release.mjs`                                                                |

<!-- END GENERATED:commands -->

## 4. Environment Requirements

Verified prerequisites for building and packaging from source:

| Requirement     | Value / Command                   | Notes                                                                                                             |
| --------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Node.js         | `>= 24` (tested `24.22.3`)        | Declared in root `package.json` `engines`                                                                         |
| pnpm            | `10.24.0`                         | Pinned via `packageManager`; enable via `corepack enable pnpm --install-directory <node dir>`                     |
| Electron        | Downloaded on demand              | No `postinstall` script; run `pnpm --filter @haruyuki/desktop setup:electron` if needed                           |
| Engine artifact | Matches `snapshot.json` pin       | For clone-pinned engines, place the reviewed build and `PROVENANCE.json` in `_research/engine-<version>/`         |
| Docker Desktop  | `>= 27.5.1` (WSL2 backend)        | Required only for building the Linux `AppImage` (`docker.m.daocloud.io/library/node:24-bookworm-slim` + GUI libs) |
| Network         | npmjs / GitHub / Electron mirrors | Required to install dependencies and fetch Electron binaries                                                      |

## 5. Repository Layout

- `apps/` — application shells: `desktop/` (Electron Desktop) and `vscode/` (VS Code extension)
- `packages/` — shared workspace packages: `core/` (session & engine client), `protocol/` (wire contracts & types), `ui/` (shared components, pages, and design tokens)
- `scripts/` — verification gates and self-tests invoked by `pnpm verify` / `pnpm verify:full`
- `fixtures/` — deterministic samples for gate and screenshot tests (not runtime data)
- Maintainer & legal files — `ARCHITECTURE.md`, `CONTRIBUTING.md`, `AGENTS.md`, `CHANGELOG.md`, `LICENSE`, `NOTICE`, `THIRD-PARTY`

Build and release artifacts (`apps/desktop/dist/`, `apps/desktop/runtime/`, `apps/desktop/release/`, `apps/vscode/dist/`) stay out of Git.

## 6. Artifacts, Verification, and Known Limits

- **Artifact names**: Windows `Haruyuki-1.1.0-win-x64.zip` (`Haruyuki.exe` at archive root), Linux `Haruyuki-1.1.0-linux-x86_64.AppImage`, and VS Code `haruyuki-1.1.0.vsix`.
- **Checksum verification**: match downloaded archives against `SHA256SUMS` (`Get-FileHash .\Haruyuki-<version>-win-x64.zip -Algorithm SHA256` on Windows, `sha256sum -c SHA256SUMS` on Linux). Binaries are unsigned; checksums verify byte integrity only.
- **Platform notes**: click **More info → Run anyway** on the initial Windows SmartScreen prompt; on Linux systems without `libfuse2`, install `libfuse2` or run `--appimage-extract` followed by `./squashfs-root/AppRun`.
- **Known limits**:
  - Linux `AppImage` artifacts are verified for process startup and archive unpacking inside the Debian container, not interactively on desktop distributions; clean-machine Windows first launch outside the build host also awaits independent testing.
  - Configuring a remote embedding endpoint for vector recall sends recall query strings to that endpoint; built-in and loopback endpoints make no external network calls.

## 7. Privacy, Data, and Documentation

- **Local by default**: conversation history, MemFS repositories, diagnostic/feedback logs, workspace layouts, and preferences are stored on local disk with zero telemetry or crash upload.
- **Documentation policy**: [`README.md`](README.md) and [`README.en.md`](README.en.md) match across contract sections and never cite internal identifiers; maintainer documents (`ARCHITECTURE.md`, `CONTRIBUTING.md`, `AGENTS.md`, `CHANGELOG.md`) are maintained in English only.

## 8. License and Notices

Licensed under **Apache License 2.0**; see [LICENSE](LICENSE).

- [NOTICE](NOTICE) carries required upstream and third-party attributions.
- [THIRD-PARTY](THIRD-PARTY) lists third-party components shipped in distributed artifacts (excluding dev-only dependencies).
- Packaged Electron apps also include `LICENSE.electron.txt` and `LICENSES.chromium.html`, plus the engine's `LICENSE`, `NOTICE`, and `THIRD-PARTY-NOTICES.md` under `resources/engine/`, all readable offline from **About Haruyuki**.

Unless required by applicable law or agreed to in writing, this software and all contributions are provided on an **"AS IS"** basis without warranties of any kind.
