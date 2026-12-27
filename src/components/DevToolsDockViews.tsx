import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  ArrowDownToLine,
  ArrowLeft,
  Ban,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Home,
  Info,
  Layers,
  Loader2,
  Monitor,
  Package,
  Pause,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Send,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
  Volume1,
  Volume2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { api } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useExplorerStore } from "../store/useExplorerStore";
import type {
  LogcatBatchEvent,
  PackageDetails,
  PackageInfo,
  ScreenshotResponse,
} from "../types";
import {
  DockEmptyState,
  PopoverButton,
  useDockSerial,
} from "./ui/DockPrimitives";

const inputCls =
  "w-full h-7 px-2.5 rounded-md text-xs bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500";

/* ======================================================================
   1. INTERACTIVE ADB SHELL DOCK VIEW
   ====================================================================== */

interface ShellTranscriptItem {
  id: string;
  command: string;
  useRoot: boolean;
  stdout: string;
  exitCode: number;
  elapsedMs: number;
}

const SHELL_PRESETS = [
  "getprop",
  "ps -A",
  "dumpsys window",
  "ip addr",
  "wm size",
  "df -h",
];

const ShellTranscriptList = React.memo<{
  entries: ShellTranscriptItem[];
  onCopyOutput: (stdout: string) => void;
}>(({ entries, onCopyOutput }) => {
  if (entries.length === 0) {
    return (
      <DockEmptyState
        icon={<Terminal className="w-5 h-5" />}
        title="ADB Shell Ready"
        description="Run any shell command below or pick a quick preset. Use ↑ / ↓ to cycle command history."
      />
    );
  }
  return (
    <>
      {entries.map((entry) => (
        <div
          key={entry.id}
          className="rounded-lg bg-white dark:bg-[#121216] border border-zinc-200 dark:border-zinc-800/90 overflow-hidden"
        >
          <div className="px-2.5 py-1.5 bg-zinc-50 dark:bg-[#18181b] border-b border-zinc-200/80 dark:border-zinc-800/80 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`font-bold shrink-0 ${
                  entry.useRoot ? "text-amber-500" : "text-indigo-500"
                }`}
              >
                {entry.useRoot ? "#" : "$"}
              </span>
              <span className="text-zinc-900 dark:text-zinc-100 truncate font-medium">
                {entry.command}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0 font-sans">
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                  entry.exitCode === 0
                    ? "bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400"
                    : "bg-rose-500/15 text-rose-500 font-semibold"
                }`}
              >
                exit {entry.exitCode}
              </span>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500">
                {entry.elapsedMs}ms
              </span>
              <button
                type="button"
                onClick={() => onCopyOutput(entry.stdout)}
                className="p-0.5 rounded text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 cursor-pointer"
                title="Copy output"
              >
                <Copy className="w-3 h-3" />
              </button>
            </div>
          </div>
          <pre className="p-2.5 text-[11px] leading-relaxed text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap break-all max-h-80 overflow-y-auto">
            {entry.stdout || "(no output)"}
          </pre>
        </div>
      ))}
    </>
  );
});

export const ShellDockView: React.FC = () => {
  const serial = useDockSerial();
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  const addToast = useExplorerStore((s) => s.addToast);

  const [useRoot, setUseRoot] = useState(activePanel?.useRoot ?? false);
  const [cmd, setCmd] = useState("");
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<ShellTranscriptItem[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);

  const outputEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    outputEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [entries]);

  const executeCommand = async (rawCommand: string) => {
    const trimmed = rawCommand.trim();
    if (!trimmed) return;
    if (!serial) {
      addToast("error", "No connected device selected");
      return;
    }
    setRunning(true);
    setHistory((prev) => {
      const deduped = prev[prev.length - 1] === trimmed ? prev : [...prev.slice(-49), trimmed];
      return deduped;
    });
    setHistoryIdx(-1);
    setCmd("");
    try {
      const res = await api.runShellCommand(serial, trimmed, useRoot);
      setEntries((prev) => [
        ...prev.slice(-99),
        {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          command: trimmed,
          useRoot,
          stdout: res.stdout,
          exitCode: res.exitCode,
          elapsedMs: res.elapsedMs,
        },
      ]);
    } catch (err) {
      setEntries((prev) => [
        ...prev.slice(-99),
        {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          command: trimmed,
          useRoot,
          stdout: String(err),
          exitCode: 1,
          elapsedMs: 0,
        },
      ]);
    } finally {
      setRunning(false);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  const handleCopyAll = async () => {
    const text = entries
      .map((e) => `${e.useRoot ? "#" : "$"} ${e.command}\n${e.stdout}`)
      .join("\n\n");
    if (!text) return;
    await navigator.clipboard.writeText(text);
    addToast("success", "Copied shell transcript");
  };

  const handleCopyEntryOutput = useCallback(
    (stdout: string) => {
      void navigator.clipboard.writeText(stdout).then(() => {
        addToast("success", "Copied output");
      });
    },
    [addToast]
  );

  return (
    <div className="h-full flex flex-col">
      {/* Compact Single-Row Shell Toolbar */}
      <div className="h-10 shrink-0 px-3 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#111114] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <PopoverButton
            align="left"
            widthClass="w-52"
            title="Run a quick ADB shell preset"
            disabled={running || !serial}
            buttonClassName="h-7 px-2.5 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
            trigger={() => (
              <>
                <Sparkles className="w-3 h-3 text-indigo-500" />
                <span>Presets</span>
                <ChevronDown className="w-3 h-3 text-zinc-400" />
              </>
            )}
          >
            {(close) => (
              <div className="p-1.5 space-y-0.5">
                {SHELL_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={running || !serial}
                    onClick={() => {
                      close();
                      void executeCommand(preset);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-md text-left text-xs font-mono text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer disabled:opacity-40"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            )}
          </PopoverButton>

          <button
            type="button"
            onClick={() => setUseRoot((v) => !v)}
            className={`h-7 px-2 rounded-md text-[11px] font-medium flex items-center gap-1 border transition-colors cursor-pointer shrink-0 ${
              useRoot
                ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/40"
                : "bg-white dark:bg-[#18181b] text-zinc-500 border-zinc-200 dark:border-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-200"
            }`}
            title="Run commands via su (root)"
          >
            <Shield className="w-3 h-3" />
            <span>su</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void handleCopyAll()}
            disabled={entries.length === 0}
            className="h-7 w-7 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            title="Copy all output"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setEntries([])}
            disabled={entries.length === 0}
            className="h-7 w-7 rounded-md flex items-center justify-center text-zinc-500 hover:text-rose-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            title="Clear output"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Output Transcript */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5 bg-zinc-100/60 dark:bg-[#09090b] font-mono text-[11px] flex flex-col">
        <ShellTranscriptList entries={entries} onCopyOutput={handleCopyEntryOutput} />
        <div ref={outputEndRef} />
      </div>

      {/* Command Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void executeCommand(cmd);
        }}
        className="p-2 border-t border-zinc-200 dark:border-zinc-800/90 bg-white dark:bg-[#111114] flex items-center gap-1.5"
      >
        <div className="flex-1 relative flex items-center">
          <span
            className={`absolute left-2.5 font-mono text-xs font-bold select-none ${
              useRoot ? "text-amber-500" : "text-indigo-500"
            }`}
          >
            {useRoot ? "#" : "$"}
          </span>
          <input
            ref={inputRef}
            type="text"
            value={cmd}
            onChange={(e) => setCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp") {
                e.preventDefault();
                if (history.length === 0) return;
                const nextIdx =
                  historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
                setHistoryIdx(nextIdx);
                setCmd(history[nextIdx]);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (historyIdx === -1) return;
                const nextIdx = historyIdx + 1;
                if (nextIdx >= history.length) {
                  setHistoryIdx(-1);
                  setCmd("");
                } else {
                  setHistoryIdx(nextIdx);
                  setCmd(history[nextIdx]);
                }
              }
            }}
            disabled={running || !serial}
            placeholder={serial ? "Enter shell command…" : "Connect a device first"}
            className="w-full h-7 pl-6 pr-2.5 rounded-md text-xs font-mono bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
        </div>
        <button
          type="submit"
          disabled={running || !serial || !cmd.trim()}
          className="h-7 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          {running ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <Terminal className="w-3 h-3" />
          )}
          <span>Run</span>
        </button>
      </form>
    </div>
  );
};

/* ======================================================================
   2. LIVE LOGCAT STREAM DOCK VIEW
   ====================================================================== */

type LogLevel = "V" | "D" | "I" | "W" | "E" | "F";
const LOG_LEVELS: LogLevel[] = ["V", "D", "I", "W", "E", "F"];
const LOG_BUFFERS = ["main", "system", "crash", "events", "all"] as const;
const MAX_LOG_LINES = 2500;

interface ParsedLogLine {
  id: number;
  raw: string;
  level: LogLevel;
}

function detectLogLevel(line: string): LogLevel {
  // threadtime format: "12-27 10:45:12.345  1234  5678 E Tag: msg"
  const m = line.match(/^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+\d+\s+([VDIWEF])\s+/);
  const mLevel = m?.at(1);
  if (mLevel) return mLevel as LogLevel;
  // brief format: "E/Tag( 123): msg"
  const b = line.match(/^([VDIWEF])\//);
  const bLevel = b?.at(1);
  if (bLevel) return bLevel as LogLevel;
  return "I";
}

const LEVEL_STYLES: Record<LogLevel, { badge: string; text: string }> = {
  V: {
    badge: "bg-zinc-500/15 text-zinc-500 border-zinc-500/30",
    text: "text-zinc-500 dark:text-zinc-400",
  },
  D: {
    badge: "bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30",
    text: "text-sky-700 dark:text-sky-300",
  },
  I: {
    badge: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
    text: "text-zinc-800 dark:text-zinc-200",
  },
  W: {
    badge: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30",
    text: "text-amber-700 dark:text-amber-300",
  },
  E: {
    badge: "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30",
    text: "text-rose-600 dark:text-rose-400",
  },
  F: {
    badge: "bg-fuchsia-500/20 text-fuchsia-600 dark:text-fuchsia-400 border-fuchsia-500/40",
    text: "text-fuchsia-600 dark:text-fuchsia-400 font-semibold",
  },
};

export const LogcatDockView: React.FC = () => {
  const serial = useDockSerial();
  const addToast = useExplorerStore((s) => s.addToast);

  const [buffer, setBuffer] = useState<(typeof LOG_BUFFERS)[number]>("main");
  const [streaming, setStreaming] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [keyword, setKeyword] = useState("");
  const [enabledLevels, setEnabledLevels] = useState<Record<LogLevel, boolean>>({
    V: true,
    D: true,
    I: true,
    W: true,
    E: true,
    F: true,
  });
  const [lines, setLines] = useState<ParsedLogLine[]>([]);

  const streamIdRef = useRef<string | null>(null);
  const prevSerialRef = useRef<string>(serial);
  const nextLineIdRef = useRef(1);
  const pendingRef = useRef<Map<string, LogcatBatchEvent[]>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);

  const applyBatch = (ev: LogcatBatchEvent) => {
    if (ev.lines.length > 0) {
      const parsed: ParsedLogLine[] = ev.lines.map((raw) => ({
        id: nextLineIdRef.current++,
        raw,
        level: detectLogLevel(raw),
      }));
      setLines((prev) => {
        const combined =
          prev.length + parsed.length > MAX_LOG_LINES
            ? [...prev.slice(prev.length + parsed.length - MAX_LOG_LINES), ...parsed]
            : [...prev, ...parsed];
        return combined;
      });
    }
    if (ev.done) {
      setStreaming(false);
      if (ev.error) addToast("error", `Logcat stopped: ${ev.error}`);
    }
  };

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    api
      .onLogcatBatch((ev) => {
        if (!streamIdRef.current) {
          const list = pendingRef.current.get(ev.streamId) ?? [];
          list.push(ev);
          pendingRef.current.set(ev.streamId, list);
          return;
        }
        if (ev.streamId !== streamIdRef.current) return;
        applyBatch(ev);
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
      if (streamIdRef.current) {
        void api.stopLogcat(streamIdRef.current).catch(() => {});
        streamIdRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopStream = async () => {
    if (streamIdRef.current) {
      const id = streamIdRef.current;
      streamIdRef.current = null;
      await api.stopLogcat(id).catch(() => {});
    }
    setStreaming(false);
  };

  const startStream = async (targetSerial = serial, targetBuffer = buffer) => {
    if (!targetSerial) {
      addToast("error", "Select a connected device first");
      return;
    }
    await stopStream();
    pendingRef.current.clear();
    setStreaming(true);
    try {
      const id = await api.startLogcat(targetSerial, targetBuffer);
      streamIdRef.current = id;
      const buffered = pendingRef.current.get(id);
      if (buffered) {
        pendingRef.current.delete(id);
        for (const ev of buffered) applyBatch(ev);
      }
    } catch (err) {
      setStreaming(false);
      addToast("error", `Logcat failed: ${String(err)}`);
    }
  };

  // Restart or stop stream if shared dock serial changes
  useEffect(() => {
    if (prevSerialRef.current !== serial) {
      prevSerialRef.current = serial;
      if (streaming) {
        if (serial) {
          void startStream(serial, buffer);
        } else {
          void stopStream();
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serial]);

  const filteredLines = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return lines.filter((l) => {
      if (!enabledLevels[l.level]) return false;
      if (q && !l.raw.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [lines, enabledLevels, keyword]);

  const logVirtualizer = useVirtualizer({
    count: filteredLines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 20,
    overscan: 20,
  });

  useEffect(() => {
    if (autoScroll && filteredLines.length > 0) {
      logVirtualizer.scrollToIndex(filteredLines.length - 1, { align: "end" });
    }
  }, [filteredLines.length, autoScroll, logVirtualizer]);

  const handleClear = async () => {
    setLines([]);
    if (serial) {
      try {
        await api.clearLogcat(serial);
        addToast("info", "Device logcat buffer cleared");
      } catch (err) {
        addToast("error", `Clear buffer failed: ${String(err)}`);
      }
    }
  };

  const handleExportLog = () => {
    if (filteredLines.length === 0) return;
    const content = filteredLines.map((l) => l.raw).join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `logcat_${serial || "device"}_${buffer}.log`;
    a.click();
    URL.revokeObjectURL(url);
    addToast("success", `Exported ${filteredLines.length} lines`);
  };

  const handleCopyLogs = async () => {
    if (filteredLines.length === 0) return;
    await navigator.clipboard.writeText(filteredLines.map((l) => l.raw).join("\n"));
    addToast("success", `Copied ${filteredLines.length} log lines`);
  };

  const enabledCount = LOG_LEVELS.filter((l) => enabledLevels[l]).length;
  const filtersModified = buffer !== "main" || enabledCount < LOG_LEVELS.length;

  return (
    <div className="h-full flex flex-col">
      {/* Clean 2-Row Logcat Header */}
      <div className="p-2.5 border-b border-zinc-200 dark:border-zinc-800/80 space-y-2 bg-white dark:bg-[#111114]">
        {/* Row 1: Search + Filters Popover + Start/Pause */}
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="Filter tag, pid, keyword…"
              className={`${inputCls} pl-7`}
            />
          </div>

          <PopoverButton
            align="right"
            widthClass="w-64"
            title="Logcat buffer & severity levels"
            buttonClassName={`h-7 px-2 rounded-md text-[11px] font-medium border flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
              filtersModified
                ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-600 dark:text-indigo-400"
                : "bg-zinc-100 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
            }`}
            trigger={() => (
              <>
                <SlidersHorizontal className="w-3 h-3" />
                <span className="font-mono text-[10px]">
                  {buffer} · {enabledCount}/6
                </span>
              </>
            )}
          >
            {() => (
              <div className="p-3 space-y-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1">
                    Log Buffer
                  </label>
                  <select
                    value={buffer}
                    onChange={(e) => {
                      const next = e.target.value as (typeof LOG_BUFFERS)[number];
                      setBuffer(next);
                      if (streaming) void startStream(serial, next);
                    }}
                    className={inputCls}
                  >
                    {LOG_BUFFERS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      Levels
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setEnabledLevels({
                          V: true,
                          D: true,
                          I: true,
                          W: true,
                          E: true,
                          F: true,
                        })
                      }
                      className="text-[10px] text-indigo-500 hover:underline cursor-pointer"
                    >
                      Reset all
                    </button>
                  </div>
                  <div className="grid grid-cols-6 gap-1">
                    {LOG_LEVELS.map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() =>
                          setEnabledLevels((prev) => ({ ...prev, [lvl]: !prev[lvl] }))
                        }
                        className={`h-7 rounded text-[11px] font-mono font-bold border transition-opacity cursor-pointer ${
                          LEVEL_STYLES[lvl].badge
                        } ${enabledLevels[lvl] ? "opacity-100" : "opacity-30"}`}
                        title={`Toggle level ${lvl}`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </PopoverButton>

          {streaming ? (
            <button
              type="button"
              onClick={() => void stopStream()}
              className="h-7 px-2.5 rounded-md text-xs font-medium bg-amber-500/15 text-amber-600 dark:text-amber-400 hover:bg-amber-500/25 flex items-center gap-1 cursor-pointer shrink-0"
              title="Pause logcat stream"
            >
              <Pause className="w-3 h-3" />
              <span>Pause</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!serial}
              onClick={() => void startStream()}
              className="h-7 px-2.5 rounded-md text-xs font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white flex items-center gap-1 cursor-pointer shrink-0"
              title="Start live logcat stream"
            >
              <Play className="w-3 h-3 fill-current" />
              <span>Start</span>
            </button>
          )}
        </div>

        {/* Row 2: Line Count + Follow + Copy/Export | Divider | Clear */}
        <div className="flex items-center justify-between text-[11px] text-zinc-500">
          <span className="tabular-nums flex items-center gap-1.5">
            <span>
              {filteredLines.length} / {lines.length} lines
            </span>
            {streaming && (
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            )}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setAutoScroll((v) => !v)}
              className={`h-6 px-2 rounded text-[11px] flex items-center gap-1 cursor-pointer transition-colors ${
                autoScroll
                  ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                  : "hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500"
              }`}
              title="Toggle auto-scroll"
            >
              <ArrowDownToLine className="w-3 h-3" />
              <span>Follow</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyLogs()}
              disabled={filteredLines.length === 0}
              className="h-6 px-1.5 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              title="Copy filtered logs"
            >
              <Copy className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={handleExportLog}
              disabled={filteredLines.length === 0}
              className="h-6 px-1.5 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              title="Export .log file"
            >
              <Download className="w-3 h-3" />
            </button>
            <div className="w-px h-3.5 bg-zinc-200 dark:bg-zinc-800 mx-0.5" />
            <button
              type="button"
              onClick={() => void handleClear()}
              className="h-6 px-1.5 rounded hover:bg-rose-500/10 hover:text-rose-500 cursor-pointer transition-colors"
              title="Clear device & local logcat buffer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Log viewport */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
          if (!nearBottom && autoScroll) setAutoScroll(false);
        }}
        className="flex-1 min-h-0 overflow-y-auto p-2 bg-white dark:bg-[#09090b] font-mono text-[10.5px] leading-[1.45] select-text flex flex-col"
      >
        {filteredLines.length === 0 ? (
          <DockEmptyState
            icon={<ScrollText className="w-5 h-5" />}
            title={
              streaming
                ? "Waiting for Logs…"
                : serial
                ? "Logcat Stream Idle"
                : "No Device Connected"
            }
            description={
              streaming
                ? "Streaming from device — no lines match the current filter yet."
                : serial
                ? "Click Start above to stream live logcat output from the selected device."
                : "Connect an Android device to inspect live logcat output."
            }
          />
        ) : (
          <div
            style={{
              height: `${logVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {logVirtualizer.getVirtualItems().map((vRow) => {
              const l = filteredLines[vRow.index];
              if (!l) return null;
              return (
                <div
                  key={l.id}
                  data-index={vRow.index}
                  ref={logVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`whitespace-pre-wrap break-all px-1 py-[1px] hover:bg-zinc-100 dark:hover:bg-zinc-900/70 rounded ${LEVEL_STYLES[l.level].text}`}
                >
                  {l.raw}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

/* ======================================================================
   3. PACKAGE MANAGER (APPS) DOCK VIEW
   ====================================================================== */

type PkgFilter = "user" | "system" | "disabled" | "all";

const packagesCache = new Map<string, PackageInfo[]>();

export const AppsDockView: React.FC = () => {
  const serial = useDockSerial();
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  const addToast = useExplorerStore((s) => s.addToast);
  const openConfirmModal = useExplorerStore((s) => s.openConfirmModal);
  const navigateToSearchHit = useExplorerStore((s) => s.navigateToSearchHit);

  const [filter, setFilter] = useState<PkgFilter>("user");
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [loading, setLoading] = useState(false);
  const [allPackages, setAllPackages] = useState<PackageInfo[]>(() =>
    serial ? packagesCache.get(serial) ?? [] : []
  );
  const [expandedPkg, setExpandedPkg] = useState<string | null>(null);
  const [detailsMap, setDetailsMap] = useState<Record<string, PackageDetails>>({});
  const [loadingDetail, setLoadingDetail] = useState<string | null>(null);
  const [busyPkg, setBusyPkg] = useState<string | null>(null);
  const pkgScrollRef = useRef<HTMLDivElement>(null);

  const fetchPackages = useCallback(
    async (targetSerial = serial, forceRefresh = false) => {
      if (!targetSerial) return;
      if (!forceRefresh) {
        const cached = packagesCache.get(targetSerial);
        if (cached) {
          setAllPackages(cached);
          return;
        }
      }
      setLoading(true);
      try {
        const list = await api.listPackages(targetSerial, "all");
        packagesCache.set(targetSerial, list);
        setAllPackages(list);
      } catch (err) {
        addToast("error", `Failed to list packages: ${String(err)}`);
      } finally {
        setLoading(false);
      }
    },
    [serial, addToast]
  );

  useEffect(() => {
    setDetailsMap({});
    setExpandedPkg(null);
    if (!serial) {
      setAllPackages([]);
      return;
    }
    const cached = packagesCache.get(serial);
    if (cached) {
      setAllPackages(cached);
    } else {
      setAllPackages([]);
      void fetchPackages(serial, false);
    }
  }, [serial, fetchPackages]);

  const visiblePackages = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return allPackages.filter((p) => {
      if (filter === "user" && p.isSystem) return false;
      if (filter === "system" && !p.isSystem) return false;
      if (filter === "disabled" && !p.isDisabled) return false;
      if (
        q &&
        !p.packageName.toLowerCase().includes(q) &&
        !p.apkPath.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [allPackages, filter, deferredQuery]);

  const pkgVirtualizer = useVirtualizer({
    count: visiblePackages.length,
    getScrollElement: () => pkgScrollRef.current,
    estimateSize: () => 36,
    overscan: 12,
  });

  const runAction = async (
    pkg: PackageInfo,
    action: "launch" | "force_stop" | "clear_data" | "uninstall" | "disable" | "enable"
  ) => {
    setBusyPkg(pkg.packageName);
    try {
      const out = await api.packageAction(serial, pkg.packageName, action);
      addToast(
        "success",
        `${action.replace("_", " ")}: ${pkg.packageName}${out ? ` (${out.trim()})` : ""}`
      );
      if (action === "uninstall" || action === "disable" || action === "enable") {
        await fetchPackages(serial, true);
      }
    } catch (err) {
      addToast("error", `Action failed: ${String(err)}`);
    } finally {
      setBusyPkg(null);
    }
  };

  const handlePullApk = async (pkg: PackageInfo) => {
    if (!pkg.apkPath) {
      addToast("error", "APK path not available for this package");
      return;
    }
    const dest = await open({ directory: true, multiple: false });
    if (!dest || Array.isArray(dest)) return;
    try {
      await api.downloadItems(serial, [pkg.apkPath], dest, activePanel?.useRoot ?? false);
    } catch (err) {
      addToast("error", `Pull APK failed: ${String(err)}`);
    }
  };

  const handleLoadDetails = async (pkgName: string) => {
    if (detailsMap[pkgName]) return;
    setLoadingDetail(pkgName);
    try {
      const info = await api.getPackageDetails(serial, pkgName);
      setDetailsMap((prev) => ({ ...prev, [pkgName]: info }));
    } catch (err) {
      addToast("error", `App info failed: ${String(err)}`);
    } finally {
      setLoadingDetail(null);
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Compact Header: Segmented Filter + Search & Refresh */}
      <div className="p-2.5 border-b border-zinc-200 dark:border-zinc-800/80 space-y-2 bg-white dark:bg-[#111114]">
        <div className="grid grid-cols-4 gap-1 bg-zinc-200/60 dark:bg-zinc-900 p-0.5 rounded-md">
          {(["user", "system", "disabled", "all"] as PkgFilter[]).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={`h-6 rounded text-[11px] font-medium capitalize transition-colors cursor-pointer ${
                filter === f
                  ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              }`}
            >
              {f}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search package name…"
              className={`${inputCls} pl-7`}
            />
          </div>
          <button
            type="button"
            disabled={loading || !serial}
            onClick={() => void fetchPackages(serial, true)}
            className="h-7 w-7 rounded-md flex items-center justify-center bg-zinc-100 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer shrink-0"
            title="Refresh packages"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      <div className="px-3 py-1 text-[11px] text-zinc-500 border-b border-zinc-200/70 dark:border-zinc-800/70 flex items-center justify-between tabular-nums">
        <span>{visiblePackages.length} packages</span>
        {loading && <Loader2 className="w-3 h-3 animate-spin text-indigo-500" />}
      </div>

      {/* Package list */}
      <div
        ref={pkgScrollRef}
        className="flex-1 min-h-0 overflow-y-auto flex flex-col"
      >
        {!serial ? (
          <DockEmptyState
            icon={<Package className="w-5 h-5" />}
            title="No Device Connected"
            description="Connect an Android device to inspect, launch, pull APKs, or manage installed packages."
          />
        ) : visiblePackages.length === 0 && !loading ? (
          <DockEmptyState
            icon={<Package className="w-5 h-5" />}
            title="No Matching Packages"
            description="Try switching the filter tab or clearing your search query."
          />
        ) : (
          <div
            style={{
              height: `${pkgVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {pkgVirtualizer.getVirtualItems().map((vRow) => {
              const pkg = visiblePackages[vRow.index];
              if (!pkg) return null;
              const isOpen = expandedPkg === pkg.packageName;
              const detail = detailsMap[pkg.packageName];
              const isBusy = busyPkg === pkg.packageName;

              return (
                <div
                  key={pkg.packageName}
                  data-index={vRow.index}
                  ref={pkgVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className="bg-white dark:bg-[#111114] border-b border-zinc-200/60 dark:border-zinc-800/60"
                >
                  <button
                    type="button"
                    onClick={() => {
                      const next = isOpen ? null : pkg.packageName;
                      setExpandedPkg(next);
                      if (next) void handleLoadDetails(next);
                    }}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-zinc-100/80 dark:hover:bg-zinc-900/70 text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      )}
                      <span className="text-xs font-mono text-zinc-800 dark:text-zinc-100 truncate">
                        {pkg.packageName}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {pkg.isDisabled && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-amber-500/15 text-amber-600 dark:text-amber-400">
                          disabled
                        </span>
                      )}
                      {pkg.isSystem && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-zinc-200 dark:bg-zinc-800 text-zinc-500">
                          sys
                        </span>
                      )}
                    </div>
                  </button>

                  {isOpen && (
                    <div className="px-3 pb-3 pt-2 bg-zinc-50/80 dark:bg-[#16161a] border-t border-zinc-200/60 dark:border-zinc-800/60 space-y-2.5">
                      {/* Grouped Actions: Primary, Secondary, Destructive */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <ActionChip
                            icon={<Play className="w-3 h-3" />}
                            label="Launch"
                            variant="primary"
                            disabled={isBusy}
                            onClick={() => void runAction(pkg, "launch")}
                          />
                          <ActionChip
                            icon={<Square className="w-3 h-3" />}
                            label="Force Stop"
                            disabled={isBusy}
                            onClick={() => void runAction(pkg, "force_stop")}
                          />
                          <ActionChip
                            icon={<FolderOpen className="w-3 h-3" />}
                            label="Browse Data"
                            onClick={() =>
                              navigateToSearchHit(
                                serial,
                                activePanel?.useRoot
                                  ? `/data/data/${pkg.packageName}`
                                  : `/sdcard/Android/data/${pkg.packageName}`,
                                true
                              )
                            }
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-zinc-200/60 dark:border-zinc-800/60">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <ActionChip
                              icon={<Download className="w-3 h-3" />}
                              label="Pull APK"
                              disabled={isBusy || !pkg.apkPath}
                              onClick={() => void handlePullApk(pkg)}
                            />
                            <ActionChip
                              icon={<Ban className="w-3 h-3" />}
                              label={pkg.isDisabled ? "Enable" : "Disable"}
                              disabled={isBusy}
                              onClick={() =>
                                void runAction(pkg, pkg.isDisabled ? "enable" : "disable")
                              }
                            />
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <ActionChip
                              icon={<RotateCcw className="w-3 h-3" />}
                              label="Clear Data"
                              variant="danger"
                              disabled={isBusy}
                              onClick={() =>
                                openConfirmModal({
                                  title: "Clear App Data",
                                  message: `Clear all app data and cache for ${pkg.packageName}?`,
                                  confirmLabel: "Clear Data",
                                  danger: true,
                                  onConfirm: () => runAction(pkg, "clear_data"),
                                })
                              }
                            />
                            <ActionChip
                              icon={<Trash2 className="w-3 h-3" />}
                              label="Uninstall"
                              variant="danger"
                              disabled={isBusy}
                              onClick={() =>
                                openConfirmModal({
                                  title: "Uninstall Package",
                                  message: `Uninstall ${pkg.packageName} from this device?`,
                                  confirmLabel: "Uninstall",
                                  danger: true,
                                  onConfirm: () => runAction(pkg, "uninstall"),
                                })
                              }
                            />
                          </div>
                        </div>
                      </div>

                      {/* App Info Card */}
                      <div className="rounded-md bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 p-2 text-[11px] space-y-1">
                        <div className="flex items-center justify-between text-zinc-500 font-medium">
                          <span className="flex items-center gap-1">
                            <Info className="w-3 h-3 text-indigo-500" />
                            App Info
                          </span>
                          {loadingDetail === pkg.packageName && (
                            <Loader2 className="w-3 h-3 animate-spin text-indigo-500" />
                          )}
                        </div>
                        {detail ? (
                          <div className="grid grid-cols-2 gap-x-2 gap-y-1 pt-0.5">
                            <div>
                              <span className="text-zinc-400">Version: </span>
                              <span className="text-zinc-800 dark:text-zinc-200 font-mono">
                                {detail.versionName || "—"} ({detail.versionCode || "—"})
                              </span>
                            </div>
                            <div>
                              <span className="text-zinc-400">SDK: </span>
                              <span className="text-zinc-800 dark:text-zinc-200 font-mono">
                                {detail.minSdk || "?"} → {detail.targetSdk || "?"}
                              </span>
                            </div>
                            <div>
                              <span className="text-zinc-400">UID: </span>
                              <span className="text-zinc-800 dark:text-zinc-200 font-mono">
                                {detail.uid || "—"}
                              </span>
                            </div>
                            <div className="truncate" title={detail.installer}>
                              <span className="text-zinc-400">Installer: </span>
                              <span className="text-zinc-800 dark:text-zinc-200 font-mono">
                                {detail.installer || "—"}
                              </span>
                            </div>
                            <div className="col-span-2 truncate" title={detail.dataDir}>
                              <span className="text-zinc-400">Data: </span>
                              <span className="text-zinc-600 dark:text-zinc-300 font-mono">
                                {detail.dataDir || "—"}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="text-zinc-400 font-mono truncate" title={pkg.apkPath}>
                            {pkg.apkPath || "Loading metadata…"}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

const ActionChip: React.FC<{
  icon: React.ReactNode;
  label: string;
  variant?: "default" | "primary" | "danger";
  disabled?: boolean;
  onClick: () => void;
}> = ({ icon, label, variant = "default", disabled, onClick }) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 border transition-colors cursor-pointer disabled:opacity-40 ${
      variant === "danger"
        ? "bg-rose-500/10 text-rose-500 border-rose-500/25 hover:bg-rose-500/20"
        : variant === "primary"
        ? "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/25 hover:bg-indigo-500/20"
        : "bg-white dark:bg-[#18181b] text-zinc-700 dark:text-zinc-200 border-zinc-200 dark:border-zinc-800 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-400"
    }`}
  >
    {icon}
    <span>{label}</span>
  </button>
);

/* ======================================================================
   4. DEVICE TOOLS DOCK VIEW (Tabbed: Remote | Display | Wireless | Power)
   ====================================================================== */

type ToolsTab = "remote" | "display" | "wireless" | "power";

const TOOLS_TABS: { id: ToolsTab; label: string }[] = [
  { id: "remote", label: "Remote" },
  { id: "display", label: "Display" },
  { id: "wireless", label: "Wireless" },
  { id: "power", label: "Power" },
];

export const ToolsDockView: React.FC = () => {
  const serial = useDockSerial();
  const addToast = useExplorerStore((s) => s.addToast);
  const openConfirmModal = useExplorerStore((s) => s.openConfirmModal);
  const refreshDevices = useExplorerStore((s) => s.refreshDevices);

  const [activeTab, setActiveTab] = useState<ToolsTab>("remote");
  const [shot, setShot] = useState<ScreenshotResponse | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [copiedShot, setCopiedShot] = useState(false);

  const [textInput, setTextInput] = useState("");
  const [deepLink, setDeepLink] = useState("");
  const [wmSize, setWmSize] = useState("");
  const [wmDensity, setWmDensity] = useState("");
  const [wirelessAddr, setWirelessAddr] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const runControl = async (action: string, arg?: string, successMsg?: string) => {
    if (!serial) {
      addToast("error", "No connected device");
      return;
    }
    setBusyAction(action);
    try {
      await api.deviceControl(serial, action, arg);
      if (successMsg) addToast("success", successMsg);
    } catch (err) {
      addToast("error", `Control failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCapture = async () => {
    if (!serial) return;
    setCapturing(true);
    try {
      const res = await api.takeScreenshot(serial);
      setShot(res);
    } catch (err) {
      addToast("error", `Screenshot failed: ${String(err)}`);
    } finally {
      setCapturing(false);
    }
  };

  const handleSaveShot = async () => {
    if (!shot) return;
    const filePath = await save({
      defaultPath: `screenshot_${serial}_${Date.now()}.png`,
      filters: [{ name: "PNG Image", extensions: ["png"] }],
    });
    if (!filePath) return;
    try {
      await api.saveScreenshot(shot.base64Png, filePath);
      addToast("success", "Screenshot saved");
    } catch (err) {
      addToast("error", `Save failed: ${String(err)}`);
    }
  };

  const handleCopyShot = async () => {
    if (!shot) return;
    try {
      const res = await fetch(`data:image/png;base64,${shot.base64Png}`);
      const blob = await res.blob();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopiedShot(true);
      addToast("success", "Screenshot copied to clipboard");
      window.setTimeout(() => setCopiedShot(false), 1800);
    } catch (err) {
      addToast("error", `Copy failed: ${String(err)}`);
    }
  };

  const handleGetIp = async () => {
    if (!serial) return;
    setBusyAction("get_ip");
    try {
      const ip = await api.getDeviceIp(serial);
      if (ip) {
        setWirelessAddr(`${ip}:5555`);
        addToast("success", `Wi-Fi IP: ${ip}`);
      } else {
        addToast("info", "No wlan0 IPv4 address found");
      }
    } catch (err) {
      addToast("error", `Get IP failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleEnableTcpip = async () => {
    if (!serial) return;
    setBusyAction("tcpip");
    try {
      const msg = await api.wirelessAdbEnable(serial, 5555);
      addToast("success", msg || "TCP/IP :5555 enabled");
    } catch (err) {
      addToast("error", `TCP/IP enable failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnectWireless = async () => {
    const addr = wirelessAddr.trim();
    if (!addr) return;
    setBusyAction("connect");
    try {
      const msg = await api.wirelessAdbConnect(addr);
      addToast("success", msg || `Connected to ${addr}`);
      await refreshDevices();
    } catch (err) {
      addToast("error", `Connect failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnectWireless = async () => {
    const addr = wirelessAddr.trim();
    if (!addr) return;
    setBusyAction("disconnect");
    try {
      const msg = await api.wirelessAdbDisconnect(addr);
      addToast("info", msg || `Disconnected ${addr}`);
      await refreshDevices();
    } catch (err) {
      addToast("error", `Disconnect failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const confirmReboot = (mode: "normal" | "recovery" | "bootloader" | "fastboot") => {
    if (!serial) return;
    openConfirmModal({
      title: `Reboot Device (${mode})`,
      message: `Reboot ${serial} into ${mode} mode? Active transfers will be interrupted.`,
      confirmLabel: `Reboot (${mode})`,
      danger: true,
      onConfirm: async () => {
        try {
          await api.rebootDevice(serial, mode);
          addToast("info", `Rebooting into ${mode}…`);
        } catch (err) {
          addToast("error", `Reboot failed: ${String(err)}`);
        }
      },
    });
  };

  const cardCls =
    "rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-3 space-y-2.5";
  const smallBtn =
    "h-7 px-2 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800/90 hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-400 text-zinc-700 dark:text-zinc-200 flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-40";

  return (
    <div className="h-full flex flex-col">
      {/* 4-Tab Segmented Switcher */}
      <div className="p-2.5 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#111114]">
        <div className="grid grid-cols-4 gap-1 bg-zinc-200/60 dark:bg-zinc-900 p-0.5 rounded-md">
          {TOOLS_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                activeTab === t.id
                  ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3 flex flex-col">
        {/* TAB 1: REMOTE (Screenshot + Quick Remote & Input) */}
        {activeTab === "remote" && (
          !serial ? (
            <DockEmptyState
              icon={<Smartphone className="w-5 h-5" />}
              title="No Device Connected"
              description="Connect an Android device to capture screenshots, send hardware keys, type text, or open deep links."
            />
          ) : (
            <>
              {/* Instant Screenshot */}
              <div className={cardCls}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                    <Camera className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Instant Screenshot</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {shot && (
                      <span className="text-[10px] font-mono text-zinc-400 tabular-nums">
                        {formatBytes(shot.sizeBytes)} · {shot.elapsedMs}ms
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={!serial || capturing}
                      onClick={() => void handleCapture()}
                      className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center gap-1 cursor-pointer"
                    >
                      {capturing ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Camera className="w-3 h-3" />
                      )}
                      <span>Capture</span>
                    </button>
                  </div>
                </div>

                {shot && (
                  <div className="space-y-2">
                    <div className="rounded-md overflow-hidden bg-zinc-100 dark:bg-[#09090b] border border-zinc-200 dark:border-zinc-800 flex items-center justify-center p-1.5">
                      <img
                        src={`data:image/png;base64,${shot.base64Png}`}
                        alt="Device screenshot"
                        className="max-h-56 object-contain rounded"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleSaveShot()}
                        className={`${smallBtn} flex-1`}
                      >
                        <Download className="w-3 h-3" />
                        <span>Save PNG</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyShot()}
                        className={`${smallBtn} flex-1`}
                      >
                        {copiedShot ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedShot ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Quick Remote & Input */}
              <div className={cardCls}>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                  <Smartphone className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Quick Remote & Input</span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  <button type="button" disabled={!serial} onClick={() => void runControl("key_back")} className={smallBtn}>
                    <ArrowLeft className="w-3 h-3" /><span>Back</span>
                  </button>
                  <button type="button" disabled={!serial} onClick={() => void runControl("key_home")} className={smallBtn}>
                    <Home className="w-3 h-3" /><span>Home</span>
                  </button>
                  <button type="button" disabled={!serial} onClick={() => void runControl("key_recents")} className={smallBtn}>
                    <Layers className="w-3 h-3" /><span>Recents</span>
                  </button>
                  <button type="button" disabled={!serial} onClick={() => void runControl("key_wake")} className={smallBtn}>
                    <Sun className="w-3 h-3" /><span>Wake</span>
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <button type="button" disabled={!serial} onClick={() => void runControl("key_power")} className={smallBtn}>
                    <Power className="w-3 h-3" /><span>Power</span>
                  </button>
                  <button type="button" disabled={!serial} onClick={() => void runControl("key_vol_up")} className={smallBtn}>
                    <Volume2 className="w-3 h-3" /><span>Vol +</span>
                  </button>
                  <button type="button" disabled={!serial} onClick={() => void runControl("key_vol_down")} className={smallBtn}>
                    <Volume1 className="w-3 h-3" /><span>Vol -</span>
                  </button>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!textInput) return;
                    void runControl("input_text", textInput, "Sent text to device");
                    setTextInput("");
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    placeholder="Send text to focused input…"
                    className={`${inputCls} flex-1`}
                  />
                  <button
                    type="submit"
                    disabled={!serial || !textInput}
                    className={`${smallBtn} px-2.5 shrink-0`}
                    title="Send text"
                  >
                    <Send className="w-3 h-3" />
                  </button>
                </form>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!deepLink.trim()) return;
                    void runControl("open_url", deepLink.trim(), "Opened deep link / URL");
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={deepLink}
                    onChange={(e) => setDeepLink(e.target.value)}
                    placeholder="https://… or myapp://deep/link"
                    className={`${inputCls} flex-1 font-mono`}
                  />
                  <button
                    type="submit"
                    disabled={!serial || !deepLink.trim()}
                    className={`${smallBtn} px-2.5 shrink-0`}
                    title="Open URL / Deep Link"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </form>
              </div>
            </>
          )
        )}

        {/* TAB 2: DISPLAY & DEBUG */}
        {activeTab === "display" && (
          !serial ? (
            <DockEmptyState
              icon={<Monitor className="w-5 h-5" />}
              title="No Device Connected"
              description="Connect an Android device to toggle layout bounds, stay awake, Wi-Fi radio, or override wm size/density."
            />
          ) : (
            <div className={cardCls}>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                <Monitor className="w-3.5 h-3.5 text-indigo-500" />
                <span>Display & Debug Toggles</span>
              </div>
              <div className="space-y-2 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-600 dark:text-zinc-300">Layout Bounds</span>
                  <div className="flex gap-1">
                    <button type="button" disabled={!serial} onClick={() => void runControl("layout_bounds_on", "", "Layout bounds ON")} className={`${smallBtn} h-6 px-2.5`}>On</button>
                    <button type="button" disabled={!serial} onClick={() => void runControl("layout_bounds_off", "", "Layout bounds OFF")} className={`${smallBtn} h-6 px-2.5`}>Off</button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-600 dark:text-zinc-300">Stay Awake (USB)</span>
                  <div className="flex gap-1">
                    <button type="button" disabled={!serial} onClick={() => void runControl("stays_awake_on", "", "Stay awake ON")} className={`${smallBtn} h-6 px-2.5`}>On</button>
                    <button type="button" disabled={!serial} onClick={() => void runControl("stays_awake_off", "", "Stay awake OFF")} className={`${smallBtn} h-6 px-2.5`}>Off</button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-600 dark:text-zinc-300">Wi-Fi Radio</span>
                  <div className="flex gap-1">
                    <button type="button" disabled={!serial} onClick={() => void runControl("wifi_on", "", "Wi-Fi enabled")} className={`${smallBtn} h-6 px-2`}><Wifi className="w-3 h-3" />On</button>
                    <button type="button" disabled={!serial} onClick={() => void runControl("wifi_off", "", "Wi-Fi disabled")} className={`${smallBtn} h-6 px-2`}><WifiOff className="w-3 h-3" />Off</button>
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-zinc-200/70 dark:border-zinc-800/70 space-y-2">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={wmSize}
                    onChange={(e) => setWmSize(e.target.value)}
                    placeholder="wm size (e.g. 1080x2400)"
                    className={`${inputCls} flex-1 font-mono`}
                  />
                  <button type="button" disabled={!serial || !wmSize.trim()} onClick={() => void runControl("wm_size", wmSize.trim(), `Set wm size ${wmSize}`)} className={`${smallBtn} px-2.5`}>Set</button>
                  <button type="button" disabled={!serial} onClick={() => { setWmSize(""); void runControl("wm_size", "reset", "Reset wm size"); }} className={`${smallBtn} px-2.5`}>Reset</button>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={wmDensity}
                    onChange={(e) => setWmDensity(e.target.value)}
                    placeholder="wm density (e.g. 420)"
                    className={`${inputCls} flex-1 font-mono`}
                  />
                  <button type="button" disabled={!serial || !wmDensity.trim()} onClick={() => void runControl("wm_density", wmDensity.trim(), `Set wm density ${wmDensity}`)} className={`${smallBtn} px-2.5`}>Set</button>
                  <button type="button" disabled={!serial} onClick={() => { setWmDensity(""); void runControl("wm_density", "reset", "Reset wm density"); }} className={`${smallBtn} px-2.5`}>Reset</button>
                </div>
              </div>
            </div>
          )
        )}

        {/* TAB 3: WIRELESS ADB (Always usable even with 0 USB devices) */}
        {activeTab === "wireless" && (
          <div className={cardCls}>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
              <Wifi className="w-3.5 h-3.5 text-emerald-500" />
              <span>Wireless ADB</span>
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
              Connect directly by IP:port even with no USB cable attached, or prepare a USB-connected device for TCP/IP.
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={!serial || busyAction === "get_ip"}
                onClick={() => void handleGetIp()}
                className={smallBtn}
                title={serial ? "Read wlan0 IPv4 address from device" : "Requires a connected device"}
              >
                <span>Get Wi-Fi IP</span>
              </button>
              <button
                type="button"
                disabled={!serial || busyAction === "tcpip"}
                onClick={() => void handleEnableTcpip()}
                className={smallBtn}
                title={serial ? "Switch adbd to listen on TCP port 5555" : "Requires a connected device"}
              >
                <span>Enable TCP/IP :5555</span>
              </button>
            </div>
            <div className="space-y-1.5 pt-1">
              <input
                type="text"
                value={wirelessAddr}
                onChange={(e) => setWirelessAddr(e.target.value)}
                placeholder="192.168.1.50:5555"
                className={`${inputCls} font-mono`}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!wirelessAddr.trim() || busyAction === "connect"}
                  onClick={() => void handleConnectWireless()}
                  className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
                >
                  Connect
                </button>
                <button
                  type="button"
                  disabled={!wirelessAddr.trim() || busyAction === "disconnect"}
                  onClick={() => void handleDisconnectWireless()}
                  className={smallBtn}
                >
                  Disconnect
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: POWER / REBOOT */}
        {activeTab === "power" && (
          !serial ? (
            <DockEmptyState
              icon={<Power className="w-5 h-5" />}
              title="No Device Connected"
              description="Connect an Android device to reboot into normal, recovery, bootloader, or fastboot mode."
            />
          ) : (
            <div className={cardCls}>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                <Power className="w-3.5 h-3.5 text-rose-500" />
                <span>Power / Reboot</span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                All reboot actions prompt for confirmation before interrupting active transfers.
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {(["normal", "recovery", "bootloader", "fastboot"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={!serial}
                    onClick={() => confirmReboot(mode)}
                    className="h-8 px-2 rounded-md text-[11px] font-medium capitalize bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 disabled:opacity-40 cursor-pointer transition-colors"
                  >
                    Reboot {mode}
                  </button>
                ))}
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
};
