// Cache la fenêtre console Windows au lancement d'Athéna (debug et release)
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

fn main() {
    athena_desktop_lib::run()
}
