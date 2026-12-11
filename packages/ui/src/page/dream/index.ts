/**
 * Public surface of the dream page.
 *
 * A host mounts {@link DreamPage} with its own verbs, wording and clock
 * presentation; the rest of this directory is the page's own business. The entry
 * exists so the page's API is a thing somebody chose rather than whatever
 * happened to be reachable by a deep import, and the layer constant is local on
 * purpose: a module that only forwards other modules owns no behaviour, which is
 * what the repository's ownership rule rejects.
 *
 * The page is not (yet) a member of the frozen page catalogue, so nothing here
 * registers it, names it in a shell's catalogue or touches the shared page ids. A
 * shell that adds the page id mounts this component; a shell that does not leaves
 * the component unreachable, which is what "not wired" honestly means.
 */

/** Identifies the dream page in diagnostics. */
export const DREAM_LAYER = "page/dream" as const;

export { DreamPage } from "./dream-page.js";

export { DREAM_DEFAULT_COPY, dreamTranslator } from "./copy.js";
export type { DreamCopyKey, DreamCopyValues, DreamTranslate } from "./copy.js";

export { DREAM_NOTE_MAX_CHARS, DREAM_NOTE_QUEUE_LIMIT } from "./contract.js";
export type {
  DreamFailureKind,
  DreamFailureView,
  DreamInstantFormatter,
  DreamLastRunView,
  DreamNoteView,
  DreamOutcome,
  DreamPageActions,
  DreamPageProps,
  DreamReading,
  DreamRunOpenRequest,
  DreamRunOpenView,
  DreamRunReceipt,
  DreamRunningView,
  DreamSettingsPatch,
  DreamSettingsView,
  DreamStatusView,
} from "./contract.js";
