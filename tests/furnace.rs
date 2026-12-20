use serde_json::{json, Value};
fn fixture() -> Value {
    serde_json::from_str(include_str!("../examples/furnace.json")).unwrap()
}
fn evaluate(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn apply(v: &mut Value, event: Value) {
    v["events"].as_array_mut().unwrap().push(event);
}
fn row<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["id"] == id)
        .unwrap()
}
fn work<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["state"]["work"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["id"] == id)
        .unwrap()
}
fn start() -> Value {
    json!({"type":"start_run","id":"RUN01","at":0,"method":"base","assigned":{"lane":3,"family":"RCP01","setup":0,"worker":null,"tool":null}})
}
fn finish() -> Value {
    json!({"type":"finish_run","id":"RUN01","at":75,"results":[{"wafer":"WF-002","grade":"hold"},{"wafer":"WF-001","grade":"good"}]})
}

#[test]
fn synchronized_and_scored_per_wafer_under_all_methods() {
    for method in ["base", "ga", "sa", "mix"] {
        let mut input = fixture();
        input["method"] = json!(method);
        let rules = json!({"type":"rules","rules":{
    "processes":[{"code":"EPI","skill":"S","tool":"J1","alternatives":[7]}],
    "workers":[{"id":"P1","skills":["S"]}],
    "stops":[{"lane":3,"start":0,"end":35,"reason":"点検"}],
    "overrides":[{"id":"E2","earliest":40,"urgent":true}]}});
        apply(&mut input, rules);
        apply(&mut input, json!({"type":"issue","method":method}));
        let v = evaluate(&input).unwrap();
        for id in ["E1", "E2"] {
            assert_eq!(row(&v, id)["a"], 40);
            assert_eq!(row(&v, id)["b"], 100);
            assert_eq!(row(&v, id)["lane"], 3);
            assert_eq!(row(&v, id)["worker"], "P1");
            assert_eq!(row(&v, id)["tool"], "J1");
            assert_eq!(work(&v, id)["baseline_run"], "RUN01");
        }
        for id in ["D1", "D2"] {
            assert!(row(&v, id)["a"].as_u64().unwrap() >= 100);
        }
    }
}
#[test]
fn load_forecast_finish_hold_and_release_keep_distinct_lots() {
    let mut input = fixture();
    apply(&mut input, start());
    apply(
        &mut input,
        json!({"type":"forecast_run","id":"RUN01","eta":90}),
    );
    let v = evaluate(&input).unwrap();
    for id in ["E1", "E2"] {
        assert_eq!(row(&v, id)["status"], "running");
        assert_eq!(row(&v, id)["b"], 90);
    }
    for id in ["WAF-1", "WAF-2"] {
        assert_eq!(v["state"]["lots"][id]["consumed"], 1);
    }
    apply(&mut input, finish());
    let v = evaluate(&input).unwrap();
    assert_eq!(v["state"]["lots"]["E2-1"]["producer"], "E2");
    assert_eq!(v["state"]["lots"]["E2-1"]["counts"]["hold"], 1);
    assert_eq!(v["state"]["lots"]["E1-1"]["counts"]["good"], 1);
    assert_eq!(row(&v, "D1")["a"], 75);
    for id in ["D2", "A2", "Q2"] {
        assert_eq!(row(&v, id)["status"], "blocked");
    }
    apply(
        &mut input,
        json!({"type":"start","id":"D1","at":75,"assigned":{"lane":4,"family":"DIE","setup":0,"worker":null,"tool":null}}),
    );
    let qty = work(&v, "D1")["spec"]["outputs"][0]["qty"].clone();
    apply(
        &mut input,
        json!({"type":"finish","id":"D1","at":95,"counts":[{"good":qty,"hold":0,"scrap":0}]}),
    );
    apply(
        &mut input,
        json!({"type":"disposition","lot":"E2-1","at":105,"good":1,"scrap":0,"reason":"再検査"}),
    );
    let v = evaluate(&input).unwrap();
    assert_eq!(row(&v, "D2")["a"], 105);
}
#[test]
fn invalid_loads_are_rejected() {
    for (field, bad) in [
        ("position", json!(0)),
        ("position", json!(7)),
        ("position", json!(1)),
        ("work", json!("E1")),
        ("work", json!("G2")),
        ("purpose", json!("monitor")),
        ("wafer", json!("WF-001")),
        ("wafer", json!("")),
    ] {
        let mut input = fixture();
        input["events"][1]["run"]["slots"][1][field] = bad;
        assert!(evaluate(&input).is_err());
    }
    for (field, bad) in [
        ("monitor_min", json!(1)),
        ("capacity", json!(1)),
        ("capacity", json!(65)),
        ("lanes", json!([7])),
        ("lanes", json!([3, 3])),
        ("lanes", json!([3, 70])),
        ("master_revision", json!(0)),
        ("process", json!("DIE")),
    ] {
        let mut input = fixture();
        input["events"][0]["spec"][field] = bad;
        assert!(evaluate(&input).is_err());
    }
    let mut input = fixture();
    let mut duplicate = input["events"][1].clone();
    duplicate["run"]["id"] = json!("OTHER");
    apply(&mut input, duplicate);
    assert!(evaluate(&input).is_err());
}
#[test]
fn member_operations_and_partial_results_are_not_allowed() {
    for c in [
        json!({"type":"cancel","id":"E1"}),
        json!({"type":"start","id":"E2","at":0}),
        json!({"type":"revise","id":"E2","inputs":["WAF-2"],"revision":1,"due":145}),
    ] {
        let mut input = fixture();
        apply(&mut input, c);
        assert!(evaluate(&input).unwrap_err().contains("個別"));
    }
    let mut running = fixture();
    apply(&mut running, start());
    let mut dup = finish();
    dup["results"][1]["wafer"] = json!("WF-002");
    for c in [
        dup,
        json!({"type":"finish_run","id":"RUN01","at":70,"results":[]}),
        json!({"type":"unload_run","id":"RUN01"}),
        json!({"type":"forecast","id":"E2","eta":70}),
        json!({"type":"finish","id":"E1","at":50,"counts":[{"good":1,"hold":0,"scrap":0}]}),
        start(),
    ] {
        let mut input = running.clone();
        apply(&mut input, c);
        assert!(evaluate(&input).is_err());
    }
}
#[test]
fn pins_apply_to_whole_run_only_after_a_matching_issue() {
    let pin = json!({"type":"rules","rules":{"overrides":[{"id":"E2","pin":true}]}});
    let mut input = fixture();
    apply(&mut input, pin.clone());
    assert!(evaluate(&input).is_err());
    let mut input = fixture();
    apply(&mut input, json!({"type":"issue","method":"base"}));
    apply(&mut input, pin);
    let v = evaluate(&input).unwrap();
    for id in ["E1", "E2"] {
        assert_eq!(row(&v, id)["locked"], true);
    }
    let mut late = start();
    late["at"] = json!(1);
    let mut later = input.clone();
    apply(&mut later, late);
    assert!(evaluate(&later).is_err());
    let mut valid = input.clone();
    apply(&mut valid, start());
    assert!(evaluate(&valid).is_ok());
    apply(&mut input, json!({"type":"unload_run","id":"RUN01"}));
    assert!(evaluate(&input).is_err());
}
#[test]
fn alternating_lanes_are_the_intersection_and_versions_are_immutable() {
    let mut input = fixture();
    input["events"][0]["spec"]["lanes"] = json!([3, 7]);
    let mut newer = input["events"][0].clone();
    newer["previous"] = json!(1);
    newer["spec"]["lanes"] = json!([3]);
    apply(&mut input, newer);
    apply(
        &mut input,
        json!({"type":"rules","rules":{"processes":[{"code":"EPI","alternatives":[6,7]}],"stops":[{"lane":3,"start":0,"end":180,"reason":"保全"}]}}),
    );
    let v = evaluate(&input).unwrap();
    assert_eq!(row(&v, "E2")["lane"], 7);
    let mut wrong = start();
    wrong["assigned"]["lane"] = json!(6);
    let mut bad = input.clone();
    apply(&mut bad, wrong);
    assert!(evaluate(&bad).is_err());
    let mut right = start();
    right["assigned"]["lane"] = json!(7);
    apply(&mut input, right);
    let v = evaluate(&input).unwrap();
    assert_eq!(work(&v, "E1")["actual"]["lane"], 7);
}
#[test]
fn workbook_shared_lot_consumes_once_per_wafer() {
    let mut input: Value = serde_json::from_str(include_str!("../examples/import.json")).unwrap();
    let mut recipe = fixture()["events"][0].clone();
    recipe["spec"]["process"] = json!("EG2");
    recipe["spec"]["lanes"] = json!([8]);
    let mut run = fixture()["events"][1].clone();
    run["run"]["slots"][0]["work"] = json!("OF100-1-E");
    run["run"]["slots"][1]["work"] = json!("OF100-2-E");
    apply(&mut input, recipe);
    apply(&mut input, run);
    let mut event = start();
    event["assigned"]["lane"] = json!(8);
    apply(&mut input, event);
    let v = evaluate(&input).unwrap();
    assert_eq!(v["state"]["lots"]["ST-SUB"]["consumed"], 2);
    assert_eq!(v["state"]["lots"]["OF100-2-E-1"]["producer"], "OF100-2-E");
}
#[test]
fn unload_releases_only_the_group_and_never_reuses_the_run_number() {
    let mut v = fixture();
    let run = v["events"][1].clone();
    apply(&mut v, json!({"type":"unload_run","id":"RUN01"}));
    let p = evaluate(&v).unwrap();
    assert_eq!(row(&p, "E2")["a"], 60);
    assert_eq!(p["state"]["lots"]["WAF-2"]["reserved"], 1);
    assert_eq!(p["state"]["lots"]["WAF-2"]["consumed"], 0);
    apply(&mut v, run);
    assert!(evaluate(&v).is_err());
}

#[test]
fn monitor_is_tracked_but_never_supplies_a_product() {
    let mut v = fixture();
    let mut run = v["events"].as_array_mut().unwrap().pop().unwrap();
    v["events"][0]["spec"]["monitor_min"] = json!(1);
    apply(
        &mut v,
        json!({"type":"receive","lot":"WAF-3","material":{"item":"基板","qty":1,"unit":"枚"}}),
    );
    apply(
        &mut v,
        json!({"type":"plan","id":"E3","ticket":"E103","code":"EPI","revision":1,"inputs":["WAF-3"],"due":200}),
    );
    run["run"]["slots"]
        .as_array_mut()
        .unwrap()
        .push(json!({"position":6,"work":"E3","wafer":"WF-M","purpose":"monitor"}));
    apply(&mut v, run);
    let dice = json!({"type":"plan","id":"D3","ticket":"E103","code":"DIE","revision":1,"inputs":["E3-1"],"due":260});
    let mut bad = v.clone();
    apply(&mut bad, dice.clone());
    assert!(evaluate(&bad).unwrap_err().contains("監視用"));
    apply(&mut v, start());
    let mut done = finish();
    done["results"]
        .as_array_mut()
        .unwrap()
        .push(json!({"wafer":"WF-M","grade":"good"}));
    apply(&mut v, done);
    let result = evaluate(&v).unwrap();
    assert_eq!(result["state"]["lots"]["E3-1"]["counts"]["good"], 1);
    assert_eq!(row(&result, "E3")["b"], 75);
    assert_eq!(result["delivery"]["orders"]["#E103"]["eta"], Value::Null);
    apply(&mut v, dice);
    assert!(evaluate(&v).unwrap_err().contains("監視用"));
}

fn repeat_input() -> Value {
    let port = json!({"item":"基板","qty":1,"unit":"枚"});
    let mut v = fixture();
    v["seed"] = json!("blank");
    let events = v["events"].as_array_mut().unwrap();
    events.pop();
    events.insert(0,json!({"type":"master","spec":{"code":"EPI","name":"反復加工","inputs":[port],"outputs":[port],"kind":"process","minutes":60,"lane":3},"previous":0}));
    apply(
        &mut v,
        json!({"type":"receive","lot":"MAT","material":{"item":"基板","qty":2,"unit":"枚"}}),
    );
    for (id, source) in [("E1", "MAT"), ("E2", "E1-1"), ("E3", "MAT")] {
        apply(
            &mut v,
            json!({"type":"plan","id":id,"ticket":"P1","code":"EPI","revision":1,"inputs":[source],"due":200}),
        );
    }
    v
}
fn singleton(id: &str, work: &str, wafer: &str) -> Value {
    json!({"type":"load_run","run":{"id":id,"recipe":"RCP01","revision":1,
        "slots":[{"position":1,"work":work,"wafer":wafer,"purpose":"product"}]}})
}

#[test]
fn direct_reentry_needs_a_good_predecessor_and_preserves_the_wafer_id() {
    let mut v = repeat_input();
    apply(&mut v, singleton("RUN01", "E1", "WF-001"));
    let mut too_soon = v.clone();
    apply(&mut too_soon, singleton("RUN02", "E2", "WF-001"));
    assert!(evaluate(&too_soon).unwrap_err().contains("再投入"));
    apply(&mut v, start());
    apply(
        &mut v,
        json!({"type":"finish_run","id":"RUN01","at":55,"results":[{"wafer":"WF-001","grade":"good"}]}),
    );
    for bad in [
        singleton("RUN02", "E2", "WF-002"),
        singleton("RUN02", "E3", "WF-001"),
    ] {
        let mut other = v.clone();
        apply(&mut other, bad);
        assert!(evaluate(&other).is_err());
    }
    apply(&mut v, singleton("RUN02", "E2", "WF-001"));
    let result = evaluate(&v).unwrap();
    assert_eq!(row(&result, "E2")["a"], 55);
    assert_eq!(work(&result, "E2")["inputs"][0], "E1-1");
}
#[test]
fn dependent_wafers_cannot_form_a_cycle_or_change_identity_in_reverse_order() {
    let mut v = repeat_input();
    let mut cycle = v.clone();
    apply(&mut cycle, fixture()["events"][1].clone());
    assert!(evaluate(&cycle).unwrap_err().contains("循環"));
    apply(&mut v, singleton("RUN01", "E2", "WF-002"));
    let mut blocked = v.clone();
    apply(&mut blocked, start());
    assert!(evaluate(&blocked).unwrap_err().contains("未完成"));
    apply(&mut v, singleton("RUN02", "E1", "WF-001"));
    assert!(evaluate(&v).unwrap_err().contains("後続ラン"));
}

#[test]
fn sixty_four_positions_share_one_cycle_and_each_keep_one_output() {
    let mut v = fixture();
    v["events"].as_array_mut().unwrap().pop();
    v["events"][0]["spec"]["capacity"] = json!(64);
    apply(
        &mut v,
        json!({"type":"receive","lot":"STOCK","material":{"item":"基板","qty":64,"unit":"枚"}}),
    );
    let mut slots = vec![];
    let mut results = vec![];
    for n in 1..=64 {
        let id = format!("X{n}");
        let wafer = format!("WX-{n}");
        apply(
            &mut v,
            json!({"type":"plan","id":id,"ticket":"TX","code":"EPI","revision":1,"inputs":["STOCK"],"due":240}),
        );
        slots.push(json!({"position":65-n,"work":id,"wafer":wafer,"purpose":"product"}));
        results.push(json!({"wafer":wafer,"grade":if n%2==1 {"good"}else{"hold"}}));
    }
    apply(
        &mut v,
        json!({"type":"load_run","run":{"id":"RUN01","recipe":"RCP01","revision":1,"slots":slots}}),
    );
    let p = evaluate(&v).unwrap();
    let a = row(&p, "X1")["a"].as_u64().unwrap();
    let mut begin = start();
    begin["at"] = json!(a);
    apply(&mut v, begin);
    apply(
        &mut v,
        json!({"type":"finish_run","id":"RUN01","at":a+60,"results":results}),
    );
    let p = evaluate(&v).unwrap();
    assert_eq!(p["state"]["lots"]["STOCK"]["consumed"], 64);
    for n in 1..=64 {
        let id = format!("X{n}");
        assert_eq!(row(&p, &id)["a"], a);
        assert_eq!(row(&p, &id)["b"], a + 60);
        let output = &p["state"]["lots"][format!("{id}-1")];
        assert_eq!(output["producer"], id);
        assert_eq!(output["counts"]["good"], n % 2);
        assert_eq!(output["counts"]["hold"], 1 - n % 2);
    }
}

#[test]
fn every_member_inherits_its_own_external_serial_and_root_lot() {
    let mut v = json!({"schema":"aps.workshop.v1","seed":"blank","method":"base","events":[]});
    apply(
        &mut v,
        json!({"type":"master","previous":0,"spec":{"code":"EPI","name":"成長","kind":"process","lane":3,"minutes":60,"inputs":[{"item":"基板","qty":1,"unit":"枚"}],"outputs":[{"item":"成長品","qty":1,"unit":"枚"}]}}),
    );
    for i in [1, 2] {
        let lot = format!("BASE{i}");
        apply(
            &mut v,
            json!({"type":"receive","lot":lot,"material":{"item":"基板","qty":1,"unit":"枚"},"external":format!("PCB-{i}")}),
        );
        apply(
            &mut v,
            json!({"type":"plan","id":format!("E{i}"),"ticket":"WO-30","code":"EPI","revision":1,"inputs":[lot],"due":300}),
        );
    }
    for event in fixture()["events"].as_array().unwrap() {
        apply(&mut v, event.clone());
    }
    apply(&mut v, start());
    apply(&mut v, finish());
    let state = evaluate(&v).unwrap();
    let t = &state["state"]["tracking"];
    for i in [1, 2] {
        let k = format!("E{i}-1");
        assert_eq!(t["external"][&k], format!("PCB-{i}"));
        assert_eq!(t["origins"][&k], format!("BASE{i}"));
    }
}
