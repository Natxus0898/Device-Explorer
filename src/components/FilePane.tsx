import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FilePlus,
  FileText,
  FileVideo,
  Folder,
  FolderInput,
  FolderPlus,
  FolderUp,
  Link2,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Send,
  Shield,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  baseNamePosix,
  formatBytes,
  formatDate,
  getExt,
  joinPosix,
  parentPosix,
  sortEntries,
} from "../lib/format";
import { useExplorerStore } from "../store/useExplorerStore";
import type { FileEntry, PanelState, TabState } from "../types";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic"]);
const VIDEO_EXTS = new Set(["mp4", "mkv", "mov", "avi", "webm", "3gp"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "flac", "aac", "m4a"]);
const ARCHIVE_EXTS = new Set(["zip", "tar", "gz", "7z", "rar", "xz", "bz2", "tgz"]);
const CODE_EXTS = new Set([
  "js", "ts", "tsx", "jsx", "py", "rs", "go", "java", "kt", "c", "cpp", "h",
  "json", "xml", "yaml", "yml", "toml", "sh", "html", "css", "sql", "prop",
]);
const TEXT_EXTS = new Set(["txt", "md", "log", "csv", "ini", "cfg", "conf"]);

function renderFileIcon(entry: FileEntry) {
  if (entry.isSymlink) {
    return <Link2 className="w-4 h-4 text-cyan-500 shrink-0" />;
  }
  if (entry.isDir) {
    return <Folder className="w-4 h-4 text-amber-500 fill-amber-500/15 shrink-0" />;
  }
  const ext = getExt(entry.name);
  if (ext === "apk" || ext === "xapk" || ext === "apkm") {
    return <Package className="w-4 h-4 text-emerald-500 shrink-0" />;
  }
  if (IMAGE_EXTS.has(ext)) {
    return <FileImage className="w-4 h-4 text-pink-500 shrink-0" />;
  }
  if (VIDEO_EXTS.has(ext)) {
    return <FileVideo className="w-4 h-4 text-purple-500 shrink-0" />;
  }
  if (AUDIO_EXTS.has(ext)) {
    return <FileAudio className="w-4 h-4 text-fuchsia-500 shrink-0" />;
  }
  if (ARCHIVE_EXTS.has(ext)) {
    return <FileArchive className="w-4 h-4 text-orange-500 shrink-0" />;
  }
  if (CODE_EXTS.has(ext)) {
    return <FileCode className="w-4 h-4 text-sky-500 shrink-0" />;
  }
  if (ext === "pdf") {
    return <FileText className="w-4 h-4 text-rose-500 shrink-0" />;
  }
  if (TEXT_EXTS.has(ext)) {
    return <FileText className="w-4 h-4 text-blue-400 shrink-0" />;
  }
  return <File className="w-4 h-4 text-zinc-400 shrink-0" />;
}

interface DragPayload {
  sourcePanelId: string;
  sourceSerial: string;
  paths: string[];
}

let currentDragPayload: DragPayload | null = null;

export const FilePane: React.FC<{ panel: PanelState; tab: TabState }> = ({
  panel,
  tab,
}) => {
  const settings = useExplorerStore((s) => s.settings);
  const devices = useExplorerStore((s) => s.devices);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const clipboard = useExplorerStore((s) => s.clipboard);
  const focusFilterTick = useExplorerStore((s) => s.focusFilterTick);
  const focusPathTick = useExplorerStore((s) => s.focusPathTick);

  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const goBack = useExplorerStore((s) => s.goBack);
  const goForward = useExplorerStore((s) => s.goForward);
  const goUp = useExplorerStore((s) => s.goUp);
  const refreshTab = useExplorerStore((s) => s.refreshTab);
  const setFilter = useExplorerStore((s) => s.setFilter);
  const setSort = useExplorerStore((s) => s.setSort);
  const setSelection = useExplorerStore((s) => s.setSelection);
  const copySelection = useExplorerStore((s) => s.copySelection);
  const cutSelection = useExplorerStore((s) => s.cutSelection);
  const pasteToActive = useExplorerStore((s) => s.pasteToActive);
  const deleteSelection = useExplorerStore((s) => s.deleteSelection);
  const promptRename = useExplorerStore((s) => s.promptRename);
  const promptNewFile = useExplorerStore((s) => s.promptNewFile);
  const promptNewFolder = useExplorerStore((s) => s.promptNewFolder);
  const openBatchRename = useExplorerStore((s) => s.openBatchRename);
  const openCopyToFolder = useExplorerStore((s) => s.openCopyToFolder);
  const moveOrCopyWithinDevice = useExplorerStore((s) => s.moveOrCopyWithinDevice);
  const transferCrossDevice = useExplorerStore((s) => s.transferCrossDevice);
  const pickAndUploadFiles = useExplorerStore((s) => s.pickAndUploadFiles);
  const pickAndUploadFolder = useExplorerStore((s) => s.pickAndUploadFolder);
  const startUploadFlow = useExplorerStore((s) => s.startUploadFlow);
  const downloadSelection = useExplorerStore((s) => s.downloadSelection);
  const openFileOnHost = useExplorerStore((s) => s.openFileOnHost);
  const openPreview = useExplorerStore((s) => s.openPreview);
  const openBookmarkModal = useExplorerStore((s) => s.openBookmarkModal);
  const openChmodModal = useExplorerStore((s) => s.openChmodModal);
  const addToast = useExplorerStore((s) => s.addToast);
  const updateSettings = useExplorerStore((s) => s.updateSettings);

  const scrollRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const selectAllCheckboxRef = useRef<HTMLInputElement>(null);
  const shiftAnchorRef = useRef<string | null>(null);
  const typeAheadQueryRef = useRef("");
  const lastTypedAtRef = useRef(0);
  const typeAheadTimerRef = useRef<number | null>(null);

  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState(tab.path);
  const [pathSuggestion, setPathSuggestion] = useState("");
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [typeAheadQuery, setTypeAheadQuery] = useState("");
  const [typeAheadMatchInfo, setTypeAheadMatchInfo] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [crumbMenu, setCrumbMenu] = useState<{
    x: number;
    y: number;
    path: string;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    entry: FileEntry | null;
  } | null>(null);

  const clearTypeAhead = useCallback(() => {
    if (typeAheadTimerRef.current !== null) {
      window.clearTimeout(typeAheadTimerRef.current);
      typeAheadTimerRef.current = null;
    }
    typeAheadQueryRef.current = "";
    setTypeAheadQuery("");
    setTypeAheadMatchInfo(null);
  }, []);

  useEffect(() => {
    setPathDraft(tab.path);
    setEditingPath(false);
    setPathSuggestion("");
    shiftAnchorRef.current = null;
    clearTypeAhead();
  }, [tab.path, tab.id, clearTypeAhead]);

  useEffect(() => {
    return () => {
      if (typeAheadTimerRef.current !== null) {
        window.clearTimeout(typeAheadTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (focusFilterTick > 0 && activePanelId === panel.id) {
      filterInputRef.current?.focus();
      filterInputRef.current?.select();
    }
  }, [focusFilterTick, activePanelId, panel.id]);

  useEffect(() => {
    if (focusPathTick > 0 && activePanelId === panel.id) {
      setEditingPath(true);
      setPathDraft(tab.path);
    }
  }, [focusPathTick, activePanelId, panel.id, tab.path]);

  useEffect(() => {
    if (editingPath) {
      window.setTimeout(() => {
        pathInputRef.current?.focus();
        pathInputRef.current?.select();
      }, 0);
    }
  }, [editingPath]);

  useEffect(() => {
    if (!editingPath || !pathDraft.startsWith("/")) {
      setPathSuggestion("");
      return;
    }
    const lastSlash = pathDraft.lastIndexOf("/");
    const dir = lastSlash <= 0 ? "/" : pathDraft.slice(0, lastSlash);
    const prefix = pathDraft.slice(lastSlash + 1).toLowerCase();
    if (!prefix) {
      setPathSuggestion("");
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const key = `${panel.serial}|${panel.useRoot ? "1" : "0"}|${dir}`;
        const cached = useExplorerStore.getState().dirCache[key];
        const entries = cached
          ? cached.entries
          : (await api.listDirectory(panel.serial, dir, panel.useRoot)).entries;
        if (cancelled) return;
        const match = entries.find(
          (e) => e.isDir && e.name.toLowerCase().startsWith(prefix)
        );
        if (match) {
          setPathSuggestion(joinPosix(dir, match.name));
        } else {
          setPathSuggestion("");
        }
      } catch {
        if (!cancelled) setPathSuggestion("");
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [editingPath, pathDraft, panel.serial, panel.useRoot]);

  useEffect(() => {
    if (!contextMenu && !crumbMenu) return;
    const close = () => {
      setContextMenu(null);
      setCrumbMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [contextMenu, crumbMenu]);

  useEffect(() => {
    if (!newMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (newMenuRef.current && !newMenuRef.current.contains(e.target as Node)) {
        setNewMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [newMenuOpen]);

  const handleUploadClick = async () => {
    try {
      const picked = await open({ multiple: true });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      if (paths.length > 0) {
        void startUploadFlow(panel.id, tab.id, paths);
      }
    } catch (err) {
      addToast("error", `Failed to pick files: ${String(err)}`);
    }
  };

  const visibleEntries = useMemo(() => {
    const q = tab.filter.trim().toLowerCase();
    const filtered = tab.entries.filter((e) => {
      if (!settings.showHidden && e.name.startsWith(".")) return false;
      if (q && !e.name.toLowerCase().includes(q)) return false;
      return true;
    });
    return sortEntries(filtered, tab.sortKey, tab.sortDir);
  }, [tab.entries, tab.filter, tab.sortKey, tab.sortDir, settings.showHidden]);

  const hasParentRow = tab.path !== "/";
  const totalRows = visibleEntries.length + (hasParentRow ? 1 : 0);

  const rowVirtualizer = useVirtualizer({
    count: totalRows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 30,
    overscan: 20,
  });

  useEffect(() => {
    if (!tab.highlightPath) return;
    const idx = visibleEntries.findIndex((e) => e.path === tab.highlightPath);
    if (idx >= 0) {
      rowVirtualizer.scrollToIndex(idx + (hasParentRow ? 1 : 0), {
        align: "center",
      });
    }
  }, [tab.highlightPath, visibleEntries, hasParentRow, rowVirtualizer]);

  const selectedSet = useMemo(
    () => new Set(tab.selectedPaths),
    [tab.selectedPaths]
  );

  const selectedItems = useMemo(
    () => tab.entries.filter((e) => selectedSet.has(e.path)),
    [tab.entries, selectedSet]
  );

  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, e) => sum + (e.isDir ? 0 : e.size), 0),
    [selectedItems]
  );

  const visibleSelectedCount = useMemo(
    () => visibleEntries.reduce((n, e) => n + (selectedSet.has(e.path) ? 1 : 0), 0),
    [visibleEntries, selectedSet]
  );

  const allVisibleSelected =
    visibleEntries.length > 0 && visibleSelectedCount === visibleEntries.length;
  const someVisibleSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < visibleEntries.length;

  useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const toggleSelectAllVisible = () => {
    shiftAnchorRef.current = null;
    if (allVisibleSelected) {
      setSelection(panel.id, tab.id, [], null);
    } else {
      const allPaths = visibleEntries.map((e) => e.path);
      setSelection(
        panel.id,
        tab.id,
        allPaths,
        allPaths[allPaths.length - 1] ?? null
      );
    }
  };

  const toggleRowCheckbox = (entry: FileEntry) => {
    shiftAnchorRef.current = null;
    const next = selectedSet.has(entry.path)
      ? tab.selectedPaths.filter((p) => p !== entry.path)
      : [...tab.selectedPaths, entry.path];
    setSelection(panel.id, tab.id, next, entry.path);
  };

  const syncLivePreview = useCallback(
    (entry: FileEntry) => {
      if (entry.isDir) return;
      if (useExplorerStore.getState().rightDock === "preview") {
        openPreview({
          serial: panel.serial,
          path: entry.path,
          name: entry.name,
          useRoot: panel.useRoot,
        });
      }
    },
    [openPreview, panel.serial, panel.useRoot]
  );

  useEffect(() => {
    if (activePanelId !== panel.id) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (inInput || editingPath) return;

      const state = useExplorerStore.getState();
      if (state.rightDock && state.dockFullWidth) return;

      const anyModalOpen = Boolean(
        state.deviceChooserOpen ||
          state.permissionLintOpen ||
          state.commandPaletteOpen ||
          state.aboutModalOpen ||
          state.bookmarkModal ||
          state.conflictModal ||
          state.batchRenameModal ||
          state.copyToFolderModal ||
          state.chmodModal.open ||
          state.promptModal ||
          state.confirmModal
      );
      const inMirrorStage = Boolean(
        target?.closest('[data-mirror-stage="true"]')
      );
      if (anyModalOpen || inMirrorStage) return;

      const ctrl = e.ctrlKey || e.metaKey;

      // Ctrl/Cmd + A: select all visible entries
      if (ctrl && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        shiftAnchorRef.current = null;
        const allPaths = visibleEntries.map((x) => x.path);
        setSelection(
          panel.id,
          tab.id,
          allPaths,
          allPaths[allPaths.length - 1] ?? null
        );
        return;
      }

      // Escape cascade: type-ahead -> filter -> selection
      if (e.key === "Escape") {
        if (typeAheadQueryRef.current) {
          e.preventDefault();
          clearTypeAhead();
          return;
        }
        if (tab.filter) {
          e.preventDefault();
          setFilter(panel.id, tab.id, "");
          return;
        }
        if (tab.selectedPaths.length > 0) {
          e.preventDefault();
          shiftAnchorRef.current = null;
          setSelection(panel.id, tab.id, [], null);
          return;
        }
        return;
      }

      // Enter: open single selected folder or file
      if (e.key === "Enter" && !ctrl && !e.altKey && !e.shiftKey) {
        if (selectedItems.length === 1) {
          e.preventDefault();
          const item = selectedItems[0];
          if (item.isDir) {
            void navigateTab(panel.id, tab.id, item.path, {
              pushHistory: true,
            });
          } else {
            void openFileOnHost(panel.serial, item.path, panel.useRoot);
          }
        }
        return;
      }

      // ArrowUp / ArrowDown / Home / End navigation
      if (
        (e.key === "ArrowDown" ||
          e.key === "ArrowUp" ||
          e.key === "Home" ||
          e.key === "End") &&
        !ctrl &&
        !e.altKey
      ) {
        if (visibleEntries.length === 0) return;
        e.preventDefault();
        clearTypeAhead();

        let curIdx = tab.lastClickedPath
          ? visibleEntries.findIndex((x) => x.path === tab.lastClickedPath)
          : -1;
        if (curIdx < 0 && tab.selectedPaths.length > 0) {
          for (let i = tab.selectedPaths.length - 1; i >= 0; i -= 1) {
            const found = visibleEntries.findIndex(
              (x) => x.path === tab.selectedPaths[i]
            );
            if (found >= 0) {
              curIdx = found;
              break;
            }
          }
        }

        let nextIdx: number;
        if (e.key === "Home") {
          nextIdx = 0;
        } else if (e.key === "End") {
          nextIdx = visibleEntries.length - 1;
        } else if (e.key === "ArrowDown") {
          nextIdx =
            curIdx < 0 ? 0 : Math.min(visibleEntries.length - 1, curIdx + 1);
        } else {
          nextIdx =
            curIdx < 0 ? visibleEntries.length - 1 : Math.max(0, curIdx - 1);
        }

        const nextEntry = visibleEntries[nextIdx];
        if (!nextEntry) return;

        if (e.shiftKey) {
          let anchorPath = shiftAnchorRef.current;
          let anchorIdx = anchorPath
            ? visibleEntries.findIndex((x) => x.path === anchorPath)
            : -1;
          if (anchorIdx < 0) {
            anchorIdx = curIdx >= 0 ? curIdx : nextIdx;
            anchorPath = visibleEntries[anchorIdx].path;
            shiftAnchorRef.current = anchorPath;
          }
          const [start, end] =
            anchorIdx < nextIdx ? [anchorIdx, nextIdx] : [nextIdx, anchorIdx];
          const range = visibleEntries.slice(start, end + 1).map((x) => x.path);
          setSelection(panel.id, tab.id, range, nextEntry.path);
        } else {
          shiftAnchorRef.current = null;
          setSelection(panel.id, tab.id, [nextEntry.path], nextEntry.path);
          syncLivePreview(nextEntry);
        }

        rowVirtualizer.scrollToIndex(nextIdx + (hasParentRow ? 1 : 0), {
          align: "auto",
        });
        return;
      }

      // Type-ahead file locate
      if (e.key.length === 1 && !ctrl && !e.altKey) {
        const now = Date.now();
        const prevTypedAt = lastTypedAtRef.current;
        const prevQuery = typeAheadQueryRef.current;

        if (e.key === " ") {
          if (prevQuery.length === 0 || now - prevTypedAt >= 1000) {
            return;
          }
        }

        if (visibleEntries.length === 0) return;

        e.preventDefault();
        lastTypedAtRef.current = now;
        (
          window as unknown as { __deLastTypeAheadMs?: number }
        ).__deLastTypeAheadMs = now;

        const charLower = e.key.toLowerCase();
        const expired = now - prevTypedAt > 1100;
        const isRepeatSingleChar =
          !expired && prevQuery.length === 1 && prevQuery === charLower;

        const nextQuery = isRepeatSingleChar
          ? charLower
          : (expired ? "" : prevQuery) + charLower;

        const findMatches = (q: string): number[] => {
          const prefixIndices: number[] = [];
          const subIndices: number[] = [];
          for (let i = 0; i < visibleEntries.length; i += 1) {
            const lowerName = visibleEntries[i].name.toLowerCase();
            if (lowerName.startsWith(q)) {
              prefixIndices.push(i);
            } else if (lowerName.includes(q)) {
              subIndices.push(i);
            }
          }
          return prefixIndices.length > 0 ? prefixIndices : subIndices;
        };

        const matches = findMatches(nextQuery);
        typeAheadQueryRef.current = nextQuery;
        setTypeAheadQuery(nextQuery);

        if (typeAheadTimerRef.current !== null) {
          window.clearTimeout(typeAheadTimerRef.current);
        }
        typeAheadTimerRef.current = window.setTimeout(() => {
          clearTypeAhead();
        }, 1100);

        if (matches.length === 0) {
          setTypeAheadMatchInfo({ current: 0, total: 0 });
          return;
        }

        let matchPos = 0;
        if (isRepeatSingleChar && tab.selectedPaths.length === 1) {
          const currentSelectedIdx = visibleEntries.findIndex(
            (x) => x.path === tab.selectedPaths[0]
          );
          const posInMatches = matches.indexOf(currentSelectedIdx);
          if (posInMatches >= 0) {
            matchPos = (posInMatches + 1) % matches.length;
          }
        }

        const entryIdx = matches[matchPos];
        const matchedEntry = visibleEntries[entryIdx];
        setTypeAheadMatchInfo({ current: matchPos + 1, total: matches.length });

        if (matchedEntry) {
          shiftAnchorRef.current = null;
          setSelection(panel.id, tab.id, [matchedEntry.path], matchedEntry.path);
          rowVirtualizer.scrollToIndex(entryIdx + (hasParentRow ? 1 : 0), {
            align: "auto",
          });
          syncLivePreview(matchedEntry);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activePanelId,
    panel.id,
    panel.serial,
    panel.useRoot,
    tab.id,
    tab.filter,
    tab.selectedPaths,
    tab.lastClickedPath,
    editingPath,
    visibleEntries,
    selectedItems,
    hasParentRow,
    rowVirtualizer,
    setSelection,
    setFilter,
    navigateTab,
    openFileOnHost,
    clearTypeAhead,
    syncLivePreview,
  ]);

  const cutPathSet = useMemo(() => {
    if (clipboard?.mode !== "cut" || clipboard.sourceSerial !== panel.serial) {
      return null;
    }
    return new Set(clipboard.items.map((i) => i.path));
  }, [clipboard, panel.serial]);

  const breadcrumbs = useMemo(() => {
    const segs = tab.path.split("/").filter(Boolean);
    const list: Array<{ label: string; path: string }> = [
      { label: "/", path: "/" },
    ];
    let acc = "";
    for (const seg of segs) {
      acc += `/${seg}`;
      list.push({ label: seg, path: acc });
    }
    return list;
  }, [tab.path]);

  const handleRowClick = (entry: FileEntry, e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey && tab.lastClickedPath) {
      const lastIdx = visibleEntries.findIndex(
        (x) => x.path === tab.lastClickedPath
      );
      const curIdx = visibleEntries.findIndex((x) => x.path === entry.path);
      if (lastIdx >= 0 && curIdx >= 0) {
        const [start, end] =
          lastIdx < curIdx ? [lastIdx, curIdx] : [curIdx, lastIdx];
        const range = visibleEntries.slice(start, end + 1).map((x) => x.path);
        setSelection(panel.id, tab.id, range, tab.lastClickedPath);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      shiftAnchorRef.current = null;
      const next = selectedSet.has(entry.path)
        ? tab.selectedPaths.filter((p) => p !== entry.path)
        : [...tab.selectedPaths, entry.path];
      setSelection(panel.id, tab.id, next, entry.path);
      return;
    }
    shiftAnchorRef.current = null;
    setSelection(panel.id, tab.id, [entry.path], entry.path);
  };

  const handleRowDoubleClick = (entry: FileEntry) => {
    if (entry.isDir) {
      void navigateTab(panel.id, tab.id, entry.path, { pushHistory: true });
    } else {
      void openFileOnHost(panel.serial, entry.path, panel.useRoot);
    }
  };

  const handleDragStart = (entry: FileEntry, e: React.DragEvent) => {
    const paths = selectedSet.has(entry.path)
      ? tab.selectedPaths
      : [entry.path];
    currentDragPayload = {
      sourcePanelId: panel.id,
      sourceSerial: panel.serial,
      paths,
    };
    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("text/plain", JSON.stringify(currentDragPayload));
  };

  const handleDropOnDest = (destDir: string, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetPath(null);
    const payload = currentDragPayload;
    currentDragPayload = null;
    if (!payload || payload.paths.length === 0) return;
    if (payload.paths.includes(destDir)) return;

    if (payload.sourceSerial === panel.serial) {
      const mode = e.ctrlKey ? "copy" : "move";
      void moveOrCopyWithinDevice(panel.id, tab.id, payload.paths, destDir, mode);
    } else {
      void transferCrossDevice(
        payload.sourcePanelId,
        panel.id,
        payload.paths,
        destDir
      );
    }
  };

  const otherPanels = contextMenu
    ? useExplorerStore.getState().panels.filter((p) => p.id !== panel.id)
    : [];

  const sortIndicator = (key: TabState["sortKey"]) => {
    if (tab.sortKey !== key) return null;
    return tab.sortDir === "asc" ? (
      <ArrowUp className="w-3 h-3 text-indigo-500 inline ml-1" />
    ) : (
      <ArrowDown className="w-3 h-3 text-indigo-500 inline ml-1" />
    );
  };

  const menuW = 228;
  const menuH = 490;

  const tableGrid =
    "grid grid-cols-[28px_minmax(140px,1fr)_80px_112px] @[420px]:grid-cols-[28px_minmax(160px,1fr)_68px_82px_116px] @[520px]:grid-cols-[28px_minmax(180px,1fr)_72px_86px_96px_124px]";
  const previewableFile =
    selectedItems.length === 1 && !selectedItems[0].isDir
      ? selectedItems[0]
      : null;

  return (
    <div
      className="@container relative flex-1 min-w-0 h-full flex flex-col bg-white dark:bg-[#09090b] overflow-hidden"
      onDragOver={(e) => {
        if (currentDragPayload) e.preventDefault();
      }}
      onDrop={(e) => {
        if (currentDragPayload && currentDragPayload.sourcePanelId !== panel.id) {
          handleDropOnDest(tab.path, e);
        }
      }}
    >
      {/* Toolbar Row (h-9, 36px) */}
      <div className="h-9 shrink-0 flex items-center gap-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800/90 bg-white dark:bg-[#0e0e11] select-none">
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={tab.historyIndex <= 0}
            onClick={() => goBack(panel.id, tab.id)}
            className="w-7 h-7 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer transition-colors"
            title="Back (Alt+Left)"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={tab.historyIndex >= tab.history.length - 1}
            onClick={() => goForward(panel.id, tab.id)}
            className="w-7 h-7 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer transition-colors"
            title="Forward (Alt+Right)"
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={tab.path === "/"}
            onClick={() => goUp(panel.id, tab.id)}
            className="w-7 h-7 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer transition-colors"
            title="Up (Alt+Up)"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void refreshTab(panel.id, tab.id, true)}
            className="w-7 h-7 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer transition-colors"
            title="Refresh (F5)"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${tab.loading ? "animate-spin text-indigo-500" : ""}`}
            />
          </button>
        </div>

        {/* Breadcrumbs / Editable PathInput (click empty space to edit) */}
        <div
          onClick={() => {
            if (!editingPath) {
              setPathDraft(tab.path);
              setEditingPath(true);
            }
          }}
          title={editingPath ? undefined : "Click empty space to edit path (Ctrl+L)"}
          className="flex-1 min-w-0 h-7 rounded-md bg-zinc-100/90 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 focus-within:border-indigo-500/60 flex items-center px-2 overflow-hidden cursor-text transition-colors"
        >
          {editingPath ? (
            <div
              className="relative flex-1 flex items-center min-w-0"
              onClick={(e) => e.stopPropagation()}
            >
              {pathSuggestion &&
                pathSuggestion.toLowerCase().startsWith(pathDraft.toLowerCase()) && (
                  <div className="pointer-events-none absolute inset-0 flex items-center font-mono text-xs text-zinc-400/60 truncate">
                    <span className="invisible">{pathDraft}</span>
                    <span>{pathSuggestion.slice(pathDraft.length)}</span>
                  </div>
                )}
              <input
                ref={pathInputRef}
                type="text"
                value={pathDraft}
                onChange={(e) => setPathDraft(e.target.value)}
                onBlur={() => setEditingPath(false)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setPathDraft(tab.path);
                    setEditingPath(false);
                  } else if (
                    (e.key === "Tab" || e.key === "ArrowRight") &&
                    pathSuggestion &&
                    pathSuggestion !== pathDraft
                  ) {
                    if (
                      e.key === "Tab" ||
                      e.currentTarget.selectionStart === pathDraft.length
                    ) {
                      e.preventDefault();
                      setPathDraft(pathSuggestion);
                    }
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    setEditingPath(false);
                    void navigateTab(panel.id, tab.id, pathDraft, {
                      pushHistory: true,
                    });
                  }
                }}
                className="w-full bg-transparent text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none"
              />
            </div>
          ) : (
            <div className="flex-1 min-w-0 flex items-center gap-0.5 overflow-x-auto">
              {breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={crumb.path}>
                  {idx > 0 && (
                    <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigateTab(panel.id, tab.id, crumb.path, {
                        pushHistory: true,
                      });
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCrumbMenu({
                        x: e.clientX,
                        y: e.clientY,
                        path: crumb.path,
                      });
                    }}
                    className={`px-1 py-0.5 rounded text-xs truncate max-w-[140px] cursor-pointer transition-colors ${
                      idx === breadcrumbs.length - 1
                        ? "font-medium text-zinc-900 dark:text-zinc-100"
                        : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                    }`}
                  >
                    {crumb.label}
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>

        {/* Inline Instant Filter */}
        <div className="relative w-36 focus-within:w-48 transition-all shrink-0">
          <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={filterInputRef}
            type="text"
            value={tab.filter}
            onChange={(e) => setFilter(panel.id, tab.id, e.target.value)}
            placeholder="Filter..."
            className="w-full h-7 pl-6 pr-6 rounded-md text-xs bg-zinc-100/90 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
          {tab.filter && (
            <button
              type="button"
              onClick={() => setFilter(panel.id, tab.id, "")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* + New Dropdown */}
        <div className="relative shrink-0" ref={newMenuRef}>
          <button
            type="button"
            onClick={() => setNewMenuOpen((v) => !v)}
            className={`h-7 px-2 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
              newMenuOpen
                ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                : "text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            }`}
            title="Create new folder or file"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden @[480px]:inline">New</span>
            <ChevronDown className="w-3 h-3 opacity-65" />
          </button>

          {newMenuOpen && (
            <div className="absolute right-0 top-full mt-1 w-44 rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 shadow-xl py-1 z-50 animate-fade-in">
              <button
                type="button"
                onClick={() => {
                  setNewMenuOpen(false);
                  promptNewFolder(panel.id, tab.id);
                }}
                className="w-full text-left px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-400 flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>New Folder</span>
                </span>
                <span className="text-[10px] font-mono text-zinc-400">⌃⇧N</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewMenuOpen(false);
                  promptNewFile(panel.id, tab.id);
                }}
                className="w-full text-left px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-400 flex items-center gap-2 cursor-pointer"
              >
                <FilePlus className="w-3.5 h-3.5" />
                <span>New File</span>
              </button>
            </div>
          )}
        </div>

        {/* Upload Button */}
        <button
          type="button"
          onClick={() => void handleUploadClick()}
          className="h-7 px-2 rounded-md text-xs font-medium inline-flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
          title="Upload files to current directory"
        >
          <Upload className="w-3.5 h-3.5" />
          <span className="hidden @[540px]:inline">Upload</span>
        </button>
      </div>

      {/* Contextual Multi-Select Action Bar */}
      {selectedItems.length > 0 && (
        <div className="h-8 shrink-0 bg-indigo-500/[0.07] border-b border-indigo-500/20 px-3 flex items-center justify-between gap-2 select-none">
          <div className="flex items-center gap-2 min-w-0 text-xs text-indigo-950 dark:text-indigo-200 tabular-nums truncate">
            <span className="font-semibold">
              {selectedItems.length} selected
            </span>
            {selectedBytes > 0 && (
              <span className="text-indigo-700/80 dark:text-indigo-300/80">
                · {formatBytes(selectedBytes)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void downloadSelection(panel.id, tab.id)}
              className="h-6 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm transition-colors cursor-pointer"
              title="Download selected items to PC"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download ({selectedItems.length})</span>
            </button>
            <button
              type="button"
              onClick={() => copySelection(panel.id, tab.id)}
              className="h-6 px-2 rounded-md text-xs font-medium inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/15 hover:text-indigo-700 dark:hover:text-indigo-200 transition-colors cursor-pointer"
              title="Copy (Ctrl+C)"
            >
              <Copy className="w-3 h-3" />
              <span className="hidden @[480px]:inline">Copy</span>
            </button>
            <button
              type="button"
              onClick={() => cutSelection(panel.id, tab.id)}
              className="h-6 px-2 rounded-md text-xs font-medium inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/15 hover:text-indigo-700 dark:hover:text-indigo-200 transition-colors cursor-pointer"
              title="Cut (Ctrl+X)"
            >
              <Scissors className="w-3 h-3" />
              <span className="hidden @[480px]:inline">Cut</span>
            </button>
            <button
              type="button"
              onClick={() => deleteSelection(panel.id, tab.id)}
              className="h-6 px-2 rounded-md text-xs font-medium inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 transition-colors cursor-pointer"
              title="Delete (Del)"
            >
              <Trash2 className="w-3 h-3" />
              <span className="hidden @[480px]:inline">Delete</span>
            </button>
            <button
              type="button"
              onClick={() => {
                shiftAnchorRef.current = null;
                setSelection(panel.id, tab.id, [], null);
              }}
              className="w-6 h-6 rounded-md inline-flex items-center justify-center text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-indigo-500/15 transition-colors cursor-pointer"
              title="Clear selection (Esc)"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Column Headers */}
      <div
        className={`h-7 shrink-0 ${tableGrid} items-center px-3 text-[11px] font-medium text-zinc-500 dark:text-zinc-400 bg-zinc-50/90 dark:bg-[#111114] border-b border-zinc-200 dark:border-zinc-800/90 select-none`}
      >
        <div className="flex items-center justify-center">
          <input
            ref={selectAllCheckboxRef}
            type="checkbox"
            checked={allVisibleSelected}
            disabled={visibleEntries.length === 0}
            onChange={toggleSelectAllVisible}
            aria-label="Select all visible items"
            title={allVisibleSelected ? "Deselect all" : "Select all (Ctrl+A)"}
            className="w-3.5 h-3.5 rounded border-zinc-300 dark:border-zinc-600 accent-indigo-600 cursor-pointer disabled:opacity-30"
          />
        </div>
        <button
          type="button"
          onClick={() => setSort(panel.id, tab.id, "name")}
          className="text-left hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer truncate"
        >
          Name{sortIndicator("name")}
        </button>
        <button
          type="button"
          onClick={() => setSort(panel.id, tab.id, "type")}
          className="hidden @[420px]:block text-left hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
        >
          Type{sortIndicator("type")}
        </button>
        <button
          type="button"
          onClick={() => setSort(panel.id, tab.id, "size")}
          className="text-right pr-2 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
        >
          Size{sortIndicator("size")}
        </button>
        <button
          type="button"
          onClick={() => setSort(panel.id, tab.id, "permissions")}
          className="hidden @[520px]:block text-left hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
        >
          Perms{sortIndicator("permissions")}
        </button>
        <button
          type="button"
          onClick={() => setSort(panel.id, tab.id, "modified")}
          className="text-right hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
        >
          Modified{sortIndicator("modified")}
        </button>
      </div>

      {/* Virtualized File Table */}
      <div
        ref={scrollRef}
        onClick={() => setSelection(panel.id, tab.id, [], null)}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY, entry: null });
        }}
        className="flex-1 min-h-0 overflow-y-auto relative select-none"
      >
        {tab.error && (
          <div className="m-3 p-3 rounded-lg bg-rose-500/10 border border-rose-500/25 text-xs text-rose-500">
            {tab.error}
          </div>
        )}

        {tab.loading && tab.entries.length === 0 && !tab.error && (
          <div className="py-16 flex flex-col items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
            <span>Reading {tab.path}...</span>
          </div>
        )}

        {!tab.loading && !tab.error && totalRows === 0 && (
          <div className="py-16 text-center text-xs text-zinc-400 dark:text-zinc-500">
            {tab.filter ? `No items matching "${tab.filter}"` : "Empty folder"}
          </div>
        )}

        {totalRows > 0 && (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const isParent = hasParentRow && vRow.index === 0;
              if (isParent) {
                const parentPath = parentPosix(tab.path);
                const isDropOver = dropTargetPath === parentPath;
                return (
                  <div
                    key=".."
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    onDoubleClick={() => goUp(panel.id, tab.id)}
                    onDragOver={(e) => {
                      if (currentDragPayload) {
                        e.preventDefault();
                        setDropTargetPath(parentPath);
                      }
                    }}
                    onDragLeave={() => setDropTargetPath(null)}
                    onDrop={(e) => handleDropOnDest(parentPath, e)}
                    className={`${tableGrid} items-center px-3 text-xs cursor-pointer transition-colors ${
                      isDropOver
                        ? "bg-indigo-500/20 ring-1 ring-inset ring-indigo-500"
                        : "hover:bg-zinc-100 dark:hover:bg-zinc-900/80 text-zinc-500"
                    }`}
                  >
                    <span />
                    <div className="flex items-center gap-2 font-medium">
                      <FolderUp className="w-4 h-4 text-zinc-400" />
                      <span>..</span>
                    </div>
                    <span className="hidden @[420px]:block" />
                    <span />
                    <span className="hidden @[520px]:block" />
                    <span />
                  </div>
                );
              }

              const entry = visibleEntries[vRow.index - (hasParentRow ? 1 : 0)];
              if (!entry) return null;
              const isSelected = selectedSet.has(entry.path);
              const isHighlighted = tab.highlightPath === entry.path;
              const isCut = cutPathSet ? cutPathSet.has(entry.path) : false;
              const isDropOver = entry.isDir && dropTargetPath === entry.path;

              return (
                <div
                  key={entry.path}
                  draggable
                  onDragStart={(e) => handleDragStart(entry, e)}
                  onDragEnd={() => {
                    currentDragPayload = null;
                    setDropTargetPath(null);
                  }}
                  onDragOver={(e) => {
                    if (entry.isDir && currentDragPayload) {
                      e.preventDefault();
                      setDropTargetPath(entry.path);
                    }
                  }}
                  onDragLeave={() => {
                    if (dropTargetPath === entry.path) setDropTargetPath(null);
                  }}
                  onDrop={(e) => {
                    if (entry.isDir) handleDropOnDest(entry.path, e);
                  }}
                  onClick={(e) => handleRowClick(entry, e)}
                  onDoubleClick={() => handleRowDoubleClick(entry)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!selectedSet.has(entry.path)) {
                      setSelection(panel.id, tab.id, [entry.path], entry.path);
                    }
                    setContextMenu({ x: e.clientX, y: e.clientY, entry });
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`group ${tableGrid} items-center px-3 text-xs cursor-default transition-colors ${
                    isDropOver
                      ? "bg-indigo-500/25 ring-1 ring-inset ring-indigo-500"
                      : isSelected
                      ? "bg-indigo-500/15 text-indigo-950 dark:text-indigo-100"
                      : isHighlighted
                      ? "bg-amber-500/15"
                      : "hover:bg-zinc-100/80 dark:hover:bg-zinc-900/70 text-zinc-800 dark:text-zinc-200"
                  } ${isCut ? "opacity-45" : ""}`}
                >
                  <div
                    className="flex items-center justify-center"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleRowCheckbox(entry);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => {}}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleRowCheckbox(entry);
                      }}
                      aria-label={`Select ${entry.name}`}
                      className={`w-3.5 h-3.5 rounded border-zinc-300 dark:border-zinc-600 accent-indigo-600 cursor-pointer transition-opacity ${
                        isSelected || selectedItems.length > 0
                          ? "opacity-100"
                          : "opacity-0 group-hover:opacity-100"
                      }`}
                    />
                  </div>
                  <div className="flex items-center gap-2 min-w-0 pr-2">
                    {renderFileIcon(entry)}
                    <span className="truncate">
                      {entry.name}
                      {entry.isSymlink && entry.symlinkTarget && (
                        <span className="text-zinc-400 ml-1 text-[11px]">
                          → {entry.symlinkTarget}
                        </span>
                      )}
                    </span>
                  </div>
                  <span className="hidden @[420px]:block text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                    {entry.isDir
                      ? "Folder"
                      : getExt(entry.name).toUpperCase() || "File"}
                  </span>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400 text-right pr-2 tabular-nums">
                    {entry.isDir ? "—" : formatBytes(entry.size)}
                  </span>
                  <span className="hidden @[520px]:block text-[11px] font-mono text-zinc-400 dark:text-zinc-500 truncate">
                    {entry.permissions}
                  </span>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400 text-right tabular-nums">
                    {formatDate(entry.modified)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating Type-Ahead HUD Pill */}
      {typeAheadQuery && (
        <div className="absolute bottom-8 right-3 z-30 flex items-center gap-2 px-2.5 py-1 rounded-full bg-zinc-900/92 dark:bg-zinc-800/95 text-zinc-100 border border-indigo-500/40 shadow-lg backdrop-blur-md text-xs animate-fade-in">
          <Search className="w-3 h-3 text-indigo-400 shrink-0" />
          <span className="text-zinc-400">Locate:</span>
          <span className="font-mono font-medium text-white">
            &quot;{typeAheadQuery}&quot;
          </span>
          {typeAheadMatchInfo && (
            <span
              className={`font-mono text-[11px] tabular-nums ${
                typeAheadMatchInfo.total === 0
                  ? "text-rose-400"
                  : "text-indigo-300"
              }`}
            >
              {typeAheadMatchInfo.current}/{typeAheadMatchInfo.total}
            </span>
          )}
          <button
            type="button"
            onClick={clearTypeAhead}
            className="ml-0.5 p-0.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            title="Clear locate query (Esc)"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Compact Footer Bar (h-6, 24px) */}
      <div className="h-6 shrink-0 flex items-center justify-between gap-2 px-3 text-[11px] text-zinc-500 dark:text-zinc-400 bg-zinc-50 dark:bg-[#111114] border-t border-zinc-200 dark:border-zinc-800/90 tabular-nums select-none">
        <div className="flex items-center gap-3 min-w-0 truncate">
          <span>
            {visibleEntries.length} item{visibleEntries.length === 1 ? "" : "s"}
          </span>
          {selectedItems.length > 0 && (
            <span className="text-indigo-600 dark:text-indigo-400 font-medium truncate">
              {selectedItems.length} selected
              {selectedBytes > 0 ? ` (${formatBytes(selectedBytes)})` : ""}
            </span>
          )}
          {tab.elapsedMs !== null && (
            <span
              className="font-mono text-[10px] text-zinc-400 dark:text-zinc-500"
              title="Directory listing latency"
            >
              {tab.elapsedMs}ms
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() =>
              void updateSettings({ showHidden: !settings.showHidden })
            }
            className={`h-5 px-1.5 rounded inline-flex items-center gap-1 text-[11px] transition-colors cursor-pointer ${
              settings.showHidden
                ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-medium"
                : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
            }`}
            title={
              settings.showHidden
                ? "Hide dotfiles (currently shown)"
                : "Show hidden dotfiles"
            }
          >
            {settings.showHidden ? (
              <Eye className="w-3 h-3" />
            ) : (
              <EyeOff className="w-3 h-3" />
            )}
            <span className="hidden @[420px]:inline">Hidden</span>
          </button>

          <button
            type="button"
            disabled={!previewableFile}
            onClick={() => {
              if (!previewableFile) return;
              openPreview({
                serial: panel.serial,
                path: previewableFile.path,
                name: previewableFile.name,
                useRoot: panel.useRoot,
              });
            }}
            className="h-5 px-1.5 rounded inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
            title={
              previewableFile
                ? `Preview ${previewableFile.name} (Space)`
                : "Select a single file to preview (Space)"
            }
          >
            <Eye className="w-3 h-3" />
            <span>Preview</span>
          </button>
        </div>
      </div>

      {/* Breadcrumb Context Menu */}
      {crumbMenu && (
        <div
          style={{
            left: Math.min(crumbMenu.x, window.innerWidth - 180),
            top: Math.min(crumbMenu.y, window.innerHeight - 60),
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
                initialName: baseNamePosix(crumbMenu.path),
                initialPath: crumbMenu.path,
                initialNote: "",
                initialFolderId: null,
              });
              setCrumbMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-500 flex items-center gap-2 cursor-pointer"
          >
            <Star className="w-3.5 h-3.5" />
            <span>Add to favorites</span>
          </button>
        </div>
      )}

      {/* Main File Context Menu */}
      {contextMenu && (
        <div
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - menuW),
            top: Math.min(contextMenu.y, window.innerHeight - menuH),
          }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-56 rounded-lg bg-white dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 shadow-2xl py-1 text-xs animate-fade-in"
        >
          {contextMenu.entry ? (
            <>
              {selectedItems.length > 1 && (
                <div className="px-3 py-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400 border-b border-zinc-200 dark:border-zinc-800 tabular-nums">
                  {selectedItems.length} items • Total {formatBytes(selectedBytes)}
                </div>
              )}

              {selectedItems.length === 1 && !contextMenu.entry.isDir && (
                <>
                  <MenuItem
                    icon={<Eye className="w-3.5 h-3.5" />}
                    label="Quick Preview"
                    shortcut="Space"
                    onClick={() => {
                      openPreview({
                        serial: panel.serial,
                        path: contextMenu.entry!.path,
                        name: contextMenu.entry!.name,
                        useRoot: panel.useRoot,
                      });
                      setContextMenu(null);
                    }}
                  />
                  <MenuItem
                    icon={<Pencil className="w-3.5 h-3.5" />}
                    label="Edit File"
                    onClick={() => {
                      openPreview({
                        serial: panel.serial,
                        path: contextMenu.entry!.path,
                        name: contextMenu.entry!.name,
                        useRoot: panel.useRoot,
                        editMode: true,
                      });
                      setContextMenu(null);
                    }}
                  />
                  <MenuItem
                    icon={<ExternalLink className="w-3.5 h-3.5" />}
                    label="Open on PC"
                    onClick={() => {
                      void openFileOnHost(
                        panel.serial,
                        contextMenu.entry!.path,
                        panel.useRoot
                      );
                      setContextMenu(null);
                    }}
                  />
                </>
              )}

              {selectedItems.length === 1 && contextMenu.entry.isDir && (
                <MenuItem
                  icon={<Star className="w-3.5 h-3.5" />}
                  label="Add to Favorites"
                  onClick={() => {
                    openBookmarkModal({
                      open: true,
                      serial: panel.serial,
                      scope: "device",
                      initialName: contextMenu.entry!.name,
                      initialPath: contextMenu.entry!.path,
                      initialNote: "",
                      initialFolderId: null,
                    });
                    setContextMenu(null);
                  }}
                />
              )}

              {selectedItems.length === 1 &&
                !contextMenu.entry.isDir &&
                getExt(contextMenu.entry.name) === "apk" && (
                  <MenuItem
                    icon={<Package className="w-3.5 h-3.5 text-emerald-500" />}
                    label="Install APK on Device"
                    accent
                    onClick={() => {
                      const apkEntry = contextMenu.entry!;
                      setContextMenu(null);
                      addToast("info", `Installing ${apkEntry.name}...`);
                      void api
                        .installRemoteApk(panel.serial, apkEntry.path)
                        .then(() => {
                          addToast("success", `Installed ${apkEntry.name}`);
                        })
                        .catch((err) => {
                          addToast(
                            "error",
                            `APK install failed: ${String(err)}`
                          );
                        });
                    }}
                  />
                )}

              <MenuItem
                icon={<Download className="w-3.5 h-3.5" />}
                label={
                  selectedItems.length > 1
                    ? `Download ${selectedItems.length} items to PC...`
                    : "Save to PC..."
                }
                onClick={() => {
                  void downloadSelection(panel.id, tab.id);
                  setContextMenu(null);
                }}
              />

              <MenuDivider />

              <MenuItem
                icon={<Copy className="w-3.5 h-3.5" />}
                label="Copy"
                shortcut="Ctrl+C"
                onClick={() => {
                  copySelection(panel.id, tab.id);
                  setContextMenu(null);
                }}
              />
              <MenuItem
                icon={<Scissors className="w-3.5 h-3.5" />}
                label="Cut"
                shortcut="Ctrl+X"
                onClick={() => {
                  cutSelection(panel.id, tab.id);
                  setContextMenu(null);
                }}
              />
              {clipboard && contextMenu.entry.isDir && selectedItems.length === 1 && (
                <MenuItem
                  icon={<Clipboard className="w-3.5 h-3.5" />}
                  label="Paste into folder"
                  onClick={() => {
                    void pasteToActive(panel.id, tab.id, contextMenu.entry!.path);
                    setContextMenu(null);
                  }}
                />
              )}

              <MenuDivider />

              {selectedItems.length === 1 ? (
                <MenuItem
                  icon={<Edit3 className="w-3.5 h-3.5" />}
                  label="Rename"
                  shortcut="F2"
                  onClick={() => {
                    promptRename(panel.id, tab.id, contextMenu.entry!);
                    setContextMenu(null);
                  }}
                />
              ) : (
                <MenuItem
                  icon={<Edit3 className="w-3.5 h-3.5" />}
                  label="Batch Rename..."
                  onClick={() => {
                    openBatchRename(panel.id, tab.id);
                    setContextMenu(null);
                  }}
                />
              )}

              {selectedItems.length === 1 && (
                <>
                  <MenuItem
                    icon={<Copy className="w-3.5 h-3.5" />}
                    label="Copy Path"
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(contextMenu.entry!.path)
                        .then(() => addToast("info", "Copied path to clipboard"));
                      setContextMenu(null);
                    }}
                  />
                  <MenuItem
                    icon={<Shield className="w-3.5 h-3.5" />}
                    label="Permissions (chmod)..."
                    onClick={() => {
                      openChmodModal(panel.id, tab.id, contextMenu.entry!);
                      setContextMenu(null);
                    }}
                  />
                </>
              )}

              <MenuItem
                icon={<FolderInput className="w-3.5 h-3.5" />}
                label="Copy to Device Folder..."
                onClick={() => {
                  openCopyToFolder(panel.id, tab.id, "copy");
                  setContextMenu(null);
                }}
              />

              {otherPanels.length > 0 && (
                <>
                  <MenuDivider />
                  <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
                    Send to Device
                  </div>
                  {otherPanels.map((op) => {
                    const dev = devices.find((d) => d.serial === op.serial);
                    const targetTab = op.tabs.find((t) => t.id === op.activeTabId);
                    return (
                      <MenuItem
                        key={op.id}
                        icon={<Send className="w-3.5 h-3.5 text-indigo-500" />}
                        label={dev?.model || op.serial}
                        onClick={() => {
                          if (targetTab) {
                            void transferCrossDevice(
                              panel.id,
                              op.id,
                              tab.selectedPaths,
                              targetTab.path
                            );
                          }
                          setContextMenu(null);
                        }}
                      />
                    );
                  })}
                </>
              )}

              <MenuDivider />

              <MenuItem
                icon={<Trash2 className="w-3.5 h-3.5" />}
                label="Delete"
                shortcut="Del"
                danger
                onClick={() => {
                  deleteSelection(panel.id, tab.id);
                  setContextMenu(null);
                }}
              />
            </>
          ) : (
            <>
              <MenuItem
                icon={<FilePlus className="w-3.5 h-3.5" />}
                label="New File..."
                onClick={() => {
                  promptNewFile(panel.id, tab.id);
                  setContextMenu(null);
                }}
              />
              <MenuItem
                icon={<FolderPlus className="w-3.5 h-3.5" />}
                label="New Folder..."
                shortcut="Ctrl+Shift+N"
                onClick={() => {
                  promptNewFolder(panel.id, tab.id);
                  setContextMenu(null);
                }}
              />
              <MenuDivider />
              <MenuItem
                icon={<Upload className="w-3.5 h-3.5" />}
                label="Upload Files..."
                onClick={() => {
                  void pickAndUploadFiles(panel.id, tab.id);
                  setContextMenu(null);
                }}
              />
              <MenuItem
                icon={<FolderInput className="w-3.5 h-3.5" />}
                label="Import Folder..."
                onClick={() => {
                  void pickAndUploadFolder(panel.id, tab.id);
                  setContextMenu(null);
                }}
              />
              {clipboard && (
                <>
                  <MenuDivider />
                  <MenuItem
                    icon={<Clipboard className="w-3.5 h-3.5" />}
                    label={`Paste ${clipboard.items.length} item(s)`}
                    shortcut="Ctrl+V"
                    onClick={() => {
                      void pasteToActive(panel.id, tab.id);
                      setContextMenu(null);
                    }}
                  />
                </>
              )}
              <MenuDivider />
              <MenuItem
                icon={<Star className="w-3.5 h-3.5" />}
                label="Add Folder to Favorites"
                onClick={() => {
                  openBookmarkModal({
                    open: true,
                    serial: panel.serial,
                    scope: "device",
                    initialName: baseNamePosix(tab.path),
                    initialPath: tab.path,
                    initialNote: "",
                    initialFolderId: null,
                  });
                  setContextMenu(null);
                }}
              />
              <MenuItem
                icon={<RefreshCw className="w-3.5 h-3.5" />}
                label="Refresh"
                shortcut="F5"
                onClick={() => {
                  void refreshTab(panel.id, tab.id, true);
                  setContextMenu(null);
                }}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
};

const MenuItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  danger?: boolean;
  accent?: boolean;
  onClick: () => void;
}> = ({ icon, label, shortcut, danger, accent, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`w-full text-left px-3 py-1.5 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
      danger
        ? "text-rose-500 hover:bg-rose-500/10"
        : accent
        ? "font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-500/[0.06] hover:bg-emerald-500/15"
        : "text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-400"
    }`}
  >
    <span className="flex items-center gap-2 truncate">
      {icon}
      <span className="truncate">{label}</span>
    </span>
    {shortcut && (
      <span className="text-[10px] text-zinc-400 font-mono shrink-0">
        {shortcut}
      </span>
    )}
  </button>
);

const MenuDivider: React.FC = () => (
  <div className="border-t border-zinc-200 dark:border-zinc-800 my-1" />
);
