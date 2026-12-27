import React, { useState } from "react";
import {
  Activity,
  Folder,
  Layers,
  MonitorSmartphone,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Search,
  ShieldAlert,
  Terminal,
  Wrench,
} from "lucide-react";
import {
  type RightDockMode,
  useExplorerStore,
} from "../store/useExplorerStore";

const RAIL_STORAGE_KEY = "de.railExpanded";

type RailItem =
  | {
      kind: "files";
      id: "files";
      label: string;
      shortcut?: string;
      icon: React.FC<{ className?: string }>;
    }
  | {
      kind: "dock";
      id: Exclude<RightDockMode, null>;
      label: string;
      shortcut?: string;
      icon: React.FC<{ className?: string }>;
    }
  | {
      kind: "lint";
      id: "lint";
      label: string;
      shortcut?: string;
      icon: React.FC<{ className?: string }>;
    };

const RAIL_GROUPS: Array<{
  label: string;
  items: RailItem[];
}> = [
  {
    label: "Workspace",
    items: [
      { kind: "files", id: "files", label: "Files", icon: Folder },
      {
        kind: "dock",
        id: "search",
        label: "Search",
        shortcut: "Ctrl+Shift+F",
        icon: Search,
      },
    ],
  },
  {
    label: "Screen",
    items: [
      {
        kind: "dock",
        id: "mirror",
        label: "Live Mirror",
        shortcut: "Low-lag screen",
        icon: MonitorSmartphone,
      },
      {
        kind: "dock",
        id: "layout",
        label: "Layout Inspector",
        shortcut: "Hierarchy & bounds",
        icon: Layers,
      },
    ],
  },
  {
    label: "Debug",
    items: [
      {
        kind: "dock",
        id: "logcat",
        label: "Logcat",
        shortcut: "Live logs",
        icon: ScrollText,
      },
      {
        kind: "dock",
        id: "shell",
        label: "ADB Shell",
        shortcut: "Interactive terminal",
        icon: Terminal,
      },
    ],
  },
  {
    label: "System",
    items: [
      {
        kind: "dock",
        id: "apps",
        label: "Apps",
        shortcut: "Packages & APKs",
        icon: Package,
      },
      {
        kind: "dock",
        id: "dashboard",
        label: "Dashboard",
        shortcut: "System & storage",
        icon: Activity,
      },
      {
        kind: "dock",
        id: "tools",
        label: "Tools",
        shortcut: "Capture & Wireless",
        icon: Wrench,
      },
      {
        kind: "lint",
        id: "lint",
        label: "Security Lint",
        shortcut: "Permission audit",
        icon: ShieldAlert,
      },
    ],
  },
];

function loadInitialExpanded(): boolean {
  try {
    const raw = window.localStorage.getItem(RAIL_STORAGE_KEY);
    return raw === "true" || raw === "1";
  } catch {
    return false;
  }
}

export const ActivityRail: React.FC = () => {
  const rightDock = useExplorerStore((s) => s.rightDock);
  const dockFullWidth = useExplorerStore((s) => s.dockFullWidth);
  const setRightDock = useExplorerStore((s) => s.setRightDock);
  const setDockFullWidth = useExplorerStore((s) => s.setDockFullWidth);
  const setPermissionLintOpen = useExplorerStore((s) => s.setPermissionLintOpen);

  const [expanded, setExpanded] = useState<boolean>(loadInitialExpanded);

  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(RAIL_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleDockClick = (id: Exclude<RightDockMode, null>) => {
    if (rightDock === id) {
      setRightDock(null);
      setDockFullWidth(false);
    } else {
      setRightDock(id);
      if (id === "layout") {
        setDockFullWidth(true);
      }
    }
  };

  const handleFilesClick = () => {
    setRightDock(null);
    setDockFullWidth(false);
  };

  const filesActive = !rightDock || !dockFullWidth;

  return (
    <nav
      aria-label="Workspace Navigation"
      className={`${
        expanded ? "w-44" : "w-12"
      } shrink-0 h-full flex flex-col justify-between py-2 bg-white dark:bg-[#0d0d10] border-r border-zinc-200 dark:border-zinc-800/90 select-none z-20 transition-[width] duration-150 ease-out`}
    >
      {/* Grouped Tool Launchers */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col px-1.5 gap-1">
        {RAIL_GROUPS.map((group, groupIdx) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            {groupIdx > 0 && (
              <div
                className={`${
                  expanded ? "mx-2 my-1.5" : "mx-auto w-6 my-1"
                } h-px bg-zinc-200/90 dark:bg-zinc-800/90`}
              />
            )}
            {expanded && (
              <div className="px-2 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500 truncate">
                {group.label}
              </div>
            )}
            {group.items.map((item) => {
              const Icon = item.icon;
              const active =
                item.kind === "files"
                  ? filesActive
                  : item.kind === "dock"
                  ? rightDock === item.id
                  : false;
              const isLint = item.kind === "lint";

              const onClick = () => {
                if (item.kind === "files") {
                  handleFilesClick();
                } else if (item.kind === "dock") {
                  handleDockClick(item.id);
                } else {
                  setPermissionLintOpen(true);
                }
              };

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={onClick}
                  title={
                    item.shortcut
                      ? `${item.label} (${item.shortcut})`
                      : item.label
                  }
                  className={`relative h-8 rounded-lg flex items-center transition-colors cursor-pointer ${
                    expanded
                      ? "w-full px-2.5 gap-2.5 justify-start"
                      : "w-9 mx-auto justify-center"
                  } ${
                    active
                      ? "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 font-medium"
                      : isLint
                      ? "text-zinc-500 dark:text-zinc-400 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                      : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                  }`}
                >
                  {active && (
                    <span
                      className={`absolute top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-indigo-500 ${
                        expanded ? "-left-1.5" : "-left-1.5"
                      }`}
                    />
                  )}
                  <Icon className="w-4 h-4 shrink-0" />
                  {expanded && (
                    <span className="text-xs truncate">{item.label}</span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      {/* Bottom: Collapse / Expand Toggle */}
      <div className="pt-2 mt-1 border-t border-zinc-200/80 dark:border-zinc-800/80 px-1.5">
        <button
          type="button"
          onClick={toggleExpanded}
          title={expanded ? "Collapse navigation" : "Expand navigation"}
          className={`h-8 rounded-lg flex items-center text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer ${
            expanded
              ? "w-full px-2.5 gap-2.5 justify-start"
              : "w-9 mx-auto justify-center"
          }`}
        >
          {expanded ? (
            <PanelLeftClose className="w-4 h-4 shrink-0" />
          ) : (
            <PanelLeftOpen className="w-4 h-4 shrink-0" />
          )}
          {expanded && <span className="text-xs truncate">Collapse</span>}
        </button>
      </div>
    </nav>
  );
};
