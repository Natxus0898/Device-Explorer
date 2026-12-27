import React, { useEffect, useRef, useState } from "react";
import { useExplorerStore } from "../../store/useExplorerStore";

/**
 * Resolves the single shared target device serial for all RightDock views.
 * Uses `dockSerial` (controlled from the RightDock header) if still online,
 * otherwise falls back to the active panel's serial or first online device.
 */
export function useDockSerial(propSerial?: string): string {
  const dockSerial = useExplorerStore((s) => s.dockSerial);
  const devices = useExplorerStore((s) => s.devices);
  const panels = useExplorerStore((s) => s.panels);
  const activePanelId = useExplorerStore((s) => s.activePanelId);

  const online = devices.filter((d) => d.state === "device");
  if (propSerial !== undefined) {
    return online.some((d) => d.serial === propSerial) ? propSerial : "";
  }
  if (online.length === 0) return "";
  if (dockSerial && online.some((d) => d.serial === dockSerial)) {
    return dockSerial;
  }
  const activePanel = panels.find((p) => p.id === activePanelId) ?? panels[0];
  if (activePanel?.serial && online.some((d) => d.serial === activePanel.serial)) {
    return activePanel.serial;
  }
  return online[0]?.serial ?? "";
}

interface DockEmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export const DockEmptyState: React.FC<DockEmptyStateProps> = ({
  icon,
  title,
  description,
  action,
}) => (
  <div className="flex-1 flex flex-col items-center justify-center p-6 text-center select-none">
    <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-500 mb-3">
      {icon}
    </div>
    <div className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
      {title}
    </div>
    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 max-w-[240px] leading-relaxed">
      {description}
    </p>
    {action && <div className="mt-3">{action}</div>}
  </div>
);

interface PopoverButtonProps {
  trigger: (open: boolean) => React.ReactNode;
  children: (close: () => void) => React.ReactNode;
  align?: "left" | "right";
  widthClass?: string;
  title?: string;
  disabled?: boolean;
  buttonClassName?: string;
}

export const PopoverButton: React.FC<PopoverButtonProps> = ({
  trigger,
  children,
  align = "right",
  widthClass = "w-64",
  title,
  disabled,
  buttonClassName,
}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        disabled={disabled}
        title={title}
        onClick={() => setOpen((v) => !v)}
        className={buttonClassName}
      >
        {trigger(open)}
      </button>
      {open && (
        <div
          className={`absolute ${align === "right" ? "right-0" : "left-0"} top-full mt-1.5 ${widthClass} rounded-lg bg-white dark:bg-[#16161a] border border-zinc-200 dark:border-zinc-800 shadow-2xl z-50 animate-fade-in`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
};
