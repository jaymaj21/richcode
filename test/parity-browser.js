// Exercise the production HTML, styles, scripts and plugins without installing an extension host.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const root = path.resolve(__dirname, '..');
const chrome = process.env.CHROME_PATH || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome'
].find(file => fs.existsSync(file));
const mock = { Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) } };
const load = new Function('require', 'module', fs.readFileSync(path.join(root, 'extension.js'), 'utf8')
    + '\nreturn { SpectralWebEditorProvider, buildSpectralHtmlDocument, extractEditorInnerHtml };');
const { SpectralWebEditorProvider, buildSpectralHtmlDocument, extractEditorInnerHtml } =
    load(name => name === 'vscode' ? mock : require(name), {});
const provider = new SpectralWebEditorProvider({ extensionUri: { fsPath: root } });
const webview = { cspSource: 'file:', asWebviewUri: uri => pathToFileURL(uri.fsPath).href };
const doc = { uri: { path: '/fixture.java' } };
const fixture = 'one two three four five<button class="note-button" data-message="bm90ZQ==">N</button>';
async function run() {
    if (!chrome) throw new Error('Set CHROME_PATH to Chrome, Chromium or Edge.');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spectral-parity-'));
    try {
        const companion = buildSpectralHtmlDocument({ sourceFileName: 'fixture.java', sourceUri: 'file:///fixture.java',
            plainText: 'one two three four five', editorHtml: fixture });
        const diagram = await provider.renderPlantUmlSourceToSvg('@startuml\nAlice -> Bob: hello\n@enduml');
        if (!diagram.includes('hello')) throw Error('PlantUML did not render the test diagram.');
        let html = provider.getWebviewHtml(webview, doc, extractEditorInnerHtml(companion));
        const nonce = html.match(/<script nonce="([^"]+)"/)[1];
        const script = code => '<script nonce="' + nonce + '">' + code + '</script>';
        html = html.replace('<body>', '<body>' + script(
            'window.testErrors=[];window.addEventListener("error",e=>testErrors.push(e.message));'
            + 'window.messages=[];window.acquireVsCodeApi=()=>({postMessage:m=>messages.push(m)});'
            + 'window.testDiagram=' + JSON.stringify(diagram).replace(/</g, '\\u003c') + ';'));
        const tests = fs.readFileSync(path.join(__dirname, 'webview-cases.js'), 'utf8');
        html = html.replace('</body>', () => script(tests) + '</body>');
        async function exercise(name, contents) {
            const file = path.join(tmp, name + '.html');
            fs.writeFileSync(file, contents);
            const { stdout } = await promisify(execFile)(chrome, ['--headless=new', '--disable-gpu',
            '--disable-background-networking', '--disable-extensions', '--no-first-run',
            '--user-data-dir=' + path.join(tmp, 'profile'), '--virtual-time-budget=5000',
            '--dump-dom', pathToFileURL(file).href], { timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
            const result = stdout.match(/<output id="test-result">([^<]*)<\/output>/);
            if (!result?.[1]?.startsWith('PASS:')) throw new Error(result?.[1] || name + ' did not finish');
            console.log(result[1]);
        }
        await exercise('webview', html);
        const standalonePath = process.env.SPECTRAL_STANDALONE_HTML || path.join(root, '..', 'spectralMultiCursor.html');
        if (!process.env.SPECTRAL_STANDALONE_HTML && !fs.existsSync(standalonePath)) {
            console.log('SKIP: standalone editor fixture is unavailable');
            return;
        }
        const source = fs.readFileSync(standalonePath, 'utf8')
            .replace(/<script src="https:\/\/sdk\.amazonaws\.com[^"]*"><\/script>/, '');
        const runStandalone = async function (saved) {
            const output = document.createElement('output');
            output.id = 'test-result';
            document.body.append(output);
            try {
                const editor = document.querySelector('#editor');
                const defaultStyle = getComputedStyle(editor);
                if (defaultStyle.backgroundColor !== 'rgb(227, 227, 227)'
                    || !defaultStyle.fontFamily.startsWith('Consolas') || defaultStyle.fontSize !== '16px'
                    || document.querySelector('#editorBgColor').value !== '#e3e3e3') {
                    throw Error('Standalone editor defaults did not match light gray and Normal Consolas');
                }
                const chrome = [document.body, ...document.querySelectorAll('#top_toolbars .toolbar'),
                    document.querySelector('#statusText'), document.querySelector('#hlButton7')];
                if (chrome.some(node => getComputedStyle(node).backgroundColor !== 'rgb(227, 227, 227)')) {
                    throw Error('Standalone editor chrome did not use the editor background');
                }
                const data = new DataTransfer();
                data.items.add(new File([saved], 'fixture.java.html', { type: 'text/html' }));
                const input = document.querySelector('#fileLoader');
                input.files = data.files;
                input.dispatchEvent(new Event('change'));
                for (let i = 0; !document.querySelector('#editor .note-button') && i < 100; i++)
                    await new Promise(done => setTimeout(done, 10));
                document.querySelector('#editor .note-button').click();
                if (document.querySelector('#popupTextarea').value !== 'note') throw Error('Note did not reopen');
                const selection = window.getSelection();
                selection.collapse(editor, 0);
                evaluateJsCommand('placeCursorAtEnd()');
                if (!selection.isCollapsed || selection.anchorNode !== editor
                    || selection.anchorOffset !== editor.childNodes.length) {
                    throw Error('Standalone placeCursorAtEnd did not move the insertion caret');
                }
                const darkToggle = document.querySelector('#toggle-dark-mode');
                const root = document.documentElement;
                const originalMarkup = editor.innerHTML;
                const originalColor = document.querySelector('#editorBgColor').value;
                darkToggle.click();
                if (darkToggle.getAttribute('aria-pressed') !== 'true' || getComputedStyle(root).filter !== 'invert(1)') {
                    throw Error('Standalone dark mode did not invert the page');
                }
                evaluateJsCommand('darken(false)');
                if (darkToggle.getAttribute('aria-pressed') !== 'false' || getComputedStyle(root).filter !== 'none'
                    || editor.innerHTML !== originalMarkup || document.querySelector('#editorBgColor').value !== originalColor) {
                    throw Error('Standalone dark mode changed the stored document or failed to reset the view');
                }
                document.querySelector('#browse-fonts').click();
                const fontPicker = document.querySelector('#font-picker');
                const fontSearch = fontPicker.querySelector('input');
                if (!fontPicker.open || !fontPicker.querySelector('.font-sample')) throw Error('Standalone font previews missing');
                fontSearch.value = 'Spectral Typed Font';
                fontPicker.querySelector('.use-font').click();
                if (fontPicker.open || document.querySelector('#fontChooser').value !== 'Spectral Typed Font') {
                    throw Error('Standalone font picker did not accept a typed family');
                }
                const slash = String.fromCharCode(92);
                const inside = 'a' + slash + "'b" + slash.repeat(2);
                for (const fromRight of [false, true]) {
                    editor.textContent = "'" + inside + "'";
                    editor.focus();
                    selection.collapse(editor.firstChild, fromRight ? editor.textContent.length : 0);
                    editor.dispatchEvent(new KeyboardEvent('keydown', {
                        key: 'm', ctrlKey: true, altKey: true, bubbles: true, cancelable: true
                    }));
                    if (selection.toString() !== inside || editor.querySelectorAll('.highlight').length !== 2) {
                        throw Error('Standalone quote matching failed');
                    }
                }
                editor.innerHTML = '{<b>{</b>done} <i>{</i>here}}';
                editor.focus();
                selection.collapse(editor.querySelector('i').nextSibling, 4);
                for (const expected of [8, 0]) {
                    editor.dispatchEvent(new KeyboardEvent('keydown', {
                        key: 'b', ctrlKey: true, altKey: true, bubbles: true, cancelable: true
                    }));
                    const before = document.createRange();
                    before.selectNodeContents(editor);
                    before.setEnd(selection.anchorNode, selection.anchorOffset);
                    if (!selection.isCollapsed || before.toString().length !== expected) {
                        throw Error('Standalone outer-brace navigation failed');
                    }
                }
                if (editor.querySelectorAll('.highlight').length !== 2) {
                    throw Error('Standalone outer-brace highlights missing');
                }
                editor.innerHTML = '<h3>Definitions</h3><p>For <strong>$v_p$</strong> and $k = '
                    + String.raw`\frac{2\pi}{\lambda}$</p>`
                    + '<ul><li>Phase velocity<div>$$v_p = <span>'
                    + String.raw`\frac{\omega}{k}</span>$$</div></li></ul>`
                    + '<table><tbody><tr><td>Formula</td><td>$v_<em>g</em> = '
                    + String.raw`\frac{d\omega}{dk}$</td></tr></tbody></table>`
                    + '<p>Prices $5 and $10. Ordinary 50% &amp; $x$.</p>'
                    + '<p>Use <code>$foo_bar$</code> literally.</p><pre><code>$$literal$$</code></pre>'
                    + '<math><semantics><mi>x</mi><annotation encoding="application/x-tex">x^2</annotation></semantics></math>';
                const sourceMarkup = editor.innerHTML;
                const gemini = exportGeminiToLatex();
                for (const fragment of [
                    '\\paragraph*{Definitions}', '\\textbf{$v_p$}', '$k = \\frac{2\\pi}{\\lambda}$',
                    '\\[\nv_p = \\frac{\\omega}{k}\n\\]', 'Formula & $v_g = \\frac{d\\omega}{dk}$',
                    'Prices \\$5 and \\$10. Ordinary 50\\% \\& $x$.', '\\texttt{\\$foo\\_bar\\$}',
                    '\\begin{verbatim}\n$$literal$$\n\\end{verbatim}', '$x^2$'
                ]) {
                    if (!gemini.includes(fragment)) throw Error('Missing Gemini export fragment: ' + fragment + '\n' + gemini);
                }
                if (editor.innerHTML !== sourceMarkup || !exportEditorToLatex().includes('\\$v\\_p\\$')) {
                    throw Error('Gemini export changed the editor or regular LaTeX conversion');
                }
                let copied;
                Object.defineProperty(navigator, 'clipboard', {
                    configurable: true, value: { writeText: async text => { copied = text; } }
                });
                window.alert = () => {};
                if (await geminitolatex() !== gemini || copied !== gemini) throw Error('Gemini command did not copy LaTeX');
                editor.focus();
                const closeBrace = () => editor.dispatchEvent(new KeyboardEvent('keydown',
                    { key: '}', bubbles: true, cancelable: true }));
                editor.textContent = 'abc';
                selection.collapse(editor.firstChild, 2);
                if (!closeBrace() || !selection.isCollapsed) throw Error('Closing brace blocked in text');
                editor.textContent = 'x\n        ';
                selection.collapse(editor.firstChild, editor.textContent.length);
                if (!closeBrace() || selection.toString() !== '    ') throw Error('Closing brace dedent failed');
                output.textContent = 'PASS: standalone companion, note, caret, escaped quote matching, outer-brace navigation, and Gemini LaTeX';
            } catch (err) { output.textContent = 'FAIL: ' + err.message; }
        };
        await exercise('standalone', source.replace(/<\/body>(?=\s*<\/html>\s*$)/, () => '<script>(' + runStandalone.toString() + ')('
            + JSON.stringify(companion).replace(/</g, '\\u003c') + ')</script></body>'));
    } finally {
        // Only remove the unique profile and fixture created above.
        if (path.dirname(tmp) === path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('spectral-parity-')) {
            fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        }
    }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
