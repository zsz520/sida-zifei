"""raw 抓取结果 -> docs/data 站点数据"""
import json, glob, os, sys, re, time, shutil
from datetime import datetime, timedelta
from collections import defaultdict

RAW = sys.argv[1] if len(sys.argv) > 1 else "raw"
OUT = sys.argv[2] if len(sys.argv) > 2 else "docs/data"
NEW_DAYS = 90

os.makedirs(OUT, exist_ok=True)
os.makedirs(f"{OUT}/p", exist_ok=True)
os.makedirs(f"{OUT}/d", exist_ok=True)

FIELDS = ["reportNo", "name", "codeType", "feesStandard", "feeUnit", "otherFees", "extraFees", "minute",
          "commonData", "dataUnit", "sms", "orientTraffic", "orientTrafficUnit", "iptv", "broadBand",
          "equityCoupon", "serviceContent", "useScope", "validPeriod", "onlinePeriod", "saleChnl",
          "unsubscribe", "startDate", "endDate", "contractDuty", "otherDesc"]
IDX = {f: i for i, f in enumerate(FIELDS)}

provinces = json.load(open(f"{RAW}/provinces_cities.json", encoding="utf-8"))
levels = json.load(open(f"{RAW}/levels.json", encoding="utf-8"))
prov_index = {p["provCode"]: i for i, p in enumerate(provinces)}
prov_name = {p["provCode"]: p["provName"] for p in provinces}
city_name = {p["provCode"]: {c["cityCode"]: c["cityName"] for c in p["cities"]} for p in provinces}

# ---------- 详情 ----------
details = {}
for f in glob.glob(f"{RAW}/details/*.json"):
    try:
        details.update(json.load(open(f, encoding="utf-8")))
    except Exception as e:
        print("bad detail shard", f, e)
print("details", len(details))


def fee_num(s):
    s = str(s or "").strip()
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        m = re.search(r"-?\d+(?:\.\d+)?", s)
        return float(m.group()) if m else None


def detail_row(d):
    return ["" if d.get(k) is None else str(d.get(k)) for k in FIELDS]


# ---------- 列表汇总 ----------
nation = {}   # (id, fl, sl) -> {"mask": int, "name": str}
local = defaultdict(dict)  # provCode -> (id, fl, sl) -> {"cities": set, "name": str}
entries = 0
for f in sorted(glob.glob(f"{RAW}/lists/*.json")):
    d = json.load(open(f, encoding="utf-8"))
    pc = d["provCode"]
    bi = prov_index[pc]
    is_nation = d["scope"] == "nation"
    for row in d["rows"]:
        if row.get("code") != "0000":
            continue
        fl, sl = row["firstLevel"], row["secondLevel"]
        for it in row["list"]:
            entries += 1
            iid = it["id"]
            if is_nation:
                k = (iid, fl, sl)
                e = nation.get(k)
                if e is None:
                    nation[k] = {"mask": 1 << bi, "name": it.get("name", "")}
                else:
                    e["mask"] |= 1 << bi
            else:
                k = (iid, fl, sl)
                e = local[pc].get(k)
                if e is None:
                    local[pc][k] = {"cities": {d["cityCode"]}, "name": it.get("name", "")}
                else:
                    e["cities"].add(d["cityCode"])
print("list entries", entries, "nation rows", len(nation), "local rows", sum(len(v) for v in local.values()))

# ---------- 明细字段 ----------
def core(iid, fallback_name):
    d = details.get(iid)
    if d:
        sd = str(d.get("startDate") or "").strip()
        if not re.match(r"^\d{8}$", sd):
            sd = ""
        return [
            d.get("name") or fallback_name or "",
            "" if d.get("feesStandard") is None else str(d.get("feesStandard")),
            d.get("feeUnit") or "",
            sd,
        ]
    return [fallback_name or "", "", "", ""]


# ---------- nation.json ----------
nation_rows = []
for (iid, fl, sl), e in nation.items():
    name, fee, unit, start = core(iid, e["name"])
    nation_rows.append([iid, name, fee, unit, start, fl, sl, e["mask"]])
with open(f"{OUT}/nation.json", "w", encoding="utf-8") as fp:
    json.dump({"rows": nation_rows}, fp, ensure_ascii=False, separators=(",", ":"))
print("nation.json rows", len(nation_rows))

# ---------- p/{code}.json ----------
for p in provinces:
    pc = p["provCode"]
    rows = []
    for (iid, fl, sl), e in local.get(pc, {}).items():
        name, fee, unit, start = core(iid, e["name"])
        rows.append([iid, name, fee, unit, start, fl, sl, ",".join(sorted(e["cities"]))])
    with open(f"{OUT}/p/{pc}.json", "w", encoding="utf-8") as fp:
        json.dump({"c": pc, "n": p["provName"], "rows": rows}, fp, ensure_ascii=False, separators=(",", ":"))
print("province files", len(provinces), "local rows", sum(len(v) for v in local.values()))

# ---------- 详情分片 ----------
shards = defaultdict(dict)
for iid, d in details.items():
    shards[iid[:2]][iid] = detail_row(d)
for k, sh in shards.items():
    with open(f"{OUT}/d/{k}.json", "w", encoding="utf-8") as fp:
        json.dump(sh, fp, ensure_ascii=False, separators=(",", ":"))
print("detail shards", len(shards))

# ---------- 聚合索引（全国/本省合并） ----------
# id -> {"mask": 省位掩码, "cats": set("fl|sl"), "name": ...}
agg = {}


def add_agg(iid, mask, fl, sl, name):
    e = agg.get(iid)
    if e is None:
        e = agg[iid] = {"mask": 0, "cats": set(), "name": name}
    e["mask"] |= mask
    e["cats"].add(f"{fl}|{sl}")


for (iid, fl, sl), e in nation.items():
    add_agg(iid, e["mask"], fl, sl, e["name"])
for pc, rows in local.items():
    bit = 1 << prov_index[pc]
    for (iid, fl, sl), e in rows.items():
        add_agg(iid, bit, fl, sl, e["name"])

data_date = datetime.now().strftime("%Y-%m-%d")
cutoff = (datetime.now() - timedelta(days=NEW_DAYS)).strftime("%Y%m%d")
today = datetime.now().strftime("%Y%m%d")


def agg_row(iid, e):
    name, fee, unit, start = core(iid, e["name"])
    cats = ";".join(sorted(e["cats"], key=lambda x: (x.split("|")[0], x.split("|")[1])))
    return [iid, name, fee, unit, start, e["mask"], cats]


all_rows, recent_rows, free_rows = [], [], []
for iid, e in agg.items():
    row = agg_row(iid, e)
    all_rows.append(row)
    start = row[4]
    if start and cutoff <= start <= today:
        recent_rows.append(row)
    n = fee_num(row[2])
    if n is not None and n == 0:
        free_rows.append(row)

recent_rows.sort(key=lambda r: (r[4] or ""), reverse=True)
all_rows.sort(key=lambda r: (r[4] or ""), reverse=True)
free_rows.sort(key=lambda r: (r[4] or ""), reverse=True)
json.dump({"days": NEW_DAYS, "date": data_date, "rows": recent_rows}, open(f"{OUT}/recent.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
json.dump({"rows": free_rows}, open(f"{OUT}/free.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
json.dump({"rows": all_rows}, open(f"{OUT}/catalog.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("catalog", len(all_rows), "recent", len(recent_rows), "free", len(free_rows), "cutoff", cutoff)

# ---------- meta.json ----------
meta = {
    "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    "dataDate": data_date,
    "newDays": NEW_DAYS,
    "stats": {
        "provinces": len(provinces),
        "cities": sum(len(p["cities"]) for p in provinces),
        "entries": entries,
        "items": len(agg),
        "nationItems": len({k[0] for k in nation}),
        "localItems": len({k[0] for rows in local.values() for k in rows}),
        "zero": len(free_rows),
        "new": len(recent_rows),
        "detailItems": len(details),
    },
    "levels": [{"c": lv["firstLevel"], "n": lv["firstLevelName"],
                "subs": [{"c": s["secondLevel"], "n": s["secondLevelName"]} for s in lv["secondLevels"]]} for lv in levels],
    "provinces": [{"c": p["provCode"], "n": p["provName"],
                   "cities": [[c["cityCode"], c["cityName"]] for c in p["cities"]]} for p in provinces],
}
json.dump(meta, open(f"{OUT}/meta.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("meta written; total bytes:",
      sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(OUT) for f in fs))
