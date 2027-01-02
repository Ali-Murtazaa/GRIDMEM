// frontend/js/views/cluster_analytics.js
// Dedicated Cluster Graphs & Timeline page (/cluster-analytics).
// Keeps /cluster clean and uncrowded while strictly reusing existing GRIDMEM
// Swiss-brutalist CSS classes and charts.js SVG components (zero CSS edits).
import { renderStackedBarChart, renderGroupedBarChart, renderLineChart, bindChartTooltips } from '../charts.js';

let analyticsRefreshTimer = null;

function renderJobTimelineSvg(job) {
  if (!job || !Array.isArray(job.tasks) || job.tasks.length === 0) return '';
  const tasks = job.tasks;
  const maxEnd = Math.max(
    1,
    Number(job.metrics?.totalWallMs || 0),
    ...tasks.map((t) => Number(t.metrics?.queueMs || 0) + Number(t.metrics?.roundTripMs || 0)),
  );
  const labelW = 140;
  const chartW = 540;
  const rightPad = 48;
  const totalW = labelW + chartW + rightPad;
  const rowH = 44;
  const topPad = 24;
  const botPad = 30;
  const totalH = topPad + tasks.length * rowH + botPad;
  const xOf = (ms) => labelW + (Math.max(0, ms) / maxEnd) * chartW;

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const val = maxEnd * f;
    const x = xOf(val);
    return `
      <line x1="${x.toFixed(1)}" y1="${topPad}" x2="${x.toFixed(1)}" y2="${totalH - botPad}" stroke="rgba(11,11,12,0.18)" stroke-dasharray="4 3"/>
      <text x="${x.toFixed(1)}" y="${totalH - 10}" text-anchor="middle" fill="#5A5A62" font-size="10" font-family="Consolas, monospace" font-weight="700">${val.toFixed(0)} ms</text>
    `;
  }).join('');

  const rows = tasks.map((t, i) => {
    const y = topPad + i * rowH + 8;
    const h = 24;
    const name = t.assignedWorkerName || t.assignedWorkerId || `W${i}`;
    const q = Number(t.metrics?.queueMs || 0);
    const ex = Number(t.metrics?.execMs || 0);
    const tr = Number(t.metrics?.transferOverheadMs || 0);
    const x0 = xOf(0);
    const wQ = Math.max(0, (q / maxEnd) * chartW);
    const wEx = Math.max(0, (ex / maxEnd) * chartW);
    const wTr = Math.max(0, (tr / maxEnd) * chartW);

    return `
      <g>
        <text x="${labelW - 10}" y="${y + 16}" text-anchor="end" fill="#0B0B0C" font-size="11.5" font-weight="800" font-family="Consolas, monospace">${name}</text>
        ${wQ > 0.5 ? `<rect x="${x0.toFixed(1)}" y="${y}" width="${wQ.toFixed(1)}" height="${h}" fill="#F2C900" stroke="#0B0B0C" stroke-width="1.6"><title>${name} Queue Wait: ${q.toFixed(1)} ms</title></rect>` : ''}
        ${wEx > 0.5 ? `<rect x="${(x0 + wQ).toFixed(1)}" y="${y}" width="${wEx.toFixed(1)}" height="${h}" fill="#0E7C4D" stroke="#0B0B0C" stroke-width="1.6"><title>${name} Compute: ${ex.toFixed(1)} ms</title></rect>` : ''}
        ${wTr > 0.5 ? `<rect x="${(x0 + wQ + wEx).toFixed(1)}" y="${y}" width="${wTr.toFixed(1)}" height="${h}" fill="#5B2EFF" stroke="#0B0B0C" stroke-width="1.6"><title>${name} Transfer/Overhead: ${tr.toFixed(1)} ms</title></rect>` : ''}
        <text x="${Math.min(totalW - 6, x0 + wQ + wEx + wTr + 6).toFixed(1)}" y="${y + 16}" fill="#0B0B0C" font-size="10" font-family="Consolas, monospace" font-weight="700">${t.status === 'completed' ? `${(q + ex + tr).toFixed(0)} ms` : t.status.toUpperCase()}</text>
      </g>
    `;
  }).join('');

  return `
    <div style="overflow-x:auto">
      <svg viewBox="0 0 ${totalW} ${totalH}" width="100%" style="display:block;min-width:520px">
        ${ticks}
        <line x1="${labelW}" y1="${topPad}" x2="${labelW}" y2="${totalH - botPad}" stroke="#0B0B0C" stroke-width="2"/>
        <line x1="${labelW}" y1="${totalH - botPad}" x2="${labelW + chartW}" y2="${totalH - botPad}" stroke="#0B0B0C" stroke-width="2"/>
        ${rows}
      </svg>
    </div>
    <div class="row" style="margin-top:8px;gap:14px;font-size:11px;font-family:var(--font-mono);font-weight:700">
      <span><i style="display:inline-block;width:10px;height:10px;background:#F2C900;border:1.5px solid #0B0B0C;margin-right:4px"></i>Queue Wait</span>
      <span><i style="display:inline-block;width:10px;height:10px;background:#0E7C4D;border:1.5px solid #0B0B0C;margin-right:4px"></i>Worker Compute</span>
      <span><i style="display:inline-block;width:10px;height:10px;background:#5B2EFF;border:1.5px solid #0B0B0C;margin-right:4px"></i>Transfer / Overhead</span>
    </div>
  `;
}

export async function renderClusterAnalytics(container, state, actions) {
  if (analyticsRefreshTimer) {
    clearTimeout(analyticsRefreshTimer);
    analyticsRefreshTimer = null;
  }

  let jobs = [];
  let workers = [];
  try {
    const [jRes, wRes] = await Promise.all([
      fetch('/api/cluster/jobs'),
      fetch('/api/cluster/workers'),
    ]);
    if (jRes.ok) jobs = (await jRes.json()).jobs || [];
    if (wRes.ok) workers = (await wRes.json()).workers || [];
  } catch (err) {
    actions.toast(`Cluster analytics error: ${err.message}`, 'err');
  }

  const completedJobs = jobs.filter((j) => j.status === 'completed' && j.metrics);
  const chartJobs = completedJobs.slice(0, 10).reverse();
  const latestDistOrAny = completedJobs.find((j) => (j.tasks || []).length > 1) || completedJobs[0] || null;
  const countByStatus = (s) => jobs.filter((j) => j.status === s).length;
  const hasActiveJobs = jobs.some((j) => j.status === 'queued' || j.status === 'running');

  const avgQueueMs = completedJobs.length > 0
    ? (completedJobs.reduce((s, j) => s + Number(j.metrics.queueMs || 0), 0) / completedJobs.length).toFixed(1)
    : '0.0';
  const avgComputeMs = completedJobs.length > 0
    ? (completedJobs.reduce((s, j) => s + Number(j.metrics.maxExecMs || 0), 0) / completedJobs.length).toFixed(1)
    : '0.0';

  const workerTotals = new Map();
  for (const j of completedJobs) {
    for (const t of j.tasks || []) {
      const name = t.assignedWorkerName || t.assignedWorkerId || 'unknown';
      const prev = workerTotals.get(name) || { tasks: 0, execMs: 0, roundTripMs: 0 };
      prev.tasks += 1;
      prev.execMs += Number(t.metrics?.execMs || 0);
      prev.roundTripMs += Number(t.metrics?.roundTripMs || 0);
      workerTotals.set(name, prev);
    }
  }
  const workerNames = [...workerTotals.keys()];

  container.innerHTML = `
    <div class="stack">
      <section class="grid grid-4">
        <div class="kpi" style="--accent:#0E7C4D">
          <div class="kpi-label">Completed Jobs</div>
          <div class="kpi-value">${completedJobs.length}</div>
          <div class="kpi-foot">Queue: ${countByStatus('queued')} · Running: ${countByStatus('running')}</div>
        </div>
        <div class="kpi" style="--accent:#F2C900">
          <div class="kpi-label">Avg Queue Wait</div>
          <div class="kpi-value">${avgQueueMs} ms</div>
          <div class="kpi-foot">Measured submit → dispatch</div>
        </div>
        <div class="kpi" style="--accent:#1246FF">
          <div class="kpi-label">Avg Compute Time</div>
          <div class="kpi-value">${avgComputeMs} ms</div>
          <div class="kpi-foot">Measured worker CPU exec</div>
        </div>
        <div class="kpi" style="--accent:#5B2EFF">
          <div class="kpi-label">Online Workers</div>
          <div class="kpi-value">${workers.filter((w) => w.status === 'online').length} / ${workers.length}</div>
          <div class="kpi-foot">${hasActiveJobs ? 'Auto-refreshing every 1.5s' : 'All jobs idle'}</div>
        </div>
      </section>

      <section class="card">
        <div class="between">
          <div>
            <h3 class="card-title">Cluster Graphs &amp; Execution Timeline <span class="badge b-emerald">Measured</span></h3>
            <p class="card-desc">Visualizes real Queue Wait, Compute, Transfer/Overhead, and per-worker partition timings across cluster jobs.</p>
          </div>
          <div class="row">
            <a class="btn btn-sm" href="/cluster" data-route="/cluster">← Back to Cluster &amp; Jobs</a>
            <button class="btn btn-primary btn-sm" id="btn-analytics-refresh">↻ Refresh</button>
          </div>
        </div>
      </section>

      ${completedJobs.length === 0 ? `
        <section class="card">
          <p style="margin:0;color:var(--ink-muted)">No completed cluster jobs yet. Submit a job on <a href="/cluster" data-route="/cluster">Cluster &amp; Jobs</a> to populate these graphs.</p>
        </section>
      ` : `
        <section class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Live Worker Execution Timeline (Queue → Compute → Transfer) <span class="badge b-emerald">Measured</span></h3>
              <p class="card-desc"><code>${latestDistOrAny ? `${latestDistOrAny.id} · ${latestDistOrAny.workload} (${latestDistOrAny.mode})` : '—'}</code> — Parallel worker execution from t=0 submit</p>
            </div>
            <span class="badge b-cyan">Wall: ${Number(latestDistOrAny?.metrics?.totalWallMs || 0).toFixed(0)} ms</span>
          </div>
          ${renderJobTimelineSvg(latestDistOrAny)}
        </section>

        <section class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Queue, Compute &amp; Wall-Time Trend (Line Graph) <span class="badge b-emerald">Measured</span></h3>
              <p class="card-desc">Tracks how each job moved through the queue vs actual execution time in chronological order</p>
            </div>
            <span class="badge b-cyan">${chartJobs.length} completed</span>
          </div>
          ${renderLineChart({
            labels: chartJobs.map((j) => `${j.workload.replace('parallel_', 'p_').replace('matrix_', 'm_').replace('heat_', 'h_')} (${j.id.slice(-4)})`),
            series: [
              { label: 'Total Wall (ms)', color: '#0B0B0C', values: chartJobs.map((j) => Number(j.metrics.totalWallMs || 0)), dashed: true },
              { label: 'Queue Wait (ms)', color: '#F2C900', values: chartJobs.map((j) => Number(j.metrics.queueMs || 0)) },
              { label: 'Compute (ms)', color: '#0E7C4D', values: chartJobs.map((j) => Number(j.metrics.maxExecMs || 0)) },
              { label: 'Transfer / Overhead (ms)', color: '#5B2EFF', values: chartJobs.map((j) => Number(j.metrics.transferOverheadMs || 0)) },
            ],
            unit: ' ms',
          })}
        </section>

        <section class="grid grid-2">
          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">Job Time Breakdown (ms) <span class="badge b-emerald">Measured</span></h3>
                <p class="card-desc">Stacked Queue Wait, Compute, Transfer/Overhead &amp; Aggregation per job</p>
              </div>
            </div>
            ${renderStackedBarChart({
              labels: chartJobs.map((j) => `${j.workload.replace('parallel_', 'p_').replace('matrix_', 'm_').replace('heat_', 'h_')} (${j.id.slice(-4)})`),
              series: [
                { label: 'Compute', color: '#0E7C4D', values: chartJobs.map((j) => Number(j.metrics.maxExecMs || 0)) },
                { label: 'Queue Wait', color: '#F2C900', values: chartJobs.map((j) => Number(j.metrics.queueMs || 0)) },
                { label: 'Transfer / Overhead', color: '#5B2EFF', values: chartJobs.map((j) => Number(j.metrics.transferOverheadMs || 0)) },
                { label: 'Aggregation', color: '#1246FF', values: chartJobs.map((j) => Number(j.metrics.aggregationMs || 0)) },
              ],
              unit: ' ms',
            })}
          </div>

          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">Per-Worker Partition Time (Latest Job) <span class="badge b-emerald">Measured</span></h3>
                <p class="card-desc">Exec vs Round-Trip per worker on <code>${latestDistOrAny?.id || '—'}</code></p>
              </div>
            </div>
            ${renderGroupedBarChart({
              labels: (latestDistOrAny?.tasks || []).map((t) => t.assignedWorkerName || t.assignedWorkerId),
              series: [
                { label: 'Worker Compute (ms)', color: '#0E7C4D', values: (latestDistOrAny?.tasks || []).map((t) => Number(t.metrics?.execMs || 0)) },
                { label: 'Round-Trip (ms)', color: '#1246FF', values: (latestDistOrAny?.tasks || []).map((t) => Number(t.metrics?.roundTripMs || 0)) },
              ],
              unit: ' ms',
            })}
          </div>
        </section>

        <section class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Cumulative Worker Utilization (All Completed Jobs) <span class="badge b-emerald">Measured</span></h3>
              <p class="card-desc">Total measured compute time and task count handled by each worker</p>
            </div>
          </div>
          ${renderGroupedBarChart({
            labels: workerNames.map((n) => `${n} (${workerTotals.get(n).tasks}t)`),
            series: [
              { label: 'Total Compute (ms)', color: '#0E7C4D', values: workerNames.map((n) => Number(workerTotals.get(n).execMs.toFixed(2))) },
              { label: 'Total Round-Trip (ms)', color: '#5B2EFF', values: workerNames.map((n) => Number(workerTotals.get(n).roundTripMs.toFixed(2))) },
            ],
            unit: ' ms',
          })}
        </section>
      `}
    </div>
  `;

  container.querySelector('#btn-analytics-refresh')?.addEventListener('click', () => renderClusterAnalytics(container, state, actions));
  bindChartTooltips(container);

  if (hasActiveJobs && state.view === 'clusterAnalytics') {
    analyticsRefreshTimer = setTimeout(() => {
      if (state.view === 'clusterAnalytics') renderClusterAnalytics(container, state, actions);
    }, 1500);
  }
}
