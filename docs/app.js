/* 中国联通资费专区 · 数据浏览器
 * 数据来自 data/ 目录下由 scripts/build_data.py 生成的静态 JSON。
 */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const nfmt = (n) => Number(n || 0).toLocaleString('zh-CN');

  /* 详情字段顺序：与 scripts/build_data.py 中 FIELDS 保持一致 */
  const DFIELDS = [
    ['reportNo', '方案编号'], ['name', '资费名称'], ['codeType', '类型'], ['feesStandard', '资费标准'],
    ['feeUnit', '计费单位'], ['otherFees', '其他费用'], ['extraFees', '超出资费'], ['minute', '语音(分钟)'],
    ['commonData', '通用流量'], ['dataUnit', '流量单位'], ['sms', '短信(条)'], ['orientTraffic', '定向流量'],
    ['orientTrafficUnit', '定向流量单位'], ['iptv', 'IPTV'], ['broadBand', '宽带'], ['equityCoupon', '权益券'],
    ['serviceContent', '服务内容'], ['useScope', '使用范围'], ['validPeriod', '有效期'], ['onlinePeriod', '在网期限'],
    ['saleChnl', '销售渠道'], ['unsubscribe', '退订方式'], ['startDate', '上线日期'], ['endDate', '下线日期'],
    ['contractDuty', '违约责任'], ['otherDesc', '其他说明']
  ];

  const S = {
    meta: null,
    provByCode: {},
    provIndex: {},           // provCode -> bit index
    flName: {},
    slName: {},
    catFull: {},             // "fl|sl" -> "套餐 › 移网"
    cutoff: {},              // {7,30,90: 'YYYYMMDD'}
    today: '',
    dataDate: '',
    tab: 'recent',
    // 缓存数据
    recentItems: null,
    freeItems: null,
    allItems: null,
    nationRows: null,
    provRows: {},            // provCode -> Promise<rows>
    detailShards: {},        // "ab" -> Promise<object>
    // 列表分页状态
    recentState: { list: [], shown: 0, days: 7, q: '', prov: '', fl: '', sort: 'start', freeOnly: false },
    freeState: { list: [], shown: 0, q: '', prov: '', fl: '', sort: 'start', newOnly: false },
    regionState: { prov: '011', city: '', scope: 'local', fl: '', sl: '', price: '', q: '', newOnly: false, sort: 'start', list: [], shown: 0 },
    catState: { list: [], shown: 0, q: '', prov: '', fl: '', price: '', newOnly: false, sort: 'start' },
    PAGE: 40
  };

  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
    return r.json();
  }

  /* ---------- 工具 ---------- */
  function feeNum(s) {
    if (s == null) return null;
    const t = String(s).trim();
    if (!t) return null;
    const m = t.match(/-?\d+(?:\.\d+)?/);
    if (!m) return null;
    const n = Number(m[0]);
    return Number.isFinite(n) ? n : null;
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtDate(s) {
    if (!s) return '';
    const t = String(s).trim();
    if (/^\d{8}$/.test(t)) return t.slice(0, 4) + '-' + t.slice(4, 6) + '-' + t.slice(6, 8);
    return t;
  }
  function minusDays(dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() - days);
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
  }
  function maskHas(mask, idx) {
    return Math.floor(Number(mask || 0) / Math.pow(2, idx)) % 2 === 1;
  }
  function provNamesOfMask(mask) {
    const names = [];
    S.meta.provinces.forEach((p, i) => { if (maskHas(mask, i)) names.push(p.n); });
    return names;
  }
  function isNewStart(start) {
    return !!start && start >= S.cutoff[90];
  }
  function isHot(start) {
    return !!start && start >= S.cutoff[30];
  }
  function isSoon(start) {
    return !!start && S.dataDate && start > S.today;
  }
  function priceInRange(num, range) {
    if (!range) return true;
    if (num == null) return false;
    if (range === 'zero') return num === 0;
    if (range === '0-20') return num >= 0 && num <= 20;
    if (range === '20-50') return num > 20 && num <= 50;
    if (range === '50-99') return num > 50 && num <= 99;
    if (range === '99+') return num > 99;
    return true;
  }
  function parseCats(cats) {
    if (!cats) return [];
    return String(cats).split(';').filter(Boolean).map((c) => {
      const [fl, sl] = c.split('|');
      return { fl, sl };
    });
  }
  function viewFromAggRow(r) {
    const cats = parseCats(r[6]);
    const num = feeNum(r[2]);
    return { id: r[0], name: r[1], fee: r[2], unit: r[3], start: r[4], mask: r[5], cats, num, kind: 'agg' };
  }
  function viewFromNationRow(r) {
    const num = feeNum(r[2]);
    return { id: r[0], name: r[1], fee: r[2], unit: r[3], start: r[4], fl: r[5], sl: r[6], mask: r[7], cats: [{ fl: r[5], sl: r[6] }], num, kind: 'nation' };
  }
  function viewFromLocalRow(r) {
    const num = feeNum(r[2]);
    return { id: r[0], name: r[1], fee: r[2], unit: r[3], start: r[4], fl: r[5], sl: r[6], cities: r[7] ? r[7].split(',') : [], cats: [{ fl: r[5], sl: r[6] }], num, kind: 'local' };
  }

  /* ---------- 徽标 ---------- */
  function badgesFor(v) {
    const frag = document.createDocumentFragment();
    if (isNewStart(v.start)) {
      const b = el('span', 'badge new' + (isHot(v.start) ? ' hot' : ''), '最新上线');
      b.title = '上线日期 ' + fmtDate(v.start);
      frag.appendChild(b);
    }
    if (isSoon(v.start)) {
      const b = el('span', 'badge soon', '即将生效');
      b.title = '生效日期 ' + fmtDate(v.start);
      frag.appendChild(b);
    }
    if (v.num === 0) frag.appendChild(el('span', 'badge zero', '0元'));
    return frag;
  }
  function scopeBadge(kind) {
    return el('span', 'badge ' + (kind === 'nation' ? 'scope-n' : 'scope-l'), kind === 'nation' ? '全国资费' : '本省资费');
  }
  function catText(v) {
    if (v.kind !== 'agg') return S.catFull[v.fl + '|' + v.sl] || '';
    if (!v.cats || !v.cats.length) return '';
    const first = v.cats[0];
    let t = S.catFull[first.fl + '|' + first.sl] || '';
    if (v.cats.length > 1) t += ' 等' + v.cats.length + '类';
    return t;
  }

  /* ---------- 卡片 ---------- */
  function buildCard(v, opts = {}) {
    const card = el('article', 'card' + (isNewStart(v.start) ? ' card-new' : ''));
    card.tabIndex = 0;
    const main = el('div', 'card-main');
    const title = el('div', 'card-title');
    title.appendChild(el('span', 'card-name', v.name || '(未命名资费)'));
    title.appendChild(badgesFor(v));
    if (opts.showScope) title.appendChild(scopeBadge(v.kind));
    main.appendChild(title);

    const sub = el('div', 'card-sub');
    const cat = catText(v);
    if (cat) { sub.appendChild(el('span', null, cat)); sub.appendChild(el('span', 'sep', '·')); }
    sub.appendChild(el('span', null, '资费标准 '));
    const feeTxt = v.fee ? String(v.fee) + (v.unit || '') : '见详情';
    sub.appendChild(el('b', null, feeTxt));
    if (v.start) {
      sub.appendChild(el('span', 'sep', '·'));
      sub.appendChild(el('span', null, '上线 ' + fmtDate(v.start)));
    }
    if (opts.showProvs) {
      const names = provNamesOfMask(v.mask);
      if (names.length) {
        sub.appendChild(el('span', 'sep', '·'));
        const txt = names.length > 4 ? names.slice(0, 4).join('、') + ' 等' + names.length + '省' : names.join('、');
        sub.appendChild(el('span', null, txt));
      }
    }
    if (v.kind === 'local' && v.cities && v.cities.length) {
      sub.appendChild(el('span', 'sep', '·'));
      sub.appendChild(el('span', null, '适用 ' + v.cities.length + ' 个地市'));
    }
    main.appendChild(sub);
    card.appendChild(main);

    const fee = el('div', 'card-fee' + (v.num === 0 ? ' free' : ''));
    if (v.fee !== '' && v.fee != null) {
      fee.appendChild(document.createTextNode(String(v.fee)));
      const unit = (v.unit || '').trim();
      if (unit) fee.appendChild(el('small', v.num === 0 ? 'free' : '', unit));
    } else {
      fee.textContent = '面议';
      fee.style.color = 'var(--ink-3)';
      fee.style.fontSize = '13px';
    }
    card.appendChild(fee);

    const open = () => openDetail(v);
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    return card;
  }

  function buildEmpty(text) {
    const d = el('div', 'empty');
    d.appendChild(el('b', null, '∅'));
    d.appendChild(document.createTextNode(text || '没有符合条件的资费'));
    return d;
  }

  /* ---------- 结果信息行 ---------- */
  function setInfo(infoEl, matched, total, extra) {
    infoEl.textContent = '';
    const s1 = el('span', null, '筛选结果 ');
    const b = el('b', null, nfmt(matched));
    const s2 = el('span', null, ' 条');
    infoEl.appendChild(s1); infoEl.appendChild(b); infoEl.appendChild(s2);
    if (total != null && total !== matched) {
      infoEl.appendChild(el('span', 'pill', '当前范围共 ' + nfmt(total) + ' 条'));
    }
    if (extra) extra.forEach((t) => infoEl.appendChild(el('span', 'pill', t)));
  }

  /* ---------- 通用分页列表渲染 ---------- */
  function renderPaged(listEl, infoEl, moreEl, items, state, buildFn, opts = {}) {
    state.list = items;
    state.shown = 0;
    listEl.textContent = '';
    moreEl.hidden = true;
    if (!items.length) {
      listEl.appendChild(buildEmpty(opts.emptyText));
      return;
    }
    appendPage(listEl, infoEl, moreEl, state, buildFn, opts);
  }
  function appendPage(listEl, infoEl, moreEl, state, buildFn, opts = {}) {
    const frag = document.createDocumentFragment();
    const next = state.list.slice(state.shown, state.shown + S.PAGE);
    for (const v of next) frag.appendChild(buildFn(v, opts));
    listEl.appendChild(frag);
    state.shown += next.length;
    const rest = state.list.length - state.shown;
    moreEl.hidden = rest <= 0;
    moreEl.textContent = '加载更多（还有 ' + nfmt(rest) + ' 条）';
  }
  function sortItems(items, sort) {
    const arr = items.slice();
    const byStart = (a, b) => String(b.start || '').localeCompare(String(a.start || ''));
    if (sort === 'start') {
      arr.sort((a, b) => byStart(a, b) || String(a.name).localeCompare(String(b.name), 'zh'));
    } else if (sort === 'priceAsc') {
      arr.sort((a, b) => (a.num == null ? Infinity : a.num) - (b.num == null ? Infinity : b.num) || byStart(a, b));
    } else if (sort === 'priceDesc') {
      arr.sort((a, b) => (b.num == null ? -Infinity : b.num) - (a.num == null ? -Infinity : a.num) || byStart(a, b));
    } else if (sort === 'name') {
      arr.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
    }
    return arr;
  }
  function matchQuery(v, q) {
    if (!q) return true;
    const s = q.toLowerCase();
    return String(v.name || '').toLowerCase().includes(s) || String(v.id || '').toLowerCase().includes(s);
  }
  function hasFl(v, fl) {
    return !fl || (v.cats || []).some((c) => c.fl === fl);
  }

  /* =====================================================================
   * 数据加载
   * ===================================================================== */
  async function loadRecent() {
    if (!S.recentItems) {
      const d = await getJSON('data/recent.json');
      S.recentItems = d.rows.map(viewFromAggRow);
    }
    return S.recentItems;
  }
  async function loadFree() {
    if (!S.freeItems) {
      const d = await getJSON('data/free.json');
      S.freeItems = d.rows.map(viewFromAggRow);
    }
    return S.freeItems;
  }
  async function loadCatalog() {
    if (S.allItems) return S.allItems;
    const d = await getJSON('data/catalog.json');
    S.allItems = d.rows.map(viewFromAggRow);
    return S.allItems;
  }
  async function loadNation() {
    if (!S.nationRows) {
      const d = await getJSON('data/nation.json');
      S.nationRows = d.rows.map(viewFromNationRow);
    }
    return S.nationRows;
  }
  async function loadProv(code) {
    if (!S.provRows[code]) {
      S.provRows[code] = getJSON('data/p/' + code + '.json').then((d) => d.rows.map(viewFromLocalRow));
    }
    return S.provRows[code];
  }

  /* =====================================================================
   * 头部 & 统计
   * ===================================================================== */
  function renderHeader() {
    const m = S.meta;
    const tm = $('#topMeta');
    tm.textContent = '';
    const l1 = el('div');
    l1.appendChild(document.createTextNode('数据更新：'));
    l1.appendChild(el('b', null, m.generatedAt));
    const l2 = el('div');
    l2.appendChild(document.createTextNode('统计口径：'));
    l2.appendChild(el('b', null, '原始条目 ' + nfmt(m.stats.entries)));
    tm.appendChild(l1); tm.appendChild(l2);

    $('#footMeta').textContent = '数据更新于 ' + m.generatedAt + ' · 覆盖 ' + m.stats.provinces + ' 省 / ' + m.stats.cities + ' 地市 · 去重资费条目 ' + nfmt(m.stats.items) + ' 条';
    document.title = '中国联通资费专区 · 全国资费数据归档（' + m.dataDate + '）';

    const st = m.stats;
    const cards = [
      { num: nfmt(st.items), lbl: '去重资费条目', cls: '' },
      { num: nfmt(st.zero), lbl: '0 元资费', cls: 'green' },
      { num: nfmt(st.new), lbl: '近 90 天最新上线', cls: 'red' },
      { num: st.provinces + ' / ' + st.cities, lbl: '省 / 地市覆盖', cls: '' },
      { num: nfmt(st.nationItems), lbl: '全国资费条目', cls: '' },
      { num: nfmt(st.localItems), lbl: '本省资费条目', cls: '' }
    ];
    const wrap = $('#stats');
    wrap.textContent = '';
    cards.forEach((c) => {
      const d = el('div', 'stat ' + c.cls);
      d.appendChild(el('div', 'num', c.num));
      d.appendChild(el('div', 'lbl', c.lbl));
      wrap.appendChild(d);
    });
  }

  function populateSelects() {
    const m = S.meta;
    const provOpts = m.provinces.map((p) => [p.c, p.n]);
    ['#recent-prov', '#free-prov', '#cat-prov'].forEach((sel) => {
      const s = $(sel);
      provOpts.forEach(([code, name]) => {
        const o = document.createElement('option');
        o.value = code; o.textContent = name;
        s.appendChild(o);
      });
    });
    ['#recent-fl', '#free-fl', '#cat-fl'].forEach((sel) => {
      const s = $(sel);
      m.levels.forEach((lv) => {
        const o = document.createElement('option');
        o.value = lv.c; o.textContent = lv.n;
        s.appendChild(o);
      });
    });
  }

  /* =====================================================================
   * Tab: 最新上线
   * ===================================================================== */
  async function renderRecent() {
    const st = S.recentState;
    const items = await loadRecent();
    const cutoff = S.cutoff[st.days];
    let arr = items.filter((v) => {
      if (v.start && v.start < cutoff) return false;
      if (st.freeOnly && v.num !== 0) return false;
      if (st.prov && !maskHas(v.mask, S.provIndex[st.prov])) return false;
      if (!hasFl(v, st.fl)) return false;
      if (!matchQuery(v, st.q)) return false;
      return true;
    });
    arr = sortItems(arr, st.sort);
    const baseTotal = items.filter((v) => v.start && v.start >= S.cutoff[st.days]).length;
    renderPaged($('#recent-list'), $('#recent-info'), $('#recent-more'), arr, st,
      (v) => buildCard(v, { showProvs: true }), { emptyText: '该时间范围内暂无符合条件的资费' });
    setInfo($('#recent-info'), arr.length, baseTotal, ['时间范围：近 ' + st.days + ' 天', '基准日 ' + S.dataDate]);
  }

  /* =====================================================================
   * Tab: 0元资费
   * ===================================================================== */
  async function renderFree() {
    const st = S.freeState;
    const items = await loadFree();
    let arr = items.filter((v) => {
      if (st.newOnly && !isNewStart(v.start)) return false;
      if (st.prov && !maskHas(v.mask, S.provIndex[st.prov])) return false;
      if (!hasFl(v, st.fl)) return false;
      if (!matchQuery(v, st.q)) return false;
      return true;
    });
    arr = sortItems(arr, st.sort);
    renderPaged($('#free-list'), $('#free-info'), $('#free-more'), arr, st,
      (v) => buildCard(v, { showProvs: true }), { emptyText: '没有符合条件的 0 元资费' });
    const newCnt = arr.filter((v) => isNewStart(v.start)).length;
    setInfo($('#free-info'), arr.length, items.length, ['其中最新上线 ' + nfmt(newCnt) + ' 条']);
  }

  /* =====================================================================
   * Tab: 按地区浏览
   * ===================================================================== */
  function regionProvChips() {
    const wrap = $('#region-prov');
    wrap.textContent = '';
    S.meta.provinces.forEach((p) => {
      const b = el('button', 'prov-chip' + (p.c === S.regionState.prov ? ' active' : ''), p.n);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (S.regionState.prov === p.c) return;
        S.regionState.prov = p.c;
        S.regionState.city = p.cities[0][0];
        $$('.prov-chip', wrap).forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        fillRegionCities();
        renderRegion();
      });
      wrap.appendChild(b);
    });
  }
  function fillRegionCities() {
    const p = S.provByCode[S.regionState.prov];
    const sel = $('#region-city');
    sel.textContent = '';
    p.cities.forEach(([code, name]) => {
      const o = document.createElement('option');
      o.value = code; o.textContent = name;
      sel.appendChild(o);
    });
    if (!S.regionState.city) S.regionState.city = p.cities[0][0];
    sel.value = S.regionState.city;
  }
  function buildRegionFlSelect() {
    const sel = $('#region-fl');
    sel.textContent = '';
    S.meta.levels.forEach((lv) => {
      const o = document.createElement('option');
      o.value = lv.c; o.textContent = lv.n;
      sel.appendChild(o);
    });
    if (!S.regionState.fl) S.regionState.fl = S.meta.levels[0].c;
    sel.value = S.regionState.fl;
  }
  function buildRegionSlChips() {
    const wrap = $('#region-sl');
    wrap.textContent = '';
    const lv = S.meta.levels.find((x) => x.c === S.regionState.fl);
    if (!lv) return;
    // 全部小类
    const btnAll = el('button', 'chip' + (S.regionState.sl === '' ? ' active' : ''), '全部小类');
    btnAll.type = 'button';
    btnAll.addEventListener('click', () => {
      S.regionState.sl = '';
      $$('.chip', wrap).forEach((x) => x.classList.remove('active'));
      btnAll.classList.add('active');
      renderRegion();
    });
    wrap.appendChild(btnAll);
    lv.subs.forEach((s) => {
      const b = el('button', 'chip' + (s.c === S.regionState.sl ? ' active' : ''), s.n);
      b.type = 'button';
      b.addEventListener('click', () => {
        S.regionState.sl = s.c;
        $$('.chip', wrap).forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        renderRegion();
      });
      wrap.appendChild(b);
    });
  }

  async function renderRegion() {
    const st = S.regionState;
    const p = S.provByCode[st.prov];
    let rows;
    if (st.scope === 'nation') {
      const all = await loadNation();
      const bit = S.provIndex[st.prov];
      rows = all.filter((v) => maskHas(v.mask, bit));
    } else {
      rows = await loadProv(st.prov);
    }
    let arr = rows.filter((v) => {
      if (st.fl && v.fl !== st.fl) return false;
      if (st.sl && v.sl !== st.sl) return false;
      if (st.scope === 'local' && st.city && v.cities.indexOf(st.city) === -1) return false;
      if (!priceInRange(v.num, st.price)) return false;
      if (st.newOnly && !isNewStart(v.start)) return false;
      if (st.q && !matchQuery(v, st.q)) return false;
      return true;
    });
    arr = sortItems(arr, st.sort);
    const scopeName = st.scope === 'nation' ? '全国资费' : '本省资费';
    renderPaged($('#region-list'), $('#region-info'), $('#region-more'), arr, st,
      (v) => buildCard(v, { showScope: true }), { emptyText: '该目录下暂无符合条件的资费' });
    const cityName = st.scope === 'local' ? (p.cities.find((c) => c[0] === st.city) || ['', ''])[1] : '';
    setInfo($('#region-info'), arr.length, rows.length,
      [p.n + (cityName ? ' · ' + cityName : '') + ' · ' + scopeName + (st.sl ? '' : ' · 全部小类')]);
  }

  /* =====================================================================
   * Tab: 全部目录（搜索）
   * ===================================================================== */
  async function ensureCatalog() {
    if (S.allItems) return S.allItems;
    $('#cat-info').textContent = '正在加载全量目录…';
    try {
      return await loadCatalog();
    } catch (e) {
      $('#cat-info').textContent = '目录加载失败：' + e.message;
      throw e;
    }
  }
  async function renderCatalog() {
    const st = S.catState;
    let items;
    try { items = await ensureCatalog(); } catch (e) { return; }
    let arr = items.filter((v) => {
      if (st.prov && !maskHas(v.mask, S.provIndex[st.prov])) return false;
      if (!hasFl(v, st.fl)) return false;
      if (!priceInRange(v.num, st.price)) return false;
      if (st.newOnly && !isNewStart(v.start)) return false;
      if (!matchQuery(v, st.q)) return false;
      return true;
    });
    arr = sortItems(arr, st.sort);
    renderPaged($('#cat-list'), $('#cat-info'), $('#cat-more'), arr, st,
      (v) => buildCard(v, { showProvs: true }), { emptyText: '没有匹配的资费' });
    setInfo($('#cat-info'), arr.length, items.length, ['全量目录 ' + nfmt(items.length) + ' 条']);
  }

  /* =====================================================================
   * 详情弹窗
   * ===================================================================== */
  async function loadShard(id) {
    const key = id.slice(0, 2);
    if (!S.detailShards[key]) {
      S.detailShards[key] = getJSON('data/d/' + key + '.json');
    }
    return S.detailShards[key];
  }
  let modalToken = 0;
  async function openDetail(v) {
    const token = ++modalToken;
    const modal = $('#modal');
    const tags = $('#modal-tags');
    const title = $('#modal-title');
    const sub = $('#modal-sub');
    const body = $('#modal-body');
    tags.textContent = ''; sub.textContent = ''; body.textContent = '';
    title.textContent = v.name || '';
    tags.appendChild(badgesFor(v));
    if (v.kind === 'nation' || v.kind === 'local') tags.appendChild(scopeBadge(v.kind));
    const c = catText(v);
    if (c) sub.appendChild(el('span', null, c));
    if (v.start) sub.appendChild(el('span', null, '上线日期 ' + fmtDate(v.start)));
    body.appendChild(el('div', 'detail-loading', '正在加载资费详情…'));
    modal.hidden = false;
    document.body.style.overflow = 'hidden';

    let detail = null;
    try {
      const shard = await loadShard(v.id);
      detail = shard[v.id] || null;
    } catch (e) {
      detail = null;
    }
    if (token !== modalToken) return;
    body.textContent = '';
    if (!detail) {
      body.appendChild(el('div', 'detail-loading', '未获取到该资费的详情数据（可能已下架）。'));
      return;
    }
    // detail 为按 DFIELDS 顺序排列的字符串数组
    const get = (k) => {
      const i = DFIELDS.findIndex((f) => f[0] === k);
      return i >= 0 ? String(detail[i] == null ? '' : detail[i]).trim() : '';
    };
    // 标题/徽标用详情里的权威字段刷新
    const name = get('name') || v.name || '';
    title.textContent = name;
    const feeRaw = get('feesStandard');
    const unitRaw = get('feeUnit');
    const num = feeNum(feeRaw);
    const card = el('div');

    // 概览信息
    const kvFeebox = el('div', 'kv hl' + (num === 0 ? ' free' : ''));
    kvFeebox.appendChild(el('div', 'k', '资费标准'));
    kvFeebox.appendChild(el('div', 'v', feeRaw ? feeRaw + (unitRaw || '') : '见详情'));
    card.appendChild(kvFeebox);

    const showFields = [
      ['extraFees', '超出资费'], ['otherFees', '其他费用'], ['minute', '语音(分钟)'],
      ['commonData', '通用流量'], ['sms', '短信(条)'], ['orientTraffic', '定向流量'],
      ['iptv', 'IPTV'], ['broadBand', '宽带'], ['equityCoupon', '权益券'],
      ['serviceContent', '服务内容'], ['useScope', '使用范围'], ['validPeriod', '有效期'],
      ['saleChnl', '销售渠道'], ['onlinePeriod', '在网期限'], ['unsubscribe', '退订方式'],
      ['contractDuty', '违约责任'], ['startDate', '上线日期'], ['endDate', '下线日期'], ['otherDesc', '其他说明']
    ];
    const mapInline = { commonData: 'dataUnit', orientTraffic: 'orientTrafficUnit', minute: '', sms: '' };
    const labelMap = {};
    DFIELDS.forEach(([k, lab]) => { labelMap[k] = lab; });
    showFields.forEach(([k, lab]) => {
      let val = get(k);
      if (!val) return;
      if (k === 'commonData') val = val + (get('dataUnit') || '');
      if (k === 'orientTraffic') val = val + (get('orientTrafficUnit') || '');
      if (k === 'startDate' || k === 'endDate') val = fmtDate(val);
      const row = el('div', 'kv');
      row.appendChild(el('div', 'k', lab));
      row.appendChild(el('div', 'v', val));
      card.appendChild(row);
    });
    body.appendChild(card);

    const extraInfo = el('div', 'modal-note');
    const bits = [];
    if (get('codeType')) bits.push('类型：' + get('codeType'));
    if (get('reportNo')) bits.push('方案编号：' + get('reportNo'));
    if (v.id) bits.push('数据 ID：' + v.id);
    if (v.kind === 'agg') {
      const names = provNamesOfMask(v.mask);
      if (names.length) bits.push('适用省份：' + names.join('、'));
    } else if (v.kind === 'nation') {
      const names = provNamesOfMask(v.mask);
      if (names.length) bits.push('上架省份（全国资费）：' + names.join('、'));
    } else if (v.kind === 'local') {
      const p = S.provByCode[S.regionState.prov];
      if (p) {
        const cname = {};
        p.cities.forEach(([c, n]) => { cname[c] = n; });
        const cs = (v.cities || []).map((c) => cname[c] || c);
        if (cs.length) bits.push('上架地市（' + p.n + '本省资费）：' + cs.join('、'));
      }
    }
    extraInfo.textContent = bits.join('　·　') + '　·　来源：中国联通资费专区，资费以官方办理页为准。';
    body.appendChild(extraInfo);
  }
  function closeModal() {
    modalToken++;
    const modal = $('#modal');
    if (modal.hidden) return;
    modal.hidden = true;
    document.body.style.overflow = '';
  }

  /* =====================================================================
   * Tab 切换 & 事件绑定
   * ===================================================================== */
  const RENDERERS = { recent: renderRecent, free: renderFree, region: renderRegion, search: renderCatalog };
  let renderSeq = 0;

  async function switchTab(tab) {
    if (S.tab === tab) return;
    S.tab = tab;
    $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $$('.panel').forEach((p) => { p.hidden = p.id !== 'panel-' + tab; });
    try { await RENDERERS[tab](); } catch (e) { console.error(e); }
  }

  function debounce(fn, ms) {
    let t = null;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  function bindEvents() {
    $$('.tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    /* ---- 最新上线 ---- */
    $('#recent-days').addEventListener('click', (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      S.recentState.days = Number(b.dataset.days);
      $$('.chip', $('#recent-days')).forEach((x) => x.classList.toggle('active', x === b));
      renderRecent();
    });
    $('#recent-q').addEventListener('input', debounce((e) => { S.recentState.q = e.target.value.trim(); renderRecent(); }, 180));
    $('#recent-prov').addEventListener('change', (e) => { S.recentState.prov = e.target.value; renderRecent(); });
    $('#recent-fl').addEventListener('change', (e) => { S.recentState.fl = e.target.value; renderRecent(); });
    $('#recent-sort').addEventListener('change', (e) => { S.recentState.sort = e.target.value; renderRecent(); });
    $('#recent-free').addEventListener('change', (e) => { S.recentState.freeOnly = e.target.checked; renderRecent(); });
    $('#recent-more').addEventListener('click', () => appendPage($('#recent-list'), $('#recent-info'), $('#recent-more'), S.recentState, (v) => buildCard(v, { showProvs: true })));

    /* ---- 0元资费 ---- */
    $('#free-q').addEventListener('input', debounce((e) => { S.freeState.q = e.target.value.trim(); renderFree(); }, 180));
    $('#free-prov').addEventListener('change', (e) => { S.freeState.prov = e.target.value; renderFree(); });
    $('#free-fl').addEventListener('change', (e) => { S.freeState.fl = e.target.value; renderFree(); });
    $('#free-sort').addEventListener('change', (e) => { S.freeState.sort = e.target.value; renderFree(); });
    $('#free-new').addEventListener('change', (e) => { S.freeState.newOnly = e.target.checked; renderFree(); });
    $('#free-more').addEventListener('click', () => appendPage($('#free-list'), $('#free-info'), $('#free-more'), S.freeState, (v) => buildCard(v, { showProvs: true })));

    /* ---- 按地区浏览 ---- */
    $('#region-city').addEventListener('change', (e) => { S.regionState.city = e.target.value; renderRegion(); });
    $('#region-scope').addEventListener('click', (e) => {
      const b = e.target.closest('.seg-btn'); if (!b) return;
      S.regionState.scope = b.dataset.scope;
      $$('.seg-btn', $('#region-scope')).forEach((x) => x.classList.toggle('active', x === b));
      renderRegion();
    });
    $('#region-fl').addEventListener('change', (e) => {
      S.regionState.fl = e.target.value;
      S.regionState.sl = '';
      buildRegionSlChips();
      renderRegion();
    });
    $('#region-sort').addEventListener('change', (e) => { S.regionState.sort = e.target.value; renderRegion(); });
    $('#region-price').addEventListener('change', (e) => { S.regionState.price = e.target.value; renderRegion(); });
    $('#region-q').addEventListener('input', debounce((e) => { S.regionState.q = e.target.value.trim(); renderRegion(); }, 180));
    $('#region-new').addEventListener('change', (e) => { S.regionState.newOnly = e.target.checked; renderRegion(); });
    $('#region-more').addEventListener('click', () => appendPage($('#region-list'), $('#region-info'), $('#region-more'), S.regionState, (v) => buildCard(v, { showScope: true })));

    /* ---- 全部目录 ---- */
    $('#cat-q').addEventListener('input', debounce((e) => { S.catState.q = e.target.value.trim(); renderCatalog(); }, 180));
    $('#cat-prov').addEventListener('change', (e) => { S.catState.prov = e.target.value; renderCatalog(); });
    $('#cat-fl').addEventListener('change', (e) => { S.catState.fl = e.target.value; renderCatalog(); });
    $('#cat-price').addEventListener('change', (e) => { S.catState.price = e.target.value; renderCatalog(); });
    $('#cat-new').addEventListener('change', (e) => { S.catState.newOnly = e.target.checked; renderCatalog(); });
    $('#cat-sort').addEventListener('change', (e) => { S.catState.sort = e.target.value; renderCatalog(); });
    $('#cat-more').addEventListener('click', () => appendPage($('#cat-list'), $('#cat-info'), $('#cat-more'), S.catState, (v) => buildCard(v, { showProvs: true })));

    /* ---- 弹窗 ---- */
    $('#modal').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  }

  /* =====================================================================
   * 启动
   * ===================================================================== */
  async function init() {
    let meta;
    try {
      meta = await getJSON('data/meta.json');
    } catch (e) {
      $('#stats').textContent = '数据加载失败：' + e.message;
      return;
    }
    S.meta = meta;
    S.dataDate = meta.dataDate;
    S.today = (() => {
      const d = new Date();
      return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
    })();
    [7, 30, 90].forEach((d) => { S.cutoff[d] = minusDays(meta.dataDate, d); });
    meta.provinces.forEach((p, i) => { S.provByCode[p.c] = p; S.provIndex[p.c] = i; });
    meta.levels.forEach((lv) => {
      S.flName[lv.c] = lv.n;
      lv.subs.forEach((s) => {
        S.slName[lv.c + '|' + s.c] = s.n;
        S.catFull[lv.c + '|' + s.c] = lv.n + ' › ' + s.n;
      });
    });

    renderHeader();
    populateSelects();
    bindEvents();

    // 地区浏览初始化
    try {
      const saved = localStorage.getItem('zf_prov');
      if (saved && S.provByCode[saved]) S.regionState.prov = saved;
    } catch (e) { /* ignore */ }
    S.regionState.city = S.provByCode[S.regionState.prov].cities[0][0];
    regionProvChips();
    fillRegionCities();
    buildRegionFlSelect();
    buildRegionSlChips();

    // 记住省份
    $('#region-prov').addEventListener('click', (e) => {
      const b = e.target.closest('.prov-chip');
      if (b) { try { localStorage.setItem('zf_prov', S.regionState.prov); } catch (err) {} }
    });
    $('#region-city').addEventListener('change', () => {
      try { localStorage.setItem('zf_prov', S.regionState.prov); } catch (err) {}
    });

    try { await renderRecent(); } catch (e) { console.error(e); }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
