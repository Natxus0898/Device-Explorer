import React, { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { useExplorerStore } from "../store/useExplorerStore";
import { formatBytes, formatEta, formatSpeed } from "../lib/format";

export const TaskOverlay: React.FC = () => {
  const tasksMap = useExplorerStore((s) => s.tasks);
  const cancelTask = useExplorerStore((s) => s.cancelTask);
  const dismissTask = useExplorerStore((s) => s.dismissTask);
  const [collapsed, setCollapsed] = useState(false);

  const tasks = Object.values(tasksMap);
  if (tasks.length === 0) return null;

  const runningCount = tasks.filter((t) => t.status === "running").length;
  const finishedTasks = tasks.filter((t) => t.status !== "running");

  const handleClearDone = () => {
    for (const task of finishedTasks) {
      dismissTask(task.taskId);
    }
  };

  return (
    <div className="fixed bottom-8 right-4 z-40 w-[360px] max-w-[calc(100vw-2rem)] rounded-xl bg-white/95 dark:bg-[#141418]/95 backdrop-blur-md border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden animate-slide-up">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-zinc-50/90 dark:bg-[#18181c] border-b border-zinc-200/80 dark:border-zinc-800/80 select-none">
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-expanded={!collapsed}
          className="flex-1 min-w-0 flex items-center gap-2 text-left text-xs font-semibold text-zinc-800 dark:text-zinc-100 cursor-pointer rounded py-0.5"
        >
          {runningCount > 0 ? (
            <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          )}
          <span className="truncate">
            {runningCount > 0
              ? `Transfers & Tasks (${runningCount} active)`
              : `Transfers & Tasks (${tasks.length})`}
          </span>
          <span className="text-zinc-400 shrink-0">
            {collapsed ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </span>
        </button>
        {finishedTasks.length > 0 && (
          <button
            type="button"
            onClick={handleClearDone}
            className="px-2 py-0.5 rounded text-[11px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
          >
            Clear done
          </button>
        )}
      </div>

      {/* Task list */}
      {!collapsed && (
        <div className="max-h-72 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
          {tasks.map((task) => {
            const pct =
              task.bytesTotal > 0
                ? Math.min(100, (task.bytesDone / task.bytesTotal) * 100)
                : task.itemsTotal > 0
                ? Math.min(100, (task.itemsDone / task.itemsTotal) * 100)
                : task.status === "completed"
                ? 100
                : 0;

            const speed = formatSpeed(task.speedBps);
            const eta = formatEta(task.etaSeconds);

            return (
              <div key={task.taskId} className="px-3.5 py-2.5 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {task.status === "running" && (
                        <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />
                      )}
                      {task.status === "completed" && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      )}
                      {task.status === "error" && (
                        <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                      )}
                      {task.status === "cancelled" && (
                        <XCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      )}
                      <span className="text-xs font-medium text-zinc-800 dark:text-zinc-100 truncate">
                        {task.label}
                      </span>
                    </div>
                    {task.currentItem && task.status === "running" && (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                        {task.currentItem}
                      </p>
                    )}
                    {task.error && (
                      <p className="text-[11px] text-rose-500 truncate mt-0.5">
                        {task.error}
                      </p>
                    )}
                  </div>

                  {task.status === "running" ? (
                    <button
                      type="button"
                      onClick={() => void cancelTask(task.taskId)}
                      className="px-2 py-0.5 text-[11px] font-medium rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-rose-500/15 hover:text-rose-500 transition-colors cursor-pointer shrink-0"
                    >
                      Cancel
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => dismissTask(task.taskId)}
                      className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer shrink-0"
                      title="Dismiss"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Progress bar */}
                <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-150 ${
                      task.status === "error"
                        ? "bg-rose-500"
                        : task.status === "cancelled"
                        ? "bg-amber-500"
                        : task.status === "completed"
                        ? "bg-emerald-500"
                        : "bg-indigo-500"
                    }`}
                    style={{
                      width: `${
                        task.status === "running" && pct === 0 ? 15 : pct
                      }%`,
                    }}
                  />
                </div>

                {/* Stats row */}
                <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                  <span>
                    {task.bytesTotal > 0
                      ? `${formatBytes(task.bytesDone)} / ${formatBytes(task.bytesTotal)}`
                      : task.itemsTotal > 0
                      ? `${task.itemsDone} / ${task.itemsTotal} items`
                      : task.status}
                  </span>
                  <span className="flex items-center gap-2">
                    {task.itemsTotal > 1 && task.bytesTotal > 0 && (
                      <span>
                        {task.itemsDone}/{task.itemsTotal}
                      </span>
                    )}
                    {speed && <span>{speed}</span>}
                    {eta && <span>{eta}</span>}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
