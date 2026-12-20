// v0.23.1: shipment quality and live roster referential integrity.
use serde_json::{json, Value};

fn replay(seed: &str, events: &[Value], recorded: usize, method: &str) -> Result<Value, String> {
    let input = json!({"schema":"aps.workshop.v1","seed":seed,"events":events,"method":method,"recorded":recorded});
    schedule_core::execute(&serde_json::to_vec(&input).unwrap())
}

#[test]
fn individual_ticket_uses_quality_time_without_moving_the_recorded_finish() {
    for method in ["base", "ga", "sa", "mix"] {
        for (grade, ready) in [
            ("good", Some(155)),
            ("hold", None),
            ("scrap", None),
            ("released", Some(215)),
        ] {
            let mut counts = json!({"good":0,"hold":0,"scrap":0});
            counts[if grade == "released" { "hold" } else { grade }] = json!(1);
            let mut events = vec![json!({"type":"finish","id":"Q1","at":155,"counts":[counts]})];
            if grade == "released" {
                events.push(json!({"type":"disposition","lot":"Q1-1","at":215,"good":1,"scrap":0,"reason":"再検査"}));
            }
            let v = replay("demo", &events, 0, method).unwrap();
            let order = &v["delivery"]["orders"]["#M101"];
            assert_eq!(order["eta"], json!(ready));
            assert_eq!(order["margin"], json!(ready.map(|at| 130 - at)));
            assert_eq!(order["blocked"], u64::from(ready.is_none()));
            assert_eq!(
                v["schedule"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|r| r["id"] == "Q1")
                    .unwrap()["b"],
                155
            );
        }
    }
}

#[test]
fn only_designated_wire_output_counts_and_ambiguous_splits_are_unknown() {
    let input: Value = serde_json::from_str(include_str!("../examples/wire.json")).unwrap();
    let mut events = input["events"].as_array().unwrap()[..6].to_vec();
    events[5]["counts"][0] = json!({"good":0,"hold":0,"scrap":190});
    events[5]["counts"][2] = json!({"good":0,"hold":495,"scrap":0});
    let v = replay("line", &events, 0, "base").unwrap();
    assert_eq!(v["delivery"]["orders"]["#WO-102"]["eta"], 100);
    events[5]["counts"][1] = json!({"good":0,"hold":500,"scrap":0});
    assert_eq!(
        replay("line", &events, 0, "base").unwrap()["delivery"]["orders"]["#WO-102"]["eta"],
        Value::Null
    );
    let split = replay("ready", &[], 0, "base").unwrap();
    assert_eq!(split["delivery"]["orders"]["#W101"]["eta"], Value::Null);
    assert_eq!(split["delivery"]["orders"]["#E101"]["blocked"], 0);
}

fn roster(a_end: u64) -> Value {
    let mut people = vec![json!({"id":"B","skills":["WIRE"]})];
    if a_end > 0 {
        people.push(json!({"id":"A","skills":["WIRE"],"shifts":[[0,a_end]]}));
    }
    json!({"type":"rules","rules":{"workers":people,"processes":[{"code":"GAT","skill":"WIRE"}]}})
}
fn live() -> Vec<Value> {
    vec![
        roster(60),
        json!({"type":"start","id":"G1","at":0,"assigned":{"lane":0,"worker":"A","family":"GAT","setup":0,"tool":null}}),
    ]
}
fn done() -> Value {
    json!({"type":"finish","id":"G1","at":30,"counts":[{"good":1000,"hold":0,"scrap":0}]})
}
#[test]
fn deletion_is_denied_in_all_modes_but_retirement_after_finish_is_allowed() {
    for method in ["base", "ga", "sa", "mix"] {
        let mut events = live();
        events.push(roster(0));
        let err = replay("ready", &events, 2, method).unwrap_err();
        assert!(err.contains("G1") && err.contains("担当者 A"), "{err}");
        events.insert(2, done());
        let after = replay("ready", &events, 2, method).unwrap();
        assert_eq!(after["schedule"][0]["worker"], "A");
        assert_eq!(after["schedule"][0]["status"], "done");
        assert_eq!(after["missing_workers"], json!({}));
    }
}
#[test]
fn shift_boundary_extension_and_unrestricted_registration_are_distinct() {
    let mut events = live();
    let issue = json!({"type":"issue","method":"base"});
    for (eta, valid) in [(60, true), (61, false)] {
        events.truncate(2);
        events.push(json!({"type":"forecast","id":"G1","eta":eta}));
        assert_eq!(
            replay("ready", &events, 2, "base").unwrap()["valid_forecasts"],
            valid
        );
        events.push(issue.clone());
        assert_eq!(replay("ready", &events, 3, "base").is_ok(), valid);
    }
    events.truncate(3);
    let mut unrestricted = roster(60);
    unrestricted["rules"]["workers"][1]["shifts"] = json!([]);
    for r in [roster(61), unrestricted] {
        let mut patched = events.clone();
        patched.extend([r, issue.clone()]);
        assert!(
            replay("ready", &patched, 3, "base").unwrap()["valid_forecasts"]
                .as_bool()
                .unwrap()
        );
    }
}

#[test]
fn previously_accepted_orphan_can_be_read_repaired_or_finished_but_not_reissued() {
    let mut events = live();
    let issue = json!({"type":"issue","method":"base"});
    events.extend([roster(0), issue.clone()]);
    let v = replay("ready", &events, 4, "base").unwrap();
    assert_eq!(v["missing_workers"], json!({"G1":["A"]}));
    assert_eq!(v["valid_forecasts"], false);
    assert!(replay("ready", &events, 5, "base").is_err());
    assert!(replay("ready", &events, 3, "base")
        .unwrap_err()
        .contains("担当者 A"));
    events.push(issue.clone());
    assert!(replay("ready", &events, 4, "base").is_err());
    events.pop();
    events.push(done());
    assert_eq!(
        replay("ready", &events, 4, "base").unwrap()["valid_forecasts"],
        true
    );
    events.pop();
    events.push(roster(60));
    events.push(json!({"type":"undo_plan","target":5}));
    assert!(replay("ready", &events, 5, "base").is_err());
    events.pop();
    events.push(issue);
    assert_eq!(
        replay("ready", &events, 4, "base").unwrap()["valid_forecasts"],
        true
    );
}

#[test]
fn furnace_members_cannot_lose_their_shared_worker() {
    let sample: Value = serde_json::from_str(include_str!("../examples/furnace.json")).unwrap();
    let mut events = sample["events"].as_array().unwrap().clone();
    events.push(json!({"type":"rules","rules":{"processes":[{"code":"EPI","skill":"F"}],"workers":[{"id":"P1","skills":["F"]}]}}));
    events.push(json!({"type":"start_run","id":"RUN01","at":0,"method":"base","assigned":{"lane":3,"family":"RCP01","setup":0,"worker":"P1","tool":null}}));
    assert_eq!(
        replay("ready", &events, 0, "base").unwrap()["schedule"][3]["worker"],
        "P1"
    );
    events.push(json!({"type":"rules","rules":{}}));
    assert!(replay("ready", &events, 4, "base")
        .unwrap_err()
        .contains("担当者 P1"));
    assert_eq!(
        replay("ready", &events, 5, "base").unwrap()["missing_workers"],
        json!({"E1":["P1"],"E2":["P1"]})
    );
}
