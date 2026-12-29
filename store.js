/* 登入與存檔。兩種模式，畫面用一樣的方法呼叫：
   1. 雲端（Firebase）：Google 登入，資料在 Firestore，多人即時共編。
      groups/<群組>                     名稱、主幣別、分類、access{登入編號: 'admin'|'edit'}、names{登入編號: 顯示名稱}
      groups/<群組>/people/<成員>        名字、預設份數、uid（認領的帳號）、claim（等管理員同意的帳號）
      groups/<群組>/entries/<帳目>       一筆帳（格式見 logic.js）
      groups/<群組>/invites/<邀請碼>     邀請連結（pid 有值＝個人連結，登入後直接對上那個名字）
      每次寫入都帶伺服器時間 updatedAt；帳目刪除改成 { deleted: true }，其他裝置才同步得到；成員刪除是加 deleted: true。
      帳目只讀有變動的：打開時先拿這台裝置存著的，再只向伺服器要上次之後改過的。
   2. 本機模式：不登入、不碰 Firebase，資料只存在這台裝置的瀏覽器（localStorage 的 es-local），不能邀請別人。
      登入後可以把本機的群組搬進帳號。 */
window.Store = (() => {
  const L = window.L;
  const mem = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { } }, del(k) { try { localStorage.removeItem(k); } catch { } } };
  const MODE = 'es-mode', LKEY = 'es-local', LOCAL_UID = 'local';
  let H = {}, local = false, auth = null, fs = null, user = null, run = 0, persist = Promise.resolve(false), waiting = 0;
  let groups = new Map(), offGroups = null, cur = null; // cur = { gid, people, entries, invites, offs }
  const say = (s, extra) => H.state && H.state(s, { name: me().name, local, ...extra });
  const stamp = () => firebase.firestore.FieldValue.serverTimestamp();
  const clean = d => { const { updatedAt, joinToken, claimToken, ...rest } = d; return rest; };
  const msOf = t => t && typeof t.toMillis === 'function' ? t.toMillis() : 0;

  function me() {
    if (local) return { uid: LOCAL_UID, name: '我' };
    return user ? { uid: user.uid, name: user.displayName || (user.email || '').split('@')[0] || '我', email: user.email } : { uid: null, name: '' };
  }
  const cloudReady = () => { const c = window.FIREBASE_CONFIG; return !!(c && c.projectId && window.firebase && firebase.auth && firebase.firestore); };

  async function start(hooks) {
    H = hooks || {};
    if (mem.get(MODE) === 'local') return localStart();
    if (!cloudReady()) return say('out', { cloud: false });
    firebase.initializeApp(window.FIREBASE_CONFIG);
    auth = firebase.auth(); fs = firebase.firestore();
    const emu = window.FIREBASE_EMULATOR;
    if (emu) { fs.useEmulator(emu.firestore[0], emu.firestore[1]); auth.useEmulator(emu.auth, { disableWarnings: true }); }
    if (!emu || emu.persist) {
      fs.settings({ cacheSizeBytes: firebase.firestore.CACHE_SIZE_UNLIMITED, merge: true });
      persist = fs.enablePersistence({ synchronizeTabs: true }).then(() => true, () => false);
    }
    auth.onAuthStateChanged(u => { stopAll(); user = u; u ? begin(++run) : say('out', { cloud: true }); });
  }

  async function begin(me_) {
    say('loading');
    await persist;
    if (me_ !== run) return;
    say('in', { uid: user.uid });
    groups = new Map();
    const q = fs.collection('groups').where('access.' + user.uid, 'in', ['admin', 'edit']);
    offGroups = q.onSnapshot(s => {
      if (me_ !== run) return;
      s.docChanges().forEach(ch => { if (ch.type === 'removed') groups.delete(ch.doc.id); else groups.set(ch.doc.id, { ...clean(ch.doc.data({ serverTimestamps: 'estimate' })), id: ch.doc.id }); });
      emitGroups();
      if (cur && groups.has(cur.gid)) { watchInvites(); emitGroup(); }
    }, e => H.error && H.error(e, 'groups'));
  }

  const liveGroups = () => [...groups.values()].filter(g => !g.deleted);
  const emitGroups = () => H.groups && H.groups(liveGroups());
  function emitGroup() {
    if (!cur || !H.group) return;
    H.group(cur.gid, {
      group: groups.get(cur.gid) || null,
      people: [...cur.people.values()].filter(p => !p.deleted).sort((a, b) => (a.order || 0) - (b.order || 0) || (a.at || 0) - (b.at || 0)),
      allPeople: [...cur.people.values()],
      entries: [...cur.entries.values()].sort(L.byDate),
      invites: [...cur.invites.values()],
      ready: cur.ready
    });
  }

  /* 打開一個群組：開始同步它的成員、帳目（管理員另外同步邀請連結） */
  function open(gid) {
    closeGroup();
    if (!gid) return;
    cur = { gid, people: new Map(), entries: new Map(), invites: new Map(), offs: [], ready: false };
    if (local) { lload(); return; }
    const c = cur, base = fs.doc('groups/' + gid), mine = run;
    const keep = (m, d) => { const v = d.data({ serverTimestamps: 'estimate' }); if (!v || v.deleted === true && m !== c.people) m.delete(d.id); else m.set(d.id, { ...clean(v), id: d.id }); };
    const live = (ref, m, done) => ref.onSnapshot(s => {
      if (cur !== c || mine !== run) return;
      s.docChanges().forEach(ch => { if (ch.type === 'removed') m.delete(ch.doc.id); else keep(m, ch.doc); });
      if (done) done(s);
      emitGroup();
    }, e => H.error && H.error(e, 'group'));
    c.offs.push(live(base.collection('people'), c.people));
    // 帳目只要上次之後改過的
    const key = 'es-sync:' + user.uid + ':' + gid;
    (async () => {
      let cached = null;
      try { cached = await base.collection('entries').get({ source: 'cache' }); } catch { }
      if (cur !== c) return;
      if (cached) cached.forEach(d => keep(c.entries, d));
      const since = cached && cached.size ? +mem.get(key) || 0 : 0;
      if (cached && cached.size) emitGroup();
      const q = base.collection('entries').where('updatedAt', '>=', firebase.firestore.Timestamp.fromMillis(since));
      c.offs.push(q.onSnapshot({ includeMetadataChanges: true }, s => {
        if (cur !== c || mine !== run) return;
        s.docChanges().forEach(ch => { if (ch.type !== 'removed') keep(c.entries, ch.doc); });
        if (!s.metadata.fromCache) {
          let top = +mem.get(key) || 0;
          s.docs.forEach(d => { if (!d.metadata.hasPendingWrites) top = Math.max(top, msOf(d.get('updatedAt'))); });
          mem.set(key, String(top)); c.ready = true;
        }
        emitGroup();
      }, e => H.error && H.error(e, 'entries')));
    })();
    watchInvites();
    emitGroup();
  }
  /* 邀請連結只有管理員讀得到：群組資料到了、或權限變了，再決定要不要同步 */
  function watchInvites() {
    const c = cur;
    if (!c || local) return;
    const g = groups.get(c.gid), adm = !!(g && g.access && g.access[user.uid] === 'admin');
    if (adm && !c.offInv) {
      c.offInv = fs.doc('groups/' + c.gid).collection('invites').onSnapshot(s => {
        if (cur !== c) return;
        s.docChanges().forEach(ch => { if (ch.type === 'removed') c.invites.delete(ch.doc.id); else c.invites.set(ch.doc.id, { ...ch.doc.data({ serverTimestamps: 'estimate' }), id: ch.doc.id }); });
        emitGroup();
      }, () => { if (cur === c) { c.offInv = null; c.invites.clear(); emitGroup(); } });
    } else if (!adm && c.offInv) { c.offInv(); c.offInv = null; c.invites.clear(); }
  }
  function closeGroup() { if (cur) { cur.offs.forEach(f => f()); if (cur.offInv) cur.offInv(); } cur = null; }
  function stopAll() { closeGroup(); if (offGroups) offGroups(); offGroups = null; groups = new Map(); }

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
      cur.entries = new Map(Object.entries(g.entries || {}).filter(([, v]) => !v.deleted).map(([id, v]) => [id, { ...v, id }]));
      cur.ready = true;
      emitGroup();
    }
  }
  function localStart() {
    local = true;
    say('in', { uid: LOCAL_UID });
    lload();
    window.addEventListener('storage', e => { if (e.key === MODE) location.reload(); else if (e.key === LKEY) lload(); });
  }
  function enterLocal() { mem.set(MODE, 'local'); location.reload(); }
  function leaveLocal() { mem.del(MODE); location.reload(); }
  const localCount = () => Object.values(lread().groups).filter(g => !g.doc.deleted).length;
  function clearLocal() { mem.del(LKEY); if (local) lload(); }

  /* ---------- 存檔 ---------- */
  const tell = () => H.pending && H.pending(waiting);
  /* 畫面先改，再等伺服器最多 1.5 秒。被拒絕就丟出錯誤；沒網路或比較慢就先當存好，連上網路後自動上傳 */
  function settle(p) {
    waiting++; tell();
    const done = p.finally(() => { waiting--; tell(); });
    return new Promise((res, rej) => {
      let fast = true;
      const t = setTimeout(() => { fast = false; res(); }, navigator.onLine === false ? 0 : 1500);
      done.then(() => { clearTimeout(t); res(); }, e => { clearTimeout(t); if (fast) rej(e); else if (H.error) H.error(e, 'late'); });
    });
  }
  const gref = gid => fs.doc('groups/' + gid);

  function createGroup({ name, currency, myName, curs }) {
    const gid = L.newId(20), m = me(), pid = L.newId(20), cats = L.DEFAULT_CATS.map((n, i) => ({ id: 'c' + i, name: n }));
    const doc = { name, currency, cats, curs: curs || [], access: { [m.uid]: 'admin' }, names: { [m.uid]: m.name }, owner: m.uid, at: Date.now() };
    const person = { name: myName || m.name, share: 1, uid: m.uid, acct: m.name, order: 0, at: Date.now() };
    if (local) { lsave(db => { db.groups[gid] = { doc, people: { [pid]: person }, entries: {} }; }); return Promise.resolve(gid); }
    const p1 = gref(gid).set({ ...doc, updatedAt: stamp() });
    const p2 = gref(gid).collection('people').doc(pid).set({ ...person, updatedAt: stamp() });
    groups.set(gid, { ...doc, id: gid }); emitGroups();
    return settle(Promise.all([p1, p2])).then(() => gid);
  }
  function saveGroup(gid, patch) {
    if (local) { lsave(db => { const g = db.groups[gid]; if (g) Object.assign(g.doc, patch); }); return Promise.resolve(); }
    return settle(gref(gid).update({ ...patch, updatedAt: stamp() }));
  }
  /* 成員：obj 只放要改的欄位（新增時放全部） */
  function savePerson(gid, pid, obj) {
    if (local) { lsave(db => { const g = db.groups[gid]; g.people[pid] = { ...(g.people[pid] || {}), ...obj }; }); return Promise.resolve(); }
    return settle(gref(gid).collection('people').doc(pid).set({ ...obj, updatedAt: stamp() }, { merge: true }));
  }
  function saveEntry(gid, eid, obj) {
    if (local) { lsave(db => { const g = db.groups[gid]; if (obj) g.entries[eid] = obj; else delete g.entries[eid]; }); return Promise.resolve(); }
    const ref = gref(gid).collection('entries').doc(eid);
    if (cur && cur.gid === gid) { if (obj) cur.entries.set(eid, { ...obj, id: eid }); else cur.entries.delete(eid); emitGroup(); }
    return settle(ref.set(obj ? { ...obj, updatedAt: stamp() } : { deleted: true, updatedAt: stamp() }));
  }
  /* 改主幣別：群組的主幣別和每一筆換算過的帳一起寫（一批最多 400 筆，群組放第一批） */
  async function rebase(gid, patch, items) {
    if (local) { lsave(db => { const g = db.groups[gid]; if (!g) return; Object.assign(g.doc, patch); for (const [eid, o] of items) g.entries[eid] = o; }); return; }
    if (cur && cur.gid === gid) { for (const [eid, o] of items) cur.entries.set(eid, { ...o, id: eid }); emitGroup(); }
    const all = [[gref(gid), { ...patch, updatedAt: stamp() }, true], ...items.map(([eid, o]) => [gref(gid).collection('entries').doc(eid), { ...o, updatedAt: stamp() }, false])];
    for (let i = 0; i < all.length; i += 400) {
      const b = fs.batch();
      for (const [ref, o, isGroup] of all.slice(i, i + 400)) isGroup ? b.update(ref, o) : b.set(ref, o);
      await settle(b.commit());
    }
  }
  /* 管理員刪群組：只標記，資料留著 */
  function dropGroup(gid) {
    if (local) { lsave(db => { delete db.groups[gid]; }); return Promise.resolve(); }
    return saveGroup(gid, { deleted: true });
  }

  /* ---------- 邀請與認領 ---------- */
  function makeInvite(gid, pid) {
    if (local) return Promise.reject({ code: 'local' });
    const tok = L.newId(24), g = groups.get(gid) || {}, p = pid && cur && cur.people.get(pid);
    return settle(gref(gid).collection('invites').doc(tok).set({ pid: pid || null, pname: p ? p.name : '', gname: g.name || '', by: user.uid, at: stamp() })).then(() => tok);
  }
  const dropInvite = (gid, tok) => settle(gref(gid).collection('invites').doc(tok).delete());
  /* 打開邀請連結：先看是哪個群組、哪個名字 */
  async function inviteInfo(gid, tok) {
    const d = await gref(gid).collection('invites').doc(tok).get();
    if (!d.exists) return null;
    const v = d.data();
    return { gname: v.gname, pid: v.pid || null, pname: v.pname || '' };
  }
  /* 加入群組；已經是成員就跳過 */
  async function join(gid, tok) {
    const m = me(), g = groups.get(gid);
    if (g && g.access && g.access[m.uid]) return;
    await gref(gid).update({ ['access.' + m.uid]: 'edit', ['names.' + m.uid]: m.name, joinToken: tok, updatedAt: stamp() });
  }
  /* 個人連結：直接對上那個名字 */
  function claimByInvite(gid, pid, tok) {
    const m = me();
    return settle(gref(gid).collection('people').doc(pid).update({ uid: m.uid, acct: m.name, claim: null, claimName: null, claimToken: tok, updatedAt: stamp() }));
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

  /* 本機的群組搬進帳號：每個群組換新編號，「我」換成登入的帳號 */
  async function moveLocal(tick) {
    const db = lread(), list = Object.entries(db.groups), m = me();
    let n = 0;
    for (const [, g] of list) {
      const gid = L.newId(20), doc = { ...g.doc, access: { [m.uid]: 'admin' }, names: { [m.uid]: m.name }, owner: m.uid };
      await settle(gref(gid).set({ ...doc, updatedAt: stamp() }));
      const items = [];
      for (const [pid, p] of Object.entries(g.people || {})) items.push(['people', pid, p.uid === LOCAL_UID ? { ...p, uid: m.uid, acct: m.name } : { ...p, uid: null }]);
      for (const [eid, e] of Object.entries(g.entries || {})) items.push(['entries', eid, e]);
      for (let i = 0; i < items.length; i += 400) {
        const b = fs.batch();
        for (const [c, id, o] of items.slice(i, i + 400)) b.set(gref(gid).collection(c).doc(id), { ...o, updatedAt: stamp() });
        await settle(b.commit());
      }
      n++; if (tick) tick(n, list.length);
    }
  }

  function signInWhy(e) {
    const c = e && e.code || '';
    if (/popup-closed|cancelled-popup|user-cancelled/.test(c)) return '';
    if (/unauthorized-domain/.test(c)) return '這個網址還沒加進 Firebase 的已授權網域，請找網站擁有者。';
    if (/popup-blocked/.test(c)) return '瀏覽器擋住了登入視窗，請允許這個網站跳出視窗，再按一次登入。';
    if (/operation-not-supported|web-storage-unsupported/.test(c)) return '這裡不能用 Google 登入，請用 Safari 或 Chrome 打開這個網址。';
    if (/network/.test(c)) return '連不到 Google，請檢查網路後再試一次。';
    return '登入沒有成功，請再試一次。';
  }
  async function signIn() {
    const p = new firebase.auth.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
    // 網站放 GitHub Pages：手機電腦都用彈出視窗登入（跳轉登入在別的網域會被 Safari 擋）
    try { await auth.signInWithPopup(p); return ''; }
    catch (e) { return signInWhy(e); }
  }
  /* 登出時清掉這台裝置存著的資料，別人用同一台才看不到 */
  async function signOut() {
    const uid = user && user.uid; run++; stopAll();
    await auth.signOut();
    if (uid) Object.keys(localStorage).filter(k => k.startsWith('es-sync:' + uid + ':')).forEach(k => mem.del(k));
    try { await fs.terminate(); await fs.clearPersistence(); } catch { }
    location.reload();
  }

  return {
    start, open, createGroup, saveGroup, rebase, savePerson, saveEntry, dropGroup, makeInvite, dropInvite, inviteInfo, join, claimByInvite,
    requestClaim, approve, unlink, setRole, leave, moveLocal, signIn, signOut, enterLocal, leaveLocal, localCount, clearLocal,
    me, cloudReady, get local() { return local; }, get pending() { return waiting; }, group: gid => groups.get(gid)
  };
})();
