import { expect, test } from '@jest/globals';
import {
    resolveInspirationDownloadBlock,
    resolveInspirationInstallState
} from '../../../main/applications/inspiration/catalog-common.js';

test('resolveInspirationInstallState covers the three community card states', () => {
    // 本地没装过：下载态
    expect(resolveInspirationInstallState(false, undefined, 1)).toBe('not-installed');
    // 本地与清单同版：已是最新
    expect(resolveInspirationInstallState(true, 1, 1)).toBe('installed');
    // 本地比清单新（例如另一渠道清单还挂着同 id 旧条目）：不算可更新
    expect(resolveInspirationInstallState(true, 2, 1)).toBe('installed');
    // 清单比本地新：可更新
    expect(resolveInspirationInstallState(true, 1, 2)).toBe('update-available');
    // 本地 manifest 损坏读不出版本：无从比较时不提示更新（与插件市场同口径）
    expect(resolveInspirationInstallState(true, undefined, 2)).toBe('installed');
});

test('resolveInspirationDownloadBlock only allows downloads that move the local version forward', () => {
    // 本地没装过：放行
    expect(resolveInspirationDownloadBlock(false, undefined, 1)).toBeUndefined();
    // 与本地同版：拒绝重复下载
    expect(resolveInspirationDownloadBlock(true, 1, 1)).toBe('alreadyInstalled');
    // 清单比本地旧：拒绝降级覆盖
    expect(resolveInspirationDownloadBlock(true, 2, 1)).toBe('versionNotNewer');
    // 清单比本地新：放行（更新）
    expect(resolveInspirationDownloadBlock(true, 1, 2)).toBeUndefined();
    // 本地目录在但 manifest 损坏：读不出版本，放行让下载修复坏案例
    expect(resolveInspirationDownloadBlock(true, undefined, 1)).toBeUndefined();
});
