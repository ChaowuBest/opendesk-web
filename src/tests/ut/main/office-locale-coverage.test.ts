import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import { resolveOpenDeskOfficeLocale } from '@bitclub.ai/opendesk-office/locale';
import { BUILTIN_LOCALES } from '../../../common/locale/pack.js';

const packs = fileURLToPath(new URL('../../../../resources/plugins/language-packs/locales/', import.meta.url));
const packedLocales = readdirSync(packs)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -5));

describe('OpenDesk Office locale coverage', () => {
    it.each(['es-419', 'ro-RO'])('preserves the Office locale for an installed %s language pack', (locale) => {
        expect(resolveOpenDeskOfficeLocale(locale)).toBe(locale);
    });

    it.each([...BUILTIN_LOCALES, ...packedLocales])('matches the packaged OpenDesk locale %s', (locale) => {
        expect(resolveOpenDeskOfficeLocale(locale)).toBe(locale);
    });
});
