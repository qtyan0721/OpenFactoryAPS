use serde_json::{json, Value};

fn sample() -> Value {
    serde_json::from_str(include_str!("../examples/lifecycle.json")).unwrap()
}
fn calc(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn add(v: &mut Value, e: Value) {
    v["events"].as_array_mut().unwrap().push(e)
}
fn approve() -> Value {
    json!({"type":"master_review","id":"R002","approve":true,"reason":"仕様確認済み"})
}
fn ready() -> Value {
    let mut q = sample();
    add(&mut q, approve());
    q
}
fn order(rev: usize, date: &str) -> Value {
    let mut lots = json!({"RP1_2":"TERM01","RP1_3":"CASE01","RP2_2":"CLIP01","RP3_1":"WIRE01","RP3_2":"TERM01"});
    if rev == 2 {
        lots["RP3_3"] = json!("SEAL01")
    }
    json!({"type":"import","batch":{"orders":[{"id":format!("J{rev}"),"ticket":"T","route":"HAR","revision":rev,"sets":1,"due":500,"not_before":0,"lots":lots,"lock_conditions":true,
    "context":{"site":"JP1","product":"FIN","date":date}}]}})
}
fn forecast(rev: usize, n: usize, date: &str) -> Value {
    json!({"type":"mrp_plan","plan":{"policies":[],"demands":[{"kind":"route","id":format!("J{rev}"),"route":"HAR","revision":rev,"sets":n,"due":500,"context":{"site":"JP1","product":"FIN","date":date}}]}})
}
fn rejection(mut q: Value, cmd: Value) {
    add(&mut q, cmd);
    assert!(calc(&q).is_err());
}
#[test]
fn staging_return_and_replay_are_separate_from_live_data() {
    let mut q = sample();
    let v = calc(&q).unwrap();
    assert_eq!(
        v["state"]["control"]["requests"]["R002"]["status"],
        "submitted"
    );
    assert!(v["state"]["masters"]["FIT"][1].is_null());
    assert!(v["state"]["catalog"]["routes"]["HAR"][1].is_null());
    rejection(q.clone(), order(2, "2027-01-01"));
    let mut no = approve();
    no["approve"] = json!(false);
    add(&mut q, no);
    assert_eq!(
        calc(&q).unwrap()["state"]["control"]["requests"]["R002"]["status"],
        "returned"
    );
    rejection(q, approve());
    let mut d = sample();
    d["events"].as_array_mut().unwrap().pop();
    rejection(d, approve());
    rejection(ready(), approve());
    let mut v = ready();
    let expected = calc(&v).unwrap();
    v["recorded"] = json!(7);
    assert_eq!(calc(&v).unwrap()["state"], expected["state"]);
    let seeded=calc(&json!({"schema":"aps.workshop.v1","method":"base","seed":"lifecycle","events":[approve()]})).unwrap();
    assert_eq!(seeded["state"], expected["state"]);
}
#[test]
fn switching_dates_pins_both_revisions_and_keeps_issued_jobs() {
    let mut q = sample();
    add(&mut q, order(1, "2026-12-31"));
    let old = calc(&q).unwrap();
    add(&mut q, approve());
    add(&mut q, order(2, "2027-01-01"));
    add(
        &mut q,
        json!({"type":"master_retire","id":"HAR1","reason":"切り替え"}),
    );
    let v = calc(&q).unwrap();
    assert_eq!(
        old["state"]["catalog"]["orders"]["J1"],
        v["state"]["catalog"]["orders"]["J1"]
    );
    assert_eq!(v["state"]["work"].as_array().unwrap().len(), 6);
    assert_eq!(v["state"]["lots"]["TERM01"]["reserved"], 7);
    assert_eq!(v["state"]["lots"]["SEAL01"]["reserved"], 1);
    for (id, worker) in [("J1-1-P3", "A"), ("J2-1-P3", "B")] {
        let r = v["schedule"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id)
            .unwrap();
        assert_eq!(r["worker"], worker);
    }
    let mut q = ready();
    add(
        &mut q,
        json!({"type":"master_retire","id":"HAR1","reason":"廃止"}),
    );
    rejection(q, order(1, "2026-12-31"));
}
#[test]
fn enforce_real_dates_product_site_and_windows_including_forecast() {
    for d in [
        "2026-12-31",
        "2027-02-29",
        "2027-04-31",
        "2100-01-01",
        "2027-1-20",
        "20é0-01-01",
    ] {
        rejection(ready(), order(2, d));
        rejection(ready(), forecast(2, 1, d));
    }
    for (field, x) in [("site", "JP2"), ("product", "MOD")] {
        let mut o = order(2, "2027-01-01");
        o["batch"]["orders"][0]["context"][field] = json!(x);
        rejection(ready(), o);
    }
    let mut cmd = order(2, "2027-01-01");
    cmd["batch"]["orders"][0]
        .as_object_mut()
        .unwrap()
        .remove("context");
    rejection(ready(), cmd);
    for d in ["2028-02-29", "2099-12-31"] {
        let mut ok = ready();
        add(&mut ok, order(2, d));
        calc(&ok).unwrap();
    }
    let mut q = ready();
    add(&mut q, forecast(1, 1, "2026-01-01"));
    calc(&q).unwrap();
    rejection(
        q.clone(),
        json!({"type":"master_retire","id":"FIT1","reason":"廃止"}),
    );
    rejection(q.clone(), order(1, "2026-12-31"));
    add(&mut q, order(1, "2026-01-01"));
    calc(&q).unwrap();
}
#[test]
fn bulk_is_atomic_overlap_and_competing_change_block_approval() {
    for field in ["2026-12-31", "2027-02-29", "2100-01-01"] {
        let mut q = sample();
        q["events"][4]["package"]["windows"][0]["from"] = json!(field);
        assert!(calc(&q).is_err());
    }
    let mut q = sample();
    add(
        &mut q,
        json!({"type":"master_draft","id":"R3","reason":"別の変更","package":{"workers":[{"id":"B","skills":["T"]}]}}),
    );
    add(&mut q, json!({"type":"master_submit","id":"R3"}));
    add(
        &mut q,
        json!({"type":"master_review","id":"R3","approve":true,"reason":"確認"}),
    );
    calc(&q).unwrap();
    rejection(q, approve());
    for bad in [
        json!({"catalog":{"orders":[order(1,"2026-12-31")["batch"]["orders"][0]]}}),
        json!({"workers":[{"id":"Z","skills":[]},{"id":"Z","skills":[]}]}),
        sample()["events"][0]["package"].clone(),
        json!({"catalog":{"receipts":[{"lot":"X","item":"TERM","qty":1}]}}),
    ] {
        rejection(
            sample(),
            json!({"type":"master_draft","id":"R4","reason":"検査","package":bad}),
        );
    }
}
#[test]
fn reject_cycles_missing_children_nonmatching_inputs_or_wrong_pins() {
    for (ptr, value) in [
        ("/designs/0/parts/0/item", json!("FIN")),
        ("/designs/1/parts/0/child", json!(3)),
        ("/designs/1/parts/0/qty", json!(2)),
        ("/builds/1/children/0/revision", json!(1)),
        ("/builds/1/children/0/input", json!(0)),
        ("/builds/0/process_revision", json!(1)),
        ("/designs/0/parts/0/yield_bps", json!(0)),
        (
            "/designs/0/parts/0/alternatives",
            json!([{"item":"TERM","numerator":1,"denominator":1}]),
        ),
        (
            "/designs/0/parts/0/alternatives",
            json!([{"item":"CLIP","numerator":1,"denominator":0}]),
        ),
    ] {
        let mut q = sample();
        let mut path = &mut q["events"][4]["package"];
        let (pre, last) = ptr.rsplit_once('/').unwrap();
        path = path.pointer_mut(pre).unwrap();
        path[last] = value;
        assert!(calc(&q).is_err(), "accepted: {ptr}");
    }
}
#[test]
fn substitute_conversion_yield_and_one_rounding_use_actual_process_material() {
    let mut q = ready();
    let p = &mut q["events"][4]["package"];
    p["designs"][0]["parts"][1] = json!({"item":"CLIP","qty":3,"yield_bps":8000,"alternatives":[{"item":"TERM","numerator":2,"denominator":3}]});
    p["builds"].as_array_mut().unwrap().reverse();
    p["designs"].as_array_mut().unwrap().reverse();
    add(&mut q, forecast(2, 1, "2027-01-01"));
    let v = calc(&q).unwrap();
    assert_eq!(v["mrp"]["items"]["TERM"]["gross"], 4);
    assert_eq!(v["mrp"]["items"]["CLIP"]["gross"], 1);
    q["events"][4]["package"]["designs"][2]["parts"][1]["yield_bps"] = json!(6000);
    assert!(calc(&q).is_err());
}
#[test]
fn three_layers_net_each_leaf_once_and_do_not_buy_subassemblies() {
    for (rev, date, n, s) in [(1, "2026-01-01", 30, 0), (2, "2027-01-01", 40, 10)] {
        let mut q = ready();
        add(&mut q, forecast(rev, 10, date));
        let v = calc(&q).unwrap();
        assert_eq!(v["mrp"]["items"]["TERM"]["gross"], n);
        assert_eq!(
            v["mrp"]["items"]["SEAL"]["gross"]
                .as_u64()
                .unwrap_or_default(),
            s
        );
        for part in ["SUB", "MOD"] {
            assert_eq!(
                v["mrp"]["items"][part]["gross"]
                    .as_u64()
                    .unwrap_or_default(),
                0
            );
        }
        assert_eq!(v["state"]["lots"]["TERM01"]["reserved"], 0);
        assert_eq!(v["delivery"]["operations"].as_array().unwrap().len(), 30);
    }
}
