/**
 * The domain owners one activation registers on the panel command channel.
 *
 * Why this list is its own module
 *   The activation file is at its size limit, and this list is the one part of it
 *   that is data rather than an act: every canonical path already names its owner
 *   in the panel action table, and this module joins the dispatchers those owners
 *   name. Keeping the list out of the activation means a new domain is registered
 *   beside the others instead of growing the file that starts a shell; nothing
 *   any owner answers changes.
 *
 * Why the recall owner is a reader
 *   The activation assigns its dispatcher after this list is built, so the entry
 *   reads that cell at run time -- the same arrangement it had while the list
 *   lived in the activation.
 */

import type * as vscode from "vscode";

import type { AgentCommandSource } from "./agent-command-owner.js";
import { createAutostartCommandOwner } from "./autostart-command-dispatch.js";
import { createConfigCommandOwners, type ConfigCommandWorkspace } from "./config-command-owners.js";
import { createDreamCommandOwner } from "./dream-command-dispatch.js";
import { createDreamConfigCommandOwner } from "./dream-config-command.js";
import { createFeedbackCommandOwner } from "./feedback-command-owner.js";
import { createMemoryConfigCommandOwner } from "./memory-config-command.js";
import { createMemoryCommandOwner } from "./memory-command-store-owner.js";
import type { ShellLog } from "./log.js";
import type { PanelCommandChainDispatch, PanelCommandChainOwner } from "./panel-command-chain.js";
import { createScheduleCommandOwner } from "./schedule-command-dispatch.js";
import { createSearchCommandOwner } from "./search-command-dispatch.js";
import { createTopicCommandOwner } from "./topic-command-wiring.js";

/** What one activation supplies to the list. */
export interface PanelCommandOwnerListDeps {
  /**
   * The live runtime slice every domain dispatcher reads.
   *
   * The `/config` owners read two more members of the same object (a session
   * request and the frame pipe), so the type names both halves rather than
   * widening one of them.
   */
  readonly source: AgentCommandSource & ConfigCommandWorkspace;
  /** The extension context the config owners read. */
  readonly context: vscode.ExtensionContext;
  /** The shell's log handle; codes only, never a page's own text. */
  readonly log: ShellLog;
  /** The activation's event sink, for the owners that take one. */
  readonly report: (code: string, detail?: Record<string, unknown>) => void;
  /** The recall dispatcher, assigned after this list is built. */
  readonly recall: () => PanelCommandChainDispatch | undefined;
}

/**
 * Build the domain owners the panel command channel consults.
 *
 * @param deps the live runtime, the context, the sinks and the recall reader
 * @returns the owner entries, one per domain the action table declares
 */
export function createPanelCommandOwnerList(
  deps: PanelCommandOwnerListDeps,
): readonly PanelCommandChainOwner[] {
  return [
    { owner: "recall", current: deps.recall },
    createTopicCommandOwner({ source: deps.source }),
    createFeedbackCommandOwner({ source: deps.source, context: deps.context, log: deps.log }),
    createDreamCommandOwner({ source: deps.source, log: deps.report }),
    createScheduleCommandOwner({ source: deps.source, log: deps.report }),
    // The Windows login item, on the port the settings link installed: it needs
    // no engine connection, so it is not a branch of the schedule owner.
    createAutostartCommandOwner(),
    // The memory store's two words, on the memory page's own lifecycle direction:
    // a write asks the editor's modal first, and a reset's copy is written under
    // this window's storage. It opens no page, so it is not a branch of the memory
    // page's own link.
    createMemoryCommandOwner({ source: deps.source, context: deps.context, log: deps.log }),
    // The one search word: one query on the panel's confirmed pair, answered over
    // the live command route. It opens no page, so it is not a branch of the
    // search page's own link.
    // The sleep-time reflection record (`/memory config`): two command-layer
    // capabilities over the live connection. It is not a branch of the memory
    // store's owner, which drives the memory page's lifecycle, and it needs no
    // context or claim: the record is per agent.
    createMemoryConfigCommandOwner({ source: deps.source, log: deps.report }),
    createSearchCommandOwner({ source: deps.source, log: deps.report }),
    // The dream record (`/dream config`): the two settings capabilities over the
    // live command route, per agent. It is not a branch of the dream owner, whose
    // route carries the three knobs the dream page draws.
    createDreamConfigCommandOwner({ source: deps.source, log: deps.report }),
    ...createConfigCommandOwners(deps.context, deps.source, deps.report),
  ];
}
