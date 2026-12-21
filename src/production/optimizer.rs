//! Opt-in comparison of machine changes. No command is appended to
//! the workshop journal, and no existing scheduling method changes meaning.
use super::*;
pub mod delivery;

const MAX_TRIALS: usize = 32;

// Field order is the recovery panel's lexicographic order (app/planning.js).
#[derive(Default, Serialize, PartialEq, Eq, PartialOrd, Ord)]
struct Objective {
    unknown: usize,
    blocked: usize,
    late: usize,
    minutes: u64,
    changed: usize,
    setup: u64,
}

#[derive(Serialize)]
struct Estimate {
    eta: Option<u64>,
    margin: Option<i64>,
}

#[derive(Serialize)]
struct Plan {
    method: String,
    score: Objective,
    late_operations: usize,
    operation_minutes: u64,
    workforce_total: Option<u64>,
    finish: Option<u64>,
    orders: BTreeMap<String, Estimate>,
    schedule: Vec<ScheduleRow>,
}

fn changed(a: &ScheduleRow, b: &ScheduleRow) -> bool {
    (a.a, a.b, &a.assignment) != (b.a, b.b, &b.assignment)
}

impl Plan {
    fn evaluate(state: &State, method: &str, reference: Option<&Self>) -> Result<Self> {
        let schedule = state.schedule(method)?;
        check(
            state.missing_workers().is_empty() && state.forecasts_fit_calendars(&schedule),
            "勤務帯、着手中の担当者と終了見込み、31日以内の空きを確認してください",
        )?;
        let mrp = state.material_requirements(&schedule, None, None)?;
        let delivery = state.delivery_report(&schedule, method, None, &mrp, None)?;
        let mut score = Objective::default();
        let mut orders = BTreeMap::new();
        for (id, eta, margin) in delivery.estimates() {
            match margin {
                None => score.unknown += 1,
                Some(m) if m < 0 => {
                    score.late += 1;
                    score.minutes += m.unsigned_abs();
                }
                _ => {}
            }
            orders.insert(id.to_owned(), Estimate { eta, margin });
        }
        let mut late_operations = 0;
        let mut operation_minutes = 0;
        for (w, row) in state.work.iter().zip(&schedule) {
            if row.a.is_none() {
                score.blocked += 1;
            }
            if row.status == "pending" && state.physical(&w.id) {
                score.setup += row.assignment.setup;
            }
            if let Some(b) = row.b.filter(|&b| b > w.due) {
                late_operations += 1;
                operation_minutes += b - w.due;
            }
        }
        if let Some(old) = reference {
            check(
                old.schedule.len() == schedule.len() && old.orders.keys().eq(orders.keys()),
                "試算中に対象が変わりました",
            )?;
            for (before, after) in old.schedule.iter().zip(&schedule) {
                check(
                    before.id == after.id && !(before.a.is_some() && after.a.is_none()),
                    "割付済みの作業を未割付にできません",
                )?;
                if changed(before, after) {
                    check(
                        !before.locked && !matches!(before.status, "running" | "done"),
                        "固定・着手済み作業の割付は変更できません",
                    )?;
                    score.changed += 1;
                }
            }
            check(
                old.orders
                    .iter()
                    .all(|(id, o)| o.eta.is_none() || orders[id].eta.is_some()),
                "納入見込みのある製番を未定にできません",
            )?;
        }
        Ok(Self {
            method: method.to_owned(),
            score,
            late_operations,
            operation_minutes,
            workforce_total: state.staff_report(&schedule).map(|m| m.total),
            finish: schedule.iter().filter_map(|r| r.b).max(),
            orders,
            schedule,
        })
    }

    // Consider other orders as well: an on-time job may occupy the bottleneck.
    fn alternatives(&self, state: &State) -> Vec<(usize, usize)> {
        let mut moves = Vec::new();
        for (i, (w, row)) in state.work.iter().zip(&self.schedule).enumerate() {
            if w.start.is_some() || w.run.is_some() || row.locked || state.cutting.contains(&w.id) {
                continue;
            }
            let lanes = state.eligible(w);
            if lanes.len() < 2 {
                continue;
            }
            let key = w.order.clone().unwrap_or_else(|| format!("#{}", w.ticket));
            let margin = self.orders.get(&key).and_then(|o| o.margin);
            for lane in lanes {
                if lane != row.assignment.lane {
                    moves.push((margin, i, lane));
                }
            }
        }
        moves.sort_unstable();
        moves.into_iter().map(|(_, i, lane)| (i, lane)).collect()
    }
}

#[derive(Serialize, PartialEq)]
struct Edit<'a> {
    id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    lane: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    earliest: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    urgent: Option<bool>,
}

fn lane_edit(state: &State, (i, lane): (usize, usize)) -> Edit<'_> {
    Edit {
        id: &state.work[i].id,
        lane: Some(lane),
        earliest: None,
        urgent: None,
    }
}

fn trial(state: &State, method: &str, current: &Plan, edits: &[Edit<'_>]) -> Result<Plan> {
    let mut rules = state.rules.clone().ok_or("設備条件がありません")?;
    for edit in edits {
        if edit.earliest.is_some() || edit.urgent.is_some() {
            rules.trial_timing(
                edit.id,
                edit.earliest.unwrap_or(0),
                edit.urgent.unwrap_or(false),
            )?;
        }
        if let Some(lane) = edit.lane {
            rules.set_trial_lane(edit.id, lane)?;
        }
    }
    // Validate the whole set once, against the original approved rules.
    let mut copy = state.clone();
    copy.apply(Command::Rules {
        rules: Box::new(rules),
    })?;
    Plan::evaluate(&copy, method, Some(current))
}

#[derive(Serialize)]
struct Proposal {
    #[serde(flatten)]
    plan: Plan,
    #[serde(flatten)]
    action: Value,
    changed_jobs: Vec<String>,
    affected_orders: Vec<Value>,
}

impl Proposal {
    fn new(current: &Plan, plan: Plan, action: Value) -> Self {
        let changed_jobs = current
            .schedule
            .iter()
            .zip(&plan.schedule)
            .filter(|(a, b)| changed(a, b))
            .map(|(a, _)| a.id.clone())
            .collect();
        let mut affected_orders = vec![];
        for (id, before) in &current.orders {
            let after = &plan.orders[id];
            if before.eta != after.eta {
                affected_orders.push(json!({"id":id, "before":before, "after":after}));
            }
        }
        Self {
            plan,
            action,
            changed_jobs,
            affected_orders,
        }
    }
}

fn reference(input: &mut Workshop, limit: usize) -> Result<(State, Plan)> {
    check(
        (1..=MAX_TRIALS).contains(&limit),
        "設備の試算数は1〜32件にしてください",
    )?;
    check(
        input.preview.is_none() && input.mrp_preview.is_none() && input.cut_preview.is_none(),
        "他の試算を終了してから設備を比較してください",
    )?;
    let state = restore(input)?.state;
    let current = Plan::evaluate(&state, &input.method, None)?;
    Ok((state, current))
}

/// Compare the requested plan with registration order and up to `limit`
/// independent machine choices. The normal CLI and the event log never
/// invoke this function, even when replaying an older confirmed schedule.
pub fn preview(mut input: Workshop, limit: usize) -> Result<Value> {
    let revision = input.events.len();
    let (state, current) = reference(&mut input, limit)?;
    let method = &input.method;
    let moves = current.alternatives(&state);
    let mut guarded: Option<Proposal> = None;
    let mut tradeoff: Option<Proposal> = None;
    let mut rejected = vec![];
    // Registration order is a separate fallback, never silently combined
    // with a machine edit. Per-operation improvements can hurt a shipment.
    let compare_base = method != "base";
    let candidates = compare_base
        .then_some(None)
        .into_iter()
        .chain(moves.iter().take(limit).copied().map(Some));
    for change in candidates {
        let result = match change {
            None => Plan::evaluate(&state, "base", Some(&current)),
            Some(edit) => trial(&state, method, &current, &[lane_edit(&state, edit)]),
        };
        let edit = change.map(|(i, lane)| json!({"id": state.work[i].id, "lane": lane}));
        let plan = match result {
            Err(reason) => {
                rejected.push(json!({"override": edit, "reason": reason}));
                continue;
            }
            Ok(p) => p,
        };
        // Keep the best plan in each class. Both recommendations use
        // exactly the same trials, without another solve or a cost switch.
        let slot = if plan.score.late <= current.score.late
            && plan.score.minutes <= current.score.minutes
        {
            &mut guarded
        } else {
            &mut tradeoff
        };
        if plan.score < current.score
            && slot
                .as_ref()
                .is_none_or(|previous| plan.score < previous.plan.score)
        {
            *slot = Some(Proposal::new(&current, plan, json!({"override":edit})));
        }
    }
    let best = guarded
        .iter()
        .chain(&tradeoff)
        .min_by(|a, b| a.plan.score.cmp(&b.plan.score));
    Ok(json!({
        "schema":"aps.optimizer.preview.v1", "engine": env!("CARGO_PKG_VERSION"),
        "objective":"delivery-v1", "revision":revision, "seed":input.seed,
        "search_seed":SEARCH_SEED, "search_budget":SEARCH_BUDGET,
        "compared_base":compare_base, "lane_limit":limit,
        "available":moves.len(), "tried":moves.len().min(limit), "truncated":moves.len()>limit,
        "rejected":rejected, "current":current, "proposal":best, "guarded":guarded,
    }))
}
