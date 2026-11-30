/**
 * The example pages.
 *
 * The pattern gallery, the command sample and the terminal page.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const pageSamples = {
  "page.terminal.title": "Terminal",
  "page.terminal.unavailable":
    "The terminal is unavailable because the shell bridge is not connected.",
  "page.error.retry": "Try again",
  "page.commandSample.title": "Command sample",
  "page.commandSample.deviceInfo": "Get device info",
  "page.commandSample.terminalKill": "Kill sample terminal",
  "page.commandSample.answered": "Answered",
  "page.commandSample.accepted": "Sent to the engine",
  "page.commandSample.notAvailable": "This feature is not available",
  "page.commandSample.notConnected": "The engine is not connected",
  "page.commandSample.scopeRequired": "Select a conversation first",
  "page.commandSample.badPayload": "The request is invalid",
  // The pattern gallery's own vocabulary. The four state labels are shared by the
  // table's column headers and the page-level blocks, so one entry per state is
  // what stops the two views of the same state disagreeing in one language only.
  "page.patterns.title": "Pattern gallery",
  "page.patterns.components": "Components",
  "page.patterns.states": "Page states",
  "page.patterns.state.empty": "Empty",
  "page.patterns.state.loading": "Loading",
  "page.patterns.state.success": "Success",
  "page.patterns.state.error": "Error",
  // A cell whose component has no such state says so rather than leaving a hole
  // that reads as a rendering bug.
  "page.patterns.notApplicable": "Not applicable",
  // The sample content of controls that need text to be a control at all.
  "page.patterns.sample": "Sample",
  // The surface pattern: its four slots and the two scroll policies, named so a
  // reader can tell which layer moves without reading the stylesheet.
  "page.patterns.slots": "Surface slots",
  "page.patterns.slotsIntro":
    "One page surface drawn twice, once per scroll policy. The four slots and their order never change; which layer scrolls is the only difference.",
  "page.patterns.slot.title": "Title",
  "page.patterns.slot.toolbar": "Toolbar",
  "page.patterns.slot.body": "Body",
  "page.patterns.slot.footer": "Footer",
  "page.patterns.slotHint.title": "The page name. Omitted when the host's tab already shows it.",
  "page.patterns.slotHint.toolbar":
    "A row under the title that stays visible while the body moves.",
  "page.patterns.slotHint.body":
    "The page itself: the part that scrolls, or the part the page scrolls for itself.",
  "page.patterns.slotHint.footer": "Pinned to the bottom: an input, an approval strip, a summary.",
  "page.patterns.policy.surface": "Surface scrolls",
  "page.patterns.policy.page": "Page scrolls",
  // The three display axes. Their values are the token layer's; the words are the
  // ones a settings surface uses in both shells, so a user meets one vocabulary.
  "page.patterns.axis.theme": "Theme",
  "page.patterns.axis.contrast": "Contrast",
  "page.patterns.axis.fontScale": "Text size",
  "page.patterns.option.light": "Light",
  "page.patterns.option.dark": "Dark",
  "page.patterns.option.normal": "Normal",
  "page.patterns.option.high": "High",
  "page.patterns.option.small": "Small",
  "page.patterns.option.medium": "Medium",
  "page.patterns.option.large": "Large",
};
