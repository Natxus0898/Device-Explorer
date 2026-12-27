import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  Folder,
  Loader2,
  Radio,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  formatBytes,
  formatDate,
  getExt,
  joinPosix,
  parentPosix,
} from "../lib/format";
import {
  buildUploadPlan,
  getDeviceBookmarkScope,
  uid,
  upsertBookmarkItem,
  useExplorerStore,
} from "../store/useExplorerStore";
import type {
  ConflictAction,
  FileEntry,
  LintHit,
  MdnsServiceInfo,
  SavedWirelessEndpoint,
} from "../types";

const ModalBackdrop: React.FC<{
  onClose: () => void;
  widthClass?: string;
  children: React.ReactNode;
}> = ({ onClose, widthClass = "max-w-md", children }) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      onMouseDown={onClose}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
        className={`w-full ${widthClass} rounded-xl bg-white dark:bg-[#141418] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden animate-fade-in`}
      >
        {children}
      </div>
    </div>
  );
};

export const Modals: React.FC = () => {
  return (
    <>
      <DeviceChooserModal />
      <ConflictModal />
      <BookmarkModal />
      <BatchRenameModal />
      <SelectDirectoryModal />
      <PermissionLintModal />
      <ChmodModal />
      <PromptModal />
      <ConfirmModal />
    </>
  );
};

/* ---------------- 1. DEVICE CHOOSER MODAL ---------------- */
const DeviceChooserModal: React.FC = () => {
  const open = useExplorerStore((s) => s.deviceChooserOpen);
  const setOpen = useExplorerStore((s) => s.setDeviceChooserOpen);
  const devices = useExplorerStore((s) => s.devices);
  const addPanel = useExplorerStore((s) => s.addPanel);
  const refreshDevices = useExplorerStore((s) => s.refreshDevices);
  const [refreshing, setRefreshing] = useState(false);

  if (!open) return null;

  return (
    <ModalBackdrop onClose={() => setOpen(false)} widthClass="max-w-lg">
      <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Connected ADB Devices
        </h3>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={async () => {
              setRefreshing(true);
              await refreshDevices();
              setRefreshing(false);
            }}
            className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            title="Refresh devices"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="p-3 max-h-80 overflow-y-auto space-y-2">
        {devices.length === 0 ? (
          <div className="py-10 text-center text-xs text-zinc-500">
            No ADB devices detected. Check USB debugging or wireless ADB.
          </div>
        ) : (
          devices.map((d) => {
            const online = d.state === "device";
            return (
              <div
                key={d.serial}
                className="p-3 rounded-lg bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg bg-indigo-500/10 flex items-center justify-center shrink-0">
                    {d.isWifi ? (
                      <Wifi className="w-4 h-4 text-indigo-500" />
                    ) : (
                      <Smartphone className="w-4 h-4 text-indigo-500" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {d.model || d.device || d.serial}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                          online
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                            : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                        }`}
                      >
                        {d.state}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-zinc-500 truncate">
                      {d.serial}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!online}
                  onClick={() => {
                    addPanel(d.serial);
                    setOpen(false);
                  }}
                  className="h-8 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer shrink-0"
                >
                  Open Panel
                </button>
              </div>
            );
          })
        )}
      </div>
    </ModalBackdrop>
  );
};

/* ---------------- 2. CONFLICT MODAL ---------------- */
const ConflictModal: React.FC = () => {
  const modal = useExplorerStore((s) => s.conflictModal);
  const close = useExplorerStore((s) => s.closeConflictModal);
  const executeUploadWithPlan = useExplorerStore((s) => s.executeUploadWithPlan);

  const [index, setIndex] = useState(0);
  const [applyAll, setApplyAll] = useState(false);
  const [actions, setActions] = useState<Record<string, ConflictAction>>({});

  useEffect(() => {
    setIndex(0);
    setApplyAll(false);
    setActions({});
  }, [modal]);

  if (!modal || !modal.open) return null;
  const current = modal.conflicts[index];
  if (!current) return null;

  const choose = (action: ConflictAction) => {
    const nextActions = { ...actions };
    if (applyAll) {
      for (let i = index; i < modal.conflicts.length; i++) {
        nextActions[modal.conflicts[i].localPath] = action;
      }
      const plan = buildUploadPlan(modal.conflicts, nextActions);
      close();
      void executeUploadWithPlan(
        modal.panelId,
        modal.tabId,
        modal.localPaths,
        modal.remoteDestDir,
        plan
      );
      return;
    }

    nextActions[current.localPath] = action;
    if (index + 1 >= modal.conflicts.length) {
      const plan = buildUploadPlan(modal.conflicts, nextActions);
      close();
      void executeUploadWithPlan(
        modal.panelId,
        modal.tabId,
        modal.localPaths,
        modal.remoteDestDir,
        plan
      );
    } else {
      setActions(nextActions);
      setIndex(index + 1);
    }
  };

  return (
    <ModalBackdrop onClose={close} widthClass="max-w-lg">
      <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-500" />
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            File Conflict ({index + 1} of {modal.conflicts.length})
          </h3>
        </div>
        <button
          type="button"
          onClick={close}
          className="p-1 rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-4 space-y-4">
        <p className="text-xs text-zinc-600 dark:text-zinc-300">
          <span className="font-semibold text-zinc-900 dark:text-zinc-100">
            {current.name}
          </span>{" "}
          already exists in{" "}
          <span className="font-mono text-zinc-500">{modal.remoteDestDir}</span>.
        </p>

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 space-y-1">
            <div className="text-[10px] font-semibold uppercase text-indigo-500">
              Local (Uploading)
            </div>
            <div className="tabular-nums text-zinc-800 dark:text-zinc-100">
              Size: {formatBytes(current.localSize)}
            </div>
            <div className="tabular-nums text-zinc-500">
              Modified: {formatDate(current.localModified)}
            </div>
          </div>
          <div className="p-3 rounded-lg bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 space-y-1">
            <div className="text-[10px] font-semibold uppercase text-amber-500">
              Remote (Existing)
            </div>
            <div className="tabular-nums text-zinc-800 dark:text-zinc-100">
              Size: {formatBytes(current.remoteSize)}
            </div>
            <div className="tabular-nums text-zinc-500">
              Modified: {formatDate(current.remoteModified)}
            </div>
          </div>
        </div>

        {modal.conflicts.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={applyAll}
              onChange={(e) => setApplyAll(e.target.checked)}
              className="accent-indigo-600"
            />
            <span>
              Apply to all remaining {modal.conflicts.length - index} conflicts
            </span>
          </label>
        )}
      </div>

      <div className="px-4 py-3 bg-zinc-50 dark:bg-[#18181b] border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={close}
          className="h-8 px-3 rounded-md text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => choose("skip")}
          className="h-8 px-3 rounded-md text-xs font-medium bg-zinc-200 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-100 hover:bg-zinc-300 dark:hover:bg-zinc-700 cursor-pointer"
        >
          Skip
        </button>
        <button
          type="button"
          onClick={() => choose("rename")}
          className="h-8 px-3 rounded-md text-xs font-medium bg-zinc-200 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-100 hover:bg-zinc-300 dark:hover:bg-zinc-700 cursor-pointer"
        >
          Keep Both (Rename)
        </button>
        <button
          type="button"
          onClick={() => choose("overwrite")}
          className="h-8 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
        >
          Overwrite
        </button>
      </div>
    </ModalBackdrop>
  );
};

/* ---------------- 3. BOOKMARK MODAL ---------------- */
const BookmarkModal: React.FC = () => {
  const modal = useExplorerStore((s) => s.bookmarkModal);
  const close = useExplorerStore((s) => s.closeBookmarkModal);
  const bookmarks = useExplorerStore((s) => s.bookmarks);
  const saveBookmarks = useExplorerStore((s) => s.saveBookmarks);

  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [note, setNote] = useState("");
  const [shared, setShared] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);

  useEffect(() => {
    if (!modal) return;
    setName(modal.initialName);
    setPath(modal.initialPath);
    setNote(modal.initialNote);
    setShared(modal.scope === "common");
    setFolderId(modal.initialFolderId);
  }, [modal]);

  if (!modal || !modal.open) return null;

  const folders = shared
    ? bookmarks.common.folders
    : getDeviceBookmarkScope(bookmarks, modal.serial).folders;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !path.trim()) return;
    const targetScope = shared ? "common" : "device";
    const next = upsertBookmarkItem(bookmarks, targetScope, modal.serial, {
      id: modal.editingId || uid("bm"),
      name: name.trim(),
      path: path.trim(),
      note: note.trim(),
      folderId,
    });
    void saveBookmarks(next);
    close();
  };

  const inputClass =
    "w-full h-8 px-2.5 rounded-md text-xs bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500";

  return (
    <ModalBackdrop onClose={close}>
      <form onSubmit={handleSubmit}>
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {modal.editingId ? "Edit Favorite" : "Add to Favorites"}
          </h3>
          <button
            type="button"
            onClick={close}
            className="p-1 rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div>
            <label className="block text-[11px] text-zinc-500 mb-1">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputClass}
              autoFocus
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-500 mb-1">Path</label>
            <input
              type="text"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              className={`${inputClass} font-mono`}
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-500 mb-1">
              Note (optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Short description..."
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-500 mb-1">Folder</label>
            <select
              value={folderId ?? ""}
              onChange={(e) => setFolderId(e.target.value || null)}
              className={inputClass}
            >
              <option value="">(Top level)</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          {!modal.editingId && (
            <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={shared}
                onChange={(e) => {
                  setShared(e.target.checked);
                  setFolderId(null);
                }}
                className="accent-indigo-600"
              />
              <span>Share across all devices (Common Favorites)</span>
            </label>
          )}
        </div>

        <div className="px-4 py-3 bg-zinc-50 dark:bg-[#18181b] border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="h-8 px-3 rounded-md text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="h-8 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
          >
            Save
          </button>
        </div>
      </form>
    </ModalBackdrop>
  );
};

/* ---------------- 4. BATCH RENAME MODAL ---------------- */
const BatchRenameModal: React.FC = () => {
  const modal = useExplorerStore((s) => s.batchRenameModal);
  const close = useExplorerStore((s) => s.closeBatchRenameModal);
  const refreshTab = useExplorerStore((s) => s.refreshTab);
  const addToast = useExplorerStore((s) => s.addToast);

  const [baseName, setBaseName] = useState("item");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (modal) setBaseName("item");
  }, [modal]);

  const preview = useMemo(() => {
    if (!modal) return [];
    const pad = String(modal.items.length).length;
    return modal.items.map((item, idx) => {
      const ext = item.isDir ? "" : getExt(item.name);
      const num = String(idx + 1).padStart(Math.max(2, pad), "0");
      const newName = ext ? `${baseName}_${num}.${ext}` : `${baseName}_${num}`;
      return {
        oldName: item.name,
        oldPath: item.path,
        newName,
        newPath: joinPosix(modal.dirPath, newName),
      };
    });
  }, [modal, baseName]);

  if (!modal || !modal.open) return null;

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseName.trim()) return;
    setBusy(true);
    try {
      await api.batchRename(
        modal.serial,
        preview.map((p) => [p.oldPath, p.newPath]),
        modal.useRoot
      );
      addToast("success", `Renamed ${preview.length} items`);
      close();
      await refreshTab(modal.panelId, modal.tabId, true);
    } catch (err) {
      addToast("error", `Batch rename failed: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalBackdrop onClose={close} widthClass="max-w-lg">
      <form onSubmit={handleApply}>
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Batch Rename ({modal.items.length} items)
          </h3>
          <button
            type="button"
            onClick={close}
            className="p-1 rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div>
            <label className="block text-[11px] text-zinc-500 mb-1">
              Base name
            </label>
            <input
              type="text"
              value={baseName}
              onChange={(e) => setBaseName(e.target.value)}
              className="w-full h-8 px-2.5 rounded-md text-xs bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              autoFocus
            />
          </div>

          <div className="max-h-56 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200/70 dark:divide-zinc-800/70 text-xs">
            {preview.map((row) => (
              <div
                key={row.oldPath}
                className="px-3 py-1.5 grid grid-cols-2 gap-2 items-center"
              >
                <span className="truncate text-zinc-500">{row.oldName}</span>
                <span className="truncate font-medium text-indigo-600 dark:text-indigo-400">
                  → {row.newName}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="px-4 py-3 bg-zinc-50 dark:bg-[#18181b] border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="h-8 px-3 rounded-md text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !baseName.trim()}
            className="h-8 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white cursor-pointer"
          >
            {busy ? "Renaming..." : "Rename All"}
          </button>
        </div>
      </form>
    </ModalBackdrop>
  );
};

/* ---------------- 5. SELECT DIRECTORY MODAL ---------------- */
const SelectDirectoryModal: React.FC = () => {
  const modal = useExplorerStore((s) => s.copyToFolderModal);
  const close = useExplorerStore((s) => s.closeCopyToFolderModal);
  const moveOrCopyWithinDevice = useExplorerStore((s) => s.moveOrCopyWithinDevice);

  const [cwd, setCwd] = useState("/storage/emulated/0");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [dirs, setDirs] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (modal) {
      setCwd(modal.initialPath);
      setSelectedPath(null);
    }
  }, [modal]);

  useEffect(() => {
    if (!modal || !modal.open) return;
    let cancelled = false;
    setSelectedPath(null);
    setLoading(true);
    const timer = window.setTimeout(() => {
      api
        .listDirectory(modal.serial, cwd, modal.useRoot)
        .then((res) => {
          if (!cancelled) setDirs(res.entries.filter((e) => e.isDir));
        })
        .catch(() => {
          if (!cancelled) setDirs([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [modal, cwd]);

  if (!modal || !modal.open) return null;

  const targetDir = selectedPath || cwd;

  return (
    <ModalBackdrop onClose={close} widthClass="max-w-lg">
      <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {modal.mode === "move" ? "Move" : "Copy"} {modal.items.length} item(s) to Folder
        </h3>
        <button
          type="button"
          onClick={close}
          className="p-1 rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-3 space-y-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={cwd === "/"}
            onClick={() => setCwd(parentPosix(cwd))}
            className="h-8 px-2.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 disabled:opacity-35 cursor-pointer"
            title="Up one folder"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <input
            type="text"
            value={cwd}
            onChange={(e) => setCwd(e.target.value)}
            className="flex-1 h-8 px-2.5 rounded-md text-xs font-mono bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
        </div>

        <div className="h-60 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200/60 dark:divide-zinc-800/60">
          {loading ? (
            <div className="py-12 flex justify-center">
              <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
            </div>
          ) : dirs.length === 0 ? (
            <div className="py-12 text-center text-xs text-zinc-400">
              No subfolders
            </div>
          ) : (
            dirs.map((d) => {
              const isSelected = selectedPath === d.path;
              return (
                <div
                  key={d.path}
                  onClick={() => setSelectedPath(isSelected ? null : d.path)}
                  onDoubleClick={() => {
                    setSelectedPath(null);
                    setCwd(d.path);
                  }}
                  className={`px-3 py-1.5 flex items-center gap-2 text-xs cursor-pointer select-none transition-colors ${
                    isSelected
                      ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-medium"
                      : "text-zinc-800 dark:text-zinc-200 hover:bg-indigo-500/10"
                  }`}
                >
                  <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                  <span className="truncate">{d.name}</span>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between text-[11px] text-zinc-500 px-0.5">
          <span className="truncate font-mono" title={targetDir}>
            Target: {targetDir}
          </span>
          <span className="shrink-0 ml-2 text-zinc-400">Double-click to open</span>
        </div>
      </div>

      <div className="px-4 py-3 bg-zinc-50 dark:bg-[#18181b] border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
        <button
          type="button"
          onClick={close}
          className="h-8 px-3 rounded-md text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            const paths = modal.items.map((i) => i.path);
            close();
            void moveOrCopyWithinDevice(
              modal.panelId,
              modal.tabId,
              paths,
              targetDir,
              modal.mode
            );
          }}
          className="h-8 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
        >
          {modal.mode === "move" ? "Move Here" : "Copy Here"}
        </button>
      </div>
    </ModalBackdrop>
  );
};

/* ---------------- 6. PERMISSION LINT MODAL ---------------- */
const PermissionLintModal: React.FC = () => {
  const open = useExplorerStore((s) => s.permissionLintOpen);
  const setOpen = useExplorerStore((s) => s.setPermissionLintOpen);
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);
  const devices = useExplorerStore((s) => s.devices);
  const navigateToSearchHit = useExplorerStore((s) => s.navigateToSearchHit);
  const addToast = useExplorerStore((s) => s.addToast);

  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  const activeTab = activePanel?.tabs.find(
    (t) => t.id === activePanel.activeTabId
  );
  const serial =
    activePanel?.serial ||
    devices.find((d) => d.state === "device")?.serial ||
    "";
  const activeDevice = devices.find((d) => d.serial === serial);

  const [rootPath, setRootPath] = useState("/data/local/tmp");
  const [useRoot, setUseRoot] = useState(false);
  const [ignoreSystem, setIgnoreSystem] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [hits, setHits] = useState<LintHit[]>([]);

  useEffect(() => {
    if (open) {
      setHasScanned(false);
      if (activeTab) {
        setRootPath(activeTab.path);
        setUseRoot(activePanel?.useRoot ?? false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const handleScan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serial) {
      addToast("error", "No connected device");
      return;
    }
    setScanning(true);
    setHits([]);
    try {
      const res = await api.runPermissionLint(
        serial,
        rootPath.trim() || "/",
        useRoot,
        ignoreSystem
      );
      setHits(res);
      setHasScanned(true);
    } catch (err) {
      addToast("error", `Lint failed: ${String(err)}`);
    } finally {
      setScanning(false);
    }
  };

  const badgeFor = (t: LintHit["issueType"]) => {
    if (t === "suid_binary") {
      return (
        <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-500/15 text-rose-500">
          SUID Binary
        </span>
      );
    }
    if (t === "world_writable_dir") {
      return (
        <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-500">
          World-Writable Dir
        </span>
      );
    }
    return (
      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-orange-500/15 text-orange-500">
        World-Writable File
      </span>
    );
  };

  return (
    <ModalBackdrop onClose={() => setOpen(false)} widthClass="max-w-2xl">
      <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldAlert className="w-4 h-4 text-indigo-500 shrink-0" />
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            Permission Security Lint
          </h3>
          <span
            title={serial ? `${activeDevice?.model || serial} (${serial})` : "No connected device"}
            className={`h-5 px-2 rounded-full text-[10px] font-medium border flex items-center gap-1 max-w-[160px] shrink-0 ${
              serial
                ? "bg-zinc-100 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300"
                : "bg-zinc-100/70 dark:bg-zinc-900 border-zinc-200/70 dark:border-zinc-800 text-zinc-400"
            }`}
          >
            {serial ? (
              activeDevice?.isWifi ? (
                <Wifi className="w-2.5 h-2.5 text-indigo-500 shrink-0" />
              ) : (
                <Smartphone className="w-2.5 h-2.5 text-indigo-500 shrink-0" />
              )
            ) : null}
            <span className="truncate">
              {activeDevice?.model || activeDevice?.device || serial || "No device"}
            </span>
          </span>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="p-1 rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <form
        onSubmit={handleScan}
        className="p-4 border-b border-zinc-200 dark:border-zinc-800 space-y-3"
      >
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={rootPath}
            onChange={(e) => setRootPath(e.target.value)}
            placeholder="/data/local/tmp"
            className="flex-1 h-8 px-2.5 rounded-md text-xs font-mono bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
          <button
            type="submit"
            disabled={scanning}
            className="h-8 px-4 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white flex items-center gap-1.5 cursor-pointer"
          >
            {scanning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{scanning ? "Scanning..." : "Scan"}</span>
          </button>
        </div>

        <div className="flex items-center gap-5 text-xs text-zinc-600 dark:text-zinc-300">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={useRoot}
              onChange={(e) => setUseRoot(e.target.checked)}
              className="accent-indigo-600"
            />
            <span>Use Root</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={ignoreSystem}
              onChange={(e) => setIgnoreSystem(e.target.checked)}
              className="accent-indigo-600"
            />
            <span>Ignore system partitions (/system, /vendor, /proc, ...)</span>
          </label>
        </div>
      </form>

      <div className="max-h-80 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
        {hits.length === 0 ? (
          <div className="py-12 text-center text-xs text-zinc-400">
            {scanning
              ? "Scanning filesystem permissions..."
              : hasScanned
              ? "0 security issues found"
              : "Run a scan to inspect world-writable paths and SUID binaries."}
          </div>
        ) : (
          hits.map((h, i) => (
            <div
              key={`${h.path}-${i}`}
              onDoubleClick={() => {
                navigateToSearchHit(
                  serial,
                  h.path,
                  h.issueType === "world_writable_dir"
                );
                setOpen(false);
              }}
              className="px-4 py-2 flex items-center justify-between gap-3 hover:bg-indigo-500/10 cursor-pointer text-xs"
            >
              <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate">
                {h.path}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono text-[11px] text-zinc-500">
                  {h.permissions}
                </span>
                {badgeFor(h.issueType)}
              </div>
            </div>
          ))
        )}
      </div>
    </ModalBackdrop>
  );
};

/* ---------------- 7. PROMPT MODAL ---------------- */
const PromptModal: React.FC = () => {
  const modal = useExplorerStore((s) => s.promptModal);
  const close = useExplorerStore((s) => s.closePromptModal);
  const [value, setValue] = useState("");

  useEffect(() => {
    if (modal) setValue(modal.initialValue);
  }, [modal]);

  if (!modal || !modal.open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cb = modal.onConfirm;
    close();
    void cb(value);
  };

  return (
    <ModalBackdrop onClose={close} widthClass="max-w-sm">
      <form onSubmit={handleSubmit}>
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {modal.title}
            </h3>
            {modal.description && (
              <p className="text-xs text-zinc-500 mt-0.5 truncate">
                {modal.description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={close}
            className="p-1 rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4">
          <input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={modal.placeholder}
            autoFocus
            className="w-full h-8 px-2.5 rounded-md text-xs bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
        </div>
        <div className="px-4 py-3 bg-zinc-50 dark:bg-[#18181b] border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="h-8 px-3 rounded-md text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="h-8 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
          >
            {modal.confirmLabel || "OK"}
          </button>
        </div>
      </form>
    </ModalBackdrop>
  );
};

/* ---------------- 8. CONFIRM MODAL ---------------- */
const ConfirmModal: React.FC = () => {
  const modal = useExplorerStore((s) => s.confirmModal);
  const close = useExplorerStore((s) => s.closeConfirmModal);

  if (!modal || !modal.open) return null;

  return (
    <ModalBackdrop onClose={close} widthClass="max-w-sm">
      <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {modal.danger && (
            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
          )}
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            {modal.title}
          </h3>
        </div>
        <button
          type="button"
          onClick={close}
          className="p-1 rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-4 text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
        {modal.message}
      </div>
      <div className="px-4 py-3 bg-zinc-50 dark:bg-[#18181b] border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
        <button
          type="button"
          onClick={close}
          className="h-8 px-3 rounded-md text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            const cb = modal.onConfirm;
            close();
            void cb();
          }}
          className={`h-8 px-3 rounded-md text-xs font-medium text-white cursor-pointer ${
            modal.danger
              ? "bg-rose-600 hover:bg-rose-500"
              : "bg-indigo-600 hover:bg-indigo-500"
          }`}
        >
          {modal.confirmLabel || "Confirm"}
        </button>
      </div>
    </ModalBackdrop>
  );
};

/* ---------------- 9. CHMOD PERMISSIONS MODAL ---------------- */
function parseInitialOctal(item: FileEntry): number {
  if (item.mode && (item.mode & 0o7777) !== 0) {
    return item.mode & 0o7777;
  }
  const p = item.permissions;
  if (p && p.length >= 10) {
    const bits = p.slice(1, 10);
    let val = 0;
    if (bits.charAt(0) === "r") val |= 0o400;
    if (bits.charAt(1) === "w") val |= 0o200;
    if (bits.charAt(2) === "x") val |= 0o100;
    else if (bits.charAt(2) === "s") val |= 0o4100;
    else if (bits.charAt(2) === "S") val |= 0o4000;
    if (bits.charAt(3) === "r") val |= 0o040;
    if (bits.charAt(4) === "w") val |= 0o020;
    if (bits.charAt(5) === "x") val |= 0o010;
    else if (bits.charAt(5) === "s") val |= 0o2010;
    else if (bits.charAt(5) === "S") val |= 0o2000;
    if (bits.charAt(6) === "r") val |= 0o004;
    if (bits.charAt(7) === "w") val |= 0o002;
    if (bits.charAt(8) === "x") val |= 0o001;
    else if (bits.charAt(8) === "t") val |= 0o1001;
    else if (bits.charAt(8) === "T") val |= 0o1000;
    return val;
  }
  return item.isDir ? 0o755 : 0o644;
}

const ChmodModal: React.FC = () => {
  const modal = useExplorerStore((s) => s.chmodModal);
  const close = useExplorerStore((s) => s.closeChmodModal);
  const panels = useExplorerStore((s) => s.panels);
  const refreshTab = useExplorerStore((s) => s.refreshTab);
  const addToast = useExplorerStore((s) => s.addToast);

  const [octalText, setOctalText] = useState("0644");
  const [bits, setBits] = useState(0o644);
  const [recursive, setRecursive] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (modal.open && modal.item) {
      const init = parseInitialOctal(modal.item);
      setBits(init);
      setOctalText(init.toString(8).padStart(4, "0"));
      setRecursive(false);
    }
  }, [modal]);

  if (!modal.open || !modal.item) return null;
  const item = modal.item;
  const panel = panels.find((p) => p.id === modal.panelId);

  const toggleBit = (mask: number) => {
    const next = (bits & 0o7000) | ((bits ^ mask) & 0o0777);
    setBits(next);
    setOctalText(next.toString(8).padStart(4, "0"));
  };

  const handleOctalChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-7]/g, "").slice(0, 4);
    setOctalText(cleaned);
    if (cleaned.length > 0) {
      const parsed = parseInt(cleaned, 8);
      if (!Number.isNaN(parsed)) {
        setBits(parsed & 0o7777);
      }
    }
  };

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!panel || !octalText.trim()) return;
    setBusy(true);
    try {
      await api.chmodItem(
        panel.serial,
        item.path,
        octalText.trim(),
        item.isDir && recursive,
        panel.useRoot
      );
      addToast("success", `Updated permissions on ${item.name} to ${octalText.trim()}`);
      close();
      await refreshTab(modal.panelId, modal.tabId, true);
    } catch (err) {
      addToast("error", `chmod failed: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const rows = [
    { label: "Owner", r: 0o400, w: 0o200, x: 0o100 },
    { label: "Group", r: 0o040, w: 0o020, x: 0o010 },
    { label: "Other", r: 0o004, w: 0o002, x: 0o001 },
  ];

  return (
    <ModalBackdrop onClose={close} widthClass="max-w-sm">
      <form onSubmit={handleApply}>
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Permissions (chmod)
            </h3>
            <p className="text-[11px] font-mono text-zinc-500 truncate mt-0.5">
              {item.path}
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            className="p-1 rounded text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-hidden text-xs">
            <div className="grid grid-cols-4 px-3 py-1.5 bg-zinc-50 dark:bg-[#18181b] text-[11px] font-medium text-zinc-500 border-b border-zinc-200 dark:border-zinc-800">
              <span>Scope</span>
              <span className="text-center">Read (4)</span>
              <span className="text-center">Write (2)</span>
              <span className="text-center">Exec (1)</span>
            </div>
            {rows.map((row) => (
              <div
                key={row.label}
                className="grid grid-cols-4 px-3 py-2 items-center border-b last:border-b-0 border-zinc-200/70 dark:border-zinc-800/70"
              >
                <span className="font-medium text-zinc-700 dark:text-zinc-200">
                  {row.label}
                </span>
                <label className="flex justify-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={(bits & row.r) !== 0}
                    onChange={() => toggleBit(row.r)}
                    className="accent-indigo-600"
                  />
                </label>
                <label className="flex justify-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={(bits & row.w) !== 0}
                    onChange={() => toggleBit(row.w)}
                    className="accent-indigo-600"
                  />
                </label>
                <label className="flex justify-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={(bits & row.x) !== 0}
                    onChange={() => toggleBit(row.x)}
                    className="accent-indigo-600"
                  />
                </label>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-3">
            <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
              Octal Mode
            </label>
            <div className="flex items-center gap-1.5">
              {["0644", "0755", "0600", "0777"].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleOctalChange(preset)}
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-indigo-500/15 hover:text-indigo-500 cursor-pointer"
                >
                  {preset}
                </button>
              ))}
              <input
                type="text"
                value={octalText}
                onChange={(e) => handleOctalChange(e.target.value)}
                className="w-16 h-8 px-2 rounded-md text-xs font-mono text-center bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
          </div>

          {item.isDir && (
            <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={recursive}
                onChange={(e) => setRecursive(e.target.checked)}
                className="accent-indigo-600"
              />
              <span>Apply recursively (chmod -R)</span>
            </label>
          )}
        </div>

        <div className="px-4 py-3 bg-zinc-50 dark:bg-[#18181b] border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="h-8 px-3 rounded-md text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !octalText.trim()}
            className="h-8 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white flex items-center gap-1.5 cursor-pointer"
          >
            {busy && <Loader2 className="w-3 h-3 animate-spin" />}
            <span>{busy ? "Applying..." : "Apply"}</span>
          </button>
        </div>
      </form>
    </ModalBackdrop>
  );
};
