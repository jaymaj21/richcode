const SpectralImageAnnotation = (() => {
    function getNearestImageToEditorRange(range = null, allowLiveSelectionFallback = true) {
        const editor = document.getElementById('editor');
        if (!editor) return null;

        const images = Array.from(editor.querySelectorAll('img'));
        if (images.length === 0) return null;

        if (range && editor.contains(range.commonAncestorContainer)) {
            const container = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
                ? range.commonAncestorContainer
                : range.commonAncestorContainer.parentElement;
            const directImg = container && container.closest ? container.closest('img') : null;
            if (directImg && editor.contains(directImg)) return directImg;

            if (!range.collapsed) {
                const intersecting = images.find(img => {
                    try { return range.intersectsNode(img); } catch (_) { return false; }
                });
                if (intersecting) return intersecting;
            }

            const caretPoint = getCaretPointForImageSearch(range);
            if (caretPoint) {
                return nearestImageToPoint(images, caretPoint.x, caretPoint.y);
            }

            const caretTextOffset = getDocumentTextLikeOffsetForRange(range);
            if (caretTextOffset >= 0) {
                return nearestImageByDocumentOffset(images, caretTextOffset);
            }

            const intersecting = images.find(img => {
                try { return range.intersectsNode(img); } catch (_) { return false; }
            });
            if (intersecting) return intersecting;
        }

        const selection = window.getSelection();
        if (allowLiveSelectionFallback && selection && selection.rangeCount > 0) {
            const liveRange = selection.getRangeAt(0);
            if (editor.contains(liveRange.commonAncestorContainer) && liveRange !== range) {
                return getNearestImageToEditorRange(liveRange, false);
            }
        }

        return images[0] || null;
    }

    function getCaretPointForImageSearch(range) {
        if (!range) return null;

        const rect = usefulRangeRect(range);
        if (rect) {
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }

        if (!range.collapsed) return null;

        const markerRange = range.cloneRange();
        const marker = document.createElement('span');
        marker.setAttribute('data-spectral-caret-marker', '1');
        marker.textContent = '\u200b';
        marker.style.display = 'inline-block';
        marker.style.width = '0';
        marker.style.height = '1em';
        marker.style.overflow = 'hidden';
        try {
            markerRange.insertNode(marker);
            const markerRect = marker.getBoundingClientRect();
            if (marker.parentNode) marker.parentNode.removeChild(marker);
            if (markerRect && (markerRect.width || markerRect.height)) {
                return { x: markerRect.left, y: markerRect.top + markerRect.height / 2 };
            }
        } catch (_) {
            if (marker.parentNode) marker.parentNode.removeChild(marker);
        }
        return null;
    }

    function usefulRangeRect(range) {
        const rects = range.getClientRects ? Array.from(range.getClientRects()) : [];
        const rect = rects.find(r => r && (r.width || r.height));
        if (rect) return rect;
        if (range.getBoundingClientRect) {
            const bounds = range.getBoundingClientRect();
            if (bounds && (bounds.width || bounds.height)) return bounds;
        }
        return null;
    }

    function nearestImageToPoint(images, x, y) {
        let best = null;
        let bestDist = Infinity;
        images.forEach(img => {
            const rect = img.getBoundingClientRect();
            if (!rect || (!rect.width && !rect.height)) return;
            const clampedX = Math.max(rect.left, Math.min(x, rect.right));
            const clampedY = Math.max(rect.top, Math.min(y, rect.bottom));
            const dx = clampedX - x;
            const dy = clampedY - y;
            const verticalPenalty = Math.abs((rect.top + rect.bottom) / 2 - y) * 0.25;
            const dist = dx * dx + dy * dy + verticalPenalty * verticalPenalty;
            if (dist < bestDist) {
                best = img;
                bestDist = dist;
            }
        });
        return best || images[0] || null;
    }

    function getDocumentTextLikeOffsetForRange(range) {
        const editor = document.getElementById('editor');
        if (!range || !editor || !editor.contains(range.startContainer)) return -1;
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode(node) {
                if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
                if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'IMG') return NodeFilter.FILTER_ACCEPT;
                return NodeFilter.FILTER_SKIP;
            }
        });
        let offset = 0;
        let node = walker.nextNode();
        while (node) {
            if (node === range.startContainer) {
                return offset + Math.min(range.startOffset, node.textContent ? node.textContent.length : 0);
            }
            if (node.nodeType === Node.ELEMENT_NODE && node.contains(range.startContainer)) {
                return offset;
            }
            offset += node.nodeType === Node.TEXT_NODE ? (node.textContent || '').length : 1;
            node = walker.nextNode();
        }
        return -1;
    }

    function nearestImageByDocumentOffset(images, caretOffset) {
        let best = null;
        let bestDist = Infinity;
        images.forEach(img => {
            const imgOffset = getDocumentTextLikeOffsetBeforeNode(img);
            const dist = imgOffset < 0 ? Infinity : Math.abs(imgOffset - caretOffset);
            if (dist < bestDist) {
                best = img;
                bestDist = dist;
            }
        });
        return best || images[0] || null;
    }

    function getDocumentTextLikeOffsetBeforeNode(targetNode) {
        const editor = document.getElementById('editor');
        if (!targetNode || !editor || !editor.contains(targetNode)) return -1;
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode(node) {
                if (node === targetNode) return NodeFilter.FILTER_ACCEPT;
                if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
                if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'IMG') return NodeFilter.FILTER_ACCEPT;
                return NodeFilter.FILTER_SKIP;
            }
        });
        let offset = 0;
        let node = walker.nextNode();
        while (node) {
            if (node === targetNode) return offset;
            offset += node.nodeType === Node.TEXT_NODE ? (node.textContent || '').length : 1;
            node = walker.nextNode();
        }
        return -1;
    }

    function ensureImageAnnotationPopup() {
        let popup = document.getElementById('imageAnnotationPopup');
        if (popup) return popup;



        popup = document.createElement('div');
        popup.id = 'imageAnnotationPopup';
        popup.innerHTML = `
            <div class="image-annotation-toolbar">
                <strong>Image annotation</strong>
                <button id="imageAnnotationPenTool" class="image-annotation-tool active" type="button">Pen</button>
                <button id="imageAnnotationTextTool" class="image-annotation-tool" type="button">Text</button>
                <label>Pen <input id="imageAnnotationSize" type="range" min="1" max="60" value="8"></label>
                <span id="imageAnnotationSizeText">8 px</span>
                <label>Opacity <input id="imageAnnotationOpacity" type="range" min="0" max="100" value="100"></label>
                <span id="imageAnnotationOpacityText">100%</span>
                <input id="imageAnnotationColor" type="color" value="#ff0000" title="Custom color">
                <input id="imageAnnotationTextValue" type="text" placeholder="Text to place">
                <select id="imageAnnotationTextFont" title="Text font">
                    <option value="Arial">Arial</option>
                    <option value="Verdana">Verdana</option>
                    <option value="Times New Roman">Times New Roman</option>
                    <option value="Courier New">Courier New</option>
                    <option value="Georgia">Georgia</option>
                    <option value="Impact">Impact</option>
                    <option value="OpenDyslexic">OpenDyslexic</option>
                    <option value="OpenDyslexicMono">OpenDyslexicMono</option>
                </select>
                <label>Size <input id="imageAnnotationTextSize" type="number" min="6" max="300" value="32"></label>
                <label>FG <input id="imageAnnotationTextFg" type="color" value="#000000"></label>
                <label>BG <input id="imageAnnotationTextBg" type="color" value="#ffffff"></label>
                <label><input id="imageAnnotationTextBgTransparent" type="checkbox"> No BG</label>
                <button id="imageAnnotationUndo" type="button">Undo</button>
                <button id="imageAnnotationClear" type="button">Reset</button>
                <button id="imageAnnotationSave" type="button">Save</button>
                <button id="imageAnnotationCancel" type="button">Cancel</button>
                <div id="imageAnnotationPalette" class="image-annotation-palette"></div>
            </div>
            <div class="image-annotation-canvas-wrap">
                <canvas id="imageAnnotationCanvas"></canvas>
            </div>
        `;
        document.body.appendChild(popup);

        return popup;
    }

    function imageAnnotationPaletteColors() {
        const colors = [];
        const channel = [0, 85, 170, 255];
        channel.forEach(r => {
            channel.forEach(g => {
                channel.forEach(b => {
                    colors.push('#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join(''));
                });
            });
        });
        return colors;
    }

    function loadImageElementForCanvas(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            if (/^https?:/i.test(src)) {
                img.crossOrigin = 'anonymous';
            }
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('Image could not be loaded for editing.'));
            img.src = src;
        });
    }

    function getPreferredCanvasMimeForImage(imgEl) {
        const src = imgEl.getAttribute('src') || '';
        const match = src.match(/^data:(image\/(?:png|jpeg|webp));/i);
        return match ? match[1].toLowerCase() : 'image/png';
    }

    async function openImageAnnotationEditor(imgEl, setStatus) {
        if (!imgEl) {
            setStatus('No image found near the cursor.');
            return;
        }

        const popup = ensureImageAnnotationPopup();
        const canvas = document.getElementById('imageAnnotationCanvas');
        const ctx = canvas.getContext('2d');
        const sizeInput = document.getElementById('imageAnnotationSize');
        const sizeText = document.getElementById('imageAnnotationSizeText');
        const opacityInput = document.getElementById('imageAnnotationOpacity');
        const opacityText = document.getElementById('imageAnnotationOpacityText');
        const colorInput = document.getElementById('imageAnnotationColor');
        const penToolBtn = document.getElementById('imageAnnotationPenTool');
        const textToolBtn = document.getElementById('imageAnnotationTextTool');
        const textValueInput = document.getElementById('imageAnnotationTextValue');
        const textFontSelect = document.getElementById('imageAnnotationTextFont');
        const textSizeInput = document.getElementById('imageAnnotationTextSize');
        const textFgInput = document.getElementById('imageAnnotationTextFg');
        const textBgInput = document.getElementById('imageAnnotationTextBg');
        const textBgTransparentInput = document.getElementById('imageAnnotationTextBgTransparent');
        const palette = document.getElementById('imageAnnotationPalette');
        const saveBtn = document.getElementById('imageAnnotationSave');
        const cancelBtn = document.getElementById('imageAnnotationCancel');
        const undoBtn = document.getElementById('imageAnnotationUndo');
        const clearBtn = document.getElementById('imageAnnotationClear');

        let sourceImage;
        let sourceForCanvas;
        try {
            sourceForCanvas = imgEl.currentSrc || imgEl.src;
            sourceImage = await loadImageElementForCanvas(sourceForCanvas);
        } catch (err) {
            setStatus(err.message);
            return;
        }

        const width = sourceImage.naturalWidth || imgEl.naturalWidth || imgEl.width;
        const height = sourceImage.naturalHeight || imgEl.naturalHeight || imgEl.height;
        if (!width || !height) {
            setStatus('Image has no usable dimensions for editing.');
            return;
        }

        canvas.width = width;
        canvas.height = height;
        const displayScale = Math.min(1, (window.innerWidth * 0.88) / width, (window.innerHeight * 0.70) / height);
        canvas.style.width = Math.max(1, Math.round(width * displayScale)) + 'px';
        canvas.style.height = Math.max(1, Math.round(height * displayScale)) + 'px';
        ctx.clearRect(0, 0, width, height);
        try {
            ctx.drawImage(sourceImage, 0, 0, width, height);
        } catch (err) {
            setStatus('Image could not be drawn. It may be blocked by browser canvas security.');
            return;
        }

        let initialImageData;
        try {
            initialImageData = ctx.getImageData(0, 0, width, height);
        } catch (err) {
            setStatus('Image could not be edited. It may be blocked by browser canvas security.');
            return;
        }
        const undoStack = [];
        let drawing = false;
        let lastPoint = null;
        let currentColor = colorInput.value || '#ff0000';
        let annotationTool = 'pen';

        function saveUndoSnapshot() {
            try {
                undoStack.push(ctx.getImageData(0, 0, width, height));
                if (undoStack.length > Math.max(1, Math.min(20, Math.floor(32000000 / (width * height * 4))))) undoStack.shift();
            } catch (_) {
                // Undo is best-effort; drawing and save can still work.
            }
        }

        function setColor(color) {
            currentColor = color;
            colorInput.value = color;
            palette.querySelectorAll('.image-annotation-swatch').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.color.toLowerCase() === color.toLowerCase());
            });
        }

        palette.innerHTML = '';
        imageAnnotationPaletteColors().forEach(color => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'image-annotation-swatch';
            btn.dataset.color = color;
            btn.style.backgroundColor = color;
            btn.title = color;
            btn.addEventListener('click', () => setColor(btn.dataset.color));
            palette.appendChild(btn);
        });
        setColor(currentColor);

        sizeText.textContent = sizeInput.value + ' px';
        sizeInput.oninput = () => {
            sizeText.textContent = sizeInput.value + ' px';
        };
        opacityText.textContent = opacityInput.value + '%';
        opacityInput.oninput = () => {
            opacityText.textContent = opacityInput.value + '%';
        };
        colorInput.oninput = () => setColor(colorInput.value);

        function setAnnotationTool(tool) {
            annotationTool = tool;
            penToolBtn.classList.toggle('active', tool === 'pen');
            textToolBtn.classList.toggle('active', tool === 'text');
            canvas.style.cursor = tool === 'text' ? 'text' : 'crosshair';
        }

        penToolBtn.onclick = () => setAnnotationTool('pen');
        textToolBtn.onclick = () => setAnnotationTool('text');
        textValueInput.onkeydown = event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                setAnnotationTool('text');
            }
        };
        setAnnotationTool('pen');

        function canvasPoint(event) {
            const rect = canvas.getBoundingClientRect();
            return {
                x: (event.clientX - rect.left) * (canvas.width / rect.width),
                y: (event.clientY - rect.top) * (canvas.height / rect.height),
                pressure: event.pressure && event.pressure > 0 ? event.pressure : 1
            };
        }

        function drawTo(point) {
            if (!lastPoint) {
                lastPoint = point;
            }

            const baseSize = parseFloat(sizeInput.value) || 8;
            const pressure = Math.max(0.2, Math.min(1, point.pressure || 1));
            const opacity = Math.max(0, Math.min(100, parseFloat(opacityInput.value) || 0)) / 100;
            ctx.save();
            ctx.globalAlpha = opacity;
            ctx.strokeStyle = currentColor;
            ctx.lineWidth = baseSize * pressure;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(lastPoint.x, lastPoint.y);
            ctx.lineTo(point.x, point.y);
            ctx.stroke();
            ctx.restore();
            lastPoint = point;
        }

        function cssFontFamilyForCanvas(fontFamily) {
            return String(fontFamily || 'Arial').split(',').map(part => {
                const name = part.trim().replace(/^['"]|['"]$/g, '');
                return /\s/.test(name) ? `"${name.replace(/"/g, '')}"` : name;
            }).join(', ');
        }

        function drawTextAt(point) {
            const text = textValueInput.value;
            if (!text) {
                setStatus('Enter text before placing it on the image.');
                textValueInput.focus();
                return;
            }

            saveUndoSnapshot();

            const fontSize = Math.max(6, parseFloat(textSizeInput.value) || 32);
            const fontFamily = cssFontFamilyForCanvas(textFontSelect.value || 'Arial');
            const lines = text.split(/\r?\n/);
            const lineHeight = fontSize * 1.22;
            const padX = Math.max(4, fontSize * 0.25);
            const padY = Math.max(3, fontSize * 0.18);

            ctx.save();
            ctx.font = `${fontSize}px ${fontFamily}`;
            ctx.textBaseline = 'top';

            const metrics = lines.map(line => ctx.measureText(line || ' '));
            const textWidth = Math.max(...metrics.map(m => m.width), 1);
            const blockWidth = textWidth + padX * 2;
            const blockHeight = lines.length * lineHeight + padY * 2;
            const x = Math.max(0, Math.min(point.x, canvas.width - blockWidth));
            const y = Math.max(0, Math.min(point.y, canvas.height - blockHeight));

            if (!textBgTransparentInput.checked) {
                ctx.fillStyle = textBgInput.value || '#ffffff';
                ctx.fillRect(x, y, blockWidth, blockHeight);
            }

            ctx.fillStyle = textFgInput.value || '#000000';
            lines.forEach((line, index) => {
                ctx.fillText(line, x + padX, y + padY + index * lineHeight);
            });
            ctx.restore();
        }

        function onPointerDown(event) {
            event.preventDefault();
            if (annotationTool === 'text') {
                drawTextAt(canvasPoint(event));
                return;
            }
            saveUndoSnapshot();
            drawing = true;
            lastPoint = canvasPoint(event);
            canvas.setPointerCapture(event.pointerId);
            drawTo(lastPoint);
        }

        function onPointerMove(event) {
            if (!drawing) return;
            event.preventDefault();
            drawTo(canvasPoint(event));
        }

        function onPointerUp(event) {
            if (!drawing) return;
            event.preventDefault();
            drawing = false;
            lastPoint = null;
            try { canvas.releasePointerCapture(event.pointerId); } catch (_) {}
        }

        function onPopupKeyDown(event) {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closePopup();
            }
        }

        function closePopup() {
            drawing = false;
            canvas.removeEventListener('pointerdown', onPointerDown);
            canvas.removeEventListener('pointermove', onPointerMove);
            canvas.removeEventListener('pointerup', onPointerUp);
            canvas.removeEventListener('pointercancel', onPointerUp);
            window.removeEventListener('keydown', onPopupKeyDown, true);
            popup.style.display = 'none';
        }

        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('pointermove', onPointerMove);
        canvas.addEventListener('pointerup', onPointerUp);
        canvas.addEventListener('pointercancel', onPointerUp);
        window.addEventListener('keydown', onPopupKeyDown, true);

        undoBtn.onclick = () => {
            const previous = undoStack.pop();
            if (previous) ctx.putImageData(previous, 0, 0);
        };
        clearBtn.onclick = () => {
            saveUndoSnapshot();
            ctx.putImageData(initialImageData, 0, 0);
        };
        cancelBtn.onclick = closePopup;
        saveBtn.onclick = () => {
            try {
                const mime = getPreferredCanvasMimeForImage(imgEl);
                imgEl.src = canvas.toDataURL(mime, 0.92);
                imgEl.removeAttribute('srcset');
                imgEl.dispatchEvent(new Event('input', { bubbles: true }));
                closePopup();
                setStatus('Saved annotated image.');
            } catch (err) {
                setStatus('Could not save annotated image: ' + err);
            }
        };

        popup.style.display = 'flex';
        setStatus('Annotating nearest image. Drag to draw; Save writes back to the image.');
    }
    return { nearest: getNearestImageToEditorRange, open: openImageAnnotationEditor };
})();
