use serde_json::{json, Value};
fn sample() -> Value {
    serde_json::from_str(include_str!("../examples/cutting.json")).unwrap()
}
fn run(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn first(v: &Value) -> Value {
    run(v).unwrap()["cutting"]["choices"][0].clone()
}
fn event(v: &mut Value, e: Value) {
    v["events"].as_array_mut().unwrap().push(e)
}
fn accept(v: &mut Value) {
    let plan = first(v)["plan"].clone();
    v.as_object_mut().unwrap().remove("cut_preview");
    event(v, json!({"type":"cut_plan","plan":plan}));
}
fn cancelled() -> Value {
    json!({"type":"cancel_cuts","id":"NEST1"})
}
fn start() -> Value {
    json!({"type":"start","id":"NEST1-01","at":0,"offsets":{"R-04":0}})
}
fn finish() -> Value {
    json!({"type":"finish","id":"NEST1-01","at":16,"counts":[
 {"good":0,"hold":0,"scrap":20},{"good":600,"hold":0,"scrap":0},{"good":330,"hold":0,"scrap":0}]})
}
#[test]
fn sample_balance_and_tradeoffs_are_reproducible() {
    let input = sample();
    let v = run(&input).unwrap();
    assert_eq!(v["revision"], 0);
    assert_eq!(v["state"]["work"], json!([]));
    assert_eq!(v["state"]["lots"]["R-04"]["reserved"], 0);
    assert_eq!(v, run(&input).unwrap());
    let choices = v["cutting"]["choices"].as_array().unwrap();
    assert_eq!(choices.len(), 3);
    for (t, (loss, delay, n)) in choices.iter().zip([(70, 2, 2), (40, 10, 1), (95, 0, 3)]) {
        let c = &t["cost"];
        assert_eq!(c["loss"], loss);
        assert_eq!(c["delay"], delay);
        assert_eq!(c["reels"], n);
        assert_eq!(
            c["input"].as_u64().unwrap(),
            ["product", "loss", "remnant"]
                .iter()
                .map(|k| c[k].as_u64().unwrap())
                .sum::<u64>()
        );
        assert_eq!(c["product"], 2200);
        assert_eq!(c["score"], loss + 5 * delay);
    }
    assert_eq!(choices[0]["ready"], json!([16, 42, 42]));
    assert_eq!(choices[2]["ready"], json!([16, 37, 53]));
}
#[test]
fn weight_changes_the_selected_point() {
    for (rate, loss, minutes) in [(1, 40, 10), (5, 70, 2), (20, 95, 0)] {
        let mut v = sample();
        v["cut_preview"]["mm_per_minute"] = json!(rate);
        let c = first(&v);
        assert_eq!(c["cost"]["loss"], loss);
        assert_eq!(c["cost"]["delay"], minutes);
    }
}
#[test]
fn registration_is_atomic_reversible_and_preserves_real_inventory() {
    let mut v = sample();
    accept(&mut v);
    let p = run(&v).unwrap();
    let s = &p["state"];
    assert_eq!(p["revision"], 1);
    assert_eq!(s["work"].as_array().unwrap().len(), 2);
    assert_eq!(s["lots"]["R-04"]["reserved"], 960);
    assert_eq!(s["lots"]["R-04"]["consumed"], 0);
    assert_eq!(s["cutting"]["outputs"]["NEST1-01-2"]["ticket"], "A-101");
    assert!(s["tracking"]["lengths"]["NEST1-01-2"].is_null());
    let mut evil = v.clone();
    event(&mut evil, json!({"type":"cancel","id":"NEST1-01"}));
    assert!(run(&evil).is_err());
    event(&mut v, cancelled());
    let after = run(&v).unwrap();
    assert_eq!(after["state"]["work"], json!([]));
    assert_eq!(after["state"]["lots"]["R-04"]["reserved"], 0);
    assert_eq!(after["state"]["cutting"]["outputs"], json!({}));
    assert_eq!(after["state"]["cutting"]["batches"], json!({}));
}
#[test]
fn consume_once_trace_every_mm_and_cancel_only_pending_reels() {
    let mut v = sample();
    accept(&mut v);
    event(&mut v, start());
    let s = run(&v).unwrap();
    let t = &s["state"]["tracking"];
    assert_eq!(t["lengths"]["NEST1-01-2"][0]["from"], 40025);
    assert_eq!(t["lengths"]["NEST1-01-2"][0]["to"], 40625);
    assert_eq!(t["losses"]["NEST1-01"][1]["strands"][0]["to"], 40630);
    assert_eq!(t["lengths"]["NEST1-01-3"][0]["to"], 40960);
    let mut dup = v.clone();
    event(&mut dup, start());
    assert!(run(&dup).is_err());
    event(&mut v, finish());
    event(&mut v, cancelled());
    let s = run(&v).unwrap();
    assert_eq!(s["state"]["lots"]["R-04"]["consumed"], 960);
    assert_eq!(s["state"]["lots"]["R-01"]["reserved"], 0);
    assert_eq!(s["state"]["lots"]["NEST1-01-3"]["counts"]["good"], 330);
    assert_eq!(s["state"]["work"].as_array().unwrap().len(), 1);
    assert!(s["state"]["cutting"]["outputs"]["NEST1-02-1"].is_null());
}
#[test]
fn forged_solutions_and_stale_offsets_are_rejected() {
    let mut v = sample();
    accept(&mut v);
    for (key, val) in [
        ("/query/stock/3/offset", json!(9)),
        ("/slots/0/1", json!(1)),
        ("/groups/1/stock", json!(3)),
        ("/groups/0/parts/0", json!(17)),
        ("/groups/0/parts", json!([])),
        ("/groups/0/parts", json!([0, 0])),
        ("/groups/0/stock", json!(88)),
        ("/query/orders/0/qty", json!(2)),
    ] {
        let mut bad = v.clone();
        *bad["events"][0]["plan"].pointer_mut(key).unwrap() = val;
        assert!(run(&bad).is_err(), "{}", key);
    }
    let cmd = v["events"][0].clone();
    event(&mut v, cmd);
    assert!(run(&v).is_err());
}

fn single(length: u64) -> Value {
    let mut v = sample();
    let q = &mut v["cut_preview"];
    q["stock"] = json!([{"lot":"R-02","offset":0}]);
    q["orders"] = json!([{"ticket":"Z1","length":length,"qty":1,"due":100}]);
    q["trim"] = json!(0);
    v
}
#[test]
fn exact_fit_omits_final_blade_and_limits_are_half_open() {
    let mut v = single(690);
    let t = first(&v);
    assert_eq!(t["cost"]["cuts"], 0);
    assert_eq!(t["cost"]["loss"], 0);
    assert_eq!(t["ready"][0], 6);
    accept(&mut v);
    event(
        &mut v,
        json!({"type":"start","id":"NEST1-01","at":0,"offsets":{"R-02":0}}),
    );
    assert_eq!(
        run(&v).unwrap()["state"]["tracking"]["lengths"]["NEST1-01-1"][0]["to"],
        20690
    );
    for length in [685, 686, 689, 691] {
        assert!(run(&single(length)).is_err());
    }
    for (length, short, remnant) in [(585, 0, 100), (586, 99, 0), (684, 1, 0)] {
        let c = first(&single(length))["cost"].clone();
        assert_eq!(c["short"], short);
        assert_eq!(c["remnant"], remnant);
    }
}
#[test]
fn short_waste_cannot_be_booked_or_reclassified() {
    let mut v = single(650);
    accept(&mut v);
    let mut bad = v.clone();
    event(
        &mut bad,
        json!({"type":"master","previous":0,"spec":{"code":"PR","name":"検査","kind":"inspect","lane":0,"minutes":1,"inputs":[{"item":"制御線","unit":"mm","qty":35}],"outputs":[{"item":"制御線","unit":"mm","qty":35}]}}),
    );
    event(
        &mut bad,
        json!({"type":"plan","id":"T","ticket":"EX","code":"PR","revision":1,"inputs":["NEST1-01-2"],"due":220}),
    );
    assert!(run(&bad).unwrap_err().contains("短尺廃材"));
    event(
        &mut v,
        json!({"type":"start","id":"NEST1-01","at":0,"offsets":{"R-02":0}}),
    );
    event(
        &mut v,
        json!({"type":"finish","id":"NEST1-01","at":11,"counts":[{"good":650,"hold":0,"scrap":0},{"good":35,"hold":0,"scrap":0}]}),
    );
    assert!(run(&v).unwrap_err().contains("廃棄"));
    v["events"][2]["counts"][1] = json!({"good":0,"hold":0,"scrap":35});
    assert_eq!(
        run(&v).unwrap()["state"]["lots"]["NEST1-01-2"]["counts"]["scrap"],
        35
    );
}
#[test]
fn invalid_requests_fail_instead_of_normalizing_unsafe_values() {
    for (path, val) in [
        ("/stock", json!([])),
        ("/stock/0/offset", json!(1)),
        ("/stock/0/lot", json!("BAD")),
        ("/item", json!("別材料")),
        ("/cores", json!(2)),
        ("/lane", json!(900)),
        ("/orders/0/qty", json!(0)),
        ("/orders/0/qty", json!(37)),
        ("/orders/0/due", json!(44641)),
        ("/orders/0/length", json!(u64::MAX)),
        ("/orders/0/ticket", json!("B-102")),
        ("/mm_per_minute", json!(0)),
        ("/trim", json!(-1)),
        ("/kerf", json!(u64::MAX)),
        ("/min_keep", json!(0)),
        ("/setup", json!(721)),
        ("/per_cut", json!(0)),
    ] {
        let mut v = sample();
        *v["cut_preview"].pointer_mut(path).unwrap() = val;
        assert!(run(&v).is_err(), "{}", path);
    }
}
#[test]
fn a_stop_moves_reel_completion_and_a_full_horizon_blocks_it() {
    let mut v = single(650);
    event(
        &mut v,
        json!({"type":"rules","rules":{"stops":[{"lane":2,"start":5,"end":95,"reason":"保全"}]}}),
    );
    let t = first(&v);
    assert_eq!(t["ready"], json!([106]));
    assert_eq!(t["cost"]["delay"], 6);
    v["events"][0]["rules"]["stops"][0]["end"] = json!(44640);
    assert!(run(&v).is_err());
}
#[test]
fn bundled_material_reuses_real_reversed_channel_coordinates() {
    let wire: Value = serde_json::from_str(include_str!("../examples/wire.json")).unwrap();
    let mut v = single(500);
    v["seed"] = json!("line");
    v["events"] = json!(&wire["events"].as_array().unwrap()[..3]);
    let q = &mut v["cut_preview"];
    q["item"] = json!("2芯束線");
    q["cores"] = json!(2);
    q["stock"] = json!([{"lot":"REV1-1","offset":0}]);
    accept(&mut v);
    event(
        &mut v,
        json!({"type":"start","id":"NEST1-01","at":90,"offsets":{"REV1-1":0}}),
    );
    let x = run(&v).unwrap();
    let t = &x["state"]["tracking"];
    for (i, base) in [10000, 20000].iter().enumerate() {
        let p = &t["lengths"]["NEST1-01-1"][i];
        assert_eq!(p["to"], base + 2000);
        assert_eq!(p["from"], base + 1500);
        assert_eq!(p["reverse"], true);
        assert_eq!(
            t["losses"]["NEST1-01"][0]["strands"][i]["from"],
            base + 1495
        );
    }
}
#[test]
fn multiple_tickets_and_quantity_overflow_cannot_share_the_same_piece() {
    let mut v = single(340);
    v["cut_preview"]["orders"][0]["qty"] = json!(2);
    v["cut_preview"]["kerf"] = json!(10);
    let t = first(&v);
    assert_eq!(t["cost"]["cuts"], 1);
    assert_eq!(t["cost"]["kerf"], 10);
    v["cut_preview"]["orders"][0]["qty"] = json!(3);
    assert!(run(&v).is_err());
}

#[test]
fn equivalent_rolls_share_search_budget_and_preserve_exact_fits() {
    exact_partition(4);
}
#[test]
fn maximum_quantity_does_not_strand_short_tails() {
    exact_partition(12);
}
fn exact_partition(n: u64) {
    for kerf in [0, 5] {
        let mut v = sample();
        v["seed"] = json!("blank");
        let mut rolls = vec![];
        for i in 1..=n {
            let id = format!("R-{i:02}");
            rolls.push(json!({"lot": id, "offset": 0}));
            event(
                &mut v,
                json!({"type":"receive","lot":id,"material":{"unit":"mm","item":"制御線","qty":1000+kerf*2}}),
            );
            event(
                &mut v,
                json!({"type":"register_coil","lot":id,"origin":1000}),
            );
        }
        let q = &mut v["cut_preview"];
        q["stock"] = json!(rolls);
        q["kerf"] = json!(kerf);
        q["trim"] = json!(0);
        q["orders"] = json!([{"ticket":"A","qty":n,"length":400,"due":1000},{"ticket":"B","qty":n*2,"length":300,"due":1000}]);
        let t = first(&v);
        assert_eq!(t["cost"]["loss"], kerf * 2 * n);
        assert_eq!(t["cost"]["remnant"], 0);
        assert_eq!(t["cost"]["reels"], n);
        for g in t["plan"]["groups"].as_array().unwrap() {
            assert_eq!(g["parts"].as_array().unwrap().len(), 3);
        }
    }
}
#[test]
fn stretched_roll_tries_both_orders_at_a_rounding_boundary() {
    let mut v = single(5);
    v["seed"] = json!("blank");
    v["events"] = json!([
        {"type":"receive","lot":"X","material":{"unit":"mm","item":"制御線","qty":3}},
        {"type":"register_coil","lot":"X","origin":100},
        {"type":"wire_order","order":{"id":"ST","ticket":"ST1","code":"ST","lot":"X","offset":0,"lane":2,"minutes":2,"due":10,"reason":"長さ補正","job":{"kind":"scale","length":6}}},
        {"type":"start","id":"ST","at":0,"offsets":{"X":0}},
        {"type":"finish","id":"ST","at":2,"counts":[{"good":6,"hold":0,"scrap":0}]}
    ]);
    let q = &mut v["cut_preview"];
    q["stock"][0]["lot"] = json!("ST-1");
    q["kerf"] = json!(0);
    q["orders"] = json!([{"ticket":"A","qty":1,"length":5,"due":10},{"ticket":"B","qty":1,"length":1,"due":11}]);
    assert_eq!(first(&v)["plan"]["groups"][0]["parts"], json!([1, 0]));
    accept(&mut v);
    run(&v).unwrap();
}
#[test]
fn completed_orders_cannot_feed_another_cut_and_unused_tickets_can_be_replanned() {
    let mut v = sample();
    accept(&mut v);
    event(&mut v, start());
    event(&mut v, finish());
    event(&mut v, cancelled());
    let mut q = single(600)["cut_preview"].clone();
    q["id"] = json!("NEXT");
    q["orders"][0]["ticket"] = json!("B-102");
    v["cut_preview"] = q.clone();
    run(&v).unwrap();
    v["cut_preview"]["stock"][0]["lot"] = json!("NEST1-01-2");
    assert!(run(&v).unwrap_err().contains("注文材"));
    v["cut_preview"] = q;
    v["cut_preview"]["orders"][0]["ticket"] = json!("A-101");
    assert!(run(&v).unwrap_err().contains("重複"));
}
#[test]
fn cancelled_private_recipe_cannot_leak_scrap_to_regular_jobs() {
    let mut v = sample();
    accept(&mut v);
    event(&mut v, cancelled());
    assert!(run(&v).unwrap()["state"]["masters"]["W-NEST1-01"].is_null());
    event(
        &mut v,
        json!({"type":"plan","id":"REUSE1","code":"W-NEST1-01","revision":1,"inputs":["R-04"],"due":80,"ticket":"A-101"}),
    );
    assert!(run(&v).is_err());
}
#[test]
fn planning_cannot_push_other_work_past_the_horizon() {
    let mut v = single(690);
    v["cut_preview"]["setup"] = json!(5);
    v["cut_preview"]["orders"][0]["due"] = json!(44620);
    v["events"] = json!([
        {"type":"master","previous":0,"spec":{"code":"I","name":"検査","kind":"inspect","lane":2,"minutes":20,"inputs":[{"item":"ケース","unit":"個","qty":1}],"outputs":[{"item":"ケース","unit":"個","qty":1}]}},
        {"type":"receive","lot":"Q","material":{"item":"ケース","unit":"個","qty":2}},
        {"type":"plan","id":"PREV","code":"I","revision":1,"inputs":["Q"],"due":44620,"ticket":"AA"},
        {"type":"plan","id":"NEXT","code":"I","revision":1,"inputs":["Q"],"due":44620,"ticket":"BB"},
        {"type":"start","id":"PREV","at":44600},
        {"type":"finish","id":"PREV","at":44620,"counts":[{"good":1,"hold":0,"scrap":0}]}
    ]);
    for method in ["base", "ga", "sa", "mix"] {
        v["method"] = json!(method);
        assert!(run(&v).unwrap_err().contains("割付"));
    }
    v.as_object_mut().unwrap().remove("cut_preview");
    event(
        &mut v,
        json!({"type":"revise","id":"NEXT","revision":1,"inputs":["Q"],"due":44640,"not_before":44621}),
    );
    assert_eq!(run(&v).unwrap()["valid_forecasts"], false);
    event(&mut v, json!({"type":"issue","method":"mix"}));
    assert!(run(&v).is_err());
}

#[test]
fn trim_and_remnants_are_not_shipped_as_ordered_pieces() {
    let mut v = sample();
    accept(&mut v);
    event(&mut v, start());
    let mut done = finish();
    done["counts"][2] = json!({"good":0,"hold":330,"scrap":0});
    event(&mut v, done);
    assert_eq!(run(&v).unwrap()["delivery"]["orders"]["#NEST1"]["eta"], 42);
    v["events"][2]["counts"][1] = json!({"good":0,"hold":600,"scrap":0});
    assert_eq!(
        run(&v).unwrap()["delivery"]["orders"]["#NEST1"]["eta"],
        Value::Null
    );
}
