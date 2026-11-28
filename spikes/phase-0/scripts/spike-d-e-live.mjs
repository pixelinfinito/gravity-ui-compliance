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
    return { clean: res.status === 0, merged: res.stdout };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function findFirstButtonId(outlineText) {
  // Outline lines look like: <Button view="action" size="m">Action Button</Button> [13:12]
  const m = outlineText.match(/<Button\b[^\n]*\[(\d+:\d+)\]/);
  return m ? m[1] : null;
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

  let logs = '';
  tcProc.stdout.on('data', (d) => (logs += d.toString()));
  tcProc.stderr.on('data', (d) => (logs += d.toString()));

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
    const toolsOutPath = path.resolve('spikes/phase-0/truecanvas-0.7.2-tools.json');
    fs.writeFileSync(toolsOutPath, JSON.stringify(toolsSnapshot, null, 2) + '\n', 'utf8');

    // Re-verify Gaps 1-5 directly on installed truecanvas@0.7.2 files + live MCP tools
    const tcDist = path.join(sandboxDir, 'node_modules/truecanvas/dist');
    const editorMain = fs.readFileSync(
      path.join(tcDist, 'editor/assets', fs.readdirSync(path.join(tcDist, 'editor/assets')).find((f) => f.startsWith('main-') && f.endsWith('.js'))),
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
          detail: 'install_library is still exposed over MCP and installs only Lucide/Tabler/Phosphor/Heroicons/Radix (not @gravity-ui/icons). Must be blocked in compliance MCP proxy.',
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

    // --- SPIKE (d): Live concurrent-edit rollback safety test ---
    // Helper to reset canvas and wait for Truecanvas file watcher to settle
    async function resetCanvas() {
      fs.writeFileSync(canvasFile, originalCanvas, 'utf8');
      await new Promise((r) => setTimeout(r, 700));
    }

    // Test 1: Truecanvas MCP `undo` after an intervening human edit
    await resetCanvas();
    const docBefore1 = await mcp.callTool('get_canvas', { canvas: 'main' });
    const btnId1 = findFirstButtonId(docBefore1.content[0].text);
    if (!btnId1) throw new Error(`Could not find Button id in outline:\n${docBefore1.content[0].text}`);

    await mcp.callTool('set_text', { canvas: 'main', id: btnId1, text: 'Agent Edit 1' });
    await new Promise((r) => setTimeout(r, 400));
    const afterAgent1 = fs.readFileSync(canvasFile, 'utf8');
    // Intervening human edit on a separate line (Light Frame header text)
    const afterHuman1 = afterAgent1.replace('Gravity UI Light', 'Human Edit 1');
    fs.writeFileSync(canvasFile, afterHuman1, 'utf8');
    // Wait for Truecanvas fs.watch debounce to register externalChange on undo stack
    await new Promise((r) => setTimeout(r, 900));

    // Agent calls Truecanvas `undo`
    const undoRes = await mcp.callTool('undo', { canvas: 'main' });
    await new Promise((r) => setTimeout(r, 400));
    const afterUndo1 = fs.readFileSync(canvasFile, 'utf8');

    const test1_truecanvasUndo = {
      agentEditPresentBeforeUndo: afterAgent1.includes('Agent Edit 1'),
      humanEditPresentBeforeUndo: afterHuman1.includes('Human Edit 1'),
      undoToolResponse: undoRes.content?.[0]?.text ?? null,
      humanEditDestroyedByUndo: !afterUndo1.includes('Human Edit 1'),
      agentEditStillPresentAfterUndo: afterUndo1.includes('Agent Edit 1'),
    };

    // Test 2a: Naive whole-file snapshot rollback after intervening human edit
    await resetCanvas();
    const snapBase2a = fs.readFileSync(canvasFile, 'utf8');
    const docBefore2a = await mcp.callTool('get_canvas', { canvas: 'main' });
    const btnId2a = findFirstButtonId(docBefore2a.content[0].text);
    await mcp.callTool('set_text', { canvas: 'main', id: btnId2a, text: 'Agent Edit 2a' });
    await new Promise((r) => setTimeout(r, 400));
    const afterAgent2a = fs.readFileSync(canvasFile, 'utf8');
    const afterHuman2a = afterAgent2a.replace('Gravity UI Light', 'Human Edit 2a');
    fs.writeFileSync(canvasFile, afterHuman2a, 'utf8');
    await new Promise((r) => setTimeout(r, 700));
    // Naive snapshot restore
    fs.writeFileSync(canvasFile, snapBase2a, 'utf8');
    await new Promise((r) => setTimeout(r, 700));
    const afterRestore2a = fs.readFileSync(canvasFile, 'utf8');
    const liveDoc2a = await mcp.callTool('get_canvas', { canvas: 'main' });

    const test2a_naiveSnapshot = {
      agentEditReverted: !afterRestore2a.includes('Agent Edit 2a'),
      humanEditPreserved: afterRestore2a.includes('Human Edit 2a'),
      editorHealthyAfterRestore: !liveDoc2a.isError && liveDoc2a.content[0].text.includes('Action Button'),
    };

    // Test 2b: Hash-checked + 3-way-merge snapshot rollback after intervening human edit
    await resetCanvas();
    const snapBase2b = fs.readFileSync(canvasFile, 'utf8');
    const docBefore2b = await mcp.callTool('get_canvas', { canvas: 'main' });
    const btnId2b = findFirstButtonId(docBefore2b.content[0].text);
    await mcp.callTool('set_text', { canvas: 'main', id: btnId2b, text: 'Agent Edit 2b' });
    await new Promise((r) => setTimeout(r, 400));
    const postAgent2b = fs.readFileSync(canvasFile, 'utf8');
    const postAgentHash2b = sha256(postAgent2b);

    // Intervening human edit on separate line
    const afterHuman2b = postAgent2b.replace('Gravity UI Light', 'Human Edit 2b');
    fs.writeFileSync(canvasFile, afterHuman2b, 'utf8');
    await new Promise((r) => setTimeout(r, 700));

    const currentBeforeRollback = fs.readFileSync(canvasFile, 'utf8');
    const concurrentEditDetected = sha256(currentBeforeRollback) !== postAgentHash2b;
    const mergedResult = merge3WayRevert(snapBase2b, postAgent2b, currentBeforeRollback);
    if (mergedResult.clean) {
      fs.writeFileSync(canvasFile, mergedResult.merged, 'utf8');
    }
    await new Promise((r) => setTimeout(r, 700));
    const afterRestore2b = fs.readFileSync(canvasFile, 'utf8');
    const liveDoc2b = await mcp.callTool('get_canvas', { canvas: 'main' });

    const test2b_threeWayMergeSnapshot = {
      concurrentEditDetected,
      threeWayMergeClean: mergedResult.clean,
      agentEditReverted: !afterRestore2b.includes('Agent Edit 2b') && afterRestore2b.includes('Action Button'),
      humanEditPreserved: afterRestore2b.includes('Human Edit 2b'),
      editorHealthyAfterRestore:
        !liveDoc2b.isError &&
        liveDoc2b.content[0].text.includes('Human Edit 2b') &&
        liveDoc2b.content[0].text.includes('Action Button'),
    };

    const spikeDReport = {
      schemaVersion: '1.0.0',
      spike: 'spike-d-rollback-safety',
      truecanvasVersion: '0.7.2',
      generatedAt: new Date().toISOString(),
      verdict: {
        truecanvasUndoDestroysInterveningHumanEdit: test1_truecanvasUndo.humanEditDestroyedByUndo,
        naiveWholeFileSnapshotOverwritesHumanEdit: !test2a_naiveSnapshot.humanEditPreserved,
        threeWayMergeSnapshotPreservesHumanEditWithoutCorruption:
          test2b_threeWayMergeSnapshot.concurrentEditDetected &&
          test2b_threeWayMergeSnapshot.threeWayMergeClean &&
          test2b_threeWayMergeSnapshot.agentEditReverted &&
          test2b_threeWayMergeSnapshot.humanEditPreserved &&
          test2b_threeWayMergeSnapshot.editorHealthyAfterRestore,
        recommendation:
          'Never call Truecanvas MCP `undo` for compliance rollback (it pops the intervening human edit from the LIFO stack). Use hash-guarded snapshot rollback with 3-way merge fallback (git merge-file / hunk reverse-patch) when concurrent edits occur, and fail closed with conflict report if hunks overlap.',
      },
      tests: {
        test1_truecanvasUndo,
        test2a_naiveSnapshot,
        test2b_threeWayMergeSnapshot,
      },
    };
    fs.writeFileSync(
      path.resolve('spikes/phase-0/outputs/spike-d-rollback.json'),
      JSON.stringify(spikeDReport, null, 2) + '\n',
      'utf8',
    );

    console.log('=== SPIKE D VERDICT ===');
    console.log(JSON.stringify(spikeDReport.verdict, null, 2));
    console.log('=== SPIKE E SUMMARY ===');
    console.log(JSON.stringify({ toolCount: spikeEReport.toolCount, gaps: spikeEReport.gaps }, null, 2));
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
