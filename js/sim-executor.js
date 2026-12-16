// ═══════════════════════════════════════════════════════════
// SIM-EXECUTOR — Text-based URScript interpreter for Simulation Mode
// Executes AST produced by urscript-engine.js with live 3D & UI sync
// ═══════════════════════════════════════════════════════════

import {
  programText, simJoints, setSimJoints, setSimTcp, setSimGripperQ,
  globalSettings, setSimExecState, setSimActiveLine, setSimVariables,
  setGripperActivated, setIsGripperOpen
} from './state.js';
import {
  parseProgram, computeUR3eFK, solveUR3eIK, splitTopLevelArgs
} from './urscript-engine.js';
import { updateViewer } from './viewer3d.js';

let isRunning = false;
let isPaused = false;
let stepMode = false;
let speedMultiplier = 1.0;
let _simPopupResolve = null;
const breakpoints = new Set();

export function toggleBreakpoint(lineNum) {
  if (breakpoints.has(lineNum)) breakpoints.delete(lineNum);
  else breakpoints.add(lineNum);
  return breakpoints.has(lineNum);
}

export function getBreakpoints() {
  return breakpoints;
}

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

function emitSimEvent(type, detail = {}) {
  window.dispatchEvent(new CustomEvent('sim-exec', { detail: { type, ...detail } }));
}

export function logSim(msg, level = 'sim') {
  emitSimEvent('log', { msg, level });
  const el = document.getElementById('live-logs');
  if (!el) return;
  const ts = new Date().toLocaleTimeString();
  const color = level === 'err' ? 'var(--rd)' : level === 'warn' ? '#f59e0b' : level === 'prog' ? 'var(--gn)' : 'var(--ac)';
  const tag = level === 'err' ? '[ERR]' : level === 'warn' ? '[WARN]' : level === 'prog' ? '[PROG]' : '[SIM]';
  const safe = String(msg).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  el.innerHTML += `\n<span style="color:var(--tx3)">[${ts}]</span> <span style="color:${color};font-weight:600;">${tag}</span> ${safe}`;
  el.scrollTop = el.scrollHeight;
}

export function resolveSimPopup() {
  if (_simPopupResolve) {
    const r = _simPopupResolve;
    _simPopupResolve = null;
    r();
  }
}

async function waitIfPaused() {
  while (isPaused && isRunning) {
    await new Promise(r => setTimeout(r, 60));
  }
}

async function sleepResponsive(ms) {
  const step = 50;
  let elapsed = 0;
  while (elapsed < ms && isRunning) {
    await waitIfPaused();
    if (!isRunning) break;
    const chunk = Math.min(step, ms - elapsed);
    await new Promise(r => setTimeout(r, chunk));
    elapsed += chunk;
  }
}

// ── Expression Evaluator ────────────────────────────────────

function parseKeyValArg(argStr) {
  const m = argStr.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/);
  if (m) return { key: m[1], expr: m[2] };
  return { key: null, expr: argStr };
}

function evalExpr(exprStr, env) {
  const s = (exprStr || '').trim();
  if (!s) return undefined;

  // Pose literal: p[a, b, c, d, e, f]
  if (/^p\s*\[/.test(s) && s.endsWith(']')) {
    const inner = s.replace(/^p\s*\[/, '').slice(0, -1);
    const vals = splitTopLevelArgs(inner).map(v => Number(evalExpr(v, env)) || 0);
    return { _isPose: true, values: vals };
  }

  // Array literal: [a, b, ...]
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1);
    const vals = splitTopLevelArgs(inner).map(v => evalExpr(v, env));
    return vals;
  }

  // Convert URScript boolean/logical operators into JS safely
  // Replace True/False and and/or/not outside string literals
  let jsExpr = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      let q = ch;
      let str = ch;
      i++;
      while (i < s.length) {
        str += s[i];
        if (s[i] === '\\' && i + 1 < s.length) { str += s[++i]; i++; continue; }
        if (s[i] === q) { i++; break; }
        i++;
      }
      jsExpr += str;
    } else if (/[A-Za-z_]/.test(ch)) {
      let ident = '';
      while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) ident += s[i++];
      if (ident === 'True') jsExpr += 'true';
      else if (ident === 'False') jsExpr += 'false';
      else if (ident === 'and') jsExpr += '&&';
      else if (ident === 'or') jsExpr += '||';
      else if (ident === 'not') jsExpr += '!';
      else jsExpr += ident;
    } else {
      jsExpr += ch;
      i++;
    }
  }

  // Builtin expression functions available inside expressions
  const builtins = {
    to_num: (v) => Number(v) || 0,
    to_str: (v) => (v && v._isPose ? `p[${v.values.join(', ')}]` : String(v)),
    str_len: (v) => String(v || '').length,
    abs: Math.abs,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    sqrt: Math.sqrt,
    d2r: (d) => (d * Math.PI) / 180,
    r2d: (r) => (r * 180) / Math.PI,
    get_digital_in: () => false,
    get_actual_tcp_pose: () => ({ _isPose: true, values: computeUR3eFK(simJoints, getTcpOffset()) }),
    get_actual_joint_positions: () => [...simJoints],
    get_forward_kin: (q) => ({ _isPose: true, values: computeUR3eFK(Array.isArray(q) ? q : simJoints, getTcpOffset()) }),
    pose_add: (p1, p2) => {
      const a = p1?._isPose ? p1.values : p1;
      const b = p2?._isPose ? p2.values : p2;
      return { _isPose: true, values: a.map((v, idx) => v + (b[idx] || 0)) };
    },
    read_gripper: () => {
      const posVal = Math.round((env._gripperQ ?? 0) / 0.8 * 255);
      return posVal;
    }
  };

  const scope = { ...builtins, ...env };
  const keys = Object.keys(scope);
  const vals = Object.values(scope);
  try {
    const fn = new Function(...keys, `return (${jsExpr});`);
    return fn(...vals);
  } catch (err) {
    return undefined;
  }
}

// ── Motion Animations ───────────────────────────────────────

function getMoveDurationMs(fromJoints, toJoints, isLinear = false, customSpeed = null) {
  const speed = customSpeed || (isLinear ? globalSettings.ls : globalSettings.js) || 1.0;
  const maxDelta = Math.max(...toJoints.map((v, i) => Math.abs(v - fromJoints[i])));
  const effSpeed = Math.max(0.05, speed * speedMultiplier * 0.75);
  return Math.max((maxDelta / effSpeed) * 1000, 260);
}

async function animateJoints(fromJoints, toJoints, durationMs) {
  const tcpOff = getTcpOffset();
  return new Promise(resolve => {
    let startTime = performance.now();
    let pausedAt = null;

    const frame = (now) => {
      if (!isRunning) { resolve(); return; }
      if (isPaused) {
        if (pausedAt === null) pausedAt = now;
        requestAnimationFrame(frame);
        return;
      }
      if (pausedAt !== null) {
        startTime += (now - pausedAt);
        pausedAt = null;
      }

      const t = Math.min((now - startTime) / durationMs, 1);
      const ease = t * t * (3 - 2 * t);
      const curr = fromJoints.map((v, i) => v + (toJoints[i] - v) * ease);

      setSimJoints(curr);
      setSimTcp(computeUR3eFK(curr, tcpOff));
      updateViewer(curr, tcpOff);

      if (t >= 1) {
        setSimJoints(toJoints);
        setSimTcp(computeUR3eFK(toJoints, tcpOff));
        updateViewer(toJoints, tcpOff);
        resolve();
      } else {
        requestAnimationFrame(frame);
      }
    };
    requestAnimationFrame(frame);
  });
}

async function animateLinearPose(targetPose, customSpeed = null) {
  const tcpOff = getTcpOffset();
  const startJoints = [...simJoints];
  const startPose = computeUR3eFK(startJoints, tcpOff);

  const dx = targetPose[0] - startPose[0];
  const dy = targetPose[1] - startPose[1];
  const dz = targetPose[2] - startPose[2];
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

  const speed = Math.max(0.02, (customSpeed || globalSettings.ls || 0.25) * speedMultiplier);
  const durationMs = Math.max((dist / speed) * 1000, 300);

  const ikFinal = solveUR3eIK(targetPose, startJoints, tcpOff, 50);
  if (!ikFinal.converged) {
    logSim(`movel IK approximation (err=${(ikFinal.posErr * 1000).toFixed(1)}mm) — pose may be near reach limit`, 'warn');
  }

  // Precompute linear path waypoints via IK for smooth straight-line motion
  const segments = Math.max(4, Math.min(24, Math.ceil(dist / 0.02)));
  const pathJoints = [startJoints];
  let seed = startJoints;
  for (let s = 1; s <= segments; s++) {
    const f = s / segments;
    const wp = startPose.map((v, i) => v + (targetPose[i] - v) * f);
    const sol = solveUR3eIK(wp, seed, tcpOff, 25);
    seed = sol.joints;
    pathJoints.push(seed);
  }

  const segDur = durationMs / segments;
  for (let s = 0; s < segments && isRunning; s++) {
    await animateJoints(pathJoints[s], pathJoints[s + 1], segDur);
  }
}

function resolveMotionTarget(argVal) {
  if (argVal && argVal._isPose && Array.isArray(argVal.values) && argVal.values.length === 6) {
    return { kind: 'pose', values: argVal.values };
  }
  if (Array.isArray(argVal) && argVal.length === 6) {
    return { kind: 'joints', values: argVal.map(Number) };
  }
  return null;
}

// ── AST Execution ───────────────────────────────────────────

const CONTROL_SIGNAL = Symbol('control');

async function execBlock(stmts, env, funcs) {
  for (const node of stmts) {
    if (!isRunning) return null;

    setSimActiveLine(node.line);
    emitSimEvent('line', { line: node.line });

    // Pause before executing if in single-step mode or hitting a breakpoint
    if (stepMode || (!isPaused && breakpoints.has(node.line))) {
      const hitBp = !stepMode && breakpoints.has(node.line);
      stepMode = false;
      isPaused = true;
      setSimExecState('paused');
      emitSimEvent('state', { state: 'paused' });
      logSim(hitBp ? `Breakpoint hit at line ${node.line}` : `Paused at line ${node.line}`, 'warn');
    }

    await waitIfPaused();
    if (!isRunning) return null;

    const res = await execNode(node, env, funcs);
    setSimVariables(cleanUserVars(env));
    emitSimEvent('vars', { vars: cleanUserVars(env) });

    if (res && res[CONTROL_SIGNAL]) {
      return res;
    }
  }
  return null;
}

function cleanUserVars(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith('_')) continue;
    if (typeof v === 'function') continue;
    out[k] = v;
  }
  return out;
}

async function execNode(node, env, funcs) {
  switch (node.type) {
    case 'def':
    case 'thread': {
      funcs[node.name] = node;
      return null;
    }

    case 'run': {
      const fn = funcs[node.name];
      if (fn) {
        logSim(`Started thread ${node.name}()`);
        execBlock(fn.body, env, funcs).catch(e => logSim(`Thread ${node.name} error: ${e.message}`, 'err'));
      } else {
        logSim(`Thread "${node.name}" not found`, 'warn');
      }
      return null;
    }

    case 'assign': {
      const val = evalExpr(node.expr, env);
      env[node.name] = val;
      return null;
    }

    case 'if': {
      for (const br of node.branches) {
        if (br.condition === null || Boolean(evalExpr(br.condition, env))) {
          return await execBlock(br.body, env, funcs);
        }
      }
      return null;
    }

    case 'while': {
      let guard = 0;
      while (isRunning && Boolean(evalExpr(node.condition, env))) {
        await waitIfPaused();
        if (!isRunning) break;
        const sig = await execBlock(node.body, env, funcs);
        if (sig && sig[CONTROL_SIGNAL]) {
          if (sig.kind === 'break') break;
          if (sig.kind === 'continue') continue;
          return sig;
        }
        // Yield every iteration so tight loops without sleep/move don't freeze UI
        guard++;
        await new Promise(r => setTimeout(r, guard % 10 === 0 ? 16 : 4));
      }
      return null;
    }

    case 'break':
      return { [CONTROL_SIGNAL]: true, kind: 'break' };
    case 'continue':
      return { [CONTROL_SIGNAL]: true, kind: 'continue' };
    case 'return':
      return { [CONTROL_SIGNAL]: true, kind: 'return', value: node.expr ? evalExpr(node.expr, env) : undefined };

    case 'halt': {
      logSim('Program halted (halt)', 'warn');
      isRunning = false;
      return { [CONTROL_SIGNAL]: true, kind: 'halt' };
    }

    case 'call':
      return await execCall(node, env, funcs);

    default:
      return null;
  }
}

async function execCall(node, env, funcs) {
  const { name, args } = node;

  // User-defined function
  if (funcs[name]) {
    const fn = funcs[name];
    const localEnv = Object.create(env);
    fn.params.forEach((p, idx) => {
      if (args[idx] !== undefined) localEnv[p] = evalExpr(args[idx], env);
    });
    const sig = await execBlock(fn.body, localEnv, funcs);
    return sig && sig.kind === 'return' ? null : sig;
  }

  // Parse positional & keyword arguments
  const posArgs = [];
  const kwArgs = {};
  for (const a of args) {
    const kv = parseKeyValArg(a);
    if (kv.key) kwArgs[kv.key] = evalExpr(kv.expr, env);
    else posArgs.push(evalExpr(kv.expr, env));
  }

  switch (name) {
    case 'movej': {
      const tgt = resolveMotionTarget(posArgs[0]);
      if (!tgt) { logSim(`Line ${node.line}: movej() invalid or undefined target`, 'err'); break; }
      const v = kwArgs.v ?? env.JOINT_SPEED ?? globalSettings.js;
      let targetJoints = tgt.values;
      if (tgt.kind === 'pose') {
        const sol = solveUR3eIK(tgt.values, simJoints, getTcpOffset(), 45);
        targetJoints = sol.joints;
      }
      logSim(`movej -> [${targetJoints.map(n => n.toFixed(3)).join(', ')}]`);
      const dur = getMoveDurationMs(simJoints, targetJoints, false, v);
      await animateJoints([...simJoints], targetJoints, dur);
      break;
    }

    case 'movel': {
      const tgt = resolveMotionTarget(posArgs[0]);
      if (!tgt) { logSim(`Line ${node.line}: movel() invalid or undefined target`, 'err'); break; }
      const v = kwArgs.v ?? env.LINEAR_SPEED ?? globalSettings.ls;
      if (tgt.kind === 'pose') {
        logSim(`movel -> p[${tgt.values.map(n => n.toFixed(3)).join(', ')}]`);
        await animateLinearPose(tgt.values, v);
      } else {
        logSim(`movel -> [${tgt.values.map(n => n.toFixed(3)).join(', ')}]`);
        const dur = getMoveDurationMs(simJoints, tgt.values, true, v);
        await animateJoints([...simJoints], tgt.values, dur);
      }
      break;
    }

    case 'movec': {
      const via = resolveMotionTarget(posArgs[0]);
      const to  = resolveMotionTarget(posArgs[1]);
      if (!via || !to) { logSim(`Line ${node.line}: movec() requires via and to poses`, 'err'); break; }
      const v = kwArgs.v ?? env.LINEAR_SPEED ?? globalSettings.ls;
      logSim(`movec via -> to`);
      for (const wp of [via, to]) {
        if (!isRunning) break;
        if (wp.kind === 'pose') await animateLinearPose(wp.values, v);
        else await animateJoints([...simJoints], wp.values, getMoveDurationMs(simJoints, wp.values, true, v));
      }
      break;
    }

    case 'sleep': {
      const sec = Number(posArgs[0]) || 0;
      logSim(`sleep(${sec}s)`);
      await sleepResponsive(sec * 1000);
      break;
    }

    case 'textmsg': {
      const msg = posArgs.map(v => (v && v._isPose ? `p[${v.values.join(', ')}]` : String(v ?? ''))).join(' ');
      logSim(msg, 'prog');
      break;
    }

    case 'popup': {
      const msg = String(posArgs[0] ?? 'Robot attention required');
      logSim(`popup("${msg}")`, 'warn');
      const modal = document.getElementById('ui-modal');
      const msgEl = document.getElementById('ui-modal-msg');
      if (modal && msgEl) {
        msgEl.textContent = msg;
        modal.style.display = 'flex';
        await new Promise(resolve => { _simPopupResolve = resolve; });
        modal.style.display = 'none';
      }
      break;
    }

    case 'activate_gripper': {
      logSim('Gripper activated');
      setGripperActivated(true);
      setIsGripperOpen(true);
      setSimGripperQ(0);
      env._gripperQ = 0;
      try {
        const gr = await import('./gripper3d.js');
        gr.animateGripper(0, 350);
      } catch {}
      await sleepResponsive(500);
      break;
    }

    case 'open_gripper': {
      logSim('Gripper open');
      setIsGripperOpen(true);
      setSimGripperQ(0);
      env._gripperQ = 0;
      try {
        const gr = await import('./gripper3d.js');
        gr.animateGripper(0, 350);
      } catch {}
      await sleepResponsive(400);
      break;
    }

    case 'close_gripper': {
      logSim('Gripper close');
      setIsGripperOpen(false);
      setSimGripperQ(0.8);
      env._gripperQ = 0.8;
      try {
        const gr = await import('./gripper3d.js');
        gr.animateGripper(0.8, 350);
      } catch {}
      await sleepResponsive(400);
      break;
    }

    case 'read_gripper': {
      const val = Math.round(((env._gripperQ ?? 0) / 0.8) * 255);
      logSim(`read_gripper() -> ${val}`);
      break;
    }

    case 'guarded_move': {
      const spd = posArgs[0] ?? 0.02;
      const ret = posArgs[1] ?? 0;
      logSim(`guarded_move(speed=${spd}, retract=${ret}mm) [simulated]`, 'warn');
      await sleepResponsive(400);
      break;
    }

    case 'set_digital_out': {
      logSim(`set_digital_out(${posArgs[0] ?? 0}, ${posArgs[1] ? 'True' : 'False'})`);
      break;
    }

    case 'set_tcp': {
      const pose = resolveMotionTarget(posArgs[0]);
      if (pose && pose.values.length === 6) {
        logSim(`set_tcp(p[${pose.values.join(', ')}])`);
      }
      break;
    }

    case 'set_payload': {
      logSim(`set_payload(${posArgs[0] ?? 0} kg)`);
      break;
    }

    case 'sync': {
      await new Promise(r => setTimeout(r, 16));
      break;
    }

    default: {
      logSim(`${name}(${args.join(', ')})`, 'sim');
      break;
    }
  }
  return null;
}

// ── Public Controls ─────────────────────────────────────────

export async function executeProgramSim(speed = 1.0, { startInStepMode = false } = {}) {
  speedMultiplier = speed;

  if (isRunning && isPaused) {
    stepMode = startInStepMode;
    isPaused = false;
    setSimExecState('running');
    emitSimEvent('state', { state: 'running' });
    if (!startInStepMode) logSim('Simulation resumed');
    return;
  }

  if (isRunning) return;

  const parsed = parseProgram(programText);
  if (parsed.errors.length > 0) {
    setSimExecState('error');
    emitSimEvent('state', { state: 'error' });
    parsed.errors.forEach(e => logSim(`Line ${e.line}: ${e.message}`, 'err'));
    throw new Error(`Fix ${parsed.errors.length} syntax error(s) before running.`);
  }

  isRunning = true;
  isPaused = false;
  stepMode = startInStepMode;
  setSimExecState(startInStepMode ? 'paused' : 'running');
  setSimActiveLine(null);
  emitSimEvent('state', { state: startInStepMode ? 'paused' : 'running' });

  const env = {
    JOINT_SPEED: globalSettings.js,
    JOINT_ACCEL: globalSettings.ja,
    LINEAR_SPEED: globalSettings.ls,
    LINEAR_ACCEL: globalSettings.la,
    BLEND_RADIUS: globalSettings.br,
    _gripperQ: 0
  };
  const funcs = {};

  logSim(`Started execution at ${Math.round(speed * 100)}% speed`);

  try {
    await execBlock(parsed.ast, env, funcs);
    // If user defined `master_program()` without calling it explicitly, no auto-call unless called;
    // top-level code runs directly.
    if (isRunning) {
      setSimExecState('complete');
      emitSimEvent('state', { state: 'complete' });
      logSim('Program execution complete', 'prog');
    } else {
      setSimExecState('stopped');
      emitSimEvent('state', { state: 'stopped' });
    }
  } catch (err) {
    setSimExecState('error');
    emitSimEvent('state', { state: 'error' });
    logSim(`Execution error: ${err.message}`, 'err');
    throw err;
  } finally {
    isRunning = false;
    isPaused = false;
    setSimActiveLine(null);
    emitSimEvent('line', { line: null });
  }
}

export function pauseSimExecution() {
  if (!isRunning) return;
  isPaused = true;
  setSimExecState('paused');
  emitSimEvent('state', { state: 'paused' });
}

export function resumeSimExecution() {
  if (!isRunning) return;
  isPaused = false;
  setSimExecState('running');
  emitSimEvent('state', { state: 'running' });
}

export function stepSimExecution(speed = 1.0) {
  if (!isRunning) {
    return executeProgramSim(speed, { startInStepMode: true });
  }
  if (isPaused) {
    speedMultiplier = speed;
    stepMode = true;
    isPaused = false;
    setSimExecState('running');
    emitSimEvent('state', { state: 'running' });
  }
}

export function stopSimExecution() {
  isRunning = false;
  isPaused = false;
  stepMode = false;
  resolveSimPopup();
  setSimExecState('stopped');
  setSimActiveLine(null);
  emitSimEvent('state', { state: 'stopped' });
  emitSimEvent('line', { line: null });
}

export function isSimExecutionRunning() {
  return isRunning;
}

export function isSimExecutionPaused() {
  return isPaused;
}
