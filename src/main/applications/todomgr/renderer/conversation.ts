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

import { automationAnswerBody, finalAnswer, isFirstAutomationTurn } from '../../../../common/automation.js';
import type { AssistantMessagePart, ChatMessage } from '../../../aikernel/types/messages.js';
import { submitTaskInput } from '../../../../renderer/utils/submit-task-input.js';
import { clearTaskDraft } from '../../../../renderer/utils/task-draft-storage.js';
import type { TaskMessageQueue } from '../../../../renderer/utils/task-message-queue.js';
import type { Run } from '../automation-runs.js';

// 换期只交接有待发消息的队列和订阅，不保留离页前的对话 DOM。
const queues = new Map<string, TaskMessageQueue>();
const openFile = (path: string) => window.fsAPI?.openPath?.(path);

// 配置卡片可能出现在主对话或应用内的对话中。
export function openAutomationConfig(event: MouseEvent) {
    const button = (event.target as Element)?.closest?.<HTMLButtonElement>('task-view button[data-automation-config]');
    const automationId = button?.dataset.automationConfig;
    if (!automationId) return;
    const api: { openApplication(bundle: string, options: { automationId: string }): void } = window.globalControlAPI;
    api.openApplication('todomgr', { automationId });
}

type Composer = HTMLElement & { setText(value: string): void; clearAttachedFilePaths(): void };

const creationInput = {
    compact: '',
    'hide-search': '',
    'hide-goal': '',
    'hide-disclaimer': '',
    'disable-fork': 'renderer.slash.noAutomationFork'
};

export function openCreation(host: HTMLElement, taskName: string, draft: string, failed: () => void) {
    host.hidden = false;
    if (host.firstElementChild) return host.querySelector<HTMLElement>('agent-input')?.focus();
    const input = document.createElement('agent-input') as Composer;
    input.className = 'block p-3';
    for (const [key, value] of Object.entries(creationInput)) input.setAttribute(key, value);
    host.append(input);
    input.setText(draft);
    input.focus();
    // AgentInput 加载完模型后会替换 textarea，恢复焦点。
    const ready = new window.MutationObserver(() => {
        ready.disconnect();
        if (document.activeElement === document.body) input.focus();
    });
    ready.observe(input, { childList: true });
    input.addEventListener('submit', (event: Event) => {
        const { detail, respondWith } = event as CustomEvent & { respondWith(result: Promise<boolean>): void };
        if (!input.isConnected || host.inert) return;
        respondWith(send(detail));
    });

    async function send(detail: { message: string; submissionId: string; selectedExecutionNodeId?: string }) {
        host.inert = true;
        try {
            let id!: string;
            const request = { ...detail, message: '/manage-global-todos ' + detail.message };
            await submitTaskInput(async () => {
                id = await window.taskManagerAPI.createTask({
                    internal: true,
                    taskName,
                    creationId: detail.submissionId,
                    selectedExecutionNodeId: detail.selectedExecutionNodeId
                });
                await window.applicationAPI.callMainWorld('registerCreationNotifications', id);
                return id;
            }, request);
            const view = document.createElement('task-view');
            view.setAttribute('task_id', id);
            view.setAttribute('embedded', '');
            view.className = 'block h-full min-h-0';
            Object.assign(view, {
                allowFork: false,
                inputAttributes: { ...creationInput, 'placeholder-key': 'renderer.automation' }
            });
            input.setText('');
            input.clearAttachedFilePaths();
            host.replaceChildren(view);
            return true;
        } catch {
            failed();
            return false;
        } finally {
            host.inert = false;
            if (host.hidden && input.isConnected) discardCreation(host);
        }
    }
}

export function discardCreation(host: HTMLElement) {
    host.hidden = true;
    if (host.inert) return;
    const view = host.querySelector<HTMLElement & { task_status: string; hasQueuedMessages?(): boolean }>('task-view');
    // 运行期间关闭只隐藏，保留权限确认、队列和后台返回的结果，直到用户看完再关闭。
    if (view && (!['stopped', 'failed'].includes(view.task_status) || view.hasQueuedMessages?.())) return;
    const input = host.querySelector<Composer>('agent-input');
    input?.setText('');
    input?.clearAttachedFilePaths();
    host.replaceChildren();
    const id = view?.getAttribute('task_id');
    if (id) void window.taskManagerAPI.removeTask(id).catch(console.warn);
}

export function conversationOptions(run: Pick<Run, 'id' | 'automationId'>) {
    return {
        submissionContext: { automationRunId: run.id },
        queueStore: queues,
        formatAssistantParts: automationOutputParts,
        allowFork: false,
        hostHandlesLoadError: true,
        fileTarget: { openFilePreview: openFile, openFileInEditor: openFile },
        fullWidthDock: true,
        inputAttributes: {
            'hide-disclaimer': '',
            'hide-goal': '',
            compact: '',
            'resume-draft': '',
            'disable-fork': 'renderer.slash.noAutomationFork',
            'placeholder-key': 'renderer.automation'
        }
    };
}

function automationOutputParts(parts: AssistantMessagePart[], messages: ChatMessage[], messageId: string) {
    const index = messages.findIndex((m) => m.role === 'assistant' && m.message_id === messageId);
    // 合并显示内部续答时，只替换链尾的正文，保留过程和原始片段索引。
    const message = messages[index];
    const content = message?.role === 'assistant' ? message.content : parts;
    const { start, text } = finalAnswer(content);
    const body = index >= 0 && isFirstAutomationTurn(messages, index) ? automationAnswerBody(text) : text;
    const offset = parts.length - content.length;
    const last = parts.findLastIndex((p) => p?.type === 'text');
    const part = parts[last];
    if (!text || (part?.type === 'text' && body === part.text && text === body)) return parts;
    return parts.map((p, i) =>
        i < offset + start || p?.type !== 'text' ? p : { type: 'text' as const, text: i === last ? body : '' }
    );
}

export function clearTaskInput(taskId: string): void {
    queues.delete(taskId);
    clearTaskDraft(taskId);
}

/** 旧版按期次保存。仅在会话没有草稿时迁入，已删除期次只移除旧键。 */
export function retireRunDraft(runId: string, taskId?: string): void {
    const key = 'opendesk:run-draft:' + runId;
    try {
        const storage = localStorage;
        const draft = taskId && storage.getItem(key);
        const current = 'opendesk:task-draft:' + taskId;
        if (taskId && draft && !storage.getItem(current)) storage.setItem(current, draft);
        if (draft || !taskId) storage.removeItem(key);
    } catch {
        // 配额不足时保留旧草稿。
    }
}
