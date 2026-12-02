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

export interface PendingUserInput {
    id: string;
    text: string;
}

export interface SteerUserMessageOptions {
    expectedTurnId: string;
    inputId?: string;
}

/** Inputs accepted for the next model request, separate from the in-flight history. */
export class TaskInputQueue {
    private pending: PendingUserInput[] = [];
    private returned: PendingUserInput[] = [];
    accepting = false;

    snapshot(): PendingUserInput[] {
        return this.pending.map((input) => ({ ...input }));
    }

    returnedSnapshot(): PendingUserInput[] {
        return this.returned.map((input) => ({ ...input }));
    }

    /** Returned inputs require an explicit user action and never enter model requests automatically. */
    returnPending(): void {
        this.accepting = false;
        const ids = new Set(this.returned.map((input) => input.id));
        this.returned.push(...this.pending.filter((input) => !ids.has(input.id)));
        this.pending = [];
    }

    removeReturned(id: string): void {
        this.returned = this.returned.filter((input) => input.id !== id);
    }

    get hasPending(): boolean {
        return this.pending.length > 0;
    }

    enqueue(input: PendingUserInput): void {
        this.pending.push(input);
    }

    remove(id: string): void {
        this.pending = this.pending.filter((input) => input.id !== id);
    }

    has(id: string): boolean {
        return this.pending.some((input) => input.id === id);
    }

    /** 将一条待引导输入移到队首，成为下一个注入模型请求的消息。 */
    moveToFront(id: string): void {
        const index = this.pending.findIndex((input) => input.id === id);
        if (index <= 0) return;
        const [input] = this.pending.splice(index, 1);
        this.pending.unshift(input);
    }

    /** Admission and the empty check are synchronous so settling cannot lose accepted input. */
    closeIfEmpty(): boolean {
        if (this.hasPending) return false;
        this.accepting = false;
        return true;
    }

    restore(raw: unknown, returned: unknown = []): void {
        this.accepting = false;
        this.pending = this.parseInputs(raw);
        this.returned = this.parseInputs(returned);
    }

    private parseInputs(raw: unknown): PendingUserInput[] {
        return Array.isArray(raw)
            ? raw
                  .filter(
                      (input): input is PendingUserInput =>
                          typeof input?.id === 'string' &&
                          typeof input?.text === 'string' &&
                          input.text.trim().length > 0
                  )
                  .map(({ id, text }) => ({ id, text }))
            : [];
    }
}
