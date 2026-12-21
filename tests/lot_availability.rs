use serde_json::{json, Value};

// The press opens at minute 40. The route also needs its material at minute 40
// by backward scheduling, so the two views must agree in this example.
fn scenario(first: u64, second: u64, simultaneous: bool) -> Value {
    let q = json!({
        "schema":"aps.workshop.v1","seed":"blank","method":"base","events":[
            {"type":"import","batch":{
                "items":[{"code":"IN","name":"材料","unit":"個"},{"code":"OUT","name":"製品","unit":"個"}],
                "masters":[{"code":"MAKE","revision":1,"name":"加工","kind":"process",
                    "machine":"MC01","minutes":10,
                    "inputs":[{"item":"IN","qty":6}],"outputs":[{"item":"OUT","qty":6}]}],
                "routes":[{"code":"R","revision":1,"name":"加工経路","steps":[
                    {"key":"P","code":"MAKE","revision":1,"sources":["@S"]}]}]}},
            {"type":"rules","rules":{"stops":[{"lane":0,"start":0,"end":40,"reason":"点検"}]}},
            {"type":"mrp_supply","id":"IN1","item":"IN","qty":first,"at":20},
            {"type":"mrp_supply","id":"IN2","item":"IN","qty":second,"at":if simultaneous {20} else {30}},
            {"type":"mrp_plan","plan":{"demands":[
                {"kind":"item","item":"IN","id":"EARLY","qty":3,"due":10},
                {"kind":"route","id":"LATE","route":"R","revision":1,"sets":1,"due":50}
            ],"policies":[]}}
        ]
    });
    schedule_core::execute(&serde_json::to_vec(&q).unwrap()).unwrap()
}

fn check_plan(v: &Value, risk: bool) {
    for report in [&v["mrp"], &v["delivery"]["capacity"]] {
        let m = &report["items"]["IN"];
        let last = m["rows"].as_array().unwrap().last().unwrap();
        assert_eq!(last["at"], 40);
        assert_eq!(last["balance"], 0);
        assert_eq!(last["net"], 0);
        assert_eq!(last["single_lot_risk"], risk);
        assert_eq!(last["needs"][0]["single_lot_risk"], risk);
        assert_eq!(m["gross"], 9);
        assert_eq!(m["suggested"], 3);
        assert_eq!(m["reserved"], 0);
    }
    assert_eq!(v["delivery"]["orders"]["LATE"]["eta"].is_null(), risk);
    assert_eq!(v["state"]["lots"], json!({}));
}

#[test]
fn qa08_earlier_unfilled_demand_uses_the_next_lot_before_a_later_route() {
    // 6 - 3 leaves 3. A second lot of 3 cannot be joined to the first.
    check_plan(&scenario(6, 3, false), true);
    check_plan(&scenario(4, 5, false), true);
}

#[test]
fn qa08_use_smallest_first_for_ties_and_carry_shortfalls_over_multiple_receipts() {
    check_plan(&scenario(6, 3, true), false);
    check_plan(&scenario(3, 6, false), false);
    check_plan(&scenario(2, 7, false), false);
}
