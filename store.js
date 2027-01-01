/* 登入與存檔。兩種模式，畫面用一樣的方法呼叫：
   1. 雲端（Firebase）：Google 登入，資料在 Firestore，多人即時共編。
      groups/<群組>                     名稱、主幣別、分類、access{登入編號: 'admin'|'edit'}、names{登入編號: 顯示名稱}
      groups/<群組>/people/<成員>        名字、預設份數、uid（認領的帳號）、claim（等管理員同意的帳號）
      groups/<群組>/entries/<帳目>       一筆帳（格式見 logic.js）
      groups/<群組>/invites/<邀請碼>     邀請連結（pid 有值＝個人連結，登入後直接對上那個名字；role＝加入後的權限 edit／view，v1.4）
      groups/<群組>/plans/<編號>         固定支出（v1.4）：tpl＝帳的內容、freq／start／day／end、done＝產生到哪天、stop
      groups/<群組>/dues/<編號>          公費的收費項目（v1.4）：name、amount（每人，主幣別）、who（成員編號清單）
      groups/<群組>/log/<編號>           修改紀錄（v1.4）：只會新增，不會改也不會刪（永久清除才刪）
      users/<登入編號>                   自己的設定（v1.3）：order＝首頁群組的排序；只有自己讀寫得到。這台另外存一份（es-order:<登入編號>），
                                        資料庫規則還沒更新、或沒網路時照樣照這台的排
      每次寫入都帶伺服器時間 updatedAt；帳目刪除是加 deleted: true（內容留著，「最近刪除」能救回），其他裝置才同步得到；成員也一樣。
      群組刪除也是加 deleted（「已刪除的群組」能救回）；建立者按「永久清除」才真的從資料庫刪掉（purge＝開始清了，不能再救回）。
      帳目和成員都只讀有變動的：打開時先拿這台裝置存著的，再只向伺服器要上次之後改過的（省每天的免費讀取額度）。
   2. 本機模式：不登入、不碰 Firebase，資料只存在這台裝置的瀏覽器（localStorage 的 es-local），不能邀請別人。
      登入後可以把本機的群組搬進帳號。 */
window.Store = (() => {
  const L = window.L;
  const mem = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { } }, del(k) { try { localStorage.removeItem(k); } catch { } } };
  const MODE = 'es-mode', LKEY = 'es-local', LOCAL_UID = 'local';
  const made = new Set(); // 這次打開後自己建的群組
  let H = {}, local = false, auth = null, fs = null, user = null, run = 0, persist = Promise.resolve(false), kept = false, waiting = 0; // kept＝資料有存在這台（無痕視窗這類存不了的是 false）
  let old14 = false; // 資料庫規則還沒更新到 v1.4（查詢被拒絕過）
  let order = null, offOrder = null; // 首頁群組的排序（群組編號的清單）
  let groups = new Map(), offGroups = null, linked = null, cur = null; // cur = { gid, people, entries, bin, invites, offs, gotP, gotE }
  let gsiP = null, gsiInit = false, gsiOnErr = null;
  /* 有沒有連上資料庫：沒網路、訊號差、今天的免費額度用完，Firebase 都不會報錯，只會一直給這台存著的資料 */
  let lost = 0; // 什麼時候斷的
  const setLink = ok => { if (ok !== linked) { linked = ok; if (!ok) lost = Date.now(); if (H.link) H.link(ok); } };
  const away = () => navigator.onLine === false || (linked === false && Date.now() - lost > 7000); // 確定連不上（剛登入、訊號閃一下的不算）
  const say = (s, extra) => H.state && H.state(s, { name: me().name, local, ...extra });
  const stamp = () => firebase.firestore.FieldValue.serverTimestamp();
  const clean = d => { const { updatedAt, joinToken, claimToken, ...rest } = d; return rest; };
  const msOf = t => t && typeof t.toMillis === 'function' ? t.toMillis() : 0;

  function me() {
    if (local) return { uid: LOCAL_UID, name: '我' };
    return user ? { uid: user.uid, name: user.displayName || (user.email || '').split('@')[0] || '我', email: user.email } : { uid: null, name: '' };
  }
  const hasConfig = () => !!(window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.projectId);
  const gsiClientId = () => (typeof window !== 'undefined' && typeof window.GOOGLE_CLIENT_ID === 'string' && window.GOOGLE_CLIENT_ID.trim()) || '';
  const cloudReady = () => { const c = window.FIREBASE_CONFIG; return !!(c && c.projectId && window.firebase && firebase.auth && firebase.firestore); };
  const askPersist = () => { try { if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { }); } catch { } };

  async function start(hooks) {
    H = hooks || {};
    if (mem.get(MODE) === 'local') return localStart();
    if (!cloudReady()) return say('out', { cloud: false, noSdk: hasConfig() });
    firebase.initializeApp(window.FIREBASE_CONFIG);
    auth = firebase.auth(); fs = firebase.firestore();
    const emu = window.FIREBASE_EMULATOR;
    if (emu) { fs.useEmulator(emu.firestore[0], emu.firestore[1]); auth.useEmulator(emu.auth, { disableWarnings: true }); }
    if (!emu || emu.persist) {
      fs.settings({ cacheSizeBytes: firebase.firestore.CACHE_SIZE_UNLIMITED, merge: true });
      persist = fs.enablePersistence({ synchronizeTabs: true }).then(() => true, () => false);
    }
    auth.onAuthStateChanged(u => { stopAll(); user = u; old14 = false; u ? begin(++run) : say('out', { cloud: true }); });
  }

  async function begin(me_) {
    say('loading');
    kept = await persist;
    askPersist();
    if (me_ !== run) return;
    say('in', { uid: user.uid });
    groups = new Map();
    watchOrder(me_);
    // v1.4 多了「僅檢視」：規則還是 v1.3 的話，含 view 的查詢整個會被拒絕，就退回只查 admin、edit
    const q = fs.collection('groups').where('access.' + user.uid, 'in', old14 ? ['admin', 'edit'] : ['admin', 'edit', 'view']);
    let first = true;
    setLink(false);
    offGroups = q.onSnapshot({ includeMetadataChanges: true }, s => {
      if (me_ !== run) return;
      const list = s.docChanges();
      list.forEach(ch => { if (ch.type === 'removed') groups.delete(ch.doc.id); else groups.set(ch.doc.id, { ...clean(ch.doc.data({ serverTimestamps: 'estimate' })), id: ch.doc.id }); });
      setLink(!s.metadata.fromCache);
      if (!first && !list.length) return;
      first = false;
      emitGroups();
      if (cur && groups.has(cur.gid)) { watchInvites(); emitGroup(); }
    }, e => {
      if (me_ !== run) return;
      if (!old14 && e && e.code === 'permission-denied') { old14 = true; if (offGroups) offGroups(); offGroups = null; return begin(me_); }
      if (H.error) H.error(e, 'groups');
    });
  }

  const emitGroups = () => { const all = [...groups.values()]; if (H.groups) H.groups(all.filter(g => !g.deleted), all.filter(g => g.deleted)); };
  function emitGroup() {
    if (!cur || !H.group) return;
    H.group(cur.gid, {
      group: groups.get(cur.gid) || null,
      people: [...cur.people.values()].filter(p => !p.deleted).sort((a, b) => (a.order || 0) - (b.order || 0) || (a.at || 0) - (b.at || 0)),
      allPeople: [...cur.people.values()],
      entries: [...cur.entries.values()].sort(L.byDate),
      bin: [...cur.bin.values()].sort((a, b) => (b.delAt || 0) - (a.delAt || 0)),
      invites: [...cur.invites.values()],
      plans: [...cur.plans.values()].filter(x => !x.deleted).sort((a, b) => (a.at || 0) - (b.at || 0)),
      dues: [...cur.dues.values()].filter(x => !x.deleted).sort((a, b) => (a.at || 0) - (b.at || 0)),
      rules14: !old14 && !cur.no14, // 資料庫規則是 v1.4 以上（固定支出、收費項目、修改紀錄、封存才能用）
      ready: cur.gotP && cur.gotE // 成員和帳目都拿到了（還沒拿到時畫面要寫「載入中」，不能寫「還沒有帳目」）
    });
  }

  /* 打開一個群組：開始同步它的成員、帳目（管理員另外同步邀請連結） */
  function open(gid) {
    closeGroup();
    if (!gid) return;
    cur = { gid, people: new Map(), entries: new Map(), bin: new Map(), invites: new Map(), plans: new Map(), dues: new Map(), offs: [], gotP: false, gotE: false };
    if (local) { lload(); return; }
    const c = cur, base = fs.doc('groups/' + gid), mine = run;
    const drop = (m, id) => { m.delete(id); if (m === c.entries) c.bin.delete(id); };
    const keep = (m, d) => {
      const v = d.data({ serverTimestamps: 'estimate' });
      drop(m, d.id);
      if (!v) return;
      const o = { ...clean(v), id: d.id };
      if (m === c.entries && v.deleted === true) { if (v.kind) c.bin.set(d.id, o); } else m.set(d.id, o);
    };
    /* 看這台現在存著的是什麼（含還沒傳上去的修改），沒有就拿掉 */
    c.look = (m, ref) => ref.get({ source: 'cache' }).catch(() => null).then(d => { if (cur !== c) return; if (d && d.exists) keep(m, d); else drop(m, ref.id); emitGroup(); });
    /* 只要上次之後改過的：先拿這台存著的，再跟伺服器要 updatedAt 比較新的。
       key 記「上次讀到的時間:那時一共幾份」；這台存著的比那時少（被清掉、存不了）就整份重讀，不會只看到一部分 */
    const follow = async (name, m, key, got, where) => {
      const col = base.collection(name), all = new Set(), note = () => { const [t, n] = String(mem.get(key) || '').split(':').map(Number); return { top: t || 0, n: n || 0 }; };
      let cached = null;
      try { cached = await col.get({ source: 'cache' }); } catch { }
      if (cur !== c) return;
      if (cached) cached.forEach(d => { all.add(d.id); keep(m, d); });
      const was = note(), since = kept && was.n && all.size >= was.n ? was.top : 0;
      if (since || made.has(gid)) c[got] = true; // made＝這次打開後自己建的，不會有還沒讀到的東西
      if (all.size || c[got]) emitGroup();
      const q = col.where('updatedAt', '>=', firebase.firestore.Timestamp.fromMillis(since));
      const listen = last => c.offs.push(q.onSnapshot({ includeMetadataChanges: true }, s => {
        if (cur !== c || mine !== run) return;
        const list = s.docChanges(), had = c[got];
        list.forEach(ch => {
          all.add(ch.doc.id);
          if (ch.type !== 'removed') return keep(m, ch.doc);
          c.look(m, ch.doc.ref); // 從結果裡掉出來＝正在改（伺服器時間還沒有）：看這台存著的是什麼
        });
        if (!s.metadata.fromCache) {
          let top = note().top;
          s.docs.forEach(d => { if (!d.metadata.hasPendingWrites) top = Math.max(top, msOf(d.get('updatedAt'))); });
          mem.set(key, top + ':' + all.size); c[got] = true;
        }
        if (list.length || had !== c[got]) emitGroup();
      }, e => {
        if (cur !== c || mine !== run) return;
        // 被說沒有權限：可能是群組剛建好、還沒送到伺服器（沒網路時建的，連上那一刻也會這樣）。
        // 等寫入都送到再試一次，還是不行才是真的不在群組裡
        if (!last && e && e.code === 'permission-denied') fs.waitForPendingWrites().then(() => { if (cur === c && mine === run) listen(true); }, () => { });
        else if (where === 'extra') { c.no14 = true; emitGroup(); } // v1.4 的新資料：規則還沒更新，讀不到就當沒有
        else if (H.error) H.error(e, where);
      }));
      listen(false);
    };
    follow('people', c.people, 'es-psync:' + user.uid + ':' + gid, 'gotP', 'group');
    follow('entries', c.entries, 'es-sync:' + user.uid + ':' + gid, 'gotE', 'entries');
    follow('plans', c.plans, 'es-plsync:' + user.uid + ':' + gid, 'gotL', 'extra');
    follow('dues', c.dues, 'es-dsync:' + user.uid + ':' + gid, 'gotD', 'extra');
    watchInvites();
    emitGroup();
  }
  /* 邀請連結只有管理員讀得到：群組資料到了、或權限變了，再決定要不要同步。
     群組剛建好、還沒送到伺服器時（沒網路時建的）會先被說沒有權限：等寫入都送到再試一次，不然邀請清單會一直是空的 */
  function watchInvites(last) {
    const c = cur;
    if (!c || local) return;
    const g = groups.get(c.gid), adm = !!(g && g.access && g.access[user.uid] === 'admin');
    if (adm && !c.offInv) {
      c.offInv = fs.doc('groups/' + c.gid).collection('invites').onSnapshot(s => {
        if (cur !== c) return;
        s.docChanges().forEach(ch => { if (ch.type === 'removed') c.invites.delete(ch.doc.id); else c.invites.set(ch.doc.id, { ...ch.doc.data({ serverTimestamps: 'estimate' }), id: ch.doc.id }); });
        emitGroup();
      }, e => {
        if (cur !== c) return;
        c.offInv = null; c.invites.clear(); emitGroup();
        if (!last && e && e.code === 'permission-denied') fs.waitForPendingWrites().then(() => { if (cur === c) watchInvites(true); }, () => { });
      });
    } else if (!adm && c.offInv) { c.offInv(); c.offInv = null; c.invites.clear(); }
  }
  function closeGroup() { if (cur) { cur.offs.forEach(f => f()); if (cur.offInv) cur.offInv(); } cur = null; }
  function stopAll() { closeGroup(); if (offGroups) offGroups(); if (offOrder) offOrder(); offGroups = offOrder = null; linked = null; groups = new Map(); order = null; }

  /* ---------- 首頁群組排序（v1.3） ---------- */
  const okey = () => 'es-order:' + me().uid;
  const tellOrder = () => H.order && H.order(order);
  function watchOrder(me_) {
    try { const a = JSON.parse(mem.get(okey()) || 'null'); order = Array.isArray(a) ? a : null; } catch { order = null; }
    tellOrder();
    if (local) return;
    // 規則還沒更新到 v1.3 會被拒絕：不要緊，照這台存著的排
    offOrder = fs.doc('users/' + user.uid).onSnapshot(s => {
      if (me_ !== run) return;
      const a = s.exists && s.data().order;
      if (!Array.isArray(a) || (order && L.same(a, order))) return;
      order = a; mem.set(okey(), JSON.stringify(a)); tellOrder();
    }, () => { });
  }
  /* 存排序：這台馬上換，帳號那份等伺服器（被規則拒絕會丟出 permission-denied） */
  function saveOrder(list) {
    order = list.slice(0, 500); mem.set(okey(), JSON.stringify(order)); tellOrder();
    if (local) return Promise.resolve();
    return settle(fs.doc('users/' + user.uid).set({ order, updatedAt: stamp() }));
  }

  /* ---------- 本機模式 ---------- */
  const lread = () => { try { const o = JSON.parse(localStorage.getItem(LKEY) || '{}'); return o && typeof o === 'object' && o.groups ? o : { groups: {} }; } catch { return { groups: {} }; } };
  function lsave(fn) {
    const db = lread(), old = localStorage.getItem(LKEY);
    fn(db);
    try { localStorage.setItem(LKEY, JSON.stringify(db)); }
    catch (e) { try { old == null ? localStorage.removeItem(LKEY) : localStorage.setItem(LKEY, old); } catch { } throw { code: 'quota' }; }
    lload();
  }
  function lload() {
    const db = lread();
    groups = new Map(Object.entries(db.groups).map(([id, g]) => [id, { ...g.doc, id }]));
    emitGroups();
    if (cur) {
      const g = db.groups[cur.gid] || { people: {}, entries: {} };
      cur.people = new Map(Object.entries(g.people || {}).map(([id, v]) => [id, { ...v, id }]));
      const all = Object.entries(g.entries || {}).map(([id, v]) => [id, { ...v, id }]);
      cur.entries = new Map(all.filter(([, v]) => !v.deleted));
      cur.bin = new Map(all.filter(([, v]) => v.deleted && v.kind));
      cur.plans = new Map(Object.entries(g.plans || {}).map(([id, v]) => [id, { ...v, id }]));
      cur.dues = new Map(Object.entries(g.dues || {}).map(([id, v]) => [id, { ...v, id }]));
      cur.gotP = cur.gotE = true;
      emitGroup();
    }
  }
  function localStart() {
    local = true;
    askPersist(); // 請瀏覽器空間不夠時別先清掉這裡
    say('in', { uid: LOCAL_UID });
    lload(); watchOrder();
    window.addEventListener('storage', e => { if (e.key === MODE) location.reload(); else if (e.key === LKEY) lload(); });
  }
  function enterLocal() { mem.set(MODE, 'local'); location.reload(); }
  function leaveLocal() { mem.del(MODE); location.reload(); }
  const localCount = gone => Object.values(lread().groups).filter(g => !!g.doc.deleted === !!gone && !g.moved).length; // gone＝算「已刪除的群組」
  /* 在本機的群組上做記號（搬進帳號用），不重畫 */
  const lmark = (id, o) => { const db = lread(); if (!db.groups[id]) return; Object.assign(db.groups[id], o); try { localStorage.setItem(LKEY, JSON.stringify(db)); } catch { } };
  function clearLocal() { mem.del(LKEY); if (local) lload(); }

  /* ---------- 存檔 ---------- */
  const tell = () => H.pending && H.pending(waiting);
  /* 畫面先改，再等伺服器最多 1.5 秒。被拒絕就丟出錯誤；沒網路或比較慢就先當存好，連上網路後自動上傳 */
  function settle(p) {
    waiting++; tell();
    const done = p.finally(() => { waiting--; tell(); });
    return new Promise((res, rej) => {
      let fast = true;
      const t = setTimeout(() => { fast = false; res(); }, away() ? 0 : 1500); // 已經知道連不上就不用等，先存在這台
      done.then(() => { clearTimeout(t); res(); }, e => { clearTimeout(t); if (fast) rej(e); else if (H.error) H.error(e, 'late'); });
    });
  }
  const gref = gid => fs.doc('groups/' + gid);
  /* 一次寫很多份，分成一批 9 份送：規則每檢查一份要查 1～2 次群組資料，一批查超過 20 次 Firebase 會整批拒絕。
     jobs＝[b => b.set(…), …]；wait＝settle（平常存檔）或不給（等伺服器真的收到）；undo(第幾份)＝那一批被拒絕時要退回的 */
  function writeAll(jobs, wait, undo) {
    const sent = [];
    for (let i = 0; i < jobs.length; i += 9) {
      const b = fs.batch(), part = jobs.slice(i, i + 9); part.forEach(f => f(b));
      const p = b.commit(); if (undo) p.catch(() => part.forEach((_, k) => undo(i + k)));
      sent.push(wait ? wait(p) : p);
    }
    return Promise.all(sent);
  }
  /* 還沒傳上去的修改沒有伺服器時間，「只讀有變動的」那種查詢不會給，所以要自己先放到畫面上（沒網路時也看得到）；
     存檔被拒絕就看這台原本存著的是什麼，退回去 */
  const here = gid => cur && cur.gid === gid ? cur : null;
  function put(c, kind, id, o) {
    if (kind === 'people' || kind === 'plans' || kind === 'dues') return c[kind].set(id, { ...(c[kind].get(id) || {}), ...o, id });
    c.entries.delete(id); c.bin.delete(id);
    if (!o.deleted) c.entries.set(id, { ...o, id }); else if (o.kind) c.bin.set(id, { ...o, id });
  }
  const undo = (gid, kind, id) => { const c = here(gid); if (c) c.look(c[kind], gref(gid).collection(kind).doc(id)); };
  function ahead(gid, kind, id, o, p) {
    const c = here(gid);
    if (c) { put(c, kind, id, o); emitGroup(); }
    p.catch(() => undo(gid, kind, id));
    return settle(p);
  }

  function createGroup({ name, currency, myName, curs }) {
    const gid = L.newId(20), m = me(), pid = L.newId(20), cats = L.DEFAULT_CATS.map((n, i) => ({ id: 'c' + i, name: n }));
    const doc = { name, currency, cats, curs: curs || [], access: { [m.uid]: 'admin' }, names: { [m.uid]: m.name }, owner: m.uid, at: Date.now() };
    const person = { name: myName || m.name, share: 1, uid: m.uid, acct: m.name, order: 0, at: Date.now() };
    if (local) { lsave(db => { db.groups[gid] = { doc, people: { [pid]: person }, entries: {} }; }); return Promise.resolve(gid); }
    const p1 = gref(gid).set({ ...doc, updatedAt: stamp() });
    const p2 = gref(gid).collection('people').doc(pid).set({ ...person, updatedAt: stamp() });
    groups.set(gid, { ...doc, id: gid }); made.add(gid); emitGroups();
    return settle(Promise.all([p1, p2])).then(() => gid);
  }
  function saveGroup(gid, patch) {
    if (local) { lsave(db => { const g = db.groups[gid]; if (g) Object.assign(g.doc, patch); }); return Promise.resolve(); }
    return settle(gref(gid).update({ ...patch, updatedAt: stamp() }));
  }
  /* 成員：obj 只放要改的欄位（新增時放全部） */
  function savePerson(gid, pid, obj) {
    if (local) { lsave(db => { const g = db.groups[gid]; g.people[pid] = { ...(g.people[pid] || {}), ...obj }; }); return Promise.resolve(); }
    return ahead(gid, 'people', pid, obj, gref(gid).collection('people').doc(pid).set({ ...obj, updatedAt: stamp() }, { merge: true }));
  }
  /* 一次加很多成員：list＝[[編號, 內容], …] */
  function addPeople(gid, list) {
    if (local) { lsave(db => { const g = db.groups[gid]; if (g) for (const [pid, o] of list) g.people[pid] = { ...(g.people[pid] || {}), ...o }; }); return Promise.resolve(); }
    const c = here(gid);
    if (c) { for (const [pid, o] of list) put(c, 'people', pid, o); emitGroup(); }
    return writeAll(list.map(([pid, o]) => b => b.set(gref(gid).collection('people').doc(pid), { ...o, updatedAt: stamp() }, { merge: true })), settle, i => undo(gid, 'people', list[i][0]));
  }
  /* obj 給 null＝刪除：內容留著、加上刪除記號，之後能救回 */
  function saveEntry(gid, eid, obj) {
    const bye = old => { const { id: _, ...o } = old || {}; return { ...o, deleted: true, delBy: me().uid, delAt: Date.now() }; };
    if (local) { lsave(db => { const g = db.groups[gid]; if (g) g.entries[eid] = obj || bye(g.entries[eid]); }); return Promise.resolve(); }
    const c = here(gid), o = obj || bye(c && c.entries.get(eid));
    return ahead(gid, 'entries', eid, o, gref(gid).collection('entries').doc(eid).set({ ...o, updatedAt: stamp() }));
  }
  /* 固定支出、收費項目（v1.4）：obj 只放要改的欄位（新增時放全部）；刪除是加 deleted: true */
  function saveSub(kind, gid, id, obj) {
    if (local) { lsave(db => { const g = db.groups[gid]; if (!g) return; g[kind] = g[kind] || {}; g[kind][id] = { ...(g[kind][id] || {}), ...obj }; }); return Promise.resolve(); }
    return ahead(gid, kind, id, obj, gref(gid).collection(kind).doc(id).set({ ...obj, updatedAt: stamp() }, { merge: true }));
  }
  const savePlan = (gid, id, obj) => saveSub('plans', gid, id, obj), saveDue = (gid, id, obj) => saveSub('dues', gid, id, obj);
  /* 固定支出補帳：產生的帳和「產生到哪天」一起寫；帳的編號固定（planEntryId），兩台同時補也只會有一份 */
  async function runPlan(gid, pid, patch, items) {
    if (local) { lsave(db => { const g = db.groups[gid]; if (!g) return; g.plans = g.plans || {}; g.plans[pid] = { ...(g.plans[pid] || {}), ...patch }; for (const [eid, o] of items) g.entries[eid] = o; }); return; }
    const c = here(gid), g = gref(gid);
    if (c) { put(c, 'plans', pid, patch); for (const [eid, o] of items) put(c, 'entries', eid, o); emitGroup(); }
    await writeAll([b => b.set(g.collection('plans').doc(pid), { ...patch, updatedAt: stamp() }, { merge: true }), ...items.map(([eid, o]) => b => b.set(g.collection('entries').doc(eid), { ...o, updatedAt: stamp() }))], settle,
      i => i ? undo(gid, 'entries', items[i - 1][0]) : undo(gid, 'plans', pid));
  }
  /* 修改紀錄（v1.4）：另外送，失敗（沒網路會自己補送；規則還沒更新會被拒絕）也不影響存檔。
     rec＝{ k: 'entry'|'person'|'group'|'plan'|'due', id, n 名稱, a 動作, d: { 欄位: [改前, 改後] } } */
  function addLog(gid, rec) {
    const m = me(), o = { ...rec, by: m.uid, who: m.name || '', t: Date.now() };
    if (local) { try { lsave(db => { const g = db.groups[gid]; if (!g) return; g.log = g.log || []; g.log.push(o); if (g.log.length > 5000) g.log.splice(0, g.log.length - 5000); }); } catch { } return; }
    gref(gid).collection('log').doc().set({ ...o, updatedAt: stamp() }).catch(() => { });
  }
  /* 讀修改紀錄：新的在前，一次 100 筆；before＝上一頁最後一筆（再往前讀） */
  async function readLog(gid, before) {
    if (local) {
      const all = ((lread().groups[gid] || {}).log || []).slice().reverse();
      const i = before ? all.indexOf(before) + 1 : 0;
      return all.slice(i, i + 100);
    }
    let q = gref(gid).collection('log').orderBy('updatedAt', 'desc').limit(100);
    if (before && before.snap) q = q.startAfter(before.snap);
    const s = await q.get();
    return s.docs.map(d => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id, snap: d }));
  }

  /* 改主幣別：群組的主幣別、每一筆換算過的帳、和公費收費項目一起寫（群組放第一批） */
  async function rebase(gid, patch, items, dues) {
    dues = dues || [];
    if (local) { lsave(db => { const g = db.groups[gid]; if (!g) return; Object.assign(g.doc, patch); for (const [eid, o] of items) g.entries[eid] = o; for (const [did, o] of dues) { if (g.dues && g.dues[did]) Object.assign(g.dues[did], o); } }); return; }
    const c = here(gid), g = gref(gid), jobs = [], back = [];
    if (c) { for (const [eid, o] of items) c.entries.set(eid, { ...o, id: eid }); for (const [did, o] of dues) put(c, 'dues', did, o); emitGroup(); }
    jobs.push(b => b.update(g, { ...patch, updatedAt: stamp() })); back.push(null);
    for (const [eid, o] of items) { jobs.push(b => b.set(g.collection('entries').doc(eid), { ...o, updatedAt: stamp() })); back.push(['entries', eid]); }
    for (const [did, o] of dues) { jobs.push(b => b.set(g.collection('dues').doc(did), { ...o, updatedAt: stamp() }, { merge: true })); back.push(['dues', did]); }
    await writeAll(jobs, settle, i => { if (back[i]) undo(gid, back[i][0], back[i][1]); });
  }
  /* 匯入 Excel（v1.3）：patch＝群組要改的（分類、自訂幣別），people／entries＝[[編號, 內容], …]；
     先寫群組、再寫成員、最後寫帳目，一批 9 份。tick(第幾批, 共幾批) */
  async function importAll(gid, { patch, people, entries }, tick) {
    if (local) {
      lsave(db => { const g = db.groups[gid]; if (!g) return; if (patch) Object.assign(g.doc, patch); for (const [pid, o] of people) g.people[pid] = { ...(g.people[pid] || {}), ...o }; for (const [eid, o] of entries) g.entries[eid] = o; });
      return;
    }
    const c = here(gid), g = gref(gid), jobs = [], back = [];
    if (c) { for (const [pid, o] of people) put(c, 'people', pid, o); for (const [eid, o] of entries) put(c, 'entries', eid, o); emitGroup(); }
    if (patch) { jobs.push(b => b.update(g, { ...patch, updatedAt: stamp() })); back.push(null); }
    for (const [pid, o] of people) { jobs.push(b => b.set(g.collection('people').doc(pid), { ...o, updatedAt: stamp() }, { merge: true })); back.push(['people', pid]); }
    for (const [eid, o] of entries) { jobs.push(b => b.set(g.collection('entries').doc(eid), { ...o, updatedAt: stamp() })); back.push(['entries', eid]); }
    let n = 0; const all = Math.ceil(jobs.length / 9);
    await writeAll(jobs, p => settle(p).then(v => { if (tick) tick(++n, all); return v; }), i => { if (back[i]) undo(gid, back[i][0], back[i][1]); });
  }
  /* 管理員刪群組：只標記，資料留著，之後能救回 */
  const dropGroup = gid => saveGroup(gid, { deleted: true, delBy: me().uid, delAt: Date.now() });
  const reviveGroup = gid => saveGroup(gid, { deleted: false, delBy: null, delAt: null });
  /* 永久清除（建立者、而且要先刪除過）：帳目、成員、邀請連結都刪完，最後才刪群組本身；群組先刪的話，規則就認不出是誰的，剩下的刪不掉。
     記號 purge 和第一批一起寫：規則不准的話整批都不會動，不會變成清到一半。中途斷掉就再按一次，會接著清。 */
  async function purgeGroup(gid) {
    if (local) { lsave(db => { delete db.groups[gid]; }); return; }
    if (away()) throw { code: 'unavailable' };
    const g = gref(gid);
    let mark = [b => b.update(g, { purge: true, updatedAt: stamp() })];
    for (const name of ['entries', 'people', 'invites', 'plans', 'dues', 'log']) for (;;) {
      let s;
      try { s = await g.collection(name).limit(89).get({ source: 'server' }); }
      catch (e) { if (e && e.code === 'permission-denied' && ['plans', 'dues', 'log'].includes(name)) break; throw e; } // 規則還沒更新到 v1.4：本來就沒有這些資料
      if (s.empty) break;
      const jobs = [...mark, ...s.docs.map(d => b => b.delete(d.ref))];
      if (mark.length) { await writeAll(jobs.splice(0, 9)); mark = []; }
      await writeAll(jobs);
    }
    await fs.runTransaction(async t => { const d = await t.get(g); if (d.exists) t.delete(g); }); // 交易：沒網路就當場失敗，不會之後才偷偷刪
    for (const k of ['es-sync:', 'es-psync:', 'es-plsync:', 'es-dsync:']) mem.del(k + user.uid + ':' + gid);
  }

  /* ---------- 邀請與認領 ---------- */
  /* 邀請連結：等伺服器真的收到才給（最多等 8 秒），不然對方打開會說連結不存在 */
  function makeInvite(gid, pid, role) {
    if (local) return Promise.reject({ code: 'local' });
    if (away()) return Promise.reject({ code: 'unavailable' });
    const tok = L.newId(24), g = groups.get(gid) || {}, p = pid && cur && cur.people.get(pid);
    let t;
    const doc = { pid: pid || null, pname: p ? p.name : '', gname: g.name || '', by: user.uid, at: stamp() };
    if (role === 'view') doc.role = 'view'; // 可編輯的不寫 role（規則 v1.3 也認得）
    const sent = gref(gid).collection('invites').doc(tok).set(doc).then(() => tok);
    return Promise.race([sent, new Promise((_, no) => { t = setTimeout(() => no({ code: 'unavailable' }), 8000); })]).finally(() => clearTimeout(t));
  }
  const dropInvite = (gid, tok) => settle(gref(gid).collection('invites').doc(tok).delete());
  /* 打開邀請連結：先看是哪個群組、哪個名字 */
  async function inviteInfo(gid, tok) {
    const d = await gref(gid).collection('invites').doc(tok).get();
    if (!d.exists) return null;
    const v = d.data();
    return { gname: v.gname, pid: v.pid || null, pname: v.pname || '', role: v.role === 'view' ? 'view' : 'edit' };
  }
  /* 加入群組；已經是成員就跳過 */
  async function join(gid, tok, role) {
    const m = me(), g = groups.get(gid);
    if (g && g.access && g.access[m.uid]) return;
    try { await gref(gid).update({ ['access.' + m.uid]: role === 'view' ? 'view' : 'edit', ['names.' + m.uid]: m.name, joinToken: tok, updatedAt: stamp() }); }
    catch (e) { if (groups.delete(gid)) emitGroups(); throw e; } // 沒加入成功：先放到清單上的馬上拿掉，不然會被當成已經在群組裡
  }
  /* 個人連結：直接對上那個名字。等伺服器真的回覆：名字可能已經被別人對上，要當場知道 */
  function claimByInvite(gid, pid, tok) {
    const m = me();
    return gref(gid).collection('people').doc(pid).update({ uid: m.uid, acct: m.name, claim: null, claimName: null, claimToken: tok, updatedAt: stamp() });
  }
  /* 群組連結：選名字，等管理員同意；pid 為 null＝取消 */
  function requestClaim(gid, pid, cancel) {
    const m = me();
    return savePerson(gid, pid, cancel ? { claim: null, claimName: null } : { claim: m.uid, claimName: m.name });
  }
  function approve(gid, pid, yes) {
    const p = cur && cur.people.get(pid);
    if (!p || !p.claim) return Promise.resolve();
    return savePerson(gid, pid, yes ? { uid: p.claim, acct: p.claimName || '', claim: null, claimName: null } : { claim: null, claimName: null });
  }
  const unlink = (gid, pid) => savePerson(gid, pid, { uid: null, acct: null });
  /* 管理員改帳號的權限；role 為 null＝移出群組 */
  function setRole(gid, uid, role) {
    if (local) return Promise.resolve();
    const del = firebase.firestore.FieldValue.delete();
    return settle(gref(gid).update(role ? { ['access.' + uid]: role, updatedAt: stamp() } : { ['access.' + uid]: del, ['names.' + uid]: del, updatedAt: stamp() }));
  }
  const leave = gid => setRole(gid, me().uid, null);
  /* 建立者把群組移交給另一個已加入的帳號（順便升成管理員）。用交易：當場確定他還在群組裡，沒網路就直接失敗，不會隔很久才突然交出去 */
  function handOver(gid, uid) {
    if (away()) return Promise.reject({ code: 'unavailable' });
    const g = gref(gid);
    return fs.runTransaction(async t => {
      const v = (await t.get(g)).data() || {};
      if (!(v.access || {})[uid]) throw { code: 'left' };
      t.update(g, { owner: uid, ['access.' + uid]: 'admin', updatedAt: stamp() });
    });
  }
  /* 移出群組：先停用他可能還拿著的邀請連結（群組連結、他名字的個人連結），不然用舊連結又進得來；再拿掉權限、解除對上的名字。
     連結直接跟伺服器要清單、等它真的刪掉，不靠畫面上那份；所以要有網路才能移出。
     drop＝他對上的名字也一起刪（一樣只做標記，「最近刪除」能救回） */
  async function kick(gid, uid, drop) {
    const c = here(gid), his = c ? [...c.people.values()].filter(p => p.uid === uid || p.claim === uid) : [];
    const inv = await gref(gid).collection('invites').get({ source: 'server' });
    await Promise.all(inv.docs.filter(d => !d.get('pid') || his.some(p => p.id === d.get('pid'))).map(d => d.ref.delete()));
    await setRole(gid, uid, null);
    for (const p of his) await savePerson(gid, p.id, p.uid === uid ? { uid: null, acct: null, ...(drop ? { deleted: true } : {}) } : { claim: null, claimName: null });
  }

  /* 本機的群組搬進帳號：每個群組換新編號，「我」換成登入的帳號。
     每一步都等伺服器真的收到才算搬好（不能像平常存檔那樣先當成功，後面會問要不要清掉本機的）；
     中途斷掉再搬一次，用的是同一個新編號，不會變成兩份。 */
  async function moveLocal(tick) {
    const m = me(), list = Object.entries(lread().groups).filter(([, g]) => !g.doc.deleted && !g.moved), my = u => u === LOCAL_UID ? m.uid : u;
    let n = 0;
    for (const [id, g] of list) {
      const gid = g.moveTo || L.newId(20), doc = { ...g.doc, access: { [m.uid]: 'admin' }, names: { [m.uid]: m.name }, owner: m.uid };
      lmark(id, { moveTo: gid });
      await gref(gid).set({ ...doc, updatedAt: stamp() });
      const items = [];
      for (const [pid, p] of Object.entries(g.people || {})) items.push(['people', pid, p.uid === LOCAL_UID ? { ...p, uid: m.uid, acct: m.name } : { ...p, uid: null }]);
      for (const [eid, e] of Object.entries(g.entries || {})) { const o = { ...e }; for (const k of ['by', 'eb', 'delBy']) if (o[k]) o[k] = my(o[k]); items.push(['entries', eid, o]); }
      await writeAll(items.map(([c, k, o]) => b => b.set(gref(gid).collection(c).doc(k), { ...o, updatedAt: stamp() })));
      // v1.4 的固定支出、收費項目、修改紀錄另外搬：規則還沒更新的話搬不過去，不影響帳目
      const more = [];
      for (const kind of ['plans', 'dues']) for (const [k, o] of Object.entries(g[kind] || {})) more.push(b => b.set(gref(gid).collection(kind).doc(k), { ...o, ...(o.by ? { by: my(o.by) } : {}), updatedAt: stamp() }));
      for (const o of g.log || []) more.push(b => b.set(gref(gid).collection('log').doc(), { ...o, by: m.uid, who: o.who === '我' ? m.name : o.who, updatedAt: stamp() }));
      try { await writeAll(more); } catch { }
      lmark(id, { moved: true });
      n++; if (tick) tick(n, list.length);
    }
  }

  function signInWhy(e) {
    const c = e && e.code || '';
    if (/popup-closed|cancelled-popup|user-cancelled/.test(c)) return '';
    if (/unauthorized-domain/.test(c)) return '這個網址還沒加進 Firebase 的已授權網域，請找網站擁有者。';
    if (/popup-blocked/.test(c)) return '瀏覽器擋住了登入視窗，請允許這個網站跳出視窗，再按一次登入。';
    if (/operation-not-supported|web-storage-unsupported/.test(c)) return '這裡不能用 Google 登入，請用 Safari 或 Chrome 打開這個網址。';
    if (/invalid-credential|account-exists-with-different-credential/.test(c)) return 'Google 登入驗證失敗，請再試一次，或改用下方傳統視窗登入。';
    if (/network/.test(c)) return '連不到 Google，請檢查網路後再試一次。';
    return '登入沒有成功，請再試一次。';
  }
  async function signInWithToken(idToken) {
    if (!idToken || !auth) return '登入沒有成功，請再試一次。';
    try {
      const cred = firebase.auth.GoogleAuthProvider.credential(idToken);
      await auth.signInWithCredential(cred);
      return '';
    } catch (e) { return signInWhy(e); }
  }
  function loadGsi() {
    if (window.google && google.accounts && google.accounts.id) return Promise.resolve(true);
    if (gsiP) return gsiP;
    gsiP = new Promise(res => {
      const el = document.createElement('script');
      let done = false;
      const fin = ok => { if (done) return; done = true; clearTimeout(tm); if (!ok) gsiP = null; res(ok); };
      const tm = setTimeout(() => fin(false), 10000);
      el.src = 'https://accounts.google.com/gsi/client';
      el.async = true; el.defer = true;
      el.onload = () => fin(!!(window.google && google.accounts && google.accounts.id));
      el.onerror = () => { el.remove(); fin(false); };
      document.head.appendChild(el);
    });
    return gsiP;
  }
  async function mountGoogleBtn(box, onErr) {
    const cid = gsiClientId();
    if (!cid || !box || !auth) return false;
    gsiOnErr = onErr || null;
    const ok = await loadGsi();
    if (!ok || !box.isConnected || !window.google || !google.accounts || !google.accounts.id) return false;
    if (!gsiInit) {
      google.accounts.id.initialize({
        client_id: cid,
        ux_mode: 'popup',
        itp_support: true,
        auto_select: false,
        use_fedcm_for_button: true,
        callback: async resp => {
          const msg = await signInWithToken(resp && resp.credential);
          if (msg && gsiOnErr) gsiOnErr(msg);
        }
      });
      gsiInit = true;
    }
    box.innerHTML = '';
    const dark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const w = Math.min(400, Math.max(200, Math.floor(box.clientWidth || 260)));
    try {
      google.accounts.id.renderButton(box, {
        type: 'standard',
        theme: dark ? 'filled_black' : 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        locale: 'zh_TW',
        logo_alignment: 'center',
        width: w
      });
    } catch { return false; }
    return box.childElementCount > 0;
  }
  async function signIn() {
    const p = new firebase.auth.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
    // 備援：舊版彈出視窗登入（Google 官方元件載不進來或使用者切換時用）
    try { await auth.signInWithPopup(p); return ''; }
    catch (e) { return signInWhy(e); }
  }
  /* 登出時清掉這台裝置存著的資料，別人用同一台才看不到 */
  async function signOut() {
    const uid = user && user.uid; run++; stopAll();
    try { if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect(); } catch { }
    await auth.signOut();
    if (uid) Object.keys(localStorage).filter(k => /^es-(sync|psync|plsync|dsync):/.test(k) && k.includes(':' + uid + ':') || k === 'es-order:' + uid).forEach(k => mem.del(k));
    try { await fs.terminate(); await fs.clearPersistence(); } catch { }
    location.reload();
  }

  return {
    start, open, createGroup, saveGroup, rebase, saveOrder, importAll, savePerson, addPeople, saveEntry, savePlan, saveDue, runPlan, addLog, readLog, dropGroup, reviveGroup, purgeGroup, handOver, makeInvite, dropInvite, inviteInfo, join, claimByInvite,
    requestClaim, approve, unlink, setRole, kick, leave, moveLocal, signIn, signInWithToken, mountGoogleBtn, gsiClientId, signOut, enterLocal, leaveLocal, localCount, clearLocal,
    me, cloudReady, get local() { return local; }, get old14() { return old14; }, get pending() { return waiting; }, get kept() { return kept; }, get order() { return order; }, group: gid => groups.get(gid)
  };
})();
