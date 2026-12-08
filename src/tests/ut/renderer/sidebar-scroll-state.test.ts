import { parseHTML } from 'linkedom';
import { captureSidebarScrollState, restoreSidebarScrollState } from '../../../renderer/sidebarScrollState.js';

test('restores the shared history viewport when task groups are rebuilt', () => {
    const { document } = parseHTML('<div class="sb-task-groups"><section></section></div>');
    const groups = document.querySelector<HTMLElement>('.sb-task-groups')!;
    groups.scrollTop = 48;
    const state = captureSidebarScrollState(document);
    groups.innerHTML = '<section><h3>Today</h3></section>';
    groups.scrollTop = 0;
    restoreSidebarScrollState(document, state);
    expect(groups.scrollTop).toBe(48);
});
