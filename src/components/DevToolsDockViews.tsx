import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowLeftRight,
  Ban,
  Bug,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileWarning,
  FolderOpen,
  Home,
  Info,
  Layers,
  Link2,
  Loader2,
  Lock,
  Monitor,
  Package,
  Pause,
  Play,
  Plus,
  Power,
  Radio,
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
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useExplorerStore } from "../store/useExplorerStore";
import type {
  IntentExtra,
  IntentRequest,
  LogcatBatchEvent,
  MdnsServiceInfo,
  PackageDetails,
  PackageInfo,
  PackagePermission,
  SavedWirelessEndpoint,
  ScreenshotResponse,
  TunnelEntry,
} from "../types";
import { AppCleanerView } from "./AppCleanerView";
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
        await api.clearLogcat(serial, buffer);
        addToast("info", `Device logcat (${buffer}) buffer cleared`);
      } catch (err) {
        addToast("error", `Clear buffer failed: ${String(err)}`);
      }
    }
  };

  const handleExportLog = async () => {
    if (filteredLines.length === 0) return;
    const content = filteredLines.map((l) => l.raw).join("\n");
    const filePath = await save({
      defaultPath: `logcat_${(serial || "device").replace(/[^a-zA-Z0-9_-]/g, "_")}_${buffer}.log`,
      filters: [{ name: "Log File", extensions: ["log", "txt"] }],
    });
    if (!filePath) return;
    try {
      await api.exportTextFile(content, filePath);
      addToast("success", `Exported ${filteredLines.length} lines`);
    } catch (err) {
      addToast("error", `Export failed: ${String(err)}`);
    }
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
              onClick={() => void handleExportLog()}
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
const permissionsCache = new Map<string, PackagePermission[]>();

export const AppsDockView: React.FC = () => {
  const serial = useDockSerial();
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  const serialPanel = panels.find((p) => p.serial === serial) ?? activePanel;
  const serialUseRoot = serialPanel?.useRoot ?? false;
  const addToast = useExplorerStore((s) => s.addToast);
  const openConfirmModal = useExplorerStore((s) => s.openConfirmModal);
  const navigateToSearchHit = useExplorerStore((s) => s.navigateToSearchHit);
  const appsDockTab = useExplorerStore((s) => s.appsDockTab);
  const setAppsDockTab = useExplorerStore((s) => s.setAppsDockTab);

  const [filter, setFilter] = useState<PkgFilter>("user");
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [loading, setLoading] = useState(false);
  const [allPackages, setAllPackages] = useState<PackageInfo[]>(() =>
    serial ? packagesCache.get(serial) ?? [] : []
  );
  const [expandedPkg, setExpandedPkg] = useState<string | null>(null);
  const [expandedTab, setExpandedTab] = useState<"info" | "permissions">("info");
  const [detailsMap, setDetailsMap] = useState<Record<string, PackageDetails>>({});
  const [loadingDetail, setLoadingDetail] = useState<string | null>(null);
  const [permsMap, setPermsMap] = useState<Record<string, PackagePermission[]>>({});
  const [loadingPerms, setLoadingPerms] = useState<string | null>(null);
  const [permQuery, setPermQuery] = useState("");
  const [togglingPerm, setTogglingPerm] = useState<string | null>(null);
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
    setExpandedTab("info");
    setPermQuery("");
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
      await api.downloadItems(serial, [pkg.apkPath], dest, serialUseRoot);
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

  const handleLoadPermissions = async (pkgName: string, forceRefresh = false) => {
    if (!serial) return;
    const cacheKey = `${serial}|${pkgName}`;
    if (!forceRefresh) {
      const cached = permissionsCache.get(cacheKey);
      if (cached) {
        setPermsMap((prev) => ({ ...prev, [cacheKey]: cached }));
        return;
      }
    }
    setLoadingPerms(cacheKey);
    try {
      const perms = await api.getPackagePermissions(serial, pkgName);
      permissionsCache.set(cacheKey, perms);
      setPermsMap((prev) => ({ ...prev, [cacheKey]: perms }));
    } catch (err) {
      addToast("error", `Permissions failed: ${String(err)}`);
    } finally {
      setLoadingPerms((cur) => (cur === cacheKey ? null : cur));
    }
  };

  const handleTogglePermission = async (
    pkgName: string,
    perm: PackagePermission
  ) => {
    if (!serial || !perm.isRuntime) return;
    const cacheKey = `${serial}|${pkgName}`;
    const nextGrant = !perm.granted;
    setTogglingPerm(`${cacheKey}|${perm.name}`);
    try {
      await api.setPackagePermission(serial, pkgName, perm.name, nextGrant);
      const current = permsMap[cacheKey] ?? permissionsCache.get(cacheKey) ?? [];
      const updated = current.map((p) =>
        p.name === perm.name ? { ...p, granted: nextGrant } : p
      );
      permissionsCache.set(cacheKey, updated);
      setPermsMap((prev) => ({ ...prev, [cacheKey]: updated }));
      addToast(
        "success",
        `${nextGrant ? "Granted" : "Revoked"} ${perm.name.split(".").pop()}`
      );
    } catch (err) {
      addToast("error", `Permission update failed: ${String(err)}`);
    } finally {
      setTogglingPerm(null);
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Top 2-Mode Switcher: All Apps | Smart Cleaner */}
      <div className="px-2.5 pt-2 pb-1.5 bg-white dark:bg-[#111114] border-b border-zinc-200 dark:border-zinc-800/80 shrink-0">
        <div className="grid grid-cols-2 gap-1 bg-zinc-200/60 dark:bg-zinc-900 p-0.5 rounded-md">
          <button
            type="button"
            onClick={() => setAppsDockTab("all")}
            className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 ${
              appsDockTab === "all"
                ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
            }`}
          >
            <Package className="w-3 h-3" />
            <span>All Apps</span>
          </button>
          <button
            type="button"
            onClick={() => setAppsDockTab("cleaner")}
            className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 ${
              appsDockTab === "cleaner"
                ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
            }`}
          >
            <Sparkles className="w-3 h-3" />
            <span>Smart Cleaner</span>
          </button>
        </div>
      </div>

      {appsDockTab === "cleaner" ? (
        <AppCleanerView
          serial={serial}
          serialUseRoot={serialUseRoot}
          onPackagesMutated={() => void fetchPackages(serial, true)}
        />
      ) : (
      <>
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
                      setExpandedTab("info");
                      setPermQuery("");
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
                                serialUseRoot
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

                      {/* 2-Tab Pill: Info | Permissions */}
                      <div className="rounded-md bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 p-2 text-[11px] space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-md bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800">
                            <button
                              type="button"
                              onClick={() => setExpandedTab("info")}
                              className={`h-5 px-2 rounded text-[10px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                                expandedTab === "info"
                                  ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                              }`}
                            >
                              <Info className="w-2.5 h-2.5" />
                              <span>Info</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setExpandedTab("permissions");
                                void handleLoadPermissions(pkg.packageName, false);
                              }}
                              className={`h-5 px-2 rounded text-[10px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                                expandedTab === "permissions"
                                  ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                              }`}
                            >
                              <Shield className="w-2.5 h-2.5" />
                              <span>Permissions</span>
                            </button>
                          </div>

                          {expandedTab === "info" && loadingDetail === pkg.packageName && (
                            <Loader2 className="w-3 h-3 animate-spin text-indigo-500" />
                          )}
                          {expandedTab === "permissions" && (
                            <button
                              type="button"
                              disabled={loadingPerms === `${serial}|${pkg.packageName}`}
                              onClick={() => void handleLoadPermissions(pkg.packageName, true)}
                              className="h-5 px-1.5 rounded text-[10px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                              title="Refresh permissions"
                            >
                              <RefreshCw
                                className={`w-2.5 h-2.5 ${
                                  loadingPerms === `${serial}|${pkg.packageName}`
                                    ? "animate-spin"
                                    : ""
                                }`}
                              />
                              <span>Refresh</span>
                            </button>
                          )}
                        </div>

                        {expandedTab === "info" ? (
                          detail ? (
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
                          )
                        ) : (() => {
                          const cacheKey = `${serial}|${pkg.packageName}`;
                          const allPerms = permsMap[cacheKey] ?? permissionsCache.get(cacheKey);
                          const isLoadingPerms = loadingPerms === cacheKey;
                          const pq = permQuery.trim().toLowerCase();
                          const filteredPerms = (allPerms ?? []).filter((p) =>
                            pq ? p.name.toLowerCase().includes(pq) : true
                          );
                          return (
                            <div className="space-y-1.5">
                              <div className="relative">
                                <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                  type="text"
                                  value={permQuery}
                                  onChange={(e) => setPermQuery(e.target.value)}
                                  placeholder="Filter permissions…"
                                  className="w-full h-6 pl-6 pr-2 rounded text-[11px] bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                />
                              </div>
                              {isLoadingPerms && !allPerms ? (
                                <div className="py-4 flex items-center justify-center gap-1.5 text-zinc-400">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                                  <span>Loading permissions…</span>
                                </div>
                              ) : filteredPerms.length === 0 ? (
                                <div className="py-3 text-center text-zinc-400">
                                  {allPerms && allPerms.length > 0
                                    ? "No permissions match filter."
                                    : "No declared permissions found."}
                                </div>
                              ) : (
                                <div className="max-h-56 overflow-y-auto divide-y divide-zinc-200/50 dark:divide-zinc-800/60">
                                  {filteredPerms.map((perm) => {
                                    const shortName = perm.name.replace(/^android\.permission\./, "");
                                    const isToggling = togglingPerm === `${cacheKey}|${perm.name}`;
                                    return (
                                      <div
                                        key={perm.name}
                                        className="py-1.5 flex items-center justify-between gap-2"
                                        title={perm.name}
                                      >
                                        <div className="min-w-0">
                                          <div className="font-mono text-[10.5px] text-zinc-800 dark:text-zinc-200 truncate">
                                            {shortName}
                                          </div>
                                          {perm.flags.length > 0 && (
                                            <div className="text-[9px] text-zinc-400 truncate">
                                              {perm.flags.join(", ")}
                                            </div>
                                          )}
                                        </div>
                                        {perm.isRuntime ? (
                                          <button
                                            type="button"
                                            role="switch"
                                            aria-checked={perm.granted}
                                            disabled={isToggling}
                                            onClick={() =>
                                              void handleTogglePermission(pkg.packageName, perm)
                                            }
                                            className={`relative w-8 h-4 rounded-full transition-colors cursor-pointer shrink-0 disabled:opacity-50 ${
                                              perm.granted
                                                ? "bg-emerald-500"
                                                : "bg-zinc-300 dark:bg-zinc-700"
                                            }`}
                                            title={
                                              perm.granted
                                                ? "Revoke runtime permission"
                                                : "Grant runtime permission"
                                            }
                                          >
                                            <span
                                              className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white shadow transition-transform ${
                                                perm.granted ? "translate-x-4" : "translate-x-0"
                                              }`}
                                            />
                                          </button>
                                        ) : (
                                          <span
                                            className={`px-1.5 py-0.5 rounded text-[9px] font-medium border flex items-center gap-0.5 shrink-0 ${
                                              perm.granted
                                                ? "bg-zinc-100 dark:bg-zinc-800/80 border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400"
                                                : "bg-zinc-100/60 dark:bg-zinc-900 border-zinc-200/70 dark:border-zinc-800 text-zinc-400"
                                            }`}
                                            title="Install-time permission (read-only)"
                                          >
                                            <Lock className="w-2.5 h-2.5" />
                                            <span>{perm.granted ? "Install" : "Denied"}</span>
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      </>
      )}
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
   4. DEVICE TOOLS DOCK VIEW (Remote | Intents | Network | Wireless | Display + Power Popover)
   ====================================================================== */

type ToolsTab = "remote" | "intents" | "network" | "wireless" | "display";

const TOOLS_TABS: { id: ToolsTab; label: string }[] = [
  { id: "remote", label: "Remote" },
  { id: "intents", label: "Intents" },
  { id: "network", label: "Network" },
  { id: "wireless", label: "Wireless" },
  { id: "display", label: "Display" },
];

function normalizeTunnelSpec(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^\d+$/.test(s)) return `tcp:${s}`;
  return s;
}

const INTENT_MODES: Array<{ id: IntentRequest["mode"]; label: string }> = [
  { id: "activity", label: "Activity" },
  { id: "broadcast", label: "Broadcast" },
  { id: "service", label: "Service" },
  { id: "fg_service", label: "FG Service" },
];

const TUNNEL_PRESETS: Array<{
  label: string;
  kind: "forward" | "reverse";
  local: string;
  remote: string;
}> = [
  { label: "Metro :8081", kind: "reverse", local: "tcp:8081", remote: "tcp:8081" },
  { label: "Vite :5173", kind: "reverse", local: "tcp:5173", remote: "tcp:5173" },
  { label: "API :3000", kind: "reverse", local: "tcp:3000", remote: "tcp:3000" },
  {
    label: "Chrome DevTools :9222",
    kind: "forward",
    local: "tcp:9222",
    remote: "localabstract:chrome_devtools_remote",
  },
];

export const ToolsDockView: React.FC = () => {
  const serial = useDockSerial();
  const addToast = useExplorerStore((s) => s.addToast);
  const openConfirmModal = useExplorerStore((s) => s.openConfirmModal);
  const refreshDevices = useExplorerStore((s) => s.refreshDevices);
  const devices = useExplorerStore((s) => s.devices);

  const [activeTab, setActiveTab] = useState<ToolsTab>("remote");
  const [shot, setShot] = useState<ScreenshotResponse | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [copiedShot, setCopiedShot] = useState(false);

  const [textInput, setTextInput] = useState("");
  const [deepLink, setDeepLink] = useState("");
  const [wmSize, setWmSize] = useState("");
  const [wmDensity, setWmDensity] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Intents Lab state
  const [intentMode, setIntentMode] = useState<IntentRequest["mode"]>("activity");
  const [intentAction, setIntentAction] = useState("android.intent.action.VIEW");
  const [intentUri, setIntentUri] = useState("");
  const [intentMime, setIntentMime] = useState("");
  const [intentPkg, setIntentPkg] = useState("");
  const [intentComp, setIntentComp] = useState("");
  const [intentCat, setIntentCat] = useState("");
  const [intentUseRoot, setIntentUseRoot] = useState(false);
  const [intentExtras, setIntentExtras] = useState<IntentExtra[]>([]);
  const [intentOutput, setIntentOutput] = useState<string | null>(null);

  // Network / Tunnels state
  const [tunnelKind, setTunnelKind] = useState<"forward" | "reverse">("reverse");
  const [tunnelLocal, setTunnelLocal] = useState("tcp:8081");
  const [tunnelRemote, setTunnelRemote] = useState("tcp:8081");
  const [tunnels, setTunnels] = useState<TunnelEntry[]>([]);
  const [loadingTunnels, setLoadingTunnels] = useState(false);

  // Wireless Pro state
  const [wirelessAddr, setWirelessAddr] = useState("");
  const [pairAddr, setPairAddr] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [mdnsServices, setMdnsServices] = useState<MdnsServiceInfo[]>([]);
  const [scanningMdns, setScanningMdns] = useState(false);
  const [savedEndpoints, setSavedEndpoints] = useState<SavedWirelessEndpoint[]>([]);
  const [loadingEndpoints, setLoadingEndpoints] = useState(false);

  // Diagnostics state (Display tab)
  const [anrText, setAnrText] = useState<string | null>(null);

  const activeDevice = useMemo(
    () => devices.find((d) => d.serial === serial),
    [devices, serial]
  );

  const fetchTunnels = useCallback(
    async (targetSerial = serial) => {
      if (!targetSerial) {
        setTunnels([]);
        return;
      }
      setLoadingTunnels(true);
      try {
        const list = await api.listTunnels(targetSerial);
        setTunnels(list);
      } catch (err) {
        addToast("error", `List tunnels failed: ${String(err)}`);
      } finally {
        setLoadingTunnels(false);
      }
    },
    [serial, addToast]
  );

  const fetchSavedEndpoints = useCallback(async () => {
    setLoadingEndpoints(true);
    try {
      const list = await api.listWirelessEndpoints();
      setSavedEndpoints(list);
    } catch {
      // ignore initial load error
    } finally {
      setLoadingEndpoints(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === "network" && serial) {
      void fetchTunnels(serial);
    }
  }, [activeTab, serial, fetchTunnels]);

  useEffect(() => {
    if (activeTab === "wireless") {
      void fetchSavedEndpoints();
    }
  }, [activeTab, fetchSavedEndpoints]);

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

  // Intents Lab handlers
  const applyIntentPreset = (preset: "settings" | "app_details" | "open_url" | "broadcast") => {
    setIntentOutput(null);
    setIntentMime("");
    setIntentCat("");
    setIntentExtras([]);
    if (preset === "settings") {
      setIntentMode("activity");
      setIntentAction("android.settings.SETTINGS");
      setIntentUri("");
      setIntentPkg("");
      setIntentComp("");
    } else if (preset === "app_details") {
      setIntentMode("activity");
      setIntentAction("android.settings.APPLICATION_DETAILS_SETTINGS");
      setIntentUri("package:com.android.settings");
      setIntentPkg("");
      setIntentComp("");
    } else if (preset === "open_url") {
      setIntentMode("activity");
      setIntentAction("android.intent.action.VIEW");
      setIntentUri("https://developer.android.com");
      setIntentPkg("");
      setIntentComp("");
    } else {
      setIntentMode("broadcast");
      setIntentAction("com.example.ACTION_DEBUG_EVENT");
      setIntentUri("");
      setIntentPkg("");
      setIntentComp("");
      setIntentExtras([{ kind: "string", key: "source", value: "device_explorer" }]);
    }
  };

  const handleSendIntent = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!serial) {
      addToast("error", "No connected device");
      return;
    }
    setBusyAction("send_intent");
    setIntentOutput(null);
    try {
      const req: IntentRequest = {
        mode: intentMode,
        action: intentAction.trim(),
        uri: intentUri.trim(),
        mimeType: intentMime.trim(),
        packageName: intentPkg.trim(),
        component: intentComp.trim(),
        category: intentCat.trim(),
        extras: intentExtras.filter((ex) => ex.key.trim().length > 0),
        useRoot: intentUseRoot,
      };
      const out = await api.sendIntent(serial, req);
      setIntentOutput(out || "(Intent dispatched with no output)");
      addToast("success", "Intent dispatched");
    } catch (err) {
      const msg = String(err);
      setIntentOutput(msg);
      addToast("error", `Intent failed: ${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  // Network / Tunnels handlers
  const handleAddTunnel = async (
    kind: "forward" | "reverse",
    localRaw: string,
    remoteRaw: string
  ) => {
    if (!serial) return;
    const local = normalizeTunnelSpec(localRaw);
    const remote = normalizeTunnelSpec(remoteRaw);
    if (!local || !remote) {
      addToast("info", "Enter both local and remote tunnel specs");
      return;
    }
    setBusyAction("add_tunnel");
    try {
      await api.addTunnel(serial, kind, local, remote);
      addToast("success", `Added ${kind} tunnel ${local} ↔ ${remote}`);
      await fetchTunnels(serial);
    } catch (err) {
      addToast("error", `Add tunnel failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveTunnel = async (t: TunnelEntry) => {
    if (!serial) return;
    setBusyAction(`rm_${t.kind}_${t.local}_${t.remote}`);
    try {
      const spec = t.kind === "forward" ? t.local : t.remote;
      await api.removeTunnel(serial, t.kind, spec);
      addToast("info", `Removed ${t.kind} tunnel`);
      await fetchTunnels(serial);
    } catch (err) {
      addToast("error", `Remove tunnel failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearAllTunnels = async () => {
    if (!serial) return;
    setBusyAction("clear_tunnels");
    try {
      await Promise.allSettled([
        api.clearAllTunnels(serial, "forward"),
        api.clearAllTunnels(serial, "reverse"),
      ]);
      addToast("info", "Cleared all active tunnels");
      await fetchTunnels(serial);
    } catch (err) {
      addToast("error", `Clear tunnels failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  // Wireless ADB Pro handlers
  const activateWirelessPanel = (addr: string) => {
    const trimmed = addr.trim();
    if (!trimmed) return;
    const state = useExplorerStore.getState();
    const onlineDevices = state.devices.filter((d) => d.state === "device");
    const onlineSerials = new Set(onlineDevices.map((d) => d.serial));
    const matched =
      onlineDevices.find((d) => d.serial === trimmed) ??
      onlineDevices.find((d) => d.serial.startsWith(`${trimmed}:`)) ??
      (onlineDevices.length === 1 ? onlineDevices[0] : undefined);
    const connectedSerial = matched?.serial ?? trimmed;

    if (state.panels.length === 0) {
      state.addPanel(connectedSerial);
      return;
    }

    const activePanel =
      state.panels.find((p) => p.id === state.activePanelId) ?? state.panels[0];
    if (activePanel && !onlineSerials.has(activePanel.serial)) {
      state.switchPanelSerial(activePanel.id, connectedSerial);
    }
  };

  const handlePromoteUsbToWifi = async () => {
    if (!serial) return;
    setBusyAction("promote_wifi");
    try {
      const addr = await api.promoteUsbToWifi(serial, 5555);
      if (addr) setWirelessAddr(addr);
      addToast("success", `Promoted to Wi-Fi: ${addr || "port 5555"}`);
      await refreshDevices();
      if (addr) activateWirelessPanel(addr);
      await fetchSavedEndpoints();
    } catch (err) {
      addToast("error", `USB → Wi-Fi failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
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

  const handleConnectWireless = async (overrideAddr?: string) => {
    const addr = (overrideAddr ?? wirelessAddr).trim();
    if (!addr) return;
    setBusyAction("connect");
    try {
      const msg = await api.wirelessAdbConnect(addr);
      addToast("success", msg || `Connected to ${addr}`);
      await refreshDevices();
      activateWirelessPanel(addr);
      await fetchSavedEndpoints();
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

  const handlePairWireless = async () => {
    const addr = pairAddr.trim();
    const code = pairCode.trim();
    if (!addr || !code) return;
    setBusyAction("pair");
    try {
      const msg = await api.wirelessAdbPair(addr, code);
      addToast("success", msg || `Paired with ${addr}`);
      setPairCode("");
    } catch (err) {
      addToast("error", `Pairing failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleScanMdns = async () => {
    setScanningMdns(true);
    try {
      const list = await api.listMdnsServices();
      setMdnsServices(list);
      if (list.length === 0) {
        addToast("info", "No nearby mDNS ADB services found");
      }
    } catch (err) {
      addToast("error", `mDNS scan failed: ${String(err)}`);
    } finally {
      setScanningMdns(false);
    }
  };

  const handleToggleAutoReconnect = async (ep: SavedWirelessEndpoint) => {
    try {
      const updated = await api.saveWirelessEndpoint({
        ...ep,
        autoReconnect: !ep.autoReconnect,
      });
      setSavedEndpoints(updated);
    } catch (err) {
      addToast("error", `Update endpoint failed: ${String(err)}`);
    }
  };

  const handleReconnectEndpoint = async (addr: string) => {
    setBusyAction(`reconn_${addr}`);
    try {
      const msg = await api.reconnectWirelessEndpoint(addr);
      addToast("success", msg || `Reconnected ${addr}`);
      await refreshDevices();
      activateWirelessPanel(addr);
    } catch (err) {
      addToast("error", `Reconnect failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveEndpoint = async (addr: string) => {
    try {
      const updated = await api.removeWirelessEndpoint(addr);
      setSavedEndpoints(updated);
      addToast("info", `Removed ${addr}`);
    } catch (err) {
      addToast("error", `Remove endpoint failed: ${String(err)}`);
    }
  };

  // Diagnostics handlers
  const handleCaptureBugreport = async () => {
    if (!serial) return;
    const dest = await save({
      defaultPath: `bugreport_${serial.replace(/[^a-zA-Z0-9_-]/g, "_")}_${Date.now()}.zip`,
      filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
    });
    if (!dest) return;
    setBusyAction("bugreport");
    try {
      await api.captureBugreport(serial, dest);
      addToast("success", "Capturing bugreport (.zip) in background…");
    } catch (err) {
      addToast("error", `Bugreport failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePullLatestAnr = async () => {
    if (!serial) return;
    setBusyAction("anr");
    try {
      const trace = await api.pullLatestAnr(serial);
      setAnrText(trace || "(Empty ANR trace)");
      addToast("success", "Pulled latest ANR trace");
    } catch (err) {
      addToast("error", `Pull ANR failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveAnr = async () => {
    if (!anrText) return;
    const dest = await save({
      defaultPath: `anr_${(serial || "device").replace(/[^a-zA-Z0-9_-]/g, "_")}_${Date.now()}.txt`,
      filters: [{ name: "Text File", extensions: ["txt", "log"] }],
    });
    if (!dest) return;
    try {
      await api.exportTextFile(anrText, dest);
      addToast("success", "Saved ANR trace");
    } catch (err) {
      addToast("error", `Save ANR failed: ${String(err)}`);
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
      {/* 5-Tab Segmented Switcher + Power PopoverButton */}
      <div className="p-2.5 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#111114] flex items-center gap-1.5">
        <div className="flex-1 min-w-0 grid grid-cols-5 gap-0.5 bg-zinc-200/60 dark:bg-zinc-900 p-0.5 rounded-md">
          {TOOLS_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`h-6 rounded text-[10.5px] font-medium transition-colors cursor-pointer truncate px-1 ${
                activeTab === t.id
                  ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <PopoverButton
          align="right"
          widthClass="w-52"
          disabled={!serial}
          title="Power & Reboot options"
          buttonClassName="h-7 px-2 rounded-md text-[11px] font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/25 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
          trigger={() => (
            <>
              <Power className="w-3 h-3" />
              <span className="hidden @[400px]/dock:inline">Power</span>
            </>
          )}
        >
          {(close) => (
            <div className="p-2 space-y-1.5">
              <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Reboot Device
              </div>
              {(["normal", "recovery", "bootloader", "fastboot"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={!serial}
                  onClick={() => {
                    close();
                    confirmReboot(mode);
                  }}
                  className="w-full h-7 px-2.5 rounded-md text-left text-xs font-medium capitalize text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 transition-colors cursor-pointer flex items-center justify-between"
                >
                  <span>Reboot {mode}</span>
                  <Power className="w-3 h-3 opacity-70" />
                </button>
              ))}
            </div>
          )}
        </PopoverButton>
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

        {/* TAB 2: INTENTS, DEEP LINKS & BROADCAST LAB */}
        {activeTab === "intents" && (
          !serial ? (
            <DockEmptyState
              icon={<Send className="w-5 h-5" />}
              title="No Device Connected"
              description="Connect an Android device to dispatch Activities, Broadcasts, Services, and typed Extras."
            />
          ) : (
            <form onSubmit={(e) => void handleSendIntent(e)} className="space-y-3">
              <div className={cardCls}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                    <Send className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Intent &amp; Broadcast Lab</span>
                  </div>
                  <label className="flex items-center gap-1 text-[11px] text-zinc-500 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={intentUseRoot}
                      onChange={(e) => setIntentUseRoot(e.target.checked)}
                      className="rounded border-zinc-300 dark:border-zinc-700 accent-amber-500"
                    />
                    <span>su</span>
                  </label>
                </div>

                {/* Mode Selector */}
                <div className="grid grid-cols-4 gap-1 bg-zinc-200/60 dark:bg-zinc-900 p-0.5 rounded-md">
                  {INTENT_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setIntentMode(m.id)}
                      className={`h-6 rounded text-[10.5px] font-medium transition-colors cursor-pointer ${
                        intentMode === m.id
                          ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                          : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* 1-Click Presets */}
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] text-zinc-400 mr-0.5">Presets:</span>
                  <button
                    type="button"
                    onClick={() => applyIntentPreset("settings")}
                    className="h-5 px-1.5 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-400 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                  >
                    Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => applyIntentPreset("app_details")}
                    className="h-5 px-1.5 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-400 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                  >
                    App Details
                  </button>
                  <button
                    type="button"
                    onClick={() => applyIntentPreset("open_url")}
                    className="h-5 px-1.5 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-400 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                  >
                    Open URL
                  </button>
                  <button
                    type="button"
                    onClick={() => applyIntentPreset("broadcast")}
                    className="h-5 px-1.5 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-400 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                  >
                    Custom Broadcast
                  </button>
                </div>

                <div className="space-y-1.5">
                  <input
                    type="text"
                    value={intentAction}
                    onChange={(e) => setIntentAction(e.target.value)}
                    placeholder="Action (e.g. android.intent.action.VIEW)"
                    className={`${inputCls} font-mono`}
                  />
                  <input
                    type="text"
                    value={intentUri}
                    onChange={(e) => setIntentUri(e.target.value)}
                    placeholder="Data URI (e.g. https://… or package:com.app)"
                    className={`${inputCls} font-mono`}
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={intentPkg}
                      onChange={(e) => setIntentPkg(e.target.value)}
                      placeholder="Package (optional)"
                      className={`${inputCls} font-mono`}
                    />
                    <input
                      type="text"
                      value={intentComp}
                      onChange={(e) => setIntentComp(e.target.value)}
                      placeholder="Component (pkg/.Act)"
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={intentCat}
                      onChange={(e) => setIntentCat(e.target.value)}
                      placeholder="Category (optional)"
                      className={`${inputCls} font-mono`}
                    />
                    <input
                      type="text"
                      value={intentMime}
                      onChange={(e) => setIntentMime(e.target.value)}
                      placeholder="MIME Type (optional)"
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                </div>

                {/* Typed Extras */}
                <div className="pt-2 border-t border-zinc-200/70 dark:border-zinc-800/70 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-zinc-500">Extras</span>
                    <button
                      type="button"
                      onClick={() =>
                        setIntentExtras((prev) => [
                          ...prev,
                          { kind: "string", key: "", value: "" },
                        ])
                      }
                      className="h-5 px-1.5 rounded text-[10px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Extra</span>
                    </button>
                  </div>

                  {intentExtras.map((ex, idx) => (
                    <div key={idx} className="flex items-center gap-1">
                      <select
                        value={ex.kind}
                        onChange={(e) => {
                          const kind = e.target.value as IntentExtra["kind"];
                          setIntentExtras((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, kind } : item))
                          );
                        }}
                        className="h-7 px-1.5 rounded-md text-[10.5px] font-mono bg-zinc-50 dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 shrink-0"
                      >
                        <option value="string">str</option>
                        <option value="int">int</option>
                        <option value="bool">bool</option>
                        <option value="float">float</option>
                      </select>
                      <input
                        type="text"
                        value={ex.key}
                        onChange={(e) => {
                          const key = e.target.value;
                          setIntentExtras((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, key } : item))
                          );
                        }}
                        placeholder="key"
                        className={`${inputCls} font-mono flex-1 min-w-0`}
                      />
                      <input
                        type="text"
                        value={ex.value}
                        onChange={(e) => {
                          const value = e.target.value;
                          setIntentExtras((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, value } : item))
                          );
                        }}
                        placeholder="value"
                        className={`${inputCls} font-mono flex-1 min-w-0`}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setIntentExtras((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="h-7 w-7 rounded-md flex items-center justify-center text-zinc-400 hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer shrink-0"
                        title="Remove extra"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>

                <button
                  type="submit"
                  disabled={!serial || busyAction === "send_intent"}
                  className="w-full h-7 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {busyAction === "send_intent" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>Send Intent</span>
                </button>

                {intentOutput !== null && (
                  <div className="rounded-md bg-zinc-50 dark:bg-[#0e0e11] border border-zinc-200 dark:border-zinc-800 overflow-hidden">
                    <div className="px-2 py-1 border-b border-zinc-200/70 dark:border-zinc-800/70 flex items-center justify-between text-[10px] text-zinc-500">
                      <span>Output</span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(intentOutput);
                          addToast("success", "Copied output");
                        }}
                        className="hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                    <pre className="p-2 text-[10.5px] font-mono text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap break-all max-h-36 overflow-y-auto">
                      {intentOutput}
                    </pre>
                  </div>
                )}
              </div>
            </form>
          )
        )}

        {/* TAB 3: NETWORK (PORT FORWARDING & REVERSE TUNNELS) */}
        {activeTab === "network" && (
          !serial ? (
            <DockEmptyState
              icon={<ArrowLeftRight className="w-5 h-5" />}
              title="No Device Connected"
              description="Connect an Android device to create TCP port forwards (PC → Device) and reverse tunnels (Device → PC)."
            />
          ) : (
            <>
              <div className={cardCls}>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                  <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Port Forwarding &amp; Reverse Tunnels</span>
                </div>

                {/* Forward / Reverse Toggle */}
                <div className="grid grid-cols-2 gap-1 bg-zinc-200/60 dark:bg-zinc-900 p-0.5 rounded-md">
                  <button
                    type="button"
                    onClick={() => setTunnelKind("forward")}
                    className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      tunnelKind === "forward"
                        ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    Forward (PC → Device)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTunnelKind("reverse")}
                    className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      tunnelKind === "reverse"
                        ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    Reverse (Device → PC)
                  </button>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAddTunnel(tunnelKind, tunnelLocal, tunnelRemote);
                  }}
                  className="space-y-1.5"
                >
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="block text-[10px] text-zinc-400 mb-0.5">
                        PC (Local)
                      </label>
                      <input
                        type="text"
                        value={tunnelLocal}
                        onChange={(e) => setTunnelLocal(e.target.value)}
                        placeholder="tcp:8081"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-zinc-400 mb-0.5">
                        Device (Remote)
                      </label>
                      <input
                        type="text"
                        value={tunnelRemote}
                        onChange={(e) => setTunnelRemote(e.target.value)}
                        placeholder="tcp:8081"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={!serial || busyAction === "add_tunnel"}
                    className="w-full h-7 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {busyAction === "add_tunnel" ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    <span>
                      Add {tunnelKind === "forward" ? "Forward" : "Reverse"} Tunnel
                    </span>
                  </button>
                </form>

                {/* 1-Click Developer Presets */}
                <div className="pt-2 border-t border-zinc-200/70 dark:border-zinc-800/70 space-y-1.5">
                  <div className="text-[10px] font-medium text-zinc-400">
                    Developer Presets
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {TUNNEL_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleAddTunnel(p.kind, p.local, p.remote)}
                        className={`${smallBtn} justify-between px-2`}
                        title={`${p.kind}: ${p.local} ↔ ${p.remote}`}
                      >
                        <span className="truncate">{p.label}</span>
                        <span className="text-[9px] font-mono uppercase opacity-60 shrink-0">
                          {p.kind === "reverse" ? "REV" : "FWD"}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Active Tunnels List */}
              <div className={cardCls}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                    Active Tunnels ({tunnels.length})
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={loadingTunnels}
                      onClick={() => void fetchTunnels(serial)}
                      className="h-6 px-1.5 rounded text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40"
                      title="Refresh active tunnels"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${loadingTunnels ? "animate-spin" : ""}`}
                      />
                    </button>
                    {tunnels.length > 0 && (
                      <button
                        type="button"
                        disabled={busyAction === "clear_tunnels"}
                        onClick={() => void handleClearAllTunnels()}
                        className="h-6 px-2 rounded text-[10.5px] font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 cursor-pointer disabled:opacity-40"
                      >
                        Clear All
                      </button>
                    )}
                  </div>
                </div>

                {tunnels.length === 0 ? (
                  <div className="py-4 text-center text-[11px] text-zinc-400">
                    No active port forwards or reverse tunnels.
                  </div>
                ) : (
                  <div className="divide-y divide-zinc-200/60 dark:divide-zinc-800/60">
                    {tunnels.map((t, idx) => (
                      <div
                        key={`${t.kind}-${t.local}-${t.remote}-${idx}`}
                        className="py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold uppercase shrink-0 ${
                              t.kind === "forward"
                                ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                                : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                            }`}
                          >
                            {t.kind === "forward" ? "FWD" : "REV"}
                          </span>
                          <span className="font-mono text-zinc-700 dark:text-zinc-200 truncate">
                            {t.kind === "forward"
                              ? `${t.local} → ${t.remote}`
                              : `${t.remote} → ${t.local}`}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleRemoveTunnel(t)}
                          className="p-1 rounded text-zinc-400 hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer shrink-0 disabled:opacity-40"
                          title="Remove tunnel"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )
        )}

        {/* TAB 4: WIRELESS ADB PRO (Always usable even with 0 USB devices) */}
        {activeTab === "wireless" && (
          <>
            {/* 1-Click USB -> Wi-Fi + Direct Connect */}
            <div className={cardCls}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                  <Wifi className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Wireless ADB Pro</span>
                </div>
              </div>

              <button
                type="button"
                disabled={!serial || activeDevice?.isWifi || busyAction === "promote_wifi"}
                onClick={() => void handlePromoteUsbToWifi()}
                className="w-full h-8 px-3 rounded-md text-xs font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                title={
                  !serial
                    ? "Connect a USB device first"
                    : activeDevice?.isWifi
                    ? "Selected device is already connected over Wi-Fi"
                    : "Enable TCP/IP :5555, read Wi-Fi IP, and connect wirelessly in one click"
                }
              >
                {busyAction === "promote_wifi" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Wifi className="w-3.5 h-3.5" />
                )}
                <span>1-Click USB → Wi-Fi (:5555)</span>
              </button>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!serial || busyAction === "get_ip"}
                  onClick={() => void handleGetIp()}
                  className={smallBtn}
                >
                  <span>Get Wi-Fi IP</span>
                </button>
                <button
                  type="button"
                  disabled={!serial || busyAction === "tcpip"}
                  onClick={() => void handleEnableTcpip()}
                  className={smallBtn}
                >
                  <span>Enable TCP/IP :5555</span>
                </button>
              </div>

              <div className="space-y-1.5 pt-1 border-t border-zinc-200/70 dark:border-zinc-800/70">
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

            {/* Android 11+ Wireless Pair */}
            <div className={cardCls}>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                <Link2 className="w-3.5 h-3.5 text-indigo-500" />
                <span>Android 11+ Wireless Pair</span>
              </div>
              <div className="grid grid-cols-[1fr_92px] gap-1.5">
                <input
                  type="text"
                  value={pairAddr}
                  onChange={(e) => setPairAddr(e.target.value)}
                  placeholder="IP:pairing-port"
                  className={`${inputCls} font-mono`}
                />
                <input
                  type="text"
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value)}
                  placeholder="6-digit code"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <button
                type="button"
                disabled={!pairAddr.trim() || !pairCode.trim() || busyAction === "pair"}
                onClick={() => void handlePairWireless()}
                className="w-full h-7 px-2.5 rounded-md text-[11px] font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {busyAction === "pair" && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>Pair Device</span>
              </button>
            </div>

            {/* Nearby mDNS Scan */}
            <div className={cardCls}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                  <Radio className="w-3.5 h-3.5 text-sky-500" />
                  <span>Nearby mDNS Devices</span>
                </div>
                <button
                  type="button"
                  disabled={scanningMdns}
                  onClick={() => void handleScanMdns()}
                  className={`${smallBtn} h-6 px-2`}
                >
                  <RefreshCw className={`w-3 h-3 ${scanningMdns ? "animate-spin" : ""}`} />
                  <span>Scan</span>
                </button>
              </div>

              {mdnsServices.length === 0 ? (
                <div className="text-[11px] text-zinc-400">
                  Click Scan to discover Wireless Debugging devices on your LAN.
                </div>
              ) : (
                <div className="divide-y divide-zinc-200/60 dark:divide-zinc-800/60">
                  {mdnsServices.map((svc) => (
                    <div
                      key={`${svc.name}-${svc.addr}`}
                      className="py-1.5 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-zinc-800 dark:text-zinc-100 truncate">
                          {svc.name}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-400 truncate">
                          {svc.addr} · {svc.serviceType}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => {
                          if (svc.serviceType.includes("pairing")) {
                            setPairAddr(svc.addr);
                            addToast("info", `Filled pairing address ${svc.addr}`);
                          } else {
                            setWirelessAddr(svc.addr);
                            void handleConnectWireless(svc.addr);
                          }
                        }}
                        className="h-6 px-2 rounded text-[10.5px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 cursor-pointer shrink-0"
                      >
                        {svc.serviceType.includes("pairing") ? "Pair" : "Connect"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Saved Endpoints */}
            <div className={cardCls}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                  Saved Endpoints ({savedEndpoints.length})
                </span>
                <button
                  type="button"
                  disabled={loadingEndpoints}
                  onClick={() => void fetchSavedEndpoints()}
                  className="h-6 px-1.5 rounded text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                  title="Refresh saved endpoints"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingEndpoints ? "animate-spin" : ""}`} />
                </button>
              </div>

              {savedEndpoints.length === 0 ? (
                <div className="text-[11px] text-zinc-400">
                  Connected wireless devices are remembered here for 1-click reconnect.
                </div>
              ) : (
                <div className="divide-y divide-zinc-200/60 dark:divide-zinc-800/60">
                  {savedEndpoints.map((ep) => (
                    <div
                      key={ep.addr}
                      className="py-2 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-zinc-800 dark:text-zinc-100 truncate">
                          {ep.label || ep.addr}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-400 truncate">
                          {ep.addr}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={ep.autoReconnect}
                          onClick={() => void handleToggleAutoReconnect(ep)}
                          className={`relative w-7 h-4 rounded-full transition-colors cursor-pointer ${
                            ep.autoReconnect
                              ? "bg-emerald-500"
                              : "bg-zinc-300 dark:bg-zinc-700"
                          }`}
                          title="Toggle Auto-Reconnect"
                        >
                          <span
                            className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white shadow transition-transform ${
                              ep.autoReconnect ? "translate-x-3" : "translate-x-0"
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === `reconn_${ep.addr}`}
                          onClick={() => void handleReconnectEndpoint(ep.addr)}
                          className="h-6 px-2 rounded text-[10.5px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 cursor-pointer disabled:opacity-40"
                        >
                          {busyAction === `reconn_${ep.addr}` ? "…" : "Reconnect"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemoveEndpoint(ep.addr)}
                          className="p-1 rounded text-zinc-400 hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                          title="Remove saved endpoint"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* TAB 5: DISPLAY & DIAGNOSTICS */}
        {activeTab === "display" && (
          !serial ? (
            <DockEmptyState
              icon={<Monitor className="w-5 h-5" />}
              title="No Device Connected"
              description="Connect an Android device to toggle layout bounds, stay awake, Wi-Fi radio, override wm size/density, or capture diagnostics."
            />
          ) : (
            <>
              <div className={cardCls}>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                  <Monitor className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Display &amp; Debug Toggles</span>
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

              {/* Compact Diagnostics Card: Bugreport (.zip) + Latest ANR */}
              <div className={cardCls}>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                  <Bug className="w-3.5 h-3.5 text-amber-500" />
                  <span>Diagnostics</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={!serial || busyAction === "bugreport"}
                    onClick={() => void handleCaptureBugreport()}
                    className={smallBtn}
                  >
                    {busyAction === "bugreport" ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Bug className="w-3 h-3 text-amber-500" />
                    )}
                    <span>Capture Bugreport (.zip)</span>
                  </button>
                  <button
                    type="button"
                    disabled={!serial || busyAction === "anr"}
                    onClick={() => void handlePullLatestAnr()}
                    className={smallBtn}
                  >
                    {busyAction === "anr" ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <FileWarning className="w-3 h-3 text-rose-500" />
                    )}
                    <span>Pull Latest ANR</span>
                  </button>
                </div>

                {anrText !== null && (
                  <div className="rounded-md bg-zinc-50 dark:bg-[#0e0e11] border border-zinc-200 dark:border-zinc-800 overflow-hidden">
                    <div className="px-2 py-1 border-b border-zinc-200/70 dark:border-zinc-800/70 flex items-center justify-between text-[10px] text-zinc-500">
                      <span>Latest ANR Trace</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(anrText);
                            addToast("success", "Copied ANR trace");
                          }}
                          className="hover:text-zinc-900 dark:hover:text-zinc-100 flex items-center gap-0.5 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                          <span>Copy</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSaveAnr()}
                          className="hover:text-zinc-900 dark:hover:text-zinc-100 flex items-center gap-0.5 cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>Save</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setAnrText(null)}
                          className="hover:text-rose-500 cursor-pointer"
                          title="Close ANR preview"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    <pre className="p-2 text-[10px] font-mono text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap break-all max-h-48 overflow-y-auto">
                      {anrText}
                    </pre>
                  </div>
                )}
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
};
