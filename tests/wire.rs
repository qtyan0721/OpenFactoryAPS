use serde_json::{json, Value};

fn sample() -> Vec<Value> {
    let v: Value = serde_json::from_str(include_str!("../examples/wire.json")).unwrap();
    v["events"].as_array().unwrap().clone()
}

fn run(events: &[Value]) -> Result<Value, String> {
    let req = json!({"schema":"aps.workshop.v1","seed":"line","method":"base","events":events});
    schedule_core::execute(&serde_json::to_vec(&req).unwrap())
}

#[test]
fn preview_reserves_without_consuming_or_recording_a_cut() {
    let mut cmds = sample()[..4].to_vec();
    let v = run(&cmds).unwrap();
    let st = &v["state"];
    let t = &st["tracking"];
    let plan = &t["wire_plans"]["MID1"];
    assert_eq!(plan["target"], 2);
    assert_eq!(plan["outputs"][1][0]["from"], 11305);
    assert_eq!(plan["outputs"][1][1]["to"], 21805);
    assert_eq!(plan["losses"].as_array().unwrap().len(), 2);
    assert_eq!(st["lots"]["REV1-1"]["reserved"], 1195);
    assert_eq!(st["lots"]["REV1-1"]["consumed"], 0);
    assert!(t["losses"]["MID1"].is_null());
    assert!(t["lengths"]["MID1-2"].is_null());
    cmds.push(json!({"type":"cancel","id":"MID1"}));
    let v = run(&cmds).unwrap();
    assert_eq!(v["state"]["lots"]["REV1-1"]["reserved"], 0);
    assert!(v["state"]["tracking"]["wire_plans"]["MID1"].is_null());
    assert!(v["state"]["lots"]["MID1-1"].is_null());
}

#[test]
fn both_reversed_cores_cover_their_original_range_exactly() {
    let v = run(&sample()).unwrap();
    let t = &v["state"]["tracking"];
    let cuts = &t["losses"]["MID1"];
    for (i, base) in [10000, 20000].iter().enumerate() {
        let spans = [
            (&t["lengths"]["MID1-3"][i], 805, 1300),
            (&cuts[1]["strands"][i], 1300, 1305),
            (&t["lengths"]["MID1-2"][i], 1305, 1805),
            (&cuts[0]["strands"][i], 1805, 1810),
            (&t["lengths"]["MID1-1"][i], 1810, 2000),
        ];
        for (s, a, b) in spans {
            assert_eq!(s["from"], base + a);
            assert_eq!(s["to"], base + b);
            assert_eq!(s["reverse"], true);
        }
        let l = &t["lengths"]["END1-1"][i];
        assert_eq!(l["from"], base + 1555);
        assert_eq!(l["to"], base + 1805);
        assert_eq!(l["grid"]["size"], 245);
        assert_eq!(t["losses"]["END1"][0]["strands"][i]["from"], base + 1553);
    }
    assert_eq!(v["state"]["lots"]["LEN1-1"]["material"]["qty"], 490);
}

#[test]
fn reject_invalid_intervals_and_stale_draws_without_saturating() {
    for (begin, length, kerf) in [
        (0, 0, 0),
        (5, 500, 5),
        (6, 1184, 5),
        (0, 1195, 0),
        (0, 1196, 0),
        (u64::MAX, 8, 0),
        (1, u64::MAX, 0),
        (0, 10, u64::MAX),
    ] {
        let mut cmds = sample();
        cmds[3]["order"]["job"] = json!({
            "kind":"cut", "begin":begin, "length":length, "kerf":kerf
        });
        assert!(run(&cmds[..4]).is_err());
    }
    let mut cmds = sample();
    cmds[3]["order"]["offset"] = json!(1);
    assert!(run(&cmds[..4]).is_err());
    cmds[3]["order"]["offset"] = json!(0);
    cmds[4]["offsets"]["REV1-1"] = json!(1);
    assert!(run(&cmds[..5]).is_err());
}

#[test]
fn rewind_only_unreserved_remainder_and_reverse_twice() {
    let mut cmds = sample();
    cmds[0]["order"]["lot"] = json!("RED-01");
    cmds[0]["order"]["offset"] = json!(2000);
    cmds[1]["offsets"] = json!({"RED-01":2000});
    cmds[2]["counts"][0]["good"] = json!(1000);
    let v = run(&cmds[..3]).unwrap();
    let s = &v["state"]["tracking"]["lengths"]["REV1-1"][0];
    assert_eq!(s["from"], 12000);
    assert_eq!(s["to"], 13000);
    assert_eq!(s["reverse"], true);
    cmds[3]["order"]["job"] = json!({"kind":"reverse"});
    cmds[3]["order"]["code"] = json!("W-REV1");
    cmds[3]["order"]["lane"] = json!(7);
    cmds[3]["order"]["minutes"] = json!(10);
    let v = run(&cmds[..5]).unwrap();
    let s = &v["state"]["tracking"]["lengths"]["MID1-1"][0];
    assert!(s.get("reverse").is_none());
    assert_eq!(s["from"], 12000);
    assert_eq!(s["to"], 13000);
    assert_eq!(v["state"]["masters"]["W-REV1"].as_array().unwrap().len(), 1);
}

#[test]
fn incompatible_master_and_reserved_or_unreleased_stock_are_blocked() {
    let mut cmds = sample();
    cmds[3]["order"]["code"] = json!("GAT");
    assert!(run(&cmds[..4]).is_err());
    cmds = sample();
    cmds[2]["counts"] = json!([{"hold":1195,"good":0,"scrap":0}]);
    assert!(run(&cmds[..4]).is_err());
    cmds = sample();
    cmds[3]["order"]["lot"] = json!("C1-2");
    assert!(run(&[cmds[0].clone(), cmds[3].clone()]).is_err());
    let change = json!({"type":"revise","id":"REV1","revision":1,"inputs":["C1-2"],"due":200});
    assert!(run(&[cmds[0].clone(), change]).is_err());
}

#[test]
fn scale_rejects_a_cut_with_an_unresolvable_source_interval() {
    let mut cmds = sample();
    cmds[6]["order"]["job"]["length"] = json!(2000);
    cmds[8]["counts"][0]["good"] = json!(2000);
    cmds[9]["order"]["job"] = json!({"kind":"cut","begin":0,"length":1,"kerf":0});
    assert!(run(&cmds[..9]).is_ok());
    assert!(run(&cmds[..10]).unwrap_err().contains("1mm"));
}

#[test]
fn twist_allowance_is_per_core_and_requires_opt_in() {
    let mut v: Value = serde_json::from_str(include_str!("../examples/line.json")).unwrap();
    let events = v["events"].as_array_mut().unwrap();
    events[0]["spec"]["inputs"][0]["qty"] = json!(2100);
    let eval = |v: &Value| schedule_core::execute(&serde_json::to_vec(v).unwrap());
    assert!(eval(&v).is_err());
    v["events"][0]["spec"]["wire"] = json!("scale");
    let z = eval(&v).unwrap();
    let t = &z["state"]["tracking"];
    assert_eq!(t["lengths"]["S1-1"][0]["to"], 10840);
    assert_eq!(t["lengths"]["S1-2"][0]["to"], 20800);
    assert_eq!(t["lengths"]["C1-2"][0]["from"], 10845);
    assert_eq!(t["lengths"]["C1-2"][0]["to"], 12100);
    v["events"][0]["spec"]["wire"] = json!("reverse");
    assert!(eval(&v).is_err());
}
