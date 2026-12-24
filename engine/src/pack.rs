//! Container for named little-endian arrays, shared by Python (writer), Rust and the browser.
//!
//! `DOM1`, array count (u32), then one 24-byte entry per array (name padded to 16 bytes, dtype u32, length u32),
//! then the arrays in the same order, each padded to 4 bytes.

use std::collections::HashMap;

pub const NONE16: i16 = i16::MIN;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    U8,
    I16,
    I32,
    F32,
    U16,
}

impl Kind {
    fn size(self) -> usize {
        match self {
            Kind::U8 => 1,
            Kind::I16 | Kind::U16 => 2,
            Kind::I32 | Kind::F32 => 4,
        }
    }
}

pub struct Pack<'a> {
    arrays: HashMap<String, (Kind, &'a [u8])>,
}

fn word(bytes: &[u8], at: usize) -> Result<u32, String> {
    let slice = bytes.get(at..at + 4).ok_or("pack is truncated")?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

impl<'a> Pack<'a> {
    pub fn parse(bytes: &'a [u8]) -> Result<Self, String> {
        if bytes.get(..4) != Some(b"DOM1") {
            return Err("not a domino pack".into());
        }
        let count = word(bytes, 4)? as usize;
        let mut arrays = HashMap::new();
        let mut at = 8 + count * 24;
        for i in 0..count {
            let entry = 8 + i * 24;
            let name = bytes.get(entry..entry + 16).ok_or("pack is truncated")?;
            let name = String::from_utf8_lossy(name).trim_end_matches('\0').to_string();
            let kind = match word(bytes, entry + 16)? {
                0 => Kind::U8,
                1 => Kind::I16,
                2 => Kind::I32,
                3 => Kind::F32,
                4 => Kind::U16,
                other => return Err(format!("{name}: unknown dtype {other}")),
            };
            let size = word(bytes, entry + 20)? as usize * kind.size();
            let data = bytes.get(at..at + size).ok_or_else(|| format!("{name}: data is truncated"))?;
            arrays.insert(name, (kind, data));
            at += size.div_ceil(4) * 4;
        }
        Ok(Self { arrays })
    }

    fn get(&self, name: &str, kind: Kind) -> Result<&'a [u8], String> {
        match self.arrays.get(name) {
            Some((k, data)) if *k == kind => Ok(data),
            Some((k, _)) => Err(format!("{name}: expected {kind:?}, found {k:?}")),
            None => Err(format!("{name}: missing")),
        }
    }

    pub fn u8s(&self, name: &str) -> Result<Vec<u8>, String> {
        Ok(self.get(name, Kind::U8)?.to_vec())
    }

    pub fn i16s(&self, name: &str) -> Result<Vec<i16>, String> {
        let data = self.get(name, Kind::I16)?;
        Ok(data.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect())
    }

    pub fn u16s(&self, name: &str) -> Result<Vec<u16>, String> {
        let data = self.get(name, Kind::U16)?;
        Ok(data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect())
    }

    pub fn i32s(&self, name: &str) -> Result<Vec<i32>, String> {
        let data = self.get(name, Kind::I32)?;
        Ok(data.chunks_exact(4).map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
    }

    pub fn f32s(&self, name: &str) -> Result<Vec<f32>, String> {
        let data = self.get(name, Kind::F32)?;
        Ok(data.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
    }
}

/// Builds packs in tests and for engine output files.
#[derive(Default)]
pub struct Writer {
    entries: Vec<(String, u32, u32, Vec<u8>)>,
}

impl Writer {
    pub fn u8s(&mut self, name: &str, values: &[u8]) -> &mut Self {
        self.push(name, 0, values.len(), values.to_vec())
    }

    pub fn i16s(&mut self, name: &str, values: &[i16]) -> &mut Self {
        self.push(name, 1, values.len(), values.iter().flat_map(|v| v.to_le_bytes()).collect())
    }

    pub fn u16s(&mut self, name: &str, values: &[u16]) -> &mut Self {
        self.push(name, 4, values.len(), values.iter().flat_map(|v| v.to_le_bytes()).collect())
    }

    pub fn i32s(&mut self, name: &str, values: &[i32]) -> &mut Self {
        self.push(name, 2, values.len(), values.iter().flat_map(|v| v.to_le_bytes()).collect())
    }

    pub fn f32s(&mut self, name: &str, values: &[f32]) -> &mut Self {
        self.push(name, 3, values.len(), values.iter().flat_map(|v| v.to_le_bytes()).collect())
    }

    fn push(&mut self, name: &str, kind: u32, len: usize, data: Vec<u8>) -> &mut Self {
        assert!(name.len() <= 16, "{name}: name too long");
        self.entries.push((name.to_string(), kind, len as u32, data));
        self
    }

    pub fn finish(&self) -> Vec<u8> {
        let mut out = b"DOM1".to_vec();
        out.extend((self.entries.len() as u32).to_le_bytes());
        for (name, kind, len, _) in &self.entries {
            let mut padded = [0u8; 16];
            padded[..name.len()].copy_from_slice(name.as_bytes());
            out.extend(padded);
            out.extend(kind.to_le_bytes());
            out.extend(len.to_le_bytes());
        }
        for (_, _, _, data) in &self.entries {
            out.extend(data);
            out.resize(out.len().div_ceil(4) * 4, 0);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_keeps_values_and_padding() {
        let mut w = Writer::default();
        w.u8s("bytes", &[1, 2, 3]).i16s("short", &[-5, NONE16, 7]).f32s("float", &[1.5]).u16s("word", &[65535]);
        let bytes = w.finish();
        let p = Pack::parse(&bytes).unwrap();
        assert_eq!(p.u8s("bytes").unwrap(), [1, 2, 3]);
        assert_eq!(p.i16s("short").unwrap(), [-5, NONE16, 7]);
        assert_eq!(p.f32s("float").unwrap(), [1.5]);
        assert_eq!(p.u16s("word").unwrap(), [65535]);
    }

    #[test]
    fn broken_input_is_an_error_not_a_panic() {
        let mut w = Writer::default();
        w.i32s("x", &[1, 2, 3]);
        let bytes = w.finish();
        assert!(Pack::parse(b"nope").is_err());
        for cut in 0..bytes.len() {
            assert!(Pack::parse(&bytes[..cut]).is_err(), "cut at {cut}");
        }
        assert!(Pack::parse(&bytes).unwrap().u8s("x").is_err());
    }
}
