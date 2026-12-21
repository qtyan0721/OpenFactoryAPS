// Only a phase that takes time can own a designated lead. The setup time
// includes sequence-dependent changeovers, not just the fixed loading time.
use serde_json::{json, Value};

fn run(input: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(input).unwrap())
}

fn input(load: u64, leader: Option<&str>, changeover: bool) -> Value {
    let mut data: Value =
        serde_json::from_str(include_str!("fixtures/workshop-v024-history.json")).unwrap();
    let events = data["events"].as_array_mut().unwrap();
    events.truncate(3);
    let mut rules = json!({
        "labor":{"overtime":true,"support":true,"late":100,"idle":3},
        "workers":[
            {"id":"W1","skills":["A"]},
            {"id":"W2","skills":["B"],"profile":{"wage":1200,"efficiency":{"B":125}}},
            {"id":"W3","skills":["B"]},
            {"id":"W4","skills":["C"]}
        ],
        "processes":[{"code":"FIN","revision":1,"crew":{
            "counts":[1,1,0],"skills":["A","B",null],"min_efficiency":[100,120,0],
            "load":load,"fixed_time":true
        }}],
        "overrides":[]
    });
    let orders = &mut events[2]["batch"]["orders"];
    let first = &mut orders[0];
    first["lock_conditions"] = json!(true);
    let target = if changeover {
        orders[1]["revision"] = json!(1);
        orders[1]["not_before"] = json!(100);
        orders[1]["due"] = json!(240);
        rules["changes"] = json!([{"lane":0,"from":"PREV","to":"FIN","minutes":5}]);
        rules["overrides"] = json!([{"id":"JOB1-1-A","family":"PREV"}]);
        "JOB2-1-A"
    } else {
        orders.as_array_mut().unwrap().truncate(1);
        "JOB1-1-A"
    };
    events[1]["rules"] = rules.clone();
    events[1]["rules"]["overrides"] = json!([]);
    if let Some(worker) = leader {
        rules["overrides"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":target,"worker":worker}));
        events.push(json!({"type":"rules","rules":rules}));
    }
    data["recorded"] = json!(3);
    data
}

#[test]
fn zero_setup_allows_the_processing_lead_and_enforces_the_processing_minimum() {
    let automatic = run(&input(0, None, false)).unwrap();
    assert_eq!(automatic["schedule"][0]["worker"], "W2");
    let mut request = input(0, Some("W2"), false);
    let manual = run(&request).unwrap();
    assert_eq!(manual["schedule"], automatic["schedule"]);
    request["recorded"] = json!(4);
    assert_eq!(run(&request).unwrap()["schedule"], manual["schedule"]);
    for id in ["W3", "W4"] {
        assert!(run(&input(0, Some(id), false)).is_err());
    }
    let wrong = run(&input(0, Some("W1"), false)).unwrap();
    assert_eq!(wrong["schedule"][0]["status"], "blocked");
    assert!(wrong["schedule"][0]["reason"]
        .as_str()
        .unwrap()
        .contains("段取り"));
}

#[test]
fn fixed_load_and_sequence_changeovers_both_require_a_setup_lead() {
    assert!(run(&input(5, Some("W2"), false)).is_err());
    for (load, switch, index) in [(5, false, 0), (0, true, 1)] {
        let result = run(&input(load, Some("W1"), switch)).unwrap();
        let row = &result["schedule"][index];
        assert_eq!(row["setup"], 5);
        assert_eq!(row["worker"], "W1");
        let duties = &row["team"]["duties"];
        assert_eq!(duties[0]["worker"], "W1");
        assert_eq!(duties[1]["worker"], "W2");
    }
}

#[test]
fn unloading_can_be_the_first_staffed_phase() {
    let mut data = input(0, Some("W2"), false);
    for n in [1, 3] {
        let crew = &mut data["events"][n]["rules"]["processes"][0]["crew"];
        crew["counts"] = json!([1, 0, 1]);
        crew["skills"] = json!(["A", null, "B"]);
        crew["min_efficiency"] = json!([100, 0, 120]);
        crew["unload"] = json!(5);
    }
    let result = run(&data).unwrap();
    let duty = &result["schedule"][0]["team"]["duties"][0];
    assert_eq!(duty["phase"], 2);
    assert_eq!(duty["worker"], "W2");
    assert_eq!(duty["a"], 35);
}
