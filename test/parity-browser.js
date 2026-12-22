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
        const linkedCompanion = buildSpectralHtmlDocument({
            sourceFileName: 'links.java', sourceUri: 'file:///links.java', plainText: 'jump',
            editorHtml: '<p><a href="#svg-dest" data-select-id="svg-dest">jump</a></p>'
                + '<svg xmlns="http://www.w3.org/2000/svg"><text>'
                + '<tspan id="svg-dest" data-spectral-link-target="svg-dest">SVG</tspan>'
                + '<tspan data-spectral-link-target="svg-dest"> target</tspan></text></svg>'
                + '<button class="note-button" data-message="bm90ZQ==">N</button>'
        });
        const verifyCompanionLinks = function () {
            const result = document.createElement('output');
            result.id = 'test-result';
            document.body.append(result);
            document.querySelector('#editor a').click();
            if (getSelection().toString() !== 'SVG target') {
                result.textContent = 'FAIL: exported HTML did not select the whole SVG target';
                return;
            }
            let utterance, cancelled = 0;
            Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
                speak: value => { utterance = value; }, cancel: () => { cancelled++; }
            } });
            window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
            document.querySelector('#editor .note-button').click();
            if (getComputedStyle(document.getElementById('popupTextarea')).fontFamily !== getComputedStyle(document.getElementById('editor')).fontFamily) {
                result.textContent = 'FAIL: exported note popup does not use the editor font';
                return;
            }
            const button = document.getElementById('popupTextarea-read-aloud');
            button.click();
            if (utterance?.text !== 'note' || button.getAttribute('aria-pressed') !== 'true') {
                result.textContent = 'FAIL: exported note read-aloud failed';
                return;
            }
            closeTextPopup();
            result.textContent = cancelled === 2 && button.getAttribute('aria-pressed') === 'false'
                ? 'PASS: exported HTML follows a multipart SVG target and reads notes aloud'
                : 'FAIL: exported note speech did not stop';
        };
        await exercise('linked-companion', linkedCompanion.replace('</body>', () =>
            '<script>document.addEventListener("DOMContentLoaded", ' + verifyCompanionLinks.toString() + ');</script></body>'));
        const standalonePath = process.env.SPECTRAL_STANDALONE_HTML || path.join(root, '..', 'spectralMultiCursor.html');
        if (!process.env.SPECTRAL_STANDALONE_HTML && !fs.existsSync(standalonePath)) {
            console.log('SKIP: standalone editor fixture is unavailable');
            return;
        }
        const source = fs.readFileSync(standalonePath, 'utf8')
            .replace(/<script src="https:\/\/sdk\.amazonaws\.com[^"]*"><\/script>/, '');
        const runStandalone = async function (saved, svgFixture) {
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
                const defaultFont = getComputedStyle(editor).fontFamily;
                for (const target of ['#popupTextarea', '#diffNotesBody', '#cmdHelpBody', '#searchResults1listing']) {
                    if (getComputedStyle(document.querySelector(target)).fontFamily !== defaultFont) {
                        throw Error('Standalone output popup did not use the default editor font: ' + target + ' [' + getComputedStyle(document.querySelector(target)).fontFamily + '] versus [' + defaultFont + ']');
                    }
                }
                const spoken = [];
                let cancelled = 0;
                Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
                    speak: utterance => spoken.push(utterance), cancel: () => { cancelled++; }
                } });
                window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
                const readButton = document.querySelector('#popupTextarea-read-aloud');
                readButton.click();
                if (spoken.at(-1).text !== 'note' || readButton.getAttribute('aria-pressed') !== 'true') throw Error('Standalone note read-aloud failed');
                readButton.click();
                if (cancelled !== 2 || readButton.getAttribute('aria-pressed') !== 'false') throw Error('Standalone note speech did not stop');
                document.querySelector('#popupTextarea').value = 'Unsaved edit';
                readButton.click();
                if (spoken.at(-1).text !== 'Unsaved edit') throw Error('Standalone did not read current popup text');
                spoken.at(-1).onerror();
                if (readButton.getAttribute('aria-pressed') !== 'false') throw Error('Standalone speech error did not reset the control');
                readButton.click();
                document.querySelector('#popupTextCloseButton').click();
                if (cancelled !== 5 || readButton.getAttribute('aria-pressed') !== 'false') throw Error('Standalone did not stop speech on popup close');
                showTextPopup('Read-only text');
                readButton.click();
                if (spoken.at(-1).text !== 'Read-only text') throw Error('Standalone read-only popup speech failed');
                closeTextPopup();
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
                editor.innerHTML = '<p>code target</p><svg xmlns="http://www.w3.org/2000/svg">'
                    + '<text>pre <tspan fill="red">link</tspan> label post</text><text><tspan>SVG</tspan> target</text></svg><p>jump</p>';
                function selectLinkText(start, startOffset, end, endOffset) {
                    const range = document.createRange();
                    range.setStart(start, startOffset);
                    range.setEnd(end, endOffset);
                    selection.removeAllRanges();
                    selection.addRange(range);
                    saveEditorRange();
                }
                const code = editor.firstElementChild.firstChild;
                selectLinkText(code, 0, code, code.length);
                target();
                const labels = editor.querySelectorAll('svg text');
                selectLinkText(labels[0].querySelector('tspan').firstChild, 0, labels[0].lastChild, 6);
                link();
                const svgLinks = labels[0].querySelectorAll('a[data-select-id]');
                if (svgLinks.length !== 2 || svgLinks[0].namespaceURI !== 'http://www.w3.org/2000/svg'
                    || labels[0].textContent !== 'pre link label post') throw Error('Standalone SVG link wrapping failed');
                svgLinks[1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                if (selection.toString() !== 'code target') throw Error('Standalone SVG link navigation failed');
                const labelMarkup = labels[0].outerHTML;
                labels[0].closest('svg').setAttribute('contenteditable', 'false');
                svgLinks[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
                const dialog = document.querySelector('#input-popup-modal');
                const fields = [...dialog.querySelectorAll('input')];
                if (fields.map(field => field.value).join('') !== 'pre link label post') throw Error('Standalone embedded SVG editor did not open styled text segments');
                fields.find(field => field.value === 'link').value = 'edited';
                dialog.querySelector('button[type="submit"]').click();
                if (labels[0].textContent !== 'pre edited label post' || !labels[0].querySelector('tspan[fill="red"]')
                    || !labels[0].querySelector('a[data-select-id]')) throw Error('Standalone SVG label edit lost text styling or hyperlinks');
                const editedMarkup = labels[0].outerHTML;
                svgLinks[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
                const cancelDialog = document.querySelector('#input-popup-modal');
                cancelDialog.querySelector('input').value = 'cancelled';
                cancelDialog.querySelector('button[type="button"]').click();
                if (labels[0].outerHTML !== editedMarkup || labelMarkup === editedMarkup) throw Error('Standalone SVG edit cancellation failed');
                selectLinkText(labels[1].querySelector('tspan').firstChild, 0, labels[1].lastChild, 7);
                target();
                const jump = editor.lastElementChild.firstChild;
                selectLinkText(jump, 0, jump, jump.length);
                link();
                editor.innerHTML = editor.innerHTML;
                hydrateEditorControls(editor);
                editor.querySelector('p:last-child a').click();
                if (selection.toString() !== 'SVG target') throw Error('Standalone SVG target failed after reopening');
                // Save through the actual local download path and reopen through the file chooser.
                editor.setAttribute('style', 'width: 720px; font-family: Consolas; font-size: 20px; white-space: pre;');
                editor.innerHTML = '  lead <div style="display:flex;gap:14px;align-items:flex-start">'
                    + '<span style="display:inline-flex;flex-direction:column;width:200px">'
                    + '<svg class="layout-test" xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">'
                    + '<style>.layout-fill { fill: red; }</style><g transform="scale(0.5)"><rect class="layout-fill" width="100" height="100"/></g></svg></span>'
                    + '<span style="display:inline-flex;flex-direction:column;width:300px">'
                    + '<svg xmlns="http://www.w3.org/2000/svg" style="width:80%;height:auto" width="300" height="100" viewBox="0 0 300 100">'
                    + '<g transform="translate(10 5)"><text>SVG text</text></g></svg></span></div>  '
                    + svgFixture;
                removeImportedEditorCss();
                const layoutStyles = document.createElement('style');
                layoutStyles.id = IMPORTED_EDITOR_CSS_STYLE_ID;
                layoutStyles.textContent = '#editor .layout-test { width: 75%; height: auto; }';
                document.getElementById('inline-style').after(layoutStyles);
                function measure() {
                    const origin = editor.getBoundingClientRect();
                    return Array.from(editor.querySelectorAll('svg'), svg => {
                        const rect = svg.getBoundingClientRect();
                        return {
                            markup: svg.outerHTML, parentStyle: svg.parentElement.getAttribute('style'),
                            geometry: [rect.width, rect.height, rect.x - origin.x + editor.scrollLeft,
                                rect.y - origin.y + editor.scrollTop]
                        };
                    });
                }
                hydrateEditorControls(editor);
                const before = measure();
                const rootStyle = editor.getAttribute('style');
                const layoutMarkup = editor.innerHTML;
                async function roundTrip() {
                    let savedBlob;
                    const originalCreateUrl = URL.createObjectURL;
                    const originalClick = HTMLAnchorElement.prototype.click;
                    URL.createObjectURL = blob => { savedBlob = blob; return 'blob:test'; };
                    HTMLAnchorElement.prototype.click = function () {};
                    try { saveInnerHtmlLocally(); }
                    finally { URL.createObjectURL = originalCreateUrl; HTMLAnchorElement.prototype.click = originalClick; }
                    if (!savedBlob) throw Error('Standalone did not save a local HTML blob');
                    const html = await savedBlob.text();
                    if (!html.startsWith('<!DOCTYPE html>')) throw Error('Standalone save uses quirks mode');
                    editor.removeAttribute('style');
                    editor.innerHTML = '';
                    removeImportedEditorCss();
                    const files = new DataTransfer();
                    files.items.add(new File([html], 'layout.html', { type: 'text/html' }));
                    input.files = files.files;
                    input.dispatchEvent(new Event('change'));
                    for (let i = 0; fileLoadInProgress && i < 100; i++)
                        await new Promise(done => setTimeout(done, 10));
                    if (editor.getAttribute('style') !== rootStyle || editor.innerHTML !== layoutMarkup
                        || document.getElementById(IMPORTED_EDITOR_CSS_STYLE_ID)?.textContent !== layoutStyles.textContent)
                        throw Error('Standalone save/reopen lost editor markup or changed layout CSS');
                    const after = measure();
                    if (after.length !== before.length || after.some((svg, i) =>
                        svg.markup !== before[i].markup || svg.parentStyle !== before[i].parentStyle ||
                        svg.geometry.some((value, j) => Math.abs(value - before[i].geometry[j]) > 1)))
                        throw Error('Standalone save/reopen changed SVG sizes, positions, or transforms');
                }
                await roundTrip();
                await roundTrip();
                output.textContent = 'PASS: standalone companion, note, caret, escaped quote matching, outer-brace navigation, Gemini LaTeX, SVG hyperlinks, and '
                    + before.length + ' SVGs retain their sizes and positions across two saves and reopens';
            } catch (err) { output.textContent = 'FAIL: ' + err.message; }
        };
        const svgFixture = process.env.SPECTRAL_SVG_LAYOUT_FIXTURE
            ? extractEditorInnerHtml(fs.readFileSync(process.env.SPECTRAL_SVG_LAYOUT_FIXTURE, 'utf8')) : '';
        await exercise('standalone', source.replace(/<\/body>(?=\s*<\/html>\s*$)/, () => '<script>(' + runStandalone.toString() + ')('
            + JSON.stringify(companion).replace(/</g, '\\u003c') + ','
            + JSON.stringify(svgFixture).replace(/</g, '\\u003c') + ')</script></body>'));
    } finally {
        // Only remove the unique profile and fixture created above.
        if (path.dirname(tmp) === path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('spectral-parity-')) {
            fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        }
    }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
