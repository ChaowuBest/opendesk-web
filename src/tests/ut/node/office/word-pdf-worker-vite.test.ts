import { execFileSync } from 'node:child_process';
import test from 'node:test';

// Jenkins 在合并 PR 前加载目标分支的 Jenkinsfile。旧流水线仍按此路径启动
// node:test，待目标分支切换到新版流水线后即可删除这个兼容入口。
test('Word PDF worker cold Vite startup', () => {
    execFileSync(
        process.execPath,
        [
            '--import',
            'tsx',
            'scripts/run-tests.ts',
            process.execPath,
            '--experimental-vm-modules',
            '--disable-warning=ExperimentalWarning',
            'node_modules/jest/bin/jest.js',
            '--runInBand',
            '--runTestsByPath',
            'src/tests/ut/office/office-editor-react-prebundle.test.ts'
        ],
        { stdio: 'inherit' }
    );
});
