import { jest } from '@jest/globals';

export function mockModelAPI() {
    return {
        fetchProviderModels: jest.fn(async () => ['gpt-4o', 'gpt-4o-mini']),
        estimateContextSize: jest.fn(async () => 128000),
        estimateMaxOutputTokens: jest.fn(async () => 16000),
        getModelReasoningEfforts: jest.fn(async () => [])
    };
}

export function dropdownOptions(trigger: HTMLElement) {
    return Array.from(trigger.closest('[data-od-select]')!.querySelectorAll<HTMLButtonElement>('[role="option"]'));
}

export function choose(control: HTMLButtonElement | HTMLInputElement, value: string) {
    if (control.tagName === 'BUTTON' && control.classList.contains('od-dropdown-control')) {
        const option = dropdownOptions(control).find((item) => item.getAttribute('value') === value);
        if (!option) throw new Error(`Missing test option: ${value}`);
        control.click();
        option.click();
        return;
    }
    control.value = value;
    control.dispatchEvent(new Event('input'));
    control.dispatchEvent(new Event('change'));
}

export async function settle() {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
