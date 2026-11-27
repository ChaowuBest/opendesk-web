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

/**
 * TagIndexDB 工厂：动态加载平台选定的实现
 */
import type { ITagIndexDB } from './tag-indexer.js';
import { t } from '../../../locale/index.js';
import { recordStorageInitializationFailure, selectStorageBackend } from './platform.js';

export async function createTagIndexDB(dbPath: string): Promise<ITagIndexDB> {
    const backend = selectStorageBackend('tag');
    try {
        if (backend === 'arkdata')
            throw Object.assign(new Error(t('storage.tag.harmony_unsupported')), {
                code: 'tag_arkdata_unsupported'
            });
        if (backend === 'wasm') {
            const { TagIndexDBWasm } = await import('./tag-index-db-wasm.js');
            return new TagIndexDBWasm(dbPath);
        }
        const { TagIndexDB } = await import('./tag-index-db.js');
        return new TagIndexDB(dbPath);
    } catch (error) {
        recordStorageInitializationFailure(error, { indexer: 'TagIndexer', backend, operation: 'initialize' });
        throw error;
    }
}
