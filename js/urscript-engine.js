// ═══════════════════════════════════════════════════════════
// URSCRIPT ENGINE — Kinematics (FK/IK), Parser, Validator, Compiler
// Pure ES module (no DOM or Three.js dependencies)
// ═══════════════════════════════════════════════════════════

const PI = Math.PI;

// Official UR3e Standard DH Parameters (metres, radians)
export const UR3E_DH = {
  a:     [0,        -0.24355, -0.2132,  0,        0,        0      ],
  d:     [0.15185,   0,        0,       0.13105,  0.08535,  0.0921 ],
  alpha: [PI / 2,    0,        0,       PI / 2,  -PI / 2,   0      ],
};

// ── 4x4 Row-Major Matrix Helpers ────────────────────────────
function matIdentity() {
  return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
}

function matMul(A, B) {
  const C = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      C[r * 4 + c] =
        A[r * 4 + 0] * B[0 * 4 + c] +
        A[r * 4 + 1] * B[1 * 4 + c] +
        A[r * 4 + 2] * B[2 * 4 + c] +
        A[r * 4 + 3] * B[3 * 4 + c];
    }
  }
  return C;
}

function matDH(theta, d, a, alpha) {
  const ct = Math.cos(theta), st = Math.sin(theta);
  const ca = Math.cos(alpha), sa = Math.sin(alpha);
  return [
    ct, -st * ca,  st * sa, a * ct,
    st,  ct * ca, -ct * sa, a * st,
     0,       sa,       ca,      d,
     0,        0,        0,      1
  ];
}

function axisAngleToMat(x, y, z, rx, ry, rz) {
  const angle = Math.sqrt(rx * rx + ry * ry + rz * rz);
  if (angle < 1e-9) {
    return [1,0,0,x, 0,1,0,y, 0,0,1,z, 0,0,0,1];
  }
  const kx = rx / angle, ky = ry / angle, kz = rz / angle;
  const c = Math.cos(angle), s = Math.sin(angle), v = 1 - c;
  return [
    kx*kx*v + c,    kx*ky*v - kz*s, kx*kz*v + ky*s, x,
    ky*kx*v + kz*s, ky*ky*v + c,    ky*kz*v - kx*s, y,
    kz*kx*v - ky*s, kz*ky*v + kx*s, kz*kz*v + c,    z,
    0,              0,              0,              1
  ];
}

function matToAxisAngle(M) {
  const x = M[3], y = M[7], z = M[11];
  const r00 = M[0], r01 = M[1], r02 = M[2];
  const r10 = M[4], r11 = M[5], r12 = M[6];
  const r20 = M[8], r21 = M[9], r22 = M[10];

  const trace = r00 + r11 + r22;
  const cosTheta = Math.max(-1, Math.min(1, (trace - 1) / 2));
  const theta = Math.acos(cosTheta);

  let rx = 0, ry = 0, rz = 0;
  if (theta > 1e-6) {
    if (Math.abs(theta - PI) < 1e-4) {
      // 180 deg singularity fallback
      const xx = Math.max(0, (r00 + 1) / 2);
      const yy = Math.max(0, (r11 + 1) / 2);
      const zz = Math.max(0, (r22 + 1) / 2);
      let ax = Math.sqrt(xx), ay = Math.sqrt(yy), az = Math.sqrt(zz);
      if (ax >= ay && ax >= az) {
        if (r01 + r10 < 0) ay = -ay;
        if (r02 + r20 < 0) az = -az;
      } else if (ay >= az) {
        if (r01 + r10 < 0) ax = -ax;
        if (r12 + r21 < 0) az = -az;
      } else {
        if (r02 + r20 < 0) ax = -ax;
        if (r12 + r21 < 0) ay = -ay;
      }
      const norm = Math.sqrt(ax*ax + ay*ay + az*az) || 1;
      rx = (ax / norm) * theta;
      ry = (ay / norm) * theta;
      rz = (az / norm) * theta;
    } else {
      const denom = 2 * Math.sin(theta);
      rx = ((r21 - r12) / denom) * theta;
      ry = ((r02 - r20) / denom) * theta;
      rz = ((r10 - r01) / denom) * theta;
    }
  }
  return [x, y, z, rx, ry, rz];
}

// Compute 3x3 rotation matrix error vector (orientation delta in base frame)
function rotErrorVec(Rcurr, Rtarget) {
  // e = 0.5 * (c0 x t0 + c1 x t1 + c2 x t2)
  let ex = 0, ey = 0, ez = 0;
  for (let col = 0; col < 3; col++) {
    const cx = Rcurr[0 * 4 + col], cy = Rcurr[1 * 4 + col], cz = Rcurr[2 * 4 + col];
    const tx = Rtarget[0 * 4 + col], ty = Rtarget[1 * 4 + col], tz = Rtarget[2 * 4 + col];
    ex += cy * tz - cz * ty;
    ey += cz * tx - cx * tz;
    ez += cx * ty - cy * tx;
  }
  return [0.5 * ex, 0.5 * ey, 0.5 * ez];
}

/**
 * Forward Kinematics in UR base frame (Z-up, metres & radians).
 * Returns [x, y, z, rx, ry, rz].
 */
export function computeUR3eFK(joints, tcpOffset = null) {
  let T = matIdentity();
  for (let i = 0; i < 6; i++) {
    T = matMul(T, matDH(joints[i], UR3E_DH.d[i], UR3E_DH.a[i], UR3E_DH.alpha[i]));
  }
  if (tcpOffset) {
    const off = axisAngleToMat(
      tcpOffset.x || 0, tcpOffset.y || 0, tcpOffset.z || 0,
      tcpOffset.rx || 0, tcpOffset.ry || 0, tcpOffset.rz || 0
    );
    T = matMul(T, off);
  }
  return matToAxisAngle(T);
}

function fkMatrix(joints, tcpOffset = null) {
  let T = matIdentity();
  for (let i = 0; i < 6; i++) {
    T = matMul(T, matDH(joints[i], UR3E_DH.d[i], UR3E_DH.a[i], UR3E_DH.alpha[i]));
  }
  if (tcpOffset) {
    const off = axisAngleToMat(
      tcpOffset.x || 0, tcpOffset.y || 0, tcpOffset.z || 0,
      tcpOffset.rx || 0, tcpOffset.ry || 0, tcpOffset.rz || 0
    );
    T = matMul(T, off);
  }
  return T;
}

// Solve 6x6 linear system A * x = b via Gaussian elimination with partial pivoting
function solveLinear6(A, b) {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 6; col++) {
    let pivot = col;
    for (let r = col + 1; r < 6; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const div = M[col][col];
    if (Math.abs(div) < 1e-10) continue;
    for (let j = col; j <= 6; j++) M[col][j] /= div;
    for (let r = 0; r < 6; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= 6; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map(row => row[6]);
}

/**
 * Damped Least Squares (Levenberg-Marquardt) Inverse Kinematics from seed joints.
 * Great for Cartesian jogging and movel() in simulation.
 * Returns { joints: [6], converged: boolean, posErr: number }.
 */
export function solveUR3eIK(targetPose, seedJoints, tcpOffset = null, maxIter = 35) {
  const Ttarget = axisAngleToMat(
    targetPose[0], targetPose[1], targetPose[2],
    targetPose[3], targetPose[4], targetPose[5]
  );
  let q = [...seedJoints];
  const eps = 1e-5;
  const lambda = 0.02;

  for (let iter = 0; iter < maxIter; iter++) {
    const Tcurr = fkMatrix(q, tcpOffset);
    const dp = [Ttarget[3] - Tcurr[3], Ttarget[7] - Tcurr[7], Ttarget[11] - Tcurr[11]];
    const dr = rotErrorVec(Tcurr, Ttarget);
    const err = [...dp, ...dr];
    const posErr = Math.sqrt(dp[0]*dp[0] + dp[1]*dp[1] + dp[2]*dp[2]);
    const rotErr = Math.sqrt(dr[0]*dr[0] + dr[1]*dr[1] + dr[2]*dr[2]);
    if (posErr < 1e-4 && rotErr < 1e-3) {
      return { joints: q, converged: true, posErr };
    }

    // Numerical 6x6 Jacobian
    const J = Array.from({ length: 6 }, () => new Array(6).fill(0));
    for (let j = 0; j < 6; j++) {
      const qPert = [...q];
      qPert[j] += eps;
      const Tpert = fkMatrix(qPert, tcpOffset);
      J[0][j] = (Tpert[3] - Tcurr[3]) / eps;
      J[1][j] = (Tpert[7] - Tcurr[7]) / eps;
      J[2][j] = (Tpert[11] - Tcurr[11]) / eps;
      const drot = rotErrorVec(Tcurr, Tpert);
      J[3][j] = drot[0] / eps;
      J[4][j] = drot[1] / eps;
      J[5][j] = drot[2] / eps;
    }

    // Solve (J^T J + lambda^2 I) dq = J^T err
    const JTJ = Array.from({ length: 6 }, () => new Array(6).fill(0));
    const JTe = new Array(6).fill(0);
    for (let r = 0; r < 6; r++) {
      for (let k = 0; k < 6; k++) JTe[r] += J[k][r] * err[k];
      for (let c = 0; c < 6; c++) {
        let sum = 0;
        for (let k = 0; k < 6; k++) sum += J[k][r] * J[k][c];
        if (r === c) sum += lambda * lambda;
        JTJ[r][c] = sum;
      }
    }

    const dq = solveLinear6(JTJ, JTe);
    // Clamp step to keep motion smooth
    const maxStep = 0.25;
    let scale = 1.0;
    const maxDq = Math.max(...dq.map(Math.abs));
    if (maxDq > maxStep) scale = maxStep / maxDq;

    for (let j = 0; j < 6; j++) {
      q[j] = Math.max(-2 * PI, Math.min(2 * PI, q[j] + dq[j] * scale));
    }
  }

  const Tfinal = fkMatrix(q, tcpOffset);
  const dpF = [Ttarget[3] - Tfinal[3], Ttarget[7] - Tfinal[7], Ttarget[11] - Tfinal[11]];
  const posErr = Math.sqrt(dpF[0]*dpF[0] + dpF[1]*dpF[1] + dpF[2]*dpF[2]);
  return { joints: q, converged: posErr < 0.005, posErr };
}

// ── String & Argument Parsing Helpers ───────────────────────

/** Strip inline # comments outside string literals */
export function stripComment(line) {
  let inStr = false;
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inStr) {
      if (ch === '\\' && i + 1 < line.length) { i++; continue; }
      if (ch === quote) inStr = false;
    } else {
      if (ch === '"' || ch === "'") { inStr = true; quote = ch; }
      else if (ch === '#') return line.slice(0, i);
    }
  }
  return line;
}

/** Split comma-separated args respecting (), [], "", '' */
export function splitTopLevelArgs(argStr) {
  const args = [];
  let cur = '';
  let depth = 0;
  let inStr = false;
  let quote = '';
  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i];
    if (inStr) {
      cur += ch;
      if (ch === '\\' && i + 1 < argStr.length) { cur += argStr[++i]; continue; }
      if (ch === quote) inStr = false;
    } else {
      if (ch === '"' || ch === "'") { inStr = true; quote = ch; cur += ch; }
      else if (ch === '(' || ch === '[') { depth++; cur += ch; }
      else if (ch === ')' || ch === ']') { depth = Math.max(0, depth - 1); cur += ch; }
      else if (ch === ',' && depth === 0) { args.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
  }
  if (cur.trim() !== '') args.push(cur.trim());
  return args;
}

function checkBalancedDelimiters(codeLine) {
  let p = 0, b = 0, inStr = false, quote = '';
  for (let i = 0; i < codeLine.length; i++) {
    const ch = codeLine[i];
    if (inStr) {
      if (ch === '\\' && i + 1 < codeLine.length) { i++; continue; }
      if (ch === quote) inStr = false;
    } else {
      if (ch === '"' || ch === "'") { inStr = true; quote = ch; }
      else if (ch === '(') p++;
      else if (ch === ')') p--;
      else if (ch === '[') b++;
      else if (ch === ']') b--;
      if (p < 0) return 'Unexpected closing parenthesis ")"';
      if (b < 0) return 'Unexpected closing bracket "]"';
    }
  }
  if (inStr) return 'Unterminated string literal';
  if (p > 0) return 'Unclosed parenthesis "("';
  if (b > 0) return 'Unclosed bracket "["';
  return null;
}

// ── Program Parser & Validator ──────────────────────────────

/**
 * Parse a text-based URScript program into an AST, extracted poses, and diagnostics.
 * @param {string} text
 */
export function parseProgram(text) {
  const lines = (text || '').split(/\r?\n/);
  const errors = [];
  const warnings = [];
  const poses = [];
  let commandCount = 0;

  // Root block
  const rootBody = [];
  const stack = [{ kind: 'root', body: rootBody, line: 0 }];

  const currentBody = () => stack[stack.length - 1].body;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const raw = lines[idx];
    const clean = stripComment(raw).trim();
    if (!clean) continue;

    const delimErr = checkBalancedDelimiters(clean);
    if (delimErr) {
      errors.push({ line: lineNum, message: delimErr });
      continue;
    }

    // 1. Block closers / branch continuations
    if (clean === 'end') {
      if (stack.length <= 1) {
        errors.push({ line: lineNum, message: 'Unexpected "end" with no open block.' });
      } else {
        stack.pop();
      }
      continue;
    }

    const elifMatch = clean.match(/^elif\b(.*)$/);
    if (elifMatch) {
      const top = stack[stack.length - 1];
      if (!top || top.kind !== 'if') {
        errors.push({ line: lineNum, message: '"elif" must be inside an "if" block.' });
        continue;
      }
      let cond = elifMatch[1].trim();
      if (!cond.endsWith(':')) {
        errors.push({ line: lineNum, message: 'Expected ":" at end of "elif" condition.' });
        continue;
      }
      cond = cond.slice(0, -1).trim();
      const branchBody = [];
      top.node.branches.push({ condition: cond, body: branchBody, line: lineNum });
      top.body = branchBody;
      continue;
    }

    if (/^else\s*:$/.test(clean)) {
      const top = stack[stack.length - 1];
      if (!top || top.kind !== 'if') {
        errors.push({ line: lineNum, message: '"else:" must be inside an "if" block.' });
        continue;
      }
      const elseBody = [];
      top.node.branches.push({ condition: null, body: elseBody, line: lineNum });
      top.body = elseBody;
      continue;
    }

    // 2. Block openers: def, thread, if, while
    const defMatch = clean.match(/^(def|thread)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:$/);
    if (defMatch) {
      const [, kind, name, params] = defMatch;
      const body = [];
      const node = {
        type: kind, // 'def' | 'thread'
        name,
        params: params ? params.split(',').map(p => p.trim()).filter(Boolean) : [],
        body,
        line: lineNum
      };
      currentBody().push(node);
      stack.push({ kind, node, body, line: lineNum });
      continue;
    }

    const ifMatch = clean.match(/^if\b(.*)$/);
    if (ifMatch) {
      let rest = ifMatch[1].trim();
      if (!rest.endsWith(':')) {
        errors.push({ line: lineNum, message: 'Expected ":" at end of "if" condition.' });
        continue;
      }
      const cond = rest.slice(0, -1).trim();
      const firstBody = [];
      const node = {
        type: 'if',
        branches: [{ condition: cond, body: firstBody, line: lineNum }],
        line: lineNum
      };
      currentBody().push(node);
      stack.push({ kind: 'if', node, body: firstBody, line: lineNum });
      commandCount++;
      continue;
    }

    const whileMatch = clean.match(/^while\b(.*)$/);
    if (whileMatch) {
      let rest = whileMatch[1].trim();
      if (!rest.endsWith(':')) {
        errors.push({ line: lineNum, message: 'Expected ":" at end of "while" condition.' });
        continue;
      }
      const cond = rest.slice(0, -1).trim();
      const body = [];
      const node = { type: 'while', condition: cond, body, line: lineNum };
      currentBody().push(node);
      stack.push({ kind: 'while', node, body, line: lineNum });
      commandCount++;
      continue;
    }

    // 3. Single keywords: halt, break, continue, return, run
    if (clean === 'halt' || clean === 'halt()') {
      currentBody().push({ type: 'halt', line: lineNum });
      commandCount++;
      continue;
    }
    if (clean === 'break') {
      currentBody().push({ type: 'break', line: lineNum });
      commandCount++;
      continue;
    }
    if (clean === 'continue') {
      currentBody().push({ type: 'continue', line: lineNum });
      commandCount++;
      continue;
    }
    const retMatch = clean.match(/^return(?:\s+(.*))?$/);
    if (retMatch) {
      currentBody().push({ type: 'return', expr: retMatch[1] || null, line: lineNum });
      commandCount++;
      continue;
    }
    const runMatch = clean.match(/^run\s+([A-Za-z_]\w*)\s*\(\s*\)$/);
    if (runMatch) {
      currentBody().push({ type: 'run', name: runMatch[1], line: lineNum });
      commandCount++;
      continue;
    }

    // 4. Assignment: [global|local] var = expr
    const assignMatch = clean.match(/^(?:(global|local)\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*(.+)$/);
    if (assignMatch) {
      const [, scope, name, expr] = assignMatch;
      currentBody().push({ type: 'assign', scope: scope || null, name, expr, line: lineNum });

      // Check if it defines a pose array `[6 numbers]` or `p[6 numbers]`
      const poseMatch = expr.match(/^(p?)\[\s*([^\]]+)\s*\]$/);
      if (poseMatch) {
        const nums = poseMatch[2].split(',').map(v => Number(v.trim()));
        if (nums.length === 6 && nums.every(n => Number.isFinite(n))) {
          poses.push({
            name,
            kind: poseMatch[1] === 'p' ? 'C' : 'J',
            values: nums,
            line: lineNum
          });
        }
      }
      commandCount++;
      continue;
    }

    // 5. Function call: name(args...)
    const callMatch = clean.match(/^([A-Za-z_]\w*)\s*\((.*)\)$/);
    if (callMatch) {
      const [, name, argStr] = callMatch;
      const args = splitTopLevelArgs(argStr);
      currentBody().push({ type: 'call', name, args, rawArgs: argStr, line: lineNum });
      commandCount++;
      continue;
    }

    // Fallback: unrecognized statement
    errors.push({ line: lineNum, message: `Unrecognized syntax: "${clean}"` });
  }

  // Unclosed blocks
  while (stack.length > 1) {
    const unclosed = stack.pop();
    errors.push({ line: unclosed.line, message: `Unclosed "${unclosed.kind}" block (missing "end").` });
  }

  return {
    ast: rootBody,
    poses,
    errors,
    warnings,
    stats: {
      lines: lines.length,
      commands: commandCount,
      poses: poses.length
    }
  };
}

// ── URScript Compiler ───────────────────────────────────────

const HELPER_DEFS = {
  activate_gripper: (T) => [
    `${T}def activate_gripper():`,
    `${T}${T}socket_close("rq_srv")`,
    `${T}${T}socket_open("127.0.0.1", 63352, "rq_srv")`,
    `${T}${T}socket_send_string("SET ACT 1", "rq_srv")`,
    `${T}${T}socket_send_byte(10, "rq_srv")`,
    `${T}${T}sync()`,
    `${T}${T}socket_send_string("SET GTO 1", "rq_srv")`,
    `${T}${T}socket_send_byte(10, "rq_srv")`,
    `${T}${T}sync()`,
    `${T}${T}sleep(3.0)`,
    `${T}${T}socket_close("rq_srv")`,
    `${T}${T}textmsg("GRIPPER:ACTIVATED")`,
    `${T}end`
  ],
  open_gripper: (T) => [
    `${T}def open_gripper():`,
    `${T}${T}socket_open("127.0.0.1", 63352, "rq_srv")`,
    `${T}${T}socket_send_string("SET POS 0", "rq_srv")`,
    `${T}${T}socket_send_byte(10, "rq_srv")`,
    `${T}${T}sync()`,
    `${T}${T}socket_close("rq_srv")`,
    `${T}end`
  ],
  close_gripper: (T) => [
    `${T}def close_gripper():`,
    `${T}${T}socket_open("127.0.0.1", 63352, "rq_srv")`,
    `${T}${T}socket_send_string("SET POS 255", "rq_srv")`,
    `${T}${T}socket_send_byte(10, "rq_srv")`,
    `${T}${T}sync()`,
    `${T}${T}socket_close("rq_srv")`,
    `${T}end`
  ],
  read_gripper: (T) => [
    `${T}def read_gripper():`,
    `${T}${T}local _opened = socket_open("127.0.0.1", 63352, "rq_srv")`,
    `${T}${T}local _res = 0`,
    `${T}${T}if (_opened):`,
    `${T}${T}${T}socket_send_string("GET POS", "rq_srv")`,
    `${T}${T}${T}socket_send_byte(10, "rq_srv")`,
    `${T}${T}${T}local _raw = socket_read_string("rq_srv", timeout=0.3)`,
    `${T}${T}${T}socket_close("rq_srv")`,
    `${T}${T}${T}if (str_len(_raw) > 0):`,
    `${T}${T}${T}${T}if (str_at(_raw, 0) == "P"):`,
    `${T}${T}${T}${T}${T}_raw = str_sub(_raw, 4)`,
    `${T}${T}${T}${T}end`,
    `${T}${T}${T}${T}local _clean = ""`,
    `${T}${T}${T}${T}local _i = 0`,
    `${T}${T}${T}${T}while (_i < str_len(_raw)):`,
    `${T}${T}${T}${T}${T}local _ch = str_sub(_raw, _i, 1)`,
    `${T}${T}${T}${T}${T}if (_ch == "0" or _ch == "1" or _ch == "2" or _ch == "3" or _ch == "4" or _ch == "5" or _ch == "6" or _ch == "7" or _ch == "8" or _ch == "9"):`,
    `${T}${T}${T}${T}${T}${T}_clean = _clean + _ch`,
    `${T}${T}${T}${T}${T}else:`,
    `${T}${T}${T}${T}${T}${T}break`,
    `${T}${T}${T}${T}${T}end`,
    `${T}${T}${T}${T}${T}_i = _i + 1`,
    `${T}${T}${T}${T}end`,
    `${T}${T}${T}${T}if (str_len(_clean) > 0):`,
    `${T}${T}${T}${T}${T}_res = to_num(_clean)`,
    `${T}${T}${T}${T}end`,
    `${T}${T}${T}end`,
    `${T}${T}end`,
    `${T}${T}return _res`,
    `${T}end`
  ],
  guarded_move: (T) => [
    `${T}def guarded_move(_spd=0.02, _retract_mm=0.0):`,
    `${T}${T}while (True):`,
    `${T}${T}${T}local _sb = tool_contact()`,
    `${T}${T}${T}if (_sb <= 0):`,
    `${T}${T}${T}${T}speedl([0, 0, -_spd, 0, 0, 0], 0.5, t=get_steptime())`,
    `${T}${T}${T}else:`,
    `${T}${T}${T}${T}local _q = get_actual_joint_positions_history(_sb)`,
    `${T}${T}${T}${T}stopl(3.0)`,
    `${T}${T}${T}${T}local _cp = get_forward_kin(_q)`,
    `${T}${T}${T}${T}if (_retract_mm > 0):`,
    `${T}${T}${T}${T}${T}local _tp = pose_add(_cp, p[0.0, 0.0, _retract_mm / 1000.0, 0.0, 0.0, 0.0])`,
    `${T}${T}${T}${T}${T}movel(_tp, a=0.5, v=0.05)`,
    `${T}${T}${T}${T}else:`,
    `${T}${T}${T}${T}${T}movel(_cp, a=0.5, v=0.05)`,
    `${T}${T}${T}${T}end`,
    `${T}${T}${T}${T}break`,
    `${T}${T}${T}end`,
    `${T}${T}end`,
    `${T}end`
  ],
  _ui_popup: (T, relayIp) => [
    `${T}def _ui_popup(_msg):`,
    `${T}${T}socket_open("${relayIp}", 50000, "ui_socket")`,
    `${T}${T}socket_send_string(to_str(_msg), "ui_socket")`,
    `${T}${T}local _resp = ""`,
    `${T}${T}while (_resp != "continue"):`,
    `${T}${T}${T}_resp = socket_read_string("ui_socket", timeout=0)`,
    `${T}${T}${T}sleep(0.1)`,
    `${T}${T}end`,
    `${T}${T}socket_close("ui_socket")`,
    `${T}end`
  ],
  _ui_log: (T, relayIp) => [
    `${T}def _ui_log(_msg):`,
    `${T}${T}textmsg(_msg)`,
    `${T}${T}socket_open("${relayIp}", 50001, "log_sock")`,
    `${T}${T}socket_send_string(to_str(_msg), "log_sock")`,
    `${T}${T}socket_close("log_sock")`,
    `${T}end`
  ]
};

/**
 * Compile user's text program into full robot-ready URScript (Port 30002).
 * Preserves user's URScript while injecting any shorthand helper defs and defaults.
 */
export function compileToURScript(text, globalSettings = {}, relayIp = '169.254.110.37', speedMultiplier = 1.0) {
  const T = '    ';
  const rawLines = (text || '').split(/\r?\n/);

  // Detect whether the user already wrote a top-level `def master_program():`
  const hasMasterDef = rawLines.some(l => /^\s*def\s+master_program\s*\(\s*\)\s*:/.test(l));
  const definesHelper = (fn) => rawLines.some(l => new RegExp(`^\\s*def\\s+${fn}\\s*\\(`).test(l));
  const usesHelper = (fn) => rawLines.some(l => {
    const c = stripComment(l);
    return new RegExp(`\\b${fn}\\s*\\(`).test(c) && !new RegExp(`^\\s*def\\s+${fn}\\b`).test(c);
  });

  const usesMasterClock = rawLines.some(l => /\b_master_clock\b/.test(stripComment(l)));
  const usesTcpInCode   = rawLines.some(l => /\bset_tcp\s*\(/.test(stripComment(l)));
  const usesPayloadCode = rawLines.some(l => /\bset_payload\s*\(/.test(stripComment(l)));

  const js = ((globalSettings.js ?? 1.05) * speedMultiplier).toFixed(4);
  const ja = ((globalSettings.ja ?? 1.40) * speedMultiplier).toFixed(4);
  const ls = ((globalSettings.ls ?? 0.25) * speedMultiplier).toFixed(4);
  const la = ((globalSettings.la ?? 1.20) * speedMultiplier).toFixed(4);
  const br = (globalSettings.br ?? 0.0);

  // Transform user lines:
  // - rewrite popup(...) -> _ui_popup(...) if relayIp is set
  // - rewrite textmsg(x) -> _ui_log(x) when single-arg and relayIp is set
  // - scale user-defined JOINT_SPEED / JOINT_ACCEL / LINEAR_SPEED / LINEAR_ACCEL if speedMultiplier !== 1.0
  let needUiPopup = false;
  let needUiLog = false;

  const transformedLines = rawLines.map(line => {
    let out = line;
    const stripped = stripComment(line);
    if (!stripped.trim()) return out;

    if (relayIp && /\bpopup\s*\(/.test(stripped) && !definesHelper('popup')) {
      out = out.replace(/\bpopup\s*\(/g, '_ui_popup(');
      needUiPopup = true;
    }
    // Forward single-arg textmsg("...") to relay log server too
    const tmMatch = out.match(/^(\s*)textmsg\s*\(([^,)]+)\)\s*(#.*)?$/);
    if (relayIp && tmMatch && !definesHelper('textmsg')) {
      out = `${tmMatch[1]}_ui_log(${tmMatch[2].trim()})${tmMatch[3] ? ' ' + tmMatch[3] : ''}`;
      needUiLog = true;
    }

    if (speedMultiplier !== 1.0) {
      out = out.replace(
        /^(\s*(?:global\s+)?)(JOINT_SPEED|JOINT_ACCEL|LINEAR_SPEED|LINEAR_ACCEL)(\s*=\s*)([0-9.]+)(.*)$/,
        (_, pre, k, eq, val, rest) => `${pre}${k}${eq}${(parseFloat(val) * speedMultiplier).toFixed(4)}${rest}`
      );
    }
    return out;
  });

  // Collect needed helper definitions
  const helpersToInject = [];
  for (const fn of ['activate_gripper', 'open_gripper', 'close_gripper', 'read_gripper', 'guarded_move']) {
    if (usesHelper(fn) && !definesHelper(fn)) {
      helpersToInject.push(...HELPER_DEFS[fn](T));
    }
  }
  if (needUiPopup && !definesHelper('_ui_popup')) {
    helpersToInject.push(...HELPER_DEFS._ui_popup(T, relayIp));
  }
  if (needUiLog && !definesHelper('_ui_log')) {
    helpersToInject.push(...HELPER_DEFS._ui_log(T, relayIp));
  }

  if (hasMasterDef) {
    // Inject helpers right after `def master_program():`
    const out = [];
    let injected = false;
    for (const l of transformedLines) {
      out.push(l);
      if (!injected && /^\s*def\s+master_program\s*\(\s*\)\s*:/.test(l)) {
        out.push(...helpersToInject);
        injected = true;
      }
    }
    return out.join('\n') + '\n';
  }

  const L = [];
  L.push('def master_program():');
  L.push(`${T}# Motion defaults (overridden if defined in script)`);
  L.push(`${T}global JOINT_SPEED  = ${js}`);
  L.push(`${T}global JOINT_ACCEL  = ${ja}`);
  L.push(`${T}global LINEAR_SPEED = ${ls}`);
  L.push(`${T}global LINEAR_ACCEL = ${la}`);
  L.push(`${T}global BLEND_RADIUS = ${br}`);
  L.push('');

  const hasTcpOffset = globalSettings.tcpX || globalSettings.tcpY || globalSettings.tcpZ ||
    globalSettings.tcpRx || globalSettings.tcpRy || globalSettings.tcpRz;
  if (!usesTcpInCode && hasTcpOffset) {
    L.push(`${T}set_tcp(p[${globalSettings.tcpX},${globalSettings.tcpY},${globalSettings.tcpZ},${globalSettings.tcpRx},${globalSettings.tcpRy},${globalSettings.tcpRz}])`);
  }
  if (!usesPayloadCode && globalSettings.plW !== undefined) {
    L.push(`${T}set_payload(${globalSettings.plW}, [${globalSettings.plX ?? 0}, ${globalSettings.plY ?? 0}, ${globalSettings.plZ ?? 0.06}])`);
  }

  if (usesMasterClock) {
    L.push(`${T}global _master_clock = 0.0`);
    L.push(`${T}thread _clock_thread():`);
    L.push(`${T}${T}while True:`);
    L.push(`${T}${T}${T}_master_clock = _master_clock + get_steptime()`);
    L.push(`${T}${T}${T}sync()`);
    L.push(`${T}${T}end`);
    L.push(`${T}end`);
    L.push(`${T}run _clock_thread()`);
  }

  if (helpersToInject.length) {
    L.push('');
    L.push(`${T}# Built-in pendant helpers`);
    L.push(...helpersToInject);
  }

  L.push('');
  L.push(`${T}# User program`);
  for (const l of transformedLines) {
    L.push(l ? `${T}${l}` : '');
  }

  L.push('');
  L.push(`${T}socket_close("rq_srv")`);
  L.push(`${T}textmsg("=== Program Complete ===")`);
  L.push('end');
  L.push('master_program()');
  return L.join('\n') + '\n';
}

// ── Syntax Highlighting ─────────────────────────────────────

const KW_RE  = /\b(def|end|if|elif|else|while|global|local|return|True|False|not|and|or|break|continue|sync|thread|run|halt)\b/g;
const FN_RE  = /\b(movej|movel|movec|sleep|textmsg|popup|set_tcp|set_payload|set_digital_out|get_digital_in|set_gravity|zero_ftsensor|activate_gripper|open_gripper|close_gripper|read_gripper|guarded_move|stopl|speedl|speedj|stopj|freedrive_mode|get_forward_kin|pose_add|master_program)\b/g;
const NUM_RE = /(?<![A-Za-z0-9_])(-?\d+\.?\d*)(?![A-Za-z0-9_])/g;

export function highlightURScript(code) {
  return (code || '').split(/\r?\n/).map(line => {
    // Split comment outside quotes
    let codePart = line;
    let commentPart = '';
    let inStr = false, quote = '';
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inStr) {
        if (ch === '\\' && i + 1 < line.length) { i++; continue; }
        if (ch === quote) inStr = false;
      } else {
        if (ch === '"' || ch === "'") { inStr = true; quote = ch; }
        else if (ch === '#') { codePart = line.slice(0, i); commentPart = line.slice(i); break; }
      }
    }

    const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    let c = esc(codePart);

    // Protect string literals with placeholders
    const strings = [];
    c = c.replace(/(&quot;|"|')([^]*?)\1/g, (m) => {
      const idx = strings.push(`<span class="c-str">${m}</span>`) - 1;
      return `\x00STR${idx}\x00`;
    });

    // Highlight pose prefix `p[`
    c = c.replace(/\bp\[/g, '<span class="c-kw">p</span>[');
    c = c.replace(NUM_RE, m => `<span class="c-num">${m}</span>`);
    c = c.replace(KW_RE, m => `<span class="c-kw">${m}</span>`);
    c = c.replace(FN_RE, m => `<span class="c-fn">${m}</span>`);
    c = c.replace(/\x00STR(\d+)\x00/g, (_, i) => strings[+i]);

    if (commentPart) {
      c += `<span class="c-cm">${esc(commentPart)}</span>`;
    }
    return c;
  }).join('\n');
}

/**
 * Extract planned 3D TCP waypoints (in UR base frame) from movej/movel/movec calls.
 */
export function extractProgramWaypoints(text, tcpOffset = null) {
  const parsed = parseProgram(text);
  const poseMap = {};
  for (const p of parsed.poses) {
    poseMap[p.name] = p;
  }

  const waypoints = [];

  function resolveArgToXYZ(argStr) {
    if (!argStr) return null;
    const s = argStr.trim();
    if (poseMap[s]) {
      const p = poseMap[s];
      if (p.kind === 'C') return [p.values[0], p.values[1], p.values[2]];
      const fk = computeUR3eFK(p.values, tcpOffset);
      return [fk[0], fk[1], fk[2]];
    }
    const pm = s.match(/^(p?)\[\s*([^\]]+)\s*\]$/);
    if (pm) {
      const vals = pm[2].split(',').map(v => Number(v.trim()));
      if (vals.length === 6 && vals.every(Number.isFinite)) {
        if (pm[1] === 'p') return [vals[0], vals[1], vals[2]];
        const fk = computeUR3eFK(vals, tcpOffset);
        return [fk[0], fk[1], fk[2]];
      }
    }
    return null;
  }

  function walk(stmts) {
    for (const n of stmts) {
      if (n.type === 'call') {
        if ((n.name === 'movej' || n.name === 'movel') && n.args[0]) {
          const xyz = resolveArgToXYZ(n.args[0]);
          if (xyz) waypoints.push({ xyz, kind: n.name, line: n.line, label: n.args[0].trim() });
        } else if (n.name === 'movec') {
          const xyzVia = resolveArgToXYZ(n.args[0]);
          const xyzTo  = resolveArgToXYZ(n.args[1]);
          if (xyzVia) waypoints.push({ xyz: xyzVia, kind: 'movec-via', line: n.line, label: n.args[0]?.trim() });
          if (xyzTo)  waypoints.push({ xyz: xyzTo,  kind: 'movec-to',  line: n.line, label: n.args[1]?.trim() });
        }
      } else if (n.type === 'if') {
        n.branches.forEach(b => walk(b.body));
      } else if (n.type === 'while' || n.type === 'def' || n.type === 'thread') {
        walk(n.body);
      }
    }
  }

  walk(parsed.ast);
  return waypoints;
}
