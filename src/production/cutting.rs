//! One-dimensional cutting stock. A group is one physical feed, one work
//! operation and one release time for all its outputs. No joins or partial fills.
use super::*;
mod economics;
use economics::{Costing, Estimate};
type Slot = (u64, u64, usize);

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Stock {
    lot: String,
    offset: u64,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Demand {
    ticket: String,
    length: u64,
    qty: usize,
    due: u64,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Query {
    id: String,
    item: String,
    cores: usize,
    lane: usize,
    kerf: u64,
    trim: u64,
    min_keep: u64,
    setup: u64,
    per_cut: u64,
    mm_per_minute: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    costing: Option<Costing>,
    stock: Vec<Stock>,
    orders: Vec<Demand>,
}
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Ord, PartialOrd)]
#[serde(deny_unknown_fields)]
struct Group {
    stock: usize,
    parts: Vec<usize>,
}
type Layout = Vec<Group>;
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    query: Query,
    groups: Layout,
    method: String,
    slots: Vec<Slot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    estimate: Option<Estimate>,
}
#[derive(Serialize, Debug, Clone)]
struct Output {
    kind: &'static str,
    ticket: Option<String>,
    due: Option<u64>,
    length: u64,
}
impl Output {
    fn other(kind: &'static str, length: u64) -> Self {
        Self {
            kind,
            length,
            ticket: None,
            due: None,
        }
    }
    fn waste(&self) -> bool {
        matches!(self.kind, "trim" | "short")
    }
}
#[derive(Serialize, Default, Clone)]
pub(super) struct Register {
    batches: BTreeMap<String, Plan>,
    outputs: BTreeMap<String, Output>,
    jobs: BTreeMap<String, String>,
}
impl Register {
    pub(super) fn assigned(&self, k: &str) -> bool {
        self.outputs.get(k).is_some_and(|p| p.kind == "order")
    }
    pub(super) fn waste(&self, k: &str) -> bool {
        self.outputs.get(k).is_some_and(Output::waste)
    }
    pub(super) fn contains(&self, k: &str) -> bool {
        self.jobs.contains_key(k)
    }
}
#[derive(Clone, Copy, Debug, Serialize, Default)]
struct Cost {
    input: u64,
    product: u64,
    kerf: u64,
    trim: u64,
    short: u64,
    remnant: u64,
    cuts: u64,
    late: u64,
    delay: u64,
    extra_delay: u64,
    end: u64,
    reels: u64,
    loss: u64,
    score: u64,
}
type Rank = [u64; 7];
impl Cost {
    fn rank(&self, goal: usize) -> Rank {
        let d = self.delay + self.extra_delay;
        let a = match goal {
            0 => [self.score, d, self.loss],
            1 => [self.loss, d, self.score],
            _ => [d, self.late, self.loss],
        };
        [
            a[0], a[1], a[2], self.late, self.input, self.end, self.reels,
        ]
    }
}
#[derive(Clone, Copy)]
struct Balance {
    input: u64,
    product: u64,
    cuts: u64,
    tail: u64,
    minutes: u64,
}
impl Query {
    fn validate(&self, s: &State) -> Result<Vec<u64>> {
        check(
            ident(&self.id)
                && self.id.len() <= 20
                && !s.cutting.batches.contains_key(&self.id)
                && !s.retired.contains(&self.job(0))
                && s.position(&self.job(0)).is_err(),
            "取り合わせ番号は未使用の半角大文字・数字等20字以内で指定してください",
        )?;
        check(
            label(&self.item)
                && (1..=16).contains(&self.cores)
                && self.lane < s.catalog.machines.len(),
            "品目・芯数・切断設備を確認してください",
        )?;
        check(
            self.kerf <= 1_000_000_000
                && self.trim <= 1_000_000_000
                && (1..=1_000_000_000).contains(&self.min_keep),
            "刃幅・端面除去長・最小保管長が範囲外です",
        )?;
        check(
            (1..=720).contains(&self.setup)
                && (1..=720).contains(&self.per_cut)
                && (1..=10000).contains(&self.mm_per_minute),
            "巻替時間と1切断の時間は1～720分、遅れ1分の換算は1～10000 mmです",
        )?;
        check(
            (1..=24).contains(&self.stock.len()) && (1..=16).contains(&self.orders.len()),
            "材料は1～24ロット、注文は1～16行を選択してください",
        )?;
        self.validate_costing(s)?;
        let mut keys = BTreeSet::new();
        let mut sizes = Vec::new();
        for r in &self.stock {
            let l = s.lots.get(&r.lot).ok_or("材料ロットが見つかりません")?;
            check(
                keys.insert(&r.lot)
                    && l.material.unit == "mm"
                    && l.material.item == self.item
                    && s.tracking
                        .lengths
                        .get(&r.lot)
                        .is_some_and(|ss| ss.len() == self.cores),
                "材料の重複、品目、単位または芯数に不一致があります",
            )?;
            check(
                !s.cutting.assigned(&r.lot)
                    && !s.tracking.kept.contains_key(&r.lot)
                    && l.counts.as_ref().is_some_and(|c| c.good == l.material.qty)
                    && l.reserved == l.consumed
                    && l.consumed == r.offset
                    && r.offset < l.material.qty,
                "注文材、予約・保留、使用済みの位置を確認してください",
            )?;
            sizes.push(l.material.qty - r.offset);
        }
        let mut tickets = BTreeSet::new();
        let mut n = 0;
        for d in &self.orders {
            check(
                ident(&d.ticket)
                    && tickets.insert(&d.ticket)
                    && !s
                        .cutting
                        .outputs
                        .values()
                        .any(|p| p.ticket.as_ref() == Some(&d.ticket)),
                "注文番号が不正または重複しています。登録済みの取り合わせも確認してください",
            )?;
            check(
                (1..=1_000_000_000).contains(&d.length)
                    && (1..=36).contains(&d.qty)
                    && (1..=MAX_MINUTE).contains(&d.due),
                "注文の長さ・本数・納期を確認してください",
            )?;
            n += d.qty;
            check(
                sizes.iter().any(|&v| v >= d.length + self.leading()),
                "1本分を連続して取れる材料がありません。端面と刃幅も確認してください",
            )?;
        }
        check(n <= 36, "1回の試算は合計36本までです")?;
        let required = self
            .orders
            .iter()
            .map(|o| o.length * o.qty as u64)
            .sum::<u64>();
        check(
            required <= sizes.iter().sum::<u64>(),
            "注文の合計長が材料の合計残長を超えています",
        )?;
        Ok(sizes)
    }
    fn leading(&self) -> u64 {
        if self.trim > 0 {
            self.trim + self.kerf
        } else {
            0
        }
    }
    // A positive offcut needs its own separating cut and at least one real mm,
    // just like a single wire order. Exact fits consume no terminal kerf.
    fn balance(&self, g: &Group, sizes: &[u64]) -> Option<Balance> {
        let input = *sizes.get(g.stock)?;
        if !(1..=14).contains(&g.parts.len()) {
            return None;
        }
        let product = g.parts.iter().map(|&i| self.orders[i].length).sum::<u64>();
        let mut cuts = (g.parts.len() - 1) as u64 + u64::from(self.trim > 0);
        let free = input.checked_sub(product + self.trim + cuts * self.kerf)?;
        let tail = if free == 0 {
            0
        } else if free > self.kerf {
            cuts += 1;
            free - self.kerf
        } else {
            return None;
        };
        // Geometry is shared. A cut may fit on a faster secondary machine
        // even when it exceeds the primary machine's duration limit.
        let minutes = self.cutters().map(|m| m.duration(cuts)).min()?;
        (minutes <= 720).then_some(Balance {
            input,
            product,
            cuts,
            tail,
            minutes,
        })
    }
    fn pieces(&self, g: &Group, b: &Balance) -> Vec<Output> {
        let mut out = Vec::new();
        if self.trim > 0 {
            out.push(Output::other("trim", self.trim));
        }
        for &k in &g.parts {
            let d = &self.orders[k];
            out.push(Output {
                kind: "order",
                ticket: Some(d.ticket.clone()),
                due: Some(d.due),
                length: d.length,
            });
        }
        if b.tail > 0 {
            out.push(Output::other(
                if b.tail < self.min_keep {
                    "short"
                } else {
                    "remnant"
                },
                b.tail,
            ));
        }
        out
    }
    fn job(&self, i: usize) -> String {
        format!("{}-{:02}", self.id, i + 1)
    }
    fn score(
        &self,
        groups: &[Group],
        sizes: &[u64],
        clock: u64,
        finish: &[u64],
        extra: u64,
    ) -> (Cost, Vec<u64>) {
        let mut cost = Cost {
            extra_delay: extra,
            ..Default::default()
        };
        let mut last = vec![0; self.orders.len()];
        let mut end = clock;
        for (i, g) in groups.iter().enumerate() {
            let b = self.balance(g, sizes).expect("validated pattern");
            end = finish.get(i).copied().unwrap_or(end + b.minutes);
            cost.end = cost.end.max(end);
            cost.reels += 1;
            cost.input += b.input;
            cost.product += b.product;
            cost.kerf += b.cuts * self.kerf;
            cost.trim += self.trim;
            cost.cuts += b.cuts;
            if b.tail < self.min_keep {
                cost.short += b.tail;
            } else {
                cost.remnant += b.tail;
            }
            for &k in &g.parts {
                last[k] = last[k].max(end);
            }
        }
        for (d, &at) in self.orders.iter().zip(&last) {
            cost.delay += at.saturating_sub(d.due);
            cost.late += u64::from(at > d.due);
        }
        cost.loss = cost.short + cost.trim + cost.kerf;
        cost.score = cost.loss + self.mm_per_minute * (cost.delay + extra);
        (cost, last)
    }
}

impl State {
    fn place_cut(
        &mut self,
        q: &Query,
        sizes: &[u64],
        groups: &[Group],
        lanes: &[usize],
        method: &str,
        prior: &[ScheduleRow],
    ) -> Result<(Vec<Slot>, u64)> {
        check(
            !groups.is_empty() && groups.len() <= sizes.len() && lanes.len() == groups.len(),
            "巻材の割当数が不正です",
        )?;
        let mut used = BTreeSet::new();
        let mut counts = vec![0; q.orders.len()];
        for g in groups {
            check(
                used.insert(g.stock) && g.stock < sizes.len() && (1..=14).contains(&g.parts.len()),
                "同じ材料の二重使用または切出し位置の不正があります",
            )?;
            for &j in &g.parts {
                check(j < counts.len(), "対象注文がありません")?;
                counts[j] += 1;
            }
            check(
                q.balance(g, sizes).is_some(),
                "材料長・刃幅・加工時間を満たさない取り合わせです",
            )?;
        }
        check(
            q.orders.iter().zip(counts).all(|(o, n)| o.qty == n),
            "注文ごとの本数と割当が一致しません",
        )?;
        self.issued = None;
        for (i, g) in groups.iter().enumerate() {
            let id = q.job(i);
            let stock = &q.stock[g.stock];
            let b = q.balance(g, sizes).unwrap();
            let machine = q
                .cutters()
                .find(|m| m.lane == lanes[i])
                .ok_or("割付先が指定した切断機に含まれていません")?;
            let minutes = machine.duration(b.cuts);
            check(minutes <= 720, "割付先の切断機で1巻720分を超えます")?;
            let labels = q.pieces(g, &b);
            let port = |qty| Port {
                item: q.item.clone(),
                qty,
                unit: "mm".into(),
            };
            let spec = Master {
                code: format!("W-{id}"),
                name: "取り合わせ切断".into(),
                lane: machine.lane,
                minutes,
                wire: None,
                kind: if b.cuts == 0 {
                    Kind::Process
                } else {
                    Kind::Split
                },
                kerf: if b.cuts == 0 { 0 } else { q.kerf },
                inputs: vec![port(b.input)],
                outputs: labels.iter().map(|p| port(p.length)).collect(),
            };
            let due = g.parts.iter().map(|&k| q.orders[k].due).min().unwrap();
            self.register_wire(
                id.clone(),
                q.id.clone(),
                stock.lot.clone(),
                stock.offset,
                spec,
                due,
                format!("取り合わせ {}", q.id),
                1 + usize::from(q.trim > 0),
                true,
            )?;
            self.cutting.jobs.insert(id, q.id.clone());
            for (k, p) in self.work.last().unwrap().outputs.iter().zip(labels) {
                self.cutting.outputs.insert(k.clone(), p);
            }
        }
        let rows = self.schedule(method)?;
        let mut extra = 0;
        for (w, (old, new)) in self.work.iter().zip(prior.iter().zip(&rows)) {
            if old.status != "pending" {
                continue;
            }
            check(
                new.status == "pending"
                    && new.b.is_some_and(|b| b <= MAX_MINUTE)
                    && (!old.locked
                        || (old.a == new.a && old.b == new.b && old.assignment == new.assignment)),
                "既存の割付または固定を維持できません",
            )?;
            extra += new.b.unwrap().saturating_sub(w.due.max(old.b.unwrap()));
        }
        let mut slots = vec![];
        for (r, &lane) in rows.iter().skip(prior.len()).zip(lanes) {
            check(
                r.status == "pending"
                    && r.b.is_some_and(|b| b <= MAX_MINUTE)
                    && r.assignment.lane == lane,
                "計画期間内に切断作業を割り付けられません",
            )?;
            slots.push((r.a.unwrap(), r.b.unwrap(), r.assignment.lane));
        }
        Ok((slots, extra))
    }

    // Replay only the chosen layout. Derive every length and quality restriction
    // from the physical stock again, never from client-provided KPI totals.
    pub(super) fn commit_cut(&mut self, plan: Plan) -> Result<()> {
        let sizes = plan.query.validate(self)?;
        let prior = self.schedule(&plan.method)?;
        let lanes = plan.slots.iter().map(|s| s.2).collect::<Vec<_>>();
        let (slots, extra) = self.place_cut(
            &plan.query,
            &sizes,
            &plan.groups,
            &lanes,
            &plan.method,
            &prior,
        )?;
        check(
            slots == plan.slots,
            "試算時と予定が異なります。取り合わせを再計算してください",
        )?;
        let end = slots.iter().map(|s| s.1).collect::<Vec<_>>();
        let (cost, ready) = plan
            .query
            .score(&plan.groups, &sizes, self.clock, &end, extra);
        plan.query.check_delivery(&cost)?;
        check(
            plan.query.estimate(&cost, &ready, &slots) == plan.estimate,
            "試算費用と再計算結果が一致しません。再試算してください",
        )?;
        self.cutting.batches.insert(plan.query.id.clone(), plan);
        Ok(())
    }

    pub(super) fn cancel_cuts(&mut self, id: &str) -> Result<()> {
        let jobs = self
            .work
            .iter()
            .filter(|w| w.start.is_none() && self.cutting.jobs.get(&w.id).is_some_and(|k| k == id))
            .map(|w| (w.id.clone(), w.outputs.clone()))
            .collect::<Vec<_>>();
        check(!jobs.is_empty(), "取り消せる未着手の取り合わせがありません")?;
        for (work, outputs) in jobs.into_iter().rev() {
            self.cutting.jobs.remove(&work);
            for k in outputs {
                self.cutting.outputs.remove(&k);
            }
            self.apply(Command::Cancel { id: work })?;
        }
        if !self.cutting.jobs.values().any(|v| v == id) {
            self.cutting.batches.remove(id);
        }
        Ok(())
    }
}

impl State {
    pub(super) fn optimize_cuts(&self, q: Query, method: &str) -> Result<Value> {
        let sizes = q.validate(self)?;
        let prior = self.schedule(method)?;
        let start = prior
            .iter()
            .filter(|r| r.assignment.lane == q.lane)
            .filter_map(|r| r.b)
            .max()
            .unwrap_or(0)
            .max(self.clock);
        let budget = match (method, self.work.len()) {
            ("base", 0..=32) => 96,
            ("base", _) => 32,
            (_, 0..=32) => 18,
            _ => 6,
        };
        let priced = q.costing.is_some();
        let layout_budget =
            if priced && q.stock.len() <= 4 && q.orders.iter().map(|d| d.qty).sum::<usize>() <= 4 {
                2048
            } else if priced {
                budget.max(48) * 2
            } else {
                budget
            };
        let (layouts, mut pruned) = q.candidates(self, &sizes, start, layout_budget)?;
        let routes = if priced {
            q.trials(self, &prior, &layouts, &sizes, budget * 2, &mut pruned)
                .into_iter()
                .map(|t| (t.layout, t.lanes))
                .collect::<Vec<_>>()
        } else {
            layouts
                .iter()
                .enumerate()
                .map(|(i, v)| (i, vec![q.lane; v.len()]))
                .collect()
        };
        let tested = routes.len();
        let mut failed = 0;
        let mut failure = String::new();
        let mut feasible = vec![];
        let mut late_rejected = 0;
        for (index, lanes) in routes {
            let groups = &layouts[index];
            let mut trial = self.clone();
            let (slots, extra) = match trial.place_cut(&q, &sizes, groups, &lanes, method, &prior) {
                Ok(v) => v,
                Err(e) => {
                    failed += 1;
                    failure = e;
                    continue;
                }
            };
            let end = slots.iter().map(|s| s.1).collect::<Vec<_>>();
            let (cost, ready) = q.score(groups, &sizes, start, &end, extra);
            if let Err(e) = q.check_delivery(&cost) {
                failed += 1;
                late_rejected += 1;
                failure = e;
                continue;
            }
            let estimate = q.estimate(&cost, &ready, &slots);
            feasible.push((cost, ready, groups, slots, estimate));
        }
        if feasible.is_empty() && late_rejected > 0 {
            return Err("探索した候補には納期内で既存作業の遅れを増やさない案がありません。設備・納期・絞り込み条件を確認してください".into());
        }
        check(
            !feasible.is_empty(),
            &format!("候補の割付ができません。{failure}"),
        )?;
        let mut choices = Vec::new();
        let mut seen = vec![];
        let goals: &[&str] = if priced {
            &economics::GOALS
        } else {
            &["balanced", "material", "delivery"]
        };
        for (goal, &title) in goals.iter().enumerate() {
            if title == "primary" && q.cutters().count() == 1 {
                continue;
            }
            let Some((idx, (cost, ready, groups, slots, estimate))) = feasible
                .iter()
                .enumerate()
                .filter(|(_, v)| title != "primary" || v.3.iter().all(|s| s.2 == q.lane))
                .min_by_key(|(_, v)| match v.4 {
                    Some(amount) => economics::rank(v.0, amount.total, title),
                    None => v.0.rank(goal),
                })
            else {
                continue;
            };
            if let Some(i) = seen.iter().position(|&k| k == idx) {
                let entry: &mut Value = &mut choices[i];
                entry["goals"].as_array_mut().unwrap().push(json!(title));
            } else {
                seen.push(idx);
                let instructions=groups.iter().enumerate().map(|(i,g)|{
                    let b=q.balance(g,&sizes).unwrap();
                    json!({"id":q.job(i),"lot":q.stock[g.stock].lot,"input":b.input,"cuts":b.cuts,
                        "pieces":q.pieces(g,&b),"start":slots[i].0,"end":slots[i].1,"lane":slots[i].2})
                }).collect::<Vec<_>>();
                let plan = Plan {
                    query: q.clone(),
                    groups: groups.to_vec(),
                    estimate: *estimate,
                    method: method.into(),
                    slots: slots.clone(),
                };
                choices.push(json!({"goals":[title],"cost":cost,"ready":ready,"instructions":instructions,"plan":plan}));
            }
        }
        Ok(
            json!({"choices":choices,"tested":tested,"excluded":failed,"pruned":pruned,"late_rejected":late_rejected}),
        )
    }
}

impl Query {
    // Preserve diverse partial solutions. A compact pattern may need one more
    // cut to become exact, while an early short job may protect a due date.
    fn shortlist(
        &self,
        set: BTreeSet<Layout>,
        sizes: &[u64],
        clock: u64,
        limit: usize,
    ) -> Vec<Layout> {
        if set.len() <= limit {
            return set.into_iter().collect();
        }
        let rows = set
            .into_iter()
            .map(|v| {
                let (cost, ready) = self.score(&v, sizes, clock, &[], 0);
                // Economic diversity during packing matters even before routes
                // are known. Use a provisional common-machine charge here.
                let provisional = self.estimate(&cost, &ready, &[]).map(|q| {
                    let cheapest = self
                        .cutters()
                        .map(|m| m.rate_for_layout(cost.reels, cost.cuts))
                        .min()
                        .unwrap();
                    q.total + cheapest
                });
                (cost, v, provisional)
            })
            .collect::<Vec<_>>();
        let mut keep = BTreeSet::new();
        let mut ranks: Vec<Vec<usize>> = vec![];
        for goal in 0..(4 + usize::from(self.costing.is_some())) {
            let mut ids: Vec<_> = (0..rows.len()).collect();
            ids.sort_by_key(|&i| {
                let c = rows[i].0;
                if goal == 4 {
                    economics::rank(c, rows[i].2.unwrap(), "economy")
                } else if goal == 3 {
                    [c.input, c.reels, c.loss, c.delay, c.late, c.score, c.end]
                } else {
                    c.rank(goal)
                }
            });
            ranks.push(ids);
        }
        'choose: for k in 0..limit {
            for r in &ranks {
                keep.insert(r[k]);
                if keep.len() == limit {
                    break 'choose;
                }
            }
        }
        rows.into_iter()
            .enumerate()
            .filter_map(|(i, (_, v, _))| keep.contains(&i).then_some(v))
            .collect()
    }
    // A necessary bound for each outstanding length. Check order counts
    // independently so that this cannot reject a feasible shared partition.
    fn can_cover(&self, v: &Layout, sizes: &[u64], remaining: &[usize]) -> bool {
        let mut capacity = [(0u64, 0usize); 24];
        for (i, &size) in sizes.iter().enumerate() {
            capacity[i] = (size.saturating_sub(self.leading()), 14);
        }
        for g in v {
            capacity[g.stock] = (self.balance(g, sizes).unwrap().tail, 14 - g.parts.len());
        }
        // Each further piece uses its length and a blade allowance.
        // Credit at most one omitted terminal cut per reel. An offcut
        // shorter than every outstanding piece cannot contribute at all.
        let mut shortest = u64::MAX;
        let mut required = 0;
        for (d, &qty) in self.orders.iter().zip(remaining) {
            if qty > 0 {
                shortest = shortest.min(d.length);
                required += (d.length + self.kerf) * qty as u64;
            }
        }
        if required == 0 {
            return true;
        }
        let usable: u64 = capacity[..sizes.len()]
            .iter()
            .filter(|&&(length, ports)| ports > 0 && length >= shortest)
            .map(|&(length, _)| length + self.kerf)
            .sum();
        if usable < required {
            return false;
        }
        remaining
            .iter()
            .enumerate()
            .filter(|(_, qty)| **qty > 0)
            .all(|(i, &qty)| {
                let mut count = 0;
                for &(length, ports) in &capacity[..sizes.len()] {
                    count += ports
                        .min(((length + self.kerf) / (self.orders[i].length + self.kerf)) as usize);
                    if count >= qty {
                        return true;
                    }
                }
                false
            })
    }
    // A short piece on a stretched coordinate grid may map to zero mm at
    // one station but be valid earlier or later in the same layout.
    fn fix_boundaries(&self, state: &State, g: &mut Group, sizes: &[u64]) -> bool {
        let s = &self.stock[g.stock];
        let balance = self.balance(g, sizes).unwrap();
        let valid = |g: &Group| {
            let ports = self.pieces(g, &balance);
            state.tracking.lengths[&s.lot].iter().all(|strand| {
                let Ok(draw) = strand.slice(s.offset, balance.input) else {
                    return false;
                };
                let mut at = 0;
                for (i, p) in ports.iter().enumerate() {
                    if i > 0 && self.kerf > 0 {
                        if draw.slice(at, self.kerf).is_err() {
                            return false;
                        }
                        at += self.kerf;
                    }
                    if draw.slice(at, p.length).is_err() {
                        return false;
                    }
                    at += p.length;
                }
                true
            })
        };
        if valid(g) {
            return true;
        }
        g.parts.reverse();
        if valid(g) {
            return true;
        }
        g.parts.reverse();
        for i in 0..g.parts.len() {
            for j in i + 1..g.parts.len() {
                g.parts.swap(i, j);
                if valid(g) {
                    return true;
                }
                g.parts.swap(i, j);
            }
        }
        false
    }
    fn candidates(
        &self,
        state: &State,
        sizes: &[u64],
        clock: u64,
        budget: usize,
    ) -> Result<(Vec<Layout>, bool)> {
        let mut orders: Vec<usize> = (0..self.orders.len()).collect();
        let scaled: Vec<_> = self
            .stock
            .iter()
            .map(|s| state.tracking.lengths[&s.lot].iter().any(|f| f.scaled()))
            .collect();
        let mut paths = BTreeSet::new();
        paths.insert(orders.clone());
        orders.sort_by_key(|&i| (self.orders[i].due, std::cmp::Reverse(self.orders[i].length)));
        paths.insert(orders.clone());
        orders.sort_by_key(|&i| std::cmp::Reverse(self.orders[i].length));
        paths.insert(orders.clone());
        if let Some(r) = &self.costing {
            orders.sort_by_key(|&i| {
                (
                    std::cmp::Reverse(r.late_rate(&self.orders[i])),
                    self.orders[i].due,
                )
            });
            paths.insert(orders);
        }
        let mut found = BTreeSet::new();
        let mut pruned = false;
        let small = self.costing.is_some()
            && sizes.len() <= 4
            && self.orders.iter().map(|o| o.qty).sum::<usize>() <= 4;
        let width = if small {
            256
        } else if sizes.len() <= 8 {
            96
        } else {
            36
        };
        let mut sequences = BTreeSet::new();
        for order in paths {
            sequences.insert(
                order
                    .iter()
                    .flat_map(|&i| std::iter::repeat(i).take(self.orders[i].qty))
                    .collect::<Vec<_>>(),
            );
            let mut mixed = Vec::new();
            for n in 0..36 {
                mixed.extend(order.iter().copied().filter(|&i| self.orders[i].qty > n));
            }
            sequences.insert(mixed);
        }
        for seq in sequences {
            let mut beam = vec![Layout::new()];
            let mut remaining = self.orders.iter().map(|d| d.qty).collect::<Vec<_>>();
            for k in seq {
                remaining[k] -= 1;
                let mut next = BTreeSet::new();
                for v in beam {
                    // Equivalent unused reels are interchangeable unless their
                    // coordinate grids can reject different physical boundaries.
                    let mut unused = BTreeSet::new();
                    for (j, &len) in sizes.iter().enumerate() {
                        if !scaled[j] && !v.iter().any(|g| g.stock == j) && !unused.insert(len) {
                            continue;
                        }
                        let mut candidate = v.clone();
                        let g = if let Some(i) = candidate.iter().position(|g| g.stock == j) {
                            &mut candidate[i]
                        } else {
                            candidate.push(Group {
                                stock: j,
                                parts: vec![],
                            });
                            candidate.last_mut().unwrap()
                        };
                        g.parts.push(k);
                        if self.balance(g, sizes).is_some()
                            && self.can_cover(&candidate, sizes, &remaining)
                        {
                            next.insert(candidate);
                        }
                    }
                }
                pruned |= next.len() > width;
                beam = self.shortlist(next, sizes, clock, width);
                if beam.is_empty() {
                    break;
                }
            }
            for mut v in beam {
                if !v
                    .iter_mut()
                    .all(|g| !scaled[g.stock] || self.fix_boundaries(state, g, sizes))
                {
                    continue;
                }
                if small {
                    fn permute(v: &mut Layout, start: usize, found: &mut BTreeSet<Layout>) {
                        if start == v.len() {
                            found.insert(v.clone());
                            return;
                        }
                        for i in start..v.len() {
                            v.swap(start, i);
                            permute(v, start + 1, found);
                            v.swap(start, i);
                        }
                    }
                    permute(&mut v, 0, &mut found);
                    continue;
                }
                found.insert(v.clone());
                v.sort_by_key(|g| g.parts.iter().map(|&i| self.orders[i].due).min());
                found.insert(v.clone());
                // Move each reel to the front as a separate sequence candidate.
                for i in 1..v.len() {
                    let mut alt = v.clone();
                    let g = alt.remove(i);
                    alt.insert(0, g);
                    found.insert(alt);
                }
            }
        }
        check(!found.is_empty(),"探索範囲で全注文を切り出せる組合せがありません。刃幅、端面、残長、1巻14本・720分の上限を確認してください")?;
        pruned |= found.len() > budget;
        Ok((self.shortlist(found, sizes, clock, budget), pruned))
    }
}
