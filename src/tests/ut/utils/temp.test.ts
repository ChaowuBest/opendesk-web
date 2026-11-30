import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import os from 'os';

// 固定走"非鸿蒙运行时"分支：允许列表只由 os.tmpdir() / os.homedir() 决定，
// 这样两个路径都能在用例里直接构造，不必依赖真实宿主环境。
jest.unstable_mockModule('../../../platforms/bridges/harmonyos/runtime.js', () => ({
    getHarmonyRuntimeEnvironment: () => undefined,
    getHarmonyHomeDirectory: () => ''
}));

let getAllTempDirs: () => string[];

beforeAll(async () => {
    ({ getAllTempDirs } = await import('../../../main/utils/temp.js'));
});

afterEach(() => {
    jest.restoreAllMocks();
});

function resolveWith(tmpDir: string, homeDir: string): string[] {
    jest.spyOn(os, 'tmpdir').mockReturnValue(tmpDir);
    jest.spyOn(os, 'homedir').mockReturnValue(homeDir);
    return getAllTempDirs();
}

/**
 * 权限引擎把这里返回的路径配置成"始终允许读写执行"，所以退化到家目录或其祖先
 * （OpenHarmony 上 TMPDIR 可能等于 HOME）时必须剔除，否则家目录内所有文件读写
 * 都会绕过用户确认。
 */
describe('getAllTempDirs 剔除过宽的临时目录', () => {
    test('临时目录等于家目录时整体剔除', () => {
        expect(resolveWith('/storage/Users/currentUser', '/storage/Users/currentUser')).not.toContain(
            '/storage/Users/currentUser'
        );
    });

    test('临时目录是家目录的祖先时剔除', () => {
        expect(resolveWith('/storage/Users', '/storage/Users/currentUser')).not.toContain('/storage/Users');
    });

    test('临时目录是根目录时剔除', () => {
        const dirs = resolveWith('/', '/storage/Users/currentUser');
        expect(dirs).not.toContain('/');
        expect(dirs).not.toContain('');
    });

    test('家目录内的专用临时子目录保留', () => {
        expect(resolveWith('/storage/Users/currentUser/.tmp', '/storage/Users/currentUser')).toContain(
            '/storage/Users/currentUser/.tmp'
        );
    });

    test('与家目录无关的系统临时目录保留', () => {
        expect(resolveWith('/data/storage/el2/base/temp', '/storage/Users/currentUser')).toContain(
            '/data/storage/el2/base/temp'
        );
    });

    test('家目录相似但并非祖先的路径（无分隔符边界）保留', () => {
        expect(resolveWith('/storage/Users/currentUserData', '/storage/Users/currentUser')).toContain(
            '/storage/Users/currentUserData'
        );
    });
});
