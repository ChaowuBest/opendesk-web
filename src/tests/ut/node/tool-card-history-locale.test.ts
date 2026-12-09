import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { getLocalePackStore } from '../../../locale/packs.js';
import { SkillRegistry } from '../../../main/aikernel/skill.js';
import { setRuntimeLocale } from '../../../locale/index.js';
import { ToolCall } from '../../../main/aikernel/messages.js';
import { ReadFileTool } from '../../../main/applications/filemgr/tools.js';
import { WebSearchTool } from '../../../main/applications/search/tools/webSearch.js';

afterEach(() => setRuntimeLocale(null));

test('reopening an old task localizes file and search cards while retaining their data', async () => {
    setRuntimeLocale('en-US');
    const file = ToolCall.assign({
        id: 'read',
        tool_name: 'readFile',
        status: 'success',
        args_object: { file_path: '笔记.md' },
        result: '[文件] 笔记.md · 共 168 行\n1 hello',
        rendered: '<div>读取文件 笔记.md · 168 行</div>'
    });
    file.setTool(new ReadFileTool());
    const readHtml = await file.render();
    assert.match(readHtml, /Read File/);
    assert.match(readHtml, /笔记\.md/);
    assert.match(readHtml, /168 lines/);

    const search = ToolCall.assign({
        id: 'search',
        tool_name: 'WebSearch',
        status: 'success',
        args_object: { query: '市场份额' },
        result: '## Bing 搜索结果\n**结果数量**: 9',
        rendered: '<div>搜索 (Bing) 市场份额 · 9 条结果</div>'
    });
    search.setTool(
        new WebSearchTool({
            getEffectiveWebSearchChannel: () => 'brave',
            getChannelApiKey: () => '',
            getBingLang: () => 'en'
        })
    );
    const english = await search.render();
    assert.match(english, /Search \(Bing\)/);
    assert.match(english, /市场份额/);
    assert.match(english, /9 results/);
    setRuntimeLocale('zh-CN');
    assert.match(await search.render(), /9 条结果/);
});

test('a saved Japanese skill card and its summary both reopen in Turkish', async () => {
    const store = getLocalePackStore();
    const tags = ['ja-JP', 'tr-TR'];
    store.replacePluginPacks(
        'test',
        tags.map((tag) => {
            const sourceFile = `resources/plugins/language-packs/locales/${tag}.json`;
            return { tag, priority: 1, sourceFile, entries: JSON.parse(readFileSync(sourceFile, 'utf8')) };
        })
    );
    try {
        const tool = SkillRegistry.getInstance().getToolset().getTool('CallSkillTool')!;
        const call = new ToolCall(0, 'skill', 'CallSkillTool', '{}');
        call.args_object = { bundleName: 'browser', skillName: 'use-browser', toolName: 'navigate' };
        call.status = 'success';
        call.setTool(tool);
        setRuntimeLocale('ja-JP');
        await call.freezeRenderResult();
        assert.match(call.rendered!, /スキルを呼び出す/);
        setRuntimeLocale('tr-TR');
        const restored = ToolCall.assign(JSON.parse(JSON.stringify(call)));
        restored.setTool(tool);
        assert.match(await restored.render(), /Beceri çağır/);
        assert.equal(restored.getResolvedToolDisplayName(), 'Beceri çağır');
        assert.match(restored.rendered!, /navigate/);
    } finally {
        store.removePluginPacks('test');
    }
});
