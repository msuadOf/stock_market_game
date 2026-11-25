use wasm_bindgen::prelude::*;
#[wasm_bindgen]
pub fn pal_case(case: u32) -> u32 {
    libos::pal_case(case)
}
#[wasm_bindgen]
pub fn boundary(op: u32, facade: bool, count: u32) -> u64 {
    libos::pal_boundary(op, facade, count)
}
#[no_mangle]
pub extern "C" fn wake(count: u32) -> *const u32 {
    // 验证实例只取一次；指针保持到本次页面销毁。
    let samples = if count == 1 {
        libos::pal_cold_queue()
    } else {
        libos::pal_wake(count)
    };
    Box::leak(samples.into_boxed_slice()).as_ptr()
}

#[wasm_bindgen]
pub fn exit_hook(stage: u32) {
    libos::pal_exit_hook(stage);
}
#[wasm_bindgen]
pub fn physical_receipt() {
    libos::pal_physical_receipt();
}

#[wasm_bindgen]
pub fn direct_run() {
    libos::direct_run();
}
#[wasm_bindgen]
pub fn direct_complete() {
    libos::direct_complete();
}

#[wasm_bindgen]
pub fn verify_failure_root(code: u16, id: u64) {
    libos::assert_failure_root(code, id);
}
