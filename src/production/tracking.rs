//! Material coordinates and serialized assemblies are derived from accepted
//! commands. A reel advances only on Start. Coordinates are half-open mm ranges.
use super::*;

// A grid retains the phase of a length conversion through repeated cuts.
// Each boundary is rounded once, measured from the low coordinate end.
// Products fit u64 because port lengths are bounded by 1,000,000,000 mm.
#[derive(Debug, Clone, Copy, Serialize)]
struct Grid {
    stock: u64,
    length: u64,
    start: u64,
    size: u64,
}
impl Grid {
    fn boundary(&self, pos: u64) -> u64 {
        (pos * self.stock + self.length / 2) / self.length
    }
}
fn forward(reverse: &bool) -> bool {
    !reverse
}
#[derive(Debug, Clone, Serialize)]
pub(super) struct Strand {
    root: String,
    from: u64,
    to: u64,
    #[serde(skip_serializing_if = "forward")]
    reverse: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    grid: Option<Grid>,
}
impl Strand {
    fn length(&self) -> u64 {
        self.grid.map_or(self.to - self.from, |g| g.size)
    }
    fn adjust(&mut self, length: u64) {
        if self.length() != length {
            self.grid = Some(Grid {
                stock: self.to - self.from,
                length,
                start: 0,
                size: length,
            });
        }
    }
    pub(super) fn scaled(&self) -> bool {
        self.grid.is_some()
    }
    pub(super) fn slice(&self, from: u64, len: u64) -> Result<Self> {
        let size = self.length();
        check(from + len <= size, "投入範囲が元の線材を超えています")?;
        let low = if self.reverse {
            size - from - len
        } else {
            from
        };
        let mut sub = self.clone();
        if let Some(g) = self.grid {
            let a = g.start + low;
            let b = a + len;
            let base = g.boundary(g.start);
            sub.from = self.from + (g.boundary(a) - base);
            sub.to = self.from + (g.boundary(b) - base);
            check(
                sub.to > sub.from
                    && (low == 0 || sub.from > self.from)
                    && (low + len == size || sub.to < self.to),
                "補正後の区間を元巻で1mm以上に区別できません。切断位置や長さを変更してください",
            )?;
            sub.grid = Some(Grid {
                start: a,
                size: len,
                ..g
            });
        } else {
            sub.from += low;
            sub.to = sub.from + len;
        }
        Ok(sub)
    }
}
#[derive(Debug, Clone, Serialize)]
pub(super) struct Draw {
    lot: String,
    from: u64,
    to: u64,
    strands: Vec<Strand>,
}
fn default_priority() -> u64 {
    100
}
fn until_horizon() -> u64 {
    MAX_MINUTE
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Substitute {
    #[serde(default = "default_priority")]
    priority: u64,
    #[serde(default)]
    valid_from: u64,
    #[serde(default = "until_horizon")]
    valid_until: u64,
    port: usize,
    item: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UnitRule {
    code: String,
    revision: usize,
    minutes: u64,
    substitutes: Vec<Substitute>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Step {
    Build,
    Disassemble,
    Rebuild,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UnitOrder {
    // One-based removed ports. Absence means the original full teardown.
    remove: Option<Vec<usize>>,
    serial: String,
    action: Step,
    id: String,
    due: u64,
    inputs: Vec<String>,
    reason: String,
}
#[derive(Debug, Clone, Serialize)]
struct Event {
    work: String,
    action: Step,
    reason: String,
}
#[derive(Debug, Clone, Serialize)]
struct Part {
    source: String,
    use_no: u64,
    kept: bool,
    // Bind to this exact build, including after a later rebuild of the child.
    child_work: Option<String>,
    lot: String,
    identity: String,
    substitute: bool,
}
#[derive(Default, Clone, Serialize)]
pub(super) struct Tracking {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub wire_plans: BTreeMap<String, super::wire::WirePlan>,
    pub kept: BTreeMap<String, String>,
    external: BTreeMap<String, String>,
    origins: BTreeMap<String, String>,
    uses: BTreeMap<String, u64>,
    pub lengths: BTreeMap<String, Vec<Strand>>,
    draws: BTreeMap<String, Vec<Draw>>,
    pub losses: BTreeMap<String, Vec<Draw>>,
    rules: BTreeMap<String, UnitRule>,
    units: BTreeMap<String, Vec<Event>>,
    live: BTreeMap<String, String>,
    carriers: BTreeMap<String, String>,
    owner: BTreeMap<String, String>,
    parts: BTreeMap<String, Vec<Part>>,
    recovered: BTreeMap<String, String>,
}
impl Tracking {
    // Batch projection collapses several jobs into one. Always propagate
    // against each physical member's own input and output.
    pub(super) fn propagate_single(&mut self, w: &Work, source_qty: u64) {
        if w.inputs.len() != 1 || w.outputs.len() != 1 {
            return;
        }
        if matches!(w.spec.kind, Kind::Inspect | Kind::Process) {
            let k = &w.inputs[0];
            if source_qty == w.spec.inputs[0].qty {
                let source = self.origins.get(k).unwrap_or(k).clone();
                self.origins.insert(w.outputs[0].clone(), source);
                if let Some(external) = self.external.get(k).cloned() {
                    self.external.insert(w.outputs[0].clone(), external);
                }
                if let Some(identity) = self.recovered.get(k).cloned() {
                    self.recovered.insert(w.outputs[0].clone(), identity);
                }
            }
            if let Some(sn) = self.carriers.get(k).cloned() {
                self.live.insert(sn.clone(), w.outputs[0].clone());
                self.carriers.insert(w.outputs[0].clone(), sn);
            }
        }
    }
}
fn key(code: &str, revision: usize) -> String {
    format!("{code}/{revision}")
}
impl State {
    pub(super) fn check_bundle(&self, w: &Work) -> Result<()> {
        if w.spec.kind != Kind::Separate {
            return Ok(());
        }
        let mut input = &w.inputs[0];
        // Reservations enforce backward references, including after revisions.
        loop {
            let lot = &self.lots[input];
            let parent = lot.producer.as_ref().ok_or("解束には集合履歴が必要です")?;
            let src = &self.work[self.position(parent)?];
            match src.spec.kind {
                Kind::Gather => {
                    return check(
                        src.spec.inputs.len() == w.spec.outputs.len()
                            && src
                                .spec
                                .inputs
                                .iter()
                                .zip(&w.spec.outputs)
                                .all(|(a, b)| a.item == b.item && a.unit == b.unit),
                        "元の集合工程と芯線の順序・品目が一致しません",
                    );
                }
                Kind::Process | Kind::Inspect | Kind::Split => input = &src.inputs[0],
                Kind::Dismantle => {
                    let owner = self.tracking.owner.get(&src.id).ok_or("組付元が不明です")?;
                    input = &self.work[self.position(owner)?].inputs[lot.port];
                }
                _ => return Err("投入ロットを集合工程まで追跡できません".into()),
            }
        }
    }
    pub(super) fn register_coil(&mut self, lot: String, origin: u64) -> Result<()> {
        let l = self.lots.get(&lot).ok_or("受入ロットがありません")?;
        check(
            l.producer.is_none()
                && !lot.starts_with('@')
                && l.material.unit == "mm"
                && l.consumed == 0
                && origin <= 1_000_000_000
                && !self.tracking.lengths.contains_key(&lot),
            "未消費で未登録の受入線材と0〜10億mmの起点を指定してください",
        )?;
        let strand = Strand {
            root: lot.clone(),
            reverse: false,
            grid: None,
            from: origin,
            to: origin + l.material.qty,
        };
        self.tracking.lengths.insert(lot, vec![strand]);
        Ok(())
    }
    pub(super) fn define_unit_rule(&mut self, rule: UnitRule) -> Result<()> {
        let m = self.spec(&rule.code, rule.revision)?;
        let id = key(&rule.code, rule.revision);
        check(
            m.kind == Kind::Assemble
                && m.outputs[0].qty == 1
                && m.outputs[0].unit != "mm"
                && m.inputs.iter().all(|p| p.unit == "mm" || p.qty == 1)
                && (1..=720).contains(&rule.minutes)
                && rule.substitutes.len() <= 64,
            "個体管理は完成品1点、各部品1点または指定長の線材、分解1〜720分、代替候補64件までです",
        )?;
        check(
            !self.tracking.rules.contains_key(&id),
            "この工程版は設定済みです。変更時は工程マスタを改訂してください",
        )?;
        let mut seen = BTreeSet::new();
        for alt in &rule.substitutes {
            let port = alt
                .port
                .checked_sub(1)
                .and_then(|i| m.inputs.get(i))
                .ok_or("代替対象の部品位置が不正です")?;
            check(
                label(&alt.item)
                    && (1..=999).contains(&alt.priority)
                    && alt.valid_from < alt.valid_until
                    && alt.valid_until <= MAX_MINUTE
                    && port.item != alt.item
                    && seen.insert((alt.port, &alt.item))
                    && self
                        .lots
                        .values()
                        .any(|l| l.material.item == alt.item && l.material.unit == port.unit),
                "代替品の単位・重複・優先順（1〜999）・開始と終了の順序を確認してください",
            )?;
        }
        self.tracking.rules.insert(id, rule);
        Ok(())
    }
    pub(super) fn alternate(&self, w: &Work, k: usize, item: &str) -> bool {
        w.spec.kind == Kind::Assemble
            && self
                .tracking
                .rules
                .get(&key(&w.spec.code, w.revision))
                .is_some_and(|r| {
                    r.substitutes
                        .iter()
                        .any(|s| s.port == k + 1 && s.item == item)
                })
    }
    pub(super) fn unit_step(&self, id: &str) -> Option<&str> {
        self.tracking
            .units
            .iter()
            .find(|(_, log)| log.iter().any(|s| s.work == id))
            .map(|(s, _)| s.as_str())
    }
    pub(super) fn cancel_unit_step(&mut self, id: &str) -> Result<()> {
        if let Some(serial) = self.unit_step(id).map(str::to_owned) {
            let history = self.tracking.units.get_mut(&serial).unwrap();
            check(
                history.last().is_some_and(|e| e.work == id) && history.len() > 1,
                "取り消せるのは最後の未着手指示だけです",
            )?;
            history.pop();
            for k in &self.work[self.position(id)?].outputs {
                self.tracking.kept.remove(k);
            }
            self.tracking.owner.remove(id);
        }
        Ok(())
    }
    pub(super) fn unit_order(&mut self, order: UnitOrder) -> Result<()> {
        let UnitOrder {
            remove,
            serial,
            action,
            id,
            due,
            inputs,
            reason,
        } = order;
        check(label(&reason), "分解・再組立理由が必要です")?;
        let log = self.tracking.units.get(&serial).ok_or("個体がありません")?;
        let last = log.last().unwrap();
        let prev = &self.work[self.position(&last.work)?];
        check(prev.end.is_some(), "前の作業が完了していません")?;
        let limit = prev.end.unwrap().max(self.clock);
        let mut spec = self.spec(&prev.spec.code, prev.revision)?;
        let mut fixed = Vec::new();
        let actual = match action {
            Step::Disassemble => {
                check(
                    last.action != Step::Disassemble && inputs.is_empty(),
                    "組立済みの個体だけを分解できます",
                )?;
                let current = self
                    .tracking
                    .live
                    .get(&serial)
                    .ok_or("個体の現行ロットが不明です")?;
                let parent = &self.lots[current];
                check(
                    !self.tracking.kept.contains_key(current)
                        && parent.reserved == 0
                        && parent.counts.as_ref().is_some_and(|c| c.good == 1),
                    "分解対象は未引当で良品の完成品に限ります",
                )?;
                if let Some(ports) = remove {
                    let chosen: BTreeSet<_> = ports.iter().copied().collect();
                    check(
                        !ports.is_empty()
                            && chosen.len() == ports.len()
                            && ports.iter().all(|p| (1..=prev.inputs.len()).contains(p)),
                        "取り外す位置を1か所以上、重複なく指定してください",
                    )?;
                    for i in 1..=prev.inputs.len() {
                        if !chosen.contains(&i) {
                            fixed.push(format!("{id}-{i}"));
                        }
                    }
                }
                spec.kind = Kind::Dismantle;
                spec.minutes = self.tracking.rules[&key(&spec.code, prev.revision)].minutes;
                spec.name = format!(
                    "{}　{}",
                    if fixed.is_empty() {
                        "分解"
                    } else {
                        "部分分解"
                    },
                    spec.name
                );
                spec.outputs = spec
                    .inputs
                    .iter()
                    .zip(&prev.inputs)
                    .map(|(port, lot)| Port {
                        item: self.lots[lot].material.item.clone(),
                        ..port.clone()
                    })
                    .collect();
                spec.inputs = vec![parent.material.clone()];
                vec![parent.id.clone()]
            }
            Step::Rebuild => {
                check(
                    last.action == Step::Disassemble,
                    "分解完了後に再組立を指示してください",
                )?;
                check(remove.is_none(), "再組立時に分解対象は変更できません")?;
                for (i, k) in prev.outputs.iter().enumerate() {
                    if self.tracking.kept.contains_key(k) {
                        check(
                            inputs.get(i) == Some(k),
                            "残した部品の取付位置と個体は変更できません",
                        )?;
                    }
                }
                inputs
            }
            Step::Build => return Err("初回の個体番号は組立着手時に指定してください".into()),
        };
        let owner = prev.id.clone();
        let ticket = prev.ticket.clone();
        let revision = prev.revision;
        // The new event authorizes only this rebuild to draw the retained WIP.
        // Replaying a rejected command discards all of these changes.
        self.tracking.units.get_mut(&serial).unwrap().push(Event {
            work: id.clone(),
            action,
            reason,
        });
        self.add_operation(id.clone(), ticket, spec, revision, actual, due, Some(limit))?;
        if action == Step::Disassemble {
            self.tracking.owner.insert(id.clone(), owner);
        }
        for k in fixed {
            self.tracking.kept.insert(k, serial.clone());
        }
        Ok(())
    }

    // Propagate requirements upstream before allowing an irreversible draw.
    // Then propagate core counts downstream, including pending operations.
    pub(super) fn coordinate_errors(&self) -> BTreeMap<String, String> {
        let mut needed = BTreeSet::<&str>::new();
        let mut errors = BTreeMap::new();
        let serialized = |w: &Work| {
            w.spec.kind == Kind::Assemble
                && self
                    .tracking
                    .rules
                    .contains_key(&key(&w.spec.code, w.revision))
        };
        // A single tracked strand makes all other inputs of a gather
        // coordinate-sensitive, even after an intervening inspection.
        let mut tracked: BTreeSet<&str> =
            self.tracking.lengths.keys().map(String::as_str).collect();
        for w in self.work.iter().filter(|w| w.start.is_none()) {
            if w.spec.kind == Kind::Dismantle
                || w.inputs.iter().any(|k| tracked.contains(k.as_str()))
            {
                for k in &w.outputs {
                    if self.lots[k].material.unit == "mm" {
                        tracked.insert(k);
                    }
                }
            }
        }
        for w in self.work.iter().rev().filter(|w| w.start.is_none()) {
            if (w.spec.kind == Kind::Gather
                && w.inputs.iter().any(|k| tracked.contains(k.as_str())))
                || w.spec.wire.is_some()
                || w.spec.kerf > 0
                || serialized(w)
                || w.outputs.iter().any(|k| needed.contains(k.as_str()))
            {
                for k in &w.inputs {
                    if self.lots[k].material.unit == "mm" {
                        needed.insert(k);
                    }
                }
            }
        }
        let mut widths: BTreeMap<&str, usize> = self
            .tracking
            .lengths
            .iter()
            .map(|(k, v)| (k.as_str(), v.len()))
            .collect();
        for w in self.work.iter().filter(|w| w.start.is_none()) {
            let src: Vec<_> = w
                .inputs
                .iter()
                .filter(|k| self.lots[*k].material.unit == "mm")
                .collect();
            if w.spec.kind == Kind::Dismantle {
                if let Some(owner) = self
                    .tracking
                    .owner
                    .get(&w.id)
                    .and_then(|id| self.work.iter().find(|v| v.id == *id))
                {
                    for (k, original) in w.outputs.iter().zip(&owner.inputs) {
                        if let Some(n) = widths.get(original.as_str()).copied() {
                            widths.insert(k, n);
                        }
                    }
                }
                continue;
            }
            if src.is_empty() {
                continue;
            }
            let any = src.iter().any(|k| widths.contains_key(k.as_str()));
            let missing = src.iter().find(|k| {
                !widths.contains_key(k.as_str())
                    && (needed.contains(k.as_str()) || (any && w.spec.kind == Kind::Gather))
            });
            if let Some(k) = missing {
                errors.insert(
                    w.id.clone(),
                    format!(
                        "{} の元巻座標が未登録です。線材管理で登録するか投入元を変更してください",
                        k
                    ),
                );
                continue;
            }
            if !any {
                continue;
            }
            let n = match w.spec.kind {
                Kind::Gather => {
                    if src.iter().any(|k| widths.get(k.as_str()) != Some(&1)) {
                        errors.insert(w.id.clone(), "集合は単線どうしに限ります".into());
                        continue;
                    }
                    src.len()
                }
                Kind::Separate => 1,
                Kind::Process | Kind::Inspect | Kind::Split => widths[src[0].as_str()],
                _ => continue,
            };
            for k in &w.outputs {
                widths.insert(k, n);
            }
        }
        errors
    }

    pub(super) fn track_start(
        &mut self,
        i: usize,
        at: u64,
        offsets: BTreeMap<String, u64>,
        serial: Option<String>,
        reason: Option<String>,
    ) -> Result<()> {
        let w = &self.work[i];
        let t = &mut self.tracking;
        let mut drawn = vec![];
        let slice = |ss: &[Strand], from, len| {
            ss.iter()
                .map(|s| s.slice(from, len))
                .collect::<Result<Vec<_>>>()
        };
        for (lot, p) in w.inputs.iter().zip(&w.spec.inputs) {
            if let Some(ss) = t.lengths.get(lot) {
                let from = self.lots[lot].consumed;
                check(
                    offsets.get(lot) == Some(&from),
                    "線材の使用開始位置が一致しません。残長を確認してください",
                )?;
                check(
                    t.draws
                        .iter()
                        .filter(|(_, ds)| ds.iter().any(|d| &d.lot == lot))
                        .all(|(id, _)| {
                            self.work
                                .iter()
                                .any(|task| task.id == *id && task.start.is_some_and(|a| a <= at))
                        }),
                    "同じ巻材を直前の使用より前の時刻には戻せません",
                )?;
                drawn.push(Draw {
                    lot: lot.clone(),
                    from,
                    to: from + p.qty,
                    strands: slice(ss, from, p.qty)?,
                });
            }
        }
        check(drawn.len() == offsets.len(), "対象外の線材が含まれています")?;
        if w.spec.kerf > 0 {
            check(
                !drawn.is_empty(),
                "刃幅を使う切断には座標管理した線材が必要です",
            )?;
        }
        if !drawn.is_empty() {
            let first = &drawn[0];
            match w.spec.kind {
                Kind::Gather => {
                    check(
                        drawn.len() == w.inputs.len() && drawn.iter().all(|d| d.strands.len() == 1),
                        "集合には座標を登録した単線を全芯分指定してください",
                    )?;
                    t.lengths.insert(
                        w.outputs[0].clone(),
                        drawn
                            .iter()
                            .map(|d| {
                                let mut s = d.strands[0].clone();
                                s.adjust(w.spec.outputs[0].qty);
                                s
                            })
                            .collect(),
                    );
                }
                Kind::Separate => {
                    check(
                        first.strands.len() == w.outputs.len(),
                        "解束前後の芯数が一致しません",
                    )?;
                    for (output, s) in w.outputs.iter().zip(&first.strands) {
                        t.lengths.insert(output.clone(), vec![s.clone()]);
                    }
                }
                Kind::Process | Kind::Inspect => {
                    let mut ss = first.strands.clone();
                    for s in &mut ss {
                        if w.spec.wire == Some(WireMode::Reverse) {
                            s.reverse = !s.reverse;
                        }
                        s.adjust(w.spec.outputs[0].qty);
                    }
                    t.lengths.insert(w.outputs[0].clone(), ss);
                }
                Kind::Split => {
                    let mut pos = 0;
                    for (k, (out, p)) in w.outputs.iter().zip(&w.spec.outputs).enumerate() {
                        if k > 0 && w.spec.kerf > 0 {
                            let from = first.from + pos;
                            t.losses.entry(w.id.clone()).or_default().push(Draw {
                                lot: first.lot.clone(),
                                from,
                                to: from + w.spec.kerf,
                                strands: slice(&first.strands, pos, w.spec.kerf)?,
                            });
                            pos += w.spec.kerf;
                        }
                        t.lengths
                            .insert(out.clone(), slice(&first.strands, pos, p.qty)?);
                        pos += p.qty;
                    }
                }
                Kind::Assemble => {}
                _ => return Err("この工程は線材の座標管理に対応していません".into()),
            }
            t.draws.insert(w.id.clone(), drawn);
        }
        let linked = t
            .units
            .values()
            .any(|events| events.last().is_some_and(|s| s.work == w.id));
        let tracked =
            w.spec.kind == Kind::Assemble && t.rules.contains_key(&key(&w.spec.code, w.revision));
        if linked {
            check(at >= w.not_before, "分解・再組立の開始下限より前です")?;
        }
        if !tracked || linked {
            check(
                serial.is_none() && reason.is_none(),
                "この作業では個体番号や理由を上書きできません",
            )?;
        }
        if tracked {
            let mut parts = vec![];
            for (lot, p) in w.inputs.iter().zip(&w.spec.inputs) {
                let l = &self.lots[lot];
                let identity = if p.unit == "mm" {
                    check(
                        t.lengths.contains_key(lot),
                        "個体管理に使う線材は座標登録が必要です",
                    )?;
                    t.recovered
                        .get(lot)
                        .filter(|_| p.qty == l.material.qty)
                        .cloned()
                        .unwrap_or_else(|| {
                            format!("{}@{}..{}", lot, l.consumed, l.consumed + p.qty)
                        })
                } else if let Some(external) = t.external.get(lot) {
                    format!("EXT:{external}")
                } else if let Some(sn) = t.carriers.get(lot) {
                    format!("SN:{sn}")
                } else {
                    t.recovered
                        .get(lot)
                        .cloned()
                        .unwrap_or_else(|| format!("{}#{}", lot, l.consumed + 1))
                };
                let kept = t.kept.contains_key(lot);
                let uses = t.uses.entry(identity.clone()).or_default();
                if !kept {
                    *uses += 1;
                }
                let child_work = t
                    .carriers
                    .get(lot)
                    .and_then(|sn| t.units.get(sn))
                    .and_then(|history| {
                        history.iter().rev().find(|e| {
                            e.action != Step::Disassemble && t.parts.contains_key(&e.work)
                        })
                    })
                    .map(|e| e.work.clone());
                parts.push(Part {
                    source: t.origins.get(lot).unwrap_or(lot).clone(),
                    use_no: *uses,
                    kept,
                    child_work,
                    lot: lot.clone(),
                    identity,
                    substitute: p.item != l.material.item,
                });
            }
            if !linked {
                let serial = serial.ok_or("個体番号を入力してください")?;
                check(
                    ident(&serial) && !t.units.contains_key(&serial),
                    "個体番号が不正または使用済みです",
                )?;
                let reason = reason.unwrap_or_default();
                check(
                    label(&reason) || (reason.is_empty() && !parts.iter().any(|p| p.substitute)),
                    "代替品を使用する場合は理由を記録してください",
                )?;
                t.units.insert(
                    serial,
                    vec![Event {
                        work: w.id.clone(),
                        action: Step::Build,
                        reason,
                    }],
                );
            }
            let sn = t
                .units
                .iter()
                .find(|(_, log)| log.last().is_some_and(|ev| ev.work == w.id))
                .ok_or("個体履歴がありません")?
                .0
                .clone();
            t.live.insert(sn.clone(), w.outputs[0].clone());
            t.carriers.insert(w.outputs[0].clone(), sn);
            t.parts.insert(w.id.clone(), parts);
        }
        if matches!(w.spec.kind, Kind::Inspect | Kind::Process) {
            t.propagate_single(w, self.lots[&w.inputs[0]].material.qty);
        }
        if w.spec.kind == Kind::Dismantle {
            let sn = t
                .carriers
                .get(&w.inputs[0])
                .ok_or("個体の現行ロットがありません")?;
            check(
                t.live.remove(sn).as_ref() == Some(&w.inputs[0]),
                "個体の現行ロットと分解対象が一致しません",
            )?;
            let owner = t.owner.get(&w.id).ok_or("組付記録がありません")?;
            let parts = t.parts.get(owner).ok_or("構成部品の履歴がありません")?;
            for (lot, part) in w.outputs.iter().zip(parts) {
                if let Some(child) = t.carriers.get(&part.lot).cloned() {
                    t.live.insert(child.clone(), lot.clone());
                    t.carriers.insert(lot.clone(), child);
                }
                t.recovered.insert(lot.clone(), part.identity.clone());
                t.origins.insert(lot.clone(), part.source.clone());
                if let Some(external) = part.identity.strip_prefix("EXT:") {
                    t.external.insert(lot.clone(), external.into());
                }
                if let Some(d) = t
                    .draws
                    .get(owner)
                    .and_then(|ds| ds.iter().find(|d| d.lot == part.lot))
                {
                    t.lengths.insert(lot.clone(), d.strands.clone());
                }
            }
        }
        Ok(())
    }
}

impl State {
    pub(super) fn register_external(
        &mut self,
        lot: &str,
        material: &Port,
        tag: String,
    ) -> Result<()> {
        check(material.qty==1 && material.unit!="mm" && tag.len()<=64 && !tag.is_empty() &&
            tag.bytes().all(|c|c.is_ascii_alphanumeric()||b"-._/".contains(&c)),
            "外部シリアルは線材以外の受入1点に、半角英数字と - . _ / を64文字以内で指定してください")?;
        check(
            !self
                .tracking
                .external
                .values()
                .any(|s| s.eq_ignore_ascii_case(&tag)),
            "この外部シリアルは既に受入済みです",
        )?;
        self.tracking.external.insert(lot.into(), tag);
        Ok(())
    }

    // A retained position is an internal WIP edge, never pickable inventory.
    pub(super) fn check_retained(&self, lot: &str, w: &Work) -> Result<()> {
        if let Some(sn) = self.tracking.kept.get(lot) {
            let history = &self.tracking.units[sn];
            check(
                history
                    .last()
                    .is_some_and(|ev| ev.work == w.id && ev.action == Step::Rebuild)
                    && history
                        .iter()
                        .rev()
                        .nth(1)
                        .is_some_and(|ev| self.lots[lot].producer.as_ref() == Some(&ev.work)),
                "取付中の部品は同じ個体の再組立に限り使用できます",
            )?;
        }
        Ok(())
    }
    pub(super) fn complete_retained(&self, w: &Work, counts: Vec<Count>) -> Result<Vec<Count>> {
        if w.spec.kind != Kind::Dismantle {
            return Ok(counts);
        }
        let kept = &self.tracking.kept;
        check(
            counts.len() == w.outputs.iter().filter(|k| !kept.contains_key(*k)).count(),
            "取り外した位置だけを位置順に判定してください",
        )?;
        let mut it = counts.into_iter();
        Ok(w.outputs
            .iter()
            .enumerate()
            .map(|(i, k)| {
                if kept.contains_key(k) {
                    Count {
                        good: w.spec.outputs[i].qty,
                        hold: 0,
                        scrap: 0,
                    }
                } else {
                    it.next().unwrap()
                }
            })
            .collect())
    }
    pub(super) fn part_window(&self, w: &Work) -> (u64, u64) {
        let mut window = (0, MAX_MINUTE);
        if w.spec.kind != Kind::Assemble {
            return window;
        }
        if let Some(rule) = self.tracking.rules.get(&key(&w.spec.code, w.revision)) {
            for (i, k) in w.inputs.iter().enumerate() {
                if self.tracking.kept.contains_key(k) {
                    continue;
                }
                let item = &self.lots[k].material.item;
                if let Some(sub) = rule
                    .substitutes
                    .iter()
                    .find(|s| s.port == i + 1 && s.item == *item)
                {
                    window.0 = window.0.max(sub.valid_from);
                    window.1 = window.1.min(sub.valid_until);
                }
            }
        }
        window
    }
}

pub(super) const WINDOW_ERROR: &str =
    "代替品の使用可能期間外です。部品または日程を見直してください";
