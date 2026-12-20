//! Deterministic replay of manufacturing commands. Lots and work are connected
//! by input/output ports. Only accepted quantities are available to successors.
use super::*;
use serde_json::{json, Value};
mod catalog;
use catalog::{Batch, Catalog};

const MAX_MINUTE: u64 = 31 * 1440;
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
    #[serde(default)]
    preview: Option<Batch>,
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
    Process,
    Inspect,
    Dice,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Master {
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
    Import {
        batch: Batch,
    },
    Master {
        previous: usize,
        spec: Master,
    },
    Receive {
        lot: String,
        material: Port,
    },
    Plan {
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
        id: String,
        at: u64,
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
}
#[derive(Default, Serialize)]
struct State {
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
        let same = |a: &Port, b: &Port| a.unit == b.unit && a.qty == b.qty;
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
                    && o.iter().map(|p| p.qty).sum::<u64>() == i[0].qty
            }
            Kind::Assemble => i.len() >= 2 && o.len() == 1,
            Kind::Process | Kind::Inspect => i.len() == 1 && o.len() == 1 && same(&i[0], &o[0]),
            Kind::Dice => i.len() == 1 && i[0].unit == "枚" && o.len() == 1 && o[0].unit == "個",
        };
        check(
            valid,
            "工程種別と入出力数量が一致しません。集合・解束は等長、切断は数量保存です",
        )
    }
}
#[derive(Serialize)]
struct ScheduleRow {
    id: String,
    status: &'static str,
    a: Option<u64>,
    b: Option<u64>,
    reason: String,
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
    fn reserve(&mut self, w: &Work, index: usize) -> Result<()> {
        check(
            w.inputs.len() == w.spec.inputs.len(),
            "投入ロット数が不正です",
        )?;
        let mut ids = BTreeSet::new();
        for (key, port) in w.inputs.iter().zip(&w.spec.inputs) {
            check(
                ids.insert(key),
                "同じ投入ロットは一つの作業に一度だけ指定できます",
            )?;
            let l = self.lots.get(key).ok_or("投入ロットがありません")?;
            if let Some(producer) = &l.producer {
                check(
                    self.position(producer)? < index,
                    "循環参照のため登録できません。先行するロットを選んでください",
                )?;
            }
            check(
                l.material.item == port.item && l.material.unit == port.unit,
                "投入品目または単位が一致しません",
            )?;
            let possible = l.counts.as_ref().map(|c| c.good).unwrap_or(l.material.qty);
            check(
                l.reserved + port.qty <= possible,
                "投入ロットの有効残量が足りません",
            )?;
        }
        if w.spec.kind == Kind::Separate {
            let bundle = &self.lots[&w.inputs[0]];
            let origin = bundle
                .producer
                .as_ref()
                .ok_or("解束には集合履歴が必要です")?;
            let source = &self.work[self.position(origin)?];
            check(
                source.spec.kind == Kind::Gather
                    && source.spec.inputs == w.spec.outputs
                    && bundle.material == w.spec.inputs[0],
                "元の集合工程と芯線の順序・品目・長さが一致しません",
            )?;
        }
        for (key, port) in w.inputs.iter().zip(&w.spec.inputs) {
            self.lots.get_mut(key).unwrap().reserved += port.qty;
        }
        Ok(())
    }
    fn release(&mut self, index: usize) {
        let w = &self.work[index];
        for (key, p) in w.inputs.iter().zip(&w.spec.inputs) {
            self.lots.get_mut(key).unwrap().reserved -= p.qty;
        }
    }
    fn apply(&mut self, cmd: Command) -> Result<()> {
        // Errors discard the entire temporary replay state. No partially applied command is persisted.
        match cmd {
            Command::Import { batch } => {
                let change = self.import(batch)?;
                check(
                    !change.added.is_empty(),
                    "すべて登録済みです。重複する取込は保存しません",
                )?;
            }
            Command::Master { previous, spec } => {
                spec.validate(self.catalog.machines.len())?;
                for p in spec.inputs.iter().chain(&spec.outputs) {
                    self.check_unit(p)?;
                }
                let versions = self.masters.entry(spec.code.clone()).or_default();
                check(versions.len() == previous, "工程マスタが更新されています")?;
                check(versions.last() != Some(&spec), "変更内容がありません")?;
                versions.push(spec);
            }
            Command::Receive { lot, material } => {
                check(
                    ident(&lot) && valid_port(&material) && !self.lots.contains_key(&lot),
                    "受入ロットの重複、品目または数量の不正です",
                )?;
                self.check_unit(&material)?;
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
                id,
                ticket,
                code,
                revision,
                inputs,
                due,
                not_before,
            } => {
                check(
                    ident(&id) && id.len() <= 28 && ident(&ticket) && self.position(&id).is_err() && !self.retired.contains(&id),
                    "製番・作業IDに英大文字、数字、ハイフン等を指定し、作業IDの再使用を避けてください",
                )?;
                check(
                    self.work.len() < 160
                        && due > 0
                        && due <= MAX_MINUTE
                        && not_before.unwrap_or(0) <= MAX_MINUTE,
                    "作業数または納期が範囲外です",
                )?;
                let spec = self.spec(&code, revision)?;
                let outputs = (1..=spec.outputs.len())
                    .map(|k| format!("{id}-{k}"))
                    .collect::<Vec<_>>();
                check(
                    outputs.iter().all(|x| !self.lots.contains_key(x)),
                    "出力ロットIDが重複します",
                )?;
                let w = Work {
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
            }
            Command::Revise {
                id,
                revision,
                inputs,
                due,
                not_before,
            } => {
                let i = self.position(&id)?;
                let mut w = self.work[i].clone();
                check(
                    w.start.is_none()
                        && due > 0
                        && due <= MAX_MINUTE
                        && not_before.unwrap_or(0) <= MAX_MINUTE,
                    "着手後の変更または納期が不正です",
                )?;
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
                self.release(i);
                w.spec = spec;
                w.inputs = inputs;
                w.due = due;
                w.not_before = not_before.unwrap_or(w.not_before);
                w.revision = revision;
                self.reserve(&w, i)?;
                self.work[i] = w;
            }
            Command::Cancel { id } => {
                let i = self.position(&id)?;
                let w = &self.work[i];
                check(
                    w.start.is_none() && w.outputs.iter().all(|key| self.lots[key].reserved == 0),
                    "着手済み、または後工程の予約がある作業は取り消せません",
                )?;
                self.release(i);
                let w = self.work.remove(i);
                self.retired.insert(id);
                for key in w.outputs {
                    self.lots.remove(&key);
                }
            }
            Command::Start { id, at } => {
                let i = self.position(&id)?;
                let w = &self.work[i];
                check(
                    w.start.is_none() && at < MAX_MINUTE,
                    "既に着手済みか、時刻が範囲外です",
                )?;
                check(
                    self.work
                        .iter()
                        .filter(|v| v.spec.lane == w.spec.lane && v.start.is_some())
                        .all(|v| v.end.is_some_and(|e| e <= at)),
                    "同じ設備の作業が完了していないか、時刻が重複します",
                )?;
                for (key, port) in w.inputs.iter().zip(&w.spec.inputs) {
                    let l = &self.lots[key];
                    let good = l.counts.as_ref().ok_or("投入ロットが未完成です")?.good;
                    let later: u64 = l
                        .released
                        .iter()
                        .filter(|(t, _)| *t > at)
                        .map(|(_, n)| *n)
                        .sum();
                    check(
                        l.consumed + port.qty <= good - later,
                        "指定時刻には良品が未判定または不足しています",
                    )?;
                    check(
                        l.consumed + port.qty <= good && l.reserved <= good,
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
                for (key, port) in w.inputs.iter().zip(&w.spec.inputs) {
                    self.lots.get_mut(key).unwrap().consumed += port.qty;
                }
                self.work[i].start = Some(at);
                self.clock = self.clock.max(at);
            }
            Command::Forecast { id, eta } => {
                let i = self.position(&id)?;
                let w = &mut self.work[i];
                check(
                    w.start.is_some() && w.end.is_none() && eta > self.clock && eta <= MAX_MINUTE,
                    "進行中作業に実績時点より後の完了見込を指定してください",
                )?;
                w.eta = Some(eta);
            }
            Command::Finish { id, at, counts } => {
                let i = self.position(&id)?;
                let w = &self.work[i];
                check(
                    w.start.is_some_and(|a| at > a) && w.end.is_none() && at <= MAX_MINUTE,
                    "未着手・完了済み、または時刻の逆転です",
                )?;
                check(counts.len() == w.outputs.len(), "出力ごとの数量が必要です")?;
                for (key, c) in w.outputs.iter().zip(counts) {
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
                counts.hold -= total;
                counts.good += good;
                counts.scrap += scrap;
                if good > 0 {
                    l.released.push((at, good));
                }
                self.clock = at;
            }
            Command::Issue { method } => {
                let rows = self.schedule(&method)?;
                check(
                    rows.iter().any(|r| r.status == "pending"),
                    "計画を確定できる未着手作業がありません",
                )?;
                check(
                    rows.iter().all(|r| r.status != "blocked"),
                    "未割付作業を解消してから確定してください",
                )?;
                for (w, r) in self.work.iter_mut().zip(rows) {
                    if w.start.is_none() {
                        w.baseline = Some([r.a.unwrap(), r.b.unwrap()]);
                        w.baseline_lane = Some(w.spec.lane);
                    }
                }
                self.issues += 1;
            }
        }
        Ok(())
    }

    fn schedule(&self, method: &str) -> Result<Vec<ScheduleRow>> {
        check(
            matches!(method, "base" | "ga" | "sa" | "mix"),
            "計算方法が不正です",
        )?;
        let mut result: Vec<ScheduleRow> = vec![];
        let mut available = vec![self.clock; self.catalog.machines.len()];
        let mut jobs = vec![];
        let mut choice = BTreeMap::new();
        let mut order = vec![];
        let mut positions = BTreeMap::new();
        for w in &self.work {
            if let (Some(a), None) = (w.start, w.end) {
                available[w.spec.lane] = w.eta.unwrap_or(a + w.spec.minutes).max(self.clock + 1);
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
            };
            positions.insert(w.id.as_str(), i);
            if w.end.is_some() {
                row.status = "done";
            } else if w.start.is_some() {
                row.status = "running";
                row.b = Some(available[w.spec.lane]);
            } else {
                let mut release = available[w.spec.lane].max(w.not_before);
                let mut pred = BTreeSet::new();
                for key in &w.inputs {
                    let l = &self.lots[key];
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
                if row.reason.is_empty() {
                    let id = w.id.clone();
                    choice.insert(id.clone(), w.spec.lane);
                    order.push(id.clone());
                    jobs.push(Job {
                        id: id.clone(),
                        _label: w.ticket.clone(),
                        group: w.spec.code.clone(),
                        due: w.due,
                        rel: release,
                        pred: pred.into_iter().collect(),
                        ops: vec![Operation {
                            _name: w.spec.name.clone(),
                            min: w.spec.minutes,
                            resources: vec![w.spec.lane],
                            key: format!("{id}.0"),
                        }],
                    });
                } else {
                    row.status = "blocked";
                }
            }
            result.push(row);
        }
        if !jobs.is_empty() {
            let request = Request {
                schema: "aps.demo.v1".to_owned(),
                mode: method.into(),
                seed: 42,
                budget: 600,
                protect_lateness: true,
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
            for r in solve(&request)?.rows {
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
        input.schema == "aps.workshop.v1" && input.events.len() <= 1000,
        "製造記録の形式または件数が不正です",
    )?;
    let mut state = State::default();
    let raw = include_str!("../examples/workshop.json");
    let seed: serde_json::Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let sections: &[&str] = match input.seed.as_str() {
        "demo" => &["masters", "orders", "actuals"],
        "ready" => &["masters", "orders"],
        "blank" => &[],
        _ => return Err("初期データがありません".into()),
    };
    for section in sections {
        let commands: Vec<Command> =
            serde_json::from_value(seed[*section].clone()).map_err(|e| e.to_string())?;
        for cmd in commands {
            state.apply(cmd)?;
        }
    }
    let version = input.events.len();
    for (seq, event) in input.events.into_iter().enumerate() {
        state
            .apply(event)
            .map_err(|e| format!("変更 {}　{e}", seq + 1))?;
    }
    let changes = input.preview.map(|batch| state.import(batch)).transpose()?;
    let schedule = state.schedule(&input.method)?;
    let lanes: Vec<_> = state.catalog.machines.iter().map(|s| &s.name).collect();
    Ok(
        json!({"schema":"aps.workshop.v1","seed":input.seed,"revision":version,"state":state,"schedule":schedule,"lanes":lanes,"changes":changes,"method":input.method}),
    )
}
