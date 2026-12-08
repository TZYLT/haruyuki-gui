/**
 * Follow the editor's theme inside the panel.
 *
 * The shared UI package already owns a token layer and an adapter that maps a
 * host's `--vscode-*` variables onto our `--ui-*` slots. This module is the
 * small amount of wiring between the two: it installs the tokens once, asks the
 * adapter which combination the editor's `body` class implies, activates that
 * combination, and copies the host variables across.
 *
 * Nothing here invents a token, a colour or a component variant. A component
 * keeps reading `--ui-*` and never learns that it is inside an editor, which is
 * the property that makes this an adapter rather than a second theme.
 *
 * Why an observer instead of an event: the editor does not tell a webview that
 * the user switched themes. It swaps a class on `document.body`, and that class
 * is the only signal a panel ever gets. A `MutationObserver` on that one
 * attribute is therefore the whole refresh mechanism; a listener on `window`
 * would never fire.
 *
 * Why a chosen pair wins over the editor
 *   The editor's theme is a default, not a policy. A page with display controls
 *   offers the same three axes, and a control that changed the attribute and was
 *   then overwritten by the next editor repaint would be a switch the user flips
 *   and watches come undone. So the axes a caller shows through
 *   {@link ShellTheme.show} are remembered for the life of the binding and win
 *   from then on. They are remembered **per axis**: a store may hold a density
 *   and no theme, and the axis nobody stored has to keep following the editor
 *   rather than freeze at whatever it happened to be.
 *
 * Lifecycle: a panel document survives reloads and may be torn down, so the
 * observer is exposed through a handle rather than parked in a module global
 * nobody can reach. A caller that finishes with a panel stops the observation;
 * a caller that does not is relying on the document going away with the
 * observer.
 */

import {
  COLOR_SLOTS,
  DEFAULT_FONT_SCALE,
  DEFAULT_THEME_PRESET,
  FONT_SCALE_ATTRIBUTE,
  THEME_PRESET_ATTRIBUTE,
  VSCODE_TOKEN_MAP,
  applyFontScale,
  applyHostTokens,
  applyTheme,
  applyThemePreset,
  hostThemeCombination,
  installTokens,
  readTheme,
  type DisplayPrefs,
  type ThemeAttrs,
} from "@haruyuki/ui";

/** A live theme binding for one document. */
export interface ShellTheme {
  /**
   * Re-read the host and re-apply the theme.
   *
   * Safe at any time and idempotent: token installation is keyed by its own
   * style element, so a repeat cannot stack a second sheet, and the theme
   * attributes are overwritten rather than accumulated.
   *
   * @returns the combination that is active afterwards, which is the editor's
   *   unless a display preference has taken that axis over
   */
  refresh(): ThemeAttrs;

  /**
   * Show the axes a display control decided, and keep them over the editor's.
   *
   * @param prefs the axes to show; an absent axis keeps following the editor
   */
  show(prefs: Partial<DisplayPrefs>): void;

  /** Stop observing the host. Later `refresh` calls still work; safe to repeat. */
  dispose(): void;
}

/** The binding this module currently owns, so a repeat call reuses it. */
let current: { readonly document: Document; readonly shell: ShellTheme } | null = null;

/**
 * Activate the host theme on a document and keep it in sync.
 *
 * The first call does the work: install the tokens, decide the combination,
 * apply it, map the host variables, then watch `body` for a class change. Every
 * later call on the same document only refreshes -- it neither installs a second
 * stylesheet nor attaches a second observer, which is what makes the call safe
 * from a render path.
 *
 * A call for a different document tears the previous binding down first: two
 * documents in one process is not a case the panel exercises, but a live
 * observer pointed at an abandoned document is a leak that would only show up
 * as a panel that slowly stops repainting.
 *
 * @param doc the document to theme, defaults to the ambient one
 * @returns the binding, so a caller can dispose it
 */
export function applyShellTheme(doc?: Document): ShellTheme {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("applyShellTheme needs a Document; none was passed and none is ambient");
  }

  if (current !== null && current.document === target) {
    current.shell.refresh();

    return current.shell;
  }

  current?.shell.dispose();

  const body = target.body;

  if (body === null) {
    throw new Error("applyShellTheme needs a <body>: it is the element the host class rides on");
  }

  const root = target.documentElement;

  /**
   * The axes a display control decided, for this binding only.
   *
   * Held here rather than in a module global so a second binding for a second
   * document cannot inherit the first one's choice.
   */
  let chosen: Partial<DisplayPrefs> = {};

  /**
   * Paint what the document should show.
   *
   * A slot is cleared before it is re-mapped. Without that, a slot whose host
   * variable disappeared between two themes would keep the previous theme's
   * inline value and could never fall back to the palette -- the editor does
   * change which variables it publishes, not only their values. The slots
   * cleared are exactly the ones the adapter can write, taken from its own map,
   * so this cannot touch a slot the adapter does not own.
   *
   * The mapped slots are inline custom properties on the root, which beat any
   * rule in the sheet regardless of insertion order. That is why a chosen theme
   * removes the colour slots after mapping instead of only setting an attribute:
   * the editor's colours would otherwise stay inline and the panel would switch
   * its `data-theme` attribute while looking almost unchanged. The colour slots
   * are the token layer's own list, so this can only take back a slot the theme
   * rules actually paint.
   *
   * @returns the combination that was activated
   */
  function paint(): ThemeAttrs {
    installTokens(target);

    applyTheme(chosen.theme ?? hostThemeCombination(body), target);

    // The editor publishes no density signal, so an axis nobody chose boots at
    // the default. Written when the attribute is missing rather than
    // unconditionally, because a step a host already chose is not ours to reset.
    if (chosen.fontScale !== undefined) {
      applyFontScale(chosen.fontScale, target);
    } else if (!root.hasAttribute(FONT_SCALE_ATTRIBUTE)) {
      applyFontScale(DEFAULT_FONT_SCALE, target);
    }

    if (chosen.themePreset !== undefined) {
      applyThemePreset(chosen.themePreset, target);
    } else if (!root.hasAttribute(THEME_PRESET_ATTRIBUTE)) {
      applyThemePreset(DEFAULT_THEME_PRESET, target);
    }

    for (const slot of Object.keys(VSCODE_TOKEN_MAP)) {
      root.style.removeProperty(slot);
    }

    applyHostTokens(body, root);

    if (
      chosen.theme !== undefined ||
      (chosen.themePreset !== undefined && chosen.themePreset !== DEFAULT_THEME_PRESET)
    ) {
      for (const slot of Object.keys(VSCODE_TOKEN_MAP)) {
        if (COLOR_SLOTS.includes(slot)) root.style.removeProperty(slot);
      }
    }

    return readTheme(target);
  }

  /**
   * Show the axes a caller decided and paint the result.
   *
   * @param prefs the axes to keep, alone or together
   */
  function show(prefs: Partial<DisplayPrefs>): void {
    chosen = { ...chosen, ...prefs };
    paint();
  }

  paint();

  const observer = new MutationObserver(() => {
    paint();
  });

  observer.observe(body, { attributes: true, attributeFilter: ["class"] });

  let disposed = false;

  const shell: ShellTheme = {
    refresh(): ThemeAttrs {
      return paint();
    },
    show,
    dispose() {
      if (disposed) return;

      disposed = true;
      observer.disconnect();

      if (current?.shell === shell) current = null;
    },
  };

  current = { document: target, shell };

  return shell;
}
