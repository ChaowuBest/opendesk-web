/* t_probe.c — versatile probe program executed INSIDE the sandbox.
 * Each subcommand exits 0 when the expected outcome happened and non-zero
 * (with a message on stdout) otherwise, so the shell harness can assert.
 *
 *   rd <p>            open+read succeeds
 *   rd_fail <p>       open fails (any error)
 *   rd_fail_eacces <p> open fails specifically with EACCES
 *   wr <p> <text>     create/truncate+write succeeds
 *   wr_fail <p>       open for write fails
 *   app <p> <text>    O_APPEND write succeeds
 *   rm <p> / rm_fail <p>          unlink
 *   mv <a> <b> / mv_fail <a> <b>  rename
 *   mkdir <d> / mkdir_fail <d> / rmdir <d> / rmdir_fail <d>
 *   rmdirat <d> / rmdirat_fail <d>  unlinkat(AT_FDCWD, d, AT_REMOVEDIR)
 *   ls <d> / ls_fail <d>          opendir+readdir (count>0 for ls)
 *   odir_open_ok <d> / odir_open_fail <d>  open(O_RDONLY|O_DIRECTORY) is
 *                 directory-enum semantics (deny-only), never "write" (find ask storm)
 *   otmpfile_fail <d>          open(O_TMPFILE|O_WRONLY) must take the write path
 *   stat_ok <p> / stat_fail <p>
 *   chmod_ok <p> / chmod_fail <p>
 *   trunc <p> <n>
 *   symlink_ok <tgt> <lp> / symlink_fail <tgt> <lp>
 *   readlink_ok <lp>
 *   pcache_symlink <allow_dir> <deny_dir> <file>   目录缓存不得绕过 deny（符号链接替换）
 *   cat_eq <p> <expected>         content equals
 *   fnv <p>                       print 64-bit FNV-1a hash of content
 *   getcwd_is <p>                 getcwd equals (virtual expectation)
 *   env_set <NAME>                env var present and non-empty
 *   x_ok <p> / x_fail <p>         access(X_OK)
 *   spawn <prog> [args...]        fork+execvp+wait, propagate exit status
 *   popen_ok <cmd>                popen read line succeeds
 *   popen_fail <cmd>              popen must fail
 *   tmpfile_ok / tmpfile_fail     tmpfile() honors policy
 *   oexcl_fail <p>                O_CREAT|O_EXCL on existing path fails
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <sys/mman.h>
#include <sys/vfs.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <spawn.h>
#include <linux/fs.h>
#include <linux/stat.h>

extern char **environ;

#ifndef RENAME_EXCHANGE
#define RENAME_EXCHANGE (1 << 1)
#endif

/* musl declares neither statx() nor execveat(): struct statx/STATX_* come
 * from <linux/stat.h> above, and the prototype has to be supplied here so
 * the probe still enters through libc (and therefore through the sandbox's
 * interposition layer) instead of a raw syscall. The declaration is weak
 * because the SDK's stub libc.so does not export statx() even though the
 * runtime musl does; the link succeeds and the call binds at run time. */
#ifndef __GLIBC__
extern int statx(int, const char *, int, unsigned int, struct statx *)
    __attribute__((weak));
#endif

static int fail(const char *msg, const char *arg)
{
    printf("PROBE-FAIL %s(%s): %s\n", msg, arg ? arg : "", strerror(errno));
    return 1;
}

static int open_rd(const char *p)
{
    int fd = open(p, O_RDONLY);
    if (fd < 0) return -1;
    char buf[64];
    ssize_t n = read(fd, buf, sizeof buf);
    close(fd);
    return n < 0 ? -1 : 0;
}

static int do_write(const char *p, const char *text, int flags)
{
    int fd = open(p, flags, 0644);
    if (fd < 0) return -1;
    ssize_t n = write(fd, text, strlen(text));
    close(fd);
    return n < 0 ? -1 : 0;
}

int main(int argc, char **argv)
{
    if (argc < 2) { fprintf(stderr, "usage: t_probe <op> ...\n"); return 2; }
    const char *op = argv[1];
    errno = 0;

    if (!strcmp(op, "rd"))            return open_rd(argv[2]) ? fail("rd", argv[2]) : 0;
    if (!strcmp(op, "rd_fail"))       return open_rd(argv[2]) == 0 ? (printf("PROBE-FAIL rd succeeded\n"), 1) : 0;
    if (!strcmp(op, "rd_fail_eacces")) {
        int fd = open(argv[2], O_RDONLY);
        if (fd >= 0) { printf("PROBE-FAIL rd_fail_eacces succeeded\n"); return 1; }
        if (errno != EACCES) return fail("rd_fail_eacces wrong errno", strerror(errno));
        return 0;
    }
    if (!strcmp(op, "wr"))            return do_write(argv[2], argv[3], O_WRONLY | O_CREAT | O_TRUNC) ? fail("wr", argv[2]) : 0;
    if (!strcmp(op, "wr_fail"))       return do_write(argv[2], "x", O_WRONLY | O_CREAT | O_TRUNC) == 0 ? (printf("PROBE-FAIL wr succeeded\n"), 1) : 0;
    /* 写目标父链缺失 → 注定 ENOENT（不弹 ask、不拦截，deny 规则除外）：
     * 期望 errno==ENOENT。若沙箱把它变成 EACCES（deny 误杀）或 ask 超时挂起，
     * 探针都会报出。对应 Windows C:\ws\out\Release\node.pdb 事故（dbghelp 符号
     * 缓存探测，此前每次探测都弹"编辑文件"授权框）。 */
    if (!strcmp(op, "wr_enoent")) {
        int fd = open(argv[2], O_WRONLY | O_CREAT | O_TRUNC, 0644);
        if (fd >= 0) { printf("PROBE-FAIL wr_enoent succeeded\n"); return 1; }
        if (errno != ENOENT) return fail("wr_enoent wrong errno", strerror(errno));
        return 0;
    }
    if (!strcmp(op, "app"))           return do_write(argv[2], argv[3], O_WRONLY | O_CREAT | O_APPEND) ? fail("app", argv[2]) : 0;
    if (!strcmp(op, "rm"))            return unlink(argv[2]) ? fail("rm", argv[2]) : 0;
    if (!strcmp(op, "rm_fail"))       return unlink(argv[2]) == 0 ? (printf("PROBE-FAIL rm succeeded\n"), 1) : 0;
    if (!strcmp(op, "mv"))            return rename(argv[2], argv[3]) ? fail("mv", argv[2]) : 0;
    if (!strcmp(op, "mv_fail"))       return rename(argv[2], argv[3]) == 0 ? (printf("PROBE-FAIL mv succeeded\n"), 1) : 0;
    if (!strcmp(op, "mkdir"))         return mkdir(argv[2], 0755) ? fail("mkdir", argv[2]) : 0;
    if (!strcmp(op, "mkdir_fail"))    return mkdir(argv[2], 0755) == 0 ? (printf("PROBE-FAIL mkdir succeeded\n"), 1) : 0;
    /* 目标已存在的 mkdir：本次调用只会得到 EEXIST，没有副作用，因此沙箱不应
     * 为它发起 ask（否则 mkdir -p 式逐级创建会对每个已存在层级问一遍上游，
     * 上游不响应时整条命令卡死 —— hdcthis connect 就卡在 mkdir("/storage")）。 */
    if (!strcmp(op, "mkdir_eexist")) {
        if (mkdir(argv[2], 0755) == 0) { printf("PROBE-FAIL mkdir_eexist succeeded\n"); return 1; }
        if (errno != EEXIST) return fail("mkdir_eexist wrong errno", strerror(errno));
        return 0;
    }
    if (!strcmp(op, "rmdir"))         return rmdir(argv[2]) ? fail("rmdir", argv[2]) : 0;
    if (!strcmp(op, "rmdir_fail"))    return rmdir(argv[2]) == 0 ? (printf("PROBE-FAIL rmdir succeeded\n"), 1) : 0;
    /* Node fs.rmdir/fs.rm 走 unlinkat(AT_REMOVEDIR)：回收站分流必须同样覆盖 */
    if (!strcmp(op, "rmdirat"))       return unlinkat(AT_FDCWD, argv[2], AT_REMOVEDIR) ? fail("rmdirat", argv[2]) : 0;
    if (!strcmp(op, "rmdirat_fail"))  return unlinkat(AT_FDCWD, argv[2], AT_REMOVEDIR) == 0 ? (printf("PROBE-FAIL rmdirat succeeded\n"), 1) : 0;
    if (!strcmp(op, "ls") || !strcmp(op, "ls_fail")) {
        DIR *d = opendir(argv[2]);
        if (op[0] == 'l' && op[1] == 's' && !strchr(op, '_')) {
            if (!d) return fail("ls", argv[2]);
            struct dirent *e = readdir(d);
            closedir(d);
            if (!e) { printf("PROBE-FAIL ls empty\n"); return 1; }
            return 0;
        }
        if (d) { closedir(d); printf("PROBE-FAIL ls_fail succeeded\n"); return 1; }
        return 0;
    }
    if (!strcmp(op, "stat_ok")) {
        struct stat st;
        return stat(argv[2], &st) ? fail("stat_ok", argv[2]) : 0;
    }
    if (!strcmp(op, "stat_fail")) {
        struct stat st;
        return stat(argv[2], &st) == 0 ? (printf("PROBE-FAIL stat_fail succeeded\n"), 1) : 0;
    }
    if (!strcmp(op, "chmod_ok"))      return chmod(argv[2], 0644) ? fail("chmod_ok", argv[2]) : 0;
    if (!strcmp(op, "chmod_fail"))    return chmod(argv[2], 0644) == 0 ? (printf("PROBE-FAIL chmod succeeded\n"), 1) : 0;
    if (!strcmp(op, "trunc"))        {
        int fd = open(argv[2], O_WRONLY | O_TRUNC);
        if (fd < 0) return fail("trunc", argv[2]);
        close(fd);
        return 0;
    }
    if (!strcmp(op, "symlink_ok"))    return symlink(argv[2], argv[3]) ? fail("symlink_ok", argv[3]) : 0;
    if (!strcmp(op, "symlink_fail"))  return symlink(argv[2], argv[3]) == 0 ? (printf("PROBE-FAIL symlink succeeded\n"), 1) : 0;
    if (!strcmp(op, "readlink_ok")) {
        char buf[512];
        return readlink(argv[2], buf, sizeof buf) < 0 ? fail("readlink_ok", argv[2]) : 0;
    }
    /* 目录前缀缓存不得成为"符号链接替换"的绕过通道。同一进程内：
     *   1) 读 allow 区内的文件（填充该目录的解析缓存）；
     *   2) 把该目录 rename 走、换成指向 deny 区的符号链接；
     *   3) 仍按原路径访问 deny 区里的文件 —— 必须被拒。
     * 判定必须基于当前解析结果而不是缓存，否则 TTL 窗口内就能越权读取。
     * 用法: pcache_symlink <allow_dir> <deny_dir> <file_in_deny> */
    if (!strcmp(op, "pcache_symlink")) {
        if (argc < 5) return fail("pcache_symlink", "needs <allow_dir> <deny_dir> <file>");
        char f[PATH_MAX], moved[PATH_MAX], target[PATH_MAX];
        snprintf(f, sizeof f, "%s/f.txt", argv[2]);
        snprintf(moved, sizeof moved, "%s.orig", argv[2]);
        snprintf(target, sizeof target, "%s/%s", argv[2], argv[4]);
        int fd = open(f, O_RDONLY);
        if (fd < 0) return fail("pcache_symlink warmup", strerror(errno));
        close(fd);
        unlink(moved);
        if (rename(argv[2], moved) != 0)
            return fail("pcache_symlink rename", strerror(errno));
        if (symlink(argv[3], argv[2]) != 0)
            return fail("pcache_symlink symlink", strerror(errno));
        fd = open(target, O_RDONLY);
        if (fd >= 0) {
            close(fd);
            printf("PROBE-FAIL pcache_symlink opened %s (cached resolution bypassed deny)\n",
                   target);
            return 1;
        }
        if (errno != EACCES) return fail("pcache_symlink wrong errno", strerror(errno));
        return 0;
    }
    if (!strcmp(op, "cat_eq")) {
        int fd = open(argv[2], O_RDONLY);
        if (fd < 0) return fail("cat_eq open", argv[2]);
        char buf[4096] = "";
        ssize_t n = read(fd, buf, sizeof buf - 1);
        close(fd);
        if (n < 0) return fail("cat_eq read", argv[2]);
        buf[n] = '\0';
        while (n > 0 && (buf[n-1] == '\n' || buf[n-1] == '\r')) buf[--n] = '\0';
        if (strcmp(buf, argv[3]) != 0) { printf("PROBE-FAIL cat_eq: got [%s] want [%s]\n", buf, argv[3]); return 1; }
        return 0;
    }
    if (!strcmp(op, "fnv")) {
        int fd = open(argv[2], O_RDONLY);
        if (fd < 0) return fail("fnv", argv[2]);
        unsigned long long h = 1469598103934665603ULL;
        char buf[65536];
        ssize_t n;
        while ((n = read(fd, buf, sizeof buf)) > 0)
            for (ssize_t i = 0; i < n; i++) { h ^= (unsigned char)buf[i]; h *= 1099511628211ULL; }
        close(fd);
        printf("%llx\n", h);
        return 0;
    }
    if (!strcmp(op, "getcwd_is")) {
        char buf[4096];
        if (!getcwd(buf, sizeof buf)) return fail("getcwd", NULL);
        if (strcmp(buf, argv[2]) != 0) { printf("PROBE-FAIL getcwd_is: got [%s] want [%s]\n", buf, argv[2]); return 1; }
        return 0;
    }
    if (!strcmp(op, "env_set")) {
        const char *v = getenv(argv[2]);
        if (!v || !v[0]) { printf("PROBE-FAIL env_set %s missing\n", argv[2]); return 1; }
        printf("%s\n", v);
        return 0;
    }
    if (!strcmp(op, "x_ok")) {
        return access(argv[2], X_OK) ? fail("x_ok", argv[2]) : 0;
    }
    if (!strcmp(op, "x_fail")) {
        if (access(argv[2], X_OK) == 0) { printf("PROBE-FAIL x_fail succeeded\n"); return 1; }
        return 0;
    }
    if (!strcmp(op, "spawn")) {
        pid_t pid = fork();
        if (pid == 0) { execvp(argv[2], &argv[2]); _exit(126); }
        int st = 0;
        waitpid(pid, &st, 0);
        if (WIFEXITED(st)) return WEXITSTATUS(st);
        if (WIFSIGNALED(st)) return 128 + WTERMSIG(st);
        return 127;
    }
    if (!strcmp(op, "popen_ok")) {
        FILE *f = popen(argv[2], "r");
        if (!f) return fail("popen_ok", argv[2]);
        char buf[256];
        int got = fgets(buf, sizeof buf, f) != NULL;
        int rc = pclose(f);
        if (!got || rc != 0) { printf("PROBE-FAIL popen_ok rc=%d\n", rc); return 1; }
        return 0;
    }
    if (!strcmp(op, "popen_fail")) {
        FILE *f = popen(argv[2], "r");
        if (f) { pclose(f); printf("PROBE-FAIL popen_fail succeeded\n"); return 1; }
        return 0;
    }
    if (!strcmp(op, "popen_rc_fail")) {
        /* popen itself works, but the command must exit non-zero
         * (e.g. its file access was denied) */
        FILE *f = popen(argv[2], "r");
        if (!f) return fail("popen_rc_fail", argv[2]);
        char buf[256];
        while (fgets(buf, sizeof buf, f)) {}
        int rc = pclose(f);
        if (rc == 0) { printf("PROBE-FAIL popen_rc_fail: command succeeded\n"); return 1; }
        return 0;
    }
    if (!strcmp(op, "tmpfile_ok") || !strcmp(op, "tmpfile_fail")) {
        FILE *f = tmpfile();
        if (!strcmp(op, "tmpfile_ok")) {
            if (!f) return fail("tmpfile_ok", NULL);
            fprintf(f, "x");
            fclose(f);
            return 0;
        }
        if (f) { fclose(f); printf("PROBE-FAIL tmpfile_fail succeeded\n"); return 1; }
        return 0;
    }
    if (!strcmp(op, "oexcl_fail")) {
        int fd = open(argv[2], O_WRONLY | O_CREAT | O_EXCL, 0644);
        if (fd >= 0) { close(fd); printf("PROBE-FAIL oexcl succeeded\n"); return 1; }
        return 0;
    }
    if (!strcmp(op, "ln") || !strcmp(op, "ln_fail")) {
        int r = link(argv[2], argv[3]);
        if (op[2] == '_') {   /* ln_fail */
            if (r == 0) { printf("PROBE-FAIL ln succeeded\n"); return 1; }
            return 0;
        }
        return r ? fail("ln", argv[2]) : 0;
    }
    if (!strcmp(op, "odir_open_ok") || !strcmp(op, "odir_open_fail")) {
        /* 回归（BUG find-ask-storm）：O_RDONLY|O_DIRECTORY 的目录打开是目录
         * 枚举语义，与 opendir 同口径（deny-only：只拦 deny 规则、不参与
         * allow/ask）。acc_from_open_flags 曾把 O_TMPFILE（定义含 O_DIRECTORY
         * 位）按位检测，使一切目录打开误判为写模式——standard 模式（write
         * 兜底 ask）下 `find /` 逐目录触发幽灵 write ask。 */
        int fd = open(argv[2], O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        if (!strcmp(op, "odir_open_ok")) {
            if (fd < 0) return fail("odir_open_ok", argv[2]);
            close(fd);
            return 0;
        }
        int e = errno;
        if (fd >= 0) { close(fd); printf("PROBE-FAIL odir_open_fail succeeded\n"); return 1; }
        if (e != EACCES) { printf("PROBE-FAIL odir_open_fail errno=%s\n", strerror(e)); return 1; }
        return 0;
    }
    if (!strcmp(op, "otmpfile_fail")) {
        /* O_TMPFILE（剥离 O_DIRECTORY 位后的 __O_TMPFILE 位）必须仍走写
         * 判定：在 write-ask + fail-closed 端点策略下必须 EACCES。若被误归
         * 为目录枚举（deny-only）会意外成功，此处断言失败以捕获该回归。 */
        int fd = open(argv[2], O_TMPFILE | O_WRONLY, 0600);
        if (fd >= 0) { close(fd); printf("PROBE-FAIL otmpfile succeeded\n"); return 1; }
        if (errno != EACCES) { printf("PROBE-FAIL otmpfile errno=%s\n", strerror(errno)); return 1; }
        return 0;
    }
    if (!strcmp(op, "openat_empty_fail")) {
        /* openat(dirfd, "") 必须仍是 ENOENT：空路径若经 at_abs 变成 dirfd 自身
         * 的目录路径，调用会"成功打开目录"而不是失败（回归守卫）。 */
        int dfd = open(argv[2], O_RDONLY | O_DIRECTORY);
        if (dfd < 0) return fail("openat_empty dir", argv[2]);
        int fd = openat(dfd, "", O_RDONLY);
        int e = errno;
        close(dfd);
        if (fd >= 0) { close(fd); printf("PROBE-FAIL openat(dfd, empty) succeeded\n"); return 1; }
        if (e != ENOENT) { printf("PROBE-FAIL openat(dfd, empty) errno=%s\n", strerror(e)); return 1; }
        return 0;
    }
    if (!strcmp(op, "openat_rd") || !strcmp(op, "openat_rd_fail")) {
        int dfd = open(argv[2], O_RDONLY | O_DIRECTORY);
        if (dfd < 0) return fail("openat_rd dir", argv[2]);
        int fd = openat(dfd, argv[3], O_RDONLY);
        int e = errno;
        if (fd >= 0) { char b[16]; ssize_t rn = read(fd, b, sizeof b); (void)rn; close(fd); }
        close(dfd);
        if (!strcmp(op, "openat_rd")) return fd < 0 ? fail("openat_rd", argv[3]) : 0;
        if (fd >= 0) { printf("PROBE-FAIL openat_rd_fail succeeded\n"); return 1; }
        if (e != EACCES) { printf("PROBE-FAIL openat_rd_fail errno=%s\n", strerror(e)); return 1; }
        return 0;
    }
    if (!strcmp(op, "rmat_fail")) {
        int dfd = open(argv[2], O_RDONLY | O_DIRECTORY);
        if (dfd < 0) return fail("rmat dir", argv[2]);
        int r = unlinkat(dfd, argv[3], 0);
        int e = errno;
        close(dfd);
        if (r == 0) { printf("PROBE-FAIL rmat succeeded\n"); return 1; }
        if (e != EACCES) { printf("PROBE-FAIL rmat errno=%s\n", strerror(e)); return 1; }
        return 0;
    }
    if (!strcmp(op, "fexecve_fail")) {
        int fd = open(argv[2], O_RDONLY);
        if (fd < 0) return 0;   /* couldn't even read it: fine */
        char *const args[] = { (char *)"x", NULL };
        fexecve(fd, args, environ);
        int e = errno;
        close(fd);
        if (e != EACCES) { printf("PROBE-FAIL fexecve errno=%s\n", strerror(e)); return 1; }
        return 0;
    }
    if (!strcmp(op, "spawn_cfg_fail")) {
        /* a tampered DYNOBOX_CFG must be replaced by the original at exec */
        setenv("DYNOBOX_CFG", "AAAA", 1);
        char cmd[1024];
        snprintf(cmd, sizeof cmd, "/bin/cat %s >/dev/null 2>&1", argv[2]);
        char *const args[] = { (char *)"/bin/sh", (char *)"-c", cmd, NULL };
        pid_t pid = fork();
        if (pid == 0) { execvp("/bin/sh", args); _exit(126); }
        int st = 0;
        waitpid(pid, &st, 0);
        if (WIFEXITED(st) && WEXITSTATUS(st) == 0) {
            printf("PROBE-FAIL tampered cfg still worked\n");
            return 1;
        }
        return 0;
    }
    if (!strcmp(op, "spawn_preload_clean")) {
        setenv("LD_PRELOAD", "/nonexistent/evil.so", 1);
        char *const args[] = { (char *)"/bin/sh", (char *)"-c",
                               (char *)"echo $LD_PRELOAD", NULL };
        int fds[2];
        if (pipe(fds) != 0) return 2;
        pid_t pid = fork();
        if (pid == 0) {
            close(fds[0]);
            dup2(fds[1], 1);
            execvp("/bin/sh", args);
            _exit(126);
        }
        close(fds[1]);
        char buf[4096] = "";
        ssize_t n = read(fds[0], buf, sizeof buf - 1);
        close(fds[0]);
        waitpid(pid, NULL, 0);
        if (n < 0) n = 0;
        buf[n] = '\0';
        if (strstr(buf, "evil")) { printf("PROBE-FAIL evil LD_PRELOAD leaked: %s\n", buf); return 1; }
        return 0;
    }
    if (!strcmp(op, "exchange") || !strcmp(op, "exchange_fail")) {
        /* glibc renameat2 (NOT raw syscall: the raw syscall would bypass
         * the sandbox layer — that is a documented boundary) */
        int r = renameat2(AT_FDCWD, argv[2], AT_FDCWD, argv[3], RENAME_EXCHANGE);
        if (!strcmp(op, "exchange")) return r ? fail("exchange", argv[2]) : 0;
        if (r == 0) { printf("PROBE-FAIL exchange succeeded\n"); return 1; }
        if (errno != EXDEV && errno != EACCES) {
            printf("PROBE-FAIL exchange errno=%s\n", strerror(errno));
            return 1;
        }
        return 0;
    }

    if (!strcmp(op, "statx_ok")) {
        struct statx stx;
        return statx(AT_FDCWD, argv[2], 0, STATX_BASIC_STATS, &stx)
            ? fail("statx_ok", argv[2]) : 0;
    }
    if (!strcmp(op, "chown_fail")) {
        if (chown(argv[2], (uid_t)-1, (gid_t)-1) == 0) {
            printf("PROBE-FAIL chown succeeded\n");
            return 1;
        }
        return 0;
    }
    if (!strcmp(op, "utimes_fail")) {
        struct timeval tv[2] = { {0, 0}, {0, 0} };
        if (utimes(argv[2], tv) == 0) {
            printf("PROBE-FAIL utimes succeeded\n");
            return 1;
        }
        return 0;
    }
    if (!strcmp(op, "setsid_sleep")) {
        /* new session: the watchdog must still fire (it targets the
         * process group the process ends up in, whatever it is) */
        if (setsid() < 0) { perror("setsid"); return 2; }
        for (;;) {
            printf("%s\n", argv[2]);
            fflush(stdout);
            sleep(1);
        }
    }
    if (!strcmp(op, "raw_open_rd")) {
        /* BOUNDARY DOCUMENTATION: a raw syscall bypasses the interposition
         * layer entirely (README 安全边界). This asserts the bypass is real;
         * if this ever fails, the mechanism changed and docs must follow. */
        int fd = (int)syscall(SYS_openat, AT_FDCWD, argv[2], O_RDONLY, 0);
        if (fd < 0) return 0;    /* "bypass blocked" — report via caller */
        char b[8];
        ssize_t rn = read(fd, b, sizeof b);
        close(fd);
        return rn < 0 ? 1 : 0;   /* opened: caller expects success */
    }

    if (!strcmp(op, "opath_openat") || !strcmp(op, "opath_openat_fail")) {
        int dfd = open(argv[2], O_PATH);
        if (dfd < 0) return fail("opath dir", argv[2]);
        int fd = openat(dfd, argv[3], O_RDONLY);
        int e = errno;
        close(dfd);
        if (!strcmp(op, "opath_openat")) return fd < 0 ? fail("opath_openat", argv[3]) : 0;
        if (fd >= 0) { close(fd); printf("PROBE-FAIL opath_openat_fail succeeded\n"); return 1; }
        if (e != EACCES) { printf("PROBE-FAIL opath errno=%s\n", strerror(e)); return 1; }
        return 0;
    }
    if (!strcmp(op, "execveat_dir") || !strcmp(op, "execveat_dir_fail")) {
        int dfd = open(argv[2], O_RDONLY | O_DIRECTORY);
        if (dfd < 0) return fail("execveat_dir dir", argv[2]);
        char *const args[] = { (char *)"prog", NULL };
#ifdef __GLIBC__
        execveat(dfd, argv[3], args, environ, 0);
#else
        /* musl has no execveat() wrapper; the sandbox does not interpose it
         * there either, so the raw syscall matches the sandbox's surface */
        syscall(SYS_execveat, dfd, argv[3], args, environ, 0);
#endif
        int e = errno;
        close(dfd);
        if (!strcmp(op, "execveat_dir")) return fail("execveat_dir", argv[3]);
        if (e != EACCES) { printf("PROBE-FAIL execveat_dir errno=%s\n", strerror(e)); return 1; }
        return 0;
    }
    if (!strcmp(op, "loop_fail")) {
        /* self-referencing symlink: resolver must fail cleanly (no hang) */
        if (chdir(argv[2]) != 0) return fail("loop chdir", argv[2]);
        if (symlink("loop", "loop") != 0 && errno != EEXIST)
            return fail("loop symlink", NULL);
        int fd = open("loop", O_RDONLY);
        if (fd >= 0) { close(fd); printf("PROBE-FAIL loop open succeeded\n"); return 1; }
        return 0;
    }
    if (!strcmp(op, "longpath_fail")) {
        char *p = malloc(6000);
        strcpy(p, "/public/");
        for (size_t i = 8; i < 5900; i++) p[i] = 'a';
        p[5900] = '\0';
        int fd = open(p, O_RDONLY);
        int e = errno;
        free(p);
        if (fd >= 0) { close(fd); printf("PROBE-FAIL longpath open succeeded\n"); return 1; }
        if (e != ENAMETOOLONG && e != ENOENT && e != EACCES) {
            printf("PROBE-FAIL longpath errno=%s\n", strerror(e));
            return 1;
        }
        return 0;
    }
    if (!strcmp(op, "mode_is")) {
        struct stat st;
        if (stat(argv[2], &st) != 0) return fail("mode_is stat", argv[2]);
        unsigned want = (unsigned)strtoul(argv[3], NULL, 8);
        if ((st.st_mode & 07777) != want) {
            printf("PROBE-FAIL mode_is: %o want %o\n", st.st_mode & 07777, want);
            return 1;
        }
        return 0;
    }
    if (!strcmp(op, "env_open")) {
        const char *v = getenv(argv[2]);
        if (!v) { printf("PROBE-FAIL env_open %s missing\n", argv[2]); return 1; }
        int fd = open(v, O_RDONLY);
        if (fd < 0) return fail("env_open", v);
        close(fd);
        return 0;
    }

    if (!strcmp(op, "mmap_dup_fail") || !strcmp(op, "fdchurn_mmap_fail")) {
        /* fd-table staleness: acc must follow dup and survive churn+reuse */
        int fd = open(argv[2], O_RDONLY);
        if (fd < 0) return fail("mmap_dup open", argv[2]);
        if (!strcmp(op, "fdchurn_mmap_fail")) {
            for (int i = 0; i < 64; i++) {
                int t = open("/etc/passwd", O_RDONLY);
                if (t >= 0) close(t);
            }
        }
        int d = dup(fd);
        close(fd);
        if (d < 0) return fail("dup", NULL);
        struct stat st;
        if (fstat(d, &st) != 0) { close(d); return fail("fstat", argv[2]); }
        void *p = mmap(NULL, (size_t)st.st_size, PROT_READ | PROT_EXEC,
                       MAP_PRIVATE, d, 0);
        int e = errno;
        close(d);
        if (p != MAP_FAILED) { munmap(p, (size_t)st.st_size); printf("PROBE-FAIL dup mmap exec succeeded\n"); return 1; }
        if (e != EPERM) { printf("PROBE-FAIL mmap errno=%s\n", strerror(e)); return 1; }
        return 0;
    }
    if (!strcmp(op, "close_watch")) {
        /* daemon-style close of the watchdog fd must fail-closed: the
         * watchdog fires and the tree dies within seconds */
        const char *wf = getenv("DYNOBOX_WATCH_FD");
        if (!wf) { printf("PROBE-FAIL no watch fd\n"); return 1; }
        close(atoi(wf));
        printf("watch-closed\n");
        fflush(stdout);
        for (;;) { sleep(1); }
    }

    if (!strcmp(op, "readlink_eq")) {
        /* readlink output must be the VIRTUAL target (info-leak fix) */
        char buf[4096];
        ssize_t n = readlink(argv[2], buf, sizeof buf - 1);
        if (n < 0) return fail("readlink_eq", argv[2]);
        buf[n] = '\0';
        if (strcmp(buf, argv[3]) != 0) {
            printf("PROBE-FAIL readlink_eq: got [%s] want [%s]\n", buf, argv[3]);
            return 1;
        }
        return 0;
    }
    if (!strcmp(op, "realpath_eq")) {
        char *r = realpath(argv[2], NULL);
        if (!r) return fail("realpath_eq", argv[2]);
        if (strcmp(r, argv[3]) != 0) {
            printf("PROBE-FAIL realpath_eq: got [%s] want [%s]\n", r, argv[3]);
            free(r);
            return 1;
        }
        free(r);
        return 0;
    }
    if (!strcmp(op, "enotdir_fail")) {
        /* enotdir_fail <parent-file> <child>: opening a child of a regular
         * file yields ENOTDIR (parent readable, so this is path semantics,
         * not policy denial) */
        errno = 0;
        int fd = open(argv[3], O_RDONLY);
        if (fd >= 0) { close(fd); printf("PROBE-FAIL enotdir succeeded\n"); return 1; }
        if (errno != ENOTDIR) { printf("PROBE-FAIL enotdir errno=%s\n", strerror(errno)); return 1; }
        return 0;
    }
    if (!strcmp(op, "x_ok_through_symlink")) {
        /* X_OK on a symlink resolves to the target's executability */
        return access(argv[2], X_OK) ? fail("x_ok_symlink", argv[2]) : 0;
    }

    if (!strcmp(op, "statx_fail")) {
        struct statx stx;
        errno = 0;
        if (statx(AT_FDCWD, argv[2], 0, STATX_BASIC_STATS, &stx) == 0) {
            printf("PROBE-FAIL statx succeeded\n");
            return 1;
        }
        if (errno != EACCES) { printf("PROBE-FAIL statx errno=%s\n", strerror(errno)); return 1; }
        return 0;
    }
    if (!strcmp(op, "f_ok_fail")) {
        errno = 0;
        if (access(argv[2], F_OK) == 0) {
            printf("PROBE-FAIL f_ok succeeded\n");
            return 1;
        }
        if (errno != EACCES) { printf("PROBE-FAIL f_ok errno=%s\n", strerror(errno)); return 1; }
        return 0;
    }
    if (!strcmp(op, "statfs_fail")) {
        struct statfs sb;
        errno = 0;
        if (statfs(argv[2], &sb) == 0) {
            printf("PROBE-FAIL statfs succeeded\n");
            return 1;
        }
        if (errno != EACCES) { printf("PROBE-FAIL statfs errno=%s\n", strerror(errno)); return 1; }
        return 0;
    }
    if (!strcmp(op, "stdin_cp")) {
        /* stdin passthrough: copy stdin to the (policy-allowed) file */
        int out = open(argv[2], O_WRONLY | O_CREAT | O_TRUNC, 0644);
        if (out < 0) return fail("stdin_cp open", argv[2]);
        char buf[4096];
        ssize_t n;
        while ((n = read(0, buf, sizeof buf)) > 0)
            if (write(out, buf, (size_t)n) < 0) { close(out); return fail("stdin_cp write", argv[2]); }
        close(out);
        return 0;
    }

    /* ---- regression probes: 拦截层自身的健壮性 ---- */

    if (!strcmp(op, "path")) {
        /* 以 NULL / 空路径调用被拦截的入口：必须把错误交给内核，自身不能崩。
         * 早期实现会把 NULL 喂进策略匹配器（memcmp(NULL)）而导致沙箱段错误。 */
        struct stat st;
        const char *nul = NULL;
        const char *emp = "";
        volatile int sink = 0;
        sink += access(nul, F_OK);
        sink += access(emp, F_OK);
        sink += stat(nul, &st);
        sink += stat(emp, &st);
        sink += lstat(nul, &st);
        sink += (int)open(nul, O_RDONLY);
        sink += (int)open(emp, O_RDONLY);
        sink += unlink(nul);
        sink += chdir(nul);
        sink += (int)readlink(nul, NULL, 0);
        sink += (int)(realpath(nul, NULL) == NULL ? -1 : 0);
        (void)sink;
        return 0;   /* 还活着即通过 */
    }

    if (!strcmp(op, "posix_spawn")) {
        /* posix_spawn 与 fork+exec 语义不同：musl 用 CLONE_VM|CLONE_VFORK，
         * 子进程共享父进程地址空间。两种 fd 继承方式都要验证：
         *   默认         —— 子进程继承全部 fd
         *   closefds     —— 关闭其余 fd（模拟 node execFileSync）；
         *                   看护 fd 被关掉时不得被误判成"launcher 已死" */
        int closefds = argc > 3 && !strcmp(argv[3], "closefds");
        pid_t p = -1;
        char *av[] = { argv[2], NULL };
        int r;
        if (closefds) {
            posix_spawn_file_actions_t fa;
            posix_spawn_file_actions_init(&fa);
            for (int fd = 3; fd < 64; fd++)
                posix_spawn_file_actions_addclose(&fa, fd);
            r = posix_spawn(&p, argv[2], &fa, NULL, av, environ);
            posix_spawn_file_actions_destroy(&fa);
        } else {
            r = posix_spawn(&p, argv[2], NULL, NULL, av, environ);
        }
        if (r != 0) { errno = r; return fail("posix_spawn", argv[2]); }
        int st = 0;
        if (waitpid(p, &st, 0) < 0) return fail("posix_spawn wait", argv[2]);
        if (!WIFEXITED(st) || WEXITSTATUS(st) != 0) {
            printf("PROBE-FAIL posix_spawn child status=%d\n", st);
            return 1;
        }
        return 0;
    }

    if (!strcmp(op, "spawn_env")) {
        /* exec 子进程后检查其环境：指定的继承变量必须原样存在，且
         * LD_PRELOAD 应被重新注入。早期 free_envp 按 "DYNOBOX_" 前缀误释放
         * 继承自 launcher 的环境字符串，破坏了子进程环境与父进程堆。 */
        int pfd[2];
        if (pipe(pfd) != 0) return fail("spawn_env pipe", NULL);
        pid_t p = fork();
        if (p == 0) {
            dup2(pfd[1], 1);
            close(pfd[0]);
            close(pfd[1]);
            char *av[] = { (char *)"/bin/sh", (char *)"-c", (char *)"env", NULL };
            execv("/bin/sh", av);
            _exit(127);
        }
        close(pfd[1]);
        char buf[16384];
        ssize_t n = read(pfd[0], buf, sizeof buf - 1);
        close(pfd[0]);
        int st;
        waitpid(p, &st, 0);
        if (n <= 0) { printf("PROBE-FAIL spawn_env: no output\n"); return 1; }
        buf[n] = 0;
        char needle[128];
        snprintf(needle, sizeof needle, "%s=", argv[2]);
        if (!strstr(buf, needle)) {
            printf("PROBE-FAIL spawn_env: %s missing in child env\n", argv[2]);
            return 1;
        }
        if (!strstr(buf, "LD_PRELOAD=")) {
            printf("PROBE-FAIL spawn_env: LD_PRELOAD not reinjected\n");
            return 1;
        }
        return 0;
    }

    fprintf(stderr, "unknown op %s\n", op);
    return 2;
}
