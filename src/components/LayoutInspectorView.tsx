import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  Activity,
  AppWindow,
  Box,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Crosshair,
  Download,
  Eye,
  FileJson,
  GitCompareArrows,
  GitFork,
  Image,
  Layers,
  LayoutPanelLeft,
  Loader2,
  MoreHorizontal,
  MousePointerClick,
  PanelLeft,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api } from "../lib/api";
import { useExplorerStore } from "../store/useExplorerStore";
import type {
  ActiveAppWindow,
  DeviceCapabilities,
  LayoutCaptureResponse,
  LayoutNode,
  SnapshotMeta,
} from "../types";
import { DdmsProcessWindowTree } from "./DdmsProcessWindowTree";
import { DdmsTreeCanvas } from "./DdmsTreeCanvas";
import { SnapshotDiffView } from "./SnapshotDiffView";
import { PopoverButton, useDockSerial } from "./ui/DockPrimitives";

export interface LayoutInspectorViewProps {
  serial?: string;
}

interface FlatTreeRow {
  node: LayoutNode;
  hasChildren: boolean;
  isMatch: boolean;
}

interface PendingHoverSample {
  svgEl: SVGSVGElement;
  clientX: number;
  clientY: number;
}

interface CaptureDisplayModalState {
  node: LayoutNode;
  base64Png: string;
}

const PROPERTY_CATEGORY_ORDER = [
  "layout",
  "measurement",
  "drawing",
  "padding",
  "text",
  "focus",
  "scrolling",
  "miscellaneous",
];

function windowOptionKey(w: ActiveAppWindow): string {
  if (w.jdwpViewRoot) return `jdwp:${w.pid}:${w.jdwpViewRoot}`;
  return `pkg:${w.packageName}:${w.activityName}:${w.pid}`;
}

function formatWindowOptionLabel(w: ActiveAppWindow): string {
  const star = w.isTop ? "★ " : "";
  const shortAct = w.activityName ? w.activityName.split(".").pop() || "" : "";
  if (w.jdwpViewRoot) {
    const actPart = shortAct ? ` — ${shortAct}` : "";
    return `${star}[JDWP] ${w.packageName}${actPart} (pid ${w.pid})`;
  }
  return `${star}${w.packageName}${shortAct ? ` (${shortAct})` : ""}`;
}

function flattenNodes(root: LayoutNode): LayoutNode[] {
  const list: LayoutNode[] = [];
  const visit = (n: LayoutNode) => {
    list.push(n);
    for (const c of n.children) visit(c);
  };
  visit(root);
  return list;
} 

function buildParentMap(root: LayoutNode): Map<string, string | null> {
  const map = new Map<string, string | null>();
  const visit = (n: LayoutNode, parentId: string | null) => {
    map.set(n.id, parentId);
    for (const c of n.children) visit(c, n.id);
  };
  visit(root, null);
  return map;
}

function shortResourceId(resourceId: string): string {
  if (!resourceId) return "";
  const idx = resourceId.indexOf(":id/");
  if (idx >= 0) return `@id/${resourceId.slice(idx + 4)}`;
  return resourceId;
}

function nodeArea(n: LayoutNode): number {
  return Math.max(0, n.bounds.width) * Math.max(0, n.bounds.height);
}

function nodeContains(n: LayoutNode, x: number, y: number): boolean {
  const b = n.bounds;
  return b.width > 0 && b.height > 0 && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
}

function matchesQuery(n: LayoutNode, q: string): boolean {
  if (!q) return false;
  return (
    n.className.toLowerCase().includes(q) ||
    n.shortClass.toLowerCase().includes(q) ||
    n.resourceId.toLowerCase().includes(q) ||
    n.text.toLowerCase().includes(q) ||
    n.contentDesc.toLowerCase().includes(q) ||
    (n.viewHash ? n.viewHash.toLowerCase().includes(q) : false)
  );
}

function classColorClass(shortClass: string): string {
  const c = shortClass.toLowerCase();
  if (c.includes("text") || c.includes("edit")) {
    return "text-sky-600 dark:text-sky-400";
  }
  if (c.includes("button") || c.includes("switch") || c.includes("check")) {
    return "text-emerald-600 dark:text-emerald-400";
  }
  if (c.includes("image") || c.includes("icon")) {
    return "text-amber-600 dark:text-amber-400";
  }
  if (c.includes("layout") || c.includes("recycler") || c.includes("scroll") || c.includes("pager")) {
    return "text-indigo-600 dark:text-indigo-400";
  }
  return "text-zinc-700 dark:text-zinc-300";
}

const STATE_PILLS: Array<{ key: keyof LayoutNode; label: string }> = [
  { key: "clickable", label: "clickable" },
  { key: "enabled", label: "enabled" },
  { key: "focused", label: "focused" },
  { key: "focusable", label: "focusable" },
  { key: "scrollable", label: "scrollable" },
  { key: "checked", label: "checked" },
  { key: "selected", label: "selected" },
  { key: "longClickable", label: "longClickable" },
  { key: "password", label: "password" },
];

const layoutCaptureCache = new Map<string, LayoutCaptureResponse>();

export const LayoutInspectorView: React.FC<LayoutInspectorViewProps> = ({
  serial: propSerial,
}) => {
  const addToast = useExplorerStore((s) => s.addToast);
  const snapshotTick = useExplorerStore(
    (s) => (s as unknown as { snapshotTick?: number }).snapshotTick ?? 0
  );
  const serial = useDockSerial(propSerial);

  // Capture state (instant restore from cache per serial)
  const [capture, setCapture] = useState<LayoutCaptureResponse | null>(() =>
    serial ? layoutCaptureCache.get(serial) ?? null : null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Selection & hover state
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    serial ? layoutCaptureCache.get(serial)?.root.id ?? null : null
  );
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tooltipNode, setTooltipNode] = useState<LayoutNode | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const tooltipPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const hoverRafRef = useRef<number | null>(null);
  const pendingHoverRef = useRef<PendingHoverSample | null>(null);
  const lastSvgHoverIdRef = useRef<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const cached = serial ? layoutCaptureCache.get(serial) : null;
    const set = new Set<string>();
    if (cached) {
      for (const n of flattenNodes(cached.root)) {
        if (n.depth <= 5 && n.children.length > 0) set.add(n.id);
      }
    }
    return set;
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [hierarchyMode, setHierarchyMode] = useState<"tree" | "sequential">("tree");

  // Source & Workspace View Mode
  const [captureSource, setCaptureSource] = useState<"ddms" | "uiautomator">("ddms");
  const [workspaceMode, setWorkspaceMode] = useState<
    "ddms_graph" | "screen_outline" | "snapshots"
  >("ddms_graph");
  const [activeWindows, setActiveWindows] = useState<ActiveAppWindow[]>([]);
  const [windowsLoading, setWindowsLoading] = useState(false);
  const [selectedWindowKey, setSelectedWindowKey] = useState<string>("top");
  const [showProcessTree, setShowProcessTree] = useState(true);
  const [includeScreenshot, setIncludeScreenshot] = useState(false);
  const [processRefreshTick, setProcessRefreshTick] = useState(0);
  const [showScreenPreview, setShowScreenPreview] = useState(true);
  const [previewMode, setPreviewMode] = useState<"screen" | "wireframe">("screen");

  // Snapshots & Device Capabilities
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [snapshotLabel, setSnapshotLabel] = useState("");
  const [capabilities, setCapabilities] = useState<DeviceCapabilities | null>(null);

  // Restore cached capture when shared dock serial changes
  const prevSerialRef = useRef<string>(serial);
  useEffect(() => {
    if (prevSerialRef.current === serial) return;
    prevSerialRef.current = serial;
    const cached = serial ? layoutCaptureCache.get(serial) ?? null : null;
    setCapture(cached);
    setSelectedId(cached?.root.id ?? null);
    setHoveredId(null);
    setTooltipNode(null);
    setSelectedWindowKey("top");
    const nextExpanded = new Set<string>();
    if (cached) {
      for (const n of flattenNodes(cached.root)) {
        if (n.depth <= 5 && n.children.length > 0) nextExpanded.add(n.id);
      }
    }
    setExpandedIds(nextExpanded);
  }, [serial]);

  // Attributes panel tabs & PropertyViewer state
  const [attrTab, setAttrTab] = useState<"summary" | "properties">("summary");
  const [propSearch, setPropSearch] = useState("");
  const [collapsedPropGroups, setCollapsedPropGroups] = useState<Set<string>>(
    () => new Set()
  );

  // DDMS Live Actions & CaptureDisplay Modal state
  const [ddmsActionLoading, setDdmsActionLoading] = useState<string | null>(null);
  const [captureDisplayModal, setCaptureDisplayModal] =
    useState<CaptureDisplayModalState | null>(null);
  const [displayBg, setDisplayBg] = useState<"black" | "white">("black");
  const [showExtras, setShowExtras] = useState<boolean>(true);

  // View toggles
  const [showAllBounds, setShowAllBounds] = useState(true);
  const [clickableOnly, setClickableOnly] = useState(false);
  const [layers3D, setLayers3D] = useState(false);
  const [zoom, setZoom] = useState<number>(1); // 1 = Fit / 100%
  const [narrowTab, setNarrowTab] = useState<"tree" | "attrs">("tree");

  // Responsive width observer
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [isWide, setIsWide] = useState(true);
  const treeRowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const cycleRef = useRef<{ x: number; y: number; index: number }>({
    x: -1,
    y: -1,
    index: 0,
  });

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 900;
      setIsWide(w >= 780);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const allNodes = useMemo(
    () => (capture ? flattenNodes(capture.root) : []),
    [capture]
  );

  const nodeById = useMemo(() => {
    const map = new Map<string, LayoutNode>();
    for (const n of allNodes) map.set(n.id, n);
    return map;
  }, [allNodes]);

  const parentMap = useMemo(
    () => (capture ? buildParentMap(capture.root) : new Map<string, string | null>()),
    [capture]
  );

  const selectedNode = selectedId ? nodeById.get(selectedId) ?? null : null;
  const hoveredNode = hoveredId ? nodeById.get(hoveredId) ?? null : null;

  const expandAncestors = useCallback(
    (nodeId: string) => {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        let cur = parentMap.get(nodeId) ?? null;
        while (cur) {
          next.add(cur);
          cur = parentMap.get(cur) ?? null;
        }
        return next;
      });
    },
    [parentMap]
  );

  const selectNodeAndReveal = useCallback(
    (nodeId: string) => {
      setSelectedId(nodeId);
      expandAncestors(nodeId);
      requestAnimationFrame(() => {
        const el = treeRowRefs.current.get(nodeId);
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    },
    [expandAncestors]
  );

  const refreshActiveWindows = useCallback(async () => {
    if (!serial) return;
    setWindowsLoading(true);
    try {
      const wins = await api.listActiveWindows(serial);
      setActiveWindows(wins);
    } catch (err) {
      addToast("error", `Failed to list active windows: ${String(err)}`);
    } finally {
      setWindowsLoading(false);
    }
  }, [addToast, serial]);

  useEffect(() => {
    if (!serial) {
      setActiveWindows([]);
      return;
    }
    if (captureSource === "ddms") {
      void refreshActiveWindows();
    }
  }, [serial, captureSource, refreshActiveWindows]);

  const refreshSnapshots = useCallback(async () => {
    try {
      const list = await api.listSnapshots();
      setSnapshots(list);
    } catch (err) {
      addToast("error", `Failed to list snapshots: ${String(err)}`);
    }
  }, [addToast]);

  useEffect(() => {
    void refreshSnapshots();
  }, [refreshSnapshots, snapshotTick]);

  useEffect(() => {
    if (!serial) {
      setCapabilities(null);
      return;
    }
    let cancelled = false;
    void api
      .getDeviceCapabilities(serial)
      .then((caps) => {
        if (!cancelled) setCapabilities(caps);
      })
      .catch(() => {
        if (!cancelled) setCapabilities(null);
      });
    return () => {
      cancelled = true;
    };
  }, [serial]);

  const handleSaveSnapshot = useCallback(
    async (labelOverride?: string, onClose?: () => void) => {
      if (!serial) {
        addToast("error", "No connected device available");
        return;
      }
      setSavingSnapshot(true);
      try {
        const trimmed = (labelOverride ?? snapshotLabel).trim();
        const meta = capture
          ? await api.saveLayoutSnapshot(serial, trimmed, capture)
          : await api.captureAndSaveSnapshot(serial, trimmed, captureSource);
        onClose?.();
        setSnapshotLabel("");
        await refreshSnapshots();
        const ts = meta.timestampIso
          ? meta.timestampIso.replace("T", " ").slice(0, 19) + " UTC"
          : meta.timestampSlug;
        addToast(
          "success",
          `Snapshot saved (${ts}) — open Snapshots & Diff to compare`
        );
      } catch (err) {
        addToast("error", `Save snapshot failed: ${String(err)}`);
      } finally {
        setSavingSnapshot(false);
      }
    },
    [serial, snapshotLabel, capture, captureSource, refreshSnapshots, addToast]
  );

  const handleOpenSnapshot = useCallback(
    async (meta: SnapshotMeta) => {
      try {
        const detail = await api.loadSnapshot(meta.id);
        setCapture(detail.capture);
        setSelectedId(detail.capture.root.id);
        lastSvgHoverIdRef.current = null;
        setHoveredId(null);
        setTooltipNode(null);
        const initialExpanded = new Set<string>();
        const walk = (n: LayoutNode) => {
          if (n.depth <= 5 && n.children.length > 0) {
            initialExpanded.add(n.id);
          }
          for (const c of n.children) walk(c);
        };
        walk(detail.capture.root);
        setExpandedIds(initialExpanded);
        setWorkspaceMode("ddms_graph");
        addToast(
          "info",
          `Opened snapshot: ${meta.label || meta.activePackage || meta.id}`
        );
      } catch (err) {
        addToast("error", `Failed to open snapshot: ${String(err)}`);
      }
    },
    [addToast]
  );

  const handleDeleteSnapshot = useCallback(
    async (id: string) => {
      try {
        await api.deleteSnapshot(id);
        await refreshSnapshots();
        addToast("success", "Snapshot deleted");
      } catch (err) {
        addToast("error", `Delete snapshot failed: ${String(err)}`);
      }
    },
    [refreshSnapshots, addToast]
  );

  const handleExportSnapshot = useCallback(
    async (meta: SnapshotMeta) => {
      try {
        const defaultName = `${meta.timestampSlug || meta.id}.zip`;
        const targetPath = await save({
          defaultPath: defaultName,
          filters: [{ name: "Snapshot Bundle (ZIP)", extensions: ["zip"] }],
        });
        if (!targetPath) return;
        await api.exportSnapshotBundle(meta.id, targetPath);
        addToast("success", "Exported snapshot .ZIP bundle");
      } catch (err) {
        addToast("error", `Export snapshot failed: ${String(err)}`);
      }
    },
    [addToast]
  );

  const applyCaptureResult = useCallback(
    (res: LayoutCaptureResponse) => {
      if (serial) {
        layoutCaptureCache.set(serial, res);
      }
      setCapture(res);
      setSelectedId(res.root.id);
      lastSvgHoverIdRef.current = null;
      setHoveredId(null);
      setTooltipNode(null);
      // Auto-expand top 6 levels so the full component hierarchy is immediately visible
      const initialExpanded = new Set<string>();
      const walk = (n: LayoutNode) => {
        if (n.depth <= 5 && n.children.length > 0) {
          initialExpanded.add(n.id);
        }
        for (const c of n.children) walk(c);
      };
      walk(res.root);
      setExpandedIds(initialExpanded);
    },
    [serial]
  );

  const handleCapture = useCallback(
    async (windowKeyOverride?: string, includeScreenOverride?: boolean) => {
      if (!serial) {
        addToast("error", "No connected device available");
        return;
      }
      const effectiveWindowKey = windowKeyOverride ?? selectedWindowKey;
      const effectiveIncludeScreen = includeScreenOverride ?? includeScreenshot;
      setLoading(true);
      setError(null);
      try {
        const selectedWin = activeWindows.find(
          (w) => windowOptionKey(w) === effectiveWindowKey
        );
        const parsedPid = selectedWin ? Number(selectedWin.pid) : NaN;
        const hasValidJdwpPid = Number.isFinite(parsedPid) && parsedPid > 0;
        const res =
          captureSource === "ddms"
            ? selectedWin?.jdwpViewRoot && hasValidJdwpPid
              ? await api.ddmsDumpHierarchyEx(
                  serial,
                  parsedPid,
                  selectedWin.jdwpViewRoot,
                  effectiveIncludeScreen
                )
              : await api.captureAppViewHierarchy(
                  serial,
                  selectedWin ? selectedWin.packageName : "top"
                )
            : await api.captureLayoutHierarchy(serial);
        applyCaptureResult(res);
      } catch (err) {
        const msg = String(err);
        setError(msg);
        addToast("error", `Layout capture failed: ${msg}`);
      } finally {
        setLoading(false);
      }
    },
    [
      addToast,
      serial,
      captureSource,
      activeWindows,
      selectedWindowKey,
      includeScreenshot,
      applyCaptureResult,
    ]
  );

  const handleSelectJdwpWindow = useCallback(
    async (
      pid: number,
      viewRoot: string,
      pkg: string,
      withScreenOverride?: boolean
    ) => {
      if (!serial) {
        addToast("error", "No connected device available");
        return;
      }
      if (!Number.isFinite(pid) || pid <= 0) {
        addToast("error", `Invalid JDWP PID for ${pkg}`);
        return;
      }
      setCaptureSource("ddms");
      setSelectedWindowKey(`jdwp:${pid}:${viewRoot}`);
      setLoading(true);
      setError(null);
      try {
        const res = await api.ddmsDumpHierarchyEx(
          serial,
          pid,
          viewRoot,
          withScreenOverride ?? includeScreenshot
        );
        applyCaptureResult(res);
      } catch (err) {
        const msg = String(err);
        setError(msg);
        addToast("error", `JDWP dump failed for ${pkg}: ${msg}`);
      } finally {
        setLoading(false);
      }
    },
    [serial, includeScreenshot, applyCaptureResult, addToast]
  );

  const handleSelectDumpsysPackage = useCallback(
    async (pkg: string) => {
      if (!serial) {
        addToast("error", "No connected device available");
        return;
      }
      setCaptureSource("ddms");
      setLoading(true);
      setError(null);
      try {
        const res = await api.captureAppViewHierarchy(serial, pkg);
        applyCaptureResult(res);
      } catch (err) {
        const msg = String(err);
        setError(msg);
        addToast("error", `Hierarchy capture failed for ${pkg}: ${msg}`);
      } finally {
        setLoading(false);
      }
    },
    [serial, applyCaptureResult, addToast]
  );

  const handleForceGc = useCallback(
    async (pid: number, pkg: string) => {
      if (!serial) return;
      if (!Number.isFinite(pid) || pid <= 0) {
        addToast("error", `Invalid PID for ${pkg}`);
        return;
      }
      try {
        await api.ddmsForceGc(serial, pid);
        addToast("success", `Triggered GC on ${pkg} (PID ${pid})`);
      } catch (err) {
        addToast("error", `Force GC failed for ${pkg}: ${String(err)}`);
      }
    },
    [serial, addToast]
  );

  const handleKillPackage = useCallback(
    async (pkg: string) => {
      if (!serial || !pkg) return;
      try {
        await api.packageAction(serial, pkg, "force_stop");
        addToast("success", `Force stopped ${pkg}`);
        setProcessRefreshTick((t) => t + 1);
        void refreshActiveWindows();
      } catch (err) {
        addToast("error", `Force stop failed for ${pkg}: ${String(err)}`);
      }
    },
    [serial, addToast, refreshActiveWindows]
  );

  const handleCaptureWithScreen = useCallback(() => {
    setIncludeScreenshot(true);
    if (
      capture?.source === "ddms-jdwp" &&
      capture.jdwpPid != null &&
      Number.isFinite(capture.jdwpPid) &&
      capture.jdwpPid > 0 &&
      capture.jdwpViewRoot
    ) {
      void handleSelectJdwpWindow(
        capture.jdwpPid,
        capture.jdwpViewRoot,
        capture.activePackage,
        true
      );
      return;
    }
    void handleCapture(undefined, true);
  }, [capture, handleSelectJdwpWindow, handleCapture]);

  // Close CaptureDisplay modal on Escape
  useEffect(() => {
    if (!captureDisplayModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCaptureDisplayModal(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [captureDisplayModal]);

  const isJdwpLive =
    capture?.source === "ddms-jdwp" &&
    capture.jdwpPid != null &&
    Number.isFinite(capture.jdwpPid) &&
    capture.jdwpPid > 0 &&
    Boolean(capture.jdwpViewRoot);

  const hasScreenshot = Boolean(
    capture?.screenshotBase64 && capture.screenshotBase64.trim().length > 0
  );

  const getDdmsTarget = useCallback(() => {
    if (
      !capture ||
      capture.jdwpPid == null ||
      !Number.isFinite(capture.jdwpPid) ||
      capture.jdwpPid <= 0 ||
      !capture.jdwpViewRoot
    ) {
      return null;
    }
    const targetNode = selectedNode ?? capture.root;
    const viewNodeKey = targetNode.viewHash
      ? `${targetNode.className}@${targetNode.viewHash}`
      : targetNode.className;
    return {
      pid: capture.jdwpPid,
      viewRoot: capture.jdwpViewRoot,
      targetNode,
      viewNodeKey,
    };
  }, [capture, selectedNode]);

  const handleDdmsProfile = useCallback(async () => {
    if (!serial || !capture) return;
    const target = getDdmsTarget();
    if (!target) return;
    setDdmsActionLoading("profile");
    try {
      const profiledRoot = await api.ddmsProfileView(
        serial,
        target.pid,
        target.viewRoot,
        target.viewNodeKey,
        capture.root
      );
      setCapture((prev) => {
        if (!prev) return prev;
        const updated: LayoutCaptureResponse = { ...prev, root: profiledRoot };
        layoutCaptureCache.set(serial, updated);
        return updated;
      });
      addToast(
        "success",
        `Profiled ${target.targetNode.shortClass} (Measure / Layout / Draw)`
      );
    } catch (err) {
      addToast("error", `Profile Nodes failed: ${String(err)}`);
    } finally {
      setDdmsActionLoading(null);
    }
  }, [serial, capture, getDdmsTarget, addToast]);

  const handleDdmsCaptureView = useCallback(async () => {
    if (!serial) return;
    const target = getDdmsTarget();
    if (!target) return;
    setDdmsActionLoading("capture");
    try {
      const base64Png = await api.ddmsCaptureView(
        serial,
        target.pid,
        target.viewRoot,
        target.viewNodeKey
      );
      setCaptureDisplayModal({
        node: target.targetNode,
        base64Png,
      });
    } catch (err) {
      addToast("error", `Display View failed: ${String(err)}`);
    } finally {
      setDdmsActionLoading(null);
    }
  }, [serial, getDdmsTarget, addToast]);

  const handleDdmsViewAction = useCallback(
    async (action: "invalidate" | "request_layout" | "dump_displaylist") => {
      if (!serial) return;
      const target = getDdmsTarget();
      if (!target) return;
      setDdmsActionLoading(action);
      try {
        await api.ddmsViewAction(
          serial,
          target.pid,
          target.viewRoot,
          target.viewNodeKey,
          action
        );
        const label =
          action === "invalidate"
            ? "Invalidated"
            : action === "request_layout"
            ? "Requested layout on"
            : "Dumped display list for";
        addToast("success", `${label} ${target.targetNode.shortClass}`);
      } catch (err) {
        addToast("error", `DDMS action failed: ${String(err)}`);
      } finally {
        setDdmsActionLoading(null);
      }
    },
    [serial, getDdmsTarget, addToast]
  );

  // Search matching & visible tree rows
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const { matchIds, ancestorOfMatchIds } = useMemo(() => {
    const matches = new Set<string>();
    const ancestors = new Set<string>();
    if (!normalizedQuery) {
      return { matchIds: matches, ancestorOfMatchIds: ancestors };
    }
    for (const n of allNodes) {
      if (matchesQuery(n, normalizedQuery)) {
        matches.add(n.id);
        let p = parentMap.get(n.id) ?? null;
        while (p) {
          ancestors.add(p);
          p = parentMap.get(p) ?? null;
        }
      }
    }
    return { matchIds: matches, ancestorOfMatchIds: ancestors };
  }, [allNodes, normalizedQuery, parentMap]);

  const visibleTreeRows = useMemo<FlatTreeRow[]>(() => {
    if (!capture) return [];
    const rows: FlatTreeRow[] = [];
    const visit = (n: LayoutNode) => {
      const isMatch = matchIds.has(n.id);
      const isAncestor = ancestorOfMatchIds.has(n.id);
      if (normalizedQuery && !isMatch && !isAncestor) return;

      const hasChildren = n.children.length > 0;
      rows.push({ node: n, hasChildren, isMatch });

      if (hasChildren && (normalizedQuery ? isAncestor || isMatch : expandedIds.has(n.id))) {
        for (const c of n.children) visit(c);
      }
    };
    visit(capture.root);
    return rows;
  }, [capture, expandedIds, matchIds, ancestorOfMatchIds, normalizedQuery]);

  // Overlay nodes filtered by clickableOnly
  const overlayNodes = useMemo(() => {
    if (!capture) return [];
    return allNodes.filter((n) => {
      if (n.bounds.width <= 0 || n.bounds.height <= 0) return false;
      if (clickableOnly && !n.clickable) return false;
      return true;
    });
  }, [allNodes, capture, clickableOnly]);

  const findNodesAtPoint = useCallback(
    (x: number, y: number): LayoutNode[] => {
      const candidates = allNodes.filter((n) => {
        if (!nodeContains(n, x, y)) return false;
        if (clickableOnly && !n.clickable) return false;
        return true;
      });
      // Sort deepest / smallest-area first
      candidates.sort((a, b) => {
        const areaDiff = nodeArea(a) - nodeArea(b);
        if (areaDiff !== 0) return areaDiff;
        return b.depth - a.depth;
      });
      return candidates;
    },
    [allNodes, clickableOnly]
  );

  const mapSvgCoords = useCallback(
    (e: React.MouseEvent<SVGSVGElement>): { x: number; y: number } | null => {
      if (!capture) return null;
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const x = ((e.clientX - rect.left) / rect.width) * capture.screenWidth;
      const y = ((e.clientY - rect.top) / rect.height) * capture.screenHeight;
      return { x, y };
    },
    [capture]
  );

  useEffect(() => {
    return () => {
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
      }
    };
  }, []);

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!capture) return;
    const tx = Math.min(e.clientX + 14, window.innerWidth - 270);
    const ty = Math.max(8, e.clientY - 54);
    tooltipPosRef.current = { x: tx, y: ty };
    if (tooltipRef.current) {
      tooltipRef.current.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
    }

    pendingHoverRef.current = {
      svgEl: e.currentTarget,
      clientX: e.clientX,
      clientY: e.clientY,
    };

    if (hoverRafRef.current === null) {
      hoverRafRef.current = requestAnimationFrame(() => {
        hoverRafRef.current = null;
        const sample = pendingHoverRef.current;
        if (!sample || !capture) return;
        const rect = sample.svgEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const x = ((sample.clientX - rect.left) / rect.width) * capture.screenWidth;
        const y = ((sample.clientY - rect.top) / rect.height) * capture.screenHeight;
        const hits = findNodesAtPoint(x, y);
        const top = hits[0] ?? null;
        const nextId = top?.id ?? null;
        if (nextId !== lastSvgHoverIdRef.current) {
          lastSvgHoverIdRef.current = nextId;
          setHoveredId((cur) => (cur === nextId ? cur : nextId));
          setTooltipNode(top);
        }
      });
    }
  };

  const handleSvgMouseLeave = () => {
    if (hoverRafRef.current !== null) {
      cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
    pendingHoverRef.current = null;
    lastSvgHoverIdRef.current = null;
    setHoveredId(null);
    setTooltipNode(null);
  };

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const pt = mapSvgCoords(e);
    if (!pt) return;
    const hits = findNodesAtPoint(pt.x, pt.y);
    if (hits.length === 0) return;

    let pickIdx = 0;
    if (e.shiftKey) {
      const prev = cycleRef.current;
      const sameSpot = Math.hypot(pt.x - prev.x, pt.y - prev.y) < 18;
      pickIdx = sameSpot ? (prev.index + 1) % hits.length : hits.length > 1 ? 1 : 0;
      cycleRef.current = { x: pt.x, y: pt.y, index: pickIdx };
      addToast(
        "info",
        `Layer ${pickIdx + 1}/${hits.length}: ${hits[pickIdx].shortClass}`
      );
    } else {
      cycleRef.current = { x: pt.x, y: pt.y, index: 0 };
    }

    selectNodeAndReveal(hits[pickIdx].id);
  };

  const toggleExpand = (nodeId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const expandAll = () => {
    const next = new Set<string>();
    for (const n of allNodes) {
      if (n.children.length > 0) next.add(n.id);
    }
    setExpandedIds(next);
  };

  const collapseAll = () => {
    if (!capture) return;
    setExpandedIds(new Set([capture.root.id]));
  };

  const copyValue = async (key: string, value: string, label: string) => {
    if (!value) {
      addToast("info", `${label} is empty`);
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      addToast("success", `Copied ${label}`);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1500);
    } catch {
      addToast("error", `Failed to copy ${label}`);
    }
  };

  const handleTapSelectedCenter = async () => {
    if (!serial || !selectedNode) return;
    const cx = Math.round(
      selectedNode.bounds.left + selectedNode.bounds.width / 2
    );
    const cy = Math.round(
      selectedNode.bounds.top + selectedNode.bounds.height / 2
    );
    try {
      await api.sendTouchTap(serial, cx, cy);
      addToast("success", `Tapped (${cx}, ${cy}) on device`);
    } catch (err) {
      addToast("error", `Tap failed: ${String(err)}`);
    }
  };

  const handleExport = async (format: "xml" | "json") => {
    if (!capture) return;
    try {
      const safePkg = (capture.activePackage || "layout").replace(
        /[^a-zA-Z0-9._-]/g,
        "_"
      );
      const targetPath = await save({
        defaultPath: `${safePkg}_hierarchy.${format}`,
        filters: [
          {
            name: format === "xml" ? "Android UI XML" : "Layout JSON",
            extensions: [format],
          },
        ],
      });
      if (!targetPath) return;
      const content =
        format === "xml"
          ? capture.rawXml
          : JSON.stringify(
              {
                activePackage: capture.activePackage,
                activeActivity: capture.activeActivity,
                screenWidth: capture.screenWidth,
                screenHeight: capture.screenHeight,
                density: capture.density,
                nodeCount: capture.nodeCount,
                root: capture.root,
              },
              null,
              2
            );
      await api.exportTextFile(content, targetPath);
      addToast("success", `Exported ${format.toUpperCase()} hierarchy`);
    } catch (err) {
      addToast("error", `Export failed: ${String(err)}`);
    }
  };

  const floatingToggleCls = (active: boolean) =>
    `h-6 px-2 rounded text-[10.5px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
      active
        ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
        : "text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
    }`;

  const nodeSeqMap = useMemo(() => {
    const map = new Map<string, number>();
    allNodes.forEach((n, i) => map.set(n.id, i + 1));
    return map;
  }, [allNodes]);

  const sequentialRows = useMemo(() => {
    if (!capture) return [];
    return allNodes
      .filter((n) => !normalizedQuery || matchesQuery(n, normalizedQuery))
      .map((node) => ({
        node,
        hasChildren: node.children.length > 0,
        isMatch: normalizedQuery ? matchesQuery(node, normalizedQuery) : false,
      }));
  }, [capture, allNodes, normalizedQuery]);

  const renderTreePane = () => {
    const rowsToRender =
      hierarchyMode === "sequential" ? sequentialRows : visibleTreeRows;
    return (
    <div className="h-full flex flex-col bg-white dark:bg-[#111114] min-h-0">
      {/* Tree / Sequential Mode & Search Header */}
      <div className="shrink-0 p-2 border-b border-zinc-200 dark:border-zinc-800 space-y-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <div className="inline-flex rounded-md bg-zinc-100 dark:bg-[#18181b] p-0.5 border border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setHierarchyMode("tree")}
              className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                hierarchyMode === "tree"
                  ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              }`}
            >
              Tree View
            </button>
            <button
              type="button"
              onClick={() => setHierarchyMode("sequential")}
              className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                hierarchyMode === "sequential"
                  ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              }`}
            >
              Sequential ({allNodes.length})
            </button>
          </div>
          {hierarchyMode === "tree" && (
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={expandAll}
                className="h-6 px-1.5 rounded text-[10px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                title="Expand all nodes"
              >
                Expand All
              </button>
              <button
                type="button"
                onClick={collapseAll}
                className="h-6 px-1.5 rounded text-[10px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                title="Collapse tree"
              >
                Collapse
              </button>
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter class, @id, text, desc…"
              className="w-full h-7 pl-7 pr-6 rounded-md text-xs bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                title="Clear search"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          {normalizedQuery && (
            <span className="shrink-0 px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-[10px] font-mono">
              {matchIds.size}
            </span>
          )}
        </div>
      </div>

      {/* Tree / Sequential Rows */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto py-1 font-mono text-[11px]">
        {rowsToRender.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-zinc-400 font-sans p-4">
            {capture ? "No matching nodes" : "Capture a screen to inspect hierarchy"}
          </div>
        ) : (
          rowsToRender.map(({ node, hasChildren, isMatch }) => {
            const isSelected = node.id === selectedId;
            const isHovered = node.id === hoveredId;
            const isExpanded = normalizedQuery ? true : expandedIds.has(node.id);
            const resShort = shortResourceId(node.resourceId);
            const seqNum = nodeSeqMap.get(node.id) ?? 0;

            return (
              <div
                key={node.id}
                className={`relative flex items-center pr-2 transition-colors ${
                  isSelected
                    ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                    : isHovered
                    ? "bg-cyan-500/10"
                    : "hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                }`}
                style={{
                  paddingLeft:
                    hierarchyMode === "tree"
                      ? `${Math.min(node.depth * 14, 210) + 6}px`
                      : "8px",
                }}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() =>
                  setHoveredId((cur) => (cur === node.id ? null : cur))
                }
              >
                {hierarchyMode === "tree" && node.depth > 0 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 bottom-0 border-l border-zinc-200 dark:border-zinc-800"
                    style={{
                      left: `${Math.min((node.depth - 1) * 14, 196) + 13}px`,
                    }}
                  />
                )}

                {hierarchyMode === "tree" ? (
                  <button
                    type="button"
                    onClick={() => hasChildren && toggleExpand(node.id)}
                    className={`w-4 h-6 shrink-0 flex items-center justify-center text-zinc-400 ${
                      hasChildren
                        ? "hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                        : "opacity-0 pointer-events-none"
                    }`}
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-3 h-3" />
                    ) : (
                      <ChevronRight className="w-3 h-3" />
                    )}
                  </button>
                ) : (
                  <span className="text-[10px] text-zinc-400 w-7 shrink-0 tabular-nums">
                    #{seqNum}
                  </span>
                )}

                <button
                  ref={(el) => {
                    if (el) treeRowRefs.current.set(node.id, el);
                    else treeRowRefs.current.delete(node.id);
                  }}
                  type="button"
                  onClick={() => setSelectedId(node.id)}
                  className="flex-1 min-w-0 h-6 flex items-center gap-1.5 text-left truncate cursor-pointer"
                >
                  {hierarchyMode === "tree" ? (
                    <span className="text-[9.5px] text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0">
                      #{seqNum}
                    </span>
                  ) : (
                    <span className="px-1 rounded bg-zinc-100 dark:bg-zinc-800 text-[9.5px] text-zinc-500 tabular-nums shrink-0">
                      L{node.depth}
                    </span>
                  )}

                  <span
                    className={`font-semibold shrink-0 ${
                      isMatch
                        ? "bg-amber-400/25 text-amber-700 dark:text-amber-300 px-0.5 rounded"
                        : classColorClass(node.shortClass)
                    }`}
                  >
                    {node.shortClass}
                  </span>

                  {resShort && (
                    <span className="text-purple-600 dark:text-purple-400 truncate max-w-[140px]">
                      {resShort}
                    </span>
                  )}

                  {node.text && (
                    <span className="text-zinc-500 dark:text-zinc-400 truncate max-w-[120px]">
                      &ldquo;{node.text}&rdquo;
                    </span>
                  )}

                  {hierarchyMode === "sequential" && (
                    <span className="text-[9.5px] text-zinc-400 ml-auto tabular-nums shrink-0">
                      {node.bounds.width}×{node.bounds.height}
                    </span>
                  )}

                  {node.clickable && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0 ${
                        hierarchyMode === "tree" ? "ml-auto" : "ml-1"
                      }`}
                      title="Clickable"
                    />
                  )}
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
    );
  };

  const renderAttributesPane = () => {
    if (!selectedNode) {
      return (
        <div className="h-full flex items-center justify-center bg-white dark:bg-[#111114] text-xs text-zinc-400 p-4">
          Select a node on the screen or in the tree
        </div>
      );
    }

    const b = selectedNode.bounds;
    const boundsStr = `[${b.left},${b.top}][${b.right},${b.bottom}]`;
    const centerX = Math.round(b.left + b.width / 2);
    const centerY = Math.round(b.top + b.height / 2);

    const propsList: Array<{ label: string; value: string; mono?: boolean }> = [
      { label: "Class", value: selectedNode.className, mono: true },
      ...(selectedNode.viewHash
        ? [{ label: "View Hash", value: `@${selectedNode.viewHash}`, mono: true }]
        : []),
      ...(selectedNode.visibility
        ? [{ label: "Visibility", value: selectedNode.visibility, mono: true }]
        : []),
      ...(selectedNode.viewFlags
        ? [{ label: "View Flags", value: selectedNode.viewFlags, mono: true }]
        : []),
      { label: "Resource ID", value: selectedNode.resourceId || "—", mono: true },
      { label: "Package", value: selectedNode.packageName || "—", mono: true },
      { label: "Text", value: selectedNode.text || "—" },
      { label: "Content Desc", value: selectedNode.contentDesc || "—" },
      { label: "Bounds", value: boundsStr, mono: true },
      { label: "Size (W×H)", value: `${b.width} × ${b.height} px`, mono: true },
      { label: "Center (X,Y)", value: `(${centerX}, ${centerY})`, mono: true },
      { label: "Depth", value: String(selectedNode.depth), mono: true },
      { label: "XPath", value: selectedNode.xpath, mono: true },
    ];

    const rawProperties = selectedNode.properties ?? {};
    const propCategories = Object.keys(rawProperties).filter(
      (k) => (rawProperties[k]?.length ?? 0) > 0
    );
    const hasProperties = propCategories.length > 0;
    const activeAttrTab = hasProperties ? attrTab : "summary";
    const sortedPropCategories = [...propCategories].sort((a, b) => {
      const ia = PROPERTY_CATEGORY_ORDER.indexOf(a.toLowerCase());
      const ib = PROPERTY_CATEGORY_ORDER.indexOf(b.toLowerCase());
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    const normPropSearch = propSearch.trim().toLowerCase();
    const totalPropCount = propCategories.reduce(
      (acc, cat) => acc + (rawProperties[cat]?.length ?? 0),
      0
    );

    const togglePropGroup = (cat: string) => {
      setCollapsedPropGroups((prev) => {
        const next = new Set(prev);
        if (next.has(cat)) next.delete(cat);
        else next.add(cat);
        return next;
      });
    };

    return (
      <div className="h-full flex flex-col bg-white dark:bg-[#111114] min-h-0 overflow-y-auto">
        {/* Summary | Properties Segmented Toggle (when node has JDWP/raw properties) */}
        {hasProperties && (
          <div className="shrink-0 px-2.5 pt-2 pb-1.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
            <div className="inline-flex w-full rounded-md bg-zinc-100 dark:bg-[#18181b] p-0.5 border border-zinc-200 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setAttrTab("summary")}
                className={`flex-1 h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  activeAttrTab === "summary"
                    ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                Summary
              </button>
              <button
                type="button"
                onClick={() => setAttrTab("properties")}
                className={`flex-1 h-6 rounded text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                  activeAttrTab === "properties"
                    ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <span>Properties</span>
                <span className="text-[9.5px] font-mono text-zinc-400">
                  {totalPropCount}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Selected Node Header + Quick Actions */}
        <div className="shrink-0 p-2.5 border-b border-zinc-200 dark:border-zinc-800 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                {selectedNode.shortClass}
              </div>
              {selectedNode.resourceId && (
                <div className="text-[10px] font-mono text-purple-600 dark:text-purple-400 truncate">
                  {shortResourceId(selectedNode.resourceId)}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleTapSelectedCenter()}
              className="shrink-0 h-7 px-2.5 rounded-md text-[11px] font-medium bg-indigo-600 hover:bg-indigo-500 text-white flex items-center gap-1 shadow-xs transition-colors cursor-pointer"
              title={`Send tap at (${centerX}, ${centerY})`}
            >
              <Crosshair className="w-3 h-3" />
              <span>Tap Center</span>
            </button>
          </div>

          {/* Copy Action Buttons */}
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={() =>
                void copyValue("resId", selectedNode.resourceId, "Resource ID")
              }
              className="h-6 px-1.5 rounded text-[10px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 flex items-center justify-center gap-1 cursor-pointer"
            >
              {copiedKey === "resId" ? (
                <Check className="w-3 h-3 text-emerald-500" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>Copy ID</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void copyValue("xpath", selectedNode.xpath, "XPath")
              }
              className="h-6 px-1.5 rounded text-[10px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 flex items-center justify-center gap-1 cursor-pointer"
            >
              {copiedKey === "xpath" ? (
                <Check className="w-3 h-3 text-emerald-500" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>Copy XPath</span>
            </button>
            <button
              type="button"
              onClick={() => void copyValue("bounds", boundsStr, "Bounds")}
              className="h-6 px-1.5 rounded text-[10px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 flex items-center justify-center gap-1 cursor-pointer"
            >
              {copiedKey === "bounds" ? (
                <Check className="w-3 h-3 text-emerald-500" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>Bounds</span>
            </button>
          </div>
        </div>

        {/* Progressive-Disclosure Live JDWP Action Bar */}
        {isJdwpLive && (
          <div className="shrink-0 px-2.5 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-indigo-500/[0.04] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                <Sparkles className="w-3 h-3" />
                <span>Live JDWP</span>
              </span>
              {ddmsActionLoading && (
                <Loader2 className="w-3 h-3 animate-spin text-indigo-500" />
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                disabled={Boolean(ddmsActionLoading)}
                onClick={() => void handleDdmsProfile()}
                className="h-6 px-2 rounded text-[10px] font-medium bg-indigo-500/12 hover:bg-indigo-500/20 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                title="Profile Measure / Layout / Draw timing on this subtree"
              >
                <Activity className="w-3 h-3" />
                <span>Profile [M][L][D]</span>
              </button>
              <button
                type="button"
                disabled={Boolean(ddmsActionLoading)}
                onClick={() => void handleDdmsCaptureView()}
                className="h-6 px-2 rounded text-[10px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                title="Capture isolated view bitmap (Display View)"
              >
                <Image className="w-3 h-3" />
                <span>Display View</span>
              </button>
              <button
                type="button"
                disabled={Boolean(ddmsActionLoading)}
                onClick={() => void handleDdmsViewAction("invalidate")}
                className="h-6 px-2 rounded text-[10px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 cursor-pointer disabled:opacity-40"
                title="Call View.invalidate() on device"
              >
                Invalidate
              </button>
              <button
                type="button"
                disabled={Boolean(ddmsActionLoading)}
                onClick={() => void handleDdmsViewAction("request_layout")}
                className="h-6 px-2 rounded text-[10px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 cursor-pointer disabled:opacity-40"
                title="Call View.requestLayout() on device"
              >
                Request Layout
              </button>
              <button
                type="button"
                disabled={Boolean(ddmsActionLoading)}
                onClick={() => void handleDdmsViewAction("dump_displaylist")}
                className="h-6 px-2 rounded text-[10px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 cursor-pointer disabled:opacity-40"
                title="Dump View DisplayList to logcat"
              >
                DisplayList
              </button>
            </div>
          </div>
        )}

        {activeAttrTab === "properties" ? (
          /* Categorized PropertyViewer */
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="shrink-0 p-2 border-b border-zinc-200 dark:border-zinc-800">
              <div className="relative">
                <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={propSearch}
                  onChange={(e) => setPropSearch(e.target.value)}
                  placeholder="Filter properties…"
                  className="w-full h-7 pl-6 pr-6 rounded-md text-[11px] bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                {propSearch && (
                  <button
                    type="button"
                    onClick={() => setPropSearch("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5">
              {sortedPropCategories.map((cat) => {
                const items = (rawProperties[cat] ?? []).filter((item) => {
                  if (!normPropSearch) return true;
                  return (
                    cat.toLowerCase().includes(normPropSearch) ||
                    item.name.toLowerCase().includes(normPropSearch) ||
                    item.value.toLowerCase().includes(normPropSearch)
                  );
                });
                if (items.length === 0) return null;
                const isCollapsed = normPropSearch
                  ? false
                  : collapsedPropGroups.has(cat);

                return (
                  <div
                    key={cat}
                    className="rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => togglePropGroup(cat)}
                      className="w-full px-2 py-1.5 bg-zinc-50 dark:bg-[#18181b] hover:bg-zinc-100 dark:hover:bg-zinc-800/80 flex items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <span className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
                        {isCollapsed ? (
                          <ChevronRight className="w-3 h-3 text-zinc-400" />
                        ) : (
                          <ChevronDown className="w-3 h-3 text-zinc-400" />
                        )}
                        <span>{cat}</span>
                      </span>
                      <span className="text-[9.5px] font-mono text-zinc-400">
                        {items.length}
                      </span>
                    </button>
                    {!isCollapsed && (
                      <div className="divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
                        {items.map((item) => {
                          const key = `prop:${cat}:${item.name}`;
                          const isCopied = copiedKey === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() =>
                                void copyValue(key, item.value, item.name)
                              }
                              title="Click to copy value"
                              className="w-full grid grid-cols-[minmax(88px,42%)_1fr_auto] items-start gap-1.5 px-2 py-1 text-left text-[10.5px] hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors cursor-pointer group"
                            >
                              <span className="font-mono text-zinc-500 dark:text-zinc-400 truncate">
                                {item.name}
                              </span>
                              <span className="font-mono text-zinc-900 dark:text-zinc-100 break-all">
                                {item.value}
                              </span>
                              <span className="pt-0.5 text-zinc-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                                {isCopied ? (
                                  <Check className="w-3 h-3 text-emerald-500 opacity-100" />
                                ) : (
                                  <Copy className="w-2.5 h-2.5" />
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            {/* State Pills */}
            <div className="shrink-0 p-2.5 border-b border-zinc-200 dark:border-zinc-800">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 mb-1.5">
                State Flags
              </div>
              <div className="flex flex-wrap gap-1">
                {STATE_PILLS.map(({ key, label }) => {
                  const active = Boolean(selectedNode[key]);
                  return (
                    <span
                      key={label}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                        active
                          ? "bg-indigo-500/15 border-indigo-500/35 text-indigo-600 dark:text-indigo-300 font-medium"
                          : "bg-zinc-50 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-400 dark:text-zinc-600"
                      }`}
                    >
                      {label}
                    </span>
                  );
                })}
              </div>
            </div>

            {/* Property Table */}
            <div className="flex-1 p-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 mb-1.5">
                Attributes
              </div>
              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-hidden divide-y divide-zinc-200 dark:divide-zinc-800/80">
                {propsList.map((row) => (
                  <div
                    key={row.label}
                    className="grid grid-cols-[92px_1fr] gap-2 px-2 py-1.5 text-[11px] bg-zinc-50/50 dark:bg-[#18181b]/40"
                  >
                    <span className="text-zinc-500 dark:text-zinc-400 font-medium truncate">
                      {row.label}
                    </span>
                    <span
                      className={`text-zinc-900 dark:text-zinc-100 break-all select-text ${
                        row.mono ? "font-mono text-[10.5px]" : ""
                      }`}
                    >
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className="h-full w-full flex flex-col bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100 overflow-hidden select-none"
    >
      {/* Single-Row Calm Header (h-11 / 44px) */}
      {(() => {
        const selectedWin = activeWindows.find(
          (w) => windowOptionKey(w) === selectedWindowKey
        );
        const capMode = !capabilities
          ? "unknown"
          : capabilities.isRooted || capabilities.adbdRoot
          ? "rooted"
          : capabilities.isDebuggableBuild
          ? "debug"
          : "production";
        const capDotCls =
          capMode === "rooted"
            ? "bg-amber-500"
            : capMode === "debug"
            ? "bg-indigo-500"
            : capMode === "production"
            ? "bg-sky-500"
            : "bg-zinc-400";
        const capLabel =
          capMode === "rooted"
            ? "Rooted"
            : capMode === "debug"
            ? "Debug Build"
            : "Production (Unrooted)";
        const targetPillLabel =
          captureSource === "uiautomator"
            ? "UIAutomator"
            : selectedWin?.jdwpViewRoot
            ? `[JDWP] ${selectedWin.packageName}`
            : selectedWin
            ? `${selectedWin.packageName} · DDMS`
            : "Top Activity · DDMS";

        return (
          <div className="h-11 shrink-0 px-3 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] flex items-center justify-between gap-2">
            {/* Left Zone: Processes toggle (Tree Graph) + Capture + Unified Target Picker */}
            <div className="flex items-center gap-1.5 min-w-0">
              {workspaceMode === "ddms_graph" && (
                <button
                  type="button"
                  onClick={() => setShowProcessTree((v) => !v)}
                  className={`h-7 px-2 rounded-md text-[11px] font-medium border flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
                    showProcessTree
                      ? "bg-indigo-500/12 border-indigo-500/35 text-indigo-600 dark:text-indigo-400"
                      : "bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300"
                  }`}
                  title="Toggle DDMS Process & Window Explorer"
                >
                  <PanelLeft className="w-3.5 h-3.5" />
                  <span>Processes</span>
                </button>
              )}

              <button
                type="button"
                disabled={!serial || loading}
                onClick={() => void handleCapture()}
                className="h-7 px-3 rounded-md text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer shrink-0"
              >
                {loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>{capture ? "Refresh" : "Capture"}</span>
              </button>

              <PopoverButton
                align="left"
                widthClass="w-[320px]"
                disabled={!serial}
                title="Capture engine, target window & device capabilities"
                buttonClassName="h-7 px-2.5 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200/80 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 max-w-[210px]"
                trigger={(open) => (
                  <>
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${capDotCls}`}
                      title={capabilities ? capLabel : undefined}
                    />
                    <span className="truncate font-mono text-[10.5px]">
                      {targetPillLabel}
                    </span>
                    <ChevronDown
                      className={`w-3 h-3 text-zinc-400 shrink-0 transition-transform ${
                        open ? "rotate-180" : ""
                      }`}
                    />
                  </>
                )}
              >
                {(close) => (
                  <div className="p-2.5 space-y-3 text-[11px]">
                    {/* Capture Engine Segmented Toggle */}
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Capture Engine
                      </div>
                      <div className="grid grid-cols-2 rounded-md bg-zinc-100 dark:bg-[#18181b] p-0.5 border border-zinc-200 dark:border-zinc-800">
                        <button
                          type="button"
                          onClick={() => setCaptureSource("ddms")}
                          className={`h-6 px-2 rounded text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                            captureSource === "ddms"
                              ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                              : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                          }`}
                        >
                          <AppWindow className="w-3 h-3" />
                          <span>App Tree (DDMS)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setCaptureSource("uiautomator")}
                          className={`h-6 px-2 rounded text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                            captureSource === "uiautomator"
                              ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                              : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                          }`}
                        >
                          <Smartphone className="w-3 h-3" />
                          <span>Full Screen</span>
                        </button>
                      </div>
                      <div className="text-[10px] text-zinc-500 dark:text-zinc-400 leading-snug">
                        {captureSource === "ddms"
                          ? "Fast app View hierarchy via dumpsys or live JDWP ViewServer."
                          : "Full-screen accessibility hierarchy via uiautomator dump."}
                      </div>
                    </div>

                    {/* Target Window List (DDMS only) */}
                    {captureSource === "ddms" && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                            Target Window
                          </span>
                          <button
                            type="button"
                            disabled={!serial || windowsLoading}
                            onClick={() => void refreshActiveWindows()}
                            className="h-5 px-1.5 rounded text-[10px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          >
                            <RefreshCw
                              className={`w-2.5 h-2.5 ${
                                windowsLoading ? "animate-spin" : ""
                              }`}
                            />
                            <span>Refresh</span>
                          </button>
                        </div>
                        <div className="max-h-[160px] overflow-y-auto rounded-md border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200/70 dark:divide-zinc-800/70 bg-zinc-50/50 dark:bg-[#111114]">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedWindowKey("top");
                              close();
                              void handleCapture("top");
                            }}
                            className={`w-full px-2 py-1.5 text-left text-[10.5px] font-mono flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                              selectedWindowKey === "top"
                                ? "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 font-semibold"
                                : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                            }`}
                          >
                            <span className="truncate">Top Activity (Foreground)</span>
                            {selectedWindowKey === "top" && (
                              <Check className="w-3 h-3 shrink-0" />
                            )}
                          </button>
                          {activeWindows.map((w) => {
                            const key = windowOptionKey(w);
                            const isSel = selectedWindowKey === key;
                            return (
                              <button
                                key={key}
                                type="button"
                                onClick={() => {
                                  setSelectedWindowKey(key);
                                  close();
                                  void handleCapture(key);
                                }}
                                className={`w-full px-2 py-1.5 text-left text-[10.5px] font-mono flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                  isSel
                                    ? "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 font-semibold"
                                    : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                                }`}
                                title={formatWindowOptionLabel(w)}
                              >
                                <span className="truncate">
                                  {formatWindowOptionLabel(w)}
                                </span>
                                {isSel && <Check className="w-3 h-3 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Device Capability Footer */}
                    <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-[10.5px] font-semibold text-zinc-800 dark:text-zinc-200">
                          <ShieldCheck className="w-3.5 h-3.5 text-zinc-400" />
                          <span>{capabilities ? capLabel : "Detecting build…"}</span>
                        </span>
                        {capabilities?.buildType && (
                          <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400">
                            {capabilities.buildType}
                          </span>
                        )}
                      </div>
                      <div className="space-y-1 text-[10px] text-zinc-500 dark:text-zinc-400 leading-snug">
                        <div>
                          <span className="font-medium text-sky-600 dark:text-sky-400">Unrooted:</span>{" "}
                          dumpsys, UIAutomator, picking, tap, Snapshots &amp; Diff.
                        </div>
                        <div>
                          <span className="font-medium text-indigo-600 dark:text-indigo-400">Debuggable:</span>{" "}
                          + live JDWP [M][L][D] profiling, Display View &amp; actions.
                        </div>
                        <div>
                          <span className="font-medium text-amber-600 dark:text-amber-400">Rooted:</span>{" "}
                          + system-process inspection &amp; unrestricted shell access.
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </PopoverButton>
            </div>

            {/* Center Zone: 3-Tab Workspace Switcher */}
            <div className="inline-flex rounded-md bg-zinc-100 dark:bg-[#18181b] p-0.5 border border-zinc-200 dark:border-zinc-800 shrink-0">
              <button
                type="button"
                onClick={() => setWorkspaceMode("ddms_graph")}
                className={`h-6 px-2.5 rounded text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                  workspaceMode === "ddms_graph"
                    ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
                title="Interactive left-to-right DDMS View Tree Graph"
              >
                <GitFork className="w-3 h-3 rotate-90" />
                <span>Tree Graph</span>
              </button>
              <button
                type="button"
                onClick={() => setWorkspaceMode("screen_outline")}
                className={`h-6 px-2.5 rounded text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                  workspaceMode === "screen_outline"
                    ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
                title="3-pane Screen Canvas + Hierarchy Outline + Attributes"
              >
                <LayoutPanelLeft className="w-3 h-3" />
                <span>Screen &amp; Outline</span>
              </button>
              <button
                type="button"
                onClick={() => setWorkspaceMode("snapshots")}
                className={`h-6 px-2.5 rounded text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                  workspaceMode === "snapshots"
                    ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
                title="Saved Snapshots Library & Regression Diff"
              >
                <GitCompareArrows className="w-3 h-3" />
                <span>Snapshots{snapshots.length > 0 ? ` (${snapshots.length})` : ""}</span>
              </button>
            </div>

            {/* Right Zone (2 controls): Save Snapshot + Overflow Menu */}
            <div className="flex items-center gap-1.5 shrink-0">
              <PopoverButton
                align="right"
                widthClass="w-[260px]"
                disabled={!serial || savingSnapshot}
                title="Save current hierarchy + screenshot as a versioned snapshot"
                buttonClassName="h-7 px-2.5 rounded-md text-[11px] font-medium bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40"
                trigger={() => (
                  <>
                    {savingSnapshot ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Camera className="w-3 h-3" />
                    )}
                    <span>Save Snapshot</span>
                  </>
                )}
              >
                {(close) => (
                  <div className="p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold">
                        Save Device Snapshot
                      </span>
                      <button
                        type="button"
                        onClick={close}
                        className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={snapshotLabel}
                      onChange={(e) => setSnapshotLabel(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleSaveSnapshot(undefined, close);
                        }
                      }}
                      placeholder="Optional label (e.g. Before PR #42)"
                      autoFocus
                      className="w-full h-7 px-2 rounded-md text-[11px] bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          close();
                          setWorkspaceMode("snapshots");
                        }}
                        className="h-7 px-2 rounded-md text-[10.5px] font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                      >
                        Open Library
                      </button>
                      <button
                        type="button"
                        disabled={savingSnapshot}
                        onClick={() => void handleSaveSnapshot(undefined, close)}
                        className="h-7 px-3 rounded-md text-[11px] font-medium bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        {savingSnapshot && (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        )}
                        <span>{capture ? "Save Current" : "Capture & Save"}</span>
                      </button>
                    </div>
                  </div>
                )}
              </PopoverButton>

              <PopoverButton
                align="right"
                widthClass="w-56"
                title="Export & capture details"
                buttonClassName="h-7 w-7 rounded-md bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 flex items-center justify-center transition-colors cursor-pointer"
                trigger={() => <MoreHorizontal className="w-3.5 h-3.5" />}
              >
                {(close) => (
                  <div className="p-1.5 text-[11px] space-y-1">
                    <button
                      type="button"
                      disabled={!capture}
                      onClick={() => {
                        close();
                        void handleExport("xml");
                      }}
                      className="w-full px-2 py-1.5 rounded text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 flex items-center gap-2 cursor-pointer"
                    >
                      <Code2 className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Export XML</span>
                    </button>
                    <button
                      type="button"
                      disabled={!capture}
                      onClick={() => {
                        close();
                        void handleExport("json");
                      }}
                      className="w-full px-2 py-1.5 rounded text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 flex items-center gap-2 cursor-pointer"
                    >
                      <FileJson className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Export JSON</span>
                    </button>
                    {capture && (
                      <>
                        <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />
                        <div
                          className="px-2 py-1 text-[10px] font-mono text-zinc-500 dark:text-zinc-400 break-all"
                          title={`${capture.activePackage} / ${capture.activeActivity}`}
                        >
                          {capture.nodeCount} nodes · {capture.elapsedMs}ms
                          {capture.activePackage ? ` · ${capture.activePackage}` : ""}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </PopoverButton>
            </div>
          </div>
        );
      })()}

      {/* Workspace: Snapshots & Diff OR DDMS Tree Graph OR 3-Pane Screen + Outline */}
      {workspaceMode === "snapshots" ? (
        <SnapshotDiffView
          snapshots={snapshots}
          currentCapture={capture}
          onRefreshList={refreshSnapshots}
          onOpenSnapshot={handleOpenSnapshot}
          onDeleteSnapshot={handleDeleteSnapshot}
          onExportSnapshot={handleExportSnapshot}
        />
      ) : workspaceMode === "ddms_graph" ? (
        <div
          className={`flex-1 min-h-0 flex overflow-hidden ${
            isWide ? "flex-row" : "flex-col"
          }`}
        >
          {/* DDMS Process & Window Explorer Left Rail */}
          {showProcessTree && (
            <DdmsProcessWindowTree
              serial={serial}
              activePid={capture?.jdwpPid ?? null}
              activeViewRoot={capture?.jdwpViewRoot ?? null}
              activePackage={capture?.activePackage ?? null}
              includeScreenshot={includeScreenshot}
              onToggleIncludeScreenshot={() => setIncludeScreenshot((v) => !v)}
              onSelectJdwpWindow={(pid, viewRoot, pkg) =>
                void handleSelectJdwpWindow(pid, viewRoot, pkg)
              }
              onSelectDumpsysPackage={(pkg) =>
                void handleSelectDumpsysPackage(pkg)
              }
              onForceGc={(pid, pkg) => void handleForceGc(pid, pkg)}
              onKillPackage={(pkg) => void handleKillPackage(pkg)}
              refreshTrigger={processRefreshTick}
            />
          )}

          {/* Optional Compact Screen / Wireframe LayoutViewer Side Strip */}
          {showScreenPreview && capture && (
            <div
              className={`relative flex flex-col items-center justify-between overflow-auto bg-zinc-100/70 dark:bg-[#09090b] p-2.5 gap-2 ${
                isWide
                  ? "w-[228px] shrink-0 border-r border-zinc-200 dark:border-zinc-800"
                  : "h-[32%] shrink-0 border-b border-zinc-200 dark:border-zinc-800"
              }`}
            >
              {/* Screen vs Wireframe LayoutViewer Toggle */}
              <div className="shrink-0 w-full flex items-center justify-center">
                <div className="inline-flex rounded-md bg-zinc-200/70 dark:bg-[#18181b] p-0.5 border border-zinc-300/70 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setPreviewMode("screen")}
                    className={`h-5 px-2 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                      previewMode === "screen"
                        ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                    title="Live screenshot preview with selection overlay"
                  >
                    Screen
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode("wireframe")}
                    className={`h-5 px-2 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                      previewMode === "wireframe"
                        ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                    title="Classic monitor.bat LayoutViewer wireframe of all drawn views"
                  >
                    Wireframe
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 w-full flex items-center justify-center">
                {previewMode === "screen" && !hasScreenshot ? (
                  <div className="w-full px-3 py-5 rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 bg-white/70 dark:bg-[#111114] flex flex-col items-center justify-center text-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-500">
                      <Image className="w-4 h-4" />
                    </div>
                    <div className="text-[11px] font-medium text-zinc-700 dark:text-zinc-200 leading-snug">
                      Pure DDMS Tree (no screen overlay)
                    </div>
                    <div className="flex flex-col gap-1.5 w-full">
                      <button
                        type="button"
                        disabled={loading || !serial}
                        onClick={handleCaptureWithScreen}
                        className="h-7 px-2.5 rounded-md text-[10.5px] font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center gap-1 transition-colors cursor-pointer"
                      >
                        <Camera className="w-3 h-3" />
                        <span>Capture with Screen</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewMode("wireframe")}
                        className="h-6 px-2 rounded-md text-[10px] font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                      >
                        View Wireframe
                      </button>
                    </div>
                  </div>
                ) : previewMode === "screen" ? (
                  <div className="relative inline-block">
                    <img
                      src={`data:image/png;base64,${capture.screenshotBase64}`}
                      alt="Compact device screen preview"
                      draggable={false}
                      className="block max-w-full w-auto h-auto rounded-md shadow-md border border-zinc-300 dark:border-zinc-800 bg-black"
                      style={{
                        maxHeight: isWide ? "calc(100vh - 230px)" : "22vh",
                      }}
                    />
                    <svg
                      viewBox={`0 0 ${capture.screenWidth} ${capture.screenHeight}`}
                      preserveAspectRatio="none"
                      onMouseMove={handleSvgMouseMove}
                      onMouseLeave={handleSvgMouseLeave}
                      onClick={handleSvgClick}
                      className="absolute inset-0 w-full h-full rounded-md cursor-crosshair"
                    >
                      {hoveredNode && hoveredNode.id !== selectedId && (
                        <rect
                          x={hoveredNode.bounds.left}
                          y={hoveredNode.bounds.top}
                          width={hoveredNode.bounds.width}
                          height={hoveredNode.bounds.height}
                          fill="rgba(6, 182, 212, 0.14)"
                          stroke="#06b6d4"
                          strokeWidth={2}
                          strokeDasharray="6 4"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {selectedNode && (
                        <rect
                          x={selectedNode.bounds.left}
                          y={selectedNode.bounds.top}
                          width={selectedNode.bounds.width}
                          height={selectedNode.bounds.height}
                          fill="rgba(99, 102, 241, 0.22)"
                          stroke="#6366f1"
                          strokeWidth={2.5}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                    </svg>
                  </div>
                ) : (
                  /* Classic monitor.bat LayoutViewer Wireframe */
                  <div
                    className="relative rounded-md shadow-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#050507] overflow-hidden"
                    style={{
                      aspectRatio: `${capture.screenWidth} / ${capture.screenHeight}`,
                      height: isWide ? "min(calc(100vh - 230px), 420px)" : "22vh",
                      maxWidth: "100%",
                    }}
                  >
                    <svg
                      viewBox={`0 0 ${capture.screenWidth} ${capture.screenHeight}`}
                      preserveAspectRatio="none"
                      onMouseMove={handleSvgMouseMove}
                      onMouseLeave={handleSvgMouseLeave}
                      onClick={handleSvgClick}
                      className="block w-full h-full cursor-crosshair"
                    >
                      {allNodes
                        .filter(
                          (n) =>
                            !n.willNotDraw &&
                            n.visibility !== "GONE" &&
                            n.bounds.width > 0 &&
                            n.bounds.height > 0
                        )
                        .map((n) => (
                          <rect
                            key={n.id}
                            x={n.bounds.left}
                            y={n.bounds.top}
                            width={n.bounds.width}
                            height={n.bounds.height}
                            fill="none"
                            stroke="rgba(148, 163, 184, 0.65)"
                            strokeWidth={1}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                      {hoveredNode && hoveredNode.id !== selectedId && (
                        <rect
                          x={hoveredNode.bounds.left}
                          y={hoveredNode.bounds.top}
                          width={hoveredNode.bounds.width}
                          height={hoveredNode.bounds.height}
                          fill="rgba(6, 182, 212, 0.16)"
                          stroke="#06b6d4"
                          strokeWidth={1.75}
                          strokeDasharray="5 3"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {selectedNode && (
                        <rect
                          x={selectedNode.bounds.left}
                          y={selectedNode.bounds.top}
                          width={selectedNode.bounds.width}
                          height={selectedNode.bounds.height}
                          fill="rgba(99, 102, 241, 0.28)"
                          stroke="#6366f1"
                          strokeWidth={2.5}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                    </svg>
                  </div>
                )}
              </div>

              <div className="shrink-0 text-[9.5px] font-mono text-zinc-500 truncate max-w-full">
                {capture.activePackage || "Screen Preview"}
              </div>
            </div>
          )}

          {/* Main Center Canvas: DDMS Tree Graph */}
          <div className="flex-1 min-w-0 min-h-0 relative">
            {capture ? (
              <DdmsTreeCanvas
                root={capture.root}
                selectedId={selectedId}
                hoveredId={hoveredId}
                expandedIds={expandedIds}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                showScreenPreview={showScreenPreview}
                onToggleScreenPreview={() => setShowScreenPreview((v) => !v)}
                onSelect={selectNodeAndReveal}
                onHover={setHoveredId}
                onToggleExpand={toggleExpand}
                onExpandAll={expandAll}
                onCollapseAll={collapseAll}
              />
            ) : (
              <div className="h-full w-full flex items-center justify-center bg-zinc-100/70 dark:bg-[#09090b] p-4">
                <div className="flex flex-col items-center justify-center text-center max-w-sm gap-3 px-6 py-8 rounded-2xl bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 shadow-sm">
                  <div className="w-11 h-11 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-500">
                    {loading ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      <GitFork className="w-5 h-5 rotate-90" />
                    )}
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold">
                      {loading ? "Capturing View Hierarchy…" : "DDMS Hierarchy Viewer"}
                    </h3>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                      {error
                        ? error
                        : "Capture the live Android View tree as an interactive left-to-right DDMS node graph with pan, zoom, and minimap."}
                    </p>
                  </div>
                  {!loading && serial && (
                    <button
                      type="button"
                      onClick={() => void handleCapture()}
                      className="h-8 px-4 rounded-lg text-xs font-medium bg-indigo-500 hover:bg-indigo-600 text-white flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Capture Hierarchy</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Right Pane: Attributes Inspector */}
          <div
            className={
              isWide
                ? "w-[310px] shrink-0 min-h-0 border-l border-zinc-200 dark:border-zinc-800"
                : "h-[36%] shrink-0 min-h-0 border-t border-zinc-200 dark:border-zinc-800"
            }
          >
            {renderAttributesPane()}
          </div>
        </div>
      ) : (
      <div
        className={`flex-1 min-h-0 flex overflow-hidden ${
          isWide ? "flex-row" : "flex-col"
        }`}
      >
        {/* Pane 1: Interactive Device Screen Canvas */}
        <div
          className={`relative flex items-center justify-center overflow-auto bg-zinc-100/70 dark:bg-[#09090b] p-4 ${
            isWide
              ? "w-[38%] min-w-[280px] border-r border-zinc-200 dark:border-zinc-800"
              : "h-[46%] shrink-0 border-b border-zinc-200 dark:border-zinc-800"
          }`}
        >
          {capture ? (
            <div
              className="relative inline-block transition-transform duration-300 ease-out"
              style={{
                transform: layers3D
                  ? `perspective(1200px) rotateY(-14deg) rotateX(6deg) scale(${zoom})`
                  : `scale(${zoom})`,
                transformOrigin: "center center",
              }}
            >
              {hasScreenshot ? (
                <img
                  src={`data:image/png;base64,${capture.screenshotBase64}`}
                  alt="Device layout capture"
                  draggable={false}
                  className="block max-h-[calc(100vh-200px)] max-w-full w-auto h-auto rounded-lg shadow-xl border border-zinc-300 dark:border-zinc-800 bg-black"
                  style={{
                    maxHeight: isWide ? "calc(100vh - 170px)" : "36vh",
                  }}
                />
              ) : (
                <div
                  className="block rounded-lg shadow-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#050507]"
                  style={{
                    aspectRatio: `${Math.max(1, capture.screenWidth)} / ${Math.max(1, capture.screenHeight)}`,
                    height: isWide ? "min(calc(100vh - 170px), 640px)" : "36vh",
                    maxWidth: "100%",
                  }}
                />
              )}

              {/* Exact-Coordinate SVG Overlay */}
              <svg
                viewBox={`0 0 ${capture.screenWidth} ${capture.screenHeight}`}
                preserveAspectRatio="none"
                onMouseMove={handleSvgMouseMove}
                onMouseLeave={handleSvgMouseLeave}
                onClick={handleSvgClick}
                className="absolute inset-0 w-full h-full rounded-lg cursor-crosshair"
              >
                {/* All / Clickable Bounds */}
                {showAllBounds &&
                  overlayNodes.map((n) => {
                    const offset = layers3D ? n.depth * 1.6 : 0;
                    return (
                      <rect
                        key={n.id}
                        x={n.bounds.left + offset}
                        y={n.bounds.top - offset}
                        width={n.bounds.width}
                        height={n.bounds.height}
                        fill="none"
                        stroke={
                          n.clickable
                            ? "rgba(16, 185, 129, 0.45)"
                            : "rgba(148, 163, 184, 0.28)"
                        }
                        strokeWidth={Math.max(1.5, capture.screenWidth / 540)}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  })}

                {/* Hovered Node Highlight (Dashed Cyan) */}
                {hoveredNode && hoveredNode.id !== selectedId && (
                  <rect
                    x={
                      hoveredNode.bounds.left +
                      (layers3D ? hoveredNode.depth * 1.6 : 0)
                    }
                    y={
                      hoveredNode.bounds.top -
                      (layers3D ? hoveredNode.depth * 1.6 : 0)
                    }
                    width={hoveredNode.bounds.width}
                    height={hoveredNode.bounds.height}
                    fill="rgba(6, 182, 212, 0.12)"
                    stroke="#06b6d4"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    vectorEffect="non-scaling-stroke"
                  />
                )}

                {/* Selected Node Highlight (Bright Indigo + Dimension Callout) */}
                {selectedNode && (
                  <g>
                    <rect
                      x={
                        selectedNode.bounds.left +
                        (layers3D ? selectedNode.depth * 1.6 : 0)
                      }
                      y={
                        selectedNode.bounds.top -
                        (layers3D ? selectedNode.depth * 1.6 : 0)
                      }
                      width={selectedNode.bounds.width}
                      height={selectedNode.bounds.height}
                      fill="rgba(99, 102, 241, 0.18)"
                      stroke="#6366f1"
                      strokeWidth={2.5}
                      vectorEffect="non-scaling-stroke"
                    />
                    {/* Dimension Callout */}
                    {(() => {
                      const b = selectedNode.bounds;
                      const label = `${b.width}×${b.height} @ ${b.left},${b.top}`;
                      const fontSize = Math.max(22, capture.screenWidth * 0.024);
                      const padX = fontSize * 0.45;
                      const boxW = label.length * fontSize * 0.58 + padX * 2;
                      const boxH = fontSize * 1.45;
                      const bx = Math.min(
                        Math.max(4, b.left),
                        Math.max(4, capture.screenWidth - boxW - 4)
                      );
                      const by =
                        b.top > boxH + 8
                          ? b.top - boxH - 6
                          : Math.min(capture.screenHeight - boxH - 4, b.bottom + 6);
                      return (
                        <g>
                          <rect
                            x={bx}
                            y={by}
                            width={boxW}
                            height={boxH}
                            rx={fontSize * 0.25}
                            fill="#4f46e5"
                          />
                          <text
                            x={bx + padX}
                            y={by + fontSize * 1.05}
                            fill="#ffffff"
                            fontSize={fontSize}
                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                            fontWeight="600"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}
              </svg>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center text-center max-w-xs gap-3 px-6 py-8 rounded-2xl bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 shadow-sm">
              <div className="w-11 h-11 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-500">
                {loading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Box className="w-5 h-5" />
                )}
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">
                  {loading ? "Capturing UI Hierarchy…" : "Layout Inspector"}
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {error
                    ? error
                    : "Capture a live screenshot and full Android View hierarchy. Click to inspect or Shift+Click to cycle overlapping layers."}
                </p>
              </div>
              {!loading && serial && (
                <button
                  type="button"
                  onClick={() => void handleCapture()}
                  className="h-8 px-4 rounded-lg text-xs font-medium bg-indigo-500 hover:bg-indigo-600 text-white flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Capture Hierarchy</span>
                </button>
              )}
            </div>
          )}

          {/* Pure DDMS Tree Banner when no screenshot was captured */}
          {capture && !hasScreenshot && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-2.5 py-1 rounded-lg bg-white/92 dark:bg-[#111114]/92 backdrop-blur border border-zinc-200 dark:border-zinc-800 shadow-md text-[10.5px]">
              <span className="text-zinc-600 dark:text-zinc-300 font-medium whitespace-nowrap">
                Pure DDMS Tree (no screen overlay)
              </span>
              <button
                type="button"
                disabled={loading || !serial}
                onClick={handleCaptureWithScreen}
                className="h-5 px-2 rounded text-[10px] font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center gap-1 transition-colors cursor-pointer shrink-0"
              >
                <Camera className="w-2.5 h-2.5" />
                <span>Capture with Screen</span>
              </button>
            </div>
          )}

          {/* Contextual Floating Controls Pill (Bottom-Center) */}
          {capture && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-0.5 px-1.5 py-1 rounded-lg bg-white/92 dark:bg-[#111114]/92 backdrop-blur border border-zinc-200 dark:border-zinc-800 shadow-md">
              <button
                type="button"
                onClick={() => setShowAllBounds((v) => !v)}
                className={floatingToggleCls(showAllBounds)}
                title="Toggle all node bounds overlay"
              >
                <Eye className="w-3 h-3" />
                <span className="hidden sm:inline">All Bounds</span>
              </button>
              <button
                type="button"
                onClick={() => setClickableOnly((v) => !v)}
                className={floatingToggleCls(clickableOnly)}
                title="Filter overlay & picking to clickable nodes"
              >
                <MousePointerClick className="w-3 h-3" />
                <span className="hidden sm:inline">Clickable</span>
              </button>
              <button
                type="button"
                onClick={() => setLayers3D((v) => !v)}
                className={floatingToggleCls(layers3D)}
                title="Toggle subtle 3D layer depth perspective"
              >
                <Layers className="w-3 h-3" />
                <span className="hidden sm:inline">3D Layers</span>
              </button>

              <div className="w-px h-3.5 bg-zinc-200 dark:bg-zinc-800 mx-0.5" />

              <div className="flex items-center">
                <button
                  type="button"
                  onClick={() =>
                    setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))
                  }
                  className="h-6 w-6 rounded flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                  title="Zoom out"
                >
                  <ZoomOut className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="h-6 px-1.5 rounded text-[10px] font-mono tabular-nums text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                  title="Reset zoom to 100% (Fit)"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setZoom((z) => Math.min(2.5, +(z + 0.25).toFixed(2)))
                  }
                  className="h-6 w-6 rounded flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                  title="Zoom in"
                >
                  <ZoomIn className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Wide Mode: Side-by-Side Tree + Attribute Inspector */}
        {isWide ? (
          <>
            <div className="flex-1 min-w-[220px] border-r border-zinc-200 dark:border-zinc-800 min-h-0">
              {renderTreePane()}
            </div>
            <div className="w-[310px] shrink-0 min-h-0">
              {renderAttributesPane()}
            </div>
          </>
        ) : (
          /* Narrow Dock Mode: Tabbed Tree / Attributes */
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="shrink-0 h-8 px-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#111114] flex items-center gap-1">
              <button
                type="button"
                onClick={() => setNarrowTab("tree")}
                className={`h-6 px-2.5 rounded text-[11px] font-medium flex items-center gap-1.5 cursor-pointer ${
                  narrowTab === "tree"
                    ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                    : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                }`}
              >
                <Layers className="w-3 h-3" />
                <span>Hierarchy</span>
              </button>
              <button
                type="button"
                onClick={() => setNarrowTab("attrs")}
                className={`h-6 px-2.5 rounded text-[11px] font-medium flex items-center gap-1.5 cursor-pointer ${
                  narrowTab === "attrs"
                    ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                    : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                }`}
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>Attributes</span>
                {selectedNode && (
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" />
                )}
              </button>
            </div>
            <div className="flex-1 min-h-0">
              {narrowTab === "tree" ? renderTreePane() : renderAttributesPane()}
            </div>
          </div>
        )}
      </div>
      )}

      {/* Inline CaptureDisplay Modal (monitor.bat Display View) */}
      {captureDisplayModal && (() => {
        const { node, base64Png } = captureDisplayModal;
        const W = Math.max(1, node.bounds.width);
        const H = Math.max(1, node.bounds.height);
        const [rawPL, rawPT, rawPR, rawPB] = node.padding ?? [0, 0, 0, 0];
        const [rawML, rawMT, rawMR, rawMB] = node.margin ?? [0, 0, 0, 0];
        const mL = showExtras ? Math.max(0, rawML) : 0;
        const mT = showExtras ? Math.max(0, rawMT) : 0;
        const mR = showExtras ? Math.max(0, rawMR) : 0;
        const mB = showExtras ? Math.max(0, rawMB) : 0;
        const pL = Math.max(0, rawPL);
        const pT = Math.max(0, rawPT);
        const pR = Math.max(0, rawPR);
        const pB = Math.max(0, rawPB);
        const totalW = W + mL + mR;
        const totalH = H + mT + mB;
        const hasMargin =
          node.margin != null && (rawML > 0 || rawMT > 0 || rawMR > 0 || rawMB > 0);
        const hasPadding = pL > 0 || pT > 0 || pR > 0 || pB > 0;
        const hasBaseline = typeof node.baseline === "number" && node.baseline >= 0;

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
            onClick={() => setCaptureDisplayModal(null)}
          >
            <div
              className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="shrink-0 px-3.5 py-2.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5 truncate">
                    <Image className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <span className="truncate">{node.shortClass}</span>
                    {node.viewHash && (
                      <span className="text-[10.5px] font-mono text-zinc-400">
                        @{node.viewHash}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-zinc-500 truncate">
                    {W}×{H} px{node.resourceId ? ` · ${shortResourceId(node.resourceId)}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCaptureDisplayModal(null)}
                  className="h-7 w-7 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 flex items-center justify-center cursor-pointer shrink-0"
                  title="Close CaptureDisplay"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Controls Bar: On White / On Black + Show Extras */}
              <div className="shrink-0 px-3.5 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#141418] flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-md bg-zinc-200/70 dark:bg-[#18181b] p-0.5 border border-zinc-300/70 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setDisplayBg("white")}
                    className={`h-6 px-2.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      displayBg === "white"
                        ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    On White
                  </button>
                  <button
                    type="button"
                    onClick={() => setDisplayBg("black")}
                    className={`h-6 px-2.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      displayBg === "black"
                        ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    On Black
                  </button>
                </div>

                <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showExtras}
                    onChange={(e) => setShowExtras(e.target.checked)}
                    className="rounded border-zinc-300 dark:border-zinc-700 accent-indigo-500 cursor-pointer"
                  />
                  <span>Show Extras (Padding / Margin / Baseline)</span>
                </label>
              </div>

              {/* Isolated View Preview Stage */}
              <div
                className={`flex-1 min-h-[240px] overflow-auto flex items-center justify-center p-6 ${
                  displayBg === "white" ? "bg-white" : "bg-black"
                }`}
              >
                <svg
                  viewBox={`0 0 ${totalW} ${totalH}`}
                  className="block max-w-full max-h-[54vh] shadow-lg"
                  style={{
                    width: `min(100%, ${Math.max(160, totalW)}px)`,
                    height: "auto",
                    aspectRatio: `${totalW} / ${totalH}`,
                  }}
                >
                  {/* Margin outer rect (amber) */}
                  {showExtras && hasMargin && (
                    <rect
                      x={0}
                      y={0}
                      width={totalW}
                      height={totalH}
                      fill="rgba(245, 158, 11, 0.16)"
                      stroke="#f59e0b"
                      strokeWidth={1.5}
                      strokeDasharray="4 3"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}

                  {/* Captured View Bitmap */}
                  <image
                    href={`data:image/png;base64,${base64Png}`}
                    x={mL}
                    y={mT}
                    width={W}
                    height={H}
                    preserveAspectRatio="none"
                  />

                  {/* View Border when extras shown */}
                  {showExtras && (
                    <rect
                      x={mL}
                      y={mT}
                      width={W}
                      height={H}
                      fill="none"
                      stroke={hasMargin ? "rgba(245, 158, 11, 0.65)" : "rgba(148, 163, 184, 0.5)"}
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}

                  {/* Padding inner rect (emerald dashed) */}
                  {showExtras && hasPadding && (
                    <rect
                      x={mL + pL}
                      y={mT + pT}
                      width={Math.max(0, W - pL - pR)}
                      height={Math.max(0, H - pT - pB)}
                      fill="none"
                      stroke="#10b981"
                      strokeWidth={1.75}
                      strokeDasharray="5 3"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}

                  {/* Baseline horizontal line (rose) */}
                  {showExtras && hasBaseline && (
                    <line
                      x1={mL}
                      y1={mT + (node.baseline as number)}
                      x2={mL + W}
                      y2={mT + (node.baseline as number)}
                      stroke="#f43f5e"
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </svg>
              </div>

              {/* Extras Legend Footer */}
              <div className="shrink-0 px-3.5 py-2 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#141418] flex flex-wrap items-center gap-3 text-[10.5px] font-mono text-zinc-600 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs border border-dashed border-emerald-500 bg-emerald-500/15" />
                  Padding: [{pL}, {pT}, {pR}, {pB}]
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs border border-amber-500 bg-amber-500/20" />
                  Margin: {node.margin ? `[${rawML}, ${rawMT}, ${rawMR}, ${rawMB}]` : "none"}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-0.5 bg-rose-500" />
                  Baseline: {hasBaseline ? `${node.baseline} px` : "none"}
                </span>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Floating Hover Tooltip */}
      {tooltipNode && (
        <div
          ref={tooltipRef}
          className="fixed top-0 left-0 z-50 pointer-events-none will-change-transform px-2.5 py-1.5 rounded-lg bg-zinc-900/95 text-white border border-zinc-700 shadow-xl text-[11px] font-mono space-y-0.5 max-w-[260px]"
          style={{
            transform: `translate3d(${tooltipPosRef.current.x}px, ${tooltipPosRef.current.y}px, 0)`,
          }}
        >
          <div className="font-semibold text-cyan-300 truncate">
            {tooltipNode.shortClass}
          </div>
          {tooltipNode.resourceId && (
            <div className="text-[10px] text-purple-300 truncate">
              {shortResourceId(tooltipNode.resourceId)}
            </div>
          )}
          <div className="text-[10px] text-zinc-400">
            {tooltipNode.bounds.width}×{tooltipNode.bounds.height} @{" "}
            {tooltipNode.bounds.left},{tooltipNode.bounds.top}
          </div>
        </div>
      )}
    </div>
  );
};
