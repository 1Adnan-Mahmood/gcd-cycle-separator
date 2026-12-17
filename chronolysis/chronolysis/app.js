/* Chronolysis page logic: loading, detection, metrics, charts, overlay and exports. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const MAX_EXPORT = 3000, MAX_OVERLAY = 50;

  /* ───────── Processing engine (Web Worker, with main-thread fallback) ───────── */
  let worker = null, inline = null, lastHeavy = null;
  function startInline() {
    if (!inline) inline = GCDWorkerMain(GCDCoreFactory(), m => setTimeout(() => onMessage(m)));
    worker = null;
  }
  try {
    const src = `const core=(${GCDCoreFactory})();const handle=(${GCDWorkerMain})(core,m=>self.postMessage(m));self.onmessage=e=>handle(e.data);`;
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    worker.onmessage = e => onMessage(e.data);
    worker.onerror = e => { e.preventDefault?.(); startInline(); if (lastHeavy) send(lastHeavy); };
  } catch { startInline(); }
  function send(data) {
    if (['parse', 'separate', 'export'].includes(data.action)) lastHeavy = data;
    if (worker) worker.postMessage(data); else setTimeout(() => inline(data));
  }

  /* ───────── State ───────── */
  let fileName = 'data', currentText = '', headers = [];
  let res = null, selected = 0, mode = 'three', groups = [], previewLimit = 200;
  let busy = false, overlayX = 'time', overlayCurves = null, overlayToken = 0, overlayIdx = [];

  /* ───────── Helpers ───────── */
  const fmt = (x, p = 4) => {
    if (x == null || !Number.isFinite(x)) return '–';
    if (x === 0) return '0';
    const a = Math.abs(x);
    if (Number.isInteger(x) && a < 1e9) return x.toLocaleString();
    if (a >= 1e6 || a < 1e-3) return x.toExponential(2);
    return String(Number(x.toPrecision(p)));
  };
  const int = n => Number(n).toLocaleString();
  function setStatus(msg, kind = 'info') {
    const s = $('status');
    s.hidden = !msg; s.textContent = msg || '';
    s.className = 'status' + (kind === 'info' ? '' : ' ' + kind);
  }
  let toastTimer;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
  }
  function setBusy(on, text = 'Working…') {
    busy = on; $('busy').hidden = !on; $('busyText').textContent = text;
    for (const id of ['copyBtn', 'downloadBtn', 'overlayCopy', 'overlayDownload', 'demo', 'loadPaste', 'copySummary', 'downloadSummary']) $(id).disabled = on;
    if (!on && res) { updateExportSummary(); $('overlayCopy').disabled = $('overlayDownload').disabled = !overlayIdx.length; }
  }
  const baseName = () => (fileName.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'gcd');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  /* ───────── Loading ───────── */
  function load(text, name) {
    if (busy) return;
    currentText = text; fileName = name;
    setBusy(true, 'Reading data…');
    send({ action: 'parse', text, delimiter: $('delimiter').value === 'tab' ? '\t' : $('delimiter').value });
  }
  async function readFile(file) {
    if (!file || busy) return;
    if (file.size > 50 * 1024 * 1024) { setStatus('This file is larger than 50 MB. Export a smaller file or fewer columns.', 'error'); return; }
    try { load(await file.text(), file.name); } catch (e) { setStatus(e.message, 'error'); }
  }
  $('file').onchange = e => { readFile(e.target.files[0]); e.target.value = ''; };
  const drop = $('drop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); readFile(e.dataTransfer.files[0]); };
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { if (!drop.contains(e.target)) { e.preventDefault(); readFile(e.dataTransfer?.files[0]); } });

  $('pasteToggle').onclick = () => {
    const box = $('pasteBox'); box.hidden = !box.hidden;
    $('pasteToggle').setAttribute('aria-expanded', String(!box.hidden));
    if (!box.hidden) $('paste').focus();
  };
  $('loadPaste').onclick = () => { if ($('paste').value.trim()) load($('paste').value, 'pasted-data'); };
  $('delimiter').onchange = () => { if (currentText) load(currentText, fileName); };

  $('demo').onclick = () => {
    // Same layout as Ivium's Result data table: Time /s, I /mA, E /V, with IR drop at each switch and slow fade.
    let text = 'Time /s\tI /mA\tE /V\n', t = 0.2;
    const r3 = x => x.toFixed(3);
    for (let c = 0; c < 40; c++) {
      const fade = 1 - c * 0.004, up = 30, down = Math.round(30 * fade), ir = 0.08 + c * 0.0006;
      for (let i = 0; i < up; i++) text += `${r3(t)}\t${r3(7.33 + Math.sin(i * 7 + c) * 0.02)}\t${r3(0.36 + 0.15 * i / up + 0.003 * Math.sin(i))}\n`, t += 0.2;
      for (let i = 0; i < down; i++) text += `${r3(t)}\t${r3(-8.02 + Math.cos(i * 5 + c) * 0.02)}\t${r3(0.51 - ir - (0.43 - ir) * (i / down) ** 1.6)}\n`, t += 0.2;
    }
    $('delimiter').value = 'auto';
    load(text, 'sample-ivium-gcd.txt');
  };

  /* ───────── Units and mass ───────── */
  const UNIT_LABEL = { uTime: { 1: 's', 0.001: 'ms', 60: 'min', 3600: 'h' }, uCurrent: { 1: 'A', 0.001: 'mA', 0.000001: 'µA', 1e-9: 'nA' }, uPotential: { 1: 'V', 0.001: 'mV' } };
  const units = () => {
    const m = Number($('mass').value) * Number($('massUnit').value), a = Number($('area').value) * Number($('areaUnit').value);
    return { fT: Number($('uTime').value), fI: Number($('uCurrent').value), fV: Number($('uPotential').value), mass: m > 0 ? m : null, area: a > 0 ? a : null }; // g, cm²
  };
  const uLabel = id => UNIT_LABEL[id][Number($(id).value)] || '';
  // Reference electrode: absolute potentials can be shown vs the reference, SHE or RHE (E_RHE = E_SHE + 0.0591·pH at 25 °C).
  function ref() {
    const name = $('refElectrode').selectedOptions[0].text, target = $('refTarget').value;
    const eRef = Number($('refValue').value) || 0, pH = Number($('refPH').value) || 0;
    const offV = target === 'she' ? eRef : target === 'rhe' ? eRef + 0.0591 * pH : 0;
    const label = target === 'she' ? 'vs SHE' : target === 'rhe' ? 'vs RHE' : `vs ${name.replace(/ \(.*\)$/, '')}`;
    return { offV, offFile: offV / (Number($('uPotential').value) || 1), label, target, name };
  }
  function refChanged() {
    const sel = $('refElectrode').value;
    if (sel !== 'custom') $('refValue').value = sel;
    const r = ref();
    $('phLabel').hidden = r.target !== 'rhe';
    $('refSummary').textContent = r.name + (r.target === 'measured' ? '' : ` → ${r.label.replace('vs ', '')}`);
    const show = r.target !== 'measured';
    $('vcCheck').hidden = !show; $('vcCheck').querySelector('input').disabled = !show; $('vcName').textContent = r.label;
    if (res) { refreshMetrics(); drawOverview(); drawCycle(); updateColsSummary(); }
  }
  for (const id of ['refElectrode', 'refTarget']) $(id).onchange = refChanged;
  for (const id of ['refValue', 'refPH']) $(id).oninput = () => { if (id === 'refValue') $('refElectrode').value = [...$('refElectrode').options].some(o => o.value === $('refValue').value) ? $('refValue').value : 'custom'; refChanged(); };
  let currentUnitGuessed = true;
  function guessUnits() {
    const h = i => headers[Number(i)] || '';
    $('uTime').value = String(GCDCore.unitFromHeader('time', h($('time').value)));
    $('uPotential').value = String(GCDCore.unitFromHeader('potential', h($('voltage').value)));
    const fi = $('current').value === '' ? null : GCDCore.unitFromHeader('current', h($('current').value));
    currentUnitGuessed = fi != null;
    $('uCurrent').value = String(fi ?? 1);
    showUnits();
  }
  function renderDetected() {
    if (!headers.length) return;
    const opt = id => $(id).value === '' ? null : headers[Number($(id).value)];
    const items = [['Time', opt('time')], ['Potential', opt('voltage')], ['Current', opt('current')]];
    $('detected').replaceChildren(...items.map(([k, h]) => { const c = el('span', 'col', h || 'none'); c.prepend(el('small', null, k)); return c; }));
  }
  function showUnits() {
    const hasI = $('current').value !== '';
    $('unitsSummary').textContent = hasI && !currentUnitGuessed ? 'current unit not in header: please check' : 'detected from headers';
    renderDetected();
    $('uCurrent').disabled = !hasI;
  }
  for (const id of ['uTime', 'uCurrent', 'uPotential']) $(id).onchange = () => { if (id === 'uCurrent') currentUnitGuessed = true; showUnits(); refreshMetrics(); };
  function massChanged() {
    const u = units();
    $('normNote').textContent = u.mass ? 'Per gram: F/g, C/g, Wh/kg, W/kg.' : u.area ? 'Per area: mF/cm², mC/cm², µWh/cm², mW/cm².' : 'Mass gives F/g and Wh/kg; area alone gives mF/cm² and µWh/cm². With neither, energy and power density are not shown.';
    $('stepMass').classList.toggle('done', !!(u.mass || u.area));
    refreshMetrics();
  }
  $('mass').oninput = $('area').oninput = massChanged; $('massUnit').onchange = $('areaUnit').onchange = massChanged;

  /* ───────── Detection ───────── */
  const numOrNull = id => $(id).value === '' ? null : Number($(id).value);
  function runDetection() {
    if (busy || !headers.length) return;
    const t = Number($('time').value), v = Number($('voltage').value);
    const c = $('current').value === '' ? null : Number($('current').value);
    if (t === v) { setStatus('Time and potential must be different columns.', 'error'); return; }
    if (c != null && (c === t || c === v)) { setStatus('The current column must differ from time and potential.', 'error'); return; }
    setBusy(true, 'Separating cycles…');
    send({ action: 'separate', timeColumn: t, voltageColumn: v, currentColumn: c, method: c == null ? 'potential' : 'current', windowMin: numOrNull('windowMin'), windowMax: numOrNull('windowMax'), eStep: numOrNull('eStep') });
  }
  // One rule: the boundary is the discharge minimum. With a current column it is located from the
  // current switch (exact); without one, from the potential trace. Window limits apply to the latter.
  function syncMethodUI() { $('potentialOptions').hidden = $('current').value !== ''; }
  $('time').onchange = $('voltage').onchange = () => { guessUnits(); runDetection(); };
  $('current').onchange = () => { guessUnits(); syncMethodUI(); runDetection(); };
  for (const id of ['windowMin', 'windowMax', 'eStep']) $(id).onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); runDetection(); } };
  for (const id of ['windowMin', 'windowMax', 'eStep']) $(id).onchange = runDetection;
  $('expected').onchange = () => { if (res) statusFor(res); };

  /* ───────── Worker messages ───────── */
  function onMessage(d) {
    if (d.type === 'error') {
      setBusy(false); setStatus(d.message, 'error');
      if (d.action === 'parse') { headers = []; lock(true); }
      return;
    }
    if (d.type === 'parsed') return onParsed(d);
    if (d.type === 'result') return onResult(d);
    if (d.type === 'trace') { if (d.token === traceToken) { runTrace = d; drawOverview(); } return; }
    if (d.type === 'cycle') { if (res && d.index === selected) drawCycle(d.points); return; }
    if (d.type === 'overlay') { if (d.token === overlayToken) { overlayCurves = d.curves; drawOverlay(); } return; }
    if (d.type === 'preview') return renderPreview(d);
    if (d.type === 'export') { setBusy(false); return deliver(d.copy ? d.text : d.blob, d.file, d.copy, d.label); }
  }

  function lock(on) {
    for (const id of ['stepColumns', 'stepMass']) $(id).classList.toggle('locked', on);
    $('stepLoad').classList.toggle('done', !on);
    $('time').disabled = $('voltage').disabled = $('current').disabled = on;
  }

  function onParsed(d) {
    headers = d.headers;
    const ex = d.example || [];
    const opt = (h, i) => new Option(ex[i] != null && ex[i] !== '' ? `${h}  —  e.g. ${ex[i]}` : h, String(i));
    $('time').replaceChildren(...headers.map(opt));
    $('voltage').replaceChildren(...headers.map(opt));
    $('current').replaceChildren(new Option('None', ''), ...headers.map(opt));
    $('time').value = String(d.guess.time); $('voltage').value = String(d.guess.voltage);
    $('current').value = d.guess.current == null ? '' : String(d.guess.current);
    syncMethodUI(); guessUnits(); lock(false);
    const info = $('fileInfo');
    info.hidden = false; info.replaceChildren(el('b', null, fileName), document.createElement('br'),
      `${int(d.count)} rows · ${headers.length} columns · ${d.delimiterName}`);
    if (d.skippedBefore > 0) info.append(el('span', 'note', `Skipped ${int(d.skippedBefore)} header line${d.skippedBefore > 1 ? 's' : ''}.`));
    setBusy(false);
    runDetection();
  }

  function onResult(d) {
    setBusy(false);
    const prev = res; res = d;
    $('stepColumns').classList.add('done');
    const n = d.cycles.length;
    groups = GCDCore.makeBatches(n, MAX_EXPORT);
    selected = d.baseIndex;
    $('emptyState').hidden = true; $('results').hidden = false;
    let saved = null; try { saved = localStorage.getItem('chronolysis.view'); } catch { saved = null; }
    if (saved === 'results' || saved === 'raw') setView(saved, false); else { $('viewChooser').hidden = false; $('viewBar').hidden = true; delete $('results').dataset.view; $('jump').hidden = true; }
    $('cycleOf').textContent = `of ${int(n)}`;
    for (const id of ['cycleInput', 'exportStart', 'rangeFrom', 'rangeTo']) $(id).max = n;
    $('rangeFrom').value = 1; $('rangeTo').value = Math.min(n, 10);
    $('groupSelect').replaceChildren(...groups.map((g, i) => new Option(groups.length > 1 ? `${i + 1}: cycles ${int(g.from + 1)}–${int(g.to)}` : `Cycles 1–${int(g.to)}`, String(i))));
    $('groupLabel').style.display = groups.length > 1 ? '' : 'none';
    for (const cb of $('fieldChecks').querySelectorAll('input')) if (cb.value === 'i' || cb.value === 'q') { cb.disabled = !d.hasCurrent; if (!d.hasCurrent) cb.checked = false; else if (cb.value === 'i' && (!prev || !prev.hasCurrent)) cb.checked = true; }
    updateColsSummary();
    $('overlayAxis').querySelector('[data-x=capacity]').disabled = !d.hasCurrent;
    if (!d.hasCurrent) setOverlayX('time');
    statusFor(d);
    $('cycleDetected').textContent = `${int(n)} cycle${n === 1 ? '' : 's'} detected`;
    buildMetricOptions();
    if (!prev || prev.cycles.length !== n || !$('overlayList').value.trim()) applyPreset(n <= 10 ? 'all' : 'spread');
    else updateOverlay();
    selectCycle(selected);
    resultsLimit = 200; ranges.run = ranges.stab = null; syncRanges();
    buildColPicker(); renderKpis(); drawOverview(); renderResultsTable(); csAdvice();
  }
  function statusFor(d) {
    const n = d.cycles.length, msgs = [];
    let kind = 'info';
    if (n === 1) { msgs.push(d.method === 'current' ? 'No discharge minimum followed by a new charge was found. Check the current column.' : 'No cycle boundaries were found. Check the potential column, or select a current column.'); kind = 'warn'; }
    else msgs.push(`${int(n)} cycles · ${int(d.count)} points.`);
    const expected = numOrNull('expected');
    if (expected != null && expected !== n) { msgs.push(`Expected ${int(expected)}.`); kind = 'warn'; }
    else if (expected != null) msgs.push('Matches the expected count.');
    if (d.skipped) { msgs.push(`${int(d.skipped)} non-numeric rows skipped.`); kind = 'warn'; }
    if (!d.monotonic) { msgs.push('Time is not always increasing; charts use point number.'); kind = 'warn'; }
    if (d.hasCurrent && !currentUnitGuessed) { msgs.push('Current unit not found in the header: check it in step 2.'); kind = 'warn'; }
    setStatus(msgs.join(' '), kind);
  }

  /* ───────── Derived metrics ───────── */
  // Each metric returns a value for cycle k in display units, using units() and the raw summary.
  // Calculation settings (step 4). Defaults follow Saleem et al. 2024, Eqs. (6)–(9) and (13)–(15).
  const calc = () => ({ cell: $('cellType').value, method: $('csMethod').value, dv: $('dvBasis').value });
  function eqSummary() {
    const c = calc();
    $('eqSummary').textContent = `${c.method === 'area' ? 'Eq. 7 area' : 'linear'} · ${c.cell === 'device' ? 'device ×4' : '3-electrode'}`;
  }
  for (const id of ['cellType', 'csMethod', 'dvBasis']) $(id).onchange = () => { eqSummary(); refreshMetrics(); };
  eqSummary();

  function metricDefs() {
    const s = res.summary, u = units(), m = u.mass, b = res.baseIndex, q = s.hasCharge, c = calc(), R = ref(), eU = `${uLabel('uPotential')} ${R.label}`, o = R.offFile;
    const Qd = k => s.qDischarge[k] * u.fI * u.fT, Qc = k => s.qCharge[k] * u.fI * u.fT;          // C
    const Ed = k => s.eDischarge[k] * u.fI * u.fV * u.fT, Ec = k => s.eCharge[k] * u.fI * u.fV * u.fT; // J
    const td = k => s.tDischarge[k] * u.fT, tc = k => s.tCharge[k] * u.fT;
    const pos = x => x > 0 ? x : NaN;
    const scaled = (fn, unit, small) => { const ref = Math.abs(fn(b)); return ref > 0 && ref < 0.1 ? [k => fn(k) * 1000, small] : [fn, unit]; };
    // Paper equations. ΔV: discharge window after the IR drop, or the full window including it.
    const dV = k => ((c.dv === 'full' ? s.vEndCharge[k] : s.vAfterIR[k]) - s.vEnd[k]) * u.fV;          // V
    const Id = k => s.iDis[k] * u.fI;                                                                   // A
    const area = k => s.area[k] * u.fV * u.fT;                                                          // V·s, ∫(E − E_end) dt
    const Ccell = k => c.method === 'area' ? 2 * Id(k) * area(k) / pos(dV(k)) ** 2 : Id(k) * td(k) / pos(dV(k)); // F (Eq. 7 or I·Δt/ΔV)
    const fac = m && c.cell === 'device' ? 4 : 1;                                                       // Eq. 13 factor
    // Normalisation: per gram if a mass is given, else per cm² if an area is given, else absolute (no densities).
    const A = !m && u.area ? u.area : null;
    const [csV, csU] = m ? [k => fac * Ccell(k) / m, 'F/g'] : A ? [k => Ccell(k) / A * 1000, 'mF/cm²'] : scaled(Ccell, 'F', 'mF');
    const [qsV, qsU] = m ? [k => csV(k) * dV(k), 'C/g'] : A ? [k => Ccell(k) * dV(k) / A * 1000, 'mC/cm²'] : scaled(k => Ccell(k) * dV(k), 'C', 'mC'); // Eq. 6
    const [eV, eUnit] = m ? [k => csV(k) * dV(k) ** 2 / 7.2, 'Wh/kg'] : A ? [k => Ccell(k) / A * dV(k) ** 2 / 7.2 * 1000, 'µWh/cm²'] : [null, '']; // Eq. 14
    const [pV, pU] = m ? [k => 3600 * eV(k) / pos(td(k)), 'W/kg'] : A ? [k => Ccell(k) / A * dV(k) ** 2 / 2 / pos(td(k)) * 1000, 'mW/cm²'] : [null, '']; // Eq. 15
    const capPerC = m ? 1 / 3.6 / m : A ? 1000 / 3.6 / A : (Math.abs(Qd(b) / 3.6) < 0.1 ? 1000 / 3.6 : 1 / 3.6);
    const capU = m ? 'mAh/g' : A ? 'µAh/cm²' : (Math.abs(Qd(b) / 3.6) < 0.1 ? 'µAh' : 'mAh'), capV = k => Qd(k) * capPerC;
    const sp = m ? 'Specific ' : A ? 'Areal ' : '';
    const defs = {
      cs: { q: 1, name: m ? 'Specific capacitance Cs' : A ? 'Areal capacitance' : 'Capacitance', unit: csU, v: csV },
      qs: { q: 1, name: m ? 'Specific capacity Qs' : A ? 'Areal capacity' : 'Capacity Q = C·ΔV', unit: qsU, v: qsV },
      csRet: { q: 1, name: 'Capacitance retention', unit: '%', v: k => csV(k) / pos(csV(b)) * 100 },
      eta: { q: 1, name: 'Coulombic efficiency η (time)', unit: '%', v: k => td(k) / pos(tc(k)) * 100 },
      ce: { q: 1, name: 'Coulombic efficiency (charge)', unit: '%', v: k => Qd(k) / pos(Qc(k)) * 100 },
      e14: eV ? { q: 1, name: m ? 'Energy density' : 'Areal energy density', unit: eUnit, v: eV } : null,
      p15: pV ? { q: 1, name: m ? 'Power density' : 'Areal power density', unit: pU, v: pV } : null,
      ir: { q: 1, name: 'IR drop', unit: 'mV', v: k => s.irDrop[k] * u.fV * 1000 },
      esr: { q: 1, name: 'ESR', unit: 'Ω', v: k => s.irDrop[k] * u.fV / pos(s.dI[k] * u.fI) },
      dV: { q: 1, name: 'ΔV used', unit: 'V', v: dV },
      areaV: { q: 1, name: 'Area ∫V dt', unit: 'V·s', v: area },
      r2: { q: 1, name: 'Discharge linearity R²', unit: '–', v: k => s.r2[k] },
      iDis: { q: 1, name: 'Discharge current', unit: 'mA', v: k => Id(k) * 1000 },
      im: m ? { q: 1, name: 'Current density Im', unit: 'A/g', v: k => Id(k) / m } : A ? { q: 1, name: 'Current density', unit: 'mA/cm²', v: k => Id(k) / A * 1000 } : null,
      cap: { q: 1, name: sp + 'discharge capacity (coulometric)', unit: capU, v: capV, perC: capPerC },
      capRet: { q: 1, name: 'Capacity retention (charge)', unit: '%', v: k => Qd(k) / pos(Qd(b)) * 100 },
      eEff: { q: 1, name: 'Energy efficiency', unit: '%', v: k => (Ed(k) + R.offV * Qd(k)) / pos(Ec(k) + R.offV * Qc(k)) * 100 },
      meanV: { q: 1, name: 'Mean discharge potential', unit: `V ${R.label}`, v: k => Ed(k) / pos(Qd(k)) + R.offV },
      vEndCharge: { q: 1, name: 'E at end of charge', unit: eU, v: k => s.vEndCharge[k] + o },
      vAfterIR: { q: 1, name: 'E after IR drop', unit: eU, v: k => s.vAfterIR[k] + o },
      tRet: { q: 0, name: 'Discharge-time retention', unit: '%', v: k => s.tDischarge[k] / pos(s.tDischarge[b]) * 100 },
      tEff: { q: 0, name: 't_d / t_c', unit: '%', v: k => s.efficiency[k] },
      td: { name: 'Discharge time', unit: 's', v: td },
      tc: { name: 'Charge time', unit: 's', v: tc },
      vMax: { name: 'Peak potential', unit: eU, v: k => s.vMax[k] + o },
      vMin: { name: 'Minimum potential', unit: eU, v: k => s.vMin[k] + o },
      tStart: { name: 'Start time', unit: 's', v: k => s.tStart[k] * u.fT },
      tEnd: { name: 'End time', unit: 's', v: k => s.tEnd[k] * u.fT },
    };
    for (const k of Object.keys(defs)) if (!defs[k] || (defs[k].q === 1 && !q) || (defs[k].q === 0 && q)) delete defs[k];
    return defs;
  }
  function buildMetricOptions() {
    const keep = $('metric').value, defs = metricDefs(), keys = Object.keys(defs).filter(k => !['tStart', 'tEnd'].includes(k));
    $('metric').replaceChildren(...keys.map(k => new Option(`${defs[k].name} (${defs[k].unit})`, k)));
    $('metric').value = keys.includes(keep) ? keep : keys[0];
  }
  function completeCycles() { const s = res.summary, out = []; for (let k = 0; k < s.edge.length; k++) if (!s.edge[k]) out.push(k); return out.length ? out : [0]; }
  // Recommend a Cs method from how straight the discharge curves are (mean R² of complete cycles).
  function csAdvice() {
    const box = $('csHint');
    if (!res || !res.summary.hasCharge) { box.hidden = true; return; }
    const r2 = completeCycles().map(k => res.summary.r2[k]).filter(Number.isFinite);
    if (!r2.length) { box.hidden = true; return; }
    const m = r2.reduce((a, b) => a + b, 0) / r2.length, straight = m >= 0.99, chosen = $('csMethod').value;
    box.hidden = false;
    box.classList.toggle('warn', !straight && chosen === 'linear');
    box.innerHTML = straight
      ? `Your discharge curves are nearly straight (mean R² = ${fmt(m, 4)}). Both methods give almost the same Cs; the straight-line formula is fine.`
      : `Your discharge curves are curved (mean R² = ${fmt(m, 3)}). Use the <b>area method (Eq. 7)</b>${chosen === 'linear' ? '; the straight-line formula will misjudge Cs here' : ''}.`;
  }
  function refreshMetrics() {
    if (!res) return;
    csAdvice();
    buildMetricOptions(); renderKpis(); renderMetrics(); drawStability(); drawOverlay(); buildColPicker(); renderResultsTable(); updateExportSummary();
  }

  function renderKpis() {
    const d = metricDefs(), done = completeCycles(), last = done.at(-1), b = res.baseIndex, n = res.cycles.length;
    const mean = key => { let s = 0, c = 0; for (const k of done) { const v = d[key].v(k); if (Number.isFinite(v)) { s += v; c++; } } return c ? s / c : NaN; };
    const cards = [
      { label: 'Cycles', value: int(n), sub: 'split at each discharge minimum', accent: '#12223a' },
      d.csRet
        ? { label: 'Capacitance retention', value: fmt(d.csRet.v(last), 4), unit: '%', sub: `cycle ${int(last + 1)} vs ${int(b + 1)}`, metric: 'csRet', accent: '#3c6df0' }
        : { label: 'Discharge-time retention', value: fmt(d.tRet.v(last), 4), unit: '%', sub: `cycle ${int(last + 1)} vs ${int(b + 1)}`, metric: 'tRet', accent: '#3c6df0' },
      d.eta
        ? { label: 'Coulombic efficiency η', value: fmt(mean('eta'), 4), unit: '%', sub: `Δt_d/Δt_c, mean of ${int(done.length)} cycles`, metric: 'eta', accent: '#2f9e5b' }
        : { label: 't_d / t_c', value: fmt(mean('tEff'), 4), unit: '%', sub: `mean of ${int(done.length)} cycles`, metric: 'tEff', accent: '#2f9e5b' },
      d.cs
        ? { label: d.cs.name, value: fmt(d.cs.v(b), 4), unit: d.cs.unit, sub: `cycle ${int(b + 1)} · ${calc().method === 'area' ? 'Eq. 7, area' : 'linear'}${units().mass || units().area ? '' : ' · add mass or area'}`, metric: 'cs', accent: '#d08916' }
        : { label: 'Discharge time', value: fmt(d.td.v(b), 4), unit: 's', sub: `cycle ${int(b + 1)}`, metric: 'td', accent: '#d08916' },
    ];
    $('kpis').replaceChildren(...cards.map(c => {
      const card = el(c.metric ? 'button' : 'div', 'kpi');
      card.style.setProperty('--accent', c.accent);
      if (c.metric) { card.type = 'button'; card.title = 'Plot this across cycles'; card.onclick = () => { $('metric').value = c.metric; if ($('results').dataset.view !== 'results') setView('results'); drawStability(); $('stability').scrollIntoView({ behavior: 'smooth', block: 'start' }); }; }
      const v = el('span', 'k-value', c.value); if (c.unit) v.append(el('small', null, c.unit));
      card.append(el('span', 'k-label', c.label), v, el('span', 'k-sub', c.sub));
      return card;
    }));
  }

  /* ───────── Views: results per cycle, or raw data ───────── */
  function setView(v, remember = true) {
    $('results').dataset.view = v;
    $('viewChooser').hidden = true; $('viewBar').hidden = false; $('jump').hidden = false;
    for (const b of $('viewBar').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.view === v));
    for (const a of document.querySelectorAll('#jump a')) a.hidden = a.dataset.v !== v && a.dataset.v !== 'both';
    if (remember) try { localStorage.setItem('chronolysis.view', v); } catch { /* ignore */ }
    requestAnimationFrame(() => { drawOverview(); drawCycle(); drawOverlay(); drawStability(); drawTrends(); markSelectedRow(); });
  }
  for (const b of document.querySelectorAll('#viewChooser .choice, #viewBar button')) b.onclick = () => setView(b.dataset.view);

  /* ───────── Charts ───────── */
  function niceTicks(lo, hi, count = 5) {
    if (!(hi > lo)) hi = lo + 1;
    const raw = (hi - lo) / count, mag = 10 ** Math.floor(Math.log10(raw)), r = raw / mag;
    const step = (r >= 5 ? 10 : r >= 2 ? 5 : r >= 1 ? 2 : 1) * mag, ticks = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
    return ticks;
  }
  function prepare(canvas) {
    if (!canvas.dataset.h) canvas.dataset.h = canvas.getAttribute('height');
    const h = Number(canvas.dataset.h), w = canvas.clientWidth || canvas.parentElement.clientWidth, dpr = window.devicePixelRatio || 1;
    canvas.style.height = h + 'px';
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }
  function frame(ctx, w, h, xlo, xhi, ylo, yhi, { xlabel = '', ylabel = '', intX = false, mr = 14 } = {}) {
    const m = { l: 60, r: mr, t: 10, b: 38 }, pw = w - m.l - m.r, ph = h - m.t - m.b;
    if (!(xhi > xlo)) xhi = xlo + 1;
    if (!(yhi > ylo)) { const p = Math.abs(ylo) * 0.05 || 0.5; ylo -= p; yhi += p; }
    const X = x => m.l + (x - xlo) / (xhi - xlo) * pw, Y = y => m.t + (yhi - y) / (yhi - ylo) * ph;
    ctx.font = '11px Inter, system-ui, sans-serif'; ctx.lineWidth = 1;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const v of niceTicks(ylo, yhi, 5)) {
      if (v < ylo || v > yhi) continue;
      ctx.strokeStyle = '#edf1f6'; ctx.beginPath(); ctx.moveTo(m.l, Y(v)); ctx.lineTo(w - m.r, Y(v)); ctx.stroke();
      ctx.fillStyle = '#6e8098'; ctx.fillText(fmt(v), m.l - 7, Y(v));
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const v of niceTicks(xlo, xhi, Math.max(3, Math.floor(pw / 110)))) {
      if (v < xlo || v > xhi || (intX && !Number.isInteger(v))) continue;
      ctx.strokeStyle = '#edf1f6'; ctx.beginPath(); ctx.moveTo(X(v), m.t); ctx.lineTo(X(v), h - m.b); ctx.stroke();
      ctx.fillStyle = '#6e8098'; ctx.fillText(fmt(v), X(v), h - m.b + 6);
    }
    ctx.strokeStyle = '#cfd9e5'; ctx.strokeRect(m.l + .5, m.t + .5, pw - 1, ph - 1);
    ctx.fillStyle = '#445873'; ctx.font = '600 11px Inter, system-ui, sans-serif';
    ctx.fillText(xlabel, m.l + pw / 2, h - 15);
    ctx.save(); ctx.translate(13, m.t + ph / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(ylabel, 0, -6); ctx.restore();
    return { X, Y, m, pw, ph, invX: px => xlo + (px - m.l) / pw * (xhi - xlo) };
  }
  function clip(ctx, f) { ctx.save(); ctx.beginPath(); ctx.rect(f.m.l, f.m.t, f.pw, f.ph); ctx.clip(); }
  function tracePath(ctx, pts, X, Y) {
    const up = new Path2D(), down = new Path2D();
    for (let j = 1; j < pts.length; j++) {
      const p = pts[j - 1], q = pts[j], path = q[1] >= p[1] ? up : down;
      path.moveTo(X(p[0]), Y(p[1])); path.lineTo(X(q[0]), Y(q[1]));
    }
    ctx.lineWidth = 1.7; ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = '#0b7f8c'; ctx.stroke(up);
    ctx.strokeStyle = '#d08916'; ctx.stroke(down);
  }
  const eLabel = () => `E (${uLabel('uPotential')} ${ref().label})`;

  const useTime = () => res && res.monotonic;
  const cycleX = i => {
    const s = res.summary;
    if (useTime()) return [s.tStart[i], i + 1 < s.tStart.length ? s.tStart[i + 1] : res.sample.at(-1)[1]];
    return [res.cycles[i].start, res.cycles[i].end - 1];
  };
  /* Cycle ranges for the run and stability charts: null = all cycles; else [from, to) 0-based. */
  const ranges = { run: null, stab: null };
  let runTrace = null, traceToken = 0;
  const rangeOf = key => ranges[key] || [0, res.cycles.length];
  function syncRanges() {
    for (const box of document.querySelectorAll('.range')) {
      const [a, b] = rangeOf(box.dataset.chart), n = res.cycles.length;
      const f = box.querySelector('.rFrom'), t = box.querySelector('.rTo');
      f.max = t.max = n; f.value = a + 1; t.value = b;
      box.querySelector('.rAll').disabled = !ranges[box.dataset.chart];
    }
  }
  function setRange(key, a, b) {
    const n = res.cycles.length;
    a = Math.max(0, Math.min(n - 1, a)); b = Math.max(a + 1, Math.min(n, b));
    ranges[key] = a === 0 && b === n ? null : [a, b];
    syncRanges();
    if (key === 'run') {
      runTrace = null;
      if (ranges.run) { traceToken++; send({ action: 'trace', from: a, to: b, token: traceToken }); }
      drawOverview();
    } else drawStability();
  }
  for (const box of document.querySelectorAll('.range')) {
    const key = box.dataset.chart, f = box.querySelector('.rFrom'), t = box.querySelector('.rTo');
    const apply = () => { if (!res) return; const a = Number(f.value), b = Number(t.value); if (Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= a) setRange(key, a - 1, b); else syncRanges(); };
    f.onchange = t.onchange = apply;
    box.querySelector('.rAll').onclick = () => { if (res) setRange(key, 0, res.cycles.length); };
  }

  let overviewMap = null;
  function drawOverview() {
    if (!res) return;
    const { ctx, w, h } = prepare($('overview'));
    const [ra, rb] = rangeOf('run');
    const src = ranges.run ? (runTrace && runTrace.from === ra && runTrace.to === rb ? runTrace.sample : null) : res.sample;
    if (!src) return;
    const off = ref().offFile, pts = src.map(([i, t, v]) => [useTime() ? t : i, v + off]);
    let ylo = Infinity, yhi = -Infinity;
    for (const p of pts) { if (p[1] < ylo) ylo = p[1]; if (p[1] > yhi) yhi = p[1]; }
    const pad = (yhi - ylo) * 0.06; ylo -= pad; yhi += pad;
    const f = frame(ctx, w, h, pts[0][0], pts.at(-1)[0], ylo, yhi, { xlabel: useTime() ? `Time (${uLabel('uTime')})` : 'Point number', ylabel: eLabel() });
    overviewMap = f;
    clip(ctx, f);
    const [a, b] = cycleX(selected);
    ctx.fillStyle = 'rgba(60,109,240,.10)'; ctx.fillRect(f.X(a), f.m.t, Math.max(2, f.X(b) - f.X(a)), f.ph);
    const n = rb - ra, dense = n > f.pw / 6;
    if (n > 1 && !dense) {
      ctx.strokeStyle = '#8aa0bb'; ctx.setLineDash([3, 4]); ctx.lineWidth = 1; ctx.beginPath();
      for (let i = ra + 1; i < rb; i++) { const x = Math.round(f.X(cycleX(i)[0])) + .5; ctx.moveTo(x, f.m.t); ctx.lineTo(x, f.m.t + f.ph); }
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (dense) {
      const cols = new Map();
      for (const [x, y] of pts) { const c = Math.round(f.X(x)); const e = cols.get(c); if (!e) cols.set(c, [y, y]); else { if (y < e[0]) e[0] = y; if (y > e[1]) e[1] = y; } }
      ctx.strokeStyle = 'rgba(11,127,140,.55)'; ctx.lineWidth = 1; ctx.beginPath();
      for (const [c, [lo, hi]] of cols) { ctx.moveTo(c + .5, f.Y(lo)); ctx.lineTo(c + .5, f.Y(hi) - .5); }
      ctx.stroke();
    } else tracePath(ctx, pts, f.X, f.Y);
    const sx = (f.X(a) + f.X(b)) / 2;
    ctx.strokeStyle = '#3c6df0'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(sx, f.m.t); ctx.lineTo(sx, f.m.t + f.ph); ctx.stroke();
    ctx.fillStyle = '#3c6df0'; ctx.beginPath(); ctx.moveTo(sx - 6, f.m.t); ctx.lineTo(sx + 6, f.m.t); ctx.lineTo(sx, f.m.t + 8); ctx.fill();
    ctx.restore();
    $('overviewNote').textContent = (dense ? 'Showing the potential envelope (too many cycles to draw one by one). ' : '') + 'Click to open a cycle; set a cycle range to zoom.';
  }
  $('overview').onclick = e => {
    if (!res || !overviewMap) return;
    const x = overviewMap.invX(e.clientX - e.currentTarget.getBoundingClientRect().left);
    let lo = 0, hi = res.cycles.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (cycleX(mid)[0] <= x) lo = mid; else hi = mid - 1; }
    selectCycle(lo);
  };

  let cyclePoints = null;
  function drawCycle(points) {
    cyclePoints = points || cyclePoints;
    const { ctx, w, h } = prepare($('cycleChart'));
    if (!cyclePoints || !cyclePoints.length) return;
    const off = ref().offFile, pts = cyclePoints.filter(p => !p[4]).map(p => [p[0] * units().fT, p[1] + off]);
    let ylo = Infinity, yhi = -Infinity, peak = 0;
    pts.forEach((p, i) => { if (p[1] < ylo) ylo = p[1]; if (p[1] > yhi) { yhi = p[1]; peak = i; } });
    const pad = (yhi - ylo) * 0.08; ylo -= pad; yhi += pad;
    const f = frame(ctx, w, h, 0, pts.at(-1)[0] || 1, ylo, yhi, { xlabel: 'Time from cycle start (s)', ylabel: eLabel() });
    tracePath(ctx, pts, f.X, f.Y);
    for (const [i, c] of [[0, '#0b7f8c'], [peak, '#12223a'], [pts.length - 1, '#d08916']]) {
      ctx.beginPath(); ctx.arc(f.X(pts[i][0]), f.Y(pts[i][1]), 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = c; ctx.stroke();
    }
  }

  // Sequential palette: early cycles blue → late cycles red.
  const RAMP = ['#2a3f97', '#1f78b4', '#0b8c8c', '#4ea33a', '#e0a31c', '#d0471f'];
  function rampColor(t) {
    const x = Math.max(0, Math.min(1, t)) * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x)), f = x - i;
    const c = j => parseInt(RAMP[i + j].slice(1), 16), a = c(0), b = c(1);
    const mix = s => Math.round(((a >> s) & 255) * (1 - f) + ((b >> s) & 255) * f);
    return `rgb(${mix(16)},${mix(8)},${mix(0)})`;
  }
  function drawOverlay() {
    if (!res) return;
    const { ctx, w, h } = prepare($('overlayChart'));
    const legend = $('overlayLegend');
    if (!overlayCurves || !overlayCurves.length) { legend.replaceChildren(); return; }
    const u = units(), capMode = overlayX === 'capacity' && res.hasCurrent;
    const capDef = metricDefs().cap, capU = capDef?.unit || 'mAh', qScale = u.fI * u.fT * (capDef?.perC ?? 1 / 3.6);
    const xOf = p => capMode ? p[2] * qScale : p[0] * u.fT;
    let xhi = 0, ylo = Infinity, yhi = -Infinity;
    const off = ref().offFile;
    for (const c of overlayCurves) for (const p of c.points) { xhi = Math.max(xhi, xOf(p)); ylo = Math.min(ylo, p[1] + off); yhi = Math.max(yhi, p[1] + off); }
    const pad = (yhi - ylo) * 0.06; ylo -= pad; yhi += pad;
    const f = frame(ctx, w, h, 0, xhi || 1, ylo, yhi, { xlabel: capMode ? `${u.mass ? 'Specific capacity' : u.area ? 'Areal capacity' : 'Capacity'} (${capU})` : 'Time from cycle start (s)', ylabel: eLabel() });
    clip(ctx, f);
    const N = overlayCurves.length;
    overlayCurves.forEach((c, i) => {
      ctx.strokeStyle = rampColor(N === 1 ? 0 : i / (N - 1)); ctx.lineWidth = N > 20 ? 1.2 : 1.8; ctx.lineJoin = 'round';
      ctx.beginPath();
      c.points.forEach((p, j) => { const x = f.X(xOf(p)), y = f.Y(p[1] + off); (j === 0 || (capMode && p[4])) ? ctx.moveTo(x, y) : ctx.lineTo(x, y); });
      ctx.stroke();
    });
    ctx.restore();
    if (N <= 12) legend.replaceChildren(...overlayCurves.map((c, i) => { const s = el('span'); const sw = el('i'); sw.style.background = rampColor(N === 1 ? 0 : i / (N - 1)); s.append(sw, `Cycle ${int(c.index + 1)}`); return s; }));
    else {
      const ramp = el('i', 'ramp'); ramp.style.background = `linear-gradient(90deg, ${RAMP.join(',')})`;
      legend.replaceChildren(el('span', null, `Cycle ${int(overlayCurves[0].index + 1)}`), ramp, el('span', null, `Cycle ${int(overlayCurves.at(-1).index + 1)}`), el('span', 'muted', `(${N} cycles)`));
    }
  }

  /* Key trends: small charts of the most-used quantities for the selected cycles, plus a Ragone plot. */
  const CS_FIG = (() => {
    const ax = `<path d="M30 14V145H250" class="ax"/><text x="22" y="20" class="al" text-anchor="end">E</text><text x="250" y="141" class="al" text-anchor="end">t</text>`;
    const dv = (x, y1, y2) => `<path d="M${x} ${y1}V${y2}" class="dim" marker-start="url(#ah)" marker-end="url(#ah)"/><text x="${x + 5}" y="${(y1 + y2) / 2 + 4}" class="lb">ΔV</text>`;
    const defs = `<defs><marker id="ah" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z" fill="#445873"/></marker></defs>`;
    const panel = (title, tag, body, eq, rule) => `<figure class="csfig"><svg viewBox="0 0 270 172" role="img" aria-label="${title}">${defs}${ax}${body}</svg><figcaption><b>${title}</b> <span class="tag">${tag}</span><br>${eq}<br><span class="cs-when">${rule}</span></figcaption></figure>`;
    const lin = panel('Straight discharge', 'EDLC, carbon', `
      <path d="M32 140L128 30" class="ch"/><path d="M128 30V46" class="ir"/><path d="M128 46L222 140" class="dc"/>
      <path d="M128 140H222" class="ref"/>
      <text x="134" y="40" class="lb irl">IR drop</text>
      <path d="M128 158H222" class="dim" marker-start="url(#ah)" marker-end="url(#ah)"/><text x="175" y="169" class="lb" text-anchor="middle">Δt</text>
      ${dv(234, 46, 140)}
      <text x="170" y="86" class="lb slope">one slope</text>`,
      'C<sub>s</sub> = I·Δt / (m·ΔV)', 'Use when discharge R² ≥ 0.99');
    const cur = panel('Curved discharge', 'pseudo- / battery-type', `
      <path d="M32 140C44 96 58 86 78 80S108 70 118 30" class="ch"/><path d="M118 30V46" class="ir"/>
      <path d="M118 46C128 72 140 82 162 88S206 100 224 140L118 140Z" class="area"/>
      <path d="M118 46C128 72 140 82 162 88S206 100 224 140" class="dc"/>
      <path d="M118 140H224" class="ref"/>
      <text x="124" y="40" class="lb irl">IR drop</text>
      <text x="160" y="122" class="lb" text-anchor="middle">∫V dt</text>
      <text x="178" y="80" class="lb slope">plateau</text>
      ${dv(236, 46, 140)}`,
      'C<sub>s</sub> = 2·I<sub>m</sub>·∫V dt / ΔV² (Eq. 7)', 'Use when discharge R² &lt; 0.99');
    return `<div class="csfigs">${lin}${cur}</div><p class="figkey"><span class="k ch"></span>charge <span class="k dc"></span>discharge <span class="k ir"></span>IR drop (ΔV starts after it) <span class="k area"></span>area used by Eq. 7</p>`;
  })();
  const TRENDS = [['cs'], ['ir'], ['e14'], ['p15'], ['eta'], ['ragone'], ['csRet'], ['esr'], ['td']];
  function drawTrends() {
    const grid = $('trendGrid');
    if (!res || !grid || $('results').dataset.view !== 'results') return;
    const d = metricDefs(), idx = scopeIndices().filter(k => !res.summary.edge[k] || scopeIndices().length <= 20);
    const combo = d.cs && d.ir;
    const tiles = (combo ? ['csir'] : []).concat(TRENDS.map(([k]) => k).filter(k => !(combo && (k === 'cs' || k === 'ir')) && (k === 'ragone' ? d.e14 && d.p15 : d[k])).slice(0, 6));
    if (grid.dataset.keys !== tiles.join()) {
      grid.dataset.keys = tiles.join();
      grid.replaceChildren(...tiles.map(k => {
        const b = el('button', k === 'csir' ? 'trend wide' : 'trend'); b.type = 'button'; b.dataset.k = k;
        const h = el('div', 't-head'); h.append(el('span', 't-name'), el('span', 't-val'));
        const c = document.createElement('canvas'); c.setAttribute('height', k === 'csir' ? '230' : '150');
        b.append(h, c);
        b.onclick = () => { if (k !== 'ragone') { $('metric').value = k === 'csir' ? 'cs' : k; drawStability(); } $('stability').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
        return b;
      }));
    }
    for (const tile of grid.children) {
      const k = tile.dataset.k, canvas = tile.querySelector('canvas'), { ctx, w, h } = prepare(canvas);
      if (!idx.length) continue;
      if (k === 'csir') { drawCsIr(tile, ctx, w, h, idx, d); continue; }
      if (k === 'ragone') {
        const P = idx.map(i => d.p15.v(i)), E = idx.map(i => d.e14.v(i)), ok = i => Number.isFinite(P[i]) && Number.isFinite(E[i]);
        let xl = Infinity, xh = -Infinity, yl = Infinity, yh = -Infinity;
        idx.forEach((_, i) => { if (ok(i)) { xl = Math.min(xl, P[i]); xh = Math.max(xh, P[i]); yl = Math.min(yl, E[i]); yh = Math.max(yh, E[i]); } });
        const px = (xh - xl) * 0.12 || xh * 0.05 || 1, py = (yh - yl) * 0.12 || yh * 0.05 || 1;
        const f = frame(ctx, w, h, xl - px, xh + px, yl - py, yh + py, { xlabel: `${d.p15.name} (${d.p15.unit})`, ylabel: d.e14.unit });
        idx.forEach((_, i) => { if (!ok(i)) return; ctx.beginPath(); ctx.arc(f.X(P[i]), f.Y(E[i]), 3, 0, Math.PI * 2); ctx.fillStyle = rampColor(idx.length === 1 ? 0 : i / (idx.length - 1)); ctx.fill(); });
        tile.querySelector('.t-name').textContent = 'Ragone: energy vs power';
        tile.querySelector('.t-val').textContent = 'blue = early, red = late';
        continue;
      }
      const m = d[k], ys = idx.map(i => m.v(i));
      let lo = Infinity, hi = -Infinity; ys.forEach(y => { if (Number.isFinite(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); } });
      if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
      const pad = (hi - lo) * 0.15 || Math.abs(hi) * 0.05 || 1;
      const f = frame(ctx, w, h, idx[0] + 0.5, idx.at(-1) + 1.5, lo - pad, hi + pad, { xlabel: 'Cycle', ylabel: m.unit, intX: true });
      clip(ctx, f);
      ctx.strokeStyle = '#0b7f8c'; ctx.lineWidth = 1.6; ctx.beginPath(); let pen = false;
      idx.forEach((c, i) => { const y = ys[i]; if (!Number.isFinite(y)) { pen = false; return; } pen ? ctx.lineTo(f.X(c + 1), f.Y(y)) : ctx.moveTo(f.X(c + 1), f.Y(y)); pen = true; });
      ctx.stroke();
      if (idx.length <= 150) idx.forEach((c, i) => { if (!Number.isFinite(ys[i])) return; ctx.beginPath(); ctx.arc(f.X(c + 1), f.Y(ys[i]), 2.6, 0, Math.PI * 2); ctx.fillStyle = '#0b7f8c'; ctx.fill(); });
      ctx.restore();
      tile.querySelector('.t-name').textContent = m.name;
      const last = ys.at(-1), first = ys[0], val = tile.querySelector('.t-val');
      val.replaceChildren(el('b', null, fmt(last)), ` ${m.unit}` + (idx.length > 1 && Number.isFinite(first) && first !== 0 ? ` · ${last >= first ? '+' : ''}${fmt((last - first) / Math.abs(first) * 100, 3)} % vs cycle ${int(idx[0] + 1)}` : ''));
    }
  }

  function drawCsIr(tile, ctx, w, h, idx, d) {
    const A = idx.map(i => d.cs.v(i)), B = idx.map(i => d.ir.v(i));
    const range = ys => { let lo = Infinity, hi = -Infinity; ys.forEach(y => { if (Number.isFinite(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); } }); if (!Number.isFinite(lo)) { lo = 0; hi = 1; } const p = (hi - lo) * 0.15 || Math.abs(hi) * 0.05 || 1; return [lo - p, hi + p]; };
    const [al, ah] = range(A), [bl, bh] = range(B);
    const CS = '#0b7f8c', IR = '#d0561a';
    const f = frame(ctx, w, h, idx[0] + 0.5, idx.at(-1) + 1.5, al, ah, { xlabel: 'Cycle', ylabel: `Cs (${d.cs.unit})`, intX: true, mr: 64 });
    const Y2 = y => f.m.t + (bh - y) / (bh - bl) * f.ph;
    ctx.font = '11px Inter, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = IR;
    for (const v of niceTicks(bl, bh, 5)) if (v >= bl && v <= bh) ctx.fillText(fmt(v), w - f.m.r + 7, Y2(v));
    ctx.save(); ctx.translate(w - 12, f.m.t + f.ph / 2); ctx.rotate(Math.PI / 2); ctx.textAlign = 'center'; ctx.font = '600 11px Inter, system-ui, sans-serif'; ctx.fillText(`IR drop (${d.ir.unit})`, 0, 0); ctx.restore();
    clip(ctx, f);
    const series = (ys, Yf, col, square, dash) => {
      ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.setLineDash(dash); ctx.beginPath(); let pen = false;
      idx.forEach((c, i) => { const y = ys[i]; if (!Number.isFinite(y)) { pen = false; return; } pen ? ctx.lineTo(f.X(c + 1), Yf(y)) : ctx.moveTo(f.X(c + 1), Yf(y)); pen = true; });
      ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = col;
      if (idx.length <= 150) idx.forEach((c, i) => { if (!Number.isFinite(ys[i])) return; const x = f.X(c + 1), y = Yf(ys[i]); ctx.beginPath(); square ? ctx.rect(x - 2.6, y - 2.6, 5.2, 5.2) : ctx.arc(x, y, 2.8, 0, Math.PI * 2); ctx.fill(); });
    };
    series(A, f.Y, CS, false, []); series(B, Y2, IR, true, [5, 3]);
    ctx.restore();
    tile.querySelector('.t-name').textContent = 'Cs and IR drop vs cycle';
    const chip = (col, mark, label, ys) => { const s = el('span', 'leg'); const m = el('i', mark); m.style.background = col; s.append(m, label + ' ', el('b', null, fmt(ys.at(-1)))); return s; };
    tile.querySelector('.t-val').replaceChildren(chip(CS, 'dot', 'Cs', A), ` ${d.cs.unit}  `, chip(IR, 'sq', 'IR drop', B), ` ${d.ir.unit}`);
  }

  let stabilityMap = null;
  function drawStability() {
    if (!res) return;
    const { ctx, w, h } = prepare($('stabilityChart'));
    const defs = metricDefs(), key = $('metric').value, metric = defs[key];
    if (!metric) return;
    const s = res.summary, n = s.points.length, ys = Array.from({ length: n }, (_, i) => metric.v(i));
    const [ra, rb] = rangeOf('stab');
    let ylo = Infinity, yhi = -Infinity;
    const useAll = rb - ra <= 20;
    for (let i = ra; i < rb; i++) { const y = ys[i]; if (Number.isFinite(y) && (useAll || !s.edge[i])) { ylo = Math.min(ylo, y); yhi = Math.max(yhi, y); } }
    if (!Number.isFinite(ylo)) { ylo = 0; yhi = 1; }
    const pad = (yhi - ylo) * 0.12 || Math.abs(yhi) * 0.05 || 1; ylo -= pad; yhi += pad;
    const f = frame(ctx, w, h, ra + 0.5, rb + 0.5, ylo, yhi, { xlabel: 'Cycle number', ylabel: `${metric.name} (${metric.unit})`, intX: true });
    stabilityMap = { f, ys, metric };
    clip(ctx, f);
    // soft area under the line
    const grad = ctx.createLinearGradient(0, f.m.t, 0, f.m.t + f.ph);
    grad.addColorStop(0, 'rgba(11,127,140,.16)'); grad.addColorStop(1, 'rgba(11,127,140,0)');
    ctx.beginPath(); let started = false, lastX = 0;
    for (let i = ra; i < rb; i++) { const y = ys[i]; if (!Number.isFinite(y)) continue; const x = f.X(i + 1); if (!started) { ctx.moveTo(x, f.m.t + f.ph); ctx.lineTo(x, f.Y(y)); started = true; } else ctx.lineTo(x, f.Y(y)); lastX = x; }
    if (started) { ctx.lineTo(lastX, f.m.t + f.ph); ctx.closePath(); ctx.fillStyle = grad; ctx.fill(); }
    ctx.strokeStyle = 'rgba(60,109,240,.5)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(f.X(selected + 1), f.m.t); ctx.lineTo(f.X(selected + 1), f.m.t + f.ph); ctx.stroke();
    ctx.strokeStyle = '#0b7f8c'; ctx.lineWidth = 1.6; ctx.beginPath();
    let pen = false;
    for (let i = ra; i < rb; i++) { const y = ys[i]; if (!Number.isFinite(y)) { pen = false; continue; } pen ? ctx.lineTo(f.X(i + 1), f.Y(y)) : ctx.moveTo(f.X(i + 1), f.Y(y)); pen = true; }
    ctx.stroke();
    const span = rb - ra, r = span > 600 ? 0 : span > 150 ? 2 : 3.2;
    for (let i = ra; i < rb; i++) {
      const y = ys[i]; if (!Number.isFinite(y)) continue;
      if (!r && !s.edge[i] && i !== selected) continue;
      ctx.beginPath(); ctx.arc(f.X(i + 1), f.Y(y), i === selected ? 4.5 : Math.max(r, 2.5), 0, Math.PI * 2);
      if (i === selected) { ctx.fillStyle = '#3c6df0'; ctx.fill(); }
      else if (s.edge[i]) { ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#0b7f8c'; ctx.stroke(); }
      else { ctx.fillStyle = '#0b7f8c'; ctx.fill(); }
    }
    ctx.restore();
  }
  function stabilityIndex(e) {
    const i = Math.round(stabilityMap.f.invX(e.clientX - e.currentTarget.getBoundingClientRect().left)) - 1, [ra, rb] = rangeOf('stab');
    return Math.max(ra, Math.min(rb - 1, i));
  }
  $('stabilityChart').onmousemove = e => {
    if (!res || !stabilityMap) return;
    const i = stabilityIndex(e), m = stabilityMap.metric;
    $('stabilityReadout').textContent = `Cycle ${int(i + 1)}${res.summary.edge[i] ? ' (edge)' : ''} · ${m.name}: ${fmt(stabilityMap.ys[i], 5)} ${m.unit}`;
  };
  $('stabilityChart').onclick = e => { if (res && stabilityMap) selectCycle(stabilityIndex(e)); };
  $('metric').onchange = drawStability;

  let resizeFrame;
  window.addEventListener('resize', () => { cancelAnimationFrame(resizeFrame); resizeFrame = requestAnimationFrame(() => { drawOverview(); drawCycle(); drawOverlay(); drawStability(); drawTrends(); }); });

  /* ───────── Cycle inspector ───────── */
  function selectCycle(i) {
    if (!res) return;
    const n = res.cycles.length;
    selected = Math.max(0, Math.min(n - 1, i));
    $('cycleInput').value = selected + 1;
    $('prevCycle').disabled = selected === 0; $('nextCycle').disabled = selected === n - 1;
    if (mode === 'single' || mode === 'three') $('exportStart').value = selected + 1;
    renderMetrics();
    send({ action: 'cycle', index: selected });
    drawOverview(); drawStability(); updateExportSummary();
  }
  // A short strip of the most-used values for the selected cycle; the full set is in the results table.
  function renderMetrics() {
    if (!res) return;
    const s = res.summary, k = selected, d = metricDefs();
    const keys = ['cs', 'qs', 'eta', 'esr', 'ir', 'e14', 'p15', 'vMax', 'td', 'tEff'].filter(x => d[x]);
    const out = keys.map(x => { const box = el('div', 'kv'), v = el('b', null, fmt(d[x].v(k))); v.append(el('small', null, d[x].unit)); box.append(el('span', null, d[x].name), v); return box; });
    if (s.edge[k]) out.unshift(el('div', 'badge', k === 0 ? 'First segment: may start part-way through a cycle' : 'Last segment: may be incomplete'));
    $('cycleMetrics').replaceChildren(...out);
    markSelectedRow();
  }
  $('prevCycle').onclick = () => selectCycle(selected - 1);
  $('nextCycle').onclick = () => selectCycle(selected + 1);
  $('cycleInput').onchange = () => {
    const v = Number($('cycleInput').value);
    if (!Number.isInteger(v) || v < 1 || v > res.cycles.length) { toast(`Enter a cycle between 1 and ${int(res.cycles.length)}`); $('cycleInput').value = selected + 1; return; }
    selectCycle(v - 1);
  };
  document.addEventListener('keydown', e => {
    if (!res || e.altKey || e.ctrlKey || e.metaKey || !$('infoModal').hidden) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowLeft') { selectCycle(selected - 1); e.preventDefault(); }
    if (e.key === 'ArrowRight') { selectCycle(selected + 1); e.preventDefault(); }
  });

  /* ───────── Overlay ───────── */
  function setOverlayX(x) {
    overlayX = x;
    for (const b of $('overlayAxis').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.x === x));
    drawOverlay();
  }
  for (const b of $('overlayAxis').querySelectorAll('button')) b.onclick = () => setOverlayX(b.dataset.x);
  function applyPreset(p) {
    const n = res.cycles.length, done = completeCycles();
    let list;
    if (p === 'all') list = Array.from({ length: n }, (_, i) => i + 1);
    else if (p === 'first3') list = done.slice(0, 3).map(i => i + 1);
    else if (p === 'firstlast') list = [...new Set([done[0] + 1, done.at(-1) + 1])];
    else { const k = Math.min(10, done.length); list = [...new Set(Array.from({ length: k }, (_, j) => done[Math.round(j * (done.length - 1) / Math.max(1, k - 1))] + 1))]; }
    $('overlayList').value = list.join(', ');
    updateOverlay();
  }
  for (const b of document.querySelectorAll('#overlayPresets .chip')) b.onclick = () => applyPreset(b.dataset.preset);
  let overlayTimer;
  $('overlayList').oninput = () => { clearTimeout(overlayTimer); overlayTimer = setTimeout(updateOverlay, 350); };
  function updateOverlay() {
    if (!res) return;
    const r = GCDCore.parseCycleList($('overlayList').value, res.cycles.length, MAX_OVERLAY);
    overlayIdx = r.indices;
    const note = $('overlayNote');
    const parts = [];
    if (r.indices.length) parts.push(`${r.indices.length} cycle${r.indices.length > 1 ? 's' : ''}`);
    if (r.truncated) parts.push(`limited to the first ${MAX_OVERLAY}`);
    if (r.bad.length) parts.push(`ignored: ${r.bad.slice(0, 4).join(', ')} (cycles run 1–${int(res.cycles.length)})`);
    note.textContent = parts.length ? parts.join(' · ') : 'Enter cycle numbers, e.g. 1, 10, 100-110, 1-1000:100 or last.';
    note.classList.toggle('bad', r.bad.length > 0 || !r.indices.length);
    $('overlayCopy').disabled = $('overlayDownload').disabled = busy || !r.indices.length;
    overlayToken++;
    if (!r.indices.length) { overlayCurves = []; drawOverlay(); return; }
    send({ action: 'overlay', indices: r.indices, token: overlayToken });
  }
  function overlayExport(copy) {
    if (!overlayIdx.length || busy) return;
    const label = overlayIdx.length === 1 ? `Cycle ${overlayIdx[0] + 1}` : `${overlayIdx.length} cycles`;
    setBusy(true, copy ? 'Preparing copy…' : 'Preparing CSV…');
    if (!exportFields().length) { toast('Choose at least one column under “Columns per cycle”.'); return; }
    send({ action: 'export', copy, indices: overlayIdx, fields: exportFields(), ...qExport(), label, file: `${baseName()}_overlay_${overlayIdx.length}-cycles.csv` });
  }
  $('overlayCopy').onclick = () => overlayExport(true);
  $('overlayDownload').onclick = () => overlayExport(false);

  /* ───────── Export ───────── */
  for (const b of document.querySelectorAll('#exportCard .segmented button')) b.onclick = () => setMode(b.dataset.mode);
  function setMode(m) {
    mode = m;
    for (const b of document.querySelectorAll('#exportCard .segmented button')) b.setAttribute('aria-checked', String(b.dataset.mode === m));
    for (const l of document.querySelectorAll('.export-options [data-for]')) l.hidden = !l.dataset.for.split(' ').includes(m);
    if (res && (m === 'single' || m === 'three')) $('exportStart').value = selected + 1;
    updateExportSummary();
  }
  const FIELD_LABEL = { t: 'Time', t0: 'Time from start', i: 'Current', v: 'Potential', vc: 'Potential (converted)', q: 'Capacity' };
  const exportFields = () => [...$('fieldChecks').querySelectorAll('input:checked:not(:disabled)')].map(cb => cb.value);
  function updateColsSummary() { const f = exportFields(); $('colsSummary').textContent = f.length ? f.map(x => FIELD_LABEL[x]).join(', ') : 'none selected'; }
  function qExport() { const R = ref(), base = { vOffset: R.offFile, vcLabel: R.label }; const d = res && metricDefs(), u = units(); if (!d || !d.cap) return base; return { ...base, qScale: u.fI * u.fT * d.cap.perC, qUnit: d.cap.unit }; }
  for (const cb of $('fieldChecks').querySelectorAll('input')) cb.onchange = () => { updateColsSummary(); updateExportSummary(); };
  function exportRange() {
    const n = res.cycles.length, whole = v => Number.isInteger(v) && v >= 1 && v <= n;
    if (mode === 'single' || mode === 'three') {
      const s = Number($('exportStart').value), k = mode === 'single' ? 1 : 3;
      if (!whole(s)) return { error: `Choose a cycle between 1 and ${int(n)}.` };
      if (s + k - 1 > n) return { error: n < k ? `Only ${n} cycle${n > 1 ? 's' : ''} detected.` : `The last possible start is cycle ${int(n - k + 1)}.` };
      return { from: s - 1, to: s - 1 + k };
    }
    if (mode === 'range') {
      const a = Number($('rangeFrom').value), b = Number($('rangeTo').value);
      if (!whole(a) || !whole(b)) return { error: `Cycles run from 1 to ${int(n)}.` };
      if (b < a) return { error: '“To” must be at least “From”.' };
      if (b - a + 1 > MAX_EXPORT) return { error: `Up to ${int(MAX_EXPORT)} cycles per export.` };
      return { from: a - 1, to: b };
    }
    const g = groups[Number($('groupSelect').value) || 0];
    return { from: g.from, to: g.to };
  }
  function updateExportSummary() {
    if (!res) return;
    const r = exportRange(), box = $('exportSummary');
    box.classList.toggle('bad', !!r.error);
    $('copyBtn').disabled = $('downloadBtn').disabled = busy || !!r.error;
    if (r.error) { box.textContent = r.error; $('exportScope').textContent = ''; return; }
    const k = r.to - r.from, s = res.summary;
    let longest = 0; for (let i = r.from; i < r.to; i++) longest = Math.max(longest, s.points[i]);
    const edges = []; for (let i = r.from; i < r.to; i++) if (s.edge[i]) edges.push(i + 1);
    const label = k === 1 ? `Cycle ${int(r.from + 1)}` : `Cycles ${int(r.from + 1)}–${int(r.to)}`;
    const per = exportFields().length, cols = k * (per + 1) - 1;
    if (!per) { box.classList.add('bad'); box.textContent = 'Choose at least one column under “Columns per cycle”.'; $('copyBtn').disabled = $('downloadBtn').disabled = true; return; }
    $('exportScope').textContent = label;
    const vals = k * per * longest;
    $('copyBtn').textContent = k === 1 ? 'Copy this cycle for Excel / Origin' : `Copy all ${int(k)} cycles for Excel / Origin`;
    $('exportNote').innerHTML = `Copy and Download include <b>all ${int(k)} cycle${k === 1 ? '' : 's'}</b> (${int(cols)} columns × up to ${int(longest)} rows ≈ ${int(vals)} values). The preview below shows only the first rows of up to 6 cycles.`;
    box.textContent = `${label} · ${int(cols)} columns · ${int(longest)} rows` + (edges.length ? ` · cycle ${edges.join(' & ')} may be partial` : '');
    if ($('previewWrap').open) requestPreview();
  }
  for (const id of ['exportStart', 'rangeFrom', 'rangeTo', 'groupSelect']) $(id).addEventListener('input', () => {
    updateExportSummary();
    if (id === 'exportStart') { const v = Number($('exportStart').value); if (Number.isInteger(v) && v >= 1 && v <= res.cycles.length && v - 1 !== selected) selectCycle(v - 1); }
  });
  $('previewWrap').ontoggle = () => { if ($('previewWrap').open) { previewLimit = 200; requestPreview(); } };
  $('moreRows').onclick = () => { previewLimit += 1000; requestPreview(); };
  const rangeIdx = r => Array.from({ length: r.to - r.from }, (_, i) => r.from + i);
  function requestPreview() {
    const r = exportRange();
    if (r.error) { $('table').replaceChildren(); $('previewNote').textContent = ''; return; }
    if (!exportFields().length) return;
    send({ action: 'preview', indices: rangeIdx(r).slice(0, 6), rowLimit: previewLimit, fields: exportFields(), ...qExport() });
  }
  function renderPreview(d) {
    const per = d.per;
    const tr = el('tr'); tr.append(el('th', 'rownum', '#'));
    d.head.forEach((h, k) => tr.append(el('th', k % (per + 1) === per ? 'gap' : null, h)));
    const head = el('thead'); head.append(tr);
    const body = el('tbody');
    d.cells.forEach((cells, j) => {
      const row = el('tr'); row.append(el('td', 'rownum', String(d.rowStart + j + 1)));
      cells.forEach((v, k) => row.append(el('td', k % (per + 1) === per ? 'gap' : null, v)));
      body.append(row);
    });
    $('table').replaceChildren(head, body);
    $('moreRows').hidden = d.max <= d.cells.length;
    $('previewNote').textContent = `${int(d.cells.length)} of ${int(d.max)} rows shown. Exports include everything.`;
  }
  function doExport(copy) {
    if (!res || busy) return;
    const r = exportRange(); if (r.error) return;
    const k = r.to - r.from, label = k === 1 ? `Cycle ${int(r.from + 1)}` : `Cycles ${int(r.from + 1)}–${int(r.to)}`;
    setBusy(true, copy ? 'Preparing copy…' : 'Preparing CSV…');
    send({ action: 'export', copy, indices: rangeIdx(r), fields: exportFields(), ...qExport(), label,
      file: k === 1 ? `${baseName()}_cycle-${r.from + 1}.csv` : `${baseName()}_cycles-${r.from + 1}-${r.to}.csv` });
  }
  $('copyBtn').onclick = () => doExport(true);
  $('downloadBtn').onclick = () => doExport(false);

  /* ───────── Summary table ───────── */
  const TABLE_ORDER = ['tStart', 'tEnd', 'tc', 'td', 'vMax', 'vEndCharge', 'vAfterIR', 'vMin', 'ir', 'esr', 'dV', 'areaV', 'r2', 'iDis', 'im', 'cs', 'qs', 'csRet', 'eta', 'ce', 'e14', 'p15', 'cap', 'capRet', 'eEff', 'meanV', 'tEff', 'tRet'];
  const KEY_SET = ['cs', 'qs', 'csRet', 'eta', 'esr', 'ir', 'e14', 'p15', 'tRet', 'tEff', 'td', 'vMax'];
  let resultCols = null; // null = all available columns
  const tableKeys = d => TABLE_ORDER.filter(k => d[k] && (!resultCols || resultCols.has(k)));
  let resultsLimit = 200;
  function buildColPicker() {
    const d = metricDefs(), all = TABLE_ORDER.filter(k => d[k]);
    $('resultColPicks').replaceChildren(...all.map(k => {
      const l = el('label', 'check'), cb = el('input'); cb.type = 'checkbox'; cb.value = k; cb.checked = !resultCols || resultCols.has(k);
      cb.onchange = () => { const on = [...$('resultColPicks').querySelectorAll('input:checked')].map(x => x.value); resultCols = on.length === all.length ? null : new Set(on); colsChanged(); };
      l.append(cb, ` ${d[k].name} (${d[k].unit})`); return l;
    }));
    const n = tableKeys(d).length;
    $('resultColsSummary').textContent = !resultCols ? `all ${all.length}` : `${n} of ${all.length}`;
  }
  function colsChanged() { buildColPicker(); renderResultsTable(); }
  $('colsAll').onclick = () => { resultCols = null; colsChanged(); };
  $('colsNone').onclick = () => { resultCols = new Set(); colsChanged(); };
  $('colsKey').onclick = () => { resultCols = new Set(KEY_SET); colsChanged(); };
  // Which cycles the results table shows and copies: all, one, a range, or a list.
  let scope = 'all';
  for (const b of document.querySelectorAll('#resultScope button')) b.onclick = () => {
    scope = b.dataset.scope;
    for (const x of document.querySelectorAll('#resultScope button')) x.setAttribute('aria-checked', String(x.dataset.scope === scope));
    for (const l of document.querySelectorAll('[data-scope-for]')) l.hidden = l.dataset.scopeFor !== scope;
    if (scope === 'one') $('scopeOne').value = selected + 1;
    renderResultsTable();
  };
  for (const id of ['scopeOne', 'scopeFrom', 'scopeTo', 'scopeList']) $(id).addEventListener('input', () => { clearTimeout(scopeTimer); scopeTimer = setTimeout(renderResultsTable, 250); });
  let scopeTimer;
  function scopeIndices() {
    const n = res.cycles.length, clamp = v => Math.max(1, Math.min(n, Math.round(Number(v) || 1)));
    if (scope === 'one') return [clamp($('scopeOne').value) - 1];
    if (scope === 'range') { const a = clamp($('scopeFrom').value), b = clamp($('scopeTo').value); const lo = Math.min(a, b), hi = Math.max(a, b); return Array.from({ length: hi - lo + 1 }, (_, i) => lo - 1 + i); }
    if (scope === 'list') return GCDCore.parseCycleList($('scopeList').value, n, n).indices;
    return Array.from({ length: n }, (_, i) => i);
  }
  let shownRows = new Set();
  function renderResultsTable() {
    if (!res) return;
    const d = metricDefs(), keys = tableKeys(d), s = res.summary, idx = scopeIndices(), n = idx.length;
    const show = Math.min(n, resultsLimit), pos = idx.indexOf(selected);
    const a = pos < show ? 0 : Math.max(0, Math.min(n - show, pos - 20));
    const rowsShown = idx.slice(a, a + show);
    shownRows = new Set(rowsShown);
    const head = el('tr'); head.append(el('th', null, 'Cycle'));
    for (const k of keys) { const th = el('th', null, d[k].name); th.append(el('small', null, d[k].unit)); head.append(th); }
    const thead = el('thead'); thead.append(head);
    const body = el('tbody');
    for (const c of rowsShown) {
      const tr = el('tr', s.edge[c] ? 'edge' : null); tr.dataset.k = c;
      tr.append(el('td', null, String(c + 1) + (s.edge[c] ? '*' : '')));
      for (const k of keys) tr.append(el('td', null, fmt(d[k].v(c), 5)));
      body.append(tr);
    }
    $('resultsTable').replaceChildren(thead, body);
    drawTrends();
    $('moreResults').hidden = show >= n;
    $('resultsNote').textContent = (!n ? 'No cycles match. ' : '') + (show < n ? `${int(show)} of ${int(n)} selected cycles shown; copy and download include all ${int(n)}. ` : n ? `${int(n)} cycle${n > 1 ? 's' : ''} selected. ` : '') + (rowsShown.some(c => s.edge[c]) ? '* edge segment, may be partial.' : '');
    markSelectedRow(true);
  }
  function markSelectedRow(fromRender = false) {
    if (!res) return;
    if (!fromRender && !shownRows.has(selected) && scopeIndices().includes(selected)) { renderResultsTable(); return; }
    for (const tr of $('resultsTable').querySelectorAll('tr.sel')) tr.classList.remove('sel');
    const row = $('resultsTable').querySelector(`tr[data-k="${selected}"]`);
    if (row) {
      row.classList.add('sel');
      const wrap = $('resultsWrap'), top = row.offsetTop - wrap.clientHeight / 2;
      if (row.offsetTop < wrap.scrollTop + 40 || row.offsetTop > wrap.scrollTop + wrap.clientHeight - 40) wrap.scrollTop = Math.max(0, top);
    }
  }
  $('resultsTable').onclick = e => { const tr = e.target.closest('tbody tr'); if (tr) selectCycle(Number(tr.dataset.k)); };
  $('moreResults').onclick = () => { resultsLimit += 1000; renderResultsTable(); };
  function summaryCsv(delimiter) {
    const d = metricDefs(), s = res.summary, u = units(), keys = tableKeys(d);
    const cell = x => GCDCore.csvCell(x, delimiter);
    const num = x => Number.isFinite(x) ? String(Number(x.toPrecision(8))) : '';
    const head = ['Cycle', ...keys.map(k => `${d[k].name} (${d[k].unit})`), 'Points', 'Edge segment'];
    const lines = [];
    const c = calc();
    lines.push([`Potentials ${ref().label}; Cs: ${c.method === 'area' ? 'Eq. 7, 2·Im·∫V dt/ΔV²' : 'linear, I·Δt/ΔV'}; ΔV: ${c.dv === 'full' ? 'full window incl. IR drop' : 'after IR drop'}; cell: ${c.cell === 'device' ? 'symmetric device (×4)' : 'three-electrode'}${u.mass ? `; active mass = ${fmt(Number($('mass').value))} ${$('massUnit').selectedOptions[0].text}` : u.area ? `; electrode area = ${fmt(Number($('area').value))} ${$('areaUnit').selectedOptions[0].text}` : '; no mass or area (absolute values)'}`].map(cell).join(delimiter));
    lines.push(head.map(cell).join(delimiter));
    for (const k of scopeIndices()) lines.push([k + 1, ...keys.map(key => num(d[key].v(k))), s.points[k], s.edge[k] ? 'yes' : 'no'].map(cell).join(delimiter));
    return lines.join('\n') + '\n';
  }
  $('copySummary').onclick = () => { if (res) deliver(summaryCsv('\t'), null, true, 'Results table'); };
  $('downloadSummary').onclick = () => { if (res) deliver(new Blob([summaryCsv(',')], { type: 'text/csv;charset=utf-8' }), `${baseName()}_results-per-cycle.csv`, false, 'Results'); };

  /* ───────── Delivery (clipboard / file) ───────── */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
    try {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.append(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
    } catch { return false; }
  }
  async function deliver(payload, name, copy, what) {
    if (copy) {
      if (await copyText(payload)) toast(`${what} copied. Paste into Excel or Origin.`);
      else { $('copyText').value = payload; $('copyFallback').hidden = false; $('copyText').focus(); $('copyText').select(); }
      return;
    }
    // Inside Claude's artifact viewer, files are saved through its downloads capability.
    let dl = null;
    try { dl = window.claude?.use ? await window.claude.use('downloads') : null; } catch { dl = null; }
    if (dl) {
      try { await dl.save({ filename: name, data: await payload.text() }); toast(`Saved ${name}`); }
      catch { toast('Download was cancelled or blocked. You can use Copy instead.'); }
      return;
    }
    const url = URL.createObjectURL(payload), a = document.createElement('a');
    a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`Saved ${name}`);
  }
  $('selectText').onclick = () => { $('copyText').focus(); $('copyText').select(); };
  $('closeFallback').onclick = () => { $('copyFallback').hidden = true; };
  $('copyFallback').onclick = e => { if (e.target === $('copyFallback')) $('copyFallback').hidden = true; };

  /* ───────── Section menu ───────── */
  for (const a of document.querySelectorAll('#jump a')) a.onclick = e => { e.preventDefault(); $(a.getAttribute('href').slice(1)).scrollIntoView({ behavior: 'smooth', block: 'start' }); };

  /* ───────── Explainers (i buttons) ───────── */
  // Every citation points to a specific, checked passage. Cite as [#id] or [#id1,#id2] in the text below.
  // Locations: Stoller & Ruoff = arXiv:1005.0805 preprint page and line (line 1 = first text line under
  // the page number); Brousse et al. = printed journal page and section; Zhang & Pan = eScholarship
  // manuscript PDF page, section and equation. Paraphrases are ours; at most one short quotation per source.
  const REFS = {
    saleem: { short: 'Saleem et al.', a: 'S. Saleem, S. Khalid, A. Nazir, Y. Khan, K. Farooq', y: 2024, t: 'Electrochemical investigation of ZnS/NiO nanocomposite based symmetric supercapattery', j: 'ChemistrySelect 9, e202400809', doi: '10.1002/slct.202400809',
      ver: 'Locations refer to the published article: page (n of 17), section and equation number.' },
    stoller: { short: 'Stoller & Ruoff', a: 'M. D. Stoller, R. S. Ruoff', y: 2010, t: "Best practice methods for determining an electrode material's performance for ultracapacitors", j: 'Energy Environ. Sci. 3, 1294', doi: '10.1039/c0ee00074d',
      ver: 'Locations refer to the free arXiv preprint (arXiv:1005.0805), page and line.', open: ['arXiv preprint', 'https://arxiv.org/abs/1005.0805'] },
    brousse: { short: 'Brousse et al.', a: 'T. Brousse, D. Bélanger, J. W. Long', y: 2015, t: 'To be or not to be pseudocapacitive?', j: 'J. Electrochem. Soc. 162, A5185–A5189', doi: '10.1149/2.0201505jes',
      ver: 'Open access. Locations refer to the printed journal pages and section headings.' },
    zhang: { short: 'Zhang & Pan', a: 'S. Zhang, N. Pan', y: 2015, t: 'Supercapacitors performance evaluation', j: 'Adv. Energy Mater. 5, 1401401', doi: '10.1002/aenm.201401401',
      ver: 'Locations refer to the free eScholarship manuscript: PDF page, section and equation number.', open: ['eScholarship copy', 'https://escholarship.org/uc/item/26r5w8nc'] },
  };
  const SUPPORT = {
    'P.eq7': { ref: 'saleem', loc: 'p. 4 · §2.6 “Electrochemical Measurements” · Eq. (7)', eq: 'C<sub>s</sub> = 2 I<sub>m</sub> ∫V dt / ΔV²',
      says: 'Specific capacitance from GCD is calculated from the area under the discharge curve (∫V dt), the current density I<sub>m</sub> (A/g) and the potential window ΔV.' },
    'P.eq6': { ref: 'saleem', loc: 'p. 4 · §2.6 · Eq. (6)', eq: 'Q<sub>s</sub> = C<sub>s</sub> · ΔV',
      says: 'Specific capacity is the specific capacitance multiplied by the potential window.' },
    'P.eq8': { ref: 'saleem', loc: 'p. 4 · §2.6 · Eq. (8)', eq: 'η (%) = Δt<sub>d</sub> / Δt<sub>c</sub> × 100',
      says: 'Coulombic efficiency is the discharging time divided by the charging time.' },
    'P.eq9': { ref: 'saleem', loc: 'p. 4 · §2.6 · Eq. (9)', eq: 'R<sub>ESR</sub> = ΔU / ΔI',
      says: 'ESR comes from the potential drop at the charge–discharge transition for the applied current step, using Ohm’s law.' },
    'P.eq13': { ref: 'saleem', loc: 'p. 4 · §2.7 “Symmetric Device Calculations” · Eq. (13)', eq: 'C<sub>s</sub> = 4 I Δt / (m ΔV)',
      says: 'For the symmetric two-electrode device, specific capacitance from GCD includes a factor of 4.' },
    'P.eq14': { ref: 'saleem', loc: 'p. 4 · §2.7 · Eqs. (14)–(15)', eq: 'E = C<sub>s</sub> ΔV² / 7.2 &nbsp;·&nbsp; P = 3.6 E / t',
      says: 'Energy density (Wh/kg) follows from C<sub>s</sub> and ΔV, and power density from E and the discharge time. With t in seconds, 3.6·E/t gives kW/kg; this app writes it as 3600·E/t to give W/kg, the same value.' },
    'P.plateau': { ref: 'saleem', loc: 'p. 10 · §3.6 (GCD results)',
      says: 'The GCD curves of the hybrid (battery-type plus capacitive) electrode show clear plateaus from redox reactions, so they are not straight lines.',
      quote: 'Presence of evident plateau by redox reactions in all curves' },
    'S.config': { ref: 'stoller', loc: 'p. 3, lines 12–30 · section “Test Fixture Configuration”',
      says: 'Three-electrode cells test only one electrode, so they behave differently from two-electrode and packaged cells. For the same materials, three-electrode values came out roughly twice the two-electrode values, which can mislead when projecting real device performance.',
      quote: 'the three-electrode cell yields values approximately double those of the two electrode cell' },
    'S.mass': { ref: 'stoller', loc: 'p. 5, lines 32–34 · section “Measurement procedures”',
      says: 'Energy and power density of an electrode material do not translate directly to a packaged cell; the package dimensions and the masses of the other cell parts are needed for them to be meaningful.' },
    'S.four': { ref: 'stoller', loc: 'p. 6, lines 1–6 · Eq. (1)', eq: 'C<sub>sp</sub> (F/g) = 4 · C / m',
      says: 'C is the capacitance measured for the two-electrode cell and m the total active mass of both electrodes; the factor 4 converts this to the capacitance and mass of one electrode.' },
    'S.cc': { ref: 'stoller', loc: 'p. 6, lines 7–10 · Eq. (2)', eq: 'C = I / (dV/dt)',
      says: 'Capacitance is best taken from galvanostatic, i.e. constant-current, discharge curves, using the discharge current I and the slope of the discharge curve.' },
    'S.ir': { ref: 'stoller', loc: 'p. 6, lines 15–18 · section “Measurement procedures”',
      says: 'A discharge curve starts with an IR drop caused by internal resistance. The rest is usually linear for non-faradaic (double-layer) materials, while pseudocapacitive and hybrid systems can deviate strongly from a straight line.' },
    'S.ce': { ref: 'stoller', loc: 'p. 6, lines 25–28 · section “Measurement procedures”',
      says: 'When a cell is cycled beyond its stable voltage, coulombic efficiency drops sharply; irreversible reactions then shorten its life and lower its efficiency.' },
    'S.cond': { ref: 'stoller', loc: 'p. 7, line 29 · section “Measurement procedures” (cyclic voltammetry)',
      says: 'A cell should be cycled 20 or more times before data are recorded. The paper says this for cyclic voltammetry; the same idea, that the first cycles are not yet representative, applies when choosing GCD cycles to report.' },
    'S.esr': { ref: 'stoller', loc: 'p. 8, lines 13–14 · section “Secondary Material Performance Metrics”',
      says: 'ESR is obtained from the constant-current test: the voltage change (IR drop) when the discharge current starts, divided by the step in current.' },
    'S.life': { ref: 'stoller', loc: 'p. 8, lines 17–18 · section “Secondary Material Performance Metrics”',
      says: 'A simple constant-current (or constant-power) cycling test is adequate for a first measure of a material’s stability.' },
    'B.faradaic': { ref: 'brousse', loc: 'p. A5185 · introduction',
      says: 'Capacitance (in F) is not a valid description of purely faradaic, battery-like behaviour; for such electrodes the charge (capacity, in C or mAh) is the appropriate metric.',
      quote: 'the concept of "capacitance" (F) cannot apply to purely faradaic behavior' },
    'B.capacity': { ref: 'brousse', loc: 'p. A5187 · section “Capacity vs capacitance”',
      says: 'Only capacity in C/g or mAh/g gives a consistent basis for comparing battery-type electrodes; a capacitance value there is only an average over a chosen potential window.' },
    'B.notconst': { ref: 'brousse', loc: 'pp. A5187–A5188 · sections “Ni(OH)₂ vs MnO₂” and “Cobalt-based electrodes”',
      says: 'For electrodes with curved, plateau-like profiles the calculated capacitance is not constant, so an “average” capacitance is not meaningful.' },
    'Z.ir': { ref: 'zhang', loc: 'PDF pp. 32–33 · §2.3.1 (a) “CCCD”',
      says: 'The resistance of a cell is analysed from the IR drop, the voltage change at the very start of the discharge curve in a constant-current charge–discharge test.' },
    'Z.esr': { ref: 'zhang', loc: 'PDF p. 33 · §2.3.1 (a), Eq. (20)', eq: 'R<sub>ES</sub> = ΔV / ΔI',
      says: 'ESR is the voltage change of the IR drop divided by the current change.',
      quote: 'where ΔV and ΔI are the voltage and current of the IR drop, respectively' },
    'Z.cap': { ref: 'zhang', loc: 'PDF p. 26 · §2.2.1 (b) “CCCD”, Eqs. (4)–(6)', eq: 'C = I · Δt / ΔV',
      says: 'Capacitance from a constant-current test uses the current, the discharge time and the potential change; because an IR drop always occurs, ΔV can be taken after it for a more accurate result.' },
    'Z.energy': { ref: 'zhang', loc: 'PDF pp. 40–41 · §2.6.2 (a), Eqs. (26)–(28)',
      says: 'Stored energy is obtained from the charging curve and delivered energy from the discharging curve; the ratio of the two is the energy efficiency. For a linear curve this energy equals ½·V·Q (Eq. 26).' },
  };
  const eqs = list => `<div class="eqs">${list.map(([f, note]) => `<div class="eq"><span>${f}</span>${note ? `<em>${note}</em>` : ''}</div>`).join('')}</div>`;
  const INFO = {
    load: ['Loading data', `
      <p class="lead">Your file never leaves the browser. The measurement table inside it is found for you.</p>
      <ul>
        <li>The separator (tab, comma, semicolon or spaces) is worked out from the data itself.</li>
        <li>Instrument settings at the top are skipped: the data starts at the first five rows in a row that are all numbers.</li>
        <li>Ivium <code>.idf</code> files: the <code>primary_data</code> block is read as Time /s, I /A, E /V.</li>
        <li>Decimal commas such as <code>0,373</code> are fine.</li>
      </ul>
      <p>Your values are kept exactly as the instrument wrote them, so every export matches the raw file digit for digit.</p>`],
    columns: ['Columns & units', `
      <p class="lead">The columns are picked from their names, or from how the numbers behave.</p>
      <ul>
        <li><b>Time</b> only ever goes up. <b>Current</b> sits at a positive and a negative level. <b>Potential</b> rises and falls.</li>
        <li><b>Units</b> come from the header (for example <code>I /mA</code> means milliamps). Every calculated number depends on them, so check them once.</li>
        <li><b>Reference electrode</b>: a potential is always measured against a reference, so every potential axis and column is labelled with it (for example “E (V vs Ag/AgCl)”). Converting to SHE or RHE shifts absolute potentials only; ΔV, IR drop, Cs, energy and power stay the same.</li>
      </ul>
      <p>In a GCD test the instrument holds the current constant and records how the potential responds [#S.cc]. That is why the sign of the current tells us exactly when the cell is charging or discharging.</p>`],
    detect: ['How cycles are separated', `
      <p class="lead">A cycle runs from one discharge minimum to the next. The minimum that ends one cycle is also the first point of the next.</p>
      <ul>
        <li><b>With a current column</b>, the minimum is the last discharging point before the current turns positive again. Small currents (under 5 % of the largest) are treated as rest, so noise can't start a new cycle.</li>
        <li><b>Without current</b>, it is the lowest potential between a discharge and the next charge, accepted once the potential has climbed back by 20 % of its full range.</li>
      </ul>
      <p>Both routes land on the same point. Right after it the potential jumps up because of the cell's internal resistance, the IR drop [#S.ir,#Z.ir], so the minimum is easy to pin down.</p>
      <p>The shared point is counted once in charge and energy totals: in the cycle it ends.</p>`],
    electrode: ['How Cs, energy and power are calculated', `
      <p class="lead">GCD curves of real electrodes are rarely straight [#P.plateau], so by default C<sub>s</sub> uses the area under the discharge curve instead of a single slope [#P.eq7].</p>
      ${eqs([['C<sub>s</sub> = 2 · I<sub>m</sub> · ∫V dt / ΔV²', 'Eq. 7 · F/g'], ['Q<sub>s</sub> = C<sub>s</sub> · ΔV', 'Eq. 6 · C/g'], ['η = Δt<sub>d</sub> / Δt<sub>c</sub> × 100', 'Eq. 8 · %'], ['R<sub>ESR</sub> = ΔU / ΔI', 'Eq. 9 · Ω'], ['E = C<sub>s</sub> · ΔV² / 7.2 &nbsp;·&nbsp; P = 3600 · E / Δt<sub>d</sub>', 'Eqs. 14–15 · Wh/kg, W/kg']])}
      <h3>How each term is taken from your data</h3>
      <ul>
        <li><b>I<sub>m</sub></b> = mean discharge current ÷ active mass.</li>
        <li><b>No mass?</b> Enter the electrode area instead to get areal values (mF/cm², mC/cm², µWh/cm², mW/cm²) from the same equations with the area in place of the mass. With neither, only values that need no normalisation are shown.</li>
        <li><b>∫V dt</b> = area under the discharge curve, measured above its end potential, so it works for any window, not only 0–x V.</li>
        <li><b>ΔV</b> = discharge window after the IR drop (default) or the full window including it (under <b>Equations</b>).</li>
        <li><b>η</b> uses times [#P.eq8]. It equals the charge-based efficiency only when charge and discharge currents are equal; both are in the results table.</li>
        <li><b>ESR</b> is the IR drop at the switch divided by the current step [#P.eq9].</li>
      </ul>
      <h3>Symmetric device</h3>
      <p>Choose <b>Symmetric two-electrode device</b> to multiply C<sub>s</sub> by 4 [#P.eq13], with m the active mass of both electrodes [#S.four]. Energy and power then follow Eqs. 14–15 [#P.eq14]. Note that some guidelines compute device energy from the cell capacitance (C<sub>s</sub>/4), which gives values 4× lower; state which convention you use.</p>
      <p>A straight-line discharge gives the same C<sub>s</sub> by the area and linear methods. For curved, battery-like profiles, capacity (C/g or mAh/g) is the safer headline number [#B.faradaic].</p>`],
    overview: ['Full run', `
      <p class="lead">The whole experiment at a glance: potential against time.</p>
      <ul>
        <li><b style="color:#0b7f8c">Teal</b> is rising potential (charge), <b style="color:#d08916">amber</b> is falling potential (discharge), dashed lines are cycle boundaries.</li>
        <li>Click anywhere to open that cycle. Type a cycle range, such as 1–50, to zoom in; <b>All</b> zooms back out.</li>
        <li>For big files each pixel column keeps its highest and lowest point, so no peak is lost.</li>
      </ul>`],
    inspector: ['One cycle', `
      <p class="lead">The selected cycle's curve and its key numbers. Every value for every cycle is in <b>Results per cycle</b> just below.</p>
      ${eqs([['C<sub>s</sub> = 2 · I<sub>m</sub> · ∫V dt / ΔV²', 'Eq. 7'], ['η = Δt<sub>d</sub> / Δt<sub>c</sub> × 100', 'Eq. 8'], ['R<sub>ESR</sub> = ΔU / ΔI', 'Eq. 9']])}
      <p>C<sub>s</sub> uses the area under this cycle's discharge curve [#P.eq7]. ESR is the IR-drop voltage divided by the current step [#P.eq9,#S.esr].</p>`],
    csmethod: ['Which Cs method to choose', `
      <p class="lead">Look at the shape of the discharge curve.</p>
      ${CS_FIG}
      <h3>Straight line, C<sub>s</sub> = I·Δt / (m·ΔV)</h3>
      <ul>
        <li>Use it when the discharge is a straight line (triangular GCD), as for double-layer, carbon-type electrodes. After the IR drop the rest of such a curve is typically linear [#S.ir].</li>
        <li>Guide: discharge linearity R² ≥ 0.99 (listed in the results table).</li>
      </ul>
      <h3>Area under the curve, C<sub>s</sub> = 2·I<sub>m</sub>·∫V dt / ΔV² (Eq. 7)</h3>
      <ul>
        <li>Use it when the discharge bends or shows a plateau, as for pseudocapacitive, battery-type and hybrid electrodes [#P.plateau,#P.eq7].</li>
        <li>It counts the whole curve, so it does not depend on which two points a slope is drawn through.</li>
      </ul>
      <h3>Good to know</h3>
      <ul>
        <li>For a perfectly straight discharge both formulas give the same value.</li>
        <li>For clearly battery-type curves, the capacitance is not constant, so report capacity (C/g or mAh/g) as the headline number [#B.faradaic,#B.notconst].</li>
      </ul>`],
    t0: ['Time from cycle start', `
      <p class="lead">For each cycle, its first time value t₀ is subtracted from every time in that cycle, so every cycle starts at 0 s and cycles overlay directly.</p>
      ${eqs([['t′ = t − t₀', 't₀ = time of the shared minimum that starts the cycle']])}
      <h3>t₀ for the cycles being exported</h3><ul id="t0Live"></ul>`],
    trends: ['Key trends', `
      <p class="lead">The quantities most often reported for GCD, plotted against cycle number for the cycles selected in the results table.</p>
      <ul>
        <li><b>C<sub>s</sub></b> (Eq. 7) shows capacity fade or activation [#P.eq7].</li>
        <li><b>IR drop</b> rising over cycles means growing internal resistance [#S.ir].</li>
        <li><b>Energy and power density</b> follow Eqs. 14–15 [#P.eq14].</li>
        <li><b>η</b> (Eq. 8) falling means more irreversible side reactions [#P.eq8,#S.ce].</li>
        <li><b>Ragone</b>: energy density against power density, one point per cycle, coloured from early (blue) to late (red).</li>
      </ul>
      <p>The change shown beside each title compares the last selected cycle with the first.</p>`],
    results: ['Results per cycle', `
      <p class="lead">One row per cycle and one column per quantity, so any column can be plotted against <b>Cycle</b> straight away. Use <b>Columns</b> to copy only what you need; the first line of a copy records the equations and mass used.</p>
      ${eqs([['C<sub>s</sub> = 2 · I<sub>m</sub> · ∫V dt / ΔV²', 'Eq. 7'], ['Q<sub>s</sub> = C<sub>s</sub> · ΔV', 'Eq. 6'], ['η = Δt<sub>d</sub> / Δt<sub>c</sub> × 100', 'Eq. 8'], ['E = C<sub>s</sub> ΔV² / 7.2 · P = 3600 E / Δt<sub>d</sub>', 'Eqs. 14–15']])}
      <ul>
        <li><b>Peak potential</b> is the highest potential in the cycle. <b>E at end of charge</b> and <b>E after IR drop</b> sit either side of the switch; their difference is the <b>IR drop</b>, and IR drop ÷ current step is the <b>ESR</b> [#P.eq9].</li>
        <li><b>ΔV used</b>, <b>Area ∫V dt</b>, <b>Discharge current</b> and <b>I<sub>m</sub></b> are the inputs to Eq. 7, listed so every C<sub>s</sub> can be checked by hand [#P.eq7].</li>
        <li><b>Capacitance retention</b> = C<sub>s</sub>(n) / C<sub>s</sub>(first complete cycle).</li>
        <li>Also listed: charge-based coulombic efficiency (Q<sub>d</sub>/Q<sub>c</sub>), coulometric capacity (Σ|I|Δt), and energy efficiency from the integrated charge and discharge energy [#Z.energy].</li>
      </ul>`],
    overlay: ['Overlay cycles', `
      <p class="lead">Lay any cycles on top of each other to see how the curve changes over time.</p>
      <ul>
        <li>Type <code>1, 10, 100-110</code>, <code>1-1000:100</code> (every 100th) or <code>last</code>, up to ${MAX_OVERLAY} cycles.</li>
        <li>Colours run from blue (early) to red (late).</li>
        <li><b>vs capacity</b> starts both charge and discharge at zero, so capacity loss shows up as curves ending earlier.</li>
        <li><b>Copy these cycles</b> exports exactly this set.</li>
      </ul>`],
    stability: ['Stability', `
      <p class="lead">How each quantity changes from cycle to cycle. Click a result card or pick a quantity.</p>
      ${eqs([['Capacitance retention = C<sub>s</sub>(n) / C<sub>s</sub>(first complete cycle) × 100 %', ''], ['η = Δt<sub>d</sub> / Δt<sub>c</sub> × 100', 'Eq. 8']])}
      <ul>
        <li>Constant-current cycling like this is a fair first measure of stability [#S.life].</li>
        <li>A falling coulombic efficiency signals irreversible side reactions, which also shorten cell life [#S.ce].</li>
        <li>Hollow points are edge segments that may be partial. Type a cycle range to zoom.</li>
      </ul>`],
    export: ['Export cycles', `
      <p class="lead">Each cycle gets its own block of columns, ready to overlay in Origin or Excel.</p>
      <ul>
        <li><b>Time</b>, <b>Current</b> and <b>Potential</b> are copied exactly as in your file.</li>
        <li><b>Time from cycle start</b>: t′ = t − t₀, where t₀ is the cycle's first time (its starting minimum). Every cycle then starts at 0 s.</li>
        <li><b>Capacity</b>: Σ|I|·Δt counted from the start of each charge and each discharge, in mAh (or mAh/g with a mass), for potential-vs-capacity plots.</li>
        <li><b>3 consecutive cycles</b> that overlap show the response is stable and repeatable. Skip the first cycles, which are often not yet representative [#S.cond].</li>
        <li>Up to 3,000 cycles per export, because Excel sheets stop at 16,384 columns.</li>
      </ul>`],
  };
  let infoRefs = [];
  function openInfo(key) {
    const [title, body] = INFO[key];
    infoRefs = [];
    const html = body.replace(/\[(#[\w.,#\s]+)\]/g, (_, list) => list.split(',').map(x => {
      const id = x.trim().slice(1), ref = SUPPORT[id].ref;
      if (!infoRefs.includes(ref)) infoRefs.push(ref);
      return `<button type="button" class="cite" data-support="${id}" aria-expanded="false" title="Show the supporting passage">${infoRefs.indexOf(ref) + 1}</button>`;
    }).join(''));
    const used = id => Object.keys(SUPPORT).filter(k => SUPPORT[k].ref === id && body.includes('#' + k));
    const refs = infoRefs.length ? `<h3>References</h3><ol class="refs">${infoRefs.map(id => {
      const r = REFS[id], uses = used(id);
      return `<li><span class="r-title">${r.t}</span><span class="r-meta">${r.a} (${r.y}) · ${r.j}</span>
        <span class="r-ver">${r.ver}</span>
        <span class="r-links"><a class="doi" href="https://doi.org/${r.doi}" target="_blank" rel="noopener">doi:${r.doi} ↗</a>${r.open ? `<a class="doi" href="${r.open[1]}" target="_blank" rel="noopener">${r.open[0]} ↗</a>` : ''}</span>
        <details><summary>Where it supports this page (${uses.length})</summary><ul class="uses">${uses.map(u => `<li><span class="s-loc">${SUPPORT[u].loc}</span>${SUPPORT[u].says}</li>`).join('')}</ul></details></li>`;
    }).join('')}</ol>` : '';
    $('infoTitle').textContent = title;
    $('infoContent').innerHTML = html + refs;
    if (key === 't0' && res) {
      const r = exportRange(), list = r.error ? [] : rangeIdx(r).slice(0, 20);
      $('t0Live').replaceChildren(...(list.length ? list.map(k => el('li', null, `Cycle ${int(k + 1)}: t₀ = ${fmt(res.summary.tStart[k] * units().fT, 6)} s`)) : [el('li', null, 'Choose cycles to export first.')]));
    }
    $('infoModal').hidden = false; $('infoContent').scrollTop = 0; $('closeInfo').focus();
  }
  // Clicking a citation number opens the supporting passage right under the sentence.
  $('infoContent').addEventListener('click', e => {
    const b = e.target.closest('.cite'); if (!b) return;
    const id = b.dataset.support, host = b.closest('li, p'), open = b.getAttribute('aria-expanded') === 'true';
    for (const x of $('infoContent').querySelectorAll('.cite[aria-expanded=true]')) x.setAttribute('aria-expanded', 'false');
    for (const x of $('infoContent').querySelectorAll('.support')) x.remove();
    if (open) return;
    const sp = SUPPORT[id], r = REFS[sp.ref], box = document.createElement(host.tagName === 'LI' ? 'li' : 'div');
    box.className = 'support';
    box.innerHTML = `<div class="s-head"><span>[${infoRefs.indexOf(sp.ref) + 1}] ${r.short} ${r.y}</span><span class="s-loc">${sp.loc}</span></div>` +
      (sp.eq ? `<div class="eq small"><span>${sp.eq}</span></div>` : '') + `<p>${sp.says}</p>` +
      (sp.quote ? `<blockquote>“${sp.quote}”</blockquote>` : '');
    host.after(box); b.setAttribute('aria-expanded', 'true');
  });
  for (const b of document.querySelectorAll('.info')) b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openInfo(b.dataset.info); });
  $('closeInfo').onclick = () => { $('infoModal').hidden = true; };
  $('infoModal').onclick = e => { if (e.target === $('infoModal')) $('infoModal').hidden = true; };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { $('infoModal').hidden = true; $('copyFallback').hidden = true; } });

  // Respect reduced-motion settings: show the logo fully drawn, without the moving reading dots.
  try {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const a of document.querySelectorAll('.logo-anim animate, .logo-anim animateMotion')) a.remove();
      for (const p of document.querySelectorAll('.logo-anim .trace')) p.setAttribute('stroke-dashoffset', '0');
      for (const c of document.querySelectorAll('.logo-anim .reader')) c.remove();
    }
  } catch { /* ignore */ }

  for (const l of document.querySelectorAll('[data-scope-for]')) l.hidden = true;
  refChanged();
  massChanged();
  setMode('three');
})();
