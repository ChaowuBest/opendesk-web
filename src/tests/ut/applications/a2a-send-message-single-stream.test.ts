import fs from 'fs';
import path from 'path';
import { describe, expect, test } from '@jest/globals';

describe('A2A sendMessage streaming', () => {
    test('sends each user message through exactly one sendChatMessage stream', () => {
        const source = fs.readFileSync(path.join(process.cwd(), 'src/main/applications/a2a/renderer/entry.js'), 'utf8');
        const start = source.indexOf('async sendMessage(');
        const end = source.indexOf('setUpEventListeners()', start);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(start);

        const body = source.slice(start, end);
        const calls = body.match(/\.streamCall\(\s*'sendChatMessage'/g) ?? [];

        expect(calls).toHaveLength(1);
    });
});
