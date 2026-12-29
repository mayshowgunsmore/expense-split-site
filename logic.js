/* 分帳計算：不碰畫面，也不碰資料庫，方便寫自動測試。
   金額一律換成「群組主幣別的分」（整數）再算，最後每一筆加起來剛好等於總額，不會因為四捨五入多一塊少一塊。
   一筆帳（entry）：
     kind     'expense' 支出｜'income' 收入（退款、退押金）｜'transfer' 轉帳（還錢）
     amount   金額（這筆的幣別）
     currency 幣別（內建代碼如 USD，或群組的自訂幣別名稱）；rate＝1 單位這個幣別等於多少主幣別（同幣別是 1，只給人看）
     base     主幣別金額（外幣帳才有，自己填或用匯率算出來）；有 base 就以 base 為準，沒有才用 amount × rate（v1.0 的舊帳）
     bc       記這筆時的群組主幣別；跟現在的主幣別不同＝主幣別改過、這筆沒換算到，畫面會提醒
     payers   { 成員編號: 付了多少（這筆的幣別） }；收入是「誰收到」；轉帳是「誰付出」
     split    { mode: 'shares' 份數｜'exact' 金額｜'percent' 百分比, parts: { 成員編號: 數字 } }；轉帳是「誰收到」（exact）
   結餘（balance）：正數＝別人欠他，負數＝他欠別人。 */
(function (root) {
  'use strict';

  const CURRENCIES = [
    ['TWD', '新台幣'], ['JPY', '日圓'], ['KRW', '韓元'], ['USD', '美元'], ['EUR', '歐元'], ['GBP', '英鎊'],
    ['HKD', '港幣'], ['CNY', '人民幣'], ['MOP', '澳門幣'], ['SGD', '新加坡幣'], ['MYR', '馬來西亞令吉'], ['THB', '泰銖'],
    ['VND', '越南盾'], ['PHP', '菲律賓披索'], ['IDR', '印尼盾'], ['AUD', '澳幣'], ['NZD', '紐西蘭幣'], ['CAD', '加幣'],
    ['CHF', '瑞士法郎'], ['CZK', '捷克克朗'], ['HUF', '匈牙利福林'], ['PLN', '波蘭茲羅提'], ['SEK', '瑞典克朗'],
    ['NOK', '挪威克朗'], ['DKK', '丹麥克朗'], ['TRY', '土耳其里拉'], ['AED', '阿聯迪拉姆'], ['INR', '印度盧比']
  ];
  const CUR_NAME = Object.fromEntries(CURRENCIES);
  const KINDS = { expense: '支出', income: '收入', transfer: '轉帳' };
  const MODES = { shares: '份數', exact: '金額', percent: '百分比' };
  const DEFAULT_CATS = ['餐飲', '交通', '住宿', '門票娛樂', '購物', '生活雜支', '其他'];

  /* 輸入的金額：接受全形數字、千分位逗號、前後空白；看不懂回傳 NaN */
  function parseAmount(s) {
    if (typeof s === 'number') return s;
    if (s == null) return NaN;
    const t = String(s).replace(/[０-９．，－]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[,\s]/g, '');
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return NaN;
    return Number(t);
  }
  const num = v => { const n = parseAmount(v); return Number.isFinite(n) ? n : 0; };

  /* 依比重把 total（整數）分給每個人：先按比例取整數，剩下的零頭給小數部分最大的（一樣大就給排前面的） */
  function alloc(total, weights) {
    const w = weights.map(x => (Number.isFinite(x) && x > 0 ? x : 0));
    const sum = w.reduce((a, b) => a + b, 0);
    if (!sum) return w.map(() => 0);
    const sign = total < 0 ? -1 : 1, T = Math.abs(total);
    const raw = w.map(x => (T * x) / sum), out = raw.map(Math.floor);
    let left = T - out.reduce((a, b) => a + b, 0);
    const order = raw.map((x, i) => [x - Math.floor(x), i]).filter(([, i]) => w[i] > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length, left--) out[order[k][1]]++;
    return out.map(x => x * sign);
  }

  const hasBase = e => e.base != null && e.base !== '';
  const baseCents = e => hasBase(e) ? Math.round(num(e.base) * 100) : Math.round(num(e.amount) * (e.currency && e.rate ? num(e.rate) : 1) * 100);
  const keysOf = o => Object.keys(o || {}).filter(k => num(o[k]) > 0);

  /* 檢查一筆帳，回傳錯誤說明；沒問題回傳空字串 */
  function check(e, people) {
    if (!e || !KINDS[e.kind]) return '類別不對';
    const amt = parseAmount(e.amount);
    if (!(amt > 0)) return '金額要大於 0';
    if (amt > 1e10) return '金額太大';
    if (hasBase(e)) { if (!(num(e.base) > 0)) return '主幣別金額要大於 0'; }
    else if (e.currency && !(num(e.rate) > 0)) return '匯率要大於 0';
    const ok = id => !people || people.some(p => p.id === id);
    const payers = keysOf(e.payers);
    if (!payers.length) return e.kind === 'income' ? '要選誰收到錢' : '要選誰付錢';
    if (!payers.every(ok)) return '付款人不在成員名單裡';
    const paid = payers.reduce((s, k) => s + num(e.payers[k]), 0);
    if (Math.abs(paid - amt) > 0.005) return (e.kind === 'income' ? '收到的' : '付款') + '金額加起來要等於總額';
    const sp = e.split || {}, parts = keysOf(sp.parts);
    if (!parts.length) return e.kind === 'transfer' ? '要選誰收到錢' : '要選誰分攤';
    if (!parts.every(ok)) return '分攤的人不在成員名單裡';
    const sum = parts.reduce((s, k) => s + num(sp.parts[k]), 0);
    if (e.kind === 'transfer') {
      if (payers.length !== 1 || parts.length !== 1) return '轉帳是一個人給一個人';
      if (payers[0] === parts[0]) return '不能轉給自己';
      return '';
    }
    if (sp.mode === 'exact' && Math.abs(sum - amt) > 0.005) return '每個人的金額加起來要等於總額（差 ' + round2(amt - sum) + '）';
    if (sp.mode === 'percent' && Math.abs(sum - 100) > 0.005) return '百分比加起來要等於 100（現在 ' + round2(sum) + '）';
    if (!MODES[sp.mode]) return '分攤方式不對';
    return '';
  }
  const round2 = x => Math.round(x * 100) / 100;

  /* 一筆帳讓每個人的結餘變多少（主幣別的分）；轉帳也當成「付款人付、收款人用」 */
  function effect(e) {
    const total = baseCents(e), out = {};
    const add = (k, v) => { out[k] = (out[k] || 0) + v; };
    const pk = keysOf(e.payers), paid = alloc(total, pk.map(k => num(e.payers[k])));
    const sk = keysOf(e.split && e.split.parts), used = alloc(total, sk.map(k => num(e.split.parts[k])));
    const sgn = e.kind === 'income' ? -1 : 1;
    pk.forEach((k, i) => add(k, sgn * paid[i]));
    sk.forEach((k, i) => add(k, -sgn * used[i]));
    return out;
  }

  /* 全部結餘：{ 成員編號: 分 }，每個成員都有（沒參與就是 0） */
  function balances(entries, people) {
    const b = {};
    (people || []).forEach(p => { b[p.id] = 0; });
    for (const e of entries || []) {
      if (e.deleted || check(e)) continue;
      const ef = effect(e);
      for (const k in ef) b[k] = (b[k] || 0) + ef[k];
    }
    return b;
  }

  /* 結算建議：欠最多的先還給被欠最多的，轉帳次數最多是（有結餘的人數 − 1） */
  function settle(bal, order) {
    const idx = id => { const i = (order || []).indexOf(id); return i < 0 ? 1e9 : i; };
    const cred = [], debt = [];
    for (const k in bal) { if (bal[k] > 0) cred.push([k, bal[k]]); else if (bal[k] < 0) debt.push([k, -bal[k]]); }
    const by = (a, b) => b[1] - a[1] || idx(a[0]) - idx(b[0]);
    cred.sort(by); debt.sort(by);
    const out = [];
    let i = 0, j = 0;
    while (i < debt.length && j < cred.length) {
      const m = Math.min(debt[i][1], cred[j][1]);
      if (m > 0) out.push({ from: debt[i][0], to: cred[j][0], cents: m });
      debt[i][1] -= m; cred[j][1] -= m;
      if (!debt[i][1]) i++;
      if (!cred[j][1]) j++;
    }
    return out;
  }

  /* 下一筆建議誰付：結餘最低（欠最多）的人；大家都打平就不建議 */
  function nextPayer(bal, people) {
    let best = null;
    for (const p of people || []) {
      if (p.deleted) continue;
      const v = bal[p.id] || 0;
      if (best == null || v < best[1]) best = [p.id, v];
    }
    return best && best[1] < 0 ? best[0] : null;
  }

  /* 統計：每人付了多少、分攤多少（只算支出，收入另外算），每個分類花多少 */
  function stats(entries, people) {
    const per = {}, cat = {};
    (people || []).forEach(p => { per[p.id] = { paid: 0, used: 0, got: 0, back: 0 }; });
    let spend = 0, income = 0;
    for (const e of entries || []) {
      if (e.deleted || check(e) || e.kind === 'transfer') continue;
      const total = baseCents(e);
      const pk = keysOf(e.payers), paid = alloc(total, pk.map(k => num(e.payers[k])));
      const sk = keysOf(e.split.parts), used = alloc(total, sk.map(k => num(e.split.parts[k])));
      const row = k => per[k] || (per[k] = { paid: 0, used: 0, got: 0, back: 0 });
      if (e.kind === 'expense') {
        spend += total; cat[e.cat || ''] = (cat[e.cat || ''] || 0) + total;
        pk.forEach((k, i) => { row(k).paid += paid[i]; });
        sk.forEach((k, i) => { row(k).used += used[i]; });
      } else {
        income += total;
        pk.forEach((k, i) => { row(k).got += paid[i]; });
        sk.forEach((k, i) => { row(k).back += used[i]; });
      }
    }
    return { per, cat, spend, income };
  }

  /* 新增一筆時的預設分攤：每個成員用自己的預設份數 */
  function defaultParts(people) {
    const o = {};
    for (const p of people || []) if (!p.deleted) o[p.id] = num(p.share) > 0 ? num(p.share) : 1;
    return o;
  }

  /* 匯率和主幣別金額互算（匯率都是自己填，不上網抓）：匯率最多 6 位小數，主幣別金額到 2 位 */
  const round6 = x => Math.round(x * 1e6) / 1e6;
  const baseOf = (amount, rate) => { const a = num(amount), r = num(rate); return a > 0 && r > 0 ? round2(a * r) : null; };
  const rateOf = (amount, base) => { const a = num(amount), b = num(base); return a > 0 && b > 0 ? round6(b / a) : null; };

  /* 幣別清單：內建的加上群組的自訂幣別（自訂的代碼就是名稱）；extra 是清單外但要顯示的（例如已刪掉、舊帳還在用的） */
  const BUILTIN = new Set(CURRENCIES.map(c => c[0]));
  function curList(curs, extra) {
    const out = CURRENCIES.slice(), seen = new Set(BUILTIN);
    for (const c of [...(curs || []), ...(extra || [])]) if (c && !seen.has(c)) { seen.add(c); out.push([c, '自訂']); }
    return out;
  }
  const curLabel = c => CUR_NAME[c] || c;
  /* 自訂幣別名稱：1～10 個字，不能跟內建代碼或已有的重複；回傳錯誤說明，沒問題回傳空字串 */
  function curNameErr(name, curs) {
    const n = (name || '').trim();
    if (!n) return '要填名稱';
    if ([...n].length > 10) return '名稱最多 10 個字';
    if (n.startsWith('__')) return '名稱不能用 __ 開頭';
    if (BUILTIN.has(n.toUpperCase()) || Object.values(CUR_NAME).includes(n)) return '這是內建的幣別，直接選就好';
    if ((curs || []).includes(n)) return '已經有這個幣別';
    return '';
  }

  /* 預設匯率：這個群組最近一筆同幣別、而且是用現在主幣別記的帳的匯率；沒有回傳 null */
  function lastRate(entries, cur, main) {
    let best = null;
    for (const e of entries || []) {
      if (e.deleted || e.currency !== cur || cur === main || (e.bc && e.bc !== main)) continue;
      const r = hasBase(e) ? rateOf(e.amount, e.base) : num(e.rate);
      if (!(r > 0)) continue;
      if (!best || byDate(e, best[0]) < 0) best = [e, r];
    }
    return best ? best[1] : null;
  }

  /* 改主幣別：1 舊主幣別＝k 新主幣別，每筆帳的主幣別金額乘上 k（原幣金額不動）。
     用新主幣別記的帳直接用原金額、匯率 1。回傳 [[帳目編號, 新的整筆資料], …] */
  function rebase(entries, oldCur, newCur, k) {
    const out = [];
    for (const e of entries || []) {
      if (e.deleted) continue;
      const { id, updatedAt, ...o } = e;
      const c = o.currency || oldCur;
      if (c === newCur) { delete o.base; o.currency = newCur; o.rate = 1; }
      else { const b = round2(baseCents(e) / 100 * num(k)); o.currency = c; o.base = b; o.rate = rateOf(o.amount, b) || 0; }
      o.bc = newCur;
      out.push([id, o]);
    }
    return out;
  }

  /* 幣別的小數位數（日圓、韓元等沒有小數） */
  const NO_DEC = new Set(['JPY', 'KRW', 'VND', 'IDR', 'HUF', 'TWD', 'CLP', 'ISK']);
  const decOf = cur => (NO_DEC.has(cur) ? 0 : 2);
  /* 分 → 給人看的金額；TWD 這類平常不用小數的，有零頭才顯示小數 */
  function money(cents, cur, sign) {
    const v = cents / 100, d = decOf(cur), whole = Math.abs(cents) % 100 === 0;
    const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d === 0 && whole ? 0 : 2, maximumFractionDigits: d === 0 && whole ? 0 : 2 });
    return (v < 0 ? '−' : sign && v > 0 ? '+' : '') + s;
  }
  /* 原幣金額給人看 */
  function plain(amount, cur) {
    const v = num(amount), d = decOf(cur), whole = Number.isInteger(v);
    return v.toLocaleString('en-US', { minimumFractionDigits: d === 0 && whole ? 0 : 2, maximumFractionDigits: d === 0 && whole ? 0 : 2 });
  }

  const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T00:00:00Z'));
  const ID_CHARS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function newId(n) {
    n = n || 20;
    const a = new Uint8Array(n);
    (root.crypto || require('crypto').webcrypto).getRandomValues(a);
    let s = '';
    for (const x of a) s += ID_CHARS[x % ID_CHARS.length];
    return s;
  }

  /* 帳目排序：日期新的在前，同一天後記的在前 */
  const byDate = (a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || 0) - (a.at || 0);

  const L = { CURRENCIES, CUR_NAME, KINDS, MODES, DEFAULT_CATS, parseAmount, num, alloc, hasBase, baseCents, check, effect, balances, settle, nextPayer, stats, defaultParts, baseOf, rateOf, round6, curList, curLabel, curNameErr, lastRate, rebase, decOf, money, plain, isDate, newId, byDate, round2 };
  if (typeof module !== 'undefined' && module.exports) module.exports = L;
  root.L = L;
})(typeof window !== 'undefined' ? window : globalThis);
