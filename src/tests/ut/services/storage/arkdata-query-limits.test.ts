import { describe, expect, test } from '@jest/globals';
import {
    ARKDATA_MAX_IN_VARIABLES,
    arkDataSqlLiteral,
    arkDataValueBatches,
    createArkDataInlineSqlBudget
} from '../../../../main/services/storage/arkdata-query-limits.js';

describe('ArkData query limits', () => {
    test('arkDataValueBatches splits by the ArkData variable limit', () => {
        const values = Array.from({ length: ARKDATA_MAX_IN_VARIABLES + 5 }, (_, index) => index);
        const batches = arkDataValueBatches(values);
        expect(batches).toHaveLength(2);
        expect(batches[0]).toHaveLength(ARKDATA_MAX_IN_VARIABLES);
        expect(batches[1]).toEqual([
            ARKDATA_MAX_IN_VARIABLES,
            ARKDATA_MAX_IN_VARIABLES + 1,
            ARKDATA_MAX_IN_VARIABLES + 2,
            ARKDATA_MAX_IN_VARIABLES + 3,
            ARKDATA_MAX_IN_VARIABLES + 4
        ]);
        expect(arkDataValueBatches(values, 1)).toHaveLength(values.length);
    });

    test('arkDataSqlLiteral escapes quotes and rejects NUL strings', () => {
        expect(arkDataSqlLiteral("a'b")).toBe("'a''b'");
        expect(arkDataSqlLiteral(null)).toBe('NULL');
        expect(() => arkDataSqlLiteral('a\0b')).toThrow(/NUL/);
        expect(() => arkDataSqlLiteral(Number.NaN)).toThrow(/non-finite/);
    });

    test('arkDataSqlLiteral enforces the inline SQL byte budget', () => {
        const budget = createArkDataInlineSqlBudget(10);
        expect(arkDataSqlLiteral(1, budget)).toBe('1');
        expect(() => arkDataSqlLiteral('long-value', budget)).toThrow(/inline SQL literals/);
    });
});
