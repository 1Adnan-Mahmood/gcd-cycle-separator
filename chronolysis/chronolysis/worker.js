/*
 * Background processing. app.js runs this inside a Web Worker built from a Blob,
 * or on the main thread if workers are unavailable (e.g. some file:// setups).
 * `core` is the object returned by GCDCoreFactory(); `post` sends a message back.
 */
(function (root) {
  function GCDWorkerMain(core, post) {
    const MAX_EXPORT = 3000;
    let parsed = null, rows = null, result = null, byCurrent = false;

    function buildCsv(lines, limit, tooBig) {
      const chunks = [];
      let size = 0, buffer = '';
      for (const line of lines) {
        size += line.length;
        if (size > limit) throw Error(tooBig);
        buffer += line;
        if (buffer.length > 1_000_000) { chunks.push(buffer); buffer = ''; }
      }
      chunks.push(buffer);
      return chunks;
    }
    // Downsampled trace of rows [a, b), keeping each bucket's min and max so peaks survive.
    function trace(a, b) {
      const sample = [], bucket = Math.max(1, Math.ceil((b - a) / 2500));
      for (let i = a; i < b; i += bucket) {
        const end = Math.min(b, i + bucket);
        let lo = i, hi = i;
        for (let j = i; j < end; j++) { if (rows[j].v < rows[lo].v) lo = j; if (rows[j].v > rows[hi].v) hi = j; }
        for (const j of lo < hi ? [lo, hi] : lo > hi ? [hi, lo] : [lo]) sample.push([j, rows[j].t, rows[j].v]);
      }
      if (sample.at(-1)[0] !== b - 1) sample.push([b - 1, rows[b - 1].t, rows[b - 1].v]);
      return sample;
    }
    function baseIndex(summary) { for (let i = 0; i < summary.edge.length; i++) if (!summary.edge[i]) return i; return 0; }

    // Downsampled curve of one cycle: [time from start, E, |Q| since the last current reversal, sign].
    function curve(index, maxPoints) {
      const c = result.cycles[index], n = c.end - c.start, step = Math.max(1, Math.ceil(n / maxPoints));
      const hasI = rows[0].i != null, out = [];
      let q = 0, lastSign = 0, max = 0;
      if (hasI) for (let j = c.start; j < c.end; j++) max = Math.max(max, Math.abs(rows[j].i));
      for (let j = c.start; j < c.end; j++) {
        const r = rows[j];
        let sg = 0;
        if (hasI) {
          sg = r.i > max * 0.05 ? 1 : r.i < -max * 0.05 ? -1 : 0;
          if (sg && lastSign && sg !== lastSign) { q = 0; out.push([r.t - rows[c.start].t, r.v, 0, sg, 1]); }
          if (sg) lastSign = sg;
        }
        if ((j - c.start) % step === 0 || j === c.end - 1) out.push([r.t - rows[c.start].t, r.v, q, lastSign, 0]);
        if (hasI && j + 1 < rows.length) q += Math.abs(r.i) * (rows[j + 1].t - r.t);
      }
      return out;
    }

    return function handle(data) {
      try {
        if (data.action === 'parse') {
          parsed = core.parseText(data.text, data.delimiter);
          rows = result = null;
          const guess = core.guessColumns(parsed);
          post({
            type: 'parsed', headers: parsed.headers, count: parsed.rows.length, guess,
            example: parsed.rows[0], hasHeader: parsed.hasHeader, delimiterName: parsed.delimiterName,
            skippedBefore: parsed.skippedBefore, ignoredAfter: parsed.ignoredAfter,
          });
        }

        if (data.action === 'separate') {
          if (!parsed) throw Error('Load measurements first.');
          const selected = core.selectData(parsed, data.timeColumn, data.voltageColumn, data.currentColumn ?? null);
          rows = selected.rows;
          byCurrent = data.method === 'current' && data.currentColumn != null;
          let observedMin = Infinity, observedMax = -Infinity, monotonic = true;
          for (let i = 0; i < rows.length; i++) {
            const v = rows[i].v;
            if (v < observedMin) observedMin = v;
            if (v > observedMax) observedMax = v;
            if (i && rows[i].t < rows[i - 1].t) monotonic = false;
          }
          if (byCurrent) result = core.separateByCurrent(rows);
          else {
            const lower = data.windowMin ?? observedMin, upper = data.windowMax ?? observedMax;
            if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper <= lower) throw Error('Window maximum must be greater than minimum.');
            const threshold = data.windowMin != null || data.windowMax != null ? (upper - lower) * 0.2 : core.automaticThreshold(rows);
            result = core.separate(rows, threshold, { windowMin: data.windowMin, windowMax: data.windowMax, eStep: data.eStep });
          }
          const summary = core.cycleSummary(rows, result.cycles, { byCurrent });

          const sample = trace(0, rows.length);

          post({
            type: 'result', cycles: result.cycles, cuts: result.cuts, count: rows.length, skipped: selected.skipped,
            observedMin, observedMax, monotonic, sample, summary, baseIndex: baseIndex(summary),
            method: byCurrent ? 'current' : 'potential', hasCurrent: data.currentColumn != null,
          });
        }

        if (data.action === 'trace') {
          const a = result.cycles[data.from].start, b = result.cycles[data.to - 1].end;
          post({ type: 'trace', token: data.token, from: data.from, to: data.to, sample: trace(a, b) });
        }

        if (data.action === 'cycle') post({ type: 'cycle', index: data.index, points: curve(data.index, 2000) });

        if (data.action === 'overlay') {
          const per = Math.max(150, Math.floor(30000 / Math.max(1, data.indices.length)));
          post({ type: 'overlay', token: data.token, curves: data.indices.map(i => ({ index: i, points: curve(i, Math.min(1500, per)) })) });
        }

        if (data.action === 'preview') {
          const idx = data.indices.slice(0, 6), cycles = idx.map(i => result.cycles[i]);
          let max = 0;
          for (const c of cycles) max = Math.max(max, c.end - c.start);
          const gen = core.wideLines(rows, cycles, { delimiter: '\t', fields: data.fields, numbers: idx.map(i => i + 1), qScale: data.qScale, qUnit: data.qUnit, vOffset: data.vOffset || 0, vcLabel: data.vcLabel || '' });
          const head = gen.next().value.replace(/\n$/, '').split('\t'), cells = [];
          for (const line of gen) { if (cells.length >= data.rowLimit) break; cells.push(line.replace(/\n$/, '').split('\t')); }
          post({ type: 'preview', head, cells, per: data.fields.length, total: data.indices.length, rowStart: 0, max });
        }

        if (data.action === 'export') {
          const idx = data.indices;
          if (!idx.length || idx.some(i => !Number.isInteger(i) || i < 0 || i >= result.cycles.length)) throw Error('Choose valid cycles.');
          if (idx.length > MAX_EXPORT) throw Error(`One export can hold up to ${MAX_EXPORT.toLocaleString()} cycles. Choose fewer.`);
          const lines = core.wideLines(rows, idx.map(i => result.cycles[i]), { delimiter: data.copy ? '\t' : ',', fields: data.fields || ['t', 'v'], numbers: idx.map(i => i + 1), qScale: data.qScale, qUnit: data.qUnit, vOffset: data.vOffset || 0, vcLabel: data.vcLabel || '' });
          const chunks = buildCsv(lines, data.copy ? 20_000_000 : 150_000_000,
            data.copy ? 'Too much data for the clipboard. Download the CSV instead, or export fewer cycles.' : 'This CSV would exceed 150 MB. Export fewer cycles at a time.');
          post(data.copy ? { type: 'export', copy: true, text: chunks.join(''), label: data.label, file: data.file }
            : { type: 'export', copy: false, blob: new Blob(chunks, { type: 'text/csv;charset=utf-8' }), label: data.label, file: data.file });
        }
      } catch (e) {
        post({ type: 'error', action: data.action, message: e.message });
      }
    };
  }
  root.GCDWorkerMain = GCDWorkerMain;
})(typeof self !== 'undefined' ? self : globalThis);
