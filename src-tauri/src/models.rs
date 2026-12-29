use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub serial: String,
    pub state: String,
    pub model: String,
    pub product: String,
    pub device: String,
    pub transport_id: String,
    pub is_wifi: bool,
    pub physical_serial: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub symlink_target: Option<String>,
    pub size: u64,
    pub mode: u32,
    pub permissions: String,
    pub modified: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListDirResponse {
    pub path: String,
    pub entries: Vec<FileEntry>,
    pub elapsed_ms: u64,
    pub used_root: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictItem {
    pub local_path: String,
    pub remote_path: String,
    pub name: String,
    pub is_dir: bool,
    pub local_size: u64,
    pub local_modified: i64,
    pub remote_size: u64,
    pub remote_modified: i64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConflictAction {
    Overwrite,
    Rename,
    Skip,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadPlanItem {
    pub local_path: String,
    pub remote_path: String,
    pub action: ConflictAction,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TaskStatus {
    Running,
    Completed,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgressEvent {
    pub task_id: String,
    pub label: String,
    pub status: TaskStatus,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub items_done: u64,
    pub items_total: u64,
    pub current_item: String,
    pub speed_bps: f64,
    pub eta_seconds: Option<f64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHitEvent {
    pub search_id: String,
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LintIssueType {
    WorldWritableFile,
    WorldWritableDir,
    SuidBinary,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LintHit {
    pub path: String,
    pub issue_type: LintIssueType,
    pub permissions: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoragePartition {
    pub mount: String,
    pub filesystem: String,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub free_bytes: u64,
    pub use_percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardInfo {
    pub model: String,
    pub device: String,
    pub serial: String,
    pub android_version: String,
    pub api_level: String,
    pub abi: String,
    pub security_patch: String,
    pub battery_level: i32,
    pub battery_status: String,
    pub battery_temp_c: f64,
    pub battery_health: String,
    pub battery_tech: String,
    pub ram_total_bytes: u64,
    pub ram_used_bytes: u64,
    pub ram_available_bytes: u64,
    pub storage: Vec<StoragePartition>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FilePreviewKind {
    Text,
    Image,
    Binary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreviewResponse {
    pub kind: FilePreviewKind,
    pub mime: String,
    pub content: String,
    pub size: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkItem {
    pub id: String,
    pub name: String,
    pub path: String,
    pub note: String,
    pub folder_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkFolder {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkScope {
    pub folders: Vec<BookmarkFolder>,
    pub items: Vec<BookmarkItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkData {
    pub version: u32,
    pub common: BookmarkScope,
    pub devices: HashMap<String, BookmarkScope>,
}

impl Default for BookmarkData {
    fn default() -> Self {
        Self {
            version: 1,
            common: BookmarkScope::default(),
            devices: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            x: 100,
            y: 80,
            width: 1360,
            height: 860,
            maximized: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: String,
    pub show_hidden: bool,
    pub default_path: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            show_hidden: false,
            default_path: "/storage/emulated/0".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellCommandResult {
    pub stdout: String,
    pub exit_code: i32,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogcatBatchEvent {
    pub stream_id: String,
    pub lines: Vec<String>,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageInfo {
    pub package_name: String,
    pub apk_path: String,
    pub is_system: bool,
    pub is_disabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageDetails {
    pub package_name: String,
    pub version_name: String,
    pub version_code: String,
    pub uid: String,
    pub apk_path: String,
    pub data_dir: String,
    pub target_sdk: String,
    pub min_sdk: String,
    pub installer: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotResponse {
    pub base64_png: String,
    pub size_bytes: u64,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub width: u32,
    pub height: u32,
    pub density: u32,
    pub rotation: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorFrameEvent {
    pub stream_id: String,
    pub codec: String,
    pub data: String,
    pub width: u32,
    pub height: u32,
    pub is_key_frame: bool,
    pub timestamp_ms: u64,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LayoutBounds {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LayoutNode {
    pub id: String,
    pub index: u32,
    pub class_name: String,
    pub short_class: String,
    pub resource_id: String,
    pub text: String,
    pub content_desc: String,
    pub package_name: String,
    pub bounds: LayoutBounds,
    pub clickable: bool,
    pub enabled: bool,
    pub focusable: bool,
    pub focused: bool,
    pub scrollable: bool,
    pub long_clickable: bool,
    pub checkable: bool,
    pub checked: bool,
    pub selected: bool,
    pub password: bool,
    pub depth: u32,
    pub xpath: String,
    #[serde(default)]
    pub view_hash: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub view_flags: String,
    #[serde(default)]
    pub view_count: u32,
    #[serde(default)]
    pub will_not_draw: bool,
    #[serde(default)]
    pub padding: [i32; 4],
    #[serde(default)]
    pub margin: Option<[i32; 4]>,
    #[serde(default)]
    pub baseline: i32,
    #[serde(default)]
    pub profile: Option<ProfileMetrics>,
    #[serde(default)]
    pub properties: std::collections::BTreeMap<String, Vec<ViewPropertyItem>>,
    pub children: Vec<LayoutNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ViewPropertyItem {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMetrics {
    pub measure_ms: f64,
    pub layout_ms: f64,
    pub draw_ms: f64,
    pub measure_rating: String,
    pub layout_rating: String,
    pub draw_rating: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveAppWindow {
    pub package_name: String,
    pub activity_name: String,
    pub pid: String,
    pub is_top: bool,
    #[serde(default)]
    pub jdwp_view_root: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutCaptureResponse {
    pub screenshot_base64: String,
    pub screen_width: u32,
    pub screen_height: u32,
    pub density: u32,
    pub active_activity: String,
    pub active_package: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub jdwp_pid: Option<u32>,
    #[serde(default)]
    pub jdwp_view_root: Option<String>,
    pub node_count: u32,
    pub root: LayoutNode,
    pub raw_xml: String,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub id: String,
    pub timestamp_iso: String,
    pub timestamp_slug: String,
    pub label: String,
    pub serial: String,
    pub device_model: String,
    pub android_version: String,
    pub api_level: String,
    pub build_display: String,
    pub build_type: String,
    pub active_package: String,
    pub active_activity: String,
    pub source: String,
    pub screen_width: u32,
    pub screen_height: u32,
    pub density: u32,
    pub node_count: u32,
    pub folder_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotDetail {
    pub meta: SnapshotMeta,
    pub capture: LayoutCaptureResponse,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCapabilities {
    pub build_type: String,
    pub is_debuggable_build: bool,
    pub is_rooted: bool,
    pub adbd_root: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedWirelessEndpoint {
    pub addr: String,
    pub label: String,
    pub physical_serial: String,
    pub auto_reconnect: bool,
    pub last_seen_epoch: i64,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MdnsServiceInfo {
    pub name: String,
    pub service_type: String,
    pub addr: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WirelessStatusEvent {
    pub addr: String,
    pub state: String,
    pub attempt: u32,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DdmsProcessInfo {
    pub pid: u32,
    pub package_name: String,
    pub user: String,
    pub rss_kb: u64,
    pub is_debuggable: bool,
    pub features: Vec<String>,
    pub windows: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PackagePermission {
    pub name: String,
    pub granted: bool,
    pub is_runtime: bool,
    pub flags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TunnelEntry {
    pub kind: String,
    pub local: String,
    pub remote: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProcessMetric {
    pub pid: u32,
    pub user: String,
    pub cpu_percent: f64,
    pub mem_percent: f64,
    pub rss_kb: u64,
    pub state: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct MemInfoSummary {
    pub package_name: String,
    pub total_pss_kb: u64,
    pub java_heap_kb: u64,
    pub native_heap_kb: u64,
    pub code_kb: u64,
    pub stack_kb: u64,
    pub graphics_kb: u64,
    pub private_other_kb: u64,
    pub views: u32,
    pub activities: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct GfxInfoSummary {
    pub package_name: String,
    pub total_frames: u64,
    pub janky_frames: u64,
    pub janky_percent: f64,
    pub p50_ms: f64,
    pub p90_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntentExtra {
    pub kind: String,
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntentRequest {
    pub mode: String,
    pub action: String,
    pub uri: String,
    pub mime_type: String,
    pub package_name: String,
    pub component: String,
    pub category: String,
    pub extras: Vec<IntentExtra>,
    pub use_root: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SafetyTier {
    User,
    RecommendedBloat,
    OptionalSystem,
    Protected,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case", tag = "kind", content = "package")]
pub enum InstallSource {
    PlayStore,
    GalaxyStore,
    AmazonAppstore,
    XiaomiGetApps,
    HuaweiAppGallery,
    OemStore,
    FDroid,
    Preinstalled,
    Sideloaded,
    Other(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppCleanerEntry {
    pub package_name: String,
    pub display_name: String,
    pub apk_path: String,
    pub is_system: bool,
    pub is_disabled: bool,
    pub is_uninstalled_for_user: bool,
    pub has_launcher: bool,
    pub is_internal_module: bool,
    pub install_source: InstallSource,
    pub installer_package: String,
    pub apk_bytes: u64,
    pub data_bytes: u64,
    pub cache_bytes: u64,
    pub total_bytes: u64,
    pub size_estimated: bool,
    pub last_used_epoch: Option<i64>,
    pub foreground_ms: u64,
    pub safety_tier: SafetyTier,
    pub bloat_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppCleanerScanResponse {
    pub apps: Vec<AppCleanerEntry>,
    pub total_user_bytes: u64,
    pub total_bloat_bytes: u64,
    pub total_cache_bytes: u64,
    pub diskstats_available: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CleanerAction {
    Uninstall,
    UninstallKeepData,
    Disable,
    Restore,
    ClearData,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanerBatchItem {
    pub package_name: String,
    pub action: CleanerAction,
    pub is_system: bool,
    pub is_uninstalled_for_user: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanerActionItemResult {
    pub package_name: String,
    pub action: CleanerAction,
    pub ok: bool,
    pub message: String,
    pub backup_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanerBatchProgressEvent {
    pub serial: String,
    pub completed: usize,
    pub total: usize,
    pub package_name: String,
    pub action: CleanerAction,
    pub ok: bool,
    pub message: String,
    pub phase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPreviewInfo {
    pub package_name: String,
    pub app_name: Option<String>,
    pub icon_data_url: Option<String>,
    pub version_name: Option<String>,
    pub first_install_time: Option<String>,
    pub last_update_time: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum JournalActionKind {
    Uninstall,
    Disable,
    PermGrant,
    PermRevoke,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceJournalEntry {
    pub id: String,
    pub serial: String,
    pub timestamp_ms: i64,
    pub package_name: String,
    pub display_name: String,
    pub action: JournalActionKind,
    pub is_system: bool,
    pub is_uninstalled_for_user: bool,
    pub permission_name: Option<String>,
    pub backup_paths: Vec<String>,
    pub total_bytes: u64,
    pub restored: bool,
}
