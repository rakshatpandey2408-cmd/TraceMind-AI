// Run with node --test tests/forest.test.cjs. No npm dependencies are needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {analyze,parse} = require('../tracemind/static/forest-worker.js');
const sample = name => readFileSync(join(__dirname,'..','data',name+'.csv'),'utf8');
const baseline = sample('baseline'), observed = sample('observed');

test('scores all windows and finds sustained anomalies across multiple services', () => {
  const result = analyze(baseline, observed);
  assert.equal(result.points.length,320);
  assert.equal(result.services.length,4);
  for (const name of ['api-gateway','auth-service','search-service']) {
    assert.ok(result.incidents.some(i => i.service === name && i.windows >= 5));
  }
  const flagged = result.points.filter(p => p.anomaly).length;
  assert.equal(result.incidents.reduce((n,i) => n+i.windows,0),flagged);
});

test('ignores targets, accepts quoted fields and normalizes input order', () => {
  const [header,...rows] = observed.trim().split('\n');
  const shuffled = [header,...rows.reverse().map(r => r.replace(',api-gateway,',',"api-gateway",').replace(/,[01]$/,',any'))].join('\r\n');
  assert.deepEqual(analyze(baseline,observed),analyze(baseline,shuffled));
});

test('rejects duplicate windows, missing values, invalid dates and markup', () => {
  const [header,row] = observed.split('\n');
  for (const broken of [row+'\n'+row,row.replace('api-gateway','<img>'),
                        row.replace('2026-01-01','2026-02-30'),row.replace(/,\d+,/,',,')]) {
    assert.throws(() => parse(header+'\n'+broken,'Observed'));
  }
});

test('rejects overlapping time ranges and a missing healthy reference', () => {
  assert.throws(() => analyze(baseline,baseline),/baseline must end/);
  assert.throws(() => analyze(baseline,observed.replaceAll('auth-service','new-svc')),/40/);
});
