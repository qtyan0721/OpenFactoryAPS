//! Costing and parallel cutter allocation. All settlement amounts are integer
//! thousandths of a yen, so a price per metre times millimetres is exact.
use super::*;

const MAX_RATE: u64 = 100_000;

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Cutter {
    pub(super) lane: usize,
    setup: u64,
    per_cut: u64,
    per_min: u64,
}
impl Cutter {
    pub(super) fn rate_for_layout(self, reels: u64, cuts: u64) -> u64 {
        (reels * self.setup + cuts * self.per_cut) * self.per_min * 1000
    }

    pub(super) fn duration(self, cuts: u64) -> u64 {
        self.setup + self.per_cut * cuts
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Costing {
    material_per_m: u64,
    disposal_per_m: u64,
    remnant_percent: u64,
    late_per_min: u64,
    #[serde(default)]
    order_rates: BTreeMap<String, u64>,
    primary_per_min: u64,
    #[serde(default)]
    others: Vec<Cutter>,
    #[serde(default)]
    pub(super) on_time_only: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Estimate {
    material: u64,
    credit: u64,
    disposal: u64,
    machine: u64,
    delay: u64,
    existing: u64,
    pub(super) total: u64,
}

impl Costing {
    pub(super) fn late_rate(&self, d: &Demand) -> u64 {
        self.order_rates
            .get(&d.ticket)
            .copied()
            .unwrap_or(self.late_per_min)
    }
}

impl Query {
    pub(super) fn cutters(&self) -> impl Iterator<Item = Cutter> + '_ {
        let first = Cutter {
            lane: self.lane,
            setup: self.setup,
            per_cut: self.per_cut,
            per_min: self.costing.as_ref().map_or(0, |r| r.primary_per_min),
        };
        std::iter::once(first).chain(self.costing.iter().flat_map(|r| r.others.iter().copied()))
    }

    pub(super) fn validate_costing(&self, state: &State) -> Result<()> {
        let Some(r) = &self.costing else {
            return Ok(());
        };
        let valid_material = (1..=MAX_RATE).contains(&r.material_per_m)
            && r.disposal_per_m <= MAX_RATE
            && r.remnant_percent <= 100
            && r.late_per_min <= MAX_RATE;
        check(valid_material,
              "材料単価は1〜100000円、廃棄・遅延単価は0〜100000円、残材評価率は0〜100%で指定してください")?;
        check(
            r.order_rates
                .iter()
                .all(|(k, &v)| v <= MAX_RATE && self.orders.iter().any(|d| &d.ticket == k)),
            "注文別の遅延単価は対象の注文番号に0〜100000円で指定してください",
        )?;
        let mut seen = BTreeSet::new();
        let valid_machines = r.others.len() <= 3
            && self.cutters().all(|m| {
                m.lane < state.catalog.machines.len()
                    && seen.insert(m.lane)
                    && (1..=720).contains(&m.setup)
                    && (1..=720).contains(&m.per_cut)
                    && m.per_min <= MAX_RATE
            });
        check(valid_machines,"切断機は重複なく4台まで。巻替・切断は1〜720分、設備単価は0〜100000円で指定してください")
    }

    pub(super) fn check_delivery(&self, c: &Cost) -> Result<()> {
        let strict = self.costing.as_ref().is_some_and(|r| r.on_time_only);
        check(!strict || (c.delay == 0 && c.extra_delay == 0),
              "納期内かつ既存作業の遅れを増やさない案がありません。設備・納期・絞り込み条件を確認してください")
    }

    // Use only validated, engine-generated slots. Even at 24 reels of 1e9 mm
    // and the maximum rates, each amount and the total fit a JS safe integer.
    pub(super) fn estimate(&self, c: &Cost, ready: &[u64], slots: &[Slot]) -> Option<Estimate> {
        let r = self.costing.as_ref()?;
        let material = c.input * r.material_per_m;
        let credit = c.remnant * r.material_per_m * r.remnant_percent / 100;
        let disposal = c.loss * r.disposal_per_m;
        let machine = slots
            .iter()
            .map(|&(a, b, lane)| {
                let m = self
                    .cutters()
                    .find(|m| m.lane == lane)
                    .expect("validated lane");
                (b - a) * m.per_min * 1000
            })
            .sum::<u64>();
        let delay = self
            .orders
            .iter()
            .zip(ready)
            .map(|(d, &end)| end.saturating_sub(d.due) * r.late_rate(d) * 1000)
            .sum::<u64>();
        let existing = c.extra_delay * r.late_per_min * 1000;
        Some(Estimate {
            material,
            credit,
            disposal,
            machine,
            delay,
            existing,
            total: material - credit + disposal + machine + delay + existing,
        })
    }
}

// Routes are ranked provisionally using each machine's own queue and outages.
// Only a complete replay on the real scheduler can admit a plan for selection.
#[derive(Clone)]
struct Route {
    next: [u64; 4],
    slots: Vec<Slot>,
    ready: [u64; 16],
    machine: u64,
    finish: u64,
}

impl Route {
    fn rank(&self, q: &Query, goal: usize) -> [u64; 4] {
        let r = q.costing.as_ref().unwrap();
        let mut delay = 0;
        let mut cost = self.machine;
        for (d, &end) in q.orders.iter().zip(&self.ready) {
            let late = end.saturating_sub(d.due);
            delay += late;
            cost += late * r.late_rate(d);
        }
        match goal {
            0 => [cost, delay, self.finish, self.machine],
            1 => [delay, self.finish, cost, self.machine],
            _ => [self.finish, delay, cost, self.machine],
        }
    }
}

pub(super) struct Trial {
    pub(super) layout: usize,
    pub(super) lanes: Vec<usize>,
    cost: Cost,
    total: u64,
}

// Interleave objective leaders. Reserve positions for the primary-only
// baseline, even when it would be pruned by parallel, faster arrangements.
pub(super) fn rank(c: Cost, total: u64, goal: &str) -> Rank {
    let d = c.delay + c.extra_delay;
    match goal {
        "material" => [c.loss, d, total, c.late, c.end, c.input, c.reels],
        "delivery" => [d, c.late, c.loss, total, c.end, c.input, c.reels],
        _ => [total, d, c.loss, c.late, c.end, c.input, c.reels],
    }
}

pub(super) const GOALS: [&str; 4] = ["economy", "material", "delivery", "primary"];

impl Query {
    // Allocate complete reels, never individual cuts, across the enabled lanes.
    pub(super) fn trials(
        &self,
        state: &State,
        prior: &[ScheduleRow],
        layouts: &[Layout],
        sizes: &[u64],
        budget: usize,
        pruned: &mut bool,
    ) -> Vec<Trial> {
        let machines = self.cutters().collect::<Vec<_>>();
        let calendar = state.calendar();
        let mut next = [state.clock; 4];
        for (k, m) in machines.iter().enumerate() {
            for row in prior.iter().filter(|r| r.assignment.lane == m.lane) {
                next[k] = next[k].max(row.b.unwrap_or(0).min(MAX_MINUTE));
            }
        }
        let mut trials = Vec::new();
        for (layout, groups) in layouts.iter().enumerate() {
            let mut beam = vec![Route {
                next,
                slots: vec![],
                ready: [0; 16],
                machine: 0,
                finish: 0,
            }];
            for g in groups {
                let cuts = self.balance(g, sizes).unwrap().cuts;
                let mut expanded = vec![];
                for prev in beam {
                    for (k, &m) in machines.iter().enumerate() {
                        let t = m.duration(cuts);
                        if t > 720 {
                            continue;
                        }
                        let mut row = prev.clone();
                        // A long pre-existing queue can move under GA/SA; retain
                        // a low-priority candidate even if this estimate overflows.
                        let a = capacity::fits(&calendar[m.lane], row.next[k], t)
                            .unwrap_or(MAX_MINUTE.max(row.next[k]));
                        let b = a + t;
                        row.next[k] = b;
                        row.slots.push((a, b, m.lane));
                        row.finish = row.finish.max(b);
                        row.machine += t * m.per_min;
                        for &j in &g.parts {
                            row.ready[j] = row.ready[j].max(b)
                        }
                        expanded.push(row);
                    }
                }
                if expanded.len() <= 16 {
                    beam = expanded;
                } else {
                    *pruned = true;
                    let mut keep = BTreeSet::new();
                    for k in 0..3 {
                        let mut ids: Vec<_> = (0..expanded.len()).collect();
                        ids.sort_by_cached_key(|&i| expanded[i].rank(self, k));
                        keep.extend(ids.into_iter().take(5));
                    }
                    if let Some(i) = expanded
                        .iter()
                        .position(|v| v.slots.iter().all(|s| s.2 == self.lane))
                    {
                        keep.insert(i);
                    }
                    beam = expanded
                        .into_iter()
                        .enumerate()
                        .filter_map(|(i, row)| keep.contains(&i).then_some(row))
                        .collect();
                }
            }
            for row in beam {
                let end = row.slots.iter().map(|s| s.1).collect::<Vec<_>>();
                let (cost, ready) = self.score(groups, sizes, state.clock, &end, 0);
                let total = self.estimate(&cost, &ready, &row.slots).unwrap().total;
                trials.push(Trial {
                    layout,
                    lanes: row.slots.iter().map(|s| s.2).collect(),
                    cost,
                    total,
                });
            }
        }
        if trials.len() <= budget {
            return trials;
        }
        *pruned = true;
        let mut ranks = Vec::new();
        for goal in GOALS {
            let mut ids = (0..trials.len())
                .filter(|&i| goal != "primary" || trials[i].lanes.iter().all(|&m| m == self.lane))
                .collect::<Vec<_>>();
            // A cheap late primary route is not a valid baseline in strict
            // mode. Other objectives still retain alternatives for reordering.
            let strict_baseline = goal == "primary" && self.costing.as_ref().unwrap().on_time_only;
            ids.sort_by_key(|&i| {
                let row = &trials[i];
                (
                    strict_baseline && row.cost.delay > 0,
                    rank(row.cost, row.total, goal),
                )
            });
            ranks.push(ids);
        }
        let mut keep = BTreeSet::new();
        'pick: for k in 0..budget {
            for ids in &ranks {
                if let Some(&i) = ids.get(k) {
                    keep.insert(i);
                }
                if keep.len() == budget {
                    break 'pick;
                }
            }
        }
        trials
            .into_iter()
            .enumerate()
            .filter_map(|(i, t)| keep.contains(&i).then_some(t))
            .collect()
    }
}
