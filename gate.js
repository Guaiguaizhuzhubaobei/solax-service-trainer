/* =========================================================================
   gate.js · 密码门 + 解密引导
   页面本身是空壳；知识内容（data.js / kb-data.js）以 AES-256-GCM 密文存放，
   输入正确密码后在浏览器端解密并挂载。解密结果只存 sessionStorage（本标签页）。
   ========================================================================= */
(function () {
  'use strict';

  var P = window.__SOLAX_PAYLOAD;
  var KEY_PAYLOAD = 'solax.payload';
  var KEY_KB = 'solax.kb';
  var KEY_DATA = 'solax.data';
  var KEY_UNLOCKED = 'solax.unlocked';

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function boot(text) {
    var script = document.createElement('script');
    script.textContent = text;
    document.head.appendChild(script);
  }

  function installFiles(files) {
    var order = ['data', 'kb', 'ai', 'admin'];
    order.forEach(function (name) {
      var f = null;
      for (var i = 0; i < files.length; i++) if (files[i].name === name) f = files[i];
      if (!f) return;
      if (name === 'admin') {
        try {
          window.SOLAX_ADMIN = JSON.parse(f.text);
          sessionStorage.setItem('solax.admin', f.text);
        } catch (e) { /* 配置坏了就当没有 */ }
        return;
      }
      if (name === 'ai') {
        try {
          window.SOLAX_AI = JSON.parse(f.text);
          sessionStorage.setItem('solax.ai', f.text);
        } catch (e) { /* 配置坏了就当没有 */ }
        return;
      }
      boot(f.text);
    });
    if (window.SOLAX_DATA) sessionStorage.setItem(KEY_DATA, JSON.stringify(window.SOLAX_DATA));
    if (window.SOLAX_KB) sessionStorage.setItem(KEY_KB, JSON.stringify(window.SOLAX_KB));
  }

  /* 运行时拉取「已发布」的知识库：不需要重新构建网站，管理页发布后下一次解锁即生效。 */
  /* 运行时拉取「已发布」的知识库：不需要重新构建网站，管理页发布后下一次解锁即生效。
     密文缓存在 localStorage：第一次下载 ~459 KB，之后打开直接解密（<1 秒）。 */
  async function remoteKb(password) {
    async function decryptQ(q) {
      if (!q || !q.blob) return false;
      var key = await deriveKey(password, q.salt, q.iter || 210000, ['decrypt']);
      var raw = b64ToBytes(q.blob);
      var iv = raw.slice(0, 12);
      var tag = raw.slice(raw.length - 16);
      var body = raw.slice(12, raw.length - 16);
      var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 }, key, concat(body, tag));
      var text = await gunzip(new Uint8Array(plain));
      var obj = JSON.parse(text);
      if (!obj || !obj.faq) return false;
      window.SOLAX_KB = obj;
      try { sessionStorage.setItem(KEY_KB, text); } catch (e) { /* 大知识库可能超出配额，忽略 */ }
      return true;
    }

    var cached = null;
    try { var s = localStorage.getItem('solax.kbEnc.v1'); if (s) cached = JSON.parse(s); } catch (e) { cached = null; }
    if (cached) {
      try { if (await decryptQ(cached)) return true; } catch (e) { /* 密码变了或缓存损坏 → 重新下载 */ }
    }

    try {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 45000);
      var res = await fetch('secure/kb.enc.json?ts=' + Date.now(), { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) return false;
      var q = await res.json();
      var ok = await decryptQ(q);
      if (ok) {
        try { localStorage.setItem('solax.kbEnc.v1', JSON.stringify(q)); } catch (e) { /* 配额不足则每次下载 */ }
      }
      return ok;
    } catch (e) {
      return false;
    }
  }

  function mountApp() {
    var s = document.createElement('script');
    s.src = 'app.js';
    s.onload = function () { reveal(); };
    s.onerror = function () { showError('app.js 加载失败，请刷新重试。'); };
    document.body.appendChild(s);
  }

  function hideBoot() {
    var o = document.getElementById('boot-overlay');
    if (o && o.parentNode) o.parentNode.removeChild(o);
  }

  function reveal() {
    hideBoot();
    var gate = document.getElementById('gate');
    if (gate) gate.remove();
    document.documentElement.classList.remove('gate-locked');
    if (window.SOLAX_GATE_ON_UNLOCK) window.SOLAX_GATE_ON_UNLOCK();
  }

  function showError(msg) {
    var box = document.getElementById('gate-error');
    if (box) { box.textContent = msg; box.classList.add('is-visible'); }
  }

  async function deriveKey(password, saltB64, iter) {
    var enc = new TextEncoder();
    var baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: b64ToBytes(saltB64), iterations: iter, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
  }

  async function decryptAll(password) {
    var key = await deriveKey(password, P.salt, P.iter);
    var dec = new TextDecoder('utf-8');
    var files = [];
    for (var i = 0; i < P.files.length; i++) {
      var f = P.files[i];
      var raw = b64ToBytes(f.data);
      var iv = b64ToBytes(f.iv);
      var tag = raw.slice(raw.length - 16);
      var body = raw.slice(0, raw.length - 16);
      var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 }, key, concat(body, tag));
      files.push({ name: f.name, text: dec.decode(plain) });
    }
    return files;
  }

  function concat(a, b) {
    var out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }

  async function gunzip(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('浏览器不支持 DecompressionStream，请用最新版 Edge / Chrome');
    }
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    var ab = await new Response(stream).arrayBuffer();
    return new TextDecoder('utf-8').decode(ab);
  }

  /* v2：payload 是「gzip + AES-GCM」的单段 base64（体积小 4 倍）。
     v1：payload 是 {files:[...]} 明文结构，保留兼容。 */
  async function decryptAll(password) {
    var key = await deriveKey(password, P.salt, P.iter);
    if (typeof P === 'string' || (P && P.v === 2 && typeof P.blob === 'string')) {
      var b64 = typeof P === 'string' ? P : P.blob;
      var raw = b64ToBytes(b64);
      var iv = raw.slice(0, 12);
      var tag = raw.slice(raw.length - 16);
      var body = raw.slice(12, raw.length - 16);
      var plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv, tagLength: 128 }, key, concat(body, tag));
      var text = await gunzip(new Uint8Array(plainBuf));
      return JSON.parse(text).files;
    }
    var dec = new TextDecoder('utf-8');
    var files = [];
    for (var i = 0; i < P.files.length; i++) {
      var f = P.files[i];
      var raw = b64ToBytes(f.data);
      var iv = b64ToBytes(f.iv);
      var tag = raw.slice(raw.length - 16);
      var body = raw.slice(0, raw.length - 16);
      var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 }, key, concat(body, tag));
      files.push({ name: f.name, text: dec.decode(plain) });
    }
    return files;
  }

  function buildGate() {
    var gate = document.createElement('div');
    gate.id = 'gate';
    gate.innerHTML =
      '<div class="gate__panel">' +
      '<div class="gate__logo">⚡ SolaX Service Trainer</div>' +
      '<h1 class="gate__title">Zugang geschützt · 此站需要密码</h1>' +
      '<p class="gate__sub">输入访问密码后解锁训练内容（产品、德语训练、知识库、通话助手）。</p>' +
      '<div class="gate__row">' +
      '<input id="gate-pw" class="gate__input" type="password" autocomplete="current-password" placeholder="访问密码 / Passwort" lang="de" />' +
      '<button id="gate-go" class="btn btn--primary" type="button">进入</button>' +
      '</div>' +
      '<p id="gate-error" class="gate__error"></p>' +
      '<p class="gate__hint muted">密码由管理员提供。解锁后本标签页内免密；关闭浏览器的本标签页后需重新输入。</p>' +
      '</div>';
    document.body.appendChild(gate);
    document.documentElement.classList.add('gate-locked');

    var input = document.getElementById('gate-pw');
    var btn = document.getElementById('gate-go');
    var busy = false;

    async function attempt() {
      if (busy) return;
      var pw = (input.value || '').trim();
      if (!pw) { showError('请输入密码。'); return; }
      busy = true;
      btn.disabled = true;
      btn.textContent = '解锁中…';
      try {
        var files = await decryptAll(pw);
        sessionStorage.setItem(KEY_PAYLOAD, JSON.stringify(files));
        sessionStorage.setItem(KEY_UNLOCKED, '1');
        installFiles(files);
        btn.textContent = '正在下载知识库…（首次约 5–15 秒）';
        var kbOk = await remoteKb(pw);
        if (!kbOk) {
          showError('知识库加载失败（网络慢或 secure/kb.enc.json 缺失），请点「重试」或刷新页面。');
          btn.disabled = false;
          btn.textContent = '重试';
          busy = false;
          return;
        }
        mountApp();
      } catch (e) {
        showError('密码不正确，请重试。');
        btn.disabled = false;
        btn.textContent = '进入';
        busy = false;
        input.select();
      }
    }

    btn.addEventListener('click', attempt);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') attempt(); });
    input.focus();
  }

  function start() {
    hideBoot();
    if (!P) {
      document.body.insertAdjacentHTML('beforeend', '<p style="padding:40px;color:#f66">缺少安全载荷 secure/payload.js，请重新部署。</p>');
      return;
    }
    var cached = null;
    try { cached = sessionStorage.getItem(KEY_PAYLOAD); } catch (e) { cached = null; }
    if (cached) {
      try {
        var files = JSON.parse(cached);
        installFiles(files);
        var kbText = null;
        try { kbText = sessionStorage.getItem(KEY_KB); } catch (e) { kbText = null; }
        if (kbText) {
          try { window.SOLAX_KB = JSON.parse(kbText); } catch (e) { window.SOLAX_KB = null; }
        }
        if (!window.SOLAX_KB) { buildGate(); return; }
        mountApp();
        return;
      } catch (e) { /* 缓存坏了就走密码流程 */ }
    }
    buildGate();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
