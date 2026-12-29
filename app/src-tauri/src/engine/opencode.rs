//! OpenCode (opencode.ai): automatic via the signed-in `opencode` CLI (no API key needed!), OR
//! via an OpenCode API key for Go (monthly subscription) / Zen (prepaid balance) through the
//! OpenAI-compatible path. When no API key is entered on a computer and the `opencode` CLI is
//! installed, play runs automatically through `opencode run --format json --archived`.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use super::claude_code::{command, no_window};
use super::{Reply, Request};
use crate::chat::Usage as ChatUsage;
use crate::config::Config;

pub const ZEN: &str = "https://opencode.ai/inference";
pub const GO: &str = "https://opencode.ai/inference/go";
pub const DEFAULT_MODEL: &str = "deepseek-v4.1-flash";

/// Locate the `opencode` CLI binary on this computer.
pub fn find(cfg: &Config) -> Option<PathBuf> {
    if let Ok(p) = std::env::var("CK_OPENCODE") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    if !cfg.opencode_path.trim().is_empty() {
        let pb = PathBuf::from(cfg.opencode_path.trim());
        if pb.is_file() {
            return Some(pb);
        }
    }
    let names: &[&str] = if cfg!(windows) { &["opencode.exe", "opencode.cmd"] } else { &["opencode"] };
    let mut dirs_: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(h) = dirs::home_dir() {
        dirs_.push(h.join(".opencode").join("bin"));
        dirs_.push(h.join(".local").join("bin"));
        dirs_.push(h.join("bin"));
    }
    if let Ok(a) = std::env::var("LOCALAPPDATA") {
        dirs_.push(Path::new(&a).join("opencode").join("bin"));
    }
    dirs_.push(PathBuf::from("/opt/homebrew/bin"));
    dirs_.push(PathBuf::from("/usr/local/bin"));
    for d in dirs_ {
        for n in names {
            let p = d.join(n);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// True when OpenCode should run automatically through the local signed-in `opencode` CLI
/// (desktop, no explicit API key pasted, and `opencode` is installed).
pub fn use_cli(cfg: &Config) -> bool {
    !crate::config::mobile() && cfg.opencode_key.trim().is_empty() && find(cfg).is_some()
}

/// Read the signed-in OpenCode account label (never reads secrets).
/// Checks in order:
/// 1. OpenCode's local SQLite credential table (`opencode.db`, read-only, <1 ms, no subprocess).
/// 2. `opencode auth list --format json` (in a safe local dir, never `/`).
/// 3. Plain-text `opencode auth list` (ANSI-stripped, stdout + stderr).
pub fn account(cfg: &Config) -> Option<String> {
    account_status(cfg).0
}

/// Like `account`, plus an optional diagnostic message when sign-in wasn't detected.
pub fn account_status(cfg: &Config) -> (Option<String>, Option<String>) {
    if let Some(a) = account_from_db() {
        return (Some(a), None);
    }
    let Some(exe) = find(cfg) else {
        return (None, Some("OpenCode CLI binary wasn't found.".into()));
    };
    let safe_dir = crate::config::local_dir().join("opencode");
    let _ = std::fs::create_dir_all(&safe_dir);

    let mut jcmd = command(&exe);
    jcmd.args(["auth", "list", "--format", "json"]).current_dir(&safe_dir);
    no_window(&mut jcmd);
    if let Ok(out) = jcmd.output() {
        let stdout = String::from_utf8_lossy(&out.stdout);
        if let Some(a) = parse_auth_json(&stdout) {
            return (Some(a), None);
        }
    }

    let mut cmd = command(&exe);
    cmd.args(["auth", "list"]).current_dir(&safe_dir);
    no_window(&mut cmd);
    match cmd.output() {
        Ok(out) => {
            let combined = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            if let Some(a) = parse_auth_list(&combined) {
                return (Some(a), None);
            }
            let detail = crate::util::clip(combined.trim(), 180);
            let note = if detail.is_empty() {
                "No signed-in OpenCode account found yet.".into()
            } else {
                format!("opencode auth list returned: {detail}")
            };
            (None, Some(note))
        }
        Err(e) => (None, Some(format!("Couldn't run opencode auth list: {e}"))),
    }
}

fn opencode_db_paths() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        if !xdg.trim().is_empty() {
            out.push(PathBuf::from(xdg).join("opencode").join("opencode.db"));
        }
    }
    if let Some(h) = dirs::home_dir() {
        out.push(h.join(".local").join("share").join("opencode").join("opencode.db"));
    }
    if let Some(d) = dirs::data_local_dir() {
        out.push(d.join("opencode").join("opencode.db"));
    }
    out
}

/// Read only the non-secret display label/email from OpenCode's local SQLite store.
fn account_from_db() -> Option<String> {
    use rusqlite::{Connection, OpenFlags};
    for p in opencode_db_paths() {
        if !p.is_file() {
            continue;
        }
        let Ok(conn) = Connection::open_with_flags(&p, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX) else {
            continue;
        };
        if let Ok(label) = conn.query_row(
            "SELECT label FROM credential WHERE active = 1 AND label IS NOT NULL AND trim(label) != '' \
             ORDER BY CASE WHEN lower(integration_id) LIKE 'opencode%' THEN 0 ELSE 1 END, time_updated DESC LIMIT 1",
            [],
            |r| r.get::<_, String>(0),
        ) {
            if !label.trim().is_empty() {
                return Some(label.trim().to_string());
            }
        }
        if let Ok(email) = conn.query_row(
            "SELECT email FROM account WHERE email IS NOT NULL AND trim(email) != '' ORDER BY time_updated DESC LIMIT 1",
            [],
            |r| r.get::<_, String>(0),
        ) {
            if !email.trim().is_empty() {
                return Some(email.trim().to_string());
            }
        }
    }
    None
}

fn parse_auth_json(text: &str) -> Option<String> {
    let v: Value = serde_json::from_str(text.trim()).ok()?;
    let arr = v.as_array()?;
    let mut fallback: Option<String> = None;
    for item in arr {
        let is_oc = item["id"].as_str().unwrap_or("").to_lowercase().contains("opencode")
            || item["name"].as_str().unwrap_or("").to_lowercase().contains("opencode");
        if let Some(conns) = item["connections"].as_array() {
            for c in conns {
                let label = c["label"].as_str().map(str::trim).filter(|s| !s.is_empty());
                if is_oc {
                    return Some(label.unwrap_or("Signed in").to_string());
                }
                if fallback.is_none() {
                    fallback = Some(label.unwrap_or("Signed in").to_string());
                }
            }
        }
    }
    fallback
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for x in chars.by_ref() {
                    if x.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_auth_list(text: &str) -> Option<String> {
    let clean = strip_ansi(text);
    for line in clean.lines() {
        let l = line.trim();
        if l.is_empty() {
            continue;
        }
        let low = l.to_lowercase();
        if low.starts_with("opencode") && (low.contains("stored") || low.contains("active") || l.contains('@')) {
            let parts: Vec<&str> = l.split_whitespace().collect();
            if parts.len() >= 2 && parts[1] != "stored" {
                return Some(parts[1].to_string());
            }
            return Some("Signed in".to_string());
        }
    }
    None
}

/// Install the OpenCode CLI using the official installer.
pub fn install() -> Result<String, String> {
    let mut c = if cfg!(windows) {
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://opencode.ai/install.ps1 | iex"]);
        c
    } else {
        let mut c = Command::new("bash");
        c.args(["-c", "curl -fsSL https://opencode.ai/install | bash"]);
        c
    };
    no_window(&mut c);
    let out = c.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok("OpenCode is installed. Now sign in once via terminal.".into())
    } else {
        Err(format!("OpenCode didn't finish installing: {}", String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("")))
    }
}

/// Open a visible terminal running `opencode auth login`, so the player signs in automatically.
pub fn sign_in(cfg: &Config) -> Result<(), String> {
    let exe = find(cfg).ok_or("OpenCode wasn't found on this computer. Click 'Set up OpenCode for me' first.")?;
    if cfg!(windows) {
        return Command::new("cmd")
            .args(["/C", "start", "OpenCode", "cmd", "/K"])
            .arg(&exe)
            .args(["auth", "login"])
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string());
    }
    if cfg!(target_os = "macos") {
        let escaped = exe.display().to_string().replace('\'', "'\\''");
        let script = format!("tell app \"Terminal\"\nactivate\ndo script \"'{escaped}' auth login\"\nend tell");
        if Command::new("osascript").args(["-e", &script]).status().is_ok_and(|s| s.success()) {
            return Ok(());
        }
        // Fallback if macOS Automation permission for Terminal is blocked: open a .command script.
        let dir = crate::config::local_dir();
        let _ = std::fs::create_dir_all(&dir);
        let cmd_file = dir.join("sign-in-to-opencode.command");
        let body = format!("#!/bin/sh\nexec '{escaped}' auth login\n");
        std::fs::write(&cmd_file, body).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&cmd_file, std::fs::Permissions::from_mode(0o755));
        }
        return Command::new("open").arg(&cmd_file).spawn().map(|_| ()).map_err(|e| e.to_string());
    }
    Command::new("x-terminal-emulator")
        .arg("-e")
        .arg(&exe)
        .args(["auth", "login"])
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Turn `(plan, model)` into the `provider/model` ID that `opencode run --model` expects.
pub fn cli_model_id(plan: &str, model: &str) -> String {
    let m = model.trim();
    let m = if m.is_empty() { DEFAULT_MODEL } else { m };
    if m.contains('/') {
        return m.to_string();
    }
    if plan == "zen" || m.ends_with("-free") || m == "big-pickle" {
        format!("opencode/{m}")
    } else {
        format!("opencode-go/{m}")
    }
}

const OPENCODE_AGENT: &str = "campaign-keeper";

/// Write an isolated `opencode.json` with a primary `campaign-keeper` agent whose permissions deny
/// every tool (`*/*`), so the AI GM can never execute commands or touch files on disk.
fn prepare_agent_dir(sub: &str, system: &str) -> Result<PathBuf, String> {
    let key = session_id(system);
    let d = crate::config::local_dir().join("opencode").join(sub).join(key);
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let cfg = serde_json::json!({
        "agents": {
            OPENCODE_AGENT: {
                "description": "The Game Master in Campaign Keeper",
                "mode": "primary",
                "system": system,
                "permissions": [{ "action": "*", "resource": "*", "effect": "deny" }]
            }
        }
    });
    crate::util::atomic_write(&d.join("opencode.json"), serde_json::to_string_pretty(&cfg).unwrap_or_default().as_bytes())?;
    Ok(d)
}

fn valid_session_id(id: &str) -> bool {
    id.starts_with("ses_") && !id.contains(['/', '\\', '.', '\n', '\r'])
}

fn friendly_cli(text: &str) -> String {
    let t = text.to_lowercase();
    if t.contains("auth") || t.contains("login") || t.contains("unauthorized") || t.contains("401") {
        "OpenCode isn't signed in. Open Settings → OpenCode and click 'Sign in to OpenCode (terminal)…'.".into()
    } else if t.contains("quota") || t.contains("rate limit") || t.contains("limit") {
        format!("OpenCode limit reached: {}", crate::util::clip(text.trim(), 240))
    } else {
        format!("OpenCode CLI error: {}", crate::util::clip(text.trim(), 350))
    }
}

/// Parse one NDJSON line emitted by `opencode run --format json`.
fn apply_cli_event(line: &str, reply: &mut Reply, on_delta: &mut dyn FnMut(&str)) -> Option<String> {
    let v: Value = serde_json::from_str(line).ok()?;
    if let Some(sid) = v["sessionID"].as_str() {
        if !sid.is_empty() {
            reply.session = Some(format!("oc:{sid}"));
        }
    }
    match v["type"].as_str().unwrap_or("") {
        "text" => {
            if let Some(t) = v["part"]["text"].as_str() {
                if !t.is_empty() {
                    reply.text.push_str(t);
                    on_delta(t);
                }
            }
        }
        "step_finish" => {
            let p = &v["part"];
            if p["reason"].as_str() == Some("length") {
                reply.truncated = true;
            }
            let tok = &p["tokens"];
            if tok.is_object() {
                reply.usage.add(&ChatUsage {
                    input_tokens: tok["input"].as_u64().unwrap_or(0),
                    output_tokens: tok["output"].as_u64().unwrap_or(0),
                    cache_read_input_tokens: tok["cache"]["read"].as_u64().unwrap_or(0),
                    cache_creation_input_tokens: tok["cache"]["write"].as_u64().unwrap_or(0),
                });
            }
        }
        "error" => {
            let msg = v["error"]["message"].as_str().or_else(|| v["message"].as_str()).unwrap_or("OpenCode failed");
            return Some(msg.to_string());
        }
        _ => {}
    }
    None
}

/// Stream a GM turn through the signed-in `opencode` CLI (no API key needed).
pub fn stream(cfg: &Config, req: &Request, on_delta: &mut dyn FnMut(&str), cancel: &AtomicBool) -> Result<Reply, String> {
    let exe = find(cfg).ok_or("OpenCode wasn't found. Click 'Set up OpenCode for me' in Settings or paste an API key.")?;
    let sys = req.system.join("\n\n");
    let dir = prepare_agent_dir("gm", &sys)?;
    let model = cli_model_id(&cfg.opencode_plan, &cfg.opencode_model);
    // Only resume a session that started on this machine for this exact system prompt.
    let resume = req
        .session
        .as_deref()
        .and_then(|s| s.strip_prefix("oc:"))
        .filter(|id| valid_session_id(id) && dir.join(id).is_file());

    let mut cmd = command(&exe);
    cmd.args(["run", "--format", "json", "--archived", "--agent", OPENCODE_AGENT, "--model", &model]);
    if let Some(id) = resume {
        cmd.args(["--session", id]);
    }
    no_window(&mut cmd);

    let prompt = if resume.is_some() {
        req.messages.last().map(|(_, t)| t.clone()).unwrap_or_default()
    } else {
        req.messages.iter().map(|(r, t)| format!("<{r}>\n{t}\n</{r}>")).collect::<Vec<_>>().join("\n\n")
    };

    let mut child = cmd
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start OpenCode CLI: {e}"))?;

    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    std::thread::spawn(move || {
        let _ = stdin.write_all(prompt.as_bytes());
    });

    let stderr = child.stderr.take().ok_or("no stderr")?;
    let err_text = Arc::new(Mutex::new(String::new()));
    let et = err_text.clone();
    std::thread::spawn(move || {
        for l in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Ok(mut e) = et.lock() {
                e.push_str(&l);
                e.push('\n');
            }
        }
    });

    let stdout = child.stdout.take().ok_or("no stdout")?;
    let child = Mutex::new(child);
    let mut reply = Reply { model, ..Default::default() };
    let mut err: Option<String> = None;
    let cancelled = AtomicBool::new(false);
    let finished = AtomicBool::new(false);

    std::thread::scope(|scope| {
        scope.spawn(|| {
            while !finished.load(Ordering::Relaxed) {
                if cancel.load(Ordering::Relaxed) {
                    cancelled.store(true, Ordering::Relaxed);
                    if let Ok(mut c) = child.lock() {
                        let _ = c.kill();
                    }
                    return;
                }
                std::thread::sleep(Duration::from_millis(120));
            }
        });
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(e) = apply_cli_event(&line, &mut reply, on_delta) {
                err = Some(e);
            }
        }
        finished.store(true, Ordering::Relaxed);
    });

    let status = child.into_inner().map_err(|_| "child lost")?.wait().map_err(|e| e.to_string())?;
    if cancelled.load(Ordering::Relaxed) {
        return Err("stopped".into());
    }
    if let Some(e) = err {
        return Err(friendly_cli(&e));
    }
    if !status.success() && reply.text.trim().is_empty() {
        let e = err_text.lock().map(|s| s.clone()).unwrap_or_default();
        return Err(friendly_cli(if e.trim().is_empty() { "OpenCode exited with an error" } else { &e }));
    }
    if let Some(id) = reply.session.as_deref().and_then(|s| s.strip_prefix("oc:")) {
        if valid_session_id(id) {
            let _ = std::fs::write(dir.join(id), b"");
        }
    }
    Ok(reply)
}

/// One-shot helper call (keeper, condenser, referee, tilemap) through `opencode run`.
pub fn once(cfg: &Config, model: &str, system: &str, user: &str) -> Result<String, String> {
    let exe = find(cfg).ok_or("OpenCode wasn't found.")?;
    let dir = prepare_agent_dir("helper", system)?;
    let full_model = cli_model_id(&cfg.opencode_plan, if model.trim().is_empty() { &cfg.opencode_model } else { model });
    let mut cmd = command(&exe);
    cmd.args(["run", "--format", "json", "--archived", "--agent", OPENCODE_AGENT, "--model", &full_model]);
    no_window(&mut cmd);
    let prompt = user.to_string();
    let mut child = cmd
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start OpenCode CLI: {e}"))?;
    child.stdin.take().ok_or("no stdin")?.write_all(prompt.as_bytes()).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let mut reply = Reply::default();
    let mut err: Option<String> = None;
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if let Some(e) = apply_cli_event(line, &mut reply, &mut |_| {}) {
            err = Some(e);
        }
    }
    if let Some(e) = err {
        return Err(friendly_cli(&e));
    }
    if !out.status.success() && reply.text.trim().is_empty() {
        return Err(friendly_cli(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(reply.text.trim().to_string())
}

/// Fallback model list parsed from `opencode models` when the public HTTP catalog is unreachable.
pub fn cli_models(cfg: &Config, plan: &str) -> Vec<Model> {
    let Some(exe) = find(cfg) else { return Vec::new() };
    let mut cmd = command(&exe);
    cmd.arg("models");
    no_window(&mut cmd);
    let Ok(out) = cmd.output() else { return Vec::new() };
    parse_cli_models(&String::from_utf8_lossy(&out.stdout), plan)
}

fn parse_cli_models(text: &str, plan: &str) -> Vec<Model> {
    let want_prefix = if plan == "zen" { "opencode/" } else { "opencode-go/" };
    let mut out = Vec::new();
    for line in text.lines() {
        let l = line.trim();
        if let Some(id) = l.strip_prefix(want_prefix) {
            if !id.is_empty() {
                let free = id.ends_with("-free") || id == "big-pickle";
                out.push(Model {
                    id: id.to_string(),
                    name: id.to_string(),
                    free,
                    input: 0.0,
                    output: 0.0,
                    context: 0,
                    description: String::new(),
                });
            }
        }
    }
    out.sort_by(|a, b| (!a.free, a.name.to_lowercase()).partial_cmp(&(!b.free, b.name.to_lowercase())).unwrap());
    out
}

/// Load the model list from OpenCode's public HTTP catalog, falling back to the local CLI.
pub fn models_with_cli(cfg: &Config, plan: &str) -> Result<Vec<Model>, String> {
    match models(plan) {
        Ok(list) if !list.is_empty() => Ok(list),
        res => {
            let local = cli_models(cfg, plan);
            if !local.is_empty() {
                Ok(local)
            } else {
                res
            }
        }
    }
}

pub fn base(plan: &str) -> &'static str {
    if plan == "zen" {
        ZEN
    } else {
        GO
    }
}

/// Where chat requests go: every text model also works through this path.
pub fn chat_url(plan: &str) -> String {
    format!("{}/openai/v1", base(plan))
}

/// The settings `openai.rs` reads, filled in from the OpenCode ones.
pub fn as_openai(cfg: &Config) -> Config {
    let mut c = cfg.clone();
    c.engine = "other".into();
    c.other_url = chat_url(&cfg.opencode_plan);
    c.other_key = cfg.opencode_key.trim().to_string();
    let m = cfg.opencode_model.trim();
    c.other_model = if m.is_empty() { DEFAULT_MODEL.into() } else { m.to_string() };
    c
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub free: bool,
    /// Dollars per million tokens.
    pub input: f64,
    pub output: f64,
    pub context: u64,
    pub description: String,
}

/// The chat models a plan offers today. The list is public, so no key is needed.
pub fn models(plan: &str) -> Result<Vec<Model>, String> {
    let v: Value = ureq::get(&format!("{}/v1/models", base(plan)))
        .timeout(Duration::from_secs(30))
        .set("user-agent", &user_agent())
        .call()
        .map_err(|e| format!("Couldn't load OpenCode's model list: {e}"))?
        .into_json()
        .map_err(|e| format!("OpenCode's model list wasn't JSON: {e}"))?;
    Ok(parse_models(&v))
}

fn parse_models(v: &Value) -> Vec<Model> {
    let mut out: Vec<Model> = v["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["type"].as_str().unwrap_or("chat") == "chat")
        .filter_map(|m| {
            let id = m["id"].as_str()?.to_string();
            let input = m["cost"]["text"]["input"]["price"].as_f64().unwrap_or(0.0);
            let output = m["cost"]["text"]["output"]["price"].as_f64().unwrap_or(0.0);
            Some(Model {
                name: m["name"].as_str().unwrap_or(&id).to_string(),
                free: input == 0.0 && output == 0.0,
                input,
                output,
                context: m["limit"]["context"].as_u64().unwrap_or(0),
                description: m["description"].as_str().unwrap_or("").to_string(),
                id,
            })
        })
        .collect();
    out.sort_by(|a, b| (!a.free, a.name.to_lowercase()).partial_cmp(&(!b.free, b.name.to_lowercase())).unwrap());
    out
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Window {
    pub percent: f64,
    pub status: String,
    pub resets_at: String,
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Usage {
    /// False when the key works but has no Go subscription: it then pays from the Zen balance.
    pub go: bool,
    pub rolling: Option<Window>,
    pub weekly: Option<Window>,
    pub monthly: Option<Window>,
    pub note: String,
}

/// How much of the Go allowance is used. OpenCode has no API for the Zen balance, so a key
/// without Go gets a note pointing at the Console instead.
pub fn usage(key: &str) -> Result<Usage, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("Enter your OpenCode API key first.".into());
    }
    let r = ureq::get(&format!("{GO}/v1/usage"))
        .timeout(Duration::from_secs(30))
        .set("user-agent", &user_agent())
        .set("authorization", &format!("Bearer {key}"))
        .call();
    match r {
        Ok(resp) => {
            let v: Value = resp.into_json().map_err(|e| e.to_string())?;
            Ok(parse_usage(&v))
        }
        Err(ureq::Error::Status(401, _)) => Err("OpenCode didn't accept that key.".into()),
        Err(ureq::Error::Status(403, _)) => Ok(Usage {
            go: false,
            note: "This key has no Go subscription, so Zen models are paid from your OpenCode balance. See it under Billing in the OpenCode Console.".into(),
            ..Default::default()
        }),
        Err(ureq::Error::Status(c, resp)) => Err(format!("OpenCode reported an error ({c}): {}", crate::util::clip(&resp.into_string().unwrap_or_default(), 300))),
        Err(e) => Err(format!("Couldn't reach OpenCode: {e}")),
    }
}

fn parse_usage(v: &Value) -> Usage {
    let w = |k: &str| {
        let x = &v["usage"][k];
        x.is_object().then(|| Window {
            percent: x["percent"].as_f64().unwrap_or(0.0),
            status: x["status"].as_str().unwrap_or("").to_string(),
            resets_at: x["resetsAt"].as_str().unwrap_or("").to_string(),
        })
    };
    Usage { go: true, rolling: w("rolling"), weekly: w("weekly"), monthly: w("monthly"), note: String::new() }
}

pub fn user_agent() -> String {
    format!("campaign-keeper/{}", env!("CARGO_PKG_VERSION"))
}

/// One id per campaign, so OpenCode can keep a game's requests together (and Go accepts them).
pub fn session_id(campaign: &str) -> String {
    // FNV-1a: stable across builds, unlike the standard library's hasher.
    let mut h: u64 = 0xcbf29ce484222325;
    for b in campaign.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("ck-{h:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn settings_become_an_openai_request_on_the_chosen_plan() {
        let cfg = Config { engine: "opencode".into(), opencode_key: " k ".into(), opencode_plan: "go".into(), opencode_model: String::new(), ..Default::default() };
        let c = as_openai(&cfg);
        assert_eq!(c.engine, "other");
        assert_eq!(c.other_url, "https://opencode.ai/inference/go/openai/v1");
        assert_eq!(c.other_key, "k");
        assert_eq!(c.other_model, "deepseek-v4.1-flash");
        let zen = as_openai(&Config { opencode_plan: "zen".into(), opencode_model: "glm-5.3".into(), ..Default::default() });
        assert_eq!(zen.other_url, "https://opencode.ai/inference/openai/v1");
        assert_eq!(zen.other_model, "glm-5.3");
    }

    #[test]
    fn only_chat_models_are_listed_free_ones_first() {
        let v = json!({ "data": [
            { "id": "paid", "name": "Paid", "type": "chat", "cost": { "text": { "input": { "price": 1.0 }, "output": { "price": 2.0 } } }, "limit": { "context": 1000 } },
            { "id": "emb", "name": "Embed", "type": "embedding" },
            { "id": "big-pickle", "name": "Big Pickle", "type": "chat", "cost": { "text": { "input": { "price": 0 }, "output": { "price": 0 } } } },
        ]});
        let m = parse_models(&v);
        assert_eq!(m.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["big-pickle", "paid"]);
        assert!(m[0].free && !m[1].free);
        assert_eq!((m[1].input, m[1].output, m[1].context), (1.0, 2.0, 1000));
    }

    #[test]
    fn go_usage_is_read() {
        let u = parse_usage(&json!({ "usage": { "rolling": { "status": "ok", "percent": 12.5, "resetsAt": "2026-12-21T06:42:22.000Z" }, "weekly": { "status": "ok", "percent": 3 } } }));
        assert!(u.go);
        assert_eq!(u.rolling.as_ref().unwrap().percent, 12.5);
        assert_eq!(u.weekly.as_ref().unwrap().percent, 3.0);
        assert!(u.monthly.is_none());
    }

    #[test]
    fn a_campaign_keeps_one_session_id() {
        assert_eq!(session_id("/a/b"), session_id("/a/b"));
        assert_ne!(session_id("/a/b"), session_id("/a/c"));
        assert!(session_id("").starts_with("ck-"));
    }

    #[test]
    fn cli_model_ids_prefix_by_plan_and_free_models() {
        assert_eq!(cli_model_id("go", ""), "opencode-go/deepseek-v4.1-flash");
        assert_eq!(cli_model_id("go", "deepseek-v4-pro"), "opencode-go/deepseek-v4-pro");
        assert_eq!(cli_model_id("zen", "glm-5.4"), "opencode/glm-5.4");
        assert_eq!(cli_model_id("go", "deepseek-v4.1-flash-free"), "opencode/deepseek-v4.1-flash-free");
        assert_eq!(cli_model_id("go", "opencode-go/qwen4-max"), "opencode-go/qwen4-max");
    }

    #[test]
    fn cli_ndjson_events_collect_text_session_and_usage() {
        let mut reply = Reply::default();
        let mut streamed = String::new();
        let lines = [
            r#"{"type":"step_start","sessionID":"ses_abc","part":{"type":"step-start"}}"#,
            r#"{"type":"text","sessionID":"ses_abc","part":{"type":"text","text":"The door creaks."}}"#,
            r#"{"type":"step_finish","sessionID":"ses_abc","part":{"type":"step-finish","reason":"stop","tokens":{"input":1200,"output":45,"cache":{"read":800,"write":100}}}}"#,
        ];
        for l in lines {
            assert!(apply_cli_event(l, &mut reply, &mut |t| streamed.push_str(t)).is_none());
        }
        assert_eq!(reply.session.as_deref(), Some("oc:ses_abc"));
        assert_eq!(reply.text, "The door creaks.");
        assert_eq!(streamed, "The door creaks.");
        assert_eq!(reply.usage.input_tokens, 1200);
        assert_eq!(reply.usage.output_tokens, 45);
        assert_eq!(reply.usage.cache_read_input_tokens, 800);
        assert_eq!(reply.usage.cache_creation_input_tokens, 100);
        assert!(!reply.truncated);
    }

    #[test]
    fn auth_list_and_cli_models_parse_cleanly() {
        assert_eq!(parse_auth_list("OpenCode  player@example.com  stored\n"), Some("player@example.com".into()));
        assert_eq!(parse_auth_list("\x1b[32mOpenCode\x1b[0m  player@example.com  stored\n"), Some("player@example.com".into()));
        assert_eq!(parse_auth_list(""), None);
        assert_eq!(
            parse_auth_json(r#"[{"id":"opencode","name":"OpenCode","connections":[{"type":"credential","label":"player@example.com","method":"oauth"}]}]"#),
            Some("player@example.com".into())
        );
        let ms = parse_cli_models("opencode-go/deepseek-v4.1-flash\nopencode-go/qwen4-max\nopencode/big-pickle\n", "go");
        assert_eq!(ms.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["deepseek-v4.1-flash", "qwen4-max"]);
    }

    /// Talks to OpenCode for real: `OPENCODE_API_KEY=… cargo test --lib opencode -- --ignored`.
    #[test]
    #[ignore]
    fn live_play_helper_and_usage() {
        let key = std::env::var("OPENCODE_API_KEY").expect("set OPENCODE_API_KEY");
        let models = models("go").unwrap();
        assert!(models.iter().any(|m| m.id == DEFAULT_MODEL), "{models:?}");
        assert!(models.iter().any(|m| m.free));
        let u = usage(&key).unwrap();
        println!("usage: {u:?}");
        let cfg = Config { engine: "opencode".into(), opencode_key: key, last_open: "/tmp/live-test".into(), ..Default::default() };
        let req = crate::engine::Request {
            system: vec!["You are a terse game master.".into()],
            messages: vec![("user".into(), "Describe a tavern in one sentence.".into())],
            max_tokens: 2000,
            session: None,
            workdir: std::env::temp_dir(),
        };
        let mut streamed = String::new();
        let r = crate::engine::stream(&cfg, &req, &mut |t| streamed.push_str(t), &std::sync::atomic::AtomicBool::new(false)).unwrap();
        println!("play: {:?} usage {:?}", r.text, r.usage);
        assert!(!r.text.trim().is_empty());
        assert_eq!(streamed, r.text);
        let h = crate::engine::helper(&cfg, "Answer with one word.", "What colour is the sky?").unwrap();
        println!("helper: {h:?}");
        assert!(!h.trim().is_empty());
        // A model that thinks inside <think> tags.
        let m3 = Config { opencode_model: "minimax-m3".into(), ..cfg };
        let r = crate::engine::stream(&m3, &req, &mut |_| {}, &std::sync::atomic::AtomicBool::new(false)).unwrap();
        println!("minimax: {:?}", r.text);
        assert!(!r.text.contains("<think>"));
    }
}
