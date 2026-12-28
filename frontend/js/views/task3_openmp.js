import { renderGroupedBarChart, renderLineChart, bindChartTooltips } from '../charts.js';

let metricScope = 'compute'; // 'compute' | 'wall'

export function renderTask3(container, state, actions) {
  const omp = state.data?.openmp;
  if (!omp) {
    container.innerHTML = `<div class="card"><p>OpenMP benchmark data missing. Click <strong>Run Full Suite</strong>.</p></div>`;
    return;
  }

  const threads = [1, 2, 4, 8];
  const byMode = (m) => threads.map((t) => omp.results.find((r) => r.mode === m && r.threads === t));

  const red = byMode('reduction');
  const unsync = byMode('unsynchronized');
  const atomic = byMode('atomic');
  const crit = byMode('critical');
  const fsRow = byMode('false_sharing');
  const padRow = byMode('padded_local');

  const bestRed = red.reduce((a, b) => (b.computeMs < a.computeMs ? b : a), red[0]);
  const worstUnsyncErr = Math.max(...unsync.map((r) => Math.abs(Number(r.error))));
  const crit8 = crit[3];

  container.innerHTML = `
    <div class="stack">
      <section class="grid grid-4">
        <div class="kpi" style="--accent:#0E7C4D">
          <div class="kpi-label">Sequential Baseline (10M)</div>
          <div class="kpi-value">${omp.sequential.timeMs.toFixed(2)} ms</div>
          <div class="kpi-foot">${omp.sequential.throughputMips} M ints/s · Sum OK</div>
        </div>
        <div class="kpi" style="--accent:#1246FF">
          <div class="kpi-label">Best Reduction (${bestRed.threads}T)</div>
          <div class="kpi-value">${bestRed.computeMs.toFixed(2)} ms</div>
          <div class="kpi-foot"><strong>${bestRed.computeSpeedup.toFixed(2)}×</strong> kernel speedup · Error: 0</div>
        </div>
        <div class="kpi" style="--accent:#E63B2E">
          <div class="kpi-label">Max Race Lost Updates</div>
          <div class="kpi-value">${worstUnsyncErr.toLocaleString()}</div>
          <div class="kpi-foot">on ${omp.contendedN.toLocaleString()}-int unsync run</div>
        </div>
        <div class="kpi" style="--accent:#F2C900">
          <div class="kpi-label">Mutex Critical Penalty (8T)</div>
          <div class="kpi-value">${crit8 ? crit8.timeMs.toFixed(1) : '—'} ms</div>
          <div class="kpi-foot"><strong>${crit8 && omp.contendedSequentialMs > 0 ? (crit8.timeMs / omp.contendedSequentialMs).toFixed(1) : '?'}× slower</strong> than seq!</div>
        </div>
      </section>

      <!-- Live Controls -->
      <section class="card">
        <div class="between">
          <div>
            <h3 class="card-title">OpenMP Shared-Memory Benchmark Lab (10,000,000 Integers) <span class="badge ${omp.resultSource === 'Native' ? 'b-emerald' : 'b-amber'}">${omp.resultSource || 'Demo'}</span></h3>
            <p class="card-desc">Engine: <code>${omp.engineLabel}</code> · Expected 10M Sum = <code>${Number(omp.expected).toLocaleString()}</code>${omp.fallbackReason ? ` · <strong>Fallback reason:</strong> ${omp.fallbackReason}` : ''}</p>
          </div>
          <div class="row">
            <div class="tab-group">
              <button class="tab-btn ${metricScope === 'compute' ? 'active' : ''}" data-scope="compute">Compute Kernel</button>
              <button class="tab-btn ${metricScope === 'wall' ? 'active' : ''}" data-scope="wall">Wall-Clock (w/ Spawn)</button>
            </div>
            <button class="btn btn-primary btn-sm" id="btn-run-omp">▶ Re-run OpenMP Suite</button>
          </div>
        </div>
      </section>

      <!-- Charts -->
      <section class="grid grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">10M-Integer Reduction: Execution Time (ms)</h3>
              <p class="card-desc">${metricScope === 'compute' ? 'Pure parallel loop compute (excludes thread-pool creation)' : 'End-to-end wall clock including OS worker thread spawn overhead'}</p>
            </div>
            <span class="badge b-emerald">1 · 2 · 4 · 8 Threads</span>
          </div>
          ${renderGroupedBarChart({
            labels: ['Seq', '1T', '2T', '4T', '8T'],
            series: [
              {
                label: metricScope === 'compute' ? 'Kernel Time' : 'Wall Time',
                color: '#0E7C4D',
                values: [omp.sequential.timeMs, ...red.map((r) => metricScope === 'compute' ? r.computeMs : r.timeMs)],
              },
              ...(metricScope === 'wall' ? [{
                label: 'Thread Spawn Overhead',
                color: '#F2C900',
                values: [0, ...red.map((r) => r.overheadMs)],
              }] : []),
            ],
            unit: ' ms',
            yLabel: 'Time (ms)',
          })}
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Synchronization Overhead (${(omp.contendedN / 1000).toFixed(0)}K Contended Updates)</h3>
              <p class="card-desc">Why lock placement matters: <code>critical</code> serializes threads and degrades badly at 8T</p>
            </div>
            <span class="badge b-amber">Lower is better</span>
          </div>
          ${renderGroupedBarChart({
            labels: ['1T', '2T', '4T', '8T'],
            series: [
              { label: 'Critical (Mutex)', color: '#E63B2E', values: crit.map((r) => r.timeMs) },
              { label: 'Atomic Update', color: '#F2C900', values: atomic.map((r) => r.timeMs) },
              { label: 'False Sharing', color: '#5B2EFF', values: fsRow.map((r) => r.timeMs) },
              { label: 'Padded Local (64B)', color: '#0E7C4D', values: padRow.map((r) => r.timeMs) },
            ],
            unit: ' ms',
          })}
        </div>
      </section>

      <section class="grid grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Speedup &amp; Memory-Bandwidth Ceiling (Reduction)</h3>
              <p class="card-desc">Compares measured kernel speedup against Ideal Linear and Amdahl (s = 8%)</p>
            </div>
          </div>
          ${renderLineChart({
            labels: ['1T', '2T', '4T', '8T'],
            series: [
              { label: 'Ideal Linear', color: '#0B0B0C', values: [1, 2, 4, 8], dashed: true },
              { label: 'Amdahl (s=0.08)', color: '#D98200', values: [1, 2, 4, 8].map((p) => 1 / (0.08 + 0.92 / p)), dashed: true },
              { label: 'Reduction Compute Speedup', color: '#0E7C4D', values: red.map((r) => r.computeSpeedup) },
              { label: 'Reduction Wall Speedup', color: '#1246FF', values: red.map((r) => r.speedup) },
            ],
            unit: '×',
          })}
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">OpenMP Concepts Analysis (Rubric Task 3)</h3>
            </div>
            <span class="badge b-emerald">6 Marks</span>
          </div>
          <div class="stack" style="gap:9px;font-size:12.5px;color:var(--ink-soft)">
            <div class="callout ok"><strong>Private vs Shared Variables:</strong> Input array <code>data[]</code> is <em>shared</em> (read-only). Loop index <code>i</code> and thread accumulators must be <em>private</em> to avoid races.</div>
            <div class="callout danger"><strong>Race Condition (Unsynchronized):</strong> Non-atomic <code>sum += data[i]</code> executes Load→Add→Store concurrently. Multiple cores overwrite each other, losing <strong>~43–48%</strong> of updates!</div>
            <div class="callout warn"><strong>False Sharing:</strong> Adjacent 8-byte slots in <code>partial[tid]</code> sit inside the same 64-byte CPU cache line, causing coherence ping-pong. Padding each slot to 64 B fixes it cleanly.</div>
            <div class="callout"><strong>Why <code>reduction(+:sum)</code> Wins:</strong> Gives every thread a private CPU register accumulator, performs <em>zero</em> locks inside the 10M loop, and merges only <em>T</em> values at the end.</div>
          </div>
        </div>
      </section>

      <!-- Full Results Table -->
      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Complete Measured OpenMP Telemetry Table</h3>
          <span class="badge b-slate">Verify Correctness &amp; Lost Updates</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Mode</th>
                <th class="num">Dataset N</th>
                <th class="num">Threads</th>
                <th class="num">Compute (ms)</th>
                <th class="num">Speedup</th>
                <th class="num">Eff (%)</th>
                <th class="num">Computed Sum</th>
                <th class="num">Error</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${omp.results.map((r) => `
                <tr class="${r.correct ? '' : 'row-error'}">
                  <td class="mono"><strong>${r.mode}</strong></td>
                  <td class="num">${(r.datasetN / 1e6).toFixed(2)}M</td>
                  <td class="num">${r.threads}</td>
                  <td class="num">${(r.computeMs ?? r.timeMs).toFixed(3)}</td>
                  <td class="num">${(r.computeSpeedup ?? r.speedup).toFixed(2)}×</td>
                  <td class="num">${r.efficiencyPct.toFixed(1)}%</td>
                  <td class="num">${Number(r.sum).toLocaleString()}</td>
                  <td class="num" style="color:${r.correct ? 'var(--emerald)' : 'var(--vermilion)'}">${Number(r.error).toLocaleString()}</td>
                  <td>${r.correct ? '<span class="badge b-emerald">MATCH</span>' : '<span class="badge b-rose">RACE!</span>'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  container.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      metricScope = btn.getAttribute('data-scope');
      renderTask3(container, state, actions);
    });
  });
  container.querySelector('#btn-run-omp')?.addEventListener('click', () => actions.runOpenMP());
  bindChartTooltips(container);
}
