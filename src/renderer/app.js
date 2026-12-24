'use strict';
/* JAM window. Talks to the app only through window.jam (see preload.js). */
(() => {
  const jam = window.jam;
  const $ = (id) => document.getElementById(id);
  const SVG = 'http://www.w3.org/2000/svg';

  /** Build an element. Text always goes in as text, never as HTML. */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid);
    return el;
  }
  function svg(tag, attrs) { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v); return el; }

  const FORM = ['algo', 'url', 'user', 'worker', 'pass', 'intensity', 'custom', 'gpuList', 'tempLimit', 'backupUrl', 'backupUser'];
  const TOGGLES = ['pauseWhenActive', 'pauseOnGpuUse', 'scheduleEnabled', 'startWithWindows', 'startMinimized', 'autoStartMining', 'autoUpdateWildRig'];
  const NUMBERS = ['resumeAfterMinutes', 'gpuThreshold', 'restartDelaySeconds', 'statsRefreshSeconds'];

  let settings = {};
  let status = null;
  let ranges = [];
  let range = '4h';
  let benchState = null;
  let appVersion = '';

  // ------------------------------------------------------------ formatting
  const fmtHash = (v) => {
    if (!v || v <= 0) return ['0', 'H/s'];
    const u = ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s']; let i = 0;
    while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
    return [v.toFixed(2), u[i]];
  };
  const hashText = (v) => fmtHash(v).join(' ');
  const usd = (v) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(v);
  const prl = (v, d = 4) => Number(v || 0).toFixed(d);
  const pct = (v) => (v == null ? '–' : `${Math.round(v)}%`);
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dateTime = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  function duration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const hh = Math.floor(s / 3600); const mm = Math.floor((s % 3600) / 60); const ss = s % 60;
    if (hh) return `${hh}h ${String(mm).padStart(2, '0')}m`;
    return `${mm}:${String(ss).padStart(2, '0')}`;
  }
  const minToTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const timeToMin = (t) => { const [a, b] = String(t || '0:0').split(':').map(Number); return (a || 0) * 60 + (b || 0); };

  // ------------------------------------------------------------------ tabs
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  function showTab(name) {
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.tab-page').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
    if (name === 'output') scrollConsole(true);
    if (name === 'live') { jam.call('pool:refresh'); renderLive(); }
    if (name === 'settings') refreshDefender();
  }

  // ------------------------------------------------------------ mining form
  function draft() {
    const d = {};
    for (const k of FORM) d[k] = $(`f-${k}`).value;
    return d;
  }
  function fillForm() {
    for (const k of FORM) $(`f-${k}`).value = settings[k] ?? '';
    for (const k of TOGGLES) $(`s-${k}`).checked = Boolean(settings[k]);
    for (const k of NUMBERS) $(`s-${k}`).value = settings[k];
    $('s-scheduleStart').value = minToTime(settings.scheduleStartMin);
    $('s-scheduleEnd').value = minToTime(settings.scheduleEndMin);
    document.querySelectorAll('input[name=powerMode]').forEach((r) => { r.checked = r.value === settings.powerMode; });
    renderBgNote();
  }

  // Explains the Ctrl+Alt+H ×3 silent-background shortcut, and whether it's armed.
  function renderBgNote() {
    const el = $('bgNote');
    if (!el) return;
    const bg = status && status.background;
    if (bg && bg.available) {
      el.textContent = bg.hotkeyArmed === false
        ? 'Silent background mode: press Ctrl + Alt + H three times to hide JAM completely (no window, taskbar or tray icon); three times again to bring it back. That shortcut is in use by another program right now, so JAM could not claim it — close that program or tell me and I can change the key. Reopening JAM also brings it back.'
        : 'Silent background mode is on: press Ctrl + Alt + H three times to hide JAM completely (no window, taskbar button or tray icon), and three times again to bring it back. The choice is kept across restarts, and reopening JAM also brings it back.';
    } else {
      el.textContent = 'Turn on all three options above to unlock silent background mode: Ctrl + Alt + H three times then hides JAM completely (no window, taskbar button or tray icon).';
    }
  }

  let previewTimer = null;
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(preview, 150); }
  async function preview() {
    const r = await jam.call('preview', draft());
    $('cmdPreview').textContent = r.ok ? r.command : 'Fix the highlighted fields to see the command.';
    const notes = $('notes');
    notes.replaceChildren();
    document.querySelectorAll('#tab-miner .msg').forEach((m) => { m.textContent = ''; m.className = 'msg'; });
    FORM.forEach((k) => $(`f-${k}`).classList.remove('invalid', 'warned'));
    const show = (item, kind) => {
      notes.append(h('li', { class: kind, text: item.message }));
      const input = $(`f-${item.field}`);
      if (!input) return;
      input.classList.add(kind === 'err' ? 'invalid' : 'warned');
      const msg = document.querySelector(`.msg[data-for="${item.field}"]`) || input.closest('.field').querySelector('.msg');
      if (msg && !msg.textContent) { msg.textContent = item.message; msg.className = `msg ${kind}`; }
    };
    (r.errors || []).forEach((e) => show(e, 'err'));
    (r.warnings || []).forEach((w) => show(w, 'warn'));
    return r;
  }
  async function save(patch) {
    const r = await jam.call('save', patch);
    if (r && r.settings) settings = r.settings;
  }
  for (const k of FORM) {
    $(`f-${k}`).addEventListener('input', () => { schedulePreview(); markSaved(); });
  }
  const isDirty = () => FORM.some((k) => $(`f-${k}`).value.trim() !== String(settings[k] ?? ''));
  function markSaved(justSaved) {
    const dirty = isDirty();
    const el = $('saveState');
    el.textContent = dirty ? 'Unsaved changes' : justSaved ? 'Saved' : '';
    el.className = `muted small ${dirty ? 'unsaved' : ''}`;
    $('saveBtn').disabled = !dirty;
  }
  /** Save the mining form. While mining, the miner restarts with the new settings. */
  async function saveForm() {
    const d = draft();
    for (const k of FORM) { d[k] = d[k].trim(); $(`f-${k}`).value = d[k]; }
    await save(d);
    markSaved(true);
    return preview();
  }
  $('saveBtn').addEventListener('click', saveForm);
  document.querySelector('#tab-miner').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.id.startsWith('f-')) saveForm(); });
  for (const k of TOGGLES) $(`s-${k}`).addEventListener('change', (e) => save({ [k]: e.target.checked }));
  for (const k of NUMBERS) $(`s-${k}`).addEventListener('change', async (e) => { await save({ [k]: Number(e.target.value) }); e.target.value = settings[k]; });
  $('s-scheduleStart').addEventListener('change', (e) => save({ scheduleStartMin: timeToMin(e.target.value) }));
  $('s-scheduleEnd').addEventListener('change', (e) => save({ scheduleEndMin: timeToMin(e.target.value) }));
  document.querySelectorAll('input[name=powerMode]').forEach((r) => r.addEventListener('change', () => r.checked && save({ powerMode: r.value })));

  // ------------------------------------------------------------- top bar
  const PHASES = {
    stopped: ['Stopped', ''],
    mining: ['Mining', 'mining'],
    'paused-activity': ['Paused while you use the PC', 'paused'],
    'paused-manual': ['Paused', 'paused'],
    'paused-schedule': ['Paused by the schedule', 'paused'],
    busy: ['Running a test', 'busy'],
  };
  $('startBtn').addEventListener('click', async () => {
    const btn = $('startBtn');
    btn.disabled = true;
    try {
      if (status && status.started) await jam.call('stop');
      else {
        const p = await saveForm();
        if (!p.ok) { showTab('miner'); return; }
        await jam.call('start');
      }
    } finally { btn.disabled = false; }
  });
  document.querySelectorAll('#modeSeg button').forEach((b) => b.addEventListener('click', () => jam.call('mode', b.dataset.mode)));

  function renderTop() {
    if (!status) return;
    const up = status.appUpdate;
    $('appVersion').textContent = `v${appVersion}${up && up.phase !== 'idle' && up.message ? ` · ${up.message}` : ''}`;
    const [title, cls] = PHASES[status.phase] || [status.phase, ''];
    $('stateTitle').textContent = status.busy === 'benchmark' ? 'Running the Intensity Benchmark' : title;
    $('stateDot').className = `dot ${cls}`;
    let sub = '';
    if (status.phase === 'mining') {
      const bits = [];
      if (status.miningSince) bits.push(`for ${duration(Date.now() - status.miningSince)}`);
      if (status.mode === 'force') bits.push('ignoring activity');
      if (status.pool && status.pool.hashrate) bits.push(`pool sees ${hashText(status.pool.hashrate)}`);
      sub = bits.join(' · ');
    } else if (status.phase === 'paused-activity') {
      sub = `${status.reason || 'PC in use'} · resumes after ${duration(status.resumeInMs)} idle`;
    } else if (status.phase === 'paused-manual') sub = 'Choose Automatic or Mine now to carry on.';
    else if (status.phase === 'stopped' && !status.platformSupported) sub = 'Mining runs on Windows only.';
    $('stateSub').textContent = sub;

    const btn = $('startBtn');
    btn.textContent = status.started ? 'Stop mining' : 'Start mining';
    btn.classList.toggle('stop', status.started);
    $('modeSeg').hidden = !status.started;
    document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === status.mode));

    const banner = $('banner');
    banner.hidden = !status.problem;
    if (status.problem) {
      banner.className = 'banner bad';
      $('bannerText').textContent = status.problem.message;
      const act = $('bannerAction');
      act.hidden = status.problem.kind !== 'antivirus';
      act.textContent = 'Open Settings';
      act.onclick = () => showTab('settings');
    }

    // WildRig card
    const w = status.wildrig;
    $('wrMessage').textContent = w.message || '';
    const working = w.phase === 'working';
    $('wrProgress').hidden = !(working && w.progress != null);
    if (w.progress != null) $('wrProgress').firstElementChild.style.width = `${Math.round(w.progress * 100)}%`;
    $('wrCheck').disabled = working;
    $('wrUpdate').hidden = !w.updateAvailable || working;
    $('wrUpdate').textContent = w.updateAvailable ? `Update to ${w.updateAvailable}` : 'Update now';
    $('testBtn').disabled = Boolean(status.busy) || !w.ok;
    $('benchOpen').disabled = !w.ok && !benchState;
  }
  $('wrCheck').addEventListener('click', () => jam.call('wildrig:check'));
  $('wrUpdate').addEventListener('click', () => jam.call('wildrig:update'));
  $('wrPage').addEventListener('click', () => jam.call('open', 'releases'));
  $('folderBtn').addEventListener('click', () => jam.call('open', 'folder'));
  $('poolLink').addEventListener('click', () => jam.call('open', 'pool'));
  $('testBtn').addEventListener('click', async () => {
    const out = $('testResult');
    out.hidden = false; out.className = 'result'; out.textContent = 'Testing for up to 60 seconds…';
    await saveForm();
    const r = await jam.call('test');
    out.className = `result ${r.ok ? 'ok' : 'fail'}`;
    out.textContent = r.message;
  });

  // -------------------------------------------------------------- console
  const con = $('console');
  function lineClass(entry) {
    if (entry.kind === 'jam' || entry.kind === 'err') return entry.kind;
    if (/\b(accepted|connected)\b/i.test(entry.text)) return 'good';
    if (/\b(rejected|error|failed)\b/i.test(entry.text)) return 'bad';
    return '';
  }
  function addLine(entry) {
    const row = h('div', { class: lineClass(entry) }, h('span', { class: 'time', text: new Date(entry.t).toLocaleTimeString([], { hour12: false }) }), entry.text);
    con.append(row);
    while (con.childElementCount > 3000) con.firstElementChild.remove();
    scrollConsole();
  }
  function scrollConsole(force) { if (force || $('followOut').checked) con.scrollTop = con.scrollHeight; }
  $('clearOut').addEventListener('click', () => con.replaceChildren());
  $('copyOut').addEventListener('click', () => navigator.clipboard.writeText(con.innerText));

  // ------------------------------------------------------------ live view
  function tile(label, value, unit, sub) {
    return h('div', { class: 'tile' }, h('div', { class: 'label', text: label }),
      h('div', { class: 'value' }, value, unit ? h('small', { text: unit }) : null), sub ? h('div', { class: 'sub', text: sub }) : null);
  }
  /** The pool's figure for this PC's worker name. WildRig's own output is not used for hashrate. */
  function poolRate() {
    const p = status.pool;
    if (!p) return '–';
    if (!status.worker) return p.workers.length === 1 && p.workers[0].hashrate ? hashText(p.workers[0].hashrate) : 'Set a worker name to see it';
    const mine = p.workers.filter((w) => w.name === status.worker);
    const total = mine.reduce((a, w) => a + w.hashrate, 0);
    return total ? hashText(total) : mine.length ? 'No reading yet' : 'Not connected';
  }
  function renderLive() {
    if (!status || !$('tab-live').classList.contains('active')) return;
    const p = status.pool;
    const price = p && p.priceUsd;
    const approx = (v) => (price ? `≈ ${usd(v * price)}` : '');
    const tiles = [];
    const [title] = PHASES[status.phase] || [status.phase];
    tiles.push(tile('Status', title, null, status.phase === 'paused-activity' ? `resumes after ${duration(status.resumeInMs)} idle` : status.miningSince ? `for ${duration(Date.now() - status.miningSince)}` : ''));
    if (p) {
      const [hv, hu] = fmtHash(p.hashrate);
      tiles.push(tile('Live hashrate (pool)', hv, hu, `${p.totalGpus} GPU${p.totalGpus === 1 ? '' : 's'} connected`));
      tiles.push(tile('Workers online', String(p.workersOnline)));
      if (p.thisPc) {
        const e = p.thisPc;
        const sub = e.needsWorkerName ? 'Set a worker name to see it' : !e.known ? 'working it out…' : [approx(e.prl), `estimate, since ${clock(e.since)}`].filter(Boolean).join(' · ');
        const t = tile('This PC since JAM opened', e.needsWorkerName || !e.known ? '–' : prl(e.prl), e.needsWorkerName || !e.known ? null : 'PRL', sub);
        t.title = 'An estimate. The pool pays the wallet as a whole, so JAM gives this PC its share of each hour\'s reward, based on its hashrate next to every worker on the wallet. It starts from zero each time JAM opens.';
        tiles.push(t);
      }
      tiles.push(tile('Balance', prl(p.balance, 2), 'PRL', approx(p.balance)));
      tiles.push(tile('Pending', `+${prl(p.pending, 2)}`, 'PRL', 'not yet matured'));
      tiles.push(tile('Last 4 hours', prl(p.credited.h4), 'PRL', approx(p.credited.h4)));
      tiles.push(tile('Last 12 hours', prl(p.credited.h12), 'PRL', approx(p.credited.h12)));
      tiles.push(tile('Last 24 hours', prl(p.credited.h24), 'PRL', approx(p.credited.h24)));
      if (price) tiles.push(tile('PRL price', usd(price), null, p.priceChange24h != null ? `${p.priceChange24h >= 0 ? '+' : ''}${p.priceChange24h.toFixed(2)}% in 24h` : ''));
    }
    $('tiles').replaceChildren(...tiles);

    $('poolNote').textContent = !status.poolSupported
      ? 'Pool figures are shown for pearlhash.xyz pools. For other pools, this page shows this PC only.'
      : status.poolError ? status.poolError
        : p ? `Pool figures from pearlhash.xyz for ${p.wallet.slice(0, 10)}…${p.wallet.slice(-6)}, updated ${clock(p.fetchedAt)}. "This PC since JAM opened" is an estimate: this PC's share of the wallet's hourly rewards, by hashrate.` : 'Reading the pool…';

    // This PC
    const s = status.sensors;
    const cards = (s && status.sensorsFresh ? s.gpus : []).map((g) => h('div', { class: 'gpu' }, h('div', { class: 'name', text: g.name }),
      h('div', { class: 'stats' },
        h('div', {}, h('span', { text: 'Temperature' }), h('b', { text: g.temp == null ? '–' : `${Math.round(g.temp)}°C` })),
        h('div', {}, h('span', { text: 'Load' }), h('b', { text: pct(g.util) })),
        h('div', {}, h('span', { text: 'Power' }), h('b', { text: g.power == null ? '–' : `${Math.round(g.power)} W` })),
        h('div', {}, h('span', { text: 'Fan' }), h('b', { text: pct(g.fan) })))));
    if (!cards.length) cards.push(h('p', { class: 'muted small', text: status.platformSupported ? 'Card temperature, power and fan are shown for NVIDIA cards.' : 'GPU readings are available on Windows.' }));
    $('gpuCards').replaceChildren(...cards);
    const kv = [
      [status.worker ? `This PC at the pool (${status.worker})` : 'This PC at the pool', poolRate()],
      ['Miner restarts', String(status.restarts || 0)],
      ['WildRig using the card', s && status.sensorsFresh && s.minerGpu != null ? pct(s.minerGpu) : '–'],
      ['Other programs using the card', s && status.sensorsFresh && s.otherGpu != null ? pct(s.otherGpu) : '–'],
      ['Processor load', status.system.cpuLoad == null ? '–' : pct(status.system.cpuLoad * 100)],
      ['Memory in use', pct(status.system.memUsed * 100)],
      ['WildRig version', status.wildrig.version || '–'],
    ];
    $('localStats').replaceChildren(...kv.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]));

    renderChart();
    renderTables();
  }

  function renderChart() {
    const p = status.pool;
    const box = $('chart');
    const seg = $('rangeSeg');
    if (!seg.childElementCount) {
      ranges.forEach((r) => {
        const b = h('button', { type: 'button', text: r.label });
        b.addEventListener('click', () => { range = r.key; renderChart(); });
        b.dataset.key = r.key;
        seg.append(b);
      });
    }
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.key === range));
    const buckets = p ? p.charts[range] : [];
    const W = 640; const H = 220; const L = 46; const R = 8; const T = 10; const B = 26;
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Pearl credited over time' });
    const max = Math.max(0, ...buckets.map((b) => b.total));
    const total = buckets.reduce((a, b) => a + b.total, 0);
    $('chartTotal').textContent = p ? `${prl(total)} PRL${p.priceUsd ? ` · ≈ ${usd(total * p.priceUsd)}` : ''}` : '';
    if (!max) {
      const t = svg('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'empty' });
      t.textContent = p ? 'Nothing credited in this period.' : 'No pool data yet.';
      root.append(t);
    } else {
      const ph = H - T - B;
      for (let i = 0; i <= 2; i++) {
        const y = T + ph - (ph * i) / 2;
        root.append(svg('line', { x1: L, x2: W - R, y1: y, y2: y, class: 'grid' }));
        const t = svg('text', { x: L - 6, y: y + 4, 'text-anchor': 'end' });
        t.textContent = ((max * i) / 2).toFixed(max < 1 ? 3 : 2);
        root.append(t);
      }
      const slot = (W - L - R) / buckets.length;
      const week = range === '1w';
      buckets.forEach((b, i) => {
        const bh = Math.max(b.total > 0 ? 2 : 0, (b.total / max) * ph);
        const w = Math.min(34, slot - 2);
        const x = L + i * slot + (slot - w) / 2;
        const y = T + ph - bh;
        const r = Math.min(4, bh);
        // Rounded top, flat on the baseline.
        const bar = svg('path', { class: 'bar', d: `M${x},${T + ph} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${T + ph} Z` });
        const hit = svg('rect', { x: L + i * slot, y: T, width: slot, height: ph, fill: 'transparent' });
        const label = week ? new Date(b.start).toLocaleDateString([], { weekday: 'short' }) : clock(b.start);
        const tipText = `${week ? new Date(b.start).toLocaleDateString([], { weekday: 'long' }) : `${clock(b.start)} – ${clock(b.end)}`}: ${prl(b.total)} PRL`;
        hit.addEventListener('mousemove', (e) => { bar.classList.add('hover'); tip(tipText, e); });
        hit.addEventListener('mouseleave', () => { bar.classList.remove('hover'); tip(null); });
        root.append(bar, hit);
        if (week || i % 2 === 0) {
          const t = svg('text', { x: L + i * slot + slot / 2, y: H - 8, 'text-anchor': 'middle' });
          t.textContent = label;
          root.append(t);
        }
      });
    }
    box.replaceChildren(root);
    const rows = buckets.map((b) => h('tr', {}, h('td', { text: range === '1w' ? new Date(b.start).toLocaleDateString() : `${dateTime(b.start)} – ${clock(b.end)}` }), h('td', { class: 'num', text: prl(b.total) })));
    $('chartTable').replaceChildren(h('tr', {}, h('th', { text: 'Period' }), h('th', { class: 'num', text: 'PRL credited' })), ...rows);
  }
  function tip(text, e) {
    const t = $('tooltip');
    if (!text) { t.hidden = true; return; }
    t.textContent = text; t.hidden = false;
    t.style.left = `${Math.min(window.innerWidth - t.offsetWidth - 8, e.clientX + 14)}px`;
    t.style.top = `${e.clientY - 34}px`;
  }

  function renderTables() {
    const p = status.pool;
    const wt = [h('tr', {}, h('th', { text: 'Worker' }), h('th', { class: 'num', text: 'Hashrate' }), h('th', { class: 'num', text: 'GPUs' }), h('th', { class: 'num', text: 'Version' }))];
    for (const w of (p ? p.workers : [])) {
      wt.push(h('tr', {}, h('td', { text: w.name }), h('td', { class: 'num', text: hashText(w.hashrate) }), h('td', { class: 'num', text: String(w.gpus.length) }), h('td', { class: 'num', text: w.version })));
      for (const g of w.gpus) wt.push(h('tr', { class: 'sub' }, h('td', { text: g.name }), h('td', { class: 'num', text: hashText(g.hashrate) }), h('td'), h('td')));
    }
    if (wt.length === 1) wt.push(h('tr', {}, h('td', { colspan: '4', class: 'muted', text: p ? 'No workers connected right now.' : '–' })));
    $('workersTable').replaceChildren(...wt);

    const tt = [h('tr', {}, h('th', { text: 'When' }), h('th', { text: 'What' }), h('th', { class: 'num', text: 'PRL' }))];
    for (const t of (p ? p.recent : [])) {
      const what = t.reason.startsWith('Epoch') ? 'Mining credit' : t.reason;
      tt.push(h('tr', {}, h('td', { text: dateTime(t.timestamp) }), h('td', { text: what }), h('td', { class: `num ${t.amount < 0 ? 'neg' : ''}`, text: `${t.amount >= 0 ? '+' : ''}${prl(t.amount)}` })));
    }
    $('txTable').replaceChildren(...tt);
  }

  // ------------------------------------------------------------ benchmark
  const benchDlg = $('benchDlg');
  function benchInputs() {
    return { from: Number($('b-from').value), to: Number($('b-to').value), step: Number($('b-step').value), warmup: Number($('b-warmup').value), seconds: Number($('b-seconds').value) };
  }
  function benchEta() {
    const b = benchInputs();
    const n = b.step > 0 && b.to >= b.from ? Math.floor((b.to - b.from) / b.step + 1e-9) + 1 : 0;
    $('benchEta').textContent = n ? `${n} intensities, about ${Math.ceil((n * (b.warmup + b.seconds + 15)) / 60)} minutes. It stops early if WildRig refuses an intensity.` : 'Enter a range, for example 1 to 8.';
  }
  ['b-from', 'b-to', 'b-step', 'b-warmup', 'b-seconds'].forEach((id) => $(id).addEventListener('input', benchEta));
  $('benchOpen').addEventListener('click', () => {
    if (!benchState || !benchState.running) {
      $('b-from').value = settings.benchFrom; $('b-to').value = settings.benchTo; $('b-step').value = settings.benchStep;
      $('b-warmup').value = settings.benchWarmupSeconds; $('b-seconds').value = status && status.poolSupported ? Math.max(150, settings.benchSeconds) : settings.benchSeconds;
    }
    benchEta(); renderBench(); benchDlg.showModal();
  });
  $('benchClose').addEventListener('click', () => benchDlg.close());
  $('benchCancel').addEventListener('click', () => jam.call('bench:cancel'));
  $('benchStart').addEventListener('click', async () => {
    await saveForm();
    benchState = { running: true, steps: [], phase: 'starting' };
    renderBench();
    const r = await jam.call('bench:start', benchInputs());
    if (!r.ok) { benchState = { running: false, error: r.message, steps: [] }; renderBench(); }
  });
  function renderBench() {
    const b = benchState;
    const running = Boolean(b && b.running);
    $('benchStart').hidden = running;
    $('benchCancel').hidden = !running;
    $('benchSetup').querySelectorAll('input').forEach((i) => { i.disabled = running; });
    const prog = $('benchProgress');
    prog.hidden = !b;
    if (!b) { $('benchTable').replaceChildren(); return; }
    prog.className = 'result';
    if (b.error) { prog.className = 'result fail'; prog.textContent = b.error; }
    else if (running) {
      prog.textContent = b.intensity == null ? 'Starting…' : `Intensity ${b.intensity} (${b.index + 1} of ${b.total}): ${b.phase === 'warmup' ? 'warming up' : b.phase === 'measuring' ? 'measuring' : b.phase === 'waiting-pool' ? 'waiting for the pool to report its hashrate' : 'finishing'}…`;
    } else if (b.cancelled) prog.textContent = 'Benchmark stopped.';
    else if (b.bestIndex >= 0) {
      prog.className = 'result ok';
      const best = b.steps[b.bestIndex];
      prog.textContent = `Recommended intensity: ${best.intensity}${best.steady ? ', the fastest steady setting.' : '. No setting was fully steady, so this is the best balance.'}`;
    } else prog.textContent = 'No intensity could be measured. Check the WildRig output tab.';

    const steps = b.steps || [];
    $('benchHelp').hidden = !steps.length;
    const head = h('tr', {}, ...['Intensity', b.viaPool === false ? 'Hashrate' : 'Pool hashrate', 'Usual use', 'Deepest dip', 'Average dip', 'Dips', 'Result', ''].map((t, i) => h('th', { class: i > 0 && i < 6 ? 'num' : '', text: t })));
    const rows = steps.map((s, i) => {
      const tag = s.exited || s.failed ? h('span', { class: 'tag bad', text: s.exited ? 'WildRig quit' : 'Failed' })
        : s.usualGpu == null ? h('span', { class: 'tag', text: 'No reading' })
          : s.steady ? h('span', { class: 'tag good', text: 'Steady' }) : h('span', { class: 'tag warn', text: 'Dips' });
      const use = h('button', { class: 'link', type: 'button', text: 'Use' });
      use.addEventListener('click', async () => { $('f-intensity').value = String(s.intensity); await saveForm(); benchDlg.close(); });
      return h('tr', { class: !running && i === b.bestIndex ? 'best' : '' },
        h('td', { text: String(s.intensity) }), h('td', { class: 'num', text: s.hashrate ? hashText(s.hashrate) : s.exited || s.failed ? '–' : 'No reading' }),
        h('td', { class: 'num', text: pct(s.usualGpu) }), h('td', { class: 'num', text: s.deepestDip == null ? '–' : `${Math.round(s.deepestDip)}%` }),
        h('td', { class: 'num', text: s.averageDip == null ? '–' : `${s.averageDip.toFixed(1)}%` }), h('td', { class: 'num', text: String(s.dips ?? '–') }),
        h('td', {}, tag), h('td', {}, s.exited || s.failed ? null : use));
    });
    $('benchTable').replaceChildren(...(steps.length ? [head, ...rows] : []));
  }

  // ------------------------------------------------------------- defender
  async function refreshDefender() {
    const r = await jam.call('defender:status');
    $('defFolder').textContent = r.folder || '';
    $('defStatus').textContent = r.excluded === true ? 'Windows Defender trusts this folder.' : r.excluded === false ? 'Windows Defender is scanning this folder as normal.' : r.added ? 'JAM added this exclusion. Windows only shows the current list to administrators.' : 'Windows only shows the current exclusions to administrators.';
    const trusted = r.excluded === true || (r.excluded == null && r.added);
    $('defRemove').hidden = !trusted;
    $('defAdd').hidden = trusted;
    return r;
  }
  async function defenderSet(action, out) {
    out.hidden = false; out.className = 'result'; out.textContent = 'Waiting for Windows to ask for permission…';
    const r = await jam.call('defender:set', action);
    out.className = `result ${r.ok ? 'ok' : 'fail'}`;
    out.textContent = r.message;
    refreshDefender();
    return r;
  }
  $('defAdd').addEventListener('click', () => defenderSet('add', $('defResult')));
  $('defRemove').addEventListener('click', () => defenderSet('remove', $('defResult')));
  $('defDlgAdd').addEventListener('click', async () => { $('defDlg').close(); await jam.call('defender:set', 'add'); await jam.call('wildrig:update'); });
  $('defDlgSkip').addEventListener('click', async () => { $('defDlg').close(); await jam.call('defender:skip'); await jam.call('wildrig:update'); });

  // ----------------------------------------------------------------- init
  jam.on('status', (s) => { status = s; renderTop(); renderLive(); renderBgNote(); });
  jam.on('output', addLine);
  jam.on('bench', (b) => { benchState = b; renderBench(); renderTop(); });
  setInterval(() => { if (status) { renderTop(); } }, 1000);

  jam.call('init').then(async (init) => {
    settings = init.settings; status = init.status; ranges = init.ranges;
    appVersion = init.version;
    $('rules').textContent = init.rules || '';
    fillForm();
    markSaved();
    init.lines.forEach(addLine);
    renderTop();
    preview();
    if (init.status.platformSupported && !settings.defenderExclusionAsked && !init.status.wildrig.ok) {
      const r = await refreshDefender();
      $('defDlgFolder').textContent = r.folder || '';
      if (r.excluded === true) { await jam.call('defender:skip'); jam.call('wildrig:update'); } else $('defDlg').showModal();
    }
  });
})();
