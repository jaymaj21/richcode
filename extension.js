const vscode = require('vscode');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const VIEW_TYPE = 'spectralweb.richEditor';

function activate(context) {
    const provider = new SpectralWebEditorProvider(context);

    context.subscriptions.push(vscode.window.registerCustomEditorProvider(
        VIEW_TYPE,
        provider,
        {
            webviewOptions: { retainContextWhenHidden: true },
            supportsMultipleEditorsPerDocument: false
        }
    ));

    context.subscriptions.push(vscode.commands.registerCommand('spectralweb.openRichEditor', async (uri) => {
        const target = uri || vscode.window.activeTextEditor?.document.uri;
        if (!target) {
            vscode.window.showInformationMessage('Open a source file first.');
            return;
        }
        await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('spectralweb.saveRichLayer', async () => {
        await provider.saveActiveRichLayer();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('spectralweb.insertAudioRecording', () => {
        const panel = [...provider.panelsByDocument.values()].find(panel => panel.active);
        if (!panel) return vscode.window.showInformationMessage('Open a Spectral Web rich editor first.');
        return panel.webview.postMessage({ type: 'insertAudioRecording' });
    }));

    context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(async (document) => {
        await provider.saveRichLayerForDocument(document);
    }));
}

function deactivate() {}

class SpectralWebEditorProvider {
    constructor(context) {
        this.context = context;
        this.panelsByDocument = new Map();
        this.stateByDocument = new Map();
        this.applyingEdit = new Set();
        this.commandServers = new Map();
        this.pendingCommandExecutions = new Map();
    }

    async resolveCustomTextEditor(document, webviewPanel) {
        const key = document.uri.toString();
        this.panelsByDocument.set(key, webviewPanel);

        webviewPanel.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this.context.extensionUri, 'media'),
                vscode.Uri.joinPath(this.context.extensionUri, 'plugins')
            ]
        };

        const editorHtml = await this.loadInitialEditorHtml(document);
        this.stateByDocument.set(key, {
            editorHtml,
            plainText: document.getText()
        });

        webviewPanel.webview.html = this.getWebviewHtml(webviewPanel.webview, document, editorHtml);

        const lifetime = new AbortController();
        webviewPanel.webview.onDidReceiveMessage(async (message) => {
            if (!message || typeof message.type !== 'string') {
                return;
            }

            if (message.type === 'changed') {
                await this.applyWebviewChange(document, message);
                return;
            }

            if (message.type === 'saveRichLayer') {
                await this.saveRichLayerForDocument(document);
                return;
            }

            if (message.type === 'exportCopy') {
                try {
                    const kind = message.format === 'svg' ? 'svg' : 'html';
                    const source = document.uri;
                    const dest = await vscode.window.showSaveDialog({
                        defaultUri: source.with({ path: source.path + '.export.' + kind }),
                        filters: { [kind.toUpperCase()]: [kind] },
                        saveLabel: 'Export Copy'
                    });
                    if (!dest) return;
                    const sameFile = (a, b) => a.toString() === b.toString() ||
                        (a.scheme === 'file' && b.scheme === 'file' && process.platform === 'win32'
                            && a.fsPath.toLowerCase() === b.fsPath.toLowerCase());
                    if (sameFile(dest, source) || sameFile(dest, companionHtmlUri(source))) {
                        throw Error('Choose a different name from the source and its companion.');
                    }
                    const contents = kind === 'svg' ? message.markup : buildSpectralHtmlDocument({
                        sourceFileName: basename(source), sourceUri: source.toString(),
                        plainText: message.plainText, editorHtml: message.editorHtml
                    });
                    await vscode.workspace.fs.writeFile(dest, Buffer.from(contents, 'utf8'));
                    if (kind === 'html' && message.copyToClipboard === true) {
                        try { await vscode.env.clipboard.writeText(contents); }
                        catch { vscode.window.showWarningMessage('File exported, but clipboard copy failed.'); }
                    }
                    vscode.window.setStatusBarMessage('Exported ' + basename(dest), 3000);
                } catch (error) {
                    vscode.window.showErrorMessage('Export failed: ' + error.message);
                }
                return;
            }

            if (message.type === 'saveAll') {
                try {
                    await this.applyWebviewChange(document, message);
                    await this.saveDocumentAndRichLayer(document);
                    if (message.requestId) await webviewPanel.webview.postMessage({
                        type: 'saveAllResult', requestId: message.requestId, ok: true,
                        result: { sourceUri: document.uri.toString(), companionUri: companionHtmlUri(document.uri).toString() }
                    });
                } catch (error) {
                    if (message.requestId) await webviewPanel.webview.postMessage({
                        type: 'saveAllResult', requestId: message.requestId, ok: false, error: error.message
                    });
                    else vscode.window.showErrorMessage('Spectral save failed: ' + error.message);
                }
                return;
            }

            if (message.type === 'recordAudio') {
                await this.handleAudioRecording(webviewPanel.webview, message.requestId, lifetime.signal);
                return;
            }

            if (message.type === 'readSvgFile') {
                await this.handleReadSvgFile(webviewPanel.webview, document, message);
                return;
            }

            if (message.type === 'readFileContent') {
                await this.handleReadFileContent(webviewPanel.webview, document, message);
                return;
            }

            if (message.type === 'renderPlantUmlSvg') {
                await this.handleRenderPlantUmlSvg(webviewPanel.webview, document, message);
                return;
            }

            if (message.type === 'startCmdServer') {
                await this.handleStartCmdServer(webviewPanel.webview, document, message);
                return;
            }

            if (message.type === 'stopCmdServer') {
                await this.handleStopCmdServer(webviewPanel.webview, document, message);
                return;
            }

            if (message.type === 'cmdServerEvalResult') {
                this.handleCmdServerEvalResult(message);
                return;
            }

        });

        const changeSubscription = vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.uri.toString() !== key || this.applyingEdit.has(key)) {
                return;
            }
            webviewPanel.webview.postMessage({
                type: 'externalTextChanged',
                plainText: event.document.getText()
            });
        });

        webviewPanel.onDidDispose(() => {
            lifetime.abort();
            this.stopCommandServersForDocument(key);
            this.panelsByDocument.delete(key);
            changeSubscription.dispose();
        });
    }

    async applyWebviewChange(document, message) {
        const key = document.uri.toString();
        const plainText = typeof message.plainText === 'string' ? message.plainText : '';
        const editorHtml = typeof message.editorHtml === 'string' ? message.editorHtml : '';

        this.stateByDocument.set(key, { plainText, editorHtml });

        if (plainText === document.getText()) {
            return;
        }

        const edit = new vscode.WorkspaceEdit();
        const fullRange = new vscode.Range(
            document.positionAt(0),
            document.positionAt(document.getText().length)
        );

        this.applyingEdit.add(key);
        try {
            edit.replace(document.uri, fullRange, plainText);
            await vscode.workspace.applyEdit(edit);
        } finally {
            this.applyingEdit.delete(key);
        }
    }

    async saveActiveRichLayer() {
        const activePanel = [...this.panelsByDocument.entries()].find(([, panel]) => panel.active);
        if (!activePanel) {
            vscode.window.showInformationMessage('No active Spectral Web rich editor.');
            return;
        }

        const documentUri = vscode.Uri.parse(activePanel[0]);
        const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === documentUri.toString());
        if (!document) {
            vscode.window.showInformationMessage('The active Spectral Web document is not available.');
            return;
        }

        await this.saveRichLayerForDocument(document);
    }

    async saveRichLayerForDocument(document) {
        const key = document.uri.toString();
        const state = this.stateByDocument.get(key);
        if (!state) {
            return;
        }

        const companionUri = companionHtmlUri(document.uri);
        const html = buildSpectralHtmlDocument({
            sourceFileName: basename(document.uri),
            sourceUri: document.uri.toString(),
            plainText: document.getText(),
            editorHtml: state.editorHtml || textToSpectralHtml(document.getText())
        });

        await vscode.workspace.fs.writeFile(companionUri, Buffer.from(html, 'utf8'));
        vscode.window.setStatusBarMessage(`Spectral Web HTML layer saved: ${basename(companionUri)}`, 3000);
    }

    async saveDocumentAndRichLayer(document) {
        if (document.isDirty) {
            if (!await document.save()) throw new Error('Source save was cancelled or failed.');
        }
        await this.saveRichLayerForDocument(document);
    }

    async loadInitialEditorHtml(document) {
        const companionUri = companionHtmlUri(document.uri);
        try {
            const bytes = await vscode.workspace.fs.readFile(companionUri);
            const html = Buffer.from(bytes).toString('utf8');
            const editorHtml = extractEditorInnerHtml(html);
            if (editorHtml !== null) {
                return editorHtml;
            }
        } catch {
            // Missing companion files are normal.
        }
        return textToSpectralHtml(document.getText());
    }

    async handleAudioRecording(webview, requestId, signal) {
        const result = { type: 'audioRecordingResult', requestId };
        if (this.recordingAudio) {
            return webview.postMessage({ ...result, error: 'Another recording is in progress.' });
        }
        this.recordingAudio = true;
        try {
            const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spectralweb-audio-'));
            try {
                const file = path.join(dir, 'recording.wav');
                await this.runAudioRecorder(file, signal);
                // Cancel and closing the Java dialog both exit successfully without a file.
                if (!signal.aborted && fs.existsSync(file)) {
                    const wav = await fs.promises.readFile(file);
                    if (!wav.length) throw new Error('No audio captured.');
                    result.dataUrl = 'data:audio/wav;base64,' + wav.toString('base64');
                }
            } finally {
                await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5 });
            }
        } catch (error) {
            result.error = error.message;
        } finally {
            this.recordingAudio = false;
        }
        if (!signal.aborted) await webview.postMessage(result);
    }

    async runAudioRecorder(file, signal) {
        const jar = path.join(this.context.extensionUri.fsPath, 'SpectralMultimediaHelper', 'target', 'SpectralMultimediaHelper.jar');
        if (!fs.existsSync(jar)) {
            throw new Error('Missing SpectralMultimediaHelper.jar. Run npm run build:audio in the extension folder.');
        }
        // The webview can also be scripted. Require a native user action before opening the mic.
        const start = await vscode.window.showInformationMessage(
            'Record audio from the default microphone?', { modal: true }, 'Start recording');
        if (start !== 'Start recording' || signal.aborted) return;
        const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
        // A broken Java launcher can hang before the Stop dialog appears. Only time out startup.
        try {
            await execFilePromise(java, ['-version'], { windowsHide: true, timeout: 10000, signal });
        } catch {
            throw new Error('Could not start Java. Set JAVA_HOME to a working JDK and restart VS Code.');
        }
        await execFilePromise(java, ['-jar', jar, 'record', file], {
            cwd: path.dirname(file), windowsHide: true, signal
        });
    }

    async handleReadSvgFile(webview, document, message) {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        try {
            const uri = this.resolveSvgFileUri(document, message.filename);
            const bytes = await vscode.workspace.fs.readFile(uri);
            const text = Buffer.from(bytes).toString('utf8');
            await webview.postMessage({
                type: 'svgFileReadResult',
                requestId,
                ok: true,
                text
            });
        } catch (error) {
            await webview.postMessage({
                type: 'svgFileReadResult',
                requestId,
                ok: false,
                error: error && error.message ? error.message : String(error)
            });
        }
    }

    async handleReadFileContent(webview, document, message) {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        try {
            const uri = this.resolveFileUri(document, message.filename);
            const bytes = await vscode.workspace.fs.readFile(uri);
            const text = Buffer.from(bytes).toString('utf8');
            await webview.postMessage({
                type: 'fileContentReadResult',
                requestId,
                ok: true,
                text
            });
        } catch (error) {
            await webview.postMessage({
                type: 'fileContentReadResult',
                requestId,
                ok: false,
                error: error && error.message ? error.message : String(error)
            });
        }
    }

    async handleRenderPlantUmlSvg(webview, document, message) {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        try {
            const source = await this.resolvePlantUmlSource(document, message);
            const svg = await this.renderPlantUmlSourceToSvg(source);
            await webview.postMessage({
                type: 'plantUmlSvgResult',
                requestId,
                ok: true,
                svg
            });
        } catch (error) {
            await webview.postMessage({
                type: 'plantUmlSvgResult',
                requestId,
                ok: false,
                error: error && error.message ? error.message : String(error)
            });
        }
    }

    async handleStartCmdServer(webview, document, message) {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        const port = Number(message.port);
        try {
            if (!Number.isInteger(port) || port < 1 || port > 65535) {
                throw new Error('Port must be an integer from 1 to 65535.');
            }
            const documentKey = document.uri.toString();
            const serverKey = `${documentKey}\n${port}`;
            if (this.commandServers.has(serverKey)) {
                throw new Error(`Command server is already listening on port ${port}.`);
            }

            const server = net.createServer(socket => this.handleCommandSocket(webview, serverKey, socket));
            const entry = { server, documentKey, port, sockets: new Set() };
            this.commandServers.set(serverKey, entry);
            try {
                await new Promise((resolve, reject) => {
                    const onError = error => {
                        server.off('listening', onListening);
                        reject(error);
                    };
                    const onListening = () => {
                        server.off('error', onError);
                        resolve();
                    };
                    server.once('error', onError);
                    server.once('listening', onListening);
                    server.listen({ host: '127.0.0.1', port, exclusive: true });
                });
            } catch (error) {
                this.commandServers.delete(serverKey);
                throw error;
            }
            server.on('error', error => {
                vscode.window.showErrorMessage(`Spectral command server error on port ${port}: ${error.message}`);
            });
            await webview.postMessage({ type: 'cmdServerControlResult', requestId, ok: true, action: 'start', port });
        } catch (error) {
            await webview.postMessage({
                type: 'cmdServerControlResult', requestId, ok: false, action: 'start', port,
                error: error && error.message ? error.message : String(error)
            });
        }
    }

    async handleStopCmdServer(webview, document, message) {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        const port = Number(message.port);
        try {
            if (!Number.isInteger(port) || port < 1 || port > 65535) {
                throw new Error('Port must be an integer from 1 to 65535.');
            }
            const serverKey = `${document.uri.toString()}\n${port}`;
            const entry = this.commandServers.get(serverKey);
            if (!entry) {
                throw new Error(`No command server is listening on port ${port} for this editor.`);
            }
            await this.closeCommandServer(serverKey, entry);
            await webview.postMessage({ type: 'cmdServerControlResult', requestId, ok: true, action: 'stop', port });
        } catch (error) {
            await webview.postMessage({
                type: 'cmdServerControlResult', requestId, ok: false, action: 'stop', port,
                error: error && error.message ? error.message : String(error)
            });
        }
    }

    handleCommandSocket(webview, serverKey, socket) {
        const entry = this.commandServers.get(serverKey);
        if (!entry) {
            socket.destroy();
            return;
        }
        entry.sockets.add(socket);
        socket.setEncoding('utf8');
        socket.spectralCommandQueue = [];
        socket.spectralCommandBusy = false;
        let buffer = '';
        socket.on('data', chunk => {
            buffer += chunk;
            if (Buffer.byteLength(buffer, 'utf8') > 1024 * 1024) {
                socket.end('Error: command exceeds 1 MiB\0');
                return;
            }
            let delimiter;
            while ((delimiter = buffer.indexOf('\0')) !== -1) {
                const command = buffer.slice(0, delimiter);
                buffer = buffer.slice(delimiter + 1);
                if (!command.trim()) {
                    socket.write('Error: empty command\0');
                    continue;
                }
                socket.spectralCommandQueue.push(command);
            }
            this.dispatchNextSocketCommand(webview, serverKey, socket);
        });
        socket.on('close', () => {
            entry.sockets.delete(socket);
            for (const [requestId, pending] of this.pendingCommandExecutions) {
                if (pending.socket === socket) this.pendingCommandExecutions.delete(requestId);
            }
        });
        socket.on('error', () => {});
    }

    dispatchNextSocketCommand(webview, serverKey, socket) {
        if (socket.destroyed || socket.spectralCommandBusy || !socket.spectralCommandQueue.length) return;
        const command = socket.spectralCommandQueue.shift();
        const requestId = getNonce();
        socket.spectralCommandBusy = true;
        this.pendingCommandExecutions.set(requestId, { socket, serverKey, webview });
        webview.postMessage({ type: 'cmdServerCommand', requestId, command }).then(delivered => {
            if (!delivered) this.failPendingCommand(requestId, 'Webview is not available.');
        });
    }

    handleCmdServerEvalResult(message) {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        const pending = this.pendingCommandExecutions.get(requestId);
        if (!pending) return;
        this.pendingCommandExecutions.delete(requestId);
        if (pending.socket.destroyed) return;
        const prefix = message.ok ? 'Result: ' : 'Error: ';
        const value = message.ok ? message.result : message.error;
        pending.socket.write(`${prefix}${String(value == null ? '' : value).replace(/\0/g, '\\0')}\0`);
        pending.socket.spectralCommandBusy = false;
        this.dispatchNextSocketCommand(pending.webview, pending.serverKey, pending.socket);
    }

    failPendingCommand(requestId, error) {
        const pending = this.pendingCommandExecutions.get(requestId);
        if (!pending) return;
        this.pendingCommandExecutions.delete(requestId);
        if (!pending.socket.destroyed) {
            pending.socket.write(`Error: ${error}\0`);
            pending.socket.spectralCommandBusy = false;
            this.dispatchNextSocketCommand(pending.webview, pending.serverKey, pending.socket);
        }
    }

    async closeCommandServer(serverKey, entry) {
        this.commandServers.delete(serverKey);
        for (const socket of entry.sockets) socket.destroy();
        for (const [requestId, pending] of this.pendingCommandExecutions) {
            if (pending.serverKey === serverKey) this.pendingCommandExecutions.delete(requestId);
        }
        await new Promise(resolve => entry.server.close(resolve));
    }

    stopCommandServersForDocument(documentKey) {
        for (const [serverKey, entry] of this.commandServers) {
            if (entry.documentKey === documentKey) this.closeCommandServer(serverKey, entry).catch(() => {});
        }
    }

    async resolvePlantUmlSource(document, message) {
        if (typeof message.source === 'string' && message.source.trim()) {
            return message.source;
        }
        if (typeof message.filename === 'string' && message.filename.trim()) {
            const uri = this.resolveFileUri(document, message.filename);
            const bytes = await vscode.workspace.fs.readFile(uri);
            return Buffer.from(bytes).toString('utf8');
        }
        throw new Error('No PlantUML source supplied.');
    }

    async renderPlantUmlSourceToSvg(source) {
        const jarPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'plantuml.jar').fsPath;
        if (!fs.existsSync(jarPath)) {
            throw new Error(`PlantUML jar not found: ${jarPath}`);
        }

        const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spectralweb-plantuml-'));
        const inputPath = path.join(tempDir, 'diagram.puml');
        const outputPath = path.join(tempDir, 'diagram.svg');
        try {
            await fs.promises.writeFile(inputPath, source, 'utf8');
            await execFilePromise('java', ['-jar', jarPath, '-tsvg', inputPath], {
                cwd: tempDir,
                timeout: 30000,
                maxBuffer: 20 * 1024 * 1024
            });
            const svg = await fs.promises.readFile(outputPath, 'utf8');
            if (!/<svg[\s>]/i.test(svg)) {
                throw new Error('PlantUML did not produce SVG output.');
            }
            return svg;
        } finally {
            await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
    }

    resolveSvgFileUri(document, filename) {
        const raw = String(filename || '').trim();
        if (!raw) {
            throw new Error('No SVG filename supplied.');
        }
        if (!/\.svg$/i.test(raw)) {
            throw new Error('insertSvgFile only reads .svg files.');
        }
        return this.resolveFileUri(document, raw);
    }

    resolveFileUri(document, filename) {
        const raw = String(filename || '').trim();
        if (!raw) {
            throw new Error('No filename supplied.');
        }
        if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('\\\\') || raw.startsWith('/')) {
            return vscode.Uri.file(raw);
        }
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
            return vscode.Uri.parse(raw);
        }

        const baseDir = document.uri.with({ path: dirnamePath(document.uri.path) });
        const parts = raw.split(/[\\/]+/).filter(Boolean);
        return vscode.Uri.joinPath(baseDir, ...parts);
    }

    getWebviewHtml(webview, document, initialEditorHtml) {
        const nonce = getNonce();
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'editor.js'));
        const mediaScript = name => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', name));
        const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'editor.css'));
        const pluginScriptTags = this.getPluginScriptTags(webview, nonce);
        const state = JSON.stringify({
            sourceFileName: basename(document.uri),
            sourceUri: document.uri.toString(),
            richLayerFileName: `${basename(document.uri)}.html`,
            initialEditorHtml,
            editorFunctionNames: [...fs.readFileSync(
                vscode.Uri.joinPath(this.context.extensionUri, 'media', 'editor.js').fsPath, 'utf8'
            ).matchAll(/^    (?:async )?function ([A-Za-z_$][\w$]*)\(/gm)].map(match => match[1])
        }).replace(/[<>&]/g, char => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' }[char]));

        return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; media-src ${webview.cspSource} data: blob:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' 'unsafe-eval';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${styleUri}">
  <title>Spectral Web Rich Editor</title>
</head>
<body>
  <script id="spectralweb-state" type="application/json">${state}</script>
  <main class="shell">
    <div class="toolbars" id="top_toolbars" style="display: none;">
      <div class="toolbar" role="toolbar" aria-label="Spectral Web formatting toolbar">
        <details class="toolbar-menu">
          <summary title="Search options">Options</summary>
          <div class="toolbar-menu-panel">
            <label><input type="checkbox" id="showSearchResults" title="Show listing of search results"> Show search results</label>
            <label><input type="checkbox" id="doubleClickMultiwordMode" title="Double-click highlights adjacent space-separated tokens"> Double-click phrase tokens</label>
            <label><input type="checkbox" id="doubleClickPunctuationTokenMode" title="Double-click highlights tokens joined by punctuation separators"> Double-click punctuation tokens</label>
            <label><input type="checkbox" id="doubleClickHyphenatedMode" title="Double-click highlights a full hyphenated token"> Double-click hyphenated tokens</label>
            <label><input type="checkbox" id="svgPanMode"> Drag SVGs to pan</label>
            <button type="button" id="import-files">Insert files...</button>
            <button type="button" id="export-copy">Export HTML copy...</button>
            <label><input type="checkbox" id="copy-on-export"> Copy HTML on export</label>
          </div>
        </details>
        <button type="button" data-command="bold" id="boldButton" title="Boldface the selection">B</button>
        <button type="button" data-command="italic" id="italicsButton" title="Italicize the selection">I</button>
        <button type="button" data-command="underline" id="underlineButton" title="Underline the selection">U</button>
        <button type="button" data-remove-style="fontWeight" id="removeBoldButton" title="Remove boldface from selection">not B</button>
        <button type="button" data-remove-style="fontStyle" id="removeItalicsButton" title="Remove italics from selection">not I</button>
        <button type="button" data-remove-style="textDecoration" id="removeUnderlineButton" title="Remove underline from selection">not U</button>
        <button type="button" id="first-half-bold" title="Make left half of words bold faced">Bold L</button>
        <button type="button" id="second-half-bold" title="Make right half of words bold faced">Bold R</button>
        <button type="button" id="set-target" title="Set target" aria-label="Set target"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg></button>
        <button type="button" id="link-target" title="Create link to target" aria-label="Create link to target"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2"/></svg></button>
        <button type="button" id="external-link" title="Create external link" aria-label="Create external link"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M13 4h7v7m0-7-9 9m8 1v6H4V5h6"/></svg></button>
        <button type="button" id="clear-formatting" title="Clear highlighting/formatting from selection" aria-label="Clear highlighting/formatting from selection"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="m4 13 9-9a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3l-9 9H8l-4-4a2 2 0 0 1 0-3Zm4-4 8 8m-5 3h10"/></svg></button>
        <button type="button" id="clear-highlights" title="Clear temporary highlighting" aria-label="Clear temporary highlighting"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="m4 15 8-8 5 5-8 8H4zm6-6 5 5M16 4l1 1m3 3 1 1M3 22h18"/></svg></button>
        <button type="button" id="iconize-images" title="Replace selected images with reveal buttons" aria-label="Replace selected images with reveal buttons"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="m5 13 3-3 3 3 2-2 2 2m3 4h4m-2-2v4m-5 2h7"/></svg></button>
        <button type="button" id="scale-images" title="Scale selected or nearest image by percent" aria-label="Scale selected or nearest image by percent"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5M9 15l6-6m-4 0h4v4"/></svg></button>
        <button type="button" id="insert-media-file" title="Embed an image, audio, or video file">+ Media</button>
        <button type="button" id="insert-audio-recording" title="Insert audio recording (Ctrl+L)">Record audio</button>
        <button type="button" id="insert-svg-file" title="Insert an editable inline SVG file">+ SVG</button>
        <input type="color" id="editorBgColor" title="Editor Background Color" value="#e3e3e3">
        <button type="button" id="set-default-font" title="Apply the chosen font and size as editor defaults">DF</button>
        <button type="button" id="copy-editor" title="Copy editor content to clipboard" aria-label="Copy editor content to clipboard"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button>
        <button type="button" id="insert-html" title="Insert literal HTML or convert selected text to HTML">HTML</button>
        <button type="button" id="render-markdown" title="Render editor Markdown to HTML">Render MD</button>
        <button type="button" id="copy-markdown" title="Copy selection or editor as Markdown">Copy MD</button>
        <button type="button" id="js-command" title="Run JavaScript command inside the Spectral webview">JS Cmd</button>
        <button type="button" id="insert-note" title="Create note" aria-label="Create note"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M4 4h16v10l-6 6H4Zm10 16v-6h6M8 8h8m-8 4h4"/></svg></button>
        <button type="button" id="insert-attachment" title="Add attachment" aria-label="Add attachment"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="m8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8a7 7 0 0 1 10 10l-7 7"/></svg></button>
      </div>
      <div class="toolbar" role="toolbar" aria-label="Spectral Web options toolbar">
        <button type="button" id="toggle-dark-mode" aria-pressed="false" title="Toggle dark mode and invert highlight colors">Dark mode</button>
        <select id="fontChooser" title="Font for highlighters">
          <option value="No Selection">No Font Selection</option>
          <option value="Arial">Arial</option>
          <option value="Verdana">Verdana</option>
          <option value="Times New Roman">Times New Roman</option>
          <option value="Courier New">Courier New</option>
          <option value="OpenDyslexic">OpenDyslexic</option>
          <option value="OpenDyslexicMono">OpenDyslexicMono</option>
            <option value="Aptos">Aptos</option>
            <option value="Atkinson Hyperlegible">Atkinson Hyperlegible</option>
            <option value="Bahnschrift">Bahnschrift</option>
            <option value="Calibri">Calibri</option>
            <option value="Cambria">Cambria</option>
            <option value="Cascadia Code">Cascadia Code</option>
            <option value="Cascadia Mono">Cascadia Mono</option>
            <option value="Comic Sans MS">Comic Sans MS</option>
            <option value="Consolas">Consolas</option>
            <option value="DejaVu Sans">DejaVu Sans</option>
            <option value="DejaVu Sans Mono">DejaVu Sans Mono</option>
            <option value="Fira Code">Fira Code</option>
            <option value="Georgia">Georgia</option>
            <option value="Helvetica">Helvetica</option>
            <option value="IBM Plex Mono">IBM Plex Mono</option>
            <option value="Inter">Inter</option>
            <option value="JetBrains Mono">JetBrains Mono</option>
            <option value="Liberation Mono">Liberation Mono</option>
            <option value="Menlo">Menlo</option>
            <option value="Monaco">Monaco</option>
            <option value="Noto Sans">Noto Sans</option>
            <option value="Roboto">Roboto</option>
            <option value="Segoe UI">Segoe UI</option>
            <option value="Source Code Pro">Source Code Pro</option>
            <option value="Tahoma">Tahoma</option>
            <option value="Trebuchet MS">Trebuchet MS</option>
            <option value="Ubuntu Mono">Ubuntu Mono</option>
        </select>
        <button type="button" id="browse-fonts" aria-haspopup="dialog" title="Browse fonts with previews">Fonts…</button>
        <select id="sizeChooser" title="Font size for highlighters">
          <option value="0" selected>No Size Selection</option>
          <option value="1">Small</option>
          <option value="3">Normal</option>
          <option value="5">Large</option>
          <option value="7">Huge</option>
        </select>
        <input type="color" id="colorChooser" title="Foreground color for highlighters" value="#000000">
        <label><input type="checkbox" id="editableToggle" checked> Editable</label>
        <label><input type="checkbox" id="wrapToggle" checked> Wrap lines</label>
        <label><input type="checkbox" id="caseInsensitive" checked> Ignore Case</label>
        <button type="button" id="find-replace" title="Find and replace" aria-label="Find and replace"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><circle cx="10" cy="10" r="5"/><path d="m14 14 5 5m-4-15h5v5"/></svg></button>
        <button type="button" id="speak-selection" title="Read aloud the selected text" aria-label="Read aloud the selected text"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M3 9h4l5-4v14l-5-4H3Zm13 0a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12"/></svg></button>
        <button type="button" id="stop-speaking" title="Stop reading aloud" aria-label="Stop reading aloud"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><rect x="6" y="6" width="12" height="12" rx="1"/></svg></button>
        <button type="button" data-transform-case="upper" title="Uppercase selection" aria-label="Uppercase selection"><svg aria-hidden="true" focusable="false" width="20" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><text x="12" y="16" text-anchor="middle" fill="currentColor" stroke="none" font-family="monospace" font-size="13" font-weight="600">AB</text></svg></button>
        <button type="button" data-transform-case="lower" title="Lowercase selection" aria-label="Lowercase selection"><svg aria-hidden="true" focusable="false" width="20" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><text x="12" y="16" text-anchor="middle" fill="currentColor" stroke="none" font-family="monospace" font-size="13" font-weight="600">ab</text></svg></button>
        <button type="button" data-transform-case="title" title="Title-case selection" aria-label="Title-case selection"><svg aria-hidden="true" focusable="false" width="20" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><text x="12" y="16" text-anchor="middle" fill="currentColor" stroke="none" font-family="monospace" font-size="13" font-weight="600">Ab</text></svg></button>
        <button type="button" data-transform-case="camel" title="Camel-case selection" aria-label="Camel-case selection"><svg aria-hidden="true" focusable="false" width="20" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><text x="12" y="16" text-anchor="middle" fill="currentColor" stroke="none" font-family="monospace" font-size="13" font-weight="600">aB</text></svg></button>
        <button type="button" data-transform-case="snake" title="Snake-case selection" aria-label="Snake-case selection"><svg aria-hidden="true" focusable="false" width="20" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><text x="12" y="16" text-anchor="middle" fill="currentColor" stroke="none" font-family="monospace" font-size="13" font-weight="600">a_b</text></svg></button>
        <button type="button" data-transform-case="kebab" title="Kebab-case selection" aria-label="Kebab-case selection"><svg aria-hidden="true" focusable="false" width="20" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><text x="12" y="16" text-anchor="middle" fill="currentColor" stroke="none" font-family="monospace" font-size="13" font-weight="600">a-b</text></svg></button>
        <button type="button" id="increment-integers" title="Increment integers inside regex matches" aria-label="Increment integers inside regex matches"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M3 12h8m-4-4v8m7-6 4-4v12m-3 0h6"/></svg></button>
        <button type="button" id="word-count-selection" title="Word count for selection">WC</button>
        <button type="button" id="reflow-selection" title="Reflow selected text to a column width" aria-label="Reflow selected text to a column width"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M4 6h16M4 10h13a3 3 0 0 1 0 6h-6m3-3-3 3 3 3M4 20h5"/></svg></button>
        <button type="button" id="explain-selection" title="Add explanation around selection">Explain</button>
        <button type="button" id="reverse-lines" title="Reverse selected lines, or all lines with no selection" aria-label="Reverse selected lines, or all lines with no selection"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M4 6h8M4 12h6m-6 6h8m6-14v16m-3-13 3-3 3 3m-6 10 3 3 3-3"/></svg></button>
        <button type="button" id="toggleCursorModeBtn" title="Add cursors to selection or interactively add cursors" aria-label="Add cursors to selection or interactively add cursors"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M3 4h8M7 4v16m-4 0h8m2-8h8m-4-4v8"/></svg></button>
        <button type="button" id="clear-cursors" title="Clear all cursors" aria-label="Clear all cursors"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M3 4h8M7 4v16m-4 0h8m3-11 6 6m0-6-6 6"/></svg></button>
        <button type="button" id="enumerate-cursors" title="Insert incrementing labels at cursors" aria-label="Insert incrementing labels at cursors"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M3 4h8M7 4v16m-4 0h8m4-11 2-2v10m-2 0h4"/></svg></button>
        <button type="button" id="alignWithCursorsBtn" title="Align with cursors" aria-label="Align with cursors"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><path d="M4 4v16m4-12h12M8 12h8m-8 4h12"/></svg></button>
        <button type="button" id="sanitize-html" title="Sanitize">Sanitize</button>
        <button type="button" id="help-button" title="Help screen" aria-label="Help screen"><svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;pointer-events:none"><circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2m0 3h.01"/></svg></button>
      </div>
      <div class="toolbar" role="toolbar" aria-label="Spectral Web regex highlighter toolbar">
        <input type="text" id="searchBox1" data-search-colid="1" placeholder="Enter regex, press enter">
        <button type="button" data-highlight="#f0f583" data-colid="1" id="hlButton1" class="hlButton">H</button>
        <input type="text" id="searchBox2" data-search-colid="2" placeholder="Enter regex, press enter">
        <button type="button" data-highlight="#fd9f9f" data-colid="2" id="hlButton2" class="hlButton">H</button>
        <input type="text" id="searchBox3" data-search-colid="3" placeholder="Enter regex, press enter">
        <button type="button" data-highlight="#aafba2" data-colid="3" id="hlButton3" class="hlButton">H</button>
        <input type="text" id="searchBox4" data-search-colid="4" placeholder="Enter regex, press enter">
        <button type="button" data-highlight="#a5f8f8" data-colid="4" id="hlButton4" class="hlButton">H</button>
        <input type="text" id="searchBox5" data-search-colid="5" placeholder="Enter regex, press enter">
        <button type="button" data-highlight="#f997f9" data-colid="5" id="hlButton5" class="hlButton">H</button>
        <input type="text" id="searchBox6" data-search-colid="6" placeholder="Enter regex, press enter">
        <button type="button" data-highlight="#ccddf7" data-colid="6" id="hlButton6" class="hlButton">H</button>
        <input type="text" id="searchBox7" data-search-colid="7" placeholder="Enter regex, press enter">
        <button type="button" data-highlight="#e3e3e3" data-colid="7" id="hlButton7" class="hlButton">H</button>
        <button type="button" id="multi-regex-highlight" title="Highlight multiple regexes">H*</button>
      </div>
      <div class="toolbar" id="statusBar">
        <textarea id="statusText" rows="2" readonly></textarea>
        <span id="status" aria-live="polite"></span>
      </div>
      <div class="toolbar spectral-plugin-toolbar" id="spectral-plugin-toolbar" role="toolbar" aria-label="Spectral Web plugin toolbar"></div>
    </div>
    <div id="editor" class="editor" contenteditable="true" spellcheck="false" aria-label="Spectral Web editor"></div>
  </main>
  <script nonce="${nonce}" src="${mediaScript('imageAnnotation.js')}"></script>
  <script nonce="${nonce}" src="${mediaScript('latex.js')}"></script>
  <script nonce="${nonce}" src="${mediaScript('markdown.js')}"></script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
  ${pluginScriptTags}
</body>
</html>`;
    }

    getPluginScriptTags(webview, nonce) {
        const pluginDir = vscode.Uri.joinPath(this.context.extensionUri, 'plugins');
        let entries = [];
        try {
            entries = fs.readdirSync(pluginDir.fsPath, { withFileTypes: true });
        } catch {
            return '';
        }

        const pluginFiles = entries
            .filter(entry => entry.isFile())
            .map(entry => entry.name)
            .filter(name => name === 'plugins.js' || /^plugin_.*\.js$/i.test(name))
            .sort((a, b) => {
                if (a === 'plugins.js') return -1;
                if (b === 'plugins.js') return 1;
                return a.localeCompare(b);
            });

        return pluginFiles.map(name => {
            const uri = webview.asWebviewUri(vscode.Uri.joinPath(pluginDir, name));
            return `<script nonce="${nonce}" src="${escapeHtml(String(uri))}"></script>`;
        }).join('\n  ');
    }
}

function companionHtmlUri(sourceUri) {
    return vscode.Uri.joinPath(sourceUri.with({ path: dirnamePath(sourceUri.path) }), `${basename(sourceUri)}.html`);
}

function dirnamePath(path) {
    const index = path.lastIndexOf('/');
    return index <= 0 ? '/' : path.slice(0, index);
}

function basename(uri) {
    const path = typeof uri === 'string' ? uri : uri.path;
    const index = path.lastIndexOf('/');
    return index >= 0 ? decodeURIComponent(path.slice(index + 1)) : decodeURIComponent(path);
}

function execFilePromise(file, args, options) {
    return new Promise((resolve, reject) => {
        execFile(file, args, options, (error, stdout, stderr) => {
            if (error) {
                const detail = String(stderr || stdout || error.message || error).trim();
                reject(new Error(detail || `Command failed: ${file}`));
                return;
            }
            resolve({ stdout, stderr });
        });
    });
}

function textToSpectralHtml(text) {
    return escapeHtml(text)
        .replace(/\r\n/g, '<br/>')
        .replace(/\n/g, '<br/>');
}

function extractEditorInnerHtml(html) {
    const match = String(html || '').match(/(<div\b[^>]*id=["']editor["'][^>]*>)([\s\S]*)<\/div>\s*(?:<script\b|<\/body>|<\/html>|$)/i);
    if (!match) {
        return null;
    }
    // Spectral writes one framing newline on either side of the editor markup.
    // Remove only those newlines so inline SVGs and adjacent whitespace round-trip.
    if (/\bdata-source-file\s*=/.test(match[1]) && /^\r?\n/.test(match[2]) && /\r?\n$/.test(match[2])) {
        return match[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    }
    return match[2].trim();
}

function buildSpectralHtmlDocument({ sourceFileName, sourceUri, plainText, editorHtml }) {
    const metadata = JSON.stringify({
        format: 'spectralweb-vscode-html',
        version: 1,
        sourceFileName,
        sourceUri,
        savedAt: new Date().toISOString(),
        plainText
    }, null, 2).replace(/[<>&]/g, char => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' }[char]));

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="generator" content="Spectral Web Rich Editor for VS Code">
  <title>${escapeHtml(sourceFileName)} Spectral Web layer</title>
</head>
<body>
${spectralInlineStyle()}
${spectralInlineScript()}
${textPopupHtml()}
${imageViewerHtml()}
<div id="editor" class="editor" contenteditable="true" data-source-file="${escapeHtml(sourceFileName)}">
${editorHtml}
</div>
<script id="spectralweb-metadata" type="application/json">${metadata}</script>
</body>
</html>
`;
}

function spectralInlineStyle() {
    return `<style id="inline-style">
:root { --spectral-editor-font: Consolas, "Courier New", monospace; }
body { font-family: Arial, sans-serif; margin: 20px; background: #e3e3e3; color: #111111; }
.editor { font-family: var(--spectral-editor-font); font-size: medium; border: 1px solid #ccc; min-height: 600px; padding: 10px; margin-top: 5px; outline: none; width: 100%; box-sizing: border-box; overflow: auto; white-space: pre-wrap; word-break: break-word; overflow-wrap: break-word; background: #e3e3e3; color: #111111; }
.editor svg { max-width: 100%; height: auto; }
abbrev { text-decoration: underline dotted #888; text-underline-offset: 2px; cursor: help; }
.line-number { font-family: monospace; color: #777; margin-right: 0.5em; user-select: none; }
.image-button-reveal { display: inline-block; padding: 2px 6px; margin: 0 2px; border: 1px solid #888; border-radius: 4px; background: #eee; color: #111; cursor: pointer; font: 12px/1 Arial, sans-serif; }
audio { vertical-align: middle; }
video { max-width: 100%; background: #000; }
.note-button { width: 24px; height: 24px; background-color: #ffeb3b; border: 1px solid #999; border-radius: 4px; cursor: pointer; font-size: 14px; line-height: 1; text-align: center; padding: 0; }
.highlight1 { background-color: #f0f583; }
.highlight2 { background-color: #fd9f9f; }
.highlight3 { background-color: #aafba2; }
.highlight4 { background-color: #a5f8f8; }
.highlight5 { background-color: #f997f9; }
.highlight6 { background-color: #ccddf7; }
.highlight7 { background-color: #e3e3e3; }
.spectral-attachment { color: blue; text-decoration: underline; cursor: pointer; }
#textPopup { display: none; position: fixed; top: 15%; left: 50%; transform: translateX(-50%); width: min(760px, calc(100vw - 32px)); background: #fffef8; color: #111111; border: 1px solid #777; box-shadow: 0 2px 18px rgba(0,0,0,0.35); padding: 10px; z-index: 10; }
#popupTextarea { box-sizing: border-box; width: 100%; height: 260px; resize: vertical; margin-bottom: 8px; font-family: var(--spectral-editor-font); }
#imageViewerPopup { display: none; position: fixed; inset: 24px; background: #fff; color: #111; border: 1px solid #777; box-shadow: 0 2px 18px rgba(0,0,0,0.35); z-index: 11; }
.image-viewer-header { padding: 6px 10px; border-bottom: 1px solid #ddd; }
#imageViewerBody { height: calc(100% - 42px); display: flex; align-items: center; justify-content: center; overflow: auto; background: #f8f8f8; }
#imageViewerBody img { max-width: 100%; max-height: 100%; height: auto; }
</style>`;
}

function spectralInlineScript() {
    return `<script id="inline-script">
var Base64 = {
  encode: function(input) { return btoa(unescape(encodeURIComponent(String(input || '')))); },
  decode: function(input) { try { return decodeURIComponent(escape(atob(input || ''))); } catch (err) { return ''; } }
};
var textPopupCallback = null;
let activeSpeech = null;

function setSpeechButtonState(targetId, speaking) {
    const button = targetId && document.getElementById(targetId + '-read-aloud');
    if (button) {
        button.textContent = speaking ? 'Stop reading' : 'Read aloud';
        button.setAttribute('aria-pressed', String(speaking));
    }
    const stopButton = document.getElementById('stopSpeakingBtn');
    if (stopButton) stopButton.style.display = speaking ? 'block' : 'none';
}

function reportSpeechStatus(message) {
    if (typeof setStatus === 'function') setStatus(message);
}

function cancelSpeech() {
    const previous = activeSpeech;
    activeSpeech = null;
    if (previous) setSpeechButtonState(previous.targetId, false);
    window.speechSynthesis?.cancel();
}

function speakText(text, targetId = '') {
    text = String(text || '').trim();
    if (!text) {
        reportSpeechStatus('No text to read aloud.');
        return;
    }
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance !== 'function') {
        reportSpeechStatus('Speech synthesis is not available.');
        return;
    }
    cancelSpeech();
    const utterance = new SpeechSynthesisUtterance(text);
    const run = { utterance, targetId };
    activeSpeech = run;
    setSpeechButtonState(targetId, true);
    const finish = message => {
        if (activeSpeech !== run) return;
        activeSpeech = null;
        setSpeechButtonState(targetId, false);
        reportSpeechStatus(message);
    };
    utterance.onend = () => finish('Finished reading aloud.');
    utterance.onerror = () => finish('Could not read the text aloud.');
    try {
        window.speechSynthesis.speak(utterance);
        reportSpeechStatus('Reading aloud.');
    } catch (_) {
        finish('Could not read the text aloud.');
    }
}

function togglePopupSpeech(targetId) {
    if (activeSpeech?.targetId === targetId) {
        stopSpeaking();
        return;
    }
    const target = document.getElementById(targetId);
    if (!target) return;
    speakText(target.matches('textarea,input') ? target.value : (target.innerText || target.textContent), targetId);
}

function stopSpeaking() {
    cancelSpeech();
    reportSpeechStatus('Speech stopped.');
}

function stopPopupSpeech(targetId) {
    if (activeSpeech?.targetId === targetId) stopSpeaking();
}

function showTextPopup(callback, heading, initialText) {
  stopPopupSpeech('popupTextarea');
  textPopupCallback = callback;
  document.getElementById('popupTextAreaHeading').innerText = heading || '';
  document.getElementById('popupTextarea').value = initialText || '';
  document.getElementById('textPopup').style.display = 'block';
  document.getElementById('popupTextarea').focus();
}
function submitTextPopup() {
  var text = document.getElementById('popupTextarea').value;
  closeTextPopup();
  if (textPopupCallback) textPopupCallback(text);
}
function closeTextPopup() { stopPopupSpeech('popupTextarea'); document.getElementById('textPopup').style.display = 'none'; }
function showImageFromButton(btn) {
  var html = Base64.decode(btn.getAttribute('data-imghtml') || '');
  var viewer = document.getElementById('imageViewerPopup');
  var body = document.getElementById('imageViewerBody');
  if (!viewer || !body) return;
  body.innerHTML = html;
  viewer.style.display = 'block';
}
function closeImageViewer() { document.getElementById('imageViewerPopup').style.display = 'none'; }
function dataUrlToBlob(dataURL) {
  var parts = String(dataURL || '').split(',');
  var mime = (parts[0].match(/:(.*?);/) || [])[1] || 'application/octet-stream';
  var binary = atob(parts[1] || '');
  var bytes = new Uint8Array(binary.length);
  for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
function hydrateEmbeddedVideoSources(root) {
  (root || document).querySelectorAll('video[data-spectral-video-src], video[src^="data:video/"]').forEach(function(video) {
    var dataURL = video.getAttribute('data-spectral-video-src') || video.getAttribute('src') || '';
    if (!dataURL || dataURL.indexOf('data:video/') !== 0) return;
    video.setAttribute('data-spectral-video-src', dataURL);
    video.src = URL.createObjectURL(dataUrlToBlob(dataURL));
    video.load();
  });
}
function showNoteEditPopup(event) {
  var target = event.currentTarget || event.target;
  var initialMsg = Base64.decode(target.getAttribute('data-message') || '');
  showTextPopup(function(text) {
    target.setAttribute('data-message', Base64.encode(text));
  }, 'Edit Note:', initialMsg);
}
function noteButtonClickHandler(event) {
  event.preventDefault();
  showNoteEditPopup(event);
}
document.addEventListener('DOMContentLoaded', function() {
  document.querySelectorAll('#editor .note-button').forEach(function(btn) {
    btn.addEventListener('click', noteButtonClickHandler);
  });
  document.querySelectorAll('#editor a[data-select-id], #editor area[data-select-id]').forEach(function(anchor) {
    anchor.addEventListener('click', function(event) {
      event.preventDefault();
      selectText(anchor.getAttribute('data-select-id'));
    });
  });
  document.querySelectorAll('#editor .image-button-reveal').forEach(function(btn) {
    btn.addEventListener('click', function() { showImageFromButton(btn); });
  });
  hydrateEmbeddedVideoSources(document.getElementById('editor'));
});
function selectLinkTargetRange(range, element) {
    const targetId = element.getAttribute('data-spectral-link-target');
    const label = targetId && element.closest('text');
    if (label) {
        const parts = Array.from(label.querySelectorAll('[data-spectral-link-target]'))
            .filter(part => part.getAttribute('data-spectral-link-target') === targetId);
        if (parts.length) {
            range.setStartBefore(parts[0]);
            range.setEndAfter(parts[parts.length - 1]);
            return;
        }
    }
    range.selectNode(element);
}
function selectText(containerid) {
  var element = document.getElementById(containerid);
  if (!element) return;
  var range = document.createRange();
  selectLinkTargetRange(range, element);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  element.scrollIntoView();
}
</script>`;
}

function textPopupHtml() {
    return `<div id="textPopup">
  <div id="popupTextAreaHeading">Note</div>
  <textarea id="popupTextarea"></textarea>
  <div>
    <button type="button" id="popupTextarea-read-aloud" title="Read the popup text aloud; click again to stop" aria-pressed="false" onclick="togglePopupSpeech('popupTextarea')">Read aloud</button>
    <button type="button" onclick="submitTextPopup()">OK</button>
    <button type="button" onclick="closeTextPopup()">Cancel</button>
  </div>
</div>`;
}

function imageViewerHtml() {
    return `<div id="imageViewerPopup">
  <div class="image-viewer-header"><button type="button" onclick="closeImageViewer()">Close</button></div>
  <div id="imageViewerBody"></div>
</div>`;
}

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getNonce() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let text = '';
    for (let i = 0; i < 32; i++) {
        text += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    }
    return text;
}

module.exports = { activate, deactivate, SpectralWebEditorProvider };
