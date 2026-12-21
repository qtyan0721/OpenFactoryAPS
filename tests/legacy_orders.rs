// Accepted v0.24 histories are inputs, not a definition of how new orders
// should inherit amended requirements.
use serde_json::{json, Value};

fn history(prefix: usize) -> Value {
    let mut data: Value =
        serde_json::from_str(include_str!("fixtures/workshop-v024-history.json")).unwrap();
    data["events"].as_array_mut().unwrap().truncate(prefix);
    data["recorded"] = json!(prefix);
    data
}

fn append(request: &mut Value, event: Value) {
    request["events"].as_array_mut().unwrap().push(event);
}

fn run(request: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(request).unwrap())
}

#[test]
fn legacy_issues_on_both_sides_of_a_rule_change_keep_their_own_assignments() {
    for (revision, worker, tool) in [(4, "W1", "J1"), (6, "W2", "J2")] {
        let request = history(revision);
        let result = run(&request).unwrap();
        assert_eq!(result["revision"], revision);
        let work = &result["state"]["work"];
        for i in 0..2 {
            let row = &result["schedule"][i];
            let slot = &request["events"][revision - 1]["snapshot"]["slots"][i];
            assert_eq!(work[i]["revision"], i + 1);
            assert_eq!(row["id"], slot[0]);
            assert_eq!(row["a"], slot[1]);
            assert_eq!(row["b"], slot[2]);
            assert_eq!(row["worker"], worker);
            assert_eq!(row["tool"], tool);
            assert_eq!(work[i]["baseline_assignment"]["lane"], slot[3]["lane"]);
        }
    }
    let mut bad = history(6);
    bad["events"][5]["snapshot"]["slots"][0][3]["worker"] = json!("W1");
    assert!(run(&bad).is_err(), "a mismatched old issue must still fail");
}

#[test]
fn legacy_undo_redo_restores_the_accepted_plan_without_changing_the_bom() {
    let mut request = history(5);
    for (kind, worker) in [("undo_plan", "W1"), ("redo_plan", "W2")] {
        append(&mut request, json!({"type":kind,"target":5}));
        let result = run(&request).unwrap();
        assert_eq!(result["schedule"][0]["worker"], worker);
        let state = &result["state"];
        let routes = &state["catalog"]["routes"]["RT"];
        assert_eq!(routes[0]["bom"]["R"]["qty"], 1);
        assert_eq!(routes[1]["bom"]["R"]["qty"], 2);
        assert_eq!(state["lots"]["B1"]["reserved"], 3);
        request["recorded"] = result["revision"].clone();
        assert_eq!(run(&request).unwrap()["schedule"], result["schedule"]);
    }
}

#[test]
fn changing_the_input_and_cancelling_an_order_leave_only_historical_references() {
    let mut request = history(3);
    append(
        &mut request,
        json!({"type":"import","batch":{"receipts":[{"lot":"B2","item":"RAW","qty":8}]}}),
    );
    append(
        &mut request,
        json!({"type":"revise","id":"JOB1-1-A","inputs":["B2"],"revision":1,"due":120}),
    );
    let result = run(&request).unwrap();
    let state = &result["state"];
    assert_eq!(state["catalog"]["orders"]["JOB1"]["lots"]["R"], "B1");
    assert_eq!(state["work"][0]["inputs"], json!(["B2"]));
    assert_eq!(state["lots"]["B1"]["reserved"], 2);
    assert_eq!(state["lots"]["B2"]["reserved"], 1);
    for id in ["JOB1-1-A", "JOB2-1-A"] {
        append(&mut request, json!({"type":"cancel","id":id}));
    }
    let result = run(&request).unwrap();
    let state = &result["state"];
    assert_eq!(state["catalog"]["orders"].as_object().unwrap().len(), 2);
    assert_eq!(state["work"], json!([]));
    for lot in ["B1", "B2"] {
        assert_eq!(state["lots"][lot]["reserved"], 0);
        assert_eq!(state["lots"][lot]["consumed"], 0);
    }
}

#[test]
fn a_forecast_becomes_reservations_once_and_only_on_the_requested_route_revision() {
    let mut request = history(2);
    append(
        &mut request,
        json!({"type":"mrp_plan","plan":{"policies":[],"demands":[
            {"id":"JOB1","kind":"route","route":"RT","revision":1,"sets":1,"due":100}
        ]}}),
    );
    let forecast = run(&request).unwrap();
    assert_eq!(forecast["state"]["lots"]["B1"]["reserved"], 0);
    let order = history(3)["events"][2].clone();
    let mut wrong = request.clone();
    append(&mut wrong, order.clone());
    wrong["events"][3]["batch"]["orders"][0]["revision"] = json!(2);
    assert!(run(&wrong).unwrap_err().contains("所要量計画"));
    append(&mut request, order);
    let result = run(&request).unwrap();
    let state = &result["state"];
    assert_eq!(state["mrp"]["plan"]["demands"], json!([]));
    assert_eq!(state["lots"]["B1"]["reserved"], 3);
    assert_eq!(state["lots"]["B1"]["consumed"], 0);
    append(
        &mut request,
        json!({"type":"start","id":"JOB1-1-A","at":0,"method":"base",
        "assigned":{"lane":0,"family":"FIN","tool":"J1","worker":"W1","setup":0}}),
    );
    let started = run(&request).unwrap();
    let lot = &started["state"]["lots"]["B1"];
    assert_eq!(lot["reserved"], 3);
    assert_eq!(lot["consumed"], 1);
}

#[test]
fn the_capacity_forecast_and_firm_work_share_crew_times_without_changing_standard_mrp() {
    let mut request = history(2);
    let rules = &mut request["events"][1]["rules"];
    rules["labor"] = json!({"overtime":true,"support":true,"late":100,"idle":3});
    rules["processes"][0]["crew"] = json!({"counts":[1,0,1],"load":10,"unload":5});
    for worker in rules["workers"].as_array_mut().unwrap() {
        worker["profile"] = json!({"wage":1200});
    }
    append(
        &mut request,
        json!({"type":"mrp_plan","plan":{"policies":[],"demands":[
            {"id":"JOB1","kind":"route","route":"RT","revision":1,"sets":1,"due":100}
        ]}}),
    );
    let forecast = run(&request).unwrap();
    assert_eq!(forecast["mrp"]["items"]["RAW"]["rows"][0]["need"], 65);
    let delivery = &forecast["delivery"];
    assert_eq!(delivery["capacity"]["items"]["RAW"]["rows"][0]["need"], 0);
    let trial = &delivery["operations"][0];
    assert_eq!(trial["a"], 0);
    assert_eq!(trial["b"], 50);
    let order = history(3)["events"][2]["batch"]["orders"][0].clone();
    append(
        &mut request,
        json!({"type":"import","batch":{"orders":[order]}}),
    );
    let firm = run(&request).unwrap();
    let row = &firm["schedule"][0];
    assert_eq!(row["a"], trial["a"]);
    assert_eq!(row["b"], trial["b"]);
    let duties = &row["team"]["duties"];
    assert_eq!(duties.as_array().unwrap().len(), 2);
    assert_eq!(
        (duties[0]["a"].as_u64(), duties[0]["b"].as_u64()),
        (Some(0), Some(10))
    );
    assert_eq!(
        (duties[1]["a"].as_u64(), duties[1]["b"].as_u64()),
        (Some(45), Some(50))
    );
}
