// Reuse the desktop icon and manifest without requiring the Windows SDK's rc.exe.
mod brand {
    include!("../../runner/build.rs");
    pub fn embed() {
        main()
    }
}
fn main() {
    println!("cargo:rerun-if-changed=../../dashboard/benchmark-studio.ico");
    println!("cargo:rerun-if-changed=../../runner/build.rs");
    println!("cargo:rerun-if-changed=../dist");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    brand::embed();
}
