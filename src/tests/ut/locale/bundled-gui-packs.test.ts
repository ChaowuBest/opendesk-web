import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parse } from 'yaml';
import { parseLocalePackJson } from '../../../common/locale/pack.js';
import { enUs as skills } from '../../../main/applications/skillmgr/locale/en-us.js';
import { enUs as core } from '../../../locale/en-us.js';
import { zhCn as coreZh } from '../../../locale/zh-cn.js';

const packs = new URL('../../../../resources/plugins/language-packs/locales/', import.meta.url);
const categories = parse(
    readFileSync(new URL('../../../../resources/main/applications/recommendation.yaml', import.meta.url), 'utf8')
) as { id: string; items: { id: string }[] }[];

const recommendationKeys = categories.flatMap(({ id, items }) => [
    `renderer.recommendation.${id}.label`,
    ...items.flatMap((item) =>
        ['title', 'description', 'prompt'].map((field) => `renderer.recommendation.${item.id}.${field}`)
    )
]);

const knownKeys = new Set(recommendationKeys);

test.each(readdirSync(packs).filter((name) => name.endsWith('.json')))(
    '%s covers built-in recommendations, skills and prompt controls without orphan keys',
    (file) => {
        const { entries } = parseLocalePackJson(JSON.parse(readFileSync(new URL(file, packs), 'utf8')), file);
        const keys = [
            ...recommendationKeys,
            ...Object.keys(skills).filter(
                (key) =>
                    key.startsWith('renderer.skill.toolDescription.') ||
                    key.startsWith('renderer.skill.builtinDescription.')
            ),
            'renderer.askUser.heading',
            'renderer.askUser.progress',
            'renderer.askUser.custom',
            'renderer.askUser.customHint',
            'renderer.askUser.confirm',
            'renderer.askUser.multiple',
            'renderer.agentInput.submit.sendLabel',
            'tools.askUser.answered',
            'tools.askUser.name',
            'tools.skill.callGUI',
            'tools.skill.loadGUI',
            'market.officialName',
            'renderer.skill.search.resultCount'
        ];
        expect(keys.filter((key) => !entries[key]?.trim())).toEqual([]);
        expect(Object.keys(entries).filter((key) => !knownKeys.has(key))).toEqual([]);
    }
);

const fullPacks = ['de-DE', 'es-419', 'fr-FR', 'id-ID', 'ja-JP', 'ko-KR', 'pt-BR', 'ru-RU', 'tr-TR'].map(
    (tag) => tag + '.json'
);

const domains = new Map<string, Record<string, string>>([['', core]]);
const zhDomains = new Map<string, Record<string, string>>([['', coreZh]]);

function collectSourceKeys(root: string, directory: string, literals: Set<string>, prefixes: Set<string>): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const file = join(directory, entry.name);
        if (entry.isDirectory()) {
            if (
                !['tests', '__tests__', 'node_modules', 'dist'].includes(entry.name) &&
                !['resources/skills', 'resources/plugins/language-packs/locales'].includes(
                    relative(root, file).replace(/\\/g, '/')
                )
            ) {
                collectSourceKeys(root, file, literals, prefixes);
            }
        } else if (
            /\.(?:[cm]?[jt]s[x]?|html|json|ya?ml)$/.test(entry.name) &&
            !/^(?:en-us|zh-cn)\.ts$/.test(entry.name) &&
            !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)
        ) {
            const source = readFileSync(file, 'utf8');
            // AgentInput 按运行状态和发送快捷键拼接占位符，只展开这两个实际使用的后缀。
            for (const [, prefix] of source.matchAll(/['"]placeholder-key['"]:\s*['"]([\w.-]+)['"]/g)) {
                literals.add(`${prefix}.enter`);
                literals.add(`${prefix}.ctrlEnter`);
            }
            for (const [, , key] of source.matchAll(/(['"`])([A-Za-z][\w/-]*(?:\.[\w/-]+)+)\1/g)) {
                literals.add(key);
            }
            for (const [, prefix] of source.matchAll(/`([\w/-]+(?:\.[\w/-]+)*\.)\$\{/g)) {
                if (prefix) prefixes.add(prefix);
            }
            for (const [, prefix] of source.matchAll(/['"]([\w/-]+(?:\.[\w/-]+)*\.)['"]\s*\+/g)) {
                prefixes.add(prefix);
            }
        }
    }
}

test('built-in dictionary keys have production references or documented dynamic consumers', () => {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const literals = new Set<string>();
    const prefixes = new Set<string>();
    for (const directory of ['src', 'resources', 'packages']) {
        collectSourceKeys(root, join(root, directory), literals, prefixes);
    }
    // 事件名来自 GoalEvent.type；只放行已定义的类型，不放行整个前缀。
    const goalState = 'src/main/aikernel/goal/state.ts';
    const goalSource = ts.createSourceFile(
        goalState,
        readFileSync(join(root, goalState), 'utf8'),
        ts.ScriptTarget.Latest
    );
    const event = goalSource.statements.find(
        (node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.text === 'GoalEvent'
    );
    const eventType = event?.members.find(
        (node): node is ts.PropertySignature => ts.isPropertySignature(node) && node.name.getText(goalSource) === 'type'
    )?.type;
    if (eventType && ts.isUnionTypeNode(eventType)) {
        for (const type of eventType.types) {
            if (ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal)) {
                literals.add(`goal.label.event.${type.literal.text}`);
            }
        }
    }

    // 仓库设置用两个配置前缀共享 _k()；只展开实际传入的后缀（包括条件表达式）。
    const components = join(root, 'src/renderer/components');
    const registryFile = 'registryChannelSettings.js';
    const registry = ts.createSourceFile(
        registryFile,
        readFileSync(join(components, registryFile), 'utf8'),
        ts.ScriptTarget.Latest,
        true
    );
    const registryPrefixes = [
        'benchmarkChannelSettings.js',
        'pluginChannelSettings.js',
        'inspirationChannelSettings.js'
    ].map((file) => readFileSync(join(components, file), 'utf8').match(/\bi18n:\s*'([^']+)'/)?.[1]);
    function collectRegistryKeys(node: ts.Node): void {
        if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === '_k'
        ) {
            const argument = node.arguments[0];
            const values = ts.isConditionalExpression(argument) ? [argument.whenTrue, argument.whenFalse] : [argument];
            for (const value of values) {
                if (ts.isStringLiteral(value)) {
                    for (const prefix of registryPrefixes) literals.add(`${prefix}.${value.text}`);
                }
            }
        }
        ts.forEachChild(node, collectRegistryKeys);
    }
    collectRegistryKeys(registry);

    const unreferenced: string[] = [];
    const dynamicPrefixes = [...prefixes];
    for (const [domain, dictionary] of domains) {
        for (const key of Object.keys(dictionary)) {
            const qualified = domain ? `${domain}.${key}` : key;
            if (
                !literals.has(key) &&
                !literals.has(qualified) &&
                !dynamicPrefixes.some((prefix) => key.startsWith(prefix) || qualified.startsWith(prefix))
            ) {
                unreferenced.push(qualified);
            }
        }
    }
    expect(unreferenced.sort()).toEqual([]);
});

beforeAll(async () => {
    const applications = new URL('../../../main/applications/', import.meta.url);
    for (const app of readdirSync(applications)) {
        const dictionary = new URL(app + '/locale/en-us.ts', applications);
        if (existsSync(dictionary)) {
            const { enUs } = await import(`../../../main/applications/${app}/locale/en-us.js`);
            const { zhCn } = await import(`../../../main/applications/${app}/locale/zh-cn.js`);
            domains.set(app, enUs);
            zhDomains.set(app, zhCn);
        }
    }
    for (const [domain, dictionary] of domains) {
        for (const key of Object.keys(dictionary)) {
            knownKeys.add(key);
            if (domain) knownKeys.add(`${domain}.${key}`);
        }
    }
});

test('built-in Chinese and English dictionaries define the same keys', () => {
    for (const [domain, dictionary] of domains) {
        expect({ domain, keys: Object.keys(zhDomains.get(domain)!).sort() }).toEqual({
            domain,
            keys: Object.keys(dictionary).sort()
        });
    }
});

test.each(fullPacks)('%s covers core and application dictionaries with matching placeholders', (file) => {
    const { entries } = parseLocalePackJson(JSON.parse(readFileSync(new URL(file, packs), 'utf8')), file);
    const placeholders = (value: string) => [...new Set(value.match(/\$\{\w+\}/g))].sort().join(',');
    const missing = [];
    const invalidPlaceholders = [];
    for (const [domain, dictionary] of domains) {
        for (const [key, source] of Object.entries(dictionary)) {
            const qualified = domain ? domain + '.' + key : key;
            const translated = entries[qualified] ?? entries[key];
            if (!translated?.trim()) {
                if (source.trim()) missing.push(qualified);
            } else if (key.startsWith('renderer.skill.toolParam.') && source === '${description}') {
                // English uses the schema's original English description. Other languages supply their own.
                if (!translated.trim() || placeholders(translated)) invalidPlaceholders.push(qualified);
            } else if (placeholders(translated) !== placeholders(source)) {
                invalidPlaceholders.push(qualified);
            }
        }
    }
    expect(missing).toEqual([]);
    expect(invalidPlaceholders).toEqual([]);
});

test('the Turkish sidebar uses localized action labels', () => {
    const entries = JSON.parse(readFileSync(new URL('tr-TR.json', packs), 'utf8'));
    expect(entries['renderer.sidebar.newTask']).toBe('Yeni görev');
});
