import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Film,
  Folder,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Music,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Shield,
  Smartphone,
  Star,
  X,
} from "lucide-react";
import { baseNamePosix } from "../lib/format";
import {
  getDeviceBookmarkScope,
  uid,
  useExplorerStore,
} from "../store/useExplorerStore";
import type {
  BookmarkData,
  BookmarkFolder,
  BookmarkItem,
  PanelState,
} from "../types";
import { FilePane } from "./FilePane";

const QUICK_ACCESS = [
  { label: "Internal storage", path: "/storage/emulated/0", icon: Smartphone },
  { label: "Downloads", path: "/storage/emulated/0/Download", icon: Download },
  { label: "Documents", path: "/storage/emulated/0/Documents", icon: FileText },
  { label: "Pictures", path: "/storage/emulated/0/Pictures", icon: ImageIcon },
  { label: "Music", path: "/storage/emulated/0/Music", icon: Music },
  { label: "Videos", path: "/storage/emulated/0/Movies", icon: Film },
  { label: "Camera", path: "/storage/emulated/0/DCIM/Camera", icon: Camera },
  { label: "Root /", path: "/", icon: HardDrive },
];

function middleElide(str: string, max = 22): string {
  if (str.length <= max) return str;
  const half = Math.floor((max - 1) / 2);
  return `${str.slice(0, half)}…${str.slice(str.length - half)}`;
}

interface SidebarMenuState {
  x: number;
  y: number;
  scope: "device" | "common";
  kind: "section" | "folder" | "item";
  folder?: BookmarkFolder;
  item?: BookmarkItem;
}

export const DevicePanelGroup: React.FC = () => {
  const panels = useExplorerStore((s) => s.panels);
  const setDeviceChooserOpen = useExplorerStore((s) => s.setDeviceChooserOpen);

  if (panels.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
        <div className="w-14 h-14 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mb-4">
          <Smartphone className="w-7 h-7 text-indigo-500" />
        </div>
        <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          No Device Panel Open
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm mt-1.5">
          Connect an Android device via USB or wireless ADB, or open a device
          panel to start browsing files at full speed.
        </p>
        <button
          type="button"
          onClick={() => setDeviceChooserOpen(true)}
          className="mt-4 h-8 px-4 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm cursor-pointer"
        >
          Choose Device
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 h-full flex divide-x divide-zinc-200 dark:divide-zinc-800/90 overflow-hidden">
      {panels.map((panel) => (
        <DevicePanel
          key={panel.id}
          panel={panel}
          panelCount={panels.length}
        />
      ))}
    </div>
  );
};

const DevicePanel: React.FC<{ panel: PanelState; panelCount: number }> = ({
  panel,
  panelCount,
}) => {
  const devices = useExplorerStore((s) => s.devices);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const setActivePanel = useExplorerStore((s) => s.setActivePanel);
  const toggleRoot = useExplorerStore((s) => s.toggleRoot);
  const toggleSidebar = useExplorerStore((s) => s.toggleSidebar);
  const addTab = useExplorerStore((s) => s.addTab);
  const closeTab = useExplorerStore((s) => s.closeTab);
  const closePanel = useExplorerStore((s) => s.closePanel);
  const setActiveTab = useExplorerStore((s) => s.setActiveTab);
  const openBookmarkModal = useExplorerStore((s) => s.openBookmarkModal);

  const [tabMenu, setTabMenu] = useState<{
    x: number;
    y: number;
    tabId: string;
    path: string;
  } | null>(null);

  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [tabMenu]);

  const device = devices.find((d) => d.serial === panel.serial);
  const isOnline = device?.state === "device";
  const isActive = activePanelId === panel.id;
  const activeTab =
    panel.tabs.find((t) => t.id === panel.activeTabId) ?? panel.tabs[0];

  return (
    <section
      onMouseDown={() => !isActive && setActivePanel(panel.id)}
      className={`flex-1 min-w-[320px] h-full flex flex-col bg-white dark:bg-[#09090b] overflow-hidden ${
        isActive
          ? "ring-1 ring-inset ring-indigo-500/25"
          : "opacity-95"
      }`}
    >
      {/* Unified Panel Header + Tab Bar (h-9, 36px) */}
      <div className="group/panelbar h-9 shrink-0 flex items-center gap-1.5 px-2 bg-zinc-50 dark:bg-[#111114] border-b border-zinc-200 dark:border-zinc-800/90 select-none">
        {/* Left: Sidebar toggle, compact device chip & Root toggle */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => toggleSidebar(panel.id)}
            className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            title={panel.sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          >
            {panel.sidebarOpen ? (
              <PanelLeftClose className="w-3.5 h-3.5" />
            ) : (
              <PanelLeftOpen className="w-3.5 h-3.5" />
            )}
          </button>

          <div
            className="h-6 px-2 rounded-md bg-zinc-200/55 dark:bg-zinc-800/70 border border-zinc-200/80 dark:border-zinc-700/60 flex items-center gap-1.5 max-w-[148px]"
            title={`${device?.model || device?.device || panel.serial} (${panel.serial}) — ${isOnline ? "Connected" : device?.state || "Disconnected"}`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isOnline
                  ? "bg-emerald-500 shadow-[0_0_5px_rgba(16,185,129,0.6)]"
                  : "bg-rose-500"
              }`}
            />
            <span className="text-[11px] font-semibold text-zinc-800 dark:text-zinc-100 truncate">
              {device?.model || device?.device || panel.serial}
            </span>
          </div>

          <button
            type="button"
            onClick={() => void toggleRoot(panel.id)}
            className={`h-6 rounded-md text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
              panel.useRoot
                ? "px-1.5 bg-amber-500/15 text-amber-600 dark:text-amber-400 ring-1 ring-inset ring-amber-500/35"
                : "w-6 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
            }`}
            title={
              panel.useRoot
                ? "Root mode active (click to disable)"
                : "Enable Root mode (adb root / su)"
            }
          >
            <Shield className="w-3 h-3 shrink-0" />
            {panel.useRoot && <span>Root</span>}
          </button>
        </div>

        <div className="w-px h-4 bg-zinc-200 dark:bg-zinc-800 shrink-0" />

        {/* Center: Folder Tabs + single + New Tab button */}
        <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto">
          {panel.tabs.map((tab) => {
            const selected = tab.id === panel.activeTabId;
            const label = middleElide(
              tab.path === "/" ? "/" : baseNamePosix(tab.path),
              22
            );
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTab(panel.id, tab.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTabMenu({
                    x: e.clientX,
                    y: e.clientY,
                    tabId: tab.id,
                    path: tab.path,
                  });
                }}
                title={tab.path}
                className={`group h-6 px-2 rounded-md flex items-center gap-1.5 text-xs shrink-0 max-w-[170px] cursor-pointer transition-colors ${
                  selected
                    ? "bg-white dark:bg-[#18181b] text-zinc-900 dark:text-zinc-100 shadow-xs ring-1 ring-zinc-200 dark:ring-zinc-700/80"
                    : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/60"
                }`}
              >
                <Folder className="w-3 h-3 text-amber-500 fill-amber-500/15 shrink-0" />
                <span className="truncate">{label}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(panel.id, tab.id);
                  }}
                  className="p-0.5 rounded opacity-50 group-hover:opacity-100 hover:bg-zinc-200 dark:hover:bg-zinc-700 cursor-pointer"
                  title="Close tab"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => addTab(panel.id)}
            className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 shrink-0 cursor-pointer transition-colors"
            title="New tab (Ctrl+T)"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right: Close Panel */}
        <button
          type="button"
          onClick={() => closePanel(panel.id)}
          className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition-all cursor-pointer ${
            panelCount > 1
              ? "text-zinc-500 hover:text-rose-500 hover:bg-rose-500/10"
              : "text-zinc-400 opacity-35 hover:opacity-100 group-hover/panelbar:opacity-80 hover:text-rose-500 hover:bg-rose-500/10"
          }`}
          title="Close panel"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Tab context menu */}
      {tabMenu && (
        <div
          style={{
            left: Math.min(tabMenu.x, window.innerWidth - 190),
            top: Math.min(tabMenu.y, window.innerHeight - 90),
          }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 shadow-xl py-1 animate-fade-in"
        >
          <button
            type="button"
            onClick={() => {
              openBookmarkModal({
                open: true,
                serial: panel.serial,
                scope: "device",
                initialName: baseNamePosix(tabMenu.path),
                initialPath: tabMenu.path,
                initialNote: "",
                initialFolderId: null,
              });
              setTabMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-500 flex items-center gap-2 cursor-pointer"
          >
            <Star className="w-3.5 h-3.5" />
            <span>Add to favorites</span>
          </button>
          <button
            type="button"
            onClick={() => {
              closeTab(panel.id, tabMenu.tabId);
              setTabMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-rose-500/10 hover:text-rose-500 flex items-center gap-2 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Close tab</span>
          </button>
        </div>
      )}

      {/* Body: Collapsible Sidebar + Active FilePane */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {panel.sidebarOpen && <PanelSidebar panel={panel} />}
        {activeTab && <FilePane panel={panel} tab={activeTab} />}
      </div>
    </section>
  );
};

/* ---------------- SIDEBAR ---------------- */
const PanelSidebar: React.FC<{ panel: PanelState }> = ({ panel }) => {
  const bookmarks = useExplorerStore((s) => s.bookmarks);
  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const saveBookmarks = useExplorerStore((s) => s.saveBookmarks);
  const openBookmarkModal = useExplorerStore((s) => s.openBookmarkModal);
  const openPromptModal = useExplorerStore((s) => s.openPromptModal);

  const activeTab =
    panel.tabs.find((t) => t.id === panel.activeTabId) ?? panel.tabs[0];
  const deviceScope = useMemo(
    () => getDeviceBookmarkScope(bookmarks, panel.serial),
    [bookmarks, panel.serial]
  );

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<SidebarMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenu(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menu]);

  const go = (path: string) => {
    if (!activeTab) return;
    void navigateTab(panel.id, activeTab.id, path, { pushHistory: true });
  };

  const mutateScope = (
    scope: "device" | "common",
    fn: (s: { folders: BookmarkFolder[]; items: BookmarkItem[] }) => {
      folders: BookmarkFolder[];
      items: BookmarkItem[];
    }
  ) => {
    const next: BookmarkData = {
      version: bookmarks.version,
      common: {
        folders: [...bookmarks.common.folders],
        items: [...bookmarks.common.items],
      },
      devices: { ...bookmarks.devices },
    };
    if (scope === "common") {
      next.common = fn(next.common);
    } else {
      const cur = next.devices[panel.serial] ?? { folders: [], items: [] };
      next.devices[panel.serial] = fn({
        folders: [...cur.folders],
        items: [...cur.items],
      });
    }
    void saveBookmarks(next);
  };

  const handleNewFolder = (scope: "device" | "common", parentId: string | null) => {
    openPromptModal({
      title: "New Favorite Folder",
      placeholder: "Folder name",
      initialValue: "",
      confirmLabel: "Create",
      onConfirm: (name) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        const newFolder: BookmarkFolder = {
          id: uid("bf"),
          name: trimmed,
          parentId,
        };
        mutateScope(scope, (s) => ({
          ...s,
          folders: [...s.folders, newFolder],
        }));
        if (parentId) {
          setExpandedFolders((prev) => ({ ...prev, [parentId]: true }));
        }
      },
    });
  };

  const handleMoveItemScope = (
    fromScope: "device" | "common",
    item: BookmarkItem
  ) => {
    const toScope = fromScope === "common" ? "device" : "common";
    const next: BookmarkData = {
      version: bookmarks.version,
      common: {
        folders: [...bookmarks.common.folders],
        items: [...bookmarks.common.items],
      },
      devices: { ...bookmarks.devices },
    };
    const devCur = next.devices[panel.serial] ?? { folders: [], items: [] };
    next.devices[panel.serial] = {
      folders: [...devCur.folders],
      items: [...devCur.items],
    };
    if (fromScope === "common") {
      next.common.items = next.common.items.filter((i) => i.id !== item.id);
      next.devices[panel.serial].items.push({ ...item, folderId: null });
    } else {
      next.devices[panel.serial].items = next.devices[panel.serial].items.filter(
        (i) => i.id !== item.id
      );
      next.common.items.push({ ...item, folderId: null });
    }
    void saveBookmarks(next);
  };

  const renderScopeTree = (
    scope: "device" | "common",
    folders: BookmarkFolder[],
    items: BookmarkItem[],
    parentId: string | null = null,
    depth = 0
  ) => {
    const childFolders = folders.filter((f) => f.parentId === parentId);
    const childItems = items.filter((i) => i.folderId === parentId);

    return (
      <>
        {childFolders.map((folder) => {
          const open = !!expandedFolders[folder.id];
          return (
            <div key={folder.id}>
              <div
                style={{ paddingLeft: `${8 + depth * 12}px` }}
                onClick={() =>
                  setExpandedFolders((prev) => ({
                    ...prev,
                    [folder.id]: !open,
                  }))
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setMenu({
                    x: e.clientX,
                    y: e.clientY,
                    scope,
                    kind: "folder",
                    folder,
                  });
                }}
                className="h-7 pr-2 rounded-md flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800/80 cursor-pointer select-none"
              >
                {open ? (
                  <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
                ) : (
                  <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
                )}
                <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                <span className="truncate">{folder.name}</span>
              </div>
              {open &&
                renderScopeTree(scope, folders, items, folder.id, depth + 1)}
            </div>
          );
        })}
        {childItems.map((item) => {
          const isCurrent = activeTab?.path === item.path;
          return (
            <div
              key={item.id}
              style={{ paddingLeft: `${10 + depth * 12}px` }}
              onClick={() => go(item.path)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({
                  x: e.clientX,
                  y: e.clientY,
                  scope,
                  kind: "item",
                  item,
                });
              }}
              title={item.note ? `${item.path} — ${item.note}` : item.path}
              className={`h-7 pr-2 rounded-md flex items-center gap-2 text-xs cursor-pointer select-none transition-colors ${
                isCurrent
                  ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-medium"
                  : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800/80"
              }`}
            >
              <Star className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">{item.name}</span>
            </div>
          );
        })}
      </>
    );
  };

  const scopeFoldersForMenu =
    menu?.scope === "common" ? bookmarks.common.folders : deviceScope.folders;

  return (
    <aside className="w-52 shrink-0 h-full overflow-y-auto bg-zinc-50/80 dark:bg-[#111114] border-r border-zinc-200 dark:border-zinc-800/90 p-2 space-y-4 select-none">
      {/* Quick Access */}
      <div>
        <div className="px-2 mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
          Quick Access
        </div>
        <div className="space-y-0.5">
          {QUICK_ACCESS.map((qa) => {
            const Icon = qa.icon;
            const active = activeTab?.path === qa.path;
            return (
              <button
                key={qa.path}
                type="button"
                onClick={() => go(qa.path)}
                className={`w-full h-7 px-2 rounded-md flex items-center gap-2 text-xs transition-colors cursor-pointer ${
                  active
                    ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-medium"
                    : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800/80"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0 opacity-80" />
                <span className="truncate">{qa.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Device Favorites */}
      <div
        className="group/section"
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, scope: "device", kind: "section" });
        }}
      >
        <div className="px-2 mb-1 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            Device Favorites
          </span>
          <div className="flex items-center gap-0.5 opacity-0 group-hover/section:opacity-100 focus-within:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={() => handleNewFolder("device", null)}
              className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
              title="New favorite folder"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                activeTab &&
                openBookmarkModal({
                  open: true,
                  serial: panel.serial,
                  scope: "device",
                  initialName: baseNamePosix(activeTab.path),
                  initialPath: activeTab.path,
                  initialNote: "",
                  initialFolderId: null,
                })
              }
              className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
              title="Bookmark current folder"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="space-y-0.5">
          {deviceScope.folders.length === 0 && deviceScope.items.length === 0 ? (
            <div className="px-2 py-1 text-[11px] text-zinc-400 dark:text-zinc-600">
              Right-click to add
            </div>
          ) : (
            renderScopeTree("device", deviceScope.folders, deviceScope.items)
          )}
        </div>
      </div>

      {/* Common Favorites */}
      <div
        className="group/section"
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, scope: "common", kind: "section" });
        }}
      >
        <div className="px-2 mb-1 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
            Common Favorites
          </span>
          <div className="flex items-center gap-0.5 opacity-0 group-hover/section:opacity-100 focus-within:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={() => handleNewFolder("common", null)}
              className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
              title="New common folder"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                activeTab &&
                openBookmarkModal({
                  open: true,
                  serial: panel.serial,
                  scope: "common",
                  initialName: baseNamePosix(activeTab.path),
                  initialPath: activeTab.path,
                  initialNote: "",
                  initialFolderId: null,
                })
              }
              className="w-6 h-6 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
              title="Add current folder to Common"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="space-y-0.5">
          {bookmarks.common.folders.length === 0 &&
          bookmarks.common.items.length === 0 ? (
            <div className="px-2 py-1 text-[11px] text-zinc-400 dark:text-zinc-600">
              Shared across devices
            </div>
          ) : (
            renderScopeTree(
              "common",
              bookmarks.common.folders,
              bookmarks.common.items
            )
          )}
        </div>
      </div>

      {/* Sidebar Context Menu */}
      {menu && (
        <div
          ref={menuRef}
          style={{
            left: Math.min(menu.x, window.innerWidth - 210),
            top: Math.min(menu.y, window.innerHeight - 240),
          }}
          className="fixed z-50 w-48 rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 shadow-xl py-1 text-xs animate-fade-in"
        >
          {menu.kind === "item" && menu.item && (
            <>
              <button
                type="button"
                onClick={() => {
                  go(menu.item!.path);
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/10 hover:text-indigo-500 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                Open
              </button>
              <button
                type="button"
                onClick={() => {
                  openBookmarkModal({
                    open: true,
                    serial: panel.serial,
                    scope: menu.scope,
                    editingId: menu.item!.id,
                    initialName: menu.item!.name,
                    initialPath: menu.item!.path,
                    initialNote: menu.item!.note,
                    initialFolderId: menu.item!.folderId,
                  });
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/10 hover:text-indigo-500 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                Edit
              </button>
              {scopeFoldersForMenu.length > 0 && (
                <div className="border-t border-zinc-200 dark:border-zinc-800 my-1 pt-1">
                  <div className="px-3 py-0.5 text-[10px] uppercase text-zinc-400">
                    Move to folder
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      mutateScope(menu.scope, (s) => ({
                        ...s,
                        items: s.items.map((i) =>
                          i.id === menu.item!.id ? { ...i, folderId: null } : i
                        ),
                      }));
                      setMenu(null);
                    }}
                    className="w-full text-left px-3 py-1 hover:bg-indigo-500/10 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                  >
                    (Top level)
                  </button>
                  {scopeFoldersForMenu.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        mutateScope(menu.scope, (s) => ({
                          ...s,
                          items: s.items.map((i) =>
                            i.id === menu.item!.id ? { ...i, folderId: f.id } : i
                          ),
                        }));
                        setMenu(null);
                      }}
                      className="w-full text-left px-3 py-1 hover:bg-indigo-500/10 text-zinc-600 dark:text-zinc-300 truncate cursor-pointer"
                    >
                      {f.name}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  handleMoveItemScope(menu.scope, menu.item!);
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/10 hover:text-indigo-500 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                Move to {menu.scope === "common" ? "Device" : "Common"}
              </button>
              <div className="border-t border-zinc-200 dark:border-zinc-800 my-1" />
              <button
                type="button"
                onClick={() => {
                  mutateScope(menu.scope, (s) => ({
                    ...s,
                    items: s.items.filter((i) => i.id !== menu.item!.id),
                  }));
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-rose-500/10 text-rose-500 cursor-pointer"
              >
                Remove
              </button>
            </>
          )}

          {menu.kind === "folder" && menu.folder && (
            <>
              <button
                type="button"
                onClick={() => {
                  handleNewFolder(menu.scope, menu.folder!.id);
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/10 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                New Subfolder
              </button>
              <button
                type="button"
                onClick={() => {
                  if (activeTab) {
                    openBookmarkModal({
                      open: true,
                      serial: panel.serial,
                      scope: menu.scope,
                      initialName: baseNamePosix(activeTab.path),
                      initialPath: activeTab.path,
                      initialNote: "",
                      initialFolderId: menu.folder!.id,
                    });
                  }
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/10 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                Add current folder here
              </button>
              <button
                type="button"
                onClick={() => {
                  const f = menu.folder!;
                  openPromptModal({
                    title: "Rename Folder",
                    initialValue: f.name,
                    confirmLabel: "Rename",
                    onConfirm: (val) => {
                      const t = val.trim();
                      if (!t) return;
                      mutateScope(menu.scope, (s) => ({
                        ...s,
                        folders: s.folders.map((x) =>
                          x.id === f.id ? { ...x, name: t } : x
                        ),
                      }));
                    },
                  });
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/10 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                Edit
              </button>
              <div className="border-t border-zinc-200 dark:border-zinc-800 my-1" />
              <button
                type="button"
                onClick={() => {
                  const fid = menu.folder!.id;
                  mutateScope(menu.scope, (s) => ({
                    folders: s.folders
                      .filter((x) => x.id !== fid)
                      .map((x) =>
                        x.parentId === fid ? { ...x, parentId: null } : x
                      ),
                    items: s.items.map((i) =>
                      i.folderId === fid ? { ...i, folderId: null } : i
                    ),
                  }));
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-rose-500/10 text-rose-500 cursor-pointer"
              >
                Remove
              </button>
            </>
          )}

          {menu.kind === "section" && (
            <>
              <button
                type="button"
                onClick={() => {
                  handleNewFolder(menu.scope, null);
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/10 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                New Folder
              </button>
              <button
                type="button"
                onClick={() => {
                  if (activeTab) {
                    openBookmarkModal({
                      open: true,
                      serial: panel.serial,
                      scope: menu.scope,
                      initialName: baseNamePosix(activeTab.path),
                      initialPath: activeTab.path,
                      initialNote: "",
                      initialFolderId: null,
                    });
                  }
                  setMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-indigo-500/10 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                Add current folder
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
};
