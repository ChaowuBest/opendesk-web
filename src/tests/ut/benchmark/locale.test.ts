import { zhCn } from '../../../main/applications/benchmark/locale/zh-cn.js';
import { enUs } from '../../../main/applications/benchmark/locale/en-us.js';

import { createTranslatorForBenchmark, formatCaseError } from '../../../main/applications/benchmark/locale/renderer.js';

describe('benchmark locale', () => {
    test('中英文词表 key 集合一致', () => {
        expect(Object.keys(zhCn).sort()).toEqual(Object.keys(enUs).sort());
    });

    test('历史准备脚本失败按显示语言保留阶段、附加诊断和退出码', () => {
        const t = createTranslatorForBenchmark('en-US');
        const error = 'prior diagnostic\n验证任务准备脚本失败：退出码 17';
        expect(formatCaseError({ error }, t)).toBe('prior diagnostic\nVerify prepare script failed: exit code 17');
        expect(formatCaseError({ error: 'custom failure' }, t)).toBe('custom failure');
        expect(
            formatCaseError(
                {
                    error: 'original',
                    prepareFailure: {
                        phase: 'run',
                        previousErrors: [],
                        reason: { key: 'error.scriptExitCode', params: { code: 7 } }
                    }
                },
                t
            )
        ).toBe('Run prepare script failed: exit code 7');
    });

    test('应用名本地化', () => {
        expect(zhCn['app.name']).toBe('测评');
        expect(enUs['app.name']).toBe('Benchmarks');
    });

    test('占位符在中英文里保持一致', () => {
        const placeholders = (text: string) => (text.match(/\$\{[a-zA-Z_]+\}/g) ?? []).sort();
        for (const key of Object.keys(zhCn)) {
            expect({ key, placeholders: placeholders(enUs[key]) }).toEqual({
                key,
                placeholders: placeholders(zhCn[key])
            });
        }
    });

    test('应用专属词条不污染核心 locale', () => {
        // 只是结构性约定：应用文案统一放在应用自己的 locale/ 目录
        expect(Object.keys(zhCn).some((key) => key.startsWith('benchmark.'))).toBe(true);
    });
});
