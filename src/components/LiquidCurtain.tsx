import React, { useEffect, useRef, useState } from 'react';
import {
  createLiquidSimulation,
  stepLiquidSimulation,
  type LiquidSimulation,
} from '../utils/liquidPhysics';

interface LiquidCurtainProps {
  targetHex: string;
  revealCount: number;
}

function drawLiquidFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  hex: string,
  sim: LiquidSimulation
) {
  ctx.clearRect(0, 0, width, height);

  const n = sim.columns;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n; i++) {
    const x = (i / Math.max(1, n - 1)) * width;
    const y = sim.y[i] * height;
    pts.push({ x, y });
  }

  const traceWaveCurve = (yOffset: number) => {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(width, 0);
    ctx.lineTo(pts[n - 1].x, pts[n - 1].y + yOffset);
    for (let i = n - 1; i > 0; i--) {
      const curr = pts[i];
      const prev = pts[i - 1];
      const midX = (curr.x + prev.x) / 2;
      const midY = (curr.y + prev.y) / 2 + yOffset;
      ctx.quadraticCurveTo(curr.x, curr.y + yOffset, midX, midY);
    }
    ctx.lineTo(pts[0].x, pts[0].y + yOffset);
    ctx.closePath();
  };

  // Two-pass translucent edge shadow beneath the falling liquid front (fast on all GPUs)
  traceWaveCurve(12);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.09)';
  ctx.fill();

  traceWaveCurve(5);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
  ctx.fill();

  // Main single-color liquid body
  traceWaveCurve(0);
  ctx.fillStyle = hex;
  ctx.fill();

  // Pinching surface-tension droplets falling ahead of drip tendrils
  for (const drop of sim.droplets) {
    const dx = drop.x * width;
    const dy = drop.y * height;
    ctx.beginPath();
    ctx.ellipse(dx, dy, drop.radius * 0.9, drop.radius * 1.35, 0, 0, Math.PI * 2);
    ctx.fillStyle = hex;
    ctx.fill();

    // Soft highlight bead on droplet
    ctx.beginPath();
    ctx.arc(
      dx - drop.radius * 0.22,
      dy - drop.radius * 0.35,
      Math.max(1, drop.radius * 0.24),
      0,
      Math.PI * 2
    );
    ctx.fillStyle = 'rgba(255, 255, 255, 0.26)';
    ctx.fill();
  }

  // Glossy meniscus highlight along the leading liquid edge
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y - 1.5);
  for (let i = 0; i < n - 1; i++) {
    const curr = pts[i];
    const next = pts[i + 1];
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2 - 1.5;
    ctx.quadraticCurveTo(curr.x, curr.y - 1.5, midX, midY);
  }
  ctx.lineTo(pts[n - 1].x, pts[n - 1].y - 1.5);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

export const LiquidCurtain: React.FC<LiquidCurtainProps> = ({
  targetHex,
  revealCount,
}) => {
  const [baseHex, setBaseHex] = useState<string>(targetHex);
  const [pouring, setPouring] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const baseHexRef = useRef<string>(targetHex);
  const lastStartedHexRef = useRef<string>(targetHex);
  const pouringRef = useRef<boolean>(false);
  const seedRef = useRef<number>(1);

  useEffect(() => {
    baseHexRef.current = baseHex;
  }, [baseHex]);

  useEffect(() => {
    if (revealCount === 0 && targetHex === baseHexRef.current) {
      return;
    }

    if (pouringRef.current) {
      setBaseHex(lastStartedHexRef.current);
    }

    lastStartedHexRef.current = targetHex;
    pouringRef.current = true;
    setPouring(true);
    let sim = createLiquidSimulation(++seedRef.current, 64);
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dtMs = now - lastTime;
      lastTime = now;
      sim = stepLiquidSimulation(sim, dtMs);

      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = window.innerWidth;
        const h = window.innerHeight;
        const targetW = Math.max(1, Math.round(w * dpr));
        const targetH = Math.max(1, Math.round(h * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawLiquidFrame(ctx, w, h, targetHex, sim);
        }
      }

      if (!sim.complete) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        pouringRef.current = false;
        setBaseHex(targetHex);
        setPouring(false);
        rafRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [targetHex, revealCount]);

  return (
    <div
      aria-hidden="true"
      data-testid="liquid-canvas"
      data-base-hex={baseHex}
      data-pouring={pouring ? 'true' : 'false'}
      className="pointer-events-none fixed inset-0 overflow-hidden"
      style={{ backgroundColor: baseHex }}
    >
      <canvas
        ref={canvasRef}
        className={pouring ? 'block h-full w-full' : 'hidden'}
      />
    </div>
  );
};
