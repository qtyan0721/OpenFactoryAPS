use serde_json::{json, Value};

fn sample() -> Value {
    serde_json::from_str(include_str!("../examples/cutting-cost.json")).unwrap()
}
fn run(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn best(v: &Value) -> Value {
    run(v).unwrap()["cutting"]["choices"][0].clone()
}
fn commit(v: &mut Value, p: Value) {
    v.as_object_mut().unwrap().remove("cut_preview");
    v["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"cut_plan","plan":p}));
}
fn single() -> Value {
    let mut v = sample();
    let q = &mut v["cut_preview"];
    q["orders"] = json!([{"ticket":"T","qty":1,"length":600,"due":16}]);
    q["stock"] = json!([{"lot":"R-04","offset":0}]);
    q["costing"]["order_rates"] = json!({});
    v
}

#[test]
fn monetary_frontier_and_single_machine_reference() {
    let v = sample();
    let data = run(&v).unwrap();
    assert_eq!(data["revision"], 0);
    assert_eq!(data["state"]["work"], json!([]));
    let a = data["cutting"]["choices"].as_array().unwrap();
    assert_eq!(a.len(), 4);
    for (t, (title, yen, loss, late)) in a.iter().zip([
        ("economy", 6390250, 75, 0),
        ("material", 6904000, 40, 6),
        ("delivery", 6601750, 70, 0),
        ("primary", 6490250, 75, 2),
    ]) {
        assert_eq!(t["goals"], json!([title]));
        assert_eq!(t["plan"]["estimate"]["total"], yen);
        assert_eq!(t["cost"]["loss"], loss);
        assert_eq!(t["cost"]["delay"], late);
        let mut copy = v.clone();
        commit(&mut copy, t["plan"].clone());
        assert_eq!(
            run(&copy).unwrap()["state"]["cutting"]["batches"]["COST1"],
            t["plan"]
        );
    }
    assert_eq!(
        a[0]["plan"]["estimate"],
        json!({
            "material":6512500,"credit":701250,"machine":564000,"disposal":15000,
            "delay":0,"existing":0,"total":6390250
        })
    );
    assert_eq!(a[0]["plan"]["slots"], json!([[0, 26, 2], [0, 14, 8]]));
    assert_eq!(a[0]["ready"], json!([14, 26, 26]));
    assert_eq!(a[3]["plan"]["estimate"]["delay"], 160000);
}
#[test]
fn exact_prices_can_reverse_the_preferred_route() {
    let mut v = sample();
    v["cut_preview"]["costing"]["order_rates"]["B-102"] = json!(0);
    let p = best(&v);
    assert_eq!(p["plan"]["estimate"]["delay"], 0);
    assert_eq!(p["cost"]["delay"], 2);
    assert!(p["plan"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .all(|s| s[2] == 2));
    v["cut_preview"]["costing"]["remnant_percent"] = json!(100);
    assert_eq!(best(&v)["cost"]["loss"], 70);
    v["cut_preview"]["costing"]["remnant_percent"] = json!(0);
    assert_eq!(best(&v)["plan"]["estimate"]["credit"], 0);
}
#[test]
fn late_penalty_charged_once_for_a_multi_reel_ticket() {
    let mut v = single();
    let q = &mut v["cut_preview"];
    q["stock"] = json!([{"lot":"R-04","offset":0},{"lot":"R-02","offset":0}]);
    q["orders"][0]["qty"] = json!(2);
    q["orders"][0]["due"] = json!(10);
    q["costing"]["order_rates"] = json!({"T":2000});
    let t = best(&v);
    assert_eq!(t["cost"]["delay"], 6);
    assert_eq!(t["cost"]["late"], 1);
    assert_eq!(t["plan"]["estimate"]["delay"], 12000000);
}
#[test]
fn zero_tolerance_is_enforced_on_preview_and_replay() {
    let mut v = sample();
    v["cut_preview"]["costing"]["on_time_only"] = json!(true);
    let r = run(&v).unwrap();
    assert!(r["cutting"]["late_rejected"].as_u64().unwrap() > 0);
    for c in r["cutting"]["choices"].as_array().unwrap() {
        assert_eq!(c["cost"]["delay"], 0);
        assert_eq!(c["cost"]["extra_delay"], 0);
    }
    v["cut_preview"]["orders"][0]["due"] = json!(1);
    assert!(run(&v).unwrap_err().contains("納期内"));
    v["cut_preview"]["costing"]["on_time_only"] = json!(false);
    let mut p = best(&v)["plan"].clone();
    p["query"]["costing"]["on_time_only"] = json!(true);
    commit(&mut v, p);
    assert!(run(&v).unwrap_err().contains("納期内"));
}
#[test]
fn full_stop_and_different_cycle_times_apply_to_own_lane_only() {
    let mut v = single();
    v["events"] = json!([{"type":"rules","rules":{"stops":[{"lane":2,"start":0,"end":44640,"reason":"保全"}]}}]);
    for method in ["base", "ga", "sa", "mix"] {
        v["method"] = json!(method);
        let t = best(&v);
        assert_eq!(t["plan"]["slots"], json!([[0, 14, 8]]));
        assert_eq!(t["plan"]["estimate"]["machine"], 252000);
    }
    v["events"][0]["rules"]["stops"]
        .as_array_mut()
        .unwrap()
        .push(json!({"lane":8,"start":0,"end":44640,"reason":"停止"}));
    assert!(run(&v).is_err());
}
#[test]
fn cycle_limit_not_applied_to_the_wrong_cutter() {
    let mut v = single();
    v["cut_preview"]["setup"] = json!(720);
    assert_eq!(best(&v)["plan"]["slots"], json!([[0, 14, 8]]));
    v["cut_preview"]["costing"]["others"][0]["setup"] = json!(712);
    assert_eq!(best(&v)["plan"]["slots"], json!([[0, 720, 8]]));
    v["cut_preview"]["costing"]["others"][0]["setup"] = json!(713);
    assert!(run(&v).is_err());
}
#[test]
fn malformed_prices_machine_lists_and_unknown_tickets_fail() {
    for (key, value) in [
        ("/material_per_m", json!(0)),
        ("/disposal_per_m", json!(-1)),
        ("/remnant_percent", json!(101)),
        ("/late_per_min", json!(100001)),
        ("/order_rates", json!({"Z":1})),
        ("/order_rates", json!({"B-102":-3})),
        ("/primary_per_min", json!(0.1)),
        ("/others/0/lane", json!(2)),
        ("/others/0/lane", json!(9)),
        ("/others/0/per_min", json!(100001)),
        ("/others/0/setup", json!(0)),
        ("/others/0/per_cut", json!(721)),
    ] {
        let mut v = sample();
        *v["cut_preview"]["costing"].pointer_mut(key).unwrap() = value;
        assert!(run(&v).is_err(), "{key}");
    }
    let mut v = sample();
    v["cut_preview"]["costing"]["others"] = json!((0..4)
        .map(|i| json!({"lane":i+3,"per_cut":1,"per_min":1,"setup":1}))
        .collect::<Vec<_>>());
    assert!(run(&v).is_err());
}
#[test]
fn altered_quote_slot_or_unauthorized_machine_never_commits() {
    let v = sample();
    let plan = best(&v)["plan"].clone();
    for (path, value) in [
        ("/slots/0/2", json!(7)),
        ("/slots/0/2", json!(8)),
        ("/slots/0/1", json!(25)),
        ("/slots", json!([])),
        ("/estimate/total", json!(1)),
        ("/estimate/credit", json!(1)),
        ("/estimate", Value::Null),
        ("/query/costing/others/0/per_min", json!(0)),
    ] {
        let mut x = v.clone();
        let mut p = plan.clone();
        *p.pointer_mut(path).unwrap() = value;
        commit(&mut x, p);
        assert!(run(&x).is_err(), "{path}");
    }
}
#[test]
fn simultaneous_starts_do_not_share_stock_or_equipment() {
    let mut v = sample();
    let p = best(&v)["plan"].clone();
    commit(&mut v, p);
    for (id, lot) in [("COST1-01", "R-03"), ("COST1-02", "R-04")] {
        v["events"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"start","id":id,"at":0,"offsets":{(lot):0}}));
    }
    let r = run(&v).unwrap();
    for (idx, lane, length) in [(0, 2, 1645), (1, 8, 960)] {
        let w = &r["state"]["work"][idx];
        assert_eq!(w["actual"]["lane"], lane);
        assert_eq!(
            r["state"]["lots"][w["inputs"][0].as_str().unwrap()]["consumed"],
            length
        );
        assert_eq!(r["schedule"][idx]["status"], "running");
    }
}
#[test]
fn max_prices_stay_exact_and_safe_in_the_browser() {
    let mut v = single();
    v["seed"] = json!("blank");
    v["events"] = json!([
        {"type":"receive","lot":"R-04","material":{"item":"制御線","unit":"mm","qty":1000000000}},
        {"type":"register_coil","lot":"R-04","origin":0}
    ]);
    v["cut_preview"]["costing"] = json!({"material_per_m":100000,"disposal_per_m":100000,"remnant_percent":99,
        "primary_per_min":100000,"late_per_min":100000});
    let t = best(&v);
    assert_eq!(t["plan"]["estimate"]["material"], 100000000000000u64);
    assert_eq!(t["plan"]["estimate"]["credit"], 999999370u64 * 99000);
    assert!(t["plan"]["estimate"]["total"].as_u64().unwrap() < (1 << 53));
}
#[test]
fn four_distinct_cutters_can_work_at_once() {
    let mut v = single();
    v["events"] = json!([{"type":"import","batch":{"machines":[{"code":"CUT03","name":"切断機 03"},{"code":"CUT04","name":"切断機 04"}]}}]);
    let q = &mut v["cut_preview"];
    q["stock"] = sample()["cut_preview"]["stock"].clone();
    q["orders"][0]["qty"] = json!(4);
    q["costing"]["on_time_only"] = json!(true);
    q["costing"]["others"] = json!((8..11)
        .map(|i| json!({"lane":i,"per_cut":5,"per_min":19,"setup":6}))
        .collect::<Vec<_>>());
    let t = best(&v);
    let mut lanes = t["plan"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s[2].as_u64().unwrap())
        .collect::<Vec<_>>();
    lanes.sort();
    assert_eq!(lanes, vec![2, 8, 9, 10]);
}
