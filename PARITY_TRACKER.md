# Parity implementation tracker

Updated December 13, 2026. [Plan and baseline inventory](PARITY_PLAN.md). Evidence below distinguishes a port from an exercised workflow.

| Stage | Implemented | Verified / still to check |
|---|---|---|
| 1. Commands and selection | JS Cmd aliases, custom word connectors, F8 token collection, generated text at cursors, selective cursor removal and Ctrl+H. | Browser: selected reflow through JS Cmd and snapshot undo. Check F8 against the OS clipboard and shortcuts on macOS. |
| 2. Review | Highlight-group diff, sorted modes, bounded word/character comparison and context refresh. | Browser: sorted highlight diff and retained mode after context refresh. Node: note search including UTF-8 and legacy data. |
| 3. Authoring | F9 image annotation, two-corner image links, slide templates, Java instrumentation and dark view. | Browser: F9 opens a drawable canvas and Cancel retains original SVG image bytes. Still exercise pen/text save, scaled hotspots and Java probes with representative documents. |
| 4. Conversion | Shared Markdown renderer, nested lists, tables, fenced and inline code, math annotation export, LaTeX output/clipboard. | Node: common Markdown structures. Browser: nested list and math output. Not a general CommonMark parser; imported raw HTML is escaped by the Markdown renderer. |
| 5. Interaction | Swatch brush and customization, combined formatting, partial clear, cross-format regex search, per-color results, draggable results, visual-line yank/delete. | Browser: matching across bold text, clearing a partial word without disturbing its neighbors and undo. Rich snippet previews, partial replacement of overlapping SVG text highlights and OS clipboard/wrapped-line cases need further work or comparison. |
| 6. File workflows | Options > Insert files, Export HTML copy, opt-in clipboard on export; Ctrl+Alt+s exports, Ctrl+Alt+Shift+S snapshots. | Browser: ordered text/layer import, color and note hydration, export request, normal Ctrl+S. **Live VS Code registration, save and reopen passed** (below). Native export dialog cancellation/clipboard still need a manual pass. |
| 7. SVG | Ordinary SVG file paste as an image; separate command-driven inline rotate/scale, label insert/delete, overlapping/included rectangle deletion, clipboard and SVG file export; optional pan. | Browser: insert/move, geometry, undo, label pick/cancel/delete, included rectangle deletion, SVG export markup, pan entry/exit, real bundled PlantUML rendering/insertion. Combined SVG export with colliding IDs, overlap deletion and actual OS clipboard delivery are not certified. |

## Live VS Code verification

Run `npm run test:host` with an installed VS Code desktop build. Set `VSCODE_PATH` when it is not installed at the default per-user Windows location. The runner uses a temporary profile, extension directory and Java fixture, not the user's active project.

1. **Registration:** `vscode.openWith` opened a tab with view type `spectralweb.richEditor`; its actual webview sent a save request.
2. **Source save:** a test driver in the webview edited the fixture and dispatched Ctrl+S. The source on disk contained exactly the expected Java text.
3. **Companion save:** the sibling `.java.html` on disk contained the bold markup and image from that edit.
4. **Reopening:** after closing and reopening the custom editor, the fresh webview returned exactly the saved rich markup and plain text, without reinserting them.

## Other checks and differences

### Remote content control

File-based HTML/text insertion, ID-based inspection/update/removal, content and
document queries, and acknowledged disk saves are documented in
[REMOTE_CONTROL.md](REMOTE_CONTROL.md). Browser checks pass, including failed
reads, invalid inputs, scoped element access, undo and save error replies. The
live VS Code test now also uses real TCP/client calls to insert UTF-8 files,
inspect content, test a save failure, save source/companion and reopen them.

### Recent standalone additions

- Ported `commands`, `resetCommandBaseline`, `quickfixGitHubDiff`, `snippetToGetGithubDiffContent`, `exportGeminiToLatex` and `geminitolatex`. The older `fixGitHubDiffLayout` was already present.
- The command catalog includes closure-local editor functions, JS Cmd aliases, dynamic plugins and optional browser namespaces. The extension host supplies function names from the production editor script because the functions are not globals as they are in standalone.
- Node: 32 tests pass, including catalog filtering, callable entries, dynamic registration, namespace depth, cyclic/restricted objects and baseline reset.
- Browser: exercised through JS Cmd; GitHub table/plain diff cleanup, source projection, persisted inline colors, snapshot undo and non-diff no-op; Gemini inline/display math spanning formatting, currency dollars, code, clipboard dispatch and unchanged ordinary export all pass. The existing standalone interoperability checks also pass.
- Live VS Code: registration, source/companion save and reopen pass in the disposable test profile. Browser clipboard assertions stub the clipboard writer; they do not certify real OS clipboard permissions or physical shortcut routing.

- `npm test` runs the dependency-free Node suite. `npm run test:browser` needs Chrome/Chromium/Edge (or `CHROME_PATH`) and Java for the bundled PlantUML jar. It exercises the production webview with a test VS Code message bridge, and loads a generated extension companion through the standalone application's actual file input and clicks its note.
- Import deliberately inserts at the current selection and keeps the VS Code document identity. It imports inline formatting and common presentation declarations, not application scripts, external stylesheets or a full browser CSS cascade. Explicit export uses a save dialog; normal Ctrl+S still saves the source and its sibling layer.
- Synthetic key events verify what happens once the event reaches the webview, not physical key routing under every VS Code keymap. Camera/microphone permissions and real clipboard behavior should be checked on the target desktop. S3 and MathML cleanup remain deliberate exclusions.
