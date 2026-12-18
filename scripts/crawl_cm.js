// 中国移动资费公示专区抓取：在真实页面的 JS 上下文中调用其内部 API（复用页面签名/加解密）
// 用法: node crawl_cm.js [--raw raw_cm] [--prov 100,200] [--limit 100] [--port 9444]
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const RAW = path.resolve(arg('raw', path.join(__dirname, 'raw_cm')));
const ONLY = arg('prov', '');
const LIMIT = Number(arg('limit', '100'));
const PORT = arg('port', '9444');
const URL0 = 'https://h.app.coc.10086.cn/cmcc-app/pc-pages/tariffZonePers.html?pageId=834148205904408576&prov=100&channelId=P00000010700';

const TYPE_LABELS = { '1': '套餐', '2': '加装包', '3': '营销活动', '4': '港澳台/国际资费', '5': '标准资费', '6': '国际及港澳台标准资费', '7': '其他' };
const CUST_LABELS = { '1': '个人资费', '2': '政企资费' };
const PROVINCES = [
  { code: '100', name: '北京' }, { code: '220', name: '天津' }, { code: '311', name: '河北' }, { code: '351', name: '山西' },
  { code: '471', name: '内蒙古' }, { code: '240', name: '辽宁' }, { code: '431', name: '吉林' }, { code: '451', name: '黑龙江' },
  { code: '210', name: '上海' }, { code: '250', name: '江苏' }, { code: '571', name: '浙江' }, { code: '551', name: '安徽' },
  { code: '591', name: '福建' }, { code: '791', name: '江西' }, { code: '531', name: '山东' }, { code: '371', name: '河南' },
  { code: '270', name: '湖北' }, { code: '731', name: '湖南' }, { code: '200', name: '广东' }, { code: '771', name: '广西' },
  { code: '898', name: '海南' }, { code: '230', name: '重庆' }, { code: '280', name: '四川' }, { code: '851', name: '贵州' },
  { code: '871', name: '云南' }, { code: '891', name: '西藏' }, { code: '290', name: '陕西' }, { code: '931', name: '甘肃' },
  { code: '971', name: '青海' }, { code: '951', name: '宁夏' }, { code: '991', name: '新疆' }
];

function stripHtml(s) {
  return String(s == null ? '' : s)
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n').trim();
}
function clean(v) { return v == null ? '' : String(v).trim(); }
function shardOf(id) { return id.length === 32 ? id.slice(0, 2) : id.slice(-2); }

function toDetail(it, meta) {
  const area = [clean(it.applicablePeople), clean(it.applicableArea)].filter(Boolean).join(' · ');
  return {
    reportNo: clean(it.reportNo || it.seqno || it.goodsid),
    name: clean(it.name || it.tariffName),
    codeType: (TYPE_LABELS[meta.type2] || meta.type2 || '') + ' / ' + (CUST_LABELS[meta.type1] || meta.type1 || ''),
    feesStandard: clean(it.fees),
    feeUnit: clean(it.feesUnit),
    otherFees: stripHtml(it.otherFees),
    extraFees: stripHtml(it.extraFees),
    minute: clean(it.call),
    commonData: clean(it.data),
    dataUnit: clean(it.dataUnit),
    sms: clean(it.sms),
    orientTraffic: clean(it.orientTraffic),
    orientTrafficUnit: clean(it.orientTrafficUnit),
    iptv: clean(it.iptv),
    broadBand: clean(it.brandwidth),
    equityCoupon: clean(it.rights),
    serviceContent: stripHtml(it.otherContent),
    useScope: area,
    validPeriod: clean(it.validPeriod),
    onlinePeriod: clean(it.duration),
    saleChnl: clean(it.channel),
    unsubscribe: clean(it.unsubscribe),
    startDate: /^\d{8}$/.test(clean(it.onlineDay)) ? clean(it.onlineDay) : '',
    endDate: /^\d{8}$/.test(clean(it.offineDay)) ? clean(it.offineDay) : '',
    contractDuty: clean(it.responsibility),
    otherDesc: clean(it.others)
  };
}

(async () => {
  fs.mkdirSync(path.join(RAW, 'lists'), { recursive: true });
  fs.mkdirSync(path.join(RAW, 'details'), { recursive: true });
  try { fs.unlinkSync(path.join(RAW, 'DONE')); } catch (e) { /* 无旧标记 */ }

  // 类目表（firstLevel=业务类型 type2，secondLevel=客户类型 type1）
  const levels = Object.keys(TYPE_LABELS).map((k) => ({
    firstLevel: k, firstLevelName: TYPE_LABELS[k],
    secondLevels: Object.keys(CUST_LABELS).map((c) => ({ secondLevel: c, secondLevelName: CUST_LABELS[c] }))
  }));
  fs.writeFileSync(path.join(RAW, 'levels.json'), JSON.stringify(levels, null, 1), 'utf8');
  fs.writeFileSync(path.join(RAW, 'provinces_cities.json'), JSON.stringify(PROVINCES.map((p) => ({
    provCode: p.code, provName: p.name, cities: [{ cityCode: '0', cityName: '全省' }]
  })), null, 1), 'utf8');

  // 载入已有详情分片（增量）
  const shards = {};
  for (const f of fs.readdirSync(path.join(RAW, 'details'))) {
    if (!f.endsWith('.json')) continue;
    try { shards[f.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(RAW, 'details', f), 'utf8')); } catch (e) { /* ignore */ }
  }
  const saveShards = () => {
    for (const k of Object.keys(shards)) {
      const tmp = path.join(RAW, 'details', k + '.json.tmp');
      fs.writeFileSync(tmp, JSON.stringify(shards[k]), 'utf8');
      fs.renameSync(tmp, path.join(RAW, 'details', k + '.json'));
    }
  };

  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:' + PORT, defaultViewport: { width: 1400, height: 1000 } });
  const page = await browser.newPage();
  const cdp = await page.createCDPSession();
  await cdp.send('Security.setIgnoreCertificateErrors', { ignore: true });
  await page.goto(URL0, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 8000));

  // 在页面上下文注入执行器
  await page.evaluate(() => {
    let req = null;
    window.webpackChunkcmcc_app.push([['__crawl_api__'], {}, function (r) { req = r; }]);
    const api = req(0x60b2);
    window.__zfCall = (name, arg) => new Promise((resolve) => {
      const t = setTimeout(() => resolve({ __timeout: true }), 40000);
      try {
        Promise.resolve(api[name](arg)).then((r) => { clearTimeout(t); resolve(r); })
          .catch((e) => { clearTimeout(t); resolve({ __error: String(e && e.message || e).slice(0, 300), __status: e && e.response && e.response.status }); });
      } catch (e) { clearTimeout(t); resolve({ __throw: String(e).slice(0, 300) }); }
    });
  });
  const call = async (name, arg, tries = 3) => {
    for (let i = 0; i < tries; i++) {
      const r = await page.evaluate((n, a) => window.__zfCall(n, a), name, arg);
      if (r && (r.ok || r.retCode === '000000')) return r;
      if (i === 2) return r;
      await new Promise((res) => setTimeout(res, 1200 * (i + 1)));
    }
    return null;
  };

  const targets = ONLY ? PROVINCES.filter((p) => ONLY.split(',').includes(p.code)) : PROVINCES;
  const t0 = Date.now();
  let totalItems = 0;
  for (const prov of targets) {
    const fN = path.join(RAW, 'lists', prov.code + '_N.json');
    const fL = path.join(RAW, 'lists', prov.code + '_0.json');
    if (fs.existsSync(fN) && fs.existsSync(fL)) {
      try {
        if (JSON.parse(fs.readFileSync(fN, 'utf8')).done && JSON.parse(fs.readFileSync(fL, 'utf8')).done) { console.log('[skip]', prov.code, prov.name); continue; }
      } catch (e) { /* recrawl */ }
    }
    const dB = await call('dB', { province: prov.code, isPublic: '1' });
    const combos = (dB && dB.rspBody) || [];
    if (!combos.length) { console.log('[fail dB]', prov.code, JSON.stringify(dB).slice(0, 200)); continue; }
    const listN = [], listL = [];
    const provDetails = {};
    let provCount = 0, combosOk = 0;
    for (const c of combos) {
      const items = [];
      const seen = new Set();
      let pageNo = 1, pages = 1, ok = false, total = 0;
      while (pageNo <= pages) {
        const payload = { cellNum: '99999999999', province: prov.code, isPublic: '1', linkScn: '1', page: pageNo, limit: LIMIT, tariffAttr: c.tariffAttr, type1: c.type1, type2: c.type2 };
        const r = await call('$n', payload);
        const rb = r && r.rspBody;
        if (!rb || !Array.isArray(rb.beans)) { console.log('[fail $n]', prov.code, c, pageNo, JSON.stringify(r).slice(0, 180)); break; }
        ok = true;
        total = (rb.page && rb.page.total) || 0;
        pages = (rb.page && rb.page.pages) || 1;
        for (const bean of rb.beans) {
          for (const it of [].concat(bean.nonModuleList || [], bean.moduleList || [])) {
            const id = clean(it.id || it.seqno || it.reportNo);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            items.push({ id, name: clean(it.name || it.tariffName) });
            if (!provDetails[id]) {
              provDetails[id] = toDetail(it, c);
              const k = shardOf(id);
              (shards[k] = shards[k] || {})[id] = provDetails[id];
            }
          }
        }
        pageNo += 1;
        if (pages > 200) break; // 防御
      }
      if (!ok) continue;
      combosOk += 1;
      const row = {
        attr: c.tariffAttr === '1' ? '1' : '2',
        firstLevel: String(c.type2), firstLevelName: TYPE_LABELS[String(c.type2)] || String(c.type2),
        secondLevel: String(c.type1), secondLevelName: CUST_LABELS[String(c.type1)] || String(c.type1),
        code: '0000', msg: 'ok', total, list: items
      };
      (c.tariffAttr === '1' ? listN : listL).push(row);
      provCount += items.length;
    }
    const mk = (scope, cityCode, cityName, rows) => ({
      provCode: prov.code, provName: prov.name, scope, cityCode, cityName,
      ok: combosOk === combos.length && rows.length > 0, done: combosOk === combos.length, fetchedAt: new Date().toISOString().slice(0, 19).replace('T', ' '), rows
    });
    fs.writeFileSync(fN, JSON.stringify(mk('nation', '0', '全省', listN)), 'utf8');
    fs.writeFileSync(fL, JSON.stringify(mk('local', '0', '全省', listL)), 'utf8');
    saveShards();
    totalItems += provCount;
    console.log('[prov]', prov.code, prov.name, 'combos', combosOk + '/' + combos.length, 'items', provCount, 'total', totalItems, 'elapsed', Math.round((Date.now() - t0) / 1000) + 's');
  }
  saveShards();
  // 完整度校验：31 省都有完成标记才写入 DONE（供 CI 判断是否发布本次数据）
  let okProv = 0;
  for (const pv of PROVINCES) {
    try {
      const a = JSON.parse(fs.readFileSync(path.join(RAW, 'lists', pv.code + '_N.json'), 'utf8'));
      const b = JSON.parse(fs.readFileSync(path.join(RAW, 'lists', pv.code + '_0.json'), 'utf8'));
      if (a.done && b.done) okProv += 1;
    } catch (e) { /* ignore */ }
  }
  console.log('provinces ok', okProv, '/', PROVINCES.length);
  if (okProv >= PROVINCES.length) fs.writeFileSync(path.join(RAW, 'DONE'), new Date().toISOString(), 'utf8');
  else { console.error('INCOMPLETE'); process.exitCode = 2; }
  console.log('DONE items', totalItems, 'details', Object.values(shards).reduce((n, s) => n + Object.keys(s).length, 0), 'elapsed', Math.round((Date.now() - t0) / 1000) + 's');
  await page.close();
  browser.disconnect();
})().catch((e) => { console.error('FATAL', String(e && e.stack || e).slice(0, 600)); process.exit(1); });
