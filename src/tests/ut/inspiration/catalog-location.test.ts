import { expect, test } from '@jest/globals';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { InspirationService } from '../../../main/applications/inspiration/prepare.js';

const projectRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const bundledCases = path.join(projectRoot, 'src', 'tests', 'ut', 'inspiration', 'fixtures');

async function configuredCatalogDirectory(appDirectory: string): Promise<string> {
    const sourceText = await fs.readFile(path.join(projectRoot, 'src/main/applications/inspiration/wiring.ts'), 'utf8');
    const source = ts.createSourceFile('wiring.ts', sourceText, ts.ScriptTarget.Latest, true);
    let expression: ts.Expression | undefined;
    const visit = (node: ts.Node): void => {
        if (
            ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === 'registerInspirationHandlers'
        ) {
            const options = node.arguments[0];
            if (options && ts.isObjectLiteralExpression(options)) {
                const property = options.properties.find(
                    (item) => ts.isPropertyAssignment(item) && item.name.getText(source) === 'catalogDirectory'
                );
                if (property && ts.isPropertyAssignment(property)) expression = property.initializer;
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    expect(expression).toBeDefined();
    // Evaluate the production registration expression, so testing only the loader
    // against source resources cannot hide an incorrect runtime resource path.
    return runInNewContext(expression!.getText(source), {
        path,
        app: { getAppPath: () => appDirectory },
        __dirname: path.join(appDirectory, 'dist', 'main')
    });
}

test.each(['development-project', 'resources/app.asar'])(
    'loads cases and previews from the %s application layout without a copied dist catalog',
    async (layout) => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-location-'));
        try {
            const appDirectory = path.join(directory, layout);
            await fs.mkdir(path.join(appDirectory, 'dist', 'main'), { recursive: true });
            await fs.cp(bundledCases, path.join(appDirectory, 'resources', 'main', 'applications', 'inspiration'), {
                recursive: true
            });
            const service = new InspirationService({
                catalogDirectory: await configuredCatalogDirectory(appDirectory),
                runsDirectory: path.join(directory, 'unused-runs'),
                locale: () => 'zh-CN',
                validateSkills: async () => {
                    throw new Error('Browsing must not prepare skills');
                },
                validateTarget: async () => {
                    throw new Error('Browsing must not resolve a task');
                },
                createTask: async () => {
                    throw new Error('Browsing must not create a task');
                }
            });
            const cases = await service.listCases();
            expect(cases.map((item) => item.id)).toEqual(['weekly-insight', 'meeting-follow-up', 'landing-page']);
            for (const item of cases) {
                for (const asset of item.preview.files) {
                    const preview = await service.getPreview(item.id, asset.path);
                    expect(preview.type).toBe(asset.type);
                    expect(preview.content.length).toBeGreaterThan(0);
                }
            }
            await expect(fs.stat(path.join(appDirectory, 'dist/main/applications/inspiration'))).rejects.toMatchObject({
                code: 'ENOENT'
            });
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    }
);
