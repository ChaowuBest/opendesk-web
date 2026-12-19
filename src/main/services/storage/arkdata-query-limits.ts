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

// SQLite 默认最多绑定 999 个变量；ArkData 侧统一按 900 预留安全余量。
export const ARKDATA_MAX_IN_VARIABLES = 900;
// 变量额度用尽后只能把标量内联进 SQL；限制单条语句的内联体积，避免逼近桥接载荷上限。
export const ARKDATA_MAX_INLINE_SQL_BYTES = 4 * 1024 * 1024;

export interface ArkDataInlineSqlBudget {
    bytes: number;
    limit: number;
}

export function createArkDataInlineSqlBudget(limit: number = ARKDATA_MAX_INLINE_SQL_BYTES): ArkDataInlineSqlBudget {
    return { bytes: 0, limit };
}

export function arkDataValueBatches<T>(values: readonly T[], maxVariables: number = ARKDATA_MAX_IN_VARIABLES): T[][] {
    const limit = Math.max(1, Math.floor(maxVariables));
    const batches: T[][] = [];
    for (let offset = 0; offset < values.length; offset += limit) {
        batches.push(values.slice(offset, offset + limit));
    }
    return batches;
}

/** 绑定变量额度用尽时，将标量安全内联为 SQL 字面量以继续满足变量上限。 */
export function arkDataSqlLiteral(value: unknown, budget?: ArkDataInlineSqlBudget): string {
    if (value === undefined) throw new Error('Cannot bind undefined ArkData scalar');
    let literal: string;
    if (value === null) literal = 'NULL';
    else if (typeof value === 'string') {
        if (value.includes('\0')) throw new Error('Cannot inline ArkData string containing NUL');
        literal = `'${value.replaceAll("'", "''")}'`;
    } else if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error(`Cannot bind non-finite number: ${value}`);
        literal = String(value);
    } else if (typeof value === 'boolean') literal = value ? '1' : '0';
    else throw new Error(`Unsupported ArkData scalar type: ${Object.prototype.toString.call(value)}`);
    if (budget) {
        budget.bytes += Buffer.byteLength(literal, 'utf8') + 2;
        if (budget.bytes > budget.limit) {
            throw new Error(`ArkData inline SQL literals exceed ${budget.limit} bytes`);
        }
    }
    return literal;
}
