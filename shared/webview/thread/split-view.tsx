import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

const minimumNavigator = 220;
const minimumThread = 320;
const columnsFor = (width: number): string => `${width}px 6px minmax(0, 1fr)`;

export const SplitView = ({
  initialWidth = 300,
  navigator,
  onResizeEnd,
  thread,
}: {
  initialWidth?: number;
  navigator: ReactNode;
  onResizeEnd?: (width: number) => void;
  thread: ReactNode;
}): React.JSX.Element => {
  const container = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    frame: number | null;
    left: number;
    pointerId: number;
    width: number;
  } | null>(null);
  const [width, setWidth] = useState(Math.max(initialWidth, minimumNavigator));
  const [available, setAvailable] = useState(900);
  const [dragging, setDragging] = useState(false);
  useLayoutEffect(() => {
    const element = container.current;
    const observer = element
      ? new ResizeObserver(() => {
          setAvailable(element.clientWidth);
        })
      : undefined;
    if (element) {
      setAvailable(element.clientWidth);
      observer?.observe(element);
    }
    return () => {
      observer?.disconnect();
      const frame = drag.current?.frame ?? null;
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, []);
  const maximum = Math.max(minimumNavigator, available - minimumThread - 6);
  const clamp = (value: number): number =>
    Math.max(minimumNavigator, Math.min(maximum, value));
  const paintWidth = (value: number, divider: HTMLDivElement): void => {
    if (container.current !== null) {
      container.current.style.gridTemplateColumns = columnsFor(value);
    }
    divider.setAttribute("aria-valuenow", String(value));
  };
  const finishDrag = (pointerId: number, divider: HTMLDivElement): boolean => {
    const { current } = drag;
    if (current === null || current.pointerId !== pointerId) {
      return false;
    }
    drag.current = null;
    if (current.frame !== null) {
      cancelAnimationFrame(current.frame);
    }
    const next = clamp(current.width);
    paintWidth(next, divider);
    setWidth(next);
    setDragging(false);
    onResizeEnd?.(next);
    return true;
  };
  return (
    <div
      className={`thread-split${dragging ? " dragging" : ""}`}
      ref={container}
      style={{
        gridTemplateColumns: columnsFor(Math.min(width, maximum)),
      }}
    >
      <div className="thread-split-navigator">{navigator}</div>
      <div
        aria-label="Resize Workspace navigator"
        aria-orientation="vertical"
        aria-valuemax={maximum}
        aria-valuemin={minimumNavigator}
        aria-valuenow={Math.min(width, maximum)}
        className="thread-split-divider"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const next = clamp(
              Math.min(width, maximum) + (event.key === "ArrowLeft" ? -16 : 16)
            );
            setWidth(next);
            onResizeEnd?.(next);
          }
        }}
        onPointerCancel={(event) => {
          finishDrag(event.pointerId, event.currentTarget);
        }}
        onLostPointerCapture={(event) => {
          finishDrag(event.pointerId, event.currentTarget);
        }}
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            drag.current !== null ||
            container.current === null
          ) {
            return;
          }
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            frame: null,
            left: container.current.getBoundingClientRect().left,
            pointerId: event.pointerId,
            width: Math.min(width, maximum),
          };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const { current } = drag;
          if (current === null || current.pointerId !== event.pointerId) {
            return;
          }
          current.width = clamp(event.clientX - current.left);
          if (current.frame === null) {
            const { currentTarget: divider } = event;
            // Coalesce pointer events and leave React out of the live resize.
            current.frame = requestAnimationFrame(() => {
              current.frame = null;
              paintWidth(current.width, divider);
            });
          }
        }}
        onPointerUp={(event) => {
          if (finishDrag(event.pointerId, event.currentTarget)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        role="separator"
        tabIndex={0}
      />
      <div className="thread-split-detail">{thread}</div>
    </div>
  );
};
