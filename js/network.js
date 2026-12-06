// ═══════════════════════════════════════════════════════════
// NETWORK — all fetch() calls to relay.py + telemetry/jogging
// ═══════════════════════════════════════════════════════════
import {
  isJogging, setIsJogging, isFreedrive, setIsFreedrive,
  isJointJogging, setIsJointJogging, isSimulationMode,
  simJoints, setSimJoints, simTcp, setSimTcp, simGripperQ,
  globalSettings, setLatestTcp, setLatestJoints,
  isLiveMonitoring, gripperActivated, setGripperActivated
} from './state.js';
import { computeUR3eFK, solveUR3eIK } from './urscript-engine.js';
import { updateViewer } from './viewer3d.js';

export const RELAY = 'http://localhost:5678';

function getTcpOffset() {
  return {
    x: globalSettings.tcpX || 0,
    y: globalSettings.tcpY || 0,
    z: globalSettings.tcpZ || 0,
    rx: globalSettings.tcpRx || 0,
    ry: globalSettings.tcpRy || 0,
    rz: globalSettings.tcpRz || 0
  };
}

export function setDot(state) {
  const dot = document.getElementById('robot-dot');
  const map = {
    idle:    { bg: 'var(--tx3)',        shadow: 'none' },
    pinging: { bg: 'var(--yl,#f59e0b)', shadow: 'none' },
    ok:      { bg: 'var(--gn)',         shadow: '0 0 7px var(--gn)' },
    err:     { bg: 'var(--rd)',         shadow: 'none' },
    sending: { bg: 'var(--bl)',         shadow: '0 0 7px var(--bl)' },
  };
  const cfg = map[state] || map.idle;
  if (dot) { dot.style.background = cfg.bg; dot.style.boxShadow = cfg.shadow; }
}

export async function pingRobot() {
  const btn = document.getElementById('ping-btn');
  const ip  = document.getElementById('robot-ip')?.value.trim();
  if (!ip) { alert('Enter the robot IP address first.'); return; }
  btn.textContent = '…';
  btn.disabled = true;
  setDot('pinging');
  try {
    const res = await fetch(RELAY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, code: '# ping\n' })
    });
    const data = await res.json();
    if (data.ok) {
      setDot('ok');
      btn.textContent = '✓ Connected';
      btn.style.color = 'var(--gn)';
    } else {
      throw new Error(data.error || 'Robot refused connection');
    }
  } catch (e) {
    setDot('err');
    btn.textContent = 'Failed';
    btn.style.color = 'var(--rd)';
    const isRelay = e.message.includes('fetch') || e.message.includes('Failed to fetch');
    setTimeout(() => alert(
      isRelay
        ? 'Cannot reach the relay server.\n\nMake sure it is running:\n  python3 relay.py'
        : `Could not connect to robot at ${ip}.\n\nError: ${e.message}`
    ), 50);
  } finally {
    btn.disabled = false;
    setTimeout(() => { btn.textContent = 'Ping'; btn.style.color = ''; }, 3000);
  }
}

export function sendDirect(codeStr) {
  if (isSimulationMode) return;
  const ip = document.getElementById('robot-ip')?.value.trim();
  if (!ip) return;
  fetch(RELAY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip, code: codeStr, action: 'send' })
  }).catch(() => {});
}

export function emergencyStop() {
  console.error('EMERGENCY STOP TRIGGERED');
  if (isSimulationMode) {
    import('./sim-executor.js').then(sim => sim.stopSimExecution());
  } else {
    sendDirect('protective_stop()\n');
  }
  resetFreedriveUI();
}

export function resetFreedriveUI() {
  setIsFreedrive(false);
  const btn = document.getElementById('btn-freedrive');
  if (btn) {
    btn.textContent = isSimulationMode ? 'Freedrive (Real Only)' : 'Freedrive: OFF';
    btn.classList.remove('btn-ac');
  }
}

export function startFreedriveDetection() {
  const ip = document.getElementById('robot-ip')?.value;
  if (!ip || isSimulationMode) return setTimeout(startFreedriveDetection, 400);

  fetch(RELAY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'dashboard_status', ip })
  })
    .then(r => r.json())
    .then(data => {
      if (data.ok && data.mode) {
        if (isFreedrive && (data.mode.includes('IDLE') || data.mode.includes('POWER_OFF'))) {
          resetFreedriveUI();
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      setTimeout(startFreedriveDetection, 400);
    });
}

function updateTelemetryDom(tcp, joints, gripperPctText = null) {
  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  if (tcp && tcp.length >= 6) {
    ['live-x', 'live-y', 'live-z', 'live-rx', 'live-ry', 'live-rz'].forEach((id, i) => {
      setTxt(id, tcp[i].toFixed(4));
    });
  }
  if (joints && joints.length >= 6) {
    const toDeg = rad => (rad * 180 / Math.PI).toFixed(2);
    ['live-j0', 'live-j1', 'live-j2', 'live-j3', 'live-j4', 'live-j5'].forEach((id, i) => {
      setTxt(id, toDeg(joints[i]));
    });
  }
  if (gripperPctText !== null) {
    setTxt('live-gripper-pos', gripperPctText);
  }
  window.dispatchEvent(new CustomEvent('telemetry-update', { detail: { tcp, joints } }));
}

export async function fetchRobotState() {
  if (isSimulationMode) {
    const tcpOff = getTcpOffset();
    const fkPose = computeUR3eFK(simJoints, tcpOff);
    setSimTcp(fkPose);
    updateViewer(simJoints, tcpOff);
    const pct = Math.round((simGripperQ / 0.8) * 100);
    updateTelemetryDom(fkPose, simJoints, `SIM (${pct}%)`);
    return { tcp: fkPose, joints: simJoints };
  }

  const ip = document.getElementById('robot-ip')?.value.trim();
  if (!ip) return;
  const statusEl = document.getElementById('telemetry-status');
  try {
    const res = await fetch(RELAY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, action: 'state' })
    });
    const data = await res.json();
    const tcp    = data.tcp    || data.actual_TCP_pose || data.pose || data.cartesian;
    const joints = data.joints || data.actual_joint_positions || data.q_actual || data.q;

    if (data.ok && statusEl) {
      statusEl.textContent = 'Connected';
      statusEl.className = 'status-pill ok';
    } else if (statusEl && !data.ok) {
      statusEl.textContent = 'Waiting…';
      statusEl.className = 'status-pill warn';
    }

    if (tcp && tcp.length >= 6) setLatestTcp(tcp);
    if (joints && joints.length >= 6) {
      setLatestJoints(joints);
      updateViewer(joints, getTcpOffset());
    }
    updateTelemetryDom(tcp, joints);
    return { tcp, joints };
  } catch (e) {
    if (statusEl) {
      statusEl.textContent = 'Disconnected';
      statusEl.className = 'status-pill err';
    }
  }
}

export function startTelemetryPoller() {
  async function poll() {
    try {
      if (isSimulationMode) {
        const tcpOff = getTcpOffset();
        const fkPose = computeUR3eFK(simJoints, tcpOff);
        setSimTcp(fkPose);
        updateViewer(simJoints, tcpOff);
        const pct = Math.round((simGripperQ / 0.8) * 100);
        updateTelemetryDom(fkPose, simJoints, `SIM (${pct}%)`);
      } else if (isLiveMonitoring) {
        const ip = document.getElementById('robot-ip')?.value.trim();
        const dot = document.getElementById('robot-dot')?.style.background;
        if (ip && dot !== 'var(--bl)') {
          await fetchRobotState();
        }
      }
    } catch (e) {
      console.error('Telemetry polling error', e);
    }
    setTimeout(poll, 200);
  }
  setTimeout(poll, 400);
}

export function startGripperTelemetry() {
  async function poll() {
    if (isSimulationMode) {
      setTimeout(poll, 500);
      return;
    }

    const ip = document.getElementById('robot-ip')?.value?.trim();
    if (!ip) {
      setTimeout(poll, 1000);
      return;
    }

    try {
      const res = await fetch(RELAY, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'gripper_status', ip })
      });
      const data = await res.json();

      if (data.ok) {
        let raw = data.position_raw;
        if (raw !== undefined) {
          raw = Math.max(3, Math.min(230, raw));
          const pct = Math.round(((raw - 3) / (230 - 3)) * 100);
          const posEl = document.getElementById('live-gripper-pos');
          if (posEl) posEl.textContent = `${raw} (${pct}%)`;
          const gripperQ = ((raw - 3) / (230 - 3)) * 0.8;
          import('./gripper3d.js').then(gr => gr.animateGripper(gripperQ, 150));
        }

        const objEl = document.getElementById('live-gripper-obj');
        if (objEl) {
          objEl.style.display = (data.gobj === 1 || data.gobj === 2) ? 'inline-block' : 'none';
        }

        const isActivated = (data.gsta === 3);
        if (gripperActivated !== isActivated) {
          setGripperActivated(isActivated);
          const actBtn = document.getElementById('btn-gripper-activate');
          const grpBox = document.getElementById('gripper-actions-box');
          if (actBtn && grpBox) {
            if (isActivated) {
              actBtn.style.display = 'none';
              grpBox.style.display = 'flex';
            } else {
              actBtn.style.display = 'block';
              grpBox.style.display = 'none';
              actBtn.disabled = false;
              actBtn.textContent = 'Activate Gripper';
            }
          }
        }
      }
    } catch {
      const posEl = document.getElementById('live-gripper-pos');
      if (posEl && !isSimulationMode) posEl.textContent = '---';
      const objEl = document.getElementById('live-gripper-obj');
      if (objEl) objEl.style.display = 'none';
    }
    setTimeout(poll, 350);
  }
  setTimeout(poll, 1000);
}

// ── Jogging (Cartesian & Joint) ─────────────────────────────

export function startJog(axis, direction) {
  setIsJogging(true);
  resetFreedriveUI();

  if (isSimulationMode) {
    const LINEAR_STEP  = 0.004; // m per frame
    const ANGULAR_STEP = 0.025; // rad per frame
    const tcpOff = getTcpOffset();

    function simCartJogLoop() {
      if (!isJogging) return;
      const targetPose = [...simTcp];
      targetPose[axis] += (axis < 3 ? LINEAR_STEP : ANGULAR_STEP) * direction;
      const sol = solveUR3eIK(targetPose, simJoints, tcpOff, 14);
      if (sol.posErr < 0.02) {
        setSimJoints(sol.joints);
        const fkPose = computeUR3eFK(sol.joints, tcpOff);
        setSimTcp(fkPose);
        updateViewer(sol.joints, tcpOff);
        updateTelemetryDom(fkPose, sol.joints);
      }
      requestAnimationFrame(simCartJogLoop);
    }
    simCartJogLoop();
    return;
  }

  const vector = [0, 0, 0, 0, 0, 0];
  vector[axis] = direction * (axis < 3 ? 0.05 : 0.25);
  const speedlCmd = `def jog():\n  while True:\n    speedl([${vector.join(',')}], a=0.3, t=0.1)\n  end\nend\n`;
  sendDirect(speedlCmd);
}

export function stopJog() {
  if (!isJogging) return;
  setIsJogging(false);
  if (!isSimulationMode) {
    sendDirect('def stop_jog():\n  stopl(2.5)\nend\n');
  }
}

export function startJogJoint(jointIdx, direction) {
  setIsJointJogging(true);
  resetFreedriveUI();

  if (isSimulationMode) {
    const speed = 0.025 * direction;
    const tcpOff = getTcpOffset();
    function jogLoop() {
      if (!isJointJogging) return;
      const j = [...simJoints];
      j[jointIdx] = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, j[jointIdx] + speed));
      setSimJoints(j);
      const fkPose = computeUR3eFK(j, tcpOff);
      setSimTcp(fkPose);
      updateViewer(j, tcpOff);
      updateTelemetryDom(fkPose, j);
      requestAnimationFrame(jogLoop);
    }
    jogLoop();
    return;
  }

  const qd = [0, 0, 0, 0, 0, 0];
  qd[jointIdx] = direction * 0.3;
  const cmd = `def jog_j():\n  while True:\n    speedj([${qd.join(',')}], a=1.5, t=0.1)\n  end\nend\n`;
  sendDirect(cmd);
}

export function stopJogJoint() {
  if (!isJointJogging) return;
  setIsJointJogging(false);
  if (!isSimulationMode) {
    sendDirect('def stop_jog_j():\n  stopj(2.5)\nend\n');
  }
}

export async function dashPlay()     { const ip = document.getElementById('robot-ip')?.value.trim(); if (!ip) return; fetch(RELAY,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'dashboard_play',ip})}); }
export async function dashPause()    { const ip = document.getElementById('robot-ip')?.value.trim(); if (!ip) return; fetch(RELAY,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'dashboard_pause',ip})}); }
export async function dashStop()     { const ip = document.getElementById('robot-ip')?.value.trim(); if (!ip) return; fetch(RELAY,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'dashboard_stop',ip})}); }
export async function dashSpeed(val) { const ip = document.getElementById('robot-ip')?.value.trim(); if (!ip) return; fetch(RELAY,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'dashboard_speed',ip,fraction:val/100})}); }

export function startPopupPoller() {
  function checkPopups() {
    if (isSimulationMode) {
      setTimeout(checkPopups, 800);
      return;
    }
    fetch(RELAY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'check_popup' })
    })
      .then(r => r.json())
      .then(data => {
        const modal = document.getElementById('ui-modal');
        const msgEl = document.getElementById('ui-modal-msg');
        if (!modal || !msgEl) return;
        if (data.ok && data.msg) {
          msgEl.innerText = data.msg;
          modal.style.display = 'flex';
        } else {
          modal.style.display = 'none';
        }
      })
      .catch(() => {})
      .finally(() => { setTimeout(checkPopups, 600); });
  }
  setTimeout(checkPopups, 1000);
}

export function resolvePopup() {
  const modal = document.getElementById('ui-modal');
  if (modal) modal.style.display = 'none';
  if (isSimulationMode) {
    import('./sim-executor.js').then(sim => sim.resolveSimPopup());
    return;
  }
  fetch(RELAY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'resolve_popup' })
  }).catch(() => {});
}
