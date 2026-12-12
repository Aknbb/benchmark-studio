//! Run-scoped Windows controls. All Win32 calls happen on the runner thread.
use super::{cancelled, event, Cli};

use serde_json::json;
use std::{
    fs,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

const CONTINUOUS: u32 = 0x8000_0000;
const SYSTEM_AND_DISPLAY: u32 = 0x0000_0003;
const WM_HOTKEY: u32 = 0x0312;
const HOTKEY_ID: i32 = 0x4231;

#[link(name = "kernel32")]
extern "system" {
    fn SetThreadExecutionState(flags: u32) -> u32;
}

#[link(name = "wtsapi32", kind = "raw-dylib")]
extern "system" {
    fn WTSQuerySessionInformationW(
        server: usize,
        session: u32,
        class: u32,
        buffer: *mut *mut SessionInfo,
        size: *mut u32,
    ) -> i32;
    fn WTSFreeMemory(buffer: *mut SessionInfo);
}

#[link(name = "user32")]
extern "system" {
    fn RegisterHotKey(window: isize, id: i32, modifiers: u32, key: u32) -> i32;
    fn UnregisterHotKey(window: isize, id: i32) -> i32;
    fn PeekMessageW(msg: *mut Message, window: isize, min: u32, max: u32, remove: u32) -> i32;
}

// WTSINFOEXW begins with a DWORD and an 8-byte-aligned union. Only read
// the documented Level 1 prefix. The full allocation belongs to WTS.
#[repr(C, align(8))]
struct Level1 {
    session_id: u32,
    connection: i32,
    flags: i32,
}
#[repr(C)]
struct SessionInfo {
    level: u32,
    data: Level1,
}
#[repr(C)]
#[derive(Default)]
struct Message {
    hwnd: isize,
    message: u32,
    wparam: usize,
    lparam: isize,
    time: u32,
    x: i32,
    y: i32,
    private: u32,
}

fn locked() -> Option<bool> {
    let mut data = std::ptr::null_mut();
    let mut bytes = 0;
    // WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTSSessionInfoEx.
    unsafe {
        if WTSQuerySessionInformationW(0, u32::MAX, 25, &mut data, &mut bytes) == 0
            || data.is_null()
        {
            return None;
        }
        let state = if bytes as usize >= std::mem::size_of::<SessionInfo>() && (*data).level == 1 {
            match (*data).data.flags {
                0 => Some(true),
                1 => Some((*data).data.connection != 0), // WTSActive
                _ => None,
            }
        } else {
            None
        };
        WTSFreeMemory(data);
        state
    }
}

fn require_display(enabled: bool) -> bool {
    // No changes to the power plan, user lock policy or explicit sleep.
    unsafe {
        SetThreadExecutionState(CONTINUOUS | if enabled { SYSTEM_AND_DISPLAY } else { 0 }) != 0
    }
}

pub(super) struct PowerGuard(bool);
impl PowerGuard {
    pub(super) fn new(cli: &Cli) -> Self {
        let enabled = cli.mode == "bench";
        if enabled && !require_display(true) {
            event(cli, json!({"type":"controlWarning","reason":"power"}));
        }
        Self(enabled)
    }
}
impl Drop for PowerGuard {
    fn drop(&mut self) {
        if self.0 {
            require_display(false);
        }
    }
}

#[derive(Default)]
struct State {
    manual: bool,
    locked: bool,
    interrupted: bool,
}
impl State {
    fn observe(&mut self, manual: bool, locked: Option<bool>, active: bool) {
        self.manual = manual;
        if let Some(value) = locked {
            self.locked = value;
        }
        // A brief lock still invalidates the attempt, even if cleanup
        // takes longer than the lock itself.
        self.interrupted |= active && self.locked;
    }
    fn waiting(&self) -> bool {
        self.manual || self.locked
    }
}

pub(super) struct Controls {
    enabled: bool,
    pause: Option<PathBuf>,
    hotkey: bool,
    state: State,
    checked: Option<Instant>,
    warned: bool,
}
impl Controls {
    pub(super) fn new(cli: &Cli) -> Self {
        let enabled = cli.mode == "bench";
        let pause = cli
            .signal
            .as_ref()
            .filter(|s| enabled && cli.ui_events && s.with_extension("controls").is_file())
            .map(|s| s.with_extension("pause"));
        // MOD_NOREPEAT | MOD_CONTROL | MOD_ALT. The mapping is removed at exit.
        let hotkey =
            pause.is_some() && unsafe { RegisterHotKey(0, HOTKEY_ID, 0x4003, b'P' as u32) != 0 };
        if enabled {
            event(cli, json!({"type":"controls","hotkey":hotkey}));
        }
        Self {
            enabled,
            pause,
            hotkey,
            state: State::default(),
            checked: None,
            warned: false,
        }
    }

    fn poll(&mut self, cli: &Cli, active: bool) {
        if !self.enabled {
            return;
        }
        if let Some(path) = &self.pause {
            let mut msg = Message::default();
            while self.hotkey && unsafe { PeekMessageW(&mut msg, -1, WM_HOTKEY, WM_HOTKEY, 1) != 0 }
            {
                if msg.wparam == HOTKEY_ID as usize {
                    let changed = if path.is_file() {
                        fs::remove_file(path)
                    } else {
                        fs::write(path, b"")
                    };
                    if changed.is_err() {
                        event(cli, json!({"type":"controlWarning","reason":"shortcut"}));
                    }
                }
            }
        }
        let manual = self.pause.as_ref().is_some_and(|p| p.is_file());
        let lock = locked();
        if lock.is_none() && !self.warned {
            self.warned = true;
            event(cli, json!({"type":"controlWarning","reason":"lock"}));
        }
        if manual != self.state.manual {
            event(cli, json!({"type":"pauseRequest","manual":manual}));
        }
        self.state.observe(manual, lock, active);
        self.checked = Some(Instant::now());
    }

    // Do not interrupt a measurement for a manual request. A lock, on the
    // other hand, makes the window unusable and the entire attempt invalid.
    pub(super) fn abort_attempt(&mut self, cli: &Cli, force: bool) -> bool {
        if force
            || self
                .checked
                .is_none_or(|t| t.elapsed() >= Duration::from_millis(100))
        {
            self.poll(cli, true);
        }
        self.state.interrupted || cancelled(cli)
    }

    pub(super) fn ready(&mut self, cli: &Cli, number: usize) -> bool {
        if !self.enabled {
            return !cancelled(cli);
        }
        self.poll(cli, false);
        let retry = std::mem::take(&mut self.state.interrupted);
        let mut last = None;
        while self.state.waiting() {
            if cancelled(cli) {
                return false;
            }
            let state = (self.state.manual, self.state.locked);
            if last != Some(state) {
                if last.is_none() {
                    require_display(false);
                }
                event(
                    cli,
                    json!({"type":"paused","number":number,"manual":state.0,"locked":state.1,"retry":retry}),
                );
                last = Some(state);
            }
            thread::sleep(Duration::from_millis(120));
            self.poll(cli, false);
        }
        if cancelled(cli) {
            return false;
        }
        if last.is_some() {
            if !require_display(true) {
                event(cli, json!({"type":"controlWarning","reason":"power"}));
            }
            event(cli, json!({"type":"resumed","number":number}));
        }
        true
    }
    pub(super) fn interrupted(&self) -> bool {
        self.state.interrupted
    }
}
impl Drop for Controls {
    fn drop(&mut self) {
        if self.hotkey {
            unsafe {
                UnregisterHotKey(0, HOTKEY_ID);
            }
        }
    }
}

pub(super) fn discard_requested(cli: &Cli) -> bool {
    cli.ui_events
        && cli.mode == "bench"
        && cancelled(cli)
        && cli.signal.as_ref().is_some_and(|p| {
            p.with_extension("controls").is_file() && p.with_extension("discard").is_file()
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manual_pause_does_not_interrupt_the_active_attempt() {
        let mut state = State::default();
        state.observe(true, Some(false), true);
        assert!(state.waiting() && !state.interrupted);
        state.observe(false, Some(false), false);
        assert!(!state.waiting());
    }
    #[test]
    fn unlock_never_clears_manual_pause_or_salvages_interrupted_measurement() {
        let mut state = State::default();
        state.observe(true, Some(true), true);
        state.observe(true, None, false);
        assert!(state.locked);
        state.observe(true, Some(false), false);
        assert!(state.waiting() && state.interrupted);
        state.observe(false, Some(false), false);
        assert!(!state.waiting() && state.interrupted);
    }
    #[test]
    fn lock_between_steps_only_blocks_the_next_launch() {
        let mut state = State::default();
        state.observe(false, Some(true), false);
        assert!(state.waiting() && !state.interrupted);
        state.observe(false, Some(false), false);
        assert!(!state.waiting() && !state.interrupted);
    }
    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn windows_session_and_power_request() {
        let state = locked();
        assert_eq!(state, Some(false));
        let applied = require_display(true);
        let released = require_display(false);
        assert!(applied && released);
    }
}
