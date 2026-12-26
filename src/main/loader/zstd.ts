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

import type * as Zlib from 'node:zlib';
import { createResourceLoader, type ResourceLoader } from './base.js';

/**
 * zstd 解压能力。`createZstdDecompress` 只在 Node 22.15 起的 zlib 提供，
 * 且依赖运行时的编译选项——OpenHarmony 上的 Electron 运行时没有它。
 * 静态具名导入会在模块求值阶段直接抛错（主进程启动即崩），因此走资源懒加载。
 */
export type ZstdModule = Pick<typeof Zlib, 'createZstdDecompress'>;

export const zstdLoader: ResourceLoader<ZstdModule> = createResourceLoader('zstd-decompression', async () => {
    const module = await import('node:zlib');
    if (typeof module.createZstdDecompress !== 'function') {
        throw new Error('node:zlib does not provide createZstdDecompress');
    }
    return module;
});
