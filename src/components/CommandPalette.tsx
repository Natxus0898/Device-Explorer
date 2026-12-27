import React, { useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Activity,
  ArrowLeftRight,
  Bug,
  Camera,
  Columns2,
  Cpu,
  ExternalLink,
  Eye,
  FileText,
  FolderPlus,
  Layers,
  MonitorSmartphone,
  Moon,
  Package,
  PackagePlus,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Send,
  ShieldAlert,
  Smartphone,
  Sun,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { useExplorerStore } from "../store/useExplorerStore";

interface PaletteAction {
  id: string;
  label: string;
  group: string;
  shortcut?: string;
  icon: React.FC<{ className?: string }>;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const open = useExplorerStore((s) => s.commandPaletteOpen);
  const setOpen = useExplorerStore((s) => s.setCommandPaletteOpen);
  const devices = useExplorerStore((s) => s.devices);
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const settings = useExplorerStore((s) => s.settings);

  const openRightDock = useExplorerStore((s) => s.openRightDock);
  const setAppsDockTab = useExplorerStore((s) => s.setAppsDockTab);
  const bumpSnapshotTick = useExplorerStore((s) => s.bumpSnapshotTick);
  const setDockFullWidth = useExplorerStore((s) => s.setDockFullWidth);
  const setDeviceChooserOpen = useExplorerStore((s) => s.setDeviceChooserOpen);
  const setPermissionLintOpen = useExplorerStore((s) => s.setPermissionLintOpen);
  const setAboutModalOpen = useExplorerStore((s) => s.setAboutModalOpen);
  const addTab = useExplorerStore((s) => s.addTab);
  const promptNewFolder = useExplorerStore((s) => s.promptNewFolder);
  const installApkFlow = useExplorerStore((s) => s.installApkFlow);
  const updateSettings = useExplorerStore((s) => s.updateSettings);
  const refreshDevices = useExplorerStore((s) => s.refreshDevices);
  const refreshTab = useExplorerStore((s) => s.refreshTab);
  const addToast = useExplorerStore((s) => s.addToast);

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];

  const actions = useMemo<PaletteAction[]>(
    () => [
      {
        id: "capture-snapshot",
        label: "Capture & Save Device Snapshot (Hierarchy + Screenshot)",
        group: "Developer Tools",
        shortcut: "Ctrl+Shift+S",
        icon: Camera,
        run: () => {
          const serial = activePanel?.serial;
          if (!serial) {
            addToast("error", "No connected device available for snapshot");
            return;
          }
          addToast("info", "Capturing device snapshot…");
          void api
            .captureAndSaveSnapshot(serial, "", "ddms")
            .then((meta) => {
              bumpSnapshotTick();
              addToast(
                "success",
                `Snapshot saved (${meta.activePackage || meta.deviceModel} · ${meta.nodeCount} nodes)`
              );
            })
            .catch((err) => {
              addToast("error", `Snapshot capture failed: ${String(err)}`);
            });
        },
      },
      {
        id: "mirror",
        label: "Open Live Device Mirror (Low-Lag H.264)",
        group: "Developer Tools",
        icon: MonitorSmartphone,
        run: () => {
          setDockFullWidth(false);
          openRightDock("mirror");
        },
      },
      {
        id: "layout",
        label: "Open Layout Inspector (Hierarchy & Bounds)",
        group: "Developer Tools",
        icon: Layers,
        run: () => {
          openRightDock("layout");
          setDockFullWidth(true);
        },
      },
      {
        id: "apps",
        label: "Open Package Manager (Apps)",
        group: "Developer Tools",
        icon: Package,
        run: () => {
          setAppsDockTab("all");
          setDockFullWidth(false);
          openRightDock("apps");
        },
      },
      {
        id: "app-cleaner",
        label: "Open Interactive App Cleaner (Smart Triage & Uninstaller)",
        group: "Developer Tools",
        icon: ShieldAlert,
        run: () => {
          setAppsDockTab("cleaner");
          openRightDock("apps");
          setDockFullWidth(true);
        },
      },
      {
        id: "logcat",
        label: "Open Live Logcat Viewer",
        group: "Developer Tools",
        icon: ScrollText,
        run: () => {
          setDockFullWidth(false);
          openRightDock("logcat");
        },
      },
      {
        id: "shell",
        label: "Open Interactive ADB Shell",
        group: "Developer Tools",
        icon: Terminal,
        run: () => {
          setDockFullWidth(false);
          openRightDock("shell");
        },
      },
      {
        id: "search",
        label: "Device-Wide File & Content Search",
        group: "Developer Tools",
        shortcut: "Ctrl+Shift+F",
        icon: Search,
        run: () => {
          setDockFullWidth(false);
          openRightDock("search");
        },
      },
      {
        id: "dashboard",
        label: "Open Device Dashboard",
        group: "Developer Tools",
        icon: Activity,
        run: () => {
          setDockFullWidth(false);
          openRightDock("dashboard");
        },
      },
      {
        id: "profiler",
        label: "Open Live Process & Jank Profiler",
        group: "Developer Tools",
        icon: Cpu,
        run: () => {
          setDockFullWidth(false);
          openRightDock("dashboard");
        },
      },
      {
        id: "tools",
        label: "Open Device Tools (Screenshot, Remote, Wireless ADB)",
        group: "Developer Tools",
        icon: Wrench,
        run: () => {
          setDockFullWidth(false);
          openRightDock("tools");
        },
      },
      {
        id: "tunnels",
        label: "Open Port Forwarding & Reverse Tunnels",
        group: "Developer Tools",
        icon: ArrowLeftRight,
        run: () => {
          setDockFullWidth(false);
          openRightDock("tools");
        },
      },
      {
        id: "intent-lab",
        label: "Open Intent & Broadcast Lab",
        group: "Developer Tools",
        icon: Send,
        run: () => {
          setDockFullWidth(false);
          openRightDock("tools");
        },
      },
      {
        id: "pull-anr",
        label: "Pull Latest ANR Trace",
        group: "Developer Tools",
        icon: Bug,
        run: () => {
          const online = devices.filter((d) => d.state === "device");
          const serial =
            (activePanel?.serial &&
            online.some((d) => d.serial === activePanel.serial)
              ? activePanel.serial
              : online[0]?.serial) ?? "";
          if (!serial) {
            addToast("error", "No connected device available to pull ANR trace");
            return;
          }
          addToast("info", "Pulling latest ANR trace…");
          void api
            .pullLatestAnr(serial)
            .then(async (trace) => {
              try {
                await navigator.clipboard.writeText(trace);
                addToast(
                  "success",
                  `ANR trace copied to clipboard (${trace.length.toLocaleString()} chars)`
                );
              } catch {
                addToast(
                  "success",
                  `ANR trace pulled (${trace.length.toLocaleString()} chars)`
                );
              }
            })
            .catch((err) => {
              addToast("error", `Failed to pull ANR trace: ${String(err)}`);
            });
        },
      },
      {
        id: "preview",
        label: "Open Quick File Preview",
        group: "Developer Tools",
        shortcut: "Space",
        icon: FileText,
        run: () => {
          setDockFullWidth(false);
          openRightDock("preview");
        },
      },
      {
        id: "lint",
        label: "Run Permission Security Lint",
        group: "Developer Tools",
        icon: ShieldAlert,
        run: () => setPermissionLintOpen(true),
      },
      {
        id: "add-panel",
        label: "Add Split Device Panel",
        group: "Workspace",
        icon: Columns2,
        run: () => setDeviceChooserOpen(true),
      },
      {
        id: "add-tab",
        label: "New Tab in Active Panel",
        group: "Workspace",
        shortcut: "Ctrl+T",
        icon: Plus,
        run: () => activePanel && addTab(activePanel.id),
      },
      {
        id: "new-folder",
        label: "Create New Folder",
        group: "File Actions",
        shortcut: "Ctrl+Shift+N",
        icon: FolderPlus,
        run: () => promptNewFolder(),
      },
      {
        id: "install-apk",
        label: "Install .APK File...",
        group: "Device",
        icon: PackagePlus,
        run: () => void installApkFlow("apk"),
      },
      {
        id: "install-xapk",
        label: "Install .XAPK / APKM Bundle...",
        group: "Device",
        icon: PackagePlus,
        run: () => void installApkFlow("xapk"),
      },
      {
        id: "refresh-dir",
        label: "Refresh Current Directory",
        group: "Workspace",
        shortcut: "F5",
        icon: RefreshCw,
        run: () => void refreshTab(undefined, undefined, true),
      },
      {
        id: "refresh-devices",
        label: "Refresh Connected ADB Devices",
        group: "Device",
        icon: RefreshCw,
        run: () => void refreshDevices(),
      },
      {
        id: "toggle-hidden",
        label: settings.showHidden ? "Hide Hidden Dotfiles" : "Show Hidden Dotfiles",
        group: "Preferences",
        icon: Eye,
        run: () => updateSettings({ showHidden: !settings.showHidden }),
      },
      {
        id: "toggle-theme",
        label: settings.theme === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme",
        group: "Preferences",
        icon: settings.theme === "dark" ? Sun : Moon,
        run: () =>
          updateSettings({ theme: settings.theme === "dark" ? "light" : "dark" }),
      },
      {
        id: "about",
        label: "About Device Explorer (Natxus0898)",
        group: "Info",
        icon: Smartphone,
        run: () => setAboutModalOpen(true),
      },
    ],
    [
      activePanel,
      addTab,
      addToast,
      bumpSnapshotTick,
      devices,
      installApkFlow,
      openRightDock,
      promptNewFolder,
      refreshDevices,
      refreshTab,
      setAboutModalOpen,
      setAppsDockTab,
      setDeviceChooserOpen,
      setDockFullWidth,
      setPermissionLintOpen,
      settings.showHidden,
      settings.theme,
      updateSettings,
    ]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) || a.group.toLowerCase().includes(q)
    );
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const execute = (action: PaletteAction) => {
    setOpen(false);
    action.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[14vh] px-4 animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#141418] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2.5 px-3.5 h-12 border-b border-zinc-200 dark:border-zinc-800">
          <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && filtered[selectedIdx]) {
                e.preventDefault();
                execute(filtered[selectedIdx]);
              }
            }}
            placeholder="Type a command or developer tool..."
            className="flex-1 bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
          />
          <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-500 border border-zinc-200 dark:border-zinc-700">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto py-1.5">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-zinc-500">
              No matching commands
            </div>
          ) : (
            filtered.map((action, idx) => {
              const Icon = action.icon;
              const active = idx === selectedIdx;
              return (
                <button
                  key={action.id}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => execute(action)}
                  className={`w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                    active
                      ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                      : "text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0 opacity-80" />
                    <span className="text-xs font-medium truncate">
                      {action.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[10px] text-zinc-400">
                      {action.group}
                    </span>
                    {action.shortcut && (
                      <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-zinc-100 dark:bg-zinc-800/90 text-zinc-500 border border-zinc-200 dark:border-zinc-700">
                        {action.shortcut}
                      </kbd>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

export const AboutModal: React.FC = () => {
  const open = useExplorerStore((s) => s.aboutModalOpen);
  const setOpen = useExplorerStore((s) => s.setAboutModalOpen);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4 animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#141418] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 to-blue-600 flex items-center justify-center shadow-sm shadow-indigo-500/25">
              <Smartphone className="w-4 h-4 text-white" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Device Explorer
              </h2>
              <p className="text-[11px] text-zinc-500">v1.0.0 • Native Rust + Tauri v2</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs text-zinc-600 dark:text-zinc-300">
          <p className="leading-relaxed">
            A blazing-fast, lightweight Android ADB Device Explorer & Developer
            Suite talking directly to the ADB daemon over TCP{" "}
            <code className="px-1 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 font-mono text-[11px]">
              127.0.0.1:5037
            </code>{" "}
            with zero subprocess overhead.
          </p>

          <div className="rounded-lg bg-zinc-50 dark:bg-[#0d0d10] border border-zinc-200 dark:border-zinc-800 p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-zinc-500">Author & Creator</span>
              <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                Natxus0898
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-500">License</span>
              <span className="font-medium text-zinc-800 dark:text-zinc-200">MIT</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-500">Repository</span>
              <button
                type="button"
                onClick={() =>
                  void openUrl("https://github.com/Natxus0898/Device-Explorer")
                }
                className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
              >
                <span>Natxus0898/Device-Explorer</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-xs transition-colors cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
