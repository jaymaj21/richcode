const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');
const net = require('node:net');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { sendCommand } = require('../cmd_client');
const { SpectralWebEditorProvider } = require('../extension');
const { extractEditorInnerHtml } = require('../lib/spectralwebCore');

async function until(predicate, description) {
    for (let i = 0; i < 200; i++) {
        if (await predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error('Timed out: ' + description);
}

exports.run = async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'spectral-host-'));
    const source = vscode.Uri.file(path.join(dir, 'Fixture.java'));
    const companion = source.fsPath + '.html';
    const initial = 'class Fixture {}';
    const edited = 'class Changed {}';
    const layer = '  <b>class Changed {}</b><img alt="diagram">'
        + '<span id="svg-layout" style="display:flex;flex-wrap:wrap;gap:12px;width:540px">'
        + '<span style="display:block;flex:1 1 230px;min-width:0"><svg xmlns="http://www.w3.org/2000/svg"'
        + ' width="528" height="354" viewBox="0 0 528 354" style="display:block;width:100%;height:auto">'
        + '<g transform="translate(12 8) scale(.75)"><text x="12" y="25">first</text></g></svg></span>'
        + '<span style="display:block;flex:1 1 230px;min-width:0"><svg xmlns="http://www.w3.org/2000/svg"'
        + ' width="528" height="354" viewBox="0 0 528 354" style="display:block;width:100%;height:auto">'
        + '<text x="12" y="25">second</text></svg></span></span>  ';
    const proto = SpectralWebEditorProvider.prototype;
    const render = proto.getWebviewHtml;
    const originalSave = proto.saveDocumentAndRichLayer;
    const originalRecorder = proto.runAudioRecorder;
    // Same 16 kHz mono mu-law WAV as Audio.saveVoiceRecording, with 0.25 s of silence.
    const voice = Buffer.concat([
        Buffer.from('52494646c70f000057415645666d74201200000007000100803e0000803e000001000800000064617461a10f0000', 'hex'),
        Buffer.alloc(4001, 0xff)
    ]);
    let recordingFile;
    proto.runAudioRecorder = async function (file) {
        recordingFile = file;
        await fs.writeFile(file, voice);
    };
    let failRemoteSave = false;
    proto.saveDocumentAndRichLayer = async function (doc) {
        if (failRemoteSave) throw Error('Intentional test save failure');
        return originalSave.call(this, doc);
    };
    const listener = net.createServer();
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    const port = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    let reopenedLayer = layer;
    let reopenedText = edited;
    let renders = 0;
    const receipts = [];
    const subscriptions = [];
    // Add only a test driver. Editing, Ctrl+S, persistence and reload all use
    // the production code and actual VS Code message channel.
    proto.getWebviewHtml = function (webview, doc, html) {
        const page = render.call(this, webview, doc, html);
        if (doc.uri.toString() !== source.toString()) return page;
        const first = ++renders === 1;
        subscriptions.push(webview.onDidReceiveMessage(message => {
            if (message.type === 'saveAll') receipts.push(message);
        }));
        const nonce = page.match(/<script nonce="([^"]+)"/)[1];
        const script = (first ? 'Spectral.setEditorHtml(' + JSON.stringify(layer) + ');' : '')
            + 'document.dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true,bubbles:true}));'
            + 'Spectral.startCmdServer(' + port + ').catch(console.error);' ;
        return page.replace('</body>', () => '<script nonce="' + nonce + '">' + script + '</script></body>');
    };
    try {
        await fs.writeFile(source.fsPath, initial);
        const open = () => vscode.commands.executeCommand('vscode.openWith', source, 'spectralweb.richEditor');
        const close = () => vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        await open();
        await until(() => receipts.length > 0, 'registered webview sends Ctrl+S');
        assert.match(vscode.window.tabGroups.activeTabGroup.activeTab.input.viewType, /spectralweb\.richEditor$/);
        await until(async () => {
            try { return (await fs.readFile(companion, 'utf8')).includes(layer) && (await fs.readFile(source.fsPath, 'utf8')) === edited; }
            catch (err) { if (err.code !== 'ENOENT') throw err; return false; }
        }, 'source and companion saved to disk');
        const raw = command => sendCommand({ port, command, timeoutMs: 10000 });
        const remote = async command => {
            const reply = await raw(command);
            assert.ok(reply.startsWith('Result: '), reply);
            return reply.slice(8);
        };
        await until(async () => {
            try { return (await remote('getDocumentInfo()')).includes('Fixture.java'); }
            catch { return false; }
        }, 'real TCP command server is ready');
        const tclsh = process.env.TCLSH || (process.platform === 'win32'
            ? 'C:/Program Files/Git/mingw64/bin/tclsh.exe' : 'tclsh');
        try {
            const tclReply = await promisify(execFile)(tclsh, [
                path.resolve(__dirname, '../cmd_client.tcl'), String(port), '-c', 'getDocumentInfo()'
            ], { timeout: 10000, windowsHide: true });
            assert.match(tclReply.stdout, /^Result: .*Fixture\.java/);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            console.log('Tcl client check skipped: set TCLSH to a Tcl interpreter.');
        }
        await fs.writeFile(path.join(dir, 'fragment.html'), '<section id="ai-section">Remote <b>HTML</b></section>');
        await fs.writeFile(path.join(dir, 'content.txt'), '\r\nLiteral <&> \u03bb\r\nsecond line');
        const inserted = JSON.parse(await remote('insertHtml("end", "fragment.html")'));
        assert.ok(inserted.ids.includes('ai-section'));
        await remote('insertTextFromFile("end", "content.txt", [12,34,56])');
        assert.match(await remote('getHtmlElement("ai-section")'), /Remote <b>HTML<\/b>/);
        assert.ok(JSON.parse(await remote('listHtmlElements()')).some(element => element.id === 'ai-section'));
        const beforeFailure = await remote('getHtml()');
        assert.match(await raw('insertHtml("end", "missing.html")'), /^Error:/);
        assert.equal(await remote('getHtml()'), beforeFailure);
        failRemoteSave = true;
        assert.match(await raw('save()'), /^Error: Intentional test save failure/);
        assert.equal(await fs.readFile(source.fsPath, 'utf8'), edited);
        failRemoteSave = false;
        const beforeAudio = await remote('getText()');
        await vscode.commands.executeCommand('spectralweb.insertAudioRecording');
        await until(async () => (await remote('getHtml()')).includes('data:audio/wav;base64,' + voice.toString('base64')),
            'command palette recording arrives in the active webview');
        assert.equal(await remote('getText()'), beforeAudio);
        await assert.rejects(fs.stat(path.dirname(recordingFile)), { code: 'ENOENT' });
        if (process.env.SPECTRAL_SVG_LAYOUT_FIXTURE) {
            const sample = extractEditorInnerHtml(await fs.readFile(process.env.SPECTRAL_SVG_LAYOUT_FIXTURE, 'utf8'));
            assert.ok(sample && sample.includes('<svg'), 'SVG layout fixture contains the rich editor');
            await remote('setEditorHTML(getHtml() + ' + JSON.stringify(sample) + ')');
        }
        const measure = `(() => {
            const editor = document.getElementById('editor');
            const origin = editor.getBoundingClientRect();
            return Array.from(editor.querySelectorAll('svg')).map(svg => {
                const rect = svg.getBoundingClientRect();
                return {
                    id: svg.id, style: svg.getAttribute('style'), width: svg.getAttribute('width'),
                    height: svg.getAttribute('height'), viewBox: svg.getAttribute('viewBox'),
                    transforms: Array.from(svg.querySelectorAll('[transform]')).map(node => node.getAttribute('transform')),
                    parentStyle: svg.parentElement.getAttribute('style'),
                    parentDisplay: getComputedStyle(svg.parentElement.parentElement).display,
                    viewport: [rect.width, rect.height, rect.x - origin.x + editor.scrollLeft,
                        rect.y - origin.y + editor.scrollTop]
                };
            });
        })()`;
        const geometryBefore = JSON.parse(await remote(measure));
        assert.ok(geometryBefore.length >= 2 && geometryBefore.every(svg => svg.viewport[0] > 0 && svg.viewport[1] > 0));
        const saved = JSON.parse(await remote('save()'));
        assert.equal(saved.sourceUri, source.toString());
        assert.equal(saved.companionUri, vscode.Uri.file(companion).toString());
        reopenedLayer = await remote('getHtml()');
        reopenedText = await remote('getText()');
        assert.match(reopenedLayer, /background-color: rgb\(12, 34, 56\)/);
        assert.match(reopenedText, /Literal <&> \u03bb\nsecond line/);
        // A successful TCP save reply guarantees files are already written.
        assert.equal((await fs.readFile(source.fsPath, 'utf8')).replace(/\r\n/g, '\n'), reopenedText);
        assert.ok((await fs.readFile(companion, 'utf8')).includes(reopenedLayer));
        const receiptCount = receipts.length;
        await close();
        await open();
        await until(() => receipts.length > receiptCount, 'reopened webview sends current rich layer');
        assert.equal(renders, 2);
        assert.equal(receipts.at(-1).editorHtml, reopenedLayer);
        assert.equal(receipts.at(-1).plainText, reopenedText);
        await until(async () => {
            try { return (await remote('getDocumentInfo()')).includes('Fixture.java'); }
            catch { return false; }
        }, 'reopened TCP command server is ready');
        await until(async () => (await remote('document.querySelector("#editor audio").duration > 0')) === 'true',
            'VS Code decodes the embedded recording after reopening');
        const geometryAfter = JSON.parse(await remote(measure));
        assert.equal(geometryAfter.length, geometryBefore.length);
        geometryBefore.forEach((before, index) => {
            const after = geometryAfter[index];
            const { viewport: beforeViewport, ...beforeAttributes } = before;
            const { viewport: afterViewport, ...afterAttributes } = after;
            assert.deepEqual(afterAttributes, beforeAttributes, 'SVG dimensions and layout attributes survived disk round trip');
            beforeViewport.forEach((value, axis) => {
                assert.ok(Math.abs(value - afterViewport[axis]) < 1.1,
                    'SVG ' + (before.id || index) + ' viewport changed: ' + beforeViewport + ' → ' + afterViewport);
            });
        });
        console.log('PASS: ' + geometryBefore.length + ' SVGs retain their rendered sizes, positions, transforms, and layout after reopening.');
        await close();
        console.log('PASS: registered custom editor, saved source and companion, reopened matching rich markup.');
        console.log('PASS: real TCP file insertion, inspection, errors, acknowledged save and reopen.');
    } finally {
        proto.getWebviewHtml = render;
        proto.runAudioRecorder = originalRecorder;
        proto.saveDocumentAndRichLayer = originalSave;
        subscriptions.forEach(sub => sub.dispose());
        if (path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('spectral-host-')) {
            await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
        }
    }
};
