//! Speech on stdin to text on stdout, while it is spoken. From github.com/wwbakker/pi-android-wessel.
//!
//! `whisper-stream <model>` reads 16 kHz mono sound in signed 16-bit little-endian samples, and prints
//! a JSON line whenever it has heard more: `{"done":false,"text":"…"}`, with everything said so far.
//! When stdin ends it goes over the whole recording once more, which is more accurate, and prints that
//! as its last line: `{"done":true,"text":"…"}`.

use std::io::{Read, Write};
use std::process::ExitCode;
use std::sync::mpsc::{Receiver, channel};
use std::thread;

use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState,
};

const SECOND: usize = 16_000;
/// How much new sound is worth another look. A machine that needs longer than this for one gets more
/// at the next, and does not fall behind.
const STEP: usize = SECOND;
/// Whisper hears the sound since the last cut again at each step. From here on what it heard is kept
/// as it is, and a new stretch begins.
const STRETCH: usize = 10 * SECOND;
/// Whisper gives nothing for less than a second.
const SHORTEST: usize = SECOND + SECOND / 10;

fn main() -> ExitCode {
    whisper_rs::install_logging_hooks();
    match std::env::args().nth(1).map(|model| run(&model)) {
        Some(Ok(())) => ExitCode::SUCCESS,
        Some(Err(problem)) => {
            eprintln!("{problem}");
            ExitCode::FAILURE
        }
        None => {
            eprintln!("usage: whisper-stream <model>");
            ExitCode::FAILURE
        }
    }
}

fn run(model: &str) -> Result<(), String> {
    let context = WhisperContext::new_with_params(model, WhisperContextParameters::new())
        .map_err(|error| format!("the speech model could not be loaded: {error}"))?;
    // A model for English alone knows no other language; the others hear which one it is.
    let language = if context.is_multilingual() { "auto" } else { "en" };
    let mut state = context
        .create_state()
        .map_err(|error| format!("the speech model could not be started: {error}"))?;

    let sound = listen();
    let mut all: Vec<f32> = Vec::new();
    // What was heard in the stretches before the one that starts at `cut`.
    let mut kept = String::new();
    let mut cut = 0;
    while hear(&sound, &mut all) {
        let heard = transcribe(&mut state, language, &all[cut..])?;
        print_line(&joined(&kept, &heard), false);
        if all.len() - cut >= STRETCH {
            kept = joined(&kept, &heard);
            cut = all.len();
        }
    }
    let text = transcribe(&mut state, language, &all)?;
    print_line(&text, true);
    Ok(())
}

/// The samples on stdin as they come. Read on a thread of its own, so that the sender never waits.
fn listen() -> Receiver<Vec<f32>> {
    let (sender, receiver) = channel();
    thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        let mut raw = [0u8; 8192];
        let mut odd: Vec<u8> = Vec::new();
        while let Ok(count) = stdin.read(&mut raw) {
            if count == 0 || sender.send(samples(&mut odd, &raw[..count])).is_err() {
                break;
            }
        }
    });
    receiver
}

/// The samples in `bytes`, after what a read before this one left: a read can end within a sample.
fn samples(left: &mut Vec<u8>, bytes: &[u8]) -> Vec<f32> {
    left.extend_from_slice(bytes);
    let whole = left.len() / 2 * 2;
    let read = left[..whole]
        .chunks_exact(2)
        .map(|pair| f32::from(i16::from_le_bytes([pair[0], pair[1]])) / 32768.0)
        .collect();
    left.drain(..whole);
    read
}

/// Wait for a step of new sound, and take what else is there already. False once the sound ended.
fn hear(sound: &Receiver<Vec<f32>>, all: &mut Vec<f32>) -> bool {
    let before = all.len();
    while all.len() - before < STEP {
        match sound.recv() {
            Ok(more) => all.extend(more),
            Err(_) => return false,
        }
    }
    all.extend(sound.try_iter().flatten());
    true
}

fn transcribe(state: &mut WhisperState, language: &str, sound: &[f32]) -> Result<String, String> {
    if sound.is_empty() {
        return Ok(String::new());
    }
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    let threads = thread::available_parallelism().map_or(4, |count| count.get().min(8));
    params.set_n_threads(threads as i32);
    params.set_no_context(true);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_language(Some(language));
    let mut padded = sound.to_vec();
    padded.resize(sound.len().max(SHORTEST), 0.0);
    state
        .full(params, &padded)
        .map_err(|error| format!("the speech could not be turned into text: {error}"))?;
    let text: Vec<String> = state
        .as_iter()
        .filter_map(|segment| segment.to_str_lossy().ok().map(|text| text.into_owned()))
        .collect();
    Ok(spoken(&text.join(" ")))
}

/// The words alone, on one line: whisper names what is no speech in brackets, as `[BLANK_AUDIO]` or
/// `(upbeat music)`.
fn spoken(text: &str) -> String {
    let mut words = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(['[', '(']) {
        let close = if rest[start..].starts_with('[') { ']' } else { ')' };
        // One that is never closed is a letter like any other.
        let Some(length) = rest[start..].find(close) else {
            break;
        };
        words.push_str(&rest[..start]);
        words.push(' ');
        rest = &rest[start + length + 1..];
    }
    words.push_str(rest);
    words.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn joined(before: &str, after: &str) -> String {
    [before, after]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn print_line(text: &str, done: bool) {
    let line = serde_json::json!({ "text": text, "done": done });
    let mut out = std::io::stdout().lock();
    // Nobody reading any more is the end of it, which the closed stdin says too.
    let _ = writeln!(out, "{line}").and_then(|()| out.flush());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sample_split_over_two_reads_is_whole() {
        let mut left = Vec::new();
        assert_eq!(samples(&mut left, &[0x00, 0x40, 0x00]), vec![0.5]);
        assert_eq!(samples(&mut left, &[0xc0]), vec![-0.5]);
        assert!(left.is_empty());
    }

    #[test]
    fn what_came_while_it_was_busy_is_heard_at_once() {
        let (sender, sound) = channel();
        let mut all = Vec::new();
        for _ in 0..3 {
            sender.send(vec![0.0; STEP]).unwrap();
        }
        assert!(hear(&sound, &mut all));
        assert_eq!(all.len(), 3 * STEP);
        sender.send(vec![0.0; 10]).unwrap();
        drop(sender);
        // The rest is less than a step: the last look takes it.
        assert!(!hear(&sound, &mut all));
        assert_eq!(all.len(), 3 * STEP + 10);
    }

    #[test]
    fn what_is_no_speech_is_left_out_and_what_is_said_about_it_is_not() {
        assert_eq!(spoken(" [BLANK_AUDIO]\n (upbeat music) "), "");
        assert_eq!(spoken(" Turn the music\n down. [ Silence ]"), "Turn the music down.");
        assert_eq!(spoken("a smile :)"), "a smile :)");
        assert_eq!(spoken("one ( two [noise] three"), "one ( two [noise] three");
    }

    #[test]
    fn stretches_are_joined_without_loose_spaces() {
        assert_eq!(joined("", "one"), "one");
        assert_eq!(joined("one", ""), "one");
        assert_eq!(joined("one", "two"), "one two");
    }
}
