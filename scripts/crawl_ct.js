// 中国电信资费专区（www.189.cn/tariffZone/）抓取：在页面上下文中 fetch（由页面自带的风控脚本自动处理请求）
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const RAW = path.resolve(process.argv[2] || process.env.CT_RAW || 'raw_ct');
fs.mkdirSync(path.join(RAW, 'prov'), { recursive: true });
fs.mkdirSync(path.join(RAW, 'cats'), { recursive: true });
try { fs.unlinkSync(path.join(RAW, 'DONE')); } catch (e) { /* 无旧标记 */ }

const PROVS = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctcc_provinces.json'), 'utf8')).filter((p, i, arr) => arr.findIndex((x) => x.provinceCode === p.provinceCode) === i);

(async () => {
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9444', defaultViewport: { width: 1400, height: 1000 } });
  const page = await browser.newPage();
  const cdp = await page.createCDPSession();
  await cdp.send('Security.setIgnoreCertificateErrors', { ignore: true });
  await page.goto('https://www.189.cn/tariffZone/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 9000));

  const get = async (url, tries = 3) => {
    for (let i = 0; i < tries; i++) {
      const r = await page.evaluate(async (u) => {
        try {
          const res = await fetch(u, { credentials: 'include' });
          const t = await res.text();
          return { status: res.status, text: t };
        } catch (e) { return { err: String(e).slice(0, 200) }; }
      }, url);
      if (r && r.status === 200 && r.text && r.text.trim().startsWith('{')) return r.text;
      await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
    }
    return null;
  };

  const t0 = Date.now();
  let done = 0, items = 0;
  for (const prov of PROVS) {
    const code = prov.provinceCode;
    const f = path.join(RAW, 'prov', code + '.json');
    const fc = path.join(RAW, 'cats', code + '.json');
    if (fs.existsSync(f) && fs.existsSync(fc)) { done++; continue; }
    const txt = await get('/bss/tariffZone/newTarifZone3Title.do?provCode=' + code);
    if (!txt) { console.log('[fail]', prov.name, code); continue; }
    let n = 0;
    try { n = (JSON.parse(txt).dataObject || []).length; } catch (e) { /* ignore */ }
    fs.writeFileSync(f, txt, 'utf8');
    const cats = await get('/bss/tariffZone/newTarifZone12List.do?provCode=' + code);
    if (cats) fs.writeFileSync(fc, cats, 'utf8');
    done++; items += n;
    console.log('[ct]', prov.name, code, 'items', n, 'progress', done + '/' + PROVS.length, 'elapsed', Math.round((Date.now() - t0) / 1000) + 's');
  }
  let okProv = 0;
  for (const pv of PROVS) { if (fs.existsSync(path.join(RAW, 'prov', pv.provinceCode + '.json'))) okProv += 1; }
  if (okProv >= PROVS.length) fs.writeFileSync(path.join(RAW, 'DONE'), new Date().toISOString(), 'utf8');
  else { console.error('INCOMPLETE'); process.exitCode = 2; }
  console.log('DONE provinces', done, 'items', items, 'elapsed', Math.round((Date.now() - t0) / 1000) + 's');
  await page.close();
  browser.disconnect();
})().catch((e) => { console.error('FATAL', String(e && e.stack || e).slice(0, 500)); process.exit(1); });
