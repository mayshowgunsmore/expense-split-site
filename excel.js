/* 匯出 Excel（ExcelJS，用到時才從 jsdelivr 載入）：明細、每人結餘、轉帳建議、分類統計，最後一張說明怎麼看。
   金額都是群組主幣別；明細另外留原幣金額和當時的匯率，最後一欄是帳目編號（匯入時用來認重複）。
   匯入（v1.3）：只讀自己匯出的「明細」那張，read 讀檔、plan 對照群組，算出要新增、重複、看不懂的。 */
(function (root) {
  'use strict';
  const L = root.L || require('./logic.js');
  const LIB = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
  const SRI = 'sha384-Pqp51FUN2/qzfxZxBCtF0stpc9ONI6MYZpVqmo8m20SoaQCzf+arZvACkLkirlPz';

  function load() {
    if (root.ExcelJS) return Promise.resolve(root.ExcelJS);
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = LIB; s.integrity = SRI; s.crossOrigin = 'anonymous';
      s.onload = () => res(root.ExcelJS); s.onerror = () => rej(new Error('連不到 Excel 元件，請檢查網路後再試一次。'));
      document.head.append(s);
    });
  }

  /* d = { group, people, entries }；回傳 ExcelJS 的 Workbook */
  function build(ExcelJS, d) {
    const { group, entries } = d, people = d.allPeople || d.people, cur = group.currency;
    const live = L.roster(people, entries);
    const name = id => { const p = people.find(x => x.id === id); return p ? p.name + (p.deleted ? '（已刪除）' : '') : '（已刪除）'; };
    const catName = id => { const c = (group.cats || []).find(x => x.id === id); return c ? c.name : '其他'; };
    const yuan = c => Math.round(c) / 100;
    const head = (ws, cols) => {
      ws.columns = cols.map(([header, width, fmt]) => ({ header, width, style: fmt ? { numFmt: fmt } : {} }));
      ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }];
    };
    // 沒有小數的金額不顯示小數點（'#,##0.##' 在 Excel 會變成「1,200.」）；sign＝前面加正負號
    const fmt = (v, c, sign) => { const f = L.decOf(c) === 0 && Number.isInteger(v) ? '#,##0' : '#,##0.00'; return sign ? '+' + f + ';[Red]-' + f + ';0' : f; };
    const paint = (row, from, sign) => row.eachCell((x, i) => { if (i >= from && typeof x.value === 'number' && !/%/.test(x.numFmt || '')) x.numFmt = fmt(x.value, cur, sign && sign(i)); });
    const DATE = 'yyyy-mm-dd';
    const valid = entries.filter(e => !e.deleted && !L.check(e)).slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.at || 0) - (b.at || 0));

    // 1. 明細：最後面每個成員一欄，正數＝這筆讓他多被欠、負數＝他多欠
    const list = (o, f) => people.filter(p => L.num((o || {})[p.id]) > 0).map(p => name(p.id) + f(L.num(o[p.id]))).join('、');
    const who = u => { const p = u && people.find(x => x.uid === u); return p ? p.name : (group.names || {})[u] || ''; };
    const how = (e, c) => {
      const o = e.split.parts, v = people.filter(p => L.num(o[p.id]) > 0).map(p => L.num(o[p.id]));
      if (e.kind === 'transfer') return '';
      if (e.split.items) return '逐項：' + list(o, x => ' ' + L.plain(x, c));
      if (e.split.mode === 'exact') return list(o, x => ' ' + L.plain(x, c));
      if (e.split.mode === 'percent') return list(o, x => ' ' + L.round2(x) + '%');
      if (v.some(x => x !== v[0])) return list(o, x => ' ' + L.round2(x) + ' 份');
      return v.length === d.people.length && d.people.every(p => L.num(o[p.id]) > 0) ? '全部 ' + v.length + ' 人平分' : v.length + ' 人平分：' + list(o, () => '');
    };
    const pays = e => { const pay = Object.keys(e.payers || {}).filter(k => L.num(e.payers[k]) > 0), c = e.currency || cur; return e.kind === 'transfer' ? name(pay[0]) + ' → ' + name(Object.keys(e.split.parts)[0]) : pay.length > 1 ? list(e.payers, x => ' ' + L.plain(x, c)) : name(pay[0]); };
    if (d.textOnly) return { pays, how };
    const wb = new ExcelJS.Workbook();
    wb.creator = '分得清';
    const ws1 = wb.addWorksheet('明細');
    head(ws1, [['日期', 12, DATE], ['類型', 7], ['分類', 10], ['項目', 22], ['原幣金額', 12], ['幣別', 7], ['匯率', 10], ['金額（' + cur + '）', 13],
      ['付款或收款', 24], ['怎麼分', 28], ['備註', 20], ['誰記的', 10], ...live.map(p => [name(p.id), 11]), ['編號', 24]]);
    for (const e of valid) {
      const ef = L.isFuture(e) ? {} : L.effect(e, cur), c = e.currency || cur;
      const row = ws1.addRow([e.date ? new Date(e.date + 'T00:00:00Z') : null, L.KINDS[e.kind], e.kind === 'expense' ? catName(e.cat) : '', e.title || '',
        L.num(e.amount), c, c !== cur ? L.num(e.rate) : 1, yuan(L.baseCents(e, cur)),
        pays(e), how(e, c), e.note || '', who(e.by), ...live.map(p => ef[p.id] ? yuan(ef[p.id]) : null), e.id || '']);
      paint(row, 8, i => i > 12);
      row.getCell(5).numFmt = fmt(L.num(e.amount), c); row.getCell(7).numFmt = 'General';
    }

    // 1-2. 逐項（v1.4）：逐項拆的帳，一個品項一列
    const itemized = valid.filter(e => e.split && e.split.items && e.split.items.length);
    const whoOf = it => { const o = it.parts || {}, v = Object.values(o).map(L.num).filter(x => x > 0); return v.every(x => x === 1) ? list(o, () => '') : list(o, x => ' ' + L.round2(x) + ' 份'); };
    if (itemized.length) {
      const wsI = wb.addWorksheet('逐項');
      head(wsI, [['編號', 24], ['日期', 12, DATE], ['項目', 22], ['品項', 22], ['金額', 12], ['幣別', 7], ['誰分', 36]]);
      for (const e of itemized) for (const it of e.split.items) {
        const row = wsI.addRow([e.id || '', e.date ? new Date(e.date + 'T00:00:00Z') : null, e.title || '', it.name || '', L.num(it.amount), e.currency || cur, whoOf(it)]);
        row.getCell(5).numFmt = fmt(L.num(it.amount), e.currency || cur);
      }
    }

    // 2. 每人結餘（預定的帳還沒算）
    const counted = L.counted(entries), bal = L.balances(counted, people, cur), st = L.stats(counted, people, cur);
    const ws2 = wb.addWorksheet('每人結餘');
    head(ws2, [['成員', 14], ['付出', 13], ['分攤', 13], ['代收', 13], ['分到的收入', 13], ['轉帳淨額', 13], ['結餘', 13], ['說明', 16]]);
    for (const p of live) {
      const s = st.per[p.id] || { paid: 0, used: 0, got: 0, back: 0 }, b = bal[p.id] || 0;
      const transfer = b - (s.paid - s.used - s.got + s.back);
      paint(ws2.addRow([name(p.id), yuan(s.paid), yuan(s.used), yuan(s.got), yuan(s.back), yuan(transfer), yuan(b), b > 0 ? '別人欠他' : b < 0 ? '他欠別人' : '打平']), 2, i => i > 5);
    }

    // 3. 轉帳建議
    const ws3 = wb.addWorksheet('轉帳建議');
    head(ws3, [['誰付', 14], ['給誰', 14], ['金額（' + cur + '）', 14]]);
    const tr = L.settle(bal, live.map(p => p.id));
    for (const t of tr) paint(ws3.addRow([name(t.from), name(t.to), yuan(t.cents)]), 3);
    if (!tr.length) ws3.addRow(['大家都打平了']);

    // 4. 分類統計（只算支出）
    const ws4 = wb.addWorksheet('分類統計');
    head(ws4, [['分類', 14], ['金額（' + cur + '）', 14], ['比例', 9, '0.0%']]);
    const cats = Object.entries(st.cat).sort((a, b) => b[1] - a[1]);
    for (const [id, c] of cats) paint(ws4.addRow([catName(id), yuan(c), st.spend ? c / st.spend : 0]), 2);
    const all = ws4.addRow(['合計', yuan(st.spend), st.spend ? 1 : 0]); all.font = { bold: true }; paint(all, 2);

    // 5. 說明
    const ws5 = wb.addWorksheet('說明'), unit = cur + (L.curLabel(cur) === cur ? '' : ' ' + L.curLabel(cur));
    ws5.columns = [{ width: 12 }, { width: 92 }];
    for (const r of [['這是什麼', '「' + (group.name || '') + '」的帳，除了原幣金額，其他都是主幣別（' + unit + '）。'],
      ['明細', '最後面每個成員一欄，是這一筆讓他的結餘增加或減少多少：＋＝他多付的，別人欠他；－＝他該分攤的，他欠別人。每一列加起來是 0。'],
      ['怎麼分', '平分，或每個人幾份、多少錢（原幣）、幾 %。「逐項：」開頭的是逐項拆的帳，這裡是算好的每人金額，品項在「逐項」那張。'],
      ['預定', '日期在今天之後的帳，到那天才算進結餘，所以明細後面的成員欄是空的，也不算進每人結餘和轉帳建議。'],
      ['每人結餘', '結餘＝付出－分攤－代收＋分到的收入＋轉帳淨額。＋＝別人欠他，－＝他欠別人。'],
      ['轉帳建議', '照這樣轉，大家就都打平。'],
      ['分類統計', '只算支出，不含收入和轉帳。'],
      ['已刪除', '名字後面有「（已刪除）」的，是刪掉的成員，他的帳還在，一起列出來加總才對得起來。'],
      ['編號', '明細最後一欄是每筆帳的編號。這個檔案可以在群組「設定」匯入回分得清，編號一樣的會當成重複、先跳過，所以不要改。']]) { const row = ws5.addRow(r); row.getCell(1).font = { bold: true }; row.getCell(2).alignment = { wrapText: true, vertical: 'top' }; row.getCell(1).alignment = { vertical: 'top' }; }
    return wb;
  }

  async function exportFile(d) {
    const ExcelJS = await load(), wb = build(ExcelJS, d), buf = await wb.xlsx.writeBuffer();
    const today = new Date(), p = n => String(n).padStart(2, '0');
    const safe = (d.group.name || '分帳').replace(/[\\/:*?"<>|]/g, '_');
    return { name: safe + '_' + today.getFullYear() + p(today.getMonth() + 1) + p(today.getDate()) + '.xlsx', blob: new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) };
  }


  /* ---------- 匯入（v1.3） ----------
     只讀分得清自己匯出的 .xlsx 的「明細」那張；欄位用標題找，順序不同也沒關係。 */
  const MAX = 2000;
  const isD = v => Object.prototype.toString.call(v) === '[object Date]';
  const cellOf = v => v == null ? '' : isD(v) ? v : typeof v === 'object' ? (v.result != null ? v.result : v.richText ? v.richText.map(x => x.text).join('') : v.text != null ? v.text : '') : v;
  const str = v => { v = cellOf(v); return isD(v) ? '' : String(v).trim(); };
  function dateOf(v) {
    v = cellOf(v);
    const p = n => String(n).padStart(2, '0');
    if (isD(v) && !isNaN(v)) return v.getUTCFullYear() + '-' + p(v.getUTCMonth() + 1) + '-' + p(v.getUTCDate());
    if (typeof v === 'number' && v > 20000 && v < 80000) { const x = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5); return dateOf(x); }
    const m = String(v).trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    return m ? m[1] + '-' + p(+m[2]) + '-' + p(+m[3]) : '';
  }
  /* 讀明細：回傳 { cur, members, rows }，看不懂整個檔案就回傳 { err } */
  function parse(wb) {
    const ws = wb.getWorksheet('明細');
    if (!ws) return { err: '找不到「明細」這張。要用分得清匯出的 Excel 才能匯入。' };
    const head = [], top = ws.getRow(1);
    for (let i = 1; i <= Math.max(top.cellCount, ws.columnCount || 0); i++) head.push(str(top.getCell(i).value));
    const col = n => head.indexOf(n), mi = head.findIndex(h => /^金額（.+）$/.test(h));
    const need = ['日期', '類型', '分類', '項目', '原幣金額', '幣別', '匯率', '付款或收款', '怎麼分', '備註', '誰記的'];
    if (need.some(n => col(n) < 0) || mi < 0) return { err: '這個檔案的欄位跟分得清匯出的不一樣，看不懂。要用分得清匯出的 Excel 才能匯入。' };
    const cur = head[mi].slice(3, -1), idc = col('編號');
    const members = head.slice(col('誰記的') + 1, idc > col('誰記的') ? idc : head.length).filter(Boolean);
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (r, n) => {
      if (n === 1) return;
      const g = k => r.getCell(col(k) + 1).value;
      const o = { n, date: dateOf(g('日期')), kind: str(g('類型')), cat: str(g('分類')), title: str(g('項目')), amount: cellOf(g('原幣金額')), currency: str(g('幣別')), rate: cellOf(g('匯率')), base: cellOf(r.getCell(mi + 1).value), pay: str(g('付款或收款')), how: str(g('怎麼分')), note: str(g('備註')), id: idc >= 0 ? str(r.getCell(idc + 1).value) : '' };
      if (o.kind || o.title || o.pay || str(o.amount)) rows.push(o);
    });
    // 逐項（v1.4）：編號 → 品項
    const items = {}, wi = wb.getWorksheet('逐項');
    if (wi) {
      const h2 = []; const t2 = wi.getRow(1);
      for (let i = 1; i <= Math.max(t2.cellCount, wi.columnCount || 0); i++) h2.push(str(t2.getCell(i).value));
      const c2 = n => h2.indexOf(n);
      if (['編號', '品項', '金額', '誰分'].every(n => c2(n) >= 0)) wi.eachRow({ includeEmpty: false }, (r, n) => {
        if (n === 1) return;
        const g = k => r.getCell(c2(k) + 1).value, id = str(g('編號'));
        if (id) (items[id] = items[id] || []).push({ name: str(g('品項')), amount: cellOf(g('金額')), who: str(g('誰分')) });
      });
    }
    return { cur, members, rows, ids: idc >= 0, items };
  }
  async function read(ExcelJS, buf) {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buf); } catch { return { err: '打不開這個檔案。要用 .xlsx（分得清匯出的 Excel）。' }; }
    return parse(wb);
  }

  /* 對照群組：f＝read 的結果，d＝群組資料（group、people、allPeople、entries、bin）。
     回傳 { err } 或 { add, dup, bad, people, cats, curs }：
       add／dup＝[{ n, e }]（e＝要寫進去的帳，編號已經給好；dup 是群組裡已經有的，預設跳過）
       bad＝[{ n, why }]；people(要匯入的 add／dup)＝[[編號, 成員]] 要新增的人；cats、curs＝新增後的完整分類、自訂幣別（沒變是 null）
     opt＝{ uid 誰匯入, now 時間 } */
  function plan(f, d, opt) {
    if (f.err) return { err: f.err };
    const g = d.group, cur = g.currency, o = opt || {}, now = o.now || Date.now();
    if (f.cur !== cur) return { err: '這個檔案的主幣別是 ' + f.cur + '，群組是 ' + cur + '，金額會算錯。要匯入的話，先到設定把群組的主幣別改成 ' + f.cur + '。' };
    if (!f.rows.length) return { err: '檔案裡沒有帳目。' };
    if (f.rows.length > MAX) return { err: '一次最多匯入 2,000 筆，這個檔案有 ' + f.rows.length.toLocaleString('en-US') + ' 筆，請分成幾個檔案。' };
    const all = (d.allPeople || d.people || []).slice(), DEL = '（已刪除）';
    const newPeople = [];
    const byName = n => {
      const gone = n.endsWith(DEL), base = gone ? n.slice(0, -DEL.length).trim() : n;
      let p = all.find(x => x.name === base && !!x.deleted === gone) || all.find(x => x.name === base);
      if (!p) {
        if (!base || [...base].length > 40) return null;
        const pid = L.newId(20), obj = { name: base, share: 1, order: all.filter(x => !x.deleted).length, at: now + all.length };
        if (gone) Object.assign(obj, { deleted: true, delBy: o.uid || null, delAt: now });
        p = { ...obj, id: pid }; all.push(p); newPeople.push([pid, obj]);
      }
      return p.id;
    };
    const active = f.members.filter(n => !n.endsWith(DEL));
    const keep = new Set(active.map(byName)); // 檔案裡的成員（沒有帳的也加）
    const cats = (g.cats || []).slice(), curs = (g.curs || []).slice(); let catAdd = false, curAdd = false;
    const catOf = n => {
      if (!n) return '';
      let c = cats.find(x => x.name === n);
      if (!c && n === '其他') return '';
      if (!c) { c = { id: 'c' + L.newId(8), name: n.slice(0, 20) }; cats.push(c); catAdd = true; }
      return c.id;
    };
    const KIND = Object.fromEntries(Object.entries(L.KINDS).map(([k, v]) => [v, k]));
    const amts = (text, c) => { // 「小明 100、小華 50」→ { 編號: 數字 }；看不懂回傳 null
      const out = {};
      for (const part of text.split('、')) {
        const m = part.trim().match(/^(.+?)\s+(-?[\d,]+(?:\.\d+)?)\s*(%|份)?$/);
        if (!m) return null;
        const id = byName(m[1].trim()); if (!id) return null;
        out[id] = (out[id] || 0) + L.parseAmount(m[2]);
        out.__u = out.__u === undefined ? (m[3] || '') : out.__u === (m[3] || '') ? out.__u : '?';
      }
      return out;
    };
    // 群組裡已經有的帳：有編號用編號認，沒編號（v1.3 以前匯出的）用日期＋項目＋金額＋幣別＋誰付認
    const live = (d.entries || []).filter(e => !e.deleted), used = new Set([...live, ...(d.bin || [])].map(e => e.id));
    const T = texts({ group: g, people: all, allPeople: all, entries: live });
    const key = (date, title, amount, c, pay) => [date, title, L.round2(L.num(amount)), c, pay].join('|');
    const have = new Map();
    for (const e of live) { const k = key(e.date || '', e.title || '', e.amount, e.currency || cur, T.pays(e)); have.set(k, (have.get(k) || 0) + 1); }
    const ids = new Set(live.map(e => e.id)), taken = new Set();
    const add = [], dup = [], bad = [];
    for (const r of f.rows) {
      const no = why => bad.push({ n: r.n, why });
      const kind = KIND[r.kind]; if (!kind) { no('類型看不懂（要是支出、收入或轉帳）'); continue; }
      if (!r.date) { no('日期看不懂'); continue; }
      const amount = L.parseAmount(r.amount); if (!(amount > 0)) { no('金額看不懂'); continue; }
      const c = r.currency || cur;
      if (c !== cur && !L.CUR_NAME[c] && !curs.includes(c)) {
        if (L.curNameErr(c, curs)) { no('幣別「' + c + '」看不懂'); continue; }
        curs.push(c); curAdd = true;
      }
      const e = { kind, title: r.title.slice(0, 100), amount, date: r.date, note: r.note.slice(0, 500), at: now + r.n, by: o.uid || null, bc: cur };
      if (c !== cur) { e.currency = c; e.base = L.roundMain(L.num(r.base), cur); e.rate = L.num(r.rate) > 0 ? L.round6(L.num(r.rate)) : (L.rateOf(amount, e.base) || 0); if (!(e.base > 0)) { no(cur + ' 金額看不懂'); continue; } }
      else { e.currency = cur; e.rate = 1; }
      if (kind === 'transfer') {
        const m = r.pay.match(/^(.+?)\s*→\s*(.+)$/), a = m && byName(m[1].trim()), b = m && byName(m[2].trim());
        if (!a || !b) { no('看不懂誰轉給誰'); continue; }
        e.payers = { [a]: amount }; e.split = { mode: 'exact', parts: { [b]: amount } };
      } else {
        let pay;
        if (!r.pay) { no('沒寫誰' + (kind === 'income' ? '收到' : '付')); continue; }
        if (r.pay.includes('、')) { pay = amts(r.pay, c); if (!pay || pay.__u) { no('看不懂誰付了多少'); continue; } }
        else { const id = byName(r.pay); if (!id) { no('看不懂誰付的'); continue; } pay = { [id]: amount }; }
        delete pay.__u; e.payers = pay;
        let sp;
        const all1 = r.how.match(/^全部\s*(\d+)\s*人平分$/), some = r.how.match(/^(\d+)\s*人平分：(.+)$/);
        if (all1) { const ids2 = active.map(byName); sp = { mode: 'shares', parts: Object.fromEntries(ids2.map(x => [x, 1])) }; }
        else if (some) { const ids2 = some[2].split('、').map(x => byName(x.trim())); if (ids2.some(x => !x)) { no('看不懂怎麼分'); continue; } sp = { mode: 'shares', parts: Object.fromEntries(ids2.map(x => [x, 1])) }; }
        else {
          const ih = r.how.startsWith('逐項：'), p = r.how ? amts(ih ? r.how.slice(3) : r.how, c) : null;
          if (!p || p.__u === '?') { no('看不懂怎麼分'); continue; }
          const mode = p.__u === '%' ? 'percent' : p.__u === '份' ? 'shares' : 'exact'; delete p.__u;
          sp = { mode, parts: p };
          // 逐項：從「逐項」那張接回品項；看不懂就只留算好的每人金額
          const its = ih && r.id && (f.items || {})[r.id];
          if (its && mode === 'exact') {
            const back = [];
            for (const it of its) {
              const a = L.parseAmount(it.amount); let q = null;
              if (/\s\d+(?:\.\d+)?\s*份/.test(it.who)) { q = amts(it.who, c); if (q && q.__u !== '份') q = null; }
              else { const ids3 = it.who.split('、').map(x => byName(x.trim())); if (!ids3.some(x => !x)) q = Object.fromEntries(ids3.map(x => [x, 1])); }
              if (!q) { back.length = 0; break; }
              delete q.__u; back.push({ name: it.name.slice(0, 40), amount: a, parts: q });
            }
            if (back.length && !L.itemErr(back, all)) sp.items = back;
          }
        }
        e.split = sp;
        if (kind === 'expense') e.cat = catOf(r.cat);
      }
      const err = L.check(e, all); if (err) { no(err); continue; }
      const k = key(e.date, e.title, e.amount, e.currency, T.pays(e));
      const isDup = r.id ? ids.has(r.id) : (have.get(k) || 0) > 0;
      if (!r.id && isDup) have.set(k, have.get(k) - 1);
      const id = r.id && /^[A-Za-z0-9]{10,40}$/.test(r.id) && !used.has(r.id) && !taken.has(r.id) ? r.id : L.newId(20);
      taken.add(id); e.id = id;
      (isDup ? dup : add).push({ n: r.n, e });
    }
    if (cats.length > 60) return { err: '加上檔案裡的分類會超過 60 個，請先刪掉一些分類。' };
    if (curs.length > 30) return { err: '加上檔案裡的自訂幣別會超過 30 個，請先刪掉一些。' };
    // 要新增的人：檔案裡列出的成員，加上選要匯入的帳用到的（看不懂的那幾列用到的不加）
    const people = list => { const need = new Set(keep); for (const { e } of list) for (const k of [...Object.keys(e.payers), ...Object.keys(e.split.parts)]) need.add(k); return newPeople.filter(([pid]) => need.has(pid)); };
    return { add, dup, bad, people, cats: catAdd ? cats : null, curs: curAdd ? curs : null };
  }
  /* 匯出時「付款或收款」「怎麼分」那兩格的文字（匯入比對重複用） */
  const texts = d => build(null, { ...d, textOnly: true });

  const X = { build, exportFile, load, LIB, read, parse, plan, texts, MAX };
  if (typeof module !== 'undefined' && module.exports) module.exports = X;
  root.X = X;
})(typeof window !== 'undefined' ? window : globalThis);
