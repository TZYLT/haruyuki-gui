/**
 * @haruyuki/ui/testing
 *
 * Responsibility: the test-support surface for the shared UI. It holds the data
 * and the DOM readers both shells' regression tests use, so the desktop host and
 * the editor panel grade the same conversation, settings catalogue and context
 * target instead of each writing its own -- two hand-written fixtures can pass
 * while describing different states, which is exactly the divergence one shared
 * body is meant to end.
 *
 * Why a subpath instead of the package root: production code must not be able to
 * reach test data. The root entry stays the pages and components; only a test or
 * a comparison script imports this.
 *
 * Why this file is not a barrel: `scripts/check-module-ownership.mjs` rejects a
 * module whose every statement is a forwarding export. The version constant
 * below is this file's own declaration, which keeps it a module rather than an
 * alias for what it exports.
 */

export const TESTING_SUPPORT_VERSION = 1;

export {
  ATTACHMENT_FIXTURE,
  CONVERSATION_FIXTURE,
  CONVERSATION_HORIZONTAL_DRAWING,
  CONVERSATION_MODEL_FIXTURE,
  CONTEXT_HORIZONTAL_DRAWING,
  CONTEXT_HORIZONTAL_FIGURES,
  CONTEXT_HORIZONTAL_OTHER_DRAWING,
  CONTEXT_HORIZONTAL_FIXTURE,
  CONTEXT_HORIZONTAL_PARTS,
  DRAFT_FIXTURE,
  readContextDrawing,
  readConversationDrawing,
  readSettingsDrawing,
  SETTINGS_CONNECTABLE_PROVIDER,
  SETTINGS_CONNECT_VALUES,
  SETTINGS_HORIZONTAL_DRAWING,
  SETTINGS_HORIZONTAL_FIXTURE,
  SETTINGS_STORED_PROVIDER,
} from "./horizontal.js";
export type {
  AttachmentFixture,
  ContextDrawing,
  ContextFixture,
  ContextTargetPair,
  ConversationDrawing,
  ConversationFixture,
  ConversationModelFixture,
  DrawnFigure,
  DrawnPart,
  DrawnProviderRow,
  SettingsDrawing,
  SettingsFixture,
} from "./horizontal.js";
