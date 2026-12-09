import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { parse } from 'yaml';
import { parseLocalePackJson } from '../../../common/locale/pack.js';
import { enUs as skills } from '../../../main/applications/skillmgr/locale/en-us.js';
import { enUs as core } from '../../../locale/en-us.js';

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

test.each(readdirSync(packs).filter((name) => name.endsWith('.json')))(
    '%s covers built-in recommendations, skills and prompt controls',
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
    }
);

const fullPacks = ['de-DE', 'fr-FR', 'id-ID', 'ja-JP', 'ko-KR', 'ru-RU', 'tr-TR'].map((tag) => tag + '.json');

const domains = new Map<string, Record<string, string>>([['', core]]);

beforeAll(async () => {
    const applications = new URL('../../../main/applications/', import.meta.url);
    for (const app of readdirSync(applications)) {
        const dictionary = new URL(app + '/locale/en-us.ts', applications);
        if (existsSync(dictionary)) {
            const { enUs } = await import(`../../../main/applications/${app}/locale/en-us.js`);
            domains.set(app, enUs);
        }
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
    expect(entries['renderer.sidebar.apps']).toBe('Uygulamalar');
    expect(entries['renderer.sidebar.skills']).toBe('Beceriler');
});
