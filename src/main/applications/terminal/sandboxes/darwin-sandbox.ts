/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of the software at http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { getLogDirectory, getOpendeskDirectory } from '../../../utils/setting.js';
import type { TaskState } from '../../../aikernel/states/tasks.js';
import { t } from '../locale/index.js';
import { createSandboxDecideEndpoint } from './sandbox-decide.js';
import { policyTextLinux } from './dynabox-policy.js';
import { serializePolicyForSandbox } from './policy-guard.js';
import type { DynamicSandboxLaunch } from './linux-sandbox.js';
import { sandboxUnavailableError } from './sandbox-errors.js';
import { normalizeTrashExcludeDirs } from './trash-exclude.js';

export type { DynamicSandboxLaunch };

/**
 * 解析 darwin 动态沙箱 dylib：
 * - 开发运行：native/darwin/sandbox/runtime/dynobox-darwin.dylib
 * - 安装包：resources/sandbox/dynobox-darwin.dylib（由 forge stageDarwinSandboxResource 落盘）
 */
export function resolveDarwinSandboxDylib(): string | null {
    const electronProcess = process as NodeJS.Process & {
        defaultApp?: boolean;
        resourcesPath?: string;
    };
    const dev = path.join(
        process.env.INIT_CWD || process.cwd(),
        'native',
        'darwin',
        'sandbox',
        'runtime',
        'dynobox-darwin.dylib'
    );
    if (electronProcess.defaultApp === true) {
        return fs.existsSync(dev) ? dev : null;
    }
    // resourcesPath 缺失时 path.join 会产出相对路径，可能误中工作目录同名文件
    const packaged = electronProcess.resourcesPath
        ? path.join(electronProcess.resourcesPath, 'sandbox', 'dynobox-darwin.dylib')
        : null;
    if (packaged && fs.existsSync(packaged)) return packaged;
    return fs.existsSync(dev) ? dev : null;
}

/** Mach-O 代码签名 CodeDirectory flags（_dyld_interpose 判定所需的子集） */
const CS_ADHOC = 0x00000002;
const CS_RUNTIME = 0x10000;
const CS_LINKER_SIGNED = 0x20000;

interface MachOCodeFlags {
    flags: number;
}

function readU32(buffer: Buffer, offset: number, bigEndian = false): number {
    return bigEndian ? buffer.readUInt32BE(offset) : buffer.readUInt32LE(offset);
}

/** 读 u64 偏移（fat_arch_64）：Number 安全上限内（Mach-O 文件 < 2^53）直接转 */
function readU64BEAsNumber(buffer: Buffer, offset: number): number {
    const big = buffer.readBigUInt64BE(offset);
    return Number(big);
}

/** 打开文件并读取指定偏移的 Buffer；文件尾允许短读，读取失败返回 null */
function readChunk(fd: number, offset: number, length: number): Buffer | null {
    const buffer = Buffer.alloc(length);
    const bytes = fs.readSync(fd, buffer, 0, length, offset);
    return bytes > 0 ? buffer.subarray(0, bytes) : null;
}

/**
 * 读取 Mach-O（含 fat）目标架构 slice 的 CodeDirectory flags。
 * 解析规则与原生侧 boxdylib.c 的 read_code_flags 一致；失败返回 null
 * （非 Mach-O 如脚本，由调用方按"无需重签"处理）。
 *
 * 按需分块读取（header ≤ 4KB、签名区 ≤ 64KB），不限文件大小——整读大文件
 * 会把内存峰值拉到数 MB 且签名区可能落在窗口外。
 */
export function readCodeDirectoryFlags(
    filePath: string,
    arch: NodeJS.Architecture = process.arch
): MachOCodeFlags | null {
    let fd: number;
    try {
        fd = fs.openSync(filePath, 'r');
    } catch {
        return null;
    }
    try {
        const head = readChunk(fd, 0, 4096);
        if (!head || head.length < 32) return null;
        const magic = readU32(head, 0);
        let sliceOffset = 0;
        const wantCpuType = arch === 'arm64' ? 0x0100000c : 0x01000007;
        const isFat32 = magic === 0xcafebabe || magic === 0xbebafeca;
        const isFat64 = magic === 0xcafebabf || magic === 0xbfbafecb;
        if (isFat32 || isFat64) {
            // fat：header 8 字节（大端）+ fat_arch 20 / fat_arch_64 32 字节每项
            const nfat = head.readUInt32BE(4);
            const entrySize = isFat64 ? 32 : 20;
            if (nfat > 16 || 8 + nfat * entrySize > head.length) return null;
            let found = false;
            for (let i = 0; i < nfat; i++) {
                const entry = 8 + i * entrySize;
                const cputype = readU32(head, entry, true);
                if (cputype === wantCpuType) {
                    // offset 在 entry + 8（fat_arch）/+ 8（fat_arch_64 同位）
                    sliceOffset = isFat64 ? readU64BEAsNumber(head, entry + 8) : readU32(head, entry + 8, true);
                    found = true;
                    break;
                }
            }
            if (!found) return null;
        }
        const sliceHead = readChunk(fd, sliceOffset, 32);
        if (!sliceHead) return null;
        const sliceMagic = readU32(sliceHead, 0);
        if (
            sliceMagic !== 0xfeedfacf &&
            sliceMagic !== 0xcffaedfe &&
            sliceMagic !== 0xfeedface &&
            sliceMagic !== 0xcefaedfe
        ) {
            return null;
        }
        const swap = sliceMagic === 0xcffaedfe || sliceMagic === 0xcefaedfe;
        const ncmds = readU32(sliceHead, 16, swap);
        if (ncmds > 4096) return null;
        const headerSize = sliceMagic === 0xfeedfacf || sliceMagic === 0xcffaedfe ? 32 : 28;
        // sizeofcmds 在 mach_header 偏移 20：精确按其大小读 LC 表（超大 dylib 的
        // LC 表可超 64KB，固定窗口会把"命令越界"误判为解析失败 → 漏重签）
        const sizeofcmds = readU32(sliceHead, 20, swap);
        if (sizeofcmds === 0 || sizeofcmds > 32 * 1024 * 1024) return null;
        const lcBuffer = readChunk(fd, sliceOffset + headerSize, sizeofcmds);
        if (!lcBuffer || lcBuffer.length < sizeofcmds) return null;
        let pos = 0;
        for (let i = 0; i < ncmds; i++) {
            if (pos + 8 > lcBuffer.length) return null;
            const cmd = readU32(lcBuffer, pos, swap);
            const cmdsize = readU32(lcBuffer, pos + 4, swap);
            if (cmdsize < 8 || pos + cmdsize > lcBuffer.length) return null;
            if (cmd === 0x1d) {
                // LC_CODE_SIGNATURE：linkedit_data_command = {cmd, cmdsize, dataoff, datasize}
                const dataoff = readU32(lcBuffer, pos + 8, swap);
                // 签名 blob 统一大端；CS_SuperBlob = {magic, length, count, index[]}
                const superBlob = readChunk(fd, sliceOffset + dataoff, 12);
                if (!superBlob) return null;
                const superMagic = readU32(superBlob, 0, true);
                if (superMagic !== 0xfade0cc0) return null;
                const count = readU32(superBlob, 8, true);
                const indexBuffer = readChunk(fd, sliceOffset + dataoff + 12, Math.min(count, 16) * 8);
                if (!indexBuffer) return null;
                for (let s = 0; s < count && s < 16; s++) {
                    const type = readU32(indexBuffer, s * 8, true);
                    if (type !== 0) continue; // 0 = CSSLOT_CODEDIRECTORY
                    const cdOffset = readU32(indexBuffer, s * 8 + 4, true);
                    const cd = readChunk(fd, sliceOffset + dataoff + cdOffset, 16);
                    if (!cd) return null;
                    // CodeDirectory = {magic, length, version, flags}
                    return { flags: readU32(cd, 12, true) };
                }
                return null;
            }
            pos += cmdsize;
        }
        return null;
    } catch {
        return null;
    } finally {
        try {
            fs.closeSync(fd);
        } catch {
            // 关闭失败不影响结果
        }
    }
}

/**
 * 二进制是否需要 复制+adhoc 重签 后才能被 DYLD 注入：
 * - 平台二进制（无 CS_ADHOC）或 hardened runtime（CS_RUNTIME）：需要；
 * - linker-signed / 普通签名：直接注入。
 * 读不到签名（脚本等）返回 false——脚本由解释器执行，走沙箱内 shebang 改写。
 */
export function needsExecResign(filePath: string, arch: NodeJS.Architecture = process.arch): boolean {
    const parsed = readCodeDirectoryFlags(filePath, arch);
    if (!parsed) return false;
    if (parsed.flags & CS_LINKER_SIGNED) return false;
    if (!(parsed.flags & CS_ADHOC) || parsed.flags & CS_RUNTIME) return true;
    return false;
}

/**
 * 扫描 @executable_path 依赖的最大上跳级数（`../` 个数），解析规则与原生侧
 * boxdylib.c 的 scan_executable_path_max_ups 一致：副本目录必须镜像原文件
 * 相同深度的目录层级，否则相对依赖解析越出缓存根（链接建到缓存根上）或断链。
 * 宿主侧与沙箱内共用同一副本路径，两侧的层级必须由同一规则算出。
 */
export function scanExecutablePathMaxUps(filePath: string, arch: NodeJS.Architecture = process.arch): number {
    let fd: number;
    try {
        fd = fs.openSync(filePath, 'r');
    } catch {
        return 0;
    }
    try {
        const head = readChunk(fd, 0, 4096);
        if (!head || head.length < 32) return 0;
        const magic = readU32(head, 0);
        let sliceOffset = 0;
        const wantCpuType = arch === 'arm64' ? 0x0100000c : 0x01000007;
        const isFat32 = magic === 0xcafebabe || magic === 0xbebafeca;
        const isFat64 = magic === 0xcafebabf || magic === 0xbfbafecb;
        if (isFat32 || isFat64) {
            const nfat = head.readUInt32BE(4);
            const entrySize = isFat64 ? 32 : 20;
            if (nfat > 16 || 8 + nfat * entrySize > head.length) return 0;
            let found = false;
            for (let i = 0; i < nfat; i++) {
                const entry = 8 + i * entrySize;
                if (readU32(head, entry, true) !== wantCpuType) continue;
                sliceOffset = isFat64 ? readU64BEAsNumber(head, entry + 8) : readU32(head, entry + 8, true);
                found = true;
                break;
            }
            if (!found) return 0;
        }
        const sliceHead = readChunk(fd, sliceOffset, 32);
        if (!sliceHead || sliceHead.length < 32) return 0;
        const sliceMagic = readU32(sliceHead, 0);
        if (
            sliceMagic !== 0xfeedfacf &&
            sliceMagic !== 0xcffaedfe &&
            sliceMagic !== 0xfeedface &&
            sliceMagic !== 0xcefaedfe
        ) {
            return 0;
        }
        const swap = sliceMagic === 0xcffaedfe || sliceMagic === 0xcefaedfe;
        const ncmds = readU32(sliceHead, 16, swap);
        if (ncmds > 4096) return 0;
        const headerSize = sliceMagic === 0xfeedfacf || sliceMagic === 0xcffaedfe ? 32 : 28;
        const sizeofcmds = readU32(sliceHead, 20, swap);
        if (sizeofcmds === 0 || sizeofcmds > 32 * 1024 * 1024) return 0;
        const lcBuffer = readChunk(fd, sliceOffset + headerSize, sizeofcmds);
        if (!lcBuffer || lcBuffer.length < sizeofcmds) return 0;
        let maxUps = 0;
        let pos = 0;
        for (let i = 0; i < ncmds; i++) {
            if (pos + 8 > lcBuffer.length) break;
            const cmd = readU32(lcBuffer, pos, swap);
            const cmdsize = readU32(lcBuffer, pos + 4, swap);
            if (cmdsize < 8 || pos + cmdsize > lcBuffer.length) break;
            // LC_LOAD_DYLIB / LC_LOAD_WEAK_DYLIB：
            // dylib_command = {cmd, cmdsize, dylib{name.offset, timestamp, current, compat}}
            if ((cmd === 0xc || cmd === 0x80000018) && cmdsize >= 8 + 16 + 2) {
                const nameOffset = readU32(lcBuffer, pos + 8, swap);
                if (nameOffset < cmdsize) {
                    const raw = lcBuffer.toString('utf8', pos + nameOffset, Math.min(lcBuffer.length, pos + cmdsize));
                    const nul = raw.indexOf('\u0000');
                    const name = nul >= 0 ? raw.slice(0, nul) : raw;
                    if (name.startsWith('@executable_path/')) {
                        let rest = name.slice('@executable_path/'.length);
                        let ups = 0;
                        while (rest === '..' || rest.startsWith('../')) {
                            ups++;
                            rest = rest === '..' ? '' : rest.slice(3);
                        }
                        if (ups > maxUps) maxUps = ups;
                    }
                }
            }
            pos += cmdsize;
        }
        return maxUps;
    } catch {
        return 0;
    } finally {
        try {
            fs.closeSync(fd);
        } catch {
            // 关闭失败不影响结果
        }
    }
}

function sha256Hex(filePath: string): string | null {
    try {
        // 流式哈希：平台二进制（/bin/zsh 约 3MB）整读入内存无必要
        const hash = crypto.createHash('sha256');
        const fd = fs.openSync(filePath, 'r');
        try {
            const buffer = Buffer.alloc(1024 * 1024);
            for (;;) {
                const bytes = fs.readSync(fd, buffer, 0, buffer.length, null);
                if (bytes <= 0) break;
                hash.update(buffer.subarray(0, bytes));
            }
        } finally {
            fs.closeSync(fd);
        }
        return hash.digest('hex');
    } catch {
        return null;
    }
}

/**
 * 重签副本的同级资源镜像（与原生侧 boxdylib.c 的 bridge_sibling_resources
 * 对应，两侧共用同一 marker 格式、缓存目录与镜像布局）：
 *
 * 重签副本只复制二进制本体，而大量 CLI 运行时会按自身可执行路径读取同级
 * 资源——Go 单二进制（typescript-go 的 lib.d.ts 与 lib/ 下的声明文件）用
 * os.Executable() 的目录找 bundled 资源，缺失直接 panic；Rust/.NET 自包含
 * 发布同理读同级的 *.dat / locales。副本目录里镜像原目录的资源结构：数据
 * 文件用 symlink 指回原路径，子目录用真实目录逐层镜像。
 *
 * 只镜像"非隐藏的数据文件"：隐藏条目（沙箱自身产物、.env/私钥之类）与带
 * 可执行位的常规文件一律跳过——可执行文件各自走 resign 复制重签，把它们的
 * symlink 放进缓存目录会让沙箱内进程以缓存路径执行未重签的宿主程序，而
 * 策略判定按字面路径匹配（不解析 symlink），等于绕过执行审批。
 *
 * marker 记录已镜像的原目录，命中即返回（exec / cold start 热路径不扫目录）。
 * 换原目录、v1 迁移时重建：先建（原子替换/新建）后删（摘掉不属于当前原
 * 目录的链接），读者不会经历资源消失的窗口。
 *
 * 已知边界：marker 命中后不扫原目录，新增资源文件不会自动出现（同名文件被
 * 替换则 symlink 自动生效；删掉 marker 可强制重建）。宿主侧不重建
 * @executable_path dylib 桥接——本函数只用于启动沙箱 shell（zsh/bash 无此类
 * 依赖），多段 dylib 依赖由沙箱内原生侧按 load commands 处理。
 */
const BRIDGE_MARKER_NAME = '.opendesk-bridged';
/** marker 版本：v2 起只镜像非隐藏的数据资源（真实目录 + 文件 symlink），
 * v1 是原目录条目的扁平 symlink，语义不兼容，读到 v1 一律重建 */
const BRIDGE_MARKER_VERSION = 'v2';
/** 单层镜像条目上限（含递归）：超限的那一层整体跳过、其它层照常（祖先层
 * /opt/homebrew、/usr 常上千条，不能让它吃掉同级资源层的预算）；每层都超限
 * 时不写 marker，下次重试 */
const BRIDGE_MAX_ENTRIES = 1024;
/** 镜像递归深度上限：bundled 资源目录（lib/、locales/）通常 1~2 层 */
const BRIDGE_MAX_DEPTH = 3;
/** 镜像祖先层数上限（与原侧 scan_executable_path_max_ups 的语义对称） */
const BRIDGE_MAX_UPS = 8;
/** 原子替换用的同目录临时链接前缀（镜像与删除阶段都跳过 . 开头条目） */
const BRIDGE_TMP_PREFIX = '.opendesk-link.';

/**
 * 条目是否参与镜像：只认"非隐藏的数据文件 + 目录"，null 表示跳过。
 * 可执行性按权限位（mode & 0111）判定而**不看文件类型**：bundled 资源
 * （*.d.ts / *.dat / locales）正常是 0644，带可执行位的资源文件极少；若遇到
 * 这类资源被判跳过导致 CLI 缺文件，改为读文件头（Mach-O 魔数 / shebang）
 * 判定即可，两侧需同步。
 */
function bridgeEntryStat(name: string, fullPath: string): fs.Stats | null {
    if (name.startsWith('.')) return null;
    let stat: fs.Stats;
    try {
        // stat 跟随 symlink：原目录里的 symlink 条目按真实类型处理
        stat = fs.statSync(fullPath);
    } catch {
        return null;
    }
    if (stat.isDirectory()) return stat;
    if (!stat.isFile()) return null;
    return (stat.mode & 0o111) === 0 ? stat : null;
}

interface BridgeMarker {
    version: string;
    origDir: string;
}

function readBridgeMarker(copyDir: string): BridgeMarker | null {
    try {
        const [version, origDir] = fs.readFileSync(path.join(copyDir, BRIDGE_MARKER_NAME), 'utf8').split('\n');
        if (!version || !origDir) return null;
        return { version, origDir };
    } catch {
        return null;
    }
}

function writeBridgeMarker(copyDir: string, origDir: string): void {
    const target = path.join(copyDir, BRIDGE_MARKER_NAME);
    const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
    try {
        fs.writeFileSync(tmp, `${BRIDGE_MARKER_VERSION}\n${origDir}\n`);
        fs.renameSync(tmp, target);
    } catch {
        try {
            fs.rmSync(tmp, { force: true });
        } catch {
            // 清理失败可忽略：临时文件由系统清理
        }
    }
}

let bridgeLinkSeq = 0;

/**
 * symlink 原子替换：先建同目录临时链接再 rename 覆盖。读者只会看到旧目标或
 * 新目标，不会看到链接缺失（rename 覆盖既有 symlink 是原子操作）。
 */
function bridgeReplaceLink(target: string, linkPath: string): void {
    try {
        const stat = fs.lstatSync(linkPath);
        // 副本本体等常规文件绝不动；已是目标链接则无需处理
        if (!stat.isSymbolicLink() || fs.readlinkSync(linkPath) === target) return;
    } catch {
        // 不存在：直接建
    }
    const tmp = path.join(path.dirname(linkPath), `${BRIDGE_TMP_PREFIX}${process.pid}.${bridgeLinkSeq++}`);
    try {
        fs.rmSync(tmp, { force: true });
        fs.symlinkSync(target, tmp);
        fs.renameSync(tmp, linkPath);
    } catch {
        try {
            fs.rmSync(tmp, { force: true });
        } catch {
            // 清理失败可忽略
        }
    }
}

/** 预算预扫描：整棵镜像树的条目数超过预算时返回 false（调用方整体放弃） */
function countBridgeTree(
    origDir: string,
    skipName: string | null,
    depth: number,
    budget: { remaining: number }
): boolean {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(origDir, { withFileTypes: true });
    } catch {
        return true;
    }
    for (const entry of entries) {
        if (skipName !== null && entry.name === skipName) continue;
        const full = path.join(origDir, entry.name);
        const stat = bridgeEntryStat(entry.name, full);
        if (!stat) continue;
        if (--budget.remaining < 0) return false;
        if (stat.isDirectory() && depth < BRIDGE_MAX_DEPTH && !countBridgeTree(full, null, depth + 1, budget)) {
            return false;
        }
    }
    return true;
}

/** 建镜像：数据文件用 symlink（原子替换），子目录用真实目录再逐层镜像 */
function linkBridgeTree(origDir: string, copyDir: string, skipName: string | null, depth: number): void {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(origDir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        if (skipName !== null && entry.name === skipName) continue;
        const full = path.join(origDir, entry.name);
        const stat = bridgeEntryStat(entry.name, full);
        if (!stat) continue;
        const linkPath = path.join(copyDir, entry.name);
        if (!stat.isDirectory()) {
            bridgeReplaceLink(full, linkPath);
            continue;
        }
        if (depth >= BRIDGE_MAX_DEPTH) continue;
        let ready = true;
        try {
            const current = fs.lstatSync(linkPath);
            if (current.isSymbolicLink()) {
                // v1 遗留的目录 symlink 换成真实目录；替换失败必须跳过本轮，
                // 否则后面的 mkdir/递归会穿透链接把条目写进原目录
                try {
                    fs.rmSync(linkPath, { force: true });
                } catch {
                    ready = false;
                }
            } else if (!current.isDirectory()) {
                // 同名常规文件（别的 basename 的重签副本本体）不动
                ready = false;
            }
        } catch {
            // 不存在
        }
        if (!ready) continue;
        try {
            fs.mkdirSync(linkPath, { recursive: true });
        } catch {
            continue;
        }
        linkBridgeTree(full, linkPath, null, depth + 1);
    }
}

/**
 * prune/drop 阶段的条目过滤：只跳过沙箱自身产物（marker、镜像临时链接、
 * 重签临时副本）。v1 遗留的隐藏条目（.env / .git 等）是镜像的一部分，必须
 * 能被删除阶段清理——整体跳过 `.` 开头会让它们永久残留（安全面）。
 */
function shouldSkipPruneEntry(name: string): boolean {
    return name.startsWith('.opendesk-') || name.startsWith('.tmp.');
}

/** 递归摘除失效的镜像目录（含自身）：只删 symlink 与目录，常规文件保留 */
function dropBridgeTree(dirPath: string, depth: number): void {
    if (depth > BRIDGE_MAX_DEPTH + 1) return;
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        if (shouldSkipPruneEntry(entry.name)) continue;
        const child = path.join(dirPath, entry.name);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(child);
        } catch {
            continue;
        }
        if (stat.isSymbolicLink()) {
            fs.rmSync(child, { force: true });
        } else if (stat.isDirectory()) {
            dropBridgeTree(child, depth + 1);
        }
    }
    try {
        fs.rmdirSync(dirPath);
    } catch {
        // 非空（含别的 basename 的副本本体）：保留
    }
}

/** 目标路径是否位于 prefix 目录树内（含 prefix 本身） */
function isUnder(target: string, prefix: string): boolean {
    if (!prefix || !target.startsWith(prefix)) return false;
    return target.length === prefix.length || target[prefix.length] === '/';
}

/**
 * 先建后删的删除阶段：摘掉镜像里"不属于当前原目录"的链接与失效目录。
 * symlink 按目标性质分三类，避免误伤别的桥接：指向当前原目录同名数据资源
 * → 保留（必要时原子改指）；dangling / 指向旧原目录树（prevOrig，v1 marker
 * 记录的正是当时的目录，所以 v1 遗留的可执行/隐藏链接同样命中）→ 删除；
 * 其它（dylib 依赖桥接、跨包共享资源）→ 保留。目录必须在新原目录里仍是
 * 目录，否则整棵摘掉。
 */
function pruneBridgeTree(
    origDir: string,
    copyDir: string,
    skipName: string | null,
    depth: number,
    prevOrig: string
): void {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(copyDir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        const name = entry.name;
        if (skipName !== null && name === skipName) continue;
        if (shouldSkipPruneEntry(name)) continue;
        const linkPath = path.join(copyDir, name);
        let current: fs.Stats;
        try {
            current = fs.lstatSync(linkPath);
        } catch {
            continue;
        }
        const full = path.join(origDir, name);
        const stat = bridgeEntryStat(name, full);
        if (current.isSymbolicLink()) {
            let target: string;
            try {
                target = fs.readlinkSync(linkPath);
            } catch {
                continue;
            }
            if (stat) {
                // 当前原目录有同名数据资源：链接必须指向它（旧目录/别包的
                // 同名链接改指当前，幂等）
                if (target !== full) bridgeReplaceLink(full, linkPath);
                continue;
            }
            // 只摘两类链接（其它交给各自流程：dylib 依赖桥接、跨包共享资源
            // 必须保留）：dangling；指向旧原目录树（v1 marker 记录的正是当时
            // 的目录，v1 的可执行链接同样命中——这是安全面修复的目的）
            let resolvedTarget = '';
            let dangling = false;
            try {
                resolvedTarget = fs.realpathSync(target);
            } catch {
                dangling = true;
            }
            const probe = resolvedTarget || target;
            const stale = isUnder(target, prevOrig) || isUnder(probe, prevOrig);
            if (dangling || stale) fs.rmSync(linkPath, { force: true });
            continue;
        }
        if (!current.isDirectory()) continue;
        if (!stat || !stat.isDirectory()) {
            if (depth < BRIDGE_MAX_DEPTH) dropBridgeTree(linkPath, depth + 1);
            continue;
        }
        if (depth >= BRIDGE_MAX_DEPTH) continue;
        pruneBridgeTree(full, linkPath, null, depth + 1, prevOrig);
    }
}

/**
 * 重建副本目录的资源镜像，返回 true 表示本次真的重建了（调用方需要重跑
 * 其它副本级桥接）。返回 false 可能是"marker 命中无需重建"或"每层都超预算"。
 */
export function bridgeSiblingResources(
    originalPath: string,
    copyFullDir: string,
    copyRootBound: string,
    maxUps: number
): boolean {
    const ups = Math.min(BRIDGE_MAX_UPS, Math.max(0, Math.trunc(maxUps) || 0));
    let resolved: string;
    try {
        resolved = fs.realpathSync(originalPath);
    } catch {
        return false;
    }
    const origDir = path.dirname(resolved);
    if (!origDir || origDir === '/') return false;
    const base = path.basename(resolved);

    const marker = readBridgeMarker(copyFullDir);
    if (marker && marker.version === BRIDGE_MARKER_VERSION && marker.origDir === origDir) return false;
    // 旧原目录（v1 marker 也带着它）：删除阶段据此判定"换原目录的旧链接"
    const prevOrig = marker?.origDir ?? '';

    // 逐层镜像 + 逐层预算：祖先层（/opt/homebrew、/usr 之类）条目数常常上千，
    // **不能**让它把 level 0 的预算吃光——否则最需要镜像的同级资源反而整体
    // 放弃。超限的层跳过、其它层照常。先建（原子替换/新建）后删（摘掉不属于
    // 当前原目录的链接）：读者不会经历资源消失的窗口。
    let copyDir = copyFullDir;
    let curOrig = origDir;
    let skipName: string | null = base;
    let anyBridged = false;
    for (let level = 0; level <= ups; level++) {
        const budget = { remaining: BRIDGE_MAX_ENTRIES };
        if (countBridgeTree(curOrig, skipName, 0, budget)) {
            try {
                fs.mkdirSync(copyDir, { recursive: true });
                linkBridgeTree(curOrig, copyDir, skipName, 0);
                pruneBridgeTree(curOrig, copyDir, skipName, 0, prevOrig);
                anyBridged = true;
            } catch {
                // 单层失败不影响其它层
            }
        }
        // 上跳一级；副本侧不得越过 hash 目录（否则会把条目写进缓存根）
        if (copyDir.length <= copyRootBound.length) break;
        const parent = path.dirname(copyDir);
        const upOrig = path.dirname(curOrig);
        if (parent === copyDir || !upOrig || upOrig === '/') break;
        copyDir = parent;
        curOrig = upOrig;
        skipName = null;
    }
    if (!anyBridged) return false; // 每层都超限：不写 marker，下次重试
    writeBridgeMarker(copyFullDir, origDir);
    return true;
}

/**
 * 平台二进制重签：复制到缓存（<hash>/<原目录最后 max_ups 级>/<原basename>
 * 目录布局，与原生侧 dylib 共用同一命名规则与层级规则，保证宿主启动的 shell
 * 与沙箱内 exec 用的是同一个重签副本），codesign adhoc 重签。已有缓存直接
 * 复用。失败返回 null（调用方回退原路径）。
 *
 * 目录化原因：xcode-select 的 tool-shim（/usr/bin/python3 等系统工具）运行时
 * 按自身 basename 到 CLT 的 usr/bin/ 下查找真实工具——平铺 <hash>.bin 名字
 * 对不上，shim 报 "Failed to locate ... requesting installation of command
 * line developer tools"（exit 72）。目录化后 basename 保持原名，shim 正常。
 */
export function resignCopyForExec(filePath: string, cacheDir: string): string | null {
    // 缓存副本是否就绪：只认常规文件。同一内容的多个 basename 共用 hash 目录
    // （xcode-select 的 78 个 tool-shim 是同一份二进制），资源镜像只放数据
    // 文件、不放可执行文件，但 v1 遗留链接仍可能指回未重签的原文件——把它
    // 当成"已重签副本"会让进程以未重签的平台二进制启动，dyld 静默忽略注入，
    // 沙箱直接失效。
    const existingCopy = (target: string): boolean => {
        try {
            const st = fs.lstatSync(target);
            return st.isFile() && st.size > 0;
        } catch {
            return false;
        }
    };
    const hex = sha256Hex(filePath);
    if (!hex) return null;
    const base = path.basename(filePath);
    if (!base) return null;
    // 副本层级由原二进制真实路径的 @executable_path 上跳数决定：镜像原目录的
    // 最后 maxUps 级，使 <副本>/../ 与 <原文件>/../ 对称（与原生侧同一规则）
    let resolvedPath: string;
    try {
        resolvedPath = fs.realpathSync(filePath);
    } catch {
        return null;
    }
    const maxUps = Math.min(BRIDGE_MAX_UPS, scanExecutablePathMaxUps(resolvedPath));
    const hashDir = path.join(cacheDir, hex);
    const fullDir =
        maxUps > 0
            ? path.join(
                  hashDir,
                  ...path
                      .dirname(resolvedPath)
                      .split('/')
                      .filter((segment) => segment)
                      .slice(-maxUps)
              )
            : hashDir;
    const cached = path.join(fullDir, base);
    try {
        fs.mkdirSync(fullDir, { recursive: true });
    } catch {
        return null;
    }
    // 同一平台二进制的哈希全局唯一：并发沙箱实例同时冷启动时，用独占锁文件
    // 串行化 重签→rename，避免 codesign 交叉覆盖。锁退化（无法创建）时直接
    // 尝试复用既有缓存。持锁者崩溃后锁残留：锁文件含 pid 与时间戳，超时视为
    // 死锁残留并抢占（重签幂等，最坏情况是重复一次 copy+codesign）。
    const LOCK_STALE_MS = 30000;
    const lockPath = `${cached}.lock`;
    let locked = false;
    try {
        fs.writeFileSync(lockPath, `${process.pid} ${Date.now()}`, { flag: 'wx' });
        locked = true;
    } catch {
        // EEXIST：锁被占用。残留锁（超过 LOCK_STALE_MS）抢占；无时间戳的旧格式
        // 锁（Number(undefined)=NaN）按残留处理（重签幂等，抢占最坏重复一次）
        try {
            const stamp = Number(fs.readFileSync(lockPath, 'utf8').trim().split(' ')[1]);
            if (!Number.isFinite(stamp) || Date.now() - stamp > LOCK_STALE_MS) {
                fs.rmSync(lockPath, { force: true });
                fs.writeFileSync(lockPath, `${process.pid} ${Date.now()}`, { flag: 'wx' });
                locked = true;
            }
        } catch {
            locked = false;
        }
    }
    if (locked) {
        try {
            try {
                if (existingCopy(cached)) {
                    // 旧版本缓存（无 marker 或 v1 marker）首次访问重建一次镜像
                    bridgeSiblingResources(filePath, fullDir, hashDir, maxUps);
                    return cached;
                }
            } catch {
                // 缓存不存在，执行复制重签
            }
            const tmpPath = `${cached}.tmp.${process.pid}`;
            try {
                fs.copyFileSync(filePath, tmpPath);
                fs.chmodSync(tmpPath, 0o755);
                // 只保留 entitlements；剥离 hardened/平台身份正是重签目的
                execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', tmpPath], { stdio: 'ignore' });
                // rename 原子落位（macOS 允许覆盖执行中的二进制；先删除会制造
                // 并发 spawn 的 ENOENT 空窗，绝不能 rm+rename）
                fs.renameSync(tmpPath, cached);
                // 资源镜像：让副本目录的资源可见性与原目录一致。镜像重建会摘掉
                // 旧链接，因此这里无条件刷新（marker 命中时内部直接返回）
                bridgeSiblingResources(filePath, fullDir, hashDir, maxUps);
                return cached;
            } catch {
                try {
                    fs.rmSync(tmpPath, { force: true });
                } catch {
                    // 清理失败可忽略：临时目录由系统清理
                }
                return null;
            }
        } finally {
            try {
                fs.rmSync(lockPath, { force: true });
            } catch {
                // 锁清理失败可忽略：下一次冷启动覆盖
            }
        }
    }
    // 未抢到锁：另一实例正在重签，等待其完成后复用。
    // 用 Atomics.wait 同步休眠（不阻塞事件循环之外的方式会引入异步复杂度；
    // Atomics.wait 在 Electron 主进程与 worker_threads 均可用，渲染进程不可达此代码）。
    const sab = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < 50; i++) {
        try {
            if (existingCopy(cached)) {
                bridgeSiblingResources(filePath, fullDir, hashDir, maxUps);
                return cached;
            }
        } catch {
            // 尚未就绪，继续等待
        }
        try {
            Atomics.wait(sab, 0, 0, 100);
        } catch {
            // 环境禁止阻塞等待：退化为忙等切片
            const deadline = Date.now() + 100;
            while (Date.now() < deadline) {
                // 自旋等待
            }
        }
    }
    return null;
}

/**
 * 沙箱 exec 缓存目录（与原生侧默认一致；OPENDESK_SANDBOX_EXEC_CACHE 可覆盖，
 * 原生侧同名环境变量优先级一致，测试用独立目录避免并行 worker 竞争）。
 */
export function sandboxExecCacheDir(): string {
    const override = process.env.OPENDESK_SANDBOX_EXEC_CACHE;
    if (override) return override;
    return path.join(process.env.HOME || '', 'Library', 'Caches', 'com.opendesk.sandbox', 'exec');
}

/**
 * 为 DYLD 注入准备 shell 可执行文件：
 * 平台二进制/hardened 二进制复制+重签；其余原样返回。
 * 这是宿主侧启动沙箱 shell 的必经步骤——/bin/zsh 等 Apple 平台二进制会
 * 静默忽略 DYLD_INSERT_LIBRARIES，必须以重签副本启动。
 */
export function prepareShellForSandbox(shellPath: string): string {
    if (process.platform !== 'darwin') return shellPath;
    // PATH 扫描可能产出相对路径（PATH 含相对段时）：哈希/缓存/exec 都需要绝对路径，
    // 且 exec 后续 cwd 变化会使相对路径错位
    let absoluteShellPath = shellPath;
    try {
        absoluteShellPath = path.resolve(shellPath);
    } catch {
        return shellPath;
    }
    if (!needsExecResign(absoluteShellPath)) return absoluteShellPath;
    return resignCopyForExec(absoluteShellPath, sandboxExecCacheDir()) ?? absoluteShellPath;
}

/**
 * darwin 动态沙箱：DYLD_INSERT_LIBRARIES interposing。透明路径——沙箱内路径与
 * 宿主一致，ask 请求 path 即宿主真实路径（与 Linux 同语义，复用 policyTextLinux）。
 */
export async function prepareDarwinSandbox(options: {
    shellPath: string;
    shellArgs: string[];
    command: string;
    cwd?: string;
    taskState?: TaskState;
    /** 发起本次命令的工具名（弹窗展示来源，如 executeZsh） */
    toolName?: string;
    /** 删除送废纸篓（OpenDesk 统一回收站，目录见 trashDir） */
    deleteToTrash?: boolean;
    /** 任务级统一回收站目录（<opendesk>/trash/<taskId>），每次拉起都传入 */
    trashDir?: string;
    /** 删除分流排除清单：命中目录前缀真删不入站（':' 分隔注入环境变量） */
    trashExcludeDirs?: string[];
    onPermissionWaitChange?: (waiting: boolean) => void;
}): Promise<DynamicSandboxLaunch | null> {
    if (process.platform !== 'darwin') return null;
    const dylib = resolveDarwinSandboxDylib();
    if (!dylib) throw sandboxUnavailableError(t('sandbox.executableMissing.darwin'));

    if (!options.cwd && !options.taskState?.getWorkspace()) {
        throw new Error(t('sandbox.cwdMissing.darwin'));
    }
    const requestedWorkspace = options.cwd || options.taskState!.getWorkspace()!;
    // 策略按路径前缀匹配，而 macOS 上 getcwd 返回 /private/var/...（/var 是
    // symlink），TS 传入的 cwd 可能是 /var/...：策略里统一 realpath 保证前后缀
    // 一致；spawn cwd 保留用户传入的原始路径（用户可见 pwd 不应变成长别名）
    let policyWorkspace: string;
    try {
        policyWorkspace = fs.realpathSync(requestedWorkspace);
    } catch {
        throw new Error(t('sandbox.cwdUnsupported.darwin', { path: requestedWorkspace }));
    }

    const configDirectory = getOpendeskDirectory();
    fs.mkdirSync(configDirectory, { recursive: true });
    // crypto.randomUUID：并发任务下进程唯一（避免 Date.now+Math.random 碰撞）
    const runId = `dynamic-sandbox-darwin-${crypto.randomUUID()}`;
    const policyPath = path.join(configDirectory, `${runId}.toml`);
    const logDirectory = path.join(getLogDirectory(), 'sandbox');
    fs.mkdirSync(logDirectory, { recursive: true });
    const logPath = path.join(logDirectory, `${runId}.log`);

    const decide = await createSandboxDecideEndpoint({
        taskState: options.taskState,
        onPermissionWaitChange: options.onPermissionWaitChange,
        // 透明路径：沙箱内路径即宿主路径，恒等映射（与 Linux 一致）
        pathMapper: (sandboxPath) => sandboxPath,
        invocation: { toolName: options.toolName, command: options.command }
    });
    let cleanupPromise: Promise<void> | undefined;
    const cleanup = (): Promise<void> => {
        if (!cleanupPromise) {
            cleanupPromise = (async () => {
                await decide.cleanup();
                fs.rmSync(policyPath, { force: true });
            })();
        }
        return cleanupPromise;
    };
    try {
        fs.writeFileSync(
            policyPath,
            serializePolicyForSandbox(
                policyTextLinux(
                    decide.endpoint,
                    decide.token,
                    policyWorkspace,
                    options.taskState?.harnessContext.permission?.getRules?.(),
                    process.env.HOME,
                    // 回收站写保护 deny 需要真实数据目录（debug/自定义目录布局）
                    getOpendeskDirectory()
                ),
                { keepPrefixes: [policyWorkspace] }
            ),
            'utf8'
        );
        // 策略文件含 ask token：收紧权限，防其他本地用户读取后伪造授权请求
        fs.chmodSync(policyPath, 0o600);
    } catch (error) {
        await cleanup();
        throw error;
    }

    // shell 必须以重签副本启动，否则 dyld 静默忽略插入（平台二进制）——
    // 重签失败时静默回退会让命令在无沙箱下运行（用户以为有管控），fail closed：
    // 直接报错让上层按"沙箱不可用"处理
    const sandboxShellPath = prepareShellForSandbox(options.shellPath);
    if (needsExecResign(options.shellPath) && sandboxShellPath === options.shellPath) {
        throw new Error(t('sandbox.executableMissing.darwin'));
    }

    // node spawn(file, args) 自动以 file 充当 argv[0]，args 只含后续参数；
    // 误把 shellPath 放进 args 会让 zsh 把 argv[1]（shell 路径）当脚本执行
    const childArgs = [...options.shellArgs];
    // 回收站目录：OpenDesk 统一回收站（<opendesk>/trash/<taskId>/），与其他平台
    // 的 --trash-dir 语义一致；宿主未传时退回按任务 ID 推导。不用 ~/.Trash（系统
    // 废纸篓无任务归属、放回信息缺失，且用户在访达看到一大堆重命名文件难以辨认）。
    // darwin 沙箱无 wrapper 进程、配置全走环境变量：目录路径每次拉起都注入
    // （原生层仅在 OPENDESK_SANDBOX_TRASH=1 时启用删除拦截）。
    const taskId = options.taskState?.task_id || 'unknown-task';
    const trashDir = options.trashDir || path.join(getOpendeskDirectory(), 'trash', taskId);
    if (options.deleteToTrash || options.trashDir) fs.mkdirSync(trashDir, { recursive: true });
    // 排除清单（':' 分隔注入环境变量）：归一化去重并挡掉非绝对路径
    const trashExcludeDirs = normalizeTrashExcludeDirs(options.trashExcludeDirs);

    return {
        file: sandboxShellPath,
        args: childArgs,
        cwd: requestedWorkspace,
        // macOS watchdog（宿主死 → 整树陪葬）依赖独立进程组：shell 必须 setpgid
        //（POSIX detached），watchdog 才能对 -pg 发信号覆盖沙箱树。
        detached: true,
        env: {
            DYLD_INSERT_LIBRARIES: dylib,
            OPENDESK_SANDBOX_POLICY: policyPath,
            OPENDESK_SANDBOX_LOG: logPath,
            OPENDESK_SANDBOX_TRASH_DIR: trashDir,
            // 工具链缓存写入沙箱专用目录，避免开放宿主 ~/Library/Caches 整树。
            npm_config_cache: `${process.env.HOME || ''}/.cache/opendesk-sandbox/npm`,
            npm_config_devdir: `${process.env.HOME || ''}/.cache/opendesk-sandbox/node-gyp`,
            npm_package_config_node_gyp_devdir: `${process.env.HOME || ''}/.cache/opendesk-sandbox/node-gyp`,
            PIP_CACHE_DIR: `${process.env.HOME || ''}/.cache/opendesk-sandbox/pip`,
            ELECTRON_CACHE: `${process.env.HOME || ''}/.cache/opendesk-sandbox/electron`,
            ELECTRON_BUILDER_CACHE: `${process.env.HOME || ''}/.cache/opendesk-sandbox/electron-builder`,
            XDG_CACHE_HOME: `${process.env.HOME || ''}/.cache/opendesk-sandbox/xdg`,
            // Python 字节码缓存重定向（与 Linux/OHOS 同语义）：3.8+ 的 import
            // 写 __pycache__ 到镜像树，落点在 ~/.cache/opendesk-sandbox/pycache
            //（读已由 node app 策略 {home}/.cache/opendesk-sandbox/** read allow
            // 覆盖；写入由 dynabox-policy 的 ~/.cache/opendesk-sandbox/** write
            // allow 覆盖）。旧版 Python（<3.8）不落盘字节码，避免开放任意目录写权限。
            PYTHONPYCACHEPREFIX: `${process.env.HOME || ''}/.cache/opendesk-sandbox/pycache`,
            // 排除清单：命中目录前缀的删除真删不入站（构建零时产物零噪音）；
            // 非绝对路径不下发（与其余平台共用同一归一化入口）
            ...(trashExcludeDirs.length > 0 ? { OPENDESK_SANDBOX_TRASH_EXCLUDE: trashExcludeDirs.join(':') } : {}),
            ...(options.deleteToTrash ? { OPENDESK_SANDBOX_TRASH: '1' } : {})
        },
        attach: (proc: ChildProcess) => {
            const finish = () => {
                void cleanup().catch(() => undefined);
            };
            proc.once('exit', finish);
            proc.once('close', finish);
            proc.once('error', finish);
        },
        cleanup
    };
}
