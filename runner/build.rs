use std::{env, fs, path::PathBuf};

const ICON: &[u8] = include_bytes!("../dashboard/benchmark-studio.ico");
const GROUP_ICON_ID: u16 = 101;
const TITLE_STRING_ID: u16 = 102;
const RT_ICON: u16 = 3;
const RT_STRING: u16 = 6;
const RT_GROUP_ICON: u16 = 14;
const RT_MANIFEST: u16 = 24;
const MANIFEST: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="BenchmarkStudio.Desktop" version=""#,
    env!("CARGO_PKG_VERSION_MAJOR"),
    ".",
    env!("CARGO_PKG_VERSION_MINOR"),
    ".",
    env!("CARGO_PKG_VERSION_PATCH"),
    r#".0" processorArchitecture="amd64"/>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
</assembly>
"#,
);
const IMAGE_FILE_MACHINE_AMD64: u16 = 0x8664;
const IMAGE_REL_AMD64_ADDR32NB: u16 = 3;
const IMAGE_SYM_CLASS_STATIC: u8 = 3;

fn word(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(data[offset..offset + 2].try_into().unwrap())
}

fn dword(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap())
}

fn put_word(data: &mut Vec<u8>, value: u16) {
    data.extend(value.to_le_bytes());
}

fn put_dword(data: &mut Vec<u8>, value: u32) {
    data.extend(value.to_le_bytes());
}

fn set_dword(data: &mut [u8], offset: usize, value: u32) {
    data[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn directory(section: &mut Vec<u8>, count: u16) -> usize {
    let start = section.len();
    section.resize(start + 16, 0);
    section[start + 14..start + 16].copy_from_slice(&count.to_le_bytes());
    section.resize(start + 16 + 8 * usize::from(count), 0);
    start + 16
}

fn entry(section: &mut [u8], index: usize, name: u16, destination: usize, is_directory: bool) {
    set_dword(section, index, u32::from(name));
    set_dword(
        section,
        index + 4,
        destination as u32 | (u32::from(is_directory) << 31),
    );
}

fn icon_resources() -> Vec<(u16, Vec<u8>)> {
    assert_eq!(
        (word(ICON, 0), word(ICON, 2)),
        (0, 1),
        "Expected a Windows ICO file"
    );
    let count = word(ICON, 4);
    assert!(count > 0 && count < 32, "Invalid number of icon frames");
    let mut icons = Vec::with_capacity(usize::from(count));
    let mut group = ICON[..6].to_vec();
    for index in 0..count {
        let offset = 6 + 16 * usize::from(index);
        let size = dword(ICON, offset + 8) as usize;
        let data = dword(ICON, offset + 12) as usize;
        let id = index + 1;
        group.extend_from_slice(&ICON[offset..offset + 12]);
        put_word(&mut group, id);
        icons.push((id, ICON[data..data + size].to_vec()));
    }
    icons.push((GROUP_ICON_ID, group));
    icons
}

fn title_strings() -> Vec<u8> {
    let mut strings = Vec::new();
    for index in 0..16 {
        if index == TITLE_STRING_ID % 16 {
            let text: Vec<_> = "Benchmark Studio".encode_utf16().collect();
            put_word(&mut strings, text.len() as u16);
            for character in text {
                put_word(&mut strings, character);
            }
        } else {
            put_word(&mut strings, 0);
        }
    }
    strings
}

fn resource_section() -> (Vec<u8>, Vec<u32>) {
    let mut section = Vec::new();
    let root = directory(&mut section, 4);
    let mut icons = icon_resources();
    let group = icons.pop().unwrap();
    let resources = [
        (RT_ICON, icons),
        (RT_STRING, vec![(TITLE_STRING_ID / 16 + 1, title_strings())]),
        (RT_GROUP_ICON, vec![group]),
        (RT_MANIFEST, vec![(1, MANIFEST.as_bytes().to_vec())]),
    ];
    let mut relocations = Vec::new();
    for (index, (kind, entries)) in resources.into_iter().enumerate() {
        let by_id = directory(&mut section, entries.len() as u16);
        entry(&mut section, root + 8 * index, kind, by_id - 16, true);
        for (index, (id, data)) in entries.into_iter().enumerate() {
            let language = directory(&mut section, 1);
            entry(&mut section, by_id + 8 * index, id, language - 16, true);
            let descriptor = section.len();
            entry(&mut section, language, 1033, descriptor, false);
            relocations.push(descriptor as u32);
            put_dword(&mut section, descriptor as u32 + 16);
            put_dword(&mut section, data.len() as u32);
            put_dword(&mut section, 0);
            put_dword(&mut section, 0);
            section.extend(data);
            section.resize(section.len().next_multiple_of(4), 0);
        }
    }
    (section, relocations)
}

fn resource_object() -> Vec<u8> {
    let (section, relocations) = resource_section();
    let contents_start = 60;
    let relocations_start = contents_start + section.len() as u32;
    let symbols_start = relocations_start + 10 * relocations.len() as u32;
    let mut object = Vec::new();
    put_word(&mut object, IMAGE_FILE_MACHINE_AMD64);
    put_word(&mut object, 1);
    put_dword(&mut object, 0);
    put_dword(&mut object, symbols_start);
    put_dword(&mut object, 1);
    put_word(&mut object, 0);
    put_word(&mut object, 0);
    object.extend(b".rsrc\0\0\0");
    for value in [
        0,
        0,
        section.len() as u32,
        contents_start,
        relocations_start,
        0,
    ] {
        put_dword(&mut object, value);
    }
    put_word(&mut object, relocations.len() as u16);
    put_word(&mut object, 0);
    put_dword(&mut object, 0x40300040);
    object.extend(section);
    for offset in relocations {
        put_dword(&mut object, offset);
        put_dword(&mut object, 0);
        put_word(&mut object, IMAGE_REL_AMD64_ADDR32NB);
    }
    object.extend(b".rsrc\0\0\0");
    put_dword(&mut object, 0);
    put_word(&mut object, 1);
    put_word(&mut object, 0);
    object.extend([IMAGE_SYM_CLASS_STATIC, 0]);
    put_dword(&mut object, 4);
    object
}

fn main() {
    println!("cargo:rerun-if-changed=../dashboard/benchmark-studio.ico");
    assert_eq!(env::var("CARGO_CFG_TARGET_ARCH").as_deref(), Ok("x86_64"));
    let object = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("studio-brand.o");
    fs::write(&object, resource_object()).unwrap();
    println!("cargo:rustc-link-arg={}", object.display());
}
