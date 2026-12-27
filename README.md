<p align="center">
  <img src="assets/banner.svg" alt="Device Explorer — Blazing-Fast Native ADB Explorer & Android Developer Suite" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Natxus0898/Device-Explorer/releases/latest">
    <img src="https://img.shields.io/github/v/release/Natxus0898/Device-Explorer?style=for-the-badge&color=6366f1&label=Release" alt="Latest Release" />
  </a>
  <a href="https://github.com/Natxus0898/Device-Explorer/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/Natxus0898/Device-Explorer/ci.yml?branch=main&style=for-the-badge&label=CI" alt="Build CI" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge" alt="License: MIT" />
  </a>
  <img src="https://img.shields.io/badge/Rust-2021-f97316?style=for-the-badge&logo=rust&logoColor=white" alt="Rust" />
  <img src="https://img.shields.io/badge/Tauri-v2-24c8db?style=for-the-badge&logo=tauri&logoColor=white" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/React-19-61dafb?style=for-the-badge&logo=react&logoColor=0b1120" alt="React 19" />
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-0078d4?style=for-the-badge&logo=windows&logoColor=white" alt="Windows" />
</p>

<p align="center">
  <strong>Stop waiting for <code>adb.exe</code> to spawn on every click.</strong><br />
  Device Explorer talks directly to the ADB daemon over raw TCP (<code>127.0.0.1:5037</code>) using the binary <code>sync:</code> protocol — delivering Android Studio-grade responsiveness in a lightweight, native Rust + Tauri v2 desktop suite.
</p>

<p align="center">
  <img src="assets/demo.gif" alt="Device Explorer 15-Second Demo — File Explorer, Live Mirror & DDMS Layout Inspector" width="100%" />
  <br />
  <sub><em>15-second walkthrough: Sub-25ms TCP file browsing → Live Screen Mirroring → Command Palette (Ctrl+K) → Authentic DDMS Hierarchy Viewer</em></sub>
</p>

---

## 📸 Visual Tour

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/slide-1-workspace.png" alt="Main Workspace + Device Dashboard" width="100%" />
      <br />
      <strong>Main Workspace &amp; Live Dashboard</strong><br />
      <sub>Virtualized file explorer (24ms TCP <code>sync:LIST</code>) paired with single-round-trip Battery, RAM &amp; Storage telemetry.</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/slide-3-mirror-palette.png" alt="Live Screen Mirroring + Command Palette" width="100%" />
      <br />
      <strong>Live Screen Mirror &amp; Command Palette</strong><br />
      <sub>Low-lag H.264 mirroring with direct touch/swipe forwarding alongside the keyboard-first <code>Ctrl+K</code> launcher.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src="assets/slide-2-ddms-layout.png" alt="Authentic DDMS Hierarchy Viewer + Layout Inspector" width="100%" />
      <br />
      <strong>Authentic DDMS Hierarchy Viewer (<code>monitor.bat</code> JDWP ViewDebug Protocol)</strong><br />
      <sub>Interactive pan/zoom tree graph, sibling-relative <strong>Measure / Layout / Draw</strong> traffic-light dots, Screen &amp; Wireframe preview, minimap, and categorized View Properties.</sub>
    </td>
  </tr>
</table>

---

## ⚡ Why Device Explorer Exists

Most third-party ADB explorers on Windows shell out to a brand-new `adb.exe` subprocess for every directory click, file stat, and transfer. On Windows, process creation + antivirus scanning + socket teardown adds **300–1,100 ms of dead latency** to every single interaction.

**Device Explorer eliminates the subprocess tax completely.** Its Rust backend connects straight to the local ADB daemon over TCP (`127.0.0.1:5037`), speaking the native binary `sync:` protocol (`LIST`, `STAT`, `RECV`, `SEND`) and event-driven `host:track-devices-l` streams. The result: **sub-15 ms folder navigation**, zero-polling hot-plug detection, and direct device-to-device memory streaming — all inside a tiny native app.

### 🏁 Performance Comparison

| Metric | **Device Explorer (Direct TCP `sync:`)** | Traditional Subprocess ADB Explorers |
| :--- | :--- | :--- |
| **Directory Listing (`LIST`)** | **< 15 ms** (binary `sync:LIST` over TCP) | 300 – 1,100 ms (`adb.exe shell ls -la`) |
| **Device Hot-Plug Detection** | **Instant, 0% CPU** (`host:track-devices-l`) | Polling `adb devices` every 1–3 s |
| **Device-to-Device Copy** | **Direct RAM stream** (`RECV` → `SEND`) | Pull to PC temp disk → push back |
| **Batch Operations** | **Single round-trip** (`mkdir -p`, `rm -rf`, `mv`) | N sequential `adb.exe` spawns |
| **Large Folder Rendering** | **60 FPS virtualized** (`@tanstack/react-virtual`) | DOM freezes past ~1,000 entries |
| **Memory Footprint** | **Native WebView2 + Rust** (~40–70 MB) | Electron / JVM (~350 MB – 1.5 GB+) |

---

## ✨ Feature Showcase

### 📂 Multi-Device File Explorer
- **Side-by-Side Split Panels & Multi-Tabs**: Inspect multiple Android devices or directories simultaneously with independent navigation history, bookmarks, and quick-jump paths.
- **Native Drag & Drop**: Drag files directly from Windows Explorer onto any device panel, or drag between device tabs/panels to copy (`Ctrl`) or move.
- **Instant Filtering & Deep Search**: Zero-latency client-side filtering (`Ctrl+F`) plus recursive on-device search (`Ctrl+Shift+F`) and inline file preview (`Space`).
- **Root (`su`) Support & Permissions**: Toggle root mode per panel, inspect/edit POSIX permissions (`chmod`), and handle symlinks cleanly.

### 📺 Low-Lag H.264 Screen Mirroring
- **Hardware-Accelerated Live Stream**: Streams H.264 video directly from the device with crisp framing and responsive touch/key injection.
- **Instant Screenshots & Controls**: Capture lossless PNGs or interact with your physical device without taking your hands off the keyboard.

### 🧩 Authentic DDMS Hierarchy Viewer & Layout Inspector
- **Real `monitor.bat` JDWP ViewDebug Protocol**: Speaks binary JDWP/DDM (`track-jdwp` → `VULW` / `VURT` / `VUOP`) over TCP for debuggable apps, with automatic `dumpsys` and `uiautomator` fallback for release/system apps.
- **Interactive Visual Tree Graph**: Left-to-right pan/zoom node-link canvas with cubic Bézier connectors, floating minimap, sibling-relative **Measure / Layout / Draw** traffic-light performance dots, and live actions (**Profile Nodes**, **Display View** with Padding/Margin/Baseline overlays, **Invalidate**, **Request Layout**, **Dump Display List**).
- **Categorized Properties & Wireframe Preview**: Collapsible `PropertyViewer` categories (`layout`, `measurement`, `drawing`, `padding`, `text`, `focus`, `scrolling`), interactive Screen & Wireframe (`LayoutViewer`) overlay, and XML/JSON export.

### 📸 Timestamped Device Snapshots & Layout Regression Diffing
- **One-Click Synchronized Capture (`Ctrl+Shift+S`)**: Captures a matching-timestamp snapshot bundle containing a lossless **PNG screenshot**, raw **hierarchy XML**, parsed **structured JSON**, and full **build metadata** (device model, Android OS/API level, build display & type, active package/activity, screen resolution, and density).
- **Portable `.zip` Bundle Export**: Export any saved snapshot as a self-contained `.zip` archive — ready to attach to bug reports, PRs, or QA regression tickets.
- **Visual & Structural Regression Diffing**: Compare any two snapshots across builds using interactive **Split-Slider** and **Onion-Skin** visual overlays alongside **structural hierarchy diffing** to immediately spot added/removed views, shifted bounds, and property regressions.

### 📦 Package Manager
- **Full App Inventory & Runtime Permissions**: Browse User and System packages with instant search, version info, APK path, and 1-click **`pm grant` / `pm revoke`** runtime permission toggles.
- **One-Click Actions**: Install `.apk` / `.xapk` bundles, extract/pull APKs to PC, launch main activity, force-stop, clear data, disable/enable, or uninstall.

### 📜 Live Streaming Logcat
- **Real-Time Ring-Buffered Stream**: Virtualized non-UTF-8-safe `logcat` streaming over TCP without dropping frames or locking up the UI.
- **Precision Filtering**: Filter by buffer (`main`/`system`/`crash`/`events`/`radio`), log level (`V / D / I / W / E / F`), tag, PID/package, or free-text search, with pause, buffer-specific clear, and native `.log` export.

### 💻 Interactive ADB Shell & Intent Lab
- **Built-In Device Terminal**: Run shell commands directly against the active device with command history, 30s timeout protection, quick presets, and root toggle.
- **Intent, Deep Link & Broadcast Lab**: Fire `am start`, `am broadcast`, `am startservice`, and `am start-foreground-service` with URI, MIME type, component, category, and typed extras (`string`/`int`/`bool`/`float`).

### 📊 Device Dashboard, Live Profiler & Diagnostics
- **Single-Round-Trip Telemetry**: Battery health/temperature, RAM utilization, storage partitions, Android OS/SDK/ABI, IP address, and display metrics.
- **Live Process, Memory & Jank Profiler**: Real-time CPU%/RSS process monitor with per-app `dumpsys meminfo` breakdown (Java/Native/Graphics/Code), `dumpsys gfxinfo` 16.6ms frame-jank percentiles (`p50`/`p90`/`p95`/`p99`), and 1-click Force GC (`HPGC`) / Force Stop.
- **Screen Recording (`.mp4`), Bugreport (`.zip`) & ANR Pull**: Record `.mp4` directly from the mirror toolbar with clean `SIGINT` finalization, stream `bugreportz -s` directly to PC, and pull the latest ANR trace in one click.

### 📡 Bulletproof Wireless ADB & Port Tunnels
- **Auto-Reconnect Watchdog**: Automatically detects `offline` Wi-Fi transports, reaps stale connections (`host:disconnect`), and reconnects with exponential backoff (`1s → 30s`) while pulsing the TopBar Device Pill and auto-refreshing errored file tabs on recovery.
- **Android 11+ Pairing, mDNS Discovery & 1-Click USB → Wi-Fi**: Pair via `host:pair`, discover `_adb-tls-connect._tcp` services via `host:mdns:services`, save endpoints with per-device auto-reconnect, and promote USB devices to Wi-Fi in one click.
- **Port Forwarding & Reverse Tunnels**: Native TCP `forward` (`PC → Device`) and `reverse` (`Device → PC`) tunnel manager with 1-click presets (`Metro :8081`, `Vite :5173`, `API :3000`, `Chrome DevTools :9222`).

### ⌘ Command Palette (`Ctrl+K`) & Session Persistence
- **Keyboard-First Workflow**: Press `Ctrl+K` anywhere to jump to panels, trigger device actions, switch dock views, connect wireless devices, or run power commands in milliseconds.
- **Zero-Flash Startup & Full State Remembrance**: Automatically remembers your window position, size, maximized state, open tabs per device, sidebar, active dock, and theme across restarts.

---

## 🔒 Compatibility: Production vs. Debug Builds vs. Rooted

Device Explorer works out of the box on **stock, unrooted production (`user`) devices** over standard USB or Wireless ADB. Features that depend on Android's JDWP debug bridge or root privileges automatically detect device capabilities and degrade gracefully.

| Feature | Unrooted Production (`user`) | Debuggable App (`debuggable=true`) | Rooted (`su` / `adb root`) |
| :--- | :---: | :---: | :---: |
| **File Explorer** (`/sdcard`, `/storage`, transfers) | ✅ Full | ✅ Full | ✅ Full |
| **Live Mirror** (H.264 stream, touch & key input) | ✅ Full | ✅ Full | ✅ Full |
| **Logcat** (live streaming, level/tag/PID filter) | ✅ Full | ✅ Full | ✅ Full |
| **Shell** (interactive ADB terminal) | ✅ Full (`shell` UID) | ✅ Full (`shell` + `run-as`) | ✅ Full (`root` UID 0) |
| **Package Manager** (list, install, pull APK, clear, stop) | ✅ Full | ✅ Full | ✅ Full (incl. protected APKs) |
| **Dashboard** (Battery, RAM, Storage, display telemetry) | ✅ Full | ✅ Full | ✅ Full |
| **UIAutomator Layout Inspector** (hierarchy & wireframe) | ✅ Full | ✅ Full | ✅ Full |
| **`dumpsys` App View Tree** | ⚠️ Partial (window/OEM-dependent) | ✅ Full | ✅ Full (all apps & system UI) |
| **Device Snapshots & Diff** (PNG/XML/JSON, `.zip`, Split/Onion-Skin) | ✅ Full (UIAutomator / `dumpsys`) | ✅ Full (enriched via JDWP) | ✅ Full (all apps & system UI) |
| **DDMS JDWP `[M][L][D]` Profiling & PropertyViewer** | ❌ Unavailable *(auto-falls back)* | ✅ Full *(target debuggable app)* | ✅ Full *(all processes on `userdebug`/`eng` or `ro.debuggable=1`)* |
| **Root `/data/data` Browsing & Full Permission Lint** | ⚠️ Lint only (`/data/data` blocked) | ⚠️ Lint + own app via `run-as` | ✅ Full (`/data/data`, `chmod`, full audit) |

> **Note:** On unrooted production builds, inspecting a release app automatically falls back from JDWP ViewDebug (`VULW`/`VURT`/`VUOP`) to `dumpsys` and `uiautomator`, so you still get visual trees, bounds, wireframes, and timestamped regression snapshots without needing root.

---

## 🏗️ Architecture

```mermaid
flowchart LR
    subgraph UI["Frontend — React 19 + TypeScript + Tailwind CSS v4"]
        A[Multi-Panel Virtualized Explorer<br/>@tanstack/react-virtual] --> S[Zustand State Store]
        B[DevTools Dock<br/>Mirror · Layout · Logcat · Shell · Packages] --> S
        C[Command Palette & Shortcuts] --> S
    end

    subgraph Core["Native Backend — Rust + Tauri v2 (Tokio Async)"]
        T[Tauri IPC Commands & Event Streams]
        P[Direct ADB TCP Client<br/>protocol.rs · sync.rs · ddms.rs · mirror.rs · layout.rs · shell.rs]
        Q[Async Task Manager<br/>Progress · Cancel · Device-to-Device Stream]
        T --> P
        T --> Q
        Q --> P
    end

    subgraph ADB["Local ADB Daemon — 127.0.0.1:5037"]
        D[(adbd Server<br/>track-devices-l · sync: · jdwp: · exec: · shell:)]
    end

    subgraph Devices["Connected Android Devices"]
        M1[USB Device / Emulator]
        M2[Wireless ADB Device]
    end

    S <-->|IPC & Events| T
    P <==>|Raw TCP Binary Protocol| D
    D <--> M1
    D <--> M2
```

---

## 🚀 Quick Start

### Option 1: Download Pre-Built Installer (Recommended)

Grab the latest Windows release directly from **[GitHub Releases](https://github.com/Natxus0898/Device-Explorer/releases/latest)**:

- **NSIS Setup (`Device Explorer_*_x64-setup.exe`)** — Fast per-user Windows installer.
- **MSI Installer (`Device Explorer_*_x64_en-US.msi`)** — Enterprise-friendly Windows Installer package.
- **Portable (`Device-Explorer-windows-x64-portable.exe`)** — Zero-install standalone executable.

> **Prerequisite:** Make sure Android Platform Tools (`adb`) is installed and running (or available in your `PATH`), and USB Debugging is enabled on your Android device.

### Option 2: Build from Source

#### Prerequisites
- [Bun](https://bun.sh/) (`>= 1.1`)
- [Rust](https://rustup.rs/) (`stable` toolchain)
- [Tauri v2 Windows prerequisites](https://v2.tauri.app/start/prerequisites/#windows) (MSVC Build Tools & WebView2)

#### Run in Development Mode
```powershell
git clone https://github.com/Natxus0898/Device-Explorer.git
cd Device-Explorer
bun install
bun run tauri dev
```

#### Build Production Installers
```powershell
bun run tauri build --bundles nsis,msi
```

#### Run Tests
```powershell
cd src-tauri
cargo test --lib

# Live device E2E & latency benchmark (requires a connected ADB device):
cargo test --test live_device_e2e -- --nocapture
```

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + K` | Open Command Palette |
| `Ctrl + L` | Focus directory path bar |
| `Ctrl + F` | Filter current folder instantaneously |
| `Ctrl + Shift + F` | Open recursive device search |
| `Ctrl + Shift + S` | Capture timestamped device snapshot (PNG + XML + JSON + metadata) |
| `F5` | Force refresh active tab |
| `Alt + Left` / `Alt + Right` | Navigate Back / Forward |
| `Alt + Up` or `Backspace` | Go to parent directory |
| `Ctrl + T` / `Ctrl + W` | Open new tab / Close active tab |
| `Ctrl + Shift + T` | Reopen last closed tab |
| `Ctrl + Shift + N` | Create new folder |
| `Ctrl + C` / `Ctrl + X` / `Ctrl + V` | Copy / Cut / Paste selected items |
| `F2` | Rename selected file or folder |
| `Delete` | Delete selected items |
| `Space` | Quick-preview selected file |

---

## 👨‍💻 Author & Credits

Designed, architected, and crafted by **[Natxus0898](https://github.com/Natxus0898)**.

- **Repository:** [https://github.com/Natxus0898/Device-Explorer](https://github.com/Natxus0898/Device-Explorer)
- **Issues & Feature Requests:** [GitHub Issues](https://github.com/Natxus0898/Device-Explorer/issues)
- **License:** Released under the [MIT License](LICENSE) — `Copyright (c) 2026 Natxus0898`.

<p align="center">
  If Device Explorer saves you time every day, consider giving the repo a ⭐ on GitHub!
</p>
