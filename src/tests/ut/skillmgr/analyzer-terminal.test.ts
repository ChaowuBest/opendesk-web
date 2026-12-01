import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jest } from '@jest/globals';
import { AgentRegistry } from '../../../main/aikernel/agents/registry.js';
import { AssistantMessage, ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { GlobalState } from '../../../main/aikernel/states/global.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { SkillAnalyzer } from '../../../main/applications/skillmgr/analyzer/analyze.js';
import { MAX_TESTRESULT_RETRIES } from '../../../main/applications/skillmgr/analyzer/metadata.js';
import { skillRegistry } from '../../../main/applications/skillmgr/utils/skill-registry.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';

class TestPlatform extends AbstractPlatform {
    getName() {
        return 'test';
    }
    getEffectiveWorkspace() {
        return process.cwd();
    }
    async initPlatformHarness() {}
    async fetch() {
        return new Response('{}');
    }
}

describe('skill analysis after failed turns', () => {
    let directory: string;
    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-terminal-'));
        setPlatform(new TestPlatform());
    });
    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(directory, { recursive: true, force: true });
    });
    test.each([true, false])('accepts a valid artifact, allowing repair when needed: %s', async (hasArtifact) => {
        const task = new TaskState(new TaskManagerState());
        task.chat_context = new ChatContext();
        const metadata = { dependencies: {} };
        const writeArtifact = () =>
            fs.writeFileSync(path.join(directory, 'opendesk_meta.json'), JSON.stringify(metadata));
        jest.spyOn(GlobalState, 'getInstance').mockReturnValue({
            taskManagerState: { createTask: () => task, initHarness: async () => {} }
        } as never);
        jest.spyOn(AgentRegistry, 'getMainAgent').mockReturnValue({ supportedModes: () => [{}] } as never);
        jest.spyOn(skillRegistry, 'getSkillDetail').mockReturnValue({ skillDir: directory, name: 'test' } as never);
        jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
        jest.spyOn(task.hooks, 'noticeBeforeTaskStart').mockResolvedValue(undefined);
        const submit = jest.spyOn(task, 'submitUserMessage').mockImplementation(async (text) => {
            task.task_status = 'running';
            task.chat_context.appendMessage(new UserMessage(text));
            const assistant = new AssistantMessage();
            if (submit.mock.calls.length === 1) {
                if (hasArtifact) writeArtifact();
                assistant.appendError('Model error', '403 Forbidden');
            } else {
                writeArtifact();
                assistant.appendText('repaired');
            }
            task.chat_context.appendMessage(assistant);
            return { status: 'ok' } as never;
        });
        const analyzer = new SkillAnalyzer();
        (analyzer as any).state.running = true;
        jest.spyOn(analyzer as any, '_notifyStatusChange').mockImplementation(() => {});
        const accept = jest.fn();
        const execution = (analyzer as any)._createSkillAgentTask('test', 'dependencies', () => 'analyze', accept);
        for (let i = 0; i < 30 && task.subscribers.length === 0; i++) await Promise.resolve();
        expect(task.subscribers).toHaveLength(1);
        task.task_status = 'failed';
        await task.sendSubscriptionFeedback();
        if (!hasArtifact) {
            for (let i = 0; i < 30 && task.subscribers.length === 0; i++) await Promise.resolve();
            expect(task.subscribers).toHaveLength(1);
            task.task_status = 'stopped';
            await task.sendSubscriptionFeedback();
        }
        await execution;
        expect(submit).toHaveBeenCalledTimes(hasArtifact ? 1 : 2);
        expect(accept).toHaveBeenCalledWith(directory, metadata);
        expect(task.subscribers).toHaveLength(0);
    });

    test.each([false, true])(
        'test verification preserves model errors without rejecting valid JSON: %s',
        async (hasResult) => {
            const task = new TaskState(new TaskManagerState());
            task.chat_context = new ChatContext();
            jest.spyOn(GlobalState, 'getInstance').mockReturnValue({
                taskManagerState: { createTask: () => task, initHarness: async () => {}, saveSync: () => {} }
            } as never);
            jest.spyOn(AgentRegistry, 'getMainAgent').mockReturnValue({ supportedModes: () => [{}] } as never);
            jest.spyOn(skillRegistry, 'getSkillsDirectory').mockReturnValue(path.join(directory, 'skills'));
            jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
            jest.spyOn(task.hooks, 'noticeBeforeTaskStart').mockResolvedValue(undefined);
            const submit = jest.spyOn(task, 'submitUserMessage').mockImplementation(async (text) => {
                task.task_status = 'running';
                task.chat_context.appendMessage(new UserMessage(text));
                const assistant = new AssistantMessage();
                if (hasResult && submit.mock.calls.length > 1) {
                    assistant.appendText(JSON.stringify({ result: 'succeeded', message: 'Verified output' }));
                }
                assistant.appendError('Model error', '403 Forbidden');
                task.chat_context.appendMessage(assistant);
                return { status: 'ok' } as never;
            });
            const analyzer = new SkillAnalyzer();
            (analyzer as any).state.running = true;
            jest.spyOn(analyzer as any, '_notifyStatusChange').mockImplementation(() => {});
            const update = jest.spyOn(analyzer as any, '_updateTestCaseStatus').mockResolvedValue(undefined);
            const execution = (analyzer as any)._runTestForCase(
                {
                    skillId: 'test',
                    skillDir: directory,
                    skillName: 'test',
                    bundleName: 'test',
                    testCase: { index: 1, title: 'test', prompt: 'run', expectedResult: 'verified' }
                },
                undefined
            );
            const turns = hasResult ? 2 : 1 + MAX_TESTRESULT_RETRIES;
            for (let turn = 0; turn < turns; turn++) {
                for (let i = 0; i < 60 && task.subscribers.length === 0; i++) await Promise.resolve();
                expect(task.subscribers).toHaveLength(1);
                task.task_status = 'failed';
                await task.sendSubscriptionFeedback();
            }
            await execution;
            expect(submit).toHaveBeenCalledTimes(turns);
            expect(update).toHaveBeenCalledTimes(1);
            const result = update.mock.calls[0][3] as { result: string; message: string };
            expect(result.result).toBe(hasResult ? 'succeeded' : 'failed');
            expect(result.message).toContain(hasResult ? 'Verified output' : '403 Forbidden');
            expect(task.subscribers).toHaveLength(0);
        }
    );
});
