/// A process with an audio session. `active`: its stream runs now. `peak`: how loud it is now, 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Playing {
    pub pid: u32,
    pub active: bool,
    pub peak: f32,
}

/// `roots`: the process trees to capture, none inside another. `mixed_in`: other programs that play inside
/// the game's tree in a place Windows cannot leave out, so that part is not captured.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Pick {
    pub roots: Vec<u32>,
    pub mixed_in: Vec<u32>,
}

/// Folders that hold programs of many makers: two programs in one of these are not one game.
const SHARED: &[&str] = &[
    "games", "my games", "spiele", "jeux", "juegos", "jogos", "giochi", "downloads", "desktop", "documents", "program files", "program files (x86)", "programs", "programdata", "users", "home", "opt", "appdata",
    "local", "locallow", "roaming", "temp", "tmp", "windows", "system32", "syswow64", "steamapps",
];
/// Folders where a store gives each game a folder of its own.
const STORES: &[&str] = &["common", "epic games", "xboxgames", "riot games", "gog games", "ea games", "origin games", "windowsapps"];
/// Programs that only run other programs' code: their folder says nothing about what they run.
const RUNTIMES: &[&str] = &["java", "javaw", "python", "pythonw", "node", "electron", "dotnet"];

fn dir_of(exe: &str) -> String {
    let lower = exe.to_lowercase().replace('/', "\\");
    match lower.rfind('\\') {
        Some(i) => lower[..i].to_string(),
        None => String::new(),
    }
}

fn stem_of(exe: &str) -> String {
    let lower = exe.to_lowercase().replace('/', "\\");
    let name = lower.rsplit('\\').next().unwrap_or("");
    name.strip_suffix(".exe").unwrap_or(name).to_string()
}

fn within(inner: &str, outer: &str) -> bool {
    if inner == outer {
        return true;
    }
    match inner.strip_prefix(outer) {
        Some(rest) if rest.starts_with('\\') => rest.matches('\\').count() <= 2,
        _ => false,
    }
}

fn shared(dir: &str) -> bool {
    let parts: Vec<&str> = dir.split('\\').collect();
    let last = parts.last().copied().unwrap_or("");
    dir.len() < 4 || SHARED.contains(&last) || STORES.contains(&last) || (parts.len() == 3 && matches!(parts[1], "users" | "home"))
}

fn store_folder(dir: &str) -> Option<String> {
    let parts: Vec<&str> = dir.split('\\').collect();
    let at = (1..parts.len()).rev().find(|&i| STORES.contains(&parts[i]) && (parts[i] != "common" || parts[i - 1] == "steamapps"))?;
    (at + 1 < parts.len()).then(|| parts[..=at + 1].join("\\"))
}

/// Two programs of one install: in one store folder, or at most two folders apart in a folder of their own.
pub fn related(a: &str, b: &str) -> bool {
    let (da, db) = (dir_of(a), dir_of(b));
    if da.len() < 4 || db.len() < 4 || [a, b].iter().any(|x| RUNTIMES.contains(&stem_of(x).as_str())) {
        return false;
    }
    if let (Some(x), Some(y)) = (store_folder(&da), store_folder(&db)) {
        return x == y;
    }
    let outer = if da.len() <= db.len() { &da } else { &db };
    !shared(outer) && (within(&da, &db) || within(&db, &da))
}

/// `pid` and the processes above it. A loop of parent ids ends.
pub fn up(pid: u32, table: &[(u32, u32)]) -> Vec<u32> {
    let mut out = vec![pid];
    let mut at = pid;
    while let Some(&(_, parent)) = table.iter().find(|(p, _)| *p == at) {
        if parent == 0 || out.contains(&parent) || !table.iter().any(|(p, _)| *p == parent) {
            break;
        }
        out.push(parent);
        at = parent;
    }
    out
}

pub fn in_tree(pid: u32, root: u32, table: &[(u32, u32)]) -> bool {
    pid == root || up(pid, table).contains(&root)
}

fn covered(pid: u32, roots: &[u32], table: &[(u32, u32)]) -> bool {
    let above = up(pid, table);
    roots.iter().any(|r| above.contains(r))
}

#[derive(Clone, Copy, PartialEq)]
enum Whose {
    Own,
    Other,
    /// As the process that started it.
    Unknown,
}

fn foreign_in(pid: u32, root: u32, table: &[(u32, u32)], whose: &dyn Fn(u32) -> Whose) -> bool {
    for p in up(pid, table) {
        if p == root {
            return false;
        }
        match whose(p) {
            Whose::Own => return false,
            Whose::Other => return true,
            Whose::Unknown => {}
        }
    }
    false
}

/// The trees to capture for `root`: its own, or, while another program plays in there, those of its own
/// processes that the other program is not in.
fn cut(root: u32, table: &[(u32, u32)], playing: &[Playing], whose: &dyn Fn(u32) -> Whose) -> Pick {
    let (theirs, own): (Vec<&Playing>, Vec<&Playing>) = playing.iter().filter(|p| in_tree(p.pid, root, table)).partition(|p| foreign_in(p.pid, root, table, whose));
    let theirs: Vec<u32> = theirs.iter().filter(|p| p.active).map(|p| p.pid).collect();
    if theirs.is_empty() {
        return Pick { roots: vec![root], mixed_in: Vec::new() };
    }
    if own.iter().any(|p| p.pid == root && p.active) {
        return Pick { roots: Vec::new(), mixed_in: theirs };
    }
    let mut out = Pick::default();
    for p in own.iter().filter(|p| p.pid != root) {
        let below: Vec<u32> = theirs.iter().copied().filter(|t| in_tree(*t, p.pid, table)).collect();
        if below.is_empty() {
            add(&mut out.roots, p.pid, table);
        } else if p.active {
            out.mixed_in.extend(below);
        }
    }
    out.mixed_in.sort_unstable();
    out.mixed_in.dedup();
    out
}

fn add(roots: &mut Vec<u32>, pid: u32, table: &[(u32, u32)]) {
    if covered(pid, roots, table) {
        return;
    }
    roots.retain(|r| !in_tree(*r, pid, table));
    roots.push(pid);
}

/// The highest process above the game that belongs to it.
fn top_of(pid: u32, home: &str, table: &[(u32, u32)], exe: &dyn Fn(u32) -> Option<String>, foreign: &dyn Fn(&str) -> bool) -> u32 {
    let ours = |p: u32| exe(p).is_some_and(|path| !foreign(&path) && related(&path, home));
    up(pid, table).into_iter().skip(1).take_while(|p| ours(*p)).last().unwrap_or(pid)
}

/// Which process trees hold the game's sound and nothing else. `exe`: a process's full path.
/// `foreign`: true for the path of a program that is never part of a game (a chat, a browser, a launcher).
pub fn pick(game: u32, table: &[(u32, u32)], playing: &[Playing], exe: &dyn Fn(u32) -> Option<String>, foreign: &dyn Fn(&str) -> bool) -> Pick {
    let home = exe(game);
    let near = |path: &str| home.as_deref().is_some_and(|h| related(path, h));
    let whose = |p: u32| match exe(p) {
        _ if p == game => Whose::Own,
        Some(path) if near(&path) => Whose::Own,
        Some(path) if foreign(&path) => Whose::Other,
        _ => Whose::Unknown,
    };
    let mut out = cut(game, table, playing, &whose);
    let Some(home) = home.as_deref().filter(|_| !(out.roots.is_empty() && !out.mixed_in.is_empty())) else { return out };
    let top = top_of(game, home, table, exe, foreign);
    for s in playing.iter().filter(|s| s.active && !in_tree(s.pid, game, table)) {
        let Some(path) = exe(s.pid) else { continue };
        if foreign(&path) || !(near(&path) || (top != game && in_tree(s.pid, top, table) && !foreign_in(s.pid, top, table, &whose))) {
            continue;
        }
        for r in cut(s.pid, table, playing, &whose).roots {
            add(&mut out.roots, r, table);
        }
    }
    out
}

/// The same for a program the user named: every process of it that has a sound of its own. `tops`: its
/// processes that none of its others started. `own`: true for the path of one of its programs.
pub fn pick_app(tops: &[u32], table: &[(u32, u32)], playing: &[Playing], exe: &dyn Fn(u32) -> Option<String>, own: &dyn Fn(&str) -> bool, foreign: &dyn Fn(&str) -> bool) -> Pick {
    let whose = |p: u32| match exe(p) {
        _ if tops.contains(&p) => Whose::Own,
        Some(path) if own(&path) => Whose::Own,
        Some(path) if foreign(&path) => Whose::Other,
        _ => Whose::Unknown,
    };
    let mut out = Pick::default();
    let mut any = false;
    for &top in tops {
        if !playing.iter().any(|p| in_tree(p.pid, top, table)) {
            continue;
        }
        any = true;
        let part = cut(top, table, playing, &whose);
        for r in part.roots {
            add(&mut out.roots, r, table);
        }
        out.mixed_in.extend(part.mixed_in);
    }
    if !any {
        out.roots.extend(tops.first());
    }
    out.mixed_in.sort_unstable();
    out.mixed_in.dedup();
    out
}

/// The trees of every program that plays and is in none of the trees `taken`. One that plays itself and has a
/// taken tree below it cannot be captured without that one: it is in `mixed_in`.
pub fn rest(taken: &[u32], table: &[(u32, u32)], playing: &[Playing]) -> Pick {
    let mut out = Pick::default();
    for p in playing.iter().filter(|p| !covered(p.pid, taken, table)) {
        if !taken.iter().any(|t| in_tree(*t, p.pid, table)) {
            add(&mut out.roots, p.pid, table);
        } else if p.active {
            out.mixed_in.push(p.pid);
        }
    }
    out.mixed_in.sort_unstable();
    out.mixed_in.dedup();
    out
}

/// True when something played in the trees `closed` that the trees `kept` do not hold: another program's sound.
pub fn leaked(closed: &[u32], kept: &[u32], table: &[(u32, u32)], playing: &[Playing]) -> bool {
    playing.iter().any(|p| p.active && covered(p.pid, closed, table) && !covered(p.pid, kept, table))
}

/// A session meter below this is silence.
const HEARD: f32 = 0.0001;

/// Is a program heard on the output `recorded`? `mine`: the output and the level of each of its running
/// sessions, an output without a name being one that cannot be told apart. `None`: nothing is known.
pub fn on_output(mine: &[(&str, f32)], recorded: &str) -> Option<bool> {
    let heard: Vec<&str> = mine.iter().filter(|(_, peak)| *peak > HEARD).map(|(o, _)| *o).collect();
    if recorded.is_empty() || heard.is_empty() {
        return None;
    }
    if heard.contains(&recorded) {
        return Some(true);
    }
    (!heard.contains(&"")).then_some(false)
}

/// What the looks at a program said, in time: heard on the output recorded as Desktop, or on others only.
#[derive(Default)]
pub struct Place {
    looks: Vec<(bool, f64, f64)>,
}

impl Place {
    /// True when the answer changed.
    pub fn note(&mut self, now: f64, here: Option<bool>) -> bool {
        let Some(here) = here else { return false };
        let changed = self.looks.last().map_or(here, |l| l.0 != here);
        match self.looks.last_mut() {
            Some(last) if last.0 == here => last.2 = now,
            _ => self.looks.push((here, now, now)),
        }
        changed
    }

    pub fn forget(&mut self, before: f64) {
        self.looks.retain(|l| l.2 >= before);
    }

    /// The seconds of a clip made of `segs` in which it was on the recorded output. The first look comes
    /// just after the first sound.
    pub fn in_clip(&self, segs: &[(f64, f64)]) -> Vec<(f64, f64)> {
        let mut out: Vec<(f64, f64)> = Vec::new();
        let mut at = 0.0;
        for (a, b) in segs {
            for (_, from, to) in self.looks.iter().filter(|l| l.0) {
                let (x, y) = ((from - 1.0).max(*a), to.min(*b));
                if y > x {
                    let (x, y) = (at + x - a, at + y - a);
                    match out.last_mut().filter(|l| x <= l.1 + 1e-6) {
                        Some(l) => l.1 = y,
                        None => out.push((x, y)),
                    }
                }
            }
            at += b - a;
        }
        out
    }

    /// Heard on another output in that time, and never on the recorded one.
    pub fn elsewhere(&self, segs: &[(f64, f64)]) -> bool {
        let seen = |here: bool| self.looks.iter().any(|l| l.0 == here && segs.iter().any(|(a, b)| l.1 <= *b && l.2 >= *a));
        seen(false) && !seen(true)
    }
}

pub fn self_test(check: &mut dyn FnMut(&str, bool, String)) {
    let paths: &[(u32, &str)] = &[
        (1, r"C:\Windows\explorer.exe"),
        (10, r"C:\Program Files (x86)\Steam\steam.exe"),
        (11, r"C:\Program Files (x86)\Steam\steamapps\common\Game\Game.exe"),
        (12, r"C:\Program Files (x86)\Steam\steamapps\common\Game\bin\x64\GameClient.exe"),
        (13, r"C:\Program Files (x86)\Steam\steamapps\common\Game\bin\x64\GameAudio.exe"),
        (14, r"C:\Program Files (x86)\Steam\steamapps\common\Game\bin\x64\GameHelper.exe"),
        (15, r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\1.0\msedgewebview2.exe"),
        (16, r"C:\Program Files (x86)\Steam\steamapps\common\Game\cef\chrome.exe"),
        (17, r"C:\Program Files (x86)\Steam\steamapps\common\Other\Other.exe"),
        (20, r"C:\Users\u\AppData\Local\Discord\app-1.0\Discord.exe"),
        (21, r"C:\Users\u\AppData\Local\Discord\app-1.0\Discord.exe"),
        (22, r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        (23, r"C:\Tools\sound.exe"),
        (30, r"D:\Games\Solo\Solo.exe"),
        (31, r"D:\Games\Solo\SoloSound.exe"),
        (32, r"D:\Games\Solo\Launcher.exe"),
        (40, r"D:\Games\loose.exe"),
        (41, r"D:\Games\another.exe"),
        (50, r"C:\Users\u\.minecraft\runtime\bin\javaw.exe"),
        (51, r"C:\Users\u\.minecraft\runtime\bin\javaw.exe"),
    ];
    let exe = |pid: u32| paths.iter().find(|(p, _)| *p == pid).map(|(_, e)| e.to_string());
    let foreign = |path: &str| ["steam", "discord", "launcher", "explorer", "chrome"].contains(&stem_of(path).as_str());
    let on = |pids: &[u32]| -> Vec<Playing> { pids.iter().map(|p| Playing { pid: *p, active: true, peak: 0.1 }).collect() };
    let idle = |pid: u32| Playing { pid, active: false, peak: 0.0 };
    let found = |roots: &[u32], mixed_in: &[u32]| Pick { roots: roots.to_vec(), mixed_in: mixed_in.to_vec() };
    let usual: &[(u32, u32)] = &[(1, 0), (10, 1), (11, 10), (12, 11), (13, 11), (14, 12), (17, 10), (20, 1), (22, 1), (30, 32), (31, 32), (32, 1), (40, 1), (41, 1), (50, 1), (51, 1)];
    let mut case = |name: &str, game: u32, table: &[(u32, u32)], playing: &[Playing], want: Pick| {
        let mut got = pick(game, table, playing, &exe, &foreign);
        got.roots.sort_unstable();
        check(&format!("audio target: {name}"), got == want, format!("{got:?}"));
    };

    case("no session anywhere keeps the game", 12, usual, &[], found(&[12], &[]));
    case("the game's own session keeps the game", 12, usual, &on(&[12, 20]), found(&[12], &[]));
    case("a session of the game's child keeps the game", 12, usual, &on(&[14]), found(&[12], &[]));
    case("the wrapper above the window plays: its tree", 12, usual, &on(&[11]), found(&[11], &[]));
    case("the wrapper and the game both play: one tree, nothing twice", 12, usual, &on(&[11, 12, 13]), found(&[11], &[]));
    case("a program beside the window plays: it and the game", 12, usual, &on(&[13]), found(&[12, 13], &[]));
    case("a related program that made a sound once is not taken", 12, usual, &[idle(13)], found(&[12], &[]));
    case("voice chat is never the game's sound", 12, usual, &on(&[20]), found(&[12], &[]));
    case("the store's launcher is never the game's sound", 12, usual, &on(&[10]), found(&[12], &[]));
    case("another game of the same store is not this one", 12, usual, &on(&[12, 17]), found(&[12], &[]));
    case("started beside the game by a launcher: both, not the launcher", 30, usual, &on(&[30, 31, 32]), found(&[30, 31], &[]));
    case("a launcher in the game's folder is not taken", 30, usual, &on(&[32]), found(&[30], &[]));
    case("two programs lying in Games are not one game", 40, usual, &on(&[41]), found(&[40], &[]));
    case("two programs run by one Java are not one game", 50, usual, &on(&[51]), found(&[50], &[]));
    case("an unknown game path keeps the game", 99, usual, &on(&[13]), found(&[99], &[]));
    let ring: &[(u32, u32)] = &[(11, 12), (12, 11), (13, 11)];
    case("a loop of parent ids ends", 12, ring, &on(&[13]), found(&[12], &[]));

    let chat: &[(u32, u32)] = &[(1, 0), (12, 1), (13, 12), (14, 13), (20, 12), (21, 20), (23, 22), (22, 14), (15, 12), (16, 12)];
    case("the game started Discord, which is quiet: the whole tree", 12, chat, &[on(&[12])[0], idle(21)], found(&[12], &[]));
    case("the game started Discord and both play: silence", 12, chat, &on(&[12, 21]), found(&[], &[21]));
    case("Discord plays under a game whose sound comes from a helper: the helper", 12, chat, &on(&[13, 21]), found(&[13], &[]));
    case("the same with the helper pausing", 12, chat, &[idle(13), on(&[21])[0]], found(&[13], &[]));
    case("Discord plays under a game that is quiet: nothing to capture, no complaint", 12, chat, &[idle(12), on(&[21])[0]], found(&[], &[]));
    case("the helper started a browser: it is mixed in, another helper is not", 12, chat, &on(&[13, 23, 16]), found(&[16], &[23]));
    case("what a foreign program starts is foreign too", 12, chat, &on(&[12, 23]), found(&[], &[23]));
    case("a WebView2 inside the game is the game's", 12, chat, &on(&[12, 15]), found(&[12], &[]));
    case("a browser engine in the game's own folder is the game's", 12, chat, &on(&[12, 16]), found(&[12], &[]));
    let above: &[(u32, u32)] = &[(1, 0), (11, 1), (12, 11), (22, 11)];
    case("a wrapper that plays above a browser is left out, the game stays", 12, above, &on(&[11, 12, 22]), found(&[12], &[]));

    let app_paths: &[(u32, &str)] = &[(10, r"C:\Apps\Steam\steam.exe"), (11, r"C:\Apps\Steam\steamwebhelper.exe"), (12, r"D:\Lib\Game\Game.exe"), (20, r"C:\A\Talk.exe"), (21, r"C:\A\Talk.exe"), (22, r"C:\A\Talk.exe"), (23, r"C:\B\chrome.exe"), (24, r"C:\A\Talk.exe")];
    let app_exe = |pid: u32| app_paths.iter().find(|(p, _)| *p == pid).map(|(_, e)| e.to_string());
    let table: &[(u32, u32)] = &[(10, 0), (11, 10), (12, 10), (20, 0), (21, 20), (22, 0), (23, 20), (24, 22)];
    let mut app = |name: &str, own: &str, tops: &[u32], playing: &[Playing], want: Pick| {
        let mut got = pick_app(tops, table, playing, &app_exe, &|p| stem_of(p) == own, &|p| ["game", "chrome"].contains(&stem_of(p).as_str()));
        got.roots.sort_unstable();
        check(&format!("audio target, app: {name}"), got == want, format!("{got:?}"));
    };
    app("quiet: its first process is listened to", "talk", &[20, 22], &[], found(&[20], &[]));
    app("two copies that play: both", "talk", &[20, 22], &on(&[21, 24]), found(&[20, 22], &[]));
    app("only the second copy has a sound", "talk", &[20, 22], &[idle(24)], found(&[22], &[]));
    app("it started a browser: its own process that plays", "talk", &[20], &on(&[21, 23]), found(&[21], &[]));
    app("it plays above that browser: silence", "talk", &[20], &on(&[20, 23]), found(&[], &[23]));
    app("a launcher is its own sound, not the game's", "steam", &[10], &on(&[11, 12]), found(&[11], &[]));
    app("a copy started through a helper is counted once", "talk", &[20, 21], &on(&[20, 21]), found(&[20], &[]));
    app("not running", "talk", &[], &on(&[12]), found(&[], &[]));

    let leaks = leaked(&[12], &[13], chat, &on(&[13, 21]));
    check("audio target: a tree closed because of another program is known to have held it", leaks && !leaked(&[12], &[13], chat, &on(&[13])) && !leaked(&[12], &[11], usual, &on(&[12, 20])), String::new());

    check("related: same folder, and up to two folders apart", related(r"C:\G\a.exe", r"C:\G\b.exe") && related(r"C:\G\bin\x64\a.exe", r"C:\G\b.exe") && related(r"C:\G\b.exe", r"C:\G\bin\x64\a.exe"), String::new());
    check("related: three folders apart, another folder, a drive's root: no", !related(r"C:\S\steam.exe", r"C:\S\steamapps\common\G\g.exe") && !related(r"C:\A\a.exe", r"C:\B\b.exe") && !related(r"C:\a.exe", r"C:\G\b.exe") && !related(r"C:\Game\a.exe", r"C:\GameTwo\b.exe"), String::new());
    check("related: letter case and slashes do not matter", related(r"c:/g/A.EXE", r"C:\G\b.exe"), String::new());
    check(
        "related: one store folder at any depth, never two of them",
        related(r"D:\SteamLibrary\steamapps\common\G\Binaries\Win64\g.exe", r"D:\SteamLibrary\steamapps\common\G\Engine\Extras\x\s.exe") && !related(r"D:\SteamLibrary\steamapps\common\G\g.exe", r"D:\SteamLibrary\steamapps\common\H\h.exe") && !related(r"C:\Riot Games\VALORANT\live\v.exe", r"C:\Riot Games\Riot Client\r.exe"),
        String::new(),
    );
    let loose: Vec<&str> = [r"D:\Games", r"C:\Users\u\Downloads", r"C:\Users\u\Desktop", r"C:\Users\u", r"C:\Program Files", r"C:\Windows\System32"].into_iter().filter(|d| related(&format!(r"{d}\a.exe"), &format!(r"{d}\b.exe")) || related(&format!(r"{d}\a.exe"), &format!(r"{d}\x\b.exe"))).collect();
    check("related: programs in a folder that many share are not", loose.is_empty(), format!("{loose:?}"));
    check("related: a folder of its own inside Games is", related(r"D:\Games\Solo\a.exe", r"D:\Games\Solo\bin\b.exe") && !related(r"D:\Games\Solo\a.exe", r"D:\Games\Duo\b.exe"), String::new());

    let said: Vec<Option<bool>> = [&[("Headphones", 0.1)][..], &[("TV", 0.1)], &[("Headphones", 0.1), ("TV", 0.1)], &[("Headphones", 0.0)], &[("", 0.1)], &[("TV", 0.1), ("", 0.1)], &[("TV", 0.1), ("Headphones", 0.0)], &[]].iter().map(|m| on_output(m, "Headphones")).collect();
    check("output: only a sound that is heard says where a program plays", said == [Some(true), Some(false), Some(true), None, None, None, Some(false), None] && on_output(&[("TV", 0.1)], "").is_none(), format!("{said:?}"));
    let mut place = Place::default();
    let told: Vec<bool> = [(10.0, Some(false)), (20.0, Some(true)), (30.0, Some(true)), (35.0, None), (40.0, Some(true)), (50.0, Some(false)), (60.0, Some(true)), (62.0, Some(true))].iter().map(|(t, h)| place.note(*t, *h)).collect();
    let (all, cut, before) = (place.in_clip(&[(0.0, 100.0)]), place.in_clip(&[(15.0, 25.0), (35.0, 70.0)]), place.in_clip(&[(0.0, 12.0)]));
    check("output: when a program played on the recorded output, by the looks at it", told == [false, true, false, false, false, true, true, false] && all == [(19.0, 40.0), (59.0, 62.0)] && cut == [(4.0, 15.0), (34.0, 37.0)] && before.is_empty(), format!("{told:?} {all:?} {cut:?} {before:?}"));
    let other: Vec<bool> = [&[(5.0, 15.0)][..], &[(5.0, 25.0)], &[(25.0, 35.0)], &[(45.0, 55.0)], &[(0.0, 9.0)], &[(5.0, 12.0), (48.0, 52.0)], &[(5.0, 12.0), (30.0, 31.0)], &[]].iter().map(|s| place.elsewhere(s)).collect();
    check("output: on another output only when a look said so and none said the opposite in that time", other == [true, false, false, true, false, true, false, false] && !Place::default().elsewhere(&[(0.0, 99.0)]), format!("{other:?}"));
    place.forget(45.0);
    check("output: old looks are dropped", place.in_clip(&[(0.0, 100.0)]) == [(59.0, 62.0)], String::new());
}

#[cfg(test)]
mod tests {
    #[test]
    fn audio_target() {
        super::self_test(&mut |name, ok, detail| assert!(ok, "{name}: {detail}"));
    }
}
