import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { CommunityInspirationStore } from '../../../../main/applications/inspiration/community.js';
import type { LoadedInspirationCase } from '../../../../main/applications/inspiration/catalog.js';

/**
 * 已安装社区案例的扫描：cases/{caseId}/manifest.json → LoadedInspirationCase。
 *
 * 磁盘内容可能被用户或异常中断弄坏，单个案例的 manifest 坏掉只跳过它，
 * 不能让整个社区案例列表都打不开。
 */

function caseManifest(id: string, version = 1): object {
    return {
        schemaVersion: 1,
        id,
        version,
        title: { 'zh-CN': `案例 ${id}`, 'en-US': `Case ${id}` },
        description: { 'zh-CN': '社区灵感案例。', 'en-US': 'A community case.' },
        category: 'analysis',
        author: { name: 'OpenDesk Team' },
        previewEntries: [
            {
                type: 'file',
                path: 'assets/report.html',
                title: { 'zh-CN': '预览', 'en-US': 'Preview' },
                description: { 'zh-CN': '示例报告预览', 'en-US': 'Sample report preview' }
            }
        ],
        recipe: {
            prompt: { 'zh-CN': '生成周报。', 'en-US': 'Create a weekly report.' },
            agentRef: null,
            skills: []
        },
        inputs: [],
        outputs: [{ path: 'report.html', type: 'html' }]
    };
}

/** 直接往 cases/ 下写一个已安装案例（扫描不关心目录是怎么来的） */
function writeInstalledCase(root: string, id: string, manifest: object = caseManifest(id)): string {
    const directory = path.join(root, 'cases', id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
    return directory;
}

function makeStore(): { store: CommunityInspirationStore; root: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-inspiration-community-scan-'));
    const store = new CommunityInspirationStore(root);
    store.init();
    return { store, root };
}

const roots: string[] = [];

beforeEach(() => {
    roots.length = 0;
});

afterEach(() => {
    for (const root of roots) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

// ── 已安装案例扫描 ───────────────────────────────────────────────────────

test('lists installed cases with their manifests and directories', async () => {
    const { store, root } = makeStore();
    roots.push(root);
    const dirB = writeInstalledCase(root, 'brand-audit');
    const dirA = writeInstalledCase(root, 'weekly-insight');

    const cases: LoadedInspirationCase[] = store.listInstalledCases();

    // 按 id 排序，保证列表顺序稳定
    assert.deepEqual(
        cases.map((item) => item.manifest.id),
        ['brand-audit', 'weekly-insight']
    );
    assert.equal(cases[0]?.directory, dirB);
    assert.equal(cases[0]?.manifest.version, 1);
    assert.equal(cases[1]?.directory, dirA);
    assert.deepEqual(cases[1]?.manifest.title, { 'zh-CN': '案例 weekly-insight', 'en-US': 'Case weekly-insight' });
});

test('skips cases whose manifest is unusable and keeps the rest', async () => {
    const { store, root } = makeStore();
    roots.push(root);
    writeInstalledCase(root, 'weekly-insight');
    // manifest 坏 JSON
    const brokenDir = path.join(root, 'cases', 'broken-json');
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, 'manifest.json'), 'not json');
    // 没有 manifest
    fs.mkdirSync(path.join(root, 'cases', 'no-manifest'), { recursive: true });
    // manifest 不符合 schema
    writeInstalledCase(root, 'bad-schema', { id: 'bad-schema' });
    // 改版前安装的旧格式清单（kind / preview / author.source）同样按不可用跳过
    writeInstalledCase(root, 'legacy-format', {
        ...caseManifest('legacy-format'),
        kind: 'recipe',
        author: { name: 'OpenDesk Team', source: 'remote' }
    });
    // 杂散文件不算案例
    fs.writeFileSync(path.join(root, 'cases', 'stray.txt'), 'not a case');

    const cases = store.listInstalledCases();

    assert.deepEqual(
        cases.map((item) => item.manifest.id),
        ['weekly-insight']
    );
});

test('returns an empty list when nothing is installed', async () => {
    const { store, root } = makeStore();
    roots.push(root);

    // init() 后 cases 目录还不存在
    assert.deepEqual(store.listInstalledCases(), []);
});

// ── 安装来源渠道归属 ─────────────────────────────────────────────────────

test('attaches the recorded installation channel to scanned cases', async () => {
    const { store, root } = makeStore();
    roots.push(root);
    const directory = writeInstalledCase(root, 'weekly-insight');
    // 记录安装来源：下载安装时由 store 写入，扫描时读出供渠道页签过滤
    fs.writeFileSync(path.join(directory, 'channel.json'), JSON.stringify({ channelId: 'channel-1' }));
    writeInstalledCase(root, 'brand-audit');

    const cases = store.listInstalledCases();

    const weekly = cases.find((item) => item.manifest.id === 'weekly-insight');
    assert.equal(weekly?.channelId, 'channel-1');
});

test('falls back to the official channel for cases without a channel record', async () => {
    const { store, root } = makeStore();
    roots.push(root);
    // 渠道归属功能上线前安装的历史案例没有 channel.json：按官方来源展示
    writeInstalledCase(root, 'weekly-insight');
    const directory = writeInstalledCase(root, 'brand-audit');
    // 写坏了也一样兜底，不能让整个列表打不开
    fs.writeFileSync(path.join(directory, 'channel.json'), 'not json');

    const cases = store.listInstalledCases();

    assert.deepEqual(
        cases.map((item) => item.channelId),
        ['official', 'official']
    );
});
