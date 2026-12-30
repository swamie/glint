//! Glint's own way to the streaming platforms: one encoded picture and sound, one connection for each platform.
pub mod feeder;
pub mod hub;
pub mod media;
pub mod rate;
pub mod retry;
pub mod rtmp;
pub mod site;
pub mod sound;
pub mod ts;
pub mod ways;

#[cfg(test)]
pub mod server;
#[cfg(test)]
mod tests;
