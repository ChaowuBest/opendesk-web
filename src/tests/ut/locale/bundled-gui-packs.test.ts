import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'yaml';
import { parseLocalePackJson } from '../../../common/locale/pack.js';
import { enUs as skills } from '../../../main/applications/skillmgr/locale/en-us.js';
import { enUs as core } from '../../../locale/en-us.js';
import { enUs as builtin } from '../../../main/applications/builtin/locale/en-us.js';
import { enUs as channelmgr } from '../../../main/applications/channelmgr/locale/en-us.js';
import { enUs as knowledgebase } from '../../../main/applications/knowledgebase/locale/en-us.js';
import { enUs as mailbox } from '../../../main/applications/mailbox/locale/en-us.js';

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

test.each(fullPacks)('%s localizes tool cards and profile controls without English fallback', (file) => {
    const { entries } = parseLocalePackJson(JSON.parse(readFileSync(new URL(file, packs), 'utf8')), file);
    const expected = Object.fromEntries([
        ...Object.entries(core).filter(
            ([key]) =>
                [
                    'nodeCard.',
                    'taskCard.',
                    'planCard.',
                    'filemgr.card.',
                    'renderer.personal.',
                    'renderer.taskview.output.',
                    'channel.status.',
                    'permission.prompt.'
                ].some((prefix) => key.startsWith(prefix)) ||
                key === 'renderer.wizard.createTask' ||
                key === 'sp.channel.runtimeField'
        ),
        ...Object.entries({ builtin, channelmgr, knowledgebase, mailbox }).flatMap(([app, dictionary]) =>
            Object.entries(dictionary)
                .filter(([key]) => key.startsWith('card.'))
                .map(([key, value]) => [app + '.' + key, value])
        )
    ]);
    const placeholders = (value: string) => [...new Set(value.match(/\$\{\w+\}/g))].sort();
    expect(Object.keys(expected).filter((key) => !entries[key]?.trim())).toEqual([]);
    for (const [key, value] of Object.entries(expected)) {
        expect({ [key]: placeholders(entries[key]) }).toEqual({ [key]: placeholders(value) });
    }
});
