import React, { useEffect, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { AlertCircle, CheckCircle2, Info, Upload, X } from "lucide-react";
import { ActivityRail } from "./components/ActivityRail";
import { AboutModal, CommandPalette } from "./components/CommandPalette";
import { DevicePanelGroup } from "./components/DevicePanelGroup";
import { api } from "./lib/api";
import { Modals } from "./components/Modals";
import { RightDock } from "./components/RightDock";
import { TaskOverlay } from "./components/TaskOverlay";
import { TopBar } from "./components/TopBar";
import { useExplorerStore } from "./store/useExplorerStore";

export const App: React.FC = () => {
  const initApp = useExplorerStore((s) => s.initApp);
  const toasts = useExplorerStore((s) => s.toasts);
  const dismissToast = useExplorerStore((s) => s.dismissToast);
  const rightDock = useExplorerStore((s) => s.rightDock);
  const dockFullWidth = useExplorerStore((s) => s.dockFullWidth);
  const [externalDragOver, setExternalDragOver] = useState(false);

  // Initialize app state & listeners
  useEffect(() => {
    void initApp();
  }, [initApp]);

  // Subscribe to Tauri native OS drag-and-drop (Windows Explorer -> Active Device Panel)
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const type = event.payload.type;
        if (type === "enter" || type === "over") {
          setExternalDragOver(true);
        } else if (type === "leave") {
          setExternalDragOver(false);
        } else if (type === "drop") {
          setExternalDragOver(false);
          const paths = event.payload.paths;
          if (paths && paths.length > 0) {
            const state = useExplorerStore.getState();
            const panel =
              state.panels.find((p) => p.id === state.activePanelId) ??
              state.panels[0];
            if (panel) {
              void state.startUploadFlow(panel.id, panel.activeTabId, paths);
            } else {
              state.addToast("error", "Open a device panel before dropping files");
            }
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      const state = useExplorerStore.getState();
      const activePanel =
        state.panels.find((p) => p.id === state.activePanelId) ??
        state.panels[0];
      const activeTab = activePanel?.tabs.find(
        (t) => t.id === activePanel.activeTabId
      );

      const ctrl = e.ctrlKey || e.metaKey;

      // Shortcuts that work even inside inputs
      if (ctrl && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        state.setCommandPaletteOpen(!state.commandPaletteOpen);
        return;
      }
      if (ctrl && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        state.setRightDock("search");
        return;
      }
      if (ctrl && e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        const targetSerial =
          activePanel?.serial ||
          state.devices.find((d) => d.state === "device")?.serial;
        if (!targetSerial) {
          state.addToast("error", "Connect an ADB device to capture a snapshot");
          return;
        }
        state.addToast("info", "Capturing timestamped device snapshot...");
        void api
          .captureAndSaveSnapshot(targetSerial, "", "ddms")
          .then((meta) => {
            state.bumpSnapshotTick();
            state.addToast(
              "success",
              `Snapshot saved (${meta.timestampSlug} • ${meta.nodeCount} nodes)`
            );
          })
          .catch((err) => {
            state.addToast("error", `Snapshot failed: ${String(err)}`);
          });
        return;
      }
      if (ctrl && e.key.toLowerCase() === "l") {
        e.preventDefault();
        state.triggerFocusPath();
        return;
      }
      if (ctrl && !e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        state.triggerFocusFilter();
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        void state.refreshTab(undefined, undefined, true);
        return;
      }

      if (inInput) return;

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
      const inMirrorStage = Boolean(target?.closest('[data-mirror-stage="true"]'));
      if (anyModalOpen || inMirrorStage) return;

      // Navigation
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        state.goBack();
        return;
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        state.goForward();
        return;
      }
      if ((e.altKey && e.key === "ArrowUp") || e.key === "Backspace") {
        e.preventDefault();
        state.goUp();
        return;
      }

      // Tabs
      if (ctrl && e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        state.reopenClosedTab();
        return;
      }
      if (ctrl && !e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        if (activePanel) state.addTab(activePanel.id);
        return;
      }
      if (ctrl && !e.shiftKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        if (activePanel && activeTab) {
          state.closeTab(activePanel.id, activeTab.id);
        }
        return;
      }

      // New folder
      if (ctrl && e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        state.promptNewFolder();
        return;
      }

      // Clipboard & File ops
      if (ctrl && e.key.toLowerCase() === "c") {
        e.preventDefault();
        state.copySelection();
        return;
      }
      if (ctrl && e.key.toLowerCase() === "x") {
        e.preventDefault();
        state.cutSelection();
        return;
      }
      if (ctrl && e.key.toLowerCase() === "v") {
        e.preventDefault();
        void state.pasteToActive();
        return;
      }
      if (e.key === "Delete") {
        e.preventDefault();
        state.deleteSelection();
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        if (activePanel && activeTab && activeTab.selectedPaths.length === 1) {
          const entry = activeTab.entries.find(
            (x) => x.path === activeTab.selectedPaths[0]
          );
          if (entry) state.promptRename(activePanel.id, activeTab.id, entry);
        }
        return;
      }
      if (e.key === " ") {
        const lastTyped =
          (window as unknown as { __deLastTypeAheadMs?: number })
            .__deLastTypeAheadMs ?? 0;
        if (Date.now() - lastTyped < 1000) return;
        if (activePanel && activeTab && activeTab.selectedPaths.length === 1) {
          const entry = activeTab.entries.find(
            (x) => x.path === activeTab.selectedPaths[0]
          );
          if (entry && !entry.isDir) {
            e.preventDefault();
            state.openPreview({
              serial: activePanel.serial,
              path: entry.path,
              name: entry.name,
              useRoot: activePanel.useRoot,
            });
          }
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100 overflow-hidden">
      <TopBar />

      <main className="flex-1 min-h-0 flex overflow-hidden relative">
        <ActivityRail />
        {!(rightDock && dockFullWidth) && <DevicePanelGroup />}
        <RightDock />

        {/* Native OS Drag-and-Drop Overlay */}
        {externalDragOver && (
          <div className="pointer-events-none absolute inset-0 z-40 bg-indigo-600/10 backdrop-blur-[1px] border-2 border-dashed border-indigo-500 flex items-center justify-center animate-fade-in">
            <div className="px-5 py-3 rounded-xl bg-white/95 dark:bg-[#141418]/95 border border-indigo-500/40 shadow-2xl flex items-center gap-3">
              <Upload className="w-5 h-5 text-indigo-500" />
              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Drop files or folders to upload to active device
              </span>
            </div>
          </div>
        )}
      </main>

      <TaskOverlay />
      <Modals />
      <CommandPalette />
      <AboutModal />

      {/* Toast Stack */}
      {toasts.length > 0 && (
        <div className="fixed bottom-8 left-14 z-50 flex flex-col gap-2 max-w-sm">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`px-3 py-2 rounded-lg shadow-xl border text-xs flex items-center gap-2 backdrop-blur-md animate-slide-up ${
                t.kind === "error"
                  ? "bg-rose-950/90 border-rose-800 text-rose-100"
                  : t.kind === "success"
                  ? "bg-emerald-950/90 border-emerald-800 text-emerald-100"
                  : "bg-zinc-900/90 border-zinc-700 text-zinc-100"
              }`}
            >
              {t.kind === "error" && (
                <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              )}
              {t.kind === "success" && (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              {t.kind === "info" && (
                <Info className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              )}
              <span className="flex-1 break-words">{t.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                className="p-0.5 rounded opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default App;
