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

import { ApplicationRegistry } from '../registry.js';
import { logger } from '../../utils/logger.js';
import { embeddingConfigSignature } from './embedding-config-signature.js';

export async function notifyFileMgrEmbeddingConfigChanged(oldSettings: unknown, newSettings: unknown): Promise<void> {
    if (embeddingConfigSignature(oldSettings) === embeddingConfigSignature(newSettings)) {
        return;
    }
    try {
        // callWorker 失败时返回 { status: 'error' } 而不是抛错，这里必须显式检查，
        // 否则嵌入配置同步失败会被静默吞掉，文件系统仍停留在旧索引模式。
        const result = await ApplicationRegistry.callWorker('filemgr', 'embeddingConfigChanged');
        if (result?.status === 'error') {
            logger.warn(`[filemgr] failed to sync embedding config change: ${result.message ?? 'unknown error'}`);
        }
    } catch (error: any) {
        logger.warn(`[filemgr] failed to sync embedding config change: ${error?.message ?? error}`);
    }
}
