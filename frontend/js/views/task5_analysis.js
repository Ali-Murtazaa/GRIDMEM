import { renderRadarChart, renderLineChart, bindChartTooltips } from '../charts.js';

const SCENARIOS = [
  {
    id: 1,
    short: 'Frequent shared variable updates',
    requirement: 'Multiple threads access frequently updated shared variables.',
    winner: 'OpenMP',
    winnerBadge: 'b-emerald',
    challenges: 'Severe data races (lost updates), cache-line bouncing / false sharing, mutex serialization overhead.',
    overhead: 'Intra-node cache coherence takes ~10–40 ns; cross-node DSM invalidations or MPI messages cost 10–150+ µs (1,000× slower!).',
    consistency: 'Hardware MESI cache coherence + thread-local reduction (+ atomics only when strictly needed).',
    scores: { OpenMP: 96, MPI: 35, DSM: 22 },
    justification: 'Single-node shared memory wins decisively. In our Task 3 benchmark, OpenMP-proxy reduction completed 10M ints in ~6–7 ms with zero locks, while coarse mutex critical sections degraded 6× slower than sequential. DSM page thrashing would be catastrophic here.',
  },
  {
    id: 2,
    short: 'Large dataset divided on independent nodes',
    requirement: 'A large dataset is divided among independent computing nodes.',
    winner: 'MPI',
    winnerBadge: 'b-violet',
    challenges: 'Data partitioning, load balancing across straggler nodes, minimizing scatter/gather volume, memory capacity.',
    overhead: 'Bulk one-time distribution (or local storage pre-load) + tiny log2(P) reduction message. Zero per-element network stalls.',
    consistency: 'Minimal — independent private address spaces require consistency only at final MPI_Reduce barrier.',
    scores: { OpenMP: 30, MPI: 97, DSM: 62 },
    justification: 'Embarrassingly parallel partitioned workloads are MPI’s exact sweet spot. Once data resides locally on each node, MPI achieves linear compute scaling without page-fault traps or coherence traffic. OpenMP is physically capped to one node’s RAM.',
  },
  {
    id: 3,
    short: 'Multi-node frequent shared modification',
    requirement: 'Multiple nodes frequently access and modify logically shared data.',
    winner: 'DSM (with RC) / Hybrid',
    winnerBadge: 'b-cyan',
    challenges: 'Write-write conflicts, stale replicas, false sharing on 4 KB pages, distributed lock contention, visibility ordering.',
    overhead: 'High coherence overhead for naive Sequential Consistency; Release Consistency batches diffs between acquire/release fences.',
    consistency: 'Release Consistency + distributed reader–writer locks (or explicit MPI RMA / sharded key-value store if writes are hot).',
    scores: { OpenMP: 18, MPI: 68, DSM: 79 },
    justification: 'When programmability and dynamic/irregular shared access patterns dominate across 4–8 nodes, DSM with Release Consistency provides a cleaner model than complex manual MPI state sync. However, for ultra-hot write counters, redesigning around MPI explicit aggregation or partitioned ownership avoids page ping-pong.',
  },
  {
    id: 4,
    short: 'High communication latency',
    requirement: 'Communication latency between computing nodes is high.',
    winner: 'MPI (Coarse-Grained)',
    winnerBadge: 'b-violet',
    challenges: 'Network RTT dominates execution time; fine-grained synchronization stalls CPUs waiting on remote replies.',
    overhead: 'DSM suffers massive stalls on every remote page fault; MPI lets you overlap non-blocking MPI_Isend/Irecv with local compute and batch messages.',
    consistency: 'Relaxed synchronization with rare barriers; maximize local computation per communicated byte.',
    scores: { OpenMP: 45, MPI: 92, DSM: 18 },
    justification: 'Our Task 4 latency test (2 ms injected RTT) pushed MPI comm overhead above 93–94% for small kernels! Under high latency, DSM’s hidden per-fault RTTs collapse throughput completely, whereas MPI explicitly batches transfers and overlaps communication with compute.',
  },
  {
    id: 5,
    short: 'Scale from 4 to 32 computing nodes',
    requirement: 'The system must scale from 4 to 32 computing nodes.',
    winner: 'MPI (or Hybrid MPI+OpenMP)',
    winnerBadge: 'b-violet',
    challenges: 'Directory bottlenecks, O(N) invalidation broadcasts, straggler amplification, topology-aware collective scaling.',
    overhead: 'Pure OpenMP cannot span 32 nodes. DSM invalidations and lock queues saturate beyond ~8–16 nodes. MPI scales with O(log P) collectives.',
    consistency: 'Message-driven synchronization per MPI rank; intra-node threads use OpenMP shared memory.',
    scores: { OpenMP: 10, MPI: 96, DSM: 28 },
    justification: 'Hybrid MPI + OpenMP is the undisputed HPC production standard at 32+ nodes: MPI partitions work across 32 nodes with binomial-tree O(log2 32 = 5) collectives, while OpenMP exploits all multicore threads inside each node without network overhead.',
  },
];

let activeScenarioId = 1;
let simCfg = { nodes: 16, latencyMs: 2.0, writeContention: 25, datasetGB: 40 };

function predictPerf(cfg) {
  const { nodes, latencyMs, writeContention, datasetGB } = cfg;
  const computeBase = datasetGB * 80; // ms baseline
  const ompPenalty = nodes > 1 ? 1e9 : 0; // cannot span physical nodes directly

  // Analytical model reflecting real tradeoffs
  const ompMs = nodes === 1 ? computeBase * 0.25 : computeBase * (1 + (nodes - 1) * 0.9);
  const mpiMs =
    (computeBase / Math.pow(nodes, 0.9)) +
    Math.log2(nodes) * latencyMs * 1.4 +
    (datasetGB * 0.35 * (writeContention / 100));
  const dsmMs =
    (computeBase / Math.pow(nodes, 0.82)) +
    nodes * latencyMs * (1.2 + (writeContention / 15)) +
    Math.pow(nodes, 1.45) * (writeContention / 22) * 3;

  // Determine practical winner
  let winner = 'MPI / Hybrid';
  let color = '#5B2EFF';
  let reason = 'Scales across multi-node memory with O(log P) collectives and explicit batching.';
  if (nodes <= 2 && datasetGB <= 16) {
    winner = 'OpenMP';
    color = '#0E7C4D';
    reason = 'Fits in single-node DRAM; zero network latency and hardware cache coherence.';
  } else if (nodes <= 8 && latencyMs < 0.5 && writeContention < 20) {
    winner = 'DSM (Release Consistency)';
    color = '#1246FF';
    reason = 'Low-latency fabric + small cluster + read-mostly sharing suits DSM convenience.';
  }
  return { ompMs, mpiMs, dsmMs, winner, color, reason, ompInvalid: nodes > 2 && ompPenalty > 0 };
}

export function renderTask5(container) {
  const sc = SCENARIOS.find((s) => s.id === activeScenarioId) || SCENARIOS[0];
  const pred = predictPerf(simCfg);

  const nodeAxis = [4, 8, 12, 16, 24, 32];
  const mpiCurve = nodeAxis.map((n) => predictPerf({ ...simCfg, nodes: n }).mpiMs);
  const dsmCurve = nodeAxis.map((n) => predictPerf({ ...simCfg, nodes: n }).dsmMs);

  container.innerHTML = `
    <div class="stack">
      <!-- Scenario Selector -->
      <section class="scenario-tabs">
        ${SCENARIOS.map((s) => `
          <button class="scenario-tab ${s.id === activeScenarioId ? 'active' : ''}" data-sc="${s.id}">
            <div class="scenario-num">SCENARIO ${s.id}</div>
            <div class="scenario-short">${s.short}</div>
          </button>
        `).join('')}
      </section>

      <!-- Active Scenario Detail -->
      <section class="grid grid-asymmetric">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Scenario ${sc.id}: ${sc.requirement}</h3>
              <p class="card-desc">Technical comparison of OpenMP (A), MPI (B), and Distributed Shared Memory (C)</p>
            </div>
            <span class="badge ${sc.winnerBadge}">Recommended: ${sc.winner}</span>
          </div>
          <div class="stack" style="gap:10px;font-size:13px">
            <div class="callout danger"><strong>Major Computational Challenges:</strong> ${sc.challenges}</div>
            <div class="callout warn"><strong>Memory Access &amp; Comm Overhead:</strong> ${sc.overhead}</div>
            <div class="callout"><strong>Synchronization &amp; Consistency:</strong> ${sc.consistency}</div>
            <div class="callout ok"><strong>Evidence-Based Justification:</strong> ${sc.justification}</div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Suitability Radar (Scenario ${sc.id})</h3>
              <p class="card-desc">Weighted across all 5 evaluation dimensions</p>
            </div>
          </div>
          ${renderRadarChart({
            axes: ['OpenMP', 'MPI', 'DSM', 'Low Lat.', 'Scalability'],
            datasets: [
              { label: 'Scenario Fit Score', color: '#1246FF', values: [sc.scores.OpenMP, sc.scores.MPI, sc.scores.DSM, sc.id === 4 ? 95 : 70, sc.id === 5 ? 95 : 68] },
            ],
          })}
          <div class="grid grid-3" style="margin-top:8px;text-align:center">
            <div class="kpi" style="--accent:#0E7C4D;padding:10px">
              <div class="kpi-label">OpenMP</div>
              <div class="kpi-value" style="font-size:18px">${sc.scores.OpenMP}/100</div>
            </div>
            <div class="kpi" style="--accent:#5B2EFF;padding:10px">
              <div class="kpi-label">MPI</div>
              <div class="kpi-value" style="font-size:18px">${sc.scores.MPI}/100</div>
            </div>
            <div class="kpi" style="--accent:#1246FF;padding:10px">
              <div class="kpi-label">DSM</div>
              <div class="kpi-value" style="font-size:18px">${sc.scores.DSM}/100</div>
            </div>
          </div>
        </div>
      </section>

      <!-- Interactive Scaling & Latency Decision Engine -->
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Interactive Scaling &amp; Architecture Decision Simulator (4 → 32 Nodes)</h3>
            <p class="card-desc">Adjust workload parameters to see when DSM coherence overhead crosses over and loses to MPI.</p>
          </div>
          <span class="badge" style="background:${pred.color};color:#FFFFFF;border-color:#0B0B0C">
            Winner: ${pred.winner}
          </span>
        </div>

        <div class="grid grid-4" style="margin-bottom:14px">
          <label class="control-field">
            <span>Cluster Nodes: <strong id="sim-nodes-v">${simCfg.nodes}</strong></span>
            <input type="range" id="sim-nodes" min="1" max="32" step="1" value="${simCfg.nodes}" />
          </label>
          <label class="control-field">
            <span>Network Latency: <strong id="sim-lat-v">${simCfg.latencyMs} ms</strong></span>
            <input type="range" id="sim-lat" min="0.05" max="15" step="0.05" value="${simCfg.latencyMs}" />
          </label>
          <label class="control-field">
            <span>Shared Write Contention: <strong id="sim-wc-v">${simCfg.writeContention}%</strong></span>
            <input type="range" id="sim-wc" min="0" max="80" step="5" value="${simCfg.writeContention}" />
          </label>
          <label class="control-field">
            <span>Dataset Size: <strong id="sim-ds-v">${simCfg.datasetGB} GB</strong></span>
            <input type="range" id="sim-ds" min="1" max="200" step="1" value="${simCfg.datasetGB}" />
          </label>
        </div>

        <div class="grid grid-asymmetric">
          ${renderLineChart({
            labels: nodeAxis.map((n) => `${n}N`),
            series: [
              { label: 'MPI Predicted Cost', color: '#5B2EFF', values: mpiCurve },
              { label: 'DSM Predicted Cost', color: '#1246FF', values: dsmCurve },
            ],
            unit: ' ms',
          })}
          <div class="stack" style="justify-content:center">
            <div class="kpi" style="--accent:${pred.color}">
              <div class="kpi-label">Recommended Architecture</div>
              <div class="kpi-value" style="font-size:20px;color:${pred.color}">${pred.winner}</div>
              <div class="kpi-foot">${pred.reason}</div>
            </div>
            <div class="formula">
              Predicted MPI Cost : ${pred.mpiMs.toFixed(1)} ms<br/>
              Predicted DSM Cost : ${pred.dsmMs.toFixed(1)} ms<br/>
              ${simCfg.nodes > 1 ? `OpenMP Status      : Single-node only (requires hybrid MPI across ${simCfg.nodes} nodes)` : `OpenMP Local Cost  : ${pred.ompMs.toFixed(1)} ms`}
            </div>
          </div>
        </div>
      </section>

      <!-- Master Summary Matrix -->
      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Complete 5-Scenario Decision Matrix (Rubric Task 5 · 5 Marks)</h3>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>#</th><th>Requirement</th><th class="num">OpenMP</th><th class="num">MPI</th><th class="num">DSM</th><th>Recommended</th></tr>
            </thead>
            <tbody>
              ${SCENARIOS.map((s) => `
                <tr class="${s.id === activeScenarioId ? 'row-highlight' : ''}">
                  <td class="mono">${s.id}</td>
                  <td>${s.requirement}</td>
                  <td class="num">${s.scores.OpenMP}</td>
                  <td class="num">${s.scores.MPI}</td>
                  <td class="num">${s.scores.DSM}</td>
                  <td><span class="badge ${s.winnerBadge}">${s.winner}</span></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  container.querySelectorAll('[data-sc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeScenarioId = Number(btn.getAttribute('data-sc'));
      renderTask5(container);
    });
  });

  ['nodes', 'lat', 'wc', 'ds'].forEach((k) => {
    container.querySelector(`#sim-${k}`)?.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      if (k === 'nodes') simCfg.nodes = val;
      if (k === 'lat') simCfg.latencyMs = val;
      if (k === 'wc') simCfg.writeContention = val;
      if (k === 'ds') simCfg.datasetGB = val;
      renderTask5(container);
    });
  });

  bindChartTooltips(container);
}
