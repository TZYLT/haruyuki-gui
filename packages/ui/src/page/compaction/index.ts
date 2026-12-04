/**
 * Public surface of the compaction panel.
 *
 * The page imports the panel and its stylesheet from here rather than reaching
 * into one file, so the way a compaction is presented is a thing somebody chose.
 * The state machine that feeds the panel -- which command was sent, what came
 * back, and what the next step is -- lives above this layer; this module only
 * draws the phase it is handed.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the compaction panel in diagnostics. */
export const COMPACTION_PANEL_LAYER = "page/compaction" as const;

export { CompactionPanel, type CompactionPanelProps } from "./panel.js";
export { CompactionPreviewTable, type CompactionPreviewTableProps } from "./preview-table.js";
export {
  COMPACTION_STORE_DIAGNOSTICS,
  createCompactionStore,
  isUsableCompactionSelection,
  type CompactionBlockSelection,
  type CompactionCancelTarget,
  type CompactionCommitTarget,
  type CompactionPrepareTarget,
  type CompactionStore,
  type CompactionStoreCommands,
  type CompactionStoreDiagnostic,
  type CompactionStoreOptions,
} from "./store.js";
export {
  COMPACTION_PANEL_CSS,
  COMPACTION_PANEL_STYLE_ELEMENT_ID,
  ensureCompactionPanelStyles,
} from "./styles.js";
