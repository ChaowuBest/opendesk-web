// Jest 通过 setupFilesAfterEnv 在每个测试文件加载前执行本模块。
//
// 只过滤一类与被测行为无关、但会把测试输出刷满的全局噪音：KaTeX 在模块加载时
// 检查 document.compatMode，测试环境的 DOM shim 没有 doctype 概念，永远处于
// "quirks mode"，于是每个测试文件首次加载 katex 都会打印一条
// "KaTeX doesn't work in quirks mode" 警告。katex 在无样式环境下本就走降级
// 渲染路径，测试断言不依赖它。
//
// 错误路径用例里产品代码 catch 分支打的日志（如 TaskCompose 丢弃请求、
// 日程保存失败）不在这里过滤：它们只出现在个别用例里，全局静音会让同一前缀的
// 真实报错也一起消失。这类噪音由用例自己 `jest.spyOn(console, 'error')` 收敛。
//
// 只按**完整消息前缀**精确匹配，其余 console 输出原样透传，避免误吞测试自身
// 打印的诊断信息。
//
// 本文件是 .ts，由 jest 的 transform（ts-jest）正常转译；保持最小实现只是为了让
// 这段在所有测试文件之前运行的代码没有额外依赖。

const KATEX_QUIRKS_MODE_WARNING = "Warning: KaTeX doesn't work in quirks mode.";

const FILTER_FLAG = '__opendeskKatexNoiseFiltered';

if (!globalThis[FILTER_FLAG]) {
    globalThis[FILTER_FLAG] = true;
    const originalWarn = console.warn.bind(console);
    console.warn = (...args) => {
        const first = args[0];
        if (typeof first === 'string' && first.startsWith(KATEX_QUIRKS_MODE_WARNING)) {
            return;
        }
        originalWarn(...args);
    };
}
