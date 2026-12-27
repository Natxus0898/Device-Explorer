import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  Gauge,
  Loader2,
  MemoryStick,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useExplorerStore } from "../store/useExplorerStore";
import type {
  GfxInfoSummary,
  MemInfoSummary,
  ProcessMetric,
} from "../types";
import { DockEmptyState, useDockSerial } from "./ui/DockPrimitives";

type SortKey = "cpu" | "rss" | "pid";

const MEM_SEGMENTS: Array<{
  key: keyof Pick<
    MemInfoSummary,
    | "javaHeapKb"
    | "nativeHeapKb"
    | "graphicsKb"
    | "codeKb"
    | "stackKb"
    | "privateOtherKb"
  >;
  label: string;
  color: string;
  dot: string;
}> = [
  { key: "javaHeapKb", label: "Java Heap", color: "bg-indigo-500", dot: "bg-indigo-500" },
  { key: "nativeHeapKb", label: "Native Heap", color: "bg-emerald-500", dot: "bg-emerald-500" },
  { key: "graphicsKb", label: "Graphics", color: "bg-amber-500", dot: "bg-amber-500" },
  { key: "codeKb", label: "Code", color: "bg-sky-500", dot: "bg-sky-500" },
  { key: "stackKb", label: "Stack", color: "bg-fuchsia-500", dot: "bg-fuchsia-500" },
  { key: "privateOtherKb", label: "Other", color: "bg-zinc-400 dark:bg-zinc-500", dot: "bg-zinc-400 dark:bg-zinc-500" },
];

function framePillClass(ms: number): string {
  if (ms < 16) {
    return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30";
  }
  if (ms <= 32) {
    return "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30";
  }
  return "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30";
}

export const ProfilerView: React.FC = () => {
  const serial = useDockSerial();
  const addToast = useExplorerStore((s) => s.addToast);

  const [processes, setProcesses] = useState<ProcessMetric[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [sortBy, setSortBy] = useState<SortKey>("cpu");
  const [live, setLive] = useState(false);

  const [selectedProc, setSelectedProc] = useState<ProcessMetric | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [memInfo, setMemInfo] = useState<MemInfoSummary | null>(null);
  const [memError, setMemError] = useState<string | null>(null);
  const [gfxInfo, setGfxInfo] = useState<GfxInfoSummary | null>(null);
  const [gfxError, setGfxError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"gc" | "stop" | "reset" | null>(null);

  const requestSerialRef = useRef<string>(serial);
  const inspectGenRef = useRef<number>(0);
  const listScrollRef = useRef<HTMLDivElement>(null);

  const fetchProcesses = useCallback(
    async (targetSerial: string, showSpinner = true) => {
      if (!targetSerial) return;
      if (showSpinner) setLoading(true);
      setError(null);
      try {
        const list = await api.listProcessMetrics(targetSerial);
        if (requestSerialRef.current !== targetSerial) return;
        setProcesses(list);
      } catch (err) {
        if (requestSerialRef.current !== targetSerial) return;
        setError(String(err));
      } finally {
        if (requestSerialRef.current === targetSerial) {
          setLoading(false);
        }
      }
    },
    []
  );

  const inspectProcess = useCallback(
    async (targetSerial: string, proc: ProcessMetric, resetGfx = false) => {
      const gen = ++inspectGenRef.current;
      if (!resetGfx) {
        setInspectLoading(true);
        setMemInfo(null);
        setGfxInfo(null);
        setMemError(null);
        setGfxError(null);
      }
      const [memRes, gfxRes] = await Promise.allSettled([
        api.getAppMemInfo(targetSerial, proc.name),
        api.getAppGfxInfo(targetSerial, proc.name, resetGfx),
      ]);
      if (gen !== inspectGenRef.current || requestSerialRef.current !== targetSerial) {
        return;
      }
      if (memRes.status === "fulfilled") {
        setMemInfo(memRes.value);
        setMemError(null);
      } else {
        setMemInfo(null);
        setMemError(String(memRes.reason));
      }
      if (gfxRes.status === "fulfilled") {
        setGfxInfo(gfxRes.value);
        setGfxError(null);
      } else {
        setGfxInfo(null);
        setGfxError(String(gfxRes.reason));
      }
      setInspectLoading(false);
    },
    []
  );

  useEffect(() => {
    requestSerialRef.current = serial;
    inspectGenRef.current += 1;
    setSelectedProc(null);
    setMemInfo(null);
    setGfxInfo(null);
    setMemError(null);
    setGfxError(null);
    setError(null);
    if (!serial) {
      setProcesses([]);
      return;
    }
    setProcesses([]);
    void fetchProcesses(serial, true);
  }, [serial, fetchProcesses]);

  useEffect(() => {
    if (!live || !serial) return;
    const timer = window.setInterval(() => {
      void fetchProcesses(serial, false);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [live, serial, fetchProcesses]);

  const filteredProcesses = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const list = q
      ? processes.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            String(p.pid).includes(q) ||
            p.user.toLowerCase().includes(q)
        )
      : [...processes];
    list.sort((a, b) => {
      if (sortBy === "cpu") {
        if (b.cpuPercent !== a.cpuPercent) return b.cpuPercent - a.cpuPercent;
        return b.rssKb - a.rssKb;
      }
      if (sortBy === "rss") {
        if (b.rssKb !== a.rssKb) return b.rssKb - a.rssKb;
        return b.cpuPercent - a.cpuPercent;
      }
      return a.pid - b.pid;
    });
    return list;
  }, [processes, deferredQuery, sortBy]);

  const virtualizer = useVirtualizer({    
    count: filteredProcesses.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 30,
    overscan: 16,
  });

  const handleSelectProcess = (proc: ProcessMetric) => {
    setSelectedProc(proc);
    if (serial) {
      void inspectProcess(serial, proc, false);
    }
  };

  const handleResetGfx = async () => {
    if (!serial || !selectedProc) return;
    setBusyAction("reset");
    try {
      const res = await api.getAppGfxInfo(serial, selectedProc.name, true);
      setGfxInfo(res);
      setGfxError(null);
      addToast("info", `Reset frame stats for ${selectedProc.name}`);
    } catch (err) {
      addToast("error", `Reset stats failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleForceGc = async () => {
    if (!serial || !selectedProc) return;
    setBusyAction("gc");
    try {
      await api.ddmsForceGc(serial, selectedProc.pid);
      addToast("success", `Requested GC on PID ${selectedProc.pid}`);
      void inspectProcess(serial, selectedProc, false);
    } catch (err) {
      addToast("error", `Force GC failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleForceStop = async () => {
    if (!serial || !selectedProc) return;
    setBusyAction("stop");
    try {
      await api.packageAction(serial, selectedProc.name, "force_stop");
      addToast("success", `Force stopped ${selectedProc.name}`);
      void fetchProcesses(serial, false);
    } catch (err) {
      addToast("error", `Force stop failed: ${String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  if (!serial) {
    return (
      <DockEmptyState
        icon={<Activity className="w-5 h-5" />}
        title="No Device Connected"
        description="Connect an Android device to inspect live process CPU, memory PSS breakdown, and 60fps frame jank."
      />
    );
  }

  const memTotalForBar = memInfo
    ? Math.max(
        1,
        MEM_SEGMENTS.reduce((sum, s) => sum + Math.max(0, memInfo[s.key]), 0)
      )
    : 1;

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Top Controls Bar */}
      <div className="p-2.5 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#111114] space-y-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter process, package, PID…"
              className="w-full h-7 pl-7 pr-2.5 rounded-md text-xs bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            title="Sort processes"
            className="h-7 px-2 rounded-md text-[11px] font-medium bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer shrink-0"
          >
            <option value="cpu">CPU %</option>
            <option value="rss">Memory RSS</option>
            <option value="pid">PID</option>
          </select>

          <button
            type="button"
            onClick={() => setLive((v) => !v)}
            className={`h-7 px-2 rounded-md text-[11px] font-medium border flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
              live
                ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-600 dark:text-emerald-400"
                : "bg-zinc-100 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
            }`}
            title="Poll process metrics every 2 seconds"
          >
            <Radio className={`w-3 h-3 ${live ? "animate-pulse" : ""}`} />
            <span>Live</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchProcesses(serial, true)}
            className="h-7 w-7 rounded-md flex items-center justify-center bg-zinc-100 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer shrink-0"
            title="Refresh processes"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="mx-2.5 mt-2 p-2 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11px] text-rose-500 shrink-0">
          {error}
        </div>
      )}

      {/* Table Column Header */}
      <div className="px-3 py-1.5 bg-zinc-100/80 dark:bg-[#141418] border-b border-zinc-200/80 dark:border-zinc-800/80 grid grid-cols-[52px_1fr_54px_68px] gap-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 shrink-0 select-none">
        <span>PID</span>
        <span>Process / Package</span>
        <span className="text-right">CPU %</span>
        <span className="text-right">RSS</span>
      </div>

      {/* Virtualized Process List */}
      <div
        ref={listScrollRef}
        className="flex-1 min-h-0 overflow-y-auto bg-white dark:bg-[#0e0e11]"
      >
        {loading && processes.length === 0 ? (
          <div className="py-10 flex flex-col items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
            <span>Sampling device processes…</span>
          </div>
        ) : filteredProcesses.length === 0 ? (
          <DockEmptyState
            icon={<Activity className="w-5 h-5" />}
            title="No Matching Processes"
            description="Clear the filter or click Refresh to sample running processes."
          />
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vRow) => {
              const proc = filteredProcesses[vRow.index];
              if (!proc) return null;
              const isSelected = selectedProc?.pid === proc.pid;
              return (
                <button
                  key={`${proc.pid}-${proc.name}`}
                  type="button"
                  onClick={() => handleSelectProcess(proc)}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`px-3 grid grid-cols-[52px_1fr_54px_68px] gap-2 items-center text-left border-b border-zinc-200/40 dark:border-zinc-800/40 transition-colors cursor-pointer ${
                    isSelected
                      ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                      : "hover:bg-zinc-100/80 dark:hover:bg-zinc-900/70 text-zinc-800 dark:text-zinc-200"
                  }`}
                  title={`${proc.name} (PID ${proc.pid}, user ${proc.user})`}
                >
                  <span className="font-mono text-[11px] text-zinc-500 tabular-nums truncate">
                    {proc.pid}
                  </span>
                  <span className="font-mono text-[11px] truncate">
                    {proc.name}
                  </span>
                  <span
                    className={`font-mono text-[11px] text-right tabular-nums ${
                      proc.cpuPercent >= 40
                        ? "text-rose-500 font-semibold"
                        : proc.cpuPercent >= 15
                        ? "text-amber-500 font-medium"
                        : "text-zinc-600 dark:text-zinc-300"
                    }`}
                  >
                    {proc.cpuPercent.toFixed(1)}%
                  </span>
                  <span className="font-mono text-[11px] text-right tabular-nums text-zinc-600 dark:text-zinc-300">
                    {formatBytes(proc.rssKb * 1024)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Process Inspector Card */}
      {selectedProc && (
        <div className="shrink-0 max-h-[54%] overflow-y-auto border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#141418] p-3 space-y-3">
          {/* Inspector Header + Quick Actions */}
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div
                className="text-xs font-semibold font-mono text-zinc-900 dark:text-zinc-100 truncate"
                title={selectedProc.name}
              >
                {selectedProc.name}
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                PID {selectedProc.pid} · {selectedProc.user} · {selectedProc.cpuPercent.toFixed(1)}% CPU
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleForceGc()}
                className="h-6 px-2 rounded text-[11px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/25 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                title="Request garbage collection via DDMS"
              >
                {busyAction === "gc" ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Trash2 className="w-3 h-3" />
                )}
                <span>Force GC</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleForceStop()}
                className="h-6 px-2 rounded text-[11px] font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/25 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                title="Force stop package"
              >
                {busyAction === "stop" ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Square className="w-3 h-3" />
                )}
                <span>Force Stop</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedProc(null)}
                className="h-6 w-6 rounded flex items-center justify-center text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
                title="Close inspector"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {inspectLoading ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-zinc-500">
              <Loader2 className="w-4 h-4 text-indigo-500 animate-spin" />
              <span>Inspecting memory &amp; frame stats…</span>
            </div>
          ) : (
            <>
              {/* Memory Breakdown Card */}
              <div className="rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="flex items-center gap-1.5 font-semibold text-zinc-800 dark:text-zinc-100">
                    <MemoryStick className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Memory Breakdown</span>
                  </span>
                  {memInfo && (
                    <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                      PSS {formatBytes(memInfo.totalPssKb * 1024)}
                    </span>
                  )}
                </div>

                {memInfo ? (
                  <>
                    {/* Stacked Bar */}
                    <div className="h-2.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden flex">
                      {MEM_SEGMENTS.map((seg) => {
                        const kb = Math.max(0, memInfo[seg.key]);
                        const pct = (kb / memTotalForBar) * 100;
                        if (pct <= 0.2) return null;
                        return (
                          <div
                            key={seg.key}
                            className={`${seg.color} h-full`}
                            style={{ width: `${pct}%` }}
                            title={`${seg.label}: ${formatBytes(kb * 1024)}`}
                          />
                        );
                      })}
                    </div>

                    {/* Legend Grid */}
                    <div className="grid grid-cols-3 gap-x-2 gap-y-1 text-[10px]">
                      {MEM_SEGMENTS.map((seg) => (
                        <div key={seg.key} className="flex items-center justify-between gap-1 min-w-0">
                          <span className="flex items-center gap-1 text-zinc-500 truncate">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${seg.dot}`} />
                            <span className="truncate">{seg.label}</span>
                          </span>
                          <span className="font-mono text-zinc-700 dark:text-zinc-200 tabular-nums shrink-0">
                            {formatBytes(Math.max(0, memInfo[seg.key]) * 1024)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="pt-1 border-t border-zinc-200/60 dark:border-zinc-800/60 flex items-center gap-3 text-[10px] text-zinc-500 tabular-nums">
                      <span>
                        Views: <strong className="text-zinc-800 dark:text-zinc-200">{memInfo.views}</strong>
                      </span>
                      <span>
                        Activities: <strong className="text-zinc-800 dark:text-zinc-200">{memInfo.activities}</strong>
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="text-[11px] text-zinc-400">
                    {memError || "Memory breakdown unavailable for this process."}
                  </div>
                )}
              </div>

              {/* Frame Jank Card */}
              <div className="rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-800 dark:text-zinc-100">
                    <Gauge className="w-3.5 h-3.5 text-amber-500" />
                    <span>Frame Jank (60fps / 16.6ms)</span>
                  </span>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleResetGfx()}
                    className="h-5 px-1.5 rounded text-[10px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-indigo-500/15 hover:text-indigo-600 dark:hover:text-indigo-400 text-zinc-600 dark:text-zinc-300 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    title="Reset gfxinfo frame counters"
                  >
                    {busyAction === "reset" ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : (
                      <RotateCcw className="w-2.5 h-2.5" />
                    )}
                    <span>Reset Stats</span>
                  </button>
                </div>

                {gfxInfo ? (
                  <>
                    <div className="flex items-center justify-between text-[11px] tabular-nums">
                      <span className="text-zinc-500">
                        Total Frames:{" "}
                        <strong className="text-zinc-800 dark:text-zinc-100 font-mono">
                          {gfxInfo.totalFrames}
                        </strong>
                      </span>
                      <span className="text-zinc-500">
                        Janky:{" "}
                        <strong
                          className={`font-mono ${
                            gfxInfo.jankyPercent > 10
                              ? "text-rose-500"
                              : gfxInfo.jankyPercent > 3
                              ? "text-amber-500"
                              : "text-emerald-500"
                          }`}
                        >
                          {gfxInfo.jankyFrames} ({gfxInfo.jankyPercent.toFixed(1)}%)
                        </strong>
                      </span>
                    </div>

                    <div className="grid grid-cols-4 gap-1.5">
                      {([
                        ["p50", gfxInfo.p50Ms],
                        ["p90", gfxInfo.p90Ms],
                        ["p95", gfxInfo.p95Ms],
                        ["p99", gfxInfo.p99Ms],
                      ] as const).map(([label, ms]) => (
                        <div
                          key={label}
                          className={`px-1.5 py-1 rounded border text-center font-mono tabular-nums ${framePillClass(ms)}`}
                        >
                          <div className="text-[9px] uppercase opacity-75">{label}</div>
                          <div className="text-[11px] font-semibold">
                            {ms.toFixed(1)}ms
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="text-[11px] text-zinc-400">
                    {gfxError || "No gfxinfo frame stats available for this process."}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
