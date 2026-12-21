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
    let usage = "usage: optimizer_preview input.json [1..32]";
    let path = args.next().ok_or(usage)?;
    let limit = match args.next() {
        Some(n) => n.to_str().ok_or(usage)?.parse()?,
        None => 8,
    };
    if args.next().is_some() {
        return Err(usage.into());
    }
    let mut bytes = Vec::new();
    let max = 4 * 1024 * 1024;
    File::open(path)?.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err("input exceeds 4 MiB".into());
    }
    let comparison = optimizer::preview(serde_json::from_slice(&bytes)?, limit)?;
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
