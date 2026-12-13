/* =========================================================================
   SolaX Service Trainer · app.js
   依赖 data.js 提供的 window.SOLAX_DATA。纯原生 JS，无任何外部依赖。
   接口契约见 CONTRACT.md §4（DOM id）与 §6（CSS 类名）。
   ========================================================================= */
(function () {
  'use strict';

  var DATA = window.SOLAX_DATA;
  var KB = window.SOLAX_KB || { meta: { counts: {} }, faq: [], articles: [], glossary: {} };
  var STORE_KEY = 'solaxTrainerProgress.v1';
  var VIEWS = ['dashboard', 'products', 'skills', 'trainer', 'quiz', 'wissen', 'voice'];

  /* 全局状态（页面重渲染时保持） */
  var progress = loadProgress();   // localStorage 里的训练进度
  var state = {
    view: 'dashboard',
    productFilter: 'all',
    trainerTab: 'flashcards',
    scenarioOpen: null,
    dash: { term: null, scenario: null },
    kb: { tab: 'faq', q: '', lang: 'all', revealed: {}, faqLimit: 40, artLimit: 60 }
  };
  var flash = { cat: 'all', only: false, pos: 0, flipped: false, deck: null, idx: 0, again: [], done: 0, known: 0, finished: false };
  var quiz = { active: false, finished: false, pos: 0, picked: null, answers: [], order: [] };

  /* v5.0：站点版本与更新说明（用于「关于」卡与二号机核对） */
  var SITE_VERSION = '6.2.3';
  var UPDATE_NOTES = [
      '6.2.2（2026-12-13）：检索准确性护栏——弱命中/无结果明示提示，FAQ 卡显示来源与匹配分；修正 6 条知识库答案。',
  '6.2.0（2026-12-12）：新增本机工作台 v2（全局搜索 + 最近案例）；修复双机同步产生的重复提交，以及「关于」里版本号不随构建更新。',
    'v5.0 全局搜索：Ctrl+K 一次搜 FAQ / 文章 / 术语',
    'v5.0 进度导出/导入：换电脑、清缓存都不丢',
    'v4.9 FAQ 161 条 + 通话历史与会话纪要',
    'v4.8 首访引导、键盘 1–6 切页'
  ];

  /* ---------------- 小工具 ---------------- */
  function el(tag, cls) { var n = document.createElement(tag); if (cls) n.className = cls; return n; }
  function txt(tag, cls, s) { var n = el(tag, cls); n.textContent = (s == null ? '' : String(s)); return n; }
  function de(n) { n.setAttribute('lang', 'de'); return n; }
  function append(parent) { for (var i = 1; i < arguments.length; i++) { if (arguments[i]) parent.appendChild(arguments[i]); } return parent; }
  function clear(n) { if (!n) return n; while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function setHidden(node, hide) { if (!node) return; node.hidden = !!hide; node.style.display = hide ? 'none' : ''; }
  function byId(list, id) { for (var i = 0; i < (list || []).length; i++) { if (list[i].id === id) return list[i]; } return null; }
  function randItem(arr) { return (arr && arr.length) ? arr[Math.floor(Math.random() * arr.length)] : null; }
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function pct(part, total) { return total ? Math.round(part * 100 / total) : 0; }
  function progressBar(percent) {
    var wrap = el('div', 'progress');
    var bar = el('div', 'progress__bar');
    bar.style.width = Math.max(0, Math.min(100, percent)) + '%';
    wrap.appendChild(bar);
    return wrap;
  }
  function enter(node) { return de(node); }

  /* ---------------- 本地进度 ---------------- */
  function loadProgress() {
    var p = {};
    try { var raw = localStorage.getItem(STORE_KEY); if (raw) p = JSON.parse(raw) || {}; } catch (e) { p = {}; }
    return {
      mastered: Array.isArray(p.mastered) ? p.mastered.filter(function (x) { return typeof x === 'string'; }) : [],
      doneScenarios: Array.isArray(p.doneScenarios) ? p.doneScenarios.filter(function (x) { return typeof x === 'string'; }) : [],
      skillChecks: (p.skillChecks && typeof p.skillChecks === 'object') ? p.skillChecks : {},
      quizBest: typeof p.quizBest === 'number' ? p.quizBest : 0,
      quizAttempts: typeof p.quizAttempts === 'number' ? p.quizAttempts : 0,
      kbDone: Array.isArray(p.kbDone) ? p.kbDone.filter(function (x) { return typeof x === 'string'; }) : [],
      kbCustom: Array.isArray(p.kbCustom) ? p.kbCustom.filter(function (x) { return x && typeof x === 'object'; }) : []
    };
  }
  function saveProgress() { try { localStorage.setItem(STORE_KEY, JSON.stringify(progress)); } catch (e) { /* 隐私模式下忽略 */ } }

  function isMastered(term) { return progress.mastered.indexOf(term) !== -1; }
  function markMastered(term) { if (!isMastered(term)) { progress.mastered.push(term); saveProgress(); } }
  function isScenarioDone(id) { return progress.doneScenarios.indexOf(id) !== -1; }
  function toggleScenarioDone(id) {
    var i = progress.doneScenarios.indexOf(id);
    if (i === -1) progress.doneScenarios.push(id); else progress.doneScenarios.splice(i, 1);
    saveProgress();
  }
  function isKbDone(id) { return progress.kbDone.indexOf(id) !== -1; }
  function toggleKbDone(id) {
    var i = progress.kbDone.indexOf(id);
    if (i === -1) progress.kbDone.push(id); else progress.kbDone.splice(i, 1);
    saveProgress();
  }

  /* ---------------- 顶部进度 chip ---------------- */
  function renderChip() {
    var host = $('#progress-chip');
    if (!host) return;
    clear(host);
    var total = (DATA.glossary || []).length;
    var learned = progress.mastered.length;
    var percent = pct(learned, total);
    append(host,
      txt('span', 'muted', '训练进度 '),
      progressBar(percent),
      txt('span', 'muted', learned + '/' + total + ' Termini')
    );
  }

  /* =========================================================================
     Dashboard
     ========================================================================= */
  function pickDash() {
    state.dash.term = randItem(DATA.glossary);
    state.dash.scenario = randItem(DATA.scenarios);
  }

  function renderDashboard() {
    var host = $('#dashboard-content'); if (!host) return;
    clear(host);
    ensureGuide(host);

    var totalTerms = (DATA.glossary || []).length;
    var totalScenarios = (DATA.scenarios || []).length;
    var stats = el('div', 'stat-grid');
    function statCard(value, label, hint) {
      var c = el('div', 'stat-card');
      append(c, txt('div', 'stat-card__value', value), txt('div', 'stat-card__label', label), txt('div', 'stat-card__hint', hint));
      return c;
    }
    stats.appendChild(statCard(progress.mastered.length + ' / ' + totalTerms, '术语掌握 · Vokabeln', '掌握 ' + pct(progress.mastered.length, totalTerms) + '%'));
    stats.appendChild(statCard(progress.doneScenarios.length + ' / ' + totalScenarios, '完成场景 · Szenarien', progress.doneScenarios.length ? '继续练下一个' : '从任意场景开始'));
    stats.appendChild(statCard(progress.quizBest ? progress.quizBest + '%' : '—', '测验最高分 · Quiz', '已考 ' + progress.quizAttempts + ' 次'));
    stats.appendChild(statCard((KB.faq || []).length + ' FAQ', '知识库 · Wissen', (KB.articles || []).length + ' 篇官方文章 · 已练 ' + progress.kbDone.length + ' 条'));
    host.appendChild(stats);

    var row = el('div', 'grid');

    /* 今日术语 */
    var termPanel = el('div', 'panel');
    var termHead = el('div', 'panel__head');
    append(termHead, txt('h2', 'panel__title', '今日术语 · Wort des Tages'), txt('p', 'panel__sub', '先自己翻译，再点开答案。'));
    var termBody = el('div', 'panel__body');
    var term = state.dash.term;
    if (term) {
      var kp = el('div', 'keyphrase');
      append(kp, enter(txt('div', 'keyphrase__de', term.de)));
      var back = txt('div', 'keyphrase__zh', (term.zh || '') + (term.example ? ' · ' + term.example : ''));
      back.style.display = 'none';
      kp.appendChild(back);
      if (term.note) append(kp, txt('p', 'note', term.note));
      var btns = el('div', 'toolbar');
      var reveal = el('button', 'btn btn--primary'); reveal.type = 'button'; reveal.textContent = 'Lösung zeigen · 看答案';
      reveal.setAttribute('data-action', 'dash-reveal');
      var next = el('button', 'btn btn--ghost'); next.type = 'button'; next.textContent = 'Nächstes Wort · 换一个';
      next.setAttribute('data-action', 'dash-new-term');
      append(btns, reveal, next);
      append(termBody, kp, btns);
    }
    append(termPanel, termHead, termBody);

    /* 今日场景 */
    var scenPanel = el('div', 'panel');
    var scenHead = el('div', 'panel__head');
    append(scenHead, txt('h2', 'panel__title', '今日场景 · Szene des Tages'), txt('p', 'panel__sub', '真实客服电话，德语原声语境。'));
    var scenBody = el('div', 'panel__body');
    var scen = state.dash.scenario;
    if (scen) {
      append(scenBody,
        enter(txt('div', 'scenario-item__title', scen.title)),
        txt('div', 'scenario-item__meta', 'Niveau ' + (scen.level || 'A2–B1') + ' · ' + (scen.dialogue ? scen.dialogue.length : 0) + ' 轮对话'),
        txt('p', 'muted', scen.background ? scen.background.zh : '')
      );
      var sbtns = el('div', 'toolbar');
      var open = el('button', 'btn btn--primary'); open.type = 'button'; open.textContent = 'Szenario öffnen · 开始练习';
      open.setAttribute('data-action', 'dash-open-scenario');
      open.setAttribute('data-id', scen.id);
      var swap = el('button', 'btn btn--ghost'); swap.type = 'button'; swap.textContent = 'Nächstes Szenario · 换一个';
      swap.setAttribute('data-action', 'dash-new-scenario');
      append(sbtns, open, swap);
      scenBody.appendChild(sbtns);
    }
    append(scenPanel, scenHead, scenBody);
    append(row, termPanel, scenPanel);
    host.appendChild(row);
    host.appendChild(renderAboutPanel());

    host.appendChild(el('div', 'divider'));

    /* 训练路线 */
    var route = el('div', 'panel');
    var routeHead = el('div', 'panel__head');
    append(routeHead, txt('h2', 'panel__title', '训练路线 · Trainingsplan'), txt('p', 'panel__sub', '四步循环，每步 15–25 分钟。'));
    var routeBody = el('div', 'panel__body');
    var list = el('ul', 'list');
    [
      ['① Produkte', '进产品库，先把 17 个型号的德语名、类别、定位过一遍；每个型号记住 1 个德语卖点。'],
      ['② Service-Kompetenzen', '对照 6 大能力域做自评，勾掉已经会的，留下不会的。'],
      ['③ Deutsch-Training', '术语闪卡 + 场景对话 + Redemittel；场景练完用「用自己的话复述」验收。'],
      ['④ Prüfung', '24 题小测，错题回到对应模块补，直到稳定 80% 以上。'],
      ['⑤ Wissen', '到知识库查高频 FAQ 与官方文章，把客户真实问法练成自己的德语回答。']
    ].forEach(function (line) {
      var li = el('li');
      li.appendChild(document.createTextNode(line[0] + '：' + line[1]));
      list.appendChild(li);
    });
    append(routeBody, list);
    append(route, routeHead, routeBody);
    host.appendChild(route);

    /* 知识库入口 */
    var kbPanel = el('div', 'panel');
    var kbHead = el('div', 'panel__head');
    append(kbHead, txt('h2', 'panel__title', '知识库 · Wissen & Praxis'), txt('p', 'panel__sub', '二号电脑抓取的 SolaX 官方知识库：中文答案 + 德语原句 + 英文原文。'));
    var kbBody = el('div', 'panel__body');
    append(kbBody,
      txt('p', 'muted', (KB.faq || []).length + ' 条高频 FAQ（中文方案 / 德语回答）+ ' + (KB.articles || []).length + ' 篇官方文章（德 ' + ((KB.meta && KB.meta.counts && KB.meta.counts.articlesDe) || 168) + ' / 英 ' + ((KB.meta && KB.meta.counts && KB.meta.counts.articlesEn) || 219) + '），全部离线可用。')
    );
    var kbBtns = el('div', 'toolbar');
    var goKb = el('button', 'btn btn--primary'); goKb.type = 'button'; goKb.textContent = '知识库 öffnen · 去查知识';
    goKb.setAttribute('data-action', 'open-wissen');
    var goKbFaq = el('button', 'btn btn--ghost'); goKbFaq.type = 'button'; goKbFaq.textContent = '随机练一条 FAQ';
    goKbFaq.setAttribute('data-action', 'open-wissen-faq');
    append(kbBtns, goKb, goKbFaq);
    kbBody.appendChild(kbBtns);
    append(kbPanel, kbHead, kbBody);
    host.appendChild(kbPanel);
  }

  /* =========================================================================
     Produkte
     ========================================================================= */
  function renderProducts() {
    var filters = $('#product-filters'); var grid = $('#product-grid');
    if (!filters || !grid) return;
    clear(filters); clear(grid);

    var cats = [{ id: 'all', zh: '全部', de: 'Alle', icon: '◉' }].concat(DATA.categories || []);
    cats.forEach(function (c) {
      var b = el('button', 'chip' + (state.productFilter === c.id ? ' is-active' : ''));
      b.type = 'button';
      b.textContent = (c.icon ? c.icon + ' ' : '') + c.zh;
      b.title = c.de;
      b.setAttribute('data-action', 'filter-products');
      b.setAttribute('data-cat', c.id);
      filters.appendChild(b);
    });

    var shown = (DATA.products || []).filter(function (p) {
      return state.productFilter === 'all' || p.category === state.productFilter;
    });
    if (!shown.length) {
      grid.appendChild(txt('p', 'empty-state', '没有符合筛选条件的产品。'));
      return;
    }
    var catName = function (id) { var c = byId(DATA.categories, id); return c ? c.zh : id; };
    shown.forEach(function (p) {
      var card = el('article', 'card product-card');
      card.setAttribute('data-action', 'toggle-product');
      card.setAttribute('data-id', p.id);
      var head = el('div', 'card__head');
      append(head,
        enter(txt('h3', 'product-card__model', p.model || p.id)),
        txt('div', 'product-card__zh', p.zhName || ''),
        txt('span', 'badge', catName(p.category))
      );
      append(card, head, enter(txt('p', 'product-card__tagline', p.tagline || '')));

      if (p.specs && p.specs.length) {
        var specs = el('div', 'product-card__specs');
        p.specs.forEach(function (s) {
          var one = el('div', 'spec');
          append(one, txt('span', 'spec__label', s.label || ''), txt('span', 'spec__value', s.value || ''));
          specs.appendChild(one);
        });
        card.appendChild(specs);
      }

      var detail = el('div', 'product-card__detail');
      detail.style.display = 'none';
      if (p.highlights && p.highlights.length) {
        var hl = el('ul', 'list');
        p.highlights.forEach(function (line) { var li = el('li'); li.appendChild(enter(txt('span', '', line))); hl.appendChild(li); });
        detail.appendChild(hl);
      }
      if (p.pitch) detail.appendChild(enter(txt('p', 'pitch', '„' + p.pitch + '“')));
      (p.faults || []).forEach(function (f) {
        var fault = el('div', 'fault');
        append(fault, txt('span', 'fault__code', f.code || '—'), enter(txt('span', '', f.symptom || '')), txt('div', 'muted', f.zh || ''));
        detail.appendChild(fault);
      });
      if (p.quizTip) detail.appendChild(txt('p', 'note', '💡 ' + p.quizTip));
      card.appendChild(detail);
      grid.appendChild(card);
    });
  }

  /* =========================================================================
     Service-Kompetenzen
     ========================================================================= */
  function renderSkills() {
    var grid = $('#skills-grid'); if (!grid) return;
    clear(grid);
    (DATA.serviceSkills || []).forEach(function (s) {
      var card = el('article', 'card skill-card'); card.setAttribute('data-skill', s.id);
      var head = el('div', 'skill-card__head');
      append(head, enter(txt('h3', 'skill-card__de', s.de)), txt('div', 'skill-card__zh', s.zh));
      card.appendChild(head);

      var duties = el('ul', 'skill-list');
      (s.duties || []).forEach(function (d) {
        var li = el('li');
        append(li, enter(txt('span', '', d.de)), txt('span', 'muted', ' · ' + (d.zh || '')));
        duties.appendChild(li);
      });
      card.appendChild(duties);

      (s.keyPhrases || []).forEach(function (k) {
        var kp = el('div', 'keyphrase');
        append(kp, enter(txt('div', 'keyphrase__de', k.de)), txt('div', 'keyphrase__zh', k.zh || ''));
        card.appendChild(kp);
      });

      var checked = (progress.skillChecks[s.id] || []);
      var progressWrap = progressBar(pct(checked.length, Math.max(1, (s.checklist || []).length)));
      card.appendChild(progressWrap);

      (s.checklist || []).forEach(function (item, idx) {
        var label = el('label', 'check-item');
        var box = el('input'); box.type = 'checkbox'; box.className = 'skill-check';
        box.checked = checked.indexOf(idx) !== -1;
        box.setAttribute('data-skill-check', s.id);
        box.setAttribute('data-idx', String(idx));
        append(label, box, el('span'), document.createTextNode(item));
        // 去掉占位 span，保持文字紧跟复选框
        label.removeChild(label.children[1]);
        card.appendChild(label);
      });
      grid.appendChild(card);
    });
  }

  function onSkillCheck(box) {
    var skillId = box.getAttribute('data-skill-check');
    var idx = parseInt(box.getAttribute('data-idx'), 10);
    var list = progress.skillChecks[skillId] || [];
    var at = list.indexOf(idx);
    if (box.checked && at === -1) list.push(idx);
    if (!box.checked && at !== -1) list.splice(at, 1);
    progress.skillChecks[skillId] = list;
    saveProgress();
    var card = box.closest('.skill-card');
    if (card) {
      var bar = card.querySelector('.progress__bar');
      var skill = byId(DATA.serviceSkills, skillId);
      var total = skill && skill.checklist ? skill.checklist.length : 1;
      if (bar) bar.style.width = pct(list.length, Math.max(1, total)) + '%';
    }
  }

  /* =========================================================================
     Deutsch-Training：tabs + 闪卡 + 场景 + 句型
     ========================================================================= */
  function renderTrainer() {
    var panels = { flashcards: $('#panel-flashcards'), scenarios: $('#panel-scenarios'), phrases: $('#panel-phrases') };
    $all('.trainer-tabs .tab-btn').forEach(function (b) {
      var on = b.getAttribute('data-tab') === state.trainerTab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    Object.keys(panels).forEach(function (k) { setHidden(panels[k], k !== state.trainerTab); });
    if (state.trainerTab === 'flashcards') renderFlashcards(panels.flashcards);
    if (state.trainerTab === 'scenarios') renderScenarios(panels.scenarios);
    if (state.trainerTab === 'phrases') renderPhrases(panels.phrases);
  }

  var flashSigCache = null;

  function flashList() {
    var list = (DATA.glossary || []).slice();
    if (flash.cat && flash.cat !== 'all') {
      list = list.filter(function (g) { return g.category === flash.cat; });
    }
    if (flash.only) {
      list = list.filter(function (g) { return !isMastered(g.de); });
    }
    return list;
  }

  function flashSignature() {
    // 只反映「影响牌堆成员」的筛选条件；已掌握数量会随本轮操作变化，
    // 若放进签名里，标记掌握/再来就会触发重建牌堆、把进度打回第 1 张。
    return flash.cat + '|' + (flash.only ? '1' : '0');
  }

  function unmarkMastered(term) {
    var i = progress.mastered.indexOf(term);
    if (i !== -1) { progress.mastered.splice(i, 1); saveProgress(); }
  }

  function buildFlashDeck(list) {
    flash.deck = list.slice();
    flash.idx = 0;
    flash.again = [];
    flash.done = 0;
    flash.known = 0;
    flash.finished = false;
    flash.flipped = false;
    flashSigCache = flashSignature();
  }

  function flashAdvance() {
    flash.flipped = false;
    flash.done += 1;
    flash.idx += 1;
    if (flash.idx >= flash.deck.length) {
      if (flash.again.length) {
        var extra = flash.again;
        flash.again = [];
        flash.deck = flash.deck.concat(extra);
        flashSigCache = flashSignature();
      } else {
        flash.finished = true;
        flash.idx = flash.deck.length;
      }
    }
  }

  function flashCurrent() {
    if (!flash.deck || !flash.deck.length) return null;
    return flash.deck[flash.idx] || null;
  }

  function renderFlashSummary(host) {
    var box = el('div', 'flash-summary card');
    box.appendChild(txt('h3', 'card__title', '本轮完成 · Runde geschafft'));
    var stats = el('div', 'flash-summary__stats');
    [['Karten', flash.deck.length], ['Gewusst', flash.known], ['Nochmal', flash.again.length]].forEach(function (pair) {
      var c = el('div', 'flash-summary__stat');
      append(c, txt('div', 'flash-summary__num', String(pair[1])), txt('div', 'flash-summary__label', pair[0]));
      stats.appendChild(c);
    });
    box.appendChild(stats);
    var actions = el('div', 'toolbar');
    var againBtn = el('button', 'btn btn--primary');
    againBtn.type = 'button';
    againBtn.textContent = 'Nochmal üben · 再练一轮';
    againBtn.setAttribute('data-action', 'flash-restart');
    var unmastered = el('button', 'btn btn--ghost');
    unmastered.type = 'button';
    unmastered.textContent = 'Nur ungeübte · 只练未掌握';
    unmastered.setAttribute('data-action', 'flash-unmastered');
    append(actions, againBtn, unmastered);
    box.appendChild(actions);
    host.appendChild(box);
  }

  function renderFlashcards(host) {
    if (!host) return;
    clear(host);
    var list = flashList();

    var toolbar = el('div', 'flash-toolbar');
    var select = el('select', 'select');
    select.setAttribute('data-flash-cat', '1');
    var allOpt = el('option');
    allOpt.value = 'all';
    allOpt.textContent = 'Alle Kategorien · 全部类别';
    select.appendChild(allOpt);
    (DATA.categories || []).forEach(function (c) {
      var o = el('option');
      o.value = c.id;
      o.textContent = c.zh + ' · ' + c.de;
      select.appendChild(o);
    });
    select.value = flash.cat;

    var onlyLabel = el('label', 'check-item');
    var onlyBox = el('input');
    onlyBox.type = 'checkbox';
    onlyBox.className = 'skill-check';
    onlyBox.checked = flash.only;
    onlyBox.setAttribute('data-flash-only', '1');
    append(onlyLabel, onlyBox, document.createTextNode('Nur ungeübte Wörter · 只练未掌握'));
    append(toolbar, select, onlyLabel);
    host.appendChild(toolbar);

    if (!list.length) {
      host.appendChild(txt('p', 'empty-state', '这一分类已经全部掌握 🎉 换个分类或取消「只练未掌握」。'));
      return;
    }
    if (!flash.deck || flashSignature() !== flashSigCache) buildFlashDeck(list);

    if (flash.finished) {
      renderFlashSummary(host);
      return;
    }
    if (flash.idx >= flash.deck.length) flash.idx = flash.deck.length - 1;
    var term = flashCurrent();
    if (!term) return;

    var meta = el('div', 'flashcard__meta');
    var pos = txt('span', 'tag', 'Karte ' + (flash.idx + 1) + ' / ' + flash.deck.length);
    var right = el('span', 'muted');
    right.textContent = (term.category || '') + (isMastered(term.de) ? ' · ✓ 已掌握' : '');
    if (flash.again.length) {
      right.textContent += ' ';
      append(meta, pos, txt('span', 'flashcard__queue', 'Nochmal ' + flash.again.length), right);
    } else {
      append(meta, pos, right);
    }
    host.appendChild(meta);

    var card = el('div', 'flashcard' + (flash.flipped ? ' is-flipped' : ''));
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('data-action', 'flash-flip');
    var front = el('div', 'flashcard__front');
    append(front, enter(txt('div', 'keyphrase__de', term.de)));
    var back = el('div', 'flashcard__back');
    append(back, txt('div', 'keyphrase__zh', term.zh || ''));
    if (term.example) back.appendChild(enter(txt('p', 'note', term.example)));
    if (term.note) back.appendChild(txt('p', 'note', term.note));
    if (isMastered(term.de)) back.appendChild(txt('p', 'note', '✓ 已标记为掌握'));
    front.style.display = flash.flipped ? 'none' : '';
    back.style.display = flash.flipped ? '' : 'none';
    append(card, front, back);
    host.appendChild(card);
    host.appendChild(txt('p', 'flashcard__hint muted',
      flash.flipped ? 'Klicken zum Zurückdrehen · 点击翻回' : 'Klicken zum Umdrehen · 点击翻卡'));

    var actions = el('div', 'toolbar');
    var prev = el('button', 'btn btn--ghost');
    prev.type = 'button';
    prev.textContent = '↩ Zurück';
    prev.setAttribute('data-action', 'flash-prev');
    if (flash.idx === 0) { prev.disabled = true; prev.classList.add('is-disabled'); }
    var known = el('button', 'btn btn--primary');
    known.type = 'button';
    known.textContent = 'Gewusst ✓ · 已掌握';
    known.setAttribute('data-action', 'flash-known');
    var again = el('button', 'btn btn--ghost');
    again.type = 'button';
    again.textContent = 'Nochmal · 再来';
    again.setAttribute('data-action', 'flash-again');
    var next = el('button', 'btn btn--ghost');
    next.type = 'button';
    next.textContent = 'Weiter →';
    next.setAttribute('data-action', 'flash-next');
    append(actions, prev, known, again, next);
    host.appendChild(actions);
    host.appendChild(txt('p', 'flashcard__keys muted', '键盘：←/→ 切换卡片 · 空格 翻面 · K 已掌握 · A 再来'));
  }

  function renderScenarios(host) {
    if (!host) return;
    clear(host);
    var list = el('div', 'scenario-list');
    (DATA.scenarios || []).forEach(function (s) {
      var open = state.scenarioOpen === s.id;
      var item = el('article', 'scenario-item card');
      var head = el('div', 'card__head');
      append(head,
        enter(txt('h3', 'scenario-item__title', s.title)),
        txt('div', 'scenario-item__meta', 'Niveau ' + (s.level || 'A2–B1') + ' · ' + ((s.dialogue || []).length) + ' 轮' + (isScenarioDone(s.id) ? ' · ✓ 已练' : ''))
      );
      var toggle = el('button', 'btn btn--ghost'); toggle.type = 'button';
      toggle.textContent = open ? 'Schließen · 收起' : 'Öffnen · 展开对话';
      toggle.setAttribute('data-action', 'scenario-toggle');
      toggle.setAttribute('data-id', s.id);
      head.appendChild(toggle);
      item.appendChild(head);
      item.appendChild(txt('p', 'muted', s.background ? s.background.zh : ''));

      if (open) {
        if (s.background && s.background.de) item.appendChild(enter(txt('p', 'note', s.background.de)));
        var transBtn = el('button', 'btn btn--ghost'); transBtn.type = 'button'; transBtn.textContent = '中文对照 ein/aus';
        transBtn.setAttribute('data-action', 'scenario-trans');
        item.appendChild(transBtn);

        var dialogue = el('div', 'dialogue');
        (s.dialogue || []).forEach(function (line) {
          var isService = String(line.speaker || '').toLowerCase().indexOf('service') !== -1;
          var bubble = el('div', 'bubble ' + (isService ? 'bubble--service' : 'bubble--kunde'));
          append(bubble, txt('div', 'bubble__who', (line.speaker || (isService ? 'Service' : 'Kunde'))));
          bubble.appendChild(enter(txt('div', 'bubble__de', line.de || '')));
          var zh = txt('div', 'bubble__zh', line.zh || '');
          zh.setAttribute('data-zh', '1');
          bubble.appendChild(zh);
          dialogue.appendChild(bubble);
        });
        item.appendChild(dialogue);

        if (s.keyPhrases && s.keyPhrases.length) {
          s.keyPhrases.forEach(function (k) {
            var kp = el('div', 'keyphrase');
            append(kp, enter(txt('div', 'keyphrase__de', k.de)), txt('div', 'keyphrase__zh', k.zh || ''));
            item.appendChild(kp);
          });
        }
        if (s.cultureNote) {
          var cn = el('div', 'culture-note');
          cn.textContent = '🇩🇪 文化/合规提示：' + s.cultureNote;
          item.appendChild(cn);
        }
        if (s.task) {
          var task = el('div', 'task-box');
          task.textContent = '🎯 练习任务：' + s.task;
          item.appendChild(task);
        }
        var doneBtn = el('button', 'btn ' + (isScenarioDone(s.id) ? 'btn--ghost' : 'btn--primary'));
        doneBtn.type = 'button';
        doneBtn.textContent = isScenarioDone(s.id) ? '✓ 已练（点击取消）' : 'Als geübt markieren · 标记已练';
        doneBtn.setAttribute('data-action', 'scenario-done');
        doneBtn.setAttribute('data-id', s.id);
        item.appendChild(doneBtn);
      }
      list.appendChild(item);
    });
    host.appendChild(list);
  }

  function renderPhrases(host) {
    if (!host) return;
    clear(host);
    (DATA.phrases || []).forEach(function (g, i) {
      var group = el('div', 'phrase-group' + (i === 0 ? ' is-open' : ''));
      var head = el('button', 'phrase-group__head');
      head.type = 'button';
      append(head, enter(txt('span', '', g.group)), txt('span', 'muted', ' · ' + (g.zh || '') + ' (' + (g.items || []).length + ')'));
      head.setAttribute('data-action', 'phrase-toggle');
      group.appendChild(head);
      var body = el('div', 'phrase-group__body');
      (g.items || []).forEach(function (p) {
        var row = el('div', 'phrase-row');
        append(row, enter(txt('div', 'phrase-de', p.de)), txt('div', 'phrase-zh', p.zh || ''));
        body.appendChild(row);
      });
      if (i !== 0) body.style.display = 'none';
      group.appendChild(body);
      host.appendChild(group);
    });
  }

  /* =========================================================================
     Prüfung
     ========================================================================= */
  function startQuiz() {
    quiz.active = true; quiz.finished = false; quiz.pos = 0; quiz.picked = null; quiz.answers = [];
    quiz.order = shuffle((DATA.quiz || []).map(function (_, i) { return i; }));
    renderQuiz();
  }

  function renderQuiz() {
    var host = $('#quiz-content'); if (!host) return;
    clear(host);
    var questions = DATA.quiz || [];
    if (!questions.length) { host.appendChild(txt('p', 'empty-state', '题库为空。')); return; }

    if (!quiz.active && !quiz.finished) {
      var panel = el('div', 'panel quiz-panel');
      var head = el('div', 'panel__head');
      append(head, txt('h2', 'panel__title', 'Prüfung · 德语技术客服小测'), txt('p', 'panel__sub', questions.length + ' 题：产品知识 8 · 德语表达 8 · 服务流程 8。答错会显示解析。'));
      var body = el('div', 'panel__body');
      var meta = el('div', 'quiz-meta');
      append(meta, txt('span', 'tag', 'Bestwert: ' + progress.quizBest + '%'), txt('span', 'tag', 'Versuche: ' + progress.quizAttempts));
      var start = el('button', 'btn btn--primary'); start.type = 'button'; start.textContent = 'Prüfung starten · 开始测验';
      start.setAttribute('data-action', 'quiz-start');
      append(body, meta, start);
      append(panel, head, body);
      host.appendChild(panel);
      return;
    }

    if (quiz.finished) {
      var correct = quiz.answers.filter(function (a) { return a.ok; }).length;
      var score = pct(correct, quiz.answers.length);
      var result = el('div', 'panel quiz-panel quiz-result');
      var rhead = el('div', 'panel__head');
      append(rhead, txt('h2', 'panel__title', 'Ergebnis · 测验结果'), txt('p', 'panel__sub', score >= 80 ? 'Sehr gut! 保持住。' : score >= 60 ? 'Gut, aber die Fehler nochmal ansehen.' : 'Noch nicht bestanden – 错题解析看一遍再重考。'));
      var rbody = el('div', 'panel__body');
      append(rbody, txt('div', 'score-big', correct + ' / ' + quiz.answers.length), txt('div', 'tag', '得分 ' + score + '% · Bestwert ' + progress.quizBest + '%'));
      var wrongs = quiz.answers.filter(function (a) { return !a.ok; });
      if (wrongs.length) {
        var wl = el('ul', 'list');
        wrongs.forEach(function (a) {
          var q = questions[a.qIndex];
          var li = el('li');
          li.appendChild(txt('strong', '', q && q.question ? q.question : ''));
          if (q && q.options) li.appendChild(txt('span', 'muted', ' · 正确答案：' + q.options[q.answer]));
          if (q && q.explanation) li.appendChild(txt('span', 'muted', ' · ' + q.explanation));
          wl.appendChild(li);
        });
        rbody.appendChild(wl);
      }
      var again = el('button', 'btn btn--primary'); again.type = 'button'; again.textContent = 'Nochmal · 再考一次';
      again.setAttribute('data-action', 'quiz-restart');
      rbody.appendChild(again);
      append(result, rhead, rbody);
      host.appendChild(result);
      return;
    }

    var qIndex = quiz.order[quiz.pos];
    var q = questions[qIndex];
    var panel2 = el('div', 'panel quiz-panel');
    var prog = el('div', 'quiz-progress');
    prog.appendChild(txt('span', 'muted', 'Frage ' + (quiz.pos + 1) + ' / ' + quiz.order.length));
    prog.appendChild(progressBar(pct(quiz.pos, quiz.order.length)));
    panel2.appendChild(prog);
    panel2.appendChild(txt('h2', 'quiz-question', q.question));
    panel2.appendChild(enter(txt('div', 'quiz-meta', 'Typ: ' + (q.type || 'mixed'))));

    var opts = el('div', 'quiz-options');
    (q.options || []).forEach(function (opt, i) {
      var b = el('button', 'quiz-option');
      b.type = 'button';
      b.setAttribute('data-action', 'quiz-option');
      b.setAttribute('data-idx', String(i));
      if (quiz.picked !== null) {
        b.disabled = true;
        if (i === q.answer) b.classList.add('is-correct');
        else if (i === quiz.picked) b.classList.add('is-wrong');
        if (i === quiz.picked) b.classList.add('is-selected');
      }
      b.appendChild(txt('span', 'tag', String.fromCharCode(65 + i)));
      b.appendChild(document.createTextNode(opt));
      opts.appendChild(b);
    });
    panel2.appendChild(opts);

    if (quiz.picked !== null) {
      var ok = quiz.picked === q.answer;
      var fb = el('div', 'quiz-feedback ' + (ok ? 'is-ok' : 'is-err'));
      fb.textContent = (ok ? '✓ Richtig! ' : '✗ Leider falsch. ') + (ok ? '' : '正确答案：' + q.options[q.answer] + '。') + (q.explanation || '');
      panel2.appendChild(fb);
      var nx = el('button', 'btn btn--primary');
      nx.type = 'button';
      nx.textContent = quiz.pos === quiz.order.length - 1 ? 'Ergebnis anzeigen · 看结果' : 'Nächste Frage · 下一题';
      nx.setAttribute('data-action', 'quiz-next');
      panel2.appendChild(nx);
    }
    host.appendChild(panel2);
  }

  function pickQuizOption(idx) {
    if (quiz.picked !== null) return;
    var q = (DATA.quiz || [])[quiz.order[quiz.pos]];
    if (!q) return;
    quiz.picked = idx;
    quiz.answers.push({ qIndex: quiz.order[quiz.pos], chosen: idx, ok: idx === q.answer });
    renderQuiz();
  }

  function nextQuiz() {
    if (quiz.picked === null) return;
    if (quiz.pos >= quiz.order.length - 1) {
      quiz.finished = true;
      quiz.active = false;
      var correct = quiz.answers.filter(function (a) { return a.ok; }).length;
      var score = pct(correct, quiz.answers.length);
      if (score > progress.quizBest) progress.quizBest = score;
      progress.quizAttempts += 1;
      saveProgress();
      renderChip();
      renderQuiz();
      return;
    }
    quiz.pos += 1;
    quiz.picked = null;
    renderQuiz();
  }

  /* =========================================================================
     Wissen（知识库）
     ========================================================================= */
  function showToast(msg) {
    var t = document.getElementById('toast');
    if (!t) { t = el('div', 'toast'); t.id = 'toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.classList.add('is-visible');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.remove('is-visible'); }, 2600);
  }

  function mergeKbCustom() {
    var items = progress.kbCustom || [];
    if (!items.length) return;
    var seen = {};
    (KB.faq || []).forEach(function (f) { seen[f.id] = 1; });
    (KB.articles || []).forEach(function (a) { seen[a.id] = 1; });
    KB.glossary = KB.glossary || {};
    KB.glossary.de = KB.glossary.de || [];
    items.forEach(function (it, idx) {
      var id = it.id || ('custom-' + (idx + 1));
      if (seen[id]) return;
      seen[id] = 1;
      if (it.type === 'article') {
        KB.articles = KB.articles || [];
        KB.articles.unshift({
          id: id, lang: it.lang === 'en' ? 'en' : 'de', kind: it.kind || 'custom',
          title: it.title || id, category: it.category || 'Eigene', url: it.url || '',
          fetched: it.fetched || 'eigene Notiz', text: String(it.text || '')
        });
      } else if (it.type === 'glossary') {
        KB.glossary.de.unshift({
          de: it.de, zh: it.zh || '', category: it.category || 'eigene',
          example: it.example || '', note: it.note || ''
        });
      } else {
        KB.faq = KB.faq || [];
        KB.faq.unshift({
          id: id, tags: it.tags || { de: [], en: [], zh: [] },
          q_zh: it.q_zh || it.q || '', a_zh: it.a_zh || '', a_de: it.a_de || '', a_en: it.a_en || ''
        });
      }
    });
  }

  function kbImport(text) {
    var data;
    try { data = JSON.parse(text); } catch (e) { showToast('JSON 解析失败：' + e.message); return; }
    var items = [];
    if (Array.isArray(data)) items = data;
    else if (data && typeof data === 'object') {
      ['faq', 'articles', 'glossary'].forEach(function (k) {
        var arr = data[k];
        if (!Array.isArray(arr)) return;
        arr.forEach(function (x) {
          var copy = Object.assign({}, x);
          copy.type = (k === 'faq') ? 'faq' : (k === 'articles' ? 'article' : 'glossary');
          items.push(copy);
        });
      });
    }
    items = items.filter(function (it) {
      if (!it || typeof it !== 'object') return false;
      if (it.type === 'article') return !!(it.title && it.text);
      if (it.type === 'glossary') return !!(it.de);
      return !!(it.q_zh || it.q);
    });
    if (!items.length) { showToast('没识别到有效条目（需要 faq / articles / glossary 结构）'); return; }
    progress.kbCustom = (progress.kbCustom || []).concat(items);
    saveProgress();
    mergeKbCustom();
    showToast('已导入 ' + items.length + ' 条，已合并进知识库');
    renderWissen();
  }

  function kbExport() {
    var items = progress.kbCustom || [];
    var blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'solax-eigene-wissensbasis.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function pickKbFile() {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      if (!f) { input.remove(); return; }
      var reader = new FileReader();
      reader.onload = function () { kbImport(String(reader.result || '')); input.remove(); };
      reader.onerror = function () { showToast('读取文件失败'); input.remove(); };
      reader.readAsText(f, 'utf-8');
    });
    input.click();
  }

  function kbHit(text, q) {
    if (!q) return true;
    return String(text || '').toLowerCase().indexOf(q) !== -1;
  }

  var KB_CHIPS = ['T30', 'T58', 'Netzfehler', 'RMA', 'Firmware', 'EVC'];

  function kbMark(value) {
    var str = String(value == null ? '' : value);
    var q = String((state.kb && state.kb.q) || '').trim();
    if (!q) return document.createTextNode(str);
    var lower = str.toLowerCase();
    var needle = q.toLowerCase();
    var idx = lower.indexOf(needle);
    if (idx < 0) return document.createTextNode(str);
    var frag = document.createDocumentFragment();
    var pos = 0;
    while (idx >= 0) {
      if (idx > pos) frag.appendChild(document.createTextNode(str.slice(pos, idx)));
      var mark = el('mark', 'kb-hl');
      mark.textContent = str.slice(idx, idx + needle.length);
      frag.appendChild(mark);
      pos = idx + needle.length;
      idx = lower.indexOf(needle, pos);
    }
    if (pos < str.length) frag.appendChild(document.createTextNode(str.slice(pos)));
    return frag;
  }

  function renderKbChips(host) {
    if (String((state.kb && state.kb.q) || '').trim()) return;
    var wrap = el('div', 'kb-chips');
    wrap.appendChild(txt('span', 'muted kb-chips__hint', '常搜：'));
    KB_CHIPS.forEach(function (word) {
      var chip = el('button', 'kb-chip');
      chip.type = 'button';
      chip.setAttribute('data-action', 'kb-chip');
      chip.setAttribute('data-q', word);
      chip.textContent = word;
      wrap.appendChild(chip);
    });
    host.appendChild(wrap);
  }

  function renderWissen() {
    ensureSearchClear();
    setTimeout(syncSearchClear, 0);
    var body = $('#kb-body'); if (!body) return;
    var count = $('#kb-count');
    var langBox = $('#kb-lang');
    var kb = state.kb;
    clear(body);

    var tools = el('div', 'kb-tools');
    var imp = el('button', 'btn btn--ghost kb-tools__btn');
    imp.type = 'button';
    imp.textContent = '＋ 导入知识文件';
    imp.setAttribute('data-action', 'kb-import');
    var exp = el('button', 'btn btn--ghost kb-tools__btn');
    exp.type = 'button';
    exp.textContent = '⬇ 导出我的知识（' + ((progress.kbCustom || []).length) + '）';
    exp.setAttribute('data-action', 'kb-export');
    append(tools, imp, exp, txt('span', 'muted kb-tools__hint', '支持 JSON：{"faq":[...], "articles":[...], "glossary":[...]} 或对象数组；导出后同步到二号电脑也能再导入'));
    body.appendChild(tools);
    if (kb.tab === 'faq') renderKbChips(body);

    $all('[data-kbtab]').forEach(function (b) {
      var on = b.getAttribute('data-kbtab') === kb.tab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $all('[data-kblang]').forEach(function (b) {
      var on = b.getAttribute('data-kblang') === kb.lang;
      b.classList.toggle('is-active', on);
    });
    if (langBox) langBox.style.display = (kb.tab === 'articles') ? '' : 'none';

    var q = (kb.q || '').trim().toLowerCase();

    if (kb.tab === 'faq') {
      var faqs = (KB.faq || []).filter(function (f) {
        var tags = f.tags || {};
        var hay = [f.q_zh, f.a_zh, f.a_de, f.a_en]
          .concat(tags.de || [], tags.en || [], tags.zh || []).join(' ');
        return kbHit(hay, q);
      });
      var faqTab = document.querySelector('[data-kbtab="faq"]');
      if (faqTab) faqTab.textContent = 'FAQ · ' + (KB.faq || []).length;
      var artTab = document.querySelector('[data-kbtab="articles"]');
      if (artTab) artTab.textContent = 'Artikel · ' + (KB.articles || []).length;
      if (count) count.textContent = 'FAQ ' + faqs.length + ' / ' + (KB.faq || []).length + ' 条';
      var _tokens = q ? q.split(/\s+/).filter(Boolean) : [];
      if (!faqs.length) {
        if (q) {
          body.appendChild(txt('div', 'kb-guard kb-guard--warn',
            '未找到与「' + q + '」相关的 FAQ：请改用故障码 / 型号 / 德语关键词，或到官方资料核对，不要凭一条相近记录下结论。'));
        } else {
          body.appendChild(txt('p', 'kb-empty', '没有匹配的 FAQ，换个关键词试试。'));
        }
        return;
      }
      var _strong = !q || faqs.some(function (f) {
        var title = String(f.q_zh || '').toLowerCase();
        return _tokens.every(function (tk) { return title.indexOf(tk) !== -1; });
      });
      if (q && !_strong) {
        body.appendChild(txt('div', 'kb-guard kb-guard--warn',
          '没有「明确命中」的条目：以下按相关度排序，仅供排查参考；请结合官方资料/现场照片核对后再回复客户。'));
      }
      var faqSlice = faqs.slice(0, kb.faqLimit || 40);
      faqSlice.forEach(function (f) {
        var card = el('article', 'kb-card');
        var head = el('h3', 'kb-card__q'); head.appendChild(kbMark(f.q_zh)); head.setAttribute('lang', 'zh-CN');
        card.appendChild(head);
        var tags = el('div', 'kb-card__tags');
        var _src = String(f.source || '');
        var _srcLabel = _src === 'feishu-doc' ? '内部知识点'
          : _src === 'howto' ? '技术问答'
          : _src.indexOf('feishu') === 0 ? '内部 FAQ'
          : (_src ? _src : '官方 FAQ');
        var srcTag = el('span', 'kb-tag kb-tag--src'); srcTag.textContent = _srcLabel; tags.appendChild(srcTag);
        var list = (f.tags && (f.tags.de || []).concat(f.tags.zh || [])) || [];
        list.slice(0, 5).forEach(function (t) {
          var tag = el('span', 'kb-tag'); tag.appendChild(kbMark(t)); tags.appendChild(tag);
        });
        card.appendChild(tags);
        var actions = el('div', 'kb-card__actions');
        var toggle = el('button', 'kb-toggle'); toggle.type = 'button';
        toggle.textContent = 'Antwort zeigen · 德语 / 中文答案';
        toggle.setAttribute('data-action', 'kb-reveal'); toggle.setAttribute('data-id', f.id);
        var done = el('button', 'kb-toggle'); done.type = 'button';
        done.textContent = isKbDone(f.id) ? '✓ 已练' : '标记已练';
        done.setAttribute('data-action', 'kb-done'); done.setAttribute('data-id', f.id);
        append(actions, toggle, done);
        card.appendChild(actions);
        var ans = el('div', 'kb-answer' + (kb.revealed[f.id] ? ' is-open' : ''));
        var deTxt = el('p', 'kb-answer__de'); deTxt.setAttribute('lang', 'de'); deTxt.appendChild(kbMark(f.a_de || ''));
        var zhTxt = el('p', 'kb-answer__zh'); zhTxt.appendChild(kbMark(f.a_zh || ''));
        append(ans, deTxt, zhTxt);
        card.appendChild(ans);
        body.appendChild(card);
      });
      if (faqs.length > faqSlice.length) {
        var faqMore = el('button', 'btn btn--ghost kb-more');
        faqMore.type = 'button';
        faqMore.setAttribute('data-action', 'kb-faq-more');
        faqMore.textContent = '显示更多（还有 ' + (faqs.length - faqSlice.length) + ' 条）';
        body.appendChild(faqMore);
      }
      return;
    }

    if (kb.tab === 'glossary') {
      var terms = (DATA.glossary || []).filter(function (g) {
        var hay = [g.de, g.zh, g.example, g.note, g.category].join(' ');
        return kbHit(hay, q);
      });
      if (count) count.textContent = 'Vokabeln ' + terms.length + ' / ' + (DATA.glossary || []).length + ' 条';
      if (!terms.length) { body.appendChild(txt('p', 'kb-empty', '没有匹配的术语，换个关键词试试。')); return; }
      var wrap = el('div', 'kb-glossary');
      terms.forEach(function (g) {
        var card = el('article', 'kb-gcard');
        var de = el('h3', 'kb-gcard__de'); de.appendChild(kbMark(g.de)); de.setAttribute('lang', 'de');
        var zh = el('p', 'kb-gcard__zh'); zh.appendChild(kbMark(g.zh));
        var ex = el('p', 'kb-gcard__ex'); ex.textContent = g.example ? ('Beispiel: ' + g.example) : ''; ex.setAttribute('lang', 'de');
        var note = el('p', 'kb-gcard__note'); note.textContent = g.note || '';
        append(card, de, zh, ex, note);
        wrap.appendChild(card);
      });
      body.appendChild(wrap);
      return;
    }

    var arts = (KB.articles || []).filter(function (a) {
      if (kb.lang === 'de' && a.lang !== 'de') return false;
      if (kb.lang === 'en' && a.lang !== 'en') return false;
      return kbHit([a.title, a.text, a.category, a.kind].join(' '), q);
    });
    if (count) count.textContent = 'Artikel ' + arts.length + ' 篇' + (arts.length > 60 ? '（显示前 60 篇，用搜索缩小范围）' : '');
    if (!arts.length) { body.appendChild(txt('p', 'kb-empty', '没有匹配的文章，试试 Netzfehler / battery / RMA。')); return; }
    var artSlice = arts.slice(0, kb.artLimit || 60);
    artSlice.forEach(function (a) {
      var item = el('article', 'kb-item');
      var title = el('a', 'kb-item__title');
      title.href = a.url || '#';
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
      title.appendChild(kbMark(a.title || a.id));
      title.setAttribute('lang', a.lang === 'de' ? 'de' : 'en');
      var meta = el('div', 'kb-item__meta');
      var badge = el('span', 'kb-badge');
      badge.className = 'kb-badge kb-badge--' + (a.lang === 'de' ? 'de' : (a.lang === 'zh' ? 'zh' : 'en'));
      badge.textContent = (a.lang || '').toUpperCase();
      append(meta, badge,
        txt('span', 'kb-tag', a.kind || ''),
        txt('span', 'kb-tag', a.category || ''),
        txt('span', 'kb-tag', a.fetched || ''));
      var fullText = String(a.text || '');
      var snippet = el('p', 'kb-item__snippet');
      snippet.appendChild(kbMark(fullText.slice(0, 240) + (fullText.length > 240 ? '…' : '')));
      append(item, title, meta, snippet);
      if (fullText.length > 240) {
        var isOpen = !!kb.revealed[a.id];
        var more = el('button', 'kb-toggle kb-item__more');
        more.type = 'button';
        more.setAttribute('data-action', 'kb-article');
        more.setAttribute('data-id', a.id);
        more.textContent = isOpen ? '收起原文' : '展开原文 · Ganzer Text';
        var full = el('div', 'kb-item__full' + (isOpen ? ' is-open' : ''));
        full.setAttribute('lang', a.lang === 'de' ? 'de' : 'en');
        full.textContent = fullText;
        append(item, more, full);
      }
      body.appendChild(item);
    });
    if (arts.length > artSlice.length) {
      var artMore = el('button', 'btn btn--ghost kb-more');
      artMore.type = 'button';
      artMore.setAttribute('data-action', 'kb-art-more');
      artMore.textContent = '显示更多（还有 ' + (arts.length - artSlice.length) + ' 篇）';
      body.appendChild(artMore);
    }
  }

  /* =========================================================================
     视图切换 / 事件
     ========================================================================= */
  /* v6：语音助手内嵌（同源 iframe，共享 sessionStorage 里的知识库） */
  function renderVoice() {
    var f = $('#voice-frame');
    if (!f) return;
    if (!f.getAttribute('src')) {
      f.setAttribute('src', 'assistant/index.html');
    }
  }

  /* v6.1.1：语音页 iframe 高度跟随内容，消除双滚动条 */
  window.addEventListener('message', function (e) {
    var d = e && e.data;
    if (!d || d.type !== 'solax-assist-height') return;
    var f = $('#voice-frame');
    if (!f) return;
    var h = Number(d.height) || 0;
    if (h < 400) return;
    f.style.height = Math.min(Math.max(h + 8, 640), 2400) + 'px';
  });

  function setView(name) {
    if (VIEWS.indexOf(name) === -1) name = 'dashboard';
    state.view = name;
    VIEWS.forEach(function (v) { setHidden($('#view-' + v), v !== name); });
    $all('.main-nav a').forEach(function (a) {
      if (a.getAttribute('data-view') === name) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    if (location.hash !== '#' + name) { try { history.replaceState(null, '', '#' + name); } catch (e) { location.hash = name; } }

    if (name === 'dashboard') renderDashboard();
    if (name === 'products') renderProducts();
    if (name === 'skills') renderSkills();
    if (name === 'trainer') renderTrainer();
    if (name === 'quiz') renderQuiz();
    if (name === 'wissen') renderWissen();
    if (name === 'voice') renderVoice();
  }

  function openScenario(id) {
    state.scenarioOpen = id;
    state.trainerTab = 'scenarios';
    setView('trainer');
    var elItem = $('.scenario-item[data-id="' + id + '"]');
    if (elItem && elItem.scrollIntoView) elItem.scrollIntoView({ block: 'center' });
  }

  function handleClick(e) {
    var target = e.target;
    if (!target || !target.closest) return;

    var guideAct = target.closest('[data-action]');
    if (guideAct && guideAct.getAttribute('data-action') === 'guide-close') { dismissGuide(); return; }

    var navLink = target.closest('[data-view]');
    if (navLink && navLink.tagName === 'A') { e.preventDefault(); setView(navLink.getAttribute('data-view')); return; }

    var tabBtn = target.closest('.trainer-tabs .tab-btn');
    if (tabBtn) { state.trainerTab = tabBtn.getAttribute('data-tab'); renderTrainer(); return; }

    var kbTab = target.closest('[data-kbtab]');
    if (kbTab) { state.kb.tab = kbTab.getAttribute('data-kbtab'); state.kb.faqLimit = 40; state.kb.artLimit = 60; renderWissen(); return; }

    var kbLang = target.closest('[data-kblang]');
    if (kbLang) { state.kb.lang = kbLang.getAttribute('data-kblang'); renderWissen(); return; }

    var actioner = target.closest('[data-action]');
    if (!actioner) return;
    var action = actioner.getAttribute('data-action');
    var id = actioner.getAttribute('data-id');

    if (action === 'search-open') { openSearch(); return; }
    if (action === 'search-close') { closeSearch(); return; }
    if (action === 'search-jump') { navigateSearch(searchHits[parseInt(actioner.getAttribute('data-idx'), 10) || 0]); return; }
    if (action === 'progress-export') { exportProgress(); return; }
    if (action === 'progress-import') { pickProgressFile(); return; }
    if (action === 'check-update') { showToast('正在刷新…'); location.reload(); return; }

    if (action === 'filter-products') { state.productFilter = actioner.getAttribute('data-cat'); renderProducts(); return; }
    if (action === 'toggle-product') {
      var card = actioner.closest('.product-card');
      if (!card) return;
      var detail = card.querySelector('.product-card__detail');
      var open = card.classList.toggle('is-open');
      if (detail) detail.style.display = open ? '' : 'none';
      return;
    }
    if (action === 'dash-reveal') {
      var zh = $('.keyphrase__zh', actioner.closest('.panel__body'));
      if (zh) zh.style.display = (zh.style.display === 'none') ? '' : 'none';
      return;
    }
    if (action === 'dash-new-term') { state.dash.term = randItem(DATA.glossary); renderDashboard(); return; }
    if (action === 'dash-new-scenario') { state.dash.scenario = randItem(DATA.scenarios); renderDashboard(); return; }
    if (action === 'dash-open-scenario') { openScenario(id); return; }

    if (action === 'flash-flip') { flash.flipped = !flash.flipped; renderTrainer(); return; }
    if (action === 'flash-known') {
      var cur = flashCurrent();
      if (cur) { markMastered(cur.de); flash.known += 1; }
      flashAdvance();
      renderChip();
      renderTrainer();
      return;
    }
    if (action === 'flash-again') {
      var cur2 = flashCurrent();
      if (cur2) { flash.again.push(cur2); unmarkMastered(cur2.de); }
      flashAdvance();
      renderChip();
      renderTrainer();
      return;
    }
    if (action === 'flash-next') { flashAdvance(); renderTrainer(); return; }
    if (action === 'flash-prev') {
      flash.idx = Math.max(0, flash.idx - 1);
      flash.flipped = false;
      renderTrainer();
      return;
    }
    if (action === 'flash-restart') {
      buildFlashDeck(flash.again && flash.again.length ? flash.again.slice() : flashList());
      renderTrainer();
      return;
    }
    if (action === 'flash-unmastered') {
      flash.only = true;
      renderTrainer();
      return;
    }

    if (action === 'scenario-toggle') {
      state.scenarioOpen = (state.scenarioOpen === id) ? null : id;
      renderTrainer();
      var opened = $('.scenario-item[data-id="' + id + '"]');
      if (opened && opened.scrollIntoView) opened.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (action === 'scenario-done') { toggleScenarioDone(id); renderChip(); renderTrainer(); return; }
    if (action === 'scenario-trans') {
      var item = actioner.closest('.scenario-item');
      if (item) {
        $all('.bubble__zh', item).forEach(function (n) { n.style.display = (n.style.display === 'none') ? '' : 'none'; });
      }
      return;
    }

    if (action === 'phrase-toggle') {
      var group = actioner.closest('.phrase-group');
      if (!group) return;
      var body = group.querySelector('.phrase-group__body');
      var isOpen = group.classList.toggle('is-open');
      if (body) body.style.display = isOpen ? '' : 'none';
      return;
    }

    if (action === 'quiz-start' || action === 'quiz-restart') { startQuiz(); return; }
    if (action === 'quiz-option') { pickQuizOption(parseInt(actioner.getAttribute('data-idx'), 10)); return; }
    if (action === 'quiz-next') { nextQuiz(); return; }

    if (action === 'open-wissen') { state.kb.tab = 'faq'; setView('wissen'); return; }
    if (action === 'open-wissen-faq') {
      var f = randItem(KB.faq || []);
      state.kb.tab = 'faq';
      state.kb.q = '';
      if (f) state.kb.revealed[f.id] = true;
      setView('wissen');
      return;
    }
    if (action === 'kb-import') { pickKbFile(); return; }
    if (action === 'kb-export') { kbExport(); return; }
    if (action === 'kb-reveal') {
      if (state.kb.revealed[id]) delete state.kb.revealed[id]; else state.kb.revealed[id] = true;
      renderWissen();
      return;
    }
    if (action === 'kb-done') { toggleKbDone(id); renderChip(); renderWissen(); return; }
    if (action === 'kb-chip') {
      state.kb.q = actioner.getAttribute('data-q') || '';
      state.kb.faqLimit = 40;
      state.kb.artLimit = 60;
      var chipInput = $('#kb-search');
      if (chipInput) chipInput.value = state.kb.q;
      renderWissen();
      return;
    }
    if (action === 'kb-faq-more') {
      state.kb.faqLimit = (state.kb.faqLimit || 40) + 40;
      renderWissen();
      return;
    }
    if (action === 'kb-art-more') {
      state.kb.artLimit = (state.kb.artLimit || 60) + 60;
      renderWissen();
      return;
    }
    if (action === 'kb-article') {
      if (state.kb.revealed[id]) delete state.kb.revealed[id]; else state.kb.revealed[id] = true;
      renderWissen();
      return;
    }
  }

  document.addEventListener('keydown', function (e) {
    if (state.view !== 'trainer' || state.trainerTab !== 'flashcards') return;
    var tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if (flash.finished) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); flashAdvance(); renderTrainer(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); flash.idx = Math.max(0, flash.idx - 1); flash.flipped = false; renderTrainer(); }
    else if (e.key === ' ') { e.preventDefault(); flash.flipped = !flash.flipped; renderTrainer(); }
    else if (e.key === 'k' || e.key === 'K') {
      var cur = flashCurrent();
      if (cur) { markMastered(cur.de); flash.known += 1; }
      flashAdvance(); renderChip(); renderTrainer();
    }
    else if (e.key === 'a' || e.key === 'A') {
      var c2 = flashCurrent();
      if (c2) { flash.again.push(c2); unmarkMastered(c2.de); }
      flashAdvance(); renderTrainer();
    }
  });

  /* ---------------- v4.8 体验增强 ---------------- */
  var VIEW_KEYS = ['dashboard', 'products', 'skills', 'trainer', 'quiz', 'wissen'];

  function guideSeen() {
    try { return localStorage.getItem('solaxSeenGuide') === '1'; } catch (e) { return true; }
  }

  function dismissGuide() {
    try { localStorage.setItem('solaxSeenGuide', '1'); } catch (e) {}
    var g = document.getElementById('first-guide');
    if (g && g.parentNode) g.parentNode.removeChild(g);
    showToast('引导已关闭，可用键盘 1–6 切页 · Esc 清理');
  }

  function ensureGuide(host) {
    if (!host || guideSeen()) return;
    var card = el('section', 'guide-card');
    card.id = 'first-guide';
    var head = el('div', 'guide-card__head');
    append(head, txt('strong', '', '第一次来？四步上手'), txt('span', 'muted', 'Übersicht · 4 Schritte'));
    var list = el('ol', 'guide-card__list');
    ['先看 Produkte：认识 X1/X3 与电池型号（编号和参数都有中德对照）',
     '去 Deutsch-Training 练闪卡：一天 10 张，K = 已掌握，A = 再来',
     '做 Prüfung：24 题小测，错了看解析',
     '最后刷 Wissen：用客户原话搜 FAQ，直接背德语回答'
    ].forEach(function (t) { list.appendChild(txt('li', '', t)); });
    var acts = el('div', 'guide-card__actions');
    var go = el('button', 'btn btn--sm');
    go.type = 'button';
    go.textContent = '开始：看产品';
    go.setAttribute('data-view', 'products');
    go.setAttribute('data-action', 'guide-go');
    var close = el('button', 'btn btn--sm btn--ghost');
    close.type = 'button';
    close.textContent = '知道了';
    close.setAttribute('data-action', 'guide-close');
    append(acts, go, close);
    append(card, head, list, acts);
    host.insertBefore(card, host.firstChild);
  }

  function ensureSearchClear() {
    var input = document.getElementById('kb-search');
    if (!input || document.getElementById('kb-search-clear')) return;
    var wrap = document.createElement('span');
    wrap.className = 'kb-searchwrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'kb-search-clear';
    btn.className = 'kb-search__clear';
    btn.setAttribute('aria-label', '清空搜索');
    btn.textContent = '×';
    btn.addEventListener('click', function () {
      input.value = '';
      state.kb.q = '';
      renderWissen();
      input.focus();
    });
    wrap.appendChild(btn);
  }

  function syncSearchClear() {
    var btn = document.getElementById('kb-search-clear');
    var input = document.getElementById('kb-search');
    if (!btn) return;
    btn.hidden = !(input && input.value);
  }

  function shortcutTarget(e) {
    var t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      var input = document.getElementById('kb-search');
      if (input && document.activeElement === input && input.value) {
        input.value = ''; state.kb.q = ''; renderWissen();
      } else if (input && input.value) {
        input.value = ''; state.kb.q = ''; renderWissen();
      }
      if (typeof aiAbort === 'function') {}
      return;
    }
    if (shortcutTarget(e)) return;
    if (e.key === '/') {
      e.preventDefault();
      if (state.view !== 'wissen') setView('wissen');
      var input2 = document.getElementById('kb-search');
      if (input2) { input2.focus(); input2.select && input2.select(); }
      return;
    }
    if (/^[1-6]$/.test(e.key)) {
      var name = VIEW_KEYS[Number(e.key) - 1];
      if (name) { e.preventDefault(); setView(name); }
    }
  });

  function handleInput(e) {
    var t = e.target;
    if (t && t.id === 'search-input') { renderSearchResults(t.value); return; }
    if (t && t.id === 'kb-search') { state.kb.q = t.value; state.kb.faqLimit = 40; state.kb.artLimit = 60; renderWissen(); }
  }

  function handleChange(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    if (t.hasAttribute('data-skill-check')) { onSkillCheck(t); return; }
    if (t.hasAttribute('data-flash-cat')) { flash.cat = t.value; flash.pos = 0; flash.flipped = false; renderTrainer(); return; }
    if (t.hasAttribute('data-flash-only')) { flash.only = t.checked; flash.pos = 0; flash.flipped = false; renderTrainer(); return; }
  }

  function handleKey(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.classList && t.classList.contains('flashcard')) { e.preventDefault(); flash.flipped = !flash.flipped; renderTrainer(); }
  }


  /* =========================================================================
     v5.0：全局搜索 / 进度备份 / 版本卡
     ========================================================================= */
  var searchHits = [];
  var searchActive = -1;
  var searchIndexCache = null;

  function foldSearch(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 'ss')
      .replace(/\s+/g, ' ').trim();
  }

  function buildSearchIndex() {
    if (searchIndexCache) return searchIndexCache;
    var idx = [];
    (KB.faq || []).forEach(function (f) {
      var tags = f.tags || {};
      var tagText = [].concat(tags.de || [], tags.zh || [], tags.en || []).join(' ');
      idx.push({
        type: 'FAQ', view: 'faq', id: f.id,
        title: f.q_zh || f.id,
        sub: String(f.a_de || '').slice(0, 90),
        hay: foldSearch([f.id, f.q_zh, tagText, f.a_de, f.a_zh].join(' '))
      });
    });
    (KB.articles || []).forEach(function (a) {
      var title = a.title || a.id;
      idx.push({
        type: 'Artikel', view: 'articles', id: a.id,
        title: title,
        sub: String(a.text || '').slice(0, 90),
        hay: foldSearch([title, a.text, a.category, a.kind].join(' '))
      });
    });
    (DATA.glossary || []).forEach(function (g) {
      idx.push({
        type: '术语', view: 'glossary', id: g.de,
        title: g.de,
        sub: g.zh || '',
        hay: foldSearch([g.de, g.zh, g.category, g.example].join(' '))
      });
    });
    searchIndexCache = idx;
    return idx;
  }

  function searchOverlay() { return document.getElementById('search-overlay'); }
  function searchInput() { return document.getElementById('search-input'); }
  function searchResultsHost() { return document.getElementById('search-results'); }

  function openSearch() {
    var ov = searchOverlay();
    if (!ov) return;
    ov.hidden = false;
    document.body.classList.add('is-searching');
    renderSearchResults('');
    var inp = searchInput();
    if (inp) { inp.value = ''; inp.focus(); }
  }

  function closeSearch() {
    var ov = searchOverlay();
    if (!ov) return;
    ov.hidden = true;
    document.body.classList.remove('is-searching');
    searchActive = -1;
    var host = searchResultsHost();
    if (host) clear(host);
  }

  function runSearch(q) {
    var fq = foldSearch(q);
    if (!fq) return [];
    var tokens = fq.split(' ').filter(Boolean);
    var all = buildSearchIndex();
    var out = [];
    for (var i = 0; i < all.length && out.length < 24; i++) {
      var hit = true;
      for (var t = 0; t < tokens.length; t++) {
        if (all[i].hay.indexOf(tokens[t]) === -1) { hit = false; break; }
      }
      if (hit) out.push(all[i]);
    }
    return out;
  }

  function markActiveSearch() {
    var host = searchResultsHost();
    if (!host) return;
    $all('.search-result', host).forEach(function (node, i) {
      node.classList.toggle('is-active', i === searchActive);
      if (i === searchActive && node.scrollIntoView) node.scrollIntoView({ block: 'nearest' });
    });
  }

  function renderSearchResults(q) {
    var host = searchResultsHost();
    if (!host) return;
    clear(host);
    searchHits = runSearch(q);
    searchActive = searchHits.length ? 0 : -1;
    if (!String(q).trim()) {
      host.appendChild(txt('p', 'search-empty muted', '输入关键词：故障码（F17）、产品（T30）、德语词（Netzfehler）或中文（电池不充电）。'));
      return;
    }
    if (!searchHits.length) {
      host.appendChild(txt('p', 'search-empty muted', '没有匹配结果。试试更短的关键词，或到 Wissen 页用筛选浏览。'));
      return;
    }
    searchHits.forEach(function (hit, i) {
      var row = el('button', 'search-result');
      row.type = 'button';
      row.setAttribute('data-action', 'search-jump');
      row.setAttribute('data-idx', String(i));
      var head = el('span', 'search-result__head');
      append(head,
        txt('span', 'search-result__type', hit.type),
        txt('strong', 'search-result__title', hit.title));
      row.appendChild(head);
      if (hit.sub) row.appendChild(txt('span', 'search-result__sub', hit.sub));
      host.appendChild(row);
    });
    markActiveSearch();
  }

  function navigateSearch(hit) {
    if (!hit) return;
    closeSearch();
    state.kb.tab = hit.view;
    state.kb.faqLimit = 40;
    state.kb.artLimit = 60;
    var inp = document.getElementById('kb-search');
    if (hit.view === 'glossary') {
      state.kb.q = hit.title;
    } else {
      state.kb.q = (searchInput() && searchInput().value) || '';
    }
    if (inp) inp.value = state.kb.q;
    setView('wissen');
  }

  function mergeProgress(p) {
    function union(a, b) {
      var out = a.slice();
      (b || []).forEach(function (x) { if (out.indexOf(x) === -1) out.push(x); });
      return out;
    }
    if (Array.isArray(p.mastered)) progress.mastered = union(progress.mastered, p.mastered);
    if (Array.isArray(p.doneScenarios)) progress.doneScenarios = union(progress.doneScenarios, p.doneScenarios);
    if (Array.isArray(p.kbDone)) progress.kbDone = union(progress.kbDone, p.kbDone);
    if (p.skillChecks && typeof p.skillChecks === 'object') {
      Object.keys(p.skillChecks).forEach(function (k) { if (p.skillChecks[k]) progress.skillChecks[k] = true; });
    }
    if (typeof p.quizBest === 'number' && p.quizBest > progress.quizBest) progress.quizBest = p.quizBest;
    if (typeof p.quizAttempts === 'number') progress.quizAttempts = Math.max(progress.quizAttempts || 0, p.quizAttempts);
    if (Array.isArray(p.kbCustom)) {
      p.kbCustom.forEach(function (item) {
        if (!item || !item.id) return;
        var exists = progress.kbCustom.some(function (x) { return x && x.id === item.id; });
        if (!exists) progress.kbCustom.push(item);
      });
    }
  }

  function exportProgress() {
    var payload = { app: 'solax-service-trainer', version: SITE_VERSION, exportedAt: new Date().toISOString(), progress: progress };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'solax-progress-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a); }, 0);
    showToast('已导出进度文件，保存好它（换电脑导入即可）');
  }

  function pickProgressFile() {
    var input = document.getElementById('progress-file-input');
    if (!input) {
      input = document.createElement('input');
      input.type = 'file';
      input.id = 'progress-file-input';
      input.accept = '.json,application/json';
      input.hidden = true;
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        input.value = '';
        if (!f) return;
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var raw = JSON.parse(String(reader.result || '{}'));
            var p = raw && raw.progress && typeof raw.progress === 'object' ? raw.progress : raw;
            if (!p || typeof p !== 'object') throw new Error('格式不正确');
            mergeProgress(p);
            saveProgress();
            renderChip();
            renderDashboard();
            showToast('进度已导入并合并');
          } catch (err) {
            showToast('导入失败：' + err.message);
          }
        };
        reader.onerror = function () { showToast('读取文件失败'); };
        reader.readAsText(f, 'utf-8');
      });
      document.body.appendChild(input);
    }
    input.click();
  }

  function renderAboutPanel() {
    var panel = el('section', 'panel version-card');
    var head = el('div', 'panel__head');
    append(head, txt('h2', 'panel__title', '关于 · 版本与进度备份'),
      txt('span', 'muted', 'Version ' + SITE_VERSION));
    var body = el('div', 'panel__body');
    var row = el('div', 'version-card__row');
    var exp = el('button', 'btn btn--sm');
    exp.type = 'button'; exp.setAttribute('data-action', 'progress-export'); exp.textContent = '导出进度 JSON';
    var imp = el('button', 'btn btn--sm btn--ghost');
    imp.type = 'button'; imp.setAttribute('data-action', 'progress-import'); imp.textContent = '导入进度';
    var refresh = el('button', 'btn btn--sm btn--ghost');
    refresh.type = 'button'; refresh.setAttribute('data-action', 'check-update'); refresh.textContent = '刷新到最新版';
    append(row, exp, imp, refresh);
    var notes = el('ul', 'version-card__notes');
    UPDATE_NOTES.forEach(function (n) { notes.appendChild(txt('li', '', n)); });
    var tip = txt('p', 'version-card__tip muted',
      '换电脑或清缓存前先「导出进度」；到新机器「导入进度」即可恢复术语、场景、测验、已练 FAQ。');
    append(body, row, notes, tip);
    append(panel, head, body);
    return panel;
  }

  /* v5.0：Ctrl+K 全局搜索 + 弹层键盘 */
  function globalSearchKeys(e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      openSearch();
      return;
    }
    var ov = document.getElementById('search-overlay');
    if (!ov || ov.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); return; }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (searchHits.length) { searchActive = (searchActive + 1) % searchHits.length; markActiveSearch(); }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (searchHits.length) { searchActive = (searchActive - 1 + searchHits.length) % searchHits.length; markActiveSearch(); }
      return;
    }
    if (e.key === 'Enter') {
      if (searchActive >= 0 && searchHits[searchActive]) { e.preventDefault(); navigateSearch(searchHits[searchActive]); }
      return;
    }
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    if (!DATA) {
      var root = $('#view-root');
      if (root) {
        var box = el('div', 'empty-state');
        box.textContent = 'data.js 未加载：请确认 data.js 与 app.js 在同一目录，且 <script src="data.js"> 在 app.js 之前。';
        root.appendChild(box);
      }
      return;
    }
    pickDash();
    document.addEventListener('click', handleClick);
    document.addEventListener('change', handleChange);
    document.addEventListener('input', handleInput);
    document.addEventListener('keydown', handleKey);
    document.addEventListener('keydown', globalSearchKeys);
    window.addEventListener('hashchange', function () {
      var name = (location.hash || '').replace('#', '');
      if (VIEWS.indexOf(name) !== -1 && name !== state.view) setView(name);
    });
    mergeKbCustom();
    renderChip();
    var initial = (location.hash || '').replace('#', '');
    setView(VIEWS.indexOf(initial) !== -1 ? initial : 'dashboard');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
