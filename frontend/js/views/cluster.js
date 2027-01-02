// frontend/js/views/cluster.js
// Extends GRIDMEM with live heterogeneous cluster monitoring, job submission,
// explainable scheduler decisions, real DSM Object API, and multi-host MPI plan.
// Charts & execution timelines live on the dedicated /cluster-analytics page.
// Strictly reuses existing Swiss-brutalist CSS classes and variables (zero redesign).

let lastToken = null;
let lastSchedule = null;
let autoRefreshTimer = null;
function getAdminToken() {
  try { return sessionStorage.getItem('gridmem_admin_token') || ''; } catch { return ''; }
}
function setAdminToken(v) {
  try { sessionStorage.setItem('gridmem_admin_token', v); } catch { /* ignore */ }
}
function adminHeaders(extra = {}) {
  const t = getAdminToken();
  return t ? { ...extra, 'X-Admin-Token': t } : { ...extra };
}
let clusterForm = {
  workload: 'parallel_sum',
  mode: 'auto',
  n: 10000000,
  size: 128,
  iters: 200,
  requiresGpu: false,
};
let dsmForm = {
  id: 'shared_x',
  value: '100',
  actor: 'controller',
};

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString();
}

function statusBadge(s) {
  if (s === 'online' || s === 'completed') return `<span class="badge b-emerald">${s}</span>`;
  if (s === 'running' || s === 'queued') return `<span class="badge b-amber">${s}</span>`;
  if (s === 'offline' || s === 'failed' || s === 'revoked' || s === 'cancelled') return `<span class="badge b-rose">${s}</span>`;
  return `<span class="badge b-slate">${s || 'unknown'}</span>`;
}

export async function renderCluster(container, state, actions) {
  container.innerHTML = `<div class="loading-state"><div class="spinner"></div><p>Loading cluster registry…</p></div>`;

  let workers = [];
  let jobs = [];
  let dsmObjects = [];
  let mpiPlan = null;

  try {
    const [wRes, jRes, dRes, mRes] = await Promise.all([
      fetch('/api/cluster/workers'),
      fetch('/api/cluster/jobs'),
      fetch('/api/cluster/dsm/objects'),
      fetch('/api/cluster/mpi/plan'),
    ]);
    if (wRes.ok) workers = (await wRes.json()).workers || [];
    if (jRes.ok) jobs = (await jRes.json()).jobs || [];
    if (dRes.ok) dsmObjects = (await dRes.json()).objects || [];
    if (mRes.ok) mpiPlan = await mRes.json();
  } catch (err) {
    actions.toast(`Cluster API error: ${err.message}`, 'err');
  }

  const online = workers.filter((w) => w.status === 'online');
  const totalCores = online.reduce((s, w) => s + (w.resources?.logicalCores || 0), 0);
  const totalFreeRamGB = (online.reduce((s, w) => s + (w.resources?.memoryFreeMB || 0), 0) / 1024).toFixed(1);
  const gpuWorkers = online.filter((w) => w.resources?.gpu?.available).length;
  const controllerOrigin = window.location.origin;

  const completedJobs = jobs.filter((j) => j.status === 'completed' && j.metrics);
  const chartJobs = completedJobs.slice(0, 10).reverse();
  const latestDistOrAny = completedJobs.find((j) => (j.tasks || []).length > 1) || completedJobs[0] || null;
  const countByStatus = (s) => jobs.filter((j) => j.status === s).length;
  const hasActiveJobs = jobs.some((j) => j.status === 'queued' || j.status === 'running');

  if (autoRefreshTimer) {
    clearTimeout(autoRefreshTimer);
    autoRefreshTimer = null;
  }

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
          <div class="kpi-label">Online Workers</div>
          <div class="kpi-value">${online.length} / ${workers.length}</div>
          <div class="kpi-foot">Real registered agents (no simulated workers)</div>
        </div>
        <div class="kpi" style="--accent:#1246FF">
          <div class="kpi-label">Online CPU Cores</div>
          <div class="kpi-value">${totalCores}</div>
          <div class="kpi-foot">Logical cores across online machines</div>
        </div>
        <div class="kpi" style="--accent:#5B2EFF">
          <div class="kpi-label">Free RAM (Per-Node Sum)</div>
          <div class="kpi-value">${totalFreeRamGB} GB</div>
          <div class="kpi-foot">Separate DRAM per host (NOT merged RAM)</div>
        </div>
        <div class="kpi" style="--accent:#F2C900">
          <div class="kpi-label">GPU-Capable Workers</div>
          <div class="kpi-value">${gpuWorkers}</div>
          <div class="kpi-foot">${gpuWorkers === 0 ? 'Unavailable (no GPU detected)' : 'Detected via driver CLI'}</div>
        </div>
      </section>

      <!-- Admin Auth Bar -->
      <section class="card">
        <div class="between" style="gap:12px;flex-wrap:wrap">
          <div>
            <h3 class="card-title">Controller Admin Token <span class="badge b-emerald">Auth Enabled</span></h3>
            <p class="card-desc">Copied from the server console on startup (or <code>GRIDMEM_ADMIN_TOKEN</code>). Stored only in browser <code>sessionStorage</code>.</p>
          </div>
          <div class="row" style="align-items:flex-end">
            <label class="control-field" style="min-width:260px">
              <span>Admin Token</span>
              <input type="password" id="cl-admin-token" placeholder="gma_..." value="${getAdminToken()}" />
            </label>
            <button class="btn btn-sm btn-primary" id="btn-save-admin-token">Save Token</button>
          </div>
        </div>
      </section>

      <!-- Worker Registration & Live Table -->
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Registered Cluster Workers <span class="badge b-emerald">Measured</span></h3>
            <p class="card-desc">Workers connect outbound using an enrollment token (SHA-256 hashed at rest). No inbound worker ports required.</p>
          </div>
          <div class="row">
            <button class="btn btn-sm" id="btn-cluster-refresh">↻ Refresh</button>
            <button class="btn btn-primary btn-sm" id="btn-gen-token">+ Create Enrollment Token</button>
          </div>
        </div>
        ${lastToken ? `
          <div class="callout warn" style="margin-bottom:12px">
            <strong>One-Time Enrollment Token</strong> (expires ${fmtTime(lastToken.expiresAt)}):<br/>
            <code>node worker/worker_agent.mjs --controller ${controllerOrigin} --token ${lastToken.enrollmentToken} --name Laptop-B</code>
          </div>
        ` : ''}
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Worker</th>
                <th>Status</th>
                <th>OS / Arch</th>
                <th>CPU</th>
                <th class="num">RAM Free / Total</th>
                <th>GPU</th>
                <th class="num">RTT</th>
                <th>Heartbeat</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${workers.length === 0 ? `
                <tr><td colspan="9" style="text-align:center;color:var(--ink-muted)">No workers registered yet. Generate an enrollment token above and start <code>worker/worker_agent.mjs</code> on this PC or another laptop.</td></tr>
              ` : workers.map((w) => `
                <tr>
                  <td><strong>${w.name}</strong><div class="mono" style="font-size:10px;color:var(--ink-muted)">${w.id} · ${w.host}</div></td>
                  <td>${statusBadge(w.status)}</td>
                  <td class="mono">${w.resources ? `${w.resources.platform}/${w.resources.arch}` : '—'}</td>
                  <td>${w.resources ? `${w.resources.logicalCores}T · ${w.resources.cpuModel.slice(0, 26)}` : '—'}</td>
                  <td class="num">${w.resources ? `${(w.resources.memoryFreeMB / 1024).toFixed(1)} / ${(w.resources.memoryTotalMB / 1024).toFixed(1)} GB` : '—'}</td>
                  <td>${w.resources?.gpu?.available ? `<span class="badge b-emerald">${w.resources.gpu.backend}</span>` : '<span class="badge b-slate">Unavailable</span>'}</td>
                  <td class="num">${typeof w.rttMs === 'number' ? `${w.rttMs} ms` : '—'}</td>
                  <td class="mono">${fmtTime(w.lastHeartbeatAt)}</td>
                  <td><button class="btn btn-sm btn-rose" data-revoke="${w.id}">Revoke</button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>

      <!-- Job Submission & Explainable Scheduler -->
      <section class="grid grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Submit Approved Workload</h3>
              <p class="card-desc">Allow-listed executors only — zero arbitrary shell execution.</p>
            </div>
            <span class="badge b-cyan">Scheduler v1</span>
          </div>
          <div class="stack" style="gap:10px">
            <div class="grid grid-2">
              <label class="control-field">
                <span>Workload</span>
                <select id="cl-workload">
                  <option value="parallel_sum" ${clusterForm.workload === 'parallel_sum' ? 'selected' : ''}>parallel_sum (Partitionable)</option>
                  <option value="matrix_multiply" ${clusterForm.workload === 'matrix_multiply' ? 'selected' : ''}>matrix_multiply (Partitionable)</option>
                  <option value="heat_stencil" ${clusterForm.workload === 'heat_stencil' ? 'selected' : ''}>heat_stencil (Single-Worker)</option>
                </select>
              </label>
              <label class="control-field">
                <span>Execution Mode</span>
                <select id="cl-mode">
                  <option value="auto" ${clusterForm.mode === 'auto' ? 'selected' : ''}>auto (Intelligent Scheduler)</option>
                  <option value="single" ${clusterForm.mode === 'single' ? 'selected' : ''}>single</option>
                  <option value="distributed" ${clusterForm.mode === 'distributed' ? 'selected' : ''}>distributed</option>
                  <option value="concurrent" ${clusterForm.mode === 'concurrent' ? 'selected' : ''}>concurrent</option>
                </select>
              </label>
            </div>
            ${clusterForm.workload === 'parallel_sum' ? `
              <label class="control-field">
                <span>Dataset Size N</span>
                <input type="number" id="cl-n" min="1000" max="200000000" step="1000000" value="${clusterForm.n}" />
              </label>
            ` : clusterForm.workload === 'matrix_multiply' ? `
              <label class="control-field">
                <span>Matrix Size (M × M)</span>
                <input type="number" id="cl-size" min="16" max="1024" step="16" value="${clusterForm.size}" />
              </label>
            ` : `
              <div class="grid grid-2">
                <label class="control-field">
                  <span>Grid Size N</span>
                  <input type="number" id="cl-n" min="100" max="200000" step="1000" value="${clusterForm.n > 200000 ? 10000 : clusterForm.n}" />
                </label>
                <label class="control-field">
                  <span>Iterations</span>
                  <input type="number" id="cl-iters" min="1" max="2000" step="50" value="${clusterForm.iters}" />
                </label>
              </div>
            `}
            <button class="btn btn-primary" id="btn-submit-job">▶ Analyze &amp; Dispatch Job</button>
          </div>
          ${lastSchedule ? `
            <div class="callout ${lastSchedule.feasible ? 'ok' : 'danger'}" style="margin-top:12px">
              <strong>Scheduler Decision (${lastSchedule.mode || 'rejected'}):</strong><br/>
              ${lastSchedule.explanation}
            </div>
          ` : ''}
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Multi-Host MPI &amp; Hybrid Plan <span class="badge b-violet">Configured</span></h3>
              <p class="card-desc">${mpiPlan?.isMultiHost ? 'Multi-host ready across online workers' : 'Single-machine only (< 2 distinct hosts online)'}</p>
            </div>
          </div>
          <div class="stack" style="gap:8px;font-size:12px">
            <div class="callout">${mpiPlan?.note || 'No MPI plan available.'}</div>
            <pre style="margin:0;padding:10px;background:var(--paper);border:var(--border-thin);overflow-x:auto;font-family:var(--font-mono);font-size:11px">${mpiPlan?.command || ''}</pre>
          </div>
        </div>
      </section>

      <!-- Jobs Table -->
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Cluster Jobs &amp; Measured Execution</h3>
            <p class="card-desc">
              Queue: <strong>${countByStatus('queued')}</strong> ·
              Running: <strong>${countByStatus('running')}</strong> ·
              Completed: <strong>${countByStatus('completed')}</strong> ·
              Failed: <strong>${countByStatus('failed')}</strong> ·
              Cancelled: <strong>${countByStatus('cancelled')}</strong>
              ${hasActiveJobs ? ' · <span class="badge b-amber">Auto-refreshing</span>' : ''}
            </p>
          </div>
          <div class="row">
            <a class="btn btn-sm" href="/cluster-analytics" data-route="/cluster-analytics">View Graphs →</a>
            <span class="badge b-slate">${jobs.length} recent</span>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Job ID</th>
                <th>Workload</th>
                <th>Mode</th>
                <th>Workers</th>
                <th>Status</th>
                <th class="num">Exec (ms)</th>
                <th class="num">Wall (ms)</th>
                <th>Valid</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${jobs.length === 0 ? `
                <tr><td colspan="9" style="text-align:center;color:var(--ink-muted)">No cluster jobs submitted yet.</td></tr>
              ` : jobs.map((j) => `
                <tr>
                  <td class="mono">${j.id}</td>
                  <td class="mono">${j.workload}</td>
                  <td><span class="badge b-cyan">${j.mode}</span></td>
                  <td class="mono">${(j.workers || []).map((w) => w.name).join(', ')}</td>
                  <td>${statusBadge(j.status)}</td>
                  <td class="num">${j.metrics ? j.metrics.maxExecMs.toFixed(2) : '—'}</td>
                  <td class="num">${j.metrics ? j.metrics.totalWallMs.toFixed(2) : '—'}</td>
                  <td>${j.metrics ? (j.metrics.correct ? '<span class="badge b-emerald">MATCH</span>' : '<span class="badge b-rose">ERR</span>') : '—'}</td>
                  <td>${(j.status === 'queued' || j.status === 'running') ? `<button class="btn btn-sm btn-rose" data-cancel="${j.id}">Cancel</button>` : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>

      <!-- Real DSM Object/Page API -->
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Explicit DSM Object/Page Runtime <span class="badge b-cyan">Real API</span></h3>
            <p class="card-desc">Separate from the T1 MSI educational simulator. Explicit object directory, versioning, locks &amp; invalidation over HTTP/TLS (NOT transparent OS page-fault shared RAM).</p>
          </div>
        </div>
        <div class="grid grid-4" style="margin-bottom:12px">
          <label class="control-field"><span>Object ID</span><input type="text" id="dsm-obj-id" value="${dsmForm.id}" /></label>
          <label class="control-field"><span>Value (Write)</span><input type="text" id="dsm-obj-val" value="${dsmForm.value}" /></label>
          <label class="control-field"><span>Actor</span><input type="text" id="dsm-obj-actor" value="${dsmForm.actor}" /></label>
          <div class="row" style="align-items:flex-end">
            <button class="btn btn-sm btn-emerald" id="btn-dsm-read">Read</button>
            <button class="btn btn-sm btn-primary" id="btn-dsm-write">Write</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Object</th><th>State</th><th class="num">Ver</th><th>Owner</th><th>Sharers</th><th>Value</th><th class="num">Invalidations</th></tr></thead>
            <tbody>
              ${dsmObjects.length === 0 ? `
                <tr><td colspan="7" style="text-align:center;color:var(--ink-muted)">No DSM objects created yet. Use Read/Write above.</td></tr>
              ` : dsmObjects.map((o) => `
                <tr>
                  <td class="mono"><strong>${o.id}</strong></td>
                  <td><span class="badge ${o.state === 'M' ? 'b-amber' : 'b-emerald'}">${o.state}</span></td>
                  <td class="num">v${o.version}</td>
                  <td class="mono">${o.owner}</td>
                  <td class="mono">${o.sharers.join(', ')}</td>
                  <td class="mono">${JSON.stringify(o.value)}</td>
                  <td class="num">${o.invalidatedCount}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  container.querySelector('#btn-save-admin-token')?.addEventListener('click', () => {
    const val = container.querySelector('#cl-admin-token')?.value.trim() || '';
    setAdminToken(val);
    actions.toast(val ? 'Admin token saved for this session.' : 'Admin token cleared.', 'ok');
  });

  container.querySelector('#btn-cluster-refresh')?.addEventListener('click', () => renderCluster(container, state, actions));
  container.querySelector('#btn-gen-token')?.addEventListener('click', async () => {
    const res = await fetch('/api/cluster/enrollment-token', {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ label: 'worker', maxUses: 1 }),
    });
    const data = await res.json();
    if (!res.ok) return actions.toast(data.error || 'Token creation failed', 'err');
    lastToken = data;
    actions.toast('One-time enrollment token generated!', 'ok');
    renderCluster(container, state, actions);
  });

  container.querySelectorAll('[data-revoke]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-revoke');
      const res = await fetch(`/api/cluster/workers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return actions.toast(data.error || 'Revoke failed', 'err');
      actions.toast(`Revoked worker ${id}`, 'ok');
      renderCluster(container, state, actions);
    });
  });

  container.querySelectorAll('[data-cancel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-cancel');
      const res = await fetch(`/api/cluster/jobs/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
        headers: adminHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return actions.toast(data.error || 'Cancel failed', 'err');
      actions.toast(`Cancelled job ${id}`, 'ok');
      renderCluster(container, state, actions);
    });
  });

  container.querySelector('#cl-workload')?.addEventListener('change', (e) => {
    clusterForm.workload = e.target.value;
    renderCluster(container, state, actions);
  });
  container.querySelector('#cl-mode')?.addEventListener('change', (e) => {
    clusterForm.mode = e.target.value;
  });

  container.querySelector('#btn-submit-job')?.addEventListener('click', async () => {
    const params = {};
    if (clusterForm.workload === 'parallel_sum') {
      params.n = Number(container.querySelector('#cl-n')?.value || 10000000);
      clusterForm.n = params.n;
    } else if (clusterForm.workload === 'matrix_multiply') {
      params.size = Number(container.querySelector('#cl-size')?.value || 128);
      clusterForm.size = params.size;
    } else {
      params.n = Number(container.querySelector('#cl-n')?.value || 10000);
      params.iters = Number(container.querySelector('#cl-iters')?.value || 200);
      clusterForm.n = params.n;
      clusterForm.iters = params.iters;
    }
    const res = await fetch('/api/cluster/jobs', {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ workload: clusterForm.workload, mode: clusterForm.mode, params }),
    });
    const data = await res.json();
    lastSchedule = data.decision || data.job?.decision || null;
    if (!res.ok) {
      actions.toast(data.error || 'Job submission failed', 'err');
    } else {
      actions.toast(`Dispatched ${data.job.id} (${data.job.mode})`, 'ok');
    }
    renderCluster(container, state, actions);
  });

  container.querySelector('#btn-dsm-write')?.addEventListener('click', async () => {
    dsmForm.id = container.querySelector('#dsm-obj-id').value.trim();
    dsmForm.value = container.querySelector('#dsm-obj-val').value;
    dsmForm.actor = container.querySelector('#dsm-obj-actor').value.trim() || 'controller';
    const res = await fetch(`/api/cluster/dsm/objects/${encodeURIComponent(dsmForm.id)}`, {
      method: 'PUT',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ value: dsmForm.value, actor: dsmForm.actor }),
    });
    const data = await res.json();
    if (!res.ok) return actions.toast(data.error || 'DSM write failed', 'err');
    actions.toast(`DSM write ${data.coherenceEvent} (v${data.object.version})`, 'ok');
    renderCluster(container, state, actions);
  });

  container.querySelector('#btn-dsm-read')?.addEventListener('click', async () => {
    dsmForm.id = container.querySelector('#dsm-obj-id').value.trim();
    dsmForm.actor = container.querySelector('#dsm-obj-actor').value.trim() || 'controller';
    const res = await fetch(`/api/cluster/dsm/objects/${encodeURIComponent(dsmForm.id)}?actor=${encodeURIComponent(dsmForm.actor)}`);
    const data = await res.json();
    if (!res.ok) return actions.toast(data.error || 'DSM read failed', 'err');
    actions.toast(`DSM read ${data.coherenceEvent}: ${JSON.stringify(data.object.value)}`, 'ok');
    renderCluster(container, state, actions);
  });

  if (hasActiveJobs && state.view === 'cluster') {
    autoRefreshTimer = setTimeout(() => {
      if (state.view === 'cluster') renderCluster(container, state, actions);
    }, 1500);
  }
}
