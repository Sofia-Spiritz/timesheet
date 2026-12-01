(function () {
  var $ = function (id) { return document.getElementById(id); };
  var sb = null;               // Supabase client
  var user = null;             // signed-in user
  var db = false;              // true once signed in as the timesheet owner and connected
  var entries = [];
  var settings = { gbpRate: null, fx: null, fxSource: '', fxUpdatedAt: null };
  var timer = null;            // { start: ISO, project, desc }
  var timerLoaded = false;
  var editingId = null;
  var filterMonth = null, filterProject = '';
  var busy = false;

  /* ---------- helpers ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dateStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function timeStr(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function toMin(t) { var p = String(t).split(':'); return (+p[0]) * 60 + (+p[1]); }
  function spanMinutes(start, end) { var m = toMin(end) - toMin(start); return m <= 0 ? m + 1440 : m; }
  function num(v) { var n = parseFloat(v); return isFinite(n) && n >= 0 ? n : null; }
  function fmt(n, d) { return (n || 0).toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function gbp(n) { return '£' + fmt(n, 2); }
  function zar(n) { return 'R' + fmt(n, 2); }
  function hoursOf(e) { return (e.minutes || 0) / 60; }
  function gbpOf(e) { return hoursOf(e) * (e.gbpRate || 0); }
  function zarOf(e) { return gbpOf(e) * (e.fx || 0); }
  function hm(mins) { var h = Math.floor(mins / 60), m = mins % 60; return h + 'h ' + pad(m) + 'm'; }
  function niceDate(s) {
    var p = s.split('-'); var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }
  function monthLabel(ym) {
    var p = ym.split('-'); return new Date(+p[0], +p[1] - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  var toastT = null;
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 3500);
  }
  function writeFailed(e) {
    var code = e && e.code;
    if (code === '42501' || code === 'not_owner') toast('Not saved. Only the owner of this timesheet can change it.');
    else if (code === 'PGRST301' || (e && e.status === 401)) toast('Not saved. Your sign-in has expired. Sign in again.');
    else toast('Not saved. Check your connection and try again.');
  }

  /* ---------- storage (Supabase) ---------- */
  // Rows belong to the signed-in user. The database only lets the listed owner read or write them.
  function check(res) { if (res.error) throw res.error; return res.data; }
  function mustChange(rows) {
    if (!rows || !rows.length) { var err = new Error('No row was changed'); err.code = 'not_owner'; throw err; }
    return rows;
  }
  function n(v) { var x = typeof v === 'number' ? v : parseFloat(v); return isFinite(x) ? x : null; }
  function rowToEntry(r) {
    return {
      id: r.id, date: String(r.work_date || ''), start: String(r.start_time || ''), end: String(r.end_time || ''),
      minutes: r.minutes || 0, project: r.project || '', desc: r.description || '',
      gbpRate: n(r.gbp_rate) || 0, fx: n(r.fx) || 0, source: r.source || 'manual', createdAt: r.created_at
    };
  }
  function entryToRow(e) {
    return {
      work_date: e.date, start_time: e.start, end_time: e.end, minutes: e.minutes,
      project: e.project, description: e.desc, gbp_rate: e.gbpRate, fx: e.fx,
      source: e.source, created_at: e.createdAt
    };
  }
  function fetchAllEntries() {
    var PAGE = 1000, all = [];
    function page(from) {
      return sb.from('timesheet_entries').select('*').order('work_date', { ascending: false }).order('id')
        .range(from, from + PAGE - 1).then(check).then(function (rows) {
          all = all.concat(rows);
          return rows.length === PAGE ? page(from + PAGE) : all;
        });
    }
    return page(0);
  }
  function loadEntries() {
    return fetchAllEntries().then(function (rows) {
      entries = rows.map(rowToEntry)
        .filter(function (x) { return /^\d{4}-\d{2}-\d{2}$/.test(x.date); })
        .sort(function (a, b) { return (b.date + b.start).localeCompare(a.date + a.start); });
      renderAll();
    });
  }
  function loadSettings() {
    return sb.from('timesheet_settings').select('*').eq('user_id', user.id).maybeSingle().then(check).then(function (x) {
      x = x || {};
      settings = { gbpRate: n(x.gbp_rate), fx: n(x.fx), fxSource: x.fx_source || '', fxUpdatedAt: x.fx_updated_at || null };
      invoiceSaved = {
        invNumber: x.inv_number || '', invFrom: x.inv_from || '', invFromDetails: x.inv_from_details || '',
        invClient: x.inv_client || '', invClientDetails: x.inv_client_details || '', invNotes: x.inv_notes || ''
      };
      applySettings();
      applyInvoice();
    });
  }
  function loadTimer() {
    return sb.from('timesheet_timer').select('*').eq('user_id', user.id).maybeSingle().then(check).then(function (x) {
      var was = timer;
      timer = (x && x.started_at && !isNaN(new Date(x.started_at).getTime()))
        ? { start: x.started_at, project: x.project || '', desc: x.description || '' } : null;
      if (timer && (!timerLoaded || !was)) {
        if (document.activeElement !== $('clockProject') && timer.project) $('clockProject').value = timer.project;
        if (document.activeElement !== $('clockDesc') && timer.desc) $('clockDesc').value = timer.desc;
      }
      timerLoaded = true;
      renderClock();
    });
  }
  function loadAll() { return Promise.all([loadEntries(), loadSettings(), loadTimer()]); }
  var store = {
    addEntry: function (e) {
      var r = entryToRow(e); r.user_id = user.id;
      return sb.from('timesheet_entries').insert(r).select('id').then(check).then(mustChange).then(loadEntries);
    },
    setEntry: function (id, e) {
      return sb.from('timesheet_entries').update(entryToRow(e)).eq('id', id).select('id').then(check).then(mustChange).then(loadEntries);
    },
    deleteEntry: function (id) {
      return sb.from('timesheet_entries').delete().eq('id', id).select('id').then(check).then(mustChange).then(loadEntries);
    },
    saveSettings: function (patch) {
      patch.user_id = user.id; patch.updated_at = new Date().toISOString();
      return sb.from('timesheet_settings').upsert(patch, { onConflict: 'user_id' }).select('user_id').then(check).then(mustChange).then(loadSettings);
    },
    setTimer: function (t) {
      return sb.from('timesheet_timer').upsert({ user_id: user.id, started_at: t.start, project: t.project, description: t.desc }, { onConflict: 'user_id' })
        .select('user_id').then(check).then(mustChange).then(loadTimer);
    },
    updateTimer: function (t) {
      return sb.from('timesheet_timer').update({ project: t.project, description: t.desc }).eq('user_id', user.id).then(check).then(loadTimer);
    },
    clearTimer: function () {
      return sb.from('timesheet_timer').delete().eq('user_id', user.id).then(check).then(loadTimer);
    }
  };
  function saveFile(filename, data, type) {
    var url = URL.createObjectURL(new Blob([data], { type: type }));
    var a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function sum(list) {
    var o = { min: 0, gbp: 0, zar: 0 };
    list.forEach(function (e) { o.min += e.minutes || 0; o.gbp += gbpOf(e); o.zar += zarOf(e); });
    return o;
  }

  /* ---------- rates ---------- */
  function renderRatePreview() {
    var g = num($('rateGbp').value), f = num($('rateFx').value);
    $('rateZar').textContent = (g != null && f != null) ? zar(g * f) : 'R –';
    var changed = g !== settings.gbpRate || f !== settings.fx;
    $('saveRates').disabled = !db || !changed || g == null || f == null;
  }
  function applySettings() {
    var a = document.activeElement;
    if (a !== $('rateGbp')) $('rateGbp').value = settings.gbpRate != null ? settings.gbpRate : '';
    if (a !== $('rateFx')) $('rateFx').value = settings.fx != null ? settings.fx : '';
    renderRatePreview();
    renderFxInfo();
    if (!editingId) prefillFormRates();
  }
  function renderFxInfo() {
    var parts = [];
    if (settings.fx != null) parts.push('R' + fmt(settings.fx, 4) + ' per £1');
    if (settings.fxSource) parts.push(settings.fxSource);
    if (settings.fxUpdatedAt && !isNaN(new Date(settings.fxUpdatedAt).getTime())) {
      var d = new Date(settings.fxUpdatedAt);
      parts.push('updated ' + shortDate(dateStr(d)) + ' at ' + timeStr(d));
    }
    var text = parts.length ? 'Saved rate: ' + parts.join(' · ') : 'No exchange rate saved yet.';
    if (fxFailed) text += parts.length ? ' · Today’s rate could not be fetched, so this saved rate is still in use.'
      : ' Today’s rate could not be fetched. Type one in.';
    $('fxInfo').textContent = text;
    $('fxRefresh').disabled = !db;
  }
  var fxFailed = false;        // the last attempt to fetch a rate did not work

  /* ---------- daily exchange rate ---------- */
  // Mid-market GBP to ZAR from a public source, tried in order. Past entries keep their own rate.
  var FX_SOURCES = [
    { name: 'currency-api mid-market', url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/gbp.min.json',
      pick: function (j) { return { rate: j && j.gbp && j.gbp.zar, date: j && j.date }; } },
    { name: 'currency-api mid-market', url: 'https://latest.currency-api.pages.dev/v1/currencies/gbp.min.json',
      pick: function (j) { return { rate: j && j.gbp && j.gbp.zar, date: j && j.date }; } },
    { name: 'ECB reference rate', url: 'https://api.frankfurter.dev/v1/latest?base=GBP&symbols=ZAR',
      pick: function (j) { return { rate: j && j.rates && j.rates.ZAR, date: j && j.date }; } }
  ];
  function fetchFx() {
    function attempt(i) {
      if (i >= FX_SOURCES.length) return Promise.reject(new Error('no rate source answered'));
      var s = FX_SOURCES[i];
      return fetch(s.url, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (j) {
        var p = s.pick(j), rate = parseFloat(p.rate);
        var age = p.date ? (Date.now() - new Date(p.date).getTime()) / 86400000 : 0;
        if (!isFinite(rate) || rate < 1 || rate > 200 || age > 5) throw new Error('unusable rate');
        return { rate: Math.round(rate * 10000) / 10000, source: s.name };
      }).catch(function () { return attempt(i + 1); });
    }
    return attempt(0);
  }
  var fxBusy = false;
  function refreshFx(byHand) {
    if (!db || fxBusy) return;
    if (!byHand) {
      var last = settings.fxUpdatedAt ? dateStr(new Date(settings.fxUpdatedAt)) : '';
      if (settings.fx != null && last >= dateStr(new Date())) return;   // already set today
    }
    fxBusy = true;
    fetchFx().then(function (r) {
      fxFailed = false;
      return store.saveSettings({ fx: r.rate, fx_source: r.source, fx_updated_at: new Date().toISOString() })
        .then(function () { if (byHand) toast('Rate updated to R' + fmt(r.rate, 4) + ' per £1'); });
    }).catch(function () {
      // Keep the last saved rate and say so on the page.
      fxFailed = true; renderFxInfo();
      if (byHand) toast('Could not get a rate just now. You can type one in.');
    }).then(function () { fxBusy = false; });
  }
  $('fxRefresh').addEventListener('click', function () { refreshFx(true); });
  $('rateGbp').addEventListener('input', renderRatePreview);
  $('rateFx').addEventListener('input', renderRatePreview);
  $('saveRates').addEventListener('click', function () {
    var g = num($('rateGbp').value), f = num($('rateFx').value);
    if (g == null || f == null || !db) return;
    $('saveRates').disabled = true;
    var patch = { gbp_rate: g };
    if (f !== settings.fx) { fxFailed = false; patch.fx = f; patch.fx_source = 'Typed by hand'; patch.fx_updated_at = new Date().toISOString(); }
    store.saveSettings(patch)
      .then(function () { toast('Rate saved'); }, function (e) { writeFailed(e); renderRatePreview(); });
  });

  /* ---------- clock ---------- */
  function renderClock() {
    var running = !!timer;
    $('clockPanel').classList.toggle('running', running);
    var btn = $('clockBtn');
    btn.textContent = running ? 'Clock out and save' : 'Clock in';
    btn.className = running ? 'stop' : 'primary';
    btn.disabled = !db || !timerLoaded || busy;
    $('clockDiscard').hidden = !running;
    if (running) {
      var s = new Date(timer.start);
      $('clockSince').textContent = 'Started ' + niceDate(dateStr(s)) + ' at ' + timeStr(s);
    } else {
      $('clockSince').textContent = '';
      $('clockTime').textContent = '00:00:00';
      $('clockSub').textContent = 'Not clocked in';
    }
    tick();
  }
  function tick() {
    if (!timer) return;
    var secs = Math.max(0, Math.floor((Date.now() - new Date(timer.start).getTime()) / 1000));
    var h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
    $('clockTime').textContent = pad(h) + ':' + pad(m) + ':' + pad(s);
    if (settings.gbpRate != null && settings.fx != null) {
      var g = (secs / 3600) * settings.gbpRate;
      $('clockSub').textContent = gbp(g) + ' · ' + zar(g * settings.fx) + ' so far';
    } else {
      $('clockSub').textContent = 'Set your rate above to see earnings';
    }
  }
  setInterval(tick, 1000);

  $('clockBtn').addEventListener('click', function () {
    if (!db || busy) return;
    var project = $('clockProject').value.trim(), desc = $('clockDesc').value.trim();
    busy = true; renderClock();
    if (!timer) {
      store.setTimer({ start: new Date().toISOString(), project: project, desc: desc })
        .then(function () { toast('Clocked in'); }, writeFailed)
        .then(function () { busy = false; renderClock(); });
      return;
    }
    var start = new Date(timer.start), end = new Date();
    var entry = {
      date: dateStr(start), start: timeStr(start), end: timeStr(end),
      minutes: Math.max(1, Math.round((end - start) / 60000)),
      project: project || 'General', desc: desc,
      gbpRate: settings.gbpRate || 0, fx: settings.fx || 0,
      source: 'clock', createdAt: end.toISOString()
    };
    store.addEntry(entry)
      .then(function () { return store.clearTimer(); })
      .then(function () {
        $('clockDesc').value = '';
        toast('Saved ' + hm(entry.minutes) + ' to ' + entry.project);
      }, writeFailed)
      .then(function () { busy = false; renderClock(); });
  });

  var discardArmed = null;
  $('clockDiscard').addEventListener('click', function () {
    var b = $('clockDiscard');
    if (!discardArmed) {
      b.textContent = 'Discard this session?';
      discardArmed = setTimeout(function () { discardArmed = null; b.textContent = 'Discard'; }, 4000);
      return;
    }
    clearTimeout(discardArmed); discardArmed = null; b.textContent = 'Discard';
    store.clearTimer().then(function () { toast('Session discarded'); }, writeFailed);
  });

  // keep project and description with the running session, so they survive a reload
  function saveClockText() {
    if (!db || !timer) return;
    var project = $('clockProject').value.trim(), desc = $('clockDesc').value.trim();
    if (project === (timer.project || '') && desc === (timer.desc || '')) return;
    store.updateTimer({ project: project, desc: desc }).catch(function () {});
  }
  $('clockProject').addEventListener('change', saveClockText);
  $('clockDesc').addEventListener('change', saveClockText);

  /* ---------- manual form ---------- */
  function prefillFormRates() {
    if (document.activeElement !== $('fGbp')) $('fGbp').value = settings.gbpRate != null ? settings.gbpRate : '';
    if (document.activeElement !== $('fFx')) $('fFx').value = settings.fx != null ? settings.fx : '';
    renderFormPreview();
  }
  function resetForm() {
    editingId = null;
    $('formTitle').textContent = 'Add time by hand';
    $('fSave').textContent = 'Add entry';
    $('fCancel').hidden = true;
    $('fDate').value = dateStr(new Date());
    $('fStart').value = ''; $('fEnd').value = ''; $('fProject').value = ''; $('fDesc').value = '';
    prefillFormRates();
  }
  function renderFormPreview() {
    var s = $('fStart').value, e = $('fEnd').value;
    if (!s || !e) { $('formPreview').textContent = ''; return; }
    var mins = spanMinutes(s, e), g = (mins / 60) * (num($('fGbp').value) || 0);
    var txt = hm(mins) + ' · ' + gbp(g) + ' · ' + zar(g * (num($('fFx').value) || 0));
    if (toMin(e) <= toMin(s)) txt += ' (ends the next day)';
    $('formPreview').textContent = txt;
  }
  ['fStart', 'fEnd', 'fGbp', 'fFx'].forEach(function (id) { $(id).addEventListener('input', renderFormPreview); });
  $('fCancel').addEventListener('click', resetForm);
  $('entryForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (!db) { toast('Saving is not available in this view.'); return; }
    var date = $('fDate').value, s = $('fStart').value, e = $('fEnd').value;
    if (!date || !s || !e) { toast('Enter a date, a start time and an end time.'); return; }
    var prev = editingId ? entries.filter(function (x) { return x.id === editingId; })[0] : null;
    var entry = {
      date: date, start: s, end: e, minutes: spanMinutes(s, e),
      project: $('fProject').value.trim() || 'General', desc: $('fDesc').value.trim(),
      gbpRate: num($('fGbp').value) || 0, fx: num($('fFx').value) || 0,
      source: prev ? (prev.source || 'manual') : 'manual',
      createdAt: prev ? (prev.createdAt || new Date().toISOString()) : new Date().toISOString()
    };
    $('fSave').disabled = true;
    var p = editingId ? store.setEntry(editingId, entry) : store.addEntry(entry);
    p.then(function () { toast(editingId ? 'Entry updated' : 'Entry added'); resetForm(); }, writeFailed)
     .then(function () { $('fSave').disabled = false; });
  });
  function startEdit(e) {
    editingId = e.id;
    $('formDetails').open = true;
    $('formTitle').textContent = 'Edit entry';
    $('fSave').textContent = 'Save changes';
    $('fCancel').hidden = false;
    $('fDate').value = e.date; $('fStart').value = e.start; $('fEnd').value = e.end;
    $('fProject').value = e.project || ''; $('fDesc').value = e.desc || '';
    $('fGbp').value = e.gbpRate != null ? e.gbpRate : ''; $('fFx').value = e.fx != null ? e.fx : '';
    renderFormPreview();
    $('formDetails').scrollIntoView({ block: 'center' });
  }

  /* ---------- totals, filters, log ---------- */
  function renderTiles() {
    var now = new Date(), today = dateStr(now), ym = today.slice(0, 7);
    var mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    var sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    var ms = dateStr(mon), ss = dateStr(sun);
    var sets = [
      ['Today', entries.filter(function (e) { return e.date === today; })],
      ['Week', entries.filter(function (e) { return e.date >= ms && e.date <= ss; })],
      ['Month', entries.filter(function (e) { return e.date.slice(0, 7) === ym; })]
    ];
    sets.forEach(function (s) {
      var t = sum(s[1]);
      $('t' + s[0] + 'H').textContent = fmt(t.min / 60, 2) + ' h';
      $('t' + s[0] + 'A').textContent = gbp(t.gbp) + ' · ' + zar(t.zar);
    });
  }
  function projectNames() {
    var seen = {};
    entries.forEach(function (e) { if (e.project) seen[e.project] = 1; });
    return Object.keys(seen).sort(function (a, b) { return a.localeCompare(b); });
  }
  function renderFilters() {
    var thisYm = dateStr(new Date()).slice(0, 7);
    var months = {}; months[thisYm] = 1;
    entries.forEach(function (e) { months[e.date.slice(0, 7)] = 1; });
    if (filterMonth === null) filterMonth = thisYm;
    var ms = $('filterMonth'); ms.textContent = '';
    var all = el('option', null, 'All time'); all.value = 'all'; ms.appendChild(all);
    Object.keys(months).sort().reverse().forEach(function (ym) {
      var o = el('option', null, monthLabel(ym)); o.value = ym; ms.appendChild(o);
    });
    ms.value = filterMonth; if (ms.value !== filterMonth) { filterMonth = 'all'; ms.value = 'all'; }
    var invoiceMonth = $('invMonth');
    if (invoiceMonth) {
      invoiceMonth.replaceChildren(...Array.from(ms.options, function (option) { return option.cloneNode(true); }));
      invoiceMonth.value = filterMonth;
    }

    var names = projectNames();
    var ps = $('filterProject'); ps.textContent = '';
    var any = el('option', null, 'All projects'); any.value = ''; ps.appendChild(any);
    names.forEach(function (n) { var o = el('option', null, n); o.value = n; ps.appendChild(o); });
    ps.value = filterProject; if (ps.value !== filterProject) { filterProject = ''; ps.value = ''; }

    var dl = $('projectList'); dl.textContent = '';
    names.forEach(function (n) { var o = document.createElement('option'); o.value = n; dl.appendChild(o); });
  }
  ['filterMonth', 'invMonth'].forEach(function (id) {
    var selector = $(id);
    if (!selector) return;
    selector.addEventListener('change', function () {
      filterMonth = this.value;
      $('filterMonth').value = filterMonth;
      if ($('invMonth')) $('invMonth').value = filterMonth;
      renderLog();
    });
  });
  $('filterProject').addEventListener('change', function () { filterProject = this.value; renderLog(); });

  function visibleEntries() {
    return entries.filter(function (e) {
      return (filterMonth === 'all' || e.date.slice(0, 7) === filterMonth) && (!filterProject || e.project === filterProject);
    });
  }
  function renderLog() {
    var list = visibleEntries();
    var body = $('logBody'), foot = $('logFoot');
    body.textContent = ''; foot.textContent = '';
    $('logEmpty').hidden = list.length > 0;
    document.querySelector('.table-wrap').hidden = list.length === 0;
    if (!list.length && entries.length) {
      $('logEmpty').textContent = 'No entries match this period and project.';
    }
    list.forEach(function (e) {
      var tr = document.createElement('tr');
      tr.appendChild(el('td', 'nowrap num', niceDate(e.date)));
      tr.appendChild(el('td', 'nowrap num', e.start + ' – ' + e.end));
      var h = el('td', 'r nowrap num', fmt(hoursOf(e), 2));
      h.title = hm(e.minutes || 0);
      tr.appendChild(h);
      var pc = document.createElement('td'); pc.appendChild(el('span', 'chip', e.project || 'General')); tr.appendChild(pc);
      tr.appendChild(el('td', 'desc' + (e.desc ? '' : ' muted'), e.desc || 'No description'));
      var g = el('td', 'r nowrap num', gbp(gbpOf(e))); g.title = gbp(e.gbpRate || 0) + ' per hour'; tr.appendChild(g);
      var z = el('td', 'r nowrap num money', zar(zarOf(e))); z.title = 'R' + fmt(e.fx || 0, 4) + ' per £1'; tr.appendChild(z);
      var ac = document.createElement('td'); var box = el('div', 'actions');
      var ed = el('button', 'small', 'Edit'); ed.type = 'button';
      ed.addEventListener('click', function () { startEdit(e); });
      var del = el('button', 'small', 'Delete'); del.type = 'button';
      var armed = null;
      del.addEventListener('click', function () {
        if (!armed) {
          del.textContent = 'Really delete?';
          armed = setTimeout(function () { armed = null; del.textContent = 'Delete'; }, 4000);
          return;
        }
        clearTimeout(armed);
        store.deleteEntry(e.id).then(function () {
          if (editingId === e.id) resetForm();
          toast('Entry deleted');
        }, writeFailed);
      });
      box.appendChild(ed); box.appendChild(del); ac.appendChild(box); tr.appendChild(ac);
      body.appendChild(tr);
    });
    if (list.length) {
      var t = sum(list), fr = document.createElement('tr');
      var lab = el('td', null, 'Total · ' + list.length + (list.length === 1 ? ' entry' : ' entries')); lab.colSpan = 2; fr.appendChild(lab);
      fr.appendChild(el('td', 'r nowrap num', fmt(t.min / 60, 2)));
      var gap = document.createElement('td'); gap.colSpan = 2; fr.appendChild(gap);
      fr.appendChild(el('td', 'r nowrap num', gbp(t.gbp)));
      fr.appendChild(el('td', 'r nowrap num money', zar(t.zar)));
      fr.appendChild(document.createElement('td'));
      foot.appendChild(fr);
    }
    renderProjects(list);
    renderInvoice();
    $('exportBtn').hidden = !list.length;
  }
  function renderProjects(list) {
    var box = $('projects'); box.textContent = '';
    var by = {};
    list.forEach(function (e) { var k = e.project || 'General'; (by[k] = by[k] || []).push(e); });
    var names = Object.keys(by);
    box.hidden = names.length < 2;
    if (names.length < 2) return;
    box.appendChild(el('span', 'label', 'Hours by project'));
    var rows = names.map(function (n) { var t = sum(by[n]); t.name = n; return t; })
      .sort(function (a, b) { return b.min - a.min; });
    var max = rows[0].min || 1;
    rows.forEach(function (r) {
      var row = el('div', 'proj');
      row.appendChild(el('span', 'name', r.name));
      var bar = el('div', 'bar'), fill = document.createElement('i');
      fill.style.width = Math.max(2, (r.min / max) * 100) + '%'; bar.appendChild(fill); row.appendChild(bar);
      row.appendChild(el('span', 'num', fmt(r.min / 60, 2) + ' h · ' + gbp(r.gbp) + ' · ' + zar(r.zar)));
      box.appendChild(row);
    });
  }
  function renderAll() { renderTiles(); renderFilters(); renderLog(); }

  /* ---------- CSV ---------- */
  function csvCell(v) { v = String(v == null ? '' : v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  $('exportBtn').addEventListener('click', function () {
    var list = visibleEntries().slice().reverse();
    var rows = [['Date', 'Start', 'End', 'Hours', 'Project', 'Description', 'Rate (GBP/h)', 'Amount (GBP)', 'ZAR per GBP', 'Amount (ZAR)']];
    list.forEach(function (e) {
      rows.push([e.date, e.start, e.end, hoursOf(e).toFixed(2), e.project, e.desc, (e.gbpRate || 0).toFixed(2),
        gbpOf(e).toFixed(2), (e.fx || 0).toFixed(4), zarOf(e).toFixed(2)]);
    });
    var csv = '﻿' +rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
    var name = 'timesheet-' + (filterMonth === 'all' ? 'all' : filterMonth) + '.csv';
    try { saveFile(name, csv, 'text/csv;charset=utf-8'); toast('CSV downloaded'); }
    catch (e) { toast('Could not save the CSV here.'); }
  });

  /* ---------- invoice ---------- */
  var INV_FIELDS = ['invNumber', 'invFrom', 'invFromDetails', 'invClient', 'invClientDetails', 'invNotes'];
  var invoiceSaved = {};
  var invWrite = Promise.resolve();
  function round2(n) { return Math.round((n || 0) * 100) / 100; }
  function shortDate(s) {
    if (!s) return '';
    var p = s.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function invoiceFields() {
    var o = {};
    INV_FIELDS.forEach(function (f) { o[f] = $(f).value.trim(); });
    return o;
  }
  function applyInvoice() {
    INV_FIELDS.forEach(function (f) { if (document.activeElement !== $(f)) $(f).value = invoiceSaved[f] || ''; });
    renderInvoice();
  }
  function saveInvoiceDetails() {
    if (!db) return;
    var o = invoiceFields();
    if (INV_FIELDS.every(function (f) { return (invoiceSaved[f] || '') === o[f]; })) return;
    invWrite = invWrite.then(function () {
      return store.saveSettings({
        inv_number: o.invNumber, inv_from: o.invFrom, inv_from_details: o.invFromDetails,
        inv_client: o.invClient, inv_client_details: o.invClientDetails, inv_notes: o.invNotes
      });
    }).catch(writeFailed);
  }
  function invoiceModel() {
    var list = visibleEntries().slice().reverse();   // oldest first
    var lines;
    var style = $('invStyle').value;
    function weekLabel(s) {
      var p = s.split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
      var mon = new Date(d); mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      var sun = new Date(mon); sun.setDate(mon.getDate() + 6);
      if (filterMonth !== 'all') {
        mon = new Date(Math.max(mon, new Date(d.getFullYear(), d.getMonth(), 1)));
        sun = new Date(Math.min(sun, new Date(d.getFullYear(), d.getMonth() + 1, 0)));
      }
      if (mon.getTime() === sun.getTime()) return shortDate(dateStr(mon));
      return 'Week of ' + mon.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' to ' + shortDate(dateStr(sun));
    }
    if (style === 'project' || style === 'week') {
      var by = {}, order = [];
      list.forEach(function (e) {
        var k = style === 'week' ? weekLabel(e.date) : (e.project || 'General');
        if (!by[k]) { by[k] = { date: '', text: k, minutes: 0, amount: 0, rates: {}, details: [] }; order.push(k); }
        by[k].minutes += e.minutes || 0; by[k].amount += round2(gbpOf(e)); by[k].rates[e.gbpRate || 0] = 1;
        var what = style === 'week' ? (e.project || 'General') + (e.desc ? ': ' + e.desc : '') : (e.desc || 'No description');
        by[k].details.push(shortDate(e.date).replace(/ \d{4}$/, '') + ' · ' + what + ' (' + fmt(hoursOf(e), 2) + ' h)');
      });
      lines = order.map(function (k) {
        var r = Object.keys(by[k].rates);
        return { date: '', text: by[k].text, hours: by[k].minutes / 60, rate: r.length === 1 ? gbp(+r[0]) : 'mixed', amount: round2(by[k].amount), details: by[k].details };
      });
    } else {
      lines = list.map(function (e) {
        return { date: shortDate(e.date), text: (e.project || 'General') + (e.desc ? ': ' + e.desc : ''), hours: hoursOf(e), rate: gbp(e.gbpRate || 0), amount: round2(gbpOf(e)) };
      });
    }
    var f = invoiceFields();
    var total = round2(lines.reduce(function (a, l) { return a + l.amount; }, 0));
    var hours = list.reduce(function (a, e) { return a + hoursOf(e); }, 0);
    var period = list.length ? (list[0].date === list[list.length - 1].date ? 'Work on ' + shortDate(list[0].date)
      : 'Work from ' + shortDate(list[0].date) + ' to ' + shortDate(list[list.length - 1].date)) : '';
    return { f: f, lines: lines, total: total, hours: hours, period: period, count: list.length,
      date: shortDate($('invDate').value), due: shortDate($('invDue').value) };
  }
  function renderInvoice() {
    var m = invoiceModel(), box = $('invPreview');
    box.textContent = '';
    var ready = !!(window.jspdf && window.jspdf.jsPDF);
    $('invDownload').disabled = !ready || !m.count;
    $('invDownload').title = ready ? '' : 'PDF download is not available in this view';
    if (!m.count) {
      box.appendChild(el('div', 'empty', 'Nothing to bill yet. The invoice fills in from the entries shown in the time log.'));
      return;
    }
    var top = el('div', 'inv-top');
    top.appendChild(el('div', 'title', 'INVOICE'));
    var meta = el('div', 'inv-meta num');
    meta.appendChild(el('div', null, 'No. ' + (m.f.invNumber || 'not set')));
    if (m.date) meta.appendChild(el('div', 'muted', 'Date ' + m.date));
    if (m.due) meta.appendChild(el('div', 'muted', 'Due ' + m.due));
    top.appendChild(meta); box.appendChild(top);

    var parties = el('div', 'inv-parties');
    [['From', m.f.invFrom, m.f.invFromDetails, 'Add your name below'], ['Bill to', m.f.invClient, m.f.invClientDetails, 'Add the client below']].forEach(function (p) {
      var d = document.createElement('div');
      d.appendChild(el('span', 'label', p[0]));
      d.appendChild(el('strong', p[1] ? null : 'muted', p[1] || p[3]));
      if (p[2]) d.appendChild(el('span', 'muted', p[2]));
      parties.appendChild(d);
    });
    box.appendChild(parties);
    box.appendChild(el('div', 'muted', m.period));

    var wrap = el('div', 'table-wrap'), table = document.createElement('table');
    var hr = document.createElement('tr');
    var showDate = m.lines.some(function (l) { return l.date; });
    [['Date', ''], ['Description', ''], ['Hours', 'r'], ['Rate', 'r'], ['Amount', 'r']].forEach(function (c) {
      if (c[0] !== 'Date' || showDate) hr.appendChild(el('th', c[1], c[0]));
    });
    var thead = document.createElement('thead'); thead.appendChild(hr); table.appendChild(thead);
    var tb = document.createElement('tbody');
    m.lines.forEach(function (l) {
      var tr = document.createElement('tr');
      if (showDate) tr.appendChild(el('td', 'nowrap num', l.date));
      var dtd = el('td', 'desc', l.text);
      (l.details || []).forEach(function (d) { dtd.appendChild(el('div', 'inv-detail', d)); });
      tr.appendChild(dtd);
      tr.appendChild(el('td', 'r nowrap num', fmt(l.hours, 2)));
      tr.appendChild(el('td', 'r nowrap num', l.rate));
      tr.appendChild(el('td', 'r nowrap num', gbp(l.amount)));
      tb.appendChild(tr);
    });
    table.appendChild(tb); wrap.appendChild(table); box.appendChild(wrap);

    var tot = el('div', 'inv-total num');
    tot.appendChild(el('span', 'muted', fmt(m.hours, 2) + ' h'));
    tot.appendChild(el('span', null, 'Total due ' + gbp(m.total)));
    box.appendChild(tot);

    if (m.f.invNotes) {
      var extra = el('div', 'inv-extra');
      [['Notes', m.f.invNotes]].forEach(function (p) {
        if (!p[1]) return;
        var d = document.createElement('div');
        d.appendChild(el('span', 'label', p[0])); d.appendChild(el('span', null, p[1]));
        extra.appendChild(d);
      });
      box.appendChild(extra);
    }
  }
  function latin(s) {
    return String(s == null ? '' : s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
      .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x0a\x20-\x7e\xa0-\xff]/g, '?');
  }
  function buildPdf(m) {
    var doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
    var L = 18, R = 192, y = 26;
    function font(style, size, grey) { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(grey ? 110 : 20); }
    function wrapText(text, w) {
      var out = [];
      latin(text).split('\n').forEach(function (line) { out = out.concat(doc.splitTextToSize(line || ' ', w)); });
      return out;
    }
    function para(text, x, yy, w, lh) { var ls = wrapText(text, w); doc.text(ls, x, yy); return yy + ls.length * lh; }
    function need(h) { if (y + h > 280) { doc.addPage(); y = 22; return true; } return false; }

    font('bold', 22); doc.text('INVOICE', L, y);
    font('bold', 11); doc.text(latin('No. ' + (m.f.invNumber || '-')), R, y - 4, { align: 'right' });
    font('normal', 9.5, true);
    var my = y + 1.5;
    if (m.date) { doc.text('Date: ' + m.date, R, my, { align: 'right' }); my += 5; }
    if (m.due) { doc.text('Due: ' + m.due, R, my, { align: 'right' }); my += 5; }
    y = Math.max(y + 16, my + 6);

    function party(title, name, details, x) {
      var yy = y;
      font('bold', 8, true); doc.text(title, x, yy); yy += 5.5;
      if (name) { font('bold', 11); yy = para(name, x, yy, 80, 5.2); }
      if (details) { font('normal', 9.5, true); yy = para(details, x, yy, 80, 4.6); }
      return yy;
    }
    var y1 = party('FROM', m.f.invFrom, m.f.invFromDetails, L);
    var y2 = party('BILL TO', m.f.invClient, m.f.invClientDetails, 110);
    y = Math.max(y1, y2) + 7;
    if (m.period) { font('normal', 9.5, true); doc.text(latin(m.period), L, y); y += 8; }

    var hasDate = m.lines.some(function (l) { return l.date; });
    var dx = hasDate ? L + 26 : L, dw = hasDate ? 92 : 116;
    function head() {
      font('bold', 8, true);
      if (hasDate) doc.text('DATE', L, y);
      doc.text('DESCRIPTION', dx, y);
      doc.text('HOURS', 146, y, { align: 'right' }); doc.text('RATE', 168, y, { align: 'right' }); doc.text('AMOUNT', R, y, { align: 'right' });
      y += 2.5; doc.setDrawColor(60); doc.setLineWidth(0.3); doc.line(L, y, R, y); y += 5.5;
    }
    head();
    m.lines.forEach(function (l) {
      var dls = [];
      font('normal', 8.5, true);
      (l.details || []).forEach(function (d) { dls = dls.concat(wrapText(d, dw)); });
      font('normal', 9.5);
      var ls = wrapText(l.text, dw), h = ls.length * 4.6 + (dls.length ? dls.length * 4 + 1 : 0) + 3;
      if (need(h)) head();
      if (dls.length) { font('normal', 8.5, true); doc.text(dls, dx, y + ls.length * 4.6 + 0.6); }
      font(dls.length ? 'bold' : 'normal', 9.5);
      if (hasDate) doc.text(l.date, L, y);
      doc.text(ls, dx, y);
      font('normal', 9.5);
      doc.text(fmt(l.hours, 2), 146, y, { align: 'right' });
      doc.text(latin(l.rate), 168, y, { align: 'right' });
      doc.text(latin(gbp(l.amount)), R, y, { align: 'right' });
      y += h - 1.5;
      doc.setDrawColor(215); doc.setLineWidth(0.15); doc.line(L, y - 2.2, R, y - 2.2);
      y += 1.5;
    });
    need(26);
    y += 3;
    font('normal', 9.5, true); doc.text('Total hours', 146, y, { align: 'right' });
    font('normal', 9.5); doc.text(fmt(m.hours, 2), R, y, { align: 'right' }); y += 8;
    doc.setDrawColor(60); doc.setLineWidth(0.3); doc.line(120, y - 5.5, R, y - 5.5);
    font('bold', 13); doc.text('Total due', 146, y + 1, { align: 'right' }); doc.text(latin(gbp(m.total)), R, y + 1, { align: 'right' });
    y += 14;
    [['NOTES', m.f.invNotes]].forEach(function (p) {
      if (!p[1]) return;
      font('normal', 9.5);
      var ls = wrapText(p[1], R - L);
      need(ls.length * 4.6 + 12);
      font('bold', 8, true); doc.text(p[0], L, y); y += 5.5;
      font('normal', 9.5); doc.text(ls, L, y); y += ls.length * 4.6 + 6;
    });
    return doc.output('arraybuffer');
  }
  function nextNumber(n) {
    var mm = /^(.*?)(\d+)$/.exec(n);
    if (!mm) return n;
    var next = String(parseInt(mm[2], 10) + 1);
    while (next.length < mm[2].length) next = '0' + next;
    return mm[1] + next;
  }
  $('invDownload').addEventListener('click', function () {
    var m = invoiceModel();
    if (!m.count) return;
    if (!m.f.invNumber) { toast('Give the invoice a number first.'); $('invNumber').focus(); return; }
    var data;
    try { data = buildPdf(m); } catch (e) { toast('The PDF could not be built.'); return; }
    var name = 'invoice-' + m.f.invNumber.replace(/[^A-Za-z0-9_-]+/g, '-') + '.pdf';
    try { saveFile(name, data, 'application/pdf'); }
    catch (e) { toast('Could not save the invoice here.'); return; }
    toast('Invoice ' + m.f.invNumber + ' downloaded');
    var next = nextNumber(m.f.invNumber);
    if (next !== m.f.invNumber) { $('invNumber').value = next; saveInvoiceDetails(); renderInvoice(); }
  });
  INV_FIELDS.forEach(function (f) {
    $(f).addEventListener('input', renderInvoice);
    $(f).addEventListener('change', saveInvoiceDetails);
  });
  ['invDate', 'invDue', 'invStyle'].forEach(function (f) { $(f).addEventListener('change', renderInvoice); });

  /* ---------- data ---------- */
  function start() {
    var due = new Date(); due.setDate(due.getDate() + 14);
    $('invDate').value = dateStr(new Date()); $('invDue').value = dateStr(due);
    resetForm(); renderAll(); renderClock();

    var cfg = window.TIMESHEET_CONFIG;
    if (!cfg || !window.supabase || !window.supabase.createClient) {
      $('status').textContent = 'The page did not load fully. Check your connection and reload.';
      return;
    }
    sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY);
    // The callback must not call Supabase itself, so hand the session on in a new task.
    sb.auth.onAuthStateChange(function (event, session) {
      setTimeout(function () { onSession(session); }, 0);
    });
  }

  /* ---------- sign-in ---------- */
  var channel = null, reloadT = null;
  function show(view) {            // 'signin' | 'app' | 'none'
    $('signin').hidden = view !== 'signin';
    $('app').hidden = view !== 'app';
  }
  function disconnect() {
    db = false; timerLoaded = false; timer = null; entries = [];
    settings = { gbpRate: null, fx: null, fxSource: '', fxUpdatedAt: null };
    invoiceSaved = {};
    if (channel) { sb.removeChannel(channel); channel = null; }
    renderAll(); renderClock(); applySettings(); applyInvoice();
  }
  function onSession(session) {
    var next = session && session.user ? session.user : null;
    if (!next) {
      user = null; disconnect();
      $('accountRow').hidden = true;
      $('signinForm').hidden = false;
      $('signinText').textContent = 'This timesheet is private. Sign in to see and log your time.';
      $('status').textContent = 'Not signed in';
      show('signin');
      return;
    }
    if (user && user.id === next.id) return;          // token refresh for the same person
    user = next;
    $('accountEmail').textContent = user.email || '';
    $('accountRow').hidden = false;
    $('status').textContent = 'Loading your timesheet…';
    sb.from('timesheet_owners').select('user_id').eq('user_id', user.id).maybeSingle().then(check).then(function (row) {
      if (!row) {
        disconnect();
        $('signinForm').hidden = true;
        $('signinText').textContent = 'This account has no timesheet here. Sign out, then sign in with the owner’s account.';
        $('status').textContent = 'No access';
        show('signin');
        return;
      }
      connect();
    }).catch(function () {
      $('status').textContent = 'Your saved time could not be loaded. Reload the page to try again.';
    });
  }
  function reloadSoon() {
    clearTimeout(reloadT);
    reloadT = setTimeout(function () { if (db) loadAll().catch(function () {}); }, 400);
  }
  function connect() {
    db = true;
    show('app');
    renderClock(); renderRatePreview();
    loadAll().then(function () {
      $('status').textContent = 'Saved automatically';
      refreshFx(false);
    }, function () {
      $('status').textContent = 'Your saved time could not be loaded. Reload the page to try again.';
    });
    // Live refresh: changes made in another tab or on another device show up here.
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('timesheet-' + user.id);
    ['timesheet_entries', 'timesheet_settings', 'timesheet_timer'].forEach(function (t) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, reloadSoon);
    });
    channel.subscribe();
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && db) { reloadSoon(); }
  });
  $('signinForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (!sb) return;
    var email = $('signinEmail').value.trim(), password = $('signinPassword').value;
    if (!email || !password) return;
    $('signinBtn').disabled = true; $('signinError').hidden = true;
    sb.auth.signInWithPassword({ email: email, password: password }).then(function (res) {
      $('signinBtn').disabled = false;
      if (res.error) {
        $('signinError').textContent = /invalid/i.test(res.error.message || '')
          ? 'That email and password do not match.' : 'Could not sign in. Check your connection and try again.';
        $('signinError').hidden = false;
        return;
      }
      $('signinPassword').value = '';
    });
  });
  $('signOut').addEventListener('click', function () {
    if (sb) sb.auth.signOut({ scope: 'local' });
  });

  start();
})();
