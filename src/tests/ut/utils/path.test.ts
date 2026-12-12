import fs from 'node:fs';
import os from 'os';
import path from 'path';
import { copyTree, expandTilde, fromMsysPath, getHomePath, toMsysPath } from '../../../utils/path.js';

describe('expandTilde', () => {
    const fakeHome = path.join(os.tmpdir(), 'opendesk-expand-tilde-home');
    let savedUserProfile: string | undefined;
    let savedHome: string | undefined;

    beforeEach(() => {
        savedUserProfile = process.env.USERPROFILE;
        savedHome = process.env.HOME;
        // getHomePath 在 Windows 上优先读 USERPROFILE，其余平台读 HOME
        process.env.USERPROFILE = fakeHome;
        process.env.HOME = fakeHome;
    });

    afterEach(() => {
        if (savedUserProfile === undefined) delete process.env.USERPROFILE;
        else process.env.USERPROFILE = savedUserProfile;
        if (savedHome === undefined) delete process.env.HOME;
        else process.env.HOME = savedHome;
    });

    test('expands leading ~ to the home directory', () => {
        expect(expandTilde('~')).toBe(fakeHome);
        // 调用方随后都会经 path.resolve 归一化分隔符，这里同样归一化后比较
        expect(path.normalize(expandTilde('~/slow_task.json'))).toBe(
            path.normalize(path.join(fakeHome, 'slow_task.json'))
        );
        expect(path.normalize(expandTilde('~/sub/dir/x.html'))).toBe(
            path.normalize(path.join(fakeHome, 'sub/dir/x.html'))
        );
        expect(getHomePath()).toBe(fakeHome);
    });

    test('expands ~\\ prefix on Windows-style input', () => {
        expect(expandTilde('~\\slow_task.json')).toBe(fakeHome + '\\slow_task.json');
    });

    test('leaves non-tilde and ~user paths unchanged', () => {
        expect(expandTilde('')).toBe('');
        expect(expandTilde('relative/x.json')).toBe('relative/x.json');
        expect(expandTilde('/absolute/x.json')).toBe('/absolute/x.json');
        expect(expandTilde('a~b')).toBe('a~b');
        // ~user 形式无法跨平台解析为其他用户家目录，保持原样
        expect(expandTilde('~otheruser/x.json')).toBe('~otheruser/x.json');
        expect(expandTilde('dir/~/file.json')).toBe('dir/~/file.json');
    });

    test('returns input unchanged when home directory is unavailable', () => {
        delete process.env.USERPROFILE;
        delete process.env.HOME;
        // 鸿蒙平台还有两个兜底来源（runtime 注入的家目录 / 沙箱数据目录），
        // 一并清掉才能构造"家目录不可用"的场景
        const savedHarmonyHome = process.env.OPENDESK_HARMONY_USER_HOME_DIR;
        const savedUserDataPath = process.env.USER_DATA_PATH;
        delete process.env.OPENDESK_HARMONY_USER_HOME_DIR;
        delete process.env.USER_DATA_PATH;
        try {
            expect(expandTilde('~/slow_task.json')).toBe('~/slow_task.json');
        } finally {
            if (savedHarmonyHome !== undefined) {
                process.env.OPENDESK_HARMONY_USER_HOME_DIR = savedHarmonyHome;
            }
            if (savedUserDataPath !== undefined) {
                process.env.USER_DATA_PATH = savedUserDataPath;
            }
        }
    });
});

describe('toMsysPath / fromMsysPath', () => {
    // afterEach 需要恢复真实平台：process.platform 可能已被用例覆盖，恢复值必须在覆盖前捕获
    const realPlatform = process.platform;

    /** 测试进程可能跑在 Windows 上，用 Object.defineProperty 模拟平台 */
    function setPlatform(platform: string): void {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    }

    afterEach(() => {
        setPlatform(realPlatform);
    });

    test('Windows 路径转 MSYS 形式：盘符、反斜杠与正斜杠混排均处理', () => {
        setPlatform('win32');
        expect(toMsysPath('C:\\Users\\liyif\\AppData')).toBe('/c/Users/liyif/AppData');
        expect(toMsysPath('C:/Users/liyif')).toBe('/c/Users/liyif');
        expect(toMsysPath('d:\\data\\x.tar.gz')).toBe('/d/data/x.tar.gz');
    });

    test('非 Windows 平台原样返回，不做盘符转换', () => {
        setPlatform('linux');
        expect(toMsysPath('C:\\Users\\liyif')).toBe('C:\\Users\\liyif');
        expect(toMsysPath('/data/app/bin/bash')).toBe('/data/app/bin/bash');
    });

    test('非盘符开头的输入保持原样', () => {
        setPlatform('win32');
        expect(toMsysPath('relative/path')).toBe('relative/path');
        expect(toMsysPath('')).toBe('');
        expect(toMsysPath('\\\\server\\share')).toBe('\\\\server\\share');
    });

    test('与 fromMsysPath 往返一致（仅正斜杠结果）', () => {
        setPlatform('win32');
        const windowsPath = 'C:\\Users\\liyif\\AppData';
        const roundTrip = fromMsysPath(toMsysPath(windowsPath));
        expect(roundTrip.toLowerCase()).toBe('c:/users/liyif/appdata');
    });

    test('fromMsysPath 还原 MSYS / WSL / 沙箱 automount 三种视图盘符路径', () => {
        setPlatform('win32');
        expect(fromMsysPath('/c/Projects/a.ts')).toBe('C:/Projects/a.ts');
        // Dynobox --automount 把宿主盘符挂成 /<盘符>，沙箱内看到的路径就是这种形式
        expect(fromMsysPath('/C/Users/liyif/a.ts')).toBe('C:/Users/liyif/a.ts');
        // WSL 侧抄出的 /mnt/c 与宿主 C: 是同一份数据
        expect(fromMsysPath('/mnt/d/demo/a.txt')).toBe('D:/demo/a.txt');
        // 非视图形式（顶层单字母目录不成立、/mnt 下非盘符挂载点）保持原样
        expect(fromMsysPath('/tmp/a.ts')).toBe('/tmp/a.ts');
        expect(fromMsysPath('/mnt/data/a.ts')).toBe('/mnt/data/a.ts');
        // POSIX 平台上 "/c"、"/mnt/c" 都可能是真实目录，不能改写
        setPlatform('linux');
        expect(fromMsysPath('/c/Projects/a.ts')).toBe('/c/Projects/a.ts');
        expect(fromMsysPath('/mnt/c/Projects/a.ts')).toBe('/mnt/c/Projects/a.ts');
    });
});

describe('copyTree', () => {
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-copytree-'));
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    function writeTree(directory: string): void {
        fs.mkdirSync(path.join(directory, 'sub', 'deep'), { recursive: true });
        fs.mkdirSync(path.join(directory, 'empty-dir'), { recursive: true });
        fs.writeFileSync(path.join(directory, 'a.txt'), 'A', 'utf8');
        fs.writeFileSync(path.join(directory, '中文文件.txt'), '中文内容', 'utf8');
        fs.writeFileSync(path.join(directory, 'sub', 'b.txt'), 'B', 'utf8');
        fs.writeFileSync(path.join(directory, 'sub', 'deep', 'c.bin'), Buffer.from([0, 1, 2, 255]));
    }

    test('递归复制整棵目录树（含空目录与二进制内容）', async () => {
        const source = path.join(root, 'source');
        writeTree(source);
        const destination = path.join(root, 'destination');

        await copyTree(source, destination);

        expect(fs.readFileSync(path.join(destination, 'a.txt'), 'utf8')).toBe('A');
        expect(fs.readFileSync(path.join(destination, '中文文件.txt'), 'utf8')).toBe('中文内容');
        expect(fs.readFileSync(path.join(destination, 'sub', 'deep', 'c.bin'))).toEqual(Buffer.from([0, 1, 2, 255]));
        expect(fs.existsSync(path.join(destination, 'empty-dir'))).toBe(true);
    });

    test('非 ASCII 源路径可复制（cpSync 在 Windows 上会直接终止进程）', async () => {
        // 回归核心：源路径任意一段含非 ASCII 时，cpSync 递归复制会在原生层
        // __fastfail（0xC0000409 / 0xC0000005，POSIX 侧 SIGSEGV），进程直接退出，
        // try/catch 抓不住。这里用中文 + emoji 覆盖目录名与文件名两个来源。
        //
        // 注意守卫形式：这类崩溃不是断言失败，而是整个测试进程消失（Jest 侧表现为
        // worker crash）。所以本用例若因实现被改回 cpSync 而失效，看到的是 suite 崩溃
        // 而非一条红色断言——别把「这里有测试」当成「已被断言守住」。
        const source = path.join(root, '中文源目录 🎉');
        writeTree(source);
        const destination = path.join(root, '目标');

        await copyTree(source, destination);

        expect(fs.readFileSync(path.join(destination, '中文文件.txt'), 'utf8')).toBe('中文内容');
        expect(fs.readFileSync(path.join(destination, 'sub', 'deep', 'c.bin'))).toEqual(Buffer.from([0, 1, 2, 255]));
    });

    test('目标已存在时空目录不抛错（保留 cpSync 的宽松语义需逐条目调用）', async () => {
        const source = path.join(root, 'source');
        writeTree(source);
        const destination = path.join(root, 'destination');
        fs.mkdirSync(destination, { recursive: true });

        // cpSync 在「顶层目标本身是已存在空目录」时静默通过；cp 会抛 EEXIST。
        // 逐条目复制可往已存在的目标目录上叠加内容，等价于 cpSync 的这一层语义。
        // 边界：仅在子目录层级也都不存在时才等价——若 destination/sub 已存在，
        // 逐条目的 cp 会抛 ERR_FS_CP_EEXIST，而 cpSync 仍静默通过。
        for (const entry of fs.readdirSync(source)) {
            await copyTree(path.join(source, entry), path.join(destination, entry), {
                force: false,
                errorOnExist: true
            });
        }

        expect(fs.readFileSync(path.join(destination, 'a.txt'), 'utf8')).toBe('A');
        expect(fs.readFileSync(path.join(destination, 'sub', 'b.txt'), 'utf8')).toBe('B');
    });

    test('force:false + errorOnExist:true 时目标已存在则抛错（不静默覆盖）', async () => {
        const source = path.join(root, 'source');
        writeTree(source);
        const destination = path.join(root, 'destination');
        fs.mkdirSync(destination, { recursive: true });
        fs.writeFileSync(path.join(destination, 'a.txt'), 'EXISTING', 'utf8');

        await expect(copyTree(source, destination, { force: false, errorOnExist: true })).rejects.toMatchObject({
            code: 'ERR_FS_CP_EEXIST'
        });
        expect(fs.readFileSync(path.join(destination, 'a.txt'), 'utf8')).toBe('EXISTING');
    });

    test('force:true 时覆盖已有内容', async () => {
        const source = path.join(root, 'source');
        writeTree(source);
        const destination = path.join(root, 'destination');
        fs.mkdirSync(destination, { recursive: true });
        fs.writeFileSync(path.join(destination, 'a.txt'), 'EXISTING', 'utf8');

        await copyTree(source, destination, { force: true });

        expect(fs.readFileSync(path.join(destination, 'a.txt'), 'utf8')).toBe('A');
    });

    // 全量并行跑测试时磁盘 IO 被其他用例抢满，准备+复制的绝对耗时不确定，
    // 这里显式放宽超时；用例本身验证的是「定时器能否在复制期间触发」，与耗时无关。
    test('复制期间不阻塞事件循环（选异步的核心理由）', async () => {
        // 回归：copyTree 存在的意义就是「不冻结主进程」。cpSync 复制大目录时整段
        // 卡死（2 万文件实测约 11s，窗口无响应、IPC 全停），这里用可观的目录量确认
        // 异步实现期间定时器仍能正常触发。
        const source = path.join(root, 'many');
        const files = 400;
        for (let index = 0; index < 20; index += 1) {
            fs.mkdirSync(path.join(source, `dir-${index}`), { recursive: true });
        }
        for (let index = 0; index < files; index += 1) {
            const directory = path.join(source, `dir-${index % 20}`);
            fs.writeFileSync(path.join(directory, `f-${index}.txt`), 'x'.repeat(4096), 'utf8');
        }

        let ticks = 0;
        const timer = setInterval(() => {
            ticks += 1;
        }, 1);
        try {
            await copyTree(source, path.join(root, 'many-copy'));
        } finally {
            clearInterval(timer);
        }

        expect(fs.readdirSync(path.join(root, 'many-copy'))).toHaveLength(20);
        // 同步实现下这些定时器一次都跑不到（事件循环整段被占用）
        expect(ticks).toBeGreaterThan(0);
    }, 30000);
});
