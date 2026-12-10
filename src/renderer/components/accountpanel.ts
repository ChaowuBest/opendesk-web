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

import { escapeHtml } from '../../common/utils/escape.js';
import { createRendererTranslator, resolveRendererLocale } from '../locale.ts';
import { isAccountFeatureEnabled } from '../utils/account-feature-visibility.ts';
import {
    describeAccountError,
    formatAccountLoginError,
    getAccountApi,
    runAccountLoginFlow,
    resolveLocalizedText,
    splitLoginMethods,
    type AccountApi,
    type AccountLoginField,
    type AccountLoginMethod,
    type AccountSession,
    type AccountUser
} from '../utils/account-login.ts';
import accountPanelCss from '../styles/accountpanel.css?inline';

/**
 * 账号面板组件（自包含、与页面解耦）。
 *
 * 仅用于个人中心：通过 window.accountAPI 拉取登录方式与会话，监听 account:sessionChanged 自刷新。
 * mode 为 nologin 时自隐藏，个人中心保持原样。弹出层支持点击外部 / Escape 关闭。
 */
class AccountPanel extends HTMLElement {
    private readonly root: ShadowRoot;
    private mode: 'personal' | 'enterprise' | 'nologin' = 'nologin';
    private featureEnabled = false;
    private session: AccountSession | null = null;
    private expanded = false;
    private editing = false;
    private confirmLogout = false;
    private showPassword = false;
    private busy = false;
    private error: string | null = null;
    private success: string | null = null;
    private enterpriseBaseUrl = '';
    private enterpriseBaseUrlDraft = '';
    private loginMethods: AccountLoginMethod[] | null = null;
    private loginMethodLoading = false;
    private loginFieldValues: Record<string, string> = {};
    private loginStatusText: string | null = null;
    private loginBrowserUrl: string | null = null;
    private displayNameDraft = '';
    private locale = resolveRendererLocale();
    private t = createRendererTranslator();
    private unsubscribeSession: (() => void) | null = null;

    constructor() {
        super();
        this.root = this.attachShadow({ mode: 'open' });
    }

    connectedCallback(): void {
        this.render();
        document.addEventListener('click', this.handleOutsideClick);
        document.addEventListener('keydown', this.handleKeydown);
        void this.initialize();
    }

    disconnectedCallback(): void {
        this.unsubscribeSession?.();
        this.unsubscribeSession = null;
        document.removeEventListener('click', this.handleOutsideClick);
        document.removeEventListener('keydown', this.handleKeydown);
    }

    private handleOutsideClick = (event: Event): void => {
        const path = event.composedPath();
        if (this.expanded && !path.includes(this)) {
            this.expanded = false;
            this.error = null;
            this.success = null;
            this.render();
        }
    };

    private handleKeydown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' && this.expanded) {
            this.expanded = false;
            this.error = null;
            this.success = null;
            this.render();
        }
    };

    private async initialize(): Promise<void> {
        try {
            const settingAPI = (window as any).settingAPI;
            if (settingAPI?.loadSettingObject) {
                const setting = await settingAPI.loadSettingObject();
                this.locale = resolveRendererLocale(setting);
                this.t = createRendererTranslator(setting);
                this.featureEnabled = isAccountFeatureEnabled(setting);
            }
        } catch {
            // 使用默认语言
        }
        if (!this.featureEnabled) {
            this.render();
            return;
        }
        // 订阅必须独立于首次会话拉取：账号后端（插件）激活晚于页面加载时，
        // 首次 getSession 会失败，此时仍需保证 sessionChanged 推送能够送达面板
        this.subscribeSessionChanged();
        await this.restoreSessionState();
        this.render();
    }

    private subscribeSessionChanged(): void {
        const api: AccountApi | undefined = getAccountApi();
        if (api?.onSessionChanged && !this.unsubscribeSession) {
            this.unsubscribeSession = api.onSessionChanged((session) => {
                this.session = session ?? null;
                this.expanded = false;
                this.editing = false;
                this.confirmLogout = false;
                this.error = null;
                this.success = null;
                this.loginStatusText = null;
                this.render();
            });
        }
    }

    /**
     * 拉取配置与会话。后端未注册（启动竞态）时 getSession 会短暂失败，
     * 带退避地重试若干次；最终失败则保持未登录态等待 sessionChanged 推送。
     */
    private async restoreSessionState(retries = 3): Promise<void> {
        const api: AccountApi | undefined = getAccountApi();
        try {
            if (api?.getConfig) {
                const config = await api.getConfig();
                this.mode = config.mode;
                this.enterpriseBaseUrl = config.enterprise_base_url ?? '';
                this.enterpriseBaseUrlDraft = this.enterpriseBaseUrl;
            }
        } catch {
            // 配置读取失败不阻塞会话恢复
        }
        if (!api?.getSession) return;
        try {
            this.session = (await api.getSession()) ?? null;
        } catch {
            if (retries > 0) {
                await new Promise((resolve) => setTimeout(resolve, 300));
                return this.restoreSessionState(retries - 1);
            }
        }
    }

    private displayName(user: AccountUser): string {
        return user.display_name || user.username;
    }

    private avatarInitial(user: AccountUser): string {
        const name = this.displayName(user);
        return name ? name.charAt(0).toUpperCase() : '?';
    }

    /** 将后端返回的相对头像地址解析为完整 URL（基于会话 base_url 的 origin）。 */
    private resolveAvatarUrl(url: string): string {
        if (/^https?:\/\//i.test(url)) {
            return url;
        }
        try {
            return new URL(url, this.session?.baseUrl).href;
        } catch {
            return url;
        }
    }

    private renderAvatar(user: AccountUser, className: string): string {
        if (user.avatar_url) {
            return `<img class="${className}" src="${escapeHtml(this.resolveAvatarUrl(user.avatar_url))}" alt="">`;
        }
        return `<span class="${className}">${escapeHtml(this.avatarInitial(user))}</span>`;
    }

    private renderTrigger(): string {
        if (this.session) {
            return `<button class="trigger" type="button" data-action="toggle" title="${escapeHtml(this.displayName(this.session.user))}">
                ${this.renderAvatar(this.session.user, 'trigger-avatar')}
                <span class="trigger-name">${escapeHtml(this.displayName(this.session.user))}</span>
            </button>`;
        }
        return `<button class="trigger" type="button" data-action="toggle">
            <span class="trigger-avatar">${escapeHtml(this.t('renderer.account.login'))}</span>
        </button>`;
    }

    private renderProviderButton(method: AccountLoginMethod): string {
        const provider = resolveLocalizedText(method.displayName, this.locale);
        const label = this.t('renderer.account.loginWithProvider', { provider });
        return `<button class="btn btn-provider" type="button" data-browser-method="${escapeHtml(method.id)}" ${this.busy ? 'disabled' : ''}>${escapeHtml(label)}</button>`;
    }

    private renderEnterpriseUrlField(): string {
        return `
            <div class="field">
                <label for="ap-enterprise-url">${escapeHtml(this.t('renderer.account.enterpriseBaseUrl'))}</label>
                <input id="ap-enterprise-url" data-enterprise-base-url type="text" placeholder="https://opendesk.example.com" value="${escapeHtml(this.enterpriseBaseUrlDraft)}">
            </div>
        `;
    }

    private renderLoginField(field: AccountLoginField): string {
        const inputId = `ap-field-${field.id}`;
        const value = this.loginFieldValues[field.id] ?? '';
        const input = `<input id="${inputId}" data-login-field="${escapeHtml(field.id)}" type="${field.type === 'password' && this.showPassword ? 'text' : field.type}" autocomplete="${escapeHtml(field.autocomplete ?? 'off')}" value="${escapeHtml(value)}">`;
        const control =
            field.type === 'password'
                ? `<div class="password-wrap">${input}<button class="password-toggle" type="button" data-action="toggle-password">${escapeHtml(this.showPassword ? this.t('renderer.account.hidePassword') : this.t('renderer.account.showPassword'))}</button></div>`
                : input;
        return `
            <div class="field">
                <label for="${inputId}">${escapeHtml(resolveLocalizedText(field.label, this.locale))}</label>
                ${control}
            </div>
        `;
    }

    private renderLoginForm(): string {
        const { passwordMethod, providerMethods } = splitLoginMethods(this.loginMethods);
        const fields =
            passwordMethod?.type === 'form'
                ? passwordMethod.fields.map((field) => this.renderLoginField(field)).join('')
                : '';
        const hint = this.loginMethodLoading
            ? `<p class="url-info">${escapeHtml(this.t('renderer.account.loadingMethods'))}</p>`
            : '';
        const unavailable = !this.loginMethodLoading && !passwordMethod && providerMethods.length === 0;
        const status = this.loginStatusText ? `<p class="url-info">${escapeHtml(this.loginStatusText)}</p>` : '';
        const browserHint = this.loginBrowserUrl
            ? `<p class="url-info">${escapeHtml(this.t('renderer.account.browserLoginHint'))}</p>
                <div class="actions"><button class="btn btn-ghost" type="button" data-action="copy-login-link">${escapeHtml(this.t('renderer.account.copyLoginLink'))}</button></div>`
            : '';
        const submit = passwordMethod
            ? `<div class="actions">
                    <button class="btn btn-primary" type="submit" data-submit ${this.busy ? 'disabled' : ''}>${escapeHtml(this.busy ? this.t('renderer.account.loggingIn') : this.t('renderer.account.loginSubmit'))}</button>
                </div>`
            : '';
        const providers = providerMethods.length
            ? `<div class="provider-logins">${providerMethods.map((method) => this.renderProviderButton(method)).join('')}</div>`
            : '';
        return `
            <form data-form="login">
                <h2 class="form-title">${escapeHtml(this.t('renderer.account.loginTitle'))}</h2>
                ${this.mode === 'enterprise' ? this.renderEnterpriseUrlField() : ''}
                ${hint}
                ${fields}
                ${status}
                ${browserHint}
                ${this.error ? `<p class="error-text">${escapeHtml(this.error)}</p>` : ''}
                ${unavailable && !this.error ? `<p class="error-text">${escapeHtml(this.t('renderer.account.accountServiceUnavailable'))}</p>` : ''}
                ${submit}
                ${providers}
            </form>
        `;
    }

    private renderDisplayNameEditor(): string {
        return `
            <div class="edit-row">
                <input data-display-name type="text" value="${escapeHtml(this.displayNameDraft)}">
                <button class="btn btn-primary" type="button" data-action="save-display" ${this.busy ? 'disabled' : ''}>${escapeHtml(this.busy ? this.t('renderer.account.saving') : this.t('renderer.account.save'))}</button>
                <button class="btn btn-ghost" type="button" data-action="cancel-edit">${escapeHtml(this.t('renderer.account.cancel'))}</button>
            </div>
            ${this.error ? `<p class="error-text">${escapeHtml(this.error)}</p>` : ''}
            ${this.success ? `<p class="success-text">${escapeHtml(this.success)}</p>` : ''}
        `;
    }

    private renderProfile(): string {
        const user = this.session!.user;
        const email = user.email ? `<div class="profile-email">${escapeHtml(user.email)}</div>` : '';
        return `
            <div class="profile">
                ${this.renderAvatar(user, 'profile-avatar')}
                <div class="profile-main">
                    <div class="profile-name">${escapeHtml(this.displayName(user))}</div>
                    ${email}
                </div>
            </div>
            <div class="profile-section">
                <div class="profile-section-title">${escapeHtml(this.t('renderer.account.profileSettings'))}</div>
                ${
                    this.editing
                        ? this.renderDisplayNameEditor()
                        : `<div class="edit-row">
                        <input data-display-name readonly type="text" value="${escapeHtml(this.displayName(user))}">
                        <button class="btn btn-ghost" type="button" data-action="start-edit">${escapeHtml(this.t('renderer.account.edit'))}</button>
                    </div>`
                }
            </div>
            <div class="logout-row">
                ${
                    this.confirmLogout
                        ? `<div class="confirm-row">
                        <span>${escapeHtml(this.t('renderer.account.confirmLogout'))}</span>
                        <button class="btn btn-confirm" type="button" data-action="do-logout" ${this.busy ? 'disabled' : ''}>${escapeHtml(this.busy ? this.t('renderer.account.loggingOut') : this.t('renderer.account.logout'))}</button>
                        <button class="btn btn-cancel" type="button" data-action="cancel-logout">${escapeHtml(this.t('renderer.account.cancel'))}</button>
                    </div>`
                        : `<button class="btn btn-danger" type="button" data-action="ask-logout">${escapeHtml(this.t('renderer.account.logout'))}</button>`
                }
            </div>
        `;
    }

    private render(): void {
        if (!this.featureEnabled || this.mode === 'nologin') {
            this.root.innerHTML = '';
            return;
        }

        const popover = this.expanded
            ? `<div class="popover" data-popover>
                ${this.session ? this.renderProfile() : this.renderLoginForm()}
            </div>`
            : '';

        this.root.innerHTML = `
            <style>${accountPanelCss}</style>
            <div class="account-panel">
                ${this.renderTrigger()}
                ${popover}
            </div>
        `;
        this.bindEvents();
    }

    private bindEvents(): void {
        this.root.querySelector('[data-action="toggle"]')?.addEventListener('click', (event) => {
            event.stopPropagation();
            this.expanded = !this.expanded;
            this.error = null;
            this.success = null;
            if (this.session && !this.editing) {
                this.displayNameDraft = this.displayName(this.session.user);
            }
            this.render();
            if (!this.session) {
                void this.loadLoginMethods();
            }
        });

        this.root.querySelector('[data-action="toggle-password"]')?.addEventListener('click', (event) => {
            event.stopPropagation();
            this.showPassword = !this.showPassword;
            this.render();
        });

        this.root.querySelectorAll('[data-login-field]').forEach((input) => {
            input.addEventListener('input', (event) => {
                const target = event.target as HTMLInputElement;
                this.loginFieldValues[target.getAttribute('data-login-field') ?? ''] = target.value;
            });
        });
        this.root.querySelectorAll<HTMLButtonElement>('[data-browser-method]').forEach((button) => {
            button.addEventListener('click', (event) => {
                event.preventDefault();
                void this.handleBrowserLogin(button.getAttribute('data-browser-method') ?? '');
            });
        });
        this.root.querySelector('[data-action="copy-login-link"]')?.addEventListener('click', () => {
            const url = this.loginBrowserUrl;
            if (url) void navigator.clipboard?.writeText(url).catch(() => {});
        });
        this.root.querySelector('[data-enterprise-base-url]')?.addEventListener('input', (event) => {
            this.enterpriseBaseUrlDraft = (event.target as HTMLInputElement).value;
        });

        const loginForm = this.root.querySelector<HTMLFormElement>('[data-form="login"]');
        loginForm?.addEventListener('submit', (event) => {
            void this.handleLogin(event);
        });

        this.root.querySelector('[data-action="start-edit"]')?.addEventListener('click', () => {
            this.editing = true;
            this.error = null;
            this.success = null;
            this.render();
        });
        this.root.querySelector('[data-action="cancel-edit"]')?.addEventListener('click', () => {
            this.editing = false;
            this.error = null;
            this.success = null;
            this.render();
        });
        this.root.querySelector('[data-display-name]')?.addEventListener('input', (event: Event) => {
            this.displayNameDraft = (event.target as HTMLInputElement).value;
        });
        this.root.querySelector('[data-action="save-display"]')?.addEventListener('click', () => {
            void this.handleSaveDisplayName();
        });
        this.root.querySelector('[data-action="ask-logout"]')?.addEventListener('click', () => {
            this.confirmLogout = true;
            this.error = null;
            this.render();
        });
        this.root.querySelector('[data-action="cancel-logout"]')?.addEventListener('click', () => {
            this.confirmLogout = false;
            this.render();
        });
        this.root.querySelector('[data-action="do-logout"]')?.addEventListener('click', () => {
            void this.handleLogout();
        });
    }

    /** 打开登录弹层时拉取当前模式的登录方式（成功后缓存）。 */
    private async loadLoginMethods(): Promise<void> {
        if (this.session || this.loginMethodLoading || this.loginMethods) return;
        if (this.mode === 'nologin') return;
        const api: AccountApi | undefined = getAccountApi();
        if (!api?.getLoginMethods) return;
        this.loginMethodLoading = true;
        try {
            this.loginMethods = [
                ...(await api.getLoginMethods(this.mode === 'enterprise' ? 'enterprise' : 'personal'))
            ];
        } catch (error) {
            this.loginMethods = null;
            const translatedMessage = describeAccountError(error, this.t);
            this.error = translatedMessage.trim()
                ? translatedMessage
                : error instanceof Error
                  ? error.message
                  : String(error);
        } finally {
            this.loginMethodLoading = false;
            this.render();
        }
    }

    private async handleLogin(event: Event): Promise<void> {
        event.preventDefault();
        const method = splitLoginMethods(this.loginMethods).passwordMethod;
        if (!method || method.type !== 'form') {
            return;
        }
        const values: Record<string, string> = {};
        for (const field of method.fields) {
            const value = this.loginFieldValues[field.id] ?? '';
            values[field.id] = value;
            if (field.required && !value.trim()) {
                this.error = this.t('renderer.account.loginRequired');
                this.render();
                return;
            }
        }
        await this.performLogin(method, values);
    }

    /** Provider 按钮直接发起浏览器登录，无需再经过表单提交。 */
    private async handleBrowserLogin(methodId: string): Promise<void> {
        const method = this.loginMethods?.find((candidate) => candidate.id === methodId);
        if (!method) {
            return;
        }
        await this.performLogin(method, {});
    }

    private async performLogin(method: AccountLoginMethod, values: Record<string, string>): Promise<void> {
        if (this.busy) {
            return;
        }
        const api: AccountApi | undefined = getAccountApi();
        if (!api?.getLoginMethods || !api?.startLogin || !api?.submitLogin || !api?.pollLogin) {
            this.error = this.t('renderer.account.accountServiceUnavailable');
            this.render();
            return;
        }
        const kind: 'personal' | 'enterprise' = this.mode === 'enterprise' ? 'enterprise' : 'personal';
        const baseUrl = this.enterpriseBaseUrlDraft.trim();
        if (kind === 'enterprise' && !baseUrl) {
            this.error = this.t('renderer.account.enterpriseBaseUrlRequired');
            this.render();
            return;
        }
        this.busy = true;
        this.error = null;
        this.loginStatusText = null;
        this.loginBrowserUrl = null;
        this.render();
        try {
            if (kind === 'enterprise' && baseUrl !== this.enterpriseBaseUrl) {
                await api.configure!({ enterprise_base_url: baseUrl });
                this.enterpriseBaseUrl = baseUrl;
            }
            this.session = await runAccountLoginFlow({
                api,
                kind,
                method,
                values,
                onStatus: (message) => {
                    if (message !== undefined) this.setLoginStatus(message);
                },
                onBrowserUrl: (url) => {
                    this.loginBrowserUrl = url;
                    this.render();
                }
            });
            this.expanded = false;
            this.loginFieldValues = {};
            this.loginStatusText = null;
            this.loginBrowserUrl = null;
        } catch (error) {
            this.loginBrowserUrl = null;
            this.error = formatAccountLoginError(error, this.t, this.t('renderer.account.loginFailed'));
        } finally {
            this.busy = false;
            this.render();
        }
    }

    private setLoginStatus(status: string): void {
        this.loginStatusText = status;
        this.render();
    }

    private async handleSaveDisplayName(): Promise<void> {
        if (this.busy || !this.displayNameDraft) {
            return;
        }
        this.busy = true;
        this.error = null;
        this.success = null;
        this.render();
        try {
            const api: AccountApi | undefined = getAccountApi();
            await api?.updateDisplayName?.(this.displayNameDraft);
            this.editing = false;
            this.success = this.t('renderer.account.saved');
        } catch (error) {
            const translatedMessage = describeAccountError(error, this.t);
            this.error = translatedMessage.trim()
                ? translatedMessage
                : error instanceof Error
                  ? error.message
                  : String(error);
        } finally {
            this.busy = false;
            this.render();
        }
    }

    private async handleLogout(): Promise<void> {
        if (this.busy) {
            return;
        }
        this.busy = true;
        this.error = null;
        this.render();
        try {
            const api: AccountApi | undefined = getAccountApi();
            await api?.logout?.();
            this.session = null;
            this.expanded = false;
            this.confirmLogout = false;
            this.loginFieldValues = {};
            this.loginStatusText = null;
        } catch (error) {
            this.error = error instanceof Error ? error.message : String(error);
        } finally {
            this.busy = false;
            this.render();
        }
    }
}

customElements.define('account-panel', AccountPanel);
