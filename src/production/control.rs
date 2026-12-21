//! Engineering change requests. Drafts never mutate the live catalog. Re-run
//! the entire change against the current state before publishing it.
use super::*;
use structures::{Build, Design};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Context {
    product: String,
    site: String,
    date: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Target {
    Process,
    Route,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Window {
    id: String,
    kind: Target,
    code: String,
    revision: usize,
    product: String,
    site: String,
    from: String,
    to: String,
}
#[derive(Debug, Clone, Serialize)]
struct Approved {
    #[serde(flatten)]
    spec: Window,
    request: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    shortened_by: Option<String>,
    retired: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Shorten {
    id: String,
    to: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Package {
    catalog: Option<Batch>,
    workers: Vec<capacity::Worker>,
    processes: Vec<capacity::Requirement>,
    designs: Vec<Design>,
    builds: Vec<Build>,
    windows: Vec<Window>,
    shorten: Vec<Shorten>,
    calendars: Vec<capacity::MachineCalendar>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    enable_labor: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Draft,
    Submitted,
    Approved,
    Returned,
}
#[derive(Debug, Clone, Serialize)]
struct Request {
    reason: String,
    package: Package,
    status: Phase,
    decision: Option<String>,
    changes: Delta,
}
#[derive(Default, Clone, Serialize, PartialEq, Debug)]
pub(super) struct Delta {
    pub(super) added: Vec<String>,
    pub(super) skipped: Vec<String>,
    pub(super) replaced: BTreeMap<String, Value>,
}
impl Delta {
    pub(super) fn note(&mut self, key: String, added: bool) {
        if added {
            self.added.push(key)
        } else {
            self.skipped.push(key)
        }
    }
}
#[derive(Default, Clone, Serialize)]
pub(super) struct Control {
    requests: BTreeMap<String, Request>,
    // Rebuilt on replay from successful approvals, never from drafts.
    #[serde(skip)]
    pub(super) protected: capacity::ManagedRows,
    windows: BTreeMap<String, Approved>,
    pub(super) designs: BTreeMap<String, Vec<Design>>,
    pub(super) builds: BTreeMap<String, Vec<Build>>,
}
fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || !b
            .iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
    {
        return false;
    }
    let y = s[..4].parse::<u32>().unwrap();
    let m = s[5..7].parse::<usize>().unwrap();
    let d = s[8..].parse::<usize>().unwrap();
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    y > 0
        && (1..=12).contains(&m)
        && (1..=[
            31,
            if leap { 29 } else { 28 },
            31,
            30,
            31,
            30,
            31,
            31,
            30,
            31,
            30,
            31,
        ][m - 1])
            .contains(&d)
}
impl Control {
    pub(super) fn empty(&self) -> bool {
        self.requests.is_empty()
    }
    pub(super) fn managed_route(&self, code: &str) -> bool {
        self.windows
            .values()
            .any(|a| a.spec.kind == Target::Route && a.spec.code == code)
    }
    fn validate(&self, kind: Target, code: &str, rev: usize, ctx: Option<&Context>) -> Result<()> {
        let mut managed = false;
        for a in self.windows.values() {
            let w = &a.spec;
            if w.kind != kind || w.code != code {
                continue;
            }
            managed = true;
            if let Some(c) = ctx {
                if a.retired.is_none()
                    && c.site == w.site
                    && c.product == w.product
                    && w.from <= c.date
                    && c.date <= w.to
                {
                    return check(
                        w.revision == rev,
                        &format!(
                            "{code} は {} に第{}版を使います。選択した版を確認してください",
                            c.date, w.revision
                        ),
                    );
                }
            }
        }
        check(!managed,&format!("{code} の承認済み適用期間がありません。製品・拠点・生産日と廃止状態を確認してください"))
    }
}
impl State {
    fn context_fields(&self, ctx: Option<&Context>) -> Result<()> {
        if let Some(c) = ctx {
            check(self.catalog.items.contains_key(&c.product)&&ident(&c.site)&&valid_date(&c.date),"製品は品目コード、拠点は英大文字・数字等、生産日は実在する日付 YYYY-MM-DD で指定してください")?;
        }
        Ok(())
    }
    pub(super) fn check_process_context(
        &self,
        code: &str,
        rev: usize,
        ctx: Option<&Context>,
    ) -> Result<()> {
        self.context_fields(ctx)?;
        self.control.validate(Target::Process, code, rev, ctx)
    }
    pub(super) fn check_route_context(
        &self,
        code: &str,
        rev: usize,
        ctx: Option<&Context>,
    ) -> Result<()> {
        self.context_fields(ctx)?;
        self.control.validate(Target::Route, code, rev, ctx)?;
        if let Some(def) = self
            .catalog
            .routes
            .get(code)
            .and_then(|all| rev.checked_sub(1).and_then(|i| all.get(i)))
        {
            if let Some(c) = ctx {
                check(
                    self.route_output(def, &c.product),
                    "選択した経路版から指定製品を生産できません",
                )?;
            }
            for s in &def.route.steps {
                self.control
                    .validate(Target::Process, &s.code, s.revision, ctx)?;
            }
        }
        Ok(())
    }
    fn route_output(&self, def: &catalog::Definition, product: &str) -> bool {
        let Some(item) = self.catalog.items.get(product) else {
            return false;
        };
        // A fully consumed internal port is not a deliverable.
        def.route.steps.iter().any(|step| {
            self.masters[&step.code][step.revision - 1]
                .outputs
                .iter()
                .enumerate()
                .any(|(i, p)| {
                    if p.item != item.name || p.unit != item.unit {
                        return false;
                    }
                    let src = format!("{}.{}", step.key, i + 1);
                    let used: u64 = def
                        .route
                        .steps
                        .iter()
                        .map(|s| {
                            s.sources
                                .iter()
                                .zip(&self.masters[&s.code][s.revision - 1].inputs)
                                .filter(|(k, _)| *k == &src)
                                .map(|(_, m)| m.qty)
                                .sum::<u64>()
                        })
                        .sum();
                    used < p.qty
                })
        })
    }
    fn publish_window(&mut self, request: &str, w: Window) -> Result<()> {
        check(
            ident(&w.id) && !self.control.windows.contains_key(&w.id),
            "適用番号が不正または登録済みです",
        )?;
        check(
            self.catalog.items.contains_key(&w.product) && ident(&w.site),
            "適用先の製品・拠点を確認してください",
        )?;
        check(
            valid_date(&w.from) && valid_date(&w.to) && w.from <= w.to,
            "開始日・終了日は実在する日付 YYYY-MM-DD で、開始日から順に指定してください",
        )?;
        match w.kind {
            Target::Process => {
                self.spec(&w.code, w.revision)?;
            }
            Target::Route => {
                let d = self
                    .catalog
                    .routes
                    .get(&w.code)
                    .and_then(|v| w.revision.checked_sub(1).and_then(|i| v.get(i)))
                    .ok_or("指定の経路版がありません")?;
                check(
                    self.route_output(d, &w.product),
                    "経路版の最終出力に指定製品がありません",
                )?;
            }
        }
        for existing in self
            .control
            .windows
            .values()
            .filter(|a| a.retired.is_none())
        {
            let p = &existing.spec;
            if p.kind == w.kind
                && (w.kind == Target::Route || p.code == w.code)
                && p.site == w.site
                && p.product == w.product
                && p.from <= w.to
                && w.from <= p.to
            {
                return Err(format!(
                    "適用期間が {}（{}〜{}）と重複しています。終了日も対象です",
                    p.id, p.from, p.to
                ));
            }
        }
        self.control.windows.insert(
            w.id.clone(),
            Approved {
                spec: w,
                request: request.into(),
                shortened_by: None,
                retired: None,
            },
        );
        Ok(())
    }
    pub(super) fn retire_window(&mut self, id: &str, reason: String) -> Result<()> {
        let entry = self
            .control
            .windows
            .get_mut(id)
            .ok_or("適用番号がありません")?;
        check(
            entry.retired.is_none() && label(&reason),
            "廃止済みまたは廃止理由が不正です",
        )?;
        entry.retired = Some(reason);
        self.check_forecasts()
    }
    fn apply_package(&mut self, id: &str, p: Package) -> Result<Delta> {
        let mut delta = Delta::default();
        if let Some(b) = p.catalog {
            let changes = self.import_masters(b)?;
            delta.added = changes.added;
            delta.skipped = changes.skipped;
        }
        if p.enable_labor
            || !p.processes.is_empty()
            || !p.workers.is_empty()
            || !p.calendars.is_empty()
        {
            let mut r = self.rules.clone().unwrap_or_default();
            r.review_staffing_mode(p.enable_labor, &p.workers, &p.processes, &mut delta)?;
            r.merge_master_rows(
                p.workers,
                p.processes,
                p.calendars,
                &self.catalog,
                &mut self.control.protected,
                &mut delta,
            )?;
            r.validate(self)?;
            self.rules = Some(r);
            self.validate_run_locks()?;
        }
        self.install_structures(p.designs, p.builds, &mut delta)?;
        // Close the old interval and open the new one in the SAME draft.
        // An intervening edit must invalidate the review even when it would fit.
        for cut in p.shorten {
            let key = format!("期間短縮 {}", cut.id);
            check(
                !delta.replaced.contains_key(&key),
                &format!("{key} が重複しています"),
            )?;
            let a = self
                .control
                .windows
                .get_mut(&cut.id)
                .ok_or_else(|| format!("{key} の適用番号がありません"))?;
            check(
                a.retired.is_none()
                    && valid_date(&cut.to)
                    && a.spec.from <= cut.to
                    && cut.to < a.spec.to,
                &format!("{key} は廃止前の期間内で、現在の終了日より前にしてください"),
            )?;
            delta.replaced.insert(key, json!(&*a));
            a.spec.to = cut.to;
            a.shortened_by = Some(id.to_owned());
        }
        for w in p.windows {
            delta.added.push(format!("適用 {}", w.id));
            let key = w.id.clone();
            self.publish_window(id, w)
                .map_err(|e| format!("適用 {key}　{e}"))?;
        }
        check(
            delta.added.len() + delta.replaced.len() > 0,
            "変更内容がありません。すべて登録済みです",
        )?;
        check(
            delta.added.len() + delta.replaced.len() + delta.skipped.len() <= 512,
            "1回の改訂は512件以内に分けてください",
        )?;
        self.check_forecasts()?;
        Ok(delta)
    }
    pub(super) fn stage_package(
        &mut self,
        id: String,
        reason: String,
        package: Package,
    ) -> Result<()> {
        check(
            ident(&id) && !self.control.requests.contains_key(&id),
            "改訂番号が不正または使用済みです。新しい番号を入力してください",
        )?;
        check(label(&reason), "変更理由を1～48文字で入力してください")?;
        let mut scratch = self.clone();
        let changes = scratch.apply_package(&id, package.clone())?;
        self.control.requests.insert(
            id,
            Request {
                reason,
                package,
                changes,
                status: Phase::Draft,
                decision: None,
            },
        );
        Ok(())
    }
    pub(super) fn submit_package(&mut self, id: &str) -> Result<()> {
        let r = self
            .control
            .requests
            .get_mut(id)
            .ok_or("改訂番号がありません")?;
        check(r.status == Phase::Draft, "下書きだけを申請できます")?;
        r.status = Phase::Submitted;
        Ok(())
    }
    pub(super) fn review_package(&mut self, id: &str, approve: bool, reason: String) -> Result<()> {
        let r = self
            .control
            .requests
            .get(id)
            .ok_or("改訂番号がありません")?;
        check(
            r.status == Phase::Submitted && label(&reason),
            "申請待ちの状態か、判定理由が未入力です。申請済みの改訂と理由を指定してください",
        )?;
        if approve {
            let original = r.changes.clone();
            let delta = self.apply_package(id, r.package.clone())?;
            check(
                delta == original,
                "下書きからマスタが変わりました。差し戻して再確認してください",
            )?;
        }
        let r = self.control.requests.get_mut(id).unwrap();
        r.status = if approve {
            Phase::Approved
        } else {
            Phase::Returned
        };
        r.decision = Some(reason);
        Ok(())
    }
}
