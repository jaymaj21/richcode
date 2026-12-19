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
    const layer = '<b>class Changed {}</b><img alt="diagram">';
    const proto = SpectralWebEditorProvider.prototype;
    const render = proto.getWebviewHtml;
    const originalSave = proto.saveDocumentAndRichLayer;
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
            + (first ? 'Spectral.startCmdServer(' + port + ').catch(console.error);' : '');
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
        await close();
        console.log('PASS: registered custom editor, saved source and companion, reopened matching rich markup.');
        console.log('PASS: real TCP file insertion, inspection, errors, acknowledged save and reopen.');
    } finally {
        proto.getWebviewHtml = render;
        proto.saveDocumentAndRichLayer = originalSave;
        subscriptions.forEach(sub => sub.dispose());
        if (path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('spectral-host-')) {
            await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
        }
    }
};
