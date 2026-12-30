import React, { useEffect, useMemo, useRef, useState } from "react";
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
  MemoryStick,
  Minimize2,
  MonitorSmartphone,
  Package,
  Pencil,
  RefreshCw,
  Save,
  ScrollText,
  Search,
  SlidersHorizontal,
  Smartphone,
  Square,
  Terminal,
  Trash2,
  Wifi,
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
import { ProfilerView } from "./ProfilerView";
import {
  DockEmptyState,
  PopoverButton,
  useDockSerial,
} from "./ui/DockPrimitives";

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
  const devices = useExplorerStore((s) => s.devices);
  const setDockSerial = useExplorerStore((s) => s.setDockSerial);
  const serial = useDockSerial();

  const [resizing, setResizing] = useState(false);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const resizeRafRef = useRef<number | null>(null);

  const onlineDevices = useMemo(
    () => devices.filter((d) => d.state === "device"),
    [devices]
  );
  const activeDevice = useMemo(
    () => onlineDevices.find((d) => d.serial === serial),
    [onlineDevices, serial]
  );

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

      {/* Clean, Symmetric Dock Header with Shared Target Device Switcher */}
      <div className="h-10 shrink-0 flex items-center justify-between gap-2 px-3 border-b border-zinc-200 dark:border-zinc-800/90 bg-white dark:bg-[#111114] select-none">
        <div className="flex items-center gap-2 min-w-0">
          <ActiveIcon className="w-4 h-4 text-indigo-500 shrink-0" />
          <span className="text-xs font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
            {meta.label}
          </span>

          {onlineDevices.length > 1 ? (
            <div className="relative flex items-center shrink-0">
              {activeDevice?.isWifi ? (
                <Wifi className="w-3 h-3 text-indigo-500 absolute left-2 pointer-events-none" />
              ) : (
                <Smartphone className="w-3 h-3 text-indigo-500 absolute left-2 pointer-events-none" />
              )}
              <select
                value={serial}
                onChange={(e) => setDockSerial(e.target.value)}
                title="Target device for dock views"
                className="h-6 pl-6 pr-2 max-w-[140px] rounded-full text-[11px] font-medium bg-zinc-100 dark:bg-[#18181b] border border-zinc-200/90 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer truncate"
              >
                {onlineDevices.map((d) => (
                  <option key={d.serial} value={d.serial}>
                    {d.model || d.device || d.serial}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div
              title={
                activeDevice
                  ? `${activeDevice.model || activeDevice.device || activeDevice.serial} (${activeDevice.serial})`
                  : "No online Android device"
              }
              className={`h-6 px-2 rounded-full text-[11px] font-medium border flex items-center gap-1.5 max-w-[130px] shrink-0 ${
                activeDevice
                  ? "bg-zinc-100 dark:bg-[#18181b] border-zinc-200/90 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300"
                  : "bg-zinc-100/70 dark:bg-zinc-900/70 border-zinc-200/70 dark:border-zinc-800/70 text-zinc-400 dark:text-zinc-500"
              }`}
            >
              {activeDevice ? (
                activeDevice.isWifi ? (
                  <Wifi className="w-3 h-3 text-indigo-500 shrink-0" />
                ) : (
                  <Smartphone className="w-3 h-3 text-indigo-500 shrink-0" />
                )
              ) : (
                <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 shrink-0" />
              )}
              <span className="truncate">
                {activeDevice
                  ? activeDevice.model || activeDevice.device || activeDevice.serial
                  : "No device"}
              </span>
            </div>
          )}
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

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden @container/dock">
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
  const serial = useDockSerial();
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const navigateToSearchHit = useExplorerStore((s) => s.navigateToSearchHit);
  const addToast = useExplorerStore((s) => s.addToast);

  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  const activeTab = activePanel?.tabs.find(
    (t) => t.id === activePanel.activeTabId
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
      if (searchIdRef.current) {
        void api.stopDeviceSearch(searchIdRef.current).catch(() => {});
        searchIdRef.current = null;
      }
    };
  }, [addToast]);

  const handleStart = async (e?: React.FormEvent) => {
    e?.preventDefault();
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

  const activeFilterCount =
    (contentQuery.trim() ? 1 : 0) +
    (useRoot ? 1 : 0) +
    (rootPath.trim() && rootPath.trim() !== "/storage/emulated/0" ? 1 : 0);

  const inputClass =
    "w-full h-7 px-2.5 rounded-md text-xs bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500";

  return (
    <div className="h-full flex flex-col">
      {/* Compact Primary Search Bar + Collapsible Filters Popover */}
      <form
        onSubmit={handleStart}
        className="p-2.5 border-b border-zinc-200 dark:border-zinc-800/80 flex items-center gap-1.5"
      >
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            placeholder="Filename pattern (e.g. *.log)…"
            className={`${inputClass} pl-8`}
          />
        </div>

        <PopoverButton
          align="right"
          widthClass="w-72"
          title="Search filters (root path, content grep, su)"
          buttonClassName={`h-7 px-2 rounded-md text-[11px] font-medium border flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
            activeFilterCount > 0
              ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-600 dark:text-indigo-400"
              : "bg-white dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
          }`}
          trigger={() => (
            <>
              <SlidersHorizontal className="w-3 h-3" />
              <span className="hidden @[380px]/dock:inline">Filters</span>
              {activeFilterCount > 0 && (
                <span className="px-1 rounded-full text-[9px] font-semibold bg-indigo-500 text-white leading-tight">
                  {activeFilterCount}
                </span>
              )}
            </>
          )}
        >
          {(close) => (
            <div className="p-3 space-y-2.5">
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
                  Content grep (optional)
                </label>
                <input
                  type="text"
                  value={contentQuery}
                  onChange={(e) => setContentQuery(e.target.value)}
                  placeholder="Text inside files…"
                  className={inputClass}
                />
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-zinc-200/70 dark:border-zinc-800/70">
                <label className="flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={useRoot}
                    onChange={(e) => setUseRoot(e.target.checked)}
                    className="rounded border-zinc-300 dark:border-zinc-700 accent-indigo-600"
                  />
                  <span>Use Root (su)</span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    close();
                    void handleStart();
                  }}
                  className="h-6 px-2.5 rounded text-[11px] font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                >
                  Apply
                </button>
              </div>
            </div>
          )}
        </PopoverButton>

        {searching ? (
          <button
            type="button"
            onClick={handleStop}
            className="h-7 px-2.5 rounded-md text-xs font-medium bg-rose-600 hover:bg-rose-500 text-white flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="submit"
            disabled={!serial}
            className="h-7 px-2.5 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Search className="w-3 h-3" />
            <span>Search</span>
          </button>
        )}
      </form>

      {/* Results summary */}
      <div className="px-3 py-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center justify-between gap-2 border-b border-zinc-200/70 dark:border-zinc-800/70">
        <div className="flex items-center gap-2 min-w-0">
          <span className="tabular-nums shrink-0">{hits.length} results</span>
          <span className="font-mono text-[10px] text-zinc-400 truncate" title={rootPath || "/"}>
            in {rootPath || "/"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {searching && (
            <span className="flex items-center gap-1 text-indigo-500">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Searching…</span>
            </span>
          )}
          {hits.length > 0 && (
            <button
              type="button"
              onClick={() => setHits([])}
              className="p-1 rounded text-zinc-400 hover:text-rose-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
              title="Clear results"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Streaming Results */}
      <div
        ref={hitsScrollRef}
        className="flex-1 min-h-0 overflow-y-auto flex flex-col"
      >
        {hits.length === 0 && !searching ? (
          <DockEmptyState
            icon={<Search className="w-5 h-5" />}
            title={serial ? "Search Device Files" : "No Device Connected"}
            description={
              serial
                ? "Search by filename or content grep, then double-click any hit to jump straight to its folder."
                : "Connect an Android device via USB or Wireless ADB to search files."
            }
          />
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
  const serial = useDockSerial();

  const [subTab, setSubTab] = useState<"overview" | "profiler">("overview");
  const [info, setInfo] = useState<DashboardInfo | null>(() =>
    serial ? dashboardCache.get(serial) ?? null : null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSerialRef = useRef<string>(serial);

  const fetchDashboard = async (showSpinner = true, targetSerial = serial) => {
    if (!targetSerial) return;
    requestSerialRef.current = targetSerial;
    if (showSpinner) setLoading(true);
    setError(null);
    try {
      const res = await api.getDashboardInfo(targetSerial);
      dashboardCache.set(targetSerial, res);
      if (requestSerialRef.current !== targetSerial) return;
      setInfo(res);
    } catch (err) {
      if (requestSerialRef.current !== targetSerial) return;
      setError(String(err));
    } finally {
      if (requestSerialRef.current === targetSerial) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    requestSerialRef.current = serial;
    const cached = serial ? dashboardCache.get(serial) ?? null : null;
    if (cached) {
      setInfo(cached);
      void fetchDashboard(false, serial);
    } else {
      setInfo(null);
      void fetchDashboard(true, serial);
    }
  }, [serial]);

  const ramPct =
    info && info.ramTotalBytes > 0
      ? Math.min(100, (info.ramUsedBytes / info.ramTotalBytes) * 100)
      : 0;

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* 2-Tab Segmented Header: Overview | Profiler */}
      <div className="p-2.5 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#111114] shrink-0">
        <div className="grid grid-cols-2 gap-1 bg-zinc-200/60 dark:bg-zinc-900 p-0.5 rounded-md">
          {(
            [
              { id: "overview", label: "Overview" },
              { id: "profiler", label: "Profiler" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                subTab === t.id
                  ? "bg-white dark:bg-[#18181b] text-indigo-600 dark:text-indigo-400 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {subTab === "profiler" ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <ProfilerView />
        </div>
      ) : !serial ? (
        <DockEmptyState
          icon={<Activity className="w-5 h-5" />}
          title="No Device Connected"
          description="Connect an Android device to inspect live system, battery, memory, and storage metrics."
        />
      ) : (
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            System Telemetry
          </span>
          <button
            type="button"
            onClick={() => void fetchDashboard()}
            disabled={loading}
            className="h-6 px-2 rounded-md text-[11px] font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40"
            title={info ? `Refresh telemetry (${info.elapsedMs}ms)` : "Refresh telemetry"}
          >
            <RefreshCw
              className={`w-3 h-3 ${loading ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>
        </div>

        {error && (
          <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-xs text-rose-500">
            {error}
          </div>
        )}

        {loading && !info && (
          <div className="py-12 flex flex-col items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
            <span>Collecting device telemetry…</span>
          </div>
        )}

        {info && (
          <>
            {/* System Info Card */}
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
                <div className="flex items-center gap-1.5 font-semibold text-zinc-800 dark:text-zinc-100">
                  <MemoryStick className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Memory (RAM)</span>
                </div>
                <span className="tabular-nums text-[11px] text-zinc-500">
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

            {/* Unified Storage Partitions Card */}
            <div className="rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 p-3 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                <HardDrive className="w-3.5 h-3.5 text-blue-500" />
                <span>Storage Partitions</span>
              </div>
              <div className="space-y-3 divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
                {info.storage.map((part, idx) => (
                  <div
                    key={part.mount}
                    className={`space-y-1.5 ${idx > 0 ? "pt-2.5" : ""}`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-medium text-zinc-800 dark:text-zinc-100 truncate">
                        {part.mount}
                      </span>
                      <span className="tabular-nums text-[11px] font-medium text-zinc-500">
                        {part.usePercent}%
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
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
            </div>
          </>
        )}
      </div>
      )}
    </div>
  );
};

/* ---------------- PREVIEW VIEW ---------------- */
const PREVIEW_CACHE_MAX = 40;
const PREVIEW_PREFETCH_MAX_BYTES = 10 * 1024 * 1024;
const previewCache = new Map<string, FilePreviewResponse>();
const previewInflight = new Set<string>();

function previewCacheKey(serial: string, path: string, useRoot: boolean): string {
  return `${serial}|${path}|${useRoot ? "1" : "0"}`;
}

function getCachedPreview(key: string): FilePreviewResponse | undefined {
  const hit = previewCache.get(key);
  if (!hit) return undefined;
  previewCache.delete(key);
  previewCache.set(key, hit);
  return hit;
}

function setCachedPreview(key: string, value: FilePreviewResponse): void {
  if (previewCache.has(key)) {
    previewCache.delete(key);
  } else if (previewCache.size >= PREVIEW_CACHE_MAX) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey !== undefined) {
      previewCache.delete(oldestKey);
    }
  }
  previewCache.set(key, value);
}

function prefetchAdjacentPreviews(
  serial: string,
  currentPath: string,
  useRoot: boolean
): void {
  const { panels, activePanelId } = useExplorerStore.getState();
  const panel =
    panels.find((p) => p.id === activePanelId && p.serial === serial) ??
    panels.find((p) => p.serial === serial);
  if (!panel) return;
  const activeTab = panel.tabs.find((t) => t.id === panel.activeTabId);
  if (!activeTab) return;

  const files = activeTab.entries.filter((e) => !e.isDir);
  const idx = files.findIndex((e) => e.path === currentPath);
  if (idx === -1) return;

  const neighbors = [files[idx + 1], files[idx - 1]].filter(
    (entry): entry is NonNullable<typeof entry> =>
      Boolean(entry) && entry.size <= PREVIEW_PREFETCH_MAX_BYTES
  );

  for (const neighbor of neighbors) {
    const key = previewCacheKey(serial, neighbor.path, useRoot);
    if (previewCache.has(key) || previewInflight.has(key)) continue;
    previewInflight.add(key);
    void api
      .previewFile(serial, neighbor.path, useRoot)
      .then((res) => {
        setCachedPreview(key, res);
      })
      .catch(() => {
        // Silent background prefetch failure
      })
      .finally(() => {
        previewInflight.delete(key);
      });
  }
}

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
      setLoading(false);
      setError(null);
      setEditing(false);
      setDraft("");
      return;
    }
    const key = previewCacheKey(
      previewTarget.serial,
      previewTarget.path,
      previewTarget.useRoot
    );
    const cached = getCachedPreview(key);
    setError(null);
    setEditing(false);

    if (cached) {
      setData(cached);
      setDraft(cached.content);
      setLoading(false);
      if (previewTarget.editMode && cached.kind === "text" && !cached.truncated) {
        setEditing(true);
      }
      prefetchAdjacentPreviews(
        previewTarget.serial,
        previewTarget.path,
        previewTarget.useRoot
      );
      return;
    }

    let cancelled = false;
    setLoading(true);
    api
      .previewFile(previewTarget.serial, previewTarget.path, previewTarget.useRoot)
      .then((res) => {
        setCachedPreview(key, res);
        if (!cancelled) {
          setData(res);
          setDraft(res.content);
          if (previewTarget.editMode && res.kind === "text" && !res.truncated) {
            setEditing(true);
          }
          prefetchAdjacentPreviews(
            previewTarget.serial,
            previewTarget.path,
            previewTarget.useRoot
          );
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
      <DockEmptyState
        icon={<FileText className="w-5 h-5" />}
        title="No File Selected"
        description="Select a file and press Space or choose Quick Preview to inspect or edit it inline."
      />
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
      const updatedData: FilePreviewResponse = {
        ...data,
        content: draft,
        size: new TextEncoder().encode(draft).length,
        truncated: false,
      };
      setCachedPreview(
        previewCacheKey(
          previewTarget.serial,
          previewTarget.path,
          previewTarget.useRoot
        ),
        updatedData
      );
      setData(updatedData);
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

  const subtleBtn =
    "h-7 px-2 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 shrink-0";

  return (
    <div className="h-full flex flex-col">
      {/* Clean Single-Row Preview Header */}
      <div className="h-10 shrink-0 px-3 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#111114] flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-1.5" title={previewTarget.path}>
          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            {previewTarget.name}
          </span>
          {isDirty && (
            <span
              className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0"
              title="Unsaved changes"
            >
              modified
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {editing ? (
            <>
              <button
                type="button"
                disabled={saving || !isDirty}
                onClick={() => void handleSave()}
                className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white flex items-center gap-1 cursor-pointer shrink-0"
                title="Save changes to device"
              >
                {saving ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Save className="w-3 h-3" />
                )}
                <span>{saving ? "Saving…" : "Save"}</span>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setDraft(data?.content ?? "");
                  setEditing(false);
                }}
                className={subtleBtn}
                title="Cancel editing"
              >
                <span>Cancel</span>
              </button>
            </>
          ) : (
            <>
              {!loading && data?.kind === "text" && (
                <button
                  type="button"
                  disabled={data.truncated}
                  onClick={() => {
                    if (data.truncated) return;
                    setDraft(data.content);
                    setEditing(true);
                  }}
                  className={subtleBtn}
                  title={
                    data.truncated
                      ? "Files over 512 KB cannot be edited inline — use Open on PC"
                      : "Edit file inline and save back to device"
                  }
                >
                  <Pencil className="w-3 h-3 text-indigo-500" />
                  <span className="hidden @[380px]/dock:inline">Edit</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  void openFileOnHost(
                    previewTarget.serial,
                    previewTarget.path,
                    previewTarget.useRoot
                  )
                }
                className={subtleBtn}
                title="Open file on PC"
              >
                <ExternalLink className="w-3 h-3" />
                <span className="hidden @[460px]/dock:inline">Open on PC</span>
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
                className={subtleBtn}
                title="Save copy to PC"
              >
                <Download className="w-3 h-3" />
                <span className="hidden @[460px]/dock:inline">Save to PC</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-3 flex flex-col">
        {loading && (
          <div className="py-12 flex flex-col items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
            <span>Loading preview…</span>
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
              <span className="truncate font-mono text-[10px]" title={previewTarget.path}>
                {previewTarget.path}
              </span>
              <span className="shrink-0 ml-2">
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
