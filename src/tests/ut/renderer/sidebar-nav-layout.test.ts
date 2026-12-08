import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import { declaration, ruleBodiesIncluding, ruleBody } from './cssRules.js';

const CSS_URL = new URL('../../../renderer/styles/custom.css', import.meta.url);
const css = fs.readFileSync(CSS_URL, 'utf8');

describe('侧边栏顶部菜单', () => {
    it('竖排导航按钮，窄侧栏按单行省略长文案', () => {
        const row = ruleBody(css, '.sb-nav-row');
        const button = ruleBody(css, '.sb-nav-btn');
        const label = ruleBody(css, '.sb-nav-btn > [data-sidebar-label]');
        expect(declaration(row, 'flex-direction')).toBe('column');
        expect(declaration(button, 'text-align')).toBe('start');
        expect(declaration(label, 'white-space')).toBe('nowrap');
        expect(declaration(label, 'text-overflow')).toBe('ellipsis');
    });

    it('收紧导航行距并让图标从任务历史标题的左边缘开始', () => {
        const row = ruleBody(css, '.sb-nav-row');
        const button = ruleBody(css, '.sb-nav-btn');
        expect(declaration(row, 'gap')).toBe('0');
        expect(declaration(button, 'min-height')).toBe('28px');
        expect(declaration(button, 'padding-inline')).toBe('var(--sb-nav-button-inset)');
    });
});

describe('任务历史标题与切换', () => {
    it('使用胶囊切换并保证标题可收缩', () => {
        expect(declaration(ruleBody(css, '.sb-history-modes'), 'border-radius')).toBe('999px');
        expect(declaration(ruleBody(css, '.sb-history-heading'), 'min-width')).toBe('0');
    });

    it('两种视图共用紧凑的任务行距', () => {
        const row = ruleBody(css, '.sb-task-row-main');
        expect(declaration(ruleBody(css, '.sb-task-name'), 'font-size')).toBe('var(--fs-md)');
        expect(declaration(row, 'min-height')).toBe('27px');
        expect(declaration(row, 'padding-block')).toBe('5px');
        expect(declaration(row, 'padding-inline')).toBe('var(--sb-task-start-padding) var(--sb-task-inline-padding)');
        expect(ruleBodiesIncluding(css, '.sb-task-groups.is-time-view .sb-task-row-main')).toHaveLength(0);
        expect(declaration(ruleBody(css, '.sb-history-card + .sb-history-card'), 'margin-top')).toBe('1px');
    });

    it('任务行向左扩展悬停背景，任务图标仍与分组标题左对齐', () => {
        const history = ruleBody(css, '.sb-task-container');
        const row = ruleBody(css, '.sb-task-row');
        expect(declaration(history, '--sb-task-start-padding')).toBe('6px');
        expect(declaration(row, 'margin-inline-start')).toBe('calc(-1 * var(--sb-task-start-padding))');
    });

    it('任务和子任务用主题强调色区分悬停与当前选中状态', () => {
        for (const row of ['.sb-task-row', '.sb-history-subtask']) {
            expect(declaration(ruleBody(css, `${row}:hover`), 'background')).toBe(
                'color-mix(in srgb, var(--chat-accent-soft) 50%, transparent)'
            );
            expect(declaration(ruleBody(css, `${row}.is-current`), 'background')).toBe('var(--chat-accent-soft)');
        }
        expect(declaration(ruleBody(css, '.sb-task-row.is-current .sb-history-task-icon'), 'color')).toBe(
            'var(--chat-accent)'
        );
    });

    it('选中的任务名称在浅色主题使用纯黑，深色主题使用正文色', () => {
        for (const selector of [
            '.sb-task-row.is-current .sb-task-name',
            '.sb-history-subtask.is-current .sb-subtask-name'
        ]) {
            expect(declaration(ruleBody(css, selector), 'color')).toBe('var(--sb-history-current-text)');
        }
        expect(declaration(ruleBody(css, '.sb-task-container'), '--sb-history-current-text')).toBe('#000');
        expect(
            declaration(ruleBody(css, "html[data-theme='dark'] .sb-task-container"), '--sb-history-current-text')
        ).toBe('var(--od-text)');
    });

    it('顶部菜单与任务历史保持左对齐，任务历史共用更窄的右侧留白', () => {
        const navPadding = declaration(ruleBody(css, '.sb-nav-row'), 'padding-inline');
        expect(navPadding).toContain('var(--sb-content-start-inset)');
        expect(navPadding).toContain('var(--sb-content-end-inset)');
        const history = ruleBody(css, '.sb-task-container');
        expect(declaration(history, '--sb-history-end-inset')).toBe('12px');
        for (const selector of ['.sb-task-list-header', '.sb-task-groups']) {
            const padding = declaration(ruleBody(css, selector), 'padding-inline');
            expect(padding).toBe('var(--sb-content-start-inset) var(--sb-history-end-inset)');
        }
    });

    it('两种视图的历史标题、分组标题和目录名共用字号、字重与颜色', () => {
        for (const selector of ['.sb-history-heading', '.sb-date-title', '.sb-workspace-name']) {
            const title = ruleBodiesIncluding(css, selector).join(';');
            expect(declaration(title, 'font-size')).toBe('var(--fs-md)');
            expect(declaration(title, 'font-weight')).toBe('500');
            expect(declaration(title, '-webkit-text-stroke-width')).toBe('0.2px');
            expect(declaration(title, 'color')).toBe('var(--od-text-muted)');
        }
    });

    it('文件夹图标与任务图标共用尺寸', () => {
        const folder = ruleBody(css, '.sb-workspace-icon');
        const task = ruleBody(css, '.sb-task-row .sb-history-task-icon');
        expect(declaration(folder, 'width')).toBe(declaration(task, 'width'));
        expect(declaration(folder, 'height')).toBe(declaration(task, 'height'));
    });

    it('工作空间标题沿分组左边缘对齐，悬停不绘制背景', () => {
        const summary = ruleBody(css, '.sb-task-group > summary');
        const dateTitle = ruleBodiesIncluding(css, '.sb-date-title').join(';');
        expect(declaration(dateTitle, 'margin')).toBe('4px 0 5px');
        expect(declaration(summary, 'padding')).toBe('4px 0');
        expect(declaration(summary, 'cursor')).toBe('pointer');
        expect(ruleBodiesIncluding(css, '.sb-task-group > summary:hover')).toHaveLength(0);
    });

    it('工作空间任务与置顶、时间分组共用任务行左边缘', () => {
        const body = ruleBody(css, '.sb-task-group.is-workspace > .sb-task-group-body');
        for (const property of ['margin', 'padding-left', 'border-inline-start']) {
            expect(declaration(body, property)).toBeUndefined();
        }
    });
});

describe('任务历史子任务分支', () => {
    it('子任务状态与主任务时间共用右侧留白', () => {
        const subtask = ruleBody(css, '.sb-history-subtask');
        expect(declaration(subtask, 'padding-inline')).toBe('7px var(--sb-task-inline-padding)');
    });

    it('时间列固定宽度并靠右对齐，保持置顶按钮位置一致', () => {
        const meta = ruleBody(css, '.sb-task-meta');
        expect(declaration(meta, 'gap')).toBe('2px');
        const time = ruleBody(css, '.sb-task-time');
        expect(declaration(time, 'inline-size')).toBe('4.5em');
        expect(declaration(time, 'text-align')).toBe('end');
    });

    it('直接在父任务下缩进展开，分支线在末项结束', () => {
        const group = ruleBody(css, '.sb-history-subtasks');
        expect(declaration(group, 'padding-inline-start')).toBe('18px');
        expect(declaration(group, 'border-top')).toBeUndefined();
        expect(ruleBodiesIncluding(css, '.sb-history-card:has(> .sb-history-subtasks)')).toHaveLength(0);

        const connector = ruleBodiesIncluding(css, '.sb-history-subtask::after').join(';');
        expect(declaration(connector, 'block-size')).toBe('50%');
        expect(declaration(connector, 'border-block-end')).toBe('1px solid var(--od-border-strong)');
        const stem = ruleBodiesIncluding(css, '.sb-history-subtask:not(:last-of-type)::before').join(';');
        expect(declaration(stem, 'inset-block')).toBe('0');
    });
});
