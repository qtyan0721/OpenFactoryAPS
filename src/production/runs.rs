//! One furnace cycle is one allocation, with an independent material path per wafer.
//! Project a run into a single scheduling operation without rewriting the journal
//! or replacing the producer on any physical lot in the authoritative state.
use super::*;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct FurnaceRecipe {
    code: String,
    name: String,
    process: String,
    master_revision: usize,
    pub lanes: Vec<usize>,
    capacity: usize,
    monitor_min: usize,
}
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Purpose {
    Product,
    Monitor,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Load {
    position: usize,
    work: String,
    wafer: String,
    purpose: Purpose,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Run {
    id: String,
    recipe: String,
    revision: usize,
    slots: Vec<Load>,
}
#[derive(Deserialize, Debug)]
#[serde(rename_all = "snake_case")]
enum Grade {
    Good,
    Hold,
    Scrap,
}
#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct ResultByWafer {
    wafer: String,
    grade: Grade,
}

impl State {
    pub(in crate::production) fn physical(&self, id: &str) -> bool {
        !self
            .runs
            .values()
            .any(|run| run.slots.iter().skip(1).any(|v| v.work == id))
    }

    pub(super) fn define_recipe(&mut self, previous: usize, spec: FurnaceRecipe) -> Result<()> {
        check(
            ident(&spec.code) && label(&spec.name),
            "レシピコードと名称を確認してください",
        )?;
        let master = self.spec(&spec.process, spec.master_revision)?;
        check(
            master.kind == Kind::Process
                && master.inputs[0].unit == "枚"
                && master.inputs[0].qty == 1,
            "ランにはウェハ1枚を加工して1枚を出力する加工工程を指定してください",
        )?;
        check(
            (1..=64).contains(&spec.capacity) && spec.monitor_min < spec.capacity,
            "搭載数は1〜64、監視用の必要数は搭載数未満にしてください",
        )?;
        let mut seen = BTreeSet::new();
        check(
            spec.lanes.contains(&master.lane)
                && spec
                    .lanes
                    .iter()
                    .all(|&m| m < self.catalog.machines.len() && seen.insert(m)),
            "許可設備に標準設備を含め、重複のない登録済み設備を指定してください",
        )?;
        let revisions = self.recipes.entry(spec.code.clone()).or_default();
        check(
            previous == revisions.len() && revisions.last() != Some(&spec),
            "レシピは更新済み、または変更がありません",
        )?;
        revisions.push(spec);
        Ok(())
    }
    pub(super) fn single(&self, i: usize) -> Result<()> {
        check(
            self.projected || self.work[i].run.is_none(),
            "ランに属する作業は個別に変更できません。炉ラン画面で操作してください",
        )
    }
    fn recipe(&self, run: &Run) -> Result<&FurnaceRecipe> {
        self.recipes
            .get(&run.recipe)
            .and_then(|versions| run.revision.checked_sub(1).and_then(|k| versions.get(k)))
            .ok_or_else(|| "指定版のレシピがありません".to_owned())
    }
    pub(super) fn run_recipe(&self, run: &Run) -> &FurnaceRecipe {
        self.recipe(run)
            .expect("validated immutable recipe revision")
    }
    fn members(&self, run: &Run) -> Result<Vec<usize>> {
        run.slots.iter().map(|s| self.position(&s.work)).collect()
    }
    fn source_slot(&self, lot: &Lot) -> Option<&Load> {
        let producer = lot.producer.as_deref()?;
        self.runs
            .values()
            .flat_map(|r| &r.slots)
            .find(|s| s.work == producer)
    }
    pub(super) fn monitor_lot(&self, lot: &Lot) -> bool {
        self.source_slot(lot)
            .is_some_and(|s| s.purpose == Purpose::Monitor)
    }
    pub(super) fn validate_run_locks(&self) -> Result<()> {
        for w in &self.work {
            if w.start.is_some() {
                continue;
            }
            if let Some(id) = &w.run {
                if let Some(r) = &self.rules {
                    r.validate_family(w, &self.runs[id].recipe)?;
                }
            }
            check(
                !self.locked(w) || w.baseline_run == w.run,
                "ラン構成が確定時と異なります。新しい基準計画を確定してから固定してください",
            )?;
        }
        Ok(())
    }
    pub(super) fn load_run(&mut self, mut run: Run) -> Result<()> {
        check(
            ident(&run.id)
                && !self.runs.contains_key(&run.id)
                && !self.retired_runs.contains(&run.id),
            "ランIDが不正または使用済みです",
        )?;
        let recipe = self.recipe(&run)?;
        check(
            !run.slots.is_empty() && run.slots.len() <= recipe.capacity,
            "レシピの搭載数を超えているか、作業がありません",
        )?;
        let monitors = run
            .slots
            .iter()
            .filter(|s| s.purpose == Purpose::Monitor)
            .count();
        check(
            monitors >= recipe.monitor_min && monitors < run.slots.len(),
            "必要な監視用ウェハと製品ウェハを搭載してください",
        )?;
        run.slots.sort_by_key(|s| s.position);
        let (mut positions, mut ids, mut wafers) =
            (BTreeSet::new(), BTreeSet::new(), BTreeSet::new());
        let indices = self.members(&run)?;
        for (s, &i) in run.slots.iter().zip(&indices) {
            let w = &self.work[i];
            check(
                (1..=recipe.capacity).contains(&s.position) && positions.insert(s.position),
                "搭載位置が範囲外または重複しています",
            )?;
            check(
                ident(&s.wafer) && wafers.insert(&s.wafer),
                "ウェハIDが不正または重複しています",
            )?;
            check(
                ids.insert(i) && w.start.is_none() && w.run.is_none() && !self.locked(w),
                "未着手・未固定で他のランに属さない作業を一度ずつ指定してください",
            )?;
            check(
                w.spec.code == recipe.process && w.revision == recipe.master_revision,
                "工程または工程版がレシピと異なります",
            )?;
            if let Some(r) = &self.rules {
                r.validate_family(w, &run.recipe)?;
            }
            // A downstream run could have been booked while this producer
            // was an ordinary operation, before its wafer identity was known.
            check(
                !self.work.iter().any(|next| {
                    next.run.is_some() && next.inputs.contains(&w.outputs[0])
                }),
                "出力先に編成済みのランがあります。後続ランを解除し、先行ランの良品判定後に再編成してください",
            )?;
            if s.purpose == Purpose::Monitor {
                check(
                    self.lots[&w.outputs[0]].reserved == 0,
                    "後工程の予約がある作業は監視用にできません",
                )?;
            }
            let source = &self.lots[&w.inputs[0]];
            if let Some(prev) = self.source_slot(source) {
                check(
                    source.counts.as_ref().is_some_and(|c| c.good == 1)
                        && prev.wafer == s.wafer
                        && prev.purpose == s.purpose,
                    "再投入は直前のランで良品判定した同じウェハID・用途の出力に限ります",
                )?;
            } else {
                check(
                    !self
                        .runs
                        .values()
                        .flat_map(|r| &r.slots)
                        .any(|o| o.wafer == s.wafer),
                    "別の投入元に同じウェハIDを使用できません",
                )?;
            }
        }
        self.rules.get_or_insert_with(Rules::default);
        for i in indices {
            self.work[i].run = Some(run.id.clone());
        }
        self.runs.insert(run.id.clone(), run);
        self.projection()?;
        Ok(())
    }
    pub(super) fn unload_run(&mut self, id: &str) -> Result<()> {
        let run = self.runs.get(id).ok_or("ランがありません")?;
        let indices = self.members(run)?;
        check(
            indices
                .iter()
                .all(|&i| self.work[i].start.is_none() && !self.locked(&self.work[i])),
            "着手済み・固定中のランは解除できません",
        )?;
        for i in indices {
            self.work[i].run = None;
        }
        self.runs.remove(id);
        self.retired_runs.insert(id.to_owned());
        Ok(())
    }
    // A member may have parents registered after another member's children.
    // Rebuild a stable topological order after contraction and reject cycles.
    pub(super) fn projection(&self) -> Result<State> {
        let mut p = self.clone();
        p.projected = true;
        p.issued = None;
        let mut omitted = BTreeSet::new();
        for run in self.runs.values() {
            let indices = self.members(run)?;
            let members: Vec<_> = indices.iter().map(|&i| &self.work[i]).collect();
            let head = &mut p.work[indices[0]];
            head.member_targets = members.iter().map(|w| self.labor_due(w)).collect();
            head.member_due = members.iter().map(|w| w.due).collect();
            head.due = *head.member_due.iter().min().unwrap();
            head.not_before = members.iter().map(|w| w.not_before).max().unwrap();
            if head.start.is_none() {
                let rules = p.rules.as_mut().unwrap();
                check(rules.same_run_conditions(&members), "同じ炉ランの発行時条件と現在の工程条件が異なります。ランを解除して同じ条件で編成してください")?;
                rules.merge_members(&members, &run.recipe);
            }
            for &i in &indices[1..] {
                let w = &self.work[i];
                head.inputs.extend_from_slice(&w.inputs);
                head.outputs.extend_from_slice(&w.outputs);
                head.spec.inputs.extend_from_slice(&w.spec.inputs);
                head.spec.outputs.extend_from_slice(&w.spec.outputs);
                p.lots.get_mut(&w.outputs[0]).unwrap().producer = Some(head.id.clone());
                omitted.insert(w.id.as_str());
            }
        }
        let mut remaining: Vec<_> = std::mem::take(&mut p.work)
            .into_iter()
            .filter(|w| !omitted.contains(w.id.as_str()))
            .collect();
        let mut available = BTreeSet::new();
        while !remaining.is_empty() {
            let ready = |w: &Work| {
                w.inputs.iter().all(|key| {
                    p.lots[key]
                        .producer
                        .as_ref()
                        .is_none_or(|producer| available.contains(producer))
                })
            };
            let index = remaining.iter().position(ready).ok_or(
                "ラン内またはラン間に工程の循環があります。同時に処理できない作業を外してください",
            )?;
            let next = remaining.remove(index);
            available.insert(next.id.clone());
            p.work.push(next);
        }
        Ok(p)
    }
    pub(super) fn schedule_runs(&self, method: &str) -> Result<Vec<ScheduleRow>> {
        let p = self.projection()?;
        let plan: BTreeMap<_, _> = p
            .schedule(method)?
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect();
        // The public schedule is in the original work order for clients and
        // for snapshots. Each wafer retains its own deadline and output lot.
        self.work
            .iter()
            .map(|w| {
                let head = w
                    .run
                    .as_ref()
                    .map(|id| &self.runs[id].slots[0].work)
                    .unwrap_or(&w.id);
                let mut row = plan
                    .get(head)
                    .ok_or("ランの日程を作業に戻せません")?
                    .clone();
                row.id = w.id.clone();
                Ok(row)
            })
            .collect()
    }
    fn run_info(&self, id: &str) -> Result<(String, Vec<usize>)> {
        let run = self.runs.get(id).ok_or("ランがありません")?;
        Ok((run.slots[0].work.clone(), self.members(run)?))
    }
    pub(super) fn start_run(
        &mut self,
        id: &str,
        at: u64,
        assigned: Assignment,
        method: String,
    ) -> Result<()> {
        let (leader, indices) = self.run_info(id)?;
        let mut p = self.projection()?;
        let planned = p
            .schedule(&method)?
            .into_iter()
            .find(|r| r.id == leader)
            .ok_or("ランの予定がありません")?;
        check(
            planned.status == "pending" && planned.assignment == assigned,
            "未割付、着手済み、または表示中のランと異なる割付です",
        )?;
        p.apply(Command::Start {
            offsets: BTreeMap::new(),
            serial: None,
            reason: None,
            id: leader,
            at,
            assigned: Some(assigned.clone()),
            method: Some(method),
        })?;
        for i in indices {
            let w = &mut self.work[i];
            let key = &w.inputs[0];
            self.tracking
                .propagate_single(w, self.lots[key].material.qty);
            self.lots.get_mut(key).unwrap().consumed = p.lots[key].consumed;
            w.actual = Some(assigned.clone());
            w.start = Some(at);
            self.rules
                .as_mut()
                .unwrap()
                .overrides
                .retain(|o| o.id != w.id);
        }
        self.clock = p.clock;
        Ok(())
    }
    pub(super) fn forecast_run(&mut self, id: &str, eta: u64) -> Result<()> {
        let (leader, indices) = self.run_info(id)?;
        self.projection()?
            .apply(Command::Forecast { id: leader, eta })?;
        for i in indices {
            self.work[i].eta = Some(eta);
        }
        Ok(())
    }
    pub(super) fn finish_run(
        &mut self,
        id: &str,
        at: u64,
        results: Vec<ResultByWafer>,
    ) -> Result<()> {
        let (leader, indices) = self.run_info(id)?;
        let run = &self.runs[id];
        check(
            results.len() == indices.len(),
            "全ウェハに1件ずつ判定が必要です",
        )?;
        let mut grades: BTreeMap<_, _> = results.into_iter().map(|r| (r.wafer, r.grade)).collect();
        let mut counts = Vec::new();
        for slot in &run.slots {
            let grade = grades
                .remove(&slot.wafer)
                .ok_or("ウェハIDが重複、またはランと一致しません")?;
            counts.push(Count {
                good: u64::from(matches!(grade, Grade::Good)),
                hold: u64::from(matches!(grade, Grade::Hold)),
                scrap: u64::from(matches!(grade, Grade::Scrap)),
            });
        }
        let mut p = self.projection()?;
        p.apply(Command::Finish {
            id: leader,
            at,
            counts,
        })?;
        for i in indices {
            let w = &mut self.work[i];
            let key = &w.outputs[0];
            self.lots.get_mut(key).unwrap().counts = p.lots[key].counts.clone();
            w.end = Some(at);
        }
        self.clock = p.clock;
        Ok(())
    }
}

impl Run {
    pub(super) fn completion_sample(&self) -> Value {
        let results: Vec<_> = self
            .slots
            .iter()
            .map(|s| json!({"wafer":s.wafer,"grade":"scrap"}))
            .collect();
        json!({"type":"finish_run","id":self.id,"at":MAX_MINUTE,"results":results})
    }
}
