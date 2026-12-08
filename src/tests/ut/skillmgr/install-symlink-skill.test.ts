import fs from 'fs';
import os from 'os';
import path from 'path';
import { skillInstallManager } from '../../../main/applications/skillmgr/utils/skill-installer.js';
import { skillRegistry } from '../../../main/applications/skillmgr/utils/skill-registry.js';
import { setCustomOpendeskDirectory } from '../../../main/utils/setting.js';

function makeSkill(dir: string, name: string, description: string): void {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        ['---', `name: ${name}`, `description: ${description}`, '---', '', `# ${name}`].join('\n'),
        'utf8'
    );
}

// Windows 非管理员/非开发者模式下无权创建 'dir'/'file' 类型符号链接，但 junction 始终
// 可用。探测用 junction，否则整组用例在开发机上被跳过，等于没有守卫。
const symlinkProbeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-symlink-probe-'));
let symlinksSupported = true;
try {
    fs.symlinkSync(symlinkProbeDir, path.join(symlinkProbeDir, 'probe'), 'junction');
} catch {
    symlinksSupported = false;
} finally {
    fs.rmSync(symlinkProbeDir, { recursive: true, force: true });
}
const describeIfSymlinks = symlinksSupported ? describe : describe.skip;

describeIfSymlinks('skill installer symlink handling', () => {
    let tempDir: string;
    let resourcesDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-installer-symlink-test-'));
        setCustomOpendeskDirectory(tempDir);
        resourcesDir = path.join(tempDir, 'apps', 'skills', 'resources');
        fs.mkdirSync(resourcesDir, { recursive: true });
    });

    afterEach(() => {
        skillRegistry.clearRuntimeConfig();
        setCustomOpendeskDirectory(undefined);
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('deletes linked skills without touching their targets', () => {
        const targetDir = path.join(tempDir, 'external', 'linked-delete');
        makeSkill(targetDir, 'linked-delete', 'Linked skill to delete');
        fs.symlinkSync(targetDir, path.join(resourcesDir, 'linked-delete'), 'junction');
        // 断链：旧实现 fs.existsSync 对其误判为不存在而跳过删除
        fs.symlinkSync(path.join(tempDir, 'missing-target'), path.join(resourcesDir, 'dangling-delete'), 'junction');
        skillRegistry.loadAll();

        expect(skillInstallManager.deleteSkill('linked-delete')).toEqual({ success: true });
        expect(skillInstallManager.deleteSkill('dangling-delete')).toEqual({ success: true });
        expect(fs.existsSync(path.join(resourcesDir, 'linked-delete'))).toBe(false);
        expect(fs.existsSync(path.join(resourcesDir, 'dangling-delete'))).toBe(false);
        expect(fs.existsSync(path.join(targetDir, 'SKILL.md'))).toBe(true);
    });

    test('keeps a dangling link and chooses another name during install', async () => {
        const sourceDir = path.join(tempDir, 'source');
        makeSkill(sourceDir, 'dangling-skill', 'Skill installed next to a dangling link');
        const linkDir = path.join(resourcesDir, 'dangling-skill');
        fs.symlinkSync(path.join(tempDir, 'missing-target'), linkDir, 'junction');

        expect(await skillInstallManager.installFromDirectory(sourceDir)).toMatchObject({
            success: true,
            name: 'dangling-skill-1'
        });
        expect(fs.lstatSync(linkDir).isSymbolicLink()).toBe(true);
        expect(fs.existsSync(path.join(resourcesDir, 'dangling-skill-1', 'SKILL.md'))).toBe(true);
    });

    test('overwrites a linked skill without deleting its target', async () => {
        const targetDir = path.join(tempDir, 'external', 'linked-overwrite');
        makeSkill(targetDir, 'linked-overwrite', 'Original skill');
        const linkDir = path.join(resourcesDir, 'linked-overwrite');
        fs.symlinkSync(targetDir, linkDir, 'junction');
        const sourceDir = path.join(tempDir, 'source');
        makeSkill(sourceDir, 'linked-overwrite', 'Replacement skill');

        expect(await skillInstallManager.installFromDirectory(sourceDir, { force: true })).toMatchObject({
            success: true,
            name: 'linked-overwrite'
        });
        expect(fs.lstatSync(linkDir).isDirectory()).toBe(true);
        expect(fs.readFileSync(path.join(targetDir, 'SKILL.md'), 'utf8')).toContain('Original skill');
        expect(fs.readFileSync(path.join(linkDir, 'SKILL.md'), 'utf8')).toContain('Replacement skill');
    });

    test('安装时把源目录内的目录链接实体化，而不是复制出链接', async () => {
        // 安装改用 copyTree 后最容易踩的坑：它默认 dereference:false 会重建链接本身，
        // 装出来的技能就以链接形式依赖外部目录，源一被移走技能即失效。这里锁死
        // 「实体化」语义。
        //
        // 用 junction 而非 'dir'：Windows 上只有 junction 不需要开发者模式/管理员，
        // 用 'dir' 会让整组用例在开发机上被跳过，等于没有守卫。
        const externalDir = path.join(tempDir, 'external', 'payload');
        fs.mkdirSync(externalDir, { recursive: true });
        fs.writeFileSync(path.join(externalDir, 'shared.txt'), 'shared content', 'utf8');

        const sourceDir = path.join(tempDir, 'source-linked');
        makeSkill(sourceDir, 'linked-payload', 'Skill with a linked directory');
        try {
            fs.symlinkSync(externalDir, path.join(sourceDir, 'linked-dir'), 'junction');
        } catch (error) {
            // 极少数环境（容器、受限文件系统）连 junction 也不允许，跳过而非误报失败
            console.warn(`跳过：无法创建目录链接 ${String(error)}`);
            return;
        }

        expect(await skillInstallManager.installFromDirectory(sourceDir)).toMatchObject({
            success: true,
            name: 'linked-payload'
        });

        const installedFile = path.join(resourcesDir, 'linked-payload', 'linked-dir', 'shared.txt');
        expect(fs.lstatSync(path.join(resourcesDir, 'linked-payload', 'linked-dir')).isSymbolicLink()).toBe(false);
        expect(fs.readFileSync(installedFile, 'utf8')).toBe('shared content');
        // 实体化后与源解耦：删掉外部目录，已安装内容仍可读
        fs.rmSync(externalDir, { recursive: true, force: true });
        expect(fs.readFileSync(installedFile, 'utf8')).toBe('shared content');
    });

    test('源目录含悬空链接时显式失败，而不是装出缺文件的技能', async () => {
        // dereference: true 的已知边界：链接目标不存在时 cp 抛 ENOENT，整个安装失败。
        // 旧实现同样装不上（走 copyFileSync 抛 EPERM），但这里锁死「显式报错」这一行为，
        // 防止将来有人为了「让安装通过」改成静默跳过链接——那会装出缺文件却报成功的技能。
        const sourceDir = path.join(tempDir, 'source-dangling');
        makeSkill(sourceDir, 'dangling-in-source', 'Skill whose source has a broken link');
        try {
            fs.symlinkSync(path.join(tempDir, 'missing-target'), path.join(sourceDir, 'broken'), 'junction');
        } catch {
            return; // 环境不允许创建链接：跳过而不是误报失败
        }

        const result = await skillInstallManager.installFromDirectory(sourceDir);
        expect(result.success).toBe(false);
        expect(result.error).toContain('ENOENT');
        // 失败后不得留下半成品目录
        expect(fs.existsSync(path.join(resourcesDir, 'dangling-in-source'))).toBe(false);
    });
});
