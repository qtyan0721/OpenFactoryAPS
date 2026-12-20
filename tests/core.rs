use schedule_core::{solve, Solution};
use serde_json::{json, Value};
fn input(tiny: bool) -> Value {
    serde_json::from_str(if tiny {
        include_str!("../examples/tiny.json")
    } else {
        include_str!("../examples/factory.json")
    })
    .unwrap()
}
fn run(v: Value) -> Result<Solution, String> {
    solve(&serde_json::from_value(v).map_err(|e| e.to_string())?)
}
#[test]
fn known_optimum() {
    let mut r = input(true);
    r["mode"] = json!("exact");
    let x = run(r).unwrap();
    assert_eq!(x.baseline, [1, 10, 60, 0, 155]);
    assert_eq!(x.count, 24);
    assert_eq!(x.score, [0, 0, 30, 4, 125]);
    assert_eq!(x.x.order.join(""), "ACBDE");
}
#[test]
fn repeatable_and_feasible() {
    for mode in ["ga", "sa", "mix"] {
        let mut r = input(false);
        r["mode"] = json!(mode);
        let a = run(r.clone()).unwrap();
        let b = run(r).unwrap();
        assert_eq!(a.rows, b.rows);
        assert_eq!(a.score, [0, 0, 35, 9, 410]);
        assert_eq!(a.count, 1200);
        assert_eq!(a.baseline, [2, 100, 60, 0, 410]);
        for (i, row) in a.rows.iter().enumerate() {
            for other in &a.rows[..i] {
                if row.m == other.m {
                    assert!(row.b <= other.a || other.b <= row.a);
                }
            }
        }
    }
}
#[test]
fn cannot_schedule_before_requested_time() {
    let mut r = input(false);
    r["manual"] = r["model"]["start"].clone();
    r["manual"]["delays"]["W22.1"] = json!(360);
    for mode in ["ga", "sa", "mix"] {
        r["mode"] = json!(mode);
        let s = run(r.clone()).unwrap();
        assert!(s.rows.iter().find(|z| z.key == "W22.1").unwrap().a >= 360);
        assert!(s.score[0] > 0);
    }
}
#[test]
fn reject_corrupt_data() {
    for (path, value) in [
        ("/model/start/order/0", json!("E12")),
        ("/model/start/order/2", json!("W21")),
        ("/model/start/choice/E11", json!(4)),
        ("/model/jobs/1/pred", json!(["M08"])),
        ("/model/jobs/1/pred", json!(["missing"])),
        ("/model/jobs/0/ops/0/min", json!(0)),
        ("/model/jobs/0/ops/1/resources", json!([1, 2])),
        ("/schema", json!("unrecognized")),
        ("/budget", json!(1)),
        ("/mode", json!("exact")),
    ] {
        let mut r = input(false);
        *r.pointer_mut(path).unwrap() = value;
        assert!(run(r).is_err(), "{path}");
    }
    let mut r = input(false);
    r["model"]["start"]["delays"]["E11.0"] = json!(1);
    assert!(run(r).is_err());
}
#[test]
fn setup_matrix_is_data() {
    let mut r = input(true);
    r["mode"] = json!("base");
    r["model"]["setup"]["changes"][0]["minutes"] = json!(7);
    let s = run(r).unwrap();
    assert_eq!(s.score[2], 34);
}
#[test]
fn new_product_uses_existing_steps() {
    let mut r = input(false);
    let mut j = r["model"]["jobs"][1].clone();
    j["id"] = json!("N01");
    j["ops"][0]["key"] = json!("N01.0");
    j["ops"][1]["key"] = json!("N01.1");
    j["pred"] = json!(["E11", "W22"]);
    r["model"]["jobs"].as_array_mut().unwrap().push(j);
    r["model"]["start"]["order"]
        .as_array_mut()
        .unwrap()
        .push(json!("N01"));
    r["model"]["start"]["choice"]["N01"] = json!(0);
    let s = run(r).unwrap();
    assert_eq!(s.rows.len(), 20);
    let n = s.rows.iter().find(|r| r.key == "N01.0").unwrap();
    assert!(s
        .rows
        .iter()
        .filter(|r| r.key == "E11.2" || r.key == "W22.1")
        .all(|r| r.b <= n.a));
}

#[test]
fn contiguous_occupancy_cannot_cross_stops() {
    let mut r = input(true);
    r["mode"] = json!("base");
    r["model"]["stops"] = json!([{"m":0,"start":42,"end":49},{"m":0,"start":39,"end":46},{"m":0,"start":49,"end":60}]);
    let p = run(r.clone()).unwrap();
    assert_eq!(p.rows[0].b, 20);
    // B would finish at 55. Its entire setup and processing must restart at 60.
    assert_eq!((p.rows[1].a, p.rows[1].s, p.rows[1].b), (60, 20, 95));
    r["model"]["stops"] = json!([{"m":0,"start":55,"end":70}]);
    let q = run(r).unwrap();
    assert_eq!((q.rows[1].b, q.rows[2].a), (55, 70));
}
#[test]
fn bad_intervals_and_fixed_conflicts_fail() {
    for stop in [
        json!({"m":0,"start":3,"end":4}),
        json!({"m":1,"start":0,"end":4}),
        json!({"m":0,"start":50,"end":50}),
    ] {
        let mut r = input(true);
        r["model"]["stops"] = json!([stop]);
        assert!(run(r).is_err());
    }
}
