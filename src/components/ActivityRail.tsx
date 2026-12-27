import React from "react";
import {
  Activity,
  Command,
  Eye,
  EyeOff,
  FileText,
  Info,
  Layers,
  MonitorSmartphone,
  Moon,
  Package,
  ScrollText,
  Search,
  ShieldAlert,
  Sun,
  Terminal,
  Wrench,
} from "lucide-react";
import {
  type RightDockMode,
  useExplorerStore,
} from "../store/useExplorerStore";

const RAIL_TOOLS: Array<{
  id: Exclude<RightDockMode, null>;
  label: string;
  shortcut?: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: "mirror", label: "Live Mirror", shortcut: "Low-lag screen", icon: MonitorSmartphone },
  { id: "layout", label: "Layout Inspector", shortcut: "Hierarchy & bounds", icon: Layers },
  { id: "apps", label: "Package Manager", shortcut: "Apps & APKs", icon: Package },
  { id: "logcat", label: "Logcat Stream", shortcut: "Live logs", icon: ScrollText },
  { id: "shell", label: "ADB Shell", shortcut: "Interactive terminal", icon: Terminal },
  { id: "search", label: "Device Search", shortcut: "Ctrl+Shift+F", icon: Search },
  { id: "dashboard", label: "Device Dashboard", shortcut: "System & storage", icon: Activity },
  { id: "tools", label: "Device Tools", shortcut: "Capture & Wireless", icon: Wrench },
  { id: "preview", label: "Quick Preview", shortcut: "Space", icon: FileText },
];

export const ActivityRail: React.FC = () => {
  const rightDock = useExplorerStore((s) => s.rightDock);
  const setRightDock = useExplorerStore((s) => s.setRightDock);
  const setDockFullWidth = useExplorerStore((s) => s.setDockFullWidth);
  const settings = useExplorerStore((s) => s.settings);
  const updateSettings = useExplorerStore((s) => s.updateSettings);
  const setPermissionLintOpen = useExplorerStore((s) => s.setPermissionLintOpen);
  const setCommandPaletteOpen = useExplorerStore((s) => s.setCommandPaletteOpen);
  const setAboutModalOpen = useExplorerStore((s) => s.setAboutModalOpen);

  const handleToolClick = (id: Exclude<RightDockMode, null>) => {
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

  return (
    <nav
      aria-label="Developer Tools"
      className="w-12 shrink-0 h-full flex flex-col items-center justify-between py-2 bg-white dark:bg-[#0d0d10] border-r border-zinc-200 dark:border-zinc-800/90 select-none z-20"
    >
      {/* Top: Developer Tool Launchers */}
      <div className="flex flex-col items-center gap-1 w-full px-1.5">
        {RAIL_TOOLS.map((tool) => {
          const Icon = tool.icon;
          const active = rightDock === tool.id;
          return (
            <button
              key={tool.id}
              type="button"
              onClick={() => handleToolClick(tool.id)}
              title={tool.shortcut ? `${tool.label} (${tool.shortcut})` : tool.label}
              className={`relative w-9 h-9 rounded-lg flex items-center justify-center transition-all cursor-pointer group ${
                active
                  ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 shadow-xs"
                  : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
              }`}
            >
              {active && (
                <span className="absolute -left-1.5 top-2 bottom-2 w-[3px] rounded-r-full bg-indigo-500" />
              )}
              <Icon className="w-[17px] h-[17px]" />
            </button>
          );
        })}

        <div className="w-6 h-px bg-zinc-200 dark:bg-zinc-800 my-1" />

        <button
          type="button"
          onClick={() => setPermissionLintOpen(true)}
          title="Permission Security Lint"
          className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-500 dark:text-zinc-400 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-all cursor-pointer"
        >
          <ShieldAlert className="w-[17px] h-[17px]" />
        </button>
      </div>

      {/* Bottom: Utilities & About */}
      <div className="flex flex-col items-center gap-1 w-full px-1.5">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          title="Command Palette (Ctrl+K)"
          className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-all cursor-pointer"
        >
          <Command className="w-[16px] h-[16px]" />
        </button>

        <button
          type="button"
          onClick={() => updateSettings({ showHidden: !settings.showHidden })}
          title={settings.showHidden ? "Hide dotfiles" : "Show hidden dotfiles"}
          className={`w-9 h-9 rounded-lg flex items-center justify-center transition-all cursor-pointer ${
            settings.showHidden
              ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
              : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
          }`}
        >
          {settings.showHidden ? (
            <Eye className="w-[16px] h-[16px]" />
          ) : (
            <EyeOff className="w-[16px] h-[16px]" />
          )}
        </button>

        <button
          type="button"
          onClick={() =>
            updateSettings({
              theme: settings.theme === "dark" ? "light" : "dark",
            })
          }
          title={`Switch to ${settings.theme === "dark" ? "light" : "dark"} theme`}
          className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-all cursor-pointer"
        >
          {settings.theme === "dark" ? (
            <Sun className="w-[16px] h-[16px] text-amber-400" />
          ) : (
            <Moon className="w-[16px] h-[16px] text-indigo-600" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setAboutModalOpen(true)}
          title="About Device Explorer — by Natxus0898"
          className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-500 dark:text-zinc-400 hover:text-indigo-500 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-all cursor-pointer"
        >
          <Info className="w-[16px] h-[16px]" />
        </button>
      </div>
    </nav>
  );
};
