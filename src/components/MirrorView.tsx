import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  Camera,
  ExternalLink,
  Home,
  Keyboard,
  Layers,
  Loader2,
  MonitorSmartphone,
  Play,
  Power,
  Smartphone,
  Square,
  Sun,
  Volume1,
  Volume2,
  Wifi,
} from "lucide-react";
import { api } from "../lib/api";
import { useExplorerStore } from "../store/useExplorerStore";
import type { DisplayInfo } from "../types";

export interface MirrorViewProps {
  serial?: string;
  deviceModel?: string;
}

type StreamMode = "h264" | "png";
type ResolutionOption = 720 | 1080 | 0;
type BitrateOption = 4 | 8 | 12 | 20;

const FLAG_KEY_FRAME = 0x01;
const FLAG_PNG = 0x02;
const FLAG_DONE = 0x04;
const FLAG_ERROR = 0x08;

interface TouchRipple {
  id: number;
  xPct: number;
  yPct: number;
  kind: "tap" | "swipe";
  x2Pct?: number;
  y2Pct?: number;
}

interface PointerDragState {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startDevX: number;
  startDevY: number;
  startTime: number;
  lastMoveTime: number;
}

const SPECIAL_KEY_MAP: Record<string, number> = {
  Enter: 66,
  Backspace: 67,
  Escape: 4,
  Home: 3,
  Tab: 61,
  Delete: 112,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  " ": 62,
};

function hasWebCodecsSupport(): boolean {
  return (
    typeof window !== "undefined" &&
    "VideoDecoder" in window &&
    "EncodedVideoChunk" in window
  );
}

/**
 * Inspects an Annex-B H.264 buffer for an SPS NAL unit (type 7) and builds
 * an exact WebCodecs `avc1.PPCCLL` codec string. Falls back to Baseline L3.1.
 */
function extractAvcCodecFromAnnexB(data: Uint8Array): string | null {
  for (let i = 0; i + 6 < data.length; i += 1) {
    const is4 = data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1;
    const is3 = !is4 && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1;
    if (!is4 && !is3) continue;
    const nalOffset = i + (is4 ? 4 : 3);
    if (nalOffset + 3 >= data.length) continue;
    const nalType = data[nalOffset] & 0x1f;
    if (nalType === 7) {
      const profile = data[nalOffset + 1].toString(16).padStart(2, "0");
      const compat = data[nalOffset + 2].toString(16).padStart(2, "0");
      const level = data[nalOffset + 3].toString(16).padStart(2, "0");
      return `avc1.${profile}${compat}${level}`;
    }
  }
  return null;
}

function containsIdrOrSps(data: Uint8Array): boolean {
  for (let i = 0; i + 4 < data.length; i += 1) {
    const is4 = data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1;
    const is3 = !is4 && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1;
    if (!is4 && !is3) continue;
    const nalOffset = i + (is4 ? 4 : 3);
    if (nalOffset >= data.length) continue;
    const nalType = data[nalOffset] & 0x1f;
    if (nalType === 5 || nalType === 7) return true;
  }
  return false;
}

export const MirrorView: React.FC<MirrorViewProps> = ({
  serial: propSerial,
  deviceModel: propModel,
}) => {
  const devices = useExplorerStore((s) => s.devices);
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const addToast = useExplorerStore((s) => s.addToast);

  const onlineDevices = useMemo(
    () => devices.filter((d) => d.state === "device"),
    [devices]
  );

  const activePanel = useMemo(
    () => panels.find((p) => p.id === activePanelId) ?? panels[0],
    [panels, activePanelId]
  );

  const fallbackSerial = activePanel?.serial || onlineDevices[0]?.serial || "";
  const [selectedSerial, setSelectedSerial] = useState<string>(
    propSerial ?? fallbackSerial
  );

  useEffect(() => {
    if (propSerial !== undefined) {
      setSelectedSerial(propSerial);
    } else if (
      fallbackSerial &&
      (!selectedSerial || !onlineDevices.some((d) => d.serial === selectedSerial))
    ) {
      setSelectedSerial(fallbackSerial);
    }
  }, [propSerial, fallbackSerial, onlineDevices, selectedSerial]);

  const serial = propSerial ?? selectedSerial;
  const resolvedDevice = useMemo(
    () => devices.find((d) => d.serial === serial),
    [devices, serial]
  );
  const displayModel = propModel || resolvedDevice?.model || serial || "No Device";

  const webCodecsSupported = useMemo(() => hasWebCodecsSupport(), []);
  const [mode, setMode] = useState<StreamMode>(() =>
    webCodecsSupported ? "h264" : "png"
  );
  const [maxSize, setMaxSize] = useState<ResolutionOption>(1080);
  const [bitrate, setBitrate] = useState<BitrateOption>(8);

  const [streaming, setStreaming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [activeCodec, setActiveCodec] = useState<"h264" | "png" | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [displayInfo, setDisplayInfo] = useState<DisplayInfo | null>(null);
  const [streamResolution, setStreamResolution] = useState<{
    w: number;
    h: number;
  } | null>(null);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [ripples, setRipples] = useState<TouchRipple[]>([]);
  const [capturingPng, setCapturingPng] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const fpsBadgeRef = useRef<HTMLSpanElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const streamIdRef = useRef<string | null>(null);
  const streamGenRef = useRef<number>(0);
  const startingRef = useRef<boolean>(false);
  const hasFrameRef = useRef<boolean>(false);
  const activeCodecRef = useRef<"h264" | "png" | null>(null);
  const decoderRef = useRef<VideoDecoder | null>(null);
  const decoderCodecRef = useRef<string | null>(null);
  const gotKeyFrameRef = useRef<boolean>(false);
  const pngDecodingRef = useRef<boolean>(false);
  const frameTimestampsRef = useRef<number[]>([]);
  const dragRef = useRef<PointerDragState | null>(null);
  const wheelLockRef = useRef<number>(0);
  const rippleIdRef = useRef<number>(0);
  const typeBufferRef = useRef<string>("");
  const typeTimerRef = useRef<number | null>(null);

  const pushRipple = useCallback(
    (ripple: Omit<TouchRipple, "id">) => {
      const id = ++rippleIdRef.current;
      setRipples((prev) => [...prev.slice(-5), { ...ripple, id }]);
      window.setTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.id !== id));
      }, 420);
    },
    []
  );

  const getCanvasCtx = useCallback((canvas: HTMLCanvasElement) => {
    if (!ctxRef.current || ctxRef.current.canvas !== canvas) {
      ctxRef.current = canvas.getContext("2d", {
        alpha: false,
        desynchronized: true,
      });
    }
    return ctxRef.current;
  }, []);

  const markFrameReady = useCallback(() => {
    if (!hasFrameRef.current) {
      hasFrameRef.current = true;
      setHasFrame(true);
    }
  }, []);

  const recordFrameTick = useCallback(() => {
    const now = performance.now();
    const arr = frameTimestampsRef.current;
    arr.push(now);
    const cutoff = now - 1000;
    while (arr.length > 0 && arr[0] < cutoff) {
      arr.shift();
    }
  }, []);

  // Update FPS badge via DOM ref at 2 Hz — zero per-frame React re-renders
  useEffect(() => {
    if (!streaming) {
      if (fpsBadgeRef.current) {
        fpsBadgeRef.current.textContent = "IDLE";
      }
      return;
    }
    const timer = window.setInterval(() => {
      const now = performance.now();
      const arr = frameTimestampsRef.current;
      const cutoff = now - 1000;
      while (arr.length > 0 && arr[0] < cutoff) {
        arr.shift();
      }
      if (fpsBadgeRef.current) {
        fpsBadgeRef.current.textContent = `${arr.length} FPS`;
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [streaming]);

  const closeDecoder = useCallback(() => {
    const dec = decoderRef.current;
    decoderRef.current = null;
    decoderCodecRef.current = null;
    gotKeyFrameRef.current = false;
    if (dec) {
      try {
        if (dec.state !== "closed") {
          dec.close();
        }
      } catch {
        // Ignore decoder cleanup errors
      }
    }
  }, []);

  const ensureDecoder = useCallback(
    (codecString: string): VideoDecoder | null => {
      if (!hasWebCodecsSupport()) return null;

      const existing = decoderRef.current;
      if (
        existing &&
        existing.state === "configured" &&
        decoderCodecRef.current === codecString
      ) {
        return existing;
      }

      closeDecoder();

      const dec = new VideoDecoder({
        output: (frame: VideoFrame) => {
          try {
            const canvas = canvasRef.current;
            if (!canvas) return;
            const w = frame.displayWidth || frame.codedWidth;
            const h = frame.displayHeight || frame.codedHeight;
            if (w > 0 && h > 0) {
              if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
                setStreamResolution({ w, h });
              }
              const ctx = getCanvasCtx(canvas);
              if (ctx) {
                ctx.drawImage(frame, 0, 0, w, h);
                markFrameReady();
                recordFrameTick();
              }
            }
          } finally {
            frame.close();
          }
        },
        error: (err: DOMException) => {
          gotKeyFrameRef.current = false;
          setStreamError(`VideoDecoder error: ${err.message}`);
        },
      });

      try {
        dec.configure({
          codec: codecString,
          hardwareAcceleration: "prefer-hardware",
          optimizeForLatency: true,
        });
        decoderRef.current = dec;
        decoderCodecRef.current = codecString;
        return dec;
      } catch {
        try {
          dec.configure({
            codec: "avc1.42001f",
            hardwareAcceleration: "prefer-hardware",
            optimizeForLatency: true,
          });
          decoderRef.current = dec;
          decoderCodecRef.current = "avc1.42001f";
          return dec;
        } catch (fallbackErr) {
          setStreamError(
            `Failed to configure H.264 decoder: ${String(fallbackErr)}`
          );
          try {
            dec.close();
          } catch {
            // ignore
          }
          return null;
        }
      }
    },
    [closeDecoder, getCanvasCtx, markFrameReady, recordFrameTick]
  );

  const renderPngPayload = useCallback(
    (buf: ArrayBuffer) => {
      if (pngDecodingRef.current) return;
      pngDecodingRef.current = true;
      const blob = new Blob([new Uint8Array(buf, 17)], { type: "image/png" });

      createImageBitmap(blob)
        .then((bitmap) => {
          try {
            const canvas = canvasRef.current;
            if (!canvas) return;
            if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
              canvas.width = bitmap.width;
              canvas.height = bitmap.height;
              setStreamResolution({ w: bitmap.width, h: bitmap.height });
            }
            const ctx = getCanvasCtx(canvas);
            if (ctx) {
              ctx.drawImage(bitmap, 0, 0);
              markFrameReady();
              recordFrameTick();
            }
          } finally {
            bitmap.close();
          }
        })
        .catch(() => {
          // Skip malformed PNG frame
        })
        .finally(() => {
          pngDecodingRef.current = false;
        });
    },
    [getCanvasCtx, markFrameReady, recordFrameTick]
  );

  const handleBinaryFrame = useCallback(
    (gen: number, buf: ArrayBuffer) => {
      if (gen !== streamGenRef.current) return;
      if (buf.byteLength < 17) return;

      const view = new DataView(buf);
      const flags = view.getUint8(0);
      const timestampMs =
        view.getUint32(9, true) + view.getUint32(13, true) * 4294967296;

      const isKeyFlag = (flags & FLAG_KEY_FRAME) !== 0;
      const isPng = (flags & FLAG_PNG) !== 0;
      const isDone = (flags & FLAG_DONE) !== 0;
      const isError = (flags & FLAG_ERROR) !== 0;
      const payload = new Uint8Array(buf, 17);

      if (isError && payload.byteLength > 0) {
        setStreamError(new TextDecoder().decode(payload));
      }

      if (isDone) {
        setStreaming(false);
        setStarting(false);
        startingRef.current = false;
        streamIdRef.current = null;
        frameTimestampsRef.current = [];
        if (fpsBadgeRef.current) {
          fpsBadgeRef.current.textContent = "IDLE";
        }
        closeDecoder();
        return;
      }

      if (payload.byteLength === 0) return;

      const nextCodec: "h264" | "png" = isPng ? "png" : "h264";
      if (activeCodecRef.current !== nextCodec) {
        activeCodecRef.current = nextCodec;
        setActiveCodec(nextCodec);
      }

      if (isPng || !hasWebCodecsSupport()) {
        renderPngPayload(buf);
        return;
      }

      const isKey = isKeyFlag || containsIdrOrSps(payload);
      if (!gotKeyFrameRef.current && !isKey) {
        return;
      }

      const detectedCodec =
        extractAvcCodecFromAnnexB(payload) ||
        decoderCodecRef.current ||
        "avc1.42001f";
      const dec = ensureDecoder(detectedCodec);
      if (!dec || dec.state !== "configured") return;

      // Drop stale delta frames aggressively so displayed video is always freshest
      if (dec.decodeQueueSize > 2 && !isKey) {
        return;
      }

      try {
        const chunk = new EncodedVideoChunk({
          type: isKey ? "key" : "delta",
          timestamp: Math.max(0, Math.round(timestampMs * 1000)),
          data: payload,
        });
        dec.decode(chunk);
        if (isKey) {
          gotKeyFrameRef.current = true;
        }
      } catch {
        gotKeyFrameRef.current = false;
      }
    },
    [closeDecoder, ensureDecoder, renderPngPayload]
  );

  const stopStream = useCallback(async () => {
    streamGenRef.current += 1;
    const sid = streamIdRef.current;
    streamIdRef.current = null;
    startingRef.current = false;
    frameTimestampsRef.current = [];

    closeDecoder();
    setStreaming(false);
    setStarting(false);
    if (fpsBadgeRef.current) {
      fpsBadgeRef.current.textContent = "IDLE";
    }

    if (sid) {
      try {
        await api.stopMirror(sid);
      } catch {
        // Ignore stop errors if already stopped
      }
    }
  }, [closeDecoder]);

  const startStream = useCallback(async () => {
    if (!serial) {
      addToast("error", "No connected device available for mirroring");
      return;
    }
    await stopStream();
    const gen = ++streamGenRef.current;
    setStreamError(null);
    setStarting(true);
    startingRef.current = true;
    gotKeyFrameRef.current = false;
    frameTimestampsRef.current = [];

    const effectiveMode: StreamMode =
      mode === "h264" && !webCodecsSupported ? "png" : mode;
    if (mode === "h264" && !webCodecsSupported) {
      setMode("png");
      addToast("info", "WebCodecs unavailable; using PNG Compatibility mode");
    }

    try {
      api
        .getDisplayInfo(serial)
        .then((info) => setDisplayInfo(info))
        .catch(() => {});

      const sid = await api.startMirror(
        serial,
        effectiveMode,
        maxSize,
        bitrate,
        (buf) => handleBinaryFrame(gen, buf)
      );
      if (!startingRef.current || gen !== streamGenRef.current) {
        await api.stopMirror(sid).catch(() => {});
        return;
      }

      streamIdRef.current = sid;
      startingRef.current = false;
      setStarting(false);
      setStreaming(true);
      activeCodecRef.current = effectiveMode;
      setActiveCodec(effectiveMode);
    } catch (err) {
      startingRef.current = false;
      setStarting(false);
      setStreaming(false);
      const msg = String(err);
      setStreamError(msg);
      addToast("error", `Mirror failed: ${msg}`);
    }
  }, [
    addToast,
    bitrate,
    handleBinaryFrame,
    maxSize,
    mode,
    serial,
    stopStream,
    webCodecsSupported,
  ]);

  // Fetch display info when serial changes, and stop any previous stream
  useEffect(() => {
    void stopStream();
    if (typeTimerRef.current !== null) {
      window.clearTimeout(typeTimerRef.current);
      typeTimerRef.current = null;
    }
    typeBufferRef.current = "";
    hasFrameRef.current = false;
    activeCodecRef.current = null;
    setHasFrame(false);
    setStreamResolution(null);
    setStreamError(null);
    if (!serial) {
      setDisplayInfo(null);
      return;
    }
    let cancelled = false;
    api
      .getDisplayInfo(serial)
      .then((info) => {
        if (!cancelled) setDisplayInfo(info);
      })
      .catch(() => {
        if (!cancelled) setDisplayInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [serial, stopStream]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (typeTimerRef.current !== null) {
        window.clearTimeout(typeTimerRef.current);
        typeTimerRef.current = null;
      }
      typeBufferRef.current = "";
      void stopStream();
    };
  }, [stopStream]);

  // Map client pointer coordinates to physical Android display coordinates
  const mapClientToDevice = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      const normX = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const normY = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));

      const physW = displayInfo?.width || canvas.width || 1080;
      const physH = displayInfo?.height || canvas.height || 2400;

      // Handle landscape rotation if canvas aspect disagrees with physical portrait size
      const canvasLandscape = canvas.width > canvas.height;
      const physLandscape = physW > physH;
      const targetW = canvasLandscape !== physLandscape ? physH : physW;
      const targetH = canvasLandscape !== physLandscape ? physW : physH;

      return {
        devX: Math.round(normX * targetW),
        devY: Math.round(normY * targetH),
        xPct: normX * 100,
        yPct: normY * 100,
      };
    },
    [displayInfo]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !serial || !hasFrame) return;
    stageRef.current?.focus();
    const mapped = mapClientToDevice(e.clientX, e.clientY);
    if (!mapped) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    const now = performance.now();
    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startDevX: mapped.devX,
      startDevY: mapped.devY,
      startTime: now,
      lastMoveTime: now,
    };

    api.mirrorTouchEvent(serial, "down", mapped.devX, mapped.devY).catch(() => {});
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !serial) return;
    const now = performance.now();
    if (now - drag.lastMoveTime < 16) return;
    drag.lastMoveTime = now;

    const mapped = mapClientToDevice(e.clientX, e.clientY);
    if (!mapped) return;

    api.mirrorTouchEvent(serial, "move", mapped.devX, mapped.devY).catch(() => {});
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!serial) return;

    const mapped = mapClientToDevice(e.clientX, e.clientY);
    if (!mapped) return;

    api.mirrorTouchEvent(serial, "up", mapped.devX, mapped.devY).catch(() => {});

    const distPx = Math.hypot(
      e.clientX - drag.startClientX,
      e.clientY - drag.startClientY
    );

    if (distPx < 12) {
      pushRipple({ xPct: mapped.xPct, yPct: mapped.yPct, kind: "tap" });
    } else {
      const startMapped = mapClientToDevice(drag.startClientX, drag.startClientY);
      pushRipple({
        xPct: startMapped?.xPct ?? mapped.xPct,
        yPct: startMapped?.yPct ?? mapped.yPct,
        x2Pct: mapped.xPct,
        y2Pct: mapped.yPct,
        kind: "swipe",
      });
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!serial || !hasFrame) return;
    e.preventDefault();
    const now = performance.now();
    if (now - wheelLockRef.current < 160) return;
    wheelLockRef.current = now;

    const mapped = mapClientToDevice(e.clientX, e.clientY);
    if (!mapped) return;

    const canvas = canvasRef.current;
    const physH = displayInfo?.height || canvas?.height || 2400;
    const deltaY = Math.round(physH * 0.22);
    // Scroll down (deltaY > 0) = finger swipes up
    const y2 =
      e.deltaY > 0
        ? Math.max(10, mapped.devY - deltaY)
        : Math.min(physH - 10, mapped.devY + deltaY);

    api
      .sendTouchSwipe(serial, mapped.devX, mapped.devY, mapped.devX, y2, 180)
      .catch(() => {});
  };

  const flushTypeBuffer = useCallback(
    (targetSerial: string) => {
      if (typeTimerRef.current !== null) {
        window.clearTimeout(typeTimerRef.current);
        typeTimerRef.current = null;
      }
      const text = typeBufferRef.current;
      if (!text) return;
      typeBufferRef.current = "";
      api.mirrorTypeText(targetSerial, text).catch((err) => {
        addToast("error", `Text input failed: ${String(err)}`);
      });
    },
    [addToast]
  );

  const handleStageKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!serial) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const mappedCode = SPECIAL_KEY_MAP[e.key];
    if (mappedCode !== undefined) {
      e.preventDefault();
      flushTypeBuffer(serial);
      api.sendKeyEvent(serial, mappedCode).catch((err) => {
        addToast("error", `Key event failed: ${String(err)}`);
      });
      return;
    }

    if (e.key.length === 1) {
      e.preventDefault();
      typeBufferRef.current += e.key;
      if (typeTimerRef.current !== null) {
        window.clearTimeout(typeTimerRef.current);
      }
      const targetSerial = serial;
      typeTimerRef.current = window.setTimeout(() => {
        flushTypeBuffer(targetSerial);
      }, 35);
    }
  };

  const sendNavKey = (keyCode: number, label: string) => {
    if (!serial) {
      addToast("error", "No connected device");
      return;
    }
    api.sendKeyEvent(serial, keyCode).catch((err) => {
      addToast("error", `${label} failed: ${String(err)}`);
    });
  };

  const handleCapturePng = async () => {
    if (!serial) return;
    setCapturingPng(true);
    try {
      let base64Png = "";
      const canvas = canvasRef.current;
      if (hasFrame && canvas && canvas.width > 0 && canvas.height > 0) {
        const dataUrl = canvas.toDataURL("image/png");
        base64Png = dataUrl.replace(/^data:image\/png;base64,/, "");
      } else {
        const shot = await api.takeScreenshot(serial);
        base64Png = shot.base64Png;
      }

      const targetPath = await save({
        defaultPath: `mirror_${serial.replace(/[^a-zA-Z0-9_-]/g, "_")}_${Date.now()}.png`,
        filters: [{ name: "PNG Image", extensions: ["png"] }],
      });
      if (!targetPath) return;
      await api.saveScreenshot(base64Png, targetPath);
      addToast("success", "Screenshot saved");
    } catch (err) {
      addToast("error", `Capture failed: ${String(err)}`);
    } finally {
      setCapturingPng(false);
    }
  };

  const handleLaunchScrcpy = async () => {
    if (!serial) {
      addToast("error", "No connected device");
      return;
    }
    try {
      const launched = await api.launchScrcpy(serial);
      if (launched) {
        addToast("success", "Launched external scrcpy window");
      } else {
        addToast(
          "info",
          "scrcpy is not installed or not in PATH — install scrcpy to use external window mode"
        );
      }
    } catch {
      addToast(
        "info",
        "scrcpy is not installed or not in PATH — install scrcpy to use external window mode"
      );
    }
  };

  const selectCls =
    "h-7 px-2 rounded-md text-[11px] font-medium bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer";

  const navBtnCls =
    "h-8 px-2.5 rounded-md text-[11px] font-medium flex items-center justify-center gap-1.5 text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-zinc-800/80 active:scale-95 transition-all cursor-pointer disabled:opacity-40";

  return (
    <div className="h-full w-full flex flex-col bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100 overflow-hidden select-none">
      {/* Top Symmetric Control Bar */}
      <div className="shrink-0 px-3 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] flex flex-wrap items-center justify-between gap-2">
        {/* Left: Start/Stop + Device */}
        <div className="flex items-center gap-2 min-w-0">
          {streaming || starting ? (
            <button
              type="button"
              onClick={() => void stopStream()}
              className="h-7 px-3 rounded-md text-xs font-medium bg-rose-500 hover:bg-rose-600 text-white flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
            >
              {starting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Square className="w-3 h-3 fill-current" />
              )}
              <span>{starting ? "Starting…" : "Stop"}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!serial}
              onClick={() => void startStream()}
              className="h-7 px-3 rounded-md text-xs font-medium bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
            >
              <Play className="w-3 h-3 fill-current" />
              <span>Start Mirror</span>
            </button>
          )}

          {propSerial === undefined && onlineDevices.length > 1 ? (
            <select
              value={serial}
              onChange={(e) => setSelectedSerial(e.target.value)}
              className={`${selectCls} max-w-[150px]`}
              title="Target device"
            >
              {onlineDevices.map((d) => (
                <option key={d.serial} value={d.serial}>
                  {d.model || d.serial}
                </option>
              ))}
            </select>
          ) : (
            <div
              className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-zinc-100 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-600 dark:text-zinc-300 truncate max-w-[170px]"
              title={`${displayModel} (${serial})`}
            >
              {resolvedDevice?.isWifi ? (
                <Wifi className="w-3 h-3 text-indigo-500 shrink-0" />
              ) : (
                <Smartphone className="w-3 h-3 text-indigo-500 shrink-0" />
              )}
              <span className="truncate font-medium">{displayModel}</span>
            </div>
          )}
        </div>

        {/* Center: Codec, Resolution, Bitrate */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            value={mode}
            disabled={streaming || starting}
            onChange={(e) => setMode(e.target.value as StreamMode)}
            className={selectCls}
            title="Streaming codec"
          >
            <option value="h264" disabled={!webCodecsSupported}>
              H.264 Low-Lag
            </option>
            <option value="png">PNG Compat</option>
          </select>

          <select
            value={maxSize}
            disabled={streaming || starting}
            onChange={(e) =>
              setMaxSize(Number(e.target.value) as ResolutionOption)
            }
            className={selectCls}
            title="Max stream resolution"
          >
            <option value={720}>720p</option>
            <option value={1080}>1080p</option>
            <option value={0}>Native</option>
          </select>

          {mode === "h264" && (
            <select
              value={bitrate}
              disabled={streaming || starting}
              onChange={(e) =>
                setBitrate(Number(e.target.value) as BitrateOption)
              }
              className={selectCls}
              title="H.264 target bitrate"
            >
              <option value={4}>4M</option>
              <option value={8}>8M</option>
              <option value={12}>12M</option>
              <option value={20}>20M</option>
            </select>
          )}
        </div>

        {/* Right: FPS/Codec Badge, Capture PNG, scrcpy */}
        <div className="flex items-center gap-1.5">
          <div
            className={`h-7 px-2 rounded-md text-[11px] font-mono flex items-center gap-1.5 border ${
              streaming
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                : "bg-zinc-100 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-500"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                streaming ? "bg-emerald-500 animate-pulse" : "bg-zinc-400"
              }`}
            />
            <span ref={fpsBadgeRef}>{streaming ? "0 FPS" : "IDLE"}</span>
            <span className="opacity-40">·</span>
            <span className="uppercase">
              {activeCodec ?? mode}
            </span>
          </div>

          <button
            type="button"
            disabled={!serial || capturingPng}
            onClick={() => void handleCapturePng()}
            className="h-7 px-2 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40"
            title="Save current frame as PNG"
          >
            {capturingPng ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Camera className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">Capture PNG</span>
          </button>

          <button
            type="button"
            disabled={!serial}
            onClick={() => void handleLaunchScrcpy()}
            className="h-7 px-2 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40"
            title="Launch external scrcpy window"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">scrcpy</span>
          </button>
        </div>
      </div>

      {/* Interactive Device Stage */}
      <div
        ref={stageRef}
        tabIndex={0}
        onKeyDown={handleStageKeyDown}
        onFocus={() => setKeyboardFocused(true)}
        onBlur={() => setKeyboardFocused(false)}
        className={`relative flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden outline-none transition-shadow ${
          keyboardFocused ? "ring-1 ring-inset ring-indigo-500/50" : ""
        }`}
      >
        {/* Keyboard Active Pill */}
        {streaming && keyboardFocused && (
          <div className="absolute top-3 left-3 z-20 px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-medium text-indigo-600 dark:text-indigo-300 flex items-center gap-1 pointer-events-none">
            <Keyboard className="w-3 h-3" />
            <span>Keyboard Forwarding Active</span>
          </div>
        )}

        {/* Resolution Metadata Pill */}
        {(displayInfo || streamResolution) && (
          <div className="absolute top-3 right-3 z-20 px-2 py-0.5 rounded-full bg-white/80 dark:bg-[#111114]/80 backdrop-blur border border-zinc-200 dark:border-zinc-800 text-[10px] font-mono text-zinc-500 dark:text-zinc-400 pointer-events-none">
            {streamResolution
              ? `${streamResolution.w}×${streamResolution.h}`
              : displayInfo
              ? `${displayInfo.width}×${displayInfo.height}`
              : ""}
            {displayInfo ? ` · ${displayInfo.density}dpi` : ""}
          </div>
        )}

        {/* Canvas Frame Container */}
        <div className="relative max-w-full max-h-full flex items-center justify-center">
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={finishPointer}
            onWheel={handleWheel}
            className={`max-w-full max-h-[calc(100vh-180px)] w-auto h-auto rounded-xl shadow-2xl border border-zinc-300 dark:border-zinc-800 bg-black cursor-pointer active:cursor-grabbing touch-none transition-opacity ${
              hasFrame ? "opacity-100" : "opacity-0 pointer-events-none absolute"
            }`}
            style={{ objectFit: "contain" }}
          />

          {/* Touch Ripple Overlay */}
          {hasFrame && ripples.length > 0 && (
            <div className="absolute inset-0 pointer-events-none overflow-hidden rounded-xl">
              {ripples.map((r) => (
                <React.Fragment key={r.id}>
                  <span
                    className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 border-indigo-400 bg-indigo-500/25 animate-ping"
                    style={{ left: `${r.xPct}%`, top: `${r.yPct}%` }}
                  />
                  {r.kind === "swipe" &&
                    r.x2Pct !== undefined &&
                    r.y2Pct !== undefined && (
                      <span
                        className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-indigo-400/70"
                        style={{ left: `${r.x2Pct}%`, top: `${r.y2Pct}%` }}
                      />
                    )}
                </React.Fragment>
              ))}
            </div>
          )}
        </div>

        {/* Idle / Starting / Error Placeholder */}
        {!hasFrame && (
          <div className="flex flex-col items-center justify-center text-center max-w-xs gap-3 px-6 py-8 rounded-2xl bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 shadow-sm">
            <div className="w-12 h-12 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-500">
              {starting || streaming ? (
                <Loader2 className="w-6 h-6 animate-spin" />
              ) : (
                <MonitorSmartphone className="w-6 h-6" />
              )}
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {starting || streaming
                  ? "Waiting for first keyframe…"
                  : "Live Device Mirror"}
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                {streamError
                  ? streamError
                  : serial
                  ? "Click Start Mirror to stream the screen with hardware H.264 decoding, touch, scroll, and keyboard forwarding."
                  : "Connect an Android device via USB or Wireless ADB to begin mirroring."}
              </p>
            </div>
            {!streaming && !starting && serial && (
              <button
                type="button"
                onClick={() => void startStream()}
                className="mt-1 h-8 px-4 rounded-lg text-xs font-medium bg-indigo-500 hover:bg-indigo-600 text-white flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Start Mirror</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bottom Compact Android Navigation Bar */}
      <div className="shrink-0 h-11 px-3 border-t border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] flex items-center justify-center gap-1 sm:gap-2 overflow-x-auto">
        <button
          type="button"
          disabled={!serial}
          onClick={() => sendNavKey(4, "Back")}
          className={navBtnCls}
          title="Android Back (KeyCode 4)"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back</span>
        </button>
        <button
          type="button"
          disabled={!serial}
          onClick={() => sendNavKey(3, "Home")}
          className={navBtnCls}
          title="Android Home (KeyCode 3)"
        >
          <Home className="w-3.5 h-3.5" />
          <span>Home</span>
        </button>
        <button
          type="button"
          disabled={!serial}
          onClick={() => sendNavKey(187, "Recents")}
          className={navBtnCls}
          title="Android Recents (KeyCode 187)"
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Recents</span>
        </button>

        <div className="w-px h-4 bg-zinc-200 dark:bg-zinc-800 mx-1 shrink-0" />

        <button
          type="button"
          disabled={!serial}
          onClick={() => sendNavKey(224, "Wake")}
          className={navBtnCls}
          title="Wake Screen (KeyCode 224)"
        >
          <Sun className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Wake</span>
        </button>
        <button
          type="button"
          disabled={!serial}
          onClick={() => sendNavKey(26, "Power")}
          className={navBtnCls}
          title="Power Button (KeyCode 26)"
        >
          <Power className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Power</span>
        </button>
        <button
          type="button"
          disabled={!serial}
          onClick={() => sendNavKey(25, "Volume Down")}
          className={navBtnCls}
          title="Volume Down (KeyCode 25)"
        >
          <Volume1 className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Vol -</span>
        </button>
        <button
          type="button"
          disabled={!serial}
          onClick={() => sendNavKey(24, "Volume Up")}
          className={navBtnCls}
          title="Volume Up (KeyCode 24)"
        >
          <Volume2 className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Vol +</span>
        </button>
      </div>
    </div>
  );
};
