use serde_json::{json, Value};

fn sample() -> Value {
    serde_json::from_str(include_str!("../examples/delivery.json")).unwrap()
}
fn seed() -> Value {
    json!({"schema":"aps.workshop.v1","seed":"delivery","events":[],"method":"base"})
}
fn run(v: &Value) -> Result<Value, String> {
    schedule_core::execute(&serde_json::to_vec(v).unwrap())
}
fn event(v: &mut Value, cmd: Value) {
    v["events"].as_array_mut().unwrap().push(cmd);
}
fn fail(v: &Value, cmd: Value) {
    let mut other = v.clone();
    event(&mut other, cmd);
    assert!(run(&other).is_err());
}
fn change(at: u64) -> Value {
    json!({"type":"mrp_reschedule","id":"IN-101","at":at})
}
fn receipt(lot: &str, qty: u64, at: u64) -> Value {
    json!({"type":"mrp_receive","id":"IN-101","lot":lot,"qty":qty,"at":at})
}
fn start(x: &Value, row: usize) -> Value {
    let r = &x["schedule"][row];
    json!({"type":"start","id":r["id"],"at":r["a"],"assigned":{
        "lane":r["lane"],"setup":r["setup"],"family":r["family"],"worker":r["worker"],"tool":r["tool"]
    }})
}
#[test]
fn delay_propagates_to_an_unrelated_order_and_a_tentative_route() {
    let v: Value = serde_json::from_str(include_str!("../examples/delivery-delay.json")).unwrap();
    let x = run(&v).unwrap();
    let d = &x["delivery"];
    assert_eq!(d["reference"], 0);
    for (id, before, finish, eta, margin, delta) in [
        ("H101", 120, 240, 270, -90, 150),
        ("H102", 135, 260, 275, -35, 140),
        ("H103", 170, 280, 300, 0, 130),
    ] {
        let order = &d["orders"][id];
        assert_eq!(order["before"], before);
        assert_eq!(order["finish"], finish);
        assert_eq!(order["eta"], eta);
        assert_eq!(order["margin"], margin);
        assert_eq!(order["delta"], delta);
    }
    assert_eq!(d["operations"][0]["path"], "direct");
    assert_eq!(d["operations"][1]["path"], "successor");
    assert_eq!(d["operations"][3]["path"], "other");
    assert_eq!(d["operations"][1]["a"], 210); // maintenance
    assert_eq!(d["operations"][6]["forecast"], true);
    assert_eq!(d["operations"][6]["material"][0]["lot"], "@IN-101");
    assert_eq!(x["state"]["work"][0]["baseline"], json!([30, 60]));
    assert_eq!(x["state"]["work"].as_array().unwrap().len(), 6);
    assert_eq!(x["state"]["lots"]["@IN-101"]["reserved"], 1000);
    assert_eq!(x["mrp"]["items"]["RED"]["free"], 0);
    assert_eq!(x["mrp"]["items"]["RED"]["suggested"], 0);
    let m = &d["capacity"]["items"]["RED"];
    assert_eq!(m["rows"][0]["need"], 0);
    assert_eq!(m["rows"][1]["incoming"], 1000);
    assert_eq!(m["suggested"], 2000);
}
#[test]
fn no_collision_or_double_spending_in_any_optimization_mode() {
    for method in ["base", "ga", "sa", "mix"] {
        let mut v = seed();
        v["method"] = json!(method);
        event(&mut v, change(150));
        let a = run(&v).unwrap();
        let d = &a["delivery"];
        assert!(d["operations"][0]["a"].as_u64().unwrap() >= 150);
        assert!(d["operations"][6]["a"].as_u64().unwrap() >= 150);
        let ops = d["operations"].as_array().unwrap();
        for (i, op) in ops.iter().enumerate() {
            let a = op["a"].as_u64().unwrap();
            let b = op["b"].as_u64().unwrap();
            assert!(b > a);
            if i % 3 != 0 {
                assert!(a >= ops[i - 1]["b"].as_u64().unwrap());
            }
            if op["lane"] == 5 {
                assert!(b <= 165 || a >= 210);
            }
            for p in &ops[..i] {
                if p["lane"] == op["lane"] {
                    assert!(a >= p["b"].as_u64().unwrap() || b <= p["a"].as_u64().unwrap());
                }
            }
        }
        assert_eq!(run(&v).unwrap()["delivery"], *d);
    }
}
#[test]
fn unreceived_and_backdated_use_are_rejected_and_received_lots_are_traceable() {
    let mut v = seed();
    let x = run(&v).unwrap();
    fail(&v, start(&x, 0));
    fail(
        &v,
        json!({"type":"register_coil","lot":"@IN-101","origin":0}),
    );
    event(&mut v, receipt("RED-X", 1000, 40));
    let x = run(&v).unwrap();
    assert_eq!(x["state"]["work"][0]["inputs"][0], "RED-X");
    assert!(x["state"]["lots"].get("@IN-101").is_none());
    assert_eq!(x["state"]["lots"]["RED-X"]["reserved"], 1000);
    assert_eq!(
        x["delivery"]["orders"]["H101"]["supplies"],
        json!(["IN-101"])
    );
    let mut early = start(&x, 0);
    early["at"] = json!(39);
    fail(&v, early);
    event(&mut v, start(&x, 0));
    event(&mut v, change(180));
    let x = run(&v).unwrap();
    assert_eq!(x["state"]["lots"]["RED-X"]["consumed"], 1000);
    assert_eq!(x["schedule"][0]["a"], 40);
    assert_eq!(x["delivery"]["orders"]["H101"]["delta"], 0);
    assert!(x["delivery"]["operations"][6]["a"].as_u64().unwrap() >= 180);
}
#[test]
fn fragments_are_never_joined_to_satisfy_a_single_slot() {
    let mut v = seed();
    event(&mut v, receipt("A", 600, 10));
    event(&mut v, receipt("B", 600, 11));
    let x = run(&v).unwrap();
    assert_eq!(x["mrp"]["items"]["RED"]["free"], 1200);
    assert_eq!(x["mrp"]["items"]["RED"]["shortages"]["@IN-101"], 200);
    for id in ["H101", "H103"] {
        assert!(x["delivery"]["orders"][id]["eta"].is_null());
        assert_eq!(x["delivery"]["orders"][id]["blocked"], 3);
    }
    fail(
        &v,
        json!({"type":"mrp_rebind","job":"H101-1-G","supply":"IN-101","lot":"A"}),
    );
    event(
        &mut v,
        json!({"type":"mrp_supply","id":"ALT","item":"RED","qty":1200,"at":45}),
    );
    event(
        &mut v,
        json!({"type":"mrp_rebind","job":"H101-1-G","supply":"IN-101","lot":"@ALT"}),
    );
    let x = run(&v).unwrap();
    assert_eq!(x["state"]["lots"]["@ALT"]["reserved"], 1000);
    assert_eq!(x["schedule"][0]["a"], 45);
    assert!(x["delivery"]["orders"]["H103"]["eta"].is_null());
}

#[test]
fn overdue_receipt_status_and_cancellation_do_not_erase_the_issued_plan() {
    let mut v = seed();
    event(&mut v, json!({"type":"mrp_time","at":30}));
    assert_eq!(run(&v).unwrap()["schedule"][0]["a"], 30);
    event(&mut v, json!({"type":"mrp_time","at":31}));
    let x = run(&v).unwrap();
    assert_eq!(x["delivery"]["orders"]["H101"]["blocked"], 3);
    assert_eq!(x["state"]["work"][0]["baseline"], json!([30, 60]));
    assert_eq!(x["mrp"]["items"]["RED"]["shortages"]["@IN-101"], 1000);
    fail(&v, change(20));
    fail(&v, json!({"type":"mrp_time","at":31}));
    fail(&v, json!({"type":"mrp_time","at":44640}));
    event(&mut v, change(70));
    assert_eq!(run(&v).unwrap()["schedule"][0]["a"], 70);
    event(
        &mut v,
        json!({"type":"mrp_plan","plan":{"demands":[],"policies":[]}}),
    );
    event(&mut v, json!({"type":"mrp_cancel","id":"IN-101"}));
    let x = run(&v).unwrap();
    assert_eq!(x["mrp"]["items"]["RED"]["shortages"]["@IN-101"], 1000);
    assert_eq!(x["mrp"]["items"]["RED"]["suggested"], 0);
    assert!(x["delivery"]["orders"]["H101"]["eta"].is_null());
    fail(&v, receipt("XX", 1000, 40));
}
#[test]
fn two_cancelled_slots_can_be_recovered_one_at_a_time() {
    let mut v = sample();
    v["events"][3]["batch"]["orders"][0]["lots"]["B"] = json!("@IN-B");
    v["events"].as_array_mut().unwrap().insert(
        3,
        json!({"type":"mrp_supply","id":"IN-B","item":"BLUE","qty":1000,"at":30}),
    );
    for id in ["IN-101", "IN-B"] {
        event(&mut v, json!({"type":"mrp_cancel","id":id}));
    }
    event(
        &mut v,
        json!({"type":"mrp_supply","id":"ALT","item":"RED","qty":1000,"at":80}),
    );
    let a = json!({"type":"mrp_rebind","job":"H101-1-G","supply":"IN-101","lot":"@ALT"});
    let b = json!({"type":"mrp_rebind","job":"H101-1-G","supply":"IN-B","lot":"B-01"});
    for pair in [[&a, &b], [&b, &a]] {
        let mut u = v.clone();
        event(&mut u, pair[0].clone());
        assert!(run(&u).unwrap()["delivery"]["orders"]["H101"]["eta"].is_null());
        event(&mut u, pair[1].clone());
        let x = run(&u).unwrap();
        assert_eq!(x["state"]["work"][0]["inputs"], json!(["@ALT", "B-01"]));
        assert_eq!(x["schedule"][0]["a"], 80);
        assert_eq!(x["state"]["lots"]["B-01"]["reserved"], 2000);
        assert_eq!(x["state"]["lots"]["@ALT"]["reserved"], 1000);
    }
}
#[test]
fn inspection_hold_or_scrap_prevents_shipment_until_quality_release() {
    let mut v = seed();
    event(&mut v, receipt("RR", 1000, 30));
    for i in 0..3 {
        let x = run(&v).unwrap();
        event(&mut v, start(&x, i));
        let w = &x["state"]["work"][i];
        let q = &w["spec"]["outputs"][0]["qty"];
        event(
            &mut v,
            json!({"type":"finish","id":w["id"],"at":x["schedule"][i]["b"],
            "counts":[{"good":if i==2{0}else{q.as_u64().unwrap()},"hold":if i==2{1}else{0},"scrap":0}]}),
        );
    }
    let x = run(&v).unwrap();
    assert_eq!(x["delivery"]["orders"]["H101"]["blocked"], 1);
    for (good, scrap, eta) in [(0, 1, Value::Null), (1, 0, json!(160))] {
        let mut u = v.clone();
        event(
            &mut u,
            json!({"type":"disposition","at":130,"good":good,"scrap":scrap,"lot":"H101-1-I-1","reason":"再検査"}),
        );
        assert_eq!(run(&u).unwrap()["delivery"]["orders"]["H101"]["eta"], eta);
    }
}
#[test]
fn provisional_material_quantity_is_per_port_and_set() {
    let mut v = sample();
    v["events"][1]["plan"]["demands"][2]["sets"] = json!(2);
    v["events"][2]["qty"] = json!(3000);
    let x = run(&v).unwrap();
    let ops = x["delivery"]["operations"].as_array().unwrap();
    for r in [6, 9] {
        assert_eq!(ops[r]["material"][0]["qty"], 1000);
        assert_eq!(ops[r + 1]["material"][0]["qty"], 4);
    }
    assert_eq!(x["delivery"]["capacity"]["items"]["RED"]["gross"], 2000);
}
#[test]
fn equipment_only_pass_and_material_pass_respect_reel_coordinates() {
    let mut v = sample();
    v["events"].as_array_mut().unwrap().truncate(2);
    v["events"][1]["plan"]["demands"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    event(
        &mut v,
        json!({"type":"register_coil","lot":"B-01","origin":0}),
    );
    let x = run(&v).unwrap();
    assert!(!x["delivery"]["capacity"].is_null());
    assert!(x["delivery"]["orders"]["H101"]["eta"].is_null());
    event(
        &mut v,
        json!({"type":"register_coil","lot":"R-01","origin":0}),
    );
    assert_eq!(run(&v).unwrap()["delivery"]["orders"]["H101"]["eta"], 60);
}
#[test]
fn frozen_slots_block_instead_of_sliding_and_horizon_survives_receipt() {
    let mut v = sample();
    let mut rules = v["events"][4].clone();
    rules["rules"]["overrides"] = json!([{"id":"H101-1-G","pin":true}]);
    event(&mut v, rules);
    event(&mut v, change(150));
    let x = run(&v).unwrap();
    assert_eq!(x["schedule"][0]["locked"], true);
    assert_eq!(x["schedule"][0]["status"], "blocked");
    assert!(x["delivery"]["orders"]["H101"]["eta"].is_null());
    let mut v = sample();
    v["events"].as_array_mut().unwrap().remove(4);
    event(&mut v, receipt("PART", 2000, 44639));
    let x = run(&v).unwrap();
    assert_eq!(x["valid_forecasts"], false);
    assert_eq!(x["schedule"][0]["status"], "blocked");
    assert!(x["delivery"]["orders"]["H101"]["eta"].is_null());
}
#[test]
fn customer_terms_are_independent_of_manufacturing_priority() {
    let mut v = seed();
    let before = run(&v).unwrap();
    fail(
        &v,
        json!({"type":"mrp_delivery","id":"NONE","customer":"A","due":180,"shipping":0}),
    );
    fail(
        &v,
        json!({"type":"mrp_delivery","id":"H101","customer":"","due":180,"shipping":0}),
    );
    event(
        &mut v,
        json!({"type":"mrp_delivery","id":"H101","customer":"ABC","due":180,"shipping":95}),
    );
    let x = run(&v).unwrap();
    assert_eq!(x["schedule"], before["schedule"]);
    assert_eq!(x["delivery"]["orders"]["H101"]["margin"], -5);
    event(&mut v, json!({"type":"cancel","id":"H101-1-I"}));
    assert!(run(&v).unwrap()["delivery"]["orders"]["H101"]["eta"].is_null());
}

#[test]
fn shipments_cannot_be_counted_again_as_free_finished_goods() {
    let mut v = seed();
    event(
        &mut v,
        json!({"type":"mrp_plan","plan":{"demands":[{"kind":"item","id":"D","item":"FIN","qty":1,"due":300}],"policies":[]}}),
    );
    let x = run(&v).unwrap();
    assert_eq!(x["mrp"]["items"]["FIN"]["suggested"], 1);
    assert_eq!(
        x["delivery"]["shipment_lots"],
        json!(["H101-1-I-1", "H102-1-I-1"])
    );
    event(
        &mut v,
        json!({"type":"master","previous":0,"spec":{"code":"CHECK","name":"追加検査","kind":"inspect","lane":6,"minutes":10,
        "inputs":[{"item":"検査済ハーネス","unit":"本","qty":1}],"outputs":[{"item":"追加検査済","unit":"本","qty":1}]}}),
    );
    event(
        &mut v,
        json!({"type":"plan","id":"OTHER","ticket":"B","code":"CHECK","revision":1,"inputs":["H101-1-I-1"],"due":300}),
    );
    let x = run(&v).unwrap();
    assert!(x["delivery"]["orders"]["H101"]["eta"].is_null());
    assert_eq!(x["delivery"]["orders"]["H101"]["blocked"], 1);
    assert!(x["delivery"]["operations"][2]["reason"]
        .as_str()
        .unwrap()
        .contains("引当済み"));
    event(&mut v, json!({"type":"cancel","id":"OTHER"}));
    assert_eq!(run(&v).unwrap()["delivery"]["orders"]["H101"]["eta"], 120);
}

#[test]
fn projected_wip_carries_upstream_reel_requirements_across_the_firm_boundary() {
    let mut v = sample();
    v["events"].as_array_mut().unwrap().truncate(2);
    v["events"][1]["plan"]["demands"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    event(
        &mut v,
        json!({"type":"register_coil","lot":"R-01","origin":0}),
    );
    event(
        &mut v,
        json!({"type":"master","previous":0,"spec":{"code":"PRE","name":"前処理","kind":"process","lane":2,"minutes":10,
        "inputs":[{"item":"赤線","unit":"mm","qty":1000}],"outputs":[{"item":"赤線","unit":"mm","qty":1000}]}}),
    );
    event(
        &mut v,
        json!({"type":"plan","id":"P","ticket":"P","code":"PRE","revision":1,"inputs":["R-01"],"due":60}),
    );
    let x = run(&v).unwrap();
    assert_eq!(x["delivery"]["operations"][1]["material"][0]["lot"], "P-1");
    assert!(x["delivery"]["orders"]["H101"]["eta"].is_null());
    event(
        &mut v,
        json!({"type":"register_coil","lot":"B-01","origin":0}),
    );
    assert_eq!(run(&v).unwrap()["delivery"]["orders"]["H101"]["eta"], 70);
}
