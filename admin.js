/* 管理员发布页：把新的知识库（kb.json / kb-data JSON）加密后直接提交到 GitHub，
   网站下次解锁时自动拉取最新版，无需重新构建部署。
   密码同访问密码；GitHub token 只存在于加密 payload 的 admin 配置里。 */
(function () {
  'use strict';

  var P = window.__SOLAX_PAYLOAD;
  var state = { pw: '', files: [], admin: null, base: null, version: '' };

  function $(id) { return document.getElementById(id); }
  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    var bin = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  function concat(a, b) {
    var out = new Uint8Array(a.length + b.length);
    out.set(a, 0); out.set(b, a.length);
    return out;
  }
  function setMsg(text, cls) {
    var el = $('adm-msg');
    el.textContent = text || '';
    el.className = 'adm-msg' + (cls ? ' ' + cls : '');
  }
  async function gunzip(bytes) {
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    var ab = await new Response(stream).arrayBuffer();
    return new TextDecoder('utf-8').decode(ab);
  }
  async function deriveKey(password, saltB64, iter, usage) {
    var enc = new TextEncoder();
    var baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: b64ToBytes(saltB64), iterations: iter, hash: 'SHA-256' },
      baseKey, { name: 'AES-GCM', length: 256 }, false, usage || ['decrypt', 'encrypt']
    );
  }
  async function decryptBlob(password, salt, iter, blobB64) {
    var key = await deriveKey(password, salt, iter, ['decrypt']);
    var raw = b64ToBytes(blobB64);
    var iv = raw.slice(0, 12);
    var tag = raw.slice(raw.length - 16);
    var body = raw.slice(12, raw.length - 16);
    var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 }, key, concat(body, tag));
    return gunzip(new Uint8Array(plain));
  }
  async function encryptText(password, saltB64, iter, text) {
    var key = await deriveKey(password, saltB64, iter, ['encrypt']);
    var gz = new Uint8Array(await new Response(
      new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('gzip'))
    ).arrayBuffer());
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 }, key, gz));
    return bytesToB64(concat(iv, enc));
  }

  async function unlock(pw) {
    state.pw = pw;
    var files = await decryptBlob(pw, P.salt, P.iter, P.blob); // 复用 payload 解密：v2 结构
    var arr = JSON.parse(files).files;
    var kbFile = arr.find(function (f) { return f.name === 'kb'; });
    var admFile = arr.find(function (f) { return f.name === 'admin'; });
    state.files = arr;
    if (admFile) state.admin = JSON.parse(admFile.text);
    if (kbFile) {
      var obj = JSON.parse(kbFile.text.replace(/^[\s\S]*?window\.SOLAX_KB\s*=\s*/, '').replace(/;\s*\}\)\(\);\s*$/, ''));
      state.base = obj;
    }
    // 优先用线上已发布的 KB 作为合并基底
    try {
      var r = await fetch('secure/kb.enc.json?ts=' + Date.now(), { cache: 'no-store' });
      if (r.ok) {
        var q = await r.json();
        if (q && q.blob) {
          var text = await decryptBlob(pw, q.salt, q.iter || 210000, q.blob);
          state.base = JSON.parse(text);
          state.version = q.built || '';
        }
      }
    } catch (e) { /* 忽略，用 payload 兜底 */ }
    if (!state.base) throw new Error('没有可用的知识库基底');
    showPanel();
  }

  function counts(obj) {
    var faq = (obj.faq || []).length;
    var art = (obj.articles || []).length;
    var g = obj.glossary ? Object.keys(obj.glossary).reduce(function (n, k) { return n + Object.keys(obj.glossary[k] || {}).length; }, 0) : 0;
    return faq + ' 条 FAQ · ' + art + ' 篇文章 · ' + g + ' 个术语';
  }

  function showPanel() {
    $('adm-panel').hidden = false;
    $('adm-base').textContent = counts(state.base);
    $('adm-admin').textContent = state.admin && state.admin.repo ? ('目标仓库：' + state.admin.repo + ' · 分支 ' + (state.admin.branch || 'main')) : '⚠ 没有 admin 配置（无法发布）';
  }

  function merge(payload) {
    var base = JSON.parse(JSON.stringify(state.base));
    var incoming = payload;
    if (incoming && incoming.SOLAX_KB) incoming = incoming.SOLAX_KB;
    var faq = incoming.faq || (incoming.FAQ || []);
    var glossary = incoming.glossary || {};
    var articles = incoming.articles || [];
    var added = { faq: 0, article: 0, glossary: 0 };
    if (faq.length) {
      var byId = {};
      base.faq = base.faq || [];
      base.faq.forEach(function (f) { byId[f.id] = f; });
      faq.forEach(function (f) {
        if (!f || !f.q_zh) return;
        var id = f.id || ('local-' + Math.random().toString(36).slice(2, 8));
        f.id = id;
        if (!byId[id]) added.faq++;
        byId[id] = f;
      });
      base.faq = Object.keys(byId).map(function (k) { return byId[k]; });
    }
    if (glossary && Object.keys(glossary).length) {
      base.glossary = base.glossary || {};
      Object.keys(glossary).forEach(function (lang) {
        base.glossary[lang] = base.glossary[lang] || {};
        Object.keys(glossary[lang] || {}).forEach(function (k) {
          if (!base.glossary[lang][k]) added.glossary++;
          base.glossary[lang][k] = glossary[lang][k];
        });
      });
    }
    if (articles.length && $('adm-replace-articles').checked) {
      base.articles = articles;
      added.article = articles.length;
    } else if (articles.length) {
      var ids = {};
      base.articles = base.articles || [];
      base.articles.forEach(function (a) { ids[a.id] = a; });
      articles.forEach(function (a) {
        if (!a || !a.title) return;
        var id = a.id || ('art-' + Math.random().toString(36).slice(2, 8));
        a.id = id;
        if (!ids[id]) added.article++;
        ids[id] = a;
      });
      base.articles = Object.keys(ids).map(function (k) { return ids[k]; });
    }
    base.meta = base.meta || {};
    base.meta.counts = base.meta.counts || {};
    base.meta.counts.faq = base.faq.length;
    base.meta.counts.articles = base.articles.length;
    base.meta.version = (base.meta.version || '1.0.0');
    base.meta.published = new Date().toISOString();
    return { obj: base, added: added };
  }

  async function publish(obj) {
    var adm = state.admin;
    if (!adm || !adm.token || !adm.repo) throw new Error('缺少 admin 配置');
    var path = 'secure/kb.enc.json';
    var api = 'https://api.github.com/repos/' + adm.repo + '/contents/' + path;
    var branch = adm.branch || 'main';
    var headers = {
      Authorization: 'Bearer ' + adm.token,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    };
    var sha = null;
    var getRes = await fetch(api + '?ref=' + encodeURIComponent(branch), { headers: headers, cache: 'no-store' });
    if (getRes.ok) {
      var info = await getRes.json();
      sha = info.sha;
      state.version = info.sha;
    }
    var text = JSON.stringify(obj);
    var iter = 210000;
    var saltB64 = P.salt;
    var blob = await encryptText(state.pw, saltB64, iter, text);
    var out = { v: 2, iter: iter, salt: saltB64, gz: 'gzip', blob: blob, built: new Date().toISOString() };
    var body = {
      message: 'kb: 在线发布知识库（' + obj.faq.length + ' FAQ / ' + obj.articles.length + ' 文章）',
      content: bytesToB64(new TextEncoder().encode(JSON.stringify(out, null, 0))),
      branch: branch
    };
    if (sha) body.sha = sha;
    var putRes = await fetch(api, { method: 'PUT', headers: headers, body: JSON.stringify(body) });
    if (!putRes.ok) {
      var err = await putRes.json().catch(function () { return {}; });
      throw new Error('GitHub 返回 ' + putRes.status + '：' + (err.message || '未知错误'));
    }
    return putRes.json();
  }

  function bind() {
    $('adm-go').addEventListener('click', async function () {
      var pw = ($('adm-pw').value || '').trim();
      if (!pw) return setMsg('请输入访问密码。', 'is-error');
      $('adm-go').disabled = true;
      setMsg('解密中…');
      try {
        await unlock(pw);
        setMsg('已解锁，可以选择了。', 'is-ok');
      } catch (e) {
        setMsg('密码不正确或载荷损坏：' + e.message, 'is-error');
        $('adm-go').disabled = false;
      }
    });
    $('adm-pw').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('adm-go').click(); });
    $('adm-publish').addEventListener('click', async function () {
      var file = $('adm-file').files[0];
      if (!file) return setMsg('请选择一个 JSON 文件。', 'is-error');
      var raw = await file.text();
      var payload;
      try { payload = JSON.parse(raw); } catch (e) { return setMsg('文件不是合法 JSON。', 'is-error'); }
      var merged = merge(payload);
      $('adm-preview').textContent = '合并后：' + counts(merged.obj) + '（新增 FAQ ' + merged.added.faq + ' · 文章 ' + merged.added.article + ' · 术语 ' + merged.added.glossary + '）';
      setMsg('正在提交到 GitHub…');
      $('adm-publish').disabled = true;
      try {
        var res = await publish(merged.obj);
        setMsg('✅ 已发布（commit ' + (res.commit && res.commit.sha ? res.commit.sha.slice(0, 7) : 'ok') + '）。网站下次解锁时自动加载最新知识库。', 'is-ok');
      } catch (e) {
        setMsg('发布失败：' + e.message, 'is-error');
      } finally {
        $('adm-publish').disabled = false;
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
