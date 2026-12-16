/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import fs from 'node:fs';
import {
    lintInspirationCaseDirectory,
    lintInspirationCatalogFile
} from '../src/main/applications/inspiration/case-lint.js';

const USAGE =
    'Usage: node --import tsx scripts/validate-inspiration-cases.ts [--local] <path>...\n' +
    '  --local  validate a local debug catalog: entries may use http download urls';

/**
 * 每个路径既可以是一个案例目录（含 manifest.json），也可以是一份社区案例清单（catalog.json）。
 * 清单缺省按「即将发布到 https 来源」校验（下载地址必须是 https）；--local 对应运行时的
 * 本地调试清单，与运行时一样放行 http 下载地址。
 */
function lintPath(target: string, localCatalog: boolean): string[] {
    if (!fs.existsSync(target)) return ['path does not exist'];
    if (fs.statSync(target).isDirectory()) return lintInspirationCaseDirectory(target);
    return lintInspirationCatalogFile(target, { requireHttpsDownloadUrl: !localCatalog });
}

function main(): void {
    const localCatalog = process.argv.includes('--local');
    const targets = process.argv.slice(2).filter((argument) => argument !== '--local');
    if (!targets.length) {
        console.log(USAGE);
        process.exitCode = 1;
        return;
    }
    let problemCount = 0;
    let failedCount = 0;
    for (const target of targets) {
        const problems = lintPath(target, localCatalog);
        if (!problems.length) continue;
        problemCount += problems.length;
        failedCount += 1;
        console.log(`${target}:`);
        for (const problem of problems) console.log(`  - ${problem}`);
    }
    if (problemCount > 0) {
        console.log(`Found ${problemCount} problem(s) in ${failedCount} of ${targets.length} path(s).`);
        process.exitCode = 1;
        return;
    }
    console.log(`Validated ${targets.length} path(s): no problems found.`);
}

main();
