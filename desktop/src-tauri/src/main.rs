//! The desktop app: a native window onto a team's Arc server.
//!
//! It holds no data and runs no server of its own. A team tool kept on one
//! PC would cut its owner off from the team, so the app asks once for the
//! team's server address, remembers it, and opens the workspace there -- the
//! same one the web version serves -- with the few things a browser tab
//! cannot do: its own icon and window, notifications from the system,
//! opening at login, and updating itself.

// No console window beside the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use tauri::ipc::CapabilityBuilder;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::plugin::Builder as PluginBuilder;
use tauri::{AppHandle, Manager, State, Url};
#[cfg(target_os = "macos")]
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::UpdaterExt;

const WINDOW: &str = "main";

/// Only the bundled connect page and the last successfully verified workspace
/// may navigate inside the native window.
struct TrustedOrigin(Arc<RwLock<Option<String>>>);

fn navigation_is_allowed(url: &Url, workspace_origin: Option<&str>, debug: bool) -> bool {
    let bundled = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"));
    let development = debug
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1"))
        && url.port() == Some(1420);
    let workspace = workspace_origin.is_some_and(|origin| {
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && url.origin().ascii_serialization() == origin
    });
    bundled || development || workspace
}

/// Where the server's address is kept between launches.
fn saved_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("server.txt"))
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
    let mut url = Url::parse(&with_scheme).map_err(|_| "That is not a web address.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("Use an address starting https:// (or http:// for this machine).".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(
            "Enter the workspace web address, not your email or password. You will sign in next."
                .into(),
        );
    }
    if !address.contains("://")
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
    {
        let _ = url.set_scheme("http");
    }
    Url::parse(&format!("{}/", url.origin().ascii_serialization())).map_err(|e| e.to_string())
}

/// Check the workspace manifest before navigating or remembering an address.
/// A live TCP port used to accept any website, including unrelated login pages.
async fn verify_workspace(url: &Url) -> Result<(), String> {
    verify_workspace_with_timeout(url, Duration::from_secs(7)).await
}

async fn verify_workspace_with_timeout(url: &Url, timeout: Duration) -> Result<(), String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let wrong_site =
        "This address is not an Arc workspace. Use the link your team opens in a browser.";
    let offline = "We couldn't reach Arc. Check your internet connection, then try again.";
    let mut builder = reqwest::Client::builder()
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none());
    if matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|_| offline.to_string())?;
    let mut response = client
        .get(
            url.join("static/manifest.webmanifest")
                .map_err(|_| wrong_site.to_string())?,
        )
        .send()
        .await
        .map_err(|_| offline.to_string())?;
    if !response.status().is_success() {
        return Err(wrong_site.into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| offline.to_string())? {
        if body.len() + chunk.len() > 16384 {
            return Err(wrong_site.into());
        }
        body.extend_from_slice(&chunk);
    }
    let manifest: serde_json::Value =
        serde_json::from_slice(&body).map_err(|_| wrong_site.to_string())?;
    if matches!(manifest["name"].as_str(), Some("Arc" | "AI Auto Scrum"))
        && manifest["start_url"] == "/"
        && manifest["icons"].is_array()
    {
        Ok(())
    } else {
        Err(wrong_site.into())
    }
}

/// Only known, explicitly configured origins are candidates. A company email
/// is NOT proof of membership, and its domain is NOT a server address.
fn workspace_candidates(
    email: &str,
    saved: Option<Url>,
    directory: &serde_json::Value,
) -> Result<Vec<Url>, String> {
    let email = email.trim().to_ascii_lowercase();
    let parts: Vec<_> = email.split('@').collect();
    if email.len() > 254
        || parts.len() != 2
        || parts[0].is_empty()
        || email.chars().any(char::is_whitespace)
        || !parts[1].contains('.')
        || parts[1].split('.').any(|label| {
            label.is_empty()
                || label.starts_with('-')
                || label.ends_with('-')
                || !label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
    {
        return Err("Enter a valid email address to continue.".into());
    }
    let domain = parts[1];
    let personal = matches!(
        domain,
        "gmail.com"
            | "googlemail.com"
            | "outlook.com"
            | "hotmail.com"
            | "live.com"
            | "yahoo.com"
            | "icloud.com"
            | "me.com"
            | "aol.com"
            | "proton.me"
            | "protonmail.com"
    );
    let mut candidates = Vec::new();
    if !personal {
        if let Some(address) = directory["domains"][domain].as_str() {
            let url = parse_server(address)?;
            if url.scheme() != "https" {
                return Err("Your team's workspace needs a secure HTTPS address.".into());
            }
            candidates.push(url);
            // An explicit mapping must not silently open a different team.
            return Ok(candidates);
        }
    }
    if let Some(url) = saved {
        candidates.push(url);
    }
    if let Some(address) = directory["default"].as_str() {
        candidates.push(parse_server(address)?);
    }
    // Workspace hosts come only from the release's explicit configuration or
    // a previously verified workspace. Never guess a host from an email or
    // silently open a local service on the user's computer.
    candidates.dedup();
    Ok(candidates)
}

#[tauri::command]
async fn discover_workspace(app: AppHandle, email: String) -> Result<Option<String>, String> {
    let directory: serde_json::Value = serde_json::from_str(include_str!("../../workspaces.json"))
        .map_err(|_| "The workspace configuration could not be read.".to_string())?;
    for candidate in workspace_candidates(&email, read_saved(&app), &directory)? {
        if verify_workspace_with_timeout(&candidate, Duration::from_secs(2))
            .await
            .is_ok()
        {
            return Ok(Some(candidate.to_string()));
        }
    }
    Ok(None)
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

#[tauri::command]
async fn saved_server(app: AppHandle) -> Option<String> {
    read_saved(&app).map(|url| url.to_string())
}

#[tauri::command]
async fn reachable_server(address: String) -> Result<bool, String> {
    verify_workspace(&parse_server(&address)?).await?;
    Ok(true)
}

/// Check, remember and allow a server. Returns the address to open.
#[tauri::command]
async fn connect(
    app: AppHandle,
    trusted: State<'_, TrustedOrigin>,
    address: String,
) -> Result<String, String> {
    let url = parse_server(&address)?;
    verify_workspace(&url).await?;
    let path = saved_path(&app).ok_or("There is nowhere to remember the server.")?;
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, url.as_str()).map_err(|e| e.to_string())?;
    *trusted
        .0
        .write()
        .map_err(|_| "The workspace navigation state is unavailable.".to_string())? =
        Some(url.origin().ascii_serialization());
    allow_notifications(&app, &url);
    Ok(url.to_string())
}

/// Look for a newer version, and offer it. Installing waits for a yes: it
/// restarts the app, which must not happen under someone mid-sentence.
/// `say_if_none` is for the menu item, where silence would look broken.
async fn offer_update(app: AppHandle, say_if_none: bool) {
    let checked = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(error) => Err(error),
    };
    let update = match checked {
        Ok(Some(update)) => update,
        Ok(None) => {
            if say_if_none {
                app.dialog()
                    .message("You have the latest version.")
                    .title("Arc")
                    .show(|_| {});
            }
            return;
        }
        Err(_) => {
            if say_if_none {
                app.dialog()
                    .message("Could not check for updates. Check that you are online.")
                    .title("Arc")
                    .show(|_| {});
            }
            return;
        }
    };
    if !is_arc_update(&update.download_url) {
        if say_if_none {
            app.dialog()
                .message("This update uses a retired installer name. Install the current Arc installer instead.")
                .title("Arc update unavailable")
                .show(|_| {});
        }
        return;
    }
    let asking = app.clone();
    asking
        .dialog()
        .message(format!(
            "Arc {} is ready. Install it now? The app restarts to finish.",
            update.version
        ))
        .title("An update is ready")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Install and Restart".into(),
            "Later".into(),
        ))
        .show(move |yes| {
            if !yes {
                return;
            }
            tauri::async_runtime::spawn(async move {
                match update.download_and_install(|_, _| {}, || {}).await {
                    Ok(()) => app.restart(),
                    Err(_) => {
                        app.dialog()
                            .message("The update could not be installed. It will be offered again.")
                            .title("Arc")
                            .show(|_| {});
                    }
                }
            });
        });
}

/// The repository URL is retained for compatibility, not its retired artifacts.
/// Signed updates still need to be packaged under Arc's distribution identity.
fn is_arc_update(url: &Url) -> bool {
    let name = url
        .path_segments()
        .and_then(|mut parts| parts.next_back())
        .unwrap_or("");
    name == "Arc.app.tar.gz" || name.starts_with("Arc_")
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    // The standard menus first: without Edit, copy and paste stop working on a Mac.
    let menu = Menu::default(app)?;
    let at_login = app.autolaunch().is_enabled().unwrap_or(false);
    let arc = Submenu::with_items(
        app,
        "Options",
        true,
        &[
            &MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?,
            &MenuItem::with_id(
                app,
                "check-updates",
                "Check for Updates…",
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &CheckMenuItem::with_id(
                app,
                "at-login",
                "Open at Login",
                true,
                at_login,
                None::<&str>,
            )?,
        ],
    )?;
    menu.append(&arc)?;
    Ok(menu)
}

fn main() {
    let trusted_origin = Arc::new(RwLock::new(None));
    let navigation_origin = Arc::clone(&trusted_origin);
    let autostart = tauri_plugin_autostart::Builder::new().app_name("Arc");
    #[cfg(target_os = "macos")]
    let autostart = autostart.macos_launcher(MacosLauncher::LaunchAgent);
    tauri::Builder::default()
        .manage(TrustedOrigin(trusted_origin))
        .plugin(
            PluginBuilder::<tauri::Wry>::new("navigation-guard")
                .on_navigation(move |_, url| {
                    let origin = navigation_origin
                        .read()
                        .ok()
                        .and_then(|origin| origin.clone());
                    navigation_is_allowed(url, origin.as_deref(), cfg!(debug_assertions))
                })
                .build(),
        )
        // Register first: reopening Arc brings forward its existing window.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window(WINDOW) {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(autostart.build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            saved_server,
            reachable_server,
            discover_workspace,
            connect
        ])
        .setup(|app| {
            let handle = app.handle();
            if let Some(server) = read_saved(handle) {
                if let Ok(mut origin) = app.state::<TrustedOrigin>().0.write() {
                    *origin = Some(server.origin().ascii_serialization());
                }
                allow_notifications(handle, &server);
            }
            app.set_menu(build_menu(handle)?)?;
            // Only in a built app: a development build is never the one released.
            if !cfg!(debug_assertions) {
                tauri::async_runtime::spawn(offer_update(handle.clone(), false));
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let window = app.get_webview_window(WINDOW);
            match event.id().as_ref() {
                "reload" => {
                    if let Some(window) = window {
                        let _ = window.eval("location.reload()");
                    }
                }
                "check-updates" => {
                    tauri::async_runtime::spawn(offer_update(app.clone(), true));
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
        .expect("Arc could not start");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn addresses_are_normalized_without_accepting_credentials() {
        assert_eq!(
            parse_server("arc.example.com/signin").unwrap().as_str(),
            "https://arc.example.com/"
        );
        assert_eq!(
            parse_server("localhost:8000").unwrap().as_str(),
            "http://localhost:8000/"
        );
        assert_eq!(
            parse_server("http://127.0.0.1:8000/").unwrap().as_str(),
            "http://127.0.0.1:8000/"
        );
        assert!(parse_server("someone@gmail.com").is_err());
        assert!(parse_server("file:///etc/hosts").is_err());
        assert!(parse_server("").is_err());
    }

    #[test]
    fn native_navigation_stays_on_the_bundled_page_or_verified_workspace() {
        let workspace = "https://work.example.com";
        for allowed in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/index.html",
            "https://work.example.com/",
            "https://work.example.com/stories/1",
        ] {
            assert!(navigation_is_allowed(
                &Url::parse(allowed).unwrap(),
                Some(workspace),
                false
            ));
        }
        for blocked in [
            "https://attacker.example/",
            "https://work.example.com.attacker.example/",
            "https://user@work.example.com/",
            "javascript:alert(1)",
            "file:///etc/hosts",
            "http://localhost:1420/",
        ] {
            assert!(!navigation_is_allowed(
                &Url::parse(blocked).unwrap(),
                Some(workspace),
                false
            ));
        }
        assert!(navigation_is_allowed(
            &Url::parse("http://localhost:1420/").unwrap(),
            None,
            true
        ));
    }

    #[test]
    fn email_discovery_uses_known_origins_not_guessed_domains() {
        let directory = serde_json::json!({"domains": {"company.com": "https://work.company.com", "gmail.com": "https://wrong.example.com"}});
        let candidates = workspace_candidates(" Person@COMPANY.com ", None, &directory).unwrap();
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].as_str(), "https://work.company.com/");
        let candidates = workspace_candidates("person@gmail.com", None, &directory).unwrap();
        assert!(candidates.is_empty());
        let candidates = workspace_candidates("person@unmapped.com", None, &directory).unwrap();
        assert!(candidates
            .iter()
            .all(|url| url.host_str() != Some("unmapped.com")));
    }

    #[test]
    fn updates_cannot_restore_retired_installer_names() {
        for name in [
            "Arc.app.tar.gz",
            "Arc_0.1.2_aarch64.app.tar.gz",
            "Arc_0.1.2_x64-setup.exe",
        ] {
            assert!(is_arc_update(
                &Url::parse(&format!("https://example.com/{name}")).unwrap()
            ));
        }
        for name in [
            "AI%20Auto%20Scrum.app.tar.gz",
            "AI-Auto-Scrum_0.2.0.exe",
            "Other.app.tar.gz",
            "",
        ] {
            assert!(!is_arc_update(
                &Url::parse(&format!("https://example.com/{name}")).unwrap()
            ));
        }
    }

    #[test]
    fn saved_and_default_workspaces_and_invalid_emails() {
        let directory = serde_json::json!({"default": "https://arc.example.com", "domains": {}});
        let saved = parse_server("https://saved.example.com").unwrap();
        let candidates = workspace_candidates("person@gmail.com", Some(saved), &directory).unwrap();
        assert_eq!(candidates[0].host_str(), Some("saved.example.com"));
        assert_eq!(candidates[1].host_str(), Some("arc.example.com"));
        for email in [
            "",
            "gmail.com",
            "@gmail.com",
            "person@@gmail.com",
            "a@../",
            "a@-bad.com",
            "a b@gmail.com",
        ] {
            assert!(workspace_candidates(email, None, &directory).is_err());
        }
        assert!(workspace_candidates(
            "person@company.com",
            None,
            &serde_json::json!({"domains": {"company.com": "http://company.com"}})
        )
        .is_err());
        assert!(
            serde_json::from_str::<serde_json::Value>(include_str!("../../workspaces.json"))
                .is_ok()
        );
    }

    // Exercise the actual native HTTP check without contacting a team server.
    fn check_response(status: &str, body: &str) -> Result<(), String> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        let response = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = [0; 4096];
            let count = socket.read(&mut request).unwrap();
            assert!(String::from_utf8_lossy(&request[..count])
                .starts_with("GET /static/manifest.webmanifest "));
            socket.write_all(response.as_bytes()).unwrap();
        });
        let result =
            tauri::async_runtime::block_on(verify_workspace(&Url::parse(&address).unwrap()));
        server.join().unwrap();
        result
    }

    #[test]
    fn opens_an_arc_workspace() {
        assert!(check_response(
            "200 OK",
            include_str!("../../../frontend/manifest.webmanifest")
        )
        .is_ok());
    }

    #[test]
    fn rejects_unrelated_sites_and_login_redirects() {
        for (status, body) in [
            ("200 OK", "<html>Sign in to another service</html>"),
            (
                "200 OK",
                r#"{"name":"Another app","start_url":"/","icons":[]}"#,
            ),
            ("302 Found", ""),
            ("404 Not Found", "{}"),
        ] {
            assert!(check_response(status, body)
                .unwrap_err()
                .contains("not an Arc workspace"));
        }
    }
}
