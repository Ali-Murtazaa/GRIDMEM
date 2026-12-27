// Zero-dependency Brutalist SVG Chart Engine — stark ink axes, sharp rects, bold typography.

const tooltipEl = () => document.getElementById('chart-tooltip');

function showTip(evt, html) {
  const tip = tooltipEl();
  if (!tip) return;
  tip.innerHTML = html;
  tip.hidden = false;
  const x = Math.min(window.innerWidth - 270, evt.clientX + 14);
  const y = Math.min(window.innerHeight - 120, evt.clientY + 14);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

function hideTip() {
  const tip = tooltipEl();
  if (tip) tip.hidden = true;
}

export function bindChartTooltips(container) {
  if (!container) return;
  container.querySelectorAll('[data-tip]').forEach((el) => {
    el.addEventListener('mousemove', (e) => showTip(e, el.getAttribute('data-tip')));
    el.addEventListener('mouseleave', hideTip);
  });
}

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function niceMax(val) {
  if (!val || val <= 0) return 10;
  const exp = Math.floor(Math.log10(val));
  const f = val / Math.pow(10, exp);
  let nf = 10;
  if (f <= 1.2) nf = 1.2;
  else if (f <= 1.5) nf = 1.5;
  else if (f <= 2) nf = 2;
  else if (f <= 2.5) nf = 2.5;
  else if (f <= 3) nf = 3;
  else if (f <= 4) nf = 4;
  else if (f <= 5) nf = 5;
  else if (f <= 6) nf = 6;
  else if (f <= 8) nf = 8;
  return nf * Math.pow(10, exp);
}

/**
 * Grouped Bar Chart (sharp 0px brutalist bars with heavy black outlines)
 */
export function renderGroupedBarChart({
  labels,
  series,
  unit = '',
  height = 240,
  width = 620,
  yLabel = '',
}) {
  const padL = 56, padR = 16, padT = 18, padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const rawMax = Math.max(0.001, ...series.flatMap((s) => s.values));
  const maxY = niceMax(rawMax * 1.08);

  const ticks = 4;
  let grid = '';
  for (let i = 0; i <= ticks; i++) {
    const v = (maxY / ticks) * i;
    const y = padT + innerH - (v / maxY) * innerH;
    grid += `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="${i === 0 ? '#0B0B0C' : '#C9C4BA'}" stroke-width="${i === 0 ? 2 : 1}" stroke-dasharray="${i === 0 ? '' : '4 3'}"/>`;
    const lbl = v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
    grid += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#0B0B0C" font-size="10.5" font-weight="700" font-family="Consolas, monospace">${lbl}</text>`;
  }
  grid += `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + innerH}" stroke="#0B0B0C" stroke-width="2"/>`;

  const groupW = innerW / labels.length;
  const barGap = 4;
  const innerGroupW = groupW * 0.72;
  const barW = Math.max(8, (innerGroupW - barGap * (series.length - 1)) / series.length);

  let bars = '';
  labels.forEach((lbl, li) => {
    const gx = padL + li * groupW + (groupW - (barW * series.length + barGap * (series.length - 1))) / 2;
    series.forEach((s, si) => {
      const val = s.values[li] ?? 0;
      const bh = Math.max(2, (val / maxY) * innerH);
      const bx = gx + si * (barW + barGap);
      const by = padT + innerH - bh;
      const tip = `<strong>${lbl}</strong><br/><span style="color:${s.color}">■</span> ${s.label}: <b>${val.toFixed(val >= 100 ? 0 : 2)}${unit}</b>`;
      bars += `<rect x="${bx}" y="${by}" width="${barW}" height="${bh}" fill="${s.color}" stroke="#0B0B0C" stroke-width="1.5" style="cursor:pointer" data-tip="${escAttr(tip)}"/>`;
      if (series.length <= 3 && barW >= 18) {
        const txt = val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2);
        bars += `<text x="${bx + barW / 2}" y="${Math.max(padT + 9, by - 5)}" text-anchor="middle" fill="#0B0B0C" font-size="9.5" font-weight="800" font-family="Consolas, monospace">${txt}</text>`;
      }
    });
    bars += `<text x="${padL + li * groupW + groupW / 2}" y="${height - 10}" text-anchor="middle" fill="#0B0B0C" font-size="11" font-weight="800" font-family="Consolas, monospace">${lbl}</text>`;
  });

  const yTitle = yLabel
    ? `<text x="12" y="${padT + innerH / 2}" transform="rotate(-90 12 ${padT + innerH / 2})" text-anchor="middle" fill="#0B0B0C" font-size="10" font-weight="800" font-family="Consolas, monospace">${yLabel}</text>`
    : '';

  const legend = series
    .map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`)
    .join('');

  return `
    <div class="chart-box">
      <svg viewBox="0 0 ${width} ${height}">
        ${grid}${bars}${yTitle}
      </svg>
      <div class="chart-legend">${legend}</div>
    </div>`;
}

/**
 * Stacked Bar Chart (Scatter / Compute / Reduce breakdown)
 */
export function renderStackedBarChart({
  labels,
  series,
  unit = ' ms',
  height = 240,
  width = 620,
}) {
  const padL = 54, padR = 16, padT = 18, padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const totals = labels.map((_, li) => series.reduce((a, s) => a + (s.values[li] || 0), 0));
  const maxY = niceMax(Math.max(0.1, ...totals) * 1.1);

  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const v = (maxY / 4) * i;
    const y = padT + innerH - (v / maxY) * innerH;
    grid += `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="${i === 0 ? '#0B0B0C' : '#C9C4BA'}" stroke-width="${i === 0 ? 2 : 1}" stroke-dasharray="${i === 0 ? '' : '4 3'}"/>`;
    grid += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#0B0B0C" font-size="10.5" font-weight="700" font-family="Consolas, monospace">${v.toFixed(v >= 10 ? 0 : 1)}</text>`;
  }
  grid += `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + innerH}" stroke="#0B0B0C" stroke-width="2"/>`;

  const groupW = innerW / labels.length;
  const barW = Math.min(58, groupW * 0.56);
  let bars = '';

  labels.forEach((lbl, li) => {
    const bx = padL + li * groupW + (groupW - barW) / 2;
    let curY = padT + innerH;
    series.forEach((s) => {
      const val = s.values[li] || 0;
      const bh = (val / maxY) * innerH;
      curY -= bh;
      const tip = `<strong>${lbl}</strong><br/><span style="color:${s.color}">■</span> ${s.label}: <b>${val.toFixed(2)}${unit}</b><br/>Total: ${totals[li].toFixed(2)}${unit}`;
      if (bh > 0.5) {
        bars += `<rect x="${bx}" y="${curY}" width="${barW}" height="${bh}" fill="${s.color}" stroke="#0B0B0C" stroke-width="1.5" style="cursor:pointer" data-tip="${escAttr(tip)}"/>`;
      }
    });
    bars += `<text x="${bx + barW / 2}" y="${Math.max(padT + 9, curY - 6)}" text-anchor="middle" fill="#0B0B0C" font-size="10.5" font-weight="800" font-family="Consolas, monospace">${totals[li].toFixed(1)}</text>`;
    bars += `<text x="${bx + barW / 2}" y="${height - 10}" text-anchor="middle" fill="#0B0B0C" font-size="11" font-weight="800" font-family="Consolas, monospace">${lbl}</text>`;
  });

  const legend = series.map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('');
  return `
    <div class="chart-box">
      <svg viewBox="0 0 ${width} ${height}">${grid}${bars}</svg>
      <div class="chart-legend">${legend}</div>
    </div>`;
}

/**
 * Multi-Series Line Chart (supports dashed reference lines like Ideal / Amdahl)
 */
export function renderLineChart({
  labels,
  series,
  unit = '',
  height = 240,
  width = 620,
}) {
  const padL = 52, padR = 20, padT = 18, padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const rawMax = Math.max(0.5, ...series.flatMap((s) => s.values));
  const maxY = niceMax(rawMax * 1.08);

  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const v = (maxY / 4) * i;
    const y = padT + innerH - (v / maxY) * innerH;
    grid += `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="${i === 0 ? '#0B0B0C' : '#C9C4BA'}" stroke-width="${i === 0 ? 2 : 1}" stroke-dasharray="${i === 0 ? '' : '4 3'}"/>`;
    grid += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#0B0B0C" font-size="10.5" font-weight="700" font-family="Consolas, monospace">${v.toFixed(v >= 10 ? 0 : 1)}</text>`;
  }
  grid += `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + innerH}" stroke="#0B0B0C" stroke-width="2"/>`;

  const xPos = (i) => (labels.length === 1 ? padL + innerW / 2 : padL + (i / (labels.length - 1)) * innerW);
  const yPos = (v) => padT + innerH - (v / maxY) * innerH;

  let body = '';
  labels.forEach((lbl, i) => {
    body += `<text x="${xPos(i)}" y="${height - 10}" text-anchor="middle" fill="#0B0B0C" font-size="11" font-weight="800" font-family="Consolas, monospace">${lbl}</text>`;
  });

  series.forEach((s) => {
    const pts = s.values.map((v, i) => `${xPos(i)},${yPos(v)}`).join(' ');
    body += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="${s.dashed ? 2 : 3}" stroke-dasharray="${s.dashed ? '6 4' : ''}"/>`;
    if (!s.dashed) {
      s.values.forEach((v, i) => {
        const tip = `<strong>${labels[i]}</strong><br/><span style="color:${s.color}">■</span> ${s.label}: <b>${v.toFixed(2)}${unit}</b>`;
        body += `<rect x="${xPos(i) - 4.5}" y="${yPos(v) - 4.5}" width="9" height="9" fill="${s.color}" stroke="#0B0B0C" stroke-width="1.6" style="cursor:pointer" data-tip="${escAttr(tip)}"/>`;
      });
    }
  });

  const legend = series
    .map((s) => `<span><i style="background:${s.color};${s.dashed ? 'height:3px;border:none' : ''}"></i>${s.label}</span>`)
    .join('');

  return `
    <div class="chart-box">
      <svg viewBox="0 0 ${width} ${height}">${grid}${body}</svg>
      <div class="chart-legend">${legend}</div>
    </div>`;
}

/**
 * Horizontal Bar Distribution (Task 2 race outcomes: 80 vs 130 vs 150)
 */
export function renderHorizontalDistChart(items) {
  const maxVal = Math.max(1, ...items.map((x) => x.value));
  return `<div class="stack" style="gap:10px">
    ${items.map((item) => {
      const pct = (item.value / maxVal) * 100;
      return `
        <div class="progress-row">
          <div class="between" style="font-size:12px">
            <span><strong style="font-family:var(--font-mono);color:var(--ink)">${item.label}</strong> <span style="color:var(--ink-muted)">${item.sub || ''}</span></span>
            <span class="mono" style="font-family:var(--font-mono);font-weight:800;color:#0B0B0C">${item.value} (${item.pct}%)</span>
          </div>
          <div class="progress-bar">
            <div class="progress-fill" style="width:${pct}%;background:${item.color}"></div>
          </div>
        </div>`;
    }).join('')}
  </div>`;
}

/**
 * Sharp Brutalist Radar Chart
 */
export function renderRadarChart({ axes, datasets, size = 280 }) {
  const cx = size / 2;
  const cy = size / 2 + 4;
  const r = size * 0.34;
  const n = axes.length;

  const angle = (i) => (-Math.PI / 2) + (i * 2 * Math.PI) / n;
  const pt = (i, frac) => [cx + Math.cos(angle(i)) * r * frac, cy + Math.sin(angle(i)) * r * frac];

  let grid = '';
  [0.25, 0.5, 0.75, 1].forEach((frac) => {
    const pts = axes.map((_, i) => pt(i, frac).join(',')).join(' ');
    grid += `<polygon points="${pts}" fill="none" stroke="${frac === 1 ? '#0B0B0C' : '#B5B0A6'}" stroke-width="${frac === 1 ? 1.8 : 1}"/>`;
  });
  axes.forEach((ax, i) => {
    const [x, y] = pt(i, 1);
    const [lx, ly] = pt(i, 1.24);
    grid += `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="#0B0B0C" stroke-width="1"/>`;
    grid += `<text x="${lx}" y="${ly + 3}" text-anchor="middle" fill="#0B0B0C" font-size="10.5" font-weight="800" font-family="Consolas, monospace">${ax}</text>`;
  });

  const polys = datasets.map((d) => {
    const pts = d.values.map((v, i) => pt(i, v / 100).join(',')).join(' ');
    return `<polygon points="${pts}" fill="${d.color}" fill-opacity="0.28" stroke="${d.color}" stroke-width="2.5"/>`;
  }).join('');

  const legend = datasets.map((d) => `<span><i style="background:${d.color}"></i>${d.label}</span>`).join('');
  return `
    <div class="chart-box" style="max-width:${size + 40}px;margin:0 auto">
      <svg viewBox="0 0 ${size} ${size}">${grid}${polys}</svg>
      <div class="chart-legend" style="justify-content:center">${legend}</div>
    </div>`;
}
