import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { CommunityInspirationStore } from '../../../../main/applications/inspiration/community.js';

/**
 * 社区案例的使用时间戳（usage.json）：下载 / 打开详情 / 做同款。
 * - 只记录社区安装的案例，内置案例没有使用记录；
 * - 三类时间戳合并写入同一个文件，彼此不覆盖；
 * - 删除案例时一并忘记它的记录。
 */

function caseManifest(id: string): object {
    return {
        schemaVersion: 1,
        id,
        version: 1,
        title: { 'zh-CN': `案例 ${id}` },
        description: { 'zh-CN': '社区灵感案例。' },
        category: 'analysis',
        author: { name: 'OpenDesk Team' },
        previewEntries: [
            {
                type: 'file',
                path: 'assets/report.html',
                title: { 'zh-CN': '预览' },
                description: { 'zh-CN': '示例报告预览' }
            }
        ],
        recipe: { prompt: { 'zh-CN': '生成周报。' }, agentRef: null, skills: [] },
        inputs: [],
        outputs: [{ path: 'report.html', type: 'html' }]
    };
}

/** 直接写出一个已安装案例：使用记录只关心案例是否已安装，不关心它是怎么安装的 */
function installCase(root: string, id: string): string {
    const directory = path.join(root, 'cases', id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(caseManifest(id)));
    return directory;
}

function makeStore(): { store: CommunityInspirationStore; root: string; usageFile: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-inspiration-usage-'));
    roots.push(root);
    const store = new CommunityInspirationStore(root);
    store.init();
    return { store, root, usageFile: path.join(root, 'usage.json') };
}

function readUsage(usageFile: string): { cases: Record<string, Record<string, string>> } {
    return JSON.parse(fs.readFileSync(usageFile, 'utf8'));
}

const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const roots: string[] = [];

beforeEach(() => {
    roots.length = 0;
});

afterEach(() => {
    for (const root of roots) {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

// ── 只记录已安装的社区案例 ───────────────────────────────────────────────

test('usage timestamps are only recorded for installed community cases', () => {
    const { store, usageFile } = makeStore();

    // 未安装的案例（包括内置案例的 id）没有任何记录，也不会创建记录文件
    store.recordCaseOpened('not-installed');
    store.recordCaseReproduced('not-installed');
    assert.equal(store.readCaseUsage('not-installed'), undefined);
    assert.equal(fs.existsSync(usageFile), false);
});

// ── 时间戳的合并与持久化 ─────────────────────────────────────────────────

test('open and reproduce timestamps accumulate and survive store instances', () => {
    const { store, root, usageFile } = makeStore();
    installCase(root, 'weekly-insight');
    installCase(root, 'brand-audit');

    store.recordCaseOpened('weekly-insight');
    const opened = store.readCaseUsage('weekly-insight');
    assert.match(opened!.openedAt!, ISO_PATTERN);
    assert.equal(opened!.reproducedAt, undefined);

    // 写入的是 ISO 时间戳：记录做同款时间时保留同一案例的其它时间戳
    store.recordCaseReproduced('weekly-insight');
    const reproduced = store.readCaseUsage('weekly-insight')!;
    assert.equal(reproduced.openedAt, opened!.openedAt);
    assert.match(reproduced.reproducedAt!, ISO_PATTERN);
    assert.ok(reproduced.reproducedAt! >= opened!.openedAt!);
    assert.equal(reproduced.downloadedAt, undefined);

    // 只动当前案例：另一个已安装案例仍然没有记录
    assert.equal(store.readCaseUsage('brand-audit'), undefined);

    // 落盘内容：schemaVersion + 每个案例的时间戳
    assert.deepEqual(Object.keys(readUsage(usageFile)), ['schemaVersion', 'cases']);
    assert.deepEqual(Object.keys(readUsage(usageFile).cases), ['weekly-insight']);
    assert.equal(readUsage(usageFile).cases['weekly-insight'].openedAt, opened!.openedAt);

    // 新的 store 实例（重启后）读到同一份记录
    const restarted = new CommunityInspirationStore(root);
    restarted.init();
    assert.deepEqual(restarted.readCaseUsage('weekly-insight'), reproduced);
});

test('recording the same kind of timestamp again keeps the latest one', async () => {
    const { store, root } = makeStore();
    installCase(root, 'weekly-insight');

    store.recordCaseOpened('weekly-insight');
    const first = store.readCaseUsage('weekly-insight')!.openedAt;
    // 同一毫秒内连写两次会得到相同的时间戳：跨过这一毫秒再写
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.recordCaseOpened('weekly-insight');

    const latest = store.readCaseUsage('weekly-insight')!;
    assert.notEqual(latest.openedAt, first);
    assert.deepEqual(Object.keys(latest), ['openedAt']);
});

// ── 删除与损坏数据 ───────────────────────────────────────────────────────

test('deleting a case forgets its usage record and keeps the others', () => {
    const { store, root, usageFile } = makeStore();
    installCase(root, 'weekly-insight');
    installCase(root, 'brand-audit');
    store.recordCaseOpened('weekly-insight');
    store.recordCaseOpened('brand-audit');
    store.recordCaseReproduced('brand-audit');

    store.deleteCase('weekly-insight');

    assert.equal(store.readCaseUsage('weekly-insight'), undefined);
    assert.deepEqual(Object.keys(readUsage(usageFile).cases), ['brand-audit']);
    assert.deepEqual(Object.keys(store.readCaseUsage('brand-audit')!).sort(), ['openedAt', 'reproducedAt']);
});

test('a corrupted usage file is tolerated and replaced on the next write', () => {
    const { store, root, usageFile } = makeStore();
    installCase(root, 'weekly-insight');
    fs.writeFileSync(usageFile, 'not json');
    assert.equal(store.readCaseUsage('weekly-insight'), undefined);

    store.recordCaseOpened('weekly-insight');

    assert.match(store.readCaseUsage('weekly-insight')!.openedAt!, ISO_PATTERN);

    // 结构不对的条目与不合法的时间戳字段被忽略，只保留合法字段
    fs.writeFileSync(
        usageFile,
        JSON.stringify({
            schemaVersion: 1,
            cases: {
                broken: 'not an object',
                'brand-audit': { openedAt: 42, reproducedAt: '2026-01-02T03:04:05.000Z', extra: 'x' },
                'weekly-insight': null
            }
        })
    );
    assert.equal(store.readCaseUsage('broken'), undefined);
    assert.equal(store.readCaseUsage('weekly-insight'), undefined);
    assert.deepEqual(store.readCaseUsage('brand-audit'), { reproducedAt: '2026-01-02T03:04:05.000Z' });
});
