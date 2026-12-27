use device_explorer_lib::adb::{devtools, layout, mirror, sync};

#[tokio::test]
async fn test_all_live_features_on_device() {
    let devs = device_explorer_lib::adb::devices::list_devices()
        .await
        .expect("list_devices");
    let Some(dev) = devs.iter().find(|d| d.state == "device") else {
        println!("[SKIP] no device");
        return;
    };
    let serial = &dev.serial;
    println!("[TEST] Live device: {} ({})", dev.model, serial);

    // 1. Display info
    let t = std::time::Instant::now();
    let disp = mirror::get_display_info(serial).await.expect("get_display_info");
    println!("[OK] get_display_info ({}ms): {:?}", t.elapsed().as_millis(), disp);

    // 2. Screenshot
    let t = std::time::Instant::now();
    let shot = devtools::take_screenshot(serial).await.expect("take_screenshot");
    println!("[OK] take_screenshot ({}ms): {} bytes", t.elapsed().as_millis(), shot.size_bytes);

    // 3. Layout hierarchy capture
    let t = std::time::Instant::now();
    let cap = layout::capture_layout_hierarchy(serial).await.expect("capture_layout_hierarchy");
    println!(
        "[OK] capture_layout_hierarchy ({}ms): {} nodes, pkg={}, act={}",
        t.elapsed().as_millis(),
        cap.node_count,
        cap.active_package,
        cap.active_activity
    );

    // 4. Serialize LayoutCaptureResponse
    let t = std::time::Instant::now();
    let json = serde_json::to_string(&cap).expect("serialize LayoutCaptureResponse");
    println!("[OK] serde_json LayoutCaptureResponse ({}ms): {} bytes", t.elapsed().as_millis(), json.len());

    // 5. Packages list
    let t = std::time::Instant::now();
    let pkgs = devtools::list_packages(serial, "user").await.expect("list_packages");
    println!("[OK] list_packages(user) ({}ms): {} packages", t.elapsed().as_millis(), pkgs.len());

    // 6. Shell command
    let t = std::time::Instant::now();
    let sh = devtools::run_shell_command(serial, "echo hello_adb", false).await.expect("run_shell_command");
    println!("[OK] run_shell_command ({}ms): rc={} out={:?}", t.elapsed().as_millis(), sh.exit_code, sh.stdout);
    assert_eq!(sh.stdout.trim(), "hello_adb");

    // 7. Device IP
    let t = std::time::Instant::now();
    let ip = devtools::get_device_ip(serial).await.expect("get_device_ip");
    println!("[OK] get_device_ip ({}ms): {:?}", t.elapsed().as_millis(), ip);

    // 8. push_bytes_sync & pull_bytes_sync
    let t = std::time::Instant::now();
    let test_path = "/data/local/tmp/de_diag_test.txt";
    sync::push_bytes_sync(serial, b"hello world 12345", test_path, 0o100644)
        .await
        .expect("push_bytes_sync with 0o100644");
    let (got, trunc) = sync::pull_bytes_sync(serial, test_path, 1024).await.expect("pull_bytes_sync");
    assert!(!trunc);
    assert_eq!(got, b"hello world 12345");
    device_explorer_lib::adb::shell::delete_items(serial, &[test_path.to_string()], false).await.unwrap();
    println!("[OK] push_bytes_sync + pull_bytes_sync ({}ms)", t.elapsed().as_millis());
}
