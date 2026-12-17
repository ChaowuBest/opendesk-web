import { expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { scrollMovesAnchor } from '../../../renderer/utils/popover-anchor-scroll.js';

test('跨越嵌套 Shadow DOM 识别锚点的滚动祖先，忽略旁支滚动', () => {
    const { document, window } = parseHTML('<html><body><main></main><aside></aside></body></html>');
    const outer = document.querySelector('main')!;
    const host = outer.appendChild(document.createElement('div'));
    const root = host.attachShadow({ mode: 'open' });
    const inner = root.appendChild(document.createElement('div'));
    const anchor = inner.attachShadow({ mode: 'closed' }).appendChild(document.createElement('button'));

    function movesAnchor(target: Node) {
        let moved: boolean | undefined;
        target.addEventListener(
            'scroll',
            (event) => {
                moved = scrollMovesAnchor(event, anchor);
            },
            { once: true }
        );
        target.dispatchEvent(new window.Event('scroll'));
        return moved;
    }

    expect(movesAnchor(document.querySelector('aside')!)).toBe(false);
    expect(movesAnchor(outer)).toBe(true);
    expect(movesAnchor(host)).toBe(true);
    expect(movesAnchor(inner)).toBe(true);
    expect(movesAnchor(document)).toBe(true);
});
