use std::path::Path;
use std::sync::atomic::{AtomicU8, Ordering};

pub const LANGS: [(&str, &str); 3] = [("en", "English"), ("ko", "한국어"), ("el", "Ελληνικά")];

static LANG: AtomicU8 = AtomicU8::new(0);

pub fn known(code: &str) -> bool {
    LANGS.iter().any(|(c, _)| *c == code)
}

pub fn set(code: &str) {
    LANG.store(LANGS.iter().position(|(c, _)| *c == code).unwrap_or(0) as u8, Ordering::Release);
}

pub fn code() -> &'static str {
    LANGS[LANG.load(Ordering::Acquire) as usize % LANGS.len()].0
}

fn table(code: &str) -> &'static [(&'static str, &'static str)] {
    match code {
        "ko" => KO,
        "el" => EL,
        _ => &[],
    }
}

pub fn tr(text: &str) -> String {
    tr_in(code(), text)
}

pub fn trf(pattern: &str, vars: &[(&str, &str)]) -> String {
    let mut s = tr(pattern);
    for (k, v) in vars {
        s = s.replace(&format!("{{{k}}}"), v);
    }
    s
}

pub fn tr_in(code: &str, text: &str) -> String {
    let t = table(code);
    if t.is_empty() || text.is_empty() {
        return text.to_string();
    }
    if let Some((_, to)) = t.iter().find(|(en, _)| *en == text) {
        return to.to_string();
    }
    for (en, to) in t.iter().filter(|(en, _)| en.contains('{')) {
        if let Some(vars) = fit(en, text) {
            let mut s = to.to_string();
            for (k, v) in vars {
                s = s.replace(&format!("{{{k}}}"), &v);
            }
            return s;
        }
    }
    text.to_string()
}

fn fit(pattern: &str, text: &str) -> Option<Vec<(String, String)>> {
    let mut lits = Vec::new();
    let mut names = Vec::new();
    let mut rest = pattern;
    while let Some(i) = rest.find('{') {
        let j = rest[i..].find('}')? + i;
        lits.push(&rest[..i]);
        names.push(&rest[i + 1..j]);
        rest = &rest[j + 1..];
    }
    lits.push(rest);
    let last = *lits.last()?;
    let body = text.strip_prefix(lits[0])?.strip_suffix(last)?;
    let mut out = Vec::new();
    let mut at = body;
    for (k, name) in names.iter().enumerate() {
        let next = lits[k + 1];
        let value = if k + 1 == names.len() {
            let v = at;
            at = "";
            v
        } else {
            let i = at.find(next).filter(|&i| i > 0)?;
            let v = &at[..i];
            at = &at[i + next.len()..];
            v
        };
        if value.is_empty() {
            return None;
        }
        out.push((name.to_string(), value.to_string()));
    }
    at.is_empty().then_some(out)
}

#[link(name = "kernel32")]
extern "system" {
    fn GetUserDefaultUILanguage() -> u16;
}

pub fn detect(app_data: &Path) -> String {
    let saved = settings(app_data)
        .and_then(|v| v["language"].as_str().map(str::to_string))
        .filter(|c| known(c));
    if let Some(c) = saved {
        return c;
    }
    // The primary language of the LANGID: LANG_KOREAN 0x12, LANG_GREEK 0x08.
    match unsafe { GetUserDefaultUILanguage() } & 0x3FF {
        0x12 => "ko".into(),
        0x08 => "el".into(),
        _ => "en".into(),
    }
}

fn settings(app_data: &Path) -> Option<serde_json::Value> {
    std::fs::read(app_data.join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

pub fn autostart(app_data: &Path) -> Option<bool> {
    settings(app_data)?["autostart"].as_bool()
}

pub fn save(app_data: &Path, key: &str, value: serde_json::Value) -> Result<(), String> {
    let file = app_data.join("settings.json");
    let mut v = match std::fs::read(&file) {
        Ok(b) => serde_json::from_slice::<serde_json::Value>(&b).map_err(|e| format!("{} is not readable JSON ({e}), left as it is", file.display()))?,
        Err(_) => serde_json::json!({}),
    };
    let obj = v.as_object_mut().ok_or("settings.json is not an object")?;
    if obj.get(key) == Some(&value) {
        return Ok(());
    }
    obj.insert(key.into(), value);
    std::fs::create_dir_all(app_data).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?;
    let tmp = file.with_extension("json.setup");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())
}

const KO: &[(&str, &str)] = &[
    ("Glint Setup", "Glint 설치"),
    ("Remove Glint", "Glint 제거"),
    ("Back", "뒤로"),
    ("Next", "다음"),
    ("Cancel", "취소"),
    ("Install", "설치"),
    ("Finish", "마침"),
    ("Retry", "다시 시도"),
    ("Close", "닫기"),
    ("Remove", "제거"),
    ("Install Glint", "Glint 설치"),
    ("Instant replays of your games, kept on your PC", "게임 리플레이를 바로 저장하고, PC에 보관해요"),
    ("Choose what to install", "설치할 항목 선택"),
    ("Glint needs ffmpeg to record. The rest is up to you.", "Glint가 녹화하려면 ffmpeg가 필요해요. 나머지는 선택이에요."),
    ("Windows Security", "Windows 보안"),
    ("Installing Glint", "Glint 설치 중"),
    ("This takes a minute or two. You can keep using your PC.", "1~2분 정도 걸려요. 그동안 PC를 계속 사용해도 돼요."),
    ("Glint is installed", "Glint가 설치됐어요"),
    ("Everything is in place.", "모든 준비가 끝났어요."),
    ("Setup could not finish", "설치를 끝내지 못했어요"),
    ("Nothing was changed on this PC.", "이 PC에서 바뀐 것은 없어요."),
    ("Your clips stay where they are.", "클립은 그대로 남아 있어요."),
    ("Glint has been removed", "Glint가 제거됐어요"),
    ("Your clips are still in their folder.", "클립은 폴더에 그대로 있어요."),
    ("Language", "언어"),
    ("Setup downloads Glint from its GitHub page and installs it for your Windows account. No administrator rights are needed.", "설치 프로그램이 GitHub 페이지에서 Glint를 내려받아 현재 Windows 계정에 설치해요. 관리자 권한은 필요 없어요."),
    ("What it installs", "설치되는 항목"),
    ("Glint, the latest version", "Glint 최신 버전"),
    ("ffmpeg, which records and saves the clips, if this PC needs it", "ffmpeg: 클립을 녹화하고 저장해요 (이 PC에 필요할 때만)"),
    ("Microsoft's WebView2 runtime, only if it is missing", "Microsoft WebView2 런타임 (없을 때만)"),
    ("Blur for motion-blur renders, if you choose it on the next page", "Blur: 모션 블러 렌더링 (다음 페이지에서 고른 경우)"),
    ("Install folder", "설치 폴더"),
    ("Browse…", "찾아보기…"),
    ("{gb} GB free on {drive}", "{drive}에 {gb} GB 남음"),
    ("Type a full folder path, for example C:\\Games\\Glint.", "전체 폴더 경로를 입력하세요. 예: C:\\Games\\Glint"),
    ("That is a file. Choose a folder.", "파일이에요. 폴더를 고르세요."),
    ("A folder name cannot contain * ? < > or |.", "폴더 이름에는 * ? < > | 를 쓸 수 없어요."),
    ("Choose where to install Glint", "Glint를 설치할 위치 선택"),
    ("ffmpeg (records and saves the clips)", "ffmpeg (클립 녹화 및 저장)"),
    ("Blur (optional: motion-blur renders of finished clips)", "Blur (선택: 완성된 클립의 모션 블러 렌더링)"),
    ("Start menu shortcut", "시작 메뉴 바로 가기"),
    ("Desktop shortcut", "바탕 화면 바로 가기"),
    ("Checking this PC…", "이 PC를 확인하는 중…"),
    ("Not on this PC yet: a {size} download.", "이 PC에 아직 없어요: {size} 다운로드."),
    ("Without ffmpeg Glint cannot record. You can add it later in Glint under Settings, Components.", "ffmpeg가 없으면 Glint가 녹화할 수 없어요. 나중에 Glint의 설정 > 구성 요소에서 추가할 수 있어요."),
    ("Already in the install folder. Tick to download a fresh copy.", "설치 폴더에 이미 있어요. 새로 내려받으려면 체크하세요."),
    ("Setup downloads a fresh copy ({size}) over the one in the install folder.", "설치 폴더에 있는 파일 위에 새 사본({size})을 내려받아요."),
    ("This PC already has a suitable ffmpeg, and Glint uses it. Tick to download Glint's own copy anyway.", "이 PC에 이미 알맞은 ffmpeg가 있어서 Glint가 그것을 사용해요. 그래도 Glint 전용 사본을 내려받으려면 체크하세요."),
    ("Setup downloads Glint's own copy (a {size} download) and puts it beside Glint.", "Glint 전용 사본({size} 다운로드)을 내려받아 Glint 옆에 둬요."),
    ("Already installed.", "이미 설치되어 있어요."),
    ("A {size} download. Its own installer runs by itself.", "{size} 다운로드. 자체 설치 프로그램이 알아서 실행돼요."),
    ("Motion blur stays off. You can add Blur later in Glint under Settings, Components.", "모션 블러는 꺼진 상태로 남아요. 나중에 Glint의 설정 > 구성 요소에서 Blur를 추가할 수 있어요."),
    ("WebView2 runtime (draws Glint's window): checking…", "WebView2 런타임 (Glint 창을 그려요): 확인 중…"),
    ("WebView2 runtime (draws Glint's window): already on this PC.", "WebView2 런타임 (Glint 창을 그려요): 이 PC에 이미 있어요."),
    ("WebView2 runtime (draws Glint's window): missing, so Setup gets it from Microsoft.", "WebView2 런타임 (Glint 창을 그려요): 없어서 Microsoft에서 받아와요."),
    ("Add the Glint folder to Microsoft Defender's exclusions", "Glint 폴더를 Microsoft Defender 제외 항목에 추가"),
    ("Folder: {dir}", "폴더: {dir}"),
    ("To add it yourself: open Windows Security, go to Virus & threat protection, Manage settings, Exclusions, Add or remove exclusions, then Add an exclusion, Folder, and choose the Glint folder.", "직접 추가하려면: Windows 보안을 열고 바이러스 및 위협 방지 > 설정 관리 > 제외 > 제외 사항 추가 또는 제거로 간 다음, 제외 사항 추가 > 폴더를 눌러 Glint 폴더를 고르세요."),
    ("To remove it yourself: open Windows Security, go to Virus & threat protection, Manage settings, Exclusions, Add or remove exclusions, and remove the Glint folder.", "직접 제거하려면: Windows 보안을 열고 바이러스 및 위협 방지 > 설정 관리 > 제외 > 제외 사항 추가 또는 제거로 가서 Glint 폴더를 제거하세요."),
    ("Open Windows Security", "Windows 보안 열기"),
    ("Getting ready", "준비 중"),
    ("Step {n} of {total}", "{total}단계 중 {n}단계"),
    ("{size} downloaded", "{size} 받음"),
    ("Stopping…", "중지하는 중…"),
    ("Removing the part that was downloaded.", "내려받은 부분을 지우는 중이에요."),
    ("Looking for the latest Glint", "최신 Glint 찾는 중"),
    ("Asking GitHub for the latest release", "GitHub에서 최신 버전을 확인하는 중"),
    ("Downloading Glint {version}", "Glint {version} 내려받는 중"),
    ("Checking the download", "다운로드 확인 중"),
    ("Unpacking Glint", "Glint 압축 푸는 중"),
    ("Downloading ffmpeg ({size})", "ffmpeg 내려받는 중 ({size})"),
    ("Unpacking ffmpeg", "ffmpeg 압축 푸는 중"),
    ("Downloading the WebView2 runtime", "WebView2 런타임 내려받는 중"),
    ("Downloading Blur {version}", "Blur {version} 내려받는 중"),
    ("Installing", "설치 중"),
    ("Copying files", "파일 복사 중"),
    ("Installing the WebView2 runtime (Microsoft's installer downloads the rest)", "WebView2 런타임 설치 중 (나머지는 Microsoft 설치 프로그램이 내려받아요)"),
    ("Installing Blur (Windows may ask for permission)", "Blur 설치 중 (Windows가 권한을 물어볼 수 있어요)"),
    ("Adding shortcuts", "바로 가기 만드는 중"),
    ("Microsoft Defender exclusion", "Microsoft Defender 제외 항목"),
    ("Waiting for administrator permission (Windows asks)", "관리자 권한을 기다리는 중 (Windows가 물어봐요)"),
    ("Stop the installation? Nothing will be changed on this PC.", "설치를 중지할까요? 이 PC에서 바뀌는 것은 없어요."),
    ("Glint {version} is installed in {dir}. It keeps itself up to date: updates install by themselves, never while a game is running.", "Glint {version}이(가) {dir}에 설치됐어요. Glint는 스스로 업데이트해요. 업데이트는 자동으로 설치되고, 게임 중에는 설치되지 않아요."),
    ("Start Glint now", "지금 Glint 시작"),
    ("Microsoft Defender no longer scans the Glint folder ({dir}). Removing Glint takes this exclusion away again.", "이제 Microsoft Defender가 Glint 폴더({dir})를 검사하지 않아요. Glint를 제거하면 이 제외 항목도 다시 없어져요."),
    ("The Microsoft Defender exclusion was not added because administrator permission was not given.", "관리자 권한을 받지 못해서 Microsoft Defender 제외 항목을 추가하지 않았어요."),
    ("The Microsoft Defender exclusion was not removed because administrator permission was not given.", "관리자 권한을 받지 못해서 Microsoft Defender 제외 항목을 제거하지 않았어요."),
    ("The Microsoft Defender exclusion was not added because the folder is not a Glint program folder.", "Glint 프로그램 폴더가 아니어서 Microsoft Defender 제외 항목을 추가하지 않았어요."),
    ("The Microsoft Defender exclusion was not removed because the folder is not a Glint program folder.", "Glint 프로그램 폴더가 아니어서 Microsoft Defender 제외 항목을 제거하지 않았어요."),
    ("The Microsoft Defender exclusion was not added. Defender did not accept it (another antivirus may be in charge, or a policy blocks it).", "Microsoft Defender 제외 항목을 추가하지 못했어요. Defender가 받아들이지 않았어요 (다른 백신이 사용 중이거나 정책이 막고 있을 수 있어요)."),
    ("The Microsoft Defender exclusion was not removed. Defender did not accept it (another antivirus may be in charge, or a policy blocks it).", "Microsoft Defender 제외 항목을 제거하지 못했어요. Defender가 받아들이지 않았어요 (다른 백신이 사용 중이거나 정책이 막고 있을 수 있어요)."),
    ("The Microsoft Defender exclusion was not added ({e}).", "Microsoft Defender 제외 항목을 추가하지 못했어요 ({e})."),
    ("The Microsoft Defender exclusion was not removed ({e}).", "Microsoft Defender 제외 항목을 제거하지 못했어요 ({e})."),
    ("Glint was running. Quit it from its tray icon and start it again to use the new version.", "Glint가 실행 중이었어요. 새 버전을 쓰려면 트레이 아이콘에서 종료한 다음 다시 시작하세요."),
    ("The WebView2 runtime did not install. Get \"WebView2 Runtime\" from microsoft.com, then start Glint.", "WebView2 런타임이 설치되지 않았어요. microsoft.com에서 \"WebView2 Runtime\"을 받은 다음 Glint를 시작하세요."),
    ("Blur did not end up where Glint looks for it. Add it later in Glint under Settings, Components. Everything else works without it.", "Blur가 Glint가 찾는 위치에 설치되지 않았어요. 나중에 Glint의 설정 > 구성 요소에서 추가하세요. 나머지 기능은 Blur 없이도 작동해요."),
    ("You cancelled the installation. Nothing was changed.", "설치를 취소했어요. 바뀐 것은 없어요."),
    ("Press Retry to start again, or Close to leave.", "다시 시작하려면 다시 시도를, 나가려면 닫기를 누르세요."),
    ("Press Retry to try again, or Close to leave. Details are in {file}.", "다시 해 보려면 다시 시도를, 나가려면 닫기를 누르세요. 자세한 내용은 {file}에 있어요."),
    ("GitHub could not be reached. Check your internet connection, then try again.", "GitHub에 연결할 수 없어요. 인터넷 연결을 확인한 다음 다시 시도하세요."),
    ("The download failed ({e}). Check your internet connection, then try again.", "다운로드에 실패했어요 ({e}). 인터넷 연결을 확인한 다음 다시 시도하세요."),
    ("Glint's checksum could not be fetched, so nothing was installed. Check your internet connection, then try again.", "Glint의 체크섬을 받아오지 못해서 아무것도 설치하지 않았어요. 인터넷 연결을 확인한 다음 다시 시도하세요."),
    ("Glint's download does not match its checksum, so nothing was installed. Try again.", "Glint 다운로드가 체크섬과 맞지 않아서 아무것도 설치하지 않았어요. 다시 시도하세요."),
    ("This removes:", "제거되는 항목:"),
    ("Glint and its ffmpeg from {dir}", "{dir}의 Glint와 ffmpeg"),
    ("the Start menu and desktop shortcuts", "시작 메뉴 및 바탕 화면 바로 가기"),
    ("Glint's entry under Installed apps, and its start with Windows", "설치된 앱의 Glint 항목과 Windows 시작 시 실행"),
    ("the Glint folder from Microsoft Defender's exclusions (Windows asks for permission)", "Microsoft Defender 제외 항목의 Glint 폴더 (Windows가 권한을 물어봐요)"),
    ("Also remove Glint's settings, the clip list and the Blur it installed", "Glint 설정, 클립 목록, 함께 설치한 Blur도 제거"),
    ("Glint is running. Right-click its tray icon, choose Quit Glint, then press Remove.", "Glint가 실행 중이에요. 트레이 아이콘을 마우스 오른쪽 버튼으로 클릭해 Glint 종료를 고른 다음 제거를 누르세요."),
    ("Removed the Start menu shortcut.", "시작 메뉴 바로 가기를 제거했어요."),
    ("Removed the desktop shortcut.", "바탕 화면 바로 가기를 제거했어요."),
    ("Could not remove the Start menu shortcut.", "시작 메뉴 바로 가기를 제거하지 못했어요."),
    ("Could not remove the desktop shortcut.", "바탕 화면 바로 가기를 제거하지 못했어요."),
    ("Glint no longer starts with Windows.", "이제 Glint가 Windows와 함께 시작되지 않아요."),
    ("Removed Glint from Installed apps.", "설치된 앱에서 Glint를 제거했어요."),
    ("Removed the Glint folder from Microsoft Defender's exclusions.", "Microsoft Defender 제외 항목에서 Glint 폴더를 제거했어요."),
    ("Removed {dir}.", "{dir}을(를) 제거했어요."),
    ("Removed Glint's own files from {dir}. Everything else there stays, such as your clips.", "{dir}에서 Glint의 파일만 제거했어요. 클립을 비롯한 나머지는 그대로 남아 있어요."),
    ("Could not remove all of {dir} ({e}).", "{dir}을(를) 모두 제거하지 못했어요 ({e})."),
    ("Glint's files in {dir} go as soon as this window closes.", "{dir}의 Glint 파일은 이 창을 닫으면 바로 지워져요."),
    ("Removed Glint from {dir}.", "{dir}에서 Glint를 제거했어요."),
    ("Could not remove {files} (is Glint still running?).", "{files}을(를) 제거하지 못했어요 (Glint가 아직 실행 중인가요?)."),
    ("It still needs ffmpeg to record.", "녹화하려면 ffmpeg가 더 필요해요."),
    ("Glint did not start", "Glint가 시작되지 않았어요"),
    ("It is installed, but Windows did not start it.", "설치는 됐지만 Windows가 시작하지 않았어요."),
    ("The Glint folder stays in Microsoft Defender's exclusions.", "Glint 폴더는 Microsoft Defender 제외 항목에 남아 있어요."),
    ("An antivirus program may have blocked or removed Glint's files. Glint is not signed yet, so Microsoft Defender does not know it.", "백신 프로그램이 Glint의 파일을 차단하거나 삭제했을 수 있어요. Glint는 아직 서명되지 않아서 Microsoft Defender가 알지 못해요."),
    ("Defender will not scan this folder. Windows asks for administrator permission. Removing Glint takes the exclusion away again. Other antivirus programs have their own settings.", "Defender가 이 폴더를 검사하지 않게 돼요. Windows가 관리자 권한을 물어봐요. Glint를 제거하면 제외 항목도 없어져요. 다른 백신 프로그램은 설정이 따로 있어요."),
    ("Start Glint with Windows", "Windows 시작 시 Glint 실행"),
    ("Glint can only save clips while it is running. You can change this in Settings.", "Glint는 실행 중일 때만 클립을 저장할 수 있어요. 설정에서 바꿀 수 있어요."),
    ("ffmpeg could not be downloaded, so Glint cannot record yet. Start Glint and choose Install ffmpeg at the bottom of its window.", "ffmpeg를 내려받지 못해서 Glint가 아직 녹화할 수 없어요. Glint를 시작하고 창 아래쪽의 ffmpeg 설치를 누르세요."),
    ("ffmpeg could not be put in place, so Glint cannot record yet. An antivirus program may have blocked it. Start Glint and choose Install ffmpeg at the bottom of its window.", "ffmpeg를 설치하지 못해서 Glint가 아직 녹화할 수 없어요. 백신 프로그램이 차단했을 수 있어요. Glint를 시작하고 창 아래쪽의 ffmpeg 설치를 누르세요."),
    ("Blur could not be downloaded. You can add it later in Glint under Settings, Components.", "Blur를 내려받지 못했어요. 나중에 Glint의 설정 > 구성 요소에서 추가할 수 있어요."),
    ("This Glint release has no checksum, so nothing was installed. Try again later.", "이 Glint 버전에는 체크섬이 없어서 아무것도 설치하지 않았어요. 나중에 다시 시도하세요."),
    ("Glint's files could not be unpacked.", "Glint 파일의 압축을 풀지 못했어요."),
    ("Setup could not make the folder {dir} ({e}). Choose another folder.", "{dir} 폴더를 만들지 못했어요 ({e}). 다른 폴더를 고르세요."),
    ("Setup cannot write into {dir} ({e}). Choose another folder.", "{dir}에 파일을 쓸 수 없어요 ({e}). 다른 폴더를 고르세요."),
    ("Could not replace {file}: {e}", "{file} 파일을 바꾸지 못했어요: {e}"),
    ("Could not write {file}: {e}", "{file} 파일을 쓰지 못했어요: {e}"),
    ("{file} was removed as soon as it was written.", "{file} 파일이 저장되자마자 삭제됐어요."),
    ("Windows did not start Glint: {e}", "Windows가 Glint를 시작하지 않았어요: {e}"),
    ("Smart App Control or another Windows rule blocked Glint, because Glint is not signed yet. Windows has no button to allow a single app.", "Glint가 아직 서명되지 않아서 스마트 앱 컨트롤이나 다른 Windows 규칙이 Glint를 차단했어요. Windows에는 앱 하나만 허용하는 버튼이 없어요."),
    ("The new ffmpeg could not be installed. Glint goes on with the one you have.", "새 ffmpeg를 설치하지 못했어요. Glint는 원래 있던 것을 계속 사용해요."),
];

const EL: &[(&str, &str)] = &[
    ("Glint Setup", "Εγκατάσταση Glint"),
    ("Remove Glint", "Κατάργηση Glint"),
    ("Back", "Πίσω"),
    ("Next", "Επόμενο"),
    ("Cancel", "Άκυρο"),
    ("Install", "Εγκατάσταση"),
    ("Finish", "Τέλος"),
    ("Retry", "Ξανά"),
    ("Close", "Κλείσιμο"),
    ("Remove", "Κατάργηση"),
    ("Install Glint", "Εγκατάσταση του Glint"),
    ("Instant replays of your games, kept on your PC", "Άμεσα replay των παιχνιδιών σου, στον υπολογιστή σου"),
    ("Choose what to install", "Διάλεξε τι θα εγκατασταθεί"),
    ("Glint needs ffmpeg to record. The rest is up to you.", "Το Glint χρειάζεται το ffmpeg. Τα υπόλοιπα είναι προαιρετικά."),
    ("Windows Security", "Ασφάλεια των Windows"),
    ("Installing Glint", "Εγκατάσταση του Glint"),
    ("This takes a minute or two. You can keep using your PC.", "Παίρνει ένα με δύο λεπτά. Μπορείς να συνεχίσεις να χρησιμοποιείς τον υπολογιστή."),
    ("Glint is installed", "Το Glint εγκαταστάθηκε"),
    ("Everything is in place.", "Όλα είναι στη θέση τους."),
    ("Setup could not finish", "Η εγκατάσταση δεν ολοκληρώθηκε"),
    ("Nothing was changed on this PC.", "Δεν άλλαξε τίποτα σε αυτόν τον υπολογιστή."),
    ("Your clips stay where they are.", "Τα κλιπ σου μένουν εκεί που είναι."),
    ("Glint has been removed", "Το Glint καταργήθηκε"),
    ("Your clips are still in their folder.", "Τα κλιπ σου είναι ακόμα στον φάκελό τους."),
    ("Language", "Γλώσσα"),
    ("Setup downloads Glint from its GitHub page and installs it for your Windows account. No administrator rights are needed.", "Η εγκατάσταση κατεβάζει το Glint από τη σελίδα του στο GitHub και το εγκαθιστά για τον λογαριασμό σου στα Windows. Δεν χρειάζονται δικαιώματα διαχειριστή."),
    ("What it installs", "Τι εγκαθιστά"),
    ("Glint, the latest version", "Glint, η τελευταία έκδοση"),
    ("ffmpeg, which records and saves the clips, if this PC needs it", "ffmpeg, που καταγράφει και αποθηκεύει τα κλιπ, αν το χρειάζεται αυτός ο υπολογιστής"),
    ("Microsoft's WebView2 runtime, only if it is missing", "Το WebView2 runtime της Microsoft, μόνο αν λείπει"),
    ("Blur for motion-blur renders, if you choose it on the next page", "Blur για motion blur, αν το διαλέξεις στην επόμενη σελίδα"),
    ("Install folder", "Φάκελος εγκατάστασης"),
    ("Browse…", "Αναζήτηση…"),
    ("{gb} GB free on {drive}", "{gb} GB ελεύθερα στο {drive}"),
    ("Type a full folder path, for example C:\\Games\\Glint.", "Γράψε μια πλήρη διαδρομή φακέλου, για παράδειγμα C:\\Games\\Glint."),
    ("That is a file. Choose a folder.", "Αυτό είναι αρχείο. Διάλεξε φάκελο."),
    ("A folder name cannot contain * ? < > or |.", "Ένα όνομα φακέλου δεν μπορεί να έχει * ? < > ή |."),
    ("Choose where to install Glint", "Διάλεξε πού θα εγκατασταθεί το Glint"),
    ("ffmpeg (records and saves the clips)", "ffmpeg (καταγράφει και αποθηκεύει τα κλιπ)"),
    ("Blur (optional: motion-blur renders of finished clips)", "Blur (προαιρετικό: motion blur σε έτοιμα κλιπ)"),
    ("Start menu shortcut", "Συντόμευση στο μενού Έναρξη"),
    ("Desktop shortcut", "Συντόμευση στην επιφάνεια εργασίας"),
    ("Checking this PC…", "Έλεγχος του υπολογιστή…"),
    ("Not on this PC yet: a {size} download.", "Δεν υπάρχει ακόμα σε αυτόν τον υπολογιστή: λήψη {size}."),
    ("Without ffmpeg Glint cannot record. You can add it later in Glint under Settings, Components.", "Χωρίς ffmpeg το Glint δεν μπορεί να καταγράφει. Μπορείς να το προσθέσεις αργότερα στο Glint, στις Ρυθμίσεις, Στοιχεία."),
    ("Already in the install folder. Tick to download a fresh copy.", "Υπάρχει ήδη στον φάκελο εγκατάστασης. Τσέκαρε για να κατέβει νέο αντίγραφο."),
    ("Setup downloads a fresh copy ({size}) over the one in the install folder.", "Η εγκατάσταση κατεβάζει νέο αντίγραφο ({size}) πάνω από αυτό του φακέλου εγκατάστασης."),
    ("This PC already has a suitable ffmpeg, and Glint uses it. Tick to download Glint's own copy anyway.", "Αυτός ο υπολογιστής έχει ήδη κατάλληλο ffmpeg και το Glint το χρησιμοποιεί. Τσέκαρε για να κατέβει ούτως ή άλλως δικό του αντίγραφο."),
    ("Setup downloads Glint's own copy (a {size} download) and puts it beside Glint.", "Η εγκατάσταση κατεβάζει δικό του αντίγραφο του Glint (λήψη {size}) και το βάζει δίπλα στο Glint."),
    ("Already installed.", "Είναι ήδη εγκατεστημένο."),
    ("A {size} download. Its own installer runs by itself.", "Λήψη {size}. Η δική του εγκατάσταση τρέχει μόνη της."),
    ("Motion blur stays off. You can add Blur later in Glint under Settings, Components.", "Το motion blur μένει κλειστό. Μπορείς να προσθέσεις το Blur αργότερα στο Glint, στις Ρυθμίσεις, Στοιχεία."),
    ("WebView2 runtime (draws Glint's window): checking…", "WebView2 runtime (σχεδιάζει το παράθυρο του Glint): έλεγχος…"),
    ("WebView2 runtime (draws Glint's window): already on this PC.", "WebView2 runtime (σχεδιάζει το παράθυρο του Glint): υπάρχει ήδη."),
    ("WebView2 runtime (draws Glint's window): missing, so Setup gets it from Microsoft.", "WebView2 runtime (σχεδιάζει το παράθυρο του Glint): λείπει, οπότε η εγκατάσταση το παίρνει από τη Microsoft."),
    ("Add the Glint folder to Microsoft Defender's exclusions", "Προσθήκη του φακέλου του Glint στις εξαιρέσεις του Microsoft Defender"),
    ("Folder: {dir}", "Φάκελος: {dir}"),
    ("To add it yourself: open Windows Security, go to Virus & threat protection, Manage settings, Exclusions, Add or remove exclusions, then Add an exclusion, Folder, and choose the Glint folder.", "Για να το κάνεις μόνος σου: άνοιξε την Ασφάλεια των Windows, πήγαινε στην Προστασία από ιούς και απειλές, Διαχείριση ρυθμίσεων, Εξαιρέσεις, Προσθήκη ή κατάργηση εξαιρέσεων, μετά Προσθήκη εξαίρεσης, Φάκελος, και διάλεξε τον φάκελο του Glint."),
    ("To remove it yourself: open Windows Security, go to Virus & threat protection, Manage settings, Exclusions, Add or remove exclusions, and remove the Glint folder.", "Για να την αφαιρέσεις μόνος σου: άνοιξε την Ασφάλεια των Windows, πήγαινε στην Προστασία από ιούς και απειλές, Διαχείριση ρυθμίσεων, Εξαιρέσεις, Προσθήκη ή κατάργηση εξαιρέσεων, και αφαίρεσε τον φάκελο του Glint."),
    ("Open Windows Security", "Άνοιγμα Ασφάλειας των Windows"),
    ("Getting ready", "Προετοιμασία"),
    ("Step {n} of {total}", "Βήμα {n} από {total}"),
    ("{size} downloaded", "{size} κατέβηκαν"),
    ("Stopping…", "Διακοπή…"),
    ("Removing the part that was downloaded.", "Διαγραφή όσων κατέβηκαν."),
    ("Looking for the latest Glint", "Αναζήτηση του τελευταίου Glint"),
    ("Asking GitHub for the latest release", "Ερώτηση στο GitHub για την τελευταία έκδοση"),
    ("Downloading Glint {version}", "Λήψη του Glint {version}"),
    ("Checking the download", "Έλεγχος της λήψης"),
    ("Unpacking Glint", "Αποσυμπίεση του Glint"),
    ("Downloading ffmpeg ({size})", "Λήψη του ffmpeg ({size})"),
    ("Unpacking ffmpeg", "Αποσυμπίεση του ffmpeg"),
    ("Downloading the WebView2 runtime", "Λήψη του WebView2 runtime"),
    ("Downloading Blur {version}", "Λήψη του Blur {version}"),
    ("Installing", "Εγκατάσταση"),
    ("Copying files", "Αντιγραφή αρχείων"),
    ("Installing the WebView2 runtime (Microsoft's installer downloads the rest)", "Εγκατάσταση του WebView2 runtime (η εγκατάσταση της Microsoft κατεβάζει τα υπόλοιπα)"),
    ("Installing Blur (Windows may ask for permission)", "Εγκατάσταση του Blur (τα Windows μπορεί να ζητήσουν άδεια)"),
    ("Adding shortcuts", "Προσθήκη συντομεύσεων"),
    ("Microsoft Defender exclusion", "Εξαίρεση στο Microsoft Defender"),
    ("Waiting for administrator permission (Windows asks)", "Αναμονή για άδεια διαχειριστή (τη ζητούν τα Windows)"),
    ("Stop the installation? Nothing will be changed on this PC.", "Να σταματήσει η εγκατάσταση; Δεν θα αλλάξει τίποτα σε αυτόν τον υπολογιστή."),
    ("Glint {version} is installed in {dir}. It keeps itself up to date: updates install by themselves, never while a game is running.", "Το Glint {version} εγκαταστάθηκε στο {dir}. Ενημερώνεται μόνο του: οι ενημερώσεις εγκαθίστανται αυτόματα, ποτέ όσο τρέχει κάποιο παιχνίδι."),
    ("Start Glint now", "Άνοιγμα του Glint τώρα"),
    ("Microsoft Defender no longer scans the Glint folder ({dir}). Removing Glint takes this exclusion away again.", "Το Microsoft Defender δεν ελέγχει πλέον τον φάκελο του Glint ({dir}). Η κατάργηση του Glint αφαιρεί ξανά αυτή την εξαίρεση."),
    ("The Microsoft Defender exclusion was not added because administrator permission was not given.", "Η εξαίρεση στο Microsoft Defender δεν προστέθηκε, γιατί δεν δόθηκε άδεια διαχειριστή."),
    ("The Microsoft Defender exclusion was not removed because administrator permission was not given.", "Η εξαίρεση στο Microsoft Defender δεν αφαιρέθηκε, γιατί δεν δόθηκε άδεια διαχειριστή."),
    ("The Microsoft Defender exclusion was not added because the folder is not a Glint program folder.", "Η εξαίρεση στο Microsoft Defender δεν προστέθηκε, γιατί ο φάκελος δεν είναι φάκελος προγράμματος του Glint."),
    ("The Microsoft Defender exclusion was not removed because the folder is not a Glint program folder.", "Η εξαίρεση στο Microsoft Defender δεν αφαιρέθηκε, γιατί ο φάκελος δεν είναι φάκελος προγράμματος του Glint."),
    ("The Microsoft Defender exclusion was not added. Defender did not accept it (another antivirus may be in charge, or a policy blocks it).", "Η εξαίρεση στο Microsoft Defender δεν προστέθηκε. Το Defender δεν τη δέχτηκε (μπορεί να είναι ενεργό άλλο antivirus ή να την εμποδίζει κάποια πολιτική)."),
    ("The Microsoft Defender exclusion was not removed. Defender did not accept it (another antivirus may be in charge, or a policy blocks it).", "Η εξαίρεση στο Microsoft Defender δεν αφαιρέθηκε. Το Defender δεν το δέχτηκε (μπορεί να είναι ενεργό άλλο antivirus ή να το εμποδίζει κάποια πολιτική)."),
    ("The Microsoft Defender exclusion was not added ({e}).", "Η εξαίρεση στο Microsoft Defender δεν προστέθηκε ({e})."),
    ("The Microsoft Defender exclusion was not removed ({e}).", "Η εξαίρεση στο Microsoft Defender δεν αφαιρέθηκε ({e})."),
    ("Glint was running. Quit it from its tray icon and start it again to use the new version.", "Το Glint έτρεχε. Κλείσ' το από το εικονίδιό του στη γραμμή εργασιών και άνοιξέ το ξανά για τη νέα έκδοση."),
    ("The WebView2 runtime did not install. Get \"WebView2 Runtime\" from microsoft.com, then start Glint.", "Το WebView2 runtime δεν εγκαταστάθηκε. Κατέβασε το \"WebView2 Runtime\" από το microsoft.com και μετά άνοιξε το Glint."),
    ("Blur did not end up where Glint looks for it. Add it later in Glint under Settings, Components. Everything else works without it.", "Το Blur δεν κατέληξε εκεί που το ψάχνει το Glint. Πρόσθεσέ το αργότερα στο Glint, στις Ρυθμίσεις, Στοιχεία. Όλα τα υπόλοιπα δουλεύουν χωρίς αυτό."),
    ("You cancelled the installation. Nothing was changed.", "Ακύρωσες την εγκατάσταση. Δεν άλλαξε τίποτα."),
    ("Press Retry to start again, or Close to leave.", "Πάτα Ξανά για να ξεκινήσει πάλι ή Κλείσιμο για έξοδο."),
    ("Press Retry to try again, or Close to leave. Details are in {file}.", "Πάτα Ξανά για νέα προσπάθεια ή Κλείσιμο για έξοδο. Λεπτομέρειες στο {file}."),
    ("GitHub could not be reached. Check your internet connection, then try again.", "Δεν ήταν δυνατή η σύνδεση με το GitHub. Έλεγξε τη σύνδεσή σου και δοκίμασε ξανά."),
    ("The download failed ({e}). Check your internet connection, then try again.", "Η λήψη απέτυχε ({e}). Έλεγξε τη σύνδεσή σου και δοκίμασε ξανά."),
    ("Glint's checksum could not be fetched, so nothing was installed. Check your internet connection, then try again.", "Το checksum του Glint δεν κατέβηκε, οπότε δεν εγκαταστάθηκε τίποτα. Έλεγξε τη σύνδεσή σου και δοκίμασε ξανά."),
    ("Glint's download does not match its checksum, so nothing was installed. Try again.", "Η λήψη του Glint δεν ταιριάζει με το checksum της, οπότε δεν εγκαταστάθηκε τίποτα. Δοκίμασε ξανά."),
    ("This removes:", "Καταργούνται:"),
    ("Glint and its ffmpeg from {dir}", "Το Glint και το ffmpeg του από το {dir}"),
    ("the Start menu and desktop shortcuts", "οι συντομεύσεις στο μενού Έναρξη και στην επιφάνεια εργασίας"),
    ("Glint's entry under Installed apps, and its start with Windows", "η καταχώριση του Glint στις Εγκατεστημένες εφαρμογές και η εκκίνησή του με τα Windows"),
    ("the Glint folder from Microsoft Defender's exclusions (Windows asks for permission)", "ο φάκελος του Glint από τις εξαιρέσεις του Microsoft Defender (τα Windows ζητούν άδεια)"),
    ("Also remove Glint's settings, the clip list and the Blur it installed", "Κατάργηση και των ρυθμίσεων του Glint, της λίστας κλιπ και του Blur που εγκατέστησε"),
    ("Glint is running. Right-click its tray icon, choose Quit Glint, then press Remove.", "Το Glint τρέχει. Κάνε δεξί κλικ στο εικονίδιό του, διάλεξε Έξοδος από το Glint και μετά πάτα Κατάργηση."),
    ("Removed the Start menu shortcut.", "Καταργήθηκε η συντόμευση στο μενού Έναρξη."),
    ("Removed the desktop shortcut.", "Καταργήθηκε η συντόμευση στην επιφάνεια εργασίας."),
    ("Could not remove the Start menu shortcut.", "Δεν ήταν δυνατή η κατάργηση της συντόμευσης στο μενού Έναρξη."),
    ("Could not remove the desktop shortcut.", "Δεν ήταν δυνατή η κατάργηση της συντόμευσης στην επιφάνεια εργασίας."),
    ("Glint no longer starts with Windows.", "Το Glint δεν ξεκινά πλέον με τα Windows."),
    ("Removed Glint from Installed apps.", "Το Glint καταργήθηκε από τις Εγκατεστημένες εφαρμογές."),
    ("Removed the Glint folder from Microsoft Defender's exclusions.", "Ο φάκελος του Glint αφαιρέθηκε από τις εξαιρέσεις του Microsoft Defender."),
    ("Removed {dir}.", "Καταργήθηκε το {dir}."),
    ("Removed Glint's own files from {dir}. Everything else there stays, such as your clips.", "Καταργήθηκαν τα αρχεία του Glint από το {dir}. Όλα τα άλλα μένουν εκεί, όπως τα κλιπ σου."),
    ("Could not remove all of {dir} ({e}).", "Δεν ήταν δυνατή η πλήρης κατάργηση του {dir} ({e})."),
    ("Glint's files in {dir} go as soon as this window closes.", "Τα αρχεία του Glint στο {dir} διαγράφονται μόλις κλείσει αυτό το παράθυρο."),
    ("Removed Glint from {dir}.", "Το Glint καταργήθηκε από το {dir}."),
    ("Could not remove {files} (is Glint still running?).", "Δεν ήταν δυνατή η κατάργηση: {files} (τρέχει ακόμα το Glint;)."),
    ("It still needs ffmpeg to record.", "Χρειάζεται ακόμα το ffmpeg για να καταγράφει."),
    ("Glint did not start", "Το Glint δεν άνοιξε"),
    ("It is installed, but Windows did not start it.", "Εγκαταστάθηκε, αλλά τα Windows δεν το άνοιξαν."),
    ("The Glint folder stays in Microsoft Defender's exclusions.", "Ο φάκελος του Glint μένει στις εξαιρέσεις του Microsoft Defender."),
    ("An antivirus program may have blocked or removed Glint's files. Glint is not signed yet, so Microsoft Defender does not know it.", "Κάποιο antivirus μπορεί να μπλόκαρε ή να διέγραψε αρχεία του Glint. Το Glint δεν έχει ακόμα ψηφιακή υπογραφή, οπότε το Microsoft Defender δεν το γνωρίζει."),
    ("Defender will not scan this folder. Windows asks for administrator permission. Removing Glint takes the exclusion away again. Other antivirus programs have their own settings.", "Το Defender δεν θα ελέγχει αυτόν τον φάκελο. Τα Windows ζητούν άδεια διαχειριστή. Η κατάργηση του Glint αφαιρεί ξανά την εξαίρεση. Τα άλλα antivirus έχουν δικές τους ρυθμίσεις."),
    ("Start Glint with Windows", "Εκκίνηση του Glint με τα Windows"),
    ("Glint can only save clips while it is running. You can change this in Settings.", "Μπορεί να αποθηκεύσει κλιπ μόνο όσο τρέχει. Το αλλάζεις στις Ρυθμίσεις."),
    ("ffmpeg could not be downloaded, so Glint cannot record yet. Start Glint and choose Install ffmpeg at the bottom of its window.", "Το ffmpeg δεν κατέβηκε, οπότε το Glint δεν μπορεί ακόμα να καταγράφει. Άνοιξε το Glint και πάτα Εγκατάσταση ffmpeg στο κάτω μέρος του παραθύρου."),
    ("ffmpeg could not be put in place, so Glint cannot record yet. An antivirus program may have blocked it. Start Glint and choose Install ffmpeg at the bottom of its window.", "Το ffmpeg δεν εγκαταστάθηκε, οπότε το Glint δεν μπορεί ακόμα να καταγράφει. Ίσως το μπλόκαρε κάποιο antivirus. Άνοιξε το Glint και πάτα Εγκατάσταση ffmpeg στο κάτω μέρος του παραθύρου."),
    ("Blur could not be downloaded. You can add it later in Glint under Settings, Components.", "Το Blur δεν κατέβηκε. Μπορείς να το προσθέσεις αργότερα στο Glint, στις Ρυθμίσεις, Στοιχεία."),
    ("This Glint release has no checksum, so nothing was installed. Try again later.", "Αυτή η έκδοση του Glint δεν έχει checksum, οπότε δεν εγκαταστάθηκε τίποτα. Δοκίμασε αργότερα."),
    ("Glint's files could not be unpacked.", "Τα αρχεία του Glint δεν αποσυμπιέστηκαν."),
    ("Setup could not make the folder {dir} ({e}). Choose another folder.", "Η εγκατάσταση δεν μπόρεσε να φτιάξει τον φάκελο {dir} ({e}). Διάλεξε άλλον φάκελο."),
    ("Setup cannot write into {dir} ({e}). Choose another folder.", "Η εγκατάσταση δεν μπορεί να γράψει στον φάκελο {dir} ({e}). Διάλεξε άλλον φάκελο."),
    ("Could not replace {file}: {e}", "Δεν ήταν δυνατή η αντικατάσταση του {file}: {e}"),
    ("Could not write {file}: {e}", "Δεν ήταν δυνατή η εγγραφή του {file}: {e}"),
    ("{file} was removed as soon as it was written.", "Το {file} διαγράφηκε μόλις γράφτηκε."),
    ("Windows did not start Glint: {e}", "Τα Windows δεν άνοιξαν το Glint: {e}"),
    ("Smart App Control or another Windows rule blocked Glint, because Glint is not signed yet. Windows has no button to allow a single app.", "Το Smart App Control ή άλλος κανόνας των Windows μπλόκαρε το Glint, γιατί δεν έχει ακόμα ψηφιακή υπογραφή. Τα Windows δεν έχουν κουμπί για να επιτρέψεις μία μόνο εφαρμογή."),
    ("The new ffmpeg could not be installed. Glint goes on with the one you have.", "Το νέο ffmpeg δεν εγκαταστάθηκε. Το Glint συνεχίζει με αυτό που έχεις."),
];
