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

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import lockfile from 'proper-lockfile';
import { z } from 'zod';
import { FileLock } from '../../utils/file-lock.js';
import { atomicWriteFile } from '../../utils/temp.js';
import { isActiveRun, isBuiltInAutomation } from './common.js';

const terminalStatus = z.enum(['succeeded', 'failed', 'interrupted', 'stopped']);
const timestamp = z.number().min(-8.64e15).max(8.64e15);
const summary = z.string().transform((value) => (value.trim() ? value : undefined));
const runRecord = z.object({
    id: z.string().min(1),
    automationId: z.string(),
    triggerId: z.string(),
    triggeredAt: timestamp,
    taskId: z.string().min(1).optional(),
    owner: z.looseObject({ pid: z.number(), startedAt: z.number() }).optional(),
    status: z.union([z.enum(['reserved', 'running']), terminalStatus]),
    finishedAt: timestamp.optional(),
    unread: z.boolean().optional(),
    summary: summary.optional()
});
const store = z.looseObject({
    updatedAt: z.number(),
    legacyMigrationVersion: z.number().int().nonnegative().optional(),
    archivedTitles: z.record(z.string(), z.string()).default({}),
    runs: z.array(runRecord)
});
type History = z.infer<typeof store>;

export type Run = z.infer<typeof runRecord>;
export type RunTarget = Pick<Run, 'automationId' | 'id' | 'taskId'>;
export type TerminalStatus = z.infer<typeof terminalStatus>;
type ProjectedRuns = (stored: readonly Run[]) => Run[];
export type Outcome = Pick<Run, 'summary'> & { status: TerminalStatus; finishedAt: number };
type Reservation = Pick<Run, 'automationId' | 'triggerId' | 'triggeredAt'>;

const owner = { pid: process.pid, startedAt: Math.round(Date.now() - process.uptime() * 1000) };

function checkRunIds(runs: readonly Run[]) {
    const ids = new Set<string>();
    for (const { id } of runs) {
        if (ids.has(id)) throw new Error('Duplicate automation run ID');
        ids.add(id);
    }
}

// 旧索引允许多期共用对话。删除和补摘要时都要保护这些对话，新绑定仍由 start 保证唯一。
export function sharedTaskIds(runs: readonly Run[]) {
    const seen = new Set<string>();
    const shared = new Set<string>();
    for (const { taskId } of runs) {
        if (!taskId) continue;
        if (seen.has(taskId)) shared.add(taskId);
        seen.add(taskId);
    }
    return shared;
}

// 配置删除传整个配置的 ID，其他入口传具体期次。确认前冻结当时关联的对话。
export function deletionPlan(
    runs: readonly Run[],
    selection: string | Pick<Run, 'id' | 'automationId'>[],
    isFavorite: (taskId: string) => boolean,
    busy: (taskId: string) => boolean
) {
    const wanted = typeof selection === 'string' ? null : new Map(selection.map((run) => [run.id, run.automationId]));
    const shared = sharedTaskIds(runs);
    const targets: RunTarget[] = [];
    let running = 0,
        favorites = 0,
        blocked = 0;
    for (const run of runs) {
        const { id, automationId, taskId } = run;
        if ((wanted ? wanted.get(id) : selection) !== automationId) continue;
        if (taskId && isFavorite(taskId)) favorites++;
        else if (run.status === 'reserved' || (taskId && shared.has(taskId))) blocked++;
        else if (isActiveRun(run) || (taskId && busy(taskId))) running++;
        else targets.push({ id, automationId, taskId });
    }
    return { targets, running, favorites, blocked };
}

function ownerAlive(run: Run): boolean {
    const execution = run.owner;
    if (!execution) return false;
    if (execution.pid === owner.pid) return execution.startedAt === owner.startedAt;
    try {
        process.kill(execution.pid, 0);
        return true;
    } catch (error) {
        return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM';
    }
}

export class AutomationRuns {
    constructor(private readonly file: string) {}

    async readHistory(recover?: (run: Run) => void, legacy?: (stored: readonly Run[], migrated: boolean) => Run[]) {
        let data = await this.load();
        const orphaned = (run: Run) => isActiveRun(run) && !ownerAlive(run);
        const needsRecovery = recover && data.runs.some(orphaned);
        const needsMigration = legacy && !data.legacyMigrationVersion;
        if (!needsRecovery && !needsMigration) {
            const additions = legacy?.(data.runs, true);
            if (!additions?.length) return data;
        }
        // 等待锁时其他窗口可能已迁移或建立绑定，必须按锁内快照重新筛选。
        await this.write((current) => {
            data = current;
            let changed = false;
            if (recover) {
                for (const run of data.runs) {
                    if (!orphaned(run)) continue;
                    recover(run);
                    changed = true;
                }
            }
            if (!legacy) return changed;
            const missing = legacy(data.runs, !!data.legacyMigrationVersion);
            if (!missing.length && data.legacyMigrationVersion) return changed;
            for (const run of missing) data.runs.push(runRecord.parse(run));
            if (missing.length) checkRunIds(data.runs);
            if (!data.legacyMigrationVersion) data.legacyMigrationVersion = 1;
            return true;
        });
        return data;
    }

    async reserve({ automationId, triggerId, triggeredAt }: Reservation): Promise<Run | null | undefined> {
        return this.write(({ runs }) => {
            const index = runs.findIndex((r) => r.automationId === automationId && r.triggerId === triggerId);
            const prior = runs[index];
            // 绑定早于消息提交。同一期仍由活跃进程派发时，重复检查不能代替它确认成功。
            if (prior && isActiveRun(prior) && ownerAlive(prior)) return null;
            // 只重领创建对话前退出的预留，不覆盖已有终态（包括派发失败）。
            if (prior?.taskId || prior?.finishedAt !== undefined) return;
            if (prior && !['reserved', 'interrupted'].includes(prior.status)) return;
            const run: Run = { automationId, triggerId, triggeredAt, id: randomUUID(), status: 'reserved', owner };
            runs[index < 0 ? runs.length : index] = run;
            return run;
        });
    }

    // 触发键用于去重。领取后只认本次 ID，删除或重领后旧回调不能写进新记录。
    async start(id: string, taskId: string) {
        await this.write(({ runs }) => {
            const run = runs.find((item) => item.id === id);
            if (run?.status !== 'reserved' || runs.some((item) => item.taskId === taskId)) {
                throw new Error('Invalid automation task reservation');
            }
            return Object.assign(run, { taskId, status: 'running' });
        });
    }

    async finish(id: string, { status, finishedAt, summary }: Outcome) {
        return this.write(({ runs }) => {
            const run = runs.find((item) => item.id === id);
            if (run && isActiveRun(run)) {
                run.status = status;
                run.finishedAt = finishedAt;
                run.summary = summary;
                // 系统内置自动化不产生未读提醒；写入时直接去掉该字段（与崩溃恢复同一口径）。
                if (isBuiltInAutomation(run.automationId)) delete run.unread;
                else run.unread = true;
                delete run.owner;
                // write 用回调返回值判断是否落盘，必须返回真值
                return run;
            }
        });
    }

    async recordCompleted(record: Run, isAvailable: () => boolean) {
        return this.write(({ runs }) => {
            // 完成回调可能在清空前发出，等到拿到写锁时任务已经被删除。
            if (!isAvailable()) return;
            const existing = runs.find((run) => run.taskId === record.taskId);
            if (!existing) runs.push(record);
            // 迁移和系统内置自动化都不设置未读。完成回调可以补齐它，但不能撤销用户已写入的 false。
            else if (
                existing.id === record.id &&
                existing.unread === undefined &&
                record.unread &&
                !isBuiltInAutomation(record.automationId)
            ) {
                existing.unread = true;
                existing.summary ??= record.summary;
            } else if (existing.id === record.id && !existing.summary && record.summary)
                existing.summary = record.summary;
            else return false;
            return true;
        });
    }

    async fillSummaries(updates: ReadonlyMap<string, Run>) {
        return this.write(({ runs }) => {
            // 等待期间可能已删除、改绑或收到完成回调。只补当前记录，不能重新登记旧快照。
            const shared = sharedTaskIds(runs);
            let changed = false;
            for (const run of runs) {
                const update = updates.get(run.id);
                if (!update?.summary || run.summary || isActiveRun(run) || run.status !== update.status) continue;
                if (!run.taskId || shared.has(run.taskId)) continue;
                if (update.taskId !== run.taskId || update.automationId !== run.automationId) continue;
                run.summary = update.summary;
                changed = true;
            }
            return changed;
        });
    }

    async setRead(targets: Pick<Run, 'automationId' | 'id'>[], read: boolean) {
        const selected = new Map(targets.map(({ id, automationId }) => [id, automationId]));
        const changed: typeof targets = [];
        await this.write(({ runs }) => {
            // 只有已登记的终态会产生未读，撤销也只处理这些记录。
            for (const run of runs) {
                if (selected.get(run.id) !== run.automationId || isActiveRun(run) || Boolean(run.unread) !== read)
                    continue;
                run.unread = !read;
                changed.push({ id: run.id, automationId: run.automationId });
            }
            return changed.length;
        });
        return changed;
    }

    /** 在写锁内核对确认时的归属，批量移除对话后仅清理成功的记录。 */
    async removeHistory(
        targets: readonly RunTarget[],
        isFavorite: (taskId: string) => boolean,
        removeConversations: (owners: Map<string, string>) => string[],
        busy: (taskId: string) => boolean,
        projectMissing?: ProjectedRuns,
        archive?: { id: string; title: string }
    ) {
        const empty = { deleted: [], missing: [], failed: [], taskIds: [], archived: false };
        const source = archive?.title?.trim() ? archive : undefined;
        const result = await this.write(({ runs, archivedTitles }) => {
            // 配置删除与历史清理共用一次写入。只保留历史时无需建立删除索引。
            if (source) archivedTitles[source.id] = source.title;
            if (!targets.length) {
                if (!source || !runs.some((run) => run.automationId === source.id)) return;
                return { ...empty, archived: true };
            }
            // 旧记录未必已经落盘，提交时仍要核对它们与会话的绑定。
            const byId = new Map((projectMissing?.(runs) ?? []).map((run) => [run.id, run]));
            for (const run of runs) byId.set(run.id, run);
            const missing: string[] = [];
            const failed: string[] = [];
            const candidates = new Set<Run>();
            const owners = new Map<string, string>();
            for (const { id, automationId, taskId } of targets) {
                const run = byId.get(id);
                if (!run) missing.push(id);
                else if (
                    run.automationId !== automationId ||
                    run.taskId !== taskId ||
                    isActiveRun(run) ||
                    (taskId && (busy(taskId) || isFavorite(taskId)))
                )
                    failed.push(id);
                else {
                    candidates.add(run);
                    if (taskId) owners.set(taskId, automationId);
                }
            }
            const taskIds = owners.size ? removeConversations(owners) : [];
            for (const id of taskIds) owners.delete(id);
            if (owners.size) {
                for (const run of candidates) {
                    if (!run.taskId || !owners.has(run.taskId)) continue;
                    failed.push(run.id);
                    candidates.delete(run);
                }
            }
            const unusedTitles = new Set(Object.keys(archivedTitles));
            let count = 0;
            for (const run of runs) {
                if (candidates.has(run)) continue;
                unusedTitles.delete(run.automationId);
                runs[count++] = run;
            }
            runs.length = count;
            for (const id of unusedTitles) delete archivedTitles[id];
            const archived = !!source && !unusedTitles.has(source.id);
            return { deleted: Array.from(candidates, (run) => run.id), missing, failed, taskIds, archived };
        });
        return result ?? empty;
    }

    private async load(): Promise<History> {
        try {
            const data = store.parse(JSON.parse(await readFile(this.file, 'utf8')));
            checkRunIds(data.runs);
            return data;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                return { updatedAt: 0, runs: [], archivedTitles: {} };
            throw error;
        }
    }

    // 写入操作返回受影响的记录或数量，未命中时返回空值或 0，避免每次变更前后序列化整个历史。
    private async write<T>(mutate: (data: History) => T): Promise<T> {
        return new FileLock(this.file).runExclusive(async () => {
            const unlock = await lockfile.lock(this.file, {
                realpath: false,
                retries: { retries: 12, factor: 1.5, minTimeout: 15, maxTimeout: 500 }
            });
            try {
                const data = await this.load();
                const result = mutate(data);
                if (result) {
                    data.updatedAt = Date.now();
                    await atomicWriteFile(this.file, JSON.stringify(data, null, 2), { flush: true });
                }
                return result;
            } finally {
                await unlock();
            }
        });
    }
}
