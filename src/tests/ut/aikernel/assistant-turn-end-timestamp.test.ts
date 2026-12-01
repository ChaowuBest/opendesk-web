import { jest } from '@jest/globals';
import { AssistantMessage, ChatContext, TextMessagePart, UserMessage } from '../../../main/aikernel/messages.js';
import {
    BaseTaskUpdateSubscriber,
    TaskManagerState,
    TaskState,
    type TaskUpdateAssistantReplaceChunk,
    type TaskUpdateChunk
} from '../../../main/aikernel/states/tasks.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';

/**
 * 回归测试：assistant 消息时间戳必须反映 turn 的实际结束时间而非开始时间。
 *
 * 故障链（用户可见现象：长回合回复完成后，消息下方时间仍停留在回合开始时刻）：
 * 1. 主进程 turn 收尾顺序正确：finalizeTurnFinishAt 先固化 finishAt，再调 sendSubscriptionFeedback；
 * 2. 但 GUI 渲染端只在收到 assistant_replace 终态快照时才为消息插入时间行，
 *    时间取值优先 execution.finishAt、回退 execution.startAt；
 * 3. 非流式快照分支曾不携带 metadata，渲染端读不到 finishAt，回退到 startAt
 *    （消息创建时间）——短回合两者只差几秒看不出，长回合差几分钟即暴露。
 */

class TestPlatform extends AbstractPlatform {
    getName(): string {
        return 'electron';
    }

    getEffectiveWorkspace(): string {
        return process.cwd();
    }

    async initPlatformHarness(_task: TaskState): Promise<void> {}

    async fetch(_input: string | URL, _init?: RequestInit): Promise<Response> {
        return new Response('{}', { status: 200 });
    }
}

class HtmlCollectingSubscriber extends BaseTaskUpdateSubscriber {
    wantsHtmlRender = true;

    constructor(private readonly chunks: TaskUpdateChunk[]) {
        super();
    }

    send(chunkUpdate: TaskUpdateChunk): void {
        // 生产链路（IPC structured clone）在 publish 瞬间序列化；测试同样做快照，
        // 避免后续 render() 通过引用"事后"改写断言观察到的内容
        this.chunks.push(JSON.parse(JSON.stringify(chunkUpdate)) as TaskUpdateChunk);
    }
}

function createTaskWithAssistant(): TaskState {
    const task = new TaskState(new TaskManagerState());
    task.task_status = 'running';
    task.chat_context = new ChatContext();
    task.chat_context.appendMessage(new UserMessage('hello'));
    const assistant = new AssistantMessage();
    assistant.metadata = { execution: { startAt: Date.now() - 120_000 } };
    assistant.content.push(new TextMessagePart('完成'));
    task.chat_context.appendMessage(assistant);
    return task;
}

describe('终态 assistant 快照携带 turn 结束时间（assistant 消息时间显示回归）', () => {
    beforeEach(() => {
        setPlatform(new TestPlatform());
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('非流式终态快照（assistant_replace）必须携带含 finishAt 的 metadata', async () => {
        const task = createTaskWithAssistant();
        const chunks: TaskUpdateChunk[] = [];
        task.addSubscriber(new HtmlCollectingSubscriber(chunks));

        // 与生产收尾顺序一致：先固化 finishAt，再发终态快照
        task.task_status = 'stopped';
        const expectedFinishAt = Date.now();
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        assistant.metadata = {
            ...assistant.metadata,
            execution: { ...assistant.metadata?.execution, finishAt: expectedFinishAt }
        };

        await task.sendSubscriptionFeedback();

        const replaces = chunks.filter(
            (chunk): chunk is TaskUpdateAssistantReplaceChunk => chunk.type === 'assistant_replace'
        );
        expect(replaces).toHaveLength(1);
        const finishAt = replaces[0].metadata?.execution?.finishAt;
        expect(typeof finishAt).toBe('number');
        expect(finishAt).toBe(expectedFinishAt);
    });
});
