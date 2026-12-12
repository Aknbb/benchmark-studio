use std::{
    ffi::{c_void, CStr},
    io,
    os::windows::ffi::OsStrExt,
    sync::OnceLock,
};

pub type Handle = isize;
pub type LResult = isize;
pub type Procedure = unsafe extern "system" fn(Handle, u32, usize, isize) -> LResult;

pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_PAINT: u32 = 0x000f;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_GETMINMAXINFO: u32 = 0x0024;
pub const WM_DRAWITEM: u32 = 0x002b;
pub const WM_SETFONT: u32 = 0x0030;
pub const WM_NOTIFY: u32 = 0x004e;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_NCDESTROY: u32 = 0x0082;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_CTLCOLORSTATIC: u32 = 0x0138;
pub const WM_DPICHANGED: u32 = 0x02e0;
pub const GWLP_USERDATA: i32 = -21;

pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_OVERLAPPEDWINDOW: u32 = 0x00cf_0000;
pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
pub const WS_EX_CONTROLPARENT: u32 = 0x0001_0000;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;

pub const LVM_FIRST: u32 = 0x1000;
pub const LVM_DELETEALLITEMS: u32 = LVM_FIRST + 9;
pub const LVM_ENSUREVISIBLE: u32 = LVM_FIRST + 19;
pub const LVM_SETCOLUMNWIDTH: u32 = LVM_FIRST + 30;
pub const LVM_SETTEXTCOLOR: u32 = LVM_FIRST + 36;
pub const LVM_SETTEXTBKCOLOR: u32 = LVM_FIRST + 38;
pub const LVM_SETITEMSTATE: u32 = LVM_FIRST + 43;
pub const LVM_SETEXTENDEDLISTVIEWSTYLE: u32 = LVM_FIRST + 54;
pub const LVM_INSERTITEMW: u32 = LVM_FIRST + 77;
pub const LVM_INSERTCOLUMNW: u32 = LVM_FIRST + 97;
pub const LVM_SETITEMTEXTW: u32 = LVM_FIRST + 116;
pub const LVN_ITEMCHANGED: u32 = 0_u32.wrapping_sub(101);
pub const LVN_COLUMNCLICK: u32 = 0_u32.wrapping_sub(108);

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub fn width(self) -> i32 {
        self.right - self.left
    }
    pub fn height(self) -> i32 {
        self.bottom - self.top
    }
    pub fn inset(self, size: i32) -> Self {
        Self {
            left: self.left + size,
            top: self.top + size,
            right: self.right - size,
            bottom: self.bottom - size,
        }
    }
}

#[repr(C)]
pub struct MinMaxInfo {
    reserved: Point,
    max_size: Point,
    max_position: Point,
    pub min_track: Point,
    max_track: Point,
}

#[repr(C)]
pub struct WndClass {
    pub size: u32,
    pub style: u32,
    pub procedure: Procedure,
    pub class_extra: i32,
    pub window_extra: i32,
    pub instance: Handle,
    pub icon: Handle,
    pub cursor: Handle,
    pub background: Handle,
    pub menu: *const u16,
    pub name: *const u16,
    pub small_icon: Handle,
}

#[repr(C)]
#[derive(Default)]
pub struct Msg {
    pub window: Handle,
    pub message: u32,
    pub wparam: usize,
    pub lparam: isize,
    ticks: u32,
    position: Point,
    private: u32,
}

#[repr(C)]
pub struct Paint {
    pub dc: Handle,
    erase: i32,
    rect: Rect,
    restore: i32,
    increment: i32,
    reserved: [u8; 32],
}

#[repr(C)]
#[derive(Default)]
pub struct ListItem {
    pub mask: u32,
    pub item: i32,
    pub subitem: i32,
    pub state: u32,
    pub state_mask: u32,
    pub text: *const u16,
    text_capacity: i32,
    image: i32,
    param: isize,
    indent: i32,
    group: i32,
    columns: u32,
    column_indices: *const u32,
    column_formats: *const i32,
    group_index: i32,
}

impl ListItem {
    pub fn text(item: i32, subitem: i32, text: &[u16]) -> Self {
        Self {
            mask: 1,
            item,
            subitem,
            text: text.as_ptr(),
            ..Self::default()
        }
    }

    pub fn selected(state: u32) -> Self {
        Self {
            state,
            state_mask: state,
            ..Self::default()
        }
    }
}

#[repr(C)]
#[derive(Default)]
pub struct ListColumn {
    pub mask: u32,
    pub format: i32,
    pub width: i32,
    pub text: *const u16,
    text_capacity: i32,
    subitem: i32,
    image: i32,
    order: i32,
    min_width: i32,
    default_width: i32,
    ideal_width: i32,
}

impl ListColumn {
    pub fn text(text: &[u16]) -> Self {
        Self {
            mask: 4,
            text: text.as_ptr(),
            ..Self::default()
        }
    }

    pub fn create(text: &[u16], right_aligned: bool) -> Self {
        Self {
            mask: 7,
            format: i32::from(right_aligned),
            width: 90,
            ..Self::text(text)
        }
    }
}
#[repr(C)]
pub struct Notification {
    pub sender: Handle,
    pub id: usize,
    pub code: u32,
}

#[repr(C)]
pub struct ListNotification {
    pub header: Notification,
    pub item: i32,
    pub subitem: i32,
    pub new_state: u32,
    old_state: u32,
    pub changed: u32,
    action: Point,
    param: isize,
}

#[repr(C)]
pub struct DrawItem {
    kind: u32,
    pub id: u32,
    item: u32,
    action: u32,
    pub state: u32,
    window: Handle,
    pub dc: Handle,
    pub rect: Rect,
    data: usize,
}

#[repr(C)]
pub struct GdiStartup {
    pub version: u32,
    pub callback: Handle,
    pub suppress_background: i32,
    pub suppress_codecs: i32,
}

#[link(name = "kernel32")]
extern "system" {
    pub fn GetModuleHandleW(module: *const u16) -> Handle;
    fn LoadLibraryExW(filename: *const u16, file: Handle, flags: u32) -> Handle;
    fn GetProcAddress(module: Handle, name: *const std::ffi::c_char) -> *const c_void;
}

#[link(name = "user32")]
extern "system" {
    pub fn RegisterClassExW(class: *const WndClass) -> u16;
    pub fn SetProcessDpiAwarenessContext(context: Handle) -> i32;
    pub fn GetDpiForWindow(window: Handle) -> u32;
    pub fn GetDpiForSystem() -> u32;
    pub fn CreateWindowExW(
        ex_style: u32,
        class: *const u16,
        title: *const u16,
        style: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        parent: Handle,
        menu: Handle,
        instance: Handle,
        data: isize,
    ) -> Handle;
    pub fn DefWindowProcW(window: Handle, message: u32, wparam: usize, lparam: isize) -> LResult;
    pub fn SetWindowLongPtrW(window: Handle, index: i32, value: isize) -> isize;
    pub fn GetWindowLongPtrW(window: Handle, index: i32) -> isize;
    pub fn GetMessageW(msg: *mut Msg, window: Handle, min: u32, max: u32) -> i32;
    pub fn IsDialogMessageW(window: Handle, msg: *mut Msg) -> i32;
    pub fn DispatchMessageW(msg: *const Msg) -> LResult;
    pub fn TranslateMessage(msg: *const Msg) -> i32;
    pub fn SendMessageW(window: Handle, message: u32, wparam: usize, lparam: isize) -> LResult;
    pub fn PostQuitMessage(code: i32);
    pub fn SetWindowTextW(window: Handle, title: *const u16) -> i32;
    pub fn MoveWindow(window: Handle, x: i32, y: i32, width: i32, height: i32, repaint: i32)
        -> i32;
    pub fn ShowWindow(window: Handle, style: i32) -> i32;
    pub fn IsWindow(window: Handle) -> i32;
    pub fn GetActiveWindow() -> Handle;
    pub fn GetFocus() -> Handle;
    pub fn GetParent(window: Handle) -> Handle;
    pub fn GetWindowRect(window: Handle, rect: *mut Rect) -> i32;
    pub fn MapWindowPoints(from: Handle, to: Handle, points: *mut Point, count: u32) -> i32;
    pub fn SetFocus(window: Handle) -> Handle;
    pub fn EnableWindow(window: Handle, enabled: i32) -> i32;
    pub fn GetClientRect(window: Handle, rect: *mut Rect) -> i32;
    pub fn GetSystemMetrics(index: i32) -> i32;
    pub fn GetSysColor(index: i32) -> u32;
    pub fn SystemParametersInfoW(
        action: u32,
        param: u32,
        value: *mut std::ffi::c_void,
        flags: u32,
    ) -> i32;
    pub fn LoadCursorW(instance: Handle, resource: *const u16) -> Handle;
    pub fn LoadIconW(instance: Handle, resource: *const u16) -> Handle;
    pub fn SetTimer(window: Handle, event: usize, milliseconds: u32, callback: Handle) -> usize;
    pub fn KillTimer(window: Handle, event: usize) -> i32;
    pub fn InvalidateRect(window: Handle, rect: *const Rect, erase: i32) -> i32;
    pub fn RedrawWindow(window: Handle, rect: *const Rect, region: Handle, flags: u32) -> i32;
    pub fn BeginPaint(window: Handle, paint: *mut Paint) -> Handle;
    pub fn EndPaint(window: Handle, paint: *const Paint) -> i32;
    pub fn FillRect(dc: Handle, rect: *const Rect, brush: Handle) -> i32;
    pub fn DrawFocusRect(dc: Handle, rect: *const Rect) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    pub fn CreateSolidBrush(color: u32) -> Handle;
    pub fn DeleteObject(object: Handle) -> i32;
    pub fn GetStockObject(index: i32) -> Handle;
    pub fn SetTextColor(dc: Handle, color: u32) -> u32;
    pub fn SetBkColor(dc: Handle, color: u32) -> u32;
    pub fn SetDCBrushColor(dc: Handle, color: u32) -> u32;
    pub fn CreateFontW(
        height: i32,
        width: i32,
        escapement: i32,
        orientation: i32,
        weight: i32,
        italic: u32,
        underline: u32,
        strikeout: u32,
        charset: u32,
        out_precision: u32,
        clip_precision: u32,
        quality: u32,
        family: u32,
        face: *const u16,
    ) -> Handle;
}

#[link(name = "comctl32")]
extern "system" {
    pub fn InitCommonControlsEx(info: *const [u32; 2]) -> i32;
}

#[link(name = "shell32")]
extern "system" {
    pub fn SetCurrentProcessExplicitAppUserModelID(id: *const u16) -> i32;
}

pub(super) fn system_library(name: &str) -> io::Result<Handle> {
    let module = unsafe { LoadLibraryExW(wide(name).as_ptr(), 0, 0x800) };
    if module == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(module)
    }
}

pub(super) fn symbol(module: Handle, name: &CStr) -> io::Result<*const c_void> {
    let ptr = unsafe { GetProcAddress(module, name.as_ptr()) };
    if ptr.is_null() {
        Err(io::Error::last_os_error())
    } else {
        Ok(ptr)
    }
}

type DwmAttribute = unsafe extern "system" fn(Handle, u32, *const i32, u32) -> i32;
pub fn dark_title_bar(window: Handle) {
    if let Ok(pointer) =
        system_library("dwmapi.dll").and_then(|module| symbol(module, c"DwmSetWindowAttribute"))
    {
        let attribute = unsafe { std::mem::transmute::<*const c_void, DwmAttribute>(pointer) };
        unsafe { attribute(window, 20, &1, 4) };
    }
}

// Keep each exported symbol beside the ABI used both to store and to load it.
macro_rules! image_api {
    ($gdi:ident, $streams:ident; $( $field:ident: $signature:ty = $module:ident, $name:literal; )+) => {
        pub struct ImageApi { $(pub $field: $signature,)+ }

        impl ImageApi {
            fn load_exports($gdi: Handle, $streams: Handle) -> io::Result<Self> {
                Ok(Self {
                    $($field: unsafe {
                        std::mem::transmute::<*const c_void, $signature>(symbol($module, $name)?)
                    },)+
                })
            }
        }
    };
}

image_api! {
    gdi, streams;
    memory_stream: unsafe extern "system" fn(*const u8, u32) -> Handle = streams, c"SHCreateMemStream";
    start: unsafe extern "system" fn(*mut usize, *const GdiStartup, Handle) -> i32 = gdi, c"GdiplusStartup";
    stop: unsafe extern "system" fn(usize) = gdi, c"GdiplusShutdown";
    load: unsafe extern "system" fn(Handle, *mut Handle) -> i32 = gdi, c"GdipLoadImageFromStream";
    width: unsafe extern "system" fn(Handle, *mut u32) -> i32 = gdi, c"GdipGetImageWidth";
    height: unsafe extern "system" fn(Handle, *mut u32) -> i32 = gdi, c"GdipGetImageHeight";
    pixel: unsafe extern "system" fn(Handle, i32, i32, *mut u32) -> i32 = gdi, c"GdipBit\x6dapGetPixel";
    dispose: unsafe extern "system" fn(Handle) -> i32 = gdi, c"GdipDisposeImage";
    from_dc: unsafe extern "system" fn(Handle, *mut Handle) -> i32 = gdi, c"GdipCreateFromHDC";
    interpolation: unsafe extern "system" fn(Handle, i32) -> i32 = gdi, c"GdipSetInterpolationMode";
    draw: unsafe extern "system" fn(Handle, Handle, i32, i32, i32, i32) -> i32 = gdi, c"GdipDrawImageRectI";
    delete_graphics: unsafe extern "system" fn(Handle) -> i32 = gdi, c"GdipDeleteGraphics";
}

static IMAGE_API: OnceLock<ImageApi> = OnceLock::new();

pub fn initialize_image_api() -> io::Result<()> {
    if IMAGE_API.get().is_some() {
        return Ok(());
    }
    let gdi = system_library("gdiplus.dll")?;
    let streams = system_library("shlwapi.dll")?;
    let api = ImageApi::load_exports(gdi, streams)?;
    let _ = IMAGE_API.set(api);
    Ok(())
}

pub fn images() -> &'static ImageApi {
    IMAGE_API.get().expect("Initialized Windows image API")
}

pub fn wide(value: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

pub fn client(window: Handle) -> Rect {
    let mut rect = Rect::default();
    unsafe { GetClientRect(window, &mut rect) };
    rect
}

pub fn title(window: Handle, value: &str) {
    unsafe { SetWindowTextW(window, wide(value).as_ptr()) };
}

pub fn msg(window: Handle, message: u32, wparam: usize, lparam: isize) -> LResult {
    unsafe { SendMessageW(window, message, wparam, lparam) }
}

pub fn address<T>(value: &T) -> isize {
    std::ptr::from_ref(value) as isize
}

pub fn rgb(r: u8, g: u8, b: u8) -> u32 {
    u32::from(r) | (u32::from(g) << 8) | (u32::from(b) << 16)
}

pub fn dpi(window: Handle) -> u32 {
    unsafe { GetDpiForWindow(window).max(96) }
}

pub fn scale(value: i32, dpi: u32) -> i32 {
    (value * dpi as i32 + 48) / 96
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid(u32, u16, u16, [u8; 8]);

const ACCESS_CLASS: Guid = Guid(
    0xb5f8350b,
    0x0548,
    0x48b1,
    [0xa6, 0xee, 0x88, 0xbd, 0x00, 0xb4, 0xa5, 0xe7],
);
const ACCESS_INTERFACE: Guid = Guid(
    0x6e26e776,
    0x04f0,
    0x495d,
    [0x80, 0xe4, 0x33, 0x30, 0x35, 0x2e, 0x31, 0x69],
);
const UIA_NAME: Guid = Guid(
    0xc3a6921b,
    0x4a99,
    0x44f1,
    [0xbc, 0xa6, 0x61, 0x18, 0x70, 0x52, 0xc4, 0x31],
);
const MSAA_NAME: Guid = Guid(
    0x608d3df8,
    0x8128,
    0x4aa7,
    [0xa4, 0x28, 0xf5, 0x5e, 0x49, 0x26, 0x72, 0x91],
);
const OBJID_CLIENT: u32 = 0xffff_fffc;

#[repr(C)]
struct AccessVtable {
    query_interface: Handle,
    add_ref: Handle,
    release: unsafe extern "system" fn(Handle) -> u32,
    set_value: Handle,
    set_server: Handle,
    clear: Handle,
    set_window: Handle,
    set_window_text: unsafe extern "system" fn(Handle, Handle, u32, u32, Guid, *const u16) -> i32,
    set_window_server: Handle,
    clear_window: unsafe extern "system" fn(Handle, Handle, u32, u32, *const Guid, i32) -> i32,
}

#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(reserved: *const c_void, mode: u32) -> i32;
    fn CoUninitialize();
    fn CoCreateInstance(
        class: *const Guid,
        outer: Handle,
        context: u32,
        iid: *const Guid,
        instance: *mut Handle,
    ) -> i32;
}

pub struct Accessibility(Handle);

impl Accessibility {
    pub fn start() -> Option<Self> {
        if unsafe { CoInitializeEx(std::ptr::null(), 2) } < 0 {
            return None;
        }
        let mut service = 0;
        if unsafe { CoCreateInstance(&ACCESS_CLASS, 0, 1, &ACCESS_INTERFACE, &mut service) } < 0
            || service == 0
        {
            unsafe { CoUninitialize() };
            return None;
        }
        Some(Self(service))
    }

    fn table(&self) -> &AccessVtable {
        unsafe { &**(self.0 as *const *const AccessVtable) }
    }

    pub fn name(&self, control: Handle, name: &str) {
        let name = wide(name);
        for property in [UIA_NAME, MSAA_NAME] {
            unsafe {
                (self.table().set_window_text)(
                    self.0,
                    control,
                    OBJID_CLIENT,
                    0,
                    property,
                    name.as_ptr(),
                )
            };
        }
    }

    pub fn clear(&self, control: Handle) {
        let properties = [UIA_NAME, MSAA_NAME];
        unsafe {
            (self.table().clear_window)(self.0, control, OBJID_CLIENT, 0, properties.as_ptr(), 2)
        };
    }
}

impl Drop for Accessibility {
    fn drop(&mut self) {
        unsafe {
            (self.table().release)(self.0);
            CoUninitialize();
        }
    }
}
