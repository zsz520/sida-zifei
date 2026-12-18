#!/usr/bin/env node
/*
 * 中国广电资费公示抓取（https://m.10099.com.cn/costNotice/）
 * 直接调用站点接口 /contact-web/api：复刻前端的请求签名（Access=md5(排序参数串)）、
 * 请求体 RSA 分段加密（encrypt=1 的接口）与响应体 RSA 私钥解密。
 *
 * 产物 raw_gb（标准 raw 结构，供 scripts/build_data.py 使用）：
 *   levels.json / provinces_cities.json / lists/*.json / details/*.json / stopped.json / DONE
 * 官方 stateFlag：1=在售，0/2=已停售 → 在售进入 lists，停售写入 stopped.json 由构建脚本归档。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

const BASE = 'https://m.10099.com.cn/contact-web/api';
const PUB_PEM = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4QJmWsYFtBbd/yoySbBAy7pBbfrgHr2SGSOGoBukd65
IUqQ9uWhvzCN9r0nWESIXWW6FR2A5adHUFFeETucXGjU61BZxbLLf0ARL4F1NkkFMUF/D3GMY401+6TK8jVMxy
4vLb6EKzlyZaI8jKBJ9jh0HMli6U7JHydsXstGRUnyx8Mu11bJ3+ZMUcKe51Zi+85Ez756EdZhGTXSY7pUAvh8/0Fea
6mtsOs9OLMHbGMKAOE0alN1QdfqE3QMKgB58MVwlPY7uljelSocjNxCIS58CLvu1iWFrLvsCp8t3DavyA1OD/PPcXRrN
LYZgzG5304/LAqfurOpU35AaB5tOnwIDAQAB
-----END PUBLIC KEY-----`;
const PRIV_PEM = `-----BEGIN PRIVATE KEY-----
MIICdgIBADANBgkqhkiG9w0BAQEFAASCAmAwggJcAgEAAoGBAJQ9p9nOvf9XVQUxN6vn/Ee7mmqWxQEjjSQuPI107
aRJtVkpXG5Fka55viw1/g/3U3fHSH+Azi0My4Dl1GCmqZV42W6lD63EPCl6geI58pnmvyhU/dKbO4VImKuA+MTOVQ
ZLLVtSZPZkSIK7czFrOnQHOxqVm4ojAfNXbhtSa2LhAgMBAAECgYA9kMWvLa+25jxHJcOrP3OFDyL4dZln+a3aguFfFl
rDymDooMbkfTwdrC4RCnNzihI+QqOXYJVAHHpAFDN52H3BE4I8vGK9G2CosWgmF6AIIOXIeP2gOcm1J/XP1iQb2m0X7A
ZsvAyZ3M1N+o03nIUxpH42fnPA46Uz0+L2pZ7xaQJBAOrmpkCMzQ85neZEf0nJ54MjOljvPe/Fqer72dI+HKwBImaCE
t9R+Nm3Gg/a25RdB8tiIFr+1RUKFpMVR2FUZGsCQQChjlRNt5dXvy6dNGsV37/xcgsT+9Vd2LNDeZGrOxR/7DgUxAf/j
8PfQ2kpJdSqhQcqL3FVn12lJunxfHN5GQjjAkAkYVCCUsw3fW7tCNLF9NU8RCp3N6ZaCj0EvbjAjQoXwZ04TxDpMWLfJ
TKOHhE/6yCX6Tylmy4ZMhTI9tS1SEK9AkBFdFob+1TOPXv9y75J7iKn236VvcuyB+qxlH8inUin4lcN3mUN4rGzt1hrfz
8ZfA1jfnf79oKc8Mjcr8M5CaE/AkEAtk4zN5BSWBdKWjR61SgbXfhmCrAnm/HBaeEE+M8ty2IVyRR0HbrgMZBblflr8M
fSP5RTJGeB/q0gVMiXn10L6w==
-----END PRIVATE KEY-----`;

const CHANNEL = 'cd_20220914_514144';
const CHANNEL_AREA = 'cd_20220516_503441';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 请求签名与加解密 ---------- */
function isPlainObject(v) { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function isScalar(v) { return !isPlainObject(v) && !Array.isArray(v) && v !== null && v !== undefined && v !== ''; }
function queryStr(t, nested) {
  if (!isPlainObject(t)) return '';
  const out = [];
  for (const k of Object.keys(t).sort()) {
    const r = t[k];
    if (isPlainObject(r) && !nested) out.push(k + '=' + queryStr(r, true));
    else if (isScalar(r)) out.push(k + '=' + r);
  }
  return out.join('&');
}
function rsaEncryptLong(plain) {
  const max = 256 - 12;
  let hex = '';
  for (let i = 0; i < plain.length; i += max) {
    const buf = crypto.publicEncrypt({ key: PUB_PEM, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(plain.slice(i, i + max), 'utf8'));
    hex += buf.toString('hex');
  }
  return Buffer.from(hex, 'hex').toString('base64');
}
function rsaDecryptLong(b64) {
  const buf = Buffer.from(b64, 'base64');
  let out = '';
  for (let i = 0; i < buf.length; i += 128) {
    out += crypto.privateDecrypt({ key: PRIV_PEM, padding: crypto.constants.RSA_PKCS1_PADDING }, buf.subarray(i, i + 128)).toString('utf8');
  }
  return out;
}
function rawPost(pathname, data, encrypt) {
  const body = Object.assign({}, data || {});
  body.timestamp = Date.now();
  const access = crypto.createHash('md5').update(queryStr(body)).digest('hex');
  const payload = encrypt
    ? JSON.stringify({ data: rsaEncryptLong(encodeURIComponent(JSON.stringify(body))) })
    : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = https.request(BASE + pathname, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=utf-8',
        'Access': access,
        'Content-Length': Buffer.byteLength(payload),
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
        'Origin': 'https://m.10099.com.cn',
        'Referer': 'https://m.10099.com.cn/costNotice/',
      },
      timeout: 30000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let j;
        try { j = JSON.parse(raw); } catch (e) { return reject(new Error('bad json HTTP ' + res.statusCode + ': ' + raw.slice(0, 160))); }
        let d = j.data;
        if (d && typeof d === 'object' && Object.keys(d).length === 1 && typeof d.data === 'string') {
          try {
            const dec = rsaDecryptLong(d.data);
            d = dec ? JSON.parse(decodeURIComponent(dec)) : [];
          } catch (e) { return reject(new Error('decrypt fail: ' + e.message)); }
        }
        if (j.ok === false || (j.status && j.status !== '000000')) return reject(new Error(j.message || 'api error ' + j.status));
        resolve(d);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}
async function post(pathname, data, encrypt) {
  let err;
  for (let i = 0; i < 3; i++) {
    try { return await rawPost(pathname, data, !!encrypt); } catch (e) { err = e; await sleep(800 * (i + 1)); }
  }
  throw err;
}
async function listTariffs(area) {
  return post('/goods/queryTariffAllByCond', {
    channelId: CHANNEL, type1: 'GZ', type2: '', type3: '', productName: '', stateFlag: '',
    minPrice: '', maxPrice: '', applicableArea: area, productLikeCond: '',
  }, false);
}

/* ---------- 字段归一化 ---------- */
function normDate(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (/^\d{13}$/.test(s)) {
    const d = new Date(Number(s) + 8 * 3600 * 1000);
    return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  let m = s.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return '';
  const y = m[1], mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return y + String(mo).padStart(2, '0') + String(d).padStart(2, '0');
}
function fmtPrice(cents) {
  if (cents === null || cents === undefined || cents === '') return '';
  const n = Number(cents);
  if (!isFinite(n)) return '';
  const yuan = n / 100;
  return Number.isInteger(yuan) ? String(yuan) : String(parseFloat(yuan.toFixed(2)));
}
function normUnit(u) {
  let t = String(u == null ? '' : u).trim();
  if (!t) return '';
  t = t.replace(/_YEARS$/i, '年').replace(/_MONTHS$/i, '个月');
  if (t === 'ONCE' || t === '一次性') t = '次';
  t = t.replace(/^\/+/, '');
  if (/^元/.test(t)) {
    t = t.replace(/^元\/?/, '元/');
    if (t === '元/') t = '元';
  } else {
    t = '元/' + t;
  }
  return t;
}
function stripRegionSuffix(name) {
  return String(name || '').replace(/(壮族自治区|回族自治区|维吾尔自治区|自治区|省|市)$/, '');
}
function nstr(v) { return v === null || v === undefined ? '' : String(v); }

/* ---------- 主流程 ---------- */
async function main() {
  const argv = process.argv.slice(2);
  let RAW = 'raw_gb';
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--raw' && argv[i + 1]) RAW = argv[i + 1];
  RAW = path.resolve(RAW);
  fs.mkdirSync(path.join(RAW, 'lists'), { recursive: true });
  fs.mkdirSync(path.join(RAW, 'details'), { recursive: true });
  try { fs.unlinkSync(path.join(RAW, 'DONE')); } catch (e) { /* 无旧标记 */ }

  const areasRes = await post('/busi/qryAreaList', { channelId: CHANNEL_AREA }, false);
  const allAreas = (areasRes && areasRes.regionalList) || [];
  if (allAreas.length < 30) throw new Error('area list too small: ' + allAreas.length);

  // 分类树（大类 = type2，小类 = type3）
  const cond = await post('/goods/queryTariffCondition', { channelId: CHANNEL, applicableArea: 'ZZZZ' }, false);
  const gzNode = (cond || []).find((x) => x.typeCode === 'GZ') || (cond || [])[0];
  const type2List = (gzNode && gzNode.childTariffTypes) || [];
  const levels = [];
  const flName = {}; const slName = {}; const slByFl = {};
  for (const t2 of type2List) {
    if (!t2.childTariffTypes || !t2.childTariffTypes.length) continue;
    flName[t2.typeCode] = t2.typeName;
    const subs = [];
    for (const t3 of t2.childTariffTypes) {
      slName[t3.typeCode] = t3.typeName;
      subs.push({ secondLevel: t3.typeCode, secondLevelName: t3.typeName });
    }
    slByFl[t2.typeCode] = subs;
    levels.push({ firstLevel: t2.typeCode, firstLevelName: t2.typeName, secondLevels: subs });
  }
  if (!levels.length) throw new Error('empty levels');

  // 省份（剔除广州/深圳两个市级条目，归属广东）
  const STD_ORDER = ['北京', '天津', '河北', '山西', '内蒙古', '辽宁', '吉林', '黑龙江', '上海', '江苏', '浙江', '安徽', '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '广西', '海南', '重庆', '四川', '贵州', '云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆'];
  const cityAreas = ['GZ00', 'SZ00'];
  const provAreas = allAreas.filter((a) => !cityAreas.includes(a.areaCode));
  const provNameOf = {};
  provAreas.forEach((a) => { provNameOf[a.areaCode] = stripRegionSuffix(a.areaByname); });
  provAreas.sort((a, b) => {
    const ia = STD_ORDER.indexOf(provNameOf[a.areaCode]); const ib = STD_ORDER.indexOf(provNameOf[b.areaCode]);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const GD = provAreas.find((a) => provNameOf[a.areaCode] === '广东') || provAreas.find((a) => a.areaCode === 'GD00');
  if (!GD) throw new Error('no GD00 province');
  const provinces = provAreas.map((a) => {
    const pc = a.areaCode;
    const cities = pc === GD.areaCode
      ? [{ cityCode: pc, cityName: '全省' }, { cityCode: 'GZ00', cityName: '广州' }, { cityCode: 'SZ00', cityName: '深圳' }]
      : [{ cityCode: '0', cityName: '全省' }];
    return { provCode: pc, provName: provNameOf[pc], cities };
  });
  const provIndex = {}; provinces.forEach((p, i) => { provIndex[p.provCode] = i; });

  // 拉取全国 + 各区域全量（停售也拉，用于归档）
  const byArea = {};
  byArea.ZZZZ = await listTariffs('ZZZZ');
  await sleep(60);
  for (const a of allAreas) {
    if (a.areaCode === 'ZZZZ') continue;
    byArea[a.areaCode] = await listTariffs(a.areaCode);
    console.log('fetched', a.areaCode, provNameOf[a.areaCode] || a.areaByname, (byArea[a.areaCode] || []).length);
    await sleep(60);
  }

  // 详情 & 归档源
  const details = {};
  const stopped = [];
  const today = (() => { const d = new Date(Date.now() + 8 * 3600 * 1000); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`; })();
  const allMask = (1 << provinces.length) - 1;
  function makeDetail(r) {
    const fl = r.type2 || ''; const sl = r.parentTypeCode || '';
    const codeType = [flName[fl] || fl, slName[sl] || ''].filter(Boolean).join(' › ');
    const desc = [];
    if (r.regionTraffic !== null && r.regionTraffic !== undefined && Number(r.regionTraffic) !== 0) desc.push('区域流量：' + r.regionTraffic + (r.regionTrafficUnit || ''));
    if (r.duration && r.duration !== '无') desc.push('时长：' + r.duration);
    if (r.mutexRule && r.mutexRule !== '无') desc.push('互斥规则：' + r.mutexRule);
    if (r.expirationRule && r.expirationRule !== '无') desc.push('到期规则：' + r.expirationRule);
    if (r.otherExplain && r.otherExplain !== '无') desc.push('其他说明：' + r.otherExplain);
    if (r.operatExplain) desc.push('运营说明：' + r.operatExplain);
    if (r.remark) desc.push('备注：' + r.remark);
    return {
      reportNo: nstr(r.filingNumber), name: nstr(r.productName), codeType,
      feesStandard: fmtPrice(r.productPrice), feeUnit: normUnit(r.productPriceUnit),
      otherFees: r.familyNetwork && r.familyNetwork !== '无' ? nstr(r.familyNetwork) : '',
      extraFees: nstr(r.tariffAttr), minute: nstr(r.domesticCall),
      commonData: nstr(r.domesticTraffic), dataUnit: nstr(r.domesticTrafficUnit), sms: nstr(r.sms),
      orientTraffic: nstr(r.orientTraffic), orientTrafficUnit: nstr(r.orientTrafficUnit),
      iptv: nstr(r.iptv), broadBand: nstr(r.bandwidth), equityCoupon: nstr(r.rights),
      serviceContent: nstr(r.otherContent), useScope: nstr(r.applicablePeople), validPeriod: nstr(r.validPeriod),
      onlinePeriod: nstr(r.onlineRequirements), saleChnl: nstr(r.saleChannel), unsubscribe: nstr(r.unsubscribeMethod),
      startDate: normDate(r.onlineDay), endDate: normDate(r.offlineDay),
      contractDuty: nstr(r.responsibility), otherDesc: desc.join('\n'),
    };
  }
  function areaMask(areaCode) {
    if (areaCode === 'ZZZZ') return allMask;
    if (cityAreas.includes(areaCode)) return 1 << provIndex[GD.areaCode];
    return 1 << provIndex[areaCode];
  }
  function areaProvCode(areaCode) {
    if (cityAreas.includes(areaCode)) return GD.areaCode;
    return areaCode;
  }
  function groupRows(rows) {
    const map = new Map();
    for (const r of rows) {
      details[r.id] = makeDetail(r);
      const fl = r.type2 || ''; const sl = r.parentTypeCode || '';
      const key = fl + '|' + sl;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({ id: r.id, name: r.productName || '' });
    }
    const out = [];
    for (const lv of levels) {
      for (const s of lv.secondLevels) {
        const list = map.get(lv.firstLevel + '|' + s.secondLevel);
        if (list && list.length) {
          out.push({ attr: '2', firstLevel: lv.firstLevel, firstLevelName: lv.firstLevelName,
            secondLevel: s.secondLevel, secondLevelName: s.secondLevelName, code: '0000', msg: 'ok', list });
        }
      }
    }
    return out;
  }
  function collectStopped(rows, areaCode) {
    const mask = areaMask(areaCode);
    for (const r of rows) {
      if (r.stateFlag === '1') continue;
      const d = details[r.id] || (details[r.id] = makeDetail(r));
      const fl = r.type2 || ''; const sl = r.parentTypeCode || '';
      const up = String(r.updateDate || '').slice(0, 10).replace(/-/g, '');
      // 官方下线日期可能是长期或未来排期（2099/5026 等），仅采用不晚于当天的合理日期，否则回退到更新日期
      const endOk = /^\d{8}$/.test(d.endDate) && d.endDate >= '20000101' && d.endDate <= today;
      const upOk = /^\d{8}$/.test(up) && up >= '20000101' && up <= today;
      const goneAt = endOk ? d.endDate : (upOk ? up : today);
      stopped.push([r.id, d.name, d.feesStandard, d.feeUnit, d.startDate, mask, fl + '|' + sl, today, goneAt]);
    }
  }

  // 全国（ZZZZ）：在售进 lists/{prov}_N.json（每省一份，全国资费对 31 省可见）；停售进 stopped
  const zzzzAll = byArea.ZZZZ || [];
  collectStopped(zzzzAll, 'ZZZZ');
  const nationRows = groupRows(zzzzAll.filter((r) => r.stateFlag === '1'));
  for (const p of provinces) {
    fs.writeFileSync(path.join(RAW, 'lists', p.provCode + '_N.json'), JSON.stringify({
      provCode: p.provCode, provName: p.provName, scope: 'nation', cityCode: '0', cityName: '全省',
      ok: true, fetchedAt: new Date().toISOString(), rows: nationRows,
    }), 'utf8');
  }

  // 本省资费：省级 + 广东的广州/深圳（省级资费在两市同样可用）
  let entries = 0;
  for (const p of provinces) {
    const pc = p.provCode;
    const provAll = byArea[pc] || [];
    collectStopped(provAll, pc);
    const provOn = provAll.filter((r) => r.stateFlag === '1');
    if (pc !== GD.areaCode) {
      const rows = groupRows(provOn);
      entries += provOn.length;
      fs.writeFileSync(path.join(RAW, 'lists', pc + '_0.json'), JSON.stringify({
        provCode: pc, provName: p.provName, scope: 'local', cityCode: '0', cityName: '全省',
        ok: true, fetchedAt: new Date().toISOString(), rows,
      }), 'utf8');
      continue;
    }
    // 广东：GD00 全省 / GZ00 广州 / SZ00 深圳（省级资费在两市同样可用）
    const extraMap = { GZ00: byArea.GZ00 || [], SZ00: byArea.SZ00 || [] };
    for (const city of p.cities) {
      let rowsAll = provOn;
      const extraAll = extraMap[city.cityCode];
      if (extraAll) {
        collectStopped(extraAll, city.cityCode);
        rowsAll = provOn.concat(extraAll.filter((r) => r.stateFlag === '1'));
      }
      const rows = groupRows(rowsAll);
      entries += rowsAll.length;
      fs.writeFileSync(path.join(RAW, 'lists', pc + '_' + city.cityCode + '.json'), JSON.stringify({
        provCode: pc, provName: p.provName, scope: 'local', cityCode: city.cityCode, cityName: city.cityName,
        ok: true, fetchedAt: new Date().toISOString(), rows,
      }), 'utf8');
    }
  }

  // 写 levels / provinces
  fs.writeFileSync(path.join(RAW, 'levels.json'), JSON.stringify(levels, null, 1), 'utf8');
  fs.writeFileSync(path.join(RAW, 'provinces_cities.json'), JSON.stringify(provinces, null, 1), 'utf8');

  // 详情分片（32 位 id 取前 2 位）
  const shards = {};
  for (const id of Object.keys(details)) {
    const sh = id.length === 32 ? id.slice(0, 2) : id.slice(-2);
    (shards[sh] = shards[sh] || {})[id] = details[id];
  }
  for (const sh of Object.keys(shards)) {
    fs.writeFileSync(path.join(RAW, 'details', sh + '.json'), JSON.stringify(shards[sh]), 'utf8');
  }
  // 停售归档（按 id 去重，保留首次出现；官方下线日期）
  const seen = new Set(); const stopRows = [];
  for (const r of stopped) { if (seen.has(r[0])) continue; seen.add(r[0]); stopRows.push(r); }
  fs.writeFileSync(path.join(RAW, 'stopped.json'), JSON.stringify({ updatedAt: today, rows: stopRows }), 'utf8');

  fs.writeFileSync(path.join(RAW, 'DONE'), JSON.stringify({
    doneAt: new Date().toISOString(), provinces: provinces.length, levels: levels.length,
    detailItems: Object.keys(details).length, stopped: stopRows.length, entries,
  }), 'utf8');
  console.log('DONE raw_gb:', 'provinces', provinces.length, 'levels', levels.length, 'detail', Object.keys(details).length, 'stopped', stopRows.length, 'shards', Object.keys(shards).length);
}
main().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
