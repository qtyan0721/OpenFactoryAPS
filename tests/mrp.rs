use serde_json::{json, Value};

fn sample() -> Value {
    serde_json::from_str(include_str!("../examples/mrp.json")).unwrap()
}
fn run(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn event(v: &mut Value, cmd: Value) {
    v["events"].as_array_mut().unwrap().push(cmd);
}
fn seed() -> Value {
    json!({"schema":"aps.workshop.v1","seed":"mrp","events":[],"method":"base"})
}
fn plan(demands: Value) -> Value {
    json!({"type":"mrp_plan","plan":{"demands":demands,"policies":[]}})
}
fn direct(id: &str, item: &str, qty: u64, due: u64) -> Value {
    json!({"kind":"item","id":id,"item":item,"qty":qty,"due":due})
}
fn receive(id: &str, lot: &str, qty: u64, at: u64) -> Value {
    json!({"type":"mrp_receive","id":id,"lot":lot,"qty":qty,"at":at})
}
fn failed(v: &Value, cmd: Value) {
    let mut invalid = v.clone();
    event(&mut invalid, cmd);
    assert!(run(&invalid).is_err(), "{invalid}");
}

#[test]
fn pinned_route_uses_only_external_ports_and_does_not_reserve() {
    let v = run(&seed()).unwrap();
    assert_eq!(v["mrp"], run(&sample()).unwrap()["mrp"]);
    let m = &v["mrp"]["items"];
    assert_eq!(m.as_object().unwrap().len(), 4);
    assert_eq!(m["BLUE"]["gross"], 7000);
    assert_eq!(m["BLUE"]["suggested"], 0);
    assert_eq!(m["CASE"]["gross"], 7);
    let red = &m["RED"]["rows"][1];
    assert_eq!(red["need"], 180);
    assert_eq!(red["release"], 90);
    assert_eq!(red["gross"], 4000);
    assert_eq!(red["balance"], -1000);
    assert_eq!(red["net"], 1500);
    assert_eq!(red["suggested"], 2000);
    assert_eq!(red["projected"], 1000);
    assert_eq!(red["single_lot_risk"], true);
    assert_eq!(m["RED"]["rows"][2]["incoming"], 4000);
    assert_eq!(m["RED"]["suggested"], 2000);
    let term = &m["TERM"]["rows"];
    assert_eq!(term[1]["release"], -30);
    assert_eq!(term[1]["needs"][0]["slot"], "T");
    assert_eq!(term[1]["net"], 8);
    assert_eq!(term[3]["balance"], -12);
    assert_eq!(term[3]["net"], 4);
    assert_eq!(term[3]["projected"], 8);
    assert_eq!(v["state"]["lots"]["R-01"]["reserved"], 0);
    assert_eq!(v["state"]["work"], json!([]));
}

#[test]
fn trial_does_not_persist_and_cannot_mix_other_previews() {
    let mut v = seed();
    let before = run(&v).unwrap();
    v["mrp_preview"] = plan(json!([direct("NEED", "TERM", 30, 30)]))["plan"].clone();
    let trial = run(&v).unwrap();
    assert_eq!(before["state"], trial["state"]);
    assert_eq!(trial["revision"], 0);
    assert_eq!(trial["mrp"]["trial"], true);
    assert_eq!(trial["mrp"]["items"]["TERM"]["suggested"], 20);
    v["preview"] = json!({});
    assert!(run(&v).is_err());
}

#[test]
fn incoming_on_due_counts_once_later_receipts_cannot_cover_earlier_demand() {
    let mut v = seed();
    event(
        &mut v,
        plan(json!([
            direct("A", "TERM", 12, 360),
            direct("B", "TERM", 6, 360)
        ])),
    );
    let m = run(&v).unwrap();
    let row = &m["mrp"]["items"]["TERM"]["rows"][0];
    assert_eq!(row["gross"], 18);
    assert_eq!(row["incoming"], 6);
    assert_eq!(row["suggested"], 2);
    assert_eq!(row["needs"].as_array().unwrap().len(), 2);
    event(
        &mut v,
        json!({"type":"mrp_reschedule","id":"IN-002","at":361}),
    );
    assert_eq!(run(&v).unwrap()["mrp"]["items"]["TERM"]["suggested"], 8);
    event(&mut v, receive("IN-002", "T-02", 2, 330));
    let m = run(&v).unwrap();
    assert_eq!(m["mrp"]["items"]["TERM"]["free"], 12);
    assert_eq!(m["mrp"]["items"]["TERM"]["suggested"], 6);
    assert_eq!(m["mrp"]["items"]["RED"]["overdue"], 4000);
    assert_eq!(m["mrp"]["items"]["RED"]["rows"], json!([]));
    event(
        &mut v,
        json!({"type":"mrp_reschedule","id":"IN-002","at":360}),
    );
    assert_eq!(run(&v).unwrap()["mrp"]["items"]["TERM"]["suggested"], 2);
    event(&mut v, json!({"type":"mrp_cancel","id":"IN-002"}));
    let result = run(&v).unwrap();
    assert_eq!(result["mrp"]["items"]["TERM"]["suggested"], 6);
    assert_eq!(result["state"]["lots"]["T-02"]["counts"]["good"], 2);
    failed(&v, receive("IN-002", "T-03", 1, 400));
    failed(
        &v,
        json!({"type":"mrp_supply","id":"IN-002","item":"TERM","at":400,"qty":9}),
    );
}

#[test]
fn actual_receipts_reject_duplicate_overdelivery_backdating_and_pre_receipt_start() {
    let mut v = seed();
    failed(&v, receive("IN-001", "R-01", 10, 30));
    failed(&v, receive("IN-001", "R-02", 4001, 30));
    failed(&v, receive("IN-001", "R-02", 0, 30));
    failed(&v, receive("UNKNOWN", "R-02", 1, 30));
    event(&mut v, receive("IN-001", "R-02", 2500, 30));
    failed(&v, receive("IN-001", "R-03", 1501, 40));
    failed(&v, receive("IN-001", "R-03", 1500, 29));
    event(&mut v, receive("IN-001", "R-03", 1500, 40));
    let m = run(&v).unwrap();
    assert_eq!(m["mrp"]["items"]["RED"]["free"], 7000);
    assert_eq!(m["state"]["mrp"]["supplies"]["IN-001"]["remaining"], 0);
    failed(&v, json!({"type":"mrp_cancel","id":"IN-001"}));
    event(
        &mut v,
        json!({"type":"plan","id":"W","ticket":"A","code":"BUNDLE","revision":1,"inputs":["R-03","B-01"],"due":100}),
    );
    failed(&v, json!({"type":"start","id":"W","at":39}));
    event(&mut v, json!({"type":"start","id":"W","at":40}));
    assert_eq!(run(&v).unwrap()["mrp"]["items"]["RED"]["free"], 6000);
}

#[test]
fn confirmed_demand_transfers_to_lot_reservations_exactly_once() {
    let mut v = sample();
    v["events"][1]["plan"]["demands"][0]["sets"] = json!(2);
    let mut cmd = json!({"type":"import","batch":{"orders":[{"id":"H101","ticket":"T","route":"HNS","revision":1,"sets":2,"due":241,"not_before":0,
        "lots":{"R":"R-01","B":"B-01","T":"T-01","C":"C-01"}}]}});
    failed(&v, cmd.clone());
    cmd["batch"]["orders"][0]["due"] = json!(240);
    let mut trial = v.clone();
    trial["preview"] = cmd["batch"].clone();
    event(&mut v, cmd);
    let out = run(&v).unwrap();
    assert_eq!(run(&trial).unwrap()["mrp"], out["mrp"]);
    assert_eq!(
        out["state"]["mrp"]["plan"]["demands"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(out["state"]["work"].as_array().unwrap().len(), 6);
    let red = &out["mrp"]["items"]["RED"];
    assert_eq!(red["gross"], 3000);
    assert_eq!(red["reserved"], 2000);
    assert_eq!(red["free"], 1000);
    assert_eq!(red["suggested"], 0);
    failed(&v, v["events"][1].clone());
    event(&mut v, json!({"type":"start","id":"H101-1-G","at":0}));
    let w = run(&v).unwrap();
    let red = &w["mrp"]["items"]["RED"];
    assert_eq!(red["reserved"], 1000);
    assert_eq!(red["free"], 1000);
}

#[test]
fn pending_free_output_replaced_by_actual_result_and_held_stock_excluded() {
    let mut v = seed();
    event(
        &mut v,
        json!({"type":"plan","id":"G","ticket":"T","code":"BUNDLE","revision":1,"inputs":["R-01","B-01"],"due":120}),
    );
    event(&mut v, plan(json!([direct("D", "PAIR", 1000, 30)])));
    let p = run(&v).unwrap();
    let m = &p["mrp"]["items"]["PAIR"];
    assert_eq!(m["rows"][0]["incoming"], 1000);
    assert_eq!(m["rows"][0]["receipts"][0]["kind"], "work");
    assert_eq!(m["suggested"], 0);
    event(&mut v, json!({"type":"start","id":"G","at":0}));
    event(&mut v, json!({"type":"forecast","id":"G","eta":31}));
    assert_eq!(run(&v).unwrap()["mrp"]["items"]["PAIR"]["suggested"], 1000);
    event(
        &mut v,
        json!({"type":"finish","id":"G","at":30,"counts":[{"good":0,"hold":1000,"scrap":0}]}),
    );
    let p = run(&v).unwrap();
    assert_eq!(p["mrp"]["items"]["PAIR"]["held"], 1000);
    assert_eq!(p["mrp"]["items"]["PAIR"]["suggested"], 1000);
    event(
        &mut v,
        json!({"type":"disposition","lot":"G-1","at":35,"good":1000,"scrap":0,"reason":"OK"}),
    );
    assert_eq!(run(&v).unwrap()["mrp"]["items"]["PAIR"]["suggested"], 0);
}

#[test]
fn safety_moq_rounding_and_signed_dates() {
    let mut v = seed();
    event(
        &mut v,
        json!({"type":"mrp_plan","plan":{
        "policies":[{"item":"TERM","lead":44640,"safety":11,"min":11,"multiple":5}],
        "demands":[direct("A","TERM",12,50)]}}),
    );
    let r = run(&v).unwrap();
    let rows = &r["mrp"]["items"]["TERM"]["rows"];
    assert_eq!(rows[0]["net"], 1);
    assert_eq!(rows[0]["suggested"], 15);
    assert_eq!(rows[0]["release"], -44640);
    assert_eq!(rows[1]["net"], 0);
    assert_eq!(rows[1]["projected"], 13);
    let mut early = sample();
    early["events"][1]["plan"]["demands"][0]["due"] = json!(10);
    let w = run(&early).unwrap();
    let row = &w["mrp"]["items"]["RED"]["rows"][0];
    assert_eq!(row["at"], 0);
    assert_eq!(row["need"], -50);
    assert_eq!(row["release"], -140);
}

#[test]
fn branching_route_allows_forward_refs_and_buys_shared_parent_once() {
    let mut v = sample();
    v["events"][0]["batch"]["masters"] = json!([
        {"code":"CUT","revision":1,"kind":"split","name":"切断","machine":"MC03","minutes":10,
        "inputs":[{"item":"RED","qty":100}],"outputs":[{"item":"RED","qty":40},{"item":"RED","qty":60}]},
        {"code":"A","revision":1,"kind":"inspect","name":"検査","machine":"MC07","minutes":8,
        "inputs":[{"item":"RED","qty":40}],"outputs":[{"item":"RED","qty":40}]},
        {"code":"B","revision":1,"kind":"process","name":"加工","machine":"MC08","minutes":25,
        "inputs":[{"item":"RED","qty":60}],"outputs":[{"item":"RED","qty":60}]}
    ]);
    v["events"][0]["batch"]["routes"][0]["steps"] = json!([
        {"key":"INS","code":"A","revision":1,"sources":["S.1"]},
        {"key":"LONG","code":"B","revision":1,"sources":["S.2"]},
        {"key":"S","code":"CUT","revision":1,"sources":["@R"]}]);
    let r = run(&v).unwrap();
    let m = &r["mrp"]["items"]["RED"];
    assert_eq!(m["gross"], 700);
    assert_eq!(m["rows"][1]["need"], 205);
    assert_eq!(m["rows"][1]["gross"], 400);
}

#[test]
fn stalled_firm_lot_keeps_other_stock_visible_regardless_of_lot_order() {
    let mut v = sample();
    v["events"][1]["plan"]["demands"] = json!([]);
    event(
        &mut v,
        json!({"type":"import","batch":{"orders":[{"id":"X","ticket":"X","route":"HNS","revision":1,"sets":1,"not_before":0,"due":240,"lots":{"R":"R-01","B":"B-01","C":"C-01","T":"T-01"}}]}}),
    );
    event(&mut v, json!({"type":"start","id":"X-1-G","at":0}));
    event(
        &mut v,
        json!({"type":"finish","id":"X-1-G","at":30,"counts":[{"good":0,"hold":1000,"scrap":0}]}),
    );
    event(&mut v, plan(json!([direct("A", "FIN", 1, 200)])));
    for name in ["AAA", "ZZZ"] {
        let mut trial = v.clone();
        event(
            &mut trial,
            json!({"type":"receive","lot":name,"material":{"item":"2芯束線","unit":"mm","qty":500}}),
        );
        let out = run(&trial).unwrap();
        let m = &out["mrp"]["items"]["PAIR"];
        assert_eq!(m["shortages"]["X-1-G-1"], 1000);
        assert_eq!(m["free"], 500);
        assert_eq!(m["held"], 1000);
        assert_eq!(out["mrp"]["items"]["FIN"]["suggested"], 1);
    }
}

#[test]
fn a_long_lot_cannot_meet_two_demands_twice() {
    let mut v = sample();
    v["events"].as_array_mut().unwrap().truncate(2);
    v["events"][1]["plan"]["demands"][0]["sets"] = json!(3);
    v["events"][1]["plan"]["policies"] = json!([]);
    for (lot, qty) in [("R2", 2000), ("R3", 1000)] {
        event(
            &mut v,
            json!({"type":"receive","lot":lot,"material":{"item":"赤線","unit":"mm","qty":qty}}),
        );
    }
    let m = run(&v).unwrap();
    let item = &m["mrp"]["items"]["RED"];
    assert_eq!(item["suggested"], 0);
    assert_eq!(item["rows"][0]["single_lot_risk"], false);
    assert_eq!(item["rows"][1]["single_lot_risk"], true);
}

#[test]
fn old_named_recipe_requires_a_catalog_code_for_raw_materials_only_at_mrp_time() {
    let mut v = json!({"schema":"aps.workshop.v1","seed":"blank","method":"base","events":[
        {"type":"master","previous":0,"spec":{"code":"P","name":"加工","kind":"process","lane":7,"minutes":10,
          "inputs":[{"item":"素材","qty":1,"unit":"個"}],"outputs":[{"item":"製品","qty":1,"unit":"個"}]}},
        {"type":"import","batch":{"items":[{"code":"FIN","name":"製品","unit":"個"}],
          "routes":[{"code":"R","revision":1,"name":"経路","steps":[{"key":"A","code":"P","revision":1,"sources":["@M"]}]}]}}
    ]});
    let cmd = plan(json!([{"kind":"route","id":"D","route":"R","revision":1,"sets":1,"due":50}]));
    assert!(run(&v).is_ok());
    failed(&v, cmd.clone());
    v["mrp_preview"] = cmd["plan"].clone();
    assert!(run(&v).unwrap_err().contains("素材"));
    event(
        &mut v,
        json!({"type":"import","batch":{"items":[{"code":"MAT","name":"素材","unit":"個"}]}}),
    );
    assert_eq!(run(&v).unwrap()["mrp"]["items"]["MAT"]["gross"], 1);
}

#[test]
fn strict_validation_of_demand_policy_and_supply() {
    let v = seed();
    let valid = sample()["events"][1].clone();
    for (path, x) in [
        ("/demands/0/revision", json!(0)),
        ("/demands/0/revision", json!(2)),
        ("/demands/0/id", json!("H102")),
        ("/demands/0/sets", json!(161)),
        ("/demands/0/due", json!(44641)),
        ("/demands/0/due", json!(0)),
        ("/policies/0/multiple", json!(0)),
        ("/policies/0/min", json!(0)),
        ("/policies/0/item", json!("BLUE")),
        ("/policies/0/lead", json!(44641)),
        ("/policies/0/safety", json!(1_000_000_001)),
        ("/policies/0/item", json!("MISSING")),
        ("/demands/0/sets", json!(-1)),
        ("/demands/0/sets", json!(4.5)),
    ] {
        let mut cmd = valid.clone();
        *cmd["plan"].pointer_mut(path).unwrap() = x;
        failed(&v, cmd);
    }
    failed(&v, plan(json!([direct("X", "MISSING", 1, 0)])));
    failed(&v, plan(json!([direct("X", "TERM", 0, 0)])));
    failed(&v, plan(json!([direct("X", "TERM", 1, 44641)])));
    failed(&v, plan(json!([direct("X", "TERM", 1_000_000_001, 0)])));
    let direct_rows: Vec<Value> = (0..65)
        .map(|i| direct(&format!("D{i}"), "TERM", 1, 100))
        .collect();
    failed(&v, plan(json!(direct_rows)));
    failed(
        &v,
        json!({"type":"mrp_supply","id":"IN-001","item":"TERM","qty":10,"at":0}),
    );
    failed(
        &v,
        json!({"type":"mrp_supply","id":"IN-003","item":"TERM","qty":0,"at":0}),
    );
    failed(
        &v,
        json!({"type":"mrp_supply","id":"IN-003","item":"TERM","qty":1,"at":44641}),
    );
    failed(
        &v,
        json!({"type":"mrp_receive","id":"IN-002","lot":"T","qty":1,"at":0,"item":"BLUE"}),
    );
}
