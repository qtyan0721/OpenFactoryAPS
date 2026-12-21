use schedule_core::production::{optimizer::preview, replay};
use serde_json::{json, Value};

fn example() -> Value {
    serde_json::from_str(include_str!("../examples/optimizer.json")).unwrap()
}
fn normal(input: &Value) -> Value {
    replay(serde_json::from_value(input.clone()).unwrap()).unwrap()
}
fn compare(input: &Value, limit: usize) -> Result<Value, String> {
    preview(serde_json::from_value(input.clone()).unwrap(), limit)
}
fn push(input: &mut Value, event: Value) {
    input["events"].as_array_mut().unwrap().push(event);
}

#[test]
fn later_first_step_avoids_downstream_setup_and_replays_as_one_edit() {
    for method in ["base", "ga", "sa", "mix"] {
        let mut input = example();
        input["method"] = json!(method);
        let before = normal(&input);
        let view = compare(&input, 8).unwrap();
        assert_eq!(view["revision"], 3);
        assert_eq!(view["tried"], 1);
        assert_eq!(view["current"]["schedule"], before["schedule"]);
        assert_eq!(view["current"]["finish"], 70);
        assert_eq!(view["current"]["score"]["minutes"], 25);
        assert_eq!(view["current"]["score"]["setup"], 30);
        assert!(view["current"]["workforce_total"].is_null());
        assert_eq!(
            view["proposal"]["override"],
            json!({"id":"J0-1-S0","lane":1})
        );
        assert_eq!(view["proposal"]["method"], method);
        assert_eq!(view["guarded"], view["proposal"]);
        let rows = &view["proposal"]["schedule"];
        assert_eq!(rows[0]["lane"], 1);
        assert_eq!(rows[0]["a"], 5);
        assert_eq!(rows[0]["b"], 25);
        assert_eq!(rows[1]["lane"], 0);
        assert_eq!(rows[1]["a"], rows[0]["b"]);
        assert_eq!(rows[1]["b"], 45);
        assert_eq!(
            view["proposal"]["score"],
            json!({
            "unknown":0,"blocked":0,"late":0,"minutes":0,"changed":2,"setup":0})
        );
        assert_eq!(
            view["proposal"]["changed_jobs"],
            json!(["J0-1-S0", "J0-1-S1"])
        );
        assert_eq!(normal(&input), before);

        let mut rules = before["state"]["rules"].clone();
        rules["overrides"] = json!([view["proposal"]["override"]]);
        push(&mut input, json!({"type":"rules","rules":rules}));
        let after = normal(&input);
        assert_eq!(&after["schedule"], rows);
        assert_eq!(after["state"]["lots"], before["state"]["lots"]);
        push(&mut input, json!({"type":"undo_plan","target":4}));
        assert_eq!(normal(&input)["schedule"], before["schedule"]);
    }
}

#[test]
fn shipment_deadline_includes_transit_and_is_distinct_from_operation_due() {
    let mut q = example();
    q["events"][1]["batch"]["orders"][0]["due"] = json!(100);
    push(
        &mut q,
        json!({"type":"mrp_delivery","id":"J0","customer":"納入先","due":55,"shipping":10}),
    );
    let x = compare(&q, 1).unwrap();
    assert_eq!(x["current"]["late_operations"], 0);
    assert_eq!(x["current"]["operation_minutes"], 0);
    assert_eq!(x["current"]["score"]["late"], 1);
    assert_eq!(
        x["proposal"]["affected_orders"],
        json!([{"id":"J0","before":{"eta":80,"margin":-25},
                                                       "after":{"eta":55,"margin":0}}])
    );
}

#[test]
fn fixed_frozen_explicit_or_started_work_is_not_a_candidate() {
    let mut q = example();
    let mut rules = q["events"][2].clone();
    rules["rules"]["overrides"] = json!([{"id":"J0-1-S0","lane":0}]);
    push(&mut q, rules);
    assert_eq!(compare(&q, 8).unwrap()["available"], 0);
    for freeze in [true, false] {
        let mut q = example();
        push(&mut q, json!({"type":"issue","method":"base"}));
        let mut edit = q["events"][2].clone();
        if freeze {
            edit["rules"]["freeze"] = json!(1);
        } else {
            edit["rules"]["overrides"] = json!([{"id":"J0-1-S0","pin":true}]);
        }
        push(&mut q, edit);
        let x = compare(&q, 8).unwrap();
        assert_eq!(x["current"]["schedule"][0]["locked"], true);
        assert_eq!(x["available"], 0);
        assert!(x["proposal"].is_null());
    }
    let mut q = example();
    push(
        &mut q,
        json!({"type":"start","id":"J0-1-S0","at":0,"method":"base",
        "assigned":{"lane":0,"setup":0,"family":"P00","worker":null,"tool":null}}),
    );
    let v = compare(&q, 8).unwrap();
    assert_eq!(v["current"]["schedule"][0]["status"], "running");
    assert_eq!(v["tried"], 0);
}

#[test]
fn trial_preserves_release_priority_staff_and_tool() {
    let mut q = example();
    let rules = &mut q["events"][2]["rules"];
    rules["workers"] =
        json!([{"id":"A","skills":["Q"]},{"id":"B","skills":["Q"],"absences":[[0,9]]}]);
    rules["processes"][0]["skill"] = json!("Q");
    rules["processes"][0]["tool"] = json!("T");
    rules["overrides"] = json!([{"id":"J0-1-S0","worker":"B","earliest":7,"urgent":true}]);
    rules["stops"][0]["end"] = json!(12);
    let x = compare(&q, 1).unwrap();
    let p = &x["proposal"]["schedule"][0];
    assert_eq!(x["current"]["schedule"][0]["a"], 9);
    assert_eq!(p["a"], 12);
    assert_eq!(p["worker"], "B");
    assert_eq!(p["tool"], "T");
    let rules = &mut q["events"][2]["rules"];
    rules["overrides"][0]["lane"] = json!(1);
    assert_eq!(normal(&q)["schedule"], x["proposal"]["schedule"]);
}

#[test]
fn unknown_orders_and_blocked_jobs_are_counted_separately() {
    let mut q = example();
    q["events"][2]["rules"]["processes"][0]["skill"] = json!("Q");
    let x = compare(&q, 8).unwrap();
    assert_eq!(x["current"]["score"]["unknown"], 1);
    assert_eq!(x["current"]["score"]["blocked"], 2);
    assert_eq!(x["current"]["score"]["late"], 0);
    assert!(x["current"]["orders"]["J0"]["eta"].is_null());
    assert!(x["proposal"].is_null());
}

#[test]
fn partial_search_and_no_gain_are_explicit() {
    let mut q = example();
    let rules = &mut q["events"][2]["rules"];
    rules["processes"][0]["alternatives"] = json!([2, 1]);
    rules["stops"] = json!([{"lane":1,"start":0,"end":50,"reason":"停止"},
                              {"lane":2,"start":0,"end":5,"reason":"停止"}]);
    let x = compare(&q, 1).unwrap();
    assert_eq!(x["available"], 2);
    assert_eq!(x["tried"], 1);
    assert_eq!(x["truncated"], true);
    assert!(x["proposal"].is_null());
    let y = compare(&q, 2).unwrap();
    assert_eq!(y["proposal"]["override"]["lane"], 2);
    assert_eq!(y["truncated"], false);
    assert_eq!(y["proposal"]["finish"], 45);
    assert_eq!(y, compare(&q, 2).unwrap());
    for n in [0, 33] {
        assert!(compare(&q, n).is_err());
    }
    q["preview"] = json!({});
    assert!(compare(&q, 1).is_err());
}

#[test]
fn snapshot_checks_apply_even_in_a_read_only_comparison() {
    let mut q: Value =
        serde_json::from_str(include_str!("fixtures/workshop-v024-history.json")).unwrap();
    let original = normal(&q);
    let x = compare(&q, 4).unwrap();
    assert_eq!(x["current"]["schedule"], original["schedule"]);
    assert_eq!(x["revision"], original["revision"]);
    assert_eq!(x["current"]["finish"], 75);
    q["events"][5]["snapshot"]["slots"][0][2] = json!(34);
    assert!(compare(&q, 4).unwrap_err().contains("再計算結果"));
}

#[test]
fn rank_by_number_of_late_orders_before_minutes_and_cost() {
    let mut q = example();
    let mut masters = vec![];
    let mut routes = vec![];
    let mut orders = vec![];
    for (i, (duration, due)) in [(30, 30), (40, 70), (25, 45)].into_iter().enumerate() {
        let code = format!("P{i}");
        let route = format!("RT{i}");
        masters.push(json!({"code":code,"revision":1,"name":code,"kind":"process","machine":"MC01",
            "minutes":duration,"inputs":[{"item":"RAW","qty":1}],"outputs":[{"item":"FG","qty":1}]}));
        routes.push(json!({"code":route,"name":route,"revision":1,
            "steps":[{"key":"S","code":code,"revision":1,"sources":["@R"]}]}));
        orders.push(
            json!({"id":format!("J{i}"),"ticket":format!("SO{i}"),"route":route,"revision":1,
            "sets":1,"due":due,"not_before":0,"lots":{"R":"L1"}}),
        );
    }
    q["method"] = json!("mix");
    q["events"][0]["batch"]["masters"] = json!(masters);
    q["events"][0]["batch"]["routes"] = json!(routes);
    q["events"][0]["batch"]["receipts"][0]["qty"] = json!(3);
    q["events"][1]["batch"]["orders"] = json!(orders);
    q["events"][2]["rules"] = json!({"labor":{}});
    let x = compare(&q, 4).unwrap();
    assert_eq!(x["current"]["score"]["late"], 2);
    assert_eq!(x["current"]["score"]["minutes"], 35);
    assert_eq!(x["current"]["workforce_total"], 3500);
    assert_eq!(x["proposal"]["score"]["late"], 1);
    assert_eq!(x["proposal"]["score"]["minutes"], 50);
    assert_eq!(x["proposal"]["workforce_total"], 5000);
    assert_eq!(x["proposal"]["method"], "base");
    assert!(x["guarded"].is_null());
    assert!(x["proposal"]["override"].is_null());
}

#[test]
fn sample_reports_match_workshop_with_crew_mrp_and_bom() {
    for seed in ["workforce", "delivery", "lifecycle"] {
        let q = json!({"schema":"aps.workshop.v1","seed":seed,"method":"base","events":[]});
        let v = normal(&q);
        let x = compare(&q, 1).unwrap();
        assert_eq!(x["current"]["schedule"], v["schedule"]);
        assert_eq!(x["current"]["workforce_total"], v["workforce"]["total"]);
        for (id, order) in v["delivery"]["orders"].as_object().unwrap() {
            assert_eq!(x["current"]["orders"][id]["eta"], order["eta"]);
            assert_eq!(x["current"]["orders"][id]["margin"], order["margin"]);
        }
    }
}

#[test]
fn unavailable_machine_is_rejected_without_losing_the_next_choice() {
    let mut q = example();
    let rules = &mut q["events"][2]["rules"];
    rules["processes"][0]["alternatives"] = json!([1, 2]);
    rules["stops"] = json!([{"lane":1,"start":0,"end":44640,"reason":"点検"},
                              {"lane":2,"start":0,"end":5,"reason":"停止"}]);
    let x = compare(&q, 2).unwrap();
    assert_eq!(x["tried"], 2);
    assert_eq!(x["rejected"].as_array().unwrap().len(), 1);
    assert_eq!(x["rejected"][0]["override"]["lane"], 1);
    assert_eq!(x["guarded"]["override"]["lane"], 2);
    assert_eq!(x["guarded"]["finish"], 45);
}

#[test]
fn an_issued_schedule_is_the_reference_and_undo_restores_it() {
    let mut q = example();
    push(
        &mut q,
        json!({"type":"issue","method":"base","snapshot":{
            "version":"workshop-11","slots":[
                ["J0-1-S0",0,20,{"lane":0,"family":"P00","setup":0,"worker":null,"tool":null}],
                ["J0-1-S1",20,70,{"lane":0,"family":"P01","setup":30,"worker":null,"tool":null}]]
        }}),
    );
    q["recorded"] = json!(4);
    let confirmed = normal(&q);
    let x = compare(&q, 1).unwrap();
    assert_eq!(x["current"]["schedule"], confirmed["schedule"]);
    assert_eq!(x["guarded"]["finish"], 45);
    let mut edit = q["events"][2].clone();
    edit["rules"]["overrides"] = json!([x["guarded"]["override"]]);
    push(&mut q, edit);
    let after = normal(&q);
    assert_eq!(after["schedule"], x["guarded"]["schedule"]);
    assert_eq!(after["state"]["work"], confirmed["state"]["work"]);
    push(&mut q, json!({"type":"undo_plan","target":5}));
    let restored = normal(&q);
    assert_eq!(restored["state"], confirmed["state"]);
    assert_eq!(restored["schedule"], confirmed["schedule"]);
}
