/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 * http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasInstalledPlatformPackage } from '../../../../../main/services/storage/lance-maintenance-core.js';

const PLATFORM_PACKAGES = ['lancedb-darwin-arm64', 'lancedb-win32-x64-msvc'];

/**
 * 搭一个最小的 node_modules 布局并返回主包入口文件路径。
 * 主包入口在 dist/ 下，dist/ 里另有一份同名的 package.json 垫片（只有 name / type），
 * 与 npm 上的真实包布局一致。
 */
function makeLayout({
    installed,
    withOptionalDependencies = true
}: {
    installed: string[];
    withOptionalDependencies?: boolean;
}): {
    entry: string;
    cleanup: () => void;
} {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-lance-native-'));
    const scope = path.join(root, 'node_modules', '@opendesk-community');
    const main = path.join(scope, 'lancedb');
    fs.mkdirSync(path.join(main, 'dist'), { recursive: true });
    fs.writeFileSync(
        path.join(main, 'package.json'),
        JSON.stringify({
            name: '@opendesk-community/lancedb',
            ...(withOptionalDependencies
                ? {
                      optionalDependencies: Object.fromEntries(
                          PLATFORM_PACKAGES.map((n) => [`@opendesk-community/${n}`, '0.1.0'])
                      )
                  }
                : {})
        })
    );
    fs.writeFileSync(
        path.join(main, 'dist', 'package.json'),
        JSON.stringify({ name: '@opendesk-community/lancedb', type: 'commonjs' })
    );
    fs.writeFileSync(path.join(main, 'dist', 'index.js'), 'module.exports = {};\n');
    for (const name of installed) {
        fs.mkdirSync(path.join(scope, name), { recursive: true });
        fs.writeFileSync(
            path.join(scope, name, 'package.json'),
            JSON.stringify({ name: `@opendesk-community/${name}` })
        );
    }
    return {
        entry: path.join(main, 'dist', 'index.js'),
        cleanup: () => fs.rmSync(root, { recursive: true, force: true })
    };
}

test('LanceDB native availability: a platform package listed by the main package and installed counts as available', () => {
    const { entry, cleanup } = makeLayout({ installed: ['lancedb-darwin-arm64'] });
    try {
        assert.equal(hasInstalledPlatformPackage(entry), true);
    } finally {
        cleanup();
    }
});

test('LanceDB native availability: no platform package installed means unavailable (main package alone is not enough)', () => {
    const { entry, cleanup } = makeLayout({ installed: [] });
    try {
        assert.equal(hasInstalledPlatformPackage(entry), false);
    } finally {
        cleanup();
    }
});

test('LanceDB native availability: reads the package root manifest, not the same-named dist/package.json shim', () => {
    // 回归：入口在 dist/ 下时，取"上一级目录"会读到只有 name / type 的垫片，平台包列表为空，
    // 从而在一切正常的环境里也误判为不可用
    const { entry, cleanup } = makeLayout({ installed: ['lancedb-darwin-arm64'] });
    try {
        assert.equal(path.basename(path.dirname(entry)), 'dist');
        assert.equal(hasInstalledPlatformPackage(entry), true);
    } finally {
        cleanup();
    }
});

test('LanceDB native availability: a manifest without optional dependencies means unavailable', () => {
    const { entry, cleanup } = makeLayout({ installed: ['lancedb-darwin-arm64'], withOptionalDependencies: false });
    try {
        assert.equal(hasInstalledPlatformPackage(entry), false);
    } finally {
        cleanup();
    }
});

test('LanceDB native availability: an entry outside node_modules/<package>/ means unavailable', () => {
    const loose = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-lance-loose-'));
    try {
        fs.writeFileSync(path.join(loose, 'index.js'), 'module.exports = {};\n');
        assert.equal(hasInstalledPlatformPackage(path.join(loose, 'index.js')), false);
    } finally {
        fs.rmSync(loose, { recursive: true, force: true });
    }
});
