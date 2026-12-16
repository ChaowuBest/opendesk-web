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

import { availableParallelism } from 'node:os';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import type { Config } from 'jest';

// jest 需要 Node 启动时携带 --experimental-vm-modules 才能执行 ESM（default-esm 预设
// 及 src/main 下的原生 .js ESM 源码都依赖它）。npm test 已显式携带该 flag；
// 为让 `npx jest` 等绕过 npm script 的直接调用也能工作，检测到 flag 缺失时
// 以相同参数重启一次 jest：透传 execArgv（保留 IDE 调试用的 --inspect 类 flag）、
// 原样透传命令行参数与退出码，guard 环境变量防止递归。
const vmModulesEnabled = typeof vm.SourceTextModule === 'function';
// npx / node_modules/.bin 调用时 argv[1] 是不带 .js 的入口（.../.bin/jest），
// 只匹配 'jest.js' 会漏掉这类调用，导致重启用不生效、ESM 源码加载失败。
const invokedAsJestCli = /[\\/]jest(\.js)?$/.test(process.argv[1] ?? '');
if (!vmModulesEnabled && invokedAsJestCli && !process.env.OPENDESK_JEST_ESM_REEXEC) {
    const result = spawnSync(
        process.execPath,
        [...process.execArgv, '--experimental-vm-modules', ...process.argv.slice(1)],
        {
            stdio: 'inherit',
            env: { ...process.env, OPENDESK_JEST_ESM_REEXEC: '1' }
        }
    );
    process.exit(result.status ?? 1);
}

const shared: Config = {
    preset: 'ts-jest/presets/default-esm',
    // 自定义环境物化并守护全局定时器绑定：Jest vm + ESM 下恢复 fake timers
    // 可能把 setInterval/clearInterval 从全局上整个删掉（sinon uninstall 的
    // delete 分支），导致裸标识符调用报 "is not defined" 并污染后续测试，
    // 详见 src/tests/stable-timer-environment.js 头部说明
    testEnvironment: '<rootDir>/src/tests/stable-timer-environment.js',
    // 每个测试文件加载前将 OpenDesk 数据目录重定向到一次性临时目录，
    // 防止测试把任务/设置/日志写进真实用户数据（详见 src/tests/test-env.ts）
    setupFiles: ['<rootDir>/src/tests/test-env.ts'],
    // 过滤与被测行为无关的已知 console 噪音（如 KaTeX quirks mode 警告）
    setupFilesAfterEnv: ['<rootDir>/src/tests/console-noise-filter.ts'],
    extensionsToTreatAsEsm: ['.ts', '.tsx'],
    moduleNameMapper: {
        // ?inline / ?raw 后缀（如 ace.css?inline）与裸 .css 一样映射为占位样式文本
        '^.+\\.css(?:\\?raw|\\?inline)?$': '<rootDir>/src/tests/ut/__mocks__/raw-style.ts',
        // 内置插件源码按裸包名引入 SDK；测试环境直接解析到 SDK 源码，避免依赖构建产物
        '^@bitclub\\.ai/opendesk-plugin-sdk$': '<rootDir>/packages/plugin-sdk/src/index.ts',
        '^(\\.{1,2}/.*)\\.js$': '$1',
        '^@earendil-works/pi-tui$': '<rootDir>/src/tests/ut/search/__mocks__/pi-tui-mock.ts'
    },
    transform: {
        // .tsx：生成式 UI 的 React 组件（src/renderer/genui）
        '^.+\\.tsx?$': [
            'ts-jest',
            {
                useESM: true,
                diagnostics: false,
                tsconfig: {
                    module: 'ESNext',
                    moduleResolution: 'bundler',
                    target: 'ES2022',
                    jsx: 'react-jsx',
                    esModuleInterop: true,
                    isolatedModules: true,
                    allowImportingTsExtensions: true,
                    strict: false,
                    skipLibCheck: true,
                    noEmit: true,
                    resolveJsonModule: true,
                    declaration: false,
                    types: ['jest']
                }
            }
        ]
    }
};

const config: Config = {
    // 鸿蒙 PC 只有 8 个大核（其余是能效小核）：Jest 默认 maxWorkers = cpus-1，
    // 在本机会开到 19 个 worker，把大小核一起压满，测试和整机交互都会明显卡顿。
    // 这里按 6 个并发收敛（仍能跑满大核，留 2 核给系统与界面）。
    // Node 的 Platform 类型不含 'openharmony'，需按字符串比较（同 src 内其它鸿蒙分支）
    ...((process.platform as string) === 'openharmony'
        ? {
              maxWorkers: Math.min(6, Math.max(1, availableParallelism() - 1)),
              // Jest 默认单测试 5s 预算在本机偏紧：家目录是 HMDFS，6 个 worker 跑满时
              // 偶发出现几十毫秒的 fs 调用被拖到 5s 以上（write-read-validation 的
              // 最后一条用例实测 19ms 仍会偶发超时）。放宽到 15s，避免把调度抖动
              // 误报成失败；真挂死的用例仍会被 15s 拦下。CI 跑在 Linux 上，保持默认
              // 5s 不放开：那里没有这个抖动，放宽只会让挂死用例多占 CI 时间。
              testTimeout: 15_000
          }
        : {}),
    projects: [
        {
            ...shared,
            displayName: 'unit',
            roots: ['<rootDir>/src/tests'],
            testMatch: ['<rootDir>/src/tests/ut/**/*.test.ts'],
            testPathIgnorePatterns: [
                '/node_modules/',
                '/dist/',
                '/src/tests/ut/search/',
                '/src/tests/ut/node/',
                '/src/tests/ut/devicemgr/node-headless-e2e.test.ts'
            ]
        },
        {
            ...shared,
            displayName: 'search',
            roots: ['<rootDir>/src/tests/ut/search'],
            testMatch: ['<rootDir>/src/tests/ut/search/**/*.test.ts'],
            testPathIgnorePatterns: ['/node_modules/', '/dist/']
        },
        {
            ...shared,
            displayName: 'embedBrowserUse',
            roots: ['<rootDir>/src/common/embedBrowserUse'],
            testMatch: ['<rootDir>/src/common/embedBrowserUse/__tests__/**/*.test.ts'],
            testPathIgnorePatterns: ['/node_modules/', '/dist/']
        }
    ]
};

export default config;
