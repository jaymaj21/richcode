const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

module.exports = function registerNoteSearchTests(test) {
    const source = fs.readFileSync(require.resolve('../media/editor.js'), 'utf8');
    function setup(texts, legacy = false) {
        const buttons = texts.map(text => ({
            style: {}, scrollIntoView() {},
            getAttribute: name => name === (legacy ? 'onclick' : 'data-message')
                ? (legacy ? `showText('${Buffer.from(text).toString('base64')}')` : Buffer.from(text).toString('base64')) : null
        }));
        const list = { textContent: '', children: [], appendChild(child) { this.children.push(child); } };
        const context = vm.createContext({
            editor: { querySelectorAll: () => buttons, contains: button => buttons.includes(button), focus() {} },
            window: { getSelection: () => ({ removeAllRanges() {}, addRange(range) { context.selected = range.button; } }) },
            document: {
                getElementById: () => ({ checked: false }),
                createRange: () => ({ selectNode(button) { this.button = button; }, cloneRange() { return this; } }),
                createElement: () => ({ children: [], appendChild(child) { this.children.push(child); }, addEventListener(type, fn) { this[type] = fn; } })
            },
            base64DecodeUtf8: value => Buffer.from(value, 'base64').toString('utf8'),
            searchResultsTitle: {}, searchResultsList: list,
            ensureSearchResultsPopup() {}, showSearchResults(matches) { context.shown = matches; },
            setStatus(message) { context.status = message; },
            scheduleSend() { context.sends = (context.sends || 0) + 1; }
        });
        const start = source.indexOf('    function noteSearchRegex(');
        const end = source.indexOf('    function getDiffNoteText(', start);
        vm.runInContext(source.slice(start, end), context);
        const escapeStart = source.indexOf('    function escapeRegex(');
        vm.runInContext(source.slice(escapeStart, source.indexOf('\n    function ', escapeStart + 1)), context);
        return { context, buttons, list, run: command => vm.runInContext(command, context) };
    }

    test('searchnotes searches decoded UTF-8 notes and treats strings literally', () => {
        const { run } = setup(['Érror a.b A.B', 'aXb éRROR']);
        assert.equal(run('searchnotes("a.b").length'), 2);
        assert.equal(run('searchnotes("a.b", {caseSensitive: true}).length'), 1);
        assert.equal(run('searchnotes("érror").length'), 2);
        assert.equal(run('searchnotes("a.b")[1].matchIndex'), 10);
    });
    test('searchnotes supports regex options, legacy notes, and invalid patterns', () => {
        const { run, context } = setup(['error fail', 'FAIL'], true);
        assert.equal(run('searchnotes(/error|fail/i).length'), 3);
        assert.equal(run('searchnotes("error|fail", {regex: true}).length'), 3);
        assert.equal(run('searchnotes("[", {regex: true}).length'), 0);
        assert.match(context.status, /invalid pattern/);
        assert.equal(run('searchnotes("").length'), 0);
    });
    test('searchnotes terminates Unicode zero-width matches and resets regex per note', () => {
        const { run } = setup(['😀', '😀']);
        assert.equal(run('searchnotes(/(?:)/u).length'), 4);
        assert.equal(run('searchnotes(/😀/g).length'), 2);
    });
    test('searchnotes renders safe result text and synchronizes optional coloring', () => {
        const { run, context, buttons, list } = setup(['<script>error</script>', 'fine']);
        assert.equal(run('searchnotes("error", {showResults: true, color: "yellow"}).length'), 1);
        assert.equal(list.children.length, 1);
        assert.equal(list.children[0].children[1].textContent, 'note 1: <script>error</script>');
        assert.equal(typeof list.children[0].click, 'function');
        assert.equal(buttons[0].style.backgroundColor, 'yellow');
        assert.equal(buttons[1].style.backgroundColor, undefined);
        assert.equal(context.sends, 1);
        list.children[0].click();
        assert.equal(context.selected, buttons[0]);
        buttons.shift();
        list.children[0].click();
        assert.match(context.status, /no longer available/);
        run('searchnotes("missing", {showResults: true})');
        assert.equal(context.shown.length, 0);
    });
};
