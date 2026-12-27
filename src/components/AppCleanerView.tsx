import React, { useCallback, useEffect, useMemo, useState } from "react";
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
  FolderOpen,
  HardDrive,
  History,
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
  CleanerAction,
  CleanerActionItemResult,
  CleanerBatchItem,
  InstallSource,
  SafetyTier,
} from "../types";
import { DockEmptyState } from "./ui/DockPrimitives";

const cleanerScanCache = new Map<string, AppCleanerScanResponse>();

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
  | "all_user";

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

interface SessionHistoryItem {
  id: string;
  packageName: string;
  displayName: string;
  action: CleanerAction;
  isSystem: boolean;
  isUninstalledForUser: boolean;
  totalBytes: number;
  backupPaths: string[];
  timestampMs: number;
  restored?: boolean;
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
  const [activeBucketId, setActiveBucketId] = useState<BucketId | null>(null);
  const [deckApps, setDeckApps] = useState<AppCleanerEntry[]>([]);
  const [deckIndex, setDeckIndex] = useState(0);
  const [undoStack, setUndoStack] = useState<UndoRecord[]>([]);
  const [launchingPkg, setLaunchingPkg] = useState<string | null>(null);
  const [copiedPkg, setCopiedPkg] = useState<string | null>(null);

  const [queue, setQueue] = useState<QueuedCleanerItem[]>([]);
  const [sheetMode, setSheetMode] = useState<"none" | "review" | "history">("none");
  const [backupBeforeUninstall, setBackupBeforeUninstall] = useState(false);
  const [backupDir, setBackupDir] = useState<string | null>(null);
  const [executing, setExecuting] = useState(false);
  const [batchResults, setBatchResults] = useState<Record<string, CleanerActionItemResult>>({});
  const [sessionHistory, setSessionHistory] = useState<SessionHistoryItem[]>([]);
  const [restoringPkg, setRestoringPkg] = useState<string | null>(null);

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
    setView("buckets");
    setActiveBucketId(null);
    setDeckApps([]);
    setDeckIndex(0);
    setUndoStack([]);
    setQueue([]);
    setSheetMode("none");
    setBatchResults({});
    setSessionHistory([]);
    setScanError(null);
    if (!serial) {
      setScan(null);
      return;
    }
    const cached = cleanerScanCache.get(serial);
    if (cached) {
      setScan(cached);
    } else {
      setScan(null);
      void runScan(serial, false);
    }
  }, [serial, runScan]);

  const { buckets, removedSystemApps, heroStats } = useMemo(() => {
    const apps = scan?.apps ?? [];
    const nowSec = Math.floor(Date.now() / 1000);
    const thirtyDaysSec = 30 * 86400;

    const installed = apps.filter((a) => !a.isUninstalledForUser);
    const installedUser = installed
      .filter((a) => !a.isSystem)
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const unusedApps = installedUser
      .filter((a) => a.lastUsedEpoch === null || nowSec - a.lastUsedEpoch > thirtyDaysSec)
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const bigApps = installedUser.filter((a) => a.totalBytes >= 100 * 1024 * 1024);
    const hogsApps = bigApps.length > 0 ? bigApps : installedUser.slice(0, 15);

    const bloatApps = installed
      .filter((a) => a.safetyTier === "recommended_bloat")
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const sideloadedApps = installedUser
      .filter((a) => a.installSource.kind === "sideloaded")
      .sort((a, b) => b.totalBytes - a.totalBytes);

    const disabledApps = installed
      .filter((a) => a.isDisabled)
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
        description: "Every installed third-party app sorted largest first",
        accent: "slate",
        icon: Package,
        apps: installedUser,
        totalBytes: sumBytes(installedUser),
      },
    ];

    const reclaimable = installed.filter(
      (a) => !a.isSystem || a.safetyTier === "recommended_bloat"
    );
    const apkBytes = reclaimable.reduce((acc, a) => acc + a.apkBytes, 0);
    const dataBytes = reclaimable.reduce((acc, a) => acc + a.dataBytes, 0);
    const cacheBytes = reclaimable.reduce((acc, a) => acc + a.cacheBytes, 0);
    const totalReclaimableBytes = apkBytes + dataBytes + cacheBytes;

    return {
      buckets: defs,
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

  const activeBucket = useMemo(
    () => buckets.find((b) => b.id === activeBucketId) ?? null,
    [buckets, activeBucketId]
  );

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

  const openBucket = (bucket: BucketDef) => {
    if (bucket.apps.length === 0) return;
    setActiveBucketId(bucket.id);
    setDeckApps(bucket.apps);
    setDeckIndex(0);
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
      if ((decision === "uninstall" || decision === "disable") && card.safetyTier === "protected") {
        addToast("info", `${card.displayName} is a protected core package`);
        return;
      }
      if (decision === "disable" && card.isDisabled) {
        addToast("info", `${card.displayName} is already disabled`);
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
    [deckApps, deckIndex, queueByPkg, addToast]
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
    if (view !== "deck" || sheetMode !== "none") return;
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
  }, [view, sheetMode, commandPaletteOpen, confirmModalOpen, aboutModalOpen, currentCard, handleDecision, handleUndo]);

  const handleLaunchApp = async (app: AppCleanerEntry) => {
    if (!serial || launchingPkg) return;
    setLaunchingPkg(app.packageName);
    try {
      await api.packageAction(serial, app.packageName, "launch");
      addToast("success", `Launched ${app.displayName} on device`);
    } catch (err) {
      addToast("error", `Launch failed: ${String(err)}`);
    } finally {
      setLaunchingPkg(null);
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
    const items: CleanerBatchItem[] = queue.map((q) => ({
      packageName: q.app.packageName,
      action: q.action,
      isSystem: q.app.isSystem,
      isUninstalledForUser: q.app.isUninstalledForUser,
    }));

    setExecuting(true);
    setBatchResults({});
    try {
      const results = await api.cleanerExecuteBatch(serial, items, effectiveBackupDir);
      const resultMap: Record<string, CleanerActionItemResult> = {};
      const succeededPkgs = new Set<string>();
      const newHistory: SessionHistoryItem[] = [];
      let okCount = 0;
      let failCount = 0;

      for (const r of results) {
        resultMap[r.packageName] = r;
        if (r.ok) {
          okCount++;
          succeededPkgs.add(r.packageName);
          const qItem = queue.find((q) => q.app.packageName === r.packageName);
          if (qItem) {
            newHistory.push({
              id: `${Date.now()}_${r.packageName}`,
              packageName: qItem.app.packageName,
              displayName: qItem.app.displayName,
              action: r.action,
              isSystem: qItem.app.isSystem,
              isUninstalledForUser: qItem.app.isSystem && r.action === "uninstall",
              totalBytes: qItem.app.totalBytes,
              backupPaths: r.backupPaths ?? [],
              timestampMs: Date.now(),
            });
          }
        } else {
          failCount++;
        }
      }

      setBatchResults(resultMap);
      if (newHistory.length > 0) {
        setSessionHistory((prev) => [...newHistory, ...prev]);
      }
      if (succeededPkgs.size > 0) {
        setQueue((prev) => prev.filter((q) => !succeededPkgs.has(q.app.packageName)));
      }

      if (failCount === 0) {
        addToast("success", `Cleaned ${okCount} app${okCount === 1 ? "" : "s"}`);
      } else {
        addToast("info", `Cleanup finished: ${okCount} succeeded, ${failCount} failed`);
      }

      await runScan(serial, true);
      onPackagesMutated();
    } catch (err) {
      addToast("error", `Batch cleanup failed: ${String(err)}`);
    } finally {
      setExecuting(false);
    }
  };

  const handleRestorePackage = async (
    pkgName: string,
    displayName: string,
    isSystem: boolean,
    isUninstalledForUser: boolean,
    backupPaths?: string[]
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
      setSessionHistory((prev) =>
        prev.map((h) => (h.packageName === pkgName ? { ...h, restored: true } : h))
      );
      await runScan(serial, true);
      onPackagesMutated();
    } catch (err) {
      addToast("error", `Restore failed: ${String(err)}`);
    } finally {
      setRestoringPkg(null);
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
  const showStickyBar = queue.length > 0 || sessionHistory.length > 0;
  const historyBadgeCount = sessionHistory.length + removedSystemApps.length;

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

          <div className="flex items-center justify-between px-0.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Smart Triage Buckets</span>
            <span className="text-[10px] text-zinc-400">Pick a bucket to rapid-triage</span>
          </div>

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
              <div className="w-full max-w-lg mx-auto space-y-3">
                <div className="relative pb-2.5">
                  {nextCard && (
                    <div
                      aria-hidden="true"
                      className="absolute inset-x-3 bottom-0 h-8 rounded-b-2xl bg-white/70 dark:bg-[#141419]/65 border border-zinc-200/70 dark:border-zinc-800/70 flex items-end justify-between px-4 pb-1.5 pointer-events-none select-none"
                    >
                      <span className="text-[10px] text-zinc-400 truncate max-w-[65%]">Next: {nextCard.displayName}</span>
                      <span className="text-[10px] font-mono tabular-nums text-zinc-400">{formatBytes(nextCard.totalBytes)}</span>
                    </div>
                  )}
                  <FocusAppCard
                    key={currentCard.packageName}
                    app={currentCard}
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
                  return (
                    <div key={item.app.packageName} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className={`w-7 h-7 rounded-lg border text-[10px] font-bold flex items-center justify-center shrink-0 ${getAvatarClass(item.app.packageName)}`}>
                          {getMonogram(item.app.displayName, item.app.packageName)}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">{item.app.displayName}</span>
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
                  {executing ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /><span>Executing Cleanup…</span></> : <><Trash2 className="w-3.5 h-3.5" /><span>Execute Cleanup ({queue.length})</span></>}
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
                  <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">Session History &amp; 1-Click Restore</h3>
                  <p className="text-[11px] text-zinc-500">Restore frozen apps, backed-up APKs, or uninstalled system packages</p>
                </div>
              </div>
              <button type="button" onClick={() => setSheetMode("none")} className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4">
              {sessionHistory.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 px-1">This Session ({sessionHistory.length})</div>
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200/70 dark:divide-zinc-800/70 overflow-hidden bg-zinc-50/50 dark:bg-[#101014]">
                    {sessionHistory.map((item) => {
                      const canRestore = !item.restored && (item.action === "disable" || item.isSystem || item.isUninstalledForUser || item.backupPaths.length > 0);
                      const isBusy = restoringPkg === item.packageName;
                      return (
                        <div key={item.id} className="px-3 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">{item.displayName}</span>
                              <span className={`px-1.5 py-0.2 rounded text-[9px] font-semibold uppercase ${item.action === "disable" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-rose-500/15 text-rose-600 dark:text-rose-400"}`}>{item.action === "disable" ? "Frozen" : "Removed"}</span>
                              {item.backupPaths.length > 0 && <span className="px-1.5 py-0.2 rounded text-[9px] font-medium bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">APK backed up</span>}
                            </div>
                            <div className="text-[10px] font-mono text-zinc-400 truncate">{item.packageName}</div>
                          </div>
                          <div className="shrink-0">
                            {item.restored ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-500"><CheckCircle2 className="w-3.5 h-3.5" /><span>Restored</span></span>
                            ) : canRestore ? (
                              <button
                                type="button"
                                disabled={Boolean(restoringPkg)}
                                onClick={() => void handleRestorePackage(item.packageName, item.displayName, item.isSystem, item.isUninstalledForUser, item.backupPaths)}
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
                            <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">{app.displayName}</div>
                            <div className="text-[10px] font-mono text-zinc-400 truncate">{app.packageName}</div>
                          </div>
                          <button
                            type="button"
                            disabled={Boolean(restoringPkg)}
                            onClick={() => void handleRestorePackage(app.packageName, app.displayName, app.isSystem, app.isUninstalledForUser)}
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
    </div>
  );
};

interface FocusAppCardProps {
  app: AppCleanerEntry;
  queuedItem?: QueuedCleanerItem;
  launching: boolean;
  copied: boolean;
  onCopyPackage: () => void;
  onLaunch: () => void;
  onBrowseData: () => void;
}

const FocusAppCard: React.FC<FocusAppCardProps> = ({
  app,
  queuedItem,
  launching,
  copied,
  onCopyPackage,
  onLaunch,
  onBrowseData,
}) => {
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
        <div className={`w-11 h-11 rounded-xl border text-sm font-bold flex items-center justify-center shrink-0 select-none ${getAvatarClass(app.packageName)}`}>
          {getMonogram(app.displayName, app.packageName)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-50 truncate">{app.displayName}</h3>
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
          <button type="button" disabled={launching || app.isDisabled} onClick={onLaunch} title="Launch this app on your phone to visually verify it" className="h-7 px-2.5 rounded-md text-[11px] font-medium bg-indigo-500/12 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 disabled:opacity-40 transition-colors cursor-pointer inline-flex items-center gap-1">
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
