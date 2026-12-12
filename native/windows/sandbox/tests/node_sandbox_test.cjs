const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
console.log(`node ${process.version} on ${process.platform}`);

// 沙箱 --automount 把宿主盘符挂成 "/<盘符>"（C:\Users\x ↔ /C/Users/x，Detours 实现下
// 原生路径同样可用）。两者都试一次，便于区分"策略拒绝"与"路径写法用错"。
function automountView(nativePath) {
    const match = /^([A-Za-z]):[\\/](.*)$/.exec(path.win32.normalize(nativePath));
    return match ? `/${match[1].toUpperCase()}/${match[2].replace(/\\/g, '/')}` : null;
}

// 尝试通过沙箱映射路径读家目录文件
const homeFile = path.join(os.homedir(), 'opendesk_sandbox_write_test.txt');
for (const candidate of [homeFile, automountView(homeFile)]) {
    if (!candidate) continue;
    try {
        console.log(`read via ${candidate}:`, fs.readFileSync(candidate, 'utf8').trim());
    } catch (e) {
        console.log(`read via ${candidate} FAILED: ${e.code || e.name}: ${e.message.split('\n')[0]}`);
    }
}

// 写 D 盘根目录（原生路径与映射路径各试一次）
const writeTarget = 'D:\\opendesk_sandbox_node_result.txt';
for (const target of [writeTarget, automountView(writeTarget)]) {
    if (!target) continue;
    try {
        fs.writeFileSync(target, `written by node in sandbox, pid=${process.pid}`);
        console.log(`write via ${target} OK`);
    } catch (e) {
        console.log(`write via ${target} FAILED: ${e.code || e.name}: ${e.message.split('\n')[0]}`);
    }
}
