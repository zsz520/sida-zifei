#!/usr/bin/env python3
"""新增资费推送：对比上一次发布的在售目录，筛选「重庆」与「全国」的新增资费并发送邮件。

用法：
  python scripts/notify_new.py --data docs/data --git-ref HEAD
  python scripts/notify_new.py --data docs/data --prev-dir /path/to/prev_data --dry-run --out preview.html

推送方式（按优先级）：
  1. SMTP 邮件：环境变量 SMTP_HOST / SMTP_PORT(默认 465) / SMTP_USER / SMTP_PASS / MAIL_TO / MAIL_FROM
  2. GitHub Issue 兜底：环境变量 GH_TOKEN + GITHUB_REPOSITORY（GitHub 会按通知设置给仓库所有者发邮件）
  3. 都没有：只输出预览（--out 可保存 HTML），不报错
仅推送「重庆」本省资费与「全国」资费；其他省份的新增不推送。
"""
import argparse
import json
import os
import smtplib
import subprocess
import sys
import urllib.request
from datetime import datetime
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid

SITE = "https://zsz520.github.io/sida-zifei/"
SCOPES = ("重庆", "全国")
MAX_ROWS_PER_SCOPE = 80


def load_json(path):
    with open(path, encoding="utf-8") as fp:
        return json.load(fp)


def load_prev_catalog(data_rel, op_code, git_ref, prev_dir):
    """读取上一次发布的在售目录：优先 --prev-dir，其次 git show <ref>:<path>。"""
    if prev_dir:
        p = os.path.join(prev_dir, op_code, "catalog.json")
        if os.path.exists(p):
            return {r[0]: r for r in load_json(p).get("rows", [])}
        return None
    try:
        out = subprocess.check_output(
            ["git", "show", "%s:%s/%s/catalog.json" % (git_ref, data_rel, op_code)],
            stderr=subprocess.DEVNULL,
        )
        return {r[0]: r for r in json.loads(out.decode("utf-8")).get("rows", [])}
    except Exception:  # noqa: BLE001
        return None


def fmt_date(s):
    s = str(s or "")
    return s[:4] + "-" + s[4:6] + "-" + s[6:8] if len(s) == 8 and s.isdigit() else s


def collect_new(data_dir, git_ref="HEAD", prev_dir=None):
    """返回 (meta, items)；items 已按 重庆 / 全国 筛选并按上线日期倒序。"""
    gm = load_json(os.path.join(data_dir, "meta.json"))
    data_rel = os.path.relpath(data_dir, ".").replace(os.sep, "/")
    items = []
    for op in gm.get("operators", []):
        if not op.get("available"):
            continue
        code = op["c"]
        op_name = op.get("n") or code
        short = op.get("short") or op_name
        cat_file = os.path.join(data_dir, code, "catalog.json")
        if not os.path.exists(cat_file):
            continue
        cur = {r[0]: r for r in load_json(cat_file).get("rows", [])}
        prev = load_prev_catalog(data_rel, code, git_ref, prev_dir)
        if prev is None:
            print("[notify] %s 无历史目录可比对，跳过" % op_name)
            continue
        new_ids = [i for i in cur if i not in prev]
        if not new_ids:
            continue
        meta = load_json(os.path.join(data_dir, code, "meta.json"))
        cq_idx = None
        for i, p in enumerate(meta.get("provinces", [])):
            if "重庆" in str(p.get("n", "")):
                cq_idx = i
                break
        catmap = {}
        for lv in meta.get("levels", []):
            for sub in lv.get("subs", []):
                catmap["%s|%s" % (lv["c"], sub["c"])] = "%s › %s" % (lv["n"], sub["n"])
        try:
            nation_ids = {r[0] for r in load_json(os.path.join(data_dir, code, "nation.json")).get("rows", [])}
        except Exception:  # noqa: BLE001
            nation_ids = set()
        for iid in new_ids:
            r = cur[iid]
            mask = int(r[5] or 0)
            if iid in nation_ids:
                scope = "全国"
            elif cq_idx is not None and ((mask >> cq_idx) & 1):
                scope = "重庆"
            else:
                continue
            cats = []
            for c in str(r[6] or "").split(";"):
                if c and c in catmap and catmap[c] not in cats:
                    cats.append(catmap[c])
            items.append({
                "op": short, "opName": op_name, "scope": scope,
                "name": r[1] or "", "fee": "" if r[2] is None else str(r[2]),
                "unit": r[3] or "", "start": str(r[4] or ""),
                "cat": "；".join(cats), "id": iid,
            })
    order = {s: i for i, s in enumerate(SCOPES)}
    # 先按范围（重庆、全国），同范围内按上线日期倒序
    items.sort(key=lambda x: (order.get(x["scope"], 9), _neg_date(x["start"]), x["name"]))
    return gm, items


def _neg_date(s):
    # 生成倒序排序键：对 8 位日期取反
    return "".join(chr(ord("9") - (ord(c) - ord("0"))) if c.isdigit() else c for c in str(s or ""))


def esc(s):
    return (str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def compose(gm, items):
    date_str = gm.get("dataDate") or datetime.now().strftime("%Y-%m-%d")
    by_scope = {s: [x for x in items if x["scope"] == s] for s in SCOPES}
    by_op = {}
    for x in items:
        by_op[x["op"]] = by_op.get(x["op"], 0) + 1
    op_summary = " · ".join("%s %d" % (k, v) for k, v in by_op.items())
    subject = "【资费上新】%s 重庆新增 %d 条 / 全国新增 %d 条（%s）" % (
        date_str, len(by_scope["重庆"]), len(by_scope["全国"]), op_summary)

    # 纯文本
    lines = [
        "四大运营商资费上新提醒（%s）" % date_str,
        "范围：重庆本省资费 + 全国资费；共新增 %d 条（%s）" % (len(items), op_summary),
        "",
    ]
    for s in SCOPES:
        rows = by_scope[s]
        lines.append("== %s（%d 条）==" % (s, len(rows)))
        if not rows:
            lines.append("  无")
        for x in rows[:MAX_ROWS_PER_SCOPE]:
            fee = (x["fee"] + x["unit"]) if x["fee"] != "" else "见详情"
            lines.append("  [%s] %s | %s | 上线 %s | %s" % (
                x["op"], x["name"], fee, fmt_date(x["start"]) or "-", x["cat"] or "-"))
        if len(rows) > MAX_ROWS_PER_SCOPE:
            lines.append("  …其余 %d 条请查看站点" % (len(rows) - MAX_ROWS_PER_SCOPE))
        lines.append("")
    lines.append("完整数据：%s" % SITE)
    lines.append("说明：仅推送重庆与全国资费的新增条目；资费以运营商官方渠道为准。")
    text = "\n".join(lines)

    # HTML（内联样式，兼容常见邮箱客户端）
    def table(rows):
        if not rows:
            return '<p style="margin:8px 0 0;color:#7c8598;font-size:13px;">本期无新增</p>'
        out = ['<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
               'style="border-collapse:collapse;font-size:13px;margin-top:8px;">',
               '<tr style="background:#f4f6fb;color:#475063;text-align:left;">'
               '<th style="padding:8px 10px;border-bottom:1px solid #e4e8f0;">运营商</th>'
               '<th style="padding:8px 10px;border-bottom:1px solid #e4e8f0;">资费名称</th>'
               '<th style="padding:8px 10px;border-bottom:1px solid #e4e8f0;">资费标准</th>'
               '<th style="padding:8px 10px;border-bottom:1px solid #e4e8f0;">上线日期</th>'
               '<th style="padding:8px 10px;border-bottom:1px solid #e4e8f0;">分类</th></tr>']
        for x in rows[:MAX_ROWS_PER_SCOPE]:
            fee = (esc(x["fee"]) + esc(x["unit"])) if x["fee"] != "" else "见详情"
            out.append(
                '<tr>'
                '<td style="padding:8px 10px;border-bottom:1px solid #eef1f6;white-space:nowrap;color:#475063;">%s</td>'
                '<td style="padding:8px 10px;border-bottom:1px solid #eef1f6;color:#141821;font-weight:600;">%s</td>'
                '<td style="padding:8px 10px;border-bottom:1px solid #eef1f6;white-space:nowrap;color:#e60027;font-weight:700;">%s</td>'
                '<td style="padding:8px 10px;border-bottom:1px solid #eef1f6;white-space:nowrap;color:#475063;">%s</td>'
                '<td style="padding:8px 10px;border-bottom:1px solid #eef1f6;color:#7c8598;">%s</td>'
                '</tr>' % (esc(x["op"]), esc(x["name"]), fee, esc(fmt_date(x["start"]) or "-"), esc(x["cat"] or "-")))
        out.append("</table>")
        if len(rows) > MAX_ROWS_PER_SCOPE:
            out.append('<p style="margin:8px 0 0;color:#7c8598;font-size:12px;">…其余 %d 条请查看站点</p>'
                       % (len(rows) - MAX_ROWS_PER_SCOPE))
        return "".join(out)

    html = [
        '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',\'PingFang SC\',\'Microsoft YaHei\',sans-serif;'
        'max-width:760px;margin:0 auto;color:#141821;line-height:1.6;">',
        '<div style="background:linear-gradient(120deg,#d6001c,#e60027 46%,#ff5a36);color:#fff;padding:18px 22px;border-radius:14px 14px 0 0;">',
        '<div style="font-size:19px;font-weight:800;">四大运营商资费上新提醒</div>',
        '<div style="font-size:13px;opacity:.9;margin-top:4px;">数据日期 %s · 新增 %d 条（%s）</div>' % (esc(date_str), len(items), esc(op_summary)),
        '</div>',
        '<div style="border:1px solid #e4e8f0;border-top:0;border-radius:0 0 14px 14px;padding:18px 22px;background:#fff;">',
        '<div style="font-size:13px;color:#7c8598;margin-bottom:14px;">仅推送「重庆本省资费」与「全国资费」的新增条目，其他省份请前往站点查看。</div>',
    ]
    for s in SCOPES:
        html.append('<div style="margin:16px 0 6px;font-size:15px;font-weight:800;color:#141821;">%s'
                    ' <span style="font-size:12px;font-weight:600;color:#7c8598;">新增 %d 条</span></div>' % (s, len(by_scope[s])))
        html.append(table(by_scope[s]))
    html.extend([
        '<div style="margin-top:20px;padding-top:12px;border-top:1px solid #eef1f6;font-size:12px;color:#7c8598;">',
        '完整数据与筛选：<a href="%s" style="color:#e60027;text-decoration:none;">%s</a><br>' % (SITE, SITE),
        '资费政策以各运营商官方渠道为准；此邮件由自动化任务在检测到新增资费时发送。',
        '</div></div></div>',
    ])
    return subject, "\n".join(lines), "".join(html)


def send_smtp(subject, text, html):
    host = os.getenv("SMTP_HOST", "").strip()
    port = int(os.getenv("SMTP_PORT", "465") or "465")
    user = os.getenv("SMTP_USER", "").strip()
    pwd = os.getenv("SMTP_PASS", "")
    to = [x.strip() for x in os.getenv("MAIL_TO", "").split(",") if x.strip()]
    frm = os.getenv("MAIL_FROM", "").strip() or user
    if not host or not to or not frm:
        return False, "SMTP 未配置（缺少 SMTP_HOST / MAIL_TO / SMTP_USER）"
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr(("资费上新提醒", frm))
    msg["To"] = ", ".join(to)
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid()
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")
    try:
        if port == 465:
            srv = smtplib.SMTP_SSL(host, port, timeout=25)
        else:
            srv = smtplib.SMTP(host, port, timeout=25)
            srv.ehlo()
            if os.getenv("SMTP_TLS", "1") != "0":
                srv.starttls()
                srv.ehlo()
        if user:
            srv.login(user, pwd)
        srv.send_message(msg)
        srv.quit()
        return True, "已发送至 " + ", ".join(to)
    except Exception as e:  # noqa: BLE001
        return False, "SMTP 发送失败: %r" % (e,)


def create_github_issue(subject, text):
    token = os.getenv("GH_TOKEN") or os.getenv("GITHUB_TOKEN") or ""
    repo = os.getenv("GITHUB_REPOSITORY") or ""
    if not token or not repo:
        return False, "未配置 GH_TOKEN / GITHUB_REPOSITORY"
    payload = json.dumps({"title": subject, "body": text}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        "https://api.github.com/repos/%s/issues" % repo, data=payload, method="POST",
        headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "sida-zifei-notify",
        })
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            d = json.loads(r.read().decode("utf-8"))
            return True, d.get("html_url") or "issue created"
    except Exception as e:  # noqa: BLE001
        return False, "GitHub Issue 创建失败: %r" % (e,)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="docs/data", help="站点数据目录")
    ap.add_argument("--git-ref", default="HEAD", help="与哪个 git 提交的在售目录对比（默认 HEAD）")
    ap.add_argument("--prev-dir", default="", help="直接指定上一次的数据目录（优先于 --git-ref）")
    ap.add_argument("--out", default="", help="把邮件 HTML 预览写到该文件")
    ap.add_argument("--dry-run", action="store_true", help="只生成预览，不发送")
    ap.add_argument("--no-issue", action="store_true", help="禁用 GitHub Issue 兜底")
    args = ap.parse_args()

    gm, items = collect_new(args.data, args.git_ref, args.prev_dir or None)
    if not items:
        print("[notify] 无重庆 / 全国新增资费，跳过推送")
        return
    subject, text, html = compose(gm, items)
    print("[notify] " + subject)
    for x in items[:30]:
        print("  - [%s][%s] %s %s%s" % (x["op"], x["scope"], x["name"], x["fee"], x["unit"]))
    if len(items) > 30:
        print("  … 共 %d 条" % len(items))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fp:
            fp.write(html)
        print("[notify] 预览已写入 " + args.out)
    if args.dry_run:
        return

    ok, info = send_smtp(subject, text, html)
    print("[notify] SMTP: " + ("OK " if ok else "SKIP ") + info)
    if ok:
        return
    if not args.no_issue:
        ok2, info2 = create_github_issue(subject, text)
        print("[notify] GitHub Issue: " + ("OK " if ok2 else "SKIP ") + info2)


if __name__ == "__main__":
    main()
