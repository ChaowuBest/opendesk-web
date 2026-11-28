/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of MulanPSL2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const repo = new URL('../', import.meta.url);
const output = new URL('src/common/generated/standalone-dropdown.json', repo);
const result = await build({
    absWorkingDir: fileURLToPath(repo),
    stdin: {
        contents:
            "export { bindDropdownSelects, renderDropdownSelect, updateDropdownSelect } from './src/renderer/components/dropdown-select.ts';",
        resolveDir: fileURLToPath(repo)
    },
    platform: 'browser',
    format: 'iife',
    globalName: 'OpenDeskSelect',
    target: ['es2022'],
    bundle: true,
    minify: true,
    legalComments: 'none',
    write: false,
    outfile: 'standalone-dropdown.js'
});
const script = result.outputFiles.find((file) => file.path.endsWith('.js')).text.trim();
const style = result.outputFiles.find((file) => file.path.endsWith('.css')).text.trim();
const asset = JSON.stringify({ script, style }, null, 2) + '\n';
if (process.argv.includes('--check')) {
    if ((await readFile(output, 'utf8')).replaceAll('\r\n', '\n') !== asset) {
        throw new Error('Run node scripts/build-standalone-dropdown.mjs to refresh the shared dropdown assets');
    }
} else {
    await writeFile(output, asset);
}
