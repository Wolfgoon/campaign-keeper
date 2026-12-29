//! Whole-table scenarios over real connections on this machine: a table is opened on a free port
//! and players join it through the same encrypted handshake the app uses. Only the AI is missing:
//! finished rounds land in a list instead of going to a model.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::secure::handshake;
use super::table::*;
use super::web::{WsIn, WsOut};
use super::PROTOCOL;
use crate::chat::Entry;
use crate::game::{self, Shared};

#[derive(Default)]
struct Fake {
    rounds: Mutex<Vec<String>>,
}

impl Host for Fake {
    fn changed(&self) {}
    fn round(&self, _st: &Shared, text: String, _actions: Vec<(String, String)>) -> Result<(), String> {
        self.rounds.lock().unwrap().push(text);
        Ok(())
    }
}

struct World {
    t: Arc<Table>,
    st: Shared,
    host: Arc<Fake>,
    root: PathBuf,
}

impl Drop for World {
    fn drop(&mut self) {
        close(&self.t);
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn world(host_is_gm: bool, auto_admit: bool) -> World {
    let root = std::env::temp_dir().join(format!("ck-table-{}", uuid::Uuid::new_v4()));
    let camp = root.join("camp");
    crate::campaign::create(&camp, "Test").unwrap();
    let mut s = game::new_state();
    s.dir = Some(camp);
    let st: Shared = Arc::new(Mutex::new(s));
    let host = Arc::new(Fake::default());
    let t = open_on(host.clone(), st.clone(), "Hosty".into(), host_is_gm, 0).unwrap();
    t.auto_admit.store(auto_admit, std::sync::atomic::Ordering::Relaxed);
    World { t, st, host, root }
}

impl World {
    fn rounds(&self) -> Vec<String> {
        self.host.rounds.lock().unwrap().clone()
    }
    fn seats(&self) -> Vec<Seat> {
        self.t.inner.lock().unwrap().seats.clone()
    }
    fn seat(&self, name: &str) -> Seat {
        self.seats().into_iter().find(|s| s.name == name).unwrap_or_else(|| panic!("no seat for {name}"))
    }
    fn join(&self, name: &str) -> Player {
        self.join_as(name, &format!("token-{name}"))
    }
    fn join_as(&self, name: &str, token: &str) -> Player {
        connect(self.t.port, &self.t.code, json!({ "t": "hello", "name": name, "token": token, "protocol": PROTOCOL })).unwrap()
    }
    fn host_acts(&self, text: &str) -> bool {
        self.t.inner.lock().unwrap().host_action = Some(text.into());
        try_round(&*self.host, &self.st, &self.t, false).unwrap()
    }
    fn web(&self) -> u16 {
        self.t.web_port.expect("the table has a browser link")
    }
    fn browser(&self, name: &str) -> Player {
        browser(self.web(), json!({ "t": "hello", "name": name, "token": format!("web-{name}"), "protocol": PROTOCOL, "code": self.t.code.to_lowercase() })).unwrap()
    }
    fn updates(&self) -> Vec<String> {
        self.st.lock().unwrap().table_updates.clone()
    }
}

struct Player {
    tx: Box<dyn Out>,
    inbox: Receiver<Value>,
}

fn listen(mut rx: impl In + 'static) -> Receiver<Value> {
    let (itx, inbox) = channel();
    std::thread::spawn(move || {
        while let Ok(v) = rx.recv() {
            if v["t"] != "ping" && itx.send(v).is_err() {
                break;
            }
        }
    });
    inbox
}

/// A plain HTTP GET, as a browser asks for the page.
fn get(port: u16, path: &str) -> Result<String, String> {
    let mut s = TcpStream::connect(("127.0.0.1", port)).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
    s.write_all(format!("GET {path} HTTP/1.1\r\nHost: table\r\n\r\n").as_bytes()).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    s.read_to_end(&mut out).map_err(|e| e.to_string())?;
    if out.is_empty() {
        return Err("the host hung up".into());
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// Join the way a browser does: an HTTP upgrade to a WebSocket, then a hello carrying the code.
fn browser(port: u16, hello: Value) -> Result<Player, String> {
    let mut s = TcpStream::connect(("127.0.0.1", port)).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
    s.write_all(b"GET /ws HTTP/1.1\r\nHost: table\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").map_err(|e| e.to_string())?;
    let mut head = Vec::new();
    let mut b = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if s.read(&mut b).map_err(|e| e.to_string())? == 0 {
            return Err("the host hung up".into());
        }
        head.push(b[0]);
    }
    let head = String::from_utf8_lossy(&head);
    // The answer every WebSocket server must give to this key (RFC 6455's own example).
    assert!(head.starts_with("HTTP/1.1 101") && head.contains("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="), "{head}");
    let mut tx = WsOut { stream: s.try_clone().map_err(|e| e.to_string())?, mask: true };
    let rx = WsIn { stream: s, first: None };
    tx.send(&hello)?;
    rx.set_timeout(None)?;
    Ok(Player { tx: Box::new(tx), inbox: listen(rx) })
}

fn connect(port: u16, code: &str, hello: Value) -> Result<Player, String> {
    let s = TcpStream::connect(("127.0.0.1", port)).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
    let (mut tx, rx) = handshake(s, code, false)?;
    tx.send(&hello)?;
    rx.set_timeout(None)?;
    Ok(Player { tx: Box::new(tx), inbox: listen(rx) })
}

const PATIENCE: Duration = Duration::from_secs(5);

impl Player {
    /// The next message of this kind, skipping others.
    fn wait(&self, kind: &str) -> Value {
        let end = Instant::now() + PATIENCE;
        loop {
            let left = end.checked_duration_since(Instant::now()).unwrap_or_else(|| panic!("no \"{kind}\" message arrived"));
            match self.inbox.recv_timeout(left) {
                Ok(v) if v["t"] == kind => return v,
                Ok(_) => {}
                Err(_) => panic!("no \"{kind}\" message arrived"),
            }
        }
    }
    /// True once the host has hung up.
    fn hung_up(&self) -> bool {
        let end = Instant::now() + PATIENCE;
        while Instant::now() < end {
            if let Err(std::sync::mpsc::RecvTimeoutError::Disconnected) = self.inbox.recv_timeout(Duration::from_millis(50)) {
                return true;
            }
        }
        false
    }
    fn say(&mut self, v: Value) {
        self.tx.send(&v).unwrap();
    }
    fn leave(self) {
        self.tx.shutdown();
    }
}

fn until(what: &str, f: impl Fn() -> bool) {
    let end = Instant::now() + PATIENCE;
    while !f() {
        assert!(Instant::now() < end, "never happened: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A player seated with a new character of their own.
fn seated(w: &World, name: &str, character: &str) -> Player {
    let mut p = w.join(name);
    p.wait("welcome");
    p.say(json!({ "t": "claim", "character": character, "new": true }));
    until("the character is taken", || w.seat(name).character == character);
    p
}

#[test]
fn the_ad_system_reaches_players_and_only_they_choose_for_themselves() {
    let w = world(true, true);
    {
        let mut s = w.st.lock().unwrap();
        s.rules.enabled = true;
        s.rules.ruleset = "ad".into();
    }
    let mut ann = seated(&w, "Ann", "Aria");
    let _bob = seated(&w, "Bob", "Brom");
    // A seat gets an AD sheet, and the player's view of it comes over the wire.
    let sheet = loop {
        let m = ann.wait("table");
        if m["sheet"]["ruleset"] == "ad" {
            break m["sheet"].clone();
        }
    };
    assert_eq!(sheet["name"], "Aria");
    assert!(sheet["spectrums"].as_array().is_some_and(|a| !a.is_empty()));
    assert!(!sheet.to_string().contains("System only"));
    // The System offers a class; the player takes it from their own panel.
    w.st.lock().unwrap().rules.apply("Aria: class offer scout", "Aria").unwrap();
    ann.say(json!({ "t": "spend", "kind": "class", "name": "scout" }));
    until("Aria is a scout", || w.st.lock().unwrap().rules.ad.sheets["Aria"].cls.as_deref() == Some("scout"));
    // Spending only ever touches the player's own character.
    assert!(w.st.lock().unwrap().rules.ad.sheets["Brom"].cls.is_none());
}

#[test]
fn a_stranger_waits_until_the_host_decides() {
    let w = world(false, false);
    let ann = w.join("Ann");
    ann.wait("waiting");
    until("Ann asks", || w.seats().len() == 1);
    assert!(!w.seat("Ann").admitted);
    decide(&*w.host, &w.st, &w.t, w.seat("Ann").id, true, false);
    ann.wait("welcome");
    ann.wait("transcript");
    assert_eq!(ann.wait("table")["you"], w.seat("Ann").id);

    let bob = w.join("Bob");
    bob.wait("waiting");
    until("Bob asks", || w.seats().len() == 2);
    decide(&*w.host, &w.st, &w.t, w.seat("Bob").id, false, false);
    assert_eq!(bob.wait("goodbye")["reason"], "The host didn't let you in.");
    assert!(bob.hung_up());
    assert_eq!(w.seats().len(), 1);
}

#[test]
fn someone_who_gives_up_waiting_leaves_the_hosts_list() {
    let w = world(false, false);
    let ann = w.join("Ann");
    ann.wait("waiting");
    until("Ann asks", || w.seats().len() == 1);
    ann.leave();
    until("Ann is gone from the list", || w.seats().is_empty());
}

#[test]
fn wrong_codes_block_an_address_but_typos_are_forgiven() {
    let w = world(false, true);
    let hello = || json!({ "t": "hello", "name": "Mallory", "token": "m", "protocol": PROTOCOL });
    // Four typos, then the right code: in, and the slate is clean.
    for _ in 0..2 {
        for _ in 0..4 {
            assert!(connect(w.t.port, "AAAA-AAAA", hello()).is_err());
        }
        let p = connect(w.t.port, &w.t.code, hello()).unwrap();
        p.wait("welcome");
        p.leave();
    }
    // Five in a row: shut out, even with the right code.
    for _ in 0..5 {
        assert!(connect(w.t.port, "AAAA-AAAA", hello()).is_err());
    }
    until("the address is blocked", || !w.t.inner.lock().unwrap().blocked.is_empty());
    assert!(connect(w.t.port, &w.t.code, hello()).is_err());
}

#[test]
fn old_and_nameless_apps_are_refused_with_a_reason() {
    let w = world(false, true);
    let old = connect(w.t.port, &w.t.code, json!({ "t": "hello", "name": "Old", "token": "o", "protocol": 1 })).unwrap();
    assert!(old.wait("refused")["reason"].as_str().unwrap().contains("different version"));
    let blank = connect(w.t.port, &w.t.code, json!({ "t": "hello", "name": "<<>>", "token": "b", "protocol": PROTOCOL })).unwrap();
    assert_eq!(blank.wait("refused")["reason"], "Enter your name to join.");
    assert!(w.seats().is_empty());
}

#[test]
fn a_round_waits_for_everyone_here_and_nobody_else() {
    let w = world(false, true);
    claim_host(&*w.host, &w.st, &w.t, "Hero", true).unwrap();
    let mut ann = seated(&w, "Ann", "Aria");
    let mut bob = seated(&w, "Bob", "Brom");

    // One character, one player.
    bob.say(json!({ "t": "claim", "character": "Aria" }));
    assert_eq!(bob.wait("notice")["text"], "Someone else plays this character");
    bob.say(json!({ "t": "claim", "character": "Hero" }));
    assert_eq!(bob.wait("notice")["text"], "Someone else plays this character");
    assert!(claim_host(&*w.host, &w.st, &w.t, "aria", false).is_err());
    assert_eq!(w.seat("Bob").character, "Brom");

    ann.say(json!({ "t": "submit", "action": "> open the door" }));
    until("Ann acted", || w.seat("Ann").acted);
    assert!(w.rounds().is_empty(), "a round went without the host");
    assert!(!w.host_acts("> draw my sword"), "a round went without Bob");
    // Ann changes her mind before the round goes.
    ann.say(json!({ "t": "submit", "action": "> knock <politely> & wait" }));
    // Her new action must land before Bob's pass lets the round go: two sockets, two threads.
    until("Ann changed her mind", || w.seat("Ann").action.as_deref() == Some("> knock <politely> & wait"));
    bob.say(json!({ "t": "submit", "pass": true }));
    until("the round goes", || w.rounds().len() == 1);
    let r = &w.rounds()[0];
    assert!(r.contains("<action character=\"Hero\" player=\"Hosty\">&gt; draw my sword</action>"), "{r}");
    assert!(r.contains("<action character=\"Aria\" player=\"Ann\">&gt; knock &lt;politely&gt; &amp; wait</action>"), "{r}");
    assert!(r.contains("<action character=\"Brom\" player=\"Bob\" pass=\"true\"/>"), "{r}");
    assert!(!r.contains("open the door"));
    until("the slate is clean", || w.seats().iter().all(|s| !s.acted && !s.passed && s.action.is_none()));

    // Bob drops out mid-round: the table stops waiting for him.
    ann.say(json!({ "t": "submit", "action": "\"Hello?\"" }));
    until("Ann acted", || w.seat("Ann").acted);
    assert!(!w.host_acts("> listen"));
    bob.leave();
    until("the round goes without Bob", || w.rounds().len() == 2);
    assert!(w.rounds()[1].contains("<absent character=\"Brom\"/>"));
    assert!(w.updates().iter().any(|u| u.contains("Brom's player left the table")));
}

#[test]
fn the_host_can_send_a_round_without_the_slow() {
    let w = world(false, true);
    let mut ann = seated(&w, "Ann", "Aria");
    let _bob = seated(&w, "Bob", "Brom");
    // Nothing to send yet.
    assert!(try_round(&*w.host, &w.st, &w.t, true).is_err());
    ann.say(json!({ "t": "submit", "action": "> run" }));
    until("Ann acted", || w.seat("Ann").acted);
    assert!(w.rounds().is_empty());
    assert!(try_round(&*w.host, &w.st, &w.t, true).unwrap());
    let r = &w.rounds()[0];
    assert!(r.contains("character=\"Aria\"") && r.contains("<absent character=\"Brom\"/>"), "{r}");
}

#[test]
fn a_human_gm_narrates_and_the_round_waits_for_them() {
    let w = world(true, true);
    let mut ann = seated(&w, "Ann", "Aria");
    ann.say(json!({ "t": "submit", "action": "> climb" }));
    until("Ann acted", || w.seat("Ann").acted);
    assert!(w.rounds().is_empty());
    w.t.inner.lock().unwrap().narration = Some("Rain falls.".into());
    assert!(try_round(&*w.host, &w.st, &w.t, false).unwrap());
    assert!(w.rounds()[0].contains("<narration by=\"GM\">Rain falls.</narration>"));
}

#[test]
fn players_cannot_narrate_command_or_act_as_nobody() {
    let w = world(false, true);
    let mut ann = w.join("Ann");
    ann.wait("welcome");
    ann.say(json!({ "t": "submit", "action": "> go" }));
    assert_eq!(ann.wait("notice")["text"], "Choose your character first.");
    ann.say(json!({ "t": "claim", "character": "Nobody Here" }));
    assert_eq!(ann.wait("notice")["text"], "That character isn't in this campaign.");
    ann.say(json!({ "t": "claim", "character": "Aria", "new": true }));
    until("Aria is Ann's", || w.seat("Ann").character == "Aria");
    // The sheet is written just after the seat is taken, so wait for it rather than race it.
    until("Aria's sheet is written", || w.root.join("camp/01_Character/aria.md").exists());
    assert!(w.root.join("camp/01_Character/aria.md").exists());
    ann.say(json!({ "t": "submit", "action": "~ the dragon dies" }));
    assert!(ann.wait("notice")["text"].as_str().unwrap().contains("Only the GM can narrate"));
    ann.say(json!({ "t": "submit", "action": "/undo" }));
    assert!(ann.wait("notice")["text"].as_str().unwrap().contains("is for the host"));
    ann.say(json!({ "t": "submit", "action": "   " }));
    ann.say(json!({ "t": "nonsense" }));
    ann.say(json!({ "t": "talk", "text": "still here" }));
    ann.wait("talk");
    assert!(!w.seat("Ann").acted);
    // A third new character is one too many.
    ann.say(json!({ "t": "claim", "character": "Second", "new": true }));
    until("Second is Ann's", || w.seat("Ann").character == "Second");
    ann.say(json!({ "t": "claim", "character": "Third", "new": true }));
    assert!(ann.wait("notice")["text"].as_str().unwrap().contains("enough new characters"));
    // A name can't reach outside the character folder.
    ann.say(json!({ "t": "claim", "character": "../../evil", "new": false }));
    ann.wait("notice");
    assert!(!w.root.join("evil.md").exists());
}

#[test]
fn a_dropped_player_gets_their_seat_and_character_back() {
    let w = world(false, true);
    let ann = seated(&w, "Ann", "Aria");
    ann.leave();
    until("Ann is marked away", || !w.seat("Ann").connected);
    let again = w.join("Ann");
    again.wait("welcome");
    until("Ann is back", || w.seat("Ann").connected);
    assert_eq!(w.seats().len(), 1);
    assert_eq!(w.seat("Ann").character, "Aria");
    assert!(w.updates().iter().any(|u| u.contains("Aria's player is back")));

    // Joining again while still connected (a second window, a retry): the newer one wins,
    // and the old one closing doesn't unseat them.
    let newer = w.join("Ann");
    assert_eq!(again.wait("goodbye")["reason"], "You rejoined from a new connection.");
    assert!(again.hung_up());
    newer.wait("welcome");
    std::thread::sleep(Duration::from_millis(300));
    assert!(w.seat("Ann").connected);
    assert_eq!(w.seats().len(), 1);
}

#[test]
fn a_removed_player_is_told_and_a_blocked_one_stays_out() {
    let w = world(false, true);
    let mut ann = seated(&w, "Ann", "Aria");
    let bob = seated(&w, "Bob", "Brom");
    // Ann has acted and the host has too; only Bob is holding the round up.
    ann.say(json!({ "t": "submit", "action": "> wait" }));
    until("Ann acted", || w.seat("Ann").acted);
    assert!(!w.host_acts("> wait"));
    decide(&*w.host, &w.st, &w.t, w.seat("Bob").id, false, true);
    assert_eq!(bob.wait("goodbye")["reason"], "The host removed you from the table.");
    assert!(bob.hung_up());
    until("the round goes once Bob is removed", || w.rounds().len() == 1);
    assert!(w.updates().iter().any(|u| u.contains("Brom's player left the table")));
    // Everyone here shares one address in a test, so the block shuts the door for all newcomers.
    assert!(connect(w.t.port, &w.t.code, json!({ "t": "hello", "name": "Bob", "token": "token-Bob", "protocol": PROTOCOL })).is_err());
    // Brom is free for someone else now.
    ann.say(json!({ "t": "claim", "character": "Brom" }));
    until("Ann takes Brom", || w.seat("Ann").character == "Brom");
}

#[test]
fn closing_the_table_tells_everyone_even_those_still_waiting() {
    let w = world(false, true);
    let ann = seated(&w, "Ann", "Aria");
    w.t.auto_admit.store(false, std::sync::atomic::Ordering::Relaxed);
    let bob = w.join("Bob");
    bob.wait("waiting");
    close(&w.t);
    assert_eq!(ann.wait("goodbye")["reason"], "The host closed the table.");
    assert_eq!(bob.wait("goodbye")["reason"], "The host closed the table.");
    assert!(ann.hung_up() && bob.hung_up());
}

#[test]
fn a_full_table_turns_people_away() {
    let w = world(false, true);
    let players: Vec<Player> = (0..12).map(|i| w.join(&format!("P{i}"))).collect();
    for p in &players {
        p.wait("welcome");
    }
    let extra = w.join("Late");
    assert_eq!(extra.wait("refused")["reason"], "The table is full.");
    assert_eq!(w.seats().len(), 12);
}

#[test]
fn two_players_with_one_name_can_be_told_apart() {
    let w = world(false, true);
    let a = w.join_as("Alex", "one");
    a.wait("welcome");
    let b = w.join_as("alex", "two");
    b.wait("welcome");
    let c = w.join_as("Hosty", "three");
    c.wait("welcome");
    let names: Vec<String> = w.seats().into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["Alex", "alex (2)", "Hosty (2)"]);
}

#[test]
fn table_talk_reaches_the_table_and_stays_bounded() {
    let w = world(false, true);
    let mut ann = w.join("Ann");
    ann.wait("welcome");
    let bob = w.join("Bob");
    bob.wait("welcome");
    ann.say(json!({ "t": "talk", "text": "pizza?" }));
    assert_eq!(bob.wait("talk")["line"], json!({ "from": "Ann", "text": "pizza?" }));
    for i in 0..250 {
        talk(&*w.host, &w.t, "Hosty", &format!("line {i}"));
    }
    let g = w.t.inner.lock().unwrap();
    assert_eq!(g.talk.len(), 200);
    assert_eq!(g.talk.last().unwrap()["text"], "line 249");
}

#[test]
fn a_silent_phone_is_noticed_but_a_quiet_thinker_is_not() {
    let w = world(false, true);
    // An app that promises heartbeats and then sends none has dropped off.
    let asleep = connect(w.t.port, &w.t.code, json!({ "t": "hello", "name": "Phone", "token": "p", "protocol": PROTOCOL, "pings": true })).unwrap();
    asleep.wait("welcome");
    // An older app never sends any: silence is just thinking.
    let thinker = w.join("Thinker");
    thinker.wait("welcome");
    until("the silent phone is marked away", || !w.seat("Phone").connected);
    assert!(w.seat("Thinker").connected);
    assert!(asleep.hung_up());
}

#[test]
fn a_heartbeat_keeps_a_player_seated() {
    let w = world(false, true);
    let mut p = connect(w.t.port, &w.t.code, json!({ "t": "hello", "name": "Phone", "token": "p", "protocol": PROTOCOL, "pings": true })).unwrap();
    p.wait("welcome");
    for _ in 0..4 {
        std::thread::sleep(Duration::from_millis(900));
        p.say(json!({ "t": "ping" }));
    }
    assert!(w.seat("Phone").connected);
}

#[test]
fn players_never_see_private_entries_and_big_pictures_dont_break_the_line() {
    let w = world(true, true);
    {
        let mut s = w.st.lock().unwrap();
        let mut secret = Entry::text("assistant", "The butler did it.");
        secret.extra.insert("private".into(), json!(true));
        s.session.entries.push(secret);
        for i in 0..4 {
            let mut e = Entry::text("assistant", &format!("Scene {i}"));
            e.extra.insert("pictures".into(), json!([{ "title": format!("pic {i}"), "png": "x".repeat(1_400_000) }]));
            s.session.entries.push(e);
        }
    }
    let ann = w.join("Ann");
    ann.wait("welcome");
    let entries = ann.wait("transcript")["entries"].as_array().unwrap().clone();
    assert_eq!(entries.len(), 4);
    assert!(entries.iter().all(|e| !e["text"].as_str().unwrap().contains("butler")));
    // The newest pictures arrive; the oldest are dropped to keep the message a sane size.
    let with_pics: Vec<bool> = entries.iter().map(|e| !e["pictures"].is_null()).collect();
    assert_eq!(with_pics, [false, false, true, true]);
}

#[test]
fn the_players_page_is_served_and_nothing_else() {
    let w = world(false, true);
    let home = get(w.web(), "/").unwrap();
    assert!(home.starts_with("HTTP/1.1 200") && home.contains("text/html") && home.contains("<div id=\"app\">"), "{home}");
    let script = home.split("src=\"").nth(1).and_then(|x| x.split('"').next()).expect("the page loads a script");
    let js = get(w.web(), script).unwrap();
    assert!(js.starts_with("HTTP/1.1 200") && js.contains("text/javascript"));
    for path in ["/nope.html", "/../Cargo.toml", "/assets/../../Cargo.toml", "/%2e%2e/Cargo.toml"] {
        assert!(get(w.web(), path).unwrap().starts_with("HTTP/1.1 404"), "{path}");
    }
}

#[test]
fn a_browser_player_plays_beside_an_app_player() {
    let w = world(false, true);
    let mut ivy = w.browser("Ivy");
    ivy.wait("welcome");
    ivy.wait("transcript");
    ivy.say(json!({ "t": "claim", "character": "Iris", "new": true }));
    until("Iris is Ivy's", || w.seat("Ivy").character == "Iris");
    let mut ann = seated(&w, "Ann", "Aria");

    // A long action, to cross the sizes a WebSocket frames differently.
    let long = format!("> {}", "walk ".repeat(20_000));
    ivy.say(json!({ "t": "submit", "action": long }));
    ann.say(json!({ "t": "submit", "action": "> follow Iris" }));
    until("both acted", || w.seat("Ivy").acted && w.seat("Ann").acted);
    assert!(w.host_acts("> lead the way"));
    let r = &w.rounds()[0];
    assert!(r.contains("<action character=\"Iris\" player=\"Ivy\">&gt; walk walk"), "{}", &r[..200]);
    assert!(r.contains("<action character=\"Aria\" player=\"Ann\">&gt; follow Iris</action>"));
    assert!(r.len() > 100_000);

    // Table talk crosses between the two kinds of player.
    ivy.say(json!({ "t": "talk", "text": "from the browser" }));
    assert_eq!(ann.wait("talk")["line"]["from"], "Ivy");

    // The browser tab closes; reopening it gives the seat and character back.
    ivy.leave();
    until("Ivy is marked away", || !w.seat("Ivy").connected);
    let again = w.browser("Ivy");
    again.wait("welcome");
    until("Ivy is back", || w.seat("Ivy").connected);
    assert_eq!(w.seat("Ivy").character, "Iris");
    assert_eq!(w.seats().len(), 2);
}

#[test]
fn the_party_shares_one_page_and_each_player_gets_only_their_own_sheet() {
    let w = world(true, true);
    w.st.lock().unwrap().rules.enabled = true;
    let ann = seated(&w, "Ann", "Aria");
    let mut bob = w.browser("Bob");
    bob.wait("welcome");
    bob.say(json!({ "t": "claim", "character": "Brom", "new": true }));
    until("Brom is Bob's", || w.seat("Bob").character == "Brom");

    // A browser player writes the shared page: it lands in the campaign's files...
    bob.say(json!({ "t": "note", "text": "# Party Notes\n\n- The innkeeper lied.\n" }));
    let file = w.root.join("camp").join("04_Quests").join("party_notes.md");
    until("the note is saved", || std::fs::read_to_string(&file).map(|t| t.contains("innkeeper")).unwrap_or(false));
    // ...and in every other player's picture of the table.
    let m = loop {
        let m = ann.wait("table");
        if m["note"].as_str().is_some_and(|n| n.contains("innkeeper")) {
            break m;
        }
    };
    // Each player only ever gets their own sheet.
    assert_eq!(m["sheet"]["name"], "Aria");
    assert!(m.get("sheets").is_none());

    // The host writes the same page; the browser player sees the change at once.
    host_note(&*w.host, &w.st, Some(&w.t), "# Party Notes\n\n- The innkeeper was telling the truth.\n").unwrap();
    let m = loop {
        let m = bob.wait("table");
        if m["note"].as_str().is_some_and(|n| n.contains("truth")) {
            break m;
        }
    };
    assert_eq!(m["sheet"]["name"], "Brom");
    assert!(std::fs::read_to_string(&file).unwrap().contains("truth"));
}

#[test]
fn a_browser_needs_the_code_and_guessing_gets_it_blocked() {
    let w = world(false, true);
    let guess = |code: &str| browser(w.web(), json!({ "t": "hello", "name": "Mallory", "token": "m", "protocol": PROTOCOL, "code": code }));
    for code in ["", "AAAA-AAAA", "0000-0000", "nope"] {
        let p = guess(code).unwrap();
        assert_eq!(p.wait("refused")["reason"], "The join code didn't match. Check it with the host.");
        assert!(p.hung_up());
    }
    assert!(w.seats().is_empty());
    // The right code after a few misses still works, and clears them.
    let ok = guess(&w.t.code).unwrap();
    ok.wait("welcome");
    ok.leave();
    for _ in 0..5 {
        guess("AAAA-AAAA").unwrap().wait("refused");
    }
    // Shut out: no table, and no page either.
    assert!(guess(&w.t.code).is_err());
    assert!(get(w.web(), "/").is_err());
}

#[test]
fn a_browser_waits_to_be_let_in_like_anyone_else() {
    let w = world(false, false);
    let ivy = w.browser("Ivy");
    ivy.wait("waiting");
    until("Ivy asks", || w.seats().len() == 1);
    decide(&*w.host, &w.st, &w.t, w.seat("Ivy").id, true, false);
    ivy.wait("welcome");
    close(&w.t);
    assert_eq!(ivy.wait("goodbye")["reason"], "The host closed the table.");
    assert!(ivy.hung_up());
}

#[test]
fn a_browser_tab_put_to_sleep_stops_holding_up_the_round() {
    let w = world(false, true);
    let asleep = browser(w.web(), json!({ "t": "hello", "name": "Tab", "token": "t", "protocol": PROTOCOL, "code": w.t.code, "pings": true })).unwrap();
    asleep.wait("welcome");
    until("the sleeping tab is marked away", || !w.seat("Tab").connected);
    assert!(asleep.hung_up());
}

/// Not a check: holds a real table open so a browser can be pointed at it by hand.
/// `CK_HOLD=60 cargo test --lib by_hand -- --ignored --nocapture`
#[test]
#[ignore]
fn a_table_held_open_to_try_by_hand() {
    TEST_QUIET_MS.store(50_000, std::sync::atomic::Ordering::Relaxed);
    let w = world(false, true);
    w.st.lock().unwrap().session.entries.push(Entry::text("assistant", "The rain has not stopped for three days. Water runs down the cellar steps, and somewhere below, a door that should be locked stands open.

**What do you do?**"));
    println!("TABLE web={} code={}", w.web(), w.t.code);
    let secs: u64 = std::env::var("CK_HOLD").ok().and_then(|s| s.parse().ok()).unwrap_or(60);
    let end = Instant::now() + Duration::from_secs(secs);
    let mut seen = 0;
    while Instant::now() < end {
        let rounds = w.rounds();
        for r in &rounds[seen..] {
            println!("ROUND {r}");
        }
        seen = rounds.len();
        // Stand in for the host: once anyone has acted, add the host's action so the round goes.
        if w.seats().iter().any(|s| s.acted) {
            w.host_acts("> nod");
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// The invitation a host copies is a real way in: parsed, it reaches the table and seats a player.
#[test]
fn a_pairing_invitation_is_a_way_in() {
    let w = world(false, true);
    let invitation = super::pair::invite("127.0.0.1", w.t.port, &w.t.code);
    // As it arrives: the host's message and the link on its own line.
    let message = format!("Join my Campaign Keeper game. Open Campaign Keeper, tap Join a friend's game, and paste this:\n{invitation}");
    let parsed = super::pair::parse(&message).unwrap();
    assert_eq!(parsed.code, w.t.code);
    // The app resolves the invitation's address with the same code path a typed address uses.
    let target = super::client::targets(&parsed.addr).unwrap()[0];
    assert_eq!(target.port(), w.t.port);
    let ann = connect(target.port(), &parsed.code, json!({ "t": "hello", "name": "Ann", "token": "ann", "protocol": PROTOCOL, "pings": true })).unwrap();
    ann.wait("welcome");
    assert_eq!(w.seat("Ann").character, "");
    // A port the host isn't on fails like any other wrong address: no silent half-join.
    let wrong = super::pair::invite("127.0.0.1", target.port().wrapping_add(1), &w.t.code);
    let parsed = super::pair::parse(&wrong).unwrap();
    assert!(super::client::targets(&parsed.addr).unwrap()[0].port() != target.port());
}

/// The panel's own line, as the window receives it, matches the table it describes.
#[test]
fn the_pairing_panel_describes_this_table() {
    let w = world(false, true);
    let state = w.t.state();
    match state["pairing"]["text"].as_str() {
        Some(text) => {
            let inv = super::pair::parse(text).unwrap();
            assert_eq!(inv.code, w.t.code);
            assert_eq!(super::client::targets(&inv.addr).unwrap()[0].port(), w.t.port);
        }
        // A machine with no network address has nothing to offer, and the panel hides itself.
        None => assert!(state["pairing"].is_null(), "{state}"),
    }
}

/// The browser page is compiled into the host, but its protocol number is written in TypeScript:
/// if the two drift apart, every browser player is refused as an old app they can't update.
#[test]
fn the_web_page_speaks_the_hosts_protocol() {
    let page = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/web.ts")).expect("web.ts");
    let line = page.lines().find(|l| l.trim_start().starts_with("const PROTOCOL")).expect("web.ts declares its protocol");
    let n: u32 = line.split('=').nth(1).unwrap().trim().trim_end_matches(';').trim().parse().unwrap();
    assert_eq!(n, PROTOCOL, "web.ts speaks {n} but the host speaks {PROTOCOL}: browser players would be refused");
}

/// The scripted story `live_scene_table` plays: map keeper commands, one reply per entry.
const LIVE_TURNS: [&str; 11] = [
    "new grass Millbrook\nsetting medieval fantasy village\nmood cheerful\ntime day\nweather clear\nfill 0 0 64 6 forest\nfill 0 58 64 6 forest\nline 0 32 63 32 road\nline 40 0 40 63 water\nput 40 32 bridge\nfill 22 22 6 5 building\nput 24 27 door\nfill 30 36 5 4 building\nput 32 35 door\nfill 10 40 10 8 farm\ncircle 52 20 4 water\nfill 50 40 8 8 rock\nlabel 24 20 The Rusty Flagon\nlabel 40 30 Old Bridge\ntoken hero 28 32 Wren\ntoken hero 27 33 Brann\ntoken npc 25 28 Old Tom\ntoken quest 46 32 Bridge Toll\nnow Wren and Brann arrive in Millbrook at midday.",
    "move 25 29 Wren\nact talk Old Tom -> Wren\nact talk Wren -> Old Tom\nnow Old Tom warns them about bandits at the bridge.",
    "time dusk\nmove 37 32 Wren\nmove 36 33 Brann\ntoken enemy 42 32 Bandit Chief\ntoken enemy 43 31 Bandit\nact talk Bandit Chief -> Wren\nnow Bandits block the bridge as the sun sets.",
    "weather rain\nact attack Brann -> Bandit\nact cast Wren -> Bandit Chief\nact hurt Bandit Chief\nact fall Bandit\nnow A fight breaks out on the bridge in the rain.",
    "time night\nweather fog\nnew void The Sunken Crypt\nfill 20 20 24 16 floor\nline 20 20 43 20 wall\nline 20 35 43 35 wall\nline 20 20 20 35 wall\nline 43 20 43 35 wall\nput 31 35 door\nfill 28 26 8 1 wall\ntoken hero 31 33 Wren\ntoken hero 32 33 Brann\ntoken chest 25 23 Old Chest\ntoken monster 38 23 Crypt Wight\nlook Crypt Wight gaunt pale corpse with burning blue eyes\nmood eerie\nprop candle 22 22\nprop bones 40 33\nprop altar 31 22\nprop grave 36 27\nnow Fleeing the storm, they slip into an old crypt.",
    "act flee Crypt Wight\nact open Brann -> Old Chest\nmove 26 24 Brann\nnow Brann opens the old chest as the wight retreats.",
    // Through a portal into another genre entirely: a starship bridge under attack.
    "new void Bridge of the Valiant\nsetting sci-fi starship\nmood tense\ntime night\nweather clear\nfill 14 16 36 26 metal\nline 14 16 49 16 hull\nline 14 41 49 41 hull\nline 14 16 14 41 hull\nline 49 16 49 41 hull\nline 20 16 43 16 glass\nfill 0 0 64 14 space\nput 31 41 door\nfill 46 30 3 8 machine\nprop screen 31 17\nprop console 22 21\nprop console 40 21\nprop chair 31 26\nprop hologram 31 31\nprop pipe 15 30\nprop tank 47 39\nprop crate 18 38\nlabel 27 14 Main Viewscreen\ntoken hero 30 38 Wren\ntoken hero 32 38 Brann\ntoken npc 31 25 Captain Reyes\nlook Captain Reyes stern woman in a blue captain's uniform\ntoken droid 36 23 ARC-7\nlook ARC-7 slim white android with a glowing blue visor\nact appear Wren\nact appear Brann\nact talk Captain Reyes -> Wren : Who are you? Never mind. Shields are failing!\nnow The chest was a portal: Wren and Brann land on a starship bridge mid-battle.",
    "fx explosion 40 21\nfx sparks 22 21\nfx quake 31 28\nunprop 40 21\nprop debris 40 21\ntoken robot 44 34 Boarding Drone\nlook Boarding Drone black spider-legged drone with a red eye\nact shoot ARC-7 -> Boarding Drone\nact shout Captain Reyes : Brace for impact!\nact hurt Captain Reyes\nact cast Wren -> Boarding Drone\nact explode Boarding Drone\nremove Boarding Drone\nact celebrate Brann : Ha! Metal men bleed too\nnow A console explodes and Wren blasts a boarding drone apart.",
    // A cyberpunk alley at night in the rain.
    "new asphalt Neon Alley\nsetting cyberpunk megacity\ntime night\nweather rain\nmood tense\nfill 0 0 14 64 tower\nfill 50 0 14 64 tower\nfill 14 0 4 64 concrete\nfill 46 0 4 64 concrete\nprop sign 18 10\nprop screen 45 14\nprop debris 20 30\nprop crate 44 33\nprop lamp 18 40\nprop lamp 45 40\nprop pipe 47 22\nprop car 40 50\ntoken hero 29 52 Wren\ntoken hero 31 52 Brann\ntoken vehicle 34 44 Hover-cab\nlook Hover-cab yellow flying taxi with neon underglow\ntoken enemy 26 32 Enforcer\nlook Enforcer gang thug with a chrome arm and red mohawk\ntoken enemy 36 32 Razor\nlook Razor cyborg woman with blade fingers\nact shout Enforcer -> Wren : Nowhere to run, choom\nact sneak Razor -> Brann\nfx lightning 32 20\nnow Another jump: gang enforcers corner them in a rainy neon alley.",
    // Under the sea.
    "new seabed Sunken Reef\nsetting underwater coral reef\nmood mysterious\ntime day\nweather clear\nfill 0 0 64 10 deep\ncircle 20 30 6 coral\ncircle 44 24 5 coral\nfill 28 40 10 6 ruins\nprop kelp 12 20\nprop kelp 14 44\nprop kelp 50 40\nprop coral 30 18\nprop statue 33 42\nprop boat 50 12\nprop bones 40 48\nprop chest 35 44\ntoken hero 30 52 Wren\ntoken hero 32 52 Brann\ntoken animal 40 34 Old Shellback\nlook Old Shellback enormous sea turtle with barnacles\ntoken monster 22 22 The Deep One\nlook The Deep One giant purple octopus with glowing eyes\nact move Old Shellback -> Wren\nact give Old Shellback -> Wren : Breathe, little ones. The pearl is yours.\nfx splash 30 50\nnow They float above a sunken reef where a giant turtle greets them.",
    // A haunted manor with a ghost.
    "new void Blackwood Manor Hall\nsetting haunted victorian manor\nmood eerie\ntime night\nweather storm\nfill 12 12 40 32 planks\nline 12 12 51 12 wall\nline 12 43 51 43 wall\nline 12 12 12 43 wall\nline 51 12 51 43 wall\nfill 24 18 16 8 carpet\nput 32 43 door\nline 20 12 24 12 glass\nprop stairs 32 14\nprop candle 18 16\nprop candle 46 16\nprop bookcase 13 26\nprop bookcase 13 30\nprop table 32 30\nprop chair 30 30\nprop chair 34 30\nprop vase 49 40\nprop rug 32 36\nprop banner 40 13\ntoken hero 31 41 Wren\ntoken hero 33 41 Brann\ntoken ghost 32 16 The Bride\nlook The Bride pale translucent woman in a torn wedding dress\nact talk The Bride -> Wren : You came back... after all these years\nact grieve The Bride\nact defend Brann\nfx darkness 32 16\nfx lightning 22 12\nnow A ghostly bride drifts down the stairs and calls to Wren.",
];

/// The scripted story is real map keeper output: every line of it applies.
#[test]
fn the_live_story_applies_cleanly() {
    let w = world(true, true);
    let dir = w.st.lock().unwrap().dir.clone().unwrap();
    for (i, t) in LIVE_TURNS.iter().enumerate() {
        let (n, errs) = crate::tilemap::apply(&dir, t).unwrap();
        assert!(n > 0 && errs.is_empty(), "turn {i}: {errs:?}");
    }
    // Looping back to the start resets the world kind too.
    crate::tilemap::apply(&dir, LIVE_TURNS[0]).unwrap();
    assert_eq!(crate::tilemap::current(&dir).unwrap().setting, "medieval fantasy village");
}

/// Not a regular test: a live table for trying the Scene view in a real browser against the real
/// host and the real built page (`npm run build` first). Run with
/// `CK_LIVE_SECS=600 cargo test --lib live_scene_table -- --ignored --nocapture`; it prints the
/// web address and join code, writes them to `$CK_LIVE_INFO` if set, and plays a scripted story
/// (map keeper commands plus the GM's text) every `CK_LIVE_GAP` seconds (20). Optional:
/// `CK_LIVE_DELAY` seconds before the first turn, `CK_LIVE_ART` a folder of tile PNGs to use as
/// the campaign's art, `CK_LIVE_LOOP` to keep replaying the story.
#[test]
#[ignore]
fn live_scene_table() {
    // Real browsers: give them the app's own three minutes of silence, not the tests' two seconds.
    TEST_QUIET_MS.store(180_000, std::sync::atomic::Ordering::Relaxed);
    let w = world(true, true);
    let dir = w.st.lock().unwrap().dir.clone().unwrap();
    // Optional stand-in art (a folder of <name>.png), so the scene isn't flat colours before the art model runs.
    if let Ok(art) = std::env::var("CK_LIVE_ART") {
        let to = crate::campaign::keeper(&dir).join("tileset");
        std::fs::create_dir_all(&to).unwrap();
        for e in std::fs::read_dir(art).unwrap().flatten() {
            std::fs::copy(e.path(), to.join(e.file_name())).unwrap();
        }
    }
    let gap: u64 = std::env::var("CK_LIVE_GAP").ok().and_then(|s| s.parse().ok()).unwrap_or(20);
    let story = [
        "The road bends past the last of the trees and Millbrook opens up below you: thatched roofs, a mill wheel turning, and the smell of bread from the Rusty Flagon. Wren shades her eyes against the noon sun. Brann just grunts and checks his axe.",
        "Old Tom leans on the inn's doorframe and beckons you over. \"You'll be wanting the east road? Don't. Bandits took the old bridge three nights back. They charge a toll in blood.\" Wren thanks him and asks how many. \"Enough,\" he says.",
        "By the time you reach the river the sun is going down red. Two figures step out onto the bridge, and the bigger one raises a hand. \"That's far enough. The toll is everything you're carrying.\"",
        "The first drops of rain hit the planks as Brann charges. His axe catches the smaller bandit across the shield and sends him sprawling. Wren's spell cracks blue-white into the Bandit Chief, who staggers back, clutching his arm.",
        "The storm breaks in earnest. Soaked and bleeding, you leave the bandits groaning on the bridge and run for the only shelter in sight: a stone stair leading down into an old crypt. Inside, the air is still and cold. Something moves at the far end of the hall.",
        "The pale thing at the end of the hall hisses at your torchlight and drifts back into the dark. Brann doesn't wait for it to change its mind. He kneels by the old chest and forces the lid.",
        "There is no gold inside. There is light: a whirling violet hole that pulls you both in. You land hard on a metal deck. Alarms. Stars wheel past a huge window. A woman in a blue uniform spins round. \"Who are you? Never mind. Shields are failing!\" A slim white android at her side tilts its head at you.",
        "The deck lurches. A console bursts into sparks and fire. Something black and many-legged scuttles out of a vent: a boarding drone. ARC-7 fires, the captain yells to brace, and Wren's spell turns the drone into a shower of scrap. Brann laughs. \"Ha! Metal men bleed too.\"",
        "Another flash. Rain. Neon. You stand in a city alley between towers that vanish into the clouds, a yellow hover-cab humming beside you. Two figures step out of the steam: a thug with a chrome arm, and a woman whose fingers end in blades. \"Nowhere to run, choom.\"",
        "The world turns blue and silent. You float above a sunken reef, coral glowing around an old statue and a broken boat. An enormous turtle glides up to Wren and speaks into her mind: \"Breathe, little ones. The pearl is yours.\" Something purple stirs in the coral behind it.",
        "Dry boards under your feet, thunder outside. A grand hall, dust on every candle. On the stairs a pale woman in a torn wedding dress drifts down toward Wren. \"You came back... after all these years.\" She weeps, and the candles go out one by one. Brann raises his shield.",
    ];
    let secs: u64 = std::env::var("CK_LIVE_SECS").ok().and_then(|s| s.parse().ok()).unwrap_or(300);
    let info = json!({ "url": format!("http://127.0.0.1:{}", w.t.web_port.unwrap()), "code": w.t.code });
    println!("LIVE {info}");
    if let Ok(p) = std::env::var("CK_LIVE_INFO") {
        std::fs::write(p, info.to_string()).unwrap();
    }
    // Time for a browser to join before the story starts.
    let delay: u64 = std::env::var("CK_LIVE_DELAY").ok().and_then(|s| s.parse().ok()).unwrap_or(0);
    std::thread::sleep(Duration::from_secs(delay));
    let end = Instant::now() + Duration::from_secs(secs);
    // CK_LIVE_AI=<folder of live_ai_scenes output>: replay what the REAL helper model drew for each
    // genre (its map, looks, props, acts and fx exactly as saved) with the GM reply it was drawing.
    if let Ok(ai) = std::env::var("CK_LIVE_AI") {
        let order = ["fantasy_tavern_brawl", "starship_bridge_attack", "cyberpunk_chase", "pirate_boarding", "underwater_temple", "haunted_asylum", "western_showdown", "noir_detective_office"];
        let scenes: Vec<Value> = order.iter().filter_map(|n| std::fs::read_to_string(PathBuf::from(&ai).join(format!("{n}.json"))).ok()).filter_map(|s| serde_json::from_str(&s).ok()).collect();
        assert!(!scenes.is_empty(), "no scenes in {ai}");
        let mut i = 0;
        while Instant::now() < end {
            if i < scenes.len() || std::env::var("CK_LIVE_LOOP").is_ok() {
                let s = &scenes[i % scenes.len()];
                let area: crate::tilemap::Area = serde_json::from_value(s["view"].clone()).unwrap();
                crate::tilemap::put(&dir, &area).unwrap();
                println!("ai scene {i}: {} ({})", s["genre"], area.setting);
                let mut st = w.st.lock().unwrap();
                st.session.entries.push(Entry::text("user", s["player"].as_str().unwrap_or("")));
                st.session.entries.push(Entry::text("assistant", s["gm"].as_str().unwrap_or("")));
                drop(st);
                sync(&w.st, &w.t);
                i += 1;
            }
            std::thread::sleep(Duration::from_secs(gap));
        }
        return;
    }
    let mut i = 0;
    while Instant::now() < end {
        if i < LIVE_TURNS.len() || std::env::var("CK_LIVE_LOOP").is_ok() {
            let (n, errs) = crate::tilemap::apply(&dir, LIVE_TURNS[i % LIVE_TURNS.len()]).unwrap();
            println!("turn {i}: {n} commands, errors {errs:?}");
            w.st.lock().unwrap().session.entries.push(Entry::text("assistant", story[i % story.len()]));
            sync(&w.st, &w.t);
            i += 1;
        }
        std::thread::sleep(Duration::from_secs(gap));
    }
}

/// Not a regular test: the REAL helper model (whatever the app's settings pick) keeps the map for
/// eight hand-written GM replies in different genres, each in a fresh campaign, so we can see how
/// well the map keeper prompt works. It spends a little of the user's model budget. Run with
/// `cargo test --lib live_ai_scenes -- --ignored --nocapture`; each result (the view JSON plus what
/// applied and what failed) goes to `$CK_AI_OUT` (default: a temp folder, printed).
#[test]
#[ignore]
fn live_ai_scenes() {
    let cfg = crate::config::Config::load();
    let out = std::env::var("CK_AI_OUT").map(PathBuf::from).unwrap_or_else(|_| std::env::temp_dir().join(format!("ck-ai-scenes-{}", uuid::Uuid::new_v4())));
    std::fs::create_dir_all(&out).unwrap();
    println!("engine {} helper {:?}; writing to {}", cfg.engine, cfg.helper_model, out.display());
    let scenes: [(&str, &str, &str); 8] = [
        ("fantasy_tavern_brawl", "I throw my ale in the half-orc's face.",
         "The Prancing Stag goes silent. Ale drips from Grukk's tusks. The half-orc rises, knocking his stool over, and the whole common room scatters: the bard dives behind the bar, Mistress Hale yells \"Not again!\" from behind her counter, and two dwarves at the hearth table grab their mugs and cheer. Grukk swings a meaty fist at you, Kael. Your friend Lyra, the elf ranger, is already on her feet by the fireplace with a chair raised. Candles gutter on the long tables. Somewhere a dog starts barking."),
        ("starship_bridge_attack", "Raise the shields and return fire!",
         "\"Shields at forty percent!\" Ensign Tamsin shouts from the tactical console as the bridge of the ISS Meridian shudders. Through the great forward viewport you can see the pirate frigate wheeling for another pass, its guns flashing red. Captain Okoro, you grip the arms of your command chair. To your left, the ship's android XO, Vesper, calmly reroutes power, her silver face lit by holographic readouts. A panel at the engineering station bursts in a shower of sparks and smoke fills the back of the bridge. The second volley of your own railguns hammers into the frigate's flank."),
        ("noir_detective_office", "I pour two glasses of rye and ask her who sent her.",
         "Rain streaks the window of your office, the neon sign of the pawnshop across the street bleeding red through the blinds. It's past midnight. You pour the rye. The dame in the green coat, Vivian Marlowe, takes the glass but doesn't drink. \"Nobody sent me, Mr. Shaw. My brother is dead and the cops say he jumped.\" She slides a photograph across your desk, past the overflowing ashtray and the cold coffee. Behind her the filing cabinet drawer still hangs open from this afternoon. Out in the hallway a floorboard creaks: someone is listening at your door."),
        ("cyberpunk_chase", "I jack into the bike's autopilot and floor it.",
         "Your motorbike screams down the flooded freeway under a sky of holographic ads, Kira. Behind you two Arasaka hunter drones swoop low, searchlights sweeping the rain. A corporate armored van rams through the traffic, and a chromed street samurai named Hex leans out of its window with a smart rifle. Bullets spark off the concrete barrier. Ahead, the off-ramp drops into the neon market of Kowloon Stack, crowded with noodle stalls and vending machines. Your fixer, Mama Juno, crackles in your ear: \"Take the ramp, choom, or you're scrap!\""),
        ("pirate_boarding", "Swing across on the rigging and go for their captain!",
         "Grappling hooks bite into the rail of the Sea Wraith as your crew of the Crimson Gull roars. You swing across on a rope, Captain Mara, and land on her deck among barrels and coiled ropes. Cannon smoke rolls over both ships. Their captain, One-Eyed Silas, a scarred brute in a red coat with a pistol in each hand, bellows \"Cut them down!\" His parrot screeches from the mast. Your bosun, Big Ned, is right behind you with a boarding axe. A powder keg near the mainmast has caught fire."),
        ("underwater_temple", "We swim through the coral arch into the temple.",
         "Beyond the coral arch the sunken temple of Thal'Quor rises from the sea floor, its marble columns furred with sea anemones. Shafts of pale light fall through the water. Schools of silver fish part around you, Nerissa, and your companion Doran clutches his rebreather charm. At the temple steps a merfolk guardian with a coral trident blocks your way. \"The Drowned King sleeps. Turn back, surface-dwellers.\" Behind the guardian, something huge stirs in the dark of the inner sanctum: a vast eel with glowing eyes."),
        ("haunted_asylum", "I shine my flashlight down the corridor and call out.",
         "Your flashlight beam catches peeling paint and an overturned wheelchair in the east ward of Ravenhill Asylum. The beds are rusted, straps still dangling. Your partner Eli whispers that the EMF meter is going crazy. Then the beam finds her: a little girl in a white hospital gown standing at the end of the corridor, translucent, her feet not touching the floor. \"You shouldn't have come back, doctor,\" she says, and every door on the ward slams at once. The temperature plummets and your breath fogs. Somewhere behind you, a gurney rolls on its own."),
        ("western_showdown", "I step into the street and tell Black Jack to draw.",
         "High noon in Dry Gulch. The dusty main street empties: the undertaker pulls his shutters, a tumbleweed rolls past the water trough, and faces crowd the saloon windows. Black Jack Ketchum, in his long black duster, steps off the boardwalk forty paces away, hand hovering over his revolver. Sheriff Cobb, old and shaking, watches from the jailhouse porch. The church bell starts to ring twelve. You, Ellie Rose, settle your hat. On the last stroke he draws. Your gun barks first. Black Jack spins and falls in the dust."),
    ];
    let mut summary = Vec::new();
    for (genre, player, gm) in scenes {
        let d = std::env::temp_dir().join(format!("ck-ai-{genre}-{}", uuid::Uuid::new_v4())).join("c");
        crate::campaign::create(&d, "AI Scenes").unwrap();
        let started = Instant::now();
        let line = match crate::tilemap::update(&cfg, &d, player, gm) {
            Ok((n, errors)) => {
                let mut v = crate::tilemap::view(&d);
                if let Some(o) = v.as_object_mut() {
                    o.remove("art");
                }
                let len = |k: &str| v[k].as_array().map_or(0, |a| a.len());
                let tokens = v["tokens"].as_object().map_or(0, |t| t.len());
                let looks = v["tokens"].as_object().map_or(0, |t| t.values().filter(|t| t.get("look").is_some()).count());
                let lines = v["acts"].as_array().map_or(0, |a| a.iter().filter(|a| a.get("line").is_some()).count());
                let s = format!(
                    "{genre}: {n} applied, {} errors, setting {:?}, mood {:?}, time {} weather {}, {} props, {looks}/{tokens} tokens with looks, {} acts ({lines} with lines), {} fx, {:.0}s",
                    errors.len(), v["setting"].as_str().unwrap_or(""), v["mood"].as_str().unwrap_or(""), v["time"], v["weather"],
                    len("props"), len("acts"), len("fx"), started.elapsed().as_secs_f64()
                );
                let map = crate::tilemap::current(&d).map(|a| a.describe()).unwrap_or_default();
                let file = json!({ "genre": genre, "player": player, "gm": gm, "applied": n, "errors": errors, "view": v, "map": map });
                std::fs::write(out.join(format!("{genre}.json")), serde_json::to_string_pretty(&file).unwrap()).unwrap();
                for e in &errors {
                    println!("  {genre} error: {e}");
                }
                s
            }
            Err(e) => format!("{genre}: the model couldn't be reached: {e}"),
        };
        println!("{line}");
        summary.push(line);
    }
    std::fs::write(out.join("summary.txt"), summary.join("\n")).unwrap();
}

#[test]
fn ad_party_badges_are_public_but_unclaimed_screens_get_no_sheet() {
    let w = world(true, true);
    {
        let mut s = w.st.lock().unwrap();
        s.rules.enabled = true;
        s.rules.ruleset = "ad".into();
    }
    let _ann = seated(&w, "Ann", "Aria");
    until("AD sheet exists", || w.st.lock().unwrap().rules.ad.sheets.contains_key("Aria"));
    {
        let mut s = w.st.lock().unwrap();
        let sheet = s.rules.ad.sheets.get_mut("Aria").unwrap();
        sheet.level = 7;
        sheet.cls = Some("scout".into());
        sheet.attempts.insert("System only secret".into(), 1234.0);
    }
    let tv = w.browser("TV");
    tv.wait("welcome");
    let frame = tv.wait("table");
    assert!(frame["sheet"].is_null());
    let badge = &frame["state"]["table"]["seats"][0]["badge"];
    assert_eq!(badge["level"], 7);
    assert!(badge["class"].as_str().unwrap().eq_ignore_ascii_case("scout"));
    assert!(!badge["species"].as_str().unwrap().is_empty());
    assert_eq!(badge.as_object().unwrap().len(), 3);
    let bob = seated(&w, "Bob", "Brom");
    loop {
        let m = bob.wait("table");
        if m["sheet"]["name"] == "Brom" {
            assert_eq!(&m["state"]["table"]["seats"][0]["badge"], badge);
            assert!(!m.to_string().contains("System only secret"));
            break;
        }
    }
}

#[test]
fn linked_actions_are_escaped_and_only_back_another_party_member() {
    let w = world(false, true);
    claim_host(&*w.host, &w.st, &w.t, "Hero", true).unwrap();
    let mut ann = seated(&w, "Ann", "Aria");
    let mut bob = seated(&w, "Bob", "Brom");
    ann.say(json!({ "t": "submit", "action": "> cover & move", "assist": "Brom" }));
    bob.say(json!({ "t": "submit", "action": "> breach", "assist": "Brom" }));
    until("both acted", || w.seat("Ann").acted && w.seat("Bob").acted);
    assert!(w.host_acts("> watch"));
    let round = &w.rounds()[0];
    assert!(round.contains(r#"<action character="Aria" player="Ann" assist="Brom">&gt; cover &amp; move</action>"#), "{round}");
    assert_eq!(round.matches("assist=").count(), 1);
    assert!(w.seat("Ann").assist.is_none());
    ann.say(json!({ "t": "submit", "action": "> move", "assist": "Ghost" }));
    bob.say(json!({ "t": "submit", "pass": true, "assist": "Aria" }));
    until("both acted again", || w.seat("Ann").acted && w.seat("Bob").acted);
    assert!(w.host_acts("> watch"));
    assert!(!w.rounds()[1].contains("assist="));
}
