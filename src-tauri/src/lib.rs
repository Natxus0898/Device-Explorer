pub mod adb;
pub mod commands;
pub mod error;
pub mod journal;
pub mod models;
pub mod security;
pub mod storage;
pub mod tasks;

use std::sync::{Arc, Mutex};
use tauri::{Manager, PhysicalPosition, PhysicalSize, WindowEvent};

use crate::adb::devices::spawn_device_tracker;
use crate::models::WindowState;
use crate::tasks::TaskManager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt().try_init();

    let last_normal_state = Arc::new(Mutex::new(
        storage::load_window_state().unwrap_or_default(),
    ));
    let state_for_events = last_normal_state.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(TaskManager::new())
        .setup(move |app| {
            if let Some(win) = app.get_webview_window("main") {
                if let Some(saved) = storage::load_window_state() {
                    let w = saved.width.clamp(900, 7680);
                    let h = saved.height.clamp(580, 4320);
                    let _ = win.set_size(PhysicalSize::new(w, h));

                    // Validate position against available monitors so window is never off-screen
                    let on_screen = win
                        .available_monitors()
                        .ok()
                        .map(|mons| {
                            mons.iter().any(|m| {
                                let pos = m.position();
                                let sz = m.size();
                                saved.x >= pos.x - (w as i32) + 80
                                    && saved.x < pos.x + sz.width as i32 - 80
                                    && saved.y >= pos.y - 20
                                    && saved.y < pos.y + sz.height as i32 - 80
                            })
                        })
                        .unwrap_or(false);
                    if on_screen {
                        let _ = win.set_position(PhysicalPosition::new(saved.x, saved.y));
                    }
                    if saved.maximized {
                        let _ = win.maximize();
                    }
                }

                // Safety fallback: ensure window becomes visible even if frontend init is slow
                let win_fallback = win.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
                    if !win_fallback.is_visible().unwrap_or(true) {
                        let _ = win_fallback.show();
                    }
                });
            }

            spawn_device_tracker(app.handle().clone());
            Ok(())
        })
        .on_window_event(move |window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    let is_max = window.is_maximized().unwrap_or(false);
                    let is_min = window.is_minimized().unwrap_or(false);
                    if is_min {
                        return;
                    }
                    if let Ok(mut guard) = state_for_events.lock() {
                        guard.maximized = is_max;
                        if !is_max {
                            if let (Ok(pos), Ok(sz)) =
                                (window.outer_position(), window.inner_size())
                            {
                                if sz.width >= 900 && sz.height >= 580 {
                                    guard.x = pos.x;
                                    guard.y = pos.y;
                                    guard.width = sz.width;
                                    guard.height = sz.height;
                                }
                            }
                        }
                    }
                }
                WindowEvent::CloseRequested { .. } => {
                    let is_max = window.is_maximized().unwrap_or(false);
                    if let Ok(mut guard) = state_for_events.lock() {
                        guard.maximized = is_max;
                        if !is_max && !window.is_minimized().unwrap_or(false) {
                            if let (Ok(pos), Ok(sz)) =
                                (window.outer_position(), window.inner_size())
                            {
                                if sz.width >= 900 && sz.height >= 580 {
                                    *guard = WindowState {
                                        x: pos.x,
                                        y: pos.y,
                                        width: sz.width,
                                        height: sz.height,
                                        maximized: false,
                                    };
                                }
                            }
                        }
                        let _ = storage::save_window_state(&guard);
                    }
                }
                _ => {}
            }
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
            commands::install_remote_apk,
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
            commands::start_mirror_channel,
            commands::stop_mirror,
            commands::mirror_touch_event,
            commands::mirror_type_text,
            commands::send_touch_tap,
            commands::send_touch_swipe,
            commands::send_key_event,
            commands::launch_scrcpy,
            commands::capture_layout_hierarchy,
            commands::list_active_windows,
            commands::capture_app_view_hierarchy,
            commands::ddms_dump_hierarchy,
            commands::ddms_profile_view,
            commands::ddms_capture_view,
            commands::ddms_view_action,
            commands::export_text_file,
            commands::capture_and_save_snapshot,
            commands::save_layout_snapshot,
            commands::list_snapshots,
            commands::load_snapshot,
            commands::delete_snapshot,
            commands::export_snapshot_bundle,
            commands::get_device_capabilities,
            commands::get_package_permissions,
            commands::set_package_permission,
            commands::wireless_adb_pair,
            commands::list_mdns_services,
            commands::list_wireless_endpoints,
            commands::save_wireless_endpoint,
            commands::remove_wireless_endpoint,
            commands::promote_usb_to_wifi,
            commands::reconnect_wireless_endpoint,
            commands::list_ddms_processes,
            commands::ddms_dump_hierarchy_ex,
            commands::ddms_force_gc,
            commands::list_tunnels,
            commands::add_tunnel,
            commands::remove_tunnel,
            commands::clear_all_tunnels,
            commands::list_process_metrics,
            commands::get_app_mem_info,
            commands::get_app_gfx_info,
            commands::send_intent,
            commands::start_screen_record,
            commands::stop_screen_record,
            commands::capture_bugreport,
            commands::pull_latest_anr,
            commands::cleaner_scan_apps,
            commands::cleaner_execute_action,
            commands::cleaner_execute_batch,
            commands::cleaner_trim_caches,
            commands::cleaner_get_app_preview,
            commands::cleaner_peek_app_screen,
            commands::journal_list_entries,
            commands::journal_mark_restored,
            commands::journal_clear,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
