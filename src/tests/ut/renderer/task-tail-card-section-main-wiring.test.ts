import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

const mainSource = readFileSync(new URL('../../../main/main.ts', import.meta.url), 'utf8');
const taskHandlerSource = readFileSync(new URL('../../../main/handlers/task-manager.ts', import.meta.url), 'utf8');

describe('task TailCard section production wiring', () => {
    test('registers the handlers directly with the other task manager IPC handlers', () => {
        expect(mainSource).toContain('registerTaskManagerHandlers(electronChannel');

        const start = taskHandlerSource.indexOf('export function registerTaskManagerHandlers(');
        const firstExistingHandler = taskHandlerSource.indexOf("register('taskManager:createTask'", start);
        const assemblyPrefix = taskHandlerSource.slice(start, firstExistingHandler);

        for (const channel of [
            'taskManager:listFrontendTailCardSections',
            'taskManager:setFrontendTailCardSection',
            'taskManager:removeFrontendTailCardSection'
        ]) {
            expect(assemblyPrefix.match(new RegExp(`register\\(\\s*'${channel}'`, 'g'))).toHaveLength(1);
        }
    });
});
