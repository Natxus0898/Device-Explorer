pub mod adb;
pub mod commands;
pub mod error;
pub mod models;
pub mod storage;
pub mod tasks;

use crate::adb::devices::spawn_device_tracker;
use crate::tasks::TaskManager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt().try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(TaskManager::new())
        .setup(|app| {
            spawn_device_tracker(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_devices,
            commands::enable_root,
            commands::list_directory,
            commands::path_exists,
            commands::create_file,
            commands::create_folder,
            commands::delete_items,
            commands::rename_item,
            commands::batch_rename,
            commands::copy_on_device,
            commands::move_on_device,
            commands::inspect_upload_conflicts,
            commands::upload_items,
            commands::download_items,
            commands::stream_cross_device,
            commands::open_on_host,
            commands::preview_file,
            commands::cancel_task,
            commands::install_apk,
            commands::install_xapk,
            commands::get_dashboard_info,
            commands::start_device_search,
            commands::stop_device_search,
            commands::run_permission_lint,
            commands::load_bookmarks,
            commands::save_bookmarks,
            commands::load_settings,
            commands::save_settings,
            commands::write_text_file,
            commands::chmod_item,
            commands::run_shell_command,
            commands::start_logcat,
            commands::stop_logcat,
            commands::clear_logcat,
            commands::list_packages,
            commands::package_action,
            commands::get_package_details,
            commands::take_screenshot,
            commands::save_screenshot,
            commands::device_control,
            commands::reboot_device,
            commands::get_device_ip,
            commands::wireless_adb_enable,
            commands::wireless_adb_connect,
            commands::wireless_adb_disconnect,
            commands::get_display_info,
            commands::start_mirror,
            commands::stop_mirror,
            commands::send_touch_tap,
            commands::send_touch_swipe,
            commands::send_key_event,
            commands::launch_scrcpy,
            commands::capture_layout_hierarchy,
            commands::list_active_windows,
            commands::capture_app_view_hierarchy,
            commands::export_text_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
