const NO: &str = "Music Jam is not part of the public source";
#[tauri::command]
pub async fn rtc_open(_ice: Vec<serde_json::Value>, _on_event: tauri::ipc::Channel<serde_json::Value>) -> Result<u64, String> {
    Err(NO.into())
}
#[tauri::command]
pub async fn rtc_offer(_id: u64) -> Result<String, String> {
    Err(NO.into())
}
#[tauri::command]
pub async fn rtc_answer(_id: u64, _sdp: String, _audio: bool) -> Result<String, String> {
    Err(NO.into())
}
#[tauri::command]
pub async fn rtc_remote(_id: u64, _sdp: String) -> Result<(), String> {
    Err(NO.into())
}
#[tauri::command]
pub async fn rtc_send(_id: u64, _text: String) -> Result<bool, String> {
    Err(NO.into())
}
#[tauri::command]
pub fn rtc_mute(_id: u64, _on: bool) -> Result<(), String> {
    Err(NO.into())
}
#[tauri::command]
pub fn rtc_volume(_id: u64, _volume: f32, _muted: bool) -> Result<(), String> {
    Err(NO.into())
}
#[tauri::command]
pub async fn rtc_close(_id: u64) {}
