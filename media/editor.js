(function () {
    const vscode = acquireVsCodeApi();
    const editor = document.getElementById('editor');
    const status = document.getElementById('status');
    const statusText = document.getElementById('statusText');
    const stateEl = document.getElementById('spectralweb-state');
    const initialState = JSON.parse(stateEl.textContent || '{}');
    const commandCatalog = createCommandCatalog(window, () => {
        const entries = new Map();
        // Functions live in this IIFE, rather than on window as in standalone.
        for (const name of initialState.editorFunctionNames || []) {
            try {
                const fn = eval(name);
                if (typeof fn === 'function') entries.set(name, { name, path: name, fn });
            } catch { /* Ignore declarations in other lexical scopes. */ }
        }
        for (const [name, fn] of Object.entries(getCommandAliases())) {
            if (!entries.has(name)) entries.set(name, { name, path: name, fn });
        }
        for (const [name, fn] of pluginCommands) entries.set(name, { name, path: name, fn });
        return entries;
    });

    let sendTimer = null;
    let savedEditorRange = null;
    let textPopup = null;
    let popupHeading = null;
    let popupTextarea = null;
    let textPopupOkButton = null;
    let textPopupCloseButton = null;
    let textPopupCallback = null;
    let activeNoteButton = null;
    let lastTargetId = null;
    let findReplaceDialog = null;
    let cursorInsertMode = false;
    let doubleClickWordBridge = null;
    let uuidPickMode = false;
    let uuidPickClipboardText = "";
    let uuidPickClipboardWriteChain = Promise.resolve();
    let cursors = [];
    let savedEditorRangeForAbbrev = null;
    let lineNumbersShown = false;
    let toolbarsVisible = false;
    let fixedSwatch = null;
    const resultsByColor = new Map();
    const highlightEmphasis = {};
    let highlightForeground = null;
    let undoStack = [];
    let redoStack = [];
    let imageViewerPopup = null;
    let imageViewerBody = null;
    let helpPopup = null;
    let pendingAudioRecording = null;
    let mediaRecorder = null;
    let audioChunks = [];
    let videoMediaRecorder = null;
    let videoChunks = [];
    let videoStream = null;
    let videoRecordingStartedAt = 0;
    let recordingPopup = null;
    let recordingStatus = null;
    let recordingStopButton = null;
    let mediaFileInput = null;
    let importInput = null;
    let svgPicker = null;
    let svgFileInput = null;
    let jsCommandPopup = null;
    let jsCommandInput = null;
    let searchResultsPopup = null;
    let searchResultsTitle = null;
    let searchResultsList = null;

    let diffNotesPopup = null;
    let diffNotesBody = null;
    let diffNotesGranularity = null;
    let diffNotesPickState = null;
    let diffContext = null;
    let suppressNextCommandKeyup = false;
    const jsCommandHistory = [];
    const pluginCommands = new Map();
    const pendingSvgFileReads = new Map();
    const pendingFileContentReads = new Map();
    const pendingPlantUmlRenders = new Map();
    const pendingCmdServerControls = new Map();
    const pendingDocumentSaves = new Map();
    let jsCommandHistoryIndex = -1;

    editor.innerHTML = initialState.initialEditorHtml || '';
    hydrateEditorControls(editor);
    hydrateEmbeddedVideoSources(editor);
    setStatus(`${initialState.sourceFileName || 'source'} -> ${initialState.richLayerFileName || 'rich layer'}`);

    document.querySelectorAll('[data-command]').forEach(button => {
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => {
            editor.focus();
            document.execCommand(button.dataset.command, false, null);
            const emphasis = { bold: ['fontWeight', 'bold'], italic: ['fontStyle', 'italic'], underline: ['textDecoration', 'underline'] }[button.dataset.command];
            const active = document.queryCommandState(button.dataset.command);
            button.setAttribute('aria-pressed', String(active));
            if (emphasis) highlightEmphasis[emphasis[0]] = active ? emphasis[1] : '';
            scheduleSend();
        });
    });

    document.querySelectorAll('[data-highlight]').forEach(button => {
        button.setAttribute('aria-pressed', 'false');
        button.title += ' (Ctrl+click to change color)';
        button.addEventListener('mousedown', event => event.preventDefault());
        button.addEventListener('click', event => {
            if (event.ctrlKey || event.metaKey) {
                const picker = document.createElement('input');
                picker.type = 'color';
                picker.hidden = true;
                picker.value = button.dataset.highlight;
                picker.oninput = () => {
                    button.dataset.highlight = picker.value;
                    button.style.backgroundColor = picker.value;
                    document.getElementById('searchBox' + button.dataset.colid).style.backgroundColor = picker.value;
                };
                picker.onchange = picker.oncancel = () => picker.remove();
                document.body.appendChild(picker);
                picker.click();
            } else if (highlightSelectionIfNeeded(button.dataset.highlight, button.dataset.colid)) {
                scheduleSend();
            } else {
                fixedSwatch?.setAttribute('aria-pressed', 'false');
                fixedSwatch = fixedSwatch === button ? null : button;
                fixedSwatch?.setAttribute('aria-pressed', 'true');
                editor.classList.toggle('brush-active', Boolean(fixedSwatch));
            }
        });
    });

    document.querySelectorAll('[data-remove-style]').forEach(button => {
        button.addEventListener('click', () => {
            editor.focus();
            removeInlineStyle(button.dataset.removeStyle);
            highlightEmphasis[button.dataset.removeStyle] = button.dataset.removeStyle === 'textDecoration' ? 'none' : 'normal';
            scheduleSend();
        });
    });

    document.querySelectorAll('[data-transform-case]').forEach(button => {
        button.addEventListener('click', () => {
            transformSelectedText(button.dataset.transformCase);
        });
    });

    document.querySelectorAll('[data-unported]').forEach(button => {
        button.addEventListener('click', () => {
            setStatus(`${button.dataset.unported} is visible for Spectral parity but is not ported yet.`);
        });
    });

    document.querySelectorAll('[data-search-colid]').forEach(input => {
        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') {
                return;
            }
            event.preventDefault();
            const count = highlightSearchPattern(input.value, Number(input.dataset.searchColid));
            setStatus(`${count} match${count === 1 ? '' : 'es'} highlighted for search box ${input.dataset.searchColid}.`);
            scheduleSend();
        });
    });

    document.getElementById('editorBgColor').addEventListener('input', event => {
        editor.style.backgroundColor = event.target.value;
        scheduleSend();
    });

    document.getElementById('fontChooser').addEventListener('change', event => {
        if (event.target.value !== 'No Selection') {
            editor.focus();
            if (!applyStyleToSvgSelectionIfNeeded({ fontFamily: event.target.value })) {
                document.execCommand('fontName', false, event.target.value);
            }
            scheduleSend();
        }
    });

    document.getElementById('sizeChooser').addEventListener('change', event => {
        if (event.target.value !== '0') {
            editor.focus();
            if (!applyStyleToSvgSelectionIfNeeded({ fontSize: fontSizeFromChooserValue(event.target.value) })) {
                document.execCommand('fontSize', false, event.target.value);
            }
            scheduleSend();
        }
    });

    document.getElementById('colorChooser').addEventListener('input', event => {
        editor.focus();
        highlightForeground = event.target.value;
        document.execCommand('foreColor', false, event.target.value);
        scheduleSend();
    });

    document.getElementById('editableToggle').addEventListener('change', event => {
        editor.contentEditable = event.target.checked ? 'true' : 'false';
        editor.style.backgroundColor = event.target.checked ? document.getElementById('editorBgColor').value : 'var(--spectral-background)';
        setStatus(event.target.checked ? 'Editor is editable.' : 'Editor is read-only.');
    });

    document.getElementById('wrapToggle').addEventListener('change', event => {
        editor.style.whiteSpace = event.target.checked ? 'pre-wrap' : 'pre';
        editor.style.overflowX = event.target.checked ? 'hidden' : 'auto';
        setStatus(event.target.checked ? 'Line wrap enabled.' : 'Line wrap disabled.');
    });

    document.getElementById('set-default-font').addEventListener('click', () => {
        const font = document.getElementById('fontChooser').value;
        const size = document.getElementById('sizeChooser').value;
        if (font === 'No Selection' && size === '0') {
            setStatus('Choose a font or size, then click DF.');
            return;
        }

        if (font !== 'No Selection') {
            editor.style.fontFamily = font;
        }
        if (size !== '0') {
            editor.style.fontSize = fontSizeFromChooserValue(size);
        }
        setStatus('Default editor font updated.');
    });

    document.getElementById('first-half-bold').addEventListener('click', () => {
        firstHalfBoldWords(editor);
        setStatus('Bolded the first half of longer words.');
        scheduleSend();
    });

    document.getElementById('second-half-bold').addEventListener('click', () => {
        secondHalfBoldWords(editor);
        setStatus('Bolded the second half of longer words.');
        scheduleSend();
    });

    for (const id of ['set-target', 'link-target', 'external-link']) {
        document.getElementById(id).addEventListener('mousedown', event => event.preventDefault());
    }

    document.getElementById('set-target').addEventListener('click', () => {
        target();
    });

    document.getElementById('link-target').addEventListener('click', () => {
        link();
    });

    document.getElementById('external-link').addEventListener('click', () => {
        xlink();
    });

    document.getElementById('clear-highlights').addEventListener('click', () => {
        clearAllHighlight();
    });

    document.getElementById('clear-formatting').addEventListener('click', () => {
        clearFormattingInSelection();
    });

    document.getElementById('iconize-images').addEventListener('click', () => {
        replaceImagesInSelectionWithButtons();
    });

    document.getElementById('scale-images').addEventListener('click', () => {
        showImageScalingPopup();
    });

    document.getElementById('insert-svg-file').addEventListener('click', () => {
        insertSvg();
    });

    document.getElementById('insert-media-file').addEventListener('click', () => {
        insertMediaFileAtSavedRange();
    });
    document.getElementById('insert-audio-recording').addEventListener('click', insertAudioRecording);

    document.getElementById('copy-editor').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(editor.innerHTML);
            setStatus(`Copied editor HTML (${editor.innerHTML.length} chars).`);
        } catch (error) {
            setStatus(`Clipboard copy failed: ${error.message}`);
        }
    });

    async function copySelectionOuterHtmlToClipboard() {
        const range = getCurrentEditorSelectionRange();
        if (!range) {
            setStatus('F6 copy: no editor selection.');
            return '';
        }

        const container = document.createElement('div');
        container.appendChild(range.cloneContents());
        const html = container.innerHTML;
        if (!html) {
            setStatus('F6 copy: selected editor content has no HTML.');
            return '';
        }

        try {
            await navigator.clipboard.writeText(html);
            setStatus(`F6 copy: selected HTML source copied (${html.length} chars).`);
            return html;
        } catch (error) {
            setStatus(`F6 copy failed: ${error.message}`);
            return '';
        }
    }

    document.getElementById('insert-html').addEventListener('click', () => {
        insertOrConvertHtml();
    });

    document.getElementById('render-markdown').addEventListener('click', () => {
        renderMarkdown();
    });

    document.getElementById('copy-markdown').addEventListener('click', () => {
        copyMarkdownToClipboard();
    });

    document.getElementById('js-command').addEventListener('click', () => {
        saveEditorRange();
        showJsCommandPopup();
    });

    document.getElementById('speak-selection').addEventListener('click', () => {
        speakSelection();
    });

    document.getElementById('stop-speaking').addEventListener('click', () => {
        stopSpeaking();
    });

    document.getElementById('word-count-selection').addEventListener('click', () => {
        wordCountSelection();
    });

    document.getElementById('increment-integers').addEventListener('click', () => {
        showIncrementIntegersPopup();
    });

    document.getElementById('reflow-selection').addEventListener('click', () => {
        showReflowPopup();
    });

    document.getElementById('explain-selection').addEventListener('click', () => {
        insertAbbrevAroundSelection();
    });

    document.getElementById('reverse-lines').addEventListener('click', () => {
        reverseLines();
    });

    document.getElementById('find-replace').addEventListener('click', () => {
        showFindReplaceDialog();
    });

    document.getElementById('toggleCursorModeBtn').addEventListener('click', () => {
        toggleCursorInsertMode();
    });

    document.getElementById('toggleCursorModeBtn').addEventListener('contextmenu', event => {
        event.preventDefault();
        cursorsAtSelectionLineEnds();
    });

    document.getElementById('clear-cursors').addEventListener('click', () => {
        if (getNonCollapsedEditorSelectionRange()) removeCursorsInSelection();
        else clearAllCursors();
    });

    document.getElementById('enumerate-cursors').addEventListener('click', () => {
        enumerateCursors();
    });

    document.getElementById('alignWithCursorsBtn').addEventListener('click', () => {
        alignWithCursors();
    });

    document.getElementById('alignWithCursorsBtn').addEventListener('contextmenu', event => {
        event.preventDefault();
        alignWithCursorsFromLeft();
    });

    document.getElementById('sanitize-html').addEventListener('click', () => {
        sanitizeHtml();
    });

    document.getElementById('multi-regex-highlight').addEventListener('click', () => {
        showMultiRegexHighlightPopup();
    });

    document.getElementById('help-button').addEventListener('click', () => {
        showHelpPopup();
    });

    document.getElementById('insert-note').addEventListener('click', () => {
        editor.focus();
        saveEditorRange();
        showNoteInputPopup();
    });

    document.getElementById('insert-attachment').addEventListener('click', () => {
        editor.focus();
        insertDownloadLinkAtSavedRange();
    });

    editor.addEventListener('click', handleUuidPickClick, true);
    editor.addEventListener('click', handleSvgTextEditClick, true);
    editor.addEventListener('input', scheduleSend);
    editor.addEventListener('copy', handleEditorCopy);
    editor.addEventListener('paste', handleEditorPaste);
    document.getElementById('import-files').addEventListener('click', importFiles);
    document.getElementById('export-copy').addEventListener('click', exportHtmlCopy);
    editor.addEventListener('keyup', saveEditorRange);
    editor.addEventListener('keydown', saveEditorRange);
    editor.addEventListener('click', saveEditorRange);
    editor.addEventListener('click', insertCursorOnMouseDown);
    editor.addEventListener('mouseup', saveEditorRange);
    editor.addEventListener('mouseup', () => {
        if (fixedSwatch && highlightSelectionIfNeeded(fixedSwatch.dataset.highlight, fixedSwatch.dataset.colid)) scheduleSend();
    });
    editor.addEventListener('focus', saveEditorRange);
    editor.addEventListener('dblclick', handleEditorDoubleClick);

    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && diffNotesPickState) {
            event.preventDefault();
            cancelDiffNotesMode('diffnotes: note selection cancelled.');
        } else if (event.key === 'F8' || (uuidPickMode && event.key === 'Escape')) {
            event.preventDefault();
            if (uuidPickMode) cancelUuidPickMode();
            else startUuidPickMode();
        } else if (event.key === 'F9') {
            event.preventDefault();
            editNearestImageAnnotation();
        } else if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'h') {
            event.preventDefault();
            showHelpPopup();
        } else if (event.key === 'F6') {
            event.preventDefault();
            copySelectionOuterHtmlToClipboard();
        } else if (event.key === 'F7') {
            event.preventDefault();
            diffnotes();
        } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
            event.preventDefault();
            window.clearTimeout(sendTimer);
            vscode.postMessage({
                type: 'saveAll',
                plainText: getPlainText(),
                editorHtml: getEditorHtmlForSave()
            });
        } else if (event.ctrlKey && event.altKey && event.key === 'K') {
            event.preventDefault();
            keepHighlightLines();
        } else if (event.ctrlKey && event.altKey && event.key === 'D') {
            event.preventDefault();
            deleteHighlightLines();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            keepCursorLines();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'd') {
            event.preventDefault();
            deleteCursorLines();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'b') {
            event.preventDefault();
            goToOuterBraceStart();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'm') {
            event.preventDefault();
            saveEditorRange();
            matchAndHighlightBrackets();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'c') {
            event.preventDefault();
            clearAllHighlight();
        } else if (event.ctrlKey && event.altKey && event.key === '1') {
            event.preventDefault();
            insertAbbrevAroundSelection();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'n') {
            event.preventDefault();
            toggleLineNumbers();
        } else if (event.ctrlKey && event.altKey && event.key === '/') {
            event.preventDefault();
            showMultiRegexHighlightPopup();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'q') {
            event.preventDefault();
            insertDownloadLinkAtSavedRange();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'r') {
            event.preventDefault();
            speakSelection();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'l') {
            event.preventDefault();
            startVideoRecording();
        } else if (event.ctrlKey && event.altKey && event.key === 's') {
            event.preventDefault();
            exportHtmlCopy();
        } else if (event.ctrlKey && event.altKey && event.key === 'S') {
            event.preventDefault();
            saveSnapshot();
        } else if (event.ctrlKey && event.altKey && event.key === 'p') {
            event.preventDefault();
            showImageScalingPopup();
        } else if (event.ctrlKey && event.altKey && event.key === 'P') {
            event.preventDefault();
            replaceImagesInSelectionWithButtons();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'z') {
            event.preventDefault();
            undoSnapshot();
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'y') {
            event.preventDefault();
            redoSnapshot();
        } else if (event.ctrlKey && event.altKey && event.key === 'V') {
            event.preventDefault();
            if (cursors.length > 0) {
                pasteClipboardHtmlAtCursors();
            } else {
                pasteSegmentsAcrossLines('end');
            }
        } else if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'v') {
            event.preventDefault();
            if (cursors.length > 0) {
                pasteClipboardHtmlAtCursors();
            } else {
                pasteSegmentsAcrossLines('start');
            }
        } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'm') {
            event.preventDefault();
            saveEditorRange();
            showNoteInputPopup();
        } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'q') {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            suppressNextCommandKeyup = true;
            showJsCommandPopup();
        } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'l') {
            event.preventDefault();
            if (!event.repeat) insertAudioRecording();
        } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'i') {
            event.preventDefault();
            insertOrConvertHtml();
        } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'b') {
            event.preventDefault();
            toggleTools();
        } else if ((event.ctrlKey || event.metaKey) && !event.altKey && /^[1-7]$/.test(event.key)) {
            event.preventDefault();
            sendSelectionToSearchBox(event.key);
        } else if (cursors.length === 0 && event.key === 'Enter' && event.target.closest('#editor') && editor.innerHTML !== '') {
            event.preventDefault();
            smartReturnPress();
        } else if (cursors.length === 0 && (event.key === '{' || event.key === '}') && event.target.closest('#editor')) {
            if (handleBraceKey(event.key)) {
                event.preventDefault();
            }
        } else if (cursors.length === 0 && event.key === 'Tab' && event.target.closest('#editor')) {
            event.preventDefault();
            indentSelectedLines(!event.shiftKey);
        } else if (cursors.length > 0 && !event.ctrlKey && !event.metaKey && event.target.closest('#editor')) {
            handleCursorKeydown(event);
        }
    }, true);

    document.addEventListener('keyup', event => {
        if (suppressNextCommandKeyup && event.key.toLowerCase() === 'q') {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            suppressNextCommandKeyup = false;
        }
    }, true);

    window.addEventListener('message', event => {
        const message = event.data;
        if (!message || typeof message.type !== 'string') {
            return;
        }
        if (message.type === 'externalTextChanged') {
            setStatus('Plain source changed outside rich editor; rich HTML layer not merged.');
        } else if (message.type === 'insertAudioRecording') {
            insertAudioRecording();
        } else if (message.type === 'audioRecordingResult') {
            finishAudioRecording(message);
        } else if (message.type === 'svgFileReadResult') {
            handleSvgFileReadResult(message);
        } else if (message.type === 'fileContentReadResult') {
            handleFileContentReadResult(message);
        } else if (message.type === 'plantUmlSvgResult') {
            handlePlantUmlSvgResult(message);
        } else if (message.type === 'cmdServerControlResult') {
            handleCmdServerControlResult(message);
        } else if (message.type === 'cmdServerCommand') {
            executeCmdServerCommand(message);
        } else if (message.type === 'saveAllResult') {
            const pending = pendingDocumentSaves.get(message.requestId);
            if (!pending) return;
            pendingDocumentSaves.delete(message.requestId);
            window.clearTimeout(pending.timeout);
            if (message.ok) pending.resolve(message.result);
            else pending.reject(new Error(message.error || 'Document save failed.'));
        }
    });

    scheduleSend();

    function scheduleSend() {
        window.clearTimeout(sendTimer);
        sendTimer = window.setTimeout(sendChangeNow, 300);
    }

    const darkModeButton = document.getElementById('toggle-dark-mode');
    darkModeButton.addEventListener('click', () => {
        darken(!document.documentElement.classList.contains('spectral-dark'));
    });

    function darken(enabled = true) {
        const active = document.documentElement.classList.toggle('spectral-dark', Boolean(enabled));
        darkModeButton.setAttribute('aria-pressed', String(active));
    }

    function toggleTools() {
        toolbarsVisible = !toolbarsVisible;
        document.getElementById('top_toolbars').style.display = toolbarsVisible ? '' : 'none';
        setStatus(toolbarsVisible ? 'Toolbars shown.' : 'Toolbars hidden.');
    }

    function showJsCommandPopup() {
        ensureJsCommandPopup();
        jsCommandInput.value = '';
        jsCommandHistoryIndex = jsCommandHistory.length;
        jsCommandPopup.style.display = 'flex';
        focusJsCommandInput();
    }

    function focusJsCommandInput() {
        if (!jsCommandInput) {
            return;
        }
        jsCommandInput.focus({ preventScroll: true });
        jsCommandInput.select();
        window.requestAnimationFrame(() => {
            jsCommandInput.focus({ preventScroll: true });
            jsCommandInput.select();
        });
        window.setTimeout(() => {
            jsCommandInput.focus({ preventScroll: true });
            jsCommandInput.select();
        }, 0);
    }

    function hideJsCommandPopup() {
        ensureJsCommandPopup();
        jsCommandPopup.style.display = 'none';
    }

    function ensureJsCommandPopup() {
        if (jsCommandPopup) {
            return;
        }
        jsCommandPopup = document.createElement('div');
        jsCommandPopup.className = 'js-command-popup';

        const label = document.createElement('label');
        label.htmlFor = 'jsCommandInput';
        label.textContent = 'Cmd';

        jsCommandInput = document.createElement('input');
        jsCommandInput.id = 'jsCommandInput';
        jsCommandInput.type = 'text';
        jsCommandInput.autocomplete = 'off';
        jsCommandInput.spellcheck = false;
        jsCommandInput.addEventListener('keydown', handleJsCommandKeydown);

        jsCommandPopup.appendChild(label);
        jsCommandPopup.appendChild(jsCommandInput);
        document.body.appendChild(jsCommandPopup);
    }

    function handleJsCommandKeydown(event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            runJsCommand(jsCommandInput.value);
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            if (jsCommandHistoryIndex > 0) {
                jsCommandHistoryIndex -= 1;
                jsCommandInput.value = jsCommandHistory[jsCommandHistoryIndex];
            }
        } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (jsCommandHistoryIndex < jsCommandHistory.length - 1) {
                jsCommandHistoryIndex += 1;
                jsCommandInput.value = jsCommandHistory[jsCommandHistoryIndex];
            } else {
                jsCommandHistoryIndex = jsCommandHistory.length;
                jsCommandInput.value = '';
            }
        } else if (event.key === 'Escape') {
            event.preventDefault();
            jsCommandInput.value = '';
            jsCommandInput.focus();
        }
    }

    function createCommandCatalog(root, getApplicationEntries) {
        function collect(maxDepth = 1, withApplication = true) {
            const entries = new Map();
            const seen = new Set();
            function walk(object, prefix, depth) {
                if (!object || seen.has(object) || depth > maxDepth) return;
                seen.add(object);
                let keys;
                try { keys = Object.getOwnPropertyNames(object); } catch { return; }
                for (const key of keys) {
                    if (['arguments', 'caller', '__cmdBaselineSnapshot__'].includes(key)) continue;
                    let value;
                    try { value = object[key]; } catch { continue; }
                    const path = prefix ? `${prefix}.${key}` : key;
                    if (typeof value === 'function') entries.set(path, { name: key, path, fn: value });
                    else if (value && typeof value === 'object' && depth < maxDepth
                        && !['Math', 'JSON', 'Intl', 'Atomics', 'Reflect'].includes(key)) walk(value, path, depth + 1);
                }
            }
            walk(root, '', 0);
            if (withApplication) {
                for (const [path, entry] of getApplicationEntries()) entries.set(path, entry);
            }
            return entries;
        }
        let baseline = new Set(collect(1, false).keys());
        return {
            resetCommandBaseline(maxDepth = 1) {
                baseline = new Set(collect(maxDepth).keys());
                return baseline.size;
            },
            commands(substring = '', { includeBuiltIns = true, maxDepth = 1, format = 'names' } = {}) {
                const needle = String(substring).toLowerCase();
                const results = [];
                for (const [path, entry] of collect(maxDepth)) {
                    if (['commands', 'resetCommandBaseline'].includes(path)) continue;
                    if (!entry.name.toLowerCase().includes(needle) && !path.toLowerCase().includes(needle)) continue;
                    const isBuiltIn = baseline.has(path);
                    if (!includeBuiltIns && isBuiltIn) continue;
                    const source = isBuiltIn ? 'built-in' : 'added';
                    results.push(format === 'entries' ? { ...entry, source }
                        : format === 'tagged' ? `${path} [${source}]` : path);
                }
                return results.sort((a, b) => (typeof a === 'string' ? a : a.path)
                    .localeCompare(typeof b === 'string' ? b : b.path));
            }
        };
    }

    function commands(substring = '', options = {}) {
        return commandCatalog.commands(substring, options);
    }

    function resetCommandBaseline(maxDepth = 1) {
        return commandCatalog.resetCommandBaseline(maxDepth);
    }

    function snippetToGetGithubDiffContent() {
        return 'copy(document.getElementById("diff-content-parent").outerHTML)';
    }

    async function runJsCommand(rawCommand) {
        const command = String(rawCommand || '').trim();
        if (!command) {
            jsCommandInput.focus();
            return;
        }
        jsCommandHistory.push(command);
        jsCommandHistoryIndex = jsCommandHistory.length;

        try {
            const result = await evaluateJsCommand(command);
            setStatus(result === undefined ? `JS Cmd ran: ${command}` : `JS Cmd result: ${String(result)}`);
            scheduleSend();
            jsCommandInput.value = '';
            jsCommandInput.focus();
        } catch (error) {
            setStatus(`JS Cmd error: ${error.message}`);
            console.error('[JS Cmd Error]', error);
        }
    }

    function hideCmd() {
        hideJsCommandPopup();
        return '';
    }

    function scrollEditorToEdge(edge) {
        if (edge === 'bottom') {
            const marker = document.createElement('span');
            marker.style.cssText = 'display:inline-block;width:1px;height:1px;overflow:hidden;';
            marker.setAttribute('data-spectral-scroll-marker', 'true');
            editor.appendChild(marker);
            editor.scrollTop = editor.scrollHeight;
            marker.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'auto' });
            marker.remove();
            editor.scrollTop = editor.scrollHeight;
            setStatus('Scrolled to editor bottom.');
            return '';
        }

        editor.scrollTop = 0;
        editor.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' });
        const scroller = document.scrollingElement || document.documentElement;
        if (scroller) scroller.scrollTop = Math.min(scroller.scrollTop, editor.offsetTop);
        setStatus('Scrolled to editor top.');
        return '';
    }

    function placeCursorAtEnd() {
        editor.focus();
        window.getSelection().collapse(editor, editor.childNodes.length);
        saveEditorRange();
    }

    function scrollToBottom() {
        return scrollEditorToEdge('bottom');
    }

    function scrollToTop() {
        return scrollEditorToEdge('top');
    }

    function getCommandAliases() {
        return {
            uc: () => transformSelectedText('upper'),
            lc: () => transformSelectedText('lower'),
            tc: () => transformSelectedText('title'),
            camel: () => transformSelectedText('camel'),
            snake: () => transformSelectedText('snake'),
            kebab: () => transformSelectedText('kebab'),
            wc: () => wordCountSelection(),
            clear: () => clearAllHighlight(),
            clearhl: () => clearAllHighlight(),
            title: () => transformSelectedText('title'),
            save: saveSnapshot,
            undo: undoSnapshot,
            redo: redoSnapshot,
            help: showHelpPopup,
            keeplines: keepCursorLines,
            dellines: deleteCursorLines,
            keeplinesWithHighlights: keepHighlightLines,
            dellinesWithHighlights: deleteHighlightLines,
            instrclean: cleanInstrumentation,
            mdrender: () => renderMarkdown(),
            tomd: () => copyMarkdownToClipboard(),
            reflow: () => showReflowPopup(),
            insertmedia: () => insertMediaFileAtSavedRange(),
            media: () => insertMediaFileAtSavedRange(),
            insertSvg: () => insertSvg(),
            getIndex: () => getIndex(),
            cmdhelp: () => cmdhelp(),
            hideCmd: () => hideCmd(),
            yy: () => yankLinesFromCaret(1),
            dd: () => deleteYankLinesFromCaret(1),
            py: () => pasteClipboardAfterCurrentLine(),
            yp: () => yankPasteCurrentLine(1),
            sub: () => showSubstitutePopup(),
            replace: () => showSubstitutePopup(),
            hl: () => showHighlightPopup(),
            delete_empty_lines: () => delete_empty_lines(),
            deleteEmptyLines: () => deleteEmptyLines(),
            normalizeEditorDom: () => normalizeEditorDom(),
            copySelectionOuterHtmlToClipboard: () => copySelectionOuterHtmlToClipboard(),
            scrollToBottom: () => scrollToBottom(),
            scrollToTop: () => scrollToTop(),
            block_color: () => block_color(),
            nested_block_color: () => nested_block_color()
        };
    }

    async function evaluateJsCommand(command, { remote = false } = {}) {
        const normalizedCommand = command.replace(/\(\s*\)$/, '');
        const lineShortcut = parseLineCommand(command);
        if (lineShortcut) {
            if (lineShortcut.name === 'yy') return yankLinesFromCaret(lineShortcut.count);
            if (lineShortcut.name === 'dd') return deleteYankLinesFromCaret(lineShortcut.count);
            if (lineShortcut.name === 'py') return pasteClipboardAfterCurrentLine();
            if (lineShortcut.name === 'yp') return yankPasteCurrentLine(lineShortcut.count);
        }

        const aliases = getCommandAliases();
        if (remote) aliases.save = saveDocument;
        if (Object.prototype.hasOwnProperty.call(aliases, normalizedCommand)) {
            return aliases[normalizedCommand]();
        }
        if (pluginCommands.has(normalizedCommand)) {
            return runPluginCommand(normalizedCommand);
        }
        // The evaluator also accepts compound expressions, e.g. save(); uc().
        const { uc, lc, tc, title, wc, camel, snake, kebab, save, undo, redo, help,
            keeplines, dellines, keeplinesWithHighlights, dellinesWithHighlights,
            instrclean, mdrender, tomd, clearhl } = aliases;

        let toEval = command;
        if (!/[()=]/.test(toEval)) {
            toEval += '()';
        }
        if (/\bawait\b/.test(toEval)) {
            let asyncCommand;
            try { asyncCommand = eval(`(async () => (${toEval}))`); }
            catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
                asyncCommand = eval(`(async () => { ${toEval} })`);
            }
            return asyncCommand();
        }
        return eval(toEval);
    }

    function parseLineCommand(command) {
        const text = String(command || '').trim();
        let match = text.match(/^(\d+)([yd])$/);
        if (match) {
            return { name: match[2] === 'y' ? 'yy' : 'dd', count: Number.parseInt(match[1], 10) || 1 };
        }
        match = text.match(/^(yy|dd|py|yp)(?:\(\s*(\d*)\s*\))?$/);
        if (!match) {
            return null;
        }
        return { name: match[1], count: Number.parseInt(match[2], 10) || 1 };
    }

    function registerPluginCommand(name, fn) {
        const commandName = String(name || '').trim();
        if (!commandName || typeof fn !== 'function') {
            throw new Error('Spectral.registerCommand(name, fn) requires a command name and function.');
        }
        pluginCommands.set(commandName, fn);
        return commandName;
    }

    function runPluginCommand(name, ...args) {
        const commandName = String(name || '').trim();
        const fn = pluginCommands.get(commandName);
        if (!fn) {
            throw new Error(`Unknown plugin command: ${commandName}`);
        }
        return fn(...args);
    }

    function addPluginToolbarButton(label, handler, options = {}) {
        if (typeof handler !== 'function') {
            throw new Error('Spectral.addToolbarButton(label, handler) requires a handler function.');
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = String(label || 'Plugin');
        if (options.id) {
            button.id = String(options.id);
        }
        if (options.title) {
            button.title = String(options.title);
        }
        button.addEventListener('click', () => {
            try {
                const result = handler();
                if (result !== undefined) {
                    setStatus(String(result));
                }
                scheduleSend();
            } catch (error) {
                setStatus(`Plugin button error: ${error.message}`);
                console.error('[Spectral Plugin Button Error]', error);
            }
        });

        const toolbar = document.getElementById('spectral-plugin-toolbar')
            || document.querySelector('#top_toolbars .toolbar');
        if (!toolbar) {
            throw new Error('Plugin toolbar target not found.');
        }
        toolbar.appendChild(button);
        return button;
    }

    function saveSnapshot() {
        undoStack.push({
            html: getEditorHtmlForSave(),
            selection: savedEditorRange ? savedEditorRange.cloneRange() : null
        });
        redoStack = [];
        setStatus(`Snapshot saved. undo=${undoStack.length} redo=${redoStack.length}`);
    }

    function undoSnapshot() {
        if (!undoStack.length) {
            setStatus('No snapshot available to undo.');
            return;
        }
        redoStack.push({
            html: getEditorHtmlForSave(),
            selection: savedEditorRange ? savedEditorRange.cloneRange() : null
        });
        restoreSnapshot(undoStack.pop(), 'Snapshot undo restored.');
    }

    function redoSnapshot() {
        if (!redoStack.length) {
            setStatus('No snapshot available to redo.');
            return;
        }
        undoStack.push({
            html: getEditorHtmlForSave(),
            selection: savedEditorRange ? savedEditorRange.cloneRange() : null
        });
        restoreSnapshot(redoStack.pop(), 'Snapshot redo restored.');
    }

    function restoreSnapshot(snapshot, message) {
        if (!snapshot) {
            return;
        }
        clearAllCursors(false);
        lineNumbersShown = false;
        editor.innerHTML = snapshot.html || '';
        hydrateEditorControls(editor);
        if (snapshot.selection && editor.contains(snapshot.selection.commonAncestorContainer)) {
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(snapshot.selection);
            savedEditorRange = snapshot.selection.cloneRange();
        } else {
            savedEditorRange = null;
        }
        setStatus(`${message} undo=${undoStack.length} redo=${redoStack.length}`);
        scheduleSend();
    }

    function sendChangeNow() {
        window.clearTimeout(sendTimer);
        vscode.postMessage({
            type: 'changed',
            plainText: getPlainText(),
            editorHtml: getEditorHtmlForSave()
        });
    }

    function getEditorHtmlForSave() {
        const clone = editor.cloneNode(true);
        clone.querySelectorAll('.cursor').forEach(span => span.remove());
        clone.querySelectorAll('.cursor-marker').forEach(span => span.remove());
        clone.querySelectorAll('.line-number').forEach(span => span.remove());
        materializeEmbeddedVideoSources(clone);
        return clone.innerHTML;
    }

    function setStatus(text) {
        status.textContent = text;
        if (statusText) {
            statusText.value = text;
        }
    }

    const popupTextSearchStates = {};

    function getPopupTextSearchState(targetId) {
        if (!popupTextSearchStates[targetId]) {
            popupTextSearchStates[targetId] = {
                bg: '#fff2a8',
                fg: '#000000',
                last: '',
                pos: -1
            };
        }
        return popupTextSearchStates[targetId];
    }

    function popupSearchControlId(targetId, suffix) {
        return `${targetId}_popupSearch_${suffix}`;
    }

    function popupTextSearchOverlayId(targetId) {
        return `${targetId}_popupSearch_overlay`;
    }

    function ensurePopupTextSearchControls(popup, target, insertBefore = target) {
        if (!popup || !target || !target.id) return null;
        const targetId = target.id;
        const existing = document.getElementById(popupSearchControlId(targetId, 'bar'));
        if (existing) return existing;

        const state = getPopupTextSearchState(targetId);
        const bar = document.createElement('div');
        bar.id = popupSearchControlId(targetId, 'bar');
        bar.className = 'popup-text-search-controls';
        bar.innerHTML = [
            `<label for="${popupSearchControlId(targetId, 'input')}">Find:</label>`,
            `<input id="${popupSearchControlId(targetId, 'input')}" type="text" class="popup-text-search-input">`,
            `<label>BG <input id="${popupSearchControlId(targetId, 'bg')}" type="color" value="${state.bg}"></label>`,
            `<label>FG <input id="${popupSearchControlId(targetId, 'fg')}" type="color" value="${state.fg}"></label>`,
            `<button type="button" id="${popupSearchControlId(targetId, 'clear')}">Clear</button>`,
            `<span id="${popupSearchControlId(targetId, 'count')}" class="popup-text-search-count"></span>`
        ].join('');

        if (targetId !== 'popupTextarea') bar.appendChild(createPopupReadAloudButton(targetId));
        popup.insertBefore(bar, insertBefore || target);

        const input = document.getElementById(popupSearchControlId(targetId, 'input'));
        const bg = document.getElementById(popupSearchControlId(targetId, 'bg'));
        const fg = document.getElementById(popupSearchControlId(targetId, 'fg'));
        const clear = document.getElementById(popupSearchControlId(targetId, 'clear'));

        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            popupTextSearchNext(targetId, event.shiftKey ? -1 : 1);
        });
        input.addEventListener('input', () => {
            if (input.value === '') popupTextSearchClear(targetId);
        });
        bg.addEventListener('input', () => {
            state.bg = bg.value;
            popupTextSearchRehighlight(targetId);
        });
        fg.addEventListener('input', () => {
            state.fg = fg.value;
            popupTextSearchRehighlight(targetId);
        });
        clear.addEventListener('click', () => popupTextSearchClear(targetId));

        return bar;
    }

    function popupTextSearchSetCount(targetId, text) {
        const count = document.getElementById(popupSearchControlId(targetId, 'count'));
        if (count) count.textContent = text || '';
    }

    function popupTextSearchRestoreInputFocus(targetId) {
        const input = document.getElementById(popupSearchControlId(targetId, 'input'));
        if (!input) return;
        window.requestAnimationFrame(() => {
            input.focus();
            const end = input.value.length;
            input.setSelectionRange(end, end);
        });
    }

    function popupTextSearchClear(targetId) {
        const state = getPopupTextSearchState(targetId);
        const input = document.getElementById(popupSearchControlId(targetId, 'input'));
        const target = document.getElementById(targetId);
        if (input) input.value = '';
        state.last = '';
        state.pos = -1;
        if (target && target.matches('textarea,input')) {
            target.setSelectionRange(target.selectionStart || 0, target.selectionStart || 0);
        }
        popupTextSearchClearDomHighlights(targetId);
        popupTextSearchSetCount(targetId, '');
    }

    function popupTextSearchClearDomHighlights(targetId) {
        const target = document.getElementById(targetId);
        if (!target) return;
        if (target.matches('textarea,input')) {
            const overlay = document.getElementById(popupTextSearchOverlayId(targetId));
            if (overlay) {
                overlay.innerHTML = '';
                overlay.style.display = 'none';
            }
            target.classList.remove('popup-search-text-input');
            return;
        }
        target.querySelectorAll('span.popup-search-hit').forEach(span => {
            if (span.dataset.popupSearchTarget === targetId) {
                span.replaceWith(document.createTextNode(span.textContent || ''));
            }
        });
        target.normalize();
    }

    function popupTextSearchRehighlight(targetId) {
        const state = getPopupTextSearchState(targetId);
        const input = document.getElementById(popupSearchControlId(targetId, 'input'));
        if (!state.last && !(input && input.value)) return;
        const previous = state.pos;
        state.last = '';
        state.pos = previous - 1;
        popupTextSearchNext(targetId, 1);
    }

    function popupTextSearchNext(targetId, direction = 1) {
        const target = document.getElementById(targetId);
        const input = document.getElementById(popupSearchControlId(targetId, 'input'));
        if (!target || !input) return;

        const needle = input.value;
        if (!needle) {
            popupTextSearchClear(targetId);
            return;
        }

        const state = getPopupTextSearchState(targetId);
        if (needle !== state.last) {
            state.last = needle;
            state.pos = direction < 0 ? 0 : -1;
        }

        if (target.matches('textarea,input')) {
            popupTextSearchNextInTextInput(target, targetId, needle, direction);
        } else {
            popupTextSearchNextInElement(target, targetId, needle, direction);
        }
    }

    function popupTextSearchNextInTextInput(target, targetId, needle, direction) {
        const state = getPopupTextSearchState(targetId);
        const text = target.value || '';
        const starts = [];
        let idx = text.indexOf(needle);
        while (idx !== -1) {
            starts.push(idx);
            idx = text.indexOf(needle, idx + Math.max(needle.length, 1));
        }

        if (!starts.length) {
            popupTextSearchSetCount(targetId, '0');
            popupTextSearchClearDomHighlights(targetId);
            popupTextSearchRestoreInputFocus(targetId);
            return;
        }

        state.pos = (state.pos + direction + starts.length) % starts.length;
        const start = starts[state.pos];
        target.setSelectionRange(start, start);
        popupTextSearchRenderTextInputHighlights(target, targetId, starts, state.pos, needle.length, state.bg, state.fg);
        target.classList.add('popup-search-text-input');
        target.style.setProperty('--popup-search-bg', state.bg);
        target.style.setProperty('--popup-search-fg', state.fg);
        popupTextSearchSetCount(targetId, `${state.pos + 1}/${starts.length}`);
        popupTextSearchRestoreInputFocus(targetId);
    }

    function popupTextSearchEnsureTextInputOverlay(target, targetId) {
        let overlay = document.getElementById(popupTextSearchOverlayId(targetId));
        if (overlay) return overlay;
        overlay = document.createElement('div');
        overlay.id = popupTextSearchOverlayId(targetId);
        overlay.className = 'popup-text-search-overlay';
        overlay.style.display = 'none';
        popupTextSearchBindTemporaryDoubleClickHighlights(overlay);
        target.parentNode.insertBefore(overlay, target);
        return overlay;
    }

    function popupTextSearchRenderTextInputHighlights(target, targetId, starts, currentIndex, needleLength, bg, fg) {
        const overlay = popupTextSearchEnsureTextInputOverlay(target, targetId);
        const text = target.value || '';
        overlay.innerHTML = '';
        overlay.style.display = 'block';

        let cursor = 0;
        starts.forEach((start, index) => {
            if (start > cursor) {
                overlay.appendChild(document.createTextNode(text.slice(cursor, start)));
            }
            const span = document.createElement('span');
            span.className = index === currentIndex ? 'popup-search-hit popup-search-current' : 'popup-search-hit';
            span.dataset.popupSearchTarget = targetId;
            span.style.backgroundColor = bg;
            span.style.color = fg;
            if (index === currentIndex) span.style.textDecoration = 'underline';
            span.textContent = text.slice(start, start + needleLength);
            overlay.appendChild(span);
            cursor = start + needleLength;
        });
        if (cursor < text.length) {
            overlay.appendChild(document.createTextNode(text.slice(cursor)));
        }

        const current = overlay.querySelector('.popup-search-current');
        if (current) {
            window.requestAnimationFrame(() => current.scrollIntoView({ block: 'center', inline: 'nearest' }));
        }
    }

    function popupTextSearchBindTemporaryDoubleClickHighlights(element) {
        if (!element || element.dataset.popupTempDblclickBound === 'true') return;
        element.dataset.popupTempDblclickBound = 'true';
        element.addEventListener('dblclick', popupTextSearchTemporaryHighlightDoubleClick);
    }

    function popupTextSearchTemporaryHighlightDoubleClick(event) {
        const root = event.currentTarget;
        const selection = window.getSelection();
        const word = selection ? selection.toString().trim() : '';
        if (!word) return;
        popupTextSearchHighlightTemporaryOccurrences(root, word);
    }

    function popupTextSearchHighlightTemporaryOccurrences(root, word) {
        const color = randomHilightColor();
        const matches = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const parent = node.parentElement;
                if (!node.nodeValue || !parent || parent.closest('.popup-overlay-temp-highlight')) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        let node = walker.nextNode();
        while (node) {
            collectWholeWordMatches(node, word).forEach(match => matches.push(match));
            node = walker.nextNode();
        }

        matches.reverse().forEach(match => {
            const range = document.createRange();
            range.setStart(match.node, match.start);
            range.setEnd(match.node, match.end);
            const span = document.createElement('span');
            span.className = 'popup-overlay-temp-highlight';
            span.style.backgroundColor = color;
            range.surroundContents(span);
        });
        if (matches.length) {
            normalizeEditorDom(root, { quiet: true });
        }
    }

    function popupTextSearchNodeFilter(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.popup-text-search-controls, .popup-search-hit, script, style, textarea, input, select, button')) {
            return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    }

    function popupTextSearchBuildIndex(target) {
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT, { acceptNode: popupTextSearchNodeFilter });
        const textNodes = [];
        let text = '';
        let node;
        while ((node = walker.nextNode())) {
            const start = text.length;
            text += node.nodeValue;
            textNodes.push({ node, start, end: text.length });
        }
        return { text, textNodes };
    }

    function popupTextSearchNextInElement(target, targetId, needle, direction) {
        const state = getPopupTextSearchState(targetId);
        popupTextSearchClearDomHighlights(targetId);

        const { text, textNodes } = popupTextSearchBuildIndex(target);
        const ranges = [];
        let idx = text.indexOf(needle);
        while (idx !== -1) {
            ranges.push({ start: idx, end: idx + needle.length });
            idx = text.indexOf(needle, idx + Math.max(needle.length, 1));
        }

        if (!ranges.length) {
            popupTextSearchSetCount(targetId, '0');
            return;
        }

        state.pos = (state.pos + direction + ranges.length) % ranges.length;
        popupTextSearchApplyElementHighlights(targetId, textNodes, ranges, state.pos, state.bg, state.fg);
        const current = Array.from(target.querySelectorAll('span.popup-search-current'))
            .find(span => span.dataset.popupSearchTarget === targetId);
        if (current) current.scrollIntoView({ block: 'center', inline: 'nearest' });
        popupTextSearchSetCount(targetId, `${state.pos + 1}/${ranges.length}`);
        popupTextSearchRestoreInputFocus(targetId);
    }

    function popupTextSearchApplyElementHighlights(targetId, textNodes, ranges, currentIndex, bg, fg) {
        const pieces = [];
        ranges.forEach((range, rangeIndex) => {
            textNodes.forEach(({ node, start, end }, order) => {
                if (end <= range.start || start >= range.end) return;
                pieces.push({
                    node,
                    order,
                    rangeIndex,
                    spanStart: Math.max(range.start, start) - start,
                    spanEnd: Math.min(range.end, end) - start
                });
            });
        });

        pieces.sort((a, b) => {
            if (a.order !== b.order) return b.order - a.order;
            return b.spanStart - a.spanStart;
        });

        pieces.forEach(({ node, rangeIndex, spanStart, spanEnd }) => {
            if (!node.parentNode || spanStart >= spanEnd) return;
            const range = document.createRange();
            range.setStart(node, spanStart);
            range.setEnd(node, spanEnd);
            const span = document.createElement('span');
            span.className = rangeIndex === currentIndex ? 'popup-search-hit popup-search-current' : 'popup-search-hit';
            span.dataset.popupSearchTarget = targetId;
            span.style.backgroundColor = bg;
            span.style.color = fg;
            if (rangeIndex === currentIndex) span.style.textDecoration = 'underline';
            try {
                range.surroundContents(span);
            } catch (_) {
                const fragment = range.extractContents();
                span.appendChild(fragment);
                range.insertNode(span);
            }
        });
    }

    function removeInlineStyle(styleName) {
        const commandByStyle = {
            fontWeight: 'bold',
            fontStyle: 'italic',
            textDecoration: 'underline'
        };
        const command = commandByStyle[styleName];
        if (!command) {
            return;
        }
        document.querySelector('[data-command="' + command + '"]')?.setAttribute('aria-pressed', 'false');
        if (!document.queryCommandState || document.queryCommandState(command)) {
            document.execCommand(command, false, null);
        }
    }

    function saveEditorRange() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) {
            return;
        }
        const range = selection.getRangeAt(0);
        if (editor.contains(range.commonAncestorContainer)) {
            savedEditorRange = range.cloneRange();
        }
    }

    function getCurrentEditorSelectionRange() {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
            const range = selection.getRangeAt(0);
            if (!range.collapsed && editor.contains(range.commonAncestorContainer)) {
                return range.cloneRange();
            }
        }

        if (savedEditorRange && !savedEditorRange.collapsed && editor.contains(savedEditorRange.commonAncestorContainer)) {
            return savedEditorRange.cloneRange();
        }

        return null;
    }

    function getInsertionRange() {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
            const range = selection.getRangeAt(0);
            if (editor.contains(range.commonAncestorContainer) && range.collapsed) {
                return range.cloneRange();
            }
        }
        if (savedEditorRange && editor.contains(savedEditorRange.commonAncestorContainer)) {
            return savedEditorRange.cloneRange();
        }
        if (selection && selection.rangeCount > 0) {
            const range = selection.getRangeAt(0);
            if (editor.contains(range.commonAncestorContainer)) {
                return range.cloneRange();
            }
        }
        return null;
    }

    function getEditorSelectionRange() {
        const selection = window.getSelection();
        if (selection && selection.rangeCount) {
            const range = selection.getRangeAt(0);
            if (editor.contains(range.commonAncestorContainer)) {
                return range;
            }
        }
        if (savedEditorRange && editor.contains(savedEditorRange.commonAncestorContainer)) {
            return savedEditorRange.cloneRange();
        }
        return null;
    }

    function getNonCollapsedEditorSelectionRange() {
        const range = getEditorSelectionRange();
        return range && !range.collapsed ? range.cloneRange() : null;
    }

    function getEditorSelectionText() {
        const range = getNonCollapsedEditorSelectionRange();
        if (!range) return null;
        const container = document.createElement('div');
        container.appendChild(range.cloneContents());
        return cleanEditorSelectionText(extractTextWithLineBreaks(container));
    }

    function getEditorSelectionHtml() {
        const range = getNonCollapsedEditorSelectionRange();
        if (!range) return null;
        const container = document.createElement('div');
        container.appendChild(range.cloneContents());
        return container.innerHTML;
    }

    function toggleCursorInsertMode() {
        if (savedEditorRange && !savedEditorRange.collapsed) {
            cursorsAtSelectionLineStarts();
            return;
        }

        cursorInsertMode = !cursorInsertMode;
        const button = document.getElementById('toggleCursorModeBtn');
        button.classList.toggle('active', cursorInsertMode);
        editor.style.cursor = cursorInsertMode ? 'crosshair' : '';
        setStatus(cursorInsertMode ? 'Click in the editor to add cursors.' : 'Cursor insertion mode off.');
    }

    function insertCursorOnMouseDown(event) {
        if (!cursorInsertMode) {
            return;
        }
        event.preventDefault();

        const range = rangeFromPoint(event.clientX, event.clientY);
        if (!range || !editor.contains(range.commonAncestorContainer)) {
            setStatus('Could not determine cursor location.');
            return;
        }

        range.collapse(true);
        addCursorAtRange(range);
        setStatus(`Cursor added. Total: ${cursors.length}`);
        scheduleSend();
    }

    function isUuidTokenChar(ch) {
        return /^[A-Za-z0-9._:-]$/.test(ch);
    }

    function isSvgTextElement(el) {
        return el && el.namespaceURI === 'http://www.w3.org/2000/svg' && /^(text|tspan|textPath)$/i.test(el.tagName || '');
    }

    function closestUuidTextScope(node) {
        const el = node && node.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        if (!el) return null;
        const svgText = el.closest && el.closest('text');
        if (svgText && svgText.namespaceURI === 'http://www.w3.org/2000/svg') return svgText;
        return el.closest && el.closest('div,p,li,tr,td,th,pre,section,article,blockquote,h1,h2,h3,h4,h5,h6,#editor');
    }

    function fragmentHasUuidBoundary(fragment) {
        const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, null, false);
        let n;
        while ((n = walker.nextNode())) {
            if (n.nodeType === Node.TEXT_NODE) {
                if ((n.textContent || '').length > 0 && !/^[A-Za-z0-9._:-]*$/.test(n.textContent)) {
                    return true;
                }
            } else if (n.nodeType === Node.ELEMENT_NODE) {
                const tag = (n.tagName || '').toLowerCase();
                if (/^(br|div|p|li|tr|td|th|pre|section|article|blockquote|h[1-6])$/.test(tag)) {
                    return true;
                }
            }
        }
        return false;
    }

    function canCrossUuidTextBoundary(fromNode, toNode, direction) {
        if (!fromNode || !toNode) return false;

        const fromScope = closestUuidTextScope(fromNode);
        const toScope = closestUuidTextScope(toNode);
        if (fromScope !== toScope) return false;

        const range = document.createRange();
        try {
            if (direction === 'forward') {
                range.setStart(fromNode, fromNode.textContent.length);
                range.setEnd(toNode, 0);
            } else {
                range.setStart(toNode, toNode.textContent.length);
                range.setEnd(fromNode, 0);
            }
        } catch (_) {
            return false;
        }

        return !fragmentHasUuidBoundary(range.cloneContents());
    }
    function getUuidTokenAtRange(range) {
        const editor = document.getElementById('editor');
        if (!range || !editor || !editor.contains(range.startContainer)) return '';

        let node = range.startContainer;
        let offset = range.startOffset;

        if (node.nodeType !== Node.TEXT_NODE) {
            node = getNextTextNode(node);
            offset = 0;
        }
        if (!node || node.nodeType !== Node.TEXT_NODE) return '';

        const text = node.textContent || '';
        if (offset > 0 && (offset >= text.length || !isUuidTokenChar(text[offset])) && isUuidTokenChar(text[offset - 1])) {
            offset--;
        }

        const forwardParts = [];
        let forwardNode = node;
        let forwardOffset = offset;
        while (forwardNode) {
            const s = forwardNode.textContent || '';
            let i = forwardOffset;
            while (i < s.length && isUuidTokenChar(s[i])) i++;
            forwardParts.push(s.slice(forwardOffset, i));
            if (i < s.length) break;
            const nextNode = getNextTextNode(forwardNode);
            if (!canCrossUuidTextBoundary(forwardNode, nextNode, 'forward')) break;
            forwardNode = nextNode;
            forwardOffset = 0;
        }

        const backwardParts = [];
        let backwardNode = node;
        let backwardOffset = offset;
        while (backwardNode) {
            const s = backwardNode.textContent || '';
            let i = Math.min(backwardOffset, s.length);
            while (i > 0 && isUuidTokenChar(s[i - 1])) i--;
            backwardParts.push(s.slice(i, backwardOffset));
            if (i > 0) break;
            const prevNode = getPreviousTextNode(backwardNode);
            if (!canCrossUuidTextBoundary(backwardNode, prevNode, 'backward')) break;
            backwardNode = prevNode;
            backwardOffset = backwardNode ? backwardNode.textContent.length : 0;
        }

        return backwardParts.reverse().join('') + forwardParts.join('');
    }

    function cancelUuidPickMode(message = 'UUID picker cancelled.') {
        uuidPickMode = false;
        uuidPickClipboardText = '';
        editor.style.cursor = cursorInsertMode ? 'crosshair' : '';
        setStatus(message);
    }

    function startUuidPickMode() {
        svgPicker?.abort();
        pendingImageMap?.abort();
        if (diffNotesPickState) {
            cancelDiffNotesMode('diffnotes: note selection cancelled.');
        }
        uuidPickMode = true;
        uuidPickClipboardText = '';
        editor.style.cursor = 'copy';
        setStatus('Token picker: click tokens to append them to the clipboard; press F8 again when finished.');
    }

    async function handleUuidPickClick(event) {
        if (!uuidPickMode) return;

        const editor = document.getElementById('editor');
        if (!editor || !editor.contains(event.target)) {
            setStatus('Token picker is still active. Click a token in the editor, or press F8 when finished.');
            return;
        }

        event.preventDefault();
        event.stopPropagation();

        const range = rangeFromPoint(event.clientX, event.clientY);
        const token = getUuidTokenAtRange(range);

        if (!token) {
            setStatus('No token found there. Token picker is still active; press F8 when finished.');
            return;
        }

        uuidPickClipboardText = uuidPickClipboardText
            ? `${uuidPickClipboardText} ${token}`
            : token;
        const clipboardText = uuidPickClipboardText;
        uuidPickClipboardWriteChain = uuidPickClipboardWriteChain
            .catch(() => {})
            .then(() => navigator.clipboard.writeText(clipboardText));
        try {
            await uuidPickClipboardWriteChain;
            if (uuidPickMode) setStatus('Clipboard: ' + clipboardText + ' — click another token or press F8.');
        } catch (err) {
            if (uuidPickMode) setStatus('Failed to copy accumulated tokens: ' + err + ' Press F8 to finish.');
        }
    }

    function rangeFromPoint(x, y) {
        if (document.caretRangeFromPoint) {
            return document.caretRangeFromPoint(x, y);
        }
        if (document.caretPositionFromPoint) {
            const position = document.caretPositionFromPoint(x, y);
            if (!position) {
                return null;
            }
            const range = document.createRange();
            range.setStart(position.offsetNode, position.offset);
            return range;
        }
        return null;
    }

    function addCursorAtRange(range) {
        const normalized = range.cloneRange();
        normalized.collapse(true);
        const span = document.createElement('span');
        span.className = 'cursor';
        span.setAttribute('contenteditable', 'false');
        normalized.insertNode(span);

        const after = document.createRange();
        after.setStartAfter(span);
        after.collapse(true);
        cursors.push({ span, range: after });
    }

    function cursorsAtSelectionLineStarts() {
        cursorsAtSelectionLineEdges('start');
    }

    function cursorsAtSelectionLineEnds() {
        cursorsAtSelectionLineEdges('end');
    }

    function cursorsAtSelectionLineEdges(edge) {
        const range = getCurrentEditorSelectionRange();
        if (!range || range.collapsed || !editor.contains(range.commonAncestorContainer)) {
            setStatus('No selected lines for cursor placement.');
            return;
        }

        const positions = cursorPositionsForRenderedSelectionLines(range, edge);
        if (!positions.length) {
            setStatus('No rendered selected lines for cursor placement.');
            return;
        }

        clearAllCursors(false);
        positions.reverse().forEach(position => {
            const cursorRange = document.createRange();
            cursorRange.setStart(position.node, position.offset);
            cursorRange.collapse(true);
            addCursorAtRange(cursorRange);
        });
        setStatus(`Added ${cursors.length} cursor(s) at selected line ${edge}s.`);
        scheduleSend();
    }

    function requestCmdServerControl(action, port) {
        const numericPort = Number(port);
        if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
            return Promise.reject(new Error('Port must be an integer from 1 to 65535.'));
        }
        const requestId = `cmd-server-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        return new Promise((resolve, reject) => {
            pendingCmdServerControls.set(requestId, { resolve, reject });
            vscode.postMessage({ type: `${action}CmdServer`, requestId, port: numericPort });
        });
    }

    function handleCmdServerControlResult(message) {
        const pending = pendingCmdServerControls.get(message.requestId);
        if (!pending) return;
        pendingCmdServerControls.delete(message.requestId);
        if (message.ok) pending.resolve(message.port);
        else pending.reject(new Error(message.error || 'Command server operation failed.'));
    }

    async function executeCmdServerCommand(message) {
        try {
            const result = await evaluateJsCommand(String(message.command || ''), { remote: true });
            scheduleSend();
            vscode.postMessage({
                type: 'cmdServerEvalResult', requestId: message.requestId, ok: true,
                result: formatCmdServerResult(result)
            });
        } catch (error) {
            vscode.postMessage({
                type: 'cmdServerEvalResult', requestId: message.requestId, ok: false,
                error: error && error.message ? error.message : String(error)
            });
        }
    }

    function formatCmdServerResult(result) {
        if (result === undefined) return 'undefined';
        if (typeof result === 'string') return result;
        try {
            return JSON.stringify(result);
        } catch {
            return String(result);
        }
    }

    function cursorPositionsForRenderedSelectionLines(selectionRange, edge = 'start') {
        const byLine = new Map();
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const parent = node.parentElement;
                if (!node.nodeValue || !parent) return NodeFilter.FILTER_REJECT;
                if (parent.closest('.line-number, .cursor, .cursor-marker, button, textarea, input, select, script, style, #textPopup, #findReplaceDialog')) {
                    return NodeFilter.FILTER_REJECT;
                }
                return selectionRange.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            }
        });

        let node;
        while ((node = walker.nextNode())) {
            collectCursorPositionsForTextNode(selectionRange, node, edge, byLine);
        }

        return Array.from(byLine.values())
            .sort((a, b) => a.top - b.top)
            .map(({ node, offset }) => ({ node, offset }));
    }

    function collectCursorPositionsForTextNode(selectionRange, node, edge, byLine) {
        const text = node.nodeValue || '';
        for (let i = 0; i < text.length; i += 1) {
            const charRange = document.createRange();
            charRange.setStart(node, i);
            charRange.setEnd(node, i + 1);
            if (!rangesOverlap(selectionRange, charRange)) {
                continue;
            }

            Array.from(charRange.getClientRects()).forEach(rect => {
                if (!rect || (rect.width === 0 && rect.height === 0)) return;
                const key = Math.round(rect.top);
                const existing = byLine.get(key);
                const metric = edge === 'end' ? rect.right : rect.left;
                const isBetter = !existing || (edge === 'end' ? metric > existing.metric : metric < existing.metric);
                if (isBetter) {
                    byLine.set(key, {
                        top: rect.top,
                        metric,
                        node,
                        offset: edge === 'end' ? i + 1 : i
                    });
                }
            });
        }
    }

    function rangesOverlap(a, b) {
        return a.compareBoundaryPoints(Range.END_TO_START, b) < 0 &&
            a.compareBoundaryPoints(Range.START_TO_END, b) > 0;
    }

    function selectedLineEdgeOffsets(plainText, startOffset, endOffset, edge = 'start') {
        const text = String(plainText || '');
        const start = Math.max(0, Math.min(Number.parseInt(startOffset, 10) || 0, text.length));
        const end = Math.max(start, Math.min(Number.parseInt(endOffset, 10) || start, text.length));
        const firstLineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const offsets = [];
        let lineStart = firstLineStart;

        while (lineStart <= text.length && lineStart <= end) {
            const newline = text.indexOf('\n', lineStart);
            const lineEnd = newline < 0 ? text.length : newline;
            if (lineEnd >= start && lineStart <= end) {
                offsets.push(edge === 'end' ? lineEnd : lineStart);
            }
            if (newline < 0 || newline + 1 > end) {
                break;
            }
            lineStart = newline + 1;
        }

        return Array.from(new Set(offsets)).sort((a, b) => a - b);
    }

    function removeCursorsInSelection() {
        const selection = getNonCollapsedEditorSelectionRange();
        if (!selection) return 0;
        const removed = cursors.filter(cursor => selection.intersectsNode(cursor.span));
        const targets = new Set(removed);
        cursors = cursors.filter(cursor => !targets.has(cursor));
        removed.forEach(cursor => cursor.span.remove());
        setStatus('Removed ' + removed.length + ' selected cursors.');
        return removed.length;
    }

    function insertGeneratedTextAtCursors(generatorFn) {
        if (typeof generatorFn !== 'function') throw new TypeError('Expected a text generator.');
        const edits = cursors.slice().sort((a, b) =>
            b.range.compareBoundaryPoints(Range.START_TO_START, a.range)
        ).map(cursor => ({ cursor, text: String(generatorFn()) }));
        for (const { cursor, text } of edits) {
            cursor.span.before(document.createTextNode(text));
        }
        scheduleSend();
        return edits.length;
    }

    function clearAllCursors(report = true) {
        cursors.forEach(cursor => {
            if (cursor.span && cursor.span.parentNode) {
                cursor.span.remove();
            }
        });
        editor.querySelectorAll('.cursor').forEach(span => span.remove());
        editor.normalize();
        cursors = [];
        cursorInsertMode = false;
        document.getElementById('toggleCursorModeBtn').classList.remove('active');
        editor.style.cursor = '';
        if (report) {
            setStatus('All cursors removed.');
            scheduleSend();
        }
    }

    function alignWithCursors() {
        alignWithCursorsByDeleting('right');
    }

    function alignWithCursorsFromLeft() {
        alignWithCursorsByDeleting('left');
    }

    function alignWithCursorsByDeleting(side) {
        if (!cursors.length) {
            setStatus('No cursors to align with.');
            return;
        }

        const offsets = cursors.map(cursor => plainOffsetForRangeStart(cursor.range))
            .filter(offset => offset >= 0)
            .sort((a, b) => b - a);

        clearAllCursors(false);
        const newRanges = [];
        let changed = 0;
        offsets.forEach(offset => {
            const edit = computeAlignWhitespaceEdit(getPlainTextForIndexing(), offset, side);
            if (edit.changed && deletePlainRange(edit.deleteStart, edit.deleteEnd)) {
                changed += 1;
            }

            const position = getTextPositionForPlainOffset(Math.min(edit.cursorOffset, getPlainTextForIndexing().length));
            if (position) {
                newRanges.push(createCollapsedRange(position.node, position.offset));
            }
        });

        hydrateEditorControls(editor);
        newRanges.reverse().forEach(range => addCursorAtRange(range));

        setStatus(`Aligned with cursors by deleting ${changed} ${side === 'left' ? 'preceding' : 'following'} space/tab character${changed === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function computeAlignWhitespaceEdit(plainText, offset, side = 'right') {
        const text = String(plainText || '');
        const cursorOffset = Math.max(0, Math.min(Number.parseInt(offset, 10) || 0, text.length));
        const direction = side === 'left' ? 'left' : 'right';
        const deleteStart = direction === 'left' ? cursorOffset - 1 : cursorOffset;

        if (deleteStart < 0 || deleteStart >= text.length) {
            return {
                changed: false,
                cursorOffset,
                deleteStart: -1,
                deleteEnd: -1
            };
        }

        const charToDelete = text.charAt(deleteStart);
        if (charToDelete !== ' ' && charToDelete !== '\t') {
            return {
                changed: false,
                cursorOffset,
                deleteStart: -1,
                deleteEnd: -1
            };
        }

        return {
            changed: true,
            cursorOffset: direction === 'left' ? deleteStart : cursorOffset,
            deleteStart,
            deleteEnd: deleteStart + 1
        };
    }

    function handleCursorKeydown(event) {
        if (event.key === 'Alt' || event.key === 'Shift' || event.key === 'Control' || event.key === 'Meta') {
            return;
        }

        if (event.key === 'Backspace') {
            event.preventDefault();
            editAtCursors('backspace');
        } else if (event.key === 'Delete') {
            event.preventDefault();
            editAtCursors('delete');
        } else if (event.key === 'Enter') {
            event.preventDefault();
            editAtCursors('insert', '\n');
        } else if (event.key === 'Tab') {
            event.preventDefault();
            editAtCursors('insert', '    ');
        } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            moveCursors('left');
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            moveCursors('right');
        } else if (event.key.length === 1) {
            event.preventDefault();
            editAtCursors('insert', event.key);
        }
    }

    function handleEditorPaste(event) {
        const svgFile = Array.from(event.clipboardData?.files || []).find(file => file.type === 'image/svg+xml');
        if (svgFile && !cursors.length) {
            const range = getEditorSelectionRange()?.cloneRange();
            if (!range) return;
            event.preventDefault();
            const reader = new FileReader();
            reader.onload = () => {
                if (!editor.contains(range.commonAncestorContainer)) return;
                const img = document.createElement('img');
                img.src = reader.result;
                img.alt = svgFile.name || 'SVG image';
                insertNodeAtRange(img, range);
                scheduleSend();
            };
            reader.onerror = () => setStatus('Could not paste SVG image.');
            reader.readAsDataURL(svgFile);
            return;
        }
        if (!cursors.length) {
            window.setTimeout(scheduleSend, 0);
            return;
        }

        event.preventDefault();
        const dataTransfer = event.clipboardData;
        if (!dataTransfer) {
            setStatus('Clipboard data is unavailable for multi-cursor paste.');
            return;
        }

        const html = dataTransfer.getData('text/html');
        if (html) {
            pasteHtmlAtCursors(html);
            return;
        }

        const imageFile = Array.from(dataTransfer.files || []).find(file => file.type && file.type.startsWith('image/'));
        if (imageFile) {
            const reader = new FileReader();
            reader.onload = () => {
                pasteHtmlAtCursors(`<img src="${escapeHtmlAttribute(reader.result || '')}" />`);
            };
            reader.onerror = () => setStatus('Image paste failed.');
            reader.readAsDataURL(imageFile);
            return;
        }

        const text = dataTransfer.getData('text/plain');
        if (text) {
            editAtCursors('insert', text);
            setStatus(`Pasted plain text into ${cursors.length} cursor${cursors.length === 1 ? '' : 's'}.`);
            return;
        }

        setStatus('Clipboard is empty.');
    }

    function exportHtmlCopy() {
        vscode.postMessage({ type: 'exportCopy', format: 'html', plainText: getPlainText(), editorHtml: getEditorHtmlForSave(),
            copyToClipboard: document.getElementById('copy-on-export').checked });
    }

    function getEditorHTML() {
        const html = getEditorHtmlForSave();
        showTextPopup(html);
        return html;
    }

    function setEditorHTML(value) {
        if (value === undefined) {
            showTextPopup(setEditorHTML, 'Replace editor HTML:', getEditorHtmlForSave());
            return;
        }
        saveSnapshot();
        clearAllCursors(false);
        editor.innerHTML = String(value);
        hydrateEditorControls(editor);
        hydrateEmbeddedVideoSources(editor);
        savedEditorRange = null;
        scheduleSend();
    }

    function importFiles() {
        if (!importInput) {
            importInput = document.createElement('input');
            importInput.type = 'file';
            importInput.multiple = true;
            importInput.hidden = true;
            document.body.appendChild(importInput);
        }
        const range = getEditorSelectionRange()?.cloneRange() || rangeFromIndex('end');
        importInput.onchange = async () => {
            const files = Array.from(importInput.files);
            importInput.value = '';
            if (!files.length) return;
            try {
                const fragment = document.createDocumentFragment();
                for (const file of files) {
                    const contents = await file.text();
                    if (fragment.hasChildNodes()) fragment.append(document.createElement('br'));
                    if (/\.svg$/i.test(file.name)) {
                        fragment.append(parseSvgText(contents));
                        continue;
                    }
                    const doc = /\.html?$/i.test(file.name) ? new DOMParser().parseFromString(contents, 'text/html') : null;
                    const layer = doc?.getElementById('editor');
                    if (!layer) {
                        fragment.append(document.createTextNode(contents.replace(/\r\n?/g, '\n')));
                        continue;
                    }
                    // Import content, not the standalone application's scripts or global styles.
                    inlineImportedPresentation(doc, layer);
                    hydrateEditorControls(layer);
                    layer.querySelectorAll('script,style,link,meta,base,iframe,object,embed,form,template,foreignObject').forEach(n => n.remove());
                    for (const el of layer.querySelectorAll('*')) {
                        for (const attr of Array.from(el.attributes)) {
                            if (/^on/i.test(attr.name) || /^(?:javascript|vbscript):/i.test(attr.value.replace(/\s/g, ''))) el.removeAttribute(attr.name);
                        }
                    }
                    while (layer.firstChild) fragment.append(layer.firstChild);
                }
                if (!editor.contains(range.commonAncestorContainer)) throw Error('Insertion point changed.');
                if (!fragment.lastChild) return;
                saveSnapshot();
                const last = fragment.lastChild;
                range.deleteContents();
                range.insertNode(fragment);
                range.setStartAfter(last);
                range.collapse(true);
                editor.focus();
                const sel = getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
                savedEditorRange = range.cloneRange();
                hydrateEditorControls(editor);
                hydrateEmbeddedVideoSources(editor);
                scheduleSend();
                setStatus('Inserted ' + files.length + ' file(s).');
            } catch (error) {
                setStatus('Import failed: ' + error.message);
            }
        };
        importInput.click();
    }

    function inlineImportedPresentation(doc, layer) {
        // Materialize only portable presentation. Do not install application CSS or
        // allow imported positioning and selectors to affect the VS Code shell.
        const allowed = ['color', 'background-color', 'font-family', 'font-size', 'font-weight',
            'font-style', 'text-decoration', 'white-space', 'text-align', 'vertical-align'];
        const explicit = new WeakMap();
        for (const style of doc.querySelectorAll('style')) {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(style.textContent);
            for (const rule of sheet.cssRules) {
                if (!(rule instanceof CSSStyleRule)) continue;
                let matches;
                try { matches = layer.querySelectorAll(rule.selectorText); } catch { continue; }
                for (const el of matches) {
                    if (!el.style) continue;
                    if (!explicit.has(el)) explicit.set(el, new Set(Array.from(el.style)));
                    for (const prop of allowed) {
                        const value = rule.style.getPropertyValue(prop);
                        if (value && !explicit.get(el).has(prop)) el.style.setProperty(prop, value);
                    }
                }
            }
        }
    }

    async function svg2clipboard() {
        const { markup, count } = buildEditorSvgMarkup();
        if (!count) throw Error('No inline SVG to copy.');
        await navigator.clipboard.writeText(markup);
        return count;
    }

    function savesvg() {
        const { markup, count } = buildEditorSvgMarkup();
        if (!count) throw Error('No inline SVG to export.');
        vscode.postMessage({ type: 'exportCopy', format: 'svg', markup });
        return count;
    }

    function pickSvg(prompt, action) {
        svgPicker?.abort();
        pendingImageMap?.abort();
        if (uuidPickMode) cancelUuidPickMode();
        if (!editor.querySelector('svg')) throw Error('Insert an inline SVG first.');
        const session = new AbortController();
        svgPicker = session;
        const previous = editor.style.cursor;
        editor.style.cursor = 'crosshair';
        session.signal.addEventListener('abort', () => {
            svgPicker = null;
            editor.style.cursor = previous;
        }, { once: true });
        window.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            session.abort();
            setStatus('SVG edit cancelled.');
        }, { capture: true, signal: session.signal });
        editor.addEventListener('click', event => {
            event.preventDefault();
            event.stopImmediatePropagation();
            const svg = event.target.closest('svg');
            if (!svg) return;
            if (action(svg, event)) {
                session.abort();
                scheduleSend();
            }
        }, { capture: true, signal: session.signal });
        return prompt + ' (Escape cancels).';
    }

    function svgtext(value = 'text') {
        return pickSvg('Click where the label should start', (svg, event) => {
            const parent = svg.querySelector(':scope > g[data-spectral-svg-transform-root]') || svg;
            const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(parent.getScreenCTM().inverse());
            if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
            const label = document.createElementNS(svg.namespaceURI, 'text');
            label.textContent = String(value);
            label.setAttribute('x', p.x);
            label.setAttribute('y', p.y);
            label.setAttribute('dominant-baseline', 'middle');
            label.setAttribute('fill', document.getElementById('colorChooser').value);
            const font = document.getElementById('fontChooser').value;
            if (font !== 'No Selection') label.setAttribute('font-family', font);
            label.setAttribute('font-size', ({ 1: 10, 3: 16, 5: 24, 7: 32 })[document.getElementById('sizeChooser').value] || 16);
            Object.assign(label.style, highlightEmphasis);
            saveSnapshot();
            parent.append(label);
            setStatus('SVG label inserted.');
            return true;
        });
    }

    function add_svg_text() { return svgtext(); }
    function edit_svg_text(target = window.getSelection()?.anchorNode) {
        const editor = document.getElementById('editor');
        const element = typeof target === 'string' ? document.getElementById(target)
            : target?.nodeType === Node.ELEMENT_NODE ? target : target?.parentElement;
        const label = element?.closest('text');
        if (!label || label.namespaceURI !== 'http://www.w3.org/2000/svg' || !editor.contains(label)) {
            setStatus('Alt-click an inline SVG text label to edit it.');
            return false;
        }

        const nodes = [];
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.data.trim() && node.parentElement.closest('text') === label &&
                !node.parentElement.closest('title, desc, style, script, metadata')) nodes.push(node);
        }
        if (!nodes.length) return false;
        const originals = nodes.map(node => node.data);
        const fields = originals.map((value, index) => ({
            name: 'svg-text-' + index,
            label: originals.length === 1 ? 'Text' : 'Text segment ' + (index + 1),
            value,
            multiline: /[\r\n]/.test(value)
        }));
        showInputDialog('Edit SVG text', fields, (...values) => {
            if (!editor.contains(label) || nodes.some((node, index) => !label.contains(node) || node.data !== originals[index])) {
                setStatus('SVG text changed while the dialog was open. Please reopen it.');
                return;
            }
            if (values.every((value, index) => value === originals[index])) return;
            saveSnapshot();
            nodes.forEach((node, index) => { node.data = values[index]; });
            // Imported highlights can have separate SVG background rectangles.
            for (const span of label.querySelectorAll('[data-spectral-svg-hl-rect-id]')) {
                const id = span.getAttribute('data-spectral-svg-hl-rect-id');
                const rect = label.ownerSVGElement.querySelector('rect[data-spectral-svg-hl-rect-id="' + CSS.escape(id) + '"]');
                if (!rect) continue;
                try {
                    const box = span.getBBox();
                    rect.setAttribute('x', String(box.x - 1.5));
                    rect.setAttribute('y', String(box.y - 1));
                    rect.setAttribute('width', String(box.width + 3));
                    rect.setAttribute('height', String(box.height + 2));
                } catch (_) { /* A hidden label may not have a bounding box. */ }
            }
            scheduleSend();
            setStatus('SVG text edited.');
        });
        return true;
    }

    function handleSvgTextEditClick(event) {
        if (!event.altKey || event.ctrlKey || event.metaKey || event.button !== 0 || !event.target.closest('text')) return;
        if (edit_svg_text(event.target)) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }

    function delete_svg_text() {
        return pickSvg('Click the SVG label to delete', (svg, event) => {
            const label = event.target.closest('text');
            if (!label || !svg.contains(label)) return false;
            saveSnapshot();
            label.remove();
            setStatus('SVG label deleted.');
            return true;
        });
    }

    function pickGraphicsToDelete(included) {
        let first;
        return pickSvg('Click the first corner of the deletion rectangle', (svg, event) => {
            if (!first) {
                first = { svg, x: event.clientX, y: event.clientY };
                setStatus('Click the opposite corner on the same SVG. Escape cancels.');
                return false;
            }
            if (first.svg !== svg) return false;
            const [left, right] = [first.x, event.clientX].sort((a,b) => a-b);
            const [top, bottom] = [first.y, event.clientY].sort((a,b) => a-b);
            const shapes = [...svg.querySelectorAll('path,rect,circle,ellipse,line,polyline,polygon,text,image,use,foreignObject')].filter(el => {
                if (el.closest('svg') !== svg || el.closest('defs,clipPath,mask,marker,pattern,symbol')) return false;
                const r = el.getBoundingClientRect();
                if (!r.width && !r.height) return false;
                return included ? r.left >= left && r.top >= top && r.right <= right && r.bottom <= bottom
                    : r.left <= right && r.top <= bottom && r.right >= left && r.bottom >= top;
            });
            if (shapes.length) saveSnapshot();
            shapes.forEach(el => el.remove());
            setStatus('Deleted ' + shapes.length + ' SVG element(s).');
            return true;
        });
    }
    function delgraphics() { return pickGraphicsToDelete(false); }
    function delgraphics_included() { return pickGraphicsToDelete(true); }

    function handleEditorCopy(event) {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || !selection.rangeCount) {
            return;
        }
        const range = selection.getRangeAt(0);
        if (!editor.contains(range.commonAncestorContainer) || !event.clipboardData) {
            return;
        }

        event.preventDefault();
        const container = document.createElement('div');
        container.appendChild(range.cloneContents());
        container.querySelectorAll('.cursor, .cursor-marker, .line-number').forEach(node => node.remove());
        container.querySelectorAll('.note-button').forEach(button => {
            if (button.dataset.message) {
                button.setAttribute('data-message', button.dataset.message);
            }
        });
        container.querySelectorAll('a[data-select-id]').forEach(anchor => {
            anchor.setAttribute('data-select-id', anchor.getAttribute('data-select-id'));
        });

        const html = postProcessForEmail(container.innerHTML);
        const plainText = extractTextWithLineBreaks(container).replace(/\r\n|\r/g, '\n');
        event.clipboardData.setData('text/html', html);
        event.clipboardData.setData('text/plain', plainText);
        setStatus('Copied selected Spectral content.');
    }

    function editAtCursors(operation, text) {
        if (!cursors.length) {
            return;
        }

        const offsets = cursors.map(cursor => plainOffsetForRangeStart(cursor.range))
            .filter(offset => offset >= 0)
            .sort((a, b) => b - a);

        clearAllCursors(false);
        const newRanges = [];

        offsets.forEach(offset => {
            if (operation === 'insert') {
                const inserted = insertPlainTextAtOffset(offset, text);
                if (inserted) {
                    const position = getTextPositionForPlainOffset(offset + text.length);
                    if (position) {
                        newRanges.push(createCollapsedRange(position.node, position.offset));
                    }
                }
            } else if (operation === 'backspace') {
                if (offset > 0 && deletePlainRange(offset - 1, offset)) {
                    const position = getTextPositionForPlainOffset(offset - 1);
                    if (position) {
                        newRanges.push(createCollapsedRange(position.node, position.offset));
                    }
                } else {
                    const position = getTextPositionForPlainOffset(offset);
                    if (position) {
                        newRanges.push(createCollapsedRange(position.node, position.offset));
                    }
                }
            } else if (operation === 'delete') {
                deletePlainRange(offset, offset + 1);
                const position = getTextPositionForPlainOffset(offset);
                if (position) {
                    newRanges.push(createCollapsedRange(position.node, position.offset));
                }
            }
        });

        hydrateEditorControls(editor);
        newRanges.reverse().forEach(range => addCursorAtRange(range));

        setStatus(`Edited ${cursors.length} cursor${cursors.length === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function insertPlainTextAtOffset(offset, text) {
        const position = getTextPositionForPlainOffset(offset);
        if (!position) {
            return false;
        }
        const range = document.createRange();
        range.setStart(position.node, position.offset);
        range.collapse(true);
        range.insertNode(document.createTextNode(text));
        return true;
    }

    function deletePlainRange(startOffset, endOffset) {
        const plainLength = getPlainTextForIndexing().length;
        const start = Math.max(0, Math.min(startOffset, plainLength));
        const end = Math.max(start, Math.min(endOffset, plainLength));
        if (start === end) {
            return false;
        }
        if (end === start + 1 && getPlainTextForIndexing().charAt(start) === '\n') {
            const br = findBrAtPlainOffset(start);
            if (br) {
                br.remove();
                return true;
            }
        }
        const startPosition = getTextPositionForPlainOffset(start);
        const endPosition = getTextPositionForPlainOffset(end);
        if (!startPosition || !endPosition) {
            return false;
        }
        const range = document.createRange();
        range.setStart(startPosition.node, startPosition.offset);
        range.setEnd(endPosition.node, endPosition.offset);
        range.deleteContents();
        return true;
    }

    function findBrAtPlainOffset(targetOffset) {
        const target = Math.max(0, targetOffset);
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode(node) {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (node.matches && node.matches('.line-number, .cursor, .cursor-marker')) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    return node.tagName && node.tagName.toUpperCase() === 'BR'
                        ? NodeFilter.FILTER_ACCEPT
                        : NodeFilter.FILTER_SKIP;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        let total = 0;
        let node = walker.nextNode();
        while (node) {
            if (node.nodeType === Node.TEXT_NODE) {
                total += node.textContent.length;
            } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName.toUpperCase() === 'BR') {
                if (total === target) {
                    return node;
                }
                total += 1;
            }
            node = walker.nextNode();
        }
        return null;
    }

    function enumerateCursors(countStart = 1) {
        if (!cursors.length) {
            setStatus('No multi-cursors present.');
            return;
        }

        const offsets = cursors.map(cursor => plainOffsetForRangeStart(cursor.range))
            .filter(offset => offset >= 0)
            .sort((a, b) => b - a);
        const labels = enumerateCursorLabels(offsets.length, countStart);

        clearAllCursors(false);
        const newRanges = [];
        offsets.forEach((offset, index) => {
            const position = getTextPositionForPlainOffset(offset);
            if (!position || position.node.nodeType !== Node.TEXT_NODE) {
                return;
            }
            const label = labels[index] || '';
            const node = position.node;
            const current = node.textContent || '';
            node.textContent = current.slice(0, position.offset) + label + current.slice(position.offset);
            newRanges.push(createCollapsedRange(node, position.offset + label.length));
        });

        hydrateEditorControls(editor);
        newRanges.reverse().forEach(range => addCursorAtRange(range));
        setStatus(`Enumerated ${cursors.length} cursor${cursors.length === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function enumerateCursorLabels(cursorCount, countStart) {
        const count = Math.max(0, Number.parseInt(cursorCount, 10) || 0);
        const start = Number.parseInt(countStart, 10) || 1;
        let counter = count + start - 1;
        return Array.from({ length: count }, () => `#${counter--} `);
    }

    function moveCursors(direction) {
        if (!cursors.length) {
            return;
        }

        const textLength = getPlainTextForIndexing().length;
        const offsets = cursors.map(cursor => plainOffsetForRangeStart(cursor.range))
            .filter(offset => offset >= 0)
            .map(offset => direction === 'left' ? Math.max(0, offset - 1) : Math.min(textLength, offset + 1));

        clearAllCursors(false);
        offsets.reverse().forEach(offset => {
            const position = getTextPositionForPlainOffset(offset);
            if (!position) {
                return;
            }
            const range = document.createRange();
            range.setStart(position.node, position.offset);
            range.collapse(true);
            addCursorAtRange(range);
        });

        setStatus(`Moved ${cursors.length} cursor${cursors.length === 1 ? '' : 's'} ${direction}.`);
    }

    function pasteHtmlAtCursors(html) {
        if (!cursors.length) {
            setStatus('No cursors available for HTML paste.');
            return;
        }

        const offsets = cursors.map(cursor => plainOffsetForRangeStart(cursor.range))
            .filter(offset => offset >= 0)
            .sort((a, b) => b - a);

        clearAllCursors(false);
        const newRanges = [];
        offsets.forEach(offset => {
            const position = getTextPositionForPlainOffset(offset);
            if (!position) {
                return;
            }

            const range = document.createRange();
            range.setStart(position.node, position.offset);
            range.collapse(true);

            const fragment = document.createRange().createContextualFragment(html);
            const lastNode = fragment.lastChild;
            range.insertNode(fragment);

            const newRange = document.createRange();
            if (lastNode && lastNode.parentNode) {
                if (lastNode.nodeType === Node.TEXT_NODE) {
                    newRange.setStart(lastNode, lastNode.textContent.length);
                } else {
                    newRange.setStartAfter(lastNode);
                }
                newRange.collapse(true);
                newRanges.push(newRange);
            }
        });

        hydrateEditorControls(editor);
        newRanges.reverse().forEach(range => addCursorAtRange(range));
        setStatus(`Pasted HTML into ${cursors.length} cursor${cursors.length === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    async function pasteClipboardHtmlAtCursors() {
        if (!cursors.length) {
            setStatus('No cursors available for clipboard paste.');
            return;
        }

        try {
            const html = await readClipboardHtmlOrImageOrTextAsHtml();
            if (!html) {
                setStatus('Clipboard is empty.');
                return;
            }
            pasteHtmlAtCursors(html);
        } catch (error) {
            setStatus(`Clipboard paste failed: ${error.message}`);
        }
    }

    async function pasteSegmentsAcrossLines(position) {
        if (!savedEditorRange || !editor.contains(savedEditorRange.commonAncestorContainer)) {
            setStatus('Cursor is not inside the editor.');
            return;
        }

        try {
            const content = await readClipboardTextLikeContent();
            const segments = splitClipboardIntoSegments(content);
            if (!segments.length) {
                setStatus('Clipboard content is empty after splitting.');
                return;
            }

            const plain = getPlainText();
            const lines = plain.split('\n');
            const cursorOffset = getPlainProjectionOffsetForRange(savedEditorRange);
            if (cursorOffset < 0) {
                setStatus("Couldn't locate cursor in text flow.");
                return;
            }

            const lineIndex = plain.slice(0, Math.min(cursorOffset, plain.length)).split('\n').length - 1;
            segments.forEach((segment, index) => {
                const targetIndex = lineIndex + index;
                if (targetIndex >= lines.length) {
                    return;
                }
                lines[targetIndex] = position === 'start'
                    ? `${segment} ${lines[targetIndex]}`
                    : `${lines[targetIndex]} ${segment}`;
            });

            clearAllCursors(false);
            editor.innerHTML = textToSpectralHtml(lines.join('\n'));
            hydrateEditorControls(editor);
            setStatus(position === 'start'
                ? `Prepended ${segments.length} segment(s) at line starts.`
                : `Pasted ${segments.length} segment(s) line-wise.`);
            scheduleSend();
        } catch (error) {
            setStatus(`Error accessing clipboard: ${error.message}`);
        }
    }

    async function readClipboardHtmlOrImageOrTextAsHtml() {
        if (navigator.clipboard && navigator.clipboard.read) {
            const items = await navigator.clipboard.read();
            for (const item of items) {
                if (item.types.includes('text/html')) {
                    return (await item.getType('text/html')).text();
                }
            }
            for (const item of items) {
                const imageType = item.types.find(type => type.startsWith('image/'));
                if (imageType) {
                    const blob = await item.getType(imageType);
                    return `<img src="${escapeHtmlAttribute(await blobToDataUrl(blob))}" />`;
                }
            }
        }

        if (navigator.clipboard && navigator.clipboard.readText) {
            const text = await navigator.clipboard.readText();
            return text ? textToSpectralHtml(text) : '';
        }
        return '';
    }

    async function readClipboardTextLikeContent() {
        if (navigator.clipboard && navigator.clipboard.read) {
            const items = await navigator.clipboard.read();
            for (const item of items) {
                if (item.types.includes('text/html')) {
                    return (await item.getType('text/html')).text();
                }
            }
        }
        if (navigator.clipboard && navigator.clipboard.readText) {
            return navigator.clipboard.readText();
        }
        return '';
    }

    function splitClipboardIntoSegments(content) {
        return String(content || '')
            .split(/\r?\n|\r|<br\s*\/?>|<\/p>|<\/div>/i)
            .map(segment => segment.replace(/<[^>]+>/g, '').trim())
            .filter(segment => segment.length > 0);
    }

    function getPlainProjectionOffsetForRange(range) {
        const preRange = document.createRange();
        preRange.selectNodeContents(editor);
        try {
            preRange.setEnd(range.startContainer, range.startOffset);
        } catch (error) {
            return -1;
        }
        return cleanInvisibleCharsForOffset(extractTextWithLineBreaks(preRange.cloneContents())).length;
    }

    function cleanInvisibleCharsForOffset(text) {
        return String(text || '').replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
            .replace(/\r\n|\r/g, '\n')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n');
    }

    function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result || '');
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    }

    function escapeHtmlAttribute(value) {
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function keepCursorLines() {
        filterCursorLines(true);
    }

    function deleteCursorLines() {
        filterCursorLines(false);
    }

    function keepHighlightLines() {
        filterHighlightLines(true);
    }

    function deleteHighlightLines() {
        filterHighlightLines(false);
    }

    function indentSelectedLines(indent) {
        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : savedEditorRange;
        if (!range || !editor.contains(range.commonAncestorContainer)) {
            setStatus('No editor selection available for indentation.');
            return;
        }

        if (range.collapsed) {
            tabPressedNoSelection(indent, range);
            scheduleSend();
            return;
        }

        const originalText = extractTextWithLineBreaks(range.cloneContents());
        if (!originalText) {
            return;
        }

        const textNode = document.createTextNode(indentTextLines(originalText, indent));
        range.deleteContents();
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        setStatus(indent ? 'Indented selected lines.' : 'Unindented selected lines.');
        scheduleSend();
    }

    function tabPressedNoSelection(indent, range) {
        if (!indent) {
            const deleteRange = getRangeBeforeCursor(range, 4);
            const content = deleteRange.toString();
            if (content === '    ') {
                deleteRange.deleteContents();
                normalizeRangeContainer(deleteRange);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
                savedEditorRange = range.cloneRange();
            }
            return;
        }

        const spaces = document.createTextNode('    ');
        range.insertNode(spaces);
        range.setStartAfter(spaces);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
    }

    function indentTextLines(text, indent) {
        return String(text || '').split(/\r?\n/).map(line => {
            if (indent) {
                return `    ${line}`;
            }
            return unindentTextLine(line);
        }).join('\n');
    }

    function unindentTextLine(line) {
        if (line.startsWith('    ')) {
            return line.slice(4);
        }
        if (line.startsWith('   ')) {
            return line.slice(3);
        }
        if (line.startsWith('  ')) {
            return line.slice(2);
        }
        if (line.startsWith(' ') || line.startsWith('\t')) {
            return line.slice(1);
        }
        return line;
    }

    function transformSelectedText(mode) {
        const selection = window.getSelection();
        const range = getEditorSelectionRange();
        if (!range || !editor.contains(range.commonAncestorContainer)) {
            setStatus('No editor selection available for text transformation.');
            return;
        }

        const selectedText = extractTextWithLineBreaks(range.cloneContents());
        if (!selectedText) {
            setStatus('Selection is empty.');
            return;
        }

        const transformed = transformTextCase(selectedText, mode);
        const textNode = document.createTextNode(transformed);
        range.deleteContents();
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        setStatus(`Transformed selection: ${mode}.`);
        scheduleSend();
    }

    function wordCountSelection() {
        const range = getEditorSelectionRange();
        if (!range || !editor.contains(range.commonAncestorContainer)) {
            setStatus('No editor selection available for word count.');
            return 0;
        }

        const selectedText = range.toString().trim();
        if (!selectedText) {
            setStatus('No text selected.');
            return 0;
        }

        const count = selectedText.split(/\s+/).length;
        setStatus(`Word count: ${count}`);
        return count;
    }

    function showIncrementIntegersPopup() {
        showTextPopup(raw => {
            const parsed = parseIncrementIntegerRequest(raw);
            if (!parsed) {
                setStatus('Use: regex, delta. Example: item\\d+, 1');
                return;
            }
            incrementIntegers(parsed.pattern, parsed.delta);
        }, 'Increment integers in regex matches (regex, delta):', '-?\\d+, 1');
    }

    function parseIncrementIntegerRequest(raw) {
        const text = String(raw || '').trim();
        if (!text) {
            return null;
        }
        const comma = text.lastIndexOf(',');
        if (comma < 0) {
            return { pattern: text, delta: 1 };
        }
        const pattern = text.slice(0, comma).trim();
        const delta = Number.parseInt(text.slice(comma + 1).trim(), 10);
        if (!pattern || !Number.isFinite(delta)) {
            return null;
        }
        return { pattern, delta };
    }

    function incrint(pattern, delta = 1) {
        return incrementIntegers(pattern, delta);
    }

    function incrementIntegers(pattern, delta) {
        let regex;
        try {
            regex = new RegExp(pattern, 'g');
        } catch (error) {
            setStatus(`Invalid regex: ${error.message}`);
            return;
        }

        const selection = window.getSelection();
        const range = getCurrentEditorSelectionRange();
        if (range && !range.collapsed && editor.contains(range.commonAncestorContainer)) {
            incrementIntegersInRange(range, regex, delta);
            setStatus(`Incremented integers in selected matches by ${delta}.`);
        } else {
            incrementIntegersInRoot(editor, regex, delta);
            setStatus(`Incremented integers in editor matches by ${delta}.`);
        }
        scheduleSend();
    }

    function incrementIntegersInRoot(root, regex, delta) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                return isEditableTextNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            }
        });
        let node = walker.nextNode();
        while (node) {
            node.textContent = incrementIntegersInMatches(node.textContent, regex, delta);
            node = walker.nextNode();
        }
    }

    function incrementIntegersInRange(range, regex, delta) {
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                return isEditableTextNode(node) && range.intersectsNode(node)
                    ? NodeFilter.FILTER_ACCEPT
                    : NodeFilter.FILTER_REJECT;
            }
        });
        let node = walker.nextNode();
        while (node) {
            const length = node.textContent.length;
            const start = range.startContainer === node ? range.startOffset : 0;
            const end = range.endContainer === node ? range.endOffset : length;
            const before = node.textContent.slice(0, start);
            const middle = node.textContent.slice(start, end);
            const after = node.textContent.slice(end);
            node.textContent = before + incrementIntegersInMatches(middle, regex, delta) + after;
            node = walker.nextNode();
        }
    }

    function incrementIntegersInMatches(text, userPattern, delta = 1) {
        const source = String(text || '');
        const amount = Number.parseInt(delta, 10) || 0;
        const regex = userPattern instanceof RegExp
            ? new RegExp(userPattern.source, userPattern.flags.includes('g') ? userPattern.flags : `${userPattern.flags}g`)
            : new RegExp(String(userPattern || '-?\\d+'), 'g');

        return source.replace(regex, match => bumpIntegersInsideString(match, amount));
    }

    function bumpIntegersInsideString(text, delta) {
        return String(text || '').replace(/-?\d+/g, numberText => {
            const negative = numberText[0] === '-';
            const digits = negative ? numberText.slice(1) : numberText;
            const padded = digits.length > 1 && digits[0] === '0';
            const next = Number.parseInt(numberText, 10) + delta;
            const absolute = Math.abs(next).toString();

            if (padded && next >= 0) {
                return absolute.length >= digits.length ? absolute : absolute.padStart(digits.length, '0');
            }
            if (negative && next >= 0) {
                return absolute;
            }
            return next < 0 ? `-${absolute}` : absolute;
        });
    }

    function isEditableTextNode(node) {
        const parent = node && node.parentElement;
        return Boolean(parent) && !parent.closest('button, a, textarea, #textPopup, .recording-popup, .js-command-popup');
    }

    function insertOrConvertHtml() {
        const handled = convertSelectionTextToHtml();
        if (handled === true) {
            return;
        }
        if (handled === null) {
            setStatus('Selection is outside the editor.');
            return;
        }
        showHtmlInsertPrompt();
    }

    function insertMediaFileAtSavedRange() {
        saveEditorRange();
        ensureMediaFileInput();
        mediaFileInput.click();
    }

    function ensureMediaFileInput() {
        if (mediaFileInput) {
            return;
        }
        mediaFileInput = document.createElement('input');
        mediaFileInput.type = 'file';
        mediaFileInput.accept = 'image/*,audio/*,video/*';
        mediaFileInput.style.display = 'none';
        mediaFileInput.addEventListener('change', event => {
            const file = event.target.files && event.target.files[0];
            if (!file) {
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                const dataURL = reader.result || '';
                const isVideo = /^video\//i.test(file.type) || String(dataURL).startsWith('data:video/');
                const isAudio = /^audio\//i.test(file.type) || String(dataURL).startsWith('data:audio/');
                if (/^image\//i.test(file.type) || String(dataURL).startsWith('data:image/')) {
                    const image = document.createElement('img');
                    image.src = dataURL;
                    image.alt = file.name;
                    insertNodeAtSelection(image);
                    setStatus('Inserted image file: ' + file.name);
                    return;
                }

                if (!isVideo && !isAudio) {
                    setStatus(`Unsupported media file: ${file.name}`);
                    return;
                }

                const media = document.createElement(isVideo ? 'video' : 'audio');
                media.controls = true;
                media.setAttribute('data-spectral-media-name', file.name);
                if (isVideo) {
                    media.preload = 'metadata';
                    media.setAttribute('data-spectral-video-src', dataURL);
                    media.src = URL.createObjectURL(dataUrlToBlob(dataURL));
                    media.setAttribute('style', 'max-width: 100%; width: 360px; height: auto; display: inline-block; background: #000;');
                } else {
                    media.src = dataURL;
                    media.setAttribute('style', 'width: 120px; height: 28px; background: #aafba2;');
                }
                insertNodeAtSelection(media);
                setStatus(`Inserted media file: ${file.name}`);
            };
            reader.onerror = () => setStatus(`Could not read media file: ${file.name}`);
            reader.readAsDataURL(file);
            event.target.value = '';
        });
        document.body.appendChild(mediaFileInput);
    }

    async function insertSvg(indexOrFilename, indexedFilename) {
        saveEditorRange();
        const hasIndex = arguments.length > 1;
        const filename = hasIndex ? indexedFilename : indexOrFilename;
        if (hasIndex || filename !== undefined) {
            if (typeof filename !== 'string' || !filename.trim()) {
                throw new Error('insertSvg requires a non-empty SVG file path.');
            }

            const range = hasIndex ? rangeFromIndex(indexOrFilename) : getInsertionRange() || document.createRange();
            if (!range) {
                throw new Error('Invalid index for insertSvg: ' + indexOrFilename);
            }
            if (!editor.contains(range.commonAncestorContainer)) {
                range.selectNodeContents(editor);
                range.collapse(false);
            }
            const svg = parseSvgText(await readSvgFileFromHost(filename));
            if (!editor.contains(range.commonAncestorContainer)) {
                throw new Error('The SVG insertion position is no longer in the editor.');
            }
            insertNodeAtRange(svg, range);
            hydrateEditorControls(editor);
            scheduleSend();
            const message = 'Inserted inline SVG: ' + filename;
            setStatus(message);
            return message;
        }

        ensureSvgFileInput();
        svgFileInput.click();
        return 'Select an SVG file to insert.';
    }

    function insertSvgCode(index, svgText) {
        const targetRange = rangeFromIndex(index);
        if (!targetRange) {
            setStatus(`Invalid index for insertSvgCode: ${index}`);
            return null;
        }

        try {
            const svg = parseSvgText(svgText);
            insertNodeAtRange(svg, targetRange);
            hydrateEditorControls(editor);
            setStatus(`Inserted inline SVG at ${index}.`);
            scheduleSend();
            return svg;
        } catch (error) {
            setStatus(`Could not insert SVG code: ${error.message}`);
            return null;
        }
    }

    async function insertSvgFile(index, filename) {
        const targetIndex = String(index || '').trim();
        if (!rangeFromIndex(targetIndex)) {
            setStatus(`Invalid index for insertSvgFile: ${index}`);
            return null;
        }

        try {
            const svgText = await readSvgFileFromHost(filename);
            return insertSvgCode(targetIndex, svgText);
        } catch (error) {
            setStatus(`Could not insert SVG file: ${error.message}`);
            return null;
        }
    }

    function readSvgFileFromHost(filename) {
        const requestId = `svg_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        return new Promise((resolve, reject) => {
            const timeout = window.setTimeout(() => {
                pendingSvgFileReads.delete(requestId);
                reject(new Error('Timed out waiting for SVG file read.'));
            }, 15000);

            pendingSvgFileReads.set(requestId, { resolve, reject, timeout });
            vscode.postMessage({
                type: 'readSvgFile',
                requestId,
                filename: String(filename || '')
            });
        });
    }

    function handleSvgFileReadResult(message) {
        const pending = pendingSvgFileReads.get(message.requestId);
        if (!pending) {
            return;
        }
        pendingSvgFileReads.delete(message.requestId);
        window.clearTimeout(pending.timeout);
        if (message.ok) {
            pending.resolve(String(message.text || ''));
        } else {
            pending.reject(new Error(message.error || 'SVG file read failed.'));
        }
    }

    function readFileContent(filename) {
        const requestId = `file_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        return new Promise((resolve, reject) => {
            const timeout = window.setTimeout(() => {
                pendingFileContentReads.delete(requestId);
                reject(new Error('Timed out waiting for file read.'));
            }, 15000);

            pendingFileContentReads.set(requestId, { resolve, reject, timeout });
            vscode.postMessage({
                type: 'readFileContent',
                requestId,
                filename: String(filename || '')
            });
        });
    }

    function handleFileContentReadResult(message) {
        const pending = pendingFileContentReads.get(message.requestId);
        if (!pending) {
            return;
        }
        pendingFileContentReads.delete(message.requestId);
        window.clearTimeout(pending.timeout);
        if (message.ok) {
            pending.resolve(String(message.text || ''));
        } else {
            pending.reject(new Error(message.error || 'File read failed.'));
        }
    }

    function renderPlantUmlSvg(options = {}) {
        const requestId = `plantuml_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        return new Promise((resolve, reject) => {
            const timeout = window.setTimeout(() => {
                pendingPlantUmlRenders.delete(requestId);
                reject(new Error('Timed out waiting for PlantUML render.'));
            }, 45000);

            pendingPlantUmlRenders.set(requestId, { resolve, reject, timeout });
            vscode.postMessage({
                type: 'renderPlantUmlSvg',
                requestId,
                filename: options && options.filename ? String(options.filename) : '',
                source: options && options.source ? String(options.source) : ''
            });
        });
    }

    function handlePlantUmlSvgResult(message) {
        const pending = pendingPlantUmlRenders.get(message.requestId);
        if (!pending) {
            return;
        }
        pendingPlantUmlRenders.delete(message.requestId);
        window.clearTimeout(pending.timeout);
        if (message.ok) {
            pending.resolve(String(message.svg || ''));
        } else {
            pending.reject(new Error(message.error || 'PlantUML render failed.'));
        }
    }

    function ensureSvgFileInput() {
        if (svgFileInput) {
            return;
        }
        svgFileInput = document.createElement('input');
        svgFileInput.type = 'file';
        svgFileInput.accept = '.svg,image/svg+xml';
        svgFileInput.style.display = 'none';
        svgFileInput.addEventListener('change', event => {
            const file = event.target.files && event.target.files[0];
            if (!file) {
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const svg = parseSvgText(reader.result || '');
                    insertNodeAtSelection(svg);
                    hydrateEditorControls(editor);
                    setStatus(`Inserted inline SVG: ${file.name}`);
                    scheduleSend();
                } catch (error) {
                    setStatus(`Could not insert SVG: ${error.message}`);
                }
            };
            reader.onerror = () => setStatus(`Could not read SVG file: ${file.name}`);
            reader.readAsText(file);
            event.target.value = '';
        });
        document.body.appendChild(svgFileInput);
    }

    function insertNodeAtRange(node, range) {
        if (!node || !range) {
            return null;
        }
        range.deleteContents();
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        return node;
    }

    function parseSvgText(svgText) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(String(svgText || ''), 'image/svg+xml');
        const parseError = doc.querySelector('parsererror');
        if (parseError) {
            throw new Error(parseError.textContent.trim() || 'Invalid SVG file.');
        }

        const svg = doc.documentElement;
        if (!svg || svg.localName.toLowerCase() !== 'svg') {
            throw new Error('Selected file does not contain an SVG root element.');
        }

        return sanitizeImportedSvg(document.importNode(svg, true));
    }

    function sanitizeImportedSvg(svg) {
        if (!svg) {
            return null;
        }
        svg.querySelectorAll('script').forEach(node => node.remove());
        [svg, ...svg.querySelectorAll('*')].forEach(element => {
            Array.from(element.attributes).forEach(attribute => {
                const name = attribute.name;
                const value = attribute.value || '';
                if (/^on/i.test(name) || (/href$/i.test(name) && /^\s*javascript:/i.test(value))) {
                    element.removeAttribute(name);
                }
            });
        });
        if (!svg.getAttribute('xmlns')) {
            svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        }
        svg.setAttribute('data-spectral-inline-svg', '1');
        svg.style.maxWidth = svg.style.maxWidth || '100%';
        svg.style.height = svg.style.height || 'auto';
        return svg;
    }

    function moveSvg(index) {
        const svg = getSvgAtOrNearestCaret();
        if (!svg) {
            setStatus('No SVG found near the current caret.');
            return null;
        }

        const targetRange = rangeFromIndex(index);
        if (!targetRange) {
            setStatus(`Invalid index for moveSvg: ${index}`);
            return null;
        }
        if (svg.contains(targetRange.startContainer)) {
            setStatus('Cannot move an SVG to a position inside itself.');
            return null;
        }

        const marker = document.createComment('spectral-move-svg-target');
        targetRange.insertNode(marker);
        marker.parentNode.insertBefore(svg, marker);
        marker.remove();

        const after = document.createRange();
        after.setStartAfter(svg);
        after.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(after);
        savedEditorRange = after.cloneRange();
        hydrateEditorControls(editor);
        setStatus(`Moved SVG to ${index}.`);
        scheduleSend();
        return svg;
    }

      function buildEditorSvgMarkup() {
        const svgs = Array.from(editor.querySelectorAll('svg')).filter(svg => !svg.parentElement.closest('svg'));
        if (!svgs.length) return { markup: '', count: 0 };

        const parseLen = (v) => {
          if (v == null) return null;
          const n = parseFloat(String(v));
          return Number.isFinite(n) ? n : null;
        };

        const cloneAndTrimSvg = (svg) => {
          const clone = svg.cloneNode(true);
          clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
          const isRenderable = (el) => {
            if (!(el instanceof SVGGraphicsElement)) return false;
            const tag = (el.tagName || '').toLowerCase();
            if (tag === 'svg' || tag === 'defs' || tag === 'clippath' || tag === 'mask' || tag === 'marker' || tag === 'pattern') return false;
            return true;
          };

          // Compute bounds from rendered client rects, then map back to SVG user units.
          // This is more robust for nested transforms/groups (e.g., Graphviz output).
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          let found = false;
          const elements = svg.querySelectorAll('*');
          const screenCTM = svg.getScreenCTM();
          const inv = screenCTM ? screenCTM.inverse() : null;
          const toSvgPoint = (cx, cy) => {
            const p = svg.createSVGPoint();
            p.x = cx;
            p.y = cy;
            return p.matrixTransform(inv);
          };

          if (inv) {
            elements.forEach(el => {
              if (!isRenderable(el)) return;

              const r = el.getBoundingClientRect();
              if (!r || (!r.width && !r.height)) return;

              const p1 = toSvgPoint(r.left, r.top);
              const p2 = toSvgPoint(r.right, r.top);
              const p3 = toSvgPoint(r.left, r.bottom);
              const p4 = toSvgPoint(r.right, r.bottom);
              const xs = [p1.x, p2.x, p3.x, p4.x];
              const ys = [p1.y, p2.y, p3.y, p4.y];

              found = true;
              minX = Math.min(minX, ...xs);
              minY = Math.min(minY, ...ys);
              maxX = Math.max(maxX, ...xs);
              maxY = Math.max(maxY, ...ys);
            });
          }

          let w = null;
          let h = null;
          if (found && isFinite(minX) && isFinite(minY) && isFinite(maxX) && isFinite(maxY) && maxX > minX && maxY > minY) {
            const pad = 2;
            const x = minX - pad;
            const y = minY - pad;
            w = (maxX - minX) + pad * 2;
            h = (maxY - minY) + pad * 2;
            clone.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
            clone.setAttribute('width', String(Math.ceil(w)));
            clone.setAttribute('height', String(Math.ceil(h)));
          } else {
            w = parseLen(clone.getAttribute('width'));
            h = parseLen(clone.getAttribute('height'));
            if ((w == null || h == null) && clone.hasAttribute('viewBox')) {
              const vb = clone.getAttribute('viewBox').trim().split(/\s+|,/).map(Number);
              if (vb.length === 4) {
                w = w ?? vb[2];
                h = h ?? vb[3];
              }
            }
          }

          return { clone, width: w, height: h, found };
        };

        let markup = '';
        if (svgs.length === 1) {
          const { clone } = cloneAndTrimSvg(svgs[0]);
          markup = clone.outerHTML;
        } else {
          const combined = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          combined.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

          let yOffset = 0;
          let maxW = 0;
          const gap = 0;

          svgs.forEach(svg => {
            const { clone, width, height } = cloneAndTrimSvg(svg);
            const w = Number.isFinite(width) ? width : parseLen(svg.getAttribute('width')) || 0;
            const h = Number.isFinite(height) ? height : parseLen(svg.getAttribute('height')) || 0;

            clone.setAttribute('x', '0');
            clone.setAttribute('y', String(yOffset));
            if (w) clone.setAttribute('width', String(Math.ceil(w)));
            if (h) clone.setAttribute('height', String(Math.ceil(h)));

            combined.appendChild(clone);
            maxW = Math.max(maxW, w || 0);
            yOffset += (h || 0) + gap;
          });

          combined.setAttribute('width', String(Math.ceil(maxW)));
          combined.setAttribute('height', String(Math.ceil(Math.max(0, yOffset - gap))));
          combined.setAttribute('viewBox', `0 0 ${Math.ceil(maxW)} ${Math.ceil(Math.max(0, yOffset - gap))}`);
          markup = combined.outerHTML;
        }

        markup = markup
          .replace(/\u00A0/g, ' ')
          .replace(/&nbsp;/g, ' ');

        return { markup, count: svgs.length };
      }

    function svgNumber(value) {
      const n = parseFloat(String(value));
      return Number.isFinite(n) ? n : null;
    }

    function svgFormatNumber(value) {
      if (!Number.isFinite(value)) return '0';
      return String(Math.round(value * 1000) / 1000);
    }

    function svgMatrixToAttribute(matrix) {
      return `matrix(${[
        matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f
      ].map(svgFormatNumber).join(' ')})`;
    }

    function ensureSvgViewBox(svg) {
      if (svg.hasAttribute('viewBox')) return;

      const width = svgNumber(svg.getAttribute('width'));
      const height = svgNumber(svg.getAttribute('height'));
      if (width != null && height != null && width > 0 && height > 0) {
        svg.setAttribute('viewBox', `0 0 ${svgFormatNumber(width)} ${svgFormatNumber(height)}`);
        return;
      }

      try {
        const bbox = svg.getBBox();
        if (bbox && bbox.width > 0 && bbox.height > 0) {
          svg.setAttribute('viewBox', `${svgFormatNumber(bbox.x)} ${svgFormatNumber(bbox.y)} ${svgFormatNumber(bbox.width)} ${svgFormatNumber(bbox.height)}`);
        }
      } catch (_) {
        // Some SVGs have no measurable graphics yet; later commands will report the failure.
      }
    }

    function ensureSvgTransformRoot(svg) {
      let group = Array.from(svg.children).find(child =>
        child.namespaceURI === 'http://www.w3.org/2000/svg' &&
        child.tagName.toLowerCase() === 'g' &&
        child.getAttribute('data-spectral-svg-transform-root') === 'true'
      );
      if (group) return group;

      group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      group.setAttribute('data-spectral-svg-transform-root', 'true');

      const retainedRootTags = new Set(['defs', 'style', 'title', 'desc', 'metadata']);
      const movable = Array.from(svg.childNodes).filter(node => {
        if (node.nodeType !== Node.ELEMENT_NODE) return node.textContent && node.textContent.trim();
        return !retainedRootTags.has(node.tagName.toLowerCase());
      });

      movable.forEach(node => group.appendChild(node));
      svg.appendChild(group);
      return group;
    }

    function svgCurrentMatrix(svg, group) {
      const base = svg.createSVGMatrix();
      const consolidated = group.transform && group.transform.baseVal
        ? group.transform.baseVal.consolidate()
        : null;
      return consolidated ? consolidated.matrix : base;
    }

    function svgTransformedBounds(svg, bbox, matrix) {
      const corners = [
        [bbox.x, bbox.y],
        [bbox.x + bbox.width, bbox.y],
        [bbox.x, bbox.y + bbox.height],
        [bbox.x + bbox.width, bbox.y + bbox.height]
      ].map(([x, y]) => {
        const point = svg.createSVGPoint();
        point.x = x;
        point.y = y;
        return point.matrixTransform(matrix);
      });

      const xs = corners.map(point => point.x);
      const ys = corners.map(point => point.y);
      return {
        minX: Math.min(...xs),
        minY: Math.min(...ys),
        maxX: Math.max(...xs),
        maxY: Math.max(...ys)
      };
    }

    function setSvgBoundsToFit(svg, bounds) {
      const pad = 2;
      const x = bounds.minX - pad;
      const y = bounds.minY - pad;
      const width = (bounds.maxX - bounds.minX) + pad * 2;
      const height = (bounds.maxY - bounds.minY) + pad * 2;
      if (!(width > 0 && height > 0)) return;

      svg.setAttribute('viewBox', `${svgFormatNumber(x)} ${svgFormatNumber(y)} ${svgFormatNumber(width)} ${svgFormatNumber(height)}`);
      svg.setAttribute('width', String(Math.ceil(width)));
      svg.setAttribute('height', String(Math.ceil(height)));
    }

    function transformInlineSvgs(transformFactory, statusVerb) {
      const svgs = Array.from(document.querySelectorAll('#editor svg'))
        .filter(svg => !(svg.parentElement && svg.parentElement.closest('svg')));
      if (!svgs.length) {
        setStatus(`No inline SVG found to ${statusVerb}.`);
        return 0;
      }

      let transformed = 0;
      svgs.forEach(svg => {
        try {
          const bounds = svg.getBBox();
          if (!(bounds.width > 0 && bounds.height > 0)) return;
          if (!transformed) saveSnapshot();
          ensureSvgViewBox(svg);
          const group = ensureSvgTransformRoot(svg);
          const bbox = group.getBBox();
          if (!bbox || bbox.width <= 0 || bbox.height <= 0) return;

          const currentMatrix = svgCurrentMatrix(svg, group);
          const currentBounds = svgTransformedBounds(svg, bbox, currentMatrix);
          const cx = (currentBounds.minX + currentBounds.maxX) / 2;
          const cy = (currentBounds.minY + currentBounds.maxY) / 2;
          const additionalMatrix = transformFactory(svg, cx, cy);
          const newMatrix = additionalMatrix.multiply(currentMatrix);
          const newBounds = svgTransformedBounds(svg, bbox, newMatrix);

          group.setAttribute('transform', svgMatrixToAttribute(newMatrix));
          setSvgBoundsToFit(svg, newBounds);
          transformed++;
        } catch (err) {
          console.warn('SVG transform failed:', err, svg);
        }
      });

      if (transformed) scheduleSend();
      setStatus(transformed
        ? `${transformed} SVG(s) ${statusVerb}.`
        : `No measurable inline SVG graphics found to ${statusVerb}.`);
      return transformed;
    }

    function svgrotate(angleDegrees) {
      const angle = Number(angleDegrees);
      if (!Number.isFinite(angle)) {
        setStatus('svgrotate(angle): angle must be a number of degrees.');
        return 0;
      }

      return transformInlineSvgs((svg, cx, cy) =>
        svg.createSVGMatrix()
          .translate(cx, cy)
          .rotate(-angle)
          .translate(-cx, -cy),
        `rotated counterclockwise by ${angle} degree(s)`
      );
    }

    function svgscale(factor) {
      const scale = Number(factor);
      if (!(Number.isFinite(scale) && scale > 0)) {
        setStatus('svgscale(factor): factor must be a positive number.');
        return 0;
      }

      return transformInlineSvgs((svg, cx, cy) =>
        svg.createSVGMatrix()
          .translate(cx, cy)
          .scale(scale)
          .translate(-cx, -cy),
        `scaled by ${scale}`
      );
    }

    function getSvgAtOrNearestCaret() {
        const range = getEditorSelectionRange();
        if (!range) {
            return null;
        }

        const container = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentNode;
        const containingSvg = container && container.closest ? container.closest('svg') : null;
        if (containingSvg && editor.contains(containingSvg)) {
            return containingSvg;
        }

        const svgs = Array.from(editor.querySelectorAll('svg'));
        if (!svgs.length) {
            return null;
        }

        const caretOffset = plainOffsetForRangeStart(range);
        let best = svgs[0];
        let bestDistance = Number.POSITIVE_INFINITY;
        svgs.forEach(svg => {
            const offset = plainOffsetBeforeNode(svg);
            const distance = offset < 0 ? Number.POSITIVE_INFINITY : Math.abs(offset - caretOffset);
            if (distance < bestDistance) {
                best = svg;
                bestDistance = distance;
            }
        });
        return best;
    }

    function plainOffsetBeforeNode(targetNode) {
        if (!targetNode || !editor.contains(targetNode)) {
            return -1;
        }
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.setEndBefore(targetNode);
        return extractTextWithLineBreaks(range.cloneContents()).replace(/\r\n|\r/g, '\n').length;
    }

    function replaceImagesInSelectionWithButtons() {
        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : savedEditorRange;
        if (!range || range.collapsed || !editor.contains(range.commonAncestorContainer)) {
            setStatus('No selected editor range with images.');
            return;
        }

        const images = Array.from(editor.querySelectorAll('img')).filter(img => {
            try {
                return range.intersectsNode(img);
            } catch {
                return false;
            }
        });
        if (!images.length) {
            setStatus('No images found in selection.');
            return;
        }

        let replaced = 0;
        images.reverse().forEach(img => {
            img.replaceWith(makeImageButtonFromImg(img));
            replaced += 1;
        });
        hydrateEditorControls(editor);
        setStatus(`Replaced ${replaced} image${replaced === 1 ? '' : 's'} with reveal button${replaced === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function showImageScalingPopup() {
        showTextPopup(value => {
            const scale = Number.parseFloat(String(value || '').trim());
            if (!Number.isFinite(scale) || scale <= 0) {
                setStatus('Image scale must be a positive number.');
                return;
            }
            applyImageScaling(scale);
        }, 'Scale images (%):', '50');
    }

    function applyImageScaling(scale) {
        const images = selectedImages();
        if (images.length) {
            images.forEach(img => scaleImageElement(img, scale));
            setStatus(`Scaled ${images.length} selected image${images.length === 1 ? '' : 's'} to ${scale}%.`);
            scheduleSend();
            return;
        }

        const nearest = nearestImageToSavedRange();
        if (!nearest) {
            setStatus('No selected or nearby image found.');
            return;
        }
        scaleImageElement(nearest, scale);
        setStatus(`Scaled nearest image to ${scale}%.`);
        scheduleSend();
    }

    function selectedImages() {
        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : savedEditorRange;
        if (!range || !editor.contains(range.commonAncestorContainer)) {
            return [];
        }
        return Array.from(editor.querySelectorAll('img')).filter(img => {
            try {
                return range.intersectsNode(img);
            } catch {
                return false;
            }
        });
    }

    function nearestImageToSavedRange() {
        return SpectralImageAnnotation.nearest(savedEditorRange);
    }

    function editNearestImageAnnotation() {
        return SpectralImageAnnotation.open(nearestImageToSavedRange(), setStatus);
    }

    function scaleImageElement(img, scale) {
        const currentWidth = Number.parseFloat(img.getAttribute('width')) || img.naturalWidth || img.getBoundingClientRect().width;
        if (currentWidth > 0) {
            img.setAttribute('width', String(Math.max(1, Math.round(currentWidth * (scale / 100)))));
        } else {
            img.style.maxWidth = `${scale}%`;
        }
        img.removeAttribute('height');
        img.style.height = 'auto';
        syncImageMapFor(img);
    }

    function makeImageButtonFromImg(imgEl) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'image-button-reveal';
        button.title = 'Show original image';
        button.textContent = imageButtonLabel(imgEl);
        button.setAttribute('data-imghtml', base64EncodeUtf8(imgEl.outerHTML));
        button.setAttribute('onclick', 'showImageFromButton(this)');
        button.addEventListener('click', () => showImageFromButton(button));
        return button;
    }

    function imageButtonLabel(imgEl) {
        const width = imgEl.getAttribute('width') || imgEl.naturalWidth || '';
        const height = imgEl.getAttribute('height') || imgEl.naturalHeight || '';
        return width && height ? `image ${width}x${height}` : 'image';
    }

    function showImageFromButton(button) {
        ensureImageViewer();
        imageViewerBody.innerHTML = base64DecodeUtf8(button.getAttribute('data-imghtml') || '');
        imageViewerPopup.style.display = 'block';
    }

    function ensureImageViewer() {
        if (imageViewerPopup) {
            return;
        }
        imageViewerPopup = document.createElement('div');
        imageViewerPopup.className = 'image-viewer-popup';
        const header = document.createElement('div');
        header.className = 'image-viewer-header';
        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.textContent = 'Close';
        closeButton.addEventListener('click', () => {
            imageViewerPopup.style.display = 'none';
        });
        header.appendChild(closeButton);
        imageViewerBody = document.createElement('div');
        imageViewerBody.className = 'image-viewer-body';
        imageViewerPopup.appendChild(header);
        imageViewerPopup.appendChild(imageViewerBody);
        document.body.appendChild(imageViewerPopup);
    }

    function showHelpPopup() {
        ensureHelpPopup();
        helpPopup.style.display = 'block';
    }

    function commandHelpSections() {
        return [
            {
                title: 'Remote content control',
                commands: [
                    ['insertHtml("end", "report.html")', 'Insert a UTF-8 HTML file; paths are relative to the source document.'],
                    ['insertHtmlString("1.0", "<p id=\"summary\">Hello</p>")', 'Insert HTML directly with a stable ID for later updates.'],
                    ['insertTextFromFile("end", "notes.txt", 3)', 'Insert literal UTF-8 text; optional background is a swatch 1–7, CSS color or RGB array.'],
                    ['getHtmlElement("summary") / listHtmlElements()', 'Read an element as outer HTML or list editor element descriptors.'],
                    ['setHtmlElement("summary", "Updated HTML") / removeHtmlElement("summary")', 'Replace inner content or remove an editor element, with snapshot undo.'],
                    ['getHtml() / getText() / getIndexedText() / getDocumentInfo()', 'Query portable HTML, source projection, index projection and document identity.'],
                    ['saveDocument() / Spectral.save()', 'Save source and companion; resolve after host writes finish. TCP save() means this too; interactive save() remains a snapshot.']
                ]
            },
            {
                title: 'Core',
                commands: [
                    ['cmdhelp()', 'Show this command reference.'],
                    ['commands(\"diff\", { includeBuiltIns: false })', 'List matching editor/plugin commands. Options: maxDepth, format: names/tagged/entries.'],
                    ['resetCommandBaseline()', 'Mark the current commands as the baseline for subsequent discovery.'],
                    ['snippetToGetGithubDiffContent()', 'Return the browser-console snippet for copying GitHub diff HTML.'],
                    ['quickfixGitHubDiff()', 'Snapshot and rebuild pasted GitHub diff rows as readable colored lines.'],
                    ['fixGitHubDiffLayout()', 'Repair the layout of a pasted diff-content-parent table without flattening it.'],
                    ['geminitolatex()', 'Copy Gemini content as LaTeX while preserving dollar-delimited math.'],
                    ['importFiles() / exportHtmlCopy()', 'Insert chosen files at the saved selection, or export a separate HTML copy.'],
                    ['svgrotate(90) / svgscale(2)', 'Rotate counterclockwise or scale all inline diagrams. Undo restores the snapshot.'],
                    ['svg2clipboard() / savesvg()', 'Copy SVG markup or choose a file for export. Multiple diagrams are stacked.'],
                    ['svgtext("label") / delete_svg_text()', 'Click an inline SVG to place or remove a text label.'],
                    ['edit_svg_text()', 'Edit selected SVG text, or Alt-click any inline SVG label to edit it.'],
                    ['delgraphics() / delgraphics_included()', 'Pick two corners to delete overlapping or fully enclosed SVG graphics. Escape cancels.'],
                    ['F8 / F9', 'Collect clicked tokens on the clipboard / annotate the nearest image. Escape cancels picking.'],
                    ['wordbridge(" -.")', 'Customize double-click token connectors. Choose a preset under Options to reset.'],
                    ['diffhl("sline", 1, 2)', 'Compare highlighter groups by line, word or character. Prefix the mode with s to sort.'],
                    ['darken() / darken(false)', 'Enable or disable the dark view.'],
                    ['tolatex()', 'Copy the editor as LaTeX.'],
                    ['slideTemplate(3, { replace: false })', 'Append three linked slide headings. The default replaces the editor.'],
                    ['instrjava(1000)', 'Snapshot the document and replace it with instrumented plain Java source.'],
                    ['link("target-id")', 'Link selected text or pick two corners on one image.'],
                    ['hideCmd()', 'Hide the bottom JS command bar.'],
                    ['scrollToTop()', 'Scroll the editor view to the top of the content.'],
                    ['placeCursorAtEnd()', 'Move the insertion caret to the end of the editor.'],
                    ['scrollToBottom()', 'Scroll the editor view to the bottom of the content.'],
                    ['Spectral.commandNames()', 'List plugin commands registered with Spectral.registerCommand().'],
                    ['yy, yy(10)', 'Yank/copy the current line or next N lines. Older form 10y also works.'],
                    ['dd, dd(10)', 'Delete and yank the current line or next N lines. Older form 10d also works.'],
                    ['py', 'Paste clipboard content at the start of the next line.'],
                    ['yp, yp(10)', 'Yank current line or next N lines, then paste them after the current line.'],
                    ['clear()', 'Clear temporary highlights.'],
                    ['reflow(60)', 'Rewrap selected text near the requested column.'],
                    ['copySelectionOuterHtmlToClipboard()', 'Copy the current editor selection as literal UTF-8 HTML source. F6 runs the same command.'],
                    ['normalizeEditorDom()', 'Lightly clean editor DOM after span-heavy edits without full HTML reparse.'],
                    ['deleteEmptyLines()', 'Delete whitespace-only editor lines. Alias: delete_empty_lines().']
                ]
            },
            {
                title: 'Notes',
                commands: [
                    ['createNote("3.7", "note text")', 'Create a note button at a line.character, line.end, or end index.'],
                    ['searchnotes("text", { showResults: true })', 'Search across embedded notes; click a result to jump to its note. Strings are case-insensitive by default.'],
                    ['searchnotes(/error|fail/i)', 'Search notes with a RegExp. Options: regex, caseSensitive, showResults, colid, color.'],
                    ['diffnotes()', 'Click two note buttons and compare their contents. F7 starts the same mode.'],
                    ['diffnotes({ granularity: "word" })', 'Compare notes by word; use "line", "word", or "char".'],
                    ['setDiffContext(2, 2)', 'Show changed lines plus context in line note diffs.'],
                    ['clearDiffContext()', 'Clear line-diff context.']
                ]
            },
            {
                title: 'Brace Blocks',
                commands: [
                    ['block_color(3, ["TODO"])', 'Color top-level brace blocks whose text matches every regex.'],
                    ['block_color("sel", ["TODO", "-done"])', 'Select matching brace blocks; prefix string regexes with - to negate them.'],
                    ['nested_block_color(1, 2, ["if", "return"])', 'Color matching brace blocks at nesting level 1.'],
                    ['nested_block_color(2, "#ccffdd", ["case"], 10, 80)', 'Only scan lines 10 through 80 for level-2 brace blocks.']
                ]
            },
            {
                title: 'Text',
                commands: [
                    ['insertTextAtIndex("3.7", "text")', 'Insert text at an explicit index.'],
                    ['inserText("end", "text")', 'Short alias for insertTextAtIndex().'],
                    ['getIndex()', 'Show the current caret index and copy it to the clipboard.'],
                    ['getEditorSelectionText()', 'Return selected editor text, or null when there is no saved/live selection.'],
                    ['getEditorSelectionHtml()', 'Return selected editor HTML, or null when there is no saved/live selection.'],
                    ['showTextPopup(getEditorSelectionText())', 'Show text in a searchable read-only popup with a Close button.'],
                    ['readFileContent("file.txt")', 'Read a file through the extension host and return its text.'],
                    ['processTextInput("Title", "Prompt", callback)', 'Show a multiline text input dialog and invoke callback(text).'],
                    ['processMultipleStringInputs("Title", ["a", "b"], callback)', 'Show named text fields and invoke callback(a, b).'],
                    ['hl("TODO", 2)', 'Highlight regex matches with search-bar color id 1..7.'],
                    ['sub("foo", "bar", "i", 3, 8)', 'Regex substitution, optionally constrained to inclusive line numbers. Use "s" for case-sensitive.'],
                    ['fsub(2, "foo", "bar", "s", 3, 8)', 'Substitute only inside spans highlighted with color id 2.'],
                    ['uc, lc, tc', 'Uppercase, lowercase, or titlecase selected text.'],
                    ['camel, snake, kebab', 'Convert selected text case.'],
                    ['mdrender()', 'Render Markdown in the editor.'],
                    ['incrint("-?\\\\d+", 1)', 'Increment integers inside regex matches.']
                ]
            },
            {
                title: 'Input Dialogs',
                commands: [
                    ['processTextInput("Insert Text", "Text", text => Spectral.inserText("end", text))', 'Show a multiline text area and pass its text to the callback.'],
                    ['processStringInput("Go To", "Index", index => selectRangeByIndex(index, index))', 'Show a single-line text input and pass the entered value to the callback.'],
                    ['processMultipleStringInputs("Create Note", ["index", "text", "label"], (index, text, label) => Spectral.createNote(index, text, label))', 'Show several named inputs and pass values positionally to the callback.'],
                    ['await processTextInput("Text", "Text", text => console.log(text))', 'The dialog helpers also return a Promise resolving to entered values, or null on Cancel.']
                ]
            },
            {
                title: 'SVG And Graphics',
                commands: [
                    ['insertSvg()', 'Open an SVG file and insert it inline at the current editor caret.'],
                    ['insertSvg("diagram.svg")', 'Read an SVG file and insert it inline at the current editor caret.'],
                    ['insertSvg("2.3", "diagram.svg")', 'Read an SVG file and insert it inline at a line.character index.'],
                    ['insertSvgCode("2.3", svgText)', 'Insert inline SVG markup at an explicit index.'],
                    ['insertSvgFile("2.3", "diagram.svg")', 'Read an SVG file through the extension host and insert it at an explicit index.'],
                    ['moveSvg("2.3")', 'Move the SVG containing or nearest the caret to line 2, character offset 3.'],
                    ['plantuml("diagram.puml")', 'Plugin command: render a PlantUML file, selection, or prompted text to inline SVG.']
                ]
            }
        ];
    }

    function renderCommandHelpHtml() {
        return commandHelpSections().map(section => {
            const rows = section.commands.map(([command, description]) =>
                `<tr><td><code>${escapeHtml(command)}</code></td><td>${escapeHtml(description)}</td></tr>`).join('');
            return `<h3>${escapeHtml(section.title)}</h3><table>${rows}</table>`;
        }).join('');
    }

    function cmdhelp() {
        ensureHelpPopup();
        helpPopup.querySelector('.help-popup-body').innerHTML = renderCommandHelpHtml();
        helpPopup.style.display = 'block';
        ensurePopupTextSearchControls(helpPopup, helpPopup.querySelector('.help-popup-body'), helpPopup.querySelector('.help-popup-body'));
    }

    function ensureHelpPopup() {
        if (helpPopup) {
            return;
        }
        helpPopup = document.createElement('div');
        helpPopup.className = 'help-popup';
        const header = document.createElement('div');
        header.className = 'help-popup-header';
        const title = document.createElement('strong');
        title.textContent = 'Spectral Web Commands';
        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.textContent = 'Close';
        closeButton.addEventListener('click', () => {
            stopPopupSpeech('helpPopupBody');
            helpPopup.style.display = 'none';
        });
        header.appendChild(title);
        header.appendChild(closeButton);

        const body = document.createElement('div');
        body.id = 'helpPopupBody';
        body.className = 'help-popup-body';
        body.innerHTML = `<pre>${escapeHtml([
            'Ctrl+S            Save source and companion HTML layer',
            'Ctrl+i            Insert HTML / convert selected literal HTML',
            'Ctrl+m            Insert note',
            'Ctrl+q            Open JS command popup',
            'F6                Copy selected editor HTML source',
            'F7                Diff two note buttons',
            'Ctrl+l            Record audio into the editor',
            'Ctrl+b            Toggle all toolbars',
            'Render MD         Convert editor Markdown into rich HTML',
            'Copy MD           Copy selection/editor as Markdown',
            '+ SVG             Insert an inline SVG file at the caret',
            'JS Cmd            Run JavaScript command in webview',
            'getIndex()        Show and copy current caret index',
            'cmdhelp           Show command reference',
            'Incr Int          Increment integers inside regex matches',
            'Ctrl+1..7         Send selection to regex search box',
            'Ctrl+Alt+1        Add explanation around selection',
            'Ctrl+Alt+/        Multi-regex highlight popup',
            'Ctrl+Alt+S        Save local snapshot',
            'Ctrl+Alt+z/y      Undo/redo local snapshot',
            'Ctrl+Alt+c        Clear temporary highlights',
            'Ctrl+Alt+b        Move to the nearest enclosing opening brace',
            'Ctrl+Alt+m        Match brackets and quotes',
            'Ctrl+Alt+l        Record webcam video into the editor',
            'Ctrl+Alt+n        Toggle transient line numbers',
            'Ctrl+Alt+P        Iconize selected images',
            'Ctrl+Alt+q        Attach embedded file',
            'Ctrl+Alt+r        Speak selected text',
            'Stop Speech       Cancel speech output',
            'Ctrl+Alt+v/V      Paste segments at line starts/ends',
            'Ctrl+Alt+k/d      Keep/delete cursor lines',
            'Ctrl+Alt+K/D      Keep/delete highlighted lines',
            'Yank/DD Lines     Copy or copy-delete current line',
            'Tab / Shift+Tab   Indent / unindent',
            'Enter             Smart return indentation'
        ].join('\n'))}</pre>`;

        helpPopup.appendChild(header);
        helpPopup.appendChild(body);
        document.body.appendChild(helpPopup);
        ensurePopupTextSearchControls(helpPopup, body, body);
    }

    function showHtmlInsertPrompt() {
        showTextPopup(html => {
            insertHtmlAtSavedRange(html);
        }, 'Insert HTML at cursor:', '');
    }

    function insertHtmlAtSavedRange(html) {
        const range = getInsertionRange();
        if (!range) {
            setStatus('No saved cursor position to insert HTML.');
            return;
        }
        const fragment = createFragmentFromHtml(html, range);
        const lastNode = fragment.lastChild;
        range.deleteContents();
        range.insertNode(fragment);
        if (lastNode) {
            range.setStartAfter(lastNode);
            range.collapse(true);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            savedEditorRange = range.cloneRange();
        }
        hydrateEditorControls(editor);
        setStatus('HTML inserted at cursor.');
        scheduleSend();
    }

    function convertSelectionTextToHtml() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) {
            return false;
        }
        const range = selection.getRangeAt(0);
        if (!editor.contains(range.commonAncestorContainer)) {
            return null;
        }
        if (selection.isCollapsed) {
            return false;
        }

        const literal = range.toString();
        if (!literal) {
            return false;
        }

        const fragment = createFragmentFromHtml(literal, range);
        const lastNode = fragment.lastChild;
        range.deleteContents();
        range.insertNode(fragment);

        const after = document.createRange();
        if (lastNode) {
            after.setStartAfter(lastNode);
        } else {
            after.setStart(range.startContainer, range.startOffset);
        }
        after.collapse(true);
        selection.removeAllRanges();
        selection.addRange(after);
        savedEditorRange = after.cloneRange();
        hydrateEditorControls(editor);
        setStatus('Inserted selection as HTML.');
        scheduleSend();
        return true;
    }

    function createFragmentFromHtml(html, rangeForContext) {
        if (rangeForContext && typeof rangeForContext.createContextualFragment === 'function') {
            return rangeForContext.createContextualFragment(String(html || ''));
        }
        const template = document.createElement('template');
        template.innerHTML = String(html || '');
        return template.content;
    }

    function renderMarkdown() {
        const markdown = getPlainTextForIndexing();
        saveSnapshot();
        clearAllCursors(false);
        editor.innerHTML = markdownToHtml(markdown);
        hydrateEditorControls(editor);
        hydrateEmbeddedVideoSources(editor);
        setStatus('Rendered Markdown to HTML.');
        scheduleSend();
    }

    async function copyMarkdownToClipboard() {
        const markdown = exportSelectionOrEditorToMarkdown();
        if (!markdown) {
            setStatus('No editor content to export as Markdown.');
            return;
        }

        try {
            await navigator.clipboard.writeText(markdown);
            setStatus(`Copied Markdown (${markdown.length} chars).`);
        } catch (error) {
            setStatus(`Markdown copy failed: ${error.message}`);
        }
    }

    function exportEditorToLatex() {
        const root = editor.cloneNode(true);
        cleanExportRoot(root);
        return spectralLatex(root);
    }

    async function tolatex() {
        await navigator.clipboard.writeText(exportEditorToLatex());
    }

    function exportGeminiToLatex() {
        const root = editor.cloneNode(true);
        cleanExportRoot(root);
        return spectralLatex(root, { gemini: true });
    }

    async function geminitolatex() {
        const tex = exportGeminiToLatex();
        await navigator.clipboard.writeText(tex);
        setStatus(`Gemini LaTeX copied to clipboard (${tex.length} chars).`);
        return tex;
    }

    function exportEditorToMarkdown() {
        const root = editor.cloneNode(true);
        cleanExportRoot(root);
        return normalizeMarkdown(childrenToMarkdown(root, { inPre: false }));
    }

    function exportSelectionOrEditorToMarkdown() {
        const root = getMarkdownExportRoot();
        cleanExportRoot(root);
        return normalizeMarkdown(childrenToMarkdown(root, { inPre: false }));
    }

    function getMarkdownExportRoot() {
        const selection = window.getSelection();
        const container = document.createElement('div');
        if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
            const range = selection.getRangeAt(0);
            if (editor.contains(range.commonAncestorContainer)) {
                container.appendChild(range.cloneContents());
                return container;
            }
        }
        container.appendChild(editor.cloneNode(true));
        return container;
    }

    function cleanExportRoot(root) {
        root.querySelectorAll('.cursor, .cursor-marker, .line-number').forEach(node => node.remove());
    }

    function childrenToMarkdown(node, context) {
        return Array.from(node.childNodes || []).map(child => nodeToMarkdown(child, context)).join('');
    }

    function nodeToMarkdown(node, context) {
        if (node.nodeType === Node.TEXT_NODE) {
            return context.inPre ? node.textContent || '' : escapeMarkdownText(node.textContent || '');
        }
        if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
            return '';
        }
        if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
            return childrenToMarkdown(node, context);
        }

        if (node.matches('.cursor, .cursor-marker, .line-number')) {
            return '';
        }

        const tag = node.tagName.toUpperCase();
        if (tag === 'MATH') {
            const tex = node.querySelector('annotation[encoding="application/x-tex" i]')?.textContent;
            if (tex) return node.getAttribute('display') === 'block' || node.closest('.katex-display, mjx-container[display="true"]')
                ? block('$$\n' + tex + '\n$$') : '$' + tex + '$';
        }
        if (tag === 'SCRIPT' || tag === 'STYLE') {
            return '';
        }
        if (node.matches('.note-button')) {
            const message = base64DecodeUtf8(node.getAttribute('data-message') || '');
            return message ? `[note: ${escapeMarkdownText(message)}]` : '[note]';
        }
        if (node.matches('.image-button-reveal')) {
            const imageHtml = base64DecodeUtf8(node.getAttribute('data-imghtml') || '');
            const template = document.createElement('template');
            template.innerHTML = imageHtml;
            const image = template.content.querySelector('img');
            return image ? nodeToMarkdown(image, context) : escapeMarkdownText(node.textContent || '');
        }

        if (/^H[1-6]$/.test(tag)) {
            return block(`${'#'.repeat(Number(tag[1]))} ${childrenToMarkdown(node, context).trim()}`);
        }
        if (tag === 'BR') {
            return '\n';
        }
        if (tag === 'HR') {
            return block('---');
        }
        if (tag === 'P' || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') {
            return block(childrenToMarkdown(node, context).trim());
        }
        if (tag === 'PRE') {
            return fencedCode(node.textContent || '');
        }
        if (tag === 'CODE') {
            return context.inPre ? node.textContent || '' : wrapInlineCode(node.textContent || '');
        }
        if (tag === 'STRONG' || tag === 'B') {
            return `**${childrenToMarkdown(node, context).trim()}**`;
        }
        if (tag === 'EM' || tag === 'I') {
            return `*${childrenToMarkdown(node, context).trim()}*`;
        }
        if (tag === 'DEL' || tag === 'S') {
            return `~~${childrenToMarkdown(node, context).trim()}~~`;
        }
        if (tag === 'U') {
            return `<u>${childrenToMarkdown(node, context).trim()}</u>`;
        }
        if (tag === 'A') {
            const label = childrenToMarkdown(node, context).trim() || escapeMarkdownText(node.textContent || '');
            const href = node.getAttribute('href') || (node.dataset.selectId ? `#${node.dataset.selectId}` : '');
            return href ? `[${label}](${href})` : label;
        }
        if (tag === 'IMG') {
            const alt = escapeMarkdownText(node.getAttribute('alt') || '');
            const src = node.getAttribute('src') || '';
            return src ? `![${alt}](${src})` : alt;
        }
        if (tag === 'UL' || tag === 'OL') {
            return listToMarkdown(node, tag === 'OL');
        }
        if (tag === 'LI') {
            return `- ${childrenToMarkdown(node, context).trim()}`;
        }
        if (tag === 'BLOCKQUOTE') {
            const text = childrenToMarkdown(node, context).trim();
            return block(text.split('\n').map(line => `> ${line}`).join('\n'));
        }
        if (tag === 'TABLE') {
            return tableToMarkdown(node);
        }

        return childrenToMarkdown(node, context);
    }

    function listToMarkdown(listEl, ordered, depth = 0) {
      const indent = '  '.repeat(depth);
      const items = Array.from(listEl.querySelectorAll(':scope > li'));
      let out = '';
      items.forEach((li, idx) => {
        const bullet = ordered ? `${idx + 1}. ` : '- ';
        let inline = '';
        const nestedLists = [];
        li.childNodes.forEach(child => {
          if (child.nodeType === Node.ELEMENT_NODE) {
            const tag = child.tagName.toLowerCase();
            if (tag === 'ul' || tag === 'ol') {
              nestedLists.push(child);
              return;
            }
          }
          inline += nodeToMarkdown(child, { depth });
        });
        const line = (inline || '').trim();
        out += indent + bullet + line + '\n';
        nestedLists.forEach(nested => {
          out += listToMarkdown(nested, nested.tagName.toLowerCase() === 'ol', depth + 1);
        });
      });
      return out + (depth === 0 ? '\n' : '');
    }

    function tableToMarkdown(table) {
        const rows = Array.from(table.rows).map(row =>
            Array.from(row.children).filter(cell => ['TD', 'TH'].includes(cell.tagName.toUpperCase()))
                .map(cell => tableCellMarkdown(cell))
        ).filter(row => row.length);
        if (!rows.length) {
            return '';
        }
        const width = Math.max(...rows.map(row => row.length));
        rows.forEach(row => { while (row.length < width) row.push(''); });
        const header = rows[0];
        const separator = header.map(() => '---');
        const body = rows.slice(1);
        return block([header, separator].concat(body).map(row => `| ${row.join(' | ')} |`).join('\n'));
    }

    function tableCellMarkdown(cell) {
        return childrenToMarkdown(cell, { inPre: false }).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();
    }

    function fencedCode(code) {
        const text = String(code || '').replace(/\r\n|\r/g, '\n');
        const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) || []).map(run => run.length + 1)));
        return `${fence}\n${text}\n${fence}\n\n`;
    }

    function block(text) {
        const value = String(text || '').trim();
        return value ? `${value}\n\n` : '';
    }

    function normalizeMarkdown(markdown) {
        return String(markdown || '')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function escapeMarkdownText(text) {
        return String(text || '').replace(/([\\`*_{}\[\]()#+\-.!|>])/g, '\\$1');
    }

    function wrapInlineCode(text) {
        const value = String(text || '');
        const longestRun = (value.match(/`+/g) || ['']).reduce((longest, run) => Math.max(longest, run.length), 0);
        const fence = '`'.repeat(longestRun + 1);
        const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : '';
        return fence + pad + value + pad + fence;
    }

    const markdownToHtml = spectralMarkdownToHtml;

    function speakSelection() {
        speakText(getSelectedTextInsideEditor());
    }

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

    function createPopupReadAloudButton(targetId) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = targetId + '-read-aloud';
        button.textContent = 'Read aloud';
        button.title = 'Read the popup text aloud; click again to stop';
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => togglePopupSpeech(targetId));
        return button;
    }

    function insertAudioRecording() {
        if (pendingAudioRecording) return;
        saveEditorRange();
        const range = getInsertionRange() || document.createRange();
        if (!editor.contains(range.commonAncestorContainer)) range.selectNodeContents(editor);
        // Preserve selected source text and the insertion point across the native dialogs.
        range.collapse(false);
        const requestId = crypto.randomUUID();
        pendingAudioRecording = { requestId, range };
        document.getElementById('insert-audio-recording').disabled = true;
        setStatus('Use the Spectral recording dialog to stop and insert or cancel.');
        vscode.postMessage({ type: 'recordAudio', requestId });
    }

    function finishAudioRecording(message) {
        if (!pendingAudioRecording || pendingAudioRecording.requestId !== message.requestId) return;
        const { range } = pendingAudioRecording;
        pendingAudioRecording = null;
        document.getElementById('insert-audio-recording').disabled = false;
        if (message.error) return setStatus('Recording failed: ' + message.error);
        if (!message.dataUrl) return setStatus('Recording cancelled.');

        const audio = document.createElement('audio');
        audio.controls = true;
        audio.preload = 'metadata';
        audio.src = message.dataUrl;
        audio.setAttribute('style', 'width: 220px; height: 28px; vertical-align: middle;');
        saveSnapshot();
        editor.focus();
        insertNodeAtRange(audio, range);
        sendChangeNow();
        setStatus('Audio recording inserted. Press Ctrl+S to save.');
    }

    function startRecording() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
            setStatus('Audio recording is not available in this webview.');
            return;
        }
        navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
            audioChunks = [];
            mediaRecorder = new MediaRecorder(stream);
            mediaRecorder.ondataavailable = event => {
                if (event.data && event.data.size > 0) {
                    audioChunks.push(event.data);
                }
            };
            mediaRecorder.onstop = () => {
                stream.getTracks().forEach(track => track.stop());
                const audioBlob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
                if (audioBlob.size === 0) {
                    hideRecordingPopup();
                    setStatus('Audio recording produced no data.');
                    return;
                }
                const reader = new FileReader();
                reader.onloadend = () => {
                    const audio = document.createElement('audio');
                    audio.controls = true;
                    audio.src = reader.result;
                    audio.setAttribute('style', 'width: 120px; height: 28px; background: #aafba2;');
                    insertNodeAtSelection(audio);
                    audioChunks = [];
                    hideRecordingPopup();
                    setStatus(`Audio recording inserted (${Math.round(audioBlob.size / 1024)} KB).`);
                };
                reader.readAsDataURL(audioBlob);
            };
            mediaRecorder.start();
            showRecordingPopup('Recording audio.', stopRecording);
            setStatus('Audio recording started.');
        }).catch(error => {
            setStatus(explainMediaAccessError(error, 'Microphone'));
        });
    }

    function stopRecording() {
        if (mediaRecorder && mediaRecorder.state !== 'inactive') {
            mediaRecorder.stop();
        } else {
            hideRecordingPopup();
        }
    }

    function getSupportedVideoMimeType(preferredMimeType = '') {
        if (preferredMimeType) {
            return preferredMimeType;
        }
        const types = [
            'video/webm;codecs=vp8,opus',
            'video/webm;codecs=vp9,opus',
            'video/webm;codecs=opus',
            'video/webm',
            'video/mp4'
        ];
        if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) {
            return '';
        }
        return types.find(type => MediaRecorder.isTypeSupported(type)) || '';
    }

    function getDataUrlSafeVideoMimeType(mimeType) {
        const containerType = String(mimeType || 'video/webm').split(';')[0].trim();
        return containerType || 'video/webm';
    }

    function startVideoRecording(options = {}) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
            setStatus('Camera recording is not available in this webview.');
            return;
        }
        const constraints = options.constraints || {
            video: true,
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            }
        };

        navigator.mediaDevices.getUserMedia(constraints).then(stream => {
            videoStream = stream;
            videoChunks = [];
            videoRecordingStartedAt = Date.now();
            const audioTrackCount = stream.getAudioTracks().length;
            const videoTrackCount = stream.getVideoTracks().length;
            const selectedMimeType = options.mimeType || getSupportedVideoMimeType();
            const mimeType = selectedMimeType && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(selectedMimeType) ? selectedMimeType : '';
            videoMediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);

            videoMediaRecorder.ondataavailable = event => {
                if (event.data && event.data.size > 0) {
                    videoChunks.push(event.data);
                    setRecordingStatus(`Recording video. Last chunk ${Math.round(event.data.size / 1024)} KB.`);
                }
            };
            videoMediaRecorder.onerror = event => {
                setStatus(`Video recorder error: ${(event.error && event.error.message) || event.type || event}`);
            };
            videoMediaRecorder.onstop = () => finishVideoRecording(mimeType, audioTrackCount);

            videoMediaRecorder.start(1000);
            showRecordingPopup(`Recording video (${videoTrackCount} video, ${audioTrackCount} audio).`, stopVideoRecording);
            setStatus(`Video recording started. Recorder MIME: '${videoMediaRecorder.mimeType || 'browser default'}'.`);
        }).catch(error => {
            stopVideoStreamTracks();
            setStatus(explainMediaAccessError(error, 'Camera/microphone'));
        });
    }

    function explainMediaAccessError(error, label) {
        const message = error && error.message ? error.message : String(error || 'unknown error');
        if (/permission|notallowed|denied|policy/i.test(message)) {
            return `${label} access denied or blocked by VS Code webview permissions policy. Use JS Cmd: insertMediaFileAtSavedRange() to embed a recorded media file instead.`;
        }
        return `${label} access unavailable: ${message}`;
    }

    function finishVideoRecording(mimeType, audioTrackCount) {
        const recordedType = videoMediaRecorder ? videoMediaRecorder.mimeType || mimeType || 'video/webm' : mimeType || 'video/webm';
        const videoBlob = new Blob(videoChunks, { type: recordedType });
        const persistedVideoBlob = new Blob(videoChunks, { type: getDataUrlSafeVideoMimeType(recordedType) });
        const elapsedSeconds = Math.max(0, Math.round((Date.now() - videoRecordingStartedAt) / 1000));

        if (videoBlob.size === 0) {
            videoChunks = [];
            stopVideoStreamTracks();
            hideRecordingPopup();
            setStatus(`Video recording produced no data after ${elapsedSeconds}s.`);
            return;
        }

        const reader = new FileReader();
        reader.onloadend = () => {
            const dataURL = normalizeVideoDataUrl(reader.result);
            const video = document.createElement('video');
            video.controls = true;
            video.preload = 'metadata';
            video.src = URL.createObjectURL(videoBlob);
            video.setAttribute('data-spectral-video-src', dataURL);
            video.setAttribute('data-spectral-video-type', recordedType);
            video.setAttribute('data-spectral-audio-tracks', String(audioTrackCount));
            video.setAttribute('style', 'max-width: 100%; width: 360px; height: auto; display: inline-block; background: #000;');
            insertNodeAtSelection(video);
            video.load();
            videoChunks = [];
            stopVideoStreamTracks();
            hideRecordingPopup();
            setStatus(`Video recording inserted (${Math.round(videoBlob.size / 1024)} KB, ${elapsedSeconds}s).`);
        };
        reader.readAsDataURL(persistedVideoBlob);
    }

    function stopVideoStreamTracks() {
        if (videoStream) {
            videoStream.getTracks().forEach(track => track.stop());
            videoStream = null;
        }
    }

    function stopVideoRecording() {
        if (videoMediaRecorder && videoMediaRecorder.state !== 'inactive') {
            try {
                videoMediaRecorder.requestData();
            } catch (error) {
                setStatus(`Could not request final video chunk: ${error.message}`);
            }
            videoMediaRecorder.stop();
        } else {
            stopVideoStreamTracks();
            hideRecordingPopup();
        }
    }

    function showRecordingPopup(message, stopCallback) {
        ensureRecordingPopup();
        setRecordingStatus(message);
        recordingStopButton.onclick = stopCallback;
        recordingPopup.style.display = 'block';
    }

    function setRecordingStatus(message) {
        ensureRecordingPopup();
        recordingStatus.textContent = message;
    }

    function hideRecordingPopup() {
        ensureRecordingPopup();
        recordingPopup.style.display = 'none';
    }

    function ensureRecordingPopup() {
        if (recordingPopup) {
            return;
        }
        recordingPopup = document.createElement('div');
        recordingPopup.className = 'recording-popup';
        recordingStatus = document.createElement('span');
        recordingStopButton = document.createElement('button');
        recordingStopButton.type = 'button';
        recordingStopButton.textContent = 'Stop';
        recordingPopup.appendChild(recordingStatus);
        recordingPopup.appendChild(recordingStopButton);
        document.body.appendChild(recordingPopup);
    }

    function sendSelectionToSearchBox(key) {
        const input = document.getElementById(`searchBox${key}`);
        if (!input) {
            return;
        }
        const selection = window.getSelection();
        if (selection && selection.rangeCount && !selection.isCollapsed) {
            input.value = selection.toString();
        } else if (resultsByColor.has(String(key))) {
            const { source, matches } = resultsByColor.get(String(key));
            prepareSearchResults(source, key, matches);
            showSearchResults(matches);
            return;
        }
        input.focus();
        setStatus(`Search box ${key} focused${input.value ? ' with selected text' : ''}.`);
    }

    function showReflowPopup() {
        showTextPopup(value => {
            const maxColumn = Number.parseInt(value, 10);
            if (!Number.isFinite(maxColumn) || maxColumn < 1) {
                setStatus('Reflow column must be a positive integer.');
                return;
            }
            reflowSelection(maxColumn);
        }, 'Reflow selected text to column:', '72');
    }

    function reflow(maxColumn) {
        const column = Number.parseInt(maxColumn, 10);
        if (!Number.isFinite(column) || column < 1) {
            showReflowPopup();
            return;
        }
        reflowSelection(column);
    }

    function reflowSelection(maxColumn) {
        const selection = window.getSelection();
        const range = getCurrentEditorSelectionRange();
        if (!range || !editor.contains(range.commonAncestorContainer)) {
            setStatus('No editor selection available for reflow.');
            return;
        }

        const selectedText = extractTextWithLineBreaks(range.cloneContents());
        if (!selectedText.trim()) {
            setStatus('Selection is empty.');
            return;
        }

        const textNode = document.createTextNode(reflowText(selectedText, maxColumn));
        range.deleteContents();
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        setStatus(`Reflowed selected text to ${maxColumn} columns.`);
        scheduleSend();
    }

    function reflowText(text, maxColumn) {
        const column = Number(maxColumn);
        if (!Number.isFinite(column) || column < 1) {
            return String(text || '');
        }

        const normalized = String(text || '').replace(/\s*\r?\n\s*/g, ' ');
        let output = '';
        let col = 0;

        for (let index = 0; index < normalized.length; index += 1) {
            const ch = normalized[index];
            if (ch === ' ' || ch === '\t') {
                if (col > column) {
                    output += '\n';
                    col = 0;
                } else {
                    output += ch;
                    col += 1;
                }
            } else {
                output += ch;
                col += 1;
            }
        }

        return output;
    }

    function insertAbbrevAroundSelection() {
        const selection = window.getSelection();
        if (!selection.rangeCount || selection.isCollapsed || !editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
            setStatus('Select something first to add an explanation.');
            return;
        }

        savedEditorRangeForAbbrev = selection.getRangeAt(0).cloneRange();
        showTextPopup(explanation => {
            if (!explanation || !savedEditorRangeForAbbrev) {
                return;
            }

            const range = savedEditorRangeForAbbrev;
            if (!editor.contains(range.commonAncestorContainer)) {
                setStatus('Saved selection is no longer available for explanation.');
                return;
            }

            const abbrev = document.createElement('abbrev');
            abbrev.setAttribute('title', explanation);
            abbrev.appendChild(range.extractContents());
            range.insertNode(abbrev);

            range.setStartAfter(abbrev);
            range.collapse(true);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            savedEditorRange = range.cloneRange();
            savedEditorRangeForAbbrev = null;
            setStatus('Explanation inserted.');
            scheduleSend();
        }, 'Enter explanation:', '');
    }

    function toggleLineNumbers() {
        if (lineNumbersShown) {
            removeLineNumbers(editor);
            lineNumbersShown = false;
            setStatus('Line numbers hidden.');
            scheduleSend();
            return;
        }

        removeLineNumbers(editor);
        const lines = editor.innerHTML.split(/<br\s*\/?>/i);
        const padWidth = String(lines.length).length;
        editor.innerHTML = lines.map((line, index) => {
            const label = String(index + 1).padStart(padWidth, '0');
            return `<span class="line-number" contenteditable="false">${label} </span>${line}`;
        }).join('<br>');
        hydrateEditorControls(editor);
        lineNumbersShown = true;
        setStatus('Line numbers shown.');
        scheduleSend();
    }

    function removeLineNumbers(root) {
        root.querySelectorAll('.line-number').forEach(span => span.remove());
    }

    function reverseLines() {
        if (lineNumbersShown) {
            removeLineNumbers(editor);
            lineNumbersShown = false;
        }

        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
        if (range && !range.collapsed && editor.contains(range.commonAncestorContainer)) {
            markRangeForLineOperation(range);
        }

        const result = reverseHtmlLines(editor.innerHTML);
        editor.innerHTML = result.html;
        hydrateEditorControls(editor);
        setStatus(result.selectedOnly
            ? `Reversed ${result.reversedLineCount} selected line${result.reversedLineCount === 1 ? '' : 's'}.`
            : `Reversed ${result.reversedLineCount} line${result.reversedLineCount === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    async function yankLinesFromCaret(count = 1) {
        const range = rangeForLineBlockFromCaret(count);
        if (!range) {
            setStatus('No single caret line to yank.');
            return;
        }
        if (await copyRangeToClipboard(range)) {
            setStatus(`Yanked ${count} line${count === 1 ? '' : 's'}.`);
        }
    }

    async function deleteYankLinesFromCaret(count = 1) {
        const range = rangeForLineBlockFromCaret(count);
        if (!range) {
            setStatus('No single caret line to delete.');
            return;
        }
        if (!await copyRangeToClipboard(range)) {
            return;
        }
        range.deleteContents();
        savedEditorRange = null;
        hydrateEditorControls(editor);
        setStatus(`Deleted and yanked ${count} line${count === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    async function yankPasteCurrentLine(count = 1) {
        const lineCount = Math.max(1, Number.parseInt(count, 10) || 1);
        await yankLinesFromCaret(lineCount);
        await pasteClipboardAfterCurrentLine();
        setStatus(`Yanked and pasted ${lineCount} line${lineCount === 1 ? '' : 's'} after current line.`);
    }

    async function pasteClipboardAfterCurrentLine() {
        const selection = window.getSelection();
        const sourceRange = selection && selection.rangeCount ? selection.getRangeAt(0) : savedEditorRange;
        if (!sourceRange || !editor.contains(sourceRange.commonAncestorContainer)) {
            setStatus('No caret line for py.');
            return;
        }

        try {
            const html = await readClipboardHtmlOrImageOrTextAsHtml();
            if (!html) {
                setStatus('Clipboard is empty.');
                return;
            }

            const plain = getPlainTextForIndexing();
            const caretOffset = plainOffsetForRangeStart(sourceRange);
            const lineEnd = plain.indexOf('\n', Math.max(0, caretOffset));
            const insertOffset = lineEnd < 0 ? plain.length : lineEnd + 1;
            const position = getTextPositionForPlainOffset(insertOffset);
            if (!position) {
                setStatus('Could not locate next line for py.');
                return;
            }

            const range = document.createRange();
            range.setStart(position.node, position.offset);
            range.collapse(true);
            const fragment = createFragmentFromHtml(html, range);
            const lastNode = fragment.lastChild;
            range.insertNode(fragment);
            if (lastNode) {
                range.setStartAfter(lastNode);
                range.collapse(true);
                const nextSelection = window.getSelection();
                nextSelection.removeAllRanges();
                nextSelection.addRange(range);
                savedEditorRange = range.cloneRange();
            }
            hydrateEditorControls(editor);
            setStatus('Pasted clipboard at next line.');
            scheduleSend();
        } catch (error) {
            setStatus(`py failed: ${error.message}`);
        }
    }

    function rangeForLineBlockFromCaret(count) {
        const selection = window.getSelection();
        const sourceRange = getEditorSelectionRange();
        if (!sourceRange || !sourceRange.collapsed || !editor.contains(sourceRange.commonAncestorContainer)) {
            return null;
        }
        if (document.getElementById('wrapToggle').checked && typeof selection.modify === 'function') {
            const saved = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
            try {
                selection.removeAllRanges();
                selection.addRange(sourceRange.cloneRange());
                selection.modify('move', 'backward', 'lineboundary');
                for (let i = 0; i < count; i++) {
                    selection.modify('extend', 'forward', 'lineboundary');
                    if (!editor.contains(selection.focusNode)) break;
                    const end = selection.getRangeAt(0).cloneRange();
                    // At a hard break, include the separator as in the explicit-line workflow.
                    const ending = getPlainTextForIndexing()[plainOffsetForRangeStart(end) + extractTextWithLineBreaks(end.cloneContents()).length];
                    if (i + 1 < count || ending === '\n') selection.modify('extend', 'forward', 'character');
                }
                const visual = selection.rangeCount && selection.getRangeAt(0).cloneRange();
                if (visual && !visual.collapsed && editor.contains(visual.commonAncestorContainer)) {
                    if (visual.endContainer.nodeType === Node.TEXT_NODE && visual.endOffset === visual.endContainer.length) {
                        extendRangeEndToTrailingLineControls(visual, visual.endContainer, editor);
                    }
                    return visual;
                }
            } finally {
                selection.removeAllRanges();
                if (saved) selection.addRange(saved);
            }
        }
        const block = computeLineBlockRange(getPlainTextForIndexing(), plainOffsetForRangeStart(sourceRange), count);
        const start = getTextPositionForPlainOffset(block.start);
        const end = getTextPositionForPlainOffset(block.end);
        if (!start || !end) {
            return null;
        }
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        if (end.node.nodeType === Node.TEXT_NODE && end.offset === end.node.textContent.length) {
            extendRangeEndToTrailingLineControls(range, end.node, editor);
        }
        return range;
    }

    function getNextNodeAfterSubtree(node, root) {
        let current = node;
        while (current && current !== root) {
            if (current.nextSibling) return current.nextSibling;
            current = current.parentNode;
        }
        return null;
    }

    function isTrailingLineControlCandidate(node) {
        if (!node) return false;
        if (node.nodeType === Node.TEXT_NODE) {
            return node.nodeValue.trim() === '';
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        if (node.tagName === 'BR') {
            return false;
        }
        if (node.matches && node.matches('.note-button')) {
            return true;
        }
        return node.textContent.trim() === '';
    }

    function extendRangeEndToTrailingLineControls(range, anchorNode, root) {
        let endNode = anchorNode;
        let next = getNextNodeAfterSubtree(anchorNode, root);

        while (next && isTrailingLineControlCandidate(next)) {
            endNode = next;
            next = getNextNodeAfterSubtree(next, root);
        }

        if (endNode && endNode !== anchorNode) {
            range.setEndAfter(endNode);
        }
    }

    function plainOffsetForRangeStart(range) {
        const before = document.createRange();
        before.selectNodeContents(editor);
        before.setEnd(range.startContainer, range.startOffset);
        return extractTextWithLineBreaks(before.cloneContents()).replace(/\r\n|\r/g, '\n').length;
    }

    async function copyRangeToClipboard(range) {
        const container = document.createElement('div');
        container.appendChild(range.cloneContents());
        container.querySelectorAll('.cursor, .cursor-marker, .line-number').forEach(node => node.remove());
        container.querySelectorAll('.note-button').forEach(button => {
            if (button.dataset.message) {
                button.setAttribute('data-message', button.dataset.message);
            }
        });
        container.querySelectorAll('a[onclick]').forEach(anchor => {
            const onclick = anchor.getAttribute('onclick') || '';
            const match = onclick.match(/selectText\(['"]([^'"]+)['"]\)/);
            if (match) {
                anchor.setAttribute('data-select-id', match[1]);
            }
            anchor.removeAttribute('onclick');
        });

        const html = postProcessForEmail(container.innerHTML);
        const plainText = cleanInvisibleChars(extractTextWithLineBreaks(container));
        try {
            if (window.ClipboardItem && navigator.clipboard.write) {
                await navigator.clipboard.write([
                    new ClipboardItem({
                        'text/plain': new Blob([plainText], { type: 'text/plain' }),
                        'text/html': new Blob([html], { type: 'text/html' })
                    })
                ]);
            } else {
                await navigator.clipboard.writeText(plainText);
            }
            return true;
        } catch (error) {
            setStatus(`Clipboard copy failed: ${error.message}`);
            return false;
        }
    }

    function markRangeForLineOperation(range) {
        const startMarker = document.createElement('span');
        const endMarker = document.createElement('span');
        startMarker.id = 'selection-start';
        endMarker.id = 'selection-end';

        const endRange = range.cloneRange();
        endRange.collapse(false);
        endRange.insertNode(endMarker);

        const startRange = range.cloneRange();
        startRange.collapse(true);
        startRange.insertNode(startMarker);
    }

    function reverseHtmlLines(html) {
        const lines = String(html || '').split(/<br\s*\/?>|\n/i);
        const startPattern = markerByIdPattern('selection-start');
        const endPattern = markerByIdPattern('selection-end');
        let startIndex = -1;
        let endIndex = -1;

        const cleanedLines = lines.map((line, index) => {
            startPattern.lastIndex = 0;
            endPattern.lastIndex = 0;
            if (startPattern.test(line)) {
                startIndex = index;
            }
            if (endPattern.test(line)) {
                endIndex = index;
            }
            return line
                .replace(markerByIdPattern('selection-start'), '')
                .replace(markerByIdPattern('selection-end'), '');
        });

        if (startIndex < 0 || endIndex < 0) {
            return {
                html: cleanedLines.reverse().join('<br>'),
                reversedLineCount: cleanedLines.length,
                selectedOnly: false
            };
        }

        if (startIndex > endIndex) {
            [startIndex, endIndex] = [endIndex, startIndex];
        }

        const before = cleanedLines.slice(0, startIndex);
        const selected = cleanedLines.slice(startIndex, endIndex + 1).reverse();
        const after = cleanedLines.slice(endIndex + 1);
        return {
            html: before.concat(selected, after).join('<br>'),
            reversedLineCount: selected.length,
            selectedOnly: true
        };
    }

    function markerByIdPattern(id) {
        const escaped = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`<span\\b[^>]*id=["']${escaped}["'][^>]*><\\/span>`, 'gi');
    }

    function showInsertAtIndexPopup() {
        showTextPopup(raw => {
            const parsed = parseIndexTextInput(raw);
            if (!parsed) {
                setStatus('Use first line for index, following lines for inserted text.');
                return;
            }
            insertTextAtIndex(parsed.index, parsed.text);
        }, 'Insert at index: first line is line.character, rest is text', '1.0\n');
    }

    function showCursorAtIndexPopup() {
        showTextPopup(raw => {
            const index = String(raw || '').trim();
            if (!index) {
                setStatus('No index supplied.');
                return;
            }
            addCursorAtIndex(index);
        }, 'Add cursor at index:', '1.0');
    }

    function showSelectByIndexPopup() {
        showTextPopup(raw => {
            const lines = String(raw || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
            if (lines.length < 2) {
                setStatus('Use two lines: start index, end index.');
                return;
            }
            selectRangeByIndex(lines[0], lines[1]);
        }, 'Select by indexes: first line start, second line end', '1.0\n1.end');
    }

    function parseIndexTextInput(raw) {
        const lines = String(raw || '').split(/\r?\n/);
        const index = (lines.shift() || '').trim();
        if (!index) {
            return null;
        }
        return { index, text: lines.join('\n') };
    }

    // Remote-content operations return strings/plain objects, never DOM nodes.
    function getHtml() {
        return getEditorHtmlForSave();
    }

    function getText() {
        return getPlainText();
    }

    function getIndexedText() {
        return getPlainTextForIndexing();
    }

    function getDocumentInfo() {
        return {
            sourceUri: initialState.sourceUri || null,
            sourceFileName: initialState.sourceFileName,
            companionFileName: initialState.richLayerFileName,
            textCharacters: getText().length,
            indexedTextCharacters: getIndexedText().length,
            htmlCharacters: getHtml().length,
            elementCount: editor.querySelectorAll('*').length,
            currentIndex: currentCaretIndex()
        };
    }

    function contentElement(nodeId) {
        const id = String(nodeId ?? '');
        if (!id) throw new Error('An editor element ID is required.');
        if (id === editor.id) return editor;
        const matches = Array.from(editor.querySelectorAll('[id]')).filter(element => element.id === id);
        if (matches.length !== 1) throw new Error(matches.length
            ? `More than one editor element has ID: ${id}` : `Editor element not found: ${id}`);
        return matches[0];
    }

    function getHtmlElement(nodeId) {
        const holder = document.createElement('div');
        holder.appendChild(contentElement(nodeId).cloneNode(true));
        cleanExportRoot(holder);
        materializeEmbeddedVideoSources(holder);
        return holder.innerHTML;
    }

    function listHtmlElements(selector = '[id]', limit = 200) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw new Error('Limit must be an integer from 1 to 10000.');
        return Array.from(editor.querySelectorAll(String(selector))).slice(0, limit).map(element => ({
            id: element.id || null, tagName: element.localName,
            textPreview: (element.textContent || '').slice(0, 160), childCount: element.children.length
        }));
    }

    function contentRange(index) {
        const value = String(index ?? '').trim();
        if (value === 'end') {
            const range = document.createRange();
            range.selectNodeContents(editor);
            range.collapse(false);
            return range;
        }
        const range = rangeFromIndex(value);
        if (!range) throw new Error(`Invalid index: ${index}`);
        return range;
    }

    function contentHtmlFragment(html) {
        let holder;
        if (/<(?:!doctype|html|body)\b/i.test(String(html))) {
            const doc = new DOMParser().parseFromString(String(html), 'text/html');
            holder = doc.getElementById('editor') || doc.body;
            inlineImportedPresentation(doc, holder);
        } else {
            holder = document.createElement('div');
            holder.innerHTML = String(html);
        }
        // Match file import: content is imported without application scripts.
        hydrateEditorControls(holder);
        holder.querySelectorAll('script,style,link,meta,base,iframe,object,embed,form,template,foreignObject').forEach(node => node.remove());
        for (const element of holder.querySelectorAll('*')) {
            for (const attribute of Array.from(element.attributes)) {
                if (/^on/i.test(attribute.name) || /^(?:javascript|vbscript):/i.test(attribute.value.replace(/\s/g, '')))
                    element.removeAttribute(attribute.name);
            }
        }
        cleanExportRoot(holder);
        const fragment = document.createDocumentFragment();
        while (holder.firstChild) fragment.appendChild(holder.firstChild);
        return fragment;
    }

    function finishContentEdit() {
        clearAllCursors(false);
        hydrateEditorControls(editor);
        hydrateEmbeddedVideoSources(editor);
        scheduleSend();
    }

    function insertContentFragment(index, fragment) {
        const range = contentRange(index);
        const result = { index: String(index), insertedNodes: fragment.childNodes.length,
            ids: Array.from(fragment.querySelectorAll('[id]'), element => element.id) };
        const last = fragment.lastChild;
        if (!last) return result;
        saveSnapshot();
        range.insertNode(fragment);
        range.setStartAfter(last);
        range.collapse(true);
        savedEditorRange = range.cloneRange();
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        finishContentEdit();
        return result;
    }

    function insertHtmlString(index, html) {
        return insertContentFragment(index, contentHtmlFragment(html));
    }

    async function insertHtml(index, filename) {
        contentRange(index); // Fail before requesting a file for an invalid index.
        const html = await readFileContent(filename);
        return insertHtmlString(index, html);
    }

    function textHighlight(value) {
        if (value === undefined || value === null || value === '') return null;
        const id = /^[1-7]$/.test(String(value)) ? Number(value) : null;
        let color = id ? colorForHighlighter(id) : value;
        if (Array.isArray(color) && color.length === 3 && color.every(c => Number.isInteger(c) && c >= 0 && c <= 255))
            color = `rgb(${color.join(',')})`;
        if (typeof color !== 'string' || !CSS.supports('background-color', color))
            throw new Error('Highlight must be a highlighter ID (1-7), a CSS color, or an RGB byte array.');
        return { id, color };
    }

    async function insertTextFromFile(index, filename, highlight) {
        contentRange(index);
        const style = textHighlight(highlight);
        const text = (await readFileContent(filename)).replace(/\r\n?/g, '\n');
        const fragment = document.createDocumentFragment();
        if (text) {
            const node = document.createTextNode(text);
            if (style) {
                const span = document.createElement('span');
                span.style.backgroundColor = style.color;
                if (style.id) span.className = `highlight${style.id}`;
                span.appendChild(node);
                fragment.appendChild(span);
            } else fragment.appendChild(node);
        }
        return { ...insertContentFragment(index, fragment), textCharacters: text.length };
    }

    function setHtmlElement(nodeId, html) {
        const element = contentElement(nodeId);
        const fragment = contentHtmlFragment(html);
        saveSnapshot();
        element.replaceChildren(fragment);
        savedEditorRange = null;
        finishContentEdit();
        return { id: element.id, tagName: element.localName, htmlCharacters: element.innerHTML.length };
    }

    function removeHtmlElement(nodeId) {
        const element = contentElement(nodeId);
        if (element === editor) throw new Error('The editor root cannot be removed.');
        saveSnapshot();
        element.remove();
        savedEditorRange = null;
        finishContentEdit();
        return { id: String(nodeId), removed: true };
    }

    function saveDocument() {
        window.clearTimeout(sendTimer);
        const requestId = `save_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        return new Promise((resolve, reject) => {
            const timeout = window.setTimeout(() => {
                pendingDocumentSaves.delete(requestId);
                reject(new Error('Timed out waiting for document save.'));
            }, 25000);
            pendingDocumentSaves.set(requestId, { resolve, reject, timeout });
            vscode.postMessage({ type: 'saveAll', requestId, plainText: getPlainText(), editorHtml: getEditorHtmlForSave() });
        });
    }

    function insertTextAtIndex(indexStr, text) {
        const range = rangeFromIndex(indexStr);
        if (!range) {
            setStatus(`Invalid index: ${indexStr}`);
            return;
        }
        const textNode = document.createTextNode(String(text || ''));
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        setStatus(`Inserted text at ${indexStr}.`);
        scheduleSend();
    }

    function insertText(indexStr, text) {
        return insertTextAtIndex(indexStr, text);
    }

    function inserText(indexStr, text) {
        return insertTextAtIndex(indexStr, text);
    }

    function createNote(indexStr, text, label = '') {
        const range = rangeFromIndex(indexStr);
        if (!range) {
            setStatus(`Invalid index: ${indexStr}`);
            return null;
        }
        const button = makeMessageButton(label, base64EncodeUtf8(String(text || '')));
        range.insertNode(button);
        range.setStartAfter(button);
        range.collapse(true);

        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        setStatus(`Created note at ${indexStr}.`);
        scheduleSend();
        return button;
    }

    function addCursorAtIndex(indexStr) {
        const range = rangeFromIndex(indexStr);
        if (!range) {
            setStatus(`Invalid index: ${indexStr}`);
            return;
        }
        addCursorAtRange(range);
        setStatus(`Cursor added at ${indexStr}.`);
    }

    function selectRangeByIndex(fromIndex, toIndex) {
        const fromRange = rangeFromIndex(fromIndex);
        const toRange = rangeFromIndex(toIndex);
        if (!fromRange || !toRange) {
            setStatus(`Invalid index range: ${fromIndex}, ${toIndex}`);
            return;
        }
        const range = document.createRange();
        range.setStart(fromRange.startContainer, fromRange.startOffset);
        range.setEnd(toRange.startContainer, toRange.startOffset);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        setStatus(`Selected range from ${fromIndex} to ${toIndex}.`);
    }

    function rangeFromIndex(indexStr) {
        const offset = indexToTextOffset(getPlainTextForIndexing(), indexStr);
        if (offset < 0) {
            return null;
        }
        const position = getTextPositionForPlainOffset(offset);
        if (!position) {
            return null;
        }
        const range = document.createRange();
        range.setStart(position.node, position.offset);
        range.collapse(true);
        return range;
    }

    function indexFromTextOffset(text, offset) {
        const source = String(text || '').replace(/\r\n|\r/g, '\n');
        const safeOffset = Math.max(0, Math.min(Number.parseInt(offset, 10) || 0, source.length));
        const before = source.slice(0, safeOffset);
        const line = before.split('\n').length;
        const lastNewline = before.lastIndexOf('\n');
        const charOffset = lastNewline < 0 ? before.length : before.length - lastNewline - 1;
        return `${line}.${charOffset}`;
    }

    function currentCaretIndex() {
        const range = getEditorSelectionRange();
        if (!range || !editor.contains(range.commonAncestorContainer)) {
            return null;
        }
        return indexFromTextOffset(getPlainTextForIndexing(), indexPlainOffsetForRangeStart(range));
    }

    function indexPlainOffsetForRangeStart(range) {
        const before = document.createRange();
        before.selectNodeContents(editor);
        before.setEnd(range.startContainer, range.startOffset);
        const fragment = before.cloneContents();
        const holder = document.createElement('div');
        holder.appendChild(fragment);
        removeLineNumbers(holder);
        holder.querySelectorAll('.cursor, .cursor-marker').forEach(span => span.remove());
        return extractTextWithLineBreaks(holder).replace(/\r\n|\r/g, '\n').length;
    }

    function showIndexPopup(index) {
        const existing = document.getElementById('get-index-popup');
        if (existing) {
            existing.remove();
        }

        const popup = document.createElement('div');
        popup.id = 'get-index-popup';
        popup.className = 'text-popup';

        const header = document.createElement('div');
        header.className = 'text-popup-header';
        const title = document.createElement('strong');
        title.textContent = 'Caret Index';
        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.textContent = 'Close';
        closeButton.addEventListener('click', () => popup.remove());
        header.append(title, closeButton);

        const input = document.createElement('input');
        input.type = 'text';
        input.readOnly = true;
        input.value = index;
        input.style.width = '160px';
        input.style.fontFamily = 'monospace';

        popup.append(header, input);
        document.body.appendChild(popup);
        input.focus();
        input.select();
    }

    async function getIndex() {
        const index = currentCaretIndex();
        if (!index) {
            setStatus('No editor caret position available.');
            return null;
        }

        showIndexPopup(index);
        try {
            await navigator.clipboard.writeText(index);
            setStatus(`Copied caret index: ${index}`);
        } catch (error) {
            setStatus(`Caret index: ${index} (clipboard copy failed: ${error.message})`);
        }
        return index;
    }

    function getPlainTextForIndexing() {
        const clone = editor.cloneNode(true);
        removeLineNumbers(clone);
        clone.querySelectorAll('.cursor').forEach(span => span.remove());
        clone.querySelectorAll('.cursor-marker').forEach(span => span.remove());
        return extractTextWithLineBreaks(clone).replace(/\r\n|\r/g, '\n');
    }

    function getTextPositionForPlainOffset(targetOffset) {
        const target = Math.max(0, targetOffset);
        if (target >= getPlainTextForIndexing().length) {
            return { node: editor, offset: editor.childNodes.length };
        }
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode(node) {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (node.matches && node.matches('.line-number, .cursor, .cursor-marker')) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    return node.tagName && node.tagName.toUpperCase() === 'BR'
                        ? NodeFilter.FILTER_ACCEPT
                        : NodeFilter.FILTER_SKIP;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        let total = 0;
        let lastText = null;
        let node = walker.nextNode();
        while (node) {
            if (node.nodeType === Node.TEXT_NODE) {
                const length = node.textContent.length;
                if (target <= total + length) {
                    return { node, offset: Math.max(0, Math.min(target - total, length)) };
                }
                total += length;
                lastText = node;
            } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName.toUpperCase() === 'BR') {
                if (target <= total + 1) {
                    const nextText = getNextTextNodeAfterElement(node);
                    if (nextText) {
                        return { node: nextText, offset: 0 };
                    }
                    if (lastText) {
                        return { node: lastText, offset: lastText.textContent.length };
                    }
                }
                total += 1;
            }
            node = walker.nextNode();
        }

        if (lastText) {
            return { node: lastText, offset: lastText.textContent.length };
        }
        const textNode = document.createTextNode('');
        editor.appendChild(textNode);
        return { node: textNode, offset: 0 };
    }

    function getNextTextNodeAfterElement(element) {
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
        let node = walker.nextNode();
        while (node) {
            if (element.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) {
                return node;
            }
            node = walker.nextNode();
        }
        return null;
    }

    function indexToTextOffset(text, indexStr) {
        const value = String(indexStr || '').trim();
        const source = String(text || '').replace(/\r\n|\r/g, '\n');
        if (value === 'end') {
            return source.length;
        }
        const match = value.match(/^(\d+)\.(\d+|end)$/);
        if (!match) {
            return -1;
        }
        const lineNumber = Number.parseInt(match[1], 10);
        if (!Number.isFinite(lineNumber) || lineNumber < 1) {
            return -1;
        }
        const lines = source.split('\n');
        if (lineNumber > lines.length) {
            return -1;
        }
        const lineStart = lines.slice(0, lineNumber - 1).reduce((sum, line) => sum + line.length + 1, 0);
        const line = lines[lineNumber - 1] || '';
        if (match[2] === 'end') {
            return lineStart + line.length;
        }
        const charOffset = Number.parseInt(match[2], 10);
        if (!Number.isFinite(charOffset) || charOffset < 0) {
            return -1;
        }
        return lineStart + Math.min(charOffset, line.length);
    }

    function smartReturnPress() {
        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : savedEditorRange;
        if (!range || !editor.contains(range.commonAncestorContainer)) {
            return;
        }

        const beforeRange = document.createRange();
        beforeRange.selectNodeContents(editor);
        beforeRange.setEnd(range.startContainer, range.startOffset);
        const beforeCursor = extractTextWithLineBreaks(beforeRange.cloneContents());

        const afterRange = document.createRange();
        afterRange.selectNodeContents(editor);
        afterRange.setStart(range.startContainer, range.startOffset);
        const afterCursor = extractTextWithLineBreaks(afterRange.cloneContents());
        const insertion = computeSmartReturnInsertion(beforeCursor, afterCursor);

        range.deleteContents();
        const textNode = document.createTextNode(insertion.text);
        range.insertNode(textNode);

        const newRange = document.createRange();
        newRange.setStart(textNode, insertion.caretOffset);
        newRange.setEnd(textNode, insertion.caretOffset);
        selection.removeAllRanges();
        selection.addRange(newRange);
        savedEditorRange = newRange.cloneRange();
        editor.scrollTop = editor.scrollHeight;
        scheduleSend();
    }

    function handleBraceKey(key) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) {
            return false;
        }

        const range = selection.getRangeAt(0);
        if (!editor.contains(range.commonAncestorContainer)) {
            return false;
        }

        if (key === '{') {
            range.deleteContents();
            const textNode = document.createTextNode('{}');
            range.insertNode(textNode);
            const newRange = document.createRange();
            newRange.setStart(textNode, 1);
            newRange.setEnd(textNode, 1);
            selection.removeAllRanges();
            selection.addRange(newRange);
            savedEditorRange = newRange.cloneRange();
            scheduleSend();
            return true;
        }

        if (key !== '}' || !range.collapsed) {
            return false;
        }

        const point = normalizeTextPoint(range.startContainer, range.startOffset);
        if (!point) {
            return false;
        }

        const lineStart = point.node.textContent.lastIndexOf('\n', point.offset - 1) + 1;
        const lineBeforeCaret = point.node.textContent.slice(lineStart, point.offset);
        if (!/^[ \t]*$/.test(lineBeforeCaret)) {
            return false;
        }

        const dedented = dedentClosingBraceLine(lineBeforeCaret);
        point.node.textContent = point.node.textContent.slice(0, lineStart) +
            dedented +
            '}' +
            point.node.textContent.slice(point.offset);

        const newOffset = lineStart + dedented.length + 1;
        const newRange = document.createRange();
        newRange.setStart(point.node, newOffset);
        newRange.setEnd(point.node, newOffset);
        selection.removeAllRanges();
        selection.addRange(newRange);
        savedEditorRange = newRange.cloneRange();
        scheduleSend();
        return true;
    }

    function normalizeTextPoint(container, offset) {
        if (container.nodeType === Node.TEXT_NODE) {
            return { node: container, offset };
        }

        if (container.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        const before = container.childNodes[offset - 1];
        if (before && before.nodeType === Node.TEXT_NODE) {
            return { node: before, offset: before.textContent.length };
        }

        const after = container.childNodes[offset];
        if (after && after.nodeType === Node.TEXT_NODE) {
            return { node: after, offset: 0 };
        }

        const textNode = document.createTextNode('');
        container.insertBefore(textNode, after || null);
        return { node: textNode, offset: 0 };
    }

    function dedentClosingBraceLine(lineBeforeCaret) {
        return String(lineBeforeCaret || '').replace(/^ {1,4}/, '');
    }

    function computeSmartReturnInsertion(beforeCursor, afterCursor) {
        const before = String(beforeCursor || '');
        const inputToLeft = before.slice(before.lastIndexOf('\n') + 1);
        const trimmed = inputToLeft.trim();
        const lastChar = trimmed.charAt(trimmed.length - 1);
        const numLParen = (trimmed.match(/\(/g) || []).length;
        const numRParen = (trimmed.match(/\)/g) || []).length;
        const extraIndent = lastChar === '{' || lastChar === ':' || numLParen > numRParen ? '    ' : '';
        const lineIndentMatch = inputToLeft.match(/^\s*/);
        const lineIndent = lineIndentMatch ? lineIndentMatch[0] : '';
        const newLine = `\n${extraIndent}${lineIndent}`;

        if (String(afterCursor || '').trimStart().startsWith('}')) {
            return {
                text: `${newLine}\n${lineIndent}`,
                caretOffset: newLine.length
            };
        }

        return {
            text: newLine,
            caretOffset: newLine.length
        };
    }

    function transformTextCase(text, mode) {
        const value = String(text || '');
        if (mode === 'upper') {
            return value.toUpperCase();
        }
        if (mode === 'lower') {
            return value.toLowerCase();
        }
        if (mode === 'title') {
            return value.replace(/\w\S*/g, word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
        }
        if (mode === 'camel') {
            const words = splitWords(value);
            if (!words.length) {
                return '';
            }
            return words[0] + words.slice(1).map(capitalize).join('');
        }
        if (mode === 'snake') {
            return splitWords(value).join('_');
        }
        if (mode === 'kebab') {
            return splitWords(value).join('-');
        }
        return value;
    }

    function splitWords(text) {
        return String(text || '')
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/[_-]+/g, ' ')
            .toLowerCase()
            .trim()
            .split(/\s+/)
            .filter(Boolean);
    }

    function capitalize(word) {
        return word.charAt(0).toUpperCase() + word.slice(1);
    }

    function filterCursorLines(keep) {
        if (!cursors.length) {
            setStatus('No cursors available for line filtering.');
            return;
        }

        markCursors();
        const result = filterHtmlLinesByCursorMarkers(editor.innerHTML, keep);
        if (!result.cursorLineCount) {
            editor.querySelectorAll('.cursor-marker').forEach(marker => marker.remove());
            setStatus('No cursor lines found.');
            return;
        }

        clearAllCursors(false);
        editor.innerHTML = result.html;
        hydrateEditorControls(editor);
        setStatus(keep ? 'Kept only lines containing cursors.' : 'Deleted lines containing cursors.');
        scheduleSend();
    }

    function markCursors() {
        cursors.forEach(cursor => {
            if (!cursor.range || !editor.contains(cursor.range.commonAncestorContainer)) {
                return;
            }
            const marker = document.createElement('span');
            marker.className = 'cursor-marker';
            marker.setAttribute('contenteditable', 'false');
            cursor.range.cloneRange().insertNode(marker);
        });
    }

    function filterHtmlLinesByCursorMarkers(html, keep) {
        const lines = String(html || '').split(/<br\s*\/?>|\n/i);
        const cursorLines = new Set();
        const cleanedLines = lines.map((line, index) => {
            if (containsCursorMarker(line)) {
                cursorLines.add(index);
            }
            return removeCursorMarkers(line);
        });
        return {
            html: cleanedLines.filter((_, index) => keep ? cursorLines.has(index) : !cursorLines.has(index)).join('<br>'),
            cursorLineCount: cursorLines.size
        };
    }

    function containsCursorMarker(html) {
        return cursorMarkerPattern().test(String(html || ''));
    }

    function removeCursorMarkers(html) {
        return String(html || '').replace(cursorMarkerPattern(), '');
    }

    function cursorMarkerPattern() {
        return /<span\b[^>]*class=["'][^"']*\bcursor-marker\b[^"']*["'][^>]*><\/span>/gi;
    }

    function filterHighlightLines(keep) {
        const result = filterHtmlLinesByHighlights(editor.innerHTML, keep);
        if (!result.highlightedLineCount) {
            setStatus('No highlighter spans found in any line.');
            return;
        }

        clearAllCursors(false);
        editor.innerHTML = result.html;
        hydrateEditorControls(editor);
        setStatus(keep ? 'Kept only lines containing highlights.' : 'Deleted lines containing highlights.');
        scheduleSend();
    }

    function filterHtmlLinesByHighlights(html, keep) {
        const lines = String(html || '').split(/<br\s*\/?>|\n/i);
        const highlightedLines = new Set();
        lines.forEach((line, index) => {
            if (containsHighlight(line)) {
                highlightedLines.add(index);
            }
        });
        return {
            html: lines.filter((_, index) => keep ? highlightedLines.has(index) : !highlightedLines.has(index)).join('<br>'),
            highlightedLineCount: highlightedLines.size
        };
    }

    function containsHighlight(html) {
        const value = String(html || '');
        return /<span\b[^>]*class=["'][^"']*\bhighlight\d*\b[^"']*["'][^>]*>/i.test(value) ||
            /<span\b[^>]*style=["'][^"']*background(?:-color)?\s*:/i.test(value) ||
            /<tspan\b[^>]*data-spectral-svg-hl\b/i.test(value);
    }

    function blockColorResolveColor(colorSpec) {
        const spec = String(colorSpec == null ? '' : colorSpec).trim();
        const fixed = {
            1: '#f0f583',
            2: '#fd9f9f',
            3: '#aafba2',
            4: '#a5f8f8',
            5: '#f997f9',
            7: '#e3e3e3'
        };
        if (/^\d+$/.test(spec)) {
            const n = Number.parseInt(spec, 10);
            if (n === 6) {
                return document.getElementById('colorChooser')?.value || '#ccddf7';
            }
            if (fixed[n]) return fixed[n];
        }
        return spec || '#ccddf7';
    }

    function blockColorRegexes(regexes) {
        const list = Array.isArray(regexes) ? regexes : [regexes];
        return list
            .filter(item => item != null && String(item).length > 0)
            .map(item => {
                if (item instanceof RegExp) return { regex: item, negate: false };
                let pattern = String(item);
                let negate = false;
                if (pattern.startsWith('-')) {
                    if (pattern.startsWith('--')) {
                        pattern = pattern.slice(1);
                    } else {
                        negate = true;
                        pattern = pattern.slice(1);
                    }
                }
                return { regex: new RegExp(pattern, 'm'), negate };
            });
    }

    function blockColorMatches(text, regexes) {
        return regexes.every(({ regex, negate }) => {
            regex.lastIndex = 0;
            const matched = regex.test(text);
            return negate ? !matched : matched;
        });
    }

    function blockColorLineOffsets(text, startLineNum = 1, endLineNum = 'end') {
        const lineStarts = [0];
        for (let i = 0; i < text.length; i += 1) {
            if (text[i] === '\n') lineStarts.push(i + 1);
        }
        const startLine = Math.max(1, Number.parseInt(startLineNum, 10) || 1);
        const start = lineStarts[Math.min(startLine - 1, lineStarts.length - 1)] ?? text.length;
        if (endLineNum === 'end' || endLineNum == null) {
            return { start, stop: text.length };
        }
        const endLine = Math.max(startLine, Number.parseInt(endLineNum, 10) || startLine);
        return { start, stop: lineStarts[endLine] == null ? text.length : lineStarts[endLine] };
    }

    function findBraceBlocksAtLevel(text, level, start, stop) {
        let depth = 0;
        let blockStart = null;
        const blocks = [];
        for (let pos = start; pos < stop; pos += 1) {
            const ch = text[pos];
            if (ch === '{') {
                if (depth === level) blockStart = pos;
                depth += 1;
            } else if (ch === '}') {
                if (depth > 0) {
                    const closingLevel = depth - 1;
                    depth -= 1;
                    if (closingLevel === level && blockStart != null) {
                        blocks.push({ start: blockStart, end: pos + 1, text: text.slice(blockStart, pos + 1) });
                        blockStart = null;
                    }
                }
            }
        }
        return blocks;
    }

    function rangeForPlainOffsets(startOffset, endOffset) {
        const start = getTextPositionForPlainOffset(startOffset);
        const end = getTextPositionForPlainOffset(endOffset);
        if (!start || !end) return null;
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        return range;
    }

    function applyBlockColorRanges(ranges, color, level) {
        if (color === 'sel') {
            const selection = window.getSelection();
            selection.removeAllRanges();
            ranges.forEach(rangeInfo => {
                const range = rangeForPlainOffsets(rangeInfo.start, rangeInfo.end);
                if (range) selection.addRange(range);
            });
            if (selection.rangeCount) {
                savedEditorRange = selection.getRangeAt(selection.rangeCount - 1).cloneRange();
            }
            return;
        }

        ranges.slice().reverse().forEach(rangeInfo => {
            const range = rangeForPlainOffsets(rangeInfo.start, rangeInfo.end);
            if (!range || range.collapsed) return;
            const span = document.createElement('span');
            span.className = 'block-color-highlight';
            span.style.backgroundColor = color;
            span.dataset.blockColorLevel = String(level);
            try {
                range.surroundContents(span);
            } catch (_) {
                const fragment = range.extractContents();
                span.appendChild(fragment);
                range.insertNode(span);
            }
        });
    }

    function nested_block_color(level = 0, colorSpec = 1, regexes = [], startLineNum = 1, endLineNum = 'end') {
        const parsedLevel = Number.parseInt(level, 10);
        if (!Number.isInteger(parsedLevel) || parsedLevel < 0) {
            throw new Error('nested_block_color level must be a non-negative integer');
        }
        let compiledRegexes;
        try {
            compiledRegexes = blockColorRegexes(regexes);
        } catch (error) {
            setStatus(`nested_block_color: invalid regex: ${error.message}`);
            return 0;
        }
        const text = getPlainTextForIndexing();
        const { start, stop } = blockColorLineOffsets(text, startLineNum, endLineNum);
        const blocks = findBraceBlocksAtLevel(text, parsedLevel, start, stop);
        const matches = compiledRegexes.length === 0
            ? blocks
            : blocks.filter(block => blockColorMatches(block.text, compiledRegexes));
        const color = String(colorSpec).trim() === 'sel' ? 'sel' : blockColorResolveColor(colorSpec);
        applyBlockColorRanges(matches, color, parsedLevel);
        if (color !== 'sel') {
            hydrateEditorControls(editor);
            scheduleSend();
        }
        setStatus(`nested_block_color: ${color === 'sel' ? 'selected' : 'colored'} ${matches.length} block(s) at level ${parsedLevel}.`);
        return matches.length;
    }

    function block_color(colorSpec = 1, regexes = [], startLineNum = 1, endLineNum = 'end') {
        return nested_block_color(0, colorSpec, regexes, startLineNum, endLineNum);
    }

    function createCollapsedRange(node, offset) {
        const range = document.createRange();
        range.setStart(node, Math.max(0, Math.min(offset, node.textContent.length)));
        range.collapse(true);
        return range;
    }

    function clearAllHighlight() {
        editor.normalize();

        const selectors = [
            '.highlight',
            '.highlight1',
            '.highlight2',
            '.highlight3',
            '.highlight4',
            '.highlight5',
            '.highlight6',
            '.highlight7',
            '.block-color-highlight'
        ];
        let removed = 0;

        selectors.forEach(selector => {
            editor.querySelectorAll(selector).forEach(span => {
                unwrapElement(span);
                removed += 1;
            });
        });

        editor.querySelectorAll('span[style]').forEach(span => {
            if (span.style.backgroundColor) {
                span.style.backgroundColor = '';
                if (!span.getAttribute('style')) {
                    unwrapElement(span);
                }
                removed += 1;
            }
        });

        editor.querySelectorAll('tspan[data-spectral-svg-hl]').forEach(tspan => {
            tspan.replaceWith(document.createTextNode(tspan.textContent || ''));
            removed += 1;
        });
        editor.querySelectorAll('rect[data-spectral-svg-hl-rect]').forEach(rect => {
            rect.remove();
            removed += 1;
        });

        editor.normalize();
        setStatus(`Removed ${removed} highlight element${removed === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function unwrapElement(element) {
        element.replaceWith(...Array.from(element.childNodes));
    }

    function clearFormattingElementLooksPresentational(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
        const tag = element.tagName.toLowerCase();
        if (tag !== 'span') return true;

        const className = element.className || '';
        if (/\b(?:highlight|highlight[1-7]|block-color-highlight|popup-overlay-temp-highlight|popup-search-hit|popup-search-current)\b/.test(className)) {
            return true;
        }

        const styleText = element.getAttribute('style') || '';
        if (/(?:background|color|font|text-decoration|text-shadow|letter-spacing|white-space|vertical-align)/i.test(styleText)) {
            return true;
        }

        const names = element.getAttributeNames();
        return names.length === 0 || names.every(name => name === 'class' || name === 'style');
    }

    function clearFormattingInFragment(fragment) {
        const selectors = [
            'span', 'font', 'b', 'strong', 'i', 'em', 'u', 's',
            'strike', 'mark', 'small', 'big', 'sub', 'sup'
        ].join(',');

        Array.from(fragment.querySelectorAll(selectors)).reverse().forEach(element => {
            if (clearFormattingElementLooksPresentational(element)) {
                unwrapElement(element);
            }
        });
    }

    function clearFormattingInSelection() {
        const range = getCurrentEditorSelectionRange();
        if (!range) {
            setStatus('Select content in the editor before clearing formatting.');
            return;
        }

        saveSnapshot();
        // Split inline wrappers at each boundary so the selected fragment owns
        // its formatting, including when both endpoints lie in one text node.
        const start = document.createComment('format-start');
        const end = document.createComment('format-end');
        const tail = range.cloneRange();
        tail.collapse(false);
        tail.insertNode(end);
        range.collapse(true);
        range.insertNode(start);
        for (const marker of [end, start]) {
            let parent = marker.parentElement;
            while (parent !== editor && parent?.matches('span,font,b,strong,i,em,u,s,strike,mark,small,big,sub,sup')
                && !parent.hasAttribute('id') && clearFormattingElementLooksPresentational(parent)) {
                const after = parent.cloneNode(false);
                while (marker.nextSibling) after.appendChild(marker.nextSibling);
                parent.after(marker);
                if (after.hasChildNodes()) marker.after(after);
                if (!parent.hasChildNodes()) parent.remove();
                parent = marker.parentElement;
            }
        }
        range.setStartAfter(start);
        range.setEndBefore(end);
        const fragment = range.extractContents();
        clearFormattingInFragment(fragment);
        range.insertNode(fragment);

        const restored = document.createRange();
        restored.setStartAfter(start);
        restored.setEndBefore(end);
        start.remove();
        end.remove();

        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(restored);
        savedEditorRange = restored.cloneRange();

        normalizeEditorDom(editor, { quiet: true });
        setStatus('Cleared formatting from selection.');
        scheduleSend();
    }

    function findOuterBraceStart(text, caret) {
        let depth = 0;
        for (let index = caret - 1; index >= 0; index--) {
            if (text[index] === '}') {
                depth++;
            } else if (text[index] === '{') {
                if (depth === 0) return index;
                depth--;
            }
        }
        return -1;
    }

    function goToOuterBraceStart() {
        saveEditorRange();
        if (!savedEditorRange || !editor.contains(savedEditorRange.startContainer)) return;

        const caret = getTextOffsetForRangePoint(savedEditorRange.startContainer, savedEditorRange.startOffset);
        const offset = findOuterBraceStart(editor.textContent, caret);
        if (offset < 0) return;

        const highlight = highlightCharacterAtOffset(offset, randomHilightColor());
        selectFlatTextRange(offset, offset);
        highlight?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        scheduleSend();
    }

    function findDelimiterMatch(text, caret) {
        const brackets = { '(': ')', '[': ']', '{': '}', ')': '(', ']': '[', '}': '{' };
        const isQuote = char => char === '"' || char === "'";
        const isUnescapedQuote = (char, offset) => {
            if (!isQuote(char)) return false;
            let index = offset;
            while (index > 0 && text[index - 1] === '\\') index--;
            return (offset - index) % 2 === 0;
        };
        const isDelimiter = offset => brackets[text[offset]] || isUnescapedQuote(text[offset], offset);
        const start = isDelimiter(caret) ? caret : caret - 1;
        if (!isDelimiter(start)) return null;

        const char = text[start];
        const quote = isQuote(char);
        const partner = quote ? char : brackets[char];
        const forward = quote ? start === caret : '([{'.includes(char);
        const step = forward ? 1 : -1;
        let depth = 0;
        for (let index = start + step; index >= 0 && index < text.length; index += step) {
            const current = text[index];
            if (quote) {
                if (current === char && isUnescapedQuote(current, index)) return { start, end: index };
            } else if (current === char) {
                depth++;
            } else if (current === partner) {
                if (depth === 0) return { start, end: index };
                depth--;
            }
        }
        return null;
    }

    function matchAndHighlightBrackets() {
        if (!savedEditorRange || !editor.contains(savedEditorRange.commonAncestorContainer)) {
            setStatus('No saved cursor position for bracket matching.');
            return;
        }

        const text = editor.textContent || '';
        const cursorOffset = getTextOffsetForRangePoint(savedEditorRange.startContainer, savedEditorRange.startOffset);
        if (cursorOffset < 0 || text.length === 0) {
            setStatus('Could not locate cursor for bracket matching.');
            return;
        }

        const match = findDelimiterMatch(text, cursorOffset);
        if (!match) {
            setStatus('No matching bracket or quote at the cursor.');
            return;
        }
        const { start: startOffset, end: matchOffset } = match;

        const color = randomHilightColor();
        [startOffset, matchOffset].sort((a, b) => b - a).forEach(offset => {
            highlightCharacterAtOffset(offset, color);
        });
        selectFlatTextRange(Math.min(startOffset, matchOffset) + 1, Math.max(startOffset, matchOffset));
        setStatus(`Matched ${text[startOffset]} with ${text[matchOffset]}.`);
        scheduleSend();
    }

    function selectFlatTextRange(startOffset, endOffset) {
        const start = getTextPositionForOffset(startOffset);
        const end = getTextPositionForOffset(endOffset);
        if (!start || !end) return false;
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        return true;
    }

    function highlightCharacterAtOffset(offset, color) {
        const position = getTextPositionForOffset(offset, true);
        if (!position || position.node.nodeType !== Node.TEXT_NODE || position.offset >= position.node.textContent.length) {
            return;
        }

        const range = document.createRange();
        range.setStart(position.node, position.offset);
        range.setEnd(position.node, position.offset + 1);
        const span = document.createElement('span');
        span.className = 'highlight';
        span.style.backgroundColor = color;
        range.surroundContents(span);
        return span;
    }

    function getPreviousTextNode(node) {
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
        let previous = null;
        let current = walker.nextNode();
        while (current) {
            if (current === node) {
                return previous;
            }
            previous = current;
            current = walker.nextNode();
        }
        return null;
    }

    function getRangeBeforeCursor(range, count) {
        const result = document.createRange();
        let container = range.startContainer;
        let offset = range.startOffset;
        let remaining = count;

        result.setStart(container, offset);
        result.setEnd(container, offset);

        while (remaining > 0) {
            if (container.nodeType === Node.TEXT_NODE) {
                const available = Math.min(offset, remaining);
                if (available > 0) {
                    offset -= available;
                    result.setStart(container, offset);
                    remaining -= available;
                    if (remaining === 0) {
                        break;
                    }
                }
            }

            const previous = getPreviousTextNode(container);
            if (!previous) {
                break;
            }
            container = previous;
            offset = previous.textContent.length;
        }

        return result;
    }

    function normalizeRangeContainer(range) {
        const container = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentNode;
        if (container && container.normalize) {
            container.normalize();
        }
    }

    function getNextTextNode(node) {
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
        let current = walker.nextNode();
        while (current) {
            if (current === node) {
                return walker.nextNode();
            }
            current = walker.nextNode();
        }
        return null;
    }

    function getTextOffsetForRangePoint(container, offset) {
        if (container && container.nodeType === Node.ELEMENT_NODE) {
            const preRange = document.createRange();
            preRange.selectNodeContents(editor);
            try {
                preRange.setEnd(container, offset);
                return preRange.cloneContents().textContent.length;
            } catch (error) {
                return -1;
            }
        }

        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
        let total = 0;
        let node = walker.nextNode();
        while (node) {
            if (node === container) {
                return total + Math.min(offset, node.textContent.length);
            }
            total += node.textContent.length;
            node = walker.nextNode();
        }
        return -1;
    }

    function getTextPositionForOffset(targetOffset, preferNext = false) {
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
        let total = 0;
        let last = null;
        let node = walker.nextNode();
        while (node) {
            const length = node.textContent.length;
            if (targetOffset < total + length || (!preferNext && targetOffset === total + length)) {
                return { node, offset: Math.max(0, Math.min(targetOffset - total, length)) };
            }
            total += length;
            last = node;
            node = walker.nextNode();
        }
        if (last) {
            return { node: last, offset: last.textContent.length };
        }
        const textNode = document.createTextNode('');
        editor.appendChild(textNode);
        return { node: textNode, offset: 0 };
    }

    function insertNodeAtSelection(node) {
        const range = getInsertionRange();
        if (!range) {
            editor.appendChild(node);
            savedEditorRange = null;
            scheduleSend();
            return;
        }

        range.deleteContents();
        range.insertNode(node);
        range.setStartAfter(node);
        range.setEndAfter(node);

        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        savedEditorRange = range.cloneRange();
        scheduleSend();
    }

    function showTextPopup(callback, heading, initialText) {
        const outputMode = typeof callback !== 'function';
        if (typeof callback !== 'function') {
            initialText = callback == null ? '' : String(callback);
            heading = heading || 'Text';
            callback = null;
        }

        ensureTextPopup();
        stopPopupSpeech('popupTextarea');
        textPopupCallback = callback;
        popupHeading.textContent = heading || '';
        popupTextarea.value = initialText || '';
        popupTextarea.readOnly = outputMode;
        if (textPopupOkButton) textPopupOkButton.style.display = outputMode ? 'none' : '';
        if (textPopupCloseButton) textPopupCloseButton.textContent = outputMode ? 'Close' : 'Cancel';
        textPopup.style.display = 'block';
        ensurePopupTextSearchControls(textPopup, popupTextarea, popupTextarea);
        popupTextarea.focus();
    }

    function submitTextPopup() {
        ensureTextPopup();
        const text = popupTextarea.value;
        const callback = textPopupCallback;
        closeTextPopup();
        if (typeof callback === 'function') {
            callback(text);
        }
        textPopupCallback = null;
        activeNoteButton = null;
        scheduleSend();
    }

    function resolveInputDialogCallback(callback) {
        if (typeof callback === 'function') return callback;
        if (typeof callback === 'string' && typeof window[callback] === 'function') return window[callback];
        return null;
    }

    function normalizeInputDialogFields(fields, defaultMultiline = false) {
        return (Array.isArray(fields) ? fields : [fields]).map(field => {
            if (typeof field === 'string') {
                return {
                    name: field,
                    label: field,
                    multiline: defaultMultiline,
                    value: ''
                };
            }
            const name = String(field?.name || field?.label || 'input');
            return {
                name,
                label: String(field?.label || name),
                multiline: Boolean(field?.multiline ?? field?.textarea ?? defaultMultiline),
                value: String(field?.value ?? field?.initialText ?? ''),
                rows: Number.parseInt(field?.rows, 10) || 8
            };
        });
    }

    function showInputDialog(title, fields, callback = null, options = {}) {
        const existing = document.getElementById('input-popup-modal');
        if (existing) existing.remove();

        const fieldSpecs = normalizeInputDialogFields(fields, Boolean(options.multiline));
        return new Promise(resolve => {
            const overlay = document.createElement('div');
            overlay.id = 'input-popup-modal';
            overlay.className = 'input-popup-overlay';

            const modal = document.createElement('div');
            modal.className = 'input-popup-modal';

            const heading = document.createElement('h3');
            heading.textContent = title || 'Input';
            modal.appendChild(heading);

            const form = document.createElement('form');
            const controls = new Map();

            fieldSpecs.forEach(field => {
                const label = document.createElement('label');
                label.textContent = `${field.label}:`;
                label.htmlFor = `input-popup-${field.name}`;

                const input = field.multiline ? document.createElement('textarea') : document.createElement('input');
                if (!field.multiline) input.type = 'text';
                input.id = `input-popup-${field.name}`;
                input.name = field.name;
                input.value = field.value || '';
                if (field.multiline) {
                    input.rows = field.rows || 8;
                }

                controls.set(field.name, input);
                form.appendChild(label);
                form.appendChild(input);
            });

            form.addEventListener('submit', event => {
                event.preventDefault();
                const values = fieldSpecs.map(field => controls.get(field.name).value);
                overlay.remove();
                const fn = resolveInputDialogCallback(callback);
                if (fn) fn(...values);
                resolve(values);
            });

            const actions = document.createElement('div');
            actions.className = 'input-popup-actions';

            const okButton = document.createElement('button');
            okButton.type = 'submit';
            okButton.textContent = 'OK';

            const cancelButton = document.createElement('button');
            cancelButton.type = 'button';
            cancelButton.textContent = 'Cancel';
            cancelButton.addEventListener('click', () => {
                overlay.remove();
                resolve(null);
            });

            actions.appendChild(okButton);
            actions.appendChild(cancelButton);
            form.appendChild(actions);
            modal.appendChild(form);
            overlay.appendChild(modal);
            document.body.appendChild(overlay);

            const first = form.querySelector('input,textarea');
            if (first) first.focus();
        });
    }

    function processStringInput(title, prompt, callback, initialText = '') {
        return showInputDialog(title, [{ name: prompt, label: prompt, multiline: false, value: initialText }], callback)
            .then(values => values ? values[0] : null);
    }

    function processTextInput(title, prompt, callback, initialText = '') {
        return showInputDialog(title, [{ name: prompt, label: prompt, multiline: true, value: initialText, rows: 12 }], callback)
            .then(values => values ? values[0] : null);
    }

    function processMultipleStringInputs(title, prompts, callback) {
        return showInputDialog(title, normalizeInputDialogFields(prompts, false), callback);
    }

    function closeTextPopup() {
        ensureTextPopup();
        stopPopupSpeech('popupTextarea');
        textPopup.style.display = 'none';
        popupTextarea.readOnly = false;
        if (textPopupOkButton) textPopupOkButton.style.display = '';
        if (textPopupCloseButton) textPopupCloseButton.textContent = 'Cancel';
        textPopupCallback = null;
    }

    function showNoteInputPopup() {
        activeNoteButton = null;
        showTextPopup(text => {
            createMessageButton('', base64EncodeUtf8(text));
        }, 'Create Note:', '');
    }

    function showNoteEditPopup(button) {
        activeNoteButton = button;
        showTextPopup(text => {
            activeNoteButton.setAttribute('data-message', base64EncodeUtf8(text));
        }, 'Edit Note:', base64DecodeUtf8(button.getAttribute('data-message') || ''));
    }

    function noteButtonClickHandler(event) {
        event.preventDefault();
        event.stopPropagation();
        if (diffNotesPickState) {
            handleDiffNotesPickClick(event);
            return;
        }
        showNoteEditPopup(event.currentTarget || event.target);
    }

    function makeMessageButton(label, encodedMessage) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'note-button';
        button.setAttribute('data-message', encodedMessage);
        button.textContent = 'N';
        button.addEventListener('click', noteButtonClickHandler);
        return button;
    }

    function createMessageButton(label, encodedMessage) {
        insertNodeAtSelection(makeMessageButton(label, encodedMessage));
    }

    function getNoteButtonFromTarget(target) {
        return target && target.closest ? target.closest('.note-button') : null;
    }

    function noteSearchRegex(searchValue, opts = {}) {
        if (searchValue instanceof RegExp) {
            return new RegExp(searchValue.source, searchValue.flags.includes('g') ? searchValue.flags : searchValue.flags + 'g');
        }
        const text = String(searchValue ?? '');
        return new RegExp(opts.regex === true ? text : escapeRegex(text), 'g' + (opts.caseSensitive === true ? '' : 'i'));
    }

    function noteMatchSnippet(text, index, length, context = 45) {
        const start = Math.max(0, index - context);
        const end = Math.min(text.length, index + length + context);
        return (start > 0 ? '...' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '...' : '');
    }

    function collectEmbeddedNotes(root = editor) {
        return Array.from(root.querySelectorAll('button.note-button, button[data-message], button[onclick*="showText"]'))
            .map(btn => {
                const legacy = (btn.getAttribute('onclick') || '').match(/showText\s*\(\s*([`'"])([\s\S]*?)\1/);
                const text = base64DecodeUtf8(btn.getAttribute('data-message') || (legacy ? legacy[2] : ''));
                return { btn, text };
            }).filter(note => note.text !== '');
    }

    function searchnotes(searchValue, opts = {}) {
        if (searchValue == null || String(searchValue).length === 0) {
            setStatus('searchnotes: provide a search string or RegExp.');
            return [];
        }
        let regex;
        try {
            regex = noteSearchRegex(searchValue, opts);
        } catch (error) {
            setStatus(`searchnotes: invalid pattern: ${error.message}`);
            return [];
        }
        const notes = collectEmbeddedNotes();
        const matches = [];
        const colid = Math.max(1, Math.min(7, parseInt(opts.colid || 1, 10) || 1));
        let changed = false;
        notes.forEach((note, noteIndex) => {
            regex.lastIndex = 0;
            let match;
            let localCount = 0;
            while ((match = regex.exec(note.text)) !== null) {
                localCount++;
                matches.push({
                    button: note.btn, noteIndex, matchIndex: match.index,
                    matchText: match[0], noteText: note.text,
                    snippet: noteMatchSnippet(note.text, match.index, match[0].length)
                });
                // Advance by a full code point for Unicode zero-width matches.
                if (match[0] === '') {
                    const code = note.text.codePointAt(regex.lastIndex);
                    regex.lastIndex += (regex.unicode || regex.unicodeSets) && code > 0xffff ? 2 : 1;
                }
            }
            if (localCount && opts.color) {
                note.btn.style.backgroundColor = opts.color;
                note.btn.style.borderColor = opts.color;
                changed = true;
            }
        });
        if (opts.showResults ?? document.getElementById('showSearchResults')?.checked) {
            ensureSearchResultsPopup();
            searchResultsTitle.textContent = `Note Search Results ${colid}: ${matches.length} match(es)`;
            searchResultsList.textContent = '';
            matches.forEach((match, index) => {
                const row = document.createElement('button');
                row.type = 'button';
                row.className = 'search-result-row';
                const number = document.createElement('span');
                number.className = 'search-result-number';
                number.textContent = String(index + 1);
                const snippet = document.createElement('span');
                snippet.className = 'search-result-snippet';
                snippet.textContent = `note ${match.noteIndex + 1}: ${match.snippet}`;
                row.appendChild(number);
                row.appendChild(snippet);
                row.addEventListener('click', () => {
                    if (!editor.contains(match.button)) {
                        setStatus('Note search result is no longer available.');
                        return;
                    }
                    const range = document.createRange();
                    range.selectNode(match.button);
                    const selection = window.getSelection();
                    selection.removeAllRanges();
                    selection.addRange(range);
                    savedEditorRange = range.cloneRange();
                    match.button.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    editor.focus();
                    setStatus(`Selected note ${match.noteIndex + 1}.`);
                });
                searchResultsList.appendChild(row);
            });
            showSearchResults(matches);
        }
        if (changed) scheduleSend();
        setStatus(`searchnotes: ${matches.length} match(es) in ${notes.length} note(s).`);
        return matches;
    }

    function getDiffNoteText(noteRef) {
        const button = noteRef && noteRef.nodeType ? getNoteButtonFromTarget(noteRef) : null;
        if (button) {
            return base64DecodeUtf8(button.getAttribute('data-message') || button.dataset.message || '');
        }
        return typeof noteRef === 'string' ? noteRef : '';
    }

    function normalizedDiffOptions(opts = {}) {
        return {
            normalizeEol: opts.normalizeEol !== false,
            normalizeUnicode: opts.normalizeUnicode !== false,
            normalizeNbsp: opts.normalizeNbsp !== false,
            stripBom: opts.stripBom !== false,
            ignoreTrailingWhitespace: opts.ignoreTrailingWhitespace !== false,
            ignoreAllWhitespace: opts.ignoreAllWhitespace === true
        };
    }

    function normalizeDiffTextInput(text, opts = {}) {
        const nopts = normalizedDiffOptions(opts);
        let out = String(text ?? '');

        if (nopts.stripBom) {
            out = out.replace(/^\uFEFF/, '');
        }
        if (nopts.normalizeEol) {
            out = out.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        }
        if (nopts.normalizeNbsp) {
            out = out.replace(/\u00A0/g, ' ');
        }
        if (nopts.normalizeUnicode && typeof out.normalize === 'function') {
            try {
                out = out.normalize('NFC');
            } catch (_) {
                // Keep the original text if the browser cannot normalize it.
            }
        }

        return out;
    }

    function diffTokenCompareKey(text, granularity, opts = {}) {
        const nopts = normalizedDiffOptions(opts);
        let key = String(text ?? '');
        const mode = String(granularity || 'line').toLowerCase();

        if (nopts.ignoreTrailingWhitespace && mode.startsWith('line')) {
            key = key.replace(/[ \t]+(?=\n?$)/, '');
        }
        if (nopts.ignoreAllWhitespace) {
            key = key.replace(/\s+/g, '');
        }

        return key;
    }

    function tokeniseDiffText(text, granularity, opts = {}) {
        text = normalizeDiffTextInput(text, opts);
        const mode = String(granularity || 'line').toLowerCase();
        let parts;
        if (mode.startsWith('char')) {
            parts = Array.from(text);
        } else if (mode.startsWith('word')) {
            parts = text.match(/\S+|\s+/g) || [];
        } else {
            parts = text.match(/[^\n]*\n|[^\n]+/g) || [];
        }

        return parts.map(part => ({
            text: part,
            key: diffTokenCompareKey(part, granularity, opts)
        }));
    }

    function lcsDiffTokens(aTokens, bTokens) {
        const aLen = aTokens.length;
        const bLen = bTokens.length;
        const cells = (aLen + 1) * (bLen + 1);
        if (cells > 4000000) {
            throw new Error('diff is too large for this in-browser comparison; try line granularity or smaller notes');
        }

        const dp = Array.from({ length: aLen + 1 }, () => new Uint32Array(bLen + 1));
        for (let i = aLen - 1; i >= 0; i--) {
            for (let j = bLen - 1; j >= 0; j--) {
                dp[i][j] = aTokens[i].key === bTokens[j].key ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }

        const out = [];
        let i = 0;
        let j = 0;
        while (i < aLen && j < bLen) {
            if (aTokens[i].key === bTokens[j].key) {
                out.push({ type: 'same', text: aTokens[i++].text });
                j++;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                out.push({ type: 'delete', text: aTokens[i++].text });
            } else {
                out.push({ type: 'insert', text: bTokens[j++].text });
            }
        }
        while (i < aLen) out.push({ type: 'delete', text: aTokens[i++].text });
        while (j < bLen) out.push({ type: 'insert', text: bTokens[j++].text });

        return coalesceDiffSegments(out);
    }

    function diffTokensWithTrimmedCommonEdges(aTokens, bTokens) {
        let prefix = 0;
        const maxPrefix = Math.min(aTokens.length, bTokens.length);
        while (prefix < maxPrefix && aTokens[prefix].key === bTokens[prefix].key) {
            prefix++;
        }

        let suffix = 0;
        const maxSuffix = Math.min(aTokens.length - prefix, bTokens.length - prefix);
        while (
            suffix < maxSuffix &&
            aTokens[aTokens.length - 1 - suffix].key === bTokens[bTokens.length - 1 - suffix].key
        ) {
            suffix++;
        }

        const out = [];
        if (prefix > 0) {
            out.push({ type: 'same', text: aTokens.slice(0, prefix).map(t => t.text).join('') });
        }

        const aMiddle = aTokens.slice(prefix, aTokens.length - suffix);
        const bMiddle = bTokens.slice(prefix, bTokens.length - suffix);
        if (aMiddle.length || bMiddle.length) {
            out.push(...lcsDiffTokens(aMiddle, bMiddle));
        }

        if (suffix > 0) {
            out.push({ type: 'same', text: aTokens.slice(aTokens.length - suffix).map(t => t.text).join('') });
        }

        return coalesceDiffSegments(out);
    }

    function charDiffChangedLineRun(run, opts = {}) {
        const left = run.filter(seg => seg.type === 'delete').map(seg => seg.text).join('');
        const right = run.filter(seg => seg.type === 'insert').map(seg => seg.text).join('');

        if (!left || !right) return run;

        return diffTokensWithTrimmedCommonEdges(
            tokeniseDiffText(left, 'char', opts),
            tokeniseDiffText(right, 'char', opts)
        );
    }

    function tokenDiffChangedLineRun(run, granularity, opts = {}) {
        const left = run.filter(seg => seg.type === 'delete').map(seg => seg.text).join('');
        const right = run.filter(seg => seg.type === 'insert').map(seg => seg.text).join('');

        if (!left || !right) return run;

        return diffTokensWithTrimmedCommonEdges(
            tokeniseDiffText(left, granularity, opts),
            tokeniseDiffText(right, granularity, opts)
        );
    }

    function tokenDiffAnchoredByLines(left, right, granularity, opts = {}) {
        const anchorOpts = { ...opts, ignoreTrailingWhitespace: false };
        const lineSegments = lcsDiffTokens(
            tokeniseDiffText(left, 'line', anchorOpts),
            tokeniseDiffText(right, 'line', anchorOpts)
        );

        const out = [];
        let changedRun = [];
        const flushChangedRun = () => {
            if (!changedRun.length) return;
            out.push(...tokenDiffChangedLineRun(changedRun, granularity, opts));
            changedRun = [];
        };

        lineSegments.forEach(seg => {
            if (seg.type === 'same') {
                flushChangedRun();
                out.push(seg);
            } else {
                changedRun.push(seg);
            }
        });
        flushChangedRun();

        return coalesceDiffSegments(out);
    }

    function charDiffAnchoredByLines(left, right, opts = {}) {
        const anchorOpts = { ...opts, ignoreTrailingWhitespace: false };
        const lineSegments = lcsDiffTokens(
            tokeniseDiffText(left, 'line', anchorOpts),
            tokeniseDiffText(right, 'line', anchorOpts)
        );

        const out = [];
        let changedRun = [];
        const flushChangedRun = () => {
            if (!changedRun.length) return;
            out.push(...charDiffChangedLineRun(changedRun, opts));
            changedRun = [];
        };

        lineSegments.forEach(seg => {
            if (seg.type === 'same') {
                flushChangedRun();
                out.push(seg);
            } else {
                changedRun.push(seg);
            }
        });
        flushChangedRun();

        return coalesceDiffSegments(out);
    }

    function resolveDiffGranularity(granularity) {
        const mode = String(granularity || 'line').toLowerCase();
        if (['sline', 'sword', 'schar'].includes(mode)) return mode;
        if (mode.startsWith('char')) return 'char';
        if (mode.startsWith('word')) return 'word';
        return 'line';
    }

    function diffSortedTokens(left, right, mode, opts) {
        const granularity = mode.slice(1);
        const compareKeys = (first, second) => first.key < second.key ? -1 : first.key > second.key ? 1 : 0;
        const sortedTokens = text => {
            let tokens = tokeniseDiffText(text, granularity, opts);
            if (granularity === 'line') {
                tokens = tokens.map(token => ({
                    text: token.text.endsWith('\n') ? token.text : token.text + '\n',
                    key: token.key.replace(/\n$/, '')
                }));
            } else if (granularity === 'word') {
                tokens = tokens.filter(token => /\S/.test(token.text));
            }
            return tokens.sort(compareKeys);
        };

        const leftTokens = sortedTokens(left);
        const rightTokens = sortedTokens(right);
        const segments = [];
        const appendToken = (type, token) => {
            if (granularity === 'word' && segments.length) {
                segments.push({ type: 'same', text: ' ' });
            }
            segments.push({ type, text: token.text });
        };
        let leftIndex = 0;
        let rightIndex = 0;
        while (leftIndex < leftTokens.length && rightIndex < rightTokens.length) {
            const order = compareKeys(leftTokens[leftIndex], rightTokens[rightIndex]);
            if (order === 0) {
                appendToken('same', leftTokens[leftIndex++]);
                rightIndex++;
            } else if (order < 0) {
                appendToken('delete', leftTokens[leftIndex++]);
            } else {
                appendToken('insert', rightTokens[rightIndex++]);
            }
        }
        while (leftIndex < leftTokens.length) appendToken('delete', leftTokens[leftIndex++]);
        while (rightIndex < rightTokens.length) appendToken('insert', rightTokens[rightIndex++]);
        return coalesceDiffSegments(segments);
    }

    function diffTextSegmentsForGranularity(left, right, granularity, opts = {}) {
        const mode = resolveDiffGranularity(granularity);
        if (mode.startsWith('s')) {
            return diffSortedTokens(left, right, mode, opts);
        }
        if (mode === 'char') {
            return charDiffAnchoredByLines(left, right, opts);
        }
        if (mode === 'word') {
            return tokenDiffAnchoredByLines(left, right, 'word', opts);
        }
        return lcsDiffTokens(tokeniseDiffText(left, granularity, opts), tokeniseDiffText(right, granularity, opts));
    }

    function coalesceDiffSegments(segments) {
        const merged = [];
        segments.forEach(seg => {
            const last = merged[merged.length - 1];
            if (last && last.type === seg.type) {
                last.text += seg.text;
            } else {
                merged.push({ type: seg.type, text: seg.text });
            }
        });
        return merged;
    }

    function normaliseDiffContextValue(value) {
        const n = Number(value);
        if (!Number.isFinite(n)) return 0;
        return Math.max(0, Math.floor(n));
    }

    function setDiffContext(contextBefore, contextAfter = contextBefore) {
        if (contextBefore == null || contextBefore === '') {
            return clearDiffContext();
        }

        diffContext = {
            before: normaliseDiffContextValue(contextBefore),
            after: normaliseDiffContextValue(contextAfter)
        };
        setStatus(`diffnotes: context set to ${diffContext.before} before, ${diffContext.after} after.`);
        refreshDiffNotesPopup();
        return diffContext;
    }

    function clearDiffContext() {
        diffContext = null;
        setStatus('diffnotes: context cleared.');
        refreshDiffNotesPopup();
        return null;
    }

    function getDiffContextFromOptions(opts = {}) {
        if (opts.context === false) {
            return null;
        }
        if (opts.context == null && opts.contextBefore == null && opts.contextAfter == null) {
            return diffContext;
        }
        if (Array.isArray(opts.context)) {
            return {
                before: normaliseDiffContextValue(opts.context[0]),
                after: normaliseDiffContextValue(opts.context.length > 1 ? opts.context[1] : opts.context[0])
            };
        }
        if (opts.context && typeof opts.context === 'object') {
            const before = opts.context.before ?? opts.context.after ?? 0;
            const after = opts.context.after ?? before;
            return {
                before: normaliseDiffContextValue(before),
                after: normaliseDiffContextValue(after)
            };
        }
        if (typeof opts.context === 'number' || typeof opts.context === 'string') {
            return {
                before: normaliseDiffContextValue(opts.context),
                after: normaliseDiffContextValue(opts.context)
            };
        }
        if (opts.contextBefore != null || opts.contextAfter != null) {
            const before = opts.contextBefore ?? opts.contextAfter ?? 0;
            const after = opts.contextAfter ?? before;
            return {
                before: normaliseDiffContextValue(before),
                after: normaliseDiffContextValue(after)
            };
        }
        return diffContext;
    }

    function splitDiffSegmentIntoLines(seg) {
        const pieces = String(seg.text ?? '').match(/[^\n]*\n|[^\n]+/g);
        if (!pieces) return [];
        return pieces.map(text => ({ type: seg.type, text }));
    }

    function coalesceRenderableDiffSegments(segments) {
        const merged = [];
        segments.forEach(seg => {
            const last = merged[merged.length - 1];
            if (last && last.type === seg.type && seg.type !== 'break') {
                last.text += seg.text;
            } else {
                merged.push({ type: seg.type, text: seg.text });
            }
        });
        return merged;
    }

    function applyLineDiffContext(segments, context) {
        if (!context) return segments;

        const before = normaliseDiffContextValue(context.before);
        const after = normaliseDiffContextValue(context.after);
        const lines = segments.flatMap(splitDiffSegmentIntoLines);
        const changedIndexes = [];

        lines.forEach((line, idx) => {
            if (line.type !== 'same') changedIndexes.push(idx);
        });
        if (!changedIndexes.length || !lines.length) return segments;

        const include = new Array(lines.length).fill(false);
        changedIndexes.forEach(idx => {
            const start = Math.max(0, idx - before);
            const end = Math.min(lines.length - 1, idx + after);
            for (let i = start; i <= end; i++) {
                include[i] = true;
            }
        });

        const contextual = [];
        let lastIncluded = -1;
        lines.forEach((line, idx) => {
            if (!include[idx]) return;
            if (lastIncluded !== -1 && idx > lastIncluded + 1) {
                contextual.push({ type: 'break', text: '---------- context break ----------\n' });
            }
            contextual.push(line);
            lastIncluded = idx;
        });

        return coalesceRenderableDiffSegments(contextual);
    }

    function diffhlTextWithNewlines(el) {
        let result = '';

        function walk(node) {
            if (node.nodeType === Node.TEXT_NODE) {
                result += node.textContent || '';
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;

            const tag = node.tagName?.toLowerCase();
            if (['div', 'p', 'li', 'tr', 'br'].includes(tag) && result && !result.endsWith('\n')) {
                result += '\n';
            }

            node.childNodes.forEach(walk);

            if (['div', 'p', 'li', 'tr'].includes(tag) && result && !result.endsWith('\n')) {
                result += '\n';
            }
        }

        walk(el);
        return result.replace(/[ \t]+\n/g, '\n');
    }

    function diffhlRangeHasStructuralBreak(range) {
        const fragment = range.cloneContents();
        return !!fragment.querySelector?.('div,p,li,tr,br,table,section,article,blockquote,h1,h2,h3,h4,h5,h6');
    }

    function diffhlCollectText(colid) {
        const editor = document.getElementById('editor');
        const id = Number(colid);
        if (!editor || !Number.isInteger(id) || id < 1) return '';

        const normalizedColor = normalizeCssColor(colorForHighlighter(id));
        const candidates = Array.from(editor.querySelectorAll('span,mark,tspan')).filter(el =>
            el.classList.contains('highlight' + id) || el.dataset.hlColid === String(id) ||
            normalizeCssColor(el.style.backgroundColor) === normalizedColor);
        const marked = new Set(candidates);
        const elements = candidates.filter(el => {
            for (let p = el.parentElement; p && p !== editor; p = p.parentElement) {
                if (marked.has(p)) return false;
            }
            return true;
        });

        let out = '';
        let prevRange = null;

        elements.forEach(el => {
            const range = document.createRange();
            range.selectNodeContents(el);

            if (out && prevRange) {
                const between = document.createRange();
                try {
                    between.setStart(prevRange.endContainer, prevRange.endOffset);
                    between.setEnd(range.startContainer, range.startOffset);
                    if (between.toString().length > 0 || diffhlRangeHasStructuralBreak(between)) {
                        if (!out.endsWith('\n')) out += '\n';
                    }
                } catch (_) {
                    if (!out.endsWith('\n')) out += '\n';
                }
            }

            out += diffhlTextWithNewlines(el);
            prevRange = range;
        });

        return out.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
    }

    function diffhl(arg1, arg2, arg3 = null) {
        let granularity = arg1;
        let colid1 = arg2;
        let colid2 = arg3;

        if (arg3 == null && Number.isInteger(Number(arg1)) && Number.isInteger(Number(arg2))) {
            granularity = 'line';
            colid1 = arg1;
            colid2 = arg2;
        }

        granularity = granularity || 'line';
        const left = diffhlCollectText(colid1);
        const right = diffhlCollectText(colid2);
        if (!left && !right) {
            setStatus(`diffhl: no text found for highlighters ${colid1} or ${colid2}.`);
            return [];
        }
        if (!left) setStatus(`diffhl: no text found for highlighter ${colid1}.`);
        if (!right) setStatus(`diffhl: no text found for highlighter ${colid2}.`);
        return renderDiffNotesPopup(left, right, { granularity });
    }

    function ensureDiffNotesPopup() {
        if (diffNotesPopup) return;
        diffNotesPopup = document.createElement('div');
        diffNotesPopup.className = 'diff-notes-popup';
        const header = document.createElement('div');
        header.className = 'diff-notes-header';
        const title = document.createElement('strong');
        title.textContent = 'Note Diff';
        const controls = document.createElement('div');
        const modes = document.createElement('select');
        modes.setAttribute('aria-label', 'Comparison mode');
        for (const mode of ['line', 'word', 'char', 'sline', 'sword', 'schar']) {
            modes.add(new Option(mode.startsWith('s') ? 'Sorted ' + mode.slice(1) : mode, mode));
        }
        modes.addEventListener('change', () => refreshDiffNotesPopup(modes.value));
        controls.appendChild(modes);
        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.textContent = 'Close';
        closeButton.addEventListener('click', closeDiffNotesPopup);
        controls.appendChild(closeButton);
        header.appendChild(title);
        header.appendChild(controls);
        diffNotesBody = document.createElement('pre');
        diffNotesBody.id = 'diffNotesBody';
        diffNotesBody.className = 'diff-notes-body';
        popupTextSearchBindTemporaryDoubleClickHighlights(diffNotesBody);
        diffNotesPopup.appendChild(header);
        diffNotesPopup.appendChild(diffNotesBody);
        document.body.appendChild(diffNotesPopup);
        ensurePopupTextSearchControls(diffNotesPopup, diffNotesBody, diffNotesBody);
    }

    let currentComparison = null;

    function refreshDiffNotesPopup(mode) {
        if (!currentComparison || diffNotesPopup?.style.display !== 'block') return;
        const { left, right, opts } = currentComparison;
        return renderDiffNotesPopup(left, right, { ...opts, granularity: mode || opts.granularity });
    }

    function renderDiffNotesPopup(text1, text2, opts = {}) {
        const mode = resolveDiffGranularity(opts.granularity || opts.mode);
        let segments;
        try {
            segments = diffTextSegmentsForGranularity(text1, text2, mode, opts);
        } catch (err) {
            setStatus(err.message);
            return [];
        }
        ensureDiffNotesPopup();
        currentComparison = { left: text1, right: text2, opts: { ...opts, granularity: mode } };
        diffNotesGranularity = mode;
        diffNotesPopup.querySelector('select').value = mode;
        const changes = segments.reduce((acc, seg) => {
            if (seg.type === 'insert' || seg.type === 'delete') acc[seg.type] += seg.text.length;
            return acc;
        }, { insert: 0, delete: 0 });
        diffNotesPopup.querySelector('strong').textContent = 'Diff (' + mode + '): -' + changes.delete + ' +' + changes.insert;
        const visible = mode.endsWith('line') ? applyLineDiffContext(segments, getDiffContextFromOptions(opts)) : segments;
        diffNotesBody.replaceChildren();
        visible.forEach(seg => {
            const span = document.createElement('span');
            span.className = 'diff-notes-' + seg.type;
            span.textContent = seg.text;
            diffNotesBody.appendChild(span);
        });
        diffNotesPopup.style.display = 'block';
        popupTextSearchRehighlight(diffNotesBody.id);
        return segments;
    }

    function closeDiffNotesPopup() {
        stopPopupSpeech('diffNotesBody');
        if (diffNotesPopup) diffNotesPopup.style.display = 'none';
    }

    function cancelDiffNotesMode(message = 'diffnotes: note selection cancelled.') {
        diffNotesPickState = null;
        editor.classList.remove('diff-notes-picking');
        setStatus(message);
    }

    function startDiffNotesPickMode(opts = {}) {
        if (uuidPickMode) cancelUuidPickMode();
        diffNotesPickState = { first: null, opts };
        editor.classList.add('diff-notes-picking');
        setStatus('diffnotes: click the first note, then the second note. Esc cancels.');
    }

    function handleDiffNotesPickClick(event) {
        const button = getNoteButtonFromTarget(event.target);
        if (!button || !diffNotesPickState) return;
        if (!diffNotesPickState.first) {
            diffNotesPickState.first = button;
            setStatus('diffnotes: first note selected; click the second note.');
            return;
        }
        const first = diffNotesPickState.first;
        const opts = diffNotesPickState.opts;
        cancelDiffNotesMode('diffnotes: comparing selected notes.');
        diffnotes(first, button, opts);
    }

    function diffnotes(note1, note2, opts = {}) {
        if (arguments.length === 0 || (arguments.length === 1 && typeof note1 === 'object' && !note1.nodeType)) {
            startDiffNotesPickMode(note1 || {});
            return;
        }
        const options = typeof opts === 'string' ? { granularity: opts } : opts;
        const left = getDiffNoteText(note1);
        const right = getDiffNoteText(note2);
        ensureDiffNotesPopup();
        return renderDiffNotesPopup(left, right, options);
    }

    function ensureTextPopup() {
        if (textPopup) {
            return;
        }

        textPopup = document.createElement('div');
        textPopup.id = 'textPopup';
        textPopup.className = 'text-popup';

        popupHeading = document.createElement('div');
        popupHeading.id = 'popupTextAreaHeading';
        popupHeading.className = 'text-popup-heading';
        textPopup.appendChild(popupHeading);

        popupTextarea = document.createElement('textarea');
        popupTextarea.id = 'popupTextarea';
        textPopup.appendChild(popupTextarea);

        const actions = document.createElement('div');
        actions.className = 'text-popup-actions';

        textPopupOkButton = document.createElement('button');
        textPopupOkButton.type = 'button';
        textPopupOkButton.textContent = 'OK';
        textPopupOkButton.addEventListener('click', submitTextPopup);

        textPopupCloseButton = document.createElement('button');
        textPopupCloseButton.type = 'button';
        textPopupCloseButton.textContent = 'Cancel';
        textPopupCloseButton.addEventListener('click', closeTextPopup);

        actions.appendChild(createPopupReadAloudButton('popupTextarea'));
        actions.appendChild(textPopupOkButton);
        actions.appendChild(textPopupCloseButton);
        textPopup.appendChild(actions);
        document.body.appendChild(textPopup);
    }

    function ensureFindReplaceDialog() {
        if (findReplaceDialog) {
            return;
        }

        findReplaceDialog = document.createElement('div');
        findReplaceDialog.id = 'findReplaceDialog';
        findReplaceDialog.className = 'find-replace-dialog';
        findReplaceDialog.innerHTML = [
            '<h3>Find & Replace</h3>',
            '<label for="findPattern">Find (pattern):</label>',
            '<input type="text" id="findPattern">',
            '<label for="replaceText">Replace with:</label>',
            '<input type="text" id="replaceText">',
            '<label><input type="checkbox" id="useRegex" checked> Use Regular Expression</label>',
            '<label><input type="checkbox" id="caseSensitive" checked> Case Sensitive</label>',
            '<label><input type="checkbox" id="cursorOnlyMode"> Place cursors only</label>',
            '<div class="find-replace-actions">',
            '<button type="button" id="runFindReplace">Replace All</button>',
            '<button type="button" id="hideFindReplace">Cancel</button>',
            '</div>'
        ].join('');
        document.body.appendChild(findReplaceDialog);

        document.getElementById('runFindReplace').addEventListener('click', runFindReplace);
        document.getElementById('hideFindReplace').addEventListener('click', hideFindReplaceDialog);
        document.getElementById('findPattern').addEventListener('keydown', runFindReplaceOnEnter);
        document.getElementById('replaceText').addEventListener('keydown', runFindReplaceOnEnter);
    }

    function showFindReplaceDialog() {
        ensureFindReplaceDialog();
        findReplaceDialog.style.display = 'block';
        document.getElementById('findPattern').focus();
    }

    function hideFindReplaceDialog() {
        ensureFindReplaceDialog();
        findReplaceDialog.style.display = 'none';
    }

    function runFindReplaceOnEnter(event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            runFindReplace();
        }
    }

    function runFindReplace() {
        const findPattern = document.getElementById('findPattern').value;
        const replaceText = document.getElementById('replaceText').value;
        const useRegex = document.getElementById('useRegex').checked;
        const caseSensitive = document.getElementById('caseSensitive').checked;
        const cursorOnlyMode = document.getElementById('cursorOnlyMode').checked;
        if (cursorOnlyMode) {
            addCursorsAtRegex(findPattern, useRegex, caseSensitive);
            hideFindReplaceDialog();
            return;
        }
        replace(findPattern, replaceText, useRegex, caseSensitive);
    }

    function replace(findPattern, replaceText, useRegex = true, caseSensitive = true) {
        if (!findPattern) {
            setStatus('Please enter a pattern to find.');
            return;
        }

        const flags = caseSensitive ? 'g' : 'gi';
        let regex;
        try {
            regex = useRegex ? new RegExp(findPattern, flags) : new RegExp(escapeRegex(findPattern), flags);
        } catch (error) {
            setStatus(`Invalid regular expression: ${error.message}`);
            return;
        }

        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const parent = node.parentElement;
                if (!parent || parent.closest('button, a, textarea, #textPopup, #findReplaceDialog')) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        const replacements = [];

        let node = walker.nextNode();
        while (node) {
            regex.lastIndex = 0;
            if (regex.test(node.textContent || '')) {
                regex.lastIndex = 0;
                replacements.push({ node, newText: node.textContent.replace(regex, replaceText) });
            }
            node = walker.nextNode();
        }

        replacements.forEach(({ node: textNode, newText }) => {
            textNode.textContent = newText;
        });
        hideFindReplaceDialog();
        setStatus(`${replacements.length} node(s) replaced.`);
        scheduleSend();
    }

    function hl(pattern, colid = 1, flags = '') {
        const caseInsensitive = document.getElementById('caseInsensitive');
        const oldCaseInsensitive = caseInsensitive?.checked;
        if (caseInsensitive) caseInsensitive.checked = String(flags || '').includes('i');
        const count = highlightPattern(pattern, Number.parseInt(colid, 10) || 1, flags);
        if (caseInsensitive) caseInsensitive.checked = oldCaseInsensitive;
        setStatus(`hl: highlighted ${count} match${count === 1 ? '' : 'es'}.`);
        scheduleSend();
        return count;
    }

    function showHighlightPopup() {
        showTextPopup(raw => {
            const lines = String(raw || '').split(/\r?\n/);
            const pattern = lines.shift() || '';
            const colid = (lines.shift() || '1').trim();
            const flags = (lines.shift() || '').trim();
            hl(pattern, colid, flags);
        }, 'Highlight: regex, color id, optional flags', '');
    }

    function sub(pattern, replacement, flags = '', firstLine = null, lastLine = null) {
        return substitute(pattern, replacement, flags, firstLine, lastLine);
    }

    function fsub(colid, pattern, replacement, flags = '', firstLine = null, lastLine = null) {
        return filteredSubstitute(colid, pattern, replacement, flags, firstLine, lastLine);
    }

    function showSubstitutePopup() {
        showTextPopup(raw => {
            const lines = String(raw || '').split(/\r?\n/);
            const pattern = lines.shift() || '';
            const replacement = lines.shift() || '';
            const flags = (lines.shift() || '').trim();
            const firstLine = (lines.shift() || '').trim();
            const lastLine = (lines.shift() || '').trim();
            substitute(pattern, replacement, flags, firstLine || null, lastLine || null);
        }, 'Substitute: pattern, replacement, optional flags, first line, last line', '');
    }

    function substitute(pattern, replacement, flags = '', firstLine = null, lastLine = null) {
        if (!pattern) {
            setStatus('sub: pattern is required.');
            return 0;
        }

        let regex;
        try {
            regex = new RegExp(String(pattern), regexFlagsForSubstitution(flags));
        } catch (error) {
            setStatus(`sub: invalid regex: ${error.message}`);
            return 0;
        }

        const text = getPlainTextForIndexing();
        const bounds = lineBoundsForSubstitution(text, firstLine, lastLine);
        if (!bounds) {
            setStatus(`sub: invalid line range ${firstLine}, ${lastLine}.`);
            return 0;
        }

        let count = 0;
        const replacements = collectTextNodeSpansInPlainRange(bounds.start, bounds.end)
            .map(({ node, startOffset, endOffset }) => {
                const original = node.textContent || '';
                const slice = original.slice(startOffset, endOffset);
                regex.lastIndex = 0;
                const updatedSlice = slice.replace(regex, (...args) => {
                    count += 1;
                    return replacementValue(replacement, args);
                });
                return {
                    node,
                    newText: original.slice(0, startOffset) + updatedSlice + original.slice(endOffset)
                };
            });
        if (!count) {
            setStatus('sub: no matches.');
            return 0;
        }

        replacements.forEach(({ node, newText }) => {
            node.textContent = newText;
        });
        hydrateEditorControls(editor);
        setStatus(`sub: replaced ${count} match${count === 1 ? '' : 'es'}.`);
        scheduleSend();
        return count;
    }

    function filteredSubstitute(colid, pattern, replacement, flags = '', firstLine = null, lastLine = null) {
        if (!pattern) {
            setStatus('fsub: pattern is required.');
            return 0;
        }
        const parsedColid = Number.parseInt(colid, 10);
        const highlightClass = `highlight${parsedColid}`;
        if (!/^highlight[1-7]$/.test(highlightClass)) {
            setStatus(`fsub: invalid color id ${colid}.`);
            return 0;
        }
        const highlightColor = normalizeCssColor(colorForHighlighter(parsedColid));

        let regex;
        try {
            regex = new RegExp(String(pattern), regexFlagsForSubstitution(flags));
        } catch (error) {
            setStatus(`fsub: invalid regex: ${error.message}`);
            return 0;
        }

        const lineRange = parseLineRange(firstLine, lastLine);
        if (lineRange === null) {
            setStatus(`fsub: invalid line range ${firstLine}, ${lastLine}.`);
            return 0;
        }

        let count = 0;
        const replacements = collectHighlightedTextNodeSpans(highlightClass, highlightColor, lineRange)
            .map(({ node, startOffset, endOffset }) => {
                const original = node.textContent || '';
                const slice = original.slice(startOffset, endOffset);
                regex.lastIndex = 0;
                const updatedSlice = slice.replace(regex, (...args) => {
                    count += 1;
                    return replacementValue(replacement, args);
                });
                return {
                    node,
                    newText: original.slice(0, startOffset) + updatedSlice + original.slice(endOffset)
                };
            });
        if (!count) {
            setStatus('fsub: no matches.');
            return 0;
        }

        replacements.forEach(({ node, newText }) => {
            node.textContent = newText;
        });
        hydrateEditorControls(editor);
        setStatus(`fsub: replaced ${count} match${count === 1 ? '' : 'es'} inside .${highlightClass}.`);
        scheduleSend();
        return count;
    }

    function regexFlagsForSubstitution(flags) {
        const flagSet = new Set(String(flags || '').replace(/[gs]/g, '').split('').filter(Boolean));
        flagSet.add('g');
        return Array.from(flagSet).join('');
    }

    function parseLineRange(firstLine, lastLine) {
        if (firstLine == null || firstLine === '') {
            return { first: 1, last: Infinity };
        }
        const first = Number.parseInt(firstLine, 10);
        const last = lastLine == null || lastLine === '' ? first : Number.parseInt(lastLine, 10);
        if (!Number.isFinite(first) || !Number.isFinite(last) || first < 1 || last < first) {
            return null;
        }
        return { first, last };
    }

    function collectHighlightedTextNodeSpans(highlightClass, highlightColor, lineRange) {
        const spans = [];
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode(node) {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (node.matches && node.matches('.line-number, .cursor, .cursor-marker, button, textarea, input, select, #textPopup, #findReplaceDialog')) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    return node.tagName && node.tagName.toUpperCase() === 'BR'
                        ? NodeFilter.FILTER_ACCEPT
                        : NodeFilter.FILTER_SKIP;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        let lineNumber = 1;
        let node = walker.nextNode();
        while (node) {
            if (node.nodeType === Node.ELEMENT_NODE && node.tagName.toUpperCase() === 'BR') {
                lineNumber += 1;
            } else if (node.nodeType === Node.TEXT_NODE) {
                const text = node.textContent || '';
                let segmentStart = 0;
                for (let index = 0; index <= text.length; index += 1) {
                    if (index === text.length || text.charAt(index) === '\n') {
                        if (lineNumber >= lineRange.first && lineNumber <= lineRange.last) {
                            const parent = node.parentElement;
                            if (parent && textNodeIsInHighlighter(parent, highlightClass, highlightColor) && segmentStart < index) {
                                spans.push({ node, startOffset: segmentStart, endOffset: index });
                            }
                        }
                        if (index < text.length && text.charAt(index) === '\n') {
                            lineNumber += 1;
                            segmentStart = index + 1;
                        }
                    }
                }
            }
            node = walker.nextNode();
        }
        return spans;
    }

    function textNodeIsInHighlighter(element, highlightClass, highlightColor) {
        let current = element;
        while (current && current !== editor) {
            if (current.classList && current.classList.contains(highlightClass)) {
                return true;
            }
            if (current.nodeType === Node.ELEMENT_NODE) {
                const inlineColor = normalizeCssColor(current.style && current.style.backgroundColor);
                if (inlineColor && inlineColor === highlightColor) {
                    return true;
                }
                const computedColor = normalizeCssColor(window.getComputedStyle(current).backgroundColor);
                if (computedColor && computedColor === highlightColor) {
                    return true;
                }
            }
            current = current.parentElement;
        }
        return false;
    }

    function normalizeCssColor(color) {
        const probe = normalizeCssColor.probe || (normalizeCssColor.probe = document.createElement('span'));
        probe.style.color = '';
        probe.style.color = String(color || '');
        if (!probe.style.color) {
            return '';
        }
        document.body.appendChild(probe);
        const normalized = window.getComputedStyle(probe).color;
        probe.remove();
        return normalized;
    }

    function collectTextNodeSpansInPlainRange(startOffset, endOffset) {
        const spans = [];
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode(node) {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (node.matches && node.matches('.line-number, .cursor, .cursor-marker, button, textarea, input, select, #textPopup, #findReplaceDialog')) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    return node.tagName && node.tagName.toUpperCase() === 'BR'
                        ? NodeFilter.FILTER_ACCEPT
                        : NodeFilter.FILTER_SKIP;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        let total = 0;
        let node = walker.nextNode();
        while (node && total < endOffset) {
            if (node.nodeType === Node.TEXT_NODE) {
                const length = node.textContent.length;
                const nodeStart = total;
                const nodeEnd = total + length;
                if (nodeEnd > startOffset && nodeStart < endOffset) {
                    spans.push({
                        node,
                        startOffset: Math.max(0, startOffset - nodeStart),
                        endOffset: Math.min(length, endOffset - nodeStart)
                    });
                }
                total = nodeEnd;
            } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName.toUpperCase() === 'BR') {
                total += 1;
            }
            node = walker.nextNode();
        }
        return spans;
    }

    function replacementValue(replacement, regexArgs) {
        if (typeof replacement === 'function') {
            return replacement(...regexArgs);
        }
        const match = regexArgs[0] || '';
        const groups = regexArgs.slice(1, -2);
        return String(replacement || '').replace(/\$(\$|&|\d{1,2})/g, (token, ref) => {
            if (ref === '$') return '$';
            if (ref === '&') return match;
            const index = Number.parseInt(ref, 10);
            return groups[index - 1] == null ? '' : groups[index - 1];
        });
    }

    function lineBoundsForSubstitution(text, firstLine, lastLine) {
        const source = String(text || '').replace(/\r\n|\r/g, '\n');
        if (firstLine == null || firstLine === '') {
            return { start: 0, end: source.length };
        }
        const first = Number.parseInt(firstLine, 10);
        const last = lastLine == null || lastLine === '' ? first : Number.parseInt(lastLine, 10);
        if (!Number.isFinite(first) || !Number.isFinite(last) || first < 1 || last < first) {
            return null;
        }

        const lines = source.split('\n');
        if (first > lines.length) {
            return null;
        }
        const safeLast = Math.min(last, lines.length);
        const start = lines.slice(0, first - 1).reduce((sum, line) => sum + line.length + 1, 0);
        const end = lines.slice(0, safeLast).reduce((sum, line, index) => {
            const hasFollowingNewline = index < lines.length - 1;
            return sum + line.length + (hasFollowingNewline ? 1 : 0);
        }, 0);
        return { start, end };
    }

    function escapeRegex(str) {
        return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function addCursorsAtRegex(pattern, useRegex = false, caseSensitive = false) {
        if (!pattern) {
            setStatus('Please enter a pattern for cursor placement.');
            return;
        }

        let regex;
        try {
            regex = useRegex
                ? new RegExp(pattern, `g${caseSensitive ? '' : 'i'}`)
                : new RegExp(escapeRegex(pattern), `g${caseSensitive ? '' : 'i'}`);
        } catch (error) {
            setStatus(`Invalid regular expression: ${error.message}`);
            return;
        }

        clearAllCursors(false);
        const ranges = [];
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const parent = node.parentElement;
                if (!node.nodeValue || !parent || parent.closest('button, a, textarea, #textPopup, #findReplaceDialog')) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        let node = walker.nextNode();
        while (node) {
            regex.lastIndex = 0;
            let match = regex.exec(node.nodeValue || '');
            while (match) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.collapse(true);
                ranges.push(range);
                if (match[0].length === 0) {
                    regex.lastIndex += 1;
                }
                match = regex.exec(node.nodeValue || '');
            }
            node = walker.nextNode();
        }

        ranges.reverse().forEach(range => addCursorAtRange(range));
        setStatus(`${cursors.length} cursor${cursors.length === 1 ? '' : 's'} added for pattern: ${regex}`);
        scheduleSend();
    }

    function quickfixGitHubDiff(root = editor) {
        if (!root || (root !== editor && !editor.contains(root))) return 0;

        // 1. If GitHub pasted a diff table, extract row text/markers per row.
        const rows = Array.from(root.querySelectorAll('tr'));
        let lines = [];

        if (rows.length > 0) {
            lines = rows.map(tr => {
                const marker =
                    tr.querySelector('[data-code-marker]')?.getAttribute('data-code-marker') ||
                    tr.querySelector('.blob-code-marker')?.textContent?.trim() ||
                    '';
                const codeEl =
                    tr.querySelector('.blob-code-inner, .blob-code, td:last-child') || tr;
                const codeText = (codeEl.textContent || '').replace(/\r\n?/g, '\n');
                const cls = (tr.className + ' ' + (codeEl.className || '')).toLowerCase();

                let kind = 'context';
                if (cls.includes('addition') || cls.includes('insert') || marker === '+') {
                    kind = 'add';
                } else if (cls.includes('deletion') || cls.includes('delete') || marker === '-') {
                    kind = 'del';
                } else if (/^@@/.test(codeText.trim()) || cls.includes('hunk') || cls.includes('expand')) {
                    kind = 'hunk';
                }
                return { kind, marker, text: codeText };
            });
        } else {
            // 2. Fallback for non-table / line-div diff pastes.
            const raw = (root.innerText || '').replace(/\r\n?/g, '\n').split('\n');
            const looksLikeDiff = raw.some(l => /^(@@|\+|\-)/.test(l));
            if (!looksLikeDiff) return 0;

            lines = raw.map(text => {
                if (/^@@/.test(text)) return { kind: 'hunk', marker: '', text };
                if (/^\+(?!\+\+)/.test(text)) return { kind: 'add', marker: '+', text };
                if (/^\-(?!\-\-)/.test(text)) return { kind: 'del', marker: '-', text };
                return { kind: 'context', marker: '', text };
            });
        }

        if (!lines.length) return 0;

        saveSnapshot();
        const wrapper = document.createElement('div');
        wrapper.className = 'spectral-healed-diff';
        wrapper.style.cssText = 'font-family:Consolas,"Courier New",monospace;white-space:pre-wrap;';

        for (const line of lines) {
            const div = document.createElement('div');
            if (line.kind === 'add') {
                div.className = 'diffnotes-inserted';
                div.style.backgroundColor = '#aafba2';
            } else if (line.kind === 'del') {
                div.className = 'diffnotes-deleted';
                div.style.backgroundColor = '#fd9f9f';
            } else if (line.kind === 'hunk') {
                div.className = 'diffnotes-separator';
                div.style.color = '#777777';
            }
            div.textContent = line.text;
            wrapper.appendChild(div);
        }

        root.replaceChildren(wrapper);
        clearAllCursors(false);
        savedEditorRange = null;
        hydrateEditorControls(root);
        scheduleSend();
        setStatus(`Healed ${lines.length} diff line(s).`);
        return lines.length;
    }

    function fixGitHubDiffLayout(containerId = "diff-content-parent") {
        const container = document.getElementById(containerId);
        if (!container || !editor.contains(container)) return;

        const colors = {
            addition: "#D0F9CD",
            deletion: "#FFCCCC"
        };

        // 1. Fix line-number columns
        container.querySelectorAll("td.diff-line-number").forEach(td => {
            Object.assign(td.style, {
                whiteSpace: "nowrap",
                minWidth: "55px",
                width: "55px",
                boxSizing: "border-box",
                textAlign: "right",
                paddingLeft: "8px",
                paddingRight: "8px",
                verticalAlign: "top"
            });

            const code = td.querySelector("code");
            if (code) {
                Object.assign(code.style, {
                    whiteSpace: "nowrap",
                    display: "inline-block"
                });
            }
        });

        // 2. Restore table layout
        container.querySelectorAll("table").forEach(table => {
            Object.assign(table.style, {
                tableLayout: "auto",
                borderCollapse: "collapse",
                width: "100%"
            });
        });

        // 3. Keep code and +/- markers aligned
        container.querySelectorAll("td.diff-text-cell").forEach(td => {
            Object.assign(td.style, {
                whiteSpace: "pre",
                verticalAlign: "top",
                overflowWrap: "normal",
                wordBreak: "normal"
            });
        });

        container.querySelectorAll("code.diff-text").forEach(code => {
            Object.assign(code.style, {
                display: "block",
                whiteSpace: "pre",
                overflowWrap: "normal",
                wordBreak: "normal"
            });
        });

        container.querySelectorAll(".diff-text-inner").forEach(el => {
            Object.assign(el.style, {
                display: "inline",
                whiteSpace: "pre",
                overflowWrap: "normal",
                wordBreak: "normal"
            });
        });

        container.querySelectorAll(
            ".diff-text-marker, .diff-line-marker, .diff-code-marker"
        ).forEach(marker => {
            Object.assign(marker.style, {
                display: "inline",
                whiteSpace: "pre",
                verticalAlign: "baseline"
            });
        });

        // 4. Colour additions and deletions
        container.querySelectorAll("tr.diff-line-row").forEach(row => {

            const code = row.querySelector(
                "code.diff-text.addition, code.diff-text.deletion"
            );

            if (!code) return;

            const type = code.classList.contains("addition")
                ? "addition"
                : "deletion";

            const color = colors[type];

            // Colour the entire row, including line-number cells.
            row.querySelectorAll("td.diff-line-number, td.diff-text-cell")
                .forEach(td => {
                    td.style.backgroundColor = color;
                });

            // Colour the marker and code content.
            // Also override any unresolved GitHub CSS variables.
            code.style.backgroundColor = color;

            code.querySelectorAll(".diff-text-marker, .diff-text-inner")
                .forEach(el => {
                    el.style.backgroundColor = color;
                });
        });

        // 5. Allow horizontal scrolling for long source lines
        container.style.overflowX = "auto";
        scheduleSend();
    }

    function sanitizeHtml() {
        editor.innerHTML = postProcessForEmail(editor.innerHTML);
        hydrateEditorControls(editor);
        setStatus('Editor content sanitized.');
        scheduleSend();
    }

    function normalizeEditorDom(root = editor, opts = {}) {
        if (!root) return { removedEmptySpans: 0, unwrappedPlainSpans: 0, mergedSpans: 0 };

        const stats = { removedEmptySpans: 0, unwrappedPlainSpans: 0, mergedSpans: 0 };
        const isInlineTextSpan = span =>
            span.tagName === 'SPAN' &&
            !span.closest('svg') &&
            !span.querySelector('svg, img, picture, audio, video, canvas, object, embed, iframe, button, input, textarea, select, table, [contenteditable]') &&
            getComputedStyle(span).display === 'inline';
        const isInertPlainSpan = span =>
            isInlineTextSpan(span) &&
            span.attributes.length === 0;
        const isMergeableSpan = span =>
            isInlineTextSpan(span) &&
            !span.id &&
            !span.getAttributeNames().some(name => name.startsWith('data-') || name.startsWith('on')) &&
            span.getAttributeNames().every(name => name === 'class' || name === 'style');
        const sameSpanPresentation = (a, b) =>
            a.className === b.className &&
            (a.getAttribute('style') || '') === (b.getAttribute('style') || '');

        root.normalize();

        root.querySelectorAll('span').forEach(span => {
            if (!span.parentNode) return;
            if (isInertPlainSpan(span)) {
                if (span.childNodes.length === 0) {
                    span.remove();
                    stats.removedEmptySpans++;
                } else {
                    span.replaceWith(...span.childNodes);
                    stats.unwrappedPlainSpans++;
                }
            }
        });

        root.normalize();

        Array.from(root.querySelectorAll('span')).reverse().forEach(span => {
            if (!span.parentNode || !isMergeableSpan(span)) return;

            let next = span.nextSibling;
            while (next && next.nodeType === Node.TEXT_NODE && next.nodeValue === '') {
                const empty = next;
                next = next.nextSibling;
                empty.remove();
            }

            if (next && next.nodeType === Node.ELEMENT_NODE && isMergeableSpan(next) && sameSpanPresentation(span, next)) {
                while (next.firstChild) {
                    span.appendChild(next.firstChild);
                }
                next.remove();
                stats.mergedSpans++;
            }
        });

        root.normalize();

        if (!opts.quiet) {
            setStatus(`Normalized editor DOM: removed ${stats.removedEmptySpans} empty span(s), unwrapped ${stats.unwrappedPlainSpans}, merged ${stats.mergedSpans}.`);
            scheduleSend();
        }
        return stats;
    }

    function removeSpansWithClass(className) {
        const spans = Array.from(editor.querySelectorAll(`span.${CSS.escape(String(className || ''))}`));
        spans.forEach(span => {
            const parent = span.parentNode;
            while (span.firstChild) {
                parent.insertBefore(span.firstChild, span);
            }
            parent.removeChild(span);
        });
        setStatus(`Removed ${spans.length} span${spans.length === 1 ? '' : 's'} with class "${className}".`);
        scheduleSend();
    }

    function removeSpanContentsForClass(className) {
        const spans = Array.from(editor.querySelectorAll(`span.${CSS.escape(String(className || ''))}`));
        spans.forEach(span => span.remove());
        setStatus(`Removed ${spans.length} span${spans.length === 1 ? '' : 's'} with class "${className}" and their contents.`);
        scheduleSend();
    }

    function removeEmptyLinesFromEditor() {
        let removed = 0;
        Array.from(editor.childNodes).forEach(node => {
            if (isVisiblyEmptyNode(node)) {
                node.remove();
                removed += 1;
            }
        });
        setStatus(`Removed ${removed} visibly empty top-level node${removed === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function delete_empty_lines() {
        const html = editor.innerHTML;
        const lines = String(html || '').split(/(<br\s*\/?>|\n)/i);
        const output = [];
        let removed = 0;
        for (let i = 0; i < lines.length; i += 1) {
            const part = lines[i];
            if (/^(<br\s*\/?>|\n)$/i.test(part)) {
                output.push(part);
                continue;
            }
            const probe = document.createElement('div');
            probe.innerHTML = part;
            if (lineHtmlIsEmpty(probe)) {
                removed += 1;
                if (output.length && /^(<br\s*\/?>|\n)$/i.test(output[output.length - 1])) {
                    output.pop();
                }
            } else {
                output.push(part);
            }
        }
        editor.innerHTML = output.join('');
        hydrateEditorControls(editor);
        setStatus(`delete_empty_lines: removed ${removed} empty line${removed === 1 ? '' : 's'}.`);
        scheduleSend();
        return removed;
    }

    function deleteEmptyLines() {
        return delete_empty_lines();
    }

    function lineHtmlIsEmpty(container) {
        if (container.querySelector('img, svg, video, audio, canvas, iframe, button, input, select, textarea, table')) {
            return false;
        }
        return (container.textContent || '')
            .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
            .trim() === '';
    }

    function isVisiblyEmptyNode(node) {
        if (!node) {
            return true;
        }
        if (node.nodeType === Node.TEXT_NODE) {
            return node.textContent.trim() === '';
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
            return (node.innerText || node.textContent || '').trim() === '';
        }
        return false;
    }

    function flattenParagraphsInEditor() {
        const paragraphs = Array.from(editor.querySelectorAll('p'));
        paragraphs.forEach(paragraph => {
            const span = document.createElement('span');
            while (paragraph.firstChild) {
                span.appendChild(paragraph.firstChild);
            }
            span.appendChild(document.createElement('br'));
            paragraph.replaceWith(span);
        });
        hydrateEditorControls(editor);
        setStatus(`Flattened ${paragraphs.length} paragraph${paragraphs.length === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function removeListFormattingNewlines() {
        editor.innerHTML = editor.innerHTML
            .replace(/(<li[^>]*>)\s+/gi, '$1')
            .replace(/(<[ou]l[^>]*>)\s+/gi, '$1')
            .replace(/\s+<\/li>/gi, '</li>')
            .replace(/\s+<\/ol>/gi, '</ol>')
            .replace(/\s+<\/ul>/gi, '</ul>');
        hydrateEditorControls(editor);
        setStatus('Cleaned whitespace inside and around list elements.');
        scheduleSend();
    }

    function removeAllAnnotations() {
        const annotations = Array.from(editor.querySelectorAll('annotation, comment'));
        annotations.forEach(node => node.remove());
        setStatus(`Removed ${annotations.length} annotation element${annotations.length === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function removeAllButtonsFromEditor() {
        const buttons = Array.from(editor.querySelectorAll('button'));
        buttons.forEach(button => button.remove());
        setStatus(`Removed ${buttons.length} button${buttons.length === 1 ? '' : 's'} from the editor.`);
        scheduleSend();
    }

    function instrjava(startId = 1000) {
      if (!Number.isSafeInteger(startId)) throw new TypeError('Expected an integer starting probe id.');
      let src = getPlainTextForIndexing();

      // Insert import after leading package (if any), once
      if (!/^\s*import\s+com\.mprewriter\.utils\.\*\s*;/m.test(src)) {
        const pkgMatch = src.match(/^\s*package\s+[^;]+;\s*/m);
        if (pkgMatch && pkgMatch.index === 0) {
          src = src.slice(0, pkgMatch[0].length) + "import com.mprewriter.utils.*;\n" + src.slice(pkgMatch[0].length);
        }
      }

      let i = 0, n = src.length;
      let out = '';
      let loc = startId;
      let inserted = 0;

      // simple states
      let inSL = false, inML = false, inSQ = false, inDQ = false, inChar = false, esc = false;

      // helpers
      function isWS(ch) { return /\s/.test(ch); }
      function rightUnsafeLookahead(idx) {
        // look at next non-space chunk
        let j = idx;
        while (j < n && /\s/.test(src[j])) j++;
        // unsafe: starts with digit, quote, }, "mprewriter", "super(", "this("
        if (j < n && /[0-9"}']/.test(src[j])) return true;
        if (src.slice(j, j+10) === 'mprewriter') return true;
        if (/^super\s*\(/.test(src.slice(j))) return true;
        if (/^this\s*\(/.test(src.slice(j))) return true;
        return false;
      }
      function lastBoundaryBefore(idx) {
        // last of start, ';', '{', '}', or a newline that likely delimits a label
        let k = idx - 1, best = 0;
        for (; k >= 0; k--) {
          const c = src[k];
          if (c === ';' || c === '{' || c === '}' || c === '\n') { best = k + 1; break; }
        }
        return best;
      }
      function isSkippableBlockOpener(segment) {
        // if the segment (from last boundary to '{') contains class|enum|interface|switch before the brace
        // ignore parens content roughly
        const s = segment.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, ' '); // strip comments
        return /\b(class|enum|interface|switch)\b[\s\S]*\{$/.test(s);
      }
      function isCaseOrDefaultLabel(lineStartIdx, colonIdx) {
        const seg = src.slice(lineStartIdx, colonIdx);
        // remove comments
        const s = seg.replace(/\/\/.*$/m, '').replace(/\/\*[\s\S]*?\*\//g, '');
        return /\bcase\b[\s\S]*$/.test(s) || /\bdefault\b\s*$/.test(s);
      }

      while (i < n) {
        const ch = src[i], next = src[i+1];

        // handle comment/string states
        if (inSL) {
          out += ch;
          if (ch === '\n') inSL = false;
          i++; continue;
        }
        if (inML) {
          out += ch;
          if (ch === '*' && next === '/') { out += next; i += 2; inML = false; continue; }
          i++; continue;
        }
        if (inSQ) {
          out += ch;
          if (!esc && ch === "'") inSQ = false;
          esc = ch === '\\' && !esc;
          i++; continue;
        }
        if (inDQ) {
          out += ch;
          if (!esc && ch === '"') inDQ = false;
          esc = ch === '\\' && !esc;
          i++; continue;
        }

        // enter states
        if (ch === '/' && next === '/') { out += ch + next; i += 2; inSL = true; continue; }
        if (ch === '/' && next === '*') { out += ch + next; i += 2; inML = true; continue; }
        if (ch === "'") { out += ch; inSQ = true; esc = false; i++; continue; }
        if (ch === '"') { out += ch; inDQ = true; esc = false; i++; continue; }

        // CASE/DEFAULT labels: instrument after colon
        if (ch === ':') {
          const lineStart = lastBoundaryBefore(i);
          if (isCaseOrDefaultLabel(lineStart, i) && !rightUnsafeLookahead(i + 1)) {
            out += ch + 'mprewriter.scope_START(' + (loc++) + ');';
            inserted++;
            i++; continue;
          }
        }

        // Block openers: instrument after '{' if not class/enum/interface/switch
        if (ch === '{') {
          const start = lastBoundaryBefore(i);
          const segment = src.slice(start, i + 1); // include '{'
          if (!isSkippableBlockOpener(segment) && !rightUnsafeLookahead(i + 1)) {
            out += ch + 'mprewriter.scope_START(' + (loc++) + ');';
            inserted++;
            i++; continue;
          }
        }

        // default copy
        out += ch;
        i++;
      }

      // write back
      saveSnapshot();
      clearAllCursors(false);
      editor.innerHTML = textToSpectralHtml(out);
      lineNumbersShown = false;
      savedEditorRange = null;
      scheduleSend();
      return { inserted, lastId: loc - 1 };
    }

    function cleanInstrumentation() {
        const result = cleanInstrumentationHtml(editor.innerHTML);
        editor.innerHTML = result.html;
        hydrateEditorControls(editor);
        setStatus(`Removed ${result.removed} probe call${result.removed === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function tidyBlankLines() {
        editor.innerHTML = tidyBlankLinesHtml(editor.innerHTML);
        hydrateEditorControls(editor);
        setStatus('Collapsed excessive blank lines.');
        scheduleSend();
    }

    function tidyBlankLinesHtml(html) {
        return String(html || '').replace(/((?:<br\s*\/?>|\r?\n)[ \t]*){3,}/gi, '<br><br>');
    }

    function computeLineBlockRange(text, offset, count = 1) {
        const source = String(text || '').replace(/\r\n|\r/g, '\n');
        const safeOffset = Math.max(0, Math.min(Number.parseInt(offset, 10) || 0, source.length));
        const lineCount = Math.max(1, Number.parseInt(count, 10) || 1);
        let start = source.lastIndexOf('\n', Math.max(0, safeOffset - 1)) + 1;
        if (safeOffset === source.length && source.endsWith('\n') && source.length > 0) {
            start = source.lastIndexOf('\n', source.length - 2) + 1;
        }

        let end = start;
        for (let index = 0; index < lineCount; index += 1) {
            const nextBreak = source.indexOf('\n', end);
            if (nextBreak < 0) {
                end = source.length;
                break;
            }
            end = nextBreak + 1;
        }

        return {
            start,
            end,
            text: source.slice(start, end),
            lineCount
        };
    }

    function cleanInstrumentationHtml(html) {
        let removed = 0;
        const sep = '(?:\\s|<[^>]*>)*';
        const probePattern = new RegExp(
            '\\bmprewriter' + sep + '\\.' + sep + 'scope_START' + sep + '\\(' + sep + '\\d+' + sep + '\\)' + sep + ';' + sep,
            'gi'
        );
        let cleaned = String(html || '').replace(probePattern, match => {
            removed += 1;
            if (/<br\s*\/?>/i.test(match)) {
                return '<br>';
            }
            const newline = match.match(/\r?\n/);
            return newline ? newline[0] : '';
        });

        cleaned = cleaned.replace(/((?:<br\s*\/?>|\r?\n)[ \t]*){3,}/gi, '<br><br>');
        return { html: cleaned, removed };
    }

    function protectSvgBlocksForStringProcessing(html) {
        const holder = document.createElement('div');
        holder.innerHTML = String(html || '');
        const svgBlocks = [];

        holder.querySelectorAll('svg').forEach((svg, index) => {
            const token = `SPECTRAL_SVG_PLACEHOLDER_${index}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
            svgBlocks.push({ token, html: svg.outerHTML });
            svg.replaceWith(document.createTextNode(token));
        });

        return { html: holder.innerHTML, svgBlocks };
    }

    function restoreSvgBlocksAfterStringProcessing(html, svgBlocks) {
        let restored = String(html || '');
        svgBlocks.forEach(({ token, html: svgHtml }) => {
            restored = restored.split(token).join(svgHtml);
        });
        return restored;
    }

    function postProcessForEmail(html) {
        const protectedHtml = protectSvgBlocksForStringProcessing(html);
        const lines = protectedHtml.html.split(/(<[A-Za-z][^>]*>)|(\n)/i);
        let output = '';

        lines.forEach(part => {
            if (part === undefined) {
                return;
            }
            if (/(^<br\s*\/?>$)|(^\n$)/i.test(part)) {
                output += '<br>';
            } else {
                output += part.replace(/^\s+/, match =>
                    match.replace(/ /g, '&nbsp;').replace(/\t/g, '&nbsp;&nbsp;&nbsp;&nbsp;')
                );
            }
        });

        return restoreSvgBlocksAfterStringProcessing(output, protectedHtml.svgBlocks);
    }

    function showMultiRegexHighlightPopup() {
        const example = [
            "# One regex per line; optional color index like '3:' or '@3'",
            'TODO',
            '3: \\bclass\\b\\s+\\w+',
            '/function\\s+\\w+/i @5',
            ''
        ].join('\n');
        const prefill = loadLastMultiRegexText() || example;

        showTextPopup(text => {
            if (!text) {
                setStatus('No patterns supplied.');
                return;
            }
            saveLastMultiRegexText(text);
            runMultiRegexHighlight(text);
        }, 'Multi-Regex Highlight (one per line)', prefill);
    }

    function loadLastMultiRegexText() {
        try {
            return window.localStorage.getItem('multiRegexHighlight.last') || '';
        } catch (error) {
            return '';
        }
    }

    function saveLastMultiRegexText(text) {
        try {
            window.localStorage.setItem('multiRegexHighlight.last', text || '');
        } catch (error) {
            // localStorage is optional in webview contexts.
        }
    }

    function runMultiRegexHighlight(raw) {
        const lines = String(raw || '').split(/\r?\n/);
        let assigned = 1;
        let patternCount = 0;
        let matchCount = 0;

        function nextColId() {
            if (assigned <= 7) {
                const id = assigned;
                assigned += 1;
                return id;
            }
            return 0;
        }

        lines.forEach(line => {
            const parsed = parseMultiRegexLine(line, nextColId);
            if (!parsed) {
                return;
            }
            patternCount += 1;
            if (parsed.colid >= 1 && parsed.colid <= 7) {
                const searchBox = document.getElementById(`searchBox${parsed.colid}`);
                if (searchBox) {
                    searchBox.value = parsed.pattern;
                }
            }
            matchCount += highlightPattern(parsed.pattern, parsed.colid, parsed.flags);
        });

        setStatus(`Multi-Regex: highlighted ${matchCount} match${matchCount === 1 ? '' : 'es'} from ${patternCount} pattern${patternCount === 1 ? '' : 's'}.`);
        scheduleSend();
    }

    function parseMultiRegexLine(line, nextColId) {
        let source = String(line || '').trim();
        if (!source || source.startsWith('#')) {
            return null;
        }

        let explicitCol = null;
        const prefixMatch = source.match(/^([1-7])\s*:\s*(.*)$/);
        if (prefixMatch) {
            explicitCol = Number(prefixMatch[1]);
            source = prefixMatch[2].trim();
        }

        let tailCol = null;
        const tailMatch = source.match(/\s@([1-7])\s*$/);
        if (tailMatch) {
            tailCol = Number(tailMatch[1]);
            source = source.replace(/\s@([1-7])\s*$/, '').trim();
        }

        let pattern = source;
        let flags = '';
        const jsStyle = source.match(/^\/(.+)\/([gimuyds]*)$/);
        if (jsStyle) {
            pattern = jsStyle[1];
            flags = jsStyle[2] || '';
        }

        return {
            pattern,
            flags,
            colid: explicitCol || tailCol || nextColId()
        };
    }

    function insertDownloadLinkAtSavedRange() {
        const selectedLabel = savedEditorRange ? savedEditorRange.toString().trim() : getSelectedTextInsideEditor().trim();
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.style.display = 'none';

        fileInput.addEventListener('change', function () {
            const file = fileInput.files && fileInput.files[0];
            if (!file) {
                return;
            }

            const reader = new FileReader();
            reader.onload = function (event) {
                const dataURL = event.target.result;
                const link = document.createElement('a');
                link.href = dataURL;
                link.download = file.name;
                link.className = 'spectral-attachment';
                link.textContent = selectedLabel || `📎${file.name}`;

                insertNodeAtSelection(link);
                setStatus(`Inserted download link for ${file.name}`);
            };
            reader.readAsDataURL(file);
        }, { once: true });

        document.body.appendChild(fileInput);
        fileInput.click();
        document.body.removeChild(fileInput);
    }

    function firstHalfBoldWords(root) {
        boldHalfOfWords(root, 'first');
    }

    function secondHalfBoldWords(root) {
        boldHalfOfWords(root, 'second');
    }

    function boldHalfOfWords(root, half) {
        Array.from(root.childNodes).forEach(processNode);

        function processNode(node) {
            if (node.nodeType === Node.TEXT_NODE) {
                const words = node.textContent.split(/(\s+)/);
                const fragment = document.createDocumentFragment();

                words.forEach(word => {
                    if (word.trim().length > 3) {
                        const halfIndex = half === 'first' ? Math.ceil(word.length / 2) : Math.floor(word.length / 2);
                        const firstHalf = word.slice(0, halfIndex);
                        const secondHalf = word.slice(halfIndex);
                        if (half === 'first') {
                            fragment.appendChild(strongText(firstHalf));
                            fragment.appendChild(document.createTextNode(secondHalf));
                        } else {
                            fragment.appendChild(document.createTextNode(firstHalf));
                            fragment.appendChild(strongText(secondHalf));
                        }
                    } else {
                        fragment.appendChild(document.createTextNode(word));
                    }
                });

                node.replaceWith(fragment);
            } else if (node.nodeType === Node.ELEMENT_NODE && !node.closest('button, a, textarea, #textPopup')) {
                Array.from(node.childNodes).forEach(processNode);
            }
        }
    }

    function strongText(value) {
        const strong = document.createElement('strong');
        strong.textContent = value;
        return strong;
    }

    function getSelectedTextInsideEditor() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) {
            return '';
        }
        const range = selection.getRangeAt(0);
        if (!editor.contains(range.commonAncestorContainer)) {
            return '';
        }
        return selection.toString();
    }

    function getLegacyNoteMessageFromOnclick(btn) {
        const onclick = btn?.getAttribute('onclick') || '';
        const match = onclick.match(/showText\s*\(\s*([`'"])([\s\S]*?)\1/);
        if (!match) return null;

        try {
            atob(match[2]);
            return match[2];
        } catch (_) {
            return null;
        }
    }

    function hydrateEditorControls(root) {
        root.querySelectorAll('button[onclick*="showText"]').forEach(button => {
            const encoded = getLegacyNoteMessageFromOnclick(button);
            if (encoded == null) return;
            button.classList.add('note-button');
            button.dataset.message = encoded;
            button.removeAttribute('onclick');
        });
        root.querySelectorAll('.note-button').forEach(button => {
            button.textContent = 'N';
            button.removeAttribute('onclick');
            button.removeEventListener('click', noteButtonClickHandler);
            button.addEventListener('click', noteButtonClickHandler);
        });
        root.querySelectorAll('a[onclick], area[onclick]').forEach(anchor => {
            const onclick = anchor.getAttribute('onclick') || '';
            const match = onclick.match(/selectText\(['"]([^'"]+)['"]\)/);
            if (match) {
                anchor.setAttribute('data-select-id', match[1]);
                anchor.removeAttribute('onclick');
            }
        });
        root.querySelectorAll('a[data-select-id], area[data-select-id]').forEach(anchor => {
            anchor.removeEventListener('click', internalLinkClickHandler);
            anchor.addEventListener('click', internalLinkClickHandler);
        });
        root.querySelectorAll('.image-button-reveal').forEach(button => {
            button.removeAttribute('onclick');
            button.removeEventListener('click', revealImageClick);
            button.addEventListener('click', revealImageClick);
        });
    }

    function revealImageClick(event) {
        showImageFromButton(event.currentTarget);
    }

    function slideTemplate(n, opts = {}) {
      if (!Number.isInteger(n) || n < 1) {
        throw new Error('slideTemplate: n must be a positive integer');
      }

      const targetSel   = opts.target || '#editor';
      const replace     = opts.replace !== false; // default true
      const titlePrefix = opts.titlePrefix || 'Slide ';
      const topLabel    = opts.topLabel || 'TOP';

      const root = document.querySelector(targetSel);
      if (!root || !editor.contains(root)) throw new Error(`slideTemplate: cannot find ${targetSel}`);

      // Random ID generator with collision-avoidance
      const seen = new Set();
      function randId(len = 14) {
        const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        let s = '';
        for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
        return s;
      }
      function uniqId() {
        let id;
        do { id = randId(); } while (seen.has(id) || document.getElementById(id));
        seen.add(id);
        return id;
      }

      // Build IDs: one for TOP + one per slide
      const topId = uniqId();
      const slideIds = Array.from({ length: n }, () => uniqId());

      // Helper to create a spacer line like your sample
      const spacer = () => '<pre><span></span> </pre>';

      // Compose HTML
      let html = '';

      // TOP anchor
      html += `</pre><span id=${topId}><pre>${escapeHtml(topLabel)}</pre></span>${spacer()}\n`;

      // Slides
      for (let i = 0; i < n; i++) {
        const thisId = slideIds[i];
        const prevId = i > 0 ? slideIds[i - 1] : null;
        const nextId = i < n - 1 ? slideIds[i + 1] : null;

        // Slide header
        html += `\n</pre><span id=${thisId}><pre>${escapeHtml(titlePrefix + (i + 1))}</pre></span>${spacer()}`;

        // Links row(s): prev (if any), next (if any), top (always)
        if (prevId) {
          html += ` <a href=#${prevId} data-select-id="${prevId}">prev</a>${spacer()}`;
        }
        if (nextId) {
          html += ` <a href=#${nextId} data-select-id="${nextId}">next</a>${spacer()}`;
        }
        html += ` <a href=#${topId} data-select-id="${topId}">top</a>${spacer()}\n`;
        html += "<br/><br/><br/>\n"
      }

      // Insert into editor
      if (replace) {
        saveSnapshot();
        clearAllCursors(false);
        root.innerHTML = html;
      } else {
        // Append in a block to avoid messing with current selection one node at a time
        const div = document.createElement('div');
        div.innerHTML = html;
        while (div.firstChild) root.appendChild(div.firstChild);
      }

      hydrateEditorControls(root);
      scheduleSend();
      return html;

      // --- helpers ---
      function escapeHtml(s) {
        return String(s)
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;');
      }
    }

    function wrapSvgTextSelection(range, tag, attributes) {
        const svgNamespace = 'http://www.w3.org/2000/svg';
        const container = range.commonAncestorContainer;
        const element = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
        if (!element.closest('svg') && !element.querySelector('svg')) return undefined;

        const parts = [];
        const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            if (node.parentElement.namespaceURI !== svgNamespace || !node.parentElement.closest('text') ||
                !range.intersectsNode(node)) continue;
            const start = node === range.startContainer ? range.startOffset : 0;
            const end = node === range.endContainer ? range.endOffset : node.length;
            if (start < end) parts.push({ node, start, end });
        }
        if (!parts.length && !element.closest('svg')) return undefined;

        // Keep the SVG text and positioning attributes on their existing ancestors.
        // Multiple fragments share a target id but only the first has the SVG id.
        const textElement = parts[0]?.node.parentElement.closest('text');
        if (!textElement || parts.some(part => part.node.parentElement.closest('text') !== textElement)
            || parts.map(part => part.node.data.slice(part.start, part.end)).join('') !== range.toString()) {
            setStatus('Select text within one SVG text label.');
            return null;
        }
        if (tag === 'a' && parts.some(part => part.node.parentElement.closest('a'))) {
            setStatus('The selected SVG text already contains a hyperlink.');
            return null;
        }

        const wrappers = [];
        for (const [index, part] of parts.entries()) {
            const wrapper = document.createElementNS(svgNamespace, tag);
            for (const [name, value] of Object.entries(attributes)) {
                if (name !== 'id' || index === 0) wrapper.setAttribute(name, value);
            }
            if (tag === 'tspan') wrapper.setAttribute('data-spectral-link-target', attributes.id);
            if (tag === 'a') {
                wrapper.setAttribute('text-decoration', 'underline');
                wrapper.style.cursor = 'pointer';
            }
            const segment = document.createRange();
            segment.setStart(part.node, part.start);
            segment.setEnd(part.node, part.end);
            segment.surroundContents(wrapper);
            wrappers.push(wrapper);
        }
        return wrappers;
    }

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

    function target(optionalId) {
        if (!savedEditorRange) {
            setStatus('No selection saved to mark as target.');
            return;
        }

        const range = savedEditorRange.cloneRange();
        if (range.collapsed) {
            setStatus('No selected text to mark as target.');
            return;
        }

        const id = optionalId || generateRandomId();
        const svgTargets = wrapSvgTextSelection(range, 'tspan', { id });
        if (svgTargets === null) return;
        if (svgTargets) {
            lastTargetId = id;
            setStatus(`Target set with id: ${id}`);
            scheduleSend();
            return;
        }
        const span = document.createElement('span');
        span.id = id;
        span.textContent = range.toString();

        range.deleteContents();
        range.insertNode(span);
        lastTargetId = id;
        setStatus(`Target set with id: ${id}`);
        scheduleSend();
    }

    let pendingImageMap = null;

    function addImageMapLink2(targetId = lastTargetId) {
        if (!targetId || !editor.contains(document.getElementById(targetId))) {
            setStatus('Set a target before linking part of an image.');
            return;
        }
        if (pendingImageMap) pendingImageMap.abort();
        svgPicker?.abort();
        const session = new AbortController();
        pendingImageMap = session;
        const previousCursor = editor.style.cursor;
        editor.style.cursor = 'crosshair';
        let first = null;
        session.signal.addEventListener('abort', () => {
            pendingImageMap = null;
            editor.style.cursor = previousCursor;
        }, { once: true });
        window.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                session.abort();
                setStatus('Image link cancelled.');
            }
        }, { capture: true, signal: session.signal });
        editor.addEventListener('click', event => {
            event.preventDefault();
            event.stopImmediatePropagation();
            const img = event.target.closest('img');
            if (!img || (first && first.img !== img)) {
                setStatus('Pick both corners on the same image.');
                return;
            }
            const rect = img.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const x = (event.clientX - rect.left) / rect.width;
            const y = (event.clientY - rect.top) / rect.height;
            if (!first) {
                first = { img, x, y };
                setStatus('Pick the opposite corner. Escape cancels.');
                return;
            }
            const name = img.useMap.slice(1) || generateRandomId();
            let map = Array.from(editor.querySelectorAll('map')).find(item => item.name === name);
            if (!map) {
                map = document.createElement('map');
                map.name = name;
                img.after(map);
                img.useMap = '#' + name;
            }
            const area = document.createElement('area');
            area.shape = 'rect';
            area.dataset.norm = [Math.min(x, first.x), Math.min(y, first.y), Math.max(x, first.x), Math.max(y, first.y)].join(',');
            area.dataset.selectId = targetId;
            area.href = '#' + encodeURIComponent(targetId);
            area.alt = 'Go to ' + targetId;
            map.appendChild(area);
            syncImageMapFor(img);
            area.addEventListener('click', internalLinkClickHandler);
            session.abort();
            scheduleSend();
            setStatus('Image link added.');
        }, { capture: true, signal: session.signal });
        setStatus('Pick the first corner on the image. Escape cancels.');
        return () => session.abort();
    }

    function syncImageMapFor(img) {
        if (!img.useMap) return;
        const map = Array.from(editor.querySelectorAll('map')).find(item => '#' + item.name === img.useMap);
        if (!map || !img.clientWidth || !img.clientHeight) return;
        map.querySelectorAll('area[data-norm]').forEach(area => {
            const coords = area.dataset.norm.split(',').map(Number);
            if (coords.length === 4 && coords.every(Number.isFinite)) {
                area.coords = coords.map((v, i) => Math.round(v * (i % 2 ? img.clientHeight : img.clientWidth))).join(',');
            }
        });
    }

    window.addEventListener('resize', () => editor.querySelectorAll('img[usemap]').forEach(syncImageMapFor));
    editor.addEventListener('load', event => {
        if (event.target.matches?.('img[usemap]')) syncImageMapFor(event.target);
    }, true);

    function link(optionalId) {
        const range = getInsertionRange();
        if (!range || range.collapsed) {
            return addImageMapLink2(optionalId || lastTargetId);
        }

        const targetId = optionalId || lastTargetId;
        if (!targetId) {
            setStatus('No target ID available to link to.');
            return;
        }

        const svgLinks = wrapSvgTextSelection(range, 'a', { href: `#${targetId}`, 'data-select-id': targetId });
        if (svgLinks === null) return;
        if (svgLinks) {
            svgLinks.forEach(anchor => anchor.addEventListener('click', internalLinkClickHandler));
            setStatus(`Link created to target id: ${targetId}`);
            scheduleSend();
            return;
        }
        const anchor = document.createElement('a');
        anchor.href = `#${targetId}`;
        anchor.setAttribute('data-select-id', targetId);
        anchor.textContent = range.toString();
        anchor.addEventListener('click', internalLinkClickHandler);

        range.deleteContents();
        range.insertNode(anchor);
        setStatus(`Link created to target id: ${targetId}`);
        scheduleSend();
    }

    function xlink(optionalUrl) {
        if (!savedEditorRange || savedEditorRange.collapsed) {
            setStatus('No selection saved to create external link.');
            return;
        }

        const insertExternalLink = url => {
            if (!url) {
                setStatus('No URL provided.');
                return;
            }

            const range = savedEditorRange.cloneRange();
            const svgLinks = wrapSvgTextSelection(range, 'a', { href: url, target: '_blank', rel: 'noopener noreferrer' });
            if (svgLinks === null) return;
            if (svgLinks) {
                setStatus(`External link created to: ${url}`);
                scheduleSend();
                return;
            }
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.target = '_blank';
            anchor.rel = 'noopener noreferrer';
            anchor.textContent = range.toString();

            range.deleteContents();
            range.insertNode(anchor);
            setStatus(`External link created to: ${url}`);
            scheduleSend();
        };

        if (optionalUrl) {
            insertExternalLink(optionalUrl);
        } else {
            showTextPopup(insertExternalLink, 'Enter URL:', 'https://');
        }
    }

    function internalLinkClickHandler(event) {
        event.preventDefault();
        const targetId = event.currentTarget.getAttribute('data-select-id');
        selectText(targetId);
    }

    function selectText(containerid) {
        const element = document.getElementById(containerid);
        if (!element) {
            setStatus(`Target not found: ${containerid}`);
            return;
        }

        const range = document.createRange();
        selectLinkTargetRange(range, element);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
        savedEditorRange = range.cloneRange();
        setStatus(`Selected target: ${containerid}`);
    }

    function generateRandomId(length = 12) {
        const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        let id = '';
        for (let i = 0; i < length; i += 1) {
            id += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return `edz${id}`;
    }

    function handleEditorDoubleClick(event) {
        const word = getDoubleClickHighlightText(event);
        if (!word) {
            return;
        }

        const count = highlightRegexRobust(word, 0, false);
        if (count > 0) {
            setStatus(`${count} occurrence${count === 1 ? '' : 's'} highlighted for "${word}"`);
            scheduleSend();
        }
    }

    const doubleClickTokenOptionIds = [
        'doubleClickMultiwordMode', 'doubleClickPunctuationTokenMode', 'doubleClickHyphenatedMode'
    ];

    function wordbridge(characters = '') {
        if (typeof characters !== 'string') {
            throw new TypeError('wordbridge expects a string of connector characters.');
        }
        doubleClickWordBridge = characters;
        doubleClickTokenOptionIds.forEach(id => {
            const option = document.getElementById(id);
            if (option) option.checked = false;
        });
        const message = characters.length
            ? 'Double-click word connectors: ' + JSON.stringify(characters)
            : 'Double-click words: alphanumeric and underscore only.';
        setStatus(message);
        return message;
    }

    doubleClickTokenOptionIds.forEach(id => {
        document.getElementById(id)?.addEventListener('change', () => {
            doubleClickWordBridge = null;
        });
    });

    function getDoubleClickHighlightText(event) {
        const selected = getSelectedTextInsideEditor().trim();
        const multiwordMode = document.getElementById('doubleClickMultiwordMode')?.checked;
        const punctuationTokenMode = document.getElementById('doubleClickPunctuationTokenMode')?.checked;
        const hyphenatedMode = document.getElementById('doubleClickHyphenatedMode')?.checked;
        if (doubleClickWordBridge === null && !multiwordMode && !punctuationTokenMode && !hyphenatedMode) {
            return selected;
        }

        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
        const textNode = getTextNodeForDoubleClickRange(range, event);
        if (!textNode) {
            return selected;
        }

        const offset = getDoubleClickTextOffset(textNode, range);
        let expanded = '';
        if (doubleClickWordBridge !== null) {
            expanded = getTokenSequenceAtTextOffset(textNode.nodeValue || '', offset, 'custom');
        } else if (multiwordMode) {
            expanded = getTokenSequenceAtTextOffset(textNode.nodeValue || '', offset, 'phrase');
        } else if (punctuationTokenMode) {
            expanded = getTokenSequenceAtTextOffset(textNode.nodeValue || '', offset, 'punctuation');
        } else {
            expanded = getTokenSequenceAtTextOffset(textNode.nodeValue || '', offset, 'hyphen');
        }
        return expanded || selected;
    }

    function getTextNodeForDoubleClickRange(range, event) {
        if (range) {
            if (range.startContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
                return range.startContainer;
            }
            if (range.commonAncestorContainer && range.commonAncestorContainer.nodeType === Node.TEXT_NODE) {
                return range.commonAncestorContainer;
            }
        }
        if (event?.target?.nodeType === Node.TEXT_NODE) {
            return event.target;
        }
        if (event?.target) {
            const walker = document.createTreeWalker(event.target, NodeFilter.SHOW_TEXT);
            return walker.nextNode();
        }
        return null;
    }

    function getDoubleClickTextOffset(textNode, range) {
        if (!range) return 0;
        if (range.startContainer === textNode) return range.startOffset;
        if (range.endContainer === textNode) return Math.max(0, range.endOffset - 1);
        return 0;
    }

    function getTokenSequenceAtTextOffset(text, offset, mode) {
        const source = String(text || '');
        if (!source) return '';
        const safeOffset = Math.max(0, Math.min(offset, Math.max(0, source.length - 1)));
        const connectors = mode === 'custom' ? doubleClickWordBridge
            : mode === 'phrase' ? ' -'
            : mode === 'punctuation' ? '-.,/:+*&' : '-';
        // Hex escapes keep supplied characters literal inside the character class.
        const connectorClass = Array.from(new Set((connectors || '').split('')))
            .map(character => String.fromCharCode(92) + 'u' + character.charCodeAt(0).toString(16).padStart(4, '0'))
            .join('');
        const tokenPattern = new RegExp('[A-Za-z0-9_]+' +
            (connectorClass ? '(?:[' + connectorClass + ']+[A-Za-z0-9_]+)*' : ''), 'g');
        let match;
        while ((match = tokenPattern.exec(source)) !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (safeOffset >= start && safeOffset <= end) {
                return match[0].trim();
            }
        }
        return '';
    }

    function highlightRegexRobust(pattern, colid, showResultsListing) {
        void showResultsListing;
        const color = colid ? colorForHighlighter(colid) : randomHilightColor();
        const matches = [];
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                if (!node.nodeValue || !node.nodeValue.includes(pattern)) {
                    return NodeFilter.FILTER_REJECT;
                }
                const parent = node.parentElement;
                if (!parent || parent.closest('button, a, textarea, #textPopup')) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        let node = walker.nextNode();
        while (node) {
            collectWholeWordMatches(node, pattern).forEach(match => matches.push(match));
            node = walker.nextNode();
        }

        matches.reverse().forEach(match => wrapTextRange(match.node, match.start, match.end, color));
        if (matches.length) {
            normalizeEditorDom(editor, { quiet: true });
        }
        return matches.length;
    }

    function highlightSearchPattern(pattern, colid) {
        return highlightPattern(pattern, colid, '');
    }

    function highlightPattern(pattern, colid, explicitFlags) {
        const source = String(pattern || '').trim();
        if (!source) {
            return 0;
        }

        const color = colorForHighlighter(colid);
        const flagSet = new Set(String(explicitFlags || '').replace(/g/g, '').split('').filter(Boolean));
        if (document.getElementById('caseInsensitive').checked || flagSet.has('i')) {
            flagSet.add('i');
        }
        flagSet.add('g');
        const flags = Array.from(flagSet).join('');
        let regex;
        try {
            regex = new RegExp(source, flags);
        } catch (error) {
            setStatus(`Invalid regex: ${error.message}`);
            return 0;
        }

        const matches = [];
        const shouldShowResults = document.getElementById('showSearchResults').checked;
        let parts = [];
        let text = '';
        function flush() {
            let first = 0;
            for (const hit of text.matchAll(regex)) {
                if (!hit[0].length) continue;
                const start = hit.index, end = start + hit[0].length;
                while (first < parts.length && parts[first].end <= start) first++;
                const pieces = [];
                for (let i = first; i < parts.length && parts[i].start < end; i++) {
                    const part = parts[i];
                    pieces.push({ node: part.node, start: Math.max(0, start - part.start),
                        end: Math.min(part.end, end) - part.start });
                }
                if (pieces.length) matches.push({ pieces, text: hit[0],
                    beforeContext: text.slice(Math.max(0, start - 48), start).split('\n').pop(),
                    afterContext: text.slice(end, end + 48).split('\n')[0] });
            }
            parts = [];
            text = '';
        }
        function visit(node) {
            if (node.nodeType === Node.TEXT_NODE) {
                const start = text.length;
                text += node.data;
                if (text.length > start) parts.push({ node, start, end: text.length });
            } else if (node.nodeType === Node.ELEMENT_NODE) {
                if (node.matches('a,button,textarea,input,style,script,.cursor,.line-number')) {
                    flush();
                    return;
                }
                if (node.matches('br')) { text += '\n'; return; }
                if (node.matches('svg')) flush();
                const block = node.matches('div,p,li,tr,h1,h2,h3,h4,h5,h6');
                if (block && text && !text.endsWith('\n')) text += '\n';
                node.childNodes.forEach(visit);
                if (block) text += '\n';
                if (node.matches('svg')) flush();
            }
        }
        editor.childNodes.forEach(visit);
        flush();
        matches.slice().reverse().forEach(match => {
            let first, last;
            for (const part of match.pieces.reverse()) {
                const span = wrapTextRange(part.node, part.start, part.end, color, {
                    className: colid ? 'highlight' + colid : 'highlight', colid
                });
                if (span) { first = span; last ||= span; }
            }
            if (shouldShowResults && first) {
                match.range = document.createRange();
                match.range.setStart(first, 0);
                match.range.setEnd(last, last.childNodes.length);
                match.first = first;
            }
            delete match.pieces;
        });

        if (matches.length && !shouldShowResults) {
            normalizeEditorDom(editor, { quiet: true });
        }

        if (shouldShowResults) {
            resultsByColor.set(String(colid), { source, matches });
            prepareSearchResults(source, colid, matches);
            showSearchResults(matches);
        }
        return matches.length;
    }

    function prepareSearchResults(pattern, colid, matches) {
        ensureSearchResultsPopup();
        searchResultsTitle.textContent = `Search ${colid}: ${matches.length} match${matches.length === 1 ? '' : 'es'} for ${pattern}`;
        searchResultsList.textContent = '';

        matches.forEach((match, index) => {


            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'search-result-row';
            row.addEventListener('click', () => selectSearchResult(match));

            const number = document.createElement('span');
            number.className = 'search-result-number';
            number.textContent = String(index + 1);

            const snippet = document.createElement('span');
            snippet.className = 'search-result-snippet';

            const before = document.createElement('span');
            before.className = 'search-result-context';
            before.textContent = match.beforeContext;

            const hit = document.createElement('span');
            hit.className = 'search-result-hit';
            hit.textContent = match.text;

            const after = document.createElement('span');
            after.className = 'search-result-context';
            after.textContent = match.afterContext;

            snippet.appendChild(before);
            snippet.appendChild(hit);
            snippet.appendChild(after);
            row.appendChild(number);
            row.appendChild(snippet);
            searchResultsList.appendChild(row);
        });
    }

    function showSearchResults(matches) {
        ensureSearchResultsPopup();
        if (!matches.length) {
            const empty = document.createElement('div');
            empty.className = 'search-result-empty';
            empty.textContent = 'No matches.';
            searchResultsList.appendChild(empty);
        }
        searchResultsPopup.style.display = 'block';
    }

    function ensureSearchResultsPopup() {
        if (searchResultsPopup) {
            return;
        }

        searchResultsPopup = document.createElement('div');
        searchResultsPopup.className = 'search-results-popup';

        const header = document.createElement('div');
        header.className = 'search-results-header';
        header.addEventListener('pointerdown', event => {
            if (event.button !== 0 || event.target.closest('button')) return;
            const bounds = searchResultsPopup.getBoundingClientRect();
            const dx = event.clientX - bounds.left;
            const dy = event.clientY - bounds.top;
            header.setPointerCapture(event.pointerId);
            header.onpointermove = move => {
                searchResultsPopup.style.right = 'auto';
                searchResultsPopup.style.left = Math.max(0, Math.min(innerWidth - bounds.width, move.clientX - dx)) + 'px';
                searchResultsPopup.style.top = Math.max(0, Math.min(innerHeight - header.offsetHeight, move.clientY - dy)) + 'px';
            };
            header.onlostpointercapture = () => { header.onpointermove = null; };
        });
        searchResultsTitle = document.createElement('strong');

        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.textContent = 'Close';
        closeButton.addEventListener('click', closeSearchResultsPopup);

        header.appendChild(searchResultsTitle);
        header.appendChild(closeButton);

        searchResultsList = document.createElement('div');
        searchResultsList.className = 'search-results-list';
        searchResultsList.id = 'searchResultsList';
        header.appendChild(createPopupReadAloudButton(searchResultsList.id));

        searchResultsPopup.appendChild(header);
        searchResultsPopup.appendChild(searchResultsList);
        document.body.appendChild(searchResultsPopup);
    }

    function closeSearchResultsPopup() {
        if (searchResultsPopup) {
            stopPopupSpeech('searchResultsList');
            searchResultsPopup.style.display = 'none';
        }
    }

    function selectSearchResult(match) {
        if (!match.first || !editor.contains(match.first) || match.range.toString().replace(/\s/g, '') !== match.text.replace(/\s/g, '')) {
            setStatus('Text changed. Run the search again.');
            return;
        }
        editor.focus();
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(match.range.cloneRange());
        savedEditorRange = match.range.cloneRange();
        match.first.scrollIntoView({ block: 'center', inline: 'nearest' });
    }

    function collectWholeWordMatches(node, word) {
        const matches = [];
        const text = node.nodeValue || '';
        let index = text.indexOf(word);

        while (index !== -1) {
            const end = index + word.length;
            if (isWordBoundary(text, index - 1) && isWordBoundary(text, end)) {
                matches.push({ node, start: index, end });
            }
            index = text.indexOf(word, index + Math.max(word.length, 1));
        }

        return matches;
    }

    function isSvgTextNode(node) {
        return node &&
            node.nodeType === Node.TEXT_NODE &&
            node.parentNode &&
            node.parentNode.namespaceURI === 'http://www.w3.org/2000/svg';
    }

    function fontSizeFromChooserValue(value) {
        switch (String(value || '')) {
            case '1': return 'x-small';
            case '3': return 'medium';
            case '5': return 'x-large';
            case '7': return 'xx-large';
            default: return 'medium';
        }
    }

    function highlightToolbarStyles() {
        const styles = { ...highlightEmphasis };
        if (highlightForeground) styles.color = highlightForeground;
        const font = document.getElementById('fontChooser')?.value;
        const size = document.getElementById('sizeChooser')?.value;
        if (font && font !== 'No Selection') {
            styles.fontFamily = font;
        }
        if (size && size !== '0') {
            styles.fontSize = fontSizeFromChooserValue(size);
        }
        return styles;
    }

    function applyStyleToSvgSelectionIfNeeded(styles) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || selection.isCollapsed) {
            return false;
        }

        const ranges = [];
        for (let index = 0; index < selection.rangeCount; index += 1) {
            const range = selection.getRangeAt(index);
            if (editor.contains(range.commonAncestorContainer) && rangeIntersectsSvgText(range)) {
                ranges.push(range.cloneRange());
            }
        }
        if (!ranges.length) {
            return false;
        }

        const changed = [];
        ranges.forEach(range => {
            svgTextRangeParts(range)
                .sort((a, b) => {
                    if (a.node === b.node) {
                        return b.start - a.start;
                    }
                    return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
                })
                .forEach(part => {
                    const tspan = createSvgTextHighlight(part.node, part.start, part.end, '', {
                        highlight: false,
                        styles
                    });
                    if (tspan) {
                        changed.push(tspan);
                    }
                });
        });

        if (changed.length) {
            const after = document.createRange();
            after.setStartAfter(changed[changed.length - 1]);
            after.collapse(true);
            selection.removeAllRanges();
            selection.addRange(after);
            savedEditorRange = after.cloneRange();
            hydrateEditorControls(editor);
            setStatus(`Styled ${changed.length} SVG text segment${changed.length === 1 ? '' : 's'}.`);
        }
        return true;
    }

    function createSvgTextHighlight(textNode, start, end, color, options = {}) {
        const styles = Object.assign({}, highlightToolbarStyles(), options.styles || {});
        const text = textNode.textContent || '';
        const safeStart = Math.max(0, Math.min(start, text.length));
        const safeEnd = Math.max(safeStart, Math.min(end, text.length));
        if (safeStart === safeEnd) {
            return null;
        }

        const before = text.slice(0, safeStart);
        const mid = text.slice(safeStart, safeEnd);
        const after = text.slice(safeEnd);
        const parent = textNode.parentNode;
        if (!parent) {
            return null;
        }

        const fragment = document.createDocumentFragment();
        if (before) {
            fragment.appendChild(document.createTextNode(before));
        }

        const tspan = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
        tspan.textContent = mid;
        if (options.highlight !== false) {
            tspan.setAttribute('data-spectral-svg-hl', '1');
        }
        if (options.className) {
            tspan.setAttribute('class', options.className);
        }
        if (options.id) {
            tspan.id = options.id;
        }
        if (options.colid != null) {
            tspan.setAttribute('data-hl-colid', String(options.colid));
        }
        if (color) {
            tspan.setAttribute('data-hl-color', color);
            tspan.setAttribute('stroke', color);
        }

        const fill = parent instanceof Element ? getComputedStyle(parent).fill : '';
        if (fill && fill !== 'none') {
            tspan.setAttribute('fill', fill);
        }
        if (styles.color) {
            tspan.setAttribute('fill', styles.color);
        }
        if (styles.fontFamily) {
            tspan.setAttribute('font-family', styles.fontFamily);
        }
        if (styles.fontSize) {
            tspan.setAttribute('font-size', styles.fontSize);
        }
        if (color) {
            tspan.setAttribute('paint-order', 'stroke');
            tspan.setAttribute('stroke-width', '4px');
            tspan.setAttribute('stroke-linejoin', 'round');
        }

        fragment.appendChild(tspan);
        if (after) {
            fragment.appendChild(document.createTextNode(after));
        }
        parent.replaceChild(fragment, textNode);
        return tspan;
    }

    function wrapTextRange(textNode, start, end, color, options = {}) {
        if (isSvgTextNode(textNode)) {
            return createSvgTextHighlight(textNode, start, end, color, options);
        }

        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, end);

        const span = document.createElement('span');
        if (options.className) {
            span.className = options.className;
        }
        if (options.id) {
            span.id = options.id;
        }
        span.style.backgroundColor = color;
        Object.assign(span.style, highlightToolbarStyles(), options.styles || {});
        range.surroundContents(span);
        return span;
    }

    function highlightSelectionIfNeeded(color, colid = null) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || selection.isCollapsed) {
            return false;
        }

        const parts = [];
        for (let index = 0; index < selection.rangeCount; index += 1) {
            const range = selection.getRangeAt(index);
            if (editor.contains(range.commonAncestorContainer)) {
                parts.push(...textRangeParts(range));
            }
        }
        if (!parts.length) {
            return false;
        }

        const highlighted = [];
        parts
            .sort((a, b) => {
                if (a.node === b.node) {
                    return b.start - a.start;
                }
                return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
            })
            .forEach(part => {
                const wrapped = wrapTextRange(part.node, part.start, part.end, color, {
                    className: colid ? `highlight${colid}` : 'highlight',
                    colid
                });
                if (wrapped) {
                    highlighted.push(wrapped);
                }
            });

        if (highlighted.length) {
            const after = document.createRange();
            after.setStartAfter(highlighted[highlighted.length - 1]);
            after.collapse(true);
            selection.removeAllRanges();
            selection.addRange(after);
            savedEditorRange = after.cloneRange();
            hydrateEditorControls(editor);
            setStatus(`Highlighted ${highlighted.length} text segment${highlighted.length === 1 ? '' : 's'}.`);
        }
        return true;
    }

    function highlightSvgSelectionIfNeeded(color, colid = null) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || selection.isCollapsed) {
            return false;
        }

        const ranges = [];
        for (let index = 0; index < selection.rangeCount; index += 1) {
            const range = selection.getRangeAt(index);
            if (editor.contains(range.commonAncestorContainer) && rangeIntersectsSvgText(range)) {
                ranges.push(range.cloneRange());
            }
        }
        if (!ranges.length) {
            return false;
        }

        const highlighted = [];
        ranges.forEach(range => {
            svgTextRangeParts(range)
                .sort((a, b) => {
                    if (a.node === b.node) {
                        return b.start - a.start;
                    }
                    return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
                })
                .forEach(part => {
                    const tspan = createSvgTextHighlight(part.node, part.start, part.end, color, {
                        className: colid ? `highlight${colid}` : 'highlight',
                        colid
                    });
                    if (tspan) {
                        highlighted.push(tspan);
                    }
                });
        });

        if (highlighted.length) {
            const after = document.createRange();
            after.setStartAfter(highlighted[highlighted.length - 1]);
            after.collapse(true);
            selection.removeAllRanges();
            selection.addRange(after);
            savedEditorRange = after.cloneRange();
            hydrateEditorControls(editor);
            setStatus(`Highlighted ${highlighted.length} SVG text segment${highlighted.length === 1 ? '' : 's'}.`);
        }
        return true;
    }

    function textRangeParts(range) {
        const parts = [];
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                if (!node.nodeValue) {
                    return NodeFilter.FILTER_REJECT;
                }
                const parent = node.parentElement;
                if (!parent || parent.closest('button, textarea, #textPopup')) {
                    return NodeFilter.FILTER_REJECT;
                }
                try {
                    return range.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                } catch (_) {
                    return NodeFilter.FILTER_REJECT;
                }
            }
        });

        let node = walker.nextNode();
        while (node) {
            const length = node.nodeValue.length;
            let start = 0;
            let end = length;
            if (node === range.startContainer) {
                start = Math.max(0, Math.min(range.startOffset, length));
            }
            if (node === range.endContainer) {
                end = Math.max(start, Math.min(range.endOffset, length));
            }
            if (start < end) {
                parts.push({ node, start, end });
            }
            node = walker.nextNode();
        }

        return parts;
    }

    function rangeIntersectsSvgText(range) {
        return svgTextRangeParts(range).length > 0;
    }

    function svgTextRangeParts(range) {
        const parts = [];
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                if (!isSvgTextNode(node) || !node.nodeValue) {
                    return NodeFilter.FILTER_REJECT;
                }
                try {
                    return range.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                } catch (_) {
                    return NodeFilter.FILTER_REJECT;
                }
            }
        });

        let node = walker.nextNode();
        while (node) {
            const length = node.nodeValue.length;
            let start = 0;
            let end = length;
            if (node === range.startContainer) {
                start = Math.max(0, Math.min(range.startOffset, length));
            }
            if (node === range.endContainer) {
                end = Math.max(start, Math.min(range.endOffset, length));
            }
            if (start < end) {
                parts.push({ node, start, end });
            }
            node = walker.nextNode();
        }

        return parts;
    }

    function isWordBoundary(text, index) {
        if (index < 0 || index >= text.length) {
            return true;
        }
        return !/[A-Za-z0-9_$]/.test(text.charAt(index));
    }

    function randomHilightColor() {
        const h = 6.0 * Math.random();
        const i = Math.min(5, Math.floor(h));
        const f = h - i;
        const s = 0.32 + 0.23 * Math.random();
        const v = 0.94 + 0.06 * Math.random();
        const p = v * (1.0 - s);
        const q = v * (1.0 - s * f);
        const t = v * (1.0 - s * (1.0 - f));
        let r;
        let g;
        let b;

        switch (i) {
            case 0: r = v; g = t; b = p; break;
            case 1: r = q; g = v; b = p; break;
            case 2: r = p; g = v; b = t; break;
            case 3: r = p; g = q; b = v; break;
            case 4: r = t; g = p; b = v; break;
            default: r = v; g = p; b = q; break;
        }

        const toHex = value => Math.floor(255 * value).toString(16).padStart(2, '0');
        return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    }

    function colorForHighlighter(colid) {
        const colors = {
            1: '#f0f583',
            2: '#fd9f9f',
            3: '#aafba2',
            4: '#a5f8f8',
            5: '#f997f9',
            6: '#ccddf7',
            7: '#e3e3e3'
        };
        return document.getElementById('hlButton' + colid)?.dataset.highlight || colors[colid] || randomHilightColor();
    }

    function getPlainText() {
        const clone = editor.cloneNode(true);
        removeLineNumbers(clone);
        clone.querySelectorAll('.cursor').forEach(span => span.remove());
        clone.querySelectorAll('.cursor-marker').forEach(span => span.remove());
        clone.querySelectorAll(
            'svg, img, picture, audio, video, canvas, object, embed, iframe, ' +
            'button, .note-button, .image-button-reveal, .spectral-attachment'
        ).forEach(element => element.remove());
        return cleanInvisibleChars(extractTextWithLineBreaks(clone));
    }

    function extractTextWithLineBreaks(node) {
        let text = '';

        node.childNodes.forEach(child => {
            if (child.nodeType === Node.TEXT_NODE) {
                text += child.textContent;
            } else if (child.nodeType === Node.ELEMENT_NODE) {
                const tag = child.tagName.toUpperCase();

                if (tag === 'BR') {
                    text += '\n';
                } else if (['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(tag)) {
                    text += extractTextWithLineBreaks(child) + '\n';
                } else if (tag === 'TR') {
                    text += extractTextWithLineBreaks(child).replace(/\t+$/, '') + '\n';
                } else if (tag === 'TD' || tag === 'TH') {
                    text += extractTextWithLineBreaks(child) + '\t';
                } else {
                    text += extractTextWithLineBreaks(child);
                }
            }
        });

        return text;
    }

    function cleanInvisibleChars(text) {
        return text.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
            .replace(/\r\n|\r/g, '\n')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function cleanEditorSelectionText(text) {
        return String(text || '')
            .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
            .replace(/\r\n|\r/g, '\n')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .replace(/^\n+|\n+$/g, '');
    }

    function textToSpectralHtml(text) {
        return escapeHtml(text)
            .replace(/\r\n/g, '<br/>')
            .replace(/\n/g, '<br/>');
    }

    function escapeHtml(text) {
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function materializeEmbeddedVideoSources(root) {
        root.querySelectorAll('video[data-spectral-video-src]').forEach(video => {
            video.setAttribute('src', normalizeVideoDataUrl(video.getAttribute('data-spectral-video-src')));
            video.removeAttribute('data-spectral-video-src');
        });
    }

    function hydrateEmbeddedVideoSources(root = document) {
        root.querySelectorAll('video[data-spectral-video-src], video[src^="data:video/"]').forEach(video => {
            const dataURL = normalizeVideoDataUrl(video.getAttribute('data-spectral-video-src') || video.getAttribute('src'));
            if (!dataURL || !dataURL.startsWith('data:video/')) {
                return;
            }
            const objectURL = URL.createObjectURL(dataUrlToBlob(dataURL));
            video.setAttribute('data-spectral-video-src', dataURL);
            video.src = objectURL;
            video.load();
        });
    }

    function normalizeVideoDataUrl(dataURL) {
        if (typeof dataURL !== 'string' || !dataURL.startsWith('data:video/')) {
            return dataURL || '';
        }
        return dataURL;
    }

    function dataUrlToBlob(dataURL) {
        const parts = String(dataURL || '').split(',');
        const mime = (parts[0].match(/:(.*?);/) || [])[1] || 'application/octet-stream';
        const binary = atob(parts[1] || '');
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return new Blob([bytes], { type: mime });
    }

    function base64EncodeUtf8(text) {
        return btoa(unescape(encodeURIComponent(String(text || ''))));
    }

    function base64DecodeUtf8(base64) {
        try {
            return decodeURIComponent(escape(atob(base64 || '')));
        } catch (error) {
            return '';
        }
    }

    const svgPanState = {
        enabled: false,
        active: false,
        pointerId: null,
        startX: 0,
        startY: 0,
        startScrollLeft: 0,
        startScrollTop: 0,
        startPageScrollLeft: 0,
        startPageScrollTop: 0,
        moved: false,
        button: 0,
        suppressNextMouseUp: false,
        suppressNextClick: false,
        suppressNextContextMenu: false
    };

    function editorHasInlineSvg(editor) {
        return !!(editor && editor.querySelector('svg'));
    }

    function setSvgPanMode(enabled, quiet = false) {
        const editor = document.getElementById('editor');
        svgPanState.enabled = !!enabled;
        if (editor) {
            editor.classList.toggle('svg-pan-mode', svgPanState.enabled);
            if (!svgPanState.enabled) editor.classList.remove('svg-panning');
        }
        if (quiet) return;
        if (svgPanState.enabled && !editorHasInlineSvg(editor)) {
            setStatus('SVG pan mode on. Load or insert an SVG, then drag it to pan.');
        } else {
            setStatus(svgPanState.enabled ? 'SVG pan mode on: drag SVGs to pan.' : 'SVG pan mode off: drag SVG text to select.');
        }
    }

    function handleSvgPanModeToggle(event) {
        setSvgPanMode(event.target.checked);
    }

    function getPanSvgTarget(event, editor) {
        if (!editor || svgPicker || uuidPickMode || pendingImageMap || cursorInsertMode || diffNotesPickState || (event.button !== 0 && event.button !== 2)) return null;
        if (!svgPanState.enabled) return null;
        if (event.target.closest && event.target.closest('button,input,select,textarea,a')) return null;
        const svg = event.target.closest && event.target.closest('svg');
        return svg && editor.contains(svg) ? svg : null;
    }

    function getDocumentScroller() {
        return document.scrollingElement || document.documentElement || document.body;
    }

    function elementCanScrollX(element) {
        return !!(element && element.scrollWidth > element.clientWidth);
    }

    function elementCanScrollY(element) {
        return !!(element && element.scrollHeight > element.clientHeight);
    }

    function startSvgPan(event) {
        const editor = document.getElementById('editor');
        const svg = getPanSvgTarget(event, editor);
        if (!svg) return;
        const pageScroller = getDocumentScroller();

        svgPanState.active = true;
        svgPanState.pointerId = event.pointerId;
        svgPanState.startX = event.clientX;
        svgPanState.startY = event.clientY;
        svgPanState.startScrollLeft = editor.scrollLeft;
        svgPanState.startScrollTop = editor.scrollTop;
        svgPanState.startPageScrollLeft = pageScroller ? pageScroller.scrollLeft : window.pageXOffset;
        svgPanState.startPageScrollTop = pageScroller ? pageScroller.scrollTop : window.pageYOffset;
        svgPanState.moved = false;
        svgPanState.button = event.button;
        svgPanState.suppressNextMouseUp = false;
        svgPanState.suppressNextClick = false;
        svgPanState.suppressNextContextMenu = false;
        editor.classList.add('svg-panning');

        if (event.pointerId != null && editor.setPointerCapture) {
            try { editor.setPointerCapture(event.pointerId); } catch (e) {}
        }

        const selection = window.getSelection();
        if (selection) selection.removeAllRanges();
        event.preventDefault();
        event.stopPropagation();
    }

    function moveSvgPan(event) {
        if (!svgPanState.active || event.pointerId !== svgPanState.pointerId) return;
        const editor = document.getElementById('editor');
        if (!editor) return;
        const pageScroller = getDocumentScroller();

        const dx = event.clientX - svgPanState.startX;
        const dy = event.clientY - svgPanState.startY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) svgPanState.moved = true;

        if (elementCanScrollX(editor)) {
            editor.scrollLeft = svgPanState.startScrollLeft - dx;
        } else if (pageScroller) {
            pageScroller.scrollLeft = svgPanState.startPageScrollLeft - dx;
        }

        if (elementCanScrollY(editor)) {
            editor.scrollTop = svgPanState.startScrollTop - dy;
        } else if (pageScroller) {
            pageScroller.scrollTop = svgPanState.startPageScrollTop - dy;
        }

        event.preventDefault();
        event.stopPropagation();
    }

    function endSvgPan(event) {
        if (!svgPanState.active) return;
        const editor = document.getElementById('editor');
        svgPanState.active = false;
        svgPanState.suppressNextMouseUp = svgPanState.moved;
        svgPanState.suppressNextClick = svgPanState.moved;
        svgPanState.suppressNextContextMenu = svgPanState.moved && svgPanState.button === 2;
        if (editor) {
            editor.classList.remove('svg-panning');
            if (event && event.pointerId != null && editor.releasePointerCapture) {
                try { editor.releasePointerCapture(event.pointerId); } catch (e) {}
            }
        }
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    function suppressSvgPanClick(event) {
        if (!svgPanState.suppressNextClick) return;
        svgPanState.suppressNextClick = false;
        event.preventDefault();
        event.stopPropagation();
    }

    function suppressSvgPanContextMenu(event) {
        if (!svgPanState.suppressNextContextMenu) return;
        svgPanState.suppressNextContextMenu = false;
        event.preventDefault();
        event.stopPropagation();
    }

    function installSvgPanMode(editor) {
        const toggle = document.getElementById('svgPanMode');
        if (toggle) {
            toggle.addEventListener('change', handleSvgPanModeToggle);
            setSvgPanMode(toggle.checked, true);
        }
        editor.addEventListener('pointerdown', startSvgPan, true);
        editor.addEventListener('pointermove', moveSvgPan, true);
        editor.addEventListener('pointerup', endSvgPan, true);
        editor.addEventListener('pointercancel', endSvgPan, true);
        editor.addEventListener('click', suppressSvgPanClick, true);
        editor.addEventListener('contextmenu', suppressSvgPanContextMenu, true);
    }
    installSvgPanMode(editor);

    window.Spectral = {
        version: 1,
        editor,
        registerCommand: registerPluginCommand,
        runCommand: runPluginCommand,
        commandNames: () => Array.from(pluginCommands.keys()),
        addToolbarButton: addPluginToolbarButton,
        setStatus,
        scheduleSend,
        hydrateEditorControls,
        getEditorSelectionText,
        getEditorSelectionHtml,
        insertTextAtIndex,
        insertHtml,
        insertHtmlString,
        insertTextFromFile,
        getHtml,
        getText,
        getIndexedText,
        getHtmlElement,
        listHtmlElements,
        setHtmlElement,
        removeHtmlElement,
        getDocumentInfo,
        save: saveDocument,
        saveDocument,
        saveSnapshot,
        insertText,
        inserText,
        getIndex,
        getCurrentIndex: currentCaretIndex,
        insertSvg,
        insertSvgCode,
        insertSvgFile,
        insertAudioRecording,
        readFileContent,
        renderPlantUmlSvg,
        startCmdServer: port => requestCmdServerControl('start', port),
        stopCmdServer: port => requestCmdServerControl('stop', port),
        moveSvg,
        svgrotate,
        svgscale,
        createNote,
        addCursorAtIndex,
        selectRangeByIndex,
        block_color,
        nested_block_color,
        diffnotes,
        diffhl,
        wordbridge,
        exportEditorToLatex,
        exportGeminiToLatex,
        geminitolatex,
        commands,
        resetCommandBaseline,
        snippetToGetGithubDiffContent,
        quickfixGitHubDiff,
        fixGitHubDiffLayout,
        exportEditorToMarkdown,
        editNearestImageAnnotation,
        searchnotes,
        setDiffContext,
        clearDiffContext,
        clearAllHighlight,
        clearFormattingInSelection,
        normalizeEditorDom,
        delete_empty_lines,
        deleteEmptyLines,
        yankLinesFromCaret,
        deleteYankLinesFromCaret,
        yankPasteCurrentLine,
        pasteClipboardAfterCurrentLine,
        hl,
        sub,
        substitute,
        fsub,
        filteredSubstitute,
        renderMarkdown,
        copyMarkdownToClipboard,
        copySelectionOuterHtmlToClipboard,
        hideCmd,
        placeCursorAtEnd,
        scrollToBottom,
        scrollToTop,
        cmdhelp,
        showTextPopup,
        showInputDialog,
        processStringInput,
        processTextInput,
        processMultipleStringInputs,
        getPlainText: getPlainTextForIndexing,
        getEditorHtml: () => editor.innerHTML,
        setEditorHtml: html => {
            editor.innerHTML = String(html || '');
            hydrateEditorControls(editor);
            scheduleSend();
        },
        api: {
            get savedEditorRange() {
                return savedEditorRange;
            },
            set savedEditorRange(range) {
                savedEditorRange = range;
            },
            get cursors() {
                return cursors;
            }
        }
    };
})();

(() => {
    const chooser = document.getElementById('fontChooser');
    const browse = document.getElementById('browse-fonts');
    const editor = document.getElementById('editor');
    const picker = document.createElement('dialog');
    picker.id = 'font-picker';
    picker.setAttribute('aria-labelledby', 'font-picker-heading');
    picker.innerHTML = [
        '<h2 id="font-picker-heading">Choose a font</h2>',
        '<label for="font-search">Search or enter a font family</label>',
        '<input id="font-search" type="text" autocomplete="off" autofocus>',
        '<div class="font-list" role="group" aria-label="Font previews"></div>',
        '<div class="font-actions">',
        '<button type="button" class="use-font">Use typed name</button>',
        '<button type="button" class="load-fonts">Show installed fonts</button>',
        '<button type="button" class="cancel-font">Cancel</button></div>',
        '<p role="status"></p>'
    ].join('');
    document.body.appendChild(picker);

    const search = picker.querySelector('input');
    const list = picker.querySelector('.font-list');
    const load = picker.querySelector('.load-fonts');
    const status = picker.querySelector('[role="status"]');
    const families = new Set(Array.from(chooser.options).slice(1).map(option => option.value));
    let savedRange = null;

    function chooseFont(name) {
        if (!name) {
            search.focus();
            return;
        }
        const existing = Array.from(chooser.options).find(option => option.value === name);
        if (!existing) {
            chooser.add(new Option(name, name));
        }
        families.add(name);
        chooser.value = name;
        picker.close();
        if (savedRange && editor.contains(savedRange.commonAncestorContainer)) {
            editor.focus();
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(savedRange);
        }
        chooser.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function renderFonts() {
        const query = search.value.trim().toLocaleLowerCase();
        const previews = document.createDocumentFragment();
        const matches = Array.from(families)
            .filter(name => name.toLocaleLowerCase().includes(query))
            .sort((first, second) => first.localeCompare(second));
        for (const name of matches) {
            const option = document.createElement('button');
            option.type = 'button';
            option.textContent = name;
            const sample = document.createElement('span');
            sample.className = 'font-sample';
            sample.setAttribute('aria-hidden', 'true');
            sample.textContent = 'Aa 0O 1l';
            sample.style.fontFamily = '"' + CSS.escape(name) + '", sans-serif';
            option.appendChild(sample);
            option.addEventListener('click', () => chooseFont(name));
            previews.appendChild(option);
        }
        list.replaceChildren(previews);
    }

    browse.addEventListener('mousedown', event => event.preventDefault());
    browse.addEventListener('click', () => {
        const selection = window.getSelection();
        const range = selection.rangeCount ? selection.getRangeAt(0) : null;
        savedRange = range && editor.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
        search.value = '';
        status.textContent = '';
        renderFonts();
        picker.showModal();
    });
    search.addEventListener('input', renderFonts);
    picker.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.target === search && event.key === 'Enter') {
            event.preventDefault();
            chooseFont(search.value.trim());
        }
    });
    picker.querySelector('.use-font').addEventListener('click', () => chooseFont(search.value.trim()));
    picker.querySelector('.cancel-font').addEventListener('click', () => picker.close());
    load.addEventListener('click', async () => {
        if (typeof window.queryLocalFonts !== 'function') {
            status.textContent = 'Installed-font browsing is unavailable here. Enter a font family by name.';
            return;
        }
        load.disabled = true;
        try {
            const localFonts = await window.queryLocalFonts();
            for (const font of localFonts) {
                if (font.family) families.add(font.family);
            }
            renderFonts();
            status.textContent = 'Installed font families added.';
        } catch {
            status.textContent = 'Installed-font access was unavailable. Enter a font family by name.';
        } finally {
            load.disabled = false;
        }
    });
})();
