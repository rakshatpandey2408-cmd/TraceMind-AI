// Canvas utilities for high-DPI screens. All coordinates below use CSS pixels.
function surface(canvas) {
  const {width: w, height: h} = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  return {ctx, w, h};
}

function sparkline(canvas, values, color) {
  const {ctx, w, h} = surface(canvas);
  if (!w || !values.length) return;
  const low = Math.min(...values);
  const delta = Math.max(...values) - low || 1;
  ctx.beginPath();
  ctx.lineJoin = 'round';
  values.forEach((v, i) => {
    const x = w * i / Math.max(1, values.length - 1);
    ctx.lineTo(x, h - 4 - (h - 8) * (v - low) / delta);
  });
  if (values.length === 1) ctx.lineTo(w, h - 4);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.65;
  ctx.stroke();
  const gradient = ctx.createLinearGradient(0, 0, 0, h);
  gradient.addColorStop(0, color + '48');
  gradient.addColorStop(1, color + '00');
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.fillStyle = gradient;
  ctx.fill();
}

function niceInterval(raw) {
  const base = 10 ** Math.floor(Math.log10(raw));
  return [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10]
    .find(factor => factor * base >= raw) * base;
}

function timeLabel(time, duration) {
  const stamp = new Date(time).toISOString();
  if (duration >= 86400000) return stamp.slice(5, 10) + ' ' + stamp.slice(11, 16);
  return stamp.slice(11, duration < 1000 ? 23 : duration < 300000 ? 19 : 16);
}

// Series are positioned by actual UTC time, even with irregular sampling.
function drawMetric(canvas, points, colors, metric, hoverTime = null) {
  const {ctx, w, h} = surface(canvas);
  if (!w || !points.length) return;
  const percent = ['error_rate', 'cpu_pct'].includes(metric);
  const value = p => p.metrics[metric] * (metric === 'error_rate' ? 100 : 1);
  const suffix = percent ? '%' : metric === 'p95_latency_ms' ? ' ms' : '';
  const maximum = Math.max(...points.map(value));
  const interval = niceInterval((maximum || 1) / 4);
  const ticks = Array.from({length:5}, (_, i) => i * interval);
  const scale = n => (n >= 10000 ? compact(n) : Number(n.toPrecision(4))) + suffix;
  ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
  const left = Math.max(...ticks.map(v => ctx.measureText(scale(v)).width)) + 17;
  const right = w - 15, bottom = h - 30, top = 14;
  const minTime = points[0].time, maxTime = points.at(-1).time;
  const duration = maxTime - minTime;
  const x = time => left + (duration ? (time - minTime) / duration : .5) * (right - left);
  const y = n => bottom - n / ticks[4] * (bottom - top);
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#98a9bf';
  for (const tick of ticks) {
    const py = Math.round(y(tick)) + .5;
    ctx.fillText(scale(tick), left - 11, py);
    ctx.strokeStyle = '#263449';
    ctx.beginPath();
    ctx.moveTo(left, py);
    ctx.lineTo(right, py);
    ctx.stroke();
  }
  const sampleWidth = ctx.measureText(timeLabel(minTime, duration)).width;
  const count = duration ? Math.min(6, Math.max(1, Math.floor((right - left) / (sampleWidth + 33)))) : 0;
  for (let i = 0; i <= count; i++) {
    const time = minTime + i * duration / (count || 1);
    ctx.textAlign = !count ? 'center' : i === 0 ? 'left' : i === count ? 'right' : 'center';
    ctx.fillText(timeLabel(time, duration), x(time), h - 9);
  }
  const series = new Map();
  for (const p of points) {
    if (!series.has(p.service)) series.set(p.service, []);
    series.get(p.service).push(p);
  }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const [name, rows] of series) {
    const color = colors.get(name);
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    rows.forEach(p => ctx.lineTo(x(p.time), y(value(p))));
    ctx.stroke();
    const gradient = ctx.createLinearGradient(0, 0, 0, bottom);
    gradient.addColorStop(0, color + '30');
    gradient.addColorStop(1, color + '00');
    ctx.lineTo(x(rows.at(-1).time), bottom);
    ctx.lineTo(x(rows[0].time), bottom);
    ctx.fillStyle = gradient;
    ctx.fill();
    if (rows.length === 1) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x(rows[0].time), y(value(rows[0])), 3, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  if (hoverTime !== null) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#77879c';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(x(hoverTime), top);
    ctx.lineTo(x(hoverTime), bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    points.filter(p => p.time === hoverTime).forEach(p => {
      ctx.fillStyle = colors.get(p.service);
      ctx.beginPath();
      ctx.arc(x(p.time), y(value(p)), 4, 0, 2 * Math.PI);
      ctx.fill();
    });
  }
  return position => minTime + duration * (position - left) / (right - left);
}
