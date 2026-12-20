use serde_json::{json, Value};
fn sample() -> Value {
    serde_json::from_str(include_str!("../examples/import.json")).unwrap()
}
fn run(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn batch(v: &mut Value) -> &mut Value {
    &mut v["events"][0]["batch"]
}
fn append(v: &mut Value, cmd: Value) {
    v["events"].as_array_mut().unwrap().push(cmd)
}
#[test]
fn topology_bom_and_order_expansion() {
    let mut req = sample();
    let result = run(&req).unwrap();
    let state = &result["state"];
    assert_eq!(result["lanes"][8], "成長炉 02");
    assert_eq!(state["work"].as_array().unwrap().len(), 14);
    assert_eq!(
        state["catalog"]["routes"]["MOD-A"][0]["bom"]["R"]["qty"],
        1000
    );
    assert_eq!(state["lots"]["ST-RED"]["reserved"], 2000);
    assert_eq!(state["lots"]["ST-RED"]["consumed"], 0);
    assert_eq!(result["schedule"][13]["b"], 190);
    assert_eq!(
        state["work"][12]["inputs"],
        json!(["OF100-2-B-1", "OF100-2-S-2", "OF100-2-D-1", "ST-TERM"])
    );
    batch(&mut req)["routes"][0]["steps"]
        .as_array_mut()
        .unwrap()
        .reverse();
    for method in ["base", "ga", "sa", "mix"] {
        req["method"] = json!(method);
        let out = run(&req).unwrap();
        let rows = out["schedule"].as_array().unwrap();
        let row = |name: &str| rows.iter().find(|r| r["id"] == name).unwrap();
        assert!(row("OF100-2-E")["b"].as_u64() <= row("OF100-2-D")["a"].as_u64());
        assert!(row("OF100-2-A")["b"].as_u64() <= row("OF100-2-Q")["a"].as_u64());
    }
}
#[test]
fn preview_is_ephemeral_and_reimport_does_not_duplicate() {
    let mut req = sample();
    req["preview"] = batch(&mut req).clone();
    req["events"] = json!([]);
    let first = run(&req).unwrap();
    assert_eq!(first["revision"], 0);
    assert_eq!(first["changes"]["added"].as_array().unwrap().len(), 24);
    assert_eq!(first["changes"]["jobs"].as_array().unwrap().len(), 14);
    let mut req = sample();
    req["preview"] = batch(&mut req).clone();
    let next = run(&req).unwrap();
    assert_eq!(next["changes"]["added"], json!([]));
    assert_eq!(next["changes"]["skipped"].as_array().unwrap().len(), 24);
    assert_eq!(first["state"], next["state"]);
    let copy = req["events"][0].clone();
    append(&mut req, copy);
    assert!(run(&req).unwrap_err().contains("すべて登録済み"));
}
#[test]
fn wrong_units_missing_references_overbooking_and_cycles_stop_expansion() {
    for (path, value, problem) in [
        ("/receipts/0/qty", json!(1999), "残量不足"),
        ("/receipts/0/item", json!("BLUE"), "品目"),
        ("/routes/0/steps/1/sources/0", json!("B.1"), "品目"),
        ("/routes/0/steps/1/sources/0", json!("G.2"), "出力欄"),
        ("/routes/0/steps/3/sources/0", json!("X.1"), "ステップ"),
        ("/routes/0/steps/4/revision", json!(0), "指定版"),
        ("/orders/0/sets", json!(24), "160"),
        ("/masters/3/machine", json!("NONE"), "未登録"),
        ("/items/0/unit", json!("m"), "単位"),
    ] {
        let mut req = sample();
        *batch(&mut req).pointer_mut(path).unwrap() = value;
        let err = run(&req).unwrap_err();
        assert!(err.contains(problem), "{path} {err}");
    }
    let mut req = sample();
    batch(&mut req)["routes"][0]["steps"][0]["sources"] = json!(["S.1", "S.2"]);
    assert!(run(&req).unwrap_err().contains("出力数量"));
    batch(&mut req)["routes"][0]["steps"]
        .as_array_mut()
        .unwrap()
        .truncate(2);
    assert!(run(&req).unwrap_err().contains("循環"));
}
#[test]
fn pinned_route_survives_later_process_revisions() {
    let mut req = sample();
    let data = batch(&mut req);
    let mut recipe = data["masters"][3].clone();
    recipe["minutes"] = json!(25);
    recipe["revision"] = json!(2);
    let mut route = data["routes"][0].clone();
    route["revision"] = json!(2);
    route["steps"][3]["revision"] = json!(2);
    let mut next = data["orders"][0].clone();
    next["id"] = json!("OF101");
    next["revision"] = json!(2);
    append(
        &mut req,
        json!({"type":"import","batch":{"masters":[recipe],"routes":[route],"orders":[next]}}),
    );
    let result = run(&req).unwrap();
    let state = &result["state"];
    assert_eq!(state["work"][3]["spec"]["minutes"], 60);
    assert_eq!(state["work"][17]["spec"]["minutes"], 25);
    assert_eq!(state["lots"]["ST-RED"]["reserved"], 4000);
    let mut bad = req["events"][1].clone();
    bad["batch"]["orders"][0]["due"] = json!(400);
    append(&mut req, bad);
    assert!(run(&req).unwrap_err().contains("同じ指示番号"));
}
#[test]
fn old_journals_keep_lane_indices_and_explicit_stock_does_not_get_reset() {
    let mut req = sample();
    req["seed"] = json!("demo");
    let x = run(&req).unwrap();
    assert_eq!(x["state"]["work"][0]["spec"]["lane"], 0);
    assert_eq!(x["state"]["work"][17]["spec"]["lane"], 8);
    let mut req = sample();
    append(&mut req, json!({"type":"start","id":"OF100-1-G","at":0}));
    let mut receipts = req["events"][0]["batch"]["receipts"].clone();
    receipts[0]["qty"] = json!(4001);
    append(
        &mut req,
        json!({"type":"import","batch":{"receipts":receipts}}),
    );
    assert!(run(&req).unwrap_err().contains("既存ロット"));
}
