//! Capacity of a durable replay. A real write appends a single command under
//! the workshop lock (server) or after a local storage version check (browser).
use super::*;

pub(super) const EVENTS: usize = 1000;
pub(super) const WORK: usize = 160;
const INPUT: usize = 4 * 1024 * 1024;

// Count the compact on-reopen request, not the transport, audit columns or
// previews. Do this before Serde discards optional fields and defaults.
pub(crate) fn execute(value: Value) -> Result<Value> {
    let count = value["events"].as_array().map_or(0, Vec::len);
    let header = json!({"schema":"aps.workshop.v1","seed":value["seed"],
                        "method":"base","recorded":count,"events":[]});
    let bytes = serde_json::to_vec(&header).unwrap().len() - 2
        + serde_json::to_vec(&value["events"]).unwrap().len();
    let mut input: Workshop = serde_json::from_value(value).map_err(|e| e.to_string())?;
    input.replay_bytes = Some(bytes);
    // Completion-only writes can still reduce a legacy deficit. No other
    // command is allowed to spend the remaining completion allowance.
    input.finishes_only = input.events.get(input.recorded..).is_some_and(|events| {
        events
            .iter()
            .all(|event| matches!(event, Command::Finish { .. } | Command::FinishRun { .. }))
    });
    replay(input)
}

pub(super) fn calculation(state: &State, method: &str) -> Value {
    json!({
        "kernel":env!("CARGO_PKG_VERSION"), "initial_data":"workshop-0.25.3",
        "evaluation":if state.staffed() {"labor-v1"} else {"lateness-v1"},
        "method":method, "search_seed":SEARCH_SEED, "search_budget":SEARCH_BUDGET
    })
}

impl State {
    // The latest legal time, the longest wafer grade and each field's maximum
    // digit count give an upper bound, even for split or partially held lots.
    fn completion_commands(&self) -> Vec<Value> {
        self.work
            .iter()
            .filter(|w| w.start.is_some() && w.end.is_none() && self.physical(&w.id))
            .map(|w| {
                if let Some(run) = &w.run {
                    return self.runs[run].completion_sample();
                }
                let counts: Vec<_> = w
                    .spec
                    .outputs
                    .iter()
                    .map(|p| json!({"good":p.qty,"hold":p.qty,"scrap":p.qty}))
                    .collect();
                json!({"type":"finish","id":w.id,"at":MAX_MINUTE,"counts":counts})
            })
            .collect()
    }

    pub(super) fn history_capacity(
        &self,
        rows: &[ScheduleRow],
        count: usize,
        bytes: Option<usize>,
        protect: bool,
    ) -> Result<Value> {
        let finishes = self.completion_commands();
        let pending = finishes.len();
        let total = count + pending;
        // Commas between commands, plus the digit transition e.g. 999 -> 1000.
        let reserve = serde_json::to_vec(&finishes).unwrap().len() - 2
            + usize::from(count > 0 && pending > 0)
            + total.to_string().len()
            - count.to_string().len();
        if protect && total > EVENTS {
            return Err(format!("更新後の残りは{}件で、着手中の完了に{pending}件必要です。今回の操作は未登録です。記録を退避し、管理担当に連絡してください。",EVENTS-count));
        }
        if protect && bytes.is_some_and(|n| n + reserve > INPUT) {
            return Err(format!("再読込の上限4 MiBまでに完了用の{reserve}バイトを確保できません。今回の操作は未登録です。記録を退避し、管理担当に連絡してください。"));
        }
        let end = rows
            .iter()
            .filter_map(|r| r.b)
            .max()
            .unwrap_or(0)
            .max(self.clock);
        let held = self
            .lots
            .values()
            .filter(|lot| lot.counts.as_ref().is_some_and(|c| c.hold > 0))
            .count();
        Ok(json!({
            "max_work":WORK, "free_work":WORK.saturating_sub(self.work.len()),
            "max_events":EVENTS, "completion_events":pending, "free_events":EVENTS.saturating_sub(total),
            "max_bytes":INPUT, "replay_bytes":bytes,"completion_bytes":reserve,
            "free_bytes":bytes.map(|n|INPUT.saturating_sub(n+reserve)),
            "max_minutes":MAX_MINUTE,"planned_end":end,
            "outside_horizon":end>MAX_MINUTE || rows.iter().any(|r|r.reason==capacity::HORIZON_ERROR),
            "held_lots":held
        }))
    }

    // Only newly started work is checked here. A historical overrun must
    // never prevent reading the original records or recording a completion.
    pub(super) fn check_launch(&self, id: &str, run: bool) -> Result<()> {
        let w = self
            .work
            .iter()
            .find(|w| {
                if run {
                    w.run.as_deref() == Some(id)
                } else {
                    w.id == id
                }
            })
            .ok_or("着手した作業が見つかりません")?;
        let duration = w
            .actual
            .as_ref()
            .ok_or("着手時の割付がありません")?
            .duration(w.spec.minutes);
        check(w.start.is_some_and(|at|at+duration<=MAX_MINUTE),
              "着手すると標準の完了見込が31日を超えます。材料は未消費です。開始時刻と作業時間を確認してください")
    }
}
