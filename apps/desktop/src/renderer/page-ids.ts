/**
 * The desktop page ids its own modules share.
 *
 * Why a module
 *   The file tree's card names the viewer page it opens, and the viewer's own host
 *   names the tree page it locates a file in. Importing one host module from the
 *   other for a two-letter id would drag the host's whole wiring -- its bridge
 *   import, its translator, its reader -- into whichever module only needed the
 *   name, and a test that renders the card would load the renderer entry. The ids
 *   are constants, so they live in one module with no imports at all.
 */

/** The project file viewer's page id; the frozen catalogue already lists it. */
export const VIEWER_PAGE_ID = "viewer" as const;
