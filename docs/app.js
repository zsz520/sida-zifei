/* 四大运营商资费汇总 · 数据浏览器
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
  const FIELD_INDEX = DFIELDS.reduce((m, [k], i) => { m[k] = i; return m; }, {});
  const FAV_KEY = 'zf_favs_v1';
  const DEFAULT_THEME = '#e60027';

  const freshRecent = () => ({ list: [], shown: 0, days: 7, q: '', prov: '', fl: '', sort: 'start', freeOnly: false });
  const freshFree = () => ({ list: [], shown: 0, q: '', prov: '', fl: '', sort: 'start', newOnly: false });
  const freshCat = () => ({ list: [], shown: 0, q: '', prov: '', fl: '', price: '', newOnly: false, sort: 'start' });
  const freshArchive = () => ({ list: [], shown: 0, q: '', prov: '', fl: '', sort: 'gone' });
  const freshFav = () => ({ list: [], shown: 0, q: '' });
  const freshRegion = () => ({ prov: '', city: '', scope: 'local', fl: '', sl: '', price: '', q: '', newOnly: false, sort: 'start', list: [], shown: 0 });

  const S = {
    operators: [],
    op: 'cu',
    gen: 0,                  // 运营商代际，切换运营商时自增，用于丢弃过期的异步结果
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
    favs: {},
    modalView: null,
    // 缓存数据
    recentItems: null,
    freeItems: null,
    allItems: null,
    archiveItems: null,
    nationRows: null,
    provRows: {},            // provCode -> Promise<rows>
    detailShards: {},        // "ab" -> Promise<object>
    // 列表分页状态
    recentState: freshRecent(),
    freeState: freshFree(),
    regionState: freshRegion(),
    catState: freshCat(),
    archiveState: freshArchive(),
    favState: freshFav(),
    PAGE: 40
  };

  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
    return r.json();
  }
  /* 当前运营商的数据目录前缀 */
  const D = () => 'data/' + S.op + '/';

  /* ---------- 工具 ---------- */
  function beijingToday() {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    return d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate());
  }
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
    return !!start && S.today && start > S.today;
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
    return { id: r[0], name: r[1], fee: r[2], unit: r[3], start: r[4], mask: r[5], cats, num, kind: 'agg', op: S.op };
  }
  function viewFromArchiveRow(r) {
    const cats = parseCats(r[6]);
    const num = feeNum(r[2]);
    return { id: r[0], name: r[1], fee: r[2], unit: r[3], start: r[4], mask: r[5], cats, num, kind: 'agg', op: S.op, archived: true, lastSeen: r[7], goneAt: r[8] };
  }
  function viewFromNationRow(r) {
    const num = feeNum(r[2]);
    return { id: r[0], name: r[1], fee: r[2], unit: r[3], start: r[4], fl: r[5], sl: r[6], mask: r[7], cats: [{ fl: r[5], sl: r[6] }], num, kind: 'nation', op: S.op };
  }
  function viewFromLocalRow(r) {
    const num = feeNum(r[2]);
    return { id: r[0], name: r[1], fee: r[2], unit: r[3], start: r[4], fl: r[5], sl: r[6], cities: r[7] ? r[7].split(',') : [], cats: [{ fl: r[5], sl: r[6] }], num, kind: 'local', op: S.op };
  }

  /* ---------- 收藏 ---------- */
  function loadFavs() {
    try {
      const d = JSON.parse(localStorage.getItem(FAV_KEY) || '{}');
      return d && typeof d === 'object' ? d : {};
    } catch (e) { return {}; }
  }
  function saveFavs() {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(S.favs)); } catch (e) { /* 隐私模式忽略 */ }
  }
  function isFav(id) { return Object.prototype.hasOwnProperty.call(S.favs, id); }
  function favSnapshot(v) {
    let mask = Number(v.mask || 0);
    if (v.kind === 'local') mask = Math.pow(2, S.provIndex[S.regionState.prov] || 0);
    return {
      n: v.name || '', f: v.fee == null ? '' : String(v.fee), u: v.unit || '', s: v.start || '', m: mask,
      c: (v.cats || []).map((c) => c.fl + '|' + c.sl).join(';'), o: v.op || S.op
    };
  }
  function favView(id, snap) {
    const cats = parseCats(snap.c);
    return { id, name: snap.n, fee: snap.f, unit: snap.u, start: snap.s, mask: snap.m, cats, num: feeNum(snap.f), kind: 'agg', op: snap.o || 'cu' };
  }
  function syncFavButtons() {
    $$('.fav-btn').forEach((b) => {
      const on = isFav(b.dataset.id);
      b.classList.toggle('on', on);
      b.textContent = on ? '★' : '☆';
      b.title = on ? '取消收藏' : '收藏';
    });
    syncModalFav();
  }
  function syncModalFav() {
    const btn = $('#modal-fav');
    if (!btn) return;
    const on = S.modalView ? isFav(S.modalView.id) : false;
    btn.classList.toggle('on', on);
    btn.textContent = on ? '★ 已收藏' : '☆ 收藏';
  }
  function favsOfCurrentOp() {
    return Object.keys(S.favs).filter((id) => (S.favs[id].o || 'cu') === S.op);
  }
  function updateFavCount() {
    const badge = $('#favCount');
    if (!badge) return;
    const n = favsOfCurrentOp().length;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.hidden = n === 0;
  }
  function toggleFav(v) {
    if (!v || !v.id) return;
    if (isFav(v.id)) delete S.favs[v.id];
    else S.favs[v.id] = favSnapshot(v);
    saveFavs();
    syncFavButtons();
    updateFavCount();
    if (S.tab === 'fav') renderFav();
  }

  /* ---------- 徽标 ---------- */
  function badgesFor(v) {
    const frag = document.createDocumentFragment();
    if (v.archived) {
      const b = el('span', 'badge gone', '已下架');
      b.title = '已下架' + (v.goneAt ? '（' + fmtDate(v.goneAt) + '）' : '');
      frag.appendChild(b);
    } else {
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
    const card = el('article', 'card' + (isNewStart(v.start) && !v.archived ? ' card-new' : '') + (v.archived ? ' card-archived' : ''));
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
    if (v.archived) {
      if (v.goneAt) {
        sub.appendChild(el('span', 'sep', '·'));
        sub.appendChild(el('span', null, '下架于 ' + fmtDate(v.goneAt)));
      }
      if (v.lastSeen) {
        sub.appendChild(el('span', 'sep', '·'));
        sub.appendChild(el('span', null, '最后可见 ' + fmtDate(v.lastSeen)));
      }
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
      const allProv = v.cities.length === 1 && v.cities[0] === '0';
      sub.appendChild(el('span', null, allProv ? '全省通用' : '适用 ' + v.cities.length + ' 个地市'));
    }
    main.appendChild(sub);
    card.appendChild(main);

    const fee = el('div', 'card-fee' + (v.num === 0 ? ' free' : ''));
    if (v.fee !== '' && v.fee != null) {
      fee.appendChild(document.createTextNode(String(v.fee)));
      const unit = (v.unit || '').trim();
      if (unit) fee.appendChild(el('small', v.num === 0 ? 'free' : '', unit));
    } else {
      fee.classList.add('tbd');
      fee.textContent = '面议';
    }
    card.appendChild(fee);

    const star = el('button', 'fav-btn' + (isFav(v.id) ? ' on' : ''), isFav(v.id) ? '★' : '☆');
    star.type = 'button';
    star.dataset.id = v.id;
    star.title = isFav(v.id) ? '取消收藏' : '收藏';
    star.setAttribute('aria-label', star.title);
    star.addEventListener('click', (e) => { e.stopPropagation(); toggleFav(v); });
    card.appendChild(star);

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
    infoEl.appendChild(el('span', null, '筛选结果 '));
    infoEl.appendChild(el('b', null, nfmt(matched)));
    infoEl.appendChild(el('span', null, ' 条'));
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
    const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'zh');
    if (sort === 'start') {
      arr.sort((a, b) => byStart(a, b) || byName(a, b));
    } else if (sort === 'gone') {
      arr.sort((a, b) => String(b.goneAt || '').localeCompare(String(a.goneAt || '')) || byStart(a, b) || byName(a, b));
    } else if (sort === 'priceAsc') {
      arr.sort((a, b) => (a.num == null ? Infinity : a.num) - (b.num == null ? Infinity : b.num) || byStart(a, b));
    } else if (sort === 'priceDesc') {
      arr.sort((a, b) => (b.num == null ? -Infinity : b.num) - (a.num == null ? -Infinity : a.num) || byStart(a, b));
    } else if (sort === 'name') {
      arr.sort(byName);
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

  /* ---------- CSV 导出 ---------- */
  function csvCell(s) {
    s = s == null ? '' : String(s);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportCSV(list, base) {
    if (!list || !list.length) { alert('当前筛选结果为空，没有可导出的内容'); return; }
    const head = ['名称', '资费标准', '计费单位', '上线日期', '大类', '小类', '适用省份', '状态', '下架日期', '最后可见', '数据ID'];
    const lines = [head.map(csvCell).join(',')];
    for (const v of list) {
      const cats = v.cats || [];
      const fls = Array.from(new Set(cats.map((c) => S.flName[c.fl] || '').filter(Boolean))).join(' / ');
      const sls = Array.from(new Set(cats.map((c) => S.slName[c.fl + '|' + c.sl] || '').filter(Boolean))).join(' / ');
      const provs = provNamesOfMask(v.mask).join('、');
      lines.push([
        v.name || '', v.fee == null ? '' : v.fee, v.unit || '', fmtDate(v.start), fls, sls, provs,
        v.archived ? '已下架归档' : '在售', v.archived ? fmtDate(v.goneAt) : '', v.archived ? fmtDate(v.lastSeen) : '', v.id
      ].map(csvCell).join(','));
    }
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const d = new Date();
    const stamp = '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
    const curOp = S.operators.find((o) => o.c === S.op);
    const prefix = curOp && curOp.short ? curOp.short + '_' : '';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = prefix + base + '_' + stamp + '.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  }

  /* =====================================================================
   * 数据加载
   * ===================================================================== */
  async function loadRecent() {
    if (S.recentItems) return S.recentItems;
    const op = S.op;
    const d = await getJSON('data/' + op + '/recent.json');
    const rows = d.rows.map(viewFromAggRow);
    if (op === S.op) S.recentItems = rows;
    return rows;
  }
  async function loadFree() {
    if (S.freeItems) return S.freeItems;
    const op = S.op;
    const d = await getJSON('data/' + op + '/free.json');
    const rows = d.rows.map(viewFromAggRow);
    if (op === S.op) S.freeItems = rows;
    return rows;
  }
  async function loadCatalog() {
    if (S.allItems) return S.allItems;
    const op = S.op;
    const d = await getJSON('data/' + op + '/catalog.json');
    const rows = d.rows.map(viewFromAggRow);
    if (op === S.op) S.allItems = rows;
    return rows;
  }
  async function loadArchive() {
    if (S.archiveItems) return S.archiveItems;
    const op = S.op;
    let rows = [];
    try {
      const d = await getJSON('data/' + op + '/archive.json');
      rows = (d.rows || []).map(viewFromArchiveRow);
    } catch (e) {
      rows = [];
    }
    if (op === S.op) S.archiveItems = rows;
    return rows;
  }
  async function loadNation() {
    if (S.nationRows) return S.nationRows;
    const op = S.op;
    const d = await getJSON('data/' + op + '/nation.json');
    const rows = d.rows.map(viewFromNationRow);
    if (op === S.op) S.nationRows = rows;
    return rows;
  }
  async function loadProv(code) {
    const op = S.op;
    const key = op + ':' + code;
    if (!S.provRows[key]) {
      S.provRows[key] = getJSON('data/' + op + '/p/' + code + '.json').then((d) => d.rows.map(viewFromLocalRow));
    }
    return S.provRows[key];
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

    $('#footMeta').textContent = '数据更新于 ' + m.generatedAt + ' · 覆盖 ' + m.stats.provinces + ' 省 / ' + m.stats.cities + ' 地市 · 在售资费 ' + nfmt(m.stats.items) + ' 条 · 已归档 ' + nfmt(m.stats.archived || 0) + ' 条';
    document.title = '四大运营商资费汇总 · 资费归档站（' + m.dataDate + '）';

    const st = m.stats;
    const cards = [
      { num: nfmt(st.items), lbl: '在售资费条目', cls: '' },
      { num: nfmt(st.zero), lbl: '0 元资费', cls: 'green' },
      { num: nfmt(st.new), lbl: '近 90 天最新上线', cls: 'red' },
      { num: st.provinces + ' / ' + st.cities, lbl: '省 / 地市覆盖', cls: '' },
      { num: nfmt(st.archived || 0), lbl: '已下架归档', cls: 'amber' },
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
    ['#recent-prov', '#free-prov', '#cat-prov', '#arch-prov'].forEach((sel) => {
      const s = $(sel);
      s.textContent = '';
      const first = document.createElement('option');
      first.value = ''; first.textContent = '全部省份';
      s.appendChild(first);
      provOpts.forEach(([code, name]) => {
        const o = document.createElement('option');
        o.value = code; o.textContent = name;
        s.appendChild(o);
      });
      s.value = '';
    });
    ['#recent-fl', '#free-fl', '#cat-fl', '#arch-fl'].forEach((sel) => {
      const s = $(sel);
      s.textContent = '';
      const first = document.createElement('option');
      first.value = ''; first.textContent = '全部大类';
      s.appendChild(first);
      m.levels.forEach((lv) => {
        const o = document.createElement('option');
        o.value = lv.c; o.textContent = lv.n;
        s.appendChild(o);
      });
      s.value = '';
    });
    ['#recent-sort', '#free-sort', '#cat-sort', '#arch-sort', '#region-sort'].forEach((sel) => {
      const s = $(sel);
      if (s) s.value = s.options[0] ? s.options[0].value : '';
    });
    ['#recent-q', '#free-q', '#cat-q', '#arch-q', '#region-q', '#fav-q'].forEach((sel) => {
      const s = $(sel); if (s) s.value = '';
    });
    ['#recent-free', '#free-new', '#cat-new', '#region-new'].forEach((sel) => {
      const s = $(sel); if (s) s.checked = false;
    });
    ['#region-price'].forEach((sel) => { const s = $(sel); if (s) s.value = ''; });
  }

  /* =====================================================================
   * Tab: 最新上线
   * ===================================================================== */
  async function renderRecent() {
    const gen = S.gen;
    const st = S.recentState;
    const items = await loadRecent();
    if (gen !== S.gen) return;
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
    const gen = S.gen;
    const st = S.freeState;
    const items = await loadFree();
    if (gen !== S.gen) return;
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
        try { localStorage.setItem('zf_prov', S.regionState.prov); } catch (err) { /* ignore */ }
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
    const btnAll = el('button', 'chip' + (S.regionState.sl === '' ? ' active' : ''), '全部小类');
    btnAll.type = 'button';
    btnAll.addEventListener('click', () => {
      S.regionState.sl = '';
      $$('.chip', wrap).forEach((x) => x.classList.remove('active'));
      btnAll.classList.add('active');
      renderRegion();
    });
    wrap.appendChild(btnAll);
    // 只有一个叫「全部」的小类时不再重复渲染（如电信仅按大类划分）
    const subs = (lv.subs || []).filter((s) => !(lv.subs.length === 1 && (s.n === '全部' || s.n === '全部小类')));
    subs.forEach((s) => {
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
    const gen = S.gen;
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
    if (gen !== S.gen || st !== S.regionState) return;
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
    const gen = S.gen;
    if (gen === S.gen) $('#cat-info').textContent = '正在加载全量目录…';
    try {
      return await loadCatalog();
    } catch (e) {
      if (gen === S.gen) $('#cat-info').textContent = '目录加载失败：' + e.message;
      throw e;
    }
  }
  async function renderCatalog() {
    const gen = S.gen;
    const st = S.catState;
    let items;
    try { items = await ensureCatalog(); } catch (e) { return; }
    if (gen !== S.gen || st !== S.catState) return;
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
    setInfo($('#cat-info'), arr.length, items.length, ['全量在售目录 ' + nfmt(items.length) + ' 条']);
  }

  /* =====================================================================
   * Tab: 已下架归档
   * ===================================================================== */
  async function renderArchive() {
    const gen = S.gen;
    const st = S.archiveState;
    const items = await loadArchive();
    if (gen !== S.gen) return;
    let arr = items.filter((v) => {
      if (st.prov && !maskHas(v.mask, S.provIndex[st.prov])) return false;
      if (!hasFl(v, st.fl)) return false;
      if (!matchQuery(v, st.q)) return false;
      return true;
    });
    arr = sortItems(arr, st.sort);
    renderPaged($('#arch-list'), $('#arch-info'), $('#arch-more'), arr, st,
      (v) => buildCard(v, { showProvs: true }), { emptyText: '暂无已下架资费，资费下架后会保留在这里' });
    const goneToday = (S.meta.stats && S.meta.stats.goneToday) || 0;
    setInfo($('#arch-info'), arr.length, items.length, ['历史归档', '较上次更新新增 ' + nfmt(goneToday) + ' 条']);
  }

  /* =====================================================================
   * Tab: 我的收藏
   * ===================================================================== */
  async function renderFav() {
    const st = S.favState;
    const items = favsOfCurrentOp().map((id) => favView(id, S.favs[id]));
    let arr = items.filter((v) => matchQuery(v, st.q));
    arr = sortItems(arr, 'start');
    renderPaged($('#fav-list'), $('#fav-info'), $('#fav-more'), arr, st,
      (v) => buildCard(v, { showProvs: true }), { emptyText: '还没有收藏：点击任意卡片右侧的 ☆ 即可收藏，数据按运营商分别保存在本机浏览器' });
    setInfo($('#fav-info'), arr.length, items.length, ['保存在本机浏览器', '当前运营商收藏']);
  }

  /* =====================================================================
   * 详情弹窗
   * ===================================================================== */
  async function loadShard(v) {
    const op = v.op || S.op;
    // 与 scripts/build_data.py 的分片规则一致：32 位 id 取前 2 位，其余取后 2 位
    const sh = v.id.length === 32 ? v.id.slice(0, 2) : v.id.slice(-2);
    const key = op + ':' + sh;
    if (!S.detailShards[key]) {
      S.detailShards[key] = getJSON('data/' + op + '/d/' + sh + '.json');
    }
    return S.detailShards[key];
  }
  let modalToken = 0;
  async function openDetail(v) {
    const token = ++modalToken;
    S.modalView = v;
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
    if (v.archived && v.goneAt) sub.appendChild(el('span', null, '下架日期 ' + fmtDate(v.goneAt)));
    body.appendChild(el('div', 'detail-loading', '正在加载资费详情…'));
    syncModalFav();
    S.lastFocus = document.activeElement;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    const box = $('.modal-box', modal);
    if (box) { try { box.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }

    let detail = null;
    try {
      const shard = await loadShard(v);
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
    const get = (k) => {
      const i = FIELD_INDEX[k];
      return i == null ? '' : String(detail[i] == null ? '' : detail[i]).trim();
    };
    const name = get('name') || v.name || '';
    title.textContent = name;
    const feeRaw = get('feesStandard');
    const unitRaw = get('feeUnit');
    const num = feeNum(feeRaw);
    const card = el('div');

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
    if (v.archived) {
      bits.push('状态：已下架（下架于 ' + fmtDate(v.goneAt) + '，最后可见 ' + fmtDate(v.lastSeen) + '）');
    }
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
        p.cities.forEach(([cc, nn]) => { cname[cc] = nn; });
        const cs = (v.cities || []).map((cc) => cname[cc] || cc);
        if (cs.length) bits.push('上架地市（' + p.n + '本省资费）：' + cs.join('、'));
      }
    }
    extraInfo.textContent = bits.join('　·　') + '　·　资费政策以运营商官方渠道为准。';
    body.appendChild(extraInfo);
  }
  function closeModal() {
    modalToken++;
    S.modalView = null;
    const modal = $('#modal');
    if (modal.hidden) return;
    modal.hidden = true;
    document.body.style.overflow = '';
    if (S.lastFocus && typeof S.lastFocus.focus === 'function') {
      try { S.lastFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
    S.lastFocus = null;
  }

  /* =====================================================================
   * Tab 切换 & 事件绑定
   * ===================================================================== */
  const RENDERERS = {
    recent: renderRecent, free: renderFree, region: renderRegion,
    search: renderCatalog, archive: renderArchive, fav: renderFav
  };

  async function switchTab(tab) {
    if (S.tab === tab || !RENDERERS[tab]) return;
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
    $('#recent-export').addEventListener('click', () => exportCSV(S.recentState.list, '最新上线'));

    /* ---- 0元资费 ---- */
    $('#free-q').addEventListener('input', debounce((e) => { S.freeState.q = e.target.value.trim(); renderFree(); }, 180));
    $('#free-prov').addEventListener('change', (e) => { S.freeState.prov = e.target.value; renderFree(); });
    $('#free-fl').addEventListener('change', (e) => { S.freeState.fl = e.target.value; renderFree(); });
    $('#free-sort').addEventListener('change', (e) => { S.freeState.sort = e.target.value; renderFree(); });
    $('#free-new').addEventListener('change', (e) => { S.freeState.newOnly = e.target.checked; renderFree(); });
    $('#free-more').addEventListener('click', () => appendPage($('#free-list'), $('#free-info'), $('#free-more'), S.freeState, (v) => buildCard(v, { showProvs: true })));
    $('#free-export').addEventListener('click', () => exportCSV(S.freeState.list, '0元资费'));

    /* ---- 按地区浏览 ---- */
    $('#region-city').addEventListener('change', (e) => { S.regionState.city = e.target.value; renderRegion(); });
    $('#region-scope').addEventListener('click', (e) => {
      const b = e.target.closest('.seg-btn'); if (!b || b.hidden) return;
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
    $('#region-export').addEventListener('click', () => exportCSV(S.regionState.list, '地区资费'));

    /* ---- 全部目录 ---- */
    $('#cat-q').addEventListener('input', debounce((e) => { S.catState.q = e.target.value.trim(); renderCatalog(); }, 180));
    $('#cat-prov').addEventListener('change', (e) => { S.catState.prov = e.target.value; renderCatalog(); });
    $('#cat-fl').addEventListener('change', (e) => { S.catState.fl = e.target.value; renderCatalog(); });
    $('#cat-price').addEventListener('change', (e) => { S.catState.price = e.target.value; renderCatalog(); });
    $('#cat-new').addEventListener('change', (e) => { S.catState.newOnly = e.target.checked; renderCatalog(); });
    $('#cat-sort').addEventListener('change', (e) => { S.catState.sort = e.target.value; renderCatalog(); });
    $('#cat-more').addEventListener('click', () => appendPage($('#cat-list'), $('#cat-info'), $('#cat-more'), S.catState, (v) => buildCard(v, { showProvs: true })));
    $('#cat-export').addEventListener('click', () => exportCSV(S.catState.list, '全部目录'));

    /* ---- 已下架归档 ---- */
    $('#arch-q').addEventListener('input', debounce((e) => { S.archiveState.q = e.target.value.trim(); renderArchive(); }, 180));
    $('#arch-prov').addEventListener('change', (e) => { S.archiveState.prov = e.target.value; renderArchive(); });
    $('#arch-fl').addEventListener('change', (e) => { S.archiveState.fl = e.target.value; renderArchive(); });
    $('#arch-sort').addEventListener('change', (e) => { S.archiveState.sort = e.target.value; renderArchive(); });
    $('#arch-more').addEventListener('click', () => appendPage($('#arch-list'), $('#arch-info'), $('#arch-more'), S.archiveState, (v) => buildCard(v, { showProvs: true })));
    $('#arch-export').addEventListener('click', () => exportCSV(S.archiveState.list, '已下架归档'));

    /* ---- 我的收藏 ---- */
    $('#fav-q').addEventListener('input', debounce((e) => { S.favState.q = e.target.value.trim(); renderFav(); }, 180));
    $('#fav-more').addEventListener('click', () => appendPage($('#fav-list'), $('#fav-info'), $('#fav-more'), S.favState, (v) => buildCard(v, { showProvs: true })));
    $('#fav-export').addEventListener('click', () => exportCSV(S.favState.list, '我的收藏'));

    /* ---- 主题切换（本机记忆，默认跟随系统） ---- */
    const themeBtn = $('#themeToggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        try { localStorage.setItem('zf_theme', next); } catch (e) { /* ignore */ }
        const curOp = S.operators.find((o) => o.c === S.op);
        syncThemeColor(curOp && curOp.theme);
      });
    }

    /* ---- 回到顶部 ---- */
    const toTop = $('#toTop');
    if (toTop) {
      const syncToTop = () => {
        const y = window.scrollY || document.documentElement.scrollTop || 0;
        toTop.hidden = y < 560;
      };
      window.addEventListener('scroll', syncToTop, { passive: true });
      toTop.addEventListener('click', () => {
        try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
      });
      syncToTop();
    }

    /* ---- 弹窗 ---- */
    $('#modal').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
    $('#modal-fav').addEventListener('click', () => { if (S.modalView) toggleFav(S.modalView); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  }

  /* =====================================================================
   * 启动
   * ===================================================================== */
  /* =====================================================================
   * 运营商切换 & 启动
   * ===================================================================== */
  function syncThemeColor(brandHex) {
    const meta = $('#themeColor');
    if (!meta) return;
    const dark = document.documentElement.dataset.theme === 'dark';
    meta.setAttribute('content', dark ? '#0b0e14' : (brandHex || DEFAULT_THEME));
  }

  function resetOpCaches() {
    S.recentItems = null; S.freeItems = null; S.allItems = null; S.archiveItems = null;
    S.nationRows = null; S.provRows = {}; S.detailShards = {};
    S.recentState = freshRecent(); S.freeState = freshFree(); S.catState = freshCat();
    S.archiveState = freshArchive(); S.favState = freshFav(); S.regionState = freshRegion();
  }

  function buildOpSwitch() {
    const wrap = $('#opSwitch');
    wrap.textContent = '';
    S.operators.forEach((op) => {
      const b = el('button', 'op-btn' + (op.c === S.op ? ' active' : '') + (op.available ? '' : ' off'));
      b.type = 'button';
      b.dataset.op = op.c;
      const dot = el('i', 'op-dot');
      dot.style.background = op.theme || '#888';
      b.appendChild(dot);
      b.appendChild(el('span', null, op.n));
      if (!op.available) b.appendChild(el('em', null, '接入中'));
      b.addEventListener('click', () => { applyOperator(op.c); });
      wrap.appendChild(b);
    });
  }
  function updateOpSwitch() {
    $$('#opSwitch .op-btn').forEach((b) => b.classList.toggle('active', b.dataset.op === S.op));
  }

  function showSoon(op) {
    const sec = $('#panel-soon');
    sec.textContent = '';
    sec.hidden = false;
    $('#tabs').style.display = 'none';
    $$('.panel').forEach((p) => { if (p.id !== 'panel-soon') p.hidden = true; });
    $('#stats').hidden = true;
    const box = el('div', 'soon-box');
    const h = el('h2');
    const dot = el('i', 'soon-dot');
    dot.style.background = op.theme || '#888';
    h.appendChild(dot);
    h.appendChild(document.createTextNode((op.n || '') + ' 资费数据接入中'));
    box.appendChild(h);
    box.appendChild(el('p', null, '该运营商的资费数据正在整理接入，上线后会自动出现在这里。当前可以先查看已收录运营商的资费信息。'));
    const firstOp = S.operators.find((o) => o.available) || { c: 'cu', n: '中国联通' };
    const btn = el('button', 'btn-export', '查看' + (firstOp.n || '已收录运营商') + '资费');
    btn.type = 'button';
    btn.addEventListener('click', () => applyOperator(firstOp.c));
    box.appendChild(btn);
    sec.appendChild(box);
    $('#topMeta').textContent = '';
    $('#footMeta').textContent = '';
    document.title = '四大运营商资费汇总 · ' + (op.n || '') + '（接入中）';
  }
  function hideSoon() {
    $('#panel-soon').hidden = true;
    $('#tabs').style.display = '';
    $('#stats').hidden = false;
  }

  async function applyOperator(opCode, initial) {
    if (!initial && S.op === opCode && S.meta) return;
    S.op = opCode;
    const gen = ++S.gen;
    document.body.dataset.op = opCode;
    try { localStorage.setItem('zf_op', opCode); } catch (e) { /* ignore */ }
    const gop = S.operators.find((o) => o.c === opCode) || { c: opCode, n: opCode, available: false };
    syncThemeColor(gop.theme || DEFAULT_THEME);
    updateOpSwitch();
    if (!gop.available) {
      S.meta = null;
      showSoon(gop);
      return;
    }
    hideSoon();
    let meta;
    try {
      meta = await getJSON(D() + 'meta.json');
    } catch (e) {
      if (gen === S.gen) $('#stats').textContent = '数据加载失败：' + e.message;
      return;
    }
    if (gen !== S.gen) return;   // 加载期间用户又切换了运营商，丢弃本次结果
    S.meta = meta;
    S.dataDate = meta.dataDate;
    S.provByCode = {}; S.provIndex = {}; S.flName = {}; S.slName = {}; S.catFull = {};
    [7, 30, 90].forEach((d) => { S.cutoff[d] = minusDays(meta.dataDate, d); });
    meta.provinces.forEach((p, i) => { S.provByCode[p.c] = p; S.provIndex[p.c] = i; });
    meta.levels.forEach((lv) => {
      S.flName[lv.c] = lv.n;
      lv.subs.forEach((s) => {
        S.slName[lv.c + '|' + s.c] = s.n;
        S.catFull[lv.c + '|' + s.c] = lv.n + ' › ' + s.n;
      });
    });
    resetOpCaches();
    renderHeader();
    populateSelects();
    updateFavCount();
    // 无全国统一资费目录的运营商（如中国电信）：隐藏「全国资费」范围切换并回退到本省资费
    const hasNation = ((meta.stats && meta.stats.nationItems) || 0) > 0;
    const segBtns = $$('#region-scope .seg-btn');
    segBtns.forEach((x) => { x.hidden = x.dataset.scope === 'nation' && !hasNation; });
    if (!hasNation) {
      S.regionState.scope = 'local';
      segBtns.forEach((x) => x.classList.toggle('active', x.dataset.scope === 'local'));
    }

    try {
      const saved = localStorage.getItem('zf_prov');
      if (saved && S.provByCode[saved]) S.regionState.prov = saved;
    } catch (e) { /* ignore */ }
    if (!S.provByCode[S.regionState.prov]) S.regionState.prov = meta.provinces[0].c;
    S.regionState.city = S.provByCode[S.regionState.prov].cities[0][0];
    regionProvChips();
    fillRegionCities();
    buildRegionFlSelect();
    buildRegionSlChips();

    const tab = S.tab || 'recent';
    S.tab = '';
    await switchTab(tab);
  }

  async function init() {
    let gm;
    try {
      gm = await getJSON('data/meta.json');
    } catch (e) {
      $('#stats').textContent = '数据加载失败：' + e.message;
      return;
    }
    S.operators = gm.operators || [];
    const availOps = S.operators.filter((o) => o.available).map((o) => o.n);
    const pendingOps = S.operators.filter((o) => !o.available).map((o) => o.n);
    const footOps = $('#footOps');
    if (footOps && availOps.length) {
      footOps.textContent = '当前已收录 ' + availOps.join('、') + (pendingOps.length ? '，' + pendingOps.join('、') + ' 陆续接入' : '');
    }
    S.favs = loadFavs();
    S.today = beijingToday();
    bindEvents();
    updateFavCount();
    let savedOp = '';
    try { savedOp = localStorage.getItem('zf_op') || ''; } catch (e) { /* ignore */ }
    const firstAvail = (S.operators.find((o) => o.available) || S.operators[0] || { c: 'cu' }).c;
    const startOp = (savedOp && S.operators.some((o) => o.c === savedOp)) ? savedOp : firstAvail;
    buildOpSwitch();
    await applyOperator(startOp, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
