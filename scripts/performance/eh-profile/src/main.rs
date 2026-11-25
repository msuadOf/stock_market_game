// Emit function body sizes and static instruction counts for paired WASM product builds.
use std::{collections::HashMap, env, error::Error, fs};
use wasmparser::{KnownCustom, Name, Operator, Parser, Payload, TypeRef};

fn main() -> Result<(), Box<dyn Error>> {
    let bytes = fs::read(env::args_os().nth(1).ok_or("expected WASM file")?)?;
    let mut imported = 0;
    let mut names = HashMap::new();
    let mut bodies = Vec::new();
    for payload in Parser::new(0).parse_all(&bytes) {
        match payload? {
            Payload::ImportSection(reader) => {
                for import in reader {
                    if matches!(import?.ty, TypeRef::Func(_)) {
                        imported += 1;
                    }
                }
            }
            Payload::CustomSection(section) => {
                if let KnownCustom::Name(subsections) = section.as_known() {
                    for item in subsections {
                        if let Name::Function(entries) = item? {
                            for entry in entries {
                                let entry = entry?;
                                names.insert(entry.index, entry.name);
                            }
                        }
                    }
                }
            }
            Payload::CodeSectionEntry(body) => {
                let mut pads = 0;
                let mut throws = 0;
                let mut calls = 0;
                let mut stores = 0;
                let mut ops = body.get_operators_reader()?;
                while !ops.eof() {
                    match ops.read()? {
                        Operator::TryTable { .. } | Operator::Try { .. } => pads += 1,
                        Operator::ThrowRef | Operator::Throw { .. } | Operator::Rethrow { .. } => {
                            throws += 1
                        }
                        Operator::Call { .. } | Operator::CallIndirect { .. } => calls += 1,
                        Operator::I32Store { .. }
                        | Operator::I64Store { .. }
                        | Operator::F32Store { .. }
                        | Operator::F64Store { .. }
                        | Operator::I32Store8 { .. }
                        | Operator::I32Store16 { .. }
                        | Operator::I64Store8 { .. }
                        | Operator::I64Store16 { .. }
                        | Operator::I64Store32 { .. } => stores += 1,
                        _ => {}
                    }
                }
                bodies.push((body.range(), pads, throws, calls, stores));
            }
            _ => {}
        }
    }
    println!("index\tstart\tend\tbytes\ttry\tthrow\tcall\tstore\tname");
    for (i, (range, pads, throws, calls, stores)) in bodies.into_iter().enumerate() {
        let index = imported + i as u32;
        let name = names.get(&index).copied().unwrap_or("");
        println!(
            "{index}\t{}\t{}\t{}\t{pads}\t{throws}\t{calls}\t{stores}\t{:#}",
            range.start,
            range.end,
            range.len(),
            rustc_demangle::demangle(name)
        );
    }
    Ok(())
}
