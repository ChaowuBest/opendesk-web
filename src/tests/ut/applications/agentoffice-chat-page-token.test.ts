import { describe, expect, test } from '@jest/globals';
import { chatPageHtml } from '../../../main/applications/agentoffice/webui/chat-page.js';

describe('AgentOffice web chat resource URLs', () => {
    test('uses the token-aware apiUrl for message attachments', () => {
        const html = chatPageHtml();

        expect(html).not.toMatch(/img\.src\s*=\s*part\.url/);
        expect(html).not.toMatch(/video\.src\s*=\s*part\.url/);
        expect(html).not.toMatch(/audio\.src\s*=\s*part\.url/);
        expect(html).not.toMatch(/link\.href\s*=\s*part\.url/);
        expect(html).toMatch(/img\.src\s*=\s*url/);
        expect(html).toMatch(/link\.href\s*=\s*url/);
    });
});
