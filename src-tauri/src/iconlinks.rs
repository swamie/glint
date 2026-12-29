use crate::util;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows::core::{Interface, HSTRING};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

const KEPT_ICONS: usize = 16;
const SAVE_TRIES: u32 = 3;
const SAVE_AGAIN_AFTER: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, PartialEq)]
pub enum Tell {
    Changed(PathBuf),
    AllIcons,
}

pub struct Wanted {
    pub name: String,
    pub ico: Vec<u8>,
}

pub struct Place {
    pub exe: PathBuf,
    pub icons: PathBuf,
    pub folders: Vec<PathBuf>,
    pub drawing: String,
}

#[derive(Default, Debug, PartialEq)]
pub struct Done {
    pub links: usize,
    pub changed: usize,
    pub failed: usize,
}

struct Com(bool);

impl Com {
    fn start() -> Self {
        Self(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok())
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

pub struct Link {
    shell: IShellLinkW,
    file: IPersistFile,
    path: PathBuf,
}

fn text(buffer: &[u16]) -> String {
    String::from_utf16_lossy(&buffer[..buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len())])
}

fn same(a: &str, b: &Path) -> bool {
    a.replace('/', "\\").eq_ignore_ascii_case(&b.to_string_lossy())
}

impl Link {
    pub fn open(path: &Path) -> Option<Self> {
        unsafe {
            let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let file: IPersistFile = shell.cast().ok()?;
            file.Load(&HSTRING::from(path.as_os_str()), STGM_READ).ok()?;
            Some(Self { shell, file, path: path.to_path_buf() })
        }
    }

    fn target(&self) -> String {
        let mut buffer = [0u16; 1024];
        unsafe { self.shell.GetPath(&mut buffer, std::ptr::null_mut(), 0) }.map(|_| text(&buffer)).unwrap_or_default()
    }

    pub fn icon(&self) -> (String, i32) {
        let (mut buffer, mut index) = ([0u16; 1024], 0i32);
        let _ = unsafe { self.shell.GetIconLocation(&mut buffer, &mut index) };
        (text(&buffer), index)
    }

    fn show(&self, icon: &Path) -> windows::core::Result<()> {
        unsafe { self.shell.SetIconLocation(&HSTRING::from(icon.as_os_str()), 0)? };
        let path = HSTRING::from(self.path.as_os_str());
        let mut tried = 0;
        loop {
            let saved = unsafe { self.file.Save(&path, true) };
            tried += 1;
            if saved.is_ok() || tried >= SAVE_TRIES {
                return saved;
            }
            std::thread::sleep(SAVE_AGAIN_AFTER);
        }
    }
}

impl Place {
    pub fn of_this_glint(drawing: &str) -> Option<Self> {
        Some(Self { exe: std::env::current_exe().ok()?, icons: util::data_dir().join("icon"), folders: link_folders(), drawing: format!("{drawing} {}", env!("CARGO_PKG_VERSION")) })
    }

    fn links(&self) -> impl Iterator<Item = Link> + '_ {
        self.folders
            .iter()
            .filter_map(|folder| std::fs::read_dir(folder).ok())
            .flat_map(|entries| entries.flatten())
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")))
            .collect::<Vec<_>>()
            .into_iter()
            .filter_map(|path| Link::open(&path))
            .filter(|link| same(&link.target(), &self.exe))
    }

    fn versions_of(&self, name: &str) -> Vec<(u32, PathBuf)> {
        let mut found: Vec<(u32, PathBuf)> = std::fs::read_dir(&self.icons)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let file = entry.file_name().to_string_lossy().into_owned();
                let number = file.strip_prefix(name)?.strip_suffix(".ico")?;
                Some((if number.is_empty() { 0 } else { number.strip_prefix('-')?.parse().ok()? }, entry.path()))
            })
            .collect();
        found.sort();
        found
    }

    /// Windows remembers a picture by the path of its file, a missing one too. So a reload takes a path it has never seen.
    fn icon_file(&self, wanted: &Wanted, fresh: bool) -> Option<(PathBuf, bool)> {
        let newest = self.versions_of(&wanted.name).pop();
        if let Some((_, path)) = newest.as_ref().filter(|(_, path)| !fresh && std::fs::read(path).is_ok_and(|bytes| bytes == wanted.ico)) {
            return Some((path.clone(), false));
        }
        let number = newest.map_or(0, |(n, _)| n + 1);
        let path = self.icons.join(if number == 0 { format!("{}.ico", wanted.name) } else { format!("{}-{number}.ico", wanted.name) });
        std::fs::create_dir_all(&self.icons).ok()?;
        util::write_atomic(&path, &wanted.ico).ok()?;
        Some((path, true))
    }

    fn drop_old_icons(&self, current: Option<&Path>) {
        let mut old: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&self.icons)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| entry.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("ico")) && Some(entry.path().as_path()) != current)
            .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
            .collect();
        old.sort();
        for (_, path) in old.iter().rev().skip(KEPT_ICONS) {
            let _ = std::fs::remove_file(path);
        }
    }

    /// `wanted`: `None` for the exe's own icon. `fresh`: the player pressed Reload icon.
    pub fn sync(&self, wanted: Option<&Wanted>, fresh: bool, tell: &mut dyn FnMut(Tell)) -> Done {
        let _com = Com::start();
        let seen = self.icons.join("drawn");
        let redrawn = std::fs::read_to_string(&seen).ok().as_deref() != Some(&self.drawing);
        let (icon, written) = match wanted {
            None => (self.exe.clone(), false),
            Some(wanted) => match self.icon_file(wanted, fresh) {
                Some(found) => found,
                None => return Done { failed: 1, ..Default::default() },
            },
        };
        let tell_all = fresh || redrawn;
        let mut done = Done::default();
        if tell_all && !written {
            tell(Tell::Changed(icon.clone()));
        }
        for link in self.links() {
            done.links += 1;
            let (now, index) = link.icon();
            let is_right = (same(&now, &icon) && index == 0) || (now.is_empty() && wanted.is_none());
            if !is_right {
                if let Err(e) = link.show(&icon) {
                    util::log(&format!("icon: {} could not be saved: {}", link.path.display(), e.message()));
                    done.failed += 1;
                    continue;
                }
                done.changed += 1;
            }
            if !is_right || tell_all {
                let path = link.path.clone();
                drop(link);
                tell(Tell::Changed(path));
            }
        }
        if done.changed > 0 || tell_all {
            tell(Tell::AllIcons);
        }
        if done.failed == 0 {
            self.drop_old_icons(wanted.map(|_| icon.as_path()));
            if redrawn && std::fs::create_dir_all(&self.icons).is_ok() {
                let _ = util::write_atomic(&seen, &self.drawing);
            }
        }
        done
    }
}

fn known_folder(id: &windows::core::GUID) -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    unsafe {
        let found = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, windows::Win32::Foundation::HANDLE::default()).ok()?;
        let path = found.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(found.0 as *const _));
        path
    }
}

fn link_folders() -> Vec<PathBuf> {
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, FOLDERID_Programs};
    let mut folders = Vec::new();
    if let Some(pinned) = std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned")) {
        folders.push(pinned.join("TaskBar"));
        folders.push(pinned.join("StartMenu"));
        folders.extend(std::fs::read_dir(pinned.join("ImplicitAppShortcuts")).into_iter().flatten().flatten().map(|entry| entry.path()));
    }
    if let Some(programs) = known_folder(&FOLDERID_Programs) {
        folders.push(programs.join("Startup"));
        folders.push(programs);
    }
    folders.extend(known_folder(&FOLDERID_Desktop));
    folders
}

/// SHCNF_FLUSH: Windows can draw a blank picture for a shortcut that changes again before it was read.
pub fn tell_windows(what: Tell) {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM, SHCNF_FLUSH, SHCNF_FLUSHNOWAIT, SHCNF_IDLIST, SHCNF_PATHW};
    match what {
        Tell::Changed(path) => {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
            unsafe { SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH, Some(wide.as_ptr() as *const _), None) };
        }
        Tell::AllIcons => unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSHNOWAIT, None, None) },
    }
}

fn make_link(path: &Path, target: &Path, icon: Option<&Path>) -> bool {
    let make = || -> windows::core::Result<()> {
        unsafe {
            let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            shell.SetPath(&HSTRING::from(target.as_os_str()))?;
            if let Some(icon) = icon {
                shell.SetIconLocation(&HSTRING::from(icon.as_os_str()), 0)?;
            }
            shell.cast::<IPersistFile>()?.Save(&HSTRING::from(path.as_os_str()), true)
        }
    };
    path.parent().is_some_and(|folder| std::fs::create_dir_all(folder).is_ok()) && make().is_ok()
}

/// Everything happens in `root`. Windows is told nothing, so the player's own taskbar and desktop stay as they are.
pub fn checks(root: &Path, ico: &dyn Fn(u8) -> Vec<u8>) -> Vec<(String, bool, String)> {
    let _com = Com::start();
    let mut out: Vec<(String, bool, String)> = Vec::new();
    let mut check = |name: &str, ok: bool, detail: String| out.push((format!("shortcuts: {name}"), ok, detail));
    let _ = std::fs::remove_dir_all(root);
    let made = std::fs::create_dir_all(root).is_ok();
    // The temp folder can come as RUNNER~1, and Windows gives a shortcut's target back in full.
    let full = std::fs::canonicalize(root).map(|d| PathBuf::from(d.to_string_lossy().trim_start_matches(r"\\?\"))).unwrap_or(root.to_path_buf());
    let root = &full;
    let (pinned, desktop) = (root.join("TaskBar"), root.join("Desktop"));
    let exe = root.join("Glint.exe");
    let place = Place { exe: exe.clone(), icons: root.join("icon"), folders: vec![pinned.clone(), desktop.clone()], drawing: "test 1".into() };
    let made = made && std::fs::write(&exe, b"MZ").is_ok() && std::fs::write(root.join("other.exe"), b"MZ").is_ok();
    let links = [pinned.join("Glint.lnk"), desktop.join("Glint.lnk")];
    let unseen = root.join("elsewhere").join("Glint.lnk");
    let foreign = desktop.join("Other.lnk");
    let ready = made && links.iter().all(|l| make_link(l, &exe, None)) && make_link(&foreign, &root.join("other.exe"), None);
    check("the test's own shortcuts can be made", ready, root.display().to_string());
    if !ready {
        return out;
    }
    let names = |link: &Path| Link::open(link).map(|l| PathBuf::from(l.icon().0)).unwrap_or_default();
    let is_whole = |icon: &Path| icon == exe || std::fs::read(icon).is_ok_and(|b| b.starts_with(&[0, 0, 1, 0]) && b.len() > 1000);
    let color = |c: u8| Wanted { name: format!("glint-test-{c}"), ico: ico(c) };
    let other_before = std::fs::read(&foreign).unwrap_or_default();

    let mut told = Vec::new();
    let first = place.sync(Some(&color(1)), false, &mut |t| told.push(t));
    check("a new color reaches both, Windows hears of each and of all once", first == Done { links: 2, changed: 2, failed: 0 } && told.iter().filter(|t| **t == Tell::AllIcons).count() == 1 && links.iter().all(|l| told.contains(&Tell::Changed(l.clone())) && is_whole(&names(l)) && names(l) != exe), format!("{first:?} {told:?}, {:?} for {}", links.iter().map(|l| Link::open(l).map(|l| l.target())).collect::<Vec<_>>(), exe.display()));
    told.clear();
    let quiet = place.sync(Some(&color(1)), false, &mut |t| told.push(t));
    check("nothing to change: nothing is saved and nothing is announced", quiet.changed == 0 && told.is_empty(), format!("{quiet:?} {told:?}"));

    make_link(&unseen, &exe, Some(&names(&links[0])));
    let mut always_there = true;
    for c in [2, 1, 3] {
        place.sync(Some(&color(c)), false, &mut |_| always_there &= links.iter().chain([&unseen]).all(|l| is_whole(&names(l))));
        always_there &= links.iter().chain([&unseen]).all(|l| is_whole(&names(l)));
    }
    check("no shortcut ever names a missing icon, also one that Glint does not know", always_there, names(&unseen).display().to_string());

    let before = names(&links[0]);
    told.clear();
    let began = Instant::now();
    let mut waited = None;
    let forced = place.sync(Some(&color(3)), true, &mut |t| {
        waited.get_or_insert(began.elapsed());
        told.push(t);
    });
    check("Reload icon gives a pinned icon a new file, with the same color too", forced.changed == 2 && names(&links[0]) != before && is_whole(&names(&links[0])) && told.contains(&Tell::AllIcons), format!("{} then {}, first told after {waited:?}", before.display(), names(&links[0]).display()));
    let after = names(&links[0]);
    let kept = place.sync(Some(&color(3)), false, &mut |_| {});
    check("the next start keeps that file", kept.changed == 0 && names(&links[0]) == after, format!("{kept:?}"));

    let _ = std::fs::write(&after, [0, 0, 1, 0]);
    place.sync(Some(&color(3)), false, &mut |_| {});
    check("a damaged icon file is replaced", is_whole(&names(&links[0])), names(&links[0]).display().to_string());

    let held = {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).share_mode(1).open(&links[1]).ok()
    };
    let blocked = place.sync(Some(&color(4)), false, &mut |_| {});
    check("a shortcut that cannot be saved keeps a whole icon", held.is_some() && blocked.failed == 1 && blocked.changed == 1 && links.iter().all(|l| is_whole(&names(l))), format!("{blocked:?}"));
    drop(held);
    let caught_up = place.sync(Some(&color(4)), false, &mut |_| {});
    check("and gets the color at the next start", caught_up.changed == 1 && names(&links[0]) == names(&links[1]), format!("{caught_up:?}"));

    told.clear();
    let stock = place.sync(None, false, &mut |t| told.push(t));
    check("theme icon off: back to the program's own icon", stock.changed == 2 && links.iter().all(|l| names(l) == exe), format!("{stock:?}"));
    told.clear();
    place.sync(None, true, &mut |t| told.push(t));
    check("Reload icon announces the program's own icon too", told.first() == Some(&Tell::Changed(exe.clone())) && links.iter().all(|l| told.contains(&Tell::Changed(l.clone()))) && told.last() == Some(&Tell::AllIcons), format!("{told:?}"));

    told.clear();
    let newer = Place { drawing: "test 2".into(), exe: exe.clone(), icons: place.icons.clone(), folders: place.folders.clone() };
    newer.sync(None, false, &mut |t| told.push(t));
    let announced = told.contains(&Tell::AllIcons);
    told.clear();
    newer.sync(None, false, &mut |t| told.push(t));
    check("the first start of a new version announces the icon once", announced && told.is_empty(), format!("{told:?}"));

    for c in 10..40 {
        place.sync(Some(&color(c)), false, &mut |_| {});
    }
    let left = std::fs::read_dir(&place.icons).map(|d| d.flatten().filter(|e| e.path().extension().is_some_and(|x| x == "ico")).count()).unwrap_or(0);
    check("old icon files do not pile up", left <= KEPT_ICONS + 1, format!("{left} files"));
    check("another program's shortcut is untouched", std::fs::read(&foreign).unwrap_or_default() == other_before, String::new());
    let _ = std::fs::remove_dir_all(root);
    out
}
