import { useEffect, useRef } from "react";
import archivalTrayStrip from "@/assets/art/archival-tray-strip.png";
import { cn } from "@/lib/utils";

const FRAME_WIDTH = 155;
const FRAME_HEIGHT = 119;
const FRAME_COUNT = 12;

interface AnimatedTraySpriteProps {
  /** Integer pixel scale factor so crisp pixel edges stay sharp. */
  scale?: 1 | 2;
  className?: string;
}

/**
 * 12-frame pixel-art loop of an archival card tray and mechanical inspection gauge.
 * Draws frames from the transparent sprite strip onto a crisp pixel canvas.
 */
export function AnimatedTraySprite({
  scale = 2,
  className,
}: AnimatedTraySpriteProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const width = FRAME_WIDTH * scale;
  const height = FRAME_HEIGHT * scale;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cancelled = false;
    let rafId = 0;
    let frame = 0;
    let lastTick = 0;
    let visible = true;

    const img = new Image();
    img.src = archivalTrayStrip;

    const drawFrame = (f: number) => {
      if (!img.complete || img.naturalWidth === 0) return;
      ctx.clearRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        img,
        f * FRAME_WIDTH,
        0,
        FRAME_WIDTH,
        FRAME_HEIGHT,
        0,
        0,
        width,
        height,
      );
    };

    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            visible = entry?.isIntersecting ?? true;
          })
        : null;
    observer?.observe(canvas);

    const step = (now: number) => {
      if (cancelled) return;
      rafId = requestAnimationFrame(step);
      if (!visible) return;
      const delay = frame === 0 ? 320 : 115;
      if (now - lastTick >= delay) {
        lastTick = now;
        frame = (frame + 1) % FRAME_COUNT;
        drawFrame(frame);
      }
    };

    img.onload = () => {
      if (cancelled) return;
      drawFrame(0);
      lastTick = performance.now();
      rafId = requestAnimationFrame(step);
    };
    if (img.complete && img.naturalWidth > 0) {
      drawFrame(0);
      lastTick = performance.now();
      rafId = requestAnimationFrame(step);
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [width, height]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="Animated isometric pixel illustration of an archival dataset card tray and inspection gauge"
      width={width}
      height={height}
      className={cn("shrink-0 select-none block", className)}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        imageRendering: "pixelated",
      }}
    />
  );
}
