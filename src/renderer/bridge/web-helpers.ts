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

import type { ChannelEnvelope } from './types.js';

export const WEB_DOWNLOAD_PREFIX = 'web-download://';

export interface UploadedAttachmentsResult {
    filePaths: string[];
    images: Array<{ name: string; dataUrl: string }>;
    failedImageNames: string[];
}

function stripControlChars(input: string): string {
    return Array.from(input)
        .filter((ch) => ch.charCodeAt(0) >= 0x20)
        .join('');
}

export function sanitizeDownloadFilename(rawName: unknown, fallback = 'download.txt'): string {
    if (typeof rawName !== 'string' || !rawName.trim()) {
        return fallback;
    }
    const stripped = rawName.startsWith(WEB_DOWNLOAD_PREFIX) ? rawName.slice(WEB_DOWNLOAD_PREFIX.length) : rawName;
    const normalized = stripped.replace(/\\/g, '/');
    const base = normalized.slice(normalized.lastIndexOf('/') + 1);
    const sanitized = stripControlChars(base)
        .replace(/[<>:"/\\|?*]+/g, '_')
        .trim();
    if (!sanitized || sanitized === '.' || sanitized === '..') {
        return fallback;
    }
    return sanitized;
}

export function triggerBrowserDownload(
    filename: string,
    content: string | Blob,
    mimeType = 'application/octet-stream'
): void {
    const doc = globalThis.document;
    if (!doc) return;
    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = doc.createElement('a');
    anchor.href = url;
    anchor.download = sanitizeDownloadFilename(filename, 'download.txt');
    anchor.style.display = 'none';
    doc.body?.appendChild(anchor);
    try {
        anchor.click();
    } finally {
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}

export function pickBrowserFiles(options: { multiple?: boolean; accept?: string } = {}): Promise<File[]> {
    const doc = globalThis.document;
    if (!doc || !doc.body) {
        return Promise.resolve([]);
    }

    return new Promise<File[]>((resolve) => {
        const input = doc.createElement('input');
        input.type = 'file';
        input.multiple = options.multiple !== false;
        if (options.accept) {
            input.accept = options.accept;
        }
        input.style.display = 'none';

        let settled = false;
        let focusTimer: ReturnType<typeof setTimeout> | undefined;

        const supportsNativeCancel = 'oncancel' in input;

        const finish = (files: File[]) => {
            if (settled) return;
            settled = true;
            if (focusTimer !== undefined) {
                clearTimeout(focusTimer);
                focusTimer = undefined;
            }
            if (!supportsNativeCancel) {
                globalThis.window?.removeEventListener?.('focus', handleWindowFocus);
            }
            input.remove();
            resolve(files);
        };

        const handleWindowFocus = () => {
            focusTimer = setTimeout(() => {
                finish(Array.from(input.files ?? []));
            }, 1000);
        };

        input.addEventListener('change', () => {
            finish(Array.from(input.files ?? []));
        });
        input.addEventListener('cancel', () => {
            finish([]);
        });

        doc.body.appendChild(input);
        if (!supportsNativeCancel) {
            globalThis.window?.addEventListener?.('focus', handleWindowFocus, { once: true });
        }
        input.click();
    });
}

export async function uploadBrowserFiles(
    files: File[],
    options: { mode?: 'files' | 'chat-attachments'; uploadUrl?: string } = {}
): Promise<UploadedAttachmentsResult> {
    if (files.length === 0) {
        return { filePaths: [], images: [], failedImageNames: [] };
    }

    const mode = options.mode === 'chat-attachments' ? 'chat-attachments' : 'files';
    const baseUrl = options.uploadUrl ?? '/api/uploads';
    const separator = baseUrl.includes('?') ? '&' : '?';
    const targetUrl = `${baseUrl}${separator}mode=${encodeURIComponent(mode)}`;

    const formData = new FormData();
    for (const file of files) {
        formData.append('files', file, file.name);
    }

    const response = await fetch(targetUrl, {
        method: 'POST',
        body: formData
    });
    const payload = (await response.json().catch(() => null)) as ChannelEnvelope<UploadedAttachmentsResult> | null;
    if (!response.ok || !payload || payload.status !== 'ok' || !payload.data) {
        throw new Error(payload?.message || `Upload failed with status ${response.status}`);
    }
    return payload.data;
}

export async function readBrowserClipboardText(): Promise<string> {
    try {
        return (await globalThis.navigator?.clipboard?.readText?.()) ?? '';
    } catch {
        return '';
    }
}

export async function writeBrowserClipboardText(text: string): Promise<void> {
    if (typeof text !== 'string') return;
    try {
        if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(text);
            return;
        }
    } catch {
        // fallback below when clipboard API is blocked or unavailable on non-HTTPS origin
    }

    const doc = globalThis.document;
    if (!doc?.body || typeof doc.execCommand !== 'function') return;
    const textarea = doc.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    doc.body.appendChild(textarea);
    try {
        textarea.select();
        doc.execCommand('copy');
    } catch {
        // ignore fallback copy failures
    } finally {
        textarea.remove();
    }
}

export async function openWebDirectoryPicker(defaultPath?: string): Promise<string | null> {
    const doc = globalThis.document;
    if (!doc || doc.querySelector('.od-ws-picker-overlay')) {
        return null;
    }
    const { showWorkspacePicker } = await import('../components/workspacePicker.js');
    return showWorkspacePicker({
        initialWorkspace: defaultPath
    });
}

export function showFallbackWebToast(title: string, message: string): void {
    const doc = globalThis.document;
    if (!doc?.body) return;

    const toast = doc.createElement('div');
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.style.position = 'fixed';
    toast.style.top = '16px';
    toast.style.right = '16px';
    toast.style.zIndex = '99999';
    toast.style.maxWidth = '360px';
    toast.style.padding = '12px 16px';
    toast.style.borderRadius = '14px';
    toast.style.background = 'var(--od-bg-elevated, #ffffff)';
    toast.style.color = 'var(--od-text, #1c1917)';
    toast.style.border = '1px solid var(--od-border, rgba(0, 0, 0, 0.1))';
    toast.style.boxShadow = '0 10px 30px rgba(0, 0, 0, 0.12)';
    toast.style.fontFamily = 'inherit';

    const titleEl = doc.createElement('div');
    titleEl.style.fontSize = '13px';
    titleEl.style.fontWeight = '600';
    titleEl.style.marginBottom = '4px';
    titleEl.textContent = title;

    const bodyEl = doc.createElement('div');
    bodyEl.style.fontSize = '12.5px';
    bodyEl.style.lineHeight = '1.45';
    bodyEl.style.opacity = '0.88';
    bodyEl.textContent = message;

    toast.appendChild(titleEl);
    toast.appendChild(bodyEl);
    doc.body.appendChild(toast);

    setTimeout(() => {
        toast.remove();
    }, 4000);
}
