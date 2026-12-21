//! Read-only search with a separate lateness ceiling for each shipment.
//! All edits in a candidate must replay as a single ordinary rules change.
use super::*;
mod blocks;

const STOP: &str = "納期の試算を中止しました";

type Move = (usize, usize);

struct Candidate<'a> {
    kind: &'static str,
    edits: Vec<Edit<'a>>,
}

// Interleave the three neighborhoods. Pairing nearby entries first favors
// tight deadlines without materializing the quadratic set of pairs.
fn machines<'a>(
    state: &'a State,
    current: &Plan,
    moves: &[Move],
    limit: usize,
) -> Vec<Candidate<'a>> {
    let mut list = Vec::new();
    if current.method != "base" {
        list.push(Candidate {
            kind: "base",
            edits: vec![],
        });
    }
    let mut occupants: BTreeMap<usize, BTreeSet<usize>> = BTreeMap::new();
    for &(i, _) in moves {
        let row = &current.schedule[i];
        if row.a.is_some() {
            occupants.entry(row.assignment.lane).or_default().insert(i);
        }
    }
    let mut pairs = (1..moves.len())
        .flat_map(|gap| moves.iter().zip(&moves[gap..]))
        .filter(|(a, b)| a.0 != b.0)
        .map(|(&a, &b)| Candidate {
            kind: "pair",
            edits: vec![lane_edit(state, a), lane_edit(state, b)],
        });
    for &edit in moves {
        if list.len() >= limit {
            break;
        }
        list.push(Candidate {
            kind: "single",
            edits: vec![lane_edit(state, edit)],
        });
        let (_, dst) = edit;
        if let Some(others) = occupants.get(&dst) {
            // A lane agreement is not a time pin. The regular decoder may
            // resequence occupants, but cannot silently send them elsewhere.
            let mut edits = vec![lane_edit(state, edit)];
            edits.extend(others.iter().map(|&i| lane_edit(state, (i, dst))));
            list.push(Candidate {
                kind: "retain",
                edits,
            });
        }
        if let Some(pair) = pairs.next() {
            list.push(pair);
        }
    }
    list.extend(pairs.take(limit.saturating_sub(list.len())));
    list.truncate(limit);
    list
}

// Try making room for the next operation on a lane. The tentative window
// ignores setup, crew and tool availability. Only the normal replay decides
// the actual times and whether any shipment benefits.
fn starts<'a>(state: &'a State, current: &Plan, limit: usize) -> Vec<Candidate<'a>> {
    let Some(rules) = &state.rules else {
        return vec![];
    };
    let mut lanes = BTreeMap::<usize, Vec<usize>>::new();
    let mut ends = BTreeMap::new();
    for (i, row) in current.schedule.iter().enumerate() {
        if let Some(b) = row.b {
            ends.insert(&row.id, b);
            if state.physical(&row.id) {
                lanes.entry(row.assignment.lane).or_default().push(i);
            }
        }
    }
    let closed = state.calendar();
    let mut list = vec![];
    for (lane, mut jobs) in lanes {
        jobs.sort_by_key(|&i| current.schedule[i].a);
        let mut free = state.clock;
        for pair in jobs.windows(2) {
            let (i, j) = (pair[0], pair[1]);
            let (first, next) = (&state.work[i], &state.work[j]);
            let (a, b) = (&current.schedule[i], &current.schedule[j]);
            let (Some(first_start), Some(first_end), Some(next_start), Some(next_end)) =
                (a.a, a.b, b.a, b.b)
            else {
                continue;
            };
            let previous_end = free;
            free = free.max(first_end);
            if [i, j].into_iter().any(|k| {
                let w = &state.work[k];
                current.schedule[k].locked
                    || w.start.is_some()
                    || w.run.is_some()
                    || state.cutting.contains(&w.id)
                    || rules.overrides.iter().any(|o| o.id == w.id)
            }) || (first.order == next.order
                && (first.order.is_some() || first.ticket == next.ticket))
            {
                continue;
            }
            let mut ready = previous_end
                .max(next.not_before)
                .max(state.part_window(next).0);
            for key in &next.inputs {
                if let Some(id) = key.strip_prefix('@') {
                    if let Ok(receipt) = state.supply_time(id) {
                        ready = ready.max(receipt);
                    }
                }
                if let Some(producer) = &state.lots[key].producer {
                    if let Some(&end) = ends.get(producer) {
                        ready = ready.max(end);
                    }
                }
            }
            let Some(work) = next_end.checked_sub(next_start + b.assignment.setup) else {
                continue;
            };
            let Some(start) = capacity::fits(&closed[lane], ready, work) else {
                continue;
            };
            let earliest = (start + work).min(first_end);
            if earliest <= first_start || earliest >= MAX_MINUTE {
                continue;
            }
            for keep in [false, true] {
                if keep && state.eligible(first).len() < 2 {
                    continue;
                }
                list.push(Candidate {
                    kind: if keep { "defer_here" } else { "defer" },
                    edits: vec![Edit {
                        id: &first.id,
                        lane: keep.then_some(lane),
                        earliest: Some(earliest),
                        urgent: None,
                    }],
                });
                if list.len() == limit {
                    return list;
                }
            }
        }
    }
    list
}

fn candidates<'a>(
    state: &'a State,
    current: &Plan,
    limit: usize,
    allow_starts: bool,
) -> Vec<Candidate<'a>> {
    let machines = machines(state, current, &current.alternatives(state), limit);
    if !allow_starts {
        return machines;
    }
    let mut machines = machines.into_iter();
    let mut starts = starts(state, current, limit).into_iter();
    let mut options = vec![];
    while options.len() < limit && (machines.len() > 0 || starts.len() > 0) {
        options.extend(machines.by_ref().take(3));
        options.extend(starts.by_ref().take(2));
    }
    options.truncate(limit);
    options
}

fn delay(order: &Estimate) -> Option<u64> {
    order.margin.map(|m| m.min(0).unsigned_abs())
}

fn limits(current: &Plan, targets: &[(&str, u64)]) -> Result<BTreeMap<String, u64>> {
    let mut limits: BTreeMap<_, _> = current
        .orders
        .iter()
        .map(|(id, o)| (id.clone(), delay(o).unwrap_or(0)))
        .collect();
    let mut seen = BTreeSet::new();
    for &(id, cap) in targets {
        let ceiling = limits
            .get_mut(id)
            .ok_or_else(|| format!("納期を指定する製番がありません　{id}"))?;
        check(seen.insert(id), "同じ製番の遅れ上限を複数指定できません")?;
        *ceiling = (*ceiling).min(cap);
    }
    Ok(limits)
}

fn violations(plan: &Plan, limits: &BTreeMap<String, u64>) -> Vec<Value> {
    let mut failed = vec![];
    for (id, &cap) in limits {
        let minutes = delay(&plan.orders[id]);
        if minutes.is_none_or(|t| t > cap) {
            failed.push(json!({"id":id, "minutes":minutes, "limit":cap}));
        }
    }
    failed
}

/// Compare at most `limit` alternatives (1..=32, including registration order).
/// Optional (order ID, minutes) targets can only tighten the default ceilings.
/// Setting `allow_starts` also tests new lower bounds on unedited operations.
/// Cancellation is cooperative between solves and never returns a partial plan.
pub fn preview(
    input: Workshop,
    limit: usize,
    targets: &[(&str, u64)],
    allow_starts: bool,
    cancelled: impl FnMut() -> bool,
) -> Result<Value> {
    compare(input, limit, targets, allow_starts, None, cancelled)
}

/// Reorder a bounded set of operations, then replay the resulting hints.
/// The optional priority edit is disabled unless separately requested.
pub fn preview_blocks(
    input: Workshop,
    limit: usize,
    targets: &[(&str, u64)],
    allow_priority: bool,
    cancelled: impl FnMut() -> bool,
) -> Result<Value> {
    compare(input, limit, targets, true, Some(allow_priority), cancelled)
}

fn compare(
    mut input: Workshop,
    limit: usize,
    targets: &[(&str, u64)],
    allow_starts: bool,
    block_priority: Option<bool>,
    mut cancelled: impl FnMut() -> bool,
) -> Result<Value> {
    check(!cancelled(), STOP)?;
    let revision = input.events.len();
    let (state, current) = reference(&mut input, limit)?;
    let caps = limits(&current, targets)?;
    let (mut options, block) = match block_priority {
        None => (vec![], None),
        Some(priority) => {
            check(!cancelled(), STOP)?;
            let (hints, report) =
                blocks::suggest(&state, &current, &caps, priority, &mut cancelled)?;
            (hints, Some(report))
        }
    };
    options.extend(candidates(&state, &current, limit + 1, allow_starts));
    let mut trials = vec![];
    let mut best: Option<Proposal> = None;
    let mut best_tie = (false, 0);
    for candidate in options.iter().take(limit) {
        check(!cancelled(), STOP)?;
        let edits = &candidate.edits;
        let method = if edits.is_empty() {
            "base"
        } else {
            &input.method
        };
        let result = if edits.is_empty() {
            Plan::evaluate(&state, method, Some(&current))
        } else {
            trial(&state, method, &current, edits)
        };
        let action = json!({"trial":trials.len(), "kind":candidate.kind, "overrides":edits});
        let mut record = action.clone();
        record["method"] = json!(method);
        match result {
            Err(reason) => record["error"] = json!(reason),
            Ok(plan) => {
                let failed = violations(&plan, &caps);
                record["score"] = json!(plan.score);
                record["violations"] = json!(failed);
                let tie = (edits.iter().any(|e| e.urgent == Some(true)), edits.len());
                if failed.is_empty()
                    && plan.score < current.score
                    && best
                        .as_ref()
                        .is_none_or(|p| (&plan.score, tie) < (&p.plan.score, best_tie))
                {
                    best_tie = tie;
                    best = Some(Proposal::new(&current, plan, action));
                }
            }
        }
        trials.push(record);
    }
    check(!cancelled(), STOP)?;
    let mut result = json!({
        "schema":"aps.optimizer.delivery.v1", "engine":env!("CARGO_PKG_VERSION"),
        "objective":"order-delay-v1", "revision":revision, "seed":input.seed,
        "search_seed":SEARCH_SEED, "search_budget":SEARCH_BUDGET,
        "limits":caps, "current_violations":violations(&current,&caps),
        "allow_starts":allow_starts,"trial_limit":limit, "tried":trials.len(), "truncated":options.len()>limit,
        "trials":trials, "current":current, "proposal":best
    });
    if let Some(report) = block {
        result["block"] = report;
    }
    Ok(result)
}
