import { createHash } from 'node:crypto';
import {
    REPETITION_CONSTANTS,
    RepetitionDetector,
    type RepetitionVerdict
} from '../../../main/aikernel/harnesses/chat/repetition-detector.js';
import { findTruncationPoint } from '../../../main/aikernel/harnesses/chat/repetition-truncation.js';
import { AssistantMessage, ToolCall, ToolCallMessagePart } from '../../../main/aikernel/messages.js';

/**
 * 按流式分片喂入：每次只把「累积到当前」的文本交给检测器，
 * 与真实链路里 assistant message 的 part 文本持续增长完全一致。
 */
function feedAsStream(detector: RepetitionDetector, fullText: string, chunk: number): RepetitionVerdict | null {
    for (let end = chunk; end < fullText.length; end += chunk) {
        const verdict = detector.feed(fullText.slice(0, end));
        if (verdict) return verdict;
    }
    return detector.feed(fullText);
}

function makeChineseSkeletonLoop(repeats: number): string {
    return '（执行）\n\n（内容）\n\n好。\n\n'.repeat(repeats);
}

function makeEnglishSkeletonLoop(repeats: number): string {
    return 'Emit.\n\nNow.\n\nOk.\n\n'.repeat(repeats);
}

/** 大周期复读：一整段有意义的分析被整体重复，属于单窗口指标会漏掉的形态。 */
function makeLargePeriodLoop(normalText: string, repeats: number): string {
    let out = '';
    for (let i = 0; i < repeats; i++) out += normalText;
    return out;
}

function makeMarkdownTable(rows: number): string {
    return [
        '| ID | State | Meaning |',
        '| --- | :---: | --- |',
        ...Array.from(
            { length: rows },
            (_, index) =>
                `| ${String(index + 1).padStart(3, '0')} | pending | Awaiting approval from the project maintainer. |`
        )
    ].join('\n');
}

/** 结构接近真实思考内容：每个段落主题、行号、结论都不同。 */
function makeNormalReasoning(paragraphs: number): string {
    const topics = [
        'manifest 解析路径',
        'NPU 图构建时机',
        'tokenizer 词表加载',
        'worker 生命周期',
        'socket 绑定顺序',
        '权重 mmap 策略',
        'batch 拼装逻辑',
        '错误码映射表',
        '缓存失效条件',
        '并发回收边界'
    ];
    const actions = ['确认调用链', '补齐断言', '核对行号', '收敛命名', '复核边界条件', '清理临时文件'];
    const parts: string[] = [];
    for (let i = 0; i < paragraphs; i++) {
        const topic = topics[i % topics.length];
        const action = actions[(i * 7) % actions.length];
        parts.push(
            `第 ${i + 1} 步需要${action}：${topic} 在 src/main/aikernel 下共有 ${100 + i * 3} 行相关实现，` +
                `第 ${40 + (i % 17)} 行的分支在 ${i % 2 === 0 ? '冷启动' : '热请求'}场景下会走到另一条路径，` +
                `因此这里要先验证 ${topic} 的 ${i % 5 === 0 ? '初始化顺序' : '回收时机'}，再看是否影响 ` +
                `${i % 3 === 0 ? '吞吐' : '内存峰值'}。`
        );
        if (i % 11 === 0) {
            parts.push(
                '```ts\n' +
                    `export function step${i}(input: string): number {\n` +
                    `    const value = input.length + ${i};\n` +
                    `    return value * ${(i % 7) + 2};\n` +
                    '}\n```'
            );
        }
    }
    return parts.join('\n\n');
}

describe('RepetitionDetector: 已知退化形态必须命中', () => {
    test('中文骨架循环（（执行）（内容）好。）', () => {
        const text = makeChineseSkeletonLoop(600);
        const verdict = feedAsStream(new RepetitionDetector(), text, 256);
        expect(verdict).not.toBeNull();
        expect(['m1', 'm3']).toContain(verdict!.metric);
        // 检出点必须远早于文本末尾，否则打断没有意义
        expect(verdict!.onset).toBeLessThan(text.length / 4);
    });

    test('英文骨架循环（Emit. / Now. / Ok.）', () => {
        const text = makeEnglishSkeletonLoop(600);
        const verdict = feedAsStream(new RepetitionDetector(), text, 256);
        expect(verdict).not.toBeNull();
        expect(['m1', 'm3']).toContain(verdict!.metric);
        expect(verdict!.onset).toBeLessThan(text.length / 4);
    });

    test('大周期复读（整段分析重复 10 遍）由 M2 兜底命中', () => {
        const normal = makeNormalReasoning(60);
        expect(normal.length).toBeGreaterThan(8000);
        const text = makeLargePeriodLoop(normal, 10);
        const verdict = feedAsStream(new RepetitionDetector(), text, 512);
        expect(verdict).not.toBeNull();
        expect(verdict!.metric).toBe('m2');
    });

    test.each([false, true])('长周期不对齐时仍识别复读（包含少量替换=%s）', (vary) => {
        const unit = Array.from({ length: 130 }, (_, i) => createHash('sha256').update(`phase:${i}`).digest('hex'))
            .join('')
            .slice(0, 8193);
        const text = Array.from({ length: 5 }, (_, copy) =>
            vary ? unit.replace(/(.{95})./g, `$1${'!?@%&'[copy]}`) : unit
        ).join('');

        for (const chunk of [64, 701, text.length]) {
            expect(feedAsStream(new RepetitionDetector(), text, chunk)).toMatchObject({
                metric: 'm2',
                verifiedKeep: unit.length
            });
        }
    });
});

describe('RepetitionDetector: 正常长文本不得误报', () => {
    test.each(['json', 'numbered', 'stack'])('持续推进的 %s 记录不触发中断', (format) => {
        const records = Array.from({ length: 160 }, (_, id) => {
            if (format === 'json') return JSON.stringify({ id, enabled: true, category: 'report', status: 'ready' });
            if (format === 'numbered') return `${id + 1}. Passed the scheduled review with no errors reported.`;
            return (
                `request ${id} returned a transient error\n    at eventQueue.push (queue.js:12:34)\n` +
                '    at processEvent (index.js:56:78)\n    at runBatch (batch.js:90:12)'
            );
        });
        const render = (rows: string[]) => {
            if (format === 'json') return `\`\`\`json\n[\n${rows.join(',\n')}\n]\n\`\`\``;
            if (format === 'stack') return `\`\`\`text\n${rows.join('\n')}\n\`\`\``;
            return rows.join('\n');
        };
        const report = render(records);
        const text = `${report}\n\nReview complete.`;
        expect(feedAsStream(new RepetitionDetector(), text, 64)).toBeNull();

        const repeated = render(Array.from({ length: 160 }, () => records[0]));
        expect(feedAsStream(new RepetitionDetector(), repeated, 64)).not.toBeNull();
    });

    test('结构化长文本（约 12K 字符）', () => {
        const text = makeNormalReasoning(100);
        expect(text.length).toBeGreaterThan(12000);
        expect(feedAsStream(new RepetitionDetector(), text, 512)).toBeNull();
    });

    test('结构化长文本（约 60K 字符）', () => {
        const text = makeNormalReasoning(450);
        expect(text.length).toBeGreaterThan(60000);
        expect(feedAsStream(new RepetitionDetector(), text, 512)).toBeNull();
    });

    test('大量重复结构的代码块（同名函数、相似分支）不误报', () => {
        let text = '';
        for (let i = 0; i < 400; i++) {
            text +=
                `// 第 ${i} 个工具调用分支，参数由 ${i} 决定\n` +
                `if (type === 'tool_${i}') {\n` +
                `    return handle${i}(payload, ${i * 13 + 7});\n` +
                '}\n\n';
        }
        expect(feedAsStream(new RepetitionDetector(), text, 512)).toBeNull();
    });
});

describe('RepetitionDetector: 历史回放边界', () => {
    test('近邻锚点不匹配时继续验证更远处的真实复读周期', () => {
        const fragment = (label: string) =>
            Array.from({ length: 5 }, (_, i) => createHash('sha256').update(`${label}:${i}`).digest('hex'))
                .join('')
                .slice(0, 216) + 'Z'.repeat(40);
        const copy = fragment('first') + fragment('second') + fragment('third');
        expect(feedAsStream(new RepetitionDetector(), copy.repeat(6), 37)).toMatchObject({
            metric: 'm4',
            onset: copy.length
        });
    });

    test.each(['-', '-.?!'])('短标点模式不会以成倍周期提前触发 M4（%s）', (pattern) => {
        expect(feedAsStream(new RepetitionDetector(), pattern.repeat(800 / pattern.length), 37)).toBeNull();
    });
    test('有独立标题的正常对照仅重复一份长快照时不触发 M2', () => {
        const unit = Array.from({ length: 150 }, (_, i) =>
            createHash('sha256').update(`alignment duplicate${i}`).digest('hex')
        )
            .join(' ')
            .slice(0, 9000);
        const first = '## Baseline\n\n```text\n';
        const between = '\n```\n\n## Confirmed output';
        const nextFence = '\n\n```text\n';
        const padding = (8 - ((unit.length + between.length + nextFence.length) % 8)) % 8;
        const text = first + unit + between + ' '.repeat(padding) + nextFence + unit + '\n```\n\nBoth outputs matched.';
        expect(feedAsStream(new RepetitionDetector(), text, 37)).toBeNull();
    });
    test.each([37, 512, 701])('逐步输出带唯一记录编号的长表格时不误报（分片 %i）', (chunk) => {
        const text = `Here are the requested records.\n\n${makeMarkdownTable(400)}\n\nAll records are listed above.`;
        expect(feedAsStream(new RepetitionDetector(), text, chunk)).toBeNull();
    });

    test('Markdown 表格省略两侧竖线时也保留有效记录', () => {
        const table = makeMarkdownTable(400).replace(/^\| | \|$/gm, '');
        expect(feedAsStream(new RepetitionDetector(), table, 37)).toBeNull();
    });

    test.each(['long', 'longFirst', 'missing', 'single'])('合法表格的 %s 行结构不会使后续记录失去保护', (kind) => {
        const single = kind === 'single';
        const header = single ? '| Details |\n| --- |' : '| Phase | ID | Status | Details |\n| --- | --- | --- | --- |';
        const rows = Array.from({ length: 140 }, (_, i) => {
            const id = String(i).padStart(3, '0');
            const details = 'Awaiting approval from the designated maintainer.';
            if (single) return `| Record ${id} ${details} |`;
            if (i === 1 && kind === 'missing') return `| Review | ${id} | pending |`;
            if (i === 1 && kind === 'longFirst')
                return `${'Extended detail. '.repeat(40)} | ${id} | pending | ${details}`;
            return `| Review | ${id} | pending | ${i === 1 && kind === 'long' ? 'Extended detail. '.repeat(40) : details} |`;
        });
        expect(feedAsStream(new RepetitionDetector(), [header, ...rows].join('\n'), 37)).toBeNull();
    });

    test.each([1, 2, 3])('表格的第 %i 个识别列能够区分有效记录', (column) => {
        const table = [
            '| Phase | ID | Status | Details |',
            '| --- | --- | --- | --- |',
            ...Array.from({ length: 100 }, (_, index) => {
                const cells = ['review', 'current', 'pending', 'Awaiting approval from the designated maintainer.'];
                cells[[0, 1, 3][column - 1]] += ` ${String(index).padStart(3, '0')}`;
                return `| ${cells.join(' | ')} |`;
            })
        ].join('\n');
        expect(feedAsStream(new RepetitionDetector(), table, 37)).toBeNull();
    });

    test('即使有表头，重复输出相同的行或重复整张表也会中断', () => {
        const table = makeMarkdownTable(80);
        const [header, separator, row] = table.split('\n');
        const repeatedRow = [header, separator, ...Array(400).fill(row)].join('\n');
        expect(feedAsStream(new RepetitionDetector(), repeatedRow, 37)).not.toBeNull();
        expect(feedAsStream(new RepetitionDetector(), `${table}\n\n`.repeat(8), 37)).not.toBeNull();
        expect(feedAsStream(new RepetitionDetector(), `\`\`\`md\n${repeatedRow}\n\`\`\``, 37)).not.toBeNull();
    });

    test('表格后开始骨架复读仍然中断，回滚保留表格', () => {
        const table = makeMarkdownTable(160);
        const text = `${table}\n\n${makeChineseSkeletonLoop(600)}`;
        const verdict = feedAsStream(new RepetitionDetector(), text, 37);
        expect(verdict).not.toBeNull();
        expect(findTruncationPoint(text, verdict!.onset)).toBeGreaterThanOrEqual(table.length);
    });

    test('密集代码块里的围栏和短语法行不算复读', () => {
        const text = Array.from(
            { length: 16 },
            (_, i) =>
                `阶段 ${i}，检查资源版本 ${i * 37}：\n\n\`\`\`ts\n` +
                `if (resource${i}.id === ${i * 71}) {\n` +
                `    return fetchResultFor${i}(resource${i}, ${i * 101});\n` +
                '}\n\n}\n);\n[]\n};\n```\n\n'
        ).join('');
        expect(feedAsStream(new RepetitionDetector(), text, 97)).toBeNull();
    });

    test.each([284, 369, 1144])('正常前缀后的 %i 字符整段复读不必填满 M2 窗口', (period) => {
        const prefix = makeNormalReasoning(60).slice(0, period > 1000 ? 8000 : 8151);
        const unit = makeNormalReasoning(10).slice(0, period - 1) + '！';
        const loop = unit.repeat(5) + unit.slice(0, 255);
        const text = prefix + loop;
        for (const chunk of [37, 701, text.length]) {
            const verdict = feedAsStream(new RepetitionDetector(), text, chunk);
            expect(verdict?.metric).toBe('m4');
            expect(text.slice(0, verdict!.onset)).toBe(prefix + unit);
        }
    });

    test('不到 M1 窗口的单字失控不能被后续正文掩盖', () => {
        const prefix = makeNormalReasoning(10).slice(0, 554);
        const text = prefix + '等'.repeat(574) + makeNormalReasoning(10).slice(0, 800);
        const verdict = feedAsStream(new RepetitionDetector(), text, 131);
        expect(verdict?.metric).toBe('m4');
        expect(text.slice(0, verdict!.onset)).toBe(prefix + '等');
    });

    test.each([0, 800])('单字复读落在采样点之间时仍中断（后续正文长度 %i）', (suffixLength) => {
        const normal = makeNormalReasoning(10);
        const prefix = normal.slice(0, 899);
        const text = prefix + '等'.repeat(500) + normal.slice(0, suffixLength);
        for (const chunk of [37, 512, text.length]) {
            expect(feedAsStream(new RepetitionDetector(), text, chunk)).toMatchObject({
                metric: 'm4',
                value: 384,
                onset: prefix.length + 1
            });
        }
    });

    test('正文里的少量逐字引用、空白和标点不触发短周期兜底', () => {
        const unit = makeNormalReasoning(10).slice(0, 369);
        const text = unit.repeat(3) + ' '.repeat(512) + '-'.repeat(420);
        expect(feedAsStream(new RepetitionDetector(), text, 131)).toBeNull();
    });
});

describe('RepetitionDetector: 增量与状态', () => {
    test('长周期判定在滑动窗口覆盖旧样本和回滚后保持一致', () => {
        const uniqueText = (key: string, blocks: number) =>
            Array.from({ length: blocks }, (_, i) => createHash('sha256').update(`${key}:${i}`).digest('hex')).join('');
        const prefix = uniqueText('prefix', 512);
        const copy = uniqueText('copy', 128);
        const text = prefix + copy.repeat(5);
        const detector = new RepetitionDetector();

        expect(detector.feed(prefix + copy.repeat(2))).toBeNull();
        const verdict = detector.feed(text);
        // 记录现有 M2 锚点选出的截断位置，而非假定恰好落在副本边界。
        expect(verdict).toMatchObject({ metric: 'm2', verifiedKeep: 42_944 });
        expect(detector.feed(prefix.slice(0, 512))).toBeNull();
        expect(feedAsStream(detector, text, 701)).toEqual(verdict);
    });

    test('分片长度不影响判定结果', () => {
        const text = makeChineseSkeletonLoop(600);
        const a = feedAsStream(new RepetitionDetector(), text, 128);
        const b = feedAsStream(new RepetitionDetector(), text, 1024);
        expect(a?.metric).toBe(b?.metric);
    });

    test('文本回退（请求回滚）后重新累积，不残留旧判定', () => {
        const detector = new RepetitionDetector();
        const normal = makeNormalReasoning(100);
        expect(detector.feed(normal.slice(0, 6000))).toBeNull();
        // 模拟回滚到更短的内容：检测器必须丢弃旧偏移量重新累积
        expect(detector.feed(normal.slice(0, 1200))).toBeNull();
        const verdict = detector.feed(normal + makeChineseSkeletonLoop(600));
        expect(verdict).not.toBeNull();
    });

    test('命中后重置：同一检测器可继续用于下一段文本', () => {
        const detector = new RepetitionDetector();
        expect(feedAsStream(detector, makeEnglishSkeletonLoop(600), 256)).not.toBeNull();
        // 重置后喂正常文本不应继续命中
        expect(feedAsStream(detector, makeNormalReasoning(120), 512)).toBeNull();
    });
});

describe('findTruncationPoint: 截断点回退到自然边界', () => {
    test('优先回退到段落边界', () => {
        const text = '第一段内容。\n\n第二段内容。\n\n（执行）\n\n（内容）\n\n好。\n\n';
        const keep = findTruncationPoint(text, text.indexOf('（执行）'));
        expect(keep).toBeLessThan(text.length);
        expect(text.slice(0, keep).endsWith('第二段内容。')).toBe(true);
    });

    test('没有段落边界时回退固定步长', () => {
        const text = 'a'.repeat(3000) + '（执行）（内容）好。'.repeat(100);
        const onset = text.length;
        const keep = findTruncationPoint(text, onset);
        expect(keep).toBe(onset - REPETITION_CONSTANTS.checkInterval);
    });

    test('退化起点接近开头时不会越界', () => {
        const text = '（执行）（内容）好。'.repeat(100);
        expect(findTruncationPoint(text, 10)).toBeGreaterThanOrEqual(0);
    });
});

describe('deadloop harness 钩子：命中后退化为中断并给出回滚位置', () => {
    test.each([2, 12])('M2 判定窗口跨越正常前缀时保留前缀（变体复杂度=%i）', async (changes) => {
        const { GlobalHooks } = await import('../../../main/aikernel/hooks.js');
        const { registerDeadloopHarness } = await import('../../../main/aikernel/harnesses/chat/deadloop.js');
        const { AssistantMessage } = await import('../../../main/aikernel/messages.js');
        registerDeadloopHarness();
        const makeText = (label: string, length: number) =>
            Array.from({ length: Math.ceil(length / 65) + 2 }, (_, i) =>
                createHash('sha256').update(`${label}${i}`).digest('hex')
            )
                .join(' ')
                .slice(0, length);
        const prefix = makeText('prefix normal', 9000) + ' Final valid statement.';
        const body = makeText('unit normal', changes === 2 ? 998 : 3000);
        const copies = Array.from({ length: 20 }, (_, i) => {
            if (changes === 2) return body.slice(0, 257) + String(i).padStart(2, '0') + body.slice(257);
            return (
                Array.from(
                    { length: changes },
                    (_, j) => String.fromCharCode(33 + i) + body.slice(j * 64 + 1, (j + 1) * 64)
                ).join('') + body.slice(changes * 64)
            );
        });
        const message = new AssistantMessage().appendText(prefix + copies.join(''));
        const action = await GlobalHooks.checkAfterAssistantChunkMerge({
            task: { task_id: 'm2-valid-prefix' } as any,
            assistantMessage: message,
            firstAffectedPart: 0,
            chunk: undefined as any
        });
        expect(action.operation).toBe('interrupt');
        if (action.operation !== 'interrupt') return;
        const kept = action.rollback!.keepChars;
        if (changes === 2) expect(kept).toBe(prefix.length + copies[0].length);
        else {
            expect(kept).toBeGreaterThanOrEqual(prefix.length);
            expect(kept).toBeLessThan(prefix.length + copies[0].length + copies[1].length);
        }
    });
    test.each([false, true])('段内短周期复读保留正常正文，即使上一段落边界距循环较远（有变体=%s）', async (variant) => {
        const { GlobalHooks } = await import('../../../main/aikernel/hooks.js');
        const { registerDeadloopHarness } = await import('../../../main/aikernel/harnesses/chat/deadloop.js');
        const { AssistantMessage } = await import('../../../main/aikernel/messages.js');
        registerDeadloopHarness();
        const diversified = Array.from({ length: 75 }, (_, i) =>
            createHash('sha256').update(`review${i}`).digest('hex')
        ).join(' ');
        const normal = `${diversified.slice(0, 600)}\n\n${diversified.slice(600, variant ? 3600 : 3900)} End of valid content.`;
        const loop = variant
            ? Array.from({ length: 220 }, (_, i) => '.!?-'.repeat(9) + String(i).padStart(3, '0')).join('')
            : '.!?-'.repeat(3200);
        const text = normal + loop;
        const assistantMessage = new AssistantMessage().appendText(text);
        const action = await GlobalHooks.checkAfterAssistantChunkMerge({
            task: { task_id: 'in-paragraph-loop' } as any,
            assistantMessage,
            firstAffectedPart: 0,
            chunk: undefined as any
        });
        expect(action).toMatchObject({ operation: 'interrupt', rollback: { partIndex: 0, keepChars: normal.length } });
    });

    test('思考通道退化时返回 interrupt，且回滚位置早于文本末尾', async () => {
        const { GlobalHooks } = await import('../../../main/aikernel/hooks.js');
        const { registerDeadloopHarness } = await import('../../../main/aikernel/harnesses/chat/deadloop.js');
        const { AssistantMessage, ReasoningMessagePart } = await import('../../../main/aikernel/messages.js');
        registerDeadloopHarness();

        const message = new AssistantMessage();
        const part = new ReasoningMessagePart('有效分析：先确认调用链，再核对行号。\n\n', 'reasoning_content');
        part.content += '（执行）\n\n（内容）\n\n好。\n\n'.repeat(600);
        message.content.push(part);

        const action = await GlobalHooks.checkAfterAssistantChunkMerge({
            task: { task_id: 'task-repetition' } as any,
            assistantMessage: message,
            firstAffectedPart: 0,
            chunk: undefined as any
        });

        expect(action.operation).toBe('interrupt');
        if (action.operation !== 'interrupt') return;
        expect(action.reason).toBe('repetition');
        expect(action.message).toContain('repetition loop');
        expect(action.rollback).toBeDefined();
        expect(action.rollback!.partIndex).toBe(0);
        expect(action.rollback!.keepChars).toBeLessThan(part.content.length);
    });

    test('正常文本不触发中断', async () => {
        const { GlobalHooks } = await import('../../../main/aikernel/hooks.js');
        const { AssistantMessage, TextMessagePart } = await import('../../../main/aikernel/messages.js');

        const message = new AssistantMessage();
        message.content.push(new TextMessagePart(makeNormalReasoning(200)));

        const action = await GlobalHooks.checkAfterAssistantChunkMerge({
            task: { task_id: 'task-normal' } as any,
            assistantMessage: message,
            firstAffectedPart: 0,
            chunk: undefined as any
        });

        expect(action.operation).toBe('accept');
    });
});

describe('findTruncationPoint: 清掉循环遗留（段落去重）', () => {
    test('保留循环前的同名标题和结论，同时清掉包含变体段落的循环尾部', () => {
        const normal = '## 检查结果\n\n第一项有效结论。\n\n## 检查结果\n\n第二项有效结论。';
        const cycle = '（调用）\n\n好。';
        const text = [
            normal,
            cycle,
            ...Array.from({ length: 30 }, (_, index) => `${cycle}\n\n当前变体 ${index}`),
            '结束'
        ].join('\n\n');
        expect(text.slice(0, findTruncationPoint(text, text.indexOf('\n\n结束')))).toBe(`${normal}\n\n${cycle}`);
    });

    test('段落边界就在循环起点时保留最后的正常结论', () => {
        const normal = '## 检查结果\n\n第一项有效结论。\n\n## 检查结果\n\n第二项有效结论。';
        const text = `${normal}\n\n${makeEnglishSkeletonLoop(600)}`;
        expect(text.slice(0, findTruncationPoint(text, normal.length + 2))).toBe(normal);
    });

    test('每份重复内容都夹有独立变体时，不会将整个循环前缀留在上下文', () => {
        const normal = '第一项有效结论。\n\n第二项有效结论。';
        const paragraphs = Array.from({ length: 60 }, (_, index) => `（调用）\n\n本次变体 ${index}`);
        const text = [normal, ...paragraphs, '结束'].join('\n\n');
        const kept = text.slice(0, findTruncationPoint(text, text.indexOf('\n\n结束')));
        expect(kept).toContain(normal);
        expect(kept.match(/（调用）/g)?.length).toBeLessThanOrEqual(2);
    });

    test('长周期复读没有段落边界时，也只保留第一份完整副本', () => {
        const prefix = '## 检查结果\n\n第一项有效结论。\n\n## 检查结果\n\n第二项有效结论。\n\n';
        const unit = makeNormalReasoning(40).replaceAll('\n', ' ').slice(0, 3000) + '！';
        const text = prefix + unit.repeat(12);
        const keep = findTruncationPoint(text, prefix.length + unit.length * 7);
        expect(text.slice(0, keep)).toBe(prefix + unit);
    });

    test('长周期复读的每份副本只改一个字符时，仍清理无段落边界的尾部', () => {
        const prefix = '## 检查结果\n\n第一项有效结论。\n\n## 检查结果\n\n第二项有效结论。\n\n';
        const body = makeNormalReasoning(40).replaceAll('\n', ' ').slice(0, 2998);
        const copies = Array.from({ length: 12 }, (_, index) => body + String(index).padStart(3, '0'));
        const text = prefix + copies.join('');
        const keep = findTruncationPoint(text, prefix.length + copies[0].length * 7);
        expect(keep).toBe(prefix.length + copies[0].length);
    });

    test.each([1, 8])('长周期副本逐轮增加 %i 个字符时，也只保留第一份', (growth) => {
        const prefix = '## 检查结果\n\n第一项有效结论。\n\n## 检查结果\n\n第二项有效结论。\n\n';
        const unit = makeNormalReasoning(100).replaceAll('\n', ' ').slice(0, 8001);
        const text = prefix + Array.from({ length: 13 }, (_, index) => unit + '!'.repeat(index * growth)).join('');
        expect(findTruncationPoint(text, prefix.length + unit.length * 7)).toBe(prefix.length + unit.length);
    });

    test.each([true, false])('插入或删除发生在副本中段时也能对齐首份边界（增长=%s）', (growing) => {
        const prefix = '第一项有效结论。\n\n第二项有效结论。\n\n';
        const unit = Array.from({ length: 200 }, (_, index) =>
            createHash('sha256').update(`middle${index}`).digest('hex')
        )
            .join('')
            .slice(0, 8001);
        const copies = Array.from({ length: 15 }, (_, index) => {
            const size = (growing ? index : 14 - index) * 4;
            return unit.slice(0, 4000) + '!'.repeat(size) + unit.slice(4000);
        });
        const text = prefix + copies.join('');
        const verdict = feedAsStream(new RepetitionDetector(), text, 512);
        expect(verdict?.metric).toBe('m2');
        expect(findTruncationPoint(text, verdict!.onset)).toBe(prefix.length + copies[0].length);
    });

    test.each(['增长', '缩短', '等长', '近邻', '近邻多'])('副本内有两处独立长度变化（%s）时只保留首份', (mode) => {
        const prefix = '## Result\n\nFirst conclusion.\n\n## Result\n\nSecond conclusion.\n\n';
        const body = Array.from({ length: 200 }, (_, i) => createHash('sha256').update(`next audit${i}`).digest('hex'))
            .join(' ')
            .slice(0, 8001);
        const copies = Array.from({ length: 16 }, (_, i) => {
            const growth = mode === '近邻多' ? 8 : 2;
            const first = (mode === '缩短' ? 15 - i : i) * growth;
            const second = (mode === '增长' || mode.startsWith('近邻') ? i : 15 - i) * growth;
            const secondAt = mode === '近邻' ? 2016 : mode === '近邻多' ? 2031 : 6000;
            return (
                body.slice(0, 2000) +
                '!'.repeat(first) +
                body.slice(2000, secondAt) +
                '?'.repeat(second) +
                body.slice(secondAt)
            );
        });
        const input = prefix + copies.join('');
        const detector = new RepetitionDetector();
        for (let end = 512; end <= input.length; end += 512) {
            const observed = input.slice(0, end);
            const verdict = detector.feed(observed);
            if (!verdict) continue;
            expect(verdict.metric).toBe('m2');
            const keep = findTruncationPoint(observed, verdict.onset);
            expect(keep).toBe(prefix.length + copies[0].length);
            return;
        }
        throw new Error('Expected the stream to be interrupted');
    });

    test('多处变长回溯保留循环前有相似内容的独立记录', () => {
        const unit = Array.from({ length: 180 }, (_, i) => createHash('sha256').update(`record${i}`).digest('hex'))
            .join('')
            .slice(0, 8001);
        const prefix = `原始记录。\n\n${unit.slice(0, 3900)}${'Different verified data. '.repeat(8)}${unit.slice(4100)}\n\n记录确认完毕。\n\n`;
        const copies = Array.from(
            { length: 14 },
            (_, i) =>
                unit.slice(0, 2000) + '!'.repeat(i * 2) + unit.slice(2000, 6000) + '?'.repeat(i * 2) + unit.slice(6000)
        );
        const input = prefix + copies.join('');
        expect(findTruncationPoint(input, prefix.length + unit.length * 7)).toBe(prefix.length + copies[0].length);
    });

    test('首个锚点只能解释后几份副本时会继续找更早的证据', () => {
        const sample = Array.from({ length: 160 }, (_, i) =>
            createHash('sha256').update(`anchor seed${i}`).digest('hex')
        ).join(' ');
        const unit = sample.slice(0, 3001);
        const heading = '## Report\n\nValid conclusion.\n\n';
        const prefix = heading + sample.slice(3500, 3500 + 681 - heading.length - 2) + '\n\n';
        const copies = Array.from(
            { length: 16 },
            (_, i) =>
                unit.slice(0, 750) +
                '!'.repeat(i * 8) +
                unit.slice(750, 2250) +
                '?'.repeat((15 - i) * 8) +
                unit.slice(2250)
        );
        const observed = (prefix + copies.join('')).slice(0, 33280);
        expect(findTruncationPoint(observed, 21280)).toBe(prefix.length + copies[0].length);
    });

    test('退化起点落在循环中间时，只保留循环的首次出现', () => {
        const normal = '第一段结论：需要先确认调用链。\n\n第二段结论：再核对行号。\n\n';
        const loop = '（调用）\n\n好。\n\n'.repeat(300);
        const text = normal + loop;

        // 退化起点取在循环深处，模拟检测窗口滞后
        const keep = findTruncationPoint(text, text.length - 100);
        const kept = text.slice(0, keep);

        expect(kept).toContain('第二段结论');
        // 循环里的模板段最多保留首次出现的一份，后面 299 份全部清掉
        expect(kept.split('（调用）').length - 1).toBeLessThanOrEqual(1);
        expect(keep).toBeLessThan(normal.length + 200);
    });

    test('正常文本里只有真正重复的尾段被丢弃', () => {
        const text = '甲段落。\n\n乙段落。\n\n乙段落。\n\n乙段落。\n\n';
        const keep = findTruncationPoint(text, text.length - 2);
        // 末尾连续重复的「乙段落。」全部丢弃，停在第一处不重复的边界
        expect(text.slice(0, keep)).toContain('甲段落。');
        expect(text.slice(0, keep).split('乙段落。').length - 1).toBe(1);
    });
});

describe('findTruncationPoint: 代码围栏感知', () => {
    test('完整列表公式中的字面反引号不会触发围栏回退', () => {
        const normal = '- 已确认说明\n  $$\n  ```\n  x+y=1\n  $$';
        const text = `${normal}\n\n${makeChineseSkeletonLoop(100)}`;
        expect(findTruncationPoint(text, normal.length + 2)).toBe(normal.length);
    });
    test.each([
        ['- 已确认的结论。', '    ```ts', '    const value = 1;'],
        ['10. 已确认的结论。', '      ~~~ts', '      const value = 1;'],
        ['> - 已确认的结论。\n>', '>     ```ts', '>     const value = 1;'],
        ['> - 已确认的结论。', '    ```ts', '    const value = 1;'],
        ['- 外层说明。\n  - 已确认的结论。', '      ```ts', '      const value = 1;'],
        ['- 已确认的结论。', '\t```ts', '\tconst value = 1;'],
        ['- 条目正文。\n此行延续同一段落。', '    ```ts', '    const value = 1;']
    ])('列表中的未闭合围栏回退到围栏前（%s）', (normal, opening, line) => {
        const prefix = `${normal}\n${opening}\n${line}`;
        const text = `${prefix}\n\n${makeChineseSkeletonLoop(100)}`;
        expect(findTruncationPoint(text, prefix.length + 2)).toBe(normal.length);
    });

    test.each([
        '- 已确认的结论。\n\n    ```ts\n    const value = 1;\n    ```\n\n后续结论。',
        '普通说明。\n\n    ```ts\n    缩进代码示例本来就没有围栏闭合行。',
        '普通说明。\n2. 此行不能打断当前段落成为有序列表。\n    ```ts\n    此处仍然是普通内容。',
        '> - 引用中的列表。\n>\n    ```ts\n    此处是引用外的缩进代码。',
        '<div>\n- HTML 块中的字面列表\n    ```ts\n    字面围栏\n</div>',
        '<!--\n- 注释中的字面列表\n\n    ```ts\n    字面围栏\n-->'
    ])('已闭合围栏及字面反引号不会回滚正常内容（%s）', (normal) => {
        const text = `${normal}\n\n${makeChineseSkeletonLoop(100)}`;
        expect(findTruncationPoint(text, normal.length + 2)).toBe(normal.length);
    });
    test('引用块内的未闭合代码围栏也会回退到围栏前', () => {
        const normal = '> 这里是引用中的有效说明。';
        const code = `${normal}\n>\n> \`\`\`ts\n> const value = 1;`;
        const text = `${code}\n\n${makeChineseSkeletonLoop(100)}`;
        expect(text.slice(0, findTruncationPoint(text, code.length + 2))).toBe(`${normal}\n>`);
    });
    test('行内反引号不会误删复读前的正文', () => {
        const normal = '行内示例为 ```` ``` ````。\n\n保留这段结论。';
        const text = `${normal}\n\n${makeChineseSkeletonLoop(100)}`;
        expect(text.slice(0, findTruncationPoint(text, normal.length + 2))).toBe(normal);
    });

    test('围栏从首行开始时也能回退到开头', () => {
        const code = '```ts\nconst a = 1;';
        const text = `${code}\n\n${makeChineseSkeletonLoop(100)}`;
        expect(findTruncationPoint(text, code.length + 2)).toBe(0);
    });

    test('较短或另一种围栏标记不能闭合代码块', () => {
        const normal = '紧接围栏的说明。';
        const code = `${normal}\n~~~~ts\nconst a = 1;\n~~~\n\`\`\``;
        const text = `${code}\n\n${makeChineseSkeletonLoop(100)}`;
        expect(text.slice(0, findTruncationPoint(text, code.length + 2))).toBe(normal);
    });

    test('CRLF 围栏按行识别，能回滚到围栏前的正文', () => {
        const normal = '保留说明。';
        const code = `${normal}\r\n\`\`\`ts\r\nconst a = 1;`;
        const text = `${code}\n\n${makeChineseSkeletonLoop(100)}`;
        expect(text.slice(0, findTruncationPoint(text, code.length + 2))).toBe(normal);
    });

    test('截断点落在未闭合的代码块内时，退到围栏之前', () => {
        const text = '说明段落。\n\n```ts\nconst a = 1;\n\n' + '（调用）\n\n好。\n\n'.repeat(200);
        const keep = findTruncationPoint(text, text.length - 100);

        expect(text.slice(0, keep)).not.toContain('```');
        expect(text.slice(0, keep).endsWith('说明段落。')).toBe(true);
    });

    test('围栏已闭合时不受影响', () => {
        const text = '说明段落。\n\n```ts\nconst a = 1;\n```\n\n后续结论说明。\n\n';
        const keep = findTruncationPoint(text, text.length);
        expect(text.slice(0, keep)).toContain('```');
        expect(text.slice(0, keep).endsWith('后续结论说明。')).toBe(true);
    });
});

/** 骨架词 + 变体长句混合的循环：字符级多样性被抬高，只能靠行级指标发现。 */
function makeMixedSkeletonLoop(repeats: number): string {
    let out = '';
    for (let i = 0; i < repeats; i++) {
        out += '（调用）\n\n执行。\n\ndo it.\n\n';
        if (i % 3 === 0) {
            out +=
                `现在处理第 ${i} 个问题：需要确认 ${i} 号分支在冷启动时的行为，` +
                `以及 ${i % 7} 号资源在回收时机上是否正确。\n\n`;
        }
    }
    return out;
}

/** 浏览器控制台堆栈反复打印：行重复率高，但行很长，属于正常内容。 */
function makeRepeatedConsoleLog(repeats: number): string {
    let out = '';
    for (let i = 0; i < repeats; i++) {
        out +=
            `applications/inject${i % 5}.app/icon.png net::ERR_FILE_NOT_FOUND\n` +
            'Image\n' +
            `onerror @ index.html:${i}\n` +
            'error\n' +
            `reloadApplicationList @ index-abYAkapI.js:${600 + (i % 40)}\n` +
            'await in reloadApplicationList\n' +
            `(anonymous) @ index-abYAkapI.js:${490 + (i % 30)}\n` +
            `g @ VM${i % 9}:2\n` +
            `emit @ VM${i % 7} sandbox_bundle:2\n` +
            `onMessage @ VM${i % 6} sandbox_bundle:2\n`;
    }
    return out;
}

describe('RepetitionDetector: 行级指标 M3', () => {
    test('骨架词夹杂变体长句的循环能命中（M1 抓不到这类）', () => {
        const text = makeMixedSkeletonLoop(300);
        const detector = new RepetitionDetector();
        const verdict = feedAsStream(detector, text, 512);

        expect(verdict).not.toBeNull();
        expect(verdict!.metric).toBe('m3');
        expect(verdict!.onset).toBeLessThan(text.length / 2);
    });

    test('正常重复的控制台堆栈不命中', () => {
        // 真实任务里的控制台日志片段（5.9K / 29K 字符）重复 shingle 占比只有 0~0.33，
        // 短行占比 0~0.27，两个指标都远离阈值。这里用同量级构造验证不误报。
        // 已知边界：若日志被逐字重复到十万字符量级，M2 会把它当成退化——真实数据中未出现。
        const text = makeRepeatedConsoleLog(40);
        expect(text.length).toBeGreaterThan(10000);
        expect(feedAsStream(new RepetitionDetector(), text, 512)).toBeNull();
    });
});

/** ASCII 框图：框线 + 整排名对齐空格，正文各不相同。 */
function makeAsciiPanel(title: string, rows: string[]): string {
    const width = 73;
    const cell = (text: string) => {
        const padding = Math.max(0, width - [...text].length - 4);
        return `│  ${text}${' '.repeat(padding)}│`;
    };
    return [
        '```',
        `┌${'─'.repeat(width)}┐`,
        `│${title}${' '.repeat(Math.max(0, width - title.length))}│`,
        `├${'─'.repeat(width)}┤`,
        ...rows.map((row) => (row ? cell(row) : `│${' '.repeat(width)}│`)),
        `└${'─'.repeat(width)}┘`,
        '```'
    ].join('\n');
}

describe('RepetitionDetector: 排版噪声不得触发（历史误报回归）', () => {
    test('ASCII 框图报告（框线 + 对齐空格）不判为复读', () => {
        const text = [
            makeAsciiPanel('性能总结', [
                '问题：STUN+DHT方案到底有多慢？',
                '',
                '📊 首次连接时间:',
                '   • 理想网络：3-5秒',
                '   • 一般网络：5-8秒',
                '   • 中国网络：8-15秒',
                '   • 最差情况：15-30秒（需要TURN降级）',
                '',
                '📊 二次连接时间（有缓存）:',
                '   • 理想情况：500ms-2秒',
                '   • 一般情况：1-3秒'
            ]),
            makeAsciiPanel('用户体验优化方案', [
                '优化1: 二维码扫码（推荐）',
                '耗时：5-10秒',
                '优点：几乎零输入，体验最佳',
                '',
                '优化2: 剪贴板同步',
                '设备A: 点击"复制连接码"',
                '设备B: 点击"从剪贴板粘贴"',
                '耗时：10-20秒',
                '',
                '优化3: 简化连接码',
                '使用纯数字：1234-5678-9012'
            ]),
            makeAsciiPanel('用户提示文案', [
                '连接码生成页面:',
                '⚠️ 重要提示',
                '   • 连接码有效期：60分钟',
                '   • 请保持应用在前台运行',
                '   • 网络变化后需要重新生成连接码',
                '   • 建议对方在5分钟内完成连接',
                '',
                '[✓ 我已知晓]  [生成连接码]'
            ])
        ].join('\n\n');

        expect(text.length).toBeGreaterThan(REPETITION_CONSTANTS.m1Window);
        // 修复前这段文本的 distinct-8gram 会跌到 0.17~0.24，被误判成退化循环。
        expect(feedAsStream(new RepetitionDetector(), text, 128)).toBeNull();
    });

    test('对齐表格里大量短单元格不判为复读', () => {
        const rows = Array.from({ length: 60 }, (_, i) => {
            const state = ['pending', 'running', 'ready'][i % 3];
            return `| ${String(i + 1).padStart(3, '0')} | ${state.padEnd(8)} | Awaiting approval from the maintainer. |`;
        });
        const text = `| ID | State | Notes |\n| --- | --- | --- |\n${rows.join('\n')}`;
        expect(text.length).toBeGreaterThan(REPETITION_CONSTANTS.m1Window);
        expect(feedAsStream(new RepetitionDetector(), text, 128)).toBeNull();
    });
});

describe('RepetitionDetector: 流结束时的尾部判定', () => {
    test('末尾不足一个检查区间的多份复读由 flush 判定', () => {
        const piece = makeNormalReasoning(60).slice(0, 2000);
        const text = piece.repeat(5);
        const detector = new RepetitionDetector();
        for (let end = 256; end < text.length; end += 256) {
            // 尾部之前都推进不到完整的判定点，feed 应当保持沉默
            expect(detector.feed(text.slice(0, end))).toBeNull();
        }
        expect(detector.flush(text)).toMatchObject({ metric: 'm4' });
    });

    test('flush 对正常长文本保持静默', () => {
        const text = makeNormalReasoning(450);
        const detector = new RepetitionDetector();
        for (let end = 256; end < text.length; end += 256) detector.feed(text.slice(0, end));
        expect(detector.flush(text)).toBeNull();
    });

    test('flush 后的继续输入不会重复计数', () => {
        const text = makeNormalReasoning(120);
        const detector = new RepetitionDetector();
        for (let end = 256; end <= text.length; end += 256) detector.feed(text.slice(0, end));
        expect(detector.flush(text)).toBeNull();
        // 同一段文本再 flush 一次不应凭空产生判定
        expect(detector.flush(text)).toBeNull();
        expect(feedAsStream(detector, text, 512)).toBeNull();
    });
});

describe('RepetitionDetector: 两份逐字相同的超长副本', () => {
    test('整段分析被原样复述一遍时由两份副本证据命中', () => {
        const unit = makeNormalReasoning(100);
        expect(unit.length).toBeGreaterThan(8192);
        const text = unit + unit;
        const detector = new RepetitionDetector();
        // 第二份还在输出时无法逐字比对，流式阶段保持沉默
        expect(feedAsStream(detector, text, 512)).toBeNull();
        // 流结束时的收尾检查才发现整段被复述
        expect(detector.flush(text)).toMatchObject({ metric: 'm2', verifiedKeep: unit.length });
    });

    test('单行纯数据长串重复两份不算复读', () => {
        const data = Array.from({ length: 300 }, (_, i) => createHash('sha256').update(`dump:${i}`).digest('hex')).join(
            ''
        );
        const detector = new RepetitionDetector();
        feedAsStream(detector, data + data, 512);
        expect(detector.flush(data + data)).toBeNull();
    });

    test('两份副本之间有标题分隔时不判定', () => {
        const unit = makeNormalReasoning(100);
        const text = `## Baseline\n\n${unit}\n\n## Confirmed output\n\n${unit}`;
        const detector = new RepetitionDetector();
        feedAsStream(detector, text, 512);
        expect(detector.flush(text)).toBeNull();
    });
});

describe('AssistantMessage.truncateStreamPart: 截断范围', () => {
    test('保留合并前已收口的工具调用，只丢弃同一分片里后续的 part', () => {
        const message = new AssistantMessage([]);
        const part = new ToolCallMessagePart();
        part.toolcalls.push(new ToolCall(0, 'call-1', 'read_file', '{"path":"a.ts"}'));
        message.content.push(part);
        message.appendText('重复内容。'.repeat(600));

        const discarded = message.truncateStreamPart(1, 10, 1);
        expect(discarded).toBeGreaterThan(0);
        expect(message.content.length).toBe(2);
        expect(message.content[0].type).toBe('tool_call');
        expect(message.content[1].type).toBe('text');
    });

    test('同一分片内位于循环之后的 part 仍被丢弃', () => {
        const message = new AssistantMessage([]);
        message.appendText('重复内容。'.repeat(600));
        // 插入一个工具调用，让随后的正文另起一个 part
        const between = new ToolCallMessagePart();
        between.toolcalls.push(new ToolCall(0, 'call-2', 'read_file', '{}'));
        message.content.push(between);
        message.appendText('跟在循环之后的内容');
        expect(message.content.length).toBe(3);

        message.truncateStreamPart(0, 10, 0);
        expect(message.content.length).toBe(1);
        expect(message.content[0].type).toBe('text');
    });
});

describe('RepetitionDetector: 收尾检查的幂等性与归一化召回', () => {
    test('同一个 part 被多次收尾检查后，表格保护状态不被清空', () => {
        const table = `Here are the records.\n\n${makeMarkdownTable(600)}`;
        const snapshot = table.slice(0, 20000);
        const detector = new RepetitionDetector();
        const rows = () => (detector as unknown as { structuredRows: { tableColumns: number } }).structuredRows;

        expect(detector.feed(snapshot)).toBeNull();
        expect(rows().tableColumns).toBe(3);

        // 多轮请求会对同一个 part 反复收尾：重复扫描同一段不能把表格状态清掉
        expect(detector.flush(snapshot)).toBeNull();
        expect(rows().tableColumns).toBe(3);
        expect(detector.flush(snapshot)).toBeNull();
        expect(rows().tableColumns).toBe(3);

        expect(feedAsStream(detector, `${table}\n\nAll records are listed above.`, 512)).toBeNull();
    });

    test('同一张 ASCII 框图反复输出仍判为复读（归一化不掩盖真实重复）', () => {
        const block = makeAsciiPanel('性能总结', [
            '问题：STUN+DHT方案到底有多慢？',
            '📊 首次连接时间: 3-5秒',
            '📊 二次连接时间（有缓存）: 500ms-2秒'
        ]);
        expect(feedAsStream(new RepetitionDetector(), block.repeat(8), 128)).not.toBeNull();
    });

    test('引用用户长文后再分析不判为复读', () => {
        const doc = makeNormalReasoning(120);
        const text = `> 用户提供的文档：\n\n${doc}\n\n以上是原文。我的分析如下：\n\n${doc.slice(0, 3000)}`;
        expect(feedAsStream(new RepetitionDetector(), text, 512)).toBeNull();
        expect(new RepetitionDetector().flush(text)).toBeNull();
    });
});

describe('RepetitionDetector: 长段落的两份副本', () => {
    test('每行几百字符的整段复述也能被收尾检查命中', () => {
        const body = Array.from(
            { length: 24 },
            (_, i) =>
                `段落 ${i}：` +
                Array.from({ length: 24 }, (_, k) => `条目 ${i}-${k} 的数值为 ${i * 31 + k * 7}。`).join('')
        ).join('\n');
        const unit = `${body}\n`;
        expect(unit.length).toBeGreaterThan(8192);
        const text = unit + unit;

        const detector = new RepetitionDetector();
        expect(feedAsStream(detector, text, 512)).toBeNull();
        expect(detector.flush(text)).toMatchObject({ metric: 'm2', verifiedKeep: unit.length });
    });
});
