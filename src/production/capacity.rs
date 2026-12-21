//! Finite capacity for the event-sourced workshop. Half-open intervals
//! use integer minutes after 08:00 on production day 0.
use super::*;
mod workforce;
use workforce::*;
pub(super) const HORIZON_ERROR: &str = "31日以内に段取りと加工が連続で入る空きがありません";
type Calendar = Vec<Vec<[u64; 2]>>;

#[derive(Default, Serialize, Deserialize, Debug, Clone)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Rules {
    shifts: Vec<Window>,
    holidays: Vec<u64>,
    stops: Vec<Outage>,
    changes: Vec<Transition>,
    processes: Vec<Requirement>,
    workers: Vec<Worker>,
    pub overrides: Vec<Override>,
    freeze: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    labor: Option<LaborPolicy>,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Window {
    lane: usize,
    start: u64,
    end: u64,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Outage {
    lane: usize,
    start: u64,
    end: u64,
    reason: String,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Transition {
    lane: usize,
    from: String,
    to: String,
    minutes: u64,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Worker {
    id: String,
    skills: Vec<String>,
    // Daily working intervals, from 08:00. Empty keeps the legacy calendar.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    shifts: Vec<[u64; 2]>,
    // One-off exclusions on the absolute planning time axis.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    absences: Vec<[u64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    profile: Option<Profile>,
}
#[derive(Default, Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Requirement {
    code: String,
    // An absent revision is the legacy default. Null must not silently widen scope.
    #[serde(
        default,
        deserialize_with = "explicit_revision",
        skip_serializing_if = "Option::is_none"
    )]
    revision: Option<usize>,
    alternatives: Vec<usize>,
    skill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    crew: Option<Crew>,
    tool: Option<String>,
}
#[derive(Default, Serialize, Deserialize, Debug, Clone)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Override {
    pub id: String,
    family: Option<String>,
    earliest: u64,
    urgent: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    lane: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    worker: Option<String>,
    pin: bool,
}
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Assignment {
    pub lane: usize,
    pub setup: u64,
    pub family: String,
    pub(super) worker: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) team: Option<Team>,
    pub(super) tool: Option<String>,
}
impl Assignment {
    fn conflicts(&self, b: &Self) -> bool {
        self.lane == b.lane
            || self.worker.is_some() && self.worker == b.worker
            || self.tool.is_some() && self.tool == b.tool
    }
}
fn explicit_revision<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<usize>, D::Error> {
    usize::deserialize(d).map(Some)
}
impl Rules {
    // Keep family, release, priority and staff overrides intact. Never
    // replace an operator's machine selection with an optimizer trial.
    pub(super) fn set_trial_lane(&mut self, id: &str, lane: usize) -> Result<()> {
        let edits = &mut self.overrides;
        if let Some(edit) = edits.iter_mut().find(|o| o.id == id) {
            check(edit.lane.is_none(), "指定済みの設備は変更できません")?;
            edit.lane = Some(lane);
        } else {
            edits.push(Override {
                id: id.to_owned(),
                lane: Some(lane),
                ..Default::default()
            });
        }
        Ok(())
    }

    pub(super) fn trial_timing(&mut self, id: &str, earliest: u64, urgent: bool) -> Result<()> {
        check(
            !self.overrides.iter().any(|o| o.id == id),
            "個別指定済みの作業の開始下限は変更できません",
        )?;
        self.overrides.push(Override {
            id: id.to_owned(),
            earliest,
            urgent,
            ..Default::default()
        });
        Ok(())
    }

    pub(super) fn has_worker(&self, id: &str) -> bool {
        self.workers.iter().any(|worker| worker.id == id)
    }
    fn setting(&self, w: &Work) -> Option<&Override> {
        self.overrides.iter().find(|o| o.id == w.id)
    }
    // One whole row wins. A deliberate empty alternative list or no skill on
    // the specific revision must never pick up a later change to the default.
    pub(super) fn resolve(&self, code: &str, revision: usize) -> Option<&Requirement> {
        let mut fallback = None;
        for v in self.processes.iter().filter(|p| p.code == code) {
            match v.revision {
                Some(n) if n == revision => return Some(v),
                None => fallback = Some(v),
                _ => {}
            }
        }
        fallback
    }
    fn need<'a>(&'a self, w: &'a Work) -> Option<&'a Requirement> {
        w.frozen_condition
            .as_ref()
            .or_else(|| self.resolve(&w.spec.code, w.revision))
    }
    pub(super) fn capture(&self, code: &str, revision: usize) -> Requirement {
        self.resolve(code, revision)
            .cloned()
            .unwrap_or_else(|| Requirement {
                code: code.to_owned(),
                ..Default::default()
            })
    }
    // One physical run can only use one set of requirements. The provenance
    // (explicit or inherited) does not affect compatibility.
    pub(super) fn same_run_conditions(&self, members: &[&Work]) -> bool {
        let normalized = |w: &Work| {
            let mut p = self.need(w).cloned().unwrap_or_default();
            p.revision = None;
            p.code.clear();
            p
        };
        let first = normalized(members[0]);
        members[1..].iter().all(|w| normalized(w) == first)
    }
    pub(super) fn copy_conditions(
        &mut self,
        code: &str,
        source: usize,
        target: usize,
    ) -> Result<()> {
        check(
            self.processes.len() < 256,
            "工程条件は共通と版別を合わせて256件までです",
        )?;
        let mut entry = self.capture(code, source);
        entry.revision = Some(target);
        self.processes.push(entry);
        Ok(())
    }
    pub(super) fn setup(&self, lane: usize, from: Option<&str>, to: &str) -> u64 {
        self.changes
            .iter()
            .find(|v| v.lane == lane && Some(v.from.as_str()) == from && v.to == to)
            .map_or(0, |v| v.minutes)
    }
    // An explicit lane restricts the solver. Only a route's approved machines
    // are eligible. Pricing a cut or loading a batch is a separate operation.
    pub(super) fn validate_resources(&self, state: &State, w: &Work) -> Result<()> {
        let Some(o) = self.setting(w) else {
            return Ok(());
        };
        if o.worker.is_none() && o.lane.is_none() {
            return Ok(());
        }
        check(
            w.run.is_none() && !state.cutting.contains(&w.id),
            "炉ランと取り合わせの設備・担当は専用の指示で変更してください",
        )?;
        let locked = o.pin || w.baseline.is_some_and(|b| b[0] < self.freeze);
        if let Some(id) = &o.worker {
            check(
                self.need(w).is_some_and(|p| {
                    self.workers.iter().any(|v| &v.id == id && p.can_lead(v))
                }),
                "この作業に必要な資格を持つ担当者を指定してください。先頭の有人区分の最低能率も確認してください",
            )?;
            check(
                !locked
                    || w.baseline_assignment
                        .as_ref()
                        .and_then(|a| a.worker.as_ref())
                        == Some(id),
                "固定・凍結した作業の担当者は変更できません",
            )?;
        }
        let Some(m) = o.lane else { return Ok(()) };
        check(
            m == w.spec.lane || self.need(w).is_some_and(|p| p.alternatives.contains(&m)),
            "この工程の標準設備または登録済みの代替設備を指定してください",
        )?;
        check(
            !locked || w.baseline_lane == Some(m),
            "固定・凍結した作業の設備は変更できません",
        )
    }
    pub(super) fn validate(&self, state: &State) -> Result<()> {
        let n = state.catalog.machines.len();
        check(
            self.shifts.len() <= 512
                && self.stops.len() <= 512
                && self.changes.len() <= 512
                && self.workers.len() <= 64
                && self.processes.len() <= 256
                && self.overrides.len() <= 160
                && self.freeze <= MAX_MINUTE
                && self.holidays.len() <= 31,
            "条件の件数・期間が上限を超えています",
        )?;
        let mut days = BTreeSet::new();
        for &d in &self.holidays {
            check(
                d < 31 && days.insert(d),
                "休日は重複しない 0〜30 の生産日です",
            )?;
        }
        for (i, w) in self.shifts.iter().enumerate() {
            check(
                w.lane < n
                    && w.start < w.end
                    && w.end <= 1440
                    && !self.shifts[..i]
                        .iter()
                        .any(|p| p.lane == w.lane && p.start < w.end && w.start < p.end),
                "勤務帯は設備ごとに重複せず、当日08:00〜翌08:00の範囲で指定してください",
            )?;
        }
        for v in &self.stops {
            check(
                v.lane < n && v.start < v.end && v.end <= MAX_MINUTE && label(&v.reason),
                "設備停止の設備、開始・終了、理由を確認してください",
            )?;
        }
        let mut pairs = BTreeSet::new();
        for v in &self.changes {
            check(
                v.lane < n
                    && ident(&v.from)
                    && ident(&v.to)
                    && v.from != v.to
                    && v.minutes <= 720
                    && pairs.insert((v.lane, &v.from, &v.to)),
                "段取りは異なる品種の組を設備ごとに1回、720分以内で登録してください",
            )?;
        }
        check(
            self.workers
                .iter()
                .map(|v| v.shifts.len() + v.absences.len())
                .sum::<usize>()
                <= 512,
            "勤務帯と不在は合計512件以内です",
        )?;
        let mut workers = BTreeSet::new();
        for v in &self.workers {
            for (periods, limit) in [(&v.shifts, 1440), (&v.absences, MAX_MINUTE)] {
                let mut sorted = periods.clone();
                sorted.sort_unstable();
                check(
                    sorted.iter().all(|[a, b]| a < b && *b <= limit)
                        && sorted.windows(2).all(|p| p[0][1] <= p[1][0]),
                    "勤務帯・不在の時間が重複または範囲外です",
                )?;
            }
            check(
                ident(&v.id)
                    && workers.insert(&v.id)
                    && (1..=32).contains(&v.skills.len())
                    && v.skills.iter().all(|id| ident(id)),
                "作業者IDの重複または資格コードを確認してください",
            )?;
        }
        let mut processes = BTreeSet::new();
        for v in &self.processes {
            let mut unique = BTreeSet::new();
            check(
                state
                    .masters
                    .get(&v.code)
                    .is_some_and(|all| v.revision.is_none_or(|n| n > 0 && n <= all.len())),
                &format!(
                    "工程 {} の指定版がありません。登録済みの工程版を選択してください",
                    v.code
                ),
            )?;
            check(
                processes.insert((&v.code, v.revision)),
                "工程条件の重複です。工程ごとに共通1件、各版1件までです",
            )?;
            check(
                v.alternatives.len() <= 8
                    && v.alternatives.iter().all(|&m| m < n && unique.insert(m))
                    && v.skill.as_deref().is_none_or(ident)
                    && v.tool.as_deref().is_none_or(ident),
                "工程条件の重複、代替設備、資格、治工具を確認してください",
            )?;
        }
        self.validate_staff(state)?;
        let mut ids = BTreeSet::new();
        for o in &self.overrides {
            let w = &state.work[state.position(&o.id)?];
            self.validate_resources(state, w)?;
            check(
                w.start.is_none()
                    && ids.insert(&o.id)
                    && o.family.as_deref().is_none_or(ident)
                    && o.earliest < MAX_MINUTE
                    && (!o.pin || w.baseline.is_some()),
                "未着手作業を1回ずつ指定してください。固定には基準計画が必要です",
            )?;
        }
        Ok(())
    }
}
pub(super) fn fits(windows: &[[u64; 2]], mut a: u64, duration: u64) -> Option<u64> {
    for &[start, end] in &windows[windows.partition_point(|w| w[1] <= a)..] {
        if a + duration <= start {
            break;
        }
        a = end;
    }
    (a + duration <= MAX_MINUTE).then_some(a)
}
// Share interval semantics between equipment and people. The two calendars
// remain separate so assigning another person never changes a machine's shift.
fn closed_periods(
    mut shifts: Vec<[u64; 2]>,
    mut all: Vec<[u64; 2]>,
    holidays: &[u64],
) -> Vec<[u64; 2]> {
    let mut stops: Vec<[u64; 2]> = Vec::new();
    shifts.sort_unstable();
    for day in 0..31 {
        let t = day * 1440;
        if holidays.contains(&day) {
            all.push([t, t + 1440]);
        } else if !shifts.is_empty() {
            let mut previous = 0;
            for &[a, b] in &shifts {
                if previous < a {
                    all.push([t + previous, t + a]);
                }
                previous = b;
            }
            if previous < 1440 {
                all.push([t + previous, t + 1440]);
            }
        }
    }
    all.sort_unstable();
    for [a, b] in all {
        if let Some([_, end]) = stops.last_mut() {
            if *end >= a {
                *end = (*end).max(b);
                continue;
            }
        }
        stops.push([a, b]);
    }

    stops
}
impl Rules {
    fn person_calendar(&self, worker: &Worker) -> Vec<[u64; 2]> {
        if let Some(policy) = &self.labor {
            return self.staff_calendar(worker, policy.overtime);
        }
        closed_periods(
            worker.shifts.clone(),
            worker.absences.clone(),
            &self.holidays,
        )
    }
    pub(super) fn calendars(&self) -> BTreeMap<&str, Vec<[u64; 2]>> {
        self.workers
            .iter()
            .map(|w| (w.id.as_str(), self.person_calendar(w)))
            .collect()
    }
}
impl State {
    pub(super) fn calendar(&self) -> Calendar {
        let mut lanes: Calendar = vec![vec![]; self.catalog.machines.len()];
        let Some(r) = &self.rules else { return lanes };
        for (m, stops) in lanes.iter_mut().enumerate() {
            let shifts: Vec<_> = r
                .shifts
                .iter()
                .filter(|w| w.lane == m)
                .map(|w| [w.start, w.end])
                .collect();
            let all: Vec<_> = r
                .stops
                .iter()
                .filter(|o| o.lane == m)
                .map(|v| [v.start, v.end])
                .collect();
            *stops = closed_periods(shifts, all, &r.holidays);
        }
        lanes
    }
    pub(super) fn locked(&self, w: &Work) -> bool {
        if !self.projected {
            if let Some(id) = &w.run {
                return self
                    .work
                    .iter()
                    .any(|x| x.run.as_ref() == Some(id) && self.individually_locked(x));
            }
        }
        self.individually_locked(w)
    }
    fn individually_locked(&self, w: &Work) -> bool {
        w.start.is_none()
            && self.rules.as_ref().is_some_and(|r| {
                r.setting(w).is_some_and(|o| o.pin) || w.baseline.is_some_and(|b| b[0] < r.freeze)
            })
    }
    pub(super) fn default_assignment(&self, w: &Work) -> Assignment {
        let family = self
            .rules
            .as_ref()
            .and_then(|r| r.setting(w))
            .and_then(|o| o.family.as_ref())
            .unwrap_or(&w.spec.code);
        Assignment {
            lane: w.spec.lane,
            setup: 0,
            family: family.clone(),
            worker: None,
            team: None,
            tool: None,
        }
    }
    pub(super) fn eligible(&self, w: &Work) -> Vec<usize> {
        if let Some(m) = self
            .rules
            .as_ref()
            .and_then(|r| r.setting(w))
            .and_then(|o| o.lane)
        {
            return vec![m];
        }
        self.route_lanes(w)
    }
    pub(super) fn route_lanes(&self, w: &Work) -> Vec<usize> {
        let mut lanes = vec![w.spec.lane];
        // The stored duration and price apply to exactly the selected cutter.
        if self.cutting.contains(&w.id) {
            return lanes;
        }
        if let Some(v) = self.rules.as_ref().and_then(|r| r.need(w)) {
            lanes.extend(v.alternatives.iter().copied().filter(|&m| m != w.spec.lane));
        }
        if let Some(id) = &w.run {
            let recipe = self.run_recipe(&self.runs[id]);
            lanes.retain(|m| recipe.lanes.contains(m));
        }
        lanes
    }
    fn previous(&self, lane: usize) -> Option<&str> {
        self.work
            .iter()
            .filter(|w| w.actual.as_ref().is_some_and(|v| v.lane == lane))
            .max_by_key(|w| w.start)
            .map(|w| w.actual.as_ref().unwrap().family.as_str())
    }
    pub(super) fn check_start(
        &self,
        w: &Work,
        at: u64,
        assigned: Option<Assignment>,
        method: &str,
    ) -> Result<Assignment> {
        if self.staffed() {
            return self.verify_staff_start(w, at, assigned, method);
        }
        check(
            assigned.as_ref().is_none_or(|a| a.team.is_none()),
            "人員計画が有効ではありません",
        )?;
        let actual = if let Some(r) = &self.rules {
            let a = assigned.ok_or("計画条件を再取得して設備と担当を指定してください")?;
            let need = r.need(w);
            check(
                self.eligible(w).contains(&a.lane)
                    && a.family == self.default_assignment(w).family
                    && a.tool.as_ref() == need.and_then(|p| p.tool.as_ref()),
                "指定の設備・品種・治工具はこの工程に使えません",
            )?;
            let valid = match (need.and_then(|p| p.skill.as_ref()), &a.worker) {
                (None, None) => true,
                (Some(skill), Some(id)) => r.workers.iter().any(|v| {
                    v.id == *id
                        && v.skills.contains(skill)
                        && a.setup <= 720
                        && fits(&r.person_calendar(v), at, a.setup + w.spec.minutes) == Some(at)
                        && r.setting(w)
                            .and_then(|o| o.worker.as_ref())
                            .is_none_or(|worker| worker == id)
                }),
                _ => false,
            };
            check(
                valid,
                "作業者の資格・担当指定・勤務帯・不在を確認してください",
            )?;
            let earliest = w.not_before.max(r.setting(w).map_or(0, |o| o.earliest));
            check(
                at >= earliest
                    && a.setup == r.setup(a.lane, self.previous(a.lane), &a.family)
                    && fits(&self.calendar()[a.lane], at, a.setup + w.spec.minutes) == Some(at),
                "着手下限、直前の品種と段取り、勤務帯、設備停止を確認してください",
            )?;
            let end = at + a.setup + w.spec.minutes;
            if self.locked(w) {
                check(
                    w.baseline == Some([at, end]) && w.baseline_assignment.as_ref() == Some(&a),
                    "固定した作業の時刻・割付が異なります",
                )?;
            }
            let next = self
                .work
                .iter()
                .filter(|x| {
                    x.id != w.id
                        && self.locked(x)
                        && x.baseline_lane == Some(a.lane)
                        && x.baseline.is_some_and(|t| t[0] >= end)
                })
                .min_by_key(|x| x.baseline.unwrap()[0]);
            if let Some(fixed) = next.and_then(|x| x.baseline_assignment.as_ref()) {
                check(
                    r.setup(a.lane, Some(&a.family), &fixed.family) == fixed.setup
                        || r.setup(a.lane, self.previous(a.lane), &fixed.family) != fixed.setup,
                    "直後の固定作業の段取り時間が変わります",
                )?;
            }
            for other in self.work.iter().filter(|x| x.id != w.id && self.locked(x)) {
                if let (Some([s, b]), Some(fixed)) = (other.baseline, &other.baseline_assignment) {
                    check(
                        at >= b || end <= s || !a.conflicts(fixed),
                        "固定作業の予約と重なります",
                    )?;
                }
            }
            a
        } else {
            check(assigned.is_none(), "計画条件が未設定です")?;
            self.default_assignment(w)
        };
        check(
            self.work
                .iter()
                .filter(|v| v.actual.as_ref().is_some_and(|x| x.conflicts(&actual)))
                .all(|v| v.end.is_some_and(|e| e <= at)),
            "同じ設備・担当・治工具の作業が未完了か、時刻が重複します",
        )?;
        Ok(actual)
    }
}
// The decoder is serial. A resource is reserved for both setup and processing.
// A failed row never creates a fictitious completion for its successors.
struct Task<'a> {
    work: &'a Work,
    people: Vec<Option<usize>>,
    tool: Option<usize>,
    earliest: u64,
    pinned: bool,
    until: u64,
    pin_due: Option<u64>,
    urgent: bool,
}
#[derive(Clone, Copy, Default)]
struct Placement {
    slot: Slot,
    worker: Option<usize>,
    failure: Option<&'static str>,
}
#[derive(Clone)]
struct Free<'a> {
    machine: Vec<u64>,
    worker: Vec<u64>,
    tool: Vec<u64>,
    family: Vec<Option<&'a str>>,
}
struct Reservation<'a> {
    start: u64,
    end: u64,
    assignment: &'a Assignment,
}
struct Dispatch<'a> {
    tasks: Vec<Task<'a>>,
    rules: &'a Rules,
    closed: Calendar,
    off_duty: Calendar,
    tools: Vec<&'a str>,
    resources: Free<'a>,
    reservations: Vec<Reservation<'a>>,
    transitions: BTreeMap<(usize, &'a str, &'a str), u64>,
}

impl State {
    pub(super) fn allocate(
        &self,
        r: &Request,
        rules: &Rules,
        positions: &BTreeMap<&str, usize>,
        rows: &mut [ScheduleRow],
    ) -> Result<()> {
        let p = Problem::new(&r.model)?;
        let (x, _) = p.candidate(&p.d.start)?;
        let tools: Vec<_> = rules
            .processes
            .iter()
            .chain(self.work.iter().filter_map(|w| w.frozen_condition.as_ref()))
            .filter_map(|v| v.tool.as_deref())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let n = self.catalog.machines.len();
        let mut resources = Free {
            machine: vec![self.clock; n],
            worker: vec![self.clock; rules.workers.len()],
            tool: vec![self.clock; tools.len()],
            family: (0..n).map(|m| self.previous(m)).collect(),
        };
        for row in rows.iter().filter(|r| r.status == "running") {
            let a = &row.assignment;
            let end = row.b.unwrap();
            resources.machine[a.lane] = end;
            if let Some(k) = rules
                .workers
                .iter()
                .position(|v| Some(&v.id) == a.worker.as_ref())
            {
                resources.worker[k] = end;
            }
            if let Some(k) = tools.iter().position(|v| Some(*v) == a.tool.as_deref()) {
                resources.tool[k] = end;
            }
        }
        let mut tasks = Vec::new();
        // Reserve all issued locks, including those whose material is on hold.
        let mut reservations: Vec<_> = self
            .work
            .iter()
            .filter(|w| self.locked(w))
            .map(|w| {
                let [start, end] = w.baseline.unwrap();
                Reservation {
                    start,
                    end,
                    assignment: w.baseline_assignment.as_ref().unwrap(),
                }
            })
            .collect();
        reservations.extend(self.forecast.fixed.iter().map(|(start, end, assignment)| {
            Reservation {
                start: *start,
                end: *end,
                assignment,
            }
        }));
        reservations.sort_by_key(|p| p.start);
        for j in &p.d.jobs {
            let w = &self.work[positions[j.id.as_str()]];
            let need = rules.need(w);
            let people = if let Some(skill) = need.and_then(|v| v.skill.as_ref()) {
                rules
                    .workers
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| {
                        v.skills.contains(skill)
                            && rules
                                .setting(w)
                                .and_then(|o| o.worker.as_ref())
                                .is_none_or(|id| id == &v.id)
                    })
                    .map(|(k, _)| Some(k))
                    .collect()
            } else {
                vec![None]
            };
            let tool = need
                .and_then(|v| v.tool.as_deref())
                .and_then(|id| tools.iter().position(|&v| v == id));
            let o = rules.setting(w);
            let pinned = self.locked(w);
            tasks.push(Task {
                work: w,
                people,
                tool,
                pinned,
                until: self.part_window(w).1,
                pin_due: if pinned {
                    w.baseline.map(|t| t[0])
                } else {
                    None
                },
                earliest: o.map_or(0, |v| v.earliest),
                urgent: o.is_some_and(|v| v.urgent),
            });
        }
        // A pin affects only its resources and material ancestors.
        // An unrelated task's priority cannot change when a new baseline is issued.
        for i in (0..tasks.len()).rev() {
            for &k in &p.pred[i] {
                tasks[k].urgent |= tasks[i].urgent;
                if let Some(due) = tasks[i].pin_due {
                    tasks[k].pin_due = Some(due.min(tasks[k].pin_due.unwrap_or(due)));
                }
            }
        }
        let dispatch = Dispatch {
            tasks,
            rules,
            resources,
            tools,
            closed: self.calendar(),
            off_duty: rules
                .workers
                .iter()
                .map(|w| rules.person_calendar(w))
                .collect(),
            reservations,
            transitions: rules
                .changes
                .iter()
                .map(|v| ((v.lane, v.from.as_str(), v.to.as_str()), v.minutes))
                .collect(),
        };
        if let Some(policy) = &rules.labor {
            return dispatch.schedule_staff(self, &p, x, r, positions, rows, policy);
        }
        let (_, base) = dispatch.decode(&p, &x, &[]);
        let (best, _, _) = search::optimize_by(&p, x, r, &|q| dispatch.decode(&p, q, &base).0)?;
        let (_, slots) = dispatch.decode(&p, &best, &base);
        for (i, v) in slots.into_iter().enumerate() {
            let row = &mut rows[positions[p.d.jobs[i].id.as_str()]];
            if let Some(reason) = v.failure {
                row.status = "blocked";
                row.reason = reason.into();
            } else {
                row.a = Some(v.slot.a);
                row.b = Some(v.slot.b);
                row.assignment = dispatch.assignment(i, &v);
            }
        }
        Ok(())
    }
}
impl Dispatch<'_> {
    fn assignment(&self, i: usize, v: &Placement) -> Assignment {
        let t = &self.tasks[i];
        Assignment {
            lane: v.slot.m,
            setup: v.slot.s,
            team: None,
            worker: v.worker.map(|k| self.rules.workers[k].id.clone()),
            tool: t.tool.map(|k| self.tools[k].to_owned()),
            family: self
                .rules
                .setting(t.work)
                .and_then(|o| o.family.as_ref())
                .unwrap_or(&t.work.spec.code)
                .clone(),
        }
    }
    fn transition(&self, m: usize, from: Option<&str>, to: &str) -> u64 {
        from.and_then(|v| self.transitions.get(&(m, v, to)))
            .copied()
            .unwrap_or(0)
    }
    fn next_open(&self, m: usize, person: Option<usize>, a: u64, duration: u64) -> Option<u64> {
        let machine = fits(&self.closed[m], a, duration)?;
        // gap() recomputes setup and both calendars after every jump.
        match person {
            Some(k) => fits(&self.off_duty[k], machine, duration),
            None => Some(machine),
        }
    }
    // Only movable jobs advance the serial cursor. Reserved jobs already
    // occupy the timelines, even if their position in the search order is late.
    fn gap(
        &self,
        t: &Task,
        j: &Job,
        m: usize,
        person: Option<usize>,
        mut a: u64,
        free: &Free,
    ) -> Option<Slot> {
        let worker = person.map(|k| self.rules.workers[k].id.as_str());
        let tool = t.tool.map(|k| self.tools[k]);
        loop {
            let previous = self
                .reservations
                .iter()
                .rev()
                .find(|v| v.assignment.lane == m && v.end <= a && v.end > free.machine[m])
                .map(|v| v.assignment.family.as_str())
                .or(free.family[m]);
            let s = self.transition(m, previous, &j.group);
            let duration = s + j.ops[0].min;
            // A later fixed family can shorten the setup even if the current
            // duration fits no remaining shift. Re-evaluate at that boundary.
            let open = self.next_open(m, person, a, duration);
            let change = self
                .reservations
                .iter()
                .find(|v| v.assignment.lane == m && v.end > a)
                .map(|v| v.end);
            let next = open.into_iter().chain(change).min()?;
            if next != a {
                a = next;
                continue;
            }
            let b = a + duration;
            let mut skip = None;
            for v in self.reservations.iter().filter(|v| v.end > a) {
                let z = v.assignment;
                if b > v.start {
                    if z.lane == m
                        || (worker.is_some() && z.worker.as_deref() == worker)
                        || (tool.is_some() && z.tool.as_deref() == tool)
                    {
                        skip = Some(v.end);
                        break;
                    }
                } else if z.lane == m {
                    // Placing a new family in this gap must not invalidate the
                    // changeover on a later fixed task.
                    if self.transition(m, previous, &z.family) == z.setup
                        && self.transition(m, Some(&j.group), &z.family) != z.setup
                    {
                        skip = Some(v.end);
                    }
                    break;
                }
            }
            if let Some(end) = skip {
                a = end;
            } else {
                return Some(Slot { m, a, s, b });
            }
        }
    }
    fn find(&self, i: usize, j: &Job, ready: u64, preferred: usize, free: &Free) -> Placement {
        let t = &self.tasks[i];
        let failure = |s| Placement {
            failure: Some(s),
            ..Placement::default()
        };
        if t.people.is_empty() {
            return failure("必要資格を持つ作業者がいません");
        }
        let mut best = None;
        let mut expired = false;
        let mut rank = None;
        let cursor = if t.pinned { &self.resources } else { free };
        for &m in &j.ops[0].resources {
            let floor = ready
                .max(t.earliest)
                .max(cursor.machine[m])
                .max(t.tool.map_or(0, |k| cursor.tool[k]));
            for &worker in &t.people {
                let earliest = floor.max(worker.map_or(0, |k| cursor.worker[k]));
                if t.pinned {
                    let [a, b] = t.work.baseline.unwrap();
                    if a >= t.until {
                        return failure(tracking::WINDOW_ERROR);
                    }
                    let prior = t.work.baseline_assignment.as_ref().unwrap();
                    let s = prior.setup;
                    if a < earliest
                        || a + s + j.ops[0].min != b
                        || self.next_open(m, worker, a, b - a) != Some(a)
                    {
                        continue;
                    }
                    let v = Placement {
                        slot: Slot { m, a, s, b },
                        worker,
                        failure: None,
                    };
                    if &self.assignment(i, &v) == prior {
                        return v;
                    }
                    continue;
                }
                let Some(slot) = self.gap(t, j, m, worker, earliest, cursor) else {
                    continue;
                };
                if slot.a >= t.until {
                    expired = true;
                    continue;
                }
                let key = (slot.b, slot.s, m != preferred, slot.a, m, worker);
                if rank.is_none_or(|old| key < old) {
                    rank = Some(key);
                    best = Some(Placement {
                        slot,
                        worker,
                        failure: None,
                    });
                }
            }
        }
        best.unwrap_or_else(|| {
            failure(if expired {
                tracking::WINDOW_ERROR
            } else if t.pinned {
                "固定した時刻・設備・段取り・担当を維持できません"
            } else {
                HORIZON_ERROR
            })
        })
    }
    fn decode(&self, p: &Problem, x: &Candidate, base: &[Placement]) -> (Score, Vec<Placement>) {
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
        let mut out = vec![Placement::default(); q.len()];
        let mut seen = vec![false; q.len()];
        let mut score = [0; 5];
        while !q.is_empty() {
            let pos = q
                .iter()
                .position(|&i| p.pred[i].iter().all(|&k| seen[k]))
                .expect("checked DAG");
            let i = q.remove(pos);
            let j = &p.d.jobs[i];
            let ready = p.pred[i].iter().fold(j.rel, |a, &k| a.max(out[k].slot.b));
            let v = if p.pred[i].iter().any(|&k| out[k].failure.is_some()) {
                Placement {
                    failure: Some("前工程が未割付です"),
                    ..Placement::default()
                }
            } else {
                self.find(i, j, ready, x.machines[i], &free)
            };
            seen[i] = true;
            out[i] = v;
            if v.failure.is_some() || self.tasks[i].pinned {
                continue;
            }
            let Slot { b, m, .. } = v.slot;
            free.machine[m] = b;
            free.family[m] = Some(&j.group);
            if let Some(k) = v.worker {
                free.worker[k] = b;
            }
            if let Some(k) = self.tasks[i].tool {
                free.tool[k] = b;
            }
        }
        // Inspect fixed transitions in chronological order after filling gaps.
        // A predecessor with a changed setup must not release a downstream lot.
        for (i, _) in self.tasks.iter().enumerate().filter(|(_, t)| t.pinned) {
            if out[i].failure.is_some() {
                continue;
            }
            let Slot { a, m, s, .. } = out[i].slot;
            let previous = out
                .iter()
                .enumerate()
                .filter(|(_, v)| v.failure.is_none() && v.slot.m == m && v.slot.b <= a)
                .max_by_key(|(_, v)| v.slot.b)
                .map(|(k, _)| p.d.jobs[k].group.as_str())
                .or(self.resources.family[m]);
            if self.transition(m, previous, &p.d.jobs[i].group) != s {
                out[i].failure = Some("固定した段取り時間を維持できません");
            }
        }
        for (i, j) in p.d.jobs.iter().enumerate() {
            if p.pred[i].iter().any(|&k| out[k].failure.is_some()) {
                out[i].failure = Some("前工程が未割付です");
            }
            let v = out[i];
            let members = &self.tasks[i].work.member_due;
            if v.failure.is_some() {
                let count = members.len().max(1) as u64;
                score[0] += 1000 * count;
                score[1] += MAX_MINUTE * 161 * count;
                continue;
            }
            let Slot { a, b, m, s } = v.slot;
            let deadlines = if members.is_empty() {
                std::slice::from_ref(&j.due)
            } else {
                members.as_slice()
            };
            for &due in deadlines {
                score[0] += u64::from(b > due);
                score[1] += b.saturating_sub(due);
            }
            score[2] += s;
            if let Some(prev) = base.get(i) {
                score[3] += u64::from(
                    (a, b, m, v.worker) != (prev.slot.a, prev.slot.b, prev.slot.m, prev.worker),
                );
            }
            score[4] = score[4].max(b);
        }
        (score, out)
    }
}

// One run has one changeover family and one physical reservation.
impl Rules {
    pub(super) fn validate_family(&self, w: &Work, code: &str) -> Result<()> {
        check(
            self.setting(w)
                .is_none_or(|o| o.lane.is_none() && o.worker.is_none()),
            "炉ランにまとめる前に個別の設備・担当指定を解除してください",
        )?;
        check(
            self.setting(w)
                .and_then(|o| o.family.as_deref())
                .is_none_or(|f| f == code),
            "ランの品種はレシピコードです。作業別の品種指定を解除してください",
        )
    }
    pub(super) fn merge_members(&mut self, members: &[&Work], family: &str) {
        let mut merged = Override {
            id: members[0].id.clone(),
            family: Some(family.to_owned()),
            ..Override::default()
        };
        for w in members {
            if let Some(o) = self.setting(w) {
                merged.earliest = merged.earliest.max(o.earliest);
                merged.urgent |= o.urgent;
                merged.pin |= o.pin;
            }
        }
        self.overrides
            .retain(|o| !members.iter().any(|w| w.id == o.id));
        self.overrides.push(merged);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct MachineCalendar {
    machine: String,
    shifts: Vec<[u64; 2]>,
}

#[derive(Clone, Default)]
pub(super) struct ManagedRows {
    workers: BTreeSet<String>,
    processes: BTreeSet<(String, Option<usize>)>,
    lanes: BTreeSet<usize>,
}

impl ManagedRows {
    pub(super) fn check_copy(&self, code: &str) -> Result<()> {
        check(!self.processes.contains(&(code.to_owned(),None)),
          "承認済みの共通条件です。コピーせずに工程を追加し、版別資源をマスタ改訂で申請してください")
    }
    // Ordinary plan edits replace the entire rules object. Match by business
    // key, not position. A new per-version override must not mask a managed default.
    pub(super) fn check_edit(&self, old: &Rules, next: &Rules) -> Result<()> {
        for id in &self.workers {
            let value = |r: &Rules| r.workers.iter().find(|w| &w.id == id).map(|w| json!(w));
            check(
                value(old) == value(next),
                &format!("作業者 {id} は承認済みです。マスタ改訂から変更してください"),
            )?;
        }
        for (code, revision) in &self.processes {
            let rows = |r: &Rules| {
                r.processes
                    .iter()
                    .filter(|p| p.code == *code && (revision.is_none() || p.revision == *revision))
                    .map(|p| (p.revision, p.clone()))
                    .collect::<BTreeMap<_, _>>()
            };
            check(
                rows(old) == rows(next),
                &format!("工程 {code} の承認済み資源はマスタ改訂から変更してください"),
            )?;
        }
        for &lane in &self.lanes {
            check(
                old.lane_shifts(lane) == next.lane_shifts(lane),
                &format!(
                    "設備番号 {} の承認済み勤務帯はマスタ改訂から変更してください",
                    lane + 1
                ),
            )?;
        }
        Ok(())
    }
}

impl Rules {
    fn lane_shifts(&self, lane: usize) -> Vec<[u64; 2]> {
        let mut slots = self
            .shifts
            .iter()
            .filter(|w| w.lane == lane)
            .map(|w| [w.start, w.end])
            .collect::<Vec<_>>();
        slots.sort_unstable();
        slots
    }
    // Adding pay data must never silently replace the factory-wide scoring
    // objective. An activation is part of the reviewed change and its delta.
    pub(super) fn review_staffing_mode(
        &mut self,
        enable: bool,
        workers: &[Worker],
        processes: &[Requirement],
        delta: &mut control::Delta,
    ) -> Result<()> {
        let needed = workers.iter().any(|w| w.profile.is_some())
            || processes.iter().any(|p| p.crew.is_some());
        if enable {
            check(
                needed,
                "人員最適化の切替には作業者の費用・能率または工程別の人員を指定してください",
            )?;
        }
        if self.labor.is_none() && needed {
            check(enable,"初回の費用・能率・区分別人員の登録には、工場全体の人員最適化への切替を明示してください")?;
            self.labor = Some(Default::default());
            delta.note("工場全体の人員最適化".to_string(), true);
        }
        Ok(())
    }
    pub(super) fn merge_master_rows(
        &mut self,
        workers: Vec<Worker>,
        processes: Vec<Requirement>,
        calendars: Vec<MachineCalendar>,
        catalog: &Catalog,
        protected: &mut ManagedRows,
        delta: &mut control::Delta,
    ) -> Result<()> {
        let mut seen = BTreeSet::new();
        for mut calendar in calendars {
            let key = format!("設備勤務 {}", calendar.machine);
            check(seen.insert(key.clone()), &format!("{key} が重複しています"))?;
            let lane = catalog
                .machines
                .iter()
                .position(|m| m.code == calendar.machine)
                .ok_or_else(|| format!("{key} は未登録です"))?;
            let slots = &mut calendar.shifts;
            slots.sort_unstable();
            check(
                !slots.is_empty()
                    && slots.len() <= 512
                    && slots.iter().all(|[a, b]| a < b && *b <= 1440)
                    && slots.windows(2).all(|w| w[0][1] <= w[1][0]),
                &format!("{key} は08:00起点の0～1440分で、重ならない時間帯を指定してください"),
            )?;
            let before = self.lane_shifts(lane);
            protected.lanes.insert(lane);
            if &before == slots {
                delta.note(key, false);
                continue;
            }
            if before.is_empty() {
                delta.note(key, true)
            } else {
                delta.replaced.insert(key, json!(before));
            }
            self.shifts.retain(|w| w.lane != lane);
            self.shifts.extend(
                slots
                    .iter()
                    .map(|&[start, end]| Window { lane, start, end }),
            );
        }
        for w in workers {
            protected.workers.insert(w.id.clone());
            let key = format!("作業者 {}", w.id);
            check(seen.insert(key.clone()), &format!("{key} が重複しています"))?;
            if let Some(row) = self.workers.iter_mut().find(|r| r.id == w.id) {
                if json!(row) == json!(w) {
                    delta.note(key, false)
                } else {
                    delta.replaced.insert(key, json!(row));
                    *row = w;
                }
            } else {
                self.workers.push(w);
                delta.note(key, true)
            }
        }
        for p in processes {
            protected.processes.insert((p.code.clone(), p.revision));
            let key = format!(
                "資源 {} / {}",
                p.code,
                p.revision
                    .map(|r| format!("第{r}版"))
                    .unwrap_or_else(|| "共通".into())
            );
            check(seen.insert(key.clone()), &format!("{key} が重複しています"))?;
            if let Some(row) = self
                .processes
                .iter_mut()
                .find(|r| r.code == p.code && r.revision == p.revision)
            {
                if *row == p {
                    delta.note(key, false)
                } else {
                    delta.replaced.insert(key, json!(row));
                    *row = p;
                }
            } else {
                self.processes.push(p);
                delta.note(key, true)
            }
        }
        Ok(())
    }
}
