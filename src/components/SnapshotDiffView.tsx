import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Archive,
  Camera,
  Columns2,
  ExternalLink,
  Layers,
  Loader2,
  MoreHorizontal,
  PanelLeft,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { PopoverButton } from "./ui/DockPrimitives";
import type {
  LayoutBounds,
  LayoutCaptureResponse,
  LayoutNode,
  SnapshotDetail,
  SnapshotMeta,
} from "../types";

export interface SnapshotDiffViewProps {
  snapshots: SnapshotMeta[];
  currentCapture: LayoutCaptureResponse | null;
  onRefreshList: () => Promise<void>;
  onOpenSnapshot: (meta: SnapshotMeta) => Promise<void>;
  onDeleteSnapshot: (id: string) => Promise<void>;
  onExportSnapshot: (meta: SnapshotMeta) => Promise<void>;
}

type DiffKind = "added" | "removed" | "moved" | "changed";
type CompareMode = "split" | "side_by_side" | "onion";

interface DiffEntry {
  id: string;
  key: string;
  kind: DiffKind;
  shortClass: string;
  resourceId: string;
  nodeA?: LayoutNode;
  nodeB?: LayoutNode;
  dx?: number;
  dy?: number;
  dw?: number;
  dh?: number;
  changeSummary?: string;
}

interface ResolvedTarget {
  id: string;
  title: string;
  subtitle: string;
  source: string;
  capture: LayoutCaptureResponse;
}

const LIVE_CAPTURE_ID = "__live_current_capture__";

function shortPackageName(pkg: string): string {
  if (!pkg) return "Snapshot";
  const parts = pkg.split(".");
  return parts[parts.length - 1] || pkg;
}

function shortResourceId(resourceId: string): string {
  if (!resourceId) return "";
  const idx = resourceId.indexOf(":id/");
  if (idx >= 0) return `@id/${resourceId.slice(idx + 4)}`;
  return resourceId;
}

function formatUtcTimestamp(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(
    d.getUTCDate()
  )} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(
    d.getUTCSeconds()
  )} UTC`;
}

function buildNodeKeyMap(root: LayoutNode): Map<string, LayoutNode> {
  const map = new Map<string, LayoutNode>();
  const counts = new Map<string, number>();

  const visit = (node: LayoutNode) => {
    const base =
      (node.resourceId && node.resourceId.trim()) ||
      (node.xpath && node.xpath.trim()) ||
      `${node.className}@d${node.depth}#${node.index}`;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const key = seen === 0 ? base : `${base}__${seen}`;
    map.set(key, node);
    for (const child of node.children) {
      visit(child);
    }
  };

  visit(root);
  return map;
}

function formatDelta(label: string, val: number): string {
  const sign = val > 0 ? "+" : "";
  return `${label}${sign}${val}px`;
}

function computeHierarchyDiff(
  rootA: LayoutNode,
  rootB: LayoutNode
): DiffEntry[] {
  const mapA = buildNodeKeyMap(rootA);
  const mapB = buildNodeKeyMap(rootB);
  const entries: DiffEntry[] = [];

  for (const [key, nodeB] of mapB.entries()) {
    const nodeA = mapA.get(key);
    if (!nodeA) {
      entries.push({
        id: `added:${key}`,
        key,
        kind: "added",
        shortClass: nodeB.shortClass || nodeB.className,
        resourceId: nodeB.resourceId,
        nodeB,
      });
      continue;
    }

    const dx = nodeB.bounds.left - nodeA.bounds.left;
    const dy = nodeB.bounds.top - nodeA.bounds.top;
    const dw = nodeB.bounds.width - nodeA.bounds.width;
    const dh = nodeB.bounds.height - nodeA.bounds.height;

    if (dx !== 0 || dy !== 0 || dw !== 0 || dh !== 0) {
      entries.push({
        id: `moved:${key}`,
        key,
        kind: "moved",
        shortClass: nodeB.shortClass || nodeB.className,
        resourceId: nodeB.resourceId,
        nodeA,
        nodeB,
        dx,
        dy,
        dw,
        dh,
      });
    }

    const textChanged = (nodeA.text || "") !== (nodeB.text || "");
    const visA = nodeA.visibility || "";
    const visB = nodeB.visibility || "";
    const visChanged = visA !== visB;

    if (textChanged || visChanged) {
      const parts: string[] = [];
      if (textChanged) {
        parts.push(`"${nodeA.text || "∅"}" → "${nodeB.text || "∅"}"`);
      }
      if (visChanged) {
        parts.push(`vis: ${visA || "—"} → ${visB || "—"}`);
      }
      entries.push({
        id: `changed:${key}`,
        key,
        kind: "changed",
        shortClass: nodeB.shortClass || nodeB.className,
        resourceId: nodeB.resourceId,
        nodeA,
        nodeB,
        changeSummary: parts.join(" · "),
      });
    }
  }

  for (const [key, nodeA] of mapA.entries()) {
    if (!mapB.has(key)) {
      entries.push({
        id: `removed:${key}`,
        key,
        kind: "removed",
        shortClass: nodeA.shortClass || nodeA.className,
        resourceId: nodeA.resourceId,
        nodeA,
      });
    }
  }

  const order: Record<DiffKind, number> = {
    moved: 0,
    changed: 1,
    added: 2,
    removed: 3,
  };
  entries.sort((a, b) => order[a.kind] - order[b.kind]);
  return entries;
}

function renderBoundsSvgOverlay(
  selectedDiff: DiffEntry | null,
  screenW: number,
  screenH: number,
  pane: "both" | "a" | "b"
) {
  if (!selectedDiff || screenW <= 0 || screenH <= 0) return null;

  const strokeW = Math.max(2, screenW / 360);
  const drawRect = (
    bounds: LayoutBounds | undefined,
    stroke: string,
    fill: string,
    dashed?: boolean,
    tag?: string
  ) => {
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    const fontSize = Math.max(18, screenW * 0.022);
    const padX = fontSize * 0.4;
    const labelW = tag ? tag.length * fontSize * 0.6 + padX * 2 : 0;
    const labelH = fontSize * 1.35;
    const lx = Math.min(Math.max(4, bounds.left), Math.max(4, screenW - labelW - 4));
    const ly =
      bounds.top > labelH + 6
        ? bounds.top - labelH - 4
        : Math.min(screenH - labelH - 4, bounds.bottom + 4);

    return (
      <g>
        <rect
          x={bounds.left}
          y={bounds.top}
          width={bounds.width}
          height={bounds.height}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeW}
          strokeDasharray={dashed ? "8 5" : undefined}
          vectorEffect="non-scaling-stroke"
        />
        {tag && (
          <g>
            <rect
              x={lx}
              y={ly}
              width={labelW}
              height={labelH}
              rx={fontSize * 0.22}
              fill={stroke}
            />
            <text
              x={lx + padX}
              y={ly + fontSize * 1.0}
              fill="#ffffff"
              fontSize={fontSize}
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              fontWeight="700"
            >
              {tag}
            </text>
          </g>
        )}
      </g>
    );
  };

  return (
    <svg
      viewBox={`0 0 ${screenW} ${screenH}`}
      preserveAspectRatio="none"
      className="absolute inset-0 w-full h-full pointer-events-none"
    >
      {selectedDiff.kind === "added" &&
        (pane === "both" || pane === "b") &&
        drawRect(
          selectedDiff.nodeB?.bounds,
          "#10b981",
          "rgba(16, 185, 129, 0.22)",
          false,
          "+ ADDED"
        )}

      {selectedDiff.kind === "removed" &&
        (pane === "both" || pane === "a") &&
        drawRect(
          selectedDiff.nodeA?.bounds,
          "#f43f5e",
          "rgba(244, 63, 94, 0.22)",
          false,
          "- REMOVED"
        )}

      {selectedDiff.kind === "moved" && (
        <>
          {(pane === "both" || pane === "a") &&
            drawRect(
              selectedDiff.nodeA?.bounds,
              "#f59e0b",
              "rgba(245, 158, 11, 0.12)",
              true,
              "OLD (A)"
            )}
          {(pane === "both" || pane === "b") &&
            drawRect(
              selectedDiff.nodeB?.bounds,
              "#f59e0b",
              "rgba(245, 158, 11, 0.24)",
              false,
              "NEW (B)"
            )}
        </>
      )}

      {selectedDiff.kind === "changed" && (
        <>
          {(pane === "both" || pane === "a") &&
            drawRect(
              selectedDiff.nodeA?.bounds,
              "#8b5cf6",
              "rgba(139, 92, 246, 0.14)",
              pane === "both",
              pane === "a" ? "A" : undefined
            )}
          {(pane === "both" || pane === "b") &&
            drawRect(
              selectedDiff.nodeB?.bounds,
              "#8b5cf6",
              "rgba(139, 92, 246, 0.22)",
              false,
              "CHANGED"
            )}
        </>
      )}
    </svg>
  );
}

export const SnapshotDiffView: React.FC<SnapshotDiffViewProps> = ({
  snapshots,
  currentCapture,
  onRefreshList,
  onOpenSnapshot,
  onDeleteSnapshot,
  onExportSnapshot,
}) => {
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [libraryFilter, setLibraryFilter] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const [slotAId, setSlotAId] = useState<string | null>(null);
  const [slotBId, setSlotBId] = useState<string | null>(null);
  const [detailCache, setDetailCache] = useState<Record<string, SnapshotDetail>>(
    {}
  );
  const [loadingIds, setLoadingIds] = useState<Record<string, boolean>>({});
  const [loadError, setLoadError] = useState<string | null>(null);

  const [compareMode, setCompareMode] = useState<CompareMode>("split");
  const [splitPercent, setSplitPercent] = useState<number>(50);
  const [onionOpacity, setOnionOpacity] = useState<number>(50);
  const [kindFilter, setKindFilter] = useState<DiffKind | "all">("all");
  const [diffSearch, setDiffSearch] = useState("");
  const [selectedDiffId, setSelectedDiffId] = useState<string | null>(null);

  const splitStageRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef(false);

  const sortedSnapshots = useMemo(() => {
    return [...snapshots].sort((a, b) =>
      b.timestampIso.localeCompare(a.timestampIso)
    );
  }, [snapshots]);

  const filteredSnapshots = useMemo(() => {
    const q = libraryFilter.trim().toLowerCase();
    if (!q) return sortedSnapshots;
    return sortedSnapshots.filter(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        s.activePackage.toLowerCase().includes(q) ||
        s.deviceModel.toLowerCase().includes(q) ||
        s.buildDisplay.toLowerCase().includes(q) ||
        s.source.toLowerCase().includes(q)
    );
  }, [sortedSnapshots, libraryFilter]);

  // Clear deleted snapshots from A/B slots
  useEffect(() => {
    const validIds = new Set(snapshots.map((s) => s.id));
    if (slotAId && slotAId !== LIVE_CAPTURE_ID && !validIds.has(slotAId)) {
      setSlotAId(null);
    }
    if (slotBId && slotBId !== LIVE_CAPTURE_ID && !validIds.has(slotBId)) {
      setSlotBId(null);
    }
  }, [snapshots, slotAId, slotBId]);

  const ensureLoaded = useCallback(
    async (id: string) => {
      if (id === LIVE_CAPTURE_ID) return;
      if (detailCache[id]) return;
      setLoadingIds((prev) => ({ ...prev, [id]: true }));
      setLoadError(null);
      try {
        const detail = await api.loadSnapshot(id);
        setDetailCache((prev) => ({ ...prev, [id]: detail }));
      } catch (err) {
        setLoadError(`Failed to load snapshot: ${String(err)}`);
      } finally {
        setLoadingIds((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    },
    [detailCache]
  );

  const handleSetA = useCallback(
    (id: string) => {
      setSlotAId(id);
      setSelectedDiffId(null);
      void ensureLoaded(id);
    },
    [ensureLoaded]
  );

  const handleSetB = useCallback(
    (id: string) => {
      setSlotBId(id);
      setSelectedDiffId(null);
      void ensureLoaded(id);
    },
    [ensureLoaded]
  );

  const handleSwapAB = () => {
    setSlotAId(slotBId);
    setSlotBId(slotAId);
    setSelectedDiffId(null);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshList();
    } finally {
      setRefreshing(false);
    }
  };

  const resolveSlot = useCallback(
    (id: string | null): ResolvedTarget | null => {
      if (!id) return null;
      if (id === LIVE_CAPTURE_ID) {
        if (!currentCapture) return null;
        return {
          id: LIVE_CAPTURE_ID,
          title: "Live Current Capture",
          subtitle: currentCapture.activePackage || "Current screen",
          source: currentCapture.source || "dumpsys",
          capture: currentCapture,
        };
      }
      const detail = detailCache[id];
      if (!detail) return null;
      return {
        id,
        title: detail.meta.label || shortPackageName(detail.meta.activePackage),
        subtitle: `${detail.meta.deviceModel} · ${formatUtcTimestamp(
          detail.meta.timestampIso
        )}`,
        source: detail.meta.source,
        capture: detail.capture,
      };
    },
    [currentCapture, detailCache]
  );

  const targetA = useMemo(() => resolveSlot(slotAId), [resolveSlot, slotAId]);
  const targetB = useMemo(() => resolveSlot(slotBId), [resolveSlot, slotBId]);

  const isLoadingPair =
    (slotAId != null && Boolean(loadingIds[slotAId])) ||
    (slotBId != null && Boolean(loadingIds[slotBId]));

  // Structural Hierarchy Diff Engine
  const diffEntries = useMemo<DiffEntry[]>(() => {
    if (!targetA || !targetB) return [];
    return computeHierarchyDiff(targetA.capture.root, targetB.capture.root);
  }, [targetA, targetB]);

  const diffCounts = useMemo(() => {
    const counts = { added: 0, removed: 0, moved: 0, changed: 0 };
    for (const d of diffEntries) {
      counts[d.kind] += 1;
    }
    return counts;
  }, [diffEntries]);

  const filteredDiffs = useMemo(() => {
    const q = diffSearch.trim().toLowerCase();
    return diffEntries.filter((d) => {
      if (kindFilter !== "all" && d.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        d.shortClass.toLowerCase().includes(q) ||
        d.resourceId.toLowerCase().includes(q) ||
        d.key.toLowerCase().includes(q) ||
        (d.changeSummary ? d.changeSummary.toLowerCase().includes(q) : false)
      );
    });
  }, [diffEntries, kindFilter, diffSearch]);

  const selectedDiff = useMemo(
    () => diffEntries.find((d) => d.id === selectedDiffId) ?? null,
    [diffEntries, selectedDiffId]
  );

  // Pointer drag handling for Split Slider
  const updateSplitFromClientX = useCallback((clientX: number) => {
    const el = splitStageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPercent(Math.max(0, Math.min(100, Math.round(pct * 10) / 10)));
  }, []);

  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingSplitRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateSplitFromClientX(e.clientX);
  };

  const handleSplitPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSplitRef.current) return;
    updateSplitFromClientX(e.clientX);
  };

  const handleSplitPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingSplitRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const toggleKindFilter = (k: DiffKind) => {
    setKindFilter((cur) => (cur === k ? "all" : k));
  };

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-zinc-50 dark:bg-[#09090b]">
      {/* Left Column: Collapsible Snapshot Library (290px) */}
      {libraryOpen && (
      <div className="w-[290px] shrink-0 border-r border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] flex flex-col min-h-0">
        {/* Library Header */}
        <div className="shrink-0 p-2.5 border-b border-zinc-200 dark:border-zinc-800 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Camera className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
              <span className="text-xs font-semibold truncate">
                Snapshot Library
              </span>
              <span className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                {snapshots.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="h-6 w-6 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 flex items-center justify-center cursor-pointer disabled:opacity-40"
              title="Refresh saved snapshots"
            >
              <RefreshCw
                className={`w-3 h-3 ${refreshing ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={libraryFilter}
              onChange={(e) => setLibraryFilter(e.target.value)}
              placeholder="Filter label, app, device, build…"
              className="w-full h-7 pl-6 pr-6 rounded-md text-[11px] bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
            {libraryFilter && (
              <button
                type="button"
                onClick={() => setLibraryFilter("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Live Current Capture Target Card */}
        <div className="shrink-0 p-2 border-b border-zinc-200 dark:border-zinc-800 bg-indigo-500/[0.04]">
          <div className="rounded-lg border border-indigo-500/25 bg-white dark:bg-[#151519] p-2 space-y-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <span className="text-[11px] font-semibold truncate">
                  Live Current Capture
                </span>
              </div>
              {slotBId === LIVE_CAPTURE_ID && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[9.5px] font-bold">
                  B
                </span>
              )}
              {slotAId === LIVE_CAPTURE_ID && (
                <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-[9.5px] font-bold">
                  A
                </span>
              )}
            </div>
            {currentCapture ? (
              <>
                <div className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                  {currentCapture.activePackage || "Active screen"} ·{" "}
                  {currentCapture.nodeCount} nodes
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleSetB(LIVE_CAPTURE_ID)}
                    className={`flex-1 h-6 px-2 rounded text-[10px] font-medium border transition-colors cursor-pointer ${
                      slotBId === LIVE_CAPTURE_ID
                        ? "bg-emerald-500 text-white border-emerald-500"
                        : "bg-zinc-100 dark:bg-[#18181b] hover:bg-emerald-500/15 border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200"
                    }`}
                  >
                    Set B (Target)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetA(LIVE_CAPTURE_ID)}
                    className={`h-6 px-2 rounded text-[10px] font-medium border transition-colors cursor-pointer ${
                      slotAId === LIVE_CAPTURE_ID
                        ? "bg-indigo-500 text-white border-indigo-500"
                        : "bg-zinc-100 dark:bg-[#18181b] hover:bg-indigo-500/15 border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200"
                    }`}
                    title="Use live capture as Baseline (A)"
                  >
                    Set A
                  </button>
                </div>
              </>
            ) : (
              <div className="text-[10px] text-zinc-400 leading-snug">
                Capture a screen in the Inspector to diff live UI against any
                saved baseline.
              </div>
            )}
          </div>
        </div>

        {/* Saved Snapshots List */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
          {filteredSnapshots.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-1.5">
              <div className="text-xs font-medium text-zinc-500">
                {snapshots.length === 0
                  ? "No saved snapshots yet"
                  : "No matching snapshots"}
              </div>
              <div className="text-[11px] text-zinc-400 leading-relaxed">
                {snapshots.length === 0
                  ? 'Click "Save Snapshot" in the toolbar to archive a hierarchy + screenshot baseline.'
                  : "Try clearing the search filter."}
              </div>
            </div>
          ) : (
            filteredSnapshots.map((meta) => {
              const isA = slotAId === meta.id;
              const isB = slotBId === meta.id;
              const displayTitle =
                meta.label || shortPackageName(meta.activePackage);

              return (
                <div
                  key={meta.id}
                  className={`rounded-lg border p-2 space-y-1.5 transition-colors ${
                    isA || isB
                      ? "border-indigo-500/45 bg-indigo-500/[0.04] dark:bg-indigo-500/[0.06]"
                      : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-[#151519] hover:border-zinc-300 dark:hover:border-zinc-700"
                  }`}
                >
                  {/* Title + Timestamp + A/B pills + Overflow Menu */}
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <div
                        className="text-[11.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate"
                        title={`${displayTitle} (${meta.activePackage})`}
                      >
                        {displayTitle}
                      </div>
                      <div className="text-[10px] font-mono text-zinc-400 truncate">
                        {formatUtcTimestamp(meta.timestampIso)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleSetA(meta.id)}
                        className={`h-5 px-1.5 rounded text-[10px] font-semibold border transition-colors cursor-pointer ${
                          isA
                            ? "bg-indigo-500 text-white border-indigo-500"
                            : "bg-white dark:bg-[#18181b] hover:bg-indigo-500/15 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300"
                        }`}
                        title="Set as Baseline (A)"
                      >
                        A
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSetB(meta.id)}
                        className={`h-5 px-1.5 rounded text-[10px] font-semibold border transition-colors cursor-pointer ${
                          isB
                            ? "bg-emerald-500 text-white border-emerald-500"
                            : "bg-white dark:bg-[#18181b] hover:bg-emerald-500/15 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300"
                        }`}
                        title="Set as Target (B)"
                      >
                        B
                      </button>
                      <PopoverButton
                        align="right"
                        widthClass="w-40"
                        title="Snapshot actions"
                        buttonClassName="h-5 w-5 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 flex items-center justify-center cursor-pointer"
                        trigger={() => <MoreHorizontal className="w-3.5 h-3.5" />}
                      >
                        {(close) => (
                          <div className="p-1 text-[11px] space-y-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                close();
                                void onOpenSnapshot(meta);
                              }}
                              className="w-full px-2 py-1.5 rounded text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                            >
                              <ExternalLink className="w-3 h-3 text-zinc-400" />
                              <span>Open in Inspector</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                close();
                                void onExportSnapshot(meta);
                              }}
                              className="w-full px-2 py-1.5 rounded text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                            >
                              <Archive className="w-3 h-3 text-zinc-400" />
                              <span>Export .ZIP</span>
                            </button>
                            <div className="my-0.5 border-t border-zinc-200 dark:border-zinc-800" />
                            <button
                              type="button"
                              onClick={() => {
                                close();
                                void onDeleteSnapshot(meta.id);
                              }}
                              className="w-full px-2 py-1.5 rounded text-left text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 flex items-center gap-2 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
                      </PopoverButton>
                    </div>
                  </div>

                  {/* Single Muted Metadata Line */}
                  <div
                    className="text-[10px] text-zinc-500 dark:text-zinc-400 truncate"
                    title={`${meta.deviceModel || meta.serial} · Android ${meta.androidVersion || "?"} · ${meta.buildDisplay || meta.source}`}
                  >
                    {meta.deviceModel || meta.serial} · Android {meta.androidVersion || "?"} · {meta.nodeCount} nodes
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      )}

      {/* Right Workspace: Regression Diff Viewer */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {!targetA || !targetB ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full rounded-2xl bg-white dark:bg-[#111114] border border-zinc-200 dark:border-zinc-800 shadow-sm p-6 text-center space-y-4">
              <div className="w-11 h-11 mx-auto rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-500">
                {isLoadingPair ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Columns2 className="w-5 h-5" />
                )}
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">
                  {isLoadingPair
                    ? "Loading Snapshot…"
                    : "Visual & Structural Regression Diff"}
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {loadError
                    ? loadError
                    : "Pick a Baseline (A) and a Target (B) from the Snapshot Library on the left — or diff a saved baseline directly against your Live Current Capture."}
                </p>
              </div>

              {/* Slot status pills */}
              <div className="grid grid-cols-2 gap-2 text-left text-[11px]">
                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#151519] p-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-500">
                    Baseline (A)
                  </div>
                  <div className="truncate font-medium mt-0.5">
                    {targetA ? targetA.title : "Not selected"}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#151519] p-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-500">
                    Target (B)
                  </div>
                  <div className="truncate font-medium mt-0.5">
                    {targetB ? targetB.title : "Not selected"}
                  </div>
                </div>
              </div>

              {/* Quick 1-click compare helpers */}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {!libraryOpen && (
                  <button
                    type="button"
                    onClick={() => setLibraryOpen(true)}
                    className="h-7 px-3 rounded-md text-xs font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <PanelLeft className="w-3.5 h-3.5" />
                    <span>Show Snapshot Library</span>
                  </button>
                )}
                {sortedSnapshots.length >= 1 && currentCapture && (
                  <button
                    type="button"
                    onClick={() => {
                      handleSetA(sortedSnapshots[0].id);
                      handleSetB(LIVE_CAPTURE_ID);
                    }}
                    className="h-7 px-3 rounded-md text-xs font-medium bg-indigo-500 hover:bg-indigo-600 text-white shadow-xs transition-colors cursor-pointer"
                  >
                    Diff Latest Snapshot vs Live
                  </button>
                )}
                {sortedSnapshots.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      const prev = sortedSnapshots.at(1);
                      const latest = sortedSnapshots.at(0);
                      if (prev && latest) {
                        handleSetA(prev.id);
                        handleSetB(latest.id);
                      }
                    }}
                    className="h-7 px-3 rounded-md text-xs font-medium bg-zinc-100 dark:bg-[#18181b] hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
                  >
                    Diff Latest 2 Snapshots
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Diff Header Bar */}
            <div className="shrink-0 px-3 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] flex flex-wrap items-center justify-between gap-2">
              {/* Collapsible Library Toggle + A vs B Pill */}
              <div className="flex items-center gap-1.5 min-w-0 text-[11px]">
                <button
                  type="button"
                  onClick={() => setLibraryOpen((v) => !v)}
                  className={`h-6 w-6 rounded-md border flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                    libraryOpen
                      ? "bg-indigo-500/12 border-indigo-500/35 text-indigo-600 dark:text-indigo-400"
                      : "bg-zinc-100 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                  }`}
                  title={libraryOpen ? "Collapse Snapshot Library" : "Expand Snapshot Library"}
                >
                  <PanelLeft className="w-3.5 h-3.5" />
                </button>
                <div className="w-px h-4 bg-zinc-200 dark:bg-zinc-800 mx-0.5 shrink-0" />
                <span className="px-1.5 py-0.5 rounded bg-indigo-500 text-white text-[10px] font-bold shrink-0">
                  A
                </span>
                <span
                  className="font-semibold truncate max-w-[160px]"
                  title={`${targetA.title} — ${targetA.subtitle}`}
                >
                  {targetA.title}
                </span>
                <button
                  type="button"
                  onClick={handleSwapAB}
                  className="h-6 w-6 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 flex items-center justify-center cursor-pointer shrink-0"
                  title="Swap A and B"
                >
                  <ArrowLeftRight className="w-3 h-3" />
                </button>
                <span className="px-1.5 py-0.5 rounded bg-emerald-500 text-white text-[10px] font-bold shrink-0">
                  B
                </span>
                <span
                  className="font-semibold truncate max-w-[160px]"
                  title={`${targetB.title} — ${targetB.subtitle}`}
                >
                  {targetB.title}
                </span>
              </div>

              {/* Visual Comparison Mode Switcher */}
              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-md bg-zinc-100 dark:bg-[#18181b] p-0.5 border border-zinc-200 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setCompareMode("split")}
                    className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                      compareMode === "split"
                        ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>Split Slider</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompareMode("side_by_side")}
                    className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                      compareMode === "side_by_side"
                        ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    <Columns2 className="w-3 h-3" />
                    <span>Side-by-Side</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompareMode("onion")}
                    className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                      compareMode === "onion"
                        ? "bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    <Layers className="w-3 h-3" />
                    <span>Onion Skin</span>
                  </button>
                </div>

                {compareMode === "onion" && (
                  <div className="flex items-center gap-1.5 text-[10.5px] font-mono text-zinc-500">
                    <span>B Opacity</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={onionOpacity}
                      onChange={(e) => setOnionOpacity(Number(e.target.value))}
                      className="w-24 accent-indigo-500 cursor-pointer"
                    />
                    <span className="w-8 text-right">{onionOpacity}%</span>
                  </div>
                )}
              </div>
            </div>

            {/* Split Workspace: Visual Stage + Structural Diff Table */}
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
              {/* Visual Comparison Stage */}
              <div className="flex-1 min-w-0 min-h-[260px] flex items-center justify-center overflow-auto p-4 bg-zinc-100/70 dark:bg-[#09090b] border-b lg:border-b-0 lg:border-r border-zinc-200 dark:border-zinc-800">
                {compareMode === "split" && (
                  <div
                    ref={splitStageRef}
                    onPointerDown={handleSplitPointerDown}
                    onPointerMove={handleSplitPointerMove}
                    onPointerUp={handleSplitPointerUp}
                    className="relative inline-block select-none touch-none cursor-ew-resize rounded-lg overflow-hidden shadow-xl border border-zinc-300 dark:border-zinc-800 bg-black"
                  >
                    {/* Base: Target B (visible on right side of divider) */}
                    <img
                      src={`data:image/png;base64,${targetB.capture.screenshotBase64}`}
                      alt="Target B screenshot"
                      draggable={false}
                      className="block w-auto h-auto max-w-full rounded-lg"
                      style={{ maxHeight: "calc(100vh - 215px)" }}
                    />

                    {/* Clipped Overlay: Baseline A (visible on left side 0..splitPercent%) */}
                    <img
                      src={`data:image/png;base64,${targetA.capture.screenshotBase64}`}
                      alt="Baseline A screenshot"
                      draggable={false}
                      className="absolute inset-0 w-full h-full object-fill pointer-events-none"
                      style={{
                        clipPath: `inset(0 ${100 - splitPercent}% 0 0)`,
                      }}
                    />

                    {/* Selected Diff Bounds Overlay */}
                    {renderBoundsSvgOverlay(
                      selectedDiff,
                      targetB.capture.screenWidth || targetA.capture.screenWidth,
                      targetB.capture.screenHeight || targetA.capture.screenHeight,
                      "both"
                    )}

                    {/* Corner Labels */}
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-indigo-600/90 text-white text-[10px] font-bold shadow pointer-events-none">
                      A · Baseline
                    </span>
                    <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-emerald-600/90 text-white text-[10px] font-bold shadow pointer-events-none">
                      B · Target
                    </span>

                    {/* Draggable Vertical Divider */}
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,0.8)] pointer-events-none"
                      style={{ left: `${splitPercent}%` }}
                    >
                      <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-6 h-10 rounded-full bg-white dark:bg-zinc-900 border-2 border-indigo-500 shadow-lg flex items-center justify-center">
                        <ArrowLeftRight className="w-3 h-3 text-indigo-500" />
                      </div>
                    </div>
                  </div>
                )}

                {compareMode === "onion" && (
                  <div className="relative inline-block rounded-lg overflow-hidden shadow-xl border border-zinc-300 dark:border-zinc-800 bg-black">
                    <img
                      src={`data:image/png;base64,${targetA.capture.screenshotBase64}`}
                      alt="Baseline A screenshot"
                      draggable={false}
                      className="block w-auto h-auto max-w-full"
                      style={{ maxHeight: "calc(100vh - 215px)" }}
                    />
                    <img
                      src={`data:image/png;base64,${targetB.capture.screenshotBase64}`}
                      alt="Target B screenshot overlay"
                      draggable={false}
                      className="absolute inset-0 w-full h-full object-fill pointer-events-none"
                      style={{ opacity: onionOpacity / 100 }}
                    />
                    {renderBoundsSvgOverlay(
                      selectedDiff,
                      targetB.capture.screenWidth || targetA.capture.screenWidth,
                      targetB.capture.screenHeight || targetA.capture.screenHeight,
                      "both"
                    )}
                    <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/75 text-white text-[10px] font-mono pointer-events-none">
                      A (100%) + B ({onionOpacity}%)
                    </span>
                  </div>
                )}

                {compareMode === "side_by_side" && (
                  <div className="flex items-start justify-center gap-4 max-w-full">
                    {/* Screenshot A */}
                    <div className="flex flex-col items-center gap-1.5 min-w-0">
                      <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 text-[10px] font-semibold">
                        A · {targetA.title}
                      </span>
                      <div className="relative inline-block rounded-lg overflow-hidden shadow-lg border border-zinc-300 dark:border-zinc-800 bg-black">
                        <img
                          src={`data:image/png;base64,${targetA.capture.screenshotBase64}`}
                          alt="Baseline A screenshot"
                          draggable={false}
                          className="block w-auto h-auto max-w-full"
                          style={{ maxHeight: "calc(100vh - 245px)" }}
                        />
                        {renderBoundsSvgOverlay(
                          selectedDiff,
                          targetA.capture.screenWidth,
                          targetA.capture.screenHeight,
                          "a"
                        )}
                      </div>
                    </div>

                    {/* Screenshot B */}
                    <div className="flex flex-col items-center gap-1.5 min-w-0">
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-[10px] font-semibold">
                        B · {targetB.title}
                      </span>
                      <div className="relative inline-block rounded-lg overflow-hidden shadow-lg border border-zinc-300 dark:border-zinc-800 bg-black">
                        <img
                          src={`data:image/png;base64,${targetB.capture.screenshotBase64}`}
                          alt="Target B screenshot"
                          draggable={false}
                          className="block w-auto h-auto max-w-full"
                          style={{ maxHeight: "calc(100vh - 245px)" }}
                        />
                        {renderBoundsSvgOverlay(
                          selectedDiff,
                          targetB.capture.screenWidth,
                          targetB.capture.screenHeight,
                          "b"
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Structural Hierarchy Diff Panel */}
              <div className="w-full lg:w-[370px] shrink-0 flex flex-col min-h-0 bg-white dark:bg-[#111114]">
                {/* Compact Horizontal Filter Bar */}
                <div className="shrink-0 p-2.5 border-b border-zinc-200 dark:border-zinc-800 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold">
                      Structural Diff
                    </span>
                    <div className="flex items-center gap-1.5">
                      {selectedDiffId && (
                        <button
                          type="button"
                          onClick={() => setSelectedDiffId(null)}
                          className="h-5 px-1.5 rounded bg-indigo-500/12 border border-indigo-500/30 text-[10px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/20 flex items-center gap-0.5 cursor-pointer"
                          title="Clear selected diff highlight"
                        >
                          <span>Clear</span>
                          <X className="w-2.5 h-2.5" />
                        </button>
                      )}
                      <span className="text-[10px] font-mono text-zinc-400">
                        {diffEntries.length} changes
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setKindFilter("all")}
                      className={`h-6 px-2 rounded-md border text-[10px] font-mono font-medium transition-colors cursor-pointer ${
                        kindFilter === "all"
                          ? "bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 border-zinc-900 dark:border-zinc-100"
                          : "bg-zinc-100 dark:bg-[#18181b] text-zinc-600 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-200"
                      }`}
                    >
                      All {diffEntries.length}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleKindFilter("added")}
                      className={`h-6 px-1.5 rounded-md border text-[10px] font-mono font-medium transition-colors cursor-pointer ${
                        kindFilter === "added"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/45"
                          : "bg-zinc-100 dark:bg-[#18181b] text-zinc-600 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800 hover:text-emerald-600 dark:hover:text-emerald-400"
                      }`}
                    >
                      +Add {diffCounts.added}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleKindFilter("removed")}
                      className={`h-6 px-1.5 rounded-md border text-[10px] font-mono font-medium transition-colors cursor-pointer ${
                        kindFilter === "removed"
                          ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/45"
                          : "bg-zinc-100 dark:bg-[#18181b] text-zinc-600 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800 hover:text-rose-600 dark:hover:text-rose-400"
                      }`}
                    >
                      -Rem {diffCounts.removed}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleKindFilter("moved")}
                      className={`h-6 px-1.5 rounded-md border text-[10px] font-mono font-medium transition-colors cursor-pointer ${
                        kindFilter === "moved"
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/45"
                          : "bg-zinc-100 dark:bg-[#18181b] text-zinc-600 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800 hover:text-amber-600 dark:hover:text-amber-400"
                      }`}
                    >
                      ~Mov {diffCounts.moved}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleKindFilter("changed")}
                      className={`h-6 px-1.5 rounded-md border text-[10px] font-mono font-medium transition-colors cursor-pointer ${
                        kindFilter === "changed"
                          ? "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/45"
                          : "bg-zinc-100 dark:bg-[#18181b] text-zinc-600 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800 hover:text-violet-600 dark:hover:text-violet-400"
                      }`}
                    >
                      ✎Chg {diffCounts.changed}
                    </button>
                  </div>

                  {/* Diff Search Input */}
                  <div className="relative">
                    <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={diffSearch}
                      onChange={(e) => setDiffSearch(e.target.value)}
                      placeholder="Filter diff by class, @id, text…"
                      className="w-full h-7 pl-6 pr-6 rounded-md text-[11px] bg-zinc-50 dark:bg-[#18181b] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                    {diffSearch && (
                      <button
                        type="button"
                        onClick={() => setDiffSearch("")}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Diff Rows */}
                <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
                  {filteredDiffs.length === 0 ? (
                    <div className="py-12 px-4 text-center text-xs text-zinc-400">
                      {diffEntries.length === 0
                        ? "No structural hierarchy differences detected between A and B."
                        : "No diff entries match the active filter."}
                    </div>
                  ) : (
                    filteredDiffs.map((entry) => {
                      const active = entry.id === selectedDiffId;
                      const badgeCls =
                        entry.kind === "added"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : entry.kind === "removed"
                          ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                          : entry.kind === "moved"
                          ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                          : "bg-violet-500/15 text-violet-600 dark:text-violet-400";
                      const badgeText =
                        entry.kind === "added"
                          ? "+ADD"
                          : entry.kind === "removed"
                          ? "-REM"
                          : entry.kind === "moved"
                          ? "~MOV"
                          : "✎CHG";

                      const deltas: string[] = [];
                      if (entry.kind === "moved") {
                        if (entry.dx) deltas.push(formatDelta("Δx ", entry.dx));
                        if (entry.dy) deltas.push(formatDelta("Δy ", entry.dy));
                        if (entry.dw) deltas.push(formatDelta("Δw ", entry.dw));
                        if (entry.dh) deltas.push(formatDelta("Δh ", entry.dh));
                      }

                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() =>
                            setSelectedDiffId((cur) =>
                              cur === entry.id ? null : entry.id
                            )
                          }
                          className={`w-full px-2.5 py-2 text-left transition-colors cursor-pointer space-y-1 ${
                            active
                              ? "bg-indigo-500/12 dark:bg-indigo-500/15"
                              : "hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-bold shrink-0 ${badgeCls}`}
                            >
                              {badgeText}
                            </span>
                            <span className="text-[11px] font-mono font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                              {entry.shortClass}
                            </span>
                            {entry.resourceId && (
                              <span className="text-[10px] font-mono text-purple-600 dark:text-purple-400 truncate">
                                {shortResourceId(entry.resourceId)}
                              </span>
                            )}
                          </div>

                          {entry.kind === "moved" && deltas.length > 0 && (
                            <div className="text-[10px] font-mono text-amber-600 dark:text-amber-400 flex flex-wrap gap-1.5">
                              {deltas.map((d) => (
                                <span
                                  key={d}
                                  className="px-1 py-0.2 rounded bg-amber-500/10"
                                >
                                  {d}
                                </span>
                              ))}
                            </div>
                          )}

                          {entry.kind === "changed" && entry.changeSummary && (
                            <div className="text-[10px] font-mono text-violet-600 dark:text-violet-300 break-all">
                              {entry.changeSummary}
                            </div>
                          )}

                          {entry.kind === "added" && entry.nodeB && (
                            <div className="text-[10px] font-mono text-zinc-500 truncate">
                              {entry.nodeB.bounds.width}×{entry.nodeB.bounds.height} @{" "}
                              {entry.nodeB.bounds.left},{entry.nodeB.bounds.top}
                              {entry.nodeB.text ? ` · "${entry.nodeB.text}"` : ""}
                            </div>
                          )}

                          {entry.kind === "removed" && entry.nodeA && (
                            <div className="text-[10px] font-mono text-zinc-500 truncate">
                              {entry.nodeA.bounds.width}×{entry.nodeA.bounds.height} @{" "}
                              {entry.nodeA.bounds.left},{entry.nodeA.bounds.top}
                              {entry.nodeA.text ? ` · "${entry.nodeA.text}"` : ""}
                            </div>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
