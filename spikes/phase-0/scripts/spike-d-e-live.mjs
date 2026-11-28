#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function waitHttp(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class McpHttpClient {
  constructor(url) {
    this.url = url;
    this.sessionId = null;
    this.nextId = 1;
  }

  async rpc(method, params = {}) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    const res = await fetch(this.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    const contentType = res.headers.get('content-type') ?? '';
    const raw = await res.text();
    if (contentType.includes('text/event-stream')) {
      const dataLines = raw
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      const parsed = JSON.parse(dataLines[dataLines.length - 1]);
      if (parsed.error) throw new Error(`MCP error: ${JSON.stringify(parsed.error)}`);
      return parsed.result;
    }
    const parsed = JSON.parse(raw);
    if (parsed.error) throw new Error(`MCP error: ${JSON.stringify(parsed.error)}`);
    return parsed.result;
  }

  async init() {
    return this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'phase-0-spike', version: '0.1.0' },
    });
  }

  async listTools() {
    return this.rpc('tools/list', {});
  }

  async callTool(name, args = {}) {
    return this.rpc('tools/call', { name, arguments: args });
  }
}

async function runEditorHumanCommand(tcPort, cmd) {
  // Exercises Truecanvas's exact in-editor human edit path: POST /api/command -> ws.run(cmd, { kind: "user" })
  const res = await fetch(`http://localhost:${tcPort}/api/command`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(`POST /api/command failed (${res.status}): ${JSON.stringify(body)}`);
  }
  return body;
}

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function merge3WayRevert(baseText, postAgentText, currentText) {
  // Revert agent's change (postAgentText -> baseText) onto currentText using git merge-file
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-spike-d-'));
  try {
    const fCurrent = path.join(tmpDir, 'current.tsx');
    const fPostAgent = path.join(tmpDir, 'post-agent.tsx');
    const fBase = path.join(tmpDir, 'base.tsx');
    fs.writeFileSync(fCurrent, currentText, 'utf8');
    fs.writeFileSync(fPostAgent, postAgentText, 'utf8');
    fs.writeFileSync(fBase, baseText, 'utf8');
    // merge-file <current> <base=postAgent> <other=base> applies (postAgent -> base) onto current
    const res = spawnSync('git', ['merge-file', '-p', fCurrent, fPostAgent, fBase], { encoding: 'utf8' });
    return { clean: res.status === 0, exitCode: res.status, merged: res.stdout };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function guardedRollback(canvasFile, baseText, postAgentText) {
  const postAgentHash = sha256(postAgentText);
  const currentText = fs.readFileSync(canvasFile, 'utf8');
  const concurrentEditDetected = sha256(currentText) !== postAgentHash;
  if (!concurrentEditDetected) {
    fs.writeFileSync(canvasFile, baseText, 'utf8');
    return { action: 'direct-restore', concurrentEditDetected: false, conflict: false, written: true };
  }
  const merged = merge3WayRevert(baseText, postAgentText, currentText);
  if (merged.clean) {
    fs.writeFileSync(canvasFile, merged.merged, 'utf8');
    return { action: 'three-way-merge-restore', concurrentEditDetected: true, conflict: false, written: true };
  }
  // Fail closed: do NOT overwrite disk or inject conflict markers; preserve human edit intact
  return {
    action: 'fail-closed-conflict',
    concurrentEditDetected: true,
    conflict: true,
    written: false,
    mergeExitCode: merged.exitCode,
    diagnostic: 'Concurrent human edit overlaps or is adjacent to agent hunk; rollback refused to preserve human edit.',
  };
}

function findNodeIds(outlineText) {
  const lightFrameStart = outlineText.indexOf('frame "Light Frame"');
  const darkFrameStart = outlineText.indexOf('frame "Dark Frame"');
  const lightSection = outlineText.slice(lightFrameStart, darkFrameStart);
  const darkSection = outlineText.slice(darkFrameStart);

  const pick = (section, tag) => {
    const m = section.match(new RegExp(`<${tag}\\b[^\\n]*\\[(\\d+:\\d+)\\]`));
    return m ? m[1] : null;
  };
  return {
    lightTextId: pick(lightSection, 'Text'),
    lightButtonId: pick(lightSection, 'Button'),
    darkTextId: pick(darkSection, 'Text'),
    darkButtonId: pick(darkSection, 'Button'),
  };
}

async function main() {
  const sandboxDir = path.resolve('spikes/phase-0/truecanvas-vite');
  const canvasFile = path.join(sandboxDir, 'canvas/main.canvas.tsx');
  const originalCanvas = fs.readFileSync(canvasFile, 'utf8');
  const tcPort = 4819;

  const tcProc = spawn(
    path.join(sandboxDir, 'node_modules/.bin/truecanvas'),
    ['dev', '--no-open', '--no-next', '--port', String(tcPort), '--app', 'http://localhost:5179'],
    { cwd: sandboxDir, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  try {
    await waitHttp(`http://localhost:${tcPort}/api/canvases`, 25000);
    const mcp = new McpHttpClient(`http://localhost:${tcPort}/mcp`);
    const initRes = await mcp.init();
    const toolsRes = await mcp.listTools();
    const tools = toolsRes.tools ?? [];
    const toolNames = tools.map((t) => t.name).sort();

    // --- SPIKE (e): Capture canonical truecanvas@0.7.2 MCP tool snapshot ---
    const toolsSnapshot = {
      schemaVersion: '1.0.0',
      package: 'truecanvas',
      version: '0.7.2',
      serverInfo: initRes.serverInfo ?? null,
      capturedAt: new Date().toISOString(),
      toolCount: toolNames.length,
      toolNames,
      tools: tools
        .map((t) => ({ name: t.name, title: t.title ?? null, description: t.description ?? null }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
    fs.writeFileSync(
      path.resolve('spikes/phase-0/truecanvas-0.7.2-tools.json'),
      JSON.stringify(toolsSnapshot, null, 2) + '\n',
      'utf8',
    );

    // Re-verify Gaps 1-5 directly on installed truecanvas@0.7.2 files + live MCP tools
    const tcDist = path.join(sandboxDir, 'node_modules/truecanvas/dist');
    const editorMain = fs.readFileSync(
      path.join(
        tcDist,
        'editor/assets',
        fs.readdirSync(path.join(tcDist, 'editor/assets')).find((f) => f.startsWith('main-') && f.endsWith('.js')),
      ),
      'utf8',
    );
    const chunkFiles = fs.readdirSync(tcDist).filter((f) => f.startsWith('chunk-') && f.endsWith('.js'));
    const allChunks = chunkFiles.map((f) => fs.readFileSync(path.join(tcDist, f), 'utf8')).join('\n');

    const basicsMatch = editorMain.match(/var mo=\[([\s\S]*?)\];/);
    const starterMatch = allChunks.match(/var STARTER_CANVAS = `([\s\S]*?)`;/);
    const generatedCanvases = fs.readFileSync(path.join(sandboxDir, '.truecanvas/canvases.tsx'), 'utf8');
    const generatedEntry = fs.readFileSync(path.join(sandboxDir, '.truecanvas/entry.tsx'), 'utf8');

    const spikeEReport = {
      schemaVersion: '1.0.0',
      spike: 'spike-e-mcp-tools-and-gaps',
      truecanvasVersion: '0.7.2',
      generatedAt: new Date().toISOString(),
      toolsSnapshotPath: 'spikes/phase-0/truecanvas-0.7.2-tools.json',
      toolCount: toolNames.length,
      gaps: {
        gap1_install_library: {
          presentInMcp: toolNames.includes('install_library'),
          status: 'unchanged-from-0.7.0',
          detail:
            'install_library is still exposed over MCP and installs only Lucide/Tabler/Phosphor/Heroicons/Radix (not @gravity-ui/icons). Must be blocked in compliance MCP proxy.',
        },
        gap2_add_shadcn_components: {
          presentInMcp: toolNames.includes('add_shadcn_components'),
          status: 'unchanged-from-0.7.0',
          detail: 'add_shadcn_components is still exposed over MCP and scaffolds shadcn/ui components. Must be blocked in compliance MCP proxy.',
        },
        gap3_basics_panel_raw_html: {
          presentInEditorBundle: Boolean(basicsMatch && basicsMatch[1].includes('<button className=')),
          status: 'unchanged-from-0.7.0',
          rawHtmlTagsFound: ['p', 'h1', 'h2', 'h3', 'a', 'button', 'ul', 'div'].filter((tag) =>
            basicsMatch ? basicsMatch[1].includes(`<${tag}`) : false,
          ),
          detail: 'Editor Basics panel still inserts raw HTML tags with hardcoded Tailwind neutral-* classes.',
        },
        gap4_starter_canvas_inline_styles: {
          presentInPackage: Boolean(starterMatch && starterMatch[1].includes('style={{')),
          status: 'unchanged-from-0.7.0',
          detail: 'STARTER_CANVAS still uses raw <div>/<h1>/<p>/<svg> with inline style={{ ... }} and hardcoded hex/light-dark() colors.',
        },
        gap5_eslint_disable_generated_routeDir: {
          presentInCanvasesTsx: generatedCanvases.includes('/* eslint-disable */'),
          presentInEntryTsx: generatedEntry.includes('/* eslint-disable */'),
          status: 'unchanged-from-0.7.0',
          detail: 'Generated routeDir files (.truecanvas/* and app/truecanvas/*) still prepend /* eslint-disable */ and must be gitignored and excluded from lint.',
        },
      },
    };
    fs.writeFileSync(
      path.resolve('spikes/phase-0/outputs/spike-e-gaps.json'),
      JSON.stringify(spikeEReport, null, 2) + '\n',
      'utf8',
    );

    // --- SPIKE (d): Live concurrent-edit rollback safety tests ---
    // Uses real Truecanvas editor API (POST /api/command -> ws.run(cmd, user)) for human edits!
    async function resetCanvas() {
      fs.writeFileSync(canvasFile, originalCanvas, 'utf8');
      await new Promise((r) => setTimeout(r, 700));
    }

    // Test 1: Truecanvas MCP `undo` after a REAL editor human edit (`POST /api/command`)
    await resetCanvas();
    const ids1 = findNodeIds((await mcp.callTool('get_canvas', { canvas: 'main' })).content[0].text);
    await mcp.callTool('set_text', { canvas: 'main', id: ids1.lightButtonId, text: 'Agent Edit 1' });
    await new Promise((r) => setTimeout(r, 400));
    // Re-read fresh node IDs after agent edit (Truecanvas node IDs are line:col)
    const ids1AfterAgent = findNodeIds((await mcp.callTool('get_canvas', { canvas: 'main' })).content[0].text);
    const editorCmd1 = await runEditorHumanCommand(tcPort, {
      op: 'set_text',
      canvas: 'main',
      id: ids1AfterAgent.darkTextId,
      text: 'Real Editor Human Edit 1',
    });
    await new Promise((r) => setTimeout(r, 400));
    const afterHuman1 = fs.readFileSync(canvasFile, 'utf8');

    const undoRes = await mcp.callTool('undo', { canvas: 'main' });
    await new Promise((r) => setTimeout(r, 400));
    const afterUndo1 = fs.readFileSync(canvasFile, 'utf8');

    const test1_truecanvasUndoAfterRealEditorEdit = {
      humanEditPath: 'POST /api/command (ws.run with user actor)',
      editorCommandLabel: editorCmd1.label,
      humanEditPresentBeforeUndo: afterHuman1.includes('Real Editor Human Edit 1'),
      undoToolResponse: undoRes.content?.[0]?.text ?? null,
      humanEditDestroyedByUndo: !afterUndo1.includes('Real Editor Human Edit 1'),
      agentEditStillPresentAfterUndo: afterUndo1.includes('Agent Edit 1'),
    };

    // Test 2: Non-overlapping concurrent edit via REAL editor API (separate frames) -> 3-way merge succeeds
    await resetCanvas();
    const base2 = fs.readFileSync(canvasFile, 'utf8');
    const ids2 = findNodeIds((await mcp.callTool('get_canvas', { canvas: 'main' })).content[0].text);
    await mcp.callTool('set_text', { canvas: 'main', id: ids2.lightButtonId, text: 'Agent NonOverlap Edit' });
    await new Promise((r) => setTimeout(r, 400));
    const postAgent2 = fs.readFileSync(canvasFile, 'utf8');
    const ids2AfterAgent = findNodeIds((await mcp.callTool('get_canvas', { canvas: 'main' })).content[0].text);
    await runEditorHumanCommand(tcPort, {
      op: 'set_text',
      canvas: 'main',
      id: ids2AfterAgent.darkTextId,
      text: 'Real Editor Human NonOverlap',
    });
    await new Promise((r) => setTimeout(r, 400));

    const rb2 = guardedRollback(canvasFile, base2, postAgent2);
    await new Promise((r) => setTimeout(r, 700));
    const afterRb2 = fs.readFileSync(canvasFile, 'utf8');
    const liveDoc2 = await mcp.callTool('get_canvas', { canvas: 'main' });

    const test2_realEditorNonOverlappingThreeWayMerge = {
      humanEditPath: 'POST /api/command (ws.run with user actor)',
      rollback: rb2,
      agentEditReverted: !afterRb2.includes('Agent NonOverlap Edit') && afterRb2.includes('Action Button'),
      humanEditPreserved: afterRb2.includes('Real Editor Human NonOverlap'),
      editorHealthyAfterRestore:
        !liveDoc2.isError &&
        liveDoc2.content[0].text.includes('Real Editor Human NonOverlap') &&
        liveDoc2.content[0].text.includes('Action Button'),
    };

    // Test 3: True adjacent-line concurrent edit via REAL editor API (line N Button prop vs line N+1 Button text)
    await resetCanvas();
    const base3 = fs.readFileSync(canvasFile, 'utf8');
    const ids3 = findNodeIds((await mcp.callTool('get_canvas', { canvas: 'main' })).content[0].text);
    await mcp.callTool('set_text', { canvas: 'main', id: ids3.lightButtonId, text: 'Agent Adjacent Edit' });
    await new Promise((r) => setTimeout(r, 400));
    const postAgent3 = fs.readFileSync(canvasFile, 'utf8');
    const ids3AfterAgent = findNodeIds((await mcp.callTool('get_canvas', { canvas: 'main' })).content[0].text);
    // Human changes prop on line N (<Button ...>) directly adjacent to agent's text edit on line N+1
    await runEditorHumanCommand(tcPort, {
      op: 'set_props',
      canvas: 'main',
      id: ids3AfterAgent.lightButtonId,
      props: { size: 'l' },
    });
    await new Promise((r) => setTimeout(r, 400));

    const rb3 = guardedRollback(canvasFile, base3, postAgent3);
    await new Promise((r) => setTimeout(r, 700));
    const afterRb3 = fs.readFileSync(canvasFile, 'utf8');
    const liveDoc3 = await mcp.callTool('get_canvas', { canvas: 'main' });

    const test3_realEditorAdjacentLineConflict = {
      humanEditPath: 'POST /api/command (ws.run with user actor, set_props size="l" on adjacent line N above line N+1 text)',
      rollback: rb3,
      conflictDetectedAndFailedClosed: rb3.conflict === true && rb3.written === false,
      noConflictMarkersWritten: !afterRb3.includes('<<<<<<<'),
      humanEditPreservedIntact: afterRb3.includes('size="l"'),
      editorHealthyAfterFailClosed:
        !liveDoc3.isError && liveDoc3.content[0].text.includes('size="l"'),
    };

    // Test 4: Same-node overlapping conflict via REAL editor API (human edits the exact same Button as agent)
    await resetCanvas();
    const base4 = fs.readFileSync(canvasFile, 'utf8');
    const ids4 = findNodeIds((await mcp.callTool('get_canvas', { canvas: 'main' })).content[0].text);
    await mcp.callTool('set_text', { canvas: 'main', id: ids4.lightButtonId, text: 'Agent Overlap Edit' });
    await new Promise((r) => setTimeout(r, 400));
    const postAgent4 = fs.readFileSync(canvasFile, 'utf8');
    const ids4AfterAgent = findNodeIds((await mcp.callTool('get_canvas', { canvas: 'main' })).content[0].text);
    await runEditorHumanCommand(tcPort, {
      op: 'set_text',
      canvas: 'main',
      id: ids4AfterAgent.lightButtonId,
      text: 'Real Editor Same-Node Human Edit',
    });
    await new Promise((r) => setTimeout(r, 400));

    const rb4 = guardedRollback(canvasFile, base4, postAgent4);
    await new Promise((r) => setTimeout(r, 700));
    const afterRb4 = fs.readFileSync(canvasFile, 'utf8');
    const liveDoc4 = await mcp.callTool('get_canvas', { canvas: 'main' });

    const test4_realEditorSameNodeOverlapConflict = {
      humanEditPath: 'POST /api/command (ws.run with user actor, exact same Button node)',
      rollback: rb4,
      conflictDetectedAndFailedClosed: rb4.conflict === true && rb4.written === false,
      noConflictMarkersWritten: !afterRb4.includes('<<<<<<<'),
      humanEditPreservedIntact: afterRb4.includes('Real Editor Same-Node Human Edit'),
      editorHealthyAfterFailClosed:
        !liveDoc4.isError && liveDoc4.content[0].text.includes('Real Editor Same-Node Human Edit'),
    };

    const spikeDReport = {
      schemaVersion: '1.0.0',
      spike: 'spike-d-rollback-safety',
      truecanvasVersion: '0.7.2',
      generatedAt: new Date().toISOString(),
      verdict: {
        truecanvasUndoDestroysInterveningHumanEdit:
          test1_truecanvasUndoAfterRealEditorEdit.humanEditDestroyedByUndo,
        nonOverlappingThreeWayMergePreservesRealEditorHumanEdit:
          test2_realEditorNonOverlappingThreeWayMerge.agentEditReverted &&
          test2_realEditorNonOverlappingThreeWayMerge.humanEditPreserved &&
          test2_realEditorNonOverlappingThreeWayMerge.editorHealthyAfterRestore,
        adjacentLineConflictFailsClosedPreservingHumanEdit:
          test3_realEditorAdjacentLineConflict.conflictDetectedAndFailedClosed &&
          test3_realEditorAdjacentLineConflict.noConflictMarkersWritten &&
          test3_realEditorAdjacentLineConflict.humanEditPreservedIntact &&
          test3_realEditorAdjacentLineConflict.editorHealthyAfterFailClosed,
        sameNodeOverlapConflictFailsClosedPreservingHumanEdit:
          test4_realEditorSameNodeOverlapConflict.conflictDetectedAndFailedClosed &&
          test4_realEditorSameNodeOverlapConflict.noConflictMarkersWritten &&
          test4_realEditorSameNodeOverlapConflict.humanEditPreservedIntact &&
          test4_realEditorSameNodeOverlapConflict.editorHealthyAfterFailClosed,
        recommendation:
          'Never call Truecanvas MCP `undo` for compliance rollback (it pops real in-editor human edits from the LIFO stack). Use hash-guarded snapshot rollback with `git merge-file` 3-way merge for non-overlapping hunks, and fail closed without writing when adjacent or overlapping hunks conflict—preserving the human edit and surfacing a structured conflict diagnostic.',
      },
      tests: {
        test1_truecanvasUndoAfterRealEditorEdit,
        test2_realEditorNonOverlappingThreeWayMerge,
        test3_realEditorAdjacentLineConflict,
        test4_realEditorSameNodeOverlapConflict,
      },
    };
    fs.writeFileSync(
      path.resolve('spikes/phase-0/outputs/spike-d-rollback.json'),
      JSON.stringify(spikeDReport, null, 2) + '\n',
      'utf8',
    );

    console.log('=== SPIKE D VERDICT ===');
    console.log(JSON.stringify(spikeDReport.verdict, null, 2));
    console.log('=== SPIKE D TESTS ===');
    console.log(JSON.stringify(spikeDReport.tests, null, 2));
  } finally {
    fs.writeFileSync(canvasFile, originalCanvas, 'utf8');
    tcProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 600));
    try { tcProc.kill('SIGKILL'); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
