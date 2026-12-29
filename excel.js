/* 匯出 Excel（ExcelJS，用到時才從 jsdelivr 載入）：明細、每人結餘、轉帳建議、分類統計四張工作表。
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
    const live = d.people.filter(p => !p.deleted);
    const name = id => { const p = people.find(x => x.id === id); return p ? p.name : '（已刪除）'; };
    const catName = id => { const c = (group.cats || []).find(x => x.id === id); return c ? c.name : '其他'; };
    const yuan = c => Math.round(c) / 100;
    const wb = new ExcelJS.Workbook();
    wb.creator = '分得清';
    const head = (ws, cols) => {
      ws.columns = cols.map(([header, width, fmt]) => ({ header, width, style: fmt ? { numFmt: fmt } : {} }));
      ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }];
    };
    const M = '#,##0.##', DATE = 'yyyy-mm-dd';
    const valid = entries.filter(e => !e.deleted && !L.check(e)).slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.at || 0) - (b.at || 0));

    // 1. 明細：每個成員一欄，正數＝這筆讓他多被欠、負數＝他多欠
    const ws1 = wb.addWorksheet('明細');
    head(ws1, [['日期', 12, DATE], ['類型', 7], ['分類', 10], ['項目', 22], ['原幣金額', 12, M], ['幣別', 7], ['匯率', 10, '0.########'], ['金額（' + cur + '）', 13, M],
      ['付款或收款', 18], ['分攤方式', 9], ['備註', 20], ...live.map(p => [p.name, 11, M])]);
    for (const e of valid) {
      const ef = L.effect(e), who = Object.keys(e.payers || {}).filter(k => L.num(e.payers[k]) > 0);
      const row = [e.date ? new Date(e.date + 'T00:00:00Z') : null, L.KINDS[e.kind], e.kind === 'expense' ? catName(e.cat) : '', e.title || '',
        L.num(e.amount), e.currency || cur, e.currency && e.currency !== cur ? L.num(e.rate) : 1, yuan(L.baseCents(e)),
        e.kind === 'transfer' ? name(who[0]) + ' → ' + name(Object.keys(e.split.parts)[0]) : who.map(name).join('、'),
        e.kind === 'transfer' ? '' : L.MODES[e.split.mode], e.note || '', ...live.map(p => ef[p.id] ? yuan(ef[p.id]) : null)];
      ws1.addRow(row);
    }

    // 2. 每人結餘
    const bal = L.balances(entries, people), st = L.stats(entries, people);
    const ws2 = wb.addWorksheet('每人結餘');
    head(ws2, [['成員', 14], ['付出', 13, M], ['分攤', 13, M], ['代收', 13, M], ['分到的收入', 13, M], ['轉帳淨額', 13, M], ['結餘', 13, M], ['說明', 16]]);
    for (const p of live) {
      const s = st.per[p.id] || { paid: 0, used: 0, got: 0, back: 0 }, b = bal[p.id] || 0;
      const transfer = b - (s.paid - s.used - s.got + s.back);
      ws2.addRow([p.name, yuan(s.paid), yuan(s.used), yuan(s.got), yuan(s.back), yuan(transfer), yuan(b), b > 0 ? '別人欠他' : b < 0 ? '他欠別人' : '打平']);
    }

    // 3. 轉帳建議
    const ws3 = wb.addWorksheet('轉帳建議');
    head(ws3, [['誰付', 14], ['給誰', 14], ['金額（' + cur + '）', 14, M]]);
    const tr = L.settle(bal, live.map(p => p.id));
    for (const t of tr) ws3.addRow([name(t.from), name(t.to), yuan(t.cents)]);
    if (!tr.length) ws3.addRow(['大家都打平了']);

    // 4. 分類統計（只算支出）
    const ws4 = wb.addWorksheet('分類統計');
    head(ws4, [['分類', 14], ['金額（' + cur + '）', 14, M], ['比例', 9, '0.0%']]);
    const cats = Object.entries(st.cat).sort((a, b) => b[1] - a[1]);
    for (const [id, c] of cats) ws4.addRow([catName(id), yuan(c), st.spend ? c / st.spend : 0]);
    ws4.addRow(['合計', yuan(st.spend), st.spend ? 1 : 0]).font = { bold: true };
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
