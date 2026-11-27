import { describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// locale/index.ts 在 jest ESM VM 下 createRequire 与内置 require 冲突，mock 掉
jest.unstable_mockModule('../../../main/applications/terminal/locale/index.js', () => ({
    t: (key: string, params?: Record<string, string>) => (params ? `${key}:${JSON.stringify(params)}` : key)
}));

const { bridgeSiblingResources, resignCopyForExec, scanExecutablePathMaxUps } =
    await import('../../../main/applications/terminal/sandboxes/darwin-sandbox.js');

const darwinOnly = process.platform === 'darwin' ? describe : describe.skip;

const MARKER = '.opendesk-bridged';

interface Layout {
    root: string;
    origDir: string;
    hashDir: string;
    tool: string;
    copyTool: string;
}

/** 造"原二进制目录 + 重签副本目录"，模拟 tsgo 的 lib.d.ts 布局 */
function setup(): Layout {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-bridge-'));
    const origDir = path.join(root, 'orig');
    const hashDir = path.join(root, 'cache', 'hash');
    fs.mkdirSync(origDir, { recursive: true });
    fs.mkdirSync(hashDir, { recursive: true });
    const tool = path.join(origDir, 'tool');
    fs.writeFileSync(tool, 'binary');
    fs.writeFileSync(path.join(origDir, 'lib.d.ts'), 'reference');
    fs.mkdirSync(path.join(origDir, 'lib'));
    fs.writeFileSync(path.join(origDir, 'lib', 'es2022.d.ts'), 'nested');
    fs.writeFileSync(path.join(origDir, '.tmp.42'), 'tmp');
    fs.writeFileSync(path.join(origDir, '.opendesk-framework-home'), '/x');
    fs.writeFileSync(path.join(origDir, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(origDir, 'helper'), '#!/bin/sh\n', { mode: 0o755 });
    const copyTool = path.join(hashDir, 'tool');
    fs.writeFileSync(copyTool, 'resigned');
    return { root, origDir, hashDir, tool, copyTool };
}

function readMarker(copyDir: string): string | null {
    try {
        return fs.readFileSync(path.join(copyDir, MARKER), 'utf8');
    } catch {
        return null;
    }
}

darwinOnly('bridgeSiblingResources', () => {
    test('镜像原目录的同级数据资源（tsgo lib.d.ts 场景）', () => {
        const { root, origDir, hashDir, tool, copyTool } = setup();
        try {
            expect(bridgeSiblingResources(tool, hashDir, hashDir, 0)).toBe(true);

            const dts = path.join(hashDir, 'lib.d.ts');
            expect(fs.lstatSync(dts).isSymbolicLink()).toBe(true);
            // 原目录路径经 realpath 归一（/var → /private/var）：断言指向原文件
            expect(fs.realpathSync(dts)).toBe(fs.realpathSync(path.join(origDir, 'lib.d.ts')));
            expect(fs.readFileSync(dts, 'utf8')).toBe('reference');

            // 子目录是真实目录（镜像语义），资源文件才是链接
            const libDir = path.join(hashDir, 'lib');
            expect(fs.lstatSync(libDir).isDirectory()).toBe(true);
            expect(fs.lstatSync(libDir).isSymbolicLink()).toBe(false);
            const nested = path.join(libDir, 'es2022.d.ts');
            expect(fs.lstatSync(nested).isSymbolicLink()).toBe(true);
            expect(fs.readFileSync(nested, 'utf8')).toBe('nested');

            // 副本二进制本体不被替换
            expect(fs.lstatSync(copyTool).isFile()).toBe(true);
            expect(fs.readFileSync(copyTool, 'utf8')).toBe('resigned');

            // marker 记录 v2 与原目录
            expect(readMarker(hashDir)?.split('\n')[0]).toBe('v2');
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('隐藏条目与可执行文件不镜像（安全面：不把可执行文件暴露到缓存目录）', () => {
        const { root, hashDir, tool } = setup();
        try {
            bridgeSiblingResources(tool, hashDir, hashDir, 0);
            for (const name of ['.tmp.42', '.opendesk-framework-home', '.env', 'helper']) {
                expect(fs.existsSync(path.join(hashDir, name))).toBe(false);
            }
            // 数据资源照常镜像
            expect(fs.existsSync(path.join(hashDir, 'lib.d.ts'))).toBe(true);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('marker 命中后不再扫目录（删掉的链接不会被重建）', () => {
        const { root, hashDir, tool } = setup();
        try {
            bridgeSiblingResources(tool, hashDir, hashDir, 0);
            const dts = path.join(hashDir, 'lib.d.ts');
            fs.rmSync(dts);
            expect(bridgeSiblingResources(tool, hashDir, hashDir, 0)).toBe(false);
            expect(fs.existsSync(dts)).toBe(false);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('同一 hash 被另一个原目录复用：旧链接改指新目录，旧目录独有条目消失', () => {
        const { root, hashDir, tool } = setup();
        try {
            fs.writeFileSync(path.join(path.dirname(tool), 'extra.d.ts'), 'extra');
            const origB = path.join(root, 'orig-b');
            fs.mkdirSync(origB, { recursive: true });
            const toolB = path.join(origB, 'tool');
            fs.writeFileSync(toolB, 'binary');
            fs.writeFileSync(path.join(origB, 'lib.d.ts'), 'B');

            bridgeSiblingResources(tool, hashDir, hashDir, 0);
            expect(bridgeSiblingResources(toolB, hashDir, hashDir, 0)).toBe(true);

            expect(fs.realpathSync(path.join(hashDir, 'lib.d.ts'))).toBe(fs.realpathSync(path.join(origB, 'lib.d.ts')));
            // 旧目录独有的条目不得残留
            expect(fs.existsSync(path.join(hashDir, 'extra.d.ts'))).toBe(false);
            expect(fs.existsSync(path.join(hashDir, 'lib'))).toBe(false);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('原路径不存在时静默返回（不改缓存目录）', () => {
        const { root, hashDir } = setup();
        try {
            expect(bridgeSiblingResources(path.join(root, 'missing', 'tool'), hashDir, hashDir, 0)).toBe(false);
            expect(fs.readdirSync(hashDir)).toEqual(['tool']);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('v1 marker 触发重建：扁平目录 symlink 换成真实目录、可执行/隐藏链接被摘掉', () => {
        const { root, origDir, hashDir, tool } = setup();
        try {
            // 手工造 v1 现场：目录、可执行文件、隐藏条目都以 symlink 形式存在
            fs.symlinkSync(path.join(origDir, 'lib'), path.join(hashDir, 'lib'));
            fs.symlinkSync(path.join(origDir, 'lib.d.ts'), path.join(hashDir, 'lib.d.ts'));
            fs.symlinkSync(path.join(origDir, 'helper'), path.join(hashDir, 'helper'));
            fs.symlinkSync(path.join(origDir, '.env'), path.join(hashDir, '.env'));
            fs.mkdirSync(path.join(origDir, '.git'));
            fs.symlinkSync(path.join(origDir, '.git'), path.join(hashDir, '.git'));
            fs.writeFileSync(path.join(hashDir, MARKER), `v1\n${fs.realpathSync(origDir)}\n`);

            expect(bridgeSiblingResources(tool, hashDir, hashDir, 0)).toBe(true);

            expect(fs.lstatSync(path.join(hashDir, 'lib')).isDirectory()).toBe(true);
            expect(fs.lstatSync(path.join(hashDir, 'lib')).isSymbolicLink()).toBe(false);
            expect(fs.existsSync(path.join(hashDir, 'helper'))).toBe(false);
            // v1 把隐藏条目也做成了链接：迁移时必须一并摘掉（安全面）
            expect(fs.existsSync(path.join(hashDir, '.env'))).toBe(false);
            expect(fs.existsSync(path.join(hashDir, '.git'))).toBe(false);
            expect(readMarker(hashDir)?.split('\n')[0]).toBe('v2');
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('镜像条目超预算整体放弃（不建半套、不写 marker）', () => {
        const { root, origDir, hashDir, tool } = setup();
        try {
            for (let i = 0; i < 1100; i++) {
                fs.writeFileSync(path.join(origDir, `data-${i}.bin`), 'x');
            }
            expect(bridgeSiblingResources(tool, hashDir, hashDir, 0)).toBe(false);
            expect(fs.readdirSync(hashDir)).toEqual(['tool']);
            expect(readMarker(hashDir)).toBeNull();
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('祖先层超预算只跳过该层，不拖累 level 0 的同级资源', () => {
        // 回归：祖先层（/opt/homebrew、/usr 之类）条目数常常上千，若与 level 0
        // 共享预算，最需要镜像的同级资源会因祖先层超限而整体放弃
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-bridge-budget-'));
        try {
            const prefix = path.join(root, 'prefix');
            const binDir = path.join(prefix, 'bin');
            const shareDir = path.join(prefix, 'share');
            const hashDir = path.join(root, 'cache', 'hash');
            const copyDir = path.join(hashDir, 'prefix', 'bin');
            fs.mkdirSync(binDir, { recursive: true });
            fs.mkdirSync(shareDir, { recursive: true });
            fs.mkdirSync(copyDir, { recursive: true });
            const tool = path.join(binDir, 'tool');
            fs.writeFileSync(tool, 'binary');
            fs.writeFileSync(path.join(copyDir, 'tool'), 'resigned');
            fs.writeFileSync(path.join(binDir, 'lib.d.ts'), 'reference');
            fs.writeFileSync(path.join(shareDir, 'data'), 'shared');
            for (let i = 0; i < 1100; i++) {
                fs.writeFileSync(path.join(prefix, `bulk-${i}.dat`), 'x');
            }

            expect(bridgeSiblingResources(tool, copyDir, hashDir, 1)).toBe(true);

            // level 0 照常镜像
            expect(fs.realpathSync(path.join(copyDir, 'lib.d.ts'))).toBe(
                fs.realpathSync(path.join(binDir, 'lib.d.ts'))
            );
            // 超限的祖先层被跳过（不建半套）
            expect(fs.existsSync(path.join(hashDir, 'prefix', 'share'))).toBe(false);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('镜像祖先层：<exe>/../share 可见，且不越过 hash 目录', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-bridge-ups-'));
        try {
            const prefix = path.join(root, 'prefix');
            const binDir = path.join(prefix, 'bin');
            const shareDir = path.join(prefix, 'share');
            const cacheRoot = path.join(root, 'cache');
            const hashDir = path.join(cacheRoot, 'hash');
            const copyDir = path.join(hashDir, 'prefix', 'bin');
            fs.mkdirSync(binDir, { recursive: true });
            fs.mkdirSync(shareDir, { recursive: true });
            fs.mkdirSync(copyDir, { recursive: true });
            fs.writeFileSync(path.join(shareDir, 'data'), 'shared');
            const tool = path.join(binDir, 'tool');
            fs.writeFileSync(tool, 'binary');
            fs.writeFileSync(path.join(copyDir, 'tool'), 'resigned');

            expect(bridgeSiblingResources(tool, copyDir, hashDir, 1)).toBe(true);

            const mirrored = path.join(hashDir, 'prefix', 'share');
            expect(fs.lstatSync(mirrored).isDirectory()).toBe(true);
            expect(fs.realpathSync(path.join(mirrored, 'data'))).toBe(fs.realpathSync(path.join(shareDir, 'data')));
            // 缓存根不被污染
            expect(fs.existsSync(path.join(cacheRoot, 'share'))).toBe(false);
            expect(fs.existsSync(path.join(hashDir, 'share'))).toBe(false);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('同一内容的多个 basename 共用 hash 目录时，各自都得到重签副本而非镜像链接', () => {
        // 回归（沙箱失效）：/usr/bin 下 78 个 xcode-select tool-shim 是同一份
        // 二进制 → 共享同一 hash 目录。若把镜像留下的 symlink 当成"已重签副本"
        // 直接返回，进程会以未重签的平台二进制启动（dyld 忽略注入 = 沙箱失效）。
        const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-resign-shared-'));
        try {
            const first = resignCopyForExec('/usr/bin/python3', cache);
            const second = resignCopyForExec('/usr/bin/lipo', cache);
            expect(first).toBeTruthy();
            expect(second).toBeTruthy();
            expect(path.basename(first!)).toBe('python3');
            expect(path.basename(second!)).toBe('lipo');
            // 副本层级一致（同内容二进制 → 同 max_ups → 同一目录）
            expect(path.dirname(first!)).toBe(path.dirname(second!));
            expect(fs.lstatSync(first!).isFile()).toBe(true);
            expect(fs.lstatSync(second!).isFile()).toBe(true);
            // 重签副本必须真的重签过（adhoc），仍带平台身份就说明 exec 时注入被忽略
            const probe = spawnSync('/usr/bin/codesign', ['-dvvv', second!], { encoding: 'utf8' });
            expect(`${probe.stdout}${probe.stderr}`).toContain('adhoc');
        } finally {
            fs.rmSync(cache, { recursive: true, force: true });
        }
    });

    test('非镜像语义的 symlink（dylib 依赖桥接）不被删除阶段误摘', () => {
        const { root, origDir, hashDir, tool } = setup();
        try {
            const syslib = path.join(root, 'syslib');
            fs.mkdirSync(syslib, { recursive: true });
            const dylib = path.join(syslib, 'libfoo.dylib');
            fs.writeFileSync(dylib, 'dylib', { mode: 0o755 });
            // 模拟依赖桥接：副本目录里的 dylib 链接指向原目录树之外
            const link = path.join(hashDir, 'libfoo.dylib');
            fs.symlinkSync(dylib, link);
            fs.writeFileSync(path.join(hashDir, MARKER), `v1\n${fs.realpathSync(origDir)}\n`);

            expect(bridgeSiblingResources(tool, hashDir, hashDir, 0)).toBe(true);
            expect(fs.realpathSync(link)).toBe(fs.realpathSync(dylib));
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('scanExecutablePathMaxUps 对无 @executable_path 依赖的 shell 返回 0', () => {
        // 与原生侧 scan_executable_path_max_ups 的实测结果一致（/bin/zsh 等
        // 系统 shell 无 @executable_path 依赖 → 副本目录不镜像祖先层）
        expect(scanExecutablePathMaxUps('/bin/zsh')).toBe(0);
        expect(scanExecutablePathMaxUps('/bin/bash')).toBe(0);
        // 非 Mach-O（脚本/不存在）：0
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-scan-'));
        try {
            const script = path.join(dir, 'tool.sh');
            fs.writeFileSync(script, '#!/bin/sh\n');
            expect(scanExecutablePathMaxUps(script)).toBe(0);
            expect(scanExecutablePathMaxUps(path.join(dir, 'missing'))).toBe(0);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
