import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { PresentationProgramInput } from '../../../../main/applications/slides/provider.js';
import { buildSlidesSkill, createSlidesToolset } from '../../../../main/applications/slides/skill.js';

const taskState = { task_id: 'task-a', task_name: '季度汇报', getWorkspace: () => '/workspace' };

describe('presentation automation skill', () => {
    it('exposes the presentation skill and its three direct tools', () => {
        const skill = buildSlidesSkill();
        assert.equal(skill.frontmatter.name, 'automate-presentation');
        assert.equal(skill.isModelInvocable, true);
        const toolset = createSlidesToolset(
            async () => ({}) as never,
            async () => ({}) as never
        );
        assert.deepEqual(
            [...toolset.tools.keys()],
            ['get_presentation_capabilities', 'open_presentation', 'run_presentation_program']
        );
    });

    it('resolves workspace-relative program paths before execution', async () => {
        const calls: Array<{ taskId: string; input: unknown }> = [];
        const toolset = createSlidesToolset(
            async (taskId, input) => {
                calls.push({ taskId, input });
                return {
                    apiVersion: 'presentation/v1',
                    ok: true,
                    committed: false
                } as never;
            },
            async () => ({}) as never
        );

        const result = await toolset.tools.get('run_presentation_program')!.execute(
            {
                program: 'return deck.inspect();',
                startFrom: 'blank',
                outputPath: 'deck.pptx',
                assets: { hero: 'assets/cover.png' }
            },
            undefined,
            taskState as never
        );

        assert.equal(result.status, 'success');
        assert.deepEqual(calls, [
            {
                taskId: 'task-a',
                input: {
                    program: 'return deck.inspect();',
                    startFrom: 'blank',
                    outputPath: path.resolve('/workspace/deck.pptx'),
                    assets: { hero: path.resolve('/workspace/assets/cover.png') },
                    workspace: '/workspace',
                    suggestedName: '季度汇报'
                }
            }
        ]);
    });

    it('returns structured program failures without hiding their diagnostics', async () => {
        const toolset = createSlidesToolset(
            async () =>
                ({
                    apiVersion: 'presentation/v1',
                    ok: false,
                    error: {
                        code: 'PROGRAM_EXECUTION_ERROR',
                        message: 'bad program'
                    }
                }) as never,
            async () => ({}) as never
        );

        const result = await toolset.tools
            .get('run_presentation_program')!
            .execute({ program: 'throw new Error();', startFrom: 'blank' }, undefined, taskState as never);

        assert.equal(result.status, 'success');
        assert.deepEqual(JSON.parse(result.result), {
            apiVersion: 'presentation/v1',
            ok: false,
            error: {
                code: 'PROGRAM_EXECUTION_ERROR',
                message: 'bad program'
            }
        });
    });

    it('opens a workspace-relative presentation for the current task', async () => {
        const calls: Array<{ taskId: string; filePath: string }> = [];
        const toolset = createSlidesToolset(
            async () => ({}) as never,
            async (taskId, filePath) => {
                calls.push({ taskId, filePath });
                return { status: 'opened', filePath };
            }
        );

        const result = await toolset.tools
            .get('open_presentation')!
            .execute({ filePath: 'deck.pptx' }, undefined, taskState as never);

        assert.equal(result.status, 'success');
        assert.deepEqual(calls, [{ taskId: 'task-a', filePath: path.resolve('/workspace/deck.pptx') }]);
    });

    it('uses the same Windows drive for presentation permissions and execution across path formats', async (t) => {
        const platform = process.platform;
        t.after(() => {
            Object.defineProperty(process, 'platform', { value: platform });
        });
        Object.defineProperty(process, 'platform', { value: 'win32' });
        t.mock.method(path, 'resolve', path.win32.resolve);
        const state = { ...taskState, getWorkspace: () => 'D:\\work' } as never;
        const opened: string[] = [];
        const programs: PresentationProgramInput[] = [];
        const { tools } = createSlidesToolset(
            async (_, input) => {
                programs.push(input);
                return {} as never;
            },
            async (_, filePath) => {
                opened.push(filePath);
                return { status: 'opened', filePath };
            }
        );
        const open = tools.get('open_presentation')!;
        const deck = 'C:\\demo\\deck.pptx';
        for (const filePath of ['/C:/demo/deck.pptx', '/c/demo/deck.pptx', '/mnt/c/demo/deck.pptx']) {
            assert.equal(open.getDeclaredPermissions({ filePath }, state)[0].resourcePath, deck);
            await open.execute({ filePath }, undefined, state);
        }
        assert.deepEqual(opened, [deck, deck, deck]);

        const run = tools.get('run_presentation_program')!;
        const args = {
            programPath: '/mnt/c/demo/main.mjs',
            outputPath: '/C:/demo/deck.pptx',
            assets: { cover: '/c/demo/cover.png', logo: '//server/share/logo.png' }
        };
        const programPath = 'C:\\demo\\main.mjs';
        const assets = { cover: 'C:\\demo\\cover.png', logo: '\\\\server\\share\\logo.png' };
        assert.deepEqual(
            run.getDeclaredPermissions(args, state).map((request) => request.resourcePath),
            [programPath, deck, deck, assets.cover, assets.logo]
        );
        await run.execute(args, undefined, state);
        assert.equal(programs.length, 1);
        assert.equal(programs[0].programPath, programPath);
        assert.equal(programs[0].outputPath, deck);
        assert.deepEqual(programs[0].assets, assets);
    });
});
