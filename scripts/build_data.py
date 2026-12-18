"""raw 抓取结果 -> docs/data 站点数据

同时负责「历史归档」：
  - 读取上一次的 docs/data/catalog.json / archive.json / d/*.json
  - 本次在售目录里消失的资费 → 写入 archive.json（标注 lastSeen / goneAt），详情继续保留
  - 可选 raw/stopped.json（来源明确标注停售的资费，如中国广电）→ 合并进归档，以官方下线日期为准
  - 曾经归档但重新出现的资费 → 从归档移回在售目录
  - 归档记录持续累积，不因下架而丢弃
"""
import json, glob, os, sys, re, time
from datetime import datetime, timedelta
from collections import defaultdict

RAW = sys.argv[1] if len(sys.argv) > 1 else "raw"
OUT_ROOT = sys.argv[2] if len(sys.argv) > 2 else "docs/data"
OP = sys.argv[3] if len(sys.argv) > 3 else "cu"
OUT = f"{OUT_ROOT}/{OP}"
NEW_DAYS = 90

# 四大运营商注册表（站点按运营商分目录存放数据，主题色随运营商切换）
OPERATORS = [
    {"c": "cu", "n": "中国联通", "short": "联通", "theme": "#e60027", "theme2": "#ff5a36"},
    {"c": "cm", "n": "中国移动", "short": "移动", "theme": "#0085d0", "theme2": "#35b3f0"},
    {"c": "ct", "n": "中国电信", "short": "电信", "theme": "#0b5fd0", "theme2": "#3f8cf5"},
    {"c": "gb", "n": "中国广电", "short": "广电", "theme": "#e8590c", "theme2": "#ff9a4d"},
]

os.makedirs(OUT_ROOT, exist_ok=True)
os.makedirs(OUT, exist_ok=True)
os.makedirs(f"{OUT}/p", exist_ok=True)
os.makedirs(f"{OUT}/d", exist_ok=True)

FIELDS = ["reportNo", "name", "codeType", "feesStandard", "feeUnit", "otherFees", "extraFees", "minute",
          "commonData", "dataUnit", "sms", "orientTraffic", "orientTrafficUnit", "iptv", "broadBand",
          "equityCoupon", "serviceContent", "useScope", "validPeriod", "onlinePeriod", "saleChnl",
          "unsubscribe", "startDate", "endDate", "contractDuty", "otherDesc"]

provinces = json.load(open(f"{RAW}/provinces_cities.json", encoding="utf-8"))
levels = json.load(open(f"{RAW}/levels.json", encoding="utf-8"))
prov_index = {p["provCode"]: i for i, p in enumerate(provinces)}

# ---------- 读取上一次发布的数据（用于归档比对，必须在覆盖前读取） ----------
try:
    prev_catalog = {r[0]: r for r in json.load(open(f"{OUT}/catalog.json", encoding="utf-8"))["rows"]}
except Exception:
    prev_catalog = {}
try:
    prev_meta = json.load(open(f"{OUT}/meta.json", encoding="utf-8"))
except Exception:
    prev_meta = {}
try:
    prev_archive = {r[0]: r for r in json.load(open(f"{OUT}/archive.json", encoding="utf-8"))["rows"]}
except Exception:
    prev_archive = {}
print("prev catalog", len(prev_catalog), "prev archive", len(prev_archive))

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
            k = (iid, fl, sl)
            if is_nation:
                e = nation.get(k)
                if e is None:
                    nation[k] = {"mask": 1 << bi, "name": it.get("name", "")}
                else:
                    e["mask"] |= 1 << bi
            else:
                e = local[pc].get(k)
                if e is None:
                    local[pc][k] = {"cities": {d["cityCode"]}, "name": it.get("name", "")}
                else:
                    e["cities"].add(d["cityCode"])
print("list entries", entries, "nation rows", len(nation), "local rows", sum(len(v) for v in local.values()))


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

# ---------- 聚合索引（在售：全国 + 本省） ----------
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

today_dt = datetime.now()
data_date = today_dt.strftime("%Y-%m-%d")
today = today_dt.strftime("%Y%m%d")
cutoff = (today_dt - timedelta(days=NEW_DAYS)).strftime("%Y%m%d")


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

# ---------- 历史归档：官方列表消失的资费不删除，标注后归档 ----------
cur_ids = set(agg.keys())
archive = dict(prev_archive)
reappeared = [i for i in archive if i in cur_ids]
for i in reappeared:
    del archive[i]

prev_date = prev_meta.get("dataDate") or ""
gone_today = []
for i, r in prev_catalog.items():
    if i in cur_ids or i in archive:
        continue
    # 上一次在售、这一次消失：保留上一次的展示字段，追加 [lastSeen, goneAt]
    archive[i] = list(r[:7]) + [prev_date, today]
    gone_today.append(i)

# 官方明确标注停售/下线的资费（部分来源提供 raw/stopped.json，如中国广电 stateFlag != 1）
# 记录结构同归档行：[id,name,fee,unit,start,mask,cats,lastSeen,goneAt]；在售的忽略
stopped_file = f"{RAW}/stopped.json"
if os.path.exists(stopped_file):
    try:
        stopped_rows = json.load(open(stopped_file, encoding="utf-8")).get("rows", [])
    except Exception as e:
        print("bad stopped.json", e)
        stopped_rows = []
    n_stopped = 0
    for r in stopped_rows:
        if not r or not r[0] or r[0] in cur_ids:
            continue
        if r[0] not in archive:
            n_stopped += 1
            gone_today.append(r[0])
        archive[r[0]] = list(r[:9])   # 以官方停售记录为准（含官方下线日期）
    print("stopped.json merged", len(stopped_rows), "new archived", n_stopped)

archive_rows = sorted(archive.values(), key=lambda r: (r[8] or "", r[4] or ""), reverse=True)
json.dump({"updatedAt": data_date, "rows": archive_rows}, open(f"{OUT}/archive.json", "w", encoding="utf-8"),
          ensure_ascii=False, separators=(",", ":"))
print("archive total", len(archive_rows), "goneToday", len(gone_today), "reappeared", len(reappeared))

# 归档条目的详情：本次抓取里没有的，从旧的详情分片中找回（归档不删除）
need = defaultdict(list)
for i in archive:
    if i not in details:
        need[i[:2] if len(i) == 32 else i[-2:]].append(i)
for pref, ids in need.items():
    pf = f"{OUT}/d/{pref}.json"
    if os.path.exists(pf):
        try:
            old = json.load(open(pf, encoding="utf-8"))
        except Exception:
            old = {}
        for i in ids:
            if i in old and isinstance(old[i], list):
                details[i] = dict(zip(FIELDS, old[i]))
print("details after archive merge", len(details))

# ---------- 详情分片 ----------
shards = defaultdict(dict)
for iid, d in details.items():
    shards[iid[:2] if len(iid) == 32 else iid[-2:]][iid] = detail_row(d)
for k, sh in shards.items():
    with open(f"{OUT}/d/{k}.json", "w", encoding="utf-8") as fp:
        json.dump(sh, fp, ensure_ascii=False, separators=(",", ":"))
for f in glob.glob(f"{OUT}/d/*.json"):
    if os.path.basename(f)[:-5] not in shards:
        os.remove(f)
print("detail shards", len(shards))

# ---------- 聚合索引输出 ----------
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
        "archived": len(archive_rows),
        "goneToday": len(gone_today),
        "reappeared": len(reappeared),
    },
    "levels": [{"c": lv["firstLevel"], "n": lv["firstLevelName"],
                "subs": [{"c": s["secondLevel"], "n": s["secondLevelName"]} for s in lv["secondLevels"]]} for lv in levels],
    "provinces": [{"c": p["provCode"], "n": p["provName"],
                   "cities": [[c["cityCode"], c["cityName"]] for c in p["cities"]]} for p in provinces],
}
json.dump(meta, open(f"{OUT}/meta.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("meta written; total bytes:",
      sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(OUT) for f in fs))

# ---------- 全局 meta.json（四大运营商索引，供站点切换运营商与主题色） ----------
op_list = []
for op in OPERATORS:
    d = f"{OUT_ROOT}/{op['c']}"
    entry = dict(op)
    mf = f"{d}/meta.json"
    if os.path.exists(mf):
        try:
            om = json.load(open(mf, encoding="utf-8"))
            entry["available"] = True
            entry["generatedAt"] = om.get("generatedAt", "")
            entry["stats"] = om.get("stats", {})
        except Exception:
            entry["available"] = False
    else:
        entry["available"] = False
    op_list.append(entry)
gmeta = {
    "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    "dataDate": data_date,
    "newDays": NEW_DAYS,
    "operators": op_list,
}
json.dump(gmeta, open(f"{OUT_ROOT}/meta.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("global meta written:", [(o["c"], o["available"]) for o in op_list])
