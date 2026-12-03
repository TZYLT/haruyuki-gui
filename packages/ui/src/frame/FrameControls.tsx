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
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={menuOpen}
            aria-controls="hz-compact-pages"
            onClick={toggleMenu}
          >
            {t("page.frame.sideRail.title")}
          </Button>
          <Button variant="ghost" size="sm" onClick={returnToLayout}>
            {t("page.frame.compact.back")}
          </Button>
          {menuOpen ? (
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
