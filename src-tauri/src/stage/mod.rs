//! The live preview drawn on the graphics card, below a see-through page.
pub mod capture;
pub mod draw;
pub mod run;

use serde::{Deserialize, Serialize};
use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;

/// Screen pixels, from the top left corner of the window's client area. `turn` in degrees, clockwise.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
pub struct Quad {
    pub x: f32,
    pub y: f32,
    pub w: u32,
    pub h: u32,
    pub turn: f32,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Blur {
    pub quad: Quad,
    pub sigma: f32,
}

/// `crop`: left, top, right, bottom as parts of the screen, 0 to 1. `colour`: rows for red, green and blue of
/// red, green, blue, alpha and a constant, over values from 0 to 1.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Stage {
    pub quad: Quad,
    /// The stage's own box: a picture larger than the canvas ends there, and not on the other stage.
    #[serde(default)]
    pub clip: Option<Quad>,
    pub crop: [f32; 4],
    pub flip: [bool; 2],
    pub colour: [[f32; 5]; 3],
    pub blurs: Vec<Blur>,
    pub seen: bool,
}

/// What the page wants shown. Only the newest `seq` counts. One or two stages.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Scene {
    pub seq: u64,
    pub monitor: String,
    pub fps: u32,
    pub stages: Vec<Stage>,
}

#[derive(Debug, PartialEq)]
pub enum Got {
    New,
    Same,
    /// The source ended (another resolution, a full-screen switch): open it again now.
    Reopen,
    /// This way of capturing cannot work here.
    OtherMethod(windows::core::HRESULT),
    DeviceGone,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Turn {
    #[default]
    None,
    Quarter,
    Half,
    ThreeQuarters,
}

/// Our own copy of the screen: always the last picture, the pointer already in it, BGRA with 8 bits.
pub struct Screen {
    pub tex: ID3D11Texture2D,
    pub w: u32,
    pub h: u32,
    pub turned: Turn,
    pub taken_at: i64,
}

/// Asked when a picture is due. It never waits.
pub trait Source {
    fn newest(&mut self) -> Got;
    fn screen(&self) -> Option<&Screen>;
    fn say(&self) -> String;
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Counts {
    pub due: u64,
    pub captured: u64,
    pub drawn: u64,
    pub same: u64,
    pub late: u64,
    pub longest_ms: f32,
}

/// What Rust tells the page.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Tell {
    /// The picture of this scene is below the page: the page may open its hole.
    Shown { seq: u64 },
    /// The native way ended. The page closes its hole and goes on with the old way.
    Lost { why: String },
}
