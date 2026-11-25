import bisect, collections, csv, gzip, json, re, statistics, sys
from pathlib import Path

base = Path(sys.argv[1])
arms = ("abort", "unwind")
metrics = ("bytes", "try", "throw", "call", "store")


def normalize(s):
    return re.sub(r"(?<=[a-zA-Z0-9_])\[[0-9a-f]{8,16}\]", "", s)


def functions(arm):
    rows = list(csv.DictReader((base / (arm + ".tsv")).open(), delimiter="\t"))
    sizes = collections.defaultdict(collections.Counter)
    for r in rows:
        sizes[normalize(r["name"])].update({k: int(r[k]) for k in metrics})
    return sizes, [int(r["start"]) for r in rows], rows


tables = {a: functions(a) for a in arms}


def sample(path, arm):
    sizes, starts, rows = tables[arm]
    with path.with_suffix(".clocks").open() as f:
        tids = list(map(int, next(f).split()[1:]))
        data = [list(map(int, line.split())) for line in f]
    times = [row[0] for row in data]

    def cpu(tid, t):
        i = bisect.bisect_right(times, t)
        if not 0 < i < len(times) or tid not in tids:
            return None
        col = tids.index(tid) + 1
        a, b = data[i - 1][col], data[i][col]
        if min(a, b) < 0:
            return None
        return (a + (b - a) * (t - times[i - 1]) / (times[i] - times[i - 1])) / 1e6

    events = json.loads(path.read_text())
    profiles = {(e["pid"], e["id"]): e for e in events if e["name"] == "Profile"}
    total = collections.Counter()
    for key, pr in profiles.items():
        chunks = [
            e["args"]["data"]
            for e in events
            if e["name"] == "ProfileChunk" and (e["pid"], e["id"]) == key
        ]
        frames = {
            node["id"]: node["callFrame"]
            for c in chunks
            for node in c["cpuProfile"].get("nodes", [])
        }
        t = pr["args"]["data"]["startTime"]
        samples = []
        for chunk in chunks:
            ids = chunk["cpuProfile"].get("samples", [])
            assert len(ids) == len(chunk["timeDeltas"])
            for n, d in zip(ids, chunk["timeDeltas"]):
                t += d
                samples.append((t, n))
        samples.sort()
        for (t0, _), (t1, n), (t2, _) in zip(samples, samples[1:], samples[2:]):
            if t1 - t0 > 2000 or t2 - t1 > 2000:
                continue
            a, b = cpu(pr["tid"], (t0 + t1) / 2), cpu(pr["tid"], (t1 + t2) / 2)
            if a is None or b is None:
                continue
            f = frames[n]
            if f.get("codeType") == "wasm":
                i = bisect.bisect_right(starts, f["columnNumber"]) - 1
                name = normalize(f["functionName"])
                if (
                    name not in sizes
                    and i >= 0
                    and f["columnNumber"] < int(rows[i]["end"])
                ):
                    name = normalize(rows[i]["name"])
            else:
                name = "[host] " + f.get("functionName", "")
            total[name] += (b - a) / 52
    return total


paired = {
    a: [sample(p, a) for p in sorted(base.glob("prof*." + a + ".json"))] for a in arms
}
assert len(paired["abort"]) == len(paired["unwind"]) > 0
keys = set().union(*(set(v) for runs in paired.values() for v in runs))


def row(k):
    cpu = {a: statistics.mean(x[k] for x in paired[a]) for a in arms}
    stats = {a: tables[a][0][k] for a in arms}
    diffs = [b[k] - a[k] for a, b in zip(paired["abort"], paired["unwind"])]
    return {
        "name": k,
        **cpu,
        "delta": cpu["unwind"] - cpu["abort"],
        "positivePairs": sum(v > 0 for v in diffs),
        "static": stats,
    }


rows = sorted((row(k) for k in keys), key=lambda r: -r["delta"])
allnames = set(tables["abort"][0]) | set(tables["unwind"][0])
largest = sorted(
    allnames,
    key=lambda k: tables["unwind"][0][k]["bytes"] - tables["abort"][0][k]["bytes"],
    reverse=True,
)
out = {
    "pairs": len(paired["abort"]),
    "unit": "estimated on-CPU ms per tick, profiled isolate threads",
    "wasm": [r for r in rows if not r["name"].startswith("[host]")][:10],
    "all": rows[:10],
    "largestBodies": [row(k) for k in largest[:10]],
    "totals": {
        a: {k: sum(v[k] for v in tables[a][0].values()) for k in metrics} for a in arms
    },
}
if len(sys.argv) > 2:
    with gzip.open(sys.argv[2], "wt") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "name",
                "abort_bytes",
                "unwind_bytes",
                "added_bytes",
                "added_try",
                "added_throw",
                "added_call",
                "added_store",
                "self_delta_ms_per_tick",
            ]
        )
        for k in largest:
            r = row(k)
            a, b = r["static"]["abort"], r["static"]["unwind"]
            writer.writerow(
                [k, a["bytes"], b["bytes"], *(b[m] - a[m] for m in metrics), r["delta"]]
            )
print(json.dumps(out, indent=2))
