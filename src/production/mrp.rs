//! Time-phased material planning. Forecasts are independent of reservations.
//! Only posting a receipt turns a scheduled arrival into an actual lot.
use super::*;
pub(super) mod flow;

const MAX_QTY: u64 = 1_000_000_000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Demand {
    Route {
        id: String,
        route: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        context: Option<control::Context>,
        revision: usize,
        sets: usize,
        due: u64,
    },
    Item {
        id: String,
        item: String,
        qty: u64,
        due: u64,
    },
}
impl Demand {
    fn id(&self) -> &str {
        match self {
            Self::Route { id, .. } | Self::Item { id, .. } => id,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Policy {
    item: String,
    lead: u64,
    safety: u64,
    min: u64,
    multiple: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    demands: Vec<Demand>,
    policies: Vec<Policy>,
}
#[derive(Clone, Serialize)]
struct Receipt {
    lot: String,
    at: u64,
    qty: u64,
}
#[derive(Clone, Serialize)]
struct Supply {
    id: String,
    item: String,
    at: u64,
    qty: u64,
    remaining: u64,
    cancelled: bool,
    receipts: Vec<Receipt>,
}
#[derive(Clone, Default, Serialize)]
pub(super) struct Register {
    plan: Plan,
    supplies: BTreeMap<String, Supply>,
    deliveries: BTreeMap<String, flow::Delivery>,
}
impl Register {
    /// Hand off the entire matching forecast atomically to lot reservations.
    pub(super) fn firm(
        &mut self,
        id: &str,
        code: &str,
        rev: usize,
        count: usize,
        deadline: u64,
        selection: Option<&control::Context>,
    ) -> Result<()> {
        let rows = &mut self.plan.demands;
        if let Some(i) = rows.iter().position(|d| d.id() == id) {
            check(matches!(&rows[i], Demand::Route{route,revision,sets,due,context,..}
                if (route.as_str(),*revision,*sets,*due,context.as_ref())==(code,rev,count,deadline,selection)),
                "同番号の所要量計画と経路・版・セット数・期限が一致しません。製品・拠点・生産日も確認してください。予定を見直してください")?;
            rows.remove(i);
        }
        Ok(())
    }
}

impl State {
    pub(super) fn set_mrp(&mut self, plan: Plan) -> Result<()> {
        self.validate_plan(&plan)?;
        check(plan != self.mrp.plan, "所要量計画に変更がありません")?;
        self.mrp.deliveries.retain(|id, _| {
            self.catalog.orders.contains_key(id)
                || plan
                    .demands
                    .iter()
                    .any(|d| matches!(d,Demand::Route{id:k,..} if k==id))
        });
        self.mrp.plan = plan;
        Ok(())
    }
    fn validate_plan(&self, plan: &Plan) -> Result<()> {
        check(
            plan.demands.len() <= 64 && plan.policies.len() <= 128,
            "所要量計画は需要64件、調達条件128件までです",
        )?;
        let names: BTreeSet<_> = self.catalog.items.values().map(|i| &i.name).collect();
        let mut keys = BTreeSet::new();
        let mut lines = 0;
        for d in &plan.demands {
            let id = d.id();
            check(ident(id)&&id.len()<=12&&keys.insert(id)&&!self.has_order(id),
                "需要番号は英大文字・数字で始まる12文字以内で指定し、登録済みの製造指示・他の需要と重複させないでください")?;
            match d {
                Demand::Route {
                    route,
                    revision,
                    sets,
                    due,
                    context,
                    ..
                } => {
                    self.check_route_context(route, *revision, context.as_ref())?;
                    let r = self
                        .catalog
                        .routes
                        .get(route)
                        .and_then(|vs| revision.checked_sub(1).and_then(|i| vs.get(i)))
                        .ok_or("指定の経路版がありません")?;
                    check(
                        (1..=160).contains(sets) && (1..=MAX_MINUTE).contains(due),
                        "セット数は1〜160、完成期限は始業後31日以内で指定してください",
                    )?;
                    // Legacy masters can be registered by name without a catalog item.
                    for p in r.bom.values() {
                        if !names.contains(&p.item) {
                            return Err(format!(
                                "{route} の材料「{}」を品目・設備で登録してください",
                                p.item
                            ));
                        }
                    }
                    lines += r
                        .route
                        .steps
                        .iter()
                        .map(|s| s.sources.iter().filter(|src| src.starts_with('@')).count())
                        .sum::<usize>();
                }
                Demand::Item { item, qty, due, .. } => {
                    check(
                        self.catalog.items.contains_key(item)
                            && (1..=MAX_QTY).contains(qty)
                            && *due <= MAX_MINUTE,
                        "直接需要の品目・数量・必要時刻を確認してください",
                    )?;
                    lines += 1;
                }
            }
        }
        check(
            lines <= 2048,
            "材料の展開が2,048行を超えます。対象を分けてください",
        )?;
        keys.clear();
        for p in &plan.policies {
            check(
                self.catalog.items.contains_key(&p.item) && keys.insert(&p.item),
                "調達条件の品目が未登録または重複しています",
            )?;
            check(p.lead<=MAX_MINUTE && p.safety<=MAX_QTY && (1..=MAX_QTY).contains(&p.min) && (1..=MAX_QTY).contains(&p.multiple),
                "調達時間は0〜44,640分、安全在庫は0〜10億、最小手配数・手配単位は1〜10億で指定してください")?;
        }
        Ok(())
    }
    pub(super) fn add_supply(&mut self, id: String, item: String, qty: u64, at: u64) -> Result<()> {
        check(
            ident(&id) && !self.mrp.supplies.contains_key(&id),
            "入荷番号が不正または使用済みです",
        )?;
        check(
            self.catalog.items.contains_key(&item) && (1..=MAX_QTY).contains(&qty),
            "入荷品目と数量（1〜10億）を確認してください",
        )?;
        check(
            (self.clock..=MAX_MINUTE).contains(&at),
            "入荷予定は現在以降、始業から31日以内で指定してください",
        )?;
        self.mrp.supplies.insert(
            id.clone(),
            Supply {
                id,
                item,
                qty,
                at,
                remaining: qty,
                cancelled: false,
                receipts: vec![],
            },
        );
        Ok(())
    }
    fn outstanding(&self, id: &str) -> Result<&Supply> {
        self.mrp
            .supplies
            .get(id)
            .filter(|p| p.remaining > 0 && !p.cancelled)
            .ok_or_else(|| "未入荷の予定がありません".into())
    }
    pub(super) fn change_supply(&mut self, id: &str, at: Option<u64>) -> Result<()> {
        let s = self.outstanding(id)?;
        if let Some(at) = at {
            check(
                at != s.at && (self.clock..=MAX_MINUTE).contains(&at),
                "現在以降、始業から31日以内の新しい入荷予定を指定してください",
            )?;
            self.mrp.supplies.get_mut(id).unwrap().at = at;
        } else {
            self.mrp.supplies.get_mut(id).unwrap().cancelled = true;
            if let Some(l) = self.lots.get_mut(&format!("@{id}")) {
                l.material.qty = 0;
            }
        }
        Ok(())
    }
    pub(super) fn receive_supply(
        &mut self,
        id: &str,
        lot: String,
        qty: u64,
        at: u64,
    ) -> Result<()> {
        let p = self.outstanding(id)?;
        check(
            (1..=p.remaining).contains(&qty),
            "受入数は1以上、未入荷残以下で指定してください",
        )?;
        check(
            (self.clock..=MAX_MINUTE).contains(&at),
            "受入時刻は現在以降、始業から31日以内で指定してください",
        )?;
        let i = &self.catalog.items[&p.item];
        let material = Port {
            item: i.name.clone(),
            unit: i.unit.clone(),
            qty,
        };
        self.apply(Command::Receive {
            lot: lot.clone(),
            material,
            external: None,
        })?;
        self.lots.get_mut(&lot).unwrap().released.push((at, qty));
        let p = self.mrp.supplies.get_mut(id).unwrap();
        p.remaining -= qty;
        p.receipts.push(Receipt {
            lot: lot.clone(),
            at,
            qty,
        });
        self.bind_receipt(id, &lot, qty)?;
        self.clock = at;
        Ok(())
    }
}

#[derive(Serialize)]
struct Requirement {
    demand: String,
    step: String,
    slot: String,
    qty: u64,
    need: i64,
    /// A route material slot is assigned to one lot for the whole order.
    slot_qty: u64,
    single_lot_risk: bool,
}
#[derive(Serialize)]
struct Incoming {
    kind: &'static str,
    id: String,
    qty: u64,
}
#[derive(Default)]
struct Bucket {
    needs: Vec<Requirement>,
    receipts: Vec<Incoming>,
}
#[derive(Serialize)]
struct Row {
    at: u64,
    need: i64,
    release: i64,
    needs: Vec<Requirement>,
    receipts: Vec<Incoming>,
    incoming: u64,
    gross: u64,
    net: u64,
    suggested: u64,
    balance: i64,
    projected: u64,
    single_lot_risk: bool,
}
#[derive(Serialize, Default)]
struct Material {
    item: String,
    free: u64,
    #[serde(skip)]
    stock: Vec<(String, u64)>,
    reserved: u64,
    held: u64,
    overdue: u64,
    shortages: BTreeMap<String, u64>,
    gross: u64,
    suggested: u64,
    safety: u64,
    rows: Vec<Row>,
    #[serde(skip)]
    lots: LotCheck,
    #[serde(skip)]
    timeline: BTreeMap<u64, Bucket>,
}
#[derive(Serialize)]
pub(super) struct Report {
    items: BTreeMap<String, Material>,
    trial: bool,
}
// A separate feasibility warning, never a reservation or a purchase quantity.
// Try the smallest fitting lot at the first use of each order/slot. Multiple
// slots feeding one operation require distinct lots, just as State::reserve does.
#[derive(Default)]
struct LotCheck {
    stock: BTreeSet<(u64, usize)>,
    unfilled: u64,
    next: usize,
    steps: BTreeMap<(String, String), Vec<String>>,
    occupied: BTreeSet<(String, String, usize)>,
}
impl LotCheck {
    fn add(&mut self, qty: u64) {
        if qty > 0 {
            self.stock.insert((qty, self.next));
            self.next += 1;
        }
    }
    fn consume(&mut self, mut qty: u64) {
        while qty > 0 {
            let Some((avail, id)) = self.stock.pop_first() else {
                self.unfilled += qty;
                break;
            };
            if qty < avail {
                self.stock.insert((avail - qty, id));
            }
            qty = qty.saturating_sub(avail);
        }
    }
    fn check(&mut self, n: &mut Requirement) {
        if n.slot.is_empty() {
            self.consume(n.qty);
            return;
        }
        let Some(steps) = self.steps.remove(&(n.demand.clone(), n.slot.clone())) else {
            return;
        };
        let best = self
            .stock
            .range((n.slot_qty, 0)..)
            .find(|(_, id)| {
                steps.iter().all(|step| {
                    !self
                        .occupied
                        .contains(&(n.demand.clone(), step.clone(), *id))
                })
            })
            .copied();
        if let Some((avail, id)) = best {
            self.stock.remove(&(avail, id));
            if avail > n.slot_qty {
                self.stock.insert((avail - n.slot_qty, id));
            }
            for step in steps {
                self.occupied.insert((n.demand.clone(), step, id));
            }
        } else {
            n.single_lot_risk = true;
            self.consume(n.slot_qty);
        }
    }
}
impl Material {
    fn demand(&mut self, now: u64, r: Requirement) {
        if !r.slot.is_empty() {
            self.lots
                .steps
                .entry((r.demand.clone(), r.slot.clone()))
                .or_default()
                .push(r.step.clone());
        }
        let at = r.need.max(now as i64) as u64;
        self.timeline.entry(at).or_default().needs.push(r);
    }
    fn incoming(&mut self, at: u64, kind: &'static str, id: &str, qty: u64) {
        if qty > 0 {
            self.timeline
                .entry(at)
                .or_default()
                .receipts
                .push(Incoming {
                    kind,
                    id: id.to_owned(),
                    qty,
                });
        }
    }
    fn calculate(&mut self, p: &Policy, now: u64) {
        self.item = p.item.clone();
        self.safety = p.safety;
        if p.safety > 0 {
            self.timeline.entry(now).or_default();
        }
        // At most 2,048 lines x 160 sets x 10^9 each. All sums also fit JS integers.
        let mut balance = self.free as i64;
        let mut projected = self.free;
        for (at, mut b) in std::mem::take(&mut self.timeline) {
            let need = b.needs.iter().map(|n| n.need).min().unwrap_or(at as i64);
            let incoming: u64 = b.receipts.iter().map(|r| r.qty).sum();
            let gross: u64 = b.needs.iter().map(|n| n.qty).sum();
            for r in &b.receipts {
                self.lots.add(r.qty);
            }
            // Earlier needs have priority over new slots. Add the whole receipt
            // bucket first so simultaneous lots are consumed smallest first.
            let earlier = std::mem::take(&mut self.lots.unfilled);
            self.lots.consume(earlier);
            b.needs
                .sort_by_key(|n| (n.need, std::cmp::Reverse(n.slot_qty)));
            for n in &mut b.needs {
                self.lots.check(n);
            }
            let single_lot_risk = b.needs.iter().any(|n| n.single_lot_risk);
            balance += incoming as i64 - gross as i64;
            projected += incoming;
            let net = (gross + p.safety).saturating_sub(projected);
            let suggested = if net == 0 {
                0
            } else {
                net.max(p.min).div_ceil(p.multiple) * p.multiple
            };
            projected = projected + suggested - gross;
            self.gross += gross;
            self.suggested += suggested;
            self.rows.push(Row {
                at,
                need,
                release: need - p.lead as i64,
                needs: b.needs,
                receipts: b.receipts,
                incoming,
                gross,
                net,
                suggested,
                balance,
                projected,
                single_lot_risk,
            });
        }
    }
}

impl State {
    pub(super) fn material_requirements(
        &self,
        schedule: &[ScheduleRow],
        preview: Option<&Plan>,
        targets: Option<&flow::Targets>,
    ) -> Result<Report> {
        let plan = preview.unwrap_or(&self.mrp.plan);
        if preview.is_some() {
            self.validate_plan(plan)?;
        }
        let mut items = BTreeMap::<String, Material>::new();
        let codes: BTreeMap<_, _> = self
            .catalog
            .items
            .values()
            .map(|i| (&i.name, &i.code))
            .collect();
        for d in &plan.demands {
            match d {
                Demand::Item { id, item, qty, due } => {
                    items.entry(item.clone()).or_default().demand(
                        self.clock,
                        Requirement {
                            demand: id.clone(),
                            step: String::new(),
                            slot: String::new(),
                            qty: *qty,
                            slot_qty: 0,
                            single_lot_risk: false,
                            need: *due as i64,
                        },
                    );
                }
                Demand::Route {
                    id,
                    route,
                    revision,
                    sets,
                    due,
                    ..
                } => {
                    let definition = &self.catalog.routes[route][revision - 1];
                    let steps = &definition.route.steps;
                    let mut finish = BTreeMap::<&str, i64>::new();
                    // The catalog validated and sorted this pinned route. A common
                    // predecessor must finish before its earliest consuming branch.
                    for s in steps.iter().rev() {
                        let spec = &self.masters[&s.code][s.revision - 1];
                        let need = finish.get(s.key.as_str()).copied().unwrap_or(*due as i64)
                            - spec.minutes as i64;
                        for (src, port) in s.sources.iter().zip(&spec.inputs) {
                            if let Some(slot) = src.strip_prefix('@') {
                                let &code = codes
                                    .get(&port.item)
                                    .ok_or_else(|| format!("未登録の材料です　{}", port.item))?;
                                items.entry(code.clone()).or_default().demand(
                                    self.clock,
                                    Requirement {
                                        demand: id.clone(),
                                        step: s.key.clone(),
                                        slot: slot.into(),
                                        qty: port.qty * (*sets as u64),
                                        slot_qty: definition.bom[slot].qty * (*sets as u64),
                                        single_lot_risk: false,
                                        need: targets
                                            .and_then(|t| t.get(&(id.clone(), s.key.clone())))
                                            .copied()
                                            .map_or(need, |v| v as i64),
                                    },
                                );
                            } else if let Some((parent, _)) = src.split_once('.') {
                                let end = finish.entry(parent).or_insert(need);
                                *end = (*end).min(need);
                            }
                        }
                    }
                }
            }
        }
        for p in &plan.policies {
            items.entry(p.item.clone()).or_default();
        }
        for s in self
            .mrp
            .supplies
            .values()
            .filter(|s| !s.cancelled && s.remaining > 0)
        {
            let m = items.entry(s.item.clone()).or_default();
            let free = s.remaining.saturating_sub(self.supply_reserved(&s.id));
            if s.at < self.clock {
                m.overdue += free;
            } else {
                m.incoming(s.at, "supply", &s.id, free);
            }
        }
        let work: BTreeMap<_, _> = schedule.iter().map(|r| (&r.id, r)).collect();
        // Discover short firm lots before aggregating any inventory. A lot ID
        // cannot determine whether its free quantity belongs to this report.
        let terminal = self.terminal_lots();
        let eligible: Vec<_> = self
            .lots
            .values()
            .filter_map(|l| {
                let &code = codes.get(&l.material.item)?;
                if terminal
                    .get(l.id.as_str())
                    .is_some_and(|id| self.mrp.deliveries.contains_key(*id))
                    || self.tracking.kept.contains_key(&l.id)
                    || self.cutting.waste(&l.id)
                    || self.cutting.assigned(&l.id)
                    || self.monitor_lot(l)
                {
                    return None;
                }
                let short = if let Some(id) = l.id.strip_prefix('@') {
                    let supply = &self.mrp.supplies[id];
                    if supply.cancelled || supply.at < self.clock {
                        l.reserved
                    } else {
                        l.reserved.saturating_sub(supply.remaining)
                    }
                } else {
                    l.counts
                        .as_ref()
                        .map_or(0, |c| l.reserved.saturating_sub(c.good))
                };
                if short > 0 {
                    items
                        .entry(code.clone())
                        .or_default()
                        .shortages
                        .insert(l.id.clone(), short);
                }
                Some((l, code))
            })
            .collect();
        for (l, code) in eligible {
            let Some(m) = items.get_mut(code) else {
                continue;
            };
            // Reserved includes consumed. Do not debit the same firm demand twice.
            m.reserved += l.reserved.saturating_sub(l.consumed);
            if let Some(c) = &l.counts {
                let free = c.good.saturating_sub(l.reserved);
                m.free += free;
                m.lots.add(free);
                if free > 0 {
                    m.stock.push((l.id.clone(), free));
                }
                m.held += c.hold;
            } else if let Some(row) = l.producer.as_ref().and_then(|id| work.get(id)) {
                if let (Some(end), "pending" | "running") = (row.b, row.status) {
                    m.incoming(
                        end.max(self.clock),
                        "work",
                        &l.id,
                        l.material.qty.saturating_sub(l.reserved),
                    );
                }
            }
        }
        for (code, m) in &mut items {
            let default = Policy {
                item: code.clone(),
                safety: 0,
                min: 1,
                multiple: 1,
                lead: 0,
            };
            let p = plan
                .policies
                .iter()
                .find(|p| &p.item == code)
                .unwrap_or(&default);
            m.calculate(p, self.clock);
        }
        Ok(Report {
            items,
            trial: preview.is_some(),
        })
    }
}

impl State {
    pub(super) fn check_forecasts(&self) -> Result<()> {
        for demand in &self.mrp.plan.demands {
            if let Demand::Route {
                id,
                route,
                revision,
                context,
                ..
            } = demand
            {
                self.check_route_context(route, *revision, context.as_ref())
                    .map_err(|e| format!("未発行の製造予定 {id} を先に見直してください。{e}"))?;
            }
        }
        Ok(())
    }
}
