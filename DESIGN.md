# Design Notes

## Goal

This extension tests the alternative where the VS Code port follows `spectralMultiCursor.html` directly.

The browser version's practical model is:

- a contenteditable `<div id="editor">`;
- annotations and widgets stored as real HTML inside that div;
- saved output containing `#inline-style`, `#inline-script`, `#textPopup`, and `#editor`;
- plain text recovered by walking the editor DOM.

`Spectralweb_vscode` keeps that model. The canonical rich state is `editor.innerHTML`.

## Why This Exists Beside `Spectral_vscode`

`Spectral_vscode` uses a structured JSON-HLT-like model. That is better for future validation, merge, and media policies, but it requires translating Spectral behavior into a new schema.

This project is the compatibility-first path:

- it can load saved Spectral HTML by extracting `#editor.innerHTML`;
- it can save a minimal Spectral-style HTML file;
- many `spectralMultiCursor.html` functions can eventually be copied with smaller changes because the DOM shape is familiar.

The tradeoff is that robust diff/merge and validation are harder, because arbitrary HTML is the model.

## Persistence

For source file `Myclass.java`, the companion file is:

```text
Myclass.java.html
```

The saved companion contains:

```html
<style id="inline-style">...</style>
<script id="inline-script">...</script>
<div id="textPopup">...</div>
<div id="editor" class="editor" contenteditable="true">...</div>
<script id="spectralweb-metadata" type="application/json">...</script>
```

The editor div is the rich layer. The metadata is advisory and not canonical.

## Plain Text Projection

Plain text projection follows `html2text.js`:

- text nodes contribute their text;
- `<br>` contributes `\n`;
- block elements such as `div`, `p`, headings, and `li` contribute their children plus `\n`;
- table cells contribute tabs;
- table rows contribute newlines;
- invisible characters are cleaned;
- the result is trimmed, matching the current `html2text.js` behavior.

The trim behavior is compatible with the helper script, but it may remove leading/trailing whitespace that a programming-language source file technically could contain. This is a known tradeoff of following `html2text.js` exactly.

## Webview Security

VS Code webviews cannot run arbitrary inline scripts under a normal content security policy. Therefore the editing UI uses `media/editor.js`.

Saved companion HTML does include an inline `#inline-script`, because those files are intended to be portable Spectral-style HTML outside VS Code.

## Current Behaviors

- Notes use `.note-button` and `data-message` with base64-encoded UTF-8 text, matching `spectralMultiCursor.html`.
- Attachments are data-URL `<a download>` links, with the selected text as the visible label when present.
- Internal target/link and external-link controls are active. Internal links use `data-select-id` in the webview and are rehydrated by the exported inline script.
- Double-click word highlighting wraps whole-word occurrences in spans with a random light color.
- Seven manual highlighters use the same colors as the Spectral toolbar/search highlighters.
- `Bold L` and `Bold R` port the original first-half and second-half bold word transforms.
- The broader top/status bar is now represented in the VS Code webview. Controls that are not ported yet are visible but report their command name in the status bar.
- Regex search boxes are active and highlight matches on Enter. When `Results` is enabled, searches also open a compact clickable results panel with line-local context.
- `H*` opens the multi-regex popup and applies several regex highlighters in one operation.
- Find & Replace is active for text nodes, with regex/plain-text and case-sensitive modes.
- `Sanitize` applies the original email-oriented post-processing that preserves line breaks and converts leading spaces/tabs to non-breaking spaces.
- The n-cursor workflow is active and uses the same `<br>`-aware plain-text projection as save/index addressing. Selected lines can receive cursors at starts or ends, click mode can add cursors, cursors can be cleared, alignment can remove one following/preceding space or tab while preserving live cursor ranges, typing/editing works across all cursors, arrows move cursors, and paste inserts plain text, HTML, or images at all cursors.
- Find & Replace can place cursors at regex/plain-text matches via cursor-only mode.
- Cursor context-menu variants are partially active: right-click `Add n-Cursors` places selected-line-end cursors, and right-click `Align /w Cursors` deletes preceding whitespace.
- Cursor line filtering is active: keep/delete lines with cursors. It now uses temporary cursor markers in `editor.innerHTML`, so surviving lines keep their rich markup when the content is represented with explicit `<br>` line boundaries.
- Paste segment distribution is active through `Ctrl+Alt+V` and `Ctrl+Alt+v`. Without cursors, segments are distributed to successive line ends or starts from the current cursor line. With cursors, the shortcut pastes HTML/image/plain text at all cursors.
- `Ctrl+Alt+M` matches brackets, braces, and parentheses around the saved cursor and highlights the pair with a random light color.
- Temporary highlighting can be cleared with `Clear Highlights` or `Ctrl+Alt+C`.
- Highlighted-line filtering is active: keep/delete lines containing highlights, using class-based, inline-background, and SVG highlight markers.
- `Tab` and `Shift+Tab` follow the original selected-line indentation behavior. For selected rich content, this intentionally replaces the selected fragment with plain text, matching the original function's text-oriented approach.
- Text transformation buttons (`UC`, `LC`, `TC`, `camel`, `snake`, `kebab`) and `WC` port the original selection utilities. Transformations are text-oriented and replace the selected fragment with plain text.
- `Incr Int` ports the original `incrint(userPattern, delta)` utility. It prompts for `regex, delta`, increments every integer inside matching text, preserves positive zero padding, and applies to the active selection or the whole editor when there is no selection.
- `HTML` and `Ctrl+i` port the original HTML insertion workflow. A non-empty selection is interpreted as literal HTML and converted in place; with no selection, a popup inserts supplied HTML at the saved caret.
- `Render MD` ports the self-contained Markdown-to-HTML rendering path for common Markdown: headings, paragraphs, lists, blockquotes, horizontal rules, fenced code blocks, images, links, inline code, emphasis, strong, and strike-through.
- `Copy MD` ports the reverse export direction for a practical Markdown subset. It copies the current selection, or the whole editor when there is no selection, as Markdown. The converter preserves common HTML structure, links, images, tables, blockquotes, lists, code, Spectral note buttons as `[note: ...]`, and iconized images as image Markdown when their stored image HTML can be decoded.
- Dedicated SVG export controls are intentionally out of scope for the VS Code extension. Pasted or inserted inline SVG may still live in the rich HTML layer as ordinary editor content.
- `JS Cmd` and `Ctrl+q` port the original JavaScript command evaluator as an explicitly named webview command surface. `Esc` is intentionally not globally bound; it only closes the popup when the popup has focus. The webview CSP includes `unsafe-eval` because this command facility is deliberately eval-based.
- Several original cleanup utilities are now command-only through `JS Cmd`, including `removeSpansWithClass(className)`, `removeSpanContentsForClass(className)`, `removeEmptyLinesFromEditor()`, `flattenParagraphsInEditor()`, `removeListFormattingNewlines()`, `removeAllAnnotations()`, and `removeAllButtonsFromEditor()`.
- The full toolbar area starts hidden in VS Code webviews and is toggled with `Ctrl+b`. The former visible `Tools` button was removed to keep the toolbar smaller.
- `Snap`, `Undo Snap`, and `Redo Snap` port the original local snapshot stack. Shortcuts are `Ctrl+Alt+S`, `Ctrl+Alt+z`, and `Ctrl+Alt+y`; this is separate from `Ctrl+S` file/layer saving.
- `Reflow` ports the original `reflow(n)` utility: the toolbar asks for a column width, and `JS Cmd` supports direct calls such as `reflow(60)`. It collapses selected newlines to spaces, then wraps at whitespace after the chosen column. The selected fragment is replaced with plain text.
- `Explain` and `Ctrl+Alt+1` port the original explanation wrapper by surrounding the selected contents with `<abbrev title="...">`.
- `Line #` and `Ctrl+Alt+n` show transient line-number spans. They are stripped from plain-text projection and saved companion HTML.
- `Reverse Lines` ports the explicit-line reversal utility. With a selection it reverses only the selected line block; with no selection it reverses all explicit lines.
- `Yank Lines` and `DD Lines` port the core idea of the original `yy()` and `dd()` helpers for the current caret line. They map the caret through the plain-text projection, copy a rich HTML range plus indentation-preserving plain text, and `DD Lines` deletes the copied range.
- `Insert @`, `Cursor @`, and `Select @` port the original index-addressing API using `line.character`, `line.end`, and `end` indexes against the plain-text projection. Character offsets are zero-based.
- `Enum Cursors` ports `enumerateCursors()`, inserting `#1`, `#2`, ... in visible left-to-right cursor order while applying DOM edits right-to-left.
- `Instr Clean` ports the cleanup half of the instrumentation workflow by removing `mprewriter.scope_START(number);` probes while preserving line breaks.
- `Tidy Blanks` exposes the original blank-line cleanup behavior by collapsing runs of three or more explicit blank lines to two.
- Several lower-frequency commands are intentionally command/shortcut-only rather than toolbar buttons: snapshots, line numbers, yank/delete lines, index insertion/cursor/selection, cursor-line filtering, highlighted-line filtering, and tidy blanks.
- Shortcut parity now includes `Ctrl+1..7` to send selection to search boxes, `Ctrl+Alt+/` for multi-regex highlighting, `Ctrl+Alt+q` for attachment insertion, and `Ctrl+Alt+r` for speech. Speech can be cancelled from the toolbar with `Stop Speech`. Some host/browser keybindings may still intercept these before the webview receives them.
- Smart `Enter` is active when no n-cursors are present. It preserves line indentation, adds one indentation level after `{`, `:`, or an unbalanced `(`, and splits before a following `}`.
- Brace handling is active for normal single-caret editing. Typing `{` inserts `{}` with the caret between; typing `}` on an indentation-only line removes up to one four-space indentation level before inserting `}`.
- `+ Media` embeds an audio/video file as a portable data URL. `Record audio` uses the Java helper because VS Code webviews may block microphone access. The extension host confirms the request, records in a private temporary directory, returns a WAV data URL and removes the temporary files. The webview inserts an HTML audio player at the saved range. Playback works independently of Java.
- `JS Cmd` still exposes `startRecording()`, `startVideoRecording()`, `insertMediaFileAtSavedRange()`, and aliases `media()` / `insertmedia()` for command-based workflows.
- Embedded video elements use `data-spectral-video-src` while live so the playable webview `src` can be a blob URL. They are materialized to portable data-url `src` before save, and rehydrated to blob URLs when reopened in the VS Code webview or in the saved companion HTML.
- Rich copy is active for selections inside the editor. Copy places cleaned `text/html` plus plain text on the clipboard, preserving note/link metadata while omitting transient cursors and line numbers.
- `Iconize Images` and `Ctrl+Alt+P` port the original image-to-button feature. Selected images are replaced by persistent reveal buttons carrying Base64-encoded original image HTML; the VS Code port opens them in an in-webview viewer instead of `window.open`.
- `Scale Images` and `Ctrl+Alt+p` port image scaling by percentage for selected images, falling back to the image nearest the saved caret.
- `Help` now opens an in-webview command popup rather than only writing porting status text.
- S3 controls and MathML cleanup are intentionally omitted from this extension, per project direction on 2026-05-04.

## Test Strategy

The first automated tests cover the pure representation helpers:

- source text to Spectral HTML;
- saved `#editor` extraction;
- recursive HTML-to-text projection;
- invisible-character cleanup.

These tests live in `test/run-tests.js` and run with:

```powershell
npm test
```

The test runner is intentionally in-process because the built-in `node --test` runner attempted to spawn a child process under the current sandbox.

## Known Limitations

- This is not a full transfer of `spectralMultiCursor.html`; it is the compatible foundation.
- Existing full Spectral HTML files with complex scripts can be loaded for their `#editor` content, but only implemented webview functions are interactive inside VS Code.
- The `#editor` extraction is marker-based rather than a full HTML parser.
- External edits to the plain source are detected but not merged into the rich layer.
- Arbitrary HTML is flexible, but it is less predictable than a structured HLT model for future diff/merge.
