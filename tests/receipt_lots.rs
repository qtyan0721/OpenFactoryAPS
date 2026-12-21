//! QA10: an inbound reservation is never an already received physical lot.
use serde_json::{json, Value};

fn request(events: Value) -> Value {
    json!({"schema":"aps.workshop.v1","seed":"delivery","method":"base","events":events})
}

fn run(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}

fn mixed(qty: u64) -> Value {
    json!({"receipts":[{"lot":"T-NEW","item":"TERM","qty":9},
        {"lot":"@IN-101","item":"RED","qty":qty}]})
}

fn refused(v: &Value) {
    let e = run(v).err().expect("incoming reference accepted as stock");
    assert!(e.contains("@IN-101") && e.contains("入荷管理"), "{e}");
}

#[test]
fn matching_inbound_quantity_is_not_a_duplicate_receipt_in_preview() {
    let mut q = request(json!([]));
    for (events, qty) in [
        (json!([]), 2000),
        (
            json!([{"type":"mrp_receive","id":"IN-101","lot":"PART","qty":600,"at":10}]),
            1400,
        ),
        (json!([{"type":"mrp_cancel","id":"IN-101"}]), 0),
    ] {
        q["recorded"] = json!(events.as_array().unwrap().len());
        q["events"] = events;
        q["preview"] = mixed(qty);
        refused(&q);
    }
}

#[test]
fn old_journal_replays_but_new_imports_cannot_skip_inbound_references() {
    let cmd = json!({"type":"import","batch":mixed(2000)});
    let mut q = request(json!([cmd]));
    q["recorded"] = json!(1);
    let old = run(&q).unwrap();
    let lots = &old["state"]["lots"];
    assert_eq!(lots["T-NEW"]["counts"]["good"], 9);
    assert!(lots["@IN-101"]["counts"].is_null());
    assert_eq!(lots["@IN-101"]["reserved"], 1000);
    assert_eq!(old["mrp"]["items"]["RED"]["free"], 0);
    q["preview"] = mixed(2000);
    refused(&q);
    q["preview"] = Value::Null;
    q["events"].as_array_mut().unwrap().push(cmd);
    q["events"][1]["batch"]["receipts"][0]["lot"] = json!("T-OTHER");
    refused(&q);
}

#[test]
fn import_cannot_silently_skip_a_planned_lot_and_issue_an_order() {
    let mut batch = mixed(2000);
    batch["orders"] = json!([{"id":"H103","ticket":"WO3","route":"HNS","revision":1,
        "sets":1,"due":280,"not_before":0,"lots":{"R":"@IN-101","B":"B-01","T":"T-01","C":"C-01"}}]);
    let mut q = request(json!([{"type":"import","batch":batch}]));
    refused(&q);
    // Real receipt duplicates stay idempotent, and a future lot is legal as an order input.
    q["events"][0]["batch"]["receipts"][1] = json!({"lot":"R-01","item":"RED","qty":1000});
    let result = run(&q).unwrap();
    let lots = &result["state"]["lots"];
    assert_eq!(lots["R-01"]["counts"]["good"], 1000);
    assert_eq!(lots["@IN-101"]["reserved"], 2000);
    assert_eq!(result["state"]["work"].as_array().unwrap().len(), 9);
    assert_eq!(result["mrp"]["items"]["RED"]["free"], 0);
}
