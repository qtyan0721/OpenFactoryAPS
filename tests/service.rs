use serde_json::{json, Value};
fn events(input: &str) -> Vec<Value> {
    serde_json::from_str::<Value>(input).unwrap()["events"]
        .as_array()
        .unwrap()
        .clone()
}
fn repair() -> Vec<Value> {
    events(include_str!("../examples/repair.json"))
}
fn setup() -> Vec<Value> {
    events(include_str!("../examples/service.json"))
}
fn execute(seed: &str, cmds: &[Value]) -> Result<Value, String> {
    let req = json!({"schema":"aps.workshop.v1","seed":seed,"method":"base","events":cmds});
    schedule_core::execute(&serde_json::to_vec(&req).unwrap())
}
fn run(cmds: &[Value]) -> Result<Value, String> {
    execute("service", cmds)
}
#[test]
fn board_swap_preserves_case_and_exact_child_build() {
    let v = run(&repair()).unwrap();
    let t = &v["state"]["tracking"];
    assert_eq!(t["parts"]["P1"][1]["identity"], "EXT:PCB-0742");
    assert_eq!(t["external"]["D1-2"], "PCB-0742");
    assert_eq!(t["parts"]["B1"][1]["identity"], "EXT:PCB-0801");
    assert_eq!(t["parts"]["B1"][1]["substitute"], true);
    assert_eq!(t["parts"]["B1"][0]["child_work"], "A1");
    for i in [0, 2] {
        let p = &t["parts"]["B1"][i];
        assert_eq!(p["identity"], t["parts"]["P1"][i]["identity"]);
        assert_eq!(p["use_no"], 1);
        assert_eq!(p["kept"], true);
    }
    assert_eq!(v["state"]["lots"]["D1-2"]["counts"]["hold"], 1);
    assert_eq!(t["live"]["SYS-1001"], "B1-1");
}
#[test]
fn reinstall_increments_only_the_part_actually_removed() {
    let mut c = repair();
    c[2]["counts"] = c[5]["counts"].clone();
    c[3]["order"]["inputs"][1] = json!("D1-2");
    let v = run(&c).unwrap();
    let parts = &v["state"]["tracking"]["parts"]["B1"];
    assert_eq!(parts[1]["use_no"], 2);
    assert_eq!(parts[1]["source"], "BOARD-A");
    assert_eq!(parts[1]["identity"], "EXT:PCB-0742");
    assert_eq!(parts[0]["use_no"], 1);
}
#[test]
fn invalid_positions_and_spurious_grades_fail_closed() {
    for ports in [json!([]), json!([0]), json!([2, 2]), json!([4])] {
        let mut c = repair();
        c[0]["order"]["remove"] = ports;
        assert!(run(&c[..1]).unwrap_err().contains("位置"));
    }
    for counts in [
        json!([]),
        json!([{"good":1,"hold":0,"scrap":0},{"good":1,"hold":0,"scrap":0}]),
    ] {
        let mut c = repair();
        c[2]["counts"] = counts;
        assert!(run(&c[..3]).is_err());
    }
}
#[test]
fn recovered_positions_are_graded_in_port_order() {
    let mut c = repair();
    c[0]["order"]["remove"] = json!([3, 1]);
    c[2]["counts"] = json!([{"good":0,"hold":1,"scrap":0},{"good":1,"hold":0,"scrap":0}]);
    let v = run(&c[..3]).unwrap();
    assert_eq!(v["state"]["tracking"]["kept"], json!({"D1-2":"SYS-1001"}));
    assert_eq!(v["state"]["lots"]["D1-1"]["counts"]["hold"], 1);
    assert_eq!(v["state"]["lots"]["D1-3"]["counts"]["good"], 1);
}
#[test]
fn retained_stock_is_neither_pickable_nor_dismantlable() {
    let mut c = repair();
    c[0]["order"]["remove"] = json!([3]);
    c.truncate(3);
    c.push(json!({"type":"plan","id":"I3","code":"TEST","revision":1,"inputs":["D1-2"],"ticket":"WO-203","due":240}));
    assert!(run(&c).unwrap_err().contains("取付中"));
    c[3] = json!({"type":"unit_order","order":{"serial":"SN-1001","id":"D2","action":"disassemble","due":300,"inputs":[],"reason":"端子交換"}});
    assert!(run(&c).unwrap_err().contains("未引当"));
}
#[test]
fn cannot_change_retained_position_or_request_removal_on_rebuild() {
    let mut c = repair();
    c[3]["order"]["inputs"][2] = json!("CASE-01");
    assert!(run(&c[..4]).unwrap_err().contains("取付位置"));
    let mut c = repair();
    c[3]["order"]["remove"] = json!([1]);
    assert!(run(&c[..4]).unwrap_err().contains("分解対象"));
}
#[test]
fn cancel_releases_picks_but_preserves_installed_positions() {
    for (n, id) in [(1, "D1"), (4, "B1")] {
        let mut c = repair()[..n].to_vec();
        c.push(json!({"type":"cancel","id":id}));
        let v = run(&c).unwrap();
        let s = &v["state"];
        assert_eq!(s["lots"]["BOARD-B"]["reserved"], 0);
        if n == 1 {
            assert_eq!(s["tracking"]["kept"], json!({}));
            assert_eq!(s["lots"]["P1-1"]["reserved"], 0);
        } else {
            assert_eq!(s["tracking"]["kept"]["D1-1"], "SYS-1001");
            c.extend_from_slice(&repair()[3..]);
            c[5]["order"]["id"] = json!("B2");
            c[6]["id"] = json!("B2");
            c[7]["id"] = json!("B2");
            run(&c).unwrap();
        }
    }
}
#[test]
fn external_serial_is_unique_and_only_on_single_piece_receipts() {
    for (tag, qty, unit) in [
        ("pcb-0742", 1, "個"),
        ("ABC", 2, "個"),
        ("ABC", 1, "mm"),
        ("A B", 1, "個"),
        ("", 1, "個"),
    ] {
        let cmd = json!({"type":"receive","material":{"qty":qty,"unit":unit,"item":"試験品"},"lot":"EXT-2","external":tag});
        assert!(run(&[cmd]).unwrap_err().contains("外部シリアル"));
    }
    let v = run(&[]).unwrap();
    assert_eq!(v["state"]["tracking"]["external"]["Q9-1"], "PCB-0912");
}
#[test]
fn use_window_is_checked_at_actual_start_and_end_is_exclusive() {
    for at in [299, 300] {
        let mut c = repair();
        c[4]["at"] = json!(at);
        let v = run(&c[..5]);
        if at == 299 {
            v.unwrap();
        } else {
            assert!(v.unwrap_err().contains("使用可能期間外"));
        }
    }
}
#[test]
fn scheduling_intersects_opening_time_and_blocks_expired_picks() {
    for (from, until) in [(190, 300), (0, 115)] {
        let mut c = setup();
        let sub = &mut c[7]["rule"]["substitutes"][0];
        sub["valid_from"] = json!(from);
        sub["valid_until"] = json!(until);
        c.extend_from_slice(&repair()[..4]);
        let v = execute("line", &c).unwrap();
        let slot = v["schedule"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == "B1")
            .unwrap();
        if from == 190 {
            assert_eq!(slot["a"], 190);
            c.push(repair()[4].clone());
            assert!(execute("line", &c).unwrap_err().contains("使用可能期間外"));
        } else {
            assert_eq!(slot["status"], "blocked");
            assert_eq!(slot["a"], Value::Null);
        }
    }
}
#[test]
fn rule_window_and_priority_require_consistent_values() {
    for (key, n) in [
        ("valid_from", 300),
        ("valid_until", 44641),
        ("priority", 0),
        ("priority", 1000),
    ] {
        let mut c = setup();
        c[7]["rule"]["substitutes"][0][key] = json!(n);
        assert!(execute("line", &c).is_err());
    }
}

#[test]
fn expired_candidates_do_not_occupy_a_machine_or_operator() {
    for method in ["base", "ga", "sa", "mix"] {
        for stopped in [false, true] {
            let mut c = setup()[..8].to_vec();
            c[0]["spec"]["inputs"].as_array_mut().unwrap().remove(0);
            for (i, until) in [100, 110].iter().enumerate() {
                c[7]["rule"]["substitutes"][i]["port"] = json!(1);
                c[7]["rule"]["substitutes"][i]["valid_until"] = json!(until);
            }
            if stopped {
                c.push(json!({"type":"rules","rules":{"stops":[{"lane":5,"start":0,"end":100,"reason":"停止"}],"processes":[{"code":"SYS","skill":"S","tool":"J"}],"workers":[{"id":"P","skills":["S"]}]}}));
            }
            for (id, lot) in [("T1", "BOARD-B"), ("T2", "BOARD-C")] {
                c.push(json!({"type":"plan","id":id,"code":"SYS","revision":1,"inputs":[lot,"CASE-01"],"ticket":"WO-301","due":300,"not_before":if stopped {75}else{100}}));
            }
            let req = json!({"schema":"aps.workshop.v1","seed":"line","method":method,"events":c});
            let v = schedule_core::execute(&serde_json::to_vec(&req).unwrap()).unwrap();
            let rows = v["schedule"].as_array().unwrap();
            let row = |id: &str| rows.iter().find(|r| r["id"] == id).unwrap();
            assert_eq!(row("T1")["status"], "blocked");
            assert_eq!(row("T2")["a"], 100, "{method} stopped={stopped}");
            assert_eq!(row("T2")["b"], 120);
        }
    }
}
#[test]
fn period_end_is_not_a_legal_start_even_with_default_limits() {
    let mut c = events(include_str!("../examples/line.json"));
    c.retain(|v| v["id"] != "A1" || v["type"] == "plan");
    let op = c.iter_mut().find(|v| v["id"] == "A1").unwrap();
    op["inputs"][2] = json!("PIN-B");
    op["not_before"] = json!(44640);
    assert!(execute("blank", &c).unwrap_err().contains("未割付"));
    c.retain(|v| v["type"] != "issue");
    let s = execute("blank", &c).unwrap();
    assert_eq!(
        s["schedule"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == "A1")
            .unwrap()["status"],
        "blocked"
    );
}
