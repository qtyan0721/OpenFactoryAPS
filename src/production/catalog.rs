//! Stable identities, explicit version pins and atomic production-order expansion.
//! A batch contains data only. It cannot contain start, finish or approval commands.
use super::*;

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Item {
    pub(super) code: String,
    pub(super) name: String,
    pub(super) unit: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Machine {
    pub(super) code: String,
    pub(super) name: String,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
struct Part {
    item: String,
    qty: u64,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
struct Recipe {
    wire: Option<WireMode>,
    #[serde(default)]
    kerf: u64,
    code: String,
    revision: usize,
    name: String,
    kind: Kind,
    machine: String,
    minutes: u64,
    inputs: Vec<Part>,
    outputs: Vec<Part>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Step {
    pub(super) key: String,
    pub(super) code: String,
    pub(super) revision: usize,
    // One reference per input port. @name = raw slot, step.1 = first output.
    pub(super) sources: Vec<String>,
}
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Route {
    pub(super) code: String,
    pub(super) revision: usize,
    pub(super) name: String,
    pub(super) steps: Vec<Step>,
}

#[derive(Debug, Serialize, Clone)]
pub(super) struct Definition {
    pub(super) route: Route,
    pub(super) bom: BTreeMap<String, Port>,
    // Quantity per set at each input, before aggregating shared raw slots.
    // Intermediate lots stay visible but never create additional purchase demand.
    inputs: Vec<BomInput>,
}

#[derive(Debug, Serialize, Clone)]
struct BomInput {
    step: String,
    input: usize,
    source: String,
    material: Port,
}

#[derive(Debug, Serialize, Clone)]
struct IssuedCondition {
    code: String,
    revision: usize,
    requirement: Option<capacity::Requirement>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
struct Receipt {
    lot: String,
    item: String,
    qty: u64,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Order {
    pub(super) id: String,
    pub(super) ticket: String,
    pub(super) route: String,
    pub(super) revision: usize,
    pub(super) sets: usize,
    pub(super) not_before: u64,
    pub(super) due: u64,
    pub(super) lots: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    lock_conditions: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) context: Option<control::Context>,
}

#[derive(Debug, Deserialize, Serialize, Default, Clone)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Batch {
    items: Vec<Item>,
    machines: Vec<Machine>,
    masters: Vec<Recipe>,
    routes: Vec<Route>,
    receipts: Vec<Receipt>,
    orders: Vec<Order>,
}
impl Batch {
    // An inbound placeholder also has a lot ID and quantity, but is never
    // proof of receipt. Only orders may point at it in a batch.
    pub(super) fn check_receipt_lots(&self) -> Result<()> {
        if let Some(r) = self.receipts.iter().find(|r| r.lot.starts_with('@')) {
            return Err(format!(
                "材料 {}　入荷予定は「入荷管理」で受け入れてください。通常の受入には実ロット番号を指定してください",
                r.lot
            ));
        }
        Ok(())
    }
}
#[derive(Serialize, Clone)]
pub(super) struct Catalog {
    pub(super) items: BTreeMap<String, Item>,
    pub(super) machines: Vec<Machine>,
    pub(super) routes: BTreeMap<String, Vec<Definition>>,
    pub(super) orders: BTreeMap<String, Order>,
    // The original order survives cancellation or a later change to a job.
    // One copy per step, independent of the number of manufactured sets.
    issued_conditions: BTreeMap<String, BTreeMap<String, IssuedCondition>>,
}
impl Default for Catalog {
    fn default() -> Self {
        Self {
            items: BTreeMap::new(),
            routes: BTreeMap::new(),
            orders: BTreeMap::new(),
            issued_conditions: BTreeMap::new(),
            // Keep v0.9 lane numbers stable, including when replaying old journals.
            machines: LANES
                .iter()
                .enumerate()
                .map(|(i, s)| Machine {
                    code: format!("MC{:02}", i + 1),
                    name: s.to_string(),
                })
                .collect(),
        }
    }
}
#[derive(Default, Serialize)]
pub(super) struct Changes {
    pub(super) added: Vec<String>,
    pub(super) skipped: Vec<String>,
    jobs: Vec<String>,
}
impl Changes {
    fn record(&mut self, key: String, new: bool) {
        if new {
            self.added.push(key)
        } else {
            self.skipped.push(key)
        }
    }
}
fn unique(seen: &mut BTreeSet<String>, key: &str) -> Result<()> {
    if !seen.insert(key.to_owned()) {
        return Err(format!("{key}　ファイル内でキーが重複しています"));
    }
    Ok(())
}
fn fail(key: &str, msg: &str) -> String {
    format!("{key}　{msg}")
}

impl State {
    pub(super) fn has_order(&self, id: &str) -> bool {
        self.catalog.orders.contains_key(id)
    }
    pub(super) fn check_unit(&self, p: &Port) -> Result<()> {
        if let Some(i) = self.catalog.items.values().find(|v| v.name == p.item) {
            check(i.unit == p.unit, "品目マスタと単位が一致しません")?;
        }
        Ok(())
    }
    fn item_port(&self, p: Part) -> Result<Port> {
        let i = self
            .catalog
            .items
            .get(&p.item)
            .ok_or_else(|| format!("品目 {} が未登録です", p.item))?;
        Ok(Port {
            item: i.name.clone(),
            unit: i.unit.clone(),
            qty: p.qty,
        })
    }
    fn register_item(&mut self, i: Item) -> Result<bool> {
        if let Some(v) = self.catalog.items.get(&i.code) {
            check(
                v == &i,
                "同じ品目コードに異なる名称または単位が指定されています",
            )?;
            return Ok(false);
        }
        check(
            ident(&i.code)
                && valid_port(&Port {
                    item: i.name.clone(),
                    qty: 1,
                    unit: i.unit.clone(),
                }),
            "品目コード・名称・単位を確認してください",
        )?;
        check(
            self.catalog.items.len() < 1000
                && !self.catalog.items.values().any(|v| v.name == i.name),
            "品目名の重複または件数上限です",
        )?;
        // The v0.9 ledger uses names. A code can be attached only when the
        // existing receipts and every historical recipe agree on that unit.
        let mut ports = self
            .masters
            .values()
            .flatten()
            .flat_map(|m| m.inputs.iter().chain(&m.outputs))
            .chain(self.lots.values().map(|l| &l.material));
        check(
            ports.all(|p| p.item != i.name || p.unit == i.unit),
            "登録済みの工程・ロットと単位が異なります",
        )?;
        self.catalog.items.insert(i.code.clone(), i);
        Ok(true)
    }
    fn register_machine(&mut self, m: Machine) -> Result<bool> {
        if let Some(v) = self.catalog.machines.iter().find(|x| x.code == m.code) {
            check(v == &m, "設備コードは既に別の名称で使用中です")?;
            return Ok(false);
        }
        check(
            ident(&m.code) && label(&m.name),
            "設備コードまたは名称が不正です",
        )?;
        check(
            self.catalog.machines.len() < 64
                && !self.catalog.machines.iter().any(|v| v.name == m.name),
            "設備名称の重複または設備上限です",
        )?;
        self.catalog.machines.push(m);
        Ok(true)
    }
    fn register_recipe(&mut self, r: Recipe) -> Result<bool> {
        let lane = self
            .catalog
            .machines
            .iter()
            .position(|m| m.code == r.machine)
            .ok_or_else(|| format!("設備 {} が未登録です", r.machine))?;
        let spec = Master {
            wire: r.wire,
            kerf: r.kerf,
            code: r.code,
            name: r.name,
            kind: r.kind,
            lane,
            minutes: r.minutes,
            inputs: r
                .inputs
                .into_iter()
                .map(|p| self.item_port(p))
                .collect::<Result<_>>()?,
            outputs: r
                .outputs
                .into_iter()
                .map(|p| self.item_port(p))
                .collect::<Result<_>>()?,
        };
        let previous = self.masters.get(&spec.code).map_or(0, Vec::len);
        if let Ok(old) = self.spec(&spec.code, r.revision) {
            check(
                spec == old,
                "登録済みの工程版と異なります。次の版番号で登録してください",
            )?;
            return Ok(false);
        }
        check(r.revision == previous + 1, "工程版は1から連番で指定します")?;
        self.apply(Command::Master {
            previous,
            spec,
            copy_conditions_from: None,
        })?;
        Ok(true)
    }
    fn compile_route(&self, mut route: Route) -> Result<Definition> {
        check(
            ident(&route.code) && label(&route.name) && (1..=64).contains(&route.steps.len()),
            "経路コード・名称・工程数を確認してください",
        )?;
        let mut specs = BTreeMap::new();
        for step in &route.steps {
            check(
                ident(&step.key) && step.key.len() <= 10,
                "ステップIDは10文字以内で指定してください",
            )?;
            let spec = self
                .spec(&step.code, step.revision)
                .map_err(|e| fail(&step.key, &e))?;
            check(
                spec.inputs.len() == step.sources.len(),
                "投入欄と供給元の数が一致しません",
            )?;
            check(
                specs.insert(step.key.clone(), spec).is_none(),
                "ステップIDの重複です",
            )?;
        }
        let mut bom: BTreeMap<String, Port> = BTreeMap::new();
        let mut amounts = BTreeMap::<String, u64>::new();
        let mut deps = BTreeMap::<String, BTreeSet<String>>::new();
        for step in &route.steps {
            let spec = &specs[&step.key];
            let before = deps.entry(step.key.clone()).or_default();
            let mut used = BTreeSet::new();
            for (src, p) in step.sources.iter().zip(&spec.inputs) {
                let key = format!("{} / {src}", step.key);
                check(
                    used.insert(src),
                    &fail(&key, "同じ作業内で供給元が重複しています"),
                )?;
                if let Some(slot) = src.strip_prefix('@') {
                    check(
                        ident(slot) && spec.kind != Kind::Separate,
                        &fail(&key, "材料欄のIDが不正か、解束に集合履歴がありません"),
                    )?;
                    let entry = bom.entry(slot.to_string()).or_insert_with(|| Port {
                        qty: 0,
                        ..p.clone()
                    });
                    check(
                        entry.item == p.item && entry.unit == p.unit,
                        &fail(&key, "同じ材料欄の品目・単位が異なります"),
                    )?;
                    entry.qty += p.qty;
                    check(
                        entry.qty <= 1_000_000_000,
                        "1セットの必要数がロット上限を超えています",
                    )?;
                } else {
                    let (parent, k) = src.split_once('.').ok_or_else(|| {
                        fail(&key, "供給元は @材料欄 または ステップID.出力番号 です")
                    })?;
                    let predecessor = specs
                        .get(parent)
                        .ok_or_else(|| fail(&key, "供給元のステップがありません"))?;
                    let index = k
                        .parse::<usize>()
                        .ok()
                        .filter(|&v| v > 0 && v.to_string() == k)
                        .ok_or_else(|| fail(&key, "出力番号は1からの整数です"))?;
                    let out = predecessor
                        .outputs
                        .get(index - 1)
                        .ok_or_else(|| fail(&key, "供給元の出力欄がありません"))?;
                    check(
                        p.item == out.item && p.unit == out.unit,
                        &fail(&key, "前工程の出力と投入品目・単位が異なります"),
                    )?;
                    let total = amounts.entry(src.clone()).or_default();
                    *total += p.qty;
                    check(
                        *total <= out.qty,
                        &fail(&key, "前工程の出力数量が足りません"),
                    )?;
                    before.insert(parent.into());
                }
            }
        }
        // Stable topological ordering also accepts forward references in Excel.
        let mut rest = std::mem::take(&mut route.steps);
        let mut done = BTreeSet::new();
        while !rest.is_empty() {
            let i = rest
                .iter()
                .position(|s| deps[&s.key].is_subset(&done))
                .ok_or_else(|| format!("経路に循環があります　{}", rest[0].key))?;
            let next = rest.remove(i);
            done.insert(next.key.clone());
            route.steps.push(next);
        }
        // Follow channel identities through cuts and length-preserving steps.
        let mut bundles: BTreeMap<&str, &[Port]> = BTreeMap::new();
        for step in &route.steps {
            let spec = &specs[&step.key];
            let prior = step.sources[0]
                .split_once('.')
                .and_then(|(k, _)| bundles.get(k).copied());
            match spec.kind {
                Kind::Gather => {
                    bundles.insert(&step.key, &spec.inputs);
                }
                Kind::Process | Kind::Inspect | Kind::Split => {
                    if let Some(ports) = prior {
                        bundles.insert(&step.key, ports);
                    }
                }
                Kind::Separate => check(
                    prior.is_some_and(|ps| {
                        ps.len() == spec.outputs.len()
                            && ps
                                .iter()
                                .zip(&spec.outputs)
                                .all(|(a, b)| a.item == b.item && a.unit == b.unit)
                    }),
                    &fail(&step.key, "元の集合条件と解束が一致しません"),
                )?,
                _ => {}
            }
        }
        let mut inputs = Vec::new();
        for s in &route.steps {
            for (i, (source, material)) in s.sources.iter().zip(&specs[&s.key].inputs).enumerate() {
                inputs.push(BomInput {
                    step: s.key.clone(),
                    input: i + 1,
                    source: source.clone(),
                    material: material.clone(),
                });
            }
        }
        Ok(Definition { route, bom, inputs })
    }
    pub(super) fn register_route(&mut self, r: Route) -> Result<bool> {
        let definition = self.compile_route(r)?;
        let route = &definition.route;
        let versions = self.catalog.routes.entry(route.code.clone()).or_default();
        if let Some(old) = route.revision.checked_sub(1).and_then(|n| versions.get(n)) {
            check(
                old.route == *route,
                "同じ経路版に異なる内容があります。次の版番号で登録してください",
            )?;
            return Ok(false);
        }
        check(
            route.revision == versions.len() + 1,
            "経路版は1から連番で指定します",
        )?;
        versions.push(definition);
        Ok(true)
    }
    fn receive_part(&mut self, r: Receipt) -> Result<bool> {
        let material = self.item_port(Part {
            item: r.item,
            qty: r.qty,
        })?;
        if let Some(l) = self.lots.get(&r.lot) {
            check(
                l.producer.is_none() && l.material == material,
                "既存ロットの品目または数量が異なります",
            )?;
            return Ok(false);
        }
        self.apply(Command::Receive {
            external: None,
            lot: r.lot,
            material,
        })?;
        Ok(true)
    }
    fn expand(&mut self, o: Order, changes: &mut Changes) -> Result<bool> {
        if let Some(old) = self.catalog.orders.get(&o.id) {
            check(
                old == &o,
                "同じ指示番号に異なる指示があります。既存の作業は変更しません",
            )?;
            return Ok(false);
        }
        check(
            ident(&o.id) && o.id.len() <= 12 && ident(&o.ticket) && (1..=160).contains(&o.sets),
            "指示番号は12文字以内、セット数は1〜160で指定してください",
        )?;
        check(
            o.not_before < o.due && o.due <= MAX_MINUTE,
            "開始下限と期限の順序または範囲が不正です",
        )?;
        self.check_route_context(&o.route, o.revision, o.context.as_ref())?;
        let d = self
            .catalog
            .routes
            .get(&o.route)
            .and_then(|vs| o.revision.checked_sub(1).and_then(|n| vs.get(n)))
            .ok_or("指定の経路版がありません")?
            .clone();
        check(
            d.route.steps.len() * o.sets + self.work.len() <= retention::WORK,
            "展開後の作業件数が160件を超えます",
        )?;
        check(
            o.lots.keys().eq(d.bom.keys()),
            "経路の材料欄とロット指定が一致しません",
        )?;
        let mut required = BTreeMap::<&String, u64>::new();
        for (slot, p) in &d.bom {
            let lot_id = &o.lots[slot];
            self.prepare_supply(lot_id)?;
            let l = self
                .lots
                .get(lot_id)
                .ok_or_else(|| format!("{slot} のロット {lot_id} がありません"))?;
            check(
                p.item == l.material.item && p.unit == l.material.unit,
                &format!("材料 {slot} の品目・単位が異なります"),
            )?;
            let need = required.entry(lot_id).or_default();
            *need += p.qty * o.sets as u64;
            let free = l
                .counts
                .as_ref()
                .map_or(l.material.qty, |c| c.good)
                .saturating_sub(l.reserved);
            check(
                *need <= free,
                &format!(
                    "ロット {lot_id} の残量不足　必要 {need}{} / 予約可能 {free}{}",
                    p.unit, p.unit
                ),
            )?;
        }
        for n in 1..=o.sets {
            let id = |key: &str| format!("{}-{n}-{key}", o.id);
            for s in &d.route.steps {
                let inputs = s
                    .sources
                    .iter()
                    .map(|src| {
                        if let Some(k) = src.strip_prefix('@') {
                            o.lots[k].clone()
                        } else {
                            let (k, port) = src.split_once('.').unwrap();
                            format!("{}-{port}", id(k))
                        }
                    })
                    .collect();
                let work_id = id(&s.key);
                self.apply(Command::Plan {
                    id: work_id.clone(),
                    ticket: o.ticket.clone(),
                    code: s.code.clone(),
                    revision: s.revision,
                    context: o.context.clone(),
                    inputs,
                    due: o.due,
                    not_before: Some(o.not_before),
                })
                .map_err(|e| fail(&work_id, &e))?;
                let work = self.work.last_mut().unwrap();
                work.order = Some(o.id.clone());
                if o.lock_conditions {
                    let rules = self
                        .rules
                        .as_ref()
                        .ok_or("発行時の条件を固定するには、先に計画条件を設定してください")?;
                    work.frozen_condition = Some(rules.capture(&s.code, s.revision));
                }
                changes.jobs.push(work_id);
            }
        }
        self.mrp.firm(
            &o.id,
            &o.route,
            o.revision,
            o.sets,
            o.due,
            o.context.as_ref(),
        )?;
        let issued = d
            .route
            .steps
            .iter()
            .map(|s| {
                let requirement = self
                    .rules
                    .as_ref()
                    .and_then(|r| r.resolve(&s.code, s.revision))
                    .cloned();
                (
                    s.key.clone(),
                    IssuedCondition {
                        code: s.code.clone(),
                        revision: s.revision,
                        requirement,
                    },
                )
            })
            .collect();
        self.catalog.issued_conditions.insert(o.id.clone(), issued);
        self.catalog.orders.insert(o.id.clone(), o);
        Ok(true)
    }

    pub(super) fn import_masters(&mut self, b: Batch) -> Result<Changes> {
        check(
            b.receipts.is_empty() && b.orders.is_empty(),
            "改訂にはマスタだけを指定してください。受入・製造指示は別に登録します",
        )?;
        self.import(b)
    }
    pub(super) fn import(&mut self, b: Batch) -> Result<Changes> {
        let mut changes = Changes::default();
        let mut seen = BTreeSet::new();
        // The caller discards this temporary state on the first error. A replay
        // never commits a subset, including when a later order lacks stock.
        macro_rules! apply_rows {
            ($rows:expr,$id:expr,$run:expr) => {
                for row in $rows {
                    let key = ($id)(&row);
                    unique(&mut seen, &key)?;
                    let added = ($run)(row).map_err(|e: String| fail(&key, &e))?;
                    changes.record(key, added);
                }
            };
        }
        apply_rows!(b.items, |i: &Item| format!("品目 {}", i.code), |v| self
            .register_item(v));
        apply_rows!(
            b.machines,
            |m: &Machine| format!("設備 {}", m.code),
            |v| self.register_machine(v)
        );
        apply_rows!(
            b.masters,
            |r: &Recipe| format!("工程 {} v{}", r.code, r.revision),
            |v| self.register_recipe(v)
        );
        apply_rows!(
            b.routes,
            |r: &Route| format!("経路 {} v{}", r.code, r.revision),
            |v: Route| {
                check(
                    !self.control.builds.contains_key(&v.code),
                    "製造BOMの経路は製造BOMから改訂してください",
                )?;
                self.register_route(v)
            }
        );
        apply_rows!(b.receipts, |r: &Receipt| format!("材料 {}", r.lot), |v| {
            self.receive_part(v)
        });
        apply_rows!(
            b.orders,
            |o: &Order| format!("製造指示 {}", o.id),
            |o| self.expand(o, &mut changes)
        );
        check(!seen.is_empty(), "取込対象がありません")?;
        Ok(changes)
    }
}
