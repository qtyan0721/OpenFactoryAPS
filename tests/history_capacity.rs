// Only the suffix is a proposed update. Old full journals must remain readable.
use serde_json::{json, Value};

fn run(events: &[Value], recorded: usize) -> Result<Value, String> {
    let request = json!({"schema":"aps.workshop.v1","method":"base","seed":"ready",
                         "events":events,"recorded":recorded});
    schedule_core::execute(&serde_json::to_vec(&request).unwrap())
}
fn ticks(n: usize) -> Vec<Value> {
    (1..=n)
        .map(|at| json!({"type":"mrp_time","at":at}))
        .collect()
}
fn start(id: &str, at: usize) -> Value {
    json!({"type":"start","id":id,"at":at})
}
fn done(at: usize) -> Value {
    json!({"type":"finish","id":"G1","at":at,"counts":[{"good":1000,"hold":0,"scrap":0}]})
}
#[test]
fn one_slot_cannot_consume_material_but_an_old_record_can_still_open() {
    let mut events = ticks(999);
    events.push(start("G1", 999));
    let outcome = run(&events, 999);
    assert!(outcome.is_err(), "accepted start without space for finish");
    assert!(outcome.unwrap_err().contains("完了"));
    let old = run(&events, 1000).unwrap();
    assert_eq!(old["state"]["lots"]["RED-1"]["consumed"], 1000);
    assert_eq!(old["capacity"]["completion_events"], 1);
    assert_eq!(old["capacity"]["free_events"], 0);
}
#[test]
fn final_slot_is_reserved_for_the_actual_completion() {
    let mut events = ticks(998);
    events.push(start("G1", 998));
    let opened = run(&events, 998).unwrap();
    assert_eq!(opened["capacity"]["free_events"], 0);
    for trial in [
        json!({"type":"rules","rules":{}}),
        start("E1", 1000),
        json!({"type":"forecast","id":"G1","eta":1100}),
    ] {
        events.push(trial);
        assert!(run(&events, 999).is_err());
        events.pop();
    }
    events.push(done(1028));
    let complete = run(&events, 999).unwrap();
    assert_eq!(complete["capacity"]["completion_events"], 0);
    assert_eq!(complete["state"]["lots"]["G1-1"]["counts"]["good"], 1000);
    assert_eq!(complete, run(&events, 1000).unwrap());
}
#[test]
fn a_late_launch_checks_the_processing_time_without_changing_legacy_replay() {
    assert!(run(&[start("G1", 44611)], 0).is_err());
    assert!(run(&[start("G1", 44611)], 1).is_ok());
    assert!(run(&[start("G1", 44610), done(44640)], 1).is_ok());
}

#[test]
fn two_machines_reserve_two_completions_in_either_order() {
    let mut events = ticks(996);
    events.extend([start("G1", 996), start("E1", 996)]);
    let value = run(&events, 997).unwrap();
    assert_eq!(value["capacity"]["completion_events"], 2);
    assert_eq!(value["capacity"]["free_events"], 0);
    let epi = json!({"type":"finish","id":"E1","at":1100,"counts":[{"good":0,"hold":1,"scrap":0}]});
    for (first, last) in [(epi.clone(), done(1060)), (done(1060), epi)] {
        let mut v = events.clone();
        v.push(first);
        assert_eq!(run(&v, 998).unwrap()["capacity"]["completion_events"], 1);
        v.push(last);
        assert_eq!(run(&v, 999).unwrap()["capacity"]["held_lots"], 1);
    }
}

#[test]
fn a_run_needs_one_record_and_space_for_every_wafer() {
    let fixture: Value = serde_json::from_str(include_str!("../examples/furnace.json")).unwrap();
    let mut events = fixture["events"].as_array().unwrap().clone();
    events.push(
        json!({"type":"start_run","id":"RUN01","at":0,"method":"base",
        "assigned":{"lane":3,"family":"RCP01","setup":0,"worker":null,"tool":null}}),
    );
    let before = run(&events, 2).unwrap();
    let cap = &before["capacity"];
    assert_eq!(cap["completion_events"], 1);
    events.push(json!({"type":"finish_run","id":"RUN01","at":44640,
        "results":[{"wafer":"WF-001","grade":"scrap"},{"wafer":"WF-002","grade":"scrap"}]}));
    let after = run(&events, 3).unwrap();
    assert_eq!(
        cap["replay_bytes"].as_u64().unwrap() + cap["completion_bytes"].as_u64().unwrap(),
        after["capacity"]["replay_bytes"].as_u64().unwrap()
    );
    assert_eq!(after["capacity"]["completion_events"], 0);
}

#[test]
fn completion_reserve_covers_multiple_outputs_and_recorded_digit_growth() {
    let mut events = ticks(6);
    events.extend([start("G1", 6), done(36), start("S1", 36)]);
    let val = run(&events, 8).unwrap();
    let c = &val["capacity"];
    let counts = json!({"good":250,"hold":250,"scrap":500});
    events.push(json!({"type":"finish","id":"S1","at":44640,"counts":[counts,counts]}));
    let after = run(&events, 9).unwrap();
    let growth =
        after["capacity"]["replay_bytes"].as_u64().unwrap() - c["replay_bytes"].as_u64().unwrap();
    // The reserve uses 1000 for each quantity. The actuals have six fewer digits.
    assert_eq!(growth + 6, c["completion_bytes"].as_u64().unwrap());
}

#[test]
fn calculation_reports_policy_and_kernel_separately_from_the_snapshot_layout() {
    for (seed, policy) in [("ready", "lateness-v1"), ("workforce", "labor-v1")] {
        let req = json!({"schema":"aps.workshop.v1","seed":seed,"events":[],"method":"mix"});
        let value = schedule_core::execute(&serde_json::to_vec(&req).unwrap()).unwrap();
        assert_eq!(
            value["calculation"],
            json!({"method":"mix","kernel":env!("CARGO_PKG_VERSION"),
            "initial_data":"workshop-0.25.3","evaluation":policy,"search_seed":42,"search_budget":600})
        );
    }
}
