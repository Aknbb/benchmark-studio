#[path = "local_results_archives.rs"]
pub(crate) mod archives;
#[path = "local_results_data.rs"]
pub(crate) mod data;
#[path = "local_results_facts.rs"]
mod facts;
#[path = "local_results_load.rs"]
pub(crate) mod load;
#[path = "local_results_theme.rs"]
mod theme;
#[path = "local_results_view.rs"]
mod view;
#[path = "local_results_win32.rs"]
mod win32;

use self::{
    data::{GpuModel, Inventory, Language, Run, Sort},
    win32::*,
};
use crate::Result;
use std::{
    cell::RefCell,
    collections::BTreeSet,
    fs, io,
    path::Path,
    ptr::null,
    rc::Rc,
    sync::mpsc::{self, Receiver, Sender},
};

const CLASS: &str = "BenchmarkStudioLocalResults";
const IMAGE_CLASS: &str = "BenchmarkStudioLocalCapture";
const TIMER: usize = 1;
const LANG: u16 = 120;
const CLEAR: u16 = 121;
const PREVIEW: u16 = 122;
const LIST: u16 = 123;
const DETAILS: u16 = 124;
const LATEST: u16 = 125;
const FILTER_FIRST: u16 = 140;
const CHOICE_COUNT: usize = 5;
const FILTER_COUNT: usize = CHOICE_COUNT - 1;
const GPU_FILTER: usize = 3;
const GPU_COLUMN: usize = 4;
const CB_ADDSTRING: u32 = 0x143;
const CB_GETCURSEL: u32 = 0x147;
const CB_RESETCONTENT: u32 = 0x14b;
const CB_SETCURSEL: u32 = 0x14e;
const CB_SELECTION_CHANGED: usize = 1;
const WM_SETREDRAW: u32 = 11;
const LV_SELECTED: u32 = 2;
const LV_FOCUSED: u32 = 1;

const SORTS: [(Sort, &str, &str); 8] = [
    (Sort::Newest, "Newest first", "En yeni önce"),
    (Sort::Oldest, "Oldest first", "En eski önce"),
    (Sort::Metric(0, true), "Highest FPS", "En yüksek FPS"),
    (Sort::Metric(0, false), "Lowest FPS", "En düşük FPS"),
    (Sort::Metric(1, true), "Highest CPU", "En yüksek CPU"),
    (Sort::Metric(1, false), "Lowest CPU", "En düşük CPU"),
    (Sort::Metric(2, true), "Highest RAM", "En yüksek RAM"),
    (Sort::Metric(2, false), "Lowest RAM", "En düşük RAM"),
];

const COLUMNS: [(&str, &str); 8] = [
    ("Scenario", "Senaryo"),
    ("FPS", "FPS"),
    ("CPU", "CPU"),
    ("RAM", "RAM"),
    ("GPU", "GPU"),
    ("Target", "Hedef"),
    ("Computer", "Bilgisayar"),
    ("Recorded", "Kayıt zamanı"),
];

#[derive(Default)]
struct Controls {
    brand: Handle,
    offline: Handle,
    title: Handle,
    subtitle: Handle,
    inventory: Handle,
    empty_title: Handle,
    empty_help: Handle,
    run_label: Handle,
    run_meta: Handle,
    latest: Handle,
    metric_labels: [Handle; 3],
    metric_values: [Handle; 3],
    metric_sources: [Handle; 3],
    diagnostic_title: Handle,
    diagnostic_text: Handle,
    labels: [Handle; CHOICE_COUNT],
    filters: [Handle; CHOICE_COUNT],
    language: Handle,
    clear: Handle,
    history: Handle,
    list: Handle,
    selection: Handle,
    preview: Handle,
    capture_label: Handle,
    caption: Handle,
    details_label: Handle,
    details: Handle,
}

impl Controls {
    fn new(window: Handle, dark: bool) -> Self {
        let label = |id, style| child(window, "STATIC", "", style, 0, id);
        let heading = |id| label(id, 0x4000);
        let button_style = if dark { theme::BUTTON_STYLE } else { 0 };
        let button = |id| child(window, "BUTTON", "", WS_TABSTOP | button_style, 0, id);
        let brand = heading(view::BRAND);
        let offline = heading(view::OFFLINE);
        let language = button(LANG);
        let clear = button(CLEAR);
        let latest = button(LATEST);
        let combo_style = if dark { theme::COMBO_STYLE } else { 3 };
        let mut labels = [0; CHOICE_COUNT];
        let filters = std::array::from_fn(|index| {
            labels[index] = heading(view::FILTER_LABEL + index as u16);
            child(
                window,
                "COMBOBOX",
                "",
                WS_TABSTOP | WS_VSCROLL | combo_style,
                0,
                FILTER_FIRST + index as u16,
            )
        });
        if dark {
            theme::style_button(language, theme::MASTHEAD);
            theme::style_button(clear, theme::PANEL);
            theme::style_button(latest, theme::PANEL);
            for filter in filters {
                theme::style_combo(filter, theme::PANEL);
            }
        }
        Self {
            brand,
            offline,
            title: heading(view::TITLE),
            subtitle: heading(view::SUBTITLE),
            inventory: label(view::COUNT, 2),
            empty_title: label(view::EMPTY_TITLE, 1),
            empty_help: label(view::EMPTY_HELP, 1),
            run_label: heading(view::RUN_LABEL),
            run_meta: label(view::META, 0x4002),
            latest,
            metric_labels: std::array::from_fn(|i| heading(view::METRIC_LABEL + i as u16)),
            metric_values: std::array::from_fn(|i| heading(view::VALUE + i as u16)),
            metric_sources: std::array::from_fn(|i| heading(view::SOURCE + i as u16)),
            diagnostic_title: heading(view::DIAGNOSTIC_TITLE),
            diagnostic_text: label(view::DIAGNOSTIC_TEXT, 0x0080),
            labels,
            filters,
            language,
            clear,
            history: heading(view::HISTORY),
            list: child(
                window,
                "SysListView32",
                "",
                0x000d | WS_TABSTOP | WS_VSCROLL,
                0,
                LIST,
            ),
            selection: heading(view::SELECTION),
            preview: child(window, "BUTTON", "", WS_TABSTOP | 0xb, 0, PREVIEW),
            capture_label: heading(view::CAPTURE),
            caption: label(view::CAPTION, 0),
            details_label: heading(view::FACTS),
            details: facts::create(window, DETAILS, dark),
        }
    }

    fn all(&self) -> impl Iterator<Item = Handle> + '_ {
        [
            self.brand,
            self.offline,
            self.subtitle,
            self.empty_title,
            self.empty_help,
            self.run_label,
            self.run_meta,
            self.latest,
            self.diagnostic_title,
            self.diagnostic_text,
            self.capture_label,
            self.title,
            self.inventory,
            self.language,
            self.clear,
            self.history,
            self.list,
            self.selection,
            self.preview,
            self.caption,
            self.details_label,
            self.details,
        ]
        .into_iter()
        .chain(self.labels.iter().copied())
        .chain(self.filters.iter().copied())
        .chain(self.metric_labels)
        .chain(self.metric_values)
        .chain(self.metric_sources)
    }
}

fn child(parent: Handle, class: &str, text: &str, style: u32, ex_style: u32, id: u16) -> Handle {
    unsafe {
        CreateWindowExW(
            ex_style,
            wide(class).as_ptr(),
            wide(text).as_ptr(),
            WS_CHILD | WS_VISIBLE | style,
            0,
            0,
            0,
            0,
            parent,
            id as isize,
            GetModuleHandleW(null()),
            0,
        )
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
enum FilterValue {
    #[default]
    All,
    Value(String),
    Gpu(GpuModel),
}

struct Choice {
    label: String,
    value: FilterValue,
}

#[derive(Default)]
struct Filter {
    choices: Vec<Choice>,
    selected: FilterValue,
}

enum Response {
    Inventory(Inventory),
    Capture(u64, Option<Vec<u8>>),
}

type CaptureRequests = Sender<(u64, Run)>;

fn worker(root: &Path) -> io::Result<(CaptureRequests, Receiver<Response>)> {
    let root = root.to_owned();
    let (request, jobs) = mpsc::channel::<(u64, Run)>();
    let (replies, response) = mpsc::channel();
    std::thread::Builder::new()
        .name("local-result-reader".into())
        .spawn(move || {
            if replies
                .send(Response::Inventory(data::load(&root)))
                .is_err()
            {
                return;
            }
            while let Ok(mut job) = jobs.recv() {
                for newer in jobs.try_iter() {
                    job = newer;
                }
                let (id, run) = job;
                if replies
                    .send(Response::Capture(id, run.capture_bytes()))
                    .is_err()
                {
                    break;
                }
            }
        })?;
    Ok((request, response))
}

struct Image {
    item: Handle,
    stream: Handle,
    width: i32,
    height: i32,
}

impl Image {
    fn from_png(bytes: &[u8]) -> Option<Self> {
        let api = images();
        let stream = unsafe { (api.memory_stream)(bytes.as_ptr(), bytes.len().try_into().ok()?) };
        if stream == 0 {
            return None;
        }
        let mut image = Self {
            item: 0,
            stream,
            width: 0,
            height: 0,
        };
        let mut width = 0;
        let mut height = 0;
        if unsafe {
            (api.load)(stream, &mut image.item) != 0
                || (api.width)(image.item, &mut width) != 0
                || (api.height)(image.item, &mut height) != 0
        } || width == 0
            || height == 0
            || u64::from(width) * u64::from(height) > 33_554_432
        {
            return None;
        }
        image.width = width as i32;
        image.height = height as i32;
        Some(image)
    }

    fn draw(&self, dc: Handle, area: Rect) {
        if area.width() <= 0 || area.height() <= 0 {
            return;
        }
        let ratio = (f64::from(area.width()) / f64::from(self.width))
            .min(f64::from(area.height()) / f64::from(self.height));
        let width = ((f64::from(self.width) * ratio) as i32).max(1);
        let height = ((f64::from(self.height) * ratio) as i32).max(1);
        let x = area.left + (area.width() - width) / 2;
        let y = area.top + (area.height() - height) / 2;
        let mut graphics = 0;
        let api = images();
        unsafe {
            if (api.from_dc)(dc, &mut graphics) == 0 {
                (api.interpolation)(graphics, 7);
                (api.draw)(graphics, self.item, x, y, width, height);
                (api.delete_graphics)(graphics);
            }
        }
    }
}

impl Drop for Image {
    fn drop(&mut self) {
        unsafe {
            if self.item != 0 {
                (images().dispose)(self.item);
            }
            type Release = unsafe extern "system" fn(Handle) -> u32;
            let table = *(self.stream as *const *const Handle);
            let release: Release = std::mem::transmute(*table.add(2));
            release(self.stream);
        }
    }
}

struct State {
    window: Handle,
    controls: Controls,
    language: Language,
    inventory: Option<Inventory>,
    jobs: CaptureRequests,
    responses: Receiver<Response>,
    capture_id: u64,
    awaiting_capture: bool,
    rows: Vec<usize>,
    filters: [Filter; FILTER_COUNT],
    requested_gpu_column_width: i32,
    diagnostic_paragraphs: i32,
    sort: Sort,
    selected: Option<usize>,
    image: Option<Rc<Image>>,
    zoom: Handle,
    fonts: view::Fonts,
    dark: bool,
    scroll: i32,
    wheel_delta: i32,
    brush: Handle,
    image_brush: Handle,
    failed: bool,
    accessibility: Option<Accessibility>,
}

impl State {
    fn filters(&mut self) {
        let lang = self.language;
        let all = || Choice {
            label: lang.get("All", "Tümü").into(),
            value: FilterValue::All,
        };
        let mut values: [BTreeSet<&str>; 3] = std::array::from_fn(|_| BTreeSet::new());
        let mut gpus = BTreeSet::new();
        for run in self.inventory.iter().flat_map(|inventory| &inventory.runs) {
            for (set, value) in values
                .iter_mut()
                .zip([&run.computer, &run.target, &run.scenario])
            {
                if !value.is_empty() {
                    set.insert(value);
                }
            }
            gpus.insert(&run.gpu);
        }
        for (filter, values) in self.filters.iter_mut().zip(values) {
            filter.choices = std::iter::once(all())
                .chain(values.into_iter().map(|name| Choice {
                    label: name.into(),
                    value: FilterValue::Value(name.into()),
                }))
                .collect();
        }
        self.filters[GPU_FILTER].choices = std::iter::once(all())
            .chain(gpus.into_iter().map(|gpu| Choice {
                label: gpu.label(lang),
                value: FilterValue::Gpu(gpu.clone()),
            }))
            .collect();
        for (filter, control) in self.filters.iter().zip(self.controls.filters) {
            let labels = filter.choices.iter().map(|item| item.label.as_str());
            combo(control, labels);
            let index = filter
                .choices
                .iter()
                .position(|choice| choice.value == filter.selected)
                .unwrap_or_default();
            msg(control, CB_SETCURSEL, index, 0);
        }
        self.size_gpu_labels();
        combo(
            self.controls.filters[4],
            SORTS.iter().map(|(_, en, tr)| lang.get(en, tr)),
        );
        self.select_sort();
    }

    fn select_sort(&self) {
        let index = SORTS
            .iter()
            .position(|entry| entry.0 == self.sort)
            .unwrap_or_default();
        msg(self.controls.filters[4], CB_SETCURSEL, index, 0);
    }

    fn select_filters(&mut self) {
        for (filter, control) in self.filters.iter_mut().zip(self.controls.filters) {
            let index = msg(control, CB_GETCURSEL, 0, 0) as usize;
            filter.selected = filter
                .choices
                .get(index)
                .map(|choice| choice.value.clone())
                .unwrap_or_default();
        }
        let index = msg(self.controls.filters[4], CB_GETCURSEL, 0, 0) as usize;
        self.sort = SORTS.get(index).map(|entry| entry.0).unwrap_or_default();
        self.list();
    }

    fn language(&mut self) {
        let lang = self.language;
        let c = &self.controls;
        title(
            self.window,
            lang.get(
                "Local results · Benchmark Studio",
                "Yerel sonuçlar · Benchmark Studio",
            ),
        );
        title(c.brand, "Benchmark Studio");
        title(c.offline, lang.get("Offline", "Çevrimdışı"));
        title(c.title, lang.get("Local results", "Yerel sonuçlar"));
        title(
            c.subtitle,
            lang.get(
                "Explore benchmark runs saved on this device.",
                "Bu cihaza kaydedilen benchmark sonuçlarını inceleyin.",
            ),
        );
        title(c.language, lang.get("Türkçe", "English"));
        title(c.clear, lang.get("Clear filters", "Filtreleri temizle"));
        title(c.latest, lang.get("Show latest", "Son koşuyu göster"));
        title(c.history, lang.get("Run history", "Koşu geçmişi"));
        title(
            c.capture_label,
            lang.get("Window capture", "Pencere görüntüsü"),
        );
        title(c.details_label, lang.get("System && run", "Sistem ve koşu"));
        for (control, (en, tr)) in c.metric_labels.into_iter().zip([
            ("Frame rate", "Kare hızı"),
            ("Average CPU", "Ortalama CPU"),
            ("Average RAM", "Ortalama RAM"),
        ]) {
            title(control, lang.get(en, tr));
        }
        for ((label, control), (en, tr)) in c.labels.iter().zip(c.filters).zip([
            ("&Computer", "&Bilgisayar"),
            ("&Target", "&Hedef"),
            ("&Scenario", "&Senaryo"),
            ("&GPU model", "&GPU modeli"),
            ("S&ort measurements", "Ölçümleri sı&ralama"),
        ]) {
            let text = lang.get(en, tr);
            title(*label, text);
            if let Some(accessibility) = &self.accessibility {
                accessibility.name(control, &text.replace('&', ""));
            }
        }
        if let Some(accessibility) = &self.accessibility {
            accessibility.name(c.list, lang.get("Run history", "Koşu geçmişi"));
            accessibility.name(
                c.details,
                lang.get("System and run details", "Sistem ve koşu ayrıntıları"),
            );
        }
        for (index, (en, tr)) in COLUMNS.iter().enumerate() {
            let text = wide(lang.get(en, tr));
            let column = ListColumn::text(&text);
            msg(c.list, LVM_FIRST + 96, index, address(&column));
        }
        self.filters();
        self.list();
    }

    fn list(&mut self) {
        let list = self.controls.list;
        let lang = self.language;
        let (column, descending) = match self.sort {
            Sort::Newest => (7, true),
            Sort::Oldest => (7, false),
            Sort::Metric(index, descending) => (index + 1, descending),
        };
        theme::list_sort(list, column, descending);
        msg(list, WM_SETREDRAW, 0, 0);
        msg(list, LVM_DELETEALLITEMS, 0, 0);
        self.rows.clear();
        let mut present = 0;
        let mut skipped = 0;
        if let Some(inventory) = &self.inventory {
            let runs = &inventory.runs;
            skipped = inventory.skipped;
            present = runs.len();
            self.rows = runs
                .iter()
                .enumerate()
                .filter(|(_, run)| self.matches(run))
                .map(|(index, _)| index)
                .collect();
            self.rows
                .sort_unstable_by(|&a, &b| self.sort.compare(&runs[a], &runs[b]));
            for (row, &index) in self.rows.iter().enumerate() {
                let run = &runs[index];
                let row = row as i32;
                let values = [
                    run.scenario.clone(),
                    run.fps_text(lang, false),
                    lang.reading(run.cpu, "%"),
                    lang.reading(run.ram, "MiB"),
                    run.gpu.label(lang),
                    run.target.clone(),
                    run.computer.clone(),
                    run.date(lang),
                ];
                for (column, text) in values.iter().enumerate() {
                    let text = wide(text);
                    let item = ListItem::text(row, column as i32, &text);
                    if column == 0 {
                        msg(list, LVM_INSERTITEMW, 0, address(&item));
                    } else {
                        msg(list, LVM_SETITEMTEXTW, row as usize, address(&item));
                    }
                }
            }
        }
        let selection = self
            .selected
            .filter(|index| self.rows.contains(index))
            .or_else(|| self.rows.first().copied());
        let selected_row = self.rows.iter().position(|index| Some(*index) == selection);
        if let Some(row) = selected_row {
            let item = ListItem::selected(LV_SELECTED | LV_FOCUSED);
            msg(list, LVM_SETITEMSTATE, row, address(&item));
        }
        msg(list, WM_SETREDRAW, 1, 0);
        unsafe { InvalidateRect(list, null(), 1) };
        let status = if self.failed {
            lang.get(
                "Local results could not be read.",
                "Yerel sonuçlar okunamadı.",
            )
            .into()
        } else if self.inventory.is_none() {
            lang.get(
                "Verifying your saved measurements…",
                "Kaydedilen ölçümler doğrulanıyor…",
            )
            .into()
        } else {
            let shown = self.rows.len();
            let count = if present == 1 {
                lang.get("verified run", "doğrulanmış koşu")
            } else {
                lang.get("verified runs", "doğrulanmış koşu")
            };
            let skipped_text = if skipped == 0 {
                String::new()
            } else {
                format!(
                    " · {skipped} {}",
                    lang.get("unreadable archives", "okunamayan arşiv")
                )
            };
            if shown == present {
                format!("{present} {count}{skipped_text}")
            } else {
                format!("{shown} / {present} {count}{skipped_text}")
            }
        };
        title(self.controls.inventory, &status);
        self.selection(selection);
        if let Some(row) = selected_row {
            msg(list, LVM_ENSUREVISIBLE, row, 0);
        }
    }

    fn matches(&self, run: &Run) -> bool {
        let values = [&run.computer, &run.target, &run.scenario];
        self.filters
            .iter()
            .enumerate()
            .all(|(index, filter)| match &filter.selected {
                FilterValue::All => true,
                FilterValue::Value(value) => values.get(index) == Some(&value),
                FilterValue::Gpu(gpu) => &run.gpu == gpu,
            })
    }

    fn selection(&mut self, index: Option<usize>) {
        if self.selected != index {
            self.selected = index;
            self.capture_id = self.capture_id.wrapping_add(1);
            self.image = None;
            self.awaiting_capture = false;
            if let Some(run) = self.run().filter(|run| run.capture) {
                self.awaiting_capture = self.jobs.send((self.capture_id, run.clone())).is_ok();
                if self.awaiting_capture {
                    unsafe { SetTimer(self.window, TIMER, 45, 0) };
                }
            }
        }
        facts::update(self.controls.details, self.run(), self.language, self.dark);
        self.selection_text();
    }

    fn run(&self) -> Option<&Run> {
        self.inventory.as_ref()?.runs.get(self.selected?)
    }

    fn selection_text(&mut self) {
        let lang = self.language;
        let c = &self.controls;
        let image_available = self.image.is_some();
        let mut diagnostic_paragraphs = 0;
        if let Some(run) = self.run() {
            title(c.selection, &run.title(lang));
            title(
                c.run_label,
                if self.selected == Some(0) {
                    lang.get("Latest run", "Son koşu")
                } else {
                    lang.get("Selected run", "Seçili koşu")
                },
            );
            let date = run.date(lang);
            title(
                c.run_meta,
                &if run.computer.is_empty() {
                    date
                } else {
                    format!("{}  ·  {date}", run.computer)
                },
            );
            let values = [
                run.fps_text(lang, true),
                lang.reading(run.cpu, "%"),
                lang.reading(run.ram, "MiB"),
            ];
            for ((index, source), value) in run.metric_sources(lang).iter().enumerate().zip(values)
            {
                title(c.metric_sources[index], source);
                title(c.metric_values[index], &value);
            }
            if let Some((label, paragraphs)) = run.diagnostics(lang) {
                diagnostic_paragraphs = paragraphs.len() as i32;
                title(c.diagnostic_title, label);
                title(c.diagnostic_text, &paragraphs.join("\r\n"));
            }
            let caption = if self.awaiting_capture {
                lang.get("Loading window capture…", "Pencere görüntüsü yükleniyor…")
                    .into()
            } else if run.capture && !image_available && !run.capture_too_large() {
                lang.get(
                    "The saved window capture could not be displayed.",
                    "Kaydedilen pencere görüntüsü gösterilemedi.",
                )
                .into()
            } else {
                run.capture_caption(lang)
            };
            title(c.caption, &caption);
            let name = lang.get("Enlarge window capture", "Pencere görüntüsünü büyüt");
            title(c.preview, &format!("{name} · {}", run.title(lang)));
        } else {
            let (empty, help) = match &self.inventory {
                _ if self.failed => (
                    lang.get("Could not read local results", "Yerel sonuçlar okunamadı"),
                    lang.get("Close this window and open Local results again to retry.", "Yeniden denemek için bu pencereyi kapatıp Yerel sonuçlar’ı tekrar açın.")),
                Some(inventory) if inventory.runs.is_empty() && inventory.skipped > 0 => (
                    lang.get("No verified results", "Doğrulanmış sonuç yok"),
                    lang.get("The saved archives could not be verified.", "Kayıtlı arşivler doğrulanamadı.")),
                Some(inventory) if inventory.runs.is_empty() => (
                    lang.get("No local results", "Yerel sonuç yok"),
                    lang.get("Run a benchmark in Benchmark Studio to save your first result here.", "İlk sonucu burada görmek için Benchmark Studio’da bir benchmark çalıştırın.")),
                Some(_) => (lang.get("No runs match these filters.", "Filtrelere uyan koşu yok."),
                    lang.get("Change or clear the filters to see saved runs.", "Kayıtlı koşuları görmek için filtreleri değiştirin veya temizleyin.")),
                None => (lang.get("Loading results…", "Sonuçlar yükleniyor…"), ""),
            };
            title(c.empty_title, empty);
            title(c.empty_help, help);
            title(c.caption, "");
        }
        self.diagnostic_paragraphs = diagnostic_paragraphs;
        unsafe {
            EnableWindow(c.preview, i32::from(image_available));
            InvalidateRect(c.preview, null(), 1);
        }
        self.layout();
    }

    fn poll(&mut self) {
        loop {
            match self.responses.try_recv() {
                Ok(Response::Inventory(inventory)) => {
                    self.inventory = Some(inventory);
                    self.filters();
                    self.list();
                }
                Ok(Response::Capture(id, bytes)) if id == self.capture_id => {
                    self.awaiting_capture = false;
                    self.image = bytes.as_deref().and_then(Image::from_png).map(Rc::new);
                    self.selection_text();
                }
                Ok(Response::Capture(_, _)) => {}
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.failed = true;
                    self.awaiting_capture = false;
                    self.list();
                    break;
                }
            }
        }
        if (self.inventory.is_some() && !self.awaiting_capture) || self.failed {
            unsafe { KillTimer(self.window, TIMER) };
        }
    }

    fn open_zoom(&mut self) {
        if let Some(image) = &self.image {
            if unsafe { IsWindow(self.zoom) } != 0 {
                return;
            }
            let info = Zoom {
                image: image.clone(),
                background: self.image_brush,
                owner: self.window,
                focus: self.controls.preview,
            };
            let zoom = Create::open(
                IMAGE_CLASS,
                self.language.get(
                    "Window capture · Benchmark Studio",
                    "Pencere görüntüsü · Benchmark Studio",
                ),
                (image.width, image.height),
                self.window,
                WS_EX_TOOLWINDOW,
            );
            if zoom == 0 {
                return;
            }
            if self.dark {
                dark_title_bar(zoom);
            }
            self.zoom = zoom;
            unsafe {
                SetWindowLongPtrW(zoom, GWLP_USERDATA, Box::into_raw(Box::new(info)) as isize);
                EnableWindow(self.window, 0);
                ShowWindow(zoom, 5);
            }
        }
    }
}

fn combo<'a>(control: Handle, values: impl Iterator<Item = &'a str>) {
    msg(control, CB_RESETCONTENT, 0, 0);
    for value in values {
        msg(control, CB_ADDSTRING, 0, wide(value).as_ptr() as isize);
    }
}

fn font(height: i32, weight: i32, dpi: u32) -> Handle {
    let font = unsafe {
        CreateFontW(
            -scale(height, dpi),
            0,
            0,
            0,
            weight,
            0,
            0,
            0,
            1,
            0,
            0,
            5,
            0,
            wide("Segoe UI").as_ptr(),
        )
    };
    if font == 0 {
        unsafe { GetStockObject(17) }
    } else {
        font
    }
}

struct Create;

impl Create {
    fn open(
        class: &str,
        name: &str,
        (width, height): (i32, i32),
        owner: Handle,
        extras: u32,
    ) -> Handle {
        let dpi = unsafe { GetDpiForSystem() }.max(96);
        let mut work = Rect::default();
        let work_area =
            unsafe { SystemParametersInfoW(0x30, 0, (&mut work as *mut Rect).cast(), 0) };
        if work_area == 0 {
            work.right = unsafe { GetSystemMetrics(0) };
            work.bottom = unsafe { GetSystemMetrics(1) };
        }
        let width = scale(width, dpi).min(work.width() * 95 / 100);
        let height = scale(height, dpi).min(work.height() * 95 / 100);
        unsafe {
            CreateWindowExW(
                extras,
                wide(class).as_ptr(),
                wide(name).as_ptr(),
                WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
                work.left + (work.width() - width) / 2,
                work.top + (work.height() - height) / 2,
                width,
                height,
                owner,
                0,
                GetModuleHandleW(null()),
                0,
            )
        }
    }
}

fn draw_background(window: Handle, brush: Handle, image: Option<&Image>) {
    let mut paint: Paint = unsafe { std::mem::zeroed() };
    let area = client(window);
    unsafe {
        let dc = BeginPaint(window, &mut paint);
        FillRect(dc, &area, brush);
        if let Some(image) = image {
            image.draw(dc, area.inset(scale(12, dpi(window))));
        }
        EndPaint(window, &paint);
    }
}

struct Zoom {
    image: Rc<Image>,
    background: Handle,
    owner: Handle,
    focus: Handle,
}

unsafe extern "system" fn zoom_proc(window: Handle, message: u32, w: usize, l: isize) -> LResult {
    let pointer = GetWindowLongPtrW(window, GWLP_USERDATA) as *mut Zoom;
    if let Some(state) = pointer.as_ref() {
        match message {
            WM_PAINT => {
                draw_background(window, state.background, Some(&state.image));
                return 0;
            }
            WM_KEYDOWN if w == 27 => {
                msg(window, WM_CLOSE, 0, 0);
                return 0;
            }
            WM_NCDESTROY => {
                SetWindowLongPtrW(window, GWLP_USERDATA, 0);
                let old = Box::from_raw(pointer);
                EnableWindow(old.owner, 1);
                SetFocus(old.focus);
            }
            _ => {}
        }
    }
    DefWindowProcW(window, message, w, l)
}

unsafe extern "system" fn window_proc(window: Handle, message: u32, w: usize, l: isize) -> LResult {
    if message == WM_CTLCOLORSTATIC {
        if let Some(brush) = view::static_color(w as isize, l) {
            return brush;
        }
    }
    if message == WM_DRAWITEM {
        if let Some(result) = theme::draw_control(l) {
            return result;
        }
    }
    let pointer = GetWindowLongPtrW(window, GWLP_USERDATA) as *const RefCell<State>;
    if let Some(cell) = pointer.as_ref() {
        if let Ok(mut state) = cell.try_borrow_mut() {
            match message {
                WM_DESTROY => {
                    if let Some(accessibility) = &state.accessibility {
                        for control in state
                            .controls
                            .filters
                            .into_iter()
                            .chain([state.controls.list, state.controls.details])
                        {
                            accessibility.clear(control);
                        }
                    }
                    PostQuitMessage(0);
                    return 0;
                }
                WM_SIZE => {
                    state.layout();
                    return 0;
                }
                0x0115 if l == 0 => {
                    state.scroll_bar(w);
                    return 0;
                }
                0x020a => {
                    state.wheel_delta += (w >> 16) as i16 as i32;
                    let steps = state.wheel_delta / 120;
                    state.wheel_delta %= 120;
                    let pos = state.scroll - 72 * steps;
                    state.scroll_to(pos);
                    return 0;
                }
                WM_GETMINMAXINFO => {
                    let sizes = &mut *(l as *mut MinMaxInfo);
                    let dpi = dpi(window);
                    sizes.min_track = Point {
                        x: scale(570, dpi),
                        y: scale(460, dpi),
                    };
                    return 0;
                }
                WM_DPICHANGED => {
                    let area = *(l as *const Rect);
                    MoveWindow(window, area.left, area.top, area.width(), area.height(), 1);
                    state.set_font();
                    state.layout();
                    return 0;
                }
                WM_PAINT => {
                    state.paint();
                    return 0;
                }
                0x0318 => {
                    // WM_PRINTCLIENT
                    state.draw_page(w as Handle);
                    return 0;
                }
                WM_TIMER if w == TIMER => {
                    state.poll();
                    return 0;
                }
                WM_COMMAND => {
                    let id = w as u16;
                    let notification = w >> 16;
                    if id >= FILTER_FIRST
                        && id < FILTER_FIRST + CHOICE_COUNT as u16
                        && notification == CB_SELECTION_CHANGED
                    {
                        state.select_filters();
                        return 0;
                    }
                    match (id, notification) {
                        (LANG, 0) => {
                            state.language = if state.language == Language::English {
                                Language::Turkish
                            } else {
                                Language::English
                            };
                            state.language();
                        }
                        (CLEAR, 0) => {
                            for filter in &mut state.filters {
                                filter.selected = FilterValue::All;
                            }
                            state.filters();
                            state.list();
                        }
                        (LATEST, 0) => {
                            if let Some(&index) = state.rows.iter().min() {
                                if let Some(row) = state.rows.iter().position(|&run| run == index) {
                                    let item = ListItem::selected(LV_SELECTED | LV_FOCUSED);
                                    msg(state.controls.list, LVM_SETITEMSTATE, row, address(&item));
                                    msg(state.controls.list, LVM_ENSUREVISIBLE, row, 0);
                                }
                                state.selection(Some(index));
                                SetFocus(state.controls.list);
                            }
                        }
                        (PREVIEW, 0) => state.open_zoom(),
                        _ => return DefWindowProcW(window, message, w, l),
                    }
                    return 0;
                }
                WM_NOTIFY if w == usize::from(LIST) => {
                    let header = &*(l as *const Notification);
                    if header.code == LVN_COLUMNCLICK || header.code == LVN_ITEMCHANGED {
                        let notification = &*(l as *const ListNotification);
                        if header.code == LVN_COLUMNCLICK {
                            match notification.subitem {
                                col @ 1..=3 => {
                                    let metric = (col - 1) as usize;
                                    state.sort = Sort::Metric(
                                        metric,
                                        state.sort != Sort::Metric(metric, true),
                                    );
                                }
                                7 => {
                                    state.sort = if state.sort == Sort::Newest {
                                        Sort::Oldest
                                    } else {
                                        Sort::Newest
                                    }
                                }
                                _ => return 0,
                            }
                            state.select_sort();
                            state.list();
                        } else if notification.changed & 8 != 0
                            && notification.new_state & LV_SELECTED != 0
                        {
                            let selected = state.rows.get(notification.item as usize).copied();
                            state.selection(selected);
                        }
                        return 0;
                    }
                }
                WM_DRAWITEM => {
                    let draw = &*(l as *const DrawItem);
                    if draw.id == u32::from(PREVIEW) {
                        FillRect(draw.dc, &draw.rect, state.image_brush);
                        if let Some(image) = &state.image {
                            image.draw(draw.dc, draw.rect.inset(scale(4, dpi(window))));
                        }
                        if draw.state & 0x10 != 0 {
                            DrawFocusRect(draw.dc, &draw.rect.inset(2));
                        }
                        return 1;
                    }
                }
                _ => {}
            }
        }
    }
    DefWindowProcW(window, message, w, l)
}

fn register(name: &str, procedure: Procedure, background: Handle, icon: Handle) -> io::Result<()> {
    let name = wide(name);
    let class = WndClass {
        size: std::mem::size_of::<WndClass>() as u32,
        style: 3,
        procedure,
        class_extra: 0,
        window_extra: 0,
        instance: unsafe { GetModuleHandleW(null()) },
        icon,
        cursor: unsafe { LoadCursorW(0, 32512 as *const u16) },
        background,
        menu: null(),
        name: name.as_ptr(),
        small_icon: icon,
    };
    if unsafe { RegisterClassExW(&class) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

struct Graphics(usize);

impl Graphics {
    fn start() -> Result<Self> {
        initialize_image_api()?;
        let mut token = 0;
        let input = GdiStartup {
            version: 1,
            callback: 0,
            suppress_background: 0,
            suppress_codecs: 1,
        };
        if unsafe { (images().start)(&mut token, &input, 0) } != 0 {
            return crate::err("Windows image drawing could not start.");
        }
        Ok(Self(token))
    }
}

impl Drop for Graphics {
    fn drop(&mut self) {
        unsafe { (images().stop)(self.0) };
    }
}

pub(crate) fn can_decode_png(bytes: &[u8]) -> Result<bool> {
    let _graphics = Graphics::start()?;
    Ok(Image::from_png(bytes).is_some_and(|image| {
        let mut pixel = 0;
        unsafe { (images().pixel)(image.item, image.width - 1, image.height - 1, &mut pixel) == 0 }
    }))
}

pub fn show(root: &Path, selected_language: Option<&str>) -> Result<()> {
    let language = match selected_language {
        Some("tr") => Language::Turkish,
        Some(_) => Language::English,
        None if fs::read_to_string(root.join("private/ui-language.txt"))
            .is_ok_and(|text| text.trim() == "tr") =>
        {
            Language::Turkish
        }
        None => Language::English,
    };
    let graphics = Graphics::start()?;
    let (jobs, responses) = worker(root)?;
    let dark = !theme::high_contrast();
    unsafe {
        SetProcessDpiAwarenessContext(-4);
        SetCurrentProcessExplicitAppUserModelID(wide("BenchmarkStudio.Desktop").as_ptr());
        InitCommonControlsEx(&[8, 1]);
    }
    let brush = unsafe { CreateSolidBrush(if dark { theme::GROUND } else { GetSysColor(15) }) };
    view::DARK.set(dark);
    let image_brush =
        unsafe { CreateSolidBrush(if dark { theme::GROUND } else { GetSysColor(5) }) };
    let icon = unsafe { LoadIconW(GetModuleHandleW(null()), 101 as *const u16) };
    register(CLASS, window_proc, brush, icon)?;
    register(IMAGE_CLASS, zoom_proc, image_brush, icon)?;
    let window = Create::open(
        CLASS,
        "Benchmark Studio",
        (1160, 805),
        0,
        WS_EX_CONTROLPARENT,
    );
    if window == 0 {
        return Err(io::Error::last_os_error().into());
    }
    let controls = Controls::new(window, dark);
    if controls.all().any(|handle| handle == 0) {
        return Err(io::Error::last_os_error().into());
    }
    let list = controls.list;
    theme::style_list(list, dark);
    if dark {
        dark_title_bar(window);
        theme::scrollbars(window, true);
        theme::scrollbars(controls.details, true);
    }
    for index in 0..COLUMNS.len() {
        let name = wide("");
        let column = ListColumn::create(&name, (1..=3).contains(&index));
        msg(list, LVM_INSERTCOLUMNW, index, address(&column));
    }
    let mut state = State {
        window,
        controls,
        language,
        inventory: None,
        jobs,
        responses,
        capture_id: 0,
        awaiting_capture: false,
        rows: Vec::new(),
        filters: std::array::from_fn(|_| Filter::default()),
        requested_gpu_column_width: 0,
        diagnostic_paragraphs: 0,
        sort: Sort::Newest,
        selected: None,
        image: None,
        zoom: 0,
        fonts: view::Fonts::default(),
        dark,
        scroll: 0,
        wheel_delta: 0,
        brush,
        image_brush,
        failed: false,
        accessibility: Accessibility::start(),
    };
    state.set_font();
    state.language();
    let state = Box::new(RefCell::new(state));
    let language_button = state.borrow().controls.language;
    unsafe {
        SetWindowLongPtrW(window, GWLP_USERDATA, std::ptr::from_ref(&*state) as isize);
        SetTimer(window, TIMER, 45, 0);
        ShowWindow(window, 5);
        SetFocus(language_button);
    }
    let mut message = Msg::default();
    loop {
        match unsafe { GetMessageW(&mut message, 0, 0, 0) } {
            0 => break,
            -1 => return Err(io::Error::last_os_error().into()),
            _ => {}
        }
        let focused = unsafe { GetFocus() };
        if (unsafe { GetActiveWindow() }) != window
            || unsafe { IsDialogMessageW(window, &mut message) } == 0
        {
            unsafe {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        if message.message == WM_KEYDOWN && focused != unsafe { GetFocus() } {
            state.borrow_mut().reveal_focus();
        }
    }
    let state = state.into_inner();
    unsafe {
        DeleteObject(brush);
        DeleteObject(image_brush);
    }
    drop(state);
    drop(graphics);
    Ok(())
}
