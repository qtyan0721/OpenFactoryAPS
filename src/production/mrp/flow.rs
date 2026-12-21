//! Receipt commitments, finite capacity and delivery forecasts share one journal.
//! @IN-1 is a planning reference only. It cannot be counted as a good lot.
use super::*;

#[derive(Default, Clone)]
pub(crate) struct Overlay {
    pub(crate) skip_coordinates: bool,
    pub(crate) fixed: Vec<(u64, u64, Assignment)>,
    pub(crate) blocked: BTreeMap<String, String>,
}
pub(crate) type Targets = BTreeMap<(String, String), u64>;

#[derive(Serialize, Clone, PartialEq)]
pub(super) struct Delivery {
    customer: String,
    due: u64,
    shipping: u64,
}

impl Command {
    pub(crate) fn changes_arrival(&self) -> bool {
        matches!(
            self,
            Self::MrpReschedule { .. }
                | Self::MrpReceive { .. }
                | Self::MrpCancel { .. }
                | Self::MrpRebind { .. }
                | Self::MrpTime { .. }
        )
    }
    pub(crate) fn change_label(&self) -> String {
        match self {
            Self::MrpReschedule { id, .. } => format!("{id} 入荷時刻変更"),
            Self::MrpReceive { id, .. } => format!("{id} 受入"),
            Self::MrpCancel { id } => format!("{id} 入荷残取消"),
            Self::MrpRebind { supply, .. } => format!("{supply} 引当変更"),
            Self::MrpTime { .. } => "入荷状況の確認".into(),
            _ => String::new(),
        }
    }
}

impl State {
    pub(crate) fn set_delivery(
        &mut self,
        id: String,
        customer: String,
        due: u64,
        shipping: u64,
    ) -> Result<()> {
        check(
            self.has_order(&id)
                || self
                    .mrp
                    .plan
                    .demands
                    .iter()
                    .any(|d| matches!(d,Demand::Route{id:k,..} if *k==id)),
            "対象の製造予定または製造指示がありません",
        )?;
        check(
            label(&customer) && due > 0 && due <= MAX_MINUTE && shipping <= MAX_MINUTE,
            "納入先・顧客納期・出荷から納入までの分数を確認してください",
        )?;
        let d = Delivery {
            customer,
            due,
            shipping,
        };
        check(
            self.mrp.deliveries.get(&id) != Some(&d),
            "納入条件に変更がありません",
        )?;
        self.mrp.deliveries.insert(id, d);
        Ok(())
    }

    pub(crate) fn supply_time(&self, id: &str) -> Result<u64> {
        self.mrp
            .supplies
            .get(id)
            .map(|s| s.at)
            .ok_or_else(|| format!("入荷番号 {id} がありません"))
    }
    pub(super) fn supply_reserved(&self, id: &str) -> u64 {
        self.lots.get(&format!("@{id}")).map_or(0, |l| l.reserved)
    }
    pub(crate) fn prepare_supply(&mut self, key: &str) -> Result<()> {
        let Some(id) = key.strip_prefix('@') else {
            return Ok(());
        };
        let s = self.outstanding(id)?;
        check(
            s.at >= self.clock,
            "入荷予定を過ぎています。予定変更または受入後に引き当ててください",
        )?;
        let i = &self.catalog.items[&s.item];
        let remaining = s.remaining;
        self.lots.entry(key.to_owned()).or_insert_with(|| Lot {
            id: key.to_owned(),
            material: Port {
                item: i.name.clone(),
                unit: i.unit.clone(),
                qty: remaining,
            },
            producer: None,
            port: 0,
            counts: None,
            reserved: 0,
            consumed: 0,
            released: vec![],
        });
        Ok(())
    }
    pub(crate) fn supply_blocks(&self) -> BTreeMap<String, String> {
        let mut result = BTreeMap::new();
        for s in self.mrp.supplies.values() {
            let reserved = self.supply_reserved(&s.id);
            if reserved == 0 {
                continue;
            }
            let reason = if s.cancelled {
                "入荷残取消"
            } else if reserved > s.remaining {
                "予約に対し入荷残不足"
            } else if s.at < self.clock {
                "入荷遅れ・新しい予定が必要"
            } else {
                continue;
            };
            result.insert(format!("@{}", s.id), format!("{}　{reason}", s.id));
        }
        result
    }
    // All sets assigned to one inbound reference on an order stay together.
    // Do not silently join two physical coils when accepting partial deliveries.
    fn commitments(&self, key: &str) -> BTreeMap<(u64, String), Vec<(usize, usize, u64)>> {
        let mut groups: BTreeMap<String, Vec<(usize, usize, u64)>> = BTreeMap::new();
        for (i, w) in self.work.iter().enumerate() {
            for (j, _) in w.inputs.iter().enumerate().filter(|(_, k)| *k == key) {
                let group = w
                    .order
                    .as_ref()
                    .map(|x| format!("order/{x}"))
                    .unwrap_or_else(|| format!("job/{}", w.id));
                groups
                    .entry(group)
                    .or_default()
                    .push((i, j, w.spec.inputs[j].qty));
            }
        }
        groups
            .into_iter()
            .map(|(id, g)| {
                (
                    (
                        g.iter().map(|(i, _, _)| self.work[*i].due).min().unwrap(),
                        id,
                    ),
                    g,
                )
            })
            .collect()
    }
    pub(super) fn bind_receipt(&mut self, id: &str, lot: &str, mut qty: u64) -> Result<()> {
        let key = format!("@{id}");
        if !self.lots.contains_key(&key) {
            return Ok(());
        }
        for group in self.commitments(&key).values() {
            let need = group.iter().map(|v| v.2).sum::<u64>();
            if need > qty {
                continue;
            }
            for &(i, j, _) in group {
                self.work[i].inputs[j] = lot.into();
            }
            self.lots.get_mut(lot).unwrap().reserved += need;
            self.lots.get_mut(&key).unwrap().reserved -= need;
            qty -= need;
        }
        let placeholder = self.lots.get_mut(&key).unwrap();
        placeholder.material.qty = self.mrp.supplies[id].remaining;
        if placeholder.reserved == 0 {
            self.lots.remove(&key);
        }
        if !self.runs.is_empty() {
            self.projection()?;
        }
        Ok(())
    }
    pub(crate) fn rebind_supply(&mut self, job: &str, supply: &str, lot: &str) -> Result<()> {
        let key = format!("@{supply}");
        check(lot != key, "異なる引当先を選択してください")?;
        let n = self.position(job)?;
        let groups = self.commitments(&key);
        let group = groups
            .values()
            .find(|v| v.iter().any(|(i, _, _)| *i == n))
            .ok_or("作業に対象の入荷予約がありません")?;
        self.prepare_supply(lot)?;
        let from = &self.lots[&key];
        let to = self.lots.get(lot).ok_or("変更先のロットがありません")?;
        check(
            to.material.item == from.material.item
                && to.material.unit == from.material.unit
                && !self.cutting.assigned(lot)
                && (to.counts.is_some() || lot.starts_with('@')),
            "同一品目の受入済み良品または有効な入荷予定を選択してください",
        )?;
        for &(i, j, _) in group {
            let w = &self.work[i];
            let mut inputs = w.inputs.clone();
            inputs[j] = lot.into();
            self.apply(Command::Revise {
                id: w.id.clone(),
                revision: w.revision,
                inputs,
                due: w.due,
                not_before: Some(w.not_before),
            })?;
        }
        Ok(())
    }
}

#[derive(Clone, Serialize)]
struct Source {
    slot: String,
    item: String,
    lot: Option<String>,
    qty: u64,
    at: Option<u64>,
}

#[derive(Serialize)]
struct Op {
    id: String,
    group: String,
    title: String,
    forecast: bool,
    a: Option<u64>,
    b: Option<u64>,
    lane: usize,
    setup: u64,
    reason: String,
    material: Vec<Source>,
    supplies: BTreeSet<String>,
    before_a: Option<u64>,
    before_b: Option<u64>,
    before_lane: Option<usize>,
    changed: bool,
    path: &'static str,
}

#[derive(Serialize)]
struct Shipment {
    id: String,
    ticket: String,
    customer: String,
    due: u64,
    shipping: u64,
    forecast: bool,
    editable: bool,
    jobs: usize,
    blocked: usize,
    finish: Option<u64>,
    eta: Option<u64>,
    margin: Option<i64>,
    before: Option<u64>,
    before_margin: Option<i64>,
    delta: Option<i64>,
    changed: bool,
    supplies: BTreeSet<String>,
}

impl Shipment {
    fn block(&mut self, row: &mut Op, reason: &str) {
        if row.b.is_some() && row.reason.is_empty() {
            self.blocked += 1;
        }
        if !row.reason.is_empty() {
            row.reason.push(' ');
        }
        row.reason.push_str(reason);
    }
}

#[derive(Default, Serialize)]
pub(crate) struct View {
    orders: BTreeMap<String, Shipment>,
    shipment_lots: BTreeSet<String>,
    operations: Vec<Op>,
    capacity: Option<Report>,
    notice: String,
    reference: Option<usize>,
    event: String,
    focus: Option<String>,
}
impl View {
    pub(in crate::production) fn estimates(
        &self,
    ) -> impl Iterator<Item = (&str, Option<u64>, Option<i64>)> {
        self.orders
            .values()
            .map(|o| (o.id.as_str(), o.eta, o.margin))
    }

    fn order(
        &mut self,
        id: &str,
        ticket: &str,
        due: u64,
        forecast: bool,
        delivery: Option<&Delivery>,
    ) {
        self.orders
            .entry(id.to_owned())
            .or_insert_with(|| Shipment {
                id: id.to_owned(),
                ticket: ticket.to_owned(),
                customer: delivery.map_or(String::new(), |d| d.customer.clone()),
                due: delivery.map_or(due, |d| d.due),
                shipping: delivery.map_or(0, |d| d.shipping),
                forecast,
                editable: !id.starts_with('#'),
                jobs: 0,
                blocked: 0,
                finish: None,
                eta: None,
                margin: None,
                before: None,
                before_margin: None,
                delta: None,
                changed: false,
                supplies: BTreeSet::new(),
            });
    }
    fn push(&mut self, w: &Work, r: &ScheduleRow, material: Vec<Source>, forecast: bool) {
        let group = w.order.clone().unwrap_or_else(|| format!("#{}", w.ticket));
        if !self.orders.contains_key(&group) {
            self.order(&group, &w.ticket, w.due, forecast, None);
        }
        let o = self.orders.get_mut(&group).unwrap();
        if !o.editable {
            o.due = o.due.min(w.due);
        }
        o.jobs += 1;
        match r.b {
            Some(b) if b <= MAX_MINUTE => o.finish = Some(o.finish.unwrap_or(0).max(b)),
            _ => o.blocked += 1,
        }
        self.operations.push(Op {
            id: w.id.clone(),
            group,
            title: w.spec.name.clone(),
            forecast,
            a: r.a,
            b: r.b,
            lane: r.assignment.lane,
            setup: r.assignment.setup,
            reason: r.reason.clone(),
            material,
            supplies: BTreeSet::new(),
            before_a: None,
            before_b: None,
            before_lane: None,
            changed: false,
            path: "",
        });
    }
    fn compare(&mut self, previous: &View) {
        let prev: BTreeMap<_, _> = previous.operations.iter().map(|op| (&op.id, op)).collect();
        for op in &mut self.operations {
            let Some(old) = prev.get(&op.id) else {
                continue;
            };
            op.before_a = old.a;
            op.before_b = old.b;
            op.before_lane = Some(old.lane);
            op.changed = (op.a, op.b, op.lane, op.setup) != (old.a, old.b, old.lane, old.setup);
            let direct = |p: &Op| {
                p.material.iter().any(|s| {
                    s.lot
                        .as_ref()
                        .and_then(|k| k.strip_prefix('@'))
                        .is_some_and(|id| self.focus.as_deref() == Some(id))
                })
            };
            let connected = |p: &Op| self.focus.as_ref().is_some_and(|k| p.supplies.contains(k));
            op.path = if direct(op) || direct(old) {
                "direct"
            } else if connected(op) || connected(old) {
                "successor"
            } else if op.changed {
                "other"
            } else {
                ""
            };
        }
        for (k, o) in &mut self.orders {
            if let Some(old) = previous.orders.get(k) {
                o.before = old.eta;
                o.before_margin = old.margin;
                o.delta = o.eta.zip(o.before).map(|(a, b)| a as i64 - b as i64);
                o.changed = o.eta != o.before || o.margin != o.before_margin;
            }
        }
    }
}

// Allocation for the provisional schedule is separate from firm reservations.
// Prefer a lot already on time, then the earliest suitable later receipt.
// A suggested purchase has no arrival commitment and is never counted here.
type Choice = BTreeMap<(String, String), Source>;
impl Report {
    fn choices(&self, now: u64) -> Choice {
        let mut out = Choice::new();
        for m in self.items.values() {
            let mut pool: Vec<_> = m.stock.iter().map(|(k, q)| (now, k.clone(), *q)).collect();
            let mut steps = BTreeMap::<(String, String), Vec<String>>::new();
            for r in &m.rows {
                for s in &r.receipts {
                    let key = if s.kind == "supply" {
                        format!("@{}", s.id)
                    } else {
                        s.id.clone()
                    };
                    pool.push((r.at, key, s.qty));
                }
                for n in r.needs.iter().filter(|n| !n.slot.is_empty()) {
                    steps
                        .entry((n.demand.clone(), n.slot.clone()))
                        .or_default()
                        .push(n.step.clone());
                }
            }
            let mut occupied = BTreeSet::new();
            for r in &m.rows {
                for n in &r.needs {
                    let key = (n.demand.clone(), n.slot.clone());
                    let mut required = n.qty;
                    if !n.slot.is_empty() {
                        let Some(users) = steps.remove(&key) else {
                            continue;
                        };
                        required = n.slot_qty;
                        let best = pool
                            .iter()
                            .enumerate()
                            .filter(|(i, (_, _, q))| {
                                *q >= required
                                    && users
                                        .iter()
                                        .all(|k| !occupied.contains(&(&n.demand, k.clone(), *i)))
                            })
                            .min_by_key(|(_, (at, _, qty))| ((*at).max(r.at), *qty, *at))
                            .map(|(i, _)| i);
                        let mut chosen = Source {
                            slot: n.slot.clone(),
                            item: m.item.clone(),
                            lot: None,
                            qty: required,
                            at: None,
                        };
                        if let Some(i) = best {
                            let (at, k, q) = &mut pool[i];
                            *q -= required;
                            chosen.at = Some(*at);
                            chosen.lot = Some(k.clone());
                            for step in users {
                                occupied.insert((&n.demand, step, i));
                            }
                            out.insert(key, chosen);
                            continue;
                        }
                        out.insert(key, chosen);
                    }
                    // Keep older requirements ahead of later ones even when
                    // they need a split order or are direct material demand.
                    let mut ix: Vec<_> = (0..pool.len()).filter(|&i| pool[i].2 > 0).collect();
                    ix.sort_by_key(|&i| (pool[i].0.max(r.at), pool[i].2, pool[i].0));
                    for i in ix {
                        let q = required.min(pool[i].2);
                        pool[i].2 -= q;
                        required -= q;
                        if required == 0 {
                            break;
                        }
                    }
                }
            }
        }
        out
    }
}

impl State {
    // Build a scratch schedule. Completed jobs carry the last family and
    // running jobs keep resources busy. All remaining firm slots are protected.
    fn overlay(
        &self,
        schedule: &[ScheduleRow],
        plan: &Plan,
    ) -> (State, Vec<(String, String, Vec<(String, usize)>)>) {
        let mut p = self.clone();
        p.issued = None;
        p.projected = true;
        p.rules.get_or_insert_with(Rules::default);
        p.work.retain(|w| w.start.is_some());
        for (w, r) in self.work.iter().zip(schedule) {
            if w.start.is_some() || !self.physical(&w.id) {
                continue;
            }
            if let (Some(a), Some(b)) = (r.a, r.b) {
                p.forecast.fixed.push((a, b, r.assignment.clone()));
            } else if self.locked(w) {
                let [a, b] = w.baseline.unwrap();
                p.forecast
                    .fixed
                    .push((a, b, w.baseline_assignment.clone().unwrap()));
            }
        }
        let mut keys = vec![];
        let mut demand: Vec<_> = plan
            .demands
            .iter()
            .filter_map(|d| match d {
                Demand::Route {
                    id,
                    route,
                    revision,
                    sets,
                    due,
                    ..
                } => Some((*due, id, route, *revision, *sets)),
                _ => None,
            })
            .collect();
        demand.sort();
        for (due, id, route, revision, sets) in demand {
            let def = &self.catalog.routes[route][revision - 1];
            for set in 1..=sets {
                // Reserved separators prevent collisions with real work and lot IDs.
                let prefix = format!("~{id}:{set}:");
                for step in &def.route.steps {
                    let job = format!("{prefix}{}", step.key);
                    let spec = self.masters[&step.code][step.revision - 1].clone();
                    let mut slots = vec![];
                    let mut inputs = vec![];
                    for (src, port) in step.sources.iter().zip(&spec.inputs) {
                        if let Some(slot) = src.strip_prefix('@') {
                            slots.push((slot.to_owned(), inputs.len()));
                            let k = format!("{prefix}@{slot}");
                            p.lots.entry(k.clone()).or_insert_with(|| Lot {
                                id: k.clone(),
                                material: port.clone(),
                                producer: None,
                                port: 0,
                                counts: None,
                                reserved: 0,
                                consumed: 0,
                                released: vec![],
                            });
                            inputs.push(k);
                        } else {
                            inputs.push(format!("{prefix}{src}"));
                        }
                    }
                    let mut outputs = vec![];
                    for (i, port) in spec.outputs.iter().enumerate() {
                        let k = format!("{job}.{}", i + 1);
                        p.lots.insert(
                            k.clone(),
                            Lot {
                                id: k.clone(),
                                material: port.clone(),
                                producer: Some(job.clone()),
                                port: i,
                                counts: None,
                                reserved: 0,
                                consumed: 0,
                                released: vec![],
                            },
                        );
                        outputs.push(k);
                    }
                    keys.push((id.clone(), step.key.clone(), slots));
                    p.work.push(Work {
                        order: Some(id.clone()),
                        context: None,
                        frozen_condition: None,
                        id: job,
                        ticket: id.clone(),
                        revision: step.revision,
                        spec,
                        inputs,
                        outputs,
                        due,
                        not_before: 0,
                        start: None,
                        end: None,
                        eta: None,
                        baseline: None,
                        baseline_lane: None,
                        baseline_assignment: None,
                        actual: None,
                        run: None,
                        baseline_run: None,
                        member_due: vec![],
                        member_targets: vec![],
                    });
                }
            }
        }
        (p, keys)
    }
    fn project_demands(
        &self,
        schedule: &[ScheduleRow],
        method: &str,
        preview: Option<&Plan>,
        mrp: &Report,
        view: &mut View,
    ) -> Result<()> {
        let plan = preview.unwrap_or(&self.mrp.plan);
        let mut total = 0;
        for d in &plan.demands {
            if let Demand::Route {
                id,
                route,
                revision,
                sets,
                due,
                ..
            } = d
            {
                view.order(id, id, *due, true, self.mrp.deliveries.get(id));
                total += self.catalog.routes[route][revision - 1].route.steps.len() * sets;
            }
        }
        if total == 0 {
            return Ok(());
        }
        if total > 160 {
            view.notice=format!("未指示の展開が {total} 作業です。160作業以内に分けてください。製造指示分のみ再計算しました。");
            for o in view.orders.values_mut().filter(|o| o.forecast) {
                o.blocked = 1;
            }
            return Ok(());
        }
        let (mut p, keys) = self.overlay(schedule, plan);
        let offset = p.work.len() - keys.len();
        // Earliest equipment-feasible starts with all materials available.
        // Do not shift a procurement target later merely because a supplier is late.
        p.forecast.skip_coordinates = true;
        let ideal = p.schedule(method)?;
        let mut targets = Targets::new();
        let mut complete = true;
        for ((id, step, _), r) in keys.iter().zip(&ideal[offset..]) {
            if let Some(at) = r.a {
                let e = targets.entry((id.clone(), step.clone())).or_insert(at);
                *e = (*e).min(at);
            } else {
                complete = false;
            }
        }
        if complete {
            view.capacity = Some(self.material_requirements(schedule, preview, Some(&targets))?);
        } else {
            view.notice="設備・資格・停止等により割付できない作業があります。設備基準の所要量を保留しています。".into();
        }
        let choices = view.capacity.as_ref().unwrap_or(mrp).choices(self.clock);
        let mut selected = vec![];
        // Keep all actual predecessors for material validation, even when
        // capacity is modeled by fixed reservations in the scratch schedule.
        let mut linked = self.work.clone();
        for ((id, _, slots), w) in keys.iter().zip(&mut p.work[offset..]) {
            let mut sources = vec![];
            let mut connected = w.clone();
            for (slot, port) in slots {
                let s = choices
                    .get(&(id.clone(), slot.clone()))
                    .ok_or("仮引当の材料欄が見つかりません")?;
                if let Some(available) = s.at {
                    w.not_before = w.not_before.max(available);
                } else {
                    p.forecast.blocked.insert(
                        w.id.clone(),
                        format!("{} の単一ロット不足・入荷未定（@{}）", s.item, s.slot),
                    );
                }
                // Select a single lot for the whole order, show the amount
                // actually drawn at this port of this particular set.
                let mut source = s.clone();
                source.qty = w.spec.inputs[*port].qty;
                if let Some(k) = source.lot.as_ref().filter(|k| !k.starts_with('@')) {
                    connected.inputs[*port] = k.clone();
                }
                sources.push(source);
            }
            linked.push(connected);
            selected.push(sources);
        }
        std::mem::swap(&mut p.work, &mut linked);
        let mut errors = p.coordinate_errors();
        for w in &p.work[self.work.len()..] {
            if let Some(reason) = errors.remove(&w.id).or_else(|| p.check_bundle(w).err()) {
                p.forecast.blocked.entry(w.id.clone()).or_insert(reason);
            }
        }
        std::mem::swap(&mut p.work, &mut linked);
        let actual = p.schedule(method)?;
        for ((w, r), sources) in p.work[offset..].iter().zip(&actual[offset..]).zip(selected) {
            view.push(w, r, sources, true);
        }
        Ok(())
    }

    // Keep the original order as imported for idempotence. Derive terminal
    // lots from the current work links, including revisions and cancellations.
    pub(super) fn terminal_lots(&self) -> BTreeMap<&str, &str> {
        let mut ends = BTreeMap::new();
        for w in &self.work {
            if let Some(id) = w.order.as_deref() {
                for k in &w.inputs {
                    if ends.get(k.as_str()) == Some(&id) {
                        ends.remove(k.as_str());
                    }
                }
                for k in &w.outputs {
                    ends.insert(k.as_str(), id);
                }
            }
        }
        ends
    }

    fn delivery_view(
        &self,
        rows: &[ScheduleRow],
        method: &str,
        preview: Option<&Plan>,
        mrp: &Report,
    ) -> Result<View> {
        let mut view = View::default();
        for o in self.catalog.orders.values() {
            view.order(
                &o.id,
                &o.ticket,
                o.due,
                false,
                self.mrp.deliveries.get(&o.id),
            );
        }
        let received: BTreeMap<_, _> = self
            .mrp
            .supplies
            .values()
            .flat_map(|s| s.receipts.iter().map(move |r| (&r.lot, (&s.id, r.at))))
            .collect();
        let codes: BTreeMap<_, _> = self
            .catalog
            .items
            .values()
            .map(|i| (&i.name, &i.code))
            .collect();
        // Individual jobs have no route ID. Only follow links within the
        // same ticket. This must not change promised lots or MRP availability.
        let internal: BTreeSet<_> = self
            .work
            .iter()
            .filter(|w| w.order.is_none())
            .flat_map(|w| w.inputs.iter().map(move |k| (&w.ticket, k)))
            .collect();
        let mut identified = BTreeSet::new();
        let terminal = self.terminal_lots();
        for (w, r) in self.work.iter().zip(rows) {
            let mut sources = vec![];
            for (k, port) in w.inputs.iter().zip(&w.spec.inputs) {
                let l = &self.lots[k];
                if l.producer.is_some() {
                    continue;
                }
                let at = if let Some(id) = k.strip_prefix('@') {
                    let s = &self.mrp.supplies[id];
                    (!s.cancelled && s.at >= self.clock && s.remaining >= l.reserved)
                        .then_some(s.at)
                } else {
                    Some(received.get(k).map_or(0, |s| s.1))
                };
                sources.push(Source {
                    item: codes
                        .get(&l.material.item)
                        .copied()
                        .unwrap_or(&l.material.item)
                        .clone(),
                    slot: String::new(),
                    lot: Some(k.clone()),
                    qty: port.qty,
                    at,
                });
            }
            view.push(w, r, sources, false);
            let row = view.operations.last_mut().unwrap();
            let g = view.orders.get_mut(&row.group).unwrap();
            let promised = w
                .order
                .as_ref()
                .is_some_and(|id| self.mrp.deliveries.contains_key(id));
            for (port, key) in w.outputs.iter().enumerate() {
                let l = &self.lots[key];
                if self.monitor_lot(l) {
                    continue;
                }
                if w.order.is_some() {
                    if !terminal.contains_key(key.as_str()) {
                        continue;
                    }
                } else {
                    if internal.contains(&(&w.ticket, key)) {
                        continue;
                    }
                    if self.cutting.contains(&w.id) {
                        if !self.cutting.assigned(key) {
                            continue; // trim, short scrap or a reusable remnant
                        }
                    } else if let Some(plan) = self.tracking.wire_plans.get(&w.id) {
                        if plan.target != port + 1 {
                            continue;
                        }
                    } else if w.outputs.len() != 1 || w.spec.kind == Kind::Dismantle {
                        // A split or disassembly without a shipment designation
                        // cannot establish which of the free outputs to deliver.
                        g.block(row, "出荷対象の指定がないため納入未定");
                        break;
                    }
                }
                identified.insert(row.group.clone());
                if promised {
                    view.shipment_lots.insert(key.clone());
                }
                // Reservations already include issued consumption.
                if promised && l.reserved > 0 {
                    g.block(row, &format!("{key} 出荷品を他の作業に引当済み"));
                } else if w.end.is_some()
                    && l.counts.as_ref().is_none_or(|c| c.good < l.material.qty)
                {
                    g.block(row, &format!("{key} 出荷良品不足・判定を確認"));
                } else if let Some((at, _)) = l.released.iter().max_by_key(|(t, _)| t) {
                    g.finish = Some(g.finish.unwrap_or_default().max(*at));
                }
            }
        }
        // A monitor-only ticket cannot promise a delivery.
        for (id, group) in &mut view.orders {
            if group.jobs > 0 && group.blocked == 0 && !identified.contains(id) {
                group.blocked = 1;
            }
        }
        for o in self.catalog.orders.values() {
            let expected = self.catalog.routes[&o.route][o.revision - 1]
                .route
                .steps
                .len()
                * o.sets;
            let g = view.orders.get_mut(&o.id).unwrap();
            g.blocked += expected.saturating_sub(g.jobs);
        }
        self.project_demands(rows, method, preview, mrp, &mut view)?;
        // Carry upstream supply references across work, order and furnace boundaries.
        let mut reach = BTreeMap::<String, BTreeSet<String>>::new();
        for op in &view.operations {
            let ids = reach.entry(op.id.clone()).or_default();
            for s in &op.material {
                if let Some(k) = &s.lot {
                    if let Some(id) = k.strip_prefix('@') {
                        ids.insert(id.into());
                    }
                    if let Some((id, _)) = received.get(k) {
                        ids.insert((*id).clone());
                    }
                }
            }
        }
        for _ in 0..=self.runs.len() + 1 {
            let mut runs = BTreeMap::<&str, BTreeSet<String>>::new();
            for w in &self.work {
                if let Some(id) = &w.run {
                    runs.entry(id).or_default().extend(reach[&w.id].clone());
                }
            }
            for w in &self.work {
                let mut ids = w
                    .run
                    .as_ref()
                    .map(|k| runs[k.as_str()].clone())
                    .unwrap_or_default();
                for lot in &w.inputs {
                    if let Some(src) = &self.lots[lot].producer {
                        ids.extend(reach[src].clone());
                    }
                }
                reach.get_mut(&w.id).unwrap().extend(ids);
            }
        }
        for op in &mut view.operations {
            if op.forecast {
                let mut ids = BTreeSet::new();
                for lot in op.material.iter().filter_map(|s| s.lot.as_ref()) {
                    if let Some(src) = self.lots.get(lot).and_then(|l| l.producer.as_ref()) {
                        ids.extend(reach[src].clone());
                    }
                }
                let order = &self.catalog.routes;
                if let Some(Demand::Route {
                    route, revision, ..
                }) = preview
                    .unwrap_or(&self.mrp.plan)
                    .demands
                    .iter()
                    .find(|d| d.id() == op.group)
                {
                    let (prefix, step) = op.id.rsplit_once(':').unwrap();
                    if let Some(s) = order[route][revision - 1]
                        .route
                        .steps
                        .iter()
                        .find(|s| s.key == step)
                    {
                        for src in &s.sources {
                            if let Some((parent, _)) = src.split_once('.') {
                                ids.extend(reach[&format!("{prefix}:{parent}")].clone());
                            }
                        }
                    }
                }
                reach.get_mut(&op.id).unwrap().extend(ids);
            }
            op.supplies = reach[&op.id].clone();
            view.orders
                .get_mut(&op.group)
                .unwrap()
                .supplies
                .extend(op.supplies.iter().cloned());
        }
        for o in view.orders.values_mut() {
            if o.blocked > 0 {
                o.finish = None;
            }
            o.eta = o.finish.map(|t| t + o.shipping);
            o.margin = o.eta.map(|t| o.due as i64 - t as i64);
        }
        Ok(view)
    }
    pub(crate) fn delivery_report(
        &self,
        rows: &[ScheduleRow],
        method: &str,
        preview: Option<&Plan>,
        mrp: &Report,
        previous: Option<(State, usize, String)>,
    ) -> Result<View> {
        let mut view = self.delivery_view(rows, method, preview, mrp)?;
        if let Some((before, seq, event)) = previous {
            let old = before.schedule(method)?;
            let requirements = before.material_requirements(&old, None, None)?;
            let reference = before.delivery_view(&old, method, None, &requirements)?;
            view.reference = Some(seq);
            view.focus = event.split_once(' ').map(|(id, _)| id.to_owned());
            view.event = event;
            view.compare(&reference);
        }
        Ok(view)
    }
}

impl State {
    /// The staffing search uses the same shipment deadlines as the delivery board.
    pub(crate) fn labor_due(&self, w: &Work) -> (String, u64, u64) {
        if let Some(id) = &w.order {
            if let Some(terms) = self.mrp.deliveries.get(id) {
                return (id.clone(), terms.due, terms.shipping);
            }
            return (
                id.clone(),
                self.catalog.orders.get(id).map_or(w.due, |o| o.due),
                0,
            );
        }
        (
            format!("#{}", w.ticket),
            self.work
                .iter()
                .filter(|x| x.order.is_none() && x.ticket == w.ticket)
                .map(|x| x.due)
                .min()
                .unwrap_or(w.due),
            0,
        )
    }
}
