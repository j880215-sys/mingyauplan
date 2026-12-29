/* ============================================================
   雲端同步（Firebase：Authentication＋Firestore，機房 asia-east1 台灣）
   - 每個帳號只能讀寫 users/{uid}/…（Firestore 權限規則）
   - 個案與設定在裝置上先以 AES-GCM 加密才上傳；雲端與本機快取都只有密文
   - 資料金鑰（DEK）每個帳號一把、隨機產生；用「登入密碼＋隨機鹽」導出的金鑰包起來存在 users/{uid}
     → 換裝置只要密碼就能解開；Google 或拿到資料庫的人都讀不到內容
   - 本機：Firestore 離線快取（IndexedDB，密文）＋解開的資料金鑰（不可匯出的 CryptoKey，存在 IndexedDB）
     → 沒網路照常使用，連線後自動上傳；登出會刪掉本機金鑰
   ============================================================ */
var CLOUD = (function () {
  var CFG = {
    apiKey: 'AIzaSyCje59BHJySNCiU760mTrNjlFuEytiq7dU',
    authDomain: 'mingyauaunit-8bd6d.firebaseapp.com',
    projectId: 'mingyauaunit-8bd6d',
    storageBucket: 'mingyauaunit-8bd6d.firebasestorage.app',
    messagingSenderId: '37387697157',
    appId: '1:37387697157:web:ec71b85e160fa314cf306c'
  };
  /* 帳號 mya001 → 雲端信箱 mya001@<專案網域>（專案自有網域，外人無法註冊或收信） */
  var DOMAIN = 'mingyauaunit-8bd6d.firebaseapp.com';
  var ITER = 310000;
  var T = { app: null, auth: null, db: null, fb: null, uid: null, u: null, key: null,
    mem: {}, settings: null, unsub: null, timers: {}, inflight: 0, fly: {}, bad: {}, broken: false, persisted: false, cacheOnly: false, online: navigator.onLine !== false, onRemote: null, onStatus: null };

  function FB() { return window.__FAKE_FIREBASE__ || window.firebase; }       /* 測試時以模擬的 firebase 取代 */
  function available() { var f = FB(); return !!(f && f.initializeApp && window.crypto && crypto.subtle && window.indexedDB); }
  function boot() {
    if (T.app) return;
    T.fb = FB();
    T.app = T.fb.apps && T.fb.apps.length ? T.fb.app() : T.fb.initializeApp(CFG);
    T.auth = T.fb.auth();
    T.db = T.fb.firestore();
    try { var p = T.db.enablePersistence({ synchronizeTabs: true }); if (p && p.then) p.then(function () { T.persisted = true; status(); }, function () { }); } catch (e) { }
    window.addEventListener('online', function () { T.online = true; status(); });
    window.addEventListener('offline', function () { T.online = false; status(); });
  }
  function email(u) { return String(u).trim().toLowerCase() + '@' + DOMAIN; }

  /* ---------- 加解密 ---------- */
  var enc = new TextEncoder(), dec = new TextDecoder();
  function rand(n) { return crypto.getRandomValues(new Uint8Array(n)); }
  function toBytes(u8) { return T.fb.firestore.Blob.fromUint8Array(u8); }
  function fromBytes(b) { return b && b.toUint8Array ? b.toUint8Array() : new Uint8Array(b || []); }
  function kek(pw, salt) {
    return crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']).then(function (k) {
      return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt, iterations: ITER }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    });
  }
  function importDek(raw) { return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']); }
  function seal(obj) {
    var iv = rand(12);
    return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, T.key, enc.encode(JSON.stringify(obj))).then(function (ct) { return { iv: toBytes(iv), ct: toBytes(new Uint8Array(ct)) }; });
  }
  function open(d) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBytes(d.iv) }, T.key, fromBytes(d.ct)).then(function (p) { return JSON.parse(dec.decode(p)); });
  }

  /* ---------- 本機金鑰保存（IndexedDB，不可匯出的 CryptoKey） ---------- */
  function idb(mode, fn) {
    return new Promise(function (res) {
      try {
        var rq = indexedDB.open('cpgen-keys', 1);
        rq.onupgradeneeded = function () { rq.result.createObjectStore('k'); };
        rq.onerror = function () { res(null); };
        rq.onsuccess = function () {
          try { var tx = rq.result.transaction('k', mode), r = fn(tx.objectStore('k')); tx.oncomplete = function () { res(r && r.result !== undefined ? r.result : null); }; tx.onerror = function () { res(null); }; }
          catch (e) { res(null); }
        };
      } catch (e) { res(null); }
    });
  }
  function keepKey(u, uid, key) { return idb('readwrite', function (s) { return s.put({ uid: uid, key: key }, u); }); }
  function loadKey(u) { return idb('readonly', function (s) { return s.get(u); }); }
  function dropKey(u) { return idb('readwrite', function (s) { return s.delete(u); }); }

  /* ---------- 登入 ---------- */
  function authReady() {
    return new Promise(function (res) { var un = T.auth.onAuthStateChanged(function (user) { if (un) un(); res(user); }); });
  }
  function err(code, msg) { var e = new Error(msg || code); e.code = code; return e; }
  function signIn(u, pw) {
    var em = email(u);
    return authReady().then(function (cur) {
      if (cur && cur.email === em) return cur;                         /* 這台裝置已登入過同一個雲端帳號：離線也能進 */
      if (!navigator.onLine) throw err('offline-first');
      return (cur ? T.auth.signOut() : Promise.resolve()).then(function () { return T.auth.signInWithEmailAndPassword(em, pw); }).then(function (c) { return c.user; });
    }).catch(function (e) {
      var c = (e && e.code) || '';
      if (c === 'offline-first' || c === 'auth/network-request-failed') throw err('offline-first');
      if (c === 'auth/too-many-requests') throw err('too-many');
      if (c === 'auth/user-disabled') throw err('disabled');
      if (/auth\/(invalid-credential|invalid-login-credentials|wrong-password|user-not-found|invalid-email)/.test(c)) throw err('cloud-auth');
      throw err('cloud', (e && e.message) || '');
    });
  }
  /* 取得資料金鑰：第一次使用的帳號產生一把；之後用密碼解開。oldPw：密碼更換後，用舊密碼解開再以新密碼重新包 */
  function unlock(uid, pw, oldPw) {
    var ref = T.db.doc('users/' + uid);
    return ref.get().then(function (snap) {
      if (!snap.exists) {
        if (!navigator.onLine) throw err('offline-first');
        var raw = rand(32), salt = rand(16), iv = rand(12);
        return kek(pw, salt).then(function (k) { return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, k, raw); }).then(function (wk) {
          return ref.set({ v: 1, iter: ITER, salt: toBytes(salt), wiv: toBytes(iv), wk: toBytes(new Uint8Array(wk)), created: Date.now() });
        }).then(function () { return importDek(raw); });
      }
      var d = snap.data();
      function tryPw(p) { return kek(p, fromBytes(d.salt)).then(function (k) { return crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBytes(d.wiv) }, k, fromBytes(d.wk)); }); }
      return tryPw(pw).then(importDek, function () {
        if (!oldPw) throw err('rekey');
        return tryPw(oldPw).then(function (raw) {
          var salt = rand(16), iv = rand(12);
          return kek(pw, salt).then(function (k) { return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, k, raw); })
            .then(function (wk) { return ref.set({ v: 1, iter: ITER, salt: toBytes(salt), wiv: toBytes(iv), wk: toBytes(new Uint8Array(wk)), rekeyed: Date.now() }); })
            .then(function () { return importDek(raw); });
        }, function () { throw err('rekey-bad'); });
      });
    });
  }
  /* 登入畫面驗證密碼後呼叫：連上雲端帳號並解開資料金鑰 */
  function connect(u, pw, oldPw) {
    boot();
    return signIn(u, pw).then(function (user) {
      return unlock(user.uid, pw, oldPw).then(function (key) {
        T.uid = user.uid; T.u = u; T.key = key;
        return keepKey(u, user.uid, key);
      });
    });
  }
  /* 記住登入（7 天內免輸入密碼）：沿用這台裝置保存的金鑰 */
  function restore(u) {
    boot();
    return Promise.all([authReady(), loadKey(u)]).then(function (r) {
      var user = r[0], k = r[1];
      if (!user || user.email !== email(u) || !k || k.uid !== user.uid || !k.key) return false;
      T.uid = user.uid; T.u = u; T.key = k.key; return true;
    }, function () { return false; });
  }
  function logout() {
    var u = T.u;
    return flush().then(function () {
      if (T.unsub) T.unsub(); T.unsub = null;
      T.mem = {}; T.settings = null; T.key = null; T.uid = null; T.u = null;
      return u ? dropKey(u) : null;
    });
  }

  /* ---------- 資料：記憶體中的明文副本，寫入時加密上傳（離線時排隊） ---------- */
  function col() { return T.db.collection('users/' + T.uid + '/cases'); }
  function caseRef(id) { return T.db.doc('users/' + T.uid + '/cases/' + id); }
  function setRef() { return T.db.doc('users/' + T.uid + '/meta/settings'); }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  /* ---------- 版本標記：避免兩台裝置互相蓋掉 ----------
     每份紀錄的 _vv（在加密內容裡）記下它包含了哪些分頁、到什麼時間為止的修改。
     收到的版本若包含本機的全部修改＝比較新，直接採用；兩邊各有對方沒有的修改＝同時改過，兩份都留下。 */
  var ME = Math.random().toString(36).slice(2, 8);
  function bump(vv) {
    var o = {}; vv = vv || {};
    Object.keys(vv).sort(function (a, b) { return vv[b] - vv[a]; }).slice(0, 40).forEach(function (k) { o[k] = vv[k]; });
    o[ME] = Math.max(Date.now(), (vv[ME] || 0) + 1); return o;
  }
  function covers(a, b) { a = a || {}; b = b || {}; return Object.keys(b).every(function (k) { return (a[k] || 0) >= b[k]; }); }
  function judge(remote, mine) {
    var r = covers(remote._vv, mine._vv), m = covers(mine._vv, remote._vv), later = (remote.updatedAt || 0) > (mine.updatedAt || 0);
    if (r) return m && !later ? 'old' : 'new';
    return m && !later ? 'old' : 'both';                 /* 標記較舊、時間卻較新：由還沒更新的舊版網頁寫入，也當成同時改過 */
  }
  /* 兩邊都改過：雲端那份留在原位，本機這份另存一筆；編號由內容時間決定，多台裝置同時處理也只會多一筆 */
  function keepBoth(id, remote) {
    var mine = T.mem[id], cid = id + '-' + (mine.updatedAt || 0).toString(36);
    clearTimeout(T.timers[id]); delete T.timers[id]; delete T.bad[id];
    T.mem[id] = remote;
    if (JSON.stringify(mine.f) === JSON.stringify(remote.f)) return null;
    mine.id = cid; mine.conflictOf = id; T.mem[cid] = mine; schedule(cid, writeCase(cid));
    return cid;
  }
  /* 畫面上這份是不是已經落後（另一台裝置存了新的） */
  function stale(rec) { var cur = rec && T.mem[rec.id]; return !!cur && !covers(rec._vv, cur._vv); }

  /* 讀入全部個案並持續接收其他裝置的更新；讀取失敗就 reject，由畫面停下來說明（不可當成空的，否則會用預設值蓋掉雲端） */
  function load(onRemote) {
    T.onRemote = onRemote || null;
    var first = true;
    var sp = setRef().get().then(function (s) { return s.exists ? open(s.data()).then(function (v) { T.settings = v; }) : null; })
      .catch(function (e) { throw err('load-settings', e && e.message); });
    var cp = new Promise(function (res, rej) {
      T.unsub = col().onSnapshot(function (snap) {
        var initial = first; first = false;
        T.cacheOnly = !!(snap.metadata && snap.metadata.fromCache);
        var jobs = snap.docChanges().map(function (ch) {
          if (ch.type === 'removed') return Promise.resolve({ id: ch.doc.id, rec: null });
          var d = ch.doc.data();
          return open(d).then(function (rec) { return { id: ch.doc.id, rec: rec, t: d.t || 0 }; }, function () { return null; });
        });
        Promise.all(jobs).then(function (list) {
          var ids = [], conf = [];
          list.forEach(function (x) {
            if (!x) return;
            if (!x.rec) { if (T.mem[x.id] && !T.timers[x.id] && !T.fly[x.id] && !T.bad[x.id]) { delete T.mem[x.id]; ids.push(x.id); } return; }
            var cur = T.mem[x.id];
            if (!cur) { if (T.timers[x.id]) return; T.mem[x.id] = x.rec; ids.push(x.id); return; }       /* 本機剛刪除、還沒送出 */
            var j = judge(x.rec, cur);
            if (j === 'old') return;
            if (j === 'new') T.mem[x.id] = x.rec; else conf.push({ id: x.id, copy: keepBoth(x.id, x.rec) });
            ids.push(x.id);
          });
          if (initial) res(); else if (ids.length && T.onRemote) T.onRemote(ids, conf);
        });
      }, function (e) { if (first) { first = false; rej(err('load-cases', e && e.message)); return; } T.broken = true; status(); });
    });
    return Promise.all([sp, cp]);
  }
  function schedule(id, fn) {
    clearTimeout(T.timers[id]);
    T.timers[id] = setTimeout(function () { delete T.timers[id]; run(fn, id); }, 800);
    status();
  }
  /* 送出一筆寫入；被雲端拒絕的記在 T.bad（id → 重送的函式），畫面據此說明「沒有存進雲端」，下次儲存時重送 */
  function run(fn, id) {
    T.inflight++; T.fly[id] = (T.fly[id] || 0) + 1; status();
    function done(ok) { T.inflight--; if (!--T.fly[id]) delete T.fly[id]; if (ok) delete T.bad[id]; else T.bad[id] = fn; status(); return ok; }
    return fn().then(function () { return done(true); }, function () { return done(false); });
  }
  function writeCase(id) {
    return function () {
      var rec = T.mem[id];
      if (!rec) return caseRef(id).delete();
      return seal(rec).then(function (d) { d.t = rec.updatedAt || Date.now(); d.v = 1; return caseRef(id).set(d); });
    };
  }
  function writeSettings() { return seal(T.settings || {}).then(function (d) { d.t = Date.now(); d.v = 1; return setRef().set(d); }); }
  /* 立即送出所有排隊中的寫入；有網路時等雲端確認，離線時只等寫進本機快取 */
  function flush() {
    var retry = Object.keys(T.bad).filter(function (id) { return !T.timers[id]; }).map(function (id) { return [T.bad[id], id]; });
    var jobs = Object.keys(T.timers).map(function (id) {
      clearTimeout(T.timers[id]); delete T.timers[id];
      return run(id === '__settings' ? writeSettings : writeCase(id), id);
    }).concat(retry.map(function (x) { return run(x[0], x[1]); }));
    return Promise.all(jobs);
  }
  function pending() { return Object.keys(T.timers).length + T.inflight; }
  function status() { if (T.onStatus) T.onStatus({ online: T.online && navigator.onLine !== false, pending: pending(), failed: Object.keys(T.bad).length, broken: T.broken }); }

  /* app.js 使用的同步介面（與 localStorage 版 UI.store 相同）：K = { st, idx, rec } */
  function store(K) {
    var idx = null;
    return {
      ok: true,
      get: function (k) {
        if (k === K.st) return clone(T.settings);
        if (k === K.idx) return clone(idx);
        if (k.indexOf(K.rec) === 0) return clone(T.mem[k.slice(K.rec.length)]) || null;
        return UI.store.get(k);
      },
      set: function (k, v) {
        if (k === K.st) { T.settings = clone(v); schedule('__settings', writeSettings); return true; }
        if (k === K.idx) { idx = clone(v); return true; }
        if (k.indexOf(K.rec) === 0) { var id = k.slice(K.rec.length); v._vv = bump(v._vv || (T.mem[id] || {})._vv); T.mem[id] = clone(v); schedule(id, writeCase(id)); return true; }
        return UI.store.set(k, v);
      },
      del: function (k) {
        if (k.indexOf(K.rec) === 0) { var id = k.slice(K.rec.length); delete T.mem[id]; schedule(id, writeCase(id)); return; }
        if (k === K.idx) { idx = null; return; }
        UI.store.del(k);
      }
    };
  }
  function ids() { return Object.keys(T.mem); }
  function has(id) { return !!T.mem[id]; }
  function recOf(id) { return clone(T.mem[id]); }

  return { available: available, connect: connect, restore: restore, logout: logout, load: load, store: store, flush: flush, ids: ids, has: has, recOf: recOf, stale: stale,
    persisted: function () { return T.persisted; }, cacheOnly: function () { return T.cacheOnly; },
    pending: pending, onStatus: function (fn) { T.onStatus = fn; status(); }, email: email, DOMAIN: DOMAIN, _T: T };
})();
