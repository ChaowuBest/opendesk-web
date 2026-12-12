import { describe, expect, test } from '@jest/globals';
import { filePathToFileUrl } from '../../../../common/file-url.js';
import {
    normalizeExplorerFilePath,
    buildFileBreadcrumbSegments,
    parentDirPath,
    explorerPathsEqual,
    isPathUnder,
    normalizeVirtualDrivePath
} from '../../../../common/utils/path.js';

describe('normalizeExplorerFilePath', () => {
    test('converts backslashes to forward slashes', () => {
        expect(normalizeExplorerFilePath('D:\\Projects\\OpenDesk\\src\\main\\aikernel\\tool.ts')).toBe(
            'D:/Projects/OpenDesk/src/main/aikernel/tool.ts'
        );
        // 已为正斜杠的路径保持原样
        expect(normalizeExplorerFilePath('D:/Projects/OpenDesk/src/main.ts')).toBe('D:/Projects/OpenDesk/src/main.ts');
        // 历史消息中的 POSIX 盘符前缀形式也规范化
        expect(normalizeExplorerFilePath('/C:/Users/tester/a.txt')).toBe('C:/Users/tester/a.txt');
    });
});

describe('parentDirPath', () => {
    test('handles backslash Windows paths', () => {
        // 反斜杠路径必须返回真实父目录，而不是路径自身（旧逻辑的 bug 根因）
        expect(parentDirPath('D:\\Projects\\OpenDesk\\src\\main\\aikernel\\tool.ts')).toBe(
            'D:/Projects/OpenDesk/src/main/aikernel'
        );
        expect(parentDirPath('D:/Projects/OpenDesk/src/main/aikernel/tool.ts')).toBe(
            'D:/Projects/OpenDesk/src/main/aikernel'
        );
        // 盘符根 / 根级路径返回自身（边界）
        expect(parentDirPath('D:/Projects')).toBe('D:');
        expect(parentDirPath('D:')).toBe('D:');
        expect(parentDirPath('tool.ts')).toBe('tool.ts');
    });
});

describe('buildFileBreadcrumbSegments', () => {
    test('builds hierarchy for forward-slash path inside workspace', () => {
        const segments = buildFileBreadcrumbSegments(
            'D:/Projects/OpenDesk/src/main/aikernel/tool.ts',
            'D:/Projects/OpenDesk'
        );
        expect(segments).toEqual([
            { name: 'src', dir: 'D:/Projects/OpenDesk/src' },
            { name: 'main', dir: 'D:/Projects/OpenDesk/src/main' },
            { name: 'aikernel', dir: 'D:/Projects/OpenDesk/src/main/aikernel' },
            { name: 'tool.ts', dir: 'D:/Projects/OpenDesk/src/main/aikernel' }
        ]);
    });

    test('builds hierarchy for backslash path from chat click (bug regression)', () => {
        // 用户在对话中点击文件时传入的是 Windows 反斜杠绝对路径，必须能正确分级，
        // 且最后一段（文件名）的 dir 必须是其父目录，绝不能被解析成文件自身。
        const segments = buildFileBreadcrumbSegments(
            'D:\\Projects\\OpenDesk\\src\\main\\aikernel\\tool.ts',
            'D:/Projects/OpenDesk'
        );
        expect(segments).toEqual([
            { name: 'src', dir: 'D:/Projects/OpenDesk/src' },
            { name: 'main', dir: 'D:/Projects/OpenDesk/src/main' },
            { name: 'aikernel', dir: 'D:/Projects/OpenDesk/src/main/aikernel' },
            { name: 'tool.ts', dir: 'D:/Projects/OpenDesk/src/main/aikernel' }
        ]);
    });

    test('falls back to single segment with parent dir when file is outside workspace', () => {
        const segments = buildFileBreadcrumbSegments('C:\\Users\\tester\\notes.txt', 'D:/Projects/OpenDesk');
        expect(segments).toEqual([{ name: 'notes.txt', dir: 'C:/Users/tester' }]);
        // workspace 为空时同样不能把文件自身当作目录
        const noWorkspace = buildFileBreadcrumbSegments('C:\\Users\\tester\\notes.txt', null);
        expect(noWorkspace).toEqual([{ name: 'notes.txt', dir: 'C:/Users/tester' }]);
    });

    test('handles workspaceRoot given with backslashes', () => {
        // workspaceRoot 若由外部以反斜杠传入，也应能正确分级
        const segments = buildFileBreadcrumbSegments('D:/Projects/OpenDesk/src/main.ts', 'D:\\Projects\\OpenDesk');
        expect(segments).toEqual([
            { name: 'src', dir: 'D:/Projects/OpenDesk/src' },
            { name: 'main.ts', dir: 'D:/Projects/OpenDesk/src' }
        ]);
    });
});

describe('explorerPathsEqual', () => {
    test('is case-insensitive and separator-insensitive', () => {
        // Windows/macOS 默认大小写不敏感文件系统：从对话打开的路径大小写
        // 可能与工作空间列表返回的不一致，仍应判定为同一文件（保证高亮/面包屑选中态）
        expect(explorerPathsEqual('D:/Projects/OpenDesk/tool.ts', 'd:/projects/opendesk/tool.ts')).toBe(true);
        // 分隔符混用也视为同一文件
        expect(explorerPathsEqual('D:/Projects/OpenDesk/tool.ts', 'D:\\Projects\\OpenDesk\\tool.ts')).toBe(true);
        expect(explorerPathsEqual('/home/user/a.ts', '/HOME/user/a.ts')).toBe(true);
        // 确实不同文件不能误判相同
        expect(explorerPathsEqual('D:/Projects/OpenDesk/tool.ts', 'D:/Projects/OpenDesk/other.ts')).toBe(false);
    });
});

describe('isPathUnder', () => {
    test('reports containment case-insensitively for workspace membership', () => {
        expect(isPathUnder('D:/Projects/OpenDesk/src/main/tool.ts', 'D:/Projects/OpenDesk')).toBe(true);
        // 大小写不一致时仍应认定为位于工作空间下（分级导航需要）
        expect(isPathUnder('D:/Projects/OpenDesk/src/main/tool.ts', 'd:/projects/opendesk')).toBe(true);
        expect(isPathUnder('C:/Users/tester/notes.txt', 'D:/Projects/OpenDesk')).toBe(false);
    });
});

describe('normalizeVirtualDrivePath', () => {
    test('restores virtual drive views on Windows only', () => {
        // 模型常从 bash 环境抄来 "/c/Projects/..." 形式；Windows 上它不是合法宿主路径，
        // 直接做存在性校验会按"当前盘根目录下的 c 目录"解析，表现为点击文件 pill 提示文件不存在。
        expect(normalizeVirtualDrivePath('/c/Projects/OpenDesk/src/main.ts', true)).toBe(
            'C:/Projects/OpenDesk/src/main.ts'
        );
        expect(normalizeVirtualDrivePath('/d/demo/a.txt', true)).toBe('D:/demo/a.txt');
        // 大写盘符同理（Dynobox automount 视图就是 "/C/Users/..."）
        expect(normalizeVirtualDrivePath('/C/Users/liyif/a.txt', true)).toBe('C:/Users/liyif/a.txt');
        // WSL 侧抄出的 "/mnt/c/..." 在 Windows 宿主机上同样指向 C:，一并还原
        expect(normalizeVirtualDrivePath('/mnt/c/Projects/a.ts', true)).toBe('C:/Projects/a.ts');
        expect(normalizeVirtualDrivePath('/mnt/d/demo/a.txt', true)).toBe('D:/demo/a.txt');
        // POSIX 平台上 "/c/..."、"/mnt/c/..." 可能是真实绝对路径，必须原样保留
        expect(normalizeVirtualDrivePath('/c/Projects/OpenDesk/src/main.ts', false)).toBe(
            '/c/Projects/OpenDesk/src/main.ts'
        );
        expect(normalizeVirtualDrivePath('/mnt/c/Projects/a.ts', false)).toBe('/mnt/c/Projects/a.ts');
        // 非虚拟盘符视图的输入（原生盘符路径、多字母目录、空串）保持不变
        expect(normalizeVirtualDrivePath('C:/Projects/a.ts', true)).toBe('C:/Projects/a.ts');
        expect(normalizeVirtualDrivePath('/tmp/a.ts', true)).toBe('/tmp/a.ts');
        expect(normalizeVirtualDrivePath('/mnt/data/a.ts', true)).toBe('/mnt/data/a.ts');
        expect(normalizeVirtualDrivePath('/cygdrive/c/a.ts', true)).toBe('/cygdrive/c/a.ts');
        expect(normalizeVirtualDrivePath('', true)).toBe('');
    });
});

describe('filePathToFileUrl', () => {
    test('produces a correct base URL for Windows drive paths', () => {
        // Windows 盘符路径必须产出 file:///D:/... （三斜杠），否则会被解析成 host=盘符
        expect(filePathToFileUrl('D:\\workspace\\dist\\index.html')).toBe('file:///D:/workspace/dist/index.html');
        // POSIX 路径同样正确
        expect(filePathToFileUrl('/home/user/index.html')).toBe('file:///home/user/index.html');
    });
});
