import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildDetectedColorInfo,
  hexToRgb,
  type DetectedColorInfo,
  type RGB,
} from '../utils/colorConversion';
import {
  createInitialStabilizerState,
  extractDominantCenterColor,
  stepColorStabilizer,
  type StabilizerState,
} from '../utils/frameSampler';

export type CameraStatus =
  | 'starting'
  | 'active'
  | 'permission_denied'
  | 'unavailable';

export type CameraFacingMode = 'user' | 'environment';

export interface CameraDeviceOption {
  deviceId: string;
  label: string;
}

export interface SilentColorCameraState {
  status: CameraStatus;
  errorMessage: string | null;
  color: DetectedColorInfo;
  revealCount: number;
  frozen: boolean;
  facingMode: CameraFacingMode;
  cameras: CameraDeviceOption[];
  activeDeviceId: string | null;
  toggleFreeze: () => void;
  toggleFacingMode: () => void;
  retryCamera: (deviceId?: string) => void;
  presentTestColor: (hex: string) => void;
}

const DEFAULT_COLOR: DetectedColorInfo = buildDetectedColorInfo({
  r: 20,
  g: 27,
  b: 40,
});

export function useSilentColorCamera(): SilentColorCameraState {
  const [status, setStatus] = useState<CameraStatus>('starting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [color, setColor] = useState<DetectedColorInfo>(DEFAULT_COLOR);
  const [revealCount, setRevealCount] = useState<number>(0);
  const [frozen, setFrozen] = useState<boolean>(false);
  const [facingMode, setFacingMode] = useState<CameraFacingMode>('user');
  const [cameras, setCameras] = useState<CameraDeviceOption[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);

  const frozenRef = useRef<boolean>(false);
  const facingModeRef = useRef<CameraFacingMode>('user');
  const streamRef = useRef<MediaStream | null>(null);
  const stabilizerRef = useRef<StabilizerState>(createInitialStabilizerState());
  const offscreenVideoRef = useRef<HTMLVideoElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamStartTimeRef = useRef<number>(0);

  useEffect(() => {
    frozenRef.current = frozen;
  }, [frozen]);

  useEffect(() => {
    facingModeRef.current = facingMode;
  }, [facingMode]);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (offscreenVideoRef.current) {
      offscreenVideoRef.current.srcObject = null;
      if (offscreenVideoRef.current.parentNode) {
        offscreenVideoRef.current.parentNode.removeChild(offscreenVideoRef.current);
      }
      offscreenVideoRef.current = null;
    }
  }, []);

  const applySampleRgb = useCallback((rgb: RGB) => {
    if (frozenRef.current) return;
    const step = stepColorStabilizer(stabilizerRef.current, rgb, performance.now());
    stabilizerRef.current = step.nextState;
    if (step.shouldTriggerReveal) {
      setColor(buildDetectedColorInfo(step.displayRgb));
      setRevealCount((c) => c + 1);
    }
    if (step.shouldAutoLock) {
      frozenRef.current = true;
      setFrozen(true);
    }
  }, []);

  const startCamera = useCallback(
    async (preferredDeviceId?: string, requestedFacing?: CameraFacingMode) => {
      stopStream();

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        setStatus('unavailable');
        setErrorMessage('Camera API is not available in this browser context.');
        return;
      }

      setStatus('starting');
      setErrorMessage(null);

      const targetFacing = requestedFacing ?? facingModeRef.current;

      const acquireStream = async (): Promise<MediaStream> => {
        if (preferredDeviceId) {
          return navigator.mediaDevices.getUserMedia({
            video: {
              deviceId: { exact: preferredDeviceId },
              width: { ideal: 640 },
              height: { ideal: 480 },
            },
            audio: false,
          });
        }

        if (targetFacing === 'environment') {
          try {
            return await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: { exact: 'environment' },
                width: { ideal: 640 },
                height: { ideal: 480 },
              },
              audio: false,
            });
          } catch (err) {
            const errName = err instanceof Error ? err.name : '';
            if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
              throw err;
            }
            // Fallback gracefully on single-camera Windows laptops or browsers without exact rear camera
          }
        }

        try {
          return await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: targetFacing },
              width: { ideal: 640 },
              height: { ideal: 480 },
            },
            audio: false,
          });
        } catch (err) {
          const errName = err instanceof Error ? err.name : '';
          if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
            throw err;
          }
          return navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 640 },
              height: { ideal: 480 },
            },
            audio: false,
          });
        }
      };

      try {
        const stream = await acquireStream();

        streamRef.current = stream;
        streamStartTimeRef.current = performance.now();

        // Attach hidden 1x1 off-DOM-flow video element so Chromium/Edge on Windows
        // and mobile Safari/Chrome continuously decode live frames while showing ZERO camera preview
        const video = document.createElement('video');
        video.setAttribute('aria-hidden', 'true');
        video.setAttribute('playsinline', 'true');
        video.setAttribute('webkit-playsinline', 'true');
        video.tabIndex = -1;
        video.playsInline = true;
        video.muted = true;
        video.autoplay = true;
        video.style.position = 'fixed';
        video.style.left = '-9999px';
        video.style.top = '0';
        video.style.width = '1px';
        video.style.height = '1px';
        video.style.opacity = '0';
        video.style.pointerEvents = 'none';
        document.body.appendChild(video);

        video.srcObject = stream;
        offscreenVideoRef.current = video;

        await video.play().catch(() => {
          // Will resume once metadata loads
        });

        if (navigator.mediaDevices.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = devices
            .filter((d) => d.kind === 'videoinput')
            .map((d, idx) => ({
              deviceId: d.deviceId,
              label: d.label || `Camera ${idx + 1}`,
            }));
          setCameras(videoInputs);
          const trackDeviceId = stream.getVideoTracks()[0]?.getSettings()?.deviceId ?? null;
          setActiveDeviceId(trackDeviceId);
        }

        stabilizerRef.current = createInitialStabilizerState();
        setStatus('active');
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setStatus('permission_denied');
          setErrorMessage(
            'Camera permission was blocked. Allow camera access in your browser to detect object colors.'
          );
        } else {
          setStatus('unavailable');
          setErrorMessage(
            'No active webcam detected. Connect a camera or test the detector with a sample object below.'
          );
        }
      }
    },
    [stopStream]
  );

  // Start silent background capture immediately on mount
  useEffect(() => {
    void startCamera();
    return () => stopStream();
  }, [startCamera, stopStream]);

  // Sample hidden video frames at ~10 Hz when active
  useEffect(() => {
    if (status !== 'active') return;

    const canvas = offscreenCanvasRef.current ?? document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    offscreenCanvasRef.current = canvas;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const intervalId = window.setInterval(() => {
      if (frozenRef.current) return;
      const video = offscreenVideoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;
      if (video.paused) {
        void video.play().catch(() => {});
      }

      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const sample = extractDominantCenterColor(
        imageData.data,
        canvas.width,
        canvas.height
      );

      // Skip initial auto-exposure / shutter-warmup frames during first 700ms
      const elapsedSinceStart = performance.now() - streamStartTimeRef.current;
      if (elapsedSinceStart < 700 && sample.luminance < 0.04) {
        return;
      }

      if (sample.pixelCount > 0 && sample.confidence >= 0.25) {
        applySampleRgb(sample.rgb);
      }
    }, 100);

    return () => window.clearInterval(intervalId);
  }, [status, applySampleRgb]);

  const toggleFreeze = useCallback(() => {
    setFrozen((prev) => {
      const next = !prev;
      frozenRef.current = next;
      if (!next) {
        // Reset stabilizer so tapping to unlock immediately scans the next color cleanly
        stabilizerRef.current = createInitialStabilizerState();
      }
      return next;
    });
  }, []);

  const toggleFacingMode = useCallback(() => {
    const nextFacing: CameraFacingMode =
      facingModeRef.current === 'environment' ? 'user' : 'environment';
    facingModeRef.current = nextFacing;
    setFacingMode(nextFacing);
    frozenRef.current = false;
    setFrozen(false);
    void startCamera(undefined, nextFacing);
  }, [startCamera]);

  const presentTestColor = useCallback((hex: string) => {
    const rgb = hexToRgb(hex);
    setFrozen(false);
    frozenRef.current = false;
    const now = performance.now();
    stabilizerRef.current = {
      smoothedRgb: rgb,
      lockedRgb: rgb,
      lastRawRgb: rgb,
      candidateSamples: [],
      hasInitialReading: true,
      focusStartedAtMs: now,
      lastRevealAtMs: now,
    };
    setColor(buildDetectedColorInfo(rgb));
    setRevealCount((c) => c + 1);
  }, []);

  return {
    status,
    errorMessage,
    color,
    revealCount,
    frozen,
    facingMode,
    cameras,
    activeDeviceId,
    toggleFreeze,
    toggleFacingMode,
    retryCamera: startCamera,
    presentTestColor,
  };
}
