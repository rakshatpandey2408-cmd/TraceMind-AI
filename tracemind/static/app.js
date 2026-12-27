'use strict';
const el = id => document.getElementById(id);
const snapshot = JSON.parse(el('snapshot').textContent);
const browserBuild = el('snapshot').dataset.mode === 'browser';
function engineName() {
  return browserBuild && !dataset.benchmark ? 'Browser model' : 'Python model';
}
const palette = ['#57e3c0', '#ae99ff', '#ffbe70', '#70b4ff', '#fc87ad', '#9ed576'];
const labels = {p95_latency_ms:'P95 latency', request_count:'Requests', error_rate:'Error rate', cpu_pct:'CPU utilization'};
const icons = {
  upload: 'M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  request_count: 'M3 7h17l-4-4m5 14H4l4 4',
  error_rate: 'M12 3 2 20h20L12 3zm0 6v4m0 3v.1',
  p95_latency_ms: 'M2 12h5l3-9 4 18 3-9h5',
  cpu_pct: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  anomaly: 'M12 2 2 12l10 10 10-10L12 2zm0 6v5m0 3v.1'
};
function icon(name, color = 'currentColor', size = 17) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`;
}
document.querySelectorAll('[data-icon]').forEach(btn => btn.insertAdjacentHTML('afterbegin',icon(btn.dataset.icon)));
const compact = new Intl.NumberFormat('en-US', {notation:'compact',maximumFractionDigits:2}).format;
const number = new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format;
const pct = v => number(v * 100) + '%';
const utc = s => new Date(s).toISOString().replace('T',' ').replace('.000Z','').replace('Z','');
const display = (v, key) => key === 'error_rate' ? pct(v) :
  number(v) + (key === 'cpu_pct' ? '%' : key === 'p95_latency_ms' ? ' ms' : '');
const maximum = (rows, key) => Math.max(...rows.map(p => p.metrics[key]));
const total = rows => rows.reduce((sum, p) => sum + p.metrics.request_count, 0);
function errorRate(rows) {
  const volume = total(rows);
  return volume ? rows.reduce((sum,p) => sum + p.metrics.request_count * p.metrics.error_rate, 0) / volume : null;
}
function rateText(rows) {
  const rate = errorRate(rows);
  return rate === null ? '—' : pct(rate);
}
const flags = rows => rows.filter(p => p.anomaly).length;
const empty = '<p class="empty">No incidents in this selection.</p>';

let dataset, source, service = '', page = 'overview', pageIndex = 0;
let colors, points, incidents, services, chartScale, sparks, focused;
const pageSize = 15;
const selected = row => !service || row.service === service;
const nameTag = name => `<i style="--line:${colors.get(name)}"></i>${name}`;
const severityColor = score => score >= 85 ? '#ff858d' : score >= 65 ? '#ffbe70' : '#9cb6d7';

function loadDataset(result, label) {
  dataset = result;
  source = label;
  // Service identifiers are restricted to ASCII letters, numbers, underscores, dots and hyphens.
  for (const group of [dataset.points, dataset.incidents, dataset.services]) {
    if (!group.every(row => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(row.service))) throw Error('Invalid service identifier.');
  }
  dataset.points.forEach(p => { p.time = Date.parse(p.timestamp); });
  colors = new Map(dataset.services.map((row,i) => [row.service, palette[i] || `hsl(${(i*137.5)%360},75%,72%)`]));
  // Extra series use hexadecimal colors so canvas accepts alpha suffixes.
  const swatch = document.createElement('canvas').getContext('2d');
  colors.forEach((color,name) => {swatch.fillStyle = color; colors.set(name,swatch.fillStyle);});
  el('source').textContent = label;
  el('service').replaceChildren(new Option('All services',''), ...dataset.services.map(s => new Option(s.service,s.service)));
  el('workspace').hidden = false;
  el('status').hidden = true;
  el('metric').value = 'p95_latency_ms';
  navigate('overview');
}

function navigate(view) {
  page = view;
  pageIndex = 0;
  service = el('service').value;
  points = dataset.points.filter(selected);
  services = dataset.services.filter(selected);
  incidents = dataset.incidents.filter(selected);
  document.querySelectorAll('nav button').forEach(btn => {
    if (btn.dataset.page === view) btn.setAttribute('aria-current','page');
    else btn.removeAttribute('aria-current');
  });
  document.querySelectorAll('main section').forEach(panel => {panel.hidden = panel.id !== view;});
  el('title').textContent = {overview:'Service overview', incidents:'Incident explorer', model:'Model details'}[view];
  const first = utc(points[0].timestamp), last = utc(points.at(-1).timestamp);
  const day = new Date(points[0].time).toLocaleDateString('en-GB',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'});
  const sameDay = first.slice(0,10) === last.slice(0,10);
  const precision = (first.endsWith(':00') && last.endsWith(':00')) ? 16 : undefined;
  const range = sameDay ? `${day}  ·  ${first.slice(11,precision)} – ${last.slice(11,precision)} UTC` : `${first} – ${last} UTC`;
  el('range').textContent = range;
  el('foot').textContent = `Isolation Forest  ·  ${number(points.length)} service windows  ·  ${source}`;
  el('tooltip').hidden = true;
  if (view === 'overview') renderOverview();
  if (view === 'incidents') renderList();
  if (view === 'model') renderModel();
}

function renderOverview() {
  const timeGroups = new Map();
  for (const p of points) {
    if (!timeGroups.has(p.time)) timeGroups.set(p.time, []);
    timeGroups.get(p.time).push(p);
  }
  const groups = [...timeGroups.values()];
  const volume = total(points);
  const peak = maximum(points,'p95_latency_ms');
  const count = flags(points);
  const metrics = [
    ['request_count','Total requests', volume >= 1e6 ? compact(volume) : number(volume), `${services.length} service${services.length === 1 ? '' : 's'}`,palette[0],total],
    ['p95_latency_ms','Peak P95 latency', `${peak >= 10000 ? compact(peak) : number(Math.round(peak * 10) / 10)} ms`,'Across selected windows',palette[3],g => maximum(g,'p95_latency_ms')],
    ['error_rate','Error rate',rateText(points),'Weighted by requests',palette[2],g => errorRate(g) ?? 0],
    ['anomaly','Flagged windows',number(count),`${pct(count/points.length)} of ${number(points.length)} windows`,'#ff858d',flags]
  ];
  el('cards').innerHTML = metrics.map(([key,label,value,subtitle,color]) =>
    `<div class="card"><div class="caption">${icon(key,color)}${label}</div><strong>${value}</strong><small>${subtitle}</small><canvas aria-hidden="true"></canvas></div>`
  ).join('');
  sparks = metrics.map((m,i) => [el('cards').children[i].querySelector('canvas'), groups.map(m[5]), m[4]]);
  el('legend').innerHTML = services.map(s => `<span>${nameTag(s.service)}</span>`).join('');
  el('top').innerHTML = incidents.slice(0,4).map(incidentRow).join('') || empty;
  el('services').innerHTML = services.map(({service:name,anomalies}) => {
    const rows = points.filter(p => p.service === name);
    const len = Math.min(rows.length,80);
    const history = Array.from({length:len},(_,i) => {
      const segment = rows.slice(Math.floor(i*rows.length/len),Math.floor((i+1)*rows.length/len));
      return `<b class="${flags(segment) ? 'flag' : ''}" title="${utc(segment[0].timestamp)} UTC · ${flags(segment)}/${segment.length} flagged"></b>`;
    }).join('');
    return `<tr><td><button class="service-btn" data-service="${name}">${nameTag(name)}</button></td>
      <td><div class="timeline" aria-label="Oldest to newest windows">${history}</div></td>
      <td>${number(total(rows))}</td><td>${rateText(rows)}</td><td>${display(maximum(rows,'p95_latency_ms'),'p95_latency_ms')}</td>
      <td>${anomalies} / ${rows.length}</td></tr>`;
  }).join('');
  refreshCharts();
}

function refreshCharts() {
  if (!points || page !== 'overview') return;
  el('tooltip').hidden = true;
  sparks.forEach(args => sparkline(...args));
  const metric = el('metric').value;
  el('chart').setAttribute('aria-label', `${labels[metric]} over time, maximum ${display(maximum(points,metric),metric)}`);
  chartScale = drawMetric(el('chart'), points, colors, metric);
}
new ResizeObserver(refreshCharts).observe(el('chartPanel'));
el('metric').onchange = refreshCharts;
el('chart').onpointermove = event => {
  if (!chartScale) return;
  const target = chartScale(event.offsetX);
  const nearest = points.reduce((a,b) => Math.abs(target - a.time) < Math.abs(target - b.time) ? a : b);
  const rows = points.filter(p => p.time === nearest.time);
  const metric = el('metric').value;
  const tip = el('tooltip');
  tip.innerHTML = `${utc(nearest.timestamp)} UTC` + rows.slice(0,6).map(p =>
    `<div style="color:${colors.get(p.service)}"><span>${p.service}</span><b>${display(p.metrics[metric],metric)}</b></div>`
  ).join('') + (rows.length > 6 ? `+${rows.length-6} other services` : '');
  tip.hidden = false;
  tip.style.top = '4px';
  const x = event.offsetX + tip.offsetWidth + 14 > el('chart').clientWidth ? event.offsetX - tip.offsetWidth - 12 : event.offsetX + 12;
  tip.style.left = Math.max(0,x) + 'px';
  drawMetric(el('chart'),points,colors,metric,nearest.time);
};
el('chart').onpointerleave = refreshCharts;

function incidentRow(item) {
  const e = item.evidence[0];
  const tone = severityColor(item.severity);
  const subtitle = `${labels[e.metric]} ${e.direction === 'above' ? '↑' : '↓'}  ·  ${item.windows} window${item.windows === 1 ? '' : 's'}`;
  return `<button class="incident" data-inc="${item.id}" style="--tone:${tone}">
    <span class="type">${icon(e.metric,tone,18)}</span>
    <span class="copy"><b>${item.service}</b><small>${subtitle}</small></span>
    ${page === 'incidents' ? `<span class="when">${item.id} · ${utc(item.start)} UTC</span>` : ''}
    <span class="score" title="Severity out of 100" aria-label="Severity ${item.severity} out of 100">${item.severity}</span>
    </button>`;
}

function renderList() {
  const sorted = [...incidents];
  if (el('sort').value === 'time') sorted.sort((a,b) => Date.parse(b.start) - Date.parse(a.start));
  el('incidentCount').textContent = `${incidents.length} candidate${incidents.length === 1 ? '' : 's'}`;
  el('all').innerHTML = sorted.slice(pageIndex*pageSize,(pageIndex+1)*pageSize).map(incidentRow).join('') || empty;
  const pages = Math.ceil(incidents.length/pageSize);
  document.querySelector('.pagination').hidden = pages <= 1;
  el('pg').textContent = `${pageIndex+1} / ${pages}`;
  el('prev').disabled = pageIndex === 0;
  el('next').disabled = pageIndex + 1 >= pages;
}

function showIncident(item) {
  focused = item;
  const start = utc(item.start), end = utc(item.end);
  el('detailContent').innerHTML = `<div class="detailmeta">${item.id} · Severity ${item.severity}/100</div>
    <h2 id="incidentTitle">${item.service}</h2>
    <p>${start}${start !== end ? ' – ' + end : ''} UTC<br>${item.summary}</p>
    <p>Peak window · ${utc(item.peak_timestamp)} UTC</p>
    ${item.evidence.map(e => `<div class="evidence"><span>${labels[e.metric]}</span><b>${display(e.value,e.metric)}</b>
      <small>Baseline median ${display(e.baseline_median,e.metric)}</small><small>${e.deviation > 0 ? '+' : ''}${e.deviation} robust z</small></div>`).join('')}
    <div class="hint"><strong>Suggested investigation</strong>${item.next_step}</div>`;
  el('detail').showModal();
}

function renderModel() {
  el('engine').textContent = engineName();
  el('thresholds').innerHTML = services.map(s =>
    `<tr><td><span class="statname">${nameTag(s.service)}</span></td><td>${s.baseline_windows}</td><td>${s.score_threshold}</td>
      <td>${s.windows}</td><td>${pct(s.anomaly_rate)}</td></tr>`
  ).join('');
  const evalPanel = el('evaluation');
  evalPanel.hidden = !dataset.benchmark || !!service;
  if (!evalPanel.hidden) {
    const b = dataset.benchmark;
    const c = b.confusion_matrix;
    evalPanel.innerHTML = `<h2>Demo evaluation</h2>
      <p>Precision ${pct(b.precision)} · Recall ${pct(b.recall)} · F1 ${number(b.f1)}</p>
      <p>The demo flagged ${c.true_positive} injected and ${c.false_positive} healthy windows. It missed ${c.false_negative} injected windows. These figures describe this synthetic dataset only.</p>`;
  }
}

function downloadReport() {
  const lines = ['# TraceMind incident report','',source + ' | ' + engineName() + ' | ' + (service || 'All services'),
    el('range').textContent, '', `${number(points.length)} windows | ${flags(points)} flagged | ${incidents.length} incident candidates`,
    '', '## Service breakdown','', '| Service | Requests | Error rate | Peak P95 | Flagged |', '| --- | ---: | ---: | ---: | ---: |'];
  for (const s of services) {
    const rows = points.filter(p => p.service === s.service);
    lines.push(`| ${s.service} | ${number(total(rows))} | ${rateText(rows)} | ${display(maximum(rows,'p95_latency_ms'),'p95_latency_ms')} | ${s.anomalies}/${s.windows} |`);
  }
  lines.push('', '## Incident candidates', '', 'Severity ranks unusual behavior on a 0–100 scale. Confirm possible causes using traces and logs.', '');
  for (const i of incidents) {
    lines.push(`### ${i.id} · ${i.service} · ${i.severity}/100`, '',
      `${i.start} to ${i.end} (${i.windows} windows). Peak at ${i.peak_timestamp}.`, '');
    for (const e of i.evidence) {
      lines.push(`- ${e.label} measured ${display(e.value,e.metric)} against a baseline median of ${display(e.baseline_median,e.metric)} (robust z = ${e.deviation}).`);
    }
    lines.push('', i.next_step, '');
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], {type:'text/markdown;charset=utf-8'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'tracemind-' + (service || 'all-services') + '.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function request(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.headers.get('content-type')?.includes('application/json')) throw Error('The local API did not return JSON.');
  const body = await response.json();
  if (!response.ok) throw Error(body.detail || 'Unable to analyze this dataset.');
  return body;
}
async function loadDemo() {
  try {
    loadDataset(snapshot || await request('/api/demo'), 'Synthetic demo');
    el('upload').close();
  } catch (err) {
    el(el('upload').open ? 'error' : 'status').textContent = 'Could not load data. ' + err.message;
  }
}
// The web build keeps both datasets in memory and runs fitting off the UI thread.
function analyzeLocally(baseline, observed, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Error('Canceled.'));
    const worker = new Worker('./static/forest-worker.js');
    const cancel = () => finish({error: 'Canceled.'});
    function finish({result, error}) {
      signal.removeEventListener('abort', cancel);
      worker.terminate();
      if (error) reject(Error(error));
      else resolve(result);
    }
    signal.addEventListener('abort', cancel, {once:true});
    worker.onmessage = event => finish(event.data);
    worker.onerror = () => finish({error:'Could not start the analysis worker. Try refreshing this page.'});
    worker.postMessage({baseline, observed});
  });
}

let activeUpload;
el('upload').addEventListener('close', () => activeUpload?.abort());
el('importForm').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const controller = new AbortController();
  activeUpload = controller;
  el('run').disabled = true;
  el('run').textContent = 'Analyzing…';
  el('error').textContent = '';
  try {
    const files = [el('baseline').files[0],el('observed').files[0]];
    if (files.some(file => file.size > 4100000)) throw Error('File exceeds 4.1 MB.');
    const [baseline_csv, observed_csv] = await Promise.all(files.map(f => f.text()));
    const result = browserBuild
      ? await analyzeLocally(baseline_csv, observed_csv, controller.signal)
      : await request('/api/analyze', {
      method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({baseline_csv,observed_csv})
    });
    if (el('upload').open) {
      loadDataset(result,'Imported CSV');
      el('upload').close();
      form.reset();
    }
  } catch (err) {
    if (!controller.signal.aborted) el('error').textContent = err.message;
  } finally {
    activeUpload = null;
    el('run').textContent = 'Analyze';
    el('run').disabled = false;
  }
};
document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  if (data.page) navigate(data.page);
  if (data.inc) showIncident(incidents.find(i => i.id === data.inc));
  if (data.service) {el('service').value = data.service; navigate('overview'); window.scrollTo(0,0);}
  if ('close' in data) button.closest('dialog').close();
});
el('load').onclick = () => {el('error').textContent = ''; el('upload').showModal();};
el('focusService').onclick = () => {
  el('detail').close();
  el('service').value = focused.service;
  el('metric').value = focused.evidence[0].metric;
  navigate('overview');
  window.scrollTo(0,0);
};
el('service').onchange = () => navigate(page);
el('view').onclick = () => {navigate('incidents'); window.scrollTo(0,0);};
el('sort').onchange = () => {pageIndex = 0; renderList();};
el('prev').onclick = () => {pageIndex--; renderList();};
el('next').onclick = () => {pageIndex++; renderList();};
el('loadDemoButton').onclick = () => {activeUpload?.abort(); el('importForm').reset(); loadDemo();};
el('export').onclick = downloadReport;
if (snapshot && !browserBuild) { el('load').hidden = true; el('docs').hidden = true; }
loadDemo();
