fn main() {
    #[cfg(target_os = "windows")]
    {
        // Give the Windows executable an 8 MB stack (matching Linux/macOS)
        // so deeply nested UI hierarchies and async futures can never hit 0xc00000fd.
        println!("cargo:rustc-link-arg=/STACK:8388608");
    }
    tauri_build::build()
}
