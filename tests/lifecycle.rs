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

fn amendment(id: &str, package: Value) -> Vec<Value> {
    vec![
        json!({"type":"master_draft","id":id,"reason":"切替","package":package}),
        json!({"type":"master_submit","id":id}),
        json!({"type":"master_review","id":id,"approve":true,"reason":"照合済み"}),
    ]
}
fn apply_all(q: &mut Value, events: Vec<Value>) {
    q["events"].as_array_mut().unwrap().extend(events);
}

#[test]
fn planning_controls_cannot_erase_or_edit_approved_rows() {
    let mut q = ready();
    let mut rules = calc(&q).unwrap()["state"]["rules"].clone();
    for path in ["/workers", "/processes"] {
        let mut edit = rules.clone();
        edit.pointer_mut(path)
            .unwrap()
            .as_array_mut()
            .unwrap()
            .remove(0);
        rejection(q.clone(), json!({"type":"rules","rules":edit}));
    }
    let mut changed = rules.clone();
    changed["workers"][0]["skills"] = json!(["OTHER"]);
    rejection(q.clone(), json!({"type":"rules","rules":changed}));
    let mut changed = rules.clone();
    changed["processes"][0]["tool"] = json!("OTHER");
    rejection(q.clone(), json!({"type":"rules","rules":changed}));
    add(&mut q, order(1, "2026-12-31"));
    rules["overrides"] = json!([{"id":"J1-1-P3","worker":"A","earliest":60}]);
    rules["workers"].as_array_mut().unwrap().reverse();
    add(&mut q, json!({"type":"rules","rules":rules}));
    let v = calc(&q).unwrap();
    assert_eq!(v["state"]["rules"]["overrides"][0]["worker"], "A");
    apply_all(
        &mut q,
        amendment(
            "Z",
            json!({"workers":[{"id":"A","skills":["CRIMP1","OTHER"]}]}),
        ),
    );
    let v = calc(&q).unwrap();
    assert!(v["plan_history"]["undo"].is_null());
    assert_eq!(v["state"]["rules"]["workers"][1]["skills"][1], "OTHER");
}

#[test]
fn shorten_and_replace_only_on_approval_keep_existing_orders() {
    let mut q = sample();
    for i in 0..2 {
        q["events"][0]["package"]["windows"][i]["to"] = json!("2099-12-31");
    }
    let p = &mut q["events"][4]["package"];
    p["shorten"] = json!([{"id":"HAR1","to":"2026-12-31"},{"id":"FIT1","to":"2026-12-31"}]);
    let mut bad = q.clone();
    bad["events"][4]["package"]["shorten"][1]["to"] = json!("2027-01-01");
    assert!(calc(&bad).is_err());
    add(&mut q, order(1, "2027-01-01"));
    let before = calc(&q).unwrap();
    assert_eq!(
        before["state"]["control"]["windows"]["FIT1"]["to"],
        "2099-12-31"
    );
    add(&mut q, approve());
    add(&mut q, order(2, "2027-01-01"));
    let after = calc(&q).unwrap();
    assert_eq!(
        after["state"]["control"]["windows"]["FIT1"]["to"],
        "2026-12-31"
    );
    assert_eq!(
        after["state"]["catalog"]["orders"]["J1"],
        before["state"]["catalog"]["orders"]["J1"]
    );
    assert_eq!(after["state"]["lots"]["TERM01"]["reserved"], 7);
    for to in ["2026-02-29", "2025-12-31", "2026-12-31", "2027-01-02"] {
        rejection(
            q.clone(),
            amendment("Z", json!({"shorten":[{"id":"HAR1","to":to}]})).remove(0),
        );
    }
    let mut q = ready();
    add(&mut q, forecast(1, 1, "2026-12-31"));
    rejection(
        q,
        amendment("Z", json!({"shorten":[{"id":"HAR1","to":"2026-12-30"}]})).remove(0),
    );
}

#[test]
fn machine_shifts_are_code_based_protected_and_atomic() {
    let mut q = ready();
    let pack = json!({"calendars":[{"machine":"MC06","shifts":[[60,240],[300,540]]}]});
    apply_all(&mut q, amendment("CAL", pack));
    add(&mut q, order(2, "2027-01-01"));
    let v = calc(&q).unwrap();
    let mut rules = v["state"]["rules"].clone();
    assert_eq!(rules["shifts"][0]["lane"], 5);
    assert_eq!(v["schedule"][0]["a"], 60);
    rules["shifts"][0]["start"] = json!(0);
    rejection(q.clone(), json!({"type":"rules","rules":rules}));
    for row in [
        json!({"machine":"XX","shifts":[[0,30]]}),
        json!({"machine":"MC06","shifts":[[0,200],[199,300]]}),
        json!({"machine":"MC06","shifts":[[0,1441]]}),
        json!({"machine":"MC06","shifts":[]}),
    ] {
        rejection(
            q.clone(),
            amendment("BAD", json!({"calendars":[row]})).remove(0),
        );
    }
    apply_all(
        &mut q,
        amendment(
            "CAL2",
            json!({"calendars":[{"machine":"MC06","shifts":[[90,540]]}]}),
        ),
    );
    assert_eq!(calc(&q).unwrap()["schedule"][0]["a"], 90);
}

#[test]
fn a_second_shortening_invalidates_the_earlier_preview() {
    let mut q = ready();
    let mut old = amendment(
        "EARLY",
        json!({"shorten":[{"id":"HAR1","to":"2026-06-30"}]}),
    );
    let review = old.pop().unwrap();
    apply_all(&mut q, old);
    apply_all(
        &mut q,
        amendment(
            "FIRST",
            json!({"shorten":[{"id":"HAR1","to":"2026-09-30"}]}),
        ),
    );
    calc(&q).unwrap();
    rejection(q, review);
}

#[test]
fn mixed_bom_uses_free_stock_once_and_firms_without_doubling_demand() {
    let mut q = ready();
    let mut plan = forecast(1, 1, "2026-12-31");
    plan["plan"]["demands"]
        .as_array_mut()
        .unwrap()
        .push(forecast(2, 1, "2027-01-01")["plan"]["demands"][0].clone());
    add(&mut q, plan);
    let v = calc(&q).unwrap();
    assert_eq!(v["mrp"]["items"]["TERM"]["gross"], 7);
    assert_eq!(v["state"]["lots"]["TERM01"]["reserved"], 0);
    add(&mut q, order(1, "2026-12-31"));
    let v = calc(&q).unwrap();
    assert_eq!(v["state"]["lots"]["TERM01"]["reserved"], 3);
    assert_eq!(
        v["state"]["mrp"]["plan"]["demands"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    add(&mut q, order(2, "2027-01-01"));
    let v = calc(&q).unwrap();
    assert_eq!(v["state"]["lots"]["TERM01"]["reserved"], 7);
    assert_eq!(v["state"]["lots"]["TERM01"]["consumed"], 0);
    assert_eq!(v["state"]["lots"]["SEAL01"]["reserved"], 1);
    assert_eq!(v["state"]["mrp"]["plan"]["demands"], json!([]));
    let mut short = ready();
    let mut o = order(2, "2027-01-01");
    o["batch"]["orders"][0]["sets"] = json!(9);
    rejection(short.clone(), o);
    add(&mut short, forecast(2, 10, "2027-01-01"));
    let v = calc(&short).unwrap();
    for (k, n) in [("TERM", 5), ("SEAL", 2)] {
        assert_eq!(v["mrp"]["items"][k]["suggested"], n);
    }
}

#[test]
fn first_staffing_policy_needs_consent_and_return_does_not_change_scoring() {
    let mut q = ready();
    let mut p = json!({"workers":[{"id":"OUT","skills":["OTHER"],"profile":{"wage":2000}}]});
    rejection(q.clone(), amendment("PAY", p.clone()).remove(0));
    p["enable_labor"] = json!(true);
    let mut changes = amendment("PAY", p);
    let approve = changes.pop().unwrap();
    apply_all(&mut q, changes);
    let before = calc(&q).unwrap();
    assert!(before["state"]["rules"]["labor"].is_null());
    let mut returned = q.clone();
    let mut no = approve.clone();
    no["approve"] = json!(false);
    add(&mut returned, no);
    assert_eq!(
        calc(&returned).unwrap()["state"]["rules"],
        before["state"]["rules"]
    );
    add(&mut q, approve);
    let approved = calc(&q).unwrap();
    assert_eq!(approved["state"]["rules"]["labor"]["late"], 100);
    apply_all(
        &mut q,
        amendment(
            "PAY2",
            json!({"workers":[{"id":"OUT","skills":["OTHER"],"profile":{"wage":2500}}]}),
        ),
    );
    let next = calc(&q).unwrap();
    assert_eq!(
        next["state"]["rules"]["labor"],
        approved["state"]["rules"]["labor"]
    );
    q["recorded"] = json!(q["events"].as_array().unwrap().len());
    assert_eq!(calc(&q).unwrap(), next);
}
