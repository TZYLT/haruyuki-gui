/**
 * The software-level top bar.
 *
 * Only actions that exist for the whole app live here; agent information belongs
 * to the navigation page. An entry whose target is missing is omitted rather
 * than shown disabled: a settings item that does nothing is worse than no item.
 *
 * No shell mounts this bar any more: the desktop window draws `WorkspaceTopBar`
 * below, because a host with a native menu already has its Edit and Help entries
 * one layer up. The component stays a public export for a host that wants both
 * menus in the bar, and `TopBar.test.tsx` keeps pinning it. One consequence is
 * that the `hasUpdates` / `onCheckUpdates` pair has no caller in this repository:
 * the entry is rendered only when a host passes both, and none does, so it is
 * kept for API compatibility rather than as a reachable surface.
 *
 * The edit menu is a small popover rather than a Dialog because it must act on
 * the focused page without stealing focus first; `document.execCommand` is the
 * only API that reaches the current selection across the Electron renderer.
 */

import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";

import { Button } from "../components/Button.js";
import { Dialog } from "../components/Dialog.js";
import { useT } from "../i18n/index.js";

import "./WorkspaceTopBar.css";

/** One edit command exposed by the menu. */
export type EditAction = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";

/** What the shell supplies. */
export interface TopBarProps {
  readonly hasSettings: boolean;
  readonly hasUpdates: boolean;
  readonly onOpenSettings?: () => void;
  readonly onCheckUpdates?: () => void;
  readonly onExportDiagnostics?: () => void;
  readonly onResetLayout?: () => void;
  readonly onEditAction?: (action: EditAction) => void;
}

/** Render the top bar and its two menus. */
export function TopBar(props: TopBarProps): ReactElement {
  const t = useT();
  const [menu, setMenu] = useState<"edit" | "help" | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const root = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (menu === null) return;

    const close = (event: MouseEvent): void => {
      if (!(event.target instanceof Node) || root.current?.contains(event.target) === true) return;
      setMenu(null);
    };

    document.addEventListener("mousedown", close);

    return () => document.removeEventListener("mousedown", close);
  }, [menu]);

  const edit = (action: EditAction): void => {
    setMenu(null);
    if (props.onEditAction !== undefined) {
      props.onEditAction(action);
      return;
    }

    // The page owns the focus; the command applies to the current selection.
    document.execCommand(action === "selectAll" ? "selectAll" : action);
  };

  const editItems: ReadonlyArray<{ action: EditAction; label: string }> = [
    { action: "undo", label: t("page.topbar.undo") },
    { action: "redo", label: t("page.topbar.redo") },
    { action: "cut", label: t("page.topbar.cut") },
    { action: "copy", label: t("page.topbar.copy") },
    { action: "paste", label: t("page.topbar.paste") },
    { action: "selectAll", label: t("page.topbar.selectAll") },
  ];

  return (
    <header className="hz-topbar" ref={root}>
      <div className="hz-topbar__menus">
        <button
          type="button"
          className="hz-topbar__button"
          aria-expanded={menu === "edit"}
          onClick={() => setMenu(menu === "edit" ? null : "edit")}
        >
          {t("page.topbar.edit")}
        </button>
        <button
          type="button"
          className="hz-topbar__button"
          aria-expanded={menu === "help"}
          onClick={() => setMenu(menu === "help" ? null : "help")}
        >
          {t("page.topbar.help")}
        </button>
        {menu === "edit" && (
          <div className="hz-topbar__menu" role="menu">
            {editItems.map((item) => (
              <button
                key={item.action}
                type="button"
                role="menuitem"
                onClick={() => edit(item.action)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
        {menu === "help" && (
          <div className="hz-topbar__menu" role="menu">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                setResetOpen(true);
              }}
            >
              {t("page.topbar.resetLayout")}
            </button>
          </div>
        )}
      </div>

      <div className="hz-topbar__actions">
        {props.onExportDiagnostics !== undefined && (
          <button type="button" className="hz-topbar__button" onClick={props.onExportDiagnostics}>
            {t("page.topbar.diagnostics")}
          </button>
        )}
        {props.hasSettings && props.onOpenSettings !== undefined && (
          <button type="button" className="hz-topbar__button" onClick={props.onOpenSettings}>
            {t("page.topbar.settings")}
          </button>
        )}
        {props.hasUpdates && props.onCheckUpdates !== undefined && (
          <button type="button" className="hz-topbar__button" onClick={props.onCheckUpdates}>
            {t("page.topbar.updates")}
          </button>
        )}
      </div>

      <Dialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title={t("page.topbar.resetTitle")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setResetOpen(false)}>
              {t("page.topbar.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setResetOpen(false);
                props.onResetLayout?.();
              }}
            >
              {t("page.topbar.resetConfirm")}
            </Button>
          </>
        }
      >
        <p>{t("page.topbar.resetBody")}</p>
      </Dialog>
    </header>
  );
}

/* ------------------------------------------------------ workspace top bar -- */

/**
 * The desktop workspace top bar.
 *
 * The window's bar for a host that already has a native menu: the two rail
 * toggles on the left, and on the right only the entries the host actually
 * wired. It carries no Edit and no Help menu. Both exist one layer up, in the
 * application menu, where undo/redo/cut/copy/paste and the about window already
 * live; a second in-app copy of either is two answers to one question, and the
 * copies drift. The bar above keeps its two popovers for a host with no native
 * menu to put them in.
 *
 * Nothing here invents a target. An entry is rendered because a callback was
 * handed in, never because it might be nice to have one. This bar cannot know
 * whether a handler works, but it can tell whether one exists, and an entry
 * that goes quiet when pressed is worse than an entry that was never drawn.
 *
 * The rail toggles are drawn only for a host that asks for them. When it does,
 * they are the way back from a hidden rail: the keyboard shortcut is the other
 * way, and both move the same caller-owned value, so the toggles stay on this
 * bar while a rail is hidden, which is the one state they exist for. The desktop
 * workspace passes neither, because its rails carry their own collapse strip;
 * that host then shows nothing where the toggles used to be.
 *
 * Reset layout has no menu of its own here, so it lives behind the overflow
 * entry with the same confirmation the old Help menu's item had: the action is
 * destructive and a stray click must not lose an arrangement. The long-term
 * place for it is the native menu or the settings page, where the window's other
 * layout choices are; this bar keeps it reachable until that move happens rather
 * than dropping it.
 */

/** The edge a rail toggle belongs to; the frame models the rails as two sides. */
export type WorkspaceRailSide = "left" | "right";

/**
 * Every string the workspace top bar shows.
 *
 * Props rather than catalogue ids because the host owns the wording of its own
 * window chrome: the same component serves a desktop shell, a command surface or
 * an embedding host whose catalogue is not this package's.
 */
export interface WorkspaceTopBarLabels {
  /** Accessible name of the rail-toggle group. */
  readonly rails: string;
  /** Accessible name of the left rail's toggle. */
  readonly leftRail: string;
  /** Accessible name of the right rail's toggle. */
  readonly rightRail: string;
  /** Workspace search; rendered only with {@link WorkspaceTopBarProps.onSearch}. */
  readonly search: string;
  /** Diagnostics export; rendered only with `onExportDiagnostics`. */
  readonly diagnostics: string;
  /** Settings; rendered only with `onOpenSettings`. */
  readonly settings: string;
  /** The entry whose menu holds actions with no place of their own. */
  readonly more: string;
  /** "Reset layout", behind {@link WorkspaceTopBarProps.onResetLayout}. */
  readonly resetLayout: string;
  /** Heading of the reset confirmation. */
  readonly resetLayoutTitle: string;
  /** Body of the reset confirmation. */
  readonly resetLayoutBody: string;
  /** The destructive button in the reset confirmation. */
  readonly resetLayoutConfirm: string;
  /** Dismisses the reset confirmation. */
  readonly cancel: string;
}

/** Props of {@link WorkspaceTopBar}. */
export interface WorkspaceTopBarProps {
  readonly labels: WorkspaceTopBarLabels;
  /**
   * A host-owned control in the bar's leading space.
   *
   * The desktop workspace puts the current agent's switcher here. It is a slot
   * rather than a prop per field because the bar has no opinion about what the
   * host wants beside its window; a host that passes nothing gets the bar it had.
   */
  readonly leading?: ReactNode;
  /**
   * Whether each rail is showing.
   *
   * Optional, and drawn only together with {@link WorkspaceTopBarProps.onToggleRail}:
   * a host whose rails carry their own collapse strip passes neither, and then
   * the bar shows no rail toggles at all. The caller owns the value together with
   * the keyboard shortcut, exactly as it owns `collapsedSides` for the frame: two
   * copies of one state is how a rail comes back from a click but not from a
   * keystroke.
   */
  readonly railsVisible?: Readonly<Record<WorkspaceRailSide, boolean>>;
  /**
   * Ask for one rail to be shown or hidden.
   *
   * The bar does not flip {@link WorkspaceTopBarProps.railsVisible} itself. The
   * shortcut and the button have to move one value, so that value lives with
   * whoever owns both.
   *
   * @param side the rail the pressed toggle names
   */
  onToggleRail?(side: WorkspaceRailSide): void;
  /** Opens workspace search; absent until a search surface exists to open. */
  readonly onSearch?: () => void;
  /** Exports diagnostics; absent until the host has somewhere to send them. */
  readonly onExportDiagnostics?: () => void;
  /**
   * Opens settings.
   *
   * One prop, not the `hasSettings`/`onOpenSettings` pair the bar above takes: a
   * host with no settings page passes no callback, which is the same fact the
   * pair expressed with two.
   */
  readonly onOpenSettings?: () => void;
  /**
   * Resets the saved layout, after the confirmation this bar shows.
   *
   * Absent leaves both the overflow entry and the dialog out.
   */
  readonly onResetLayout?: () => void;
}

/** The rail toggles' order: the left rail is the outer one. */
const RAIL_SIDES: readonly WorkspaceRailSide[] = ["left", "right"];

/**
 * Render the desktop workspace top bar.
 *
 * @param props bar props
 * @returns the bar
 */
export function WorkspaceTopBar({
  labels,
  leading,
  railsVisible,
  onToggleRail,
  onSearch,
  onExportDiagnostics,
  onOpenSettings,
  onResetLayout,
}: WorkspaceTopBarProps): ReactElement {
  const [menuOpen, setMenuOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const root = useRef<HTMLElement | null>(null);
  const more = useRef<HTMLButtonElement | null>(null);
  const moreMenu = useRef<HTMLDivElement | null>(null);

  // The same dismissal rule the edit menu above follows: a press anywhere else
  // closes the menu, including on a page that never re-renders this bar. Unlike
  // that menu, this one is also a keyboard surface: opening it moves focus to its
  // first item, and Escape closes it and hands focus back to the trigger, so a
  // keyboard reader can reach the entry and leave it again.
  useEffect(() => {
    if (!menuOpen) return;

    moreMenu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();

    const close = (event: MouseEvent): void => {
      if (!(event.target instanceof Node) || root.current?.contains(event.target) === true) return;
      setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      more.current?.focus();
    };

    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", closeOnEscape);

    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  return (
    <header className="hz-workspace-topbar" ref={root}>
      <div className="hz-workspace-topbar__leading">
        {leading}
        {railsVisible === undefined || onToggleRail === undefined ? null : (
          <div className="hz-workspace-topbar__rails" role="group" aria-label={labels.rails}>
            {RAIL_SIDES.map((side) => (
              <button
                key={side}
                type="button"
                className="hz-workspace-topbar__button"
                data-rail={side}
                // Pressed means the rail is showing. This is a toggle, not a
                // selected page: the rail itself still answers "where am I".
                aria-pressed={railsVisible[side]}
                onClick={() => {
                  onToggleRail(side);
                }}
              >
                {side === "left" ? labels.leftRail : labels.rightRail}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="hz-workspace-topbar__actions">
        {onSearch !== undefined && (
          <button type="button" className="hz-workspace-topbar__button" onClick={onSearch}>
            {labels.search}
          </button>
        )}
        {onExportDiagnostics !== undefined && (
          <button
            type="button"
            className="hz-workspace-topbar__button"
            onClick={onExportDiagnostics}
          >
            {labels.diagnostics}
          </button>
        )}
        {onOpenSettings !== undefined && (
          <button type="button" className="hz-workspace-topbar__button" onClick={onOpenSettings}>
            {labels.settings}
          </button>
        )}
        {onResetLayout !== undefined && (
          <div className="hz-workspace-topbar__more">
            <button
              type="button"
              className="hz-workspace-topbar__button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              ref={more}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {labels.more}
            </button>
            {menuOpen && (
              <div className="hz-workspace-topbar__menu" role="menu" ref={moreMenu}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setResetOpen(true);
                  }}
                >
                  {labels.resetLayout}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {onResetLayout !== undefined && (
        <Dialog
          open={resetOpen}
          onOpenChange={setResetOpen}
          title={labels.resetLayoutTitle}
          footer={
            <>
              <Button variant="secondary" onClick={() => setResetOpen(false)}>
                {labels.cancel}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setResetOpen(false);
                  onResetLayout?.();
                }}
              >
                {labels.resetLayoutConfirm}
              </Button>
            </>
          }
        >
          <p>{labels.resetLayoutBody}</p>
        </Dialog>
      )}
    </header>
  );
}
