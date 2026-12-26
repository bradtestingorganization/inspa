//! Spike #1462's end-to-end check of the window, compiled only with `--features smoke` (never shipped).
//!
//! On the launcher page it runs a script that records what the page can reach (`window.__TAURI__`, which
//! native commands are allowed), clicks a `target="_blank"` link and calls `window.open`, tries to leave
//! loopback, opens `INSPA_SMOKE_PROJECT` through the launcher API and moves to the editor URL; on the
//! editor page it checks that the page gets no native command. Results come back as navigations to
//! `/__smoke__/<name>?<json>`, which the navigation handler logs and cancels. Links that would open in the
//! browser are logged instead. At the end it closes the window (`INSPA_SMOKE_CLOSE=window`, the default)
//! or exits the app (`INSPA_SMOKE_CLOSE=exit`, the path Cmd-Q takes), so the process check can follow;
//! `INSPA_SMOKE_CLOSE=stay` leaves it open for test/death-orders.sh, which then kills things from outside.

use std::sync::OnceLock;
use tauri::{AppHandle, Manager, WebviewWindow};

static APP: OnceLock<AppHandle> = OnceLock::new();
static LAUNCHER: OnceLock<String> = OnceLock::new();

const COMMON: &str = r#"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = async (name, data) => { location.href = '/__smoke__/' + name + '?' + encodeURIComponent(JSON.stringify(data)); await sleep(400); };
const tryInvoke = async (cmd, args) => {
  try {
    const T = window.__TAURI__;
    if (!T || !T.core) return 'no __TAURI__.core';
    await Promise.race([T.core.invoke(cmd, args), sleep(1500).then(() => { throw new Error('still pending after 1.5 s (allowed: the dialog is open)'); })]);
    return 'ok';
  } catch (e) { return String(e && e.message || e).slice(0, 160); }
};
"#;

fn launcher_js(project: &str) -> String {
    format!(
        r#"(async () => {{ {COMMON}
  const T = window.__TAURI__;
  await report('launcher-globals', {{ tauri: typeof T, core: typeof (T && T.core), dialogOpen: typeof (T && T.dialog && T.dialog.open), opener: typeof (T && T.opener) }});
  await report('launcher-acl', {{
    'plugin:opener|open_url': await tryInvoke('plugin:opener|open_url', {{ url: 'https://example.com/' }}),
    'plugin:dialog|message': await tryInvoke('plugin:dialog|message', {{ message: 'x' }}),
    'plugin:window|close': await tryInvoke('plugin:window|close', {{}}),
    'plugin:dialog|open': await tryInvoke('plugin:dialog|open', {{ options: {{ directory: true, multiple: false, title: 'Open a folder' }} }}),
    open_in_chrome: await tryInvoke('open_in_chrome', {{ urls: ['file:///etc/hosts'] }}),
  }});
  const a = document.createElement('a'); a.href = 'https://github.com/login/device'; a.target = '_blank'; a.rel = 'noreferrer'; document.body.appendChild(a); a.click();
  await sleep(400);
  window.open('https://git-scm.com/downloads', '_blank');
  await sleep(400);
  location.href = 'https://example.com/top-level';
  await sleep(600);
  await report('still-on-launcher', {{ href: location.href }});
  const res = await fetch('/api/launcher/open', {{ method: 'POST', headers: {{ 'content-type': 'application/json' }}, body: JSON.stringify({{ path: {project} }}) }});
  const body = await res.json();
  await report('open', {{ status: res.status, editorUrl: body.editorUrl || null, error: body.error || null }});
  if (body.editorUrl) location.assign(body.editorUrl);
}})();"#
    )
}

/// A launcher page opened by an inspa:// link (#1669): read the confirmation, say what has focus, and with
/// `INSPA_SMOKE_PULL=open` press Open as a person would, and say which editor opened in a tab.
fn pull_js(press_open: bool) -> String {
    format!(
        r#"(async () => {{ {COMMON}
  let box = null;
  for (let i = 0; i < 150 && !box; i++) {{ box = document.querySelector('[data-testid=open-pull-confirm]'); if (!box) await sleep(200); }}
  const text = (id) => (document.querySelector('[data-testid=' + id + ']') || {{}}).textContent || null;
  await report('pull-confirm', {{ href: location.href, shown: !!box, repo: text('open-pull-repo'), branch: text('open-pull-branch'), author: text('open-pull-author'), fork: text('open-pull-fork'), warning: text('open-pull-warning'), focused: document.activeElement && document.activeElement.textContent }});
  if (!{press_open} || !box) return;
  document.querySelector('[data-testid=open-pull-open]').click();
  let tab = null;
  for (let i = 0; i < 900 && !tab; i++) {{ tab = document.querySelector('[data-testid=tab-frame]'); if (!tab) await sleep(200); }}
  await report('editor', {{ href: tab && tab.src, inTab: !!tab }});
  await report('done', {{}});
}})();"#
    )
}

fn editor_js() -> String {
    format!(
        r#"(async () => {{ {COMMON}
  await report('editor', {{ href: location.href, title: document.title, tauri: typeof window.__TAURI__, 'plugin:dialog|open': await tryInvoke('plugin:dialog|open', {{ options: {{}} }}), open_in_chrome: await tryInvoke('open_in_chrome', {{ urls: [] }}) }});
  await report('done', {{}});
}})();"#
    )
}

/// Called on every finished page load.
pub fn page_loaded(window: &WebviewWindow, url: &url::Url) {
    let _ = APP.set(window.app_handle().clone());
    let origin = url.origin().ascii_serialization();
    let first = LAUNCHER.get_or_init(|| origin.clone());
    let pull = url.query_pairs().any(|(k, v)| k == "pull" && v == "1");
    let js = if *first == origin && pull {
        eprintln!("[smoke] page loaded: {origin} with a pull request");
        let _ = window.eval(pull_js(std::env::var("INSPA_SMOKE_PULL").as_deref() == Ok("open")));
        return;
    } else if *first == origin && std::env::var("INSPA_SMOKE_MODE").as_deref() == Ok("pull") {
        eprintln!("[smoke] launcher-idle: {origin}");
        return;
    } else if *first == origin {
        let project = std::env::var("INSPA_SMOKE_PROJECT").unwrap_or_default();
        launcher_js(&serde_json::to_string(&project).unwrap())
    } else {
        editor_js()
    };
    eprintln!("[smoke] page loaded: {origin}");
    if let Err(e) = window.eval(js) {
        eprintln!("[smoke] eval failed: {e}");
    }
}

/// A `/__smoke__/` navigation: log it, cancel it, and act on `done`.
pub fn report(url: &url::Url) -> bool {
    let Some(name) = url.path().strip_prefix("/__smoke__/") else { return false };
    let data = url.query().map(|q| percent_decode(q)).unwrap_or_default();
    eprintln!("[smoke] {name}: {data}");
    if name == "done" {
        if let Some(app) = APP.get() {
            match std::env::var("INSPA_SMOKE_CLOSE").as_deref() {
                Ok("stay") => eprintln!("[smoke] staying open"),
                Ok("exit") => {
                    eprintln!("[smoke] app.exit(0)");
                    app.exit(0);
                }
                _ => {
                    eprintln!("[smoke] closing the window");
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.close();
                    }
                }
            }
        }
    }
    true
}

/// The "Inspa stopped" dialog is up (the death-order script waits for this line).
/// With `INSPA_SMOKE_DIED=restart` it then clicks Restart on the panel, as a person would.
pub fn died(app: &AppHandle) {
    eprintln!("[smoke] died dialog shown");
    if std::env::var("INSPA_SMOKE_DIED").as_deref() == Ok("restart") {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            if let Some(w) = app.get_webview_window("main") {
                eprintln!("[smoke] clicking Restart");
                let _ = w.eval("document.querySelector('button').click()");
            }
        });
    }
}

/// An inspa:// link was refused (the dialog is up).
pub fn refused(why: &str) {
    eprintln!("[smoke] link refused: {why}");
}

/// Instead of opening the browser: log the URL.
pub fn outside(_app: &AppHandle, url: &url::Url) -> bool {
    eprintln!("[smoke] would open in the default browser: {url}");
    true
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 3 <= bytes.len() {
            if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
