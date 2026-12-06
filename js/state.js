// ═══════════════════════════════════════════════════════════
// STATE — shared mutable state across all modules
// ═══════════════════════════════════════════════════════════

let _uid = 0;
export const uid = () => 'u' + (_uid++);

// ── Program Document (Text-based URScript) ──────────────────
const PROG_TEXT_KEY = 'ur3e_program_text_v1';
const PROG_NAME_KEY = 'ur3e_program_name_v1';

export const DEFAULT_PROGRAM_TEXT = `# UR3e Program (.urscript)
# Edit this file directly or with your AI agent, then Save and Run.

# ── Motion Defaults ──
JOINT_SPEED  = 1.05   # rad/s
JOINT_ACCEL  = 1.40   # rad/s^2
LINEAR_SPEED = 0.25   # m/s
LINEAR_ACCEL = 1.20   # m/s^2
BLEND_RADIUS = 0.000  # m

# ── Positions (Joints in rad, Cartesian p[x,y,z,rx,ry,rz] in m & rad) ──
HOME_J = [0.0000, -1.5708, 0.0000, -1.5708, -1.5708, 0.0000]
HOME_C = p[-0.2571, -0.1310, 0.6940, -1.2092, -1.2092, 1.2092]

# ── Main Sequence ──
activate_gripper()
movej(HOME_J, a=JOINT_ACCEL, v=JOINT_SPEED, r=BLEND_RADIUS)
open_gripper()
sleep(0.5)
textmsg("Ready at HOME")
`;

export let programText = localStorage.getItem(PROG_TEXT_KEY) || DEFAULT_PROGRAM_TEXT;
export let programFileName = localStorage.getItem(PROG_NAME_KEY) || 'program.urscript';
export let programFileHandle = null;
export let programDirty = false;
export let programLastDiskMtime = 0;

export function setProgramText(text, { markDirty = true } = {}) {
  programText = text;
  localStorage.setItem(PROG_TEXT_KEY, text);
  if (markDirty) programDirty = true;
}

export function setProgramFileMeta({ name, handle, dirty, mtime } = {}) {
  if (name !== undefined) {
    programFileName = name;
    localStorage.setItem(PROG_NAME_KEY, name);
  }
  if (handle !== undefined) programFileHandle = handle;
  if (dirty !== undefined) programDirty = dirty;
  if (mtime !== undefined) programLastDiskMtime = mtime;
}

// Legacy compatibility stubs (kept empty if unused)
export let positions = [];
export function setPositions(arr) { positions = arr; }
export let steps = [];
export function setSteps(arr) { steps = arr; }
export let selectedStepId = null;
export function setSelectedStepId(id) { selectedStepId = id; }

// Live telemetry (real robot)
export let latestJoints = null;
export let latestTcp    = null;
export function setLatestJoints(v) { latestJoints = v; }
export function setLatestTcp(v)    { latestTcp    = v; }

// Freedrive
export let isFreedrive = false;
export function setIsFreedrive(v) { isFreedrive = v; }

// Jogging (Cartesian — speedl)
export let isJogging = false;
export function setIsJogging(v) { isJogging = v; }

// Jogging (Joint — speedj)
export let isJointJogging = false;
export function setIsJointJogging(v) { isJointJogging = v; }

export let fdAxes = [1, 1, 1, 1, 1, 1];
export function setFdAxis(index, val) { fdAxes[index] = val; }

// Telemetry polling state
export let isLiveMonitoring = false;
export function setIsLiveMonitoring(v) { isLiveMonitoring = v; }

// Gripper active state
export let gripperActivated = false;
export function setGripperActivated(v) { gripperActivated = v; }

// Gripper open/closed (last commanded direction)
export let isGripperOpen = true;
export function setIsGripperOpen(v) { isGripperOpen = v; }

// ── Simulation Mode ──────────────────────────────────────────
export const HOME_JOINTS = [0, -Math.PI / 2, 0, -Math.PI / 2, -Math.PI / 2, 0];

export let isSimulationMode = false;
export function setIsSimulationMode(val) { isSimulationMode = !!val; }

// Virtual joint state — starts at HOME position
export let simJoints = [...HOME_JOINTS];
export function setSimJoints(joints) { simJoints = [...joints]; }

// Virtual TCP state — synced via FK
export let simTcp = [-0.2571, -0.1310, 0.6940, -1.2092, -1.2092, 1.2092];
export function setSimTcp(tcp) { simTcp = [...tcp]; }

// Virtual gripper opening angle (0 = open, 0.8 = closed)
export let simGripperQ = 0;
export function setSimGripperQ(q) { simGripperQ = q; }

// Live simulation execution state
export let simExecState = 'idle'; // 'idle' | 'running' | 'paused' | 'stopped' | 'complete' | 'error'
export let simActiveLine = null;
export let simVariables = {};

export function setSimExecState(st) { simExecState = st; }
export function setSimActiveLine(line) { simActiveLine = line; }
export function setSimVariables(vars) { simVariables = { ...vars }; }

// Convenience getters — return sim or real values depending on mode
export function getCurrentJoints() {
  return isSimulationMode ? simJoints : latestJoints;
}
export function getCurrentTcp() {
  return isSimulationMode ? simTcp : latestTcp;
}

// Global settings (Default Motion, TCP, Payload settings)
export let globalSettings = {
  js: 1.05, ja: 1.4, ls: 0.25, la: 1.2, br: 0.0,
  tcpX: 0.0, tcpY: 0.0, tcpZ: 0.165, tcpRx: 0.0, tcpRy: 0.0, tcpRz: 0.0,
  plW: 0.9, plX: 0.0, plY: 0.0, plZ: 0.06
};

export function setGlobalSettings(obj) {
  globalSettings = { ...globalSettings, ...obj };
  const tcp = globalSettings;
  import('./viewer3d.js').then(v => v.updateViewer(null, {
    x: tcp.tcpX, y: tcp.tcpY, z: tcp.tcpZ,
    rx: tcp.tcpRx, ry: tcp.tcpRy, rz: tcp.tcpRz
  }));
}

// ── Relay IP (persisted across sessions) ────────────────────
const RELAY_IP_KEY     = 'ur3e_relay_ip';
const RELAY_IP_DEFAULT = '169.254.110.37';

export function getRelayIp() {
  return localStorage.getItem(RELAY_IP_KEY) || RELAY_IP_DEFAULT;
}

export function saveRelayIp(val) {
  const clean = (val || '').trim();
  if (clean) localStorage.setItem(RELAY_IP_KEY, clean);
}
