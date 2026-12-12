use super::{
    child,
    data::{Language, Run},
    theme::{INK, MUTED, PANEL},
    win32::*,
};
use std::sync::OnceLock;

const ES_MULTILINE: u32 = 0x0004;
const ES_AUTOVSCROLL: u32 = 0x0040;
const ES_READONLY: u32 = 0x0800;
const EDIT_STYLES: u32 = WS_TABSTOP | WS_VSCROLL | ES_MULTILINE | ES_AUTOVSCROLL | ES_READONLY;
const WM_SETREDRAW: u32 = 0x000B;
const WM_GETDLGCODE: u32 = 0x0087;
const WM_CHAR: u32 = 0x0102;
const EM_SETSEL: u32 = 0x00B1;
const EM_SCROLLCARET: u32 = 0x00B7;
const EM_SETMARGINS: u32 = 0x00D3;
const EM_EXSETSEL: u32 = 0x0437;
const EM_SETBKGNDCOLOR: u32 = 0x0443;
const EM_SETCHARFORMAT: u32 = 0x0444;
const EM_GETTEXTMODE: u32 = 0x045A;
const SCF_SELECTION: usize = 1;
const SCF_ALL: usize = 4;
const CFM_COLOR: u32 = 0x4000_0000;
const CFM_BOLD: u32 = 1;
const DLGC_WANTTAB: LResult = 2;
const DLGC_WANTALLKEYS: LResult = 4;
const VK_TAB: usize = 9;
const VK_CONTROL: i32 = 0x11;
const VK_A: usize = 0x41;

#[repr(C)]
struct CharacterFormat {
    size: u32,
    mask: u32,
    effects: u32,
    height: i32,
    offset: i32,
    color: u32,
    character_set: u8,
    pitch: u8,
    face: [u16; 32],
}

impl CharacterFormat {
    fn new(color: u32, bold: bool) -> Self {
        Self {
            size: std::mem::size_of::<Self>() as u32,
            mask: CFM_COLOR | CFM_BOLD,
            effects: u32::from(bold),
            height: 0,
            offset: 0,
            color,
            character_set: 0,
            pitch: 0,
            face: [0; 32],
        }
    }
}

type EditSubclass = unsafe extern "system" fn(Handle, u32, usize, isize, usize, usize) -> LResult;

#[link(name = "comctl32")]
extern "system" {
    fn SetWindowSubclass(window: Handle, subclass: EditSubclass, id: usize, data: usize) -> i32;
    fn RemoveWindowSubclass(window: Handle, subclass: EditSubclass, id: usize) -> i32;
    fn DefSubclassProc(window: Handle, message: u32, wparam: usize, lparam: isize) -> LResult;
}

#[link(name = "user32")]
extern "system" {
    fn IsWindowVisible(window: Handle) -> i32;
    fn GetKeyState(key: i32) -> i16;
}

static RICH_EDIT_AVAILABLE: OnceLock<bool> = OnceLock::new();

pub(super) fn create(parent: Handle, id: u16, dark: bool) -> Handle {
    let mut window = 0;
    if *RICH_EDIT_AVAILABLE.get_or_init(|| system_library("Msftedit.dll").is_ok()) {
        window = child(parent, "RICHEDIT50W", "", EDIT_STYLES, 0, id);
    }
    if window == 0 {
        window = child(parent, "EDIT", "", EDIT_STYLES, 0, id);
    }
    if window != 0 {
        set_background(window, dark);
        unsafe { SetWindowSubclass(window, edit_proc, 1, 0) };
    }
    window
}

unsafe extern "system" fn edit_proc(
    window: Handle,
    message: u32,
    wparam: usize,
    lparam: isize,
    id: usize,
    _data: usize,
) -> LResult {
    match message {
        WM_GETDLGCODE if wparam == VK_TAB => {
            return DefSubclassProc(window, message, wparam, lparam)
                & !(DLGC_WANTTAB | DLGC_WANTALLKEYS);
        }
        WM_KEYDOWN if wparam == VK_A && GetKeyState(VK_CONTROL) < 0 => {
            msg(window, EM_SETSEL, 0, -1);
            return 0;
        }
        WM_CHAR if wparam == 1 => return 0,
        WM_NCDESTROY => {
            RemoveWindowSubclass(window, edit_proc, id);
        }
        _ => {}
    }
    DefSubclassProc(window, message, wparam, lparam)
}

fn set_background(window: Handle, dark: bool) {
    msg(window, EM_SETBKGNDCOLOR, usize::from(!dark), PANEL as isize);
}

pub(super) fn update(window: Handle, run: Option<&Run>, lang: Language, dark: bool) {
    let rich = msg(window, EM_GETTEXTMODE, 0, 0) != 0;
    let newline = if rich { "\r" } else { "\r\n" };
    let separator = "   ·   ";
    let mut content = String::new();
    let mut labels = Vec::new();
    let mut position = 0;
    if let Some(run) = run {
        for (label, value) in run.facts(lang) {
            if !content.is_empty() {
                content.push_str(newline);
                position += newline.len() as i32;
            }
            content.push_str(label);
            content.push_str(separator);
            content.push_str(&value);
            let end = position + label.encode_utf16().count() as i32;
            labels.push([position, end]);
            position =
                end + separator.encode_utf16().count() as i32 + value.encode_utf16().count() as i32;
        }
    }
    let visible = unsafe { IsWindowVisible(window) != 0 };
    if visible {
        msg(window, WM_SETREDRAW, 0, 0);
    }
    title(window, &content);
    let margin = scale(5, dpi(window)) as isize;
    msg(window, EM_SETMARGINS, 3, margin | (margin << 16));
    if rich {
        set_background(window, dark);
        let system_text = unsafe { GetSysColor(8) };
        let value = CharacterFormat::new(if dark { INK } else { system_text }, false);
        let label = CharacterFormat::new(if dark { MUTED } else { system_text }, true);
        msg(window, EM_SETCHARFORMAT, SCF_ALL, address(&value));
        for range in labels {
            msg(window, EM_EXSETSEL, 0, address(&range));
            msg(window, EM_SETCHARFORMAT, SCF_SELECTION, address(&label));
        }
    }
    msg(window, EM_SETSEL, 0, 0);
    msg(window, EM_SCROLLCARET, 0, 0);
    if visible {
        msg(window, WM_SETREDRAW, 1, 0);
        unsafe { RedrawWindow(window, std::ptr::null(), 0, 0x0405) };
    }
}
