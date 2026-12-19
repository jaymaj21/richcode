# Local Testing Instructions

These steps assume VS Code is installed.

## 1. Open The Extension Project

Open the extension checkout root in VS Code: the folder containing `package.json`
and `extension.js`. This applies to both the workbench extension directory and
the public repository checkout.

## 2. Check JavaScript Syntax

From a terminal in the extension checkout root, run:

```powershell
npm run lint
npm test
```

There are no npm dependencies for this prototype.

## 3. Launch The Extension Host

In VS Code:

1. Open `Run and Debug`.
2. Choose `Run Extension`.
3. Press `F5`.

This opens an Extension Development Host window.

## 4. Open A Test File

In the Extension Development Host:

1. Open a writable test folder.
2. Create `Myclass.java`.
3. Add repeated words and a few indented lines.

Example:

```java
public class Myclass {
    public static void main(String[] args) {
        int count = 0;
        count = count + 1;
    }
}
```

## 5. Open The Spectral Web Editor

With the file active:

1. Press `Ctrl+Shift+P`.
2. Run `Spectral Web: Open Rich Editor`.

Alternatively use `Open With... -> Spectral Web Rich Editor`.

## 6. Exercise The HTML Layer

In the editor:

1. Select text and apply bold, italic, underline, and clear formatting.
2. Use the remove bold, remove italic, and remove underline controls on formatted selections.
3. Use `Bold L` and `Bold R` and confirm longer words are half-bolded.
4. Apply each of the seven highlighter swatches.
5. Type a regex into a colored search box and press Enter.
6. Enable `Results`, repeat a regex search, and confirm the results panel lists clickable matches with context.
7. Use `H*` with multiple regex lines and confirm several colors are applied.
7. Select text and press `Ctrl+1`; confirm search box 1 receives/focuses the selected text if the host does not intercept the shortcut.
8. Press `Ctrl+Alt+/` and confirm the multi-regex popup opens.
9. Use `Clear Highlights` or `Ctrl+Alt+C` and confirm temporary highlights are removed.
10. Highlight a few lines, use `Keep HL Lines`, and confirm only highlighted lines remain.
11. Recreate the sample, highlight a few lines, use `Delete HL Lines`, and confirm highlighted lines are removed.
12. Repeat the highlighted-line operations with `Ctrl+Alt+Shift+K` and `Ctrl+Alt+Shift+D`.
13. Select several lines, press `Tab`, and confirm all selected lines are indented by four spaces.
14. Press `Shift+Tab` on the selected lines and confirm indentation is removed.
15. Place a caret with no selection, press `Tab`, and confirm four spaces are inserted.
16. Press `Shift+Tab` after those spaces and confirm they are removed.
17. Select text and try `UC`, `LC`, `TC`, `camel`, `snake`, and `kebab`; confirm each replaces the selected text with the expected case form.
18. Enter text such as `v007 item-2 plain5`, select it, click `Incr Int`, enter `v\\d+|item-?\\d+, 2`, and confirm only matching integers are incremented with padding preserved.
19. Select a sentence and click `WC`; confirm the status bar shows the word count.
20. Type literal text like `<strong>bold</strong>`, select it, press `Ctrl+i`, and confirm it becomes bold HTML.
21. Place the caret with no selection, click `HTML`, enter `<em>inserted</em>`, and confirm parsed HTML appears at the caret.
21. Type Markdown such as `# Title`, `**bold**`, and a fenced code block, click `Render MD`, and confirm it becomes HTML.
22. Select part of the rendered content, click `Copy MD`, paste into a plain-text scratch buffer, and confirm the selection appears as Markdown.
23. Clear the selection, click `Copy MD`, paste into a plain-text scratch buffer, and confirm the whole editor is exported as Markdown.
24. Insert a small inline SVG with `HTML` and confirm it remains as ordinary rich editor content.
25. Click `JS Cmd` or press `Ctrl+q`, enter `snake`, and confirm the selected text is transformed to snake case.
27. Reopen `JS Cmd`, press `ArrowUp`, and confirm command history recalls the previous command.
28. Reopen `JS Cmd`, press `Esc`, and confirm only the popup closes.
29. Use `JS Cmd` with `flattenParagraphsInEditor`, `removeEmptyLinesFromEditor`, or `removeAllButtonsFromEditor` on suitable sample HTML and confirm the DOM cleanup occurs.
24. Place the caret in the editor, click `+ Media`, pick an audio or video file, and confirm it is inserted at the caret.
25. Press `Ctrl+S`, reopen the companion HTML, and confirm the saved video still plays.
26. Use `JS Cmd` with `media` and confirm it follows the same file-embedding path.
27. Confirm the toolbar area starts hidden, press `Ctrl+b` to show it, then press `Ctrl+b` again and confirm it hides.
28. Press `Ctrl+Alt+S`, make an edit, then use `Ctrl+Alt+z` and confirm the snapshot is restored.
29. Use `Redo Snap` or `Ctrl+Alt+y` and confirm the later state returns.
30. Select a multi-line paragraph, click `Reflow`, enter `40`, and confirm selected text is rewrapped near that column. Repeat through `JS Cmd` with `reflow(60)`.
31. Select a word, click `Explain`, enter explanation text, and confirm the selection receives a dotted underline with the text as tooltip.
32. Repeat with `Ctrl+Alt+1`.
33. Press `Ctrl+Alt+n`; confirm line numbers appear.
34. Press `Ctrl+S`, reopen the companion HTML, and confirm `.line-number` spans were not saved.
35. Toggle line numbers off and confirm they disappear.
36. Click `Reverse Lines` with no selection and confirm all lines reverse while inline markup stays attached to each line.
37. Select a few adjacent lines, click `Reverse Lines`, and confirm only that selected line block reverses.
38. Place the caret on an indented formatted line, run `y` from `JS Cmd`, paste into an HTML-aware target, and confirm formatting plus indentation survive.
39. Place the caret on another line, run `d` from `JS Cmd`, and confirm the line is copied to the clipboard and removed from the editor.
38. Use `JS Cmd` with `showInsertAtIndexPopup()`, enter `2.0` on the first line and text on following lines, and confirm the text appears at the start of line 2.
39. Use `JS Cmd` with `showCursorAtIndexPopup()`, enter `1.end`, and confirm a cursor appears at the end of line 1.
40. Use `JS Cmd` with `showSelectByIndexPopup()`, enter `1.0` then `1.end`, and confirm line 1 is selected.
41. Place the caret after `{`, press `Enter`, and confirm the new line is indented one extra level.
42. Place the caret between `{}` and press `Enter`; confirm the caret lands on an indented middle line and `}` moves to the following line.
43. Type `{` in normal editing and confirm `{}` is inserted with the caret between.
44. On an indentation-only line, type `}` and confirm one indentation level is removed before the closing brace is inserted.
45. Use `Find & Replace` to replace a repeated text token.
46. Use `Sanitize` on indented content and confirm leading spaces are preserved visually.
47. Add `mprewriter.scope_START(42);` on its own line, click `Instr Clean`, and confirm the probe is removed while line breaks remain sensible.
48. Create several consecutive blank lines, run `tidyBlankLines()` from `JS Cmd`, and confirm they collapse to at most two blank lines.
49. Select a word, click `Target`, select another phrase, click `Link`, then click the created link and confirm the target is selected.
50. Select text, click `Ext Link`, enter a URL, and confirm the selected text becomes an external link.
51. Double-click `count` and confirm all whole-word occurrences are highlighted.
52. Press `Ctrl+M`, enter a note, and confirm a small note button is inserted.
53. Click the note button and confirm the popup reopens with the note text.
54. Select formatted content with a note or internal link, copy, and paste into an HTML-aware target; confirm formatting/metadata survives without cursor or line-number spans.
55. Insert or paste an image, select it, use `Iconize Images` or `Ctrl+Alt+P`, and confirm it becomes a reveal button.
56. Click the image reveal button and confirm the original image opens in the webview popup.
57. Save/reopen and confirm the image reveal button still works from the companion HTML.
58. Insert or paste another image, select it, use `Scale Images` or `Ctrl+Alt+p`, enter `50`, and confirm the image width is reduced.
59. Click `Help` and confirm a command popup opens and closes.
60. Select text, use `Attach` or `Ctrl+Alt+q`, and confirm the selected text becomes the download link label.
61. Select text and press `Ctrl+Alt+r`; confirm speech starts if speech synthesis is available in the webview, then click `Stop Speech` and confirm it stops.
62. Select several lines and click `Add n-Cursors`; confirm cursors appear at selected line starts.
63. Click `Add n-Cursors` with no selection, click inside the editor to add cursors, then click it again to exit cursor mode.
64. Type a character and confirm it appears at every cursor.
65. Press `Enter`, `Tab`, `Backspace`, `Delete`, `ArrowLeft`, and `ArrowRight` with cursors active and confirm each applies across cursors, including at explicit line breaks.
66. Copy plain text, paste with cursors active, and confirm it inserts at every cursor.
67. Copy formatted HTML from a browser or rich source, paste with cursors active, and confirm the HTML is inserted at every cursor.
68. Copy an image, paste with cursors active, and confirm an inline image appears at every cursor when the clipboard exposes an image file.
69. With no active cursors, put the caret on a line, copy several newline-separated words, press `Ctrl+Alt+V`, and confirm they append to successive line ends.
70. Repeat with `Ctrl+Alt+v` and confirm they prepend to successive line starts.
71. Place the cursor next to `{`, `}`, `(`, `)`, `[`, or `]`, press `Ctrl+Alt+M`, and confirm the pair is highlighted.
72. Open `Find & Replace`, check `Place cursors only`, enter a repeated token, and confirm cursors are placed at matches.
73. Select several lines and right-click `Add n-Cursors`; confirm cursors appear at selected line ends.
74. Click `Enum Cursors`; confirm labels are inserted as `#1`, `#2`, ... in visible left-to-right order.
75. Place cursors before spaces and click `Align /w Cursors`; confirm one following space/tab is removed per cursor, non-space characters are left unchanged, and the cursors remain active.
76. Place cursors after spaces and right-click `Align /w Cursors`; confirm one preceding space/tab is removed per cursor, non-space characters are left unchanged, and the cursors remain active.
77. Add cursors on a few highlighted/formatted lines and use `Ctrl+Alt+K`; confirm only those lines remain and their formatting survives.
78. Recreate the sample, add cursors, and try `Ctrl+Alt+K`; confirm it also keeps cursor lines.
79. Recreate the sample, add cursors, and use `Delete Lines` or `Ctrl+Alt+D`; confirm cursor lines are removed.
80. Click `Clear n-Cursors`.
81. Toggle `Editable` and `Wrap lines`.
82. Press `Ctrl+S`.

Expected result:

- `Myclass.java` is updated from the webview's plain-text projection.
- `Myclass.java.html` is written next to it.
- The companion HTML contains `<div id="editor"`.
- Reopening with `Spectral Web: Open Rich Editor` restores the rich HTML from `Myclass.java.html`.

## 7. Compare With `html2text.js`

The webview plain-text projection intentionally mirrors `html2text.js`. To compare manually, from the parent folder you can run:

```powershell
node html2text.js path\to\Myclass.java.html path\to\extracted.java
```

Then compare `extracted.java` with `Myclass.java`.

## Troubleshooting

If the command does not appear, make sure the opened VS Code folder is the extension checkout root containing `package.json`, then reload the Extension Development Host.

If the companion file does not appear, save from inside the Spectral Web editor with `Ctrl+S`.

## Optional standalone parity fixture

The webview suite runs from the extension checkout. To also compare against the
standalone browser editor, set `SPECTRAL_STANDALONE_HTML` to the absolute path of
`spectralMultiCursor.html` before running `npm run test:browser`. The workbench
uses its sibling standalone file by default; checkouts without that optional
fixture skip the standalone comparison.
