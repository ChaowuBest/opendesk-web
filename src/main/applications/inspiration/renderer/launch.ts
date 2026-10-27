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

import type { InspirationLaunchRequest, PreparedInspirationDraft } from '../contracts.js';
import { createInspirationTranslator } from '../locale/renderer.js';

interface DraftInput extends HTMLElement {
    taskId?: string;
    isRunning?: boolean;
    _taskLoadingLocked?: boolean;
    attachedFilePaths: string[];
    attachedImages: Array<{ dataUrl: string; name: string }>;
    render(): void;
    getCurrentText(): string;
    setText(value: string): void;
    attachFilePaths(paths: string[]): Promise<boolean>;
    getUnsupportedFilePaths(paths: string[]): Promise<string[]>;
    _saveDraftNow(): void;
}

function mergeText(current: string, addition: string): string {
    return current.trim() ? `${current}\n\n${addition}` : addition;
}

function containsFileReference(message: string, filePath: string): boolean {
    const text = message.replace(/\\/g, '/');
    const reference = filePath.replace(/\\/g, '/');
    if (!reference) return false;
    for (
        let offset = text.indexOf(reference);
        offset >= 0;
        offset = text.indexOf(reference, offset + reference.length)
    ) {
        const following = text[offset + reference.length];
        if (following === undefined || /[\s"'`)\]}>;,]/.test(following)) return true;
    }
    return false;
}

type TaskView = HTMLElement & {
    task_status?: string;
    _reloading?: boolean;
    openFileInSidebar?: (path: string) => Promise<void>;
};
type Translator = ReturnType<typeof createInspirationTranslator>;

function waitForInput(root: Element, t: Translator, taskId?: string): Promise<DraftInput> {
    const find = () => {
        const input = root.querySelector<DraftInput>('agent-input');
        return input?.isConnected && (!taskId || input.taskId === taskId) && !input._taskLoadingLocked ? input : null;
    };
    if (find()) return Promise.resolve(find()!);
    return new Promise((resolve, reject) => {
        const check = () => {
            const input = find();
            if (input) {
                cleanup();
                resolve(input);
            }
        };
        const observer = new MutationObserver(check);
        const cleanup = () => {
            observer.disconnect();
            clearTimeout(timeout);
            root.removeEventListener('task-view-content-ready', check);
        };
        const timeout = setTimeout(() => {
            cleanup();
            reject(new Error(t('renderer.inspiration.errorDraft')));
        }, 10000);
        root.addEventListener('task-view-content-ready', check);
        observer.observe(root, { childList: true, subtree: true });
    });
}

const DELIVERY_KEY = 'opendesk:inspiration-deliveries';
const PREVIEW_KEY = 'opendesk:inspiration-previews';
const HOME_PREVIEW_KEY = 'opendesk:inspiration-home-previews';
const HOME_RUNS_KEY = 'opendesk:inspiration-home-runs';

function readStored(key: string): unknown {
    try {
        return JSON.parse(localStorage.getItem(key) || 'null');
    } catch {
        return null;
    }
}

function writeStored(key: string, value: unknown): void {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Current-session delivery and preview still work without local storage.
    }
}

function storedStrings(key: string): string[] {
    const value = readStored(key);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(-200) : [];
}

const deliveries = new Set(storedStrings(DELIVERY_KEY));
const homePreviews = new Set(storedStrings(HOME_PREVIEW_KEY));
const homeRuns = new Set(storedStrings(HOME_RUNS_KEY));
const launches = new Map<string, Promise<void>>();

export function isLocalInspirationDraft(detail: { message?: string; attachedFilePaths?: string[] }): boolean {
    const message = (detail.message || '').replace(/\\/g, '/');
    const paths = (detail.attachedFilePaths || []).map((item) => item.replace(/\\/g, '/'));
    for (const workspace of homeRuns) {
        const root = workspace.replace(/\\/g, '/').replace(/\/$/, '');
        if (paths.some((item) => item === root || item.startsWith(`${root}/`))) return true;
        const offset = message.indexOf(root);
        const following = message[offset + root.length];
        if (offset >= 0 && (following === undefined || /[\s/"')]/.test(following))) return true;
    }
    return false;
}

export async function appendInspirationDraft(
    input: DraftInput,
    draft: PreparedInspirationDraft,
    deliveryId?: string,
    t = createInspirationTranslator()
): Promise<void> {
    return applyInspirationDraft(input, draft, deliveryId, t, false);
}

export async function replaceInspirationDraft(
    input: DraftInput,
    draft: PreparedInspirationDraft,
    deliveryId?: string,
    t = createInspirationTranslator()
): Promise<void> {
    return applyInspirationDraft(input, draft, deliveryId, t, true);
}

async function applyInspirationDraft(
    input: DraftInput,
    draft: PreparedInspirationDraft,
    deliveryId: string | undefined,
    t: Translator,
    replace: boolean
): Promise<void> {
    if (deliveryId && deliveries.has(deliveryId)) return;
    const references = new Set(await input.getUnsupportedFilePaths(draft.filePaths));
    const attachments = draft.filePaths.filter((filePath) => !references.has(filePath));
    if (!input.isConnected || input.isRunning || input._taskLoadingLocked) {
        throw new Error(t('renderer.inspiration.errorDraft'));
    }
    const previous = replace
        ? {
              text: input.getCurrentText(),
              filePaths: [...input.attachedFilePaths],
              images: [...input.attachedImages]
          }
        : undefined;
    try {
        if (attachments.length > 0 && !(await input.attachFilePaths(attachments))) {
            throw new Error(t('renderer.inspiration.errorDraft'));
        }
        if (!input.isConnected || input.isRunning || input._taskLoadingLocked) {
            throw new Error(t('renderer.inspiration.errorDraft'));
        }
        // Commit the replacement only after attachment validation succeeds. This
        // clears stale files and images along with the old unsent text.
        if (replace) {
            input.attachedFilePaths = [...new Set(attachments)];
            input.attachedImages = [];
            input.render();
        }
        // Like a file drop in AgentInput, files outside its attachment formats remain
        // text references. They still use the task's normal file-access permissions.
        const text = replace ? draft.prompt : mergeText(input.getCurrentText(), draft.prompt);
        const missingReferences = [...references].filter((filePath) => !containsFileReference(text, filePath));
        input.setText([text, ...missingReferences].join('\n\n'));
        input._saveDraftNow();
    } catch (error) {
        if (previous) {
            input.attachedFilePaths = previous.filePaths;
            input.attachedImages = previous.images;
            input.render();
            input.setText(previous.text);
            input._saveDraftNow();
        }
        throw error;
    }
    if (deliveryId) {
        deliveries.add(deliveryId);
        writeStored(DELIVERY_KEY, [...deliveries].slice(-200));
    }
    input.focus();
}

export async function launchInspiration(request: InspirationLaunchRequest): Promise<void> {
    const active = launches.get(request.requestId);
    if (active) return active;
    const pending = launchOnce(request);
    launches.set(request.requestId, pending);
    try {
        await pending;
    } finally {
        launches.delete(request.requestId);
    }
}

async function launchOnce(request: InspirationLaunchRequest): Promise<void> {
    const originalPage = document.querySelector('inspiration-page');
    const setting = await window.settingAPI?.loadSettingObject?.().catch(() => undefined);
    const t = createInspirationTranslator(setting);
    if (!window.inspirationAPI) throw new Error(t('renderer.inspiration.errorUnavailable'));
    let draft: PreparedInspirationDraft;
    try {
        draft = await window.inspirationAPI.prepare(request);
    } catch (error) {
        const code = (error as { code?: string }).code;
        const key = code ? `renderer.inspiration.error.${code}` : 'renderer.inspiration.errorPrepare';
        const translated = t(key);
        throw Object.assign(new Error(translated === key ? t('renderer.inspiration.errorPrepare') : translated), {
            code
        });
    }
    const navigation = (window as any).globalControlAPI;
    try {
        if (request.action === 'chat') {
            navigation.openHomePage(true);
            const home = document.querySelector('home-page');
            if (!home) throw new Error(t('renderer.inspiration.errorDraft'));
            const input = await waitForInput(home, t);
            await replaceInspirationDraft(input, draft, `${request.requestId}:home`, t);
            homeRuns.add(draft.workspace);
            writeStored(HOME_RUNS_KEY, [...homeRuns].slice(-200));
            input.setAttribute('data-inspiration-local-only', '');
            input.dispatchEvent(new CustomEvent('inspiration-draft-prepared', { bubbles: true }));
            homePreviews.clear();
            if (draft.previewPath) homePreviews.add(draft.previewPath);
            writeStored(HOME_PREVIEW_KEY, [...homePreviews]);
            return;
        }
        if (!draft.taskId) throw new Error(t('renderer.inspiration.errorDraft'));
        await navigation.openTask(draft.taskId);
        const taskView = findTaskView(draft.taskId);
        if (!taskView) throw new Error(t('renderer.inspiration.errorDraft'));
        await appendInspirationDraft(
            await waitForInput(taskView, t, draft.taskId),
            draft,
            `${request.requestId}:${draft.taskId}`,
            t
        );
        if (draft.previewPath) rememberTemplatePreview(draft.taskId, draft.previewPath);
    } catch {
        if (originalPage && !originalPage.isConnected) navigation.openInspiration(originalPage);
        throw new Error(t('renderer.inspiration.errorDraft'));
    }
}

interface PendingPreview {
    path: string;
    running: boolean;
    ready: boolean;
    opening?: boolean;
}
const previews = new Map<string, PendingPreview>();
const savedPreviews = readStored(PREVIEW_KEY);
if (Array.isArray(savedPreviews)) {
    for (const entry of savedPreviews.slice(-200)) {
        if (typeof entry?.taskId === 'string' && typeof entry.path === 'string') {
            previews.set(entry.taskId, {
                path: entry.path,
                running: entry.running === true,
                ready: entry.ready === true
            });
        }
    }
}

function persistPreviews(): void {
    writeStored(
        PREVIEW_KEY,
        [...previews].slice(-200).map(([taskId, item]) => ({
            taskId,
            path: item.path,
            running: item.running,
            ready: item.ready
        }))
    );
}

function findTaskView(taskId: string): TaskView | undefined {
    return [...document.querySelectorAll<TaskView>('task-view')].find(
        (item) => item.getAttribute('task_id') === taskId
    );
}

function rememberTemplatePreview(taskId: string, previewPath: string): void {
    if (previews.get(taskId)?.path === previewPath) return;
    previews.set(taskId, { path: previewPath, running: false, ready: false });
    persistPreviews();
}

async function openReadyPreview(taskId: string): Promise<void> {
    const preview = previews.get(taskId);
    const view = findTaskView(taskId);
    if (
        !preview?.ready ||
        preview.opening ||
        !view?.openFileInSidebar ||
        view._reloading ||
        view.hasAttribute('data-background') ||
        view.getClientRects().length === 0
    )
        return;
    preview.opening = true;
    try {
        const exists = await window.fsAPI?.fileExists?.(preview.path);
        if (
            !preview.ready ||
            !view.isConnected ||
            view._reloading ||
            view.task_status === 'running' ||
            view.hasAttribute('data-background') ||
            view.getClientRects().length === 0
        )
            return;
        if (exists !== false) await view.openFileInSidebar(preview.path);
        previews.delete(taskId);
        persistPreviews();
    } catch {
        // Leave it pending: the next visible task update may retry the normal preview.
    } finally {
        preview.opening = false;
    }
}

function observeTaskStatus(taskId: string, status?: string): void {
    const preview = previews.get(taskId);
    if (!preview) return;
    if (status === 'running') {
        preview.running = true;
        preview.ready = false;
    }
    // stopped is the normal settled status; waiting is the initial/approval state.
    // This opens the current file, which can also contain work from an interrupted turn.
    if (preview.running && status === 'stopped') preview.ready = true;
    if (status === 'failed') preview.ready = false;
    persistPreviews();
    void openReadyPreview(taskId);
}

// Use task lifecycle events rather than polling. Background completion never steals
// focus; its preview opens when the task's existing view next becomes visible.
if (typeof document !== 'undefined') {
    document.addEventListener('task-list-updated', (event) => {
        const tasks = (event as CustomEvent).detail;
        if (!Array.isArray(tasks)) return;
        for (const taskId of previews.keys()) {
            const task = tasks.find((item) => item.task_id === taskId);
            if (task) observeTaskStatus(taskId, task.task_status);
        }
    });
    document.addEventListener('task-status-changed', (event) => {
        const detail = (event as CustomEvent).detail;
        if (detail?.taskId) observeTaskStatus(detail.taskId, detail.status);
    });
    // TaskView emits this without bubbling. Capture also covers switching back to
    // a cached view and restoring a view after the renderer restarts.
    document.addEventListener(
        'task-view-content-ready',
        (event) => {
            const view = event.target as TaskView;
            const taskId = view.getAttribute('task_id');
            if (taskId) observeTaskStatus(taskId, view.task_status);
        },
        true
    );
    document.addEventListener('home-task-created', (event) => {
        const detail = (event as CustomEvent).detail;
        if (typeof detail?.taskId !== 'string' || !Array.isArray(detail.filePaths)) return;
        const previewPath = [...homePreviews].find(
            (item) =>
                detail.filePaths.includes(item) ||
                (typeof detail.message === 'string' && containsFileReference(detail.message, item))
        );
        if (!previewPath) return;
        rememberTemplatePreview(detail.taskId, previewPath);
        homePreviews.delete(previewPath);
        writeStored(HOME_PREVIEW_KEY, [...homePreviews]);
    });
}
