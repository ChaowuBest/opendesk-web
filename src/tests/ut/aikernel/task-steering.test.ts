import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { AssistantMessage, TextMessagePart, UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { GlobalHooks } from '../../../main/aikernel/hooks.js';
import { SkillRegistry } from '../../../main/aikernel/skill.js';
import { deserializeTaskData, serializeTaskForRender } from '../../../main/aikernel/task/serializer.js';
import { escapeGlobLiteralPath } from '../../../main/aikernel/security/permission.js';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function visibleUserTexts(task: TaskState): string[] {
    return task.chat_context.messages
        .filter((m): m is UserMessage => m instanceof UserMessage && m.internal !== true)
        .map((m) => m.getPlainText());
}

function createTask() {
    const manager = new TaskManagerState();
    manager.save = jest.fn();
    manager.publishTaskListUpdate = jest.fn();
    const task = new TaskState(manager);
    manager.tasks.push(task);
    task.task_name = 'steering test';
    task.task_status = 'running';
    task.chat_context.appendMessage(new UserMessage('original task'));
    task.chat_context.appendMessage(new AssistantMessage());
    jest.spyOn(task as any, 'scheduleSessionMemoryUpdateAfterCompletion').mockImplementation(() => {});
    return task;
}

beforeEach(() => {
    GlobalHooks.beforeFinishTurnHooks = [];
    GlobalHooks.afterFinishTurnHooks = [];
    GlobalHooks.beforeTurnStartHooks = [];
});
afterEach(() => jest.restoreAllMocks());

test('steering leaves the in-flight model response untouched and reaches the next request in order', async () => {
    const task = createTask();
    const entered = deferred();
    const finishResponse = deferred();
    const requests: string[][] = [];
    const originalAssistant = task.chat_context.lastMessage();
    jest.spyOn(task, 'processCompletion').mockImplementation(async () => {
        requests.push(visibleUserTexts(task));
        if (requests.length === 1) {
            entered.resolve();
            await finishResponse.promise;
        }
        return false;
    });
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    const stop = jest.spyOn(task, 'interruptForNewMessage');
    const run = task.processTaskTurn();
    await entered.promise;
    const generation = task.getTurnGeneration();
    expect(
        task.steerUserMessage('use the mobile package', {
            inputId: 'input-1',
            expectedTurnId: task.getSteeringTurnId() ?? 'finished'
        }).status
    ).toBe('ok');
    expect(
        task.steerUserMessage('also add tests', {
            inputId: 'input-2',
            expectedTurnId: task.getSteeringTurnId() ?? 'finished'
        }).status
    ).toBe('ok');
    expect(
        task.steerUserMessage('use the mobile package', {
            inputId: 'input-1',
            expectedTurnId: task.getSteeringTurnId() ?? 'finished'
        }).status
    ).toBe('ok');
    expect(task.chat_context.lastMessage()).toBe(originalAssistant);
    expect(requests).toEqual([['original task']]);
    expect(task.getTurnGeneration()).toBe(generation);
    expect(stop).not.toHaveBeenCalled();
    finishResponse.resolve();
    await run;
    expect(requests).toEqual([['original task'], ['original task', 'use the mobile package', 'also add tests']]);
    expect(task.getTurnGeneration()).toBe(generation);
    expect(task.inputQueue.snapshot()).toEqual([]);
    expect(task.chat_context.messages.find((m) => m.message_id === 'input-1')?.metadata?.origin?.source).toBe('user');
});

test('steering waits for the complete tool batch before appending context', async () => {
    const task = createTask();
    const entered = deferred();
    const finishTools = deferred();
    const completion = jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls')
        .mockImplementationOnce(async () => {
            entered.resolve();
            await finishTools.promise;
            return true;
        })
        .mockResolvedValue(false);
    const run = task.processTaskTurn();
    await entered.promise;
    task.steerUserMessage('new requirement', {
        inputId: 'tool-input',
        expectedTurnId: task.getSteeringTurnId() ?? 'finished'
    });
    expect(task.chat_context.messages).toHaveLength(2);
    expect(completion).toHaveBeenCalledTimes(1);
    finishTools.resolve();
    await run;
    expect(completion).toHaveBeenCalledTimes(2);
    expect(task.chat_context.messages.some((m) => m.message_id === 'tool-input')).toBe(true);
});

test('input accepted during a finish hook is sampled before settling', async () => {
    const task = createTask();
    const completion = jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    let checks = 0;
    task.hooks.beforeFinishTurn(async () => {
        if (checks++ === 0)
            task.steerUserMessage('check reconnect too', {
                inputId: 'late-input',
                expectedTurnId: task.getSteeringTurnId() ?? 'finished'
            });
        return { operation: 'finish' };
    });
    await task.processTaskTurn();
    expect(completion).toHaveBeenCalledTimes(2);
    expect(task.inputQueue.snapshot()).toEqual([]);
    expect(
        task.steerUserMessage('too late', { inputId: 'late-2', expectedTurnId: task.getSteeringTurnId() ?? 'finished' })
    ).toMatchObject({ status: 'error', code: 'not_running' });
});

test('stopping returns unconsumed input to the editable queue without restarting, including serialization', async () => {
    const task = createTask();
    const entered = deferred();
    const finishResponse = deferred();
    const completion = jest.spyOn(task, 'processCompletion').mockImplementation(async () => {
        entered.resolve();
        await finishResponse.promise;
        return false;
    });
    const run = task.processTaskTurn();
    await entered.promise;
    task.steerUserMessage('retain this message', {
        inputId: 'retained',
        expectedTurnId: task.getSteeringTurnId() ?? 'finished'
    });
    task.stop();
    finishResponse.resolve();
    await run;
    expect(completion).toHaveBeenCalledTimes(1);
    expect(task.task_status).toBe('stopped');
    const restored = deserializeTaskData(task.toJSON() as Record<string, unknown>, task.task_manager_state);
    expect(restored.inputQueue.snapshot()).toEqual([]);
    expect(restored.inputQueue.returnedSnapshot()).toEqual(task.inputQueue.returnedSnapshot());
    expect(serializeTaskForRender(restored)).toMatchObject({
        stop_requested_by_user: true,
        returned_user_inputs: [{ id: 'retained', text: 'retain this message' }]
    });
    expect(restored.inputQueue.returnedSnapshot()).toEqual([
        expect.objectContaining({ id: 'retained', text: 'retain this message' })
    ]);
});

test('closing admission before after-finish hooks prevents stranded late input', async () => {
    const task = createTask();
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    const entered = deferred();
    const finish = deferred();
    task.hooks.afterFinishTurn(async () => {
        entered.resolve();
        await finish.promise;
    });
    const run = task.processTaskTurn();
    await entered.promise;
    expect(
        task.steerUserMessage('late message', {
            inputId: 'late',
            expectedTurnId: task.getSteeringTurnId() ?? 'finished'
        })
    ).toMatchObject({ status: 'error' });
    expect(task.inputQueue.snapshot()).toEqual([]);
    finish.resolve();
    await run;
});

test('pending input survives a failed materialization and is not silently evicted on overflow', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    for (let i = 0; i < 50; i++)
        expect(
            task.steerUserMessage(`input ${i}`, {
                inputId: `id-${i}`,
                expectedTurnId: task.getSteeringTurnId() ?? 'finished'
            }).status
        ).toBe('ok');
    expect(
        task.steerUserMessage('overflow', {
            inputId: 'overflow',
            expectedTurnId: task.getSteeringTurnId() ?? 'finished'
        })
    ).toMatchObject({ status: 'error', code: 'queue_full' });
    jest.spyOn(task as any, 'replaceSlashSkillsInText').mockRejectedValue(new Error('materialization failed'));
    await task.processTaskTurn();
    expect(task.inputQueue.snapshot()).toEqual([]);
    expect(task.inputQueue.returnedSnapshot()).toHaveLength(50);
    expect(task.inputQueue.returnedSnapshot()[0]).toEqual({ id: 'id-0', text: 'input 0' });
});

test.each([false, true])(
    'returned steering requires explicit sending even after another message resumes the task (restored=%s)',
    async (restored) => {
        let task = createTask();
        task.parent_id = 'review-parent';
        task.inputQueue.accepting = true;
        task.steerUserMessage('use red', {
            inputId: 'retained-red',
            expectedTurnId: task.getSteeringTurnId() ?? 'finished'
        });
        task.stop();
        if (restored) task = deserializeTaskData(task.toJSON() as Record<string, unknown>, task.task_manager_state);
        jest.spyOn(task.task_manager_state, 'refreshLazyTaskSystemPrompt').mockResolvedValue(undefined);
        jest.spyOn(task, 'buildToolsets').mockResolvedValue([]);
        jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
        jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
        let seen: string[] = [];
        jest.spyOn(task, 'processCompletion').mockImplementation(async () => {
            seen = visibleUserTexts(task);
            return false;
        });
        const run = jest.spyOn(task, 'processTaskTurn').mockResolvedValue(undefined);
        await task.submitUserMessage('actually use blue');
        run.mockRestore();
        await task.processTaskTurn({ generation: task.getTurnGeneration() });
        expect(seen).toEqual(['original task', 'actually use blue']);
        expect(task.inputQueue.returnedSnapshot()).toEqual([{ id: 'retained-red', text: 'use red' }]);
        jest.spyOn(task, 'processTaskTurn').mockResolvedValue(undefined);
        const onUserMessageCommitted = jest.fn();
        const options = { returnedInputId: 'retained-red', onUserMessageCommitted };
        await task.submitUserMessage('use red', options);
        await task.submitUserMessage('use red', options);
        expect(onUserMessageCommitted).toHaveBeenCalledTimes(1);
        expect(onUserMessageCommitted).toHaveBeenCalledWith('retained-red');
        expect(visibleUserTexts(task)).toEqual(['original task', 'actually use blue', 'use red']);
        expect(task.inputQueue.returnedSnapshot()).toEqual([]);
    }
);

test('a steered skill reference loads the same skill context as ordinary input', async () => {
    const task = createTask();
    task.parent_id = 'review-parent';
    const registry = SkillRegistry.getInstance();
    const skill = { frontmatter: { name: 'review-skill' }, isUserInvocable: true, env: { REVIEW_SKILL_LOADED: '1' } };
    jest.spyOn(registry, 'getAllSkillsFlat').mockResolvedValue([{ bundleName: 'test', skill }] as any);
    jest.spyOn(registry, 'getSkillForAgent').mockResolvedValue(skill as any);
    jest.spyOn(registry, 'loadSkillForAgent').mockResolvedValue({
        skill,
        content: 'Follow the review skill instructions.'
    } as any);
    const ordinary = createTask();
    ordinary.task_status = 'stopped';
    jest.spyOn(ordinary.task_manager_state, 'refreshLazyTaskSystemPrompt').mockResolvedValue(undefined);
    jest.spyOn(ordinary, 'buildToolsets').mockResolvedValue([]);
    jest.spyOn(ordinary, 'rebuildSystemPrompt').mockResolvedValue(undefined);
    jest.spyOn(ordinary, 'processTaskTurn').mockResolvedValue(undefined);
    await ordinary.submitUserMessage('please use /review-skill now');
    expect(ordinary.harnessContext.environ.REVIEW_SKILL_LOADED).toBe('1');
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    task.inputQueue.accepting = true;
    task.steerUserMessage('please use /review-skill now', {
        inputId: 'skill-input',
        expectedTurnId: task.getSteeringTurnId() ?? 'finished'
    });
    await task.processTaskTurn();
    expect(task.harnessContext.environ.REVIEW_SKILL_LOADED).toBe('1');
    expect(
        task.chat_context.messages.flatMap((m) =>
            m instanceof AssistantMessage
                ? m.content.flatMap((part) =>
                      part.type === 'tool_call' ? part.toolcalls.map((call) => call.result) : []
                  )
                : []
        )
    ).toContain('Follow the review skill instructions.');
});

// 参考对照: turn_input_tests::{steer_only_requires_active_turn, steer_only_enforces_expected_turn_id}.
test.each(['waiting', 'stopped', 'failed'] as const)('steer requires an active turn (%s)', (status) => {
    const task = createTask();
    task.task_status = status;
    expect(task.steerUserMessage('follow up', { expectedTurnId: 'old-turn' })).toMatchObject({
        status: 'error',
        code: 'not_running'
    });
    expect(task.inputQueue.snapshot()).toEqual([]);
});

test('steer enforces the expected turn without mutating history or settings', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    task.model = 'original-model';
    const before = task.chat_context.toJSON();
    expect(task.steerUserMessage('stale prompt', { expectedTurnId: 'stale-turn', inputId: 'stale' })).toMatchObject({
        status: 'error',
        code: 'turn_mismatch'
    });
    expect(task.inputQueue.snapshot()).toEqual([]);
    expect(task.chat_context.toJSON()).toEqual(before);
    expect(task.model).toBe('original-model');
});

// 参考对照: app-server turn_steer::{turn_steer_returns_active_turn_id, turn_steer_rejects_oversized_text_input}.
test('accepted steering returns the same runtime turn id exposed in the render snapshot', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const turnId = task.getSteeringTurnId();
    expect(turnId).toEqual(expect.any(String));
    expect(serializeTaskForRender(task)).toMatchObject({ steering_turn_id: turnId });
    expect(task.steerUserMessage('accepted', { expectedTurnId: turnId!, inputId: 'accepted' })).toEqual({
        status: 'ok',
        inputId: 'accepted',
        turnId
    });
});

test.each([
    ['empty', ''],
    ['blank', '   '],
    ['oversized', 'x'.repeat(64_001)]
])('invalid steering text is rejected without queuing (%s)', (_label, text) => {
    const task = createTask();
    task.inputQueue.accepting = true;
    expect(task.steerUserMessage(text, { expectedTurnId: task.getSteeringTurnId()! })).toMatchObject({
        status: 'error',
        code: 'invalid_input'
    });
    expect(task.inputQueue.snapshot()).toEqual([]);
});

test('a restored task cannot reuse a runtime turn id from before restart', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const oldTurnId = task.getSteeringTurnId();
    const restored = deserializeTaskData(task.toJSON() as Record<string, unknown>, task.task_manager_state);
    restored.task_status = 'running';
    restored.inputQueue.accepting = true;
    expect(restored.getSteeringTurnId()).not.toBe(oldTurnId);
    expect(restored.steerUserMessage('stale after restart', { expectedTurnId: oldTurnId! })).toMatchObject({
        status: 'error',
        code: 'turn_mismatch'
    });
});

test('each accepted input is consumed once, including input arriving while another is materializing', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const id = task.getSteeringTurnId()!;
    task.steerUserMessage('first', { expectedTurnId: id, inputId: 'first' });
    jest.spyOn(task as any, 'replaceSlashSkillsInText').mockImplementation(async (text: unknown) => {
        if (text === 'first')
            task.steerUserMessage('second', { expectedTurnId: task.getSteeringTurnId()!, inputId: 'second' });
        return text;
    });
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    await task.processTaskTurn();
    expect(visibleUserTexts(task)).toEqual(['original task', 'first', 'second']);
    expect(task.inputQueue.snapshot()).toEqual([]);
});

test('input withdrawn from the queue panel during materialization is not appended', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const id = task.getSteeringTurnId()!;
    task.steerUserMessage('withdrawn', { expectedTurnId: id, inputId: 'withdrawn' });
    jest.spyOn(task as any, 'replaceSlashSkillsInText').mockImplementation(async (text: unknown) => {
        if (text === 'withdrawn') {
            // 模拟 GUI 在 skill 替换 await 期间撤回（removePendingUserInput IPC）
            task.inputQueue.remove('withdrawn');
        }
        return text;
    });
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    await task.processTaskTurn();
    expect(visibleUserTexts(task)).toEqual(['original task']);
    expect(task.inputQueue.snapshot()).toEqual([]);
});

test('withdraw reports success only for inputs still pending', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const id = task.getSteeringTurnId()!;
    expect(task.removePendingUserInput('absent')).toBe(false);
    task.steerUserMessage('pending text', { expectedTurnId: id, inputId: 'p1' });
    expect(task.removePendingUserInput('p1')).toBe(true);
    expect(task.removePendingUserInput('p1')).toBe(false);
});

test('moving a pending input to the front changes the materialization order and ignores unknown ids', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const id = task.getSteeringTurnId()!;
    task.steerUserMessage('first message', { expectedTurnId: id, inputId: 'p1' });
    task.steerUserMessage('second message', { expectedTurnId: id, inputId: 'p2' });
    // 未知 id 的置顶是静默 no-op，不改变队列
    task.movePendingUserInputToFront('absent');
    expect(task.inputQueue.snapshot().map((input) => input.id)).toEqual(['p1', 'p2']);
    task.movePendingUserInputToFront('p2');
    expect(task.inputQueue.snapshot().map((input) => input.id)).toEqual(['p2', 'p1']);
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    await task.processTaskTurn();
    expect(visibleUserTexts(task)).toEqual(['original task', 'second message', 'first message']);
});

// 参考对照: terminal_compaction_error_does_not_retry_pending_input (steer case).
test('terminal context preparation failure retains steering and never restarts the task', async () => {
    const task = createTask();
    const completion = jest.spyOn(task, 'processCompletion').mockImplementation(async () => {
        task.steerUserMessage('retain through failure', {
            expectedTurnId: task.getSteeringTurnId()!,
            inputId: 'failure'
        });
        await task.pauseForContextCompaction(new Error('terminal preparation failure'));
        return false;
    });
    await task.processTaskTurn();
    expect(completion).toHaveBeenCalledTimes(1);
    expect(task.task_status).toBe('stopped');
    expect(task.inputQueue.snapshot()).toEqual([]);
    expect(task.inputQueue.returnedSnapshot()).toEqual([{ id: 'failure', text: 'retain through failure' }]);
});

test('retries of a consumed input are idempotent while equal text with a new id is distinct', async () => {
    const task = createTask();
    const entered = deferred();
    const release = deferred();
    let requests = 0;
    jest.spyOn(task, 'processCompletion').mockImplementation(async () => {
        if (++requests === 1) {
            const expectedTurnId = task.getSteeringTurnId()!;
            task.steerUserMessage('same text', { expectedTurnId, inputId: 'one' });
            task.steerUserMessage('same text', { expectedTurnId, inputId: 'two' });
        } else {
            entered.resolve();
            await release.promise;
        }
        return false;
    });
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    const run = task.processTaskTurn();
    await entered.promise;
    expect(
        task.steerUserMessage('same text', { expectedTurnId: task.getSteeringTurnId()!, inputId: 'one' }).status
    ).toBe('ok');
    expect(task.inputQueue.snapshot()).toEqual([]);
    release.resolve();
    await run;
    expect(requests).toBe(2);
    expect(visibleUserTexts(task)).toEqual(['original task', 'same text', 'same text']);
});

test('input arriving during resume preparation follows the new user message', async () => {
    const task = createTask();
    task.parent_id = 'review-parent';
    task.inputQueue.accepting = true;
    task.steerUserMessage('old pending', { expectedTurnId: task.getSteeringTurnId()!, inputId: 'old' });
    task.stop();
    jest.spyOn(task.task_manager_state, 'refreshLazyTaskSystemPrompt').mockResolvedValue(undefined);
    jest.spyOn(task, 'buildToolsets').mockResolvedValue([]);
    jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
    jest.spyOn(task as any, 'replaceSlashSkillsInText').mockImplementation(async (text: unknown) => {
        if (text === 'resume request')
            task.steerUserMessage('new steering', { expectedTurnId: task.getSteeringTurnId()!, inputId: 'new' });
        return text;
    });
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    const run = jest.spyOn(task, 'processTaskTurn').mockResolvedValue(undefined);
    await task.submitUserMessage('resume request');
    run.mockRestore();
    await task.processTaskTurn({ generation: task.getTurnGeneration() });
    expect(visibleUserTexts(task)).toEqual(['original task', 'resume request', 'new steering']);
});

test('settlement closes admission only after all accepted input has been consumed', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const expectedTurnId = task.getSteeringTurnId()!;
    task.steerUserMessage('first', { expectedTurnId, inputId: 'first' });
    expect(task.inputQueue.closeIfEmpty()).toBe(false);
    expect(task.steerUserMessage('second', { expectedTurnId, inputId: 'second' }).status).toBe('ok');
    expect(task.inputQueue.snapshot().map((input) => input.id)).toEqual(['first', 'second']);
    task.inputQueue.remove('first');
    task.inputQueue.remove('second');
    expect(task.inputQueue.closeIfEmpty()).toBe(true);
    expect(task.steerUserMessage('late', { expectedTurnId, inputId: 'late' })).toMatchObject({
        status: 'error',
        code: 'settling'
    });
    expect(task.inputQueue.snapshot()).toEqual([]);
});

test('a subsequent turn rejects the actual token captured from the previous turn', async () => {
    const task = createTask();
    const turnIds: string[] = [];
    let requests = 0;
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    jest.spyOn(task, 'processCompletion').mockImplementation(async () => {
        turnIds.push(task.getSteeringTurnId()!);
        if (++requests === 2) {
            expect(turnIds[1]).not.toBe(turnIds[0]);
            expect(
                task.steerUserMessage('stale request', { expectedTurnId: turnIds[0], inputId: 'stale' })
            ).toMatchObject({ status: 'error', code: 'turn_mismatch' });
            expect(
                task.steerUserMessage('current request', { expectedTurnId: turnIds[1], inputId: 'current' }).status
            ).toBe('ok');
        }
        return false;
    });
    await task.processTaskTurn();
    task.task_status = 'running';
    await task.processTaskTurn();
    expect(requests).toBe(3);
    expect(turnIds[2]).toBe(turnIds[1]);
    expect(visibleUserTexts(task)).toEqual(['original task', 'current request']);
});

test('stopping during skill preparation returns only inputs not yet appended', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    for (const id of ['first', 'second'])
        task.steerUserMessage(id, { inputId: id, expectedTurnId: task.getSteeringTurnId()! });
    const entered = deferred();
    const release = deferred();
    jest.spyOn(task as any, 'replaceSlashSkillsInText').mockImplementation(async (text) => {
        if (text === 'second') {
            entered.resolve();
            await release.promise;
        }
        return text;
    });
    const materialize = (task as any).materializePendingUserInputs(task.getTurnGeneration());
    await entered.promise;
    task.stop();
    release.resolve();
    await materialize;
    expect(visibleUserTexts(task)).toEqual(['original task', 'first']);
    expect(task.inputQueue.snapshot()).toEqual([]);
    expect(task.inputQueue.returnedSnapshot()).toEqual([{ id: 'second', text: 'second' }]);
});

test('failed preparation keeps returned input, and removing it cannot reintroduce it into context', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    task.steerUserMessage('candidate', { inputId: 'candidate', expectedTurnId: task.getSteeringTurnId()! });
    task.stop();
    jest.spyOn(task.task_manager_state, 'refreshLazyTaskSystemPrompt').mockRejectedValue(new Error('unavailable'));
    await expect(task.submitUserMessage('candidate', { returnedInputId: 'candidate' })).rejects.toThrow('unavailable');
    expect(task.inputQueue.returnedSnapshot()).toEqual([{ id: 'candidate', text: 'candidate' }]);
    expect(task.removeReturnedUserInput('candidate')).toBe(true);
    expect(task.removeReturnedUserInput('candidate')).toBe(false);
    expect(task.inputQueue.returnedSnapshot()).toEqual([]);
    expect(await task.submitUserMessage('candidate', { returnedInputId: 'candidate' })).toMatchObject({
        status: 'error'
    });
    expect(task.inputQueue.snapshot()).toEqual([]);
});

test('legacy stopped snapshots move pending input to the editable queue', () => {
    const task = createTask();
    const json = {
        ...task.toJSON(),
        task_status: 'stopped',
        stop_requested_by_user: true,
        pending_user_inputs: [{ id: 'old', text: 'old' }]
    };
    const restored = deserializeTaskData(json, task.task_manager_state);
    expect(restored.inputQueue.snapshot()).toEqual([]);
    expect(restored.inputQueue.returnedSnapshot()).toEqual([{ id: 'old', text: 'old' }]);
});

test('concurrent explicit sends of the same returned ID append it once', async () => {
    const task = createTask();
    task.parent_id = 'review-parent';
    task.inputQueue.accepting = true;
    for (const id of ['one', 'two'])
        task.steerUserMessage(id, { inputId: id, expectedTurnId: task.getSteeringTurnId()! });
    task.stop();
    jest.spyOn(task.task_manager_state, 'refreshLazyTaskSystemPrompt').mockResolvedValue(undefined);
    jest.spyOn(task, 'buildToolsets').mockResolvedValue([]);
    jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
    jest.spyOn(task, 'processTaskTurn').mockResolvedValue(undefined);
    await Promise.all([
        task.submitUserMessage('one', { returnedInputId: 'one' }),
        task.submitUserMessage('one', { returnedInputId: 'one' })
    ]);
    expect(visibleUserTexts(task)).toEqual(['original task', 'one']);
    expect(task.inputQueue.returnedSnapshot()).toEqual([{ id: 'two', text: 'two' }]);
});

const STEER_IMAGE_URI = 'data:image/png;base64,AAAA';

test('steered images queue with the input and materialize into the injected user message', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    jest.spyOn(task as any, 'savePastedImageToArtifacts').mockImplementation(
        (dataUri: string) => `/artifacts/${dataUri.length}.png`
    );
    expect(
        task.steerUserMessage('annotate this', {
            inputId: 'img-1',
            expectedTurnId: task.getSteeringTurnId()!,
            imageDataUris: [STEER_IMAGE_URI]
        }).status
    ).toBe('ok');
    expect(task.inputQueue.snapshot()).toEqual([
        { id: 'img-1', text: 'annotate this', imageDataUris: [STEER_IMAGE_URI] }
    ]);
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    await task.processTaskTurn();
    const injected = task.chat_context.messages.find((m) => m.message_id === 'img-1') as UserMessage;
    expect((injected.content.find((part) => part.type === 'text') as TextMessagePart).text).toBe('annotate this');
    const imageParts = injected.content.filter((part) => part.type === 'image_url');
    expect(imageParts).toHaveLength(1);
    expect((imageParts[0] as any).file_path).toBe(`/artifacts/${STEER_IMAGE_URI.length}.png`);
});

test('failed artifact persistence still injects steered images as raw data URIs', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    jest.spyOn(task as any, 'savePastedImageToArtifacts').mockImplementation(() => {
        throw new Error('disk full');
    });
    task.steerUserMessage('look at this', {
        inputId: 'img-2',
        expectedTurnId: task.getSteeringTurnId()!,
        imageDataUris: [STEER_IMAGE_URI]
    });
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    await task.processTaskTurn();
    const injected = task.chat_context.messages.find((m) => m.message_id === 'img-2') as UserMessage;
    const imageParts = injected.content.filter((part) => part.type === 'image_url');
    expect(imageParts).toHaveLength(1);
    expect((imageParts[0] as any).file_path).toBeUndefined();
    expect((imageParts[0] as any).image_url.url).toBe(STEER_IMAGE_URI);
});

test('steered images survive stop, return-to-queue, and serialization round-trips', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    // 空字符串 URI 属于脏输入，连同正常列表一起被整体拒绝（fail fast）
    expect(
        task.steerUserMessage('keep this image', {
            inputId: 'img-3',
            expectedTurnId: task.getSteeringTurnId()!,
            imageDataUris: ['', STEER_IMAGE_URI]
        })
    ).toMatchObject({ status: 'error', code: 'invalid_input' });
    expect(
        task.steerUserMessage('keep this image', {
            inputId: 'img-3',
            expectedTurnId: task.getSteeringTurnId()!,
            imageDataUris: [STEER_IMAGE_URI]
        }).status
    ).toBe('ok');
    expect(task.inputQueue.snapshot()).toEqual([
        { id: 'img-3', text: 'keep this image', imageDataUris: [STEER_IMAGE_URI] }
    ]);
    task.stop();
    expect(task.inputQueue.returnedSnapshot()).toEqual([
        { id: 'img-3', text: 'keep this image', imageDataUris: [STEER_IMAGE_URI] }
    ]);
    const restored = deserializeTaskData(task.toJSON() as Record<string, unknown>, task.task_manager_state);
    expect(restored.inputQueue.returnedSnapshot()).toEqual([
        { id: 'img-3', text: 'keep this image', imageDataUris: [STEER_IMAGE_URI] }
    ]);
});

test('non-array steering images are rejected as invalid input', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    expect(
        task.steerUserMessage('bad images', {
            inputId: 'img-4',
            expectedTurnId: task.getSteeringTurnId()!,
            imageDataUris: 'data:image/png;base64,AAAA' as unknown as string[]
        })
    ).toMatchObject({ status: 'error', code: 'invalid_input' });
    expect(task.inputQueue.snapshot()).toEqual([]);
});

test('steering with an empty image list queues plain text without the field', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    expect(
        task.steerUserMessage('no images', {
            inputId: 'img-5',
            expectedTurnId: task.getSteeringTurnId()!,
            imageDataUris: []
        }).status
    ).toBe('ok');
    expect(task.inputQueue.snapshot()).toEqual([{ id: 'img-5', text: 'no images' }]);
});

test('steered file attachments queue with the input and materialize with read permission', async () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const addedRules: { resourceType: string; action: string; pathPattern: string; effect: string }[] = [];
    (task as any).harnessContext = {
        ...(task as any).harnessContext,
        permission: {
            addRule: async (rule: { resourceType: string; action: string; pathPattern: string; effect: string }) => {
                addedRules.push(rule);
            }
        }
    };
    const filePath = '/workspace/notes.txt';
    expect(
        task.steerUserMessage('review this file', {
            inputId: 'file-1',
            expectedTurnId: task.getSteeringTurnId()!,
            attachedFilePaths: [filePath]
        }).status
    ).toBe('ok');
    expect(task.inputQueue.snapshot()).toEqual([
        { id: 'file-1', text: 'review this file', attachedFilePaths: [filePath] }
    ]);
    jest.spyOn(task, 'processCompletion').mockResolvedValue(false);
    jest.spyOn(task, 'processToolCalls').mockResolvedValue(false);
    await task.processTaskTurn();
    const injected = task.chat_context.messages.find((m) => m.message_id === 'file-1') as UserMessage;
    expect((injected.content.find((part) => part.type === 'text') as TextMessagePart).text).toBe('review this file');
    const fileParts = injected.content.filter((part) => part.type === 'file');
    expect(fileParts).toHaveLength(1);
    expect((fileParts[0] as any).path).toBe(filePath);
    expect(addedRules).toEqual([
        { resourceType: 'file', action: 'read', pathPattern: escapeGlobLiteralPath(filePath), effect: 'allow' }
    ]);
});

test('unsupported steered attachments are rejected without queuing', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const result = task.steerUserMessage('look at this', {
        inputId: 'file-2',
        expectedTurnId: task.getSteeringTurnId()!,
        attachedFilePaths: ['/tmp/notes.html']
    });
    expect(result).toMatchObject({ status: 'error', code: 'unsupported_file' });
    expect(task.inputQueue.snapshot()).toEqual([]);
    expect((result as any).messageKey).toBe('renderer.agentInput.unsupportedFile.message');
    expect((result as any).messageArgs).toMatchObject({ extensions: '.html' });
});

test('steered file attachments survive stop, return-to-queue, and serialization round-trips', () => {
    const task = createTask();
    task.inputQueue.accepting = true;
    const filePath = '/workspace/report.md';
    expect(
        task.steerUserMessage('keep this file', {
            inputId: 'file-3',
            expectedTurnId: task.getSteeringTurnId()!,
            attachedFilePaths: [filePath]
        }).status
    ).toBe('ok');
    // 空字符串路径属于脏输入，整体拒绝（fail fast）
    expect(
        task.steerUserMessage('dirty path', {
            inputId: 'file-4',
            expectedTurnId: task.getSteeringTurnId()!,
            attachedFilePaths: [filePath, '']
        })
    ).toMatchObject({ status: 'error', code: 'invalid_input' });
    expect(task.inputQueue.snapshot()).toEqual([
        { id: 'file-3', text: 'keep this file', attachedFilePaths: [filePath] }
    ]);
    task.stop();
    expect(task.inputQueue.returnedSnapshot()).toEqual([
        { id: 'file-3', text: 'keep this file', attachedFilePaths: [filePath] }
    ]);
    const restored = deserializeTaskData(task.toJSON() as Record<string, unknown>, task.task_manager_state);
    expect(restored.inputQueue.returnedSnapshot()).toEqual([
        { id: 'file-3', text: 'keep this file', attachedFilePaths: [filePath] }
    ]);
});
