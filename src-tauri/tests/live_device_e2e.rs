use std::time::Instant;
use tokio_util::sync::CancellationToken;

use device_explorer_lib::adb::{devices, shell, sync};

#[tokio::test]
async fn live_device_e2e_and_benchmark() {
    let t0 = Instant::now();
    let devs = devices::list_devices().await.expect("list_devices failed");
    let list_devs_ms = t0.elapsed().as_millis();
    println!("[BENCH] list_devices (native TCP): {}ms ({} device(s))", list_devs_ms, devs.len());

    let Some(dev) = devs.iter().find(|d| d.state == "device") else {
        println!("[SKIP] No online ADB device connected.");
        return;
    };
    let serial = &dev.serial;
    println!("[INFO] Testing on live device: {} ({})", dev.model, serial);

    // 1. Benchmark native binary sync:LIST vs shell ls -la
    let t_sync = Instant::now();
    let sd_entries = sync::list_directory_sync(serial, "/storage/emulated/0")
        .await
        .expect("sync:LIST /storage/emulated/0 failed");
    let sync_ms = t_sync.elapsed().as_millis();
    println!(
        "[BENCH] sync:LIST /storage/emulated/0: {}ms ({} entries)",
        sync_ms,
        sd_entries.len()
    );
    assert!(!sd_entries.is_empty(), "Expected entries in /storage/emulated/0");

    // Repeat 5 times to measure warm TCP sync:LIST latency
    let mut warm_times = Vec::new();
    for _ in 0..5 {
        let ts = Instant::now();
        let _ = sync::list_directory_sync(serial, "/storage/emulated/0").await.unwrap();
        warm_times.push(ts.elapsed().as_millis());
    }
    println!("[BENCH] 5x sync:LIST /storage/emulated/0: {:?} ms", warm_times);

    // 2. Benchmark shell ls -la over TCP (root `/`)
    let t_root = Instant::now();
    let root_entries = shell::list_directory_shell(serial, "/", false)
        .await
        .expect("list_directory_shell / failed");
    println!(
        "[BENCH] TCP shell ls -la /: {}ms ({} entries)",
        t_root.elapsed().as_millis(),
        root_entries.len()
    );
    assert!(!root_entries.is_empty());

    // 3. Benchmark single-round-trip Dashboard
    let dash = shell::get_dashboard_info(serial)
        .await
        .expect("get_dashboard_info failed");
    println!(
        "[BENCH] Dashboard (single round-trip): {}ms | Model={} Android={} API={} Batt={}% RAM={}MB Partitions={}",
        dash.elapsed_ms,
        dash.model,
        dash.android_version,
        dash.api_level,
        dash.battery_level,
        dash.ram_total_bytes / (1024 * 1024),
        dash.storage.len()
    );
    assert_ne!(dash.model, "Unknown");
    assert!(dash.ram_total_bytes > 0);

    // 4. Full CRUD + Binary Transfer E2E in /data/local/tmp/de_e2e_test
    let test_root = "/data/local/tmp/de_e2e_test";
    let _ = shell::delete_items(serial, &[test_root.to_string()], false).await;
    shell::create_folder(serial, test_root, false)
        .await
        .expect("create_folder failed");
    assert!(shell::path_exists(serial, test_root, false).await.unwrap());

    // Create file
    let empty_file = format!("{}/touched.txt", test_root);
    shell::create_file(serial, &empty_file, false)
        .await
        .expect("create_file failed");
    assert!(sync::stat_sync(serial, &empty_file).await.unwrap().is_some());

    // Push 256KB binary payload via sync:SEND
    let local_tmp = std::env::temp_dir().join("de_e2e_local_test");
    let _ = std::fs::remove_dir_all(&local_tmp);
    std::fs::create_dir_all(&local_tmp).unwrap();
    let src_file = local_tmp.join("payload.txt");
    let payload: Vec<u8> = (0..262_144u32).map(|i| b'A' + (i % 26) as u8).collect();
    std::fs::write(&src_file, &payload).unwrap();

    let remote_file = format!("{}/payload.txt", test_root);
    let token = CancellationToken::new();
    let t_push = Instant::now();
    let pushed = sync::push_file_sync(serial, &src_file, &remote_file, 0o644, &token, |_| {})
        .await
        .expect("push_file_sync failed");
    println!(
        "[BENCH] sync:SEND 256KB: {}ms ({} bytes)",
        t_push.elapsed().as_millis(),
        pushed
    );
    assert_eq!(pushed as usize, payload.len());

    // Pull in-memory preview (first 1024 bytes)
    let (preview_bytes, truncated) = sync::pull_bytes_sync(serial, &remote_file, 1024)
        .await
        .expect("pull_bytes_sync failed");
    assert_eq!(preview_bytes.len(), 1024);
    assert!(truncated);
    assert_eq!(&preview_bytes[..], &payload[..1024]);

    // Pull full file via sync:RECV and verify byte-for-byte
    let dst_file = local_tmp.join("downloaded.txt");
    let t_pull = Instant::now();
    let pulled = sync::pull_file_sync(serial, &remote_file, &dst_file, &token, |_| {})
        .await
        .expect("pull_file_sync failed");
    println!(
        "[BENCH] sync:RECV 256KB: {}ms ({} bytes)",
        t_pull.elapsed().as_millis(),
        pulled
    );
    assert_eq!(pulled as usize, payload.len());
    assert_eq!(std::fs::read(&dst_file).unwrap(), payload);

    // Rename (normal + case-only)
    let renamed = format!("{}/Payload.txt", test_root);
    shell::rename_item(serial, &remote_file, &renamed, false)
        .await
        .expect("case-only rename_item failed");
    assert!(sync::stat_sync(serial, &renamed).await.unwrap().is_some());

    // Copy & Move on device
    let sub_dir = format!("{}/sub", test_root);
    shell::create_folder(serial, &sub_dir, false).await.unwrap();
    shell::copy_on_device(serial, &[renamed.clone()], &sub_dir, false)
        .await
        .expect("copy_on_device failed");
    assert!(sync::stat_sync(serial, &format!("{}/Payload.txt", sub_dir)).await.unwrap().is_some());

    // Batch rename
    let b1 = format!("{}/a.txt", test_root);
    let b2 = format!("{}/b.txt", test_root);
    shell::batch_rename(serial, &[(empty_file, b1.clone()), (renamed, b2.clone())], false)
        .await
        .expect("batch_rename failed");
    assert!(sync::stat_sync(serial, &b1).await.unwrap().is_some());
    assert!(sync::stat_sync(serial, &b2).await.unwrap().is_some());

    // Cleanup remote and local
    shell::delete_items(serial, &[test_root.to_string()], false)
        .await
        .expect("cleanup delete_items failed");
    assert!(!shell::path_exists(serial, test_root, false).await.unwrap());
    let _ = std::fs::remove_dir_all(&local_tmp);
    println!("[PASS] All live E2E checks passed and cleaned up!");
}
