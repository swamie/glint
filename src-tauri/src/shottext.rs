//! Reads text in a picture with the text recognition of Windows. Nothing leaves the PC.
use serde::Serialize;

#[derive(Serialize)]
pub struct Language {
    pub tag: String,
    pub name: String,
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Read {
    pub text: String,
    /// Windows has no text recognition for the language that was asked for, or none at all.
    pub missing: bool,
}

/// Opaque pixels, blue first, as Windows wants them.
fn bgra(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || rgba.len() != width as usize * height as usize * 4 {
        return Err("The picture did not arrive whole".into());
    }
    Ok(rgba.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0], 255]).collect())
}

/// Chinese and Japanese characters and their signs, which stand without spaces. Korean has spaces.
#[cfg(any(windows, test))]
fn unspaced(c: char) -> bool {
    matches!(c, '\u{2E80}'..='\u{312F}' | '\u{31A0}'..='\u{31FF}' | '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}' | '\u{FE30}'..='\u{FE4F}' | '\u{FF00}'..='\u{FF9F}' | '\u{20000}'..='\u{3FFFF}')
}

/// Windows takes every Chinese or Japanese character for a word of its own.
#[cfg(any(windows, test))]
fn joined(words: &[String]) -> String {
    let mut line = String::new();
    for word in words {
        if line.chars().next_back().zip(word.chars().next()).is_some_and(|(a, b)| !(unspaced(a) && unspaced(b))) {
            line.push(' ');
        }
        line.push_str(word);
    }
    line
}

#[cfg(windows)]
mod ocr {
    use super::{bgra, joined, Language, Read};
    use windows::core::HSTRING;
    use windows::Globalization::Language as WinLanguage;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    struct Com(bool);
    impl Com {
        fn start() -> Self {
            Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() }
            }
        }
    }

    pub fn languages() -> windows::core::Result<Vec<Language>> {
        let _com = Com::start();
        OcrEngine::AvailableRecognizerLanguages()?.into_iter().map(|l| Ok(Language { tag: l.LanguageTag()?.to_string(), name: l.DisplayName()?.to_string() })).collect()
    }

    pub fn read(width: u32, height: u32, rgba: &[u8], lang: &str) -> Result<Read, String> {
        let _com = Com::start();
        let engine = if lang.is_empty() { OcrEngine::TryCreateFromUserProfileLanguages() } else { WinLanguage::CreateLanguage(&HSTRING::from(lang)).and_then(|l| OcrEngine::TryCreateFromLanguage(&l)) };
        // Windows answers with nothing, which arrives here as an error.
        let Ok(engine) = engine else { return Ok(Read { missing: true, ..Read::default() }) };
        let pixels = bgra(width, height, rgba)?;
        let run = || -> windows::core::Result<Read> {
            let writer = DataWriter::new()?;
            writer.WriteBytes(&pixels)?;
            let bitmap = SoftwareBitmap::CreateCopyFromBuffer(&writer.DetachBuffer()?, BitmapPixelFormat::Bgra8, width as i32, height as i32)?;
            let lines = engine.RecognizeAsync(&bitmap)?.get()?.Lines()?;
            let text = lines.into_iter().map(|l| l.Words()?.into_iter().map(|w| w.Text().map(|t| t.to_string())).collect::<windows::core::Result<Vec<_>>>().map(|w| joined(&w))).collect::<windows::core::Result<Vec<_>>>()?;
            Ok(Read { text: text.join("\n"), missing: false })
        };
        run().map_err(|e| format!("The text could not be read: {}", e.message()))
    }

    pub fn most() -> u32 {
        OcrEngine::MaxImageDimension().unwrap_or(2600)
    }
}

pub fn languages() -> Vec<Language> {
    #[cfg(windows)]
    return ocr::languages().unwrap_or_default();
    #[cfg(not(windows))]
    Vec::new()
}

pub fn read(width: u32, height: u32, rgba: &[u8], lang: &str) -> Result<Read, String> {
    #[cfg(windows)]
    {
        if width.max(height) > ocr::most() {
            return Err("That part is too large to read. Select a smaller one".into());
        }
        ocr::read(width, height, rgba, lang)
    }
    #[cfg(not(windows))]
    {
        let _ = lang;
        bgra(width, height, rgba).map(|_| Read { missing: true, ..Read::default() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chinese_and_japanese_are_read_without_spaces() {
        for (words, line) in [
            ("今 日 は 、 晴 れ", "今日は、晴れ"),
            ("レ ベ ル 5 を ク リ ア", "レベル 5 をクリア"),
            ("你 好 ， Player_One ！", "你好， Player_One ！"),
            ("안녕 하세요 여러분", "안녕 하세요 여러분"),
            ("Nice shot, mate", "Nice shot, mate"),
            ("", ""),
        ] {
            assert_eq!(joined(&words.split(' ').map(String::from).collect::<Vec<_>>()), line);
        }
    }

    #[test]
    fn pixels_arrive_whole_and_opaque() {
        assert_eq!(bgra(1, 2, &[1, 2, 3, 4, 5, 6, 7, 8]).unwrap(), [3, 2, 1, 255, 7, 6, 5, 255]);
        assert!(bgra(2, 2, &[0; 12]).is_err() && bgra(0, 0, &[]).is_err());
    }
}
