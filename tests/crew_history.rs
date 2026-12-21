//! QA09: switching to single-worker rules must not erase earlier duties.
use serde_json::{json, Value};

fn replay(events: &[Value], recorded: usize, method: &str) -> Result<Value, String> {
    let request = json!({"schema":"aps.workshop.v1","seed":"ready",
        "method":method,"recorded":recorded,"events":events});
    schedule_core::execute(&serde_json::to_vec(&request).unwrap())
}

fn assignment(events: &[Value], id: &str) -> Value {
    let v = replay(events, events.len(), "base").unwrap();
    let row = v["schedule"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap();
    let mut assigned = json!({});
    for k in ["lane", "worker", "family", "setup", "tool", "team"] {
        assigned[k] = row[k].clone();
    }
    assigned
}

fn history(crew: Value, end: u64, next: &str) -> Vec<Value> {
    let mut events = vec![json!({"type":"rules","rules":{"labor":{},
        "workers":[{"id":"A","skills":["Q"]},{"id":"B","skills":["Q"]}],
        "processes":[{"code":"GAT","skill":"Q","crew":crew}]}})];
    let assigned = assignment(&events, "G1");
    assert_eq!(assigned["worker"], "A");
    assert!(assigned["team"]["duties"]
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["worker"] == "B"));
    events.push(json!({"type":"start","id":"G1","at":0,"assigned":assigned}));
    events.push(json!({"type":"finish","id":"G1","at":end,
        "counts":[{"good":1000,"hold":0,"scrap":0}]}));
    events.push(json!({"type":"rules","rules":{
        "workers":[{"id":next,"skills":["Q"]}],"processes":[{"code":"EPI","skill":"Q"}]}}));
    events
}

fn attempt(events: &[Value], at: u64, run: bool) -> Vec<Value> {
    let mut v = events.to_vec();
    if run {
        let fixture: Value =
            serde_json::from_str(include_str!("../examples/furnace.json")).unwrap();
        v.extend_from_slice(fixture["events"].as_array().unwrap());
    }
    let assigned = assignment(&v, "E1");
    v.push(if run {
        json!({"type":"start_run","id":"RUN01","method":"base","at":at,"assigned":assigned})
    } else {
        json!({"type":"start","id":"E1","at":at,"assigned":assigned})
    });
    v
}

fn rejected(events: &[Value]) {
    let err = replay(events, events.len() - 1, "base")
        .err()
        .expect("overlap accepted");
    assert!(err.contains("G1") && err.contains("B"), "{err}");
}

#[test]
fn completed_crew_still_protects_the_second_worker_on_start_and_run() {
    for run in [false, true] {
        let events = history(json!({"counts":[0,2,0]}), 30, "B");
        let conflict = attempt(&events, 15, run);
        // Already saved records remain readable, only a new start is rejected.
        replay(&conflict, conflict.len(), "base").unwrap();
        let adjacent = attempt(&events, 30, run);
        let v = replay(&adjacent, adjacent.len() - 1, "base").unwrap();
        assert_eq!(v["state"]["lots"]["WAF-1"]["consumed"], 1);
        assert_eq!(v["state"]["lots"]["WAF-2"]["consumed"], u64::from(run));
        rejected(&conflict);
    }
}

#[test]
fn actual_finish_and_duty_end_are_both_respected() {
    for end in [20, 45] {
        let events = history(json!({"counts":[0,2,0]}), end, "B");
        replay(&attempt(&events, end, false), 0, "base").unwrap();
        rejected(&attempt(&events, end - 1, false));
    }
    // B only helps load. It is free after minute 5 even if processing runs late.
    let events = history(json!({"load":5,"counts":[2,0,0]}), 45, "B");
    replay(&attempt(&events, 5, false), 0, "base").unwrap();
    rejected(&attempt(&events, 4, false));
}

#[test]
fn another_worker_on_another_machine_is_free_and_lead_is_still_protected() {
    let crew = json!({"counts":[0,2,0]});
    let free = attempt(&history(crew.clone(), 30, "C"), 15, false);
    let lead = attempt(&history(crew.clone(), 30, "A"), 15, false);
    let other = attempt(&history(crew, 30, "B"), 15, false);
    for method in ["base", "ga", "sa", "mix"] {
        replay(&free, 4, method).unwrap();
        assert!(replay(&lead, 4, method).is_err());
        assert!(replay(&other, 4, method).is_err(), "{method}");
    }
}
