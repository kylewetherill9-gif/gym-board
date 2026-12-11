/* Gym Board: Kyle's 3-day rotation on his phone.
   Today's workout from the A -> B -> C rotation, tap-to-log sets, rest timer,
   add-weight cue, offline logging that syncs later. No build step. */
(function () {
  'use strict';

  var PROGRAM = window.GB_PROGRAM;
  var ORDER = ['A', 'B', 'C'];
  var TOKEN_KEY = 'gb.token';
  var CACHE_KEY = 'gb.cache';
  var TIMER_KEY = 'gb.timer';
  var TAB_KEY = 'gb.tab';
  var STEP_LB = 5;

  var root = document.getElementById('root');
  var tabbar = document.getElementById('tabbar');
  var topbar = document.getElementById('topbar');

  var token = read(TOKEN_KEY);
  var S = null;          // { version, program, sessions:{}, sets:{} }
  var rev = 0;           // server revision S is based on
  var edits = 0;         // local change counter
  var savedEdits = 0;    // edits the server has
  var saving = false;
  var saveTimer = null;
  var tab = read(TAB_KEY) || 'today';
  var pick = null;       // workout chosen by hand before the first set
  var drafts = {};       // unsaved weight/reps typed into set rows
  var openHist = {};

  // ---------- small helpers ----------
  function read(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function write(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function now() { return Date.now(); }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function niceDate(ymd) {
    if (!ymd) return '';
    var p = ymd.split('-');
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function clock(ms) {
    return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  function fmtRest(sec) {
    if (!sec) return 'no rest';
    if (sec < 60) return sec + ' s';
    var m = Math.floor(sec / 60), s = sec % 60;
    return s ? m + ':' + String(s).padStart(2, '0') + ' min' : m + ' min';
  }
  function mmss(sec) {
    sec = Math.max(0, Math.ceil(sec));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }
  function repsTarget(ex) {
    var m = /(\d+)(?!.*\d)/.exec(ex.reps);
    return ex.top || (m ? +m[1] : 10);
  }
  function fmtW(w) { return w == null || w === '' ? 'BW' : String(w); }

  var toastTimer;
  function toast(msg) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ''; }, 2600);
  }
  function setStatus(cls, text) {
    var b = document.getElementById('status');
    b.className = 'status ' + cls;
    document.getElementById('statusText').textContent = text;
  }

  // ---------- state ----------
  function blank() { return { version: 1, program: PROGRAM, sessions: {}, sets: {} }; }
  function normalize(st) {
    st = st && typeof st === 'object' ? st : blank();
    if (!st.program || !st.program.workouts) st.program = PROGRAM;
    st.sessions = st.sessions || {};
    st.sets = st.sets || {};
    st.version = 1;
    return st;
  }
  // Union by id; the newer edit (u) of the same record wins. Nothing logged on
  // either phone is ever dropped.
  function merge(base, mine) {
    var out = { version: 1, program: base.program || mine.program || PROGRAM, sessions: {}, sets: {} };
    ['sessions', 'sets'].forEach(function (k) {
      var a = base[k] || {}, b = mine[k] || {}, id;
      for (id in a) out[k][id] = a[id];
      for (id in b) if (!out[k][id] || (b[id].u || 0) > (out[k][id].u || 0)) out[k][id] = b[id];
    });
    return out;
  }

  function cacheWrite() {
    write(CACHE_KEY, JSON.stringify({ rev: rev, state: S, pending: edits !== savedEdits }));
  }
  function cacheRead() {
    try { return JSON.parse(read(CACHE_KEY) || 'null'); } catch (e) { return null; }
  }

  // ---------- server ----------
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'content-type': 'application/json' }, opts.headers || {});
    if (token) opts.headers.authorization = 'Bearer ' + token;
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        if (r.status === 401 && path === '/api/state') {
          token = null;
          write(TOKEN_KEY, null);
          showPin();
        }
        return { status: r.status, ok: r.ok, body: b };
      });
    });
  }

  function save() {
    edits++;
    cacheWrite();
    setStatus('busy', 'Saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 500);
  }

  function flush() {
    if (saving || !token || edits === savedEdits) return;
    if (navigator.onLine === false) { setStatus('off', 'Offline, saved on phone'); return; }
    saving = true;
    var sending = edits;
    api('/api/state', { method: 'PUT', body: JSON.stringify({ rev: rev, state: S }) })
      .then(function (res) {
        saving = false;
        if (res.status === 409) {
          // The other device saved first: fold our sets into its board, then retry.
          S = merge(normalize(res.body.state), S);
          rev = res.body.rev || 0;
          cacheWrite();
          render();
          flush();
          return;
        }
        if (!res.ok) throw new Error(res.body.error || 'save failed');
        rev = res.body.rev;
        if (edits === sending) savedEdits = sending;
        cacheWrite();
        setStatus('ok', 'Saved');
        if (edits !== savedEdits) flush();
      })
      .catch(function () {
        saving = false;
        if (token) setStatus('off', 'Offline, saved on phone');
      });
  }

  function pull() {
    if (!token) return Promise.resolve();
    return api('/api/state').then(function (res) {
      if (!res.ok) throw new Error('pull failed');
      var doc = res.body;
      if (!doc.state) {
        // First run on this server: send up the program and anything logged offline.
        S = normalize(S);
        rev = 0;
        edits++;
        flush();
        render();
        return;
      }
      if (edits !== savedEdits) {
        S = merge(normalize(doc.state), S);
        rev = doc.rev;
        cacheWrite();
        render();
        flush();
      } else {
        S = normalize(doc.state);
        rev = doc.rev;
        cacheWrite();
        render();
        setStatus('ok', 'Synced');
      }
    }).catch(function () {
      if (token) setStatus('off', edits !== savedEdits ? 'Offline, saved on phone' : 'Offline');
    });
  }

  // ---------- training logic ----------
  function workout(id) {
    var w = S.program.workouts;
    for (var i = 0; i < w.length; i++) if (w[i].id === id) return w[i];
    return w[0];
  }
  function liveSessions() {
    return Object.keys(S.sessions).map(function (k) { return S.sessions[k]; }).filter(function (s) { return !s.deleted; });
  }
  function finished() {
    return liveSessions().filter(function (s) { return s.finishedAt; })
      .sort(function (a, b) { return b.finishedAt - a.finishedAt; });
  }
  function active() {
    var open = liveSessions().filter(function (s) { return !s.finishedAt; })
      .sort(function (a, b) { return b.startedAt - a.startedAt; });
    return open[0] || null;
  }
  function nextWorkoutId() {
    var last = finished()[0];
    if (!last) return 'A';
    return ORDER[(ORDER.indexOf(last.workout) + 1) % ORDER.length];
  }
  function setsOf(sessionId, exId) {
    return Object.keys(S.sets).map(function (k) { return S.sets[k]; })
      .filter(function (x) { return !x.deleted && x.session === sessionId && (!exId || x.ex === exId); })
      .sort(function (a, b) { return a.n - b.n; });
  }
  function setAt(sessionId, exId, n) {
    var list = setsOf(sessionId, exId);
    for (var i = 0; i < list.length; i++) if (list[i].n === n) return list[i];
    return null;
  }
  // Most recent earlier session that has sets for this exercise.
  function lastTime(exId, notSessionId) {
    var ss = liveSessions().filter(function (s) { return s.id !== notSessionId; })
      .sort(function (a, b) { return (b.finishedAt || b.startedAt) - (a.finishedAt || a.startedAt); });
    for (var i = 0; i < ss.length; i++) {
      var sets = setsOf(ss[i].id, exId);
      if (sets.length) return { session: ss[i], sets: sets };
    }
    return null;
  }
  function advice(ex, last) {
    var top = ex.top;
    if (last) {
      var weights = last.sets.map(function (x) { return x.weight; }).filter(function (w) { return w != null && w !== ''; });
      var lastW = weights.length ? Math.max.apply(null, weights) : null;
      var hitAll = top && last.sets.length >= ex.sets && last.sets.every(function (x) { return x.reps >= top; });
      if (hitAll && lastW != null) {
        return { weight: lastW + STEP_LB, cue: 'up', text: 'Add weight: every set hit ' + top + ' last time. Try ' + (lastW + STEP_LB) + ' lb.' };
      }
      return { weight: lastW, cue: 'same', text: lastW == null ? 'Beat last time’s reps.' : 'Same weight (' + lastW + ' lb). Beat last time’s reps.' };
    }
    if (ex.start === 0) return { weight: null, cue: 'start', text: 'Body weight.' };
    if (ex.start) return { weight: ex.start, cue: 'start', text: 'Start weight from your trainer session: ' + ex.start + ' lb.' };
    return { weight: null, cue: 'test', text: 'Test day: pick a weight that hits ' + repsTarget(ex) + ' reps with 2–3 left.' };
  }

  function ensureSession(wid) {
    var s = active();
    if (s) return s;
    s = { id: uid(), workout: wid, date: todayStr(), startedAt: now(), finishedAt: null, u: now() };
    S.sessions[s.id] = s;
    pick = null;
    return s;
  }

  // ---------- rest timer ----------
  var timer = (function () { try { return JSON.parse(read(TIMER_KEY) || 'null'); } catch (e) { return null; } })();
  var audio = null;
  var beeped = false;
  function unlockAudio() {
    if (audio) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audio = new AC();
    } catch (e) {}
  }
  function beep() {
    try {
      if (navigator.vibrate) navigator.vibrate([250, 120, 250]);
      if (!audio) return;
      if (audio.state === 'suspended') audio.resume();
      [0, 0.35].forEach(function (t) {
        var o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, audio.currentTime + t);
        g.gain.exponentialRampToValueAtTime(0.3, audio.currentTime + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + t + 0.25);
        o.connect(g); g.connect(audio.destination);
        o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.3);
      });
    } catch (e) {}
  }
  function startRest(sec, label) {
    timer = { end: now() + sec * 1000, total: sec, label: label };
    beeped = false;
    write(TIMER_KEY, JSON.stringify(timer));
    tickRest();
  }
  function stopRest() {
    timer = null;
    write(TIMER_KEY, null);
    tickRest();
  }
  function tickRest() {
    var bar = document.getElementById('restbar');
    if (!timer) { bar.hidden = true; document.body.classList.remove('resting'); return; }
    var left = (timer.end - now()) / 1000;
    bar.hidden = false;
    document.body.classList.add('resting');
    var done = left <= 0;
    bar.classList.toggle('done', done);
    document.getElementById('restlabel').textContent = done ? 'Go: next set' : 'Rest · ' + timer.label;
    document.getElementById('resttime').textContent = done ? '0:00' : mmss(left);
    document.getElementById('restfill').style.width = done ? '100%' : Math.max(0, 100 - (left / timer.total) * 100) + '%';
    if (done && !beeped) { beeped = true; beep(); }
    if (done && left < -20) stopRest();
  }
  setInterval(tickRest, 250);
  document.getElementById('restskip').addEventListener('click', stopRest);
  document.getElementById('restplus').addEventListener('click', function () {
    if (!timer) return;
    var base = Math.max(timer.end, now());
    timer.end = base + 30000;
    timer.total = Math.max(timer.total, (timer.end - now()) / 1000);
    beeped = false;
    write(TIMER_KEY, JSON.stringify(timer));
    tickRest();
  });

  // ---------- PIN screen ----------
  var pinMode = 'checking', pinDigits = '', pinFirst = '', pinMsg = '';
  // Ask the server which screen to show. Until it answers, show neither, so the
  // phone never flashes "Set a PIN" when a PIN already exists.
  function refreshPinMode(keepMsg) {
    return fetch('/api/auth', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (b) {
      pinMode = b.pinSet ? 'login' : 'setup';
      pinDigits = ''; pinFirst = '';
      if (!keepMsg) pinMsg = '';
      renderPin();
    }).catch(function () {
      pinMode = 'offline';
      pinMsg = 'No connection. Unlocking needs signal the first time.';
      renderPin();
    });
  }
  function showPin() {
    topbar.hidden = false;
    tabbar.hidden = true;
    document.getElementById('restbar').hidden = true;
    setStatus('', 'Locked');
    pinMode = 'checking';
    renderPin();
    refreshPinMode(false);
  }
  function renderPin() {
    if (pinMode === 'checking' || pinMode === 'offline') {
      root.innerHTML = '<section class="pin"><h1>Gym Board</h1><p class="muted">' +
        (pinMode === 'checking' ? 'Checking your lock…' : '') + '</p><p class="pinmsg" id="pinmsg">' + esc(pinMsg) + '</p>' +
        (pinMode === 'offline' ? '<button type="button" class="btn ghost small" data-act="pinretry">Try again</button>' : '') + '</section>';
      return;
    }
    var title = pinMode === 'setup' ? (pinFirst ? 'Enter it again' : 'Set a 4-digit PIN') : 'Enter your PIN';
    var sub = pinMode === 'setup' ? 'You enter it once per phone.' : 'Once per phone.';
    var dots = '';
    for (var i = 0; i < 4; i++) dots += '<i class="' + (i < pinDigits.length ? 'on' : '') + '"></i>';
    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map(function (k) {
      if (!k) return '<span></span>';
      return '<button type="button" class="key" data-key="' + k + '">' + (k === 'del' ? '⌫' : k) + '</button>';
    }).join('');
    root.innerHTML =
      '<section class="pin">' +
        '<h1>' + esc(title) + '</h1>' +
        '<p class="muted">' + esc(sub) + '</p>' +
        '<div class="dots">' + dots + '</div>' +
        '<p class="pinmsg" id="pinmsg">' + esc(pinMsg) + '</p>' +
        '<div class="keypad">' + keys + '</div>' +
      '</section>';
  }
  function pinKey(k) {
    if (k === 'del') { pinDigits = pinDigits.slice(0, -1); renderPin(); return; }
    if (pinDigits.length >= 4) return;
    pinDigits += k;
    pinMsg = '';
    renderPin();
    if (pinDigits.length < 4) return;
    if (pinMode === 'setup' && !pinFirst) { pinFirst = pinDigits; pinDigits = ''; setTimeout(renderPin, 150); return; }
    if (pinMode === 'setup' && pinFirst !== pinDigits) {
      pinMsg = 'Those didn’t match. Start again.';
      pinFirst = ''; pinDigits = '';
      setTimeout(renderPin, 150);
      return;
    }
    var pin = pinDigits;
    fetch('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: pinMode, pin: pin }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { r: r, b: b }; }); })
      .then(function (x) {
        if (x.r.ok && x.b.token) {
          token = x.b.token;
          write(TOKEN_KEY, token);
          start();
          return;
        }
        pinDigits = ''; pinFirst = '';
        if (x.r.status === 401 || x.r.status === 429 || x.r.status === 400) {
          pinMsg = (x.b.error || 'Wrong PIN.') + (x.b.triesLeft ? ' ' + x.b.triesLeft + ' tries left.' : '');
          renderPin();
          return;
        }
        // 409, 404 or a server error: the screen may be the wrong one. Ask the
        // server again instead of leaving the phone stuck on it.
        pinMsg = x.b.error || 'Something went wrong. Enter your PIN again.';
        refreshPinMode(true);
      })
      .catch(function () {
        pinMsg = 'No connection. Try again with signal.';
        pinDigits = '';
        renderPin();
      });
  }

  // ---------- rendering ----------
  function render() {
    if (!token || !S) return;
    tabbar.hidden = false;
    Array.prototype.forEach.call(tabbar.querySelectorAll('button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-go') === tab);
    });
    var html = tab === 'history' ? viewHistory() : tab === 'program' ? viewProgram() : tab === 'rules' ? viewRules() : viewToday();
    root.innerHTML = html;
  }

  function viewToday() {
    var sess = active();
    var wid = sess ? sess.workout : (pick || nextWorkoutId());
    var w = workout(wid);
    var logged = sess ? setsOf(sess.id).length : 0;
    var total = w.exercises.reduce(function (a, e) { return a + e.sets; }, 0);
    var status = sess
      ? 'In progress · started ' + clock(sess.startedAt) + (sess.date !== todayStr() ? ' on ' + niceDate(sess.date) : '')
      : (pick && pick !== nextWorkoutId() ? 'Picked by hand' : 'Next in your rotation');
    var chips = ORDER.map(function (id) {
      return '<button type="button" class="chip' + (id === wid ? ' on' : '') + '" data-pick="' + id + '"' + (logged ? ' disabled' : '') + '>' + id + '</button>';
    }).join('');

    var h = '<section class="hero">' +
      '<div class="eyebrow">' + esc(status) + '</div>' +
      '<h1>Workout ' + esc(w.id) + ' · ' + esc(w.name) + '</h1>' +
      '<div class="heroline"><span>' + logged + ' of ' + total + ' sets logged</span><span class="chips">' + chips + '</span></div>' +
      '<div class="progress"><i style="width:' + (total ? Math.round(logged / total * 100) : 0) + '%"></i></div>' +
    '</section>';

    h += '<article class="card warm"><div class="cardhead"><h2>Warm-up</h2><span class="meta">8 min</span></div>' +
      '<p class="how">' + esc(S.program.warmup) + '</p></article>';

    w.exercises.forEach(function (ex, i) { h += exerciseCard(ex, sess, w, i); });

    h += '<div class="finish">' +
      '<button type="button" class="btn primary" data-act="finish"' + (sess ? '' : ' disabled') + '>Finish workout ' + esc(w.id) + '</button>' +
      '<p class="muted small">' + (sess ? 'Then the next workout is ' + ORDER[(ORDER.indexOf(w.id) + 1) % 3] + '.' : 'Log your first set to start the clock.') + '</p>' +
    '</div>';
    return h;
  }

  function exerciseCard(ex, sess, w, idx) {
    var last = lastTime(ex.id, sess && sess.id);
    var adv = advice(ex, last);
    var meta = ex.sets + ' × ' + ex.reps + ' · ' + (ex.supersetNext ? 'superset' : 'rest ' + fmtRest(ex.rest));
    var lastLine = last
      ? '<p class="last">Last (' + esc(niceDate(last.session.date)) + '): ' + last.sets.map(function (x) { return fmtW(x.weight) + '×' + x.reps; }).join(' · ') + '</p>'
      : '';
    var rows = '';
    var prevW = adv.weight;
    for (var n = 1; n <= ex.sets; n++) {
      var rec = sess ? setAt(sess.id, ex.id, n) : null;
      var key = ex.id + '#' + n;
      var d = drafts[key] || {};
      var lastRep = last && last.sets[n - 1] ? last.sets[n - 1].reps : repsTarget(ex);
      var wv = rec ? rec.weight : (d.weight !== undefined ? d.weight : prevW);
      var rv = rec ? rec.reps : (d.reps !== undefined ? d.reps : lastRep);
      if (rec && rec.weight != null) prevW = rec.weight;
      else if (d.weight !== undefined && d.weight !== '') prevW = d.weight;
      rows += '<div class="setrow' + (rec ? ' done' : '') + '" data-ex="' + esc(ex.id) + '" data-n="' + n + '">' +
        '<span class="setn">' + n + '</span>' +
        '<label class="wt"><input type="number" inputmode="decimal" step="2.5" min="0" placeholder="' + (ex.start === 0 ? 'BW' : 'lb') + '" value="' + (wv == null ? '' : esc(wv)) + '" data-field="weight" aria-label="Set ' + n + ' weight"><span>lb</span></label>' +
        '<span class="reps"><button type="button" class="step" data-act="minus" aria-label="One less rep">−</button>' +
        '<output data-field="reps">' + esc(rv) + '</output>' +
        '<button type="button" class="step" data-act="plus" aria-label="One more rep">+</button></span>' +
        '<button type="button" class="check" data-act="log" aria-label="' + (rec ? 'Undo set ' + n : 'Log set ' + n) + '">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' +
        '</button>' +
      '</div>';
    }
    var nextName = ex.supersetNext && w.exercises[idx + 1] ? w.exercises[idx + 1].name : '';
    return '<article class="card ex" id="ex-' + esc(ex.id) + '">' +
      '<div class="cardhead"><h2>' + esc(ex.name) + '</h2><span class="meta">' + esc(meta) + '</span></div>' +
      (nextName ? '<p class="ss">Superset: go straight to ' + esc(nextName) + '</p>' : '') +
      '<p class="cue ' + adv.cue + '">' + esc(adv.text) + '</p>' +
      lastLine +
      '<div class="sets">' + rows + '</div>' +
      '<details><summary>How and swap</summary><p class="how">' + esc(ex.how) + '</p><p class="how"><b>Swap:</b> ' + esc(ex.swap) + '</p></details>' +
    '</article>';
  }

  function viewHistory() {
    var list = finished();
    if (!list.length) return '<section class="hero"><h1>History</h1><p class="muted">Finished workouts show up here.</p></section>';
    var h = '<section class="hero"><h1>History</h1><p class="muted">' + list.length + ' workout' + (list.length === 1 ? '' : 's') + ' finished.</p></section>';
    list.forEach(function (s, i) {
      var w = workout(s.workout);
      var sets = setsOf(s.id);
      var mins = Math.max(1, Math.round((s.finishedAt - s.startedAt) / 60000));
      var open = !!openHist[s.id];
      var body = '';
      if (open) {
        w.exercises.forEach(function (ex) {
          var xs = sets.filter(function (x) { return x.ex === ex.id; });
          if (!xs.length) return;
          body += '<li><b>' + esc(ex.name) + '</b> ' + xs.map(function (x) { return fmtW(x.weight) + '×' + x.reps; }).join(' · ') + '</li>';
        });
        body = '<ul class="histlist">' + (body || '<li class="muted">No sets logged.</li>') + '</ul>' +
          (i === 0 ? '<button type="button" class="btn ghost small" data-act="reopen" data-id="' + esc(s.id) + '">Reopen this workout</button>' : '');
      }
      h += '<article class="card hist">' +
        '<button type="button" class="histhead" data-act="hist" data-id="' + esc(s.id) + '">' +
          '<span><b>' + esc(niceDate(s.date)) + '</b> · Workout ' + esc(w.id) + ' ' + esc(w.name) + '</span>' +
          '<span class="meta">' + sets.length + ' sets · ' + mins + ' min</span>' +
        '</button>' + body + '</article>';
    });
    return h;
  }

  function viewProgram() {
    var sess = active();
    var locked = sess && setsOf(sess.id).length;
    var h = '<section class="hero"><h1>Program</h1><p class="muted">Rotate A → B → C. Your next gym day is the next workout in line, any weekday.</p></section>';
    S.program.workouts.forEach(function (w) {
      var rows = w.exercises.map(function (ex) {
        var start = ex.start === 0 ? 'BW' : ex.start ? ex.start + ' lb' : 'Test';
        return '<tr><td>' + esc(ex.name) + '</td><td>' + ex.sets + '×' + esc(ex.reps) + '</td><td>' + esc(start) + '</td></tr>';
      }).join('');
      h += '<article class="card prog"><div class="cardhead"><h2>Workout ' + esc(w.id) + ' · ' + esc(w.name) + '</h2></div>' +
        '<table><thead><tr><th>Exercise</th><th>Sets</th><th>Start</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        (locked ? '' : '<button type="button" class="btn ghost small" data-act="dothis" data-id="' + w.id + '">Do this one today</button>') +
      '</article>';
    });
    return h;
  }

  function viewRules() {
    return '<section class="hero"><h1>Rules</h1></section>' +
      '<article class="card"><h2>How to run it</h2><ol class="rules">' +
        '<li>Rotate A, B, C, then back to A. Missed a day? Do the next workout in line.</li>' +
        '<li>Weeks 1–2: stop each set with 2–3 reps left. Weeks 3–5: 1–2 left. Leg press and belt squat: always 2 left.</li>' +
        '<li>When every set hits the top of the rep range, the app tells you to add weight next time.</li>' +
        '<li>Week 6 is a deload: same weights, half the sets. Then start week 1 again, heavier.</li>' +
        '<li>Lower every rep in 2–3 seconds. No bouncing.</li>' +
      '</ol></article>' +
      '<article class="card"><h2>Injury limits</h2><ul class="rules">' +
        '<li><b>Left leg (rod and plate):</b> no jumping, running or bouncing reps. If a machine pad presses on your scar, move the pad or use the lying version.</li>' +
        '<li><b>Lower back:</b> nothing that loads the spine from the top. Rows are seated or chest-supported. Core work trains bracing, not crunching.</li>' +
        '<li><b>Right shoulder (AC joint):</b> no dips, upright rows or pull-ups. The only overhead work is 2 light sets of seated machine shoulder press.</li>' +
        '<li><b>Pain rule:</b> muscle burn is fine. Sharp or joint pain means stop and use the swap.</li>' +
      '</ul></article>' +
      '<article class="card"><h2>Food for a recomp</h2><p class="how">Protein: about 150–185 g a day. Weigh in once a week: steady weight plus climbing reps means it’s working.</p></article>' +
      '<div class="finish"><button type="button" class="btn ghost small" data-act="lock">Lock this phone</button></div>';
  }

  // ---------- actions ----------
  function rowInfo(el) {
    var row = el.closest('.setrow');
    if (!row) return null;
    var ex = row.getAttribute('data-ex'), n = +row.getAttribute('data-n');
    var sess = active();
    var w = workout(sess ? sess.workout : (pick || nextWorkoutId()));
    var exDef = null, idx = -1;
    w.exercises.forEach(function (e, i) { if (e.id === ex) { exDef = e; idx = i; } });
    return { row: row, exId: ex, n: n, ex: exDef, idx: idx, w: w };
  }
  function readRow(info) {
    var wRaw = info.row.querySelector('input[data-field="weight"]').value.trim();
    var reps = +info.row.querySelector('output[data-field="reps"]').textContent;
    return { weight: wRaw === '' ? null : Math.max(0, +wRaw), reps: Math.max(0, reps || 0) };
  }

  function logSet(info) {
    var sess = active();
    var existing = sess ? setAt(sess.id, info.exId, info.n) : null;
    if (existing) {
      existing.deleted = true;
      existing.u = now();
      save();
      render();
      toast('Set ' + info.n + ' removed');
      return;
    }
    var v = readRow(info);
    if (!v.reps) { toast('Add your reps first'); return; }
    sess = ensureSession(info.w.id);
    var rec = { id: uid(), session: sess.id, ex: info.exId, n: info.n, weight: v.weight, reps: v.reps, at: now(), u: now() };
    S.sets[rec.id] = rec;
    delete drafts[info.exId + '#' + info.n];
    save();
    render();
    var ex = info.ex;
    var exSets = setsOf(sess.id, info.exId).length;
    var nextEx = info.w.exercises[info.idx + 1];
    if (ex.supersetNext && nextEx) {
      toast('Superset: go to ' + nextEx.name);
      return;
    }
    if (ex.rest) {
      var label = exSets >= ex.sets ? (nextEx ? 'next: ' + nextEx.name : 'last exercise done') : 'set ' + (exSets + 1) + ' of ' + ex.sets;
      startRest(ex.rest, label);
    }
  }

  function updateLogged(info) {
    var sess = active();
    var rec = sess ? setAt(sess.id, info.exId, info.n) : null;
    var v = readRow(info);
    if (rec) {
      rec.weight = v.weight;
      rec.reps = v.reps;
      rec.u = now();
      save();
    } else {
      drafts[info.exId + '#' + info.n] = v;
    }
  }

  function finishWorkout() {
    var sess = active();
    if (!sess) return;
    var n = setsOf(sess.id).length;
    if (!n && !confirm('No sets logged. Finish anyway?')) return;
    sess.finishedAt = now();
    sess.u = now();
    drafts = {};
    stopRest();
    save();
    var w = workout(sess.workout);
    toast('Workout ' + w.id + ' done: ' + n + ' sets. Next up: ' + nextWorkoutId() + '.');
    window.scrollTo(0, 0);
    render();
  }

  root.addEventListener('click', function (e) {
    unlockAudio();
    var key = e.target.closest('[data-key]');
    if (key) { pinKey(key.getAttribute('data-key')); return; }
    var b = e.target.closest('[data-act],[data-pick]');
    if (!b) return;
    if (b.hasAttribute('data-pick')) {
      pick = b.getAttribute('data-pick');
      var s = active();
      if (s && !setsOf(s.id).length) { s.workout = pick; s.u = now(); save(); }
      drafts = {};
      render();
      return;
    }
    var act = b.getAttribute('data-act');
    if (act === 'pinretry') { showPin(); return; }
    var info = rowInfo(b);
    if (act === 'plus' || act === 'minus') {
      var out = info.row.querySelector('output');
      out.textContent = Math.max(0, (+out.textContent || 0) + (act === 'plus' ? 1 : -1));
      updateLogged(info);
      return;
    }
    if (act === 'log') { logSet(info); return; }
    if (act === 'finish') { finishWorkout(); return; }
    if (act === 'hist') { var id = b.getAttribute('data-id'); openHist[id] = !openHist[id]; render(); return; }
    if (act === 'reopen') {
      if (active()) { toast('Finish the open workout first'); return; }
      var r = S.sessions[b.getAttribute('data-id')];
      r.finishedAt = null; r.u = now(); save(); go('today'); toast('Workout reopened'); return;
    }
    if (act === 'dothis') { pick = b.getAttribute('data-id'); drafts = {}; var a = active(); if (a && !setsOf(a.id).length) { a.workout = pick; a.u = now(); save(); } go('today'); return; }
    if (act === 'lock') {
      if (!confirm('Lock this phone? You’ll need the PIN again.')) return;
      token = null; write(TOKEN_KEY, null); showPin(); return;
    }
  });

  root.addEventListener('change', function (e) {
    if (e.target.matches('input[data-field="weight"]')) updateLogged(rowInfo(e.target));
  });
  root.addEventListener('input', function (e) {
    if (e.target.matches('input[data-field="weight"]')) {
      var info = rowInfo(e.target);
      var sess = active();
      if (!sess || !setAt(sess.id, info.exId, info.n)) drafts[info.exId + '#' + info.n] = readRow(info);
    }
  });

  function go(t) {
    tab = t;
    write(TAB_KEY, t);
    window.scrollTo(0, 0);
    render();
  }
  tabbar.addEventListener('click', function (e) {
    var b = e.target.closest('[data-go]');
    if (b) go(b.getAttribute('data-go'));
  });
  document.getElementById('status').addEventListener('click', function () { if (edits !== savedEdits) flush(); else pull(); });

  window.addEventListener('online', function () { flush(); pull(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    tickRest();
    if (edits !== savedEdits) flush(); else pull();
  });
  setInterval(function () { if (edits !== savedEdits) flush(); }, 30000);

  // ---------- boot ----------
  function start() {
    var c = cacheRead();
    if (c && c.state) {
      S = normalize(c.state);
      rev = c.rev || 0;
      if (c.pending) { edits = 1; savedEdits = 0; }
    } else {
      S = blank();
    }
    render();
    setStatus('busy', 'Syncing');
    pull();
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }

  window.__gb = { merge: merge, advice: advice }; // for tests
  if (token) start(); else showPin();
})();
