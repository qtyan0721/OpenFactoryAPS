use serde_json::{json, Value};

fn plan(seed: &str, events: Value, method: &str) -> Result<Value, String> {
    let req = json!({"schema":"aps.workshop.v1","seed":seed,"events":events,"method":method});
    schedule_core::execute(&serde_json::to_vec(&req).unwrap())
}
fn row<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap()
}
fn margins(v: &Value) -> Vec<i64> {
    v["delivery"]["orders"]
        .as_object()
        .unwrap()
        .values()
        .map(|o| o["margin"].as_i64().unwrap())
        .collect()
}
fn rule(id: &str, lane: usize) -> Value {
    json!({"type":"rules","rules":{"processes":[{"code":"EPI","alternatives":[7]}],
         "overrides":[{"id":id,"lane":lane}]}})
}
#[test]
fn dispatch_recovery_changes_five_orders_without_moving_actuals_or_baselines() {
    let a = plan("dispatch", json!([]), "base").unwrap();
    let v: Value = serde_json::from_str(include_str!("../examples/dispatch.json")).unwrap();
    let example = schedule_core::execute(&serde_json::to_vec(&v).unwrap()).unwrap();
    assert_eq!(a["schedule"], example["schedule"]);
    assert_eq!(a["route_lanes"]["H104-1-A"], json!([5, 9]));
    assert!(a["route_lanes"].get("H101-1-A").is_none());
    assert_eq!(a["schedule"].as_array().unwrap().len(), 40);
    let late: Vec<_> = margins(&a).into_iter().filter(|m| *m < 0).collect();
    assert_eq!(late, [-25, -45, -10]);
    let cmd = json!({"type":"mrp_rebind","job":"H104-1-G","supply":"IN-04","lot":"R-01"});
    let b = plan("dispatch", json!([cmd]), "base").unwrap();
    assert_eq!(margins(&b), [15, 20, 20, 5, 10, 25, 55, 65]);
    for (i, r) in a["schedule"].as_array().unwrap().iter().enumerate() {
        if r["status"] != "pending" {
            assert_eq!(r, &b["schedule"][i]);
        }
        let w = &a["state"]["work"][i];
        let u = &b["state"]["work"][i];
        assert_eq!(w["baseline"], u["baseline"]);
        assert_eq!(w["baseline_lane"], u["baseline_lane"]);
    }
    assert_eq!(
        b["state"]["lots"]["R-01"]["reserved"],
        b["state"]["lots"]["R-01"]["counts"]["good"]
    );
    assert!(plan("dispatch", json!([cmd, cmd]), "base").is_err());
}
#[test]
fn every_engine_and_execution_use_the_designated_machine() {
    let cmd = rule("E1", 7);
    for method in ["base", "ga", "sa", "mix"] {
        let issue = json!({"type":"issue","method":method});
        let a = plan("ready", json!([cmd, issue]), method).unwrap();
        let r = row(&a, "E1");
        assert_eq!(r["lane"], 7);
        assert_eq!(a["route_lanes"]["E1"], json!([3, 7]));
        let mut start = json!({"type":"start","id":"E1","at":r["a"],"assigned":{"lane":3,
            "setup":r["setup"],"worker":r["worker"],"tool":r["tool"],"family":r["family"]}});
        assert!(plan("ready", json!([cmd, issue, start]), method).is_err());
        start["assigned"]["lane"] = json!(7);
        let b = plan("ready", json!([cmd, issue, start]), method).unwrap();
        assert_eq!(row(&b, "E1")["status"], "running");
        assert!(b["route_lanes"].get("E1").is_none());
        assert!(plan("ready", json!([cmd, issue, start, cmd]), method).is_err());
    }
}
#[test]
fn invalid_lane_frozen_plan_and_unapproved_resources_are_rejected() {
    for id in [0, 1, 4, 8, 999] {
        assert!(plan("ready", json!([rule("E1", id)]), "base").is_err());
    }
    let mut pin = rule("E1", 7);
    pin["rules"]["overrides"][0]["pin"] = json!(true);
    let mut frozen = rule("E1", 7);
    frozen["rules"]["freeze"] = json!(1);
    let mut removed = rule("E1", 7);
    removed["rules"]["processes"] = json!([]);
    for cmd in [pin, frozen, removed] {
        assert!(plan("ready", json!([cmd]), "base").is_err());
    }
    let mut cleared = rule("E1", 7);
    cleared["rules"]["overrides"][0]["lane"] = Value::Null;
    let v = plan("ready", json!([rule("E1", 7), cleared]), "base").unwrap();
    assert_eq!(row(&v, "E1")["lane"], 3);
}
#[test]
fn individual_assignments_cannot_move_a_batched_wafer() {
    let v: Value = serde_json::from_str(include_str!("../examples/furnace.json")).unwrap();
    let a = &v["events"][0];
    let b = &v["events"][1];
    let cmd = rule("E1", 3);
    let loaded = plan("ready", json!([a, b]), "base").unwrap();
    assert!(loaded["route_lanes"].get("E1").is_none());
    assert!(plan("ready", json!([a, b, cmd]), "base").is_err());
    assert!(plan("ready", json!([a, cmd, b]), "base").is_err());
}
