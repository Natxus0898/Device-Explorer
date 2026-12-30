import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ActiveAppWindow,
  AppCleanerScanResponse,
  AppPreviewInfo,
  AppSettings,
  BookmarkData,
  CleanerAction,
  CleanerActionItemResult,
  CleanerBatchItem,
  CleanerBatchProgressEvent,
  ConflictItem,
  DeviceJournalEntry,
  DashboardInfo,
  DeviceInfo,
  FilePreviewResponse,
  LintHit,
  DisplayInfo,
  LayoutCaptureResponse,
  ListDirResponse,
  LogcatBatchEvent,
  MirrorFrameEvent,
  PackageDetails,
  PackageInfo,
  ScreenshotResponse,
  DdmsProcessInfo,
  DeviceCapabilities,
  GfxInfoSummary,
  IntentRequest,
  MdnsServiceInfo,
  MemInfoSummary,
  PackagePermission,
  ProcessMetric,
  SavedWirelessEndpoint,
  SearchHitEvent,
  ShellCommandResult,
  SnapshotDetail,
  SnapshotMeta,
  TaskProgressEvent,
  TunnelEntry,
  UploadPlanItem,
  WirelessStatusEvent,
} from "../types";

export const api = {
  // Devices
  listDevices: () => invoke<DeviceInfo[]>("list_devices"),
  enableRoot: (serial: string) => invoke<boolean>("enable_root", { serial }),

  // Directory & Metadata
  listDirectory: (serial: string, path: string, useRoot: boolean) =>
    invoke<ListDirResponse>("list_directory", { serial, path, useRoot }),

  pathExists: (serial: string, path: string, useRoot: boolean) =>
    invoke<boolean>("path_exists", { serial, path, useRoot }),

  // File Operations
  createFile: (serial: string, path: string, useRoot: boolean) =>
    invoke<void>("create_file", { serial, path, useRoot }),

  createFolder: (serial: string, path: string, useRoot: boolean) =>
    invoke<void>("create_folder", { serial, path, useRoot }),

  deleteItems: (serial: string, paths: string[], useRoot: boolean) =>
    invoke<void>("delete_items", { serial, paths, useRoot }),

  renameItem: (
    serial: string,
    oldPath: string,
    newPath: string,
    useRoot: boolean
  ) => invoke<void>("rename_item", { serial, oldPath, newPath, useRoot }),

  batchRename: (
    serial: string,
    renames: Array<[string, string]>,
    useRoot: boolean
  ) => invoke<void>("batch_rename", { serial, renames, useRoot }),

  copyOnDevice: (
    serial: string,
    sources: string[],
    destDir: string,
    useRoot: boolean
  ) => invoke<void>("copy_on_device", { serial, sources, destDir, useRoot }),

  moveOnDevice: (
    serial: string,
    sources: string[],
    destDir: string,
    useRoot: boolean
  ) => invoke<void>("move_on_device", { serial, sources, destDir, useRoot }),

  // Transfers (all return taskId and stream progress via "task-progress" events)
  inspectUploadConflicts: (
    serial: string,
    localPaths: string[],
    remoteDestDir: string,
    useRoot: boolean
  ) =>
    invoke<ConflictItem[]>("inspect_upload_conflicts", {
      serial,
      localPaths,
      remoteDestDir,
      useRoot,
    }),

  uploadItems: (
    serial: string,
    localPaths: string[],
    remoteDestDir: string,
    plan: UploadPlanItem[],
    useRoot: boolean
  ) =>
    invoke<string>("upload_items", {
      serial,
      localPaths,
      remoteDestDir,
      plan,
      useRoot,
    }),

  downloadItems: (
    serial: string,
    remotePaths: string[],
    localDestDir: string,
    useRoot: boolean
  ) =>
    invoke<string>("download_items", {
      serial,
      remotePaths,
      localDestDir,
      useRoot,
    }),

  streamCrossDevice: (
    sourceSerial: string,
    destSerial: string,
    sourcePaths: string[],
    destDir: string,
    sourceRoot: boolean,
    destRoot: boolean
  ) =>
    invoke<string>("stream_cross_device", {
      sourceSerial,
      destSerial,
      sourcePaths,
      destDir,
      sourceRoot,
      destRoot,
    }),

  openOnHost: (serial: string, remotePath: string, useRoot: boolean) =>
    invoke<string>("open_on_host", { serial, remotePath, useRoot }),

  previewFile: (serial: string, remotePath: string, useRoot: boolean) =>
    invoke<FilePreviewResponse>("preview_file", { serial, remotePath, useRoot }),

  cancelTask: (taskId: string) => invoke<void>("cancel_task", { taskId }),

  // APK / XAPK
  installApk: (serial: string, localPath: string) =>
    invoke<string>("install_apk", { serial, localPath }),

  installXapk: (serial: string, localPath: string) =>
    invoke<string>("install_xapk", { serial, localPath }),

  installRemoteApk: (serial: string, remotePath: string) =>
    invoke<string>("install_remote_apk", { serial, remotePath }),

  // Dashboard, Search, Lint
  getDashboardInfo: (serial: string) =>
    invoke<DashboardInfo>("get_dashboard_info", { serial }),

  startDeviceSearch: (
    serial: string,
    rootPath: string,
    nameQuery: string,
    contentQuery: string,
    useRoot: boolean
  ) =>
    invoke<string>("start_device_search", {
      serial,
      rootPath,
      nameQuery,
      contentQuery,
      useRoot,
    }),

  stopDeviceSearch: (searchId: string) =>
    invoke<void>("stop_device_search", { searchId }),

  runPermissionLint: (
    serial: string,
    rootPath: string,
    useRoot: boolean,
    ignoreSystem: boolean
  ) =>
    invoke<LintHit[]>("run_permission_lint", {
      serial,
      rootPath,
      useRoot,
      ignoreSystem,
    }),

  // Persistence
  loadBookmarks: () => invoke<BookmarkData>("load_bookmarks"),
  saveBookmarks: (data: BookmarkData) =>
    invoke<void>("save_bookmarks", { data }),
  loadSettings: () => invoke<AppSettings>("load_settings"),
  saveSettings: (settings: AppSettings) =>
    invoke<void>("save_settings", { settings }),

  // Event listeners
  onDevicesChanged: (cb: (devices: DeviceInfo[]) => void): Promise<UnlistenFn> =>
    listen<DeviceInfo[]>("devices-changed", (e) => cb(e.payload)),

  onTaskProgress: (cb: (ev: TaskProgressEvent) => void): Promise<UnlistenFn> =>
    listen<TaskProgressEvent>("task-progress", (e) => cb(e.payload)),

  // Developer Tools
  writeTextFile: (
    serial: string,
    remotePath: string,
    content: string,
    useRoot: boolean
  ) => invoke<void>("write_text_file", { serial, remotePath, content, useRoot }),

  chmodItem: (
    serial: string,
    remotePath: string,
    mode: string,
    recursive: boolean,
    useRoot: boolean
  ) =>
    invoke<void>("chmod_item", {
      serial,
      remotePath,
      mode,
      recursive,
      useRoot,
    }),

  runShellCommand: (serial: string, command: string, useRoot: boolean) =>
    invoke<ShellCommandResult>("run_shell_command", {
      serial,
      command,
      useRoot,
    }),

  startLogcat: (serial: string, buffer: string) =>
    invoke<string>("start_logcat", { serial, buffer }),

  stopLogcat: (streamId: string) => invoke<void>("stop_logcat", { streamId }),

  clearLogcat: (serial: string, buffer?: string) =>
    invoke<void>("clear_logcat", { serial, buffer: buffer ?? "main" }),

  getPackagePermissions: (serial: string, packageName: string) =>
    invoke<PackagePermission[]>("get_package_permissions", {
      serial,
      packageName,
    }),

  setPackagePermission: (
    serial: string,
    packageName: string,
    permission: string,
    grant: boolean
  ) =>
    invoke<void>("set_package_permission", {
      serial,
      packageName,
      permission,
      grant,
    }),

  // Wireless ADB Pro (Pair, mDNS, Saved Endpoints, Auto-Reconnect)
  wirelessAdbPair: (addr: string, pairingCode: string) =>
    invoke<string>("wireless_adb_pair", { addr, pairingCode }),

  listMdnsServices: () => invoke<MdnsServiceInfo[]>("list_mdns_services"),

  listWirelessEndpoints: () =>
    invoke<SavedWirelessEndpoint[]>("list_wireless_endpoints"),

  saveWirelessEndpoint: (endpoint: SavedWirelessEndpoint) =>
    invoke<SavedWirelessEndpoint[]>("save_wireless_endpoint", { endpoint }),

  removeWirelessEndpoint: (addr: string) =>
    invoke<SavedWirelessEndpoint[]>("remove_wireless_endpoint", { addr }),

  promoteUsbToWifi: (serial: string, port: number) =>
    invoke<string>("promote_usb_to_wifi", { serial, port }),

  reconnectWirelessEndpoint: (addr: string) =>
    invoke<string>("reconnect_wireless_endpoint", { addr }),

  // DDMS Process & Window Explorer + Force GC
  listDdmsProcesses: (serial: string) =>
    invoke<DdmsProcessInfo[]>("list_ddms_processes", { serial }),

  ddmsDumpHierarchyEx: (
    serial: string,
    pid: number,
    viewRoot: string,
    includeScreenshot: boolean
  ) =>
    invoke<LayoutCaptureResponse>("ddms_dump_hierarchy_ex", {
      serial,
      pid,
      viewRoot,
      includeScreenshot,
    }),

  ddmsForceGc: (serial: string, pid: number) =>
    invoke<void>("ddms_force_gc", { serial, pid }),

  // Port Forwarding & Reverse Tunnels
  listTunnels: (serial: string) =>
    invoke<TunnelEntry[]>("list_tunnels", { serial }),

  addTunnel: (
    serial: string,
    kind: "forward" | "reverse",
    local: string,
    remote: string
  ) => invoke<void>("add_tunnel", { serial, kind, local, remote }),

  removeTunnel: (
    serial: string,
    kind: "forward" | "reverse",
    spec: string
  ) => invoke<void>("remove_tunnel", { serial, kind, spec }),

  clearAllTunnels: (serial: string, kind: "forward" | "reverse") =>
    invoke<void>("clear_all_tunnels", { serial, kind }),

  // Live Process, Memory & Jank Profiler
  listProcessMetrics: (serial: string) =>
    invoke<ProcessMetric[]>("list_process_metrics", { serial }),

  getAppMemInfo: (serial: string, packageName: string) =>
    invoke<MemInfoSummary>("get_app_mem_info", { serial, packageName }),

  getAppGfxInfo: (serial: string, packageName: string, reset?: boolean) =>
    invoke<GfxInfoSummary>("get_app_gfx_info", {
      serial,
      packageName,
      reset: Boolean(reset),
    }),

  // Intent, Deep Link & Broadcast Lab
  sendIntent: (serial: string, req: IntentRequest) =>
    invoke<string>("send_intent", { serial, req }),

  // Screen Recording (.mp4) & Bugreport / ANR Diagnostics
  startScreenRecord: (serial: string, maxSize: number, bitRateMbps: number) =>
    invoke<string>("start_screen_record", { serial, maxSize, bitRateMbps }),

  stopScreenRecord: (recordId: string, localDestPath: string) =>
    invoke<string>("stop_screen_record", { recordId, localDestPath }),

  captureBugreport: (serial: string, localDestPath: string) =>
    invoke<string>("capture_bugreport", { serial, localDestPath }),

  pullLatestAnr: (serial: string) =>
    invoke<string>("pull_latest_anr", { serial }),

  // Interactive App Cleaner / Uninstaller
  cleanerScanApps: (serial: string) =>
    invoke<AppCleanerScanResponse>("cleaner_scan_apps", { serial }),

  cleanerExecuteAction: (
    serial: string,
    packageName: string,
    action: CleanerAction,
    isSystem: boolean,
    isUninstalledForUser: boolean,
    backupDir?: string | null
  ) =>
    invoke<CleanerActionItemResult>("cleaner_execute_action", {
      serial,
      packageName,
      action,
      isSystem,
      isUninstalledForUser,
      backupDir: backupDir ?? null,
    }),

  cleanerExecuteBatch: (
    serial: string,
    items: CleanerBatchItem[],
    backupDir?: string | null
  ) =>
    invoke<CleanerActionItemResult[]>("cleaner_execute_batch", {
      serial,
      items,
      backupDir: backupDir ?? null,
    }),

  cleanerTrimCaches: (serial: string) =>
    invoke<string>("cleaner_trim_caches", { serial }),

  onWirelessStatus: (
    cb: (ev: WirelessStatusEvent) => void
  ): Promise<UnlistenFn> =>
    listen<WirelessStatusEvent>("wireless-status", (e) => cb(e.payload)),

  listPackages: (
    serial: string,
    filter: "all" | "user" | "system" | "disabled"
  ) => invoke<PackageInfo[]>("list_packages", { serial, filter }),

  packageAction: (
    serial: string,
    packageName: string,
    action:
      | "launch"
      | "force_stop"
      | "clear_data"
      | "uninstall"
      | "disable"
      | "enable"
  ) => invoke<string>("package_action", { serial, packageName, action }),

  getPackageDetails: (serial: string, packageName: string) =>
    invoke<PackageDetails>("get_package_details", { serial, packageName }),

  takeScreenshot: (serial: string) =>
    invoke<ScreenshotResponse>("take_screenshot", { serial }),

  saveScreenshot: (base64Png: string, localPath: string) =>
    invoke<void>("save_screenshot", { base64Png, localPath }),

  deviceControl: (serial: string, action: string, arg?: string) =>
    invoke<string>("device_control", { serial, action, arg: arg ?? "" }),

  rebootDevice: (
    serial: string,
    mode: "normal" | "recovery" | "bootloader" | "fastboot"
  ) => invoke<void>("reboot_device", { serial, mode }),

  getDeviceIp: (serial: string) => invoke<string>("get_device_ip", { serial }),

  wirelessAdbEnable: (serial: string, port: number) =>
    invoke<string>("wireless_adb_enable", { serial, port }),

  wirelessAdbConnect: (addr: string) =>
    invoke<string>("wireless_adb_connect", { addr }),

  wirelessAdbDisconnect: (addr: string) =>
    invoke<string>("wireless_adb_disconnect", { addr }),

  onSearchHit: (cb: (ev: SearchHitEvent) => void): Promise<UnlistenFn> =>
    listen<SearchHitEvent>("search-hit", (e) => cb(e.payload)),

  // Live Device Mirroring & Input
  getDisplayInfo: (serial: string) =>
    invoke<DisplayInfo>("get_display_info", { serial }),

  startMirror: (
    serial: string,
    mode: "h264" | "png",
    maxSize: number,
    bitRateMbps: number,
    onFrame?: (buf: ArrayBuffer) => void
  ) => {
    if (onFrame) {
      const channel = new Channel<ArrayBuffer>();
      channel.onmessage = (raw) => {
        if (raw instanceof ArrayBuffer) {
          onFrame(raw);
        } else if (ArrayBuffer.isView(raw)) {
          const v = raw as Uint8Array;
          onFrame(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer);
        }
      };
      return invoke<string>("start_mirror_channel", {
        serial,
        mode,
        maxSize,
        bitRateMbps,
        onFrame: channel,
      });
    }
    return invoke<string>("start_mirror", {
      serial,
      mode,
      maxSize,
      bitRateMbps,
    });
  },

  stopMirror: (streamId: string) => invoke<void>("stop_mirror", { streamId }),

  mirrorTouchEvent: (
    serial: string,
    action: "down" | "move" | "up" | "tap",
    x: number,
    y: number
  ) => invoke<void>("mirror_touch_event", { serial, action, x, y }),

  mirrorTypeText: (serial: string, text: string) =>
    invoke<void>("mirror_type_text", { serial, text }),

  sendTouchTap: (serial: string, x: number, y: number) =>
    invoke<void>("send_touch_tap", { serial, x, y }),

  sendTouchSwipe: (
    serial: string,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs: number
  ) =>
    invoke<void>("send_touch_swipe", { serial, x1, y1, x2, y2, durationMs }),

  sendKeyEvent: (serial: string, keyCode: number) =>
    invoke<void>("send_key_event", { serial, keyCode }),

  launchScrcpy: (serial: string) =>
    invoke<boolean>("launch_scrcpy", { serial }),

  // Layout Inspector & DDMS Hierarchy Viewer
  captureLayoutHierarchy: (serial: string) =>
    invoke<LayoutCaptureResponse>("capture_layout_hierarchy", { serial }),

  listActiveWindows: (serial: string) =>
    invoke<ActiveAppWindow[]>("list_active_windows", { serial }),

  captureAppViewHierarchy: (serial: string, packageName: string) =>
    invoke<LayoutCaptureResponse>("capture_app_view_hierarchy", {
      serial,
      packageName,
    }),

  ddmsDumpHierarchy: (serial: string, pid: number, viewRoot: string) =>
    invoke<LayoutCaptureResponse>("ddms_dump_hierarchy", {
      serial,
      pid,
      viewRoot,
    }),

  ddmsProfileView: (
    serial: string,
    pid: number,
    viewRoot: string,
    viewNode: string,
    rootNode: import("../types").LayoutNode
  ) =>
    invoke<import("../types").LayoutNode>("ddms_profile_view", {
      serial,
      pid,
      viewRoot,
      viewNode,
      rootNode,
    }),

  ddmsCaptureView: (
    serial: string,
    pid: number,
    viewRoot: string,
    viewNode: string
  ) =>
    invoke<string>("ddms_capture_view", {
      serial,
      pid,
      viewRoot,
      viewNode,
    }),

  ddmsViewAction: (
    serial: string,
    pid: number,
    viewRoot: string,
    viewNode: string,
    action: "invalidate" | "request_layout" | "dump_displaylist"
  ) =>
    invoke<void>("ddms_view_action", {
      serial,
      pid,
      viewRoot,
      viewNode,
      action,
    }),

  exportTextFile: (content: string, localPath: string) =>
    invoke<void>("export_text_file", { content, localPath }),

  // Device Snapshots & Capabilities
  captureAndSaveSnapshot: (
    serial: string,
    label: string,
    preferSource: string
  ) =>
    invoke<SnapshotMeta>("capture_and_save_snapshot", {
      serial,
      label,
      preferSource,
    }),

  saveLayoutSnapshot: (
    serial: string,
    label: string,
    capture: LayoutCaptureResponse
  ) =>
    invoke<SnapshotMeta>("save_layout_snapshot", {
      serial,
      label,
      capture,
    }),

  listSnapshots: () => invoke<SnapshotMeta[]>("list_snapshots"),

  loadSnapshot: (snapshotId: string) =>
    invoke<SnapshotDetail>("load_snapshot", { snapshotId }),

  deleteSnapshot: (snapshotId: string) =>
    invoke<void>("delete_snapshot", { snapshotId }),

  exportSnapshotBundle: (snapshotId: string, destZipPath: string) =>
    invoke<string>("export_snapshot_bundle", { snapshotId, destZipPath }),

  getDeviceCapabilities: (serial: string) =>
    invoke<DeviceCapabilities>("get_device_capabilities", { serial }),

  onLogcatBatch: (cb: (ev: LogcatBatchEvent) => void): Promise<UnlistenFn> =>
    listen<LogcatBatchEvent>("logcat-batch", (e) => cb(e.payload)),

  onMirrorFrame: (cb: (ev: MirrorFrameEvent) => void): Promise<UnlistenFn> =>
    listen<MirrorFrameEvent>("mirror-frame", (e) => cb(e.payload)),

  cleanerGetAppPreview: (serial: string, packageName: string, apkPath: string) =>
    invoke<AppPreviewInfo>("cleaner_get_app_preview", {
      serial,
      packageName,
      apkPath,
    }),

  cleanerPeekAppScreen: (serial: string, packageName: string) =>
    invoke<string>("cleaner_peek_app_screen", { serial, packageName }),

  onCleanerBatchProgress: (
    cb: (ev: CleanerBatchProgressEvent) => void
  ): Promise<UnlistenFn> =>
    listen<CleanerBatchProgressEvent>("cleaner-batch-progress", (e) =>
      cb(e.payload)
    ),

  // Persistent Reversible Action Journal
  journalListEntries: (serial: string) =>
    invoke<DeviceJournalEntry[]>("journal_list_entries", { serial }),

  journalMarkRestored: (serial: string, entryId: string) =>
    invoke<void>("journal_mark_restored", { serial, entryId }),

  journalClear: (serial: string) =>
    invoke<void>("journal_clear", { serial }),
};
