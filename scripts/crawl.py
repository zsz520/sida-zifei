#!/usr/bin/env python3
"""中国联通资费专区（imgxx.client.10010.com/zifeizhuanquwt）全量抓取脚本。

数据接口（POST application/x-www-form-urlencoded）：
  https://mxx.client.10010.com/servicequerybusiness/queryTariffNew/*
    - indexData                    : 省份列表 + 一级/二级类目 + 默认定位
    - cityList                     : 省内城市列表
    - threeLevelName               : 某类目下三级资费 id/name 列表（tariffAttributes: 1=全国资费 2=本省资费）
    - operateData/{id_id_...}      : 最多 10 个 id 的资费详情（返回 detailList，顺序与 id 一一对应）

用法：
  python crawl.py --raw raw                 # 全量抓取（断点续爬）
  python crawl.py --raw raw --lists-only    # 只抓目录
"""
import argparse
import glob
import json
import os
import random
import string
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import httpx

BASE = "https://mxx.client.10010.com/servicequerybusiness/queryTariffNew"
HEADERS = {
    "content-type": "application/x-www-form-urlencoded",
    "origin": "https://imgxx.client.10010.com",
    "referer": "https://imgxx.client.10010.com/zifeizhuanquwt/index.html",
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "accept": "application/json, text/plain, */*",
}
COMMON = {"duanlianjieabc": "", "channelCode": "", "serviceType": "", "saleChannel": "",
          "externalSources": "", "contactCode": "", "version": "WT"}


def make_client():
    return httpx.Client(timeout=45, headers=HEADERS,
                        limits=httpx.Limits(max_connections=8, max_keepalive_connections=8))


CLIENT = None


def write_json(path, obj, **kw):
    """原子写入 JSON：先写 .tmp 再替换，避免中断时留下半个文件。"""
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fp:
        json.dump(obj, fp, ensure_ascii=False, **kw)
    os.replace(tmp, path)


def call(path, data=None, retries=3):
    """带重试的 POST。behaviorId 形如 16位大写字母数字-YYYYmmddHHMMSS，前端每次请求随机生成。"""
    global CLIENT
    if CLIENT is None:
        CLIENT = make_client()
    last = None
    for i in range(retries):
        try:
            d = dict(data or {})
            d["behaviorId"] = "".join(random.choices(string.ascii_uppercase + string.digits, k=16)) + "-" + time.strftime("%Y%m%d%H%M%S")
            d.update(COMMON)
            r = CLIENT.post(f"{BASE}/{path}", content=str(httpx.QueryParams(d)))
            if r.status_code == 200:
                return r.json()
            last = f"HTTP {r.status_code}"
        except Exception as e:  # noqa: BLE001
            last = repr(e)
        time.sleep(1.0 * (i + 1))
    return {"code": "ERR", "msg": str(last), "data": None}


# --------------------------------------------------------------------------- #
# 1. 省份 / 城市 / 类目
# --------------------------------------------------------------------------- #
def fetch_meta(raw):
    os.makedirs(raw, exist_ok=True)
    # 联通接口偶发读超时，入口元数据多给几次重试
    idx = call("indexData", {"provinceId": "", "cityId": ""}, retries=6)
    if idx.get("code") != "0000":
        raise SystemExit(f"indexData 失败: {idx}")
    levels = idx["data"]["levelList"]
    write_json(f"{raw}/levels.json", levels, indent=1)

    provs = idx["data"]["provinceList"]

    def get_cities(p):
        r = call("cityList", {"provinceCode": p["provCode"]})
        cl = (r.get("data") or {}).get("cityList") or []
        return p, cl

    out = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        for p, cl in ex.map(get_cities, provs):
            out[p["provCode"]] = {
                "provCode": p["provCode"], "provName": p["provName"],
                "cities": [{"cityCode": c["cityCode"], "cityName": c["cityName"]} for c in cl],
            }
    ordered = [out[p["provCode"]] for p in provs]
    write_json(f"{raw}/provinces_cities.json", ordered, indent=1)
    print(f"[meta] provinces={len(ordered)} cities={sum(len(x['cities']) for x in ordered)}", flush=True)
    return levels, ordered


# --------------------------------------------------------------------------- #
# 2. 目录（三级资费 id 列表）
#    - 全国资费(tariffAttributes=1)：同一省内各城市一致，每省抓 1 份
#    - 本省资费(tariffAttributes=2)：按城市抓取（城市间可能有差异）
# --------------------------------------------------------------------------- #
def crawl_lists(raw, levels, provinces, workers=6):
    os.makedirs(f"{raw}/lists", exist_ok=True)
    combos = [(lv["firstLevel"], lv["firstLevelName"], s["secondLevel"], s["secondLevelName"])
              for lv in levels for s in lv["secondLevels"]]
    tasks = []
    for p in provinces:
        pc = p["provCode"]
        c0 = p["cities"][0]
        tasks.append((pc, p["provName"], "nation", c0["cityCode"], c0["cityName"]))
        for c in p["cities"]:
            tasks.append((pc, p["provName"], "local", c["cityCode"], c["cityName"]))

    def run(t):
        pc, pn, scope, cc, cn = t
        path = f"{raw}/lists/{pc}_{'N' if scope == 'nation' else cc}.json"
        if os.path.exists(path):
            try:
                if json.load(open(path, encoding="utf-8")).get("ok"):
                    return path, "cached", 0
            except Exception:  # noqa: BLE001
                pass
        attr = "1" if scope == "nation" else "2"
        rows = []
        for fl, fln, sl, sln in combos:
            r = call("threeLevelName", {"tariffAttributes": attr, "firstLevel": fl, "secondLevel": sl,
                                        "provinceId": pc, "cityId": cc})
            rows.append({"attr": attr, "firstLevel": fl, "firstLevelName": fln, "secondLevel": sl,
                         "secondLevelName": sln, "code": r.get("code"), "msg": r.get("msg"),
                         "list": (r.get("data") or {}).get("dataList") or []})
        ok = all(x["code"] in ("0000", "0001") for x in rows)
        out = {"provCode": pc, "provName": pn, "scope": scope, "cityCode": cc, "cityName": cn,
               "ok": ok, "fetchedAt": time.strftime("%Y-%m-%d %H:%M:%S"), "rows": rows}
        write_json(path, out)
        return path, "done", sum(len(x["list"]) for x in rows)

    print(f"[lists] tasks={len(tasks)}", flush=True)
    t0, done, n_items = time.time(), 0, 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(run, t) for t in tasks]
        for f in as_completed(futs):
            try:
                path, st, n = f.result()
                done += 1
                n_items += n
                if done % 20 == 0:
                    print(f"[lists {done}/{len(tasks)}] {st} items={n_items} {round(time.time() - t0, 1)}s", flush=True)
            except Exception as e:  # noqa: BLE001
                print("[lists] ERR", repr(e), flush=True)
    print(f"[lists] done tasks={done} list_items={n_items} {round(time.time() - t0, 1)}s", flush=True)


# --------------------------------------------------------------------------- #
# 3. 详情（operateData）
# --------------------------------------------------------------------------- #
def crawl_details(raw, workers=6):
    os.makedirs(f"{raw}/details", exist_ok=True)
    # id -> (provCode, cityCode) 上下文：优先使用首次出现的列表来源
    ctx = {}
    for f in sorted(glob.glob(f"{raw}/lists/*.json")):
        d = json.load(open(f, encoding="utf-8"))
        pc, cc = d["provCode"], d["cityCode"]
        for row in d["rows"]:
            if row.get("code") != "0000":
                continue
            for it in row["list"]:
                ctx.setdefault(it["id"], (pc, cc))
    print(f"[details] ids={len(ctx)}", flush=True)

    shards = {}
    for f in glob.glob(f"{raw}/details/*.json"):
        k = os.path.basename(f)[:-5]
        try:
            shards[k] = json.load(open(f, encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            print("[details] bad shard", f, e, flush=True)
            shards[k] = {}
    existing = set()
    for s in shards.values():
        existing.update(s.keys())
    pending = [i for i in ctx if i not in existing]
    print(f"[details] existing={len(existing)} pending={len(pending)}", flush=True)
    if not pending:
        return

    # 同省上下文分组，每组最多 10 个 id
    pending.sort(key=lambda i: (ctx[i][0], ctx[i][1]))
    chunks, cur, cur_ctx = [], [], None
    for i in pending:
        c = ctx[i]
        if cur and (len(cur) >= 10 or c != cur_ctx):
            chunks.append((cur_ctx, cur)); cur = []
        cur.append(i); cur_ctx = c
    if cur:
        chunks.append((cur_ctx, cur))

    def work(ch):
        (pc, cc), ids = ch
        r = call("operateData/" + "_".join(ids),
                 {"page": "1", "size": "10", "provinceId": pc, "cityId": cc})
        dl = (r.get("data") or {}).get("detailList") or []
        if r.get("code") == "0000" and len(dl) == len(ids):
            return list(zip(ids, dl)), 0
        # 返回数量不符时逐条回退
        out, miss = [], 0
        for sid in ids:
            r2 = call("operateData/" + sid,
                      {"page": "1", "size": "10", "provinceId": pc, "cityId": cc})
            dl2 = (r2.get("data") or {}).get("detailList") or []
            if r2.get("code") == "0000" and dl2:
                out.append((sid, dl2[0]))
            else:
                miss += 1
        return out, miss

    def flush():
        for k in list(shards.keys()):
            write_json(f"{raw}/details/{k}.json", shards[k])

    stats = {"ok": 0, "miss": 0}
    t0, last_flush, done, dirty = time.time(), time.time(), 0, False
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(work, ch) for ch in chunks]
        for f in as_completed(futs):
            done += 1
            try:
                items, miss = f.result()
                stats["ok"] += len(items); stats["miss"] += miss
                for sid, det in items:
                    k = sid[:2]
                    shards.setdefault(k, {})[sid] = det
                dirty = True
            except Exception as e:  # noqa: BLE001
                stats["miss"] += 1
                print("[details] ERR", repr(e), flush=True)
            if dirty and time.time() - last_flush > 15:
                flush(); dirty = False; last_flush = time.time()
                el = time.time() - t0
                print(f"[details {done}/{len(chunks)}] ok={stats['ok']} miss={stats['miss']} "
                      f"{round(el, 1)}s {round(stats['ok'] / max(el, 1), 1)}/s", flush=True)
    if dirty:
        flush()
    print(f"[details] done ok={stats['ok']} miss={stats['miss']} {round(time.time() - t0, 1)}s", flush=True)


def validate(raw):
    """完整性校验：所有目录文件 ok，且详情缺失率不超过 0.5%，否则以非零退出码结束。"""
    files = glob.glob(f"{raw}/lists/*.json")
    bad = []
    ids = set()
    for f in files:
        d = json.load(open(f, encoding="utf-8"))
        if not d.get("ok"):
            bad.append(f)
        for row in d["rows"]:
            if row.get("code") == "0000":
                ids.update(it["id"] for it in row["list"])
    got = 0
    for f in glob.glob(f"{raw}/details/*.json"):
        got += len(json.load(open(f, encoding="utf-8")))
    missing = len(ids) - got
    print(f"[validate] list_files={len(files)} bad={len(bad)} ids={len(ids)} details={got} missing={missing}", flush=True)
    if bad or len(ids) == 0 or missing > max(50, len(ids) * 0.005):
        sys.exit("[validate] 抓取结果不完整，终止（请重新运行以断点续爬）")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default="raw", help="原始数据输出目录")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--lists-only", action="store_true")
    ap.add_argument("--meta-only", action="store_true")
    ap.add_argument("--no-validate", action="store_true")
    args = ap.parse_args()

    done_file = os.path.join(args.raw, "DONE")
    if os.path.exists(done_file):
        os.remove(done_file)   # 先清掉旧标记，抓取完整结束才会重新写入

    levels, provinces = fetch_meta(args.raw)
    if args.meta_only:
        return
    crawl_lists(args.raw, levels, provinces, workers=args.workers)
    # 对个别失败（ok=false）的目录任务再重试一轮，成功文件会被跳过
    files = glob.glob(f"{args.raw}/lists/*.json")
    bad = []
    for f in files:
        try:
            if not json.load(open(f, encoding="utf-8")).get("ok"):
                bad.append(f)
        except Exception:  # noqa: BLE001
            bad.append(f)
    if bad:
        print(f"[lists] 重试 {len(bad)} 个未完成的目录任务", flush=True)
        crawl_lists(args.raw, levels, provinces, workers=args.workers)
    if args.lists_only:
        return
    crawl_details(args.raw, workers=args.workers)
    if not args.no_validate:
        validate(args.raw)
    write_json(done_file, {"doneAt": time.strftime("%Y-%m-%d %H:%M:%S")})


if __name__ == "__main__":
    main()
