use device_explorer_lib::adb::{devices, snapshot};

#[tokio::test]
async fn test_live_capabilities_and_snapshot() {
    let devs = devices::list_devices().await.expect("list_devices");
    let Some(dev) = devs.iter().find(|d| d.state == "device") else {
        println!("[SKIP] no online device");
        return;
    };
    let serial = &dev.serial;
    println!("[LIVE] Device: {} ({})", dev.model, serial);

    let caps = snapshot::get_device_capabilities(serial)
        .await
        .expect("get_device_capabilities");
    println!("[OK] Capabilities: {:?}", caps);
    assert!(!caps.build_type.is_empty());

    let meta = snapshot::capture_and_save_snapshot(serial, "e2e-verify", "ddms")
        .await
        .expect("capture_and_save_snapshot");
    println!(
        "[OK] Saved snapshot: id={} ts={} pkg={} nodes={} source={}",
        meta.id, meta.timestamp_iso, meta.active_package, meta.node_count, meta.source
    );
    assert!(meta.node_count > 0);

    let loaded = snapshot::load_snapshot(&meta.id).await.expect("load_snapshot");
    assert_eq!(loaded.meta.id, meta.id);
    assert!(!loaded.capture.screenshot_base64.is_empty());

    let zip_path = std::env::temp_dir().join(format!("{}.zip", meta.id));
    snapshot::export_snapshot_bundle(&meta.id, zip_path.to_str().unwrap())
        .await
        .expect("export_snapshot_bundle");
    let zip_size = std::fs::metadata(&zip_path).expect("zip exists").len();
    println!("[OK] Exported snapshot ZIP: {} bytes", zip_size);
    assert!(zip_size > 1000);

    let _ = std::fs::remove_file(&zip_path);
    snapshot::delete_snapshot(&meta.id).await.expect("delete_snapshot");
    println!("[PASS] Live capabilities + snapshot save/load/zip/delete verified!");
}
