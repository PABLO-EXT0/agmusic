const COMMANDS: &[&str] = &[
    "loadAndPlay",
    "pause",
    "resume",
    "seek",
    "setVolume",
    "stop",
    "getPosition",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
