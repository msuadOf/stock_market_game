use std::io;
use std::num::NonZeroUsize;
use std::sync::{Arc, OnceLock};

pub use super::wasm_thread::JoinHandle;
use crate::facade_slot::arena::SlotArena;
use crate::facade_slot::codec::GEN_BITS_DEFAULT;
use crate::facade_slot::platform::WasmFacadePlatform;
use crate::facade_slot::roles::{trampoline_run, TrampolineExit};

/// 宿主在单线程 bootstrap 期间分配 arena，供共享布局和兼容 trampoline 使用。
static RUNTIME: OnceLock<Arc<SlotArena>> = OnceLock::new();

/// facade init：arena 单线程期划拨（宿主 bootstrap 在 substrate 就绪后
/// 调 `facade_slot_init`；容量由宿主指定）。
pub fn init_wasm_facade(capacity: u32) -> Result<(), &'static str> {
    extern "C" {
        fn wasm_tombstone_std_marker() -> u32;
    }
    if unsafe { wasm_tombstone_std_marker() } != 0x57325431 {
        return Err("WASM std tombstone 版本标记不匹配");
    }
    RUNTIME
        .set(Arc::new(SlotArena::alloc(capacity, GEN_BITS_DEFAULT)))
        .map_err(|_| "facade runtime 已初始化（重复 init 拒绝——换实例走整实例废弃，非重初始化）")
}

fn runtime() -> io::Result<Arc<SlotArena>> {
    RUNTIME.get().cloned().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::Unsupported,
            "wasm32 facade runtime 未初始化：宿主 bootstrap 须先调 facade_slot_init",
        )
    })
}

/// 初始化 primary/ingress/publisher 记录，primary TLS 在返回前完成绑定。
pub fn init_tombstone_primary() -> Result<(u32, u32, u32, u32), &'static str> {
    crate::wasm_tombstone::init_primary()
}

/// 在 ingress 首次业务调用前验证并绑定预登记记录。
pub fn bind_tombstone_ingress(address: u32, worker_id: u32) -> Result<(), &'static str> {
    crate::wasm_tombstone::bind_ingress(address, worker_id)
}

/// 在 publisher 首次发送前验证并绑定预登记记录及保留身份。
pub fn bind_tombstone_publisher(address: u32, worker_id: u32) -> Result<(), &'static str> {
    crate::wasm_tombstone::bind_publisher(address, worker_id)
}

pub fn auxiliary_tombstone() -> Result<u32, &'static str> {
    crate::wasm_tombstone::auxiliary_address()
}

pub fn bind_auxiliary_tombstone(address: u32) -> Result<(), &'static str> {
    crate::wasm_tombstone::bind_auxiliary(address)
}

/// 子 trampoline 导出入口（子 Worker bootstrap 调）：返回 0=Ran、
/// 1=Superseded；协议违约 panic ⇒ trap ⇒ 宿主 D5（§8.2.2）。
pub fn child_trampoline(slot: u32, gen: u32, worker_id: u32) -> u32 {
    let arena = RUNTIME
        .get()
        .expect("facade_child_trampoline 在 runtime 未初始化时不可达（spawn 先行 ⇒ init 先行）");
    match trampoline_run(&**arena, &WasmFacadePlatform, slot, gen, worker_id) {
        TrampolineExit::Ran => 0,
        TrampolineExit::Superseded => 1,
    }
}

pub struct Builder {
    name: Option<String>,
}

impl Builder {
    pub fn new() -> Builder {
        Builder { name: None }
    }

    pub fn name(mut self, name: String) -> Builder {
        self.name = Some(name);
        self
    }

    /// 向 R+C 池提交闭包。未初始化、
    /// 池耗尽或超时均返回显式 io::Error。
    pub fn spawn<F, T>(self, f: F) -> io::Result<JoinHandle<T>>
    where
        F: FnOnce() -> T + Send + 'static,
        T: Send + 'static,
    {
        JoinHandle::spawn(self.name.unwrap_or_default(), f)
    }
}

impl Default for Builder {
    fn default() -> Self {
        Builder::new()
    }
}

pub fn available_parallelism() -> io::Result<NonZeroUsize> {
    use crate::pal::{Platform, RawThread};
    Platform::available_parallelism().map_err(|error| io::Error::other(format!("{error:?}")))
}

/// 验证专用：观察 R+C 池故障根因，不创建任务所有者。
#[cfg(feature = "verification-harness")]
#[doc(hidden)]
pub fn verification_pool_fault() -> Option<(u16, u64, u32)> {
    use crate::pal::{Platform, RawFault};
    Platform::poll().map(|fault| (fault.code.0, fault.thread_id, fault.cascade))
}

/// 验证专用：创建无 join owner 的 RawThread 故障任务，并先 drop 句柄再放行。
#[cfg(feature = "verification-harness")]
#[doc(hidden)]
pub fn verification_spawn_detached_death(mode: u32) -> Result<(), String> {
    use crate::pal::{Platform, RawThread, RawThreadConfig};

    let (release, released) = std::sync::mpsc::channel();
    let handle = Platform::spawn(
        RawThreadConfig {
            name: Some("verification-death".to_owned()),
            stack_size: None,
        },
        Box::new(move || {
            released.recv().expect("verification death 释放栏杆");
            match mode {
                0 => panic!("真实 Worker panic 消息"),
                1 => std::panic::panic_any(String::from("动态 payload")),
                2 => core::arch::wasm32::unreachable(),
                _ => unreachable!("未知 verification death 模式"),
            }
        }),
    )
    .map_err(|error| format!("verification death spawn 失败：{error:?}"))?;
    drop(handle);
    release
        .send(())
        .map_err(|_| "verification death 任务提前断开".to_owned())?;
    Ok(())
}

/// 布局信息（宿主监督者建 Int32Array 视图用；wasm32 地址 u32）。
pub struct FacadeLayoutInfo {
    pub base_addr: u32,
    pub header_words: u32,
    pub slot_stride: u32,
    pub join_stride: u32,
    pub capacity: u32,
    pub gen_bits: u32,
}

pub fn facade_layout() -> io::Result<FacadeLayoutInfo> {
    let arena = runtime()?;
    Ok(FacadeLayoutInfo {
        base_addr: arena.shared_words_addr() as u32,
        header_words: crate::facade_slot::arena::HEADER_WORDS as u32,
        slot_stride: crate::facade_slot::arena::SLOT_STRIDE as u32,
        join_stride: crate::facade_slot::arena::JOIN_STRIDE as u32,
        capacity: arena.capacity(),
        gen_bits: arena.gen_bits(),
    })
}
