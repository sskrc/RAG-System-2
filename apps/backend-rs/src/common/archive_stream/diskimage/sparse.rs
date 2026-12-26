//! A `.sparseimage` as a disk: a header (`sprs`, the sectors in a band, the
//! sectors in the disk) and a table of band numbers, then the bands in the
//! order the table lists them. A band the table does not name reads as zeros.

use super::{be32, seek_target};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

const SECTOR: u64 = 512;
/// The most bands a table names, and the most a band holds.
const BANDS_MAX: u64 = 4 * 1024 * 1024;
const BAND_MAX_SECTORS: u64 = 1 << 20;

pub(super) struct Sparse<'a> {
    file: &'a mut File,
    band_bytes: u64,
    length: u64,
    /// Where each band of the disk is in the file (by the band's number).
    bands: std::collections::HashMap<u64, u64>,
    at: u64,
}

impl<'a> Sparse<'a> {
    pub(super) fn open(file: &'a mut File) -> Result<Self, String> {
        let io = |error: std::io::Error| error.to_string();
        let total = file.seek(SeekFrom::End(0)).map_err(io)?;
        let mut head = [0u8; 4096];
        file.seek(SeekFrom::Start(0)).map_err(io)?;
        file.read_exact(&mut head).map_err(|_| "this is not a sparse image".to_string())?;
        if &head[..4] != b"sprs" {
            return Err("this is not a sparse image".to_string());
        }
        let (per_band, sectors) = (u64::from(be32(&head, 8)), u64::from(be32(&head, 16)));
        if per_band == 0 || per_band > BAND_MAX_SECTORS || sectors == 0 {
            return Err("the header of this sparse image is not readable".to_string());
        }
        let slots = sectors.div_ceil(per_band);
        if slots > BANDS_MAX {
            return Err("this sparse image has too many bands".to_string());
        }
        // The table begins at byte 64 and runs through the header, which grows to hold it.
        let header = (64 + slots * 4).div_ceil(4096).max(1) * 4096;
        let mut table = vec![0u8; (header - 64) as usize];
        file.seek(SeekFrom::Start(64)).map_err(io)?;
        file.read_exact(&mut table).map_err(|_| "the band table of this sparse image is cut short".to_string())?;
        let band_bytes = per_band * SECTOR;
        let mut bands = std::collections::HashMap::new();
        for (slot, number) in table.as_chunks::<4>().0.iter().take(slots as usize).enumerate() {
            let number = u64::from(be32(number, 0));
            let at = header + slot as u64 * band_bytes;
            // Numbers are one more than the band's place in the disk; zero is a slot not used.
            if number != 0 && number <= slots && at < total {
                bands.insert(number - 1, at);
            }
        }
        Ok(Self { file, band_bytes, length: sectors * SECTOR, bands, at: 0 })
    }
}

impl Read for Sparse<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.length || buf.is_empty() {
            return Ok(0);
        }
        let (band, inside) = (self.at / self.band_bytes, self.at % self.band_bytes);
        let count = (self.band_bytes - inside).min(self.length - self.at).min(buf.len() as u64) as usize;
        match self.bands.get(&band) {
            Some(at) => {
                self.file.seek(SeekFrom::Start(at + inside))?;
                let mut done = 0;
                // A band at the end of the file may be cut short: the rest reads as zeros.
                while done < count {
                    match self.file.read(&mut buf[done..count])? {
                        0 => break,
                        read => done += read,
                    }
                }
                buf[done..count].fill(0);
            }
            None => buf[..count].fill(0),
        }
        self.at += count as u64;
        Ok(count)
    }
}

impl Seek for Sparse<'_> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        self.at = seek_target(self.at, self.length, to)?;
        Ok(self.at)
    }
}
