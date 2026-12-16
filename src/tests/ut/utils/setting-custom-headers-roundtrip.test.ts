import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Setting } from '../../../main/utils/setting.js';

/**
 * `Setting.load()` parses `setting.json` and `save()` writes the parse result
 * back, so anything the schema transform does to a value is persisted. These
 * tests pin the boundary that matters for #419: an unusable header name may be
 * dropped, but a value the user typed must survive the round trip unchanged.
 */
describe('custom_headers 经过配置加载与落盘', () => {
    let configDirectory: string;
    let previousConfigDirectory: string | undefined;

    beforeEach(() => {
        previousConfigDirectory = process.env.OPENDESK_CONFIG_DIRECTORY;
        configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-cfg-'));
        process.env.OPENDESK_CONFIG_DIRECTORY = configDirectory;
    });

    afterEach(() => {
        if (previousConfigDirectory === undefined) {
            delete process.env.OPENDESK_CONFIG_DIRECTORY;
        } else {
            process.env.OPENDESK_CONFIG_DIRECTORY = previousConfigDirectory;
        }
        fs.rmSync(configDirectory, { recursive: true, force: true });
    });

    function settingsFile(): string {
        return path.join(configDirectory, 'setting.json');
    }

    function writeModelHeaders(headers: Record<string, string>): void {
        // Start from the defaults so the file is a complete, valid configuration.
        new Setting().save();
        const base = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) as Record<string, any>;
        base.models = [
            {
                alias: 'm1',
                provider_name: 'p1',
                model_name: 'gpt-x',
                model_type: 'chat',
                api_key: 'key',
                base_url: 'https://model.invalid',
                custom_headers: headers
            }
        ];
        fs.writeFileSync(settingsFile(), JSON.stringify(base, null, 2), 'utf8');
    }

    test('丢弃发不出去的头名，保留用户填写的值原文', () => {
        writeModelHeaders({ 'x-valid': '排查预警', '⛄': 'snow', '中文名': 'v' });

        const loaded = Setting.load();

        expect(loaded).not.toBeNull();
        expect(loaded!.getData().models[0].custom_headers).toEqual({ 'x-valid': '排查预警' });
    });

    test('落盘不会把值改写成折叠后的内容', () => {
        writeModelHeaders({ 'x-valid': '排查预警' });

        const loaded = Setting.load();
        expect(loaded).not.toBeNull();
        loaded!.save();

        // Values are folded per request by fetchModelUrl; Persisting the fold
        // here would destroy what the user wrote.
        expect(fs.readFileSync(settingsFile(), 'utf8')).toContain('排查预警');
        const disk = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) as Record<string, any>;
        expect(disk.models[0].custom_headers).toEqual({ 'x-valid': '排查预警' });
    });
});
