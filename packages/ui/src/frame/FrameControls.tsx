/**
 * The frame's own controls: the page-picker entry in docked mode and the
 * compact-mode bar.
 *
 * A shell whose registry has no side-zone page gets no side-rail entry at all:
 * the button would open a menu of nothing, and the side rail itself is hidden by
 * the frame in that case. With at least one side page the bar is exactly the one
 * it always was.
 */

import type { ReactElement } from "react";
import { Button } from "../components/Button.js";
import { useT } from "../i18n/index.js";
import { CompactSideRail, type SideRailSide } from "./SideRail.js";
import type { DockPageDefinition } from "./types.js";

interface FrameControlsProps {
  readonly compact: boolean;
  readonly pickerOpen: boolean;
  readonly menuOpen: boolean;
  togglePicker(): void;
  toggleMenu(): void;
  returnToLayout(): void;
  sidePages(side: SideRailSide): readonly DockPageDefinition[];
  openFromCompact(pageId: string): void;
}

export function FrameControls({
  compact,
  pickerOpen,
  menuOpen,
  togglePicker,
  toggleMenu,
  returnToLayout,
  sidePages,
  openFromCompact,
}: FrameControlsProps): ReactElement {
  const t = useT();
  const hasSidePages = sidePages("left").length + sidePages("right").length > 0;

  return (
    <>
      {compact ? null : (
        <div className="hz-frame__bar">
          <Button variant="secondary" size="sm" aria-expanded={pickerOpen} onClick={togglePicker}>
            {t("page.frame.empty.open")}
          </Button>
        </div>
      )}
      {compact ? (
        <div className="hz-compact-bar">
          {hasSidePages ? (
            <Button
              variant="secondary"
              size="sm"
              aria-expanded={menuOpen}
              aria-controls="hz-compact-pages"
              onClick={toggleMenu}
            >
              {t("page.frame.sideRail.title")}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={returnToLayout}>
            {t("page.frame.compact.back")}
          </Button>
          {menuOpen && hasSidePages ? (
            <div className="hz-compact-bar__menu" id="hz-compact-pages">
              <CompactSideRail
                left={sidePages("left")}
                right={sidePages("right")}
                onOpen={openFromCompact}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
