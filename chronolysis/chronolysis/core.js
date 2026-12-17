/*
 * Chronolysis core: parsing, cycle detection, summaries and export.
 * Written as a plain (classic) script so the page also works when index.html
 * is opened directly from disk. The same factory runs inside the Web Worker.
 */
(function (root) {
  function GCDCoreFactory() {
    const DELIMS = { '\t': 'Tab', ';': 'Semicolon', ',': 'Comma', space: 'Whitespace' };

    // Accepts dot decimals, scientific notation and decimal commas ("0,123").
    function toNumber(s) {
      if (s == null) return NaN;
      s = String(s).trim();
      if (s === '') return NaN;
      let n = Number(s);
      if (Number.isFinite(n)) return n;
      if (/^[-+]?\d*,\d+([eE][-+]?\d+)?$/.test(s)) {
        n = Number(s.replace(',', '.'));
        if (Number.isFinite(n)) return n;
      }
      return NaN;
    }

    function splitter(delimiter) {
      if (delimiter === 'space') return line => line.trim().split(/\s+/);
      return line => {
        const fields = [];
        let value = '', quoted = false;
        for (let i = 0; i < line.length; i++) {
          const c = line[i];
          if (c === '"') {
            if (quoted && line[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted;
          } else if (c === delimiter && !quoted) { fields.push(value.trim()); value = ''; }
          else value += c;
        }
        if (quoted) throw Error('Unclosed quote. Multiline quoted cells are not supported.');
        fields.push(value.trim());
        return fields;
      };
    }

    function trimTrailing(fields) {
      let n = fields.length;
      while (n > 0 && fields[n - 1] === '') n--;
      return n === fields.length ? fields : fields.slice(0, n);
    }

    function numericCount(fields) {
      // Number of fields if every non-empty field is numeric, else 0.
      let n = 0;
      for (const f of fields) { if (f === '') continue; if (!Number.isFinite(toNumber(f))) return 0; n++; }
      return n;
    }

    function safeSplit(split, line) { try { return trimTrailing(split(line)); } catch { return null; } }

    function detectDelimiter(lines) {
      const sample = [];
      if (lines.length <= 400) sample.push(...lines);
      else { const mid = Math.floor(lines.length / 2); sample.push(...lines.slice(mid - 100, mid + 100), ...lines.slice(-50)); }
      let best = null, bestScore = 0;
      for (const d of ['\t', ';', ',', 'space']) {
        const split = splitter(d);
        let score = 0;
        for (const line of sample) { const f = safeSplit(split, line); if (f && f.length >= 2 && numericCount(f) >= 2) score++; }
        if (score > bestScore) { best = d; bestScore = score; }
      }
      if (!best) throw Error('No rows with two or more numeric columns were found. Check that the file contains measurement data.');
      return best;
    }

    /**
     * Parse delimited text. Metadata/preamble lines (instrument settings, Ivium .idf
     * headers, section markers) before the numeric block are skipped automatically.
     */
    function parseText(text, delimiter = 'auto') {
      const lines = text.replace(/^\uFEFF/, '').replace(/\u0000/g, '').split(/\r?\n|\r/).filter(l => l.trim());
      if (!lines.length) throw Error('The file is empty.');
      if (delimiter === 'auto') delimiter = detectDelimiter(lines);
      const split = splitter(delimiter);

      // First line that starts a run of numeric rows with a consistent column count.
      let start = -1, columns = 0;
      for (let i = 0; i < lines.length && start < 0; i++) {
        const f = safeSplit(split, lines[i]);
        if (!f || f.length < 2 || numericCount(f) < 2) continue;
        const need = Math.min(5, lines.length - i);
        let ok = true;
        for (let k = 1; k < need; k++) {
          // Following rows may have missing cells, but must not contain text.
          const g = safeSplit(split, lines[i + k]);
          if (!g || g.length > f.length || numericCount(g) < 1) { ok = false; break; }
        }
        if (ok) { start = i; columns = f.length; }
      }
      if (start < 0) throw Error('Could not find a block of numeric measurements. Try another delimiter.');

      let headers = null;
      if (start > 0) {
        const h = safeSplit(split, lines[start - 1]);
        if (h && h.length === columns && numericCount(h) === 0) headers = h.map((x, i) => x || `Column ${i + 1}`);
      }
      // Ivium .idf: the block after "primary_data" is time, current (A), potential (V).
      if (!headers && columns === 3 && lines.slice(Math.max(0, start - 4), start).some(l => /^\s*primary_data\s*$/i.test(l))) headers = ['Time /s', 'I /A', 'E /V'];
      const hasHeader = !!headers;
      if (!headers) headers = Array.from({ length: columns }, (_, i) => `Column ${i + 1}`);
      if (headers.length < 2) throw Error('At least two columns are required. Select the correct delimiter.');

      const rows = [];
      let end = lines.length;
      for (let j = start; j < lines.length; j++) {
        const f = split(lines[j]);
        const t = trimTrailing(f);
        // A non-numeric single-field line after the data (e.g. "secondary_data") ends the block.
        if (t.length < 2 && !Number.isFinite(toNumber(t[0]))) { end = j; break; }
        rows.push(f);
      }
      return {
        headers, rows, hasHeader,
        delimiter, delimiterName: DELIMS[delimiter] || delimiter,
        skippedBefore: start - (hasHeader ? 1 : 0),
        ignoredAfter: lines.length - end,
      };
    }

    function selectData(parsed, timeColumn, voltageColumn, currentColumn = null) {
      if (timeColumn === voltageColumn) throw Error('Choose different time and potential columns.');
      if (currentColumn != null && (currentColumn === timeColumn || currentColumn === voltageColumn)) throw Error('The current column must differ from the time and potential columns.');
      const rows = [];
      let skipped = 0;
      for (const row of parsed.rows) {
        const rawT = row[timeColumn], rawV = row[voltageColumn];
        const t = toNumber(rawT), v = toNumber(rawV);
        if (!Number.isFinite(t) || !Number.isFinite(v)) { skipped++; continue; }
        if (currentColumn != null) {
          const rawI = row[currentColumn], i = toNumber(rawI);
          if (!Number.isFinite(i)) { skipped++; continue; }
          rows.push({ t, v, i, rawT, rawV, rawI });
        } else rows.push({ t, v, rawT, rawV });
      }
      if (rows.length < 3) throw Error('At least three valid numeric measurements are required.');
      return { rows, skipped };
    }

    function percentileRange(values) {
      const sample = [];
      const stride = Math.max(1, Math.floor(values.length / 50000));
      for (let i = 0; i < values.length; i += stride) sample.push(values[i]);
      sample.sort((a, b) => a - b);
      return sample[Math.floor((sample.length - 1) * 0.99)] - sample[Math.floor((sample.length - 1) * 0.01)];
    }

    // Pick likely time and potential columns from headers, then from data shape.
    function guessColumns(parsed) {
      const n = parsed.headers.length;
      const timeRe = /time|^t\s*[\/(\[]|^t$/i;
      const potRe = /potential|voltage|ewe|^e\s*[\/(\[]|^e$|^v\s*[\/(\[]|^v$|^u\s*[\/(\[]|^u$/i;
      const curRe = /current|^i\s*[\/(\[]|^i$|^im?\b/i;
      let time = parsed.hasHeader ? parsed.headers.findIndex(h => timeRe.test(h)) : -1;
      let voltage = parsed.hasHeader ? parsed.headers.findIndex((h, i) => i !== time && potRe.test(h)) : -1;
      let current = parsed.hasHeader ? parsed.headers.findIndex((h, i) => i !== time && i !== voltage && curRe.test(h)) : -1;
      if (time >= 0 && voltage >= 0) return { time, voltage, current: current >= 0 ? current : null };

      const stride = Math.max(1, Math.floor(parsed.rows.length / 4000));
      const cols = Array.from({ length: n }, () => []);
      for (let r = 0; r < parsed.rows.length; r += stride) {
        const row = parsed.rows[r];
        for (let c = 0; c < n; c++) cols[c].push(toNumber(row[c]));
      }
      if (time < 0) {
        time = cols.findIndex(v => {
          const f = v.filter(Number.isFinite); if (f.length < 3 || f.at(-1) <= f[0]) return false;
          let bad = 0; for (let i = 1; i < f.length; i++) if (f[i] < f[i - 1]) bad++;
          return bad <= f.length * 0.01;
        });
        if (time < 0) time = 0;
      }
      if (voltage < 0) {
        let best = -1, bestScore = -1;
        for (let c = 0; c < n; c++) {
          if (c === time) continue;
          const v = cols[c].filter(Number.isFinite);
          if (v.length < 3) continue;
          const range = percentileRange(v);
          if (!(range > 0)) continue;
          const cycles = separate(v.map(x => ({ v: x })), range * 0.2).cycles.length;
          let moving = 0; for (let i = 1; i < v.length; i++) if (v[i] !== v[i - 1]) moving++;
          const score = cycles * (moving / (v.length - 1)) + moving / (v.length * 1000);
          if (score > bestScore) { bestScore = score; best = c; }
        }
        voltage = best >= 0 ? best : (time === 0 ? 1 : 0);
      }
      if (current < 0) {
        // A GCD current column holds two plateaus of opposite sign.
        current = cols.findIndex((v, c) => {
          if (c === time || c === voltage) return false;
          const f = v.filter(Number.isFinite); if (f.length < 3) return false;
          const max = Math.max(...f.map(Math.abs)); if (!(max > 0)) return false;
          const pos = f.filter(x => x > max * 0.2).length, neg = f.filter(x => x < -max * 0.2).length;
          return pos > f.length * 0.1 && neg > f.length * 0.1;
        });
      }
      return { time, voltage, current: current >= 0 ? current : null };
    }

    // Hysteresis: confirm a trough only after both a substantial fall and rise.
    // Adjacent cycles intentionally share the original discharge-minimum row.
    function separate(rows, threshold, { windowMin = null, windowMax = null, eStep = null } = {}) {
      if (!(threshold > 0 && Number.isFinite(threshold))) throw Error('Voltage reversal threshold must be greater than zero.');
      if (eStep != null && !(Number.isFinite(eStep) && eStep > 0)) throw Error('E step must be greater than zero in input potential units.');
      const tolerance = eStep ?? ((windowMax != null && windowMin != null) ? (windowMax - windowMin) * 0.01 : 0);
      let mode = 'unknown', low = rows[0].v, high = low, lowIndex = 0;
      const cuts = [];
      for (let i = 1; i < rows.length; i++) {
        const v = rows[i].v;
        if (mode === 'unknown') {
          if (v < low) { low = v; lowIndex = i; }
          if (v > high) high = v;
          if (v - low >= threshold) { mode = 'up'; high = v; }
          else if (high - v >= threshold) { mode = 'down'; low = v; lowIndex = i; }
        } else if (mode === 'up') {
          if (v > high) high = v;
          if (high - v >= threshold) { mode = 'down'; low = v; lowIndex = i; }
        } else {
          if (v < low) { low = v; lowIndex = i; }
          if (v - low >= threshold) {
            if (lowIndex > 0 && (windowMax == null || high >= windowMax - tolerance) && (windowMin == null || low <= windowMin + tolerance)) cuts.push(lowIndex);
            mode = 'up'; high = v;
          }
        }
      }
      const bounds = [0, ...cuts, rows.length];
      return { cuts, cycles: bounds.slice(0, -1).map((start, i) => ({ start, end: i < cuts.length ? bounds[i + 1] + 1 : rows.length })) };
    }

    /**
     * Cycle boundary = the discharge minimum: the last discharging point before the current turns
     * positive again. As with the potential method, that point ends one cycle and starts the next.
     * Currents within ±deadband (default 5% of the largest |I|) count as rest and never start a cycle.
     */
    function currentSign(rows, deadbandFraction = 0.05) {
      let max = 0;
      for (const r of rows) { const a = Math.abs(r.i); if (a > max) max = a; }
      if (!(max > 0)) throw Error('The current column is zero throughout. Choose another column or split by potential.');
      const band = max * deadbandFraction;
      return r => r.i > band ? 1 : r.i < -band ? -1 : 0;
    }
    function separateByCurrent(rows, deadbandFraction = 0.05) {
      const sign = currentSign(rows, deadbandFraction);
      const cuts = [];
      let last = 0, lastNeg = -1;
      for (let j = 0; j < rows.length; j++) {
        const sg = sign(rows[j]);
        if (sg === 0) continue;
        if (sg === 1 && last === -1 && lastNeg > 0) cuts.push(lastNeg);
        if (sg === -1) lastNeg = j;
        last = sg;
      }
      const bounds = [0, ...cuts, rows.length];
      return { cuts, cycles: bounds.slice(0, -1).map((start, k) => ({ start, end: k < cuts.length ? bounds[k + 1] + 1 : rows.length })) };
    }

    function automaticThreshold(rows) {
      const range = percentileRange(rows.map(r => r.v));
      if (range <= 0) throw Error('No usable voltage range. Enter a manual threshold or check the potential column.');
      return range * 0.2;
    }

    function makeBatches(count, size = 3000) {
      if (!Number.isInteger(count) || count < 1 || !Number.isInteger(size) || size < 1) throw Error('Batch sizes and cycle counts must be positive whole numbers.');
      const groups = [];
      for (let from = 0; from < count; from += size) groups.push({ from, to: Math.min(from + size, count) });
      return groups;
    }

    /**
     * Per-cycle quantities in the file's own units (no unit conversion here; the page scales them).
     * Without current: charge = start -> highest potential, discharge = highest potential -> cycle end.
     * With current: each row's current holds until the next row (exact for constant-current steps), so
     *   t_c, t_d = time at positive / negative current, Q = sum |I| dt, E = sum |I| V dt.
     * IR drop = V(last charge point) - V(first discharge point); dI = I(last charge) - I(first discharge).
     * Discharge window dV_d = V(first discharge point) - V(last discharge point), i.e. after the IR drop.
     */
    function cycleSummary(rows, cycles, { byCurrent = false } = {}) {
      const n = cycles.length, F = () => new Float64Array(n);
      const hasCharge = rows.length > 0 && rows[0].i != null;
      const out = {
        tStart: F(), tCharge: F(), tDischarge: F(), vMin: F(), vMax: F(), efficiency: F(),
        points: new Uint32Array(n), edge: new Uint8Array(n), hasCharge,
      };
      out.tEnd = F();
      if (hasCharge) Object.assign(out, { qCharge: F(), qDischarge: F(), eCharge: F(), eDischarge: F(), irDrop: F(), dI: F(), dVd: F(), vEndCharge: F(), vAfterIR: F(), vEnd: F(), area: F(), iDis: F(), r2: F() });
      const sign = hasCharge ? currentSign(rows) : null;
      const dtAt = j => j + 1 < rows.length ? rows[j + 1].t - rows[j].t : (j > 0 ? rows[j].t - rows[j - 1].t : 0);
      for (let k = 0; k < n; k++) {
        const { start, end } = cycles[k];
        // A cycle's own minimum is the one that ends it; its first row is the previous cycle's minimum.
        let peak = start, lo = Infinity, hi = -Infinity;
        for (let j = k > 0 && end - start > 1 ? start + 1 : start; j < end; j++) {
          const v = rows[j].v;
          if (v > hi) { hi = v; peak = j; }
          if (v < lo) lo = v;
        }
        out.tStart[k] = rows[start].t; out.tEnd[k] = rows[end - 1].t; out.vMin[k] = lo; out.vMax[k] = hi; out.points[k] = end - start;
        if (!hasCharge) {
          const tc = rows[peak].t - rows[start].t, td = rows[end - 1].t - rows[peak].t;
          out.tCharge[k] = tc; out.tDischarge[k] = td;
          out.efficiency[k] = tc > 0 ? (td / tc) * 100 : NaN;
          out.edge[k] = n > 1 && (k === 0 || k === n - 1) ? 1 : 0;
          continue;
        }
        // The boundary (minimum) row is shared: its interval belongs to the cycle it ends, so later cycles skip it.
        const first = k > 0 ? start + 1 : start;
        let tc = 0, td = 0, qc = 0, qd = 0, ec = 0, ed = 0, firstSign = 0, prev = -1, prevSign = 0;
        let ir = NaN, dI = NaN, vdStart = NaN, vdEnd = NaN, vEndCharge = NaN;
        // Area under the discharge curve (trapezoid over discharging points): ∫E dt and its time span.
        let intV = 0, tFirst = NaN, tLast = NaN, prevD = -1;
        // Straight-line fit of E vs t over the discharge (R² near 1 = linear, capacitive discharge).
        let nD = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
        for (let j = first; j < end; j++) {
          const r = rows[j], dt = dtAt(j), sg = sign(r);
          if (!firstSign && sg) firstSign = sg;
          if (sg > 0) { tc += dt; qc += r.i * dt; ec += r.i * r.v * dt; }
          else if (sg < 0) {
            td += dt; qd -= r.i * dt; ed -= r.i * r.v * dt; vdEnd = r.v;
            if (prevD >= 0 && prevD === j - 1) intV += 0.5 * (rows[prevD].v + r.v) * (r.t - rows[prevD].t);
            if (Number.isNaN(tFirst)) tFirst = r.t;
            tLast = r.t; prevD = j;
            { const x = r.t - tFirst, y = r.v; nD++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
            if (prevSign > 0 && Number.isNaN(ir)) { ir = rows[prev].v - r.v; dI = rows[prev].i - r.i; vdStart = r.v; vEndCharge = rows[prev].v; }
          }
          if (sg) { prev = j; prevSign = sg; }
        }
        out.tCharge[k] = tc; out.tDischarge[k] = td;
        out.qCharge[k] = qc; out.qDischarge[k] = qd; out.eCharge[k] = ec; out.eDischarge[k] = ed;
        out.irDrop[k] = ir; out.dI[k] = dI; out.dVd[k] = vdStart - vdEnd;
        out.vEndCharge[k] = vEndCharge; out.vAfterIR[k] = vdStart; out.vEnd[k] = vdEnd;
        // ∫(E − E_end) dt: area measured from the end-of-discharge potential, so it holds for any window.
        out.area[k] = Number.isNaN(tFirst) ? NaN : intV - vdEnd * (tLast - tFirst);
        out.iDis[k] = td > 0 ? qd / td : NaN; // mean discharge current
        { const vx = nD * sxx - sx * sx, vy = nD * syy - sy * sy, cxy = nD * sxy - sx * sy; out.r2[k] = nD > 2 && vx > 0 && vy > 0 ? (cxy * cxy) / (vx * vy) : NaN; }
        out.efficiency[k] = qc > 0 ? (qd / qc) * 100 : NaN;
        out.edge[k] = n > 1 && (byCurrent
          ? (k === 0 && firstSign !== 1) || (k === n - 1 && td === 0)
          : (k === 0 || k === n - 1)) ? 1 : 0;
      }
      return out;
    }

    /** Unit factor to SI implied by a column header such as "I /mA", "Time (min)" or "E /mV". */
    function unitFromHeader(kind, header) {
      const h = String(header || '');
      const u = (h.match(/[\/(\[]\s*([^\])/]+?)\s*[\])]?\s*$/) || [])[1] || '';
      if (kind === 'time') return /^ms$/i.test(u) ? 0.001 : /^min$/i.test(u) ? 60 : /^h$/i.test(u) ? 3600 : 1;
      if (kind === 'current') return /^nA$/.test(u) ? 1e-9 : /^(uA|µA|μA)$/.test(u) ? 1e-6 : /^mA$/.test(u) ? 1e-3 : /^A$/.test(u) ? 1 : null;
      if (kind === 'potential') return /^mV$/.test(u) ? 1e-3 : 1;
      return 1;
    }

    /** Parse "1, 5, 10-20, 100-1000:100, last" into sorted unique 0-based indices (max `limit`). */
    function parseCycleList(text, count, limit = 50) {
      const out = new Set(), bad = [];
      for (let part of String(text).replace(/\s*([-–:])\s*/g, '$1').split(/[,;\s]+/)) {
        part = part.trim().toLowerCase();
        if (!part) continue;
        const num = x => x === 'last' ? count : x === 'first' ? 1 : Number(x);
        const m = part.match(/^(\w+)\s*[-–]\s*(\w+)(?::(\d+))?$/);
        if (m) {
          const a = num(m[1]), b = num(m[2]), step = m[3] ? Number(m[3]) : 1;
          if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > count || b < a || step < 1) { bad.push(part); continue; }
          for (let c = a; c <= b && out.size <= limit; c += step) out.add(c - 1);
        } else {
          const c = num(part);
          if (!Number.isInteger(c) || c < 1 || c > count) { bad.push(part); continue; }
          out.add(c - 1);
        }
      }
      const list = [...out].sort((x, y) => x - y);
      return { indices: list.slice(0, limit), truncated: list.length > limit, bad };
    }

    function csvCell(s, delimiter) {
      s = s == null ? '' : String(s);
      return delimiter === ',' && /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }

    const FIELD_NAMES = { t: 'Time', t0: 'Time from start', i: 'Current', v: 'Potential', vc: 'Potential', q: 'Capacity' };
    const clean = x => String(Number(x.toPrecision(12)));
    // t0: time from the cycle's first point, t' = t - t0 (t0 = time of the shared minimum that starts the cycle).
    function cellText(rows, c, r, f, reset) {
      if (f === 't') return reset ? clean(r.t - rows[c.start].t) : r.rawT;
      if (f === 't0') return clean(r.t - rows[c.start].t);
      return f === 'i' ? r.rawI : r.rawV;
    }
    /**
     * Wide layout: one block of columns per cycle, a blank column between blocks.
     * Field q = capacity accumulated since the current last changed sign (charge and discharge each start at 0),
     * as sum |I| dt times qScale (e.g. to mAh or mAh/g); qUnit labels it.
     */
    // vc = potential converted to another reference scale: E + vOffset (file units); vcLabel names the scale.
    function* wideLines(rows, cycles, { reset = false, delimiter = '\t', offset = 0, fields = ['t', 'v'], numbers = null, qScale = 1, qUnit = '', vOffset = 0, vcLabel = '' } = {}) {
      const name = f => f === 'q' && qUnit ? `${FIELD_NAMES.q} (${qUnit})` : f === 'vc' ? `Potential ${vcLabel}`.trim() : FIELD_NAMES[f];
      yield cycles.flatMap((_, i) => [...(i ? [''] : []), ...fields.map(f => `Cycle ${numbers ? numbers[i] : i + offset + 1} ${name(f)}`)]).join(delimiter) + '\n';
      let length = 0;
      for (const c of cycles) length = Math.max(length, c.end - c.start);
      const wantQ = fields.includes('q') && rows[0].i != null;
      const sign = wantQ ? currentSign(rows) : null;
      const q = new Float64Array(cycles.length), lastSign = new Int8Array(cycles.length);
      for (let j = 0; j < length; j++) {
        const out = [];
        for (const [ci, c] of cycles.entries()) {
          if (ci) out.push('');
          const r = j < c.end - c.start ? rows[c.start + j] : null;
          if (r && wantQ) {
            const sg = sign(r);
            if (sg && lastSign[ci] && sg !== lastSign[ci]) q[ci] = 0;
            if (sg) lastSign[ci] = sg;
          }
          for (const f of fields) out.push(!r ? '' : f === 'q' ? (wantQ ? String(Number((q[ci] * qScale).toPrecision(8))) : '') : f === 'vc' ? clean(r.v + vOffset) : csvCell(cellText(rows, c, r, f, reset), delimiter));
          if (r && wantQ && c.start + j + 1 < rows.length) q[ci] += Math.abs(r.i) * (rows[c.start + j + 1].t - r.t);
        }
        yield out.join(delimiter) + '\n';
      }
    }

    return { toNumber, parseText, detectDelimiter, selectData, guessColumns, separate, separateByCurrent, automaticThreshold, makeBatches, cycleSummary, unitFromHeader, parseCycleList, wideLines, cellText, csvCell };
  }
  root.GCDCoreFactory = GCDCoreFactory;
  root.GCDCore = GCDCoreFactory();
})(typeof self !== 'undefined' ? self : globalThis);
