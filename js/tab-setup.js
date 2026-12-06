// ═══════════════════════════════════════════════════════════
// TAB-SETUP — Current Robot / Virtual Sim State & Controls
// ═══════════════════════════════════════════════════════════
import {
  HOME_JOINTS, latestJoints, latestTcp,
  isSimulationMode, simJoints, setSimJoints, setSimTcp, setSimGripperQ,
  isFreedrive, setIsFreedrive, fdAxes, setFdAxis,
  setIsGripperOpen, setGripperActivated, globalSettings
} from './state.js';
import { sendDirect, resetFreedriveUI } from './network.js';
import { computeUR3eFK } from './urscript-engine.js';
import { insertPoseIntoProgram } from './tab-program.js';
import { updateViewer, showPreview, hidePreview } from './viewer3d.js';

let _captureCounter = 1;

export function toDisp(rad) { return (rad * 180 / Math.PI).toFixed(2); }
export function fromDisp(deg) { return (parseFloat(deg) || 0) * Math.PI / 180; }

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

function getActivePose() {
  if (isSimulationMode) {
    const tcpOff = getTcpOffset();
    const fk = computeUR3eFK(simJoints, tcpOff);
    return { joints: [...simJoints], tcp: fk };
  }
  if (!latestJoints || !latestTcp) return null;
  return { joints: [...latestJoints], tcp: [...latestTcp] };
}

export function resetSimHome() {
  if (!isSimulationMode) return;
  const start = [...simJoints];
  const target = [...HOME_JOINTS];
  const tcpOff = getTcpOffset();
  let frame = 0;
  const total = 30;

  function step() {
    frame++;
    const t = Math.min(frame / total, 1);
    const ease = t * t * (3 - 2 * t);
    const j = start.map((v, i) => v + (target[i] - v) * ease);
    setSimJoints(j);
    setSimTcp(computeUR3eFK(j, tcpOff));
    updateViewer(j, tcpOff);
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// ── Capture / Copy Current Pose ─────────────────────────────

export function insertCurrentPose() {
  const pose = getActivePose();
  if (!pose) {
    alert('Enable Live Monitoring (or switch to SIM mode) first to read the current pose.');
    return;
  }
  const nameInput = document.getElementById('capture-pose-name');
  let rawName = nameInput?.value.trim() || '';
  if (!rawName) {
    rawName = `POSE_${_captureCounter++}`;
  }
  const finalName = insertPoseIntoProgram(rawName, pose.joints, pose.tcp);

  // Suggest next sequential name if default pattern used
  if (nameInput) nameInput.value = '';

  const feedback = document.getElementById('capture-feedback');
  if (feedback) {
    feedback.textContent = `✓ Inserted ${finalName}_J & ${finalName}_C into Program`;
    feedback.style.opacity = '1';
    setTimeout(() => { feedback.style.opacity = '0'; }, 2600);
  }
}

export async function copyPoseText(mode = 'both') {
  const pose = getActivePose();
  if (!pose) {
    alert('Enable Live Monitoring (or switch to SIM mode) first to copy the current pose.');
    return;
  }
  const nameInput = document.getElementById('capture-pose-name');
  const rawName = (nameInput?.value.trim() || 'POSE_1')
    .toUpperCase()
    .replace(/\s+/g, '_')
    .replace(/[^A-Z0-9_]/g, '') || 'POSE_1';

  const jArr = `[${pose.joints.map(v => v.toFixed(4)).join(', ')}]`;
  const cArr = `p[${pose.tcp.map(v => v.toFixed(4)).join(', ')}]`;

  let out = '';
  if (mode === 'j') out = jArr;
  else if (mode === 'c') out = cArr;
  else out = `${rawName}_J = ${jArr}\n${rawName}_C = ${cArr}`;

  try {
    await navigator.clipboard.writeText(out);
    const feedback = document.getElementById('capture-feedback');
    if (feedback) {
      feedback.textContent = `✓ Copied ${mode === 'both' ? `${rawName}_J & ${rawName}_C` : mode === 'j' ? 'Joint array' : 'Cartesian p[...]'} to clipboard`;
      feedback.style.opacity = '1';
      setTimeout(() => { feedback.style.opacity = '0'; }, 2400);
    }
  } catch {
    alert('Clipboard copy failed.');
  }
}

// ── Direct Joint Edit Mode ──────────────────────────────────

export function enterEditMode() {
  const joints = isSimulationMode ? simJoints : latestJoints;
  if (!joints) {
    alert('No joint telemetry available yet. Enable Live Monitoring or switch to SIM mode.');
    return;
  }
  for (let i = 0; i < 6; i++) {
    const inp = document.getElementById(`edit-j${i}`);
    if (inp) inp.value = toDisp(joints[i]);
  }
  document.getElementById('jnt-display').style.display = 'none';
  document.getElementById('btn-edit-joints').style.display = 'none';
  document.getElementById('jnt-editor').style.display = 'flex';
  document.getElementById('btn-cancel-edit').style.display = 'inline-flex';
  document.getElementById('btn-apply-joints').style.display = 'inline-flex';
  updateEditPreview();
}

export function updateEditPreview() {
  const targetJ = [];
  for (let i = 0; i < 6; i++) {
    const inp = document.getElementById(`edit-j${i}`);
    targetJ.push(fromDisp(inp?.value || 0));
  }
  showPreview(targetJ);
}

export function cancelEditMode() {
  document.getElementById('jnt-editor').style.display = 'none';
  document.getElementById('btn-cancel-edit').style.display = 'none';
  document.getElementById('btn-apply-joints').style.display = 'none';
  document.getElementById('jnt-display').style.display = 'flex';
  document.getElementById('btn-edit-joints').style.display = 'inline-flex';
  hidePreview();
}

export function startApplyJoints() {
  const targetJ = [];
  for (let i = 0; i < 6; i++) {
    const inp = document.getElementById(`edit-j${i}`);
    targetJ.push(fromDisp(inp?.value || 0));
  }

  if (isSimulationMode) {
    const start = [...simJoints];
    const total = 45;
    let frame = 0;
    const tcpOff = getTcpOffset();
    window._simApplyRaf = true;

    function step() {
      if (!window._simApplyRaf) return;
      frame++;
      const t = Math.min(frame / total, 1);
      const ease = t * t * (3 - 2 * t);
      const j = start.map((v, i) => v + (targetJ[i] - v) * ease);
      setSimJoints(j);
      setSimTcp(computeUR3eFK(j, tcpOff));
      updateViewer(j, tcpOff);
      if (t < 1) requestAnimationFrame(step);
      else {
        window._simApplyRaf = false;
        cancelEditMode();
      }
    }
    requestAnimationFrame(step);
    return;
  }

  const jStr = targetJ.map(v => v.toFixed(4)).join(',');
  const urscript = `def apply_j():\n  movej([${jStr}], a=1.2, v=0.25)\nend\n`;
  resetFreedriveUI();
  sendDirect(urscript);
}

export function stopApplyJoints() {
  if (isSimulationMode) {
    window._simApplyRaf = false;
    return;
  }
  sendDirect('def stop_j():\n  stopj(2.5)\nend\n');
}

// ── Freedrive & Gripper ─────────────────────────────────────

export function toggleFreedrive() {
  if (isSimulationMode) {
    const btn = document.getElementById('btn-freedrive');
    if (btn) {
      btn.textContent = 'Freedrive (Real Only)';
      btn.style.opacity = '0.6';
      setTimeout(() => { btn.style.opacity = ''; }, 1000);
    }
    return;
  }
  const ip = document.getElementById('robot-ip')?.value.trim();
  if (!ip) return alert('Enter Robot IP first.');
  const btn = document.getElementById('btn-freedrive');
  if (!isFreedrive) {
    setIsFreedrive(true);
    if (btn) {
      btn.textContent = 'Freedrive: ON';
      btn.classList.add('btn-ac');
    }
    sendDirect(`def fd_on():\n  freedrive_mode([${fdAxes.join(',')}], p[0,0,0,0,0,0])\n  while True:\n    sync()\n  end\nend\n`);
  } else {
    setIsFreedrive(false);
    if (btn) {
      btn.textContent = 'Freedrive: OFF';
      btn.classList.remove('btn-ac');
    }
    sendDirect('def fd_off():\n  end_freedrive_mode()\nend\n');
  }
}

export function toggleFdAxis(index) {
  const val = fdAxes[index] === 1 ? 0 : 1;
  setFdAxis(index, val);
  const btn = document.getElementById(`fd-ax-${index}`);
  if (btn) btn.classList.toggle('on', val === 1);
  if (isFreedrive && !isSimulationMode) {
    sendDirect(`def fd_on():\n  freedrive_mode([${fdAxes.join(',')}], p[0,0,0,0,0,0])\n  while True:\n    sync()\n  end\nend\n`);
  }
}

export function activateGripper() {
  if (isSimulationMode) {
    setGripperActivated(true);
    setSimGripperQ(0);
    const actBtn = document.getElementById('btn-gripper-activate');
    const grpBox = document.getElementById('gripper-actions-box');
    if (actBtn) actBtn.style.display = 'none';
    if (grpBox) grpBox.style.display = 'flex';
    import('./gripper3d.js').then(gr => gr.animateGripper(0));
    return;
  }
  const ip = document.getElementById('robot-ip')?.value.trim();
  if (!ip) { alert('Enter Robot IP first.'); return; }
  const btn = document.getElementById('btn-gripper-activate');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Activating...';
  }
  const urscript = `def live_grp():\n  socket_close("rq_srv")\n  socket_open("127.0.0.1", 63352, "rq_srv")\n  socket_send_string("SET ACT 1", "rq_srv")\n  socket_send_byte(10, "rq_srv")\n  sync()\n  socket_send_string("SET GTO 1", "rq_srv")\n  socket_send_byte(10, "rq_srv")\n  sync()\n  socket_close("rq_srv")\nend\nlive_grp()`;
  sendDirect(urscript);
}

export function openGripper() {
  import('./gripper3d.js').then(gr => gr.animateGripper(0));
  setIsGripperOpen(true);
  if (isSimulationMode) {
    setSimGripperQ(0);
    return;
  }
  sendDirect(`def grp():\n  socket_close("rq_srv")\n  socket_open("127.0.0.1", 63352, "rq_srv")\n  socket_send_string("SET SPE 255", "rq_srv")\n  socket_send_byte(10, "rq_srv")\n  sync()\n  socket_send_string("SET FOR 255", "rq_srv")\n  socket_send_byte(10, "rq_srv")\n  sync()\n  socket_send_string("SET POS 0", "rq_srv")\n  socket_send_byte(10, "rq_srv")\n  sync()\n  socket_close("rq_srv")\nend\ngrp()`);
}

export function closeGripper() {
  import('./gripper3d.js').then(gr => gr.animateGripper(0.8));
  setIsGripperOpen(false);
  if (isSimulationMode) {
    setSimGripperQ(0.8);
    return;
  }
  sendDirect(`def grp():\n  socket_close("rq_srv")\n  socket_open("127.0.0.1", 63352, "rq_srv")\n  socket_send_string("SET SPE 255", "rq_srv")\n  socket_send_byte(10, "rq_srv")\n  sync()\n  socket_send_string("SET FOR 255", "rq_srv")\n  socket_send_byte(10, "rq_srv")\n  sync()\n  socket_send_string("SET POS 255", "rq_srv")\n  socket_send_byte(10, "rq_srv")\n  sync()\n  socket_close("rq_srv")\nend\ngrp()`);
}

export function initStateTab() {
  document.getElementById('btn-insert-pose')?.addEventListener('click', insertCurrentPose);
  document.getElementById('btn-copy-pose-both')?.addEventListener('click', () => copyPoseText('both'));
  document.getElementById('btn-copy-pose-j')?.addEventListener('click', () => copyPoseText('j'));
  document.getElementById('btn-copy-pose-c')?.addEventListener('click', () => copyPoseText('c'));
  document.getElementById('btn-sim-home')?.addEventListener('click', resetSimHome);
}

export function exposeSetup() {
  window._setup = {
    toggleFreedrive, openGripper, closeGripper, toggleFdAxis, activateGripper,
    enterEditMode, cancelEditMode, updateEditPreview, startApplyJoints, stopApplyJoints,
    insertCurrentPose, copyPoseText, resetSimHome
  };
}
