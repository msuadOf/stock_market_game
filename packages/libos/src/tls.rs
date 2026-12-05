//! 线程局部存储（TLS）门面：收敛 Native 与 WASM 的线程局部状态声明与访问。
//!
//! 通用职责：调用方统一经 `libos::tls::declare!` 与 `libos::tls::LocalKey`
//! 声明和访问线程局部状态，不直接依赖 `std::thread_local!`。
//!
//! 两端差异：
//! - **Native**：直接展开为 `std::thread_local!` 与 `std::thread::LocalKey`，
//!   编译期零运行期间接。
//! - **WASM**：依托共享内存的 `__wasm_init_tls` 线程局部段，经同一入口收敛，
//!   为后续 Worker 槽复用时的 TLS 隔离与清理预留统一控制点。

pub use std::thread::LocalKey;

#[doc(hidden)]
#[macro_export]
macro_rules! __libos_tls_declare {
    ($($tt:tt)*) => {
        ::std::thread_local! { $($tt)* }
    };
}

/// 声明线程局部静态变量（统一替代裸 `thread_local!`）。
pub use crate::__libos_tls_declare as declare;

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    crate::tls::declare! {
        static COUNTER: Cell<u32> = const { Cell::new(0) };
        static LABEL: RefCell<Option<&'static str>> = const { RefCell::new(None) };
    }

    #[test]
    fn tls_declare_supports_cell_and_refcell() {
        COUNTER.with(|c| {
            assert_eq!(c.get(), 0);
            c.set(7);
            assert_eq!(c.get(), 7);
        });
        LABEL.with_borrow_mut(|slot| *slot = Some("ok"));
        assert_eq!(LABEL.with_borrow(|slot| *slot), Some("ok"));
    }
}
