//! Integer crop geometry in transformed image coordinates, before resizing.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub enum Crop {
    #[default]
    Original,
    Ratio {
        width: u32,
        height: u32,
        #[serde(default)]
        position: Position,
    },
    Size {
        width: u32,
        height: u32,
        #[serde(default)]
        position: Position,
    },
    Edges {
        top: u32,
        right: u32,
        bottom: u32,
        left: u32,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Position {
    Anchor(Anchor),
    Custom { x: f64, y: f64 },
}

impl Default for Position {
    fn default() -> Self {
        Self::Anchor(Anchor::Center)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Anchor {
    TopLeft,
    TopCenter,
    TopRight,
    CenterLeft,
    Center,
    CenterRight,
    BottomLeft,
    BottomCenter,
    BottomRight,
}

impl Anchor {
    pub fn from_value(value: &str) -> Option<Self> {
        use serde::de::value::{Error, StrDeserializer};
        Self::deserialize(StrDeserializer::<Error>::new(value)).ok()
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::TopLeft => "top-left",
            Self::TopCenter => "top-center",
            Self::TopRight => "top-right",
            Self::CenterLeft => "center-left",
            Self::Center => "center",
            Self::CenterRight => "center-right",
            Self::BottomLeft => "bottom-left",
            Self::BottomCenter => "bottom-center",
            Self::BottomRight => "bottom-right",
        }
    }

    fn coordinates(self) -> (f64, f64) {
        match self {
            Self::TopLeft => (0., 0.),
            Self::TopCenter => (0.5, 0.),
            Self::TopRight => (1., 0.),
            Self::CenterLeft => (0., 0.5),
            Self::Center => (0.5, 0.5),
            Self::CenterRight => (1., 0.5),
            Self::BottomLeft => (0., 1.),
            Self::BottomCenter => (0.5, 1.),
            Self::BottomRight => (1., 1.),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub struct CropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl Crop {
    /// Validate settings independently of any one image, including when saving presets.
    pub fn validate(&self) -> Result<(), String> {
        let position = match *self {
            Self::Original => return Ok(()),
            Self::Edges {
                left,
                right,
                top,
                bottom,
            } => {
                // Reject impossible settings before processing the batch. Smaller
                // images are checked individually using the same subtraction.
                remaining_size(u32::MAX, u32::MAX, left, right, top, bottom)?;
                return Ok(());
            }
            Self::Ratio {
                width,
                height,
                position,
            } => {
                if width == 0 || height == 0 {
                    return Err("Crop ratio values must be positive integers.".into());
                }
                position
            }
            Self::Size {
                width,
                height,
                position,
            } => {
                if width == 0 || height == 0 {
                    return Err("Crop dimensions must be positive integers.".into());
                }
                position
            }
        };
        if let Position::Custom { x, y } = position {
            if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
                return Err("Crop position coordinates must be between 0 and 1.".into());
            }
        }
        Ok(())
    }

    pub fn rectangle(self, source_width: u32, source_height: u32) -> Result<CropRect, String> {
        self.validate()?;
        if source_width == 0 || source_height == 0 {
            return Err("Image dimensions must be positive.".into());
        }
        let (width, height, position) = match self {
            Self::Original => {
                return Ok(CropRect {
                    x: 0,
                    y: 0,
                    width: source_width,
                    height: source_height,
                })
            }
            Self::Edges {
                top,
                right,
                bottom,
                left,
            } => {
                let (width, height) =
                    remaining_size(source_width, source_height, left, right, top, bottom)?;
                return Ok(CropRect {
                    x: left,
                    y: top,
                    width,
                    height,
                });
            }
            Self::Size {
                width,
                height,
                position,
            } => {
                if width > source_width {
                    return Err("Crop width exceeds the image width.".into());
                }
                if height > source_height {
                    return Err("Crop height exceeds the image height.".into());
                }
                (width, height, position)
            }
            Self::Ratio {
                width,
                height,
                position,
            } => {
                // Products of two u32s plus half a u32 always fit u64. Match the
                // preview's nearest-pixel rounding, keeping at least one pixel.
                let (w, h) = (u64::from(width), u64::from(height));
                let width_at_full_height = u64::from(source_height) * w;
                let height_at_full_width = u64::from(source_width) * h;
                if width_at_full_height < height_at_full_width {
                    let width = ((width_at_full_height + h / 2) / h).max(1) as u32;
                    (width, source_height, position)
                } else {
                    let height = ((height_at_full_width + w / 2) / w).max(1) as u32;
                    (source_width, height, position)
                }
            }
        };
        let (x, y) = match position {
            Position::Anchor(anchor) => anchor.coordinates(),
            Position::Custom { x, y } => (x, y),
        };
        // Half up means a centered crop discards the odd pixel at left or top.
        Ok(CropRect {
            x: (f64::from(source_width - width) * x).round() as u32,
            y: (f64::from(source_height - height) * y).round() as u32,
            width,
            height,
        })
    }
}

fn remaining_size(
    width: u32,
    height: u32,
    left: u32,
    right: u32,
    top: u32,
    bottom: u32,
) -> Result<(u32, u32), String> {
    let width = width.saturating_sub(left).saturating_sub(right);
    let height = height.saturating_sub(top).saturating_sub(bottom);
    if width == 0 {
        return Err("Left and right edges must leave at least one pixel.".into());
    }
    if height == 0 {
        return Err("Top and bottom edges must leave at least one pixel.".into());
    }
    Ok((width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_and_export_share_pixel_geometry() {
        #[derive(Deserialize)]
        struct Case {
            width: u32,
            height: u32,
            crop: Crop,
            rect: CropRect,
        }
        let fixtures = include_str!("../../tests/fixtures/crop-geometry.json");
        let cases: Vec<Case> = serde_json::from_str(fixtures).unwrap();
        for case in cases {
            let rect = case.crop.rectangle(case.width, case.height).unwrap();
            assert_eq!(rect, case.rect, "{:?}", case.crop);
            assert!(rect.width > 0 && rect.x <= case.width - rect.width);
            assert!(rect.height > 0 && rect.y <= case.height - rect.height);
        }
    }

    #[test]
    fn invalid_configuration_is_rejected_before_export() {
        for json in [
            r#"{"mode":"ratio","width":0,"height":3}"#,
            r#"{"mode":"size","width":2,"height":0}"#,
            r#"{"mode":"size","width":4294967296,"height":1}"#,
            r#"{"mode":"ratio","width":3.5,"height":2}"#,
            r#"{"mode":"size","width":3,"height":2,"position":"side"}"#,
            r#"{"mode":"edges","top":-1,"left":0,"right":0,"bottom":0}"#,
            r#"{"mode":"edges","top":4294967294,"left":0,"right":0,"bottom":1}"#,
            r#"{"mode":"ratio","width":1,"height":1,"position":{"x":0.0,"y":1.1}}"#,
        ] {
            assert!(
                !serde_json::from_str::<Crop>(json).is_ok_and(|crop| crop.validate().is_ok()),
                "{json}"
            );
        }
        for x in [-1., f64::NAN, f64::INFINITY] {
            let crop = Crop::Size {
                width: 1,
                height: 1,
                position: Position::Custom { x, y: 1. },
            };
            assert!(crop.validate().is_err());
        }
    }

    #[test]
    fn incompatible_images_are_rejected_without_overflow_or_clamping() {
        let crop: Crop = serde_json::from_str(r#"{"mode":"size","width":3,"height":2}"#).unwrap();
        assert_eq!(
            crop.rectangle(6, 5).unwrap(),
            CropRect {
                x: 2,
                y: 2,
                width: 3,
                height: 2
            }
        );
        for (width, height) in [(0, 3), (2, 3), (3, 1)] {
            assert!(crop.rectangle(width, height).is_err());
        }
        for (right, bottom) in [(2, 0), (0, 2), (u32::MAX, 1), (1, u32::MAX)] {
            let edges = Crop::Edges {
                left: 1,
                top: 1,
                right,
                bottom,
            };
            assert!(edges.rectangle(3, 3).is_err());
        }
    }
}
