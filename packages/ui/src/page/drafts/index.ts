/**
 * Public surface of the draft share.
 *
 * A page imports the share from here rather than reaching into the store file,
 * so the way drafts are spelled is a thing somebody chose. The layer constant is
 * local on purpose: a module that only forwards other modules owns no
 * behaviour, which is what the repository's ownership rule rejects.
 */

/** Identifies the draft share in diagnostics. */
export const DRAFTS_LAYER = "page/drafts" as const;

export { createDraftShare, type DraftShare, type DraftValue } from "./draft-share.js";
export { useDraft } from "./use-draft.js";
export {
  DraftShareProvider,
  useDraftShare,
  useOptionalDraftShare,
  type DraftShareProviderProps,
} from "./DraftShareProvider.js";
