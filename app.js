/* 畫面操作。路由用網址的 #：
   ''                 群組列表
   #g/<群組>/<分頁>    群組（entries 帳目、settle 結算、stats 統計、people 成員、settings 設定）
   #join/<群組>/<碼>   邀請連結 */
(() => {
  'use strict';
  const VERSION = '1.1.0';
  const L = window.L, S = window.Store, X = window.X;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); };
  const JOIN = 'es-join';

  const st = { auth: null, info: {}, groups: [], gid: null, tab: 'entries', d: null, pending: 0 };

  /* ---------- 小工具 ---------- */
  let toastT = null;
  function toast(msg, btn, fn, ms) {
    const t = $('#toast');
    $('#toast-msg').textContent = msg;
    const b = $('#toast-btn'); b.textContent = btn || ''; b.style.display = btn ? '' : 'none';
    b.onclick = () => { t.style.display = 'none'; if (fn) fn(); };
    t.style.display = 'flex'; clearTimeout(toastT);
    toastT = setTimeout(() => { t.style.display = 'none'; }, ms || (btn ? 8000 : 3000));
  }
  function why(e) {
    const c = e && e.code || '';
    if (c === 'permission-denied') return '沒有權限做這件事（可能已經被移出群組）。';
    if (c === 'quota') return '這台裝置的空間不夠，存不進去。';
    if (c === 'local') return '本機模式不能邀請別人，要先用 Google 登入。';
    return (e && e.message) || '存檔沒有成功，請再試一次。';
  }
  const run = (p, ok) => Promise.resolve(p).then(v => { if (ok) toast(ok); return v; }, e => { toast(why(e)); throw e; });

  function sheet(html, onReady) {
    const root = $('#sheet-root');
    root.innerHTML = '<div class="sheet-bg"><div class="sheet" role="dialog" aria-modal="true">' + html + '</div></div>';
    const bg = root.firstChild;
    bg.addEventListener('click', e => { if (e.target === bg) closeSheet(); });
    if (onReady) onReady(bg.firstChild);
    return bg.firstChild;
  }
  const closeSheet = () => { $('#sheet-root').innerHTML = ''; };
  function confirmBox(msg, yes, danger) {
    return new Promise(res => {
      const el = sheet('<p>' + esc(msg) + '</p><div class="actions"><button class="btn" data-x="no">取消</button><button class="btn ' + (danger ? 'danger' : 'primary') + '" data-x="yes">' + esc(yes || '確定') + '</button></div>');
      el.addEventListener('click', e => { const x = e.target.dataset.x; if (x) { closeSheet(); res(x === 'yes'); } });
    });
  }

  const D = () => st.d || { group: null, people: [], entries: [], invites: [], allPeople: [] };
  const cur = () => (D().group && D().group.currency) || 'TWD';
  const meId = () => S.me().uid;
  const mePerson = () => D().people.find(p => p.uid && p.uid === meId());
  const isAdmin = () => S.local || (D().group && D().group.access && D().group.access[meId()] === 'admin');
  const pname = id => { const p = D().allPeople.find(x => x.id === id); return p ? p.name : '（已刪除）'; };
  const catName = id => { const c = ((D().group || {}).cats || []).find(x => x.id === id); return c ? c.name : '其他'; };
  const linkOf = (gid, tok) => location.origin + location.pathname + '#join/' + gid + '/' + tok;

  async function copy(text, okMsg) {
    try { await navigator.clipboard.writeText(text); toast(okMsg || '已複製'); }
    catch { sheet('<h2>複製這段</h2><textarea readonly style="min-height:90px">' + esc(text) + '</textarea><div class="actions"><button class="btn primary" data-x="ok">好</button></div>', el => { el.querySelector('textarea').select(); el.addEventListener('click', e => { if (e.target.dataset.x) closeSheet(); }); }); }
  }
  async function shareLink(title, url) {
    if (navigator.share) { try { await navigator.share({ title, text: title, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    copy(url, '連結已複製，貼給對方就好');
  }

  /* ---------- 路由 ---------- */
  function route() {
    const h = location.hash.replace(/^#/, '').split('/');
    if (h[0] === 'join' && h[1] && h[2]) { sessionStorage.setItem(JOIN, h[1] + '/' + h[2]); history.replaceState(null, '', location.pathname); }
    if (st.auth !== 'in') return render();
    const pend = sessionStorage.getItem(JOIN);
    if (pend && !S.local) { const [g, t] = pend.split('/'); return showJoin(g, t); }
    if (h[0] === 'g' && h[1]) {
      if (st.gid !== h[1]) { st.gid = h[1]; st.d = null; S.open(h[1]); }
      st.tab = ['entries', 'settle', 'stats', 'people', 'settings'].includes(h[2]) ? h[2] : 'entries';
    } else if (st.gid) { st.gid = null; st.d = null; S.open(null); }
    render();
  }
  const go = (gid, tab) => { location.hash = gid ? 'g/' + gid + '/' + (tab || 'entries') : ''; };

  /* ---------- 畫面 ---------- */
  function chrome(title, inGroup) {
    $('#title').textContent = title;
    $('#back').classList.toggle('hidden', !inGroup);
    $('#tabs').classList.toggle('hidden', !inGroup);
    $('#fab').classList.toggle('hidden', !(inGroup && st.tab === 'entries' && D().group));
    $('#acct').classList.toggle('hidden', st.auth !== 'in');
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === st.tab));
  }
  function render() {
    const v = $('#view');
    if (st.auth === 'loading' || st.auth == null) { chrome('分得清', false); v.innerHTML = '<div class="hero"><p class="muted">載入中…</p></div>'; return; }
    if (st.auth === 'out') { chrome('分得清', false); v.innerHTML = loginHtml(); return; }
    if (!st.gid) { chrome('分得清', false); v.innerHTML = homeHtml(); return; }
    const g = D().group;
    if (!g) {
      chrome('群組', true);
      v.innerHTML = st.d && !st.groups.some(x => x.id === st.gid) ? '<div class="card"><p>找不到這個群組，可能已經被刪除，或你不在這個群組裡。</p><button class="btn" data-act="home">回群組列表</button></div>' : '<div class="hero"><p class="muted">載入中…</p></div>';
      return;
    }
    chrome(g.name, true);
    v.innerHTML = ({ entries: entriesHtml, settle: settleHtml, stats: statsHtml, people: peopleHtml, settings: settingsHtml })[st.tab]();
  }

  function inApp() { const u = navigator.userAgent; return /Line\//i.test(u) ? 'LINE' : /FBAN|FBAV|Instagram|Messenger/i.test(u) ? 'Facebook 或 Instagram' : ''; }
  function loginHtml() {
    const cloud = st.info.cloud, app = inApp(), pend = sessionStorage.getItem(JOIN);
    return '<div class="hero"><img class="logo" src="icon-192.png" alt=""><h2>分得清</h2><p class="muted">旅行、聚餐、室友、社團的多人分帳</p></div>'
      + (pend ? '<div class="card"><b>你收到一個群組邀請。</b><p class="muted small">先用 Google 登入，登入後會帶你加入。</p></div>' : '')
      + (app ? '<div class="warnbox">' + app + ' 裡的瀏覽器不能用 Google 登入。請點右上角「⋯」，選「用預設瀏覽器開啟」（或複製網址貼到 Safari、Chrome）。</div>' : '')
      + '<div class="card">'
      + (cloud ? '<button class="btn primary block" data-act="signin">用 Google 登入</button><p class="muted small">登入後資料跟著帳號走，換手機也在；可以邀請朋友一起記。</p>'
        : '<p class="muted small">這個網站還沒接上雲端資料庫，目前只能用本機模式。</p>')
      + (st.info.msg ? '<p class="err">' + esc(st.info.msg) + '</p>' : '')
      + (pend ? '' : '<button class="btn block" data-act="local" style="margin-top:8px">先在這台試用（本機模式）</button><p class="muted small">本機模式不用登入，資料只存在這台裝置的瀏覽器，不能邀請別人；之後登入可以搬進帳號。</p>')
      + '</div><p class="muted small" style="text-align:center">v' + VERSION + '</p>';
  }

  function homeHtml() {
    let h = '';
    if (S.local) h += '<div class="warnbox">本機模式：資料只在這台裝置，清掉瀏覽器資料就會不見。' + (S.cloudReady() ? '<br><button class="btn sm" data-act="leave-local" style="margin-top:6px">改用 Google 登入</button>' : '') + '</div>';
    else if (S.localCount() && localStorage.getItem('es-move-skip') !== '1') h += '<div class="card"><b>這台裝置有 ' + S.localCount() + ' 個本機模式的群組</b><p class="muted small">要搬進你的帳號嗎？搬完你就是那些群組的管理員，可以邀請別人。</p><div class="row"><button class="btn primary sm" data-act="move-local">搬進帳號</button><button class="btn sm" data-act="skip-move">不用了</button></div></div>';
    h += '<div class="card"><div class="row"><h2 class="grow">我的群組</h2><button class="btn primary sm" data-act="new-group">＋ 新群組</button></div>';
    if (!st.groups.length) h += '<p class="muted">還沒有群組。按「新群組」開始，一趟旅行、一個房子或一個社團各開一個。</p>';
    else h += '<ul class="list">' + st.groups.slice().sort((a, b) => (b.at || 0) - (a.at || 0)).map(g => '<li class="tap" data-act="open" data-id="' + esc(g.id) + '"><div class="ico">' + esc((g.name || '?').slice(0, 1)) + '</div><div class="grow">' + esc(g.name) + '<div class="muted small">' + esc(L.curLabel(g.currency)) + (g.access && g.access[meId()] === 'admin' && !S.local ? '・管理員' : '') + '</div></div><span class="muted">›</span></li>').join('') + '</ul>';
    return h + '</div><p class="muted small" style="text-align:center">分得清 v' + VERSION + '</p>';
  }

  /* 帳目分頁 */
  function entriesHtml() {
    const d = D(), bal = L.balances(d.entries, d.allPeople), mine = mePerson(), c = cur();
    let h = claimHtml();
    const claims = isAdmin() && !S.local ? d.people.filter(p => p.claim) : [];
    if (claims.length) h += '<div class="card"><b>' + claims.length + ' 個人申請認領名字</b> <button class="btn sm" data-act="tab" data-tab="people">去看看</button></div>';
    const next = L.nextPayer(bal, d.people);
    h += '<div class="card">';
    if (mine) { const b = bal[mine.id] || 0; h += '<div class="muted small">我（' + esc(mine.name) + '）的結餘</div><div class="big ' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + ' <span class="muted small">' + esc(c) + '</span></div><div class="muted small">' + (b > 0 ? '別人欠你' : b < 0 ? '你欠別人' : '目前打平') + '</div>'; }
    else h += '<div class="muted small">總支出</div><div class="big">' + L.money(L.stats(d.entries, d.allPeople).spend, c) + ' <span class="muted small">' + esc(c) + '</span></div>';
    if (next && d.people.length > 1) h += '<p class="small" style="margin:8px 0 0">下一筆建議由 <b>' + esc(pname(next)) + '</b> 付（目前欠最多）</p>';
    h += '</div>';
    if (!d.people.length) return h + '<div class="card"><p>先到「成員」加入一起分帳的人。</p><button class="btn" data-act="tab" data-tab="people">加成員</button></div>';
    if (!d.entries.length) return h + '<div class="card"><p class="muted">還沒有帳目。按右下角「記一筆」開始。</p></div>';
    let last = '';
    h += '<div>';
    for (const e of d.entries) {
      if (e.date !== last) { if (last) h += '</ul></div>'; last = e.date; h += '<div class="date-h">' + esc(e.date) + '</div><div class="card" style="padding:4px 14px"><ul class="list">'; }
      h += entryRow(e, mine);
    }
    return h + (last ? '</ul></div>' : '') + '</div>';
  }
  function entryRow(e, mine) {
    const c = cur(), ef = mine ? L.effect(e)[mine.id] || 0 : null, bad = L.check(e, D().allPeople);
    const who = Object.keys(e.payers || {}).filter(k => L.num(e.payers[k]) > 0);
    let icon, title, sub;
    if (e.kind === 'transfer') { icon = '<div class="ico tr">⇄</div>'; title = pname(who[0]) + ' → ' + pname(Object.keys(e.split.parts)[0]); sub = e.title || '還錢'; }
    else if (e.kind === 'income') { icon = '<div class="ico in">＋</div>'; title = e.title || '收入'; sub = who.map(pname).join('、') + ' 收到'; }
    else { icon = '<div class="ico">' + esc(catName(e.cat).slice(0, 1)) + '</div>'; title = e.title || catName(e.cat); sub = who.map(pname).join('、') + ' 付'; }
    const orig = e.currency && e.currency !== c ? '<div class="muted small">' + L.plain(e.amount, e.currency) + ' ' + esc(e.currency) + '</div>' : '';
    const stale = e.bc && e.bc !== c;
    return '<li class="tap" data-act="edit" data-id="' + esc(e.id) + '">' + icon + '<div class="grow"><div>' + esc(title) + (bad ? ' <span class="pill warn">要修正</span>' : stale ? ' <span class="pill warn">要確認匯率</span>' : '') + '</div><div class="muted small">' + esc(sub) + '</div></div>'
      + '<div class="amt"><div>' + L.money(L.baseCents(e), c) + '</div>' + orig + (ef ? '<div class="small ' + (ef > 0 ? 'pos' : 'neg') + '">我 ' + L.money(ef, c, true) + '</div>' : '') + '</div></li>';
  }
  /* 還沒對上名字的人：選名字或新增自己 */
  function claimHtml() {
    if (S.local) return '';
    const d = D(), me = meId();
    if (mePerson()) return '';
    const asked = d.people.find(p => p.claim === me);
    if (asked) return '<div class="card"><b>已申請成為「' + esc(asked.name) + '」</b><p class="muted small">等管理員同意後，帳目上的「' + esc(asked.name) + '」就是你。</p><button class="btn sm" data-act="claim-cancel" data-id="' + esc(asked.id) + '">取消申請</button></div>';
    const free = d.people.filter(p => !p.uid && !p.claim);
    return '<div class="card"><b>你在這個群組裡是誰？</b><p class="muted small">選你的名字，管理員同意後就會對上；名單裡沒有你就新增自己。</p><div class="row" style="flex-wrap:wrap;gap:6px">'
      + free.map(p => '<button class="btn sm" data-act="claim" data-id="' + esc(p.id) + '">' + esc(p.name) + '</button>').join('')
      + '<button class="btn sm" data-act="add-me">名單沒有我：新增我</button></div></div>';
  }

  /* 結算分頁 */
  function settleHtml() {
    const d = D(), c = cur(), bal = L.balances(d.entries, d.allPeople), tr = L.settle(bal, d.people.map(p => p.id));
    let h = '<div class="card row"><div class="grow muted small">明細、每人結餘、轉帳建議、分類統計</div><button class="btn sm" data-act="excel">匯出 Excel</button></div>';
    h += '<div class="card"><h2>每個人的結餘</h2><ul class="list">';
    for (const p of d.people) { const b = bal[p.id] || 0; h += '<li><div class="grow">' + esc(p.name) + (p.uid && p.uid === meId() ? ' <span class="pill">我</span>' : '') + '</div><div class="amt ' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + '</div></li>'; }
    const gone = d.allPeople.filter(p => p.deleted && bal[p.id]);
    for (const p of gone) h += '<li><div class="grow">' + esc(p.name) + ' <span class="pill warn">已刪除</span></div><div class="amt">' + L.money(bal[p.id], c, true) + '</div></li>';
    h += '</ul><p class="muted small">正數＝別人欠他，負數＝他欠別人（' + esc(c) + '）。</p></div>';
    h += '<div class="card"><h2>怎麼還最省事</h2>';
    if (!tr.length) h += '<p class="muted">大家都打平了。</p>';
    else h += '<ul class="list">' + tr.map((t, i) => '<li><div class="grow"><b>' + esc(pname(t.from)) + '</b> 付給 <b>' + esc(pname(t.to)) + '</b><div class="amt" style="text-align:left">' + L.money(t.cents, c) + ' ' + esc(c) + '</div></div><button class="btn sm" data-act="paid" data-i="' + i + '">記為已還</button></li>').join('') + '</ul><p class="muted small">按「記為已還」會新增一筆轉帳，結餘跟著更新。</p>';
    return h + '</div>';
  }

  /* 統計分頁 */
  function statsHtml() {
    const d = D(), c = cur(), s = L.stats(d.entries, d.allPeople), y = x => L.money(x, c);
    let h = '<div class="card"><div class="two"><div><div class="muted small">總支出</div><div class="big">' + y(s.spend) + '</div></div><div><div class="muted small">收入（退款等）</div><div class="big">' + y(s.income) + '</div></div></div><p class="muted small">單位：' + esc(L.curLabel(c)) + '；外幣照記帳時填的匯率換算。</p></div>';
    h += '<div class="card"><h2>每個人</h2><table class="t"><tr><th>成員</th><th>付出</th><th>分攤</th><th>結餘</th></tr>';
    const bal = L.balances(d.entries, d.allPeople);
    for (const p of d.people) { const r = s.per[p.id] || { paid: 0, used: 0 }, b = bal[p.id] || 0; h += '<tr><td>' + esc(p.name) + '</td><td>' + y(r.paid) + '</td><td>' + y(r.used - (r.back || 0)) + '</td><td class="' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + '</td></tr>'; }
    h += '</table><p class="muted small">分攤＝這個人用掉的支出扣掉分到的收入。</p></div>';
    const cats = Object.entries(s.cat).sort((a, b) => b[1] - a[1]);
    h += '<div class="card"><h2>每個分類</h2>';
    if (!cats.length) h += '<p class="muted">還沒有支出。</p>';
    else h += '<table class="t"><tr><th>分類</th><th>金額</th><th>比例</th></tr>' + cats.map(([id, v]) => '<tr><td>' + esc(catName(id)) + '<div class="bar" style="width:' + Math.max(2, Math.round(v / s.spend * 100)) + '%"></div></td><td>' + y(v) + '</td><td>' + (s.spend ? Math.round(v / s.spend * 1000) / 10 : 0) + '%</td></tr>').join('') + '</table>';
    return h + '</div>';
  }

  /* 成員分頁 */
  function peopleHtml() {
    const d = D(), adm = isAdmin(), g = d.group;
    let h = '<div class="card"><div class="row"><h2 class="grow">成員</h2><button class="btn sm primary" data-act="add-person">＋ 新增</button></div><ul class="list">';
    for (const p of d.people) {
      const tag = p.uid ? (p.uid === meId() ? '<span class="pill">我</span>' : '<span class="pill">已登入</span>') : p.claim ? '<span class="pill warn">申請中</span>' : '';
      h += '<li class="tap" data-act="person" data-id="' + esc(p.id) + '"><div class="ico">' + esc(p.name.slice(0, 1)) + '</div><div class="grow">' + esc(p.name) + ' ' + tag
        + '<div class="muted small">預設 ' + L.round2(L.num(p.share) || 1) + ' 份' + (p.uid && p.acct ? '・' + esc(p.acct) : '') + '</div></div><span class="muted">›</span></li>';
    }
    h += '</ul><p class="muted small">預設份數：新增一筆時每個人預設分幾份（例如帶小孩的家庭算 1.5 份）。</p></div>';
    if (S.local) return h + '<div class="card"><p class="muted small">本機模式不能邀請別人。要一起記帳，先用 Google 登入，再把群組搬進帳號。</p></div>';
    const claims = d.people.filter(p => p.claim);
    if (adm && claims.length) h += '<div class="card"><h2>認領申請</h2><ul class="list">' + claims.map(p => '<li><div class="grow"><b>' + esc(p.claimName || '某個帳號') + '</b> 想認領「' + esc(p.name) + '」</div><button class="btn sm" data-act="deny" data-id="' + esc(p.id) + '">拒絕</button><button class="btn sm primary" data-act="approve" data-id="' + esc(p.id) + '">同意</button></li>').join('') + '</ul></div>';
    if (adm) {
      h += '<div class="card"><h2>邀請</h2><p class="muted small">個人連結：對方登入後直接對上那個名字。群組連結：對方登入後自己選名字，要你同意。</p><button class="btn block" data-act="invite-group">分享群組邀請連結</button>';
      const free = d.people.filter(p => !p.uid);
      if (free.length) h += '<ul class="list">' + free.map(p => '<li><div class="grow">' + esc(p.name) + '</div><button class="btn sm" data-act="invite-person" data-id="' + esc(p.id) + '">個人連結</button></li>').join('') + '</ul>';
      if (d.invites.length) h += '<p class="muted small">已發出 ' + d.invites.length + ' 個連結。<button class="btn sm" data-act="invites">管理連結</button></p>';
      h += '</div>';
    }
    const acc = Object.entries((g && g.access) || {});
    h += '<div class="card"><h2>已加入的帳號（' + acc.length + '）</h2><ul class="list">' + acc.map(([u, r]) => {
      const nm = (g.names || {})[u] || '帳號', linked = d.people.find(p => p.uid === u);
      return '<li><div class="grow">' + esc(nm) + (u === meId() ? ' <span class="pill">我</span>' : '') + '<div class="muted small">' + (r === 'admin' ? '管理員' : '可編輯') + (linked ? '・對上「' + esc(linked.name) + '」' : '・還沒對上名字') + '</div></div>'
        + (adm && u !== meId() && u !== g.owner ? '<button class="btn sm" data-act="role" data-u="' + esc(u) + '">設定</button>' : '') + '</li>';
    }).join('') + '</ul></div>';
    return h;
  }

  /* 設定分頁 */
  function settingsHtml() {
    const d = D(), g = d.group, adm = isAdmin(), curs = g.curs || [];
    let h = '<div class="card"><h2>群組</h2>';
    h += '<label class="f"><span>名稱</span><input type="text" id="g-name" maxlength="60" value="' + esc(g.name) + '"' + (adm ? '' : ' disabled') + '></label>';
    h += '<label class="f"><span>主幣別（結算用）</span><select id="g-cur"' + (adm ? '' : ' disabled') + '>' + curOptions(curs, g.currency, [g.currency]) + '</select></label>';
    if (d.entries.length) h += '<p class="muted small">已經有帳目時改主幣別，要填一個換算匯率，每筆帳都照它換成新的主幣別（原幣金額不變）。</p>';
    if (adm) h += '<button class="btn primary" data-act="save-group">儲存</button>';
    else h += '<p class="muted small">只有管理員能改名稱和主幣別。</p>';
    h += '</div>';
    h += '<div class="card"><div class="row"><h2 class="grow">自訂幣別</h2><button class="btn sm primary" data-act="cur-add">＋ 新增</button></div>';
    if (!curs.length) h += '<p class="muted small">內建幣別沒有的（例如點數、代幣），可以在這裡新增，記帳時就能選。</p>';
    else h += '<ul class="list">' + curs.map((c, i) => '<li><div class="grow">' + esc(c) + (c === g.currency ? ' <span class="pill">主幣別</span>' : '') + '</div><button class="btn sm" data-act="cur-del" data-i="' + i + '">刪除</button></li>').join('') + '</ul><p class="muted small">刪掉只是從選單拿掉，已經記的帳照樣顯示原本的名稱。</p>';
    h += '</div>';
    const cats = g.cats || [];
    h += '<div class="card"><div class="row"><h2 class="grow">支出分類</h2><button class="btn sm primary" data-act="cat-add">＋ 新增</button></div><ul class="list">'
      + cats.map((c, i) => '<li><div class="grow">' + esc(c.name) + '</div><button class="btn sm" data-act="cat-up" data-i="' + i + '"' + (i ? '' : ' disabled') + ' aria-label="往上">↑</button><button class="btn sm" data-act="cat-down" data-i="' + i + '"' + (i < cats.length - 1 ? '' : ' disabled') + ' aria-label="往下">↓</button><button class="btn sm" data-act="cat-edit" data-i="' + i + '">改</button></li>').join('')
      + '</ul><p class="muted small">刪掉的分類，原本的帳目會顯示成「其他」。</p></div>';
    h += '<div class="card"><h2>匯出</h2><button class="btn block" data-act="excel">下載 Excel</button><p class="muted small">四張工作表：明細、每人結餘、轉帳建議、分類統計。</p></div>';
    h += '<div class="card"><h2>其他</h2>';
    if (!S.local && g.owner !== meId()) h += '<button class="btn block" data-act="leave">離開這個群組</button>';
    if (adm) h += '<button class="btn danger block" data-act="drop-group" style="margin-top:8px">刪除這個群組</button>';
    return h + '<p class="muted small">分得清 v' + VERSION + '</p></div>';
  }
  /* 幣別選項：內建＋自訂；extra＝清單外但要顯示的；withNew＝最後加「＋自訂幣別」 */
  function curOptions(curs, sel, extra, withNew) {
    return L.curList(curs, extra).map(([k, n]) => '<option value="' + esc(k) + '"' + (k === sel ? ' selected' : '') + '>' + esc(n === '自訂' ? k + '（自訂）' : k + ' ' + n) + '</option>').join('')
      + (withNew ? '<option value="__new"' + (sel === '__new' ? ' selected' : '') + '>＋ 自訂幣別…</option>' : '');
  }

  /* ---------- 記一筆 ---------- */
  function editEntry(id, preset) {
    const d = D(), c = cur(), people = d.people, old = id ? d.entries.find(e => e.id === id) : null;
    if (!people.length) return toast('先到「成員」加入一起分帳的人');
    const mine = mePerson(), first = (mine || people[0]).id;
    const e = old ? JSON.parse(JSON.stringify(old)) : Object.assign({ kind: 'expense', title: '', amount: '', currency: c, rate: 1, date: today(), cat: ((d.group.cats || [])[0] || {}).id || '', payers: { [first]: '' }, split: { mode: 'shares', parts: L.defaultParts(people) }, note: '' }, preset || {});
    if (!e.currency) e.currency = c;
    // 外幣：匯率（e.rate）和主幣別金額（e.base）兩格，填一格算另一格；src＝最後填的是哪一格，改金額時另一格跟著算
    let src = old && L.hasBase(old) ? 'base' : 'rate', newCur = false;
    const added = [];
    if (e.currency !== c) { if (!L.hasBase(e)) e.base = L.baseOf(e.amount, e.rate) || ''; }
    else e.base = '';
    const stale = old && old.bc && old.bc !== c;
    // 舊主幣別時記的外幣帳：兩格清空，要重填才存得了
    if (stale && e.currency !== c) { e.rate = ''; e.base = ''; src = 'rate'; }
    let multi = Object.keys(e.payers || {}).filter(k => L.num(e.payers[k]) > 0).length > 1;
    // 已刪除的成員還在這筆帳裡的，也要列出來
    const rows = people.slice();
    for (const k of [...Object.keys(e.payers || {}), ...Object.keys((e.split || {}).parts || {})]) if (!rows.some(p => p.id === k)) { const p = d.allPeople.find(x => x.id === k); if (p) rows.push(p); }

    const el = sheet('<div id="ee"></div>');
    const box = el.querySelector('#ee');
    const kindSeg = () => '<div class="seg" role="tablist">' + Object.entries(L.KINDS).map(([k, n]) => '<button data-k="' + k + '" class="' + (e.kind === k ? 'on' : '') + '">' + n + '</button>').join('') + '</div>';
    const curSel = () => '<select id="e-cur">' + curOptions([...((D().group || d.group).curs || []), ...added], newCur ? '__new' : e.currency, [e.currency, c], true) + '</select>';
    const pOpt = (sel) => rows.map(p => '<option value="' + esc(p.id) + '"' + (p.id === sel ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');

    function draw() {
      const amt = L.parseAmount(e.amount), isT = e.kind === 'transfer';
      let h = '<h2>' + (old ? '修改' : '記一筆') + '</h2>' + kindSeg();
      h += '<label class="f"><span>' + (isT ? '說明（可不填）' : e.kind === 'income' ? '項目（例如退押金）' : '項目') + '</span><input type="text" id="e-title" maxlength="100" value="' + esc(e.title) + '" placeholder="' + (isT ? '還錢' : e.kind === 'income' ? '退押金' : '晚餐') + '"></label>';
      h += '<div class="two"><label class="f"><span>金額</span><input type="text" id="e-amt" inputmode="decimal" value="' + esc(e.amount) + '" placeholder="0"></label><label class="f"><span>幣別</span>' + curSel() + '</label></div>';
      if (newCur) h += '<div class="two"><label class="f"><span>自訂幣別名稱（最多 10 個字）</span><input type="text" id="e-newcur" maxlength="10" placeholder="例如 點數"></label><label class="f"><span>&nbsp;</span><button class="btn" data-x="newcur">新增</button></label></div>';
      else if (e.currency !== c) {
        if (stale) h += '<div class="warnbox">這筆是主幣別還是 ' + esc(old.bc) + ' 的時候記的，沒換算到。請重填匯率或 ' + esc(c) + ' 金額再儲存。</div>';
        h += '<div class="two"><label class="f"><span>匯率：1 ' + esc(e.currency) + ' ＝ ? ' + esc(c) + '</span><input type="text" id="e-rate" inputmode="decimal" value="' + esc(e.rate == null ? '' : e.rate) + '" placeholder="例如 30"></label>'
          + '<label class="f"><span>' + esc(c) + ' 金額</span><input type="text" id="e-base" inputmode="decimal" value="' + esc(e.base == null ? '' : e.base) + '" placeholder="例如 3000"></label></div>'
          + '<p class="muted small">填匯率或 ' + esc(c) + ' 金額其中一格，另一格會自動算；存檔以 ' + esc(c) + ' 金額為準（可以填刷卡帳單上的金額）。</p>';
      }
      h += '<div class="two"><label class="f"><span>日期</span><input type="date" id="e-date" value="' + esc(e.date) + '"></label>';
      h += e.kind === 'expense' ? '<label class="f"><span>分類</span><select id="e-cat">' + (d.group.cats || []).map(x => '<option value="' + esc(x.id) + '"' + (x.id === e.cat ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '<option value=""' + (!e.cat ? ' selected' : '') + '>其他</option></select></label></div>' : '<div></div></div>';
      if (isT) {
        const from = Object.keys(e.payers)[0] || first, to = Object.keys(e.split.parts)[0] || (rows.find(p => p.id !== from) || {}).id;
        h += '<div class="two"><label class="f"><span>誰付</span><select id="t-from">' + pOpt(from) + '</select></label><label class="f"><span>給誰</span><select id="t-to">' + pOpt(to) + '</select></label></div>';
      } else {
        const pk = Object.keys(e.payers);
        h += '<label class="f"><span>' + (e.kind === 'income' ? '誰收到錢' : '誰付錢') + '</span>';
        if (!multi) h += '<select id="e-payer">' + pOpt(pk[0] || first) + '</select>';
        else h += rows.map(p => '<div class="split-row" style="grid-template-columns:1fr 120px"><span>' + esc(p.name) + '</span><input type="text" inputmode="decimal" data-pay="' + esc(p.id) + '" value="' + esc(e.payers[p.id] || '') + '" placeholder="0"></div>').join('');
        h += '</label><button class="btn sm" data-x="multi">' + (multi ? '改成一個人' : '多人' + (e.kind === 'income' ? '收到' : '付款')) + '</button>';
        h += '<label class="f"><span>怎麼分</span><div class="seg">' + Object.entries(L.MODES).map(([k, n]) => '<button data-m="' + k + '" class="' + (e.split.mode === k ? 'on' : '') + '">' + n + '</button>').join('') + '</div></label>';
        const tmp = { ...e, kind: 'expense', payers: { [rows[0].id]: e.amount } };
        const prev = L.check(tmp, rows) ? null : L.effect({ ...tmp, payers: {} });
        h += rows.map(p => {
          const on = L.num(e.split.parts[p.id]) > 0 || (e.split.parts[p.id] !== undefined && e.split.mode !== 'shares');
          return '<div class="split-row"><input type="checkbox" data-on="' + esc(p.id) + '"' + (p.id in e.split.parts ? ' checked' : '') + ' aria-label="' + esc(p.name) + '"><span>' + esc(p.name) + (p.deleted ? '（已刪除）' : '') + '</span>'
            + '<input type="text" inputmode="decimal" data-part="' + esc(p.id) + '" value="' + esc(p.id in e.split.parts ? e.split.parts[p.id] : '') + '"' + (p.id in e.split.parts ? '' : ' disabled') + ' aria-label="' + esc(L.MODES[e.split.mode]) + '">'
            + '<span class="amt">' + (prev && prev[p.id] ? L.money(-prev[p.id], c) : '') + '</span></div>';
        }).join('');
        if (e.split.mode === 'exact') { const s = Object.values(e.split.parts).reduce((a, b) => a + L.num(b), 0); h += '<p class="muted small">已分 ' + L.plain(s, e.currency) + '／' + L.plain(amt || 0, e.currency) + '</p>'; }
        if (e.split.mode === 'percent') { const s = Object.values(e.split.parts).reduce((a, b) => a + L.num(b), 0); h += '<p class="muted small">已分 ' + L.round2(s) + '%／100%</p>'; }
      }
      h += '<label class="f"><span>備註</span><textarea id="e-note" maxlength="500">' + esc(e.note || '') + '</textarea></label>';
      h += '<div class="err" id="e-err"></div><div class="actions">' + (old ? '<button class="btn danger" data-x="del">刪除</button>' : '<button class="btn" data-x="cancel">取消</button>') + '<button class="btn primary" data-x="save">儲存</button></div>';
      const focus = document.activeElement && document.activeElement.id;
      box.innerHTML = h;
      if (focus && box.querySelector('#' + focus)) { const f = box.querySelector('#' + focus); f.focus(); if (f.setSelectionRange && f.type === 'text') try { f.setSelectionRange(f.value.length, f.value.length); } catch { } }
    }
    function readTransfer() {
      const f = box.querySelector('#t-from'), t = box.querySelector('#t-to');
      if (f && t) { e.payers = { [f.value]: e.amount }; e.split = { mode: 'exact', parts: { [t.value]: e.amount } }; }
    }
    function fixSingle() {
      if (e.kind === 'transfer') return readTransfer();
      if (!multi) { const s = box.querySelector('#e-payer'); const k = s ? s.value : Object.keys(e.payers)[0] || first; e.payers = { [k]: e.amount }; }
    }
    /* 匯率、主幣別金額互算：依最後填的那格算另一格，直接改另一格的輸入框，不重畫（游標不會跳） */
    function syncFx() {
      if (e.currency === c || newCur) return;
      const set = (sel, v) => { const i = box.querySelector(sel); if (i && document.activeElement !== i) i.value = v; };
      if (src === 'rate') { const b = L.baseOf(e.amount, e.rate); e.base = b == null ? '' : b; set('#e-base', e.base); }
      else { const r = L.rateOf(e.amount, e.base); e.rate = r == null ? '' : r; set('#e-rate', e.rate); }
    }
    function pickCur(v) {
      e.currency = v; newCur = false;
      if (v === c) { e.rate = 1; e.base = ''; }
      else { e.rate = L.lastRate(D().entries, v, c) || ''; e.base = ''; src = 'rate'; syncFx(); }
      draw();
    }
    box.addEventListener('input', ev => {
      const t = ev.target;
      if (t.id === 'e-title') e.title = t.value;
      else if (t.id === 'e-amt') { e.amount = t.value; fixSingle(); syncFx(); redrawSoon(); }
      else if (t.id === 'e-rate') { e.rate = t.value; src = 'rate'; syncFx(); }
      else if (t.id === 'e-base') { e.base = t.value; src = 'base'; syncFx(); }
      else if (t.id === 'e-note') e.note = t.value;
      else if (t.dataset.pay) { e.payers[t.dataset.pay] = t.value; }
      else if (t.dataset.part) { e.split.parts[t.dataset.part] = t.value; redrawSoon(); }
    });
    let rt = null;
    const redrawSoon = () => { clearTimeout(rt); rt = setTimeout(draw, 500); };
    box.addEventListener('change', ev => {
      const t = ev.target;
      if (t.id === 'e-cur') { if (t.value === '__new') { newCur = true; draw(); const i = box.querySelector('#e-newcur'); if (i) i.focus(); } else pickCur(t.value); }
      else if (t.id === 'e-date') e.date = t.value;
      else if (t.id === 'e-cat') e.cat = t.value;
      else if (t.id === 'e-payer') { e.payers = { [t.value]: e.amount }; }
      else if (t.id === 't-from' || t.id === 't-to') readTransfer();
      else if (t.dataset.on) {
        const k = t.dataset.on;
        if (t.checked) { const p = rows.find(x => x.id === k); e.split.parts[k] = e.split.mode === 'shares' ? (L.num(p && p.share) || 1) : ''; }
        else delete e.split.parts[k];
        draw();
      }
    });
    box.addEventListener('click', async ev => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.k) {
        const was = e.kind; e.kind = b.dataset.k;
        if (e.kind === 'transfer') { const from = Object.keys(e.payers)[0] || first; e.payers = { [from]: e.amount }; e.split = { mode: 'exact', parts: { [(rows.find(p => p.id !== from) || {}).id]: e.amount } }; multi = false; }
        else if (was === 'transfer') { e.split = { mode: 'shares', parts: L.defaultParts(people) }; }
        draw();
      } else if (b.dataset.m) {
        const m = b.dataset.m, ids = Object.keys(e.split.parts); e.split.mode = m;
        const amt = L.num(e.amount);
        if (m === 'shares') ids.forEach(k => { const p = rows.find(x => x.id === k); e.split.parts[k] = L.num(p && p.share) || 1; });
        else if (m === 'percent') { const a = L.alloc(10000, ids.map(() => 1)); ids.forEach((k, i) => { e.split.parts[k] = a[i] / 100; }); }
        else { const a = L.alloc(Math.round(amt * 100), ids.map(k => L.num(e.split.parts[k]) || 1)); ids.forEach((k, i) => { e.split.parts[k] = amt ? a[i] / 100 : ''; }); }
        draw();
      } else if (b.dataset.x === 'multi') {
        multi = !multi;
        if (!multi) { const k = Object.keys(e.payers).find(x => L.num(e.payers[x]) > 0) || first; e.payers = { [k]: e.amount }; }
        draw();
      } else if (b.dataset.x === 'newcur') {
        const g = D().group || d.group, curs = [...(g.curs || []), ...added.filter(x => !(g.curs || []).includes(x))], name = (box.querySelector('#e-newcur').value || '').trim();
        const err = L.curNameErr(name, curs);
        if (err) { box.querySelector('#e-err').textContent = err; return; }
        if (curs.length >= 30) { box.querySelector('#e-err').textContent = '自訂幣別最多 30 個'; return; }
        try { await run(S.saveGroup(st.gid, { curs: [...curs, name] })); } catch { return; }
        added.push(name); box.querySelector('#e-err').textContent = ''; pickCur(name);
      } else if (b.dataset.x === 'cancel') closeSheet();
      else if (b.dataset.x === 'del') {
        closeSheet();
        await run(S.saveEntry(st.gid, old.id, null));
        toast('已刪除「' + (old.title || L.KINDS[old.kind]) + '」', '復原', () => { const { id: _, ...back } = old; run(S.saveEntry(st.gid, old.id, back), '已復原'); });
      } else if (b.dataset.x === 'save') {
        fixSingle();
        const out = { kind: e.kind, title: (e.title || '').trim(), amount: L.parseAmount(e.amount), date: L.isDate(e.date) ? e.date : today(), note: (e.note || '').trim(), at: old ? old.at || Date.now() : Date.now(), by: meId() };
        if (newCur) { box.querySelector('#e-err').textContent = '先按「新增」加入自訂幣別，或選別的幣別'; return; }
        if (e.currency !== c) {
          const amt = L.parseAmount(e.amount), base = L.num(e.base) > 0 ? L.round2(L.num(e.base)) : L.baseOf(amt, e.rate);
          if (amt > 0 && !(base > 0)) { box.querySelector('#e-err').textContent = '請填匯率或 ' + c + ' 金額'; return; }
          out.currency = e.currency; out.base = base || 0;
          out.rate = src === 'rate' && L.num(e.rate) > 0 && L.baseOf(amt, e.rate) === base ? L.round6(L.num(e.rate)) : (L.rateOf(amt, base) || 0);
        } else { out.currency = c; out.rate = 1; }
        out.bc = c;
        const num = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, L.parseAmount(v)]).filter(([, v]) => v > 0));
        out.payers = num(e.payers);
        out.split = { mode: e.kind === 'transfer' ? 'exact' : e.split.mode, parts: num(e.split.parts) };
        if (e.kind === 'expense') out.cat = e.cat || '';
        const err = L.check(out, rows);
        if (err) { box.querySelector('#e-err').textContent = err; return; }
        b.disabled = true;
        const eid = old ? old.id : L.newId(20);
        try { await run(S.saveEntry(st.gid, eid, out)); closeSheet(); toast(old ? '已更新' : '已記下'); }
        catch { b.disabled = false; }
      }
    });
    draw();
    if (!old) setTimeout(() => { const a = box.querySelector('#e-amt'); if (a) a.focus(); }, 50);
  }

  /* ---------- 成員、分類、群組 ---------- */
  function editPerson(id) {
    const d = D(), p = id ? d.people.find(x => x.id === id) : null, adm = isAdmin();
    const used = p && d.entries.some(e => (e.payers && L.num(e.payers[p.id]) > 0) || (e.split && e.split.parts && L.num(e.split.parts[p.id]) > 0));
    const el = sheet('<h2>' + (p ? '修改成員' : '新增成員') + '</h2><label class="f"><span>名字</span><input type="text" id="p-name" maxlength="40" value="' + esc(p ? p.name : '') + '"></label>'
      + '<label class="f"><span>預設份數</span><input type="text" id="p-share" inputmode="decimal" value="' + esc(p ? (p.share || 1) : 1) + '"></label>'
      + (p && p.uid && !S.local ? '<p class="muted small">已對上帳號：' + esc(p.acct || '') + '</p>' + (adm || p.uid === meId() ? '<button class="btn sm" data-x="unlink">' + (p.uid === meId() ? '這不是我（取消對上）' : '解除對上的帳號') + '</button>' : '') : '')
      + '<div class="err" id="p-err"></div><div class="actions">' + (p ? '<button class="btn danger" data-x="del">刪除</button>' : '<button class="btn" data-x="cancel">取消</button>') + '<button class="btn primary" data-x="save">儲存</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      const err = el.querySelector('#p-err');
      if (x === 'cancel') return closeSheet();
      if (x === 'unlink') { if (await confirmBox('「' + p.name + '」解除對上的帳號？帳目不會變。', '解除')) run(S.unlink(st.gid, p.id), '已解除'); return; }
      if (x === 'del') {
        if (p.uid && !adm) { err.textContent = '已經對上帳號的成員，只有管理員能刪。'; return; }
        if (!(await confirmBox(used ? '「' + p.name + '」有出現在帳目裡。刪掉後名字會從清單拿掉，但舊帳目和結餘照算，結算頁會顯示成「已刪除」。確定刪除？' : '刪除「' + p.name + '」？', '刪除', true))) return;
        return run(S.savePerson(st.gid, p.id, { deleted: true }), '已刪除');
      }
      const name = el.querySelector('#p-name').value.trim(), share = L.parseAmount(el.querySelector('#p-share').value);
      if (!name) { err.textContent = '要填名字'; return; }
      if (!(share > 0) || share > 100) { err.textContent = '份數要大於 0（最多 100）'; return; }
      if (d.people.some(q => q.name === name && q.id !== (p && p.id))) { err.textContent = '已經有同名的成員'; return; }
      closeSheet();
      if (p) run(S.savePerson(st.gid, p.id, { name, share }), '已更新');
      else run(S.savePerson(st.gid, L.newId(20), { name, share, uid: null, order: d.people.length, at: Date.now() }), '已新增');
    });
    setTimeout(() => el.querySelector('#p-name').focus(), 50);
  }

  function newGroup() {
    const el = sheet('<h2>新群組</h2><label class="f"><span>群組名稱</span><input type="text" id="n-name" maxlength="60" placeholder="例如 東京五天、302 室友"></label>'
      + '<label class="f"><span>你的名字（在這個群組裡顯示）</span><input type="text" id="n-me" maxlength="40" value="' + esc(S.local ? '' : S.me().name) + '" placeholder="例如 小明"></label>'
      + '<label class="f"><span>主幣別（結算用，之後可以在設定改）</span><select id="n-cur">' + curOptions([], 'TWD', null, true) + '</select></label>'
      + '<label class="f hidden" id="n-newcur-f"><span>自訂幣別名稱（最多 10 個字）</span><input type="text" id="n-newcur" maxlength="10" placeholder="例如 點數"></label>'
      + '<div class="err" id="n-err"></div><div class="actions"><button class="btn" data-x="cancel">取消</button><button class="btn primary" data-x="ok">建立</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'cancel') return closeSheet();
      const name = el.querySelector('#n-name').value.trim(), me = el.querySelector('#n-me').value.trim();
      if (!name) { el.querySelector('#n-err').textContent = '要填群組名稱'; return; }
      if (!me) { el.querySelector('#n-err').textContent = '要填你的名字'; return; }
      let currency = el.querySelector('#n-cur').value, curs = [];
      if (currency === '__new') {
        currency = el.querySelector('#n-newcur').value.trim();
        const err = L.curNameErr(currency, []);
        if (err) { el.querySelector('#n-err').textContent = err; return; }
        curs = [currency];
      }
      ev.target.disabled = true;
      try { const gid = await run(S.createGroup({ name, currency, myName: me, curs })); closeSheet(); go(gid, 'people'); toast('群組建好了，接著加入一起分帳的人'); }
      catch { ev.target.disabled = false; }
    });
    el.querySelector('#n-cur').addEventListener('change', ev => { el.querySelector('#n-newcur-f').classList.toggle('hidden', ev.target.value !== '__new'); });
    setTimeout(() => el.querySelector('#n-name').focus(), 50);
  }

  function editCat(i) {
    const g = D().group, cats = (g.cats || []).slice(), c = i == null ? null : cats[i];
    const el = sheet('<h2>' + (c ? '修改分類' : '新增分類') + '</h2><label class="f"><span>名稱</span><input type="text" id="c-name" maxlength="20" value="' + esc(c ? c.name : '') + '"></label><div class="err" id="c-err"></div><div class="actions">'
      + (c ? '<button class="btn danger" data-x="del">刪除</button>' : '<button class="btn" data-x="cancel">取消</button>') + '<button class="btn primary" data-x="save">儲存</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'cancel') return closeSheet();
      if (x === 'del') { if (!(await confirmBox('刪除分類「' + c.name + '」？用到它的帳目會顯示成「其他」。', '刪除', true))) return; cats.splice(i, 1); return run(S.saveGroup(st.gid, { cats }), '已刪除'); }
      const name = el.querySelector('#c-name').value.trim();
      if (!name) { el.querySelector('#c-err').textContent = '要填名稱'; return; }
      if (cats.some((q, j) => q.name === name && j !== i)) { el.querySelector('#c-err').textContent = '已經有這個分類'; return; }
      if (cats.length >= 50 && !c) { el.querySelector('#c-err').textContent = '分類最多 50 個'; return; }
      if (c) cats[i] = { ...c, name }; else cats.push({ id: 'c' + L.newId(8), name });
      closeSheet(); run(S.saveGroup(st.gid, { cats }), '已儲存');
    });
    setTimeout(() => el.querySelector('#c-name').focus(), 50);
  }

  function editCur() {
    const g = D().group, curs = g.curs || [];
    const el = sheet('<h2>新增自訂幣別</h2><label class="f"><span>名稱（最多 10 個字）</span><input type="text" id="cu-name" maxlength="10" placeholder="例如 點數、代幣"></label><p class="muted small">自訂幣別一律算到小數 2 位；記帳時選它，再填匯率或主幣別金額。</p><div class="err" id="cu-err"></div><div class="actions"><button class="btn" data-x="cancel">取消</button><button class="btn primary" data-x="save">新增</button></div>');
    el.addEventListener('click', ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'cancel') return closeSheet();
      const name = el.querySelector('#cu-name').value.trim(), err = L.curNameErr(name, curs);
      if (err) { el.querySelector('#cu-err').textContent = err; return; }
      if (curs.length >= 30) { el.querySelector('#cu-err').textContent = '自訂幣別最多 30 個'; return; }
      closeSheet(); run(S.saveGroup(st.gid, { curs: [...curs, name] }), '已新增');
    });
    setTimeout(() => el.querySelector('#cu-name').focus(), 50);
  }

  /* 有帳目時改主幣別：管理員填「1 舊主幣別＝? 新主幣別」，每筆帳照它換算 */
  function rebaseSheet(name, to) {
    const d = D(), from = d.group.currency, n = d.entries.length;
    const r = L.lastRate(d.entries, to, from), guess = r ? L.round6(1 / r) : '';
    const el = sheet('<h2>主幣別改成 ' + esc(to) + '</h2><p>' + n + ' 筆帳會照下面的匯率，從 ' + esc(from) + ' 換成 ' + esc(to) + '。原幣金額不變；用 ' + esc(to) + ' 記的帳直接用原本的金額。</p>'
      + '<label class="f"><span>匯率：1 ' + esc(from) + ' ＝ ? ' + esc(to) + '</span><input type="text" id="rb-rate" inputmode="decimal" value="' + esc(guess) + '" placeholder="例如 4.8"></label>'
      + (guess ? '<p class="muted small">先帶入最近一筆 ' + esc(to) + ' 帳的匯率，可以改。</p>' : '')
      + '<p class="muted small">換算時請其他人先別記帳；萬一有人離線時記了，那筆會標「要確認匯率」。</p>'
      + '<div class="err" id="rb-err"></div><div class="actions"><button class="btn" data-x="cancel">取消</button><button class="btn primary" data-x="ok">換算並儲存</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'cancel') return closeSheet();
      const k = L.parseAmount(el.querySelector('#rb-rate').value);
      if (!(k > 0)) { el.querySelector('#rb-err').textContent = '匯率要大於 0'; return; }
      ev.target.disabled = true;
      const items = L.rebase(D().entries, from, to, k);
      try { await run(S.rebase(st.gid, { name, currency: to }, items)); closeSheet(); toast('已換成 ' + to + '（' + items.length + ' 筆）'); }
      catch { ev.target.disabled = false; }
    });
    setTimeout(() => { const i = el.querySelector('#rb-rate'); if (i) i.focus(); }, 50);
  }

  function roleSheet(u) {
    const g = D().group, nm = (g.names || {})[u] || '帳號', r = g.access[u];
    const el = sheet('<h2>' + esc(nm) + '</h2><p class="muted small">目前：' + (r === 'admin' ? '管理員' : '可編輯') + '</p><div class="actions" style="flex-direction:column">'
      + '<button class="btn" data-x="' + (r === 'admin' ? 'edit' : 'admin') + '">' + (r === 'admin' ? '改成可編輯' : '改成管理員（可以邀請、同意認領、刪群組）') + '</button>'
      + '<button class="btn danger" data-x="kick">移出群組</button><button class="btn" data-x="cancel">取消</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      closeSheet();
      if (x === 'admin' || x === 'edit') run(S.setRole(st.gid, u, x), '已更新');
      else if (x === 'kick' && await confirmBox('把「' + nm + '」移出群組？他對上的名字和帳目會留著。', '移出', true)) {
        const p = D().people.find(q => q.uid === u);
        await run(S.setRole(st.gid, u, null), '已移出');
        if (p) S.unlink(st.gid, p.id).catch(() => { });
      }
    });
  }

  function invitesSheet() {
    const d = D();
    const el = sheet('<h2>已發出的邀請連結</h2><ul class="list">' + d.invites.map(v => '<li><div class="grow">' + (v.pid ? '個人：' + esc(pname(v.pid)) : '群組連結') + '</div><button class="btn sm" data-copy="' + esc(v.id) + '">複製</button><button class="btn sm danger" data-drop="' + esc(v.id) + '">停用</button></li>').join('')
      + '</ul><p class="muted small">停用後，這個連結就不能再用來加入。已經加入的人不受影響。</p><div class="actions"><button class="btn" data-x="close">關閉</button></div>');
    el.addEventListener('click', ev => {
      const t = ev.target;
      if (t.dataset.copy) copy(linkOf(st.gid, t.dataset.copy), '已複製');
      else if (t.dataset.drop) { run(S.dropInvite(st.gid, t.dataset.drop), '已停用'); t.closest('li').remove(); }
      else if (t.dataset.x) closeSheet();
    });
  }

  /* ---------- 邀請連結 ---------- */
  async function showJoin(gid, tok) {
    chrome('加入群組', false);
    const v = $('#view');
    v.innerHTML = '<div class="hero"><p class="muted">讀取邀請…</p></div>';
    let info = null;
    try { info = await S.inviteInfo(gid, tok); } catch { }
    if (!info) { sessionStorage.removeItem(JOIN); v.innerHTML = '<div class="card"><p>這個邀請連結已經停用或不存在，請跟邀請你的人要一個新的。</p><button class="btn" data-act="home">回群組列表</button></div>'; return; }
    v.innerHTML = '<div class="card"><h2>加入「' + esc(info.gname) + '」</h2>' + (info.pid ? '<p>加入後，帳目上的「<b>' + esc(info.pname) + '</b>」就是你（' + esc(S.me().name) + '）。</p>' : '<p>加入後，選你在群組裡的名字（要管理員同意）。</p>')
      + '<div class="row"><button class="btn" data-act="join-no">不要</button><button class="btn primary" data-act="join-yes" data-g="' + esc(gid) + '" data-t="' + esc(tok) + '" data-p="' + esc(info.pid || '') + '">加入</button></div></div>';
  }
  async function doJoin(gid, tok, pid) {
    sessionStorage.removeItem(JOIN);
    try {
      await S.join(gid, tok);
      if (pid) await S.claimByInvite(gid, pid, tok).catch(() => toast('這個名字已經有人對上了，請在群組裡選別的名字或新增自己。'));
      go(gid, 'entries'); toast('已加入');
    } catch (e) { toast(why(e)); go(null); }
  }

  /* ---------- 點擊 ---------- */
  document.addEventListener('click', async ev => {
    const b = ev.target.closest('[data-act]'); if (!b) return;
    const a = b.dataset.act, id = b.dataset.id, d = D();
    switch (a) {
      case 'signin': { b.disabled = true; const m = await S.signIn(); b.disabled = false; if (m) { st.info.msg = m; render(); } break; }
      case 'local': S.enterLocal(); break;
      case 'leave-local': S.leaveLocal(); break;
      case 'home': go(null); break;
      case 'open': go(id); break;
      case 'new-group': newGroup(); break;
      case 'tab': go(st.gid, b.dataset.tab); break;
      case 'edit': editEntry(id); break;
      case 'person': editPerson(id); break;
      case 'add-person': editPerson(null); break;
      case 'paid': {
        const tr = L.settle(L.balances(d.entries, d.allPeople), d.people.map(p => p.id))[+b.dataset.i]; if (!tr) break;
        const amt = tr.cents / 100;
        if (!(await confirmBox(pname(tr.from) + ' 已經付給 ' + pname(tr.to) + ' ' + L.money(tr.cents, cur()) + ' ' + cur() + '？', '記為已還'))) break;
        run(S.saveEntry(st.gid, L.newId(20), { kind: 'transfer', title: '還錢', amount: amt, currency: cur(), rate: 1, date: today(), payers: { [tr.from]: amt }, split: { mode: 'exact', parts: { [tr.to]: amt } }, note: '', at: Date.now(), by: meId() }), '已記下還錢');
        break;
      }
      case 'claim': run(S.requestClaim(st.gid, id), '已送出申請，等管理員同意'); break;
      case 'claim-cancel': run(S.requestClaim(st.gid, id, true), '已取消'); break;
      case 'add-me': editPersonSelf(); break;
      case 'approve': run(S.approve(st.gid, id, true), '已同意'); break;
      case 'deny': run(S.approve(st.gid, id, false), '已拒絕'); break;
      case 'invite-group': try { const t = await run(S.makeInvite(st.gid, null)); shareLink('加入「' + d.group.name + '」一起分帳', linkOf(st.gid, t)); } catch { } break;
      case 'invite-person': try { const p = d.people.find(x => x.id === id); const t = await run(S.makeInvite(st.gid, id)); shareLink(p.name + '，加入「' + d.group.name + '」一起分帳', linkOf(st.gid, t)); } catch { } break;
      case 'invites': invitesSheet(); break;
      case 'role': roleSheet(b.dataset.u); break;
      case 'save-group': {
        const name = $('#g-name').value.trim(), currency = $('#g-cur').value;
        if (!name) return toast('要填名稱');
        if (currency === d.group.currency || !d.entries.length) { run(S.saveGroup(st.gid, { name, currency }), '已儲存'); break; }
        rebaseSheet(name, currency); break;
      }
      case 'cur-add': editCur(); break;
      case 'cur-del': {
        const curs = (d.group.curs || []).slice(), i = +b.dataset.i, c = curs[i]; if (c == null) break;
        if (c === d.group.currency) { toast('「' + c + '」是主幣別，先把主幣別換成別的再刪'); break; }
        if (!(await confirmBox('刪除自訂幣別「' + c + '」？已經用它記的帳照樣顯示原本的名稱。', '刪除', true))) break;
        curs.splice(i, 1); run(S.saveGroup(st.gid, { curs }), '已刪除'); break;
      }
      case 'cat-add': editCat(null); break;
      case 'cat-edit': editCat(+b.dataset.i); break;
      case 'cat-up': case 'cat-down': {
        const cats = (d.group.cats || []).slice(), i = +b.dataset.i, j = a === 'cat-up' ? i - 1 : i + 1;
        if (j < 0 || j >= cats.length) break;
        [cats[i], cats[j]] = [cats[j], cats[i]]; run(S.saveGroup(st.gid, { cats })); break;
      }
      case 'excel': {
        const label = b.textContent;
        b.disabled = true; b.textContent = '準備中…';
        try { const f = await X.exportFile(d); download(f.name, f.blob); toast('已下載 ' + f.name); }
        catch (e) { toast(why(e)); }
        b.disabled = false; b.textContent = label; break;
      }
      case 'leave': if (await confirmBox('離開「' + d.group.name + '」？之後要再加入，得請管理員給你新的邀請連結。', '離開', true)) { const p = mePerson(); if (p) await S.unlink(st.gid, p.id).catch(() => { }); await run(S.leave(st.gid), '已離開'); go(null); } break;
      case 'drop-group': if (await confirmBox('刪除「' + d.group.name + '」？所有成員都看不到這個群組了，刪了不能復原。建議先下載 Excel 留底。', '刪除群組', true)) { await run(S.dropGroup(st.gid), '已刪除'); go(null); } break;
      case 'move-local': {
        if (!(await confirmBox('把這台裝置的 ' + S.localCount() + ' 個本機群組搬進帳號？搬完可以選擇要不要清掉本機的。', '搬進帳號'))) break;
        b.disabled = true;
        try { await S.moveLocal((n, all) => { b.textContent = '搬移中 ' + n + '/' + all; }); toast('搬好了'); if (await confirmBox('要清掉這台裝置裡本機模式的資料嗎？（帳號裡已經有一份）', '清掉')) S.clearLocal(); else localStorage.setItem('es-move-skip', '1'); render(); }
        catch (e) { toast(why(e)); b.disabled = false; }
        break;
      }
      case 'skip-move': localStorage.setItem('es-move-skip', '1'); render(); break;
      case 'join-yes': b.disabled = true; doJoin(b.dataset.g, b.dataset.t, b.dataset.p); break;
      case 'join-no': sessionStorage.removeItem(JOIN); go(null); route(); break;
    }
  });
  function editPersonSelf() {
    const d = D(), name = S.me().name;
    const el = sheet('<h2>新增我</h2><label class="f"><span>在這個群組裡的名字</span><input type="text" id="s-name" maxlength="40" value="' + esc(name) + '"></label><div class="err" id="s-err"></div><div class="actions"><button class="btn" data-x="cancel">取消</button><button class="btn primary" data-x="ok">新增</button></div>');
    el.addEventListener('click', ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'cancel') return closeSheet();
      const n = el.querySelector('#s-name').value.trim();
      if (!n) { el.querySelector('#s-err').textContent = '要填名字'; return; }
      if (d.people.some(p => p.name === n)) { el.querySelector('#s-err').textContent = '已經有同名的成員；是你的話，請用上面的名字申請認領'; return; }
      closeSheet();
      run(S.savePerson(st.gid, L.newId(20), { name: n, share: 1, uid: meId(), acct: S.me().name, order: d.people.length, at: Date.now() }), '已新增');
    });
  }
  function download(name, blob) {
    const a = document.createElement('a'), url = URL.createObjectURL(blob);
    a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  $('#tabs').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) go(st.gid, b.dataset.tab); });
  $('#back').addEventListener('click', () => go(null));
  $('#fab').addEventListener('click', () => editEntry(null));
  $('#acct').addEventListener('click', () => {
    const m = S.me();
    const el = sheet('<h2>帳號</h2>' + (S.local ? '<p>本機模式（沒有登入）</p>' + (S.cloudReady() ? '<button class="btn block" data-x="leave-local">改用 Google 登入</button>' : '') : '<p>' + esc(m.name) + '<br><span class="muted small">' + esc(m.email || '') + '</span></p><button class="btn block" data-x="out">登出</button><p class="muted small">登出時會清掉這台裝置存著的資料，雲端的不會不見。</p>')
      + '<div class="actions"><button class="btn" data-x="close">關閉</button></div>');
    el.addEventListener('click', ev => { const x = ev.target.dataset && ev.target.dataset.x; if (x === 'close') closeSheet(); if (x === 'out') S.signOut(); if (x === 'leave-local') S.leaveLocal(); });
  });
  window.addEventListener('hashchange', route);
  window.addEventListener('online', () => syncLabel());
  window.addEventListener('offline', () => syncLabel());
  function syncLabel() { $('#sync').textContent = navigator.onLine === false ? '離線' : st.pending ? '上傳中…' : ''; }

  // 有視窗開著時先不重畫，關掉後再補
  let pendingRender = false;
  S.start({
    state(s, info) { st.auth = s; st.info = info || {}; route(); },
    groups(list) { st.groups = list; if (!st.gid) render(); else if (!list.some(g => g.id === st.gid) && st.d) render(); },
    group(gid, data) { if (gid !== st.gid) return; st.d = data; if (!$('#sheet-root').firstChild) render(); else pendingRender = true; },
    pending(n) { st.pending = n; syncLabel(); },
    error(e, where) { if (e && e.code === 'permission-denied' && where === 'group') { toast('你已經不在這個群組了'); go(null); } else if (where === 'late') toast('有一筆沒有存成功：' + why(e)); }
  });
  new MutationObserver(() => { if (!$('#sheet-root').firstChild && pendingRender) { pendingRender = false; render(); } }).observe($('#sheet-root'), { childList: true });
  syncLabel();

  /* 離線與更新（PWA） */
  if ('serviceWorker' in navigator && !window.SW_OFF) {
    navigator.serviceWorker.register('sw.js').then(reg => {
      const ask = w => { $('#update').style.display = 'block'; $('#update').onclick = () => w.postMessage('skip'); };
      if (reg.waiting && navigator.serviceWorker.controller) ask(reg.waiting);
      reg.addEventListener('updatefound', () => { const w = reg.installing; w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) ask(w); }); });
    }).catch(() => { });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
  }
  window.__app = { st, VERSION };
})();
