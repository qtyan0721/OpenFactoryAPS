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

fn protect(q: &Value, limit: usize, targets: &[(&str, u64)]) -> Result<Value, String> {
    schedule_core::production::optimizer::delivery::preview(
        serde_json::from_value(q.clone()).unwrap(),
        limit,
        targets,
        false,
        || false,
    )
}

fn three_steps() -> Value {
    let mut q = example();
    let batch = &mut q["events"][0]["batch"];
    let mut end = batch["masters"][1].clone();
    end["code"] = json!("P02");
    end["name"] = json!("P02");
    batch["masters"][1]["outputs"][0]["item"] = json!("WIP");
    batch["masters"].as_array_mut().unwrap().push(end);
    batch["routes"][0]["steps"]
        .as_array_mut()
        .unwrap()
        .push(json!({"key":"S2","code":"P02","revision":1,"sources":["S1.1"]}));
    q["events"][1]["batch"]["orders"][0]["due"] = json!(65);
    let r = &mut q["events"][2]["rules"];
    r["processes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"code":"P01","alternatives":[1]}));
    r["changes"] = json!([
        {"lane":0,"from":"P00","to":"P02","minutes":30},
        {"lane":0,"from":"P01","to":"P02","minutes":30}]);
    q
}

#[test]
fn two_steps_must_move_together_and_replay_as_one_event() {
    let mut q = three_steps();
    let old = normal(&q);
    let single = compare(&q, 8).unwrap();
    assert!(single["guarded"].is_null());
    let x = protect(&q, 8, &[("J0", 0)]).unwrap();
    assert_eq!(x["tried"], 3);
    assert_eq!(x["current"]["finish"], 90);
    assert_eq!(
        x["current_violations"],
        json!([{"id":"J0","minutes":25,"limit":0}])
    );
    assert_eq!(x["trials"][0]["score"]["minutes"], 30);
    assert_eq!(x["trials"][2]["score"]["minutes"], 25);
    let best = &x["proposal"];
    assert_eq!(best["kind"], "pair");
    assert_eq!(
        best["overrides"],
        json!([{"id":"J0-1-S0","lane":1},{"id":"J0-1-S1","lane":1}])
    );
    assert_eq!(best["finish"], 65);
    assert_eq!(best["score"]["minutes"], 0);
    assert_eq!(best["score"]["setup"], 0);
    assert_eq!(best["schedule"][0]["a"], 5);
    assert_eq!(best["schedule"][1]["a"], 25);
    assert_eq!(best["schedule"][2]["a"], 45);
    let mut cmd = q["events"][2].clone();
    cmd["rules"]["overrides"] = best["overrides"].clone();
    push(&mut q, cmd);
    let next = normal(&q);
    assert_eq!(next["schedule"], best["schedule"]);
    assert_eq!(next["state"]["lots"], old["state"]["lots"]);
    push(&mut q, json!({"type":"undo_plan","target":4}));
    assert_eq!(normal(&q)["schedule"], old["schedule"]);
}

fn shared_destination() -> Value {
    let mut q = example();
    let batch = &mut q["events"][0]["batch"];
    batch["receipts"][0]["qty"] = json!(2);
    batch["masters"][1]["machine"] = json!("MC03");
    let mut route = batch["routes"][0].clone();
    route["code"] = json!("RT1");
    for (i, m) in ["MC02", "MC01"].iter().enumerate() {
        let mut master = batch["masters"][i].clone();
        let code = format!("P1{i}");
        master["code"] = json!(code);
        master["name"] = json!(code);
        master["machine"] = json!(m);
        batch["masters"].as_array_mut().unwrap().push(master);
        route["steps"][i]["code"] = json!(code);
    }
    batch["routes"].as_array_mut().unwrap().push(route);
    let orders = &mut q["events"][1]["batch"]["orders"];
    orders[0]["due"] = json!(100);
    let mut extra = orders[0].clone();
    extra["id"] = json!("J1");
    extra["route"] = json!("RT1");
    extra["ticket"] = json!("SO1");
    extra["due"] = json!(65);
    orders.as_array_mut().unwrap().push(extra);
    let rules = &mut q["events"][2]["rules"];
    rules["stops"] = json!([]);
    rules["processes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"code":"P10","alternatives":[0]}));
    rules["changes"] = json!([
        {"lane":0,"from":"P00","to":"P11","minutes":30},
        {"lane":0,"from":"P10","to":"P11","minutes":50}]);
    q
}

#[test]
fn retain_keeps_the_destination_machine_but_permits_resequencing() {
    let mut q = shared_destination();
    assert!(compare(&q, 8).unwrap()["guarded"].is_null());
    let x = protect(&q, 8, &[]).unwrap();
    assert_eq!(x["limits"], json!({"J0":0,"J1":5}));
    let p = &x["proposal"];
    assert_eq!(p["kind"], "retain");
    assert_eq!(
        p["overrides"],
        json!([{"id":"J0-1-S0","lane":1},{"id":"J1-1-S0","lane":1}])
    );
    assert_eq!(p["score"]["minutes"], 0);
    assert_eq!(p["schedule"][2]["a"], p["schedule"][0]["b"]);
    assert_eq!(
        p["affected_orders"],
        json!([{"id":"J1","before":{"eta":70,"margin":-5},"after":{"eta":60,"margin":5}}])
    );
    q["events"][2]["rules"]["overrides"] = p["overrides"].clone();
    assert_eq!(normal(&q)["schedule"], p["schedule"]);
}

#[test]
fn lower_total_cannot_hide_a_new_late_order_or_an_increase_in_an_existing_delay() {
    let mut q = shared_destination();
    // The single queue on lane 1 delays J0 by five minutes while saving J1 ten.
    q["events"][2]["rules"]["stops"] = json!([{"lane":1,"start":0,"end":5,"reason":"停止"}]);
    for (due, cap) in [(40, 0), (39, 1)] {
        q["events"][1]["batch"]["orders"][0]["due"] = json!(due);
        let x = protect(&q, 8, &[("J0", 999)]).unwrap();
        assert_eq!(x["limits"]["J0"], cap);
        assert!(x["proposal"].is_null());
        let losing = x["trials"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| {
                v["score"]["minutes"].as_u64().unwrap()
                    < x["current"]["score"]["minutes"].as_u64().unwrap()
            })
            .unwrap();
        assert_eq!(
            losing["violations"],
            json!([{"id":"J0","minutes":cap+5,"limit":cap}])
        );
    }
}

#[test]
fn compare_all_shipments_including_transit_and_observe_tighter_caps() {
    let mut q = example();
    push(
        &mut q,
        json!({"type":"mrp_delivery","id":"J0","customer":"納入先","due":50,"shipping":10}),
    );
    let permitted = protect(&q, 1, &[("J0", 5)]).unwrap();
    assert_eq!(
        permitted["proposal"]["orders"]["J0"],
        json!({"eta":55,"margin":-5})
    );
    let tighter = protect(&q, 1, &[("J0", 4)]).unwrap();
    assert!(tighter["proposal"].is_null());
    assert_eq!(
        tighter["trials"][0]["violations"],
        json!([{"id":"J0","minutes":5,"limit":4}])
    );
    assert!(protect(&q, 1, &[("J0", 4), ("J0", 5)]).is_err());
    assert!(protect(&q, 1, &[("missing", 0)]).is_err());
}

#[test]
fn no_unverified_delivery_and_no_silent_replacement_of_manual_settings() {
    let mut q = example();
    q["events"][2]["rules"]["processes"][0]["skill"] = json!("Q");
    let x = protect(&q, 4, &[]).unwrap();
    assert_eq!(
        x["current_violations"],
        json!([{"id":"J0","minutes":null,"limit":0}])
    );
    assert_eq!(x["trials"][0]["violations"], x["current_violations"]);
    assert!(x["proposal"].is_null());
    let mut q = three_steps();
    q["events"][2]["rules"]["overrides"] = json!([{"id":"J0-1-S0","lane":0}]);
    let x = protect(&q, 8, &[]).unwrap();
    assert_eq!(x["tried"], 1);
    assert_eq!(
        x["trials"][0]["overrides"],
        json!([{"id":"J0-1-S1","lane":1}])
    );
    assert!(x["proposal"].is_null());
}

#[test]
fn pair_never_selects_the_same_work_twice_and_preserves_the_release() {
    let mut q = example();
    q["events"][2]["rules"]["processes"][0]["alternatives"] = json!([1, 2]);
    q["events"][2]["rules"]["overrides"] = json!([{"id":"J0-1-S0","earliest":8,"urgent":true}]);
    q["events"][2]["rules"]["stops"] = json!([{"lane":1,"start":0,"end":44640,"reason":"点検"}]);
    let x = protect(&q, 8, &[]).unwrap();
    assert_eq!(x["tried"], 2);
    assert!(x["trials"][0]["error"].is_string());
    assert_eq!(x["proposal"]["trial"], 1);
    assert_eq!(x["proposal"]["schedule"][0]["a"], 8);
    assert_eq!(x["proposal"]["schedule"][0]["lane"], 2);
}

#[test]
fn a_bounded_prefix_is_repeatable_and_cancellation_discards_partial_winners() {
    let q = three_steps();
    let a = protect(&q, 1, &[]).unwrap();
    let b = protect(&q, 2, &[]).unwrap();
    assert_eq!(a["truncated"], true);
    assert!(a["proposal"].is_null());
    assert_eq!(a["trials"][0], b["trials"][0]);
    assert_eq!(b["proposal"]["kind"], "pair");
    assert_eq!(b, protect(&q, 2, &[]).unwrap());
    assert_eq!(protect(&q, 3, &[]).unwrap()["truncated"], false);
    for n in [0, 33] {
        assert!(protect(&q, n, &[]).is_err());
    }
    for stop in [1, 3, 4, 5] {
        let mut calls = 0;
        let x = schedule_core::production::optimizer::delivery::preview(
            serde_json::from_value(q.clone()).unwrap(),
            8,
            &[],
            false,
            || {
                calls += 1;
                calls == stop
            },
        );
        assert!(x.unwrap_err().contains("中止"));
    }
    assert_eq!(normal(&q)["schedule"], b["current"]["schedule"]);
}

fn queue_example() -> Value {
    let mut q = shared_destination();
    q["method"] = json!("mix");
    let masters = &mut q["events"][0]["batch"]["masters"];
    for (k, (machine, t)) in [("MC01", 50), ("MC02", 30), ("MC02", 35), ("MC02", 20)]
        .into_iter()
        .enumerate()
    {
        masters[k]["machine"] = json!(machine);
        masters[k]["minutes"] = json!(t);
    }
    let orders = &mut q["events"][1]["batch"]["orders"];
    orders[0]["due"] = json!(115);
    orders[1]["due"] = json!(100);
    orders[1]["not_before"] = json!(50);
    orders.as_array_mut().unwrap().reverse();
    q["events"][2]["rules"] = json!({"changes":[
        {"lane":1,"from":"P10","to":"P01","minutes":5},
        {"lane":1,"from":"P01","to":"P11","minutes":10},
        {"lane":1,"from":"P10","to":"P11","minutes":15},
        {"lane":1,"from":"P11","to":"P01","minutes":45}
    ],"overrides":[]});
    q
}

fn resequence(q: &Value) -> Value {
    schedule_core::production::optimizer::delivery::preview(
        serde_json::from_value(q.clone()).unwrap(),
        32,
        &[],
        true,
        || false,
    )
    .unwrap()
}

#[test]
fn optional_start_bound_makes_room_without_moving_machines() {
    let mut q = queue_example();
    let standard = protect(&q, 32, &[]).unwrap();
    assert_eq!(standard["allow_starts"], false);
    assert!(standard["proposal"].is_null());
    let x = resequence(&q);
    assert_eq!(x["current"], standard["current"]);
    assert_eq!(x["current"]["score"]["minutes"], 55);
    assert_eq!(x["current"]["score"]["late"], 2);
    let best = &x["proposal"];
    assert_eq!(best["kind"], "defer");
    assert_eq!(best["overrides"], json!([{"id":"J1-1-S0","earliest":80}]));
    assert_eq!(best["score"]["minutes"], 50);
    assert_eq!(best["score"]["late"], 1);
    assert_eq!(best["orders"]["J0"]["eta"], 80);
    assert_eq!(best["orders"]["J1"]["eta"], 150);
    let mut cmd = q["events"][2].clone();
    cmd["rules"]["overrides"] = best["overrides"].clone();
    push(&mut q, cmd);
    assert_eq!(normal(&q)["schedule"], best["schedule"]);
}

#[test]
fn timing_trials_leave_operator_settings_and_issued_pins_alone() {
    for edit in [
        json!({"earliest":50}),
        json!({"lane":1}),
        json!({"urgent":true}),
        json!({"pin":true}),
    ] {
        let mut q = queue_example();
        push(&mut q, json!({"type":"issue","method":"mix"}));
        let mut cmd = q["events"][2].clone();
        let mut setting = edit;
        setting["id"] = json!("J1-1-S0");
        cmd["rules"]["overrides"] = json!([setting]);
        push(&mut q, cmd);
        let before = normal(&q);
        let x = resequence(&q);
        assert_eq!(x["current"]["schedule"], before["schedule"]);
        for trial in x["trials"].as_array().unwrap() {
            assert!(trial["overrides"]
                .as_array()
                .unwrap()
                .iter()
                .all(|o| o["id"] != "J1-1-S0"));
        }
    }
}

#[test]
fn combined_trials_preserve_normal_replay_on_bom_staff_and_history() {
    let mut inputs =
        vec![serde_json::from_str(include_str!("fixtures/workshop-v024-history.json")).unwrap()];
    for seed in [
        "delivery",
        "workforce",
        "lifecycle",
        "line",
        "cutcost",
        "dispatch",
    ] {
        inputs.push(json!({"schema":"aps.workshop.v1","seed":seed,"method":"base","events":[]}));
    }
    for mut q in inputs {
        let before = normal(&q);
        let x = resequence(&q);
        assert_eq!(x["current"]["schedule"], before["schedule"]);
        assert_eq!(x["revision"], before["revision"]);
        assert_eq!(
            x["current"]["workforce_total"],
            before["workforce"]["total"]
        );
        if let Some(p) = x["proposal"].as_object() {
            q["method"] = p["method"].clone();
            if !p["overrides"].as_array().unwrap().is_empty() {
                let mut rules = before["state"]["rules"].clone();
                let edits = rules["overrides"].as_array_mut().unwrap();
                for edit in p["overrides"].as_array().unwrap() {
                    if let Some(row) = edits.iter_mut().find(|row| row["id"] == edit["id"]) {
                        row.as_object_mut()
                            .unwrap()
                            .extend(edit.as_object().unwrap().clone());
                    } else {
                        edits.push(edit.clone());
                    }
                }
                push(&mut q, json!({"type":"rules","rules":rules}));
            }
            let after = normal(&q);
            assert_eq!(p["schedule"], after["schedule"]);
            assert_eq!(after["state"]["lots"], before["state"]["lots"]);
            for (id, entry) in after["delivery"]["orders"].as_object().unwrap() {
                let late = entry["margin"].as_i64().unwrap().min(0).unsigned_abs();
                assert!(late <= x["limits"][id].as_u64().unwrap());
            }
        }
    }
}

fn blocks(q: &Value, limit: usize, priority: bool) -> Value {
    schedule_core::production::optimizer::delivery::preview_blocks(
        serde_json::from_value(q.clone()).unwrap(),
        limit,
        &[],
        priority,
        || false,
    )
    .unwrap()
}

// Small reproductions of the two missed improvements. Keep only the
// transitions needed to reproduce the behavior, not an entire random table.
fn four_orders(rows: [[usize; 7]; 4], changes: &[(usize, &str, &str, u64)]) -> Value {
    let template = example();
    let mut q = template.clone();
    q["method"] = json!("mix");
    let batch = &mut q["events"][0]["batch"];
    batch["receipts"][0]["qty"] = json!(4);
    batch["masters"] = json!([]);
    batch["routes"] = json!([]);
    let mut orders = vec![];
    let mut processes = vec![];
    for (i, [release, due, m1, other, m2, t1, t2]) in rows.into_iter().enumerate() {
        let mut route = template["events"][0]["batch"]["routes"][0].clone();
        let code = format!("RT{i}");
        route["code"] = json!(code);
        route["name"] = json!(code);
        for (j, (m, t)) in [(m1, t1), (m2, t2)].into_iter().enumerate() {
            let mut master = template["events"][0]["batch"]["masters"][j].clone();
            let part = format!("P{i}{j}");
            master["code"] = json!(part);
            master["name"] = json!(part);
            master["machine"] = json!(format!("MC{:02}", m + 1));
            master["minutes"] = json!(t);
            route["steps"][j]["code"] = json!(part);
            batch["masters"].as_array_mut().unwrap().push(master);
        }
        batch["routes"].as_array_mut().unwrap().push(route);
        processes.push(json!({"code":format!("P{i}0"),"alternatives":[other]}));
        orders.push(
            json!({"id":format!("J{i}"),"ticket":format!("SO{i}"),"route":code,
            "revision":1,"sets":1,"not_before":release,"due":due,"lots":{"R":"L1"}}),
        );
    }
    q["events"][1]["batch"]["orders"] = json!(orders);
    let transitions: Vec<_> = changes
        .iter()
        .map(|&(lane, from, to, minutes)| {
            json!({
        "lane":lane,"from":from,"to":to,"minutes":minutes})
        })
        .collect();
    q["events"][2]["rules"] = json!({"processes":processes,"changes":transitions,"overrides":[],
        "stops":[{"lane":0,"start":0,"end":10,"reason":"停止"},
                 {"lane":1,"start":35,"end":50,"reason":"停止"},
                 {"lane":2,"start":70,"end":90,"reason":"停止"}]});
    q
}

fn after_outage() -> Value {
    four_orders(
        [
            [15, 100, 2, 0, 0, 30, 40],
            [10, 120, 2, 0, 2, 35, 30],
            [0, 85, 1, 0, 1, 20, 40],
            [10, 60, 1, 2, 1, 25, 15],
        ],
        &[
            (0, "P00", "P01", 5),
            (0, "P00", "P20", 15),
            (1, "P30", "P20", 10),
            (1, "P30", "P31", 10),
            (1, "P31", "P21", 15),
            (2, "P00", "P11", 10),
            (2, "P30", "P10", 10),
        ],
    )
}

fn priority_case() -> Value {
    four_orders(
        [
            [10, 130, 0, 2, 0, 40, 40],
            [15, 90, 2, 1, 1, 35, 35],
            [5, 50, 2, 0, 0, 20, 15],
            [15, 85, 1, 0, 2, 35, 15],
        ],
        &[
            (0, "P00", "P01", 5),
            (0, "P21", "P00", 15),
            (0, "P21", "P30", 15),
            (0, "P30", "P01", 5),
            (0, "P30", "P21", 15),
            (1, "P10", "P11", 5),
            (1, "P30", "P11", 10),
            (2, "P10", "P31", 5),
        ],
    )
}

fn replay_edits(mut q: Value, p: &Value) {
    let before = normal(&q);
    let mut cmd = q["events"][2].clone();
    cmd["rules"]["overrides"] = p["overrides"].clone();
    push(&mut q, cmd);
    let after = normal(&q);
    assert_eq!(after["schedule"], p["schedule"]);
    assert_eq!(after["state"]["lots"], before["state"]["lots"]);
    push(&mut q, json!({"type":"undo_plan","target":4}));
    assert_eq!(normal(&q)["schedule"], before["schedule"]);
}

#[test]
fn setup_after_outage_counts_towards_the_start_bound() {
    let q = after_outage();
    assert!(resequence(&q)["proposal"].is_null());
    let view = blocks(&q, 32, false);
    assert_eq!(view["current"]["score"]["minutes"], 100);
    assert_eq!(view["block"]["version"], "setup-block-v1");
    assert_eq!(view["block"]["capped"], false);
    let p = &view["proposal"];
    assert_eq!(p["kind"], "block_start");
    assert_eq!(p["score"]["minutes"], 65);
    assert_eq!(p["overrides"], json!([{"id":"J2-1-S0","earliest":75}]));
    assert_eq!(p["schedule"][7]["a"], 50);
    assert_eq!(p["schedule"][7]["setup"], 10);
    assert_eq!(p["schedule"][7]["b"], 75);
    assert_eq!(p["schedule"][4]["a"], 75);
    let short = blocks(&q, 1, false);
    assert_eq!(short["tried"], 1);
    assert_eq!(short["truncated"], true);
    assert_eq!(short["trials"][0], view["trials"][0]);
    assert_eq!(short["proposal"], *p);
    replay_edits(q, p);
}

#[test]
fn three_lane_edits_and_priority_must_be_explicit_and_replay_together() {
    let q = priority_case();
    let off = blocks(&q, 32, false);
    assert!(off["proposal"].is_null());
    assert!(!off["trials"].to_string().contains("urgent"));
    let on = blocks(&q, 32, true);
    assert_eq!(on["current"], off["current"]);
    assert_eq!(on["current"]["score"]["minutes"], 75);
    let p = &on["proposal"];
    assert_eq!(p["kind"], "block_priority");
    assert_eq!(p["score"]["minutes"], 60);
    assert_eq!(
        p["overrides"],
        json!([
        {"id":"J0-1-S0","lane":2},{"id":"J1-1-S0","lane":1},
        {"id":"J2-1-S1","urgent":true},{"id":"J3-1-S0","lane":0,"urgent":true}])
    );
    assert_eq!(
        on["trials"][p["trial"].as_u64().unwrap() as usize]["violations"],
        json!([])
    );
    replay_edits(q, p);
}

#[test]
fn block_priority_never_overrides_operator_decisions() {
    let mut q = priority_case();
    push(&mut q, json!({"type":"issue","method":"mix"}));
    for setting in [
        json!({"pin":true}),
        json!({"urgent":true}),
        json!({"earliest":5}),
    ] {
        let mut copy = q.clone();
        let mut edit = setting;
        edit["id"] = json!("J2-1-S1");
        let mut cmd = q["events"][2].clone();
        cmd["rules"]["overrides"] = json!([edit]);
        push(&mut copy, cmd);
        let view = blocks(&copy, 32, true);
        assert!(!view["trials"].to_string().contains("urgent"));
        assert!(!view["block"]["jobs"]
            .as_array()
            .unwrap()
            .contains(&json!("J2-1-S1")));
        assert_eq!(view["current"]["schedule"], normal(&copy)["schedule"]);
    }
}

#[test]
fn setup_window_respects_one_person_and_one_tool_across_machines() {
    let mut q = after_outage();
    let rules = &mut q["events"][2]["rules"];
    rules["workers"] = json!([{"id":"X","skills":["Q"],"absences":[[35,45],[48,50]]}]);
    rules["processes"][0]["tool"] = json!("T");
    rules["processes"][2]["tool"] = json!("T");
    rules["processes"][2]["skill"] = json!("Q");
    rules["processes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"code":"P31","skill":"Q"}));
    let v = blocks(&q, 32, true);
    let p = &v["proposal"];
    let rows = &p["schedule"];
    assert_eq!(p["kind"], "block_start");
    assert_eq!(p["score"]["minutes"], 65);
    assert_eq!(rows[7]["worker"], "X");
    assert_eq!(rows[4]["worker"], "X");
    assert_eq!(rows[0]["tool"], "T");
    assert_eq!(rows[4]["tool"], "T");
    assert_ne!(rows[0]["lane"], rows[4]["lane"]);
    assert_eq!(rows[7]["a"], 50);
    assert_eq!(rows[7]["b"], rows[4]["a"]);
    assert!(rows[0]["b"].as_u64().unwrap() <= rows[4]["a"].as_u64().unwrap());
    replay_edits(q, p);
}

#[test]
fn unreachable_shipment_target_and_unknown_dates_cannot_pass() {
    let mut q = example();
    push(
        &mut q,
        json!({"type":"mrp_delivery","id":"J0","customer":"納入先","due":50,"shipping":10}),
    );
    let check = |limit| {
        schedule_core::production::optimizer::delivery::preview_blocks(
            serde_json::from_value(q.clone()).unwrap(),
            32,
            &[("J0", limit)],
            false,
            || false,
        )
        .unwrap()
    };
    assert_eq!(
        check(5)["proposal"]["orders"]["J0"],
        json!({"eta":55,"margin":-5})
    );
    assert!(check(4)["proposal"].is_null());
    q["events"][2]["rules"]["processes"][0]["skill"] = json!("Q");
    let x = blocks(&q, 32, true);
    assert_eq!(x["block"]["visited"], 0);
    assert_eq!(x["current_violations"][0]["minutes"], Value::Null);
    assert_eq!(x["current"]["score"]["unknown"], 1);
    assert!(x["proposal"].is_null());
}

#[test]
fn placement_budget_is_separate_from_replay_limit_and_search_can_stop_inside() {
    let mut q = example();
    let batch = &mut q["events"][0]["batch"];
    batch["receipts"][0]["qty"] = json!(11);
    batch["routes"][0]["steps"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    q["events"][2]["rules"] = json!({});
    let orders: Vec<_> = (0..11)
        .map(|i| {
            json!({
        "id":format!("J{i}"),"ticket":format!("T{i}"),"route":"RT0","revision":1,"sets":1,
        "not_before":if i==10 {1000} else {0},"due":if i==10 {1005} else {2000},
        "lots":{"R":"L1"}})
        })
        .collect();
    q["events"][1]["batch"]["orders"] = json!(orders);
    let v = blocks(&q, 32, false);
    assert_eq!(v["block"]["jobs"].as_array().unwrap().len(), 10);
    assert_eq!(v["block"]["visited"], 60000);
    assert_eq!(v["block"]["capped"], true);
    assert_eq!(v["tried"], 10);
    assert_eq!(v["truncated"], false);
    assert!(v["proposal"].is_null());
    let mut checks = 0;
    let error = schedule_core::production::optimizer::delivery::preview_blocks(
        serde_json::from_value(q).unwrap(),
        1,
        &[],
        false,
        || {
            checks += 1;
            checks == 4
        },
    )
    .unwrap_err();
    assert!(error.contains("中止"));
    assert_eq!(checks, 4);
}
