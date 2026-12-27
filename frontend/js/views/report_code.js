let activeTab = 'report'; // 'report' | 'code'
let activeFile = 'openmp_sum.c';
let codeCache = {};
let fileList = [];
let reportMd = '';

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightCode(src) {
  let out = escapeHtml(src);
  // Comments
  out = out.replace(/(\/\*[\s\S]*?\*\/|\/\/[^\n]*)/g, '<span class="tok-cmt">$1</span>');
  // Preprocessor
  out = out.replace(/(^|\n)(#[^\n]*)/g, '$1<span class="tok-pp">$2</span>');
  // Strings
  out = out.replace(/(&quot;|")([^"\n]*?)(\1)/g, '<span class="tok-str">$1$2$3</span>');
  // Keywords
  out = out.replace(/\b(int|long|double|float|char|void|const|static|struct|enum|class|return|for|while|if|else|switch|case|break|continue|sizeof|typedef|auto|public|private|constexpr|namespace|std|import|export|function|let|async|await|new)\b/g, '<span class="tok-kw">$1</span>');
  // Types
  out = out.replace(/\b(int32_t|int64_t|uint8_t|uint32_t|size_t|MPI_Comm|MPI_Status|SharedArrayBuffer|BigInt64Array|Int32Array)\b/g, '<span class="tok-type">$1</span>');
  return out;
}

// Lightweight safe Markdown -> HTML converter for offline Technical Report
function mdToHtml(md) {
  const lines = md.split(/\r?\n/);
  let html = '';
  let inCode = false;
  let inTable = false;
  let inList = false;

  const inline = (t) => escapeHtml(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('```')) {
      if (inList) { html += '</ul>'; inList = false; }
      if (inTable) { html += '</tbody></table></div>'; inTable = false; }
      if (!inCode) { html += '<pre><code>'; inCode = true; }
      else { html += '</code></pre>'; inCode = false; }
      continue;
    }
    if (inCode) { html += escapeHtml(line) + '\n'; continue; }

    if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      if (inList) { html += '</ul>'; inList = false; }
      const cells = line.trim().slice(1, -1).split('|').map((c) => c.trim());
      if (cells.every((c) => /^[-:]+$/.test(c))) continue;
      if (!inTable) {
        html += '<div class="table-wrap"><table><thead><tr>' + cells.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
        inTable = true;
      } else {
        html += '<tr>' + cells.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>';
      }
      continue;
    } else if (inTable) {
      html += '</tbody></table></div>';
      inTable = false;
    }

    if (/^[-*] /.test(line)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(line.slice(2))}</li>`;
      continue;
    } else if (inList) {
      html += '</ul>';
      inList = false;
    }

    if (line.startsWith('# ')) html += `<h2 style="font-size:22px;margin-top:0;border-bottom:5px solid var(--ink);background:transparent;color:var(--ink);padding:0 0 10px">${inline(line.slice(2))}</h2>`;
    else if (line.startsWith('## ')) html += `<h2>${inline(line.slice(3))}</h2>`;
    else if (line.startsWith('### ')) html += `<h3>${inline(line.slice(4))}</h3>`;
    else if (line.startsWith('> ')) html += `<blockquote>${inline(line.slice(2))}</blockquote>`;
    else if (line.trim() === '---') html += '<hr style="border:none;border-top:1px solid var(--border);margin:20px 0"/>';
    else if (line.trim() === '') continue;
    else html += `<p>${inline(line)}</p>`;
  }

  if (inList) html += '</ul>';
  if (inTable) html += '</tbody></table></div>';
  if (inCode) html += '</code></pre>';
  return html;
}

async function ensureLoaded() {
  if (!reportMd) {
    const r = await fetch('/api/report');
    if (r.ok) reportMd = (await r.json()).content || '';
  }
  if (!fileList.length) {
    const f = await fetch('/api/code');
    if (f.ok) fileList = (await f.json()).files || [];
  }
  if (!codeCache[activeFile] && activeFile) {
    const c = await fetch(`/api/code/${encodeURIComponent(activeFile)}`);
    if (c.ok) codeCache[activeFile] = (await c.json()).content || '';
  }
}

export async function renderReportAndCode(container, state, actions) {
  await ensureLoaded();

  container.innerHTML = `
    <div class="stack">
      <div class="between no-print">
        <div class="tab-group">
          <button class="tab-btn ${activeTab === 'report' ? 'active' : ''}" data-rtab="report">Technical Report (Printable PDF)</button>
          <button class="tab-btn ${activeTab === 'code' ? 'active' : ''}" data-rtab="code">C / C++ &amp; Runtime Source Code</button>
        </div>
        <div class="row">
          <a class="btn btn-sm" href="/api/report?download=1" download="PDC_DSM_CCP_Technical_Report.md">⬇ Download .md</a>
          <button class="btn btn-primary btn-sm" id="btn-print-report">🖨 Print / Save as PDF</button>
        </div>
      </div>

      ${activeTab === 'report' ? `
        <article class="report-paper">
          ${reportMd ? mdToHtml(reportMd) : '<p>Report file not found.</p>'}
        </article>
      ` : `
        <section class="grid" style="grid-template-columns:230px minmax(0,1fr)">
          <div class="card" style="padding:12px">
            <div style="font-family:var(--font-mono);font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);margin-bottom:8px;padding:0 4px">Source Files</div>
            <div class="file-list">
              ${fileList.map((f) => `<button class="file-item ${f === activeFile ? 'active' : ''}" data-file="${f}">${f}</button>`).join('')}
            </div>
          </div>
          <div class="code-box">
            <div class="code-head">
              <span>${activeFile}</span>
              <button class="btn btn-sm" id="btn-copy-code">Copy Code</button>
            </div>
            <pre class="code-pre">${highlightCode(codeCache[activeFile] || '// Loading...')}</pre>
          </div>
        </section>
      `}
    </div>
  `;

  container.querySelectorAll('[data-rtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-rtab');
      renderReportAndCode(container, state, actions);
    });
  });

  container.querySelectorAll('[data-file]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      activeFile = btn.getAttribute('data-file');
      await ensureLoaded();
      renderReportAndCode(container, state, actions);
    });
  });

  container.querySelector('#btn-print-report')?.addEventListener('click', () => {
    activeTab = 'report';
    renderReportAndCode(container, state, actions).then(() => window.print());
  });

  container.querySelector('#btn-copy-code')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(codeCache[activeFile] || '');
      actions.toast(`Copied ${activeFile} to clipboard`, 'ok');
    } catch {
      actions.toast('Clipboard copy blocked by browser', 'err');
    }
  });
}
