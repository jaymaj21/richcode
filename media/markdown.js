// Shared by the webview and the Node tests. Raw input is never interpreted as HTML.
function spectralMarkdownToHtml(markdown) {
    const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    const paragraph = [];
    const lists = [];
    const flush = () => {
        if (paragraph.length) out.push('<p>' + inline(paragraph.splice(0).join(' ').trim()) + '</p>');
    };
    const closeItem = () => { out[out.length - 1] += '</li>'; };
    const closeList = () => { closeItem(); out.push('</' + lists.pop().tag + '>'); };
    const finish = () => { flush(); while (lists.length) closeList(); };
    const cells = line => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(v => v.trim().replace(/\\\|/g, '|'));
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const s = line.trim();
        const fence = s.match(/^(`{3,}|~{3,})\s*([^\s`~]*)\s*$/);
        if (!s) { finish(); continue; }
        if (fence) {
            finish();
            const close = new RegExp('^\\s*' + fence[1][0] + '{' + fence[1].length + ',}\\s*$');
            const body = [];
            while (++i < lines.length && !close.test(lines[i])) body.push(lines[i]);
            out.push('<pre><code' + (fence[2] ? ' class="language-' + escape(fence[2]) + '"' : '') + '>'
                + escape(body.join('\n')) + '</code></pre>');
            continue;
        }
        const head = s.match(/^(#{1,6})\s+(.+)$/);
        const item = line.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/);
        if (head) {
            finish(); out.push('<h' + head[1].length + '>' + inline(head[2]) + '</h' + head[1].length + '>');
        } else if (/^([-*_])\1{2,}$/.test(s)) {
            finish(); out.push('<hr/>');
        } else if (s.startsWith('>')) {
            finish();
            const quote = [s.replace(/^>\s?/, '')];
            while (/^\s*>/.test(lines[i + 1] || '')) quote.push(lines[++i].trimStart().replace(/^>\s?/, ''));
            out.push('<blockquote>' + spectralMarkdownToHtml(quote.join('\n')) + '</blockquote>');
        } else if (s.includes('|') && lines[i + 1]?.includes('|') && cells(lines[i + 1]).every(v => /^:?-{3,}:?$/.test(v))) {
            finish();
            const row = (values, tag) => '<tr>' + values.map(v => '<' + tag + '>' + inline(v) + '</' + tag + '>').join('') + '</tr>';
            out.push('<table><thead>', row(cells(s), 'th'), '</thead><tbody>');
            i++;
            while (lines[i + 1]?.includes('|')) out.push(row(cells(lines[++i]), 'td'));
            out.push('</tbody></table>');
        } else if (item) {
            flush();
            const depth = item[1].replace(/\t/g, '    ').length;
            const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
            while (lists.length && lists.at(-1).depth > depth) closeList();
            if (lists.at(-1)?.depth === depth && lists.at(-1).tag !== tag) closeList();
            if (lists.at(-1)?.depth !== depth) {
                lists.push({ tag, depth }); out.push('<' + tag + '>');
            } else closeItem();
            out.push('<li>' + inline(item[3]));
        } else {
            while (lists.length) closeList();
            paragraph.push(line);
        }
    }
    finish();
    return out.join('\n');

    function escape(text) {
        return text.replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
    }
    function inline(text) {
        // Tokenize protected constructs before emphasis so markers in URLs or code
        // never become formatting, and literal placeholder strings remain literal.
        const token = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)|(!?)\[([^\]]*)\]\(([^\s)]+)(?:\s+"([^"]*)")?\)/g;
        const emphasis = value => escape(value)
            .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>')
            .replace(/(?<!\w)__([^_]+)__(?!\w)/g, '<strong>$1</strong>').replace(/(?<!\w)_([^_]+)_(?!\w)/g, '<em>$1</em>')
            .replace(/~~([^~]+)~~/g, '<del>$1</del>');
        let pos = 0, html = '';
        for (const m of text.matchAll(token)) {
            html += emphasis(text.slice(pos, m.index));
            pos = m.index + m[0].length;
            if (m[1]) {
                const code = /^ .* $/.test(m[2]) && m[2].trim() ? m[2].slice(1, -1) : m[2];
                html += '<code>' + escape(code) + '</code>';
                continue;
            }
            const dest = m[5];
            const scheme = dest.match(/^([a-z][\w.+-]*):/i)?.[1].toLowerCase();
            if ((scheme && !['http','https','mailto'].includes(scheme) && !(m[3] && /^data:image\//i.test(dest)))
                || /[\x00-\x20]/.test(dest)) { html += escape(m[0]); continue; }
            const title = m[6] ? ' title="' + escape(m[6]) + '"' : '';
            html += m[3] ? '<img src="' + escape(dest) + '" alt="' + escape(m[4]) + '"' + title + '/>'
                : '<a href="' + escape(dest) + '"' + title + ' target="_blank" rel="noopener noreferrer">' + emphasis(m[4]) + '</a>';
        }
        return html + emphasis(text.slice(pos));
    }
}

if (typeof module !== 'undefined') module.exports = spectralMarkdownToHtml;
