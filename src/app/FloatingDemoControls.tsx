"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

const viewportInset = 12;
const keyboardStep = 24;

interface PanelPosition {
  left: number;
  top: number;
}

function fitToViewport(position: PanelPosition, panel: DOMRect): PanelPosition {
  return {
    left: Math.max(viewportInset, Math.min(position.left, window.innerWidth - panel.width - viewportInset)),
    top: Math.max(viewportInset, Math.min(position.top, window.innerHeight - panel.height - viewportInset))
  };
}

export default function FloatingDemoControls({ children }: { children: ReactNode }) {
  const panelRef = useRef<HTMLElement>(null);
  const dragOffset = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const [position, setPosition] = useState<PanelPosition | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    function keepOnScreen() {
      if (!panelRef.current) return;
      const bounds = panelRef.current.getBoundingClientRect();
      setPosition((current) => {
        if (!current) return null;
        const fitted = fitToViewport(current, bounds);
        return fitted.left === current.left && fitted.top === current.top ? current : fitted;
      });
    }

    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(keepOnScreen);
    observer?.observe(panel);
    window.addEventListener("resize", keepOnScreen);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", keepOnScreen);
    };
  }, []);

  return (
    <section
      ref={panelRef}
      className="scripted-demo-controls"
      aria-label="Demo controls"
      data-dragging={dragging}
      style={position ? { ...position, right: "auto", bottom: "auto" } : undefined}
    >
      <button
        className="scripted-demo-handle"
        type="button"
        aria-label="Move demo controls"
        title="Drag or use the arrow keys to move"
        onPointerDown={(event) => {
          const panel = panelRef.current;
          if (!panel || !event.isPrimary || event.button !== 0) return;
          const bounds = panel.getBoundingClientRect();
          dragOffset.current = {
            pointerId: event.pointerId,
            x: event.clientX - bounds.left,
            y: event.clientY - bounds.top
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const drag = dragOffset.current;
          const panel = panelRef.current;
          if (!drag || drag.pointerId !== event.pointerId || !panel) return;
          setPosition(fitToViewport({
            left: event.clientX - drag.x,
            top: event.clientY - drag.y
          }, panel.getBoundingClientRect()));
        }}
        onLostPointerCapture={() => {
          dragOffset.current = null;
          setDragging(false);
        }}
        onKeyDown={(event) => {
          const panel = panelRef.current;
          if (!panel) return;
          const directions: Record<string, [number, number]> = {
            ArrowLeft: [-keyboardStep, 0],
            ArrowRight: [keyboardStep, 0],
            ArrowUp: [0, -keyboardStep],
            ArrowDown: [0, keyboardStep]
          };
          if (event.key === "Home") {
            event.preventDefault();
            setPosition(null);
          } else if (Object.hasOwn(directions, event.key)) {
            event.preventDefault();
            const [x, y] = directions[event.key];
            const bounds = panel.getBoundingClientRect();
            setPosition(fitToViewport({ left: bounds.left + x, top: bounds.top + y }, bounds));
          }
        }}
      >
        <span className="scripted-demo-grip" aria-hidden="true" />
        <span>Demo controls</span>
      </button>
      <div className="scripted-demo-playback">{children}</div>
    </section>
  );
}
