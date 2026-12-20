#![forbid(unsafe_code)]
use std::{
    env,
    fs::File,
    io::{self, Read},
    process::ExitCode,
};
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let input: Box<dyn Read> = match args.next() {
        Some(name) => Box::new(File::open(name)?),
        None => Box::new(io::stdin().lock()),
    };
    if args.next().is_some() {
        return Err("usage: schedule-core [input.json]".into());
    }
    let mut buf = Vec::new();
    let limit = 4 * 1024 * 1024;
    input.take(limit + 1).read_to_end(&mut buf)?;
    if buf.len() as u64 > limit {
        return Err("input exceeds 4 MiB".into());
    }
    let req = serde_json::from_slice(&buf)?;
    let output = schedule_core::solve(&req)?;
    serde_json::to_writer(io::stdout().lock(), &output)?;
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("schedule-core: {e}");
            ExitCode::from(2)
        }
    }
}
