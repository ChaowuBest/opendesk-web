import { afterEach, describe, expect, test } from '@jest/globals';
import { formatHomePath, getSystemHomePath } from '../../../renderer/utils/format.js';

/**
 * `formatHomePath` 是纯展示函数：把家目录前缀换成 `~`，其余一律原样返回。
 * 家目录由调用方显式传入，所以这里的用例既不需要 window，也不会因用例顺序相互影响。
 */
describe('formatHomePath', () => {
    describe('POSIX 路径', () => {
        const home = '/home/tester';

        test.each([
            { target: `${home}/Projects/OpenDesk`, expected: '~/Projects/OpenDesk' },
            { target: home, expected: '~' },
            // 尾斜杠不该残留成 `~/`
            { target: `${home}/`, expected: '~' },
            { target: `${home}/Projects/OpenDesk/`, expected: '~/Projects/OpenDesk' },
            { target: `${home}/.config/opendesk`, expected: '~/.config/opendesk' },
            // 家目录自身带尾斜杠时同样命中
            { target: `${home}/Projects/OpenDesk`, expected: '~/Projects/OpenDesk', homePath: `${home}/` }
        ])('$target (home=$homePath) -> $expected', ({ target, expected, homePath }) => {
            expect(formatHomePath(target, homePath ?? home)).toBe(expected);
        });

        test.each([
            // 同级的 user2 不能被 user 的前缀简化
            ['/home/tester2/Projects', home],
            ['/opt/work', home],
            // 排在前面的路径不是家目录前缀
            ['/', home]
        ])('未命中时保持原样: %s (home=%s)', (target, homePath) => {
            expect(formatHomePath(target, homePath)).toBe(target);
        });

        test('家目录退化成根路径时不简化', () => {
            expect(formatHomePath('/opt/work', '/')).toBe('/opt/work');
            expect(formatHomePath('/', '/')).toBe('/');
        });

        test('家目录未知时（空串）保持原样', () => {
            expect(formatHomePath('/home/tester/Projects', '')).toBe('/home/tester/Projects');
        });

        test('空目标返回空串', () => {
            expect(formatHomePath('', '/home/tester')).toBe('');
        });
    });

    describe('Windows 路径', () => {
        test.each([
            // 只替换家目录前缀，剩余部分保留原始反斜杠：`~\Projects` 不会被改成正斜杠风格
            ['C:\\Users\\Me\\Projects', 'C:\\Users\\Me', '~\\Projects'],
            // 反斜杠与正斜杠混用也要认得；输出跟随目标串自己的分隔符
            ['C:\\Users\\Me\\Projects', 'C:/Users/Me', '~\\Projects'],
            ['C:/Users/Me/Projects', 'C:\\Users\\Me', '~/Projects'],
            // 盘符路径大小写不敏感
            ['c:\\users\\me\\projects', 'C:/Users/ME', '~\\projects'],
            ['C:/Users/Me', 'C:\\Users\\Me', '~'],
            ['C:\\Users\\Me\\', 'C:\\Users\\Me', '~']
        ])('%s + home=%s -> %s', (target, home, expected) => {
            expect(formatHomePath(target, home)).toBe(expected);
        });

        test('同名前缀但不在目录边界上时不简化', () => {
            expect(formatHomePath('C:\\Users\\MeX\\Projects', 'C:\\Users\\Me')).toBe('C:\\Users\\MeX\\Projects');
        });

        test('家目录退化成裸盘符时不简化', () => {
            expect(formatHomePath('C:\\Users\\Me', 'C:')).toBe('C:\\Users\\Me');
            expect(formatHomePath('D:\\work', 'C:\\')).toBe('D:\\work');
        });

        test('不在家目录下的反斜杠路径保持原样（不改分隔符）', () => {
            expect(formatHomePath('D:\\work\\proj', 'C:\\Users\\Me')).toBe('D:\\work\\proj');
        });
    });

    describe('getSystemHomePath', () => {
        // 只有这一组用例需要 window：其余用例验证的是纯函数本身
        const globalWithWindow = globalThis as { window?: { systemInfo?: unknown } };
        const originalWindow = globalWithWindow.window;

        afterEach(() => {
            if (originalWindow === undefined) {
                delete globalWithWindow.window;
            } else {
                globalWithWindow.window = originalWindow;
            }
        });

        test('读取 preload 注入的家目录', () => {
            globalWithWindow.window = { systemInfo: { homePath: '/home/tester' } };
            expect(getSystemHomePath()).toBe('/home/tester');
        });

        test('未注入时返回空串，路径原样展示', () => {
            delete globalWithWindow.window;
            expect(getSystemHomePath()).toBe('');
            expect(formatHomePath('/opt/work', getSystemHomePath())).toBe('/opt/work');
        });
    });
});
