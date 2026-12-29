export interface DeviceInfo {
  serial: string;
  state: string;
  model: string;
  product: string;
  device: string;
  transportId: string;
  isWifi: boolean;
  physicalSerial: string;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  symlinkTarget?: string | null;
  size: number;
  mode: number;
  permissions: string;
  modified: number;
}

export interface ListDirResponse {
  path: string;
  entries: FileEntry[];
  elapsedMs: number;
  usedRoot: boolean;
}

export interface ConflictItem {
  localPath: string;
  remotePath: string;
  name: string;
  isDir: boolean;
  localSize: number;
  localModified: number;
  remoteSize: number;
  remoteModified: number;
}

export type ConflictAction = "overwrite" | "rename" | "skip";

export interface UploadPlanItem {
  localPath: string;
  remotePath: string;
  action: ConflictAction;
}

export interface TaskProgressEvent {
  taskId: string;
  label: string;
  status: "running" | "completed" | "error" | "cancelled";
  bytesDone: number;
  bytesTotal: number;
  itemsDone: number;
  itemsTotal: number;
  currentItem: string;
  speedBps: number;
  etaSeconds: number | null;
  error?: string | null;
}

export interface SearchHitEvent {
  searchId: string;
  path: string;
  name: string;
  isDir: boolean;
  done: boolean;
  error?: string | null;
}

export interface LintHit {
  path: string;
  issueType: "world_writable_file" | "world_writable_dir" | "suid_binary";
  permissions: string;
}

export interface StoragePartition {
  mount: string;
  filesystem: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usePercent: number;
}

export interface DashboardInfo {
  model: string;
  device: string;
  serial: string;
  androidVersion: string;
  apiLevel: string;
  abi: string;
  securityPatch: string;
  batteryLevel: number;
  batteryStatus: string;
  batteryTempC: number;
  batteryHealth: string;
  batteryTech: string;
  ramTotalBytes: number;
  ramUsedBytes: number;
  ramAvailableBytes: number;
  storage: StoragePartition[];
  elapsedMs: number;
}

export interface FilePreviewResponse {
  kind: "text" | "image" | "binary";
  mime: string;
  content: string;
  size: number;
  truncated: boolean;
}

export interface BookmarkItem {
  id: string;
  name: string;
  path: string;
  note: string;
  folderId: string | null;
}

export interface BookmarkFolder {
  id: string;
  name: string;
  parentId: string | null;
}

export interface BookmarkScope {
  folders: BookmarkFolder[];
  items: BookmarkItem[];
}

export interface BookmarkData {
  version: number;
  common: BookmarkScope;
  devices: Record<string, BookmarkScope>;
}

export interface AppSettings {
  theme: "dark" | "light";
  showHidden: boolean;
  defaultPath: string;
}

export interface ClipboardState {
  mode: "copy" | "cut";
  sourceSerial: string;
  sourceDir: string;
  items: FileEntry[];
}

export interface TabState {
  id: string;
  path: string;
  history: string[];
  historyIndex: number;
  entries: FileEntry[];
  loading: boolean;
  error: string | null;
  elapsedMs: number | null;
  filter: string;
  selectedPaths: string[];
  lastClickedPath: string | null;
  highlightPath: string | null;
  sortKey: "name" | "type" | "size" | "permissions" | "modified";
  sortDir: "asc" | "desc";
}

export interface PanelState {
  id: string;
  serial: string;
  useRoot: boolean;
  sidebarOpen: boolean;
  tabs: TabState[];
  activeTabId: string;
}

export interface ShellCommandResult {
  stdout: string;
  exitCode: number;
  elapsedMs: number;
}

export interface LogcatBatchEvent {
  streamId: string;
  lines: string[];
  done: boolean;
  error?: string | null;
}

export interface PackageInfo {
  packageName: string;
  apkPath: string;
  isSystem: boolean;
  isDisabled: boolean;
}

export interface PackageDetails {
  packageName: string;
  versionName: string;
  versionCode: string;
  uid: string;
  apkPath: string;
  dataDir: string;
  targetSdk: string;
  minSdk: string;
  installer: string;
}

export interface ScreenshotResponse {
  base64Png: string;
  sizeBytes: number;
  elapsedMs: number;
}

export interface DisplayInfo {
  width: number;
  height: number;
  density: number;
  rotation: number;
}

export interface MirrorFrameEvent {
  streamId: string;
  /** "h264" (Annex-B NAL unit chunk) or "png" (fallback full frame) */
  codec: "h264" | "png";
  /** Base64-encoded frame/chunk payload */
  data: string;
  width: number;
  height: number;
  isKeyFrame: boolean;
  timestampMs: number;
  done: boolean;
  error?: string | null;
}

export interface LayoutBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ViewPropertyItem {
  name: string;
  value: string;
}

export interface ProfileMetrics {
  measureMs: number;
  layoutMs: number;
  drawMs: number;
  measureRating: "none" | "green" | "yellow" | "red";
  layoutRating: "none" | "green" | "yellow" | "red";
  drawRating: "none" | "green" | "yellow" | "red";
}

export interface LayoutNode {
  id: string;
  index: number;
  className: string;
  shortClass: string;
  resourceId: string;
  text: string;
  contentDesc: string;
  packageName: string;
  bounds: LayoutBounds;
  clickable: boolean;
  enabled: boolean;
  focusable: boolean;
  focused: boolean;
  scrollable: boolean;
  longClickable: boolean;
  checkable: boolean;
  checked: boolean;
  selected: boolean;
  password: boolean;
  depth: number;
  xpath: string;
  viewHash?: string;
  visibility?: "VISIBLE" | "INVISIBLE" | "GONE" | "";
  viewFlags?: string;
  viewCount?: number;
  willNotDraw?: boolean;
  padding?: [number, number, number, number];
  margin?: [number, number, number, number] | null;
  baseline?: number;
  profile?: ProfileMetrics | null;
  properties?: Record<string, ViewPropertyItem[]>;
  children: LayoutNode[];
}

export interface ActiveAppWindow {
  packageName: string;
  activityName: string;
  pid: string;
  isTop: boolean;
  jdwpViewRoot?: string | null;
}

export interface LayoutCaptureResponse {
  screenshotBase64: string;
  screenWidth: number;
  screenHeight: number;
  density: number;
  activeActivity: string;
  activePackage: string;
  source?: "ddms-jdwp" | "dumpsys" | "uiautomator";
  jdwpPid?: number | null;
  jdwpViewRoot?: string | null;
  nodeCount: number;
  root: LayoutNode;
  rawXml: string;
  elapsedMs: number;
}

export interface SnapshotMeta {
  id: string;
  timestampIso: string;
  timestampSlug: string;
  label: string;
  serial: string;
  deviceModel: string;
  androidVersion: string;
  apiLevel: string;
  buildDisplay: string;
  buildType: string;
  activePackage: string;
  activeActivity: string;
  source: string;
  screenWidth: number;
  screenHeight: number;
  density: number;
  nodeCount: number;
  folderPath: string;
}

export interface SnapshotDetail {
  meta: SnapshotMeta;
  capture: LayoutCaptureResponse;
}

export interface DeviceCapabilities {
  buildType: string;
  isDebuggableBuild: boolean;
  isRooted: boolean;
  adbdRoot: boolean;
}

export interface SavedWirelessEndpoint {
  addr: string;
  label: string;
  physicalSerial: string;
  autoReconnect: boolean;
  lastSeenEpoch: number;
  mode: string;
}

export interface MdnsServiceInfo {
  name: string;
  serviceType: string;
  addr: string;
}

export interface WirelessStatusEvent {
  addr: string;
  state: "connected" | "reconnecting" | "offline" | "failed";
  attempt: number;
  message: string;
}

export interface DdmsProcessInfo {
  pid: number;
  packageName: string;
  user: string;
  rssKb: number;
  isDebuggable: boolean;
  features: string[];
  windows: string[];
}

export interface PackagePermission {
  name: string;
  granted: boolean;
  isRuntime: boolean;
  flags: string[];
}

export interface TunnelEntry {
  kind: "forward" | "reverse";
  local: string;
  remote: string;
}

export interface ProcessMetric {
  pid: number;
  user: string;
  cpuPercent: number;
  memPercent: number;
  rssKb: number;
  state: string;
  name: string;
}

export interface MemInfoSummary {
  packageName: string;
  totalPssKb: number;
  javaHeapKb: number;
  nativeHeapKb: number;
  codeKb: number;
  stackKb: number;
  graphicsKb: number;
  privateOtherKb: number;
  views: number;
  activities: number;
}

export interface GfxInfoSummary {
  packageName: string;
  totalFrames: number;
  jankyFrames: number;
  jankyPercent: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface IntentExtra {
  kind: "string" | "int" | "bool" | "float";
  key: string;
  value: string;
}

export interface IntentRequest {
  mode: "activity" | "broadcast" | "service" | "fg_service";
  action: string;
  uri: string;
  mimeType: string;
  packageName: string;
  component: string;
  category: string;
  extras: IntentExtra[];
  useRoot: boolean;
}

export type SafetyTier =
  | "user"
  | "recommended_bloat"
  | "optional_system"
  | "protected";

export type InstallSource =
  | { kind: "play_store" }
  | { kind: "galaxy_store" }
  | { kind: "amazon_appstore" }
  | { kind: "xiaomi_get_apps" }
  | { kind: "huawei_app_gallery" }
  | { kind: "oem_store" }
  | { kind: "f_droid" }
  | { kind: "preinstalled" }
  | { kind: "sideloaded" }
  | { kind: "other"; package: string };

export interface AppCleanerEntry {
  packageName: string;
  displayName: string;
  apkPath: string;
  isSystem: boolean;
  isDisabled: boolean;
  isUninstalledForUser: boolean;
  hasLauncher: boolean;
  isInternalModule: boolean;
  installSource: InstallSource;
  installerPackage: string;
  apkBytes: number;
  dataBytes: number;
  cacheBytes: number;
  totalBytes: number;
  sizeEstimated: boolean;
  lastUsedEpoch: number | null;
  foregroundMs: number;
  safetyTier: SafetyTier;
  bloatReason: string | null;
}

export interface AppCleanerScanResponse {
  apps: AppCleanerEntry[];
  totalUserBytes: number;
  totalBloatBytes: number;
  totalCacheBytes: number;
  diskstatsAvailable: boolean;
  elapsedMs: number;
}

export type CleanerAction =
  | "uninstall"
  | "uninstall_keep_data"
  | "disable"
  | "restore"
  | "clear_data";

export interface CleanerBatchItem {
  packageName: string;
  action: CleanerAction;
  isSystem: boolean;
  isUninstalledForUser: boolean;
}

export interface CleanerActionItemResult {
  packageName: string;
  action: CleanerAction;
  ok: boolean;
  message: string;
  backupPaths: string[];
}

export interface CleanerBatchProgressEvent {
  serial: string;
  completed: number;
  total: number;
  packageName: string;
  action: CleanerAction;
  ok: boolean;
  message: string;
  phase: "running" | "done";
}

export interface AppPreviewInfo {
  packageName: string;
  appName: string | null;
  iconDataUrl: string | null;
  versionName: string | null;
  firstInstallTime: string | null;
  lastUpdateTime: string | null;
}

export type JournalActionKind =
  | "uninstall"
  | "disable"
  | "perm_grant"
  | "perm_revoke";

export interface DeviceJournalEntry {
  id: string;
  serial: string;
  timestampMs: number;
  packageName: string;
  displayName: string;
  action: JournalActionKind;
  isSystem: boolean;
  isUninstalledForUser: boolean;
  permissionName: string | null;
  backupPaths: string[];
  totalBytes: number;
  restored: boolean;
}
