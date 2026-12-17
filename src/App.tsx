import { Lock, SwitchCamera } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiquidCurtain } from './components/LiquidCurtain';
import { useSilentColorCamera } from './hooks/useSilentColorCamera';

export default function App() {
  const {
    status,
    color,
    revealCount,
    frozen,
    facingMode,
    toggleFreeze,
    toggleFacingMode,
    retryCamera,
  } = useSilentColorCamera();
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

  const handleSwitchCamera = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      toggleFacingMode();
    },
    [toggleFacingMode]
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

  const isBackCamera = facingMode === 'environment';
  const pillBg =
    color.contrastText === '#F8FAFC'
      ? isBackCamera
        ? 'rgba(248, 250, 252, 0.24)'
        : 'rgba(248, 250, 252, 0.10)'
      : isBackCamera
        ? 'rgba(11, 15, 23, 0.20)'
        : 'rgba(11, 15, 23, 0.08)';

  return (
    <main
      onClick={handleCanvasTap}
      data-camera-status={status}
      data-detected-hex={color.hex}
      data-detected-name={color.name}
      data-frozen={frozen ? 'true' : 'false'}
      data-facing-mode={facingMode}
      data-reveal-count={revealCount}
      className="relative h-dvh w-screen touch-manipulation overflow-hidden select-none"
    >
      <LiquidCurtain targetHex={color.hex} revealCount={revealCount} />

      <button
        type="button"
        onClick={handleSwitchCamera}
        aria-label={isBackCamera ? 'Using back camera, tap for front camera' : 'Use back camera'}
        aria-pressed={isBackCamera}
        title={isBackCamera ? 'Back camera active' : 'Switch to back camera'}
        data-testid="camera-facing-toggle"
        className="fixed z-20 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full backdrop-blur-xs transition-all duration-200 hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2"
        style={{
          top: 'max(1.25rem, env(safe-area-inset-top))',
          right: 'max(1.25rem, env(safe-area-inset-right))',
          backgroundColor: pillBg,
          color: color.contrastText,
          outlineColor: color.contrastText,
          opacity: isBackCamera ? 0.95 : 0.6,
        }}
      >
        <SwitchCamera aria-hidden="true" className="h-4 w-4" />
      </button>

      <button
        type="button"
        onClick={handleCopyHex}
        aria-label={`Copy detected color code ${color.hex}`}
        data-testid="bottom-left-code"
        className={`fixed z-20 inline-flex cursor-pointer items-center gap-2 bg-transparent p-0 font-mono text-2xl font-semibold tracking-tight tabular-nums transition-transform duration-200 focus-visible:outline-2 focus-visible:outline-offset-4 sm:text-4xl ${
          copiedPulse ? 'scale-95 opacity-75' : 'scale-100 opacity-100 hover:opacity-85'
        }`}
        style={{
          bottom: 'max(1.5rem, env(safe-area-inset-bottom))',
          left: 'max(1.25rem, env(safe-area-inset-left))',
          color: color.contrastText,
          outlineColor: color.contrastText,
        }}
      >
        <span>{color.hex}</span>
        {frozen && <Lock aria-hidden="true" className="h-4 w-4 opacity-80 sm:h-5 sm:w-5" />}
      </button>

      <div
        data-testid="bottom-right-name"
        className="pointer-events-none fixed z-20 max-w-[50vw] truncate text-right text-xl font-medium tracking-tight transition-colors duration-300 sm:max-w-[55vw] sm:text-3xl"
        style={{
          bottom: 'max(1.5rem, env(safe-area-inset-bottom))',
          right: 'max(1.25rem, env(safe-area-inset-right))',
          color: color.contrastText,
        }}
      >
        {color.name}
      </div>
    </main>
  );
}
