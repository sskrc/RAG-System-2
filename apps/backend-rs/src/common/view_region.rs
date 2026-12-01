//! A part of a picture a model asks to see, as ratios of the picture it was
//! shown (chat-view-file-as-image-2026-12-01.md): never pixels, since what a
//! model sees is a smaller copy, and the part is drawn anew at a higher
//! resolution rather than cut from that copy.

use serde_json::Value;

/// The smallest side a part may have, as a ratio of the whole.
const MIN_SIDE: f64 = 0.005;

/// A part of a picture: its left, top, width and height, each a ratio (0 to
/// 1) of the whole picture's width or height.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Region {
    pub const WHOLE: Region = Region { x: 0.0, y: 0.0, width: 1.0, height: 1.0 };

    /// Whether it is the whole picture.
    pub fn is_whole(&self) -> bool {
        *self == Region::WHOLE
    }

    /// The part a tool's argument `{x, y, width, height}` names, or why it
    /// names none: each a number from 0 to 1, the part inside the picture (a
    /// part that runs past its right or bottom edge is cut at it), no side
    /// smaller than [`MIN_SIDE`].
    pub fn from_argument(value: &Value) -> Result<Region, String> {
        let bad = |why: &str| format!("region は {{\"x\": 0.5, \"y\": 0, \"width\": 0.5, \"height\": 0.5}} のように、画像の幅・高さに対する比率 (0〜1) で書いてください ({why})");
        let object = value.as_object().ok_or_else(|| bad("オブジェクトではありません"))?;
        let field = |name: &str| -> Result<f64, String> {
            let number = object.get(name).and_then(Value::as_f64).ok_or_else(|| bad(&format!("{name} がありません")))?;
            if !number.is_finite() || !(0.0..=1.0).contains(&number) {
                return Err(bad(&format!("{name} が 0〜1 の外です")));
            }
            Ok(number)
        };
        let (x, y, width, height) = (field("x")?, field("y")?, field("width")?, field("height")?);
        if x >= 1.0 || y >= 1.0 {
            return Err(bad("x と y は 1 より小さくしてください"));
        }
        let width = width.min(1.0 - x);
        let height = height.min(1.0 - y);
        if width < MIN_SIDE || height < MIN_SIDE {
            return Err(bad(&format!("幅と高さは {MIN_SIDE} 以上にしてください")));
        }
        Ok(Region { x, y, width, height })
    }

    /// Where it is, in words a model reads back (percent of the whole).
    pub fn describe(&self) -> String {
        let percent = |ratio: f64| (ratio * 100.0).round();
        format!(
            "左 {}%・上 {}% から 幅 {}%・高さ {}%",
            percent(self.x),
            percent(self.y),
            percent(self.width),
            percent(self.height)
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_part_is_read_as_ratios() {
        let part = Region::from_argument(&json!({"x": 0.25, "y": 0.5, "width": 0.5, "height": 0.25})).unwrap();
        assert_eq!(part, Region { x: 0.25, y: 0.5, width: 0.5, height: 0.25 });
        assert!(!part.is_whole());
        assert!(Region::from_argument(&json!({"x": 0, "y": 0, "width": 1, "height": 1})).unwrap().is_whole());
    }

    #[test]
    fn a_part_past_the_edge_is_cut_at_it() {
        let part = Region::from_argument(&json!({"x": 0.75, "y": 0.5, "width": 0.5, "height": 0.75})).unwrap();
        assert_eq!(part, Region { x: 0.75, y: 0.5, width: 0.25, height: 0.5 });
    }

    #[test]
    fn pixels_and_missing_sides_are_refused() {
        for bad in [
            json!({"x": 10, "y": 0, "width": 200, "height": 100}),
            json!({"x": 0, "y": 0, "width": 0.5}),
            json!({"x": 1, "y": 0, "width": 0.5, "height": 0.5}),
            json!({"x": 0, "y": 0, "width": 0.001, "height": 0.5}),
            json!([0, 0, 0.5, 0.5]),
            json!({"x": -0.1, "y": 0, "width": 0.5, "height": 0.5}),
        ] {
            let why = Region::from_argument(&bad).unwrap_err();
            assert!(why.contains("比率"), "{bad}: {why}");
        }
    }

    #[test]
    fn a_part_is_told_in_percent() {
        assert_eq!(Region { x: 0.5, y: 0.0, width: 0.5, height: 0.25 }.describe(), "左 50%・上 0% から 幅 50%・高さ 25%");
    }
}
