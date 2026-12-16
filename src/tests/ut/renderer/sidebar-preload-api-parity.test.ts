import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

/**
 * 侧栏与 preload 的接口一致性守护。
 *
 * 渲染进程拿到的 window.taskManagerAPI 由 preload.js 手写登记，不是从
 * create-renderer-bridge.ts 自动派生——那份 bridge 只用于无 preload 的宿主模式。
 * 于是新增一个 taskManager 通道时必须在两处各写一遍，漏了 preload 那处，
 * 方法在渲染进程里就是 undefined，调用点只能靠 try/catch 报一句「无法保存」。
 *
 * 这里用源码扫描兜住这个漏法：侧栏调用到的每个 window.taskManagerAPI.xxx
 * 都必须能在 preload 里找到同名登记。
 */
const sidebarSource = readFileSync(new URL('../../../renderer/components/sidebar.js', import.meta.url), 'utf8');
const preloadSource = readFileSync(new URL('../../../renderer/preload.js', import.meta.url), 'utf8');

/** 从 preload 的 taskManagerAPI 对象字面量里取出方法名。 */
function preloadTaskManagerMethods(): Set<string> {
    const start = preloadSource.indexOf('taskManagerAPI');
    expect(start).toBeGreaterThan(-1);
    const end = preloadSource.indexOf('\n    };', start);
    expect(end).toBeGreaterThan(start);
    const block = preloadSource.slice(start, end);
    const methods = new Set<string>();
    for (const match of block.matchAll(/^\s{8}(\w+):\s*(?:async\s*)?\(?/gm)) {
        methods.add(match[1]);
    }
    return methods;
}

/**
 * 侧栏里通过 window.taskManagerAPI 调用的方法名。
 *
 * 只认完整写法。侧栏里另有 `const api = window.globalControlAPI` 这类局部别名，
 * 按 `api.xxx` 泛匹配会把 globalControlAPI 的方法也拉进来，断言就失真了。
 */
function sidebarTaskManagerCalls(): Set<string> {
    const calls = new Set<string>();
    for (const match of sidebarSource.matchAll(/window\.taskManagerAPI\.(\w+)/g)) calls.add(match[1]);
    // `const api = window.taskManagerAPI` 之后用 api.xxx 的写法
    for (const match of sidebarSource.matchAll(/const api = window\.taskManagerAPI;([\s\S]{0,4000}?)\n\s{4}\}/g)) {
        for (const inner of match[1].matchAll(/\bapi\.(\w+)\s*[?(]/g)) calls.add(inner[1]);
    }
    return calls;
}

describe('sidebar 调用的 taskManagerAPI 都已在 preload 登记', () => {
    test('没有缺失的方法', () => {
        const defined = preloadTaskManagerMethods();
        const missing = [...sidebarTaskManagerCalls()].filter((name) => !defined.has(name)).sort();

        expect(missing).toEqual([]);
    });

    test('归档相关方法确实被侧栏调用，守护不是空转', () => {
        // 反向校验：这两个方法必须在 preload 里登记，否则上面的用例会因集合为空而假通过
        const defined = preloadTaskManagerMethods();
        expect(defined.has('toggleArchiveTask')).toBe(true);
        expect(defined.has('toggleFavoriteTask')).toBe(true);
        expect(sidebarTaskManagerCalls().has('toggleArchiveTask')).toBe(true);
    });

    test('归档展开状态只在当前视图有效，preload 不透传', () => {
        expect(preloadSource).not.toContain('collapsed_archived');
    });
});
