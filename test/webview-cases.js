(async () => {
    const output = document.createElement('output');
    output.id = 'test-result';
    document.body.appendChild(output);
    const checks = [];
    const check = (ok, name) => { if (!ok) throw Error(name); checks.push(name); };
    const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
    const key = (target, key, options) => target.dispatchEvent(new KeyboardEvent('keydown',
        { key, bubbles: true, cancelable: true, ...options }));
    const $ = id => document.getElementById(id);
    try {
        check(window.Spectral && !testErrors.length, 'webview startup: ' + testErrors.join(', '));
        const api = window.Spectral;
        const editor = api.editor;
        const toolbar = $('top_toolbars');
        check(getComputedStyle(editor).backgroundColor === 'rgb(227, 227, 227)'
            && getComputedStyle(editor).fontFamily.startsWith('Consolas')
            && getComputedStyle(editor).fontSize === '16px'
            && $('editorBgColor').value === '#e3e3e3', 'Editor starts with the gray background and Normal Consolas');
        check(getComputedStyle(toolbar).display === 'none', 'toolbar hidden on load');
        key(editor, 'b', { ctrlKey: true });
        check(getComputedStyle(toolbar).display !== 'none', 'Ctrl+B opens toolbar');
        const chrome = [document.body, toolbar.querySelector('.toolbar'), $('set-default-font'),
            toolbar.querySelector('.toolbar-menu-panel'), $('statusText'), $('hlButton7')];
        check(chrome.every(node => getComputedStyle(node).backgroundColor === 'rgb(227, 227, 227)'),
            'Editor chrome uses the same gray as the editor');
        editor.querySelector('.note-button').click();
        check($('popupTextarea').value === 'note', 'reopened companion note');
        const command = async expression => {
            $('js-command').click();
            await tick(20);
            const input = $('jsCommandInput');
            input.value = expression;
            key(input, 'Enter');
            await tick();
            if ($('status').textContent.includes('JS Cmd error:')) throw Error($('status').textContent);
        };
        api.setEditorHtml('<span class="highlight1">let </span>'
            + '<span style="background-color:rgb(240,160,80)">x = 1;</span>'
            + '<svg xmlns="http://www.w3.org/2000/svg"><text><tspan data-spectral-svg-hl="1" stroke="#ffaabb">label</tspan></text></svg>'
            + '<img alt="photo">');
        $('browse-fonts').click();
        const fontPicker = $('font-picker');
        const fontSearch = $('font-search');
        window.queryLocalFonts = async () => [{ family: 'Spectral Test Mono' }, { family: 'Spectral Test Mono' }];
        fontPicker.querySelector('.load-fonts').click();
        await tick();
        fontSearch.value = 'spectral test';
        fontSearch.dispatchEvent(new Event('input'));
        const previews = fontPicker.querySelectorAll('.font-list button');
        check(fontPicker.open && previews.length === 1 && previews[0].textContent.includes('Spectral Test Mono'),
            'Fonts picker loads unique installed families and filters live previews');
        previews[0].click();
        check(!fontPicker.open && $('fontChooser').value === 'Spectral Test Mono',
            'Fonts picker selects a locally listed family in the toolbar');
        $('fontChooser').value = 'No Selection';
        delete window.queryLocalFonts;
        const fontChooser = $('fontChooser');
        const sizeChooser = $('sizeChooser');
        const fontButton = $('set-default-font');
        const initialSize = getComputedStyle(editor).fontSize;
        const fontTestMarkup = editor.innerHTML;
        fontChooser.value = 'Verdana';
        fontButton.click();
        check(getComputedStyle(editor.firstElementChild).fontFamily === 'Verdana'
            && getComputedStyle(editor).fontSize === initialSize, 'DF applies the selected font to unstyled text');
        fontChooser.value = 'No Selection';
        sizeChooser.value = '5';
        fontButton.click();
        check(editor.style.fontSize === 'x-large' && getComputedStyle(editor).fontFamily === 'Verdana'
            && editor.innerHTML === fontTestMarkup, 'DF applies size independently and preserves rich markup');
        sizeChooser.value = '0';
        editor.style.removeProperty('font-family');
        editor.style.removeProperty('font-size');
        const darkToggle = $('toggle-dark-mode');
        const lightMarkup = api.getEditorHtml();
        const customSwatch = $('hlButton1');
        customSwatch.style.backgroundColor = '#f0a050';
        const rootFilter = () => getComputedStyle(document.documentElement).filter;
        darkToggle.click();
        check(darkToggle.getAttribute('aria-pressed') === 'true' && rootFilter() === 'invert(1)'
            && getComputedStyle(document.documentElement).backgroundColor === 'rgb(227, 227, 227)',
            'Dark mode inverts the view including CSS, custom and SVG highlights');
        check(getComputedStyle(editor.querySelector('img')).filter === 'invert(1)'
            && getComputedStyle(editor.querySelector('svg')).filter === 'none',
            'Dark mode preserves raster colors and inverts editable SVGs with the view');
        key(editor, 's', { ctrlKey: true });
        const darkSave = messages.filter(message => message.type === 'saveAll').at(-1);
        check(darkSave?.editorHtml === lightMarkup && darkSave.plainText === 'let x = 1;',
            'Dark mode keeps saved HTML colors and compiler source intact');
        await command('darken(false)');
        check(darkToggle.getAttribute('aria-pressed') === 'false' && rootFilter() === 'none'
            && customSwatch.style.backgroundColor === 'rgb(240, 160, 80)',
            'JS Cmd disables dark mode and restores display of custom swatches');
        customSwatch.style.removeProperty('background-color');

        api.setEditorHtml('one two three four five');
        editor.focus();
        getSelection().selectAllChildren(editor);
        await command('reflow(6)');
        check(editor.textContent.includes('\n') && editor.textContent.endsWith('five'), 'selected JS Cmd reflow');
        const slash = String.fromCharCode(92);
        const quoteCases = [
            { delimiter: '"', inside: 'a' + slash + '"b' + slash.repeat(2) },
            { delimiter: "'", inside: 'a' + slash.repeat(3) + "'b" + slash.repeat(2) }
        ];
        for (const { delimiter, inside } of quoteCases) {
            for (const fromRight of [false, true]) {
                editor.replaceChildren(
                    document.createTextNode('prefix '),
                    document.createElement('b'),
                    document.createTextNode(inside),
                    document.createElement('i'),
                    document.createTextNode(' suffix')
                );
                editor.children[0].textContent = delimiter;
                editor.children[1].textContent = delimiter;
                const quoteNode = editor.children[fromRight ? 1 : 0].firstChild;
                editor.focus();
                getSelection().collapse(quoteNode, fromRight ? 1 : 0);
                key(editor, 'm', { ctrlKey: true, altKey: true });
                check(getSelection().toString() === inside
                    && Array.from(editor.querySelectorAll('.highlight')).map(span => span.textContent).join('') === delimiter.repeat(2),
                    'Ctrl+Alt+M matches ' + delimiter + ' from ' + (fromRight ? 'the right' : 'the left') + ' across formatted nodes');
            }
        }
        editor.textContent = slash + '"unclosed';
        getSelection().collapse(editor.firstChild, 1);
        key(editor, 'm', { ctrlKey: true, altKey: true });
        check(!editor.querySelector('.highlight') && getSelection().isCollapsed, 'Escaped quote at the caret is ignored');
        editor.textContent = '(a(b)c)';
        getSelection().collapse(editor.firstChild, 0);
        key(editor, 'm', { ctrlKey: true, altKey: true });
        check(getSelection().toString() === 'a(b)c', 'Ctrl+Alt+M still matches nested brackets');
        const enclosureMarkup = '{<b>{</b>done} <i>{</i>here}}';
        api.setEditorHtml(enclosureMarkup);
        editor.focus();
        getSelection().collapse(editor.querySelector('i').nextSibling, 4);
        const enclosureOffset = () => {
            const before = document.createRange();
            before.selectNodeContents(editor);
            const caret = getSelection();
            before.setEnd(caret.anchorNode, caret.anchorOffset);
            return before.toString().length;
        };
        for (const expected of [8, 0, 0]) {
            key(editor, 'b', { ctrlKey: true, altKey: true });
            check(getSelection().isCollapsed && enclosureOffset() === expected
                && getComputedStyle(toolbar).display !== 'none', 'Ctrl+Alt+B navigates outward without toggling the toolbar');
        }
        check(editor.querySelectorAll('.highlight').length === 2
            && editor.querySelector('i .highlight')?.textContent === '{',
            'Ctrl+Alt+B marks opening braces and skips completed siblings');
        api.setEditorHtml('al<b>pha</b> and beta');
        api.hl('alpha', 1);
        check(editor.querySelectorAll('.highlight1').length === 2 && editor.textContent === 'alpha and beta',
            'regex across a bold boundary');
        api.setEditorHtml('<b><span class="highlight1">abcdef</span></b>');
        const middle = editor.querySelector('span').firstChild;
        getSelection().setBaseAndExtent(middle, 2, middle, 4);
        api.clearFormattingInSelection();
        check(editor.textContent === 'abcdef' && Array.from(editor.childNodes).some(n => n.nodeType === 3 && n.textContent === 'cd')
            && editor.querySelectorAll('b').length === 2, 'partial clear preserves formatted neighbors');
        await command('undo()');
        check(editor.querySelector('b .highlight1')?.textContent === 'abcdef', 'formatting snapshot undo');
        api.setEditorHtml('<ul><li>A<ol><li>B</li></ol></li></ul><math><semantics><annotation encoding="application/x-tex">x^2</annotation></semantics></math>');
        check(api.exportEditorToMarkdown().includes('- A\n  1. B') && api.exportEditorToMarkdown().includes('$x^2$'), 'nested list and math export');
        api.setEditorHtml('beforeafter');
        getSelection().collapse(editor.firstChild, 6);
        const sendToWebview = data => window.dispatchEvent(new MessageEvent('message', { data }));
        const svgPath = 'C:/diagrams/sample diagram.svg';
        for (const ok of [false, true]) {
            const requestId = 'insert-svg-' + ok;
            sendToWebview({ type: 'cmdServerCommand', requestId,
                command: 'insertSvg(' + JSON.stringify(svgPath) + ')' });
            const request = messages.at(-1);
            check(request.type === 'readSvgFile' && request.filename === svgPath,
                'TCP insertSvg forwards the supplied path');
            sendToWebview({ type: 'svgFileReadResult', requestId: request.requestId, ok,
                error: 'SVG file missing', text: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
            await tick();
            const result = messages.find(message => message.type === 'cmdServerEvalResult'
                && message.requestId === requestId);
            check(result?.ok === ok && (ok ? result.result.includes(svgPath) : result.error === 'SVG file missing'),
                'TCP insertSvg reports ' + (ok ? 'success' : 'file read failure'));
        }
        const insertedSvg = editor.querySelector('svg');
        check(insertedSvg?.previousSibling?.textContent === 'before'
            && insertedSvg.nextSibling?.textContent === 'after', 'TCP insertSvg inserts at the caret');
        api.setEditorHtml('before<b>after</b>');
        getSelection().collapse(editor.firstChild, 0);
        sendToWebview({ type: 'cmdServerCommand', requestId: 'append-svg',
            command: 'placeCursorAtEnd(); insertSvg(' + JSON.stringify(svgPath) + ')' });
        const appendRequest = messages.at(-1);
        check(appendRequest.type === 'readSvgFile', 'TCP places caret at end before reading SVG');
        sendToWebview({ type: 'svgFileReadResult', requestId: appendRequest.requestId, ok: true,
            text: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
        await tick();
        check(editor.lastChild?.localName === 'svg' && editor.lastChild.previousSibling?.localName === 'b',
            'TCP placeCursorAtEnd appends SVG after the final element');
        api.setEditorHtml('first<br>beforeafter');
        getSelection().collapse(editor.firstChild, 0);
        sendToWebview({ type: 'cmdServerCommand', requestId: 'indexed-svg',
            command: 'insertSvg("2.6", ' + JSON.stringify(svgPath) + ')' });
        const indexedRequest = messages.at(-1);
        check(indexedRequest.type === 'readSvgFile' && indexedRequest.filename === svgPath,
            'TCP indexed insertSvg forwards the supplied filename');
        sendToWebview({ type: 'svgFileReadResult', requestId: indexedRequest.requestId, ok: true,
            text: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
        await tick();
        const indexedSvg = editor.querySelector('svg');
        check(indexedSvg?.previousSibling?.textContent === 'before'
            && indexedSvg.nextSibling?.textContent === 'after', 'TCP indexed insertSvg uses the index instead of the caret');
        sendToWebview({ type: 'cmdServerCommand', requestId: 'invalid-svg-index',
            command: 'insertSvg("invalid", ' + JSON.stringify(svgPath) + ')' });
        await tick();
        check(messages.some(message => message.requestId === 'invalid-svg-index' && message.ok === false
            && message.error.includes('Invalid index')), 'TCP indexed insertSvg reports an invalid index');
        api.setEditorHtml('abcdef');
        const svg = api.insertSvgCode('1.1', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 20"><rect width="30" height="20"/></svg>');
        check(svg?.getBBox().width === 30, 'SVG insertion and geometry');
        check(api.moveSvg('1.5') === svg && editor.querySelectorAll('svg').length === 1, 'SVG move');
        const beforeTransform = api.getEditorHtml();
        await command('svgrotate(90)');
        const group = svg.querySelector('[data-spectral-svg-transform-root]');
        check(group && svg.viewBox.baseVal.height > svg.viewBox.baseVal.width, 'rotation refits viewBox');
        const height = svg.viewBox.baseVal.height;
        await command('svgscale(2)');
        check(svg.viewBox.baseVal.height > height * 1.7 && svg.querySelectorAll('rect').length === 1, 'scale composes with rotation');
        await command('undo');
        await command('undo');
        check(api.getEditorHtml() === beforeTransform, 'SVG snapshot undo restores original markup');
        const live = editor.querySelector('svg');
        const clickAt = (el, x, y) => el.dispatchEvent(new MouseEvent('click', {
            bubbles: true, cancelable: true, clientX: x, clientY: y
        }));
        const r = live.querySelector('rect').getBoundingClientRect();
        await command('svgtext("sample")');
        clickAt(live, r.left + 3, r.top + 5);
        check(live.querySelector('text')?.textContent === 'sample', 'place SVG label');
        await command('delete_svg_text()');
        key(editor, 'Escape');
        check(live.querySelector('text')?.textContent === 'sample' && editor.style.cursor !== 'crosshair', 'cancel SVG picker');
        await command('delete_svg_text()');
        clickAt(live.querySelector('text'), r.left + 3, r.top + 5);
        check(!live.querySelector('text'), 'delete SVG label');
        await command('delgraphics_included()');
        const bounds = live.querySelector('rect').getBoundingClientRect();
        clickAt(live, Math.floor(bounds.left)-1, Math.floor(bounds.top)-1);
        clickAt(live, Math.ceil(bounds.right)+1, Math.ceil(bounds.bottom)+1);
        check(!live.querySelector('rect'), 'delete enclosed graphic');
        await command('undo()');
        check(editor.querySelector('svg rect'), 'undo rectangle deletion');
        await command('savesvg()');
        const exported = messages.find(m => m.format === 'svg');
        check(exported && new DOMParser().parseFromString(exported.markup, 'image/svg+xml').querySelector('svg rect'), 'export valid SVG markup');
        check(api.commandNames().some(name => /plantuml/i.test(name)), 'PlantUML plugin registration');
        const rendering = api.runCommand('plantuml', 'fixture.puml');
        await tick();
        const req = messages.find(m => m.type === 'renderPlantUmlSvg');
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'plantUmlSvgResult', requestId: req.requestId,
            ok: true, svg: testDiagram } }));
        await rendering;
        check([...editor.querySelectorAll('svg text')].some(el => el.textContent === 'hello'), 'real PlantUML diagram insertion');
        $('svgPanMode').click();
        // Undo replaced the original SVG node; use the currently attached one for panning.
        const surface = editor.querySelector('svg');
        surface.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 4, bubbles: true }));
        check(editor.classList.contains('svg-panning'), 'opt-in SVG pan starts');
        surface.dispatchEvent(new PointerEvent('pointerup', { pointerId: 4, bubbles: true }));
        $('svgPanMode').click();
        check(!editor.classList.contains('svg-panning') && !editor.classList.contains('svg-pan-mode'), 'SVG pan returns to selection mode');
        editor.focus();
        getSelection().collapse(editor, editor.childNodes.length);
        const transfer = new DataTransfer();
        transfer.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>'],
            'diagram.svg', { type: 'image/svg+xml' }));
        editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
        for (let i = 0; !editor.querySelector('img') && i < 100; i++) await tick(10);
        const img = editor.querySelector('img');
        check(img?.src.startsWith('data:image/svg+xml') && editor.querySelectorAll('svg').length === 2, 'SVG image paste leaves inline diagram alone');
        await img.decode();
        key(editor, 'F9');
        for (let i = 0; $('imageAnnotationPopup')?.style.display !== 'flex' && i < 100; i++) await tick(10);
        check($('imageAnnotationCanvas')?.width === 20 && $('imageAnnotationPopup').style.display === 'flex', 'F9 opens image canvas');
        $('imageAnnotationCancel').click();
        check(img.src.startsWith('data:image/svg+xml') && $('imageAnnotationPopup').style.display === 'none', 'annotation cancel preserves original SVG image');
        await tick(700);
        check(messages.some(m => m.editorHtml?.includes('<svg')), 'rich document synchronization');
        api.setEditorHtml('<span class="highlight1">left</span> <span class="highlight2">right</span>');
        const delta = api.diffhl('sword', 1, 2);
        check(delta.some(d => d.type === 'insert') && delta.some(d => d.type === 'delete'), 'sorted highlight diff');
        api.setDiffContext(1, 1);
        check(document.querySelector('.diff-notes-popup select').value === 'sword', 'context refresh retains comparison');
        api.setEditorHtml('start:');
        editor.focus();
        getSelection().collapse(editor, editor.childNodes.length);
        $('import-files').click();
        const input = document.querySelector('input[type=file][multiple]');
        const batch = new DataTransfer();
        batch.items.add(new File(['<code>'], 'a.txt'));
        batch.items.add(new File(['<style>#editor b {color:green}</style><div id="editor"><button class="note-button" data-message="bm90ZQ==">N</button><b>two</b></div>'], 'b.html'));
        input.files = batch.files;
        await input.onchange();
        check(editor.textContent === 'start:<code>Ntwo' && editor.querySelector('b').textContent === 'two', 'ordered mixed-file insertion');
        check(editor.querySelector('b').style.color === 'green' && !editor.querySelector('style'), 'portable imported color stays out of source');
        editor.querySelector('.note-button').click();
        check($('popupTextarea').value === 'note', 'imported note hydration');
        key(editor, 's', { ctrlKey: true, altKey: true });
        const copy = messages.find(m => m.type === 'exportCopy' && m.format === 'html');
        check(copy?.editorHtml.includes('&lt;code&gt;') && copy.editorHtml.includes('note-button'), 'separate HTML export');
        key(editor, 's', { ctrlKey: true });
        check(messages.some(m => m.type === 'saveAll' && m.editorHtml === copy.editorHtml), 'normal Ctrl+S still sends source and layer');
        api.setEditorHtml('int <b>answer</b>'
            + '<svg xmlns="http://www.w3.org/2000/svg"><title>Diagram title</title><text>Diagram label</text></svg>'
            + '<img alt="Image label"><audio>Audio fallback</audio><video>Video fallback</video>'
            + ' = 42;');
        key(editor, 's', { ctrlKey: true });
        const mediaSave = messages.filter(message => message.type === 'saveAll').at(-1);
        check(mediaSave?.plainText === 'int answer = 42;', 'Ctrl+S excludes media text from compiler source');
        check(['Diagram title', 'Diagram label', 'Image label', 'Audio fallback', 'Video fallback']
            .every(label => mediaSave.editorHtml.includes(label)), 'Ctrl+S retains media content in the rich HTML companion');
        api.setEditorHtml('int <a href="#source">answer</a>'
            + '<button class="note-button" data-message="bm90ZQ==">N</button>'
            + '<button class="image-button-reveal">Reveal image</button>'
            + '<a class="spectral-attachment" download="diagram.svg">diagram.svg</a>'
            + '<button><span>Other control</span></button>'
            + ' = 42;');
        key(editor, 's', { ctrlKey: true });
        const controlSave = messages.filter(message => message.type === 'saveAll').at(-1);
        check(controlSave?.plainText === 'int answer = 42;',
            'Ctrl+S omits control labels and keeps ordinary linked source text');
        check(['>N</button>', 'Reveal image', 'diagram.svg', 'Other control']
            .every(label => controlSave.editorHtml.includes(label)), 'Ctrl+S retains controls in the rich HTML companion');
        check(!testErrors.length, 'no uncaught errors: ' + testErrors.join(', '));
        output.textContent = 'PASS: ' + checks.join('; ');
    } catch (err) {
        output.textContent = 'FAIL after ' + checks.length + ' checks: ' + (err.stack || err);
    }
})();
