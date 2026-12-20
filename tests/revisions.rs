use serde_json::{json, Value};

fn sample() -> Value {
    serde_json::from_str(include_str!("../examples/revisions.json")).unwrap()
}
fn calc(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn add(v: &mut Value, e: Value) {
    v["events"].as_array_mut().unwrap().push(e);
}
fn row<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap()
}

#[test]
fn qualifications_tools_and_alternatives_are_isolated_for_mixed_production() {
    let mut q = sample();
    for order in 0..2 {
        if order == 1 {
            q["events"][1]["rules"]["processes"]
                .as_array_mut()
                .unwrap()
                .reverse();
        }
        for method in ["base", "ga", "sa", "mix"] {
            q["method"] = json!(method);
            let v = calc(&q).unwrap();
            let (old, new) = (row(&v, "OLD-1-A"), row(&v, "NEW-1-A"));
            assert_eq!((&old["worker"], &old["tool"]), (&json!("A"), &json!("J1")));
            assert_eq!((&new["worker"], &new["tool"]), (&json!("B"), &json!("J2")));
            assert_eq!(v["route_lanes"]["OLD-1-A"], json!([5]));
            assert_eq!(v["route_lanes"]["NEW-1-A"], json!([5, 7]));
            assert_eq!(old["b"], 10);
            assert_eq!(new["b"], 9);
        }
    }
}

fn demo() -> Value {
    json!({"schema":"aps.workshop.v1","seed":"revisions","method":"base","events":[]})
}
#[test]
fn changing_defaults_keeps_frozen_and_revision_specific_assignments() {
    let mut q = demo();
    let original = calc(&q).unwrap();
    let orders = &original["state"]["catalog"]["issued_conditions"];
    assert_eq!(orders["OLD"]["A"]["revision"], 1);
    assert_eq!(orders["NEW"]["A"]["requirement"]["skill"], "S2");
    assert_eq!(orders["OLD"]["A"]["requirement"]["skill"], "S");
    let mut change = sample()["events"][1].clone();
    change["rules"]["processes"][0] =
        json!({"code":"FIT","skill":"QA","tool":"COMMON","alternatives":[4]});
    add(&mut q, change);
    let v = calc(&q).unwrap();
    assert_eq!(row(&v, "OLD-1-A")["worker"], "A");
    assert_eq!(row(&v, "NEW-1-A")["worker"], "B");
    assert_eq!(v["route_lanes"]["OLD-1-A"], json!([5]));
    assert_eq!(v["route_lanes"]["NEW-1-A"], json!([5, 7]));
    assert_eq!(orders, &v["state"]["catalog"]["issued_conditions"]);
    add(&mut q, json!({"type":"undo_plan","target":1}));
    assert_eq!(calc(&q).unwrap()["schedule"], original["schedule"]);
    add(&mut q, json!({"type":"redo_plan","target":1}));
    assert_eq!(calc(&q).unwrap()["schedule"], v["schedule"]);
}

#[test]
fn explicit_empty_row_and_removal_are_distinct_from_a_legacy_default() {
    let mut q = sample();
    q["events"][2]["batch"]["orders"][0]
        .as_object_mut()
        .unwrap()
        .remove("lock_conditions");
    let p = &mut q["events"][1]["rules"]["processes"];
    p[0]["alternatives"] = json!([4]);
    p[1] = json!({"code":"FIT","revision":2});
    let v = calc(&q).unwrap();
    let new = row(&v, "NEW-1-A");
    assert!(new["worker"].is_null() && new["tool"].is_null());
    assert_eq!(v["route_lanes"]["NEW-1-A"], json!([5]));
    q["events"][1]["rules"]["processes"]
        .as_array_mut()
        .unwrap()
        .remove(1);
    let legacy = calc(&q).unwrap();
    assert_eq!(row(&legacy, "NEW-1-A")["worker"], "A");
    assert_eq!(row(&legacy, "NEW-1-A")["tool"], "J1");
    assert_eq!(legacy["route_lanes"]["NEW-1-A"], json!([5, 4]));
    q["events"][1]["rules"]["processes"][0]["skill"] = json!("S2");
    let changed = calc(&q).unwrap();
    assert_eq!(row(&changed, "OLD-1-A")["worker"], "B");
    assert_eq!(row(&changed, "NEW-1-A")["worker"], "B");
}

#[test]
fn scope_must_be_explicit_valid_unique_and_obeyed_by_pins() {
    for bad in [
        json!(0),
        json!(-1),
        json!(3),
        json!("2"),
        json!(null),
        json!(1.5),
    ] {
        let mut q = sample();
        q["events"][1]["rules"]["processes"][1]["revision"] = bad;
        assert!(calc(&q).is_err());
    }
    for index in [0, 1] {
        let mut q = sample();
        let rows = q["events"][1]["rules"]["processes"].as_array_mut().unwrap();
        rows.push(rows[index].clone());
        assert!(calc(&q).unwrap_err().contains("重複"));
    }
    for invalid in [
        json!({"id":"OLD-1-A","worker":"B"}),
        json!({"id":"NEW-1-A","worker":"A"}),
        json!({"id":"OLD-1-A","lane":7}),
    ] {
        let mut q = demo();
        let mut change = sample()["events"][1].clone();
        change["rules"]["overrides"] = json!([invalid]);
        add(&mut q, change);
        assert!(calc(&q).is_err());
    }
}

#[test]
fn copy_effective_conditions_for_a_conditions_only_revision_and_preserve_bom() {
    let mut q = demo();
    let v = calc(&q).unwrap();
    let spec = &v["state"]["masters"]["FIT"][1];
    let mut edit = json!({"type":"master","previous":2,"spec":spec});
    let fail = |e: &Value| {
        let mut q = demo();
        add(&mut q, e.clone());
        assert!(calc(&q).is_err());
    };
    fail(&edit);
    for invalid in [0, 3] {
        edit["copy_conditions_from"] = json!(invalid);
        fail(&edit);
    }
    edit["copy_conditions_from"] = json!(2);
    add(&mut q, edit);
    let after = calc(&q).unwrap();
    assert_eq!(after["state"]["masters"]["FIT"][2], *spec);
    assert_eq!(after["state"]["catalog"], v["state"]["catalog"]);
    assert_eq!(after["schedule"], v["schedule"]);
    let copied = after["state"]["rules"]["processes"]
        .as_array()
        .unwrap()
        .last()
        .unwrap();
    assert_eq!(copied["revision"], 3);
    assert_eq!(copied["skill"], "S2");
    assert_eq!(copied["alternatives"], json!([7]));
    let mut q = demo();
    add(
        &mut q,
        json!({"type":"master","previous":2,"spec":spec,"copy_conditions_from":1}),
    );
    let after = calc(&q).unwrap();
    assert_eq!(after["state"]["rules"]["processes"][3]["skill"], "S");
}

#[test]
fn bom_input_identity_is_preserved_without_double_counting_intermediates() {
    let mut q = sample();
    let x = &mut q["events"][0]["batch"];
    x["masters"][1]["inputs"] = json!([{"item":"WIRE","qty":1},{"item":"TERM","qty":2},{"item":"SEAL","qty":1},{"item":"TERM","qty":1}]);
    x["routes"][1]["steps"][0]["sources"] = json!(["@W", "@T", "@P", "@T"]);
    assert!(calc(&q).unwrap_err().contains("供給元が重複"));
    // A shared raw slot is legal across steps, never twice in one step.
    let mut q = sample();
    let batch = &mut q["events"][0]["batch"];
    batch["masters"][2]["kind"] = json!("assemble");
    batch["masters"][2]["inputs"] = json!([{"item":"BODY","qty":1},{"item":"TERM","qty":1}]);
    for r in batch["routes"].as_array_mut().unwrap() {
        r["steps"][1]["sources"] = json!(["A.1", "@T"]);
    }
    let v = calc(&q).unwrap();
    let d = &v["state"]["catalog"]["routes"]["HAR"][1];
    assert_eq!(d["bom"]["T"]["qty"], 4);
    assert_eq!(d["bom"].as_object().unwrap().len(), 3);
    assert_eq!(d["inputs"].as_array().unwrap().len(), 5);
    assert_eq!(d["inputs"][4]["input"], 2);
    assert_eq!(d["inputs"][3]["source"], "A.1");
    assert_eq!(d["inputs"][3]["material"]["item"], "ハーネス組立品");
    assert_eq!(v["state"]["lots"]["T01"]["reserved"], 7);
}

#[test]
fn minimum_efficiency_applies_to_every_phase_even_with_fixed_processing_time() {
    let mut q = sample();
    let r = &mut q["events"][1]["rules"];
    r["labor"] = json!({});
    r["workers"][1]["profile"] = json!({"efficiency":{"S2":150}});
    r["processes"][1]["crew"] =
        json!({"load":1,"unload":1,"counts":[1,1,1],"min_efficiency":[150,150,150]});
    let v = calc(&q).unwrap();
    assert_eq!(row(&v, "NEW-1-A")["team"]["duration"], 8);
    q["events"][1]["rules"]["processes"][1]["crew"]["fixed_time"] = json!(true);
    let v = calc(&q).unwrap();
    assert_eq!(row(&v, "NEW-1-A")["team"]["duration"], 11);
    for k in 0..3 {
        let mut v = q.clone();
        v["events"][1]["rules"]["processes"][1]["crew"]["min_efficiency"][k] = json!(151);
        let result = calc(&v).unwrap();
        assert_eq!(row(&result, "NEW-1-A")["status"], "blocked");
        assert_eq!(row(&result, "OLD-1-A")["worker"], "A");
    }
    for bad in [
        json!([0, 24, 0]),
        json!([0, 401, 0]),
        json!([100, 100]),
        json!([100, 0, 0]),
    ] {
        let mut v = q.clone();
        v["events"][1]["rules"]["processes"][1]["crew"] =
            json!({"counts":[0,1,0],"min_efficiency":bad});
        assert!(calc(&v).is_err());
    }
}

#[test]
fn forecast_and_actual_orders_use_the_same_revisions_but_reserve_once() {
    let mut q = sample();
    q["events"].as_array_mut().unwrap().pop();
    add(
        &mut q,
        json!({"type":"mrp_plan","plan":{"policies":[],"demands":[
            {"kind":"route","id":"F1","route":"HAR","revision":1,"sets":1,"due":100},
            {"kind":"route","id":"F2","route":"HAR","revision":2,"sets":1,"due":100}
        ]}}),
    );
    let v = calc(&q).unwrap();
    let op = |id: &str| {
        v["delivery"]["operations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|o| o["id"] == id)
            .unwrap()
    };
    assert_eq!(op("~F1:1:A")["lane"], 5);
    assert_eq!(op("~F2:1:A")["lane"], 7);
    assert_eq!(op("~F2:1:A")["a"], 0);
    assert_eq!(v["mrp"]["items"]["TERM"]["gross"], 5);
    assert_eq!(v["mrp"]["items"]["SEAL"]["gross"], 1);
    assert!(
        v["mrp"]["items"]["BODY"]["gross"]
            .as_u64()
            .unwrap_or_default()
            == 0
    );
    assert_eq!(v["state"]["lots"]["T01"]["reserved"], 0);
    let mut batch = sample()["events"][2].clone();
    for (i, o) in batch["batch"]["orders"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        o["id"] = json!(format!("F{}", i + 1));
        o["due"] = json!(100);
    }
    add(&mut q, batch);
    let firm = calc(&q).unwrap();
    assert_eq!(firm["state"]["lots"]["T01"]["reserved"], 5);
    assert_eq!(row(&firm, "F1-1-A")["worker"], "A");
    assert_eq!(row(&firm, "F2-1-A")["worker"], "B");
    assert_eq!(firm["state"]["mrp"]["plan"]["demands"], json!([]));
}

#[test]
fn editing_new_qualification_does_not_rewrite_a_running_assignment_or_accept_stale_start() {
    let mut q = demo();
    let before = calc(&q).unwrap();
    let active = row(&before, "NEW-1-A");
    let mut assigned = json!({});
    for key in ["lane", "worker", "tool", "family", "setup", "team"] {
        assigned[key] = active[key].clone();
    }
    let start =
        json!({"type":"start","id":"NEW-1-A","at":active["a"],"method":"base","assigned":assigned});
    let mut change = sample()["events"][1].clone();
    change["rules"]["processes"][1]["skill"] = json!("QA");
    let mut fresh = demo();
    add(&mut fresh, change.clone());
    let v = calc(&fresh).unwrap();
    assert_eq!(row(&v, "OLD-1-A")["worker"], "A");
    assert_eq!(row(&v, "NEW-1-A")["worker"], "C");
    add(&mut fresh, start.clone());
    assert!(calc(&fresh).is_err());
    add(&mut q, start);
    add(&mut q, change);
    let actual = calc(&q).unwrap();
    assert_eq!(row(&actual, "NEW-1-A")["status"], "running");
    assert_eq!(row(&actual, "NEW-1-A")["worker"], "B");
    assert_eq!(row(&actual, "OLD-1-A")["worker"], "A");
}

#[test]
fn one_tool_only_in_frozen_conditions_cannot_run_on_two_machines_at_once() {
    let mut q = sample();
    for p in q["events"][1]["rules"]["processes"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .take(2)
    {
        p["tool"] = json!("SHARED");
    }
    q["events"][2]["batch"]["orders"][1]["lock_conditions"] = json!(true);
    let mut edit = sample()["events"][1].clone();
    edit["rules"]["processes"] = json!([{"code":"TEST","skill":"QA"}]);
    add(&mut q, edit);
    for method in ["base", "ga", "sa", "mix"] {
        q["method"] = json!(method);
        let v = calc(&q).unwrap();
        let (a, b) = (row(&v, "OLD-1-A"), row(&v, "NEW-1-A"));
        assert_eq!(
            (a["tool"].as_str(), b["tool"].as_str()),
            (Some("SHARED"), Some("SHARED"))
        );
        assert_eq!(v["route_lanes"]["NEW-1-A"], json!([5, 7]));
        assert!(
            a["b"].as_u64().unwrap() <= b["a"].as_u64().unwrap()
                || b["b"].as_u64().unwrap() <= a["a"].as_u64().unwrap()
        );
    }
}
#[test]
fn frozen_unattended_phase_and_qualification_survive_an_edit_but_availability_is_live() {
    let mut q = sample();
    let r = &mut q["events"][1]["rules"];
    r["labor"] = json!({});
    r["processes"][0]["crew"] = json!({"load":2,"counts":[1,0,0],"min_efficiency":[100,0,0]});
    let mut change = sample()["events"][1].clone();
    change["rules"]["labor"] = json!({});
    change["rules"]["processes"][0]["skill"] = json!("S2");
    add(&mut q, change);
    let v = calc(&q).unwrap();
    let old = row(&v, "OLD-1-A");
    assert_eq!(old["team"]["duration"], 12);
    assert_eq!(
        old["team"]["duties"],
        json!([{"worker":"A","a":0,"b":2,"phase":0,"shared":false}])
    );
    let mut off = q.clone();
    off["events"][3]["rules"]["workers"][0]["skills"] = json!(["OTHER"]);
    assert_eq!(row(&calc(&off).unwrap(), "OLD-1-A")["status"], "blocked");
    add(&mut q, sample()["events"][1].clone());
    assert!(calc(&q).is_err());
}
#[test]
fn a_frozen_order_cannot_silently_change_version_or_inherit_a_new_requirement() {
    let mut q = sample();
    let rules = &mut q["events"][1]["rules"];
    rules["processes"].as_array_mut().unwrap().remove(0);
    add(&mut q, sample()["events"][1].clone());
    let v = calc(&q).unwrap();
    assert!(row(&v, "OLD-1-A")["worker"].is_null());
    assert!(v["state"]["catalog"]["issued_conditions"]["OLD"]["A"]["requirement"].is_null());
    add(
        &mut q,
        json!({"type":"revise","id":"OLD-1-A","revision":2,"inputs":["W01","T01","P01"],"due":90}),
    );
    assert!(calc(&q).unwrap_err().contains("発行時の条件"));
}
#[test]
fn one_furnace_run_uses_one_revision_specific_resource_set() {
    let mut q: Value = serde_json::from_str(include_str!("../examples/furnace.json")).unwrap();
    add(
        &mut q,
        json!({"type":"rules","rules":{
          "workers":[{"id":"P","skills":["HOT"]}],
          "processes":[{"code":"EPI","skill":"OTHER","tool":"LEGACY"},
            {"code":"EPI","revision":1,"skill":"HOT","tool":"R1","alternatives":[7]}]
        }}),
    );
    let v = calc(&q).unwrap();
    for id in ["E1", "E2"] {
        let data = row(&v, id);
        assert_eq!(data["worker"], "P");
        assert_eq!(data["tool"], "R1");
        assert_eq!(data["lane"], 3);
        assert_eq!(data["a"], 0);
        assert_eq!(data["b"], 60);
    }
}
