//! Bounded search for a useful sequence, never an alternate plan decoder.
//! Project an ordering into ordinary overrides and let the parent replay them.
use super::*;

const WIDTH: usize = 10;
const BUDGET: usize = 60_000;

struct Task<'a> {
    index: usize,
    group: usize,
    resource: &'a Assignment,
    lanes: Vec<usize>,
    predecessors: Vec<usize>,
    ready: u64,
    until: u64,
    minutes: u64,
    latest_end: u64,
    unavailable: Vec<[u64; 2]>,
}

struct Shipment {
    due: u64,
    shipping: u64,
    outside_end: u64,
}

#[derive(Clone, Copy)]
struct Slot {
    task: usize,
    lane: usize,
    a: u64,
    b: u64,
}

fn shared(x: &Assignment, y: &Assignment) -> bool {
    (x.tool.is_some() && x.tool == y.tool) || (x.worker.is_some() && x.worker == y.worker)
}

struct Block<'a> {
    rules: &'a Rules,
    tasks: Vec<Task<'a>>,
    groups: Vec<Shipment>,
    calendar: Vec<Vec<[u64; 2]>>,
    reserved: Vec<Vec<(u64, &'a str)>>,
    reference: (usize, u64),
}

// Merge overlapping closures before using the kernel's interval lookup.
fn merge(intervals: &mut Vec<[u64; 2]>) {
    intervals.sort_unstable();
    intervals.dedup_by(|next, prev| {
        if next[0] > prev[1] {
            return false;
        }
        prev[1] = prev[1].max(next[1]);
        true
    });
}

fn block<'a>(state: &'a State, plan: &'a Plan, caps: &BTreeMap<String, u64>) -> Option<Block<'a>> {
    let rules = state.rules.as_ref()?;
    if plan.score.unknown + plan.score.blocked > 0
        || plan.score.late == 0
        || plan.schedule.iter().any(|r| r.assignment.team.is_some())
    {
        return None;
    }
    let mut eligible = vec![];
    let mut keys = vec![];
    for (index, w) in state.work.iter().enumerate() {
        let r = &plan.schedule[index];
        let key = w.order.clone().unwrap_or_else(|| format!("#{}", w.ticket));
        if r.status == "pending"
            && !r.locked
            && w.start.is_none()
            && w.run.is_none()
            && !state.cutting.contains(&w.id)
            && !rules.overrides.iter().any(|o| o.id == w.id)
        {
            eligible.push((plan.orders.get(&key)?.margin?, index));
        }
        keys.push(key);
    }
    eligible.sort_unstable();
    if eligible.first()?.0 >= 0 {
        return None;
    }
    let mut chosen: Vec<_> = eligible.into_iter().take(WIDTH).map(|(_, i)| i).collect();
    chosen.sort_unstable();
    let positions: BTreeMap<_, _> = plan
        .schedule
        .iter()
        .enumerate()
        .map(|(i, r)| (&r.id, i))
        .collect();
    let mut calendar = state.calendar();
    let mut reserved = vec![vec![]; calendar.len()];
    let people = rules.calendars();
    let mut tasks = vec![];
    let mut groups = vec![];
    let mut by_order = BTreeMap::new();
    let mut reference = (0, 0);
    for &i in &chosen {
        let w = &state.work[i];
        let row = &plan.schedule[i];
        let (key, due, shipping) = state.labor_due(w);
        let old = delay(plan.orders.get(&key)?)?;
        let group = *by_order.entry(key.clone()).or_insert_with(|| {
            groups.push(Shipment {
                due,
                shipping,
                outside_end: 0,
            });
            reference.0 += usize::from(old > 0);
            reference.1 += old;
            groups.len() - 1
        });
        let (from, until) = state.part_window(w);
        let mut ready = state.clock.max(w.not_before).max(from);
        let mut predecessors = vec![];
        for input in &w.inputs {
            if let Some(id) = input.strip_prefix('@') {
                ready = ready.max(state.supply_time(id).ok()?);
            }
            if let Some(id) = &state.lots.get(input)?.producer {
                let p = *positions.get(id)?;
                match chosen.binary_search(&p) {
                    Ok(k) => predecessors.push(k),
                    Err(_) => ready = ready.max(plan.schedule[p].b?),
                }
            }
        }
        let unavailable = row
            .assignment
            .worker
            .as_deref()
            .and_then(|id| people.get(id))
            .cloned()
            .unwrap_or_default();
        tasks.push(Task {
            index: i,
            group,
            resource: &row.assignment,
            lanes: state.eligible(w),
            predecessors,
            ready,
            until,
            minutes: row.b?.checked_sub(row.a? + row.assignment.setup)?,
            latest_end: (due + caps[&key]).checked_sub(shipping)?,
            unavailable,
        });
    }
    // Outside operations reserve their reference slots. Replay may still move
    // unpinned work, so the estimate cannot be used for acceptance.
    for (i, row) in plan.schedule.iter().enumerate() {
        if chosen.binary_search(&i).is_ok() {
            continue;
        }
        let (a, b) = (row.a?, row.b?);
        if let Some(&g) = by_order.get(&keys[i]) {
            groups[g].outside_end = groups[g].outside_end.max(b);
        }
        for input in &state.work[i].inputs {
            if let Some(id) = &state.lots.get(input)?.producer {
                if let Ok(k) = chosen.binary_search(positions.get(id)?) {
                    tasks[k].latest_end = tasks[k].latest_end.min(a);
                }
            }
        }
        if state.physical(&row.id) {
            let lane = row.assignment.lane;
            calendar[lane].push([a, b]);
            reserved[lane].push((b, row.assignment.family.as_str()));
            for t in &mut tasks {
                if shared(t.resource, &row.assignment) {
                    t.unavailable.push([a, b]);
                }
            }
        }
    }
    for lane in &mut calendar {
        merge(lane);
    }
    for lane in &mut reserved {
        lane.sort_unstable();
    }
    for t in &mut tasks {
        merge(&mut t.unavailable);
    }
    // Propagate the latest feasible completion along the material edges.
    for k in (0..tasks.len()).rev() {
        let latest = tasks[k].latest_end.checked_sub(tasks[k].minutes)?;
        for p in tasks[k].predecessors.clone() {
            tasks[p].latest_end = tasks[p].latest_end.min(latest);
        }
    }
    Some(Block {
        rules,
        tasks,
        groups,
        calendar,
        reserved,
        reference,
    })
}

impl Block<'_> {
    fn place(&self, placed: &[Slot], task: usize, lane: usize) -> Option<Slot> {
        let t = &self.tasks[task];
        let mut a = t.ready;
        let mut previous = None;
        for s in placed {
            let other = self.tasks[s.task].resource;
            if lane == s.lane {
                previous = Some((s.b, other.family.as_str()));
            }
            if lane == s.lane || shared(t.resource, other) || t.predecessors.contains(&s.task) {
                a = a.max(s.b);
            }
        }
        loop {
            let history = &self.reserved[lane];
            let past = history.partition_point(|&(end, _)| end <= a);
            let last = history[..past]
                .last()
                .copied()
                .max(previous)
                .map(|(_, family)| family);
            let duration = t.minutes + self.rules.setup(lane, last, &t.resource.family);
            if a >= t.until || a + t.minutes > t.latest_end {
                return None;
            }
            if a + duration > t.latest_end {
                // A reservation can change the family before our deadline.
                a = history.get(past)?.0;
                continue;
            }
            // Find the first collision and step only to its end. A reservation
            // may change the previous family and shorten the setup afterwards.
            let mut resume = a;
            for windows in [&self.calendar[lane], &t.unavailable] {
                let next = windows.partition_point(|w| w[1] <= a);
                if let Some(&[start, end]) = windows.get(next) {
                    if start < a + duration {
                        resume = resume.max(end);
                    }
                }
            }
            if a == resume {
                return Some(Slot {
                    task,
                    lane,
                    a,
                    b: a + duration,
                });
            }
            a = resume;
        }
    }

    fn score(&self, placed: &[Slot]) -> (usize, u64) {
        let mut finish = [0; WIDTH];
        for s in placed {
            let g = self.tasks[s.task].group;
            finish[g] = finish[g].max(s.b);
        }
        let mut score = (0, 0);
        for (g, &end) in self.groups.iter().zip(&finish) {
            let late = (g.outside_end.max(end) + g.shipping).saturating_sub(g.due);
            score.0 += usize::from(late > 0);
            score.1 += late;
        }
        score
    }
}

struct Search {
    tried: usize,
    capped: bool,
    best: (usize, u64),
    target: Vec<Slot>,
    path: Vec<Slot>,
}

impl Search {
    fn visit(&mut self, block: &Block, used: u16, cancel: &mut impl FnMut() -> bool) -> Result<()> {
        // Each group finish is monotone down this branch.
        let bound = block.score(&self.path);
        if bound >= self.best {
            return Ok(());
        }
        if self.path.len() == block.tasks.len() {
            self.best = bound;
            self.target.clone_from(&self.path);
            return Ok(());
        }
        for (k, t) in block.tasks.iter().enumerate() {
            if used & (1 << k) != 0 || t.predecessors.iter().any(|&p| used & (1 << p) == 0) {
                continue;
            }
            for &lane in &t.lanes {
                if self.tried == BUDGET {
                    self.capped = true;
                    return Ok(());
                }
                self.tried += 1;
                if self.tried.is_multiple_of(128) {
                    check(!cancel(), STOP)?;
                }
                let Some(s) = block.place(&self.path, k, lane) else {
                    continue;
                };
                // Eliminate equivalent interleavings on independent machines.
                if self.path.last().is_some_and(|p| (s.a, k) < (p.a, p.task)) {
                    continue;
                }
                self.path.push(s);
                self.visit(block, used | (1 << k), cancel)?;
                self.path.pop();
                if self.capped {
                    return Ok(());
                }
            }
        }
        Ok(())
    }
}

fn hints<'a>(
    state: &'a State,
    plan: &Plan,
    block: &Block,
    mut target: Vec<Slot>,
    priority: bool,
) -> Vec<Candidate<'a>> {
    if target.is_empty() {
        return vec![];
    }
    // A priority trial favors the leading jobs on the busiest lane. Never
    // introduce it over an operator's edit or an existing commitment.
    let mut urgent = BTreeSet::new();
    if priority
        && block.rules.overrides.is_empty()
        && plan
            .schedule
            .iter()
            .all(|r| !r.locked && r.status == "pending")
    {
        let mut queues = vec![Vec::new(); block.calendar.len()];
        for s in &target {
            queues[s.lane].push(s.task);
        }
        if let Some(queue) = queues.iter_mut().rev().max_by_key(|q| q.len()) {
            queue.pop();
            urgent.extend(queue.iter().copied());
        }
    }
    target.sort_by_key(|s| s.task);
    let mut result: Vec<Candidate> = vec![];
    for kind in [
        "block_start",
        "block_lane",
        "block_joint",
        "block_hold",
        "block_full",
        "block_priority",
    ] {
        if kind == "block_priority" && urgent.is_empty() {
            continue;
        }
        let mut edits = vec![];
        for s in &target {
            let t = &block.tasks[s.task];
            let row = &plan.schedule[t.index];
            let lane = match kind {
                "block_start" => None,
                "block_hold" | "block_full" => (t.lanes.len() > 1).then_some(s.lane),
                _ => (row.assignment.lane != s.lane).then_some(s.lane),
            };
            let earliest = match kind {
                "block_lane" | "block_priority" => None,
                "block_full" => (s.a > 0).then_some(s.a),
                _ => (Some(s.a) > row.a).then_some(s.a),
            };
            let urgent = (kind == "block_priority" && urgent.contains(&s.task)).then_some(true);
            if lane.is_some() || earliest.is_some() || urgent.is_some() {
                edits.push(Edit {
                    id: &state.work[t.index].id,
                    lane,
                    earliest,
                    urgent,
                });
            }
        }
        if !edits.is_empty() && !result.iter().any(|c| c.edits == edits) {
            result.push(Candidate { kind, edits });
        }
    }
    result
}

pub(super) fn suggest<'a>(
    state: &'a State,
    plan: &Plan,
    caps: &BTreeMap<String, u64>,
    priority: bool,
    cancel: &mut impl FnMut() -> bool,
) -> Result<(Vec<Candidate<'a>>, Value)> {
    let mut report = json!({"version":"setup-block-v1", "allow_priority":priority,
        "jobs":[], "budget":BUDGET,"visited":0,"capped":false,"candidates":0});
    let Some(block) = block(state, plan, caps) else {
        return Ok((vec![], report));
    };
    let mut search = Search {
        tried: 0,
        capped: false,
        best: block.reference,
        target: vec![],
        path: vec![],
    };
    search.visit(&block, 0, cancel)?;
    let options = hints(state, plan, &block, search.target, priority);
    report["jobs"] = json!(block
        .tasks
        .iter()
        .map(|t| &state.work[t.index].id)
        .collect::<Vec<_>>());
    report["visited"] = json!(search.tried);
    report["capped"] = json!(search.capped);
    report["candidates"] = json!(options.len());
    Ok((options, report))
}
