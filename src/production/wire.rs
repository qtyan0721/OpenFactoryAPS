//! A wire order takes exclusive ownership of the *remaining* length.
//! Normal lots, reservations, calendar, operations and dispositions still apply.
use super::tracking::{Draw, Strand};
use super::*;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum WireMode {
    Reverse,
    Scale,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Job {
    Reverse,
    Scale { length: u64 },
    Cut { begin: u64, length: u64, kerf: u64 },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WireOrder {
    id: String,
    ticket: String,
    code: String,
    lot: String,
    offset: u64,
    lane: usize,
    minutes: u64,
    due: u64,
    reason: String,
    job: Job,
}

#[derive(Clone, Debug, Serialize)]
pub(super) struct WirePlan {
    reason: String,
    pub(super) target: usize,
    outputs: Vec<Vec<Strand>>,
    losses: Vec<Draw>,
}

impl State {
    pub(super) fn wire_order(&mut self, order: WireOrder) -> Result<()> {
        let WireOrder {
            id,
            ticket,
            code,
            lot,
            offset,
            lane,
            minutes,
            due,
            reason,
            job,
        } = order;
        check(label(&reason), "加工の目的を48文字以内で指定してください")?;
        let l = self.lots.get(&lot).ok_or("線材がありません")?;
        let qty = l.material.qty;
        check(
            !self.cutting.assigned(&lot)
                && !self.tracking.kept.contains_key(&lot)
                && self.tracking.lengths.contains_key(&lot)
                && l.counts.as_ref().is_some_and(|c| c.good == qty)
                && l.reserved == l.consumed
                && l.consumed == offset
                && offset < qty,
            "未予約の完成良品を選び、現在の使用位置を確認してください",
        )?;
        let left = qty - offset;
        let part = |qty| Port {
            qty,
            ..l.material.clone()
        };
        let mut spec = Master {
            wire: None,
            kerf: 0,
            code: code.clone(),
            name: String::new(),
            kind: Kind::Process,
            lane,
            minutes,
            inputs: vec![part(left)],
            outputs: vec![],
        };
        let mut target = 1;
        match job {
            Job::Reverse => {
                spec.name = "逆巻き".into();
                spec.wire = Some(WireMode::Reverse);
                spec.outputs.push(part(left));
            }
            Job::Scale { length } => {
                check(length != left, "補正後の長さが変わっていません")?;
                spec.name = "長さ補正".into();
                spec.wire = Some(WireMode::Scale);
                spec.outputs.push(part(length));
            }
            Job::Cut {
                begin,
                length,
                kerf,
            } => {
                check(
                    begin < left && length > 0 && length <= left - begin && length < left,
                    "切出区間を残長の内側に設定し、少なくとも片側に残材を残してください",
                )?;
                spec.kind = Kind::Split;
                spec.name = "区間切出し".into();
                spec.kerf = kerf;
                let end = begin + length;
                if begin > 0 {
                    check(begin > kerf, "手前に刃幅と1mm以上の残材が必要です")?;
                    spec.outputs.push(part(begin - kerf));
                    target = 2;
                }
                spec.outputs.push(part(length));
                if end < left {
                    check(left - end > kerf, "奥に刃幅と1mm以上の残材が必要です")?;
                    spec.outputs.push(part(left - end - kerf));
                }
            }
        }

        self.register_wire(id, ticket, lot, offset, spec, due, reason, target, false)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn register_wire(
        &mut self,
        id: String,
        ticket: String,
        lot: String,
        offset: u64,
        spec: Master,
        due: u64,
        reason: String,
        target: usize,
        batch_only: bool,
    ) -> Result<()> {
        let code = spec.code.clone();
        // Never rewrite another product's master. Reuse identical versions.
        let revision = if batch_only {
            // These ports have mandatory scrap grades and ticket bindings.
            // Keep their recipe inside this work order, never in the reusable catalog.
            check(!self.masters.contains_key(&code),"取り合わせの工程コードが既存マスタと重複します。別の取り合わせ番号を指定してください")?;
            spec.validate(self.catalog.machines.len())?;
            for p in spec.inputs.iter().chain(&spec.outputs) {
                self.check_unit(p)?;
            }
            1
        } else if let Some(versions) = self.masters.get(&code) {
            versions
                .iter()
                .rposition(|m| *m == spec)
                .ok_or("工程コードは別条件で登録済みです。新しいコードを指定してください")?
                + 1
        } else {
            self.apply(Command::Master {
                copy_conditions_from: None,
                previous: 0,
                spec: spec.clone(),
            })?;
            1
        };
        self.add_operation(
            id.clone(),
            ticket,
            spec,
            revision,
            vec![lot.clone()],
            due,
            Some(self.clock),
        )?;

        // The interval preview uses the same implementation as actual start.
        // Only projections are retained. No material is consumed here.
        let i = self.work.len() - 1;
        let mut probe = self.clone();
        let offsets = BTreeMap::from([(lot, offset)]);
        probe.track_start(i, self.clock, offsets, None, None)?;
        let outputs = self.work[i]
            .outputs
            .iter()
            .map(|key| probe.tracking.lengths[key].clone())
            .collect();
        let losses = probe.tracking.losses.remove(&id).unwrap_or_default();
        self.tracking.wire_plans.insert(
            id,
            WirePlan {
                reason,
                target,
                outputs,
                losses,
            },
        );
        Ok(())
    }
}
