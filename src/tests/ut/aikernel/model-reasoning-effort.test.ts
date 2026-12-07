import {
    REASONING_EFFORT_LEVELS,
    REASONING_EFFORT_STORAGE_VALUES,
    buildSupportedEffortValues
} from '../../../common/reasoning-effort.js';
import { REASONING_EFFORT_VALUES } from '../../../main/aikernel/types/reasoning.js';
import { lookupKnownReasoningEfforts } from '../../../main/utils/model-context.js';
import { resolveModelReasoningEfforts } from '../../../main/aikernel/adapters/dialect/index.js';

describe('model-context reasoning efforts', () => {
    test('系统档位包含 none/low/medium/high/max', () => {
        expect(REASONING_EFFORT_LEVELS).toEqual(['none', 'low', 'medium', 'high', 'max']);
        expect(REASONING_EFFORT_STORAGE_VALUES).toEqual(['', 'none', 'low', 'medium', 'high', 'max']);
        expect(REASONING_EFFORT_STORAGE_VALUES).toBe(REASONING_EFFORT_VALUES);
    });

    test('内置表中配置了限制档位的模型只返回其子集', () => {
        // gpt-5 实测仅接受 minimal/low/medium/high：无 none、无 xhigh（max）
        expect(lookupKnownReasoningEfforts('gpt-5')).toEqual(['low', 'medium', 'high']);
        expect(resolveModelReasoningEfforts({ model_name: 'gpt-5' })).toEqual(['', 'low', 'medium', 'high']);
        // gpt-5.2 起支持 none 与 xhigh（对外映射为 max）
        expect(lookupKnownReasoningEfforts('GPT-5.2')).toEqual(['none', 'low', 'medium', 'high', 'max']);
    });

    test('GPT-6 中不支持关闭推理的变体（astra / 6.1-sol / 6.2-*）不含 none 档位', () => {
        expect(lookupKnownReasoningEfforts('gpt-6-astra')).toEqual(['low', 'medium', 'high', 'max']);
        expect(lookupKnownReasoningEfforts('gpt-6.1-sol')).toEqual(['low', 'medium', 'high', 'max']);
        expect(lookupKnownReasoningEfforts('gpt-6.2-astra')).toEqual(['low', 'medium', 'high', 'max']);
        // sol / luna / 6.1-terra 仍可关闭推理
        expect(lookupKnownReasoningEfforts('gpt-6-sol')).toEqual(['none', 'low', 'medium', 'high', 'max']);
        expect(lookupKnownReasoningEfforts('gpt-6-luna')).toEqual(['none', 'low', 'medium', 'high', 'max']);
        expect(lookupKnownReasoningEfforts('gpt-6.1-terra')).toEqual(['none', 'low', 'medium', 'high', 'max']);
    });

    test('deepseek-v4.1-flash（flash 系列）不支持 medium', () => {
        expect(lookupKnownReasoningEfforts('deepseek-v4.1-flash')).toEqual(['none', 'low', 'high', 'max']);
        expect(resolveModelReasoningEfforts({ model_name: 'deepseek-v4.1-flash' })).toEqual([
            '',
            'none',
            'low',
            'high',
            'max'
        ]);
    });

    test('内置表未匹配到的模型沿用系统全部档位', () => {
        expect(lookupKnownReasoningEfforts('deepseek-chat')).toBeUndefined();
        expect(resolveModelReasoningEfforts({ model_name: 'deepseek-chat' })).toEqual([
            '',
            'none',
            'low',
            'medium',
            'high',
            'max'
        ]);
        expect(resolveModelReasoningEfforts({ model_name: 'totally-unknown-model' })).toEqual([
            '',
            'none',
            'low',
            'medium',
            'high',
            'max'
        ]);
        expect(resolveModelReasoningEfforts({ model_name: '' })).toEqual(['', 'none', 'low', 'medium', 'high', 'max']);
    });

    test.each([
        ['models/gemini-3.5-flash-lite', ['', 'low', 'medium', 'high']],
        ['gemini-2.5-flash', ['', 'low', 'medium', 'high']],
        ['gemini-2.5-flash-001', ['', 'low', 'medium', 'high']],
        ['gemini-2.5-flash-preview-04-17', ['', 'low', 'medium', 'high']],
        ['gemini-2.5-flash-lite', ['', 'none', 'low', 'medium', 'high']],
        ['models/GEMINI-2.5-FLASH-LITE-001', ['', 'none', 'low', 'medium', 'high']],
        ['gemini-3-pro-preview-06-05', ['', 'low', 'high']],
        ['gemini-4-hydrogen', ['', 'low', 'medium', 'high', 'max']],
        ['gemini-4-neon-001', ['', 'low', 'medium', 'high', 'max']],
        ['gemini-2.5-flash-native-audio-preview-12-2025', ['']],
        ['gemini-3.1-flash-lite-image-001', ['']],
        ['gemini-9-flash-001', ['']],
        ['gemini-3.8-flash-tts', ['']]
    ])('按 Google 直连模型 %s 提供已知档位', (model_name, expected) => {
        expect(
            resolveModelReasoningEfforts({
                model_name,
                base_url: 'https://generativelanguage.googleapis.com/v1beta/openai/'
            })
        ).toEqual(expected);
    });

    test('同名 Gemini 模型经第三方提供方时保留原有档位', () => {
        expect(
            resolveModelReasoningEfforts({
                model_name: 'gemini-3.5-flash-lite',
                base_url: 'https://gateway.example/v1'
            })
        ).toEqual(['', 'none', 'low', 'medium', 'high', 'max']);
    });

    test('buildSupportedEffortValues 过滤非法值并始终以默认项开头', () => {
        expect(buildSupportedEffortValues(undefined)).toEqual(['', 'none', 'low', 'medium', 'high', 'max']);
        expect(buildSupportedEffortValues(['none', 'low', 'medium', 'high'])).toEqual([
            '',
            'none',
            'low',
            'medium',
            'high'
        ]);
        expect(buildSupportedEffortValues(['low', 'max'])).toEqual(['', 'low', 'max']);
        expect(buildSupportedEffortValues(['low', 'bogus', 'max'])).toEqual(['', 'low', 'max']);
        expect(buildSupportedEffortValues([])).toEqual(['']);
    });
});
