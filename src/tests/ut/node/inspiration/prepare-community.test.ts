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

const catalogDirectory = path.resolve('src/tests/ut/inspiration/fixtures');

function communityManifest(id: string, version = 1): object {
    return {
        schemaVersion: 1,
        id,
        version,
        title: { 'zh-CN': `社区案例 ${id}`, 'en-US': `Community case ${id}` },
        description: { 'zh-CN': '从社区安装的灵感案例。', 'en-US': 'A case installed from the community.' },
        category: 'productivity',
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
            prompt: { 'zh-CN': '生成社区周报。', 'en-US': 'Create a community weekly report.' },
            agentRef: null,
            skills: []
        },
        inputs: [],
        outputs: [{ path: 'report.html', type: 'html' }]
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

async function fixture(root: string, options: { onCaseReproduced?: (caseId: string) => void } = {}) {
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
        communityStore: store,
        onCaseReproduced: options.onCaseReproduced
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
        assert.ok(!JSON.stringify(landingPages[0].title).includes('社区'));
        const community = cases.find((item) => item.id === 'community-note');
        assert.ok(community);
        assert.equal(community.version, 1);
        assert.deepEqual(community.author, { name: 'OpenDesk Team' });
        // 没有渠道记录的已安装案例按官方来源展示
        assert.equal(community.installedChannelId, 'official');
        // 内置案例不带安装来源
        assert.equal(landingPages[0].installedChannelId, undefined);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('community cases support preview and preparation like builtin ones', async () => {
    const root = await makeRoot();
    try {
        await writeInstalledCase(root, 'community-note');
        const { service } = await fixture(root);

        // 社区案例的 HTML 示例文件与内置案例一样走运行态预览协议
        assert.deepEqual(await service.getPreview('community-note', 'assets/report.html'), {
            type: 'html-live',
            url: 'inspiration-preview://community-note/assets/report.html'
        });
        // 协议按案例目录加载资源：外部打开返回的是社区案例目录里的真实文件
        const external = await service.openPreviewExternal('community-note', 'assets/report.html');
        assert.equal(path.basename(external), 'report.html');
        assert.match(await fs.readFile(external, 'utf8'), /community report/);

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

test('web and command preview entries resolve to the installed community case directory', async () => {
    const root = await makeRoot();
    try {
        await writeInstalledCase(root, 'live-preview', {
            ...communityManifest('live-preview'),
            previewEntries: [
                {
                    type: 'file',
                    path: 'assets/report.html',
                    title: { 'zh-CN': '报告', 'en-US': 'Report' },
                    description: { 'zh-CN': '案例生成的示例报告', 'en-US': 'Sample report generated by the case' }
                },
                {
                    type: 'web',
                    interpreter: 'node',
                    args: 'server.cjs ${PORT}',
                    previewUrl: 'http://${HOST}:${PORT}/',
                    title: { 'zh-CN': '实时预览', 'en-US': 'Live preview' },
                    description: { 'zh-CN': '案例自带的本地实时站点', 'en-US': 'Live site served from the case' }
                },
                {
                    type: 'command',
                    interpreter: 'python',
                    args: 'tools/open.py',
                    title: { 'zh-CN': '打开', 'en-US': 'Open' },
                    description: { 'zh-CN': '打开生成的报告', 'en-US': 'Opens the generated report' }
                }
            ]
        });
        const { service } = await fixture(root);

        const web = await service.resolvePreviewTarget('live-preview', 1);
        assert.equal(web.directory, path.join(root, 'community', 'cases', 'live-preview'));
        assert.equal(web.entry.type, 'web');
        assert.equal(web.entry.previewUrl, 'http://${HOST}:${PORT}/');
        const command = await service.resolvePreviewTarget('live-preview', 2);
        assert.equal(command.entry.type, 'command');
        // file 条目由详情页直接展示，不交给预览管理器启动；越界下标与未知案例同样拒绝
        await assert.rejects(service.resolvePreviewTarget('live-preview', 0), { code: 'invalidAsset' });
        await assert.rejects(service.resolvePreviewTarget('live-preview', 3), { code: 'invalidAsset' });
        await assert.rejects(service.resolvePreviewTarget('missing-case', 0), { code: 'caseNotFound' });
        // 运行态预览协议需要的 id → 案例目录映射同时覆盖内置与社区案例
        const directories = await service.listCaseDirectories();
        assert.deepEqual(
            directories.filter((item) => item.id === 'live-preview'),
            [{ id: 'live-preview', directory: web.directory }]
        );
        assert.ok(directories.some((item) => item.id === 'landing-page'));
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('onCaseReproduced fires only after a community case has been prepared successfully', async () => {
    const root = await makeRoot();
    try {
        await writeInstalledCase(root, 'community-note');
        await writeInstalledCase(root, 'needs-input', {
            ...communityManifest('needs-input'),
            inputs: [
                {
                    id: 'notes',
                    type: 'text',
                    label: { 'zh-CN': '会议纪要', 'en-US': 'Meeting notes' },
                    required: true,
                    samplePath: 'assets/report.html'
                }
            ]
        });
        const reproduced: string[] = [];
        const { service } = await fixture(root, { onCaseReproduced: (caseId) => reproduced.push(caseId) });

        await assert.rejects(service.prepare({ caseId: 'needs-input', requestId: randomUUID(), action: 'chat' }), {
            code: 'missingInput'
        });
        assert.deepEqual(reproduced, []);
        await service.prepare({ caseId: 'community-note', requestId: randomUUID(), action: 'chat' });
        assert.deepEqual(reproduced, ['community-note']);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
