//! OpenAI-compatible servers: the free hosted tiers (Gemini, OpenRouter, Mistral, GLM, …),
//! DeepSeek, Xiaomi MiMo, and local servers like Ollama and LM Studio.

use std::io::{BufRead, BufReader};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{json, Value};

use super::{Reply, Request};
use crate::config::Config;

fn url(cfg: &Config, path: &str) -> Result<String, String> {
    let b = cfg.other_url.trim().trim_end_matches('/');
    if b.is_empty() {
        return Err("Enter the service's address in Settings (Other models).".into());
    }
    Ok(format!("{b}{path}"))
}

/// A key kept out of the settings file: a service's own variable name, read from the environment
/// so it can live in a shell profile instead of config.json.
fn env_var(url: &str) -> Option<&'static str> {
    if url.to_lowercase().contains("deepseek") {
        Some("DEEPSEEK_API_KEY")
    } else {
        None
    }
}

/// The key to send: the one in Settings, else the service's environment variable.
fn key(cfg: &Config) -> Option<String> {
    let k = cfg.other_key.trim();
    if !k.is_empty() {
        return Some(k.to_string());
    }
    let from_env = std::env::var(env_var(&cfg.other_url)?).ok()?;
    let from_env = from_env.trim();
    (!from_env.is_empty()).then(|| from_env.to_string())
}

fn call(cfg: &Config, body: Value) -> Result<ureq::Response, String> {
    let mut r = ureq::post(&url(cfg, "/chat/completions")?)
        .timeout(Duration::from_secs(1800))
        .set("content-type", "application/json")
        .set("http-referer", "https://github.com/campaign-keeper")
        .set("x-title", "Campaign Keeper");
    if cfg.other_url.contains("opencode.ai") {
        // OpenCode Go refuses requests without these.
        r = r.set("user-agent", &super::opencode::user_agent()).set("x-opencode-session", &super::opencode::session_id(&cfg.last_open));
    }
    if let Some(k) = key(cfg) {
        r = r.set("authorization", &format!("Bearer {k}"));
    }
    match r.send_json(body) {
        Ok(x) => Ok(x),
        Err(ureq::Error::Status(c, resp)) => Err(format!("The service reported an error ({c}): {}", readable(&resp.into_string().unwrap_or_default()))),
        Err(e) => Err(format!("Couldn't reach {}: {e}", cfg.other_url)),
    }
}

/// The message out of a JSON error body (OpenCode's out-of-balance and limit notices), else the raw text.
fn readable(body: &str) -> String {
    let msg = serde_json::from_str::<Value>(body).ok().and_then(|v| v["error"]["message"].as_str().or(v["message"].as_str()).map(str::to_string));
    crate::util::clip(&msg.unwrap_or_else(|| body.to_string()), 300)
}

/// One request, one whole reply. The Scribe needs tool calls, which the streaming path drops.
pub fn chat(cfg: &Config, body: Value) -> Result<Value, String> {
    let resp = match call(cfg, body.clone()) {
        // Some services cap or refuse max_tokens or tool_choice: try again with only the basics.
        Err(e) if e.starts_with("The service reported an error (400") || e.starts_with("The service reported an error (422") => {
            let mut again = body;
            if let Some(o) = again.as_object_mut() {
                o.remove("max_tokens");
                o.remove("tool_choice");
            }
            match call(cfg, again) {
                Ok(r) => r,
                Err(e2) => return Err(if e2 == e { e2 } else { format!("{e2}\n(First try: {e})") }),
            }
        }
        r => r?,
    };
    resp.into_json().map_err(|e| format!("The service's reply wasn't JSON: {e}"))
}

pub fn stream(cfg: &Config, req: &Request, on_delta: &mut dyn FnMut(&str), cancel: &AtomicBool) -> Result<Reply, String> {
    if cfg.other_model.trim().is_empty() {
        return Err("Choose a model in Settings (Other models).".into());
    }
    let mut messages = vec![json!({ "role": "system", "content": req.system.join("\n\n") })];
    messages.extend(req.messages.iter().map(|(r, t)| json!({ "role": r, "content": t })));
    let mut body = json!({ "model": cfg.other_model, "stream": true, "max_tokens": req.max_tokens, "messages": messages, "stream_options": { "include_usage": true } });
    // Hosted services cap output below the app's ceiling (DeepSeek's chat model at 8K) and refuse
    // a larger max_tokens outright, and a few don't know stream_options. On a request error, try
    // once more with only the basics; they then use their own limits.
    let resp = match call(cfg, body.clone()) {
        Err(e) if e.starts_with("The service reported an error (400") || e.starts_with("The service reported an error (422") => {
            if let Some(o) = body.as_object_mut() {
                o.remove("max_tokens");
                o.remove("stream_options");
            }
            call(cfg, body).map_err(|e2| if e2 == e { e2 } else { format!("{e2}\n(First try: {e})") })?
        }
        r => r?,
    };
    let mut reply = Reply { model: cfg.other_model.clone(), ..Default::default() };
    // Everything the model sent, and how much of its visible part has gone to the screen.
    let mut raw = String::new();
    let mut shown = 0usize;
    for line in BufReader::new(resp.into_reader()).lines() {
        if cancel.load(Ordering::Relaxed) {
            return Err("stopped".into());
        }
        let line = line.map_err(|e| e.to_string())?;
        let Some(data) = line.strip_prefix("data: ") else { continue };
        if data.trim() == "[DONE]" {
            break;
        }
        let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
        if let Some(t) = v["choices"][0]["delta"]["content"].as_str() {
            raw.push_str(t);
            let (vis, settled) = visible(&raw);
            if settled > shown {
                on_delta(&vis[shown..settled]);
                shown = settled;
            }
        }
        if v["choices"][0]["finish_reason"] == "length" {
            reply.truncated = true;
        }
        if let Some(n) = v["usage"]["prompt_tokens"].as_u64() {
            reply.usage.input_tokens = n;
            reply.usage.output_tokens = v["usage"]["completion_tokens"].as_u64().unwrap_or(0);
        }
    }
    let (vis, _) = visible(&raw);
    if vis.len() > shown {
        on_delta(&vis[shown..]);
    }
    reply.text = vis;
    if reply.usage.output_tokens == 0 {
        reply.usage.output_tokens = crate::util::tokens(&reply.text);
    }
    if reply.usage.input_tokens == 0 {
        // Local servers often report nothing; the budget still needs a number.
        reply.usage.input_tokens = req.system.iter().chain(req.messages.iter().map(|m| &m.1)).map(|t| crate::util::tokens(t)).sum();
    }
    Ok(reply)
}

/// Some models (MiniMax, local ones) think out loud inside `<think>…</think>` in the reply itself.
/// Returns the text without those blocks, and how much of it is safe to show now: an open block
/// hides everything after it, and a trailing "<thi" might be the start of one.
fn visible(raw: &str) -> (String, usize) {
    let mut out = String::new();
    let mut rest = raw;
    loop {
        match rest.find("<think>") {
            Some(a) => {
                out.push_str(&rest[..a]);
                match rest[a..].find("</think>") {
                    Some(b) => rest = rest[a + b + 8..].trim_start_matches(['\n', '\r']),
                    None => return (out.clone(), out.len()),
                }
            }
            None => {
                out.push_str(rest);
                break;
            }
        }
    }
    let mut settled = out.len();
    for k in (1..7).rev() {
        if out.len() >= k && out.is_char_boundary(out.len() - k) && "<think>".starts_with(&out[out.len() - k..]) {
            settled = out.len() - k;
            break;
        }
    }
    (out, settled)
}

pub fn once(cfg: &Config, model: &str, system: &str, user: &str) -> Result<String, String> {
    let v: Value = call(cfg, json!({ "model": model, "stream": false, "messages": [
        { "role": "system", "content": system }, { "role": "user", "content": user }
    ] }))?.into_json().map_err(|e| e.to_string())?;
    let t = v["choices"][0]["message"]["content"].as_str().ok_or("unexpected reply from the service")?;
    // Some local models show their reasoning.
    Ok(match (t.find("<think>"), t.find("</think>")) {
        (Some(a), Some(b)) if b > a => format!("{}{}", &t[..a], &t[b + 8..]),
        _ => t.to_string(),
    })
}

pub fn list_models(cfg: &Config) -> Result<Vec<String>, String> {
    let mut r = ureq::get(&url(cfg, "/models")?).timeout(Duration::from_secs(60));
    if let Some(k) = key(cfg) {
        r = r.set("authorization", &format!("Bearer {k}"));
    }
    let v: Value = r.call().map_err(|e| e.to_string())?.into_json().map_err(|e| e.to_string())?;
    // Gemini lists its models as "models/gemini-…" but takes the bare name.
    let mut ids: Vec<String> = v["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str().map(|s| s.trim_start_matches("models/").to_string())).collect();
    // Free models first, for OpenRouter.
    ids.sort_by_key(|id| (!id.ends_with(":free"), id.clone()));
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thinking_out_loud_never_reaches_the_story() {
        assert_eq!(visible("<think>plan</think>\n\nHello"), ("Hello".to_string(), 5));
        assert_eq!(visible("Hi <think>still going"), ("Hi ".to_string(), 3));
        assert_eq!(visible("Hi <thi"), ("Hi <thi".to_string(), 3));
        assert_eq!(visible("A < B"), ("A < B".to_string(), 5));
        assert_eq!(visible("plain"), ("plain".to_string(), 5));
    }

    #[test]
    fn a_deepseek_key_can_come_from_the_environment() {
        assert_eq!(env_var("https://api.deepseek.com/v1"), Some("DEEPSEEK_API_KEY"));
        assert_eq!(env_var("https://API.DeepSeek.com/v1"), Some("DEEPSEEK_API_KEY"));
        assert_eq!(env_var("https://openrouter.ai/api/v1"), None);
        assert_eq!(env_var("http://localhost:11434/v1"), None);
    }
}
