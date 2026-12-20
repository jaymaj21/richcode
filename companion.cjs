// companion.cjs
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const [file, repo] = process.argv.slice(2);
if (!file) throw Error('Usage: node companion.cjs SOURCE [RICHCODE_ROOT]');
const bytes = fs.readFileSync(file);
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const originalHash = sha(bytes);
const raw = bytes.toString('utf8');
assert(Buffer.from(raw, 'utf8').equals(bytes), 'Input must be UTF-8');
const name = path.basename(file);
const escape = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const lines = raw.replace(/\r\n?/g, '\n').split('\n');

// Replace this section with evidence from the file being documented.
const anchor = 'dx * dx >= result.bestDist';
const explanation = 'For Q = (6, 2), D = (5, 2) scores 1. The split at x = 5 '
  + 'is also one unit away. The far side cannot improve the score, so skip A and B.';
const figure = [
  '<span id="search-bound" contenteditable="false" style="display:block;margin:1em 0">',
  '<svg xmlns="http://www.w3.org/2000/svg" data-spectral-inline-svg="1" ',
  'role="img" aria-label="The search circle touches x = 5 at D." ',
  'viewBox="0 0 680 206" width="680" style="display:block;max-width:100%;height:auto">',
  '<rect width="680" height="206" rx="14" fill="#f1f7f4"/>',
  '<path d="M112 14V192" stroke="#006e65" stroke-width="2"/>',
  '<circle cx="176" cy="106" r="64" stroke="#af481d" fill="none" stroke-dasharray="5 4"/>',
  '<path d="M112 106H176" stroke="#af481d" stroke-width="2"/>',
  '<circle cx="112" cy="106" r="5" fill="#006e65"/>',
  '<circle cx="176" cy="106" r="5" fill="#af481d"/>',
  '<g font-family="Segoe UI,Arial,sans-serif" fill="#143a3b" font-size="18">',
  '<text x="45" y="38">x = 5</text><text x="88" y="100">D</text>',
  '<text x="184" y="100">Q</text>',
  '<text x="274" y="57" font-size="23" font-weight="700">When can we skip a branch?</text>',
  '<text x="274" y="95">Q = (6, 2) and D = (5, 2)</text>',
  '<text x="274" y="128">The bound is 1². The best score is 1.</text>',
  '<text x="274" y="161">A tie cannot improve the answer.</text></g></svg></span>'
].join('');
const pos = raw.indexOf(anchor);
assert(pos >= 0 && raw.lastIndexOf(anchor) === pos, 'Expected one exact anchor');
const note = '<button type="button" class="note-button" title="Why skip this branch?" '
  + 'aria-label="Explain the pruning test" data-message="'
  + Buffer.from(explanation, 'utf8').toString('base64') + '" '
  + 'style="margin-left:8px;background:#ffe18b;color:#173532;cursor:pointer">N</button>';
const editorHtml = lines.map((line, i) => {
  const at = line.indexOf(anchor);
  let code = escape(line);
  if (at >= 0) code = escape(line.slice(0, at))
    + '<span class="highlight1" style="background:#ffe599;color:#172d30">'
    + escape(anchor) + '</span>' + escape(line.slice(at + anchor.length)) + note;
  return (at < 0 ? '' : figure) + '<span data-ln="' + (i + 1) + '">' + code + '</span>';
}).join('<br>');

function portable() {
  const meta = JSON.stringify({
    format: 'spectralweb-vscode-html', version: 1, sourceFileName: name,
    sourceUri: name, savedAt: new Date().toISOString(), plainText: raw
  }).replace(/[<>&]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + escape(name) + ' · Illustrated source</title></head><body>'
    + '<div id="editor" class="editor" contenteditable="true" data-source-file="'
    + escape(name) + '" style="white-space:pre-wrap;overflow-wrap:anywhere;'
    + 'max-width:1100px;margin:auto;font:16px/1.55 Consolas,monospace">'
    + editorHtml + '</div><script id="spectralweb-metadata" type="application/json">'
    + meta + '</script><script>'
    + 'for(const b of document.querySelectorAll("#editor button.note-button"))'
    + 'b.addEventListener("click",()=>alert(new TextDecoder().decode('
    + 'Uint8Array.from(atob(b.dataset.message),c=>c.charCodeAt(0)))));'
    + '</script></body></html>';
}
function fromCheckout(dir) {
  const entry = path.resolve(dir, 'extension.js');
  const load = new Function('require', 'module', fs.readFileSync(entry, 'utf8')
    + '\nreturn {buildSpectralHtmlDocument, extractEditorInnerHtml};');
  const local = require('node:module').createRequire(entry);
  const api = load(id => id === 'vscode' ? {} : local(id), {exports:{}});
  const page = api.buildSpectralHtmlDocument({
    sourceFileName: name, sourceUri: name, plainText: raw, editorHtml
  });
  assert.equal(api.extractEditorInnerHtml(page), editorHtml);
  return page;
}
const page = repo ? fromCheckout(repo) : portable();
assert.equal(sha(fs.readFileSync(file)), originalHash);
fs.writeFileSync(file + '.html', page, {encoding:'utf8', flag:'wx'});
console.log('Created', file + '.html', 'from SHA-256', originalHash);
