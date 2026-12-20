use serde_json::{json, Value};
fn run(seed: &str, events: Value, method: &str) -> Result<Value, String> {
    let q = json!({"schema":"aps.workshop.v1","seed":seed,"method":method,"events":events});
    schedule_core::execute(&serde_json::to_vec(&q).unwrap())
}
fn plan(events: Value) -> Value {
    run("workforce", events, "base").unwrap()
}
fn row<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap()
}
fn command(r: &Value) -> Value {
    let mut assigned = json!({});
    for k in ["lane", "setup", "family", "worker", "tool", "team"] {
        assigned[k] = r[k].clone();
    }
    json!({"type":"start","method":"base","id":r["id"],"at":r["a"],"assigned":assigned})
}
fn edit(v: &Value) -> Value {
    json!({"type":"rules","rules":v["state"]["rules"]})
}
#[test]
fn sample_is_reproducible_and_billable_time_is_the_union() {
    let v = plan(json!([]));
    let example = schedule_core::execute(include_bytes!("../examples/workforce.json")).unwrap();
    assert_eq!(v["schedule"], example["schedule"]);
    let epi = row(&v, "E1");
    assert_eq!(epi["team"]["duration"], 75);
    assert_eq!(
        epi["team"]["duties"],
        json!([
        {"worker":"P02","phase":0,"a":0,"b":10,"shared":false},
        {"worker":"P02","phase":2,"a":70,"b":75,"shared":false}])
    );
    assert_eq!(
        row(&v, "G1")["team"]["duties"][1],
        row(&v, "G2")["team"]["duties"][1]
    );
    let crew = &row(&v, "A1")["team"]["duties"];
    assert_eq!(crew[1]["worker"], "P06");
    assert_eq!(crew[2]["worker"], "P05");
    assert_eq!(crew[1]["a"], 100);
    assert_eq!(crew[2]["b"], 128);
    assert_eq!(row(&v, "S1")["team"]["duties"][0]["b"], 55);
    assert_eq!(row(&v, "S1")["team"]["duties"][1]["a"], 55);
    let m = &v["workforce"];
    assert_eq!(m["extra_minutes"], 8);
    assert_eq!(m["overtime"], 320);
    assert_eq!(m["support_minutes"], 39);
    assert_eq!(m["minutes"], 366);
    assert_eq!(m["regular"], 12675);
    assert_eq!(m["total"], 41124);
}
#[test]
fn a_crew_cannot_be_forged_or_started_early() {
    let v = plan(json!([]));
    let e = command(row(&v, "E1"));
    for patch in [
        json!({"worker":"P04"}),
        json!({"team":null}),
        json!({"team":{"load":10,"unload":5,"duration":1,"duties":[]}}),
    ] {
        let mut t = e.clone();
        t["assigned"]
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(run("workforce", json!([t]), "base").is_err());
    }
    let mut late = e.clone();
    late["at"] = json!(1);
    assert!(run("workforce", json!([late]), "base").is_err());
    let running = plan(json!([e]));
    assert_eq!(row(&running, "E1")["b"], 75);
    let after = plan(json!([e,{"type":"forecast","id":"E1","eta":110}]));
    assert_eq!(row(&after, "E1")["team"]["duties"][1]["a"], 105);
    assert_eq!(row(&after, "E1")["team"]["duties"][1]["b"], 110);
    assert_eq!(after["state"]["work"][3]["actual"]["team"]["duration"], 75);
    assert!(row(&after, "D1")["a"].as_u64().unwrap() >= 110);
    let mut change = edit(&v);
    change["rules"]["workers"][1]["absences"] = json!([[70, 75]]);
    let conflict = plan(json!([e, change]));
    assert_eq!(conflict["valid_forecasts"], false);
    assert!(run(
        "workforce",
        json!([e,change,{"type":"issue","method":"base"}]),
        "base"
    )
    .is_err());
}
#[test]
fn lowered_parallel_limit_and_pin_preserve_every_reservation() {
    let v = plan(json!([]));
    let mut change = edit(&v);
    change["rules"]["workers"][2]["profile"]["parallel"] = json!(1);
    change["rules"]["overrides"] = json!([{"id":"G1","pin":true}]);
    let a = plan(json!([change]));
    assert_eq!(row(&a, "G1")["team"], row(&v, "G1")["team"]);
    assert!(row(&a, "G2")["a"].as_u64().unwrap() >= 30);
    change["rules"]["overrides"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"G2","pin":true}));
    let blocked = plan(json!([change]));
    assert_eq!(row(&blocked, "G1")["status"], "blocked");
    assert_eq!(row(&blocked, "S1")["status"], "blocked");
    assert!(run(
        "workforce",
        json!([change,{"type":"issue","method":"base"}]),
        "base"
    )
    .is_err());
}
#[test]
fn capacity_includes_shared_attention_excludes_exclusive_work() {
    let mut c = json!({"type":"rules","rules":{"labor":{},"workers":[{"id":"W","skills":["Q"],"profile":{"parallel":2,"wage":1200}}],
        "processes":[{"code":"GAT","skill":"Q","alternatives":[7],"crew":{"counts":[0,1,0],"monitor":true}},{"code":"EPI","skill":"Q"}]}});
    let v = run("ready", json!([c]), "base").unwrap();
    assert_eq!(row(&v, "G1")["a"], 0);
    assert_eq!(row(&v, "E1")["a"], 30);
    c["rules"]["processes"][1]["crew"] = json!({"counts":[0,1,0],"monitor":true});
    let v = run("ready", json!([c]), "base").unwrap();
    assert_eq!(row(&v, "E1")["a"], 0);
    assert_eq!(row(&v, "G2")["a"], 30);
    assert_eq!(v["workforce"]["minutes"], 120);
    assert_eq!(v["workforce"]["regular"], 2400);
}
#[test]
fn efficacy_uses_slowest_member_ceil_and_day_replacement() {
    let c = json!({"type":"rules","rules":{"labor":{},"workers":[
        {"id":"B","skills":["Q"],"profile":{"efficiency":{"Q":160}}},
        {"id":"A","skills":["Q"],"profile":{"efficiency":{"Q":125},"roster":[{"day":0,"shifts":[]},{"day":1,"shifts":[[5,30]]}]}}],
        "processes":[{"code":"GAT","skill":"Q","crew":{"counts":[0,2,0]}}]}});
    let v = run("ready", json!([c]), "base").unwrap();
    assert_eq!(row(&v, "G1")["a"], 1445);
    assert_eq!(row(&v, "G1")["b"], 1469);
    assert_eq!(row(&v, "G2")["a"], 2880);
}
#[test]
fn no_substitution_of_unqualified_operators_or_incomplete_handoff() {
    let v = plan(json!([]));
    let mut c = edit(&v);
    c["rules"]["workers"][3]["absences"] = json!([[55, 56]]);
    let after = plan(json!([c]));
    assert!(row(&after, "S1")["a"].as_u64().unwrap() >= 56);
    c["rules"]["processes"][5]["crew"]["counts"] = json!([1, 4, 1]);
    let missing = plan(json!([c]));
    assert_eq!(row(&missing, "A1")["status"], "blocked");
    assert_eq!(row(&missing, "Q1")["status"], "blocked");
}
#[test]
fn options_modify_real_assignments_and_undo_restores_all_inputs() {
    let before = plan(json!([]));
    let mut c = edit(&before);
    c["rules"]["labor"]["support"] = json!(false);
    c["rules"]["labor"]["overtime"] = json!(false);
    let changed = plan(json!([c]));
    assert_eq!(changed["workforce"]["extra_minutes"], 0);
    assert_eq!(changed["workforce"]["support_minutes"], 0);
    assert!(changed["workforce"]["late"].as_u64() > before["workforce"]["late"].as_u64());
    let back = plan(json!([c,{"type":"undo_plan","target":1}]));
    for k in ["state", "schedule", "workforce"] {
        assert_eq!(back[k], before[k]);
    }
}
#[test]
fn abnormal_calendar_skill_and_rate_inputs_are_rejected() {
    let v = plan(json!([]));
    for bad in [
        json!({"wage":-1}),
        json!({"parallel":0}),
        json!({"parallel":9}),
        json!({"efficiency":{"EPI":100}}),
        json!({"efficiency":{"WIRE":401}}),
        json!({"extra":[[20,60]]}),
        json!({"extra":[[60,80],[79,90]]}),
        json!({"extra":[[1439,1441]]}),
        json!({"roster":[{"day":1,"shifts":[]},{"day":1,"shifts":[]}]}),
    ] {
        let mut c = edit(&v);
        c["rules"]["workers"][0]["profile"] = bad;
        assert!(run("workforce", json!([c]), "base").is_err())
    }
    for bad in [
        json!({"counts":[1,2,1],"monitor":true,"unload":8}),
        json!({"counts":[1,1,2]}),
        json!({"counts":[0,0,0],"handover":true}),
        json!({"counts":[1,9,1],"unload":8}),
    ] {
        let mut c = edit(&v);
        c["rules"]["processes"][0]["crew"] = bad;
        assert!(run("workforce", json!([c]), "base").is_err());
    }
}
#[test]
fn one_furnace_run_is_paid_once_and_has_one_immutable_team() {
    let mut fixture: Value =
        serde_json::from_str(include_str!("../examples/furnace.json")).unwrap();
    let events = fixture["events"].as_array_mut().unwrap();
    events.push(json!({"type":"rules","rules":{"labor":{},"workers":[{"id":"W","skills":["F"],"profile":{"wage":3600,"efficiency":{"F":200}}}],
        "processes":[{"code":"EPI","skill":"F","crew":{"load":10,"unload":5,"counts":[1,0,1]}}]}}));
    let v = run("ready", json!(events), "base").unwrap();
    let e = row(&v, "E1");
    assert_eq!(e["b"], 75);
    assert_eq!(e["team"], row(&v, "E2")["team"]);
    assert_eq!(v["workforce"]["minutes"], 15);
    assert_eq!(v["workforce"]["regular"], 900);
    events.push(json!({"type":"start_run","id":"RUN01","at":0,"method":"base","assigned":command(e)["assigned"]}));
    let r = run("ready", json!(events), "base").unwrap();
    assert_eq!(row(&r, "E2")["status"], "running");
    assert_eq!(r["workforce"]["minutes"], 15);
}

#[test]
fn price_of_lateness_can_change_the_team_and_duration() {
    let mut c = json!({"type":"rules","rules":{"labor":{"late":0,"idle":0},"processes":[{"code":"GAT","skill":"WIRE"}],
    "workers":[{"id":"FAST","skills":["WIRE"],"profile":{"wage":6000,"efficiency":{"WIRE":200}}},
               {"id":"LOW","skills":["WIRE"],"profile":{"wage":600}}]}});
    let cheap = run("ready", json!([c]), "base").unwrap();
    c["rules"]["labor"]["late"] = json!(1000);
    let fast = run("ready", json!([c]), "base").unwrap();
    assert_eq!(row(&cheap, "G1")["worker"], "LOW");
    assert_eq!(row(&fast, "G1")["worker"], "FAST");
    assert_eq!(row(&fast, "G1")["b"], 15);
    assert_eq!(cheap["workforce"]["regular"], 600);
    assert!(fast["workforce"]["late"].as_u64() < cheap["workforce"]["late"].as_u64());
}

#[test]
fn live_crew_protects_each_member_and_allows_incremental_legacy_repairs() {
    let rules = json!({"type":"rules","rules":{"labor":{},"workers":[
        {"id":"A","skills":["Q"]},{"id":"B","skills":["Q"]},{"id":"C","skills":["Q"]}],
        "processes":[{"code":"GAT","skill":"Q","crew":{"counts":[0,2,0]}}]}});
    let v = run("ready", json!([rules]), "base").unwrap();
    let work = row(&v, "G1");
    let start = command(work);
    let crew = work["team"]["duties"].as_array().unwrap();
    assert_eq!(crew.len(), 2);
    let remove = |ids: &[&Value]| {
        let mut r = rules.clone();
        r["rules"]["workers"]
            .as_array_mut()
            .unwrap()
            .retain(|w| !ids.contains(&&w["id"]));
        r
    };
    for duty in crew {
        let worker = &duty["worker"];
        let change = remove(&[worker]);
        let err = run("ready", json!([rules, start, change]), "base").unwrap_err();
        assert!(
            err.contains("G1") && err.contains(worker.as_str().unwrap()),
            "{err}"
        );
    }
    let first = &crew[0]["worker"];
    let second = &crew[1]["worker"];
    let both = remove(&[first, second]);
    let one = remove(&[first]);
    let request = |events: Value| {
        schedule_core::execute(&serde_json::to_vec(&json!({
        "schema":"aps.workshop.v1","seed":"ready","method":"base","recorded":3,"events":events
    })).unwrap())
    };
    let repaired = request(json!([rules, start, both, one])).unwrap();
    assert_eq!(repaired["missing_workers"]["G1"], json!([first]));
    assert_eq!(repaired["valid_forecasts"], false);
    assert!(request(json!([rules, start, one, both])).is_err());
    assert_eq!(
        request(json!([rules, start, both, one, rules])).unwrap()["missing_workers"],
        json!({})
    );
}
#[test]
fn shift_handover_keeps_the_next_operator_on_the_roster() {
    let rules = json!({"type":"rules","rules":{"labor":{},"workers":[
        {"id":"A","skills":["Q"],"shifts":[[0,15]]},{"id":"B","skills":["Q"],"shifts":[[15,180]]}],
        "processes":[{"code":"GAT","skill":"Q","crew":{"counts":[0,1,0],"handover":true}}]}});
    let v = run("ready", json!([rules]), "base").unwrap();
    let start = command(row(&v, "G1"));
    assert_eq!(start["assigned"]["worker"], "A");
    assert_eq!(start["assigned"]["team"]["duties"][1]["worker"], "B");
    let mut change = rules.clone();
    change["rules"]["workers"].as_array_mut().unwrap().pop();
    let result = run("ready", json!([rules, start, change]), "base").unwrap_err();
    assert!(
        result.contains("G1") && result.contains("担当者 B"),
        "{result}"
    );
}
