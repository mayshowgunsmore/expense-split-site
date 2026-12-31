/* 畫面操作。路由用網址的 #：
   ''                 首頁（群組列表）
   #sys               系統設定（帳號、版本與更新、分享網站）
   #g/<群組>/<分頁>    群組（entries 帳目、settle 結算、stats 統計、people 成員、settings 設定）
   #join/<群組>/<碼>   邀請連結 */
(() => {
  'use strict';
  const VERSION = '1.3.0';
  const BUILT = '2026-12-31 12:37'; // 上架時間（台灣時間到分鐘），上架工具 tools/pages/publish.sh 會填；空的＝還沒上架的開發版
  const L = window.L, S = window.Store, X = window.X;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); };

  // gone＝已刪除的群組；gotGroups＝群組清單拿到了；link＝連得上資料庫；join＝正在看的邀請；form＝設定頁有打到一半的字
  // order＝首頁群組的排序；sys＝正在看系統設定
  const st = { auth: null, info: {}, groups: [], gone: [], gotGroups: false, gid: null, tab: 'entries', d: null, pending: 0, link: true, join: null, claim: null, form: false, order: null, sys: false };
  const F0 = () => ({ q: '', who: '', cat: '', mon: '', n: 150 }); // 帳目的搜尋和篩選；n＝先顯示幾筆
  st.f = F0();
  let late = false; // 開著表單時資料有變：關掉後再補畫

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
    if (c === 'unavailable') return '連不上，請檢查網路後再試一次。';
    if (c === 'left') return '他已經離開這個群組了，請選別人。';
    return (e && e.message) || '存檔沒有成功，請再試一次。';
  }
  /* 要新版資料庫規則才能做的事：移交、永久清除（v1.2）、群組排序存進帳號（v1.3） */
  const ruleWhy = (e, v) => e && e.code === 'permission-denied' ? '沒有成功，可能是資料庫規則還沒更新到 ' + (v || 'v1.2') + '，請告訴網站擁有者。' : why(e);
  const run = (p, ok) => Promise.resolve(p).then(v => { if (ok) toast(ok); return v; }, e => { toast(why(e)); throw e; });

  /* ---------- 網址和返回鍵 ----------
     網址的 # 記著現在在哪一頁。開表單時多放一格紀錄：手機按返回只會關表單，不會離開群組。 */
  const Nav = (() => {
    let guard = false, wait = null, done = null;
    const url = h => location.pathname + location.search + (h ? '#' + h : '');
    const end = () => { const f = done; wait = done = null; if (f) f(); };
    const o = {
      onBack: null,
      get: () => location.hash.replace(/^#/, ''),
      run: f => wait ? wait.then(f) : f(), // 正在退掉多放的那一格時，等退完再動
      push: h => history.pushState({ es: 1 }, '', url(h)),
      replace: h => history.replaceState(history.state, '', url(h)),
      pushed: () => !!(history.state && history.state.es),
      back: () => history.back(),
      guard: () => o.run(() => { if (!guard) { history.pushState({ ...history.state, guard: 1 }, '', location.href); guard = true; } }),
      unguard() {
        if (!guard) return;
        guard = false; wait = new Promise(r => { done = r; });
        const my = done; setTimeout(() => { if (done === my) end(); }, 500);
        history.back();
      }
    };
    window.addEventListener('popstate', () => { if (done) end(); else if (guard) { guard = false; o.onBack(); } });
    return o;
  })();

  /* ---------- 表單和確認視窗 ---------- */
  const sheetEl = () => $('#sheet-root').firstChild, askEl = () => $('#ask-root').firstChild;
  let dirty = false, askDone = null; // dirty＝表單裡有打過字
  function sheet(html, onReady) {
    const root = $('#sheet-root');
    root.innerHTML = '<div class="sheet-bg"><div class="sheet" role="dialog" aria-modal="true">' + html + '</div></div>';
    const bg = root.firstChild;
    dirty = false; $('#toast').style.display = 'none'; // 剛剛的提示還沒消失的話先收掉，不然會蓋住表單的按鈕
    bg.addEventListener('click', e => { if (e.target === bg) leaveSheet(); });
    for (const t of ['input', 'change']) bg.addEventListener(t, e => { if (e.target.type !== 'radio') dirty = true; });
    Nav.guard();
    if (onReady) onReady(bg.firstChild);
    return bg.firstChild;
  }
  const closeSheet = () => { $('#sheet-root').innerHTML = ''; dirty = false; if (!askEl()) Nav.unguard(); };
  /* 點到外面、按返回、按 Esc：打過字就先問，不會一碰就不見 */
  async function leaveSheet() {
    if (!sheetEl() || askEl()) return;
    if (dirty && !(await confirmBox('剛剛填的還沒儲存，要放棄嗎？', '放棄', true, '繼續填'))) return;
    closeSheet();
  }
  const closeAsk = v => { const f = askDone; $('#ask-root').innerHTML = ''; askDone = null; if (!sheetEl()) Nav.unguard(); if (f) f(v); };
  /* 確認視窗，疊在表單上面：按確定＝true、按另一顆＝false、點到外面或按返回＝null */
  function confirmBox(msg, yes, danger, no) {
    if (askEl()) closeAsk(null);
    return new Promise(res => {
      askDone = res;
      $('#ask-root').innerHTML = '<div class="sheet-bg ask"><div class="sheet" role="alertdialog" aria-modal="true"><p style="white-space:pre-line">' + esc(msg) + '</p><div class="actions"><button class="btn" data-x="no">' + esc(no || '取消') + '</button><button class="btn ' + (danger ? 'danger' : 'primary') + '" data-x="yes">' + esc(yes || '確定') + '</button></div></div></div>';
      const bg = askEl();
      bg.addEventListener('click', e => { if (e.target === bg) closeAsk(null); else if (e.target.dataset.x) closeAsk(e.target.dataset.x === 'yes'); });
      Nav.guard();
    });
  }
  Nav.onBack = () => {
    if (askEl()) { closeAsk(null); if (sheetEl()) Nav.guard(); return; }
    if (!sheetEl()) return Nav.back();
    if (dirty) Nav.guard(); // 還要問，表單先留著
    leaveSheet();
  };
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { if (askEl()) closeAsk(null); else leaveSheet(); }
    else if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('li.tap')) { e.preventDefault(); e.target.click(); }
  });

  const D = () => st.d || { group: null, people: [], entries: [], invites: [], allPeople: [] };
  const cur = () => (D().group && D().group.currency) || 'TWD';
  const meId = () => S.me().uid;
  const mePerson = () => D().people.find(p => p.uid && p.uid === meId());
  const isAdmin = () => S.local || (D().group && D().group.access && D().group.access[meId()] === 'admin');
  const pname = id => { const p = D().allPeople.find(x => x.id === id); return p ? p.name : '（已刪除）'; };
  const catName = id => { const c = ((D().group || {}).cats || []).find(x => x.id === id); return c ? c.name : '其他'; };
  const roleName = (g, u) => u === g.owner ? '建立者' : (g.access || {})[u] === 'admin' ? '管理員' : '可編輯'; // 建立者一定也是管理員
  const goneGroups = () => st.gone.filter(g => S.local || ((g.access || {})[meId()] === 'admin' && (!g.purge || g.owner === meId()))).sort((a, b) => (b.delAt || 0) - (a.delAt || 0));
  const pick = (name, v, title, note, on) => '<label class="pick"><input type="radio" name="' + name + '" value="' + esc(v) + '"' + (on ? ' checked' : '') + '><span>' + esc(title) + '<span class="muted small">' + esc(note) + '</span></span></label>';
  const when = t => { const x = new Date(t), p = n => String(n).padStart(2, '0'); return t ? (x.getMonth() + 1) + '/' + x.getDate() + ' ' + p(x.getHours()) + ':' + p(x.getMinutes()) : ''; };
  const acctName = u => { const p = u && D().allPeople.find(x => x.uid === u); return p ? p.name : ((D().group || {}).names || {})[u] || ''; };
  // openExternalBrowser=1：在 LINE 裡點會直接用 Safari 或 Chrome 開（LINE 官方參數），其他地方沒有作用
  const linkOf = (gid, tok) => location.origin + location.pathname + '?openExternalBrowser=1#join/' + gid + '/' + tok;

  async function copy(text, okMsg) {
    try { await navigator.clipboard.writeText(text); toast(okMsg || '已複製'); }
    catch { sheet('<h2>複製這段</h2><textarea readonly style="min-height:90px">' + esc(text) + '</textarea><div class="actions"><button class="btn primary" data-x="ok">好</button></div>', el => { el.querySelector('textarea').select(); el.addEventListener('click', e => { if (e.target.dataset.x) closeSheet(); }); }); }
  }
  async function shareLink(title, url) {
    if (navigator.share) { try { await navigator.share({ title, text: title, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    copy(url, '連結已複製，貼給對方就好');
  }

  /* ---------- 路由 ---------- */
  const TABS = ['entries', 'settle', 'stats', 'people', 'settings'];
  /* 邀請碼一直留在網址裡，加入或按「不要」才拿掉：LINE 這類 App 的內建瀏覽器不能用 Google 登入，
     要換到 Safari 或 Chrome，網址裡沒有邀請碼的話，換過去邀請就不見了 */
  const invited = () => { const h = Nav.get().split('/'); return h[0] === 'join' && h[1] && h[2] ? { gid: h[1], tok: h[2] } : null; };
  function route() {
    const h = Nav.get().split('/'), inv = invited();
    if (st.auth !== 'in') return render();
    if (inv && !S.local) return st.join && st.join.gid === inv.gid && st.join.tok === inv.tok ? render() : startJoin(inv);
    st.join = null;
    st.sys = h[0] === 'sys';
    const gid = h[0] === 'g' && h[1] ? h[1] : null;
    if (gid !== st.gid) { st.gid = gid; st.d = null; st.f = F0(); if (sheetEl()) closeSheet(); S.open(gid); }
    if (gid) st.tab = TABS.includes(h[2]) ? h[2] : 'entries';
    render();
  }
  const go = (gid, tab) => Nav.run(() => {
    const at = Nav.get().split('/');
    if (!gid && (at[0] === 'g' || at[0] === 'sys') && Nav.pushed()) return Nav.back(); // 從首頁點進來的，退一格就是首頁
    const h = gid ? 'g/' + gid + '/' + (tab || 'entries') : '';
    if (gid && !(at[0] === 'g' && at[1] === gid)) Nav.push(h); else Nav.replace(h); // 換分頁不多留紀錄，按一次返回就回列表
    route();
  });

  /* ---------- 畫面 ---------- */
  function chrome(title, inGroup, bare) { // bare＝已刪除的群組、系統設定：只留「回首頁」
    $('#title').textContent = title;
    $('#back').classList.toggle('hidden', !inGroup);
    $('#tabs').classList.toggle('hidden', !inGroup || !!bare);
    $('#fab').classList.toggle('hidden', !(inGroup && !bare && st.tab === 'entries' && D().group));
    $('#acct').classList.toggle('hidden', st.auth !== 'in' || !!inGroup); // 「系統設定」只在首頁
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === st.tab));
  }
  function render() {
    const v = $('#view');
    st.form = late = false;
    if (st.auth === 'loading' || st.auth == null) { chrome('分得清', false); v.innerHTML = '<div class="hero"><p class="muted">載入中…</p></div>'; return; }
    if (st.auth === 'out') { chrome('分得清', false); v.innerHTML = loginHtml(); return; }
    if (st.join) { chrome('加入群組', false); v.innerHTML = joinHtml(); return; }
    if (!st.gid && st.sys) { chrome('系統設定', true, true); v.innerHTML = sysHtml(); return; }
    if (!st.gid) { chrome('分得清', false); v.innerHTML = homeHtml(); return; }
    const g = D().group;
    if (!g) {
      chrome('群組', true);
      const fresh = st.fresh && st.fresh.gid === st.gid && Date.now() - st.fresh.at < 8000; // 剛加入：群組清單晚一點才會更新，先寫載入中
      v.innerHTML = !st.link ? '<div class="card"><p>連不上資料庫，還看不到這個群組。連上後會自動出現。</p></div>'
        : st.gotGroups && !fresh && !st.groups.some(x => x.id === st.gid) ? '<div class="card"><p>找不到這個群組，可能已經被刪除，或你不在這個群組裡。</p><button class="btn" data-act="home">回首頁</button></div>' : '<div class="hero"><p class="muted">載入中…</p></div>';
      return;
    }
    if (g.deleted) {
      const can = isAdmin() && !g.purge;
      chrome(g.name, true, true);
      v.innerHTML = '<div class="card tape"><h2>這個群組已經刪除了</h2><p>' + (g.purge ? '建立者正在永久清除，救不回來了。' : can ? '帳目和成員都還在，救回就能繼續用。' : '帳目還在，要繼續用請管理員救回。') + '</p><div class="row"><button class="btn" data-act="home">回首頁</button>' + (can ? '<button class="btn primary" data-act="g-revive">救回</button>' : '') + '</div></div>';
      return;
    }
    chrome(g.name, true);
    v.innerHTML = ({ entries: entriesHtml, settle: settleHtml, stats: statsHtml, people: peopleHtml, settings: settingsHtml })[st.tab]();
  }

  /* App 裡的內建瀏覽器（不能用 Google 登入）：回傳 App 名稱，不是就回傳空字串 */
  function inApp() {
    const u = navigator.userAgent;
    for (const [re, n] of [[/Line\//i, 'LINE'], [/Instagram/i, 'Instagram'], [/Barcelona/i, 'Threads'], [/MicroMessenger/i, '微信'], [/FBAN|FBAV|FB_IAB|Messenger/i, 'Facebook、Messenger']]) if (re.test(u)) return n;
    if (/; wv\)/.test(u)) return '這個 App';
    // iPhone、iPad 的內建瀏覽器沒有「Safari/」字樣；從主畫面打開的也沒有，但那個不算
    return /iPhone|iPad|iPod/.test(u) && /AppleWebKit/.test(u) && !/Safari\//.test(u) && !navigator.standalone ? '這個 App' : '';
  }
  /* iPhone、iPad 的瀏覽器和 Mac 的 Safari：超過 7 天沒打開網站，會自動清掉網站存的資料；加到主畫面的不會 */
  function shortKeep() {
    const u = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1);
    return !navigator.standalone && (ios || (/Macintosh/.test(u) && /Safari\//.test(u) && !/Chrome|Chromium|Edg|Firefox/.test(u)));
  }
  function loginHtml() {
    const cloud = st.info.cloud, app = inApp(), inv = invited();
    return '<div class="hero"><img class="logo" src="icon-192.png" alt=""><h2><mark>分得清</mark></h2><p class="muted">旅行、聚餐、室友、社團的多人分帳</p></div>'
      + (inv ? '<div class="card"><b>你收到一個群組邀請。</b><p class="muted small">先用 Google 登入，登入後會帶你加入。</p></div>' : '')
      + (app ? '<div class="warnbox"><b>' + app + ' 裡面不能用 Google 登入，要改用 Safari 或 Chrome 打開。</b>'
        + (app === 'LINE' ? '<a class="btn primary block" href="' + esc(location.origin + location.pathname + '?openExternalBrowser=1&r=' + Date.now() + location.hash) + '">用瀏覽器打開</a>' : '')
        + '<button class="btn block" data-act="copy-url">複製' + (inv ? '邀請連結' : '網址') + '</button><p class="small" style="margin:8px 0 0">複製後打開 Safari 或 Chrome，貼到最上面的網址列。</p></div>' : '')
      + '<div class="card tape">'
      + (cloud ? '<button class="btn primary block" data-act="signin">用 Google 登入</button><p class="muted small">登入後資料跟著帳號走，換手機也在；可以邀請朋友一起記。</p>'
        : '<p class="muted small">這個網站還沒接上雲端資料庫，目前只能用本機模式。</p>')
      + (st.info.msg ? '<p class="err">' + esc(st.info.msg) + '</p>' : '')
      + (inv ? '' : '<button class="btn block" data-act="local" style="margin-top:8px">先在這台試用（本機模式）</button><p class="muted small">本機模式不用登入，資料只存在這台裝置的瀏覽器，不能邀請別人；之後登入可以搬進帳號。' + (shortKeep() ? '這台的瀏覽器超過 7 天沒打開這個網站，就會自動清掉，只適合先試試看。' : '') + '</p>')
      + '</div><p class="muted small" style="text-align:center">v' + VERSION + '</p>';
  }

  /* 首頁群組的順序：自己排過的照排；還沒排進去的（新建、剛加入）放最上面，新的在前 */
  function sorted() {
    const o = st.order || [], at = id => o.indexOf(id);
    return st.groups.slice().sort((a, b) => {
      const x = at(a.id), y = at(b.id);
      if (x < 0 || y < 0) return x < 0 && y < 0 ? (b.at || 0) - (a.at || 0) : x < 0 ? -1 : 1;
      return x - y;
    });
  }
  function homeHtml() {
    let h = '';
    if (S.local && invited()) h += '<div class="card"><b>你收到一個群組邀請。</b><p class="muted small">本機模式不能加入群組，要改用 Google 登入。這台原本記的帳會留著，登入後可以搬進帳號。</p><div class="row"><button class="btn sm" data-act="join-no">不要</button><button class="btn primary sm" data-act="leave-local">登入並加入</button></div></div>';
    if (S.local) h += '<div class="warnbox">本機模式：資料只在這台裝置，清掉瀏覽器資料就會不見。' + (shortKeep() ? '<b>這台的瀏覽器超過 7 天沒打開這個網站，也會自動清掉。</b>要一直用請改用 Google 登入；或先加到主畫面，再從主畫面那個開始記（這裡記的不會跟過去）。' : '') + (S.cloudReady() ? '<br><button class="btn sm" data-act="leave-local" style="margin-top:6px">改用 Google 登入</button>' : '') + '</div>';
    else if (S.localCount() && localStorage.getItem('es-move-skip') !== '1') h += '<div class="card"><b>這台裝置有 ' + S.localCount() + ' 個本機模式的群組</b><p class="muted small">要搬進你的帳號嗎？搬完你就是那些群組的管理員，可以邀請別人。</p><div class="row"><button class="btn primary sm" data-act="move-local">搬進帳號</button><button class="btn sm" data-act="skip-move">不用了</button></div></div>';
    h += '<div class="card tape"><div class="row"><h2 class="grow"><mark>我的群組</mark></h2><button class="btn primary sm" data-act="new-group">＋ 新群組</button></div>';
    if (!st.groups.length && !st.link) h += '<p class="muted">連不上資料庫，還看不到你的群組。連上後會自動出現。</p>';
    else if (!st.gotGroups) h += '<p class="muted">載入中…</p>';
    else if (!st.groups.length) h += '<p class="muted">還沒有群組。按「新群組」開始，一趟旅行、一個房子或一個社團各開一個。</p>';
    else {
      const list = sorted(), many = list.length > 1;
      h += '<ul class="list" id="glist">' + list.map(g => '<li class="tap" tabindex="0" role="button" data-act="open" data-id="' + esc(g.id) + '"><div class="ico">' + esc((g.name || '?').slice(0, 1)) + '</div><div class="grow">' + esc(g.name) + '<div class="muted small">' + esc(L.curLabel(g.currency)) + (!S.local && roleName(g, meId()) !== '可編輯' ? '・' + roleName(g, meId()) : '') + '</div></div>'
        + (many ? '<button class="grip" data-grip aria-label="排序「' + esc(g.name) + '」：按住上下拖，或用上下鍵">≡</button>' : '<span class="muted">›</span>') + '</li>').join('') + '</ul>';
      if (many) h += '<p class="muted small" style="margin-bottom:0">按住右邊的 ≡ 上下拖，可以排群組的順序。</p>';
    }
    const gone = goneGroups().length;
    return h + '</div>' + (gone ? '<p style="text-align:center"><button class="btn sm" data-act="g-bin">已刪除的群組（' + gone + '）</button></p>' : '') + '<p class="muted small" style="text-align:center">分得清 v' + VERSION + '</p>';
  }

  /* 成員和帳目還沒拿到時先寫載入中，不然會像是帳不見了 */
  const waiting = () => D().ready ? '' : '<div class="card"><p class="muted">' + (st.link ? '載入中…' : '連不上資料庫，還看不到帳目。連上後會自動出現。') + '</p></div>';
  const binCount = () => (D().bin || []).length + D().allPeople.filter(p => p.deleted).length;

  /* 帳目分頁 */
  function entriesHtml() {
    if (waiting() && !D().entries.length) return waiting();
    const d = D(), bal = L.balances(d.entries, d.allPeople, cur()), mine = mePerson(), c = cur();
    let h = claimHtml();
    const claims = isAdmin() && !S.local ? d.people.filter(p => p.claim) : [];
    if (claims.length) h += '<div class="card"><b>' + claims.length + ' 個人申請認領名字</b> <button class="btn sm" data-act="tab" data-tab="people">去看看</button></div>';
    const next = L.nextPayer(bal, d.people);
    h += '<div class="card tape">';
    if (mine) { const b = bal[mine.id] || 0; h += '<div class="muted small">我（' + esc(mine.name) + '）的結餘</div><div class="big ' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + ' <span class="muted small">' + esc(c) + '</span></div><div class="muted small">' + (b > 0 ? '別人欠你' : b < 0 ? '你欠別人' : '目前打平') + '</div>'; }
    else h += '<div class="muted small">總支出</div><div class="big">' + L.money(L.stats(d.entries, d.allPeople, c).spend, c) + ' <span class="muted small">' + esc(c) + '</span></div>';
    if (next && d.people.length > 1) h += '<p class="small" style="margin:8px 0 0">下一筆建議由 <b>' + esc(pname(next)) + '</b> 付（目前欠最多）</p>';
    h += '</div>';
    if (!d.people.length) return h + '<div class="card"><p>先到「成員」加入一起分帳的人。</p><button class="btn" data-act="tab" data-tab="people">加成員</button></div>';
    const bin = binCount() ? '<p style="text-align:center"><button class="btn sm" data-act="bin">最近刪除（' + binCount() + '）</button></p>' : '';
    if (!d.entries.length) return h + '<div class="card"><p class="muted">還沒有帳目。按右下角「記一筆」開始。</p></div>' + bin;
    return h + filterHtml() + '<div id="elist">' + listHtml() + '</div>' + bin;
  }
  const filtering = () => !!(st.f.q.trim() || st.f.who || st.f.cat || st.f.mon);
  /* 帳目少的時候用不到，5 筆以上才出現 */
  function filterHtml() {
    const d = D(), f = st.f, o = (v, t, now) => '<option value="' + esc(v) + '"' + (v === now ? ' selected' : '') + '>' + esc(t) + '</option>';
    if (d.entries.length < 5 && !filtering()) return '';
    const mons = [...new Set(d.entries.map(e => String(e.date || '').slice(0, 7)))].filter(Boolean);
    return '<div class="card filter"><input type="text" id="f-q" inputmode="search" enterkeyhint="search" autocomplete="off" maxlength="60" placeholder="搜尋項目、備註、付錢的人、金額" aria-label="搜尋帳目" value="' + esc(f.q) + '"><div class="three">'
      + '<select id="f-who" aria-label="只看哪個成員">' + o('', '所有人', f.who) + L.roster(d.allPeople, d.entries).map(p => o(p.id, p.name, f.who)).join('') + '</select>'
      + '<select id="f-cat" aria-label="只看哪個分類">' + o('', '所有分類', f.cat) + ((d.group.cats || []).map(c => o(c.id, c.name, f.cat)).join('')) + o('-', '沒分類、其他', f.cat) + o('+income', '收入', f.cat) + o('+transfer', '轉帳', f.cat) + '</select>'
      + '<select id="f-mon" aria-label="只看哪個月">' + o('', '所有月份', f.mon) + mons.map(m => o(m, m.replace('-', '/'), f.mon)).join('') + '</select></div></div>';
  }
  function listHtml() {
    const d = D(), c = cur(), mine = mePerson(), on = filtering(), all = on ? L.find(d.entries, st.f, d.allPeople, d.group.cats) : d.entries, list = all.slice(0, st.f.n);
    let last = '', h = '';
    if (on) { const s = L.stats(all, d.allPeople, c).spend; h += '<div class="row" style="margin:0 4px"><span class="muted small grow">找到 ' + all.length + ' 筆' + (s ? '，支出共 ' + L.money(s, c) + ' ' + esc(c) : '') + '</span><button class="btn sm" data-act="f-clear">清除條件</button></div>'; }
    for (const e of list) {
      if (e.date !== last) { if (last) h += '</ul></div>'; last = e.date; h += '<div class="date-h">' + esc(e.date) + '</div><div class="card" style="padding:4px 14px"><ul class="list">'; }
      h += entryRow(e, mine);
    }
    const more = all.length - list.length;
    return h + (last ? '</ul></div>' : '') + (more ? '<p style="text-align:center"><button class="btn sm" data-act="f-more">再顯示 ' + Math.min(150, more) + ' 筆（還有 ' + more + ' 筆）</button></p>' : '');
  }
  /* 只重畫清單，不動搜尋框（打字才不會被打斷） */
  const redrawList = () => { const x = $('#elist'); if (x) x.innerHTML = listHtml(); };
  function entryRow(e, mine) {
    const c = cur(), ef = mine ? L.effect(e, c)[mine.id] || 0 : null, bad = L.check(e, D().allPeople);
    const who = Object.keys(e.payers || {}).filter(k => L.num(e.payers[k]) > 0);
    let icon, title, sub;
    if (e.kind === 'transfer') { icon = '<div class="ico tr">⇄</div>'; title = pname(who[0]) + ' → ' + pname(Object.keys(e.split.parts)[0]); sub = e.title || '還錢'; }
    else if (e.kind === 'income') { icon = '<div class="ico in">＋</div>'; title = e.title || '收入'; sub = who.map(pname).join('、') + ' 收到'; }
    else { icon = '<div class="ico">' + esc(catName(e.cat).slice(0, 1)) + '</div>'; title = e.title || catName(e.cat); sub = who.map(pname).join('、') + ' 付'; }
    const rec = S.local ? '' : acctName(e.by); // 誰記的：跟付錢的是同一個人就不用寫
    if (rec && !(who.length === 1 && pname(who[0]) === rec)) sub += '・' + rec + ' 記的';
    const orig = e.currency && e.currency !== c ? '<div class="muted small">' + L.plain(e.amount, e.currency) + ' ' + esc(e.currency) + '</div>' : '';
    const stale = e.bc && e.bc !== c;
    return '<li class="tap" tabindex="0" role="button" data-act="edit" data-id="' + esc(e.id) + '">' + icon + '<div class="grow"><div>' + esc(title) + (bad ? ' <span class="pill warn">要修正</span>' : stale ? ' <span class="pill warn">要確認匯率</span>' : '') + '</div><div class="muted small">' + esc(sub) + '</div>' + (e.note ? '<div class="muted small cut">' + esc(e.note) + '</div>' : '') + '</div>'
      + '<div class="amt"><div>' + L.money(L.baseCents(e, c), c) + '</div>' + orig + (ef ? '<div class="small ' + (ef > 0 ? 'pos' : 'neg') + '">我 ' + L.money(ef, c, true) + '</div>' : '') + '</div></li>';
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
    if (waiting() && !D().entries.length) return waiting();
    const d = D(), c = cur(), bal = L.balances(d.entries, d.allPeople, c), tr = L.settle(bal, d.people.map(p => p.id));
    let h = '<div class="card row"><button class="btn sm grow" data-act="copy-settle">複製成文字</button><button class="btn sm grow" data-act="excel">匯出 Excel</button></div>';
    h += '<div class="card tape"><h2>每個人的結餘</h2><ul class="list">';
    for (const p of d.people) { const b = bal[p.id] || 0; h += '<li><div class="grow">' + esc(p.name) + (p.uid && p.uid === meId() ? ' <span class="pill">我</span>' : '') + '</div><div class="amt ' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + '</div></li>'; }
    const gone = d.allPeople.filter(p => p.deleted && bal[p.id]);
    for (const p of gone) h += '<li><div class="grow">' + esc(p.name) + ' <span class="pill warn">已刪除</span></div><div class="amt">' + L.money(bal[p.id], c, true) + '</div></li>';
    h += '</ul><p class="muted small">正數＝別人欠他，負數＝他欠別人（' + esc(c) + '）。</p></div>';
    h += '<div class="card"><h2><mark>怎麼還最省事</mark></h2>';
    if (!tr.length) h += '<p class="muted">大家都打平了。</p>';
    else h += '<ul class="list">' + tr.map((t, i) => '<li><div class="grow"><b>' + esc(pname(t.from)) + '</b> 付給 <b>' + esc(pname(t.to)) + '</b><div class="amt" style="text-align:left">' + L.money(t.cents, c) + ' ' + esc(c) + '</div></div><button class="btn sm" data-act="paid" data-i="' + i + '">記為已還</button></li>').join('') + '</ul><p class="muted small">按「記為已還」會新增一筆轉帳，結餘跟著更新。</p>';
    return h + '</div>';
  }

  /* 統計分頁 */
  function statsHtml() {
    if (waiting() && !D().entries.length) return waiting();
    const d = D(), c = cur(), s = L.stats(d.entries, d.allPeople, c), y = x => L.money(x, c);
    let h = '<div class="card tape"><div class="two"><div><div class="muted small">總支出</div><div class="big">' + y(s.spend) + '</div></div><div><div class="muted small">收入（退款等）</div><div class="big">' + y(s.income) + '</div></div></div><p class="muted small">單位：' + esc(L.curLabel(c)) + '；外幣照記帳時填的匯率換算。</p></div>';
    h += '<div class="card"><h2>每個人</h2><table class="t"><tr><th>成員</th><th>付出</th><th>分攤</th><th>結餘</th></tr>';
    const bal = L.balances(d.entries, d.allPeople, c);
    for (const p of L.roster(d.allPeople, d.entries)) { const r = s.per[p.id] || { paid: 0, used: 0 }, b = bal[p.id] || 0; h += '<tr><td>' + esc(p.name) + (p.deleted ? '（已刪除）' : '') + '</td><td>' + y(r.paid) + '</td><td>' + y(r.used - (r.back || 0)) + '</td><td class="' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + '</td></tr>'; }
    h += '</table><p class="muted small">分攤＝這個人用掉的支出扣掉分到的收入。</p></div>';
    const cats = Object.entries(s.cat).sort((a, b) => b[1] - a[1]);
    h += '<div class="card"><h2>每個分類</h2>';
    if (!cats.length) h += '<p class="muted">還沒有支出。</p>';
    else h += '<table class="t"><tr><th>分類</th><th>金額</th><th>比例</th></tr>' + cats.map(([id, v]) => '<tr><td>' + esc(catName(id)) + '<div class="bar" style="width:' + Math.max(2, Math.round(v / s.spend * 100)) + '%"></div></td><td>' + y(v) + '</td><td>' + (s.spend ? Math.round(v / s.spend * 1000) / 10 : 0) + '%</td></tr>').join('') + '</table>';
    return h + '</div>';
  }

  /* 成員分頁 */
  function peopleHtml() {
    if (waiting() && !D().people.length) return waiting();
    const d = D(), adm = isAdmin(), g = d.group;
    let h = '<div class="card tape"><div class="row"><h2 class="grow">成員（' + d.people.length + '）</h2><button class="btn sm" data-act="bulk">貼上名單</button><button class="btn sm primary" data-act="add-person">＋ 新增</button></div><ul class="list">';
    for (const p of d.people) {
      const tag = p.uid ? (p.uid === meId() ? '<span class="pill">我</span>' : '<span class="pill">已登入</span>') : p.claim ? '<span class="pill wait">申請中</span>' : '';
      h += '<li class="tap" tabindex="0" role="button" data-act="person" data-id="' + esc(p.id) + '"><div class="ico">' + esc(p.name.slice(0, 1)) + '</div><div class="grow">' + esc(p.name) + ' ' + tag
        + '<div class="muted small">預設 ' + L.round2(L.num(p.share) || 1) + ' 份' + (p.uid && p.acct ? '・' + esc(p.acct) : '') + '</div></div><span class="muted">›</span></li>';
    }
    h += '</ul><p class="muted small">預設份數：新增一筆時每個人預設分幾份（例如帶小孩的家庭算 1.5 份）。</p></div>';
    if (S.local) return h + '<div class="card"><p class="muted small">本機模式不能邀請別人。要一起記帳，先用 Google 登入，再把群組搬進帳號。</p></div>';
    const claims = d.people.filter(p => p.claim);
    if (adm && claims.length) h += '<div class="card"><div class="row"><h2 class="grow">認領申請</h2>' + (claims.length > 1 ? '<button class="btn sm primary" data-act="approve-all">全部同意（' + claims.length + '）</button>' : '') + '</div><ul class="list">' + claims.map(p => '<li><div class="grow"><b>' + esc(p.claimName || '某個帳號') + '</b> 想認領「' + esc(p.name) + '」</div><button class="btn sm" data-act="deny" data-id="' + esc(p.id) + '">拒絕</button><button class="btn sm primary" data-act="approve" data-id="' + esc(p.id) + '">同意</button></li>').join('') + '</ul></div>';
    if (adm) {
      h += '<div class="card"><h2>邀請</h2><p class="muted small">個人連結：對方登入後直接對上那個名字。群組連結：對方登入後自己選名字，要你同意。</p><button class="btn block" data-act="invite-group">分享群組邀請連結</button>';
      const free = d.people.filter(p => !p.uid);
      if (free.length) h += '<ul class="list">' + free.map(p => '<li><div class="grow">' + esc(p.name) + '</div><button class="btn sm" data-act="invite-person" data-id="' + esc(p.id) + '">個人連結</button></li>').join('') + '</ul>';
      if (d.invites.length) h += '<p class="muted small">已發出 ' + d.invites.length + ' 個連結。<button class="btn sm" data-act="invites">管理連結</button></p>';
      h += '</div>';
    }
    const acc = Object.entries((g && g.access) || {});
    h += '<div class="card"><h2>已加入的帳號（' + acc.length + '）</h2><ul class="list">' + acc.map(([u]) => {
      const nm = (g.names || {})[u] || '帳號', linked = d.people.find(p => p.uid === u);
      return '<li><div class="grow">' + esc(nm) + (u === meId() ? ' <span class="pill">我</span>' : '') + '<div class="muted small">' + roleName(g, u) + (linked ? '・對上「' + esc(linked.name) + '」' : '・還沒對上名字') + '</div></div>'
        + (adm && u !== meId() && u !== g.owner ? '<button class="btn sm" data-act="role" data-u="' + esc(u) + '">設定</button>' : '') + '</li>';
    }).join('') + '</ul></div>';
    return h;
  }

  /* 設定分頁 */
  /* ---------- 系統設定（v1.3：原本的「帳號」視窗改成一頁） ---------- */
  const CHECK = 'es-check'; // 上次檢查更新：{ at 時間, v 網站上的版本, b 上架時間, fail 連不上 }
  const lastCheck = () => { try { return JSON.parse(localStorage.getItem(CHECK) || 'null'); } catch { return null; } };
  const checkText = c => !c ? '還沒檢查過' : when(c.at) + '・' + (c.fail ? '連不上網站，沒查到' : c.v !== VERSION ? '有新版 v' + c.v + (c.b ? '（' + c.b + ' 上架）' : '') : '已經是最新');
  const siteUrl = () => new URL('./', location.href).href; // 網站首頁（不帶 # 和 ?）
  function sysHtml() {
    const m = S.me();
    let h = '<div class="card tape"><h2>帳號</h2>';
    h += S.local ? '<p>本機模式（沒有登入）：資料只存在這台裝置。</p>' + (S.cloudReady() ? '<button class="btn block" data-act="leave-local">改用 Google 登入</button>' : '')
      : '<p>' + esc(m.name) + '<br><span class="muted small">' + esc(m.email || '') + '</span></p><button class="btn block" data-act="sign-out">登出</button><p class="muted small">登出時會清掉這台裝置存著的資料，雲端的不會不見。</p>';
    h += '</div><div class="card"><h2>版本與更新</h2><div class="kv"><span>目前版本</span><span>v' + VERSION + '</span><span>上架時間</span><span>' + esc(BUILT || '開發版，還沒上架') + '</span><span>上次檢查</span><span id="chk">' + esc(checkText(lastCheck())) + '</span></div>'
      + '<div class="row"><button class="btn" data-act="check-update">檢查更新</button><button class="btn primary" data-act="force-update">手動更新</button></div>'
      + '<p class="muted small">打開 App 時會自動檢查，有新版會在最上面出現「有新版，點這裡更新」。手動更新：有新版就馬上換；沒有新版也會重新下載網站檔案，畫面怪怪的或一直是舊版時可以按。</p></div>';
    h += '<div class="card"><h2>分享網站</h2><button class="btn block" data-act="share-site">分享分得清</button><p class="muted small">分享的是網站首頁，不是你的群組。要邀請朋友加入群組，請到群組的「成員」分頁。</p></div>';
    return h + '<p class="muted small" style="text-align:center">分得清 v' + VERSION + (BUILT ? '・' + esc(BUILT) + ' 上架' : '') + '</p>';
  }
  /* 檢查更新：直接讀網站上的 version.txt（第一行版本、第二行上架時間），不經過手機存著的那份 */
  let swReg = null;
  async function checkUpdate() {
    let c;
    try {
      const r = await fetch(siteUrl() + 'version.txt?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const [v, b] = (await r.text()).trim().split(/\r?\n/).map(x => x.trim());
      if (!/^\d+\.\d+\.\d+$/.test(v || '')) throw new Error('看不懂');
      c = { at: Date.now(), v, b: /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(b || '') ? b : '' };
    } catch { c = { at: Date.now(), fail: true }; }
    try { localStorage.setItem(CHECK, JSON.stringify(c)); } catch { }
    const el = $('#chk'); if (el) el.textContent = checkText(c);
    if (!c.fail && c.v !== VERSION && swReg) swReg.update().catch(() => { }); // 讓手機先在背景下載新版
    return c;
  }
  /* 手動更新：有新版就換；沒有的話清掉手機存的網站檔案、重新註冊，再重新整理（卡在舊版也救得回來） */
  async function forceUpdate(b) {
    if (navigator.onLine === false) return toast('現在沒有網路，連上後再更新');
    b.disabled = true; b.textContent = '更新中…';
    const c = await checkUpdate();
    if (c.fail) { b.disabled = false; b.textContent = '手動更新'; return toast('連不上網站，現在更新不了，等一下再試'); }
    const reg = swReg, sw = navigator.serviceWorker;
    try {
      if (reg && sw && sw.controller && c.v !== VERSION) {
        await reg.update().catch(() => { });
        const i = reg.installing, w = reg.waiting || (i && await new Promise(res => { const f = () => { if (i.state === 'installed') res(i); else if (i.state === 'redundant') res(null); }; i.addEventListener('statechange', f); f(); setTimeout(() => res(null), 30000); }));
        if (w) { w.postMessage('skip'); return; } // 換好會自己重新整理
      }
      if (window.caches) { const ks = await caches.keys(); await Promise.all(ks.filter(k => k.startsWith('es-')).map(k => caches.delete(k))); }
      if (reg) await reg.unregister();
    } catch { }
    location.reload();
  }
  function settingsHtml() {
    const d = D(), g = d.group, adm = isAdmin(), curs = g.curs || [];
    let h = '<div class="card tape"><h2>群組</h2>';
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
    h += '<div class="card"><h2>匯出與匯入</h2><button class="btn block" data-act="excel">下載 Excel</button><p class="muted small">明細、每人結餘、轉帳建議、分類統計，最後一張說明怎麼看。</p>'
      + (adm ? '<button class="btn block" data-act="import">從 Excel 匯入</button><input type="file" id="imp-file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden><p class="muted small">只能匯入分得清匯出的 Excel，一次最多 2,000 筆。群組裡已經有的帳先跳過，名字對不上的會新增成員。</p>' : '') + '</div>';
    h += '<div class="card"><h2>其他</h2><button class="btn block" data-act="bin" style="margin-bottom:8px">最近刪除（' + binCount() + '）</button>';
    if (!S.local) h += g.owner === meId() ? '<button class="btn block" data-act="hand">移交或離開這個群組</button>' : '<button class="btn block" data-act="leave">離開這個群組</button>';
    if (adm) h += '<button class="btn danger block" data-act="drop-group" style="margin-top:8px">刪除這個群組</button>';
    return h + '<p class="muted small">分得清 v' + VERSION + '</p></div>';
  }
  /* 幣別選項：內建＋自訂；extra＝清單外但要顯示的；withNew＝最後加「＋自訂幣別」 */
  function curOptions(curs, sel, extra, withNew) {
    return L.curList(curs, extra).map(([k, n]) => '<option value="' + esc(k) + '"' + (k === sel ? ' selected' : '') + '>' + esc(n === '自訂' ? k + '（自訂）' : k + ' ' + n) + '</option>').join('')
      + (withNew ? '<option value="__new"' + (sel === '__new' ? ' selected' : '') + '>＋ 自訂幣別…</option>' : '');
  }

  /* ---------- 記一筆 ---------- */
  function editEntry(id) {
    const d = D(), c = cur(), gid = st.gid, people = d.people, old = id ? d.entries.find(e => e.id === id) : null;
    if (!people.length) return toast('先到「成員」加入一起分帳的人');
    if (id && !old) return;
    const mine = mePerson(), first = (mine || people[0]).id, eid = old ? old.id : L.newId(20); // 編號先取好：零頭給誰是照編號決定的，預覽才會跟存進去的一樣
    const e = old ? JSON.parse(JSON.stringify(old)) : { kind: 'expense', title: '', amount: '', currency: c, rate: 1, date: today(), cat: ((d.group.cats || [])[0] || {}).id || '', payers: { [first]: '' }, split: { mode: 'shares', parts: L.defaultParts(people) }, note: '' };
    if (!e.currency) e.currency = c;
    // 外幣：匯率（e.rate）和主幣別金額（e.base）兩格，填一格算另一格；src＝最後填的是哪一格，改金額時另一格跟著算
    let src = old && L.hasBase(old) ? 'base' : 'rate', newCur = false;
    const added = [];
    if (e.currency !== c) { if (!L.hasBase(e)) e.base = L.baseOf(e.amount, e.rate, c) || ''; }
    else e.base = '';
    const stale = old && old.bc && old.bc !== c;
    // 舊主幣別時記的外幣帳：兩格清空，要重填才存得了
    if (stale && e.currency !== c) { e.rate = ''; e.base = ''; src = 'rate'; }
    let multi = Object.keys(e.payers || {}).filter(k => L.num(e.payers[k]) > 0).length > 1;
    // 已刪除的成員還在這筆帳裡的，也要列出來
    const rows = people.slice();
    for (const k of [...Object.keys(e.payers || {}), ...Object.keys((e.split || {}).parts || {})]) if (!rows.some(p => p.id === k)) { const p = d.allPeople.find(x => x.id === k); if (p) rows.push(p); }
    const shareOf = k => L.num((rows.find(x => x.id === k) || {}).share) || 1;

    const el = sheet('<div id="ee"></div>');
    const box = el.querySelector('#ee');
    const kindSeg = () => '<div class="seg" role="tablist">' + Object.entries(L.KINDS).map(([k, n]) => '<button data-k="' + k + '" class="' + (e.kind === k ? 'on' : '') + '">' + n + '</button>').join('') + '</div>';
    const curSel = () => '<select id="e-cur">' + curOptions([...((D().group || d.group).curs || []), ...added], newCur ? '__new' : e.currency, [e.currency, c], true) + '</select>';
    const pOpt = (sel) => rows.map(p => '<option value="' + esc(p.id) + '"' + (p.id === sel ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');

    function draw() {
      const isT = e.kind === 'transfer';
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
        if (!multi) h += '<select id="e-payer">' + pOpt(pk[0] || first) + '</select></label>';
        else h += '</label>' + rows.map(p => '<div class="split-row" style="grid-template-columns:1fr 120px"><span>' + esc(p.name) + '</span><input type="text" inputmode="decimal" data-pay="' + esc(p.id) + '" value="' + esc(e.payers[p.id] || '') + '" placeholder="0" aria-label="' + esc(p.name) + '付的金額"></div>').join('') + '<p class="muted small" id="e-paysum"></p>';
        h += '<button class="btn sm" data-x="multi">' + (multi ? '改成一個人' : '多人' + (e.kind === 'income' ? '收到' : '付款')) + '</button>';
        h += '<div class="f" style="margin:10px 0"><span class="muted small">怎麼分</span><div class="seg">' + Object.entries(L.MODES).map(([k, n]) => '<button data-m="' + k + '" class="' + (e.split.mode === k ? 'on' : '') + '">' + n + '</button>').join('') + '</div></div>';
        h += '<div class="row"><span class="muted small grow" id="e-sum"></span><button class="btn sm" data-x="all">全選</button><button class="btn sm" data-x="none">全不選</button></div>';
        h += rows.map(p => {
          const on = p.id in e.split.parts;
          return '<div class="split-row"><input type="checkbox" data-on="' + esc(p.id) + '"' + (on ? ' checked' : '') + ' aria-label="' + esc(p.name) + '"><span>' + esc(p.name) + (p.deleted ? '（已刪除）' : '') + '</span>'
            + '<input type="text" inputmode="decimal" data-part="' + esc(p.id) + '" value="' + esc(on ? e.split.parts[p.id] : '') + '"' + (on ? '' : ' disabled') + ' aria-label="' + esc(p.name + '的' + L.MODES[e.split.mode]) + '">'
            + '<span class="amt" data-amt="' + esc(p.id) + '"></span></div>';
        }).join('');
      }
      h += '<label class="f"><span>備註</span><textarea id="e-note" maxlength="500">' + esc(e.note || '') + '</textarea></label>';
      if (old && !S.local) { const by = acctName(old.by), eb = old.et ? acctName(old.eb) || '有人' : ''; if (by || eb) h += '<p class="muted small">' + esc([by && by + ' 記的', eb && eb + ' ' + when(old.et) + ' 改過'].filter(Boolean).join('・')) + '</p>'; }
      h += '<div class="err" id="e-err"></div><div class="actions">' + (old ? '<button class="btn danger" data-x="del">刪除</button>' : '<button class="btn" data-x="cancel">取消</button>') + '<button class="btn primary" data-x="save">儲存</button></div>';
      const focus = document.activeElement && document.activeElement.id;
      box.innerHTML = h;
      if (focus && box.querySelector('#' + focus)) { const f = box.querySelector('#' + focus); f.focus(); if (f.setSelectionRange && f.type === 'text') try { f.setSelectionRange(f.value.length, f.value.length); } catch { } }
      refresh();
    }
    /* 打字時只更新算出來的數字，不重畫輸入框：游標不會跳掉，注音打到一半也不會被打斷 */
    function refresh() {
      if (e.kind === 'transfer') return;
      const tmp = { ...e, id: eid, kind: 'expense', payers: { [rows[0].id]: e.amount } }, ef = L.check(tmp, rows) ? null : L.effect({ ...tmp, payers: {} }, c);
      box.querySelectorAll('[data-amt]').forEach(x => { const v = ef && ef[x.dataset.amt]; x.textContent = v ? L.money(-v, c) : ''; });
      const add = o => L.round2(Object.values(o).reduce((a, b) => a + L.num(b), 0)), cash = x => L.plain(x, e.currency), pct = x => L.round2(x) + '%';
      const left = (word, got, all, f) => { const r = L.round2(all - got); return word + ' ' + f(got) + '／' + f(all) + (r > 0 ? '，還差 ' + f(r) : r < 0 ? '，多了 ' + f(-r) : ''); };
      const n = Object.keys(e.split.parts).length, a = box.querySelector('#e-sum'), b = box.querySelector('#e-paysum');
      a.textContent = n + ' 人分' + (e.split.mode === 'exact' ? '・' + left('已分', add(e.split.parts), L.num(e.amount), cash) : e.split.mode === 'percent' ? '・' + left('已分', add(e.split.parts), 100, pct) : '');
      if (b) b.textContent = left('已填', add(e.payers), L.num(e.amount), cash);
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
      if (src === 'rate') { const b = L.baseOf(e.amount, e.rate, c); e.base = b == null ? '' : b; set('#e-base', e.base); }
      else { const r = L.rateOf(e.amount, e.base); e.rate = r == null ? '' : r; set('#e-rate', e.rate); }
    }
    function pickCur(v) {
      e.currency = v; newCur = false;
      if (v === c) { e.rate = 1; e.base = ''; }
      else { e.rate = L.lastRate(D().entries, v, c) || ''; e.base = ''; src = 'rate'; syncFx(); }
      draw();
    }
    /* 換分法：重新帶入每個人的份數、百分比或金額（金額照原本的比重；台幣這類沒有小數的帶整數） */
    function spread(mode) {
      const ids = Object.keys(e.split.parts).sort(), amt = L.num(e.amount), seed = L.hash(eid), whole = !L.decOf(e.currency) && Number.isInteger(amt);
      const v = mode === 'shares' ? ids.map(shareOf) : mode === 'percent' ? L.alloc(10000, ids.map(() => 1), seed).map(x => x / 100)
        : L.alloc(whole ? amt : Math.round(amt * 100), ids.map(k => L.num(e.split.parts[k]) || 1), seed).map(x => amt ? (whole ? x : x / 100) : '');
      e.split = { mode, parts: Object.fromEntries(ids.map((k, i) => [k, v[i]])) };
    }
    box.addEventListener('input', ev => {
      const t = ev.target;
      if (t.id === 'e-title') e.title = t.value;
      else if (t.id === 'e-amt') { e.amount = t.value; fixSingle(); syncFx(); refresh(); }
      else if (t.id === 'e-rate') { e.rate = t.value; src = 'rate'; syncFx(); refresh(); }
      else if (t.id === 'e-base') { e.base = t.value; src = 'base'; syncFx(); refresh(); }
      else if (t.id === 'e-note') e.note = t.value;
      else if (t.dataset.pay) { e.payers[t.dataset.pay] = t.value; refresh(); }
      else if (t.dataset.part) { e.split.parts[t.dataset.part] = t.value; refresh(); }
    });
    box.addEventListener('change', ev => {
      const t = ev.target;
      if (t.id === 'e-cur') { if (t.value === '__new') { newCur = true; draw(); const i = box.querySelector('#e-newcur'); if (i) i.focus(); } else pickCur(t.value); }
      else if (t.id === 'e-date') e.date = t.value;
      else if (t.id === 'e-cat') e.cat = t.value;
      else if (t.id === 'e-payer') { e.payers = { [t.value]: e.amount }; }
      else if (t.id === 't-from' || t.id === 't-to') readTransfer();
      else if (t.dataset.on) {
        const k = t.dataset.on;
        if (t.checked) e.split.parts[k] = e.split.mode === 'shares' ? shareOf(k) : ''; else delete e.split.parts[k];
        const i = [...box.querySelectorAll('[data-part]')].find(x => x.dataset.part === k);
        i.disabled = !t.checked; i.value = t.checked ? e.split.parts[k] : '';
        refresh();
      }
    });
    box.addEventListener('click', async ev => {
      const b = ev.target.closest('button'); if (!b) return;
      const err = m => { box.querySelector('#e-err').textContent = m; };
      if (b.dataset.k) {
        const was = e.kind; e.kind = b.dataset.k;
        if (e.kind === 'transfer') { const from = Object.keys(e.payers)[0] || first; e.payers = { [from]: e.amount }; e.split = { mode: 'exact', parts: { [(rows.find(p => p.id !== from) || {}).id]: e.amount } }; multi = false; }
        else if (was === 'transfer') { e.split = { mode: 'shares', parts: L.defaultParts(people) }; }
        draw();
      } else if (b.dataset.m) { spread(b.dataset.m); dirty = true; draw(); }
      else if (b.dataset.x === 'all' || b.dataset.x === 'none') {
        const m = e.split.mode;
        e.split.parts = b.dataset.x === 'none' ? {} : Object.fromEntries(rows.filter(p => !p.deleted).map(p => [p.id, shareOf(p.id)]));
        spread(m); dirty = true; draw();
      } else if (b.dataset.x === 'multi') {
        multi = !multi;
        if (!multi) { const k = Object.keys(e.payers).find(x => L.num(e.payers[x]) > 0) || first; e.payers = { [k]: e.amount }; }
        draw();
      } else if (b.dataset.x === 'newcur') {
        const g = D().group || d.group, curs = [...(g.curs || []), ...added.filter(x => !(g.curs || []).includes(x))], name = (box.querySelector('#e-newcur').value || '').trim();
        const bad = L.curNameErr(name, curs);
        if (bad) return err(bad);
        if (curs.length >= 30) return err('自訂幣別最多 30 個');
        try { await run(S.saveGroup(gid, { curs: [...curs, name] })); } catch { return; }
        added.push(name); err(''); pickCur(name);
      } else if (b.dataset.x === 'cancel') closeSheet();
      else if (b.dataset.x === 'del') {
        closeSheet();
        await run(S.saveEntry(gid, old.id, null));
        toast('已刪除「' + (old.title || L.KINDS[old.kind]) + '」', '復原', () => reviveEntry(gid, old));
      } else if (b.dataset.x === 'save') {
        fixSingle();
        // by＝誰記的（改別人的帳不會變成自己記的）、eb／et＝最後是誰、什麼時候改的
        const out = { kind: e.kind, title: (e.title || '').trim(), amount: L.parseAmount(e.amount), date: L.isDate(e.date) ? e.date : today(), note: (e.note || '').trim(), at: old ? old.at || Date.now() : Date.now(), by: (old && old.by) || meId() };
        if (old) { out.eb = meId(); out.et = Date.now(); }
        if (newCur) return err('先按「新增」加入自訂幣別，或選別的幣別');
        if (e.currency !== c) {
          const amt = L.parseAmount(e.amount), base = L.num(e.base) > 0 ? L.roundMain(L.num(e.base), c) : L.baseOf(amt, e.rate, c);
          if (amt > 0 && !(base > 0)) return err('請填匯率或 ' + c + ' 金額');
          out.currency = e.currency; out.base = base || 0;
          out.rate = src === 'rate' && L.num(e.rate) > 0 && L.baseOf(amt, e.rate, c) === base ? L.round6(L.num(e.rate)) : (L.rateOf(amt, base) || 0);
        } else { out.currency = c; out.rate = 1; }
        out.bc = c;
        const num = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, L.parseAmount(v)]).filter(([, v]) => v > 0));
        out.payers = num(e.payers);
        out.split = { mode: e.kind === 'transfer' ? 'exact' : e.split.mode, parts: num(e.split.parts) };
        if (e.kind === 'expense') out.cat = e.cat || '';
        const bad = L.check(out, rows);
        if (bad) return err(bad);
        b.disabled = true;
        // 打開之後有人先改過或刪掉同一筆：問過再存，不會默默蓋掉別人的
        const now = old && D().entries.find(x => x.id === old.id);
        const ok = !old || (now && L.same(now, old)) || await confirmBox(now
          ? '這筆剛剛被' + (acctName(now.eb) || '別人') + '改過，現在是「' + (now.title || L.KINDS[now.kind]) + '」' + L.plain(now.amount, now.currency || c) + ' ' + (now.currency || c) + '。要用你填的蓋過去嗎？'
          : '這筆剛剛被別人刪掉了。要用你填的存回去嗎？', now ? '蓋過去' : '存回去', !!now, '先不要');
        if (!ok) { b.disabled = false; return; }
        try { await run(S.saveEntry(gid, eid, out)); closeSheet(); toast(old ? '已更新' : '已記下'); }
        catch { b.disabled = false; }
      }
    });
    draw();
    if (!old) setTimeout(() => { const a = box.querySelector('#e-amt'); if (a) a.focus(); }, 50);
  }

  /* ---------- 最近刪除 ---------- */
  function reviveEntry(gid, x) { const { id, deleted, delBy, delAt, ...back } = x; return run(S.saveEntry(gid, id, back), '已救回「' + (x.title || L.KINDS[x.kind]) + '」'); }
  function binSheet() {
    const d = D(), c = cur(), gid = st.gid, gone = d.allPeople.filter(p => p.deleted), bin = d.bin || [];
    const el = sheet('<h2>最近刪除</h2>'
      + (bin.length ? '<div class="card"><h2>帳目</h2><ul class="list">' + bin.slice(0, 100).map(x => '<li><div class="grow">' + esc(x.title || L.KINDS[x.kind]) + '　' + L.plain(x.amount, x.currency || c) + ' ' + esc(x.currency || c) + '<div class="muted small">' + esc(x.date || '') + (x.delAt ? '・' + esc(acctName(x.delBy) || '有人') + ' ' + when(x.delAt) + ' 刪的' : '') + '</div></div><button class="btn sm" data-e="' + esc(x.id) + '">救回</button></li>').join('') + '</ul></div>' : '')
      + (gone.length ? '<div class="card"><h2>成員</h2><ul class="list">' + gone.map(p => '<li><div class="grow">' + esc(p.name) + '</div><button class="btn sm" data-p="' + esc(p.id) + '">救回</button></li>').join('') + '</ul></div>' : '')
      + (bin.length || gone.length ? '<p class="muted small">刪掉的都會留在這裡，能編輯的人都能救回。</p>' : '<p class="muted">沒有刪除過的帳目或成員。</p>')
      + '<div class="actions"><button class="btn" data-x="close">關閉</button></div>');
    el.addEventListener('click', async ev => {
      const t = ev.target.dataset || {};
      if (t.x) return closeSheet();
      if (t.e) { const x = bin.find(q => q.id === t.e); if (x) await reviveEntry(gid, x); }
      else if (t.p) {
        const p = gone.find(q => q.id === t.p);
        if (D().people.some(q => q.name === p.name)) return toast('已經有同名的「' + p.name + '」，先把現在那個改名再救回');
        await run(S.savePerson(gid, p.id, { deleted: false }), '已救回「' + p.name + '」');
      } else return;
      ev.target.closest('li').remove();
    });
  }

  /* ---------- 成員、分類、群組 ---------- */
  function editPerson(id) {
    const d = D(), gid = st.gid, p = id ? d.people.find(x => x.id === id) : null, adm = isAdmin();
    const inUse = k => d.entries.some(e => (e.payers && L.num(e.payers[k]) > 0) || (e.split && e.split.parts && L.num(e.split.parts[k]) > 0)), used = p && inUse(p.id);
    const el = sheet('<h2>' + (p ? '修改成員' : '新增成員') + '</h2><label class="f"><span>名字</span><input type="text" id="p-name" maxlength="40" value="' + esc(p ? p.name : '') + '"></label>'
      + '<label class="f"><span>預設份數</span><input type="text" id="p-share" inputmode="decimal" value="' + esc(p ? (p.share || 1) : 1) + '"></label>'
      + (p && p.uid && !S.local ? '<p class="muted small">已對上帳號：' + esc(p.acct || '') + '</p>' + (adm || p.uid === meId() ? '<button class="btn sm" data-x="unlink">' + (p.uid === meId() ? '這不是我（取消對上）' : '解除對上的帳號') + '</button>' : '') : '')
      + '<div class="err" id="p-err"></div><div class="actions">' + (p ? '<button class="btn danger" data-x="del">刪除</button>' : '<button class="btn" data-x="cancel">取消</button>') + '<button class="btn primary" data-x="save">儲存</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      const err = el.querySelector('#p-err');
      if (x === 'cancel') return closeSheet();
      if (x === 'unlink') { if (await confirmBox('「' + p.name + '」解除對上的帳號？帳目不會變。', '解除')) { closeSheet(); run(S.unlink(gid, p.id), '已解除'); } return; }
      if (x === 'del') {
        if (p.uid && !adm) { err.textContent = '已經對上帳號的成員，只有管理員能刪。'; return; }
        if (!(await confirmBox(used ? '「' + p.name + '」有出現在帳目裡。刪掉後名字會從清單拿掉，但舊帳目和結餘照算，結算頁會顯示成「已刪除」。刪錯了可以在「最近刪除」救回。確定刪除？' : '刪除「' + p.name + '」？', '刪除', true))) return;
        closeSheet();
        await run(S.savePerson(gid, p.id, { deleted: true }));
        return toast('已刪除「' + p.name + '」', '復原', () => run(S.savePerson(gid, p.id, { deleted: false }), '已救回「' + p.name + '」'));
      }
      const name = el.querySelector('#p-name').value.trim(), share = L.parseAmount(el.querySelector('#p-share').value);
      if (!name) { err.textContent = '要填名字'; return; }
      if (!(share > 0) || share > 100) { err.textContent = '份數要大於 0（最多 100）'; return; }
      if (d.people.some(q => q.name === name && q.id !== (p && p.id))) { err.textContent = '已經有同名的成員'; return; }
      const gone = !p && d.allPeople.find(q => q.deleted && q.name === name && inUse(q.id));
      if (gone) {
        const back = await confirmBox('之前刪過「' + name + '」，他的帳還在。要救回原本的，還是另外新增一個人？', '救回原本的', false, '新增另一個');
        if (back === null) return;
        if (back) { closeSheet(); return run(S.savePerson(gid, gone.id, { deleted: false, share }), '已救回「' + name + '」'); }
      }
      closeSheet();
      if (p) run(S.savePerson(gid, p.id, { name, share }), '已更新');
      else run(S.savePerson(gid, L.newId(20), { name, share, uid: null, order: d.people.length, at: Date.now() }), '已新增');
    });
    setTimeout(() => el.querySelector('#p-name').focus(), 50);
  }

  /* 一次貼上名單：班級、社團不用一個一個加 */
  function bulkSheet() {
    const d = D(), gid = st.gid, have = new Set(d.people.map(p => p.name)), max = 300;
    const el = sheet('<h2>貼上名單</h2><label class="f"><span>一行一個名字，或用逗號、頓號隔開；前面的編號會自動拿掉</span><textarea id="b-text" style="min-height:180px" placeholder="王小明&#10;陳怡君&#10;林大雄"></textarea></label><p class="muted small" id="b-info"></p><div class="err" id="b-err"></div><div class="actions"><button class="btn" data-x="cancel">取消</button><button class="btn primary" data-x="save">加入</button></div>');
    const read = () => { const all = L.parseNames(el.querySelector('#b-text').value); return { add: all.filter(n => !have.has(n) && [...n].length <= 40), dup: all.filter(n => have.has(n)).length, long: all.filter(n => [...n].length > 40).length }; };
    const info = () => { const r = read(); el.querySelector('#b-info').textContent = '會加入 ' + r.add.length + ' 人' + (r.dup ? '；' + r.dup + ' 個名字已經有了，會略過' : '') + (r.long ? '；' + r.long + ' 個超過 40 個字，會略過' : ''); };
    el.addEventListener('input', info); info();
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'cancel') return closeSheet();
      const { add } = read(), err = m => { el.querySelector('#b-err').textContent = m; };
      if (!add.length) return err('沒有可以加入的名字');
      if (d.people.length + add.length > max) return err('一個群組最多 ' + max + ' 人，現在有 ' + d.people.length + ' 人');
      ev.target.disabled = true;
      // 以前刪掉、但帳還在的同名成員：救回原本的，帳才接得上
      const used = new Set(L.roster(d.allPeople, d.entries).filter(p => p.deleted).map(p => p.id)), at = Date.now();
      const list = add.map((name, i) => { const old = d.allPeople.find(p => used.has(p.id) && p.name === name); return old ? [old.id, { deleted: false }] : [L.newId(20), { name, share: 1, uid: null, order: d.people.length + i, at: at + i }]; });
      try { await run(S.addPeople(gid, list)); closeSheet(); toast('已加入 ' + list.length + ' 人'); } catch { ev.target.disabled = false; }
    });
    setTimeout(() => el.querySelector('#b-text').focus(), 50);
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
      if (x === 'del') { if (!(await confirmBox('刪除分類「' + c.name + '」？用到它的帳目會顯示成「其他」。', '刪除', true))) return; cats.splice(i, 1); closeSheet(); return run(S.saveGroup(st.gid, { cats }), '已刪除'); }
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
      try { await run(S.rebase(st.gid, { name, currency: to }, items)); st.form = false; late = true; closeSheet(); toast('已換成 ' + to + '（' + items.length + ' 筆）'); }
      catch { ev.target.disabled = false; }
    });
    setTimeout(() => { const i = el.querySelector('#rb-rate'); if (i) i.focus(); }, 50);
  }

  function roleSheet(u) {
    const g = D().group, nm = (g.names || {})[u] || '帳號', r = g.access[u];
    const el = sheet('<h2>' + esc(nm) + '</h2><p class="muted small">目前：' + roleName(g, u) + '</p><div class="actions" style="flex-direction:column">'
      + '<button class="btn" data-x="' + (r === 'admin' ? 'edit' : 'admin') + '">' + (r === 'admin' ? '改成可編輯' : '改成管理員（可以邀請、同意認領、刪群組）') + '</button>'
      + (g.owner === meId() ? '<button class="btn" data-x="hand">把群組移交給他</button>' : '')
      + '<button class="btn danger" data-x="kick">移出群組</button><button class="btn" data-x="cancel">取消</button></div>');
    el.addEventListener('click', ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'kick') return kickSheet(u);
      if (x === 'hand') return handSheet(u);
      closeSheet();
      if (x !== 'cancel') run(S.setRole(st.gid, u, x), '已更新');
    });
  }
  /* 移出群組：他對上的名字要留著還是一起刪，當場選 */
  function kickSheet(u) {
    const d = D(), g = d.group, c = cur(), gid = st.gid, nm = (g.names || {})[u] || '帳號', p = d.people.find(x => x.uid === u), link = d.invites.some(v => !v.pid);
    const bal = p ? L.balances(d.entries, d.allPeople, c)[p.id] || 0 : 0;
    const el = sheet('<h2>移出「' + esc(nm) + '」</h2><p>移出後，他就看不到這個群組。' + (link ? '群組邀請連結會一起停用，免得他用舊連結再進來。' : '') + '</p>'
      + (bal ? '<p>「' + esc(p.name) + '」還沒結清：<b class="' + (bal > 0 ? 'pos' : 'neg') + '">' + (bal > 0 ? '別人欠他 ' : '他欠別人 ') + L.money(Math.abs(bal), c) + ' ' + esc(c) + '</b></p>' : '')
      + (p ? pick('k', 'keep', '「' + p.name + '」留在名單裡', '帳不變，之後可以再讓別人對上這個名字。', true) + pick('k', 'drop', '「' + p.name + '」也一起刪掉', '帳照樣算，沒結清的在結算頁會寫「已刪除」；可以在「最近刪除」救回。') : '')
      + '<div class="actions"><button class="btn" data-x="cancel">取消</button><button class="btn danger" data-x="ok">移出</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      const drop = !!el.querySelector('[value=drop]:checked');
      closeSheet();
      if (x !== 'ok') return;
      try { await S.kick(gid, u, drop); } catch (e) { return toast(why(e)); }
      if (link) toast('已移出「' + nm + '」，舊的群組邀請連結也停用了', '分享新連結', () => { if (st.gid === gid) shareInvite(null, '加入「' + D().group.name + '」一起分帳'); });
      else toast('已移出「' + nm + '」');
    });
  }
  /* 移交群組：建立者要先交給別人才能離開。u＝先選好的帳號 */
  function handSheet(u0) {
    const d = D(), g = d.group, gid = st.gid, us = Object.keys(g.access || {}).filter(u => u !== meId()), nm = u => (g.names || {})[u] || '帳號';
    const el = sheet('<h2>移交群組</h2><p>你是建立這個群組的人，要先交給別人才能離開。' + (us.length ? '要交給誰？' : '現在群組裡只有你一個帳號，還沒有人可以接手。') + '</p>'
      + us.map(u => { const p = d.people.find(x => x.uid === u); return pick('h', u, nm(u), roleName(g, u) + (p ? '・對上「' + p.name + '」' : '・還沒對上名字'), u === u0 || us.length === 1); }).join('')
      + '<p class="muted small">' + (us.length ? '交出去之後，他就是建立者，只有他能再交回來。你還是管理員，可以留下，也可以離開。' : '先到「成員」分享邀請連結，等對方加入再來移交；整個群組都不要了，就直接刪除。') + '</p><div class="err" id="h-err"></div><div class="actions">'
      + (us.length ? '<button class="btn" data-x="go">移交並離開</button><button class="btn primary" data-x="stay">移交，我留下</button>' : '<button class="btn" data-x="close">關閉</button>') + '</div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'close') return closeSheet();
      const u = (el.querySelector('input:checked') || {}).value, bs = [...el.querySelectorAll('.actions button')];
      if (!u) { el.querySelector('#h-err').textContent = '先選要交給誰'; return; }
      if (!(await confirmBox('把「' + g.name + '」移交給「' + nm(u) + '」' + (x === 'go' ? '，然後離開？' : '？') + '\n交出去之後，只有他能再交回來。' + (x === 'go' ? '離開後要再加入，得請他給你邀請連結。' : ''), x === 'go' ? '移交並離開' : '移交', true))) return;
      bs.forEach(b => { b.disabled = true; });
      try { await S.handOver(gid, u); } catch (e) { bs.forEach(b => { b.disabled = false; }); return toast(ruleWhy(e)); }
      if (el.isConnected) closeSheet();
      if (x === 'go') await leaveGroup(gid, '已移交給「' + nm(u) + '」，你也離開了'); else toast('已移交給「' + nm(u) + '」');
    });
  }
  async function leaveGroup(gid, ok) { const p = mePerson(); if (p) await S.unlink(gid, p.id).catch(() => { }); await run(S.leave(gid), ok); go(null); }

  /* 已刪除的群組：管理員能救回；永久清除只有建立者能按 */
  function groupBinSheet() {
    const el = sheet('<h2>已刪除的群組</h2><ul class="list">' + goneGroups().map(g => '<li class="wrap"><div class="grow">' + esc(g.name) + '<div class="muted small">' + (g.purge ? '清除到一半' : g.delAt ? (S.local ? '' : esc(g.delBy === meId() ? '我' : (g.names || {})[g.delBy] || '管理員') + ' ') + when(g.delAt) + ' 刪的' : '') + '</div></div>'
      + (g.purge ? '' : '<button class="btn sm" data-r="' + esc(g.id) + '">救回</button>') + (S.local || g.owner === meId() ? '<button class="btn sm danger" data-k="' + esc(g.id) + '">' + (g.purge ? '繼續清除' : '永久清除') + '</button>' : '') + '</li>').join('')
      + '</ul><p class="muted small">救回後，帳目和成員都會回來。永久清除會把這個群組的資料真的刪掉，救不回來' + (S.local ? '' : '；只有建立群組的人能清除') + '。</p><div class="actions"><button class="btn" data-x="close">關閉</button></div>');
    el.addEventListener('click', async ev => {
      const b = ev.target, t = b.dataset || {};
      if (t.x) return closeSheet();
      const g = st.gone.find(x => x.id === (t.r || t.k)); if (!g) return;
      const li = b.closest('li'), bs = [...li.querySelectorAll('button')], was = b.textContent;
      if (t.k && !(await confirmBox('永久清除「' + g.name + '」？\n帳目、成員、邀請連結都會真的刪掉，救不回來。要留底的話先按取消，救回後到「設定」下載 Excel。', '永久清除', true))) return;
      bs.forEach(x => { x.disabled = true; });
      if (t.k) b.textContent = '清除中…';
      try { await (t.k ? S.purgeGroup(g.id) : S.reviveGroup(g.id)); toast((t.k ? '已清除「' : '已救回「') + g.name + '」'); }
      catch (e) { toast(t.k ? ruleWhy(e) : why(e)); b.textContent = was; bs.forEach(x => { x.disabled = false; }); return; }
      li.remove();
      if (el.isConnected && !el.querySelector('li')) closeSheet();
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
  /* 已經發過的就用同一個，停用時才不會漏掉 */
  async function shareInvite(pid, title) {
    if (navigator.onLine === false || !st.link) return toast('現在連不上，連上後再分享邀請連結');
    const v = D().invites.find(x => (x.pid || null) === pid), gid = st.gid;
    try { shareLink(title, linkOf(gid, v ? v.id : await run(S.makeInvite(gid, pid)))); } catch { }
  }
  async function startJoin(inv) {
    if (st.gid) { st.gid = null; st.d = null; S.open(null); }
    const j = st.join = { ...inv };
    if (enterJoined()) return;
    render();
    try { j.info = (await S.inviteInfo(j.gid, j.tok)) || null; } catch (e) { if (e && e.code === 'permission-denied') j.info = null; else j.fail = true; }
    if (st.join === j) render();
  }
  function leaveJoin(gid) { st.join = null; Nav.replace(gid ? 'g/' + gid + '/entries' : ''); route(); }
  /* 本來就在群組裡的人點邀請連結（LINE 群組裡的連結常被當成入口）：直接進去，不用再按一次「加入」 */
  function enterJoined() {
    const j = st.join;
    if (!j || j.busy || !st.groups.some(g => g.id === j.gid)) return false;
    st.claim = { gid: j.gid, tok: j.tok };
    leaveJoin(j.gid);
    return true;
  }
  /* 進去之後，如果那是個人連結、自己又還沒對上名字，就順便對上 */
  async function settleClaim() {
    const c = st.claim, d = D();
    if (!c || c.gid !== st.gid || !d.ready) return;
    st.claim = null;
    if (mePerson()) return;
    try {
      const i = await S.inviteInfo(c.gid, c.tok), p = i && i.pid && D().people.find(x => x.id === i.pid);
      if (p && !p.uid && !mePerson()) { await S.claimByInvite(c.gid, p.id, c.tok); toast('帳目上的「' + p.name + '」就是你'); }
    } catch { }
  }
  function joinHtml() {
    const j = st.join, i = j.info;
    if (j.fail) return '<div class="card"><p>連不上，讀不到這個邀請。</p><div class="row"><button class="btn" data-act="join-no">回首頁</button><button class="btn primary" data-act="join-retry">再試一次</button></div></div>';
    if (i === undefined) return '<div class="hero"><p class="muted">讀取邀請…</p></div>';
    if (!i) return '<div class="card"><p>這個邀請連結已經停用或不存在，請跟邀請你的人要一個新的。</p><button class="btn" data-act="join-no">回首頁</button></div>';
    return '<div class="card"><h2>加入「' + esc(i.gname) + '」</h2>' + (i.pid ? '<p>加入後，帳目上的「<b>' + esc(i.pname) + '</b>」就是你（' + esc(S.me().name) + '）。</p>' : '<p>加入後，選你在群組裡的名字（要管理員同意）。</p>')
      + '<div class="row"><button class="btn" data-act="join-no"' + (j.busy ? ' disabled' : '') + '>不要</button><button class="btn primary" data-act="join-yes"' + (j.busy ? ' disabled' : '') + '>' + (j.busy ? '加入中…' : '加入') + '</button></div></div>';
  }
  async function doJoin() {
    const j = st.join; if (!j || j.busy) return;
    j.busy = true; render();
    try { await S.join(j.gid, j.tok); } catch (e) { j.busy = false; toast(e && e.code === 'permission-denied' ? '加入不了：這個連結剛停用，或群組已經刪除，請問邀請你的人。' : why(e)); return render(); }
    let taken = false;
    if (j.info.pid) try { await S.claimByInvite(j.gid, j.info.pid, j.tok); } catch { taken = true; }
    st.fresh = { gid: j.gid, at: Date.now() }; setTimeout(() => { if (st.gid === j.gid && !D().group) redraw(); }, 8100);
    leaveJoin(j.gid);
    if (taken) toast('已加入，但「' + j.info.pname + '」已經有人對上了。請在下面選別的名字，或新增自己。', '知道了', null, 20000); else toast('已加入');
  }

  /* ---------- 點擊 ---------- */
  document.addEventListener('click', async ev => {
    if (ev.target.closest('[data-grip]')) return; // 排序的手把：不是打開群組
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
        const tr = L.settle(L.balances(d.entries, d.allPeople, cur()), d.people.map(p => p.id))[+b.dataset.i]; if (!tr) break;
        const amt = tr.cents / 100;
        if (!(await confirmBox(pname(tr.from) + ' 已經付給 ' + pname(tr.to) + ' ' + L.money(tr.cents, cur()) + ' ' + cur() + '？', '記為已還'))) break;
        run(S.saveEntry(st.gid, L.newId(20), { kind: 'transfer', title: '還錢', amount: amt, currency: cur(), rate: 1, date: today(), payers: { [tr.from]: amt }, split: { mode: 'exact', parts: { [tr.to]: amt } }, note: '', at: Date.now(), by: meId() }), '已記下還錢');
        break;
      }
      case 'copy-settle': {
        const c = cur(), tr = L.settle(L.balances(d.entries, d.allPeople, c), d.people.map(p => p.id)), all = L.stats(d.entries, d.allPeople, c).spend;
        copy('【' + d.group.name + '】結算（到 ' + today().replace(/-/g, '/') + '，單位 ' + L.curLabel(c) + '）\n' + (tr.length ? tr.map(t => pname(t.from) + ' 給 ' + pname(t.to) + '：' + L.money(t.cents, c)).join('\n') : '大家都打平了，不用轉帳。') + '\n總支出：' + L.money(all, c), '已複製，貼到聊天群組就好');
        break;
      }
      case 'f-clear': st.f = F0(); render(); break;
      case 'f-more': st.f.n += 150; redrawList(); break;
      case 'bulk': bulkSheet(); break;
      case 'approve-all': {
        const list = d.people.filter(p => p.claim), gid = st.gid;
        if (!(await confirmBox('同意這 ' + list.length + ' 個人的申請？\n' + list.map(p => (p.claimName || '某個帳號') + ' → ' + p.name).join('\n'), '全部同意'))) break;
        try { for (const p of list) await run(S.approve(gid, p.id, true)); toast('已同意 ' + list.length + ' 個人'); } catch { }
        break;
      }
      case 'claim': run(S.requestClaim(st.gid, id), '已送出申請，等管理員同意'); break;
      case 'claim-cancel': run(S.requestClaim(st.gid, id, true), '已取消'); break;
      case 'add-me': editPersonSelf(); break;
      case 'approve': run(S.approve(st.gid, id, true), '已同意'); break;
      case 'deny': run(S.approve(st.gid, id, false), '已拒絕'); break;
      case 'invite-group': shareInvite(null, '加入「' + d.group.name + '」一起分帳'); break;
      case 'invite-person': { const p = d.people.find(x => x.id === id); if (p) shareInvite(id, p.name + '，加入「' + d.group.name + '」一起分帳'); break; }
      case 'invites': invitesSheet(); break;
      case 'role': roleSheet(b.dataset.u); break;
      case 'save-group': {
        const name = $('#g-name').value.trim(), currency = $('#g-cur').value;
        if (!name) return toast('要填名稱');
        if (currency === d.group.currency || !d.entries.length) { run(S.saveGroup(st.gid, { name, currency }), '已儲存').then(() => { st.form = false; if (late && !sheetEl()) render(); }, () => { }); break; }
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
      case 'leave': if (await confirmBox('離開「' + d.group.name + '」？之後要再加入，得請管理員給你新的邀請連結。', '離開', true)) await leaveGroup(st.gid, '已離開'); break;
      case 'hand': handSheet(); break;
      case 'drop-group': {
        const gid = st.gid, name = d.group.name;
        if (!(await confirmBox('刪除「' + name + '」？' + (S.local ? '' : '所有成員都會看不到這個群組。') + '\n帳目會先留著，刪錯了可以到群組列表最下面的「已刪除的群組」救回。', '刪除群組', true))) break;
        const done = run(S.dropGroup(gid)); go(null); await done; // 先回列表再等存好，不會閃過「已經刪除了」那一頁
        toast('已刪除「' + name + '」', '復原', () => run(S.reviveGroup(gid), '已救回「' + name + '」')); break;
      }
      case 'g-bin': groupBinSheet(); break;
      case 'g-revive': run(S.reviveGroup(st.gid), '已救回'); break;
      case 'move-local': {
        if (!(await confirmBox('把這台裝置的 ' + S.localCount() + ' 個本機群組搬進帳號？搬完可以選擇要不要清掉本機的。', '搬進帳號'))) break;
        if (navigator.onLine === false) { toast('現在沒有網路，連上後再搬'); break; }
        b.disabled = true; b.textContent = '搬移中…';
        const slow = setTimeout(() => toast('網路比較慢，還在搬，先不要關掉', '', null, 10000), 10000);
        try { await S.moveLocal((n, all) => { b.textContent = '搬移中 ' + n + '/' + all; }); toast('搬好了'); if (await confirmBox('要清掉這台裝置裡本機模式的資料嗎？（帳號裡已經有一份）' + (S.localCount(true) ? '\n「已刪除的群組」有 ' + S.localCount(true) + ' 個沒有搬，會一起清掉。' : ''), '清掉')) S.clearLocal(); else localStorage.setItem('es-move-skip', '1'); render(); }
        catch (e) { toast('沒有搬完：' + why(e) + '再按一次會接著搬，不會重複。', '知道了', null, 12000); render(); }
        clearTimeout(slow);
        break;
      }
      case 'skip-move': localStorage.setItem('es-move-skip', '1'); render(); break;
      case 'join-yes': doJoin(); break;
      case 'join-no': leaveJoin(null); break;
      case 'join-retry': startJoin(st.join); break;
      case 'copy-url': copy(location.origin + location.pathname + location.hash, '已複製，打開 Safari 或 Chrome 貼上'); break;
      case 'bin': binSheet(); break;
      case 'sign-out': S.signOut(); break;
      case 'check-update': { b.disabled = true; const c = await checkUpdate(); b.disabled = false; toast(c.fail ? '連不上網站，等一下再試' : c.v !== VERSION ? '有新版 v' + c.v + '，按「手動更新」就能換' : '已經是最新版'); break; }
      case 'force-update': forceUpdate(b); break;
      case 'share-site': shareLink('分得清：多人分帳', siteUrl()); break;
      case 'import': { const f = $('#imp-file'); if (f) { f.value = ''; f.click(); } break; }
    }
  });

  /* ---------- 匯入 Excel（v1.3，只有管理員） ---------- */
  async function importFile(file) {
    const gid = st.gid;
    if (!isAdmin()) return toast('只有管理員能匯入');
    if (file.size > 20e6) return toast('檔案太大，看起來不是分得清匯出的 Excel');
    toast('讀取中…', '', null, 20000);
    let f;
    try {
      const buf = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : file; // 測試會直接給檔案內容
      f = await X.read(await X.load(), buf);
    }
    catch (e) { return toast(why(e)); }
    $('#toast').style.display = 'none';
    if (gid !== st.gid || !D().group) return;
    const p = X.plan(f, { ...D(), bin: D().bin || [] }, { uid: meId() });
    if (p.err) return sheet('<h2>不能匯入</h2><p>' + esc(p.err) + '</p><div class="actions"><button class="btn primary" data-x="ok">好</button></div>', el => el.addEventListener('click', e => { if (e.target.dataset.x) closeSheet(); }));
    importSheet(gid, p);
  }
  function importSheet(gid, p) {
    const g = D().group, line = x => esc(x.e.date) + '　' + esc(x.e.title || L.KINDS[x.e.kind]) + '　' + L.plain(x.e.amount, x.e.currency) + ' ' + esc(x.e.currency);
    const newCats = (p.cats || []).filter(c => !(g.cats || []).some(x => x.id === c.id)).map(c => c.name), newCurs = (p.curs || []).filter(c => !(g.curs || []).includes(c));
    let h = '<h2>從 Excel 匯入</h2><p><b>會新增 ' + p.add.length + ' 筆</b>' + (p.dup.length ? '，' + p.dup.length + ' 筆群組裡已經有了（先跳過）' : '') + (p.bad.length ? '，' + p.bad.length + ' 筆看不懂（不會匯入）' : '') + '。</p><p class="muted small" id="imp-more"></p>';
    if (p.dup.length) h += '<h3>群組裡已經有的</h3><p class="muted small">要照樣再匯入一次就打勾（會變成兩筆）。</p><div style="max-height:32vh;overflow:auto">' + p.dup.map((x, i) => '<label class="pick"><input type="checkbox" data-dup="' + i + '"><span>' + line(x) + '<span class="muted small">第 ' + x.n + ' 列</span></span></label>').join('') + '</div>';
    if (p.bad.length) h += '<h3>看不懂的</h3><ul class="list small">' + p.bad.slice(0, 50).map(x => '<li>第 ' + x.n + ' 列：' + esc(x.why) + '</li>').join('') + (p.bad.length > 50 ? '<li>還有 ' + (p.bad.length - 50) + ' 筆沒列出來</li>' : '') + '</ul>';
    h += '<div class="err" id="imp-err"></div><div class="actions"><button class="btn" data-x="cancel">取消</button><button class="btn primary" data-x="ok">匯入</button></div>';
    const el = sheet(h), ok = el.querySelector('[data-x="ok"]');
    const picks = () => [...p.add, ...p.dup.filter((_, i) => el.querySelector('[data-dup="' + i + '"]').checked)];
    const sum = () => {
      const list = picks(), ppl = p.people(list);
      el.querySelector('#imp-more').textContent = [ppl.length && '會新增成員：' + ppl.map(([, o]) => o.name + (o.deleted ? '（已刪除）' : '')).join('、'), newCats.length && '會新增分類：' + newCats.join('、'), newCurs.length && '會新增自訂幣別：' + newCurs.join('、')].filter(Boolean).join('。');
      ok.textContent = list.length ? '匯入 ' + list.length + ' 筆' : '沒有要匯入的'; ok.disabled = !list.length;
    };
    sum();
    el.addEventListener('change', sum);
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'cancel') return closeSheet();
      const list = picks(); if (!list.length) return;
      ok.disabled = true; ok.textContent = '匯入中…';
      const patch = {}; if (p.cats) patch.cats = p.cats; if (p.curs) patch.curs = p.curs;
      const entries = list.map(({ e }) => { const { id, ...o } = e; return [id, o]; });
      try { await S.importAll(gid, { patch: Object.keys(patch).length ? patch : null, people: p.people(list), entries }, (n, all) => { ok.textContent = '匯入中 ' + n + '/' + all; }); }
      catch (e) { el.querySelector('#imp-err').textContent = '沒有匯入完：' + why(e) + '再按一次會接著匯入，不會重複。'; ok.disabled = false; ok.textContent = '再試一次'; return; }
      closeSheet(); toast('已匯入 ' + list.length + ' 筆');
    });
  }
  $('#view').addEventListener('change', ev => { if (ev.target.id === 'imp-file' && ev.target.files && ev.target.files[0]) importFile(ev.target.files[0]); });

  /* ---------- 首頁群組拖拉排序（v1.3）：按住右邊的 ≡ 上下拖；鍵盤用上下鍵 ---------- */
  let drag = null, sortWarned = false;
  function saveSort(ul) {
    const ids = [...ul.children].map(li => li.dataset.id).filter(Boolean);
    const f = document.activeElement && document.activeElement.matches && document.activeElement.matches('[data-grip]') ? document.activeElement.closest('li').dataset.id : null;
    S.saveOrder(ids).catch(e => {
      if (e && e.code === 'permission-denied') { if (!sortWarned) toast('排序先存在這台裝置。要手機和電腦同一個順序，資料庫規則要更新到 v1.3，請告訴網站擁有者。', '', null, 8000); sortWarned = true; }
      else toast(why(e));
    });
    if (f) { const g = document.querySelector('#glist [data-id="' + f + '"] [data-grip]'); if (g) g.focus(); }
  }
  document.addEventListener('pointerdown', ev => {
    const g = ev.target.closest && ev.target.closest('[data-grip]'); if (!g || drag || ev.button > 0) return;
    ev.preventDefault();
    const li = g.closest('li');
    try { g.setPointerCapture(ev.pointerId); } catch { }
    drag = { li, ul: li.parentNode, y: ev.clientY, pid: ev.pointerId, moved: false };
    li.classList.add('drag'); drag.ul.classList.add('sorting');
  });
  document.addEventListener('pointermove', ev => {
    if (!drag || ev.pointerId !== drag.pid) return;
    ev.preventDefault();
    const { li, ul } = drag;
    let dy = ev.clientY - drag.y;
    for (; ;) { // 拖過上一列或下一列的一半就換位置
      const prev = li.previousElementSibling, next = li.nextElementSibling;
      if (dy < 0 && prev && -dy > prev.offsetHeight / 2) { ul.insertBefore(li, prev); drag.y -= prev.offsetHeight; dy += prev.offsetHeight; drag.moved = true; }
      else if (dy > 0 && next && dy > next.offsetHeight / 2) { ul.insertBefore(next, li); drag.y += next.offsetHeight; dy -= next.offsetHeight; drag.moved = true; }
      else break;
    }
    li.style.transform = 'translateY(' + dy + 'px)';
  }, { passive: false });
  const endDrag = ev => {
    if (!drag || ev.pointerId !== drag.pid) return;
    const { li, ul, moved } = drag; drag = null;
    li.classList.remove('drag'); ul.classList.remove('sorting'); li.style.transform = '';
    if (moved) saveSort(ul); else if (late && !sheetEl()) render();
  };
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    const g = ev.target.closest && ev.target.closest('[data-grip]'); if (!g) return;
    ev.preventDefault();
    const li = g.closest('li'), ul = li.parentNode, o = ev.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
    if (!o) return;
    if (ev.key === 'ArrowUp') ul.insertBefore(li, o); else ul.insertBefore(o, li);
    g.focus(); saveSort(ul);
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
  $('#acct').addEventListener('click', () => Nav.run(() => { if (Nav.get() !== 'sys') Nav.push('sys'); route(); }));
  window.addEventListener('hashchange', route);
  window.addEventListener('online', () => syncLabel());
  window.addEventListener('offline', () => syncLabel());
  function syncLabel() {
    const off = navigator.onLine === false, bad = st.auth === 'in' && !S.local && (off || !st.link), el = $('#conn');
    $('#sync').textContent = off ? '離線' : bad ? '連不上' : st.pending ? '上傳中…' : '';
    el.style.display = bad ? 'block' : 'none';
    el.textContent = !bad ? '' : (off ? '沒有網路。' : '連不上資料庫，可能是訊號不好，或今天的免費額度用完了（每天下午 3～4 點重新計算）。') + '先顯示這台存著的資料；記的帳會先存著，連上後自動上傳。';
  }

  // 有視窗開著、或設定頁打到一半時先不重畫，免得打的字不見
  $('#view').addEventListener('input', ev => { if (/^g-/.test(ev.target.id)) st.form = true; });
  $('#view').addEventListener('change', ev => { if (/^g-/.test(ev.target.id)) st.form = true; });
  const redraw = () => {
    if (sheetEl() || st.form || drag) late = true;
    else if (document.activeElement && document.activeElement.id === 'f-q') { late = true; redrawList(); } // 正在打搜尋字：只換清單，離開搜尋框再整頁補畫
    else render();
  };
  $('#view').addEventListener('input', ev => { if (ev.target.id === 'f-q') { st.f.q = ev.target.value; st.f.n = 150; redrawList(); } });
  $('#view').addEventListener('change', ev => { const k = { 'f-who': 'who', 'f-cat': 'cat', 'f-mon': 'mon' }[ev.target.id]; if (k) { st.f[k] = ev.target.value; st.f.n = 150; redrawList(); } });
  $('#view').addEventListener('focusout', ev => { if (ev.target.id === 'f-q') setTimeout(() => { if (late && !sheetEl() && !st.form && (document.activeElement || {}).id !== 'f-q') render(); }, 200); });
  let linkT = null;
  S.start({
    state(s, info) { st.auth = s; st.info = info || {}; if (s !== 'in') { st.groups = []; st.gone = []; st.gotGroups = false; } route(); syncLabel(); },
    groups(list, gone) {
      st.groups = list; st.gone = gone || []; st.gotGroups = true;
      if (st.join) enterJoined(); else if (!st.gid || !list.some(g => g.id === st.gid)) redraw();
    },
    group(gid, data) { if (gid !== st.gid) return; st.d = data; redraw(); settleClaim(); },
    /* 斷線先等 7 秒再說，免得訊號閃一下就跳出來 */
    link(ok) {
      const set = v => { if (st.link === v) return; st.link = v; syncLabel(); if (!st.join) redraw(); };
      clearTimeout(linkT);
      if (ok) set(true); else linkT = setTimeout(() => set(false), navigator.onLine === false ? 300 : 7000);
    },
    pending(n) { st.pending = n; syncLabel(); },
    order(o) { st.order = o; if (!st.gid && !st.sys && !st.join) redraw(); },
    error(e, where) { if (e && e.code === 'permission-denied' && where === 'group') { toast('你已經不在這個群組了'); go(null); } else if (where === 'late') toast('有一筆沒有存成功：' + why(e)); }
  });
  new MutationObserver(() => { if (!sheetEl() && late && !st.form) render(); }).observe($('#sheet-root'), { childList: true });
  syncLabel();

  /* 離線與更新（PWA） */
  if ('serviceWorker' in navigator && !window.SW_OFF) {
    const sw = navigator.serviceWorker;
    let had = !!sw.controller; // 第一次打開時還沒有：裝好後不用重新整理，免得打斷正在登入的人
    sw.register('sw.js').then(reg => {
      swReg = reg;
      if (navigator.onLine !== false) checkUpdate(); // 打開時記一次「上次檢查」
      const ask = w => { $('#update').style.display = 'block'; $('#update').onclick = () => w.postMessage('skip'); };
      if (reg.waiting && had) reg.waiting.postMessage('skip'); // 上次就下載好的新版：一打開直接換
      reg.addEventListener('updatefound', () => { const w = reg.installing; w && w.addEventListener('statechange', () => { if (w.state === 'installed' && sw.controller) ask(w); }); });
      let seen = Date.now();
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - seen > 36e5) { seen = Date.now(); reg.update().catch(() => { }); checkUpdate(); } }); // 放在背景很久的，回來時看有沒有新版
    }).catch(() => { });
    let done = false;
    sw.addEventListener('controllerchange', () => {
      if (!had) { had = true; return; }
      if (done) return;
      // 表單填到一半就先不換，按上面那條才換
      if (sheetEl() && dirty) { $('#update').style.display = 'block'; $('#update').onclick = () => location.reload(); return; }
      done = true; location.reload();
    });
  }
  window.__app = { st, VERSION, BUILT, importFile };
})();
