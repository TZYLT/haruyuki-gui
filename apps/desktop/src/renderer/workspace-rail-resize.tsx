import { useRef, type ReactElement } from "react";

interface RailResizeProps {
  readonly side: "left" | "right";
  readonly width: number;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly clamp: (width: number) => number;
  readonly preview: (width: number | null) => void;
  readonly commit: (width: number) => void;
}

export function WorkspaceRailResize({
  side,
  width,
  label,
  min,
  max,
  clamp,
  preview,
  commit,
}: RailResizeProps): ReactElement {
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const direction = side === "left" ? 1 : -1;

  return (
    <div
      className="hz-workspace-rail__resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointerId === event.pointerId) {
          preview(clamp(start.width + direction * (event.clientX - start.x)));
        }
      }}
      onPointerUp={(event) => {
        const start = drag.current;
        if (start?.pointerId !== event.pointerId) return;
        drag.current = null;
        preview(null);
        const next = clamp(start.width + direction * (event.clientX - start.x));
        if (next !== start.width) commit(next);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        preview(null);
      }}
      onKeyDown={(event) => {
        const delta = event.key === "ArrowLeft" ? -8 : event.key === "ArrowRight" ? 8 : 0;
        const next =
          event.key === "Home" ? min : event.key === "End" ? max : clamp(width + direction * delta);
        if (delta === 0 && event.key !== "Home" && event.key !== "End") return;
        event.preventDefault();
        if (next !== width) commit(next);
      }}
    />
  );
}
