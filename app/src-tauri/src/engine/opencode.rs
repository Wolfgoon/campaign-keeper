//! OpenCode (opencode.ai): one key for two plans. Zen bills a prepaid balance, Go is a monthly
//! subscription with its own model list. Both translate every chat model (Claude, GPT, Gemini,
//! Qwen, …) to the OpenAI chat-completions API, so play goes through `openai.rs` with the address
//! and model filled in here. Go refuses requests without a user agent and a stable
//! `x-opencode-session`, which `openai::call` adds for opencode.ai addresses.

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::config::Config;

pub const ZEN: &str = "https://opencode.ai/inference";
pub const GO: &str = "https://opencode.ai/inference/go";
pub const DEFAULT_MODEL: &str = "deepseek-v4.1-flash";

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
