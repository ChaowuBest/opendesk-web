import stripAnsi from 'strip-ansi';
import {
    buildFinalOutput,
    formatStderr,
    resolveTrailingCwd,
    sanitizeAnsiForTui
} from '../../../../main/tui/components/shell';

// sanitizeAnsiForTui 的职责是「只保留 SGR 颜色码」。如果它把 SGR 一并删掉，
// `!ls --color`、`!git diff --color` 这类输出在 TUI 内联面板里就会完全丢色；
// 反之若清理不彻底，非 SGR 控制序列又会以裸文本形式显示出来。
describe('sanitizeAnsiForTui', () => {
    test('保留 SGR 颜色/样式序列，输出不丢色', () => {
        expect(sanitizeAnsiForTui('\x1b[31mred\x1b[0m')).toBe('\x1b[31mred\x1b[0m');
        expect(sanitizeAnsiForTui('\x1b[1;33mbold-yellow\x1b[0m')).toBe('\x1b[1;33mbold-yellow\x1b[0m');
        // 256 色与缺省参数形态（\x1b[m）同样属于 SGR
        expect(sanitizeAnsiForTui('\x1b[38;5;196mred256\x1b[m')).toBe('\x1b[38;5;196mred256\x1b[m');
    });

    test('保留冒号子参数形式的 SGR（ITU T.416）', () => {
        // 参数里的 ':' 不属于数字/分号，只按 [\d;]* 匹配会漏掉，残留 "[38:2::255:0:0m" 裸文本
        expect(sanitizeAnsiForTui('\x1b[38:2::255:0:0mred\x1b[0m')).toBe('\x1b[38:2::255:0:0mred\x1b[0m');
    });

    test('移除光标移动、擦除、清屏等非 SGR 的 CSI 序列', () => {
        expect(sanitizeAnsiForTui('a\x1b[Kb')).toBe('ab');
        expect(sanitizeAnsiForTui('a\x1b[2Jb')).toBe('ab');
        expect(sanitizeAnsiForTui('a\x1b[1Ab')).toBe('ab');
        expect(sanitizeAnsiForTui('a\x1b[3;7Hb')).toBe('ab');
    });

    test('移除私有 CSI 序列，不残留 "[?25l" 这类裸文本', () => {
        expect(sanitizeAnsiForTui('\x1b[?25lhello\x1b[?25h')).toBe('hello');
        expect(sanitizeAnsiForTui('a\x1b[?1049hb')).toBe('ab');
    });

    test('移除 DEC 保存/恢复光标位置序列，不残留数字', () => {
        expect(sanitizeAnsiForTui('a\x1b7b')).toBe('ab');
        expect(sanitizeAnsiForTui('a\x1b8b')).toBe('ab');
    });

    test('SGR 与非 SGR 混合时只保留 SGR', () => {
        expect(sanitizeAnsiForTui('\x1b[31mred\x1b[K\x1b[0m')).toBe('\x1b[31mred\x1b[0m');
    });

    test('回车转换为换行，并移除 OSC 与孤立 ESC', () => {
        expect(sanitizeAnsiForTui('a\rb')).toBe('a\nb');
        expect(sanitizeAnsiForTui('a\x1b]0;title\x07b')).toBe('ab');
        expect(sanitizeAnsiForTui('a\x1bb')).toBe('ab');
    });
});

// resolveTrailingCwd 从清洗后的 stdout 末尾取出 pwd 打印的工作目录。命令输出可能不以
// 换行结尾且末尾带 SGR（如 `!printf '\033[0m'`），此时 pwd 会紧贴其后形成 `\x1b[0m<path>`，
// 所以判定绝对路径前必须先剥离 SGR。
describe('resolveTrailingCwd', () => {
    const isWin = process.platform === 'win32';
    const cwd = process.cwd();

    test('最后一行是纯 pwd 输出时解析出 cwd 并从展示输出中移除该行', () => {
        expect(resolveTrailingCwd(`${cwd}\n`, isWin)).toEqual({ displayOutput: '', cwd });
    });

    test('pwd 输出紧贴在带 SGR 的无换行输出之后时仍能解析出 cwd', () => {
        expect(resolveTrailingCwd(`\x1b[0m${cwd}\n`, isWin)).toEqual({ displayOutput: '', cwd });
    });

    test('保留 pwd 行之前的多行输出', () => {
        const result = resolveTrailingCwd(`line one\n\x1b[32mline two\x1b[0m\n${cwd}\n`, isWin);
        expect(result.cwd).toBe(cwd);
        expect(result.displayOutput).toBe('line one\n\x1b[32mline two\x1b[0m');
    });

    test('最后一行不是绝对路径时不改动输出，也不返回 cwd', () => {
        expect(resolveTrailingCwd('hello\nworld', isWin)).toEqual({ displayOutput: 'hello\nworld' });
    });

    test('已知限制：命令输出无换行且含可见文本时，pwd 与之拼在同一行而无法解析', () => {
        // 解析依赖「最后一行就是 pwd 输出」。彻底解决需要改用「pwd 唯一标记」方案，
        // 这里按现状锁定行为，避免后续误认为它是可用的场景。
        expect(resolveTrailingCwd(`done${cwd}\n`, isWin).cwd).toBeUndefined();
    });
});

// formatStderr 负责把 stderr 统一染红。若不清掉 stderr 自带的 SGR，
// 内嵌的 \x1b[0m / \x1b[39m 会提前结束外层 chalk.red 的红色。
describe('formatStderr', () => {
    test('剥离 stderr 自带的 SGR，不残留会打断外层红色的 reset', () => {
        const out = formatStderr('\x1b[31mboom\x1b[0m tail');
        // 内嵌的 \x1b[0m 必须被剥离：否则 chalk.red 的红色在它之后就失效了
        expect(out).not.toContain('\x1b[0m');
        // 文本内容完整保留（chalk 在无 TTY 环境下不着色，故先剥掉 ANSI 再比较）
        expect(stripAnsi(out)).toBe('boom tail');
    });

    test('stderr 只含 SGR 或为空时不产生输出', () => {
        expect(formatStderr('\x1b[0m')).toBe('');
        expect(formatStderr('')).toBe('');
    });
});

// buildFinalOutput 负责把 stdout / stderr / cwd 提示拼成面板内容，并在三部分都没有可见内容时
// 回退到「无输出」提示。判断可见内容前必须剥离 SGR，否则只剩颜色码的 stdout 会留下一行空行。
describe('buildFinalOutput', () => {
    test('stdout 只剩 SGR（无可见内容）时与真正无输出表现一致', () => {
        // 相等即说明走的是同一个「无输出」分支，而不是把 \x1b[0m 当作内容
        expect(buildFinalOutput('\x1b[0m', '', '')).toBe(buildFinalOutput('', '', ''));
    });

    test('stdout 有可见内容时保留内容与颜色码', () => {
        expect(buildFinalOutput('\x1b[31mred', '', '')).toBe('\x1b[31mred');
    });

    test('仅有 cwd 变化提示时仍然输出该提示', () => {
        expect(buildFinalOutput('', '', 'cwd changed')).toBe('cwd changed');
    });
});
