import type { FileEntry } from "../types";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return i === 0 ? `${bytes} B` : `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[i]}`;
}

export function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return "";
  return `${formatBytes(bps)}/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)}s left`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return `${m}m ${s}s left`;
}

export function formatDate(unixSeconds: number): string {
  if (!unixSeconds || unixSeconds <= 0) return "—";
  const d = new Date(unixSeconds * 1000);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${mo}-${day} ${h}:${mi}`;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

export function sortEntries(
  entries: FileEntry[],
  sortKey: "name" | "type" | "size" | "permissions" | "modified",
  sortDir: "asc" | "desc"
): FileEntry[] {
  const mult = sortDir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (sortKey !== "type" && a.isDir !== b.isDir) {
      return a.isDir ? -1 : 1;
    }
    switch (sortKey) {
      case "name":
        return naturalCompare(a.name, b.name) * mult;
      case "type": {
        const ta = a.isDir ? "0" : getExt(a.name) || "z";
        const tb = b.isDir ? "0" : getExt(b.name) || "z";
        const c = ta.localeCompare(tb);
        return (c !== 0 ? c : naturalCompare(a.name, b.name)) * mult;
      }
      case "size":
        return (a.size - b.size || naturalCompare(a.name, b.name)) * mult;
      case "permissions":
        return (a.permissions.localeCompare(b.permissions) || naturalCompare(a.name, b.name)) * mult;
      case "modified":
        return (a.modified - b.modified || naturalCompare(a.name, b.name)) * mult;
      default:
        return 0;
    }
  });
}

export function getExt(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1).toLowerCase();
}

export function joinPosix(base: string, name: string): string {
  const cleanBase = base.endsWith("/") && base !== "/" ? base.slice(0, -1) : base;
  const cleanName = name.startsWith("/") ? name.slice(1) : name;
  return cleanBase === "/" ? `/${cleanName}` : `${cleanBase}/${cleanName}`;
}

export function parentPosix(path: string): string {
  if (!path || path === "/") return "/";
  const clean = path.endsWith("/") ? path.slice(0, -1) : path;
  const idx = clean.lastIndexOf("/");
  if (idx <= 0) return "/";
  return clean.slice(0, idx);
}

export function baseNamePosix(path: string): string {
  if (!path || path === "/") return "/";
  const clean = path.endsWith("/") ? path.slice(0, -1) : path;
  const idx = clean.lastIndexOf("/");
  return idx < 0 ? clean : clean.slice(idx + 1);
}

export function makeCopyName(name: string, existingNames: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const hasExt = dot > 0;
  const stem = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : "";
  let candidate = `${stem} (copy)${ext}`;
  let n = 2;
  while (existingNames.has(candidate)) {
    candidate = `${stem} (copy ${n})${ext}`;
    n++;
  }
  return candidate;
}
