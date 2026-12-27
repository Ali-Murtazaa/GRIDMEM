import { renderHorizontalDistChart } from '../charts.js';

// Exhaustive interleavings of A:[R,W] (X=X+50) and B:[R,W] (X=X-20), initial X=100
const INTERLEAVINGS = [
  { id: 'serial-ab', label: 'A then B (Serial)', ops: ['A:R', 'A:W', 'B:R', 'B:W'], assumption: 'Atomic Read & Write; A completes before B starts', note: 'Intended serial schedule' },
  { id: 'serial-ba', label: 'B then A (Serial)', ops: ['B:R', 'B:W', 'A:R', 'A:W'], assumption: 'Atomic Read & Write; B completes before A starts', note: 'Intended serial schedule' },
  { id: 'race-a-last', label: 'Race: A Overwrites B', ops: ['A:R', 'B:R', 'B:W', 'A:W'], assumption: 'No lock; both read stale X=100; A writes last', note: 'LOST UPDATE (-20 vanished!)' },
  { id: 'race-b-last', label: 'Race: B Overwrites A', ops: ['A:R', 'B:R', 'A:W', 'B:W'], assumption: 'No lock; both read stale X=100; B writes last', note: 'LOST UPDATE (+50 vanished!)' },
  { id: 'race-ba-a', label: 'Race: B Reads Stale', ops: ['B:R', 'A:R', 'A:W', 'B:W'], assumption: 'No lock; B read before A wrote', note: 'LOST UPDATE (+50 vanished!)' },
  { id: 'race-ba-b', label: 'Race: A Reads Stale', ops: ['B:R', 'A:R', 'B:W', 'A:W'], assumption: 'No lock; A read before B wrote', note: 'LOST UPDATE (-20 vanished!)' },
];

let selectedInterleaving = 'race-a-last';
let selectedModel = 'strict';
let selectedRaceMode = 'unsynchronized';

function simulateSchedule(ops) {
  let X = 100, regA = null, regB = null;
  const trace = [];
  for (const op of ops) {
    if (op === 'A:R') { regA = X; trace.push({ op, detail: `A reads X=${X} → regA=${regA}`, X }); }
    if (op === 'A:W') { X = regA + 50; trace.push({ op, detail: `A computes ${regA}+50 → writes X=${X}`, X }); }
    if (op === 'B:R') { regB = X; trace.push({ op, detail: `B reads X=${X} → regB=${regB}`, X }); }
    if (op === 'B:W') { X = regB - 20; trace.push({ op, detail: `B computes ${regB}-20 → writes X=${X}`, X }); }
  }
  return { finalX: X, trace };
}

const MODELS = {
  strict: {
    name: 'Strict Consistency',
    badge: 'b-rose',
    tagline: 'Strongest · Theoretical Ideal',
    summary: 'Any read returns the value written by the most recent write in absolute global wall-clock time.',
    visibility: 'Immediate & global across all nodes instantaneously.',
    dsmReality: 'Physically impossible in distributed systems due to network propagation delay (speed of light) and clock skew.',
    effectOnX: 'Would guarantee deterministic order if timestamps were absolute, but still requires mutual exclusion to prevent read-modify-write races.',
  },
  sequential: {
    name: 'Sequential Consistency (Lamport)',
    badge: 'b-cyan',
    tagline: 'Strong · Globally Ordered',
    summary: 'All nodes observe the same total sequential interleaving of operations, and each node’s own operations stay in program order.',
    visibility: 'Consistent order across every node, without requiring exact real-time clock sync.',
    dsmReality: 'Implementable with total-order broadcast or centralized directory serialization, but costly (high latency per write).',
    effectOnX: 'Guarantees Node A and Node B agree on which write happened last, preventing divergence — yet X can STILL be 80, 130, or 150 unless RMW is locked!',
  },
  release: {
    name: 'Release Consistency (RC)',
    badge: 'b-emerald',
    tagline: 'Relaxed · High Performance',
    summary: 'Separates ordinary memory accesses from synchronization operations (acquire / release). Writes only become visible to others at release boundaries.',
    visibility: 'Buffered/delayed locally until the writing node executes release(), and observed by peers after acquire().',
    dsmReality: 'The practical gold standard for Software DSM (e.g., TreadMarks / Munin) because it batches multiple updates into a single network diff message!',
    effectOnX: 'Wrapping A’s RMW in acquire(lock) … release(lock) and B’s similarly guarantees X = 130 deterministically while minimizing network traffic.',
  },
};

export function renderTask2(container, state, actions) {
  const sched = INTERLEAVINGS.find((i) => i.id === selectedInterleaving) || INTERLEAVINGS[0];
  const simRes = simulateSchedule(sched.ops);
  const model = MODELS[selectedModel];
  const raceData = state.data?.raceLab?.[selectedRaceMode];

  const distItems = raceData
    ? ['130', '150', '80']
        .filter((k) => (raceData.counts?.[k] || 0) > 0 || k === '130')
        .map((k) => ({
          label: `X = ${k}`,
          sub: k === '130' ? '(Correct: +50 and -20)' : k === '150' ? '(Lost B: -20 overwritten)' : '(Lost A: +50 overwritten)',
          value: raceData.counts?.[k] || 0,
          pct: (((raceData.counts?.[k] || 0) / raceData.trials) * 100).toFixed(1),
          color: k === '130' ? '#0E7C4D' : k === '150' ? '#F2C900' : '#E63B2E',
        }))
    : [];

  container.innerHTML = `
    <div class="stack">
      <!-- Header KPIs -->
      <section class="grid grid-4">
        <div class="kpi" style="--accent:#1246FF">
          <div class="kpi-label">Initial Shared State</div>
          <div class="kpi-value">X = 100</div>
          <div class="kpi-foot">Node A: +50 · Node B: −20</div>
        </div>
        <div class="kpi" style="--accent:#0E7C4D">
          <div class="kpi-label">Expected Final Value</div>
          <div class="kpi-value">130</div>
          <div class="kpi-foot">When updates are serialized (100+50−20)</div>
        </div>
        <div class="kpi" style="--accent:#E63B2E">
          <div class="kpi-label">Possible Race Outcomes</div>
          <div class="kpi-value">{80, 130, 150}</div>
          <div class="kpi-foot">6 valid atomic-R/W interleavings</div>
        </div>
        <div class="kpi" style="--accent:#F2C900">
          <div class="kpi-label">Step 4 Stale Reads</div>
          <div class="kpi-value">Possible</div>
          <div class="kpi-foot">Under relaxed/weak consistency without fence</div>
        </div>
      </section>

      <!-- Interactive Interleaving Explorer -->
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Interactive Execution Order Explorer (Task 2 Problem Scenario)</h3>
            <p class="card-desc">Choose any valid interleaving of Node A (<code>Read X; X=X+50; Write X</code>) and Node B (<code>Read X; X=X-20; Write X</code>).</p>
          </div>
          <span class="badge ${simRes.finalX === 130 ? 'b-emerald' : 'b-rose'}">Final X = ${simRes.finalX} ${simRes.finalX === 130 ? '✓ CORRECT' : '✗ LOST UPDATE'}</span>
        </div>

        <div class="row" style="margin-bottom:14px">
          ${INTERLEAVINGS.map((i) => `
            <button class="btn btn-sm ${i.id === selectedInterleaving ? 'active' : ''}" data-sched="${i.id}">${i.label}</button>
          `).join('')}
        </div>

        <div class="stack" style="gap:10px;background:var(--paper);padding:14px;border:2px solid var(--ink)">
          <div class="timeline-grid">
            <strong style="color:var(--cobalt);font-family:var(--font-mono);font-size:12px;font-weight:900">NODE A</strong>
            <div class="timeline-track">
              ${sched.ops.map((op, idx) => op.startsWith('A:')
                ? `<div class="timeline-slot filled-a"><div><strong>T${idx + 1}:</strong> ${op === 'A:R' ? 'READ X' : 'WRITE X+50'}</div><div style="color:var(--ink-muted);font-size:10.5px">${simRes.trace[idx].detail.split('→')[1]?.trim() || ''}</div></div>`
                : `<div class="timeline-slot" style="opacity:0.45">IDLE</div>`).join('')}
            </div>
          </div>
          <div class="timeline-grid">
            <strong style="color:var(--indigo);font-family:var(--font-mono);font-size:12px;font-weight:900">NODE B</strong>
            <div class="timeline-track">
              ${sched.ops.map((op, idx) => op.startsWith('B:')
                ? `<div class="timeline-slot filled-b"><div><strong>T${idx + 1}:</strong> ${op === 'B:R' ? 'READ X' : 'WRITE X-20'}</div><div style="color:var(--ink-muted);font-size:10.5px">${simRes.trace[idx].detail.split('→')[1]?.trim() || ''}</div></div>`
                : `<div class="timeline-slot" style="opacity:0.45">IDLE</div>`).join('')}
            </div>
          </div>
        </div>

        <div class="callout ${simRes.finalX === 130 ? 'ok' : 'danger'}" style="margin-top:12px">
          <strong>Assumption:</strong> ${sched.assumption}.
          <strong>Outcome:</strong> ${simRes.note} — after Step 3, global <code>X = ${simRes.finalX}</code>.
          At Step 4, both nodes read <code>${simRes.finalX}</code> under coherent memory, OR stale cached values (<code>100</code>, <code>150</code>, or <code>80</code>) if invalidation has not yet propagated!
        </div>
      </section>

      <!-- Live Backend Race Stress Test -->
      <section class="grid grid-asymmetric">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Live Concurrent Race-Condition Stress Test (Real OS Threads)</h3>
              <p class="card-desc">Actually runs Node A (+50) and Node B (−20) simultaneously on shared <code>X = 100</code> via <code>SharedArrayBuffer</code>.</p>
            </div>
            <div class="tab-group">
              ${['unsynchronized', 'atomic', 'mutex'].map((m) => `
                <button class="tab-btn ${selectedRaceMode === m ? 'active' : ''}" data-racemode="${m}">${m}</button>
              `).join('')}
            </div>
          </div>

          ${raceData ? `
            <div class="row" style="margin-bottom:14px">
              <span class="badge b-slate">${raceData.trials} trials</span>
              <span class="badge ${raceData.lostUpdateCount > 0 ? 'b-rose' : 'b-emerald'}">
                Correct: ${raceData.correctCount}/${raceData.trials} (${raceData.correctPct}%)
              </span>
              <span class="badge b-amber">Lost Updates: ${raceData.lostUpdateCount} (${raceData.lostUpdatePct}%)</span>
              <span class="badge b-cyan">${raceData.elapsedMs.toFixed(1)} ms</span>
              <button class="btn btn-primary btn-sm" id="btn-run-race" style="margin-left:auto">▶ Re-run Live Test</button>
            </div>
            ${renderHorizontalDistChart(distItems)}
            <div style="margin-top:14px">
              <div style="font-family:var(--font-mono);font-size:10.5px;font-weight:800;color:var(--ink-muted);margin-bottom:6px;text-transform:uppercase;letter-spacing:0.06em">First 32 Live Trial Outcomes:</div>
              <div class="trace-strip">
                ${raceData.sampleTrace.map((v) => `<span class="trace-chip trace-${v === 130 ? '130' : v === 150 ? '150' : '80'}">${v}</span>`).join('')}
              </div>
            </div>
          ` : `<p>Run the race test to inspect live hardware distributions.</p>`}
        </div>

        <!-- Consistency Model Comparator -->
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Memory Consistency Model Inspector</h3>
              <p class="card-desc">Compare visibility, ordering, and DSM feasibility</p>
            </div>
          </div>
          <div class="tab-group" style="margin-bottom:12px;width:100%;justify-content:space-between">
            ${Object.keys(MODELS).map((k) => `
              <button class="tab-btn ${selectedModel === k ? 'active' : ''}" data-model="${k}" style="flex:1">${MODELS[k].name.split(' ')[0]}</button>
            `).join('')}
          </div>
          <div class="stack" style="gap:10px">
            <div class="between">
              <strong style="font-size:14px;color:var(--ink);font-weight:900">${model.name}</strong>
              <span class="badge ${model.badge}">${model.tagline}</span>
            </div>
            <p style="margin:0;color:var(--ink-soft);font-size:12.5px">${model.summary}</p>
            <div class="callout" style="font-size:12px">
              <strong>Visibility:</strong> ${model.visibility}<br/>
              <strong>DSM Reality:</strong> ${model.dsmReality}<br/>
              <strong>Impact on X:</strong> ${model.effectOnX}
            </div>
          </div>
        </div>
      </section>

      <!-- Exhaustive Table & Proposed Synchronization -->
      <section class="grid grid-2">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">All 6 Possible Interleavings (Atomic Read/Write, No Lock)</h3>
            <span class="badge b-amber">Explicit Assumptions</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Schedule</th><th class="num">Final X</th><th>Correct?</th><th>What Happened</th></tr></thead>
              <tbody>
                ${INTERLEAVINGS.map((i) => {
                  const r = simulateSchedule(i.ops);
                  return `<tr class="${r.finalX === 130 ? '' : 'row-error'}">
                    <td class="mono">${i.ops.join(' → ')}</td>
                    <td class="num"><strong>${r.finalX}</strong></td>
                    <td>${r.finalX === 130 ? '<span class="badge b-emerald">Yes</span>' : '<span class="badge b-rose">Race</span>'}</td>
                    <td>${i.note}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Proposed Synchronization Protocol &amp; Scalability Impact</h3>
            <span class="badge b-emerald">Recommended</span>
          </div>
          <div class="formula" style="margin-bottom:10px">
            acquire(dist_lock_X)   // RPC to home node / token holder<br/>
            &nbsp;&nbsp;local = read(X)      // guaranteed latest version<br/>
            &nbsp;&nbsp;write(X, local + Δ)  // buffered locally under RC<br/>
            release(dist_lock_X)   // flush diff &amp; pass lock ownership
          </div>
          <ul style="margin:0;padding-left:18px;color:var(--ink-soft);font-size:12.5px;display:flex;flex-direction:column;gap:6px">
            <li><strong>Primary Fix:</strong> Distributed Token/Home-Node <strong>Reader–Writer Lock</strong> paired with <strong>Release Consistency</strong>. Multiple readers run concurrently; writers serialize cleanly.</li>
            <li><strong>Single-Variable Fast Path:</strong> Remote atomic RPC (<code>FETCH_AND_ADD(X, +50)</code>) reduces 2 round-trips to 1!</li>
            <li><strong>Overhead vs Scalability:</strong> Each lock acquire/release incurs ~1–2 network RTTs. Under high write contention, nodes queue serially (Amdahl’s Law caps speedup at <code>1 / s</code>), turning parallel execution slower than a single node.</li>
            <li><strong>Mitigation:</strong> Coarsen critical sections, privatize accumulators (reductions), or shard hot variables across separate 4 KB pages.</li>
          </ul>
        </div>
      </section>
    </div>
  `;

  container.querySelectorAll('[data-sched]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedInterleaving = btn.getAttribute('data-sched');
      renderTask2(container, state, actions);
    });
  });
  container.querySelectorAll('[data-model]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedModel = btn.getAttribute('data-model');
      renderTask2(container, state, actions);
    });
  });
  container.querySelectorAll('[data-racemode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedRaceMode = btn.getAttribute('data-racemode');
      renderTask2(container, state, actions);
    });
  });
  container.querySelector('#btn-run-race')?.addEventListener('click', () => {
    actions.runRace(selectedRaceMode);
  });
}
