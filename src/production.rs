//! Deterministic replay of manufacturing commands. Lots and work are connected
//! by input/output ports. Only accepted quantities are available to successors.
use super::*;
use serde_json::{json, Value};
mod capacity;
mod catalog;
mod control;
mod cutting;
mod mrp;
mod plan_history;
pub(crate) mod retention;
mod runs;
mod structures;
mod tracking;
mod wire;
use capacity::{Assignment, Rules};
use catalog::{Batch, Catalog};
use runs::{FurnaceRecipe, ResultByWafer, Run};
use tracking::{Tracking, UnitOrder, UnitRule};
use wire::{WireMode, WireOrder};

const MAX_MINUTE: u64 = 31 * 1440;
const SEARCH_SEED: u32 = 42;
const SEARCH_BUDGET: usize = 600;
pub const LANES: [&str; 8] = [
    "集合機 01",
    "分割機 01",
    "切断機 01",
    "成長炉 01",
    "個片化機 01",
    "組立台 01",
    "検査機 01",
    "汎用機 01",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Workshop {
    schema: String,
    seed: String,
    events: Vec<Command>,
    // Derived exclusively from the original JSON at the CLI/Wasm boundary.
    #[serde(skip)]
    replay_bytes: Option<usize>,
    #[serde(skip)]
    finishes_only: bool,
    // Already accepted journal prefix. Only the server decides this for shared data.
    // Its historical decisions must remain readable after stricter roster validation.
    #[serde(default)]
    recorded: usize,
    #[serde(default)]
    preview: Option<Batch>,
    #[serde(default)]
    cut_preview: Option<cutting::Query>,
    #[serde(default)]
    mrp_preview: Option<mrp::Plan>,
    method: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Port {
    item: String,
    unit: String,
    qty: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Gather,
    Separate,
    Split,
    Assemble,
    Dismantle,
    Process,
    Inspect,
    Dice,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Master {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    wire: Option<WireMode>,
    #[serde(default, skip_serializing_if = "zero")]
    kerf: u64,
    code: String,
    name: String,
    kind: Kind,
    lane: usize,
    minutes: u64,
    inputs: Vec<Port>,
    outputs: Vec<Port>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
struct Count {
    good: u64,
    hold: u64,
    scrap: u64,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    MasterDraft {
        id: String,
        reason: String,
        package: Box<control::Package>,
    },
    MasterSubmit {
        id: String,
    },
    MasterReview {
        id: String,
        approve: bool,
        reason: String,
    },
    MasterRetire {
        id: String,
        reason: String,
    },
    MrpDelivery {
        id: String,
        customer: String,
        due: u64,
        shipping: u64,
    },
    MrpRebind {
        job: String,
        supply: String,
        lot: String,
    },
    MrpTime {
        at: u64,
    },
    MrpPlan {
        plan: mrp::Plan,
    },
    MrpSupply {
        id: String,
        item: String,
        qty: u64,
        at: u64,
    },
    MrpReschedule {
        id: String,
        at: u64,
    },
    MrpCancel {
        id: String,
    },
    MrpReceive {
        id: String,
        lot: String,
        qty: u64,
        at: u64,
    },
    CutPlan {
        plan: Box<cutting::Plan>,
    },
    CancelCuts {
        id: String,
    },
    WireOrder {
        order: WireOrder,
    },
    RegisterCoil {
        lot: String,
        origin: u64,
    },
    UnitRule {
        rule: UnitRule,
    },
    UnitOrder {
        order: UnitOrder,
    },
    FurnaceRecipe {
        previous: usize,
        spec: FurnaceRecipe,
    },
    LoadRun {
        run: Run,
    },
    UnloadRun {
        id: String,
    },
    StartRun {
        id: String,
        at: u64,
        assigned: Assignment,
        method: String,
    },
    ForecastRun {
        id: String,
        eta: u64,
    },
    FinishRun {
        id: String,
        at: u64,
        results: Vec<ResultByWafer>,
    },
    UndoPlan {
        target: usize,
    },
    RedoPlan {
        target: usize,
    },
    Rules {
        rules: Box<Rules>,
    },
    Import {
        batch: Batch,
    },
    Master {
        previous: usize,
        copy_conditions_from: Option<usize>,
        spec: Master,
    },
    Receive {
        external: Option<String>,
        lot: String,
        material: Port,
    },
    Plan {
        context: Option<control::Context>,
        id: String,
        ticket: String,
        code: String,
        revision: usize,
        inputs: Vec<String>,
        due: u64,
        #[serde(default)]
        not_before: Option<u64>,
    },
    Revise {
        id: String,
        revision: usize,
        inputs: Vec<String>,
        due: u64,
        #[serde(default)]
        not_before: Option<u64>,
    },
    Cancel {
        id: String,
    },
    Start {
        #[serde(default)]
        offsets: BTreeMap<String, u64>,
        serial: Option<String>,
        reason: Option<String>,
        id: String,
        at: u64,
        assigned: Option<Assignment>,
        method: Option<String>,
    },
    Forecast {
        id: String,
        eta: u64,
    },
    Finish {
        id: String,
        at: u64,
        counts: Vec<Count>,
    },
    Disposition {
        lot: String,
        at: u64,
        good: u64,
        scrap: u64,
        reason: String,
    },
    Issue {
        method: String,
        snapshot: Option<Snapshot>,
    },
}
#[derive(Serialize, Clone, Debug)]
struct Lot {
    id: String,
    material: Port,
    producer: Option<String>,
    port: usize,
    counts: Option<Count>,
    reserved: u64,
    consumed: u64,
    released: Vec<(u64, u64)>,
}
#[derive(Serialize, Clone, Debug)]
struct Work {
    #[serde(skip_serializing_if = "Option::is_none")]
    order: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<control::Context>,
    #[serde(skip_serializing_if = "Option::is_none")]
    frozen_condition: Option<capacity::Requirement>,
    run: Option<String>,
    baseline_run: Option<String>,
    #[serde(skip)]
    member_due: Vec<u64>,
    #[serde(skip)]
    member_targets: Vec<(String, u64, u64)>,
    id: String,
    ticket: String,
    revision: usize,
    spec: Master,
    inputs: Vec<String>,
    outputs: Vec<String>,
    due: u64,
    not_before: u64,
    start: Option<u64>,
    end: Option<u64>,
    eta: Option<u64>,
    baseline: Option<[u64; 2]>,
    baseline_lane: Option<usize>,
    baseline_assignment: Option<Assignment>,
    actual: Option<Assignment>,
}
#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    version: String,
    slots: Vec<(String, u64, u64, Assignment)>,
}

#[derive(Default, Serialize, Clone)]
struct State {
    #[serde(skip_serializing_if = "control::Control::empty")]
    control: control::Control,
    mrp: mrp::Register,
    #[serde(skip)]
    forecast: mrp::flow::Overlay,
    tracking: Tracking,
    cutting: cutting::Register,
    #[serde(skip)]
    projected: bool,
    recipes: BTreeMap<String, Vec<FurnaceRecipe>>,
    runs: BTreeMap<String, Run>,
    retired_runs: BTreeSet<String>,
    #[serde(skip)]
    issued: Option<(String, Vec<ScheduleRow>)>,
    rules: Option<Rules>,
    catalog: Catalog,
    masters: BTreeMap<String, Vec<Master>>,
    lots: BTreeMap<String, Lot>,
    work: Vec<Work>,
    retired: BTreeSet<String>,
    clock: u64,
    issues: usize,
}
fn ident(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'-' || c == b'_')
}
fn label(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && s.chars().count() <= 48 && !s.chars().any(char::is_control)
}
fn zero(v: &u64) -> bool {
    *v == 0
}
fn valid_port(p: &Port) -> bool {
    label(&p.item)
        && matches!(p.unit.as_str(), "mm" | "個" | "枚" | "本" | "台" | "組")
        && (1..=1_000_000_000).contains(&p.qty)
}
impl Master {
    fn validate(&self, lanes: usize) -> Result<()> {
        check(
            ident(&self.code) && label(&self.name),
            "工程コードまたは名称が不正です",
        )?;
        check(
            self.lane < lanes && (1..=720).contains(&self.minutes),
            "設備と標準時間を確認してください",
        )?;
        let (i, o) = (&self.inputs, &self.outputs);
        check(
            (1..=16).contains(&i.len())
                && (1..=16).contains(&o.len())
                && i.iter().chain(o).all(valid_port),
            "入出力の品目・単位・正の整数数量を指定してください",
        )?;
        check(
            self.kerf == 0
                || (self.kind == Kind::Split && i[0].unit == "mm" && self.kerf <= i[0].qty),
            "刃幅はmm単位の分割・切断で指定してください",
        )?;
        let scale = self.wire == Some(WireMode::Scale);
        check(
            self.wire.is_none()
                || ((self.kind == Kind::Process || (scale && self.kind == Kind::Gather))
                    && i.iter().chain(o).all(|p| p.unit == "mm")),
            "逆巻きは線材の加工、長さ補正は線材の加工・集合で指定してください",
        )?;
        let same = |a: &Port, b: &Port| a.unit == b.unit && (scale || a.qty == b.qty);
        let valid = match self.kind {
            Kind::Gather => {
                i.len() >= 2
                    && o.len() == 1
                    && o[0].unit == "mm"
                    && i.iter().all(|p| same(p, &o[0]))
            }
            Kind::Separate => {
                i.len() == 1
                    && o.len() >= 2
                    && i[0].unit == "mm"
                    && o.iter().all(|p| same(p, &i[0]))
            }
            Kind::Split => {
                i.len() == 1
                    && o.len() >= 2
                    && o.iter().all(|p| p.unit == i[0].unit)
                    && o.iter().map(|p| p.qty).sum::<u64>() + self.kerf * (o.len() - 1) as u64
                        == i[0].qty
            }
            Kind::Dismantle => false,
            Kind::Assemble => i.len() >= 2 && o.len() == 1,
            Kind::Process | Kind::Inspect => i.len() == 1 && o.len() == 1 && same(&i[0], &o[0]),
            Kind::Dice => i.len() == 1 && i[0].unit == "枚" && o.len() == 1 && o[0].unit == "個",
        };
        check(
            valid,
            "工程種別と入出力数量が一致しません。補正なしの集合・解束は等長、切断は出力合計＋刃幅×切断回数を投入長に合わせます",
        )
    }
}
#[derive(Serialize, Clone)]
struct ScheduleRow {
    id: String,
    status: &'static str,
    a: Option<u64>,
    b: Option<u64>,
    reason: String,
    locked: bool,
    #[serde(flatten)]
    assignment: Assignment,
}
impl State {
    fn position(&self, id: &str) -> Result<usize> {
        self.work
            .iter()
            .position(|w| w.id == id)
            .ok_or_else(|| "作業がありません".into())
    }
    fn spec(&self, code: &str, r: usize) -> Result<Master> {
        self.masters
            .get(code)
            .and_then(|v| r.checked_sub(1).and_then(|k| v.get(k)))
            .cloned()
            .ok_or_else(|| "工程の指定版がありません".into())
    }
    // Two failed commitments must be recoverable one at a time.
    fn retained_supply(&self, w: &Work, index: usize, port: usize) -> bool {
        self.work.get(index).is_some_and(|old| {
            old.revision == w.revision
                && w.inputs
                    .get(port)
                    .is_some_and(|k| k.starts_with('@') && old.inputs.get(port) == Some(k))
        })
    }
    fn reserve(&mut self, w: &Work, index: usize) -> Result<()> {
        check(
            w.inputs.len() == w.spec.inputs.len(),
            "投入ロット数が不正です",
        )?;
        let mut ids = BTreeSet::new();
        for (k, (key, port)) in w.inputs.iter().zip(&w.spec.inputs).enumerate() {
            check(
                ids.insert(key),
                "同じ投入ロットは一つの作業に一度だけ指定できます",
            )?;
            if self.retained_supply(w, index, k) {
                continue;
            }
            self.prepare_supply(key)?;
            let l = self.lots.get(key).ok_or("投入ロットがありません")?;
            self.check_retained(key, w)?;
            check(!self.cutting.waste(key), "端面材・短尺廃材は投入できません")?;
            check(
                !self.monitor_lot(l),
                "監視用ウェハの出力は製品工程へ投入できません",
            )?;
            if let Some(producer) = &l.producer {
                check(
                    self.position(producer)? < index,
                    "循環参照のため登録できません。先行するロットを選んでください",
                )?;
            }
            check(
                (l.material.item == port.item || self.alternate(w, k, &l.material.item))
                    && l.material.unit == port.unit,
                "投入品目または単位が一致しません",
            )?;
            let possible = l.counts.as_ref().map(|c| c.good).unwrap_or(l.material.qty);
            check(
                l.reserved + port.qty <= possible,
                "投入ロットの有効残量が足りません",
            )?;
        }
        self.check_bundle(w)?;
        for (k, (key, port)) in w.inputs.iter().zip(&w.spec.inputs).enumerate() {
            if self.retained_supply(w, index, k) {
                continue;
            }
            self.lots.get_mut(key).unwrap().reserved += port.qty;
        }
        Ok(())
    }
    fn release(&mut self, index: usize, revised: Option<&Work>) {
        let w = &self.work[index];
        for (k, (key, p)) in w.inputs.iter().zip(&w.spec.inputs).enumerate() {
            if revised.is_some_and(|new| self.retained_supply(new, index, k)) {
                continue;
            }
            let l = self.lots.get_mut(key).unwrap();
            l.reserved -= p.qty;
            if key.starts_with('@') && l.reserved == 0 {
                self.lots.remove(key);
            }
        }
    }
    #[allow(clippy::too_many_arguments)]
    fn add_operation(
        &mut self,
        id: String,
        ticket: String,
        spec: Master,
        revision: usize,
        inputs: Vec<String>,
        due: u64,
        not_before: Option<u64>,
    ) -> Result<()> {
        check(
            ident(&id)
                && id.len() <= 28
                && ident(&ticket)
                && self.position(&id).is_err()
                && !self.retired.contains(&id),
            "製番・作業IDに英大文字、数字、ハイフン等を指定し、作業IDの再使用を避けてください",
        )?;
        check(
            self.work.len() < retention::WORK
                && due > 0
                && due <= MAX_MINUTE
                && not_before.unwrap_or(0) <= MAX_MINUTE,
            "作業数または納期が範囲外です",
        )?;

        let outputs = (1..=spec.outputs.len())
            .map(|k| format!("{id}-{k}"))
            .collect::<Vec<_>>();
        check(
            outputs.iter().all(|x| !self.lots.contains_key(x)),
            "出力ロットIDが重複します",
        )?;
        let w = Work {
            order: None,
            context: None,
            frozen_condition: None,
            run: None,
            baseline_run: None,
            member_due: vec![],
            member_targets: vec![],
            id: id.clone(),
            ticket,
            revision,
            spec,
            inputs,
            outputs,
            due,
            not_before: not_before.unwrap_or(0),
            start: None,
            end: None,
            eta: None,
            baseline: None,
            baseline_lane: None,
            actual: None,
            baseline_assignment: None,
        };
        self.reserve(&w, self.work.len())?;
        for (k, (out, material)) in w.outputs.iter().zip(&w.spec.outputs).enumerate() {
            self.lots.insert(
                out.clone(),
                Lot {
                    id: out.clone(),
                    material: material.clone(),
                    producer: Some(id.clone()),
                    port: k,
                    counts: None,
                    reserved: 0,
                    consumed: 0,
                    released: vec![],
                },
            );
        }
        self.work.push(w);
        Ok(())
    }
    fn apply(&mut self, cmd: Command) -> Result<()> {
        // Errors discard the entire temporary replay state. No partially applied command is persisted.
        let unbound_change = match &cmd {
            Command::MrpReschedule { id, .. } | Command::MrpCancel { id } => {
                !self.lots.contains_key(&format!("@{id}"))
            }
            _ => false,
        };
        if (self.staffed() && matches!(cmd, Command::MrpDelivery { .. }))
            || (!unbound_change
                && !matches!(
                    cmd,
                    Command::Issue { .. }
                        | Command::MasterDraft { .. }
                        | Command::MasterSubmit { .. }
                        | Command::MasterRetire { .. }
                        | Command::MasterReview { approve: false, .. }
                        | Command::CutPlan { .. }
                        | Command::MrpPlan { .. }
                        | Command::MrpSupply { .. }
                        | Command::MrpDelivery { .. }
                ))
        {
            self.issued = None;
        }
        match cmd {
            Command::MasterDraft {
                id,
                reason,
                package,
            } => self.stage_package(id, reason, *package)?,
            Command::MasterSubmit { id } => self.submit_package(&id)?,
            Command::MasterReview {
                id,
                approve,
                reason,
            } => self.review_package(&id, approve, reason)?,
            Command::MasterRetire { id, reason } => self.retire_window(&id, reason)?,
            Command::MrpDelivery {
                id,
                customer,
                due,
                shipping,
            } => self.set_delivery(id, customer, due, shipping)?,
            Command::MrpRebind { job, supply, lot } => self.rebind_supply(&job, &supply, &lot)?,
            Command::MrpTime { at } => {
                check(
                    at > self.clock && at < MAX_MINUTE,
                    "現在より後、始業から31日未満の確認時刻を指定してください",
                )?;
                self.clock = at;
            }
            Command::MrpPlan { plan } => self.set_mrp(plan)?,
            Command::MrpSupply { id, item, qty, at } => self.add_supply(id, item, qty, at)?,
            Command::MrpReschedule { id, at } => self.change_supply(&id, Some(at))?,
            Command::MrpCancel { id } => self.change_supply(&id, None)?,
            Command::MrpReceive { id, lot, qty, at } => self.receive_supply(&id, lot, qty, at)?,
            Command::CutPlan { plan } => self.commit_cut(*plan)?,
            Command::CancelCuts { id } => self.cancel_cuts(&id)?,
            Command::WireOrder { order } => self.wire_order(order)?,
            Command::RegisterCoil { lot, origin } => self.register_coil(lot, origin)?,
            Command::UnitRule { rule } => self.define_unit_rule(rule)?,
            Command::UnitOrder { order } => self.unit_order(order)?,

            Command::FurnaceRecipe { previous, spec } => self.define_recipe(previous, spec)?,
            Command::LoadRun { run } => self.load_run(run)?,
            Command::UnloadRun { id } => self.unload_run(&id)?,
            Command::StartRun {
                id,
                at,
                assigned,
                method,
            } => self.start_run(&id, at, assigned, method)?,
            Command::ForecastRun { id, eta } => self.forecast_run(&id, eta)?,
            Command::FinishRun { id, at, results } => self.finish_run(&id, at, results)?,
            Command::UndoPlan { .. } | Command::RedoPlan { .. } => {
                return Err("計画変更の履歴が必要です".into())
            }
            Command::Rules { rules } => {
                rules.validate(self)?;
                if let Some(old) = &self.rules {
                    self.control.protected.check_edit(old, &rules)?;
                }
                self.rules = Some(*rules);
                self.validate_run_locks()?;
            }
            Command::Import { batch } => {
                let change = self.import(batch)?;
                check(
                    !change.added.is_empty(),
                    "すべて登録済みです。重複する取込は保存しません",
                )?;
            }
            Command::Master {
                previous,
                spec,
                copy_conditions_from,
            } => {
                spec.validate(self.catalog.machines.len())?;
                for p in spec.inputs.iter().chain(&spec.outputs) {
                    self.check_unit(p)?;
                }
                let versions = self.masters.entry(spec.code.clone()).or_default();
                check(versions.len() == previous, "工程マスタが更新されています")?;
                if let Some(source) = copy_conditions_from {
                    check(
                        (1..=previous).contains(&source),
                        "コピー元の工程版がありません",
                    )?;
                    if let Some(rules) = self.rules.as_mut() {
                        self.control.protected.check_copy(&spec.code)?;
                        rules.copy_conditions(&spec.code, source, previous + 1)?;
                    }
                } else {
                    check(versions.last() != Some(&spec), "変更内容がありません")?;
                }
                versions.push(spec);
            }
            Command::Receive {
                lot,
                material,
                external,
            } => {
                check(
                    ident(&lot) && valid_port(&material) && !self.lots.contains_key(&lot),
                    "受入ロットの重複、品目または数量の不正です",
                )?;
                self.check_unit(&material)?;
                if let Some(tag) = external {
                    self.register_external(&lot, &material, tag)?;
                }
                let qty = material.qty;
                self.lots.insert(
                    lot.clone(),
                    Lot {
                        id: lot,
                        material,
                        producer: None,
                        port: 0,
                        counts: Some(Count {
                            good: qty,
                            hold: 0,
                            scrap: 0,
                        }),
                        reserved: 0,
                        consumed: 0,
                        released: vec![],
                    },
                );
            }
            Command::Plan {
                context,
                id,
                ticket,
                code,
                revision,
                inputs,
                due,
                not_before,
            } => {
                let spec = self.spec(&code, revision)?;
                self.check_process_context(&code, revision, context.as_ref())?;
                self.add_operation(id, ticket, spec, revision, inputs, due, not_before)?;
                self.work.last_mut().unwrap().context = context;
            }
            Command::Revise {
                id,
                revision,
                inputs,
                due,
                not_before,
            } => {
                let i = self.position(&id)?;
                check(
                    self.unit_step(&id).is_none(),
                    "個体の分解・再組立は未着手の指示を取り消してから再登録してください",
                )?;
                check(
                    !self.tracking.wire_plans.contains_key(&id),
                    "線材指示は取り消してから再登録してください",
                )?;
                let mut w = self.work[i].clone();
                self.single(i)?;
                check(!self.locked(&w), "固定を解除してから変更してください")?;
                check(
                    w.start.is_none()
                        && due > 0
                        && due <= MAX_MINUTE
                        && not_before.unwrap_or(0) <= MAX_MINUTE,
                    "着手後の変更または納期が不正です",
                )?;
                check(w.frozen_condition.is_none() || revision==w.revision,
                    "発行時の条件を固定した指示です。別の工程版を使う場合は新しい指示を発行してください")?;
                if revision != w.revision {
                    check(
                        w.order
                            .as_ref()
                            .and_then(|id| self.catalog.orders.get(id))
                            .is_none_or(|o| {
                                o.context.is_none() && !self.control.managed_route(&o.route)
                            }),
                        "承認対象の経路は個別に版変更できません。新しい製造指示を登録してください",
                    )?;
                    self.check_process_context(&w.spec.code, revision, w.context.as_ref())?;
                }
                let spec = self.spec(&w.spec.code, revision)?;
                check(
                    spec.outputs == w.spec.outputs && spec.kind == w.spec.kind,
                    "出力または工程種別を変える場合は後工程から取消してください",
                )?;
                if w.spec.kind == Kind::Gather {
                    check(
                        spec.inputs == w.spec.inputs,
                        "集合の芯線構成は新しい作業で変更してください",
                    )?;
                }
                w.spec = spec;
                w.inputs = inputs;
                w.due = due;
                w.not_before = not_before.unwrap_or(w.not_before);
                w.revision = revision;
                if let Some(r) = &self.rules {
                    r.validate_resources(self, &w)?;
                }
                self.release(i, Some(&w));
                self.reserve(&w, i)?;
                self.work[i] = w;
                for later in &self.work[i + 1..] {
                    self.check_bundle(later)?;
                }
                if !self.runs.is_empty() {
                    self.projection()?;
                }
            }
            Command::Cancel { id } => {
                check(
                    !self.cutting.contains(&id),
                    "取り合わせは専用画面で未着手分をまとめて取り消してください",
                )?;
                let i = self.position(&id)?;
                self.single(i)?;
                let w = &self.work[i];
                check(
                    w.start.is_none() && w.outputs.iter().all(|key| self.lots[key].reserved == 0),
                    "着手済み、または後工程の予約がある作業は取り消せません",
                )?;
                check(!self.locked(w), "固定を解除してから取り消してください")?;
                self.release(i, None);
                if let Some(r) = self.rules.as_mut() {
                    r.overrides.retain(|o| o.id != id);
                }
                self.cancel_unit_step(&id)?;
                self.tracking.wire_plans.remove(&id);
                let w = self.work.remove(i);
                self.retired.insert(id);
                for key in w.outputs {
                    self.lots.remove(&key);
                }
            }
            Command::Start {
                offsets,
                serial,
                reason,
                id,
                at,
                assigned,
                method,
            } => {
                let i = self.position(&id)?;
                self.single(i)?;
                let w = &self.work[i];
                check(
                    w.start.is_none() && at < MAX_MINUTE,
                    "既に着手済みか、時刻が範囲外です",
                )?;
                if let Some(reason) = self.coordinate_errors().remove(&id) {
                    return Err(reason);
                }
                let method = method.as_deref().unwrap_or("base");
                let assignment = self.check_start(w, at, assigned, method)?;
                check(
                    matches!(method, "base" | "ga" | "sa" | "mix"),
                    "着手時の計算方式が不正です",
                )?;
                let before = if self.work.iter().any(|v| v.id != id && self.locked(v)) {
                    Some(self.schedule(method)?)
                } else {
                    None
                };
                let mut needed = BTreeMap::new();
                for (key, port) in w.inputs.iter().zip(&w.spec.inputs) {
                    *needed.entry(key.clone()).or_insert(0u64) += port.qty;
                }
                for (key, &qty) in &needed {
                    let l = &self.lots[key];
                    let good = l.counts.as_ref().ok_or("投入ロットが未完成です")?.good;
                    let later: u64 = l
                        .released
                        .iter()
                        .filter(|(t, _)| *t > at)
                        .map(|(_, n)| *n)
                        .sum();
                    check(
                        l.consumed + qty <= good - later,
                        "指定時刻には良品が未判定または不足しています",
                    )?;
                    check(
                        l.consumed + qty <= good && l.reserved <= good,
                        "良品不足です。予約または投入元を見直してください",
                    )?;
                    if let Some(source) = &l.producer {
                        check(
                            self.work[self.position(source)?]
                                .end
                                .is_some_and(|b| b <= at),
                            "前工程が完了する前には着手できません",
                        )?;
                    }
                }
                if self.tracking.wire_plans.contains_key(&id) {
                    check(at >= w.not_before, "線材指示の登録時点より前には戻せません")?;
                }
                let (from, until) = self.part_window(w);
                check(
                    at >= from && at < until,
                    "代替品の使用可能期間外です。部品と着手時刻を確認してください",
                )?;
                self.track_start(i, at, offsets, serial, reason)?;
                for (key, qty) in needed {
                    self.lots.get_mut(&key).unwrap().consumed += qty;
                }
                self.work[i].actual = Some(assignment);
                self.work[i].start = Some(at);
                if let Some(r) = self.rules.as_mut() {
                    r.overrides.retain(|o| o.id != id);
                }
                self.clock = self.clock.max(at);
                // Also protect upstream operations that must run before a pin.
                // The whole replay is discarded on error, including lot consumption.
                if let Some(before) = before {
                    let after = self.schedule(method)?;
                    for (old, new) in before.iter().zip(after) {
                        if old.locked && old.status == "pending" && new.status == "blocked" {
                            return Err(format!("着手により固定作業 {} が未割付になります。前工程と開始時刻を確認してください",old.id));
                        }
                    }
                }
            }
            Command::Forecast { id, eta } => {
                let i = self.position(&id)?;
                self.single(i)?;
                let w = &mut self.work[i];
                check(
                    w.start.is_some() && w.end.is_none() && eta > self.clock && eta <= MAX_MINUTE,
                    "進行中作業に実績時点より後の完了見込を指定してください",
                )?;
                w.eta = Some(eta);
            }
            Command::Finish { id, at, counts } => {
                let i = self.position(&id)?;
                self.single(i)?;
                let w = &self.work[i];
                check(
                    w.start.is_some_and(|a| at > a) && w.end.is_none() && at <= MAX_MINUTE,
                    "未着手・完了済み、または時刻の逆転です",
                )?;
                let counts = self.complete_retained(w, counts)?;
                check(counts.len() == w.outputs.len(), "出力ごとの数量が必要です")?;
                for (key, c) in w.outputs.iter().zip(counts) {
                    check(
                        !self.cutting.waste(key) || c.scrap == self.lots[key].material.qty,
                        "端面材・短尺廃材は全長を廃棄してください",
                    )?;
                    if self.tracking.lengths.contains_key(key) {
                        check([c.good,c.hold,c.scrap].iter().filter(|&&v|v>0).count()==1,"座標管理中の線材はロット全長を同じ判定にしてください。区間別の判定には先に切断します")?;
                    }
                    let lot = self.lots.get_mut(key).unwrap();
                    let total = c
                        .good
                        .checked_add(c.hold)
                        .and_then(|a| a.checked_add(c.scrap));
                    check(
                        total == Some(lot.material.qty),
                        "良品・保留・不良の合計と出力数量が一致しません",
                    )?;
                    lot.counts = Some(c);
                }
                self.work[i].end = Some(at);
                self.clock = self.clock.max(at);
            }
            Command::Disposition {
                lot,
                at,
                good,
                scrap,
                reason,
            } => {
                check(
                    at >= self.clock && at <= MAX_MINUTE && label(&reason),
                    "実績時点以降の判定時刻と判定理由が必要です",
                )?;
                let l = self
                    .lots
                    .get_mut(&lot)
                    .ok_or("判定するロットがありません")?;
                let counts = l.counts.as_mut().ok_or("未完成ロットは判定できません")?;
                let total = good.checked_add(scrap).ok_or("判定数量が範囲外です")?;
                check(
                    total > 0 && total <= counts.hold,
                    "判定数は保留数以下の正の整数です",
                )?;
                if self.tracking.lengths.contains_key(&lot) {
                    check(
                        good == counts.hold || scrap == counts.hold,
                        "座標管理中の保留線材は全長を同じ判定にしてください",
                    )?;
                }
                counts.hold -= total;
                counts.good += good;
                counts.scrap += scrap;
                if good > 0 {
                    l.released.push((at, good));
                }
                self.clock = at;
            }
            Command::Issue { method, snapshot } => {
                let mut rows = self.schedule(&method)?;
                check(
                    rows.iter().any(|r| r.status == "pending"),
                    "計画を確定できる未着手作業がありません",
                )?;
                check(
                    rows.iter().all(|r| r.status != "blocked"),
                    "未割付作業を解消してから確定してください",
                )?;
                check(self.forecasts_fit_calendars(&rows),"着手中の見込が非稼働時間に重なるか、作業予定が計画期間の範囲外です。停止予定や見込を確認してください")?;
                if let Some(record) = snapshot {
                    let expected = Snapshot {
                        version: if self.runs.is_empty() {
                            "workshop-11"
                        } else {
                            "workshop-12"
                        }
                        .into(),
                        slots: rows
                            .iter()
                            .filter(|r| r.status == "pending")
                            .map(|r| {
                                (
                                    r.id.clone(),
                                    r.a.unwrap(),
                                    r.b.unwrap(),
                                    r.assignment.clone(),
                                )
                            })
                            .collect(),
                    };
                    check(
                        expected == record,
                        "確定しようとした割付と再計算結果が異なります",
                    )?;
                }
                for (w, r) in self.work.iter_mut().zip(&rows) {
                    if w.start.is_none() {
                        w.baseline = Some([r.a.unwrap(), r.b.unwrap()]);
                        w.baseline_run = w.run.clone();
                        w.baseline_lane = Some(r.assignment.lane);
                        w.baseline_assignment = Some(r.assignment.clone());
                    }
                }
                // Keep the accepted view until a new command changes the inputs.
                // Repeated issues and reads must not solve against a moving baseline.
                for (w, r) in self.work.iter().zip(&mut rows) {
                    r.locked = self.locked(w);
                }
                self.issued = Some((method, rows));
                self.issues += 1;
            }
        }
        Ok(())
    }

    // Old journals may refer to retired people. An unassigned job (worker=None)
    // and an active assignment with a dangling ID have different semantics.
    fn missing_workers(&self) -> std::collections::BTreeSet<(String, String)> {
        let mut missing = std::collections::BTreeSet::new();
        for work in self
            .work
            .iter()
            .filter(|w| w.start.is_some() && w.end.is_none())
        {
            if let Some(actual) = &work.actual {
                for id in actual.assigned_workers() {
                    if !self.rules.as_ref().is_some_and(|r| r.has_worker(id)) {
                        missing.insert((work.id.clone(), id.clone()));
                    }
                }
            }
        }
        missing
    }

    fn forecasts_fit_calendars(&self, rows: &[ScheduleRow]) -> bool {
        if rows.iter().any(|r| {
            r.reason == capacity::HORIZON_ERROR
                || (matches!(r.status, "pending" | "running") && r.b.is_none_or(|b| b > MAX_MINUTE))
        }) {
            return false;
        }

        let Some(rules) = &self.rules else {
            return true;
        };
        if self.staffed() {
            return self.valid_staff_forecast(rows);
        }
        let off_duty = rules.calendars();
        let closed = self.calendar();
        rows.iter().filter(|r| r.status == "running").all(|r| {
            let end = r.b.unwrap();
            end <= MAX_MINUTE
                && !r
                    .assignment
                    .worker
                    .as_deref()
                    .and_then(|id| off_duty.get(id))
                    .is_some_and(|stops| stops.iter().any(|&[a, b]| a < end && b > self.clock))
                && !closed[r.assignment.lane]
                    .iter()
                    .any(|&[a, b]| a < end && b > self.clock)
        })
    }

    fn schedule(&self, method: &str) -> Result<Vec<ScheduleRow>> {
        check(
            matches!(method, "base" | "ga" | "sa" | "mix"),
            "計算方法が不正です",
        )?;
        if let Some((issued, rows)) = &self.issued {
            if issued == method {
                return Ok(rows.clone());
            }
        }
        if !self.projected && !self.runs.is_empty() {
            return self.schedule_runs(method);
        }
        let mut material_errors = if self.forecast.skip_coordinates {
            BTreeMap::new()
        } else {
            self.coordinate_errors()
        };
        material_errors.extend(self.forecast.blocked.clone());
        let shortages = self.supply_blocks();
        let mut bounded_parts = false;
        let mut result: Vec<ScheduleRow> = vec![];
        let mut available = vec![self.clock; self.catalog.machines.len()];
        let mut jobs = vec![];
        let mut choice = BTreeMap::new();
        let mut order = vec![];
        let mut positions = BTreeMap::new();
        for w in &self.work {
            if let (Some(a), None) = (w.start, w.end) {
                let actual = w.actual.as_ref().unwrap();
                available[actual.lane] = w
                    .eta
                    .unwrap_or(a + actual.duration(w.spec.minutes))
                    .max(self.clock + 1);
            }
        }
        // Work can only reserve lots produced by earlier rows, so this is topological.
        for (i, w) in self.work.iter().enumerate() {
            let mut row = ScheduleRow {
                id: w.id.clone(),
                status: "pending",
                a: w.start,
                b: w.end,
                reason: String::new(),
                assignment: w
                    .actual
                    .clone()
                    .unwrap_or_else(|| self.default_assignment(w)),
                locked: self.locked(w),
            };
            positions.insert(w.id.as_str(), i);
            if w.end.is_some() {
                row.status = "done";
            } else if w.start.is_some() {
                row.status = "running";
                row.b = Some(available[row.assignment.lane]);
            } else {
                let (from, until) = self.part_window(w);
                bounded_parts |= w.spec.kind == Kind::Assemble
                    && w.inputs
                        .iter()
                        .zip(&w.spec.inputs)
                        .any(|(k, p)| self.lots[k].material.item != p.item);
                let mut release = if self.rules.is_some() {
                    self.clock
                } else {
                    available[w.spec.lane]
                }
                .max(w.not_before)
                .max(from);
                let mut pred = BTreeSet::new();
                if let Some(reason) = material_errors.remove(&w.id) {
                    row.reason = reason;
                }
                for key in &w.inputs {
                    if !row.reason.is_empty() {
                        break;
                    }
                    let l = &self.lots[key];
                    if let Some(id) = key.strip_prefix('@') {
                        if let Some(reason) = shortages.get(key) {
                            row.reason = reason.clone();
                            break;
                        }
                        release = release.max(self.supply_time(id)?);
                    }
                    if l.counts.as_ref().is_some_and(|c| c.good < l.reserved) {
                        row.reason = format!("{key} の良品が予約数に不足");
                        break;
                    }
                    if let Some(source) = &l.producer {
                        let p = &result[positions[source.as_str()]];
                        match p.status {
                            "blocked" => {
                                row.reason = format!("前工程 {source} が未割付");
                                break;
                            }
                            "pending" => {
                                pred.insert(source.clone());
                            }
                            _ => release = release.max(p.b.unwrap()),
                        }
                    }
                }
                if row.reason.is_empty() && release >= until {
                    row.reason = if until == MAX_MINUTE {
                        capacity::HORIZON_ERROR
                    } else {
                        tracking::WINDOW_ERROR
                    }
                    .into();
                }
                if row.reason.is_empty() {
                    let id = w.id.clone();
                    let available_lanes = self.eligible(w);
                    choice.insert(
                        id.clone(),
                        *available_lanes
                            .first()
                            .ok_or("使用可能な設備がありません")?,
                    );
                    order.push(id.clone());
                    jobs.push(Job {
                        id: id.clone(),
                        _label: w.ticket.clone(),
                        group: row.assignment.family.clone(),
                        due: w.due,
                        rel: release,
                        pred: pred.into_iter().collect(),
                        ops: vec![Operation {
                            _name: w.spec.name.clone(),
                            min: w.spec.minutes,
                            resources: available_lanes,
                            key: format!("{id}.0"),
                        }],
                    });
                } else {
                    row.status = "blocked";
                }
            }
            if let (Some(a), Some(b)) = (row.a, row.b) {
                row.assignment.align_end(a, b);
            }
            result.push(row);
        }
        if !jobs.is_empty() {
            let request = Request {
                schema: "aps.demo.v1".to_owned(),
                mode: method.into(),
                seed: SEARCH_SEED,
                budget: SEARCH_BUDGET,
                protect_lateness: !self.staffed(),
                manual: None,
                model: Model {
                    mode: "production".into(),
                    jobs,
                    lanes: self
                        .catalog
                        .machines
                        .iter()
                        .map(|s| (s.name.clone(), String::new()))
                        .collect(),
                    start: Plan {
                        order,
                        choice,
                        delays: BTreeMap::new(),
                    },
                    fixed: String::new(),
                    setup: Setup {
                        initial: None,
                        defaults: vec![0; self.catalog.machines.len()],
                        changes: vec![],
                    },
                    stops: vec![],
                },
            };
            if bounded_parts || self.rules.is_some() || self.lots.keys().any(|k| k.starts_with('@'))
            {
                // Reject expired candidates inside each optimizer evaluation,
                // before they can consume machine, worker or fixture capacity.
                self.allocate(
                    &request,
                    self.rules.as_ref().unwrap_or(&Rules::default()),
                    &positions,
                    &mut result,
                )?;
                return Ok(result);
            }
            let basic = solve(&request)?;
            // After the last planned receipt becomes a real lot there may be
            // no explicit capacity rule left. Still enforce the time horizon.
            if basic.rows.iter().any(|r| r.b > MAX_MINUTE) {
                self.allocate(&request, &Rules::default(), &positions, &mut result)?;
                return Ok(result);
            }
            for r in basic.rows {
                let idx = positions[r.key.strip_suffix(".0").unwrap()];
                result[idx].a = Some(r.a);
                result[idx].b = Some(r.b);
            }
        }
        Ok(result)
    }
}

pub fn replay(input: Workshop) -> Result<Value> {
    check(
        input.schema == "aps.workshop.v1"
            && input.events.len() <= retention::EVENTS
            && input.recorded <= input.events.len(),
        "製造記録の形式または件数が不正です",
    )?;
    let mut state = State::default();
    let raw = include_str!("../examples/workshop.json");
    let seed: serde_json::Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let sections: &[&str] = match input.seed.as_str() {
        "demo" => &["masters", "orders", "actuals"],
        "ready" | "workforce" => &["masters", "orders"],
        "blank" | "line" | "service" | "cutting" | "cutcost" | "mrp" | "delivery" | "dispatch"
        | "staff" | "revisions" | "lifecycle" => &[],
        _ => return Err("初期データがありません".into()),
    };
    for section in sections {
        let commands: Vec<Command> =
            serde_json::from_value(seed[*section].clone()).map_err(|e| e.to_string())?;
        for cmd in commands {
            state.apply(cmd)?;
        }
    }
    if input.seed == "line" || input.seed == "service" {
        let example: Workshop = serde_json::from_str(include_str!("../examples/line.json"))
            .map_err(|e| e.to_string())?;
        for event in example.events {
            state.apply(event)?;
        }
    }
    if input.seed == "service" {
        let extra: Workshop = serde_json::from_str(include_str!("../examples/service.json"))
            .map_err(|e| e.to_string())?;
        for cmd in extra.events {
            state.apply(cmd)?;
        }
    }
    if matches!(input.seed.as_str(), "cutting" | "cutcost") {
        let example: Workshop =
            serde_json::from_str(include_str!("../examples/cutting-stock.json"))
                .map_err(|e| e.to_string())?;
        for cmd in example.events {
            state.apply(cmd)?;
        }
    }
    if input.seed == "cutcost" {
        let machines =
            serde_json::from_str(r#"{"machines":[{"code":"CUT02","name":"切断機 02"}]}"#)
                .map_err(|e| e.to_string())?;
        state.apply(Command::Import { batch: machines })?;
    }
    if input.seed == "mrp" {
        let example: Workshop = serde_json::from_str(include_str!("../examples/mrp.json"))
            .map_err(|e| e.to_string())?;
        for cmd in example.events {
            state.apply(cmd)?;
        }
    }
    if input.seed == "delivery" {
        let example: Workshop = serde_json::from_str(include_str!("../examples/delivery.json"))
            .map_err(|e| e.to_string())?;
        for cmd in example.events {
            state.apply(cmd)?;
        }
    }
    if matches!(input.seed.as_str(), "dispatch" | "staff") {
        let example: Workshop = serde_json::from_str(include_str!("../examples/dispatch.json"))
            .map_err(|e| e.to_string())?;
        for cmd in example.events {
            state.apply(cmd)?;
        }
    }
    if input.seed == "staff" {
        let example: Workshop = serde_json::from_str(include_str!("../examples/staff.json"))
            .map_err(|e| e.to_string())?;
        for cmd in example.events {
            state.apply(cmd)?;
        }
    }
    if input.seed == "lifecycle" {
        let example: Workshop = serde_json::from_str(include_str!("../examples/lifecycle.json"))
            .map_err(|e| e.to_string())?;
        for cmd in example.events {
            state.apply(cmd)?;
        }
    }
    if input.seed == "revisions" {
        let example: Workshop = serde_json::from_str(include_str!("../examples/revisions.json"))
            .map_err(|e| e.to_string())?;
        for cmd in example.events {
            state.apply(cmd)?;
        }
    }
    if input.seed == "workforce" {
        let example: Workshop = serde_json::from_str(include_str!("../examples/workforce.json"))
            .map_err(|e| e.to_string())?;
        for cmd in example.events {
            state.apply(cmd)?;
        }
    }
    let mut history = plan_history::History::default();
    let version = input.events.len();
    let change = input.events.iter().rposition(Command::changes_arrival);
    let mut previous = None;
    for (seq, event) in input.events.into_iter().enumerate() {
        if change == Some(seq) {
            previous = Some((state.clone(), seq, event.change_label()));
        }
        // A legacy orphan must not prevent completion or incremental repair.
        // New edits (including undo/redo) cannot introduce more orphans.
        let new = seq >= input.recorded;
        if new {
            state
                .check_crew_history(&event)
                .map_err(|e| format!("変更 {}　{e}", seq + 1))?;
        }
        let editing = new
            && matches!(
                event,
                Command::Rules { .. } | Command::UndoPlan { .. } | Command::RedoPlan { .. }
            );
        let before = editing.then(|| state.missing_workers());
        // Old imports could skip a reservation as a duplicate. Keep their
        // recorded effects readable, but reject the same input on a new write.
        if new {
            if let Command::Import { batch } = &event {
                batch
                    .check_receipt_lots()
                    .map_err(|e| format!("変更 {}　{e}", seq + 1))?;
            }
        }
        if new && matches!(event, Command::Issue { .. }) {
            if let Some((job, worker)) = state.missing_workers().first() {
                return Err(format!("変更 {}　着手中の作業 {job} の担当者 {worker} を再登録するか、完了実績を登録してください", seq + 1));
            }
        }
        let launch = match &event {
            Command::Start { id, .. } if new => Some((id.clone(), false)),
            Command::StartRun { id, .. } if new => Some((id.clone(), true)),
            _ => None,
        };
        history
            .apply(&mut state, seq + 1, event)
            .map_err(|e| format!("変更 {}　{e}", seq + 1))?;
        if let Some((id, run)) = launch {
            state
                .check_launch(&id, run)
                .map_err(|e| format!("変更 {}　{e}", seq + 1))?;
        }
        if let Some(before) = before {
            if let Some((job, worker)) = state.missing_workers().difference(&before).next() {
                return Err(format!("変更 {}　着手中の作業 {job} の担当者 {worker} は削除できません。完了後に変更してください", seq + 1));
            }
        }
    }
    check(
        [
            input.cut_preview.is_some(),
            input.preview.is_some(),
            input.mrp_preview.is_some(),
        ]
        .into_iter()
        .filter(|b| *b)
        .count()
            <= 1,
        "2種類の試算を同時に実行できません",
    )?;
    let cutting = input
        .cut_preview
        .map(|query| state.optimize_cuts(query, &input.method))
        .transpose()?;
    if let Some(batch) = &input.preview {
        batch.check_receipt_lots()?;
        state.issued = None;
    }
    let changes = input.preview.map(|batch| state.import(batch)).transpose()?;
    let schedule = state.schedule(&input.method)?;
    let mrp = state.material_requirements(&schedule, input.mrp_preview.as_ref(), None)?;
    let delivery = state.delivery_report(
        &schedule,
        &input.method,
        input.mrp_preview.as_ref(),
        &mrp,
        previous,
    )?;
    let mut missing_workers: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (job, worker) in state.missing_workers() {
        missing_workers.entry(job).or_default().push(worker);
    }
    let valid_forecasts = missing_workers.is_empty() && state.forecasts_fit_calendars(&schedule);
    let closed = state.calendar();
    let route_lanes: BTreeMap<_, _> = state
        .work
        .iter()
        .filter(|w| w.start.is_none() && w.run.is_none() && !state.cutting.contains(&w.id))
        .map(|w| (&w.id, state.route_lanes(w)))
        .collect();
    let worker_closed = state
        .rules
        .as_ref()
        .map(Rules::calendars)
        .unwrap_or_default();
    let plan_history = history.summary();
    let protect = version > input.recorded && !input.finishes_only;
    let capacity = state.history_capacity(&schedule, version, input.replay_bytes, protect)?;
    let calculation = retention::calculation(&state, &input.method);
    let workforce = state.staff_report(&schedule);
    let lanes: Vec<_> = state.catalog.machines.iter().map(|s| &s.name).collect();
    Ok(
        json!({"schema":"aps.workshop.v1","capacity":capacity,"calculation":calculation,"workforce":workforce,"cutting":cutting,"mrp":mrp,"delivery":delivery,"seed":input.seed,"revision":version,"state":state,"schedule":schedule,"lanes":lanes,"route_lanes":route_lanes,"plan_history":plan_history,"worker_closed":worker_closed,"closed":closed,"valid_forecasts":valid_forecasts,"missing_workers":missing_workers,"changes":changes,"method":input.method}),
    )
}
