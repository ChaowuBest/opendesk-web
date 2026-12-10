import { expect, test } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {
    listFileEntries,
    listWorkspaceEntries,
    readTextFile,
    resolveWorkspaceFilePath
} from '../../../main/utils/file-browser.js';

// 夹具依赖创建符号链接，而 Windows 默认不允许普通用户创建（需开发者模式或管理员），
// fs.symlink 会直接 EPERM —— 属环境限制，非实现缺陷，该平台跳过。
const testUnlessWindowsSymlinkDenied = process.platform === 'win32' ? test.skip : test;

test('the registered Electron handlers consume the shared file operations', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'od-file-ipc-'));
    try {
        const file = path.join(root, 'note.txt');
        await fs.writeFile(file, 'content');
        const mainSource = readFileSync(new URL('../../../main/main.ts', import.meta.url), 'utf8');
        expect(mainSource).toContain('registerWorkspaceHandlers(electronChannel');

        const source = ts.createSourceFile(
            'workspace.ts',
            readFileSync(new URL('../../../main/handlers/workspace.ts', import.meta.url), 'utf8'),
            ts.ScriptTarget.Latest,
            true
        );
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        const context = vm.createContext({
            listFileEntries,
            listWorkspaceEntries,
            readTextFile,
            resolveWorkspaceFilePath,
            Setting: { getInstance: () => ({ getEffectiveWorkspace: () => root }) },
            register: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler)
        });
        const visit = (node: ts.Node) => {
            if (
                ts.isCallExpression(node) &&
                node.expression.getText(source) === 'register' &&
                ts.isStringLiteral(node.arguments[0]) &&
                ['fs:listDirectory', 'fs:readTextFile', 'fs:resolveFilePath', 'workspace:listDirectory'].includes(
                    node.arguments[0].text
                )
            ) {
                vm.runInContext(
                    ts.transpileModule(node.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
                        .outputText,
                    context
                );
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
        const invoke = async (channel: string, ...args: unknown[]) => {
            expect(handlers.has(channel)).toBeTruthy();
            return JSON.parse(JSON.stringify(await handlers.get(channel)!({}, ...args)));
        };
        expect(await invoke('fs:readTextFile', file, 2)).toEqual({
            status: 'ok',
            data: { tooLarge: true, size: 7, limit: 2, content: '', binary: false }
        });
        expect((await invoke('fs:readTextFile', file)).data.content).toBe('content');
        expect((await invoke('fs:readTextFile', root)).status).toBe('error');
        expect((await invoke('fs:listDirectory', root)).data[0].name).toBe('note.txt');
        expect((await invoke('workspace:listDirectory', root)).data).toEqual([]);
        expect((await invoke('workspace:listDirectory', root, { includeFiles: true })).data[0].name).toBe('note.txt');
        // handler 统一返回正斜杠（渲染层比较口径），Windows 上 path.join 给的是反斜杠
        expect((await invoke('fs:resolveFilePath', 'note.txt')).data).toBe(file.replace(/\\/g, '/'));
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('text previews preserve empty, binary/image and too-large results after JSON transport', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'od-preview-'));
    try {
        const text = path.join(root, 'text.txt');
        const empty = path.join(root, 'empty.txt');
        const image = path.join(root, 'test.png');
        await fs.writeFile(text, '中文\nhello');
        await fs.writeFile(empty, '');
        await fs.writeFile(image, Buffer.from([137, 80, 78, 71, 0, 13]));
        const wire = async (file: string, limit?: number) =>
            JSON.parse(JSON.stringify(await readTextFile(file, limit)));
        expect(await wire(text, 3)).toEqual({ tooLarge: true, size: 12, limit: 3, content: '', binary: false });
        expect((await wire(text, 0)).content).toBe('中文\nhello');
        expect(await wire(empty)).toEqual({ tooLarge: false, size: 0, limit: 0, content: '', binary: false });
        expect(await wire(image)).toEqual({
            tooLarge: false,
            size: 6,
            limit: 0,
            content: '',
            binary: true,
            dataUri: 'data:image/png;base64,iVBORwAN'
        });
        await expect(readTextFile(root)).rejects.toThrow(/not a file/);
        await expect(readTextFile('')).rejects.toThrow(/filePath is required/);
        await expect(readTextFile(path.join(root, 'missing'))).rejects.toThrow(/ENOENT/);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

testUnlessWindowsSymlinkDenied(
    'directory results preserve sorting, metadata, symlink types and picker filters',
    async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'od-list-'));
        try {
            await fs.mkdir(path.join(root, 'z-directory'));
            await fs.writeFile(path.join(root, 'b.txt'), 'b');
            await fs.writeFile(path.join(root, 'a.png'), 'a');
            await fs.writeFile(path.join(root, '.hidden.txt'), 'h');
            await fs.symlink(path.join(root, 'z-directory'), path.join(root, 'folder-link'));
            const entries = await listFileEntries(root);
            expect(entries.slice(0, 2).map((entry) => entry.name)).toEqual(['folder-link', 'z-directory']);
            expect(entries[0].isSymbolicLink).toBe(true);
            expect(entries[0].isDirectory).toBe(true);
            expect(typeof entries[0].modifiedAt).toBe('number');
            expect(entries.find((entry) => entry.name === 'b.txt')?.size).toBe(1);
            expect((await listWorkspaceEntries(root)).map((entry) => entry.name)).toEqual(['z-directory']);
            expect(
                (await listWorkspaceEntries(root, { includeFiles: true, extensions: ['.txt'] })).map(
                    (entry) => entry.name
                )
            ).toEqual(['z-directory', 'b.txt']);
            expect(
                (await listWorkspaceEntries(root, { includeFiles: true, showHidden: true })).some(
                    (entry) => entry.name === '.hidden.txt'
                )
            ).toBeTruthy();
            await expect(listFileEntries('')).rejects.toThrow(/dirPath is required/);
            await expect(listWorkspaceEntries(path.join(root, 'missing'))).rejects.toThrow(/ENOENT/);
        } finally {
            await fs.rm(root, { recursive: true, force: true });
        }
    }
);

test('relative paths resolve against the selected workspace', () => {
    const root = path.join(os.tmpdir(), 'od-workspace');
    expect(resolveWorkspaceFilePath(' \u200bnotes/../file.txt ', root)).toBe(
        path.join(root, 'file.txt').replace(/\\/g, '/')
    );
    expect(resolveWorkspaceFilePath('~/file.txt', root)).toBe(path.join(os.homedir(), 'file.txt').replace(/\\/g, '/'));
    expect(() => resolveWorkspaceFilePath('', root)).toThrow(/filePath is required/);
});

test('virtual drive view paths resolve to host drive paths on Windows', () => {
    // 模型常从 bash 环境抄来 "/c/..."（MSYS/Git Bash）、"/mnt/c/..."（WSL）或
    // "/C/..."（Dynobox automount）形式。Windows 上 path.resolve 会把它们挂到工作空间
    // 所在盘根下，得到 "C:/c/..." 之类的不存在路径，打开文件时误报不存在。
    const cases: [string, string][] = [
        ['/c/Projects/demo/a.txt', 'C:/Projects/demo/a.txt'],
        ['/mnt/d/demo/a.txt', 'D:/demo/a.txt']
    ];
    const workspace = path.join(os.tmpdir(), 'od-workspace');
    for (const [input, expected] of cases) {
        const resolved = resolveWorkspaceFilePath(input, workspace);
        if (process.platform === 'win32') {
            expect(resolved).toBe(expected);
        } else {
            // POSIX 上这些是真实绝对路径，不能被改写成盘符形式
            expect(resolved).toBe(input);
        }
    }
});
