//! The picture map: a 64x64 grid of terrain tiles with tokens (the party, people, monsters) on
//! top, a place name and one line saying what is happening. It's for players who'd rather look
//! than read. A cheap helper model (Haiku, Gemini Flash, whatever `engine::helper` picks) keeps it
//! in step with the story: after each GM reply it gets the map and the reply and answers with
//! small drawing commands. The GM itself never spends a token on it.
//!
//! Each area (a town, a cave, the road) is kept on its own, so going back somewhere shows it as it
//! was. Data lives in `.keeper/tilemaps/`. A bad command is skipped; the good ones still apply.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::campaign::keeper;
use crate::config::Config;
use crate::util::atomic_write;

pub const SIZE: usize = 64;

/// (letter the model writes, name). The page draws each name as a 64x64 pixel-art tile.
pub const TERRAIN: &[(char, &str)] = &[
    ('.', "grass"),
    ('T', "forest"),
    ('~', "water"),
    ('W', "deep"),
    (':', "sand"),
    ('=', "road"),
    (',', "dirt"),
    ('_', "floor"),
    ('#', "wall"),
    ('^', "mountain"),
    ('*', "snow"),
    ('%', "swamp"),
    ('!', "lava"),
    ('H', "bridge"),
    ('D', "door"),
    ('B', "building"),
    ('C', "cave"),
    ('f', "farm"),
    ('o', "rock"),
    (' ', "void"),
    // Added for any kind of story (sci-fi, city, underwater, horror…).
    ('i', "ice"),
    ('a', "ash"),
    ('m', "mud"),
    ('s', "stone"),
    ('M', "marble"),
    ('c', "carpet"),
    ('p', "planks"),
    ('X', "metal"),
    ('t', "tiles"),
    ('n', "concrete"),
    ('A', "asphalt"),
    ('G', "glass"),
    ('h', "hull"),
    ('Y', "crystal"),
    ('k', "coral"),
    ('b', "seabed"),
    ('J', "jungle"),
    ('d', "dunes"),
    ('|', "cliff"),
    ('O', "pit"),
    ('&', "acid"),
    ('r', "rubble"),
    ('+', "fence"),
    ('Q', "hedge"),
    ('F', "flowers"),
    ('g', "grave"),
    ('R', "ruins"),
    ('K', "tower"),
    ('Z', "machine"),
    ('L', "shelf"),
    ('P', "pillar"),
    ('S', "space"),
];

/// Other words a model reaches for, -> the terrain name.
const TERRAIN_ALIASES: &[(&str, &str)] = &[
    ("trees", "forest"), ("woods", "forest"), ("wood", "planks"), ("river", "water"), ("lake", "water"), ("pond", "water"),
    ("stream", "water"), ("ocean", "deep"), ("sea", "deep"), ("beach", "sand"), ("path", "dirt"), ("street", "road"),
    ("cobbles", "stone"), ("cobblestone", "stone"), ("cobblestones", "stone"), ("flagstones", "stone"), ("boards", "planks"),
    ("floorboards", "floor"), ("steel", "metal"), ("plating", "metal"), ("window", "glass"), ("windows", "glass"),
    ("bulkhead", "hull"), ("skyscraper", "tower"), ("chasm", "pit"), ("hole", "pit"), ("abyss", "pit"), ("graveyard", "grave"),
    ("cemetery", "grave"), ("tombstones", "grave"), ("bookshelf", "shelf"), ("bookshelves", "shelf"), ("shelves", "shelf"),
    ("column", "pillar"), ("columns", "pillar"), ("stars", "space"), ("vacuum", "space"), ("starfield", "space"), ("rug", "carpet"),
    ("sidewalk", "concrete"), ("pavement", "concrete"), ("tarmac", "asphalt"), ("desert", "dunes"), ("seafloor", "seabed"),
    ("reef", "coral"), ("kelp", "coral"), ("seaweed", "coral"), ("ruin", "ruins"), ("machinery", "machine"), ("tile", "tiles"), ("plank", "planks"), ("flower", "flowers"),
    ("hills", "rock"), ("hill", "rock"), ("bog", "swamp"), ("marsh", "swamp"), ("rocks", "rock"), ("bricks", "wall"), ("black", "void"),
    ("nothing", "void"), ("empty", "void"), ("slime", "acid"), ("toxic", "acid"), ("brush", "hedge"), ("rubbish", "rubble"),
];

pub const KINDS: &[&str] = &["hero", "ally", "npc", "enemy", "monster", "item", "chest", "camp", "quest", "animal", "undead", "spirit", "robot", "vehicle", "boss"];

/// Words a model writes instead of a kind. The specific ones (dragon, zombie, car) also become
/// the token's look, so the Scene still draws a dragon.
const KIND_ALIASES: &[(&str, &[&str])] = &[
    ("hero", &["player", "pc", "party", "adventurer", "protagonist"]),
    ("ally", &["friend", "companion", "pet", "follower", "sidekick", "familiar", "hireling"]),
    ("npc", &["person", "people", "villager", "civilian", "citizen", "neutral", "bystander", "human", "character", "merchant", "shopkeeper", "trader",
              "guard", "child", "kid", "man", "woman", "priest", "noble", "king", "queen", "innkeeper", "bartender", "crowd", "stranger", "captain", "scientist", "doctor", "officer"]),
    ("enemy", &["foe", "hostile", "bandit", "soldier", "thug", "cultist", "assassin", "pirate", "raider", "gangster", "mercenary", "outlaw", "criminal", "agent", "brigand"]),
    ("monster", &["creature", "dragon", "demon", "devil", "goblin", "orc", "troll", "ogre", "giant", "spider", "slime", "kraken", "alien", "mutant",
                  "elemental", "golem", "horror", "fiend", "werewolf", "hydra", "basilisk", "wyvern", "imp", "kobold", "gnoll", "insect", "worm", "tentacle",
                  "beholder", "minotaur", "chimera", "griffin", "gryphon", "harpy", "sea-monster", "abomination", "xenomorph", "beastman", "lizardfolk"]),
    ("animal", &["beast", "wolf", "dog", "horse", "bear", "cat", "bird", "rat", "boar", "deer", "snake", "shark", "fish", "eagle", "hawk", "crow", "raven",
                 "owl", "lion", "tiger", "panther", "cow", "sheep", "goat", "pig", "chicken", "fox", "bat", "whale", "dolphin", "octopus", "crab", "mount",
                 "pony", "mule", "ox", "camel", "frog", "monkey", "ape", "gorilla", "hound", "stag", "elk", "seal", "turtle", "parrot"]),
    ("undead", &["zombie", "skeleton", "ghoul", "vampire", "mummy", "lich", "wight", "revenant", "corpse", "draugr", "deathknight", "dead"]),
    ("spirit", &["ghost", "phantom", "wraith", "spectre", "specter", "apparition", "wisp", "shade", "poltergeist", "banshee", "soul", "angel", "fairy",
                 "fae", "sprite", "djinn", "genie", "hologram"]),
    ("robot", &["droid", "android", "machine", "bot", "mech", "cyborg", "drone", "automaton", "construct", "ai", "synth", "turret", "sentinel", "robo"]),
    ("vehicle", &["car", "ship", "starship", "spaceship", "shuttle", "boat", "truck", "van", "bike", "motorcycle", "cart", "wagon", "carriage", "train",
                  "tank", "plane", "airship", "submarine", "hovercar", "taxi", "bus", "jet", "fighter", "speeder", "galleon", "sloop", "canoe", "raft", "stagecoach"]),
    ("boss", &["villain", "bbeg", "overlord", "warlord", "archenemy", "nemesis", "mastermind", "tyrant", "leader"]),
    ("item", &["object", "thing", "treasure", "loot", "weapon", "key", "artifact", "artefact", "relic", "gem", "scroll", "potion", "book", "letter",
               "map", "sword", "orb", "gold", "coin", "coins", "device", "bomb", "crystal", "idol", "amulet", "ring", "note", "datapad", "clue"]),
    ("chest", &["box", "crate", "coffer", "safe", "strongbox", "lockbox", "cache", "stash", "locker"]),
    ("camp", &["campsite", "tent", "base", "hideout", "shelter", "campfire", "bonfire", "outpost"]),
    ("quest", &["objective", "goal", "marker", "target", "destination", "waypoint", "exit", "entrance", "poi"]),
];
/// Alias words too vague to be a look.
const GENERIC: &[&str] = &["player", "pc", "party", "friend", "companion", "person", "people", "human", "character", "foe", "hostile", "creature", "beast",
    "object", "thing", "neutral", "objective", "goal", "marker", "target", "villain", "citizen", "bystander", "civilian", "stranger", "leader", "poi"];

/// A token kind from whatever word the model wrote, plus the look that word implies (if any).
/// Unknown words never fail: they become a neutral person (npc) that looks like the word.
pub fn kind_of(word: &str) -> (String, Option<String>) {
    let w = word.trim().to_lowercase();
    if w.is_empty() {
        return ("npc".into(), None);
    }
    let mut tries = vec![w.clone()];
    if let Some(s) = w.strip_suffix("es").filter(|s| s.len() > 2) {
        tries.push(s.into());
    }
    if let Some(s) = w.strip_suffix('s').filter(|s| s.len() > 2) {
        tries.push(s.into());
    }
    for t in &tries {
        if KINDS.contains(&t.as_str()) {
            return (t.clone(), None);
        }
    }
    for t in &tries {
        if let Some((k, _)) = KIND_ALIASES.iter().find(|(_, ws)| ws.contains(&t.as_str())) {
            return (k.to_string(), (!GENERIC.contains(&t.as_str())).then(|| w.replace(['-', '_'], " ")));
        }
    }
    ("npc".into(), Some(w.replace(['-', '_'], " ")))
}

/// Light and weather the Scene view draws the area under.
pub const TIMES: &[&str] = &["dawn", "day", "dusk", "night"];
pub const WEATHERS: &[&str] = &["clear", "rain", "fog", "snow", "storm", "sandstorm", "blizzard", "ash", "wind", "leaves", "embers", "spores"];
const TIME_ALIASES: &[(&str, &str)] = &[
    ("sunrise", "dawn"), ("morning", "dawn"), ("daybreak", "dawn"), ("noon", "day"), ("midday", "day"), ("afternoon", "day"), ("daytime", "day"),
    ("daylight", "day"), ("sunset", "dusk"), ("evening", "dusk"), ("twilight", "dusk"), ("midnight", "night"), ("nighttime", "night"), ("night-time", "night"),
];
const WEATHER_ALIASES: &[(&str, &str)] = &[
    ("mist", "fog"), ("misty", "fog"), ("foggy", "fog"), ("haze", "fog"), ("hazy", "fog"), ("smog", "fog"), ("drizzle", "rain"), ("rainy", "rain"),
    ("raining", "rain"), ("shower", "rain"), ("showers", "rain"), ("downpour", "rain"), ("thunderstorm", "storm"), ("thunder", "storm"),
    ("lightning", "storm"), ("stormy", "storm"), ("tempest", "storm"), ("hurricane", "storm"), ("ashfall", "ash"), ("ashes", "ash"),
    ("volcanic", "ash"), ("windy", "wind"), ("gale", "wind"), ("gusts", "wind"), ("breeze", "wind"), ("autumn", "leaves"), ("sparks", "embers"),
    ("cinders", "embers"), ("sand", "sandstorm"), ("dust", "sandstorm"), ("duststorm", "sandstorm"), ("sunny", "clear"), ("fair", "clear"),
    ("calm", "clear"), ("cloudy", "clear"), ("overcast", "clear"), ("none", "clear"), ("snowy", "snow"), ("snowing", "snow"), ("snowfall", "snow"),
    ("whiteout", "blizzard"), ("pollen", "spores"), ("motes", "spores"),
];

/// A whole phrase, or failing that any of its words, in `known` or its aliases.
fn pick(phrase: &str, known: &[&'static str], aliases: &[(&str, &'static str)]) -> Option<&'static str> {
    let p = phrase.trim().to_lowercase();
    let one = |w: &str| known.iter().find(|k| **k == w).copied().or_else(|| aliases.iter().find(|(a, _)| *a == w).map(|(_, k)| *k));
    one(&p).or_else(|| p.split(|c: char| !c.is_alphanumeric() && c != '-').filter(|w| !w.is_empty()).find_map(one))
}

pub const MAX_ACTS: usize = 12;
pub const MAX_PROPS: usize = 300;
pub const MAX_FX: usize = 12;

/// One thing someone visibly did in the latest reply: `who` (and `at`) are token names; `line`
/// is what they said, if anything.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Act {
    pub verb: String,
    pub who: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Token {
    pub x: usize,
    pub y: usize,
    pub kind: String,
    /// What they look like, in the model's words ("towering red dragon").
    #[serde(skip_serializing_if = "String::is_empty")]
    pub look: String,
}

/// A thing on a tile: a prop (table, campfire, console) or a one-off effect (explosion).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Mark {
    pub kind: String,
    pub x: usize,
    pub y: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Area {
    pub name: String,
    /// SIZE rows of SIZE terrain letters.
    pub rows: Vec<String>,
    pub tokens: BTreeMap<String, Token>,
    pub labels: BTreeMap<String, (usize, usize)>,
    /// What is happening right now, in a few words.
    pub now: String,
    /// dawn, day, dusk or night.
    pub time: String,
    /// One of WEATHERS.
    pub weather: String,
    /// What happened in the latest reply only; cleared at the start of every `apply`.
    pub acts: Vec<Act>,
    /// Things standing on tiles, at most one per tile.
    pub props: Vec<Mark>,
    /// The kind of world, in free words ("sci-fi starship", "haunted victorian manor").
    pub setting: String,
    /// One word for the feeling ("tense", "eerie").
    pub mood: String,
    /// One-off effects in the latest reply only, cleared like `acts`.
    pub fx: Vec<Mark>,
}

impl Default for Area {
    fn default() -> Self {
        Area {
            name: String::new(),
            rows: vec![".".repeat(SIZE); SIZE],
            tokens: BTreeMap::new(),
            labels: BTreeMap::new(),
            now: String::new(),
            time: "day".into(),
            weather: "clear".into(),
            acts: Vec::new(),
            props: Vec::new(),
            setting: String::new(),
            mood: String::new(),
            fx: Vec::new(),
        }
    }
}

fn terrain(word: &str) -> Result<char, String> {
    let raw = word.trim();
    // A single letter is the map's own letter, case and all (M marble, m mud).
    let mut cs = raw.chars();
    if let (Some(c), None) = (cs.next(), cs.next()) {
        if let Some((t, _)) = TERRAIN.iter().find(|(t, _)| *t == c) {
            return Ok(*t);
        }
    }
    let w = raw.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
    let one = |n: &str| {
        let n = TERRAIN_ALIASES.iter().find(|(a, _)| *a == n).map(|(_, t)| *t).unwrap_or(n);
        TERRAIN.iter().find(|(_, t)| *t == n).map(|(c, _)| *c)
    };
    let each = |n: &str| one(n).or_else(|| n.strip_suffix('s').and_then(one));
    // "stone wall" -> wall, "metal plating" -> metal: whole phrase, then the last word, then the first.
    let ws: Vec<&str> = w.split(' ').collect();
    each(&w)
        .or_else(|| ws.last().and_then(|l| each(l)))
        .or_else(|| ws.first().and_then(|f| each(f)))
        .ok_or_else(|| format!("unknown terrain '{word}'"))
}

fn coord(t: Option<&str>) -> Result<usize, String> {
    let n: usize = t.and_then(|s| s.parse().ok()).ok_or("needs whole-number coordinates")?;
    if n >= SIZE { Err(format!("coordinates go from 0 to {}", SIZE - 1)) } else { Ok(n) }
}

/// Free text the model wrote, trimmed of quotes and cut to `max` characters.
fn clean(s: &str, max: usize) -> String {
    let q: &[char] = &['"', '\'', '“', '”', '‘', '’', '`'];
    let s = s.trim().trim_start_matches([':', '-', ',', '—', '–', '=']).trim().trim_matches(q).trim();
    s.chars().take(max).collect::<String>().trim_end().to_string()
}

/// A prop or effect word: lower case letters, digits and hyphens ("red-banner"), at most 24.
fn thing_word(s: &str) -> String {
    let w: String = s.trim().to_lowercase().chars().map(|c| if c.is_whitespace() || c == '_' { '-' } else { c }).filter(|c| c.is_alphanumeric() || *c == '-').collect();
    w.trim_matches('-').chars().take(24).collect::<String>().trim_end_matches('-').to_string()
}

fn tidy_marks(v: &mut Vec<Mark>, max: usize, one_per_tile: bool) {
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<Mark> = Vec::new();
    for mut m in std::mem::take(v).into_iter().rev() {
        m.kind = thing_word(&m.kind);
        if m.kind.is_empty() || m.x >= SIZE || m.y >= SIZE || (one_per_tile && !seen.insert((m.x, m.y))) {
            continue;
        }
        out.push(m);
    }
    out.reverse();
    let skip = out.len().saturating_sub(max);
    *v = out.split_off(skip);
}

impl Area {
    fn set(&mut self, x: usize, y: usize, c: char) {
        if x < SIZE && y < SIZE {
            let mut r: Vec<char> = self.rows[y].chars().collect();
            r[x] = c;
            self.rows[y] = r.into_iter().collect();
        }
    }

    fn fix(&mut self) {
        self.rows.resize(SIZE, String::new());
        for r in self.rows.iter_mut() {
            let mut v: Vec<char> = r.chars().map(|c| if TERRAIN.iter().any(|(t, _)| *t == c) { c } else { '.' }).take(SIZE).collect();
            v.resize(SIZE, '.');
            *r = v.into_iter().collect();
        }
        self.time = pick(&self.time, TIMES, TIME_ALIASES).unwrap_or("day").into();
        self.weather = pick(&self.weather, WEATHERS, WEATHER_ALIASES).unwrap_or("clear").into();
        self.acts.truncate(MAX_ACTS);
        for a in self.acts.iter_mut() {
            a.line = a.line.as_deref().map(|l| clean(l, 140)).filter(|l| !l.is_empty());
        }
        for t in self.tokens.values_mut() {
            t.x = t.x.min(SIZE - 1);
            t.y = t.y.min(SIZE - 1);
            let (kind, look) = kind_of(&t.kind);
            t.kind = kind;
            if t.look.trim().is_empty() {
                t.look = look.unwrap_or_default();
            }
            t.look = clean(&t.look, 100);
        }
        tidy_marks(&mut self.props, MAX_PROPS, true);
        tidy_marks(&mut self.fx, MAX_FX, false);
        self.setting = clean(&self.setting, 60);
        self.mood = clean(&self.mood, 30).to_lowercase();
    }

    /// Where a prop or effect goes: `<word> <x> <y>` (or `<x> <y> <word>`; an effect may name a
    /// token instead: `fx fire Old Barn`).
    fn spot(&self, ws: &[&str], what: &str) -> Result<(String, usize, usize), String> {
        let num = |s: &str| s.parse::<usize>().is_ok();
        let n = ws.len();
        let (word, x, y) = if n >= 3 && num(ws[n - 2]) && num(ws[n - 1]) {
            (ws[..n - 2].join("-"), coord(Some(ws[n - 2]))?, coord(Some(ws[n - 1]))?)
        } else if n >= 3 && num(ws[0]) && num(ws[1]) {
            (ws[2..].join("-"), coord(Some(ws[0]))?, coord(Some(ws[1]))?)
        } else if n >= 2 && what == "fx" {
            let name = self.token_name(&ws[1..].join(" ")).map_err(|_| format!("{what} needs a word then x y"))?;
            let t = &self.tokens[&name];
            (ws[0].to_string(), t.x, t.y)
        } else {
            return Err(format!("{what} needs a word then x y"));
        };
        let word = thing_word(&word);
        if word.is_empty() {
            return Err(format!("{what} needs a word then x y"));
        }
        Ok((word, x, y))
    }

    /// `look Old Tom : grizzled innkeeper` -> ("Old Tom", "grizzled innkeeper"): the longest token
    /// name the text starts with, and what follows it.
    fn named<'a>(&self, text: &'a str) -> Option<(String, String)> {
        let low = text.to_lowercase();
        self.tokens
            .keys()
            .filter(|k| {
                let k = k.to_lowercase();
                low.starts_with(&k) && low[k.len()..].chars().next().is_none_or(|c| c.is_whitespace() || ":,-—(".contains(c))
            })
            .max_by_key(|k| k.len())
            .map(|k| {
                let n = k.chars().count();
                (k.clone(), text.chars().skip(n).collect())
            })
    }

    /// The token's own spelling of a name, matched case-insensitively.
    fn token_name(&self, name: &str) -> Result<String, String> {
        let name = name.trim();
        self.tokens.keys().find(|k| k.eq_ignore_ascii_case(name)).cloned().ok_or_else(|| format!("no token called {name}"))
    }

    /// One drawing command inside this area. Switching areas is handled by `apply`.
    pub fn edit(&mut self, line: &str) -> Result<(), String> {
        let mut t = line.split_whitespace();
        let verb = t.next().unwrap_or("").to_lowercase();
        let rest = |t: std::str::SplitWhitespace| t.collect::<Vec<_>>().join(" ");
        match verb.as_str() {
            "put" => {
                let (x, y) = (coord(t.next())?, coord(t.next())?);
                let c = terrain(&rest(t))?;
                self.set(x, y, c);
            }
            "fill" | "rect" => {
                let (x, y) = (coord(t.next())?, coord(t.next())?);
                let w: usize = t.next().and_then(|s| s.parse().ok()).ok_or("fill needs x y w h terrain")?;
                let h: usize = t.next().and_then(|s| s.parse().ok()).ok_or("fill needs x y w h terrain")?;
                let c = terrain(&rest(t))?;
                for j in y..(y + h).min(SIZE) {
                    for i in x..(x + w).min(SIZE) {
                        self.set(i, j, c);
                    }
                }
            }
            "line" => {
                let (x0, y0, x1, y1) = (coord(t.next())? as i64, coord(t.next())? as i64, coord(t.next())? as i64, coord(t.next())? as i64);
                let c = terrain(&rest(t))?;
                // Bresenham, so roads and rivers join up without gaps.
                let (dx, dy) = ((x1 - x0).abs(), -(y1 - y0).abs());
                let (sx, sy) = (if x0 < x1 { 1 } else { -1 }, if y0 < y1 { 1 } else { -1 });
                let (mut x, mut y, mut err) = (x0, y0, dx + dy);
                loop {
                    self.set(x as usize, y as usize, c);
                    if x == x1 && y == y1 {
                        break;
                    }
                    let e2 = 2 * err;
                    if e2 >= dy {
                        err += dy;
                        x += sx;
                    }
                    if e2 <= dx {
                        err += dx;
                        y += sy;
                    }
                }
            }
            "circle" => {
                let (cx, cy) = (coord(t.next())? as i64, coord(t.next())? as i64);
                let r: i64 = t.next().and_then(|s| s.parse().ok()).filter(|r| *r <= SIZE as i64).ok_or("circle needs x y radius terrain")?;
                let c = terrain(&rest(t))?;
                for j in (cy - r).max(0)..=(cy + r).min(SIZE as i64 - 1) {
                    for i in (cx - r).max(0)..=(cx + r).min(SIZE as i64 - 1) {
                        if (i - cx).pow(2) + (j - cy).pow(2) <= r * r + r {
                            self.set(i as usize, j as usize, c);
                        }
                    }
                }
            }
            "token" => {
                let word = t.next().unwrap_or("");
                if word.is_empty() || word.parse::<f64>().is_ok() {
                    return Err("token needs a kind first: token <kind> <x> <y> <Name>".into());
                }
                let (kind, implied) = kind_of(word);
                let (x, y) = (coord(t.next())?, coord(t.next())?);
                // `token robot 3 4 K-9 : rusty silver robot` works too.
                let all = rest(t);
                let (name, look) = match all.split_once(" : ") {
                    Some((n, l)) => (n.trim().to_string(), clean(l, 100)),
                    None => (all.trim().to_string(), String::new()),
                };
                if name.is_empty() {
                    return Err("token needs a name".into());
                }
                let old = self.tokens.keys().find(|k| k.eq_ignore_ascii_case(&name)).cloned();
                let kept = old.and_then(|o| self.tokens.remove(&o)).map(|o| o.look).unwrap_or_default();
                // A look said now wins, then the one it had, then what the kind word implies.
                let look = [look, kept, implied.unwrap_or_default()].into_iter().find(|l| !l.is_empty()).unwrap_or_default();
                self.tokens.insert(name, Token { x, y, kind, look: clean(&look, 100) });
            }
            "move" => {
                let (x, y) = (coord(t.next())?, coord(t.next())?);
                let name = rest(t);
                let tk = self.tokens.iter_mut().find(|(k, _)| k.eq_ignore_ascii_case(&name)).map(|p| p.1).ok_or_else(|| format!("no token called {name}"))?;
                tk.x = x;
                tk.y = y;
            }
            "remove" => {
                let name = rest(t);
                let k = self.tokens.keys().find(|k| k.eq_ignore_ascii_case(&name)).cloned().ok_or_else(|| format!("no token called {name}"))?;
                self.tokens.remove(&k);
            }
            "label" => {
                let (x, y) = (coord(t.next())?, coord(t.next())?);
                let text: String = rest(t).chars().take(40).collect();
                if text.is_empty() {
                    return Err("label needs text".into());
                }
                self.labels.retain(|k, _| !k.eq_ignore_ascii_case(&text));
                self.labels.insert(text, (x, y));
            }
            "unlabel" => {
                let text = rest(t);
                self.labels.retain(|k, _| !k.eq_ignore_ascii_case(&text));
            }
            "now" => self.now = rest(t).chars().take(160).collect(),
            "time" => {
                let w = rest(t);
                self.time = pick(&w, TIMES, TIME_ALIASES).ok_or_else(|| format!("time must be one of {}", TIMES.join(", ")))?.into();
            }
            "weather" => {
                let w = rest(t);
                self.weather = pick(&w, WEATHERS, WEATHER_ALIASES).ok_or_else(|| format!("weather must be one of {}", WEATHERS.join(", ")))?.into();
            }
            "setting" => {
                let w = clean(&rest(t), 60);
                if w.is_empty() {
                    return Err("setting needs a few words: setting sci-fi starship".into());
                }
                self.setting = w;
            }
            "mood" => {
                let w = clean(&rest(t), 30).to_lowercase();
                if w.is_empty() {
                    return Err("mood needs a word: mood tense".into());
                }
                self.mood = w;
            }
            "look" => {
                let all = rest(t);
                let (name, look) = self.named(&all).ok_or("look needs the name of a token on the map, then what it looks like")?;
                let look = clean(&look, 100);
                if look.is_empty() {
                    return Err(format!("look needs a description after {name}"));
                }
                if let Some(tk) = self.tokens.get_mut(&name) {
                    tk.look = look;
                }
            }
            "prop" => {
                let ws: Vec<&str> = t.collect();
                let (kind, x, y) = self.spot(&ws, "prop")?;
                let had = self.props.iter().any(|p| (p.x, p.y) == (x, y));
                if !had && self.props.len() >= MAX_PROPS {
                    return Err(format!("at most {MAX_PROPS} props in one area"));
                }
                self.props.retain(|p| (p.x, p.y) != (x, y));
                self.props.push(Mark { kind, x, y });
            }
            "unprop" => {
                let (x, y) = (coord(t.next())?, coord(t.next())?);
                let n = self.props.len();
                self.props.retain(|p| (p.x, p.y) != (x, y));
                if n == self.props.len() {
                    return Err(format!("no prop at {x} {y}"));
                }
            }
            "fx" => {
                let ws: Vec<&str> = t.collect();
                let (kind, x, y) = self.spot(&ws, "fx")?;
                if self.fx.len() >= MAX_FX {
                    return Err(format!("at most {MAX_FX} fx per reply"));
                }
                self.fx.push(Mark { kind, x, y });
            }
            "act" => {
                let v: String = t.next().unwrap_or("").to_lowercase().chars().filter(|c| *c != '-' && *c != '_').collect();
                if v.is_empty() || v.chars().count() > 16 || !v.chars().all(char::is_alphabetic) {
                    return Err("act needs a one-word verb: act <verb> <Name> [-> <Target>] [: what they said]".into());
                }
                if self.acts.len() >= MAX_ACTS {
                    return Err(format!("at most {MAX_ACTS} acts per reply"));
                }
                let all = rest(t);
                let (names, line) = match all.split_once(':') {
                    Some((n, l)) => (n.to_string(), Some(clean(l, 140)).filter(|l| !l.is_empty())),
                    None => (all, None),
                };
                let (who, at) = match names.split_once("->") {
                    Some((w, a)) => (w, Some(a)),
                    None => (names.as_str(), None),
                };
                let who = self.token_name(who)?;
                let at = at.map(|a| self.token_name(a)).transpose()?;
                self.acts.push(Act { verb: v, who, at, line });
            }
            other => return Err(format!("unknown command '{other}'")),
        }
        Ok(())
    }

    /// The map as the helper reads it: a coordinate ruler, the rows, then what's on it.
    pub fn describe(&self) -> String {
        let or = |s: &str| if s.is_empty() { "(not set)".to_string() } else { s.to_string() };
        let mut s = format!(
            "AREA: {}\nSETTING: {}\nMOOD: {}\nNOW: {}\nTIME: {}\nWEATHER: {}\n",
            self.name,
            or(&self.setting),
            or(&self.mood),
            self.now,
            self.time,
            self.weather
        );
        s.push_str("    ");
        for x in 0..SIZE {
            s.push(char::from(b'0' + (x % 10) as u8));
        }
        s.push('\n');
        for (y, r) in self.rows.iter().enumerate() {
            s.push_str(&format!("{y:>2}  {r}\n"));
        }
        s.push_str("TOKENS:\n");
        for (n, t) in &self.tokens {
            s.push_str(&format!("  {} {} {} {n}", t.kind, t.x, t.y));
            if !t.look.is_empty() {
                s.push_str(&format!(" | look: {}", t.look));
            }
            s.push('\n');
        }
        // Grouped by word, so 40 chairs cost one line: "chair: 3 4, 5 4".
        s.push_str("PROPS:\n");
        let mut by: BTreeMap<&str, Vec<String>> = BTreeMap::new();
        for p in &self.props {
            by.entry(p.kind.as_str()).or_default().push(format!("{} {}", p.x, p.y));
        }
        for (k, at) in by {
            s.push_str(&format!("  {k}: {}\n", at.join(", ")));
        }
        s.push_str("LABELS:\n");
        for (n, (x, y)) in &self.labels {
            s.push_str(&format!("  {x} {y} {n}\n"));
        }
        s
    }
}

fn slug(name: &str) -> String {
    let s: String = name.trim().to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '_' }).collect();
    if s.trim_matches('_').is_empty() { "area".into() } else { s.chars().take(60).collect() }
}

fn folder(dir: &Path) -> PathBuf {
    keeper(dir).join("tilemaps")
}

fn load(dir: &Path, name: &str) -> Option<Area> {
    let mut a: Area = serde_json::from_str(&std::fs::read_to_string(folder(dir).join(format!("{}.json", slug(name)))).ok()?).ok()?;
    a.fix();
    Some(a)
}

fn store(dir: &Path, a: &Area) -> Result<(), String> {
    atomic_write(&folder(dir).join(format!("{}.json", slug(&a.name))), serde_json::to_string(a).unwrap_or_default().as_bytes())?;
    atomic_write(&folder(dir).join("_current.txt"), a.name.as_bytes())
}

/// Make `a` the current area as it is (tests replaying saved model output).
#[cfg(test)]
pub(crate) fn put(dir: &Path, a: &Area) -> Result<(), String> {
    let mut a = a.clone();
    a.fix();
    store(dir, &a)
}

/// Things the GM said that a picture can't show (what was learned, gained, agreed), newest last.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Note {
    pub text: String,
    pub at: i64,
}

pub const MAX_NOTES: usize = 60;
pub const MAX_SNAPSHOTS: usize = 24;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub idx: usize,
    pub area: Option<Area>,
    pub notes: Vec<Note>,
}

fn snapshots_path(dir: &Path) -> PathBuf {
    folder(dir).join("_snapshots.json")
}

fn load_snapshots(dir: &Path) -> Vec<Snapshot> {
    std::fs::read_to_string(snapshots_path(dir)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// Capture the current area and notes before turn `idx` updates the picture map, so `/undo`
/// rewinds the 3-D Scene and picture map right alongside the story and RPG state.
pub fn save_snapshot(dir: &Path, idx: usize) {
    let mut list = load_snapshots(dir);
    list.retain(|s| s.idx != idx);
    list.push(Snapshot { idx, area: current(dir), notes: notes(dir) });
    if list.len() > MAX_SNAPSHOTS {
        let drop_n = list.len() - MAX_SNAPSHOTS;
        list.drain(..drop_n);
    }
    let _ = atomic_write(&snapshots_path(dir), serde_json::to_string(&list).unwrap_or_default().as_bytes());
}

/// Restore the picture map and 3-D Scene to how they looked before turn `idx`.
pub fn restore_snapshot(dir: &Path, idx: usize) -> bool {
    let mut list = load_snapshots(dir);
    let Some(pos) = list.iter().rposition(|s| s.idx == idx) else {
        return false;
    };
    let snap = list[pos].clone();
    list.retain(|s| s.idx < idx);
    let _ = atomic_write(&snapshots_path(dir), serde_json::to_string(&list).unwrap_or_default().as_bytes());
    match snap.area {
        Some(mut a) => {
            a.fix();
            let _ = store(dir, &a);
        }
        None => {
            let _ = std::fs::remove_file(folder(dir).join("_current.txt"));
        }
    }
    let _ = atomic_write(&folder(dir).join("_notes.json"), serde_json::to_string(&snap.notes).unwrap_or_default().as_bytes());
    true
}

fn notes(dir: &Path) -> Vec<Note> {
    std::fs::read_to_string(folder(dir).join("_notes.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn current(dir: &Path) -> Option<Area> {
    let name = std::fs::read_to_string(folder(dir).join("_current.txt")).ok()?;
    load(dir, name.trim())
}

/// Changes whenever the map, its notes or its art change. Cheap: file times only.
pub fn stamp(dir: &Path) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for d in [folder(dir), keeper(dir).join("tileset")] {
        for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
            e.file_name().hash(&mut h);
            e.metadata().and_then(|m| m.modified()).ok().hash(&mut h);
        }
    }
    h.finish()
}

/// What the page draws.
pub fn view(dir: &Path) -> Value {
    let notes = notes(dir);
    // Kept within JavaScript's exact integers so the page sees every change.
    let stamp = stamp(dir) & ((1u64 << 53) - 1);
    match current(dir) {
        None if !notes.is_empty() => json!({ "size": SIZE, "name": "", "now": "", "rows": [], "tokens": {}, "labels": {}, "terrain": {}, "notes": notes, "art": {},
                                             "time": "day", "weather": "clear", "acts": [], "props": [], "setting": "", "mood": "", "fx": [], "stamp": stamp }),
        Some(a) => json!({ "notes": notes, "art": crate::tileart::all(dir), "size": SIZE, "name": a.name, "now": a.now, "rows": a.rows, "tokens": a.tokens, "labels": a.labels,
                           "terrain": TERRAIN.iter().map(|(c, n)| (c.to_string(), *n)).collect::<BTreeMap<_, _>>(),
                           "time": a.time, "weather": a.weather, "acts": a.acts, "props": a.props, "setting": a.setting, "mood": a.mood, "fx": a.fx,
                           "stamp": stamp }),
        None => Value::Null,
    }
}

/// Run a block of commands against the current area. `area <name>` switches (or starts) an area;
/// `new <terrain> <name>` starts one afresh, filled with that terrain. Returns (applied, errors).
///
/// Acts and fx describe only the latest reply: they are cleared first, and when the batch changes
/// area they belong to the area it ends in. Time, weather, mood and setting follow the party into
/// the next area (setting only when that area has none of its own).
pub fn apply(dir: &Path, body: &str) -> Result<(usize, Vec<String>), String> {
    let mut a = current(dir);
    // Last reply's acts and effects must go even if this batch changes nothing else.
    let stale = a.as_mut().is_some_and(|a| !std::mem::take(&mut a.acts).is_empty() | !std::mem::take(&mut a.fx).is_empty());
    let mut news = notes(dir);
    let before = news.len();
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let mut done = 0;
    let mut errors = Vec::new();
    for line in body.lines().map(|l| l.trim().trim_start_matches(['-', '*', '`']).trim()).filter(|l| !l.is_empty()) {
        let (verb, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
        let rest = rest.trim();
        match verb.to_lowercase().as_str() {
            "none" | "nothing" => {}
            "note" if !rest.is_empty() => {
                news.push(Note { text: rest.chars().take(200).collect(), at });
                done += 1;
            }
            "area" if !rest.is_empty() => {
                let name: String = rest.chars().take(60).collect();
                let next = load(dir, &name).unwrap_or(Area { name, ..Default::default() });
                a = Some(switch(dir, a.take(), next)?);
                done += 1;
            }
            "new" => {
                let (t, name) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
                match terrain(t) {
                    Ok(c) if !name.trim().is_empty() => {
                        let name: String = name.trim().chars().take(60).collect();
                        let next = Area { name, rows: vec![c.to_string().repeat(SIZE); SIZE], ..Default::default() };
                        a = Some(switch(dir, a.take(), next)?);
                        done += 1;
                    }
                    Ok(_) => errors.push(format!("{line} (new needs a terrain and a name)")),
                    Err(e) => errors.push(format!("{line} ({e})")),
                }
            }
            _ => {
                let area = a.get_or_insert_with(|| Area { name: "Here".into(), ..Default::default() });
                match area.edit(line) {
                    Ok(()) => done += 1,
                    Err(e) => errors.push(format!("{line} ({e})")),
                }
            }
        }
    }
    if news.len() != before {
        let skip = news.len().saturating_sub(MAX_NOTES);
        atomic_write(&folder(dir).join("_notes.json"), serde_json::to_string(&news[skip..]).unwrap_or_default().as_bytes())?;
    }
    if let Some(a) = &a {
        if done > 0 || stale {
            store(dir, a)?;
        }
    }
    Ok((done, errors))
}

/// Leave `old` for `next`: the old area is saved without acts or fx (they belong to where the
/// batch ends), and the time of day, weather and mood carry over, since the party walked there
/// just now. So does the setting, unless `next` is a place that already has its own (going back
/// through a portal to a fantasy town shouldn't make it a starship).
fn switch(dir: &Path, old: Option<Area>, mut next: Area) -> Result<Area, String> {
    next.acts.clear();
    next.fx.clear();
    if let Some(mut old) = old {
        old.acts.clear();
        old.fx.clear();
        store(dir, &old)?;
        next.time = old.time;
        next.weather = old.weather;
        next.mood = old.mood;
        if next.setting.is_empty() {
            next.setting = old.setting;
        }
    }
    Ok(next)
}

const PROMPT: &str = include_str!("../prompts/tilemap.md");

/// One update at a time, so two quick turns can't interleave their edits.
static BUSY: Mutex<()> = Mutex::new(());

/// Ask the helper model to bring the map in line with the GM's newest reply.
pub fn update(cfg: &Config, dir: &Path, player: &str, gm: &str) -> Result<(usize, Vec<String>), String> {
    let _g = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    let map = current(dir).map(|a| a.describe()).unwrap_or_else(|| "NO MAP YET: start one with `new`.".into());
    let user = format!("THE MAP NOW:\n{map}\nTHE PLAYER DID:\n{player}\n\nTHE GM REPLIED:\n{gm}\n\nReply with map commands only.");
    let reply = crate::engine::helper(cfg, PROMPT, &user)?;
    // Models like code fences; keep only what's inside if there is one.
    let body = match reply.split("```").nth(1) {
        Some(inner) => inner.trim_start_matches(|c: char| c.is_alphabetic()).to_string(),
        None => reply,
    };
    apply(dir, &body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn camp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("ck-tile-{}", uuid::Uuid::new_v4())).join("c");
        crate::campaign::create(&d, "T").unwrap();
        d
    }

    #[test]
    fn commands_draw_and_tokens_move() {
        let d = camp();
        let (n, e) = apply(&d, "new grass Millbrook\nline 0 10 63 10 road\nfill 2 2 3 3 building\ncircle 40 40 3 water\ntoken hero 5 10 Wren\nlabel 2 1 Inn\nnow Wren arrives at dusk").unwrap();
        assert_eq!((n, e.len()), (7, 0));
        let a = current(&d).unwrap();
        assert_eq!(a.rows[10], "=".repeat(SIZE));
        assert_eq!(&a.rows[3][2..5], "BBB");
        assert_eq!(a.rows[40].chars().nth(40), Some('~'));
        apply(&d, "move 6 11 wren").unwrap();
        assert_eq!(current(&d).unwrap().tokens["Wren"], Token { x: 6, y: 11, kind: "hero".into(), ..Default::default() });
    }

    #[test]
    fn areas_are_kept_apart_and_come_back() {
        let d = camp();
        apply(&d, "new grass Town\nput 1 1 wall").unwrap();
        apply(&d, "new floor Cave\ntoken monster 3 3 Rat").unwrap();
        assert_eq!(current(&d).unwrap().name, "Cave");
        apply(&d, "area Town").unwrap();
        let a = current(&d).unwrap();
        assert_eq!(a.rows[1].chars().nth(1), Some('#'));
        assert!(a.tokens.is_empty());
    }

    #[test]
    fn bad_lines_are_skipped_without_harm() {
        let d = camp();
        let (n, e) = apply(&d, "new grass X\nput 99 0 wall\nfill 0 0 999 999 lava\ntoken 1 1 Bob\nmove 1 1 Nobody\nput 1 1 plasma\ngibberish\n```").unwrap();
        assert_eq!(n, 2, "new and the oversized-but-clamped fill");
        assert_eq!(e.len(), 5, "{e:?}");
        let a = current(&d).unwrap();
        assert!(a.rows.iter().all(|r| r.chars().count() == SIZE) && a.rows.len() == SIZE);
    }

    #[test]
    fn notes_pile_up_newest_last_and_are_capped() {
        let d = camp();
        apply(&d, "note You learned the mayor is lying
note +20 gold").unwrap();
        for i in 0..MAX_NOTES {
            apply(&d, &format!("note n{i}")).unwrap();
        }
        let v = view(&d);
        let n = v["notes"].as_array().unwrap();
        assert_eq!(n.len(), MAX_NOTES);
        assert_eq!(n.last().unwrap()["text"], format!("n{}", MAX_NOTES - 1));
    }

    #[test]
    fn time_weather_and_acts_apply() {
        let d = camp();
        let (n, e) = apply(&d, "new grass Road\ntoken hero 1 1 Wren\ntoken enemy 2 2 Old Bandit\ntime night\nweather RAIN\nact talk wren -> old bandit\nact attack Old Bandit -> Wren\nact hurt WREN").unwrap();
        assert_eq!((n, e.len()), (8, 0), "{e:?}");
        let a = current(&d).unwrap();
        assert_eq!((a.time.as_str(), a.weather.as_str()), ("night", "rain"));
        assert_eq!(
            a.acts,
            vec![
                Act { verb: "talk".into(), who: "Wren".into(), at: Some("Old Bandit".into()), line: None },
                Act { verb: "attack".into(), who: "Old Bandit".into(), at: Some("Wren".into()), line: None },
                Act { verb: "hurt".into(), who: "Wren".into(), at: None, line: None },
            ]
        );
        assert!(a.describe().contains("TIME: night\nWEATHER: rain"));
    }

    #[test]
    fn bad_time_weather_and_acts_are_skipped() {
        let d = camp();
        let (n, e) = apply(&d, "new grass Road\ntoken hero 1 1 Wren\ntime teatime\nweather hail\nact talk Nobody\nact talk Wren -> Nobody\nact\nact 3x Wren\nact flee Wren").unwrap();
        assert_eq!((n, e.len()), (3, 6), "{e:?}");
        let a = current(&d).unwrap();
        assert_eq!((a.time.as_str(), a.weather.as_str()), ("day", "clear"));
        assert_eq!(a.acts, vec![Act { verb: "flee".into(), who: "Wren".into(), ..Default::default() }]);
        let many: String = (0..20).map(|_| "act emote Wren\n").collect();
        let (n, e) = apply(&d, &many).unwrap();
        assert_eq!((n, e.len(), current(&d).unwrap().acts.len()), (MAX_ACTS, 20 - MAX_ACTS, MAX_ACTS));
    }

    #[test]
    fn acts_last_only_one_reply() {
        let d = camp();
        apply(&d, "new grass Road\ntoken hero 1 1 Wren\nact cast Wren").unwrap();
        assert_eq!(current(&d).unwrap().acts.len(), 1);
        apply(&d, "act open Wren\nact use Wren").unwrap();
        assert_eq!(current(&d).unwrap().acts.iter().map(|a| a.verb.as_str()).collect::<Vec<_>>(), ["open", "use"]);
        // A reply that changes nothing still clears them.
        apply(&d, "none").unwrap();
        assert!(current(&d).unwrap().acts.is_empty());
        // Acts go with the area the batch ends in; the one left behind keeps none.
        apply(&d, "act fall Wren\nnew floor Cellar\ntoken hero 2 2 Wren\nact talk Wren").unwrap();
        assert_eq!(current(&d).unwrap().acts, vec![Act { verb: "talk".into(), who: "Wren".into(), at: None, line: None }]);
        assert!(load(&d, "Road").unwrap().acts.is_empty());
        apply(&d, "area Road").unwrap();
        assert!(current(&d).unwrap().acts.is_empty());
        assert!(load(&d, "Cellar").unwrap().acts.is_empty());
    }

    #[test]
    fn time_and_weather_carry_into_the_next_area() {
        let d = camp();
        apply(&d, "new grass Road\ntime night\nweather storm").unwrap();
        apply(&d, "new floor Inn").unwrap();
        let a = current(&d).unwrap();
        assert_eq!((a.time.as_str(), a.weather.as_str()), ("night", "storm"));
        // Set in the same batch after `new`, the batch wins.
        apply(&d, "new grass Field\ntime dawn\nweather clear").unwrap();
        let a = current(&d).unwrap();
        assert_eq!((a.time.as_str(), a.weather.as_str()), ("dawn", "clear"));
        // Going back somewhere takes the present time with you.
        apply(&d, "area Road").unwrap();
        assert_eq!(current(&d).unwrap().time, "dawn");
    }

    #[test]
    fn old_areas_load_and_the_view_has_the_scene_keys() {
        let d = camp();
        let old = json!({ "name": "Old", "rows": [], "tokens": { "Wren": { "x": 1, "y": 2, "kind": "hero" } }, "labels": {}, "now": "waiting" });
        atomic_write(&folder(&d).join("old.json"), old.to_string().as_bytes()).unwrap();
        atomic_write(&folder(&d).join("_current.txt"), b"Old").unwrap();
        let a = current(&d).unwrap();
        assert_eq!((a.time.as_str(), a.weather.as_str(), a.acts.len(), a.now.as_str()), ("day", "clear", 0, "waiting"));
        let v = view(&d);
        assert_eq!((v["time"].as_str(), v["weather"].as_str()), (Some("day"), Some("clear")));
        assert_eq!(v["acts"], json!([]));
        assert!(v["stamp"].is_u64());
        apply(&d, "act talk wren").unwrap();
        let v2 = view(&d);
        assert_eq!(v2["acts"], json!([{ "verb": "talk", "who": "Wren" }]), "no `at` when there is none");
        assert_ne!(v["stamp"], v2["stamp"]);
    }

    #[test]
    fn notes_only_view_has_scene_defaults() {
        let d = camp();
        apply(&d, "note +20 gold").unwrap();
        let v = view(&d);
        assert_eq!((v["time"].as_str(), v["weather"].as_str(), v["acts"].clone()), (Some("day"), Some("clear"), json!([])));
        assert!(v["stamp"].is_u64());
    }

    #[test]
    fn names_cannot_escape_the_folder() {
        let d = camp();
        apply(&d, "new grass ../../evil").unwrap();
        assert!(!d.parent().unwrap().join("evil.json").exists());
    }

    #[test]
    fn new_terrains_draw_by_name_letter_and_alias() {
        let d = camp();
        let (n, e) = apply(&d, "new space Bridge\nfill 10 10 20 10 metal\nline 10 10 29 10 hull\nput 15 12 M\nput 16 12 m\nput 17 12 glass window\nput 18 12 cobblestones\nput 19 12 stone wall\nput 20 12 towers\nfill 0 0 2 2 acid").unwrap();
        assert_eq!((n, e.len()), (10, 0), "{e:?}");
        let a = current(&d).unwrap();
        assert_eq!(a.rows[0].chars().next(), Some('&'));
        assert_eq!(a.rows[5].chars().next(), Some('S'));
        assert_eq!(&a.rows[10][10..13], "hhh");
        assert_eq!(&a.rows[11][10..13], "XXX");
        assert_eq!(&a.rows[12][15..21], "MmGs#K");
        // Every letter round-trips through its name, and no two terrains share a letter.
        for (c, name) in TERRAIN {
            assert_eq!(terrain(name), Ok(*c), "{name}");
            assert_eq!(TERRAIN.iter().filter(|(o, _)| o == c).count(), 1, "{c}");
        }
        assert_eq!(TERRAIN.len(), 52);
    }

    #[test]
    fn token_kinds_aliases_and_unknown_words() {
        let d = camp();
        let (n, e) = apply(&d, "new metal Deck\ntoken robot 1 1 K-9\ntoken droid 2 2 R2\ntoken ghost 3 3 Lady Grey\ntoken zombies 4 4 Shambler\ntoken car 5 5 Taxi\ntoken dragon 6 6 Smaug\ntoken lizardfolk 7 7 Ssk\ntoken kenku 8 8 Caw\ntoken player 9 9 Wren\ntoken boss 10 10 Lord Vex : a gaunt sorcerer in black\ntoken 3 3 Nobody").unwrap();
        assert_eq!((n, e.len()), (11, 1), "{e:?}");
        let a = current(&d).unwrap();
        let k = |n: &str| (a.tokens[n].kind.as_str(), a.tokens[n].look.as_str());
        assert_eq!(k("K-9"), ("robot", ""));
        assert_eq!(k("R2"), ("robot", "droid"));
        assert_eq!(k("Lady Grey"), ("spirit", "ghost"));
        assert_eq!(k("Shambler"), ("undead", "zombies"));
        assert_eq!(k("Taxi"), ("vehicle", "car"));
        assert_eq!(k("Smaug"), ("monster", "dragon"));
        assert_eq!(k("Ssk"), ("monster", "lizardfolk"));
        assert_eq!(k("Caw"), ("npc", "kenku"), "an unknown word is a person that looks like the word");
        assert_eq!(k("Wren"), ("hero", ""), "a vague alias is no look");
        assert_eq!(k("Lord Vex"), ("boss", "a gaunt sorcerer in black"));
        // Placing a token again keeps the look it had.
        apply(&d, "token droid 20 20 K-9\ntoken monster 1 1 Smaug").unwrap();
        let a = current(&d).unwrap();
        assert_eq!((a.tokens["K-9"].x, a.tokens["K-9"].look.as_str()), (20, "droid"));
        assert_eq!(a.tokens["Smaug"].look, "dragon");
    }

    #[test]
    fn looks_name_the_longest_token_and_show_in_the_view() {
        let d = camp();
        let (n, e) = apply(&d, "new grass Inn\ntoken npc 1 1 Tom\ntoken npc 2 2 Old Tom\nlook Old Tom grizzled innkeeper with a limp\nlook tom: \"a boy in a red cap\"\nlook Nobody tall\nlook Tom").unwrap();
        assert_eq!((n, e.len()), (5, 2), "{e:?}");
        let a = current(&d).unwrap();
        assert_eq!(a.tokens["Old Tom"].look, "grizzled innkeeper with a limp");
        assert_eq!(a.tokens["Tom"].look, "a boy in a red cap");
        let long = "x".repeat(300);
        apply(&d, &format!("look Tom {long}")).unwrap();
        assert_eq!(current(&d).unwrap().tokens["Tom"].look.len(), 100);
        let v = view(&d);
        assert_eq!(v["tokens"]["Old Tom"]["look"], "grizzled innkeeper with a limp");
        apply(&d, "token npc 3 3 Plain").unwrap();
        assert!(view(&d)["tokens"]["Plain"].get("look").is_none(), "no look key when there is none");
        assert!(current(&d).unwrap().describe().contains("npc 2 2 Old Tom | look: grizzled innkeeper with a limp"));
    }

    #[test]
    fn props_place_replace_remove_and_cap() {
        let d = camp();
        let (n, e) = apply(&d, "new floor Tavern\nprop table 3 4\nprop Chair 4 4\nprop barrel 3 4\nprop red banner 5 5\nprop 6 6 campfire\nprop sci-fi_console 7 7\nprop table 64 1\nprop 1 2\nunprop 4 4\nunprop 9 9").unwrap();
        assert_eq!((n, e.len()), (8, 3), "{e:?}");
        let a = current(&d).unwrap();
        let p: Vec<(&str, usize, usize)> = a.props.iter().map(|p| (p.kind.as_str(), p.x, p.y)).collect();
        assert_eq!(p, [("barrel", 3, 4), ("red-banner", 5, 5), ("campfire", 6, 6), ("sci-fi-console", 7, 7)]);
        assert_eq!(view(&d)["props"][0], json!({ "kind": "barrel", "x": 3, "y": 4 }));
        assert!(a.describe().contains("PROPS:\n  barrel: 3 4\n  campfire: 6 6\n"));
        // Props stay with their area and don't clear between replies.
        apply(&d, "none").unwrap();
        assert_eq!(current(&d).unwrap().props.len(), 4);
        let many: String = (0..SIZE).flat_map(|y| (0..6).map(move |x| format!("prop chair {x} {y}\n"))).collect();
        let (_, e) = apply(&d, &many).unwrap();
        let a = current(&d).unwrap();
        assert_eq!(a.props.len(), MAX_PROPS);
        assert!(!e.is_empty());
        assert!(a.describe().contains("  chair: 0 0, 1 0,"), "grouped by word");
    }

    #[test]
    fn setting_mood_and_new_weathers_with_aliases() {
        let d = camp();
        let (n, e) = apply(&d, "new metal Bridge\nsetting Sci-Fi Starship, far future\nmood Tense\ntime sunset\nweather thunderstorm\nsetting\nmood").unwrap();
        assert_eq!((n, e.len()), (5, 2), "{e:?}");
        let a = current(&d).unwrap();
        assert_eq!((a.setting.as_str(), a.mood.as_str(), a.time.as_str(), a.weather.as_str()), ("Sci-Fi Starship, far future", "tense", "dusk", "storm"));
        assert!(a.describe().contains("SETTING: Sci-Fi Starship, far future\nMOOD: tense\n"));
        for (said, want) in [("mist", "fog"), ("drizzle", "rain"), ("ashfall", "ash"), ("windy", "wind"), ("autumn", "leaves"), ("sparks", "embers"), ("sand", "sandstorm"), ("blizzard", "blizzard"), ("spores", "spores"), ("heavy rain", "rain")] {
            apply(&d, &format!("weather {said}")).unwrap();
            assert_eq!(current(&d).unwrap().weather, want, "{said}");
        }
        for (said, want) in [("sunrise", "dawn"), ("morning", "dawn"), ("noon", "day"), ("afternoon", "day"), ("evening", "dusk"), ("midnight", "night"), ("late at night", "night")] {
            apply(&d, &format!("time {said}")).unwrap();
            assert_eq!(current(&d).unwrap().time, want, "{said}");
        }
        let v = view(&d);
        assert_eq!((v["setting"].as_str(), v["mood"].as_str()), (Some("Sci-Fi Starship, far future"), Some("tense")));
        let fresh = camp();
        apply(&fresh, "new grass Field").unwrap();
        assert!(current(&fresh).unwrap().describe().contains("SETTING: (not set)"));
    }

    #[test]
    fn setting_and_mood_carry_into_the_next_area() {
        let d = camp();
        apply(&d, "new grass Town\nsetting medieval fantasy village\nmood cheerful").unwrap();
        apply(&d, "new metal Starship\nsetting sci-fi starship\nmood tense").unwrap();
        apply(&d, "new metal Engine Room").unwrap();
        let a = current(&d).unwrap();
        assert_eq!((a.setting.as_str(), a.mood.as_str()), ("sci-fi starship", "tense"));
        // Back through the portal: the town keeps its own setting; the feeling comes along.
        apply(&d, "area Town").unwrap();
        let a = current(&d).unwrap();
        assert_eq!((a.setting.as_str(), a.mood.as_str()), ("medieval fantasy village", "tense"));
    }

    #[test]
    fn any_verb_acts_with_targets_and_lines() {
        let d = camp();
        let (n, e) = apply(&d, "new grass Inn\ntoken npc 1 1 Old Tom\ntoken hero 2 2 Wren\nact talk Old Tom -> Wren : The bandits come at dusk\nact Shout Wren: \"Get down!\"\nact self-destruct Wren\nact hug wren -> old tom\nact shoot Wren -> Old Tom :   \nact talk Old Tom : Mind the gap: it's deep -> really").unwrap();
        assert_eq!((n, e.len()), (9, 0), "{e:?}");
        let a = current(&d).unwrap();
        assert_eq!(a.acts[0], Act { verb: "talk".into(), who: "Old Tom".into(), at: Some("Wren".into()), line: Some("The bandits come at dusk".into()) });
        assert_eq!(a.acts[1], Act { verb: "shout".into(), who: "Wren".into(), at: None, line: Some("Get down!".into()) });
        assert_eq!(a.acts[2].verb, "selfdestruct");
        assert_eq!((a.acts[3].verb.as_str(), a.acts[3].at.as_deref()), ("hug", Some("Old Tom")));
        assert_eq!(a.acts[4].line, None, "an empty line is no line");
        assert_eq!(a.acts[5].line.as_deref(), Some("Mind the gap: it's deep -> really"));
        let v = view(&d);
        assert_eq!(v["acts"][0]["line"], "The bandits come at dusk");
        assert!(v["acts"][2].get("line").is_none());
        let long = "word ".repeat(60);
        let (_, e) = apply(&d, &format!("act talk Wren : {long}\nact averyveryverylongverb Wren\nact talk!! Wren")).unwrap();
        assert_eq!(e.len(), 2, "{e:?}");
        assert!(current(&d).unwrap().acts[0].line.as_ref().unwrap().chars().count() <= 140);
    }

    #[test]
    fn fx_last_one_reply_and_not_past_an_area_change() {
        let d = camp();
        let (n, e) = apply(&d, "new metal Bridge\ntoken robot 5 5 Unit 7\nfx explosion 10 10\nfx 3 3 smoke\nfx lightning Unit 7\nfx boom\nfx fire 99 1").unwrap();
        assert_eq!((n, e.len()), (5, 2), "{e:?}");
        let a = current(&d).unwrap();
        let f: Vec<(&str, usize, usize)> = a.fx.iter().map(|p| (p.kind.as_str(), p.x, p.y)).collect();
        assert_eq!(f, [("explosion", 10, 10), ("smoke", 3, 3), ("lightning", 5, 5)]);
        assert_eq!(view(&d)["fx"].as_array().unwrap().len(), 3);
        // The next reply, even one that changes nothing, clears them.
        apply(&d, "none").unwrap();
        assert!(current(&d).unwrap().fx.is_empty());
        let many: String = (0..20).map(|i| format!("fx spark {i} 0\n")).collect();
        let (n, _) = apply(&d, &many).unwrap();
        assert_eq!((n, current(&d).unwrap().fx.len()), (MAX_FX, MAX_FX));
        // Effects before a change of area stay behind with nothing; the new area gets only its own.
        apply(&d, "fx fire 1 1\nnew grass Planet\nfx portal 2 2").unwrap();
        assert_eq!(current(&d).unwrap().fx, vec![Mark { kind: "portal".into(), x: 2, y: 2 }]);
        assert!(load(&d, "Bridge").unwrap().fx.is_empty());
    }

    #[test]
    fn old_and_odd_saved_files_are_tidied() {
        let d = camp();
        let odd = json!({ "name": "Odd", "rows": ["SXh?"], "time": "midnight", "weather": "mist",
            "tokens": { "Rex": { "x": 99, "y": 2, "kind": "dragon" }, "Bo": { "x": 1, "y": 1, "kind": "", "look": "  " } },
            "props": [ { "kind": "Red Table!", "x": 1, "y": 1 }, { "kind": "chair", "x": 1, "y": 1 }, { "kind": "", "x": 2, "y": 2 }, { "kind": "far", "x": 80, "y": 1 } ],
            "fx": [ { "kind": "boom", "x": 1, "y": 70 } ], "setting": "x".repeat(200), "mood": "  EERIE  ",
            "acts": [ { "verb": "talk", "who": "Bo", "line": "  " } ] });
        atomic_write(&folder(&d).join("odd.json"), odd.to_string().as_bytes()).unwrap();
        atomic_write(&folder(&d).join("_current.txt"), b"Odd").unwrap();
        let a = current(&d).unwrap();
        assert_eq!(&a.rows[0][..5], "SXh..");
        assert_eq!((a.time.as_str(), a.weather.as_str()), ("night", "fog"));
        assert_eq!((a.tokens["Rex"].x, a.tokens["Rex"].kind.as_str(), a.tokens["Rex"].look.as_str()), (SIZE - 1, "monster", "dragon"));
        assert_eq!((a.tokens["Bo"].kind.as_str(), a.tokens["Bo"].look.as_str()), ("npc", ""));
        assert_eq!(a.props, vec![Mark { kind: "chair".into(), x: 1, y: 1 }]);
        assert!(a.fx.is_empty());
        assert_eq!((a.setting.chars().count(), a.mood.as_str()), (60, "eerie"));
        assert_eq!(a.acts[0].line, None);
    }

    #[test]
    fn the_prompts_own_examples_apply_cleanly() {
        let blocks: Vec<&str> = PROMPT.split("\nEXAMPLE ").skip(1).collect();
        assert_eq!(blocks.len(), 3);
        for b in blocks {
            let d = camp();
            let body: String = b.lines().skip(1).take_while(|l| !l.trim().is_empty()).collect::<Vec<_>>().join("\n");
            let (n, e) = apply(&d, &body).unwrap();
            assert!(e.is_empty() && n > 10, "{e:?}");
            let a = current(&d).unwrap();
            assert!(!a.setting.is_empty() && a.props.len() >= 5 && !a.acts.is_empty() && a.tokens.values().any(|t| !t.look.is_empty()));
        }
    }

    #[test]
    fn snapshots_save_and_restore_previous_area_and_notes() {
        let d = camp();
        apply(&d, "new grass Courtyard\ntoken hero 5 5 Wren\nnote Arrived at dusk").unwrap();
        save_snapshot(&d, 4);
        apply(&d, "token hero 10 10 Wren\ntoken enemy 11 10 Bandit\nnote Ambush!").unwrap();
        assert_eq!(current(&d).unwrap().tokens.len(), 2);
        assert_eq!(notes(&d).len(), 2);
        assert!(restore_snapshot(&d, 4));
        let restored = current(&d).unwrap();
        assert_eq!(restored.name, "Courtyard");
        assert_eq!(restored.tokens.len(), 1);
        assert_eq!(restored.tokens["Wren"].x, 5);
        assert_eq!(notes(&d).len(), 1);
        assert!(!restore_snapshot(&d, 4));
    }
}
