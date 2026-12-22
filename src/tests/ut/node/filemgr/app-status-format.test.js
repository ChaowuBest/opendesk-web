import assert from 'node:assert/strict';
import { FileMgrApplication } from '../../../../main/applications/filemgr/app.js';
import { ApplicationRegistry } from '../../../../main/applications/registry.js';
import { Setting } from '../../../../main/utils/setting.js';
import { setRuntimeLocale, t } from '../../../../locale/index.js';

const originalCallWorker = ApplicationRegistry.callWorker;
const now = Date.now();
setRuntimeLocale('zh-CN');

const settingDataWithFilemgrEntry = {
    locale: 'zh-CN',
    default_embedding_model: 'test-embed',
    default_reranker_model: '',
    default_model: '',
    default_intent_parsing_model: '',
    default_vision_model: '',
    providers: [
        {
            name: 'test',
            base_url: 'https://example.test/v1',
            api_key: 'test',
            no_proxy: true
        }
    ],
    models: [
        {
            alias: 'test-embed',
            provider_name: 'test',
            model_name: 'test-embedding',
            model_type: 'embedding'
        }
    ],
    applications: {
        filemgr: {
            entries: [
                {
                    root: '/tmp/filemgr-status-test',
                    include_patterns: ['**/*'],
                    exclude_patterns: []
                }
            ]
        }
    }
};

function makeStatusData(overrides = {}) {
    return {
        status: 'running',
        mode: 'full',
        alerts: [],
        sources: [
            {
                root: '/tmp/filemgr-status-test',
                entry: {
                    root: '/tmp/filemgr-status-test',
                    include_patterns: ['**/*'],
                    exclude_patterns: []
                },
                state: 'completed',
                last_scan_at: now - 5 * 60 * 1000,
                total_files: 12,
                embedded_count: 12,
                pending_count: 0,
                is_workspace: false
            }
        ],
        totals: {
            total_files: 12,
            embedded_count: 12,
            pending_count: 0,
            last_embedding_task_at: now - 5 * 60 * 1000
        },
        storage_stats: {
            db_size: 12,
            vecdb_size: 12,
            chunk_size: 24
        },
        scanners: [
            {
                root: '/tmp/filemgr-status-test',
                lastFullScan: 0,
                totalFiles: 0,
                isRunning: false
            }
        ],
        storage: {
            mode: 'full',
            total_files: 0,
            embedded_count: 0,
            pending_count: 0,
            db_size: 0,
            vecdb_size: 0,
            chunk_size: 0
        },
        isDeferred: false,
        deferredReason: null,
        probe_error: null,
        last_rebuild_event: null,
        unavailable_roots: {},
        readonly: false,
        ...overrides
    };
}

async function testTUIReadonlyModesAreHiddenFromDashboard() {
    Setting.updateInstanceData(settingDataWithFilemgrEntry);
    Setting.getInstance().data.applications.filemgr = settingDataWithFilemgrEntry.applications.filemgr;

    const app = new FileMgrApplication();
    const statusData = makeStatusData({
        status: 'readonly',
        readonly: true,
        storage: {
            mode: 'base-only',
            total_files: 12,
            embedded_count: 0,
            pending_count: 0,
            db_size: 12,
            vecdb_size: 0,
            chunk_size: 0
        }
    });
    app.registry = {
        callWorker: async () => ({
            data: statusData
        })
    };

    assert.equal(await app.getTUIStatusBlock(), null);

    statusData.storage = {
        mode: 'full',
        total_files: 12,
        embedded_count: 12,
        pending_count: 0,
        db_size: 12,
        vecdb_size: 12,
        chunk_size: 24
    };

    assert.equal(await app.getTUIStatusBlock(), null);
}

async function testTUINonReadonlyBaseOnlyStillWarns() {
    Setting.updateInstanceData(settingDataWithFilemgrEntry);
    Setting.getInstance().data.applications.filemgr = settingDataWithFilemgrEntry.applications.filemgr;

    const app = new FileMgrApplication();
    app.registry = {
        callWorker: async () => ({
            data: makeStatusData({
                mode: 'base-only',
                alerts: [{ code: 'embed_model_missing' }],
                storage: {
                    mode: 'base-only',
                    total_files: 12,
                    embedded_count: 0,
                    pending_count: 0,
                    db_size: 12,
                    vecdb_size: 0,
                    chunk_size: 0
                }
            })
        })
    };

    const text = await app.getTUIStatusBlock();
    assert.equal(text, '⚠ 向量嵌入暂时不可用，将在下次扫描时自动重试');
}

async function testStatusChangedBridgePublishesAndNotifiesTUI() {
    const app = new FileMgrApplication();
    const payload = {
        reason: 'test',
        snapshot: {
            status: 'running'
        }
    };
    const sentEvents = [];
    let tuiNotices = 0;

    app.sendEventToSubscribers = (eventName, eventPayload) => {
        sentEvents.push({ eventName, payload: eventPayload });
    };
    app.noticeTUIStatusUpdate = () => {
        tuiNotices += 1;
    };

    app.publishStatusChanged(payload);

    assert.deepEqual(sentEvents, [
        {
            eventName: 'onStatusChanged',
            payload
        }
    ]);
    assert.equal(tuiNotices, 1);

    const events = await app.getSupportedEvents();
    assert.ok(events.some((event) => event.eventName === 'onStatusChanged'));
}

async function runSlashStatus(data) {
    ApplicationRegistry.callWorker = async () => ({
        status: 'ok',
        data: {
            status: 'ok',
            data
        }
    });

    let page = null;
    const tui = {
        showTextPage: (title, text) => {
            page = { title, text };
        }
    };
    const app = new FileMgrApplication();
    const command = app.getCliSlashCommands(tui).find((cmd) => cmd.name === 'fs-status');
    await command.execute();
    return page;
}

async function testSlashReadonlyDeferredDoesNotShowNoScanDirs() {
    const page = await runSlashStatus(
        makeStatusData({
            status: 'readonly',
            mode: null,
            sources: [],
            totals: null,
            storage_stats: null,
            readonly: true,
            scanners: [],
            isDeferred: true,
            deferredReason: 'missing_base_index',
            storage: null
        })
    );

    assert.equal(page.title, '文件扫描状态');
    assert.ok(page.text.includes('状态: ● 查询模式'));
    assert.ok(page.text.includes('暂无可查询索引'));
    assert.ok(page.text.includes('⚠️ 查询模式：暂无可查询索引。请等待主窗口完成首次扫描后重新打开此窗口。'));
    assert.ok(!page.text.includes('暂无扫描目录'));
}

async function testSlashReadonlyFullModeCopyIsClear() {
    const page = await runSlashStatus(
        makeStatusData({
            status: 'readonly',
            mode: 'full',
            readonly: true,
            sources: [],
            storage: {
                mode: 'full',
                total_files: 420,
                embedded_count: 71,
                pending_count: 349,
                db_size: 420,
                vecdb_size: 71,
                chunk_size: 3192
            }
        })
    );

    assert.ok(page.text.includes('状态: ● 查询模式 · 完整索引'));
    assert.ok(page.text.includes('⚠️ 查询模式：正在使用已有完整索引；本窗口不会扫描或更新文件。'));
}

async function testSlashShowsUnavailableRootsAndVisibleRebuildEvent() {
    const now = Date.now();
    const page = await runSlashStatus(
        makeStatusData({
            sources: [
                {
                    root: '/tmp/filemgr-status-test',
                    entry: {
                        root: '/tmp/filemgr-status-test',
                        include_patterns: ['**/*'],
                        exclude_patterns: []
                    },
                    state: 'unavailable',
                    last_scan_at: now - 2 * 24 * 60 * 60 * 1000,
                    total_files: 1234,
                    embedded_count: 0,
                    pending_count: 0,
                    is_workspace: false
                }
            ],
            unavailable_roots: {
                '/tmp/filemgr-status-test': {
                    reason: 'enoent',
                    last_count: 1234,
                    ts: now
                }
            },
            last_rebuild_event: {
                type: 'full',
                reason: 'open_full_failed',
                status: 'failed',
                message: 'damaged',
                ts: now - 5 * 60 * 1000
            }
        })
    );

    assert.ok(page.text.includes('路径不可访问 · 上次 1,234 文件'));
    assert.ok(page.text.includes('最近索引重建: 文件索引（索引文件损坏）失败'));
    assert.ok(page.text.includes('：damaged'));
    assert.ok(page.text.includes('⚠️ 部分扫描路径暂时不可访问，索引已保留。'));
}

async function testSlashShowsLocalizedPausedSource() {
    const page = await runSlashStatus(
        makeStatusData({
            sources: [
                {
                    root: '/tmp/filemgr-status-test',
                    paused: true,
                    state: 'paused',
                    last_scan_at: now - 5 * 60 * 1000,
                    total_files: 12,
                    embedded_count: 12,
                    pending_count: 0,
                    is_workspace: false
                }
            ]
        })
    );

    assert.ok(page.text.includes('已暂停 · 12 个文件'));
    assert.doesNotMatch(page.text, /\bpaused\b/);
}

async function testSlashStatusLabels() {
    const cases = [
        ['idle', '● 未配置'],
        ['initializing', '● 正在启动'],
        ['running', '● 运行中 · 完整索引'],
        ['readonly', '● 查询模式 · 完整索引'],
        ['error', '● 异常']
    ];

    for (const [status, label] of cases) {
        const page = await runSlashStatus(
            makeStatusData({
                status,
                mode: status === 'running' || status === 'readonly' ? 'full' : null,
                sources: status === 'running' || status === 'readonly' ? undefined : [],
                totals: status === 'running' || status === 'readonly' ? undefined : null,
                storage_stats: status === 'running' || status === 'readonly' ? undefined : null
            })
        );
        assert.ok(page.text.includes(`状态: ${label}`), `missing status label ${label}`);
    }
}

async function testSlashAlertMessages() {
    const cases = [
        [{ code: 'no_roots' }, '告警: 未配置扫描目录'],
        [{ code: 'embed_model_missing' }, '告警: 向量嵌入模型未配置'],
        [{ code: 'embedding_pending' }, '告警: 向量嵌入索引暂未就绪，将在扫描时自动同步'],
        [{ code: 'dim_unsupported' }, '告警: 当前嵌入模型不支持 1024 维度，请更换嵌入模型'],
        [
            { code: 'embedding_unavailable', data: { message: '401 Unauthorized' } },
            '告警: 嵌入模型不可用，请检查配置或稍后重试'
        ],
        [{ code: 'worker_init_failed', data: { reason: 'boom' } }, '告警: FileMgr 启动失败：boom']
    ];

    for (const [alert, expected] of cases) {
        const page = await runSlashStatus(
            makeStatusData({
                status: alert.code === 'worker_init_failed' ? 'error' : 'running',
                alerts: [alert],
                mode: alert.code === 'worker_init_failed' ? null : 'base-only'
            })
        );
        assert.ok(page.text.includes(expected), `missing alert text ${expected}`);
    }
}

async function testSearchIndexedFilesForwardsOptionsAndUnwraps() {
    const app = new FileMgrApplication();
    const calls = [];
    app.registry = {
        callWorker: async (...args) => {
            calls.push(args);
            return { data: { query: 'plan', results: [], totalHits: 0 } };
        }
    };
    const options = {
        topK: 5,
        scope: { type: 'paths', paths: ['/workspace/a', '/workspace/b'] }
    };
    assert.deepEqual(await app.searchIndexedFiles('plan', options), { query: 'plan', results: [], totalHits: 0 });
    assert.deepEqual(calls, [['filemgr', 'searchIndexedFiles', 'plan', options]]);

    app.registry.callWorker = async () => ({ status: 'error', message: 'worker failed' });
    await assert.rejects(() => app.searchIndexedFiles('plan', options), /worker failed/);
    app.registry.callWorker = async () => ({ status: 'error' });
    await assert.rejects(
        () => app.searchIndexedFiles('plan', options),
        (error) => error.message === t('filemgr.search.failed')
    );
}

await testTUIReadonlyModesAreHiddenFromDashboard();
await testTUINonReadonlyBaseOnlyStillWarns();
await testStatusChangedBridgePublishesAndNotifiesTUI();
await testSlashReadonlyDeferredDoesNotShowNoScanDirs();
await testSlashReadonlyFullModeCopyIsClear();
await testSlashShowsUnavailableRootsAndVisibleRebuildEvent();
await testSlashShowsLocalizedPausedSource();
await testSlashStatusLabels();
await testSlashAlertMessages();
await testSearchIndexedFilesForwardsOptionsAndUnwraps();
for (const mode of ['base-only', 'full'])
    for (const total of [0, 3]) {
        const page = await runSlashStatus(
            makeStatusData({
                mode,
                sources: [
                    { root: '/metadata-pending', state: 'completed', total_files: total, metadata_write_pending: true }
                ]
            })
        );
        assert.ok(page.text.includes('此前部分文件的扫描结果保存失败，等待后续扫描确认恢复。'));
        assert.equal(page.text.includes('已完成 ·'), false);
    }
for (const paused of [false, true]) {
    const page = await runSlashStatus(
        makeStatusData({
            sources: [
                {
                    root: '/metadata-pending',
                    state: 'unavailable',
                    paused,
                    total_files: 3,
                    metadata_write_pending: true
                }
            ]
        })
    );
    assert.ok(page.text.includes(paused ? '已暂停' : '路径不可访问'));
    assert.equal(page.text.includes('此前部分文件的扫描结果保存失败'), false);
}
ApplicationRegistry.callWorker = originalCallWorker;
setRuntimeLocale('en-US');
const metadataEnglish = await runSlashStatus(
    makeStatusData({ sources: [{ root: '/metadata-pending', state: 'completed', metadata_write_pending: true }] })
);
assert.ok(
    metadataEnglish.text.includes(
        'Some file scan results previously failed to save; awaiting a later scan to confirm recovery.'
    )
);
setRuntimeLocale('zh-CN');
ApplicationRegistry.callWorker = originalCallWorker;
for (const [locale, label] of [
    ['zh-CN', '全文索引'],
    ['en-US', 'Full-text index']
]) {
    setRuntimeLocale(locale);
    for (const mode of ['full', 'base-only']) {
        const data = makeStatusData({ mode, full_text: { available: true, done: 2, pending: 7, failed: 1 } });
        Object.assign(data.sources[0], {
            state: 'scanning',
            full_text: { total: 12, done: 2, excluded: 1, pending: 8, failed: 1 }
        });
        let page = await runSlashStatus(data);
        assert.ok(page.text.includes(`${label} · 3 / 12`));
        assert.ok(
            page.text.includes(
                locale === 'zh-CN'
                    ? '全文索引: 已完成 3 / 12 · 待建 7 · 失败 1'
                    : 'Full-text index: 3 / 12 done · 7 pending · 1 failed'
            )
        );
        data.full_text = { available: false, reason: 'resetting', done: 0, pending: 11, failed: 0 };
        page = await runSlashStatus(data);
        assert.ok(
            page.text.includes(
                locale === 'zh-CN' ? '全文索引: 重建中 · 已完成 1 / 12' : 'Full-text index: rebuilding · 1 / 12 done'
            )
        );
        for (const reason of ['open_failed', 'unsupported', 'tokenizer_unavailable']) {
            data.full_text.reason = reason;
            page = await runSlashStatus(data);
            assert.ok(!page.text.includes(label));
        }
        data.full_text = { available: true, done: 11, pending: 0, failed: 1 };
        Object.assign(data.sources[0], {
            embedded_count: 4,
            pending_count: 8,
            full_text: { total: 12, done: 10, excluded: 1, pending: 0, failed: 1 }
        });
        page = await runSlashStatus(data);
        assert.ok(page.text.includes('扫描中 · 4 / 12'));
        data.sources.push({ root: '/offline', state: 'unavailable', total_files: 25 });
        data.totals.total_files += 25;
        data.full_text = { available: true, done: 10, pending: 0, failed: 1 };
        page = await runSlashStatus(data);
        assert.ok(
            page.text.includes(
                locale === 'zh-CN'
                    ? '全文索引: 已完成 11 / 12 · 待建 0 · 失败 1'
                    : 'Full-text index: 11 / 12 done · 0 pending · 1 failed'
            ),
            'unavailable roots do not enlarge the full-text denominator'
        );
    }
}
for (const [locale, fragments] of [
    [
        'zh-CN',
        ['已有结果仍可搜索', '搜索速度暂时无法优化', '正在完成索引维护', '扫描目录暂时无法读取', '当前可用 1.25 GB']
    ],
    [
        'en-US',
        [
            'existing results are still searchable',
            'keep search fast',
            'Finishing index maintenance',
            'A scan directory is unavailable',
            '1.25 GB available'
        ]
    ]
]) {
    setRuntimeLocale(locale);
    const alerts = [
        'write_disk_full',
        'maintenance_disk_full',
        'finishing_maintenance',
        'upgrade_rebuild_source',
        'upgrade_space'
    ];
    for (const [i, code] of alerts.entries()) {
        const data = { gb: 0.75, required: 2, available: 1.25 };
        const page = await runSlashStatus(makeStatusData({ mode: 'full', alerts: [{ code, data }] }));
        assert.ok(page.text.includes(fragments[i]), page.text);
        if (code.endsWith('disk_full') || code === 'upgrade_space') assert.ok(page.text.includes('0.75 GB'));
    }
}
ApplicationRegistry.callWorker = originalCallWorker;
setRuntimeLocale('zh-CN');
console.log('✅ app-status-format tests passed');
