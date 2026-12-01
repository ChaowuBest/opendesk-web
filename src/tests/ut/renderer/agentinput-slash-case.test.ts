import { beforeAll, expect, jest, test } from '@jest/globals';

/** 大写斜杠前缀（/R）的补全回归：触发识别、技能过滤、选中回填都应忽略大小写 */

let AgentInputClass: any;

beforeAll(async () => {
    (globalThis as any).HTMLElement = class {};
    const registry = new Map<string, any>();
    (globalThis as any).customElements = {
        define: (name: string, ctor: any) => registry.set(name, ctor),
        get: (name: string) => registry.get(name)
    };

    await jest.unstable_mockModule('../../../renderer/components/slash-command.ts', () => ({
        getSlashCommands: jest.fn(() => []),
        filterSlashCommands: jest.fn(() => []),
        executeSlashCommand: jest.fn(),
        refreshPluginSlashCommands: jest.fn(async () => {})
    }));

    await import('../../../renderer/components/agentinput.js');
    AgentInputClass = registry.get('agent-input');
});

function makeTextarea(value: string) {
    return {
        value,
        selectionStart: value.length,
        setSelectionRange: () => {},
        focus: () => {},
        dispatchEvent: () => true
    } as any;
}

/** 绕过 DOM 构造，在被测方法可见的原型实例上验证识别/过滤/回填逻辑 */
function createInput(textarea: any) {
    const input = Object.create(AgentInputClass.prototype);
    input.querySelector = () => textarea;
    input.getCaretCoordinates = () => ({ top: 0, left: 0 });
    input.showAutocompletePanel = () => {};
    input.closeAutocompletePanel = () => {};
    input.availableSkills = [{ name: 'review', description: '代码审查', bundleName: 'skillmgr' }];
    return input;
}

test('行首与行内的大写前缀均能触发技能候选', () => {
    for (const text of ['/R', '请使用 /R']) {
        const textarea = makeTextarea(text);
        const input = createInput(textarea);
        input.handleAutocompleteInput(textarea);
        expect(input.autocompleteMode).toBe('slash');
        // 前缀 r 应只保留名称含 r 的技能
        expect(input.autocompleteItems.map((it: any) => it.value)).toEqual(['review']);
    }
});

test('大写前缀选中技能后回填完整名称与空格', () => {
    const textarea = makeTextarea('/R');
    const input = createInput(textarea);
    input.autocompleteMode = 'slash';
    input.autocompleteItems = [{ value: 'review', isCommand: false }];
    input.applyAutocomplete(0);
    expect(textarea.value).toBe('/review ');
});
