import React, { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  BatteryCharging,
  Cpu,
  Download,
  ExternalLink,
  File,
  FileText,
  Folder,
  HardDrive,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  MonitorSmartphone,
  Package,
  Pencil,
  RefreshCw,
  Save,
  ScrollText,
  Search,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatBytes } from "../lib/format";
import {
  type RightDockMode,
  useExplorerStore,
} from "../store/useExplorerStore";
import type {
  DashboardInfo,
  FilePreviewResponse,
  SearchHitEvent,
} from "../types";
import {
  AppsDockView,
  LogcatDockView,
  ShellDockView,
  ToolsDockView,
} from "./DevToolsDockViews";
import { LayoutInspectorView } from "./LayoutInspectorView";
import { MirrorView } from "./MirrorView";

const DOCK_META: Record<
  Exclude<RightDockMode, null>,
  { label: string; icon: React.FC<{ className?: string }> }
> = {
  mirror: { label: "Live Mirror", icon: MonitorSmartphone },
  layout: { label: "Layout Inspector", icon: Layers },
  apps: { label: "Package Manager", icon: Package },
  logcat: { label: "Logcat Stream", icon: ScrollText },
  shell: { label: "ADB Shell", icon: Terminal },
  search: { label: "Device Search", icon: Search },
  dashboard: { label: "Device Dashboard", icon: Activity },
  tools: { label: "Device Tools", icon: Wrench },
  preview: { label: "Quick Preview", icon: FileText },
};

export const RightDock: React.FC = () => {
  const rightDock = useExplorerStore((s) => s.rightDock);
  const dockWidth = useExplorerStore((s) => s.dockWidth);
  const dockFullWidth = useExplorerStore((s) => s.dockFullWidth);
  const setRightDock = useExplorerStore((s) => s.setRightDock);
  const setDockWidth = useExplorerStore((s) => s.setDockWidth);
  const setDockFullWidth = useExplorerStore((s) => s.setDockFullWidth);
  const [resizing, setResizing] = useState(false);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const resizeRafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resizeRafRef.current !== null) {
        cancelAnimationFrame(resizeRafRef.current);
      }
    };
  }, []);

  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = dockWidth;
    let latestWidth = startWidth;
    setResizing(true);
    setLiveWidth(startWidth);

    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      latestWidth = Math.max(320, Math.min(1200, Math.round(startWidth + delta)));
      if (resizeRafRef.current === null) {
        resizeRafRef.current = requestAnimationFrame(() => {
          resizeRafRef.current = null;
          setLiveWidth(latestWidth);
        });
      }
    };
    const onUp = () => {
      if (resizeRafRef.current !== null) {
        cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
      setResizing(false);
      setLiveWidth(null);
      setDockWidth(latestWidth);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  if (!rightDock) return null;

  const meta = DOCK_META[rightDock];
  const ActiveIcon = meta.icon;
  const displayedWidth = liveWidth ?? dockWidth;

  return (
    <aside
      style={dockFullWidth ? undefined : { width: `${displayedWidth}px` }}
      className={`relative ${
        dockFullWidth ? "flex-1 min-w-0" : "shrink-0"
      } h-full flex flex-col bg-zinc-50 dark:bg-[#111114] border-l border-zinc-200 dark:border-zinc-800/90 overflow-hidden`}
    >
      {/* Drag-to-Resize Handle */}
      {!dockFullWidth && (
        <div
          onMouseDown={handleResizeStart}
          title="Drag to resize panel"
          className={`absolute left-0 top-0 bottom-0 w-1.5 -ml-0.5 z-30 cursor-col-resize transition-colors ${
            resizing ? "bg-indigo-500" : "hover:bg-indigo-500/60"
          }`}
        />
      )}

      {/* Clean, Symmetric Dock Header */}
      <div className="h-10 shrink-0 flex items-center justify-between gap-2 px-3 border-b border-zinc-200 dark:border-zinc-800/90 bg-white dark:bg-[#111114] select-none">
        <div className="flex items-center gap-2 min-w-0">
          <ActiveIcon className="w-4 h-4 text-indigo-500 shrink-0" />
          <span className="text-xs font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
            {meta.label}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setDockFullWidth(!dockFullWidth)}
            className={`p-1 rounded-md transition-colors cursor-pointer ${
              dockFullWidth
                ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                : "text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
            }`}
            title={dockFullWidth ? "Exit full workspace" : "Expand to full workspace"}
          >
            {dockFullWidth ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setDockFullWidth(false);
              setRightDock(null);
            }}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
            title="Close panel"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {rightDock === "mirror" && <MirrorView />}
        {rightDock === "layout" && <LayoutInspectorView />}
        {rightDock === "search" && <SearchDockView />}
        {rightDock === "dashboard" && <DashboardDockView />}
        {rightDock === "preview" && <PreviewDockView />}
        {rightDock === "shell" && <ShellDockView />}
        {rightDock === "logcat" && <LogcatDockView />}
        {rightDock === "apps" && <AppsDockView />}
        {rightDock === "tools" && <ToolsDockView />}
      </div>
    </aside>
  );
};

/* ---------------- SEARCH VIEW ---------------- */
const SearchDockView: React.FC = () => {
  const devices = useExplorerStore((s) => s.devices);
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const navigateToSearchHit = useExplorerStore((s) => s.navigateToSearchHit);
  const addToast = useExplorerStore((s) => s.addToast);

  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  const activeTab = activePanel?.tabs.find(
    (t) => t.id === activePanel.activeTabId
  );

  const onlineDevices = devices.filter((d) => d.state === "device");
  const [serial, setSerial] = useState<string>(
    activePanel?.serial || onlineDevices[0]?.serial || ""
  );
  const [rootPath, setRootPath] = useState<string>(
    activeTab?.path || "/storage/emulated/0"
  );
  const [nameQuery, setNameQuery] = useState("");
  const [contentQuery, setContentQuery] = useState("");
  const [useRoot, setUseRoot] = useState(activePanel?.useRoot ?? false);
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<SearchHitEvent[]>([]);
  const searchIdRef = useRef<string | null>(null);
  const hitsScrollRef = useRef<HTMLDivElement>(null);

  const hitsVirtualizer = useVirtualizer({
    count: hits.length,
    getScrollElement: () => hitsScrollRef.current,
    estimateSize: () => 46,
    overscan: 12,
  });

  useEffect(() => {
    if (!serial && onlineDevices.length > 0) {
      setSerial(onlineDevices[0].serial);
    }
  }, [onlineDevices, serial]);

  const pendingEventsRef = useRef<Map<string, SearchHitEvent[]>>(new Map());

  const applySearchEvent = (ev: SearchHitEvent) => {
    if (ev.done) {
      setSearching(false);
      if (ev.error) addToast("error", `Search error: ${ev.error}`);
      return;
    }
    setHits((prev) => (prev.length >= 2000 ? prev : [...prev, ev]));
  };

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    api
      .onSearchHit((ev) => {
        if (!searchIdRef.current) {
          const list = pendingEventsRef.current.get(ev.searchId) ?? [];
          list.push(ev);
          pendingEventsRef.current.set(ev.searchId, list);
          return;
        }
        if (ev.searchId !== searchIdRef.current) return;
        applySearchEvent(ev);
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, [addToast]);

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serial) {
      addToast("error", "Select a connected device first");
      return;
    }
    if (!nameQuery.trim() && !contentQuery.trim()) {
      addToast("info", "Enter a filename or content query");
      return;
    }
    if (searchIdRef.current && searching) {
      await api.stopDeviceSearch(searchIdRef.current).catch(() => {});
    }
    searchIdRef.current = null;
    pendingEventsRef.current.clear();
    setHits([]);
    setSearching(true);
    try {
      const id = await api.startDeviceSearch(
        serial,
        rootPath.trim() || "/",
        nameQuery.trim(),
        contentQuery.trim(),
        useRoot
      );
      searchIdRef.current = id;
      const buffered = pendingEventsRef.current.get(id);
      if (buffered) {
        pendingEventsRef.current.delete(id);
        for (const ev of buffered) {
          applySearchEvent(ev);
        }
      }
    } catch (err) {
      setSearching(false);
      addToast("error", `Search failed: ${String(err)}`);
    }
  };

  const handleStop = async () => {
    if (searchIdRef.current) {
      await api.stopDeviceSearch(searchIdRef.current).catch(() => {});
    }
    setSearching(false);
  };

  const inputClass =
    "w-full h-8 px-2.5 rounded-md text-xs bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500";

  return (
    <div className="h-full flex flex-col">
      <form
        onSubmit={handleStart}
        className="p-3 space-y-2.5 border-b border-zinc-200 dark:border-zinc-800/80"
      >
        <div>
          <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1">
            Device
          </label>
          <select
            value={serial}
            onChange={(e) => setSerial(e.target.value)}
            className={inputClass}
          >
            {onlineDevices.length === 0 && (
              <option value="">No online devices</option>
            )}
            {onlineDevices.map((d) => (
              <option key={d.serial} value={d.serial}>
                {d.model || d.device || d.serial} ({d.serial})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1">
            Root Path
          </label>
          <input
            type="text"
            value={rootPath}
            onChange={(e) => setRootPath(e.target.value)}
            placeholder="/storage/emulated/0"
            className={`${inputClass} font-mono`}
          />
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1">
            Filename pattern
          </label>
          <input
            type="text"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            placeholder="e.g. *.log or config"
            className={inputClass}
          />
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1">
            Content grep (optional)
          </label>
          <input
            type="text"
            value={contentQuery}
            onChange={(e) => setContentQuery(e.target.value)}
            placeholder="Text inside files..."
            className={inputClass}
          />
        </div>

        <div className="flex items-center justify-between pt-1">
          <label className="flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={useRoot}
              onChange={(e) => setUseRoot(e.target.checked)}
              className="rounded border-zinc-300 dark:border-zinc-700 accent-indigo-600"
            />
            <span>Use Root</span>
          </label>

          <div className="flex items-center gap-1.5">
            {searching ? (
              <button
                type="button"
                onClick={handleStop}
                className="h-7 px-2.5 rounded-md text-xs font-medium bg-rose-500/15 text-rose-500 hover:bg-rose-500/25 flex items-center gap-1 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                className="h-7 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white flex items-center gap-1.5 cursor-pointer"
              >
                <Search className="w-3 h-3" />
                <span>Search</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setHits([])}
              className="h-7 px-2 rounded-md text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
              title="Clear results"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </form>

      {/* Results summary */}
      <div className="px-3 py-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center justify-between border-b border-zinc-200/70 dark:border-zinc-800/70">
        <span className="tabular-nums">{hits.length} results</span>
        {searching && (
          <span className="flex items-center gap-1 text-indigo-500">
            <Loader2 className="w-3 h-3 animate-spin" />
            Searching...
          </span>
        )}
      </div>

      {/* Streaming Results */}
      <div
        ref={hitsScrollRef}
        className="flex-1 min-h-0 overflow-y-auto"
      >
        {hits.length === 0 && !searching ? (
          <div className="p-8 text-center text-xs text-zinc-400 dark:text-zinc-500">
            Double-click any search hit to jump straight to its folder.
          </div>
        ) : (
          <div
            style={{
              height: `${hitsVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {hitsVirtualizer.getVirtualItems().map((vRow) => {
              const hit = hits[vRow.index];
              if (!hit) return null;
              return (
                <div
                  key={`${hit.path}-${vRow.index}`}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  onDoubleClick={() =>
                    navigateToSearchHit(serial, hit.path, hit.isDir)
                  }
                  className="px-3 py-2 border-b border-zinc-200/50 dark:border-zinc-800/50 hover:bg-indigo-500/10 cursor-pointer transition-colors"
                  title={hit.path}
                >
                  <div className="flex items-center gap-1.5">
                    {hit.isDir ? (
                      <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    ) : (
                      <File className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    )}
                    <span className="text-xs font-medium text-zinc-800 dark:text-zinc-100 truncate">
                      {hit.name}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono truncate mt-0.5 pl-5">
                    {hit.path}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

/* ---------------- DASHBOARD VIEW ---------------- */
const dashboardCache = new Map<string, DashboardInfo>();

const DashboardDockView: React.FC = () => {
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const devices = useExplorerStore((s) => s.devices);
  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  const serial =
    activePanel?.serial ||
    devices.find((d) => d.state === "device")?.serial ||
    "";

  const [info, setInfo] = useState<DashboardInfo | null>(() =>
    serial ? dashboardCache.get(serial) ?? null : null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchDashboard = async (showSpinner = true) => {
    if (!serial) return;
    if (showSpinner) setLoading(true);
    setError(null);
    try {
      const res = await api.getDashboardInfo(serial);
      dashboardCache.set(serial, res);
      setInfo(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const cached = serial ? dashboardCache.get(serial) ?? null : null;
    if (cached) {
      setInfo(cached);
      void fetchDashboard(false);
    } else {
      setInfo(null);
      void fetchDashboard(true);
    }
  }, [serial]);

  if (!serial) {
    return (
      <div className="p-8 text-center text-xs text-zinc-500">
        Connect an Android device to inspect system metrics.
      </div>
    );
  }

  const ramPct =
    info && info.ramTotalBytes > 0
      ? Math.min(100, (info.ramUsedBytes / info.ramTotalBytes) * 100)
      : 0;

  return (
    <div className="h-full flex flex-col">
      <div className="px-3 py-2 flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800/80">
        <span className="text-[11px] font-mono text-zinc-500 truncate">
          {serial}
        </span>
        <div className="flex items-center gap-2">
          {info && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 tabular-nums">
              {info.elapsedMs}ms
            </span>
          )}
          <button
            type="button"
            onClick={() => void fetchDashboard()}
            disabled={loading}
            className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
            title="Refresh telemetry"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {error && (
          <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-xs text-rose-500">
            {error}
          </div>
        )}

        {loading && !info && (
          <div className="py-12 flex flex-col items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
            <span>Collecting device telemetry...</span>
          </div>
        )}

        {info && (
          <>
            {/* System Info Grid */}
            <div className="rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100 mb-2">
                <Cpu className="w-3.5 h-3.5 text-indigo-500" />
                <span>System</span>
              </div>
              <div className="grid grid-cols-2 gap-y-2 gap-x-3 text-[11px]">
                <div>
                  <div className="text-zinc-400">Model</div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-100 truncate">
                    {info.model || "—"}
                  </div>
                </div>
                <div>
                  <div className="text-zinc-400">Device</div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-100 truncate">
                    {info.device || "—"}
                  </div>
                </div>
                <div>
                  <div className="text-zinc-400">Android / API</div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-100">
                    {info.androidVersion} (API {info.apiLevel})
                  </div>
                </div>
                <div>
                  <div className="text-zinc-400">ABI</div>
                  <div className="font-mono text-zinc-800 dark:text-zinc-100">
                    {info.abi || "—"}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-zinc-400">Security Patch</div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-100">
                    {info.securityPatch || "—"}
                  </div>
                </div>
              </div>
            </div>

            {/* Battery Card */}
            <div className="rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                  <BatteryCharging className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Battery</span>
                </div>
                <span className="text-xs font-semibold tabular-nums text-zinc-800 dark:text-zinc-100">
                  {info.batteryLevel}%
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                <div
                  className={`h-full rounded-full ${
                    info.batteryLevel < 20
                      ? "bg-rose-500"
                      : info.batteryLevel < 50
                      ? "bg-amber-500"
                      : "bg-emerald-500"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, info.batteryLevel))}%` }}
                />
              </div>
              <div className="grid grid-cols-3 gap-2 text-[11px] pt-0.5">
                <div>
                  <div className="text-zinc-400">Temp</div>
                  <div className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                    {info.batteryTempC.toFixed(1)}°C
                  </div>
                </div>
                <div>
                  <div className="text-zinc-400">Health</div>
                  <div className="font-medium text-zinc-700 dark:text-zinc-200 truncate">
                    {info.batteryHealth}
                  </div>
                </div>
                <div>
                  <div className="text-zinc-400">Tech</div>
                  <div className="font-medium text-zinc-700 dark:text-zinc-200 truncate">
                    {info.batteryTech}
                  </div>
                </div>
              </div>
            </div>

            {/* RAM Card */}
            <div className="rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-800 dark:text-zinc-100">
                  Memory (RAM)
                </span>
                <span className="tabular-nums text-zinc-500">
                  {formatBytes(info.ramUsedBytes)} / {formatBytes(info.ramTotalBytes)}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-indigo-500"
                  style={{ width: `${ramPct}%` }}
                />
              </div>
              <div className="text-[11px] text-zinc-500 tabular-nums">
                Available: {formatBytes(info.ramAvailableBytes)}
              </div>
            </div>

            {/* Storage Partitions */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-300 px-0.5">
                <HardDrive className="w-3.5 h-3.5 text-blue-500" />
                <span>Storage Partitions</span>
              </div>
              {info.storage.map((part) => (
                <div
                  key={part.mount}
                  className="rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono font-medium text-zinc-800 dark:text-zinc-100 truncate">
                      {part.mount}
                    </span>
                    <span className="tabular-nums text-[11px] font-medium text-zinc-500">
                      {part.usePercent}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        part.usePercent > 90
                          ? "bg-rose-500"
                          : part.usePercent > 75
                          ? "bg-amber-500"
                          : "bg-blue-500"
                      }`}
                      style={{ width: `${Math.min(100, part.usePercent)}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-zinc-500 tabular-nums">
                    <span>{formatBytes(part.usedBytes)} used</span>
                    <span>{formatBytes(part.freeBytes)} free</span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

/* ---------------- PREVIEW VIEW ---------------- */
const PreviewDockView: React.FC = () => {
  const previewTarget = useExplorerStore((s) => s.previewTarget);
  const openFileOnHost = useExplorerStore((s) => s.openFileOnHost);
  const downloadSelection = useExplorerStore((s) => s.downloadSelection);
  const refreshSerialPath = useExplorerStore((s) => s.refreshSerialPath);
  const addToast = useExplorerStore((s) => s.addToast);
  const panels = useExplorerStore((s) => s.panels);

  const [data, setData] = useState<FilePreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!previewTarget) {
      setData(null);
      setEditing(false);
      setDraft("");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEditing(false);
    api
      .previewFile(previewTarget.serial, previewTarget.path, previewTarget.useRoot)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setDraft(res.content);
          if (previewTarget.editMode && res.kind === "text") {
            setEditing(true);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewTarget]);

  if (!previewTarget) {
    return (
      <div className="p-8 text-center text-xs text-zinc-500">
        Select a file and press <kbd className="px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 font-mono">Space</kbd> or choose Quick Preview.
      </div>
    );
  }

  const targetPanel = panels.find((p) => p.serial === previewTarget.serial);
  const isDirty = editing && data !== null && draft !== data.content;

  const handleSave = async () => {
    if (!previewTarget || !data) return;
    setSaving(true);
    try {
      await api.writeTextFile(
        previewTarget.serial,
        previewTarget.path,
        draft,
        previewTarget.useRoot
      );
      setData({
        ...data,
        content: draft,
        size: new TextEncoder().encode(draft).length,
        truncated: false,
      });
      setEditing(false);
      addToast("success", `Saved ${previewTarget.name} to device`);
      const lastSlash = previewTarget.path.lastIndexOf("/");
      const parentDir = lastSlash <= 0 ? "/" : previewTarget.path.slice(0, lastSlash);
      refreshSerialPath(previewTarget.serial, parentDir);
    } catch (err) {
      addToast("error", `Save failed: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="p-3 border-b border-zinc-200 dark:border-zinc-800/80 space-y-2">
        <div className="min-w-0 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate flex items-center gap-1.5">
              <span className="truncate">{previewTarget.name}</span>
              {isDirty && (
                <span
                  className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0"
                  title="Unsaved changes"
                >
                  modified
                </span>
              )}
            </div>
            <div className="text-[11px] font-mono text-zinc-500 truncate">
              {previewTarget.path}
            </div>
          </div>
          {!loading && data?.kind === "text" && !editing && (
            <button
              type="button"
              onClick={() => {
                setDraft(data.content);
                setEditing(true);
              }}
              className="h-7 px-2.5 rounded-md text-xs font-medium bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/25 flex items-center gap-1 cursor-pointer shrink-0"
              title="Edit file inline and save back to device"
            >
              <Pencil className="w-3 h-3" />
              <span>Edit</span>
            </button>
          )}
        </div>

        {editing ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={saving || !isDirty}
              onClick={() => void handleSave()}
              className="flex-1 h-7 px-2 rounded-md text-xs font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {saving ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Save className="w-3 h-3" />
              )}
              <span>{saving ? "Saving..." : "Save to Device"}</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setDraft(data?.content ?? "");
                setEditing(false);
              }}
              className="h-7 px-3 rounded-md text-xs font-medium bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-100 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                void openFileOnHost(
                  previewTarget.serial,
                  previewTarget.path,
                  previewTarget.useRoot
                )
              }
              className="flex-1 h-7 px-2 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>Open on PC</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void downloadSelection(
                  targetPanel?.id,
                  targetPanel?.activeTabId,
                  [previewTarget.path]
                )
              }
              className="flex-1 h-7 px-2 rounded-md text-xs font-medium bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-100 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              <span>Save to PC</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-3 flex flex-col">
        {loading && (
          <div className="py-12 flex flex-col items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
            <span>Loading preview...</span>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-xs text-rose-500">
            {error}
          </div>
        )}

        {!loading && data && data.kind === "image" && (
          <div className="space-y-2">
            <div className="rounded-lg overflow-hidden bg-zinc-200/60 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center p-2">
              <img
                src={`data:${data.mime};base64,${data.content}`}
                alt={previewTarget.name}
                className="max-w-full max-h-[420px] object-contain rounded"
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-zinc-500 tabular-nums">
              <span className="flex items-center gap-1">
                <ImageIcon className="w-3 h-3" />
                {data.mime}
              </span>
              <span>{formatBytes(data.size)}</span>
            </div>
          </div>
        )}

        {!loading && data && data.kind === "text" && (
          <div className="flex-1 min-h-0 flex flex-col space-y-2">
            <div className="flex items-center justify-between text-[11px] text-zinc-500 tabular-nums shrink-0">
              <span>{data.mime}</span>
              <span>
                {editing ? `${draft.length} chars` : formatBytes(data.size)}
                {data.truncated && !editing ? " (truncated)" : ""}
              </span>
            </div>
            {editing ? (
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                spellCheck={false}
                className="flex-1 min-h-[260px] w-full p-2.5 rounded-lg bg-white dark:bg-[#09090b] border border-indigo-500/50 text-[11px] font-mono text-zinc-900 dark:text-zinc-100 leading-relaxed resize-none focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            ) : (
              <pre className="p-2.5 rounded-lg bg-white dark:bg-[#09090b] border border-zinc-200 dark:border-zinc-800 text-[11px] font-mono text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap break-all leading-relaxed">
                {data.content}
              </pre>
            )}
          </div>
        )}

        {!loading && data && data.kind === "binary" && (
          <div className="space-y-2">
            <div className="rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-3 flex items-center gap-3">
              <File className="w-6 h-6 text-zinc-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-medium text-zinc-800 dark:text-zinc-100">
                  Binary File
                </div>
                <div className="text-[11px] text-zinc-500 tabular-nums">
                  {data.mime} • {formatBytes(data.size)}
                  {data.truncated ? " (hex truncated)" : ""}
                </div>
              </div>
            </div>
            {data.content && (
              <pre className="p-2.5 rounded-lg bg-white dark:bg-[#09090b] border border-zinc-200 dark:border-zinc-800 text-[10px] font-mono text-zinc-700 dark:text-zinc-300 overflow-x-auto leading-relaxed">
                {data.content}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
