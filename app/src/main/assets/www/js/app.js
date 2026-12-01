/* Dojo – controle de treinos. UI em JS puro; dados só no aparelho (localStorage). */
(function () {
  'use strict';

  const { EXERCISES, DEFAULT_PLAN, CHALLENGE, PROGRAMS, GROUPS, MUSCLES, EQUIP, GUIDE, SOURCES, LEVELS, PLACES, FOCUS, findPrograms } = window.DojoData;
  const Lg = window.DojoLogic;
  const STORE_KEY = 'dojo.v1';
  const APP_VERSION = '1.9.3';

  // ================================================================ estado

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  function defaultState() {
    return {
      plan: clone(DEFAULT_PLAN),
      plans: {},
      onboarded: false,
      history: [],
      active: null,
      challenge: [],
      settings: { bodyweight: null, step: 0.5, sound: true, vibrate: true, keepAwake: true, startDate: null },
    };
  }

  let migrated = false;
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return defaultState();
      const data = JSON.parse(raw);
      const st = Object.assign(defaultState(), data);
      st.settings = Object.assign(defaultState().settings, data.settings || {});
      if (!Lg.validPlan(st.plan)) st.plan = clone(DEFAULT_PLAN);
      if (!st.plan.id) st.plan.id = 'toji';          // migração da v1.0
      if (!st.plans || typeof st.plans !== 'object') st.plans = {};
      if (data.onboarded === undefined) st.onboarded = true; // quem já usava não vê o questionário
      // Programas prontos ganharam acessórios (≥ 7 exercícios, ≥ 1 h): leva os novos para os planos salvos sem perder edições.
      for (const pl of [st.plan, ...Object.values(st.plans)]) {
        const preset = pl && PROGRAMS.find((x) => x.id === pl.id);
        if (preset && Lg.mergePresetAdditions(pl, preset)) migrated = true;
      }
      return st;
    } catch (e) {
      console.error('Falha ao ler dados', e);
      return defaultState();
    }
  }

  let state = load();
  if (migrated) { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* sem espaço: tenta no próximo save */ } }
  const ui = { tab: 'home', page: state.onboarded ? null : 'programs', sessionOpen: !!state.active, modals: [], timerMode: 'stopwatch',
    progressEx: null, runner: null, lib: { q: '', group: null, equip: null, level: null }, pickDay: null, quiz: { days: 3, level: 'iniciante', place: 'academia', goal: 'hipertrofia', q: '' } };

  function save() {
    dirty = true;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (e) {
      toast('Não foi possível salvar (armazenamento cheio?)');
    }
  }

  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  // ================================================================ DOM util

  /** Cria elementos sem innerHTML (todo texto vira textContent → sem XSS). */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'value') { el.value = v; if (tag === 'input') el.setAttribute('value', v); }
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
    }
    return el;
  }

  function gifSrc(name) { return `gifs/${name}.gif`; }
  /** Miniatura estática para listas (GIF animado só na tela do exercício: economiza bateria). */
  function thumbSrc(name) { return `thumbs/${name}.png`; }

  function parseNum(v) {
    if (v === null || v === undefined) return null;
    const s = String(v).trim().replace(',', '.');
    if (s === '' || s === '-' || s === '.') return null;
    const n = Number(s);
    return Number.isFinite(n) && Math.abs(n) < 100000 ? n : null;
  }

  function numStr(n) { return n === null || n === undefined ? '' : String(n).replace('.', ','); }

  function fmtDate(ts, opts) {
    return new Date(ts).toLocaleDateString('pt-BR', opts || { day: '2-digit', month: 'short' });
  }

  let toastTimer = null;
  function toast(msg) {
    let el = document.getElementById('toast');
    if (!el) { el = h('div', { id: 'toast', class: 'toast', role: 'status' }); document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  // ================================================================ ponte nativa
  // Objeto injetado pelo Android via WebViewCompat.addWebMessageListener, restrito à origem do app.

  const Native = {
    get available() { return !!(window.DojoNative && window.DojoNative.postMessage); },
    post(msg) { if (this.available) window.DojoNative.postMessage(JSON.stringify(msg)); },
  };
  if (window.DojoNative) {
    window.DojoNative.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type === 'import') {
        if (msg.error) toast(msg.error);
        else if (typeof msg.content === 'string') importBackupText(msg.content);
      } else if (msg.type === 'export') {
        toast(msg.ok ? 'Backup salvo.' : (msg.error || 'Backup cancelado.'));
      } else if (msg.type === 'backupStatus') {
        const was = ui.backup.configured;
        ui.backup = { configured: !!msg.configured, name: typeof msg.name === 'string' ? msg.name.slice(0, 80) : '', at: Number(msg.lastModified) || ui.backup.at || null, known: true };
        if (ui.backup.configured && !was && state.history.length) autoBackup(true);
        if (ui.tab === 'settings' || ui.page === 'programs') render();
      } else if (msg.type === 'autoBackup') {
        if (msg.ok) { ui.backup.at = Number(msg.at) || Date.now(); dirty = false; } else if (msg.error) toast(msg.error);
        if (ui.tab === 'settings') render();
      }
    };
  }

  // ---------------------------------------------------------------- backup automático
  // Salva numa pasta escolhida pelo usuário (sobrevive a desinstalar/atualizar).
  // Só grava em momentos-chave (fim de treino, app indo para segundo plano) para não gastar bateria.
  ui.backup = { configured: false, name: '', at: null, known: false };
  let dirty = false;
  function autoBackup(force) {
    if (!Native.available || !ui.backup.configured) return;
    if (!force && !dirty) return;
    Native.post({ type: 'autoBackup', content: JSON.stringify(backupObject()) });
  }
  if (Native.available) Native.post({ type: 'backupStatus' });

  let wakeOn = null;
  function setKeepAwake(on) {
    if (wakeOn === !!on) return;
    wakeOn = !!on;
    Native.post({ type: 'keepAwake', on: wakeOn });
  }
  /** Tela ligada só enquanto algo está contando (descanso ou timer) e o app está visível. */
  function wantWake() {
    if (!state.settings.keepAwake || document.hidden) return false;
    const r = state.active && state.active.rest;
    return !!(ui.runner || (r && !r.finished));
  }
  function updateWake() { setKeepAwake(wantWake()); }

  // ================================================================ som/vibração

  // Áudio só acordado enquanto toca: um AudioContext "running" processa silêncio sem parar e gasta bateria.
  let audioCtx = null;
  let audioSleep = null;
  function ensureAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    return audioCtx;
  }
  function unlockAudio() {
    // Cria no primeiro toque (exigência de autoplay) e já suspende até precisar tocar.
    if (audioCtx) return;
    const ctx = ensureAudio();
    if (ctx && ctx.state === 'running') ctx.suspend();
    document.removeEventListener('pointerdown', unlockAudio);
  }
  document.addEventListener('pointerdown', unlockAudio, { passive: true });
  function sleepAudioSoon(ms) {
    clearTimeout(audioSleep);
    audioSleep = setTimeout(() => { if (audioCtx && audioCtx.state === 'running') audioCtx.suspend(); }, ms);
  }

  function beep(freq, ms, when) {
    if (!state.settings.sound) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime + 0.02 + (when || 0);
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.4, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000);
    o.connect(g).connect(ctx.destination);
    o.start(t0);
    o.stop(t0 + ms / 1000 + 0.02);
    sleepAudioSoon(((when || 0) * 1000) + ms + 600);
  }

  function vibrate(pattern) {
    if (!state.settings.vibrate) return;
    if (Native.available) Native.post({ type: 'vibrate', pattern });
    else if (navigator.vibrate) navigator.vibrate(pattern);
  }

  const cue = {
    tick() { beep(660, 90); },
    go() { beep(980, 160); beep(980, 160, 0.22); vibrate([0, 180, 90, 180]); },
    rest() { beep(440, 260); vibrate([0, 300]); },
    end() { beep(880, 140); beep(880, 140, 0.2); beep(1175, 260, 0.4); vibrate([0, 250, 120, 250, 120, 400]); },
  };

  // ================================================================ render raiz

  const root = document.getElementById('app');

  function render() {
    const ov = document.getElementById('session');
    const ovScroll = ov ? ov.scrollTop : 0;
    const winScroll = window.scrollY;
    const dEl = document.getElementById('detail');
    const dScroll = dEl ? dEl.scrollTop : 0;
    root.textContent = '';
    const screens = { home: viewHome, library: viewLibrary, timer: viewTimer, progress: viewProgress, settings: viewSettings };
    const pages = { programs: viewPrograms, editor: viewEditor, guide: viewGuide, body: viewBody };
    root.appendChild(ui.page ? pages[ui.page]() : screens[ui.tab]());
    root.appendChild(viewNav());
    if (ui.sessionOpen && state.active) root.appendChild(viewSession());
    if (ui.detail) root.appendChild(viewExerciseDetail());
    ui.modals.forEach((m) => root.appendChild(m.el));
    if (ui.runner) root.appendChild(ui.runner.el);
    const ov2 = document.getElementById('session');
    if (ov2) ov2.scrollTop = ovScroll;
    const dt2 = document.getElementById('detail');
    if (dt2) dt2.scrollTop = dScroll;
    window.scrollTo(0, winScroll);
    tick();
    schedule();
  }

  function viewNav() {
    const tabs = [['home', '◆', 'Treinos'], ['library', '☰', 'Exercícios'], ['timer', '◷', 'Timer'], ['progress', '▲', 'Progresso'], ['settings', '⚙', 'Ajustes']];
    return h('nav', { class: 'nav', 'aria-label': 'Navegação' },
      tabs.map(([id, ico, label]) => h('button', {
        class: ui.tab === id && !ui.page ? 'active' : '', 'aria-current': ui.tab === id && !ui.page ? 'page' : null,
        onclick: () => { resetNav(id); render(); window.scrollTo(0, 0); },
      }, h('span', { class: 'ico', 'aria-hidden': 'true', text: ico }), label)));
  }

  function topbar(sub) {
    return h('div', { class: 'topbar' },
      h('div', { class: 'brand' }, h('h1', null, 'DOJO', h('span', { text: '.' })), sub ? h('span', { class: 'muted small sub', text: sub }) : null),
      state.plan.periodization ? null : h('span', { class: 'badge', text: `Semana ${Lg.weekNumber(state.settings.startDate, Date.now())}` }));
  }

  // ================================================================ início

  function estMinutes(day) {
    return Math.max(10, Math.round(Lg.daySeconds(day, EXERCISES) / 300) * 5);
  }

  function viewHome() {
    const plan = state.plan;
    const nextIdx = Lg.nextDayIndex(plan, state.history);
    const next = plan.days[nextIdx];
    const wrap = h('main', { class: 'screen' }, topbar());
    wrap.appendChild(h('div', { class: 'prog-head' },
      h('div', { class: 'grow' }, h('div', { class: 'tiny muted', text: 'Programa' }), h('div', { class: 'ttl', text: plan.name || 'Meu treino' })),
      h('button', { class: 'btn sm ghost', onclick: () => openPage('programs') }, 'Trocar'),
      h('button', { class: 'icon-btn sm', 'aria-label': 'Editar', title: 'Editar treino', onclick: () => openPage('editor') }, '✎')));
    const ph = currentPhase();
    if (ph) {
      wrap.appendChild(h('div', { class: 'list mt-s' }, h('div', { class: 'list-row phase-row', onclick: openPhaseModal },
        h('span', { class: 'grow' }, h('div', { class: 'ttl', text: ph.done ? 'Ciclo de 26 semanas concluído' : ph.label }),
          h('div', { class: 'tiny muted', text: ph.deload ? 'Semana leve: mesmas cargas −10%, metade das séries' : `Principais a ~${ph.pct[0]}–${ph.pct[1]}% do 1RM` })),
        h('span', { class: 'chev', text: '›' }))));
    }

    if (state.active) {
      wrap.appendChild(h('div', { class: 'card hero tap', onclick: () => { ui.sessionOpen = true; render(); } },
        h('div', { class: 'row between' },
          h('div', { class: 'grow' }, h('div', { class: 'day-num', text: 'Em andamento' }), h('h2', { text: `${state.active.dayName} – ${state.active.title}` })),
          h('span', { class: 'badge accent', 'data-clock': 'session' }, '')),
        h('p', { class: 'muted small mt-s', text: 'Toque para continuar.' })));
    } else if (next) {
      wrap.appendChild(heroCard(next));
    }

    wrap.appendChild(h('div', { class: 'section-title', text: 'Semana' }));
    const list = h('div', { class: 'list' });
    plan.days.forEach((d, i) => { if (state.active || i !== nextIdx) list.appendChild(dayRow(d)); });
    if (list.children.length) wrap.appendChild(list);
    const restDays = 7 - plan.days.length;
    if (restDays > 0) wrap.appendChild(h('p', { class: 'tiny muted mt-s', text: `+ ${restDays} dia${restDays > 1 ? 's' : ''} de descanso. Evite treinar o mesmo músculo pesado em dias seguidos.` }));

    if (Native.available && ui.backup.known && !ui.backup.configured && state.history.length) {
      wrap.appendChild(h('div', { class: 'list mt' }, h('div', { class: 'list-row', onclick: () => Native.post({ type: 'pickBackupFolder' }) },
        h('span', { class: 'grow' }, h('div', { class: 'ttl', text: 'Ative o backup automático' }),
          h('div', { class: 'tiny muted', text: 'Para não perder seu progresso ao atualizar ou trocar de celular' })),
        h('span', { class: 'chev', text: '›' }))));
    }
    const recent = state.history.slice().sort((a, b) => b.startedAt - a.startedAt).slice(0, 3);
    wrap.appendChild(h('div', { class: 'section-title', text: 'Recentes' }));
    if (!recent.length) wrap.appendChild(h('div', { class: 'card empty', text: 'Nenhum treino ainda. Bora começar!' }));
    else wrap.appendChild(h('div', { class: 'list' }, recent.map(historyRow)));

    wrap.appendChild(h('div', { class: 'list mt' },
      h('div', { class: 'list-row', onclick: () => openPage('guide') },
        h('span', { class: 'grow' }, h('div', { class: 'ttl', text: 'Guia de treino' }), h('div', { class: 'tiny muted', text: 'Volume, divisões, progressão e segurança' })),
        h('span', { class: 'chev', text: '›' }))));
    return wrap;
  }

  function heroCard(day) {
    const done = state.history.filter((s) => s.dayId === day.id && s.finishedAt).sort((a, b) => b.startedAt - a.startedAt)[0];
    const n = day.items.length;
    const card = h('div', { class: 'card hero' },
      h('div', { class: 'row between' },
        h('div', { class: 'grow' },
          h('div', { class: 'day-num', text: `Próximo · ${day.name}` }),
          h('h2', { text: day.title })),
        day.mode === 'circuit' ? h('span', { class: 'badge accent', text: `Circuito ${day.rounds}×` } ) : null),
      h('p', { class: 'tiny muted mt-s', text: n ? `${n} exercício${n > 1 ? 's' : ''} · ~${estMinutes(day)} min${done ? ` · último ${fmtDate(done.startedAt)}` : ''}` : 'Sem exercícios ainda. Toque no ✎ para montar este treino.' }));
    if (n) {
      card.appendChild(h('div', { class: 'thumbs' }, day.items.map((it) => h('img', { src: thumbSrc(EXERCISES[it.ex].gifs[0]), alt: EXERCISES[it.ex].name, title: EXERCISES[it.ex].name, loading: 'lazy' }))));
      card.appendChild(h('details', { class: 'fold mt-s' },
        h('summary', { class: 'small muted' }, 'Ver exercícios'),
        h('table', { class: 'tbl mt-s' }, h('tbody', null, day.items.map((it) => h('tr', null,
          h('td', { text: EXERCISES[it.ex].name }), h('td', { class: 'muted', text: Lg.prescription(it, EXERCISES[it.ex]) })))))));
    }
    card.appendChild(h('button', { class: 'btn primary block mt', onclick: () => confirmStart(day) }, '▶ Começar treino'));
    return card;
  }

  function dayRow(day) {
    const n = day.items.length;
    return h('div', { class: 'list-row', onclick: () => confirmStart(day) },
      h('span', { class: 'grow' },
        h('div', { class: 'ttl' }, h('span', { class: 'muted', text: `${day.name} · ` }), day.title),
        h('div', { class: 'tiny muted', text: n ? `${n} exercício${n > 1 ? 's' : ''} · ~${estMinutes(day)} min${day.mode === 'circuit' ? ' · circuito' : ''}` : 'Vazio' })),
      h('span', { class: 'chev', text: '›' }));
  }

  function historyRow(s) {
    const day = findDay(s.dayId);
    const st = Lg.sessionStats(s);
    const dur = s.finishedAt ? Lg.fmtClock((s.finishedAt - s.startedAt) / 1000) : '–';
    return h('div', { class: 'list-row', onclick: () => openHistoryModal(s) },
      h('span', { class: 'grow' },
        h('div', { class: 'ttl', text: day ? `${day.name} – ${day.title}` : s.dayId }),
        h('div', { class: 'tiny muted', text: `${fmtDate(s.startedAt, { weekday: 'short', day: '2-digit', month: 'short' })} · ${dur} · ${st.sets} séries${st.volume ? ` · ${st.volume.toLocaleString('pt-BR')} kg` : ''}` })),
      h('span', { class: 'chev', text: '›' }));
  }

  function challengeCard() {
    const tests = state.challenge.slice().sort((a, b) => b.t - a.t);
    const last = tests[0];
    const best = tests.reduce((b, c) => (b === null || (c.w || 0) > (b.w || 0) ? c : b), null);
    let due = null;
    if (last) due = Lg.daysUntil(last.t + CHALLENGE.everyDays * Lg.DAY_MS, Date.now());
    return h('div', { class: 'card' },
      h('div', { class: 'ex-head' },
        h('img', { src: thumbSrc('barra_carga'), alt: 'Barra fixa com carga', onclick: () => openExerciseModal('barra_carga') }),
        h('div', { class: 'grow' },
          h('div', { class: 'ex-name', text: 'Barra fixa com carga' }),
          h('p', { class: 'muted small', text: CHALLENGE.text }),
          h('div', { class: 'row wrap', style: null },
            best ? h('span', { class: 'badge gold', text: `Recorde: +${Lg.fmtKg(best.w)} × ${best.r}` }) : h('span', { class: 'badge', text: 'Sem teste ainda' }),
            due === null ? null : due <= 0
              ? h('span', { class: 'badge accent', text: 'Hora de testar!' })
              : h('span', { class: 'badge', text: `Próximo teste em ${due} dia${due > 1 ? 's' : ''}` })))),
      h('button', { class: 'btn ghost block sm', onclick: openChallengeModal }, '+ Registrar teste'));
  }

  // ================================================================ sessão

  function confirmStart(day) {
    if (!day.items.length) { toast('Adicione exercícios a este treino primeiro.'); openPage('editor'); return; }
    if (state.active) {
      if (state.active.dayId === day.id) { ui.sessionOpen = true; render(); return; }
      confirmModal('Já existe um treino em andamento', `Descartar "${state.active.dayName}" e começar ${day.name}?`, 'Descartar e começar', () => startSession(day));
      return;
    }
    startSession(day);
  }

  /** Fase da periodização do plano ativo nesta semana (ou null). */
  function currentPhase() {
    const w = Lg.planWeek(state.plan, Date.now());
    return w ? Object.assign(Lg.phaseInfo(state.plan.periodization, w.week), { done: w.done }) : null;
  }

  function startSession(day) {
    const phase = state.plan.days.includes(day) ? currentPhase() : null;
    const items = phase ? Lg.applyPhase(clone(day.items), phase) : clone(day.items);
    const rounds = day.mode === 'circuit' ? (day.rounds || 4) : null;
    state.active = {
      id: uid(), dayId: day.id, dayName: day.name, title: day.title, mode: day.mode, rounds, roundRest: day.roundRest || 120,
      items, startedAt: Date.now(), rest: null,
      phase: phase ? { label: phase.label, pct: phase.pct, deload: phase.deload } : null,
      entries: items.map((it) => ({ uid: it.uid, ex: it.ex, sets: Array.from({ length: rounds || it.sets }, () => emptySet()) })),
    };
    if (!state.settings.startDate) state.settings.startDate = Date.now();
    save();
    ui.sessionOpen = true;
    updateWake();
    render();
    window.scrollTo(0, 0);
  }

  function emptySet() { return { w: null, r: null, sec: null, m: null, done: false }; }

  function viewSession() {
    const a = state.active;
    const ov = h('section', { class: 'overlay', id: 'session', 'aria-label': 'Treino' });
    ov.appendChild(h('div', { class: 'session-top' },
      h('button', { class: 'icon-btn', 'aria-label': 'Minimizar', onclick: () => { ui.sessionOpen = false; render(); } }, '←'),
      h('div', { class: 'grow' },
        h('div', { class: 'ex-name', text: `${a.dayName} – ${a.title}` }),
        h('div', { class: 'small muted' }, 'Tempo ', h('span', { class: 'clock', 'data-clock': 'session' }, ''))),
      h('button', { class: 'btn primary sm', onclick: finishPrompt }, 'Finalizar')));
    const body = h('div', { class: 'session-body stack' });
    if (a.mode === 'circuit') body.appendChild(circuitView(a));
    else a.items.forEach((it, i) => body.appendChild(exerciseCard(a, it, i)));
    body.appendChild(h('button', { class: 'btn ghost block', onclick: finishPrompt }, 'Finalizar treino'));
    body.appendChild(h('button', { class: 'btn danger block', onclick: () => confirmModal('Descartar treino?', 'As séries desta sessão serão apagadas.', 'Descartar', discardSession) }, 'Descartar'));
    ov.appendChild(body);
    if (a.rest) ov.appendChild(restBar());
    return ov;
  }

  /** Carga do bloco para um principal, calculada pelo 1RM estimado do histórico. */
  function mainLoadLine(it, ex, ph) {
    if (ex.load === 'bw') return h('div', { class: 'suggest up', text: `${ph.label} · carga extra para ~${ph.pct[0]}–${ph.pct[1]}% do seu máximo` });
    const rec = Lg.personalRecords(state.history, it.ex, ex).find((r) => r.key === 'e1rm');
    const range = rec ? Lg.loadRange(rec.value, ph.pct, ph.deload, state.settings.step >= 1 ? state.settings.step : 2.5) : null;
    return h('div', { class: 'suggest up', text: range
      ? `${ph.label} · carga: ${Lg.fmtKg(range[0])}–${Lg.fmtKg(range[1])} (1RM estimado ${Lg.fmtKg(rec.value)})`
      : `${ph.label} · ~${ph.pct[0]}–${ph.pct[1]}% do 1RM. Registre um treino para o app calcular a carga em kg.` });
  }

  function exerciseCard(a, it, i) {
    const ex = EXERCISES[it.ex];
    const last = Lg.lastEntry(state.history, it.uid, it.ex);
    const sug = Lg.suggest(it, ex, last, state.settings);
    const entry = a.entries[i];
    const doneCount = Lg.doneSets(entry).length;
    const card = h('div', { class: `card ${doneCount >= entry.sets.length ? 'done' : ''}` },
      h('div', { class: 'ex-head' },
        h('img', { src: thumbSrc(ex.gifs[0]), alt: ex.name, onclick: () => openExerciseModal(it.ex) }),
        h('div', { class: 'grow' },
          h('div', { class: 'ex-name', text: ex.name }),
          h('div', { class: 'muted small', text: `${Lg.prescription(it, ex)} · descanso ${Lg.fmtRest(it.rest)}` }),
          it.note ? h('div', { class: 'tiny', text: it.note }) : null),
        h('button', { class: 'icon-btn', 'aria-label': `Como fazer ${ex.name}`, onclick: () => openExerciseModal(it.ex) }, 'ⓘ')),
      it.main && a.phase ? mainLoadLine(it, ex, a.phase) : null,
      h('div', { class: `suggest ${sug.kind}`, text: sug.text }));
    const sets = h('div', { class: 'sets' });
    entry.sets.forEach((s, si) => sets.appendChild(setRow(a, it, ex, i, si, last, sug)));
    card.appendChild(sets);
    card.appendChild(h('div', { class: 'set-tools' },
      h('button', { class: 'btn ghost sm', onclick: () => { entry.sets.push(emptySet()); save(); render(); } }, '+ série'),
      entry.sets.length > 1 ? h('button', { class: 'btn ghost sm', onclick: () => { entry.sets.pop(); save(); render(); } }, '− série') : null));
    return card;
  }

  function circuitView(a) {
    const wrap = h('div', { class: 'stack' });
    wrap.appendChild(h('div', { class: 'card' },
      h('div', { class: 'row between' },
        h('div', null, h('div', { class: 'ex-name', text: `Circuito · ${a.rounds} voltas` }),
          h('div', { class: 'muted small', text: `Faça os exercícios em sequência. Descanso entre voltas: ${Lg.fmtRest(a.roundRest)}.` })),
        h('div', { class: 'row' },
          h('button', { class: 'icon-btn', 'aria-label': 'Menos uma volta', onclick: () => changeRounds(-1) }, '−'),
          h('button', { class: 'icon-btn', 'aria-label': 'Mais uma volta', onclick: () => changeRounds(1) }, '+')))));
    for (let r = 0; r < a.rounds; r++) {
      const allDone = a.entries.every((e) => e.sets[r] && e.sets[r].done);
      const card = h('div', { class: `card ${allDone ? 'done' : ''}` },
        h('div', { class: 'round-title' }, h('h3', { text: `Volta ${r + 1}` }), allDone ? h('span', { class: 'badge ok', text: 'Concluída' }) : null));
      a.items.forEach((it, i) => {
        const ex = EXERCISES[it.ex];
        const last = Lg.lastEntry(state.history, it.uid, it.ex);
        const sug = Lg.suggest(it, ex, last, state.settings);
        card.appendChild(h('div', { class: 'circuit-item' },
          h('div', { class: 'ex-head' },
            h('img', { src: thumbSrc(ex.gifs[0]), alt: ex.name, onclick: () => openExerciseModal(it.ex) }),
            h('div', { class: 'grow' }, h('div', { class: 'ex-name', text: ex.name }), h('div', { class: 'muted small', text: Lg.prescription(it, ex) }))),
          r === 0 ? h('div', { class: `suggest ${sug.kind}`, text: sug.text }) : null,
          h('div', { class: 'sets' }, setRow(a, it, ex, i, r, last, sug))));
      });
      wrap.appendChild(card);
    }
    return wrap;
  }

  function changeRounds(d) {
    const a = state.active;
    const n = Math.min(8, Math.max(1, a.rounds + d));
    if (n === a.rounds) return;
    if (n < a.rounds && a.entries.some((e) => e.sets[n] && e.sets[n].done)) { toast('Essa volta já tem séries feitas.'); return; }
    a.rounds = n;
    a.entries.forEach((e) => { while (e.sets.length < n) e.sets.push(emptySet()); e.sets.length = n; });
    save();
    render();
  }

  /** Valores sugeridos para preencher a série (placeholder). */
  function prefill(entry, si, last, sug, it, ex) {
    const prev = entry.sets.slice(0, si).reverse().find((s) => s.done);
    const lastSet = last && last.sets ? Lg.doneSets(last)[si] || Lg.doneSets(last).slice(-1)[0] : null;
    let w = null;
    if (prev && prev.w !== null) w = prev.w;
    else if (sug && sug.weight !== undefined && sug.weight !== null) w = sug.weight;
    else if (lastSet && lastSet.w !== null) w = lastSet.w;
    const t = Lg.itemType(it, ex);
    let r = null;
    if (t === 'reps') r = it.max;
    else if (t === 'max') r = lastSet && lastSet.r ? lastSet.r : null;
    return { w, r, sec: t === 'time' ? (sug.target || it.max) : null, m: t === 'distance' ? it.max : null };
  }

  function field(value, placeholder, unit, label, onInput) {
    return h('label', { class: 'field' },
      h('input', {
        type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': label,
        value: numStr(value), placeholder: placeholder === null || placeholder === undefined ? '' : numStr(placeholder),
        oninput: (e) => onInput(parseNum(e.target.value)),
      }),
      h('span', { class: 'unit', text: unit }));
  }

  function setRow(a, it, ex, i, si, last, sug) {
    const entry = a.entries[i];
    const s = entry.sets[si];
    const t = Lg.itemType(it, ex);
    const pf = prefill(entry, si, last, sug, it, ex);
    const upd = (k) => (v) => { s[k] = v; save(); };
    const label = String(si + 1);
    const cells = [];
    let cls = 'set-row';

    if (t === 'interval') {
      cls += ' one';
      const iv = it.interval || { work: 20, rest: 40, reps: 6 };
      cells.push(h('button', { class: 'btn sm', onclick: () => runInterval(iv, () => markDone(i, si, true)) }, `▶ Intervalos ${iv.work}/${iv.rest} ×${iv.reps}`));
    } else if (t === 'time') {
      cls += ' timeish';
      if (Lg.timeInMinutes(it)) {
        const toMin = (v) => (v === null || v === undefined ? v : Math.round((v / 60) * 10) / 10);
        cells.push(field(toMin(s.sec), toMin(pf.sec), 'min', 'Minutos', (v) => { s.sec = v === null ? null : Math.round(v * 60); save(); }));
      } else cells.push(field(s.sec, pf.sec, 's', 'Segundos', upd('sec')));
      cells.push(h('button', { class: 'icon-btn', 'aria-label': 'Iniciar cronômetro', onclick: () => {
        // Usa o tempo que a pessoa digitou; senão, o sugerido.
        const dur = s.sec > 0 ? s.sec : (pf.sec || it.max);
        runCountdown(dur, ex.name, () => { s.sec = dur; markDone(i, si, true); });
      } }, '▶'));
    } else if (t === 'distance') {
      cells.push(field(s.w, pf.w, 'kg', 'Carga', upd('w')));
      cells.push(field(s.m, pf.m, 'm', 'Distância', upd('m')));
    } else if (ex.load === 'none') {
      cls += ' one';
      cells.push(field(s.r, pf.r, 'reps', 'Repetições', upd('r')));
    } else {
      cells.push(field(s.w, pf.w, ex.load === 'bw' ? '+kg' : 'kg', 'Carga', upd('w')));
      cells.push(field(s.r, pf.r, 'reps', 'Repetições', upd('r')));
    }
    return h('div', { class: `${cls}${s.done ? ' done' : ''}` },
      h('span', { class: 'idx', text: label }),
      cells,
      h('button', {
        class: `check${s.done ? ' on' : ''}`, 'aria-label': s.done ? 'Desmarcar série' : 'Concluir série', 'aria-pressed': s.done ? 'true' : 'false',
        onclick: () => {
          if (!s.done) {
            if (s.w === null && pf.w !== null && ex.load !== 'none') s.w = pf.w;
            if (s.r === null && pf.r !== null) s.r = pf.r;
            if (s.sec === null && pf.sec !== null) s.sec = pf.sec;
            if (s.m === null && pf.m !== null) s.m = pf.m;
            if ((t === 'reps' || t === 'max') && !(s.r > 0)) { toast('Informe as repetições.'); return; }
            if (ex.load === 'load' && s.w === null) { toast('Informe a carga.'); return; }
          }
          markDone(i, si, !s.done);
        },
      }, '✓'));
  }

  function markDone(i, si, done) {
    const a = state.active;
    if (!a) return;
    const s = a.entries[i].sets[si];
    s.done = done;
    if (done) {
      const it = a.items[i];
      let restSec = it.rest;
      let label = 'Descanso';
      if (a.mode === 'circuit') {
        const roundDone = a.entries.every((e) => e.sets[si] && e.sets[si].done);
        if (roundDone) { restSec = si < a.rounds - 1 ? a.roundRest : 0; label = 'Descanso entre voltas'; }
      }
      const everything = a.entries.every((e) => e.sets.every((x) => x.done));
      if (everything) { a.rest = null; cue.end(); toast('Treino completo! Toque em Finalizar.'); }
      else if (restSec > 0) startRest(restSec, label);
    }
    save();
    render();
  }

  // ---------------------------------------------------------------- descanso

  function startRest(sec, label) {
    state.active.rest = { endAt: Date.now() + sec * 1000, total: sec, label, lastBeep: null, finished: false };
  }

  function restBar() {
    const r = state.active.rest;
    const adj = (d) => { r.endAt += d * 1000; r.total = Math.max(1, r.total + d); r.finished = false; save(); tick(); };
    return h('div', { class: 'restbar', id: 'restbar' },
      h('div', { class: 'inner' },
        h('div', { class: 'row between' },
          h('div', null, h('div', { class: 'small muted', id: 'rest-label', text: r.label }), h('div', { class: 'time', id: 'rest-time' }, '')),
          h('div', { class: 'row' },
            h('button', { class: 'btn sm', onclick: () => adj(-15) }, '−15'),
            h('button', { class: 'btn sm', onclick: () => adj(15) }, '+15'),
            h('button', { class: 'btn sm primary', onclick: () => { state.active.rest = null; save(); render(); } }, 'Pular'))),
        h('div', { class: 'progress' }, h('i', { id: 'rest-prog' }))));
  }

  // ---------------------------------------------------------------- finalizar

  function finishPrompt() {
    const a = state.active;
    const any = a.entries.some((e) => Lg.doneSets(e).length);
    if (!any) {
      confirmModal('Nenhuma série concluída', 'Deseja descartar este treino?', 'Descartar', discardSession);
      return;
    }
    const pending = a.entries.reduce((n, e) => n + e.sets.filter((s) => !s.done).length, 0);
    if (pending) confirmModal('Finalizar treino?', `Ainda há ${pending} série(s) não marcadas. Elas não serão salvas.`, 'Finalizar', finishSession);
    else finishSession();
  }

  function finishSession() {
    setTimeout(() => autoBackup(true), 0);
    const a = state.active;
    const session = {
      id: a.id, dayId: a.dayId, startedAt: a.startedAt, finishedAt: Date.now(),
      entries: a.entries.map((e) => ({ uid: e.uid, ex: e.ex, sets: Lg.doneSets(e) })).filter((e) => e.sets.length),
    };
    const records = Lg.prs(session, state.history, EXERCISES, state.settings);
    state.history.push(session);
    state.active = null;
    save();
    setKeepAwake(false);
    ui.sessionOpen = false;
    render();
    openSummaryModal(session, records);
  }

  function discardSession() {
    state.active = null;
    save();
    setKeepAwake(false);
    ui.sessionOpen = false;
    render();
  }

  // ================================================================ modais

  function openModal(build, opts) {
    const m = { opts: opts || {} };
    const close = () => closeModal(m);
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'grab' }));
    build(box, close);
    m.el = h('div', { class: 'modal-wrap', onclick: (e) => { if (e.target === m.el) close(); } }, box);
    ui.modals.push(m);
    root.appendChild(m.el);
    return m;
  }

  function closeModal(m) {
    const i = ui.modals.indexOf(m || ui.modals[ui.modals.length - 1]);
    if (i < 0) return;
    const [mm] = ui.modals.splice(i, 1);
    mm.el.remove();
    if (mm.opts.onClose) mm.opts.onClose();
  }

  function openPhaseModal() {
    const per = Lg.PERIODS[state.plan.periodization];
    const ph = currentPhase();
    openModal((box, close) => {
      box.append(h('h2', { text: 'Periodização' }), h('p', { class: 'small muted', text: `${ph.label}. Toda 4ª semana é deload.` }));
      box.append(h('table', { class: 'tbl mt' }, h('tbody', null, per.blocks.map((b) => h('tr', { class: ph.block === b ? 'cur' : null },
        h('td', { text: b.from === b.to ? `Sem. ${b.from}` : `Sem. ${b.from}–${b.to}` }),
        h('td', { text: b.name }),
        h('td', { class: 'muted', text: b.test ? 'teste de 1RM' : `${b.main.sets}×${b.main.min}–${b.main.max} · ${b.pct[0]}–${b.pct[1]}%` }))))));
      const shift = (d) => { state.plan.startedAt = (state.plan.startedAt || Date.now()) - d * 7 * Lg.DAY_MS; save(); close(); render(); openPhaseModal(); };
      box.append(h('p', { class: 'tiny muted mt', text: 'Começou o plano antes ou pulou semanas? Ajuste a semana atual:' }),
        h('div', { class: 'row mt-s' },
          h('button', { class: 'btn ghost grow', disabled: ph.week <= 1, onclick: () => shift(-1) }, '← Semana anterior'),
          h('button', { class: 'btn ghost grow', disabled: ph.week >= per.weeks, onclick: () => shift(1) }, 'Próxima semana →')),
        h('button', { class: 'btn ghost block mt-s', onclick: () => { close(); confirmModal('Recomeçar o ciclo?', 'Volta para a semana 1 (Base). O histórico é mantido.', 'Recomeçar', () => { state.plan.startedAt = Date.now(); save(); render(); }); } }, 'Recomeçar na semana 1'),
        h('button', { class: 'btn block mt-s', onclick: close }, 'Fechar'));
    });
  }

  function confirmModal(title, text, okLabel, onOk) {
    openModal((box, close) => {
      box.append(h('h2', { text: title }), h('p', { class: 'muted', text }),
        h('div', { class: 'row', style: null },
          h('button', { class: 'btn ghost grow', onclick: close }, 'Cancelar'),
          h('button', { class: 'btn primary grow', onclick: () => { close(); onOk(); } }, okLabel)));
      box.lastChild.classList.add('mt');
    });
  }

  function openSummaryModal(session, records) {
    const st = Lg.sessionStats(session);
    const day = findDay(session.dayId);
    openModal((box, close) => {
      box.append(
        h('h2', { text: 'Treino concluído 💪' }),
        h('p', { class: 'muted', text: day ? `${day.name} – ${day.title}` : '' }),
        h('div', { class: 'stat-grid' },
          h('div', { class: 'stat' }, h('b', { text: Lg.fmtClock((session.finishedAt - session.startedAt) / 1000) }), h('span', { text: 'duração' })),
          h('div', { class: 'stat' }, h('b', { text: String(st.sets) }), h('span', { text: 'séries' })),
          h('div', { class: 'stat' }, h('b', { text: st.volume ? `${st.volume.toLocaleString('pt-BR')}` : '–' }), h('span', { text: 'volume (kg)' }))));
      if (records.length) {
        box.append(h('h3', { text: 'Recordes 🏆' }), h('ul', null, records.map((r) => h('li', null,
          h('span', { class: 'pr', text: EXERCISES[r.ex].name }), ` – ${r.label}: ${Lg.fmtNum(r.value)} (antes ${Lg.fmtNum(r.previous)})`))));
      }
      box.append(h('button', { class: 'btn primary block', onclick: close }, 'Fechar'));
    });
  }

  function setsSummary(e) {
    const ex = EXERCISES[e.ex];
    const t = Lg.typeOf(ex);
    return e.sets.map((s) => {
      if (t === 'time') return Lg.fmtDur(s.sec);
      if (t === 'distance') return `${numStr(s.w)}kg×${s.m || 0}m`;
      if (t === 'interval') return '✓';
      if (s.w !== null && s.w !== undefined && (ex.load !== 'bw' || s.w !== 0)) return `${numStr(s.w)}×${s.r}`;
      return `${s.r}`;
    }).join(' · ');
  }

  function openHistoryModal(s) {
    const day = findDay(s.dayId);
    openModal((box, close) => {
      box.append(h('h2', { text: day ? `${day.name} – ${day.title}` : s.dayId }),
        h('p', { class: 'muted small', text: new Date(s.startedAt).toLocaleString('pt-BR') }),
        h('table', { class: 'tbl' }, h('tbody', null, s.entries.map((e) => h('tr', null,
          h('td', { text: EXERCISES[e.ex] ? EXERCISES[e.ex].name : e.ex }), h('td', { text: setsSummary(e) }))))),
        h('div', { class: 'row' },
          h('button', { class: 'btn danger grow', onclick: () => confirmModal('Apagar treino?', 'Essa ação não pode ser desfeita.', 'Apagar', () => {
            state.history = state.history.filter((x) => x.id !== s.id); save(); close(); render();
          }) }, 'Apagar'),
          h('button', { class: 'btn grow', onclick: close }, 'Fechar')));
    });
  }

  function openChallengeModal() {
    const form = { w: null, r: 1 };
    openModal((box, close) => {
      box.append(h('h2', { text: 'Teste: barra fixa com carga' }),
        h('p', { class: 'muted small', text: 'Registre a maior carga extra que você levantou com técnica limpa.' }),
        h('div', { class: 'form-grid' },
          h('div', null, h('label', { class: 'lbl', text: 'Carga extra (kg)' }), field(null, '0', 'kg', 'Carga extra', (v) => { form.w = v; })),
          h('div', null, h('label', { class: 'lbl', text: 'Repetições' }), field(1, '1', 'reps', 'Repetições', (v) => { form.r = v; }))));
      const tests = state.challenge.slice().sort((a, b) => a.t - b.t);
      if (tests.length > 1) box.append(h('h3', { text: 'Evolução (carga extra)' }), chart(tests.map((c) => ({ t: c.t, v: c.w || 0 }))));
      if (tests.length) {
        box.append(h('table', { class: 'tbl' }, h('tbody', null, tests.slice().reverse().map((c) => h('tr', null,
          h('td', { text: fmtDate(c.t, { day: '2-digit', month: 'short', year: 'numeric' }) }),
          h('td', { text: `+${Lg.fmtKg(c.w || 0)} × ${c.r}` }),
          h('td', null, h('button', { class: 'chip', 'aria-label': 'Apagar teste', onclick: () => { state.challenge = state.challenge.filter((x) => x !== c); save(); close(); render(); } }, '✕')))))));
      }
      box.append(h('div', { class: 'row' },
        h('button', { class: 'btn ghost grow', onclick: close }, 'Cancelar'),
        h('button', { class: 'btn primary grow', onclick: () => {
          if (form.w === null || !(form.r > 0)) { toast('Informe carga e repetições.'); return; }
          state.challenge.push({ t: Date.now(), w: form.w, r: form.r });
          save(); close(); render(); toast('Teste registrado. Próximo em 4 semanas!');
        } }, 'Salvar')));
    });
  }

  // ================================================================ timers

  /** Executor em tela cheia para contagem regressiva e intervalos (baseado em timestamps). */
  function startRunner(phases, title, onComplete) {
    const total = phases.reduce((a, p) => a + p.sec, 0);
    const r = { phases, total, startAt: Date.now(), pausedAt: null, pausedMs: 0, lastPhase: -1, lastSec: null, done: false, onComplete };
    const stop = () => { ui.runner = null; r.el.remove(); };
    r.el = h('div', { class: 'runner', id: 'runner' },
      h('div', { class: 'phase', id: 'run-phase' }, ''),
      h('div', { class: 'big-clock', id: 'run-clock' }, ''),
      h('p', { class: 'muted', style: null, id: 'run-sub', text: title }),
      h('div', { class: 'progress' }, h('i', { id: 'run-prog' })),
      h('div', { class: 'row', style: null },
        h('button', { class: 'btn ghost grow', onclick: () => confirmModal('Parar o timer?', '', 'Parar', stop) }, 'Parar'),
        h('button', { class: 'btn primary grow', id: 'run-pause', onclick: () => {
          if (r.pausedAt) { r.pausedMs += Date.now() - r.pausedAt; r.pausedAt = null; } else r.pausedAt = Date.now();
          tick();
        } }, 'Pausar')));
    r.el.lastChild.classList.add('mt');
    r.stop = stop;
    ui.runner = r;
    root.appendChild(r.el);
    tick();
    schedule();
  }

  function runCountdown(sec, title, onComplete) {
    startRunner([{ kind: 'prep', label: 'Prepare-se', sec: 5 }, { kind: 'work', label: 'Vai!', sec }], title, onComplete);
  }

  function runInterval(iv, onComplete) {
    const phases = [{ kind: 'prep', label: 'Prepare-se', sec: 5 }];
    for (let k = 0; k < iv.reps; k++) {
      phases.push({ kind: 'work', label: `Forte ${k + 1}/${iv.reps}`, sec: iv.work });
      if (k < iv.reps - 1 && iv.rest > 0) phases.push({ kind: 'rest', label: `Leve ${k + 1}/${iv.reps}`, sec: iv.rest });
    }
    startRunner(phases, `${iv.work}s forte / ${iv.rest}s leve × ${iv.reps}`, onComplete);
  }

  function tickRunner(now) {
    const r = ui.runner;
    if (!r || r.done) return;
    const elapsed = ((r.pausedAt || now) - r.startAt - r.pausedMs) / 1000;
    let acc = 0; let idx = r.phases.length - 1; let remain = 0;
    for (let k = 0; k < r.phases.length; k++) {
      if (elapsed < acc + r.phases[k].sec) { idx = k; remain = acc + r.phases[k].sec - elapsed; break; }
      acc += r.phases[k].sec;
    }
    const finished = elapsed >= r.total;
    const p = r.phases[idx];
    if (finished) {
      r.done = true;
      cue.end();
      r.stop();
      if (r.onComplete) r.onComplete();
      else toast('Timer concluído!');
      return;
    }
    if (idx !== r.lastPhase) {
      if (r.lastPhase !== -1) (p.kind === 'work' ? cue.go : cue.rest)();
      r.lastPhase = idx;
    }
    const secCeil = Math.ceil(remain);
    if (secCeil !== r.lastSec) {
      if (secCeil <= 3 && secCeil > 0 && !r.pausedAt) cue.tick();
      r.lastSec = secCeil;
    }
    r.el.className = `runner ${p.kind}`;
    setText('run-phase', r.pausedAt ? 'Pausado' : p.label);
    document.getElementById('run-phase').className = `phase ${p.kind}`;
    setText('run-clock', Lg.fmtClock(secCeil));
    setText('run-pause', r.pausedAt ? 'Continuar' : 'Pausar');
    const bar = document.getElementById('run-prog');
    if (bar) bar.style.transform = `scaleX(${Math.min(1, elapsed / r.total).toFixed(3)})`;
  }

  // Cronômetro da aba Timer
  const sw = { startAt: null, acc: 0, laps: [] };
  function swElapsed(now) { return sw.acc + (sw.startAt ? now - sw.startAt : 0); }
  function fmtMs(ms) { const t = Math.floor(ms / 100); return `${Lg.fmtClock(Math.floor(t / 10))}.${t % 10}`; }

  const countdownPresets = [30, 45, 60, 90, 120, 150, 180];
  const tset = { cd: 60, work: 20, rest: 40, reps: 6 };

  function viewTimer() {
    const wrap = h('main', { class: 'screen' }, topbar('Timer'));
    const modes = [['stopwatch', 'Cronômetro'], ['countdown', 'Regressivo'], ['interval', 'Intervalos']];
    wrap.appendChild(h('div', { class: 'seg', role: 'tablist' }, modes.map(([id, l]) => h('button', {
      class: ui.timerMode === id ? 'on' : '', role: 'tab', 'aria-selected': ui.timerMode === id ? 'true' : 'false',
      onclick: () => { ui.timerMode = id; render(); },
    }, l))));
    const card = h('div', { class: 'card', style: null });
    wrap.appendChild(card);
    if (ui.timerMode === 'stopwatch') {
      card.append(...[h('div', { class: 'big-clock', id: 'sw-clock', text: fmtMs(swElapsed(Date.now())) }),
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost grow', onclick: () => {
            if (sw.startAt) { sw.laps.unshift(swElapsed(Date.now())); render(); } else { sw.acc = 0; sw.laps = []; render(); }
          } }, sw.startAt ? 'Volta' : 'Zerar'),
          h('button', { class: 'btn primary grow', onclick: () => {
            if (sw.startAt) { sw.acc += Date.now() - sw.startAt; sw.startAt = null; } else sw.startAt = Date.now();
            render();
          } }, sw.startAt ? 'Pausar' : 'Iniciar')),
        sw.laps.length ? h('div', { class: 'laps' }, sw.laps.map((l, k) => h('div', { class: 'row between' },
          h('span', { class: 'muted', text: `Volta ${sw.laps.length - k}` }),
          h('span', { text: fmtMs(l - (sw.laps[k + 1] || 0)) }), h('span', { class: 'muted', text: fmtMs(l) })))) : null].filter(Boolean));
    } else if (ui.timerMode === 'countdown') {
      card.append(h('div', { class: 'big-clock', text: Lg.fmtClock(tset.cd) }),
        h('div', { class: 'chips' }, countdownPresets.map((s) => h('button', { class: `chip${tset.cd === s ? ' on' : ''}`, onclick: () => { tset.cd = s; render(); } }, Lg.fmtRest(s)))),
        h('div', { class: 'row', style: null },
          h('button', { class: 'btn ghost grow', onclick: () => { tset.cd = Math.max(5, tset.cd - 15); render(); } }, '−15s'),
          h('button', { class: 'btn ghost grow', onclick: () => { tset.cd += 15; render(); } }, '+15s')),
        h('button', { class: 'btn primary block', onclick: () => runCountdown(tset.cd, 'Regressivo', null) }, '▶ Iniciar'));
    } else {
      const num = (k, label, unit) => h('div', null, h('label', { class: 'lbl', text: label }),
        field(tset[k], null, unit, label, (v) => { if (v !== null && v >= 0 && v <= 3600) tset[k] = Math.round(v); }));
      card.append(h('p', { class: 'muted small', text: 'Padrão do Dia 5: tiro na esteira 20s forte / 40s leve × 6.' }),
        h('div', { class: 'form-grid' }, num('work', 'Forte', 's'), num('rest', 'Leve', 's'), num('reps', 'Rodadas', 'x')),
        h('button', { class: 'btn primary block', onclick: () => {
          if (!(tset.work > 0) || !(tset.reps > 0)) { toast('Valores inválidos.'); return; }
          runInterval({ work: tset.work, rest: tset.rest, reps: tset.reps }, null);
        } }, '▶ Iniciar intervalos'));
    }
    for (const el of card.children) el.classList.add('mt');
    return wrap;
  }

  // ================================================================ progresso

  function chart(points, opts) {
    const o = opts || {};
    const NS = 'http://www.w3.org/2000/svg';
    const W = 320; const H = 160; const P = { l: 36, r: 12, t: 12, b: 22 };
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'chart');
    svg.setAttribute('role', 'img');
    const mk = (tag, attrs, text) => {
      const e = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
      if (text !== undefined) e.textContent = text;
      svg.appendChild(e);
      return e;
    };
    const vs = points.map((p) => p.v);
    let lo = Math.min(...vs); let hi = Math.max(...vs);
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
    const t0 = points[0].t; const t1 = points[points.length - 1].t;
    const x = (p, k) => (points.length === 1 ? (P.l + W - P.r) / 2
      : P.l + ((t1 > t0 ? (p.t - t0) / (t1 - t0) : k / (points.length - 1)) * (W - P.l - P.r)));
    const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
    for (let g = 0; g <= 3; g++) {
      const gv = lo + ((hi - lo) * g) / 3;
      mk('line', { x1: P.l, y1: y(gv), x2: W - P.r, y2: y(gv), class: 'grid' });
      mk('text', { x: 2, y: y(gv) + 3, class: 'lbl' }, Lg.fmtNum(gv, hi - lo < 12 ? 1 : 0));
    }
    mk('text', { x: P.l, y: H - 6, class: 'lbl' }, fmtDate(t0));
    if (points.length > 1) mk('text', { x: W - P.r, y: H - 6, class: 'lbl', 'text-anchor': 'end' }, fmtDate(t1));
    const line = points.map((p, k) => `${x(p, k).toFixed(1)},${y(p.v).toFixed(1)}`);
    if (points.length > 1) {
      mk('polygon', { points: `${x(points[0], 0)},${H - P.b} ${line.join(' ')} ${x(points[points.length - 1], points.length - 1)},${H - P.b}`, class: 'area' });
    }
    mk('polyline', { points: line.join(' '), class: 'line' });
    points.forEach((p, k) => mk('circle', { cx: x(p, k), cy: y(p.v), r: o.prs && p.pr ? 4.5 : 3.2, class: o.prs && p.pr ? 'pt pr-pt' : 'pt' }));
    const best = Math.max(...vs);
    svg.setAttribute('aria-label', `Gráfico com ${points.length} pontos, melhor ${Lg.fmtNum(best)}`);
    return svg;
  }

  function viewProgress() {
    const wrap = h('main', { class: 'screen' }, topbar('Progresso'));
    const hist = state.history;
    const now = Date.now();
    const weekAgo = now - 7 * Lg.DAY_MS;
    const vol = hist.reduce((a, s) => a + Lg.sessionStats(s).volume, 0);
    wrap.appendChild(h('div', { class: 'stat-grid' },
      h('div', { class: 'stat' }, h('b', { text: String(hist.length) }), h('span', { text: 'treinos' })),
      h('div', { class: 'stat' }, h('b', { text: String(hist.filter((s) => s.startedAt >= weekAgo).length) }), h('span', { text: 'últimos 7 dias' })),
      h('div', { class: 'stat' }, h('b', { text: vol >= 1000 ? `${Lg.fmtNum(vol / 1000)} t` : `${vol}` }), h('span', { text: 'volume total' }))));

    wrap.appendChild(h('div', { class: 'list mt' },
      h('div', { class: 'list-row', onclick: () => openPage('body') },
        h('span', { class: 'grow' }, h('div', { class: 'ttl', text: 'Distribuição muscular' }), h('div', { class: 'tiny muted', text: 'Músculos treinados por semana, no mapa do corpo' })),
        h('span', { class: 'chev', text: '›' }))));
    const exIds = [];
    state.plan.days.forEach((d) => d.items.forEach((it) => { if (!exIds.includes(it.ex)) exIds.push(it.ex); }));
    hist.forEach((se) => se.entries.forEach((e) => { if (EXERCISES[e.ex] && !exIds.includes(e.ex)) exIds.push(e.ex); }));
    if (!ui.progressEx || !exIds.includes(ui.progressEx)) {
      ui.progressEx = exIds.find((id) => hist.some((s) => s.entries.some((e) => e.ex === id))) || exIds[0];
    }
    wrap.appendChild(h('div', { class: 'section-title', text: 'Evolução por exercício' }));
    const sel = h('select', { class: 'select', 'aria-label': 'Exercício', onchange: (e) => { ui.progressEx = e.target.value; render(); } },
      exIds.map((id) => h('option', { value: id, selected: id === ui.progressEx }, EXERCISES[id].name)));
    wrap.appendChild(sel);

    const ex = EXERCISES[ui.progressEx];
    const ser = Lg.series(hist, ui.progressEx, ex, state.settings);
    const card = h('div', { class: 'card', style: null });
    card.classList.add('mt');
    card.append(h('div', { class: 'ex-head' },
      h('img', { src: thumbSrc(ex.gifs[0]), alt: ex.name, onclick: () => openExerciseModal(ui.progressEx) }),
      h('div', { class: 'grow' }, h('div', { class: 'ex-name', text: ex.name }), h('div', { class: 'muted small', text: ser.label }),
        ser.points.length ? h('span', { class: 'badge gold', text: `Melhor: ${Lg.fmtNum(Math.max(...ser.points.map((p) => p.v)))}` }) : null)));
    if (!ser.points.length) card.append(h('p', { class: 'empty', text: 'Sem registros ainda.' }));
    else {
      card.append(chart(ser.points));
      const rows = [];
      hist.slice().sort((a, b) => b.startedAt - a.startedAt).forEach((s) => s.entries.forEach((e) => {
        if (e.ex === ui.progressEx && rows.length < 4) rows.push(h('tr', null, h('td', { text: fmtDate(s.startedAt) }), h('td', { text: setsSummary(e) })));
      }));
      card.append(h('table', { class: 'tbl' }, h('tbody', null, rows)));
    }
    card.append(h('button', { class: 'btn ghost block sm mt', onclick: () => openExerciseModal(ui.progressEx) }, 'Detalhes, recordes e histórico'));
    wrap.appendChild(card);
    if ((Lg.typeOf(ex) === 'max' || ex.load === 'bw') && !state.settings.bodyweight) {
      wrap.appendChild(h('p', { class: 'muted tiny', text: 'Dica: informe seu peso corporal em Ajustes para ver o 1RM estimado de barra e paralelas.' }));
    }
    wrap.appendChild(h('div', { class: 'section-title', text: CHALLENGE.title }));
    wrap.appendChild(challengeCard());
    return wrap;
  }



  // ================================================================ tela do exercício

  function mediaBox(ex, name) {
    return h('div', { class: 'media-box' }, h('img', { class: 'big', src: gifSrc(name), alt: ex.name }));
  }

  const RANGES = [['1m', '1 mês', 30], ['3m', '3 meses', 91], ['1a', '1 ano', 365], ['all', 'Tudo', 0]];

  function openExerciseModal(exId) {
    if (!EXERCISES[exId]) return;
    ui.detail = { exId, tab: 'summary', metric: null, range: 'all', gif: 0 };
    render();
    const el = document.getElementById('detail');
    if (el) el.scrollTop = 0;
  }

  function fmtMetric(v, unit) {
    if (unit === 'kg') return Lg.fmtKg(v);
    if (unit === 's') return Lg.fmtClock(v);
    if (unit === 'kg×reps') return `${Lg.fmtNum(v, 0)} kg·rep`;
    return `${Lg.fmtNum(v)}${unit ? ` ${unit}` : ''}`;
  }

  function viewExerciseDetail() {
    const d = ui.detail;
    const ex = EXERCISES[d.exId];
    const ov = h('section', { class: 'overlay detail', id: 'detail', 'aria-label': ex.name });
    ov.appendChild(h('div', { class: 'session-top' },
      h('button', { class: 'icon-btn', 'aria-label': 'Voltar', onclick: () => { ui.detail = null; render(); } }, '←'),
      h('div', { class: 'grow ex-name', text: ex.name })));
    const tabs = [['summary', 'Resumo'], ['history', 'Histórico'], ['howto', 'Como fazer']];
    const body = h('div', { class: 'session-body' },
      h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([id, l]) => h('button', {
        class: d.tab === id ? 'on' : '', role: 'tab', 'aria-selected': d.tab === id ? 'true' : 'false',
        onclick: () => { d.tab = id; render(); },
      }, l))));
    ov.appendChild(body);
    if (d.tab === 'summary') body.appendChild(detailSummary(ex, d));
    else if (d.tab === 'history') body.appendChild(detailHistory(ex, d));
    else body.appendChild(detailHowTo(ex, d));
    return ov;
  }

  function detailSummary(ex, d) {
    const wrap = h('div', { class: 'stack mt' });
    wrap.appendChild(mediaBox(ex, ex.gifs[d.gif] || ex.gifs[0]));
    wrap.appendChild(h('div', null,
      h('h2', { text: ex.name }),
      h('p', { class: 'small muted' }, h('b', { text: 'Principal: ' }), GROUPS[ex.group] || '—',
        (ex.secondary || []).length ? ` · Secundários: ${ex.secondary.map((g) => GROUPS[g]).join(', ')}` : ''),
      ex.def ? h('p', { class: 'small suggest-line' }, h('b', { text: 'Sugestão: ' }), `${Lg.prescription(ex.def, ex)} · descanso ${Lg.fmtRest(ex.def.rest)}`) : null));
    const opts = Lg.metricOptions(ex);
    if (!d.metric || !opts.some((m) => m[0] === d.metric)) d.metric = opts[0][0];
    const [mkey, mlabel, munit] = opts.find((m) => m[0] === d.metric);
    const range = RANGES.find((r) => r[0] === d.range) || RANGES[3];
    const since = range[2] ? Date.now() - range[2] * Lg.DAY_MS : 0;
    const pts = Lg.metricSeries(state.history, d.exId, mkey, since);
    const card = h('div', { class: 'card' });
    if (!pts.length) {
      card.append(h('p', { class: 'empty', text: since ? 'Sem registros neste período.' : 'Registre um treino com este exercício para ver sua evolução aqui.' }));
    } else {
      const last = pts[pts.length - 1];
      const isPR = last.pr && Lg.metricSeries(state.history, d.exId, mkey, 0).length > 1;
      card.append(h('div', { class: 'row between' },
        h('div', null, h('div', { class: 'big-num', text: fmtMetric(last.v, munit) }), h('div', { class: 'tiny muted', text: `${mlabel} · ${fmtDate(last.t, { day: '2-digit', month: 'short', year: 'numeric' })}` })),
        isPR ? h('span', { class: 'pr-badge', title: 'Recorde pessoal', text: 'PR' }) : null));
      card.append(chart(pts, { prs: true }));
      card.append(h('p', { class: 'tiny muted', text: 'Pontos dourados = recorde pessoal na época.' }));
    }
    card.append(h('div', { class: 'chips scroll-x mt' }, opts.map(([k, l]) => h('button', { class: `chip${k === d.metric ? ' on' : ''}`, onclick: () => { d.metric = k; render(); } }, l))));
    card.append(h('div', { class: 'seg compact mt' }, RANGES.map(([k, l]) => h('button', { class: k === d.range ? 'on' : '', onclick: () => { d.range = k; render(); } }, l))));
    wrap.appendChild(card);
    const recs = Lg.personalRecords(state.history, d.exId, ex);
    if (recs.length) {
      wrap.appendChild(h('div', { class: 'section-title', text: 'Recordes pessoais' }));
      wrap.appendChild(h('div', { class: 'card' }, h('table', { class: 'tbl' }, h('tbody', null, recs.map((r) => h('tr', null,
        h('td', null, h('span', { class: 'pr', text: '★ ' }), r.label),
        h('td', { class: 'muted', text: fmtDate(r.t, { day: '2-digit', month: 'short', year: '2-digit' }) }),
        h('td', null, h('b', { text: r.set ? `${numStr(r.set.w)} kg × ${r.set.r}` : fmtMetric(r.value, r.unit) }))))))));
    }
    wrap.appendChild(h('button', { class: 'btn primary block', onclick: () => addToPlanFlow(d.exId) }, '+ Adicionar ao treino'));
    return wrap;
  }

  function setLine(s, ex) {
    const t = Lg.typeOf(ex);
    if (t === 'time') return Lg.fmtDur(s.sec);
    if (t === 'distance') return `${numStr(s.w)} kg × ${s.m || 0} m`;
    if (t === 'interval') return 'Concluído';
    const w = s.w !== null && s.w !== undefined && (ex.load !== 'bw' || s.w !== 0) ? `${numStr(s.w)} kg × ` : '';
    const e = e1rmText(s);
    return `${w}${s.r} reps${e}`;
  }
  function e1rmText(s) { const v = Lg.e1rm(s.w, s.r); return v && s.r > 1 ? `  (1RM ≈ ${Lg.fmtNum(v)})` : ''; }

  function detailHistory(ex, d) {
    const wrap = h('div', { class: 'stack mt' });
    const list = Lg.exerciseSessions(state.history, d.exId).reverse();
    if (!list.length) { wrap.appendChild(h('div', { class: 'card empty', text: 'Nenhum treino com este exercício ainda.' })); return wrap; }
    const opts = Lg.metricOptions(ex);
    const prKeys = {};
    for (const [k] of opts) for (const p of Lg.metricSeries(state.history, d.exId, k, 0)) if (p.pr) (prKeys[p.t] = prKeys[p.t] || []).push(k);
    list.forEach((x) => {
      const day = findDay(x.session.dayId);
      const prs = (prKeys[x.t] || []).map((k) => opts.find((o) => o[0] === k)[1]);
      wrap.appendChild(h('div', { class: 'card' },
        h('div', { class: 'row between' },
          h('div', null, h('div', { class: 'ex-name', text: fmtDate(x.t, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) }),
            h('div', { class: 'tiny muted', text: day ? `${day.name} – ${day.title}` : '' })),
          prs.length ? h('span', { class: 'pr-badge sm', text: 'PR' }) : null),
        h('ol', { class: 'sets-list' }, x.sets.map((s) => h('li', { text: setLine(s, ex) }))),
        prs.length ? h('p', { class: 'tiny pr', text: `Recorde: ${prs.join(', ')}` }) : null));
    });
    return wrap;
  }

  function detailHowTo(ex, d) {
    const wrap = h('div', { class: 'stack mt' });
    if (ex.gifs.length > 1) {
      const labels = ex.gifs.map((g) => (g === 'flexao' ? 'Flexão' : g === 'burpee' ? 'Burpee' : g === 'salto_caixote' ? 'Caixote' : 'Grupado'));
      wrap.appendChild(h('div', { class: 'chips' }, labels.map((l, k) => h('button', { class: `chip${k === d.gif ? ' on' : ''}`, onclick: () => { d.gif = k; render(); } }, l))));
    }
    wrap.appendChild(mediaBox(ex, ex.gifs[d.gif] || ex.gifs[0]));
    wrap.appendChild(h('div', { class: 'card' },
      h('p', { class: 'small muted', text: ex.muscles }),
      exerciseBadges(ex),
      h('h3', { class: 'mt', text: 'Execução' }), h('ol', null, ex.cues.map((c) => h('li', { text: c }))),
      ex.safety ? h('p', { class: 'small' }, h('b', { text: 'Segurança: ' }), ex.safety) : null,
      ex.def ? h('p', { class: 'small suggest-line' }, h('b', { text: 'Sugestão: ' }), `${Lg.prescription(ex.def, ex)} · descanso ${Lg.fmtRest(ex.def.rest)}`) : null));
    wrap.appendChild(h('button', { class: 'btn primary block', onclick: () => addToPlanFlow(d.exId) }, '+ Adicionar ao treino'));
    return wrap;
  }

  // ================================================================ distribuição muscular

  const BODY_FRONT = [
    ['ombros', 'ellipse', { cx: 62, cy: 82, rx: 15, ry: 12 }], ['ombros', 'ellipse', { cx: 138, cy: 82, rx: 15, ry: 12 }],
    ['peito', 'path', { d: 'M100 78 C88 74 74 78 72 92 C72 104 86 110 100 106 Z' }], ['peito', 'path', { d: 'M100 78 C112 74 126 78 128 92 C128 104 114 110 100 106 Z' }],
    ['biceps', 'ellipse', { cx: 54, cy: 116, rx: 9, ry: 20 }], ['biceps', 'ellipse', { cx: 146, cy: 116, rx: 9, ry: 20 }],
    ['antebraco', 'ellipse', { cx: 47, cy: 158, rx: 8, ry: 22 }], ['antebraco', 'ellipse', { cx: 153, cy: 158, rx: 8, ry: 22 }],
    ['core', 'rect', { x: 86, y: 110, width: 28, height: 64, rx: 10 }],
    ['core', 'ellipse', { cx: 78, cy: 142, rx: 6, ry: 22 }], ['core', 'ellipse', { cx: 122, cy: 142, rx: 6, ry: 22 }],
    ['quadriceps', 'ellipse', { cx: 84, cy: 232, rx: 15, ry: 42 }], ['quadriceps', 'ellipse', { cx: 116, cy: 232, rx: 15, ry: 42 }],
    ['panturrilha', 'ellipse', { cx: 84, cy: 318, rx: 8, ry: 24 }], ['panturrilha', 'ellipse', { cx: 116, cy: 318, rx: 8, ry: 24 }],
  ];
  const BODY_BACK = [
    ['costas', 'path', { d: 'M100 66 L76 76 L86 92 L100 98 L114 92 L124 76 Z' }],
    ['ombros', 'ellipse', { cx: 62, cy: 82, rx: 15, ry: 12 }], ['ombros', 'ellipse', { cx: 138, cy: 82, rx: 15, ry: 12 }],
    ['costas', 'path', { d: 'M78 94 C74 116 80 140 96 150 L100 104 Z' }], ['costas', 'path', { d: 'M122 94 C126 116 120 140 104 150 L100 104 Z' }],
    ['costas', 'rect', { x: 90, y: 150, width: 20, height: 24, rx: 6 }],
    ['triceps', 'ellipse', { cx: 54, cy: 116, rx: 9, ry: 20 }], ['triceps', 'ellipse', { cx: 146, cy: 116, rx: 9, ry: 20 }],
    ['antebraco', 'ellipse', { cx: 47, cy: 158, rx: 8, ry: 22 }], ['antebraco', 'ellipse', { cx: 153, cy: 158, rx: 8, ry: 22 }],
    ['gluteos', 'ellipse', { cx: 86, cy: 194, rx: 16, ry: 15 }], ['gluteos', 'ellipse', { cx: 114, cy: 194, rx: 16, ry: 15 }],
    ['posterior', 'ellipse', { cx: 85, cy: 246, rx: 14, ry: 34 }], ['posterior', 'ellipse', { cx: 115, cy: 246, rx: 14, ry: 34 }],
    ['panturrilha', 'ellipse', { cx: 84, cy: 314, rx: 10, ry: 26 }], ['panturrilha', 'ellipse', { cx: 116, cy: 314, rx: 10, ry: 26 }],
  ];

  function heat(v) {
    if (!(v > 0)) return 'var(--body-0)';
    const k = Math.min(1, v / 16);
    const a = [42, 46, 57]; const b = [122, 162, 255];
    const c = a.map((x, i) => Math.round(x + (b[i] - x) * k));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }

  function bodySvg(parts, groups, label) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 200 360');
    svg.setAttribute('class', 'body-map');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
    const mk = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); svg.appendChild(e); return e; };
    const base = { fill: 'var(--body-base)' };
    mk('circle', { cx: 100, cy: 34, r: 20, ...base });
    mk('rect', { x: 92, y: 50, width: 16, height: 16, rx: 4, ...base });
    mk('path', { d: 'M62 70 L138 70 L132 178 L68 178 Z', ...base });
    mk('rect', { x: 68, y: 174, width: 64, height: 30, rx: 12, ...base });
    for (const s of [-1, 1]) {
      const cx = 100 + s * 46;
      mk('rect', { x: cx - 11, y: 90, width: 22, height: 120, rx: 11, ...base, transform: `rotate(${s * -6} ${cx} 90)` });
      mk('rect', { x: 100 + s * 16 - 15, y: 186, width: 30, height: 158, rx: 14, ...base });
      mk('ellipse', { cx: 100 + s * 18, cy: 350, rx: 12, ry: 6, ...base });
    }
    for (const [g, tag, attrs] of parts) {
      const e = mk(tag, { ...attrs, fill: heat(groups[g]), class: 'm', 'data-g': g });
      const t = document.createElementNS(NS, 'title');
      t.textContent = `${GROUPS[g]}: ${Lg.fmtNum(groups[g] || 0)} séries`;
      e.appendChild(t);
    }
    return svg;
  }

  function viewBody() {
    const wrap = h('main', { class: 'screen' }, pageTop('Distribuição muscular'));
    const { start, end } = Lg.weekBounds(Date.now(), ui.week || 0);
    const data = Lg.muscleSets(state.history, EXERCISES, start, end);
    const endDay = new Date(end - 1);
    const label = `${fmtDate(start, { day: '2-digit', month: 'short' })} – ${fmtDate(endDay.getTime(), { day: '2-digit', month: 'short', year: 'numeric' })}`;
    wrap.appendChild(h('div', { class: 'card' },
      h('div', { class: 'row between' },
        h('button', { class: 'icon-btn', 'aria-label': 'Semana anterior', onclick: () => { ui.week = (ui.week || 0) - 1; render(); } }, '‹'),
        h('div', { class: 'ex-name', text: label }),
        h('button', { class: 'icon-btn', 'aria-label': 'Próxima semana', disabled: (ui.week || 0) >= 0, onclick: () => { ui.week = Math.min(0, (ui.week || 0) + 1); render(); } }, '›')),
      h('div', { class: 'week-strip mt' }, ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'].map((l, i) => {
        const dt = new Date(start); dt.setDate(dt.getDate() + i);
        return h('div', { class: `wd${data.days.includes(i) ? ' on' : ''}` }, h('span', { class: 'tiny muted', text: l }), h('b', { text: String(dt.getDate()) }));
      }))));
    wrap.appendChild(h('div', { class: 'card mt body-wrap' },
      h('div', { class: 'body-col' }, bodySvg(BODY_FRONT, data.groups, 'Corpo de frente'), h('span', { class: 'tiny muted', text: 'Frente' })),
      h('div', { class: 'body-col' }, bodySvg(BODY_BACK, data.groups, 'Corpo de costas'), h('span', { class: 'tiny muted', text: 'Costas' }))));
    wrap.appendChild(h('div', { class: 'legend tiny muted mt' }, h('span', { text: '0' }), h('i', { class: 'legend-bar' }), h('span', { text: '16+ séries' })));
    const order = MUSCLES;
    const rows = order.map((g) => {
      const v = data.groups[g] || 0;
      const cls = v === 0 ? 'zero' : v < 10 ? 'mid' : v <= 20 ? 'ok' : 'high';
      return h('tr', null, h('td', null, h('i', { class: 'dot', 'aria-hidden': 'true' })), h('td', { text: GROUPS[g] }), h('td', null, h('b', { class: `vol-n ${cls}`, text: Lg.fmtNum(v) })));
    });
    rows.forEach((r, i) => { r.firstChild.firstChild.style.background = heat(data.groups[order[i]]); });
    wrap.appendChild(h('div', { class: 'card mt' },
      h('table', { class: 'tbl' }, h('tbody', null,
        h('tr', null, h('td', null), h('td', null, h('b', { text: 'Total de séries' })), h('td', null, h('b', { text: String(data.total) }))), rows)),
      h('p', { class: 'tiny muted mt', text: 'Séries concluídas na semana. Músculo principal conta 1 série; secundário, meia. Meta para hipertrofia: ~10–20 por músculo.' })));
    return wrap;
  }

  // ================================================================ programas, biblioteca, editor, guia

  function programById(id) { return PROGRAMS.find((p) => p.id === id) || null; }

  function findDay(dayId) {
    const pools = [state.plan, ...Object.values(state.plans || {}), ...PROGRAMS];
    for (const p of pools) {
      const d = p && p.days && p.days.find((x) => x.id === dayId);
      if (d) return d;
    }
    return null;
  }

  // ---------------------------------------------------------------- navegação (pilha)
  // Cada ida para uma tela guarda onde você estava; "voltar" retorna exatamente para lá.
  ui.nav = [];
  function snapshot() { return { tab: ui.tab, page: ui.page, pickDay: ui.pickDay, y: window.scrollY }; }
  function restore(snap) {
    ui.tab = snap.tab; ui.page = snap.page; ui.pickDay = snap.pickDay;
    render();
    window.scrollTo(0, snap.y || 0);
  }
  function go(target) {
    ui.nav.push(snapshot());
    if (ui.nav.length > 20) ui.nav.shift();
    ui.tab = target.tab || ui.tab;
    ui.page = target.page || null;
    ui.pickDay = target.pickDay || null;
    render();
    window.scrollTo(0, 0);
  }
  function openPage(page) { go({ page }); }
  /** Troca a tela atual sem empilhar (ex.: criar treino → editor). */
  function replacePage(page) { ui.page = page; ui.pickDay = null; render(); window.scrollTo(0, 0); }
  function back() {
    if (ui.nav.length) { restore(ui.nav.pop()); return true; }
    if (ui.page || ui.pickDay) { ui.page = null; ui.pickDay = null; render(); window.scrollTo(0, 0); return true; }
    if (ui.tab !== 'home') { ui.tab = 'home'; render(); window.scrollTo(0, 0); return true; }
    return false;
  }
  function closePage() { back(); }
  function resetNav(tab) { ui.nav = []; ui.page = null; ui.pickDay = null; if (tab) ui.tab = tab; }

  function switchProgram(id) {
    if (state.active) { toast('Finalize ou descarte o treino em andamento antes de trocar.'); return; }
    state.plans[state.plan.id] = state.plan;
    const saved = state.plans[id];
    const base = programById(id);
    state.plan = saved ? saved : clone(base);
    if (state.plan.periodization && !isFinite(state.plan.startedAt)) state.plan.startedAt = Date.now();
    state.onboarded = true;
    save();
    resetNav('home');
    render();
    window.scrollTo(0, 0);
    toast(`Programa ativo: ${state.plan.name}`);
  }

  function createCustom() {
    let n = 1;
    while (state.plans[`custom${n}`] || state.plan.id === `custom${n}`) n += 1;
    const id = `custom${n}`;
    state.plans[state.plan.id] = state.plan;
    state.plan = {
      id, name: n === 1 ? 'Meu treino' : `Meu treino ${n}`, short: 'Meu treino', custom: true,
      days: [{ id: `${id}-a`, name: 'Treino A', title: 'Novo treino', mode: 'normal', items: [] }],
    };
    state.onboarded = true;
    save();
    replacePage('editor');
  }

  function exerciseBadges(ex) {
    return h('div', { class: 'chips' },
      ex.group ? h('span', { class: 'badge accent', text: GROUPS[ex.group] }) : null,
      (ex.secondary || []).map((g) => h('span', { class: 'badge', text: GROUPS[g] })),
      (ex.equip || []).map((e) => h('span', { class: 'badge gold', text: EQUIP[e] })),
      ex.level ? h('span', { class: 'badge', text: LEVELS[ex.level] }) : null);
  }

  function programMeta(p) { return `${p.daysPerWeek} dias · ${LEVELS[p.level]} · ${FOCUS[p.focus] || p.goal}`; }

  function programCard(p, label) {
    const isActive = state.plan.id === p.id;
    return h('div', { class: 'card hero' },
      h('div', { class: 'row between' },
        h('div', { class: 'grow' }, h('div', { class: 'day-num', text: label || 'Sugestão' }), h('h3', { text: p.name })),
        isActive ? h('span', { class: 'badge ok', text: 'Ativo' }) : null),
      h('p', { class: 'tiny muted mt-s', text: programMeta(p) }),
      h('p', { class: 'small muted mt-s', text: p.description }),
      h('div', { class: 'row mt' },
        h('button', { class: 'btn ghost grow sm', onclick: () => openProgramModal(p) }, 'Ver treinos'),
        isActive ? null : h('button', { class: 'btn primary grow sm', onclick: () => confirmSwitch(p) }, 'Usar este')));
  }

  function programRow(p) {
    const isActive = state.plan.id === p.id;
    return h('div', { class: 'list-row prog', onclick: () => openProgramModal(p) },
      h('span', { class: 'grow' }, h('div', { class: 'ttl', text: p.name }), h('div', { class: 'tiny muted', text: programMeta(p) })),
      isActive ? h('span', { class: 'badge ok', text: 'Ativo' }) : h('span', { class: 'chev', text: '›' }));
  }

  function confirmSwitch(p) {
    const saved = state.plans[p.id];
    confirmModal(`Usar “${p.name}”?`, saved ? 'Suas edições anteriores neste programa serão mantidas. O histórico continua salvo.' : 'Seu histórico continua salvo. Você pode voltar ao programa atual quando quiser.', 'Usar', () => switchProgram(p.id));
  }

  function openProgramModal(p) {
    openModal((box, close) => {
      box.append(h('h2', { text: p.name }), h('p', { class: 'muted small', text: p.description }));
      p.days.forEach((d) => {
        box.append(h('h3', { class: 'mt', text: `${d.name} – ${d.title}${d.mode === 'circuit' ? ` (circuito ${d.rounds} voltas)` : ''}` }));
        box.append(h('table', { class: 'tbl' }, h('tbody', null, d.items.map((it) => h('tr', null,
          h('td', null, h('button', { class: 'linkish', onclick: () => openExerciseModal(it.ex) }, EXERCISES[it.ex].name)),
          h('td', { class: 'muted', text: `${Lg.prescription(it, EXERCISES[it.ex])} · ${Lg.fmtRest(it.rest)}` }))))));
      });
      const vol = Lg.weeklyVolume(p, EXERCISES);
      box.append(h('h3', { class: 'mt', text: 'Séries por semana (1 rodada do programa)' }), volumeBars(vol, p.daysPerWeek > p.days.length ? p.daysPerWeek / p.days.length : 1));
      box.append(h('div', { class: 'row mt' },
        h('button', { class: 'btn ghost grow', onclick: close }, 'Fechar'),
        state.plan.id === p.id ? null : h('button', { class: 'btn primary grow', onclick: () => { close(); confirmSwitch(p); } }, 'Usar este')));
    });
  }

  function viewPrograms() {
    const wrap = h('main', { class: 'screen' }, pageTop(state.onboarded ? 'Programas' : 'Bem-vindo ao Dojo'));
    if (!state.onboarded) {
      wrap.appendChild(h('div', { class: 'list' }, h('div', { class: 'list-row restore-row', onclick: () => (Native.available ? Native.post({ type: 'pickBackupFolder', restore: true }) : importBackup()) },
        h('span', { class: 'grow' }, h('div', { class: 'ttl', text: 'Já usava o Dojo? Restaurar backup' }),
          h('div', { class: 'tiny muted', text: 'Escolha a pasta onde está o dojo-backup.json (ex.: Documentos/Dojo)' })),
        h('span', { class: 'chev', text: '›' }))));
    }
    const q = ui.quiz;
    if (q.q === undefined) q.q = '';
    // Um único bloco de escolhas: serve de sugestão E de filtro. Tocar de novo numa opção = "qualquer".
    const ask = (label, key, opts) => h('div', { class: 'ask' }, h('span', { class: 'lbl', text: label }),
      h('div', { class: 'chips scroll-x' }, opts.map(([v, l]) => h('button', {
        class: `chip${q[key] === v ? ' on' : ''}`, 'aria-pressed': q[key] === v ? 'true' : 'false',
        onclick: () => { q[key] = q[key] === v ? null : v; render(); },
      }, l))));
    const chosen = ['days', 'level', 'place', 'goal'].filter((k) => q[k]).length;
    wrap.appendChild(h('div', { class: 'card' },
      h('div', { class: 'row between' }, h('h3', { text: 'Encontre seu programa' }),
        chosen ? h('button', { class: 'clear', onclick: () => { ui.quiz = { days: null, level: null, place: null, goal: null, q: '' }; render(); } }, 'Limpar') : null),
      ask('Dias por semana', 'days', [[2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6']]),
      ask('Experiência', 'level', [['iniciante', 'Iniciante'], ['intermediario', 'Intermediário'], ['avancado', 'Avançado']]),
      ask('Onde', 'place', [['academia', 'Academia'], ['halteres', 'Casa com halteres'], ['casa', 'Casa sem equipamento']]),
      ask('Objetivo', 'goal', [['hipertrofia', 'Ganhar massa'], ['forca', 'Ganhar força'], ['emagrecer', 'Emagrecer'], ['condicionamento', 'Condicionamento'], ['mobilidade', 'Mobilidade']])));

    const norm = (t) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const { best, others, approx } = findPrograms(q);
    if (approx) {
      const why = q.level === 'iniciante' && q.days >= 5
        ? 'Para quem está começando, 3 dias por semana rendem mais: o músculo cresce na recuperação. Use os outros dias para caminhar ou descansar.'
        : 'Nenhum programa com exatamente essas escolhas. Estes são os mais próximos:';
      wrap.appendChild(h('p', { class: 'tiny muted mt', text: why }));
    }
    wrap.appendChild(h('div', { class: 'mt' }, programCard(best, approx ? 'Mais próximo' : (chosen === 4 ? 'Recomendado para você' : 'Sugestão'))));
    if (!others.length) {
      wrap.appendChild(h('p', { class: 'tiny muted mt', text: 'Só este programa combina com tudo o que você marcou. Toque de novo numa opção para desmarcar e ver mais.' }));
    }
    wrap.appendChild(h('div', { class: `section-title${others.length ? '' : ' hidden'}`, text: approx ? 'Outras opções próximas' : (chosen ? `Outros que combinam (${others.length})` : `Todos os programas (${PROGRAMS.length})`) }));
    const progSearch = h('input', { class: 'text-input', type: 'search', placeholder: 'Buscar (ex.: peito, perna b, 5x5, braço)', value: q.q, 'aria-label': 'Buscar programa',
      oninput: (e) => { q.q = e.target.value; paintProgs(); } });
    wrap.appendChild(h('div', { class: `search${others.length ? '' : ' hidden'}` }, h('span', { class: 'ico', 'aria-hidden': 'true', text: '⌕' }), progSearch));
    const count = h('div', { class: `small muted filter-bar${others.length ? '' : ' hidden'}` });
    wrap.appendChild(count);
    const listBox = h('div');
    wrap.appendChild(listBox);
    function paintProgs() {
      const s = norm((q.q || '').trim());
      const pool = others;
      const shown = pool.filter((p) => !s || norm(`${p.name} ${p.description} ${p.days.map((d) => `${d.name} ${d.title}`).join(' ')}`).includes(s));
      count.textContent = `${shown.length} programa${shown.length === 1 ? '' : 's'}`;
      listBox.textContent = '';
      if (!pool.length) return;
      listBox.appendChild(shown.length ? h('div', { class: 'list' }, shown.map(programRow)) : h('div', { class: 'card empty', text: 'Nenhum programa encontrado.' }));
    }
    paintProgs();

    const customs = Object.values(state.plans).concat([state.plan]).filter((p, i, arr) => p.custom && arr.findIndex((x) => x.id === p.id) === i);
    wrap.appendChild(h('div', { class: 'section-title', text: 'Meus treinos' }));
    if (customs.length) {
      wrap.appendChild(h('div', { class: 'list' }, customs.map((p) => h('div', { class: 'list-row', onclick: () => (state.plan.id === p.id ? null : switchProgram(p.id)) },
        h('span', { class: 'grow' }, h('div', { class: 'ttl', text: p.name }), h('div', { class: 'tiny muted', text: `${p.days.length} treino(s)` })),
        state.plan.id === p.id ? h('span', { class: 'badge ok', text: 'Ativo' }) : h('span', { class: 'btn sm primary', text: 'Usar' })))));
    }
    wrap.appendChild(h('button', { class: 'btn ghost block mt', onclick: createCustom }, '+ Montar meu próprio treino'));
    if (!state.onboarded) {
      wrap.appendChild(h('button', { class: 'btn block mt', onclick: () => { state.onboarded = true; save(); closePage(); } }, `Continuar com ${state.plan.name}`));
    }
    return wrap;
  }

  function pageTop(title) {
    return h('div', { class: 'topbar' },
      h('div', { class: 'row' },
        state.onboarded || ui.page !== 'programs' ? h('button', { class: 'icon-btn', 'aria-label': 'Voltar', onclick: closePage }, '←') : null,
        h('h1', { text: title })));
  }

  // ---------------------------------------------------------------- biblioteca

  function filteredExercises() {
    const f = ui.lib;
    const q = f.q.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return Object.entries(EXERCISES).filter(([id, ex]) => {
      if (id === 'barra_carga') return false;
      if (f.group && ex.group !== f.group && !(ex.secondary || []).includes(f.group)) return false;
      if (f.equip && !(ex.equip || []).includes(f.equip)) return false;
      if (f.level && ex.level !== f.level) return false;
      if (q) {
        const hay = `${ex.name} ${ex.muscles} ${GROUPS[ex.group] || ''}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => {
      const pa = a[1].group === ui.lib.group ? 0 : 1;
      const pb = b[1].group === ui.lib.group ? 0 : 1;
      return pa - pb || a[1].name.localeCompare(b[1].name, 'pt-BR');
    });
  }

  function viewLibrary() {
    const picking = ui.pickDay ? state.plan.days.find((d) => d.id === ui.pickDay) : null;
    const wrap = h('main', { class: 'screen' }, picking ? pageTop(`Adicionar em ${picking.name}`) : topbar('Exercícios'));
    const f = ui.lib;
    if (f.level === undefined) f.level = null;
    const search = h('input', { class: 'text-input', type: 'search', placeholder: 'Buscar exercício ou músculo', value: f.q, 'aria-label': 'Buscar',
      oninput: (e) => { f.q = e.target.value; paintList(); } });
    wrap.appendChild(h('div', { class: 'search' }, h('span', { class: 'ico', 'aria-hidden': 'true', text: '⌕' }), search));
    wrap.appendChild(h('div', { class: 'chips scroll-x mt' },
      h('button', { class: `chip${!f.group ? ' on' : ''}`, onclick: () => { f.group = null; render(); } }, 'Todos'),
      Object.entries(GROUPS).map(([k, l]) => h('button', { class: `chip${f.group === k ? ' on' : ''}`, onclick: () => { f.group = f.group === k ? null : k; render(); } }, l))));
    const select = (key, label, map) => h('select', { class: `select${f[key] ? ' on' : ''}`, 'aria-label': label, onchange: (e) => { f[key] = e.target.value || null; render(); } },
      h('option', { value: '' }, label), Object.entries(map).map(([k, l]) => h('option', { value: k, selected: f[key] === k }, l)));
    wrap.appendChild(h('div', { class: 'filters' }, select('equip', 'Equipamento', EQUIP), select('level', 'Nível', LEVELS)));
    const count = h('span', { class: 'small muted' });
    const active = ['group', 'equip', 'level'].filter((k) => f[k]).length + (f.q ? 1 : 0);
    wrap.appendChild(h('div', { class: 'filter-bar' }, count,
      active ? h('button', { class: 'clear', onclick: () => { ui.lib = { q: '', group: null, equip: null, level: null }; render(); } }, `Limpar filtros (${active})`) : null));
    const list = h('div', { class: 'list' });
    wrap.append(list);
    function paintList() {
      const items = filteredExercises();
      count.textContent = `${items.length} exercício${items.length === 1 ? '' : 's'}`;
      list.textContent = '';
      if (!items.length) list.appendChild(h('div', { class: 'empty', text: 'Nada encontrado com esses filtros.' }));
      items.forEach(([id, ex]) => list.appendChild(h('div', { class: 'list-row ex', onclick: () => (picking ? addItem(picking, id) : openExerciseModal(id)) },
        h('img', { src: thumbSrc(ex.gifs[0]), alt: '', loading: 'lazy' }),
        h('span', { class: 'grow' },
          h('div', { class: 'ttl', text: ex.name }),
          h('div', { class: 'tiny muted', text: `${GROUPS[ex.group]} · ${(ex.equip || []).map((e) => EQUIP[e]).slice(0, 2).join(', ')}` })),
        h('span', { class: picking ? 'icon-btn sm' : 'chev', 'aria-hidden': 'true', text: picking ? '+' : '›' }))));
    }
    paintList();
    return wrap;
  }

  function addToPlanFlow(exId) {
    const days = state.plan.days;
    if (days.length === 1) { addItem(days[0], exId); return; }
    openModal((box, close) => {
      box.append(h('h2', { text: 'Adicionar em qual treino?' }), h('p', { class: 'muted small', text: `${EXERCISES[exId].name} → ${state.plan.name}` }),
        h('div', { class: 'stack' }, days.map((d) => h('button', { class: 'btn block', onclick: () => { close(); addItem(d, exId); } }, `${d.name} – ${d.title}`))),
        h('button', { class: 'btn ghost block mt', onclick: close }, 'Cancelar'));
    });
  }

  function addItem(day, exId) {
    if (day.items.length >= 30) { toast('Limite de 30 exercícios por treino.'); return; }
    day.items.push(Lg.newItem(exId, EXERCISES[exId], day.id, day.items));
    save();
    toast(`${EXERCISES[exId].name} adicionado em ${day.name}.`);
    if (ui.pickDay) back();
  }

  // ---------------------------------------------------------------- editor

  function viewEditor() {
    const plan = state.plan;
    const wrap = h('main', { class: 'screen' }, pageTop('Editar treino'));
    wrap.appendChild(h('div', { class: 'card' },
      h('label', { class: 'lbl', text: 'Nome do programa' }),
      h('input', { class: 'text-input', value: plan.name || '', maxlength: 60, 'aria-label': 'Nome do programa',
        oninput: (e) => { plan.name = e.target.value.slice(0, 60) || 'Meu treino'; plan.short = plan.name.slice(0, 24); save(); } })));
    plan.days.forEach((d, di) => {
      const card = h('div', { class: 'card mt' });
      card.append(h('div', { class: 'form-grid' },
        h('div', null, h('label', { class: 'lbl', text: 'Nome' }), h('input', { class: 'text-input', value: d.name, maxlength: 40, oninput: (e) => { d.name = e.target.value.slice(0, 40) || `Treino ${di + 1}`; save(); } })),
        h('div', null, h('label', { class: 'lbl', text: 'Foco' }), h('input', { class: 'text-input', value: d.title, maxlength: 60, oninput: (e) => { d.title = e.target.value.slice(0, 60) || 'Treino'; save(); } }))));
      card.append(h('div', { class: 'row mt' },
        h('span', { class: 'small muted grow', text: 'Formato' }),
        h('div', { class: 'seg compact' },
          h('button', { class: d.mode === 'normal' ? 'on' : '', onclick: () => { d.mode = 'normal'; save(); render(); } }, 'Séries'),
          h('button', { class: d.mode === 'circuit' ? 'on' : '', onclick: () => { d.mode = 'circuit'; d.rounds = d.rounds || 3; d.roundRest = d.roundRest || 90; save(); render(); } }, 'Circuito'))));
      if (!d.items.length) card.append(h('p', { class: 'muted small mt', text: 'Nenhum exercício. Adicione abaixo.' }));
      const tbl = h('div', { class: 'stack mt' });
      d.items.forEach((it, ii) => {
        const ex = EXERCISES[it.ex];
        tbl.appendChild(h('div', { class: 'edit-row' },
          h('img', { src: thumbSrc(ex.gifs[0]), alt: '', loading: 'lazy' }),
          h('div', { class: 'grow' }, h('div', { class: 'small', text: ex.name }), h('div', { class: 'tiny muted', text: `${Lg.prescription(it, ex)} · ${Lg.fmtRest(it.rest)}` })),
          h('button', { class: 'icon-btn sm', 'aria-label': 'Subir', disabled: ii === 0, onclick: () => { d.items.splice(ii - 1, 0, d.items.splice(ii, 1)[0]); save(); render(); } }, '↑'),
          h('button', { class: 'icon-btn sm', 'aria-label': 'Descer', disabled: ii === d.items.length - 1, onclick: () => { d.items.splice(ii + 1, 0, d.items.splice(ii, 1)[0]); save(); render(); } }, '↓'),
          h('button', { class: 'icon-btn sm', 'aria-label': `Editar ${ex.name}`, onclick: () => openEditItem(d, it) }, '✎'),
          h('button', { class: 'icon-btn sm', 'aria-label': `Remover ${ex.name}`, onclick: () => { d.items.splice(ii, 1); save(); render(); } }, '✕')));
      });
      card.append(tbl);
      card.append(h('div', { class: 'row mt' },
        h('button', { class: 'btn grow sm primary', onclick: () => { ui.lib = { q: '', group: null, equip: null, level: null }; go({ tab: 'library', pickDay: d.id }); } }, '+ Exercício'),
        plan.days.length > 1 ? h('button', { class: 'btn ghost sm', onclick: () => confirmModal(`Remover ${d.name}?`, 'O histórico desse treino continua salvo.', 'Remover', () => { plan.days.splice(di, 1); save(); render(); }) }, 'Remover treino') : null));
      wrap.appendChild(card);
    });
    if (plan.days.length < 7) {
      wrap.appendChild(h('button', { class: 'btn ghost block mt', onclick: () => {
        const letter = String.fromCharCode(65 + plan.days.length);
        let k = plan.days.length + 1;
        while (plan.days.some((x) => x.id === `${plan.id}-n${k}`)) k += 1;
        plan.days.push({ id: `${plan.id}-n${k}`, name: `Treino ${letter}`, title: 'Novo treino', mode: 'normal', items: [] });
        save(); render();
      } }, '+ Adicionar treino (dia)'));
    }
    const vol = Lg.weeklyVolume(plan, EXERCISES);
    wrap.appendChild(h('div', { class: 'section-title', text: 'Volume semanal por músculo' }));
    wrap.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted tiny', text: 'Considera fazer cada treino 1x por semana. Meta para hipertrofia: ~10–20 séries.' }), volumeBars(vol, 1)));
    return wrap;
  }

  function volumeBars(vol, mult) {
    const order = MUSCLES;
    const box = h('div', { class: 'vol' });
    order.forEach((g) => {
      const v = Math.round((vol[g] || 0) * mult * 10) / 10;
      const cls = v < 6 ? 'low' : v < 10 ? 'mid' : v <= 22 ? 'ok' : 'high';
      const bar = h('i', { class: cls });
      bar.style.width = `${Math.min(100, (v / 25) * 100)}%`;
      box.appendChild(h('div', { class: 'vol-row' },
        h('span', { class: 'small', text: GROUPS[g] }),
        h('div', { class: 'vol-bar' }, bar, h('b', { class: 'vol-target', 'aria-hidden': 'true' })),
        h('span', { class: `tiny vol-n ${cls}`, text: Lg.fmtNum(v) })));
    });
    box.appendChild(h('p', { class: 'tiny muted mt', text: 'Faixa marcada: 10–20 séries/semana. Grupos secundários contam meia série.' }));
    return box;
  }

  // ---------------------------------------------------------------- guia

  function viewGuide() {
    const wrap = h('main', { class: 'screen' }, pageTop('Guia de treino'));
    wrap.appendChild(h('p', { class: 'muted small', text: 'Resumo baseado em estudos e diretrizes (ACSM, meta-análises de volume e frequência). Não substitui orientação profissional.' }));
    GUIDE.forEach((sec) => wrap.appendChild(h('div', { class: 'card mt' }, h('h3', { text: sec.title }), h('ul', { class: 'guide' }, sec.body.map((b) => h('li', { text: b }))))));
    wrap.appendChild(h('div', { class: 'section-title', text: `Seu plano: ${state.plan.name}` }));
    wrap.appendChild(h('div', { class: 'card' }, volumeBars(Lg.weeklyVolume(state.plan, EXERCISES), 1)));
    wrap.appendChild(h('div', { class: 'section-title', text: 'Melhores exercícios por músculo' }));
    const best = {
      peito: ['supino_reto', 'supino_inclinado', 'paralelas', 'crossover'], costas: ['barra_fixa', 'remada_curvada', 'puxada_alta', 'serrote'],
      ombros: ['desenvolvimento_halteres', 'elevacao_lateral', 'face_pull'], biceps: ['rosca_direta', 'rosca_scott', 'rosca_martelo'],
      triceps: ['paralelas', 'triceps_frances', 'triceps_testa', 'triceps_corda'], quadriceps: ['agachamento', 'leg_press', 'bulgaro', 'cadeira_extensora'],
      posterior: ['stiff', 'cadeira_flexora', 'terra'], gluteos: ['elevacao_pelvica', 'bulgaro', 'agachamento'],
      panturrilha: ['panturrilha_pe', 'panturrilha_sentado'], core: ['roda_abdominal', 'elevacao_pernas', 'prancha'],
    };
    const tbl = h('div', { class: 'card stack' });
    Object.entries(best).forEach(([g, ids]) => tbl.appendChild(h('div', null, h('div', { class: 'day-num', text: GROUPS[g] }),
      h('div', { class: 'chips mt-s' }, ids.map((id) => h('button', { class: 'chip', onclick: () => openExerciseModal(id) }, EXERCISES[id].name))))));
    tbl.appendChild(h('p', { class: 'tiny muted', text: 'Combine 1 multiarticular pesado + 1–2 exercícios que treinem o músculo alongado (ex.: inclinado, Scott, francês, flexora sentada, stiff).' }));
    wrap.appendChild(tbl);
    wrap.appendChild(h('div', { class: 'section-title', text: 'Fontes' }));
    wrap.appendChild(h('div', { class: 'card' }, h('ol', { class: 'tiny muted' }, SOURCES.map((x) => h('li', { text: x })))));
    return wrap;
  }

  // ================================================================ ajustes

  function backupCard() {
    const b = ui.backup;
    if (!Native.available) {
      return h('div', { class: 'card' }, h('p', { class: 'small muted', text: 'O backup automático em pasta funciona no app Android. Aqui, use Exportar/Importar abaixo.' }));
    }
    const when = b.at ? new Date(b.at).toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'ainda não feito';
    return h('div', { class: 'card stack' },
      b.configured
        ? h('div', null, h('div', { class: 'ttl', text: `Ativo · pasta “${b.name}”` }), h('div', { class: 'tiny muted', text: `Último backup: ${when}. Salva ao terminar cada treino e ao sair do app.` }))
        : h('div', null, h('div', { class: 'ttl', text: 'Desativado' }),
          h('div', { class: 'tiny muted', text: 'Escolha uma pasta do celular (ex.: Documentos/Dojo). O backup fica fora do app, então sobrevive a atualizações e reinstalações.' })),
      h('div', { class: 'row' },
        h('button', { class: `btn grow ${b.configured ? 'ghost' : 'primary'}`, onclick: () => Native.post({ type: 'pickBackupFolder' }) }, b.configured ? 'Trocar pasta' : 'Escolher pasta'),
        b.configured ? h('button', { class: 'btn grow', onclick: () => { autoBackup(true); toast('Salvando backup…'); } }, 'Fazer agora') : null),
      b.configured ? h('button', { class: 'btn ghost block sm', onclick: () => Native.post({ type: 'restoreFromFolder' }) }, 'Restaurar desta pasta') : null);
  }

  function viewSettings() {
    const st = state.settings;
    const wrap = h('main', { class: 'screen' }, topbar('Ajustes'));
    const toggle = (k, label, desc) => h('div', { class: 'toggle' },
      h('div', null, h('div', { text: label }), desc ? h('div', { class: 'muted tiny', text: desc }) : null),
      h('button', { class: `switch${st[k] ? ' on' : ''}`, role: 'switch', 'aria-checked': st[k] ? 'true' : 'false', 'aria-label': label,
        onclick: () => { st[k] = !st[k]; save(); render(); } }));

    wrap.appendChild(h('div', { class: 'card' },
      h('div', { class: 'form-grid' },
        h('div', null, h('label', { class: 'lbl', text: 'Peso corporal' }), field(st.bodyweight, '—', 'kg', 'Peso corporal', (v) => { st.bodyweight = v !== null && v > 0 && v < 400 ? v : null; save(); })),
        h('div', null, h('label', { class: 'lbl', text: 'Menor incremento' }),
          h('div', { class: 'chips' }, [0.5, 1, 1.25, 2.5].map((v) => h('button', { class: `chip${st.step === v ? ' on' : ''}`, onclick: () => { st.step = v; save(); render(); } }, `${numStr(v)} kg`))))),
      toggle('sound', 'Sons', 'Bipes no fim do descanso e nas trocas de intervalo'),
      toggle('vibrate', 'Vibração'),
      toggle('keepAwake', 'Tela ligada no descanso e nos timers', 'Só enquanto um descanso ou timer está contando; depois a tela apaga normalmente')));

    wrap.appendChild(h('div', { class: 'section-title', text: 'Plano de treino' }));
    wrap.appendChild(h('div', { class: 'card stack' },
      h('div', { class: 'ex-name', text: state.plan.name || 'Meu treino' }),
      h('div', { class: 'row' },
        h('button', { class: 'btn grow', onclick: () => openPage('editor') }, '✎ Editar treino'),
        h('button', { class: 'btn grow', onclick: () => openPage('programs') }, '⇄ Trocar programa')),
      h('button', { class: 'btn ghost block', onclick: () => openPage('guide') }, 'Guia de treino'),
      programById(state.plan.id) ? h('button', { class: 'btn ghost block sm', onclick: () => confirmModal('Restaurar programa original?', 'Séries, repetições, exercícios e descansos voltam ao original. O histórico é mantido.', 'Restaurar', () => {
        state.plan = clone(programById(state.plan.id)); save(); render(); toast('Programa restaurado.');
      }) }, 'Restaurar programa original') : null));

    wrap.appendChild(h('div', { class: 'section-title', text: 'Backup automático' }));
    wrap.appendChild(backupCard());
    wrap.appendChild(h('div', { class: 'section-title', text: 'Seus dados' }));
    wrap.appendChild(h('div', { class: 'card stack' },
      h('p', { class: 'muted small', text: 'Tudo fica salvo só neste aparelho. O app não tem permissão de internet e não envia nada para lugar nenhum. Faça backup antes de trocar de celular ou reinstalar.' }),
      h('div', { class: 'row' },
        h('button', { class: 'btn grow', onclick: exportBackup }, '⇩ Exportar backup'),
        h('button', { class: 'btn grow', onclick: importBackup }, '⇧ Importar backup')),
      h('button', { class: 'btn danger block', onclick: () => confirmModal('Apagar TODOS os dados?', 'Histórico, testes e ajustes serão apagados deste aparelho.', 'Apagar tudo', () => {
        state = defaultState(); save(); ui.sessionOpen = false; resetNav('home'); ui.page = 'programs'; setKeepAwake(false); render(); toast('Dados apagados.');
      }) }, 'Apagar todos os dados')));

    wrap.appendChild(h('p', { class: 'muted tiny', style: null, text: `Dojo v${APP_VERSION} · GIFs gerados pelo próprio projeto · Plano baseado em “Anime Physique Files #005 – Toji Fushiguro”. Consulte um profissional antes de iniciar treinos intensos.` }));
    wrap.lastChild.classList.add('mt');
    return wrap;
  }

  function openEditItem(day, it) {
    const ex = EXERCISES[it.ex];
    const t = Lg.typeOf(ex);
    const mins = t === 'time' && Lg.timeInMinutes(it);
    const k = mins ? 60 : 1;
    const f = { sets: it.sets, min: it.min / k, max: it.max / k, rest: it.rest };
    const unit = t === 'time' ? (mins ? 'min' : 's') : t === 'distance' ? 'm' : 'reps';
    openModal((box, close) => {
      const num = (k, label, u) => h('div', null, h('label', { class: 'lbl', text: label }), field(f[k], null, u, label, (v) => { f[k] = v; }));
      box.append(h('h2', { text: ex.name }), h('p', { class: 'muted small', text: `${day.name} – ${day.title}` }),
        h('div', { class: 'form-grid' },
          day.mode === 'circuit' ? null : num('sets', 'Séries', 'x'),
          t === 'max' || t === 'interval' ? null : num('min', 'Mínimo', unit),
          t === 'max' || t === 'interval' ? null : num('max', 'Máximo', unit),
          num('rest', 'Descanso', 's')),
        h('div', { class: 'row mt' },
          h('button', { class: 'btn ghost grow', onclick: close }, 'Cancelar'),
          h('button', { class: 'btn primary grow', onclick: () => {
            const sec = (v) => (k === 60 ? Math.round(v * 60) : v);
            const n = { sets: Math.round(f.sets), min: sec(f.min), max: sec(f.max), rest: Math.round(f.rest) };
            if (!(n.sets >= 1 && n.sets <= 20) || !(n.min >= 0) || !(n.max >= n.min) || n.max > 10000 || !(n.rest >= 0 && n.rest <= 3600)) {
              toast('Valores inválidos (máximo ≥ mínimo, séries 1–20).'); return;
            }
            Object.assign(it, n); save(); close(); render(); toast('Plano atualizado.');
          } }, 'Salvar')));
    });
  }

  // ---------------------------------------------------------------- backup

  function backupObject() {
    const plans = Object.assign({}, state.plans, { [state.plan.id]: state.plan });
    return { app: 'dojo', version: 2, exportedAt: new Date().toISOString(), plans, programId: state.plan.id, history: state.history, challenge: state.challenge, settings: state.settings };
  }

  function exportBackup() {
    const content = JSON.stringify(backupObject(), null, 1);
    const name = `dojo-backup-${new Date().toISOString().slice(0, 10)}.json`;
    if (Native.available) { Native.post({ type: 'export', filename: name, content }); return; }
    openModal((box, close) => {
      const ta = h('textarea', { class: 'text-input', readonly: true }, content);
      box.append(h('h2', { text: 'Backup' }), h('p', { class: 'muted small', text: 'Copie o texto abaixo e guarde em local seguro.' }), ta,
        h('div', { class: 'row mt' },
          h('button', { class: 'btn grow', onclick: () => { ta.select(); if (navigator.clipboard) navigator.clipboard.writeText(content).then(() => toast('Copiado!'), () => toast('Selecione e copie manualmente.')); } }, 'Copiar'),
          h('button', { class: 'btn primary grow', onclick: close }, 'Fechar')));
    });
  }

  function importBackup() {
    if (Native.available) { Native.post({ type: 'import' }); return; }
    openModal((box, close) => {
      const ta = h('textarea', { class: 'text-input', placeholder: 'Cole aqui o conteúdo do backup (.json)' });
      box.append(h('h2', { text: 'Importar backup' }), ta,
        h('div', { class: 'row mt' },
          h('button', { class: 'btn ghost grow', onclick: close }, 'Cancelar'),
          h('button', { class: 'btn primary grow', onclick: () => { close(); importBackupText(ta.value); } }, 'Importar')));
    });
  }

  function importBackupText(text) {
    if (typeof text !== 'string' || text.length > 5 * 1024 * 1024) { toast('Arquivo grande demais.'); return; }
    let obj;
    try { obj = JSON.parse(text); } catch (e) { toast('JSON inválido.'); return; }
    const v = Lg.validateBackup(obj, EXERCISES);
    if (!v.ok) { toast(v.error); return; }
    const data = v.data;
    confirmModal('Importar backup?', `${data.history.length} treino(s) serão carregados e substituirão os dados atuais.`, 'Importar', () => {
      const d = defaultState();
      obj = data;
      state = {
        plan: obj.plans[obj.programId], plans: obj.plans, onboarded: true, history: obj.history, challenge: obj.challenge, active: null,
        settings: Object.assign(d.settings, {
          bodyweight: obj.settings.bodyweight ?? null, step: obj.settings.step || 0.5,
          sound: obj.settings.sound !== false, vibrate: obj.settings.vibrate !== false, keepAwake: obj.settings.keepAwake !== false,
          startDate: typeof obj.settings.startDate === 'number' ? obj.settings.startDate : null,
        }),
      };
      for (const pl of Object.values(state.plans)) { const preset = PROGRAMS.find((x) => x.id === pl.id); if (preset) Lg.mergePresetAdditions(pl, preset); }
      save(); ui.sessionOpen = false; resetNav('home'); render(); window.scrollTo(0, 0); toast('Backup importado!');
      autoBackup(true);
    });
  }

  // ================================================================ loop de atualização

  function setText(id, txt) { const el = document.getElementById(id); if (el && el.textContent !== txt) el.textContent = txt; }

  function tick() {
    const now = Date.now();
    const a = state.active;
    if (a) {
      const txt = Lg.fmtClock((now - a.startedAt) / 1000);
      document.querySelectorAll('[data-clock="session"]').forEach((el) => { if (el.textContent !== txt) el.textContent = txt; });
      const r = a.rest;
      if (r) {
        const left = (r.endAt - now) / 1000;
        const sec = Math.max(0, Math.ceil(left));
        if (sec !== r.lastBeep && sec <= 3 && sec > 0) { cue.tick(); r.lastBeep = sec; }
        if (left <= 0 && !r.finished) {
          r.finished = true;
          cue.go();
          save();
        }
        const bar = document.getElementById('restbar');
        if (bar) {
          bar.classList.toggle('done', r.finished);
          setText('rest-time', r.finished ? 'Bora! 🔥' : Lg.fmtClock(sec));
          setText('rest-label', r.finished ? 'Descanso concluído — próxima série' : r.label);
          const p = document.getElementById('rest-prog');
          if (p) p.style.transform = `scaleX(${Math.min(1, 1 - Math.max(0, left) / r.total).toFixed(3)})`;
        }
        if (r.finished && left < -6) { a.rest = null; save(); render(); return; }
      }
    }
    if (ui.tab === 'timer' && ui.timerMode === 'stopwatch') setText('sw-clock', fmtMs(swElapsed(now)));
    tickRunner(now);
    updateWake();
  }

  // Agendador adaptativo: só acorda quando há algo contando, na frequência necessária.
  // Parado (sem treino/timer) ou em segundo plano: zero despertares → economia de bateria.
  let tickTimer = null;
  function tickInterval() {
    if (document.hidden) return 0;
    if (ui.runner) return 250;
    const a = state.active;
    if (a && a.rest) return !a.rest.finished && a.rest.endAt - Date.now() < 4500 ? 250 : 1000;
    if (ui.tab === 'timer' && ui.timerMode === 'stopwatch' && sw.startAt && !ui.page) return 100;
    return a ? 1000 : 0;
  }
  function schedule() {
    clearTimeout(tickTimer);
    tickTimer = null;
    const ms = tickInterval();
    if (ms) tickTimer = setTimeout(() => { tick(); schedule(); }, ms);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !state.active) autoBackup(false);
    if (!document.hidden) tick();
    schedule();
    updateWake();
  });

  /** Chamado pelo botão Voltar do Android. Retorna true se tratou o evento. */
  window.dojoBack = function () {
    if (ui.modals.length) { closeModal(); return true; }
    if (ui.runner) { confirmModal('Parar o timer?', '', 'Parar', () => ui.runner && ui.runner.stop()); return true; }
    if (ui.detail) { ui.detail = null; render(); return true; }
    if (ui.sessionOpen) { ui.sessionOpen = false; render(); return true; }
    return back();
  };

  window.addEventListener('error', (e) => console.error(`DOJO_ERROR ${e.message}`));
  render();
  // Sinal para o teste no emulador (só aparece no logcat em builds de debug).
  console.info(`DOJO_READY bridge=${Native.available} days=${state.plan.days.length}`);
})();
