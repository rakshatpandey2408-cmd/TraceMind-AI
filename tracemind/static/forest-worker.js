'use strict';
// This worker is used only by the web build. No network access is needed for analysis.
const features = ['request_count', 'error_rate', 'p95_latency_ms', 'cpu_pct'];
const names = ['Request volume', 'Error rate', 'P95 latency', 'CPU utilization'];
const nextSteps = [
  'Inspect traffic changes, throttling and recent releases.',
  'Inspect error logs, recent changes and dependency health.',
  'Inspect traces, slow queries and upstream latency.',
  'Inspect resource saturation, workload changes and scaling.'
];
const floor = [1, .002, 1, .5];
const round = (v, n = 5) => Number(v.toFixed(n));
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;

function* csvRows(text) {
  // Keep fields quoted until the closing quote. Escaped quotes use "".
  let row = [], field = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const char = i === text.length ? '\n' : text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i+1] === '"') {field += '"'; i++;}
      else {quoted = false; closed = true;}
      continue;
    }
    if (char === ',' || char === '\r' || char === '\n') {
      row.push(field);
      field = '';
      closed = false;
      if (row.length > 256) throw Error('Too many columns. Use the six sample fields.');
      if (char !== ',') {
        if (row.length !== 1 || row[0].trim()) yield row;
        row = [];
        if (char === '\r' && text[i+1] === '\n') i++;
      }
    } else if (char === '"' && field === '' && !closed) quoted = true;
    else if (char === '"' || closed) throw Error('Invalid CSV quoting.');
    else field += char;
  }
  if (quoted) throw Error('Unclosed quoted field.');
}

function parse(text, label) {
  if (text.length > 2000000) throw Error(label + ' exceeds 2 million characters.');
  const rows = csvRows(text.replace(/^\uFEFF/, ''));
  const header = rows.next().value?.map(h => h.trim()) || [];
  const required = ['timestamp','service',...features];
  const columns = required.map(h => header.indexOf(h));
  if (columns.includes(-1) || new Set(header).size !== header.length)
    throw Error(label + ' needs unique columns including ' + required.join(', ') + '.');
  const groups = new Map(), seen = new Set();
  let count = 0;
  for (const row of rows) {
    if (++count > 10000) throw Error(label + ' exceeds 10,000 rows.');
    const fail = msg => {throw Error(label + ', data row ' + count + ' — ' + msg);};
    if (row.length !== header.length) fail('incorrect column count.');
    const [stamp, service, ...raw] = columns.map(i => row[i].trim());
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(service)) fail('invalid service name.');
    const time = Date.parse(stamp);
    const day = stamp.slice(0,10);
    if (!/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.test(stamp)
        || !Number.isFinite(time) || new Date(day+'T00:00:00Z').toISOString().slice(0,10) !== day)
      fail('use a valid ISO date and time with a timezone.');
    const unique = service + ':' + time;
    if (seen.has(unique)) fail('duplicate time and service.');
    seen.add(unique);
    if (!raw.every(s => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s))) fail('expected four numbers.');
    const values = raw.map(Number);
    const [requests, errors, latency, cpu] = values;
    if (!values.every(v => Number.isFinite(v) && v >= 0) || !Number.isInteger(requests)
        || requests > 1e11 || errors > 1 || latency > 1e9 || cpu > 100)
      fail('check request count, error fraction (0–1), latency and CPU (0–100).');
    if (!groups.has(service)) groups.set(service, []);
    if (groups.size > 50) fail('maximum 50 services.');
    groups.get(service).push({time, values});
  }
  if (!count) throw Error(label + ' has no data rows.');
  for (const group of groups.values()) group.sort((a,b) => a.time-b.time);
  return groups;
}

function quantile(values, q) {
  const sorted = [...values].sort((a,b) => a-b);
  const i = q*(sorted.length-1), k = Math.floor(i);
  return sorted[k] + (i-k)*(sorted[Math.ceil(i)]-sorted[k]);
}

// Expected residual path in a leaf containing n points.
function correction(n) {
  return n <= 1 ? 0 : n === 2 ? 1 :
    2*(Math.log(n-1) + 0.5772156649015329) - 2*(n-1)/n;
}

function train(samples) {
  let state = 42;
  const random = () => {
    state = (Math.imul(state,1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const size = Math.min(256,samples.length), limit = Math.ceil(Math.log2(size));
  function grow(rows, depth) {
    if (rows.length <= 1 || depth >= limit) return depth + correction(rows.length);
    const lo = rows[0].slice(), hi = rows[0].slice();
    for (const vector of rows) {
      for (let j = 0; j < 4; j++) {
        lo[j] = Math.min(lo[j],vector[j]);
        hi[j] = Math.max(hi[j],vector[j]);
      }
    }
    const choices = [0,1,2,3].filter(j => hi[j] > lo[j]);
    if (!choices.length) return depth + correction(rows.length);
    const j = choices[Math.floor(random()*choices.length)];
    const cut = lo[j] + random()*(hi[j]-lo[j]);
    const left = [], right = [];
    for (const row of rows) (row[j] <= cut ? left : right).push(row);
    if (!left.length || !right.length) return depth + correction(rows.length);
    return {j,cut,left:grow(left,depth+1),right:grow(right,depth+1)};
  }
  const trees = Array.from({length:100},() => {
    const bag = samples.slice();
    if (size < samples.length) {
      for (let i=0; i<size; i++) {
        const k = i + Math.floor(random()*(samples.length-i));
        [bag[i],bag[k]] = [bag[k],bag[i]];
      }
    }
    return grow(bag.slice(0,size),0);
  });
  const scale = correction(size)*trees.length;
  return vector => {
    let depth = 0;
    for (let node of trees) {
      while (typeof node !== 'number') node = vector[node.j] <= node.cut ? node.left : node.right;
      depth += node;
    }
    return -Math.pow(2,-depth/scale);
  };
}

function analyze(baseline, observed) {
  const bases = parse(baseline,'Baseline'), groups = parse(observed,'Observed CSV');
  const points = [], incidents = [], services = [];
  for (const service of Array.from(groups.keys()).sort()) {
    const rows = groups.get(service), base = bases.get(service);
    if (!base || base.length < 40) throw Error(service + ' needs 40 or more baseline windows.');
    if (base.at(-1).time >= rows[0].time) throw Error(service + ' baseline must end before observations begin.');
    const training = base.map(row => row.values);
    const score = train(training);
    const cutoff = quantile(training.map(score),.025);
    const center = features.map((_,i) => quantile(training.map(v => v[i]),.5));
    const spread = center.map((m,i) => Math.max(floor[i],1.4826*quantile(training.map(v => Math.abs(v[i]-m)),.5)));
    let anomalies = 0, lastTime, current;
    for (const {time,values} of rows) {
      const value = score(values), anomaly = value < cutoff;
      const timestamp = new Date(time).toISOString().replace('.000Z','Z');
      const point = {service,time,timestamp,score:round(value),anomaly,severity:0,
        metrics:Object.fromEntries(features.map((key,i) => [key,values[i]])), evidence:[]};
      points.push(point);
      if (!anomaly) {current = null; continue;}
      anomalies++;
      point.evidence = features.map((metric,i) => ({
        metric,label:names[i],value:values[i],baseline_median:center[i],
        deviation:round((values[i]-center[i])/spread[i],2),
        direction:values[i] < center[i] ? 'below' : 'above'
      })).sort((a,b) => Math.abs(b.deviation)-Math.abs(a.deviation));
      const top = point.evidence[0];
      point.severity = Math.min(100,Math.round(50+180*(cutoff-value)+2*Math.min(15,Math.abs(top.deviation))));
      if (!current || time-lastTime > 15*60000) {
        current = {service,start:timestamp,severity:0,windows:0};
        incidents.push(current);
      }
      current.end = timestamp;
      current.windows++;
      lastTime = time;
      if (point.severity > current.severity) Object.assign(current,{
        severity:point.severity,peak_timestamp:timestamp,evidence:point.evidence.slice(0,2),
        summary:top.label+' was '+top.direction+' its healthy baseline at the peak.',
        next_step:nextSteps[features.indexOf(top.metric)]
      });
    }
    services.push({service,windows:rows.length,anomalies,anomaly_rate:round(anomalies/rows.length,4),
                   baseline_windows:base.length,score_threshold:round(cutoff)});
  }
  points.sort((a,b) => a.time-b.time || compare(a.service,b.service));
  incidents.sort((a,b) => b.severity-a.severity || Date.parse(a.start)-Date.parse(b.start) || compare(a.service,b.service));
  incidents.forEach((incident,i) => {incident.id = 'INC-'+String(i+1).padStart(3,'0');});
  return {points,services,incidents};
}

if (typeof module !== 'undefined') module.exports = {analyze,parse};
else self.onmessage = ({data}) => {
  try {self.postMessage({result:analyze(data.baseline,data.observed)});}
  catch (error) {self.postMessage({error:error.message});}
};
