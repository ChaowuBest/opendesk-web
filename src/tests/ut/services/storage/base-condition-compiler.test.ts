import { describe, expect, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { BaseIndexDB } from '../../../../main/services/storage/base-index-db.js';
import { BaseIndexDBWasm } from '../../../../main/services/storage/base-index-db-wasm.js';
import { BaseIndexDBArkdata } from '../../../../main/services/storage/base-index-db-arkdata.js';
import { BaseIndexDBHm } from '../../../../main/services/storage/base-index-db-hm.js';

describe('storage backend condition compiler', () => {
    test('BaseIndexer and each backend load independently in a fresh process', () => {
        for (const name of [
            'base-indexer',
            'base-index-db',
            'base-index-db-wasm',
            'base-index-db-arkdata',
            'base-index-db-hm'
        ]) {
            const url = new URL(`../../../../main/services/storage/${name}.ts`, import.meta.url).href;
            execFileSync(
                process.execPath,
                ['--import', 'tsx', '--input-type=module', '-e', `await import(${JSON.stringify(url)});`],
                {
                    timeout: 15_000,
                    stdio: 'pipe'
                }
            );
        }
    });

    for (const DB of [BaseIndexDB, BaseIndexDBWasm, BaseIndexDBArkdata, BaseIndexDBHm]) {
        // Only exercise SQL compilation: no constructors, bridges, device access or databases.
        const compiler = Object.assign(Object.create(DB.prototype), {
            validFields: ['filename', 'ref_count', 'modified']
        });
        describe(DB.name, () => {
            test('OR compilation retains grouping, binding order and outer AND', () => {
                const result = compiler.buildWhereClause([
                    { field: 'ref_count', operator: '>', value: 0 },
                    {
                        or: [
                            { field: 'filename', operator: 'like', value: "%x' OR 1=1 --%" },
                            { field: 'modified', operator: 'between', value: [10, 20] }
                        ]
                    },
                    {
                        or: [
                            { field: 'filename', operator: '=', value: 'memo' },
                            { field: 'filename', operator: 'in', value: ['a', 'b'] }
                        ]
                    }
                ]);
                expect(result).toEqual({
                    whereClause:
                        'ref_count > ? AND (filename LIKE ? OR modified BETWEEN ? AND ?) AND (filename = ? OR filename IN (?, ?))',
                    params: [0, "%x' OR 1=1 --%", 10, 20, 'memo', 'a', 'b']
                });
                expect(compiler.buildWhereClause([{ or: [{ field: 'filename', operator: '=', value: 'a' }] }])).toEqual(
                    {
                        whereClause: '(filename = ?)',
                        params: ['a']
                    }
                );
                for (const condition of [
                    { or: [] },
                    { or: [{ or: [{ field: 'filename', operator: '=', value: 'a' }] }] },
                    { or: [{ field: 'unknown', operator: '=', value: 'a' }] }
                ]) {
                    expect(() => compiler.buildWhereClause([condition])).toThrow();
                }
            });

            test('literal contains escapes user characters without changing LIKE', () => {
                expect(
                    compiler.buildWhereClause([
                        {
                            or: [
                                { field: 'filename', operator: 'contains_literal', value: String.raw`a\b_100%'` },
                                { field: 'filename', operator: 'contains_literal', value: '报告' }
                            ]
                        },
                        { field: 'filename', operator: 'like', value: '%_%' }
                    ])
                ).toEqual({
                    whereClause:
                        DB === BaseIndexDBArkdata
                            ? String.raw`(filename LIKE '%a\b _100 %''%' ESCAPE ' ' OR filename LIKE ? ESCAPE '\') AND filename LIKE ?`
                            : "(filename LIKE ? ESCAPE '\\' OR filename LIKE ? ESCAPE '\\') AND filename LIKE ?",
                    params:
                        DB === BaseIndexDBArkdata ? ['%报告%', '%_%'] : [String.raw`%a\\b\_100\%'%`, '%报告%', '%_%']
                });
                for (const value of [null, 1, [], {}]) {
                    expect(() =>
                        compiler.buildWhereClause([{ field: 'filename', operator: 'contains_literal', value }])
                    ).toThrow(/requires a string/);
                }
            });
        });
    }

    test('BaseIndexDBArkdata: oversized IN conditions respect the bind-variable budget', () => {
        const compiler = Object.assign(Object.create(BaseIndexDBArkdata.prototype), {
            validFields: ['filename']
        });
        const first = Array.from({ length: 600 }, (_, index) => `first-${index}`);
        const second = Array.from({ length: 600 }, (_, index) => (index === 350 ? "second'quote" : `second-${index}`));
        const result = compiler.buildWhereClause([
            { field: 'filename', operator: 'in', value: first },
            { field: 'filename', operator: 'in', value: second }
        ]);
        expect(result.params).toHaveLength(900);
        expect(result.whereClause.match(/\?/g) ?? []).toHaveLength(900);
        expect(result.whereClause).toContain("'second-300'");
        expect(result.whereClause).toContain("'second''quote'");

        const orResult = compiler.buildWhereClause([
            { field: 'filename', operator: 'like', value: '%x%' },
            {
                or: [
                    {
                        field: 'filename',
                        operator: 'in',
                        value: Array.from({ length: 900 }, (_, index) => `or-${index}`)
                    },
                    { field: 'filename', operator: '=', value: 'plain' }
                ]
            }
        ]);
        expect(orResult.params).toHaveLength(900);
        expect(orResult.whereClause.match(/\?/g) ?? []).toHaveLength(900);
        expect(orResult.whereClause).toContain("filename = 'plain'");
    });
});
