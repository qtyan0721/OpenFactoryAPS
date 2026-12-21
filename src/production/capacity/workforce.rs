//! Phase reservations on the same time axis as equipment and material.
//! All intervals are half-open, all prices evaluated as integer centi-yen-minutes.
use super::*;
mod dispatch;
type Period = [u64; 2];
const NO_CREW: &str = "人員・勤務・設備の共通の空きが31日以内にありません";
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default, deny_unknown_fields)]
pub(super) struct LaborPolicy {
    pub(super) overtime: bool,
    support: bool,
    overtime_percent: u64,
    labor_percent: u64,
    late: u64,
    idle: u64,
}
impl Default for LaborPolicy {
    fn default() -> Self {
        Self {
            overtime: false,
            support: false,
            overtime_percent: 125,
            labor_percent: 100,
            late: 100,
            idle: 5,
        }
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Profile {
    wage: u64,
    support: bool,
    parallel: u64,
    efficiency: BTreeMap<String, u64>,
    roster: Vec<Day>,
    extra: Vec<Period>,
}
impl Default for Profile {
    fn default() -> Self {
        Self {
            wage: 0,
            support: false,
            parallel: 1,
            efficiency: BTreeMap::new(),
            roster: vec![],
            extra: vec![],
        }
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
struct Day {
    day: u64,
    shifts: Vec<Period>,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Crew {
    load: u64,
    unload: u64,
    counts: [usize; 3],
    skills: [Option<String>; 3],
    monitor: bool,
    handover: bool,
    #[serde(skip_serializing_if = "no_minimum")]
    min_efficiency: [u64; 3],
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    fixed_time: bool,
}
fn no_minimum(limits: &[u64; 3]) -> bool {
    limits == &[0; 3]
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Duty {
    phase: u8,
    worker: String,
    a: u64,
    b: u64,
    shared: bool,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(in crate::production) struct Team {
    duration: u64,
    load: u64,
    unload: u64,
    duties: Vec<Duty>,
}
impl Assignment {
    // A lead ID alone does not cover handovers, joint work or unloading.
    pub(in crate::production) fn assigned_workers(&self) -> impl Iterator<Item = &String> {
        self.worker.iter().chain(
            self.team
                .iter()
                .flat_map(|team| team.duties.iter().map(|d| &d.worker)),
        )
    }

    pub(in crate::production) fn duration(&self, standard: u64) -> u64 {
        self.team
            .as_ref()
            .map_or(self.setup + standard, |t| t.duration)
    }
    // Keep the immutable launch record. Only adjust the projected row. A late
    // process extends its final crew and shifts the unload interval as a unit.
    pub(in crate::production) fn align_end(&mut self, a: u64, b: u64) {
        let Some(t) = self.team.as_mut() else { return };
        let boundary = a + t.duration - t.unload;
        let finish = b.saturating_sub(t.unload).max(a);
        for d in &mut t.duties {
            if d.phase == 2 {
                d.a = finish;
                d.b = b;
            } else if d.phase == 3 {
                d.b = b;
            } else if d.phase == 1 && d.b == boundary {
                d.b = finish;
            } else {
                d.b = d.b.min(finish);
            }
        }
        t.duties.retain(|d| d.a < d.b);
        t.duration = b - a;
        t.unload = t.unload.min(t.duration);
    }
    fn duties(&self, a: u64, b: u64) -> Vec<Duty> {
        if let Some(t) = &self.team {
            return t.duties.clone();
        }
        self.worker
            .iter()
            .map(|id| Duty {
                worker: id.clone(),
                phase: 3,
                a,
                b,
                shared: false,
            })
            .collect()
    }
}
impl Requirement {
    fn skill_at(&self, k: usize) -> Option<&String> {
        self.crew
            .as_ref()
            .and_then(|c| c.skills[k].as_ref())
            .or(self.skill.as_ref())
    }
    pub(super) fn can_lead(&self, worker: &Worker) -> bool {
        let qualified = |skill: &String, minimum: u64| {
            worker.skills.contains(skill) && worker.speed(skill) >= minimum
        };
        let Some(c) = &self.crew else {
            return self.skill.as_ref().is_some_and(|s| qualified(s, 0));
        };
        // The sequence is not known when rules are saved. A changeover can
        // make a zero-load setup the first duty. Otherwise the first staffed
        // processing or unloading phase leads. Dispatch checks the actual slot.
        for (k, &count) in c.counts.iter().enumerate() {
            if count == 0 {
                continue;
            }
            if self
                .skill_at(k)
                .is_some_and(|s| qualified(s, c.min_efficiency[k]))
            {
                return true;
            }
            if k != 0 || c.load > 0 {
                break;
            }
        }
        false
    }
}
fn merge(mut intervals: Vec<Period>) -> Vec<Period> {
    intervals.sort_unstable();
    let mut result: Vec<Period> = vec![];
    for [a, b] in intervals {
        if a >= b {
            continue;
        }
        if let Some(last) = result.last_mut().filter(|v| a <= v[1]) {
            last[1] = last[1].max(b);
        } else {
            result.push([a, b]);
        }
    }
    result
}
fn overlap(a: u64, b: u64, x: u64, y: u64) -> u64 {
    b.min(y).saturating_sub(a.max(x))
}
fn total(periods: &[Period], a: u64, b: u64) -> u64 {
    periods.iter().map(|&[x, y]| overlap(a, b, x, y)).sum()
}
fn valid_ranges(periods: &[Period], max: u64) -> bool {
    let mut a = periods.to_vec();
    a.sort_unstable();
    a.iter().all(|&[l, h]| l < h && h <= max) && a.windows(2).all(|w| w[0][1] <= w[1][0])
}
impl Worker {
    fn normal(&self, day: u64) -> Vec<Period> {
        if let Some(o) = self
            .profile
            .as_ref()
            .and_then(|p| p.roster.iter().find(|x| x.day == day))
        {
            return o.shifts.clone();
        }
        if self.shifts.is_empty() {
            vec![[0, 1440]]
        } else {
            self.shifts.clone()
        }
    }
    fn helper(&self) -> bool {
        self.profile.as_ref().is_some_and(|p| p.support)
    }
    fn capacity(&self) -> u64 {
        self.profile.as_ref().map_or(1, |p| p.parallel)
    }
    fn extra(&self) -> &[Period] {
        self.profile.as_ref().map_or(&[], |p| p.extra.as_slice())
    }
    pub(super) fn speed(&self, k: &str) -> u64 {
        self.profile
            .as_ref()
            .and_then(|p| p.efficiency.get(k))
            .copied()
            .unwrap_or(100)
    }
    fn wage(&self) -> u64 {
        self.profile.as_ref().map_or(0, |p| p.wage)
    }
}
impl Rules {
    pub(super) fn staff_calendar(&self, w: &Worker, extra: bool) -> Vec<Period> {
        let mut closed = w.absences.clone();
        let mut open = Vec::new();
        if extra {
            open.extend_from_slice(w.extra())
        }
        for day in 0..31 {
            let t = day * 1440;
            if self.holidays.contains(&day) {
                closed.push([t, t + 1440]);
            }
            for [a, b] in w.normal(day) {
                open.push([t + a, t + b]);
            }
        }
        let mut cursor = 0;
        for [a, b] in merge(open) {
            if cursor < a {
                closed.push([cursor, a]);
            }
            cursor = b;
        }
        closed.push([cursor, MAX_MINUTE]);
        merge(closed)
    }
    pub(super) fn validate_staff(&self, state: &State) -> Result<()> {
        let Some(policy) = &self.labor else {
            return check(
                self.processes.iter().all(|p| p.crew.is_none())
                    && self.workers.iter().all(|w| w.profile.is_none())
                    && !state.work.iter().any(|w| {
                        w.end.is_none()
                            && (w.actual.as_ref().is_some_and(|a| a.team.is_some())
                                || w.frozen_condition
                                    .as_ref()
                                    .is_some_and(|p| p.crew.is_some()))
                    }),
                "工程別の人員設定または着手中の人員計画があります",
            );
        };
        check(
            (100..=400).contains(&policy.overtime_percent)
                && policy.labor_percent <= 500
                && policy.idle <= 100000
                && policy.late <= 100000,
            "残業倍率、費用の重み、遅れ・遊休の単価を確認してください",
        )?;
        let mut n = 0;
        for w in &self.workers {
            if let Some(p) = &w.profile {
                check(
                    p.wage <= 1_000_000
                        && (1..=8).contains(&p.parallel)
                        && p.efficiency
                            .iter()
                            .all(|(k, &v)| w.skills.contains(k) && (25..=400).contains(&v)),
                    "時給・同時監視台数・技能別の能率を確認してください",
                )?;
                let mut days = BTreeSet::new();
                for d in &p.roster {
                    n += 1 + d.shifts.len();
                    check(
                        d.day < 31 && days.insert(d.day) && valid_ranges(&d.shifts, 1440),
                        "交替勤務の日・時間帯が重複または範囲外です",
                    )?;
                }
                n += p.extra.len();
                check(
                    n <= 1024 && valid_ranges(&p.extra, MAX_MINUTE),
                    "交替勤務・残業は計1024枠以内、残業は期間内で重複なしにしてください",
                )?;
                for &[a, b] in &p.extra {
                    let day = a / 1440;
                    check(
                        day == (b - 1) / 1440
                            && !self.holidays.contains(&day)
                            && total(&w.normal(day), a % 1440, b - day * 1440) == 0,
                        "残業は生産日ごとに、所定勤務・共通休日と重ならない時間で登録してください",
                    )?;
                }
            }
        }
        for p in &self.processes {
            if let Some(c) = &p.crew {
                check(
                    (0..3).all(|k| {
                        c.min_efficiency[k] == 0
                            || (c.counts[k] > 0 && (25..=400).contains(&c.min_efficiency[k]))
                    }),
                    "最低能率は0（指定なし）または25〜400%で設定し、無人の区分は0にしてください",
                )?;
                check(c.load<=720&&c.unload<=720&&c.counts.iter().all(|&n|n<=8)
                    &&(0..3).all(|k|c.skills[k].as_deref().is_none_or(ident)&&(c.counts[k]==0||p.skill_at(k).is_some()))
                    &&(!c.monitor||c.counts[1]==1)&&(!c.handover||c.counts[1]>0)
                    &&(c.unload>0||c.counts[2]==0),
                    "各区分の人数・資格・時間を確認してください。多台監視は加工1人、交替は加工1人以上が必要です")?;
            }
        }
        for o in &self.overrides {
            if let Some(id) = &o.worker {
                check(
                    self.workers
                        .iter()
                        .any(|w| w.id == *id && (policy.support || !w.helper())),
                    "応援要員が無効です。担当指定を解除してください",
                )?;
            }
        }
        Ok(())
    }
}
#[derive(Clone, Copy, Debug)]
struct Booking {
    a: u64,
    b: u64,
    shared: bool,
}
type Roster = Vec<Vec<Booking>>;
fn reserve(rules: &Rules, book: &mut Roster, z: &Assignment, a: u64, b: u64) {
    for d in z.duties(a, b) {
        if let Some(i) = rules.workers.iter().position(|w| w.id == d.worker) {
            book[i].push(Booking {
                a: d.a,
                b: d.b,
                shared: d.shared,
            });
        }
    }
}
fn occupied(v: &[Booking]) -> Vec<Period> {
    merge(v.iter().map(|d| [d.a, d.b]).collect())
}
// Exclusive labor consumes every monitoring channel. The sweep also
// detects collisions among three or more simultaneous machines.
fn busy(v: &[Booking], limit: u64, threshold: u64) -> Vec<Period> {
    let mut events = BTreeMap::<u64, i64>::new();
    for d in v {
        let load = if d.shared { 1 } else { limit as i64 };
        *events.entry(d.a).or_default() += load;
        *events.entry(d.b).or_default() -= load;
    }
    let mut blocked = Vec::new();
    let (mut cursor, mut load) = (0, 0i64);
    for (t, delta) in events {
        if cursor < t && load >= threshold as i64 {
            blocked.push([cursor, t]);
        }
        load += delta;
        cursor = t;
    }
    blocked
}
fn pay(w: &Worker, policy: &LaborPolicy, a: u64, b: u64) -> [u64; 2] {
    let ot = total(w.extra(), a, b);
    [
        (b - a - ot) * w.wage() * 100,
        ot * w.wage() * policy.overtime_percent,
    ]
}
#[derive(Default, Serialize)]
pub(in crate::production) struct Metrics {
    regular: u64,
    overtime: u64,
    minutes: u64,
    extra_minutes: u64,
    support_minutes: u64,
    late: u64,
    busy: u64,
    capacity: u64,
    idle: u64,
    pub(in crate::production) total: u64,
    blocked: u64,
}
fn charge(rules: &Rules, policy: &LaborPolicy, roster: &Roster, clock: u64) -> Metrics {
    let mut metrics = Metrics::default();
    for (w, entries) in rules.workers.iter().zip(roster) {
        for [a, b] in occupied(entries) {
            let a = a.max(clock);
            if a >= b {
                continue;
            }
            let rates = pay(w, policy, a, b);
            metrics.regular += rates[0];
            metrics.overtime += rates[1];
            metrics.minutes += b - a;
            metrics.extra_minutes += total(w.extra(), a, b);
            if w.helper() {
                metrics.support_minutes += b - a;
            }
        }
    }
    metrics.regular = (metrics.regular + 3000) / 6000;
    metrics.overtime = (metrics.overtime + 3000) / 6000;
    metrics
}
impl Metrics {
    fn finish(&mut self, policy: &LaborPolicy) {
        self.idle = self.capacity.saturating_sub(self.busy);
        self.total = ((self.regular + self.overtime) * policy.labor_percent + 50) / 100
            + self.late * policy.late
            + self.idle * policy.idle;
    }
}
impl State {
    pub(in crate::production) fn staffed(&self) -> bool {
        self.rules.as_ref().is_some_and(|r| r.labor.is_some())
    }
    // After switching back to single-worker rules, a start may predate the
    // workshop clock. The ordinary resource check only knows the former lead.
    pub(in crate::production) fn check_crew_history(&self, event: &Command) -> Result<()> {
        let (at, assigned) = match event {
            Command::Start {
                at,
                assigned: Some(assigned),
                ..
            }
            | Command::StartRun { at, assigned, .. } => (*at, assigned),
            _ => return Ok(()),
        };
        let Some(worker) = &assigned.worker else {
            return Ok(());
        };
        if at >= self.clock || self.staffed() {
            return Ok(());
        }
        for w in &self.work {
            let (Some(a), Some(b), Some(actual)) = (w.start, w.end, &w.actual) else {
                continue;
            };
            if b <= at || actual.team.is_none() {
                continue;
            }
            // Use the same duty boundaries as the completed Gantt row. The
            // launch record itself must survive early/late finishes unchanged.
            let mut completed = actual.clone();
            completed.align_end(a, b);
            if let Some(team) = completed.team {
                if team.duties.iter().any(|d| d.worker == *worker && d.b > at) {
                    return Err(format!(
                        "担当者 {worker} は作業 {} の担当終了以降に着手してください",
                        w.id
                    ));
                }
            }
        }
        Ok(())
    }
    pub(super) fn verify_staff_start(
        &self,
        w: &Work,
        at: u64,
        assigned: Option<Assignment>,
        method: &str,
    ) -> Result<Assignment> {
        let z = assigned.ok_or("人員計画を取得してください")?;
        let schedule = self.schedule(method)?;
        let row = &schedule[self.position(&w.id)?];
        check(at>=self.clock&&row.status=="pending"&&row.a==Some(at)&&row.assignment==z,
            "着手には最新の計画と同じ時刻・設備・担当・区分が必要です。開始下限を調整して再計算してください")?;
        check(
            self.valid_staff_forecast(&schedule),
            "着手中の人員・設備の勤務外または重複を解消してください",
        )?;
        check(
            !self.work.iter().any(|v| {
                v.end.is_none()
                    && v.actual
                        .as_ref()
                        .is_some_and(|a| a.lane == z.lane || a.tool.is_some() && a.tool == z.tool)
            }),
            "同じ設備・治工具の作業が未完了です",
        )?;
        // An overdue operation must be forecast again or finished before its
        // projected last crew can be released to a later, exclusive duty.
        let mut book = vec![vec![]; self.rules.as_ref().unwrap().workers.len()];
        let rules = self.rules.as_ref().unwrap();
        for other in schedule
            .iter()
            .filter(|r| r.status == "running" && self.physical(&r.id))
        {
            let (a, b) = (other.a.unwrap(), other.b.unwrap());
            let mut existing = other.assignment.clone();
            if b <= at {
                let finish = row.b.unwrap();
                if existing.team.is_some() {
                    let mut duties = existing.duties(a, b);
                    for duty in &mut duties {
                        if duty.b == b {
                            duty.b = finish;
                        }
                    }
                    existing.team.as_mut().unwrap().duties = duties;
                }
            }
            reserve(
                rules,
                &mut book,
                &existing,
                a,
                if b <= at { row.b.unwrap() } else { b },
            );
        }
        reserve(rules, &mut book, &z, at, row.b.unwrap());
        check(
            book.iter()
                .zip(&rules.workers)
                .all(|(v, w)| busy(v, w.capacity(), w.capacity() + 1).is_empty()),
            "前の作業が未完了です。担当者の実績・終了見込を確認してください",
        )?;
        Ok(z)
    }
    pub(in crate::production) fn valid_staff_forecast(&self, rows: &[ScheduleRow]) -> bool {
        let rules = self.rules.as_ref().unwrap();
        let calendars = rules.calendars();
        let machines = self.calendar();
        let mut book = vec![vec![]; rules.workers.len()];
        for row in rows
            .iter()
            .filter(|r| matches!(r.status, "pending" | "running") && self.physical(&r.id))
        {
            let (Some(a), Some(b)) = (row.a, row.b) else {
                return false;
            };
            if machines[row.assignment.lane]
                .iter()
                .any(|&[s, e]| s < b && e > self.clock.max(a))
            {
                return false;
            }
            for d in row.assignment.duties(a, b) {
                if d.b <= self.clock {
                    continue;
                }
                let Some(off) = calendars.get(d.worker.as_str()) else {
                    return false;
                };
                if off.iter().any(|&[s, e]| s < d.b && e > self.clock.max(d.a)) {
                    return false;
                }
            }
            reserve(rules, &mut book, &row.assignment, a, b);
        }
        book.iter().zip(&rules.workers).all(|(v, w)| {
            busy(v, w.capacity(), w.capacity() + 1)
                .iter()
                .all(|r| r[1] <= self.clock)
        })
    }
    pub(in crate::production) fn staff_report(&self, rows: &[ScheduleRow]) -> Option<Metrics> {
        let rules = self.rules.as_ref()?;
        let policy = rules.labor.as_ref()?;
        let closed = self.calendar();
        let mut book = vec![vec![]; rules.workers.len()];
        let mut lanes = BTreeSet::new();
        let mut until = self.clock;
        let (mut used, mut blocked) = (0, 0);
        let mut orders = BTreeMap::<String, (u64, u64)>::new();
        for (w, r) in self.work.iter().zip(rows) {
            if r.status == "done" {
                continue;
            }
            if r.status == "blocked" {
                blocked += 1;
                continue;
            }
            let (a, b) = (r.a?, r.b?);
            let (name, due, ship) = self.labor_due(w);
            let o = orders.entry(name).or_insert((due, 0));
            o.0 = o.0.min(due);
            o.1 = o.1.max(b + ship);
            if !self.physical(&w.id) {
                continue;
            }
            if r.status == "running" {
                lanes.insert(r.assignment.lane);
            } else {
                lanes.extend(self.eligible(w));
            }
            reserve(rules, &mut book, &r.assignment, a, b);
            until = until.max(b);
            used += b.saturating_sub(a.max(self.clock));
        }
        let mut metrics = charge(rules, policy, &book, self.clock);
        metrics.late = orders.values().map(|(due, b)| b.saturating_sub(*due)).sum();
        metrics.busy = used;
        metrics.blocked = blocked;
        metrics.capacity = lanes
            .iter()
            .map(|&m| (until - self.clock).saturating_sub(total(&closed[m], self.clock, until)))
            .sum();
        metrics.finish(policy);
        Some(metrics)
    }
}
