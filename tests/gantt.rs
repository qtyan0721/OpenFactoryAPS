use serde_json::{json, Value};
fn replay(seed: &str, events: Value, method: &str) -> Result<Value, String> {
    let v = json!({"schema":"aps.workshop.v1","seed":seed,"events":events,"method":method});
    schedule_core::execute(&serde_json::to_vec(&v).unwrap())
}
fn row<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap()
}
fn rules() -> Value {
    json!({"type":"rules","rules":{
        "workers":[{"id":"A","skills":["WIRE"],"shifts":[[0,20],[30,130]],"absences":[[45,55]]},
                   {"id":"B","skills":["WIRE"]},{"id":"C","skills":["PRESS"]}],
        "stops":[{"lane":0,"start":70,"end":90,"reason":"交換"}],
        "processes":[{"code":"GAT","skill":"WIRE"}],
        "overrides":[{"id":"G1","worker":"A"}]}})
}
#[test]
fn operator_and_equipment_must_be_free_simultaneously() {
    let plan = rules();
    let v = replay("ready", json!([plan]), "base").unwrap();
    let g = row(&v, "G1");
    assert_eq!((g["a"].as_u64(), g["b"].as_u64()), (Some(90), Some(120)));
    assert_eq!(g["worker"], "A");
    assert_eq!(v["worker_closed"]["A"][0], json!([20, 30]));
    assert_eq!(v["worker_closed"]["A"][1], json!([45, 55]));
    let mut start = json!({"type":"start","id":"G1","at":90,"assigned":{
      "worker":"A","lane":0,"setup":g["setup"],"family":g["family"],"tool":g["tool"]}});
    let actual = replay("ready", json!([plan, start]), "base").unwrap();
    assert!(actual["plan_history"]["undo"].is_null());
    let mut changed = plan.clone();
    changed["rules"]["overrides"] = json!([]);
    changed["rules"]["workers"][0]["absences"] = json!([[100, 110]]);
    assert_eq!(
        replay("ready", json!([plan, start, changed]), "base").unwrap()["valid_forecasts"],
        false
    );
    start["assigned"]["worker"] = json!("B");
    assert!(replay("ready", json!([plan, start]), "base").is_err());
    start["assigned"]["worker"] = json!("A");
    start["at"] = json!(30);
    assert!(replay("ready", json!([plan, start]), "base").is_err());
}
#[test]
fn no_overlapping_shifts_or_invalid_worker_substitutions() {
    for invalid in [
        json!({"shifts":[[0,30],[29,40]]}),
        json!({"shifts":[[0,1441]]}),
        json!({"absences":[[0,0]]}),
        json!({"absences":[[0,44641]]}),
        json!({"absences":[[5,12],[3,7]]}),
    ] {
        let mut e = rules();
        e["rules"]["workers"][0]
            .as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        assert!(replay("ready", json!([e]), "base").is_err());
    }
    for id in ["X", "C"] {
        let mut e = rules();
        e["rules"]["overrides"][0]["worker"] = json!(id);
        assert!(replay("ready", json!([e]), "base").is_err());
    }
    for (pin, freeze) in [(true, 0), (false, 91)] {
        let mut e = rules();
        e["rules"]["overrides"][0] = json!({"id":"G1","worker":"B","pin":pin});
        e["rules"]["freeze"] = json!(freeze);
        assert!(replay(
            "ready",
            json!([rules(),{"type":"issue","method":"base"},e]),
            "base"
        )
        .is_err());
    }
}
#[test]
fn staff_seed_and_searches_respect_shifts_setup_and_occupancy() {
    let input: Value = serde_json::from_str(include_str!("../examples/staff.json")).unwrap();
    let sample = schedule_core::execute(&serde_json::to_vec(&input).unwrap()).unwrap();
    for method in ["base", "ga", "sa", "mix"] {
        let v = replay("staff", json!([]), method).unwrap();
        if method == "base" {
            assert_eq!(sample["schedule"], v["schedule"]);
        }
        let rows = v["schedule"].as_array().unwrap();
        assert_eq!(rows.len(), 40);
        assert_eq!(v["worker_closed"].as_object().unwrap().len(), 6);
        assert_eq!(rows.iter().filter(|r| r["worker"].is_string()).count(), 35);
        assert!(v["plan_history"]["undo"].is_null());
        for (i, r) in rows.iter().enumerate() {
            let Some(person) = r["worker"].as_str() else {
                continue;
            };
            let a = r["a"].as_u64().unwrap();
            let b = r["b"].as_u64().unwrap();
            for closed in v["worker_closed"][person].as_array().unwrap() {
                assert!(b <= closed[0].as_u64().unwrap() || a >= closed[1].as_u64().unwrap());
            }
            for prev in &rows[..i] {
                if prev["worker"] == person || prev["lane"] == r["lane"] {
                    assert!(b <= prev["a"].as_u64().unwrap() || a >= prev["b"].as_u64().unwrap());
                }
            }
        }
    }
}
#[test]
fn undo_redo_one_batch_preserves_actuals_baseline_and_issue() {
    let run = |events| replay("staff", events, "base").unwrap();
    let base = run(json!([]));
    let mut rules = base["state"]["rules"].clone();
    let arr = rules["overrides"].as_array_mut().unwrap();
    arr.push(json!({"id":"H104-1-A","worker":"P01","earliest":360}));
    arr.push(json!({"id":"H104-1-I","earliest":440}));
    let edit = json!({"type":"rules","rules":rules});
    let changed = run(json!([edit]));
    assert_eq!(row(&changed, "H104-1-A")["worker"], "P01");
    assert_ne!(changed["schedule"], base["schedule"]);
    let undo = json!({"type":"undo_plan","target":1});
    let redo = json!({"type":"redo_plan","target":1});
    let restored = run(json!([edit, undo]));
    let again = run(json!([edit, undo, redo]));
    for k in ["schedule", "state"] {
        assert_eq!(restored[k], base[k]);
        assert_eq!(again[k], changed[k]);
    }
    assert_eq!(restored["plan_history"]["redo"], 1);
    assert_eq!(again["plan_history"]["undo"], 1);
}
#[test]
fn history_has_lifo_identity_branching_and_event_barriers() {
    let run = |events| replay("ready", events, "base");
    let a = rules();
    let b = json!({"type":"rules","rules":{}});
    let u = json!({"type":"undo_plan","target":1});
    let v = json!({"type":"undo_plan","target":2});
    let r = json!({"type":"redo_plan","target":1});
    assert!(run(json!([a, b, u])).is_err());
    assert!(run(json!([a, u, b, r])).is_err());
    assert!(run(json!([a,{"type":"issue","method":"base"},u])).is_err());
    let clear = run(json!([a, b, v, u])).unwrap();
    assert!(clear["state"]["rules"].is_null());
    assert_eq!(clear["plan_history"]["redo_count"], 2);
    assert_eq!(
        run(json!([a, b, v, u, r])).unwrap()["state"],
        run(json!([a])).unwrap()["state"]
    );
}
