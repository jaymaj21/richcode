const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');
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
            + 'document.dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true,bubbles:true}));';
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
        await close();
        await open();
        await until(() => receipts.length > 1, 'reopened webview sends current rich layer');
        assert.equal(renders, 2);
        assert.equal(receipts[1].editorHtml, layer);
        assert.equal(receipts[1].plainText, edited);
        await close();
        console.log('PASS: registered custom editor, saved source and companion, reopened matching rich markup.');
    } finally {
        proto.getWebviewHtml = render;
        subscriptions.forEach(sub => sub.dispose());
        if (path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('spectral-host-')) {
            await fs.rm(dir, { recursive: true, force: true });
        }
    }
};
