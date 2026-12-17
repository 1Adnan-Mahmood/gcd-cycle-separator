import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
// core.js is a classic browser script; run it in a sandbox and take its exports.
vm.runInThisContext(fs.readFileSync(new URL('../core.js',import.meta.url),'utf8'));
const {parseText,selectData,separate,automaticThreshold,wideLines,makeBatches,guessColumns,cycleSummary,separateByCurrent}=globalThis.GCDCore;
function experiment(n){let rows=[],t=0;for(let c=0;c<n;c++){for(let j=0;j<10;j++)rows.push({t:t++,v:j/10,rawT:String(t-1),rawV:String(j/10)});for(let j=10;j>0;j--)rows.push({t:t++,v:j/10,rawT:String(t-1),rawV:String(j/10)});}rows.push({t,v:0,rawT:String(t),rawV:'0'});return rows;}
test('three cycles with no missing or duplicated rows',()=>{const rows=experiment(3),r=separate(rows,.2);assert.equal(r.cycles.length,3);assert.deepEqual(r.cuts,[20,40]);assert.deepEqual(r.cycles.flatMap((c,i)=>rows.slice(c.start+(i?1:0),c.end)),rows);for(let i=1;i<r.cycles.length;i++)assert.equal(r.cycles[i-1].end-1,r.cycles[i].start);});
test('ten thousand cycles',()=>{const rows=experiment(10000),r=separate(rows,automaticThreshold(rows));assert.equal(r.cycles.length,10000);assert.equal(r.cycles.reduce((n,c)=>n+c.end-c.start,0),rows.length+9999);});
test('small fluctuations do not create false cycles',()=>{const rows=experiment(3);rows.forEach((r,i)=>r.v+=i%2?.004:-.004);assert.equal(separate(rows,.2).cycles.length,3);});
test('recording begins during discharge',()=>{const rows=experiment(3).slice(15);assert.equal(separate(rows,.2).cycles.length,3);});
test('monotonic and constant recordings remain one segment',()=>{assert.equal(separate(experiment(1).slice(0,8),.2).cycles.length,1);assert.equal(separate([{v:0},{v:0},{v:0}],.2).cycles.length,1);});
test('quoted headers, BOM, tab and scientific notation',()=>{const p=parseText('\uFEFF"Time", "Potential"\r\n0,1e-3\r\n1,0.2\r\n2,0.3');assert.equal(selectData(p,0,1).rows[0].v,.001);assert.deepEqual([...parseText('0\t.1\n1\t.2').headers],['Column 1','Column 2']);});
test('bad selected rows are explicitly counted',()=>{const p=parseText('t,v\n0,0\n1,\n2,0.1\n3,0.2');assert.equal(selectData(p,0,1).skipped,1);});
test('wide export preserves exact text with blank columns',()=>{const rows=experiment(2);const r=separate(rows,.2);const lines=[...wideLines(rows,r.cycles)];assert.equal(lines[0],'Cycle 1 Time\tCycle 1 Potential\t\tCycle 2 Time\tCycle 2 Potential\n');assert.equal(lines[1],'0\t0\t\t20\t0\n');assert.equal(lines.at(-1),'20\t0\t\t40\t0\n');assert.equal(rows[r.cycles[0].end-1].v,0);assert.equal(rows[r.cycles[1].start].v,0);});
test('invalid settings rejected',()=>{assert.throws(()=>separate(experiment(1),0));assert.throws(()=>selectData(parseText('t,v\n0,0'),0,0));assert.throws(()=>parseText(''));});

test('E-step tolerance accepts near-window peaks and troughs plus overshoots',()=>{for(const [peak,low]of [[.397,.003],[.399,-.002],[.4004,-.004]]){const vs=[0,.2,peak,.2,low,.2,peak,.2,low];const rows=vs.map(v=>({v}));const r=separate(rows,.08,{windowMin:0,windowMax:.4,eStep:.004});assert.equal(r.cycles.length,2);assert.equal(r.cycles[0].end-1,r.cycles[1].start);}});
test('small reversals away from window endpoints do not count as full cycles',()=>{const rows=[0,.2,.399,.2,.1,.2,.399,.2,0].map(v=>({v}));assert.equal(separate(rows,.08,{windowMin:0,windowMax:.4,eStep:.004}).cycles.length,1);});

test('mandatory grouping at 3000-cycle boundary',()=>{assert.deepEqual(makeBatches(3000),[{from:0,to:3000}]);assert.deepEqual(makeBatches(3001),[{from:0,to:3000},{from:3000,to:3001}]);assert.deepEqual(makeBatches(10000),[{from:0,to:3000},{from:3000,to:6000},{from:6000,to:9000},{from:9000,to:10000}]);});

test('Ivium-style metadata before the header is skipped',()=>{
  const text='Title\tGCD\nCurrent\t1E-3 A\n\nTime /s\tE /V\tI /A\n0\t0\t1E-3\n1\t0.4\t1E-3\n2\t0.8\t-1E-3\n3\t0.4\t-1E-3\n4\t0\t1E-3\n5\t0.4\t1E-3\n';
  const p=parseText(text);assert.deepEqual([...p.headers],['Time /s','E /V','I /A']);assert.equal(p.rows.length,6);assert.equal(p.skippedBefore,2);
  const g=guessColumns(p);assert.equal(g.time,0);assert.equal(g.voltage,1);
});
test('Ivium .idf primary_data block without header, trailing section ignored',()=>{
  let text='[Header]\nMconfig.method=Chronopotentiometry\nprimary_data\n3\n41\n';
  for(let c=0;c<2;c++){for(let i=0;i<10;i++)text+=`  ${c*20+i}  1.0E-3  ${(i/10).toExponential(4)}\n`;for(let i=10;i>0;i--)text+=`  ${c*20+20-i}  -1.0E-3  ${(i/10).toExponential(4)}\n`;}
  text+='  40  1.0E-3  0.0000E+0\nsecondary_data\n2\n3\n1 2\n3 4\n5 6\n';
  const p=parseText(text);assert.equal(p.delimiter,'space');assert.deepEqual([...p.headers],['Time /s','I /A','E /V']);assert.equal(p.rows.length,41);assert.ok(p.ignoredAfter>=1);
  const g=guessColumns(p);assert.equal(g.time,0);assert.equal(g.voltage,2);assert.equal(g.current,1);
  const rows=selectData(p,g.time,g.voltage).rows;assert.equal(separate(rows,automaticThreshold(rows)).cycles.length,2);
});
test('decimal commas with semicolons are read, and CSV export quotes them',()=>{
  const p=parseText('t;E\n0;0,0\n1;0,5\n2;1,0\n3;0,5\n4;0,0\n5;0,5\n6;1,0\n7;0,5\n8;0,0');
  assert.equal(p.delimiter,';');const {rows}=selectData(p,0,1);assert.equal(rows[1].v,.5);
  const r=separate(rows,.2);assert.equal(r.cycles.length,2);
  const lines=[...wideLines(rows,r.cycles,{delimiter:','})];assert.equal(lines[2],'1,"0,5",,5,"0,5"\n');
});
test('cycle summary gives charge/discharge times and edge flags',()=>{
  const rows=experiment(3),r=separate(rows,.2),s=cycleSummary(rows,r.cycles);
  assert.equal(s.points.length,3);assert.equal(s.tCharge[1],10);assert.equal(s.tDischarge[1],10);assert.deepEqual([...s.edge],[1,0,1]);
});
test('time reset option starts each cycle at zero',()=>{const rows=experiment(2),r=separate(rows,.2);const lines=[...wideLines(rows,r.cycles,{reset:true})];assert.equal(lines[1],'0\t0\t\t0\t0\n');});

// Ivium "Result data" paste: Time, I, E with IR drop at each switch (three cycles).
const iviumPaste=`Time /s\tI /mA\tE /V
0.200\t7.341\t0.373
0.400\t7.347\t0.403
0.600\t7.350\t0.414
0.800\t-7.962\t0.421
1.000\t-7.969\t0.393
1.200\t-8.049\t0.062
1.400\t7.289\t0.359
1.600\t7.341\t0.396
1.800\t7.318\t0.505
2.000\t-7.966\t0.418
2.200\t-7.989\t0.391
2.400\t-8.045\t0.098
2.600\t7.306\t0.369
2.800\t7.342\t0.400
3.000\t7.336\t0.506
3.200\t-8.005\t0.424
3.400\t-7.994\t0.396
3.600\t-8.064\t0.088`;
test('Ivium paste: current column detected, boundary at the shared discharge minimum',()=>{
  const p=parseText(iviumPaste),g=guessColumns(p);assert.deepEqual([g.time,g.current,g.voltage],[0,1,2]);
  const {rows}=selectData(p,g.time,g.voltage,g.current),r=separateByCurrent(rows);
  assert.deepEqual([...r.cuts],[5,11]);assert.equal(r.cycles.length,3);
  assert.equal(r.cycles[0].end-1,r.cycles[1].start); // minimum row shared
  assert.equal(rows[r.cycles[1].start].v,0.062);
  const pr=separate(rows,automaticThreshold(rows));assert.deepEqual([...pr.cuts],[...r.cuts]); // same as potential method
  const s=cycleSummary(rows,r.cycles,{byCurrent:true});assert.deepEqual([...s.edge],[0,0,0]);
  assert.ok(Math.abs(s.tCharge[1]-0.6)<1e-9&&Math.abs(s.tDischarge[1]-0.6)<1e-9);
  assert.ok(s.efficiency[1]>100&&s.efficiency[1]<115);
  assert.equal(s.vMin[1],0.098);assert.equal(s.vEndCharge[0],0.414);assert.equal(s.vAfterIR[0],0.421);assert.equal(s.vEnd[0],0.062);
  const lines=[...wideLines(rows,r.cycles,{fields:['t','i','v']})];
  assert.equal(lines[0].split('\t').length,11);assert.equal(lines[1],'0.200\t7.341\t0.373\t\t1.200\t-8.049\t0.062\t\t2.400\t-8.045\t0.098\n');
  const q=[...wideLines(rows,r.cycles,{fields:['t0','q','v'],qScale:1})];
  assert.equal(q[0].split('\t')[1],'Cycle 1 Capacity');assert.equal(q[2].split('\t')[0],'0.2');assert.ok(Math.abs(Number(q[2].split('\t')[1])-1.4682)<1e-9);
});
test('current splitting scales to 10,000 cycles',()=>{
  const rows=[];let t=0;for(let c=0;c<10000;c++){for(let j=0;j<5;j++)rows.push({t:t++,v:j/5,i:1});for(let j=0;j<5;j++)rows.push({t:t++,v:1-j/5,i:-1});}
  assert.equal(separateByCurrent(rows).cycles.length,10000);
});
test('area under the discharge curve (for Eq. 7) is measured above the end-of-discharge potential',()=>{
  // discharge from 1.0 to 0.2 V linearly over 4 s at -1 A: area of (E - 0.2) = 0.5 * 0.8 * 4 = 1.6 V·s
  const rows=[{t:0,v:0.2,i:1},{t:1,v:0.6,i:1},{t:2,v:1.0,i:1},{t:3,v:1.0,i:-1},{t:4,v:0.8,i:-1},{t:5,v:0.6,i:-1},{t:6,v:0.4,i:-1},{t:7,v:0.2,i:-1}];
  const s=cycleSummary(rows,[{start:0,end:rows.length}],{byCurrent:true});
  assert.ok(Math.abs(s.area[0]-1.6)<1e-12);assert.equal(s.iDis[0],1);
  // Eq. 7 with m = 1 g: Cs = 2*I*area/dV^2 = 2*1*1.6/0.64 = 5 F/g, equal to I*t/dV for a straight line (1*4/0.8)
  const dV=s.vAfterIR[0]-s.vEnd[0];assert.ok(Math.abs(2*s.iDis[0]*s.area[0]/dV**2-5)<1e-12);
});
test('converted potential column adds the reference offset',()=>{
  const rows=experiment(2),r=separate(rows,.2);
  const l=[...wideLines(rows,r.cycles,{fields:['v','vc'],vOffset:0.197,vcLabel:'vs SHE'})];
  assert.equal(l[0].split('\t')[1],'Cycle 1 Potential vs SHE');assert.equal(l[2].split('\t')[1],'0.297');
});
test('discharge linearity R² is 1 for a straight discharge and lower for a curved one',()=>{
  const mk=f=>{const r=[{t:0,v:0,i:1},{t:1,v:1,i:1}];for(let j=0;j<=10;j++)r.push({t:2+j,v:f(j/10),i:-1});return r;};
  const lin=cycleSummary(mk(x=>1-x),[{start:0,end:13}],{byCurrent:true}).r2[0];
  const cur=cycleSummary(mk(x=>1-x**4),[{start:0,end:13}],{byCurrent:true}).r2[0];
  assert.ok(Math.abs(lin-1)<1e-12);assert.ok(cur<0.95);
});
