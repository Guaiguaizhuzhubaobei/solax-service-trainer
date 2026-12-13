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

  /* 知识库未命中时用 AI 兜底：DeepSeek 流式，目标 2 秒内给中德双语。 */
  var AI_ON = true;
  var AI_ENDPOINT = 'https://api.deepseek.com/chat/completions';
  var AI_MODEL = 'deepseek-chat';
  var AI_HIT_THRESHOLD = 2.0;   /* FAQ 最高分低于该值视为知识库未命中 */
  var AI_TIMEOUT_MS = 6000;
  var AI_MAX_TOKENS = 260;
  var AI_CACHE_MAX = 60;
  var AI_CACHE_KEY = 'solaxAiCache.v1';
  var AI_MEMORY_KEY = 'solaxAiMemory.v1';   /* 长期记忆：问过的 AI 问答 */
  var AI_MEMORY_MAX = 150;
  var AI_DEBOUNCE_MS = 700;                  /* 同一句话停顿后才问，避免逐句重记 */
  var TR_CACHE_KEY = 'solaxTrCache.v1';
  var TR_MAX = 200;
  var TR_GLOSSARY = [
    ['Wechselrichter', '逆变器'], ['Batteriespeicher', '电池储能'], ['Batterie', '电池'],
    ['Netz', '电网'], ['Einspeisung', '并网馈电'], ['Fehlercode', '故障码'],
    ['Wechselstrom', '交流电'], ['Gleichstrom', '直流电'], ['String', '组串'],
    ['Leistung', '功率'], ['Spannung', '电压'], ['Sicherung', '保险丝'],
    ['Zähler', '电表'], ['Anlage', '电站'], ['Monitoring', '监控'],
    ['Dongle', '数据棒'], ['Wärmepumpe', '热泵'], ['Ladegerät', '充电桩']
  ];
  var LOCAL_ORIGIN = 'http://127.0.0.1:8787';

  /* ---- v4.7 德语转写后处理（把 ASR 常见错误规范成可读/可匹配的形式） ---- */
  var DF_ERROR_CODES = [
    [/fehler\s+([a-z]?)\s*(?:code\s*)?([0-9]{1,2})\b/g, function (m, p, n) { return 'Fehler ' + (p ? p.toUpperCase() : 'F') + (p ? n : n); }],
    [/\bf\s+(?:siebzehn|17)\b/g, 'F17'],
    [/\bf\s+(?:dreizehn|13)\b/g, 'F13'],
    [/\bf\s+(?:vierzehn|14)\b/g, 'F14'],
    [/\bf\s+(?:acht|08|8)\b/g, 'F08'],
    [/\bf\s+(?:neunundzwanzig|29)\b/g, 'F29'],
    [/\bf\s+(?:sechsundfünfzig|sechsundfuenfzig|56)\b/g, 'F56'],
    [/\bf\s+(?:zweiundvierzig|42)\b/g, 'F42'],
    [/\bie\s+(?:drei|03|3)\b/g, 'IE03'],
    [/\b(t\d{2})\b/gi, function (m, x) { return x.toUpperCase(); }]
  ];
  var DF_ABBR = [
    [/\ba\s?c\s+schalter\b/gi, 'AC-Schalter'],
    [/\bden\s+a\s?c\s?schalter\b/gi, 'den AC-Schalter'],
    [/\bs\s?o\s?c\b/gi, 'SOC'], [/\bb\s?m\s?s\b/gi, 'BMS'], [/\be\s?p\s?s\b/gi, 'EPS'],
    [/\bm\s?p\s?p\s?t\b/gi, 'MPPT'], [/\bp\s?v\b/gi, 'PV'], [/\bw\s?l\s?a\s?n\b/gi, 'WLAN'],
    [/\br\s?s\s?4\s?8\s?5\b/gi, 'RS485'], [/\bu\s?p\s?s\b/gi, 'UPS'], [/\ba\s?f\s?c\s?i\b/gi, 'AFCI'],
    [/\bs\s?n\b/g, 'SN']
  ];
  var DF_COMPOUND = [
    [/\bwechsel\s+richter\b/gi, 'Wechselrichter'],
    [/\bbatterie\s+ladung\b/gi, 'Batterieladung'],
    [/\bbatterie\s+speicher\b/gi, 'Batteriespeicher'],
    [/\bfehler\s+code\b/gi, 'Fehlercode'],
    [/\bnetz\s+anschluss\b/gi, 'Netzanschluss'],
    [/\beinspeise\s+leistung\b/gi, 'Einspeiseleistung'],
    [/\bgenehmigung\s+anfrage\b/gi, 'Genehmigungsanfrage']
  ];
  function dfLev(a, b) {
    if (a === b) return 0;
    var n = a.length, m = b.length;
    if (!n) return m;
    if (!m) return n;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= m; j++) prev[j] = j;
    for (i = 1; i <= n; i++) {
      cur[0] = i;
      for (j = 1; j <= m; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
      }
      var t = prev; prev = cur; cur = t;
    }
    return prev[m];
  }
  var DF_TERMS = null;
  function dfTerms() {
    if (DF_TERMS) return DF_TERMS;
    DF_TERMS = TR_GLOSSARY.map(function (p) { return p[0]; });
    return DF_TERMS;
  }
  function domainFix(value) {
    var text = String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim();
    if (!text) return text;
    DF_ERROR_CODES.forEach(function (r) { text = text.replace(r[0], r[1]); });
    DF_ABBR.forEach(function (r) { text = text.replace(r[0], r[1]); });
    DF_COMPOUND.forEach(function (r) { text = text.replace(r[0], r[1]); });
    var terms = dfTerms();
    text = text.split(' ').map(function (tok) {
      if (tok.length < 5 || !/^[A-Za-zÄÖÜäöüß]+$/.test(tok)) return tok;
      var best = null, bestD = 99;
      for (var i = 0; i < terms.length; i++) {
        var d = dfLev(tok.toLowerCase(), terms[i].toLowerCase());
        if (d < bestD) { bestD = d; best = terms[i]; }
      }
      var limit = tok.length >= 9 ? 2 : 1;
      if (best && bestD <= limit && Math.abs(best.length - tok.length) <= 3) return best;
      return tok;
    }).join(' ');
    return text;
  }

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
    ai: { cfg: null, cache: null, ctrl: null, seq: 0, memory: null, timer: 0, lastQ: '', hist: null },
    transcriptPinned: true,
    translateOn: true,
    trCache: null,
    autoListen: false,
    localService: false,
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

  /* 德语变音折叠：ASR 常输出 ae/oe/ue/ss 形式，知识库标签是 ä/ö/ü/ß。
   * 两边都折叠后，"laeuft" 与 "läuft"、"heiss" 与 "heiß" 才能匹配。 */
  function foldUmlauts(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  }

  function foldText(value) {
    return foldUmlauts(String(value === undefined || value === null ? '' : value).toLowerCase());
  }

  function normalize(value) {
    return foldText(value)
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

  /* 口语同义补充：知识库标签覆盖不到的常见说法（按词命中，权重低于正式标签）。
   * 只在同义上补分，不改变原有标签打分规则。 */
  var FAQ_SYNONYMS = {
    grid_fault: [['netzausfall', 1.0], ['kein netz', 1.0], ['speist nicht', 0.9], ['einspeisung', 0.6], ['stromnetz', 0.8]],
    no_output: [['erzeugt', 0.8], ['keinen strom', 1.0], ['keine strom', 1.0], ['keine spannung', 0.9], ['ausgang', 0.7]],
    low_yield: [['weniger strom', 0.9], ['geringer', 0.9], ['schwache leistung', 1.0], ['minderertrag', 1.0]],
    overtemp: [['heiss', 1.0], ['heiß', 1.0], ['warm', 0.8], ['abschalten', 0.7], ['temperatur', 0.9], ['kuehlung', 0.8]],
    fan_fault: [['geraeusch', 1.0], ['geräusch', 1.0], ['laut', 0.8], ['luefter', 1.0], ['kuehler', 0.8], ['dreht nicht', 0.9]],
    battery_not_charging: [['laedt nicht', 1.2], ['lädt nicht', 1.2], ['nicht geladen', 1.0], ['soc', 0.6], ['speicher', 0.7]],
    battery_discharge: [['entlaedt', 1.4], ['entlädt', 1.4], ['entlaedt nicht', 1.2], ['entlädt nicht', 1.2], ['kein strom bei', 0.9], ['notstrom', 0.8], ['entladen', 1.0]],
    comm_offline: [['keine verbindung', 1.0], ['nicht verbunden', 1.0], ['datenlogger', 1.0], ['router', 0.7], ['grau', 0.6]],
    monitoring: [['aktualisiert nicht', 1.2], ['keine daten', 1.0], ['portal', 0.8], ['app', 0.6]],
    error_code: [['fehlercode', 1.0], ['alarm', 0.9], ['warnung', 0.9], ['blinkt', 0.8], ['display zeigt', 0.8]],
    firmware: [['update', 0.9], ['aktualisieren', 0.8], ['software', 0.6], ['version', 0.8]],
    install_commission: [['inbetriebnahme', 1.0], ['ct klemme', 1.0], ['zaehler', 0.7], ['verdrahtung', 1.0], ['einrichten', 0.7]],
    derating: [['abgeregelt', 1.2], ['gedrosselt', 1.2], ['verliere leistung', 0.9], ['begrenzung', 0.8]],
    warranty_rma: [['garantie', 1.0], ['austausch', 0.9], ['reparatur', 0.9], ['reklamation', 1.0], ['seriennummer', 0.8]],
    spare_parts: [['ersatzteil', 1.0], ['kaufen', 0.6], ['lieferzeit', 0.8], ['preis', 0.7]],
    eps_backup: [['stromausfall', 1.0], ['notstrom', 1.0], ['ersatzstrom', 1.0], ['inselbetrieb', 0.9]],
    grid_voltage_fault: [['ie03', 1.2], ['netzspannung', 1.0], ['ueberspannung', 0.9], ['spannung zu hoch', 1.0]],
    bus_voltage_fault: [['busspannung', 1.2], ['bus voltage', 1.2], ['bus fehler', 1.0], ['bus fault', 1.0]],
    isolation_fault: [['isolation', 1.0], ['isolationsfehler', 1.2], ['isolationswiderstand', 1.0], ['erdung', 0.7]],
    ct_meter_fault: [['ie37', 1.2], ['ct zaehler', 1.2], ['ct richtung', 1.0], ['zaehler falsch', 1.0], ['messung falsch', 1.0]],
    battery_low_load: [['kleiner last', 1.2], ['geringe last', 1.2], ['hotstandby', 1.0], ['kleine last', 1.2]],
    dongle_4g: [['4g', 1.0], ['sim karte', 1.2], ['dongle', 1.0], ['register sn', 1.0], ['lte', 0.8]],
    export_control_setting: [['einspeisebegrenzung', 1.2], ['export limit', 1.0], ['null einspeisung', 1.2], ['nicht einspeisen', 0.9]],
    super_backup: [['super backup', 1.2], ['ohne batterie', 1.0], ['ohne speicher', 1.0]]
  };

  function scoreFaq(text, faq) {
    if (!faq || !faq.tags) return 0;
    var total = 0;
    ['de', 'zh'].forEach(function (key) {
      var list = faq.tags[key] || [];
      list.forEach(function (tag) { total += scoreTag(text, tag); });
    });
    (FAQ_SYNONYMS[faq.id] || []).forEach(function (pair) {
      if (wordMatch(text, pair[0])) total += pair[1];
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
    var lower = foldText(text);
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
      if (!article.__fold) {
        article.__fold = { title: foldText(article.title || ''), body: foldText(article.text || '') };
      }
      var title = article.__fold.title;
      var body = article.__fold.body;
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

  function fetchHistory() {
    if (state.ai.hist) return Promise.resolve(state.ai.hist);
    return fetch(LOCAL_ORIGIN + '/api/history?limit=3', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : { items: [] }; })
      .then(function (d) { state.ai.hist = (d && d.items) || []; return state.ai.hist; })
      .catch(function () { state.ai.hist = []; return []; });
  }

  function ensureLiveCall() {
    var existing = state.liveId ? findCall(state.liveId) : null;
    if (!existing && state.ai) { state.ai.lastQ = ''; state.ai.hist = null; fetchHistory(); }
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
    if (el.btnTranslate) {
      el.btnTranslate.textContent = '中文翻译：' + (state.translateOn ? '开' : '关');
      el.btnTranslate.classList.toggle('is-active', state.translateOn);
    }
    if (el.btnAuto) {
      el.btnAuto.textContent = '自动监听：' + (state.autoListen ? '开' : '关');
      el.btnAuto.classList.toggle('is-active', state.autoListen);
    }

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
    if (line.zh) row.appendChild(make('span', 'line-zh', line.zh));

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

    /* v4.0：新内容自动滚到最新一句；如果用户手动往上翻，就不打扰 */
    if (state.transcriptPinned !== false && el.transcript) {
      try { el.transcript.scrollTop = el.transcript.scrollHeight; } catch (err) { /* 忽略 */ }
    }
  }


  /* ---------------- v3.7：通话小结 ---------------- */
  var summaryRaw = '';

  function transcriptForSummary() {
    var call = viewedCall();
    if (!call || !call.lines || !call.lines.length) return '';
    return call.lines.slice(-40).map(function (l) {
      return (l.speaker === 'customer' ? '客户' : '我') + ': ' + l.text +
        (l.zh ? '  （中文：' + l.zh + '）' : '');
    }).join('\n');
  }

  function aiKey() {
    var cfg = (state.ai && state.ai.cfg) || loadAiConfig();
    if (cfg && cfg.key) return cfg;
    if (window.SOLAX_AI && window.SOLAX_AI.key) return window.SOLAX_AI;
    return null;
  }

  function summaryRequest(prompt) {
    var cfg = aiKey();
    if (cfg && cfg.key) {
      return fetch(cfg.endpoint || AI_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.key },
        body: JSON.stringify({
          model: cfg.model || AI_MODEL,
          messages: [
            { role: 'system', content: '你是 SolaX 德国技术支持助理，用简体中文与德语回答，不编造官方承诺。' },
            { role: 'user', content: prompt }
          ],
          max_tokens: 520, temperature: 0.2, stream: false
        })
      }).then(function (r) { return r.json(); })
        .then(function (j) { return j.choices[0].message.content; });
    }
    if (state.localService) {
      return fetch(LOCAL_ORIGIN + '/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: prompt, context: '' })
      }).then(function (r) { return r.json(); })
        .then(function (j) { return '[ZH] ' + (j.zh || '') + '\n[DE] ' + (j.de || ''); });
    }
    return Promise.reject(new Error('没有可用的 AI（在线需登录密码解锁；本机需启动通话助手）'));
  }

  function renderSummary(raw) {
    summaryRaw = raw || '';
    el.summaryBody.textContent = '';
    var parts = [];
    var re = /\[(ZH|DE|TODO)\]/g, m, last = null, start = 0;
    while ((m = re.exec(raw))) {
      if (last) parts.push({ tag: last, text: raw.slice(start, m.index).trim() });
      last = m[1]; start = m.index + m[0].length;
    }
    if (last) parts.push({ tag: last, text: raw.slice(start).trim() });
    if (!parts.length) { el.summaryBody.textContent = raw; return; }
    parts.forEach(function (p) {
      if (!p.text) return;
      var lab = { ZH: '中文摘要 · Zusammenfassung', DE: '德语回访稿 · Kundenrückmeldung', TODO: '待确认 · Offene Punkte' }[p.tag] || p.tag;
      var head = make('p', 'summary-label', lab);
      head.style.cssText = 'margin:10px 0 2px;font-size:12px;letter-spacing:.04em;color:var(--accent);text-transform:uppercase';
      var body = make('p', 'summary-text', p.text);
      body.style.cssText = 'margin:0;white-space:pre-wrap';
      el.summaryBody.appendChild(head);
      el.summaryBody.appendChild(body);
    });
  }

  function generateSummary() {
    var text = transcriptForSummary();
    if (!text) { toast('当前通话没有内容'); return; }
    el.summaryBlock.hidden = false;
    el.summaryBody.textContent = '正在生成通话小结…';
    var prompt = '你是 SolaX 德国技术支持助理。根据下面的通话转写生成三段，每段必须以标记开头：\n' +
      '[ZH] 中文工单摘要（2-4 句，含现象、已排查、结论或下一步）\n' +
      '[DE] 德语客户回访稿（可直接发给客户，Sie 形式，最多 90 词）\n' +
      '[TODO] 待确认事项（中文，1-3 条，用分号隔开）\n\n通话转写：\n' + text;
    summaryRequest(prompt).then(function (raw) {
      renderSummary(raw);
    }).catch(function (err) {
      el.summaryBody.textContent = '生成失败：' + (err && err.message ? err.message : err) + '（可点「复制」留空后手写）';
    });
  }

  function copySummary() {
    var txt = el.summaryBody.innerText || summaryRaw;
    if (!txt) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { toast('通话小结已复制'); });
    }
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
    var srcMap = { feishu: '内部 FAQ', 'feishu-doc': '内部知识点', howto: '技术问答' };
    var srcLabel = srcMap[faq.source] || (faq.source ? String(faq.source) : '官方 FAQ');
    head.appendChild(make('span', 'faq-card__src', srcLabel));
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
    if (hits[0].score < AI_HIT_THRESHOLD) {
      var guard = make('p', 'faq-guard faq-guard--warn');
      guard.textContent = '低置信度匹配：知识库没有明确对应条目，以下仅供参考；请核对官方资料/现场信息后再回复客户。';
      el.suggestFaq.appendChild(guard);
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

    /* 知识库没命中 → AI 兜底；命中则毫秒级返回，不打扰 AI */
    var best = faqs.length ? faqs[0].score : 0;
    var lastTs = lines.length ? lines[lines.length - 1].ts : Date.now();
    if (best < AI_HIT_THRESHOLD) {
      scheduleAi(text, lastTs);
    } else {
      aiAbort();
      state.ai.lastQ = '';
      el.aiBlock.hidden = true;
      if (el.aiBody) clearNode(el.aiBody);
    }
  }

  /* ------------------------------------------------------------------ *
   * AI 兜底：知识库没答案时，调用 DeepSeek 流式生成中德双语建议
   * ------------------------------------------------------------------ */

  function loadAiConfig() {
    var cfg = null;
    try {
      var raw = sessionStorage.getItem('solax.ai');
      if (raw) cfg = JSON.parse(raw);
    } catch (e) { cfg = null; }
    if (!cfg && window.SOLAX_AI) cfg = window.SOLAX_AI;
    if (!cfg || !cfg.key) return null;
    return {
      key: String(cfg.key),
      model: cfg.model || AI_MODEL,
      endpoint: cfg.endpoint || AI_ENDPOINT
    };
  }

  function aiCacheLoad() {
    if (state.ai.cache) return state.ai.cache;
    var cache = {};
    try {
      var raw = sessionStorage.getItem(AI_CACHE_KEY);
      if (raw) cache = JSON.parse(raw) || {};
    } catch (e) { cache = {}; }
    state.ai.cache = cache;
    return cache;
  }

  function aiCacheSave(key, value) {
    var cache = aiCacheLoad();
    cache[key] = value;
    var keys = Object.keys(cache);
    while (keys.length > AI_CACHE_MAX) delete cache[keys.shift()];
    try { sessionStorage.setItem(AI_CACHE_KEY, JSON.stringify(cache)); } catch (e) { /* 忽略 */ }
  }

  /* ---------------- AI 记忆库：问过的中德回答存起来，重复问题直接命中 ---------------- */
  function aiMemLoad() {
    if (state.ai.memory) return state.ai.memory;
    var list = [];
    try {
      var raw = localStorage.getItem(AI_MEMORY_KEY);
      if (raw) list = JSON.parse(raw) || [];
    } catch (e) { list = []; }
    state.ai.memory = Array.isArray(list) ? list : [];
    return state.ai.memory;
  }

  function aiMemSave() {
    try {
      localStorage.setItem(AI_MEMORY_KEY, JSON.stringify(state.ai.memory.slice(-AI_MEMORY_MAX)));
    } catch (e) { /* 忽略 */ }
  }

  /* 相似度：整句相等 1.0；否则看关键词重合比例（只算长度 >=4 的词） */
  function aiMemScore(q, a) {
    if (!q || !a) return 0;
    if (q === a) return 1;
    var qa = q.split(/\s+/), aa = a.split(/\s+/);
    var qs = {};
    qa.forEach(function (w) { if (w.length >= 4) qs[w] = true; });
    var keys = Object.keys(qs);
    if (!keys.length) return 0;
    var hit = 0;
    keys.forEach(function (w) { if (a.indexOf(w) >= 0) hit += 1; });
    var ratio = hit / keys.length;
    return (ratio >= 0.7 && hit >= 2) ? ratio : 0;
  }

  function aiMemFind(text) {
    var list = aiMemLoad();
    var best = null, bestScore = 0;
    for (var i = list.length - 1; i >= 0; i -= 1) {
      var s = aiMemScore(text, list[i].q);
      if (s > bestScore) { bestScore = s; best = list[i]; }
    }
    return best ? { entry: best, score: bestScore } : null;
  }

  function aiMemRemember(text, parts) {
    if (!text || (!parts.zh && !parts.de)) return;
    var list = aiMemLoad();
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].q === text) {
        list[i].zh = parts.zh; list[i].de = parts.de; list[i].ts = Date.now();
        list[i].hits = (list[i].hits || 1) + 1;
        aiMemSave();
        return;
      }
    }
    list.push({ q: text, zh: parts.zh, de: parts.de, ts: Date.now(), hits: 1 });
    if (list.length > AI_MEMORY_MAX) list.splice(0, list.length - AI_MEMORY_MAX);
    aiMemSave();
  }

  /* 防逐句重记：同一问题 700ms 内只问一次；同一句话已有答案就不重复请求 */
  function scheduleAi(text, lineTs) {
    window.clearTimeout(state.ai.timer);
    if (!text || text === state.ai.lastQ) return;
    state.ai.timer = window.setTimeout(function () {
      if (!text) return;
      state.ai.seq += 1;
      askAi(text, state.ai.seq, lineTs);
    }, AI_DEBOUNCE_MS);
  }

  /* v6.1：知识库优先上下文 —— FAQ 中文方案/德语答 + 相关文章正文 + 命中的术语 */
  function kbContext(text) {
    var kb = state.kb || window.SOLAX_KB;
    if (!kb || !text) return '';
    var out = [];
    var words = extractKeywords(text);
    var faqHits = pickFaqs(text, kb.faq || [], 3);
    if (faqHits.length) {
      out.push('【FAQ】');
      faqHits.forEach(function (hit) {
        var f = hit.faq;
        out.push('- ' + (f.q_zh || '') + '（' + Math.round(hit.score * 10) / 10 + ' 分）');
        if (f.a_zh) out.push('  中文方案：' + String(f.a_zh).replace(/\s+/g, ' ').slice(0, 400));
        if (f.a_de) out.push('  德语回答：' + String(f.a_de).replace(/\s+/g, ' ').slice(0, 300));
      });
    }
    if (words.length && (kb.articles || []).length) {
      var artHits = pickArticles(text, kb.articles, 3, words);
      if (artHits.length) {
        out.push('【官方文章】');
        artHits.forEach(function (hit) {
          var a = hit.article;
          out.push('- ' + (a.title || '') + '\n  ' + String(a.text || '').replace(/\s+/g, ' ').slice(0, 600));
        });
      }
    }
    var gloss = glossaryHits(text);
    if (gloss.length) out.push('【术语】' + gloss.join('；'));
    return out.join('\n');
  }

  function glossaryHits(text) {
    var kb = state.kb || window.SOLAX_KB;
    var g = kb && kb.glossary;
    if (!g) return [];
    var arr = [];
    if (Array.isArray(g)) arr = g;
    else if (g.de && typeof g.de === 'object' && !Array.isArray(g.de)) {
      arr = Object.keys(g.de).map(function (k) { return { de: k, zh: g.de[k] }; });
    } else if (Array.isArray(g.de)) arr = g.de;
    var low = String(text || '').toLowerCase();
    var out = [];
    arr.forEach(function (it) {
      if (out.length >= 8 || !it) return;
      var de = it.de || it.term || '';
      if (de && low.indexOf(String(de).toLowerCase()) >= 0) {
        out.push(de + '=' + (it.zh || it.meaning || ''));
      }
    });
    return out;
  }

  function aiCtx() {
    /* 给 AI 的上下文：最近几轮对话（客户+我）+ 最相关的一篇官方文章摘要 */
    var call = viewedCall();
    if (!call) return '';
    var conv = call.lines.slice(-8).map(function (l) {
      return (l.speaker === 'agent' ? '我' : '客户') + ': ' + l.text;
    }).join('\n');
    var text = normalize(call.lines.slice(-3).map(function (l) { return l.text; }).join(' '));
    var kbBlock = kbContext(text);
    var out = '';
    if (conv) out += '最近对话：\n' + conv;
    if (state.ai.hist && state.ai.hist.length) {
      var hs = state.ai.hist.map(function (it) {
        return '- ' + (it.ts || '') + '：' + String(it.summary || '').replace(/\s+/g, ' ').slice(0, 200);
      }).join('\n');
      if (hs) out += (out ? '\n\n' : '') + '历史通话参考（同一客户/同类问题的往期记录）：\n' + hs;
    }
    if (kbBlock) out += (out ? '\n\n' : '') + '知识库命中（优先引用，不确定就说不确定）：\n' + kbBlock;
    return out;
  }

  function aiRender(parts) {
    el.aiBlock.hidden = false;
    clearNode(el.aiBody);
    if (parts.thinking) {
      el.aiBody.appendChild(make('p', 'ai-body__thinking', parts.thinking));
      if (el.aiBadge) el.aiBadge.textContent = '生成中…';
      return;
    }
    if (parts.error) {
      el.aiBody.appendChild(make('p', 'ai-body__error', parts.error));
      if (el.aiBadge) el.aiBadge.textContent = '不可用';
      return;
    }
    if (parts.zh) {
      var rowZh = make('div', 'ai-body__row');
      rowZh.appendChild(make('span', 'ai-body__label', '中文方案 · 可直接照做'));
      var zh = make('p', 'ai-body__zh', parts.zh);
      if (parts.streaming && !parts.de) zh.appendChild(make('span', 'ai-body__cursor'));
      rowZh.appendChild(zh);
      el.aiBody.appendChild(rowZh);
    }
    if (parts.de) {
      var rowDe = make('div', 'ai-body__row');
      rowDe.appendChild(make('span', 'ai-body__label', '德语回复 · 可直接念给客户'));
      var de = make('p', 'ai-body__de', parts.de);
      de.setAttribute('lang', 'de');
      if (parts.streaming) de.appendChild(make('span', 'ai-body__cursor'));
      rowDe.appendChild(de);
      el.aiBody.appendChild(rowDe);
    }
    var foot = make('p', 'ai-body__foot');
    foot.appendChild(make('span', '', parts.footLeft || ''));
    foot.appendChild(make('span', '', parts.footRight || ''));
    el.aiBody.appendChild(foot);
    if (el.aiBadge) el.aiBadge.textContent = parts.streaming ? 'AI 生成中…' : 'AI 生成';
  }

  function aiAbort() {
    if (state.ai.ctrl) {
      try { state.ai.ctrl.abort(); } catch (e) { /* 忽略 */ }
      state.ai.ctrl = null;
    }
  }

  function stripAiLabel(text) {
    if (!text) return text;
    return text
      .replace(/^\[?\/?[A-Z]{2}\]?\s*/, '')
      .replace(/^(中文处理方案|中文方案|处理方案|德语客户回复|德语文案|德语回复|Deutsch|German|Antwort)\s*[:：]\s*/i, '')
      .trim();
  }

  function aiParse(buffer) {
    var zh = '';
    var de = '';
    var zhAt = buffer.indexOf('[ZH]');
    var deAt = buffer.indexOf('[DE]');
    if (zhAt >= 0) {
      var zhEnd = deAt > zhAt ? deAt : buffer.length;
      zh = buffer.slice(zhAt + 4, zhEnd).trim();
    }
    if (deAt >= 0) de = buffer.slice(deAt + 4).trim();
    if (!zh && !de) zh = buffer.replace(/\[\/?[A-Z]{2}\]/g, '').trim();
    return { zh: stripAiLabel(zh), de: stripAiLabel(de) };
  }

  /* 手动问 AI：不依赖知识库是否命中，取最近一句客户原话强制生成中德双语 */
  function askAiManual() {
    var call = viewedCall();
    var lines = call ? call.lines.slice(-6) : [];
    var text = "";
    for (var i = lines.length - 1; i >= 0; i--) {
      if (lines[i].speaker !== "agent" && lines[i].text) { text = normalize(lines[i].text); break; }
    }
    if (!text && el.manualInput && el.manualInput.value) text = normalize(el.manualInput.value);
    if (!text) {
      toast("先输入或转写一句客户的话，再点「问 AI」");
      return;
    }
    var lastTs = lines.length ? lines[lines.length - 1].ts : Date.now();
    state.ai.lastQ = '';
    state.ai.seq += 1;
    askAi(text, state.ai.seq, lastTs);
    if (el.aiBlock) el.aiBlock.hidden = false;
  }

  function askAi(text, seq, lineTs) {
    var cfg = loadAiConfig();
    if (!AI_ON || !cfg) {
      if (isLocalOrigin()) { localAskAi(text, seq, lineTs); return; }
      el.aiBlock.hidden = true;
      return;
    }
    var mem = aiMemFind(text);
    if (mem) {
      aiRender({
        zh: mem.entry.zh, de: mem.entry.de,
        footLeft: '记忆库命中 · 这题问过 ' + (mem.entry.hits || 1) + ' 次',
        footRight: mem.entry.ts ? ('上次 ' + fmtDate(mem.entry.ts)) : ''
      });
      if (el.aiBadge) el.aiBadge.textContent = '记忆库';
      state.ai.lastQ = text;
      return;
    }
    var cache = aiCacheLoad();
    if (cache[text]) {
      aiRender({
        zh: cache[text].zh, de: cache[text].de,
        footLeft: '缓存命中（同一问题已问过）',
        footRight: lineTs ? ('客户说完后 ' + ((Date.now() - lineTs) / 1000).toFixed(2) + ' s') : '0.0 s'
      });
      return;
    }

    aiAbort();
    var ctrl = new AbortController();
    state.ai.ctrl = ctrl;
    var started = Date.now();
    var firstAt = 0;
    var acc = '';
    var done = false;
    var timer = 0;

    aiRender({ thinking: '知识库没有直接答案，正在让 AI 生成中德双语方案…' });

    timer = window.setTimeout(function () {
      if (!done) { try { ctrl.abort(); } catch (e) { /* 忽略 */ } }
    }, AI_TIMEOUT_MS);

    function latency() {
      if (!firstAt) return ((Date.now() - started) / 1000).toFixed(1) + ' s';
      var first = ((firstAt - started) / 1000).toFixed(2);
      var fromLine = lineTs ? ((firstAt - lineTs) / 1000).toFixed(2) + ' s' : '';
      return (fromLine ? '客户说完后 ' + fromLine + ' 出首字' : '首字 ' + first + ' s');
    }

    function paint(streaming) {
      var parts = aiParse(acc);
      aiRender({
        zh: parts.zh, de: parts.de, streaming: streaming,
        footLeft: 'AI 生成 · 仅供培训参考',
        footRight: latency()
      });
    }

    function finish(ok, err) {
      done = true;
      window.clearTimeout(timer);
      if (state.ai.seq !== seq) return;
      if (!ok) {
        aiRender({
          error: (err && err.name === 'AbortError')
            ? 'AI 请求超时或已被新问题打断；上方知识库结果仍可用。'
            : 'AI 暂时不可用（' + (err && err.message ? err.message : '网络错误') + '）；先用上方知识库结果。'
        });
        return;
      }
      var parts = aiParse(acc);
      if (parts.zh || parts.de) {
        aiCacheSave(text, { zh: parts.zh, de: parts.de });
        aiMemRemember(text, parts);
        state.ai.lastQ = text;
        var total = ((Date.now() - started) / 1000).toFixed(1);
        aiRender({
          zh: parts.zh, de: parts.de, streaming: false,
          footLeft: 'AI 生成 · 仅供培训参考',
          footRight: '总用时 ' + total + ' s' + (firstAt ? ' · ' + latency() : '')
        });
      }
    }

    var body = {
      model: cfg.model,
      stream: true,
      temperature: 0.3,
      max_tokens: AI_MAX_TOKENS,
      messages: [
        {
          role: 'system',
          content: '你是 SolaX（艾罗能源）德国售后技术支持助手，熟悉光伏逆变器、储能电池、并网/离网、电表 CT、采集器、Export Control、EPS 备电。' +
            '客户用德语描述问题；若给出「最近对话」，请结合上下文理解客户当前这句话（含指代、追问）。\n' +
            '若下一条消息给了「知识库命中」，请优先依据其中的 FAQ/文章事实作答，并尽量与知识库一致；知识库里没有的，按 SolaX 通用排查逻辑给可执行建议，但不要编造具体参数、固件号或政策。\n' +
            '请严格按以下格式输出，不要任何多余内容：\n' +
            '[ZH] 中文处理方案：2-3 句、不超过 100 字，给可执行排查步骤，必要时说明要客户提供机型/SN/故障码。\n' +
            '[DE] 德语客户回复：2-3 句、不超过 55 词，Sie-Form，礼貌简洁，可直接念给客户。' +
            '\n回复语言跟随客户来信（德语→德语 Sie-Form；英语→英语），不要给英文客户发德语模板。\n' +
            '历史客诉中反复出现的错误，必须避免：\n' +
            '1) 不在 RMA 出结论前承诺"会换机/一定保修"，统一写"提交 RMA 审核"；\n' +
            '2) 不承诺时限（如 48 小时、3-5 天）；\n' +
            '3) 并网标准先确认国家与 DNO 要求（英国 G98/G99、德国 VDE-AR-N 4105），不得混用；\n' +
            '4) 未拿到客户设置截图/现场数据前，不下"硬件故障"定论，先给可自查步骤；\n' +
            '5) 客户编号提问时逐条回应，不跳项；\n' +
            '6) 称呼用客户署名，避免 Mr/Mrs 误用；\n' +
            '7) 涉及 CT/电表/断电操作，先给安全提示；\n' +
            '8) 不确定的型号/固件/政策写"需确认"，不要猜数字。'
        },
        {
          role: 'user',
          content: (aiCtx() ? '可能相关的官方资料：\n' + aiCtx() + '\n\n' : '') + '客户说：' + text
        }
      ]
    };

    fetch(cfg.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.key },
      body: JSON.stringify(body),
      signal: ctrl.signal
    }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      var reader = resp.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var lineBuf = '';
      function pump() {
        return reader.read().then(function (chunk) {
          if (chunk.done) return;
          lineBuf += decoder.decode(chunk.value, { stream: true });
          var lines = lineBuf.split('\n');
          lineBuf = lines.pop();
          var added = false;
          for (var i = 0; i < lines.length; i += 1) {
            var line = lines[i].trim();
            if (line.indexOf('data:') !== 0) continue;
            var data = line.slice(5).trim();
            if (data === '[DONE]') continue;
            try {
              var obj = JSON.parse(data);
              var delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
              if (delta && delta.content) {
                if (!firstAt) firstAt = Date.now();
                acc += delta.content;
                added = true;
              }
            } catch (e) { /* 半行忽略 */ }
          }
          if (added) paint(true);
          return pump();
        });
      }
      return pump();
    }).then(function () {
      finish(true);
    }).catch(function (err) {
      finish(false, err);
    });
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
    var clean = domainFix(cleanTranscriptText(text));
    if (!clean) return;
    var call = ensureLiveCall();
    call.lines.push({ speaker: state.speaker, text: clean, ts: Date.now() });
    saveCalls();
    renderAll();
    scheduleSuggestions();
    if (state.translateOn) translateLine(call.lines[call.lines.length - 1]);
  }

  function trCacheLoad() {
    if (state.trCache) return state.trCache;
    var cache = {};
    try {
      var raw = localStorage.getItem(TR_CACHE_KEY);
      if (raw) cache = JSON.parse(raw) || {};
    } catch (err) {
      cache = {};
    }
    state.trCache = cache;
    return cache;
  }

  function trCacheSave() {
    if (!state.trCache) return;
    try {
      var keys = Object.keys(state.trCache);
      if (keys.length > TR_MAX) {
        keys.slice(0, keys.length - TR_MAX).forEach(function (k) { delete state.trCache[k]; });
      }
      localStorage.setItem(TR_CACHE_KEY, JSON.stringify(state.trCache));
    } catch (err) { /* 忽略 */ }
  }

  function applyTranslation(line, zh) {
    if (!line || !zh) return;
    line.zh = zh;
    saveCalls();
    renderTranscript();
  }

  function localTranslate(text, line) {
    var cache = trCacheLoad();
    fetch(LOCAL_ORIGIN + '/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text })
    }).then(function (r) { return r.json(); }).then(function (data) {
      var zh = data && data.zh ? String(data.zh).trim() : '';
      if (!zh) return;
      cache[text] = zh;
      trCacheSave();
      applyTranslation(line, zh);
    }).catch(function () { /* 本机翻译不可用就静默 */ });
  }

  function localAskAi(text, seq, lineTs) {
    var started = Date.now();
    aiRender({ thinking: '本机知识库没有直接答案，正在用本机 AI 生成中德双语方案…' });
    fetch(LOCAL_ORIGIN + '/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: text, context: aiCtx() })
    }).then(function (r) { return r.json(); }).then(function (data) {
      if (state.ai.seq !== seq) return;
      var zh = stripAiLabel(String((data && data.zh) || '').trim());
      var de = stripAiLabel(String((data && data.de) || '').trim());
      if (!zh && !de) {
        aiRender({ error: '本机 AI 没有返回内容' });
        return;
      }
      aiRender({
        zh: zh, de: de,
        footLeft: '本机 AI 生成 · 仅供培训参考',
        footRight: lineTs
          ? ('客户说完后 ' + ((Date.now() - lineTs) / 1000).toFixed(2) + ' s')
          : ((Date.now() - started) / 1000).toFixed(1) + ' s'
      });
    }).catch(function () {
      if (state.ai.seq === seq) aiRender({ error: '本机 AI 调用失败（服务是否在运行？）' });
    });
  }

  function myMemoryTranslate(text, line) {
    var cache = trCacheLoad();
    var url = 'https://api.mymemory.translated.net/get?langpair=de|zh-CN&q=' + encodeURIComponent(text.slice(0, 480));
    fetch(url, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (data) {
      var zh = data && data.responseData && data.responseData.translatedText;
      zh = String(zh || '').replace(/\s+/g, ' ').trim();
      if (!zh || /^\s*$/.test(zh)) return;
      cache[text] = zh;
      trCacheSave();
      applyTranslation(line, zh);
    }).catch(function () { /* 兜底也失败就保持原文 */ });
  }

  function dynamicGlossary(text) {
    var kb = state.kb || window.SOLAX_KB;
    if (!kb || !kb.glossary) return [];
    /* v6.0.1：兼容两种 glossary 形态 —— 数组 [{de,zh}] 或字典 {de:{term:zh}} */
    var g = kb.glossary;
    var arr = [];
    if (Array.isArray(g)) {
      arr = g;
    } else if (g && typeof g === 'object') {
      var de = g.de;
      if (Array.isArray(de)) arr = de;
      else if (de && typeof de === 'object') {
        arr = Object.keys(de).map(function (k) { return { de: k, zh: de[k] }; });
      }
    }
    var low = String(text || '').toLowerCase();
    var out = [];
    arr.forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var de = it.de || it.term || '';
      var zh = it.zh || it.meaning || '';
      if (de && zh && low.indexOf(String(de).toLowerCase()) >= 0) out.push(de + '=' + zh);
    });
    return out.slice(0, 12);
  }

  function translateLine(line) {
    if (!line || !line.text) return;
    var text = String(line.text).trim();
    if (!text) return;
    var cache = trCacheLoad();
    if (cache[text]) {
      applyTranslation(line, cache[text]);
      return;
    }
    var cfg = state.ai.cfg || loadAiConfig();
    if (!cfg || !cfg.key) {
      if (isLocalOrigin()) localTranslate(text, line);
      else myMemoryTranslate(text, line);
      return;
    }

    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (controller) try { controller.abort(); } catch (e) {} }, 12000);
    var previewTimer = null;
    var gloss = TR_GLOSSARY.map(function (p) { return p[0] + '=' + p[1]; }).join('；');
    var dyn = dynamicGlossary(text);
    if (dyn.length) gloss += '；' + dyn.join('；');
    var zh = '';
    var finished = false;

    function preview() {
      if (previewTimer) return;
      previewTimer = setTimeout(function () {
        previewTimer = null;
        if (!finished && zh) applyTranslation(line, zh);
      }, 200);
    }
    function finish(finalText) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      var out = String(finalText || zh).replace(/^["“]+|["”]+$/g, '').trim();
      if (!out) { myMemoryTranslate(text, line); return; }
      cache[text] = out;
      trCacheSave();
      applyTranslation(line, out);
    }

    fetch(cfg.endpoint || AI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + cfg.key
      },
      body: JSON.stringify({
        model: cfg.model || AI_MODEL,
        temperature: 0.1,
        max_tokens: 160,
        stream: true,
        messages: [
          { role: 'system', content: '你是光伏储能产品的德语电话口译员。把用户给的德语电话内容翻译成简体中文：忠实、口语、一两句即可；术语按对照表：' + gloss + '。只输出中文译文，不要解释、不要加引号。' },
          { role: 'user', content: text }
        ]
      }),
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      if (!res.ok || !res.body || !res.body.getReader) {
        return res.text().then(function (t) {
          var j = {};
          try { j = JSON.parse(t); } catch (e) { j = {}; }
          var c = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          finish(c || '');
        });
      }
      var reader = res.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      function pump() {
        reader.read().then(function (chunk) {
          if (chunk.done) { finish(''); return; }
          buf += dec.decode(chunk.value, { stream: true });
          var lines = buf.split('\n');
          buf = lines.pop();
          lines.forEach(function (raw) {
            var t = raw.trim();
            if (!t || t.indexOf('data:') !== 0) return;
            var payload = t.slice(5).trim();
            if (payload === '[DONE]') return;
            try {
              var j = JSON.parse(payload);
              var d = j.choices && j.choices[0] && j.choices[0].delta;
              var c = d && d.content;
              if (c) { zh += c; preview(); }
            } catch (e) { /* 忽略半包 */ }
          });
          pump();
        }).catch(function () { finish(''); });
      }
      pump();
    }).catch(function () {
      clearTimeout(timer);
      finished = true;
      myMemoryTranslate(text, line);
    });
  }

  function retranslateLive() {
    var call = viewedCall();
    if (!call) return;
    call.lines.forEach(function (line) {
      if (!line.zh && line.text) translateLine(line);
    });
  }

  function toggleTranslate() {
    state.translateOn = !state.translateOn;
    updateButtons();
    if (state.translateOn) {
      retranslateLive();
      toast('中文翻译已开启');
    } else {
      toast('中文翻译已关闭');
    }
  }

  function toggleAutoListen() {
    state.autoListen = !state.autoListen;
    updateButtons();
    if (state.autoListen) {
      toast('自动监听已开启：识别中断后会自动重启');
      if (!state.recording) startAsr();
    } else {
      toast('自动监听已关闭');
      if (state.recording) stopAsr();
    }
  }

  function probeLocalService() {
    if (typeof fetch !== 'function') return;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (controller) try { controller.abort(); } catch (e) {} }, 4000);
    fetch(LOCAL_ORIGIN + '/api/ping', { cache: 'no-store', signal: controller ? controller.signal : undefined })
      .then(function (res) { return res.ok ? res.json() : Promise.reject(new Error('bad')); })
      .then(function () {
        clearTimeout(timer);
        state.localService = true;
        if (el.localTools) el.localTools.hidden = false;
      })
      .catch(function () {
        clearTimeout(timer);
        fetch(LOCAL_ORIGIN + '/api/state', { cache: 'no-store' })
          .then(function (res) { return res.ok ? res.json() : Promise.reject(new Error('bad')); })
          .then(function () {
            state.localService = true;
            if (el.localTools) el.localTools.hidden = false;
          })
          .catch(function () { /* 本机服务没开：不显示入口 */ });
      });
  }


  /* ------------------------------------------------------------------ *
   * v3.6 标签页音频捕获：getDisplayMedia -> 16k PCM -> 本机 vosk 服务
   * 只有「分享一下标签页并勾选音频」才能拿到声音；桌面 App 的声音抓不到。
   * ------------------------------------------------------------------ */

  var CAPTURE_TARGET_RATE = 16000;

  function captureHint(text, isError) {
    if (!el.captureHint) return;
    if (!text) { el.captureHint.hidden = true; el.captureHint.textContent = ''; return; }
    el.captureHint.hidden = false;
    el.captureHint.textContent = text;
    el.captureHint.classList.toggle('is-error', !!isError);
  }

  function captureSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  }

  function floatTo16kPcm(input, inRate) {
    var ratio = inRate / CAPTURE_TARGET_RATE;
    var outLen = Math.floor(input.length / ratio);
    var out = new Int16Array(outLen);
    for (var i = 0; i < outLen; i++) {
      var start = Math.floor(i * ratio);
      var end = Math.min(input.length, Math.floor((i + 1) * ratio));
      var sum = 0, n = 0;
      for (var j = start; j < end; j++) { sum += input[j]; n++; }
      var v = n ? sum / n : 0;
      v = Math.max(-1, Math.min(1, v));
      out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    return out;
  }

  function capturePost(path, body, isJson) {
    var opts = { method: 'POST', cache: 'no-store' };
    if (body !== undefined && body !== null) {
      opts.body = body;
      opts.headers = { 'Content-Type': isJson ? 'application/json' : 'application/octet-stream' };
    }
    return fetch(LOCAL_ORIGIN + path, opts).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  function beginCaptureStream(stream) {
    var cap = state.capture = state.capture || {};
    cap.stream = stream;
    cap.sid = '';
    cap.pending = 0;
    cap.chain = Promise.resolve();
    cap.stopped = false;

    var audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    cap.ctx = audioCtx;
    var source = audioCtx.createMediaStreamSource(new MediaStream([stream.getAudioTracks()[0]]));
    var processor = audioCtx.createScriptProcessor(4096, 1, 1);
    cap.processor = processor;
    cap.source = source;

    capturePost('/api/asr/start?lang=de', null, false)
      .then(function (res) {
        cap.sid = res.sid || '';
        if (!cap.sid) throw new Error('no sid');
        captureHint('正在转写分享的音频（本机 vosk · 德语）…点「捕获标签页音频」再点一次可停止。');
        if (el.btnCapture) el.btnCapture.classList.add('is-recording');
        setStatus('正在从分享的标签页抓声音，转写结果会出现在左侧。');
      })
      .catch(function (err) {
        captureHint('本机转写服务不可用：' + (err && err.message ? err.message : err) + '。请先启动本机「通话助手」。', true);
        stopCapture(true);
      });

    processor.onaudioprocess = function (ev) {
      if (!cap.sid || cap.stopped) return;
      var input = ev.inputBuffer.getChannelData(0);
      var pcm = floatTo16kPcm(input, audioCtx.sampleRate);
      if (!pcm.length) return;
      var buf = pcm.buffer.slice(0);
      cap.pending++;
      cap.chain = cap.chain.then(function () {
        return capturePost('/api/asr/chunk?sid=' + encodeURIComponent(cap.sid), buf, false);
      }).then(function (res) {
        cap.pending--;
        if (res && res.final) addLine(res.final);
      }).catch(function () {
        cap.pending--;
      });
    };

    source.connect(processor);
    processor.connect(audioCtx.destination);

    var track = stream.getAudioTracks()[0];
    if (track) {
      track.addEventListener('ended', function () { stopCapture(); });
    }
  }

  // ---------- v3.8 本机监听（任意浏览器）：本机服务抓系统声，页面只轮询 ----------
  function postControl(payload) {
    return fetch(LOCAL_ORIGIN + '/api/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {})
    }).then(function (r) { return r.json(); });
  }

  function startLocalListen() {
    if (!state.localService) {
      captureHint('没检测到本机通话助手服务（127.0.0.1:8787）。请先启动「通话助手」，刷新本页再试。', true);
      return;
    }
    var lang = (el.langSelect && el.langSelect.value) || 'de';
    fetch(LOCAL_ORIGIN + '/api/lang?lang=' + encodeURIComponent(lang), { method: 'POST' }).catch(function () {});
    postControl({ cmd: 'start', title: '网页捕获（Zendesk）' }).then(function (r) {
      if (!r || r.ok === false) {
        captureHint('本机服务拒绝启动：' + ((r && r.error) || '未知错误'), true);
        return;
      }
      state.localCapOn = true;
      state.localSince = 0;
      captureHint('已让本机服务开始听系统声音（任意浏览器都可用）。对方说话后约 1–2 秒出现德语转写。');
      if (el.btnLocalCap) {
        el.btnLocalCap.classList.add('is-recording');
        el.btnLocalCap.textContent = '⏹ 停止本机监听';
      }
      pollLocalLive();
    }).catch(function (e) {
      captureHint('连接本机服务失败：' + e, true);
    });
  }

  function stopLocalListen() {
    state.localCapOn = false;
    postControl({ cmd: 'stop' }).catch(function () {});
    if (el.btnLocalCap) {
      el.btnLocalCap.classList.remove('is-recording');
      el.btnLocalCap.textContent = '🖥 本机监听（任意浏览器）';
    }
    captureHint('已停止本机监听。');
  }

  function pollLocalLive() {
    if (!state.localCapOn) return;
    fetch(LOCAL_ORIGIN + '/api/live?since=' + state.localSince, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        (d.lines || []).forEach(function (l) {
          state.localSince = Math.max(state.localSince, l.seq || 0);
          var keep = state.speaker;
          state.speaker = (l.speaker === 'agent') ? 'agent' : 'customer';
          addLine(l.text);
          state.speaker = keep;
        });
      })
      .catch(function () {})
      .then(function () { setTimeout(pollLocalLive, 800); });
  }

  function toggleLocalListen() {
    if (state.localCapOn) stopLocalListen(); else startLocalListen();
  }

  function startCapture() {
    if (state.capture && state.capture.stream && !state.capture.stopped) {
      stopCapture();
      return;
    }
    if (!captureSupported()) {
      captureHint('当前浏览器不支持抓取标签页音频，请用 Edge/Chrome。', true);
      return;
    }
    if (!state.localService) {
      captureHint('没有检测到本机转写服务（127.0.0.1:8787）。请先启动本机「通话助手」，再刷新本页。', true);
      return;
    }
    captureHint('正在请求分享…请选择正在通话的标签页，并勾选「同时分享标签页音频」。');
    navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
      .then(function (stream) {
        var audio = stream.getAudioTracks();
        if (!audio.length) {
          captureHint('你只分享了画面、没有勾选音频。请重新点击并勾选「同时分享标签页音频」。', true);
          stream.getTracks().forEach(function (t) { t.stop(); });
          return;
        }
        audio[0].addEventListener('ended', function () { stopCapture(); });
        beginCaptureStream(stream);
      })
      .catch(function (err) {
        captureHint('已取消分享，或浏览器拒绝了请求：' + (err && err.message ? err.message : err), true);
      });
  }

  function stopCapture(quiet) {
    var cap = state.capture;
    if (!cap || cap.stopped) return;
    cap.stopped = true;
    if (el.btnCapture) el.btnCapture.classList.remove('is-recording');
    if (cap.processor) { try { cap.processor.disconnect(); } catch (e) {} }
    if (cap.source) { try { cap.source.disconnect(); } catch (e) {} }
    if (cap.ctx) { try { cap.ctx.close(); } catch (e) {} }
    if (cap.stream) { cap.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); }
    var sid = cap.sid;
    cap.sid = '';
    if (sid) {
      capturePost('/api/asr/stop?sid=' + encodeURIComponent(sid), null, false)
        .then(function (res) { if (res && res.final) addLine(res.final); })
        .catch(function () {});
    }
    if (!quiet) captureHint('已停止捕获。');
    setStatus('已停止捕获标签页音频。');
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
    if (state.autoListen) {
      if (state.lastError === 'not-allowed') {
        state.autoListen = false;
        updateButtons();
        setStatus('麦克风权限被拒，自动监听已关闭');
        return;
      }
      state.restartCount = 0;
      restartRecognition();
      return;
    }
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
    el.btnSummary = $('btn-summary');
    el.summaryBlock = $('summary-block');
    el.summaryBody = $('summary-body');
    el.summaryCopy = $('summary-copy');
    el.summaryClose = $('summary-close');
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
    el.aiBlock = $('ai-block');
    el.aiBody = $('ai-body');
    el.aiBadge = $('ai-badge');
    el.callSelect = $('call-select');
    el.callSelectWrap = el.callSelect ? el.callSelect.parentNode : null;
    el.callDelete = $('call-delete');
    el.btnTranslate = $('btn-translate');
    el.btnAuto = $('btn-autolisten');
    el.localTools = $('local-tools');
    el.btnCapture = $('btn-capture');
    el.btnLocalCap = $('btn-localcap');
    el.captureHint = $('capture-hint');
    el.btnAskAi = $('btn-askai');
    el.pasteInput = $('paste-input');
    el.pasteTranslate = $('paste-translate');
    el.pasteClear = $('paste-clear');
    el.pasteStatus = $('paste-status');
  }

  /* v6：文本同传 —— 粘贴整段原文，按句拆开逐句转写 + 翻译 */
  var TEXT_SPLIT_RE = /(?<=[.!?。！？])\s+/;

  function pasteDistribute() {
    var box = el.pasteInput;
    if (!box) return;
    var text = String(box.value || '').trim();
    if (!text) {
      if (el.pasteStatus) el.pasteStatus.textContent = '请先粘贴原文';
      return;
    }
    var parts = [];
    text.split(/\n+/).forEach(function (line) {
      line.split(TEXT_SPLIT_RE).forEach(function (seg) {
        var t = seg.trim();
        if (t.length > 1) parts.push(t);
      });
    });
    var prevSpeaker = state.speaker;
    var ok = 0, errs = [];
    state.speaker = 'customer';
    parts.forEach(function (t) {
      try { addLine(t); ok++; } catch (e) { errs.push(String((e && e.message) || e)); }
    });
    state.speaker = prevSpeaker;
    if (el.pasteStatus) {
      el.pasteStatus.textContent = errs.length
        ? ('已加入 ' + ok + ' 句，失败 ' + errs.length + ' 句：' + errs[0])
        : ('已加入 ' + ok + ' 句，正在翻译…');
    }
    if (el.pasteInput) el.pasteInput.value = '';
    if (!state.translateOn && el.btnTranslate) el.btnTranslate.click();
  }

  function bindEvents() {
    if (state.bound) return;
    state.bound = true;

    if (el.pasteTranslate) el.pasteTranslate.addEventListener('click', pasteDistribute);
    if (el.pasteClear) el.pasteClear.addEventListener('click', function () {
      if (el.pasteInput) el.pasteInput.value = '';
      if (el.pasteStatus) el.pasteStatus.textContent = '';
    });
    el.start.addEventListener('click', startAsr);
    el.stop.addEventListener('click', stopAsr);
    el.clear.addEventListener('click', clearLive);
    el.exportTxt.addEventListener('click', function () { exportCall('txt'); });
    if (el.btnSummary) el.btnSummary.addEventListener('click', generateSummary);
    if (el.summaryCopy) el.summaryCopy.addEventListener('click', copySummary);
    if (el.summaryClose) el.summaryClose.addEventListener('click', function () { el.summaryBlock.hidden = true; });
    el.exportJson.addEventListener('click', function () { exportCall('json'); });
    el.callDelete.addEventListener('click', deleteViewedCall);
    if (el.btnTranslate) el.btnTranslate.addEventListener('click', toggleTranslate);
    if (el.btnAuto) el.btnAuto.addEventListener('click', toggleAutoListen);
    if (el.btnCapture) el.btnCapture.addEventListener('click', startCapture);
    if (el.btnLocalCap) el.btnLocalCap.addEventListener('click', toggleLocalListen);
    if (el.btnAskAi) el.btnAskAi.addEventListener('click', askAiManual);
    if (el.transcript) {
      el.transcript.addEventListener('scroll', function () {
        var gap = el.transcript.scrollHeight - el.transcript.scrollTop - el.transcript.clientHeight;
        state.transcriptPinned = gap < 40;
      });
    }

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


  /* ------------------------------------------------------------------ *
   * 本机同源知识库兜底（页面由 127.0.0.1:8787/assistant/ 提供时使用）
   * ------------------------------------------------------------------ */

  function isLocalOrigin() {
    var h = (window.location && window.location.hostname) || "";
    return h === "127.0.0.1" || h === "localhost";
  }

  function kbFromLocalPayload(payload) {
    if (!payload || !Array.isArray(payload.faq)) return null;
    var kb = {
      meta: { source: "dsh-local", counts: {} },
      faq: payload.faq,
      glossary: {},
      articles: []
    };
    (payload.articles || []).forEach(function (a) {
      kb.articles.push({
        id: a.id || "",
        lang: a.lang || "de",
        kind: a.kind || "",
        title: a.title || "",
        category: "",
        url: a.url || "",
        fetched: "",
        text: a.text || ""
      });
    });
    return kb;
  }

  function loadLocalKb() {
    return fetch(LOCAL_ORIGIN + "/api/kb", { cache: "no-store", mode: "cors" })
      .then(function (r) { return r.json(); })
      .then(function (payload) {
        var kb = kbFromLocalPayload(payload);
        if (!kb) return false;
        window.SOLAX_KB = kb;
        state.kb = kb;
        return true;
      })
      .catch(function () { return false; });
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
    trCacheLoad();
    probeLocalService();
    if (!hasKb && isLocalOrigin()) {
      loadLocalKb().then(function (ok) {
        if (!ok) return;
        el.noData.hidden = true;
        renderAll();
        scheduleSuggestions(0);
        setStatus('就绪（本机知识库）：点「开始」实时转写，或点「捕获标签页音频」抓 Zendesk 通话。');
      });
    }
    if (el.btnCapture && !captureSupported()) {
      el.btnCapture.disabled = true;
      el.btnCapture.title = '当前浏览器不支持抓取标签页音频';
    }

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
    startCapture: startCapture,
    _beginCaptureStream: beginCaptureStream,
    stopCapture: stopCapture,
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
