# 中国联通资费专区 · 全国资费数据归档

> 把中国联通资费专区（<https://imgxx.client.10010.com/zifeizhuanquwt/index.html#/>）里 **31 省 / 341 地市** 的全部资费包抓取下来，整理成可直接浏览的静态网站，并自动标注 **最新上线** 与 **0 元资费**。

数据快照（2026-12-18）：

| 指标 | 数值 |
| --- | --- |
| 覆盖 | 31 省 / 341 地市 |
| 原始目录条目（省 × 市 × 类目） | 679,042 |
| 去重资费条目 | 55,427（全国资费 10,189 / 本省资费 45,238） |
| 0 元资费 | 12,109 |
| 近 90 天最新上线 | 1,521 |

## 页面功能

- **最新上线**：聚合全国近 7 / 30 / 90 天内上线的资费，按上线日期倒序，也可只看 0 元。
- **0元资费**：全部 `feesStandard = 0` 的资费包，支持省份、大类与关键词筛选。
- **按地区浏览**：选省份 → 选地市 → 切「本省资费 / 全国资费」→ 选大类 / 小类查看，等价于官网页面并多了排序、价位、关键词筛选。
- **全部目录**：全量 55,427 条资费，支持关键词、省份、大类、价位、是否最新上线组合检索。
- **详情弹窗**：点击任意条目查看该资费全部 26 个字段（资费标准、超出资费、通用/定向流量、语音、短信、服务内容、使用范围、有效期、销售渠道、退订方式、违约责任、上线/下线日期等）。
- **徽标**：`最新上线`（上线日期在近 90 天内，30 天内为加深色）、`0元`、`全国资费` / `本省资费`、`即将生效`。

## 目录结构

```
.
├─ .github/workflows/crawl.yml   # 每天自动抓取 + 更新 docs/data 并提交
├─ scripts/
│  ├─ crawl.py                   # 全量抓取（目录 + 详情），支持断点续爬
│  └─ build_data.py              # raw/ → docs/data/ 的规范化构建
├─ docs/                         # GitHub Pages 站点（纯静态，无第三方依赖）
│  ├─ index.html
│  ├─ style.css
│  ├─ app.js
│  └─ data/
│     ├─ meta.json               # 概览、类目树、省市列表
│     ├─ nation.json             # 全国资费（10,189 行），第 8 列为省份位掩码
│     ├─ p/{省代码}.json          # 各省「本省资费」合并行（城市覆盖率在最后一列）
│     ├─ d/{id前2位}.json         # 资费详情分片（256 个），点击时按需加载
│     ├─ recent.json             # 近 90 天最新上线
│     ├─ free.json               # 0 元资费
│     └─ catalog.json            # 全量目录（搜索用）
└─ raw/（.gitignore，抓取中间产物，不入库）
```

## 本地运行

```bash
pip install httpx

# 1. 抓取全量数据（首次约 8~10 分钟；中断后重跑会跳过已完成的省/市/详情）
python scripts/crawl.py --raw raw

# 2. 生成站点数据
python scripts/build_data.py raw docs/data

# 3. 本地预览
python -m http.server 8000 -d docs
# 打开 http://127.0.0.1:8000
```

常用参数：`--lists-only` 只抓目录，`--meta-only` 只抓省市与类目，`--workers 6` 并发数，`--no-validate` 跳过完整性校验（默认若目录失败或详情缺失 >0.5% 会以非零退出）。

## 部署到 GitHub Pages

```bash
cd 本目录
git init -b main
git add .
git commit -m "feat: 联通资费专区全量数据与静态站点"
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

然后在仓库 **Settings → Pages → Build and deployment** 选择 `Deploy from a branch`，分支 `main`、目录 `/docs`，保存后即可通过
`https://<你的用户名>.github.io/<仓库名>/` 访问。

自动更新：仓库 **Settings → Actions → General** 确认 Workflow 有读写权限（默认 `GITHUB_TOKEN` 即可）。`crawl.yml` 每天北京时间 04:40 自动重爬并提交 `docs/data`，也可以在 **Actions → 每日更新资费数据 → Run workflow** 手动触发。若 Actions 抓取失败（接口变更或网络受限），任务不会提交，线上数据保持上一次成功版本。

## 数据口径

- 数据来源：中国联通资费专区前端实际调用的同源接口
  `https://mxx.client.10010.com/servicequerybusiness/queryTariffNew/*`
  （`indexData` / `cityList` / `threeLevelName` / `operateData/{ids}`），请求以表单 `POST` 发送，带随机 `behaviorId`。
- **全国资费**（`tariffAttributes=1`）：同一省内各地市一致，按省抓 1 份；跨省去重后为 `nation.json`，第 8 列 `mask` 为 31 位省份位掩码（按 `meta.json` 里 `provinces` 的顺序，bit i = 该省全国资费包含此条）。
- **本省资费**（`tariffAttributes=2`）：按地市抓取，同一省同一 `id` 合并为一行，最后一列为上架城市代码（逗号分隔）。
- **多类目**：同一资费可能出现在多个类目下（例如同时属于「加装包/其他」与「停售套餐/加装包」），`catalog.json` 与聚合行里 `cats` 为 `一级|二级;一级|二级`。
- **最新上线**：`startDate` 为合法 8 位日期，且落在 `[数据日期 - 90 天, 数据日期]` 内即视为最新上线；「近 7 天 / 近 30 天」是在此基础上再按 `startDate` 过滤。
- **0 元资费**：`feesStandard` 解析为数值后等于 `0`（`feeUnit` 可能是 `元/月`、`元/年`、`元/次` 等）。
- **详情去重**：同一 `id` 在不同省份/城市上下文下详情一致（已抽样校验），全站 55,427 条详情只存一份，按 `id` 前两位分 256 个分片按需加载。
- 原始详情中的 `feesStandard` 有 199 条为「无」、`startDate` 有 1 条为「无」，页面按「见详情 / 无日期」展示，不参与 0 元与最新上线判断。

## 数据字段（详情弹窗）

方案编号 `reportNo`、资费名称 `name`、类型 `codeType`、资费标准 `feesStandard`、计费单位 `feeUnit`、超出资费 `extraFees`、其他费用 `otherFees`、语音(分钟) `minute`、通用流量 `commonData`+`dataUnit`、短信(条) `sms`、定向流量 `orientTraffic`+`orientTrafficUnit`、IPTV `iptv`、宽带 `broadBand`、权益券 `equityCoupon`、服务内容 `serviceContent`、使用范围 `useScope`、有效期 `validPeriod`、销售渠道 `saleChnl`、在网期限 `onlinePeriod`、退订方式 `unsubscribe`、违约责任 `contractDuty`、上线日期 `startDate`、下线日期 `endDate`、其他说明 `otherDesc`。

## 免责声明

本项目仅对公开发布的资费信息做整理归档，爬取频率较低（几十分钟完成一次全量），不绕过任何访问控制。资费政策随时可能调整，实际办理以中国联通官方渠道为准。若接口变更导致抓取失败，欢迎提 Issue 或 PR 更新解析逻辑。
