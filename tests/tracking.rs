use serde_json::{json, Value};
fn eval(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn example() -> Value {
    serde_json::from_str(include_str!("../examples/line.json")).unwrap()
}
fn run(events: &[Value]) -> Result<Value, String> {
    eval(&json!({"schema":"aps.workshop.v1","method":"base","seed":"line","events":events}))
}
fn order(action: &str, id: &str, inputs: Vec<&str>) -> Value {
    json!({"type":"unit_order","order":{"serial":"SN-1001","action":action,"id":id,"due":250,"inputs":inputs,"reason":"端子の交換"}})
}
fn remove() -> Value {
    order("disassemble", "R1", vec![])
}
fn install(lot: &str) -> Value {
    order("rebuild", "A2", vec!["R1-1", "R1-2", lot])
}
fn good(q: u64) -> Value {
    json!({"good":q,"hold":0,"scrap":0})
}
fn taken_apart() -> Vec<Value> {
    vec![
        remove(),
        json!({"type":"start","id":"R1","at":75}),
        json!({"type":"finish","id":"R1","at":85,"counts":[good(800),good(800),good(1)]}),
    ]
}
fn rebuilt() -> Vec<Value> {
    let mut events = taken_apart();
    events.extend([
        install("PIN-B"),
        json!({"type":"start","id":"A2","at":85,"offsets":{"R1-1":0,"R1-2":0}}),
        json!({"type":"finish","id":"A2","at":105,"counts":[good(1)]}),
    ]);
    events
}
#[test]
fn both_strands_keep_each_cut_position_without_double_counting_the_bundle() {
    let v = run(&[]).unwrap();
    assert_eq!(v["state"], eval(&example()).unwrap()["state"]);
    let l = &v["state"]["lots"];
    let t = &v["state"]["tracking"];
    assert_eq!(l["RED-01"]["consumed"], 2000);
    assert_eq!(l["G1-1"]["consumed"], 2000);
    assert_eq!(l["C1-2"]["material"]["qty"], 1195);
    assert_eq!(t["losses"]["C1"][0]["from"], 800);
    assert_eq!(t["losses"]["C1"][0]["to"], 805);
    for (k, origin) in [10000, 20000].iter().enumerate() {
        assert_eq!(t["lengths"][format!("S1-{}", k + 1)][0]["from"], *origin);
        assert_eq!(t["losses"]["C1"][0]["strands"][k]["from"], origin + 800);
        assert_eq!(t["lengths"]["C1-2"][k]["from"], origin + 805);
        assert_eq!(t["lengths"]["C1-2"][k]["to"], origin + 2000);
    }
}
#[test]
fn offsets_are_compared_at_start_even_when_two_reels_use_different_origins() {
    let mut v = example();
    let events = v["events"].as_array_mut().unwrap();
    let i = events.iter().position(|c| c["type"] == "start").unwrap();
    events[i]["offsets"]["RED-01"] = json!(1);
    assert!(eval(&v).unwrap_err().contains("位置"));
    assert!(run(&[json!({"type":"register_coil","lot":"RED-01","origin":0})]).is_err());
}
#[test]
fn malformed_cuts_fail_before_a_lot_is_reserved() {
    for kerf in [0, 4, 6, u64::MAX] {
        let mut v = example();
        v["events"][1]["spec"]["kerf"] = json!(kerf);
        assert!(eval(&v).is_err());
    }
    let mut v = example();
    v["events"][0]["spec"]["kerf"] = json!(2);
    assert!(eval(&v).is_err());
    let mut v = example();
    v["events"][2]["spec"]["outputs"]
        .as_array_mut()
        .unwrap()
        .reverse();
    assert!(eval(&v).unwrap_err().contains("芯線"));
}
#[test]
fn mixed_quality_on_a_continuous_piece_does_not_invent_coordinates() {
    let mut v = example();
    let events = v["events"].as_array_mut().unwrap();
    let ev = events
        .iter_mut()
        .find(|c| c["id"] == "C1" && c["type"] == "finish")
        .unwrap();
    ev["counts"][1] = json!({"good":1100,"hold":95,"scrap":0});
    assert!(eval(&v).unwrap_err().contains("全長"));
}
#[test]
fn second_draw_and_second_cut_have_local_and_absolute_positions() {
    let mut events = vec![];
    let spec = json!({"code":"TRIM","kind":"split","minutes":10,"name":"追加切断","lane":2,"kerf":3,
        "inputs":[{"item":"赤線","unit":"mm","qty":500}],
        "outputs":[{"item":"赤線","unit":"mm","qty":250},{"item":"赤線","unit":"mm","qty":247}]});
    events.push(json!({"type":"master","previous":0,"spec":spec}));
    for (id, offset, at) in [("X", 2000, 80), ("Y", 2500, 90)] {
        events.push(json!({"type":"plan","code":"TRIM","id":id,"ticket":"WO","revision":1,"due":190,"inputs":["RED-01"]}));
        let mut stale = events.clone();
        stale.push(json!({"type":"start","id":id,"at":at,"offsets":{"RED-01":0}}));
        assert!(run(&stale).is_err());
        events.push(json!({"type":"start","id":id,"at":at,"offsets":{"RED-01":offset}}));
        events.push(json!({"type":"finish","id":id,"at":at+10,"counts":[good(250),good(247)]}));
    }
    let v = run(&events).unwrap();
    let t = &v["state"]["tracking"];
    assert_eq!(t["losses"]["Y"][0]["from"], 2750);
    assert_eq!(t["lengths"]["Y-2"][0]["from"], 12753);
    assert_eq!(t["lengths"]["Y-2"][0]["to"], 13000);
}

#[test]
fn serial_history_is_append_only_and_preserves_part_identity() {
    let mut events = rebuilt();
    let state = run(&events).unwrap()["state"].clone();
    let t = &state["tracking"];
    assert_eq!(t["units"]["SN-1001"].as_array().unwrap().len(), 3);
    assert_eq!(t["lengths"]["R1-1"], t["lengths"]["S1-1"]);
    assert_eq!(
        t["parts"]["A2"][0]["identity"],
        t["parts"]["A1"][0]["identity"]
    );
    assert_eq!(t["parts"]["A2"][2]["substitute"], true);
    assert_eq!(state["lots"]["R1-3"]["consumed"], 0);
    assert_eq!(state["lots"]["PIN-B"]["consumed"], 1);
    events.extend([
        order("disassemble", "R2", vec![]),
        json!({"type":"start","id":"R2","at":105}),
    ]);
    let s = run(&events).unwrap()["state"].clone();
    assert_eq!(s["lots"]["R2-3"]["material"]["item"], "端子B");
    assert_eq!(s["tracking"]["recovered"]["R2-3"], "PIN-B#1");
}
#[test]
fn duplicate_dismantle_and_revision_bypass_are_rejected() {
    assert!(run(&[install("PIN-A")]).is_err());
    assert!(run(&[remove(), order("disassemble", "R2", vec![])]).is_err());
    assert!(run(&[
        remove(),
        json!({"type":"revise","id":"R1","revision":1,"inputs":["A1-1"],"due":270})
    ])
    .is_err());
    let v = run(&[remove(), json!({"type":"cancel","id":"R1"})]).unwrap();
    assert_eq!(v["state"]["lots"]["A1-1"]["reserved"], 0);
    assert_eq!(
        v["state"]["tracking"]["units"]["SN-1001"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
#[test]
fn alternative_is_valid_only_for_its_port_and_requires_a_reason() {
    let mut missing = install("PIN-B");
    missing["order"]["reason"] = json!("");
    for bad in [
        missing,
        install("PIN-C"),
        order("rebuild", "A2", vec!["R1-2", "R1-1", "PIN-B"]),
    ] {
        let mut v = taken_apart();
        v.push(bad);
        assert!(run(&v).is_err());
    }
    let mut v = taken_apart();
    v.push(install("R1-3"));
    assert!(run(&v).is_ok());
    let mut v = example();
    let a = v["events"].as_array_mut().unwrap();
    a.iter_mut()
        .find(|c| c["type"] == "plan" && c["id"] == "A1")
        .unwrap()["inputs"][2] = json!("PIN-B");
    assert!(eval(&v).unwrap_err().contains("理由"));
}
#[test]
fn held_parts_are_unavailable_and_cannot_be_backdated() {
    let mut events = taken_apart();
    events[2]["counts"][2] = json!({"good":0,"hold":1,"scrap":0});
    let mut held = events.clone();
    held.push(install("R1-3"));
    assert!(run(&held).is_err());
    events.push(
        json!({"type":"disposition","lot":"R1-3","at":95,"good":1,"scrap":0,"reason":"再検査"}),
    );
    events.push(install("R1-3"));
    events.push(json!({"type":"start","id":"A2","at":94,"offsets":{"R1-1":0,"R1-2":0}}));
    assert!(run(&events).is_err());
    events.last_mut().unwrap()["at"] = json!(95);
    assert!(run(&events).is_ok());
}
#[test]
fn capacity_and_optimization_see_the_same_rebuild_and_underlying_stock() {
    for method in ["base", "ga", "sa", "mix"] {
        let mut v = example();
        v["method"] = json!(method);
        let a = v["events"].as_array_mut().unwrap();
        a.extend([json!({"type":"rules","rules":{"stops":[{"lane":5,"start":75,"end":100,"reason":"調整"}]}}),remove(),json!({"type":"issue","method":method})]);
        let s = eval(&v).unwrap();
        let row = s["schedule"].as_array().unwrap().last().unwrap();
        assert_eq!(row["id"], "R1");
        assert_eq!(row["a"], 100);
        assert_eq!(row["b"], 110);
    }
}

#[test]
fn missing_coordinates_block_commitment_and_upstream_consumption() {
    let mut v = example();
    let events = v["events"].as_array_mut().unwrap();
    events.retain(|e| {
        e["type"] != "register_coil"
            && e["type"] != "start"
            && e["type"] != "finish"
            && e["type"] != "issue"
    });
    let out = eval(&v).unwrap();
    assert!(out["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["status"] == "blocked"));
    for c in [
        json!({"type":"issue","method":"base"}),
        json!({"type":"start","id":"G1","at":0}),
    ] {
        let mut invalid = v.clone();
        invalid["events"].as_array_mut().unwrap().push(c);
        assert!(eval(&invalid).is_err());
    }
    for lot in ["RED-01", "BLUE-01"] {
        v["events"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"register_coil","lot":lot,"origin":0}));
    }
    v["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"issue","method":"base"}));
    assert!(eval(&v).is_ok());
}
#[test]
fn a_recovered_subassembly_can_be_opened_via_its_serial() {
    let mut events = vec![
        json!({"type":"master","previous":0,"spec":{"code":"BOX","kind":"assemble","name":"上位組立","minutes":10,"lane":5,
          "inputs":[{"item":"ハーネス","qty":1,"unit":"組"},{"item":"端子C","qty":1,"unit":"個"}],
          "outputs":[{"item":"完成機","qty":1,"unit":"台"}]}}),
        json!({"type":"unit_rule","rule":{"code":"BOX","revision":1,"minutes":10,"substitutes":[]}}),
        json!({"type":"plan","id":"P1","code":"BOX","revision":1,"inputs":["A1-1","PIN-C"],"ticket":"T1","due":200}),
        json!({"type":"start","id":"P1","at":75,"serial":"BOX-100"}),
        json!({"type":"finish","id":"P1","at":85,"counts":[good(1)]}),
    ];
    let mut used = events.clone();
    used.push(remove());
    assert!(run(&used).is_err());
    let mut take = order("disassemble", "P2", vec![]);
    take["order"]["serial"] = json!("BOX-100");
    events.extend([
        take,
        json!({"type":"start","id":"P2","at":85}),
        json!({"type":"finish","id":"P2","at":95,"counts":[good(1),good(1)]}),
    ]);
    let s = run(&events).unwrap();
    assert_eq!(s["state"]["tracking"]["live"]["SN-1001"], "P2-1");
    assert_eq!(s["state"]["tracking"]["recovered"]["P2-1"], "SN:SN-1001");
    events.extend([remove(), json!({"type":"start","id":"R1","at":95})]);
    let s = run(&events).unwrap();
    assert_eq!(s["state"]["lots"]["P2-1"]["consumed"], 1);
    assert_eq!(
        s["state"]["tracking"]["lengths"]["R1-1"][0]["root"],
        "RED-01"
    );
    assert_eq!(s["state"]["tracking"]["recovered"]["R1-3"], "PIN-A#1");
}
#[test]
fn serialized_inspection_updates_the_current_lot_and_blocks_scrapped_units() {
    let mut events = vec![
        json!({"type":"master","previous":0,"spec":{"code":"QA","kind":"inspect","name":"完成検査","minutes":10,"lane":6,
           "inputs":[{"item":"ハーネス","qty":1,"unit":"組"}],"outputs":[{"item":"検査後品","qty":1,"unit":"組"}]}}),
        json!({"type":"plan","id":"Q1","code":"QA","revision":1,"inputs":["A1-1"],"ticket":"T1","due":200}),
        json!({"type":"start","id":"Q1","at":75}),
        json!({"type":"finish","id":"Q1","at":85,"counts":[{"good":0,"hold":0,"scrap":1}]}),
        remove(),
    ];
    assert!(run(&events).is_err());
    events[3]["counts"][0] = good(1);
    let s = run(&events).unwrap();
    assert_eq!(s["state"]["tracking"]["live"]["SN-1001"], "Q1-1");
    assert_eq!(s["state"]["lots"]["Q1-1"]["reserved"], 1);
}
#[test]
fn mixed_reels_require_tracking_before_intermediate_inspection() {
    let wire = json!({"item":"青線","unit":"mm","qty":1000});
    let mut v = json!({"schema":"aps.workshop.v1","method":"base","seed":"ready","events":[
        {"type":"register_coil","lot":"RED-1","origin":0},
        {"type":"master","previous":0,"spec":{"code":"QW","kind":"inspect","name":"青線検査","minutes":10,"lane":7,"inputs":[wire],"outputs":[wire]}},
        {"type":"receive","lot":"BLUE-X","material":wire},
        {"type":"plan","id":"QI","code":"QW","revision":1,"inputs":["BLUE-X"],"ticket":"EX","due":100},
        {"type":"receive","lot":"RED-X","material":{"item":"赤線","unit":"mm","qty":1000}},
        {"type":"register_coil","lot":"RED-X","origin":100},
        {"type":"plan","id":"GX","code":"GAT","revision":1,"inputs":["RED-X","QI-1"],"ticket":"EX","due":150}
    ]});
    let a = eval(&v).unwrap();
    assert_eq!(
        a["schedule"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == "QI")
            .unwrap()["status"],
        "blocked"
    );
    v["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"start","id":"QI","at":0}));
    assert!(eval(&v).unwrap_err().contains("元巻座標"));
}
#[test]
fn inspection_does_not_renumber_a_recovered_terminal() {
    let mut events = taken_apart();
    let p = json!({"item":"端子A","qty":1,"unit":"個"});
    events.extend([
        json!({"type":"master","previous":0,"spec":{"code":"QT","kind":"inspect","name":"端子検査","minutes":10,"lane":7,"inputs":[p],"outputs":[p]}}),
        json!({"type":"plan","id":"I1","code":"QT","revision":1,"inputs":["R1-3"],"ticket":"T1","due":200}),
        json!({"type":"start","id":"I1","at":85}),
        json!({"type":"finish","id":"I1","at":95,"counts":[good(1)]}),
        install("I1-1"),json!({"type":"start","id":"A2","at":95,"offsets":{"R1-1":0,"R1-2":0}})]);
    assert_eq!(
        run(&events).unwrap()["state"]["tracking"]["parts"]["A2"][2]["identity"],
        "PIN-A#1"
    );
}
