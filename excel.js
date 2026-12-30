/* 匯出 Excel（ExcelJS，用到時才從 jsdelivr 載入）：明細、每人結餘、轉帳建議、分類統計，最後一張說明怎麼看。
   金額都是群組主幣別；明細另外留原幣金額和當時的匯率。 */
(function (root) {
  'use strict';
  const L = root.L || require('./logic.js');
  const LIB = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';

  function load() {
    if (root.ExcelJS) return Promise.resolve(root.ExcelJS);
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = LIB; s.onload = () => res(root.ExcelJS); s.onerror = () => rej(new Error('連不到 Excel 元件，請檢查網路後再試一次。'));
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
    const wb = new ExcelJS.Workbook();
    wb.creator = '分得清';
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
      if (e.split.mode === 'exact') return list(o, x => ' ' + L.plain(x, c));
      if (e.split.mode === 'percent') return list(o, x => ' ' + L.round2(x) + '%');
      if (v.some(x => x !== v[0])) return list(o, x => ' ' + L.round2(x) + ' 份');
      return v.length === d.people.length && d.people.every(p => L.num(o[p.id]) > 0) ? '全部 ' + v.length + ' 人平分' : v.length + ' 人平分：' + list(o, () => '');
    };
    const ws1 = wb.addWorksheet('明細');
    head(ws1, [['日期', 12, DATE], ['類型', 7], ['分類', 10], ['項目', 22], ['原幣金額', 12], ['幣別', 7], ['匯率', 10], ['金額（' + cur + '）', 13],
      ['付款或收款', 24], ['怎麼分', 28], ['備註', 20], ['誰記的', 10], ...live.map(p => [name(p.id), 11])]);
    for (const e of valid) {
      const ef = L.effect(e, cur), pay = Object.keys(e.payers || {}).filter(k => L.num(e.payers[k]) > 0), c = e.currency || cur;
      const row = ws1.addRow([e.date ? new Date(e.date + 'T00:00:00Z') : null, L.KINDS[e.kind], e.kind === 'expense' ? catName(e.cat) : '', e.title || '',
        L.num(e.amount), c, c !== cur ? L.num(e.rate) : 1, yuan(L.baseCents(e, cur)),
        e.kind === 'transfer' ? name(pay[0]) + ' → ' + name(Object.keys(e.split.parts)[0]) : pay.length > 1 ? list(e.payers, x => ' ' + L.plain(x, c)) : name(pay[0]),
        how(e, c), e.note || '', who(e.by), ...live.map(p => ef[p.id] ? yuan(ef[p.id]) : null)]);
      paint(row, 8, i => i > 12);
      row.getCell(5).numFmt = fmt(L.num(e.amount), c); row.getCell(7).numFmt = 'General';
    }

    // 2. 每人結餘
    const bal = L.balances(entries, people, cur), st = L.stats(entries, people, cur);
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
      ['怎麼分', '平分，或每個人幾份、多少錢（原幣）、幾 %。'],
      ['每人結餘', '結餘＝付出－分攤－代收＋分到的收入＋轉帳淨額。＋＝別人欠他，－＝他欠別人。'],
      ['轉帳建議', '照這樣轉，大家就都打平。'],
      ['分類統計', '只算支出，不含收入和轉帳。'],
      ['已刪除', '名字後面有「（已刪除）」的，是刪掉的成員，他的帳還在，一起列出來加總才對得起來。']]) { const row = ws5.addRow(r); row.getCell(1).font = { bold: true }; row.getCell(2).alignment = { wrapText: true, vertical: 'top' }; row.getCell(1).alignment = { vertical: 'top' }; }
    return wb;
  }

  async function exportFile(d) {
    const ExcelJS = await load(), wb = build(ExcelJS, d), buf = await wb.xlsx.writeBuffer();
    const today = new Date(), p = n => String(n).padStart(2, '0');
    const safe = (d.group.name || '分帳').replace(/[\\/:*?"<>|]/g, '_');
    return { name: safe + '_' + today.getFullYear() + p(today.getMonth() + 1) + p(today.getDate()) + '.xlsx', blob: new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) };
  }

  const X = { build, exportFile, load, LIB };
  if (typeof module !== 'undefined' && module.exports) module.exports = X;
  root.X = X;
})(typeof window !== 'undefined' ? window : globalThis);
