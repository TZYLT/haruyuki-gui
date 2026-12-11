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

This section reflects `main@3de7a41c` on the main branch (version `1.0.1-preview`). Full release details are recorded in [`CHANGELOG.md`](CHANGELOG.md). Every item sits in one of three states:

- **Available** — implemented, wired, and usable in packaged artifacts or local builds;
- **Shell only, not wired** — UI or layout scaffold exists without live backing data or entry;
- **Not started** — not implemented yet.

**Available**

- **Electron Desktop workspace & VS Code extension**: choose or create an engine home directory, connect model providers (e.g., DeepSeek) in Settings, create/switch agents, manage conversations, attach images or previewed UTF-8 files, and retain per-agent tabs, splits, rail layouts, scroll positions, and drafts.
- **Full conversation & slash-command workflow**: Enter-to-send / Shift+Enter newline (IME-safe), stream cancellation, pre-compaction history paging with auto-load on scroll-to-top, topic dividers, tool approval confirmation, and the full `/` command tree (`/compact`, `/context`, `/usage`, `/topic`, `/search`, `/memory`, `/recall`, `/schedule`, `/dream`, `/config`, `/cd`, `/reload`, `/maintenance`, etc.).
- **Domain pages & side-rail cards**: Search, Schedule, Memory (with palace graph and backup-guarded reset), Topics (with preview and export), Dream, Context & Cost, Terminal, and grouped Settings (recall, vector index, MCP servers, hooks, and scheduled-tick autostart) are wired in both shells; Desktop side rails include live **Context & Turn** and **MemFS** cards.
- **Reproducible packaging & offline diagnostics**: single-command Windows Desktop `.zip` packaging (with bundled verified engine) and VS Code `.vsix` build, offline About dialog with local legal documents, and on-demand update checking.

**Shell only, not wired**

- **Sample placeholder pages**: the navigation demo page registered in the frame renders labeled sample data; the static sample file-tree registration has been removed, and saved tabs fall back to the unknown-page placeholder without closing.
- **VS Code inner tab/split chrome**: panel arrangement stays delegated to VS Code editor groups; several secondary surfaces (such as the VS Code cumulative usage section, panel approval flow, and real-window walkthroughs of the five domain pages) rely on host/component test coverage rather than an interactive desktop walkthrough.

**Not started**

- Built-in file tree and code editor.
- Registering the GUI window itself as an OS login item (Settings autostart manages only the engine home's scheduled-tick task).
- Unscoped cross-home search across all arbitrary agents (search widens only to host-verified agent sets).
- Automatic background downloads or silent self-updates.

## 3. Quick Start

### End Users

- **Desktop (Windows)**: download `Haruyuki-<version>-win-x64.zip` from Releases, extract it to an empty folder, and double-click `Haruyuki.exe`. If Windows SmartScreen prompts on first launch, choose **More info → Run anyway**.
- **Desktop (Linux)**: download `Haruyuki-<version>-linux-x86_64.AppImage`, mark it executable (`chmod +x`), and launch it (see section 7 if `libfuse2` is absent).
- **VS Code Extension**: install `haruyuki-<version>.vsix` via **Extensions → Install from VSIX...** or `code --install-extension haruyuki-<version>.vsix`. Set `haruyuki.enginePath` in VS Code settings if the engine is not on `PATH`.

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

- **Artifact names**: Windows `Haruyuki-<version>-win-x64.zip` (`Haruyuki.exe` at archive root), Linux `Haruyuki-<version>-linux-x86_64.AppImage`, and VS Code `haruyuki-<version>.vsix`.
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
