// ═══════════════════════════════════════════════════════════
// TAB-RUN — Clarified execution dashboard, live code trace,
//           3D preview sync, variables, logs & robot defaults
// ═══════════════════════════════════════════════════════════
import {
  programText, programFileName,
  isSimulationMode, globalSettings, setGlobalSettings,
  simExecState, simActiveLine, simVariables
} from './state.js';
import { RELAY, dashPause, dashStop, dashSpeed, setDot } from './network.js';
import { buildCode } from './tab-program.js';
import { highlightURScript } from './urscript-engine.js';
import { getBreakpoints, toggleBreakpoint } from './sim-executor.js';

const inputIds = {
  js: 'settings-js',
  ja: 'settings-ja',
  ls: 'settings-ls',
  la: 'settings-la',
  br: 'settings-br',
  tcpX: 'settings-tcp-x',
  tcpY: 'settings-tcp-y',
  tcpZ: 'settings-tcp-z',
  tcpRx: 'settings-tcp-rx',
  tcpRy: 'settings-tcp-ry',
  tcpRz: 'settings-tcp-rz',
  plW: 'settings-pl-w',
  plX: 'settings-pl-x',
  plY: 'settings-pl-y',
  plZ: 'settings-pl-z'
};

function initSettingsInputs() {
  for (const [stateKey, inputId] of Object.entries(inputIds)) {
    const el = document.getElementById(inputId);
    if (el) {
      el.value = globalSettings[stateKey];
      el.addEventListener('input', () => {
        setGlobalSettings({ [stateKey]: parseFloat(el.value) || 0 });
      });
    }
  }
}

export function renderRunCodeView() {
  const container = document.getElementById('run-code-view');
  const fileEl = document.getElementById('run-program-filename');
  if (fileEl) fileEl.textContent = programFileName;
  if (!container) return;

  const lines = (programText || '').split(/\r?\n/);
  const highlightedLines = highlightURScript(programText).split('\n');
  const bps = getBreakpoints();

  container.innerHTML = lines.map((_, idx) => {
    const ln = idx + 1;
    const isActive = simActiveLine === ln;
    const hasBp = bps.has(ln);
    return `<div class="run-code-line${isActive ? ' active' : ''}${hasBp ? ' has-bp' : ''}" data-line="${ln}">` +
      `<span class="run-ln" onclick="window._runToggleBp(${ln})" title="Toggle breakpoint on line ${ln}"><span class="bp-dot"></span>${ln}</span>` +
      `<span class="run-src">${highlightedLines[idx] || '&nbsp;'}</span>` +
      `</div>`;
  }).join('');

  if (simActiveLine) {
    const activeRow = container.querySelector(`.run-code-line[data-line="${simActiveLine}"]`);
    if (activeRow) activeRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function updateRunExecLine(lineNum) {
  const container = document.getElementById('run-code-view');
  if (!container) return;
  container.querySelectorAll('.run-code-line.active').forEach(el => el.classList.remove('active'));
  if (lineNum) {
    const row = container.querySelector(`.run-code-line[data-line="${lineNum}"]`);
    if (row) {
      row.classList.add('active');
      row.scrollIntoView({ block: 'nearest' });
    }
  }
}

function renderRunVariables(vars = simVariables) {
  const el = document.getElementById('live-variables');
  if (!el) return;
  const entries = Object.entries(vars || {});
  if (entries.length === 0) {
    el.innerHTML = `<div style="color:var(--tx3);font-size:11px;padding:8px 0;">Variables appear here while running in Simulation Mode.</div>`;
    return;
  }

  el.innerHTML = entries.map(([k, v]) => {
    let disp = '';
    if (v && v._isPose && Array.isArray(v.values)) {
      disp = `p[${v.values.map(n => Number(n).toFixed(3)).join(', ')}]`;
    } else if (Array.isArray(v)) {
      disp = `[${v.map(n => typeof n === 'number' ? n.toFixed(3) : n).join(', ')}]`;
    } else if (typeof v === 'number') {
      disp = Number.isInteger(v) ? String(v) : v.toFixed(4);
    } else {
      disp = String(v);
    }
    const safeK = k.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const safeD = disp.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return `<div class="var-row"><span class="var-name">${safeK}</span><span class="var-val">${safeD}</span></div>`;
  }).join('');
}

export function updateRunStatusBadge(state = simExecState) {
  const badge = document.getElementById('run-state-badge');
  if (!badge) return;
  const map = {
    idle:     { text: 'IDLE',     cls: 'status-pill' },
    running:  { text: 'RUNNING',  cls: 'status-pill ok' },
    paused:   { text: 'PAUSED',   cls: 'status-pill warn' },
    stopped:  { text: 'STOPPED',  cls: 'status-pill warn' },
    complete: { text: 'COMPLETE', cls: 'status-pill ok' },
    error:    { text: 'ERROR',    cls: 'status-pill err' },
  };
  const cfg = map[state] || map.idle;
  badge.textContent = cfg.text;
  badge.className = cfg.cls;
}

function updateRunTelemetryStrip(tcp, joints) {
  const tcpEl = document.getElementById('run-telem-tcp');
  const jntEl = document.getElementById('run-telem-jnt');
  if (tcpEl && tcp && tcp.length >= 6) {
    tcpEl.textContent = `X:${tcp[0].toFixed(3)}  Y:${tcp[1].toFixed(3)}  Z:${tcp[2].toFixed(3)}  R:[${tcp[3].toFixed(2)}, ${tcp[4].toFixed(2)}, ${tcp[5].toFixed(2)}]`;
  }
  if (jntEl && joints && joints.length >= 6) {
    const d = joints.map(r => (r * 180 / Math.PI).toFixed(1) + '°');
    jntEl.textContent = `J: ${d.join('  ')}`;
  }
}

export function initRunTab() {
  // Speed slider
  const slider = document.getElementById('dash-speed-slider');
  const label  = document.getElementById('speed-label');
  if (slider) {
    slider.addEventListener('input', () => {
      if (label) label.textContent = slider.value + '%';
      if (!isSimulationMode) dashSpeed(+slider.value);
    });
  }

  // Transport buttons
  document.getElementById('dash-play')?.addEventListener('click', playProgram);
  document.getElementById('dash-step')?.addEventListener('click', dashStepSim);
  document.getElementById('dash-pause')?.addEventListener('click', dashPauseOrSim);
  document.getElementById('dash-stop')?.addEventListener('click', dashStopOrSim);

  window._runToggleBp = (ln) => {
    const active = toggleBreakpoint(ln);
    const row = document.querySelector(`#run-code-view .run-code-line[data-line="${ln}"]`);
    if (row) row.classList.toggle('has-bp', active);
  };

  // Clear console
  document.getElementById('btn-clear-logs')?.addEventListener('click', () => {
    const el = document.getElementById('live-logs');
    if (el) el.innerHTML = `<span style="color:var(--tx3)">Log cleared.</span>`;
  });

  // Defaults drawer/modal toggle
  document.getElementById('btn-toggle-defaults')?.addEventListener('click', () => {
    const modal = document.getElementById('defaults-modal');
    if (modal) modal.style.display = modal.style.display === 'flex' ? 'none' : 'flex';
  });
  document.getElementById('btn-close-defaults')?.addEventListener('click', () => {
    const modal = document.getElementById('defaults-modal');
    if (modal) modal.style.display = 'none';
  });

  // Go to Program tab button
  document.getElementById('btn-run-edit-prog')?.addEventListener('click', () => {
    document.querySelector('.tab[data-target="tab-program"]')?.click();
  });

  initSettingsInputs();
  renderRunCodeView();
  renderRunVariables();
  updateRunStatusBadge('idle');

  // Event listeners for live updates
  window.addEventListener('program-changed', renderRunCodeView);
  window.addEventListener('telemetry-update', (e) => {
    if (e.detail) updateRunTelemetryStrip(e.detail.tcp, e.detail.joints);
  });
  window.addEventListener('sim-exec', (e) => {
    const d = e.detail || {};
    if (d.type === 'line') updateRunExecLine(d.line);
    if (d.type === 'vars') renderRunVariables(d.vars);
    if (d.type === 'state') {
      updateRunStatusBadge(d.state);
      syncSimTransportButtons(d.state);
    }
  });

  startLogPoller();
  startUiLogPoller();
}

function syncSimTransportButtons(state) {
  if (!isSimulationMode) return;
  const playBtn = document.getElementById('dash-play');
  const pauseBtn = document.getElementById('dash-pause');
  if (playBtn) {
    if (state === 'running') {
      playBtn.textContent = '▶ Running…';
      playBtn.disabled = true;
    } else if (state === 'paused') {
      playBtn.textContent = '▶ Resume';
      playBtn.disabled = false;
    } else {
      playBtn.textContent = '▶ Run';
      playBtn.disabled = false;
    }
  }
  if (pauseBtn) {
    pauseBtn.disabled = (state !== 'running');
  }
}

async function dashStepSim() {
  if (!isSimulationMode) return;
  const sliderEl = document.getElementById('dash-speed-slider');
  const speedMult = sliderEl ? parseFloat(sliderEl.value) / 100 : 1.0;
  const { stepSimExecution } = await import('./sim-executor.js');
  stepSimExecution(speedMult);
}

async function dashPauseOrSim() {
  if (isSimulationMode) {
    const { pauseSimExecution } = await import('./sim-executor.js');
    pauseSimExecution();
    logLine('Simulation paused');
  } else {
    dashPause();
    updateRunStatusBadge('paused');
  }
}

async function dashStopOrSim() {
  if (isSimulationMode) {
    const { stopSimExecution } = await import('./sim-executor.js');
    stopSimExecution();
    logLine('Simulation stopped');
  } else {
    dashStop();
    updateRunStatusBadge('stopped');
  }
}

async function playProgram() {
  const btn = document.getElementById('dash-play');
  const sliderEl = document.getElementById('dash-speed-slider');
  const speedMult = sliderEl ? parseFloat(sliderEl.value) / 100 : 1.0;

  if (isSimulationMode) {
    const { executeProgramSim, isSimExecutionRunning, isSimExecutionPaused } = await import('./sim-executor.js');
    if (isSimExecutionRunning() && isSimExecutionPaused()) {
      await executeProgramSim(speedMult);
      return;
    }
    if (btn) { btn.textContent = '▶ Running…'; btn.disabled = true; }
    try {
      await executeProgramSim(speedMult);
    } catch (err) {
      logLine(`Simulation error: ${err.message}`);
    } finally {
      const { simExecState } = await import('./state.js');
      syncSimTransportButtons(simExecState);
    }
    return;
  }

  // ── REAL MODE ──
  const ip = document.getElementById('robot-ip')?.value.trim();
  if (!ip) { alert('Enter the robot IP address first.'); return; }

  const logs = document.getElementById('live-logs');
  const isPaused = logs && logs._lastStatus && logs._lastStatus.toLowerCase().includes('paused');

  if (isPaused) {
    if (btn) { btn.textContent = '▶ Resuming…'; btn.disabled = true; }
    logLine('Resuming paused program…');
    try {
      const res = await fetch(RELAY, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dashboard_play', ip })
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      updateRunStatusBadge('running');
      logLine('Program resumed.');
    } catch (e) {
      logLine(`Error resuming: ${e.message}`);
    } finally {
      if (btn) { btn.textContent = '▶ Run'; btn.disabled = false; }
    }
    return;
  }

  if (btn) { btn.textContent = '▶ Sending…'; btn.disabled = true; }
  setDot('sending');
  logLine(`Compiling ${programFileName} and sending to ${ip}…`);

  try {
    const finalScript = buildCode(speedMult);
    const res = await fetch(RELAY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, code: finalScript })
    });
    const data = await res.json();
    if (data.ok) {
      setDot('ok');
      updateRunStatusBadge('running');
      logLine(`Program sent (${Math.round(speedMult * 100)}% speed).`);
    } else {
      throw new Error(data.error || 'Robot rejected the script');
    }
  } catch (e) {
    setDot('err');
    updateRunStatusBadge('error');
    logLine(`Error sending program: ${e.message}`);
    alert(`Failed to send program:\n${e.message}`);
  } finally {
    if (btn) { btn.textContent = '▶ Run'; btn.disabled = false; }
  }
}

export function logLine(msg) {
  const el = document.getElementById('live-logs');
  if (!el) return;
  const ts = new Date().toLocaleTimeString();
  const safe = String(msg).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  el.innerHTML += `\n<span style="color:var(--tx3)">[${ts}]</span> ${safe}`;
  el.scrollTop = el.scrollHeight;
}

function startLogPoller() {
  async function poll() {
    if (!isSimulationMode) {
      const ip = document.getElementById('robot-ip')?.value.trim();
      if (ip) {
        try {
          const res = await fetch(RELAY, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'dashboard_status', ip })
          });
          const data = await res.json();
          if (data.ok && data.prog) {
            const el = document.getElementById('live-logs');
            if (el && el._lastStatus !== data.prog) {
              el._lastStatus = data.prog;
              logLine(`Robot status: ${data.prog.trim()}`);
              const low = data.prog.toLowerCase();
              if (low.includes('playing')) updateRunStatusBadge('running');
              else if (low.includes('paused')) updateRunStatusBadge('paused');
              else if (low.includes('stopped')) updateRunStatusBadge('stopped');
            }
          }
        } catch {}
      }
    }
    setTimeout(poll, 2000);
  }
  setTimeout(poll, 2000);
}

function startUiLogPoller() {
  async function poll() {
    if (!isSimulationMode) {
      try {
        const res = await fetch(RELAY, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'fetch_logs' })
        });
        const data = await res.json();
        if (data.ok && data.logs && data.logs.length > 0) {
          data.logs.forEach(msg => logLine(`[Robot] ${msg}`));
        }
      } catch {}
    }
    setTimeout(poll, 600);
  }
  setTimeout(poll, 1000);
}
