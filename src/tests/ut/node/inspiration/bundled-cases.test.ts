import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadInspirationCatalog, resolveInspirationAsset } from '../../../../main/applications/inspiration/catalog.js';

const catalogRoot = fileURLToPath(new URL('../../../../../resources/main/applications/inspiration/', import.meta.url));

test('bundled catalog indexes every case directory and includes nonempty runnable assets', async () => {
    const cases = await loadInspirationCatalog(catalogRoot);
    const caseDirectories = await fs
        .readdir(path.join(catalogRoot, 'cases'), { withFileTypes: true })
        .catch((error) => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
    assert.deepEqual(
        cases.map(({ manifest }) => manifest.id).sort(),
        caseDirectories
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort()
    );
    for (const { manifest, directory } of cases) {
        assert.equal(directory, await fs.realpath(path.join(catalogRoot, 'cases', manifest.id)));
        assert.equal(manifest.recipe.agentRef, null);
        const resources = new Set([
            ...manifest.preview.files.map((file) => file.path),
            ...manifest.inputs.flatMap((input) => (input.samplePath ? [input.samplePath] : [])),
            ...(manifest.template?.files || [])
        ]);
        for (const resource of resources) {
            const asset = await resolveInspirationAsset(directory, resource);
            assert.ok((await fs.stat(asset)).size > 0, `${manifest.id}: ${resource} must not be empty`);
        }
    }
});
