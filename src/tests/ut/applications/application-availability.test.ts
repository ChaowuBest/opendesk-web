import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BaseApplication } from '../../../main/applications/base.js';
import { ApplicationRegistry, initializeRegistry } from '../../../main/applications/registry.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';
import { logger } from '../../../main/utils/logger.js';
import { Setting, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';

class AvailableTestApplication extends BaseApplication {
    constructor() {
        super('available-test-app', false);
    }

    getName(): string {
        return 'Available Test App';
    }
}

class UnavailableTestApplication extends BaseApplication {
    constructor() {
        super('unavailable-test-app', false);
    }

    getName(): string {
        return 'Unavailable Test App';
    }

    isAvailable(): boolean {
        return false;
    }
}

class CatalogPlatform extends AbstractPlatform {
    constructor(private readonly classes: (typeof BaseApplication)[]) {
        super();
    }

    getEffectiveWorkspace(): string {
        return process.cwd();
    }

    async initPlatformHarness(): Promise<void> {}

    async fetch(): Promise<Response> {
        return new Response('');
    }

    getApplicationClasses(): (typeof BaseApplication)[] {
        return this.classes;
    }
}

describe('应用可用性跳过', () => {
    test('BaseApplication.isAvailable 默认返回 true', () => {
        expect(new AvailableTestApplication().isAvailable()).toBe(true);
    });

    test('initializeRegistry 跳过 isAvailable() 返回 false 的应用', () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-app-availability-'));
        const originalApplications = ApplicationRegistry.applications;
        const infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => {});
        try {
            setCustomOpendeskDirectory(tempDir);
            Setting.clearCache();
            ApplicationRegistry.applications = new Map();
            setPlatform(new CatalogPlatform([AvailableTestApplication, UnavailableTestApplication]));

            initializeRegistry();

            expect(ApplicationRegistry.applications.has('available-test-app')).toBe(true);
            expect(ApplicationRegistry.applications.has('unavailable-test-app')).toBe(false);
            expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('unavailable-test-app'));
        } finally {
            ApplicationRegistry.applications = originalApplications;
            setCustomOpendeskDirectory(undefined);
            fs.rmSync(tempDir, { recursive: true, force: true });
            infoSpy.mockRestore();
        }
    });
});
