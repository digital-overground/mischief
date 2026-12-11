import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

const minimumNavigator = 220;
const minimumThread = 320;

export const SplitView = ({
  navigator,
  thread,
}: {
  navigator: ReactNode;
  thread: ReactNode;
}): React.JSX.Element => {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(300);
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
    };
  }, []);
  const maximum = Math.max(minimumNavigator, available - minimumThread - 6);
  const resize = (value: number): void => {
    setWidth(Math.max(minimumNavigator, Math.min(maximum, value)));
  };
  return (
    <div
      className={`thread-split${dragging ? " dragging" : ""}`}
      ref={container}
      style={{
        gridTemplateColumns: `${Math.min(width, maximum)}px 6px minmax(0, 1fr)`,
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
            resize(width + (event.key === "ArrowLeft" ? -16 : 16));
          }
        }}
        onPointerCancel={() => {
          setDragging(false);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return;
          }
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => {
          if (dragging && container.current) {
            resize(
              event.clientX - container.current.getBoundingClientRect().left
            );
          }
        }}
        onPointerUp={(event) => {
          if (dragging) {
            event.currentTarget.releasePointerCapture(event.pointerId);
            setDragging(false);
          }
        }}
        role="separator"
        tabIndex={0}
      />
      <div className="thread-split-detail">{thread}</div>
    </div>
  );
};
