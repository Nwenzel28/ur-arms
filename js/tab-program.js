// ═══════════════════════════════════════════════════════════
// TAB-PROGRAM — Text-based URScript Code Editor + Local File I/O
// ═══════════════════════════════════════════════════════════
import {
  programText, setProgramText,
  programFileName, programFileHandle, programDirty, programLastDiskMtime,
  setProgramFileMeta, DEFAULT_PROGRAM_TEXT, HOME_JOINTS,
  globalSettings, getRelayIp, getCurrentJoints, getCurrentTcp
} from './state.js';
import {
  parseProgram, compileToURScript, highlightURScript,
  extractProgramWaypoints, solveUR3eIK
} from './urscript-engine.js';
import { setPathWaypoints, showPreview, hidePreview } from './viewer3d.js';

let _autoReloadTimer = null;
let _autoReloadEnabled = false;
let _folderHandle = null;
let _folderFiles = []; // [{ name, handle }]

function getTcpOffset() {
  return {
    x: globalSettings.tcpX || 0, y: globalSettings.tcpY || 0, z: globalSettings.tcpZ || 0,
    rx: globalSettings.tcpRx || 0, ry: globalSettings.tcpRy || 0, rz: globalSettings.tcpRz || 0
  };
}

export function updatePathPreview() {
  try {
    const waypoints = extractProgramWaypoints(programText, getTcpOffset());
    setPathWaypoints(waypoints);
  } catch {}
}

export function buildCode(speedMult = 1.0) {
  return compileToURScript(programText, globalSettings, getRelayIp(), speedMult);
}

export function refreshCode() {
  syncEditorFromState();
  updateDiagnostics();
  renderDetectedPoses();
  updatePathPreview();
  window.dispatchEvent(new CustomEvent('program-changed'));
}

export function insertTextAtCursor(snippet, { focus = true } = {}) {
  const ta = document.getElementById('code-editor');
  if (!ta) {
    setProgramText(programText + '\n' + snippet);
    refreshCode();
    return;
  }

  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  const before = ta.value.slice(0, start);
  const after = ta.value.slice(end);

  // Add leading newline if inserting mid-line with existing text
  const needsPrefixNl = before.length > 0 && !before.endsWith('\n') && snippet.includes('\n');
  const insertStr = (needsPrefixNl ? '\n' : '') + snippet;

  ta.value = before + insertStr + after;
  const nextPos = start + insertStr.length;
  ta.selectionStart = ta.selectionEnd = nextPos;

  setProgramText(ta.value, { markDirty: true });
  renderHighlightAndGutter();
  updateFileBadge();
  updateDiagnostics();
  renderDetectedPoses();
  window.dispatchEvent(new CustomEvent('program-changed'));
  if (focus) ta.focus();
}

export function insertPoseIntoProgram(poseName, joints, tcp) {
  const cleanName = (poseName || 'POSE_1')
    .toUpperCase()
    .replace(/\s+/g, '_')
    .replace(/[^A-Z0-9_]/g, '') || 'POSE_1';

  const jStr = joints.map(v => Number(v).toFixed(4)).join(', ');
  const cStr = tcp.map(v => Number(v).toFixed(4)).join(', ');
  const block = `${cleanName}_J = [${jStr}]\n${cleanName}_C = p[${cStr}]\n`;

  // Try to insert right after existing pose definitions or at cursor
  const ta = document.getElementById('code-editor');
  const lines = programText.split(/\r?\n/);
  let insertLineIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^[A-Za-z_]\w*_[JC]\s*=/.test(lines[i].trim())) {
      insertLineIdx = i;
    }
  }

  if (insertLineIdx >= 0) {
    lines.splice(insertLineIdx + 1, 0, block.trimEnd());
    const nextText = lines.join('\n');
    setProgramText(nextText, { markDirty: true });
    if (ta) ta.value = nextText;
    refreshCode();
  } else {
    insertTextAtCursor(block, { focus: false });
  }
  return cleanName;
}

// ── Editor Highlight + Line Gutter Sync ─────────────────────

function syncEditorFromState() {
  const ta = document.getElementById('code-editor');
  if (ta && ta.value !== programText) {
    ta.value = programText;
  }
  renderHighlightAndGutter();
  updateFileBadge();
}

function renderHighlightAndGutter() {
  const ta = document.getElementById('code-editor');
  const pre = document.getElementById('code-highlight');
  const gutter = document.getElementById('code-gutter');
  if (!ta || !pre || !gutter) return;

  const val = ta.value;
  // Trailing newline ensures last empty line matches textarea height
  pre.innerHTML = highlightURScript(val) + '\n';

  const lineCount = val.split(/\r?\n/).length;
  let nums = '';
  for (let i = 1; i <= lineCount; i++) nums += i + '\n';
  gutter.textContent = nums;
  syncScroll();
}

function syncScroll() {
  const ta = document.getElementById('code-editor');
  const pre = document.getElementById('code-highlight');
  const gutter = document.getElementById('code-gutter');
  if (!ta || !pre || !gutter) return;
  pre.scrollTop = ta.scrollTop;
  pre.scrollLeft = ta.scrollLeft;
  gutter.scrollTop = ta.scrollTop;
}

function updateCursorPos() {
  const ta = document.getElementById('code-editor');
  const el = document.getElementById('editor-cursor-pos');
  if (!ta || !el) return;
  const pos = ta.selectionStart || 0;
  const upto = ta.value.slice(0, pos).split(/\r?\n/);
  const ln = upto.length;
  const col = upto[upto.length - 1].length + 1;
  el.textContent = `Ln ${ln}, Col ${col}`;
}

function updateFileBadge() {
  const nameEl = document.getElementById('editor-filename');
  const dirtyEl = document.getElementById('editor-dirty-badge');
  const reloadBtn = document.getElementById('btn-file-reload');
  if (nameEl) nameEl.textContent = programFileName;
  if (dirtyEl) {
    dirtyEl.textContent = programDirty ? '● Unsaved' : (programFileHandle ? '✓ Linked to disk' : 'Local draft');
    dirtyEl.style.color = programDirty ? '#f59e0b' : (programFileHandle ? 'var(--gn)' : 'var(--tx3)');
  }
  if (reloadBtn) {
    reloadBtn.disabled = !programFileHandle;
    reloadBtn.title = programFileHandle
      ? 'Reload file from disk (picks up external AI edits)'
      : 'Open or Save a file with File Picker to link it on disk';
  }
}

function updateDiagnostics() {
  const statusEl = document.getElementById('editor-diagnostics');
  if (!statusEl) return;

  const parsed = parseProgram(programText);
  if (parsed.errors.length > 0) {
    const first = parsed.errors[0];
    statusEl.innerHTML = `<span style="color:var(--rd);cursor:pointer;" onclick="window._prog.jumpToLine(${first.line})">✕ Line ${first.line}: ${escapeHtml(first.message)}${parsed.errors.length > 1 ? ` (+${parsed.errors.length - 1} more)` : ''}</span>`;
  } else {
    statusEl.innerHTML = `<span style="color:var(--gn);">✓ Syntax OK</span> <span style="color:var(--tx3);margin-left:8px;">${parsed.stats.lines} lines · ${parsed.stats.poses} poses · ${parsed.stats.commands} commands</span>`;
  }
}

function renderDetectedPoses() {
  const list = document.getElementById('detected-poses-list');
  if (!list) return;
  const parsed = parseProgram(programText);
  if (parsed.poses.length === 0) {
    list.innerHTML = `<div style="color:var(--tx3);font-size:11px;">No poses found yet. Capture one from <strong>Robot State</strong> or define <code>NAME_J = [...]</code>.</div>`;
    return;
  }

  list.innerHTML = parsed.poses.map(p => {
    const cmd = p.kind === 'C' ? `movel(${p.name})` : `movej(${p.name})`;
    const preview = p.values.slice(0, 3).map(v => v.toFixed(2)).join(', ');
    return `
      <div class="pose-chip-row"
        onmouseenter="window._prog.previewPose('${escapeHtml(p.name)}')"
        onmouseleave="window._prog.clearPreview()">
        <div class="pose-chip-info" onclick="window._prog.jumpToLine(${p.line})" title="Jump to line ${p.line}">
          <span class="pose-chip-name">${escapeHtml(p.name)}</span>
          <span class="pose-chip-meta">${p.kind === 'C' ? 'Cartesian' : 'Joint'} (${preview}…) · L${p.line}</span>
        </div>
        <button class="btn btn-sm btn-ghost" style="font-size:10px;padding:2px 6px;" onclick="window._prog.insertSnippet('${cmd}')" title="Insert ${cmd}">+ Move</button>
      </div>
    `;
  }).join('');
}

export function previewPoseByName(name) {
  const parsed = parseProgram(programText);
  const p = parsed.poses.find(x => x.name === name);
  if (!p) return;
  if (p.kind === 'J') {
    showPreview(p.values);
  } else {
    const seed = getCurrentJoints() || HOME_JOINTS;
    const sol = solveUR3eIK(p.values, seed, getTcpOffset(), 30);
    showPreview(sol.joints);
  }
}

export function clearPosePreview() {
  hidePreview();
}

export function jumpToLine(lineNum) {
  const ta = document.getElementById('code-editor');
  if (!ta) return;
  const lines = ta.value.split(/\r?\n/);
  const targetIdx = Math.max(0, Math.min(lines.length - 1, lineNum - 1));
  let charOffset = 0;
  for (let i = 0; i < targetIdx; i++) charOffset += lines[i].length + 1;
  ta.focus();
  ta.setSelectionRange(charOffset, charOffset + lines[targetIdx].length);
  const lineHeight = 20.8;
  ta.scrollTop = Math.max(0, targetIdx * lineHeight - ta.clientHeight / 3);
  syncScroll();
  updateCursorPos();
}

// ── File I/O (File System Access API + Fallback) ────────────

export function newFile() {
  if (programDirty && !confirm('Discard unsaved changes and start a new program?')) return;
  setProgramFileMeta({ name: 'program.urscript', handle: null, dirty: false, mtime: 0 });
  setProgramText(DEFAULT_PROGRAM_TEXT, { markDirty: false });
  refreshCode();
}

export async function openFile() {
  if (window.showOpenFilePicker) {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{
          description: 'URScript Program Files',
          accept: { 'text/plain': ['.urscript', '.script', '.txt'] }
        }],
        multiple: false
      });
      const file = await handle.getFile();
      const text = await file.text();
      setProgramFileMeta({ name: file.name, handle, dirty: false, mtime: file.lastModified });
      setProgramText(text, { markDirty: false });
      refreshCode();
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  // Fallback for Safari/Firefox
  const inp = document.getElementById('file-open-fallback');
  if (inp) inp.click();
}

export function handleFallbackOpen(input) {
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    setProgramFileMeta({ name: file.name, handle: null, dirty: false, mtime: file.lastModified });
    setProgramText(String(e.target.result || ''), { markDirty: false });
    refreshCode();
  };
  reader.readAsText(file);
  input.value = '';
}

export async function saveFile() {
  if (programFileHandle) {
    try {
      const writable = await programFileHandle.createWritable();
      await writable.write(programText);
      await writable.close();
      const file = await programFileHandle.getFile();
      setProgramFileMeta({ dirty: false, mtime: file.lastModified });
      updateFileBadge();
      flashSaveButton('✓ Saved');
      return;
    } catch (err) {
      console.warn('Direct file write failed, falling back to Save As:', err);
    }
  }
  await saveFileAs();
}

export async function saveFileAs() {
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: programFileName || 'program.urscript',
        types: [{
          description: 'URScript Program Files',
          accept: { 'text/plain': ['.urscript', '.script', '.txt'] }
        }]
      });
      const writable = await handle.createWritable();
      await writable.write(programText);
      await writable.close();
      const file = await handle.getFile();
      setProgramFileMeta({ name: file.name, handle, dirty: false, mtime: file.lastModified });
      updateFileBadge();
      flashSaveButton('✓ Saved');
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }

  // Fallback browser download
  const name = prompt('Filename to save:', programFileName || 'program.urscript');
  if (!name) return;
  const blob = new Blob([programText], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
  setProgramFileMeta({ name, dirty: false });
  updateFileBadge();
  flashSaveButton('↓ Downloaded');
}

export async function reloadFromDisk(silent = false) {
  if (!programFileHandle) return;
  try {
    const file = await programFileHandle.getFile();
    const text = await file.text();
    if (silent && text === programText) return;
    if (!silent && programDirty && !confirm('Overwrite your unsaved editor edits with the version on disk?')) return;
    setProgramFileMeta({ mtime: file.lastModified, dirty: false });
    setProgramText(text, { markDirty: false });
    refreshCode();
    flashReloadButton('↻ Reloaded');
  } catch (err) {
    if (!silent) alert('Could not reload file from disk: ' + err.message);
  }
}

export function toggleAutoReload(enabled) {
  _autoReloadEnabled = enabled;
  if (_autoReloadTimer) {
    clearInterval(_autoReloadTimer);
    _autoReloadTimer = null;
  }
  if (enabled) {
    _autoReloadTimer = setInterval(async () => {
      if (!programFileHandle || programDirty) return;
      try {
        const file = await programFileHandle.getFile();
        if (file.lastModified > programLastDiskMtime) {
          await reloadFromDisk(true);
        }
      } catch {}
    }, 1200);
  }
}

function flashSaveButton(label) {
  const btn = document.getElementById('btn-file-save');
  if (!btn) return;
  const orig = btn.textContent;
  btn.textContent = label;
  btn.style.color = 'var(--gn)';
  setTimeout(() => { btn.textContent = orig; btn.style.color = ''; }, 1600);
}

function flashReloadButton(label) {
  const btn = document.getElementById('btn-file-reload');
  if (!btn) return;
  const orig = btn.textContent;
  btn.textContent = label;
  btn.style.color = 'var(--ac)';
  setTimeout(() => { btn.textContent = orig; btn.style.color = ''; }, 1600);
}

// ── Compiled URScript Preview ───────────────────────────────

export function toggleCompiledPreview() {
  const modal = document.getElementById('compiled-preview-modal');
  const pre = document.getElementById('compiled-preview-code');
  if (!modal || !pre) return;
  const show = modal.style.display !== 'flex';
  if (show) {
    pre.innerHTML = highlightURScript(buildCode());
    modal.style.display = 'flex';
  } else {
    modal.style.display = 'none';
  }
}

// ── Copy AI Prompt / Spec ───────────────────────────────────

export async function copyAiPrompt() {
  const j = getCurrentJoints();
  const c = getCurrentTcp();
  const poseCtx = (j && c)
    ? `Current Robot/Sim Pose:\n- Joints (rad): [${j.map(v => v.toFixed(4)).join(', ')}]\n- Cartesian (m, rad): p[${c.map(v => v.toFixed(4)).join(', ')}]`
    : 'Current Robot/Sim Pose: unavailable';

  const promptText = `You are writing a robot program in URScript for my UR3e arm with a Robotiq 2F-85 gripper.
Please output clean URScript using these conventions (compatible with my UR3e Web Pendant):

Supported Pose & Motion Defaults:
- JOINT_SPEED = 1.05, JOINT_ACCEL = 1.4, LINEAR_SPEED = 0.25, LINEAR_ACCEL = 1.2, BLEND_RADIUS = 0.0
- Define joint poses as: NAME_J = [j0, j1, j2, j3, j4, j5] (radians)
- Define Cartesian poses as: NAME_C = p[x, y, z, rx, ry, rz] (metres, axis-angle radians)
- Motion: movej(POSE_J, a=JOINT_ACCEL, v=JOINT_SPEED, r=BLEND_RADIUS), movel(POSE_C, a=LINEAR_ACCEL, v=LINEAR_SPEED, r=BLEND_RADIUS), movec(VIA_C, TO_C, a=LINEAR_ACCEL, v=LINEAR_SPEED)

Built-in Gripper & Pendant Helpers:
- activate_gripper()
- open_gripper()
- close_gripper()
- pos = read_gripper()   # returns 0..255
- guarded_move(speed_mps, retract_mm)
- sleep(seconds)
- textmsg("log message")
- popup("operator message")
- set_digital_out(port, True/False)
- Control flow uses URScript syntax with ":" and "end" (if ...: / elif ...: / else: / end, while ...: / end, halt)

${poseCtx}

Current program file (${programFileName}):
\`\`\`
${programText}
\`\`\`
`;

  try {
    await navigator.clipboard.writeText(promptText);
    const btn = document.getElementById('btn-copy-ai-prompt');
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = '✓ Copied AI Guide!';
      setTimeout(() => { btn.textContent = orig; }, 1800);
    }
  } catch {
    alert('Could not copy to clipboard.');
  }
}

// ── Send directly to robot ──────────────────────────────────

export async function sendToRobot() {
  const { RELAY, setDot } = await import('./network.js');
  const ip = document.getElementById('robot-ip')?.value.trim();
  if (!ip) { alert('Enter the robot IP address first.'); return; }
  const btn = document.getElementById('btn-send-program');
  if (btn) { btn.textContent = 'Sending…'; btn.disabled = true; }
  setDot('sending');
  try {
    const res = await fetch(RELAY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, code: buildCode() })
    });
    const data = await res.json();
    if (data.ok) {
      setDot('ok');
      if (btn) { btn.textContent = '✓ Sent!'; btn.style.background = 'var(--gn)'; }
      setTimeout(() => { if (btn) { btn.textContent = 'Send to Robot ▶'; btn.style.background = ''; btn.disabled = false; } }, 2200);
    } else {
      throw new Error(data.error || 'Robot rejected the script');
    }
  } catch (e) {
    setDot('err');
    if (btn) { btn.textContent = '✕ Failed'; btn.style.background = 'var(--rd)'; }
    alert(`Failed to send:\n${e.message}`);
    setTimeout(() => { if (btn) { btn.textContent = 'Send to Robot ▶'; btn.style.background = ''; btn.disabled = false; } }, 2200);
  }
}

// ── Editor Initialization & Keyboard Ergonomics ─────────────

export function initProgramTab() {
  const ta = document.getElementById('code-editor');
  if (ta) {
    ta.value = programText;
    renderHighlightAndGutter();
    updateFileBadge();
    updateDiagnostics();
    renderDetectedPoses();
    updateCursorPos();

    ta.addEventListener('input', () => {
      setProgramText(ta.value, { markDirty: true });
      renderHighlightAndGutter();
      updateFileBadge();
      updateDiagnostics();
      renderDetectedPoses();
      updatePathPreview();
      updateCursorPos();
      window.dispatchEvent(new CustomEvent('program-changed'));
    });

    ta.addEventListener('scroll', syncScroll);
    ta.addEventListener('click', updateCursorPos);
    ta.addEventListener('keyup', updateCursorPos);

    ta.addEventListener('keydown', (e) => {
      // Cmd/Ctrl + S -> Save file
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveFile();
        return;
      }

      // Cmd/Ctrl + / -> Toggle # comment
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault();
        toggleLineComment(ta);
        return;
      }

      // Tab -> 4 spaces (or Shift+Tab unindent)
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        if (!e.shiftKey && start === end) {
          insertTextAtCursor('    ');
        } else {
          indentSelection(ta, !e.shiftKey);
        }
        return;
      }

      // Enter -> preserve indentation (+4 spaces after :)
      if (e.key === 'Enter') {
        e.preventDefault();
        const pos = ta.selectionStart;
        const before = ta.value.slice(0, pos);
        const lineStart = before.lastIndexOf('\n') + 1;
        const currentLine = before.slice(lineStart);
        const indentMatch = currentLine.match(/^(\s*)/);
        let indent = indentMatch ? indentMatch[1] : '';
        if (currentLine.trimEnd().endsWith(':')) indent += '    ';
        insertTextAtCursor('\n' + indent);
      }
    });
  }

  // Snippets palette click
  document.getElementById('snippet-palette')?.addEventListener('click', e => {
    const btn = e.target.closest('button[data-snippet]');
    if (!btn) return;
    const raw = btn.dataset.snippet.replace(/\\n/g, '\n');
    insertTextAtCursor(raw);
  });

  // File toolbar wiring
  document.getElementById('btn-file-new')?.addEventListener('click', newFile);
  document.getElementById('btn-file-open')?.addEventListener('click', openFile);
  document.getElementById('btn-open-folder')?.addEventListener('click', openFolder);
  document.getElementById('btn-folder-new-file')?.addEventListener('click', createNewFileInFolder);
  document.getElementById('file-open-fallback')?.addEventListener('change', e => handleFallbackOpen(e.target));
  document.getElementById('btn-file-save')?.addEventListener('click', saveFile);
  document.getElementById('btn-file-save-as')?.addEventListener('click', saveFileAs);
  document.getElementById('btn-file-reload')?.addEventListener('click', () => reloadFromDisk(false));
  document.getElementById('chk-auto-reload')?.addEventListener('change', e => toggleAutoReload(e.target.checked));
  document.getElementById('btn-compiled-preview')?.addEventListener('click', toggleCompiledPreview);
  document.getElementById('btn-close-compiled')?.addEventListener('click', toggleCompiledPreview);
  document.getElementById('btn-send-program')?.addEventListener('click', sendToRobot);
  document.getElementById('btn-copy-ai-prompt')?.addEventListener('click', copyAiPrompt);
}

function toggleLineComment(ta) {
  const val = ta.value;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const lineStart = val.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = val.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = val.length;

  const block = val.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const allCommented = lines.every(l => l.trim() === '' || l.trimStart().startsWith('#'));

  const updated = lines.map(l => {
    if (l.trim() === '') return l;
    if (allCommented) return l.replace(/^(\s*)#\s?/, '$1');
    return l.replace(/^(\s*)/, '$1# ');
  }).join('\n');

  ta.value = val.slice(0, lineStart) + updated + val.slice(lineEnd);
  ta.setSelectionRange(lineStart, lineStart + updated.length);
  setProgramText(ta.value, { markDirty: true });
  renderHighlightAndGutter();
  updateFileBadge();
  updateDiagnostics();
  renderDetectedPoses();
}

function indentSelection(ta, indent) {
  const val = ta.value;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const lineStart = val.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = val.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = val.length;

  const lines = val.slice(lineStart, lineEnd).split('\n');
  const updated = lines.map(l => {
    if (indent) return '    ' + l;
    return l.replace(/^ {1,4}/, '');
  }).join('\n');

  ta.value = val.slice(0, lineStart) + updated + val.slice(lineEnd);
  ta.setSelectionRange(lineStart, lineStart + updated.length);
  setProgramText(ta.value, { markDirty: true });
  renderHighlightAndGutter();
  updateFileBadge();
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function openFolder() {
  if (!window.showDirectoryPicker) {
    alert('Folder browsing requires a Chromium-based browser (Chrome, Edge, Arc). Use "Open File…" instead.');
    return;
  }
  try {
    _folderHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await refreshFolderFiles();
  } catch (err) {
    if (err.name !== 'AbortError') alert('Could not open folder: ' + err.message);
  }
}

async function refreshFolderFiles() {
  if (!_folderHandle) return;
  const files = [];
  for await (const entry of _folderHandle.values()) {
    if (entry.kind === 'file' && /\.(urscript|script|txt)$/i.test(entry.name)) {
      files.push({ name: entry.name, handle: entry });
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  _folderFiles = files;

  const card = document.getElementById('workspace-files-card');
  const title = document.getElementById('workspace-folder-name');
  const list = document.getElementById('workspace-files-list');
  if (card) card.style.display = 'flex';
  if (title) title.textContent = _folderHandle.name;
  if (!list) return;

  if (files.length === 0) {
    list.innerHTML = `<div style="color:var(--tx3);font-size:11px;">No .urscript / .script files in this folder yet.</div>`;
    return;
  }

  list.innerHTML = files.map((f, idx) => `
    <div class="pose-chip-row ${f.name === programFileName ? 'active-file' : ''}" style="cursor:pointer;" onclick="window._prog.openFolderFile(${idx})">
      <span style="font:600 11px var(--mono);color:${f.name === programFileName ? 'var(--ac)' : 'var(--tx)'};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.name)}</span>
    </div>
  `).join('');
}

export async function openFolderFile(idx) {
  const item = _folderFiles[idx];
  if (!item) return;
  if (programDirty && !confirm('Discard unsaved changes in the current file?')) return;
  try {
    const file = await item.handle.getFile();
    const text = await file.text();
    setProgramFileMeta({ name: file.name, handle: item.handle, dirty: false, mtime: file.lastModified });
    setProgramText(text, { markDirty: false });
    refreshCode();
    await refreshFolderFiles();
  } catch (err) {
    alert('Failed to read file: ' + err.message);
  }
}

export async function createNewFileInFolder() {
  if (!_folderHandle) return;
  const raw = prompt('New filename (e.g. pick_place.urscript):', 'new_program.urscript');
  if (!raw) return;
  const name = raw.endsWith('.urscript') || raw.endsWith('.script') || raw.endsWith('.txt') ? raw : `${raw}.urscript`;
  try {
    const handle = await _folderHandle.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(DEFAULT_PROGRAM_TEXT);
    await writable.close();
    const file = await handle.getFile();
    setProgramFileMeta({ name: file.name, handle, dirty: false, mtime: file.lastModified });
    setProgramText(DEFAULT_PROGRAM_TEXT, { markDirty: false });
    refreshCode();
    await refreshFolderFiles();
  } catch (err) {
    alert('Could not create file: ' + err.message);
  }
}

export function exposeProgram() {
  window._prog = {
    insertSnippet: (s) => insertTextAtCursor(s),
    jumpToLine,
    sendToRobot,
    buildCode,
    previewPose: previewPoseByName,
    clearPreview: clearPosePreview,
    openFolderFile
  };
}
