/**
 * The page frame.
 *
 * Side rails, the top bar, the navigation and file-tree titles, and the layout banners.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const pageFrame = {
  "page.nav.title": "Navigation",
  "page.tree.title": "Files",
  "page.frame.tray.label": "Page launcher",
  "page.frame.tray.terminal": "Terminal",
  "page.frame.tray.context": "Context and cost",
  "page.frame.tray.settings": "Settings",
  "page.frame.empty.title": "No pages open",
  "page.frame.empty.open": "Open page",
  "page.frame.unknown.title": "Unknown page ({id})",
  "page.frame.unknown.description":
    "This page was created by a newer version and cannot be shown. Closing it only hides it; its layout data is kept.",
  "page.frame.error.title": "This page stopped working",
  "page.frame.tab.close": "Close tab",
  "page.frame.tab.closeOthers": "Close others",
  "page.frame.tab.closeAll": "Close all",
  "page.frame.tab.splitRight": "Open in split right",
  "page.frame.conversations.title": "Open conversation…",
  "page.frame.conversations.target": "Open in column",
  "page.frame.conversations.column": "Conversation column {number}",
  "page.frame.conversations.newColumn": "New column to the right",
  "page.frame.conversations.primary": "Primary conversation",
  "page.frame.conversations.loading": "Loading conversations…",
  "page.frame.conversations.empty": "No conversations yet.",
  "page.frame.conversations.retry": "Retry",
  "page.frame.conversations.more": "Load more conversations",
  "page.frame.picker.title": "Open a page",
  "page.frame.picker.main": "Main area",
  "page.frame.picker.side": "Side rail",
  "page.topbar.edit": "Edit",
  "page.topbar.help": "Help",
  "page.topbar.diagnostics": "Export diagnostics",
  "page.topbar.settings": "Settings",
  "page.topbar.updates": "Check for updates",
  "page.topbar.undo": "Undo",
  "page.topbar.redo": "Redo",
  "page.topbar.cut": "Cut",
  "page.topbar.copy": "Copy",
  "page.topbar.paste": "Paste",
  "page.topbar.selectAll": "Select all",
  "page.topbar.resetLayout": "Reset layout",
  "page.frame.sideRail.title": "Side rail",
  "page.frame.sideRail.left": "Left rail",
  "page.frame.sideRail.right": "Right rail",
  "page.frame.sideRail.collapse": "Collapse side rail",
  "page.frame.sideRail.expand": "Expand side rail",
  "page.frame.sideRail.empty": "No pages on this side yet.",
  "page.frame.sideRail.swap": "Swap side rails",
  "page.frame.compact.back": "Back to the layout",
  "page.frame.banner.hidden":
    "{count} tabs are hidden and will reappear once their pages are available.",
  "page.frame.unknown.hide": "Close (hide only)",
  "page.topbar.resetTitle": "Reset layout?",
  "page.topbar.resetBody":
    "All pages return to the default arrangement. Unknown and hidden pages are kept.",
  "page.topbar.resetConfirm": "Reset",
  "page.topbar.cancel": "Cancel",
  "page.frame.banner.readFailed": "The layout could not be read; the default layout is in use.",
  "page.frame.banner.corrupt": "The layout could not be restored; the default layout is in use.",
  "page.frame.banner.readOnly":
    "This layout came from a newer version; it is read-only here and will not be overwritten until you upgrade.",
  "page.frame.badge.count": "{count} items need attention",
};
