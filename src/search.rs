use super::*;

// Deliberately use the same 32-bit generator as the browser reference.
// Reproducible search only. This is not a source of secure randomness.
struct Rng(u32);
impl Rng {
    fn random(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        self.0 as f64 / 4294967296.0
    }
    fn idx(&mut self, n: usize) -> usize {
        (self.random() * n as f64) as usize
    }
    fn mutate(&mut self, p: &Problem, x: &mut Candidate) {
        if !p.alts.is_empty() && self.random() < 0.33 {
            let i = p.alts[self.idx(p.alts.len())];
            let choices = &p.d.jobs[i].ops[0].resources;
            let n = self.idx(choices.len() - 1);
            x.machines[i] = *choices
                .iter()
                .filter(|&&m| m != x.machines[i])
                .nth(n)
                .unwrap();
        } else {
            let n = x.order.len();
            let offset = usize::from(p.fixed.is_some());
            let size = n - offset;
            if size < 2 {
                return;
            }
            let i = offset + self.idx(size);
            let j = offset + (i - offset + 1 + self.idx(size - 1)) % size;
            if self.random() < 0.5 {
                x.order.swap(i, j);
            } else {
                let v = x.order.remove(i);
                x.order.insert(j, v);
            }
        }
    }
    fn cross(&mut self, p: &Problem, a: &Candidate, b: &Candidate) -> Candidate {
        let k = 1 + self.idx(a.order.len().saturating_sub(1));
        let mut x = a.clone();
        x.order.truncate(k);
        x.order
            .extend(b.order.iter().filter(|v| !a.order[..k].contains(v)));
        for &i in &p.alts {
            if self.random() < 0.5 {
                x.machines[i] = b.machines[i];
            }
        }
        x
    }
    fn pick(&mut self, n: usize) -> usize {
        self.idx(n).min(self.idx(n))
    }
}
struct Run<'a, 'b> {
    problem: &'a Problem<'b>,
    score: &'a dyn Fn(&Candidate) -> Score,
    rng: Rng,
    count: usize,
    winning: usize,
    best: (Score, Candidate),
    max_late: u64,
}
impl Run<'_, '_> {
    fn evaluate(&mut self, x: Candidate) -> (Score, Candidate) {
        self.count += 1;
        let score = (self.score)(&x);
        if score[1] <= self.max_late && score < self.best.0 {
            self.best = (score, x.clone());
            self.winning = self.count;
        }
        (score, x)
    }
    fn ga(&mut self, until: usize) {
        let mut pool = vec![self.best.clone()];
        while pool.len() < 24 {
            let mut x = pool[0].1.clone();
            for _ in 0..x.order.len() {
                self.rng.mutate(self.problem, &mut x);
            }
            pool.push(self.evaluate(x));
        }
        while self.count < until {
            pool.sort_by_key(|r| r.0);
            let mut next = pool[..2].to_vec();
            while next.len() < 24 && self.count < until {
                let a = self.rng.pick(pool.len());
                let b = self.rng.pick(pool.len());
                let mut x = self.rng.cross(self.problem, &pool[a].1, &pool[b].1);
                if self.rng.random() < 0.63 {
                    self.rng.mutate(self.problem, &mut x);
                }
                next.push(self.evaluate(x));
            }
            pool = next;
        }
    }
    fn sa(&mut self, until: usize) {
        let from = self.count;
        let mut current = self.best.clone();
        while self.count < until {
            let temp =
                1.8 * 0.003_f64.powf((self.count - from) as f64 / (until - from - 1).max(1) as f64);
            let mut x = current.1.clone();
            self.rng.mutate(self.problem, &mut x);
            let next = self.evaluate(x);
            // The first differing objective determines the acceptance probability.
            // The best feasible plan is preserved even when accepting a worse move.
            if next.0 <= current.0 {
                current = next;
                continue;
            }
            let i = (0..5).find(|&i| next.0[i] != current.0[i]).unwrap();
            let diff = (next.0[i] - current.0[i]) as f64 / [1., 25., 20., 2., 30.][i];
            if self.rng.random() < (-diff / temp).exp() {
                current = next;
            }
        }
    }
    fn enumerate(&mut self, x: &mut Candidate, pos: usize) {
        if x.order.len() == pos {
            self.evaluate(x.clone());
            return;
        }
        for i in pos..x.order.len() {
            x.order[pos..=i].rotate_right(1);
            self.enumerate(x, pos + 1);
            x.order[pos..=i].rotate_left(1);
        }
    }
}
pub(super) fn optimize(
    p: &Problem,
    x: Candidate,
    w: &[u64],
    base: &[Slot],
    r: &Request,
) -> Result<(Candidate, usize, usize)> {
    optimize_by(p, x, r, &|candidate| p.decode(candidate, w, base).0)
}

/// Keep one search implementation for both the demo and workshop decoders.
pub(super) fn optimize_by(
    p: &Problem,
    x: Candidate,
    r: &Request,
    evaluate: &dyn Fn(&Candidate) -> Score,
) -> Result<(Candidate, usize, usize)> {
    let score = evaluate(&x);
    let mut run = Run {
        problem: p,
        score: evaluate,
        rng: Rng(r.seed),
        count: 0,
        winning: 0,
        best: (score, x.clone()),
        max_late: if r.protect_lateness {
            score[1]
        } else {
            u64::MAX
        },
    };
    match r.mode.as_str() {
        "base" => {}
        "ga" => run.ga(r.budget),
        "sa" => run.sa(r.budget),
        "mix" => {
            run.ga(r.budget / 2);
            run.sa(r.budget);
        }
        "exact"
            if p.fixed.is_some()
                && p.d.jobs.len() == 5
                && p.d.lanes.len() == 1
                && p.alts.is_empty()
                && p.d
                    .jobs
                    .iter()
                    .all(|j| j.ops.len() == 1 && j.pred.is_empty()) =>
        {
            run.enumerate(&mut x.clone(), 1)
        }
        _ => return Err("unsupported mode for this model".to_owned()),
    }
    Ok((run.best.1, run.count, run.winning))
}
