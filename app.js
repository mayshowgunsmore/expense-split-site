/* 畫面操作。路由用網址的 #：
   ''                 首頁（群組列表）
   #sys               系統設定（帳號、版本與更新、分享網站）
   #g/<群組>/<分頁>    群組（entries 帳目、settle 結算、stats 統計、people 成員、settings 設定）
   #join/<群組>/<碼>   邀請連結 */
(() => {
  'use strict';
  const VERSION = '1.5.2';
  const BUILT = '2027-01-01 18:11'; // 上架時間（台灣時間到分鐘），上架工具 tools/pages/publish.sh 會填；空的＝還沒上架的開發版
  const L = window.L, S = window.Store, X = window.X;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => L.today();

  // gone＝已刪除的群組；gotGroups＝群組清單拿到了；link＝連得上資料庫；join＝正在看的邀請；form＝設定頁有打到一半的字
  // order＝首頁群組的排序；sys＝正在看系統設定
  // fundAll＝結算頁連公費一起算（按了「結清公費」）；invRole＝邀請連結加入後的權限
  const st = { auth: null, info: {}, groups: [], gone: [], gotGroups: false, gid: null, tab: 'entries', d: null, pending: 0, link: true, join: null, claim: null, form: false, order: null, sys: false, fundAll: false, invRole: 'edit' };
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
  /* 要新版資料庫規則才能做的事：移交、永久清除（v1.2）、群組排序存進帳號（v1.3）、固定支出、收費項目、封存、修改紀錄、僅檢視（v1.4） */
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
  const meClaim = () => D().people.find(p => p.claim && p.claim === meId());
  const isAdmin = () => S.local || (D().group && D().group.access && D().group.access[meId()] === 'admin');
  const pname = id => { const p = D().allPeople.find(x => x.id === id); return p ? p.name : '（已刪除）'; };
  const catName = id => { const c = ((D().group || {}).cats || []).find(x => x.id === id); return c ? c.name : '其他'; };
  const roleName = (g, u) => u === g.owner ? '建立者' : (g.access || {})[u] === 'admin' ? '管理員' : (g.access || {})[u] === 'view' ? '僅檢視' : '可編輯'; // 建立者一定也是管理員
  /* v1.4：僅檢視、封存的群組只能看 */
  const roleOf = () => S.local ? 'admin' : ((D().group || {}).access || {})[meId()] || '';
  const archived = () => !!(D().group && D().group.archived);
  const canEdit = () => !archived() && ['admin', 'edit'].includes(roleOf());
  /* v1.5：非管理員只能新增「自己」一位（編號固定 u-<登入編號>、直接對上自己），也只能改、刪、救回那一位；
     它要是對上別人了，就只剩管理員能動。以前加的成員沒有 by，一律算管理員的 */
  const selfPid = () => 'u-' + meId();
  const isMine = p => !!p && !S.local && p.id === selfPid() && p.by === meId() && (!p.uid || p.uid === meId());
  const canManage = p => canEdit() && !!p && (isAdmin() || isMine(p));
  const roWhy = () => archived() ? '這個群組已經封存，只能看。' + (isAdmin() ? '要改的話，先到「設定」解除封存。' : '') : '你在這個群組是「僅檢視」，只能看，不能改。';
  const NEED14 = '要先更新資料庫規則（v1.4）才能用這個功能，請告訴網站擁有者。';
  const has14 = () => S.local || D().rules14 !== false;
  /* 公費（v1.4）：群組的 fund＝公費那個成員的編號 */
  const fundId = () => (D().group || {}).fund || '';
  const isFund = id => !!id && id === fundId();
  /* 算結餘、結算、統計用的帳：拿掉還沒到日期的（預定） */
  const live = () => L.counted(D().entries);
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
    $('#fab').classList.toggle('hidden', !(inGroup && !bare && st.tab === 'entries' && D().group && canEdit()));
    $('#acct').classList.toggle('hidden', st.auth !== 'in' || !!inGroup); // 「系統設定」只在首頁
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === st.tab));
  }
  function render() {
    const v = $('#view');
    st.form = late = false;
    if (st.auth === 'loading' || st.auth == null) { chrome('分得清', false); v.innerHTML = '<div class="hero"><p class="muted">載入中…</p></div>'; return; }
    if (st.auth === 'out') { chrome('分得清', false); v.innerHTML = loginHtml(); mountGsi(); return; }
    if (st.join) { chrome('加入群組', false); v.innerHTML = joinHtml(); return; }
    if (!st.gid && st.sys) { chrome('系統設定', true, true); v.innerHTML = sysHtml(); return; }
    if (!st.gid) { chrome('分得清', false); v.innerHTML = homeHtml(); keepFocus(); return; }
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
    const ro = !canEdit() && roleOf() ? '<div class="warnbox">' + esc(roWhy()) + '</div>' : '';
    v.innerHTML = ro + ({ entries: entriesHtml, settle: settleHtml, stats: statsHtml, people: peopleHtml, settings: settingsHtml })[st.tab]();
    genPlans(); keepFocus();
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
      + (cloud ? '<div id="g-btn" class="g-btn"></div><button class="btn primary block" data-act="signin" id="g-fb">用 Google 登入</button><p class="muted small">登入後資料跟著帳號走，換手機也在；可以邀請朋友一起記。</p><p id="g-alt-slot" class="muted small hidden" style="text-align:center;margin:4px 0 0"></p>'
        : st.info.noSdk ? '<p class="muted small">目前連不到 Google 登入元件（可能是沒有網路或被網路擋住了）。檢查網路後重新整理即可登入，或先用本機模式。</p><button class="btn block" data-act="reload">重新整理再試</button>'
        : '<p class="muted small">這個網站還沒接上雲端資料庫，目前只能用本機模式。</p>')
      + (st.info.msg ? '<p class="err">' + esc(st.info.msg) + '</p>' : '')
      + (inv ? '' : '<button class="btn block" data-act="local" style="margin-top:8px">先在這台試用（本機模式）</button><p class="muted small">本機模式不用登入，資料只存在這台裝置的瀏覽器，不能邀請別人；之後登入可以搬進帳號。' + (shortKeep() ? '這台的瀏覽器超過 7 天沒打開這個網站，就會自動清掉，只適合先試試看。' : '') + '</p>')
      + '</div><p class="muted small" style="text-align:center">v' + VERSION + '</p>';
  }
  function mountGsi() {
    if (inApp() || !S.mountGoogleBtn || !S.gsiClientId || !S.gsiClientId()) return;
    const box = $('#g-btn'), fb = $('#g-fb'), slot = $('#g-alt-slot');
    if (!box || !fb || !slot) return;
    S.mountGoogleBtn(box, msg => { if (msg) { st.info.msg = msg; render(); } }).then(ok => {
      if (!ok || !box.isConnected || !fb.isConnected || !slot.isConnected) return;
      fb.className = 'linkbtn';
      fb.textContent = '改用傳統視窗登入';
      slot.appendChild(fb);
      slot.classList.remove('hidden');
    }).catch(() => { });
  }

  /* 首頁群組的順序：自己排過的照排；還沒排進去的（新建、剛加入）放最上面，新的在前 */
  function sorted() {
    const o = st.order || [], at = id => o.indexOf(id);
    return st.groups.filter(g => !g.archived).sort((a, b) => {
      const x = at(a.id), y = at(b.id);
      if (x < 0 || y < 0) return x < 0 && y < 0 ? (b.at || 0) - (a.at || 0) : x < 0 ? -1 : 1;
      return x - y;
    });
  }
  const gRow = (g, many) => '<li class="tap" tabindex="0" role="button" data-act="open" data-id="' + esc(g.id) + '"><div class="ico">' + esc((g.name || '?').slice(0, 1)) + '</div><div class="grow">' + esc(g.name) + '<div class="muted small">' + esc(L.curLabel(g.currency)) + (!S.local && roleName(g, meId()) !== '可編輯' ? '・' + roleName(g, meId()) : '') + '</div></div>'
    + (many ? grip(g.name) : '<span class="muted">›</span>') + '</li>';
  const grip = name => '<button class="grip ds-handle" data-grip aria-label="排序「' + esc(name) + '」：按住上下拖，或用上下鍵">≡</button>';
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
      if (!list.length) h += '<p class="muted">群組都封存了，在下面「已封存」裡。</p>';
      h += '<ul class="list" id="glist">' + list.map(g => gRow(g, many)).join('') + '</ul>';
      if (many) h += '<p class="muted small" style="margin-bottom:0">按住右邊的 ≡ 上下拖，可以排群組的順序。</p>';
    }
    h += '</div>';
    // 封存的群組（v1.4）：收在最下面，預設摺起來
    const arc = st.groups.filter(g => g.archived).sort((a, b) => (b.arcAt || 0) - (a.arcAt || 0));
    if (arc.length) h += '<details class="card" id="arc"' + (st.arcOpen ? ' open' : '') + '><summary><b>已封存（' + arc.length + '）</b><span class="muted small">　結束的群組，只能看</span></summary><ul class="list">' + arc.map(g => gRow(g, false)).join('') + '</ul></details>';
    const gone = goneGroups().length;
    return h + (gone ? '<p style="text-align:center"><button class="btn sm" data-act="g-bin">已刪除的群組（' + gone + '）</button></p>' : '') + '<p class="muted small" style="text-align:center">分得清 v' + VERSION + '</p>';
  }

  /* 成員和帳目還沒拿到時先寫載入中，不然會像是帳不見了 */
  const waiting = () => D().ready ? '' : '<div class="card"><p class="muted">' + (st.link ? '載入中…' : '連不上資料庫，還看不到帳目。連上後會自動出現。') + '</p></div>';
  const binPeople = () => D().allPeople.filter(p => p.deleted && (isAdmin() || isMine(p)));
  const binCount = () => (D().bin || []).length + binPeople().length;

  /* 帳目分頁 */
  function entriesHtml() {
    if (waiting() && !D().entries.length) return waiting();
    const d = D(), bal = L.balances(live(), d.allPeople, cur()), mine = mePerson(), c = cur();
    let h = claimHtml();
    const claims = isAdmin() && !S.local ? d.people.filter(p => p.claim) : [];
    if (claims.length) h += '<div class="card"><b>' + claims.length + ' 個人申請認領名字</b> <button class="btn sm" data-act="tab" data-tab="people">去看看</button></div>';
    const next = L.nextPayer(bal, d.people);
    h += '<div class="card tape">';
    if (mine) { const b = bal[mine.id] || 0; h += '<div class="muted small">我（' + esc(mine.name) + '）的結餘</div><div class="big ' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + ' <span class="muted small">' + esc(c) + '</span></div><div class="muted small">' + (b > 0 ? '別人欠你' : b < 0 ? '你欠別人' : '目前打平') + '</div>'; }
    else h += '<div class="muted small">總支出</div><div class="big">' + L.money(L.stats(live(), d.allPeople, c).spend, c) + ' <span class="muted small">' + esc(c) + '</span></div>';
    const ahead = d.entries.filter(e => L.isFuture(e)).length;
    if (ahead) h += '<p class="muted small" style="margin:6px 0 0">' + ahead + ' 筆「預定」的帳還沒到日期，到那天才算進結餘。</p>';
    if (next && d.people.length > 1 && canEdit()) h += '<p class="small" style="margin:8px 0 0">下一筆建議由 <b>' + esc(pname(next)) + '</b> 付（目前欠最多）</p>';
    h += '</div>';
    if (!d.people.length) return h + '<div class="card"><p>' + (canEdit() ? '先到「成員」加入一起分帳的人。</p><button class="btn" data-act="tab" data-tab="people">加成員</button>' : '還沒有成員。</p>') + '</div>';
    const bin = canEdit() && binCount() ? '<p style="text-align:center"><button class="btn sm" data-act="bin">最近刪除（' + binCount() + '）</button></p>' : '';
    if (!d.entries.length) return h + '<div class="card"><p class="muted">還沒有帳目。' + (canEdit() ? '按右下角「記一筆」開始。' : '') + '</p></div>' + bin;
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
    if (on) { const s = L.stats(L.counted(all), d.allPeople, c).spend; h += '<div class="row" style="margin:0 4px"><span class="muted small grow">找到 ' + all.length + ' 筆' + (s ? '，支出共 ' + L.money(s, c) + ' ' + esc(c) : '') + '</span><button class="btn sm" data-act="f-clear">清除條件</button></div>'; }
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
    const c = cur(), soon = L.isFuture(e), bad = L.check(e, D().allPeople), ef = mine && !soon && !bad ? L.effect(e, c)[mine.id] || 0 : null;
    const who = Object.keys(e.payers || {}).filter(k => L.num(e.payers[k]) > 0);
    let icon, title, sub;
    if (e.kind === 'transfer') { icon = '<div class="ico tr">⇄</div>'; title = pname(who[0]) + ' → ' + pname(Object.keys(e.split.parts)[0]); sub = e.title || '還錢'; }
    else if (e.kind === 'income') { icon = '<div class="ico in">＋</div>'; title = e.title || '收入'; sub = who.map(pname).join('、') + ' 收到'; }
    else { icon = '<div class="ico">' + esc(catName(e.cat).slice(0, 1)) + '</div>'; title = e.title || catName(e.cat); sub = who.map(pname).join('、') + ' 付'; }
    const rec = S.local ? '' : acctName(e.by); // 誰記的：跟付錢的是同一個人就不用寫
    if (rec && !(who.length === 1 && pname(who[0]) === rec)) sub += '・' + rec + ' 記的';
    const orig = e.currency && e.currency !== c ? '<div class="muted small">' + L.plain(e.amount, e.currency) + ' ' + esc(e.currency) + '</div>' : '';
    const stale = e.bc && e.bc !== c;
    const tags = (bad ? ' <span class="pill warn">要修正</span>' : stale ? ' <span class="pill warn">要確認匯率</span>' : '') + (soon ? ' <span class="pill wait">預定</span>' : '') + (e.plan ? ' <span class="pill">固定</span>' : '') + (e.split && e.split.items ? ' <span class="pill">逐項</span>' : '');
    return '<li class="tap" tabindex="0" role="button" data-act="edit" data-id="' + esc(e.id) + '">' + icon + '<div class="grow"><div>' + esc(title) + tags + '</div><div class="muted small">' + esc(sub) + '</div>' + (e.note ? '<div class="muted small cut">' + esc(e.note) + '</div>' : '') + '</div>'
      + '<div class="amt"><div>' + (bad ? '—' : L.money(L.baseCents(e, c), c)) + '</div>' + orig + (ef ? '<div class="small ' + (ef > 0 ? 'pos' : 'neg') + '">我 ' + L.money(ef, c, true) + '</div>' : '') + '</div></li>';
  }
  /* 還沒對上名字的人：選名字或新增自己 */
  function claimHtml(noAdd) {
    if (S.local) return '';
    const d = D(), me = meId();
    if (mePerson()) return '';
    const asked = d.people.find(p => p.claim === me);
    if (asked) return '<div class="card"><b>已申請成為「' + esc(asked.name) + '」</b><p class="muted small">等管理員同意後，帳目上的「' + esc(asked.name) + '」就是你。</p><button class="btn sm" data-act="claim-cancel" data-id="' + esc(asked.id) + '">取消申請</button></div>';
    const free = d.people.filter(p => !p.uid && !p.claim && !p.fund);
    if (archived()) return '';
    return '<div class="card"><b>你在這個群組裡是誰？</b><p class="muted small">選你的名字，管理員同意後就會對上；名單裡沒有你就新增自己。</p><div class="row" style="flex-wrap:wrap;gap:6px">'
      + free.map(p => '<button class="btn sm" data-act="claim" data-id="' + esc(p.id) + '">' + esc(p.name) + '</button>').join('')
      + (canEdit() && !noAdd ? '<button class="btn sm" data-act="add-me">名單沒有我：新增我</button>' : '') + '</div></div>';
  }

  /* 結算用的資料：有公費時，平常不含公費（碰到公費的帳先不算，成員之間互相結清）；按「結清公費」才連公費一起算 */
  function settleData() {
    const d = D(), c = cur(), fid = fundId(), all = !fid || st.fundAll;
    const list = all ? live() : live().filter(e => !L.touches(e, fid));
    const bal = L.balances(list, d.allPeople, c);
    if (!all) delete bal[fid];
    const ids = d.people.map(p => p.id).filter(id => all || id !== fid);
    return { bal, tr: L.settle(bal, ids), all };
  }
  /* 公費卡片：餘額、收費項目已繳未繳 */
  function fundHtml() {
    const d = D(), c = cur(), fid = fundId(); if (!fid) return '';
    const full = L.balances(live(), d.allPeople, c), cash = -(full[fid] || 0);
    let h = '<div class="card tape"><h2><mark>公費</mark></h2><div class="muted small">公費餘額（還在公費裡的錢）</div><div class="big ' + (cash < 0 ? 'neg' : '') + '">' + L.money(cash, c) + ' <span class="muted small">' + esc(c) + '</span></div>';
    if (cash < 0) h += '<p class="small neg">公費不夠付，先墊錢的人要從公費拿回來。</p>';
    const dues = d.dues || [];
    if (dues.length) h += '<ul class="list">' + dues.map(x => {
      const paid = L.duePaid(x.id, live(), fid, c), who = (x.who || []).filter(id => d.allPeople.some(p => p.id === id)), need = Math.round(L.num(x.amount) * 100);
      const done = who.filter(id => (paid[id] || 0) >= need).length;
      return '<li class="tap" tabindex="0" role="button" data-act="due" data-id="' + esc(x.id) + '"><div class="grow">' + esc(x.name) + '<div class="muted small">每人 ' + L.money(need, c) + '・已繳 ' + done + '／' + who.length + ' 人</div></div><span class="muted">›</span></li>';
    }).join('') + '</ul>';
    else h += '<p class="muted small">還沒有收費項目。' + (isAdmin() ? '按「＋ 收費項目」開一個（例如「第一次班費 每人 500」），就能看誰繳了、誰還沒繳。' : '') + '</p>';
    if (isAdmin() && canEdit()) h += '<button class="btn sm" data-act="due-new">＋ 收費項目</button>';
    return h + '</div>';
  }

  /* 結算分頁 */
  function settleHtml() {
    if (waiting() && !D().entries.length) return waiting();
    const d = D(), c = cur(), fid = fundId(), { bal, tr, all } = settleData();
    let h = '<div class="card row"><button class="btn sm grow" data-act="copy-settle">複製成文字</button><button class="btn sm grow" data-act="excel">匯出 Excel</button></div>';
    h += fundHtml();
    h += '<div class="card' + (fid ? '' : ' tape') + '"><h2>每個人的結餘</h2>';
    if (fid) h += '<div class="seg" style="margin-bottom:6px"><button data-act="fund-mode" data-v="0" class="' + (all ? '' : 'on') + '">不含公費</button><button data-act="fund-mode" data-v="1" class="' + (all ? 'on' : '') + '">結清公費</button></div><p class="muted small">' + (all ? '連公費一起算：公費剩下的錢退給大家、不夠的大家補。' : '先不算碰到公費的帳（繳費、公費付的），只看成員之間誰墊了錢。') + '</p>';
    h += '<ul class="list">';
    for (const p of d.people) { if (!(p.id in bal)) continue; const b = bal[p.id] || 0; h += '<li><div class="grow">' + esc(p.name) + (p.uid && p.uid === meId() ? ' <span class="pill">我</span>' : '') + (p.fund ? ' <span class="pill">公費</span>' : '') + '</div><div class="amt ' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + '</div></li>'; }
    const gone = d.allPeople.filter(p => p.deleted && bal[p.id]);
    for (const p of gone) h += '<li><div class="grow">' + esc(p.name) + ' <span class="pill warn">已刪除</span></div><div class="amt">' + L.money(bal[p.id], c, true) + '</div></li>';
    h += '</ul><p class="muted small">正數＝別人欠他，負數＝他欠別人（' + esc(c) + '）。' + (d.entries.some(e => L.isFuture(e)) ? '「預定」的帳到那天才算。' : '') + '</p></div>';
    h += '<div class="card"><h2><mark>怎麼還最省事</mark></h2>';
    if (!tr.length) h += '<p class="muted">大家都打平了。</p>';
    else h += '<ul class="list">' + tr.map((t, i) => '<li><div class="grow"><b>' + esc(pname(t.from)) + '</b> 付給 <b>' + esc(pname(t.to)) + '</b><div class="amt" style="text-align:left">' + L.money(t.cents, c) + ' ' + esc(c) + '</div></div>' + (canEdit() ? '<button class="btn sm" data-act="paid" data-i="' + i + '">記為已還</button>' : '') + '</li>').join('') + '</ul>' + (canEdit() ? '<p class="muted small">按「記為已還」會新增一筆轉帳，結餘跟著更新。</p>' : '');
    return h + '</div>';
  }

  /* 統計分頁 */
  function statsHtml() {
    if (waiting() && !D().entries.length) return waiting();
    const d = D(), c = cur(), s = L.stats(live(), d.allPeople, c), y = x => L.money(x, c);
    let h = '<div class="card tape"><div class="two"><div><div class="muted small">總支出</div><div class="big">' + y(s.spend) + '</div></div><div><div class="muted small">收入（退款等）</div><div class="big">' + y(s.income) + '</div></div></div><p class="muted small">單位：' + esc(L.curLabel(c)) + '；外幣照記帳時填的匯率換算。</p></div>';
    h += '<div class="card"><h2>每個人</h2><table class="t"><tr><th>成員</th><th>付出</th><th>分攤</th><th>結餘</th></tr>';
    const bal = L.balances(live(), d.allPeople, c);
    for (const p of L.roster(d.allPeople, live())) { const r = s.per[p.id] || { paid: 0, used: 0 }, b = bal[p.id] || 0; h += '<tr><td>' + esc(p.name) + (p.deleted ? '（已刪除）' : '') + '</td><td>' + y(r.paid) + '</td><td>' + y(r.used - (r.back || 0)) + '</td><td class="' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + L.money(b, c, true) + '</td></tr>'; }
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
    const addBtns = !canEdit() ? '' : adm ? '<button class="btn sm" data-act="bulk">貼上名單</button><button class="btn sm primary" data-act="add-person">＋ 新增</button>'
      : !mePerson() && !meClaim() ? '<button class="btn sm primary" data-act="add-me">＋ 新增我</button>' : '';
    let h = claimHtml(!adm) + '<div class="card tape"><div class="row"><h2 class="grow">成員（' + d.people.length + '）</h2>' + addBtns + '</div><ul class="list">';
    for (const p of d.people) {
      const tag = p.fund ? '<span class="pill">公費</span>' : p.uid ? (p.uid === meId() ? '<span class="pill">我</span>' : '<span class="pill">已登入</span>') : p.claim ? '<span class="pill wait">申請中</span>' : '';
      h += '<li class="tap" tabindex="0" role="button" data-act="person" data-id="' + esc(p.id) + '"><div class="ico">' + esc(p.name.slice(0, 1)) + '</div><div class="grow">' + esc(p.name) + ' ' + tag
        + '<div class="muted small">' + (p.fund ? '大家繳的錢、公費付的帳都記在這裡' : '預設 ' + L.round2(L.num(p.share) || 1) + ' 份' + (p.uid && p.acct ? '・' + esc(p.acct) : '')) + '</div></div><span class="muted">›</span></li>';
    }
    h += '</ul><p class="muted small">預設份數：新增一筆時每個人預設分幾份（例如帶小孩的家庭算 1.5 份），每一筆記帳時都還能再改。' + (S.local || adm ? '' : '名字和預設份數只有管理員和新增那一位的人能改。') + '</p></div>';
    if (S.local) return h + '<div class="card"><p class="muted small">本機模式不能邀請別人。要一起記帳，先用 Google 登入，再把群組搬進帳號。</p></div>';
    const claims = d.people.filter(p => p.claim);
    if (adm && claims.length && canEdit()) h += '<div class="card"><div class="row"><h2 class="grow">認領申請</h2>' + (claims.length > 1 ? '<button class="btn sm primary" data-act="approve-all">全部同意（' + claims.length + '）</button>' : '') + '</div><ul class="list">' + claims.map(p => '<li><div class="grow"><b>' + esc(p.claimName || '某個帳號') + '</b> 想認領「' + esc(p.name) + '」</div><button class="btn sm" data-act="deny" data-id="' + esc(p.id) + '">拒絕</button><button class="btn sm primary" data-act="approve" data-id="' + esc(p.id) + '">同意</button></li>').join('') + '</ul></div>';
    if (adm && canEdit()) {
      h += '<div class="card"><h2>邀請</h2><p class="muted small">個人連結：對方登入後直接對上那個名字。群組連結：對方登入後自己選名字，要你同意。</p>'
        + '<label class="f"><span>加入後的權限</span><select id="inv-role"><option value="edit"' + (st.invRole === 'view' ? '' : ' selected') + '>可編輯（能記帳、改帳）</option><option value="view"' + (st.invRole === 'view' ? ' selected' : '') + '>僅檢視（只能看）</option></select></label>'
        + '<button class="btn block" data-act="invite-group">分享群組邀請連結</button>';
      const free = d.people.filter(p => !p.uid && !p.fund);
      if (free.length) h += '<ul class="list">' + free.map(p => '<li><div class="grow">' + esc(p.name) + '</div><button class="btn sm" data-act="invite-person" data-id="' + esc(p.id) + '">個人連結</button></li>').join('') + '</ul>';
      if (d.invites.length) h += '<p class="muted small">已發出 ' + d.invites.length + ' 個連結。<button class="btn sm" data-act="invites">管理連結</button></p>';
      h += '</div>';
    }
    const acc = Object.entries((g && g.access) || {});
    h += '<div class="card"><h2>已加入的帳號（' + acc.length + '）</h2><ul class="list">' + acc.map(([u]) => {
      const nm = (g.names || {})[u] || '帳號', linked = d.people.find(p => p.uid === u);
      return '<li><div class="grow">' + esc(nm) + (u === meId() ? ' <span class="pill">我</span>' : '') + '<div class="muted small">' + roleName(g, u) + (linked ? '・對上「' + esc(linked.name) + '」' : '・還沒對上名字') + '</div></div>'
        + (adm && canEdit() && u !== meId() && u !== g.owner ? '<button class="btn sm" data-act="role" data-u="' + esc(u) + '">設定</button>' : '') + '</li>';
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
    let h = installHtml() + '<div class="card"><h2>帳號</h2>';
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
  /* 手動更新：有新版時先確認 sw.js 已發布完再換；同版改請 SW 原子性重新抓取網站檔案，不中斷離線能力 */
  const CORE = ['./', 'index.html', 'firebase-config.js', 'logic.js', 'excel.js', 'store.js', 'drag-sort.js', 'drag-sort.css', 'app.js'];
  async function forceUpdate(b) {
    if (navigator.onLine === false) return toast('現在沒有網路，連上後再更新');
    const reset = msg => { b.disabled = false; b.textContent = '手動更新'; if (msg) toast(msg); };
    b.disabled = true; b.textContent = '更新中…';
    const c = await checkUpdate();
    if (c.fail) return reset('連不上網站，現在更新不了，等一下再試');
    const reg = swReg, sw = navigator.serviceWorker;
    if (reg && sw && sw.controller && c.v !== VERSION) {
      let swText = '';
      try { const r = await fetch(siteUrl() + 'sw.js?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) swText = await r.text(); } catch { }
      if (!swText.includes("NAME = 'es-" + c.v + "'")) return reset('新版還在發布中，等一下再按一次手動更新');
      try {
        await reg.update().catch(() => { });
        const i = reg.installing, w = reg.waiting || (i && await new Promise(res => { const f = () => { if (i.state === 'installed') res(i); else if (i.state === 'redundant') res(null); }; i.addEventListener('statechange', f); f(); setTimeout(() => res(null), 30000); }));
        if (w) { w.postMessage('skip'); return; } // 換好會自己重新整理
      } catch { }
    } else if (reg && sw && sw.controller && c.v === VERSION) {
      const ok = await new Promise(res => {
        let done = false;
        const fin = v => { if (!done) { done = true; res(v); } };
        const ch = new MessageChannel();
        ch.port1.onmessage = ev => fin(!!(ev.data && ev.data.ok));
        setTimeout(() => fin(false), 15000);
        try { sw.controller.postMessage({ type: 'refresh' }, [ch.port2]); } catch { fin(false); }
      });
      if (ok) { location.reload(); return; }
      return reset('更新失敗，保留原本的離線資料，稍後再試');
    }
    try {
      // 退回路徑：先預抓核心檔案刷掉瀏覽器 HTTP 快取，並繞過 SW 快取；全部成功才清快取與反註冊
      await Promise.all(CORE.map(async f => { const r = await fetch(new URL(f, siteUrl()).href, { cache: 'reload', headers: { 'X-SW-Bypass': '1' } }); if (!r.ok) throw new Error(String(r.status)); }));
      if (window.caches) { const ks = await caches.keys(); await Promise.all(ks.filter(k => k.startsWith('es-')).map(k => caches.delete(k))); }
      if (reg) await reg.unregister();
      location.reload();
    } catch { reset('連不上網站，保留原本的離線資料，稍後再試'); }
  }
  function settingsHtml() {
    const d = D(), g = d.group, adm = isAdmin(), curs = g.curs || [], ed = canEdit(), ga = adm && ed;
    let h = '<div class="card tape"><h2>群組</h2>';
    h += '<label class="f"><span>名稱</span><input type="text" id="g-name" maxlength="60" value="' + esc(g.name) + '"' + (ga ? '' : ' disabled') + '></label>';
    h += '<label class="f"><span>主幣別（結算用）</span><select id="g-cur"' + (ga ? '' : ' disabled') + '>' + curOptions(curs, g.currency, [g.currency]) + '</select></label>';
    if (d.entries.length && ga) h += '<p class="muted small">已經有帳目時改主幣別，要填一個換算匯率，每筆帳都照它換成新的主幣別（原幣金額不變）。</p>';
    if (ga) h += '<button class="btn primary" data-act="save-group">儲存</button>';
    else if (ed) h += '<p class="muted small">只有管理員能改名稱和主幣別。</p>';
    h += '</div>';
    if (ed) {
      h += '<div class="card"><div class="row"><h2 class="grow">自訂幣別</h2><button class="btn sm primary" data-act="cur-add">＋ 新增</button></div>';
      if (!curs.length) h += '<p class="muted small">內建幣別沒有的（例如點數、代幣），可以在這裡新增，記帳時就能選。</p>';
      else h += '<ul class="list">' + curs.map((c, i) => '<li><div class="grow">' + esc(c) + (c === g.currency ? ' <span class="pill">主幣別</span>' : '') + '</div><button class="btn sm" data-act="cur-del" data-i="' + i + '">刪除</button></li>').join('') + '</ul><p class="muted small">刪掉只是從選單拿掉，已經記的帳照樣顯示原本的名稱。</p>';
      h += '</div>';
      const cats = g.cats || [];
      h += '<div class="card"><div class="row"><h2 class="grow">支出分類</h2><button class="btn sm primary" data-act="cat-add">＋ 新增</button></div><ul class="list" id="clist">'
        + cats.map((c, i) => '<li data-id="' + esc(c.id) + '"><div class="grow">' + esc(c.name) + '</div><button class="btn sm" data-act="cat-edit" data-i="' + i + '">更改</button>' + (cats.length > 1 ? grip(c.name) : '') + '</li>').join('')
        + '</ul><p class="muted small">' + (cats.length > 1 ? '按住右邊的 ≡ 上下拖，可以排分類的順序。' : '') + '刪掉的分類，原本的帳目會顯示成「其他」。</p></div>';
      // 固定支出（v1.4）
      const plans = d.plans || [], t = today();
      h += '<div class="card"><div class="row"><h2 class="grow">固定支出</h2><button class="btn sm primary" data-act="plan-new">＋ 新增</button></div>';
      if (!plans.length) h += '<p class="muted small">房租、訂閱、每月水電這類固定的帳，設好之後時間到會自動記一筆。</p>';
      else h += '<ul class="list">' + plans.map(x => { const nx = x.stop ? '' : L.nextOccur(x, t); return '<li class="tap" tabindex="0" role="button" data-act="plan" data-id="' + esc(x.id) + '"><div class="grow">' + esc((x.tpl || {}).title || '固定支出') + (x.stop ? ' <span class="pill warn">已停止</span>' : '') + '<div class="muted small">' + esc(freqText(x)) + '・' + L.plain((x.tpl || {}).amount, (x.tpl || {}).currency || cur()) + ' ' + esc((x.tpl || {}).currency || cur()) + (nx ? '・下一次 ' + esc(nx) : x.stop ? '' : '・已經結束') + '</div></div><span class="muted">›</span></li>'; }).join('') + '</ul><p class="muted small">時間到之後，第一個打開這個群組的人會幫大家記上；很久沒人打開的話，會一次補好幾筆。</p>';
      h += '</div>';
      // 公費（v1.4）
      if (ga) h += '<div class="card"><h2>公費</h2>' + (fundId() ? '<p class="muted small">公費模式開著：成員名單多了「' + esc(pname(fundId())) + '」，繳費記成「轉給公費」，公費付的帳照常分給大家。餘額和收費項目在「結算」分頁。</p><button class="btn block" data-act="fund-off">關閉公費模式</button>'
        : '<p class="muted small">班費、社費這類先收錢再花的：開了之後成員名單多一個「公費」，可以開收費項目看誰繳了、誰還沒繳。</p><button class="btn block" data-act="fund-on">開啟公費模式</button>') + '</div>';
    }
    h += '<div class="card"><h2>匯出與匯入</h2><button class="btn block" data-act="excel">下載 Excel</button><p class="muted small">明細、逐項、每人結餘、轉帳建議、分類統計，最後一張說明怎麼看。</p>'
      + (ga ? '<button class="btn block" data-act="import">從 Excel 匯入</button><input type="file" id="imp-file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden><p class="muted small">只能匯入分得清匯出的 Excel，一次最多 2,000 筆。群組裡已經有的帳先跳過，名字對不上的會新增成員。</p>' : '') + '</div>';
    h += '<div class="card"><h2>其他</h2><button class="btn block" data-act="log" style="margin-bottom:8px">修改紀錄</button>';
    if (ed) h += '<button class="btn block" data-act="bin" style="margin-bottom:8px">最近刪除（' + binCount() + '）</button>';
    if (adm) h += g.archived ? '<button class="btn primary block" data-act="unarchive" style="margin-bottom:8px">解除封存</button>' : '<button class="btn block" data-act="archive" style="margin-bottom:8px">封存這個群組</button>';
    if (!S.local) h += g.owner === meId() ? '<button class="btn block" data-act="hand">移交或離開這個群組</button>' : '<button class="btn block" data-act="leave">離開這個群組</button>';
    if (ga) h += '<button class="btn danger block" data-act="drop-group" style="margin-top:8px">刪除這個群組</button>';
    return h + '<p class="muted small">分得清 v' + VERSION + '</p></div>';
  }
  const FREQ = { week: '每週', month: '每月', year: '每年' }, WEEK = '日一二三四五六';
  function freqText(x) {
    const s = x.start || '', d = new Date(s + 'T00:00:00Z');
    const base = x.freq === 'week' ? '每週' + WEEK[d.getUTCDay()] : x.freq === 'month' ? '每月 ' + (x.day || d.getUTCDate()) + ' 號' : x.freq === 'year' ? '每年 ' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() : '';
    return base + (x.end ? '，到 ' + x.end : '');
  }
  /* 幣別選項：內建＋自訂；extra＝清單外但要顯示的；withNew＝最後加「＋自訂幣別」 */
  function curOptions(curs, sel, extra, withNew) {
    return L.curList(curs, extra).map(([k, n]) => '<option value="' + esc(k) + '"' + (k === sel ? ' selected' : '') + '>' + esc(n === '自訂' ? k + '（自訂）' : k + ' ' + n) + '</option>').join('')
      + (withNew ? '<option value="__new"' + (sel === '__new' ? ' selected' : '') + '>＋ 自訂幣別…</option>' : '');
  }

  /* ---------- 記一筆 ---------- */
  /* opt（v1.4）：plan＝修改固定支出、repeat＝新增固定支出（預設頻率）、preset＝先帶好的內容（公費繳費） */
  function editEntry(id, opt) {
    opt = opt || {};
    const d = D(), c = cur(), gid = st.gid, people = d.people, plan = opt.plan || null, old = id ? (d.entries.find(e => e.id === id) || (d.bin || []).find(e => e.id === id && opt.peek)) : null;
    if (!people.length) return toast(canEdit() ? '先到「成員」加入一起分帳的人' : '還沒有成員');
    if (id && !old) return;
    const ro = !canEdit(); // 僅檢視、封存：只能看
    if (ro && !old) return toast(roWhy());
    const mine = mePerson(), first = (mine || people.find(p => !p.fund) || people[0]).id, eid = old ? old.id : L.newId(20); // 編號先取好：零頭給誰是照編號決定的，預覽才會跟存進去的一樣
    const e = old ? JSON.parse(JSON.stringify(old)) : plan ? { ...JSON.parse(JSON.stringify(plan.tpl || {})), date: plan.start }
      : { kind: 'expense', title: '', amount: '', currency: c, rate: 1, date: today(), cat: ((d.group.cats || [])[0] || {}).id || '', payers: { [first]: '' }, split: { mode: 'shares', parts: L.defaultParts(people) }, note: '', ...(opt.preset ? JSON.parse(JSON.stringify(opt.preset)) : {}) };
    if (!e.currency) e.currency = c;
    if (!e.split) e.split = { mode: 'shares', parts: {} };
    // 逐項（v1.4）：畫面上用 mode 'items'，存檔時變成 exact＋items
    if (e.split.items) e.split = { mode: 'items', parts: e.split.parts || {}, items: e.split.items.map(it => ({ name: it.name || '', amount: it.amount, parts: { ...(it.parts || {}) } })) };
    // 重複（v1.4）：只有新增時、或修改固定支出時能選
    const rep = { freq: plan ? plan.freq : opt.repeat || '', end: plan ? plan.end || '' : '' }, canRep = !old && !ro;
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
    for (const k of [...Object.keys(e.payers || {}), ...Object.keys((e.split || {}).parts || {}), ...((e.split || {}).items || []).flatMap(it => Object.keys(it.parts || {}))]) if (!rows.some(p => p.id === k)) { const p = d.allPeople.find(x => x.id === k); if (p) rows.push(p); }
    const shareOf = k => L.num((rows.find(x => x.id === k) || {}).share) || 1;

    const el = sheet('<div id="ee"></div>');
    const box = el.querySelector('#ee');
    const kindSeg = () => '<div class="seg" role="tablist">' + Object.entries(L.KINDS).map(([k, n]) => '<button data-k="' + k + '" class="' + (e.kind === k ? 'on' : '') + '">' + n + '</button>').join('') + '</div>';
    const curSel = () => '<select id="e-cur">' + curOptions([...((D().group || d.group).curs || []), ...added], newCur ? '__new' : e.currency, [e.currency, c], true) + '</select>';
    const pOpt = (sel) => rows.map(p => '<option value="' + esc(p.id) + '"' + (p.id === sel ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');

    function draw() {
      const isT = e.kind === 'transfer';
      let h = '<h2>' + (plan ? '修改固定支出' : rep.freq && !old ? '新增固定支出' : ro ? '帳目' : old ? '修改' : '記一筆') + '</h2>' + (ro ? '<fieldset disabled style="border:0;margin:0;padding:0;min-width:0">' : '') + kindSeg();
      h += '<label class="f"><span>' + (isT ? '說明（可不填）' : e.kind === 'income' ? '項目（例如退押金）' : '項目') + '</span><input type="text" id="e-title" maxlength="100" value="' + esc(e.title) + '" placeholder="' + (isT ? '還錢' : e.kind === 'income' ? '退押金' : '晚餐') + '"></label>';
      h += '<div class="two"><label class="f"><span>金額</span><input type="text" id="e-amt" inputmode="decimal" value="' + esc(e.amount) + '" placeholder="0"></label><label class="f"><span>幣別</span>' + curSel() + '</label></div>';
      if (newCur) h += '<div class="two"><label class="f"><span>自訂幣別名稱（最多 10 個字）</span><input type="text" id="e-newcur" maxlength="10" placeholder="例如 點數"></label><label class="f"><span>&nbsp;</span><button class="btn" data-x="newcur">新增</button></label></div>';
      else if (e.currency !== c) {
        if (stale) h += '<div class="warnbox">這筆是主幣別還是 ' + esc(old.bc) + ' 的時候記的，沒換算到。請重填匯率或 ' + esc(c) + ' 金額再儲存。</div>';
        h += '<div class="two"><label class="f"><span>匯率：1 ' + esc(e.currency) + ' ＝ ? ' + esc(c) + '</span><input type="text" id="e-rate" inputmode="decimal" value="' + esc(e.rate == null ? '' : e.rate) + '" placeholder="例如 30"></label>'
          + '<label class="f"><span>' + esc(c) + ' 金額</span><input type="text" id="e-base" inputmode="decimal" value="' + esc(e.base == null ? '' : e.base) + '" placeholder="例如 3000"></label></div>'
          + '<p class="muted small">填匯率或 ' + esc(c) + ' 金額其中一格，另一格會自動算；存檔以 ' + esc(c) + ' 金額為準（可以填刷卡帳單上的金額）。</p>';
      }
      h += '<div class="two"><label class="f"><span>' + (rep.freq ? '第一次' : '日期') + '</span><input type="date" id="e-date" value="' + esc(e.date) + '"></label>';
      h += e.kind === 'expense' ? '<label class="f"><span>分類</span><select id="e-cat">' + (d.group.cats || []).map(x => '<option value="' + esc(x.id) + '"' + (x.id === e.cat ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '<option value=""' + (!e.cat ? ' selected' : '') + '>其他</option></select></label></div>' : '<div></div></div>';
      if (canRep || plan) {
        h += '<div class="two"><label class="f"><span>重複</span><select id="e-rep"><option value="">不重複</option>' + Object.entries(FREQ).map(([k, n]) => '<option value="' + k + '"' + (rep.freq === k ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label>'
          + (rep.freq ? '<label class="f"><span>結束日（可不填）</span><input type="date" id="e-end" value="' + esc(rep.end) + '"></label></div><p class="muted small" id="e-rephint"></p>' : '<div></div></div>');
      } else if (L.isFuture(e)) h += '<p class="muted small">日期在今天之後：先列成「預定」，到那天才算進結餘。</p>';
      if (old && old.plan) h += '<p class="muted small">這筆是固定支出自動記的，改了只會改這一筆。</p>';
      if (isT) {
        const from = Object.keys(e.payers)[0] || first, to = Object.keys(e.split.parts)[0] || (rows.find(p => p.id !== from) || {}).id;
        h += '<div class="two"><label class="f"><span>誰付</span><select id="t-from">' + pOpt(from) + '</select></label><label class="f"><span>給誰</span><select id="t-to">' + pOpt(to) + '</select></label></div>';
      } else {
        const pk = Object.keys(e.payers);
        h += '<label class="f"><span>' + (e.kind === 'income' ? '誰收到錢' : '誰付錢') + '</span>';
        if (!multi) h += '<select id="e-payer">' + pOpt(pk[0] || first) + '</select></label>';
        else h += '</label>' + rows.map(p => '<div class="split-row" style="grid-template-columns:1fr 120px"><span>' + esc(p.name) + '</span><input type="text" inputmode="decimal" data-pay="' + esc(p.id) + '" value="' + esc(e.payers[p.id] || '') + '" placeholder="0" aria-label="' + esc(p.name) + '付的金額"></div>').join('') + '<p class="muted small" id="e-paysum"></p>';
        h += '<button class="btn sm" data-x="multi">' + (multi ? '改成一個人' : '多人' + (e.kind === 'income' ? '收到' : '付款')) + '</button>';
        h += '<div class="f" style="margin:10px 0"><span class="muted small">怎麼分</span><div class="seg">' + Object.entries({ ...L.MODES, items: '逐項' }).map(([k, n]) => '<button data-m="' + k + '" class="' + (e.split.mode === k ? 'on' : '') + '">' + n + '</button>').join('') + '</div></div>';
        if (e.split.mode === 'items') h += itemsHtml();
        else h += '<div class="row"><span class="muted small grow" id="e-sum"></span><button class="btn sm" data-x="all">全選</button><button class="btn sm" data-x="none">全不選</button></div>';
        if (e.split.mode !== 'items') h += rows.map(p => {
          const on = p.id in e.split.parts;
          return '<div class="split-row"><input type="checkbox" data-on="' + esc(p.id) + '"' + (on ? ' checked' : '') + ' aria-label="' + esc(p.name) + '"><span>' + esc(p.name) + (p.deleted ? '（已刪除）' : '') + '</span>'
            + '<input type="text" inputmode="decimal" data-part="' + esc(p.id) + '" value="' + esc(on ? e.split.parts[p.id] : '') + '"' + (on ? '' : ' disabled') + ' aria-label="' + esc(p.name + '的' + L.MODES[e.split.mode]) + '">'
            + '<span class="amt" data-amt="' + esc(p.id) + '"></span></div>';
        }).join('');
      }
      h += '<label class="f"><span>備註</span><textarea id="e-note" maxlength="500">' + esc(e.note || '') + '</textarea></label>';
      if (ro) h += '</fieldset>';
      if (old && !S.local) { const by = acctName(old.by), eb = old.et ? acctName(old.eb) || '有人' : ''; if (by || eb) h += '<p class="muted small">' + esc([by && by + ' 記的', eb && eb + ' ' + when(old.et) + ' 改過'].filter(Boolean).join('・')) + '</p>'; }
      h += '<div class="err" id="e-err"></div><div class="actions">' + (ro ? '<button class="btn primary" data-x="cancel">關閉</button>'
        : (plan ? '<button class="btn danger" data-x="pdel">刪除</button><button class="btn" data-x="pstop">' + (plan.stop ? '重新開始' : '停止') + '</button>' : old ? '<button class="btn danger" data-x="del">刪除</button>' : '<button class="btn" data-x="cancel">取消</button>') + '<button class="btn primary" data-x="save">儲存</button>') + '</div>';
      const focus = document.activeElement && document.activeElement.id;
      box.innerHTML = h;
      if (focus && box.querySelector('#' + focus)) { const f = box.querySelector('#' + focus); f.focus(); if (f.setSelectionRange && f.type === 'text') try { f.setSelectionRange(f.value.length, f.value.length); } catch { } }
      refresh();
    }
    /* 逐項（v1.4）：每個品項填名稱、金額、點誰分；「設份數」可以讓某人分多一點 */
    function itemsHtml() {
      const its = e.split.items || [], who = rows.filter(p => !p.deleted || its.some(it => p.id in it.parts));
      let h = its.map((it, i) => '<div class="item"><div class="two"><input type="text" data-iname="' + i + '" maxlength="40" value="' + esc(it.name) + '" placeholder="品項 ' + (i + 1) + '" aria-label="第 ' + (i + 1) + ' 項名稱"><input type="text" inputmode="decimal" data-iamt="' + i + '" value="' + esc(it.amount == null ? '' : it.amount) + '" placeholder="金額" aria-label="第 ' + (i + 1) + ' 項金額"></div>'
        + '<div class="chips">' + who.map(p => '<button type="button" class="chip' + (p.id in it.parts ? ' on' : '') + '" data-ii="' + i + '" data-ip="' + esc(p.id) + '" aria-pressed="' + (p.id in it.parts) + '">' + esc(p.name) + '</button>').join('') + '</div>'
        + (it.open ? Object.keys(it.parts).map(k => '<div class="split-row" style="grid-template-columns:1fr 88px"><span>' + esc(pname(k)) + ' 幾份</span><input type="text" inputmode="decimal" data-ishare="' + i + '" data-ik="' + esc(k) + '" value="' + esc(it.parts[k]) + '" aria-label="' + esc(pname(k)) + '分幾份"></div>').join('') : '')
        + '<div class="row"><span class="grow"></span><button class="btn sm" data-x="ishare" data-i="' + i + '">' + (it.open ? '收起份數' : '設份數') + '</button>' + (its.length > 1 ? '<button class="btn sm danger" data-x="idel" data-i="' + i + '">刪這項</button>' : '') + '</div></div>').join('');
      h += '<div class="row"><button class="btn sm" data-x="iadd"' + (its.length >= 100 ? ' disabled' : '') + '>＋ 加品項</button><button class="btn sm" data-x="iuse">總額改成品項合計</button></div><p class="muted small" id="e-isum"></p>';
      h += '<div id="e-iwho">' + who.map(p => '<div class="split-row" style="grid-template-columns:1fr auto"><span>' + esc(p.name) + '</span><span class="amt" data-iw="' + esc(p.id) + '"></span></div>').join('') + '</div>';
      return h;
    }
    const cleanItems = () => (e.split.items || []).map(it => ({ name: String(it.name || '').trim(), amount: L.parseAmount(it.amount), parts: Object.fromEntries(Object.entries(it.parts).map(([k, v]) => [k, L.parseAmount(v)]).filter(([, v]) => v > 0)) }));
    function refreshItems() {
      const its = cleanItems().filter(it => it.amount > 0), sum = L.itemSum(its), amt = L.num(e.amount), cash = x => L.plain(x, e.currency);
      const parts = amt > 0 && sum > 0 ? L.itemize(its, amt, e.currency) : {};
      box.querySelectorAll('[data-iw]').forEach(x => { const v = parts[x.dataset.iw]; x.textContent = v ? cash(v) : ''; });
      const diff = L.round2(amt - sum), s = box.querySelector('#e-isum');
      if (s) s.textContent = '品項合計 ' + cash(sum) + (amt > 0 ? '，總額 ' + cash(amt) + (diff ? '，' + (diff > 0 ? '多 ' : '少 ') + cash(Math.abs(diff)) + '（稅、服務費、折扣）照每人小計的比例分' : '') : '，總額還沒填');
    }
    /* 打字時只更新算出來的數字，不重畫輸入框：游標不會跳掉，注音打到一半也不會被打斷 */
    function refresh() {
      repHint();
      if (e.kind === 'transfer') return;
      if (e.split.mode === 'items') return refreshItems();
      const tmp = { ...e, id: eid, kind: 'expense', payers: { [rows[0].id]: e.amount } }, ef = L.check(tmp, rows) ? null : L.effect({ ...tmp, payers: {} }, c);
      box.querySelectorAll('[data-amt]').forEach(x => { const v = ef && ef[x.dataset.amt]; x.textContent = v ? L.money(-v, c) : ''; });
      const add = o => L.round2(Object.values(o).reduce((a, b) => a + L.num(b), 0)), cash = x => L.plain(x, e.currency), pct = x => L.round2(x) + '%';
      const left = (word, got, all, f) => { const r = L.round2(all - got); return word + ' ' + f(got) + '／' + f(all) + (r > 0 ? '，還差 ' + f(r) : r < 0 ? '，多了 ' + f(-r) : ''); };
      const n = Object.keys(e.split.parts).length, a = box.querySelector('#e-sum'), b = box.querySelector('#e-paysum');
      a.textContent = n + ' 人分' + (e.split.mode === 'exact' ? '・' + left('已分', add(e.split.parts), L.num(e.amount), cash) : e.split.mode === 'percent' ? '・' + left('已分', add(e.split.parts), 100, pct) : '');
      if (b) b.textContent = left('已填', add(e.payers), L.num(e.amount), cash);
    }
    function repHint() {
      const x = box.querySelector('#e-rephint'); if (!x || !L.isDate(e.date)) return;
      const day = +e.date.slice(8), tmp = { freq: rep.freq, start: e.date, day, end: rep.end };
      x.textContent = freqText(tmp) + (rep.freq === 'month' && day > 28 ? '（短的月份記在月底）' : '') + '。時間到會自動記一筆；日期在今天之後的，到那天才記。';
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
      if (mode === 'items') {
        if (e.split.mode !== 'items') e.split = { mode: 'items', parts: e.split.parts, items: [{ name: '', amount: e.amount || '', parts: Object.fromEntries(Object.keys(e.split.parts).map(k => [k, 1])) }] };
        return;
      }
      if (e.split.mode === 'items') { // 從逐項換回來：照算好的每人金額當比重
        const its = cleanItems().filter(it => it.amount > 0), p = L.num(e.amount) > 0 && its.length ? L.itemize(its, L.num(e.amount), e.currency) : {};
        e.split = { mode: 'exact', parts: Object.keys(p).length ? p : L.defaultParts(people) };
      }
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
      else if (t.dataset.iname) e.split.items[+t.dataset.iname].name = t.value;
      else if (t.dataset.iamt) { e.split.items[+t.dataset.iamt].amount = t.value; refresh(); }
      else if (t.dataset.ishare) { e.split.items[+t.dataset.ishare].parts[t.dataset.ik] = t.value; refresh(); }
    });
    box.addEventListener('change', ev => {
      const t = ev.target;
      if (t.id === 'e-cur') { if (t.value === '__new') { newCur = true; draw(); const i = box.querySelector('#e-newcur'); if (i) i.focus(); } else pickCur(t.value); }
      else if (t.id === 'e-date') { e.date = t.value; refresh(); }
      else if (t.id === 'e-rep') { rep.freq = t.value; draw(); }
      else if (t.id === 'e-end') { rep.end = t.value; refresh(); }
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
      else if (b.dataset.ip) {
        const it = e.split.items[+b.dataset.ii], k = b.dataset.ip;
        if (k in it.parts) delete it.parts[k]; else it.parts[k] = 1;
        dirty = true; draw();
      } else if (b.dataset.x === 'iadd') { const its = e.split.items; its.push({ name: '', amount: '', parts: { ...(its[its.length - 1] || {}).parts } }); dirty = true; draw(); const i = box.querySelector('[data-iname="' + (its.length - 1) + '"]'); if (i) i.focus(); }
      else if (b.dataset.x === 'idel') { e.split.items.splice(+b.dataset.i, 1); dirty = true; draw(); }
      else if (b.dataset.x === 'ishare') { const it = e.split.items[+b.dataset.i]; it.open = !it.open; draw(); }
      else if (b.dataset.x === 'iuse') { const s = L.itemSum(cleanItems().filter(it => it.amount > 0)); if (s > 0) { e.amount = s; fixSingle(); syncFx(); dirty = true; draw(); } }
      else if (b.dataset.x === 'pstop') { closeSheet(); const stop = !plan.stop; await run(S.savePlan(gid, plan.id, { stop, eb: meId(), et: Date.now() }), stop ? '已停止，之後不會再自動記' : '已重新開始'); addLog({ k: 'plan', id: plan.id, n: (plan.tpl || {}).title || '固定支出', a: stop ? '停止' : '重新開始' }); }
      else if (b.dataset.x === 'pdel') {
        if (!(await confirmBox('刪除固定支出「' + ((plan.tpl || {}).title || '') + '」？已經記的帳會留著。', '刪除', true))) return;
        closeSheet(); await run(S.savePlan(gid, plan.id, { deleted: true, stop: true, eb: meId(), et: Date.now() }), '已刪除'); addLog({ k: 'plan', id: plan.id, n: (plan.tpl || {}).title || '固定支出', a: '刪除' });
      }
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
        addLog({ k: 'entry', id: old.id, n: old.title || L.KINDS[old.kind], a: '刪除' });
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
        if (e.kind !== 'transfer' && e.split.mode === 'items') {
          const its = cleanItems(), bad = L.itemErr(its, rows);
          if (bad) return err(bad);
          if (!(out.amount > 0)) return err('金額要大於 0（可以按「總額改成品項合計」）');
          out.split = { mode: 'exact', parts: L.itemize(its, out.amount, out.currency), items: its };
          if (!multi) out.payers = { [Object.keys(out.payers)[0] || Object.keys(e.payers)[0] || first]: out.amount };
        } else out.split = { mode: e.kind === 'transfer' ? 'exact' : e.split.mode, parts: num(e.split.parts) };
        if (e.kind === 'expense') out.cat = e.cat || '';
        // 公費繳費（due）、固定支出產生的（plan）：改的時候留著
        if (e.due && e.kind === 'transfer' && isFund(Object.keys(out.split.parts)[0])) out.due = e.due;
        if (old && old.plan) out.plan = old.plan;
        const bad = L.check(out, rows);
        if (bad) return err(bad);
        if (rep.freq) { // 固定支出（v1.4）：存成一個「計畫」，時間到才記帳
          if (!has14()) return err(NEED14);
          if (rep.end && rep.end < out.date) return err('結束日要在第一次之後');
          const { date, at, by, eb, et, ...tpl } = out, day = +out.date.slice(8);
          b.disabled = true;
          const pid = plan ? plan.id : L.newId(20), o = plan ? { tpl, freq: rep.freq, start: out.date, day, end: rep.end || '', eb: meId(), et: Date.now() } : { tpl, freq: rep.freq, start: out.date, day, end: rep.end || '', done: '', stop: false, by: meId(), at: Date.now() };
          try { await run(S.savePlan(gid, pid, o)); } catch { b.disabled = false; return; }
          addLog({ k: 'plan', id: pid, n: out.title || L.KINDS[out.kind], a: plan ? '修改' : '新增', d: plan ? diffPlan(plan, o) : { 內容: ['', freqText(o) + '・' + L.plain(out.amount, out.currency) + ' ' + out.currency] } });
          closeSheet(); toast(plan ? '已更新固定支出' : '已設好固定支出' + (out.date <= today() ? '，今天以前的已經記上' : '，' + out.date + ' 會自動記第一筆'));
          planSeen.delete(pid); genPlans();
          return;
        }
        b.disabled = true;
        // 打開之後有人先改過或刪掉同一筆：問過再存，不會默默蓋掉別人的
        const now = old && D().entries.find(x => x.id === old.id);
        const ok = !old || (now && L.same(now, old)) || await confirmBox(now
          ? '這筆剛剛被' + (acctName(now.eb) || '別人') + '改過，現在是「' + (now.title || L.KINDS[now.kind]) + '」' + L.plain(now.amount, now.currency || c) + ' ' + (now.currency || c) + '。要用你填的蓋過去嗎？'
          : '這筆剛剛被別人刪掉了。要用你填的存回去嗎？', now ? '蓋過去' : '存回去', !!now, '先不要');
        if (!ok) { b.disabled = false; return; }
        try { await run(S.saveEntry(gid, eid, out)); closeSheet(); toast(old ? '已更新' : L.isFuture(out) ? '已記下（預定，' + out.date + ' 才算）' : '已記下'); logEntry(old, { ...out, id: eid }); }
        catch { b.disabled = false; }
      }
    });
    draw();
    if (!old) setTimeout(() => { const a = box.querySelector('#e-amt'); if (a) a.focus(); }, 50);
  }

  /* ---------- 修改紀錄（v1.4） ---------- */
  const cut = v => { v = String(v == null ? '' : v); return v.length > 300 ? v.slice(0, 299) + '…' : v; };
  function addLog(rec) {
    const gid = st.gid; if (!gid || !has14()) return;
    const d = {}; for (const [k, v] of Object.entries(rec.d || {})) d[k] = [cut(v[0]), cut(v[1])];
    try { S.addLog(gid, { k: rec.k, id: rec.id || '', n: cut(rec.n || ''), a: rec.a, d }); } catch { }
  }
  function entryView(e) {
    if (!e) return {};
    const t = X.texts(D()), c = e.currency || cur(), bc = e.bc || cur();
    return { 類型: L.KINDS[e.kind] || '', 項目: e.title || '', 金額: L.plain(e.amount, c) + ' ' + c, 主幣別金額: c !== bc ? L.plain(L.baseCents(e) / 100, bc) + ' ' + bc : '', 日期: e.date || '', 分類: e.kind === 'expense' ? catName(e.cat) : '', 付款: t.pays(e), 怎麼分: t.how(e, c), 備註: e.note || '' };
  }
  function diffObj(a, b) { const d = {}; for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if ((a[k] || '') !== (b[k] || '')) d[k] = [a[k] || '', b[k] || '']; return d; }
  const entryLine = e => { const v = entryView(e); return [v.日期, v.項目 || v.類型, v.金額, v.付款].filter(Boolean).join('・'); };
  function logEntry(old, neu) {
    const n = neu.title || L.KINDS[neu.kind];
    if (!old) return addLog({ k: 'entry', id: neu.id, n, a: '新增', d: { 內容: ['', entryLine(neu)] } });
    const d = diffObj(entryView(old), entryView(neu));
    if (Object.keys(d).length) addLog({ k: 'entry', id: neu.id, n, a: '修改', d });
  }
  const planView = x => ({ 頻率: freqText(x), ...entryView({ ...(x.tpl || {}), date: x.start }) });
  const diffPlan = (a, b) => diffObj(planView(a), planView({ ...a, ...b }));
  const KIND = { entry: '帳目', person: '成員', group: '群組', plan: '固定支出', due: '收費項目' };
  function logSheet() {
    const gid = st.gid; let last = null, all = [];
    const el = sheet('<h2>修改紀錄</h2><p class="muted small">v1.4.0 以後的改動才有紀錄。只能看，刪掉的帳目到「最近刪除」救回。</p><ul class="list" id="lg"><li class="muted">讀取中…</li></ul><div class="actions"><button class="btn" data-x="more" hidden>再看更早的</button><button class="btn primary" data-x="close">關閉</button></div>');
    const line = r => '<li><div class="grow"><b>' + esc(r.who || acctName(r.by) || '有人') + '</b> ' + esc(r.a || '') + (KIND[r.k] ? esc(KIND[r.k]) : '') + '「' + esc(r.n || '') + '」<div class="muted small">' + esc(when(r.t)) + '</div>'
      + Object.entries(r.d || {}).map(([k, v]) => '<div class="small">' + esc(k) + '：' + (v[0] ? '<s>' + esc(v[0]) + '</s> → ' : '') + esc(v[1] || '（空白）') + '</div>').join('') + '</div></li>';
    async function more() {
      const ul = el.querySelector('#lg'), btn = el.querySelector('[data-x="more"]');
      let list;
      try { list = await S.readLog(gid, last); }
      catch (e) { ul.innerHTML = '<li>' + esc(e && e.code === 'permission-denied' ? NEED14 : why(e)) + '</li>'; return; }
      if (!el.isConnected) return;
      all = all.concat(list); last = list[list.length - 1] || last;
      ul.innerHTML = all.length ? all.map(line).join('') : '<li class="muted">還沒有紀錄。</li>';
      btn.hidden = list.length < 100;
    }
    el.addEventListener('click', ev => { const x = ev.target.dataset && ev.target.dataset.x; if (x === 'close') closeSheet(); else if (x === 'more') more(); });
    more();
  }

  /* ---------- 固定支出補帳（v1.4）：時間到了、還沒記的，打開群組的人幫大家記上 ---------- */
  const planSeen = new Map(); let planBusy = false;
  async function genPlans() {
    const d = D(), gid = st.gid;
    if (!gid || !d.ready || !d.group || !canEdit() || planBusy || !has14() || !(d.plans || []).length) return;
    const t = today(), have = new Set([...d.entries, ...(d.bin || [])].map(e => e.id)), jobs = [];
    for (const p of d.plans) {
      if (p.stop || p.deleted) continue;
      const key = t + '|' + (p.done || '') + '|' + (p.et || p.at || '');
      if (planSeen.get(p.id) === key) continue;
      planSeen.set(p.id, key);
      const dates = L.occurrences(p, t); if (!dates.length) continue;
      const items = dates.map(dt => [L.planEntryId(p.id, dt), dt]).filter(([id]) => !have.has(id))
        .map(([id, dt]) => { const o = { ...JSON.parse(JSON.stringify(p.tpl || {})), date: dt, at: Date.now(), by: p.by || meId(), plan: p.id }; if (o.bc && o.bc !== cur() && (o.currency || cur()) === cur()) { delete o.base; o.rate = 1; o.bc = cur(); } return [id, o]; });
      jobs.push({ p, items, last: dates[dates.length - 1] });
    }
    if (!jobs.length) return;
    planBusy = true;
    try {
      for (const j of jobs) {
        if (st.gid !== gid) break;
        try { await S.runPlan(gid, j.p.id, { done: j.last }, j.items); }
        catch { planSeen.delete(j.p.id); continue; }
        if (j.items.length) addLog({ k: 'plan', id: j.p.id, n: (j.p.tpl || {}).title || '固定支出', a: '自動記帳', d: { 日期: ['', j.items.map(([, o]) => o.date).join('、')] } });
      }
    } finally { planBusy = false; }
  }

  /* ---------- 公費（v1.4） ---------- */
  async function fundOn() {
    const d = D(), gid = st.gid;
    if (!has14()) return toast(NEED14);
    if (!(await confirmBox('開啟公費模式？成員名單會多一個「公費」，大家繳的錢、公費付的帳都記在它身上。', '開啟'))) return;
    let name = '公費', i = 2; while (d.allPeople.some(p => p.name === name)) name = '公費' + i++;
    const pid = L.newId(20);
    try { await run(S.savePerson(gid, pid, { name, share: 1, uid: null, fund: true, order: d.people.length, at: Date.now() })); await run(S.saveGroup(gid, { fund: pid }), '已開啟公費模式，到「結算」看公費餘額'); } catch { return; }
    addLog({ k: 'group', id: gid, n: d.group.name, a: '開啟公費模式' });
  }
  async function fundOff() {
    const d = D(), gid = st.gid, fid = fundId();
    if (d.entries.some(e => L.touches(e, fid)) || (d.bin || []).some(e => L.touches(e, fid))) return toast('公費已經有帳了，不能關閉。要結束的話，先按「結清公費」把錢還清，再封存群組。', '', null, 8000);
    if (!(await confirmBox('關閉公費模式？「' + pname(fid) + '」會從成員拿掉，收費項目也會一起收起來。', '關閉', true))) return;
    try { await run(S.savePerson(gid, fid, { deleted: true })); await run(S.saveGroup(gid, { fund: '' }), '已關閉公費模式'); } catch { return; }
    addLog({ k: 'group', id: gid, n: d.group.name, a: '關閉公費模式' });
  }
  function dueEdit(x) {
    const d = D(), gid = st.gid, c = cur(), ppl = d.people.filter(p => !p.fund), who = new Set(x ? x.who || [] : ppl.map(p => p.id));
    const el = sheet('<h2>' + (x ? '修改收費項目' : '新增收費項目') + '</h2><label class="f"><span>名稱</span><input type="text" id="d-name" maxlength="40" value="' + esc(x ? x.name : '') + '" placeholder="例如 第一次班費"></label>'
      + '<label class="f"><span>每人要繳（' + esc(c) + '）</span><input type="text" id="d-amt" inputmode="decimal" value="' + esc(x ? x.amount : '') + '"></label>'
      + '<div class="row"><span class="muted small grow">要繳的人</span><button class="btn sm" data-x="all">全選</button><button class="btn sm" data-x="none">全不選</button></div><div class="chips">'
      + ppl.map(p => '<button type="button" class="chip' + (who.has(p.id) ? ' on' : '') + '" data-w="' + esc(p.id) + '" aria-pressed="' + who.has(p.id) + '">' + esc(p.name) + '</button>').join('') + '</div>'
      + '<div class="err" id="d-err"></div><div class="actions">' + (x ? '<button class="btn danger" data-x="del">刪除</button>' : '<button class="btn" data-x="cancel">取消</button>') + '<button class="btn primary" data-x="save">儲存</button></div>');
    const paint = () => el.querySelectorAll('[data-w]').forEach(b => { const on = who.has(b.dataset.w); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    el.addEventListener('click', async ev => {
      const t = ev.target.dataset || {}, err = m => { el.querySelector('#d-err').textContent = m; };
      if (t.w) { if (who.has(t.w)) who.delete(t.w); else who.add(t.w); return paint(); }
      if (t.x === 'all') { ppl.forEach(p => who.add(p.id)); return paint(); }
      if (t.x === 'none') { who.clear(); return paint(); }
      if (t.x === 'cancel') return closeSheet();
      if (t.x === 'del') {
        if (!(await confirmBox('刪除收費項目「' + x.name + '」？已經記的繳費帳會留著。', '刪除', true))) return;
        closeSheet(); await run(S.saveDue(gid, x.id, { deleted: true }), '已刪除'); return addLog({ k: 'due', id: x.id, n: x.name, a: '刪除' });
      }
      if (t.x !== 'save') return;
      const name = el.querySelector('#d-name').value.trim(), amount = L.parseAmount(el.querySelector('#d-amt').value);
      if (!name) return err('要填名稱');
      if (!(amount > 0)) return err('每人要繳的金額要大於 0');
      if (!who.size) return err('至少選一個要繳的人');
      if (who.size > 300) return err('最多 300 人');
      const id = x ? x.id : L.newId(20), o = { name, amount, who: [...who] };
      closeSheet();
      try { await run(S.saveDue(gid, id, x ? { ...o, eb: meId(), et: Date.now() } : { ...o, by: meId(), at: Date.now() }), x ? '已更新' : '已新增'); } catch { return; }
      addLog({ k: 'due', id, n: name, a: x ? '修改' : '新增', d: x ? diffObj({ 名稱: x.name, 每人: L.plain(x.amount, c), 人數: String((x.who || []).length) }, { 名稱: name, 每人: L.plain(amount, c), 人數: String(who.size) }) : { 內容: ['', '每人 ' + L.plain(amount, c) + ' ' + c + '・' + who.size + ' 人'] } });
    });
    setTimeout(() => el.querySelector('#d-name').focus(), 50);
  }
  function dueView(id) {
    const d = D(), c = cur(), fid = fundId(), x = (d.dues || []).find(q => q.id === id); if (!x) return;
    const paid = L.duePaid(x.id, live(), fid, c), need = Math.round(L.num(x.amount) * 100);
    const rows = (x.who || []).map(pid => d.allPeople.find(p => p.id === pid)).filter(Boolean);
    const st3 = p => (paid[p.id] || 0) >= need ? 2 : (paid[p.id] || 0) > 0 ? 1 : 0;
    const done = rows.filter(p => st3(p) === 2).length, soon = d.entries.some(e => L.isFuture(e) && e.due === x.id);
    const el = sheet('<h2>' + esc(x.name) + '</h2><p class="muted small">每人 ' + L.money(need, c) + ' ' + esc(c) + '・已繳 ' + done + '／' + rows.length + ' 人・收到 ' + L.money(Object.values(paid).reduce((a, b) => a + b, 0), c) + (soon ? '（「預定」的繳費到那天才算已繳。）' : '') + '</p><ul class="list">'
      + rows.sort((a, b) => st3(a) - st3(b)).map(p => { const s = st3(p), left = need - (paid[p.id] || 0); return '<li><div class="grow">' + esc(p.name) + (p.deleted ? ' <span class="pill warn">已刪除</span>' : '') + '<div class="muted small">' + (s === 2 ? '已繳' : s === 1 ? '繳了 ' + L.money(paid[p.id], c) + '，還差 ' + L.money(left, c) : '未繳') + '</div></div>'
        + (s < 2 && canEdit() && !p.deleted ? '<button class="btn sm" data-pay="' + esc(p.id) + '" data-left="' + left + '">記繳費</button>' : s === 2 ? '<span class="pill">已繳</span>' : '') + '</li>'; }).join('')
      + '</ul><p class="muted small">繳費記成「轉給' + esc(pname(fid)) + '」的轉帳；分次繳也可以，繳滿才算已繳。</p><div class="actions">' + (isAdmin() && canEdit() ? '<button class="btn" data-x="edit">修改</button>' : '') + '<button class="btn primary" data-x="close">關閉</button></div>');
    el.addEventListener('click', ev => {
      const t = ev.target.dataset || {};
      if (t.x === 'close') return closeSheet();
      if (t.x === 'edit') { closeSheet(); return dueEdit(x); }
      if (t.pay) {
        const amt = Math.max(+t.left, 0) / 100; closeSheet();
        editEntry(null, { preset: { kind: 'transfer', title: x.name, amount: amt, currency: c, rate: 1, payers: { [t.pay]: amt }, split: { mode: 'exact', parts: { [fid]: amt } }, due: x.id } });
      }
    });
  }

  /* ---------- 封存群組（v1.4） ---------- */
  async function archiveGroup(on) {
    const d = D(), gid = st.gid;
    if (!has14()) return toast(NEED14);
    if (on) {
      const left = L.settle(L.balances(live(), d.allPeople, cur()), d.people.map(p => p.id)).length;
      if (!(await confirmBox((left ? '還有 ' + left + ' 筆轉帳沒還清。' : '') + '封存「' + d.group.name + '」？封存後大家都只能看、不能改，首頁會收到最下面的「已封存」。管理員隨時可以解除。', '封存', !!left))) return;
    }
    try { await run(S.saveGroup(gid, on ? { archived: true, arcBy: meId(), arcAt: Date.now() } : { archived: false }), on ? '已封存' : '已解除封存'); } catch { return; }
    addLog({ k: 'group', id: gid, n: d.group.name, a: on ? '封存' : '解除封存' });
  }

  /* ---------- 安裝到手機（v1.4） ---------- */
  let bip = null, installedNow = false;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); bip = e; if (st.sys) redraw(); }); // 不在首頁跳提示，只放在系統設定
  window.addEventListener('appinstalled', () => { installedNow = true; bip = null; if (st.sys) redraw(); });
  const standalone = () => installedNow || navigator.standalone === true || !!(window.matchMedia && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: window-controls-overlay)').matches));
  const isIOS = () => { const u = navigator.userAgent; return /iPhone|iPad|iPod/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1); };
  function installHtml() {
    const h = '<div class="card tape"><h2>安裝到手機</h2>';
    if (standalone()) return h + '<button class="btn block" disabled>已經安裝了</button><p class="muted small">現在就是從主畫面打開的分得清。</p></div>';
    return h + '<button class="btn primary block" data-act="install">安裝到手機</button><p class="muted small">裝好之後從主畫面打開，像一般 App 一樣，沒網路也能看帳。</p></div>';
  }
  async function install() {
    const app = inApp();
    if (app) return sheet('<h2>先用瀏覽器打開</h2><p>在' + esc(app) + '裡面不能安裝。請改用 ' + (isIOS() ? 'Safari' : 'Chrome') + ' 打開分得清，再到「系統設定」按「安裝到手機」。</p>'
      + (app === 'LINE' ? '<a class="btn primary block" href="' + esc(siteUrl() + '?openExternalBrowser=1#sys') + '">用瀏覽器打開</a>' : '<button class="btn block" data-x="copy">複製網址</button><p class="muted small">複製後打開瀏覽器，貼到網址列。</p>')
      + '<div class="actions"><button class="btn" data-x="close">關閉</button></div>', el => el.addEventListener('click', ev => { const x = ev.target.dataset && ev.target.dataset.x; if (x === 'copy') copy(siteUrl(), '已複製'); else if (x === 'close') closeSheet(); }));
    if (bip) {
      const p = bip; bip = null;
      try { await p.prompt(); const r = await p.userChoice; if (r && r.outcome === 'accepted') { toast('安裝好了，可以從主畫面打開'); installedNow = true; } } catch { }
      return redraw();
    }
    const u = navigator.userAgent, ios = isIOS(), steps = ios
      ? (/CriOS|FxiOS|EdgiOS/.test(u) ? ['點網址列旁邊或右上角的「分享」', '往下找「加入主畫面」', '按「新增」'] : ['點下方（iPad 是上方）的「分享」，就是方框加向上箭頭', '往下滑，點「加入主畫面」', '右上角按「新增」'])
      : /Android/.test(u) ? ['點右上角的「⋮」', '點「安裝應用程式」或「加到主畫面」', '按「安裝」']
      : /Macintosh/.test(u) && /Safari\//.test(u) && !/Chrome|Chromium|Edg|Firefox/.test(u) ? ['點選單列的「檔案」', '點「加入 Dock」', '按「加入」']
      : ['點網址列右邊的安裝圖示（螢幕加向下箭頭），或右上角選單裡的「安裝分得清」', '按「安裝」'];
    sheet('<h2>安裝到' + (ios || /Android/.test(u) ? '手機' : '電腦') + '</h2><ol class="steps">' + steps.map(s => '<li>' + esc(s) + '</li>').join('') + '</ol>'
      + (ios ? '<p class="muted small">iPhone、iPad 只能用這個方法安裝。加到主畫面後，從主畫面打開要再登入一次。</p>' : '<p class="muted small">找不到的話，瀏覽器可能不支援安裝，改用 Chrome 或 Edge 打開再試。</p>')
      + '<div class="actions"><button class="btn primary" data-x="close">知道了</button></div>', el => el.addEventListener('click', ev => { if (ev.target.dataset && ev.target.dataset.x) closeSheet(); }));
  }

  /* ---------- 最近刪除 ---------- */
  function reviveEntry(gid, x) {
    const { id, deleted, delBy, delAt, ...back } = x;
    const g = (S.group && S.group(gid)) || st.groups.find(y => y.id === gid) || (st.gid === gid && D().group), c = (g && g.currency) || cur();
    let msg = '已救回「' + (x.title || L.KINDS[x.kind]) + '」', ms;
    if (back.bc && back.bc !== c) {
      if ((back.currency || c) === c) { delete back.base; back.rate = 1; back.bc = c; }
      else { delete back.base; back.rate = 0; msg = '已救回「' + (x.title || L.KINDS[x.kind]) + '」，因群組主幣別已變更，請點開補填匯率才會算進結餘'; ms = 8000; }
    }
    return run(S.saveEntry(gid, id, back)).then(() => { toast(msg, '', null, ms); addLog({ k: 'entry', id, n: x.title || L.KINDS[x.kind], a: '救回' }); });
  }
  function binSheet() {
    const d = D(), c = cur(), gid = st.gid, adm = isAdmin(), gone = binPeople(), bin = d.bin || [];
    const el = sheet('<h2>最近刪除</h2>'
      + (bin.length ? '<div class="card"><h2>帳目</h2><ul class="list">' + bin.slice(0, 100).map(x => '<li><div class="grow">' + esc(x.title || L.KINDS[x.kind]) + '　' + L.plain(x.amount, x.currency || c) + ' ' + esc(x.currency || c) + '<div class="muted small">' + esc(x.date || '') + (x.delAt ? '・' + esc(acctName(x.delBy) || '有人') + ' ' + when(x.delAt) + ' 刪的' : '') + '</div></div><button class="btn sm" data-e="' + esc(x.id) + '">救回</button></li>').join('') + '</ul></div>' : '')
      + (gone.length ? '<div class="card"><h2>成員</h2><ul class="list">' + gone.map(p => '<li><div class="grow">' + esc(p.name) + '</div><button class="btn sm" data-p="' + esc(p.id) + '">救回</button></li>').join('') + '</ul></div>' : '')
      + (bin.length || gone.length ? '<p class="muted small">刪掉的都會留在這裡。帳目能編輯的人都能救回；成員' + (adm ? '管理員都能救回。' : '只能救回你自己新增的那一位，其他的請管理員救回。') + '</p>' : '<p class="muted">沒有刪除過的帳目或成員。</p>')
      + '<div class="actions"><button class="btn" data-x="close">關閉</button></div>');
    el.addEventListener('click', async ev => {
      const t = ev.target.dataset || {};
      if (t.x) return closeSheet();
      if (t.e) { const x = bin.find(q => q.id === t.e); if (x) await reviveEntry(gid, x); }
      else if (t.p) {
        const p = gone.find(q => q.id === t.p);
        if (D().people.some(q => q.name === p.name)) return toast('已經有同名的「' + p.name + '」，先把現在那個改名再救回');
        if (!adm && p.uid === meId() && mePerson()) return toast('你已經對上「' + mePerson().name + '」了，一次只能有一位');
        await run(S.savePerson(gid, p.id, { deleted: false }), '已救回「' + p.name + '」');
        addLog({ k: 'person', id: p.id, n: p.name, a: '救回' });
      } else return;
      ev.target.closest('li').remove();
    });
  }

  /* ---------- 成員、分類、群組 ---------- */
  function editPerson(id) {
    const d = D(), gid = st.gid, p = id ? d.people.find(x => x.id === id) : null, adm = isAdmin();
    if (!p && !id) {
      if (!canEdit()) return toast(roWhy());
      if (!adm) return mePerson() ? toast('你已經對上「' + mePerson().name + '」了；新增成員請找管理員') : editPersonSelf();
    }
    if (!p && id) return;
    if (p && !canManage(p)) return viewPerson(p);
    const usedEntry = o => (o.payers && L.num(o.payers[p.id]) > 0) || (o.split && o.split.parts && L.num(o.split.parts[p.id]) > 0) || (o.split && o.split.items && o.split.items.some(it => it.parts && L.num(it.parts[p.id]) > 0));
    const inUse = k => d.entries.some(e => (e.payers && L.num(e.payers[k]) > 0) || (e.split && e.split.parts && L.num(e.split.parts[k]) > 0)), used = p && inUse(p.id);
    const inPlans = p ? (d.plans || []).filter(pl => !pl.stop && !pl.deleted && usedEntry(pl.tpl || {})) : [];
    const inDues = p ? (d.dues || []).filter(du => !du.deleted && (du.who || []).includes(p.id)) : [];
    const el = sheet('<h2>' + (p ? '修改成員' : '新增成員') + '</h2><label class="f"><span>名字</span><input type="text" id="p-name" maxlength="40" value="' + esc(p ? p.name : '') + '"></label>'
      + (p && p.fund ? '<p class="muted small">這是公費模式的「公費」，可以改名字；要拿掉的話，到「設定」關閉公費模式。</p><input type="hidden" id="p-share" value="1">' : '<label class="f"><span>預設份數</span><input type="text" id="p-share" inputmode="decimal" value="' + esc(p ? (p.share || 1) : 1) + '"></label>')
      + (p && p.uid && !S.local ? '<p class="muted small">已對上帳號：' + esc(p.acct || '') + '</p>' + (adm || p.uid === meId() ? '<button class="btn sm" data-x="unlink">' + (p.uid === meId() ? '這不是我（取消對上）' : '解除對上的帳號') + '</button>' : '') : '')
      + '<div class="err" id="p-err"></div><div class="actions">' + (p && !p.fund ? '<button class="btn danger" data-x="del">刪除</button>' : '<button class="btn" data-x="cancel">取消</button>') + '<button class="btn primary" data-x="save">儲存</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      const err = el.querySelector('#p-err');
      if (x === 'cancel') return closeSheet();
      if (x === 'unlink') { if (await confirmBox('「' + p.name + '」解除對上的帳號？帳目不會變。', '解除')) { closeSheet(); run(S.unlink(gid, p.id), '已解除').then(() => addLog({ k: 'person', id: p.id, n: p.name, a: '解除對上帳號', d: { 帳號: [p.acct || '', ''] } }), () => { }); } return; }
      if (x === 'del') {
        if (p.uid && !adm && p.uid !== meId()) { err.textContent = '已經對上帳號的成員，只有管理員能刪。'; return; }
        const back = '刪錯了可以到「設定 > 最近刪除」救回' + (isMine(p) ? '，或再按一次「新增我」找回同一位' : '') + '。';
        const more = (inPlans.length ? '\n進行中的固定支出（' + inPlans.map(pl => (pl.tpl || {}).title || '固定支出').join('、') + '）還有用到這位，刪掉後之後自動記的帳還是會記在已刪除的他身上。' : '')
          + (inDues.length ? '\n收費項目（' + inDues.map(du => du.name || '收費項目').join('、') + '）還有列入這位。' : '');
        if (!(await confirmBox((used ? '「' + p.name + '」有出現在帳目裡。刪掉後名字會從清單拿掉，但舊帳目和結餘照算，結算頁會顯示成「已刪除」。' + back + '確定刪除？' : '確定刪除「' + p.name + '」？' + back) + more, '刪除', true))) return;
        closeSheet();
        await run(S.savePerson(gid, p.id, { deleted: true }));
        addLog({ k: 'person', id: p.id, n: p.name, a: '刪除' });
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
        if (back) { closeSheet(); return run(S.savePerson(gid, gone.id, { deleted: false, share }), '已救回「' + name + '」').then(() => addLog({ k: 'person', id: gone.id, n: name, a: '救回' }), () => { }); }
      }
      closeSheet();
      if (p) { const dd = diffObj({ 名字: p.name, 份數: String(L.round2(L.num(p.share) || 1)) }, { 名字: name, 份數: String(L.round2(share)) }); run(S.savePerson(gid, p.id, { name, share }), '已更新').then(() => { if (Object.keys(dd).length) addLog({ k: 'person', id: p.id, n: name, a: '修改', d: dd }); }, () => { }); }
      else { const nid = L.newId(20); run(S.savePerson(gid, nid, { name, share, uid: null, order: d.people.length, at: Date.now(), ...(S.local ? {} : { by: meId() }) }), '已新增').then(() => addLog({ k: 'person', id: nid, n: name, a: '新增' }), () => { }); }
    });
    setTimeout(() => el.querySelector('#p-name').focus(), 50);
  }

  /* v1.5：看得到、改不了的成員（僅檢視，或不是自己新增的那一位）；還沒對上名字的人可以在這裡申請「這是我」 */
  function viewPerson(p) {
    const me = S.local ? '' : meId(), free = !p.uid && !p.claim && !p.fund, asked = S.local ? null : meClaim();
    const why = !canEdit() ? roWhy() : p.id === selfPid() && p.uid && p.uid !== me ? '這位已經對上別人的帳號，只有管理員能改名字、份數或刪除。' : '這位不是你新增的，只有管理員能改名字、份數或刪除。';
    const btns = (!S.local && !archived() && free && !mePerson() && !asked ? '<button class="btn primary" data-x="claim">這是我（申請對上）</button>' : '')
      + (!S.local && p.claim === me ? '<button class="btn" data-x="claim-cancel">取消申請</button>' : '')
      + (!S.local && !archived() && p.uid === me ? '<button class="btn" data-x="unlink">這不是我（取消對上）</button>' : '');
    const hint = free && !mePerson() && !S.local ? (asked ? '<p class="muted small">你已經申請認領「' + esc(asked.name) + '」，請先取消原本的申請再改選。</p>' : '<p class="muted small">申請後要等管理員同意才會對上。</p>') : '';
    const el = sheet('<h2>' + esc(p.name) + '</h2><p class="muted small">' + (p.fund ? '公費' : '預設 ' + L.round2(L.num(p.share) || 1) + ' 份') + (p.uid && p.acct ? '・已對上帳號：' + esc(p.acct) : p.claim ? '・有人申請認領中' : '') + '</p>'
      + hint + '<p class="muted small">' + esc(why) + '</p>'
      + '<div class="actions" style="flex-direction:column">' + btns + '<button class="btn" data-x="close">關閉</button></div>');
    el.addEventListener('click', async ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'close') return closeSheet();
      if (x === 'claim') {
        if (mePerson()) return toast('你已經對上「' + mePerson().name + '」了');
        if (meClaim()) return toast('你已經申請認領「' + meClaim().name + '」，請先取消原本的申請');
        closeSheet(); return run(S.requestClaim(st.gid, p.id), '已送出申請，等管理員同意');
      }
      if (x === 'claim-cancel') { closeSheet(); return run(S.requestClaim(st.gid, p.id, true), '已取消'); }
      if (x === 'unlink' && await confirmBox('「' + p.name + '」解除對上的帳號？帳目不會變。', '解除')) { closeSheet(); run(S.unlink(st.gid, p.id), '已解除').then(() => addLog({ k: 'person', id: p.id, n: p.name, a: '解除對上帳號', d: { 帳號: [p.acct || '', ''] } }), () => { }); }
    });
  }
  /* v1.5：管理員直接把已加入的帳號對上一個名字，不用他申請 */
  function linkSheet(u) {
    const d = D(), g = d.group, gid = st.gid, nm = (g.names || {})[u] || '帳號', free = d.people.filter(p => !p.uid && !p.fund);
    const el = sheet('<h2>「' + esc(nm) + '」對上哪個名字？</h2><ul class="list">' + free.map(p => '<li class="tap" tabindex="0" role="button" data-p="' + esc(p.id) + '"><div class="grow">' + esc(p.name) + (p.claim ? ' <span class="pill wait">' + esc(p.claimName || '有人') + ' 申請中</span>' : '') + '</div><span class="muted">›</span></li>').join('') + '</ul>'
      + '<p class="muted small">對上後他就直接是這個名字，帳目不會變；要改可以在成員頁解除。</p><div class="actions"><button class="btn" data-x="cancel">取消</button></div>');
    el.addEventListener('click', async ev => {
      if (ev.target.dataset && ev.target.dataset.x) return closeSheet();
      const li = ev.target.closest('[data-p]'); if (!li) return;
      const p = free.find(q => q.id === li.dataset.p); if (!p) return;
      if (D().people.some(q => q.uid === u)) return toast('這個帳號已經對上名字了');
      if (!(await confirmBox('把「' + nm + '」對上「' + p.name + '」？', '對上'))) return;
      closeSheet();
      try { await run(S.savePerson(gid, p.id, { uid: u, acct: nm, claim: null, claimName: null }), '已對上「' + p.name + '」'); } catch { return; }
      for (const q of D().people.filter(q => q.claim === u && q.id !== p.id)) S.savePerson(gid, q.id, { claim: null, claimName: null }).catch(() => { });
      addLog({ k: 'person', id: p.id, n: p.name, a: '對上帳號', d: { 帳號: ['', nm] } });
    });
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
      const list = add.map((name, i) => { const old = d.allPeople.find(p => used.has(p.id) && p.name === name); return old ? [old.id, { deleted: false }] : [L.newId(20), { name, share: 1, uid: null, order: d.people.length + i, at: at + i, ...(S.local ? {} : { by: meId() }) }]; });
      try { await run(S.addPeople(gid, list)); closeSheet(); toast('已加入 ' + list.length + ' 人'); addLog({ k: 'person', id: '', n: list.length + ' 人', a: '貼上名單新增', d: { 名字: ['', add.join('、')] } }); } catch { ev.target.disabled = false; }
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
    const el = sheet('<h2>' + (c ? '修改分類' : '新增分類') + '</h2><label class="f"><span>名稱</span><input type="text" id="c-name" maxlength="20" value="' + esc(c ? c.name : '') + '"></label><div class="err" id="c-err"></div><div class="actions r13">'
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

  /* 有帳目或公費收費項目時改主幣別：管理員填「1 舊主幣別＝? 新主幣別」，全部照它換算 */
  function rebaseSheet(name, to) {
    const d = D(), from = d.group.currency, n = d.entries.length, dues = (d.dues || []).filter(x => !x.deleted);
    const r = L.lastRate(d.entries, to, from), guess = r ? L.round6(1 / r) : '';
    const el = sheet('<h2>主幣別改成 ' + esc(to) + '</h2><p>' + n + ' 筆帳' + (dues.length ? '（含 ' + dues.length + ' 個公費收費項目）' : '') + '會照下面的匯率，從 ' + esc(from) + ' 換成 ' + esc(to) + '。原幣金額不變；用 ' + esc(to) + ' 記的帳直接用原本的金額。</p>'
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
      const items = L.rebase(D().entries, from, to, k), dueItems = L.rebaseDues(D().dues, to, k);
      try { await run(S.rebase(st.gid, { name, currency: to }, items, dueItems)); st.form = false; late = true; closeSheet(); toast('已換成 ' + to + '（' + items.length + ' 筆' + (dueItems.length ? '、' + dueItems.length + ' 個收費項目' : '') + '）'); addLog({ k: 'group', id: st.gid, n: name, a: '改主幣別', d: { 主幣別: [from, to], 換算: ['', '1 ' + from + ' ＝ ' + k + ' ' + to] } }); }
      catch { ev.target.disabled = false; }
    });
    setTimeout(() => { const i = el.querySelector('#rb-rate'); if (i) i.focus(); }, 50);
  }

  function roleSheet(u) {
    const g = D().group, nm = (g.names || {})[u] || '帳號', r = g.access[u];
    const opt = (v, t) => r === v ? '' : '<button class="btn" data-x="' + v + '">' + t + '</button>';
    const el = sheet('<h2>' + esc(nm) + '</h2><p class="muted small">目前：' + roleName(g, u) + '</p><div class="actions" style="flex-direction:column">'
      + opt('admin', '改成管理員（可以邀請、同意認領、刪群組）') + opt('edit', '改成可編輯（能記帳、改帳）') + opt('view', '改成僅檢視（只能看）')
      + (!D().people.some(p => p.uid === u) && D().people.some(p => !p.uid && !p.fund) ? '<button class="btn" data-x="link">對上名字（不用他申請）</button>' : '')
      + (g.owner === meId() ? '<button class="btn" data-x="hand">把群組移交給他</button>' : '')
      + '<button class="btn danger" data-x="kick">移出群組</button><button class="btn" data-x="cancel">取消</button></div>');
    el.addEventListener('click', ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'kick') return kickSheet(u);
      if (x === 'hand') return handSheet(u);
      if (x === 'link') return linkSheet(u);
      closeSheet();
      if (x === 'cancel') return;
      if (x === 'view' && !has14()) return toast(NEED14);
      run(S.setRole(st.gid, u, x).catch(e => { throw x === 'view' && e && e.code === 'permission-denied' ? { message: NEED14 } : e; }), '已更新').then(() => addLog({ k: 'group', id: u, n: nm, a: '改權限', d: { 權限: [roleName(g, u), roleName({ ...g, access: { ...g.access, [u]: x } }, u)] } }), () => { });
    });
  }
  /* 移出群組：他對上的名字要留著還是一起刪，當場選 */
  function kickSheet(u) {
    const d = D(), g = d.group, c = cur(), gid = st.gid, nm = (g.names || {})[u] || '帳號', p = d.people.find(x => x.uid === u), link = d.invites.some(v => !v.pid);
    const bal = p ? L.balances(live(), d.allPeople, c)[p.id] || 0 : 0;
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
      addLog({ k: 'group', id: gid, n: D().group ? D().group.name : '', a: '移交', d: { 建立者: [nm(meId()) || S.me().name || '', nm(u)] } });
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
    const el = sheet('<h2>已發出的邀請連結</h2><ul class="list">' + d.invites.map(v => '<li><div class="grow">' + (v.pid ? '個人：' + esc(pname(v.pid)) : '群組連結') + '<div class="muted small">加入後' + (v.role === 'view' ? '僅檢視' : '可編輯') + '</div></div><button class="btn sm" data-copy="' + esc(v.id) + '">複製</button><button class="btn sm danger" data-drop="' + esc(v.id) + '">停用</button></li>').join('')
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
    const role = st.invRole === 'view' ? 'view' : 'edit';
    if (role === 'view' && !has14()) return toast(NEED14);
    const v = D().invites.find(x => (x.pid || null) === pid && (x.role === 'view' ? 'view' : 'edit') === role), gid = st.gid;
    try { shareLink(title + (role === 'view' ? '（僅檢視）' : ''), linkOf(gid, v ? v.id : await run(S.makeInvite(gid, pid, role)))); } catch { }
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
    return '<div class="card"><h2>加入「' + esc(i.gname) + '」</h2>' + (i.role === 'view' ? '<p class="muted small">這個邀請加入後是「僅檢視」：可以看帳、看結算，不能記帳。</p>' : '') + (i.pid ? '<p>加入後，帳目上的「<b>' + esc(i.pname) + '</b>」就是你（' + esc(S.me().name) + '）。</p>' : '<p>加入後，選你在群組裡的名字（要管理員同意）。</p>')
      + '<div class="row"><button class="btn" data-act="join-no"' + (j.busy ? ' disabled' : '') + '>不要</button><button class="btn primary" data-act="join-yes"' + (j.busy ? ' disabled' : '') + '>' + (j.busy ? '加入中…' : '加入') + '</button></div></div>';
  }
  async function doJoin() {
    const j = st.join; if (!j || j.busy) return;
    j.busy = true; render();
    try { await S.join(j.gid, j.tok, j.info.role); } catch (e) { j.busy = false; toast(e && e.code === 'permission-denied' ? '加入不了：這個連結剛停用，或群組已經刪除，請問邀請你的人。' : why(e)); return render(); }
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
    if (st.gid && WRITE.has(a) && !canEdit()) return toast(roWhy());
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
        const tr = settleData().tr[+b.dataset.i]; if (!tr) break;
        const amt = tr.cents / 100;
        if (!(await confirmBox(pname(tr.from) + ' 已經付給 ' + pname(tr.to) + ' ' + L.money(tr.cents, cur()) + ' ' + cur() + '？', '記為已還'))) break;
        const eid = L.newId(20), o = { kind: 'transfer', title: isFund(tr.from) ? '公費退錢' : isFund(tr.to) ? '補公費' : '還錢', amount: amt, currency: cur(), rate: 1, bc: cur(), date: today(), payers: { [tr.from]: amt }, split: { mode: 'exact', parts: { [tr.to]: amt } }, note: '', at: Date.now(), by: meId() };
        run(S.saveEntry(st.gid, eid, o), '已記下還錢').then(() => logEntry(null, { ...o, id: eid }), () => { });
        break;
      }
      case 'copy-settle': {
        const c = cur(), tr = settleData().tr, all = L.stats(live(), d.allPeople, c).spend;
        copy('【' + d.group.name + '】結算（到 ' + today().replace(/-/g, '/') + '，單位 ' + L.curLabel(c) + '）\n' + (tr.length ? tr.map(t => pname(t.from) + ' 給 ' + pname(t.to) + '：' + L.money(t.cents, c)).join('\n') : '大家都打平了，不用轉帳。') + '\n總支出：' + L.money(all, c), '已複製，貼到聊天群組就好');
        break;
      }
      case 'f-clear': st.f = F0(); render(); break;
      case 'f-more': st.f.n += 150; redrawList(); break;
      case 'bulk': bulkSheet(); break;
      case 'reload': location.reload(); break;
      case 'approve-all': {
        const list = d.people.filter(p => p.claim), gid = st.gid, taken = new Set(d.people.filter(p => p.uid).map(p => p.uid)), ok = [], skip = [];
        for (const p of list) { if (taken.has(p.claim)) skip.push(p); else { taken.add(p.claim); ok.push(p); } }
        if (!ok.length) { for (const p of skip) S.approve(gid, p.id, false).catch(() => { }); toast('這些申請的帳號都已經對上名字，已取消重複申請'); break; }
        const note = skip.length ? '\n（另有 ' + skip.length + ' 筆重複申請會自動取消）' : '';
        if (!(await confirmBox('同意這 ' + ok.length + ' 個人的申請？\n' + ok.map(p => (p.claimName || '某個帳號') + ' → ' + p.name).join('\n') + note, '全部同意'))) break;
        try {
          for (const p of ok) { await run(S.approve(gid, p.id, true)); addLog({ k: 'person', id: p.id, n: p.name, a: '同意認領', d: { 帳號: ['', p.claimName || acctName(p.claim) || ''] } }); }
          for (const p of skip) S.approve(gid, p.id, false).catch(() => { });
          toast('已同意 ' + ok.length + ' 個人' + (skip.length ? '，已取消 ' + skip.length + ' 筆重複申請' : ''));
        } catch { }
        break;
      }
      case 'claim': {
        if (mePerson()) { toast('你已經對上「' + mePerson().name + '」了'); break; }
        const asked = meClaim();
        if (asked) { toast('你已經申請認領「' + asked.name + '」，請先取消原本的申請'); break; }
        run(S.requestClaim(st.gid, id), '已送出申請，等管理員同意'); break;
      }
      case 'claim-cancel': run(S.requestClaim(st.gid, id, true), '已取消'); break;
      case 'add-me': editPersonSelf(); break;
      case 'approve': {
        const p = d.people.find(x => x.id === id); if (!p || !p.claim) break;
        const already = d.people.find(x => x.uid === p.claim && x.id !== id);
        if (already) { run(S.approve(st.gid, id, false), '「' + (p.claimName || acctName(p.claim) || '這個帳號') + '」已經對上「' + already.name + '」，已取消這筆重複申請'); break; }
        const gid = st.gid, uid = p.claim;
        run(S.approve(gid, id, true), '已同意').then(() => {
          for (const q of D().people.filter(q => q.claim === uid && q.id !== id)) S.approve(gid, q.id, false).catch(() => { });
          addLog({ k: 'person', id, n: p.name, a: '同意認領', d: { 帳號: ['', p.claimName || acctName(uid) || ''] } });
        }, () => { });
        break;
      }
      case 'deny': run(S.approve(st.gid, id, false), '已拒絕'); break;
      case 'invite-group': shareInvite(null, '加入「' + d.group.name + '」一起分帳'); break;
      case 'invite-person': { const p = d.people.find(x => x.id === id); if (p) shareInvite(id, p.name + '，加入「' + d.group.name + '」一起分帳'); break; }
      case 'invites': invitesSheet(); break;
      case 'role': roleSheet(b.dataset.u); break;
      case 'save-group': {
        const name = $('#g-name').value.trim(), currency = $('#g-cur').value;
        if (!name) return toast('要填名稱');
        const dd = diffObj({ 名稱: d.group.name, 主幣別: d.group.currency }, { 名稱: name, 主幣別: currency });
        if (currency === d.group.currency || (!d.entries.length && !(d.dues || []).some(x => !x.deleted))) { run(S.saveGroup(st.gid, { name, currency }), '已儲存').then(() => { st.form = false; if (late && !sheetEl()) render(); if (Object.keys(dd).length) addLog({ k: 'group', id: st.gid, n: name, a: '修改', d: dd }); }, () => { }); break; }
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
      case 'install': install(); break;
      case 'log': logSheet(); break;
      case 'archive': if (isAdmin()) archiveGroup(true); break;
      case 'unarchive': if (isAdmin()) archiveGroup(false); break;
      case 'fund-on': fundOn(); break;
      case 'fund-off': fundOff(); break;
      case 'fund-mode': st.fundAll = b.dataset.v === '1'; render(); break;
      case 'due-new': if (isAdmin()) dueEdit(null); break;
      case 'due': dueView(id); break;
      case 'plan-new': if (!has14()) toast(NEED14); else editEntry(null, { repeat: 'month' }); break;
      case 'plan': { const x = (d.plans || []).find(q => q.id === id); if (x) editEntry(null, { plan: x }); break; }
    }
  });
  /* 僅檢視、封存的群組：這些按鈕會改到資料，按了只提示 */
  const WRITE = new Set(['paid', 'approve-all', 'approve', 'deny', 'add-me', 'add-person', 'bulk', 'invite-group', 'invite-person', 'save-group', 'cur-add', 'cur-del', 'cat-add', 'cat-edit', 'import', 'drop-group', 'g-revive', 'fund-on', 'fund-off', 'due-new', 'plan-new', 'plan', 'bin', 'role', 'archive']);
  $('#view').addEventListener('change', ev => { if (ev.target.id === 'inv-role') st.invRole = ev.target.value; });
  document.addEventListener('toggle', ev => { if (ev.target && ev.target.id === 'arc') st.arcOpen = ev.target.open; }, true);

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
      closeSheet(); toast('已匯入 ' + list.length + ' 筆'); addLog({ k: 'entry', id: '', n: list.length + ' 筆', a: '從 Excel 匯入' });
    });
  }
  $('#view').addEventListener('change', ev => { if (ev.target.id === 'imp-file' && ev.target.files && ev.target.files[0]) importFile(ev.target.files[0]); });

  /* ---------- 拖拉排序：首頁群組（v1.3）、支出分類（v1.4.1）。v1.4.3 起用 smooth-drag-sort（drag-sort.js、drag-sort.css，
     從 mayshowgunsmore/ai-skills 原封不動複製，skill 更新時直接換檔；顏色在 index.html 設）。
     手指按住 ≡ 半秒才浮起來（按著時那列慢慢變深、≡ 變主色），半秒內移開 8 像素就取消；滑鼠按下就能拖；
     拖的時候只移畫面，放開滑進空位才換順序、才存；被來電、下拉通知打斷就放回原位不存；拖到邊緣自動捲；
     鍵盤上下鍵、Home、End；浮起來時 Android 輕震；減少動態效果不播動畫 ---------- */
  let sortWarned = false, refocus = null;
  function saveSort(ul) {
    const ids = [...ul.children].map(li => li.dataset.id).filter(Boolean);
    S.saveOrder(ids).catch(e => {
      if (e && e.code === 'permission-denied') { if (!sortWarned) toast('排序先存在這台裝置。要手機和電腦同一個順序，資料庫規則要更新到 v1.3，請告訴網站擁有者。', '', null, 8000); sortWarned = true; }
      else toast(why(e));
    });
  }
  // 分類：用最新的分類清單套上排好的順序；拖的時候別人新加的接在最後、刪掉的就拿掉，不會整份蓋掉
  function saveCats(ul) {
    const g = (D() || {}).group; if (!g || !canEdit()) return;
    const cats = L.reorder(g.cats || [], [...ul.children].map(li => li.dataset.id).filter(Boolean));
    if (cats) run(S.saveGroup(st.gid, { cats }));
  }
  const sorted1 = ul => ul.id === 'clist' ? saveCats(ul) : ul.id === 'glist' ? saveSort(ul) : null;
  // 清單用選擇器字串：事件掛在 document，整頁重畫後不用再接一次
  const sorter = makeSortable('#clist, #glist', {
    handle: '[data-grip]',
    avoid: 'header, #tabs, #fab', // 上面的標題列、下面的分頁列和「記一筆」按鈕：自動捲動時避開
    vibrate: true,
    onSort(rows, { item, by }) {
      const ul = item.parentNode;
      if (by === 'keyboard') refocus = { ul: ul.id, id: item.dataset.id, at: Date.now() };
      sorted1(ul); if (by === 'keyboard') keepFocus();
    },
    onIdle() { if (late && !sheetEl()) render(); }, // 拖的時候資料有變：拖完再補畫
  });
  // 存完重畫後，游標放回剛剛那個手把（鍵盤排序用）
  function keepFocus() {
    if (!refocus || Date.now() - refocus.at > 3000) { refocus = null; return; }
    const { ul, id } = refocus, el = [...document.querySelectorAll('#' + ul + ' [data-grip]')].find(g => g.closest('li').dataset.id === id);
    if (el && document.activeElement !== el) el.focus();
  }

  /* 新增我：編號固定 u-<登入編號>，一個帳號只有一位；刪掉後再按一次會找回同一位（帳目接得上） */
  function editPersonSelf() {
    const d = D(), me = meId(), pid = selfPid(), ex = d.allPeople.find(p => p.id === pid);
    if (mePerson()) return toast('你已經對上「' + mePerson().name + '」了');
    if (meClaim()) return toast('你已經申請成為「' + meClaim().name + '」，請先取消申請再新增自己');
    if (ex && ex.uid && ex.uid !== me) return toast('你之前新增的「' + ex.name + '」已經對上別人的帳號，請管理員處理');
    const el = sheet('<h2>' + (ex ? '找回我' : '新增我') + '</h2>' + (ex ? '<p class="muted small">你之前新增過「' + esc(ex.name) + '」，會用回同一位，之前的帳目和結餘都接得上。</p>' : '')
      + '<label class="f"><span>在這個群組裡的名字</span><input type="text" id="s-name" maxlength="40" value="' + esc(ex ? ex.name : S.me().name) + '"></label><p class="muted small">新增後直接對上你的帳號，不用等管理員同意。每個人只能新增自己這一位。</p><div class="err" id="s-err"></div><div class="actions"><button class="btn" data-x="cancel">取消</button><button class="btn primary" data-x="ok">' + (ex ? '找回' : '新增') + '</button></div>');
    el.addEventListener('click', ev => {
      const x = ev.target.dataset && ev.target.dataset.x; if (!x) return;
      if (x === 'cancel') return closeSheet();
      const n = el.querySelector('#s-name').value.trim();
      if (!n) { el.querySelector('#s-err').textContent = '要填名字'; return; }
      if (d.people.some(p => p.name === n && p.id !== pid)) { el.querySelector('#s-err').textContent = '已經有同名的成員；是你的話，請點那個名字申請對上'; return; }
      closeSheet();
      const o = { name: n, uid: me, acct: S.me().name, by: me, deleted: false, claim: null, claimName: null, ...(ex ? {} : { share: 1, order: d.people.length, at: Date.now() }) };
      run(S.savePerson(st.gid, pid, o), ex ? '已找回「' + n + '」' : '已新增').then(() => addLog({ k: 'person', id: pid, n, a: ex ? '救回' : '新增' }), () => { });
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
    if (sheetEl() || st.form || sorter.busy()) late = true;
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

  /* 跨日自動刷新「今天」（讓到期的預定帳與固定支出自動更新，不綁在 SW 判斷裡） */
  let curDay = today();
  function checkDay() {
    const t = today();
    if (t === curDay) return;
    curDay = t;
    if (st.auth === 'in' && st.gid && !st.join) redraw();
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkDay(); });
  window.addEventListener('focus', checkDay);
  window.addEventListener('beforeunload', e => { if (!S.local && st.pending > 0 && !S.kept) { e.preventDefault(); e.returnValue = ''; } });

  /* 離線與更新（PWA） */
  if ('serviceWorker' in navigator && !window.SW_OFF) {
    const sw = navigator.serviceWorker;
    let had = !!sw.controller; // 第一次打開時還沒有：裝好後不用重新整理，免得打斷正在登入的人
    sw.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      swReg = reg;
      if (navigator.onLine !== false) checkUpdate(); // 打開時記一次「上次檢查」
      const ask = w => { $('#update').style.display = 'block'; $('#update').onclick = () => w.postMessage('skip'); };
      if (reg.waiting && had) reg.waiting.postMessage('skip'); // 上次就下載好的新版：一打開直接換
      const watch = w => { w && w.addEventListener('statechange', () => { if (w.state === 'installed' && sw.controller) ask(w); }); };
      if (reg.installing) watch(reg.installing);
      reg.addEventListener('updatefound', () => watch(reg.installing));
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
