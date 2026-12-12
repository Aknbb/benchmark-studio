use super::{font, theme, win32::*, FilterValue, GpuModel, State, DETAILS, GPU_COLUMN, GPU_FILTER};
use std::{cell::Cell, ptr::null};

// Static control IDs also select their surface and text colors in WM_CTLCOLORSTATIC.
pub const BRAND: u16 = 180;
pub const OFFLINE: u16 = 181;
pub const TITLE: u16 = 182;
pub const SUBTITLE: u16 = 183;
pub const COUNT: u16 = 184;
pub const EMPTY_TITLE: u16 = 185;
pub const EMPTY_HELP: u16 = 186;
pub const RUN_LABEL: u16 = 187;
pub const META: u16 = 188;
pub const SELECTION: u16 = 189;
pub const HISTORY: u16 = 190;
pub const FACTS: u16 = 191;
pub const CAPTURE: u16 = 192;
pub const CAPTION: u16 = 193;
pub const DIAGNOSTIC_TITLE: u16 = 194;
pub const DIAGNOSTIC_TEXT: u16 = 195;
pub const FILTER_LABEL: u16 = 200;
pub const METRIC_LABEL: u16 = 210;
pub const VALUE: u16 = 220;
pub const SOURCE: u16 = 230;

const CB_SETDROPPEDWIDTH: u32 = 0x160;
const LVM_GETSTRINGWIDTHW: u32 = LVM_FIRST + 87;

const PILL: u32 = 0x343024;
const MARK: u32 = 0x403b17;
thread_local! { pub static DARK: Cell<bool> = const { Cell::new(false) }; }

pub fn static_color(dc: Handle, control: Handle) -> Option<Handle> {
    if !DARK.get() {
        return None;
    }
    let id = unsafe { GetWindowLongPtrW(control, -12) } as u16;
    let (ink, surface) = match id {
        BRAND => (theme::INK, theme::MASTHEAD),
        OFFLINE => (theme::CYAN, PILL),
        TITLE => (theme::INK, theme::GROUND),
        COUNT | SUBTITLE => (theme::MUTED, theme::GROUND),
        RUN_LABEL => (theme::CYAN, theme::PANEL),
        VALUE..=222 => (
            [theme::CYAN, theme::CPU, theme::RAM][usize::from(id - VALUE)],
            theme::METRIC,
        ),
        SOURCE..=232 => (theme::MUTED, theme::METRIC),
        METRIC_LABEL..=212 => (theme::INK, theme::METRIC),
        DIAGNOSTIC_TITLE => (theme::CPU, theme::PANEL),
        DIAGNOSTIC_TEXT => (theme::INK, theme::PANEL),
        EMPTY_HELP | CAPTION | META | FILTER_LABEL..=204 => (theme::MUTED, theme::PANEL),
        EMPTY_TITLE | SELECTION | HISTORY | FACTS | CAPTURE | DETAILS => (theme::INK, theme::PANEL),
        _ => return None,
    };
    unsafe {
        SetTextColor(dc, ink);
        SetBkColor(dc, surface);
        SetDCBrushColor(dc, surface);
        Some(GetStockObject(18)) // DC_BRUSH
    }
}

#[derive(Default)]
pub struct Fonts {
    body: Handle,
    small: Handle,
    label: Handle,
    section: Handle,
    reading: Handle,
    title: Handle,
}

impl Drop for Fonts {
    fn drop(&mut self) {
        for handle in [
            self.body,
            self.small,
            self.label,
            self.section,
            self.reading,
            self.title,
        ] {
            if handle != 0 {
                unsafe { DeleteObject(handle) };
            }
        }
    }
}

fn area(x: i32, y: i32, width: i32, height: i32) -> Rect {
    Rect {
        left: x,
        top: y,
        right: x + width,
        bottom: y + height,
    }
}

fn logical(px: i32, dpi: u32) -> i32 {
    (px * 96 + dpi as i32 / 2) / dpi as i32
}

// Page geometry is shared by child HWND placement, background drawing and scrolling.
// All measurements here are in device-independent pixels.
struct Page {
    width: i32,
    x: i32,
    content: i32,
    first: i32,
    stacked_count: bool,
    columns: i32,
    hero: Rect,
    diagnostic: Rect,
    facts: Rect,
    capture: Rect,
    capture_caption_height: i32,
    history: Rect,
    empty: Rect,
    table_y: i32,
    bottom: i32,
}

impl Page {
    fn new(
        width: i32,
        height: i32,
        has_runs: bool,
        selected: bool,
        diagnostic_paragraphs: i32,
        capture_frame_note: bool,
    ) -> Self {
        let content = (width - if width < 820 { 40 } else { 72 }).clamp(1, 1300);
        let x = (width - content) / 2;
        let stacked_count = content < 750;
        let first = if stacked_count { 176 } else { 151 };
        let columns = if content < 870 { 3 } else { 6 };
        let mut y = first;
        let mut hero = Rect::default();
        let mut diagnostic = Rect::default();
        let mut facts = Rect::default();
        let mut capture = Rect::default();
        let mut history = Rect::default();
        let mut empty = Rect::default();
        let mut table_y = 0;
        let capture_extra = if capture_frame_note { 25 } else { 0 };
        if selected {
            hero = area(x, y, content, 160);
            y = hero.bottom + 12;
            if diagnostic_paragraphs > 0 {
                let paragraph_height = if content >= 960 { 28 } else { 42 };
                diagnostic = area(x, y, content, 42 + paragraph_height * diagnostic_paragraphs);
                y = diagnostic.bottom + 12;
            }
            let h = ((height - 420) / 2).clamp(160, 246);
            if content >= 685 {
                let w = (content - 12) * 54 / 100;
                facts = area(x, y, w, h);
                capture = area(facts.right + 12, y, content - w - 12, h + capture_extra);
            } else {
                facts = area(x, y, content, 182);
                capture = area(x, facts.bottom + 12, content, 180 + capture_extra);
            }
            y = capture.bottom + 14;
        }
        if has_runs {
            let filters_height = if columns == 6 { 58 } else { 118 };
            table_y = y + 48 + filters_height + 9;
            let table_height = if selected {
                (height - table_y - 36).max(104)
            } else {
                138
            };
            history = area(x, y, content, table_y - y + table_height + 12);
            if !selected {
                empty = area(x + 14, table_y, content - 28, table_height);
            }
            y = history.bottom;
        } else {
            empty = area(x, first, content, (height - first - 38).clamp(260, 412));
            y = empty.bottom;
        }
        Self {
            width,
            x,
            content,
            first,
            stacked_count,
            columns,
            hero,
            diagnostic,
            facts,
            capture,
            capture_caption_height: 42 + capture_extra,
            history,
            empty,
            table_y,
            bottom: y + 24,
        }
    }

    fn card(&self, index: i32) -> Rect {
        let inner = self.hero.inset(16);
        let total = inner.width() + 10;
        let left = inner.left + total * index / 3;
        let right = inner.left + total * (index + 1) / 3 - 10;
        area(left, self.hero.top + 62, right - left, 84)
    }
}

#[repr(C)]
#[derive(Default)]
struct ScrollInfo {
    size: u32,
    mask: u32,
    min: i32,
    max: i32,
    page: u32,
    pos: i32,
    track: i32,
}

#[link(name = "user32")]
extern "system" {
    fn SetScrollInfo(window: Handle, bar: i32, info: *const ScrollInfo, redraw: i32) -> i32;
    fn GetScrollInfo(window: Handle, bar: i32, info: *mut ScrollInfo) -> i32;
    fn IsWindowVisible(window: Handle) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreatePen(style: i32, width: i32, color: u32) -> Handle;
    fn SelectObject(dc: Handle, object: Handle) -> Handle;
    fn Polyline(dc: Handle, points: *const Point, count: i32) -> i32;
}

impl State {
    pub(super) fn set_font(&mut self) {
        let d = dpi(self.window);
        let fonts = Fonts {
            body: font(15, 400, d),
            small: font(13, 400, d),
            label: font(14, 600, d),
            section: font(19, 600, d),
            reading: font(27, 600, d),
            title: font(37, 700, d),
        };
        for control in self.controls.all() {
            let id = unsafe { GetWindowLongPtrW(control, -12) } as u16;
            let face = match id {
                TITLE => fonts.title,
                EMPTY_TITLE => fonts.reading,
                HISTORY | FACTS | CAPTURE | SELECTION => fonts.section,
                METRIC_LABEL..=212 | BRAND | RUN_LABEL | DIAGNOSTIC_TITLE => fonts.label,
                VALUE..=222 => fonts.reading,
                SOURCE..=232
                | COUNT
                | META
                | FILTER_LABEL..=204
                | CAPTION
                | OFFLINE
                | DIAGNOSTIC_TEXT => fonts.small,
                _ => fonts.body,
            };
            msg(control, WM_SETFONT, face as usize, 1);
        }
        for control in self.controls.filters {
            theme::size_combo(control, d);
        }
        theme::size_list(self.controls.list, d);
        self.fonts = fonts;
        self.size_gpu_labels();
    }

    pub(super) fn size_gpu_labels(&mut self) {
        let list = self.controls.list;
        let d = dpi(self.window);
        let label_width = self.filters[GPU_FILTER]
            .choices
            .iter()
            .filter(|choice| matches!(choice.value, FilterValue::Gpu(GpuModel::Requested(_))))
            .map(|choice| {
                let label = wide(&choice.label);
                msg(list, LVM_GETSTRINGWIDTHW, 0, label.as_ptr() as isize) as i32
            })
            .max()
            .unwrap_or_default();
        self.requested_gpu_column_width = label_width + scale(20, d);
        let dropdown_width = label_width + scale(40, d);
        msg(
            self.controls.filters[GPU_FILTER],
            CB_SETDROPPEDWIDTH,
            dropdown_width as usize,
            0,
        );
    }

    fn page(&self) -> Page {
        let window = client(self.window);
        let d = dpi(self.window);
        Page::new(
            logical(window.width(), d),
            logical(window.height(), d),
            self.inventory
                .as_ref()
                .is_some_and(|inv| !inv.runs.is_empty()),
            self.run().is_some(),
            self.diagnostic_paragraphs,
            self.image.is_some() && self.run().is_some_and(|run| run.show_capture_frame_note()),
        )
    }

    fn physical(&self, rect: Rect, d: u32) -> Rect {
        Rect {
            left: scale(rect.left, d),
            top: scale(rect.top - self.scroll, d),
            right: scale(rect.right, d),
            bottom: scale(rect.bottom - self.scroll, d),
        }
    }

    pub(super) fn layout(&mut self) {
        let d = dpi(self.window);
        // Showing a vertical scrollbar can change the available width at a breakpoint.
        for _ in 0..2 {
            let before = client(self.window);
            let height = logical(before.height(), d);
            let bottom = self.page().bottom;
            self.scroll = self.scroll.clamp(0, (bottom - height).max(0));
            let info = ScrollInfo {
                size: size_of::<ScrollInfo>() as u32,
                mask: 7,
                max: bottom - 1,
                page: height.max(1) as u32,
                pos: self.scroll,
                ..Default::default()
            };
            unsafe { SetScrollInfo(self.window, 1, &info, 1) };
            if before.width() == client(self.window).width() {
                break;
            }
        }
        let p = self.page();
        let c = &self.controls;
        let place = |handle, bounds: Rect, visible| unsafe {
            if visible {
                let r = self.physical(bounds, d);
                MoveWindow(
                    handle,
                    r.left,
                    r.top,
                    r.width().max(1),
                    r.height().max(1),
                    0,
                );
            }
            if (GetWindowLongPtrW(handle, -16) as u32 & WS_VISIBLE != 0) != visible {
                ShowWindow(handle, if visible { 8 } else { 0 });
            }
        };
        let right = p.x + p.content;
        place(c.brand, area(p.x + 40, 17, 165, 25), true);
        place(c.offline, area(right - 159, 19, 59, 18), true);
        place(c.language, area(right - 81, 11, 81, 32), true);
        place(c.title, area(p.x, 70, p.content, 48), true);
        place(
            c.subtitle,
            area(
                p.x,
                118,
                if p.stacked_count {
                    p.content
                } else {
                    p.content / 2
                },
                23,
            ),
            true,
        );
        let count_width = if p.stacked_count {
            p.content
        } else {
            p.content / 2
        };
        place(
            c.inventory,
            area(
                right - count_width,
                if p.stacked_count { 143 } else { 120 },
                count_width,
                22,
            ),
            true,
        );
        let selected = p.hero.width() > 0;
        let latest = selected && self.selected != self.rows.iter().min().copied();
        place(c.run_label, area(p.x + 17, p.first + 9, 160, 20), selected);
        let latest_space = if latest { 140 } else { 0 };
        place(
            c.run_meta,
            area(p.x + 182, p.first + 10, p.content - 200 - latest_space, 20),
            selected,
        );
        place(c.latest, area(right - 145, p.first + 11, 128, 33), latest);
        place(
            c.selection,
            area(p.x + 17, p.first + 30, p.content - 34 - latest_space, 28),
            selected,
        );
        for i in 0..3 {
            let r = p.card(i as i32);
            let left = r.left + 13;
            let w = r.width() - 26;
            place(c.metric_labels[i], area(left, r.top + 6, w, 19), selected);
            place(c.metric_values[i], area(left, r.top + 23, w, 37), selected);
            place(c.metric_sources[i], area(left, r.top + 61, w, 20), selected);
        }
        let diagnostic = p.diagnostic.inset(15);
        let diagnostic_visible = p.diagnostic.width() > 0;
        place(
            c.diagnostic_title,
            area(
                diagnostic.left,
                p.diagnostic.top + 9,
                diagnostic.width(),
                20,
            ),
            diagnostic_visible,
        );
        place(
            c.diagnostic_text,
            area(
                diagnostic.left,
                p.diagnostic.top + 32,
                diagnostic.width(),
                p.diagnostic.height() - 40,
            ),
            diagnostic_visible,
        );
        for (label, r) in [
            (c.details_label, p.facts),
            (c.capture_label, p.capture),
            (c.history, p.history),
        ] {
            place(
                label,
                area(r.left + 17, r.top + 9, r.width() - 34, 28),
                r.width() > 0,
            );
        }
        let f = p.facts.inset(13);
        place(
            c.details,
            area(f.left, p.facts.top + 46, f.width(), f.height() - 34),
            selected,
        );
        let capture = p.capture.inset(14);
        let preview = self.image.is_some();
        let image_top = p.capture.top + 47;
        let caption_y = if preview {
            p.capture.bottom - p.capture_caption_height - 3
        } else {
            image_top + (capture.height() - 77).max(0) / 2
        };
        place(
            c.preview,
            area(
                capture.left,
                image_top,
                capture.width(),
                caption_y - image_top - 6,
            ),
            selected && preview,
        );
        place(
            c.caption,
            area(
                capture.left,
                caption_y,
                capture.width(),
                if preview {
                    p.capture_caption_height
                } else {
                    45
                },
            ),
            selected,
        );
        let history = p.history.width() > 0;
        let inner = p.history.inset(15);
        for index in 0..6 {
            let col = index % p.columns;
            let row = index / p.columns;
            let left = inner.left + (inner.width() + 10) * col / p.columns;
            let right = inner.left + (inner.width() + 10) * (col + 1) / p.columns - 10;
            let y = p.history.top + 48 + row * 60;
            if index == 5 {
                place(c.clear, area(left, y + 19, right - left, 33), history);
            } else {
                let i = index as usize;
                place(c.labels[i], area(left, y, right - left, 19), history);
                place(c.filters[i], area(left, y + 19, right - left, 280), history);
            }
        }
        place(
            c.list,
            area(
                inner.left,
                p.table_y,
                inner.width(),
                p.history.bottom - p.table_y - 12,
            ),
            selected,
        );
        if selected {
            // Keep the requested GPU status readable with horizontal scrolling when needed.
            let usable = (inner.width() - 20).max(915);
            for (index, share) in [22, 7, 8, 9, 17, 9, 11, 17].iter().enumerate() {
                let mut width = scale(usable * share / 100, d);
                if index == GPU_COLUMN {
                    width = width.max(self.requested_gpu_column_width);
                }
                msg(c.list, LVM_SETCOLUMNWIDTH, index, width as isize);
            }
        }
        let empty_y = p.empty.top + p.empty.height() / 2 + if history { -31 } else { 31 };
        place(
            c.empty_title,
            area(p.empty.left + 15, empty_y, p.empty.width() - 30, 38),
            !selected,
        );
        place(
            c.empty_help,
            area(p.empty.left + 24, empty_y + 44, p.empty.width() - 48, 49),
            !selected,
        );
        unsafe { RedrawWindow(self.window, null(), 0, 0x0085) };
    }

    pub(super) fn scroll_to(&mut self, pos: i32) {
        let height = logical(client(self.window).height(), dpi(self.window));
        let next = pos.clamp(0, (self.page().bottom - height).max(0));
        if next != self.scroll {
            self.scroll = next;
            self.layout();
        }
    }

    pub(super) fn scroll_bar(&mut self, request: usize) {
        let page = logical(client(self.window).height(), dpi(self.window));
        let next = match request & 0xffff {
            0 => self.scroll - 30,
            1 => self.scroll + 30,
            2 => self.scroll - page + 48,
            3 => self.scroll + page - 48,
            4 | 5 => {
                let mut info = ScrollInfo {
                    size: size_of::<ScrollInfo>() as u32,
                    mask: 16,
                    ..Default::default()
                };
                unsafe { GetScrollInfo(self.window, 1, &mut info) };
                info.track
            }
            6 => 0,
            7 => self.page().bottom,
            _ => return,
        };
        self.scroll_to(next);
    }

    pub(super) fn reveal_focus(&mut self) {
        let focused = unsafe { GetFocus() };
        if unsafe { GetParent(focused) != self.window || IsWindowVisible(focused) == 0 } {
            return;
        }
        let mut r = Rect::default();
        unsafe {
            GetWindowRect(focused, &mut r);
            MapWindowPoints(0, self.window, (&mut r as *mut Rect).cast(), 2);
        }
        let height = client(self.window).height();
        let delta = if r.top < 0 {
            r.top - 8
        } else if r.bottom > height {
            r.bottom - height + 8
        } else {
            0
        };
        self.scroll_to(self.scroll + logical(delta, dpi(self.window)));
    }

    pub(super) fn paint(&self) {
        let mut paint: Paint = unsafe { std::mem::zeroed() };
        let dc = unsafe { BeginPaint(self.window, &mut paint) };
        self.draw_page(dc);
        unsafe { EndPaint(self.window, &paint) };
    }

    pub(super) fn draw_page(&self, dc: Handle) {
        let d = dpi(self.window);
        let p = self.page();
        unsafe { FillRect(dc, &client(self.window), self.brush) };
        let system_face = unsafe { GetSysColor(15) };
        let system_ink = unsafe { GetSysColor(18) };
        let color = |normal| if self.dark { normal } else { system_face };
        let edge = |normal| if self.dark { normal } else { system_ink };
        let fill = |r, ink| theme::fill(dc, self.physical(r, d), ink);
        let card = |r: Rect, radius, bg, border| {
            theme::round_rect(
                dc,
                self.physical(r, d),
                scale(radius, d),
                color(bg),
                edge(border),
            );
        };
        fill(area(0, 0, p.width, 54), color(theme::MASTHEAD));
        fill(area(0, 53, p.width, 1), edge(theme::EDGE));
        card(area(p.x, 11, 31, 31), 8, MARK, rgb(67, 116, 123));
        for (i, h) in [7, 12, 18].into_iter().enumerate() {
            fill(
                area(p.x + 7 + i as i32 * 6, 35 - h, 3, h),
                edge(theme::CYAN),
            );
        }
        let right = p.x + p.content;
        card(area(right - 181, 13, 91, 28), 14, PILL, rgb(57, 90, 90));
        let dot = self.physical(area(right - 170, 24, 6, 6), d);
        theme::round_rect(dc, dot, scale(3, d), edge(theme::CYAN), edge(theme::CYAN));
        if p.hero.width() > 0 {
            card(p.hero, 13, theme::PANEL, theme::EDGE);
            for (i, accent) in [theme::CYAN, theme::CPU, theme::RAM]
                .into_iter()
                .enumerate()
            {
                let r = p.card(i as i32);
                card(r, 8, theme::METRIC, rgb(53, 72, 91));
                fill(
                    area(r.left + 12, r.top, (r.width() - 24).max(0), 2),
                    edge(accent),
                );
            }
        }
        if p.diagnostic.width() > 0 {
            card(p.diagnostic, 12, theme::PANEL, theme::EDGE);
            fill(
                area(
                    p.diagnostic.left + 1,
                    p.diagnostic.top + 10,
                    2,
                    p.diagnostic.height() - 20,
                ),
                edge(theme::CPU),
            );
        }
        for r in [p.facts, p.capture, p.history] {
            if r.width() > 0 {
                card(r, 12, theme::PANEL, theme::EDGE);
                fill(
                    area(r.left + 1, r.top + 40, r.width() - 2, 1),
                    edge(theme::EDGE),
                );
            }
        }
        if p.empty.width() > 0 && p.history.width() == 0 {
            card(p.empty, 13, theme::PANEL, theme::EDGE);
            let x = p.empty.left + p.empty.width() / 2;
            let y = p.empty.top + p.empty.height() / 2 - 90;
            // Two offset report sheets with the Studio signal and three sample bars.
            card(area(x - 52, y, 125, 80), 9, theme::METRIC, rgb(54, 76, 96));
            card(
                area(x - 68, y + 10, 126, 82),
                9,
                theme::CONTROL,
                rgb(74, 102, 123),
            );
            fill(area(x - 67, y + 30, 124, 1), edge(rgb(52, 74, 93)));
            for (i, tint) in [theme::CYAN, rgb(83, 112, 126), rgb(63, 87, 105)]
                .into_iter()
                .enumerate()
            {
                fill(area(x - 57 + 7 * i as i32, y + 19, 4, 4), edge(tint));
            }
            for gy in [45, 58, 71] {
                fill(area(x - 56, y + gy, 102, 1), edge(rgb(44, 63, 81)));
            }
            let points = [
                (-55, 69),
                (-40, 61),
                (-29, 65),
                (-16, 50),
                (-3, 56),
                (12, 42),
                (24, 47),
                (42, 37),
            ]
            .map(|(dx, dy)| Point {
                x: scale(x + dx, d),
                y: scale(y + dy - self.scroll, d),
            });
            unsafe {
                let pen = CreatePen(0, scale(2, d), edge(theme::CYAN));
                let previous = SelectObject(dc, pen);
                Polyline(dc, points.as_ptr(), points.len() as i32);
                SelectObject(dc, previous);
                DeleteObject(pen);
            }
            card(area(x + 26, y + 63, 50, 36), 7, MARK, rgb(69, 112, 116));
            for (i, h) in [8, 13, 19].into_iter().enumerate() {
                fill(
                    area(x + 38 + i as i32 * 8, y + 90 - h, 5, h),
                    edge(theme::CYAN),
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Page;

    #[test]
    fn empty_inventory_and_filtered_history_have_distinct_layouts() {
        let empty = Page::new(1144, 766, false, false, 0, false);
        assert_eq!(empty.hero.height(), 0);
        assert_eq!(empty.history.height(), 0);
        assert!(empty.empty.height() >= 260);
        let filtered = Page::new(1144, 766, true, false, 0, false);
        assert_eq!(filtered.hero.height(), 0);
        assert!(filtered.empty.top >= filtered.table_y);
        assert!(filtered.empty.bottom <= filtered.history.bottom);
    }

    #[test]
    fn narrow_windows_stack_panels_and_preserve_filter_and_history_space() {
        let narrow = Page::new(540, 420, true, true, 0, false);
        assert_eq!(narrow.columns, 3);
        assert!(narrow.capture.top > narrow.facts.bottom);
        assert!(narrow.history.top > narrow.capture.bottom);
        assert!(narrow.history.bottom - narrow.table_y >= 104);
        assert!(narrow.bottom > 420);
        let desktop = Page::new(1144, 766, true, true, 0, false);
        assert_eq!(desktop.columns, 6);
        assert_eq!(desktop.facts.top, desktop.capture.top);
        assert!(desktop.capture.left > desktop.facts.right);
        assert_eq!(desktop.bottom, 766);
    }

    #[test]
    fn diagnostics_fit_between_the_metric_cards_and_capture() {
        for width in [540, 780, 1144] {
            let page = Page::new(width, 766, true, true, 4, true);
            assert!(page.diagnostic.top > page.card(0).bottom);
            assert!(page.diagnostic.bottom < page.capture.top);
            assert!(page.diagnostic.width() == page.hero.width());
        }
    }
}
