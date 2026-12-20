use serde_json::{json, Value};
fn calc(seed: &str, events: Value, method: &str) -> Result<Value, String> {
    let req = json!({"schema":"aps.workshop.v1","seed":seed,"method":method,"events":events});
    schedule_core::execute(&serde_json::to_vec(&req).unwrap())
}
fn row<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["id"] == id)
        .unwrap()
}
fn end(good: u64, hold: u64, scrap: u64) -> Value {
    json!({"type":"finish","id":"E2","at":180,"counts":[{"good":good,"hold":hold,"scrap":scrap}]})
}
#[test]
fn freeze_and_propagate() {
    for method in ["base", "ga", "sa", "mix"] {
        let state = calc(
            "demo",
            json!([{"type":"forecast","id":"E2","eta":210}]),
            method,
        )
        .unwrap();
        assert_eq!(row(&state, "G1")["b"], 45);
        assert_eq!(row(&state, "S1")["a"], 45);
        assert_eq!(row(&state, "E2")["a"], 75);
        assert_eq!(row(&state, "D2")["a"], 210);
        assert_eq!(row(&state, "A2")["a"], 230);
        assert_eq!(row(&state, "Q2")["b"], 280);
        let done = calc("demo", json!([end(1, 0, 0)]), method).unwrap();
        assert_eq!(row(&done, "D2")["a"], 180);
        assert_eq!(row(&done, "A2")["a"], 200);
        assert_eq!(row(&done, "Q2")["b"], 250);
    }
}
#[test]
fn no_double_booking_or_travel_back_in_time() {
    for event in [
        json!({"type":"start","id":"D2","at":140}),
        json!({"type":"start","id":"Q1","at":150}),
        json!({"type":"cancel","id":"D2"}),
        json!({"type":"start","id":"A2","at":160}),
        end(0, 0, 0),
        end(1, 1, 0),
        json!({"type":"forecast","id":"E2","eta":139}),
    ] {
        assert!(calc("demo", json!([event]), "base").is_err());
    }
    assert!(calc("demo", json!([end(1, 0, 0), end(1, 0, 0)]), "base").is_err());
    assert!(calc(
        "demo",
        json!([end(1,0,0),{"type":"start","id":"D2","at":179}]),
        "base"
    )
    .is_err());
    assert!(calc(
        "ready",
        json!([{"type":"start","id":"G1","at":0},{"type":"start","id":"G2","at":30}]),
        "base"
    )
    .is_err());
}
#[test]
fn hold_blocks_descendants_and_issue() {
    let v = calc("demo", json!([end(0, 1, 0)]), "mix").unwrap();
    for id in ["D2", "A2", "Q2"] {
        assert_eq!(row(&v, id)["status"], "blocked");
        assert!(row(&v, id)["b"].is_null());
    }
    assert!(calc(
        "demo",
        json!([end(0,1,0),{"type":"issue","method":"base"}]),
        "base"
    )
    .is_err());
    assert!(calc(
        "demo",
        json!([end(0,0,1),{"type":"start","id":"D2","at":200}]),
        "base"
    )
    .is_err());
}
#[test]
fn revision_changes_only_explicit_unstarted_work() {
    let seed = calc("demo", json!([]), "base").unwrap();
    let mut spec = seed["state"]["masters"]["DIE"][0].clone();
    spec["minutes"] = json!(35);
    let rev = json!({"type":"master","spec":spec,"previous":1});
    let edit = json!({"type":"revise","id":"D2","revision":2,"inputs":["E2-1"],"due":230});
    let v = calc("demo", json!([rev, edit]), "base").unwrap();
    assert_eq!(v["state"]["masters"]["DIE"].as_array().unwrap().len(), 2);
    assert_eq!(row(&v, "D1")["b"], 100);
    assert_eq!(row(&v, "D2")["b"], 205);
    assert_eq!(row(&v, "Q2")["b"], 255);
    assert!(calc("demo", json!([rev, rev]), "base").is_err());
    assert!(calc(
        "demo",
        json!([rev,{"type":"revise","id":"D1","revision":2,"inputs":["E1-1"],"due":230}]),
        "base"
    )
    .is_err());
}
#[test]
fn recipe_validation_and_lot_balances() {
    let v = calc("demo", json!([]), "base").unwrap();
    let lots = &v["state"]["lots"];
    assert_eq!(lots["G1-1"]["material"]["qty"], 1000);
    assert_eq!(lots["S1-1"]["material"]["item"], "赤線");
    assert_eq!(lots["B1-1"]["material"]["qty"], 500);
    assert_eq!(lots["D1-1"]["counts"]["scrap"], 1);
    assert_eq!(lots["TERM"]["reserved"], 2);
    assert_eq!(lots["TERM"]["consumed"], 1);
    for code in ["GAT", "CUT", "SEP"] {
        let mut bad = v["state"]["masters"][code][0].clone();
        bad["outputs"][0]["qty"] = json!(1001);
        assert!(calc(
            "demo",
            json!([{"type":"master","previous":1,"spec":bad}]),
            "base"
        )
        .is_err());
    }
    let mut dup = json!({"type":"plan","id":"G3","ticket":"W103","code":"GAT","revision":1,"inputs":["RED-1","BLUE-1"],"due":210});
    assert!(calc("demo", json!([dup]), "base").is_err());
    dup["inputs"] = json!(["RED-1", "RED-1"]);
    assert!(calc("ready", json!([dup]), "base").is_err());
}
#[test]
fn blank_to_work_to_finished_lot() {
    let spec = json!({"code":"T","name":"試験","kind":"inspect","lane":6,"minutes":7,"inputs":[{"item":"X","unit":"個","qty":10}],"outputs":[{"item":"Y","unit":"個","qty":10}]});
    let mut events = json!([
     {"type":"master","spec":spec,"previous":0},
     {"type":"receive","lot":"LOT","material":{"item":"X","unit":"個","qty":11}},
     {"type":"plan","id":"ONE","ticket":"NEW","code":"T","revision":1,"inputs":["LOT"],"due":60},
     {"type":"issue","method":"mix"}
    ]);
    let v = calc("blank", events.clone(), "sa").unwrap();
    assert_eq!(row(&v, "ONE")["a"], 0);
    events.as_array_mut().unwrap().extend([
        json!({"type":"start","id":"ONE","at":5}),
        json!({"type":"finish","id":"ONE","at":15,"counts":[{"good":8,"hold":1,"scrap":1}]}),
    ]);
    let complete = calc("blank", events, "mix").unwrap();
    assert_eq!(complete["state"]["work"][0]["baseline"], json!([0, 7]));
    assert_eq!(complete["state"]["lots"]["ONE-1"]["counts"]["good"], 8);
    assert_eq!(row(&complete, "ONE")["status"], "done");
}
#[test]
fn cancellation_releases_the_reservation_and_prevents_reuse() {
    let v = calc(
        "demo",
        json!([{"type":"cancel","id":"Q2"},{"type":"cancel","id":"A2"}]),
        "base",
    )
    .unwrap();
    assert_eq!(v["state"]["lots"]["TERM"]["reserved"], 1);
    assert!(v["state"]["lots"]["A2-1"].is_null());
    assert!(calc("demo",json!([{"type":"cancel","id":"Q2"},{"type":"plan","id":"Q2","ticket":"X","code":"QA","revision":1,"inputs":["A2-1"],"due":123}]),"base").is_err());
}

#[test]
fn changing_machine_keeps_old_baseline_and_obeys_the_planned_start_floor() {
    let seed = calc("demo", json!([]), "base").unwrap();
    let mut spec = seed["state"]["masters"]["DIE"][0].clone();
    spec["lane"] = json!(7);
    let mut events = json!([
        {"type":"master","spec":spec,"previous":1},
        {"type":"revise","id":"D2","revision":2,"inputs":["E2-1"],"due":1600,"not_before":1430}
    ]);
    let v = calc("demo", events.clone(), "mix").unwrap();
    assert_eq!(row(&v, "D2")["a"], 1430);
    assert_eq!(row(&v, "D2")["b"], 1450);
    assert_eq!(row(&v, "A2")["a"], 1450);
    let idx = v["state"]["work"]
        .as_array()
        .unwrap()
        .iter()
        .position(|w| w["id"] == "D2")
        .unwrap();
    assert_eq!(v["state"]["work"][idx]["baseline_lane"], 4);
    assert_eq!(v["state"]["work"][idx]["spec"]["lane"], 7);
    events
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"issue","method":"mix"}));
    let v = calc("demo", events, "base").unwrap();
    assert_eq!(v["state"]["work"][idx]["baseline_lane"], 7);
    assert_eq!(v["state"]["work"][idx]["baseline"], json!([1430, 1450]));
}
#[test]
fn mismatched_wire_mapping_and_downstream_cycles_are_rejected() {
    let seed = calc("ready", json!([]), "base").unwrap();
    let mut sep = seed["state"]["masters"]["SEP"][0].clone();
    sep["outputs"].as_array_mut().unwrap().reverse();
    assert!(calc("ready",json!([
         {"type":"master","previous":1,"spec":sep},
         {"type":"receive","lot":"R","material":{"item":"赤線","qty":1000,"unit":"mm"}},
         {"type":"receive","lot":"B","material":{"item":"青線","qty":1000,"unit":"mm"}},
         {"type":"plan","id":"W","ticket":"W","code":"GAT","revision":1,"inputs":["R","B"],"due":60},
         {"type":"plan","id":"U","ticket":"W","code":"SEP","revision":2,"inputs":["W-1"],"due":60}
    ]),"base").unwrap_err().contains("芯線"));
    assert!(calc(
        "ready",
        json!([
           {"type":"revise","id":"G1","revision":1,"inputs":["S1-1","S1-2"],"due":120}
        ]),
        "base"
    )
    .unwrap_err()
    .contains("循環"));
}

#[test]
fn quality_hold_requires_a_decision_before_consumption() {
    let held = end(0, 1, 0);
    let release =
        json!({"type":"disposition","lot":"E2-1","at":200,"good":1,"scrap":0,"reason":"再検査"});
    let v = calc("demo", json!([held, release]), "mix").unwrap();
    assert_eq!(row(&v, "D2")["a"], 200);
    assert_eq!(row(&v, "Q2")["b"], 270);
    let rejected =
        json!({"type":"disposition","lot":"E2-1","at":200,"good":0,"scrap":1,"reason":"規格外"});
    assert_eq!(
        row(
            &calc("demo", json!([held, rejected]), "base").unwrap(),
            "D2"
        )["status"],
        "blocked"
    );
    assert!(calc("demo", json!([held, release, release]), "base").is_err());
    assert!(calc(
        "demo",
        json!([held,release,{"type":"start","id":"D2","at":199}]),
        "base"
    )
    .is_err());
    assert!(calc(
        "demo",
        json!([held,release,{"type":"start","id":"D2","at":200}]),
        "base"
    )
    .is_ok());
}
