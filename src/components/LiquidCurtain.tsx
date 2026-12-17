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

  const traceClosedLiquidSheet = (yOffset: number) => {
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

  const traceWaveSpline = (yOffset: number) => {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y + yOffset);
    for (let i = 0; i < n - 1; i++) {
      const curr = pts[i];
      const next = pts[i + 1];
      const midX = (curr.x + next.x) / 2;
      const midY = (curr.y + next.y) / 2 + yOffset;
      ctx.quadraticCurveTo(curr.x, curr.y + yOffset, midX, midY);
    }
    ctx.lineTo(pts[n - 1].x, pts[n - 1].y + yOffset);
  };

  // 1. Multi-tier contact ambient-occlusion shadow underneath the falling liquid lip
  traceClosedLiquidSheet(16);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.06)';
  ctx.fill();

  traceClosedLiquidSheet(8);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.11)';
  ctx.fill();

  traceClosedLiquidSheet(3);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
  ctx.fill();

  // 2. Main single-color viscous liquid body
  traceClosedLiquidSheet(0);
  ctx.fillStyle = hex;
  ctx.fill();

  // 3. Soft internal subsurface laminar sheen band hugging behind the meniscus edge
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  traceWaveSpline(-10);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
  ctx.lineWidth = 14;
  ctx.stroke();

  // 4. Precision crisp glossy meniscus highlight along the advancing fluid crest
  traceWaveSpline(-1.5);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.restore();

  // 5. Dynamically pinched teardrop droplets with velocity stretch & specular bead
  for (const drop of sim.droplets) {
    const dx = drop.x * width;
    const dy = drop.y * height;
    const rx = drop.radius * 0.85;
    const ry = drop.radius * drop.stretch;

    // Subtle drop shadow
    ctx.beginPath();
    ctx.ellipse(dx, dy + 3, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.fill();

    // Droplet body in exact target color
    ctx.beginPath();
    ctx.ellipse(dx, dy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = hex;
    ctx.fill();

    // Specular highlight bead
    ctx.beginPath();
    ctx.arc(
      dx - rx * 0.26,
      dy - ry * 0.32,
      Math.max(1, drop.radius * 0.26),
      0,
      Math.PI * 2
    );
    ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.fill();
  }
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
    let sim = createLiquidSimulation(++seedRef.current, 128);
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dtMs = now - lastTime;
      lastTime = now;
      sim = stepLiquidSimulation(sim, dtMs);

      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = canvas.parentElement?.clientWidth || window.innerWidth;
        const h = canvas.parentElement?.clientHeight || window.innerHeight;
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
