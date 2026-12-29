use std::str::FromStr;

use super::take_one_value;
use crate::crop::{Anchor, Crop, Position};

// Position flags may precede the mode. None preserves a preset's crop, whereas
// Some(Original) explicitly replaces it.
#[derive(Default)]
pub(super) struct CropOptions {
    mode: Option<Crop>,
    position: Option<Position>,
}

impl CropOptions {
    pub(super) fn take(&mut self, args: &[String], index: usize) -> Result<Option<usize>, String> {
        let flag = args[index].as_str();
        let (mode, next) = match flag {
            "--crop-ratio" | "--crop-size" => {
                let (value, next) = take_one_value(args, index)?;
                let position = Position::default();
                let mode = if flag == "--crop-ratio" {
                    let [width, height] =
                        components(&value, ':', "--crop-ratio expects positive integers W:H.")?;
                    Crop::Ratio {
                        width,
                        height,
                        position,
                    }
                } else {
                    let [width, height] =
                        components(&value, 'x', "--crop-size expects positive integers WxH.")?;
                    Crop::Size {
                        width,
                        height,
                        position,
                    }
                };
                (mode, next)
            }
            "--crop-edges" => {
                let (value, next) = take_one_value(args, index)?;
                let [top, right, bottom, left] = components(
                    &value,
                    ',',
                    "--crop-edges expects nonnegative integers top,right,bottom,left.",
                )?;
                (
                    Crop::Edges {
                        top,
                        right,
                        bottom,
                        left,
                    },
                    next,
                )
            }
            "--reset-crop" => (Crop::Original, index + 1),
            "--crop-anchor" | "--crop-position" => {
                if self.position.is_some() {
                    return Err("Supply only one --crop-anchor or --crop-position.".into());
                }
                let (value, next) = take_one_value(args, index)?;
                self.position = Some(if flag == "--crop-anchor" {
                    Position::Anchor(Anchor::from_value(&value).ok_or_else(|| {
                        format!("Unknown --crop-anchor '{value}'. See --help for valid positions.")
                    })?)
                } else {
                    let [x, y] =
                        components(&value, ',', "--crop-position expects X,Y between 0 and 1.")?;
                    Position::Custom { x, y }
                });
                return Ok(Some(next));
            }
            _ => return Ok(None),
        };
        if self.mode.is_some() {
            return Err(
                "Choose only one of --crop-ratio, --crop-size, --crop-edges or --reset-crop."
                    .into(),
            );
        }
        self.mode = Some(mode);
        Ok(Some(next))
    }

    pub(super) fn finish(mut self) -> Result<Option<Crop>, String> {
        if let Some(value) = self.position {
            match &mut self.mode {
                Some(Crop::Ratio { position, .. } | Crop::Size { position, .. }) => {
                    *position = value
                }
                _ => {
                    return Err(
                        "--crop-anchor and --crop-position require --crop-ratio or --crop-size."
                            .into(),
                    )
                }
            }
        }
        if let Some(crop) = self.mode {
            crop.validate()?;
        }
        Ok(self.mode)
    }
}

fn components<T: FromStr, const N: usize>(
    value: &str,
    separator: char,
    hint: &str,
) -> Result<[T; N], String> {
    let values = value
        .split(separator)
        .map(|part| part.trim().parse())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| hint)?;
    values.try_into().map_err(|_| hint.to_owned())
}

pub(super) fn crop_label(crop: Crop) -> String {
    let (mode, position) = match crop {
        Crop::Original => return "Original".into(),
        Crop::Ratio {
            width,
            height,
            position,
        } => (format!("--crop-ratio {width}:{height}"), position),
        Crop::Size {
            width,
            height,
            position,
        } => (format!("--crop-size {width}x{height}"), position),
        Crop::Edges {
            top,
            right,
            bottom,
            left,
        } => {
            return format!("--crop-edges {top},{right},{bottom},{left}");
        }
    };
    match position {
        Position::Anchor(anchor) => format!("{mode} --crop-anchor {}", anchor.as_str()),
        Position::Custom { x, y } => format!("{mode} --crop-position {x},{y}"),
    }
}
