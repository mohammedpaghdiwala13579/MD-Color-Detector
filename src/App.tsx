import { Lock } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiquidCurtain } from './components/LiquidCurtain';
import { useSilentColorCamera } from './hooks/useSilentColorCamera';

export default function App() {
  const { status, color, revealCount, frozen, toggleFreeze, retryCamera } =
    useSilentColorCamera();
  const [copiedPulse, setCopiedPulse] = useState<boolean>(false);
  const pulseTimerRef = useRef<number | null>(null);

  const handleCopyHex = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      navigator.clipboard?.writeText(color.hex).catch(() => {
        // Ignore clipboard denial in restricted contexts
      });
      setCopiedPulse(true);
      if (pulseTimerRef.current) {
        window.clearTimeout(pulseTimerRef.current);
      }
      pulseTimerRef.current = window.setTimeout(() => {
        setCopiedPulse(false);
      }, 260);
    },
    [color.hex]
  );

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        toggleFreeze();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleFreeze]);

  const handleCanvasTap = useCallback(() => {
    if (status !== 'active') {
      retryCamera();
    } else {
      toggleFreeze();
    }
  }, [status, retryCamera, toggleFreeze]);

  return (
    <main
      onClick={handleCanvasTap}
      data-camera-status={status}
      data-detected-hex={color.hex}
      data-detected-name={color.name}
      data-frozen={frozen ? 'true' : 'false'}
      data-reveal-count={revealCount}
      className="relative h-screen w-screen overflow-hidden select-none"
    >
      <LiquidCurtain targetHex={color.hex} revealCount={revealCount} />

      <button
        type="button"
        onClick={handleCopyHex}
        aria-label={`Copy detected color code ${color.hex}`}
        data-testid="bottom-left-code"
        className={`fixed bottom-7 left-7 z-20 inline-flex cursor-pointer items-center gap-2.5 bg-transparent p-0 font-mono text-3xl font-semibold tracking-tight tabular-nums transition-transform duration-200 focus-visible:outline-2 focus-visible:outline-offset-4 sm:bottom-9 sm:left-9 sm:text-4xl ${
          copiedPulse ? 'scale-95 opacity-75' : 'scale-100 opacity-100 hover:opacity-85'
        }`}
        style={{
          color: color.contrastText,
          outlineColor: color.contrastText,
        }}
      >
        <span>{color.hex}</span>
        {frozen && <Lock aria-hidden="true" className="h-5 w-5 opacity-75" />}
      </button>

      <div
        data-testid="bottom-right-name"
        className="pointer-events-none fixed right-7 bottom-7 z-20 text-right text-2xl font-medium tracking-tight transition-colors duration-300 sm:right-9 sm:bottom-9 sm:text-3xl"
        style={{ color: color.contrastText }}
      >
        {color.name}
      </div>
    </main>
  );
}
