"""在既定亲和集串行运行 P3，避免两侧争抢测量用核。构建步骤见 P3.md。"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
from tempfile import mkdtemp


def summarize(rows):
    # 每拍取最后一名观察到发布的参与者；按原始 ABBA 次序拆臂，最近秩取分位。
    samples = {"one": [], "all": []}
    for tick, values in enumerate(zip(*rows, strict=True)):
        arm = "all" if tick % 4 in (1, 2) else "one"
        samples[arm].append(max(values))
    assert all(len(values) == 64 for values in samples.values())
    result = {}
    for arm, values in samples.items():
        ordered = sorted(values)
        result[arm] = {k: ordered[math.ceil(q * len(values)) - 1]
                       for k, q in (("p50Ns", 0.50), ("p95Ns", 0.95))}
    return result


def run(args):
    here = Path(__file__).resolve().parent
    repo = here.parents[1]
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out / "wasm").symlink_to(args.wasm, target_is_directory=True)
    profiles = args.out / "profiles"
    profiles.mkdir()
    summary = {
        "revision": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip(),
        "artifacts": {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in
                      (args.native, args.wasm / "libos_step0_bg.wasm", args.wasm / "libos_step0.js")},
        "runs": [],
    }
    supervisor = ["node", str(repo / "scripts/run-long-validation.mjs"), "60000", "--"]
    for desks, cpus, name in [(1, args.small_cpus, "P3-two"), (50, args.large_cpus, "P3-hundred")]:
        actors = 1 + 2 * desks
        allowed = set(map(int, cpus.split(",")))
        assert 1 < len(allowed) < actors and allowed <= os.sched_getaffinity(0)
        for repeat in range(1, 6):
            sides = ("native", "browser") if repeat % 2 else ("browser", "native")
            for side in sides:
                prefix = f"{name}-{repeat}-{side}"
                env = os.environ.copy()
                command = ["taskset", "-c", cpus]
                if side == "browser":
                    profile = mkdtemp(prefix=name + "-", dir=profiles)
                    env.update(LIBOS_STEP0_ARTIFACTS=str(args.out), TMPDIR=profile)
                    command += ["node", "run-0a.mjs", "--case", name, cpus]
                else:
                    command += [str(args.native), str(desks)]
                record = {"exchanges": ["Shanghai", "Shenzhen"], "desksPerExchange": desks,
                          "side": side, "round": repeat, "cpuSet": cpus, "loadBefore": os.getloadavg()}
                with (args.out / (prefix + ".log")).open("w") as log:
                    output = subprocess.check_output(supervisor + command, cwd=here, env=env, stderr=log)
                record["loadAfter"] = os.getloadavg()
                (args.out / (prefix + ".json")).write_bytes(output)
                data = json.loads(output)
                if side == "browser":
                    assert data["passed"]
                    raw = data["data"]["samplesNs"]
                    rows = [raw[i:i + 128] for i in range(0, len(raw), 128)]
                else:
                    rows = data
                assert len(rows) == actors and all(len(row) == 128 for row in rows)
                record.update(summarize(rows))
                summary["runs"].append(record)
                print(json.dumps(record), flush=True)
                (args.out / "summary.json").write_text(json.dumps(summary, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for flag in ("native", "wasm", "out"):
        parser.add_argument("--" + flag, type=lambda s: Path(s).resolve(), required=True)
    for flag in ("small-cpus", "large-cpus"):
        parser.add_argument("--" + flag, required=True, help="以逗号分隔的逻辑 CPU 编号")
    run(parser.parse_args())
