import { jest } from '@jest/globals';
import { SessionRoutes } from '../../../main/server/opencode/routes/session.js';
import { GlobalState } from '../../../main/aikernel/states/global.js';

interface FakeMessage {
    message_id?: string;
    role?: string;
    content?: string;
    parts?: unknown[];
    timestamp?: number;
}

interface FakeTask {
    task_id: string;
    chat_context: { messages: FakeMessage[] };
    persistLater: () => void;
}

function fakeTask(taskId: string, messages: FakeMessage[]): FakeTask {
    return {
        task_id: taskId,
        chat_context: { messages },
        persistLater: () => undefined
    };
}

function installTaskManager(...tasks: FakeTask[]): void {
    const taskManagerState = {
        tasks,
        getTask: (taskId: string) => tasks.find((task) => task.task_id === taskId),
        removeTask: (taskId: string) => {
            const index = tasks.findIndex((task) => task.task_id === taskId);
            if (index === -1) {
                return [];
            }
            const [removed] = tasks.splice(index, 1);
            return [removed.task_id];
        },
        save: () => undefined
    };
    jest.spyOn(GlobalState, 'getInstance').mockReturnValue({ taskManagerState } as never);
}

interface ApiEntry {
    info?: { id?: string };
    parts?: Array<{ id?: string }>;
}

async function listEntries(app: ReturnType<typeof SessionRoutes>, session = 'ses_x'): Promise<ApiEntry[]> {
    const response = await app.request(`/${session}/message`);
    const text = await response.text();
    if (response.status !== 200) {
        throw new Error(`unexpected ${response.status}: ${text}`);
    }
    return JSON.parse(text) as ApiEntry[];
}

async function listMessageIds(app: ReturnType<typeof SessionRoutes>, session = 'ses_x'): Promise<string[]> {
    return (await listEntries(app, session)).map((entry) => entry.info?.id ?? '');
}

/**
 * The id handed to the opencode client for a message is cached so it survives
 * re-listing. That cache used to be append-only: deleting a message left its
 * entry behind, and index-keyed entries survive a deletion, so the message that
 * shifted into the freed slot inherited the deleted message's id.
 */
describe('opencode stable message ids', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('forgets the id of a deleted message instead of reserving it forever', async () => {
        const task = fakeTask('task_x', [{ message_id: 'src-message-1', role: 'user', parts: [] }]);
        installTaskManager(task);

        const app = SessionRoutes();
        const firstID = (await listMessageIds(app))[0];
        expect(firstID).toMatch(/^msg_/);

        const deleted = await app.request(`/ses_x/message/${firstID}`, { method: 'DELETE' });
        expect(deleted.status).toBe(200);

        // The same source message comes back, for example after an undo.
        task.chat_context.messages.push({ message_id: 'src-message-1', role: 'user', parts: [] });

        const secondID = (await listMessageIds(app))[0];
        expect(secondID).not.toBe(firstID);
    });

    test('does not let a shifted message inherit the id of the deleted one', async () => {
        const task = fakeTask('task_x', [
            { role: 'user', parts: [] },
            { role: 'user', parts: [] }
        ]);
        installTaskManager(task);

        const app = SessionRoutes();
        const [firstID, secondID] = await listMessageIds(app);
        expect(firstID).not.toBe(secondID);

        const deleted = await app.request(`/ses_x/message/${firstID}`, { method: 'DELETE' });
        expect(deleted.status).toBe(200);

        // Only the second message is left, and it must not answer with the
        // deleted message's id just because it now sits at index 0.
        const remaining = await listMessageIds(app);
        expect(remaining).toHaveLength(1);
        expect(remaining[0]).not.toBe(firstID);
        expect(remaining[0]).toBe(secondID);
    });

    test('keeps the part ids of messages that survive a deletion', async () => {
        const task = fakeTask('task_x', [
            { role: 'user', parts: [{ type: 'text', text: 'first' }] },
            { role: 'user', parts: [{ type: 'text', text: 'second' }] }
        ]);
        installTaskManager(task);

        const app = SessionRoutes();
        const before = await listEntries(app);
        const survivorPartID = before[0].parts?.[0]?.id;
        expect(survivorPartID).toBeTruthy();

        const deleted = await app.request(`/ses_x/message/${before[1].info?.id}`, { method: 'DELETE' });
        expect(deleted.status).toBe(200);

        const after = await listEntries(app);
        expect(after).toHaveLength(1);
        expect(after[0].parts?.[0]?.id).toBe(survivorPartID);
    });

    test('keeps ids stable across pages and across repeated listings of a long history', async () => {
        const total = 10_001;
        const task = fakeTask(
            'task_x',
            Array.from({ length: total }, (_, index) => ({
                message_id: `src-${index}`,
                role: 'user',
                parts: []
            }))
        );
        installTaskManager(task);
        const app = SessionRoutes();

        const pageOf = async (query: string) => {
            const response = await app.request(`/ses_x/message${query}`);
            expect(response.status).toBe(200);
            return {
                entries: (await response.json()) as ApiEntry[],
                cursor: response.headers.get('X-Next-Cursor')
            };
        };

        const first = await pageOf('?limit=2');
        expect(first.entries).toHaveLength(2);
        const firstIds = first.entries.map((entry) => entry.info?.id);
        expect(first.cursor).toBeTruthy();

        // Follow the cursor the response handed out.
        const second = await pageOf(`?limit=2&before=${encodeURIComponent(first.cursor as string)}`);
        expect(second.entries).toHaveLength(2);
        const secondIds = second.entries.map((entry) => entry.info?.id);
        expect(secondIds).not.toEqual(firstIds);

        // Reading the same page again must hand back the very same ids.
        const again = await pageOf('?limit=2');
        expect(again.entries.map((entry) => entry.info?.id)).toEqual(firstIds);

        // And the ids taken from the cursor page still resolve for GET/DELETE.
        const targetID = secondIds[0] as string;
        const fetched = await app.request(`/ses_x/message/${targetID}`);
        expect(fetched.status).toBe(200);
        const deleted = await app.request(`/ses_x/message/${targetID}`, { method: 'DELETE' });
        expect(deleted.status).toBe(200);
    });

    test('keeps the id of a shared source message when another session deletes its copy', async () => {
        const shared = { message_id: 'shared-source-id', role: 'user', parts: [] };
        const taskA = fakeTask('task_a', [{ ...shared }]);
        const taskB = fakeTask('task_b', [{ ...shared }]);
        installTaskManager(taskA, taskB);

        const app = SessionRoutes();
        const idsA = await listMessageIds(app, 'ses_a');
        const idsB = await listMessageIds(app, 'ses_b');
        expect(idsA[0]).toMatch(/^msg_/);
        expect(idsB[0]).toMatch(/^msg_/);

        // Deleting the copy in B must not take A's id away.
        const deleted = await app.request(`/ses_b/message/${idsB[0]}`, { method: 'DELETE' });
        expect(deleted.status).toBe(200);
        expect(await listMessageIds(app, 'ses_a')).toEqual(idsA);

        const fetched = await app.request(`/ses_a/message/${idsA[0]}`);
        expect(fetched.status).toBe(200);
    });

    test('clears the cached ids of the sub-tasks removed together with a session', async () => {
        const parent = fakeTask('task_a', [{ message_id: 'src-parent', role: 'user', parts: [] }]);
        const child = fakeTask('task_b', [{ message_id: 'src-child', role: 'user', parts: [] }]);
        const tasks = [parent, child];
        const taskManagerState = {
            tasks,
            getTask: (taskId: string) => tasks.find((task) => task.task_id === taskId),
            // removeTask drops a session together with its sub-tasks (forked sessions).
            removeTask: (taskId: string) =>
                taskId === 'task_a' ? ['task_a', 'task_b'] : taskId === 'task_b' ? ['task_b'] : [],
            save: () => undefined
        };
        jest.spyOn(GlobalState, 'getInstance').mockReturnValue({ taskManagerState } as never);

        const app = SessionRoutes();
        const parentID = (await listMessageIds(app, 'ses_a'))[0];
        const childID = (await listMessageIds(app, 'ses_b'))[0];

        const deleted = await app.request('/ses_a', { method: 'DELETE' });
        expect(deleted.status).toBe(200);

        // The fake task list still holds both tasks, so listing again shows
        // whether the old ids were really dropped.
        expect((await listMessageIds(app, 'ses_a'))[0]).not.toBe(parentID);
        expect((await listMessageIds(app, 'ses_b'))[0]).not.toBe(childID);
    });
});
