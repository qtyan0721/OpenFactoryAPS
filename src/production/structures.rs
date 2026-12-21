//! Versioned engineering and manufacturing BOMs. Compile each occurrence of
//! a subassembly to a separate job in the existing finite-capacity route.
use super::*;
use catalog::{Route, Step};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Design {
    item: String,
    revision: usize,
    qty: u64,
    parts: Vec<Component>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Component {
    item: String,
    qty: u64,
    child: Option<usize>,
    #[serde(default = "full")]
    yield_bps: u64,
    #[serde(default)]
    alternatives: Vec<Alternative>,
}
fn full() -> u64 {
    10000
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Alternative {
    item: String,
    numerator: u64,
    denominator: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Build {
    code: String,
    revision: usize,
    name: String,
    product: String,
    design: usize,
    process: String,
    process_revision: usize,
    #[serde(default)]
    children: Vec<Link>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Link {
    input: usize,
    code: String,
    revision: usize,
}

fn count(v: u64) -> bool {
    (1..=1_000_000_000).contains(&v)
}
impl Component {
    fn gross(&self, n: u64, d: u64) -> Result<u64> {
        check(
            count(self.qty) && count(n) && count(d) && (1..=10000).contains(&self.yield_bps),
            "正味量・換算比は1～10億、歩留まりは1～10000で指定してください",
        )?;
        let amount =
            (self.qty as u128 * n as u128 * 10000).div_ceil(d as u128 * self.yield_bps as u128);
        check(amount <= 1_000_000_000, "丸め後の投入数が10億を超えます")?;
        Ok(amount as u64)
    }
}

fn version<'a, T>(book: &'a BTreeMap<String, Vec<T>>, code: &str, rev: usize) -> Result<&'a T> {
    book.get(code)
        .and_then(|v| rev.checked_sub(1).and_then(|i| v.get(i)))
        .ok_or_else(|| format!("{code} の第{rev}版がありません"))
}
fn append<T: Eq>(
    book: &mut BTreeMap<String, Vec<T>>,
    code: &str,
    rev: usize,
    value: T,
    key: &str,
) -> Result<bool> {
    check(
        ident(code) && rev > 0,
        &format!("{key} のコード・版を確認してください"),
    )?;
    let all = book.entry(code.to_string()).or_default();
    if let Some(prev) = all.get(rev - 1) {
        check(
            *prev == value,
            &format!("{key} は登録済みです。新しい版で登録してください"),
        )?;
        return Ok(false);
    }
    check(
        all.len() + 1 == rev,
        &format!("{key} は1から連番にしてください"),
    )?;
    all.push(value);
    Ok(true)
}
impl State {
    fn bom_item(&self, code: &str) -> Result<&catalog::Item> {
        self.catalog
            .items
            .get(code)
            .ok_or_else(|| format!("品目 {code} が未登録です"))
    }
    fn walk_design(
        &self,
        d: &Design,
        stack: &mut BTreeSet<String>,
        nodes: &mut usize,
    ) -> Result<()> {
        check(
            stack.insert(d.item.clone()),
            &format!("設計BOMが {} で循環しています", d.item),
        )?;
        *nodes += 1;
        check(
            stack.len() <= 12 && *nodes <= 64,
            "設計BOMは12階層・展開後64工程以内にしてください",
        )?;
        self.bom_item(&d.item)?;
        check(
            count(d.qty) && (1..=16).contains(&d.parts.len()),
            "完成数は1～10億、部品は1～16行で指定してください",
        )?;
        for (i, p) in d.parts.iter().enumerate() {
            let original = self.bom_item(&p.item)?;
            let need = p.gross(1, 1)?;
            check(
                !stack.contains(&p.item),
                &format!("投入{} {} で品目が循環しています", i + 1, p.item),
            )?;
            if let Some(child) = p.child {
                check(
                    p.alternatives.is_empty(),
                    "子BOMを指定した投入には代替品を指定できません",
                )?;
                let sub = version(&self.control.designs, &p.item, child)?;
                check(
                    sub.qty == need,
                    &format!(
                        "{} の子BOM完成数を親の投入数 {need} に合わせてください",
                        p.item
                    ),
                )?;
                self.walk_design(sub, stack, nodes)?;
            }
            check(p.alternatives.len() <= 16, "代替品は16候補以内です")?;
            let mut ids = BTreeSet::from([&p.item]);
            for a in &p.alternatives {
                let alt = self.bom_item(&a.item)?;
                check(
                    alt.unit == original.unit && ids.insert(&a.item) && !stack.contains(&a.item),
                    "代替品の単位違い・重複・循環があります",
                )?;
                p.gross(a.numerator, a.denominator)?;
            }
        }
        stack.remove(&d.item);
        Ok(())
    }
    fn compile_node(&self, b: &Build, steps: &mut Vec<Step>, n: &mut usize) -> Result<String> {
        let design = version(&self.control.designs, &b.product, b.design)?;
        let spec = self.spec(&b.process, b.process_revision)?;
        let out = self.bom_item(&b.product)?;
        check(
            spec.outputs.len() == 1
                && spec.outputs[0].item == out.name
                && spec.outputs[0].unit == out.unit
                && spec.outputs[0].qty == design.qty,
            "工程の完成品・数量・単位が設計BOMと一致しません",
        )?;
        check(
            spec.inputs.len() == design.parts.len()
                && b.children.len() == design.parts.iter().filter(|p| p.child.is_some()).count(),
            "工程の投入数または子BOM指定数が一致しません",
        )?;
        // A validated child link descends strictly along the checked design
        // tree. Repeated siblings are separate physical lots.
        *n += 1;
        let key = format!("P{n}");
        let mut sources = Vec::new();
        for (i, (p, actual)) in design.parts.iter().zip(&spec.inputs).enumerate() {
            let input = i + 1;
            let original = self.bom_item(&p.item)?;
            let need = if original.name == actual.item {
                p.gross(1, 1)?
            } else {
                let alt = p
                    .alternatives
                    .iter()
                    .find(|a| self.catalog.items[&a.item].name == actual.item)
                    .ok_or_else(|| {
                        format!(
                            "{} 投入{input} が設計品・代替候補のどちらにもありません",
                            b.code
                        )
                    })?;
                p.gross(alt.numerator, alt.denominator)?
            };
            check(
                need == actual.qty && actual.unit == original.unit,
                &format!(
                    "{} 投入{input} は換算・歩留まり補正後に {need} {} 必要です",
                    b.code, original.unit
                ),
            )?;
            if let Some(d) = p.child {
                let link = b
                    .children
                    .iter()
                    .find(|c| c.input == input)
                    .ok_or_else(|| format!("{} 投入{input} の子製造BOM版が未指定です", b.code))?;
                let child = version(&self.control.builds, &link.code, link.revision)?;
                check(
                    child.product == p.item && child.design == d,
                    &format!("{} 投入{input} で子の品目または設計版が異なります", b.code),
                )?;
                sources.push(format!("{}.1", self.compile_node(child, steps, n)?));
            } else {
                sources.push(format!("@R{key}_{input}"))
            }
        }
        steps.push(Step {
            key: key.clone(),
            code: b.process.clone(),
            revision: b.process_revision,
            sources,
        });
        Ok(key)
    }
    pub(super) fn install_structures(
        &mut self,
        mut designs: Vec<Design>,
        mut builds: Vec<Build>,
        delta: &mut control::Delta,
    ) -> Result<()> {
        check(designs.len() + builds.len() <= 512, "BOMが512件を超えます")?;
        designs.sort_by_key(|d| d.revision);
        builds.sort_by_key(|b| b.revision);
        let mut seen = BTreeSet::new();
        for d in &designs {
            let key = format!("設計BOM {} 第{}版", d.item, d.revision);
            check(seen.insert(key.clone()), &format!("{key} が重複しています"))?;
            let added = append(
                &mut self.control.designs,
                &d.item,
                d.revision,
                d.clone(),
                &key,
            )?;
            delta.note(key, added);
        }
        for d in &designs {
            self.walk_design(d, &mut BTreeSet::new(), &mut 0)
                .map_err(|e| format!("設計BOM {} 第{}版　{e}", d.item, d.revision))?;
        }
        let mut new = Vec::new();
        for b in builds {
            let key = format!("製造BOM {} 第{}版", b.code, b.revision);
            check(seen.insert(key.clone()), &format!("{key} が重複しています"))?;
            if !self.control.builds.contains_key(&b.code) {
                check(
                    !self.catalog.routes.contains_key(&b.code),
                    "既存経路と異なる製造BOMコードを使用してください",
                )?;
            }
            let added = append(
                &mut self.control.builds,
                &b.code,
                b.revision,
                b.clone(),
                &key,
            )?;
            delta.note(key.clone(), added);
            if added {
                new.push((key, b))
            }
        }
        for (key, b) in new {
            let mut steps = Vec::new();
            self.compile_node(&b, &mut steps, &mut 0)
                .map_err(|e| format!("{key}　{e}"))?;
            check(
                self.register_route(Route {
                    code: b.code,
                    revision: b.revision,
                    name: b.name,
                    steps,
                })?,
                "製造BOMの経路版が使用済みです",
            )?;
        }
        Ok(())
    }
}
