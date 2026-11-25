"""Inspect the Cargo units and effective rustflags of the three product EH builds."""
import json
import os
from pathlib import Path
import subprocess
import tomllib

CRATE = Path(__file__).resolve().parents[3] / "apps/web-wasm"
CONFIG = tomllib.loads((CRATE / ".cargo/config.toml").read_text())
TOOLCHAIN = "nightly-2026-09-05"


def flags(arm):
    original = CONFIG["target"]["wasm32-unknown-unknown"]["rustflags"]
    if arm == "legacy":
        return [v.replace("use-legacy-eh=false", "use-legacy-eh=true") for v in original]
    if arm == "abort":
        return [v.replace("panic=unwind", "panic=abort").replace(",+exception-handling", "") for v in original]
    return original


if __name__ == "__main__":
    arms = {}
    for arm in ("abort", "unwind", "legacy"):
        args = ["cargo", "+" + TOOLCHAIN, "build", "--locked", "--release", "--target",
                "wasm32-unknown-unknown", "--features", "verification-harness,libos/native-async",
                "--unit-graph", "-Z", "unstable-options"]
        env = {**os.environ, "CARGO_ENCODED_RUSTFLAGS": "\x1f".join(flags(arm))}
        graph = json.loads(subprocess.check_output(args, cwd=CRATE, env=env))
        arms[arm] = {
            "rustflags": flags(arm),
            "units": [{key: unit[key] for key in ("pkg_id", "profile", "features")}
                      for unit in graph["units"] if unit["mode"] == "build" and
                      unit["target"]["name"] in {"web_wasm", "std", "core", "engine", "panic_abort", "panic_unwind"}],
        }
    print(json.dumps(arms, indent=2))
