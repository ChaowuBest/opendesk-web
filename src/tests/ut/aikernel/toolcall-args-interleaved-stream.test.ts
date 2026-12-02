import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import {
    AssistantMessage,
    AssistantResponse,
    ChatContext,
    ToolCall,
    ToolCallMessagePart,
    Usage,
    UserMessage
} from '../../../main/aikernel/messages.js';
import { GlobalHooks } from '../../../main/aikernel/hooks.js';
import { LLM } from '../../../main/aikernel/llm.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { finalizeToolCallArgs, resolveStreamingToolCallsForTask } from '../../../main/aikernel/task/tool-resolver.js';
import { Setting, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';

/**
 * 并行交错流式（interleaved parallel tool calls）回归测试。
 *
 * 真实场景：模型一轮内并行发起多个工具调用，OpenAI 兼容网关把它们的参数分片交错下发，
 * 于是「新调用 id 到达」并不等于「上一个调用的参数已经输出完整」。
 *
 * 历史 bug：finalizeToolCallArgs 在流式途中（参数尚未收齐）把 jsonrepair 的补全结果写回
 * args_string，后续分片再拼接就得到 `"description":null", "timeout": 30000}` 这类
 * 在结构中间插入闭合符的串，永久无法解析——工具调用在 processToolCall 里直接抛错。
 */

const PARTIAL_ARGS = '{"command": "git diff --cached --stat", "description":';
const REST_ARGS = ' "查看暂存区变更统计", "timeout": 30000}';

describe('finalizeToolCallArgs: 流式途中不得写回 jsonrepair 补全结果', () => {
    test('commit=false 时保留原始分片，后续分片拼接后仍可解析', () => {
        const tc = new ToolCall(0, 'call_00_a', 'terminal-executePwsh', PARTIAL_ARGS);

        // 流式途中：参数尚未收齐，只解析不落盘
        expect(finalizeToolCallArgs(tc, false)).toBe(false);

        expect(tc.args_string).toBe(PARTIAL_ARGS);

        // 剩余分片到达并拼接
        tc.args_string += REST_ARGS;

        expect(() => JSON.parse(tc.args_string)).not.toThrow();
        expect(JSON.parse(tc.args_string)).toEqual({
            command: 'git diff --cached --stat',
            description: '查看暂存区变更统计',
            timeout: 30000
        });
    });

    test('缺省 commit 时仍允许把可修复的参数回写为合法 JSON', () => {
        // 尾逗号：JSON.parse 失败，jsonrepair 可修复
        const tc = new ToolCall(0, 'call_00_b', 'testTool', '{"path": "/a.txt",}');

        const ok = finalizeToolCallArgs(tc);

        expect(ok).toBe(true);
        expect(JSON.parse(tc.args_string)).toEqual({ path: '/a.txt' });
    });

    test('commit=false 也不会用补全出的假参数填充 args_object', () => {
        const tc = new ToolCall(0, 'call_00_c', 'terminal-executePwsh', PARTIAL_ARGS);

        finalizeToolCallArgs(tc, false);

        // 不允许出现 "description": null 这种模型从未输出过的参数
        expect(tc.args_object).toEqual({});
    });

    test('合法 JSON 在 commit=false 下照常解析 args_object', () => {
        const tc = new ToolCall(0, 'call_00_d', 'testTool', '{"path": "/a.txt"}');

        expect(finalizeToolCallArgs(tc, false)).toBe(true);

        expect(tc.args_object).toEqual({ path: '/a.txt' });
        expect(tc.args_string).toBe('{"path": "/a.txt"}');
    });

    test('commit=false 失败时不清空既有的 args_object', () => {
        const tc = new ToolCall(0, 'call_00_g', 'terminal-executePwsh', PARTIAL_ARGS);
        tc.args_object = { command: 'git diff --cached --stat' };

        finalizeToolCallArgs(tc, false);

        expect(tc.args_object).toEqual({ command: 'git diff --cached --stat' });
    });
});

describe('并行交错流式端到端：前序调用参数不会被污染', () => {
    test('call_01 的 id 到达时，call_00 未收齐的参数保持原样', () => {
        const message = new AssistantMessage();

        // 第 1 片：call_00 首次出现，参数只到一半
        const p1 = new ToolCallMessagePart();
        p1.push(new ToolCall(0, 'call_00_a', 'terminal-executePwsh', PARTIAL_ARGS));
        message.mergeChunk(new AssistantMessage([p1]));

        // 第 2 片：网关交错下发 call_01 的 id + call_00 的剩余参数 + call_01 的参数
        const p2 = new ToolCallMessagePart();
        p2.push(new ToolCall(1, 'call_01_b', 'filemgr-readFile', '{"file_path": "/a.txt"}'));
        message.mergeChunk(new AssistantMessage([p2]));

        const call00 = collectCall(message, 'call_00_a');
        const call01 = collectCall(message, 'call_01_b');
        expect(call00).toBeDefined();
        expect(call01).toBeDefined();

        // 此时 call_00 被判定「参数已收齐」，但实际还有分片在路上：
        // commit=false 的 finalize 不得改写它的 args_string
        finalizeToolCallArgs(call00!, false);
        expect(call00!.args_string).toBe(PARTIAL_ARGS);

        // call_00 的剩余分片到达
        const p3 = new ToolCallMessagePart();
        p3.push(new ToolCall(0, 'call_00_a', 'terminal-executePwsh', REST_ARGS));
        message.mergeChunk(new AssistantMessage([p3]));

        expect(() => JSON.parse(call00!.args_string)).not.toThrow();
        expect(JSON.parse(call00!.args_string)).toEqual({
            command: 'git diff --cached --stat',
            description: '查看暂存区变更统计',
            timeout: 30000
        });
    });
});

describe('resolveStreamingToolCallsForTask: 不写入补全出的假参数', () => {
    test('args_string 未收齐时保留上一次的 args_object', () => {
        const task = new TaskState(new TaskManagerState(), null);
        const tc = new ToolCall(0, 'call_00_e', 'terminal-executePwsh', PARTIAL_ARGS);
        tc.status = 'pending';

        const part = new ToolCallMessagePart();
        part.toolcalls.push(tc);
        const message = new AssistantMessage([part]);

        resolveStreamingToolCallsForTask(task, message);
        expect(tc.args_object).toEqual({});

        // 后续某次流式解析成功写入过真实参数后，不完整分片不得把它覆盖成假参数
        tc.args_object = { command: 'git diff --cached --stat' };
        resolveStreamingToolCallsForTask(task, message);
        expect(tc.args_object).toEqual({ command: 'git diff --cached --stat' });
    });

    test('args_string 已合法时正常解析 args_object', () => {
        const task = new TaskState(new TaskManagerState(), null);
        const tc = new ToolCall(0, 'call_00_f', 'testTool', '{"path": "/a.txt"}');
        tc.status = 'pending';

        const part = new ToolCallMessagePart();
        part.toolcalls.push(tc);
        const message = new AssistantMessage([part]);

        resolveStreamingToolCallsForTask(task, message);
        expect(tc.args_object).toEqual({ path: '/a.txt' });
    });
});

function collectCall(message: AssistantMessage, id: string): ToolCall | undefined {
    for (const part of message.content) {
        if (part.type !== 'tool_call') continue;
        const found = part.toolcalls.find((tc) => tc.id === id);
        if (found) return found;
    }
    return undefined;
}

describe('processCompletion 接线：交错流式下不破坏前序调用参数', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-interleaved-args-'));
        setCustomOpendeskDirectory(tempDir);
        Setting.clearCache();
        setPlatform(new TestPlatform());
        GlobalHooks.afterToolcallParseHooks = [];
        jest.spyOn(LLM, 'ask').mockResolvedValue('<taskname>test</taskname>');
    });

    afterEach(() => {
        jest.restoreAllMocks();
        Setting.clearCache();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('call_01 的 id 先到时，call_00 的参数不被补全结果污染，且两个调用都被校验一次', async () => {
        const task = createRunningTask();
        const validated: string[] = [];
        task.hooks.afterToolcallParse(({ toolCall }) => {
            validated.push(`${toolCall.id}|${toolCall.args_string}`);
            return { operation: 'finish' as const };
        });

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            // 第 1 片：call_00 的参数只输出到一半
            yield chunkOf([new ToolCall(0, 'call_00_a', 'terminal-executePwsh', PARTIAL_ARGS)]);
            // 第 2 片：网关交错下发 call_01（此时 call_00 的剩余分片还在路上）
            yield chunkOf([new ToolCall(1, 'call_01_b', 'filemgr-readFile', '{"file_path": "/a.txt"}')]);
            // 第 3 片：call_00 的剩余分片收尾——注意这一片不携带新 id
            yield chunkOf([new ToolCall(0, 'call_00_a', 'terminal-executePwsh', REST_ARGS)]);
            yield textChunk('done');
        });

        await task.processCompletion();

        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        const call00 = collectCall(assistant, 'call_00_a');
        expect(call00).toBeDefined();
        // 关键断言 1：交错分片拼完之后参数必须仍是完整合法 JSON（原 bug 的回归防线）
        expect(JSON.parse(call00!.args_string)).toEqual({
            command: 'git diff --cached --stat',
            description: '查看暂存区变更统计',
            timeout: 30000
        });

        // 关键断言 2：两个调用都必须被安全审查钩子看过，且各只一次。
        // 本用例下流式途中的触发点一次都没生效：第 2 片带新 id 时 lastExisting 是尚未收口的
        // call_00，校验被跳过；第 3 片是参数续传，不带新 id。于是两个调用全靠流结束时的
        // 补校验兜住——若只校验「最后一个」，call_00 就会完全绕开 afterToolcallParse（fail-open）。
        expect(validated).toEqual([
            'call_00_a|{"command": "git diff --cached --stat", "description": "查看暂存区变更统计", "timeout": 30000}',
            'call_01_b|{"file_path": "/a.txt"}'
        ]);
    });

    test('流结束补校验不会重新校验前几轮已执行的调用', async () => {
        const task = createRunningTask();
        // 同一 assistant message 上已有前一轮执行的调用（带副作用，status 已非 pending）
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        const historical = new ToolCall(0, 'call_prev_done', 'filemgr-writeFile', '{"path": "/done.txt"}');
        historical.status = 'success';
        const prevPart = new ToolCallMessagePart();
        prevPart.push(historical);
        assistant.mergeChunk(new AssistantMessage([prevPart]));

        const validated: string[] = [];
        task.hooks.afterToolcallParse(({ toolCall }) => {
            validated.push(toolCall.id);
            return { operation: 'finish' as const };
        });

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield chunkOf([new ToolCall(0, 'call_new_f', 'filemgr-readFile', '{"file_path": "/a.txt"}')]);
            yield textChunk('done');
        });

        await task.processCompletion();

        // 只校验本次请求新增的调用，历史调用不得被重新审查
        expect(validated).toEqual(['call_new_f']);
        // 历史调用必须原样留在消息里
        const remaining: string[] = [];
        for (const part of assistant.content) {
            if (part.type === 'tool_call') remaining.push(...part.toolcalls.map((tc) => tc.id));
        }
        expect(remaining).toContain('call_prev_done');
    });

    test('中途恰好合法的调用若随后继续追加分片，流结束仍会被规范化修复', async () => {
        const task = createRunningTask();
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            // c0 第一片恰好就是合法 JSON——此时它会被误判为「已收口」并通过钩子校验
            yield chunkOf([new ToolCall(0, 'call_00_x', 'toolA', '{"a": 1}')]);
            // c1 的 id 到达，触发对 c0 的校验（c0 此刻被判为已收口）
            yield chunkOf([new ToolCall(1, 'call_01_y', 'toolB', '{"p": 1}')]);
            // 但 c0 其实还在追加分片，拼上去后变成非法 JSON
            yield chunkOf([new ToolCall(0, 'call_00_x', 'toolA', '{"b": 2}')]);
            yield textChunk('done');
        });

        await task.processCompletion();

        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        const call00 = collectCall(assistant, 'call_00_x');
        expect(call00).toBeDefined();
        // 流结束时的规范化必须对「已校验过」的调用同样生效，否则它会永久非法：
        // 参数规范化是纯数据修复，不能因为 hook 已调用过就被跳过。
        expect(() => JSON.parse(call00!.args_string)).not.toThrow();
        expect(call00!.args_object).toEqual(JSON.parse(call00!.args_string));
    });
});

class TestPlatform extends AbstractPlatform {
    getName(): string {
        return 'test';
    }

    getEffectiveWorkspace(): string {
        return process.cwd();
    }

    async initPlatformHarness(_task: TaskState): Promise<void> {}

    async fetch(_input: string | URL, _init?: RequestInit): Promise<Response> {
        return new Response('{}', { status: 200 });
    }
}

function createRunningTask(): TaskState {
    Setting.updateInstanceData({
        locale: 'zh-CN',
        default_model: 'mock-model',
        providers: [
            {
                name: 'mock-provider',
                provider_type: 'openai',
                base_url: 'https://mock.local/v1',
                api_key: 'test-key',
                no_proxy: true
            }
        ],
        models: [
            {
                alias: 'mock-model',
                provider_name: 'mock-provider',
                model_name: 'mock/model',
                context_length: 8192,
                max_output_tokens: 4096
            }
        ]
    });

    const manager = new TaskManagerState();
    manager.save = jest.fn();
    manager.publishTaskListUpdate = jest.fn();
    manager.moveTaskToEnd = jest.fn();

    const task = new TaskState(manager, null);
    task.task_status = 'running';
    task.model = 'mock-model';
    task.chat_context = new ChatContext();
    task.chat_context.appendMessage(new UserMessage('hello'));
    task.chat_context.appendMessage(new AssistantMessage());
    return task;
}

function chunkOf(toolCalls: ToolCall[]): AssistantResponse {
    const message = new AssistantMessage();
    const part = new ToolCallMessagePart();
    for (const toolCall of toolCalls) part.push(toolCall);
    message.appendToolCallPart(part);
    return new AssistantResponse(message, 'tool_calls');
}

function textChunk(text: string): AssistantResponse {
    const message = new AssistantMessage();
    message.appendText(text);
    const response = new AssistantResponse(message, 'stop');
    response.usage = new Usage(10, text.length, 10 + text.length);
    return response;
}
