//! Assignment heuristic for the existing GA/SA decoder. Reserve locked and
//! running operations first, then price feasible qualified teams for each phase.
use super::*;

fn incremental(w: &Worker, policy: &LaborPolicy, a: u64, b: u64, booked: &[Period]) -> u64 {
    let p = pay(w, policy, a, b);
    let mut fee = p[0] + p[1];
    for &[x, y] in booked {
        if x < b && a < y {
            let q = pay(w, policy, x.max(a), y.min(b));
            fee -= q[0] + q[1];
        }
    }
    fee
}

#[derive(Default)]
struct Availability {
    occupied: Vec<Period>,
    exclusive: Vec<Period>,
    monitor: Vec<Period>,
}
impl Availability {
    fn new(w: &Worker, book: &[Booking], off: &[Period]) -> Self {
        let occupied = occupied(book);
        let mut exclusive = off.to_vec();
        exclusive.extend_from_slice(&occupied);
        let mut monitor = off.to_vec();
        monitor.extend(busy(book, w.capacity(), w.capacity()));
        Self {
            occupied,
            exclusive: merge(exclusive),
            monitor: merge(monitor),
        }
    }
    fn opening(&self, cursor: u64, shared: bool) -> std::result::Result<u64, u64> {
        let stops = if shared {
            &self.monitor
        } else {
            &self.exclusive
        };
        match stops.get(stops.partition_point(|w| w[1] <= cursor)) {
            Some(&[a, b]) if a <= cursor => Err(b),
            Some(t) => Ok(t[0]),
            None => Ok(MAX_MINUTE),
        }
    }
}
struct Step<'a> {
    num: usize,
    minimum: u64,
    skill: &'a str,
    phase: u8,
    a: u64,
    b: u64,
    shared: bool,
    rotate: bool,
    speed: Option<u64>,
    lead: Option<&'a str>,
}
struct CandidateTeam {
    data: Assignment,
    slot: Slot,
    fee: u64,
}
struct Pattern<'a> {
    load: u64,
    unload: u64,
    counts: [usize; 3],
    minimum: [u64; 3],
    skills: [&'a str; 3],
    monitor: bool,
    rotate: bool,
    whole: bool,
    lead: Option<&'a str>,
    speeds: Vec<u64>,
    scaled: bool,
}
impl<'a> Pattern<'a> {
    fn new(rules: &'a Rules, w: &'a Work, fixed_speed: bool) -> Self {
        let p = rules.need(w);
        let c = p.and_then(|p| p.crew.as_ref());
        let skills =
            std::array::from_fn(|i| p.and_then(|p| p.skill_at(i)).map_or("", String::as_str));
        let counts = c.map_or([0, usize::from(!skills[1].is_empty()), 0], |c| c.counts);
        let monitor = c.is_some_and(|c| c.monitor);
        let rotate = c.is_some_and(|c| c.handover);
        let minimum = c.map_or([0; 3], |c| c.min_efficiency);
        let scaled = counts[1] > 0
            && !fixed_speed
            && !monitor
            && !rotate
            && !c.is_some_and(|p| p.fixed_time);
        let mut speeds = vec![100];
        if scaled {
            speeds = rules
                .workers
                .iter()
                .filter(|v| v.skills.iter().any(|k| k == skills[1]))
                .map(|v| v.speed(skills[1]))
                .collect();
            speeds.sort_unstable();
            speeds.dedup();
        }
        Self {
            load: c.map_or(0, |c| c.load),
            unload: c.map_or(0, |c| c.unload),
            counts,
            minimum,
            skills,
            monitor,
            rotate,
            whole: c.is_none(),
            lead: rules.setting(w).and_then(|o| o.worker.as_deref()),
            speeds,
            scaled,
        }
    }
    fn steps(&self, slot: Slot, speed: u64) -> Vec<Step<'_>> {
        let Slot { a, s, b, .. } = slot;
        let times = [
            [a, a + s],
            [if self.whole { a } else { a + s }, b - self.unload],
            [b - self.unload, b],
        ];
        let mut result = vec![];
        for (i, [a, b]) in times.into_iter().enumerate() {
            let num = self.counts[i];
            if num == 0 || a == b {
                continue;
            }
            result.push(Step {
                num,
                minimum: self.minimum[i],
                skill: self.skills[i],
                phase: if self.whole { 3 } else { i as u8 },
                a,
                b,
                shared: self.monitor && i == 1,
                rotate: self.rotate && i == 1,
                speed: (i == 1 && self.scaled).then_some(speed),
                lead: if result.is_empty() { self.lead } else { None },
            });
        }
        result
    }
}
// Return the next offset at which a failed phase could possibly start.
// A change of shift is allowed only during an explicitly marked process.
fn staff_step(
    step: &Step,
    rules: &Rules,
    policy: &LaborPolicy,
    open: &[Availability],
    support: bool,
    duties: &mut Vec<Duty>,
) -> std::result::Result<u64, u64> {
    let mut cursor = step.a;
    let mut fee = 0;
    while cursor < step.b {
        let mut next = MAX_MINUTE;
        let mut pool = Vec::new();
        let lead = step.lead.filter(|_| cursor == step.a);
        for (k, w) in rules.workers.iter().enumerate() {
            if (!support && w.helper())
                || !w.skills.iter().any(|s| s == step.skill)
                || w.speed(step.skill) < step.minimum
                || step.speed.is_some_and(|v| w.speed(step.skill) < v)
            {
                continue;
            }
            match open[k].opening(cursor, step.shared) {
                Ok(end) if end >= step.b || step.rotate => {
                    let until = end.min(step.b);
                    let cost =
                        incremental(w, policy, cursor, until, &open[k].occupied) / (until - cursor);
                    pool.push((
                        lead.is_some_and(|id| w.id != id),
                        cost,
                        w.helper(),
                        std::cmp::Reverse(until),
                        k,
                    ));
                }
                Ok(end) => {
                    if let Err(t) = open[k].opening(end, step.shared) {
                        next = next.min(t)
                    }
                }
                Err(t) => next = next.min(t),
            }
        }
        if pool.len() < step.num {
            return Err(next - step.a);
        }
        pool.sort_unstable();
        if pool[0].0 {
            return Err(next - step.a);
        }
        pool.truncate(step.num);
        if let Some(rate) = step.speed {
            if pool
                .iter()
                .all(|x| rules.workers[x.4].speed(step.skill) > rate)
            {
                // A faster team belongs to its own duration candidate.
                return Err(next - step.a);
            }
        }
        let stop = pool.iter().map(|x| x.3 .0).min().unwrap();
        for (_, _, _, _, k) in pool {
            let w = &rules.workers[k];
            fee += incremental(w, policy, cursor, stop, &open[k].occupied);
            duties.push(Duty {
                phase: step.phase,
                worker: w.id.clone(),
                a: cursor,
                b: stop,
                shared: step.shared,
            });
        }
        cursor = stop;
    }
    Ok(fee)
}
impl Dispatch<'_> {
    // As in the original decoder, a reservation can change the predecessor's
    // product family. Recompute the changeover after each time jump.
    fn staff_gap(
        &self,
        t: &Task,
        j: &Job,
        m: usize,
        mut a: u64,
        free: &Free,
        pattern: &Pattern,
        speed: u64,
        open: &[Availability],
        policy: &LaborPolicy,
        support: bool,
    ) -> Option<CandidateTeam> {
        let tool = t.tool.map(|k| self.tools[k]);
        let duration = (j.ops[0].min * 100).div_ceil(speed);
        while a < t.until && a < MAX_MINUTE {
            let previous = self
                .reservations
                .iter()
                .rev()
                .find(|r| r.assignment.lane == m && r.end <= a && r.end > free.machine[m])
                .map(|v| v.assignment.family.as_str())
                .or(free.family[m]);
            let setup = self.transition(m, previous, &j.group) + pattern.load;
            let b = a + setup + duration + pattern.unload;
            let change = self
                .reservations
                .iter()
                .find(|v| v.assignment.lane == m && v.end > a)
                .map_or(MAX_MINUTE, |v| v.end);
            let jump = fits(&self.closed[m], a, b - a)
                .unwrap_or(MAX_MINUTE)
                .min(change);
            if jump > a {
                a = jump;
                continue;
            }
            let mut skip = None;
            for v in self.reservations.iter().filter(|v| v.end > a) {
                let z = v.assignment;
                if b > v.start {
                    if z.lane == m || (tool.is_some() && tool == z.tool.as_deref()) {
                        skip = Some(v.end);
                        break;
                    }
                } else if z.lane == m {
                    if self.transition(m, previous, &z.family) == z.changeover()
                        && self.transition(m, Some(&j.group), &z.family) != z.changeover()
                    {
                        skip = Some(v.end);
                    }
                    break;
                }
            }
            if let Some(time) = skip {
                a = time;
                continue;
            }
            let slot = Slot { m, a, b, s: setup };
            let mut fee = 0;
            let mut duties = vec![];
            let mut advance = None;
            for step in pattern.steps(slot, speed) {
                match staff_step(&step, self.rules, policy, open, support, &mut duties) {
                    Ok(cost) => fee += cost,
                    Err(delta) => {
                        advance = Some(delta);
                        break;
                    }
                }
            }
            if let Some(d) = advance {
                a = (a + d.max(1)).min(change);
                continue;
            }
            if pattern
                .lead
                .is_some_and(|id| duties.first().is_none_or(|d| d.worker != id))
            {
                return None;
            }
            let data = Assignment {
                lane: m,
                setup,
                worker: duties.first().map(|d| d.worker.clone()),
                family: j.group.clone(),
                tool: tool.map(str::to_owned),
                team: Some(Team {
                    duration: b - a,
                    load: pattern.load,
                    unload: pattern.unload,
                    duties,
                }),
            };
            return Some(CandidateTeam { data, slot, fee });
        }
        None
    }
}
impl Assignment {
    fn changeover(&self) -> u64 {
        self.setup - self.team.as_ref().map_or(0, |t| t.load)
    }
}
fn validate_pin(
    rules: &Rules,
    policy: &LaborPolicy,
    pat: &Pattern,
    assignment: &Assignment,
    slot: Slot,
    standard: u64,
    open: &[Availability],
) -> bool {
    let Slot { a, b, s, .. } = slot;
    if s < pat.load
        || b < a + s + pat.unload
        || assignment
            .team
            .as_ref()
            .is_some_and(|t| t.unload != pat.unload || t.load != pat.load)
    {
        return false;
    }
    let duties = assignment.duties(a, b);
    if pat
        .lead
        .is_some_and(|id| assignment.worker.as_deref() != Some(id))
    {
        return false;
    }
    let speed = if pat.scaled {
        duties
            .iter()
            .filter(|d| d.phase == 1 || d.phase == 3)
            .filter_map(|d| rules.workers.iter().find(|w| w.id == d.worker))
            .map(|w| w.speed(pat.skills[1]))
            .min()
            .unwrap_or(100)
    } else {
        100
    };
    if (standard * 100).div_ceil(speed) != b - a - s - pat.unload {
        return false;
    }
    let steps = pat.steps(slot, speed);
    if duties
        .iter()
        .any(|d| !steps.iter().any(|st| st.phase == d.phase))
    {
        return false;
    }
    for st in steps {
        let phase: Vec<_> = duties.iter().filter(|d| d.phase == st.phase).collect();
        let mut points = BTreeSet::from([st.a, st.b]);
        for d in &phase {
            let Some(i) = rules.workers.iter().position(|w| w.id == d.worker) else {
                return false;
            };
            let w = &rules.workers[i];
            if !w.skills.iter().any(|s| s == st.skill)
                || w.speed(st.skill) < st.minimum
                || (!policy.support && w.helper())
                || st.shared != d.shared
                || d.a < st.a
                || d.b > st.b
                || (!st.rotate && (d.a != st.a || d.b != st.b))
                || open[i].opening(d.a, d.shared).map_or(true, |e| e < d.b)
            {
                return false;
            }
            points.extend([d.a, d.b]);
        }
        for a in points.into_iter().filter(|&a| a < st.b) {
            if phase.iter().filter(|d| d.a <= a && a < d.b).count() != st.num {
                return false;
            }
        }
    }
    true
}

struct Plan<'a> {
    patterns: Vec<Pattern<'a>>,
    regular: Calendar,
    // A task may be a single furnace run serving several shipment orders.
    targets: Vec<Vec<(usize, u64, u64)>>,
    lanes: Vec<usize>,
    actual: Roster,
    fixed: Roster,
    valid_pins: Vec<bool>,
    clock: u64,
    running_end: u64,
    running_busy: u64,
    running_late: BTreeMap<usize, u64>,
    policy: &'a LaborPolicy,
}
#[derive(Clone)]
struct Allocated {
    slot: Slot,
    assignment: Assignment,
}
type Outcome = std::result::Result<Allocated, &'static str>;
fn available(rules: &Rules, roster: &Roster, closed: &Calendar) -> Vec<Availability> {
    rules
        .workers
        .iter()
        .enumerate()
        .map(|(i, w)| Availability::new(w, &roster[i], &closed[i]))
        .collect()
}
impl<'a> Dispatch<'a> {
    pub(in crate::production::capacity) fn schedule_staff(
        &self,
        state: &State,
        p: &Problem,
        x: Candidate,
        r: &Request,
        positions: &BTreeMap<&str, usize>,
        rows: &mut [ScheduleRow],
        policy: &LaborPolicy,
    ) -> Result<()> {
        let mut live = vec![vec![]; self.rules.workers.len()];
        let mut lanes = BTreeSet::new();
        let mut running_end = state.clock;
        let mut running_busy = 0;
        let mut orders = BTreeMap::new();
        let mut running_late = BTreeMap::<usize, u64>::new();
        for (w, row) in state
            .work
            .iter()
            .zip(rows.iter())
            .filter(|(_, r)| r.status == "running")
        {
            let (a, b) = (row.a.unwrap(), row.b.unwrap());
            let groups = if w.member_targets.is_empty() {
                vec![state.labor_due(w)]
            } else {
                w.member_targets.clone()
            };
            for (id, due, ship) in groups {
                let n = orders.len();
                let k = *orders.entry(id).or_insert(n);
                let val = (b + ship).saturating_sub(due);
                running_late
                    .entry(k)
                    .and_modify(|v| *v = (*v).max(val))
                    .or_insert(val);
            }
            if !state.physical(&w.id) {
                continue;
            }
            reserve(self.rules, &mut live, &row.assignment, a, b);
            lanes.insert(row.assignment.lane);
            running_end = running_end.max(b);
            running_busy += b.saturating_sub(state.clock);
        }
        let actual = live.clone();
        for r in &self.reservations {
            reserve(self.rules, &mut live, r.assignment, r.start, r.end);
        }
        let mut targets = Vec::new();
        let mut patterns = Vec::new();
        let mut valid_pins = vec![true; self.tasks.len()];
        for (i, t) in self.tasks.iter().enumerate() {
            let w = t.work;
            let pattern = Pattern::new(
                self.rules,
                w,
                w.run.is_some() || state.cutting.contains(&w.id) || w.spec.code == "EPI",
            );
            let groups = if w.member_targets.is_empty() {
                vec![state.labor_due(w)]
            } else {
                w.member_targets.clone()
            };
            targets.push(
                groups
                    .into_iter()
                    .map(|(id, due, shipping)| {
                        let n = orders.len();
                        (*orders.entry(id).or_insert(n), due, shipping)
                    })
                    .collect(),
            );
            lanes.extend(p.d.jobs[i].ops[0].resources.iter().copied());
            if t.pinned {
                let z = w.baseline_assignment.as_ref().unwrap();
                let [a, b] = w.baseline.unwrap();
                let mut book = actual.clone();
                for r in &self.reservations {
                    if !std::ptr::eq(r.assignment, z) {
                        reserve(self.rules, &mut book, r.assignment, r.start, r.end)
                    }
                }
                let open = available(self.rules, &book, &self.off_duty);
                valid_pins[i] = validate_pin(
                    self.rules,
                    policy,
                    &pattern,
                    z,
                    Slot {
                        a,
                        b,
                        m: z.lane,
                        s: z.setup,
                    },
                    w.spec.minutes,
                    &open,
                ) && z.tool.as_deref() == t.tool.map(|k| self.tools[k])
                    && z.family == p.d.jobs[i].group
                    && p.d.jobs[i].ops[0].resources.contains(&z.lane)
                    && fits(&self.closed[z.lane], a, b - a) == Some(a)
                    && a >= self.resources.machine[z.lane]
                    && t.tool.is_none_or(|k| a >= self.resources.tool[k]);
            }
            patterns.push(pattern);
        }
        let plan = Plan {
            patterns,
            regular: self
                .rules
                .workers
                .iter()
                .map(|w| self.rules.staff_calendar(w, false))
                .collect(),
            targets,
            lanes: lanes.into_iter().collect(),
            actual,
            fixed: live,
            valid_pins,
            clock: state.clock,
            running_end,
            running_busy,
            running_late,
            policy,
        };
        let evaluate = |q: &Candidate| self.labor_decode(p, q, &plan, false).0;
        let (best, _, _) = search::optimize_by(p, x.clone(), r, &evaluate)?;
        let mut chosen = self.labor_decode(p, &best, &plan, false);
        // Also compare the earliest feasible dispatch against the weighted one.
        for candidate in [&x, &best] {
            let early = self.labor_decode(p, candidate, &plan, true);
            if early.0 < chosen.0 {
                chosen = early
            }
            if r.mode == "base" {
                break;
            }
        }
        for (j, slot) in p.d.jobs.iter().zip(chosen.1) {
            let row = &mut rows[positions[j.id.as_str()]];
            match slot {
                Err(reason) => {
                    row.status = "blocked";
                    row.reason = reason.into();
                }
                Ok(v) => {
                    row.a = Some(v.slot.a);
                    row.b = Some(v.slot.b);
                    row.assignment = v.assignment;
                }
            }
        }
        Ok(())
    }
    fn staff_find(
        &self,
        i: usize,
        j: &Job,
        ready: u64,
        preferred: usize,
        free: &Free,
        book: &Roster,
        plan: &Plan,
        fast: bool,
    ) -> Outcome {
        let t = &self.tasks[i];
        let pattern = &plan.patterns[i];
        let policy = plan.policy;
        if t.pinned {
            let [a, b] = t.work.baseline.unwrap();
            let z = t.work.baseline_assignment.as_ref().unwrap();
            if !plan.valid_pins[i] || a < ready.max(t.earliest) || a >= t.until {
                return Err("固定した時刻・設備・人員構成を維持できません");
            }
            return Ok(Allocated {
                slot: Slot {
                    m: z.lane,
                    a,
                    b,
                    s: z.setup,
                },
                assignment: z.clone(),
            });
        }
        for (k, &n) in pattern.counts.iter().enumerate() {
            if n == 0 || k == 0 && pattern.load == 0 {
                continue;
            }
            if self
                .rules
                .workers
                .iter()
                .filter(|w| {
                    (policy.support || !w.helper())
                        && w.skills.iter().any(|s| s == pattern.skills[k])
                        && w.speed(pattern.skills[k]) >= pattern.minimum[k]
                })
                .count()
                < n
            {
                return Err("必要な資格を持つ担当者の人数が不足しています。最低能率と勤務条件も確認してください");
            }
        }
        let mut best = None;
        let mut rank = None;
        for overtime in [true, false] {
            if !overtime
                && (fast
                    || !policy.overtime
                    || !self.rules.workers.iter().any(|w| !w.extra().is_empty()))
            {
                continue;
            }
            let open = available(
                self.rules,
                book,
                if overtime {
                    &self.off_duty
                } else {
                    &plan.regular
                },
            );
            for &m in &j.ops[0].resources {
                let floor = ready
                    .max(t.earliest)
                    .max(free.machine[m])
                    .max(t.tool.map_or(0, |k| free.tool[k]));
                for &speed in &pattern.speeds {
                    for helpers in [true, false] {
                        if !helpers
                            && (fast
                                || !policy.support
                                || !self.rules.workers.iter().any(Worker::helper))
                        {
                            continue;
                        }
                        let Some(choice) = self.staff_gap(
                            t,
                            j,
                            m,
                            floor,
                            free,
                            pattern,
                            speed,
                            &open,
                            policy,
                            helpers && policy.support,
                        ) else {
                            continue;
                        };
                        let Slot { b, a, .. } = choice.slot;
                        let cost = choice.fee * policy.labor_percent / 600000
                            + policy.late * b.saturating_sub(j.due)
                            + policy.idle * a.saturating_sub(free.machine[m]);
                        let key = (
                            if fast { 0 } else { cost },
                            b,
                            choice.fee,
                            m != preferred,
                            a,
                            m,
                        );
                        if rank.is_none_or(|old| key < old) {
                            rank = Some(key);
                            best = Some(Allocated {
                                slot: choice.slot,
                                assignment: choice.data,
                            });
                        }
                    }
                }
            }
        }
        if best.is_none() && pattern.lead.is_some() && pattern.load == 0 && pattern.counts[0] > 0 {
            return Err("指定した担当者では割り付けられません。段取りが0分のときは次の有人区分の資格・最低能率と勤務帯を確認するか、担当指定を解除してください");
        }
        best.ok_or(NO_CREW)
    }
    fn labor_decode(
        &self,
        p: &Problem,
        x: &Candidate,
        plan: &Plan,
        fast: bool,
    ) -> (Score, Vec<Outcome>) {
        let mut q = x.order.clone();
        q.sort_by_key(|&i| {
            let t = &self.tasks[i];
            if let Some(due) = t.pin_due {
                (0, due)
            } else if t.urgent {
                (1, t.earliest.max(p.d.jobs[i].rel))
            } else {
                (2, 0)
            }
        });
        let mut free = self.resources.clone();
        let mut book = plan.fixed.clone();
        let mut seen = vec![false; q.len()];
        let mut out: Vec<Outcome> = vec![Err("前工程が未割付です"); q.len()];
        while !q.is_empty() {
            let pos = q
                .iter()
                .position(|&i| p.pred[i].iter().all(|&k| seen[k]))
                .expect("checked DAG");
            let i = q.remove(pos);
            seen[i] = true;
            let j = &p.d.jobs[i];
            if p.pred[i].iter().any(|&k| out[k].is_err()) {
                continue;
            }
            let ready = p.pred[i]
                .iter()
                .fold(j.rel, |a, &k| a.max(out[k].as_ref().unwrap().slot.b));
            let v = self.staff_find(i, j, ready, x.machines[i], &free, &book, plan, fast);
            if let Ok(job) = &v {
                if !self.tasks[i].pinned {
                    let Slot { m, a, b, .. } = job.slot;
                    free.machine[m] = b;
                    free.family[m] = Some(&j.group);
                    if let Some(k) = self.tasks[i].tool {
                        free.tool[k] = b
                    }
                    reserve(self.rules, &mut book, &job.assignment, a, b);
                }
            }
            out[i] = v;
        }
        for (i, t) in self.tasks.iter().enumerate() {
            if !t.pinned {
                continue;
            }
            let Ok(job) = &out[i] else { continue };
            let Slot { a, m, .. } = job.slot;
            let prev = out
                .iter()
                .flatten()
                .filter(|v| v.slot.m == m && v.slot.b <= a)
                .max_by_key(|v| v.slot.b)
                .map(|v| v.assignment.family.as_str())
                .or(self.resources.family[m]);
            if self.transition(m, prev, &job.assignment.family) != job.assignment.changeover() {
                out[i] = Err("固定した段取り時間を維持できません");
            }
        }
        let mut paid = plan.actual.clone();
        let mut end = plan.running_end;
        let mut utilization = plan.running_busy;
        let mut late = plan.running_late.clone();
        let mut failures = 0;
        for (i, _) in p.d.jobs.iter().enumerate() {
            if p.pred[i].iter().any(|&k| out[k].is_err()) {
                out[i] = Err("前工程が未割付です");
            }
            let Ok(job) = &out[i] else {
                failures += plan.targets[i].len() as u64;
                continue;
            };
            let Slot { a, b, .. } = job.slot;
            reserve(self.rules, &mut paid, &job.assignment, a, b);
            end = end.max(b);
            utilization += b - a;
            for &(k, due, ship) in &plan.targets[i] {
                let val = (b + ship).saturating_sub(due);
                late.entry(k)
                    .and_modify(|v| *v = (*v).max(val))
                    .or_insert(val);
            }
        }
        let mut result = charge(self.rules, plan.policy, &paid, plan.clock);
        result.late = late.values().sum();
        result.busy = utilization;
        result.capacity = plan
            .lanes
            .iter()
            .map(|&m| (end - plan.clock).saturating_sub(total(&self.closed[m], plan.clock, end)))
            .sum();
        result.finish(plan.policy);
        (
            [failures, result.total, result.late, end, result.minutes],
            out,
        )
    }
}
