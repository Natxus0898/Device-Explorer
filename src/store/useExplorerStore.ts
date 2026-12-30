import { create } from "zustand";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import {
  baseNamePosix,
  joinPosix,
  makeCopyName,
  parentPosix,
} from "../lib/format";
import type {
  AppSettings,
  BookmarkData,
  BookmarkItem,
  ClipboardState,
  ConflictAction,
  ConflictItem,
  DeviceInfo,
  FileEntry,
  PanelState,
  TabState,
  TaskProgressEvent,
  UploadPlanItem,
  WirelessStatusEvent,
} from "../types";

export interface ToastItem {
  id: string;
  kind: "info" | "success" | "error";
  message: string;
}

export type RightDockMode =
  | null
  | "search"
  | "dashboard"
  | "preview"
  | "shell"
  | "logcat"
  | "apps"
  | "tools"
  | "mirror"
  | "layout";

export interface PreviewTarget {
  serial: string;
  path: string;
  name: string;
  useRoot: boolean;
  editMode?: boolean;
}

export interface ChmodModalState {
  open: boolean;
  panelId: string;
  tabId: string;
  item: FileEntry | null;
}

export interface BookmarkModalState {
  open: boolean;
  serial: string;
  scope: "device" | "common";
  editingId?: string;
  initialName: string;
  initialPath: string;
  initialNote: string;
  initialFolderId: string | null;
}

export interface ConflictModalState {
  open: boolean;
  panelId: string;
  tabId: string;
  serial: string;
  remoteDestDir: string;
  useRoot: boolean;
  localPaths: string[];
  conflicts: ConflictItem[];
}

export interface BatchRenameModalState {
  open: boolean;
  panelId: string;
  tabId: string;
  serial: string;
  useRoot: boolean;
  dirPath: string;
  items: FileEntry[];
}

export interface CopyToFolderModalState {
  open: boolean;
  panelId: string;
  tabId: string;
  serial: string;
  useRoot: boolean;
  initialPath: string;
  items: FileEntry[];
  mode: "copy" | "move";
}

export interface PromptModalState {
  open: boolean;
  title: string;
  description?: string;
  placeholder?: string;
  initialValue: string;
  confirmLabel?: string;
  onConfirm: (value: string) => void | Promise<void>;
}

export interface ConfirmModalState {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

interface DirCacheEntry {
  entries: FileEntry[];
  elapsedMs: number;
  fetchedAt: number;
}

interface ExplorerStore {
  initialized: boolean;
  devices: DeviceInfo[];
  wirelessStatuses: Record<string, WirelessStatusEvent>;
  snapshotTick: number;
  panels: PanelState[];
  activePanelId: string | null;
  dirCache: Record<string, DirCacheEntry>;
  clipboard: ClipboardState | null;
  bookmarks: BookmarkData;
  settings: AppSettings;
  tasks: Record<string, TaskProgressEvent>;
  taskPanelContext: Record<string, { serial: string; path: string }>;
  rightDock: RightDockMode;
  appsDockTab: "all" | "cleaner";
  dockSerial: string | null;
  dockWidth: number;
  dockFullWidth: boolean;
  previewTarget: PreviewTarget | null;
  toasts: ToastItem[];
  closedTabs: Array<{ panelId: string; serial: string; path: string }>;

  // Modals
  deviceChooserOpen: boolean;
  permissionLintOpen: boolean;
  commandPaletteOpen: boolean;
  aboutModalOpen: boolean;
  bookmarkModal: BookmarkModalState | null;
  conflictModal: ConflictModalState | null;
  batchRenameModal: BatchRenameModalState | null;
  copyToFolderModal: CopyToFolderModalState | null;
  chmodModal: ChmodModalState;
  promptModal: PromptModalState | null;
  confirmModal: ConfirmModalState | null;

  // Focus signals for keyboard shortcuts
  focusFilterTick: number;
  focusPathTick: number;

  // Lifecycle & Core Actions
  initApp: () => Promise<void>;
  refreshDevices: () => Promise<void>;
  addToast: (kind: ToastItem["kind"], message: string) => void;
  dismissToast: (id: string) => void;

  // Panel & Tab actions
  setActivePanel: (panelId: string) => void;
  addPanel: (serial: string, initialPath?: string) => void;
  switchPanelSerial: (panelId: string, newSerial: string) => void;
  closePanel: (panelId: string) => void;
  addTab: (panelId: string, initialPath?: string) => void;
  closeTab: (panelId: string, tabId: string) => void;
  reopenClosedTab: () => void;
  setActiveTab: (panelId: string, tabId: string) => void;
  navigateTab: (
    panelId: string,
    tabId: string,
    path: string,
    opts?: {
      pushHistory?: boolean;
      bypassCache?: boolean;
      highlightPath?: string | null;
    }
  ) => Promise<void>;
  goBack: (panelId?: string, tabId?: string) => void;
  goForward: (panelId?: string, tabId?: string) => void;
  goUp: (panelId?: string, tabId?: string) => void;
  refreshTab: (
    panelId?: string,
    tabId?: string,
    bypassCache?: boolean
  ) => Promise<void>;
  refreshSerialPath: (serial: string, dirPath?: string) => void;
  toggleRoot: (panelId: string) => Promise<void>;
  toggleSidebar: (panelId: string) => void;

  // View / Selection actions
  setFilter: (panelId: string, tabId: string, filter: string) => void;
  setSort: (
    panelId: string,
    tabId: string,
    sortKey: TabState["sortKey"]
  ) => void;
  setSelection: (
    panelId: string,
    tabId: string,
    selectedPaths: string[],
    lastClickedPath?: string | null
  ) => void;
  clearHighlight: (panelId: string, tabId: string) => void;

  // File Operations
  copySelection: (panelId?: string, tabId?: string) => void;
  cutSelection: (panelId?: string, tabId?: string) => void;
  pasteToActive: (
    panelId?: string,
    tabId?: string,
    destDirOverride?: string
  ) => Promise<void>;
  deleteSelection: (panelId?: string, tabId?: string) => void;
  promptRename: (panelId: string, tabId: string, entry: FileEntry) => void;
  promptNewFile: (panelId?: string, tabId?: string) => void;
  promptNewFolder: (panelId?: string, tabId?: string) => void;
  openBatchRename: (panelId: string, tabId: string) => void;
  openCopyToFolder: (
    panelId: string,
    tabId: string,
    mode?: "copy" | "move"
  ) => void;
  moveOrCopyWithinDevice: (
    panelId: string,
    tabId: string,
    sourcePaths: string[],
    destDir: string,
    mode: "copy" | "move"
  ) => Promise<void>;
  transferCrossDevice: (
    sourcePanelId: string,
    destPanelId: string,
    sourcePaths: string[],
    destDir: string
  ) => Promise<void>;

  // Transfers & Host Integration
  startUploadFlow: (
    panelId: string,
    tabId: string,
    localPaths: string[],
    destDirOverride?: string
  ) => Promise<void>;
  executeUploadWithPlan: (
    panelId: string,
    tabId: string,
    localPaths: string[],
    remoteDestDir: string,
    plan: UploadPlanItem[]
  ) => Promise<void>;
  pickAndUploadFiles: (panelId?: string, tabId?: string) => Promise<void>;
  pickAndUploadFolder: (panelId?: string, tabId?: string) => Promise<void>;
  downloadSelection: (
    panelId?: string,
    tabId?: string,
    explicitPaths?: string[]
  ) => Promise<void>;
  openFileOnHost: (
    serial: string,
    remotePath: string,
    useRoot: boolean
  ) => Promise<void>;
  installApkFlow: (kind: "apk" | "xapk", serial?: string) => Promise<void>;

  // Dock & Preview
  setRightDock: (dock: RightDockMode) => void;
  openRightDock: (dock: Exclude<RightDockMode, null>) => void;
  bumpSnapshotTick: () => void;
  openPreview: (target: PreviewTarget) => void;
  navigateToSearchHit: (serial: string, fullPath: string, isDir: boolean) => void;

  // Bookmarks & Settings
  saveBookmarks: (data: BookmarkData) => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;

  // Tasks
  cancelTask: (taskId: string) => Promise<void>;
  dismissTask: (taskId: string) => void;

  // Modal controls
  setAppsDockTab: (tab: "all" | "cleaner") => void;
  setDockSerial: (serial: string | null) => void;
  setDockWidth: (width: number) => void;
  setDockFullWidth: (full: boolean) => void;
  setDeviceChooserOpen: (open: boolean) => void;
  setPermissionLintOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setAboutModalOpen: (open: boolean) => void;
  openBookmarkModal: (state: BookmarkModalState) => void;
  closeBookmarkModal: () => void;
  closeConflictModal: () => void;
  closeBatchRenameModal: () => void;
  closeCopyToFolderModal: () => void;
  openChmodModal: (panelId: string, tabId: string, item: FileEntry) => void;
  closeChmodModal: () => void;
  openPromptModal: (state: Omit<PromptModalState, "open">) => void;
  closePromptModal: () => void;
  openConfirmModal: (state: Omit<ConfirmModalState, "open">) => void;
  closeConfirmModal: () => void;

  // Focus triggers
  triggerFocusFilter: () => void;
  triggerFocusPath: () => void;
}

const DEFAULT_PATH = "/storage/emulated/0";
const CACHE_TTL_MS = 60_000;

let uidCounter = 0;
export function uid(prefix = "id"): string {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uidCounter.toString(36)}`;
}

function cacheKey(serial: string, useRoot: boolean, path: string): string {
  return `${serial}|${useRoot ? "1" : "0"}|${path}`;
}

function validateFileName(name: string): string | null {
  if (name === "." || name === "..") {
    return 'Name cannot be "." or ".."';
  }
  if (name.includes("/") || name.includes("\\")) {
    return 'Name cannot contain "/" or "\\"';
  }
  return null;
}

function createTab(initialPath: string): TabState {
  return {
    id: uid("tab"),
    path: initialPath,
    history: [initialPath],
    historyIndex: 0,
    entries: [],
    loading: true,
    error: null,
    elapsedMs: null,
    filter: "",
    selectedPaths: [],
    lastClickedPath: null,
    highlightPath: null,
    sortKey: "name",
    sortDir: "asc",
  };
}

interface PersistedWorkspace {
  rightDock?: RightDockMode;
  dockFullWidth?: boolean;
  sidebarOpen?: boolean;
  tabsBySerial?: Record<string, { paths: string[]; activeIndex: number }>;
}

const WORKSPACE_STORAGE_KEY = "de.workspace.v1";

function loadPersistedWorkspace(): PersistedWorkspace {
  try {
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as PersistedWorkspace;
  } catch {
    return {};
  }
}

function savePersistedWorkspace(patch: Partial<PersistedWorkspace>) {
  try {
    const cur = loadPersistedWorkspace();
    const next: PersistedWorkspace = {
      ...cur,
      ...patch,
      tabsBySerial: patch.tabsBySerial
        ? { ...(cur.tabsBySerial ?? {}), ...patch.tabsBySerial }
        : cur.tabsBySerial,
    };
    localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

function applyTheme(theme: "dark" | "light") {
  const root = document.documentElement;
  if (theme === "dark") {
    root.classList.add("dark");
    root.style.background = "#09090b";
  } else {
    root.classList.remove("dark");
    root.style.background = "#fafafa";
  }
  try {
    localStorage.setItem("de.theme", theme);
  } catch {
    // ignore
  }
}

function getActiveContext(
  state: ExplorerStore,
  panelId?: string,
  tabId?: string
): { panel: PanelState; tab: TabState } | null {
  const pid = panelId ?? state.activePanelId ?? state.panels[0]?.id;
  if (!pid) return null;
  const panel = state.panels.find((p) => p.id === pid);
  if (!panel) return null;
  const tid = tabId ?? panel.activeTabId ?? panel.tabs[0]?.id;
  const tab = panel.tabs.find((t) => t.id === tid);
  if (!tab) return null;
  return { panel, tab };
}

export function resolveOnlineSerial(
  state: ExplorerStore,
  preferredSerial?: string
): string | undefined {
  const onlineDevices = state.devices.filter((d) => d.state === "device");
  if (preferredSerial && onlineDevices.some((d) => d.serial === preferredSerial)) {
    return preferredSerial;
  }
  const activeSerial = getActiveContext(state)?.panel.serial;
  if (activeSerial && onlineDevices.some((d) => d.serial === activeSerial)) {
    return activeSerial;
  }
  return onlineDevices[0]?.serial;
}

let listenersRegistered = false;

export const useExplorerStore = create<ExplorerStore>((set, get) => ({
  initialized: false,
  devices: [],
  wirelessStatuses: {},
  snapshotTick: 0,
  panels: [],
  activePanelId: null,
  dirCache: {},
  clipboard: null,
  bookmarks: {
    version: 1,
    common: { folders: [], items: [] },
    devices: {},
  },
  settings: {
    theme: "dark",
    showHidden: false,
    defaultPath: DEFAULT_PATH,
  },
  tasks: {},
  taskPanelContext: {},
  rightDock: (() => {
    const saved = loadPersistedWorkspace().rightDock;
    return saved === "preview" ? null : saved ?? null;
  })(),
  appsDockTab: "all",
  dockSerial: null,
  dockWidth: (() => {
    try {
      const saved = Number(localStorage.getItem("de.dockWidth"));
      return Number.isFinite(saved) && saved >= 320 && saved <= 1200 ? saved : 460;
    } catch {
      return 460;
    }
  })(),
  dockFullWidth: Boolean(loadPersistedWorkspace().dockFullWidth),
  previewTarget: null,
  toasts: [],
  closedTabs: [],

  deviceChooserOpen: false,
  permissionLintOpen: false,
  commandPaletteOpen: false,
  aboutModalOpen: false,
  bookmarkModal: null,
  conflictModal: null,
  batchRenameModal: null,
  copyToFolderModal: null,
  chmodModal: { open: false, panelId: "", tabId: "", item: null },
  promptModal: null,
  confirmModal: null,

  focusFilterTick: 0,
  focusPathTick: 0,

  addToast: (kind, message) => {
    const id = uid("toast");
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message }] }));
    window.setTimeout(() => {
      get().dismissToast(id);
    }, kind === "error" ? 5500 : 3200);
  },

  dismissToast: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  initApp: async () => {
    if (get().initialized) return;
    set({ initialized: true });

    try {
      const [settings, bookmarks, devices] = await Promise.all([
        api.loadSettings().catch(() => ({
          theme: "dark" as const,
          showHidden: false,
          defaultPath: DEFAULT_PATH,
        })),
        api.loadBookmarks().catch(() => ({
          version: 1,
          common: { folders: [], items: [] },
          devices: {},
        })),
        api.listDevices().catch(() => [] as DeviceInfo[]),
      ]);

      applyTheme(settings.theme);
      set({ settings, bookmarks, devices });

      const online = devices.filter((d) => d.state === "device");
      if (online.length > 0 && get().panels.length === 0) {
        get().addPanel(online[0].serial);
      }
    } catch (err) {
      get().addToast("error", `Failed to initialize: ${String(err)}`);
    }

    if (!listenersRegistered) {
      listenersRegistered = true;

      api
        .onDevicesChanged((devices) => {
          const prevDevices = get().devices;
          const prevPanels = get().panels;
          const prevOnline = new Set(
            prevDevices.filter((d) => d.state === "device").map((d) => d.serial)
          );
          const transitionedOnline = devices
            .filter((d) => d.state === "device" && !prevOnline.has(d.serial))
            .map((d) => d.serial);

          if (transitionedOnline.length > 0) {
            const onlineSet = new Set(transitionedOnline);
            set((s) => {
              const nextCache: Record<string, DirCacheEntry> = {};
              for (const [k, v] of Object.entries(s.dirCache)) {
                const serialPart = k.split("|")[0];
                if (!onlineSet.has(serialPart)) {
                  nextCache[k] = v;
                }
              }
              return { devices, dirCache: nextCache };
            });
            for (const p of get().panels) {
              if (!onlineSet.has(p.serial)) continue;
              for (const t of p.tabs) {
                if (t.error != null) {
                  void get().navigateTab(p.id, t.id, t.path, {
                    pushHistory: false,
                    bypassCache: true,
                  });
                }
              }
            }
          } else {
            set({ devices });
          }

          const online = devices.filter((d) => d.state === "device");
          const onlineSerials = new Set(online.map((d) => d.serial));
          if (prevPanels.length === 0 && online.length > 0) {
            get().addPanel(online[0].serial);
          } else if (online.length > 0) {
            for (const p of get().panels) {
              if (onlineSerials.has(p.serial)) continue;
              const prevDev =
                prevDevices.find((d) => d.serial === p.serial) ??
                devices.find((d) => d.serial === p.serial);
              const matched =
                (prevDev?.physicalSerial
                  ? online.find(
                      (d) =>
                        d.physicalSerial &&
                        d.physicalSerial === prevDev.physicalSerial
                    )
                  : undefined) ??
                (prevDev?.model
                  ? online.find((d) => d.model && d.model === prevDev.model)
                  : undefined) ??
                (online.length === 1 ? online[0] : undefined);
              if (matched) {
                get().switchPanelSerial(p.id, matched.serial);
                const label = matched.model || matched.device || matched.serial;
                get().addToast(
                  "info",
                  `Switched panel to ${label} (${matched.serial})`
                );
              }
            }
          }
        })
        .catch(() => {});

      api
        .onWirelessStatus((ev) => {
          set((s) => ({
            wirelessStatuses: { ...s.wirelessStatuses, [ev.addr]: ev },
          }));
        })
        .catch(() => {});

      api
        .onTaskProgress((ev) => {
          set((s) => ({
            tasks: { ...s.tasks, [ev.taskId]: ev },
          }));

          if (
            ev.status === "completed" ||
            ev.status === "error" ||
            ev.status === "cancelled"
          ) {
            if (ev.status === "error" && ev.error) {
              get().addToast("error", `${ev.label}: ${ev.error}`);
            } else if (ev.status === "completed") {
              get().addToast("success", `Completed: ${ev.label}`);
              const ctx = get().taskPanelContext[ev.taskId];
              if (ctx) {
                get().refreshSerialPath(ctx.serial, ctx.path);
              } else {
                void get().refreshTab(undefined, undefined, true);
              }
            }

            if (ev.status !== "error") {
              window.setTimeout(() => {
                get().dismissTask(ev.taskId);
              }, 4500);
            }
          }
        })
        .catch(() => {});
    }
  },

  refreshDevices: async () => {
    try {
      const devices = await api.listDevices();
      set({ devices });
    } catch (err) {
      get().addToast("error", `Failed to list devices: ${String(err)}`);
    }
  },

  setActivePanel: (panelId) => {
    set({ activePanelId: panelId });
  },

  addPanel: (serial, initialPath) => {
    const ws = loadPersistedWorkspace();
    const savedTabs = !initialPath ? ws.tabsBySerial?.[serial] : undefined;
    const defaultStart = initialPath || get().settings.defaultPath || DEFAULT_PATH;
    const paths =
      savedTabs && savedTabs.paths.length > 0 ? savedTabs.paths : [defaultStart];
    const tabs = paths.map((p) => createTab(p));
    const activeIdx = savedTabs
      ? Math.max(0, Math.min(tabs.length - 1, savedTabs.activeIndex))
      : 0;
    const activeTab = tabs[activeIdx];
    const panelId = uid("panel");
    const newPanel: PanelState = {
      id: panelId,
      serial,
      useRoot: false,
      sidebarOpen: ws.sidebarOpen ?? true,
      tabs,
      activeTabId: activeTab.id,
    };

    set((s) => {
      const nextPanels = [...s.panels, newPanel];
      const adjusted =
        nextPanels.length > 1
          ? nextPanels.map((p) => ({ ...p, sidebarOpen: false }))
          : nextPanels;
      return {
        panels: adjusted,
        activePanelId: panelId,
      };
    });

    for (const t of tabs) {
      void get().navigateTab(panelId, t.id, t.path, {
        pushHistory: false,
        bypassCache: false,
      });
    }
  },

  switchPanelSerial: (panelId, newSerial) => {
    const panel = get().panels.find((p) => p.id === panelId);
    if (!panel || !newSerial || panel.serial === newSerial) return;
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === panelId ? { ...p, serial: newSerial } : p
      ),
    }));
    const updated = get().panels.find((p) => p.id === panelId);
    if (updated) {
      void get().refreshTab(panelId, updated.activeTabId, true);
    }
  },

  closePanel: (panelId) => {
    set((s) => {
      const remaining = s.panels.filter((p) => p.id !== panelId);
      const restored =
        remaining.length === 1
          ? remaining.map((p) => ({ ...p, sidebarOpen: true }))
          : remaining;
      const nextActive =
        s.activePanelId === panelId
          ? restored[restored.length - 1]?.id ?? null
          : s.activePanelId;
      return {
        panels: restored,
        activePanelId: nextActive,
      };
    });
  },

  addTab: (panelId, initialPath) => {
    const panel = get().panels.find((p) => p.id === panelId);
    if (!panel) return;
    const activeTab = panel.tabs.find((t) => t.id === panel.activeTabId);
    const startPath =
      initialPath ||
      activeTab?.path ||
      get().settings.defaultPath ||
      DEFAULT_PATH;
    const tab = createTab(startPath);

    set((s) => ({
      activePanelId: panelId,
      panels: s.panels.map((p) =>
        p.id === panelId
          ? { ...p, tabs: [...p.tabs, tab], activeTabId: tab.id }
          : p
      ),
    }));

    void get().navigateTab(panelId, tab.id, startPath, {
      pushHistory: false,
      bypassCache: false,
    });
  },

  closeTab: (panelId, tabId) => {
    const panel = get().panels.find((p) => p.id === panelId);
    if (!panel) return;
    const closing = panel.tabs.find((t) => t.id === tabId);

    if (closing) {
      set((s) => ({
        closedTabs: [
          ...s.closedTabs.slice(-19),
          { panelId, serial: panel.serial, path: closing.path },
        ],
      }));
    }

    if (panel.tabs.length <= 1) {
      get().closePanel(panelId);
      return;
    }

    set((s) => ({
      panels: s.panels.map((p) => {
        if (p.id !== panelId) return p;
        const idx = p.tabs.findIndex((t) => t.id === tabId);
        const nextTabs = p.tabs.filter((t) => t.id !== tabId);
        const nextActive =
          p.activeTabId === tabId
            ? nextTabs[Math.max(0, idx - 1)]?.id ?? nextTabs[0].id
            : p.activeTabId;
        return { ...p, tabs: nextTabs, activeTabId: nextActive };
      }),
    }));
  },

  reopenClosedTab: () => {
    const closed = get().closedTabs;
    if (closed.length === 0) return;
    const last = closed[closed.length - 1];
    set({ closedTabs: closed.slice(0, -1) });

    const targetPanel =
      get().panels.find((p) => p.id === last.panelId) ||
      get().panels.find((p) => p.serial === last.serial);
    if (targetPanel) {
      get().addTab(targetPanel.id, last.path);
    } else {
      get().addPanel(last.serial, last.path);
    }
  },

  setActiveTab: (panelId, tabId) => {
    set((s) => ({
      activePanelId: panelId,
      panels: s.panels.map((p) =>
        p.id === panelId ? { ...p, activeTabId: tabId } : p
      ),
    }));
  },

  navigateTab: async (panelId, tabId, rawPath, opts) => {
    const pushHistory = opts?.pushHistory ?? true;
    const bypassCache = opts?.bypassCache ?? false;
    const highlightPath = opts?.highlightPath ?? null;

    const panel = get().panels.find((p) => p.id === panelId);
    if (!panel) return;
    const path = rawPath.trim() || "/";
    const normalized =
      path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

    const key = cacheKey(panel.serial, panel.useRoot, normalized);
    const cached = get().dirCache[key];
    const hasFreshCache =
      !bypassCache && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS;

    set((s) => ({
      panels: s.panels.map((p) => {
        if (p.id !== panelId) return p;
        return {
          ...p,
          tabs: p.tabs.map((t) => {
            if (t.id !== tabId) return t;
            let history = t.history;
            let historyIndex = t.historyIndex;
            if (pushHistory && t.path !== normalized) {
              history = [...t.history.slice(0, t.historyIndex + 1), normalized];
              historyIndex = history.length - 1;
            }
            return {
              ...t,
              path: normalized,
              history,
              historyIndex,
              entries: cached ? cached.entries : t.entries,
              elapsedMs: cached ? cached.elapsedMs : t.elapsedMs,
              loading: !hasFreshCache,
              error: null,
              filter: t.path !== normalized ? "" : t.filter,
              selectedPaths: highlightPath ? [highlightPath] : [],
              lastClickedPath: highlightPath,
              highlightPath,
            };
          }),
        };
      }),
    }));

    if (hasFreshCache) return;

    try {
      const res = await api.listDirectory(
        panel.serial,
        normalized,
        panel.useRoot
      );
      set((s) => ({
        dirCache: {
          ...s.dirCache,
          [cacheKey(panel.serial, panel.useRoot, normalized)]: {
            entries: res.entries,
            elapsedMs: res.elapsedMs,
            fetchedAt: Date.now(),
          },
        },
        panels: s.panels.map((p) => {
          if (p.id !== panelId) return p;
          return {
            ...p,
            tabs: p.tabs.map((t) => {
              if (t.id !== tabId || t.path !== normalized) return t;
              return {
                ...t,
                entries: res.entries,
                elapsedMs: res.elapsedMs,
                loading: false,
                error: null,
              };
            }),
          };
        }),
      }));
    } catch (err) {
      const msg = String(err);
      set((s) => ({
        panels: s.panels.map((p) => {
          if (p.id !== panelId) return p;
          return {
            ...p,
            tabs: p.tabs.map((t) => {
              if (t.id !== tabId || t.path !== normalized) return t;
              return {
                ...t,
                loading: false,
                error: msg,
              };
            }),
          };
        }),
      }));
    }
  },

  goBack: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || ctx.tab.historyIndex <= 0) return;
    const nextIdx = ctx.tab.historyIndex - 1;
    const targetPath = ctx.tab.history[nextIdx];
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === ctx.panel.id
          ? {
              ...p,
              tabs: p.tabs.map((t) =>
                t.id === ctx.tab.id ? { ...t, historyIndex: nextIdx } : t
              ),
            }
          : p
      ),
    }));
    void get().navigateTab(ctx.panel.id, ctx.tab.id, targetPath, {
      pushHistory: false,
    });
  },

  goForward: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || ctx.tab.historyIndex >= ctx.tab.history.length - 1) return;
    const nextIdx = ctx.tab.historyIndex + 1;
    const targetPath = ctx.tab.history[nextIdx];
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === ctx.panel.id
          ? {
              ...p,
              tabs: p.tabs.map((t) =>
                t.id === ctx.tab.id ? { ...t, historyIndex: nextIdx } : t
              ),
            }
          : p
      ),
    }));
    void get().navigateTab(ctx.panel.id, ctx.tab.id, targetPath, {
      pushHistory: false,
    });
  },

  goUp: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || ctx.tab.path === "/") return;
    const parent = parentPosix(ctx.tab.path);
    void get().navigateTab(ctx.panel.id, ctx.tab.id, parent, {
      pushHistory: true,
    });
  },

  refreshTab: async (panelId, tabId, bypassCache = true) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    await get().navigateTab(ctx.panel.id, ctx.tab.id, ctx.tab.path, {
      pushHistory: false,
      bypassCache,
    });
  },

  refreshSerialPath: (serial, dirPath) => {
    const panels = get().panels.filter((p) => p.serial === serial);
    for (const p of panels) {
      for (const t of p.tabs) {
        if (!dirPath || t.path === dirPath) {
          void get().navigateTab(p.id, t.id, t.path, {
            pushHistory: false,
            bypassCache: true,
          });
        }
      }
    }
  },

  toggleRoot: async (panelId) => {
    const panel = get().panels.find((p) => p.id === panelId);
    if (!panel) return;
    const nextRoot = !panel.useRoot;
    if (nextRoot) {
      try {
        const ok = await api.enableRoot(panel.serial);
        if (!ok) {
          get().addToast(
            "info",
            "adb root returned non-root; attempting su fallback."
          );
        } else {
          get().addToast("success", "Root mode enabled");
        }
      } catch (err) {
        get().addToast("error", `Root enable failed: ${String(err)}`);
      }
    }
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === panelId ? { ...p, useRoot: nextRoot } : p
      ),
    }));
    const updated = get().panels.find((p) => p.id === panelId);
    if (updated) {
      void get().refreshTab(panelId, updated.activeTabId, true);
    }
  },

  toggleSidebar: (panelId) => {
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === panelId ? { ...p, sidebarOpen: !p.sidebarOpen } : p
      ),
    }));
  },

  setFilter: (panelId, tabId, filter) => {
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === panelId
          ? {
              ...p,
              tabs: p.tabs.map((t) =>
                t.id === tabId ? { ...t, filter } : t
              ),
            }
          : p
      ),
    }));
  },

  setSort: (panelId, tabId, sortKey) => {
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === panelId
          ? {
              ...p,
              tabs: p.tabs.map((t) => {
                if (t.id !== tabId) return t;
                const sortDir =
                  t.sortKey === sortKey && t.sortDir === "asc" ? "desc" : "asc";
                return { ...t, sortKey, sortDir };
              }),
            }
          : p
      ),
    }));
  },

  setSelection: (panelId, tabId, selectedPaths, lastClickedPath) => {
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === panelId
          ? {
              ...p,
              tabs: p.tabs.map((t) =>
                t.id === tabId
                  ? {
                      ...t,
                      selectedPaths,
                      lastClickedPath:
                        lastClickedPath !== undefined
                          ? lastClickedPath
                          : t.lastClickedPath,
                    }
                  : t
              ),
            }
          : p
      ),
    }));
  },

  clearHighlight: (panelId, tabId) => {
    set((s) => ({
      panels: s.panels.map((p) =>
        p.id === panelId
          ? {
              ...p,
              tabs: p.tabs.map((t) =>
                t.id === tabId ? { ...t, highlightPath: null } : t
              ),
            }
          : p
      ),
    }));
  },

  copySelection: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || ctx.tab.selectedPaths.length === 0) return;
    const selectedSet = new Set(ctx.tab.selectedPaths);
    const items = ctx.tab.entries.filter((e) => selectedSet.has(e.path));
    if (items.length === 0) return;
    set({
      clipboard: {
        mode: "copy",
        sourceSerial: ctx.panel.serial,
        sourceDir: ctx.tab.path,
        items,
      },
    });
    get().addToast(
      "info",
      `Copied ${items.length} item${items.length > 1 ? "s" : ""}`
    );
  },

  cutSelection: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || ctx.tab.selectedPaths.length === 0) return;
    const selectedSet = new Set(ctx.tab.selectedPaths);
    const items = ctx.tab.entries.filter((e) => selectedSet.has(e.path));
    if (items.length === 0) return;
    set({
      clipboard: {
        mode: "cut",
        sourceSerial: ctx.panel.serial,
        sourceDir: ctx.tab.path,
        items,
      },
    });
    get().addToast(
      "info",
      `Cut ${items.length} item${items.length > 1 ? "s" : ""}`
    );
  },

  pasteToActive: async (panelId, tabId, destDirOverride) => {
    const cb = get().clipboard;
    if (!cb || cb.items.length === 0) return;
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;

    const destDir = destDirOverride || ctx.tab.path;
    const sourcePaths = cb.items.map((i) => i.path);

    if (cb.sourceSerial === ctx.panel.serial) {
      try {
        if (cb.mode === "copy") {
          if (cb.sourceDir === destDir) {
            const existing = new Set(ctx.tab.entries.map((e) => e.name));
            for (const item of cb.items) {
              const newName = makeCopyName(item.name, existing);
              existing.add(newName);
              await api.copyOnDevice(
                ctx.panel.serial,
                [item.path],
                joinPosix(destDir, newName),
                ctx.panel.useRoot
              );
            }
          } else {
            await api.copyOnDevice(
              ctx.panel.serial,
              sourcePaths,
              destDir,
              ctx.panel.useRoot
            );
          }
          get().addToast("success", `Pasted ${cb.items.length} item(s)`);
        } else {
          if (cb.sourceDir === destDir) {
            set({ clipboard: null });
            get().addToast("info", "Items are already in this folder");
            return;
          }
          await api.moveOnDevice(
            ctx.panel.serial,
            sourcePaths,
            destDir,
            ctx.panel.useRoot
          );
          set({ clipboard: null });
          get().addToast("success", `Moved ${cb.items.length} item(s)`);
        }
        get().refreshSerialPath(ctx.panel.serial, destDir);
        if (cb.sourceDir !== destDir) {
          get().refreshSerialPath(cb.sourceSerial, cb.sourceDir);
        }
      } catch (err) {
        get().addToast("error", `Paste failed: ${String(err)}`);
      }
    } else {
      const sourcePanel = get().panels.find(
        (p) => p.serial === cb.sourceSerial
      );
      try {
        const taskId = await api.streamCrossDevice(
          cb.sourceSerial,
          ctx.panel.serial,
          sourcePaths,
          destDir,
          sourcePanel?.useRoot ?? false,
          ctx.panel.useRoot
        );
        set((s) => ({
          taskPanelContext: {
            ...s.taskPanelContext,
            [taskId]: { serial: ctx.panel.serial, path: destDir },
          },
        }));
      } catch (err) {
        get().addToast("error", `Cross-device transfer failed: ${String(err)}`);
      }
    }
  },

  deleteSelection: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || ctx.tab.selectedPaths.length === 0) return;
    const paths = [...ctx.tab.selectedPaths];
    const count = paths.length;
    const label =
      count === 1 ? baseNamePosix(paths[0]) : `${count} selected items`;

    get().openConfirmModal({
      title: "Delete from device",
      message: `Permanently delete ${label}? This action cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
      onConfirm: async () => {
        try {
          await api.deleteItems(ctx.panel.serial, paths, ctx.panel.useRoot);
          get().addToast("success", `Deleted ${label}`);
          await get().refreshTab(ctx.panel.id, ctx.tab.id, true);
        } catch (err) {
          get().addToast("error", `Delete failed: ${String(err)}`);
        }
      },
    });
  },

  promptRename: (panelId, tabId, entry) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    get().openPromptModal({
      title: "Rename",
      description: `Enter a new name for "${entry.name}"`,
      initialValue: entry.name,
      confirmLabel: "Rename",
      onConfirm: async (newName) => {
        const trimmed = newName.trim();
        if (!trimmed || trimmed === entry.name) return;
        const nameErr = validateFileName(trimmed);
        if (nameErr) {
          get().addToast("error", `Invalid name: ${nameErr}`);
          return;
        }
        const newPath = joinPosix(parentPosix(entry.path), trimmed);
        try {
          await api.renameItem(
            ctx.panel.serial,
            entry.path,
            newPath,
            ctx.panel.useRoot
          );
          get().addToast("success", `Renamed to ${trimmed}`);
          await get().refreshTab(ctx.panel.id, ctx.tab.id, true);
        } catch (err) {
          get().addToast("error", `Rename failed: ${String(err)}`);
        }
      },
    });
  },

  promptNewFile: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    get().openPromptModal({
      title: "New File",
      description: `Create an empty file in ${ctx.tab.path}`,
      placeholder: "untitled.txt",
      initialValue: "",
      confirmLabel: "Create",
      onConfirm: async (name) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        const nameErr = validateFileName(trimmed);
        if (nameErr) {
          get().addToast("error", `Invalid file name: ${nameErr}`);
          return;
        }
        try {
          await api.createFile(
            ctx.panel.serial,
            joinPosix(ctx.tab.path, trimmed),
            ctx.panel.useRoot
          );
          get().addToast("success", `Created ${trimmed}`);
          await get().refreshTab(ctx.panel.id, ctx.tab.id, true);
        } catch (err) {
          get().addToast("error", `Create file failed: ${String(err)}`);
        }
      },
    });
  },

  promptNewFolder: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    get().openPromptModal({
      title: "New Folder",
      description: `Create a new folder in ${ctx.tab.path}`,
      placeholder: "New Folder",
      initialValue: "",
      confirmLabel: "Create",
      onConfirm: async (name) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        const nameErr = validateFileName(trimmed);
        if (nameErr) {
          get().addToast("error", `Invalid folder name: ${nameErr}`);
          return;
        }
        try {
          await api.createFolder(
            ctx.panel.serial,
            joinPosix(ctx.tab.path, trimmed),
            ctx.panel.useRoot
          );
          get().addToast("success", `Created folder ${trimmed}`);
          await get().refreshTab(ctx.panel.id, ctx.tab.id, true);
        } catch (err) {
          get().addToast("error", `Create folder failed: ${String(err)}`);
        }
      },
    });
  },

  openBatchRename: (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || ctx.tab.selectedPaths.length < 2) return;
    const setPaths = new Set(ctx.tab.selectedPaths);
    const items = ctx.tab.entries.filter((e) => setPaths.has(e.path));
    set({
      batchRenameModal: {
        open: true,
        panelId: ctx.panel.id,
        tabId: ctx.tab.id,
        serial: ctx.panel.serial,
        useRoot: ctx.panel.useRoot,
        dirPath: ctx.tab.path,
        items,
      },
    });
  },

  openCopyToFolder: (panelId, tabId, mode = "copy") => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || ctx.tab.selectedPaths.length === 0) return;
    const setPaths = new Set(ctx.tab.selectedPaths);
    const items = ctx.tab.entries.filter((e) => setPaths.has(e.path));
    set({
      copyToFolderModal: {
        open: true,
        panelId: ctx.panel.id,
        tabId: ctx.tab.id,
        serial: ctx.panel.serial,
        useRoot: ctx.panel.useRoot,
        initialPath: ctx.tab.path,
        items,
        mode,
      },
    });
  },

  moveOrCopyWithinDevice: async (panelId, tabId, sourcePaths, destDir, mode) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx || sourcePaths.length === 0) return;
    try {
      if (mode === "move") {
        await api.moveOnDevice(
          ctx.panel.serial,
          sourcePaths,
          destDir,
          ctx.panel.useRoot
        );
        get().addToast("success", `Moved ${sourcePaths.length} item(s)`);
      } else {
        await api.copyOnDevice(
          ctx.panel.serial,
          sourcePaths,
          destDir,
          ctx.panel.useRoot
        );
        get().addToast("success", `Copied ${sourcePaths.length} item(s)`);
      }
      get().refreshSerialPath(ctx.panel.serial, ctx.tab.path);
      if (destDir !== ctx.tab.path) {
        get().refreshSerialPath(ctx.panel.serial, destDir);
      }
    } catch (err) {
      get().addToast("error", `Operation failed: ${String(err)}`);
    }
  },

  transferCrossDevice: async (
    sourcePanelId,
    destPanelId,
    sourcePaths,
    destDir
  ) => {
    const src = get().panels.find((p) => p.id === sourcePanelId);
    const dst = get().panels.find((p) => p.id === destPanelId);
    if (!src || !dst || sourcePaths.length === 0) return;
    try {
      const taskId = await api.streamCrossDevice(
        src.serial,
        dst.serial,
        sourcePaths,
        destDir,
        src.useRoot,
        dst.useRoot
      );
      set((s) => ({
        taskPanelContext: {
          ...s.taskPanelContext,
          [taskId]: { serial: dst.serial, path: destDir },
        },
      }));
    } catch (err) {
      get().addToast("error", `Cross-device transfer failed: ${String(err)}`);
    }
  },

  startUploadFlow: async (panelId, tabId, localPaths, destDirOverride) => {
    if (!localPaths || localPaths.length === 0) return;
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    const remoteDestDir = destDirOverride || ctx.tab.path;

    try {
      const conflicts = await api.inspectUploadConflicts(
        ctx.panel.serial,
        localPaths,
        remoteDestDir,
        ctx.panel.useRoot
      );
      if (conflicts.length > 0) {
        set({
          conflictModal: {
            open: true,
            panelId: ctx.panel.id,
            tabId: ctx.tab.id,
            serial: ctx.panel.serial,
            remoteDestDir,
            useRoot: ctx.panel.useRoot,
            localPaths,
            conflicts,
          },
        });
      } else {
        await get().executeUploadWithPlan(
          ctx.panel.id,
          ctx.tab.id,
          localPaths,
          remoteDestDir,
          []
        );
      }
    } catch (err) {
      get().addToast("error", `Upload check failed: ${String(err)}`);
    }
  },

  executeUploadWithPlan: async (
    panelId,
    tabId,
    localPaths,
    remoteDestDir,
    plan
  ) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    try {
      const taskId = await api.uploadItems(
        ctx.panel.serial,
        localPaths,
        remoteDestDir,
        plan,
        ctx.panel.useRoot
      );
      set((s) => ({
        taskPanelContext: {
          ...s.taskPanelContext,
          [taskId]: { serial: ctx.panel.serial, path: remoteDestDir },
        },
      }));
    } catch (err) {
      get().addToast("error", `Upload failed: ${String(err)}`);
    }
  },

  pickAndUploadFiles: async (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    const selected = await open({ multiple: true, directory: false });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length > 0) {
      await get().startUploadFlow(ctx.panel.id, ctx.tab.id, paths);
    }
  },

  pickAndUploadFolder: async (panelId, tabId) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    const selected = await open({ multiple: true, directory: true });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length > 0) {
      await get().startUploadFlow(ctx.panel.id, ctx.tab.id, paths);
    }
  },

  downloadSelection: async (panelId, tabId, explicitPaths) => {
    const ctx = getActiveContext(get(), panelId, tabId);
    if (!ctx) return;
    const remotePaths = explicitPaths ?? ctx.tab.selectedPaths;
    if (remotePaths.length === 0) return;

    const dest = await open({ directory: true, multiple: false });
    if (!dest || Array.isArray(dest)) return;

    try {
      await api.downloadItems(
        ctx.panel.serial,
        remotePaths,
        dest,
        ctx.panel.useRoot
      );
    } catch (err) {
      get().addToast("error", `Download failed: ${String(err)}`);
    }
  },

  openFileOnHost: async (serial, remotePath, useRoot) => {
    try {
      get().addToast("info", `Opening ${baseNamePosix(remotePath)}...`);
      await api.openOnHost(serial, remotePath, useRoot);
    } catch (err) {
      get().addToast("error", `Open failed: ${String(err)}`);
    }
  },

  installApkFlow: async (kind, serial) => {
    const initialSerial = resolveOnlineSerial(get(), serial);
    if (!initialSerial) {
      get().addToast("error", "No connected device available");
      return;
    }

    const selected = await open({
      multiple: false,
      directory: false,
      filters: [
        {
          name: kind === "apk" ? "Android Package" : "XAPK Bundle",
          extensions: kind === "apk" ? ["apk"] : ["xapk", "apkm", "zip"],
        },
      ],
    });
    if (!selected || Array.isArray(selected)) return;

    const targetSerial = resolveOnlineSerial(get(), serial) ?? initialSerial;
    try {
      if (kind === "apk") {
        await api.installApk(targetSerial, selected);
      } else {
        await api.installXapk(targetSerial, selected);
      }
    } catch (err) {
      get().addToast("error", `Install failed: ${String(err)}`);
    }
  },

  setRightDock: (dock) => {
    set((s) => {
      const next = s.rightDock === dock ? null : dock;
      savePersistedWorkspace({
        rightDock: next === "preview" ? null : next,
        ...(next === null ? { dockFullWidth: false } : {}),
      });
      return {
        rightDock: next,
        ...(next === null ? { dockFullWidth: false } : {}),
      };
    });
  },

  openRightDock: (dock) => {
    savePersistedWorkspace({
      rightDock: dock === "preview" ? null : dock,
    });
    set({ rightDock: dock });
  },

  bumpSnapshotTick: () => set((s) => ({ snapshotTick: s.snapshotTick + 1 })),

  openPreview: (target) => {
    set({
      previewTarget: target,
      rightDock: "preview",
    });
  },

  navigateToSearchHit: (serial, fullPath, isDir) => {
    const panel = get().panels.find((p) => p.serial === serial);
    if (!panel) {
      get().addPanel(serial, isDir ? fullPath : parentPosix(fullPath));
      return;
    }
    const targetDir = isDir ? fullPath : parentPosix(fullPath);
    set({ activePanelId: panel.id });
    void get().navigateTab(panel.id, panel.activeTabId, targetDir, {
      pushHistory: true,
      highlightPath: isDir ? null : fullPath,
    });
  },

  saveBookmarks: async (data) => {
    set({ bookmarks: data });
    try {
      await api.saveBookmarks(data);
    } catch (err) {
      get().addToast("error", `Failed to save bookmarks: ${String(err)}`);
    }
  },

  updateSettings: async (patch) => {
    const next = { ...get().settings, ...patch };
    applyTheme(next.theme);
    set({ settings: next });
    try {
      await api.saveSettings(next);
    } catch (err) {
      get().addToast("error", `Failed to save settings: ${String(err)}`);
    }
  },

  cancelTask: async (taskId) => {
    try {
      await api.cancelTask(taskId);
    } catch (err) {
      get().addToast("error", `Cancel failed: ${String(err)}`);
    }
  },

  dismissTask: (taskId) => {
    set((s) => {
      const next = { ...s.tasks };
      delete next[taskId];
      const nextCtx = { ...s.taskPanelContext };
      delete nextCtx[taskId];
      return { tasks: next, taskPanelContext: nextCtx };
    });
  },

  setAppsDockTab: (tab) => set({ appsDockTab: tab }),
  setDockSerial: (serial) => set({ dockSerial: serial }),
  setDockWidth: (width) => {
    const clamped = Math.max(320, Math.min(1200, Math.round(width)));
    try {
      localStorage.setItem("de.dockWidth", String(clamped));
    } catch {
      // ignore
    }
    set({ dockWidth: clamped });
  },
  setDockFullWidth: (full) => {
    savePersistedWorkspace({ dockFullWidth: full });
    set({ dockFullWidth: full });
  },
  setDeviceChooserOpen: (open) => set({ deviceChooserOpen: open }),
  setPermissionLintOpen: (open) => set({ permissionLintOpen: open }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setAboutModalOpen: (open) => set({ aboutModalOpen: open }),
  openBookmarkModal: (state) => set({ bookmarkModal: state }),
  closeBookmarkModal: () => set({ bookmarkModal: null }),
  closeConflictModal: () => set({ conflictModal: null }),
  closeBatchRenameModal: () => set({ batchRenameModal: null }),
  closeCopyToFolderModal: () => set({ copyToFolderModal: null }),
  openChmodModal: (panelId, tabId, item) =>
    set({ chmodModal: { open: true, panelId, tabId, item } }),
  closeChmodModal: () =>
    set({ chmodModal: { open: false, panelId: "", tabId: "", item: null } }),
  openPromptModal: (state) => set({ promptModal: { ...state, open: true } }),
  closePromptModal: () => set({ promptModal: null }),
  openConfirmModal: (state) => set({ confirmModal: { ...state, open: true } }),
  closeConfirmModal: () => set({ confirmModal: null }),

  triggerFocusFilter: () =>
    set((s) => ({ focusFilterTick: s.focusFilterTick + 1 })),
  triggerFocusPath: () => set((s) => ({ focusPathTick: s.focusPathTick + 1 })),
}));

// Automatically persist open tabs per device & sidebar state across restarts
let persistTimer: number | null = null;
let lastPersistedRef = "";
useExplorerStore.subscribe((state, prev) => {
  if (state.panels === prev.panels || state.panels.length === 0) return;
  if (persistTimer !== null) window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    const currentPanels = useExplorerStore.getState().panels;
    const tabsBySerial: Record<string, { paths: string[]; activeIndex: number }> = {};
    for (const p of currentPanels) {
      const paths = p.tabs.map((t) => t.path).filter(Boolean);
      if (paths.length > 0) {
        const activeIdx = Math.max(
          0,
          p.tabs.findIndex((t) => t.id === p.activeTabId)
        );
        tabsBySerial[p.serial] = { paths, activeIndex: activeIdx };
      }
    }
    const singlePanel = currentPanels.length === 1;
    const patch: Partial<PersistedWorkspace> = {
      tabsBySerial,
      ...(singlePanel ? { sidebarOpen: currentPanels[0].sidebarOpen } : {}),
    };
    const snapshot = JSON.stringify(patch);
    if (snapshot === lastPersistedRef) return;
    lastPersistedRef = snapshot;
    savePersistedWorkspace(patch);
  }, 300);
});

export function buildUploadPlan(
  conflicts: ConflictItem[],
  actions: Record<string, ConflictAction>
): UploadPlanItem[] {
  return conflicts.map((c) => ({
    localPath: c.localPath,
    remotePath: c.remotePath,
    action: actions[c.localPath] ?? "overwrite",
  }));
}

export function getDeviceBookmarkScope(
  bookmarks: BookmarkData,
  serial: string
) {
  return bookmarks.devices[serial] ?? { folders: [], items: [] };
}

export function upsertBookmarkItem(
  bookmarks: BookmarkData,
  scope: "common" | "device",
  serial: string,
  item: BookmarkItem
): BookmarkData {
  const next: BookmarkData = {
    version: bookmarks.version,
    common: {
      folders: [...bookmarks.common.folders],
      items: [...bookmarks.common.items],
    },
    devices: { ...bookmarks.devices },
  };

  if (scope === "common") {
    const idx = next.common.items.findIndex((i) => i.id === item.id);
    if (idx >= 0) next.common.items[idx] = item;
    else next.common.items.push(item);
  } else {
    const cur = next.devices[serial] ?? { folders: [], items: [] };
    const items = [...cur.items];
    const idx = items.findIndex((i) => i.id === item.id);
    if (idx >= 0) items[idx] = item;
    else items.push(item);
    next.devices[serial] = { folders: [...cur.folders], items };
  }
  return next;
}
