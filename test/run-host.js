const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spectral-vscode-profile-'));
    try {
        const binary = process.env.VSCODE_PATH || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe');
        const root = path.join(__dirname, '..');
        const env = { ...process.env };
        delete env.ELECTRON_RUN_AS_NODE;
        delete env.VSCODE_IPC_HOOK_CLI;
        const result = await promisify(execFile)(binary, [
            '--user-data-dir=' + path.join(tmp, 'data'), '--extensions-dir=' + path.join(tmp, 'extensions'),
            '--disable-extensions', '--disable-updates', '--disable-workspace-trust', '--skip-welcome',
            '--extensionDevelopmentPath=' + root, '--extensionTestsPath=' + path.join(__dirname, 'extension-host.js')],
        { env, timeout: 90000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
        if (!result.stdout.includes('PASS: registered custom editor')) throw Error('Missing test completion: ' + result.stdout);
        console.log('PASS: VS Code custom editor opened, saved and reopened the fixture.');
    } finally {
        if (path.dirname(tmp) === path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('spectral-vscode-profile-')) {
            try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }
            catch (error) { console.warn('Test profile cleanup: ' + error.message); }
        }
    }
})().catch(error => { console.error(error.stderr || error.message, error.stdout || ''); process.exitCode = 1; });
