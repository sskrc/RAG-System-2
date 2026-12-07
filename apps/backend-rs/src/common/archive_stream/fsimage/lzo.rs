//! LZO1X, the compression of SquashFS's `lzo` and of JFFS2's `lzo`: a block
//! decoded into at most `max` bytes (an image's block says how large it is
//! only by being decoded).

const BAD: &str = "an LZO block is not valid";

/// The bytes `src` decodes to; an error when it is not valid LZO1X or decodes to more than `max`.
pub(super) fn decompress(src: &[u8], max: usize) -> Result<Vec<u8>, String> {
    #[derive(Clone, Copy)]
    enum Step {
        Top,
        FirstRun,
        Match,
        MatchDone,
        MatchNext,
    }
    let mut out: Vec<u8> = Vec::new();
    let mut at = 0usize;
    let byte = |at: &mut usize| -> Result<usize, String> {
        let value = *src.get(*at).ok_or(BAD)?;
        *at += 1;
        Ok(usize::from(value))
    };
    let literals = |out: &mut Vec<u8>, at: &mut usize, count: usize| -> Result<(), String> {
        let end = at.checked_add(count).filter(|end| *end <= src.len()).ok_or(BAD)?;
        if out.len() + count > max {
            return Err(BAD.to_string());
        }
        out.extend_from_slice(&src[*at..end]);
        *at = end;
        Ok(())
    };
    let copy = |out: &mut Vec<u8>, distance: usize, count: usize| -> Result<(), String> {
        if distance == 0 || distance > out.len() || out.len() + count > max {
            return Err(BAD.to_string());
        }
        let from = out.len() - distance;
        for index in 0..count {
            let value = out[from + index];
            out.push(value);
        }
        Ok(())
    };
    // The run of zero bytes that extends a length, and the byte after it.
    let long = |at: &mut usize, base: usize| -> Result<usize, String> {
        let mut total = 0usize;
        while *src.get(*at).ok_or(BAD)? == 0 {
            total += 255;
            *at += 1;
            if total > max.saturating_add(1024) {
                return Err(BAD.to_string());
            }
        }
        Ok(total + base + byte(at)?)
    };
    let mut count;
    let mut step = Step::Top;
    if src.first().is_some_and(|first| *first > 17) {
        count = usize::from(src[0]) - 17;
        at = 1;
        if count < 4 {
            step = Step::MatchNext;
        } else {
            literals(&mut out, &mut at, count)?;
            step = Step::FirstRun;
        }
    } else {
        count = 0;
    }
    loop {
        match step {
            Step::Top => {
                if at >= src.len() {
                    return Ok(out);
                }
                count = byte(&mut at)?;
                if count >= 16 {
                    step = Step::Match;
                    continue;
                }
                if count == 0 {
                    count = long(&mut at, 15)?;
                }
                literals(&mut out, &mut at, count + 3)?;
                step = Step::FirstRun;
            }
            Step::FirstRun => {
                count = byte(&mut at)?;
                if count >= 16 {
                    step = Step::Match;
                } else {
                    let distance = 1 + 0x800 + (count >> 2) + (byte(&mut at)? << 2);
                    copy(&mut out, distance, 3)?;
                    step = Step::MatchDone;
                }
            }
            Step::Match => {
                let (distance, length) = if count >= 64 {
                    (1 + ((count >> 2) & 7) + (byte(&mut at)? << 3), (count >> 5) + 1)
                } else if count >= 32 {
                    let mut length = count & 31;
                    if length == 0 {
                        length = long(&mut at, 31)?;
                    }
                    let (first, second) = (byte(&mut at)?, byte(&mut at)?);
                    (1 + (first >> 2) + (second << 6), length + 2)
                } else if count >= 16 {
                    let mut length = count & 7;
                    if length == 0 {
                        length = long(&mut at, 7)?;
                    }
                    let (first, second) = (byte(&mut at)?, byte(&mut at)?);
                    let offset = ((count & 8) << 11) + (first >> 2) + (second << 6);
                    if offset == 0 {
                        return Ok(out);
                    }
                    (offset + 0x4000, length + 2)
                } else {
                    (1 + (count >> 2) + (byte(&mut at)? << 2), 2)
                };
                copy(&mut out, distance, length)?;
                step = Step::MatchDone;
            }
            Step::MatchDone => {
                count = usize::from(src[at - 2]) & 3;
                step = if count == 0 { Step::Top } else { Step::MatchNext };
            }
            Step::MatchNext => {
                literals(&mut out, &mut at, count)?;
                count = byte(&mut at)?;
                step = Step::Match;
            }
        }
    }
}
