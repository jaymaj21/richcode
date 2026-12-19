const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

module.exports = test => {
    const source = fs.readFileSync(require.resolve('../media/editor.js'), 'utf8');
    const start = source.indexOf('    function createCommandCatalog(');
    const end = source.indexOf('\n    function commands(', start);
    const create = vm.runInNewContext(source.slice(start, end) + '\ncreateCommandCatalog');
    function setup() {
        const root = { nativeCommand() {}, namespace: { nativeNested() {} } };
        root.self = root;
        Object.defineProperty(root, 'restricted', { get() { throw Error('Denied'); } });
        const application = new Map();
        application.set('editorCommand', { name: 'editorCommand', path: 'editorCommand', fn: () => 42 });
        const catalog = create(root, () => application);
        return { root, application, catalog };
    }
    test('commands discovers closure commands, new globals and dynamically registered plugins', () => {
        const { root, application, catalog } = setup();
        root.extraCommand = () => 'extra';
        application.set('pluginCommand', { name: 'pluginCommand', path: 'pluginCommand', fn: () => 'plugin' });
        const names = Array.from(catalog.commands('COMMAND', { includeBuiltIns: false }));
        assert.deepEqual(names, ['editorCommand', 'extraCommand', 'pluginCommand']);
        assert.equal(catalog.commands('editor', { format: 'entries' })[0].fn(), 42);
        assert.equal(catalog.commands('plugin', { format: 'entries' })[0].fn(), 'plugin');
        assert.equal(catalog.commands('nativeCommand', { format: 'tagged' })[0], 'nativeCommand [built-in]');
    });
    test('commands handles namespace depth, cyclic objects, throwing getters and baseline reset', () => {
        const { root, application, catalog } = setup();
        assert.deepEqual(Array.from(catalog.commands('namespace', { maxDepth: 0 })), []);
        assert.deepEqual(Array.from(catalog.commands('nativeNested')), ['namespace.nativeNested']);
        application.set('commands', { name: 'commands', path: 'commands', fn() {} });
        application.set('resetCommandBaseline', { name: 'resetCommandBaseline', path: 'resetCommandBaseline', fn() {} });
        assert.ok(!catalog.commands().includes('commands'));
        assert.ok(!catalog.commands().includes('resetCommandBaseline'));
        assert.ok(catalog.resetCommandBaseline() > 0);
        assert.deepEqual(Array.from(catalog.commands('', { includeBuiltIns: false })), []);
        root.later = () => {};
        assert.deepEqual(Array.from(catalog.commands('', { includeBuiltIns: false })), ['later']);
    });
};
