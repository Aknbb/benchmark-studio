use super::win32::*;
use std::{ffi::c_void, mem::size_of, ptr::null, sync::OnceLock};

const fn color(r: u8, g: u8, b: u8) -> u32 {
    r as u32 | (g as u32) << 8 | (b as u32) << 16
}

pub const GROUND: u32 = color(12, 18, 26);
pub const MASTHEAD: u32 = color(16, 26, 37);
pub const PANEL: u32 = color(20, 30, 42);
pub const EDGE: u32 = color(50, 66, 82);
pub const INK: u32 = color(237, 244, 251);
pub const MUTED: u32 = color(173, 190, 208);
pub const BLUE: u32 = color(151, 201, 255);
pub const CYAN: u32 = color(116, 224, 211);
pub const CONTROL: u32 = color(24, 38, 53);
pub const METRIC: u32 = color(16, 28, 41);
pub const CPU: u32 = color(228, 192, 137);
pub const RAM: u32 = color(199, 181, 244);

const HOVER: u32 = color(35, 56, 75);
const HOVER_EDGE: u32 = color(91, 126, 153);
const PRESSED: u32 = color(20, 35, 50);
const DISABLED: u32 = color(125, 138, 152);
const SELECTED: u32 = color(27, 61, 71);
const ROW_ALTERNATE: u32 = color(22, 34, 48);

pub const BUTTON_STYLE: u32 = 0xb; // BS_OWNERDRAW
pub const COMBO_STYLE: u32 = 3 | 0x10 | 0x200; // DROPDOWNLIST | OWNERDRAWFIXED | HASSTRINGS

const DT_CENTER: u32 = 1;
const DT_RIGHT: u32 = 2;
const DT_VCENTER: u32 = 4;
const DT_SINGLELINE: u32 = 0x20;
const DT_NOPREFIX: u32 = 0x800;
const DT_HIDEPREFIX: u32 = 0x100000;
const DT_END_ELLIPSIS: u32 = 0x8000;
const CONTROL_TEXT: u32 = DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS;

const WM_SETFOCUS: u32 = 7;
const WM_KILLFOCUS: u32 = 8;
const WM_ENABLE: u32 = 0xa;
const WM_ERASEBKGND: u32 = 0x14;
const WM_SYSCOLORCHANGE: u32 = 0x15;
const WM_SETTINGCHANGE: u32 = 0x1a;
const WM_GETFONT: u32 = 0x31;
const WM_CHAR: u32 = 0x102;
const WM_SYSKEYDOWN: u32 = 0x104;
const WM_QUERYUISTATE: u32 = 0x129;
const WM_UPDATEUISTATE: u32 = 0x128;
const WM_CTLCOLORLISTBOX: u32 = 0x134;
const WM_MOUSEMOVE: u32 = 0x200;
const WM_LBUTTONDOWN: u32 = 0x201;
const WM_LBUTTONUP: u32 = 0x202;
const WM_CAPTURECHANGED: u32 = 0x215;
const WM_MOUSELEAVE: u32 = 0x2a3;
const WM_PRINTCLIENT: u32 = 0x318;
const WM_THEMECHANGED: u32 = 0x31a;
const CB_GETCURSEL: u32 = 0x147;
const CB_GETLBTEXT: u32 = 0x148;
const CB_GETLBTEXTLEN: u32 = 0x149;
const CB_RESETCONTENT: u32 = 0x14b;
const CB_SETCURSEL: u32 = 0x14e;
const CB_SHOWDROPDOWN: u32 = 0x14f;
const CB_SETITEMHEIGHT: u32 = 0x153;
const CB_GETDROPPEDSTATE: u32 = 0x157;
const LVM_SETBKCOLOR: u32 = LVM_FIRST + 1;
const LVM_GETIMAGELIST: u32 = LVM_FIRST + 2;
const LVM_SETIMAGELIST: u32 = LVM_FIRST + 3;
const LVM_GETITEMRECT: u32 = LVM_FIRST + 14;
const LVM_GETHEADER: u32 = LVM_FIRST + 31;
const LVM_GETITEMSTATE: u32 = LVM_FIRST + 44;
const LVM_GETITEMTEXTW: u32 = LVM_FIRST + 115;
const HDM_GETITEMCOUNT: u32 = 0x1200;
const HDM_GETITEMRECT: u32 = 0x1207;
const HDM_GETITEMW: u32 = 0x120b;
const HDM_SETITEMW: u32 = 0x120c;
const HDI_TEXT: u32 = 2;
const HDI_FORMAT: u32 = 4;
const HDF_SORTDOWN: i32 = 0x200;
const HDF_SORTUP: i32 = 0x400;
const SORT_MASK: i32 = HDF_SORTUP | HDF_SORTDOWN;
const LVSIL_SMALL: usize = 1;
const NM_CUSTOMDRAW: u32 = (-12_i32) as u32;
const CDDS_PREPAINT: u32 = 1;
const CDDS_POSTPAINT: u32 = 2;
const CDDS_ITEMPREPAINT: u32 = 0x10001;
const CDRF_SKIPDEFAULT: LResult = 4;
const CDRF_NOTIFYPOSTPAINT: LResult = 0x10;
const CDRF_NOTIFYITEMDRAW: LResult = 0x20;
const ODS_SELECTED: u32 = 1;
const ODS_DISABLED: u32 = 4;
const ODS_FOCUS: u32 = 0x10;
const ODS_NOACCEL: u32 = 0x100;
const ODS_NOFOCUSRECT: u32 = 0x200;
const ODS_COMBOBOXEDIT: u32 = 0x1000;

type Subclass = unsafe extern "system" fn(Handle, u32, usize, isize, usize, usize) -> LResult;

#[link(name = "comctl32")]
extern "system" {
    fn SetWindowSubclass(window: Handle, proc: Subclass, id: usize, data: usize) -> i32;
    fn GetWindowSubclass(window: Handle, proc: Subclass, id: usize, data: *mut usize) -> i32;
    fn RemoveWindowSubclass(window: Handle, proc: Subclass, id: usize) -> i32;
    fn DefSubclassProc(window: Handle, message: u32, w: usize, l: isize) -> LResult;
    fn ImageList_Create(width: i32, height: i32, flags: u32, initial: i32, grow: i32) -> Handle;
    fn ImageList_GetIconSize(images: Handle, width: *mut i32, height: *mut i32) -> i32;
    fn ImageList_Destroy(images: Handle) -> i32;
}

#[link(name = "user32")]
extern "system" {
    fn DrawTextW(dc: Handle, text: *const u16, count: i32, rect: *mut Rect, format: u32) -> i32;
    fn GetWindowTextLengthW(window: Handle) -> i32;
    fn GetWindowTextW(window: Handle, text: *mut u16, capacity: i32) -> i32;
    fn GetComboBoxInfo(window: Handle, info: *mut ComboInfo) -> i32;
    fn GetParent(window: Handle) -> Handle;
    fn GetFocus() -> Handle;
    fn IsWindowEnabled(window: Handle) -> i32;
    fn GetCursorPos(point: *mut Point) -> i32;
    fn WindowFromPoint(point: Point) -> Handle;
    fn TrackMouseEvent(event: *mut MouseEvent) -> i32;
    fn MapWindowPoints(from: Handle, to: Handle, points: *mut Point, count: u32) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    fn SelectObject(dc: Handle, object: Handle) -> Handle;
    fn SetBkMode(dc: Handle, mode: i32) -> i32;
    fn SetDCBrushColor(dc: Handle, color: u32) -> u32;
    fn CreatePen(style: i32, width: i32, color: u32) -> Handle;
    fn RoundRect(
        dc: Handle,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        ellipse_width: i32,
        ellipse_height: i32,
    ) -> i32;
    fn Polyline(dc: Handle, points: *const Point, count: i32) -> i32;
}

#[repr(C)]
struct Contrast {
    size: u32,
    flags: u32,
    scheme: *mut u16,
}

#[repr(C)]
struct MouseEvent {
    size: u32,
    flags: u32,
    window: Handle,
    hover_time: u32,
}

#[repr(C)]
struct ComboInfo {
    size: u32,
    item: Rect,
    button: Rect,
    button_state: u32,
    combo: Handle,
    edit: Handle,
    list: Handle,
}

// Includes the native fields needed for painting beyond the preview's DrawItem.
#[repr(C)]
struct ControlDraw {
    kind: u32,
    id: u32,
    item: u32,
    action: u32,
    state: u32,
    window: Handle,
    dc: Handle,
    rect: Rect,
    data: usize,
}

#[repr(C)]
struct CustomDraw {
    notification: Notification,
    stage: u32,
    dc: Handle,
    rect: Rect,
    item: usize,
    state: u32,
    param: isize,
}

#[repr(C)]
#[derive(Default)]
struct HeaderItem {
    mask: u32,
    width: i32,
    text: *mut u16,
    image_handle: Handle,
    capacity: i32,
    format: i32,
    param: isize,
    image: i32,
    order: i32,
    kind: u32,
    filter: *mut c_void,
    state: u32,
}

#[repr(C)]
#[derive(Default)]
struct CellText {
    mask: u32,
    item: i32,
    subitem: i32,
    state: u32,
    state_mask: u32,
    text: *mut u16,
    capacity: i32,
    image: i32,
    param: isize,
    indent: i32,
    group: i32,
    columns: u32,
    column_indices: *mut u32,
    column_formats: *mut i32,
    group_index: i32,
}

pub fn high_contrast() -> bool {
    let mut settings = Contrast {
        size: size_of::<Contrast>() as u32,
        flags: 0,
        scheme: std::ptr::null_mut(),
    };
    unsafe {
        SystemParametersInfoW(
            0x42,
            settings.size,
            (&mut settings as *mut Contrast).cast(),
            0,
        ) != 0
            && settings.flags & 1 != 0
    }
}

pub fn fill(dc: Handle, rect: Rect, color: u32) {
    unsafe {
        let previous = SetDCBrushColor(dc, color);
        FillRect(dc, &rect, GetStockObject(18)); // DC_BRUSH
        SetDCBrushColor(dc, previous);
    }
}

pub fn round_rect(dc: Handle, rect: Rect, radius: i32, fill: u32, border: u32) {
    if rect.width() <= 0 || rect.height() <= 0 {
        return;
    }
    let diameter = (2 * radius).clamp(0, rect.width().min(rect.height()));
    unsafe {
        let pen = CreatePen(0, 1, border);
        if pen == 0 {
            return;
        }
        let old_color = SetDCBrushColor(dc, fill);
        let old_pen = SelectObject(dc, pen);
        let old_brush = SelectObject(dc, GetStockObject(18));
        RoundRect(
            dc,
            rect.left,
            rect.top,
            rect.right,
            rect.bottom,
            diameter,
            diameter,
        );
        SelectObject(dc, old_brush);
        SelectObject(dc, old_pen);
        SetDCBrushColor(dc, old_color);
        DeleteObject(pen);
    }
}

fn text_wide(dc: Handle, mut rect: Rect, font: Handle, ink: u32, value: &[u16], format: u32) {
    if rect.width() <= 0 || rect.height() <= 0 || value.is_empty() {
        return;
    }
    unsafe {
        let old_font = if font == 0 { 0 } else { SelectObject(dc, font) };
        let old_ink = SetTextColor(dc, ink);
        let old_mode = SetBkMode(dc, 1); // TRANSPARENT
        DrawTextW(dc, value.as_ptr(), value.len() as i32, &mut rect, format);
        SetBkMode(dc, old_mode);
        SetTextColor(dc, old_ink);
        if old_font != 0 {
            SelectObject(dc, old_font);
        }
    }
}

fn horizontal_inset(mut rect: Rect, padding: i32) -> Rect {
    rect.left += padding;
    rect.right -= padding;
    rect
}

fn arrow(dc: Handle, x: i32, y: i32, dpi: u32, color: u32, up: bool) {
    let half_width = scale(4, dpi);
    let half_height = scale(2, dpi) * if up { -1 } else { 1 };
    let points = [
        Point {
            x: x - half_width,
            y: y - half_height,
        },
        Point {
            x,
            y: y + half_height,
        },
        Point {
            x: x + half_width,
            y: y - half_height,
        },
    ];
    unsafe {
        let pen = CreatePen(0, scale(1, dpi), color);
        if pen != 0 {
            let previous = SelectObject(dc, pen);
            Polyline(dc, points.as_ptr(), points.len() as i32);
            SelectObject(dc, previous);
            DeleteObject(pen);
        }
    }
}

fn hovered(window: Handle) -> bool {
    let mut position = Point::default();
    unsafe { GetCursorPos(&mut position) != 0 && WindowFromPoint(position) == window }
}

fn track_leave(window: Handle) {
    let mut event = MouseEvent {
        size: size_of::<MouseEvent>() as u32,
        flags: 2, // TME_LEAVE
        window,
        hover_time: 0,
    };
    unsafe { TrackMouseEvent(&mut event) };
}

fn invalidate(window: Handle) {
    unsafe { InvalidateRect(window, null(), 0) };
}

pub(super) fn scrollbars(window: Handle, dark: bool) {
    if window == 0 {
        return;
    }
    type SetWindowTheme = unsafe extern "system" fn(Handle, *const u16, *const u16) -> i32;
    static SET_WINDOW_THEME: OnceLock<Option<SetWindowTheme>> = OnceLock::new();
    let Some(set_window_theme) = *SET_WINDOW_THEME.get_or_init(|| {
        let library = system_library("uxtheme.dll").ok()?;
        let function = symbol(library, c"SetWindowTheme").ok()?;
        Some(unsafe { std::mem::transmute::<*const c_void, SetWindowTheme>(function) })
    }) else {
        return;
    };
    // Windows can fall back to its standard scrollbar theme.
    if dark {
        unsafe { set_window_theme(window, wide("DarkMode_Explorer").as_ptr(), null()) };
    } else {
        unsafe { set_window_theme(window, null(), null()) };
    }
}

fn control_colors(
    window: Handle,
    disabled: bool,
    pressed: bool,
    focus: bool,
    high_contrast: bool,
) -> (u32, u32, u32) {
    if high_contrast {
        return unsafe {
            (
                GetSysColor(if pressed { 13 } else { 15 }),
                GetSysColor(18),
                GetSysColor(if disabled {
                    17
                } else if pressed {
                    14
                } else {
                    18
                }),
            )
        };
    }
    let hover = !disabled && hovered(window);
    let background = if pressed {
        PRESSED
    } else if hover {
        HOVER
    } else {
        CONTROL
    };
    let border = if focus {
        BLUE
    } else if hover {
        HOVER_EDGE
    } else {
        EDGE
    };
    (background, border, if disabled { DISABLED } else { INK })
}

pub fn style_button(window: Handle, surround: u32) {
    unsafe { SetWindowSubclass(window, button_proc, 0, surround as usize) };
}

unsafe extern "system" fn button_proc(
    window: Handle,
    message: u32,
    w: usize,
    l: isize,
    id: usize,
    _: usize,
) -> LResult {
    match message {
        WM_NCDESTROY => {
            RemoveWindowSubclass(window, button_proc, id);
        }
        WM_MOUSEMOVE => {
            track_leave(window);
            invalidate(window);
        }
        WM_MOUSELEAVE => invalidate(window),
        _ => {}
    }
    DefSubclassProc(window, message, w, l)
}

pub fn style_combo(window: Handle, surround: u32) {
    unsafe { SetWindowSubclass(window, combo_proc, 0, surround as usize) };
    combo_scrollbars(window, true);
}

fn combo_scrollbars(window: Handle, dark: bool) {
    let mut info: ComboInfo = unsafe { std::mem::zeroed() };
    info.size = size_of::<ComboInfo>() as u32;
    if unsafe { GetComboBoxInfo(window, &mut info) } != 0 {
        scrollbars(info.list, dark);
    }
}

pub fn size_combo(window: Handle, dpi: u32) {
    msg(window, CB_SETITEMHEIGHT, 0, scale(28, dpi) as isize);
    msg(
        window,
        CB_SETITEMHEIGHT,
        usize::MAX,
        scale(29, dpi) as isize,
    );
}

unsafe extern "system" fn combo_proc(
    window: Handle,
    message: u32,
    w: usize,
    l: isize,
    id: usize,
    surround: usize,
) -> LResult {
    match message {
        WM_NCDESTROY => {
            RemoveWindowSubclass(window, combo_proc, id);
        }
        WM_PAINT => {
            let mut paint: Paint = std::mem::zeroed();
            let dc = BeginPaint(window, &mut paint);
            if dc != 0 {
                draw_combo(window, dc, surround as u32);
            }
            EndPaint(window, &paint);
            return 0;
        }
        WM_PRINTCLIENT => {
            draw_combo(window, w as Handle, surround as u32);
            return 0;
        }
        WM_ERASEBKGND => return 1,
        WM_CTLCOLORLISTBOX if !high_contrast() => {
            SetBkColor(w as Handle, CONTROL);
            SetDCBrushColor(w as Handle, CONTROL);
            return GetStockObject(18);
        }
        WM_MOUSEMOVE => track_leave(window),
        _ => {}
    }
    let result = DefSubclassProc(window, message, w, l);
    match message {
        // Native focus, input, popup and selection operations can redraw the field.
        WM_MOUSEMOVE | WM_MOUSELEAVE | WM_UPDATEUISTATE | WM_SETFOCUS | WM_KILLFOCUS
        | WM_ENABLE | WM_KEYDOWN | WM_CHAR | WM_SYSKEYDOWN | WM_LBUTTONDOWN | WM_LBUTTONUP
        | WM_CAPTURECHANGED | CB_RESETCONTENT | CB_SETCURSEL | CB_SHOWDROPDOWN => {
            invalidate(window)
        }
        WM_SYSCOLORCHANGE | WM_THEMECHANGED => {
            combo_scrollbars(window, !high_contrast());
            invalidate(window);
        }
        _ => {}
    }
    result
}

fn combo_label(window: Handle, index: usize) -> Vec<u16> {
    let length = msg(window, CB_GETLBTEXTLEN, index, 0);
    if length <= 0 {
        return Vec::new();
    }
    let mut value = vec![0_u16; length as usize + 1];
    let length = msg(window, CB_GETLBTEXT, index, value.as_mut_ptr() as isize);
    value.truncate(length.max(0) as usize);
    value
}

fn draw_combo(window: Handle, dc: Handle, surround: u32) {
    let rect = client(window);
    let dpi = dpi(window);
    let pressed = msg(window, CB_GETDROPPEDSTATE, 0, 0) != 0;
    let focused = unsafe { GetFocus() == window } && msg(window, WM_QUERYUISTATE, 0, 0) & 1 == 0;
    let disabled = unsafe { IsWindowEnabled(window) == 0 };
    let high_contrast = high_contrast();
    let (background, border, ink) =
        control_colors(window, disabled, pressed, focused, high_contrast);
    fill(
        dc,
        rect,
        if high_contrast {
            unsafe { GetSysColor(15) }
        } else {
            surround
        },
    );
    round_rect(
        dc,
        rect,
        if high_contrast { 0 } else { scale(8, dpi) },
        background,
        border,
    );
    let mut label = horizontal_inset(rect, scale(11, dpi));
    label.right -= scale(16, dpi);
    let index = msg(window, CB_GETCURSEL, 0, 0);
    if index >= 0 {
        text_wide(
            dc,
            label,
            msg(window, WM_GETFONT, 0, 0),
            ink,
            &combo_label(window, index as usize),
            CONTROL_TEXT | DT_NOPREFIX,
        );
    }
    arrow(
        dc,
        rect.right - scale(14, dpi),
        rect.top + rect.height() / 2,
        dpi,
        ink,
        pressed,
    );
    if focused && high_contrast {
        unsafe { DrawFocusRect(dc, &rect.inset(scale(3, dpi))) };
    }
}

/// The caller supplies a live DRAWITEMSTRUCT from WM_DRAWITEM.
pub unsafe fn draw_control(lparam: isize) -> Option<LResult> {
    let draw = (lparam as *const ControlDraw).as_ref()?;
    let window = draw.window;
    match draw.kind {
        4 => {
            let mut surround = 0;
            if GetWindowSubclass(window, button_proc, 0, &mut surround) == 0 {
                return None;
            }
            draw_button(draw, surround as u32);
        }
        3 => {
            let mut surround = 0;
            if draw.state & ODS_COMBOBOXEDIT != 0
                && GetWindowSubclass(window, combo_proc, 0, &mut surround) != 0
            {
                // The combo subclass owns the full collapsed field and its arrow.
                invalidate(window);
            } else {
                draw_popup_item(draw);
            }
        }
        _ => return None,
    }
    Some(1)
}

fn draw_button(draw: &ControlDraw, surround: u32) {
    let window = draw.window;
    let dpi = dpi(window);
    let focused = draw.state & (ODS_FOCUS | ODS_NOFOCUSRECT) == ODS_FOCUS;
    let disabled = draw.state & ODS_DISABLED != 0;
    let pressed = draw.state & ODS_SELECTED != 0;
    let high_contrast = high_contrast();
    let (background, border, ink) =
        control_colors(window, disabled, pressed, focused, high_contrast);
    fill(
        draw.dc,
        draw.rect,
        if high_contrast {
            unsafe { GetSysColor(15) }
        } else {
            surround
        },
    );
    round_rect(
        draw.dc,
        draw.rect,
        if high_contrast { 0 } else { scale(8, dpi) },
        background,
        border,
    );
    let capacity = unsafe { GetWindowTextLengthW(window) } + 1;
    let mut label = vec![0_u16; capacity as usize];
    let length = unsafe { GetWindowTextW(window, label.as_mut_ptr(), capacity) };
    let format = if draw.state & ODS_NOACCEL != 0 {
        DT_HIDEPREFIX
    } else {
        0
    };
    text_wide(
        draw.dc,
        horizontal_inset(draw.rect, scale(9, dpi)),
        msg(window, WM_GETFONT, 0, 0),
        ink,
        &label[..length.max(0) as usize],
        CONTROL_TEXT | DT_CENTER | format,
    );
    if focused && high_contrast {
        unsafe { DrawFocusRect(draw.dc, &draw.rect.inset(scale(3, dpi))) };
    }
}

fn draw_popup_item(draw: &ControlDraw) {
    let dpi = dpi(draw.window);
    let selected = draw.state & ODS_SELECTED != 0;
    let focus = draw.state & (ODS_FOCUS | ODS_NOFOCUSRECT) == ODS_FOCUS;
    let (background, ink) = if high_contrast() {
        unsafe {
            (
                GetSysColor(if selected { 13 } else { 5 }),
                GetSysColor(if selected { 14 } else { 8 }),
            )
        }
    } else {
        (if selected { SELECTED } else { CONTROL }, INK)
    };
    fill(draw.dc, draw.rect, background);
    if draw.item != u32::MAX {
        text_wide(
            draw.dc,
            horizontal_inset(draw.rect, scale(10, dpi)),
            msg(draw.window, WM_GETFONT, 0, 0),
            ink,
            &combo_label(draw.window, draw.item as usize),
            CONTROL_TEXT | DT_NOPREFIX,
        );
    }
    if focus {
        unsafe { DrawFocusRect(draw.dc, &draw.rect.inset(scale(2, dpi))) };
    }
}

pub fn style_list(list: Handle, dark: bool) {
    msg(list, LVM_SETEXTENDEDLISTVIEWSTYLE, 0, 0x10020); // DOUBLEBUFFER | FULLROWSELECT
    msg(list, 0x2005, 5, 0); // CCM_SETVERSION
    if !dark {
        return;
    }
    list_colors(list, dark);
    unsafe {
        if SetWindowSubclass(list, list_proc, 0, 0) != 0 {
            SetWindowSubclass(GetParent(list), list_parent_proc, list as usize, 0);
        }
    }
}

fn list_colors(list: Handle, dark: bool) {
    let (background, text) = if dark {
        (PANEL, INK)
    } else {
        unsafe { (GetSysColor(5), GetSysColor(8)) }
    };
    msg(list, LVM_SETBKCOLOR, 0, background as isize);
    msg(list, LVM_SETTEXTBKCOLOR, 0, background as isize);
    msg(list, LVM_SETTEXTCOLOR, 0, text as isize);
    scrollbars(list, dark);
    invalidate(list);
}

pub fn size_list(list: Handle, dpi: u32) {
    let mut data = 0;
    if unsafe { GetWindowSubclass(list, list_proc, 0, &mut data) } == 0 {
        return;
    }
    let height = scale(28, dpi);
    let current = msg(list, LVM_GETIMAGELIST, LVSIL_SMALL, 0);
    let mut current_height = 0;
    let mut current_width = 0;
    if current != 0
        && unsafe { ImageList_GetIconSize(current, &mut current_width, &mut current_height) } != 0
        && height == current_height
    {
        return;
    }
    // The list owns the current image list. An empty image list supplies a row height
    // without adding icons to the history. Replacing it transfers the old handle back.
    let images = unsafe { ImageList_Create(1, height, 0x20, 1, 1) };
    if images != 0 {
        let old = msg(list, LVM_SETIMAGELIST, LVSIL_SMALL, images);
        if msg(list, LVM_GETIMAGELIST, LVSIL_SMALL, 0) != images {
            unsafe { ImageList_Destroy(images) };
        } else if old != 0 {
            unsafe { ImageList_Destroy(old) };
        }
    }
}

pub fn list_sort(list: Handle, column: usize, descending: bool) {
    let header = msg(list, LVM_GETHEADER, 0, 0);
    if header == 0 {
        return;
    }
    for index in 0..msg(header, HDM_GETITEMCOUNT, 0, 0).max(0) as usize {
        let mut item = HeaderItem {
            mask: HDI_FORMAT,
            ..HeaderItem::default()
        };
        if msg(
            header,
            HDM_GETITEMW,
            index,
            (&mut item as *mut HeaderItem) as isize,
        ) == 0
        {
            continue;
        }
        let sort = if index != column {
            0
        } else if descending {
            HDF_SORTDOWN
        } else {
            HDF_SORTUP
        };
        let format = item.format & !SORT_MASK | sort;
        if format != item.format {
            item.format = format;
            msg(header, HDM_SETITEMW, index, address(&item));
        }
    }
}

unsafe extern "system" fn list_proc(
    window: Handle,
    message: u32,
    w: usize,
    l: isize,
    id: usize,
    _: usize,
) -> LResult {
    match message {
        WM_NCDESTROY => {
            RemoveWindowSubclass(GetParent(window), list_parent_proc, window as usize);
            RemoveWindowSubclass(window, list_proc, id);
        }
        WM_NOTIFY => {
            if let Some(notification) = (l as *const Notification).as_ref() {
                if notification.code == NM_CUSTOMDRAW
                    && notification.sender == msg(window, LVM_GETHEADER, 0, 0)
                    && !high_contrast()
                {
                    let draw = &*(l as *const CustomDraw);
                    return draw_header(draw);
                }
            }
        }
        _ => {}
    }
    DefSubclassProc(window, message, w, l)
}

unsafe extern "system" fn list_parent_proc(
    window: Handle,
    message: u32,
    w: usize,
    l: isize,
    id: usize,
    _: usize,
) -> LResult {
    if message == WM_NOTIFY {
        if let Some(notification) = (l as *const Notification).as_ref() {
            if notification.sender == id as Handle
                && notification.code == NM_CUSTOMDRAW
                && !high_contrast()
            {
                let draw = &*(l as *const CustomDraw);
                return match draw.stage {
                    CDDS_PREPAINT => CDRF_NOTIFYITEMDRAW,
                    CDDS_ITEMPREPAINT if draw_list_row(draw) => CDRF_SKIPDEFAULT,
                    _ => 0,
                };
            }
        }
    } else if message == WM_NCDESTROY {
        RemoveWindowSubclass(window, list_parent_proc, id);
    } else if matches!(
        message,
        WM_SYSCOLORCHANGE | WM_SETTINGCHANGE | WM_THEMECHANGED
    ) && IsWindow(id as Handle) != 0
    {
        list_colors(id as Handle, !high_contrast());
    }
    DefSubclassProc(window, message, w, l)
}

fn draw_header(draw: &CustomDraw) -> LResult {
    let header = draw.notification.sender;
    if draw.stage == CDDS_PREPAINT {
        fill(draw.dc, client(header), CONTROL);
        return CDRF_NOTIFYITEMDRAW | CDRF_NOTIFYPOSTPAINT;
    }
    if draw.stage == CDDS_POSTPAINT {
        let count = msg(header, HDM_GETITEMCOUNT, 0, 0).max(0) as usize;
        let mut remainder = client(header);
        let mut bounds = Rect::default();
        for column in 0..count {
            if msg(
                header,
                HDM_GETITEMRECT,
                column,
                (&mut bounds as *mut Rect) as isize,
            ) != 0
            {
                remainder.left = remainder.left.max(bounds.right);
            }
        }
        if remainder.width() > 0 {
            fill(draw.dc, remainder, CONTROL);
            fill(
                draw.dc,
                Rect {
                    top: remainder.bottom - 1,
                    ..remainder
                },
                EDGE,
            );
        }
        return 0;
    }
    if draw.stage != CDDS_ITEMPREPAINT {
        return 0;
    }
    let mut text = [0_u16; 128];
    let mut item = HeaderItem {
        mask: HDI_TEXT | HDI_FORMAT,
        text: text.as_mut_ptr(),
        capacity: text.len() as i32,
        ..HeaderItem::default()
    };
    if msg(
        header,
        HDM_GETITEMW,
        draw.item,
        (&mut item as *mut HeaderItem) as isize,
    ) == 0
    {
        return 0;
    }
    let rect = draw.rect;
    let dpi = dpi(header);
    let sorted = item.format & SORT_MASK != 0;
    let hovered = draw.state & 0x40 != 0;
    fill(draw.dc, rect, if hovered { HOVER } else { CONTROL });
    fill(
        draw.dc,
        Rect {
            top: rect.bottom - 1,
            ..rect
        },
        EDGE,
    );
    fill(
        draw.dc,
        Rect {
            left: rect.right - 1,
            ..rect
        },
        EDGE,
    );
    let mut label = horizontal_inset(rect, scale(8, dpi));
    if sorted && rect.width() >= scale(24, dpi) {
        label.right -= scale(12, dpi);
        arrow(
            draw.dc,
            rect.right - scale(9, dpi),
            rect.top + rect.height() / 2,
            dpi,
            BLUE,
            item.format & HDF_SORTUP != 0,
        );
    }
    let length = text
        .iter()
        .position(|&character| character == 0)
        .unwrap_or(text.len());
    let alignment = match item.format & 3 {
        1 => DT_RIGHT,
        2 => DT_CENTER,
        _ => 0,
    };
    text_wide(
        draw.dc,
        label,
        msg(header, WM_GETFONT, 0, 0),
        if sorted { BLUE } else { MUTED },
        &text[..length],
        CONTROL_TEXT | DT_NOPREFIX | alignment,
    );
    CDRF_SKIPDEFAULT
}

fn draw_list_row(draw: &CustomDraw) -> bool {
    let list = draw.notification.sender;
    let header = msg(list, LVM_GETHEADER, 0, 0);
    let mut row = Rect::default();
    if header == 0
        || msg(
            list,
            LVM_GETITEMRECT,
            draw.item,
            (&mut row as *mut Rect) as isize,
        ) == 0
    {
        return false;
    }
    let width = client(list).right;
    row.left = 0;
    row.right = width;
    if row.width() <= 0 {
        return true;
    }
    let state = msg(list, LVM_GETITEMSTATE, draw.item, 3);
    let selected = state & 2 != 0;
    let focused = state & 1 != 0
        && unsafe { GetFocus() == list }
        && msg(list, WM_QUERYUISTATE, 0, 0) & 1 == 0;
    let background = if selected {
        SELECTED
    } else if draw.item.is_multiple_of(2) {
        PANEL
    } else {
        ROW_ALTERNATE
    };
    fill(draw.dc, row, background);
    let dpi = dpi(list);
    if selected {
        fill(
            draw.dc,
            Rect {
                right: row.left + scale(3, dpi),
                ..row
            },
            CYAN,
        );
    }
    let font = msg(list, WM_GETFONT, 0, 0);
    let count = msg(header, HDM_GETITEMCOUNT, 0, 0);
    let mut value = [0_u16; 512];
    for column in 0..count.max(0) as usize {
        let mut cell = Rect::default();
        if msg(
            header,
            HDM_GETITEMRECT,
            column,
            (&mut cell as *mut Rect) as isize,
        ) == 0
        {
            continue;
        }
        unsafe { MapWindowPoints(header, list, (&mut cell as *mut Rect).cast(), 2) };
        if cell.right <= 0 || cell.left >= width {
            continue;
        }
        cell.top = row.top;
        cell.bottom = row.bottom;
        let mut item = CellText {
            subitem: column as i32,
            text: value.as_mut_ptr(),
            capacity: value.len() as i32,
            ..CellText::default()
        };
        let length = msg(
            list,
            LVM_GETITEMTEXTW,
            draw.item,
            (&mut item as *mut CellText) as isize,
        );
        let (ink, align) = match column {
            0 => (INK, 0),
            1 => (CYAN, DT_RIGHT),
            2 => (CPU, DT_RIGHT),
            3 => (RAM, DT_RIGHT),
            _ => (MUTED, 0),
        };
        text_wide(
            draw.dc,
            horizontal_inset(cell, scale(8, dpi)),
            font,
            ink,
            &value[..(length.max(0) as usize).min(value.len())],
            CONTROL_TEXT | DT_NOPREFIX | align,
        );
    }
    if focused {
        unsafe { DrawFocusRect(draw.dc, &row.inset(scale(2, dpi))) };
    }
    true
}
