function spectralLatex(root) {
    function escapeLatex(s) {
      return s
        .replace(/\\/g, '\\textbackslash{}')
        .replace(/([#$%&_{}])/g, '\\$1')
        .replace(/\^/g, '\\textasciicircum{}')
        .replace(/~/g, '\\textasciitilde{}');
    }

    // Try to extract TeX from a <math> element (KaTeX/MathJax usually embed it here)
    function extractTexFromMath(mathEl) {
      // Any <annotation> whose encoding mentions "tex" (case-insensitive)
      const ann = mathEl.querySelector('annotation[encoding*="tex" i]');
      if (ann && ann.textContent.trim()) return ann.textContent.trim();

      // Some renderers stash an alt text; not common, but try.
      const alt = mathEl.getAttribute('alttext') || mathEl.getAttribute('aria-label');
      if (alt && alt.trim()) return alt.trim();

      return null; // no TeX available
    }

    // Decide inline vs display
    function isDisplayMathFromContext(mathEl) {
      if (mathEl.getAttribute('display') === 'block') return true;

      const cont = mathEl.closest('mjx-container, .katex-display, .math-display, div.display, span.display');
      if (cont) {
        if (cont.tagName === 'MJX-CONTAINER') {
          return (cont.getAttribute('display') || '').toLowerCase() === 'true';
        }
        if (cont.classList.contains('katex-display') || cont.classList.contains('math-display')) return true;
      }
      return false;
    }


    // Extract code from pasted ChatGPT/CodeMirror code blocks without losing visual line breaks.
    // textContent ignores <br>, which is why multi-line code was being flattened in verbatim.
    function getPreTextPreservingVisualBreaks(preEl) {
      const codeRoot = findBestCodeRoot(preEl);
      let text = domTextWithCodeLineBreaks(codeRoot);

      return text
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+$/g, ''); // trim only the final padding, not indentation on earlier lines
    }

    function findBestCodeRoot(preEl) {
      // ChatGPT exports often paste as:
      // <pre outer> ... <pre class="cm-content"><code>line<br>line</code></pre> ... </pre>
      // Prefer the innermost/code-editor content, otherwise fall back to the pre itself.
      const selectors = [
        'pre.cm-content code',
        'pre[class*="cm-content"] code',
        '.cm-content code',
        'code'
      ];

      for (const selector of selectors) {
        const matches = Array.from(preEl.querySelectorAll(selector));
        if (matches.length) {
          return matches[matches.length - 1];
        }
      }
      return preEl;
    }

    function domTextWithCodeLineBreaks(root) {
      let out = '';

      function walk(node) {
        if (node.nodeType === Node.TEXT_NODE) {
          out += node.nodeValue || '';
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;

        const el = node;
        const tag = el.tagName.toLowerCase();

        if (tag === 'br') {
          out += '\n';
          return;
        }

        const isCodeMirrorLine = el.classList && el.classList.contains('cm-line');
        const beforeLen = out.length;

        el.childNodes.forEach(walk);

        // Some CodeMirror exports use one div per visual line rather than <br>.
        if (isCodeMirrorLine && out.length > beforeLen && !out.endsWith('\n')) {
          out += '\n';
        }
      }

      walk(root);
      return out;
    }

    // Generic DOM -> LaTeX
    function nodeToLatex(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return escapeLatex(node.nodeValue);
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';

      const el = node;
      const tag = el.tagName.toLowerCase();

      // Math cases
      if (tag === 'math') {
        const tex = extractTexFromMath(el);
        if (tex != null) {
          return isDisplayMathFromContext(el) ? `\\[\n${tex}\n\\]` : `$${tex}$`;
        }
        // Fallback when TeX not embedded: keep a visible marker so you don’t lose it
        return '[MATHML-without-TeX]';
      }
      if (tag === 'mjx-container') {
        // MathJax v3: real <math> is inside <mjx-assistive-mml>
        const m = el.querySelector('math');
        if (m) return nodeToLatex(m);
      }
      if (tag === 'span' && el.classList.contains('katex')) {
        // KaTeX: <span class="katex"><span class="katex-mathml"><math>...</math></span>...</span>
        const m = el.querySelector('.katex-mathml math');
        if (m) return nodeToLatex(m);
      }

      // Simple structure/formatting
      if (tag === 'br') return '\n';

      if (tag === 'p') return childrenToLatex(el).trimEnd() + '\n\n';
      if (tag === 'div') {
        // Treat as paragraph if it looks blocky; otherwise inline
        const text = childrenToLatex(el);
        const blockish = /^(p|div|ul|ol|pre|table|blockquote|h[1-6])$/.test(
          Array.from(el.children)[0]?.tagName?.toLowerCase() || ''
        );
        return blockish ? text : text + '\n';
      }

      if (/^h[1-6]$/.test(tag)) {
        const content = childrenToLatex(el).trim();
        return `\\paragraph*{${content}}\\mbox{}\\par\n\n`;
      }

      if (tag === 'strong' || tag === 'b') return `\\textbf{${childrenToLatex(el)}}`;
      if (tag === 'em' || tag === 'i') return `\\emph{${childrenToLatex(el)}}`;
      if (tag === 'u') return `\\underline{${childrenToLatex(el)}}`;
      if (tag === 'code' && el.closest('pre')) {
        // handled by the nearest <pre>; do not escape or recurse here.
        return '';
      }
      if (tag === 'code') {
        return `\\texttt{${escapeLatex(el.textContent)}}`;
      }
      if (tag === 'pre') {
        // Safest for arbitrary code. Use DOM-aware extraction because ChatGPT
        // code blocks often contain nested spans and <br> elements; textContent
        // would flatten those line breaks.
        const codeText = getPreTextPreservingVisualBreaks(el);
        return `\\begin{verbatim}\n${codeText}\n\\end{verbatim}\n\n`;
      }

      if (tag === 'blockquote') {
        return `\\begin{quote}\n${childrenToLatex(el).trim()}\n\\end{quote}\n\n`;
      }

      if (tag === 'ul' || tag === 'ol') {
        const env = tag === 'ul' ? 'itemize' : 'enumerate';
        let body = '';
        el.querySelectorAll(':scope > li').forEach(li => {
          body += '\\item ' + childrenToLatex(li).trim() + '\n';
        });
        return `\\begin{${env}}\n${body}\\end{${env}}\n\n`;
      }
      if (tag === 'li') return '\\item ' + childrenToLatex(el).trim() + '\n';

      if (tag === 'a') {
        const href = el.getAttribute('href') || '';
        const text = childrenToLatex(el) || href;
        // \href needs hyperref; if you’re not using it, switch to \url
        return `\\href{${href}}{${text}}`;
      }

      // Tables (very simple): convert to a tabular with pipes
      if (tag === 'table') {
        const rows = Array.from(el.querySelectorAll(':scope > tbody > tr, :scope > tr'));
        const colCount = Math.max(
          1,
          ...rows.map(r => r.querySelectorAll(':scope > th, :scope > td').length)
        );
        const cols = 'l'.repeat(colCount).split('').join(' | ');
        let lines = `\\begin{tabular}{${cols}}\n\\hline\n`;
        rows.forEach((r, idx) => {
          const cells = Array.from(r.querySelectorAll(':scope > th, :scope > td'))
            .map(c => childrenToLatex(c).trim().replace(/\n+/g,' '));
          lines += cells.join(' & ') + ' \\\\ \\hline\n';
        });
        lines += '\\end{tabular}\n\n';
        return lines;
      }

      // Default: just recurse
      return childrenToLatex(el);
    }

    function childrenToLatex(el) {
      let out = '';
      el.childNodes.forEach(n => { out += nodeToLatex(n); });
      return out;
    }


    function cleanLatexOutsideVerbatim(latex) {
      const pieces = latex.split(/(\\begin\{verbatim\}[\s\S]*?\\end\{verbatim\})/g);
      return pieces.map(piece => {
        if (piece.startsWith('\\begin{verbatim}')) return piece;
        return piece
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n{3,}/g, '\n\n');
      }).join('').trim();
    }
    return cleanLatexOutsideVerbatim(childrenToLatex(root));
}
