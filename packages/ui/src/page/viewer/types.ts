/**
 * The shapes the project file viewer draws, and the port that feeds it.
 *
 * ## Why these are view shapes and not engine types
 *
 * The renderer may not value-import the engine client, and it may not know a
 * wire id. A host reads the file, classifies a failure and hands the page a
 * value from this file; the page then draws only what the answer states. That
 * split is also what lets this page be written and tested before the shell that
 * owns it is wired.
 *
 * ## Why a failed open is a closed set of kinds
 *
 * "The file does not exist", "this account may not read it" and "it is too large
 * to open" are three different sentences a reader acts on differently, so the
 * page branches on a kind rather than on the engine's prose. `message` keeps the
 * engine's own sentence, which the page relays unchanged; a host that cannot
 * classify a failure says `transport`, and the page then says the open failed
 * without inventing a cause.
 *
 * ## Why the path is never normalised
 *
 * The host reports the path the operating system uses: `D:\project\notes.md` on
 * Windows, `/home/me/notes.md` elsewhere. Rewriting the separators here would
 * name a path that does not open on that machine, so the page draws the reported
 * spelling verbatim and hands the same string to "locate in tree".
 */

import type { ViewerTranslator } from "./copy.js";

/**
 * Why a project file could not be opened.
 *
 * `too-large` is the host's classification of the engine's refusal, not a size
 * this module measures: the read is the host's, and a size threshold is the
 * host's policy.
 */
export type ViewerFailureKind = "missing" | "permission" | "too-large" | "transport";

/** One failed open, with the engine's sentence kept intact. */
export interface ViewerFailure {
  /** The classification the host assigned. */
  readonly kind: ViewerFailureKind;
  /** The engine's text, or `""` when it named none. */
  readonly message: string;
}

/**
 * One opened project file.
 *
 * `encoding` is the read's own field: a base64 answer carries bytes the page
 * must not draw as text. `mediaType` is what the host stated, or `null` when it
 * stated none -- the page does not sniff a type out of the first bytes.
 */
export interface ViewerFileContent {
  /** The path exactly as the host reported it. */
  readonly path: string;
  /** The content the host returned. */
  readonly content: string;
  /** How the content is encoded. */
  readonly encoding: "utf8" | "base64";
  /** The media type the host stated, or `null`. */
  readonly mediaType: string | null;
  /** Whether the host stopped the read before the end of the file. */
  readonly truncated: boolean;
}

/** The answer to one open request. */
export type ViewerReadResult =
  | { readonly ok: true; readonly file: ViewerFileContent }
  | { readonly ok: false; readonly failure: ViewerFailure };

/**
 * The reader a host injects.
 *
 * One method, because the page opens one file at a time. The host decides which
 * encoding to ask for; the page draws what it gets.
 */
export interface ViewerFileReader {
  /** Read one project file. Never rejects in a correct host. */
  readonly read: (path: string) => Promise<ViewerReadResult>;
}

/** How a file's content is drawn. */
export type ViewerContentKind = "markdown" | "code" | "image" | "text" | "binary";

/**
 * The viewer's state, as one closed set.
 *
 * `unavailable` is not a failure: the shell injected no reader, so there is
 * nothing to try and nothing to retry. `idle` is a page mounted with no file
 * open, which is a real state after the reader closes a tab.
 */
export type ViewerFileState =
  | { readonly kind: "idle" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "loading"; readonly path: string }
  | { readonly kind: "ready"; readonly file: ViewerFileContent }
  | { readonly kind: "failed"; readonly path: string; readonly failure: ViewerFailure };

/** Props of {@link ViewerPage}. */
export interface ViewerPageProps {
  /** The file to open, as the host spells it, or `null` when none is open. */
  readonly path: string | null;
  /**
   * The reader the host injects. Absent means this shell has no file reader,
   * and the page says so instead of offering an open it cannot perform.
   */
  readonly reader?: ViewerFileReader;
  /**
   * Where "locate in tree" goes. Absent means the action is not drawn: a control
   * exists only when the host has somewhere to send it.
   */
  readonly onLocateInTree?: (path: string) => void;
  /** The copy the page draws, injected so no sentence is hard-coded here. */
  readonly t: ViewerTranslator;
}
