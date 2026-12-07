// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

//! Test-only DWG/DXF to GLB converter built on `acadrust`.
//!
//! The production conversion path (`cascadia-workers-job`) reads STEP/IGES
//! through the OCCT WASM converter. This binary reads the drawing directly,
//! using acadrust's DWG parser and ACIS/ASM tessellator, and writes one GLB
//! and one report JSON per input.
//!
//! By default the GLB keeps the drawing's top-level entities as named nodes
//! (`export_document_by_entity` + `assemble_glb`). `--flat` uses the single
//! flattened scene (`export_document`) instead.

use std::path::{Path, PathBuf};
use std::time::Instant;

use acadrust::io::export::gltf::{
    assemble_glb, export_document, export_document_by_entity, AssemblyNode, GlbExport, GlbOptions,
};
use acadrust::{CadDocument, DwgReader, DxfReader, EntityType, Handle};
use serde_json::{json, Value};

const USAGE: &str = "usage: cascadia-dwg-converter <input .dwg/.dxf or folder> <output folder> [--recursive] [--flat] [--tolerance <drawing units>] [--unit <INSUNITS>]";

struct Args {
    input: PathBuf,
    output: PathBuf,
    recursive: bool,
    flat: bool,
    options: GlbOptions,
}

/// The output of one conversion, independent of which export route wrote it.
struct Converted {
    glb: Vec<u8>,
    report: Value,
    triangles: usize,
    materials: usize,
    skipped: usize,
    fallbacks: usize,
}

fn main() {
    let args = match parse_args() {
        Ok(args) => args,
        Err(message) => {
            eprintln!("{message}");
            eprintln!("{USAGE}");
            std::process::exit(2);
        }
    };

    if let Err(message) = std::fs::create_dir_all(&args.output) {
        eprintln!("cannot create {}: {message}", args.output.display());
        std::process::exit(2);
    }

    let inputs = match collect(&args.input, args.recursive) {
        Ok(paths) => paths,
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(2);
        }
    };
    if inputs.is_empty() {
        eprintln!("no .dwg or .dxf files under {}", args.input.display());
        std::process::exit(2);
    }

    let mut failures = 0usize;
    for (index, input) in inputs.iter().enumerate() {
        let output = output_path(&args.input, &args.output, input);
        let started = Instant::now();
        let result = convert(input, &args.options, args.flat);
        let milliseconds = started.elapsed().as_millis() as u64;
        let name = input
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();

        match result {
            Ok(mut converted) => {
                if let Some(object) = converted.report.as_object_mut() {
                    object.insert("file".to_string(), json!(input.display().to_string()));
                    object.insert("status".to_string(), json!("ok"));
                    object.insert("milliseconds".to_string(), json!(milliseconds));
                }
                if let Err(message) = write_outputs(&output, &converted.glb, &converted.report) {
                    eprintln!("[{}/{}] failed {name}: {message}", index + 1, inputs.len());
                    failures += 1;
                    continue;
                }
                println!(
                    "[{}/{}] ok {name} {} triangles, {} materials, {} skipped, {} fallbacks, {} ms",
                    index + 1,
                    inputs.len(),
                    converted.triangles,
                    converted.materials,
                    converted.skipped,
                    converted.fallbacks,
                    milliseconds
                );
            }
            Err(message) => {
                eprintln!("[{}/{}] failed {name}: {message}", index + 1, inputs.len());
                failures += 1;
            }
        }
    }

    println!(
        "{} of {} drawings converted",
        inputs.len() - failures,
        inputs.len()
    );
    if failures > 0 {
        std::process::exit(1);
    }
}

fn parse_args() -> Result<Args, String> {
    let mut positional = Vec::new();
    let mut recursive = false;
    let mut flat = false;
    let mut options = GlbOptions::default();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--recursive" => recursive = true,
            "--flat" => flat = true,
            "--tolerance" => {
                let value = args.next().ok_or("--tolerance needs a number")?;
                let value: f64 = value
                    .parse()
                    .map_err(|_| format!("--tolerance needs a number, got {value:?}"))?;
                if !(value.is_finite() && value > 0.0) {
                    return Err("--tolerance must be positive".to_string());
                }
                options.chord_tolerance = Some(value);
            }
            "--unit" => {
                let value = args.next().ok_or("--unit needs an INSUNITS code")?;
                let value: i16 = value
                    .parse()
                    .map_err(|_| format!("--unit needs an INSUNITS code, got {value:?}"))?;
                options.unit_override = Some(value);
            }
            other if other.starts_with("--") => {
                return Err(format!("unknown option {other:?}"));
            }
            other => positional.push(PathBuf::from(other)),
        }
    }
    if positional.len() != 2 {
        return Err("expected an input and an output path".to_string());
    }
    Ok(Args {
        input: positional.remove(0),
        output: positional.remove(0),
        recursive,
        flat,
        options,
    })
}

fn collect(input: &Path, recursive: bool) -> Result<Vec<PathBuf>, String> {
    if input.is_file() {
        return Ok(if is_drawing(input) {
            vec![input.to_path_buf()]
        } else {
            Vec::new()
        });
    }
    if !input.is_dir() {
        return Err(format!("{} is not a file or folder", input.display()));
    }
    let mut found = Vec::new();
    collect_dir(input, recursive, &mut found)
        .map_err(|error| format!("cannot read {}: {error}", input.display()))?;
    Ok(found)
}

fn collect_dir(dir: &Path, recursive: bool, found: &mut Vec<PathBuf>) -> std::io::Result<()> {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .collect();
    entries.sort();
    for path in entries {
        if path.is_dir() && recursive {
            collect_dir(&path, recursive, found)?;
        } else if path.is_file() && is_drawing(&path) {
            found.push(path);
        }
    }
    Ok(())
}

fn is_drawing(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("dwg" | "dxf")
    )
}

fn output_path(input_root: &Path, output_root: &Path, input: &Path) -> PathBuf {
    if input_root.is_file() {
        let stem = input
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_string())
            .unwrap_or_else(|| "drawing".to_string());
        return output_root.join(format!("{stem}.glb"));
    }
    let relative = input.strip_prefix(input_root).unwrap_or(input);
    output_root.join(relative).with_extension("glb")
}

fn read_drawing(path: &Path) -> Result<CadDocument, String> {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    let result = if extension.as_deref() == Some("dxf") {
        DxfReader::from_file(path).and_then(|reader| reader.read())
    } else {
        DwgReader::from_file(path).and_then(|mut reader| reader.read())
    };
    result.map_err(|error| error.to_string())
}

fn read_caught(path: &Path) -> Result<CadDocument, String> {
    match std::panic::catch_unwind(|| read_drawing(path)) {
        Ok(Ok(doc)) => Ok(doc),
        Ok(Err(error)) => Err(format!("read failed: {error}")),
        Err(panic) => Err(format!("reader panicked: {}", panic_text(&panic))),
    }
}

fn convert(path: &Path, options: &GlbOptions, flat: bool) -> Result<Converted, String> {
    let doc = read_caught(path)?;
    if flat {
        let export = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            export_document(&doc, options)
        })) {
            Ok(export) => export,
            Err(panic) => return Err(format!("export panicked: {}", panic_text(&panic))),
        };
        return Ok(flat_converted(&doc, export));
    }

    let parts = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        export_document_by_entity(&doc, options)
    })) {
        Ok(parts) => parts,
        Err(panic) => return Err(format!("export panicked: {}", panic_text(&panic))),
    };
    if parts.is_empty() {
        // A drawing with no drawable entity still answers with the flat
        // exporter's empty result, so the report says why nothing was written.
        let export = export_document(&doc, options);
        return Ok(flat_converted(&doc, export));
    }

    let mut children = Vec::new();
    let mut part_reports = Vec::new();
    let mut triangles = 0usize;
    let mut materials = 0usize;
    let mut skipped = 0usize;
    let mut fallbacks = 0usize;
    for (handle, export) in parts {
        triangles += export.report.triangle_count;
        materials += export.report.materials.len();
        skipped += export.report.skipped.len();
        fallbacks += export.report.fallbacks.len();
        let label = entity_label(&doc, handle);
        part_reports.push(json!({
            "handle": format!("{handle:?}"),
            "name": label,
            "triangle_count": export.report.triangle_count,
        }));
        children.push(AssemblyNode {
            name: label,
            glb: Some(export.glb),
            extras: Some(json!({ "handle": format!("{handle:?}") })),
            ..AssemblyNode::default()
        });
    }
    let root = AssemblyNode {
        name: path
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_string())
            .unwrap_or_else(|| "drawing".to_string()),
        children,
        ..AssemblyNode::default()
    };
    let glb =
        assemble_glb(&root).map_err(|error| format!("cannot assemble {}: {error}", root.name))?;
    Ok(Converted {
        glb,
        report: json!({
            "mode": "tree",
            "triangle_count": triangles,
            "materials": materials,
            "skipped": skipped,
            "fallbacks": fallbacks,
            "parts": part_reports,
        }),
        triangles,
        materials,
        skipped,
        fallbacks,
    })
}

fn flat_converted(doc: &CadDocument, export: GlbExport) -> Converted {
    let mut report =
        serde_json::from_str::<Value>(&export.report.to_json()).unwrap_or_else(|_| json!({}));
    if let Some(object) = report.as_object_mut() {
        object.insert("mode".to_string(), json!("flat"));
        object.insert("entity_count".to_string(), json!(doc.entities().count()));
    }
    Converted {
        glb: export.glb,
        report,
        triangles: export.report.triangle_count,
        materials: export.report.materials.len(),
        skipped: export.report.skipped.len(),
        fallbacks: export.report.fallbacks.len(),
    }
}

fn entity_label(doc: &CadDocument, handle: Handle) -> String {
    match doc.get_entity(handle) {
        Some(EntityType::Insert(insert)) => insert.block_name.clone(),
        Some(entity) => {
            let debug = format!("{entity:?}");
            let kind = debug.split('(').next().unwrap_or("entity");
            format!("{kind}#{handle}")
        }
        None => format!("{handle:?}"),
    }
}

fn panic_text(panic: &Box<dyn std::any::Any + Send>) -> String {
    panic
        .downcast_ref::<&str>()
        .map(|text| text.to_string())
        .or_else(|| panic.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".to_string())
}

fn write_outputs(output: &Path, glb: &[u8], report: &Value) -> Result<(), String> {
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("cannot create {}: {error}", parent.display()))?;
    }
    std::fs::write(output, glb)
        .map_err(|error| format!("cannot write {}: {error}", output.display()))?;
    let report_path = output.with_extension("report.json");
    std::fs::write(
        &report_path,
        serde_json::to_string_pretty(report).unwrap_or_default(),
    )
    .map_err(|error| format!("cannot write {}: {error}", report_path.display()))
}
