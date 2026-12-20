//! A small inspectable scheduler. Integer minutes start at the shift origin.
//! Resource order is serial, with no insertion into idle gaps. A priority
//! permutation is decoded into a schedule only after all parents are placed.
#![forbid(unsafe_code)]
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
pub mod production;
mod search;
type Result<T> = std::result::Result<T, String>;
pub type Score = [u64; 5];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    schema: String,
    model: Model,
    mode: String,
    seed: u32,
    budget: usize,
    #[serde(default)]
    protect_lateness: bool,
    manual: Option<Plan>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Model {
    mode: String,
    jobs: Vec<Job>,
    lanes: Vec<(String, String)>,
    start: Plan,
    fixed: String,
    setup: Setup,
    #[serde(default)]
    stops: Vec<Stop>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stop {
    m: usize,
    start: u64,
    end: u64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Job {
    id: String,
    #[serde(rename = "label")]
    _label: String,
    group: String,
    due: u64,
    rel: u64,
    pred: Vec<String>,
    ops: Vec<Operation>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Operation {
    #[serde(rename = "name")]
    _name: String,
    min: u64,
    resources: Vec<usize>,
    key: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Setup {
    initial: Option<String>,
    defaults: Vec<u64>,
    changes: Vec<Change>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    m: usize,
    from: String,
    to: String,
    minutes: u64,
}
#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub order: Vec<String>,
    pub choice: BTreeMap<String, usize>,
    pub delays: BTreeMap<String, u64>,
}
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Row {
    pub key: String,
    pub m: usize,
    pub a: u64,
    pub s: u64,
    pub b: u64,
}
#[derive(Serialize, Debug)]
pub struct Solution {
    pub schema: String,
    pub mode: String,
    pub seed: u32,
    pub count: usize,
    pub winning: usize,
    pub protect_lateness: bool,
    pub baseline: Score,
    pub score: Score,
    pub x: Plan,
    pub rows: Vec<Row>,
}
#[derive(Clone)]
struct Candidate {
    order: Vec<usize>,
    machines: Vec<usize>,
}
#[derive(Clone, Copy, Default)]
struct Slot {
    m: usize,
    a: u64,
    s: u64,
    b: u64,
}
struct Problem<'a> {
    d: &'a Model,
    indices: BTreeMap<&'a str, usize>,
    pred: Vec<Vec<usize>>,
    pos: Vec<usize>,
    steps: usize,
    alts: Vec<usize>,
    fixed: Option<usize>,
    stops: Vec<Vec<(u64, u64)>>,
}
fn check(ok: bool, msg: &str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(msg.to_owned())
    }
}

impl<'a> Problem<'a> {
    fn new(d: &'a Model) -> Result<Self> {
        let n = d.jobs.len();
        let m = d.lanes.len();
        check(
            (1..=512).contains(&n) && (1..=256).contains(&m),
            "expected 1..512 jobs and 1..256 lanes",
        )?;
        check(
            !d.mode.is_empty()
                && d.setup.defaults.len() == m
                && d.setup.defaults.iter().all(|&s| s <= 10080),
            "invalid setup defaults",
        )?;
        let mut defined = BTreeSet::new();
        for c in &d.setup.changes {
            check(
                c.m < m
                    && c.minutes <= 10080
                    && c.from != c.to
                    && defined.insert((c.m, &c.from, &c.to)),
                "invalid or duplicate setup pair",
            )?;
        }
        let mut indices = BTreeMap::new();
        let mut pos = vec![];
        let mut steps = 0;
        let mut alts = vec![];
        for (i, j) in d.jobs.iter().enumerate() {
            check(
                !j.id.is_empty()
                    && !j.group.is_empty()
                    && indices.insert(j.id.as_str(), i).is_none(),
                "missing or duplicate job id",
            )?;
            check(
                !j.ops.is_empty() && j.rel <= 525600 && j.due <= 525600,
                "missing route or horizon out of bounds",
            )?;
            pos.push(steps);
            steps += j.ops.len();
            check(steps <= 4096, "too many steps")?;
            for (k, o) in j.ops.iter().enumerate() {
                check(
                    o.key == format!("{}.{}", j.id, k) && (1..=10080).contains(&o.min),
                    "bad operation key or duration",
                )?;
                check(
                    !o.resources.is_empty()
                        && o.resources.iter().all(|&v| v < m)
                        && o.resources.iter().collect::<BTreeSet<_>>().len() == o.resources.len(),
                    "invalid resource list",
                )?;
                if o.resources.len() > 1 {
                    check(k == 0, "demo only supports alternatives on first step")?;
                    alts.push(i);
                }
            }
        }
        // An empty fixed id is reserved for replanning the remaining operations.
        let fixed = if d.fixed.is_empty() {
            None
        } else {
            let i = *indices.get(d.fixed.as_str()).ok_or("unknown pinned job")?;
            check(
                d.jobs[i].pred.is_empty()
                    && d.jobs[i].rel == 0
                    && d.jobs[i].ops[0].resources.len() == 1,
                "pinned step is not fixed at origin",
            )?;
            Some(i)
        };
        check(d.stops.len() <= 4096, "too many calendar intervals")?;
        let mut stops = vec![Vec::new(); m];
        for z in &d.stops {
            check(
                z.m < m && z.start < z.end && z.end <= 525600,
                "invalid equipment stop",
            )?;
            stops[z.m].push((z.start, z.end));
        }
        // Merge overlapping and adjacent intervals before evaluating any candidates.
        for lane in &mut stops {
            lane.sort_unstable();
            let mut merged: Vec<(u64, u64)> = Vec::new();
            for &(start, end) in lane.iter() {
                if let Some(previous) = merged.last_mut() {
                    if start <= previous.1 {
                        previous.1 = previous.1.max(end);
                        continue;
                    }
                }
                merged.push((start, end));
            }
            *lane = merged;
        }
        let mut pred = vec![];
        for j in &d.jobs {
            let parents = j
                .pred
                .iter()
                .map(|p| indices.get(p.as_str()).copied().ok_or("unknown parent"))
                .collect::<std::result::Result<Vec<_>, _>>()?;
            check(
                parents.iter().collect::<BTreeSet<_>>().len() == parents.len(),
                "duplicate parent",
            )?;
            pred.push(parents);
        }
        // Check the graph once, before the first search iteration.
        let mut placed = vec![false; n];
        for _ in 0..n {
            let i = (0..n)
                .find(|&i| !placed[i] && pred[i].iter().all(|&p| placed[p]))
                .ok_or("cyclic dependencies")?;
            placed[i] = true;
        }
        let problem = Self {
            d,
            indices,
            pred,
            pos,
            steps,
            alts,
            fixed,
            stops,
        };
        if let Some(fixed) = fixed {
            let j = &d.jobs[fixed];
            let resource = j.ops[0].resources[0];
            let duration =
                j.ops[0].min + problem.setup(d.setup.initial.as_deref(), &j.group, resource);
            check(
                problem.available(resource, 0, duration) == 0,
                "equipment stop conflicts with fixed operation",
            )?;
        }
        Ok(problem)
    }
    fn available(&self, m: usize, mut start: u64, duration: u64) -> u64 {
        let lane = &self.stops[m];
        let first = lane.partition_point(|&(_, end)| end <= start);
        for &(a, b) in &lane[first..] {
            if start + duration <= a {
                break;
            }
            start = b;
        }
        start
    }
    fn candidate(&self, x: &Plan) -> Result<(Candidate, Vec<u64>)> {
        let n = self.d.jobs.len();
        let order = x
            .order
            .iter()
            .map(|id| self.indices.get(id.as_str()).copied().ok_or("unknown job"))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        check(
            order.len() == n
                && self.fixed.is_none_or(|f| order[0] == f)
                && order.iter().collect::<BTreeSet<_>>().len() == n,
            "invalid priority permutation or pin",
        )?;
        let mut machines = vec![];
        let mut waits = vec![];
        let mut count = 0;
        for j in &self.d.jobs {
            let m = *x.choice.get(&j.id).ok_or("missing lane choice")?;
            check(j.ops[0].resources.contains(&m), "ineligible lane")?;
            machines.push(m);
            for o in &j.ops {
                let a = x.delays.get(&o.key);
                count += usize::from(a.is_some());
                let w = a.copied().unwrap_or(0);
                check(w <= 660, "earliest start out of range")?;
                waits.push(w);
            }
        }
        check(
            x.choice.len() == n
                && count == x.delays.len()
                && self.fixed.is_none_or(|f| waits[self.pos[f]] == 0),
            "unknown key or pin conflict",
        )?;
        Ok((Candidate { order, machines }, waits))
    }
    fn setup(&self, prev: Option<&str>, to: &str, m: usize) -> u64 {
        let Some(from) = prev else { return 0 };
        if from == to {
            return 0;
        }
        self.d
            .setup
            .changes
            .iter()
            .find(|v| v.m == m && v.from == from && v.to == to)
            .map(|v| v.minutes)
            .unwrap_or(self.d.setup.defaults[m])
    }
    fn decode(&self, x: &Candidate, waits: &[u64], base: &[Slot]) -> (Score, Vec<Slot>) {
        let mut free = vec![0; self.d.lanes.len()];
        let mut prev = vec![self.d.setup.initial.as_deref(); free.len()];
        let mut end = vec![None; self.d.jobs.len()];
        let mut q = x.order.clone();
        let mut rows = vec![Slot::default(); self.steps];
        let mut score = [0u64; 5];
        while !q.is_empty() {
            let p = q
                .iter()
                .position(|&i| self.pred[i].iter().all(|&k| end[k].is_some()))
                .expect("validated DAG");
            let i = q.remove(p);
            let job = &self.d.jobs[i];
            let mut ready = self.pred[i]
                .iter()
                .fold(job.rel, |t, &k| t.max(end[k].unwrap()));
            for (k, o) in job.ops.iter().enumerate() {
                let idx = self.pos[i] + k;
                let m = if k == 0 {
                    x.machines[i]
                } else {
                    o.resources[0]
                };
                let a = ready.max(free[m]).max(waits[idx]);
                let s = self.setup(prev[m], &job.group, m);
                let a = self.available(m, a, s + o.min);
                let b = a + s + o.min;
                rows[idx] = Slot { m, a, s, b };
                ready = b;
                free[m] = b;
                prev[m] = Some(&job.group);
                score[2] += s;
                if let Some(old) = base.get(idx) {
                    score[3] += u64::from((m, a, b) != (old.m, old.a, old.b));
                }
            }
            end[i] = Some(ready);
            score[0] += u64::from(ready > job.due);
            score[1] += ready.saturating_sub(job.due);
            score[4] = score[4].max(ready);
        }
        (score, rows)
    }
}

pub fn solve(r: &Request) -> Result<Solution> {
    check(r.schema == "aps.demo.v1", "unsupported schema")?;
    check(
        (72..=50000).contains(&r.budget),
        "invalid evaluation budget",
    )?;
    let p = Problem::new(&r.model)?;
    let (b, bw) = p.candidate(&p.d.start)?;
    let (baseline, base) = p.decode(&b, &bw, &[]);
    let init = r.manual.as_ref().unwrap_or(&p.d.start);
    let (x, w) = p.candidate(init)?;
    let (best, count, winning) = search::optimize(&p, x, &w, &base, r)?;
    let (score, slots) = p.decode(&best, &w, &base);
    let mut out = init.clone();
    out.order = best.order.iter().map(|&i| p.d.jobs[i].id.clone()).collect();
    for (i, j) in p.d.jobs.iter().enumerate() {
        out.choice.insert(j.id.clone(), best.machines[i]);
    }
    let rows =
        p.d.jobs
            .iter()
            .flat_map(|j| &j.ops)
            .zip(slots)
            .map(|(o, z)| Row {
                key: o.key.clone(),
                m: z.m,
                a: z.a,
                s: z.s,
                b: z.b,
            })
            .collect();
    Ok(Solution {
        schema: r.schema.clone(),
        mode: r.mode.clone(),
        protect_lateness: r.protect_lateness,
        seed: r.seed,
        count,
        winning,
        baseline,
        score,
        x: out,
        rows,
    })
}

/// The same entry point for the CLI, WebAssembly and the shared service.
pub fn execute(bytes: &[u8]) -> Result<serde_json::Value> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    if value.get("schema").and_then(|s| s.as_str()) == Some("aps.workshop.v1") {
        return production::replay(serde_json::from_value(value).map_err(|e| e.to_string())?);
    }
    let req: Request = serde_json::from_value(value).map_err(|e| e.to_string())?;
    serde_json::to_value(solve(&req)?).map_err(|e| e.to_string())
}
