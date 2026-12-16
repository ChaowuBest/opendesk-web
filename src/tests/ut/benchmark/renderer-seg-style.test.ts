import fs from 'fs';
import { describe, expect, test } from '@jest/globals';
import { MANAGEMENT_HEADER_CSS } from '../../../renderer/styles/management-header.js';

const renderers = [
    'benchmark/renderer/entry.ts',
    'skillmgr/renderer/entry.js',
    'pluginmgr/renderer/entry.ts',
    'mcpmgr/renderer/entry.ts'
];

function read(relativePath: string): string {
    return fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

function normalize(css: string): string {
    return css
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\s+/g, '')
        .replace(/'/g, '"');
}

function declarations(css: string, selector: string): Record<string, string> {
    const source = normalize(css);
    const start = source.indexOf(`${selector}{`);
    if (start < 0) {
        return {};
    }
    const bodyStart = start + selector.length + 1;
    const end = source.indexOf('}', bodyStart);
    const body = source.slice(bodyStart, end);
    const result: Record<string, string> = {};
    for (const entry of body.split(';')) {
        const split = entry.indexOf(':');
        if (split > 0) {
            result[entry.slice(0, split)] = entry.slice(split + 1);
        }
    }
    return result;
}

const DARK_TRACK = ':host([data-theme="dark"]).seg-control';
const DARK_ITEM = ':host([data-theme="dark"]).seg-item';
const DARK_ACTIVE = ':host([data-theme="dark"]).seg-item.active';

describe('管理应用共享页头样式', () => {
    test.each(renderers)('%s 将共享样式注入页头', (renderer) => {
        expect(read(`../../../main/applications/${renderer}`)).toContain('${MANAGEMENT_HEADER_CSS}');
    });

    test('标题行高不继承宿主，标题与 Tab 保持插件中心的固定间距', () => {
        const title = declarations(MANAGEMENT_HEADER_CSS, '.header-title');
        expect(title['line-height']).toBe('25px');
        expect(title['margin-bottom']).toBe('14px');
    });

    test('深色主题只有选中项使用不同于轨道的实色底，且选中文字更亮', () => {
        const track = declarations(MANAGEMENT_HEADER_CSS, DARK_TRACK);
        const inactive = declarations(MANAGEMENT_HEADER_CSS, DARK_ITEM);
        const active = declarations(MANAGEMENT_HEADER_CSS, DARK_ACTIVE);

        expect(track.background).toBe('#333');
        expect(inactive.background).toBe('transparent');
        expect(inactive.color).toMatch(/^rgba\(255,255,255,\.[1-9]\d*\)$/);
        expect(active.background).toBe('#252526');
        expect(active.color).toBe('#fff');
    });
});
