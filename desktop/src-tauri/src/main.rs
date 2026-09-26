//! The desktop app: a native window onto a team's AI Auto Scrum server.
//!
//! It holds no data and runs no server of its own. A team tool kept on one
//! PC would cut its owner off from the team, so the app asks once for the
//! team's server address, remembers it, and opens the workspace there -- the
//! same one the web version serves -- with the few things a browser tab
//! cannot do: its own icon and window, notifications from the system, and
//! opening at login.

// No console window beside the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::time::Duration;

use tauri::ipc::CapabilityBuilder;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

const WINDOW: &str = "main";

/// Where the server's address is kept between launches.
fn saved_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("server.txt"))
}

fn read_saved(app: &AppHandle) -> Option<Url> {
    let text = std::fs::read_to_string(saved_path(app)?).ok()?;
    parse_server(&text).ok()
}

/// A server address as typed, reduced to its origin. "scrum.example.com"
/// becomes https://scrum.example.com/ -- a team server on the internet is
/// served over HTTPS, and one on this machine is typed with its http://.
fn parse_server(address: &str) -> Result<Url, String> {
    let address = address.trim();
    if address.is_empty() {
        return Err("Enter your team's server address.".into());
    }
    let with_scheme = if address.contains("://") {
        address.to_string()
    } else {
        format!("https://{address}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| "That is not a web address.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("Use an address starting https:// (or http:// for this machine).".into());
    }
    Url::parse(&format!("{}/", url.origin().ascii_serialization())).map_err(|e| e.to_string())
}

/// Whether anything answers at the server's address. A connection is enough:
/// a request from this page to a server of another origin could not read the
/// answer anyway, and plain http would be refused from a secure page.
fn reachable(url: &Url) -> bool {
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
        return false;
    };
    (host, port)
        .to_socket_addrs()
        .map(|mut addresses| {
            addresses.any(|address| {
                TcpStream::connect_timeout(&address, Duration::from_secs(4)).is_ok()
            })
        })
        .unwrap_or(false)
}

/// Let the server's own pages show system notifications -- that one origin,
/// that one window, and nothing else. It cannot be written into the app's
/// configuration, since the address is only known once someone types it.
fn allow_notifications(app: &AppHandle, server: &Url) {
    let origin = server.origin().ascii_serialization();
    let identifier: String = origin
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let capability = CapabilityBuilder::new(format!("server-{identifier}"))
        .remote(format!("{origin}/*"))
        .window(WINDOW)
        .permission("notification:default");
    // Already granted on an earlier connect this session: nothing to do.
    let _ = app.add_capability(capability);
}

/// The app's own page, which asks for the server.
fn connect_page(query: &str) -> Url {
    // Where Tauri serves the bundled page: its own scheme on macOS, a
    // reserved host on Windows.
    let base = if cfg!(windows) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    Url::parse(&format!("{base}index.html{query}")).expect("a fixed address parses")
}

#[tauri::command]
async fn saved_server(app: AppHandle) -> Option<String> {
    read_saved(&app).map(|url| url.to_string())
}

#[tauri::command]
async fn reachable_server(address: String) -> bool {
    parse_server(&address).map(|url| reachable(&url)).unwrap_or(false)
}

/// Check, remember and allow a server. Returns the address to open.
#[tauri::command]
async fn connect(app: AppHandle, address: String) -> Result<String, String> {
    let url = parse_server(&address)?;
    if !reachable(&url) {
        return Err(format!(
            "Nothing answers at {}. Check the address, and that you are online.",
            url.host_str().unwrap_or_default()
        ));
    }
    let path = saved_path(&app).ok_or("There is nowhere to remember the server.")?;
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, url.as_str()).map_err(|e| e.to_string())?;
    allow_notifications(&app, &url);
    Ok(url.to_string())
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    // The standard menus first: without Edit, copy and paste stop working on a Mac.
    let menu = Menu::default(app)?;
    let at_login = app.autolaunch().is_enabled().unwrap_or(false);
    let server = Submenu::with_items(
        app,
        "Server",
        true,
        &[
            &MenuItem::with_id(app, "change-server", "Change Server…", true, None::<&str>)?,
            &MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?,
            &PredefinedMenuItem::separator(app)?,
            &CheckMenuItem::with_id(app, "at-login", "Open at Login", true, at_login, None::<&str>)?,
        ],
    )?;
    menu.append(&server)?;
    Ok(menu)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .invoke_handler(tauri::generate_handler![saved_server, reachable_server, connect])
        .setup(|app| {
            let handle = app.handle();
            if let Some(server) = read_saved(handle) {
                allow_notifications(handle, &server);
            }
            app.set_menu(build_menu(handle)?)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let window = app.get_webview_window(WINDOW);
            match event.id().as_ref() {
                "change-server" => {
                    if let Some(window) = window {
                        let _ = window.navigate(connect_page("?change"));
                    }
                }
                "reload" => {
                    if let Some(window) = window {
                        let _ = window.eval("location.reload()");
                    }
                }
                "at-login" => {
                    let launcher = app.autolaunch();
                    let _ = if launcher.is_enabled().unwrap_or(false) {
                        launcher.disable()
                    } else {
                        launcher.enable()
                    };
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("AI Auto Scrum could not start");
}
