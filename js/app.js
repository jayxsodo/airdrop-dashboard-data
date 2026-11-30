/* ===== 空投监控看板 =====
 * 数据三级回落：托管 raw 链接 fetch → localStorage 缓存 → 内置种子数据
 * 所有时间字符串均为北京时间（Asia/Shanghai），展示原样，不做时区换算。
 */
(function () {
  'use strict';

  var DATA_URL_PROJECTS = 'https://raw.githubusercontent.com/jayxsodo/airdrop-dashboard-data/main/projects.json';
  var DATA_URL_SOURCES = 'https://raw.githubusercontent.com/jayxsodo/airdrop-dashboard-data/main/sources.json';

  var LS_PROJECTS = 'airdrop.projects.v1';
  var LS_SOURCES = 'airdrop.sources.v1';
  var LS_UPDATED = 'airdrop.updatedAt.v1';

  var STATUS_ORDER = ['doing', 'waiting_user', 'waiting', 'new', 'done'];
  var STATUS_LABEL = {
    doing: '进行中',
    waiting_user: '等我操作',
    waiting: '等待中',
    new: '新线索',
    done: '已完成'
  };
  var PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };
  var FILTERS = [
    { key: 'all', label: '全部' },
    { key: 'doing', label: '进行中' },
    { key: 'waiting_user', label: '等我操作' },
    { key: 'waiting', label: '等待中' },
    { key: 'new', label: '新线索' },
    { key: 'done', label: '已完成' }
  ];
  var KIND_LABEL = {
    daily: '每日', mint: '铸造', tge: 'TGE', reminder: '提醒', deadline: '截止', tbc: '待公布'
  };
  var LEAD_STATUS_LABEL = {
    new: '新线索', checked: '已核查', doing: '在做', skipped: '已跳过'
  };

  var state = {
    projects: [],
    sources: [],
    view: 'projects',        // 'projects' | 'sources'
    selectedId: null,
    filter: 'all',
    search: '',
    dataSource: 'loading'    // 'loading' | 'live' | 'offline' | 'seed'
  };

  /* ---------- 工具 ---------- */
  function $(sel) { return document.querySelector(sel); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { t.classList.add('hidden'); }, 2600);
  }

  /* 北京时间（UTC+8，无夏令时）辅助：把北京墙钟时间解析成 UTC 毫秒 */
  function beijingToTs(y, mo, d, h, mi) {
    return Date.UTC(y, mo - 1, d, h || 0, mi || 0) - 8 * 3600 * 1000;
  }
  function beijingNowParts() {
    var now = new Date();
    var utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    var b = new Date(utcMs + 8 * 3600 * 1000);
    return { y: b.getUTCFullYear(), mo: b.getUTCMonth() + 1, d: b.getUTCDate(), h: b.getUTCHours(), mi: b.getUTCMinutes() };
  }

  /* 解析 deadlines 里的 at_cst 字符串。
   * 返回 { ts: 一次性时间戳|null, daily: 是否每日循环, raw: 原始字符串 } */
  function parseDeadline(atCst) {
    var raw = String(atCst || '');
    var daily = false;
    var m;
    if ((m = raw.match(/^每天\s*(\d{1,2}):(\d{2})/))) {
      daily = true;
      return { ts: null, daily: { h: +m[1], mi: +m[2] }, raw: raw };
    }
    if (raw.indexOf('每天') === 0) {
      daily = true;
      return { ts: null, daily: { h: 0, mi: 0 }, raw: raw };
    }
    if ((m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/))) {
      return {
        ts: beijingToTs(+m[1], +m[2], +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0),
        daily: false,
        raw: raw
      };
    }
    return { ts: null, daily: false, raw: raw };
  }

  /* 下一次发生时间（毫秒）。一次性的直接返回其时间（可能已过期）；每日的返回未来最近一次。 */
  function nextOccurrence(parsed, nowMs) {
    if (parsed.daily) {
      var b = beijingNowParts();
      var ts = beijingToTs(b.y, b.mo, b.d, parsed.daily.h, parsed.daily.mi);
      if (ts <= nowMs) ts += 24 * 3600 * 1000;
      return ts;
    }
    return parsed.ts; // 可能为 null 或过去的时间
  }

  function isUrgent(ts, nowMs) {
    if (ts == null) return false;
    if (ts < nowMs) return true; // 逾期
    var nowB = beijingNowParts();
    var t = new Date(ts + 8 * 3600 * 1000); // 转回北京墙钟取日期
    return t.getUTCFullYear() === nowB.y && (t.getUTCMonth() + 1) === nowB.mo && t.getUTCDate() === nowB.d; // 今天
  }

  function fmtTs(ts) {
    if (ts == null) return '';
    var b = new Date(ts + 8 * 3600 * 1000);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return b.getUTCFullYear() + '-' + p(b.getUTCMonth() + 1) + '-' + p(b.getUTCDate()) +
      ' ' + p(b.getUTCHours()) + ':' + p(b.getUTCMinutes());
  }

  /* 项目最近截止日（用于排序与列表展示） */
  function nearestDeadline(p, nowMs) {
    var best = null;
    (p.deadlines || []).forEach(function (d) {
      var parsed = parseDeadline(d.at_cst);
      var ts = nextOccurrence(parsed, nowMs);
      if (best == null || (ts != null && (best.ts == null || ts < best.ts))) {
        best = { ts: ts, raw: d.at_cst, kind: d.kind };
      }
    });
    return best || { ts: null, raw: '', kind: '' };
  }

  /* ---------- 数据加载 ---------- */
  function fetchJson(url) {
    return fetch(url + '?v=' + Date.now(), { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
  }

  function saveCache(projects, sources, updatedAt) {
    try {
      if (projects) localStorage.setItem(LS_PROJECTS, JSON.stringify({ data: projects, savedAt: new Date().toISOString() }));
      if (sources) localStorage.setItem(LS_SOURCES, JSON.stringify({ data: sources, savedAt: new Date().toISOString() }));
      localStorage.setItem(LS_UPDATED, updatedAt || new Date().toISOString());
    } catch (e) { /* localStorage 不可用时静默跳过 */ }
  }

  function loadCache() {
    try {
      var p = JSON.parse(localStorage.getItem(LS_PROJECTS) || 'null');
      var s = JSON.parse(localStorage.getItem(LS_SOURCES) || 'null');
      var u = localStorage.getItem(LS_UPDATED) || null;
      if (p && p.data && s && s.data) return { projects: p.data, sources: s.data, updatedAt: u };
    } catch (e) { /* ignore */ }
    return null;
  }

  function setBanner(mode, text) {
    var b = $('#status-banner');
    if (!text) { b.classList.add('hidden'); return; }
    b.className = 'status-banner ' + mode;
    b.textContent = text;
    b.classList.remove('hidden');
  }

  function setUpdatedText() {
    var src = state.projects && state.projects.updated_at;
    var cached = null;
    try { cached = localStorage.getItem(LS_UPDATED); } catch (e) {}
    var t = src || cached;
    $('#data-updated').textContent = t ? ('数据更新于 ' + t) : '数据更新于 —';
  }

  function applyData(projects, sources, mode, updatedAtText) {
    state.projects = projects || { projects: [] };
    state.sources = sources || { sources: [] };
    state.dataSource = mode;
    setUpdatedText();
    if (mode === 'live') {
      setBanner('', '');
      saveCache(state.projects, state.sources, state.projects.updated_at);
    } else if (mode === 'offline') {
      var u = '';
      try { u = localStorage.getItem(LS_UPDATED) || ''; } catch (e) {}
      setBanner('offline', '⚠ 离线缓存 — 无法拉取最新数据，当前为上次缓存（更新于 ' + (u || '未知时间') + '）');
    } else if (mode === 'seed') {
      var su = (state.projects && state.projects.updated_at) || '';
      setBanner('seed', '⚠ 内置种子数据 — 无网络且无本地缓存，显示内置种子（' + su + '）');
    }
    renderAll();
  }

  function loadData(manual) {
    var btn = $('#refresh-btn');
    var mbtn = $('#mobile-refresh-btn');
    if (!manual) setBanner('', '正在拉取最新数据…');
    btn.disabled = true; mbtn.disabled = true;
    btn.textContent = '拉取中…';

    function done() { btn.disabled = false; mbtn.disabled = false; btn.textContent = '刷新数据'; }

    return Promise.all([fetchJson(DATA_URL_PROJECTS), fetchJson(DATA_URL_SOURCES)])
      .then(function (res) {
        applyData(res[0], res[1], 'live');
        if (manual) toast('已拉取最新数据');
        done();
      })
      .catch(function () {
        var cache = loadCache();
        if (cache) {
          applyData(cache.projects, cache.sources, 'offline');
          if (manual) toast('拉取失败，已回落到离线缓存');
        } else {
          applyData(window.SEED_PROJECTS, window.SEED_SOURCES, 'seed');
          if (manual) toast('拉取失败且无缓存，已显示内置种子数据');
        }
        done();
      });
  }

  /* ---------- 今日待做（未来 48h） ---------- */
  function collectTodos(nowMs) {
    var items = [];
    (state.projects.projects || []).forEach(function (p) {
      (p.deadlines || []).forEach(function (d) {
        var parsed = parseDeadline(d.at_cst);
        var ts = nextOccurrence(parsed, nowMs);
        if (ts == null) return;
        // 窗口：过去 24 小时内（逾期未久）到未来 48 小时；更早的过期条目不再出现
        if (ts <= nowMs + 48 * 3600 * 1000 && ts >= nowMs - 24 * 3600 * 1000) {
          items.push({ project: p, label: d.label, raw: d.at_cst, kind: d.kind, ts: ts, urgent: isUrgent(ts, nowMs) });
        }
      });
    });
    items.sort(function (a, b) { return a.ts - b.ts; });
    return items;
  }

  /* 今日待做按项目分组：左侧一个项目只占一行，多个提醒/任务点进去在右侧详情“关键时间节点”里看全。 */
  function groupTodosByProject(items) {
    var groups = [];
    var byId = {};
    items.forEach(function (it) {
      var g = byId[it.project.id];
      if (!g) {
        g = { project: it.project, items: [], nearest: it.ts, urgent: false };
        byId[it.project.id] = g;
        groups.push(g);
      }
      g.items.push(it);
      if (it.ts < g.nearest) g.nearest = it.ts;
      if (it.urgent) g.urgent = true;
    });
    groups.sort(function (a, b) { return a.nearest - b.nearest; });
    return groups;
  }

  function renderTodos() {
    var nowMs = Date.now();
    var items = collectTodos(nowMs);
    var el = $('#today-list');
    if (!items.length) {
      el.innerHTML = '<div class="empty-note">未来 48 小时内没有待办</div>';
      return;
    }
    var groups = groupTodosByProject(items);
    el.innerHTML = groups.map(function (g) {
      var first = g.items[0];
      var extra = g.items.length > 1 ? ' · 另有 ' + (g.items.length - 1) + ' 项' : '';
      return '<div class="today-item' + (g.urgent ? ' urgent' : '') + '" data-id="' + esc(g.project.id) + '">' +
        '<div class="t-top"><span class="t-time num">' + esc(fmtTs(g.nearest)) + '</span>' +
        '<span class="t-proj">' + esc(g.project.name) + '</span>' +
        (g.items.length > 1 ? '<span class="t-count">' + g.items.length + ' 项</span>' : '') + '</div>' +
        '<div class="t-label">' + esc(first.label) + esc(extra) + '</div>' +
        '</div>';
    }).join('');
    el.querySelectorAll('.today-item').forEach(function (node) {
      node.addEventListener('click', function () {
        selectProject(node.getAttribute('data-id'));
        closeDrawer();
      });
    });
  }

  /* ---------- 左侧列表 ---------- */
  function renderFilters() {
    var bar = $('#filter-bar');
    bar.innerHTML = FILTERS.map(function (f) {
      return '<button class="filter-chip' + (state.filter === f.key ? ' active' : '') + '" data-filter="' + f.key + '">' + f.label + '</button>';
    }).join('');
    bar.querySelectorAll('.filter-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.filter = chip.getAttribute('data-filter');
        renderFilters();
        renderProjectList();
      });
    });
  }

  function filteredProjects() {
    var nowMs = Date.now();
    var q = state.search.trim().toLowerCase();
    var list = (state.projects.projects || []).filter(function (p) {
      if (state.filter !== 'all' && p.status !== state.filter) return false;
      if (q && String(p.name).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    list.forEach(function (p) { p._nearest = nearestDeadline(p, nowMs); });
    list.sort(function (a, b) {
      var pa = PRIORITY_ORDER[a.priority] != null ? PRIORITY_ORDER[a.priority] : 3;
      var pb = PRIORITY_ORDER[b.priority] != null ? PRIORITY_ORDER[b.priority] : 3;
      if (pa !== pb) return pa - pb;
      var ta = a._nearest.ts == null ? Infinity : a._nearest.ts;
      var tb = b._nearest.ts == null ? Infinity : b._nearest.ts;
      return ta - tb;
    });
    return list;
  }

  function renderProjectList() {
    var list = filteredProjects();
    var el = $('#project-list');
    $('#project-count').textContent = '共 ' + (state.projects.projects || []).length + ' 个项目';
    if (!list.length) {
      el.innerHTML = '<div class="empty-note" style="padding:14px 8px">没有匹配的项目</div>';
      return;
    }
    var html = '';
    STATUS_ORDER.forEach(function (st) {
      var group = list.filter(function (p) { return p.status === st; });
      if (!group.length) return;
      html += '<div class="group-title"><span class="status-dot ' + st + '"></span>' + STATUS_LABEL[st] +
        ' <span class="count muted">' + group.length + '</span></div>';
      group.forEach(function (p) {
        var urgent = p._nearest.ts != null && isUrgent(p._nearest.ts, Date.now());
        html += '<div class="proj-row' + (state.selectedId === p.id ? ' selected' : '') + '" data-id="' + esc(p.id) + '" role="option">' +
          '<span class="status-dot ' + esc(p.status) + '"></span>' +
          '<div class="proj-main">' +
            '<div class="proj-name-row"><span class="proj-name">' + esc(p.name) + '</span>' +
            (p._nearest.raw ? '<span class="proj-deadline num' + (urgent ? ' urgent' : '') + '">' + esc(p._nearest.raw) + '</span>' : '') +
            '</div>' +
            '<div class="proj-sub">' + esc(p.chain) + '</div>' +
            '<div class="progress-track"><div class="progress-fill" style="width:' + Math.max(0, Math.min(100, p.progress_pct || 0)) + '%"></div></div>' +
          '</div></div>';
      });
    });
    el.innerHTML = html;
    el.querySelectorAll('.proj-row').forEach(function (row) {
      row.addEventListener('click', function () {
        selectProject(row.getAttribute('data-id'));
        closeDrawer();
      });
    });
  }

  /* ---------- 右侧详情 ---------- */
  function findProject(id) {
    return (state.projects.projects || []).filter(function (p) { return p.id === id; })[0];
  }

  function selectProject(id) {
    state.selectedId = id;
    state.view = 'projects';
    renderProjectList();
    renderDetail();
    $('#sources-btn').classList.remove('btn-primary');
    $('#sources-btn').classList.add('btn-block');
    window.scrollTo({ top: 0 });
    $('#main').scrollTop = 0;
  }

  function linkBtn(url, label) {
    if (!url) return '';
    return '<a class="link-btn" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + '</a>';
  }

  function renderDetail() {
    var el = $('#detail');
    var p = findProject(state.selectedId);
    if (!p) {
      el.innerHTML = '<div class="empty-state"><p class="empty-big">从左侧选择一个项目</p><p class="muted">或点击「信息源」查看线索来源</p></div>';
      return;
    }
    var nowMs = Date.now();

    /* 1. 概览 */
    var overview =
      '<section class="card"><h2>概览</h2>' +
      '<h1 class="detail-title">' + esc(p.name) + '</h1>' +
      '<div class="tag-row">' +
        '<span class="tag">' + esc(p.category) + '</span>' +
        '<span class="tag">' + esc(p.chain) + '</span>' +
        '<span class="tag status-tag st-' + esc(p.status) + '">' + esc(STATUS_LABEL[p.status] || p.status) + '</span>' +
        '<span class="tag">优先级 ' + esc(p.priority) + '</span>' +
      '</div>' +
      '<dl class="kv">' +
        '<dt>成本</dt><dd>' + esc(p.cost) + '</dd>' +
        '<dt>价值判断</dt><dd>' + esc(p.verdict) + '</dd>' +
        '<dt>简介</dt><dd>' + esc(p.summary) + '</dd>' +
      '</dl>' +
      '<div class="link-row">' +
        linkBtn(p.links && p.links.website, '官网') +
        linkBtn(p.links && p.links.x && p.links.x.indexOf('http') === 0 ? p.links.x : (p.links && p.links.x ? 'https://x.com/' + p.links.x.replace(/^@/, '') : ''), 'X') +
      '</div>' +
      '</section>';

    /* 2. 怎么做 */
    var steps = (p.steps || []).map(function (s) {
      var owner = s.owner === 'user' ? '<span class="owner-badge user">需我本人做</span>'
        : s.owner === 'muse' ? '<span class="owner-badge muse">Muse 代做</span>'
        : '<span class="owner-badge">' + esc(s.owner) + '</span>';
      return '<li class="step-item' + (s.done ? ' done' : '') + '">' +
        '<span class="step-check">' + (s.done ? '✓' : '') + '</span>' +
        '<span class="step-title">' + esc(s.title) + '</span>' + owner + '</li>';
    }).join('');
    var howto = '<section class="card"><h2>怎么做</h2>' +
      (steps ? '<ul class="step-list">' + steps + '</ul>' : '<div class="empty-note">暂无步骤</div>') +
      '</section>';

    /* 3. 进度 */
    var progress = '<section class="card"><h2>进度</h2>' +
      '<div class="progress-big">' +
        '<div class="progress-track"><div class="progress-fill" style="width:' + Math.max(0, Math.min(100, p.progress_pct || 0)) + '%"></div></div>' +
        '<span class="progress-num num">' + esc(p.progress_pct != null ? p.progress_pct + '%' : '—') + '</span>' +
      '</div>' +
      '<div class="progress-label">' + esc(p.progress_label) + '</div>' +
      '<div class="disclaimer">数字以 Muse 上次更新为准，非实时。</div>' +
      '</section>';

    /* 4. 关键时间节点 */
    var dl = (p.deadlines || []).map(function (d) {
      var parsed = parseDeadline(d.at_cst);
      var ts = nextOccurrence(parsed, nowMs);
      var urgent = isUrgent(ts, nowMs);
      return '<li class="deadline-item' + (urgent ? ' urgent' : '') + '">' +
        '<span class="d-label">' + esc(d.label) + '</span>' +
        '<span class="kind-badge">' + esc(KIND_LABEL[d.kind] || d.kind) + '</span>' +
        '<span class="d-time num">' + esc(d.at_cst) + '</span>' +
        '</li>';
    }).join('');
    var deadlines = '<section class="card"><h2>关键时间节点</h2>' +
      (dl ? '<ul class="deadline-list">' + dl + '</ul>' : '<div class="empty-note">暂无记录</div>') +
      '</section>';

    /* 5. 钱包与花费 */
    var wallet = '<section class="card"><h2>钱包与花费</h2><dl class="kv">' +
      '<dt>钱包</dt><dd class="wallet-addr mono">' + esc(p.wallet) + '</dd>' +
      '<dt>已花费</dt><dd>' + esc(p.spent) + '</dd>' +
      '<dt>下一步</dt><dd>' + esc(p.next_action) + '</dd>' +
      '</dl></section>';

    /* 6. 风险与提醒 */
    var risks = (p.risks || []).map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('');
    var riskCard = '<section class="card risk-card"><h2>风险与提醒</h2>' +
      (risks ? '<ul class="risk-list">' + risks + '</ul>' : '<div class="empty-note">暂无记录</div>') +
      '</section>';

    /* 7. 动态日志（倒序，最多 8 条） */
    var logs = (p.log || []).slice().sort(function (a, b) { return a.at < b.at ? 1 : -1; }).slice(0, 8);
    var logHtml = logs.map(function (l) {
      return '<li class="log-item"><span class="log-time num">' + esc(l.at) + '</span><span class="log-text">' + esc(l.text) + '</span></li>';
    }).join('');
    var logCard = '<section class="card"><h2>动态日志（最近 ' + logs.length + ' 条）</h2>' +
      (logHtml ? '<ul class="log-list">' + logHtml + '</ul>' : '<div class="empty-note">暂无日志</div>') +
      '</section>';

    /* 8. 操作区 */
    var actions = '<section class="card"><h2>操作</h2><div class="action-row">' +
      '<button id="btn-tell-muse" class="btn btn-primary">告诉 Muse 我要做这个</button>' +
      (p.links && p.links.website ? '<button id="btn-open-site" class="btn">打开官网</button>' : '') +
      (p.links && p.links.chat ? '<button id="btn-open-chat" class="btn">打开原旁聊</button>' : '') +
      '</div><div class="action-note">「告诉 Muse」会生成标准消息并复制到剪贴板，同时打开 muse.ai —— 需你手动在 Muse App 里粘贴发送，不会自动发送。</div></section>';

    el.innerHTML = overview + howto + progress + deadlines + wallet + riskCard + logCard + actions;

    var museBtn = $('#btn-tell-muse');
    if (museBtn) museBtn.addEventListener('click', function () { tellMuse(p); });
    var siteBtn = $('#btn-open-site');
    if (siteBtn) siteBtn.addEventListener('click', function () { window.open(p.links.website, '_blank', 'noopener'); });
    var chatBtn = $('#btn-open-chat');
    if (chatBtn) chatBtn.addEventListener('click', function () {
      toast('在 Muse 里搜「' + p.links.chat + '」即可找到原旁聊');
    });
  }

  function tellMuse(p) {
    var msg = '我要做 ' + p.name + '，请按看板里的方案准备：' + (p.next_action || '');
    function afterCopy() {
      toast('已复制，去 Muse App 粘贴发送即可');
      window.open('https://muse.ai', '_blank', 'noopener');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(msg).then(afterCopy).catch(function () { legacyCopy(msg); afterCopy(); });
    } else {
      legacyCopy(msg);
      afterCopy();
    }
  }
  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  /* ---------- 信息源视图 ---------- */
  function renderSources() {
    var el = $('#detail');
    var sources = state.sources.sources || [];
    $('#project-count').textContent = '共 ' + (state.sources.sources || []).length + ' 个信息源';
    if (!sources.length) {
      el.innerHTML = '<div class="empty-state"><p class="empty-big">暂无信息源数据</p></div>';
      return;
    }
    el.innerHTML = '<div class="detail-head"><h1>信息源</h1><p class="muted small">线索只展示、不在此判断去留；转正由 Muse 在 JSON 中维护。</p></div>' +
      sources.map(function (s, i) {
        var leads = (s.leads || []).map(function (l) {
          var title = l.url ? '<a href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">' + esc(l.title) + '</a>' : esc(l.title);
          return '<div class="lead-item"><div class="lead-title">' + title + '</div>' +
            (l.summary ? '<div class="lead-summary">' + esc(l.summary) + '</div>' : '') +
            '<div class="lead-status">来源：' + esc(l.source || s.name) + ' ｜ 状态：' + esc(LEAD_STATUS_LABEL[l.status] || l.status || '新线索') + '</div></div>';
        }).join('');
        return '<section class="card source-card" data-idx="' + i + '">' +
          '<div class="src-head"><h3>' + esc(s.name) + '</h3>' +
          (s.new_leads ? '<span class="new-leads-badge">+' + esc(s.new_leads) + ' 新线索</span>' : '') +
          '</div>' +
          '<div class="src-meta">' +
            '<span class="tag">' + esc(s.type) + '</span>' +
            '<span class="tag">' + esc(s.role) + '</span>' +
            '<span class="tag">上次扫描 ' + esc(s.last_scan) + '</span>' +
            (s.url ? '<a class="tag" style="color:var(--accent);text-decoration:none" href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' + esc(s.url) + '</a>' : '') +
          '</div>' +
          (s.integration ? '<div class="src-integration">' + esc(s.integration) + '</div>' : '') +
          '<div class="leads-list" data-leads="' + i + '">' +
            (leads ? leads : '<div class="empty-note">暂无线索</div>') +
          '</div>' +
        '</section>';
      }).join('');
  }

  function showSources() {
    state.view = 'sources';
    state.selectedId = null;
    renderProjectList();
    renderSources();
    var b = $('#sources-btn');
    b.classList.add('btn-primary');
    $('#main').scrollTop = 0;
  }

  /* ---------- 汇总渲染 ---------- */
  function renderAll() {
    renderTodos();
    renderFilters();
    renderProjectList();
    if (state.view === 'sources') renderSources();
    else if (state.selectedId && findProject(state.selectedId)) renderDetail();
    else $('#detail').innerHTML = '<div class="empty-state"><p class="empty-big">从左侧选择一个项目</p><p class="muted">或点击「信息源」查看线索来源</p></div>';
  }

  /* ---------- 导入 JSON ---------- */
  function openImport() { $('#import-modal').classList.remove('hidden'); $('#import-error').classList.add('hidden'); }
  function closeImport() { $('#import-modal').classList.add('hidden'); }

  function doImport(text) {
    var err = $('#import-error');
    var obj;
    try { obj = JSON.parse(text); }
    catch (e) { err.textContent = 'JSON 解析失败：' + e.message; err.classList.remove('hidden'); return; }
    var p = obj && obj.projects, s = obj && obj.sources;
    if (!Array.isArray(p) && !Array.isArray(s)) {
      err.textContent = '未找到 projects 或 sources 数组，请粘贴完整的 projects.json / sources.json。';
      err.classList.remove('hidden');
      return;
    }
    try {
      if (Array.isArray(p)) {
        localStorage.setItem(LS_PROJECTS, JSON.stringify({ data: obj, savedAt: new Date().toISOString() }));
        state.projects = obj;
      }
      if (Array.isArray(s)) {
        localStorage.setItem(LS_SOURCES, JSON.stringify({ data: obj, savedAt: new Date().toISOString() }));
        state.sources = obj;
      }
      localStorage.setItem(LS_UPDATED, new Date().toISOString());
    } catch (e) {
      err.textContent = '写入本地缓存失败：' + e.message;
      err.classList.remove('hidden');
      return;
    }
    state.dataSource = 'offline';
    setBanner('offline', '⚠ 已导入本地 JSON（' + new Date().toLocaleString('zh-CN', { hour12: false }) + '），当前为导入数据');
    setUpdatedText();
    closeImport();
    renderAll();
    toast('导入成功，已渲染');
  }

  /* ---------- 移动端抽屉 ---------- */
  function closeDrawer() {
    $('#sidebar').classList.remove('open');
    $('#sidebar-overlay').classList.add('hidden');
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    $('#refresh-btn').addEventListener('click', function () { loadData(true); });
    $('#mobile-refresh-btn').addEventListener('click', function () { loadData(true); });
    $('#import-btn').addEventListener('click', openImport);
    $('#import-cancel').addEventListener('click', closeImport);
    $('#import-confirm').addEventListener('click', function () { doImport($('#import-text').value); });
    $('#import-modal').addEventListener('click', function (e) { if (e.target === this) closeImport(); });
    $('#tab-file').addEventListener('click', function () { $('#import-file').classList.remove('hidden'); });
    $('#tab-paste').addEventListener('click', function () { $('#import-file').classList.add('hidden'); });
    $('#import-file').addEventListener('change', function (e) {
      var f = e.target.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () { $('#import-text').value = reader.result; };
      reader.readAsText(f);
    });
    $('#search-input').addEventListener('input', function (e) {
      state.search = e.target.value;
      renderProjectList();
    });
    $('#sources-btn').addEventListener('click', function () { showSources(); closeDrawer(); });
    $('#menu-btn').addEventListener('click', function () {
      $('#sidebar').classList.toggle('open');
      $('#sidebar-overlay').classList.toggle('hidden');
    });
    $('#sidebar-overlay').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeImport(); closeDrawer(); }
    });
  }

  /* ---------- 启动 ---------- */
  bind();
  loadData(false).then(function () {
    // 默认选中第一个高优项目，方便进来直接看
    var list = state.projects.projects || [];
    if (list.length && !state.selectedId) selectProject(list[0].id);
  });
})();
