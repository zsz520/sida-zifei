"""raw_ct（电信原始 JSON）→ raw_ct 标准 raw 结构（供 build_data.py 使用）"""
import json, os, re, glob, html, sys
from collections import defaultdict

BASE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.abspath("raw_ct")
PROVS = json.load(open(os.path.join(BASE, "ctcc_provinces.json"), encoding="utf-8"))
seen = set(); PROVINCES = []
for p in PROVS:
    if p["provinceCode"] in seen: continue
    seen.add(p["provinceCode"]); PROVINCES.append(p)

PREF_ORDER = ["套餐", "加装包", "营销活动", "国内（不含港澳台）标准资费", "国际及港澳台资费", "国际/港澳台资费", "标准资费", "其他"]


def strip_html(s):
    s = str(s or "")
    s = re.sub(r"</p\s*>", "\n", s, flags=re.I)
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = re.sub(r"</tr\s*>", "\n", s, flags=re.I)
    s = re.sub(r"</t[dh]\s*>", "\t", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    return s


def parse_jbxx(jb):
    txt = strip_html(jb)
    out = {}
    for line in txt.split("\n"):
        line = line.strip()
        if not line: continue
        if "：" in line:
            k, v = line.split("：", 1)
            out[k.strip()] = v.strip()
        elif ":" in line:
            k, v = line.split(":", 1)
            out[k.strip()] = v.strip()
    return out


def parse_ffnr(ff):
    s = str(ff or "")
    ths = [strip_html(x).strip() for x in re.findall(r"<th[^>]*>(.*?)</th>", s, flags=re.S | re.I)]
    tds = [strip_html(x).strip() for x in re.findall(r"<td[^>]*>(.*?)</td>", s, flags=re.S | re.I)]
    out = {}
    for i, h in enumerate(ths):
        if i < len(tds): out[h] = tds[i]
    return out


def split_num_unit(s):
    s = str(s or "").strip()
    m = re.match(r"^(-?\d+(?:\.\d+)?)\s*(.*)$", s)
    if m: return m.group(1), m.group(2).strip()
    return (s, "") if s else ("", "")


def to_ymd(s):
    m = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", str(s or "").strip())
    if not m: return ""
    return m.group(1) + m.group(2).zfill(2) + m.group(3).zfill(2)


def shard_of(i):
    return i[:2] if len(i) == 32 else i[-2:]


prov_data = {}
all_labels = []
for p in PROVINCES:
    code = p["provinceCode"]
    f = os.path.join(RAW, "prov", code + ".json")
    if not os.path.exists(f):
        print("missing", code, p["name"]); continue
    j = json.load(open(f, encoding="utf-8"))
    arr = j.get("dataObject") or []
    prov_data[code] = arr
    for it in arr:
        lab = (it.get("lable1Name") or "其他").strip()
        if lab not in all_labels: all_labels.append(lab)

labels = [x for x in PREF_ORDER if x in all_labels] + [x for x in all_labels if x not in PREF_ORDER]
fl_code = {name: str(i + 1) for i, name in enumerate(labels)}
print("lable1 labels:", labels)

levels = [{"firstLevel": fl_code[n], "firstLevelName": n,
           "secondLevels": [{"secondLevel": "0", "secondLevelName": "全部"}]} for n in labels]
json.dump(levels, open(os.path.join(RAW, "levels.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
json.dump([{"provCode": p["provinceCode"], "provName": p["name"].replace("省", "").replace("市", "") if False else p["name"],
            "cities": [{"cityCode": "0", "cityName": "全省"}]} for p in PROVINCES if p["provinceCode"] in prov_data],
          open(os.path.join(RAW, "provinces_cities.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

os.makedirs(os.path.join(RAW, "lists"), exist_ok=True)
os.makedirs(os.path.join(RAW, "details"), exist_ok=True)
shards = defaultdict(dict)
total = 0
for p in PROVINCES:
    code = p["provinceCode"]
    if code not in prov_data: continue
    rows = defaultdict(list)
    n = 0
    for it in prov_data[code]:
        iid = str(it.get("id") or "").strip()
        if not iid: continue
        jb = parse_jbxx(it.get("jbxx"))
        ff = parse_ffnr(it.get("ffnr"))
        fee_num, fee_unit = split_num_unit(jb.get("资费标准", ""))
        updown = jb.get("上下线时间", "")
        start = end = ""
        if "至" in updown:
            a, b = updown.split("至", 1)
            start, end = to_ymd(a), to_ymd(b)
        else:
            start = to_ymd(updown)
        voice_num, _ = split_num_unit(ff.get("语音", ""))
        data_num, data_unit = split_num_unit(ff.get("通用流量", ""))
        ori_num, ori_unit = split_num_unit(ff.get("定向流量", ""))
        lab = (it.get("lable1Name") or "其他").strip()
        detail = {
            "reportNo": it.get("report_no") or "",
            "name": it.get("name") or "",
            "codeType": lab,
            "feesStandard": fee_num,
            "feeUnit": fee_unit,
            "otherFees": strip_html(it.get("other_fees")).strip(),
            "extraFees": strip_html(it.get("extra_fees")).strip(),
            "minute": voice_num,
            "commonData": data_num,
            "dataUnit": data_unit,
            "sms": "",
            "orientTraffic": ori_num,
            "orientTrafficUnit": ori_unit,
            "iptv": "",
            "broadBand": "",
            "equityCoupon": "",
            "serviceContent": strip_html(it.get("other_content")).strip(),
            "useScope": jb.get("适用范围", ""),
            "validPeriod": jb.get("有效期限", ""),
            "onlinePeriod": jb.get("在网要求", ""),
            "saleChnl": jb.get("销售渠道", ""),
            "unsubscribe": jb.get("退订方式", ""),
            "startDate": start,
            "endDate": end,
            "contractDuty": jb.get("违约责任", ""),
            "otherDesc": strip_html(it.get("others")).strip(),
        }
        shards[shard_of(iid)][iid] = detail
        rows[lab].append({"id": iid, "name": detail["name"]})
        n += 1
    total += n
    lrows = []
    for lab in labels:
        if lab in rows and rows[lab]:
            lrows.append({"attr": "2", "firstLevel": fl_code[lab], "firstLevelName": lab,
                          "secondLevel": "0", "secondLevelName": "全部", "code": "0000", "msg": "ok", "list": rows[lab]})
    mk = lambda scope, cc, cn, rs: {"provCode": code, "provName": p["name"], "scope": scope, "cityCode": cc, "cityName": cn,
                                    "ok": True, "fetchedAt": "", "rows": rs}
    json.dump(mk("local", "0", "全省", lrows), open(os.path.join(RAW, "lists", code + "_0.json"), "w", encoding="utf-8"), ensure_ascii=False)
    json.dump(mk("nation", "0", "全省", []), open(os.path.join(RAW, "lists", code + "_N.json"), "w", encoding="utf-8"), ensure_ascii=False)
    print("prov", code, p["name"], n)
for k, sh in shards.items():
    json.dump(sh, open(os.path.join(RAW, "details", k + ".json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("total items", total, "detail shards", len(shards), "details", sum(len(s) for s in shards.values()))
