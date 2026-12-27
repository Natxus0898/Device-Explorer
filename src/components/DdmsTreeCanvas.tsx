import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  Map as MapIcon,
  Maximize2,
  Minus,
  MousePointerClick,
  PanelLeft,
  Plus,
  Search,
  X,
} from "lucide-react";
import type { LayoutNode, ProfileMetrics } from "../types";

export interface DdmsTreeCanvasProps {
  root: LayoutNode;
  selectedId: string | null;
  hoveredId: string | null;
  expandedIds: Set<string>;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  showScreenPreview?: boolean;
  onToggleScreenPreview?: () => void;
  onSelect: (nodeId: string) => void;
  onHover: (nodeId: string | null) => void;
  onToggleExpand: (nodeId: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}

const CARD_W = 220;
const CARD_H = 62;
const H_GAP = 56;
const V_GAP = 14;
const CANVAS_PAD = 48;
const MIN_SCALE = 0.2;
const MAX_SCALE = 2.0;
const MINIMAP_W = 180;
const MINIMAP_H = 110;

interface PositionedNode {
  node: LayoutNode;
  x: number;
  y: number;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  isMatch: boolean;
}

interface TreeEdge {
  id: string;
  parentId: string;
  childId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface TreeLayout {
  nodes: PositionedNode[];
  edges: TreeEdge[];
  nodeMap: Map<string, PositionedNode>;
  allNodeMap: Map<string, LayoutNode>;
  parentMap: Map<string, string | null>;
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
  matchCount: number;
}

function shortResourceId(resourceId: string): string {
  if (!resourceId) return "";
  const idx = resourceId.indexOf(":id/");
  if (idx >= 0) return `@id/${resourceId.slice(idx + 4)}`;
  return resourceId;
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

function categoryAccent(shortClass: string): {
  strip: string;
  text: string;
  minimap: string;
} {
  const c = shortClass.toLowerCase();
  if (
    c.includes("layout") ||
    c.includes("recycler") ||
    c.includes("scroll") ||
    c.includes("pager") ||
    c.includes("decor") ||
    c.includes("viewgroup") ||
    c.includes("frame") ||
    c.includes("linear") ||
    c.includes("relative") ||
    c.includes("constraint") ||
    c.includes("coordinator") ||
    c.includes("drawer") ||
    c.includes("list") ||
    c.includes("grid")
  ) {
    return {
      strip: "bg-indigo-500",
      text: "text-indigo-600 dark:text-indigo-400",
      minimap: "#6366f1",
    };
  }
  if (c.includes("text") || c.includes("edit")) {
    return {
      strip: "bg-sky-500",
      text: "text-sky-600 dark:text-sky-400",
      minimap: "#0ea5e9",
    };
  }
  if (
    c.includes("button") ||
    c.includes("switch") ||
    c.includes("check") ||
    c.includes("radio") ||
    c.includes("chip") ||
    c.includes("fab")
  ) {
    return {
      strip: "bg-emerald-500",
      text: "text-emerald-600 dark:text-emerald-400",
      minimap: "#10b981",
    };
  }
  if (c.includes("image") || c.includes("icon") || c.includes("avatar")) {
    return {
      strip: "bg-amber-500",
      text: "text-amber-600 dark:text-amber-400",
      minimap: "#f59e0b",
    };
  }
  return {
    strip: "bg-zinc-400 dark:bg-zinc-500",
    text: "text-zinc-700 dark:text-zinc-300",
    minimap: "#71717a",
  };
}

function visibilityBadge(vis?: LayoutNode["visibility"]): {
  code: string;
  cls: string;
  dimmed: boolean;
  title: string;
} | null {
  if (vis === "INVISIBLE") {
    return {
      code: "I",
      cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30",
      dimmed: true,
      title: "INVISIBLE",
    };
  }
  if (vis === "GONE") {
    return {
      code: "G",
      cls: "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30",
      dimmed: true,
      title: "GONE",
    };
  }
  return null;
}

function ratingDotClass(rating: ProfileMetrics["measureRating"]): string {
  switch (rating) {
    case "green":
      return "bg-emerald-500";
    case "yellow":
      return "bg-amber-400";
    case "red":
      return "bg-rose-500";
    default:
      return "bg-zinc-300 dark:bg-zinc-600";
  }
}

function formatProfileTooltip(p: ProfileMetrics): string {
  return `Measure: ${p.measureMs.toFixed(3)} ms | Layout: ${p.layoutMs.toFixed(3)} ms | Draw: ${p.drawMs.toFixed(3)} ms`;
}

export const DdmsTreeCanvas: React.FC<DdmsTreeCanvasProps> = ({
  root,
  selectedId,
  hoveredId,
  expandedIds,
  searchQuery = "",
  onSearchChange,
  showScreenPreview,
  onToggleScreenPreview,
  onSelect,
  onHover,
  onToggleExpand,
  onExpandAll,
  onCollapseAll,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>({
    width: 800,
    height: 600,
  });
  const [transform, setTransform] = useState<{ x: number; y: number; scale: number }>({
    x: 24,
    y: 24,
    scale: 0.85,
  });
  const [isPanning, setIsPanning] = useState(false);
  const [minimapOverride, setMinimapOverride] = useState<boolean | null>(null);
  const panRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  } | null>(null);
  const minimapDragRef = useRef<boolean>(false);
  const lastFittedRootRef = useRef<LayoutNode | null>(null);

  // Observe container viewport size
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      setViewport({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setViewport({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  // Tidy horizontal left-to-right tree layout (<2ms for 500+ nodes)
  const layout = useMemo<TreeLayout>(() => {
    const parentMap = new Map<string, string | null>();
    const allNodeMap = new Map<string, LayoutNode>();
    const matchIds = new Set<string>();
    const ancestorOfMatchIds = new Set<string>();

    const buildMaps = (n: LayoutNode, pId: string | null) => {
      parentMap.set(n.id, pId);
      allNodeMap.set(n.id, n);
      if (normalizedQuery && matchesQuery(n, normalizedQuery)) {
        matchIds.add(n.id);
        let cur = pId;
        while (cur) {
          ancestorOfMatchIds.add(cur);
          cur = parentMap.get(cur) ?? null;
        }
      }
      for (let i = 0; i < n.children.length; i++) {
        buildMaps(n.children[i], n.id);
      }
    };
    buildMaps(root, null);

    const getVisibleChildren = (n: LayoutNode): LayoutNode[] => {
      if (n.children.length === 0) return [];
      if (normalizedQuery) {
        if (!matchIds.has(n.id) && !ancestorOfMatchIds.has(n.id)) return [];
        return n.children.filter(
          (c) => matchIds.has(c.id) || ancestorOfMatchIds.has(c.id)
        );
      }
      if (!expandedIds.has(n.id)) return [];
      return n.children;
    };

    // Pass 1: compute subtree heights
    const subtreeHeights = new Map<string, number>();
    const visibleChildrenMap = new Map<string, LayoutNode[]>();

    const computeHeight = (n: LayoutNode): number => {
      const vis = getVisibleChildren(n);
      visibleChildrenMap.set(n.id, vis);
      if (vis.length === 0) {
        subtreeHeights.set(n.id, CARD_H);
        return CARD_H;
      }
      let total = 0;
      for (let i = 0; i < vis.length; i++) {
        total += computeHeight(vis[i]);
        if (i > 0) total += V_GAP;
      }
      const h = Math.max(CARD_H, total);
      subtreeHeights.set(n.id, h);
      return h;
    };
    computeHeight(root);

    // Pass 2: assign (x, y) coordinates where parent y = midpoint(firstChild.y, lastChild.y)
    const nodes: PositionedNode[] = [];
    const edges: TreeEdge[] = [];
    const nodeMap = new Map<string, PositionedNode>();

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const assignPos = (n: LayoutNode, depth: number, topY: number): number => {
      const x = CANVAS_PAD + depth * (CARD_W + H_GAP);
      const vis = visibleChildrenMap.get(n.id) ?? [];
      let y: number;

      if (vis.length === 0) {
        y = topY;
      } else {
        let curY = topY;
        let firstChildY = 0;
        let lastChildY = 0;
        for (let i = 0; i < vis.length; i++) {
          const child = vis[i];
          const childH = subtreeHeights.get(child.id) ?? CARD_H;
          const childY = assignPos(child, depth + 1, curY);
          if (i === 0) firstChildY = childY;
          if (i === vis.length - 1) lastChildY = childY;
          curY += childH + V_GAP;
        }
        y = (firstChildY + lastChildY) / 2;
      }

      const positioned: PositionedNode = {
        node: n,
        x,
        y,
        depth,
        hasChildren: n.children.length > 0,
        isExpanded: normalizedQuery ? vis.length > 0 : expandedIds.has(n.id),
        isMatch: matchIds.has(n.id),
      };
      nodes.push(positioned);
      nodeMap.set(n.id, positioned);

      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + CARD_W > maxX) maxX = x + CARD_W;
      if (y + CARD_H > maxY) maxY = y + CARD_H;

      for (let i = 0; i < vis.length; i++) {
        const childPos = nodeMap.get(vis[i].id);
        if (childPos) {
          edges.push({
            id: `${n.id}->${vis[i].id}`,
            parentId: n.id,
            childId: vis[i].id,
            x1: x + CARD_W,
            y1: y + CARD_H / 2,
            x2: childPos.x,
            y2: childPos.y + CARD_H / 2,
          });
        }
      }

      return y;
    };

    assignPos(root, 0, CANVAS_PAD);

    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = CARD_W + CANVAS_PAD * 2;
      maxY = CARD_H + CANVAS_PAD * 2;
    }

    const width = Math.max(1, maxX - minX + CANVAS_PAD * 2);
    const height = Math.max(1, maxY - minY + CANVAS_PAD * 2);

    return {
      nodes,
      edges,
      nodeMap,
      allNodeMap,
      parentMap,
      bounds: {
        minX: minX - CANVAS_PAD,
        minY: minY - CANVAS_PAD,
        maxX: maxX + CANVAS_PAD,
        maxY: maxY + CANVAS_PAD,
        width,
        height,
      },
      matchCount: matchIds.size,
    };
  }, [root, expandedIds, normalizedQuery]);

  // Selected ancestor path set for edge highlighting
  const selectedAncestorSet = useMemo(() => {
    const set = new Set<string>();
    let cur = selectedId;
    while (cur) {
      set.add(cur);
      cur = layout.parentMap.get(cur) ?? null;
    }
    return set;
  }, [selectedId, layout.parentMap]);

  // Fit entire visible tree inside viewport
  const fitTree = useCallback(() => {
    const { width: vw, height: vh } = viewport;
    if (vw <= 0 || vh <= 0) return;
    const { bounds } = layout;
    const topToolbarClearance = 56;
    const availW = Math.max(100, vw - 32);
    const availH = Math.max(100, vh - topToolbarClearance - 24);
    const fitScale = Math.min(
      1.0,
      Math.max(MIN_SCALE, Math.min(availW / bounds.width, availH / bounds.height))
    );
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    setTransform({
      scale: fitScale,
      x: vw / 2 - cx * fitScale,
      y: topToolbarClearance + availH / 2 - cy * fitScale,
    });
  }, [viewport, layout]);

  // Center viewport on selected node
  const centerSelected = useCallback(() => {
    if (!selectedId) return;
    const pos = layout.nodeMap.get(selectedId);
    if (!pos) return;
    const { width: vw, height: vh } = viewport;
    setTransform((prev) => {
      const targetScale = Math.max(prev.scale, 0.75);
      return {
        scale: targetScale,
        x: vw / 2 - (pos.x + CARD_W / 2) * targetScale,
        y: vh / 2 - (pos.y + CARD_H / 2) * targetScale,
      };
    });
  }, [selectedId, layout.nodeMap, viewport]);

  // Auto-fit when a new capture root arrives (skip re-fit if only profile metrics updated)
  useEffect(() => {
    const prev = lastFittedRootRef.current;
    if (prev !== root && viewport.width > 0 && viewport.height > 0) {
      const isProfileOnlyUpdate =
        prev !== null &&
        prev.id === root.id &&
        prev.className === root.className &&
        prev.viewHash === root.viewHash &&
        prev.children.length === root.children.length &&
        Boolean(root.profile);
      lastFittedRootRef.current = root;
      if (!isProfileOnlyUpdate) {
        fitTree();
      }
    }
  }, [root, viewport.width, viewport.height, fitTree]);

  // Smooth wheel zoom toward cursor
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const zoomFactor = Math.exp(-e.deltaY * 0.0014);
      setTransform((prev) => {
        const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prev.scale * zoomFactor));
        const worldX = (mx - prev.x) / prev.scale;
        const worldY = (my - prev.y) / prev.scale;
        return {
          scale: nextScale,
          x: mx - worldX * nextScale,
          y: my - worldY * nextScale,
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const zoomByStep = useCallback(
    (delta: number) => {
      const cx = viewport.width / 2;
      const cy = viewport.height / 2;
      setTransform((prev) => {
        const nextScale = Math.min(
          MAX_SCALE,
          Math.max(MIN_SCALE, +(prev.scale + delta).toFixed(2))
        );
        const worldX = (cx - prev.x) / prev.scale;
        const worldY = (cy - prev.y) / prev.scale;
        return {
          scale: nextScale,
          x: cx - worldX * nextScale,
          y: cy - worldY * nextScale,
        };
      });
    },
    [viewport.width, viewport.height]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-tree-card]") || target.closest("[data-canvas-ui]")) {
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsPanning(true);
    panRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startX: transform.x,
      startY: transform.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = panRef.current;
    if (!p || p.pointerId !== e.pointerId) return;
    const dx = e.clientX - p.startClientX;
    const dy = e.clientY - p.startClientY;
    setTransform((prev) => ({
      ...prev,
      x: p.startX + dx,
      y: p.startY + dy,
    }));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = panRef.current;
    if (!p || p.pointerId !== e.pointerId) return;
    panRef.current = null;
    setIsPanning(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  // Minimap coordinate projection
  const minimapMetrics = useMemo(() => {
    const { bounds } = layout;
    const pad = 6;
    const innerW = MINIMAP_W - pad * 2;
    const innerH = MINIMAP_H - pad * 2;
    const s = Math.min(innerW / bounds.width, innerH / bounds.height);
    const offsetX = pad + (innerW - bounds.width * s) / 2 - bounds.minX * s;
    const offsetY = pad + (innerH - bounds.height * s) / 2 - bounds.minY * s;
    return { s, offsetX, offsetY };
  }, [layout]);

  const jumpToMinimapPoint = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const worldX = (mx - minimapMetrics.offsetX) / minimapMetrics.s;
      const worldY = (my - minimapMetrics.offsetY) / minimapMetrics.s;
      setTransform((prev) => ({
        ...prev,
        x: viewport.width / 2 - worldX * prev.scale,
        y: viewport.height / 2 - worldY * prev.scale,
      }));
    },
    [minimapMetrics, viewport.width, viewport.height]
  );

  // Viewport rectangle in minimap coordinates
  const viewWorldLeft = -transform.x / transform.scale;
  const viewWorldTop = -transform.y / transform.scale;
  const viewWorldW = viewport.width / transform.scale;
  const viewWorldH = viewport.height / transform.scale;
  const miniRectX = viewWorldLeft * minimapMetrics.s + minimapMetrics.offsetX;
  const miniRectY = viewWorldTop * minimapMetrics.s + minimapMetrics.offsetY;
  const miniRectW = viewWorldW * minimapMetrics.s;
  const miniRectH = viewWorldH * minimapMetrics.s;

  // AABB viewport culling (240px screen margin) for 60 FPS pan/zoom on 500+ node trees
  const cullMargin = 240 / Math.max(transform.scale, MIN_SCALE);
  const cullLeft = viewWorldLeft - cullMargin;
  const cullTop = viewWorldTop - cullMargin;
  const cullRight = viewWorldLeft + viewWorldW + cullMargin;
  const cullBottom = viewWorldTop + viewWorldH + cullMargin;

  const visibleNodes = useMemo(() => {
    const out: PositionedNode[] = [];
    for (let i = 0; i < layout.nodes.length; i++) {
      const item = layout.nodes[i];
      if (
        item.x + CARD_W >= cullLeft &&
        item.x <= cullRight &&
        item.y + CARD_H >= cullTop &&
        item.y <= cullBottom
      ) {
        out.push(item);
      }
    }
    return out;
  }, [layout.nodes, cullLeft, cullTop, cullRight, cullBottom]);

  // Split visible edges so highlighted ancestor path renders above normal edges
  const { normalEdges, activeEdges } = useMemo(() => {
    const normal: TreeEdge[] = [];
    const active: TreeEdge[] = [];
    for (let i = 0; i < layout.edges.length; i++) {
      const edge = layout.edges[i];
      const eMinX = edge.x1 < edge.x2 ? edge.x1 : edge.x2;
      const eMaxX = edge.x1 > edge.x2 ? edge.x1 : edge.x2;
      const eMinY = edge.y1 < edge.y2 ? edge.y1 : edge.y2;
      const eMaxY = edge.y1 > edge.y2 ? edge.y1 : edge.y2;
      if (eMaxX < cullLeft || eMinX > cullRight || eMaxY < cullTop || eMinY > cullBottom) {
        continue;
      }
      if (selectedAncestorSet.has(edge.childId)) {
        active.push(edge);
      } else {
        normal.push(edge);
      }
    }
    return { normalEdges: normal, activeEdges: active };
  }, [layout.edges, selectedAncestorSet, cullLeft, cullTop, cullRight, cullBottom]);

  const svgWidth = Math.max(layout.bounds.maxX + 100, 1200);
  const svgHeight = Math.max(layout.bounds.maxY + 100, 800);
  const showMinimap = minimapOverride ?? visibleNodes.length >= 12;

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={`relative w-full h-full overflow-hidden bg-zinc-100/80 dark:bg-[#09090b] select-none ${
        isPanning ? "cursor-grabbing" : "cursor-grab"
      }`}
      style={{
        backgroundImage:
          "radial-gradient(circle, rgba(161, 161, 170, 0.24) 1px, transparent 1px)",
        backgroundSize: `${Math.max(12, 22 * transform.scale)}px ${Math.max(
          12,
          22 * transform.scale
        )}px`,
        backgroundPosition: `${transform.x}px ${transform.y}px`,
      }}
    >
      {/* Top Floating Canvas Toolbar */}
      <div
        data-canvas-ui="true"
        className="absolute top-2.5 left-2.5 right-2.5 z-20 flex items-center justify-between gap-2 pointer-events-none"
      >
        <div className="pointer-events-auto flex items-center gap-0.5 px-1.5 py-1 rounded-lg bg-white/92 dark:bg-[#111114]/92 backdrop-blur border border-zinc-200 dark:border-zinc-800 shadow-sm">
          {onSearchChange && (
            <>
              <div className="relative w-[150px] sm:w-[175px]">
                <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder="Filter nodes…"
                  className="w-full h-6 pl-6 pr-5 rounded text-[11px] bg-zinc-100/80 dark:bg-[#18181b] border border-transparent focus:border-indigo-500/50 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => onSearchChange("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                    title="Clear filter"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              <div className="w-px h-3.5 bg-zinc-200 dark:bg-zinc-800 mx-1" />
            </>
          )}

          <button
            type="button"
            onClick={fitTree}
            className="h-6 w-6 rounded flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer transition-colors"
            title="Fit entire visible tree to canvas"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!selectedId || !layout.nodeMap.has(selectedId)}
            onClick={centerSelected}
            className="h-6 w-6 rounded flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer transition-colors"
            title="Center canvas on selected view"
          >
            <Crosshair className="w-3.5 h-3.5 text-indigo-500" />
          </button>

          <div className="w-px h-3.5 bg-zinc-200 dark:bg-zinc-800 mx-0.5" />

          <div className="flex items-center">
            <button
              type="button"
              onClick={() => zoomByStep(-0.15)}
              className="h-6 w-6 rounded flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              title="Zoom out"
            >
              <Minus className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() =>
                setTransform((prev) => ({ ...prev, scale: 1 }))
              }
              className="h-6 px-1.5 rounded text-[10.5px] font-mono tabular-nums text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              title="Reset zoom to 100%"
            >
              {Math.round(transform.scale * 100)}%
            </button>
            <button
              type="button"
              onClick={() => zoomByStep(0.15)}
              className="h-6 w-6 rounded flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              title="Zoom in"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          <div className="w-px h-3.5 bg-zinc-200 dark:bg-zinc-800 mx-0.5" />

          <button
            type="button"
            onClick={onExpandAll}
            className="h-6 w-6 rounded flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer transition-colors"
            title="Expand all branches"
          >
            <ChevronsUpDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onCollapseAll}
            className="h-6 w-6 rounded flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer transition-colors"
            title="Collapse tree to root"
          >
            <ChevronsDownUp className="w-3.5 h-3.5" />
          </button>

          {onToggleScreenPreview && (
            <>
              <div className="w-px h-3.5 bg-zinc-200 dark:bg-zinc-800 mx-0.5" />
              <button
                type="button"
                onClick={onToggleScreenPreview}
                className={`h-6 w-6 rounded flex items-center justify-center cursor-pointer transition-colors ${
                  showScreenPreview
                    ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                    : "text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                }`}
                title={showScreenPreview ? "Hide Screen Preview strip" : "Show Screen Preview strip"}
              >
                <PanelLeft className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setMinimapOverride(!showMinimap)}
            className={`h-6 w-6 rounded flex items-center justify-center cursor-pointer transition-colors ${
              showMinimap
                ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                : "text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            }`}
            title={showMinimap ? "Hide Minimap" : "Show Minimap"}
          >
            <MapIcon className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5">
          {normalizedQuery && (
            <span className="px-2 py-1 rounded-md bg-amber-500/15 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-[10.5px] font-mono">
              {layout.matchCount} match{layout.matchCount === 1 ? "" : "es"}
            </span>
          )}
          <span className="px-2 py-1 rounded-md bg-white/90 dark:bg-[#111114]/90 backdrop-blur border border-zinc-200 dark:border-zinc-800 text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400 shadow-xs">
            {layout.nodes.length} visible
          </span>
        </div>
      </div>

      {/* Transformed World Layer */}
      <div
        className="absolute top-0 left-0 origin-top-left will-change-transform"
        style={{
          transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
        }}
      >
        {/* SVG Cubic Bezier Edges */}
        <svg
          width={svgWidth}
          height={svgHeight}
          className="absolute top-0 left-0 pointer-events-none overflow-visible"
        >
          <g fill="none" strokeLinecap="round">
            {normalEdges.map((e) => {
              const mx = (e.x1 + e.x2) / 2;
              return (
                <path
                  key={e.id}
                  d={`M ${e.x1} ${e.y1} C ${mx} ${e.y1}, ${mx} ${e.y2}, ${e.x2} ${e.y2}`}
                  stroke="rgba(161, 161, 170, 0.45)"
                  strokeWidth={1.5}
                />
              );
            })}
            {activeEdges.map((e) => {
              const mx = (e.x1 + e.x2) / 2;
              return (
                <path
                  key={e.id}
                  d={`M ${e.x1} ${e.y1} C ${mx} ${e.y1}, ${mx} ${e.y2}, ${e.x2} ${e.y2}`}
                  stroke="#6366f1"
                  strokeWidth={2.5}
                />
              );
            })}
          </g>
        </svg>

        {/* Positioned DDMS View Cards (Viewport Culled) */}
        {visibleNodes.map((item) => {
          const { node, x, y, hasChildren, isExpanded, isMatch } = item;
          const isSelected = node.id === selectedId;
          const isHovered = node.id === hoveredId;
          const onAncestorPath = selectedAncestorSet.has(node.id);
          const accent = categoryAccent(node.shortClass);
          const vis = visibilityBadge(node.visibility);
          const resShort = shortResourceId(node.resourceId);
          const secondaryText = resShort
            ? resShort
            : node.text
            ? `"${node.text}"`
            : node.contentDesc
            ? node.contentDesc
            : "";

          return (
            <div
              key={node.id}
              data-tree-card="true"
              onClick={(e) => {
                e.stopPropagation();
                onSelect(node.id);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (hasChildren) onToggleExpand(node.id);
              }}
              onMouseEnter={() => onHover(node.id)}
              onMouseLeave={() => onHover(null)}
              style={{
                transform: `translate3d(${x}px, ${y}px, 0)`,
                width: CARD_W,
                height: CARD_H,
              }}
              className={`absolute top-0 left-0 rounded-lg border transition-shadow cursor-pointer flex overflow-visible ${
                vis?.dimmed ? "opacity-60 border-dashed" : ""
              } ${
                isSelected
                  ? "bg-white dark:bg-[#171721] border-indigo-500 ring-2 ring-indigo-500/70 shadow-lg shadow-indigo-500/15 z-10"
                  : isMatch
                  ? "bg-amber-50 dark:bg-[#1f1a10] border-amber-400 ring-1 ring-amber-400/70 shadow-sm"
                  : isHovered
                  ? "bg-white dark:bg-[#18181d] border-cyan-400 dark:border-cyan-500 shadow-md"
                  : onAncestorPath
                  ? "bg-white dark:bg-[#14141b] border-indigo-400/60 dark:border-indigo-500/50 shadow-xs"
                  : "bg-white dark:bg-[#131317] border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 shadow-xs"
              }`}
            >
              {/* Left Category Accent Strip */}
              <div
                className={`w-1.5 shrink-0 rounded-l-[7px] ${accent.strip}`}
              />

              {/* Card Body */}
              <div className="flex-1 min-w-0 px-2 py-1 flex flex-col justify-between">
                {/* Row 1: shortClass + @viewHash (if present) + INVISIBLE/GONE badge only */}
                <div className="flex items-center gap-1 min-w-0">
                  <span
                    className={`text-[11px] font-semibold truncate ${accent.text}`}
                    title={node.className}
                  >
                    {node.shortClass}
                  </span>
                  {node.viewHash && (
                    <span
                      className="text-[9px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0"
                      title={`View hash @${node.viewHash}`}
                    >
                      @{node.viewHash}
                    </span>
                  )}
                  {vis && (
                    <span
                      className={`ml-auto px-1 py-px rounded text-[8.5px] font-mono font-semibold border shrink-0 leading-tight ${vis.cls}`}
                      title={`Visibility: ${vis.title}`}
                    >
                      {vis.code}
                    </span>
                  )}
                </div>

                {/* Row 2: @id/... or text snippet + compact subtree count badge */}
                <div className="min-w-0 h-3.5 flex items-center justify-between gap-1.5">
                  {secondaryText ? (
                    <span
                      className={`text-[9.5px] truncate ${
                        resShort
                          ? "font-mono text-purple-600 dark:text-purple-400"
                          : "text-zinc-600 dark:text-zinc-400"
                      }`}
                      title={secondaryText}
                    >
                      {secondaryText}
                    </span>
                  ) : (
                    <span />
                  )}
                  {typeof node.viewCount === "number" && node.viewCount > 1 && (
                    <span
                      className="shrink-0 px-1 py-px rounded bg-zinc-100 dark:bg-zinc-800/90 text-[8.5px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums"
                      title={`Subtree contains ${node.viewCount} views`}
                    >
                      {node.viewCount}
                    </span>
                  )}
                </div>

                {/* Row 3: W×H + #index on left; micro clickable icon + 3-dot [M][L][D] profile pill on right */}
                <div className="flex items-center justify-between gap-1 text-[9px] font-mono text-zinc-500 dark:text-zinc-400">
                  <div className="flex items-center gap-1.5 min-w-0 truncate">
                    <span className="tabular-nums truncate">
                      {node.bounds.width}×{node.bounds.height}
                    </span>
                    <span
                      className="text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0"
                      title={`Child index #${node.index} · Depth L${node.depth}`}
                    >
                      #{node.index}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {node.clickable && (
                      <span title="Clickable" className="inline-flex items-center text-emerald-500">
                        <MousePointerClick className="w-2.5 h-2.5" />
                      </span>
                    )}
                    {node.profile && (
                      <span
                        className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-zinc-100/90 dark:bg-zinc-800/80 border border-zinc-200/80 dark:border-zinc-700/70"
                        title={formatProfileTooltip(node.profile)}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${ratingDotClass(
                            node.profile.measureRating
                          )}`}
                        />
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${ratingDotClass(
                            node.profile.layoutRating
                          )}`}
                        />
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${ratingDotClass(
                            node.profile.drawRating
                          )}`}
                        />
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Right-Edge Collapse/Expand Port Button */}
              {hasChildren && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleExpand(node.id);
                  }}
                  title={
                    isExpanded
                      ? `Collapse ${node.children.length} children`
                      : `Expand ${node.children.length} children`
                  }
                  className={`absolute -right-3.5 top-1/2 -translate-y-1/2 h-5 min-w-[24px] px-1 rounded-full text-[9.5px] font-mono font-semibold border shadow-xs flex items-center justify-center cursor-pointer transition-colors ${
                    isExpanded
                      ? "bg-white dark:bg-[#1c1c22] border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500 hover:text-indigo-500"
                      : "bg-indigo-500 border-indigo-600 text-white hover:bg-indigo-600"
                  }`}
                >
                  {isExpanded ? `-${node.children.length}` : `+${node.children.length}`}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Bottom-Left Selected Node Profiling Strip (shown only when profile metrics exist) */}
      {(() => {
        const sel = selectedId ? layout.allNodeMap.get(selectedId) ?? null : null;
        const p = sel?.profile;
        if (!sel || !p) return null;
        return (
          <div
            data-canvas-ui="true"
            className="absolute bottom-2.5 left-2.5 z-20 pointer-events-auto flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/95 dark:bg-[#111114]/95 backdrop-blur border border-indigo-500/35 shadow-md text-[10.5px] font-mono text-zinc-700 dark:text-zinc-200 max-w-[calc(100%-210px)]"
          >
            <span className="font-semibold text-indigo-600 dark:text-indigo-400">
              {sel.shortClass}
            </span>
            <span className="text-zinc-300 dark:text-zinc-700">·</span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <span
                className={`w-2 h-2 rounded-full ${ratingDotClass(
                  p.measureRating
                )}`}
              />
              <span>M: {p.measureMs.toFixed(3)}ms</span>
            </span>
            <span className="text-zinc-300 dark:text-zinc-700">·</span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <span
                className={`w-2 h-2 rounded-full ${ratingDotClass(
                  p.layoutRating
                )}`}
              />
              <span>L: {p.layoutMs.toFixed(3)}ms</span>
            </span>
            <span className="text-zinc-300 dark:text-zinc-700">·</span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <span
                className={`w-2 h-2 rounded-full ${ratingDotClass(
                  p.drawRating
                )}`}
              />
              <span>D: {p.drawMs.toFixed(3)}ms</span>
            </span>
          </div>
        );
      })()}

      {/* Bottom-Right Floating Tree Overview Minimap (180x110px, toggleable) */}
      {showMinimap && (
      <div
        data-canvas-ui="true"
        className="absolute bottom-2.5 right-2.5 z-20 rounded-lg bg-white/92 dark:bg-[#111114]/92 backdrop-blur border border-zinc-200 dark:border-zinc-800 shadow-md overflow-hidden"
        style={{ width: MINIMAP_W, height: MINIMAP_H }}
        title="Tree Overview Minimap — click or drag to navigate"
      >
        <svg
          width={MINIMAP_W}
          height={MINIMAP_H}
          onMouseDown={(e) => {
            e.stopPropagation();
            minimapDragRef.current = true;
            jumpToMinimapPoint(e);
          }}
          onMouseMove={(e) => {
            if (!minimapDragRef.current) return;
            e.stopPropagation();
            jumpToMinimapPoint(e);
          }}
          onMouseUp={() => {
            minimapDragRef.current = false;
          }}
          onMouseLeave={() => {
            minimapDragRef.current = false;
          }}
          className="block w-full h-full cursor-crosshair"
        >
          {/* Silhouetted nodes */}
          {layout.nodes.map((item) => {
            const rx = item.x * minimapMetrics.s + minimapMetrics.offsetX;
            const ry = item.y * minimapMetrics.s + minimapMetrics.offsetY;
            const rw = Math.max(2, CARD_W * minimapMetrics.s);
            const rh = Math.max(1.5, CARD_H * minimapMetrics.s);
            const isSelected = item.node.id === selectedId;
            const fill = isSelected
              ? "#6366f1"
              : item.isMatch
              ? "#f59e0b"
              : selectedAncestorSet.has(item.node.id)
              ? "#818cf8"
              : categoryAccent(item.node.shortClass).minimap;
            return (
              <rect
                key={item.node.id}
                x={rx}
                y={ry}
                width={rw}
                height={rh}
                rx={1}
                fill={fill}
                fillOpacity={isSelected ? 1 : 0.65}
              />
            );
          })}

          {/* Viewport Rectangle */}
          <rect
            x={miniRectX}
            y={miniRectY}
            width={Math.max(8, miniRectW)}
            height={Math.max(6, miniRectH)}
            fill="rgba(99, 102, 241, 0.10)"
            stroke="#6366f1"
            strokeWidth={1.25}
            rx={2}
          />
        </svg>
      </div>
      )}
    </div>
  );
};
