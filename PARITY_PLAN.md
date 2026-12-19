# Standalone to VS Code parity

Reference: the local spectralMultiCursor.html, December 12, 2026. Compare operations available from controls, key handlers, JS Cmd, and saved documents. Function counts are misleading: the standalone file contains duplicate declarations, browser plumbing and private helpers. The extension also has capabilities of its own.

| Stage | Workflows and differences found at baseline |
|---|---|
| 1. Commands and selection | Bridge standalone snapshot, cleanup, case and line-filter names to existing operations. Custom wordbridge connectors, F8 accumulating token picker, Ctrl+H help, remove cursors within a selection, generated text at cursors. |
| 2. Review | diffnotes already exists. Gaps include diffhl by color, sorted modes, bounded line-anchored word/character comparison, normalization options and refreshing the open comparison. |
| 3. Authoring | F9 raster annotation, nearest-image geometry, two-corner image map links on collapsed selections, rescaling hotspots, slideTemplate navigation, Java probe insertion, dark view. |
| 4. Conversion | LaTeX text and clipboard commands, richer Markdown lists, fences, tables, math annotations and inline parsing. Check rich text survives projection and reopening. |
| 5. Interaction fidelity | Persistent highlighter brush, per-swatch color customization, applying combined font and emphasis, clearing a partial highlight, search across inline formatting and explicit lines, per-color results recall, draggable results, rich snippets, visual-line yank/delete, shortcut variants. |
| 6. File and host workflows | Browser file input can combine files; extension opens a VS Code document and writes its sibling layer. Browser downloads, clipboard-on-export and suggested filenames differ from normal Ctrl+S. Preserve source identity and offer explicit import/export where needed. |
| 7. SVG tooling | Keep ordinary SVG image paste separate from inline authoring. Port rotation, scale, labels, rectangular deletion, pan, clipboard and SVG export only with regression checks for insertion, move, PlantUML and undo. |

Already represented: formatting, seven swatches, note create/edit/search, diff pick, attachment, media file embedding, links, rich paste/copy, snapshots, block color, regex substitution, indexed edits, Markdown basics, smart indentation, multi-cursor edits, image scale/iconize, clipboard distribution and command/input dialogs. Some have narrower semantics as listed above.

Project decisions (updated December 13): keep the toolbar hidden on open and omit Save Layer. SVG authoring is now on the agenda; use JS Cmd rather than a row of diagram buttons. S3 credentials/upload and MathML cleanup remain outside this port. Microphone/camera, clipboard access, and key delivery depend on the host. Keep the file-embedding fallback and existing webview CSP.

Acceptance: exercise the normal shortcut or JS Cmd entry point, check cancellation and focus, save/reopen a disposable source and companion after mutations, run the Node suite, and distinguish implementation from webview verification in PARITY_TRACKER.md.
