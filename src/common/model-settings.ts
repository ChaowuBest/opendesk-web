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

type ModelIdentity = [alias: string, provider: string, name: string, type: string];
type ModelRecord = { alias: string; provider_name: string; model_name: string; model_type: string };
type ProviderRecord = { name: string; auth_provider?: unknown };

export type ModelOrder = { kind: 'order'; expected: ModelIdentity[]; permutation: number[] };
export type ModelSettingsChange =
    | ModelOrder
    | {
          kind: 'preference';
          alias: string;
          useAsDefault: boolean;
          reasoningEffort?: string;
      };

export function modelIdentity(model: ModelRecord): ModelIdentity {
    return [model.alias, model.provider_name, model.model_name, model.model_type];
}

export function visibleModelEntries<T extends ModelRecord>(models: T[], providers: ProviderRecord[]) {
    const hidden = new Set(providers.filter((provider) => provider.auth_provider).map((provider) => provider.name));
    return models.map((model, index) => ({ model, index })).filter(({ model }) => !hidden.has(model.provider_name));
}

export function preservesAliasOrder<T extends ModelRecord>(before: T[], after: T[]): boolean {
    const groups = new Map<string, T[]>();
    for (const model of after) {
        if (!groups.has(model.alias)) groups.set(model.alias, []);
        groups.get(model.alias)!.push(model);
    }
    // 运行时取首个同名模型，默认项校验还会看最后一个；排序不应改变任一同名项的相对位置。
    return before
        .slice()
        .reverse()
        .every((model) => groups.get(model.alias)?.pop() === model);
}

export function applyModelOrder<T extends ModelRecord>(
    models: T[],
    providers: ProviderRecord[],
    order: ModelOrder
): T[] | null {
    const visible = visibleModelEntries(models, providers);
    const actual = JSON.stringify(visible.map(({ model }) => modelIdentity(model)));
    if (actual !== JSON.stringify(order.expected)) return null;
    const { permutation } = order;
    if (
        permutation.length !== visible.length ||
        new Set(permutation).size !== visible.length ||
        permutation.some((index) => !Number.isInteger(index) || index < 0 || index >= visible.length)
    )
        return null;
    const next = models.slice();
    visible.forEach(({ index }, i) => {
        next[index] = visible[permutation[i]].model;
    });
    return preservesAliasOrder(models, next) ? next : null;
}
