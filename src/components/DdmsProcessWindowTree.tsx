import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AppWindow,
  ChevronDown,
  ChevronRight,
  Cpu,
  Image,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import type { DdmsProcessInfo } from "../types";

export interface DdmsProcessWindowTreeProps {
  serial: string;
  activePid: number | null;
  activeViewRoot: string | null;
  activePackage: string | null;
  includeScreenshot: boolean;
  onToggleIncludeScreenshot: () => void;
  onSelectJdwpWindow: (pid: number, viewRoot: string, pkg: string) => void;
  onSelectDumpsysPackage: (pkg: string) => void;
  onForceGc: (pid: number, pkg: string) => void;
  onKillPackage: (pkg: string) => void;
  refreshTrigger?: number;
}

function formatRssMb(rssKb: number): string {
  if (!Number.isFinite(rssKb) || rssKb <= 0) return "";
  const mb = rssKb / 1024;
  return mb >= 100 ? `${Math.round(mb)}MB` : `${mb.toFixed(1)}MB`;
}

function formatWindowLabel(win: string, packageName: string): string {
  const trimmed = win.trim();
  if (!trimmed) return "Window";
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx > 0) {
    const prefix = trimmed.slice(0, slashIdx);
    const rest = trimmed.slice(slashIdx + 1);
    if (prefix === packageName && rest) {
      const parts = rest.split("/");
      const first = parts[0]?.split(".").pop() || parts[0];
      const suffix = parts.length > 1 ? ` · ${parts[parts.length - 1]}` : "";
      return `${first}${suffix}`;
    }
  }
  return trimmed;
}

export const DdmsProcessWindowTree: React.FC<DdmsProcessWindowTreeProps> = ({
  serial,
  activePid,
  activeViewRoot,
  activePackage,
  includeScreenshot,
  onToggleIncludeScreenshot,
  onSelectJdwpWindow,
  onSelectDumpsysPackage,
  onForceGc,
  onKillPackage,
  refreshTrigger = 0,
}) => {
  const [processes, setProcesses] = useState<DdmsProcessInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [expandedPids, setExpandedPids] = useState<Set<number>>(() => new Set());
  const [jdwpSectionOpen, setJdwpSectionOpen] = useState(true);
  const [dumpsysSectionOpen, setDumpsysSectionOpen] = useState(true);

  const fetchProcesses = useCallback(async () => {
    if (!serial) {
      setProcesses([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await api.listDdmsProcesses(serial);
      setProcesses(list);
      setExpandedPids((prev) => {
        const next = new Set(prev);
        for (const p of list) {
          if (p.isDebuggable && p.windows.length > 0) {
            next.add(p.pid);
          }
        }
        return next;
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [serial]);

  useEffect(() => {
    void fetchProcesses();
  }, [fetchProcesses, refreshTrigger]);

  useEffect(() => {
    if (activePid != null && Number.isFinite(activePid) && activePid > 0) {
      setExpandedPids((prev) => {
        if (prev.has(activePid)) return prev;
        const next = new Set(prev);
        next.add(activePid);
        return next;
      });
    }
  }, [activePid]);

  const normalizedQuery = query.trim().toLowerCase();

  const { debuggableProcs, dumpsysProcs } = useMemo(() => {
    const filtered = normalizedQuery
      ? processes.filter((p) => {
          if (p.packageName.toLowerCase().includes(normalizedQuery)) return true;
          if (String(p.pid).includes(normalizedQuery)) return true;
          if (p.windows.some((w) => w.toLowerCase().includes(normalizedQuery))) {
            return true;
          }
          return false;
        })
      : processes;

    const jdwp: DdmsProcessInfo[] = [];
    const dumpsys: DdmsProcessInfo[] = [];
    for (const p of filtered) {
      if (p.isDebuggable) jdwp.push(p);
      else dumpsys.push(p);
    }
    return { debuggableProcs: jdwp, dumpsysProcs: dumpsys };
  }, [processes, normalizedQuery]);

  const toggleExpandPid = (pid: number) => {
    setExpandedPids((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  return (
    <aside className="w-[248px] shrink-0 h-full flex flex-col bg-white dark:bg-[#111114] border-r border-zinc-200 dark:border-zinc-800 min-h-0 select-none">
      {/* Header */}
      <div className="shrink-0 px-2.5 py-2 border-b border-zinc-200 dark:border-zinc-800 space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <Cpu className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span className="text-[11px] font-semibold text-zinc-800 dark:text-zinc-200 truncate">
              DDMS Processes
            </span>
            <span className="text-[9.5px] font-mono px-1 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 tabular-nums">
              {processes.length}
            </span>
          </div>
          <button
            type="button"
            disabled={!serial || loading}
            onClick={() => void fetchProcesses()}
            className="h-6 w-6 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
            title="Refresh DDMS process & window list"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Filter Input */}
        <div className="relative">
          <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter packages or PID..."
            className="w-full h-7 pl-6 pr-6 rounded-md text-[11px] bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
              title="Clear filter"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Include Screen Toggle Pill */}
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={onToggleIncludeScreenshot}
            className={`w-full h-6 px-2 rounded-md text-[10.5px] font-medium border flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${
              includeScreenshot
                ? "bg-indigo-500/12 border-indigo-500/35 text-indigo-700 dark:text-indigo-300"
                : "bg-zinc-50 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
            }`}
            title={
              includeScreenshot
                ? "Include device screenshot overlay with JDWP dumps"
                : "Fast pure DDMS tree (~150ms, no screenshot)"
            }
          >
            <span className="flex items-center gap-1.5 truncate">
              <Image className="w-3 h-3 shrink-0" />
              <span>Include Screen</span>
            </span>
            <span
              className={`px-1.5 py-0.2 rounded text-[9px] font-mono uppercase ${
                includeScreenshot
                  ? "bg-indigo-500 text-white"
                  : "bg-zinc-200 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400"
              }`}
            >
              {includeScreenshot ? "ON" : "FAST"}
            </span>
          </button>
        </div>
      </div>

      {/* Scrollable Process & Window Tree */}
      <div className="flex-1 min-h-0 overflow-y-auto py-1.5 text-[11px]">
        {!serial ? (
          <div className="px-3 py-6 text-center text-xs text-zinc-400">
            Connect a device to browse processes
          </div>
        ) : loading && processes.length === 0 ? (
          <div className="px-3 py-6 flex items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
            <span>Scanning DDMS…</span>
          </div>
        ) : error && processes.length === 0 ? (
          <div className="px-3 py-4 space-y-2 text-center">
            <div className="text-[11px] text-rose-500 break-words">{error}</div>
            <button
              type="button"
              onClick={() => void fetchProcesses()}
              className="h-6 px-2.5 rounded text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {/* Section 1: Debuggable Apps [JDWP] */}
            <div>
              <button
                type="button"
                onClick={() => setJdwpSectionOpen((v) => !v)}
                className="w-full px-2 py-1 flex items-center justify-between gap-1.5 text-left hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 cursor-pointer"
              >
                <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  {jdwpSectionOpen ? (
                    <ChevronDown className="w-3 h-3" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  )}
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                  <span>Debuggable Apps</span>
                  <span className="font-mono text-[9px] text-emerald-600 dark:text-emerald-400">
                    [JDWP]
                  </span>
                </span>
                <span className="text-[9.5px] font-mono text-zinc-400 tabular-nums">
                  {debuggableProcs.length}
                </span>
              </button>

              {jdwpSectionOpen && (
                <div className="mt-0.5 space-y-0.5">
                  {debuggableProcs.length === 0 ? (
                    <div className="px-4 py-1.5 text-[10.5px] text-zinc-400 italic">
                      No debuggable JDWP apps
                    </div>
                  ) : (
                    debuggableProcs.map((proc) => {
                      const isExpanded =
                        normalizedQuery.length > 0 || expandedPids.has(proc.pid);
                      const isActiveProc = activePid === proc.pid;
                      const rssLabel = formatRssMb(proc.rssKb);
                      const hasViewHierarchy = proc.features.some((f) =>
                        f.toLowerCase().includes("view-hierarchy")
                      );

                      return (
                        <div key={`jdwp-${proc.pid}`}>
                          <div
                            onClick={() => toggleExpandPid(proc.pid)}
                            className={`group relative px-1.5 py-1 mx-1 rounded-md flex items-start gap-1 cursor-pointer transition-colors ${
                              isActiveProc
                                ? "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
                                : "hover:bg-zinc-100 dark:hover:bg-zinc-800/60 text-zinc-800 dark:text-zinc-200"
                            }`}
                            title={`${proc.packageName} (PID ${proc.pid}${rssLabel ? ` · ${rssLabel}` : ""})`}
                          >
                            <span className="mt-0.5 text-zinc-400 shrink-0">
                              {isExpanded ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                            </span>

                            <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />

                            <div className="flex-1 min-w-0 pr-1">
                              <div className="font-mono text-[10.5px] font-medium truncate leading-tight">
                                {proc.packageName}
                              </div>
                              <div className="mt-0.5 flex items-center flex-wrap gap-1 text-[9.5px] font-mono text-zinc-400">
                                <span className="tabular-nums">PID {proc.pid}</span>
                                {rssLabel && (
                                  <span className="tabular-nums">· {rssLabel}</span>
                                )}
                                {hasViewHierarchy && (
                                  <span className="px-1 rounded bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 text-[8.5px]">
                                    view-hierarchy
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Hover Quick Actions: Force GC & Force Stop */}
                            <div className="hidden group-hover:flex items-center gap-0.5 shrink-0 bg-white/90 dark:bg-[#18181b]/95 rounded px-0.5 shadow-xs border border-zinc-200/80 dark:border-zinc-700/80">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onForceGc(proc.pid, proc.packageName);
                                }}
                                className="h-5 w-5 rounded hover:bg-indigo-500/15 text-zinc-500 hover:text-indigo-600 dark:hover:text-indigo-400 flex items-center justify-center cursor-pointer"
                                title={`Force GC on ${proc.packageName} (PID ${proc.pid})`}
                              >
                                <Sparkles className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onKillPackage(proc.packageName);
                                }}
                                className="h-5 w-5 rounded hover:bg-rose-500/15 text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 flex items-center justify-center cursor-pointer"
                                title={`Force Stop ${proc.packageName}`}
                              >
                                <XCircle className="w-3 h-3" />
                              </button>
                            </div>
                          </div>

                          {/* VULW ViewRootImpl Windows */}
                          {isExpanded && (
                            <div className="ml-5 mr-1.5 mt-0.5 mb-1 pl-2 border-l border-zinc-200 dark:border-zinc-800 space-y-0.5">
                              {proc.windows.length === 0 ? (
                                <div className="px-1.5 py-1 text-[10px] text-zinc-400 italic">
                                  No live ViewRootImpl windows
                                </div>
                              ) : (
                                proc.windows.map((win) => {
                                  const isWinActive =
                                    activePid === proc.pid && activeViewRoot === win;
                                  return (
                                    <button
                                      key={win}
                                      type="button"
                                      onClick={() =>
                                        onSelectJdwpWindow(
                                          proc.pid,
                                          win,
                                          proc.packageName
                                        )
                                      }
                                      className={`w-full px-1.5 py-1 rounded text-left flex items-center gap-1.5 transition-colors cursor-pointer ${
                                        isWinActive
                                          ? "bg-indigo-600 text-white font-medium shadow-xs"
                                          : "text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                                      }`}
                                      title={win}
                                    >
                                      <AppWindow
                                        className={`w-3 h-3 shrink-0 ${
                                          isWinActive
                                            ? "text-indigo-200"
                                            : "text-indigo-500/80"
                                        }`}
                                      />
                                      <span className="font-mono text-[10px] truncate">
                                        {formatWindowLabel(win, proc.packageName)}
                                      </span>
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Divider */}
            <div className="mx-2 border-t border-zinc-200 dark:border-zinc-800" />

            {/* Section 2: Active App Windows (dumpsys) */}
            <div>
              <button
                type="button"
                onClick={() => setDumpsysSectionOpen((v) => !v)}
                className="w-full px-2 py-1 flex items-center justify-between gap-1.5 text-left hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50 cursor-pointer"
              >
                <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  {dumpsysSectionOpen ? (
                    <ChevronDown className="w-3 h-3" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  )}
                  <Layers className="w-3 h-3 text-sky-500 shrink-0" />
                  <span>Active Windows</span>
                  <span className="font-mono text-[9px] text-sky-600 dark:text-sky-400">
                    (dumpsys)
                  </span>
                </span>
                <span className="text-[9.5px] font-mono text-zinc-400 tabular-nums">
                  {dumpsysProcs.length}
                </span>
              </button>

              {dumpsysSectionOpen && (
                <div className="mt-0.5 space-y-0.5">
                  {dumpsysProcs.length === 0 ? (
                    <div className="px-4 py-1.5 text-[10.5px] text-zinc-400 italic">
                      No active non-debuggable windows
                    </div>
                  ) : (
                    dumpsysProcs.map((proc) => {
                      const isSelectedPkg =
                        activePid == null && activePackage === proc.packageName;
                      const rssLabel = formatRssMb(proc.rssKb);

                      return (
                        <div key={`dumpsys-${proc.pid}-${proc.packageName}`}>
                          <div
                            onClick={() => onSelectDumpsysPackage(proc.packageName)}
                            className={`group px-2 py-1 mx-1 rounded-md flex items-start gap-1.5 cursor-pointer transition-colors ${
                              isSelectedPkg
                                ? "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                                : "hover:bg-zinc-100 dark:hover:bg-zinc-800/60 text-zinc-700 dark:text-zinc-300"
                            }`}
                            title={`Inspect ${proc.packageName} via dumpsys`}
                          >
                            <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-sky-500/80 shrink-0" />
                            <div className="flex-1 min-w-0">
                              <div className="font-mono text-[10.5px] font-medium truncate leading-tight">
                                {proc.packageName}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1 text-[9.5px] font-mono text-zinc-400">
                                {proc.pid > 0 && (
                                  <span className="tabular-nums">PID {proc.pid}</span>
                                )}
                                {rssLabel && (
                                  <span className="tabular-nums">· {rssLabel}</span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onKillPackage(proc.packageName);
                              }}
                              className="hidden group-hover:flex h-5 w-5 rounded hover:bg-rose-500/15 text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 items-center justify-center cursor-pointer shrink-0"
                              title={`Force Stop ${proc.packageName}`}
                            >
                              <XCircle className="w-3 h-3" />
                            </button>
                          </div>

                          {proc.windows.length > 0 && (
                            <div className="ml-5 mr-1.5 mt-0.5 mb-1 pl-2 border-l border-zinc-200 dark:border-zinc-800 space-y-0.5">
                              {proc.windows.map((win) => (
                                <button
                                  key={win}
                                  type="button"
                                  onClick={() =>
                                    onSelectDumpsysPackage(proc.packageName)
                                  }
                                  className="w-full px-1.5 py-0.5 rounded text-left flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer"
                                  title={win}
                                >
                                  <AppWindow className="w-2.5 h-2.5 shrink-0 text-sky-500/70" />
                                  <span className="font-mono text-[9.5px] truncate">
                                    {formatWindowLabel(win, proc.packageName)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
