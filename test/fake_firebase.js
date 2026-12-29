/* 測試用的模擬 Firebase（Auth＋Firestore）：資料存在頁面的 localStorage「__fakefs」，
   權限規則與正式版相同（只能讀寫 users/{自己的 uid}/…）。由 test/helpers.js 自動注入，不會進入正式程式。 */
(function () {
  if (window.__FAKE_FIREBASE__) return;
  var KEY = '__fakefs';
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || { users: {}, docs: {}, authUser: null }; } catch (e) { return { users: {}, docs: {}, authUser: null }; } }
  function save(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
  function Blob(u8) { this._b = Array.prototype.slice.call(u8); }
  Blob.prototype.toUint8Array = function () { return new Uint8Array(this._b); };
  Blob.fromUint8Array = function (u8) { return new Blob(u8); };
  function ser(v) { if (v instanceof Blob) return { __b: v._b }; if (v && typeof v === 'object') { var o = Array.isArray(v) ? [] : {}; for (var k in v) o[k] = ser(v[k]); return o; } return v; }
  function deser(v) { if (v && v.__b) return new Blob(v.__b); if (v && typeof v === 'object') { var o = Array.isArray(v) ? [] : {}; for (var k in v) o[k] = deser(v[k]); return o; } return v; }
  function denied() { var e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; return e; }
  function allowed(path) {
    var cu = load().authUser; if (!cu) return false;
    if (/^org\//.test(path)) return true;                    /* 全單位共用：任何登入的同仁 */
    var m = /^users\/([^\/]+)/.exec(path); return !!(m && m[1] === cu.uid);
  }
  var listeners = [];
  /* 測試用的網路狀況（只影響這個分頁）：
     __FAKE_NET__(false)＝斷線：寫入先排隊、只有自己看得到，讀取用斷線前的內容；__FAKE_NET__(true)＝恢復：依序送出（後送的蓋掉先送的，與 Firestore 相同）
     __FAKE_DENY__／__FAKE_FAIL_READ__＝路徑含這段文字的寫入／讀取一律被雲端拒絕 */
  var NET = { on: true, cache: null, q: [] };
  function docsNow() { return NET.on ? load().docs : NET.cache; }
  function hit(name, path) { var k = window[name]; return !!(k && path.indexOf(k) >= 0); }
  function apply(docs, op) {
    if (op.k === 'delete') { delete docs[op.path]; return; }
    if (op.k === 'update') { var d = docs[op.path] = docs[op.path] || {}; Object.keys(op.d).forEach(function (f) { var v = ser(op.d[f]); if (v && v.__del) delete d[f]; else d[f] = v; }); return; }
    docs[op.path] = ser(op.d);
  }
  function commit(op) { var s = load(); apply(s.docs, op); s.ver = s.ver || {}; s.ver[op.path] = (s.ver[op.path] || 0) + 1; save(s); window.__FAKE_WRITES__ = (window.__FAKE_WRITES__ || 0) + 1; }
  function write(op) {
    if (!allowed(op.path)) return Promise.reject(denied());
    if (hit('__FAKE_DENY__', op.path)) {           /* 與 Firestore 相同：畫面先看到本機寫入，被拒絕後再退回雲端原本的樣子（新文件就變成「移除」） */
      notify(op.path, !docsNow()[op.path]);
      return new Promise(function (_, rej) { setTimeout(function () { rej(denied()); }, 30); });
    }
    if (NET.on) { commit(op); notify(op.path, op.k === 'delete'); return Promise.resolve(); }
    apply(NET.cache, op); notify(op.path, op.k === 'delete');
    return new Promise(function (res) { NET.q.push([op, res]); });
  }
  window.__FAKE_NET__ = function (on) {
    if (on === NET.on) return;
    if (!on) { NET.cache = load().docs; NET.on = false; Object.defineProperty(navigator, 'onLine', { configurable: true, get: function () { return false; } }); window.dispatchEvent(new Event('offline')); return; }
    NET.on = true; Object.defineProperty(navigator, 'onLine', { configurable: true, get: function () { return true; } });
    var q = NET.q; NET.q = []; q.forEach(function (x) { commit(x[0]); });
    diffAll(); q.forEach(function (x) { x[1](); }); window.dispatchEvent(new Event('online'));
  };
  var auth = {
    currentUser: null,
    onAuthStateChanged: function (cb) { auth.currentUser = load().authUser; setTimeout(function () { cb(auth.currentUser); }, 0); return function () { }; },
    signInWithEmailAndPassword: function (em, pw) {
      if (window.__FAKE_OFFLINE__) { var n = new Error('offline'); n.code = 'auth/network-request-failed'; return Promise.reject(n); }
      var s = load(), u = s.users[em];
      /* 本機測試版：任何帳號第一次登入就自動建立，且不記錄密碼（帳密已由程式的本機登入驗證過） */
      if (window.__FAKE_AUTOUSER__) { if (!u) u = s.users[em] = { uid: 'uid_' + em.split('@')[0], pw: null }; }
      else if (!u || u.pw !== pw) { var e = new Error('bad'); e.code = 'auth/invalid-credential'; return Promise.reject(e); }
      s.authUser = { uid: u.uid, email: em }; save(s); auth.currentUser = s.authUser;
      return Promise.resolve({ user: s.authUser });
    },
    signOut: function () { var s = load(); s.authUser = null; save(s); auth.currentUser = null; return Promise.resolve(); }
  };
  function snapOf(path, d, pending) { return { id: path.split('/').pop(), exists: !!d, data: function () { return deser(d); }, metadata: { hasPendingWrites: !!pending } }; }
  function notify(path, removed) {
    listeners.forEach(function (l) {
      if (path.indexOf(l.prefix) !== 0 || path.slice(l.prefix.length).indexOf('/') >= 0) return;
      var d = docsNow()[path];
      if (l.last) { if (removed) delete l.last[path]; else l.last[path] = JSON.stringify(d); }
      setTimeout(function () { l.cb({ docChanges: function () { return [{ type: removed ? 'removed' : 'modified', doc: snapOf(path, d, true) }]; } }); }, 0);
    });
  }
  function docRef(path) {
    return {
      _path: path,
      get: function () { if (!allowed(path)) return Promise.reject(denied()); if (hit('__FAKE_FAIL_READ__', path)) return Promise.reject(denied()); return Promise.resolve(snapOf(path, docsNow()[path])); },
      set: function (d, o) { return write({ k: o && o.merge ? 'update' : 'set', path: path, d: d }); },
      update: function (d) { if (NET.on && !docsNow()[path]) { var e = new Error('No document to update'); e.code = 'not-found'; return Promise.reject(e); } return write({ k: 'update', path: path, d: d }); },
      delete: function () { return write({ k: 'delete', path: path }); }
    };
  }
  function colRef(path) {
    var prefix = path + '/';
    return {
      onSnapshot: function (cb, err) {
        if (!allowed(path) || hit('__FAKE_FAIL_READ__', path)) { setTimeout(function () { err && err(denied()); }, 0); return function () { }; }
        var l = { prefix: prefix, cb: cb, last: {} }; listeners.push(l);
        setTimeout(function () {
          var docs = docsNow(), ch = Object.keys(docs).filter(function (p) { return p.indexOf(prefix) === 0 && p.slice(prefix.length).indexOf('/') < 0; })
            .map(function (p) { l.last[p] = JSON.stringify(docs[p]); return p; })
            .map(function (p) { return { type: 'added', doc: snapOf(p, docs[p]) }; });
          cb({ empty: !ch.length, metadata: { fromCache: !NET.on || !!window.__FAKE_CACHE_ONLY__ }, docChanges: function () { return ch; } });
        }, 0);
        return function () { listeners = listeners.filter(function (x) { return x !== l; }); };
      }
    };
  }
  /* 交易：記下讀到的版本，送出時若有人改過就整個重來（與 Firestore 的樂觀交易相同），避免兩人同時新增拿到同一個編號 */
  function runTransaction(fn, tries) {
    tries = tries || 0;
    var reads = {}, writes = [];
    var tx = {
      get: function (ref) { var path = ref._path; return ref.get().then(function (snap) { reads[path] = ((load().ver || {})[path]) || 0; return snap; }); },
      set: function (ref, d) { writes.push([ref, d]); return tx; }
    };
    return Promise.resolve(fn(tx)).then(function (r) {
      var ver = load().ver || {};
      var stale = Object.keys(reads).some(function (p) { return (ver[p] || 0) !== reads[p]; });
      if (stale) { if (tries > 5) { var e = new Error('aborted'); e.code = 'aborted'; throw e; } return runTransaction(fn, tries + 1); }
      writes.forEach(function (w) { w[0].set(w[1]); });
      return r;
    });
  }
  /* 批次寫入：一次讀寫 localStorage，匯入幾百筆也快 */
  function batch() {
    var ops = [];
    return {
      set: function (ref, d) { ops.push([ref._path, d]); },
      commit: function () {
        if (ops.some(function (o) { return !allowed(o[0]); })) return Promise.reject(denied());
        if (!NET.on || ops.some(function (o) { return hit('__FAKE_DENY__', o[0]); })) return Promise.all(ops.map(function (o) { return write({ k: 'set', path: o[0], d: o[1] }); }));
        var s = load(); s.ver = s.ver || {};
        ops.forEach(function (o) { s.docs[o[0]] = ser(o[1]); s.ver[o[0]] = (s.ver[o[0]] || 0) + 1; });
        save(s); window.__FAKE_WRITES__ = (window.__FAKE_WRITES__ || 0) + ops.length;
        ops.forEach(function (o) { notify(o[0]); });
        return Promise.resolve();
      }
    };
  }
  var db = { enablePersistence: function () { return Promise.resolve(); }, doc: docRef, collection: colRef, runTransaction: runTransaction, batch: batch };
  /* 同一個瀏覽器的其他分頁改了資料（例如另一個分頁登入 demo02）：對各個監聽重送有變動的文件，模擬雲端即時同步 */
  window.addEventListener('storage', function (e) { if (e.key === KEY && NET.on) diffAll(); });
  function diffAll() {
    var docs = load().docs;
    listeners.forEach(function (l) {
      var last = l.last || {}, now = {}, ch = [];
      Object.keys(docs).forEach(function (p) { if (p.indexOf(l.prefix) === 0 && p.slice(l.prefix.length).indexOf('/') < 0) now[p] = JSON.stringify(docs[p]); });
      Object.keys(now).forEach(function (p) { if (now[p] !== last[p]) ch.push({ type: last[p] ? 'modified' : 'added', doc: snapOf(p, docs[p], window.__FAKE_SAME_BROWSER__) }); });
      Object.keys(last).forEach(function (p) { if (!(p in now)) ch.push({ type: 'removed', doc: snapOf(p, null) }); });
      l.last = now;
      if (ch.length) l.cb({ docChanges: function () { return ch; } });
    });
  }
  var firestore = function () { return db; }; firestore.Blob = Blob; firestore.FieldValue = { delete: function () { return { __del: 1 }; } };
  window.__FAKE_FIREBASE__ = { initializeApp: function () { return {}; }, auth: function () { return auth; }, firestore: firestore };
  window.__FAKE_ADD_USER__ = function (em, pw) { var s = load(); if (!s.users[em]) s.users[em] = { uid: 'uid_' + em.split('@')[0], pw: pw }; save(s); };
  window.__FAKE_DUMP__ = function () { return load(); };
})();
