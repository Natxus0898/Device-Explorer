import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Columns2,
  Command,
  Loader2,
  Moon,
  PackagePlus,
  RefreshCw,
  Search,
  Smartphone,
  Sun,
} from "lucide-react";
import { useExplorerStore } from "../store/useExplorerStore";

export const TopBar: React.FC = () => {
  const devices = useExplorerStore((s) => s.devices);
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const tasks = useExplorerStore((s) => s.tasks);
  const settings = useExplorerStore((s) => s.settings);
  const wirelessStatuses = useExplorerStore((s) => s.wirelessStatuses);

  const setDeviceChooserOpen = useExplorerStore((s) => s.setDeviceChooserOpen);
  const setCommandPaletteOpen = useExplorerStore((s) => s.setCommandPaletteOpen);
  const setAboutModalOpen = useExplorerStore((s) => s.setAboutModalOpen);
  const installApkFlow = useExplorerStore((s) => s.installApkFlow);
  const refreshDevices = useExplorerStore((s) => s.refreshDevices);
  const updateSettings = useExplorerStore((s) => s.updateSettings);

  const [apkMenuOpen, setApkMenuOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const apkMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!apkMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (apkMenuRef.current && !apkMenuRef.current.contains(e.target as Node)) {
        setApkMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [apkMenuOpen]);

  const onlineDevices = devices.filter((d) => d.state === "device");
  const reconnecting = Object.values(wirelessStatuses).find(
    (st) => st.state === "reconnecting"
  );
  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  const activeDevice = activePanel
    ? devices.find((d) => d.serial === activePanel.serial)
    : undefined;
  const activeDeviceLabel =
    activeDevice?.model ||
    activeDevice?.device ||
    (onlineDevices.length > 0
      ? `${onlineDevices.length} device${onlineDevices.length === 1 ? "" : "s"}`
      : "0 devices");

  const taskList = Object.values(tasks);
  const runningTaskCount = taskList.filter((t) => t.status === "running").length;

  const handleRefreshDevices = async () => {
    setRefreshing(true);
    await refreshDevices();
    window.setTimeout(() => setRefreshing(false), 350);
  };

  const btnBase =
    "inline-flex items-center gap-1.5 h-7 px-2 rounded-md text-xs font-medium transition-colors select-none cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed";
  const btnGhost =
    "text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-zinc-950 dark:hover:text-zinc-50";

  return (
    <header className="h-10 shrink-0 grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-2.5 bg-white dark:bg-[#111114] border-b border-zinc-200 dark:border-zinc-800/90 select-none z-30">
      {/* Left: Brand, Unified Device Switcher Pill & Subtle Split Panel */}
      <div className="flex items-center gap-1.5 min-w-0">
        <button
          type="button"
          onClick={() => setAboutModalOpen(true)}
          className="flex items-center gap-1.5 pr-2 mr-0.5 border-r border-zinc-200 dark:border-zinc-800 hover:opacity-85 transition-opacity cursor-pointer shrink-0"
          title="About Device Explorer — crafted by Natxus0898"
        >
          <div className="w-5 h-5 rounded-md bg-gradient-to-br from-indigo-500 to-blue-600 flex items-center justify-center shadow-xs shadow-indigo-500/25">
            <Smartphone className="w-3 h-3 text-white" />
          </div>
          <span className="text-[12.5px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 whitespace-nowrap hidden sm:inline">
            Device Explorer
          </span>
        </button>

        {/* Unified Device Switcher Pill */}
        <div className="flex items-center rounded-full bg-zinc-100/90 dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 pl-2.5 pr-1 h-7 gap-1 min-w-0 max-w-[220px]">
          <button
            type="button"
            onClick={() => setDeviceChooserOpen(true)}
            className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer min-w-0"
            title={
              reconnecting
                ? `Reconnecting ${reconnecting.addr} (attempt ${reconnecting.attempt})...`
                : activeDevice
                ? `${activeDeviceLabel} (${activeDevice.serial}) — ${onlineDevices.length} online`
                : "View connected ADB devices"
            }
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                reconnecting
                  ? "bg-amber-500 animate-pulse shadow-[0_0_6px_rgba(245,158,11,0.65)]"
                  : onlineDevices.length > 0
                  ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.6)]"
                  : "bg-zinc-400 dark:bg-zinc-600"
              }`}
            />
            <span className="truncate">{activeDeviceLabel}</span>
            {activeDevice && onlineDevices.length > 1 && (
              <span className="text-[10px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500 shrink-0">
                +{onlineDevices.length - 1}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={handleRefreshDevices}
            className="w-5 h-5 rounded-full flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
            title="Refresh ADB devices"
          >
            <RefreshCw
              className={`w-3 h-3 ${refreshing ? "animate-spin" : ""}`}
            />
          </button>
        </div>

        {/* Subtle icon-only Split Panel button */}
        <button
          type="button"
          onClick={() => setDeviceChooserOpen(true)}
          className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer shrink-0 ${btnGhost}`}
          title="Open device in split panel"
        >
          <Columns2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Center: Symmetric Command Palette Trigger */}
      <button
        type="button"
        onClick={() => setCommandPaletteOpen(true)}
        className="h-7 w-60 md:w-80 px-2.5 rounded-lg bg-zinc-100/80 dark:bg-[#18181b] border border-zinc-200/80 dark:border-zinc-800 hover:border-indigo-500/40 text-xs text-zinc-500 dark:text-zinc-400 flex items-center justify-between gap-2 transition-colors cursor-pointer"
        title="Open Command Palette (Ctrl+K)"
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="w-3.5 h-3.5 opacity-70 shrink-0" />
          <span className="truncate">Jump to tool or command...</span>
        </span>
        <kbd className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-700 text-[10px] font-mono text-zinc-500 shrink-0">
          <Command className="w-2.5 h-2.5" />K
        </kbd>
      </button>

      {/* Right: Install APK/XAPK, Active Tasks Pill & Theme Toggle */}
      <div className="flex items-center justify-end gap-1.5 shrink-0">
        {/* Install APK/XAPK dropdown */}
        <div className="relative" ref={apkMenuRef}>
          <button
            type="button"
            disabled={onlineDevices.length === 0}
            onClick={() => setApkMenuOpen((v) => !v)}
            className={`${btnBase} ${
              apkMenuOpen
                ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                : btnGhost
            }`}
            title="Install APK or XAPK bundle"
          >
            <PackagePlus className="w-3.5 h-3.5" />
            <span>Install</span>
            <ChevronDown className="w-3 h-3 opacity-70" />
          </button>

          {apkMenuOpen && (
            <div className="absolute right-0 top-full mt-1 w-48 rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 shadow-xl py-1 z-50 animate-fade-in">
              <button
                type="button"
                onClick={() => {
                  setApkMenuOpen(false);
                  void installApkFlow("apk");
                }}
                className="w-full text-left px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-400 flex items-center gap-2 cursor-pointer"
              >
                <PackagePlus className="w-3.5 h-3.5" />
                <span>Install .APK file...</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setApkMenuOpen(false);
                  void installApkFlow("xapk");
                }}
                className="w-full text-left px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-400 flex items-center gap-2 cursor-pointer"
              >
                <PackagePlus className="w-3.5 h-3.5" />
                <span>Install .XAPK / APKM...</span>
              </button>
            </div>
          )}
        </div>

        {/* Active Tasks Pill */}
        {taskList.length > 0 && (
          <div
            className="h-7 px-2.5 rounded-full bg-indigo-500/10 border border-indigo-500/25 text-indigo-600 dark:text-indigo-400 inline-flex items-center gap-1.5 text-[11px] font-medium tabular-nums"
            title={
              runningTaskCount > 0
                ? `${runningTaskCount} active transfer/task(s)`
                : `${taskList.length} completed task(s)`
            }
          >
            {runningTaskCount > 0 ? (
              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
            ) : (
              <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
            )}
            <span>
              {runningTaskCount > 0
                ? `${runningTaskCount} active`
                : `${taskList.length} done`}
            </span>
          </div>
        )}

        {/* Theme Toggle */}
        <button
          type="button"
          onClick={() =>
            void updateSettings({
              theme: settings.theme === "dark" ? "light" : "dark",
            })
          }
          className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer ${btnGhost}`}
          title={`Switch to ${settings.theme === "dark" ? "light" : "dark"} theme`}
        >
          {settings.theme === "dark" ? (
            <Sun className="w-3.5 h-3.5 text-amber-400" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-indigo-600" />
          )}
        </button>
      </div>
    </header>
  );
};
