//! Offline trial, with no journal write or change to the production CLI.
#![forbid(unsafe_code)]
use schedule_core::production::optimizer;
use std::{
    env,
    fs::File,
    io::{self, Read},
    process::ExitCode,
};

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let usage = "usage: optimizer_preview input.json [1..32 [--protect [--resequence] [ORDER=MINUTES ...]]]";
    let path = args.next().ok_or(usage)?;
    let limit = match args.next() {
        Some(n) => n.to_str().ok_or(usage)?.parse()?,
        None => 8,
    };
    let protect = match args.next() {
        None => false,
        Some(arg) if arg == "--protect" => true,
        _ => return Err(usage.into()),
    };
    let mut args = args.peekable();
    let resequence = args.next_if(|arg| arg == "--resequence").is_some();
    let raw: Vec<_> = args.collect();
    let mut targets = vec![];
    for arg in &raw {
        let (id, minutes) = arg.to_str().and_then(|s| s.rsplit_once('=')).ok_or(usage)?;
        targets.push((id, minutes.parse::<u64>()?));
    }
    let mut bytes = Vec::new();
    let max = 4 * 1024 * 1024;
    File::open(path)?.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err("input exceeds 4 MiB".into());
    }
    let input = serde_json::from_slice(&bytes)?;
    let comparison = if protect {
        optimizer::delivery::preview(input, limit, &targets, resequence, || false)?
    } else {
        optimizer::preview(input, limit)?
    };
    serde_json::to_writer_pretty(io::stdout().lock(), &comparison)?;
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("optimizer_preview: {e}");
            ExitCode::from(2)
        }
    }
}
