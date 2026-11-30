import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jest } from '@jest/globals';
import { AgentRegistry } from '../../../main/aikernel/agents/registry.js';
import { GlobalState } from '../../../main/aikernel/states/global.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { AssistantMessage, ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { BenchmarkRunner } from '../../../main/applications/benchmark/engine.js';

describe('benchmark failed turns', () => {
    let directory: string;
    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-terminal-'));
    });
    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    test('records the model error and cleans up after a failed terminal broadcast', async () => {
        const task = new TaskState(new TaskManagerState());
        task.chat_context = new ChatContext();
        task.chat_context.appendMessage(new UserMessage('run'));
        task.chat_context.appendMessage(new AssistantMessage().appendError('Model error', '403 Forbidden'));
        jest.spyOn(AgentRegistry, 'getMainAgent').mockReturnValue({ supportedModes: () => [{}] } as never);
        jest.spyOn(GlobalState, 'getInstance').mockReturnValue({
            taskManagerState: { createTask: () => task, initHarness: async () => {} }
        } as never);
        jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
        jest.spyOn(task.hooks, 'noticeBeforeTaskStart').mockResolvedValue(undefined);
        jest.spyOn(task, 'submitUserMessage').mockImplementation(async () => {
            task.task_status = 'running';
            return { status: 'ok' } as never;
        });
        const unload = jest.spyOn(task, 'unload').mockImplementation(() => {});
        const runner = new BenchmarkRunner();
        const execution = (runner as any).executeTask({
            runId: 'run',
            workspace: directory,
            prompt: 'run',
            model: 'mock',
            title: 'test',
            timeoutSec: 30
        });
        for (let i = 0; i < 30 && task.subscribers.length === 0; i++) await Promise.resolve();
        expect(task.subscribers).toHaveLength(1);
        task.task_status = 'failed';
        await task.sendSubscriptionFeedback();
        expect(await execution).toMatchObject({ timedOut: false, failure: '403 Forbidden' });
        expect(unload).toHaveBeenCalledTimes(1);
        expect(task.subscribers).toHaveLength(0);
        expect(runner.isRunning('run')).toBe(false);
    });

    test.each([
        { hasScore: false, timedOut: false, missingPrompt: false },
        { hasScore: true, timedOut: false, missingPrompt: false },
        { hasScore: false, timedOut: true, missingPrompt: false },
        { hasScore: false, timedOut: false, missingPrompt: true }
    ])('retains diagnostics while grading: %j', async ({ hasScore, timedOut, missingPrompt }) => {
        fs.writeFileSync(path.join(directory, 'run.md'), 'run');
        fs.writeFileSync(path.join(directory, 'verify.md'), 'verify');
        const runner = new BenchmarkRunner();
        const execute = jest
            .spyOn(runner as any, 'executeTask')
            .mockResolvedValueOnce({ resultText: '', timedOut, failure: 'run service error' })
            .mockResolvedValueOnce({
                resultText: hasScore ? '{"score":0.5,"reason":"partial output"}' : '',
                timedOut: false,
                failure: 'verify service error'
            });
        const patches: any[] = [];
        const outcome = await (runner as any).runCase(
            {
                run: { id: 'run', datasetName: 'test', runModel: 'mock', verifyModel: 'mock', concurrency: 1 },
                runDir: directory,
                callbacks: { updateCase: (_run: string, _key: string, patch: unknown) => patches.push(patch) }
            },
            {
                key: 'case',
                dir: directory,
                trackName: 'test',
                spec: {
                    name: 'test',
                    runPromptFile: 'run.md',
                    verifyPromptFile: missingPrompt ? 'missing.md' : 'verify.md',
                    runTimeoutSec: 30,
                    verifyTimeoutSec: 30,
                    weight: 1
                }
            }
        );
        expect(execute).toHaveBeenCalledTimes(missingPrompt ? 1 : 2);
        expect(outcome).toBe(hasScore ? 'done' : 'failed');
        const finalState = Object.assign({}, ...patches);
        expect(finalState.error).toContain('run service error');
        if (missingPrompt) {
            expect(finalState.error).toContain('missing.md');
        } else {
            expect(finalState.error).toContain('verify service error');
        }
        if (timedOut) expect(finalState.error).toMatch(/超时|timed out/);
    });
});
