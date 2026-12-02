import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from '@jest/globals';
import { SkillInstallManager } from '../../../main/applications/skillmgr/utils/skill-installer.js';

describe('SkillInstallManager.deleteSkill path safety', () => {
    let tempDir: string | undefined;

    afterEach(() => {
        if (tempDir && fs.existsSync(tempDir)) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
        tempDir = undefined;
    });

    test("refuses '.' instead of deleting the whole skills directory", () => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-skill-delete-'));
        fs.mkdirSync(path.join(tempDir, 'demo'));
        fs.writeFileSync(path.join(tempDir, 'demo', 'SKILL.md'), '# demo', 'utf8');

        const registry = {
            getSkillsDirectory: () => tempDir,
            _ensureLoaded: () => undefined,
            _getCachedSkillEntry: () => undefined,
            _removeCachedSkill: () => undefined,
            refresh: () => ({ toolsets: [], errors: [] })
        };
        const manager = new SkillInstallManager({ registry: registry as any });

        const result = manager.deleteSkill('.');

        expect(result.success).toBe(false);
        expect(fs.existsSync(path.join(tempDir, 'demo', 'SKILL.md'))).toBe(true);
    });
});
