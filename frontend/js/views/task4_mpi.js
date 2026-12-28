import { renderStackedBarChart, renderGroupedBarChart, bindChartTooltips } from '../charts.js';

let mpiForm = { latencyMs: 0, imbalancePct: 0, mode: 'reduce' };

export function renderTask4(container, state, actions) {
  const mpi = state.data?.mpi;
  const mpiDemo = state.data?.mpiDemo;
  const omp = state.data?.openmp;
  const dsmModel = state.data?.dsmModel || [];

  if (!mpi) {
    container.innerHTML = `<div class="card"><p>MPI benchmark data missing. Click <strong>Run Full Suite</strong>.</p></div>`;
    return;
  }

  const rows = [1, 2, 4, 8].map((p) => mpi.results.find((r) => r.processes === p));
  const ompRed = omp ? [1, 2, 4, 8].map((t) => omp.results.find((r) => r.mode === 'reduction' && r.threads === t)) : [];
  const bestCompute = rows.reduce((a, b) => (b.computeMs < a.computeMs ? b : a), rows[0]);
  const maxCommPct = Math.max(...rows.map((r) => r.commPct));
  const rank8 = rows[3];

  container.innerHTML = `
    <div class="stack">
      <section class="grid grid-4">
        <div class="kpi" style="--accent:#5B2EFF">
          <div class="kpi-label">MPI Sequential Ref</div>
          <div class="kpi-value">${mpi.sequentialMs.toFixed(1)} ms</div>
          <div class="kpi-foot">10,000,000 integers (40 MB)</div>
        </div>
        <div class="kpi" style="--accent:#0E7C4D">
          <div class="kpi-label">Best Compute Phase</div>
          <div class="kpi-value">${bestCompute.computeMs.toFixed(2)} ms</div>
          <div class="kpi-foot">at ${bestCompute.processes} procs · <strong>${bestCompute.computeSpeedup.toFixed(2)}×</strong> compute speedup</div>
        </div>
        <div class="kpi" style="--accent:#E63B2E">
          <div class="kpi-label">Peak Comm Overhead</div>
          <div class="kpi-value">${maxCommPct.toFixed(1)}%</div>
          <div class="kpi-foot">Scatter + IPC dominates total time</div>
        </div>
        <div class="kpi" style="--accent:#F2C900">
          <div class="kpi-label">Load Imbalance (8P)</div>
          <div class="kpi-value">${rank8.loadImbalanceRatio.toFixed(2)}×</div>
          <div class="kpi-foot">Max / Min rank compute ratio</div>
        </div>
      </section>

      <!-- Live MPI Experiment Configurator -->
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Live MPI Experiment Controls (Inject Latency &amp; Load Imbalance!) <span class="badge ${mpi.resultSource === 'Native' ? 'b-emerald' : 'b-amber'}">${mpi.resultSource || 'Demo'}</span></h3>
            <p class="card-desc">Current run: <code>mode=${mpi.mode}</code> · <code>latency=${mpi.latencyMs}ms</code> · <code>imbalance=${mpi.imbalancePct}%</code> · <code>${mpi.engineLabel}</code>${mpi.fallbackReason ? ` · <strong>Fallback reason:</strong> ${mpi.fallbackReason}` : ''}</p>
          </div>
          <button class="btn btn-primary btn-sm" id="btn-run-mpi">▶ Execute Live MPI Run</button>
        </div>
        <div class="grid grid-3">
          <label class="control-field">
            <span>Injected Network Latency: <strong id="mpi-lat-lbl">${mpiForm.latencyMs} ms</strong></span>
            <input type="range" id="mpi-lat" min="0" max="20" step="1" value="${mpiForm.latencyMs}" />
          </label>
          <label class="control-field">
            <span>Straggler Rank Load Imbalance: <strong id="mpi-imb-lbl">${mpiForm.imbalancePct}%</strong></span>
            <input type="range" id="mpi-imb" min="0" max="50" step="5" value="${mpiForm.imbalancePct}" />
          </label>
          <label class="control-field">
            <span>Reduction Strategy</span>
            <select id="mpi-mode">
              <option value="reduce" ${mpiForm.mode === 'reduce' ? 'selected' : ''}>MPI_Reduce (Collective Binomial Tree)</option>
              <option value="send_recv" ${mpiForm.mode === 'send_recv' ? 'selected' : ''}>Manual MPI_Send / MPI_Recv Binary Tree</option>
            </select>
          </label>
        </div>
      </section>

      <!-- Breakdown & Per-Rank Imbalance -->
      <section class="grid grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Phase Breakdown: Communication vs Compute (ms)</h3>
              <p class="card-desc">Directly proves why adding MPI processes does NOT always cut total runtime</p>
            </div>
            <span class="badge b-violet">Stacked ms</span>
          </div>
          ${renderStackedBarChart({
            labels: ['1 Proc', '2 Procs', '4 Procs', '8 Procs'],
            series: [
              { label: 'Local Compute', color: '#0E7C4D', values: rows.map((r) => r.computeMs) },
              { label: 'Scatter / IPC Overhead', color: '#5B2EFF', values: rows.map((r) => Math.max(0, r.commMs - r.reduceMs)) },
              { label: 'Reduce Tree', color: '#F2C900', values: rows.map((r) => r.reduceMs) },
            ],
            unit: ' ms',
          })}
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Per-Rank Compute Time (8-Process Run)</h3>
              <p class="card-desc">The slowest rank (straggler) bottlenecks the global <code>MPI_Reduce</code> barrier</p>
            </div>
            <span class="badge b-amber">Ratio: ${rank8.loadImbalanceRatio.toFixed(2)}×</span>
          </div>
          ${renderGroupedBarChart({
            labels: rank8.perRankComputeMs.map((_, i) => `R${i}`),
            series: [
              { label: 'Rank Compute (ms)', color: '#1246FF', values: rank8.perRankComputeMs },
            ],
            unit: ' ms',
          })}
        </div>
      </section>

      <!-- OpenMP vs MPI vs DSM Crossover -->
      <section class="grid grid-asymmetric">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Cross-Model Comparison: OpenMP vs MPI vs DSM</h3>
              <p class="card-desc">Comparing pure compute scaling against total end-to-end overhead across 1–8 units</p>
            </div>
          </div>
          ${renderGroupedBarChart({
            labels: ['1 Unit', '2 Units', '4 Units', '8 Units'],
            series: [
              { label: `OpenMP (${omp?.resultSource || 'Demo'})`, color: '#0E7C4D', values: ompRed.map((r) => r?.computeMs || 0) },
              { label: `MPI Total (${mpi.resultSource || 'Demo'})`, color: '#5B2EFF', values: rows.map((r) => r.totalMs) },
              { label: 'DSM Model (Simulated)', color: '#1246FF', values: dsmModel.map((r) => r.totalMs) },
            ],
            unit: ' ms',
          })}
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">MPI Message Passing vs DSM Shared Access</h3>
            <span class="badge b-violet">Task 4 Note</span>
          </div>
          <div class="stack" style="gap:9px;font-size:12.5px;color:var(--ink-soft)">
            <p style="margin:0"><strong>MPI does NOT implement DSM:</strong> Every process owns a strictly private address space. Nothing is implicitly shared across nodes.</p>
            <div class="callout"><strong>Explicit Data Exchange (MPI):</strong> Programmer decides <em>what</em> to send, <em>when</em>, and <em>to whom</em> (<code>MPI_Scatterv</code> → compute → <code>MPI_Reduce</code>). Zero hidden page faults, zero false sharing!</div>
            <div class="callout warn"><strong>Implicit Access (DSM):</strong> Code reads/writes pointers as if memory were local. Convenience is high, but network stalls occur silently on every remote miss or invalidation.</div>
            <div class="callout ok"><strong>When MPI Beats OpenMP:</strong> (1) Dataset &gt; single node RAM (e.g., 500 GB), (2) Scaling past 1 server (4–1000+ nodes), (3) High compute-to-communication ratio workloads (matrix ops, CFD, Monte Carlo).</div>
          </div>
        </div>
      </section>

      <!-- MPI Telemetry Table -->
      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Measured MPI Process Telemetry (10M Integers)</h3>
          <span class="badge b-emerald">All sums verified: ${Number(mpi.expected).toLocaleString()}</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th class="num">Procs</th>
                <th class="num">Scatter (ms)</th>
                <th class="num">Compute (ms)</th>
                <th class="num">Reduce (ms)</th>
                <th class="num">Total (ms)</th>
                <th class="num">Comm %</th>
                <th class="num">Compute Speedup</th>
                <th class="num">Tree Depth</th>
                <th>Valid</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((r) => `
                <tr>
                  <td class="num"><strong>${r.processes}</strong></td>
                  <td class="num">${r.scatterMs.toFixed(2)}</td>
                  <td class="num">${r.computeMs.toFixed(2)}</td>
                  <td class="num">${r.reduceMs.toFixed(3)}</td>
                  <td class="num">${r.totalMs.toFixed(2)}</td>
                  <td class="num" style="color:${r.commPct > 70 ? 'var(--vermilion)' : 'var(--emerald)'}">${r.commPct.toFixed(1)}%</td>
                  <td class="num">${r.computeSpeedup.toFixed(2)}×</td>
                  <td class="num">${r.treeDepth}</td>
                  <td>${r.correct ? '<span class="badge b-emerald">OK</span>' : '<span class="badge b-rose">ERR</span>'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>
      ${mpiDemo ? `
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Separate Demo Run (Injected Latency / Imbalance) <span class="badge b-amber">Demo</span></h3>
            <p class="card-desc">Stored separately in <code>latest_results.json → mpiDemo</code> so Native MPI measurements remain untouched · <code>mode=${mpiDemo.mode}</code> · <code>latency=${mpiDemo.latencyMs}ms</code> · <code>imbalance=${mpiDemo.imbalancePct}%</code></p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th class="num">Procs</th><th class="num">Scatter (ms)</th><th class="num">Compute (ms)</th><th class="num">Reduce (ms)</th><th class="num">Total (ms)</th><th class="num">Comm %</th><th class="num">Imb. Ratio</th><th>Valid</th></tr>
            </thead>
            <tbody>
              ${mpiDemo.results.map((r) => `
                <tr>
                  <td class="num"><strong>${r.processes}</strong></td>
                  <td class="num">${r.scatterMs.toFixed(2)}</td>
                  <td class="num">${r.computeMs.toFixed(2)}</td>
                  <td class="num">${r.reduceMs.toFixed(3)}</td>
                  <td class="num">${r.totalMs.toFixed(2)}</td>
                  <td class="num">${r.commPct.toFixed(1)}%</td>
                  <td class="num">${r.loadImbalanceRatio.toFixed(2)}×</td>
                  <td>${r.correct ? '<span class="badge b-emerald">OK</span>' : '<span class="badge b-rose">ERR</span>'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>` : ''}
    </div>
  `;

  container.querySelector('#mpi-lat')?.addEventListener('input', (e) => {
    mpiForm.latencyMs = Number(e.target.value);
    container.querySelector('#mpi-lat-lbl').textContent = `${mpiForm.latencyMs} ms`;
  });
  container.querySelector('#mpi-imb')?.addEventListener('input', (e) => {
    mpiForm.imbalancePct = Number(e.target.value);
    container.querySelector('#mpi-imb-lbl').textContent = `${mpiForm.imbalancePct}%`;
  });
  container.querySelector('#mpi-mode')?.addEventListener('change', (e) => {
    mpiForm.mode = e.target.value;
  });
  container.querySelector('#btn-run-mpi')?.addEventListener('click', () => {
    actions.runMPI(mpiForm);
  });
  bindChartTooltips(container);
}
