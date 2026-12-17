import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dedupeByPk } from '../../../../../main/services/storage/lance-maintenance-core.js';

test('dedupeByPk: a batch without duplicates is returned as is (same array, not copied)', () => {
    const records = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    assert.equal(
        dedupeByPk(records, (r) => r.id),
        records
    );
});

test('dedupeByPk: the first occurrence wins and later duplicates are dropped', () => {
    const records = [
        { id: 'a', n: 1 },
        { id: 'b', n: 2 },
        { id: 'a', n: 3 },
        { id: 'b', n: 4 },
        { id: 'a', n: 5 },
        { id: 'c', n: 6 }
    ];
    assert.deepEqual(
        dedupeByPk(records, (r) => r.id),
        [
            { id: 'a', n: 1 },
            { id: 'b', n: 2 },
            { id: 'c', n: 6 }
        ]
    );
    // 入参不被修改
    assert.equal(records.length, 6);
});

test('dedupeByPk: the order of the kept records follows their first occurrence', () => {
    const records = [{ id: 'z' }, { id: 'm' }, { id: 'z' }, { id: 'a' }, { id: 'm' }];
    assert.deepEqual(
        dedupeByPk(records, (r) => r.id).map((r) => r.id),
        ['z', 'm', 'a']
    );
});

test('dedupeByPk: an empty batch returns an empty array', () => {
    assert.deepEqual(
        dedupeByPk([], (r: { id: string }) => r.id),
        []
    );
});
