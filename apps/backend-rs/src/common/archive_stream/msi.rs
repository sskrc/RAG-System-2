//! A Windows Installer package (`.msi`): an OLE compound file whose streams
//! are the tables of a small database, and the cabinets the files are in.
//!
//! The listing is the `File` table (with the folders of `Component` and
//! `Directory`). A file is taken out of the cabinet named by `Media`; the
//! cabinet's name for it is the `File` table's key. An external cabinet (a
//! `.cab` beside the package) is not here, and a cabinet the `cab` crate does
//! not decode (Quantum) is refused by name.

use super::{read_exact, Deferred, Flow, Item, Visit};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

const FREE: u32 = 0xffff_ffff;
const END: u32 = 0xffff_fffe;
const FAT_SECTORS_MAX: u32 = 65_536;
const DIRECTORY_MAX: usize = 16 * 1024 * 1024;
/// The most of one table stream, and of a stream read whole, held.
const STREAM_MAX: u64 = 64 * 1024 * 1024;
const ROWS_MAX: usize = 1_000_000;

struct DirEntry {
    name: Vec<u16>,
    kind: u8,
    left: u32,
    right: u32,
    child: u32,
    start: u32,
    size: u64,
}

struct Ole<'a> {
    file: &'a mut File,
    sector: u64,
    mini_sector: u64,
    cutoff: u64,
    fat: Vec<u32>,
    mini_fat: Vec<u32>,
    entries: Vec<DirEntry>,
    length: u64,
}

fn le32(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

impl<'a> Ole<'a> {
    fn open(file: &'a mut File) -> Result<Self, String> {
        let length = file.metadata().map_err(super::io_text)?.len();
        let mut head = [0u8; 512];
        file.seek(SeekFrom::Start(0)).map_err(super::io_text)?;
        read_exact(file, &mut head)?;
        if head[..8] != [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] {
            return Err("not an OLE compound file".to_string());
        }
        let (shift, mini_shift) = (u16::from_le_bytes([head[30], head[31]]), u16::from_le_bytes([head[32], head[33]]));
        if !(shift == 9 || shift == 12) || mini_shift != 6 {
            return Err("this compound file has a sector size that is not read".to_string());
        }
        let mut ole = Ole {
            file,
            sector: 1 << shift,
            mini_sector: 1 << mini_shift,
            cutoff: u64::from(le32(&head, 56)),
            fat: Vec::new(),
            mini_fat: Vec::new(),
            entries: Vec::new(),
            length,
        };
        // The sectors of the allocation table: 109 in the header, then a chain of index sectors.
        let fat_count = le32(&head, 44);
        let mut fat_sectors: Vec<u32> = (0..109).map(|index| le32(&head, 76 + index * 4)).take_while(|sector| *sector != FREE).collect();
        let mut index_sector = le32(&head, 68);
        let mut guard = 0;
        while index_sector != END && index_sector != FREE && guard < le32(&head, 72).min(FAT_SECTORS_MAX) {
            let data = ole.sector_bytes(index_sector)?;
            let per = (ole.sector as usize) / 4 - 1;
            fat_sectors.extend((0..per).map(|at| le32(&data, at * 4)).take_while(|sector| *sector != FREE));
            index_sector = le32(&data, per * 4);
            guard += 1;
        }
        if fat_count > FAT_SECTORS_MAX || fat_sectors.len() as u32 > FAT_SECTORS_MAX {
            return Err("this compound file's allocation table is too large".to_string());
        }
        for sector in fat_sectors {
            let data = ole.sector_bytes(sector)?;
            ole.fat.extend((0..data.len() / 4).map(|at| le32(&data, at * 4)));
        }
        let directory = ole.chain_bytes(le32(&head, 48), DIRECTORY_MAX as u64)?;
        for raw in directory.as_chunks::<128>().0 {
            let name_len = usize::from(u16::from_le_bytes([raw[64], raw[65]])).min(64);
            let name = raw[..name_len.saturating_sub(2)].as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
            let size = if shift == 9 { u64::from(le32(raw, 120)) } else { u64::from(le32(raw, 120)) | u64::from(le32(raw, 124)) << 32 };
            ole.entries.push(DirEntry { name, kind: raw[66], left: le32(raw, 68), right: le32(raw, 72), child: le32(raw, 76), start: le32(raw, 116), size });
        }
        if ole.entries.is_empty() || ole.entries[0].kind != 5 {
            return Err("this compound file has no root entry".to_string());
        }
        let mini = ole.chain_bytes(le32(&head, 60), STREAM_MAX)?;
        ole.mini_fat = mini.as_chunks::<4>().0.iter().map(|word| le32(word, 0)).collect();
        Ok(ole)
    }

    fn sector_bytes(&mut self, sector: u32) -> Result<Vec<u8>, String> {
        let at = (u64::from(sector) + 1) * self.sector;
        if at + self.sector > self.length {
            return Err("a sector of this compound file is past its end".to_string());
        }
        self.file.seek(SeekFrom::Start(at)).map_err(super::io_text)?;
        let mut data = vec![0u8; self.sector as usize];
        read_exact(self.file, &mut data)?;
        Ok(data)
    }

    fn chain(&self, start: u32) -> Result<Vec<u32>, String> {
        let mut chain = Vec::new();
        let mut sector = start;
        while sector != END && sector != FREE {
            if chain.len() > self.fat.len() {
                return Err("a sector chain of this compound file loops".to_string());
            }
            chain.push(sector);
            sector = *self.fat.get(sector as usize).ok_or("a sector chain of this compound file leaves its table")?;
        }
        Ok(chain)
    }

    fn chain_bytes(&mut self, start: u32, max: u64) -> Result<Vec<u8>, String> {
        let chain = self.chain(start)?;
        if chain.len() as u64 * self.sector > max {
            return Err("a stream of this compound file is too large to read".to_string());
        }
        let mut out = Vec::with_capacity(chain.len() * self.sector as usize);
        for sector in chain {
            out.extend(self.sector_bytes(sector)?);
        }
        Ok(out)
    }

    /// A stream read whole (a table, a small stream).
    fn stream(&mut self, index: usize) -> Result<Vec<u8>, String> {
        let (start, size) = (self.entries[index].start, self.entries[index].size);
        if size > STREAM_MAX {
            return Err("a stream of this compound file is too large to read".to_string());
        }
        if size >= self.cutoff {
            let mut bytes = self.chain_bytes(start, STREAM_MAX)?;
            bytes.truncate(size as usize);
            return Ok(bytes);
        }
        let root = (self.entries[0].start, self.entries[0].size.min(STREAM_MAX));
        let mini = self.chain_bytes(root.0, STREAM_MAX)?;
        let mut out = Vec::new();
        let mut sector = start;
        while sector != END && sector != FREE && (out.len() as u64) < size {
            let at = sector as usize * self.mini_sector as usize;
            let piece = mini.get(at..at + self.mini_sector as usize).ok_or("a small stream of this compound file leaves its container")?;
            out.extend_from_slice(piece);
            sector = *self.mini_fat.get(sector as usize).ok_or("a small stream's chain leaves its table")?;
        }
        out.truncate(size as usize);
        Ok(out)
    }

    /// The streams directly under the root, by index.
    fn root_streams(&self) -> Vec<usize> {
        let mut out = Vec::new();
        let mut stack = vec![self.entries[0].child];
        let mut seen = HashSet::new();
        while let Some(index) = stack.pop() {
            let Some(entry) = self.entries.get(index as usize).filter(|_| index != FREE && seen.insert(index)) else { continue };
            stack.push(entry.left);
            stack.push(entry.right);
            if entry.kind == 2 {
                out.push(index as usize);
            }
        }
        out
    }
}

/// A stream of the compound file as a file: what the cabinet reader needs.
struct OleStream<'a> {
    file: &'a mut File,
    sector: u64,
    chain: Vec<u32>,
    size: u64,
    position: u64,
}

impl Read for OleStream<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.position >= self.size || buf.is_empty() {
            return Ok(0);
        }
        let index = (self.position / self.sector) as usize;
        let within = self.position % self.sector;
        let Some(sector) = self.chain.get(index) else { return Ok(0) };
        let room = (self.sector - within).min(self.size - self.position).min(buf.len() as u64) as usize;
        self.file.seek(SeekFrom::Start((u64::from(*sector) + 1) * self.sector + within))?;
        let read = self.file.read(&mut buf[..room])?;
        self.position += read as u64;
        Ok(read)
    }
}

impl Seek for OleStream<'_> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let target = match to {
            SeekFrom::Start(at) => at as i128,
            SeekFrom::End(delta) => self.size as i128 + i128::from(delta),
            SeekFrom::Current(delta) => self.position as i128 + i128::from(delta),
        };
        if target < 0 {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        self.position = target as u64;
        Ok(self.position)
    }
}

/// A stream's name as the package spells it: pairs of characters packed into one UTF-16 unit.
fn decode_name(name: &[u16]) -> (bool, String) {
    const LETTERS: &[u8; 64] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._";
    let mut text = String::new();
    let mut table = false;
    for (index, unit) in name.iter().enumerate() {
        let unit = u32::from(*unit);
        if (0x3800..0x4800).contains(&unit) {
            let value = unit - 0x3800;
            text.push(char::from(LETTERS[(value & 0x3f) as usize]));
            text.push(char::from(LETTERS[(value >> 6) as usize & 0x3f]));
        } else if (0x4800..0x4840).contains(&unit) {
            text.push(char::from(LETTERS[(unit - 0x4800) as usize]));
        } else if unit == 0x4840 && index == 0 {
            table = true;
        } else if let Some(character) = char::from_u32(unit) {
            text.push(character);
        }
    }
    (table, text)
}

#[derive(Clone)]
enum Cell {
    Text(String),
    Number(i64),
}

impl Cell {
    fn text(&self) -> &str {
        match self {
            Cell::Text(text) => text,
            Cell::Number(_) => "",
        }
    }

    fn number(&self) -> i64 {
        match self {
            Cell::Number(number) => *number,
            Cell::Text(_) => 0,
        }
    }
}

struct Database {
    strings: Vec<String>,
    wide: bool,
    /// Table name → its stream's index in the compound file.
    streams: HashMap<String, usize>,
    /// Table name → its columns (name, type bits), in order.
    columns: HashMap<String, Vec<(String, u16)>>,
}

impl Database {
    fn string(&self, index: usize) -> String {
        if index == 0 { String::new() } else { self.strings.get(index - 1).cloned().unwrap_or_default() }
    }

    fn open(ole: &mut Ole) -> Result<Self, String> {
        let mut streams = HashMap::new();
        let mut plain = HashMap::new();
        for index in ole.root_streams() {
            let (table, name) = decode_name(&ole.entries[index].name);
            if table {
                streams.insert(name, index);
            } else {
                plain.insert(name, index);
            }
        }
        let pool_index = *streams.get("_StringPool").ok_or("this is not a Windows Installer package")?;
        let data_index = *streams.get("_StringData").ok_or("this is not a Windows Installer package")?;
        let (pool, data) = (ole.stream(pool_index)?, ole.stream(data_index)?);
        if pool.len() < 4 {
            return Err("the string pool of this package is not readable".to_string());
        }
        let page = u16::from_le_bytes([pool[0], pool[1]]);
        let wide = u16::from_le_bytes([pool[2], pool[3]]) & 0x8000 != 0;
        let mut strings = Vec::new();
        let (mut at, mut taken) = (4usize, 0usize);
        while at + 4 <= pool.len() && strings.len() < ROWS_MAX {
            let mut length = usize::from(u16::from_le_bytes([pool[at], pool[at + 1]]));
            let references = u16::from_le_bytes([pool[at + 2], pool[at + 3]]);
            at += 4;
            if length == 0 && references != 0 && at + 4 <= pool.len() {
                // A string of 64 KiB or more: its length is in the next unit.
                length = le32(&pool, at) as usize;
                at += 4;
            }
            let piece = data.get(taken..taken + length).ok_or("the string data of this package is shorter than its pool")?;
            taken += length;
            strings.push(decode_text(piece, page));
        }
        let mut database = Database { strings, wide, streams, columns: HashMap::new() };
        let _ = plain;
        // The columns of every table: `_Columns` is itself four columns, read by a fixed layout.
        let columns_index = *database.streams.get("_Columns").ok_or("this package has no column table")?;
        let columns = ole.stream(columns_index)?;
        let width = database.string_width();
        let row = width * 2 + 4;
        let rows = columns.len() / row;
        let mut by_table: HashMap<String, Vec<(u16, String, u16)>> = HashMap::new();
        for index in 0..rows {
            let cell = |column_start: usize, size: usize| -> usize {
                let at = column_start + index * size;
                (0..size).fold(0usize, |value, byte| value | usize::from(columns[at + byte]) << (8 * byte))
            };
            let table = database.string(cell(0, width));
            let number = (cell(rows * width, 2) as u16) ^ 0x8000;
            let name = database.string(cell(rows * (width + 2), width));
            let kind = (cell(rows * (width * 2 + 2), 2) as u16) ^ 0x8000;
            by_table.entry(table).or_default().push((number, name, kind));
        }
        for (table, mut list) in by_table {
            list.sort_by_key(|(number, _, _)| *number);
            database.columns.insert(table, list.into_iter().map(|(_, name, kind)| (name, kind)).collect());
        }
        Ok(database)
    }

    fn string_width(&self) -> usize {
        if self.wide { 3 } else { 2 }
    }

    /// A table's rows: its stream holds the columns one after another.
    fn table(&self, ole: &mut Ole, name: &str) -> Result<Vec<HashMap<String, Cell>>, String> {
        let (Some(columns), Some(stream)) = (self.columns.get(name), self.streams.get(name)) else { return Ok(Vec::new()) };
        let widths: Vec<usize> = columns.iter().map(|(_, kind)| if kind & 0x0800 != 0 { self.string_width() } else if kind & 0xff == 2 { 2 } else { 4 }).collect();
        let row: usize = widths.iter().sum();
        let bytes = ole.stream(*stream)?;
        let rows = bytes.len().checked_div(row).unwrap_or(0).min(ROWS_MAX);
        let mut out = vec![HashMap::new(); rows];
        let mut start = 0;
        for ((column, kind), width) in columns.iter().zip(&widths) {
            for (index, record) in out.iter_mut().enumerate() {
                let at = start + index * width;
                let value = (0..*width).fold(0u64, |value, byte| value | u64::from(bytes[at + byte]) << (8 * byte));
                let cell = if kind & 0x0800 != 0 {
                    Cell::Text(self.string(value as usize))
                } else if *width == 2 {
                    Cell::Number(if value == 0 { 0 } else { i64::from(value as u16 ^ 0x8000) })
                } else {
                    Cell::Number(if value == 0 { 0 } else { i64::from((value as u32 ^ 0x8000_0000) as i32) })
                };
                record.insert(column.clone(), cell);
            }
            start += rows * width;
        }
        Ok(out)
    }
}

fn decode_text(bytes: &[u8], page: u16) -> String {
    if page == 65001 {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    let encoding = Some(page).and_then(|page| match page {
        932 => Some(encoding_rs::SHIFT_JIS),
        936 => Some(encoding_rs::GBK),
        949 => Some(encoding_rs::EUC_KR),
        950 => Some(encoding_rs::BIG5),
        1250 => Some(encoding_rs::WINDOWS_1250),
        1251 => Some(encoding_rs::WINDOWS_1251),
        1253 => Some(encoding_rs::WINDOWS_1253),
        1254 => Some(encoding_rs::WINDOWS_1254),
        _ => None,
    });
    encoding.unwrap_or(encoding_rs::WINDOWS_1252).decode_without_bom_handling(bytes).0.into_owned()
}

/// The long half of `short|long`, without a `source:target` pair's source.
fn long_name(name: &str) -> String {
    let name = name.split(':').next_back().unwrap_or(name);
    name.split('|').next_back().unwrap_or(name).to_string()
}

/// The folder `directory` stands for, from the root: the `Directory` table's chain of names.
fn folder_path(directories: &HashMap<String, (String, String)>, start: &str) -> String {
    let mut parts = Vec::new();
    let mut at = start.to_string();
    for _ in 0..64 {
        let Some((parent, name)) = directories.get(&at) else { break };
        let name = long_name(name);
        if !name.is_empty() && name != "." && name != "SourceDir" {
            parts.push(name);
        } else if parent.is_empty() || *parent == at {
            break;
        }
        if parent.is_empty() || *parent == at {
            break;
        }
        at = parent.clone();
    }
    parts.reverse();
    parts.join("/")
}

struct Listed {
    name: String,
    key: String,
    size: u64,
    sequence: i64,
}

/// The files of the package, to `visit`; a file's bytes come out of its cabinet when asked for.
pub(super) fn walk_msi(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut ole = Ole::open(file)?;
    let database = Database::open(&mut ole)?;
    let files = database.table(&mut ole, "File")?;
    let components = database.table(&mut ole, "Component")?;
    let directories = database.table(&mut ole, "Directory")?;
    let media = database.table(&mut ole, "Media")?;
    let directory_names: HashMap<String, (String, String)> = directories
        .iter()
        .map(|row| (row["Directory"].text().to_string(), (row.get("Directory_Parent").map(Cell::text).unwrap_or("").to_string(), row.get("DefaultDir").map(Cell::text).unwrap_or("").to_string())))
        .collect();
    let component_directory: HashMap<String, String> = components.iter().map(|row| (row["Component"].text().to_string(), row.get("Directory_").map(Cell::text).unwrap_or("").to_string())).collect();
    let mut listed: Vec<Listed> = Vec::new();
    let mut taken: HashSet<String> = HashSet::new();
    for row in &files {
        let key = row["File"].text().to_string();
        let component = row.get("Component_").map(Cell::text).unwrap_or("");
        let folder = component_directory.get(component).map(|directory| folder_path(&directory_names, directory)).unwrap_or_default();
        let file_name = long_name(row.get("FileName").map(Cell::text).unwrap_or(&key));
        let mut name = if folder.is_empty() { file_name } else { format!("{folder}/{file_name}") };
        if !taken.insert(name.clone()) {
            // Two files of one name in one folder: the key tells them apart.
            name = format!("{name} [{key}]");
            taken.insert(name.clone());
        }
        listed.push(Listed { name, key, size: row.get("FileSize").map(Cell::number).unwrap_or(0).max(0) as u64, sequence: row.get("Sequence").map(Cell::number).unwrap_or(0) });
    }
    // The cabinets, by the last file sequence each holds.
    let mut cabinets: Vec<(i64, String)> = media.iter().map(|row| (row.get("LastSequence").map(Cell::number).unwrap_or(0), row.get("Cabinet").map(Cell::text).unwrap_or("").to_string())).collect();
    cabinets.sort();
    let mut streams: HashMap<String, usize> = HashMap::new();
    for index in ole.root_streams() {
        let (table, name) = decode_name(&ole.entries[index].name);
        if !table {
            streams.insert(name, index);
        }
    }
    for entry in &listed {
        if only.is_some_and(|wanted| wanted != entry.name) {
            continue;
        }
        let item = Item { name: entry.name.clone(), size: entry.size, is_dir: false, last_modified: None };
        let cabinet = cabinets.iter().find(|(last, _)| *last >= entry.sequence).map(|(_, name)| name.clone());
        let stream = cabinet.as_deref().and_then(|name| name.strip_prefix('#')).and_then(|name| streams.get(name)).copied();
        let sector = ole.sector;
        let chain = match stream {
            Some(index) if only.is_some() => Some((ole.chain(ole.entries[index].start)?, ole.entries[index].size)),
            _ => None,
        };
        let key = entry.key.clone();
        let size = entry.size;
        let file_ref: &mut File = &mut *ole.file;
        let mut data = Deferred::new(move || {
            let Some((chain, length)) = chain else {
                return Err(std::io::Error::other(format!("{}: this file is in a cabinet outside the package", crate::common::archive::ARCHIVE_UNSUPPORTED_METHOD)));
            };
            let source = OleStream { file: file_ref, sector, chain, size: length, position: 0 };
            let mut cabinet = cab::Cabinet::new(source).map_err(|error| std::io::Error::other(format!("{}: {error}", crate::common::archive::ARCHIVE_UNSUPPORTED_METHOD)))?;
            let reader = cabinet.read_file(&key).map_err(std::io::Error::other)?;
            // The cabinet reader borrows the cabinet: the bytes are taken out in memory, within the entry's size.
            let mut bytes = Vec::new();
            Read::take(reader, size.saturating_add(1)).read_to_end(&mut bytes)?;
            Ok(Box::new(std::io::Cursor::new(bytes)) as Box<dyn Read>)
        });
        if let Flow::Stop = visit(&item, &mut data)? {
            return Ok(());
        }
    }
    Ok(())
}
