/* SolaX Service Trainer · 在线通话助手
 * 纯静态、零依赖。数据来源（按优先级）：
 *   1) 同页注入的 window.SOLAX_KB
 *   2) 主站 gate 解锁后写入 sessionStorage 的 solax.kb（JSON 字符串）
 * 页面本身不做解密、不读密码、不发网络请求。
 */
(function () {
  'use strict';

  var STORE_KEY = 'solaxAssistant.calls.v1';
  var SESSION_KB_KEY = 'solax.kb';
  var MAX_CALLS = 50;
  var MAX_FAQ = 3;
  var MAX_ARTICLES = 5;
  var MAX_RESTARTS = 3;
  var SUGGEST_DELAY = 300;

  var STOPWORDS = {};
  ('der die das und oder nicht kein ist sind war hat haben mit für von auf bei im in ' +
    'den dem des ein eine einen zu sich auch als aus wenn dann aber wie was wir sie ich du es')
    .split(' ')
    .forEach(function (w) { STOPWORDS[w] = true; });

  var SpeechCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  var HAS_RECOGNITION = !!SpeechCtor;

  var state = {
    kb: null,
    calls: [],
    callsLoaded: false,
    liveId: null,
    viewId: null,
    speaker: 'customer',
    interim: '',
    recording: false,
    stopping: false,
    lastError: null,
    restartCount: 0,
    recognition: null,
    mediaStream: null,
    bound: false,
    suggestTimer: null,
    toastTimer: null
  };

  var el = {};

  /* ------------------------------------------------------------------ *
   * 基础工具
   * ------------------------------------------------------------------ */

  function $(id) {
    return document.getElementById(id);
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fmtDate(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fmtStamp(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fmtFileStamp(ts) {
    var d = new Date(ts);
    return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }

  function newCallId() {
    return 'call-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
  }

  /* ------------------------------------------------------------------ *
   * 文本归一化与知识库打分（对应 kb.match 规则）
   * ------------------------------------------------------------------ */

  function normalize(value) {
    return String(value === undefined || value === null ? '' : value)
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* 转写存储与展示用：只压空白，保留原文大小写（德语名词首字母必须大写）。 */
  function cleanTranscriptText(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/\s+/g, ' ')
      .trim();
  }

  function hasCjk(value) {
    return /[\u4e00-\u9fff]/.test(value);
  }

  function escapeRe(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function wordMatch(text, tag) {
    if (!tag) return false;
    var re = new RegExp('(?<![a-z0-9\\-])' + escapeRe(tag) + '(?![a-z0-9\\-])');
    return re.test(text);
  }

  function scoreTag(text, rawTag) {
    var tag = normalize(rawTag);
    if (!tag) return 0;

    if (hasCjk(tag)) {
      return text.indexOf(tag) !== -1 ? 2.0 : 0;
    }

    if (wordMatch(text, tag)) {
      return tag.indexOf(' ') !== -1 ? 2.0 : 1.0;
    }

    var words = tag.split(' ').filter(function (w) { return w.length > 1; });
    if (words.length >= 2) {
      var hits = 0;
      words.forEach(function (w) { if (wordMatch(text, w)) hits += 1; });
      if (hits >= Math.max(2, words.length - 1)) return 0.8;
    }
    return 0;
  }

  function scoreFaq(text, faq) {
    if (!faq || !faq.tags) return 0;
    var total = 0;
    ['de', 'zh'].forEach(function (key) {
      var list = faq.tags[key] || [];
      list.forEach(function (tag) { total += scoreTag(text, tag); });
    });
    return Math.round(total * 100) / 100;
  }

  function pickFaqs(text, faqs, limit) {
    var hits = [];
    (faqs || []).forEach(function (faq) {
      var score = scoreFaq(text, faq);
      if (score > 0) hits.push({ faq: faq, score: score });
    });
    hits.sort(function (a, b) { return b.score - a.score; });
    return hits.slice(0, limit);
  }

  function countOccurrences(haystack, needle, cap) {
    if (!needle) return 0;
    var count = 0;
    var from = 0;
    while (count < cap) {
      var at = haystack.indexOf(needle, from);
      if (at === -1) break;
      count += 1;
      from = at + needle.length;
    }
    return count;
  }

  function extractKeywords(text) {
    var lower = String(text === undefined || text === null ? '' : text).toLowerCase();
    var parts = lower.split(/[^\p{L}\p{N}]+/u);
    var seen = {};
    var out = [];
    for (var i = 0; i < parts.length; i += 1) {
      var word = parts[i];
      if (!word || word.length < 3) continue;
      if (STOPWORDS[word]) continue;
      if (/^\p{N}+$/u.test(word)) continue;
      if (seen[word]) continue;
      seen[word] = true;
      out.push(word);
    }
    return out;
  }

  function pickArticles(text, articles, limit, precomputedWords) {
    var words = precomputedWords || extractKeywords(text);
    if (!words.length) return [];
    var hits = [];
    (articles || []).forEach(function (article, index) {
      var title = String(article.title || '').toLowerCase();
      var body = String(article.text || '').toLowerCase();
      var score = 0;
      words.forEach(function (word) {
        score += countOccurrences(title, word, 2) * 3;
        score += countOccurrences(body, word, 2) * 1;
      });
      if (score > 0) hits.push({ article: article, score: score, index: index });
    });
    hits.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      var aDe = a.article.lang === 'de' ? 1 : 0;
      var bDe = b.article.lang === 'de' ? 1 : 0;
      if (aDe !== bDe) return bDe - aDe;
      return a.index - b.index;
    });
    return hits.slice(0, limit);
  }

  /* 生成高亮片段：只用 textContent 与 createElement，安全拼接。 */
  function appendSnippet(container, text, words) {
    var plain = String(text === undefined || text === null ? '' : text);
    var lower = plain.toLowerCase();
    var first = -1;

    words.forEach(function (word) {
      var at = lower.indexOf(word);
      if (at !== -1 && (first === -1 || at < first)) first = at;
    });
    if (first === -1) first = 0;

    var start = Math.max(0, first - 40);
    var end = Math.min(plain.length, first + 120);
    var slice = plain.slice(start, end);
    var sliceLower = slice.toLowerCase();

    var ranges = [];
    words.forEach(function (word) {
      if (!word) return;
      var from = 0;
      var taken = 0;
      while (taken < 2) {
        var at = sliceLower.indexOf(word, from);
        if (at === -1) break;
        ranges.push([at, at + word.length]);
        taken += 1;
        from = at + word.length;
      }
    });

    ranges.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    ranges.forEach(function (range) {
      var last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) {
        last[1] = Math.max(last[1], range[1]);
      } else {
        merged.push([range[0], range[1]]);
      }
    });

    if (start > 0) container.appendChild(document.createTextNode('…'));

    var cursor = 0;
    merged.forEach(function (range) {
      if (range[0] > cursor) {
        container.appendChild(document.createTextNode(slice.slice(cursor, range[0])));
      }
      var mark = document.createElement('mark');
      mark.textContent = slice.slice(range[0], range[1]);
      container.appendChild(mark);
      cursor = range[1];
    });
    if (cursor < slice.length) {
      container.appendChild(document.createTextNode(slice.slice(cursor)));
    }
    if (end < plain.length) container.appendChild(document.createTextNode('…'));
  }

  /* ------------------------------------------------------------------ *
   * 通话记录存储
   * ------------------------------------------------------------------ */

  function sanitizeCall(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var lines = [];
    if (Array.isArray(raw.lines)) {
      raw.lines.forEach(function (line) {
        if (!line || typeof line !== 'object') return;
        var text = typeof line.text === 'string' ? line.text : '';
        if (!text.trim()) return;
        lines.push({
          speaker: line.speaker === 'me' ? 'me' : 'customer',
          text: text,
          ts: Number(line.ts) || Date.now()
        });
      });
    }
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : newCallId(),
      startedAt: Number(raw.startedAt) || Date.now(),
      endedAt: raw.endedAt ? Number(raw.endedAt) : null,
      lines: lines
    };
  }

  function loadCalls() {
    var raw = null;
    try {
      raw = window.localStorage.getItem(STORE_KEY);
    } catch (err) {
      raw = null;
    }
    if (!raw) return;
    var parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      parsed = null;
    }
    if (!parsed || !Array.isArray(parsed.calls)) return;
    var calls = [];
    parsed.calls.forEach(function (rawCall) {
      var call = sanitizeCall(rawCall);
      if (call) calls.push(call);
    });
    state.calls = calls.slice(0, MAX_CALLS);
  }

  function saveCalls() {
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify({ version: 1, calls: state.calls }));
    } catch (err) {
      /* 隐私模式 / 存储满：忽略，页面仍可继续使用 */
    }
  }

  function trimCalls() {
    while (state.calls.length > MAX_CALLS) state.calls.pop();
  }

  function findCall(id) {
    for (var i = 0; i < state.calls.length; i += 1) {
      if (state.calls[i].id === id) return state.calls[i];
    }
    return null;
  }

  function viewedCall() {
    return state.viewId ? findCall(state.viewId) : null;
  }

  function isLive() {
    return !!(state.liveId && state.viewId === state.liveId);
  }

  function ensureLiveCall() {
    var existing = state.liveId ? findCall(state.liveId) : null;
    if (existing) {
      state.viewId = existing.id;
      return existing;
    }
    var call = {
      id: newCallId(),
      startedAt: Date.now(),
      endedAt: null,
      lines: []
    };
    state.calls.unshift(call);
    state.liveId = call.id;
    state.viewId = call.id;
    trimCalls();
    saveCalls();
    return call;
  }

  /* ------------------------------------------------------------------ *
   * 状态提示与按钮状态
   * ------------------------------------------------------------------ */

  function setStatus(message) {
    if (el.status) el.status.textContent = message;
  }

  function canRecognize() {
    return !!(state.kb && HAS_RECOGNITION);
  }

  function updateButtons() {
    if (!el.start) return;
    var call = viewedCall();
    var readOnly = !!call && !isLive();

    el.start.disabled = state.recording || !canRecognize();
    el.stop.disabled = !state.recording;
    el.clear.disabled = readOnly;
    el.manualInput.disabled = readOnly;
    el.manualSend.disabled = readOnly;
    el.exportTxt.disabled = !call || !call.lines.length;
    el.exportJson.disabled = !call || !call.lines.length;
    el.callDelete.disabled = !call;

    if (el.callSelectWrap) {
      el.callSelectWrap.classList.toggle('is-active', isLive());
    }
  }

  /* ------------------------------------------------------------------ *
   * 渲染：通话选择、转写、建议
   * ------------------------------------------------------------------ */

  function renderCallSelect() {
    if (!el.callSelect) return;
    clearNode(el.callSelect);

    if (!state.calls.length) {
      var placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '尚无通话记录';
      placeholder.disabled = true;
      placeholder.selected = true;
      el.callSelect.appendChild(placeholder);
    } else {
      state.calls.forEach(function (call) {
        var option = document.createElement('option');
        option.value = call.id;
        option.textContent = fmtDate(call.startedAt) + ' · ' + call.lines.length + ' 条' +
          (call.id === state.liveId ? ' · 当前' : '');
        el.callSelect.appendChild(option);
      });
      if (state.viewId) el.callSelect.value = state.viewId;
    }
  }

  function buildLine(line, readOnly) {
    var row = make('div', 'transcript-line ' +
      (line.speaker === 'me' ? 'transcript-line--me' : 'transcript-line--customer'));
    row.appendChild(make('span', 'line-badge', line.speaker === 'me' ? '我' : '客户'));
    row.appendChild(make('span', 'line-time', fmtTime(line.ts)));
    row.appendChild(make('span', 'line-text', line.text));

    if (!readOnly) {
      var del = make('button', 'line-del', '×');
      del.type = 'button';
      del.setAttribute('aria-label', '删除这条转写记录');
      del.addEventListener('click', function () { deleteLine(line); });
      row.appendChild(del);
    }
    return row;
  }

  function renderTranscript() {
    if (!el.transcript) return;

    var existing = el.transcript.querySelectorAll('.transcript-line');
    Array.prototype.slice.call(existing).forEach(function (node) {
      if (node.parentNode) node.parentNode.removeChild(node);
    });

    var call = viewedCall();
    var readOnly = !!call && !isLive();
    var hasLines = !!(call && call.lines.length);

    if (hasLines) {
      call.lines.forEach(function (line) {
        el.transcript.insertBefore(buildLine(line, readOnly), el.transcriptEmpty);
      });
    }

    if (state.interim) {
      var interimRow = make('div', 'transcript-line transcript-line--interim');
      interimRow.appendChild(make('span', 'line-badge', '识别中'));
      interimRow.appendChild(make('span', 'line-text', state.interim));
      el.transcript.insertBefore(interimRow, el.transcriptEmpty);
    }

    el.transcriptEmpty.hidden = hasLines || !!state.interim;
  }

  function emptyHint(text) {
    return make('p', 'empty-hint', text);
  }

  function buildFaqCard(hit, index) {
    var faq = hit.faq;
    var card = make('article', 'faq-card');

    var head = make('div', 'faq-card__head');
    head.appendChild(make('span', 'faq-card__score',
      '#' + (index + 1) + ' · ' + (Math.round(hit.score * 100) / 100)));
    head.appendChild(make('span', 'faq-card__id', faq.id || ''));
    card.appendChild(head);

    card.appendChild(make('h3', 'faq-card__q', faq.q_zh || faq.id || ''));

    var tags = (faq.tags && faq.tags.de ? faq.tags.de : [])
      .concat(faq.tags && faq.tags.zh ? faq.tags.zh : [])
      .slice(0, 6);
    var tagWrap = make('div', 'faq-card__tags');
    tags.forEach(function (tag) { tagWrap.appendChild(make('span', 'faq-tag', tag)); });
    card.appendChild(tagWrap);

    var zhWrap = make('div', 'faq-card__zh');
    zhWrap.appendChild(make('span', 'faq-card__zh-label', '【中文方案】'));
    zhWrap.appendChild(make('p', 'faq-card__zh-text', faq.a_zh || ''));
    zhWrap.hidden = true;

    var zhToggle = make('button', 'copy-btn', '展开中文方案');
    zhToggle.type = 'button';
    zhToggle.setAttribute('aria-expanded', 'false');
    zhToggle.addEventListener('click', function () {
      var willOpen = zhWrap.hidden;
      zhWrap.hidden = !willOpen;
      zhWrap.classList.toggle('is-open', willOpen);
      zhToggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      zhToggle.textContent = willOpen ? '收起中文方案' : '展开中文方案';
    });
    card.appendChild(zhToggle);
    card.appendChild(zhWrap);

    var deLabel = make('span', 'faq-de-label', '【Deutsch】');
    card.appendChild(deLabel);
    card.appendChild(make('pre', 'faq-card__de', faq.a_de || ''));

    var copyBtn = make('button', 'copy-btn', '复制德语文案');
    copyBtn.type = 'button';
    copyBtn.setAttribute('aria-label', '复制这条 FAQ 的德语回答');
    copyBtn.addEventListener('click', function () {
      copyText(faq.a_de || '');
    });
    card.appendChild(copyBtn);

    return card;
  }

  function renderFaqs(hits) {
    clearNode(el.suggestFaq);
    if (!hits.length) {
      el.suggestFaq.appendChild(emptyHint('未匹配到知识库条目 —— 可手动输入关键词'));
      return;
    }
    hits.forEach(function (hit, index) {
      el.suggestFaq.appendChild(buildFaqCard(hit, index));
    });
  }

  function buildArticleItem(hit, words) {
    var article = hit.article;
    var item = make('article', 'article-item');

    var meta = make('div', 'article-item__meta');
    var lang = article.lang === 'de' ? 'de' : 'en';
    meta.appendChild(make('span', 'lang-badge lang-badge--' + lang, lang === 'de' ? 'DE' : 'EN'));
    if (article.kind) meta.appendChild(make('span', 'article-item__kind', article.kind));
    item.appendChild(meta);

    item.appendChild(make('h4', 'article-item__title', article.title || article.id || ''));

    var snippet = make('p', 'article-item__snippet');
    appendSnippet(snippet, article.text || '', words);
    item.appendChild(snippet);

    if (article.url) {
      var link = document.createElement('a');
      link.className = 'article-item__link';
      link.href = article.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = '打开官方文章 ↗';
      link.setAttribute('aria-label', '在新标签页打开官方文章：' + (article.title || ''));
      item.appendChild(link);
    }

    return item;
  }

  function renderArticles(hits, words) {
    clearNode(el.suggestArticles);
    if (!hits.length) {
      el.suggestArticles.appendChild(emptyHint('未检索到相关官方文章'));
      return;
    }
    hits.forEach(function (hit) {
      el.suggestArticles.appendChild(buildArticleItem(hit, words));
    });
  }

  function updateSuggestions() {
    if (!el.suggestFaq || !el.suggestArticles) return;

    if (!state.kb) {
      el.suggestMeta.textContent = '无知识库数据';
      clearNode(el.suggestFaq);
      el.suggestFaq.appendChild(emptyHint('无知识库数据 —— 请先从主站输入密码进入'));
      clearNode(el.suggestArticles);
      el.suggestArticles.appendChild(emptyHint('无知识库数据'));
      return;
    }

    var call = viewedCall();
    var lines = call ? call.lines.slice(-3) : [];
    var rawText = lines.map(function (line) { return line.text; }).join(' ');

    /* 注意：scoreTag 的拉丁分支对 text 做大小写敏感匹配（tag 已 normalize 成小写），
     * 因此传给 pickFaqs / extractKeywords 的文本必须先 normalize()。
     * 展示与存储仍使用 line.text 的原文大小写，不要写归一化文本。 */
    var text = normalize(rawText);

    if (!text) {
      el.suggestMeta.textContent = '等待转写…';
      clearNode(el.suggestFaq);
      el.suggestFaq.appendChild(emptyHint('开始说话或手动输入后，这里会显示匹配条目'));
      clearNode(el.suggestArticles);
      el.suggestArticles.appendChild(emptyHint('开始说话或手动输入后，这里会显示相关官方文章'));
      return;
    }

    var faqs = pickFaqs(text, state.kb.faq, MAX_FAQ);
    var words = extractKeywords(text);
    var articles = pickArticles(text, state.kb.articles, MAX_ARTICLES, words);

    el.suggestMeta.textContent = '最近 ' + lines.length + ' 轮转写 · 关键词 ' + words.length +
      ' 个 · FAQ ' + faqs.length + ' 条 · 文章 ' + articles.length + ' 篇';

    renderFaqs(faqs);
    renderArticles(articles, words);
  }

  function scheduleSuggestions(delay) {
    window.clearTimeout(state.suggestTimer);
    state.suggestTimer = window.setTimeout(updateSuggestions, delay === undefined ? SUGGEST_DELAY : delay);
  }

  function renderAll() {
    renderCallSelect();
    renderTranscript();
    updateButtons();
  }

  /* ------------------------------------------------------------------ *
   * 转写操作
   * ------------------------------------------------------------------ */

  function addLine(text) {
    var clean = cleanTranscriptText(text);
    if (!clean) return;
    var call = ensureLiveCall();
    call.lines.push({ speaker: state.speaker, text: clean, ts: Date.now() });
    saveCalls();
    renderAll();
    scheduleSuggestions();
  }

  function deleteLine(line) {
    var call = viewedCall();
    if (!call || !isLive()) return;
    var index = call.lines.indexOf(line);
    if (index === -1) return;
    call.lines.splice(index, 1);
    if (!call.lines.length) call.endedAt = null;
    saveCalls();
    renderAll();
    scheduleSuggestions();
  }

  function clearLive() {
    var call = viewedCall();
    if (!call || !isLive()) return;
    if (!call.lines.length) {
      toast('当前通话没有内容');
      return;
    }
    call.lines = [];
    call.endedAt = null;
    state.interim = '';
    saveCalls();
    renderAll();
    scheduleSuggestions();
    toast('已清空当前通话');
  }

  function deleteViewedCall() {
    var call = viewedCall();
    if (!call) return;
    if (state.recording) stopAsr();

    if (call.id === state.liveId) {
      state.liveId = null;
    }
    state.calls = state.calls.filter(function (item) { return item.id !== call.id; });
    state.viewId = state.liveId || (state.calls[0] ? state.calls[0].id : null);
    saveCalls();
    renderAll();
    scheduleSuggestions();
    toast('已删除该通话');
  }

  /* ------------------------------------------------------------------ *
   * 导出
   * ------------------------------------------------------------------ */

  function buildTxt(call) {
    var out = ['SOLAX 通话记录 ' + fmtStamp(call.startedAt)];
    call.lines.forEach(function (line) {
      out.push('[' + fmtTime(line.ts) + '] ' + (line.speaker === 'me' ? '我' : '客户') + ': ' + line.text);
    });
    return out.join('\n') + '\n';
  }

  function exportCall(kind) {
    var call = viewedCall();
    if (!call || !call.lines.length) {
      toast('当前通话没有内容可导出');
      return;
    }
    var content = kind === 'json' ? JSON.stringify(call, null, 2) : buildTxt(call);
    var mime = kind === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8';
    var name = 'solax-call-' + fmtFileStamp(call.startedAt) + '.' + kind;

    try {
      var blob = new Blob([content], { type: mime });
      var url = window.URL.createObjectURL(blob);
      var link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(function () {
        try { window.URL.revokeObjectURL(url); } catch (err) { /* 忽略 */ }
      }, 1500);
      toast('已导出 ' + name);
    } catch (err) {
      toast('导出失败：' + (err && err.name ? err.name : '未知错误'));
    }
  }

  /* ------------------------------------------------------------------ *
   * 复制与页内提示
   * ------------------------------------------------------------------ */

  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (err) {
      ok = false;
    }
    document.body.removeChild(area);
    toast(ok ? '已复制到剪贴板' : '复制失败：请手动选中文本复制');
  }

  function copyText(value) {
    var text = String(value === undefined || value === null ? '' : value);
    if (!text) {
      toast('没有可复制的内容');
      return;
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(function () {
        toast('已复制到剪贴板');
      }, function () {
        fallbackCopy(text);
      });
      return;
    }
    fallbackCopy(text);
  }

  function toast(message) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.classList.add('is-visible');
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      el.toast.classList.remove('is-visible');
    }, 2200);
  }

  /* ------------------------------------------------------------------ *
   * 语音识别
   * ------------------------------------------------------------------ */

  function releaseStream() {
    if (state.mediaStream) {
      try {
        state.mediaStream.getTracks().forEach(function (track) { track.stop(); });
      } catch (err) {
        /* 忽略 */
      }
      state.mediaStream = null;
    }
  }

  function readableError(code) {
    var map = {
      'not-allowed': '麦克风权限被拒',
      'service-not-allowed': '语音识别服务不可用',
      'no-speech': '未检测到语音',
      'audio-capture': '未找到麦克风设备',
      network: '语音识别网络错误',
      aborted: '识别被中断',
      'language-not-supported': '不支持德语识别（de-DE）'
    };
    return map[code] || ('错误：' + code);
  }

  function handleResult(event) {
    var interim = '';
    var finals = [];
    for (var i = event.resultIndex; i < event.results.length; i += 1) {
      var result = event.results[i];
      var text = result[0] ? result[0].transcript : '';
      if (result.isFinal) {
        if (text && text.trim()) finals.push(text.trim());
      } else {
        interim += text;
      }
    }
    finals.forEach(function (piece) { addLine(piece); });
    state.interim = interim.trim();
    renderTranscript();

    if (state.lastError === 'no-speech' && state.interim) state.lastError = null;
  }

  function handleAsrError(event) {
    state.lastError = event.error || 'unknown';
    if (state.lastError === 'no-speech') {
      setStatus('未检测到语音，正在重试…');
    } else if (state.lastError === 'not-allowed') {
      setStatus('麦克风权限被拒，请在地址栏允许麦克风');
    } else if (state.lastError === 'audio-capture') {
      setStatus('未找到麦克风设备，请检查设备后重试，或使用下方手动输入');
    } else if (state.lastError === 'network') {
      setStatus('语音识别网络错误，请检查网络后重试');
    } else {
      setStatus('语音识别出错：' + readableError(state.lastError));
    }
  }

  function restartRecognition() {
    try {
      var rec = new SpeechCtor();
      rec.lang = 'de-DE';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = handleResult;
      rec.onerror = handleAsrError;
      rec.onend = handleAsrEnd;
      state.recognition = rec;
      rec.start();
      setStatus('未检测到语音，正在重试（' + state.restartCount + '/' + MAX_RESTARTS + '）…');
    } catch (err) {
      finalizeRecognition();
    }
  }

  function finalizeRecognition() {
    state.recording = false;
    state.recognition = null;
    releaseStream();
    state.interim = '';
    var call = viewedCall();
    if (call && isLive() && call.lines.length) call.endedAt = Date.now();
    saveCalls();
    renderAll();
  }

  function handleAsrEnd() {
    if (state.stopping) {
      state.stopping = false;
      return;
    }
    if (!state.recording) return;
    if (state.lastError === 'no-speech' && state.restartCount < MAX_RESTARTS) {
      state.restartCount += 1;
      restartRecognition();
      return;
    }
    var lastError = state.lastError;
    finalizeRecognition();
    if (lastError === 'not-allowed') {
      setStatus('麦克风权限被拒，请在地址栏允许麦克风');
    } else if (lastError && lastError !== 'no-speech') {
      setStatus('语音识别已停止：' + readableError(lastError) + '。可改用下方手动输入。');
    } else {
      setStatus('语音识别已停止。可点「开始」继续，或手动输入。');
    }
  }

  function startAsr() {
    if (!state.kb) {
      setStatus('无知识库数据：语音识别不可用，请使用下方手动输入');
      return;
    }
    if (!HAS_RECOGNITION) {
      setStatus('当前浏览器不支持语音识别，请用 Edge/Chrome，或使用下方手动输入');
      return;
    }
    if (state.recording) return;

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setStatus('此环境不支持麦克风采集，请使用下方手动输入');
      return;
    }

    ensureLiveCall();
    renderAll();
    setStatus('正在请求麦克风权限…');
    el.start.disabled = true;

    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      state.mediaStream = stream;
      beginRecognition();
    }, function (err) {
      state.recording = false;
      releaseStream();
      updateButtons();
      if (err && err.name === 'NotAllowedError') {
        setStatus('麦克风权限被拒，请在地址栏允许麦克风');
      } else if (err && err.name === 'NotFoundError') {
        setStatus('未找到麦克风设备，请检查设备后重试，或使用下方手动输入');
      } else {
        setStatus('无法获取麦克风：' + (err && err.name ? err.name : '未知错误') + '，请使用下方手动输入');
      }
    });
  }

  function beginRecognition() {
    var rec = null;
    try {
      rec = new SpeechCtor();
    } catch (err) {
      rec = null;
    }
    if (!rec) {
      releaseStream();
      setStatus('语音识别初始化失败，请使用下方手动输入');
      updateButtons();
      return;
    }

    rec.lang = 'de-DE';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = handleResult;
    rec.onerror = handleAsrError;
    rec.onend = handleAsrEnd;

    state.recognition = rec;
    state.recording = true;
    state.restartCount = 0;
    state.lastError = null;
    state.stopping = false;

    try {
      rec.start();
      setStatus('正在聆听（de-DE）… 说完一段会自动落成一条记录。');
    } catch (err) {
      state.recording = false;
      state.recognition = null;
      releaseStream();
      setStatus('启动语音识别失败：' + (err && err.name ? err.name : '未知错误') + '，请使用下方手动输入');
    }
    updateButtons();
  }

  function stopAsr() {
    if (!state.recording) return;
    state.stopping = true;
    state.recording = false;

    var rec = state.recognition;
    state.recognition = null;
    if (rec) {
      try { rec.stop(); } catch (err) { /* 忽略 */ }
    }
    releaseStream();
    state.interim = '';

    var call = viewedCall();
    if (call && isLive() && call.lines.length) call.endedAt = Date.now();
    saveCalls();
    renderAll();
    setStatus('已停止。可点「开始」继续，或手动输入。');
  }

  /* ------------------------------------------------------------------ *
   * 数据解析与挂载
   * ------------------------------------------------------------------ */

  function isValidKb(value) {
    return !!(value && typeof value === 'object' &&
      Array.isArray(value.faq) && Array.isArray(value.articles));
  }

  function resolveKb() {
    if (isValidKb(window.SOLAX_KB)) {
      state.kb = window.SOLAX_KB;
      return true;
    }

    var raw = null;
    try {
      raw = window.sessionStorage.getItem(SESSION_KB_KEY);
    } catch (err) {
      raw = null;
    }

    if (raw) {
      var parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        parsed = null;
      }
      if (isValidKb(parsed)) {
        window.SOLAX_KB = parsed;
        state.kb = parsed;
        return true;
      }
    }

    state.kb = null;
    return false;
  }

  function cacheElements() {
    el.app = $('assistant-app');
    el.noData = $('no-data');
    el.toast = $('toast');
    el.start = $('asr-start');
    el.stop = $('asr-stop');
    el.clear = $('clear-btn');
    el.exportTxt = $('export-txt');
    el.exportJson = $('export-json');
    el.status = $('asr-status');
    el.transcript = $('transcript');
    el.transcriptEmpty = $('transcript-empty');
    el.manualForm = $('manual-form');
    el.manualInput = $('manual-input');
    el.manualSend = $('manual-send');
    el.suggestFaq = $('suggest-faq');
    el.suggestArticles = $('suggest-articles');
    el.suggestMeta = $('suggest-meta');
    el.callSelect = $('call-select');
    el.callSelectWrap = el.callSelect ? el.callSelect.parentNode : null;
    el.callDelete = $('call-delete');
  }

  function bindEvents() {
    if (state.bound) return;
    state.bound = true;

    el.start.addEventListener('click', startAsr);
    el.stop.addEventListener('click', stopAsr);
    el.clear.addEventListener('click', clearLive);
    el.exportTxt.addEventListener('click', function () { exportCall('txt'); });
    el.exportJson.addEventListener('click', function () { exportCall('json'); });
    el.callDelete.addEventListener('click', deleteViewedCall);

    Array.prototype.slice.call(document.querySelectorAll('input[name="speaker"]'))
      .forEach(function (radio) {
        radio.addEventListener('change', function () {
          if (radio.checked) state.speaker = radio.value;
        });
      });

    el.manualForm.addEventListener('submit', function (event) {
      event.preventDefault();
      addLine(el.manualInput.value);
      el.manualInput.value = '';
      el.manualInput.focus();
    });

    el.callSelect.addEventListener('change', function () {
      state.viewId = el.callSelect.value || null;
      state.interim = '';
      renderAll();
      if (state.viewId && !isLive() && viewedCall()) {
        setStatus('正在查看历史通话（只读）。点「开始」或手动输入会新建当前通话。');
      } else if (isLive()) {
        setStatus('已切回当前通话。');
      }
      scheduleSuggestions(0);
    });
  }

  function mount() {
    if (!document.getElementById('assistant-app')) return;

    cacheElements();
    if (!el.app || !el.transcript) return;

    bindEvents();

    if (!state.callsLoaded) {
      loadCalls();
      state.callsLoaded = true;
      if (state.calls.length) state.viewId = state.calls[0].id;
    }

    var hasKb = resolveKb();

    el.noData.hidden = hasKb;
    renderAll();
    scheduleSuggestions(0);

    if (!hasKb) {
      setStatus('无知识库数据：语音识别已禁用，手动输入仍可用（建议区为空）。');
      return;
    }

    if (!state.recording) {
      if (!HAS_RECOGNITION) {
        setStatus('当前浏览器不支持语音识别，请用 Edge/Chrome，或使用下方手动输入。');
      } else {
        setStatus('就绪：点「开始」进行实时转写，或直接在下方手动输入。');
      }
    }
  }

  window.SOLAX_ASSISTANT = {
    mount: mount,
    _internals: {
      normalize: normalize,
      scoreTag: scoreTag,
      scoreFaq: scoreFaq,
      pickFaqs: pickFaqs,
      extractKeywords: extractKeywords,
      pickArticles: pickArticles,
      buildTxt: buildTxt
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
}());
