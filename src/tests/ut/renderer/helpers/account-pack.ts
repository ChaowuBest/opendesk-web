import { expect, jest } from '@jest/globals';

const french = {
    'renderer.account.loginFailed': 'Échec de connexion',
    'renderer.account.errors.credentialsRequired': 'Identifiants requis',
    'renderer.account.loginWithProvider': 'Se connecter avec ${provider}',
    'renderer.account.errors.backendUnavailable': 'Service de compte indisponible',
    'renderer.wizard.loginRequired': 'Veuillez remplir les champs obligatoires'
};

export async function withAccountPack(check: (load: (notify?: boolean) => void) => Promise<void>) {
    const bridge = window as any;
    const { settingAPI, localeAPI } = bridge;
    const unsubscribe = jest.fn();
    let refresh!: () => void;
    let snapshot: object | null = null;
    bridge.settingAPI = {
        ...settingAPI,
        getProviderTemplates: async () => [],
        loadSettingObject: async () => ({ locale: 'fr-FR', debug: { experimental_features: { account: true } } })
    };
    bridge.localeAPI = {
        getLocalePacks: () => snapshot,
        onLocalePacksChanged: (callback: () => void) => {
            refresh = callback;
            return unsubscribe;
        }
    };
    try {
        await check((notify = true) => {
            snapshot = {
                availableLocales: ['en-US', 'zh-CN', 'fr-FR'],
                incrementsByTag: { 'fr-FR': french },
                fallbackByTag: { 'fr-FR': 'en-US' }
            };
            if (notify) refresh();
        });
    } finally {
        document.body.replaceChildren();
        Object.assign(bridge, { settingAPI, localeAPI });
    }
    expect(unsubscribe).toHaveBeenCalledTimes(1);
}
