// ═══════════════════════════════════════════════════════════
// MAIN — global init, tab switching, mode toggle, event wiring
// ═══════════════════════════════════════════════════════════
import {
  pingRobot, emergencyStop, startFreedriveDetection, startPopupPoller,
  resolvePopup, startJog, stopJog, startJogJoint, stopJogJoint,
  fetchRobotState, startTelemetryPoller, startGripperTelemetry, resetFreedriveUI
} from './network.js';
import {
  getRelayIp, saveRelayIp, isSimulationMode, setIsSimulationMode,
  setIsLiveMonitoring, gripperActivated
} from './state.js';
import { initViewer } from './viewer3d.js';
import {
  exposeSetup, initStateTab, toggleFreedrive, openGripper, closeGripper,
  activateGripper, toggleFdAxis
} from './tab-setup.js';
import { initProgramTab, exposeProgram, updatePathPreview } from './tab-program.js';
import { initRunTab, logLine } from './tab-run.js';

// ── TAB SWITCHING & 3D VIEWER REPARENTING ──
function mountViewerForTab(targetId) {
  const viewerEl = document.getElementById('robot-3d-view');
  if (!viewerEl) return;
  if (targetId === 'tab-run') {
    const slot = document.getElementById('run-viewer-slot');
    if (slot && viewerEl.parentElement !== slot) slot.appendChild(viewerEl);
  } else if (targetId === 'tab-positions') {
    const slot = document.getElementById('state-viewer-slot');
    if (slot && viewerEl.parentElement !== slot) slot.appendChild(viewerEl);
  }
}

function initTabs() {
  document.querySelectorAll('.tab[data-target]').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('on'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('on'));
      tab.classList.add('on');
      const targetId = tab.dataset.target;
      const target = document.getElementById(targetId);
      if (target) target.classList.add('on');
      mountViewerForTab(targetId);
    });
  });
}

// ── GLOBAL MODE SWITCHER (SIM vs REAL) ──
export function applySimulationModeUI(sim) {
  setIsSimulationMode(sim);

  document.getElementById('mode-sim-btn')?.classList.toggle('on', sim);
  document.getElementById('mode-real-btn')?.classList.toggle('on', !sim);

  const connGroup = document.getElementById('real-conn-group');
  if (connGroup) {
    connGroup.style.opacity = sim ? '0.45' : '1';
  }

  const stateTitle = document.getElementById('state-viewer-title');
  if (stateTitle) {
    stateTitle.textContent = sim ? 'Virtual Simulator State' : 'Live Robot State';
  }

  const telStatus = document.getElementById('telemetry-status');
  if (telStatus) {
    if (sim) {
      telStatus.textContent = 'Virtual Sim Active';
      telStatus.className = 'status-pill sim';
    } else {
      telStatus.textContent = 'Disconnected';
      telStatus.className = 'status-pill err';
    }
  }

  const runModeBadge = document.getElementById('run-mode-badge');
  if (runModeBadge) {
    if (sim) {
      runModeBadge.textContent = 'SIMULATION';
      runModeBadge.className = 'status-pill sim';
    } else {
      const ip = document.getElementById('robot-ip')?.value.trim() || 'No IP';
      runModeBadge.textContent = `REAL · ${ip}`;
      runModeBadge.className = 'status-pill';
    }
  }

  const simHomeBtn = document.getElementById('btn-sim-home');
  if (simHomeBtn) simHomeBtn.style.display = sim ? 'inline-flex' : 'none';

  const realPollGroup = document.getElementById('real-polling-controls');
  if (realPollGroup) realPollGroup.style.display = sim ? 'none' : 'inline-flex';

  const fdPanel = document.getElementById('fd-axes-panel');
  if (fdPanel) fdPanel.style.opacity = sim ? '0.4' : '1';

  const sendBtn = document.getElementById('btn-send-program');
  if (sendBtn) {
    sendBtn.style.display = sim ? 'none' : 'inline-flex';
  }

  const stepBtn = document.getElementById('dash-step');
  if (stepBtn) {
    stepBtn.style.display = sim ? 'inline-flex' : 'none';
  }

  // Gripper controls in Sim are always usable directly once activated (or activate immediately)
  const actBtn = document.getElementById('btn-gripper-activate');
  const grpBox = document.getElementById('gripper-actions-box');
  if (actBtn && grpBox) {
    if (sim) {
      actBtn.style.display = 'none';
      grpBox.style.display = 'flex';
    } else {
      actBtn.style.display = gripperActivated ? 'none' : 'block';
      grpBox.style.display = gripperActivated ? 'flex' : 'none';
    }
  }

  resetFreedriveUI();
  fetchRobotState();
  logLine(sim ? 'Switched to Virtual Simulation Mode.' : 'Switched to Real Robot Mode.');
}

// ── HEADER BUTTONS ──
function initHeader() {
  document.getElementById('ping-btn')?.addEventListener('click', pingRobot);
  document.getElementById('global-estop')?.addEventListener('click', emergencyStop);
  document.getElementById('btn-resolve-popup')?.addEventListener('click', resolvePopup);

  document.getElementById('mode-sim-btn')?.addEventListener('click', () => applySimulationModeUI(true));
  document.getElementById('mode-real-btn')?.addEventListener('click', () => applySimulationModeUI(false));

  const relayIpEl = document.getElementById('relay-ip');
  if (relayIpEl) {
    relayIpEl.value = getRelayIp();
    relayIpEl.addEventListener('input', () => {
      saveRelayIp(relayIpEl.value);
    });
  }

  document.getElementById('robot-ip')?.addEventListener('input', () => {
    if (!isSimulationMode) {
      const badge = document.getElementById('run-mode-badge');
      const ip = document.getElementById('robot-ip')?.value.trim() || 'No IP';
      if (badge) badge.textContent = `REAL · ${ip}`;
    }
  });
}

// ── ROBOT STATE TAB WIRING ──
function initRobotStateControls() {
  document.getElementById('btn-freedrive')?.addEventListener('click', toggleFreedrive);
  document.getElementById('btn-open-gripper')?.addEventListener('click', openGripper);
  document.getElementById('btn-close-gripper')?.addEventListener('click', closeGripper);
  document.getElementById('btn-gripper-activate')?.addEventListener('click', activateGripper);

  document.getElementById('btn-refresh-telemetry')?.addEventListener('click', fetchRobotState);
  document.getElementById('live-monitoring-chk')?.addEventListener('change', e => {
    setIsLiveMonitoring(e.target.checked);
  });

  for (let i = 0; i < 6; i++) {
    document.getElementById(`fd-ax-${i}`)?.addEventListener('click', () => toggleFdAxis(i));
  }

  document.querySelectorAll('.jog-btn').forEach(btn => {
    const axis = parseInt(btn.dataset.axis);
    const dir = parseInt(btn.dataset.dir);
    btn.addEventListener('mousedown', () => startJog(axis, dir));
    btn.addEventListener('mouseup', stopJog);
    btn.addEventListener('mouseleave', stopJog);
  });

  document.querySelectorAll('.joint-jog-btn').forEach(btn => {
    const joint = parseInt(btn.dataset.joint);
    const dir = parseInt(btn.dataset.dir);
    btn.addEventListener('mousedown', () => startJogJoint(joint, dir));
    btn.addEventListener('mouseup', stopJogJoint);
    btn.addEventListener('mouseleave', stopJogJoint);
  });

  document.querySelectorAll('.jog-btn, .joint-jog-btn').forEach(btn => {
    btn.addEventListener('touchstart', e => { e.preventDefault(); btn.dispatchEvent(new Event('mousedown')); });
    btn.addEventListener('touchend', e => { e.preventDefault(); btn.dispatchEvent(new Event('mouseup')); });
  });
}

// ── KEYBOARD SHORTCUTS ──
function initKeyboardShortcuts() {
  const TAB_TARGETS = ['tab-positions', 'tab-program', 'tab-run'];

  document.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    switch (e.key) {
      case 'f':
      case 'F':
        e.preventDefault();
        toggleFreedrive();
        break;
      case 'e':
      case 'E':
        e.preventDefault();
        emergencyStop();
        break;
      case '1':
      case '2':
      case '3': {
        e.preventDefault();
        const target = TAB_TARGETS[parseInt(e.key) - 1];
        document.querySelector(`.tab[data-target="${target}"]`)?.click();
        break;
      }
    }
  });
}

// ── BOOT ──
document.addEventListener('DOMContentLoaded', () => {
  exposeSetup();
  exposeProgram();

  initTabs();
  initHeader();
  initKeyboardShortcuts();
  initRobotStateControls();
  initStateTab();
  initProgramTab();
  initRunTab();

  // Default to Simulation Mode ON if no robot has been pinged yet?
  // Let's keep SIM mode clearly selectable in header and start in SIM mode so
  // offline/local testing works immediately, while REAL mode is 1 click away.
  applySimulationModeUI(true);

  // 3D viewer
  initViewer('robot-3d-view').then(() => updatePathPreview());

  // Background services
  startFreedriveDetection();
  startPopupPoller();
  startTelemetryPoller();
  startGripperTelemetry();
});
