import { readFileSync } from 'node:fs';
import { zhCn } from '../../../main/applications/filetrash/locale/zh-cn.js';
import { enUs } from '../../../main/applications/filetrash/locale/en-us.js';
import { t as fileTrashT } from '../../../main/applications/filetrash/locale/index.js';
import { createTranslatorForFileTrash } from '../../../main/applications/filetrash/locale/renderer.js';
import { setRuntimeLocale } from '../../../locale/index.js';
import { TRASH_FAILURE_CODES } from '../../../main/utils/trash.js';

/** entry 源码里以完整字面量出现的渲染键：拼错时界面会直接回显 key */
function rendererKeysInEntrySource(): string[] {
    const source = readFileSync(
        new URL('../../../main/applications/filetrash/renderer/entry.js', import.meta.url),
        'utf8'
    );
    return [
        ...new Set([...source.matchAll(/'renderer\.filetrash\.[a-zA-Z0-9_]+'/g)].map((match) => match[0].slice(1, -1)))
    ];
}

function keyDiff(a: Record<string, string>, b: Record<string, string>): string[] {
    const missingInB = Object.keys(a).filter((k) => !(k in b));
    const missingInA = Object.keys(b).filter((k) => !(k in a));
    return [...missingInB, ...missingInA];
}

describe('filetrash locale', () => {
    afterEach(() => {
        setRuntimeLocale(null);
    });

    test('per-app zh-CN and en-US dictionaries have identical key sets', () => {
        expect(keyDiff(zhCn, enUs)).toEqual([]);
    });

    test('main-process t() follows the active locale', () => {
        setRuntimeLocale('zh-CN');
        expect(fileTrashT('app.name')).toBe('回收站');

        setRuntimeLocale('en-US');
        expect(fileTrashT('app.name')).toBe('Trash');
    });

    test('renderer translator interpolates the list counters', () => {
        expect(
            createTranslatorForFileTrash({ locale: 'zh-CN' })('renderer.filetrash.summary', {
                tasks: '2',
                files: '5'
            })
        ).toBe('2 个任务 · 5 个文件');
        expect(
            createTranslatorForFileTrash({ locale: 'en-US' })('renderer.filetrash.summary', {
                tasks: '2',
                files: '5'
            })
        ).toBe('2 tasks · 5 files');
    });

    test('every table column and action has translations in both languages', () => {
        for (const locale of ['zh-CN', 'en-US']) {
            const translate = createTranslatorForFileTrash({ locale });
            for (const name of [
                'columnName',
                'columnTime',
                'columnActions',
                'lastMessage',
                'pageInfo',
                'prevPage',
                'nextPage',
                'pageSizeLabel',
                'open',
                'opening',
                'restore',
                'restoring',
                'searchPlaceholder',
                'empty',
                'noMatch',
                'loadFailed',
                'focusEmpty'
            ]) {
                const key = `renderer.filetrash.${name}`;
                expect(translate(key)).not.toBe(key);
            }
        }
    });

    test('entry 里以字面量写死的键都存在于两份词典（防拼写错误回显 key）', () => {
        const keys = rendererKeysInEntrySource();
        // 源码里至少应当出现标题、列与分页的键：提取逻辑失效时不要静默通过
        expect(keys.length).toBeGreaterThan(30);
        expect(keys.filter((key) => !(key in zhCn))).toEqual([]);
        expect(keys.filter((key) => !(key in enUs))).toEqual([]);
    });

    test('每个失败原因 code 都有本地化文案（utils 新增原因时不会漏键）', () => {
        for (const code of TRASH_FAILURE_CODES) {
            const key = `error.${code}`;
            expect(zhCn[key]).toBeTruthy();
            expect(enUs[key]).toBeTruthy();
        }
    });
});
