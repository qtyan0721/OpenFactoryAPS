//! One local WebAssembly instance. The JS caller writes a UTF-8 JSON request
//! to the provided buffer and copies the reply before the next call.
use std::cell::RefCell;
thread_local! { static BUFFER:RefCell<Vec<u8>>=const {RefCell::new(Vec::new())}; }
#[no_mangle]
pub extern "C" fn reserve_input(size: usize) -> *mut u8 {
    if size == 0 || size > 4 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    BUFFER.with(|buf| {
        let mut data = buf.borrow_mut();
        data.resize(size, 0);
        data.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn execute() -> usize {
    BUFFER.with(|buf| {
        let mut data = buf.borrow_mut();
        let result = serde_json::from_slice::<schedule_core::Request>(&data)
            .map_err(|e| e.to_string())
            .and_then(|r| schedule_core::solve(&r))
            .and_then(|v| serde_json::to_vec(&v).map_err(|e| e.to_string()));
        *data = match result {
            Ok(v) => v,
            Err(msg) => serde_json::json!({"error":msg}).to_string().into_bytes(),
        };
        data.len()
    })
}
#[no_mangle]
pub extern "C" fn read_output() -> *const u8 {
    BUFFER.with(|buf| buf.borrow().as_ptr())
}
