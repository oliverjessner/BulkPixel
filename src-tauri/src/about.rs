//! Retain native menu requests until the shared frontend modal can consume them.

use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
pub(crate) struct AboutState(AtomicBool);

impl AboutState {
    #[cfg(target_os = "macos")]
    fn request(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub(crate) fn take(&self) -> bool {
        self.0.swap(false, Ordering::SeqCst)
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn install(
    app: &tauri::AppHandle,
    menu: &tauri::menu::Menu<tauri::Wry>,
) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::{Emitter, Manager};
    const MENU_ID: &str = "bulkpixel.about";
    let items = menu.items()?;
    let app_menu = items
        .first()
        .and_then(|item| item.as_submenu())
        .ok_or("The macOS application menu is unavailable.")?;
    let name = app
        .config()
        .product_name
        .as_deref()
        .unwrap_or(&app.package_info().name);
    let item =
        tauri::menu::MenuItem::with_id(app, MENU_ID, format!("About {name}"), true, None::<&str>)?;
    app_menu.remove_at(0)?;
    app_menu.insert(&item, 0)?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == MENU_ID {
            app.state::<AboutState>().request();
            super::focus_main_window(app);
            if let Err(error) = app.emit_to("main", "show-about", ()) {
                eprintln!("failed to signal the About modal: {error}");
            }
        }
    });
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn retains_and_coalesces_about_requests_until_consumed() {
        let state = AboutState::default();
        assert!(!state.take());
        state.request();
        state.request();
        assert!(state.take());
        assert!(!state.take());
        state.request();
        assert!(state.take());
    }
}
