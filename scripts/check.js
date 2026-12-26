import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.version, JSON.parse(readFileSync('package.json', 'utf8')).version);
const paths = [
    manifest.background.service_worker, manifest.action.default_popup,
    ...manifest.content_scripts.flatMap(entry => entry.js)
];
for (const path of paths) assert.ok(existsSync(path), '缺少 ' + path);
for (const icons of [manifest.icons, manifest.action.default_icon]) {
    for (const [size, file] of Object.entries(icons)) {
        const png = readFileSync(file);
        assert.equal(png.readUInt32BE(0), 0x89504e47, file);
        assert.equal(png.readUInt32BE(16), Number(size), file);
        assert.equal(png.readUInt32BE(20), Number(size), file);
    }
}
const popup = readFileSync(manifest.action.default_popup, 'utf8');
for (const [, file] of popup.matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.ok(existsSync(join('popup', file)), '缺少弹窗资源 ' + file);
}
let count = 0;
for (const dir of ['background', 'shared', 'content', 'popup', 'tests', 'scripts']) {
    for (const file of readdirSync(dir).filter(name => name.endsWith('.js'))) {
        execFileSync(process.execPath, ['--check', join(dir, file)], {stdio: 'inherit'});
        count++;
    }
}
console.log(`MeloXin 清单、扩展图标尺寸、弹窗资源及 ${count} 个 JS 文件语法检查通过。`);
