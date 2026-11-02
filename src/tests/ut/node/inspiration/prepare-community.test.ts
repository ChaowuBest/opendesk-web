import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { InspirationService } from '../../../../main/applications/inspiration/prepare.js';
import { CommunityInspirationStore } from '../../../../main/applications/inspiration/community.js';

/**
 * 内置案例与社区案例的合并：
 * - 社区已安装案例并入案例列表，预览与准备流程对两种案例一视同仁；
 * - id 冲突时内置优先，社区案例不能顶掉第一方案例；
 * - 下载安装完成后通过 invalidateCatalog 让新案例立刻可见。
 */

const catalogDirectory = path.resolve('resources/main/applications/inspiration');

function communityManifest(id: string, version = 1): object {
    return {
        schemaVersion: 1,
        id,
        version,
        kind: 'recipe',
        title: { 'zh-CN': `社区案例 ${id}`, 'en-US': `Community case ${id}` },
        description: { 'zh-CN': '从社区安装的灵感案例。', 'en-US': 'A case installed from the community.' },
        category: 'productivity',
        author: { name: 'OpenDesk Team', source: 'remote' },
        preview: {
            files: [
                {
                    path: 'assets/report.html',
                    type: 'html',
                    title: { 'zh-CN': '预览', 'en-US': 'Preview' }
                }
            ]
        },
        recipe: {
            prompt: { 'zh-CN': '生成社区周报。', 'en-US': 'Create a community weekly report.' },
            agentRef: null,
            skills: []
        },
        inputs: [],
        outputs: [{ path: 'report.html', type: 'html', preview: 'browser' }]
    };
}

async function writeInstalledCase(root: string, id: string, manifest: object = communityManifest(id)): Promise<void> {
    // 与 fixture 中 store 的 root/community 对齐，cases 目录由 store 扫描
    const directory = path.join(root, 'community', 'cases', id);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
    await fs.mkdir(path.join(directory, 'assets'), { recursive: true });
    await fs.writeFile(path.join(directory, 'assets', 'report.html'), '<html>community report</html>');
}

async function fixture(root: string) {
    const runsDirectory = path.join(root, 'runs');
    const store = new CommunityInspirationStore(path.join(root, 'community'));
    store.init();
    const service = new InspirationService({
        catalogDirectory,
        runsDirectory,
        locale: () => 'zh-CN',
        translate: (_key: string, params: Record<string, string>) => Object.values(params).join('\n'),
        validateSkills: async () => {},
        validateTarget: async () => {},
        createTask: async (_workspace: string, title: string) => `task-${title}`,
        communityStore: store
    });
    return { service, store, runsDirectory };
}

async function makeRoot(): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-merge-'));
    return root;
}

test('installed community cases appear in the merged case list with builtin priority', async () => {
    const root = await makeRoot();
    try {
        await writeInstalledCase(root, 'community-note');
        await writeInstalledCase(root, 'landing-page');
        const { service } = await fixture(root);

        const cases = await service.listCases();
        const landingPages = cases.filter((item) => item.id === 'landing-page');
        // id 冲突时内置优先：社区案例不能顶掉第一方案例
        assert.equal(landingPages.length, 1);
        assert.ok(!landingPages[0].title['zh-CN'].includes('社区'));
        const community = cases.find((item) => item.id === 'community-note');
        assert.ok(community);
        assert.equal(community.version, 1);
        assert.equal(community.author.source, 'remote');
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('community cases support preview and preparation like builtin ones', async () => {
    const root = await makeRoot();
    try {
        await writeInstalledCase(root, 'community-note');
        const { service } = await fixture(root);

        const preview = await service.getPreview('community-note', 'assets/report.html');
        assert.equal(preview.type, 'html');
        assert.match(preview.content, /default-src 'none'/);
        assert.match(preview.content, /community report/);

        const prepared = await service.prepare({
            caseId: 'community-note',
            requestId: randomUUID(),
            action: 'chat'
        });
        assert.equal(prepared.source.caseId, 'community-note');
        assert.equal(prepared.source.version, 1);
        assert.ok(prepared.prompt.includes('生成社区周报。'));
        assert.ok(prepared.filePaths.length === 0);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('invalidateCatalog picks up cases installed after the list was cached', async () => {
    const root = await makeRoot();
    try {
        const { service } = await fixture(root);
        assert.ok(!(await service.listCases()).some((item) => item.id === 'late-install'));

        // 下载安装发生在列表已缓存之后
        await writeInstalledCase(root, 'late-install');
        assert.ok(!(await service.listCases()).some((item) => item.id === 'late-install'));

        service.invalidateCatalog();
        assert.ok((await service.listCases()).some((item) => item.id === 'late-install'));
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
