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

import type { ChannelEvent, ServerChannel } from '../../utils/channel.js';
import { logger } from '../utils/logger.js';

// renderer 侧诊断日志转发到主进程日志文件（如侧边栏任务列表刷新被跳过等）。
// 与 taskManager 无关的通用通道，故独立注册；来自 renderer 的内容不可信，
// 折叠换行避免伪造多行日志条目。
export function registerRendererLogHandler(channel: ServerChannel): () => void {
    const onRendererLog = (_event: ChannelEvent, level: unknown, message: unknown) => {
        const msg = String(message ?? '')
            .replace(/[\r\n]+/g, ' ')
            .trim();
        if (!msg) return;
        const tagged = `[renderer] ${msg}`;
        switch (level) {
            // debug 级别仅在调试模式开启时落盘（winston 级别随 setDebugMode 切换）
            case 'debug':
                logger.debug(tagged);
                break;
            case 'warn':
                logger.warn(tagged);
                break;
            case 'error':
                logger.error(tagged);
                break;
            default:
                logger.info(tagged);
        }
    };

    channel.on('renderer:log', onRendererLog);
    return () => {
        channel.removeListener('renderer:log', onRendererLog);
    };
}
