// Task 1: Interactive 4-Node Distributed Shared Memory (DSM) Architecture Explorer
// Models 4 nodes, 8 GB local RAM each (32 GB logically shared virtual space), MSI directory coherence.

const INITIAL_DSM = () => ({
  pages: [
    { id: 0, label: 'Page 0 · X=100', home: 0, owner: 0, globalState: 'S', value: 100, version: 1, sharers: [true, false, false, false] },
    { id: 1, label: 'Page 1 · Chunk A', home: 1, owner: 1, globalState: 'S', value: 2048, version: 1, sharers: [false, true, false, false] },
    { id: 2, label: 'Page 2 · Chunk B', home: 2, owner: 2, globalState: 'S', value: 4096, version: 1, sharers: [false, false, true, false] },
    { id: 3, label: 'Page 3 · Stats', home: 3, owner: 3, globalState: 'S', value: 8192, version: 1, sharers: [false, false, false, true] },
  ],
  cache: [
    [{ state: 'S', val: 100 }, { state: 'I', val: null }, { state: 'I', val: null }, { state: 'I', val: null }],
    [{ state: 'I', val: null }, { state: 'S', val: 2048 }, { state: 'I', val: null }, { state: 'I', val: null }],
    [{ state: 'I', val: null }, { state: 'I', val: null }, { state: 'S', val: 4096 }, { state: 'I', val: null }],
    [{ state: 'I', val: null }, { state: 'I', val: null }, { state: 'I', val: null }, { state: 'S', val: 8192 }],
  ],
  stats: { hits: 0, faults: 0, invalidations: 0, latencyUs: 0 },
  lastPacket: null, // { from, to, type, pageId }
  logs: [
    { kind: 'info', text: 'Cluster initialized: 4 nodes × 8 GB physical RAM = 32 GB global virtual address space (MSI Directory).' },
    { kind: 'info', text: 'Home pages placed locally (Page p → Node p). Try reading or writing any page from any node!' },
  ],
  remoteLatencyUs: 12,
  invalidLatencyUs: 8.5,
  localLatencyUs: 0.08,
});

let sim = INITIAL_DSM();

function stateBadge(s) {
  if (s === 'M') return '<span class="badge b-amber">M · Modified</span>';
  if (s === 'S') return '<span class="badge b-emerald">S · Shared</span>';
  return '<span class="badge b-rose">I · Invalid</span>';
}

function doRead(nodeIdx, pageIdx) {
  const entry = sim.cache[nodeIdx][pageIdx];
  const pg = sim.pages[pageIdx];
  if (entry.state !== 'I') {
    sim.stats.hits++;
    sim.stats.latencyUs += sim.localLatencyUs;
    sim.lastPacket = null;
    sim.logs.unshift({
      kind: 'hit',
      text: `READ Node ${nodeIdx} → Page ${pageIdx}: LOCAL HIT (${entry.state}, val=${entry.val}, +${sim.localLatencyUs} µs)`,
    });
  } else {
    sim.stats.faults++;
    sim.stats.latencyUs += sim.remoteLatencyUs;
    const owner = pg.owner;
    if (pg.globalState === 'M') {
      sim.cache[owner][pageIdx].state = 'S';
      pg.globalState = 'S';
    }
    pg.sharers[nodeIdx] = true;
    sim.cache[nodeIdx][pageIdx] = { state: 'S', val: pg.value };
    sim.lastPacket = { from: owner, to: nodeIdx, type: 'FETCH', pageId: pageIdx };
    sim.logs.unshift({
      kind: 'fault',
      text: `READ Node ${nodeIdx} → Page ${pageIdx}: REMOTE PAGE FAULT! Fetched from Node ${owner} (val=${pg.value}, +${sim.remoteLatencyUs} µs)`,
    });
  }
  sim.logs = sim.logs.slice(0, 14);
}

function doWrite(nodeIdx, pageIdx) {
  const pg = sim.pages[pageIdx];
  const newVal = pg.value + (nodeIdx === 0 ? 50 : nodeIdx === 1 ? -20 : 10 * (nodeIdx + 1));
  const invalidated = [];
  for (let n = 0; n < 4; n++) {
    if (n !== nodeIdx && sim.cache[n][pageIdx].state !== 'I') {
      sim.cache[n][pageIdx] = { state: 'I', val: null };
      pg.sharers[n] = false;
      invalidated.push(`N${n}`);
    }
  }
  const hadInv = invalidated.length > 0;
  if (hadInv) {
    sim.stats.invalidations += invalidated.length;
    sim.stats.latencyUs += sim.invalidLatencyUs;
    sim.lastPacket = { from: nodeIdx, to: -1, type: 'INV', pageId: pageIdx };
  } else {
    sim.lastPacket = null;
  }
  sim.stats.latencyUs += sim.localLatencyUs;
  pg.owner = nodeIdx;
  pg.globalState = 'M';
  pg.sharers[nodeIdx] = true;
  pg.value = newVal;
  pg.version++;
  sim.cache[nodeIdx][pageIdx] = { state: 'M', val: newVal };
  sim.logs.unshift({
    kind: hadInv ? 'inv' : 'hit',
    text: `WRITE Node ${nodeIdx} → Page ${pageIdx} = ${newVal} (v${pg.version})${hadInv ? ` · Invalidated [${invalidated.join(', ')}] (+${(sim.invalidLatencyUs + sim.localLatencyUs).toFixed(2)} µs)` : ` · Already exclusive (+${sim.localLatencyUs} µs)`}`,
  });
  sim.logs = sim.logs.slice(0, 14);
}

function renderArchitectureSvg() {
  const coords = [
    { x: 30, y: 30, name: 'NODE 0', role: 'Home: Page 0 (X=100)', color: '#1246FF', text: '#FFFFFF' },
    { x: 430, y: 30, name: 'NODE 1', role: 'Home: Page 1 (Chunk A)', color: '#0E7C4D', text: '#FFFFFF' },
    { x: 30, y: 244, name: 'NODE 2', role: 'Home: Page 2 (Chunk B)', color: '#5B2EFF', text: '#FFFFFF' },
    { x: 430, y: 244, name: 'NODE 3', role: 'Home: Page 3 (Stats)', color: '#F2C900', text: '#0B0B0C' },
  ];

  const centers = [
    [170, 98], [570, 98], [170, 312], [570, 312],
  ];
  const netCenter = [370, 205];

  const links = centers.map(([cx, cy], idx) => {
    const active = sim.lastPacket && (sim.lastPacket.from === idx || sim.lastPacket.to === idx || sim.lastPacket.type === 'INV');
    const stroke = sim.lastPacket?.type === 'INV' && active ? '#E63B2E' : active ? '#1246FF' : '#0B0B0C';
    return `<line x1="${cx}" y1="${cy}" x2="${netCenter[0]}" y2="${netCenter[1]}" stroke="${stroke}" stroke-width="${active ? 4 : 2}" stroke-dasharray="${active ? '7 4' : ''}">
      ${active ? '<animate attributeName="stroke-dashoffset" from="22" to="0" dur="0.65s" repeatCount="indefinite"/>' : ''}
    </line>`;
  }).join('');

  const nodeBoxes = coords.map((n, ni) => {
    const cells = sim.cache[ni].map((c, pi) => {
      const col = c.state === 'M' ? '#0B0B0C' : c.state === 'S' ? '#0B0B0C' : '#0B0B0C';
      const bg = c.state === 'M' ? '#F2C900' : c.state === 'S' ? '#E1F5EB' : '#FFE6E3';
      const tagColor = c.state === 'M' ? '#0B0B0C' : c.state === 'S' ? '#0E7C4D' : '#E63B2E';
      return `
        <g transform="translate(${n.x + 14 + pi * 63}, ${n.y + 76})">
          <rect width="58" height="44" fill="${bg}" stroke="${col}" stroke-width="1.8"/>
          <text x="29" y="16" text-anchor="middle" fill="${tagColor}" font-size="9.5" font-weight="800" font-family="Consolas, monospace">P${pi} [${c.state}]</text>
          <text x="29" y="34" text-anchor="middle" fill="#0B0B0C" font-size="11" font-weight="800" font-family="Consolas, monospace">${c.val === null ? 'STALE' : c.val}</text>
        </g>`;
    }).join('');

    return `
      <g>
        <!-- Hard offset shadow -->
        <rect x="${n.x + 4}" y="${n.y + 4}" width="280" height="136" fill="#0B0B0C"/>
        <rect x="${n.x}" y="${n.y}" width="280" height="136" fill="#FFFFFF" stroke="#0B0B0C" stroke-width="2.2"/>
        <rect x="${n.x}" y="${n.y}" width="280" height="30" fill="${n.color}" stroke="#0B0B0C" stroke-width="2"/>
        <text x="${n.x + 12}" y="${n.y + 19}" fill="${n.text}" font-size="11.5" font-weight="900" font-family="Consolas, monospace">${n.name} · MULTICORE + 8 GB RAM</text>
        <text x="${n.x + 14}" y="${n.y + 49}" fill="#0B0B0C" font-size="10.5" font-weight="700">${n.role}</text>
        <text x="${n.x + 14}" y="${n.y + 66}" fill="#5A5A62" font-size="9.5" font-weight="700" font-family="Consolas, monospace">LOCAL PAGE CACHE (MSI):</text>
        ${cells}
      </g>`;
  }).join('');

  const netLabel = sim.lastPacket
    ? sim.lastPacket.type === 'INV'
      ? `INVALIDATE P${sim.lastPacket.pageId}`
      : `FETCH P${sim.lastPacket.pageId}: N${sim.lastPacket.from}→N${sim.lastPacket.to}`
    : '10GbE / RDMA BUS';

  const netBg = sim.lastPacket?.type === 'INV' ? '#E63B2E' : sim.lastPacket ? '#F2C900' : '#0B0B0C';
  const netFg = sim.lastPacket?.type === 'FETCH' ? '#0B0B0C' : '#FFFFFF';
  const netSub = sim.lastPacket?.type === 'FETCH' ? '#0B0B0C' : '#F2C900';

  return `
    <svg viewBox="0 0 740 408" width="100%" style="display:block">
      <!-- Virtual Shared Address Space Blueprint Frame -->
      <rect x="10" y="6" width="720" height="394" fill="none" stroke="#1246FF" stroke-dasharray="7 5" stroke-width="2"/>
      <rect x="155" y="0" width="430" height="20" fill="#1246FF"/>
      <text x="370" y="13.5" text-anchor="middle" fill="#FFFFFF" font-size="10" font-family="Consolas, monospace" font-weight="800">
        LOGICAL SHARED ADDRESS SPACE · 4 × 8 GB = 32 GB VIRTUAL DSM
      </text>
      ${links}
      ${nodeBoxes}
      <!-- Interconnect & Directory Switch -->
      <g transform="translate(268, 171)">
        <rect x="4" y="4" width="204" height="68" fill="#0B0B0C"/>
        <rect width="204" height="68" fill="${netBg}" stroke="#0B0B0C" stroke-width="2.2"/>
        <text x="102" y="23" text-anchor="middle" fill="${netSub}" font-size="10.5" font-weight="900" font-family="Consolas, monospace">INTERCONNECT + DIRECTORY</text>
        <text x="102" y="41" text-anchor="middle" fill="${netFg}" font-size="11" font-weight="800" font-family="Consolas, monospace">${netLabel}</text>
        <text x="102" y="56" text-anchor="middle" fill="${netFg}" opacity="0.85" font-size="9" font-family="Consolas, monospace">REMOTE: ${sim.remoteLatencyUs} µs · LOCAL: ${sim.localLatencyUs} µs</text>
      </g>
    </svg>`;
}

export function renderTask1(container) {
  const missRate = sim.stats.hits + sim.stats.faults > 0
    ? ((sim.stats.faults / (sim.stats.hits + sim.stats.faults)) * 100).toFixed(1)
    : '0.0';
  const amatUs = sim.localLatencyUs + (parseFloat(missRate) / 100) * sim.remoteLatencyUs;

  container.innerHTML = `
    <div class="stack">
      <section class="grid grid-4">
        <div class="kpi" style="--accent:#1246FF">
          <div class="kpi-label">Cluster Virtual Memory</div>
          <div class="kpi-value">32 GB</div>
          <div class="kpi-foot">4 Nodes × 8 GB local DRAM</div>
        </div>
        <div class="kpi" style="--accent:#0E7C4D">
          <div class="kpi-label">Local Hits / Page Faults</div>
          <div class="kpi-value">${sim.stats.hits} / ${sim.stats.faults}</div>
          <div class="kpi-foot">Fault Rate: <strong>${missRate}%</strong> · Invalidations: ${sim.stats.invalidations}</div>
        </div>
        <div class="kpi" style="--accent:#F2C900">
          <div class="kpi-label">Effective Latency (AMAT)</div>
          <div class="kpi-value">${amatUs.toFixed(2)} µs</div>
          <div class="kpi-foot">${(amatUs / sim.localLatencyUs).toFixed(1)}× slower than pure local DRAM</div>
        </div>
        <div class="kpi" style="--accent:#5B2EFF">
          <div class="kpi-label">Cumulative Latency</div>
          <div class="kpi-value">${sim.stats.latencyUs.toFixed(2)} µs</div>
          <div class="kpi-foot">Sum of all simulated accesses</div>
        </div>
      </section>

      <section class="grid grid-asymmetric">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Interactive 4-Node DSM Architecture &amp; MSI Coherence Simulator <span class="badge b-amber">Simulated</span></h3>
              <p class="card-desc">Issue remote Reads and Writes below to trigger page faults, ownership transfers, and write-invalidate broadcasts.</p>
            </div>
            <div class="row">
              <button class="btn btn-sm btn-amber" id="dsm-demo">Run Demo Trace</button>
              <button class="btn btn-sm" id="dsm-reset">Reset</button>
            </div>
          </div>
          <div class="dsm-svg-wrap">
            ${renderArchitectureSvg()}
          </div>
          <div class="row" style="margin-top:12px">
            <label class="control-field" style="flex:1">
              <span>Node</span>
              <select id="dsm-node">
                <option value="0">Node 0 (Home P0)</option>
                <option value="1">Node 1 (Home P1)</option>
                <option value="2">Node 2 (Home P2)</option>
                <option value="3">Node 3 (Home P3)</option>
              </select>
            </label>
            <label class="control-field" style="flex:1">
              <span>Virtual Page</span>
              <select id="dsm-page">
                <option value="0">Page 0 · X (shared var)</option>
                <option value="1">Page 1 · Chunk A</option>
                <option value="2">Page 2 · Chunk B</option>
                <option value="3">Page 3 · Stats</option>
              </select>
            </label>
            <button class="btn btn-emerald" id="dsm-read" style="margin-top:18px">Read Page</button>
            <button class="btn btn-rose" id="dsm-write" style="margin-top:18px">Write Page</button>
          </div>
        </div>

        <div class="stack">
          <div class="card">
            <div class="card-header">
              <div>
                <h3 class="card-title">Central Directory State</h3>
                <p class="card-desc">Tracks authoritative owner, version, and sharer bitmask per page</p>
              </div>
            </div>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Page</th><th>Owner</th><th>State</th><th>Sharers</th><th class="num">Val</th></tr></thead>
                <tbody>
                  ${sim.pages.map((p) => `
                    <tr>
                      <td class="mono">P${p.id} (v${p.version})</td>
                      <td class="mono">N${p.owner}</td>
                      <td>${stateBadge(p.globalState)}</td>
                      <td class="mono">${p.sharers.map((ok, i) => ok ? `N${i}` : '·').join(' ')}</td>
                      <td class="num">${p.value}</td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Coherence Protocol Event Log</h3>
            </div>
            <div class="event-log">
              ${sim.logs.map((l) => `<div class="log-line ${l.kind}">${l.text}</div>`).join('')}
            </div>
          </div>
        </div>
      </section>

      <!-- Remote Latency Impact Calculator -->
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Remote Memory Access Impact Model (AMAT Equation)</h3>
            <p class="card-desc">Even a tiny 2% remote page-fault rate explodes average memory latency by orders of magnitude.</p>
          </div>
          <span class="badge b-cyan">AMAT = t_local + p_fault × t_remote</span>
        </div>
        <div class="grid grid-3" style="align-items:center">
          <label class="control-field">
            <span>Remote Fault Latency: <strong id="lat-val">${sim.remoteLatencyUs} µs</strong> (LAN/10GbE/RDMA)</span>
            <input type="range" id="lat-slider" min="2" max="150" step="1" value="${sim.remoteLatencyUs}" />
          </label>
          <div class="formula">Local RAM: 80 ns (0.08 µs)<br/>1% remote @ ${sim.remoteLatencyUs} µs = ${(0.08 + 0.01 * sim.remoteLatencyUs).toFixed(3)} µs (<strong>${((0.08 + 0.01 * sim.remoteLatencyUs) / 0.08).toFixed(1)}×</strong> slower)</div>
          <div class="formula">5% remote @ ${sim.remoteLatencyUs} µs = ${(0.08 + 0.05 * sim.remoteLatencyUs).toFixed(3)} µs (<strong>${((0.08 + 0.05 * sim.remoteLatencyUs) / 0.08).toFixed(1)}×</strong> slower)</div>
        </div>
      </section>

      <!-- Comparison Matrix -->
      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Architecture Comparison: Shared Memory vs Distributed Memory vs DSM</h3>
          <span class="badge b-slate">Task 1 · 5 Marks</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Dimension</th><th>Shared Memory (SMP / OpenMP)</th><th>Distributed Memory (MPP / MPI)</th><th>Distributed Shared Memory (DSM)</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>Physical Memory</strong></td><td>Single shared DRAM pool</td><td>Private DRAM per node</td><td>Physically private, logically unified</td></tr>
              <tr><td><strong>Address Space</strong></td><td>Global hardware address space</td><td>Disjoint private address spaces</td><td>Software-virtualized global space</td></tr>
              <tr><td><strong>Communication</strong></td><td>Implicit load/store via coherent bus</td><td>Explicit <code>Send</code>/<code>Recv</code>/<code>Reduce</code></td><td>Implicit via page-fault / runtime messages</td></tr>
              <tr><td><strong>Synchronization</strong></td><td>Locks, barriers, atomics, reduction</td><td>Message ordering, barriers, tags</td><td>Distributed locks, directory, fences</td></tr>
              <tr><td><strong>Latency Profile</strong></td><td>~60–100 ns (DRAM); cache line ~10–40 ns</td><td>1–50 µs (RDMA/10GbE); explicit batching</td><td>Local ~80 ns; remote fault 10–150+ µs</td></tr>
              <tr><td><strong>False Sharing Risk</strong></td><td>Cache-line granularity (64 B)</td><td>None (no shared pages)</td><td><strong>Severe</strong> — page granularity (4 KB+)</td></tr>
              <tr><td><strong>Scalability</strong></td><td>Limited by memory bus/NUMA (1–2 nodes)</td><td><strong>Very high</strong> (thousands of nodes)</td><td>Moderate (4–16 nodes before thrashing)</td></tr>
              <tr><td><strong>Programming Ease</strong></td><td>High (simple loops, pragmas)</td><td>Lower (manual partitioning/comms)</td><td>High abstraction, tricky perf tuning</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Task 1 Analytical Answers -->
      <section class="grid grid-2">
        <div class="card">
          <h3 class="card-title">How DSM Provides a Unified Space &amp; Consistency Challenges</h3>
          <ul style="margin:8px 0 0;padding-left:18px;color:var(--ink-soft);font-size:12.5px;display:flex;flex-direction:column;gap:6px">
            <li><strong>Virtual-to-Physical Translation:</strong> All 4 nodes map a common 32 GB virtual range in their OS page tables. Missing pages are marked <em>Not Present</em>.</li>
            <li><strong>Page-Fault Trap Handler:</strong> Accessing a remote page triggers a trap; the DSM runtime asks the <em>Directory</em> for the owner, fetches the 4 KB page over the network, maps it locally, and retries the instruction.</li>
            <li><strong>Consistency Challenge:</strong> Multiple nodes caching writable copies cause stale reads, write-write conflicts, lost updates, and <em>false sharing</em> (two unrelated variables sharing one 4 KB page ping-pong across nodes!).</li>
            <li><strong>Coherence Cost:</strong> Write-invalidate broadcasts scale poorly as sharer count grows, while write-update wastes bandwidth on unaccessed bytes.</li>
          </ul>
        </div>
        <div class="card">
          <h3 class="card-title">When DSM Is More Suitable Than Conventional MPI</h3>
          <ul style="margin:8px 0 0;padding-left:18px;color:var(--ink-soft);font-size:12.5px;display:flex;flex-direction:column;gap:6px">
            <li><strong>Irregular / Pointer-Rich Workloads:</strong> Graph traversals, sparse solvers, or dynamic trees where manual message partitioning in MPI is error-prone.</li>
            <li><strong>Read-Mostly Shared Data:</strong> Lookup tables, model weights, or reference indices where pages replicate once and hit local RAM afterward.</li>
            <li><strong>Rapid Prototyping / Legacy Ports:</strong> Moving single-node OpenMP/shared-memory code onto a small 2–8 node cluster without full algorithmic rewrites.</li>
            <li><strong>Low-Latency RDMA Interconnects:</strong> When hardware (e.g. InfiniBand, RoCE) keeps remote page-fault overhead under ~5–15 µs.</li>
          </ul>
        </div>
      </section>
    </div>
  `;

  // Wire controls
  const reRender = () => renderTask1(container);
  container.querySelector('#dsm-read')?.addEventListener('click', () => {
    const n = Number(container.querySelector('#dsm-node').value);
    const p = Number(container.querySelector('#dsm-page').value);
    doRead(n, p);
    reRender();
  });
  container.querySelector('#dsm-write')?.addEventListener('click', () => {
    const n = Number(container.querySelector('#dsm-node').value);
    const p = Number(container.querySelector('#dsm-page').value);
    doWrite(n, p);
    reRender();
  });
  container.querySelector('#dsm-reset')?.addEventListener('click', () => {
    sim = INITIAL_DSM();
    reRender();
  });
  container.querySelector('#dsm-demo')?.addEventListener('click', () => {
    sim = INITIAL_DSM();
    doRead(0, 0);
    doRead(1, 0);
    doWrite(0, 0);
    doRead(1, 0);
    doWrite(1, 0);
    doRead(2, 0);
    reRender();
  });
  container.querySelector('#lat-slider')?.addEventListener('input', (e) => {
    sim.remoteLatencyUs = Number(e.target.value);
    reRender();
  });
}
