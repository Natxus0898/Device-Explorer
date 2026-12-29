import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Eye,
  FolderOpen,
  HardDrive,
  History,
  LayoutGrid,
  Loader2,
  Maximize2,
  Minimize2,
  Package,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  Undo2,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useExplorerStore } from "../store/useExplorerStore";
import type {
  AppCleanerEntry,
  AppCleanerScanResponse,
  AppPreviewInfo,
  CleanerActionItemResult,
  CleanerBatchItem,
  CleanerBatchProgressEvent,
  DeviceJournalEntry,
  InstallSource,
  SafetyTier,
} from "../types";
import { DockEmptyState } from "./ui/DockPrimitives";

const cleanerScanCache = new Map<string, AppCleanerScanResponse>();
const appPreviewCache = new Map<string, AppPreviewInfo>();
const appPeekCache = new Map<string, string>();
const appPreviewInFlight = new Set<string>();

function cacheKey(serial: string, pkg: string): string {
  return `${serial}|${pkg}`;
}

export interface AppCleanerViewProps {
  serial: string;
  serialUseRoot: boolean;
  onPackagesMutated: () => void;
}

type BucketId =
  | "unused"
  | "hogs"
  | "bloat"
  | "sideloaded"
  | "disabled"
  | "all_user"
  | "internal_modules";

interface BucketDef {
  id: BucketId;
  title: string;
  description: string;
  accent: "amber" | "rose" | "emerald" | "indigo" | "zinc" | "slate";
  icon: React.FC<{ className?: string }>;
  apps: AppCleanerEntry[];
  totalBytes: number;
}

interface QueuedCleanerItem {
  app: AppCleanerEntry;
  action: "uninstall" | "disable";
}

type DecisionKind = "keep" | "skip" | "disable" | "uninstall";

interface UndoRecord {
  packageName: string;
  decision: DecisionKind;
  prevIndex: number;
  prevQueued?: QueuedCleanerItem;
}

const TREEMAP_MAX_CELLS = 24;

type BatchItemLiveStatus = {
  status: "pending" | "running" | "ok" | "error";
  message?: string;
};

interface CleanupOverlayState {
  items: QueuedCleanerItem[];
  completed: number;
  total: number;
  currentPkg: string | null;
  itemStatus: Record<string, BatchItemLiveStatus>;
  startedAtMs: number;
  elapsedMs: number;
  finished: boolean;
  okCount: number;
  failCount: number;
}

const AVATAR_PALETTES = [
  "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/25",
  "bg-violet-500/15 text-violet-600 dark:text-violet-300 border-violet-500/25",
  "bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/25",
  "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/25",
  "bg-amber-500/15 text-amber-600 dark:text-amber-300 border-amber-500/25",
  "bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/25",
  "bg-teal-500/15 text-teal-600 dark:text-teal-300 border-teal-500/25",
  "bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-300 border-fuchsia-500/25",
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function getAvatarClass(pkg: string): string {
  return AVATAR_PALETTES[hashString(pkg) % AVATAR_PALETTES.length];
}

function getMonogram(displayName: string, packageName: string): string {
  const cleaned = displayName.trim();
  if (cleaned.length >= 2) {
    const words = cleaned.split(/[\s._-]+/).filter(Boolean);
    if (words.length >= 2) {
      const first = words[0]?.charAt(0) ?? "";
      const second = words.slice(1, 2)[0]?.charAt(0) ?? "";
      return (first + second).toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }
  const tail = packageName.split(".").pop() || packageName;
  return tail.slice(0, 2).toUpperCase();
}

function formatDumpsysDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const datePart = trimmed.split(" ")[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    const parsed = new Date(`${datePart}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
    }
  }
  return trimmed.slice(0, 16);
}

function formatVersionBadge(versionName: string | null | undefined): string | null {
  if (!versionName) return null;
  const v = versionName.trim();
  if (!v) return null;
  return v.startsWith("v") || v.startsWith("V") ? v : `v${v}`;
}

function formatInstallSource(src: InstallSource): { label: string; tone: string } {
  switch (src.kind) {
    case "play_store":
      return { label: "Play Store", tone: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20" };
    case "galaxy_store":
      return { label: "Galaxy Store", tone: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20" };
    case "amazon_appstore":
      return { label: "Amazon Store", tone: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20" };
    case "xiaomi_get_apps":
      return { label: "GetApps", tone: "bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/20" };
    case "huawei_app_gallery":
      return { label: "AppGallery", tone: "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20" };
    case "oem_store":
      return { label: "OEM Store", tone: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20" };
    case "f_droid":
      return { label: "F-Droid", tone: "bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/20" };
    case "preinstalled":
      return { label: "Preinstalled", tone: "bg-zinc-500/10 text-zinc-600 dark:text-zinc-400 border-zinc-500/20" };
    case "sideloaded":
      return { label: "Sideloaded", tone: "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20" };
    case "other": {
      const short = src.package.split(".").pop() || src.package;
      return { label: short, tone: "bg-zinc-500/10 text-zinc-600 dark:text-zinc-400 border-zinc-500/20" };
    }
  }
}

function formatSafetyTier(tier: SafetyTier): {
  label: string;
  tone: string;
  icon: React.FC<{ className?: string }>;
} {
  switch (tier) {
    case "user":
      return { label: "User", tone: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20", icon: Package };
    case "recommended_bloat":
      return { label: "Safe Bloat", tone: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25", icon: ShieldCheck };
    case "optional_system":
      return { label: "Caution", tone: "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25", icon: AlertTriangle };
    case "protected":
      return { label: "Protected", tone: "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/25", icon: ShieldAlert };
  }
}

function formatForegroundDuration(ms: number): string {
  if (!ms || ms <= 0) return "";
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 1) return "<1m fg";
  if (totalMin < 60) return `${totalMin}m fg`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m fg` : `${h}h fg`;
}

function formatUsageTelemetry(app: AppCleanerEntry) {
  const fgLabel = formatForegroundDuration(app.foregroundMs);
  if (app.lastUsedEpoch === null || app.lastUsedEpoch <= 0) {
    return {
      label: "Never opened",
      tone: "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/20",
      fgLabel,
    };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const diffDays = Math.max(0, Math.floor((nowSec - app.lastUsedEpoch) / 86400));
  if (diffDays === 0) {
    return { label: "Active today", tone: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/20", fgLabel };
  }
  if (diffDays <= 7) {
    return { label: `Used ${diffDays}d ago`, tone: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20", fgLabel };
  }
  if (diffDays <= 30) {
    return { label: `Used ${diffDays}d ago`, tone: "bg-zinc-500/10 text-zinc-600 dark:text-zinc-300 border-zinc-500/20", fgLabel };
  }
  return { label: `Unused ${diffDays}d`, tone: "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25", fgLabel };
}

const BUCKET_ACCENT_STYLES: Record<
  BucketDef["accent"],
  { iconWrap: string; badge: string; borderHover: string }
> = {
  amber: { iconWrap: "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/20", badge: "text-amber-600 dark:text-amber-400", borderHover: "hover:border-amber-500/40" },
  rose: { iconWrap: "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/20", badge: "text-rose-600 dark:text-rose-400", borderHover: "hover:border-rose-500/40" },
  emerald: { iconWrap: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/20", badge: "text-emerald-600 dark:text-emerald-400", borderHover: "hover:border-emerald-500/40" },
  indigo: { iconWrap: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 border-indigo-500/20", badge: "text-indigo-600 dark:text-indigo-400", borderHover: "hover:border-indigo-500/40" },
  zinc: { iconWrap: "bg-zinc-500/12 text-zinc-600 dark:text-zinc-300 border-zinc-500/20", badge: "text-zinc-600 dark:text-zinc-300", borderHover: "hover:border-zinc-400 dark:hover:border-zinc-600" },
  slate: { iconWrap: "bg-slate-500/12 text-slate-600 dark:text-slate-300 border-slate-500/20", badge: "text-slate-600 dark:text-slate-300", borderHover: "hover:border-slate-400 dark:hover:border-slate-600" },
};

interface AppIconBadgeProps {
  packageName: string;
  displayName: string;
  iconDataUrl?: string | null;
  size?: "sm" | "md" | "lg";
}

const AppIconBadge: React.FC<AppIconBadgeProps> = ({
  packageName,
  displayName,
  iconDataUrl,
  size = "md",
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [iconDataUrl, packageName]);

  const sizeClasses =
    size === "lg"
      ? "w-16 h-16 rounded-2xl text-xl"
      : size === "sm"
      ? "w-7 h-7 rounded-lg text-[10px]"
      : "w-11 h-11 rounded-xl text-sm";

  if (iconDataUrl && !imgFailed) {
    return (
      <div
        className={`${sizeClasses} bg-zinc-100/90 dark:bg-zinc-800/80 border border-zinc-200/90 dark:border-zinc-700/80 p-1 flex items-center justify-center shrink-0 overflow-hidden shadow-xs select-none`}
      >
        <img
          src={iconDataUrl}
          alt={displayName}
          draggable={false}
          onError={() => setImgFailed(true)}
          className="w-full h-full object-contain rounded-[inherit]"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClasses} border font-bold flex items-center justify-center shrink-0 select-none ${getAvatarClass(packageName)}`}
    >
      {getMonogram(displayName, packageName)}
    </div>
  );
};

export const AppCleanerView: React.FC<AppCleanerViewProps> = ({
  serial,
  serialUseRoot,
  onPackagesMutated,
}) => {
  const addToast = useExplorerStore((s) => s.addToast);
  const navigateToSearchHit = useExplorerStore((s) => s.navigateToSearchHit);
  const dockFullWidth = useExplorerStore((s) => s.dockFullWidth);
  const setDockFullWidth = useExplorerStore((s) => s.setDockFullWidth);
  const commandPaletteOpen = useExplorerStore((s) => s.commandPaletteOpen);
  const confirmModalOpen = useExplorerStore((s) => Boolean(s.confirmModal));
  const aboutModalOpen = useExplorerStore((s) => s.aboutModalOpen);

  const [scan, setScan] = useState<AppCleanerScanResponse | null>(() =>
    serial ? cleanerScanCache.get(serial) ?? null : null
  );
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [trimmingCaches, setTrimmingCaches] = useState(false);

  const [view, setView] = useState<"buckets" | "deck">("buckets");
  const [overviewMode, setOverviewMode] = useState<"buckets" | "treemap">("buckets");
  const [activeBucketId, setActiveBucketId] = useState<BucketId | null>(null);
  const [deckApps, setDeckApps] = useState<AppCleanerEntry[]>([]);
  const [deckIndex, setDeckIndex] = useState(0);
  const [undoStack, setUndoStack] = useState<UndoRecord[]>([]);
  const [launchingPkg, setLaunchingPkg] = useState<string | null>(null);
  const [copiedPkg, setCopiedPkg] = useState<string | null>(null);

  const [previews, setPreviews] = useState<Record<string, AppPreviewInfo>>({});
  const [peekScreens, setPeekScreens] = useState<Record<string, string>>({});
  const [peekingPkg, setPeekingPkg] = useState<string | null>(null);

  const [queue, setQueue] = useState<QueuedCleanerItem[]>([]);
  const [sheetMode, setSheetMode] = useState<"none" | "review" | "history">("none");
  const [backupBeforeUninstall, setBackupBeforeUninstall] = useState(false);
  const [backupDir, setBackupDir] = useState<string | null>(null);
  const [executing, setExecuting] = useState(false);
  const [batchResults, setBatchResults] = useState<Record<string, CleanerActionItemResult>>({});
  const [overlayState, setOverlayState] = useState<CleanupOverlayState | null>(null);
  const [journalEntries, setJournalEntries] = useState<DeviceJournalEntry[]>([]);
  const [clearingJournal, setClearingJournal] = useState(false);
  const [restoringPkg, setRestoringPkg] = useState<string | null>(null);

  const dismissTimerRef = useRef<number | null>(null);

  const getPreview = useCallback(
    (pkg: string): AppPreviewInfo | undefined => {
      if (previews[pkg]) return previews[pkg];
      if (!serial) return undefined;
      return appPreviewCache.get(cacheKey(serial, pkg));
    },
    [previews, serial]
  );

  const getAppName = useCallback(
    (app: Pick<AppCleanerEntry, "packageName" | "displayName">): string => {
      return getPreview(app.packageName)?.appName || app.displayName;
    },
    [getPreview]
  );

  const ensurePreview = useCallback(
    (app: AppCleanerEntry) => {
      if (!serial) return;
      const key = cacheKey(serial, app.packageName);
      const cached = appPreviewCache.get(key);
      if (cached) {
        setPreviews((prev) => (prev[app.packageName] ? prev : { ...prev, [app.packageName]: cached }));
        return;
      }
      if (appPreviewInFlight.has(key)) return;
      appPreviewInFlight.add(key);
      void api
        .cleanerGetAppPreview(serial, app.packageName, app.apkPath)
        .then((info) => {
          appPreviewCache.set(key, info);
          setPreviews((prev) => ({ ...prev, [app.packageName]: info }));
        })
        .catch(() => {
          // Gracefully ignore preview fetch errors; monogram & fallback displayName remain
        })
        .finally(() => {
          appPreviewInFlight.delete(key);
        });
    },
    [serial]
  );

  const loadJournal = useCallback(async (targetSerial: string) => {
    if (!targetSerial) return;
    try {
      const entries = await api.journalListEntries(targetSerial);
      const cleanerEntries = entries
        .filter((e) => e.action === "uninstall" || e.action === "disable")
        .sort((a, b) => b.timestampMs - a.timestampMs);
      setJournalEntries(cleanerEntries);
    } catch {
      // Best-effort persistent journal hydration
    }
  }, []);

  const runScan = useCallback(
    async (targetSerial: string, forceRefresh = false) => {
      if (!targetSerial) return;
      if (!forceRefresh) {
        const cached = cleanerScanCache.get(targetSerial);
        if (cached) {
          setScan(cached);
          setScanError(null);
          return;
        }
      }
      setScanning(true);
      setScanError(null);
      try {
        const res = await api.cleanerScanApps(targetSerial);
        cleanerScanCache.set(targetSerial, res);
        setScan(res);
      } catch (err) {
        const msg = String(err);
        setScanError(msg);
        addToast("error", `Cleaner scan failed: ${msg}`);
      } finally {
        setScanning(false);
      }
    },
    [addToast]
  );

  useEffect(() => {
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    setView("buckets");
    setOverviewMode("buckets");
    setActiveBucketId(null);
    setDeckApps([]);
    setDeckIndex(0);
    setUndoStack([]);
    setQueue([]);
    setSheetMode("none");
    setBatchResults({});
    setOverlayState(null);
    setJournalEntries([]);
    setScanError(null);
    setPeekingPkg(null);

    if (!serial) {
      setScan(null);
      setPreviews({});
      setPeekScreens({});
      return;
    }

    // Hydrate cached previews and peek screenshots for this serial
    const hydratedPreviews: Record<string, AppPreviewInfo> = {};
    const prefix = `${serial}|`;
    for (const [k, v] of appPreviewCache.entries()) {
      if (k.startsWith(prefix)) hydratedPreviews[k.slice(prefix.length)] = v;
    }
    setPreviews(hydratedPreviews);

    const hydratedPeeks: Record<string, string> = {};
    for (const [k, v] of appPeekCache.entries()) {
      if (k.startsWith(prefix)) hydratedPeeks[k.slice(prefix.length)] = v;
    }
    setPeekScreens(hydratedPeeks);

    void loadJournal(serial);

    const cached = cleanerScanCache.get(serial);
    if (cached) {
      setScan(cached);
    } else {
      setScan(null);
      void runScan(serial, false);
    }
  }, [serial, runScan, loadJournal]);

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current !== null) {
        window.clearTimeout(dismissTimerRef.current);
      }
    };
  }, []);

  // Prefetch preview for current card + next 3 cards in the Triage Deck
  useEffect(() => {
    if (view !== "deck" || !serial || deckApps.length === 0) return;
    const end = Math.min(deckApps.length, deckIndex + 4);
    for (let i = deckIndex; i < end; i++) {
      const target = deckApps[i];
      if (target) ensurePreview(target);
    }
  }, [view, serial, deckApps, deckIndex, ensurePreview]);

  // Ensure previews for queued items when opening Review sheet
  useEffect(() => {
    if (sheetMode !== "review" || !serial) return;
    for (const item of queue) {
      ensurePreview(item.app);
    }
  }, [sheetMode, serial, queue, ensurePreview]);

  // Live elapsed timer for full-window cleanup progress overlay
  useEffect(() => {
    if (!executing) return;
    const id = window.setInterval(() => {
      setOverlayState((prev) =>
        prev && !prev.finished
          ? { ...prev, elapsedMs: Date.now() - prev.startedAtMs }
          : prev
      );
    }, 100);
    return () => window.clearInterval(id);
  }, [executing]);

  const { buckets, internalModulesBucket, removedSystemApps, heroStats } = useMemo(() => {
    const apps = scan?.apps ?? [];
    const nowSec = Math.floor(Date.now() / 1000);
    const thirtyDaysSec = 30 * 86400;

    const installed = apps.filter((a) => !a.isUninstalledForUser);

    // Normal launchable user apps (excludes language packs, plugins & internal OEM modules)
    const installedUser = installed
      .filter((a) => !a.isSystem && a.hasLauncher && !a.isInternalModule)
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const unusedApps = installedUser
      .filter((a) => a.lastUsedEpoch === null || nowSec - a.lastUsedEpoch > thirtyDaysSec)
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const bigApps = installedUser.filter((a) => a.totalBytes >= 100 * 1024 * 1024);
    const hogsApps = bigApps.length > 0 ? bigApps : installedUser.slice(0, 15);

    const bloatApps = installed
      .filter((a) => a.safetyTier === "recommended_bloat" && !a.isInternalModule)
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const sideloadedApps = installedUser
      .filter((a) => a.installSource.kind === "sideloaded")
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const disabledApps = installed
      .filter((a) => a.isDisabled)
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const internalModules = installed
      .filter((a) => a.isInternalModule || (!a.isSystem && !a.hasLauncher))
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const removedSys = apps
      .filter((a) => a.isUninstalledForUser)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));

    const sumBytes = (list: AppCleanerEntry[]) =>
      list.reduce((acc, item) => acc + item.totalBytes, 0);

    const defs: BucketDef[] = [
      {
        id: "unused",
        title: "Unused 30d+",
        description: "User apps never opened or untouched for 30+ days",
        accent: "amber",
        icon: Clock,
        apps: unusedApps,
        totalBytes: sumBytes(unusedApps),
      },
      {
        id: "hogs",
        title: "Space Hogs",
        description: bigApps.length > 0 ? "Largest user apps using 100 MB or more" : "Top 15 largest user apps on this device",
        accent: "rose",
        icon: HardDrive,
        apps: hogsApps,
        totalBytes: sumBytes(hogsApps),
      },
      {
        id: "bloat",
        title: "Safe Bloatware",
        description: "Known OEM & carrier preloads safe to remove for user 0",
        accent: "emerald",
        icon: ShieldCheck,
        apps: bloatApps,
        totalBytes: sumBytes(bloatApps),
      },
      {
        id: "sideloaded",
        title: "Sideloaded / Dev",
        description: "ADB-installed debug builds and sideloaded APKs",
        accent: "indigo",
        icon: Terminal,
        apps: sideloadedApps,
        totalBytes: sumBytes(sideloadedApps),
      },
      {
        id: "disabled",
        title: "Disabled Apps",
        description: "Frozen packages currently disabled on this device",
        accent: "zinc",
        icon: Ban,
        apps: disabledApps,
        totalBytes: sumBytes(disabledApps),
      },
      {
        id: "all_user",
        title: "All User Apps",
        description: "Every launchable third-party app sorted largest first",
        accent: "slate",
        icon: Package,
        apps: installedUser,
        totalBytes: sumBytes(installedUser),
      },
    ];

    const internalBucket: BucketDef = {
      id: "internal_modules",
      title: "Language Packs & OEM Modules",
      description: "Non-launchable voice packs, plugins & OEM stack modules — keep unless sure",
      accent: "amber",
      icon: Cpu,
      apps: internalModules,
      totalBytes: sumBytes(internalModules),
    };

    // Hero reclaimable footprint counts normal user apps + safe bloatware (not language packs / internal OEM stack modules)
    const reclaimable = installed.filter(
      (a) =>
        (!a.isSystem && a.hasLauncher && !a.isInternalModule) ||
        (a.safetyTier === "recommended_bloat" && !a.isInternalModule)
    );
    const apkBytes = reclaimable.reduce((acc, a) => acc + a.apkBytes, 0);
    const dataBytes = reclaimable.reduce((acc, a) => acc + a.dataBytes, 0);
    const cacheBytes = reclaimable.reduce((acc, a) => acc + a.cacheBytes, 0);
    const totalReclaimableBytes = apkBytes + dataBytes + cacheBytes;

    return {
      buckets: defs,
      internalModulesBucket: internalBucket,
      removedSystemApps: removedSys,
      heroStats: {
        reclaimableCount: reclaimable.length,
        totalScannedCount: installed.length,
        apkBytes,
        dataBytes,
        cacheBytes,
        totalReclaimableBytes,
        totalCacheBytes: scan?.totalCacheBytes ?? cacheBytes,
      },
    };
  }, [scan]);

  const activeBucket = useMemo(() => {
    if (activeBucketId === "internal_modules") return internalModulesBucket;
    return buckets.find((b) => b.id === activeBucketId) ?? null;
  }, [buckets, internalModulesBucket, activeBucketId]);

  const queuedTotalBytes = useMemo(
    () => queue.reduce((acc, item) => acc + item.app.totalBytes, 0),
    [queue]
  );

  const queueByPkg = useMemo(() => {
    const map = new Map<string, QueuedCleanerItem>();
    for (const item of queue) map.set(item.app.packageName, item);
    return map;
  }, [queue]);

  const currentCard = view === "deck" ? deckApps[deckIndex] ?? null : null;
  const nextCard = view === "deck" ? deckApps[deckIndex + 1] ?? null : null;
  const deckComplete = view === "deck" && deckApps.length > 0 && deckIndex >= deckApps.length;

  const allUserBucket = useMemo(
    () => buckets.find((b) => b.id === "all_user") ?? null,
    [buckets]
  );

  // Prefetch previews for top treemap cells when Storage Map is active
  useEffect(() => {
    if (view !== "buckets" || overviewMode !== "treemap" || !serial || !allUserBucket) return;
    const topApps = allUserBucket.apps.slice(0, TREEMAP_MAX_CELLS);
    for (const app of topApps) {
      ensurePreview(app);
    }
  }, [view, overviewMode, serial, allUserBucket, ensurePreview]);

  const openBucket = (bucket: BucketDef, startIndex = 0) => {
    if (bucket.apps.length === 0) return;
    const clamped = Math.max(0, Math.min(startIndex, bucket.apps.length - 1));
    setActiveBucketId(bucket.id);
    setDeckApps(bucket.apps);
    setDeckIndex(clamped);
    setUndoStack([]);
    setView("deck");
  };

  const handleTrimCaches = async () => {
    if (!serial || trimmingCaches) return;
    setTrimmingCaches(true);
    try {
      const msg = await api.cleanerTrimCaches(serial);
      addToast("success", msg ? `Trimmed caches: ${msg.trim()}` : "Trimmed app caches across device");
      await runScan(serial, true);
    } catch (err) {
      addToast("error", `Trim caches failed: ${String(err)}`);
    } finally {
      setTrimmingCaches(false);
    }
  };

  const handleDecision = useCallback(
    (decision: DecisionKind) => {
      const card = deckApps[deckIndex];
      if (!card) return;
      const resolvedName = getAppName(card);
      if ((decision === "uninstall" || decision === "disable") && card.safetyTier === "protected") {
        addToast("info", `${resolvedName} is a protected core package`);
        return;
      }
      if (decision === "disable" && card.isDisabled) {
        addToast("info", `${resolvedName} is already disabled`);
        return;
      }

      const prevQueued = queueByPkg.get(card.packageName);
      setUndoStack((prev) => [
        ...prev,
        { packageName: card.packageName, decision, prevIndex: deckIndex, prevQueued },
      ]);

      if (decision === "uninstall" || decision === "disable") {
        setQueue((prev) => {
          const filtered = prev.filter((q) => q.app.packageName !== card.packageName);
          return [...filtered, { app: card, action: decision }];
        });
      } else if (decision === "keep" && prevQueued) {
        setQueue((prev) => prev.filter((q) => q.app.packageName !== card.packageName));
      }

      setDeckIndex((idx) => idx + 1);
    },
    [deckApps, deckIndex, queueByPkg, addToast, getAppName]
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setDeckIndex(last.prevIndex);
    setQueue((prev) => {
      const without = prev.filter((q) => q.app.packageName !== last.packageName);
      return last.prevQueued ? [...without, last.prevQueued] : without;
    });
  }, [undoStack]);

  useEffect(() => {
    if (view !== "deck" || sheetMode !== "none" || overlayState !== null || executing) return;
    if (commandPaletteOpen || confirmModalOpen || aboutModalOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "z" || e.key === "Z") {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (!currentCard) return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleDecision("keep");
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        handleDecision("skip");
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        handleDecision("disable");
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleDecision("uninstall");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    view,
    sheetMode,
    overlayState,
    executing,
    commandPaletteOpen,
    confirmModalOpen,
    aboutModalOpen,
    currentCard,
    handleDecision,
    handleUndo,
  ]);

  const handleLaunchApp = async (app: AppCleanerEntry) => {
    if (!serial || launchingPkg) return;
    setLaunchingPkg(app.packageName);
    try {
      await api.packageAction(serial, app.packageName, "launch");
      addToast("success", `Launched ${getAppName(app)} on device`);
    } catch (err) {
      addToast("error", `Launch failed: ${String(err)}`);
    } finally {
      setLaunchingPkg(null);
    }
  };

  const handlePeekScreen = async (app: AppCleanerEntry) => {
    if (!serial || peekingPkg) return;
    setPeekingPkg(app.packageName);
    try {
      const dataUrl = await api.cleanerPeekAppScreen(serial, app.packageName);
      appPeekCache.set(cacheKey(serial, app.packageName), dataUrl);
      setPeekScreens((prev) => ({ ...prev, [app.packageName]: dataUrl }));
    } catch (err) {
      addToast("error", `Screen peek failed: ${String(err)}`);
    } finally {
      setPeekingPkg((cur) => (cur === app.packageName ? null : cur));
    }
  };

  const handleCopyPackage = async (pkg: string) => {
    try {
      await navigator.clipboard.writeText(pkg);
      setCopiedPkg(pkg);
      addToast("success", `Copied ${pkg}`);
      window.setTimeout(() => {
        setCopiedPkg((cur) => (cur === pkg ? null : cur));
      }, 1500);
    } catch {
      addToast("error", "Clipboard copy failed");
    }
  };

  const handleToggleBackup = async (checked: boolean) => {
    if (!checked) {
      setBackupBeforeUninstall(false);
      return;
    }
    if (backupDir) {
      setBackupBeforeUninstall(true);
      return;
    }
    const picked = await open({ directory: true, multiple: false, title: "Select APK Backup Folder" });
    if (!picked || Array.isArray(picked)) {
      setBackupBeforeUninstall(false);
      return;
    }
    setBackupDir(picked);
    setBackupBeforeUninstall(true);
  };

  const handlePickBackupDir = async () => {
    const picked = await open({ directory: true, multiple: false, title: "Select APK Backup Folder" });
    if (!picked || Array.isArray(picked)) return;
    setBackupDir(picked);
    setBackupBeforeUninstall(true);
  };

  const handleExecuteCleanup = async () => {
    if (!serial || queue.length === 0 || executing) return;
    const effectiveBackupDir = backupBeforeUninstall ? backupDir : null;
    const snapshotQueue = [...queue];
    const items: CleanerBatchItem[] = snapshotQueue.map((q) => ({
      packageName: q.app.packageName,
      action: q.action,
      isSystem: q.app.isSystem,
      isUninstalledForUser: q.app.isUninstalledForUser,
    }));

    const initialStatus: Record<string, BatchItemLiveStatus> = {};
    for (let i = 0; i < snapshotQueue.length; i++) {
      initialStatus[snapshotQueue[i].app.packageName] = {
        status: i === 0 ? "running" : "pending",
      };
    }

    const startedAtMs = Date.now();
    setSheetMode("none");
    setExecuting(true);
    setBatchResults({});
    setOverlayState({
      items: snapshotQueue,
      completed: 0,
      total: snapshotQueue.length,
      currentPkg: snapshotQueue[0]?.app.packageName ?? null,
      itemStatus: initialStatus,
      startedAtMs,
      elapsedMs: 0,
      finished: false,
      okCount: 0,
      failCount: 0,
    });

    let unlisten: (() => void) | null = null;
    try {
      unlisten = await api.onCleanerBatchProgress((ev: CleanerBatchProgressEvent) => {
        if (ev.serial !== serial) return;
        setOverlayState((prev) => {
          if (!prev) return prev;
          const nextStatus = { ...prev.itemStatus };
          if (ev.phase === "running") {
            nextStatus[ev.packageName] = { status: "running" };
          } else {
            nextStatus[ev.packageName] = {
              status: ev.ok ? "ok" : "error",
              message: ev.message,
            };
          }
          return {
            ...prev,
            completed: ev.completed,
            total: ev.total || prev.total,
            currentPkg: ev.phase === "running" ? ev.packageName : prev.currentPkg,
            itemStatus: nextStatus,
            elapsedMs: Date.now() - prev.startedAtMs,
          };
        });
      });

      const results = await api.cleanerExecuteBatch(serial, items, effectiveBackupDir);
      const resultMap: Record<string, CleanerActionItemResult> = {};
      const succeededActions = new Map<string, CleanerBatchItem>();
      const succeededPkgs = new Set<string>();
      const newJournalEntries: DeviceJournalEntry[] = [];
      const finalStatus: Record<string, BatchItemLiveStatus> = { ...initialStatus };
      let okCount = 0;
      let failCount = 0;

      for (const r of results) {
        resultMap[r.packageName] = r;
        finalStatus[r.packageName] = {
          status: r.ok ? "ok" : "error",
          message: r.message,
        };
        if (r.ok) {
          okCount++;
          succeededPkgs.add(r.packageName);
          const batchItem = items.find((it) => it.packageName === r.packageName);
          if (batchItem) succeededActions.set(r.packageName, batchItem);
          const qItem = snapshotQueue.find((q) => q.app.packageName === r.packageName);
          if (qItem) {
            newJournalEntries.push({
              id: `${Date.now()}_${r.packageName}`,
              serial,
              timestampMs: Date.now(),
              packageName: qItem.app.packageName,
              displayName: getAppName(qItem.app),
              action: r.action === "disable" ? "disable" : "uninstall",
              isSystem: qItem.app.isSystem,
              isUninstalledForUser: qItem.app.isSystem && r.action === "uninstall",
              permissionName: null,
              backupPaths: r.backupPaths ?? [],
              totalBytes: qItem.app.totalBytes,
              restored: false,
            });
          }
        } else {
          failCount++;
        }
      }

      // Instantaneous 0 ms optimistic update to scan, cache, deckApps, history & queue
      if (succeededActions.size > 0) {
        setScan((prev) => {
          if (!prev) return prev;
          const nextApps: AppCleanerEntry[] = [];
          for (const app of prev.apps) {
            const act = succeededActions.get(app.packageName);
            if (!act) {
              nextApps.push(app);
              continue;
            }
            if (act.action === "uninstall" && !app.isSystem) {
              // Removed completely from device
              continue;
            }
            if (act.action === "uninstall" && app.isSystem) {
              nextApps.push({ ...app, isUninstalledForUser: true });
              continue;
            }
            if (act.action === "disable") {
              nextApps.push({ ...app, isDisabled: true });
              continue;
            }
            nextApps.push(app);
          }
          const updated: AppCleanerScanResponse = { ...prev, apps: nextApps };
          cleanerScanCache.set(serial, updated);
          return updated;
        });

        setDeckApps((prevDeck) => {
          const filtered = prevDeck.filter((a) => !succeededPkgs.has(a.packageName));
          setDeckIndex((prevIdx) => Math.min(prevIdx, filtered.length));
          return filtered;
        });
      }

      setBatchResults(resultMap);
      if (newJournalEntries.length > 0) {
        // Optimistic 0 ms update, then reconcile with persisted journal in background
        setJournalEntries((prev) => [...newJournalEntries, ...prev]);
        void loadJournal(serial);
      }
      if (succeededPkgs.size > 0) {
        setQueue((prev) => prev.filter((q) => !succeededPkgs.has(q.app.packageName)));
      }

      // Non-blocking notification to parent so package list refreshes in background
      window.setTimeout(() => onPackagesMutated(), 0);

      const finalElapsed = Date.now() - startedAtMs;
      setOverlayState({
        items: snapshotQueue,
        completed: snapshotQueue.length,
        total: snapshotQueue.length,
        currentPkg: null,
        itemStatus: finalStatus,
        startedAtMs,
        elapsedMs: finalElapsed,
        finished: true,
        okCount,
        failCount,
      });

      if (failCount === 0) {
        dismissTimerRef.current = window.setTimeout(() => {
          setOverlayState(null);
          dismissTimerRef.current = null;
          addToast("success", `Cleaned ${okCount} app${okCount === 1 ? "" : "s"}`);
        }, 450);
      } else {
        addToast("info", `Cleanup finished: ${okCount} succeeded, ${failCount} failed`);
      }
    } catch (err) {
      addToast("error", `Batch cleanup failed: ${String(err)}`);
      setOverlayState(null);
    } finally {
      if (unlisten) unlisten();
      setExecuting(false);
    }
  };

  const handleRestorePackage = async (
    pkgName: string,
    displayName: string,
    isSystem: boolean,
    isUninstalledForUser: boolean,
    backupPaths?: string[],
    entryId?: string
  ) => {
    if (!serial || restoringPkg) return;
    setRestoringPkg(pkgName);
    try {
      if (!isSystem && !isUninstalledForUser && backupPaths && backupPaths.length > 0) {
        await api.installApk(serial, backupPaths[0]);
        addToast("success", `Reinstalled ${displayName} from backup APK`);
      } else {
        const res = await api.cleanerExecuteAction(
          serial,
          pkgName,
          "restore",
          isSystem,
          isUninstalledForUser
        );
        if (!res.ok) throw new Error(res.message || "Restore failed");
        addToast("success", `Restored ${displayName}`);
      }
      // Optimistically mark restored in state & persist to journal (best-effort)
      const matchingIds = entryId
        ? [entryId]
        : journalEntries
            .filter((h) => h.packageName === pkgName && !h.restored)
            .map((h) => h.id);
      setJournalEntries((prev) =>
        prev.map((h) =>
          (entryId ? h.id === entryId : h.packageName === pkgName)
            ? { ...h, restored: true }
            : h
        )
      );
      for (const id of matchingIds) {
        void api.journalMarkRestored(serial, id).catch(() => {});
      }
      void loadJournal(serial);
      await runScan(serial, true);
      onPackagesMutated();
    } catch (err) {
      addToast("error", `Restore failed: ${String(err)}`);
    } finally {
      setRestoringPkg(null);
    }
  };

  const handleClearJournal = async () => {
    if (!serial || clearingJournal) return;
    setClearingJournal(true);
    try {
      await api.journalClear(serial);
      setJournalEntries([]);
      addToast("success", "Cleared action history for this device");
    } catch (err) {
      addToast("error", `Failed to clear history: ${String(err)}`);
    } finally {
      setClearingJournal(false);
    }
  };

  if (!serial) {
    return (
      <DockEmptyState
        icon={<Sparkles className="w-5 h-5" />}
        title="No Device Connected"
        description="Connect an Android device to scan storage footprints, usage telemetry, and bloatware."
      />
    );
  }

  if (!scan && scanning) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center select-none">
        <div className="w-11 h-11 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-500 mb-3">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
        <div className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
          Scanning Installed Apps…
        </div>
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 max-w-[260px] leading-relaxed">
          Collecting APK sizes, data/cache footprints, install sources, and usage telemetry.
        </p>
      </div>
    );
  }

  if (!scan && scanError) {
    return (
      <DockEmptyState
        icon={<AlertTriangle className="w-5 h-5" />}
        title="Scan Failed"
        description={scanError}
        action={
          <button
            type="button"
            onClick={() => void runScan(serial, true)}
            className="h-7 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry Scan</span>
          </button>
        }
      />
    );
  }

  const heroTotal = Math.max(1, heroStats.totalReclaimableBytes);
  const apkPct = (heroStats.apkBytes / heroTotal) * 100;
  const dataPct = (heroStats.dataBytes / heroTotal) * 100;
  const cachePct = (heroStats.cacheBytes / heroTotal) * 100;
  const showStickyBar = queue.length > 0 || journalEntries.length > 0;
  const historyBadgeCount = journalEntries.length + removedSystemApps.length;
  const hasSecondaryCards =
    internalModulesBucket.apps.length > 0 || removedSystemApps.length > 0;

  const currentPreview = currentCard ? getPreview(currentCard.packageName) : undefined;
  const currentPeekUrl = currentCard ? peekScreens[currentCard.packageName] : undefined;

  return (
    <div className="relative flex-1 min-h-0 flex flex-col bg-zinc-50 dark:bg-[#0e0e12] overflow-hidden">
      {view === "buckets" && (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
          <div className="rounded-xl bg-white dark:bg-[#141419] border border-zinc-200/90 dark:border-zinc-800/90 p-3.5 shadow-xs space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  <Sparkles className="w-3 h-3 text-indigo-500" />
                  <span>Reclaimable Footprint</span>
                  {scan && !scan.diskstatsAvailable && (
                    <span
                      title="Exact diskstats unavailable; sizes estimated from APK & dumpsys"
                      className="px-1.5 py-0.2 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-500 normal-case tracking-normal font-medium"
                    >
                      ~est
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50 tabular-nums">
                    {formatBytes(heroStats.totalReclaimableBytes)}
                  </span>
                  <span className="text-[11px] text-zinc-500 tabular-nums">
                    across {heroStats.reclaimableCount} user &amp; bloat apps
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={trimmingCaches || scanning}
                  onClick={() => void handleTrimCaches()}
                  title="Ask Android package manager to trim all app caches"
                  className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-amber-500/12 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/25 disabled:opacity-45 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                >
                  {trimmingCaches ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                  <span>Trim All Caches</span>
                </button>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => void runScan(serial, true)}
                  title="Rescan device packages, storage, and usage stats"
                  className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#1c1c22] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-800 disabled:opacity-45 transition-colors cursor-pointer inline-flex items-center gap-1.5 tabular-nums"
                >
                  <RefreshCw className={`w-3 h-3 ${scanning ? "animate-spin" : ""}`} />
                  <span>Rescan</span>
                  {scan && <span className="text-[10px] text-zinc-400 font-mono">{scan.elapsedMs}ms</span>}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="h-2 w-full rounded-full bg-zinc-100 dark:bg-zinc-900 overflow-hidden flex">
                {apkPct > 0 && <div style={{ width: `${apkPct}%` }} className="h-full bg-indigo-500 transition-all duration-300" title={`APK: ${formatBytes(heroStats.apkBytes)}`} />}
                {dataPct > 0 && <div style={{ width: `${dataPct}%` }} className="h-full bg-violet-500 transition-all duration-300" title={`Data: ${formatBytes(heroStats.dataBytes)}`} />}
                {cachePct > 0 && <div style={{ width: `${cachePct}%` }} className="h-full bg-amber-500 transition-all duration-300" title={`Cache: ${formatBytes(heroStats.cacheBytes)}`} />}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-indigo-500" /><span>APK</span><strong className="font-medium text-zinc-700 dark:text-zinc-200">{formatBytes(heroStats.apkBytes)}</strong></span>
                  <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-violet-500" /><span>Data</span><strong className="font-medium text-zinc-700 dark:text-zinc-200">{formatBytes(heroStats.dataBytes)}</strong></span>
                  <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-500" /><span>Cache</span><strong className="font-medium text-zinc-700 dark:text-zinc-200">{formatBytes(heroStats.cacheBytes)}</strong></span>
                </div>
                <span className="text-[10px] text-zinc-400">{heroStats.totalScannedCount} installed pkgs</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                {overviewMode === "buckets" ? "Smart Triage Buckets" : "Storage Map"}
              </span>
              <span className="hidden @[460px]/dock:inline text-[10px] text-zinc-400">
                {overviewMode === "buckets"
                  ? "Pick a bucket to rapid-triage"
                  : `Top ${TREEMAP_MAX_CELLS} largest user apps · click any cell to triage`}
              </span>
            </div>
            <div
              role="tablist"
              aria-label="Overview display mode"
              className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/70 dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800/90 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={overviewMode === "buckets"}
                onClick={() => setOverviewMode("buckets")}
                className={`h-6 px-2.5 rounded-md text-[11px] font-medium transition-all cursor-pointer inline-flex items-center gap-1 ${
                  overviewMode === "buckets"
                    ? "bg-white dark:bg-[#1c1c22] text-zinc-900 dark:text-zinc-50 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <span>Buckets</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={overviewMode === "treemap"}
                onClick={() => setOverviewMode("treemap")}
                className={`h-6 px-2.5 rounded-md text-[11px] font-medium transition-all cursor-pointer inline-flex items-center gap-1 ${
                  overviewMode === "treemap"
                    ? "bg-white dark:bg-[#1c1c22] text-zinc-900 dark:text-zinc-50 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <LayoutGrid className="w-3 h-3" />
                <span>Storage Map</span>
              </button>
            </div>
          </div>

          {overviewMode === "buckets" ? (
            <div className="grid grid-cols-1 @[420px]/dock:grid-cols-2 @[760px]/dock:grid-cols-3 gap-2.5">
              {buckets.map((bucket) => {
                const Icon = bucket.icon;
                const styles = BUCKET_ACCENT_STYLES[bucket.accent];
                const isEmpty = bucket.apps.length === 0;
                return (
                  <button
                    key={bucket.id}
                    type="button"
                    disabled={isEmpty}
                    onClick={() => openBucket(bucket)}
                    className={`group text-left rounded-xl p-3 bg-white dark:bg-[#141419] border border-zinc-200/90 dark:border-zinc-800/90 transition-all ${
                      isEmpty ? "opacity-50 cursor-not-allowed" : `${styles.borderHover} hover:shadow-sm cursor-pointer active:scale-[0.99]`
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${styles.iconWrap}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="flex items-center gap-1 text-[11px] font-semibold tabular-nums">
                        <span className={styles.badge}>{formatBytes(bucket.totalBytes)}</span>
                        {!isEmpty && <ChevronRight className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 group-hover:translate-x-0.5 transition-transform" />}
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">{bucket.title}</span>
                      <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800/90 text-zinc-500 dark:text-zinc-400 shrink-0">{bucket.apps.length}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">{bucket.description}</p>
                  </button>
                );
              })}
            </div>
          ) : (
            <StorageTreemap
              apps={allUserBucket?.apps ?? []}
              getAppName={getAppName}
              onSelectApp={(app) => {
                if (!allUserBucket) return;
                const idx = allUserBucket.apps.findIndex((a) => a.packageName === app.packageName);
                openBucket(allUserBucket, idx >= 0 ? idx : 0);
              }}
              onSelectOther={() => {
                if (!allUserBucket) return;
                openBucket(allUserBucket, TREEMAP_MAX_CELLS);
              }}
            />
          )}

          {hasSecondaryCards && (
            <div className="pt-1 space-y-2">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  System &amp; Advanced
                </span>
                <span className="text-[10px] text-zinc-400">Separated from normal apps</span>
              </div>
              <div className="grid grid-cols-1 @[420px]/dock:grid-cols-2 gap-2.5">
                {internalModulesBucket.apps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => openBucket(internalModulesBucket)}
                    className="group text-left rounded-xl p-3 bg-amber-500/[0.04] dark:bg-amber-500/[0.06] border border-amber-500/25 hover:border-amber-500/50 transition-all hover:shadow-sm cursor-pointer active:scale-[0.99]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="w-8 h-8 rounded-lg border bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25 flex items-center justify-center shrink-0">
                        <Cpu className="w-4 h-4" />
                      </div>
                      <div className="flex items-center gap-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                        <span>{formatBytes(internalModulesBucket.totalBytes)}</span>
                        <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {internalModulesBucket.title}
                      </span>
                      <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                        {internalModulesBucket.apps.length}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                      {internalModulesBucket.description}
                    </p>
                  </button>
                )}

                {removedSystemApps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSheetMode("history")}
                    className="group text-left rounded-xl p-3 bg-sky-500/[0.04] dark:bg-sky-500/[0.06] border border-sky-500/25 hover:border-sky-500/50 transition-all hover:shadow-sm cursor-pointer active:scale-[0.99]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="w-8 h-8 rounded-lg border bg-sky-500/12 text-sky-600 dark:text-sky-400 border-sky-500/25 flex items-center justify-center shrink-0">
                        <RotateCcw className="w-4 h-4" />
                      </div>
                      <div className="flex items-center gap-1 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                        <span>1-Click Restore</span>
                        <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">Removed System Apps</span>
                      <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-300 shrink-0">{removedSystemApps.length}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">Uninstalled for user 0 — restore instantly without root</p>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {view === "deck" && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="shrink-0 px-3 py-2 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#111114] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setView("buckets")}
                  className="h-6 px-2 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-800 transition-colors cursor-pointer inline-flex items-center gap-1 shrink-0"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>Buckets</span>
                </button>
                <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  {activeBucket?.title ?? "Triage"}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                  {Math.min(deckIndex + 1, deckApps.length)} / {deckApps.length}
                </span>
                <button
                  type="button"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  title="Undo last decision (Z)"
                  className="h-6 px-2 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-800 disabled:opacity-35 transition-colors cursor-pointer inline-flex items-center gap-1"
                >
                  <Undo2 className="w-3 h-3" />
                  <span>Undo</span>
                  <kbd className="text-[9px] font-mono text-zinc-400 ml-0.5">Z</kbd>
                </button>
                <button
                  type="button"
                  onClick={() => setDockFullWidth(!dockFullWidth)}
                  title={dockFullWidth ? "Exit full workspace" : "Expand workspace"}
                  className={`h-6 w-6 rounded-md border flex items-center justify-center transition-colors cursor-pointer ${
                    dockFullWidth
                      ? "bg-indigo-500/15 border-indigo-500/30 text-indigo-600 dark:text-indigo-400"
                      : "bg-zinc-100 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                  }`}
                >
                  {dockFullWidth ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
                </button>
              </div>
            </div>

            <div className="h-1 w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden">
              <div
                style={{ width: `${deckApps.length > 0 ? Math.min(100, (deckIndex / deckApps.length) * 100) : 0}%` }}
                className="h-full bg-indigo-500 transition-all duration-200"
              />
            </div>
          </div>

          {activeBucketId === "internal_modules" && (
            <div className="shrink-0 px-3.5 py-2 bg-amber-500/10 border-b border-amber-500/25 flex items-center gap-2 text-[11px] text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span>
                <strong>Caution:</strong> These are non-launchable language packs, voice/keyboard plugins, or internal OEM modules. Keep unless you know you don&apos;t need them.
              </span>
            </div>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto p-3.5 flex flex-col justify-center">
            {deckComplete ? (
              <div className="w-full max-w-lg mx-auto rounded-2xl bg-white dark:bg-[#141419] border border-zinc-200/90 dark:border-zinc-800/90 p-6 text-center shadow-sm animate-fade-in space-y-4">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-500/12 border border-emerald-500/25 flex items-center justify-center text-emerald-500">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Bucket Complete!</h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                    Reviewed all {deckApps.length} apps in <span className="font-medium text-zinc-700 dark:text-zinc-200">{activeBucket?.title}</span>.
                    {queue.length > 0 ? ` ${queue.length} queued to reclaim ${formatBytes(queuedTotalBytes)}.` : " No apps queued for removal yet."}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setView("buckets")}
                    className="h-8 px-3.5 rounded-lg text-xs font-medium bg-zinc-100 dark:bg-[#1c1c22] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-800 transition-colors cursor-pointer"
                  >
                    Back to Buckets
                  </button>
                  {queue.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSheetMode("review")}
                      className="h-8 px-4 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-xs transition-colors cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Review &amp; Clean ({queue.length} · {formatBytes(queuedTotalBytes)})</span>
                    </button>
                  )}
                </div>
              </div>
            ) : currentCard ? (
              <div className="grid grid-cols-1 @[660px]/dock:grid-cols-[minmax(0,1fr)_240px] gap-3.5 items-stretch max-w-3xl mx-auto w-full">
                <div className="min-w-0 flex flex-col justify-between space-y-3">
                  <div className="relative pb-2.5">
                    {nextCard && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-x-3 bottom-0 h-8 rounded-b-2xl bg-white/70 dark:bg-[#141419]/65 border border-zinc-200/70 dark:border-zinc-800/70 flex items-end justify-between px-4 pb-1.5 pointer-events-none select-none"
                      >
                        <span className="text-[10px] text-zinc-400 truncate max-w-[65%]">
                          Next: {getAppName(nextCard)}
                        </span>
                        <span className="text-[10px] font-mono tabular-nums text-zinc-400">
                          {formatBytes(nextCard.totalBytes)}
                        </span>
                      </div>
                    )}
                    <FocusAppCard
                      key={currentCard.packageName}
                      app={currentCard}
                      preview={currentPreview}
                      queuedItem={queueByPkg.get(currentCard.packageName)}
                      launching={launchingPkg === currentCard.packageName}
                      copied={copiedPkg === currentCard.packageName}
                      onCopyPackage={() => void handleCopyPackage(currentCard.packageName)}
                      onLaunch={() => void handleLaunchApp(currentCard)}
                      onBrowseData={() =>
                        navigateToSearchHit(
                          serial,
                          serialUseRoot ? `/data/data/${currentCard.packageName}` : `/sdcard/Android/data/${currentCard.packageName}`,
                          true
                        )
                      }
                    />
                  </div>

                  <div className="grid grid-cols-4 gap-2">
                    <button
                      type="button"
                      onClick={() => handleDecision("keep")}
                      className="h-11 px-2 rounded-xl bg-white dark:bg-[#141419] hover:bg-emerald-500/10 border border-zinc-200 dark:border-zinc-800 hover:border-emerald-500/40 text-zinc-800 dark:text-zinc-100 hover:text-emerald-600 dark:hover:text-emerald-400 transition-all cursor-pointer flex flex-col items-center justify-center gap-0.5 active:scale-[0.98]"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-semibold"><ArrowLeft className="w-3.5 h-3.5" /><span>Keep</span></span>
                      <kbd className="text-[9px] font-mono text-zinc-400">←</kbd>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDecision("skip")}
                      className="h-11 px-2 rounded-xl bg-white dark:bg-[#141419] hover:bg-zinc-100 dark:hover:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 transition-all cursor-pointer flex flex-col items-center justify-center gap-0.5 active:scale-[0.98]"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-semibold"><ArrowDown className="w-3.5 h-3.5" /><span>Skip</span></span>
                      <kbd className="text-[9px] font-mono text-zinc-400">↓</kbd>
                    </button>
                    <button
                      type="button"
                      disabled={currentCard.safetyTier === "protected" || currentCard.isDisabled}
                      onClick={() => handleDecision("disable")}
                      className="h-11 px-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/18 border border-amber-500/30 text-amber-700 dark:text-amber-300 disabled:opacity-35 disabled:cursor-not-allowed transition-all cursor-pointer flex flex-col items-center justify-center gap-0.5 active:scale-[0.98]"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-semibold"><Ban className="w-3.5 h-3.5" /><span>Freeze</span></span>
                      <kbd className="text-[9px] font-mono opacity-75">F</kbd>
                    </button>
                    <button
                      type="button"
                      disabled={currentCard.safetyTier === "protected"}
                      onClick={() => handleDecision("uninstall")}
                      className="h-11 px-2 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/35 text-rose-600 dark:text-rose-400 disabled:opacity-35 disabled:cursor-not-allowed transition-all cursor-pointer flex flex-col items-center justify-center gap-0.5 active:scale-[0.98]"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-semibold"><span>Uninstall</span><ArrowRight className="w-3.5 h-3.5" /></span>
                      <kbd className="text-[9px] font-mono opacity-75">→</kbd>
                    </button>
                  </div>
                </div>

                <AppPreviewPhonePanel
                  app={currentCard}
                  preview={currentPreview}
                  peekDataUrl={currentPeekUrl}
                  peeking={peekingPkg === currentCard.packageName}
                  launching={launchingPkg === currentCard.packageName}
                  onPeek={() => void handlePeekScreen(currentCard)}
                  onLaunch={() => void handleLaunchApp(currentCard)}
                />
              </div>
            ) : null}
          </div>
        </div>
      )}

      {showStickyBar && (
        <div className="shrink-0 px-3 py-2 border-t border-zinc-200 dark:border-zinc-800/90 bg-white/95 dark:bg-[#141419]/95 backdrop-blur-xs flex flex-wrap items-center justify-between gap-2 z-20">
          <div className="flex items-center gap-2 min-w-0 text-xs tabular-nums">
            <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
              <span className="w-2 h-2 rounded-full bg-indigo-500" />
              <span>Queued: {queue.length} app{queue.length === 1 ? "" : "s"}</span>
            </span>
            {queue.length > 0 && (
              <span className="text-emerald-600 dark:text-emerald-400 font-semibold">+{formatBytes(queuedTotalBytes)}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setSheetMode((m) => (m === "history" ? "none" : "history"))}
              className={`h-7 px-2.5 rounded-md text-[11px] font-medium border transition-colors cursor-pointer inline-flex items-center gap-1 tabular-nums ${
                sheetMode === "history" ? "bg-sky-500/15 border-sky-500/35 text-sky-600 dark:text-sky-300" : "bg-zinc-100 dark:bg-[#1c1c22] border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
              }`}
            >
              <History className="w-3 h-3" />
              <span>History ({historyBadgeCount})</span>
            </button>
            {queue.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={executing}
                  onClick={() => { setQueue([]); setBatchResults({}); }}
                  className="h-7 px-2 rounded-md text-[11px] font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => setSheetMode((m) => (m === "review" ? "none" : "review"))}
                  className="h-7 px-3 rounded-md text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-xs transition-colors cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Review &amp; Clean</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {sheetMode === "review" && (
        <div className="absolute inset-0 z-30 bg-black/45 backdrop-blur-[1px] flex flex-col justify-end">
          <div className="max-h-[85%] flex flex-col rounded-t-2xl bg-white dark:bg-[#141419] border-t border-zinc-200 dark:border-zinc-800 shadow-2xl animate-slide-up overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Trash2 className="w-4 h-4 text-rose-500 shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">Review &amp; Execute Cleanup</h3>
                  <p className="text-[11px] text-zinc-500 tabular-nums">{queue.length} queued · Reclaim {formatBytes(queuedTotalBytes)}</p>
                </div>
              </div>
              <button type="button" disabled={executing} onClick={() => setSheetMode("none")} className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
              {queue.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-zinc-500">All queued items have been processed.</div>
              ) : (
                queue.map((item) => {
                  const res = batchResults[item.app.packageName];
                  const prevInfo = getPreview(item.app.packageName);
                  const resolvedName = prevInfo?.appName || item.app.displayName;
                  return (
                    <div key={item.app.packageName} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <AppIconBadge
                          packageName={item.app.packageName}
                          displayName={resolvedName}
                          iconDataUrl={prevInfo?.iconDataUrl}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">{resolvedName}</span>
                            <span className={`px-1.5 py-0.2 rounded text-[9px] font-semibold uppercase tracking-wide shrink-0 ${item.action === "uninstall" ? "bg-rose-500/15 text-rose-600 dark:text-rose-400" : "bg-amber-500/15 text-amber-600 dark:text-amber-400"}`}>
                              {item.action === "uninstall" ? "Uninstall" : "Freeze"}
                            </span>
                          </div>
                          <div className="text-[10px] font-mono text-zinc-400 truncate">{item.app.packageName}</div>
                          {res && !res.ok && (
                            <div className="mt-0.5 text-[10px] text-rose-500 flex items-center gap-1"><XCircle className="w-3 h-3 shrink-0" /><span className="truncate">{res.message}</span></div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] font-mono tabular-nums text-zinc-500">{formatBytes(item.app.totalBytes)}</span>
                        {res ? (res.ok ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> : <XCircle className="w-3.5 h-3.5 text-rose-500" />) : null}
                        <button
                          type="button"
                          disabled={executing}
                          onClick={() => setQueue((prev) => prev.filter((q) => q.app.packageName !== item.app.packageName))}
                          className="p-1 rounded text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="px-4 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-[#111115] space-y-2.5 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer select-none">
                  <input type="checkbox" checked={backupBeforeUninstall} disabled={executing} onChange={(e) => void handleToggleBackup(e.target.checked)} className="rounded border-zinc-300 dark:border-zinc-700 text-indigo-600 focus:ring-indigo-500" />
                  <Archive className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                  <span>Backup APKs to PC before uninstall</span>
                </label>
                {backupBeforeUninstall && backupDir && (
                  <button type="button" disabled={executing} onClick={() => void handlePickBackupDir()} title={backupDir} className="text-[10px] font-mono text-indigo-600 dark:text-indigo-400 hover:underline truncate max-w-[160px] cursor-pointer">
                    {backupDir}
                  </button>
                )}
              </div>
              <div className="flex items-center justify-end gap-2">
                <button type="button" disabled={executing} onClick={() => setSheetMode("none")} className="h-8 px-3 rounded-lg text-xs font-medium bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 disabled:opacity-40 transition-colors cursor-pointer">Close</button>
                <button
                  type="button"
                  disabled={executing || queue.length === 0}
                  onClick={() => void handleExecuteCleanup()}
                  className="h-8 px-4 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white shadow-xs disabled:opacity-40 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Execute Cleanup ({queue.length})</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {sheetMode === "history" && (
        <div className="absolute inset-0 z-30 bg-black/45 backdrop-blur-[1px] flex flex-col justify-end">
          <div className="max-h-[85%] flex flex-col rounded-t-2xl bg-white dark:bg-[#141419] border-t border-zinc-200 dark:border-zinc-800 shadow-2xl animate-slide-up overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <RotateCcw className="w-4 h-4 text-sky-500 shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">Action History &amp; 1-Click Restore</h3>
                  <p className="text-[11px] text-zinc-500">Persistent across restarts · restore frozen apps, backed-up APKs, or system packages</p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {journalEntries.length > 0 && (
                  <button
                    type="button"
                    disabled={clearingJournal}
                    onClick={() => void handleClearJournal()}
                    className="h-6 px-2 rounded-md text-[11px] font-medium text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    {clearingJournal ? "Clearing…" : "Clear History"}
                  </button>
                )}
                <button type="button" onClick={() => setSheetMode("none")} className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4">
              {journalEntries.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Action History ({journalEntries.length})
                    </span>
                    <span className="text-[10px] text-zinc-400">Saved on device journal</span>
                  </div>
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200/70 dark:divide-zinc-800/70 overflow-hidden bg-zinc-50/50 dark:bg-[#101014]">
                    {journalEntries.map((item) => {
                      const canRestore = !item.restored && (item.action === "disable" || item.isSystem || item.isUninstalledForUser || item.backupPaths.length > 0);
                      const isBusy = restoringPkg === item.packageName;
                      const formattedDate = new Date(item.timestampMs).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      });
                      return (
                        <div key={item.id} className="px-3 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">{item.displayName}</span>
                              <span className={`px-1.5 py-0.2 rounded text-[9px] font-semibold uppercase ${item.action === "disable" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-rose-500/15 text-rose-600 dark:text-rose-400"}`}>{item.action === "disable" ? "Frozen" : "Removed"}</span>
                              {item.backupPaths.length > 0 && <span className="px-1.5 py-0.2 rounded text-[9px] font-medium bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">APK backed up</span>}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-400 tabular-nums">
                              <span className="font-mono truncate">{item.packageName}</span>
                              <span>·</span>
                              <span className="shrink-0">{formattedDate}</span>
                              {item.totalBytes > 0 && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono shrink-0">{formatBytes(item.totalBytes)}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="shrink-0">
                            {item.restored ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-500"><CheckCircle2 className="w-3.5 h-3.5" /><span>Restored</span></span>
                            ) : canRestore ? (
                              <button
                                type="button"
                                disabled={Boolean(restoringPkg)}
                                onClick={() => void handleRestorePackage(item.packageName, item.displayName, item.isSystem, item.isUninstalledForUser, item.backupPaths, item.id)}
                                className="h-6 px-2.5 rounded-md text-[11px] font-medium bg-sky-500/12 hover:bg-sky-500/20 text-sky-600 dark:text-sky-300 border border-sky-500/25 disabled:opacity-40 transition-colors cursor-pointer inline-flex items-center gap-1"
                              >
                                {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                                <span>{!item.isSystem && !item.isUninstalledForUser && item.backupPaths.length > 0 ? "Reinstall" : "Restore"}</span>
                              </button>
                            ) : (
                              <span className="text-[10px] text-zinc-400">Uninstalled</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 px-1">Removed System Apps ({removedSystemApps.length})</div>
                {removedSystemApps.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 px-4 py-6 text-center text-xs text-zinc-500">No uninstalled-for-user system apps detected on this device.</div>
                ) : (
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200/70 dark:divide-zinc-800/70 overflow-hidden bg-zinc-50/50 dark:bg-[#101014]">
                    {removedSystemApps.map((app) => {
                      const isBusy = restoringPkg === app.packageName;
                      return (
                        <div key={app.packageName} className="px-3 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">{getAppName(app)}</div>
                            <div className="text-[10px] font-mono text-zinc-400 truncate">{app.packageName}</div>
                          </div>
                          <button
                            type="button"
                            disabled={Boolean(restoringPkg)}
                            onClick={() => void handleRestorePackage(app.packageName, getAppName(app), app.isSystem, app.isUninstalledForUser)}
                            className="h-6 px-2.5 rounded-md text-[11px] font-medium bg-sky-500/12 hover:bg-sky-500/20 text-sky-600 dark:text-sky-300 border border-sky-500/25 disabled:opacity-40 transition-colors cursor-pointer inline-flex items-center gap-1 shrink-0"
                          >
                            {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                            <span>Restore</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {overlayState &&
        createPortal(
          <CleanupProgressOverlay
            state={overlayState}
            executing={executing}
            getPreview={getPreview}
            onDismiss={() => setOverlayState(null)}
          />,
          document.body
        )}
    </div>
  );
};

interface FocusAppCardProps {
  app: AppCleanerEntry;
  preview?: AppPreviewInfo;
  queuedItem?: QueuedCleanerItem;
  launching: boolean;
  copied: boolean;
  onCopyPackage: () => void;
  onLaunch: () => void;
  onBrowseData: () => void;
}

const FocusAppCard: React.FC<FocusAppCardProps> = ({
  app,
  preview,
  queuedItem,
  launching,
  copied,
  onCopyPackage,
  onLaunch,
  onBrowseData,
}) => {
  const resolvedName = preview?.appName || app.displayName;
  const safety = formatSafetyTier(app.safetyTier);
  const SafetyIcon = safety.icon;
  const source = formatInstallSource(app.installSource);
  const usage = formatUsageTelemetry(app);
  const denom = Math.max(1, app.apkBytes + app.dataBytes + app.cacheBytes);
  const apkPct = (app.apkBytes / denom) * 100;
  const dataPct = (app.dataBytes / denom) * 100;
  const cachePct = (app.cacheBytes / denom) * 100;

  return (
    <div className="relative rounded-2xl bg-white dark:bg-[#141419] border border-zinc-200/90 dark:border-zinc-800/90 shadow-md p-4 space-y-3.5 animate-fade-in">
      {queuedItem && (
        <div className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide ${queuedItem.action === "uninstall" ? "bg-rose-500/15 text-rose-600 dark:text-rose-400" : "bg-amber-500/15 text-amber-600 dark:text-amber-400"}`}>
          <Check className="w-3 h-3" />
          <span>Queued to {queuedItem.action === "uninstall" ? "Uninstall" : "Freeze"}</span>
        </div>
      )}
      <div className="flex items-start gap-3">
        <AppIconBadge
          packageName={app.packageName}
          displayName={resolvedName}
          iconDataUrl={preview?.iconDataUrl}
          size="md"
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-50 truncate">{resolvedName}</h3>
            {app.isDisabled && <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase bg-zinc-200 dark:bg-zinc-800 text-zinc-500 shrink-0">Disabled</span>}
          </div>
          <button type="button" onClick={onCopyPackage} title="Click to copy package name" className="mt-0.5 max-w-full inline-flex items-center gap-1 text-[11px] font-mono text-zinc-500 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer">
            <span className="truncate">{app.packageName}</span>
            {copied ? <Check className="w-3 h-3 text-emerald-500 shrink-0" /> : <Copy className="w-3 h-3 opacity-60 shrink-0" />}
          </button>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border ${safety.tone}`}><SafetyIcon className="w-3 h-3" /><span>{safety.label}</span></span>
            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border ${source.tone}`}><Shield className="w-2.5 h-2.5 opacity-75" /><span>{source.label}</span></span>
          </div>
        </div>
      </div>
      {app.bloatReason && (
        <div className={`rounded-lg px-3 py-2 text-[11px] leading-relaxed border flex items-start gap-2 ${app.safetyTier === "recommended_bloat" ? "bg-emerald-500/[0.06] border-emerald-500/20 text-emerald-800 dark:text-emerald-200" : "bg-amber-500/[0.06] border-amber-500/20 text-amber-800 dark:text-amber-200"}`}>
          <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5 opacity-80" />
          <span>{app.bloatReason}</span>
        </div>
      )}
      <div className="rounded-xl bg-zinc-50 dark:bg-[#101014] border border-zinc-200/80 dark:border-zinc-800/80 p-3 space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Storage Breakdown</span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-base font-bold text-zinc-900 dark:text-zinc-50 tabular-nums">{formatBytes(app.totalBytes)}</span>
            {app.sizeEstimated && <span title="Size estimated because exact diskstats were unavailable" className="text-[10px] font-mono text-zinc-400">~est</span>}
          </div>
        </div>
        <div className="h-2 w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden flex">
          {apkPct > 0 && <div style={{ width: `${apkPct}%` }} className="h-full bg-indigo-500" title={`APK: ${formatBytes(app.apkBytes)}`} />}
          {dataPct > 0 && <div style={{ width: `${dataPct}%` }} className="h-full bg-violet-500" title={`Data: ${formatBytes(app.dataBytes)}`} />}
          {cachePct > 0 && <div style={{ width: `${cachePct}%` }} className="h-full bg-amber-500" title={`Cache: ${formatBytes(app.cacheBytes)}`} />}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-indigo-500" /><span>APK</span><strong className="font-medium text-zinc-700 dark:text-zinc-200">{formatBytes(app.apkBytes)}</strong></span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-violet-500" /><span>Data</span><strong className="font-medium text-zinc-700 dark:text-zinc-200">{formatBytes(app.dataBytes)}</strong></span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-500" /><span>Cache</span><strong className="font-medium text-zinc-700 dark:text-zinc-200">{formatBytes(app.cacheBytes)}</strong></span>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${usage.tone}`}><Clock className="w-3 h-3" /><span>{usage.label}</span></span>
          {usage.fgLabel && <span className="text-[10px] font-mono tabular-nums text-zinc-400">{usage.fgLabel}</span>}
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" disabled={launching || app.isDisabled || !app.hasLauncher} onClick={onLaunch} title="Launch this app on your phone to visually verify it" className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-indigo-500/12 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 disabled:opacity-40 transition-colors cursor-pointer inline-flex items-center gap-1">
            {launching ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
            <span>Launch on Phone</span>
          </button>
          <button type="button" onClick={onBrowseData} title="Open app data directory in File Explorer" className="h-7 px-2 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#1c1c22] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800 transition-colors cursor-pointer inline-flex items-center gap-1">
            <FolderOpen className="w-3 h-3" />
            <span>Browse Data</span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface AppPreviewPhonePanelProps {
  app: AppCleanerEntry;
  preview?: AppPreviewInfo;
  peekDataUrl?: string;
  peeking: boolean;
  launching: boolean;
  onPeek: () => void;
  onLaunch: () => void;
}

const AppPreviewPhonePanel: React.FC<AppPreviewPhonePanelProps> = ({
  app,
  preview,
  peekDataUrl,
  peeking,
  launching,
  onPeek,
  onLaunch,
}) => {
  const resolvedName = preview?.appName || app.displayName;
  const versionBadge = formatVersionBadge(preview?.versionName);
  const installedDate = formatDumpsysDate(preview?.firstInstallTime);
  const updatedDate = formatDumpsysDate(preview?.lastUpdateTime);
  const canLaunch = !app.isDisabled && app.hasLauncher;

  return (
    <div className="rounded-2xl bg-white dark:bg-[#141419] border border-zinc-200/90 dark:border-zinc-800/90 shadow-md flex flex-col overflow-hidden min-h-[260px]">
      {/* Mini status-bar / bezel header */}
      <div className="px-3 py-2 border-b border-zinc-200/80 dark:border-zinc-800/80 bg-zinc-50/90 dark:bg-[#101015] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Smartphone className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 truncate">
            App Preview
          </span>
          {versionBadge && (
            <span className="px-1.5 py-0.2 rounded bg-zinc-200/80 dark:bg-zinc-800 text-[9px] font-mono text-zinc-600 dark:text-zinc-300 truncate max-w-[78px]">
              {versionBadge}
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={peeking || !canLaunch}
          onClick={onPeek}
          title={canLaunch ? "Capture live app home screen from device" : "App is disabled or non-launchable"}
          className="p-1 rounded-md text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 disabled:opacity-35 transition-colors cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${peeking ? "animate-spin text-indigo-500" : ""}`} />
        </button>
      </div>

      {/* Main phone preview stage */}
      <div className="relative flex-1 min-h-[220px] flex flex-col bg-zinc-50/60 dark:bg-[#0c0c10]">
        {peeking ? (
          <div className="flex-1 flex flex-col items-center justify-center p-4 text-center gap-3 relative overflow-hidden">
            <div className="absolute inset-0 bg-gradient-to-b from-indigo-500/5 via-violet-500/10 to-transparent animate-pulse" />
            <div className="relative w-11 h-11 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-500">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
            <div className="relative space-y-0.5">
              <div className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">Peeking Screen…</div>
              <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                Launching &amp; capturing first frame
              </div>
            </div>
          </div>
        ) : peekDataUrl ? (
          <div className="relative flex-1 min-h-[220px] overflow-hidden group">
            <img
              src={peekDataUrl}
              alt={`${resolvedName} screen preview`}
              className="w-full h-full object-cover object-top"
            />
            <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/85 via-black/55 to-transparent flex items-center justify-center gap-1.5">
              <button
                type="button"
                disabled={peeking || !canLaunch}
                onClick={onPeek}
                className="h-6 px-2 rounded-md text-[10px] font-medium bg-white/15 hover:bg-white/25 text-white backdrop-blur-xs border border-white/20 transition-colors cursor-pointer inline-flex items-center gap-1"
              >
                <RefreshCw className="w-2.5 h-2.5" />
                <span>Re-capture</span>
              </button>
              <button
                type="button"
                disabled={launching || !canLaunch}
                onClick={onLaunch}
                className="h-6 px-2 rounded-md text-[10px] font-medium bg-indigo-500/85 hover:bg-indigo-500 text-white backdrop-blur-xs border border-indigo-400/40 transition-colors cursor-pointer inline-flex items-center gap-1"
              >
                {launching ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Play className="w-2.5 h-2.5" />}
                <span>Launch</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-between p-4 text-center">
            <div className="flex-1 flex flex-col items-center justify-center gap-2.5">
              <div className="relative">
                <div className="absolute -inset-2.5 rounded-3xl bg-indigo-500/12 dark:bg-indigo-500/18 blur-xl pointer-events-none" />
                <div className="relative">
                  <AppIconBadge
                    packageName={app.packageName}
                    displayName={resolvedName}
                    iconDataUrl={preview?.iconDataUrl}
                    size="lg"
                  />
                </div>
              </div>
              <div className="space-y-1 max-w-full px-1">
                <div className="text-xs font-bold text-zinc-900 dark:text-zinc-50 line-clamp-2 leading-snug">
                  {resolvedName}
                </div>
                {(installedDate || updatedDate) && (
                  <div className="space-y-0.5 text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {installedDate && <div>Installed {installedDate}</div>}
                    {updatedDate && updatedDate !== installedDate && <div>Updated {updatedDate}</div>}
                  </div>
                )}
              </div>
            </div>

            <div className="w-full pt-3">
              {canLaunch ? (
                <button
                  type="button"
                  onClick={onPeek}
                  className="w-full h-8 px-3 rounded-xl text-[11px] font-semibold bg-indigo-600/10 hover:bg-indigo-600/18 dark:bg-indigo-500/15 dark:hover:bg-indigo-500/25 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Peek Home Screen</span>
                </button>
              ) : (
                <div className="text-[10px] text-zinc-400 px-2 py-1.5 rounded-lg bg-zinc-100/80 dark:bg-zinc-900/70 border border-zinc-200/70 dark:border-zinc-800/70">
                  {app.isDisabled ? "App is disabled" : "Background / non-launchable module"}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface CleanupProgressOverlayProps {
  state: CleanupOverlayState;
  executing: boolean;
  getPreview: (pkg: string) => AppPreviewInfo | undefined;
  onDismiss: () => void;
}

const CleanupProgressOverlay: React.FC<CleanupProgressOverlayProps> = ({
  state,
  executing,
  getPreview,
  onDismiss,
}) => {
  const pct = state.total > 0 ? Math.min(100, Math.round((state.completed / state.total) * 100)) : 0;
  const elapsedSec = (state.elapsedMs / 1000).toFixed(1);
  const currentItem = state.currentPkg
    ? state.items.find((it) => it.app.packageName === state.currentPkg)
    : undefined;
  const currentPrev = currentItem ? getPreview(currentItem.app.packageName) : undefined;
  const currentName = currentItem
    ? currentPrev?.appName || currentItem.app.displayName
    : null;

  const allSuccess = state.finished && state.failCount === 0;

  return (
    <div className="fixed inset-0 z-[100] bg-black/55 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#141419] border border-zinc-200/90 dark:border-zinc-800/90 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200/80 dark:border-zinc-800/80 space-y-3 shrink-0">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                  allSuccess
                    ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-500"
                    : state.finished
                    ? "bg-amber-500/15 border-amber-500/30 text-amber-500"
                    : "bg-indigo-500/15 border-indigo-500/30 text-indigo-500"
                }`}
              >
                {allSuccess ? (
                  <CheckCircle2 className="w-5 h-5" />
                ) : state.finished ? (
                  <AlertTriangle className="w-5 h-5" />
                ) : (
                  <Loader2 className="w-5 h-5 animate-spin" />
                )}
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-50 truncate">
                  {allSuccess
                    ? `Cleaned ${state.okCount} app${state.okCount === 1 ? "" : "s"}!`
                    : state.finished
                    ? `Cleanup Finished (${state.okCount} ok, ${state.failCount} failed)`
                    : "Cleaning Device…"}
                </h3>
                <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                  <span>
                    {state.completed} / {state.total} processed
                  </span>
                  <span>·</span>
                  <span className="font-mono">{elapsedSec}s</span>
                </div>
              </div>
            </div>
            <span className="text-sm font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400 shrink-0">
              {pct}%
            </span>
          </div>

          {/* Gradient progress bar */}
          <div className="h-2 w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden">
            <div
              style={{ width: `${pct}%` }}
              className={`h-full transition-all duration-200 ${
                allSuccess
                  ? "bg-gradient-to-r from-emerald-500 to-teal-400"
                  : "bg-gradient-to-r from-indigo-500 to-violet-500"
              }`}
            />
          </div>

          {/* Currently processing app highlight */}
          {!state.finished && currentItem && currentName && (
            <div className="rounded-xl bg-zinc-50 dark:bg-[#101014] border border-zinc-200/80 dark:border-zinc-800/80 px-3 py-2 flex items-center gap-2.5">
              <AppIconBadge
                packageName={currentItem.app.packageName}
                displayName={currentName}
                iconDataUrl={currentPrev?.iconDataUrl}
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  {currentName}
                </div>
                <div className="text-[10px] font-mono text-zinc-400 truncate">
                  {currentItem.app.packageName}
                </div>
              </div>
              <span
                className={`px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wide shrink-0 ${
                  currentItem.action === "uninstall"
                    ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                    : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                }`}
              >
                {currentItem.action === "uninstall" ? "Uninstalling" : "Freezing"}
              </span>
            </div>
          )}
        </div>

        {/* Compact scrollable live checklist */}
        <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-zinc-800/60 max-h-64">
          {state.items.map((item) => {
            const st = state.itemStatus[item.app.packageName] ?? { status: "pending" };
            const prevInfo = getPreview(item.app.packageName);
            const name = prevInfo?.appName || item.app.displayName;
            return (
              <div key={item.app.packageName} className="px-5 py-2 flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-4 h-4 flex items-center justify-center shrink-0">
                    {st.status === "running" ? (
                      <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin" />
                    ) : st.status === "ok" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                    ) : st.status === "error" ? (
                      <XCircle className="w-3.5 h-3.5 text-rose-500" />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 dark:bg-zinc-600" />
                    )}
                  </div>
                  <AppIconBadge
                    packageName={item.app.packageName}
                    displayName={name}
                    iconDataUrl={prevInfo?.iconDataUrl}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">{name}</div>
                    {st.status === "error" && st.message ? (
                      <div className="text-[10px] text-rose-500 truncate">{st.message}</div>
                    ) : (
                      <div className="text-[10px] font-mono text-zinc-400 truncate">{item.app.packageName}</div>
                    )}
                  </div>
                </div>
                <span
                  className={`text-[10px] font-medium shrink-0 ${
                    st.status === "ok"
                      ? "text-emerald-600 dark:text-emerald-400"
                      : st.status === "error"
                      ? "text-rose-500"
                      : st.status === "running"
                      ? "text-indigo-500"
                      : "text-zinc-400"
                  }`}
                >
                  {st.status === "ok"
                    ? "Done"
                    : st.status === "error"
                    ? "Failed"
                    : st.status === "running"
                    ? "Working…"
                    : "Pending"}
                </span>
              </div>
            );
          })}
        </div>

        {/* Footer: ONLY shown after execution finishes with failures (no Close button while executing!) */}
        {!executing && state.finished && state.failCount > 0 && (
          <div className="px-5 py-3 border-t border-zinc-200/80 dark:border-zinc-800/80 bg-zinc-50/80 dark:bg-[#111115] flex justify-end shrink-0">
            <button
              type="button"
              onClick={onDismiss}
              className="h-8 px-4 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-xs transition-colors cursor-pointer"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

type TreemapTone = "unused" | "bloat" | "active" | "other";

interface TreemapCell {
  key: string;
  label: string;
  totalBytes: number;
  tone: TreemapTone;
  app?: AppCleanerEntry;
  otherCount?: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

const TREEMAP_TONE_STYLES: Record<TreemapTone, { cell: string; size: string; dot: string }> = {
  unused: {
    cell: "bg-amber-500/14 hover:bg-amber-500/24 dark:bg-amber-500/16 dark:hover:bg-amber-500/26 border-amber-500/30 hover:border-amber-500/55 text-amber-950 dark:text-amber-100",
    size: "text-amber-700 dark:text-amber-300",
    dot: "bg-amber-500",
  },
  bloat: {
    cell: "bg-emerald-500/14 hover:bg-emerald-500/24 dark:bg-emerald-500/16 dark:hover:bg-emerald-500/26 border-emerald-500/30 hover:border-emerald-500/55 text-emerald-950 dark:text-emerald-100",
    size: "text-emerald-700 dark:text-emerald-300",
    dot: "bg-emerald-500",
  },
  active: {
    cell: "bg-indigo-500/14 hover:bg-indigo-500/24 dark:bg-indigo-500/16 dark:hover:bg-indigo-500/26 border-indigo-500/30 hover:border-indigo-500/55 text-indigo-950 dark:text-indigo-100",
    size: "text-indigo-700 dark:text-indigo-300",
    dot: "bg-indigo-500",
  },
  other: {
    cell: "bg-slate-500/12 hover:bg-slate-500/20 dark:bg-slate-500/15 dark:hover:bg-slate-500/25 border-slate-400/30 dark:border-slate-600/40 hover:border-slate-400/60 text-slate-800 dark:text-slate-200",
    size: "text-slate-600 dark:text-slate-400",
    dot: "bg-slate-400",
  },
};

interface SquarifyInput {
  key: string;
  label: string;
  totalBytes: number;
  tone: TreemapTone;
  app?: AppCleanerEntry;
  otherCount?: number;
  area: number;
}

function worstAspectRatio(row: SquarifyInput[], side: number): number {
  if (row.length === 0 || side <= 0) return Number.POSITIVE_INFINITY;
  let sum = 0;
  let maxA = 0;
  let minA = Number.POSITIVE_INFINITY;
  for (const item of row) {
    sum += item.area;
    if (item.area > maxA) maxA = item.area;
    if (item.area < minA) minA = item.area;
  }
  if (sum <= 0 || minA <= 0) return Number.POSITIVE_INFINITY;
  const s2 = side * side;
  const sum2 = sum * sum;
  return Math.max((s2 * maxA) / sum2, sum2 / (s2 * minA));
}

function computeSquarifiedTreemap(inputs: Omit<SquarifyInput, "area">[]): TreemapCell[] {
  if (inputs.length === 0) return [];
  const virtualW = 160;
  const virtualH = 100;
  const totalValue = inputs.reduce((acc, it) => acc + Math.max(1, it.totalBytes), 0);
  const totalArea = virtualW * virtualH;

  const remaining: SquarifyInput[] = inputs
    .map((it) => ({
      ...it,
      area: (Math.max(1, it.totalBytes) / totalValue) * totalArea,
    }))
    .sort((a, b) => b.area - a.area);

  const cells: TreemapCell[] = [];
  let x = 0;
  let y = 0;
  let w = virtualW;
  let h = virtualH;
  let idx = 0;

  while (idx < remaining.length && w > 0.0001 && h > 0.0001) {
    const shortSide = Math.min(w, h);
    const row: SquarifyInput[] = [remaining[idx]];
    idx++;

    while (idx < remaining.length) {
      const candidate = [...row, remaining[idx]];
      if (worstAspectRatio(candidate, shortSide) <= worstAspectRatio(row, shortSide)) {
        row.push(remaining[idx]);
        idx++;
      } else {
        break;
      }
    }

    const rowSum = row.reduce((acc, it) => acc + it.area, 0);
    if (w >= h) {
      const stripW = Math.min(w, rowSum / h);
      let curY = y;
      for (const item of row) {
        const itemH = stripW > 0 ? item.area / stripW : 0;
        cells.push({
          key: item.key,
          label: item.label,
          totalBytes: item.totalBytes,
          tone: item.tone,
          app: item.app,
          otherCount: item.otherCount,
          x: (x / virtualW) * 100,
          y: (curY / virtualH) * 100,
          w: (stripW / virtualW) * 100,
          h: (itemH / virtualH) * 100,
        });
        curY += itemH;
      }
      x += stripW;
      w -= stripW;
    } else {
      const stripH = Math.min(h, rowSum / w);
      let curX = x;
      for (const item of row) {
        const itemW = stripH > 0 ? item.area / stripH : 0;
        cells.push({
          key: item.key,
          label: item.label,
          totalBytes: item.totalBytes,
          tone: item.tone,
          app: item.app,
          otherCount: item.otherCount,
          x: (curX / virtualW) * 100,
          y: (y / virtualH) * 100,
          w: (itemW / virtualW) * 100,
          h: (stripH / virtualH) * 100,
        });
        curX += itemW;
      }
      y += stripH;
      h -= stripH;
    }
  }

  return cells;
}

interface StorageTreemapProps {
  apps: AppCleanerEntry[];
  getAppName: (app: Pick<AppCleanerEntry, "packageName" | "displayName">) => string;
  onSelectApp: (app: AppCleanerEntry) => void;
  onSelectOther: () => void;
}

const StorageTreemap: React.FC<StorageTreemapProps> = ({
  apps,
  getAppName,
  onSelectApp,
  onSelectOther,
}) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const cells = useMemo(() => {
    if (apps.length === 0) return [];
    const nowSec = Math.floor(Date.now() / 1000);
    const thirtyDaysSec = 30 * 86400;

    const topApps = apps.slice(0, TREEMAP_MAX_CELLS);
    const tailApps = apps.slice(TREEMAP_MAX_CELLS);

    const inputs: Omit<SquarifyInput, "area">[] = topApps.map((app) => {
      let tone: TreemapTone = "active";
      if (app.safetyTier === "recommended_bloat") {
        tone = "bloat";
      } else if (app.lastUsedEpoch === null || nowSec - app.lastUsedEpoch > thirtyDaysSec) {
        tone = "unused";
      }
      return {
        key: app.packageName,
        label: getAppName(app),
        totalBytes: app.totalBytes,
        tone,
        app,
      };
    });

    if (tailApps.length > 0) {
      const tailBytes = tailApps.reduce((acc, a) => acc + a.totalBytes, 0);
      inputs.push({
        key: "__other__",
        label: `Other (${tailApps.length} apps)`,
        totalBytes: tailBytes,
        tone: "other",
        otherCount: tailApps.length,
      });
    }

    return computeSquarifiedTreemap(inputs);
  }, [apps, getAppName]);

  const hoveredCell = useMemo(
    () => (hoveredKey ? cells.find((c) => c.key === hoveredKey) ?? null : null),
    [cells, hoveredKey]
  );

  if (apps.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#141419] p-6 text-center text-xs text-zinc-500">
        No launchable user apps found to visualize.
      </div>
    );
  }

  const hoveredUsage = hoveredCell?.app ? formatUsageTelemetry(hoveredCell.app) : null;

  return (
    <div className="rounded-xl bg-white dark:bg-[#141419] border border-zinc-200/90 dark:border-zinc-800/90 p-3 shadow-xs space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-500 dark:text-zinc-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-amber-500/80" />
            <span>Unused 30d+</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-emerald-500/80" />
            <span>Safe Bloat</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-xs bg-indigo-500/80" />
            <span>Active</span>
          </span>
          {apps.length > TREEMAP_MAX_CELLS && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-xs bg-slate-400/80" />
              <span>Other</span>
            </span>
          )}
        </div>
        <span className="font-mono tabular-nums text-zinc-400">
          {Math.min(apps.length, TREEMAP_MAX_CELLS)} of {apps.length} apps
        </span>
      </div>

      <div
        className="relative w-full h-[270px] @[640px]/dock:h-[320px] rounded-lg overflow-hidden bg-zinc-100/70 dark:bg-[#0c0c10] border border-zinc-200/80 dark:border-zinc-800/80"
        onMouseLeave={() => setHoveredKey(null)}
      >
        {cells.map((cell) => {
          const styles = TREEMAP_TONE_STYLES[cell.tone];
          const showLabel = cell.w >= 9 && cell.h >= 11;
          const showSize = cell.w >= 11 && cell.h >= 17;
          const usage = cell.app ? formatUsageTelemetry(cell.app) : null;
          const nativeTitle = cell.app
            ? `${cell.label} (${formatBytes(cell.totalBytes)})\nAPK: ${formatBytes(cell.app.apkBytes)} · Data: ${formatBytes(cell.app.dataBytes)} · Cache: ${formatBytes(cell.app.cacheBytes)}\nStatus: ${usage?.label ?? ""}`
            : `${cell.label} — ${formatBytes(cell.totalBytes)}`;

          return (
            <div
              key={cell.key}
              style={{
                left: `${cell.x}%`,
                top: `${cell.y}%`,
                width: `${cell.w}%`,
                height: `${cell.h}%`,
              }}
              className="absolute p-[1.5px]"
            >
              <button
                type="button"
                title={nativeTitle}
                onMouseEnter={() => setHoveredKey(cell.key)}
                onFocus={() => setHoveredKey(cell.key)}
                onClick={() => (cell.app ? onSelectApp(cell.app) : onSelectOther())}
                className={`w-full h-full rounded-md border px-1.5 py-1 text-left flex flex-col justify-between overflow-hidden transition-all cursor-pointer active:scale-[0.985] ${styles.cell}`}
              >
                {showLabel && (
                  <span className="text-[11px] font-semibold leading-tight truncate w-full">
                    {cell.label}
                  </span>
                )}
                {showSize && (
                  <span className={`text-[10px] font-mono tabular-nums font-medium truncate w-full ${styles.size}`}>
                    {formatBytes(cell.totalBytes)}
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>

      <div className="min-h-[34px] rounded-lg bg-zinc-50 dark:bg-[#101014] border border-zinc-200/80 dark:border-zinc-800/80 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        {hoveredCell?.app ? (
          <>
            <div className="flex items-center gap-2 min-w-0">
              <span className={`w-2 h-2 rounded-full shrink-0 ${TREEMAP_TONE_STYLES[hoveredCell.tone].dot}`} />
              <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                {hoveredCell.label}
              </span>
              {hoveredUsage && (
                <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-medium border shrink-0 ${hoveredUsage.tone}`}>
                  {hoveredUsage.label}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2.5 text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums shrink-0">
              <span className="inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" />
                <span>APK {formatBytes(hoveredCell.app.apkBytes)}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-violet-500" />
                <span>Data {formatBytes(hoveredCell.app.dataBytes)}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                <span>Cache {formatBytes(hoveredCell.app.cacheBytes)}</span>
              </span>
              <strong className="font-mono text-zinc-800 dark:text-zinc-100">
                {formatBytes(hoveredCell.totalBytes)}
              </strong>
            </div>
          </>
        ) : hoveredCell ? (
          <>
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full shrink-0 bg-slate-400" />
              <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                {hoveredCell.label}
              </span>
              <span className="text-[10px] text-zinc-400">Click to triage remaining apps</span>
            </div>
            <strong className="font-mono text-[11px] tabular-nums text-zinc-800 dark:text-zinc-100 shrink-0">
              {formatBytes(hoveredCell.totalBytes)}
            </strong>
          </>
        ) : (
          <span className="text-[10px] text-zinc-400">
            Hover any cell for APK / Data / Cache breakdown · Click a cell to open it directly in the Triage Deck
          </span>
        )}
      </div>
    </div>
  );
};
