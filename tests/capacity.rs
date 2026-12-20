use serde_json::{json, Value};
fn ready(events: Value, method: &str) -> Result<Value, String> {
    let v = json!({"schema":"aps.workshop.v1","seed":"ready","events":events,"method":method});
    schedule_core::execute(&serde_json::to_vec(&v).unwrap())
}
fn sample() -> Value {
    let v: Value = serde_json::from_str(include_str!("../examples/shifts.json")).unwrap();
    v["events"][0].clone()
}
fn row<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap()
}
fn command(v: &Value, id: &str) -> Value {
    let r = row(v, id);
    json!({"type":"start","at":r["a"],"id":id,"assigned":{"lane":r["lane"],"worker":r["worker"],"family":r["family"],"tool":r["tool"],"setup":r["setup"]}})
}
fn n(v: &Value) -> u64 {
    v.as_u64().unwrap()
}
#[test]
fn breaks_night_shift_holidays_and_merged_stops() {
    let rules = json!({"type":"rules","rules":{"shifts":[{"lane":0,"start":0,"end":30},{"lane":0,"start":960,"end":1090}],"holidays":[1],
   "stops":[{"lane":0,"start":960,"end":1015,"reason":"調整"},{"lane":0,"start":1000,"end":1070,"reason":"点検"}]}});
    let v = ready(json!([rules]), "base").unwrap();
    assert_eq!(row(&v, "G1")["b"], 30);
    assert_eq!(row(&v, "G2")["a"], 2880);
    assert_eq!(v["closed"][0][0], json!([30, 1070]));
    assert_eq!(v["closed"][0][1], json!([1090, 2880]));
    let r = ready(
        json!([{"type":"rules","rules":{"shifts":[{"lane":0,"start":960,"end":1090}]}}]),
        "base",
    )
    .unwrap();
    assert_eq!(row(&r, "G1")["a"], 960);
}
#[test]
fn all_searches_respect_qualified_people_tools_calendar_and_materials() {
    for method in ["base", "ga", "sa", "mix"] {
        let v = ready(json!([sample(),{"type":"issue","method":method}]), method).unwrap();
        assert_eq!(row(&v, "E2")["a"], 0);
        assert_eq!(row(&v, "E2")["lane"], 7);
        assert_eq!(row(&v, "E1")["setup"], 15);
        let rows = v["schedule"].as_array().unwrap();
        for (i, r) in rows.iter().enumerate() {
            let w = &v["state"]["work"][i];
            assert_eq!(w["baseline"], json!([r["a"], r["b"]]));
            assert_eq!(w["baseline_lane"], r["lane"]);
            assert_eq!(
                n(&r["b"]) - n(&r["a"]),
                n(&w["spec"]["minutes"]) + n(&r["setup"])
            );
            for key in w["inputs"].as_array().unwrap() {
                if let Some(p) = v["state"]["lots"][key.as_str().unwrap()]["producer"].as_str() {
                    assert!(n(&row(&v, p)["b"]) <= n(&r["a"]));
                }
            }
            for s in v["closed"][n(&r["lane"]) as usize].as_array().unwrap() {
                assert!(n(&r["b"]) <= n(&s[0]) || n(&r["a"]) >= n(&s[1]));
            }
            for s in &rows[..i] {
                if ["lane", "worker", "tool"]
                    .iter()
                    .any(|&k| !r[k].is_null() && r[k] == s[k])
                {
                    assert!(n(&r["b"]) <= n(&s["a"]) || n(&r["a"]) >= n(&s["b"]));
                }
            }
        }
    }
}
#[test]
fn actual_assignment_is_verified_snapshotted_and_carried_forward() {
    let v = ready(json!([sample()]), "base").unwrap();
    let start = command(&v, "E2");
    for (k, bad) in [
        ("lane", json!(3)),
        ("lane", json!(6)),
        ("worker", json!("OP02")),
        ("tool", json!("NO")),
        ("family", json!("A")),
        ("setup", json!(1)),
    ] {
        let mut event = start.clone();
        event["assigned"][k] = bad;
        assert!(ready(json!([sample(), event]), "base").is_err());
    }
    assert!(ready(json!([sample(),{"type":"start","id":"E2","at":0}]), "base").is_err());
    assert!(ready(json!([sample(), start, command(&v, "E1")]), "base").is_err());
    let done = json!({"type":"finish","at":65,"id":"E2","counts":[{"good":1,"hold":0,"scrap":0}]});
    let after = ready(json!([sample(), start, done]), "base").unwrap();
    assert_eq!(row(&after, "E1")["a"], 65);
    assert_eq!(row(&after, "E1")["setup"], 15);
    let next = command(&after, "E1");
    let removal = json!({"type":"rules","rules":{}});
    assert!(ready(json!([sample(), start, done, next, removal]), "base")
        .unwrap_err()
        .contains("OP01"));
    let retained = json!({"type":"rules","rules":{"workers":sample()["rules"]["workers"]}});
    let running = ready(json!([sample(), start, done, next, retained]), "base").unwrap();
    let r = row(&running, "E1");
    assert_eq!(r["b"], 140);
    assert_eq!(r["worker"], "OP01");
    assert_eq!(r["lane"], 7);
    assert_eq!(running["state"]["work"][3]["spec"]["lane"], 3);
}
#[test]
fn locks_cannot_be_moved_or_cancelled_and_conflicts_propagate() {
    let pins = json!({"type":"rules","rules":{"freeze":30,"overrides":[{"id":"G2","urgent":true},{"id":"Q1","pin":true}]}});
    for method in ["base", "ga", "sa", "mix"] {
        let v = ready(json!([pins]), method).unwrap();
        assert_eq!(row(&v, "G1")["locked"], true);
        assert_eq!(row(&v, "G1")["a"], 0);
        assert_eq!(row(&v, "G2")["locked"], false);
        assert_eq!(row(&v, "Q1")["locked"], true);
        assert_eq!(row(&v, "Q1")["a"], v["state"]["work"][6]["baseline"][0]);
    }
    assert!(ready(json!([pins,{"type":"cancel","id":"Q1"}]), "base").is_err());
    let conflict = json!({"type":"rules","rules":{"freeze":1,"stops":[{"lane":0,"start":0,"end":25,"reason":"点検"}]}});
    let v = ready(json!([conflict]), "mix").unwrap();
    assert!(row(&v, "G1")["reason"].as_str().unwrap().contains("固定"));
    assert_eq!(row(&v, "Q1")["status"], "blocked");
    assert!(ready(json!([conflict,{"type":"issue","method":"mix"}]), "mix").is_err());
}
#[test]
fn unqualified_or_insufficient_time_blocks_even_if_machine_is_open() {
    for rules in [
        json!({"processes":[{"code":"GAT","skill":"WIRE"}]}),
        json!({"shifts":[{"lane":0,"start":0,"end":29}]}),
        json!({"overrides":[{"id":"G1","earliest":44611}]}),
    ] {
        let v = ready(json!([{"type":"rules","rules":rules}]), "ga").unwrap();
        assert_eq!(row(&v, "G1")["status"], "blocked");
        assert!(row(&v, "A1")["a"].is_null());
        assert_eq!(row(&v, "D1")["status"], "pending");
    }
}
#[test]
fn malformed_plans_are_rejected() {
    for rules in [
        json!({"holidays":[31]}),
        json!({"shifts":[{"lane":64,"start":10,"end":30}]}),
        json!({"shifts":[{"lane":0,"start":0,"end":30},{"lane":0,"start":29,"end":60}]}),
        json!({"overrides":[{"id":"UNKNOWN","pin":true}]}),
        json!({"processes":[{"code":"GAT","alternatives":[4,4]}]}),
        json!({"workers":[{"id":"X","skills":[]}]}),
    ] {
        assert!(ready(json!([{"type":"rules","rules":rules}]), "base").is_err());
    }
}
#[test]
fn free_resources_and_tool_exclusivity_across_lanes() {
    let v=ready(json!([{"type":"rules","rules":{"processes":[{"code":"GAT","tool":"T"},{"code":"EPI","tool":"T","alternatives":[7]}]}}]),"base").unwrap();
    assert_eq!(row(&v, "E1")["a"], 30);
    let t = json!({"type":"rules","rules":{"processes":[{"code":"EPI","alternatives":[7]}]}});
    let p = ready(json!([t]), "base").unwrap();
    assert_eq!(row(&p, "E2")["lane"], 7);
    assert_eq!(row(&p, "E2")["a"], 0);
}

#[test]
fn reserved_slots_win_before_dispatch_and_avoid_collisions() {
    let event = json!({"type":"rules","rules":{"overrides":[{"id":"G1","earliest":40},{"id":"G2","pin":true}]}});
    for method in ["base", "ga", "sa", "mix"] {
        let v = ready(json!([event]), method).unwrap();
        assert_eq!(row(&v, "G2")["a"], 30);
        assert_eq!(row(&v, "G1")["a"], 60);
        assert!(v["schedule"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["status"] == "pending"));
        let start = command(&v, "G2");
        let v = ready(json!([event, start]), method).unwrap();
        assert_eq!(row(&v, "G1")["a"], 60);
    }
}
#[test]
fn fixed_worker_and_tool_are_reserved_on_other_machines_too() {
    for shared in [json!({"skill":"SK"}), json!({"tool":"T"})] {
        let mut a = shared.clone();
        a["code"] = json!("GAT");
        let mut b = shared;
        b["code"] = json!("EPI");
        let setup = json!({"type":"rules","rules":{"workers":[{"id":"OP","skills":["SK"]}],"processes":[a,b]}});
        let issue = json!({"type":"issue","method":"base"});
        let mut pins = setup.clone();
        pins["rules"]["overrides"] = json!([{"id":"G1","earliest":20},{"id":"E1","pin":true}]);
        let v = ready(json!([setup, issue, pins]), "base").unwrap();
        assert_eq!(row(&v, "E1")["a"], 30);
        assert_eq!(row(&v, "G1")["a"], 90);
    }
}
#[test]
fn fixed_setup_rejects_a_conflicting_alternate_before_it_starts() {
    let initial = json!({"type":"rules","rules":{"overrides":[{"id":"G2","earliest":120}]}});
    let issue = json!({"type":"issue","method":"base"});
    let pins = json!({"type":"rules","rules":{"overrides":[{"id":"G2","pin":true}],
 "changes":[{"lane":0,"from":"EPI","to":"GAT","minutes":10}],
 "processes":[{"code":"EPI","alternatives":[0]}]}});
    let mut events = json!([initial, issue, pins]);
    let v = ready(events.clone(), "base").unwrap();
    events.as_array_mut().unwrap().push(command(&v, "G1"));
    events.as_array_mut().unwrap().push(
        json!({"type":"finish","id":"G1","at":30,"counts":[{"good":1000,"scrap":0,"hold":0}]}),
    );
    let mut e = command(&v, "E1");
    e["assigned"]["lane"] = json!(0);
    e["at"] = json!(30);
    events.as_array_mut().unwrap().push(e);
    assert!(ready(events, "base").unwrap_err().contains("段取り"));
}
#[test]
fn future_stop_blocks_issue_but_retains_actuals_and_forecast() {
    let r =
        json!({"type":"rules","rules":{"stops":[{"lane":0,"start":30,"end":105,"reason":"点検"}]}});
    let start = command(&ready(json!([r]), "base").unwrap(), "G1");
    let forecast = json!({"type":"forecast","id":"G1","eta":75});
    let issue = json!({"type":"issue","method":"base"});
    let v = ready(json!([r, start, forecast]), "base").unwrap();
    assert_eq!(v["valid_forecasts"], false);
    assert_eq!(row(&v, "G1")["b"], 75);
    assert!(ready(json!([r, start, forecast, issue]), "base")
        .unwrap_err()
        .contains("非稼働"));
    assert!(ready(
        json!([r,start,forecast,{"type":"forecast","id":"G1","eta":30},issue]),
        "base"
    )
    .is_ok());
}
#[test]
fn issue_is_a_stable_snapshot_and_mismatched_assignments_fail() {
    let rules = json!({"type":"rules","rules":{"overrides":[{"id":"S2","pin":true},{"id":"A2","urgent":true},{"id":"E1","urgent":true,"earliest":200}],"stops":[{"lane":4,"start":340,"end":44640,"reason":"保全"}]}});
    for method in ["base", "ga", "sa", "mix"] {
        let v = ready(json!([rules]), method).unwrap();
        assert!(
            v["schedule"]
                .as_array()
                .unwrap()
                .iter()
                .all(|r| r["status"] == "pending"),
            "{}",
            v["schedule"]
        );
        let slots:Vec<_>=v["schedule"].as_array().unwrap().iter().map(|r|json!([r["id"],r["a"],r["b"],{"lane":r["lane"],"family":r["family"],"setup":r["setup"],"worker":r["worker"],"tool":r["tool"]}])).collect();
        let mut issue = json!({"type":"issue","method":method,"snapshot":{"version":"workshop-11","slots":slots}});
        let after = ready(json!([rules, issue, issue]), method).unwrap();
        assert_eq!(after["schedule"], v["schedule"]);
        issue["snapshot"]["slots"][0][1] = json!(50);
        assert!(ready(json!([rules, issue]), method).is_err());
    }
}

#[test]
fn expedite_cannot_take_the_material_window_of_a_fixed_successor() {
    let rules = json!({"type":"rules","rules":{"overrides":[{"id":"S1","pin":true},{"id":"G2","urgent":true}]}});
    for method in ["base", "ga", "sa", "mix"] {
        let v = ready(json!([rules]), method).unwrap();
        assert_eq!(row(&v, "G1")["a"], 0);
        assert_eq!(row(&v, "G2")["a"], 30);
        assert_eq!(row(&v, "S1")["a"], 30);
    }
}

#[test]
fn pinned_family_can_make_the_next_job_fit_a_short_shift() {
    let mut events = vec![
        json!({"type":"master","previous":0,"spec":{"code":"T","kind":"inspect","name":"検査","lane":6,"minutes":30,"inputs":[{"item":"X","unit":"個","qty":1}],"outputs":[{"item":"Y","unit":"個","qty":1}]}}),
        json!({"type":"receive","lot":"L","material":{"item":"X","qty":3,"unit":"個"}}),
    ];
    for id in ["A", "B", "C"] {
        events.push(json!({"type":"plan","id":id,"ticket":id,"code":"T","revision":1,"inputs":["L"],"due":120}));
    }
    let mut rules = json!({"type":"rules","rules":{"shifts":[{"lane":6,"start":0,"end":120}],"changes":[{"lane":6,"from":"A","to":"C","minutes":150}],"overrides":[{"id":"A","family":"A","urgent":true},{"id":"B","family":"B"},{"id":"C","family":"C"}]}});
    events.push(rules.clone());
    events.push(json!({"type":"issue","method":"base"}));
    rules["rules"]["overrides"][1]["pin"] = json!(true);
    events.push(rules);
    for method in ["base", "ga", "sa", "mix"] {
        let req =
            json!({"schema":"aps.workshop.v1","seed":"blank","method":method,"events":events});
        let v = schedule_core::execute(&serde_json::to_vec(&req).unwrap()).unwrap();
        assert_eq!(row(&v, "C")["a"], 60);
        assert_eq!(row(&v, "C")["setup"], 0);
    }
}
#[test]
fn manual_start_cannot_displace_the_parent_of_a_locked_task() {
    let rules = json!({"type":"rules","rules":{"overrides":[{"id":"S1","pin":true},{"id":"G2","urgent":true}]}});
    for method in ["base", "ga", "sa", "mix"] {
        let v = ready(json!([rules]), method).unwrap();
        let mut bad = command(&v, "G2");
        bad["at"] = json!(0);
        bad["method"] = json!(method);
        assert!(ready(json!([rules, bad]), method)
            .unwrap_err()
            .contains("固定作業 S1"));
        assert!(ready(json!([rules, command(&v, "G1")]), method).is_ok());
    }
}
