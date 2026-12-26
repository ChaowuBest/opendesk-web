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
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { t } from '../../../../locale/index.js';
import { zstdLoader } from '../../../loader/zstd.js';
import { type TaskJson, TaskTransferError } from '../../task-bundle.js';

type Row = Record<string, any>;
type Boundary = { index: number; number: number };
type Event = { payload: Row; timestamp: string; part?: Row; placeholder?: Row; outputs: Event[] };

/** zstd 解压能力按需获取：运行时缺失该能力只让 .zst 会话读取失败，不影响主进程启动。 */
async function zstdDecoder() {
    try {
        return (await zstdLoader.ensure()).createZstdDecompress();
    } catch (error) {
        throw new TaskTransferError('zstdUnsupported', error);
    }
}

async function* records(file: string, stopAt?: number) {
    // 先拿到解压能力再开文件流：能力缺失时不应留下未消费的读取流。
    const decoder = file.endsWith('.zst') ? await zstdDecoder() : undefined;
    const input = fs.createReadStream(file);
    let stream: Readable = input;
    if (decoder) {
        stream = decoder;
        input.on('error', (error) => stream.destroy(error));
        input.pipe(decoder);
    }
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    let last;
    try {
        for await (const line of lines) {
            if (!line.trim()) continue;
            const row = JSON.parse(line);
            if (stopAt != null && !Number.isInteger(row.ordinal)) throw new Error('Missing ordinal in ' + file);
            if (stopAt != null && row.ordinal >= stopAt) break;
            last = row.ordinal;
            yield row;
        }
        if (stopAt != null && last !== stopAt - 1) throw new Error('Incomplete history prefix: ' + file);
    } finally {
        lines.close();
        stream.destroy();
        input.destroy();
    }
}

export async function header(file: string) {
    for await (const row of records(file)) {
        if (row.type !== 'session_meta') break;
        return row;
    }
    throw new Error('Missing session_meta: ' + file);
}

async function pageIndex(file: string) {
    let dir = path.dirname(file);
    while (!['sessions', 'archived_sessions'].includes(path.basename(dir))) {
        if (path.dirname(dir) === dir) return new Map<string, string>();
        dir = path.dirname(dir);
    }
    const pages = new Map<string, string>();
    for (const folder of ['sessions', 'archived_sessions']) {
        const root = path.join(path.dirname(dir), folder);
        if (!fs.existsSync(root)) continue;
        for (const name of await fs.promises.readdir(root, { recursive: true })) {
            const match = path
                .basename(name)
                .match(/^rollout-.*?([0-9a-f-]{36})(?:_([0-9a-f-]{36}))?\.jsonl(?:\.zst)?$/i);
            if (match) pages.set(match[2] || match[1], path.join(root, name));
        }
    }
    return pages;
}

export async function readCodexSession(source: string): Promise<TaskJson> {
    let current: string | undefined = source;
    let pages: Map<string, string> | undefined;
    const chain: { file: string; stopAt?: number; id: string }[] = [];
    let stopAt: number | undefined;
    let project: string | undefined;
    while (current) {
        if (chain.some((page) => page.file === current)) throw new Error('Cyclic history: ' + current);
        const row = await header(current);
        project ??= row.payload.cwd;
        chain.unshift({ file: current, stopAt, id: row.payload.id });
        const base = row.payload.history_base;
        if (!base || base.end_ordinal_exclusive === 0) break;
        pages ??= await pageIndex(source);
        current = pages.get(base.thread_id);
        stopAt = base.end_ordinal_exclusive;
        if (!current || !Number.isInteger(stopAt) || stopAt !== row.ordinal) {
            throw new TaskTransferError('missingPage');
        }
    }

    const messages: Row[] = [];
    const toolEvents: Event[] = [];
    let boundary: Boundary | undefined;
    let turnStart = 0;
    const turns: { turnStart: number; boundary?: Boundary; eventStart: number }[] = [];
    function redact(text: string) {
        return text.replace(
            /\bsk-[a-zA-Z0-9_-]{24,}|\bBearer [a-zA-Z0-9_.-]{20,}|-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/gi,
            () => {
                return '[redacted]';
            }
        );
    }

    function imageUrl(part: Row) {
        const url = part.image_url?.url ?? part.image_url;
        if (typeof url !== 'string' || !/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(url)) {
            throw new Error('Expected an embedded image in the source session');
        }
        return url;
    }

    function escapeHtml(s: string) {
        return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    }

    function preview(text: string, limit: number) {
        return text.length > limit ? text.slice(0, limit) + '…' : text;
    }

    // Full history uses args_string and result. The brief view only reads args_object.
    function briefArgs(args: string) {
        return args.length <= 120 ? JSON.parse(args) : { preview: preview(args, 96) };
    }

    function renderRecord(label: string, detail: string, images: Row[] = []) {
        return (
            '<details><summary>' +
            escapeHtml(label) +
            '</summary><pre>' +
            escapeHtml(detail) +
            '</pre>' +
            images.map((img) => '<img style="max-width:100%" src="' + img.image_url + '">').join('') +
            '</details>'
        );
    }

    function toolArgs(p: Row) {
        if (p.type === 'custom_tool_call') return { input: p.input ?? '' };
        if (typeof p.arguments === 'object' && p.arguments) return p.arguments;
        try {
            const args = JSON.parse(p.arguments);
            if (args && typeof args === 'object' && !Array.isArray(args)) return args;
        } catch {
            // Keep incomplete calls visible, with valid JSON for the OpenDesk model adapter.
        }
        return { input: p.arguments ?? '' };
    }

    function restoreTools() {
        const calls = new Map<string, Event>();
        for (const event of toolEvents) {
            if (event.part) {
                calls.set(event.payload.call_id, event);

                continue;
            }

            const source = calls.get(event.payload.call_id);
            if (source) source.outputs.push(event);
            else {
                const e = event.payload;
                const output = typeof e.output === 'string' ? e.output : JSON.stringify(e.output);
                Object.assign(event.placeholder!, {
                    type: 'text',
                    text: redact(t('taskTransfer.codexEvent', { name: e.name || e.call_id }) + '\n' + output),
                    codex: { call_id: e.call_id, timestamp: event.timestamp }
                });
            }
        }
        for (const message of messages) message.content = message.content.filter((part: Row) => part.type);
        for (const { payload: p, part, outputs, timestamp } of toolEvents) {
            if (!part) continue;
            const args = redact(JSON.stringify(toolArgs(p)));
            const images: Row[] = [];
            const results = outputs.map(({ payload }) => {
                const parts = Array.isArray(payload.output) ? payload.output : [payload.output];
                return parts
                    .map((item: any) => {
                        if (item?.type === 'input_image') {
                            images.push({ image_url: imageUrl(item) });
                            return t('taskTransfer.codexImage', { number: images.length });
                        }
                        if (typeof item === 'string') return item;
                        return item?.text ?? JSON.stringify(item) ?? '';
                    })
                    .join('\n');
            });

            const redactedResults = results.map(redact);
            const result = outputs.length ? redactedResults.join('\n\n') : t('taskTransfer.codexMissing');
            const failed =
                !outputs.length ||
                ['failed', 'error', 'incomplete'].includes(p.status) ||
                outputs.some((e) => e.payload.is_error || e.payload.status === 'failed');
            const name = 'codex_' + (p.name || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 58);
            const tc: Row = {
                index: 0,
                id: p.call_id,
                tool_name: name,
                args_string: args,
                args_object: briefArgs(args),
                status: failed ? 'error' : 'success',
                result,
                codex: {
                    timestamp,
                    type: p.type,
                    name: p.name,
                    status: p.status,
                    returns: outputs.map((e, i) => ({ timestamp: e.timestamp, length: redactedResults[i].length }))
                }
            };
            if (images.length) tc.result_object = { type: 'image', images };
            // OpenDesk sends frozen HTML, not the raw args and result, to its process view.
            const label = failed ? name + ' · ' + t('taskTransfer.codexFailed') : name;
            tc.rendered = renderRecord(label, preview(args, 160) + '\n' + preview(result, 240), images);
            part.toolcalls.push(tc);
        }
    }

    function executionDetail(event: Row, timestamp: string) {
        const item = event.item;
        const command = item.type === 'CommandExecution';
        const args = command ? { command: item.command, cwd: item.cwd } : { paths: Object.keys(item.changes ?? {}) };
        const argsString = redact(JSON.stringify(args));
        const argsObject = JSON.parse(argsString);
        const output = command
            ? { exit_code: item.exit_code, duration: item.duration, output: item.aggregated_output }
            : { changes: item.changes, stdout: item.stdout, stderr: item.stderr };
        const result = redact(JSON.stringify(output));
        const failed = item.status !== 'completed' || (command && item.exit_code != null && item.exit_code !== 0);
        const label = command ? t('taskTransfer.codexCommand') : t('taskTransfer.codexChange');
        const detail = command ? argsObject.command : argsObject.paths;
        const title = Array.isArray(detail) ? detail.join(' ') : String(detail ?? '');
        const status =
            command && item.exit_code != null ? ' · ' + t('taskTransfer.codexExit', { code: item.exit_code }) : '';
        const display = command ? String(argsObject.cwd ?? '') + '\n' : '';
        const tc = {
            index: 0,
            id: 'event_' + (item.id || [timestamp, messages.length, messages.at(-1)?.content.length].join('_')),
            tool_name: command ? 'codex_command_execution' : 'codex_file_change',
            args_string: argsString,
            args_object: briefArgs(argsString),
            result,
            status: failed ? 'error' : 'success',
            codex: {
                type: item.type,
                id: item.id,
                timestamp,
                turn_id: event.turn_id,
                started_at_ms: event.started_at_ms,
                completed_at_ms: event.completed_at_ms,
                status: item.status,
                process_id: item.process_id,
                source: item.source
            },
            rendered: renderRecord(label + status + ' · ' + preview(title, 96), display + preview(result, 160))
        };
        return { type: 'tool_call', toolcalls: [tc] };
    }

    function append(role: string, text: string, timestamp: string, extras: Row[] = []) {
        text = text.trim();
        if (!text && !extras.length) return;

        const content = text ? [{ type: 'text', text }, ...extras] : extras;
        const last = messages.at(-1);
        if (messages.length > turnStart && last?.role === role && boundary?.index !== messages.length) {
            last.content.push(...content);
            return;
        }
        messages.push({ role, message_id: randomUUID(), timestamp: Date.parse(timestamp), content });
    }

    function consume({ type, payload: p, timestamp }: Row) {
        if (type === 'event_msg' && p.type === 'task_started') {
            turnStart = messages.length;
            turns.push({ turnStart, boundary, eventStart: toolEvents.length });
        }
        if (type === 'event_msg' && p.type === 'thread_rolled_back' && p.num_turns > 0) {
            const original = turns.splice(-p.num_turns)[0];
            if (!original) throw new Error('Rollback has no matching turn');
            messages.length = turnStart = original.turnStart;
            toolEvents.length = original.eventStart;
            boundary = original.boundary;
        }
        if (type === 'compacted' && p.message?.trim()) {
            // OpenDesk removes older separators. Retain past summaries as searchable assistant messages.
            const summary = p.message.replace(
                /^Another language model started[\s\S]*?assist with your own analysis:\s*/,
                ''
            );
            const number = (boundary?.number ?? 0) + 1;
            const part = {
                type: 'text',
                text: t('taskTransfer.codexSummary', { number }) + '\n' + redact(summary),
                codex: { type: 'compacted', timestamp, number }
            };
            messages.push({
                role: 'assistant',
                message_id: randomUUID(),
                timestamp: Date.parse(timestamp),
                content: [part]
            });
            boundary = { index: messages.length, number };
            return;
        }
        if (
            type === 'event_msg' &&
            p.type === 'item_completed' &&
            (p.item?.type === 'CommandExecution' || p.item?.type === 'FileChange')
        ) {
            append('assistant', '', timestamp, [executionDetail(p, timestamp)]);
            return;
        }
        if (type !== 'response_item') return;
        if (p.type === 'reasoning') {
            // item_completed repeats these summaries. Keep one part per source item at its original position.
            const paragraphs = (p.summary ?? [])
                .filter((s: Row) => s.type === 'summary_text' && typeof s.text === 'string' && s.text.trim())
                .map((s: Row) => s.text);
            if (paragraphs.length) {
                append('assistant', '', timestamp, [
                    {
                        type: 'reasoning',
                        source: 'reasoning_content',
                        content: redact(paragraphs.join('\n\n')),
                        codex: { id: p.id, timestamp, summaryParts: paragraphs.length }
                    }
                ]);
            }
            return;
        }
        if (p.type === 'custom_tool_call' || p.type === 'function_call') {
            const part = { type: 'tool_call', toolcalls: [] };
            append('assistant', '', timestamp, [part]);
            toolEvents.push({ payload: p, timestamp, part, outputs: [] });
            return;
        }
        if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
            const placeholder = {};
            append('assistant', '', timestamp, [placeholder]);
            toolEvents.push({ payload: p, timestamp, placeholder, outputs: [] });
        }
        if (p.type === 'function_call_output' && p.name === 'send_message_to_thread' && typeof p.output === 'string') {
            const request = p.output.match(/^\s*<codex_delegation>[\s\S]*?<input>([\s\S]+?)<\/input>/);
            if (request) {
                append('user', redact(t('taskTransfer.codexDelegation') + '\n' + request[1]), timestamp);
            }
        }
        if (p.type !== 'message' || !['assistant', 'user'].includes(p.role)) return;
        let text = p.content
            .filter((part: Row) => ['input_text', 'output_text', 'text'].includes(part.type))
            .map((part: Row) => part.text)
            .join('\n')
            .trim();
        if (p.role === 'user') {
            text = text.replace(/^<external_browser_tabs>[\s\S]*?<\/external_browser_tabs>\s*/, '');
        }
        if (
            /^<(environment_context|codex_internal_context|turn_aborted|permissions instructions|skills_instructions|app-context)\b/.test(
                text
            )
        )
            return;
        if (text.startsWith('# AGENTS.md instructions for ')) return;
        const images =
            p.role === 'user'
                ? p.content
                      .filter((part: Row) => part.type === 'input_image')
                      .map((part: Row) => ({ type: 'image_url', image_url: { url: imageUrl(part) } }))
                : [];
        if (p.role === 'assistant' && p.phase === 'commentary' && text) {
            append('assistant', '', timestamp, [
                { type: 'text', text: redact(text), codex: { type: 'commentary', timestamp, id: p.id } }
            ]);
        } else {
            append(p.role, redact(text), timestamp, images);
        }
    }

    for (const page of chain) {
        for await (const row of records(page.file, page.stopAt)) consume(row);
    }
    if (!messages.length) throw new Error('No visible conversation found');
    restoreTools();
    if (boundary) boundary.index = messages.slice(0, boundary.index).filter((m) => m.content.length).length;
    for (let i = messages.length - 1; i >= 0; i--) {
        if (!messages[i].content.length) {
            messages.splice(i, 1);
            continue;
        }
        for (const part of messages[i].content) {
            const tc = part.toolcalls?.[0];
            const event = tc?.codex?.type;

            // Only the active tail needs a separate model-facing preview.
            if (
                (event === 'CommandExecution' || event === 'FileChange') &&
                i >= (boundary?.index ?? 0) &&
                tc.result.length > 600
            ) {
                tc.result_storage = {
                    result_id: randomUUID(),
                    original_chars: tc.result.length,
                    replacement_text: preview(tc.result, 600) + t('taskTransfer.codexMore')
                };
            }
        }
    }
    if (boundary) {
        boundary.index--;
        const last = messages[boundary.index].content[0];
        messages[boundary.index] = { role: 'compact_separator', summary: last.text.slice(last.text.indexOf('\n') + 1) };
    }

    const id = chain.at(-1)?.id;
    if (!id || !/^[a-zA-Z0-9_-]{1,110}$/.test(id) || !messages.length) throw new TaskTransferError('invalidTask');
    const question = messages.find((m) => m.role === 'user')?.content.find((p: Row) => p.type === 'text')?.text;
    return {
        task_id: 'codex_' + id,
        codexProject: project,
        codexPages: chain.length,
        task_name: question?.slice(0, 90) || path.basename(source),
        task_status: 'stopped',
        chat_context: { messages }
    };
}
