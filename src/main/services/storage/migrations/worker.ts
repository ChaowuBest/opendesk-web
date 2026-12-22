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

import { parentPort, workerData } from 'node:worker_threads';
import {
    executeMigrationRequest,
    MigrationSpaceError,
    type MigrationRequest,
    type MigrationReply
} from './sqlite-vec-to-lancedb.js';

const port = parentPort!;
const send = (reply: MigrationReply) => port.postMessage(reply);
port.on('message', async (request: MigrationRequest | { action: 'close' }) => {
    if (request.action === 'close') {
        port.close();
        return;
    }
    try {
        const result = await executeMigrationRequest(workerData.directory, request, (done, total) =>
            send({ type: 'progress', done, total })
        );
        send({ type: 'result', result });
    } catch (error) {
        send({
            type: 'error',
            message: String(error),
            ...(error instanceof MigrationSpaceError && {
                requiredBytes: error.requiredBytes,
                availableBytes: error.availableBytes
            })
        });
    }
});
