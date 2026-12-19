/* preload.c — dynobox-linux LD_PRELOAD interposition layer (libdynobox.so).
 *
 * Every exported libc entry point that takes a path or spawns a process is
 * interposed: the path is resolved into the sandbox's virtual namespace,
 * evaluated against the policy (allow / ask / deny, fail-closed), and only
 * then handed to the real libc call — translated to its real location when
 * the program used a virtual path.
 *
 * Kernel contact inside this file (fd paths, watchdog, ask transport) uses
 * raw syscalls so it can never recurse into these wrappers.
 *
 * This is a POLICY layer over cooperative libc use, not a kernel boundary —
 * see README "安全边界" for what it can and cannot guarantee.
 */
#define _GNU_SOURCE
#include "dynobox.h"
#include "policy.h"
#include "pathmap.h"
#include "ask.h"
#include "cfgio.h"
#include "util.h"
#include "log.h"

#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <utime.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <linux/close_range.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
/* struct statx is only reachable through <linux/stat.h> on musl (glibc
 * re-exports it from <sys/stat.h>). */
#include <linux/stat.h>
#include <sys/statvfs.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/time.h>
#include <sys/file.h>
#include <sys/wait.h>
#include <spawn.h>

#ifndef O_TMPFILE
#define O_TMPFILE 020200000
#endif

/* O_TMPFILE 的"创建无名文件"语义位：glibc/musl 的 O_TMPFILE 定义为
 * __O_TMPFILE | O_DIRECTORY，按位检测会把一切 O_RDONLY|O_DIRECTORY 的
 * 目录打开（find/fts 遍历目录正是此形态）误判为写模式，必须剥离
 * O_DIRECTORY 位。 */
#define DBOX_O_TMPFILE_BIT (O_TMPFILE & ~O_DIRECTORY)

/* ------------------------------------------------------------------ */
/* libc ABI differences                                                */
/* ------------------------------------------------------------------ */

/* musl turns the LFS64 names into macros aliasing the base functions
 * (open64 -> open, stat64 -> stat, struct stat64 -> struct stat, ...), so
 * those entry points do not exist as separate symbols and cannot be
 * interposed — interposing the base functions covers them. glibc keeps
 * real (if sometimes hidden) *64 symbols, which are hooked below.
 * <fcntl.h>/<sys/stat.h>/<sys/mman.h> are already included above, so the
 * alias macros are visible here. */
#if defined(open64) || defined(stat64) || defined(mmap64)
#define DBOX_LFS64_ARE_MACROS 1
#endif

/* Entry points glibc exports but musl does not provide at all. */
#if defined(__GLIBC__)
#define DBOX_EXTRA_HOOKS 1
#endif

#define MAX_FD 65536
#define AT_FDCWD_C (-100)

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */

static dbox_ctx_t g_ctx;
static int g_ready = 0;
/* Recursive: a signal handler can interrupt this thread while it holds one of
 * these locks and then reach an interposed entry point again — HarmonyOS's DFX
 * signal handler calls access("/proc/self/unexpected_die_catch") from the
 * handler frame — which self-deadlocks on a non-recursive mutex. Initialised
 * by dbox_init_once(); a zeroed pthread_mutex_t is a plain mutex, so the tiny
 * window before that degrades to the old behaviour rather than breaking. */
static pthread_mutex_t g_ctx_mu;   /* cwd */
static pthread_mutex_t g_pol_mu;   /* grants */
static pthread_mutex_t g_fd_mu;    /* fd table */

static int g_watch_fd = -1;
/* 看护 fd 的身份指纹（"dev:ino"，由 launcher 写入环境）。exec 后 fd 号可能被
 * 宿主程序关闭并复用，只查 F_GETFD 分不清"还是那条看护管道"与"已被复用"，
 * 见 watch_fd_is_ours()。 */
static char g_watch_id[64];
/* Set while real_posix_spawn() runs. musl implements posix_spawn with
 * CLONE_VM|CLONE_VFORK, so the child shares our address space and reaches the
 * exec hooks below while the parent is suspended — allocating, locking or
 * touching the fd tables there would corrupt the parent's heap. During the
 * window those hooks pass straight through (the env we built for the spawn
 * already carries LD_PRELOAD/DYNOBOX_CFG, so the child stays sandboxed). */
static __thread int g_in_spawn;
static int g_shm_fd = -1;
static char g_self_so[DBOX_PATH_MAX];
static char g_cfg_b64[65536];
static char g_tmp_dir[DBOX_PATH_MAX];   /* --tmp 映射目录（/tmp 重定向目标） */
static char g_trash_dir[DBOX_PATH_MAX]; /* --del-to-trash 回收站目录 */
/* 回收站排除清单（':' 分隔目录前缀，命中即真删不入站）：内建临时目录 +
 * DYNOBOX_TRASH_EXCLUDE（--trash-exclude 累积），见 init 的 trash 段 */
static char g_trash_exclude[8192];
static char g_inject_ldpreload[DBOX_PATH_MAX * 2];

typedef struct {
    char *real;   /* resolved real path at open time */
    char *vpath;
    int   acc;
} fd_ent_t;

static fd_ent_t *g_fds;
static size_t g_fds_cap;

/* ------------------------------------------------------------------ */
/* real libc symbols                                                   */
/* ------------------------------------------------------------------ */

#define REAL(ret, name, sig) static ret (*real_##name) sig;
/* LFS64 entry points are macro aliases of the base functions on musl, so
 * they cannot be declared or interposed there (DBOX_LFS64_ARE_MACROS). */
#ifdef DBOX_LFS64_ARE_MACROS
#define REAL64(ret, name, sig)
#else
#define REAL64(ret, name, sig) static ret (*real_##name) sig;
#endif
REAL(int, open, (const char *, int, ...))
REAL64(int, open64, (const char *, int, ...))
REAL(int, openat, (int, const char *, int, ...))
REAL64(int, openat64, (int, const char *, int, ...))
REAL(int, creat, (const char *, mode_t))
REAL64(int, creat64, (const char *, mode_t))
REAL(FILE *, fopen, (const char *, const char *))
REAL64(FILE *, fopen64, (const char *, const char *))
REAL(FILE *, freopen, (const char *, const char *, FILE *))
REAL64(FILE *, freopen64, (const char *, const char *, FILE *))
REAL(FILE *, tmpfile, (void))
REAL64(FILE *, tmpfile64, (void))
REAL(int, stat, (const char *, struct stat *))
REAL64(int, stat64, (const char *, struct stat64 *))
REAL(int, lstat, (const char *, struct stat *))
REAL64(int, lstat64, (const char *, struct stat64 *))
REAL(int, fstatat, (int, const char *, struct stat *, int))
REAL64(int, fstatat64, (int, const char *, struct stat64 *, int))
REAL(int, statx, (int, const char *, int, unsigned int, struct statx *))
REAL(int, access, (const char *, int))
REAL(int, faccessat, (int, const char *, int, int))
#ifdef DBOX_EXTRA_HOOKS
REAL(int, faccessat2, (int, const char *, int, int))
#endif
REAL(ssize_t, readlink, (const char *, char *, size_t))
REAL(ssize_t, readlinkat, (int, const char *, char *, size_t))
REAL(char *, realpath, (const char *, char *))
REAL(int, statfs, (const char *, struct statfs *))
REAL64(int, statfs64, (const char *, struct statfs64 *))
REAL(int, statvfs, (const char *, struct statvfs *))
REAL64(int, statvfs64, (const char *, struct statvfs64 *))
REAL(DIR *, opendir, (const char *))
REAL(int, scandir, (const char *, struct dirent ***, int (*)(const struct dirent *), int (*)(const struct dirent **, const struct dirent **)))
REAL64(int, scandir64, (const char *, struct dirent64 ***, int (*)(const struct dirent64 *), int (*)(const struct dirent64 **, const struct dirent64 **)))
#ifdef DBOX_EXTRA_HOOKS
REAL(int, scandirat, (int, const char *, struct dirent ***, int (*)(const struct dirent *), int (*)(const struct dirent **, const struct dirent **)))
#endif
REAL(int, ftw, (const char *, int (*)(const char *, const struct stat *, int), int))
REAL(int, nftw, (const char *, int (*)(const char *, const struct stat *, int, struct FTW *), int, int))
REAL64(int, ftw64, (const char *, int (*)(const char *, const struct stat64 *, int), int))
REAL64(int, nftw64, (const char *, int (*)(const char *, const struct stat64 *, int, struct FTW *), int, int))
REAL(int, unlink, (const char *))
REAL(int, unlinkat, (int, const char *, int))
REAL(int, rename, (const char *, const char *))
REAL(int, renameat, (int, const char *, int, const char *))
REAL(int, renameat2, (int, const char *, int, const char *, unsigned int))
REAL(int, mkdir, (const char *, mode_t))
REAL(int, mkdirat, (int, const char *, mode_t))
REAL(int, rmdir, (const char *))
REAL(int, chmod, (const char *, mode_t))
REAL(int, fchmod, (int, mode_t))
REAL(int, fchmodat, (int, const char *, mode_t, int))
REAL(int, chown, (const char *, uid_t, gid_t))
REAL(int, fchown, (int, uid_t, gid_t))
REAL(int, lchown, (const char *, uid_t, gid_t))
REAL(int, fchownat, (int, const char *, uid_t, gid_t, int))
REAL(int, truncate, (const char *, off_t))
REAL64(int, truncate64, (const char *, off64_t))
REAL(int, link, (const char *, const char *))
REAL(int, linkat, (int, const char *, int, const char *, int))
REAL(int, symlink, (const char *, const char *))
REAL(int, symlinkat, (const char *, int, const char *))
REAL(int, mknod, (const char *, mode_t, dev_t))
REAL(int, mknodat, (int, const char *, mode_t, dev_t))
REAL(int, mkfifo, (const char *, mode_t))
REAL(int, mkfifoat, (int, const char *, mode_t))
REAL(int, utime, (const char *, const struct utimbuf *))
REAL(int, futimens, (int, const struct timespec *))
REAL(int, utimes, (const char *, const struct timeval *))
REAL(int, lutimes, (const char *, const struct timeval *))
REAL(int, futimesat, (int, const char *, const struct timeval *))
REAL(int, utimensat, (int, const char *, const struct timespec *, int))
REAL(int, execve, (const char *, char *const *, char *const *))
#ifdef DBOX_EXTRA_HOOKS
REAL(int, execveat, (int, const char *, char *const *, char *const *, int))
#endif
REAL(int, fexecve, (int, char *const *, char *const *))
REAL(int, execv, (const char *, char *const *))
REAL(int, execvp, (const char *, char *const *))
REAL(int, execvpe, (const char *, char *const *, char *const *))
REAL(int, system, (const char *))
REAL(FILE *, popen, (const char *, const char *))
REAL(int, posix_spawn, (pid_t *, const char *, const posix_spawn_file_actions_t *, const posix_spawnattr_t *, char *const *, char *const *))
REAL(int, posix_spawnp, (pid_t *, const char *, const posix_spawn_file_actions_t *, const posix_spawnattr_t *, char *const *, char *const *))
REAL(int, chdir, (const char *))
REAL(int, fchdir, (int))
REAL(char *, getcwd, (char *, size_t))
REAL(void *, dlopen, (const char *, int))
#ifdef DBOX_EXTRA_HOOKS
REAL(void *, dlmopen, (Lmid_t, const char *, int))
#endif
REAL(void *, mmap, (void *, size_t, int, int, int, off_t))
REAL64(void *, mmap64, (void *, size_t, int, int, int, off64_t))
REAL(int, close, (int))
#ifdef DBOX_EXTRA_HOOKS
REAL(int, close_range, (unsigned int, unsigned int, int))
#endif
REAL(int, dup, (int))
REAL(int, dup2, (int, int))
REAL(int, dup3, (int, int, int))
REAL(int, fcntl, (int, int, ...))
REAL(int, socket, (int, int, int))
REAL(int, connect, (int, const struct sockaddr *, socklen_t))
REAL(int, bind, (int, const struct sockaddr *, socklen_t))
#undef REAL
#undef REAL64

static void resolve_all(void)
{
#define RESOLVE(name) real_##name = (__typeof__(real_##name))dlsym(RTLD_NEXT, #name)
#ifdef DBOX_LFS64_ARE_MACROS
#define RESOLVE64(name)
#else
#define RESOLVE64(name) real_##name = (__typeof__(real_##name))dlsym(RTLD_NEXT, #name)
#endif
    RESOLVE(open); RESOLVE64(open64); RESOLVE(openat); RESOLVE64(openat64);
    RESOLVE(creat); RESOLVE64(creat64);
    RESOLVE(fopen); RESOLVE64(fopen64); RESOLVE(freopen); RESOLVE64(freopen64);
    RESOLVE(tmpfile); RESOLVE64(tmpfile64);
    RESOLVE(stat); RESOLVE64(stat64); RESOLVE(lstat); RESOLVE64(lstat64);
    RESOLVE(fstatat); RESOLVE64(fstatat64); RESOLVE(statx);
    RESOLVE(access); RESOLVE(faccessat);
    /* faccessat2 不在此处 RESOLVE：glibc 2.39（Ubuntu 24.04）等不导出该
     * 符号，构造函数期的 dlsym 必然失败并走 ld.so 异常路径
     * （_dl_exception_create_format）→ malloc → PIE 宿主（Electron 等）
     * 分配器 shim 未就绪 → 自旋锁死锁（BUG-021）。改为首次调用时 lazy
     * 解析（见 faccessat2 钩子），彼时 CRT 已就绪、异常路径的 malloc
     * 安全。 */
    RESOLVE(readlink); RESOLVE(readlinkat); RESOLVE(realpath);
    RESOLVE(statfs); RESOLVE64(statfs64); RESOLVE(statvfs); RESOLVE64(statvfs64);
    RESOLVE(opendir);
    RESOLVE(scandir); RESOLVE64(scandir64);
#ifdef DBOX_EXTRA_HOOKS
    RESOLVE(scandirat);
#endif
    RESOLVE(ftw); RESOLVE(nftw); RESOLVE64(ftw64); RESOLVE64(nftw64);
    RESOLVE(unlink); RESOLVE(unlinkat);
    RESOLVE(rename); RESOLVE(renameat); RESOLVE(renameat2);
    RESOLVE(mkdir); RESOLVE(mkdirat); RESOLVE(rmdir);
    RESOLVE(chmod); RESOLVE(fchmod); RESOLVE(fchmodat);
    RESOLVE(chown); RESOLVE(fchown); RESOLVE(lchown); RESOLVE(fchownat);
    RESOLVE(truncate); RESOLVE64(truncate64);
    RESOLVE(link); RESOLVE(linkat); RESOLVE(symlink); RESOLVE(symlinkat);
    RESOLVE(mknod); RESOLVE(mknodat); RESOLVE(mkfifo); RESOLVE(mkfifoat);
    RESOLVE(utime); RESOLVE(utimes); RESOLVE(lutimes); RESOLVE(futimesat);
    RESOLVE(utimensat); RESOLVE(futimens);
    RESOLVE(execve);
#ifdef DBOX_EXTRA_HOOKS
    RESOLVE(execveat);
#endif
    RESOLVE(fexecve);
    RESOLVE(execv); RESOLVE(execvp); RESOLVE(execvpe);
    RESOLVE(system); RESOLVE(popen);
    RESOLVE(posix_spawn); RESOLVE(posix_spawnp);
    RESOLVE(chdir); RESOLVE(fchdir); RESOLVE(getcwd);
    RESOLVE(dlopen);
#ifdef DBOX_EXTRA_HOOKS
    RESOLVE(dlmopen);
#endif
    RESOLVE(mmap); RESOLVE64(mmap64);
    RESOLVE(close);
#ifdef DBOX_EXTRA_HOOKS
    RESOLVE(close_range);
#endif
    RESOLVE(dup); RESOLVE(dup2); RESOLVE(dup3); RESOLVE(fcntl);
    RESOLVE(socket); RESOLVE(connect); RESOLVE(bind);
#undef RESOLVE

    /* glibc >= 2.34 hides some *64 compat symbols from dlsym; on x86_64 the
     * large-file variants share the ABI of their base functions, so fall
     * back to those pointers (struct stat/statfs/... layouts are identical
     * on 64-bit) */
#define FALLBACK(name, base) if (!real_##name) real_##name = (__typeof__(real_##name))real_##base
#ifdef DBOX_LFS64_ARE_MACROS
#define FALLBACK64(name, base)
#else
#define FALLBACK64(name, base) FALLBACK(name, base)
#endif
    FALLBACK64(open64, open);
    FALLBACK64(openat64, openat);
    FALLBACK64(creat64, creat);
    FALLBACK64(fopen64, fopen);
    FALLBACK64(freopen64, freopen);
    FALLBACK64(tmpfile64, tmpfile);
    FALLBACK64(stat64, stat);
    FALLBACK64(lstat64, lstat);
    FALLBACK64(fstatat64, fstatat);
    FALLBACK64(statfs64, statfs);
    FALLBACK64(statvfs64, statvfs);
    FALLBACK64(scandir64, scandir);
    FALLBACK64(ftw64, ftw);
    FALLBACK64(nftw64, nftw);
    FALLBACK64(truncate64, truncate);
    FALLBACK64(mmap64, mmap);
#undef FALLBACK
#undef FALLBACK64
}

/* ------------------------------------------------------------------ */
/* fd table                                                            */
/* ------------------------------------------------------------------ */

static void fd_record(int fd, const char *real, const char *vpath, int acc)
{
    if (fd < 0 || (size_t)fd >= MAX_FD) return;
    pthread_mutex_lock(&g_fd_mu);
    if ((size_t)fd >= g_fds_cap) {
        size_t ncap = g_fds_cap ? g_fds_cap : 1024;
        while (ncap <= (size_t)fd) ncap *= 2;
        g_fds = dbox_realloc(g_fds, sizeof(fd_ent_t) * ncap);
        memset(g_fds + g_fds_cap, 0, sizeof(fd_ent_t) * (ncap - g_fds_cap));
        g_fds_cap = ncap;
    }
    dbox_free(g_fds[fd].real);
    dbox_free(g_fds[fd].vpath);
    g_fds[fd].real = real ? dbox_strdup(real) : NULL;
    g_fds[fd].vpath = vpath ? dbox_strdup(vpath) : NULL;
    g_fds[fd].acc = acc;
    pthread_mutex_unlock(&g_fd_mu);
}

static void fd_clear(int fd)
{
    if (fd < 0 || !g_fds || (size_t)fd >= g_fds_cap) return;
    pthread_mutex_lock(&g_fd_mu);
    dbox_free(g_fds[fd].real);
    dbox_free(g_fds[fd].vpath);
    g_fds[fd].real = NULL;
    g_fds[fd].vpath = NULL;
    g_fds[fd].acc = 0;
    pthread_mutex_unlock(&g_fd_mu);
}

static void fd_copy(int from, int to)
{
    if (from < 0 || to < 0 || !g_fds || (size_t)from >= g_fds_cap) return;
    pthread_mutex_lock(&g_fd_mu);
    if ((size_t)to >= g_fds_cap) {
        size_t ncap = g_fds_cap;
        while (ncap <= (size_t)to) ncap *= 2;
        g_fds = dbox_realloc(g_fds, sizeof(fd_ent_t) * ncap);
        memset(g_fds + g_fds_cap, 0, sizeof(fd_ent_t) * (ncap - g_fds_cap));
        g_fds_cap = ncap;
    }
    dbox_free(g_fds[to].real);
    dbox_free(g_fds[to].vpath);
    g_fds[to].real = g_fds[from].real ? dbox_strdup(g_fds[from].real) : NULL;
    g_fds[to].vpath = g_fds[from].vpath ? dbox_strdup(g_fds[from].vpath) : NULL;
    g_fds[to].acc = g_fds[from].acc;
    pthread_mutex_unlock(&g_fd_mu);
}

/* malloc'd real path for fd (or NULL when unknown) */
static char *fd_path(int fd)
{
    if (fd == AT_FDCWD_C) {
        pthread_mutex_lock(&g_ctx_mu);
        char *r = dbox_strdup(g_ctx.rpwd);
        pthread_mutex_unlock(&g_ctx_mu);
        return r;
    }
    pthread_mutex_lock(&g_fd_mu);
    char *r = (g_fds && (size_t)fd < g_fds_cap && g_fds[fd].real)
        ? dbox_strdup(g_fds[fd].real) : NULL;
    pthread_mutex_unlock(&g_fd_mu);
    if (r) return r;
    char lp[64];
    snprintf(lp, sizeof lp, "/proc/self/fd/%d", fd);
    char buf[DBOX_PATH_MAX];
    ssize_t n = syscall(SYS_readlinkat, AT_FDCWD_C, lp, buf, sizeof buf - 1);
    if (n > 0) { buf[n] = '\0'; return dbox_strdup(buf); }
    return NULL;
}

/* ------------------------------------------------------------------ */
/* lazy initialization                                                 */
/* ------------------------------------------------------------------ */

static pthread_once_t g_once = PTHREAD_ONCE_INIT;
static volatile int g_once_started = 0;
static void dbox_preload_ctor_body(void);

static pthread_mutexattr_t g_mu_attr;

/* Must run before any hook takes a lock (see the mutex declarations). */
static void init_mutexes(void)
{
    pthread_mutexattr_init(&g_mu_attr);
    pthread_mutexattr_settype(&g_mu_attr, PTHREAD_MUTEX_RECURSIVE);
    pthread_mutex_init(&g_ctx_mu, &g_mu_attr);
    pthread_mutex_init(&g_pol_mu, &g_mu_attr);
    pthread_mutex_init(&g_fd_mu, &g_mu_attr);
}

static void dbox_init_once(void)
{
    g_once_started = 1;
    init_mutexes();
    dbox_preload_ctor_body();
}

/* ------------------------------------------------------------------ */
/* BUG-021 late init + reentry sentry                                  */
/* 宿主（Electron/Chromium 等 PIE 可执行文件）导出 malloc 族并配套惰性  */
/* 初始化的分配器 shim，其符号优先级高于一切共享库。构造函数期间任何    */
/* malloc 重入都可能死锁 shim 的自旋锁（详见 util.c）。本库把           */
/* pthread_create（watchdog）等非必需初始化推迟到"首次钩子调用"——      */
/* 彼时进程 CRT 与宿主分配器必然就绪。                                  */
/* g_late_done 置位后不再做任何事；dbox_late_init 从多个钩子入口调用，  */
/* 用 g_once 保证只跑一次。                                            */
static pthread_once_t g_late_once = PTHREAD_ONCE_INIT;
static volatile int g_late_done = 0;

static void start_watch(void);   /* defined below (watchdog section) */

static void dbox_late_init(void)
{
    g_late_done = 1;
    dbox_logf("late init: watchdog arm (watch_fd=%d)", g_watch_fd);
    start_watch();
}

static inline void ensure_late_init(void)
{
    if (__builtin_expect(!g_late_done, 0))
        pthread_once(&g_late_once, dbox_late_init);
}

/* 重入哨兵：构造函数体执行期间（g_ctor_running），任何钩子入口被再次
 * 进入都意味着"某个第三方 ctor 在我们的 ctor 内触发了 interposed 调用"
 * ——这正是 BUG-021 死锁的前兆。写入 stderr 一次（原始 write，无分配），
 * 让"静默空转"至少留下一条可见线索。返回地址供 addr2line 定位具体钩子
 * （gdb: info symbol <addr>）。g_ready 置位后哨兵失效。 */
static volatile int g_ctor_running = 0;
static volatile int g_ctor_reentry_reported = 0;

static void report_ctor_reentry(const void *retaddr)
{
    if (g_ctor_reentry_reported) return;
    g_ctor_reentry_reported = 1;
    char buf[256];
    /* 只取 RA(0)（本函数的直接调用者，恒有效）。多级
     * __builtin_return_address 在钩子被内联/尾调用优化后帧链不完整，
     * 取 RA(1) 会读无效栈 → SIGSEGV（修复期间实测），不得使用。 */
    int n = snprintf(buf, sizeof buf,
                     "dynobox: WARNING reentrant hook call from %p during "
                     "library constructor (BUG-021 risk: host allocator shim "
                     "may deadlock); pid %ld\n",
                     retaddr, (long)getpid());
    if (n > 0) {
        ssize_t r = syscall(SYS_write, 2, buf, (size_t)n);
        (void)r;
    }
}

/* Lazy init: other libraries' constructors (e.g. libselinux) may call
 * interposed symbols BEFORE our own constructor runs, so every hook goes
 * through here first. BUG-021 哨兵在此统一检查：ctor 体执行期间（第三
 * 方 ctor 在我们的 ctor 内触发 interposed 调用）输出一次告警，返回地址
 * 定位调用钩子。 */
static inline void ensure_ready(void)
{
    if (__builtin_expect(!g_once_started, 0))
        pthread_once(&g_once, dbox_init_once);
    if (__builtin_expect(g_ctor_running && !g_ready, 0))
        report_ctor_reentry(__builtin_return_address(0));
}

/* ------------------------------------------------------------------ */
/* gating                                                              */
/* ------------------------------------------------------------------ */

typedef struct {
    char *vpath;   /* path the policy sees (== real path, identity namespace) */
    char *real;    /* resolved real path (fd attribution) */
    int   partial;
    int   tmp_area;   /* 1 = --tmp 映射区：总是可读可写，跳过策略 */
} gate_t;

static int gate_resolve(const char *input, int nofollow_last, gate_t *g)
{
    memset(g, 0, sizeof *g);
    if (!input || !input[0]) return -1;  /* nothing to attribute */
    const char *src = input;
    char mapped[DBOX_PATH_MAX];
    if (g_tmp_dir[0]) {
        /* /tmp 前缀重定向到 g_tmp_dir（应用视角不变，落点可写） */
        if (strcmp(input, "/tmp") == 0) {
            src = g_tmp_dir;
            g->tmp_area = 1;
        } else if (strncmp(input, "/tmp/", 5) == 0) {
            snprintf(mapped, sizeof mapped, "%s%s", g_tmp_dir, input + 4);
            src = mapped;
            g->tmp_area = 1;
        }
    }
    int flags = nofollow_last ? DBOX_NOFOLLOW_LAST : DBOX_FOLLOW_ALL;
    /* identity namespace：策略视角路径 == 真实路径，不需要两份字符串拷贝。
     * real 与 vpath 指向同一块内存，由 gate_free 只释放一次。 */
    int rc = dbox_plan_path(&g_ctx, src, flags, &g->vpath, NULL, &g->partial);
    if (rc == 0) g->real = g->vpath;
    return rc;
}

static int ask_gate(const dbox_policy_t *p, const char *vpath, int acc,
                    char *err, size_t errsz)
{
    return dbox_ask(p, vpath, acc, err, errsz);
}

/* 回收站保护：回收站内的**任何写操作**一律拒绝（只读保护）——包括
 * unlink/rmdir/rename/truncate，以及 open 写模式（O_WRONLY/O_RDWR/O_TRUNC，
 * 覆盖 open+ftruncate 类实现的"清空"路径）；读不受影响。
 *
 * 调用方必须持有 g_pol_mu（gate_check 对整个类别序列只加一次锁）。返回
 * CHECK_ALLOW / CHECK_DENY / CHECK_TRASH，**不在这里写日志**：dbox_logf 会做
 * write 系统调用并取自己的锁，放在策略锁内会让一次日志 I/O 阻塞全进程的
 * 文件操作（原先日志在锁外，合并锁时必须保持这一点）。 */
enum { CHECK_ALLOW = 0, CHECK_DENY = 1, CHECK_TRASH = 2 };

static int check_one_locked(gate_t *g, int acc, int allow_system)
{
    if (g->tmp_area) return CHECK_ALLOW;   /* tmp 映射区总是可读可写，无需策略规则 */
    if (g_trash_dir[0] && (acc & ACC_WRITE) &&
        dbox_path_under(g->vpath, g_trash_dir))
        return CHECK_TRASH;
    dperm_t perm = dbox_policy_check_ex(&g_ctx.pol, g->vpath, acc, ask_gate,
                                        dbox_now_ms(), allow_system);
    return perm == PERM_ALLOW ? CHECK_ALLOW : CHECK_DENY;
}

/* Evaluate each requested access category independently (Windows parity:
 * an open for read+write must pass read AND write rules); all must allow. */
static int gate_check(gate_t *g, int acc, const char *what, int allow_system)
{
    if (!g_ready) return 1;
    static const int cats[3] = { ACC_READ, ACC_WRITE, ACC_EXEC };
    int verdict = CHECK_ALLOW;
    int fail_acc = 0;
    pthread_mutex_lock(&g_pol_mu);
    for (int i = 0; i < 3 && verdict == CHECK_ALLOW; i++) {
        if (acc & cats[i]) {
            verdict = check_one_locked(g, cats[i], allow_system);
            if (verdict != CHECK_ALLOW) fail_acc = cats[i];
        }
    }
    pthread_mutex_unlock(&g_pol_mu);

    /* 日志与 errno 都在锁外（见 check_one_locked 注释） */
    if (verdict == CHECK_TRASH) {
        dbox_logf("DENY  %-7s %s (trash-protected)",
                  dbox_access_name(fail_acc & ACC_ALL), g->vpath);
        errno = EACCES;
        return 0;
    }
    if (verdict == CHECK_DENY) {
        dbox_logf("DENY  %-7s %s (%s)", dbox_access_name(fail_acc & ACC_ALL),
                  g->vpath, what);
        errno = EACCES;
        return 0;
    }
    if (dbox_verbose_enabled)
        dbox_logf("allow %-7s %s", dbox_access_name(acc & ACC_ALL), g->vpath);
    if (!(acc & ACC_ALL)) {   /* unknown bits: fail-closed */
        dbox_logf("DENY  ?%d %s (%s)", acc, g->vpath, what);
        errno = EACCES;
        return 0;
    }
    return 1;
}

/* 元数据读（stat/access/readlink/opendir 等）：只做 deny 检查，**不参与
 * allow/ask 判定**——存在性/属性探测不携带文件内容，查询结果（存在与否/
 * 时间戳/大小）由真实 API 返回，与宿主导无沙箱行为一致。此前全量 read 判定
 * 让 bash 的 PATH 搜索（逐目录 stat 候选命令，命令不存在也 stat）每次都触发
 * read ask：cache_ttl=0 不缓存 → "ls && cat" 平凡命令冒 30+ 次无关 ask。
 * 跨平台统一：Windows GetFileAttributes 即 sandboxCheckPathDenyOnly（只拦
 * deny）；macOS 完全不 interpose stat 家族（全透传）。此处已对齐到 deny-only。
 * 命中 deny 规则（含 readonly 全盘 read deny）→ EACCES；否则放行。 */
static int gate_meta_read(gate_t *g, int acc, const char *what)
{
    if (g->tmp_area) return 1;
    if (!g_ready) return 1;
    pthread_mutex_lock(&g_pol_mu);
    dperm_t perm = dbox_policy_eval_static_ex(&g_ctx.pol, g->vpath, acc, 1);
    pthread_mutex_unlock(&g_pol_mu);
    if (perm == PERM_DENY) {
        dbox_logf("DENY  %-7s %s (%s)", dbox_access_name(acc & ACC_ALL), g->vpath, what);
        errno = EACCES;
        return 0;
    }
    return 1;
}

/* 元数据读 gate 入口：解析路径 → deny-only 判定。通过时把解析后的真实路径
 * 交给调用方（--tmp 映射场景透传用）；未启用时返回 1（透传原路径）。 */
static void gate_free(gate_t *g);   /* 定义在本函数之后 */
static int gate_meta(const char *input, int nofollow_last, int acc,
                     const char *what, char **realp)
{
    ensure_ready();
    ensure_late_init();
    if (realp) *realp = NULL;
    if (!g_ready || !input || !input[0]) return 1;
    gate_t g;
    if (gate_resolve(input, nofollow_last, &g) != 0) { errno = EACCES; return 0; }
    int ok = gate_meta_read(&g, acc, what);
    if (ok && realp) {
        /* real 与 vpath 是同一块内存：移交所有权后两者都要清空，
         * 否则 gate_free 会把已移交的指针释放掉 */
        *realp = g.real;
        g.real = NULL;
        g.vpath = NULL;
    }
    gate_free(&g);
    return ok;
}

/* 目标当前不存在（读/删探测语义，与 Windows GetFileAttributesExW 失败同源）：
 * 用于"不存在路径透传"——read 打开/删除不存在的目标是 no-op（真实 API 返回
 * ENOENT），沙箱若强行判定会把无害的探测变成 EACCES/ask 弹窗。 */
static int path_not_exist(const char *p)
{
    struct stat st;
    if (syscall(SYS_newfstatat, AT_FDCWD_C, p, &st, 0) != 0)
        return errno == ENOENT;
    return 0;
}

/* mkdir 目标已存在：这次调用注定返回 EEXIST，没有副作用，因此不必问上游。
 * 典型噪声源是 mkdir -p 式逐级创建（hdcthis 的 mkdir_p、npm 的 cache 准备）：
 * 它们会对 /storage、$HOME 这类早已存在的层级反复 mkdir，若这些层级不在 allow
 * 列表里，每次都要 ask；上游不响应时整条命令会卡满 ask 超时（hdcthis connect
 * 就是卡在这里）。调用方拿到 true 后只做 deny 判定、不 ask，再把调用透传给内核
 * （与 Windows CreateDirectoryW / macOS wrap_mkdir 的既有做法对齐）。
 * --tmp 映射下 /tmp 是虚拟路径，不能直接 stat，跳过该捷径。 */
static int mkdir_target_exists(const char *p)
{
    if (!p || !p[0]) return 0;
    if (g_tmp_dir[0] && (strcmp(p, "/tmp") == 0 || strncmp(p, "/tmp/", 5) == 0))
        return 0;
    /* 这里**不能**用目录前缀缓存做捷径：返回 1 会让调用方只做 deny 判定就把
     * 调用透传给内核，而内核会真的创建目录。若缓存误判"目标已存在"（例如
     * 目录在 TTL 内被删除后重建），本该 ask 的 mkdir 就被静默放行——那是
     * 审批绕过。必须真实 stat。 */
    struct stat st;
    return syscall(SYS_newfstatat, AT_FDCWD_C, p, &st, 0) == 0;
}

/* 写类操作的父目录链缺失判定：目标路径的直接父目录不存在 → 该写注定失败
 * （open/mkdir/link/rename 目标等返回 ENOENT），直接透传真实 API 让宿主产生
 * 权威错误码，不触发 ask。与 path_not_exist 同一哲学（Windows
 * sandboxCheckWriteParentMissing 的同构实现）——典型噪音源：dbghelp/SymSrv
 * 按模块内嵌 CodeView 路径（node.exe 的 c:\ws\out\Release\node.pdb 等）探测
 * 并尝试写入符号缓存，这些路径在多数机器上不存在。
 *
 * 只检查直接父目录（一次 stat）：父目录存在则更上层必然存在；父目录缺失时
 * 操作必然 ENOENT。raw syscall 避免递归进入拦截层。返回 1 = 父链缺失。 */
static int write_parent_missing(const char *p)
{
    if (!p || !p[0]) return 0;
    /* 剥掉末段分量（最后一个 '/' 之前），得到直接父目录。
     * 栈上拷贝：该函数在每次写打开时执行，堆分配会成为热路径噪声。 */
    size_t len = strlen(p);
    if (len + 1 > DBOX_PATH_MAX) return 0;
    char dup[DBOX_PATH_MAX];
    /* 目录前缀缓存以绝对路径为键：相对路径先拼上 cwd，才能吃到缓存。
     * 未命中只是走下面的 stat（语义不变）。 */
    if (p[0] == '/') {
        memcpy(dup, p, len + 1);
    } else {
        const char *cwd = g_ctx.rpwd;
        size_t cl = strlen(cwd);
        if (cl + 1 + len + 1 > sizeof dup) return 0;
        memcpy(dup, cwd, cl);
        dup[cl] = '/';
        memcpy(dup + cl + 1, p, len + 1);
    }
    /* 末尾 '/' 是路径分隔符而非分量，内核接受尾斜杠（mkdir("a/b/") 等同
     * "a/b"）。不先剥掉的话下方 strrchr 会把目标自身当成父目录，"父目录
     * 存在、目标不存在"的普通创建会被误判成父链缺失并直接返回 ENOENT，
     * 例如 git init 的 mkdir(".git/hooks/")。 */
    size_t dlen = strlen(dup);   /* 相对路径已拼上 cwd，长度以 dup 为准 */
    while (dlen > 1 && dup[dlen - 1] == '/') dup[--dlen] = '\0';
    char *slash = strrchr(dup, '/');
    if (!slash || slash == dup) return 0;   /* 无父目录分量（相对单段名 / 根） */
    *slash = '\0';
    /* 父目录刚被解析验证过（目录前缀缓存）⇒ 必然存在，免掉这次 stat：
     * 解压/安装类负载每个文件都要走这里，而父目录是同一棵树的同一层。 */
    if (dbox_dir_cache_hit(dup)) return 0;
    int missing = 0;
    struct stat st;
    if (syscall(SYS_newfstatat, AT_FDCWD_C, dup, &st, 0) != 0)
        missing = (errno == ENOENT);
    return missing;
}

static void gate_free(gate_t *g)
{
    if (g->real && g->real != g->vpath) dbox_free(g->real);
    dbox_free(g->vpath);
    memset(g, 0, sizeof *g);
}

/* gate one path; on allow returns 1 and `realp` receives the resolved real
 * path (used for fd attribution). The program's own path is always handed
 * to the kernel (identity namespace, no translation). */
static int gate1x(const char *input, int nofollow_last, int acc,
                  const char *what, int allow_system, char **realp)
{
    ensure_ready();
    ensure_late_init();
    *realp = NULL;
    /* A NULL or empty path cannot be attributed (open(""), access(NULL),
     * AT_EMPTY_PATH-style calls): hand it to the kernel, which produces the
     * authoritative error. Returning a gate with an empty vpath would feed a
     * NULL path into the policy matcher and fault inside the sandbox itself. */
    if (!g_ready || !input || !input[0]) return 1;
    gate_t g;
    if (gate_resolve(input, nofollow_last, &g) != 0) {
        gate_free(&g);   /* 防御：失败路径也不留部分分配 */
        errno = EACCES;
        return 0;
    }
    if (!gate_check(&g, acc, what, allow_system)) { gate_free(&g); return 0; }
    /* real == vpath（identity namespace）：移交后清空两者，避免双重释放 */
    *realp = g.real;
    g.real = NULL;
    g.vpath = NULL;
    gate_free(&g);
    return 1;
}

static int gate1(const char *input, int nofollow_last, int acc,
                 const char *what, char **realp)
{
    return gate1x(input, nofollow_last, acc, what, 1, realp);
}

/* --tmp 映射只重写 /tmp 前缀的路径（与 gate_resolve 的判定完全一致）：只有
 * 真正处于映射区的输入才需要把解析后的映射路径交给内核；其他路径必须保持
 * 原样——尤其是 dlopen(soname) 依赖动态链接器的搜索路径，传绝对化后的
 * real（会被解析成 cwd 下的不存在路径）会让 NNRt 等依赖库加载失败。 */
static inline int tmp_path_mapped(const char *path)
{
    return g_tmp_dir[0] && path && path[0] == '/' &&
           (strcmp(path, "/tmp") == 0 || strncmp(path, "/tmp/", 5) == 0);
}
static inline const char *xpath(const char *path, const char *real)
{
    if (tmp_path_mapped(path) && real && real[0]) return real;
    return path;
}
/* 前缀替换（无 gate real 的场景，如 execve）：/tmp -> g_tmp_dir */
static inline const char *xtmp_prefix(const char *path, char *buf, size_t bufsz)
{
    if (!tmp_path_mapped(path)) return path;
    if (strcmp(path, "/tmp") == 0) return g_tmp_dir;
    snprintf(buf, bufsz, "%s%s", g_tmp_dir, path + 4);
    return buf;
}
/* at 变体：仅当 gate 的输入路径（绝对化的 gated）落在 /tmp 映射区时，改用
 * 映射后的绝对路径 + AT_FDCWD；否则保持 (dirfd, path) 原样交给内核。 */
#define XPAT_EXEC(fn, dirfd, path, gated, real, ...) \
    ((tmp_path_mapped(gated) && (real) && (real)[0]) \
         ? (fn)(AT_FDCWD, (real), __VA_ARGS__) \
         : (fn)((dirfd), (path), __VA_ARGS__))

/* *at() helper: absolute input string from dirfd+path (malloc'd) */
static char *at_abs(int dirfd, const char *path)
{
    if (!path) return NULL;
    if (path[0] == '/') return dbox_strdup(path);
    char *base = fd_path(dirfd);
    if (!base) return NULL;
    if (!path[0]) return base;
    char *j = dbox_path_join(base, path);
    dbox_free(base);
    return j;
}

/* open 族 flags → 访问类别的语义判定在 core（policy.c 的
 * dbox_acc_from_open_flags）：目录枚举（O_DIRECTORY 无写位）= deny-only、
 * O_TMPFILE（剥离 O_DIRECTORY 位）= 写模式。带单元测试（unit_policy）。 */

static int mode_to_acc(int mode)
{
    if (mode & X_OK) return ACC_EXEC;
    if (mode & W_OK) return ACC_WRITE;
    return ACC_READ;   /* R_OK / F_OK */
}

/* ------------------------------------------------------------------ */
/* exec / env helpers                                                  */
/* ------------------------------------------------------------------ */

static const char *const k_inject_names[] = {
    "LD_PRELOAD", "DYNOBOX_CFG", "DYNOBOX_PRELOAD", "DYNOBOX_WATCH_FD",
    "DYNOBOX_WATCH_ID",
    "DYNOBOX_SHM_FD", "DYNOBOX_LOG", "DYNOBOX_VERBOSE", "DYNOBOX_TMP",
    "DYNOBOX_TRASH", NULL
};

static char **build_envp(char *const *envp, size_t *first_new)
{
    size_t n = 0;
    if (envp) while (envp[n]) n++;
    char **out = dbox_malloc(sizeof(char *) * (n + 16));
    size_t w = 0;
    for (size_t i = 0; i < n; i++) {
        const char *e = envp[i];
        int skip = 0;
        for (int k = 0; k_inject_names[k]; k++) {
            size_t l = strlen(k_inject_names[k]);
            if (strncmp(e, k_inject_names[k], l) == 0 && e[l] == '=') { skip = 1; break; }
        }
        if (!skip) out[w++] = (char *)e;
    }
    size_t base = w;   /* index of the first entry this function owns */
    char buf[65536 + DBOX_PATH_MAX * 2 + 64];
    snprintf(buf, sizeof buf, "LD_PRELOAD=%s", g_inject_ldpreload);
    out[w++] = dbox_strdup(buf);
    snprintf(buf, sizeof buf, "DYNOBOX_CFG=%s", g_cfg_b64);
    out[w++] = dbox_strdup(buf);
    snprintf(buf, sizeof buf, "DYNOBOX_PRELOAD=%s", g_self_so);
    out[w++] = dbox_strdup(buf);
    if (g_watch_fd >= 0) {
        snprintf(buf, sizeof buf, "DYNOBOX_WATCH_FD=%d", g_watch_fd);
        out[w++] = dbox_strdup(buf);
    }
    if (g_watch_id[0]) {
        snprintf(buf, sizeof buf, "DYNOBOX_WATCH_ID=%s", g_watch_id);
        out[w++] = dbox_strdup(buf);
    }
    if (g_shm_fd >= 0) {
        snprintf(buf, sizeof buf, "DYNOBOX_SHM_FD=%d", g_shm_fd);
        out[w++] = dbox_strdup(buf);
    }
    if (dbox_log_path()) {
        snprintf(buf, sizeof buf, "DYNOBOX_LOG=%s", dbox_log_path());
        out[w++] = dbox_strdup(buf);
    }
    if (dbox_verbose_enabled) out[w++] = dbox_strdup("DYNOBOX_VERBOSE=1");
    if (g_tmp_dir[0]) {
        snprintf(buf, sizeof buf, "DYNOBOX_TMP=%s", g_tmp_dir);
        out[w++] = dbox_strdup(buf);
    }
    if (g_trash_dir[0]) {
        snprintf(buf, sizeof buf, "DYNOBOX_TRASH=%s", g_trash_dir);
        out[w++] = dbox_strdup(buf);
    }
    out[w] = NULL;
    *first_new = base;
    return out;
}

/* Only the entries build_envp() created are ours to free. Matching on the
 * "DYNOBOX_" prefix instead also frees DYNOBOX_SANDBOX, which arrives from the
 * launcher through environ and is not heap-allocated: freeing it corrupts the
 * heap and surfaces later as SIGTRAP/SIGSEGV (seen inside posix_spawn).
 * `first_new` is the index build_envp() reported. */
static void free_envp(char **env, size_t first_new)
{
    if (!env) return;
    for (size_t i = first_new; env[i]; i++) dbox_free(env[i]);
    dbox_free(env);
}

/* Extract the interpreter from a script's shebang line (raw syscalls, so
 * this never re-enters the interposed wrappers). `real_path` must be a
 * real-space path. Returns 1 and fills `out` when the file starts with
 * "#!"; relative interpreters are resolved against the script's directory
 * (Linux >= 5.3 semantics). */
static int shebang_interpreter(const char *real_path, char *out, size_t outsz)
{
    int fd = (int)syscall(SYS_openat, AT_FDCWD_C, real_path, O_RDONLY, 0);
    if (fd < 0) return 0;
    char buf[320];
    ssize_t n = syscall(SYS_read, fd, buf, (size_t)(sizeof buf - 1));
    syscall(SYS_close, fd);
    if (n < 4 || buf[0] != '#' || buf[1] != '!') return 0;
    /* first line, without the leading "#!" */
    char *line = buf + 2;
    ssize_t len = n - 2;
    for (ssize_t i = 0; i < len; i++)
        if (line[i] == '\n') { len = i; break; }
    while (len > 0 && (line[len-1] == ' ' || line[len-1] == '\t' ||
                       line[len-1] == '\r'))
        len--;
    char *s = line;
    size_t rem = (size_t)len;
    while (rem > 0 && (*s == ' ' || *s == '\t')) { s++; rem--; }
    size_t ilen = 0;
    while (ilen < rem && s[ilen] != ' ' && s[ilen] != '\t') ilen++;
    if (ilen == 0 || ilen >= outsz) return 0;
    if (s[0] == '/') {
        memcpy(out, s, ilen);
        out[ilen] = '\0';
    } else {
        /* relative interpreter: kernel resolves it against the script dir */
        const char *slash = strrchr(real_path, '/');
        size_t dl = slash ? (size_t)(slash - real_path) : 0;
        if (dl + 1 + ilen >= outsz) return 0;
        memcpy(out, real_path, dl);
        out[dl] = '/';
        memcpy(out + dl + 1, s, ilen);
        out[dl + 1 + ilen] = '\0';
    }
    return 1;
}

/* gate exec of `input` (execute rule + setuid/setgid + shebang interpreter).
 * Returns 0 = allowed, -1 = denied (errno set). */
static int gate_exec_d(const char *input, int depth)
{
    if (!g_ready) return 0;
    char *real = NULL;
    if (!gate1(input, 0, ACC_EXEC, "exec", &real)) return -1;
    /* refuse setuid/setgid binaries: the loader drops LD_PRELOAD for them,
     * which would silently defeat the sandbox */
    struct stat st;
    const char *rp = real ? real : input;
    if (syscall(SYS_newfstatat, AT_FDCWD_C, rp, &st, 0) == 0 &&
        (st.st_mode & (S_ISUID | S_ISGID))) {
        dbox_logf("DENY exec (setuid/setgid): %s", input);
        dbox_free(real);
        errno = EACCES;
        return -1;
    }
    /* The kernel loads a script's shebang interpreter WITHOUT consulting
     * this layer, so an allowed script could smuggle in a denied
     * interpreter. Parse "#!" and gate the interpreter as execute too. */
    if (depth < 5 && rp) {
        char interp[DBOX_PATH_MAX];
        if (shebang_interpreter(rp, interp, sizeof interp)) {
            dbox_logf("exec shebang interpreter: %s", interp);
            if (gate_exec_d(interp, depth + 1) != 0) {
                dbox_logf("DENY exec (shebang interpreter denied): %s", interp);
                dbox_free(real);
                errno = EACCES;
                return -1;
            }
        }
    }
    dbox_free(real);
    return 0;
}

static int gate_exec(const char *input)
{
    return gate_exec_d(input, 0);
}

/* PATH search mirroring execvp/execvpe so every candidate is gated */
static char *find_in_path(const char *name, char *const *envp)
{
    const char *pathv = NULL;
    for (char *const *e = envp; e && *e; e++)
        if (strncmp(*e, "PATH=", 5) == 0) { pathv = *e + 5; break; }
    if (!pathv) pathv = "/usr/bin:/bin";
    if (strchr(name, '/')) return dbox_strdup(name);
    char pbuf[DBOX_PATH_MAX];
    snprintf(pbuf, sizeof pbuf, "%s", pathv);
    char *save = NULL;
    for (char *dir = strtok_r(pbuf, ":", &save); dir; dir = strtok_r(NULL, ":", &save)) {
        char cand[DBOX_PATH_MAX];
        if (dir[0]) snprintf(cand, sizeof cand, "%s/%s", dir, name);
        else snprintf(cand, sizeof cand, "%s", name);
        if (gate_exec(cand) != 0) { errno = EACCES; continue; }
        /* verify the candidate really exists before committing to it, so
         * the kernel-level ENOENT fallback of execvp keeps working */
        struct stat st;
        if (syscall(SYS_newfstatat, AT_FDCWD_C, cand, &st, 0) != 0) continue;
        return dbox_strdup(cand);   /* allowed */
    }
    errno = EACCES;
    return NULL;
}

/* ------------------------------------------------------------------ */
/* watchdog: launcher died => kill this subtree (fail-safe)            */
/* ------------------------------------------------------------------ */

/* 看护 fd 是否仍是 launcher 创建的那条管道。
 *
 * exec 后 fd 号会被宿主程序"关闭 + 复用"：node 的 spawn 用 close-on-exec 关掉
 * 非 stdio fd，紧跟着 JDK/node 启动时的大量 open() 又把同一个数字占走（通常是
 * 3，因为它是关闭后最小的空闲 fd）。此时 F_GETFD 检查通过，但 fd 指向的是普通
 * 文件：poll() 立刻可读、read() 返回 0（文件末尾），watch_thread 便把它当成
 * "launcher 已死"，kill(-pgid, SIGKILL) 把整棵进程树无声抹掉。
 *
 * 这正是 devecocli 卡在 "Start generating p12" 的根因：signature generate 通过
 * execa spawn /usr/bin/java，java 启动即占用该 fd 号，于是整条命令在毫秒级被
 * 自己人杀掉，内部毫无输出、外部只看到"卡住后消失"。
 *
 * launcher 把管道读端的 st_dev/st_ino 通过 DYNOBOX_WATCH_ID 传下来，比对一致才
 * 认为通道可信。 */
static int watch_fd_is_ours(void)
{
    if (!g_watch_id[0]) return 0;
    struct stat st;
    if (dbox_raw_fstatat(g_watch_fd, "", &st, 0x1000 /* AT_EMPTY_PATH */) != 0)
        return 0;
    char cur[64];
    snprintf(cur, sizeof cur, "%llu:%llu",
             (unsigned long long)st.st_dev, (unsigned long long)st.st_ino);
    return strcmp(cur, g_watch_id) == 0;
}

/* 说明：fd 校验已经足够区分"通道可信"与"fd 被复用"——可信的通道 EOF 只能是
 * launcher 退出（写端只在 launcher 手里），不可信则根本不武装看护，因此这里
 * 不需要再引入 pid 判据（launcher 被杀后会短暂成为僵尸，kill(pid,0) 对僵尸
 * 仍返回成功，反而会漏掉真正的清理）。 */

static void *watch_thread(void *arg)
{
    /* 看护线程只做 poll/read/fcntl，绝不该参与宿主进程的信号处理。
     *
     * 线程创建时继承宿主的信号掩码，于是进程级 SIGCHLD 可能被这个线程领走；
     * 单线程宿主（zsh / sh 等待前台作业时正是靠 sigsuspend() 等 SIGCHLD 唤醒）
     * 的主线程于是永远停在 sigsuspend 里——子进程早已退出，它却在等一个不会再
     * 来的信号，表现为"命令没有任何输出地无限期卡死"（无超时可自愈，只能被杀）。
     * 屏蔽全部信号后，SIGCHLD 只能落到宿主自己的线程；同时看护的 poll() 也不会
     * 再被 EINTR 打断。 */
    sigset_t all;
    sigfillset(&all);
    pthread_sigmask(SIG_BLOCK, &all, NULL);

    (void)arg;
    /* Poll in short ticks: closing the watched fd does NOT wake a blocked
     * poll(), so a daemon-style close() must be detected by re-checking
     * fd validity between ticks (fail-closed either way). */
    for (;;) {
        /* 每个 tick 先复核 fd 身份：宿主程序可能在 exec 前后关闭看护 fd 并把
         * 同一个数字复用给别的东西（node spawn 的 close-on-exec，紧接着 JDK /
         * node 的 open 占走最小的空闲 fd）。一旦 fd 不再指向 launcher 的管道，
         * 读它只会得到"别的对象 EOF"——那不是 launcher 死亡，看护必须退出而不是
         * kill 整棵树。devecocli 卡在 "Start generating p12" 正是这条路径。 */
        if (!watch_fd_is_ours()) return NULL;
        struct pollfd p = { .fd = g_watch_fd, .events = POLLIN | POLLHUP };
        int r = dbox_raw_poll(&p, 1, 250);
        if (r > 0) {
            char c;
            ssize_t n = syscall(SYS_read, g_watch_fd, &c, 1);
            if (n == 0) {
                /* EOF 前再确认一次，避免"刚好在 tick 之间被复用"的竞态 */
                if (!watch_fd_is_ours()) return NULL;
                break;                           /* EOF: launcher gone */
            }
            if (n > 0) continue;                 /* spurious byte */
            if (errno != EINTR && errno != EAGAIN) break;
        } else if (r == 0) {
            if (syscall(SYS_fcntl, g_watch_fd, F_GETFD) == -1 && errno == EBADF) {
                /* 进程自己关掉了看护 fd：通道已不存在，退出看护即可；launcher
                 * 真死亡时写端关闭会先给出 POLLHUP/EOF，走上面那条路。 */
                return NULL;
            }
        } else if (errno != EINTR) {
            break;
        }
    }
    dbox_logf("launcher gone: killing sandboxed process tree");
    long pg = syscall(SYS_getpgid, 0L);
    if (pg > 0) syscall(SYS_kill, -pg, SIGKILL);
    syscall(SYS_exit_group, 129);
    return NULL;
}

static void start_watch(void)
{
    /* Verify the watch fd before arming the watchdog. A re-exec through
     * posix_spawn with close-on-exec file actions (node's execFileSync, for
     * instance) closes it; watch_thread would then read the resulting EBADF
     * as "launcher gone" and kill the whole tree. Without a usable channel
     * there is nothing to watch — the launcher's process-group kill still
     * applies, so the fail-safe degrades rather than firing spuriously. */
    if (g_watch_fd < 0) return;
    if (syscall(SYS_fcntl, g_watch_fd, F_GETFD) == -1) return;
    if (!watch_fd_is_ours()) {
        /* fd 号已被宿主复用（或指纹缺失）：通道不可信，不武装看护，避免把
         * "读到别的对象 EOF" 误判成 launcher 死亡而 kill 整棵树。 */
        if (dbox_log_path())
            dbox_logf("watchdog not armed: fd %d reused by host", g_watch_fd);
        return;
    }
    if (dbox_log_path())
        dbox_logf("watchdog armed (watch_fd=%d)", g_watch_fd);
    pthread_t t;
    pthread_attr_t a;
    pthread_attr_init(&a);
    pthread_attr_setdetachstate(&a, PTHREAD_CREATE_DETACHED);
    pthread_attr_setstacksize(&a, 256 * 1024);
    if (pthread_create(&t, &a, watch_thread, NULL) != 0) {
        /* watchdog unavailable: the launcher's group kill still applies */
        if (dbox_log_path())
            dbox_logf("watchdog pthread_create failed (errno=%d)", errno);
    }
    pthread_attr_destroy(&a);
}

static void atfork_prepare(void)
{
    pthread_mutex_lock(&g_ctx_mu);
    pthread_mutex_lock(&g_pol_mu);
    pthread_mutex_lock(&g_fd_mu);
}
static void atfork_parent(void)
{
    pthread_mutex_unlock(&g_fd_mu);
    pthread_mutex_unlock(&g_pol_mu);
    pthread_mutex_unlock(&g_ctx_mu);
}
static void atfork_child(void)
{
    /* The child inherits the locks' owner (the parent's TID) but none of its
     * threads, so a recursive mutex would look "held by another thread" and
     * block forever. Only this thread survives the fork, so start clean.
     * Deliberately no start_watch() here: only async-signal-safe work is
     * permitted between fork() and exec(), and creating a thread there breaks
     * subprocess-style forks. exec() restores the watchdog by re-running our
     * constructor in the new image. */
    pthread_mutex_init(&g_fd_mu, &g_mu_attr);
    pthread_mutex_init(&g_pol_mu, &g_mu_attr);
    pthread_mutex_init(&g_ctx_mu, &g_mu_attr);
}

/* ------------------------------------------------------------------ */
/* constructor                                                         */
/* ------------------------------------------------------------------ */

static void init_from_env(void)
{
    const char *cfg = getenv("DYNOBOX_CFG");
    if (!cfg || !cfg[0]) return;   /* not sandboxed: full passthrough */
    /* BUG-015：DYNOBOX_CFG 是 base64 编码的策略（约 ×4/3 膨胀）。历史实现用固定
     * 64KB 缓冲静默截断，截断后解码失败仅告警不阻断——策略超过约 48-50KB（或
     * 单条超长 endpoint/path）时沙箱形同虚设（fail-open），被禁文件可读且调用方
     * 难以察觉。现在：超长或解码失败一律 fail-closed（终止进程），宁可不执行也
     * 不让"看似有沙箱、实则裸奔"的子进程继续运行。 */
    if (strlen(cfg) >= sizeof g_cfg_b64) {
        fprintf(stderr, "dynobox: DYNOBOX_CFG 超长（%zu bytes，缓冲 %zu），沙箱拒绝启动\n",
                strlen(cfg), sizeof g_cfg_b64);
        _exit(127);
    }
    memcpy(g_cfg_b64, cfg, strlen(cfg) + 1);
    dbox_policy_init(&g_ctx.pol);
    if (dbox_cfg_decode(g_cfg_b64, &g_ctx.pol) != 0) {
        fprintf(stderr, "dynobox: invalid DYNOBOX_CFG; sandbox refused to start\n");
        _exit(127);
    }
    if (syscall(SYS_getcwd, g_ctx.rpwd, sizeof g_ctx.rpwd) <= 0)
        strcpy(g_ctx.rpwd, "/");
    const char *wf = getenv("DYNOBOX_WATCH_FD");
    if (wf && wf[0]) {
        g_watch_fd = atoi(wf);
        /* BUG-021：watchdog 线程不在此启动。pthread_create 内部分配
         * （stack cache 等）在 PIE 宿主分配器 shim 未就绪期同样触发
         * malloc 重入死锁。改由首次钩子调用（ensure_ready 后的
         * dbox_late_init）启动，彼时 CRT 已完全就绪。 */
    }
    const char *wid = getenv("DYNOBOX_WATCH_ID");
    if (wid && wid[0]) snprintf(g_watch_id, sizeof g_watch_id, "%s", wid);
    const char *shmenv = getenv("DYNOBOX_SHM_FD");
    if (shmenv && shmenv[0]) {
        g_shm_fd = atoi(shmenv);
        dbox_shared_attach(g_shm_fd);
    }
    const char *lg = getenv("DYNOBOX_LOG");
    if (lg && lg[0]) dbox_log_open(lg);
    if (getenv("DYNOBOX_VERBOSE")) dbox_verbose_enabled = 1;
    const char *tmpenv = getenv("DYNOBOX_TMP");
    if (tmpenv && tmpenv[0]) {
        char *n = dbox_normpath(tmpenv);
        if (n && n[0] == '/')
            snprintf(g_tmp_dir, sizeof g_tmp_dir, "%s", n);
        dbox_free(n);
    }
    const char *trash = getenv("DYNOBOX_TRASH");
    if (trash && trash[0]) {
        char *n = dbox_normpath(trash);
        if (n && n[0] == '/')
            snprintf(g_trash_dir, sizeof g_trash_dir, "%s", n);
        dbox_free(n);
    }
    /* 回收站排除清单：内建临时目录 + --trash-exclude 累积（DYNOBOX_TRASH_EXCLUDE，
     * ':' 分隔）。构建工具的零时产物（/tmp 下的 esbuild 缓存目录等）是回收站
     * 条目的主要噪音，命中清单的删除直接真删（trash_move 返回 -3）。清单截断
     * 只缩小保护面（漏排除多入站），不会误删清单外路径。 */
    {
        const char *user_exclude = getenv("DYNOBOX_TRASH_EXCLUDE");
        const char *built = "/tmp:/var/tmp:/dev/shm";
        size_t off = 0;
        int wrote = snprintf(g_trash_exclude, sizeof g_trash_exclude, "%s", built);
        if (wrote > 0) off = (size_t)wrote;
        if (g_tmp_dir[0] && off + 1 < sizeof g_trash_exclude)
            off += (size_t)snprintf(g_trash_exclude + off, sizeof g_trash_exclude - off, ":%s", g_tmp_dir);
        if (user_exclude && user_exclude[0] && off + 1 < sizeof g_trash_exclude)
            snprintf(g_trash_exclude + off, sizeof g_trash_exclude - off, ":%s", user_exclude);
    }

    /* g_ready 置位即哨兵窗口关闭：此后钩子重入是运行期正常路径。 */
    g_ready = 1;
    g_ctor_running = 0;
    dbox_logf("sandbox active (pid %ld, cwd %s, %d rules)",
              (long)getpid(), g_ctx.rpwd, g_ctx.pol.nrules);
}

__attribute__((constructor(150)))
static void dbox_preload_ctor(void)
{
    ensure_ready();
}

static void dbox_preload_ctor_body(void)
{
    /* 哨兵窗口：从 ctor 体开始到 g_ready 置位，任何钩子重入都上报。
     * dbox_logf 等本库内部函数经由 rawio 直连，不会经过 interposed
     * 入口，不会误报。 */
    g_ctor_running = 1;
    Dl_info info;
    if (dladdr((void *)&dbox_preload_ctor_body, &info) && info.dli_fname) {
        if (info.dli_fname[0] == '/') {
            snprintf(g_self_so, sizeof g_self_so, "%s", info.dli_fname);
        } else {
            char cwd[DBOX_PATH_MAX];
            if (syscall(SYS_getcwd, cwd, sizeof cwd) > 0) {
                char *j = dbox_path_join(cwd, info.dli_fname);
                snprintf(g_self_so, sizeof g_self_so, "%s", j);
                dbox_free(j);
            } else {
                snprintf(g_self_so, sizeof g_self_so, "%s", info.dli_fname);
            }
        }
    }
    const char *ld = getenv("LD_PRELOAD");
    if (ld && ld[0] && g_self_so[0]) {
        if (strstr(ld, g_self_so))
            snprintf(g_inject_ldpreload, sizeof g_inject_ldpreload, "%s", ld);
        else
            snprintf(g_inject_ldpreload, sizeof g_inject_ldpreload, "%s %s",
                     ld, g_self_so);
    } else {
        snprintf(g_inject_ldpreload, sizeof g_inject_ldpreload, "%s", g_self_so);
    }
    resolve_all();
    pthread_atfork(atfork_prepare, atfork_parent, atfork_child);
    init_from_env();
    g_ctor_running = 0;
}

/* ------------------------------------------------------------------ */
/* open family                                                         */
/* ------------------------------------------------------------------ */

int open(const char *path, int flags, ...)
{
    char *real = NULL;
    int acc = dbox_acc_from_open_flags(flags);
    int nofollow = (flags & O_NOFOLLOW) ? 1 : 0;
    /* 读模式且目标不存在 → 透传（真实 open 返回 ENOENT），不判定不 ask：
     * 读不到任何内容，只是把"不存在"结果透传给探测/容错逻辑（Windows
     * sandboxCheckNotExistRead、macOS wrap_unlink 同一哲学）。有创建位的
     * open（O_CREAT/O_TMPFILE/截断/追加/写模式）走正常判定——那是"写入"语义。 */
    if (acc == ACC_READ && dbox_path_has_content(path) && path_not_exist(path)) {
        int fd = real_open(path, flags);
        int e = errno;
        if (fd >= 0) fd_record(fd, path, NULL, acc);
        errno = e;
        return fd;
    }
    /* 写模式（含 O_CREAT）且父目录链缺失 → 注定 ENOENT：透传真实 open 不 ask。
     * 与 Windows sandboxCheckWriteParentMissing 同语义——dbghelp 符号缓存探测
     * （node.exe 内嵌 CodeView 路径 c:\ws\out\Release\node.pdb 等）不再弹窗。
     * deny 规则仍优先（gate_meta 只查 deny）；ask/allow 区路径的注定失败
     * 写直接交给内核返回 ENOENT。父链缺失时无需 va_list 取 mode：内核必然
     * ENOENT，直接返回与宿主一致的错误码。 */
    if ((acc & ACC_WRITE) && dbox_path_has_content(path) && write_parent_missing(path)) {
        if (!gate_meta(path, nofollow, ACC_WRITE, "open", NULL)) return -1;
        errno = ENOENT;
        return -1;
    }
    /* 目录枚举（acc==0，O_DIRECTORY 无写位）：deny-only 判定，对齐 opendir */
    if (acc == 0) {
        if (!gate_meta(path, nofollow, ACC_READ, "open", &real)) return -1;
        int fd = real_open(xpath(path, real), flags);
        int e = errno;
        if (fd >= 0) fd_record(fd, real ? real : path, NULL, ACC_READ);
        dbox_free(real);
        errno = e;
        return fd;
    }
    if (!gate1(path, nofollow, acc, "open", &real)) return -1;
    const char *p = xpath(path, real);
    int fd;
    if (flags & (O_CREAT | DBOX_O_TMPFILE_BIT)) {
        va_list ap; va_start(ap, flags);
        mode_t mode = (mode_t)va_arg(ap, int);
        va_end(ap);
        fd = real_open(p, flags, mode);
    } else {
        fd = real_open(p, flags);
    }
    int e = errno;
    if (fd >= 0) {
        fd_record(fd, real ? real : p, NULL, acc);
        /* 本次沙箱实例新建的文件：删除时直接清除，不进回收站（临时文件语义） */
        if (flags & O_CREAT) dbox_shm_newfile_add(real ? real : p);
    }

    dbox_free(real);
    errno = e;
    return fd;
}

#ifndef DBOX_LFS64_ARE_MACROS
int open64(const char *path, int flags, ...)
{
    char *real = NULL;
    int acc = dbox_acc_from_open_flags(flags);
    int nofollow = (flags & O_NOFOLLOW) ? 1 : 0;
    if (acc == ACC_READ && dbox_path_has_content(path) && path_not_exist(path)) {
        int fd = real_open64(path, flags);
        int e = errno;
        if (fd >= 0) fd_record(fd, path, NULL, acc);
        errno = e;
        return fd;
    }
    /* 写模式父链缺失 → 注定 ENOENT：透传不 ask（同 open 语义） */
    if ((acc & ACC_WRITE) && dbox_path_has_content(path) && write_parent_missing(path)) {
        if (!gate_meta(path, nofollow, ACC_WRITE, "open64", NULL)) return -1;
        errno = ENOENT;
        return -1;
    }
    /* 目录枚举（acc==0，O_DIRECTORY 无写位）：deny-only 判定，对齐 opendir */
    if (acc == 0) {
        if (!gate_meta(path, nofollow, ACC_READ, "open64", &real)) return -1;
        int fd = real_open64(xpath(path, real), flags);
        int e = errno;
        if (fd >= 0) fd_record(fd, real ? real : path, NULL, ACC_READ);
        dbox_free(real);
        errno = e;
        return fd;
    }
    if (!gate1(path, nofollow, acc, "open64", &real)) return -1;
    const char *p = xpath(path, real);
    int fd;
    if (flags & (O_CREAT | DBOX_O_TMPFILE_BIT)) {
        va_list ap; va_start(ap, flags);
        mode_t mode = (mode_t)va_arg(ap, int);
        va_end(ap);
        fd = real_open64(p, flags, mode);
    } else {
        fd = real_open64(p, flags);
    }
    int e = errno;
    if (fd >= 0) {
        fd_record(fd, real ? real : p, NULL, acc);
        if (flags & O_CREAT) dbox_shm_newfile_add(real ? real : p);
    }

    dbox_free(real);
    errno = e;
    return fd;
}
#endif

int openat(int dirfd, const char *path, int flags, ...)
{
    char *abs = NULL, *real = NULL;
    int acc = dbox_acc_from_open_flags(flags);
    int nofollow = (flags & O_NOFOLLOW) ? 1 : 0;
    int fd = -1;
    ensure_ready();
    if (!g_ready) {
        if (flags & (O_CREAT | DBOX_O_TMPFILE_BIT)) {
            va_list ap; va_start(ap, flags);
            mode_t mode = (mode_t)va_arg(ap, int);
            va_end(ap);
            return real_openat(dirfd, path, flags, mode);
        }
        return real_openat(dirfd, path, flags);
    }
    abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    /* 读模式且目标不存在 → 透传（真实 openat 返回 ENOENT），不判定不 ask */
    if (acc == ACC_READ && path_not_exist(abs)) {
        fd = real_openat(dirfd, path, flags);
        int e = errno;
        if (fd >= 0) fd_record(fd, abs, NULL, acc);
        dbox_free(abs);
        errno = e;
        return fd;
    }
    /* 写模式父链缺失 → 注定 ENOENT：透传不 ask（deny 仍拦，同 open 语义） */
    if ((acc & ACC_WRITE) && write_parent_missing(abs)) {
        if (!gate_meta(abs, nofollow, ACC_WRITE, "openat", NULL)) { dbox_free(abs); return -1; }
        dbox_free(abs);
        errno = ENOENT;
        return -1;
    }
    /* 目录枚举（acc==0，O_DIRECTORY 无写位）：deny-only 判定，对齐 opendir */
    if (acc == 0) {
        if (!gate_meta(abs, nofollow, ACC_READ, "openat", &real)) { dbox_free(abs); return -1; }
        /* 仅映射区改用解析后的映射路径（绝对路径，dirfd 自然被内核忽略）；
         * 其余保留原始 (dirfd, path)——绝对化后的 abs 会丢失 dirfd 身份
         * （目录被 rename/unlink 后即失效），并把 openat(fd, "") 变成打开
         * 目录自身而不是 ENOENT。 */
        fd = real_openat(dirfd, (tmp_path_mapped(abs) && real && real[0]) ? real : path, flags);
        int e = errno;
        if (fd >= 0) fd_record(fd, real ? real : abs, NULL, ACC_READ);
        dbox_free(abs);
        dbox_free(real);
        errno = e;
        return fd;
    }
    if (!gate1(abs, nofollow, acc, "openat", &real)) { dbox_free(abs); return -1; }
    const char *p = (tmp_path_mapped(abs) && real && real[0]) ? real : path;
    if (flags & (O_CREAT | DBOX_O_TMPFILE_BIT)) {
        va_list ap; va_start(ap, flags);
        mode_t mode = (mode_t)va_arg(ap, int);
        va_end(ap);
        fd = real_openat(dirfd, p, flags, mode);
    } else {
        fd = real_openat(dirfd, p, flags);
    }
    int e = errno;
    if (fd >= 0) {
        fd_record(fd, real ? real : abs, NULL, acc);
        if (flags & O_CREAT) dbox_shm_newfile_add(real ? real : abs);
    }
    dbox_free(abs);

    dbox_free(real);
    errno = e;
    return fd;
}

#ifndef DBOX_LFS64_ARE_MACROS
int openat64(int dirfd, const char *path, int flags, ...)
{
    char *abs = NULL, *real = NULL;
    int acc = dbox_acc_from_open_flags(flags);
    int nofollow = (flags & O_NOFOLLOW) ? 1 : 0;
    int fd = -1;
    ensure_ready();
    if (!g_ready) {
        if (flags & (O_CREAT | DBOX_O_TMPFILE_BIT)) {
            va_list ap; va_start(ap, flags);
            mode_t mode = (mode_t)va_arg(ap, int);
            va_end(ap);
            return real_openat64(dirfd, path, flags, mode);
        }
        return real_openat64(dirfd, path, flags);
    }
    abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    if (acc == ACC_READ && path_not_exist(abs)) {
        fd = real_openat64(dirfd, path, flags);
        int e = errno;
        if (fd >= 0) fd_record(fd, abs, NULL, acc);
        dbox_free(abs);
        errno = e;
        return fd;
    }
    /* 写模式父链缺失 → 注定 ENOENT：透传不 ask（同 openat 语义） */
    if ((acc & ACC_WRITE) && write_parent_missing(abs)) {
        if (!gate_meta(abs, nofollow, ACC_WRITE, "openat64", NULL)) { dbox_free(abs); return -1; }
        dbox_free(abs);
        errno = ENOENT;
        return -1;
    }
    /* 目录枚举（acc==0，O_DIRECTORY 无写位）：deny-only 判定，对齐 opendir */
    if (acc == 0) {
        if (!gate_meta(abs, nofollow, ACC_READ, "openat64", &real)) { dbox_free(abs); return -1; }
        fd = real_openat64(dirfd, (tmp_path_mapped(abs) && real && real[0]) ? real : path, flags);
        int e = errno;
        if (fd >= 0) fd_record(fd, real ? real : abs, NULL, ACC_READ);
        dbox_free(abs);
        dbox_free(real);
        errno = e;
        return fd;
    }
    if (!gate1(abs, nofollow, acc, "openat64", &real)) { dbox_free(abs); return -1; }
    const char *p = (tmp_path_mapped(abs) && real && real[0]) ? real : path;
    if (flags & (O_CREAT | DBOX_O_TMPFILE_BIT)) {
        va_list ap; va_start(ap, flags);
        mode_t mode = (mode_t)va_arg(ap, int);
        va_end(ap);
        fd = real_openat64(dirfd, p, flags, mode);
    } else {
        fd = real_openat64(dirfd, p, flags);
    }
    int e = errno;
    if (fd >= 0) {
        fd_record(fd, real ? real : abs, NULL, acc);
        if (flags & O_CREAT) dbox_shm_newfile_add(real ? real : abs);
    }
    dbox_free(abs);

    dbox_free(real);
    errno = e;
    return fd;
}
#endif

int creat(const char *path, mode_t mode)
{
    char *real = NULL;
    if (!gate1(path, 0, ACC_WRITE | ACC_READ, "creat", &real)) return -1;
    int fd = real_creat(xpath(path, real), mode);
    int e = errno;
    if (fd >= 0) {
        fd_record(fd, real ? real : path, NULL, ACC_WRITE | ACC_READ);
        dbox_shm_newfile_add(real ? real : path);
    }

    dbox_free(real);
    errno = e;
    return fd;
}

#ifndef DBOX_LFS64_ARE_MACROS
int creat64(const char *path, mode_t mode)
{
    return creat(path, mode);
}
#endif

static FILE *fopen_common(FILE *(*fn)(const char *, const char *),
                          const char *path, const char *mstr, const char *what)
{
    int w = strchr(mstr, 'w') || strchr(mstr, 'a') || strchr(mstr, '+');
    /* 读模式且目标不存在 → 透传（真实 fopen 返回 ENOENT），对齐 open 系列的
     * path_not_exist 语义：读不存在路径是 no-op 探测（bash 按 LOCALEDIR 读
     * locale.alias、node 探测模块路径等），不判定不 ask。有写位（w/a/+）走
     * 正常判定——写入语义。 */
    if (!w && dbox_path_has_content(path) && path_not_exist(path)) {
        return fn(path, mstr);
    }
    char *real = NULL;
    if (!gate1(path, 0, w ? ACC_WRITE | ACC_READ : ACC_READ, what, &real))
        return NULL;
    FILE *f = fn(xpath(path, real), mstr);
    int e = errno;
    if (f) {
        int fd = fileno(f);
        if (fd >= 0) fd_record(fd, real ? real : path, NULL,
                               w ? ACC_WRITE | ACC_READ : ACC_READ);
    }

    dbox_free(real);
    errno = e;
    return f;
}

FILE *fopen(const char *path, const char *mode)
{
    return fopen_common(real_fopen, path, mode, "fopen");
}
#ifndef DBOX_LFS64_ARE_MACROS
FILE *fopen64(const char *path, const char *mode)
{
    return fopen_common(real_fopen64, path, mode, "fopen64");
}
#endif

static FILE *freopen_common(FILE *(*fn)(const char *, const char *, FILE *),
                            const char *path, const char *mstr, FILE *f,
                            const char *what)
{
    int fd_old = f ? fileno(f) : -1;
    int w = strchr(mstr, 'w') || strchr(mstr, 'a') || strchr(mstr, '+');
    /* 读模式且目标不存在 → 透传（真实 freopen 返回 ENOENT），对齐 fopen 的
     * path_not_exist 语义：重开不存在的路径是 no-op 探测，不判定不 ask。 */
    if (!w && dbox_path_has_content(path) && path_not_exist(path)) {
        return fn(path, mstr, f);
    }
    char *real = NULL;
    if (!gate1(path, 0, w ? ACC_WRITE | ACC_READ : ACC_READ, what, &real))
        return NULL;
    FILE *nf = fn(xpath(path, real), mstr, f);
    int e = errno;
    if (nf) {
        int fd = fileno(nf);
        if (fd >= 0) {
            if (fd_old >= 0 && fd != fd_old) fd_clear(fd_old);
            fd_record(fd, real ? real : path, NULL,
                      w ? ACC_WRITE | ACC_READ : ACC_READ);
        }
    }

    dbox_free(real);
    errno = e;
    return nf;
}

FILE *freopen(const char *path, const char *mode, FILE *f)
{
    return freopen_common(real_freopen, path, mode, f, "freopen");
}
#ifndef DBOX_LFS64_ARE_MACROS
FILE *freopen64(const char *path, const char *mode, FILE *f)
{
    return freopen_common(real_freopen64, path, mode, f, "freopen64");
}
#endif

static FILE *tmpfile_common(FILE *(*fn)(void), const char *what)
{
    ensure_ready();
    if (g_ready) {
        /* glibc tmpfile() always creates the file in /tmp (it ignores
         * TMPDIR), so the gate must match the real location */
        char *real = NULL;
        if (!gate1("/tmp", 0, ACC_WRITE, what, &real)) return NULL;
        dbox_free(real);
    }
    return fn();
}

FILE *tmpfile(void) { return tmpfile_common(real_tmpfile, "tmpfile"); }
#ifndef DBOX_LFS64_ARE_MACROS
FILE *tmpfile64(void) { return tmpfile_common(real_tmpfile64, "tmpfile64"); }
#endif

/* ------------------------------------------------------------------ */
/* stat / attribute reads                                              */
/* ------------------------------------------------------------------ */

int stat(const char *path, struct stat *st)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "stat", &real)) return -1;
    int r = real_stat(xpath(path, real), st);

    dbox_free(real);
    return r;
}

#ifndef DBOX_LFS64_ARE_MACROS
int stat64(const char *path, struct stat64 *st)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "stat64", &real)) return -1;
    int r = real_stat64(xpath(path, real), st);

    dbox_free(real);
    return r;
}
#endif

int lstat(const char *path, struct stat *st)
{
    char *real = NULL;
    if (!gate_meta(path, 1, ACC_READ, "lstat", &real)) return -1;
    int r = real_lstat(xpath(path, real), st);

    dbox_free(real);
    return r;
}

#ifndef DBOX_LFS64_ARE_MACROS
int lstat64(const char *path, struct stat64 *st)
{
    char *real = NULL;
    if (!gate_meta(path, 1, ACC_READ, "lstat64", &real)) return -1;
    int r = real_lstat64(xpath(path, real), st);

    dbox_free(real);
    return r;
}
#endif

int fstatat(int dirfd, const char *path, struct stat *st, int flags)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_fstatat(dirfd, path, st, flags);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    int nofollow = (flags & AT_SYMLINK_NOFOLLOW) ? 1 : 0;
    if (!gate_meta(abs, nofollow, ACC_READ, "fstatat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_fstatat, dirfd, path, abs, real, st, flags);
    dbox_free(abs); dbox_free(real);
    return r;
}

#ifndef DBOX_LFS64_ARE_MACROS
int fstatat64(int dirfd, const char *path, struct stat64 *st, int flags)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_fstatat64(dirfd, path, st, flags);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    int nofollow = (flags & AT_SYMLINK_NOFOLLOW) ? 1 : 0;
    if (!gate_meta(abs, nofollow, ACC_READ, "fstatat64", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_fstatat64, dirfd, path, abs, real, st, flags);
    dbox_free(abs); dbox_free(real);
    return r;
}
#endif

int statx(int dirfd, const char *path, int flags, unsigned int mask,
          struct statx *stx)
{
    if (!g_ready || !dbox_path_has_content(path) || (flags & AT_EMPTY_PATH))
        return real_statx(dirfd, path, flags, mask, stx);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    int nofollow = (flags & AT_SYMLINK_NOFOLLOW) ? 1 : 0;
    if (!gate_meta(abs, nofollow, ACC_READ, "statx", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_statx, dirfd, path, abs, real, flags, mask, stx);
    dbox_free(abs); dbox_free(real);
    return r;
}

int access(const char *path, int mode)
{
    char *real = NULL;
    if (!gate_meta(path, 0, mode_to_acc(mode), "access", &real)) return -1;
    int r = real_access(xpath(path, real), mode);

    dbox_free(real);
    return r;
}

int faccessat(int dirfd, const char *path, int mode, int flags)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_faccessat(dirfd, path, mode, flags);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    if (!gate_meta(abs, 0, mode_to_acc(mode), "faccessat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_faccessat, dirfd, path, abs, real, mode, flags);
    dbox_free(abs); dbox_free(real);
    return r;
}

#ifdef DBOX_EXTRA_HOOKS
int faccessat2(int dirfd, const char *path, int mode, int flags)
{
    if (!real_faccessat2) {
        /* BUG-021：构造函数期不解析（见 resolve_all 注释）。此处 CRT 已
         * 就绪，dlsym 失败路径的 ld.so 异常 malloc 安全。解析结果进程内
         * 常量，并发重复解析幂等。 */
        real_faccessat2 = (__typeof__(real_faccessat2))dlsym(RTLD_NEXT, "faccessat2");
        if (!real_faccessat2) return faccessat(dirfd, path, mode, flags);
    }
    if (!g_ready || !dbox_path_has_content(path))
        return real_faccessat2(dirfd, path, mode, flags);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    int nofollow = (flags & AT_SYMLINK_NOFOLLOW) ? 1 : 0;
    if (!gate_meta(abs, nofollow, mode_to_acc(mode), "faccessat2", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_faccessat2, dirfd, path, abs, real, mode, flags);
    dbox_free(abs); dbox_free(real);
    return r;
}
#endif

ssize_t readlink(const char *path, char *buf, size_t sz)
{
    char *real = NULL;
    if (!gate_meta(path, 1, ACC_READ, "readlink", &real)) return -1;
    ssize_t r = real_readlink(xpath(path, real), buf, sz);

    dbox_free(real);
    return r;
}

ssize_t readlinkat(int dirfd, const char *path, char *buf, size_t sz)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_readlinkat(dirfd, path, buf, sz);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    if (!gate_meta(abs, 1, ACC_READ, "readlinkat", &real)) { dbox_free(abs); return -1; }
    ssize_t r = XPAT_EXEC(real_readlinkat, dirfd, path, abs, real, buf, sz);
    dbox_free(abs); dbox_free(real);
    return r;
}

char *realpath(const char *path, char *resolved)
{
    if (!g_ready || !dbox_path_has_content(path)) return real_realpath(path, resolved);
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "realpath", &real)) return NULL;
    char *r = real_realpath(xpath(path, real), resolved);

    dbox_free(real);
    return r;
}

int statfs(const char *path, struct statfs *buf)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "statfs", &real)) return -1;
    int r = real_statfs(xpath(path, real), buf);

    dbox_free(real);
    return r;
}

#ifndef DBOX_LFS64_ARE_MACROS
int statfs64(const char *path, struct statfs64 *buf)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "statfs64", &real)) return -1;
    int r = real_statfs64(xpath(path, real), buf);

    dbox_free(real);
    return r;
}
#endif

int statvfs(const char *path, struct statvfs *buf)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "statvfs", &real)) return -1;
    int r = real_statvfs(xpath(path, real), buf);

    dbox_free(real);
    return r;
}

#ifndef DBOX_LFS64_ARE_MACROS
int statvfs64(const char *path, struct statvfs64 *buf)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "statvfs64", &real)) return -1;
    int r = real_statvfs64(xpath(path, real), buf);

    dbox_free(real);
    return r;
}
#endif

/* ------------------------------------------------------------------ */
/* directory listing                                                   */
/* ------------------------------------------------------------------ */

DIR *opendir(const char *path)
{
    char *real = NULL;
    /* 目录枚举只返回名字（元数据读）：deny-only，不参与 allow/ask（对齐
     * Windows FindFirstFile 的目录探测豁免）。不存在目录由真实 opendir
     * 返回 ENOENT，与宿主一致。 */
    if (!gate_meta(path, 0, ACC_READ, "opendir", &real)) return NULL;
    DIR *d = real_opendir(xpath(path, real));
    int e = errno;
    if (d) {
        int fd = dirfd(d);
        if (fd >= 0) fd_record(fd, real ? real : path, NULL, ACC_READ);
    }

    errno = e;
    dbox_free(real);
    return d;
}

static int scandir_common(int (*fn)(const char *, struct dirent ***, int (*)(const struct dirent *), int (*)(const struct dirent **, const struct dirent **)),
                          const char *path, struct dirent ***out,
                          int (*sel)(const struct dirent *),
                          int (*cmp)(const struct dirent **, const struct dirent **))
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "scandir", &real)) return -1;
    int r = fn(xpath(path, real), out, sel, cmp);

    dbox_free(real);
    return r;
}

int scandir(const char *path, struct dirent ***out,
            int (*sel)(const struct dirent *),
            int (*cmp)(const struct dirent **, const struct dirent **))
{
    return scandir_common(real_scandir, path, out, sel, cmp);
}

#ifndef DBOX_LFS64_ARE_MACROS
int scandir64(const char *path, struct dirent64 ***out,
              int (*sel)(const struct dirent64 *),
              int (*cmp)(const struct dirent64 **, const struct dirent64 **))
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "scandir64", &real)) return -1;
    int r = real_scandir64(xpath(path, real), out, sel, cmp);

    dbox_free(real);
    return r;
}
#endif

#ifdef DBOX_EXTRA_HOOKS
int scandirat(int dirfd, const char *path, struct dirent ***out,
              int (*sel)(const struct dirent *),
              int (*cmp)(const struct dirent **, const struct dirent **))
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_scandirat(dirfd, path, out, sel, cmp);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    if (!gate_meta(abs, 0, ACC_READ, "scandirat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_scandirat, dirfd, path, abs, real, out, sel, cmp);
    dbox_free(abs); dbox_free(real);
    return r;
}
#endif

int ftw(const char *path, int (*fn)(const char *, const struct stat *, int), int nfd)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "ftw", &real)) return -1;
    int r = real_ftw(xpath(path, real), fn, nfd);

    dbox_free(real);
    return r;
}

#ifndef DBOX_LFS64_ARE_MACROS
int ftw64(const char *path, int (*fn)(const char *, const struct stat64 *, int), int nfd)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "ftw64", &real)) return -1;
    int r = real_ftw64(xpath(path, real), fn, nfd);

    dbox_free(real);
    return r;
}
#endif

int nftw(const char *path, int (*fn)(const char *, const struct stat *, int, struct FTW *), int nfd, int flags)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "nftw", &real)) return -1;
    int r = real_nftw(xpath(path, real), fn, nfd, flags);

    dbox_free(real);
    return r;
}

#ifndef DBOX_LFS64_ARE_MACROS
int nftw64(const char *path, int (*fn)(const char *, const struct stat64 *, int, struct FTW *), int nfd, int flags)
{
    char *real = NULL;
    if (!gate_meta(path, 0, ACC_READ, "nftw64", &real)) return -1;
    int r = real_nftw64(xpath(path, real), fn, nfd, flags);

    dbox_free(real);
    return r;
}
#endif

/* ------------------------------------------------------------------ */
/* mutations                                                           */
/* ------------------------------------------------------------------ */

/* flock 阻塞等待可能被信号打断（EINTR）：shell 进程信号频繁，必须重试，
 * 否则会在未持锁状态下读-改-写 summary.json，与其他并发写者互相覆盖 */
static void trash_flock(int fd, int operation)
{
    while (flock(fd, operation) != 0 && errno == EINTR) {
    }
}

/* 生成随机 UUID v4（/dev/urandom → RFC 4122 小写连字符格式，与宿主侧
 * TrashEntry 校验一致）；urandom 不可用时退化为时间+pid 拼接（保留唯一性）。 */
static void trash_uuid(char out[37])
{
    unsigned char b[16];
    int ok = 0;
    /* open 被本文件拦截：直调会进策略层，用 real 直通（/dev/urandom 读取） */
    int fd = real_open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
        ok = read(fd, b, sizeof b) == (ssize_t)sizeof b;
        close(fd);
    }
    if (!ok) {
        struct timespec ts;
        clock_gettime(CLOCK_REALTIME, &ts);
        unsigned long long n =
            (unsigned long long)ts.tv_nsec ^ ((unsigned long long)getpid() << 47);
        memcpy(b, &n, sizeof n);
        memcpy(b + 8, &ts.tv_sec, 8);
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    snprintf(out, 37,
             "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
             b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
             b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
}

/* 当前 UTC 时间的 ISO 8601 毫秒精度时间戳（与宿主侧 deleted_at 一致）。 */
static void trash_iso_utc(char *out, size_t outsz)
{
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    struct tm tm;
    gmtime_r(&ts.tv_sec, &tm);
    /* 固定格式 "YYYY-MM-DDTHH:MM:SS.mmmZ"（24 字符）。先用 128 字节局部缓冲
     * 格式化——固定字面 25 字节 + 6 个整数域（int 最宽 11 字节、long 最宽 20
     * 字节）上界 111 < 128，绝无溢出；再按 outsz 受控复制到调用方缓冲。 */
    char buf[128];
    int len = sprintf(buf, "%04d-%02d-%02dT%02d:%02d:%02d.%03ldZ",
                      tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday,
                      tm.tm_hour, tm.tm_min, tm.tm_sec, (long)(ts.tv_nsec / 1000000));
    if (len < 0) len = 0;
    if (outsz == 0) return;
    if ((size_t)len >= outsz) len = (int)outsz - 1;
    memcpy(out, buf, (size_t)len);
    out[len] = '\0';
}

/* JSON 字符串转义（仅 \" \\ 与控制字符；非 ASCII 按 UTF-8 原样输出，合法 JSON）。 */
static void trash_json_escape(const char *s, char *out, size_t outsz)
{
    size_t n = 0;
    if (outsz == 0) return;
    out[n++] = '"';
    for (const unsigned char *p = (const unsigned char *)s; *p && n + 8 < outsz; p++) {
        unsigned char ch = *p;
        if (ch == '"' || ch == '\\') { out[n++] = '\\'; out[n++] = (char)ch; }
        else if (ch == '\b') { out[n++] = '\\'; out[n++] = 'b'; }
        else if (ch == '\f') { out[n++] = '\\'; out[n++] = 'f'; }
        else if (ch == '\n') { out[n++] = '\\'; out[n++] = 'n'; }
        else if (ch == '\r') { out[n++] = '\\'; out[n++] = 'r'; }
        else if (ch == '\t') { out[n++] = '\\'; out[n++] = 't'; }
        else if (ch < 0x20) { snprintf(out + n, 8, "\\u%04x", ch); n += 6; }
        else out[n++] = (char)ch;
    }
    out[n++] = '"';
    out[n] = 0;
}

/* 追加一条删除记录到 <trash>/summary.json（顶层 JSON 数组，字段顺序与宿主
 * TrashEntry 一致）。flock 独占锁下读-改-写：新条目定位数组尾部 ']' 追加，
 * 避免整表解析；损坏文件留存为 summary.json.corrupt-<秒> 后重建。
 * 成功返回 0。 */
static int trash_append_summary(const char *trash_dir, const char *uuid,
                                const char *original_path,
                                long long size, const char *deleted_at)
{
    char path[DBOX_PATH_MAX];
    /* 路径超长（回收站目录接近 PATH_MAX）时截断会指向错误文件：fail-closed
     * 直接失败（调用方记日志并回退），绝不静默写错位置。 */
    if (snprintf(path, sizeof path, "%s/summary.json", trash_dir) >= (int)sizeof path) return -1;

    /* open 被本文件拦截（回收站目录对沙箱进程写保护 DENY，经策略层必然被拒）：
     * summary 是 loader 自身簿记，用 real 直通 */
    int fd = real_open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    if (fd < 0) return -1;
    trash_flock(fd, LOCK_EX);

    int result = -1;
    char *content = NULL;
    char *out = NULL;
    do {
        struct stat st;
        if (fstat(fd, &st) != 0 || st.st_size > 256 * 1024 * 1024) break;
        size_t len = (size_t)st.st_size;
        content = (char *)dbox_malloc(len + 1);
        if (!content) break;
        if (len > 0) {
            if (lseek(fd, 0, SEEK_SET) != 0 ||
                read(fd, content, len) != (ssize_t)len) break;
        }
        content[len] = 0;

        /* 结构校验：首个 '[' 与最后一个 ']'；缺失或顺序颠倒视为损坏（留存重建） */
        const char *o = strchr(content, '[');
        const char *c = len ? strrchr(content, ']') : NULL;
        int corrupt = (!o || !c || o > c);
        if (corrupt && len > 0) {
            char backup[DBOX_PATH_MAX];
            if (snprintf(backup, sizeof backup, "%s/summary.json.corrupt-%ld",
                         trash_dir, (long)time(NULL)) >= (int)sizeof backup) break;
            trash_flock(fd, LOCK_UN);
            close(fd);
            if (real_rename(path, backup) != 0) break;
            dbox_logf("trash: summary.json 损坏，旧内容留存 %s", backup);
            fd = real_open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
            if (fd < 0) break;
            trash_flock(fd, LOCK_EX);
            len = 0;
            content[0] = 0;
            o = NULL;
            c = NULL;
        }

        /* 条目 JSON：动态缓冲——POSIX 文件名可合法包含控制字符（转义后最多
         * 膨胀 6 倍），固定栈缓冲会截断 original_path 导致找回路径错误 */
        size_t escCap = strlen(original_path) * 6 + 16;
        char *esc = (char *)dbox_malloc(escCap);
        char *entry = (char *)dbox_malloc(escCap + 160);
        if (!esc || !entry) { dbox_free(esc); dbox_free(entry); break; }
        trash_json_escape(original_path, esc, escCap);
        snprintf(entry, escCap + 160,
                 "{\"uuid\":\"%s\",\"original_path\":%s,\"size\":%lld,\"deleted_at\":\"%s\"}",
                 uuid, esc, size, deleted_at);
        dbox_free(esc);
        esc = NULL;

        /* 空文件/损坏重建 → 单条目数组；否则定位数组边界追加 */
        size_t outcap = len + strlen(entry) + 64;
        out = (char *)dbox_malloc(outcap);
        if (!out) { dbox_free(entry); break; }
        if (!o || !c) {
            snprintf(out, outcap, "[\n  %s\n]", entry);
        } else {
            int empty_array = 1;
            for (const char *p = o + 1; p < c; p++) {
                if (*p != ' ' && *p != '\t' && *p != '\r' && *p != '\n') {
                    empty_array = 0;
                    break;
                }
            }
            if (empty_array) {
                snprintf(out, outcap, "%.*s\n  %s\n]%s",
                         (int)(o - content) + 1, content, entry, c + 1);
            } else {
                size_t headlen = (size_t)(c - content);
                while (headlen > 0 && (content[headlen - 1] == ' ' ||
                                       content[headlen - 1] == '\n' ||
                                       content[headlen - 1] == '\r' ||
                                       content[headlen - 1] == '\t'))
                    headlen--;
                snprintf(out, outcap, "%.*s,\n  %s\n]%s",
                         (int)headlen, content, entry, c + 1);
            }
        }
        dbox_free(entry);
        entry = NULL;

        size_t outlen = strlen(out);
        /* 先写后截断：写失败（如被信号打断）时旧内容完整保留，避免清空索引 */
        if (lseek(fd, 0, SEEK_SET) != 0 ||
            write(fd, out, outlen) != (ssize_t)outlen ||
            ftruncate(fd, (off_t)outlen) != 0) break;
        result = 0;
    } while (0);

    trash_flock(fd, LOCK_UN);
    close(fd);
    dbox_free(content);
    dbox_free(out);
    return result;
}

/* --del-to-trash：把删除目标移入 OpenDesk 统一回收站（Windows 回收站等价物）。
 * 目标名 <uuid>.back（随机 UUID，无冲突），并追加 summary.json 记录（原始路径/
 * 大小/删除时间，供宿主 GUI 搜索与找回）。回收站目录由 launcher 创建，此处防御
 * 性重建。
 *
 * 返回值约定（调用方据此决定是否回退真实删除）：
 *   0  已移入回收站；
 *  -1  常规失败（回收站不可用/权限等）——调用方按旧语义回退真实删除；
 *  -2  跨文件系统（EXDEV）：回收站目录与被删文件在不同设备，rename 无法原子
 *      移动。此时**绝不可静默回退真删**（用户以为文件进了回收站可恢复，实则
 *      永久丢失且仅一行日志）——保留原文件并置 errno=EXDEV，由调用方把错误
 *      透出给用户（对齐 Windows MoveFileExW / Linux move_to_trash 的 fail-closed）；
 *  -3  无恢复价值（空目录 / 0 字节普通文件）——不入回收站，调用方直接真实删除。
 *      找回空壳没有意义：rm -rf 的收尾 rmdir 与构建工具零时文件是回收站条目的
 *      主要噪音源（目录经 rmdir/AT_REMOVEDIR 到达此处时内核语义保证必为空）。 */
static int trash_move(const char *path, const char *what)
{
    if (!g_trash_dir[0] || !path || !path[0]) return -1;
    /* 命中排除清单（--trash-exclude / 内建临时目录）：与空目录/0B 文件同为
     * "无保留价值"语义，直接真删（-3 由调用方回退真实删除） */
    if (g_trash_exclude[0] && dbox_trash_excluded(path, g_trash_exclude, ':')) {
        dbox_logf("trash %s excluded (matches --trash-exclude), unlinking: %s", what, path);
        return -3;
    }
    /* 大小必须在 rename 前取（目录记 0；lstat 被本文件拦截，用 raw syscall） */
    long long size_bytes = 0;
    {
        struct stat st;
        if (syscall(SYS_newfstatat, AT_FDCWD_C, path, &st, AT_SYMLINK_NOFOLLOW) == 0) {
            /* 空目录/0B 文件无恢复价值：不入站直接真删（-3），判定逻辑与
             * Windows/macOS 原生层一致（dbox_trash_worth_keeping，有单测） */
            if (!dbox_trash_worth_keeping(st.st_mode, (long long)st.st_size)) return -3;
            if (!S_ISDIR(st.st_mode)) size_bytes = (long long)st.st_size;
        }
        /* stat 失败时保守入站：绝不因取不到大小而真删可能有内容的文件 */
    }
    /* 回收站目录由 launcher 创建，此处防御性重建（放在无价值分流之后：
     * 空目录/0B 文件直接真删，不必为它们建目录） */
    {
        char tb[DBOX_PATH_MAX];
        snprintf(tb, sizeof tb, "%s", g_trash_dir);
        for (char *p = tb + 1; *p; p++) {
            if (*p == '/') {
                *p = 0;
                if (syscall(SYS_mkdirat, AT_FDCWD, tb, 0755) != 0 && errno != EEXIST) { *p = '/'; return -1; }
                *p = '/';
            }
        }
        if (syscall(SYS_mkdirat, AT_FDCWD, tb, 0755) != 0 && errno != EEXIST) return -1;
    }
    char uuid[37];
    trash_uuid(uuid);
    char dest[DBOX_PATH_MAX];
    /* 回收站目录 + 36 字符 uuid 超过 PATH_MAX 时 rename 目标名会截断成另一个
     * 合法路径（数据风险）：fail-closed 保留原文件，由调用方按回收站不可用
     * 语义回退（unlink 时真删、rmdir 时原语义），绝不静默改名。 */
    if (snprintf(dest, sizeof dest, "%s/%s.back", g_trash_dir, uuid) >= (int)sizeof dest) {
        dbox_logf("trash %s failed (trash dir too long), keeping file: %s", what, path);
        return -1;
    }
    int r = real_rename(path, dest);
    if (r == 0) {
        /* 记录失败不回滚移动（文件已在回收站，仅缺索引），留下诊断日志 */
        char iso[40];
        trash_iso_utc(iso, sizeof iso);
        if (trash_append_summary(g_trash_dir, uuid, path, size_bytes, iso) != 0)
            dbox_logf("trash %s: summary.json 记录失败: %s", what, path);
        dbox_logf("trash %s: %s -> %s", what, path, dest);
        return 0;
    }
    /* 跨文件系统（EXDEV）：回收站目录须与被删文件同设备才能 rename 移动。
     * 静默回退真删会造成"回收站 illusion"（BUG-020，数据永久丢失）——
     * fail-closed：保留原文件，errno 透出 EXDEV，由调用方拒绝删除。 */
    if (errno == EXDEV) {
        dbox_logf("trash %s failed (Cross-device link), keeping file: %s", what, path);
        return -2;
    }
    dbox_logf("trash %s failed (%s), fallback unlink: %s", what, strerror(errno), path);
    return -1;
}

int unlink(const char *path)
{
    ensure_ready();
    /* 目标不存在 → no-op 透传（POSIX unlink 返回 ENOENT）：不判定不 ask、
     * 不进回收站。对齐 Windows sandboxCheckNotExistDelete（commit 735dec5a：
     * clang 等工具清理已 rename 走的 .o.tmp 残留时，回收站分流会把无害操作
     * 变成 ACCESS_DENIED 致命错误）与 macOS wrap_unlink（stat 失败即透传）。 */
    if (g_ready && dbox_path_has_content(path)) {
        struct stat st;
        if (syscall(SYS_newfstatat, AT_FDCWD_C, path, &st, AT_SYMLINK_NOFOLLOW) != 0 &&
            errno == ENOENT)
            return real_unlink(path);
    }
    char *real = NULL;
    if (!gate1(path, 1, ACC_WRITE, "unlink", &real)) return -1;
    const char *xp = xpath(path, real);
    /* 本次沙箱实例新建的文件：删除直接清除，不进回收站（临时文件语义）；
     * trash_move 返回 -3（空目录/0B 文件，无恢复价值）同样落到末尾真实删除 */
    if (g_trash_dir[0] && !dbox_shm_newfile_has(xp)) {
        int tr = trash_move(xp, "unlink");
        if (tr == 0) {
            dbox_free(real);
            return 0;
        }
        if (tr == -2) {
            /* 跨设备回收站不可用（fail-closed）：保留文件，errno 透出 EXDEV */
            errno = EXDEV;
            dbox_free(real);
            return -1;
        }
    }
    int r = real_unlink(xp);
    dbox_free(real);
    return r;
}

int unlinkat(int dirfd, const char *path, int flags)
{
    ensure_ready();
    if (!g_ready || !dbox_path_has_content(path))
        return real_unlinkat(dirfd, path, flags);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    /* 目标不存在 → no-op 透传（真实 unlinkat 返回 ENOENT），不判定不 ask */
    {
        struct stat st;
        if (syscall(SYS_newfstatat, AT_FDCWD_C, abs, &st, AT_SYMLINK_NOFOLLOW) != 0 &&
            errno == ENOENT) {
            dbox_free(abs);
            return real_unlinkat(dirfd, path, flags);
        }
    }
    char *real = NULL;
    if (!gate1(abs, 1, ACC_WRITE, "unlinkat", &real)) { dbox_free(abs); return -1; }
    const char *target = real && real[0] ? real : abs;
    int r;
    /* trash_move 返回 -3（空目录/0B 文件，无恢复价值）落到末尾真实删除；
     * AT_REMOVEDIR 的空目录与 rmdir 同语义，一并跳过回收站 */
    if (g_trash_dir[0] && !dbox_shm_newfile_has(target)) {
        int tr = trash_move(target, "unlinkat");
        if (tr == 0) {
            r = 0;
        } else if (tr == -2) {
            /* 跨设备回收站不可用（fail-closed）：保留文件 */
            dbox_free(abs); dbox_free(real);
            errno = EXDEV;
            return -1;
        } else {
            r = XPAT_EXEC(real_unlinkat, dirfd, path, abs, real, flags);
        }
    } else {
        r = XPAT_EXEC(real_unlinkat, dirfd, path, abs, real, flags);
    }
    dbox_free(abs); dbox_free(real);
    return r;
}

int rmdir(const char *path)
{
    ensure_ready();
    /* 目录不存在 → no-op 透传（真实 rmdir 返回 ENOENT），不判定不 ask */
    if (g_ready && dbox_path_has_content(path)) {
        struct stat st;
        if (syscall(SYS_newfstatat, AT_FDCWD_C, path, &st, AT_SYMLINK_NOFOLLOW) != 0 &&
            errno == ENOENT)
            return real_rmdir(path);
    }
    char *real = NULL;
    if (!gate1(path, 1, ACC_WRITE, "rmdir", &real)) return -1;
    const char *xp = xpath(path, real);
    /* rmdir 语义只删空目录：trash_move 返回 -3（无恢复价值）落到末尾真实删除，
     * rm -rf 的收尾 rmdir 不再产生空壳回收站条目 */
    if (g_trash_dir[0] && !dbox_shm_newfile_has(xp)) {
        int tr = trash_move(xp, "rmdir");
        if (tr == 0) {
            dbox_free(real);
            return 0;
        }
        if (tr == -2) {
            /* 跨设备回收站不可用（fail-closed）：保留目录 */
            errno = EXDEV;
            dbox_free(real);
            return -1;
        }
    }
    int r = real_rmdir(xp);
    dbox_free(real);
    return r;
}

/* gate both ends of a rename */
static int gate_rename(const char *old, const char *newp,
                       char **oreal_out, char **nreal_out)
{
    char *oreal = NULL;
    char *nreal = NULL;
    /* rename 目标（newp）父链缺失 → 整个改名注定 ENOENT：透传不 ask
     * （deny 仍拦）。源（old）不存在同样是注定失败，但源与"删除不存在的文件"
     * 同语义，交给内核 ENOENT 权威返回。透传状态用 real=NULL 表达（与
     * gate1 的"未做路径翻译"一致），调用方交给内核拿 ENOENT。 */
    if (dbox_path_has_content(newp) && write_parent_missing(newp)) {
        if (!gate_meta(newp, 1, ACC_WRITE, "rename", NULL)) return 0;
        if (oreal_out) *oreal_out = NULL; else dbox_free(oreal);
        if (nreal_out) *nreal_out = NULL; else dbox_free(nreal);
        return 1;   /* 放行：内核对缺失父链的 rename 返回 ENOENT */
    }
    if (!gate1(old, 1, ACC_WRITE, "rename", &oreal)) return 0;
    if (!gate1(newp, 1, ACC_WRITE, "rename", &nreal)) {
        dbox_free(oreal);
        return 0;
    }
    if (oreal_out) *oreal_out = oreal; else dbox_free(oreal);
    if (nreal_out) *nreal_out = nreal; else dbox_free(nreal);
    return 1;
}

int rename(const char *old, const char *newp)
{
    ensure_ready();
    if (!g_ready) return real_rename(old, newp);
    char *oreal = NULL, *nreal = NULL;
    if (!gate_rename(old, newp, &oreal, &nreal)) return -1;
    int r = real_rename(xpath(old, oreal), xpath(newp, nreal));
    dbox_free(oreal); dbox_free(nreal);
    return r;
}

int renameat(int oldfd, const char *old, int newfd, const char *newp)
{
    ensure_ready();
    if (!g_ready) return real_renameat(oldfd, old, newfd, newp);
    char *ao = at_abs(oldfd, old);
    char *an = at_abs(newfd, newp);
    if (!ao || !an) { dbox_free(ao); dbox_free(an); errno = EBADF; return -1; }
    char *oreal = NULL, *nreal = NULL;
    if (!gate_rename(ao, an, &oreal, &nreal)) { dbox_free(ao); dbox_free(an); return -1; }
    /* 逐侧决定：映射区一侧用解析后的映射路径 + AT_FDCWD，另一侧保持原始
     * (dirfd, path)。双侧统一走 AT_FDCWD 会把未映射侧绝对化，丢失 dirfd
     * 身份（目录被 rename/unlink 后即失效）。 */
    int old_mapped = tmp_path_mapped(ao) && oreal && oreal[0];
    int new_mapped = tmp_path_mapped(an) && nreal && nreal[0];
    int r = real_renameat(old_mapped ? AT_FDCWD : oldfd, old_mapped ? oreal : old,
                          new_mapped ? AT_FDCWD : newfd, new_mapped ? nreal : newp);
    dbox_free(ao); dbox_free(an); dbox_free(oreal); dbox_free(nreal);
    return r;
}

int renameat2(int oldfd, const char *old, int newfd, const char *newp,
              unsigned int flags)
{
    if (!real_renameat2)
        return (int)syscall(SYS_renameat2, oldfd, old, newfd, newp, flags);
    if (!g_ready)
        return real_renameat2(oldfd, old, newfd, newp, flags);
    /* RENAME_EXCHANGE / RENAME_NOREPLACE still move data between the two
     * paths; gate them the same way */
    char *ao = at_abs(oldfd, old);
    char *an = at_abs(newfd, newp);
    if (!ao || !an) { dbox_free(ao); dbox_free(an); errno = EBADF; return -1; }
    char *oreal = NULL, *nreal = NULL;
    if (!gate_rename(ao, an, &oreal, &nreal)) { dbox_free(ao); dbox_free(an); return -1; }
    int old_mapped = tmp_path_mapped(ao) && oreal && oreal[0];
    int new_mapped = tmp_path_mapped(an) && nreal && nreal[0];
    int r = real_renameat2(old_mapped ? AT_FDCWD : oldfd, old_mapped ? oreal : old,
                           new_mapped ? AT_FDCWD : newfd, new_mapped ? nreal : newp, flags);
    dbox_free(ao); dbox_free(an); dbox_free(oreal); dbox_free(nreal);
    return r;
}

int mkdir(const char *path, mode_t mode)
{
    /* 目标已存在：本次调用只会得到 EEXIST，因此不必 ask；但 deny 规则仍然
     * 生效（与 Windows CreateDirectoryW 的 deny-only 判定一致，见
     * mkdir_target_exists）。 */
    if (dbox_path_has_content(path) && mkdir_target_exists(path)) {
        if (!gate_meta(path, 0, ACC_WRITE, "mkdir", NULL)) return -1;
        return real_mkdir(path, mode);   /* 内核给出 EEXIST */
    }
    char *real = NULL;
    /* 父目录链缺失的建目录（mkdir -p 的父级不存在时，单级 mkdir 注定 ENOENT）：
     * 透传不 ask；deny 仍拦。mkdir -p 的多级创建逐级走此处，探测父链是常态。 */
    if (dbox_path_has_content(path) && write_parent_missing(path)) {
        if (!gate_meta(path, 0, ACC_WRITE, "mkdir", NULL)) return -1;
        errno = ENOENT;
        return -1;
    }
    if (!gate1(path, 0, ACC_WRITE, "mkdir", &real)) return -1;
    const char *p = xpath(path, real);
    int r = real_mkdir(p, mode);
    int e = errno;
    if (r == 0) dbox_shm_newfile_add(p);   /* 新建目录：删除时不进回收站 */
    dbox_free(real);
    errno = e;
    return r;
}

int mkdirat(int dirfd, const char *path, mode_t mode)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_mkdirat(dirfd, path, mode);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    /* 目标已存在：只会得到 EEXIST，不必 ask；deny 规则仍生效（同 mkdir 语义） */
    if (mkdir_target_exists(abs)) {
        int ok = gate_meta(abs, 0, ACC_WRITE, "mkdirat", NULL);
        dbox_free(abs);
        if (!ok) return -1;
        return real_mkdirat(dirfd, path, mode);
    }
    /* 父链缺失的建目录注定 ENOENT：透传不 ask（同 mkdir 语义） */
    if (write_parent_missing(abs)) {
        if (!gate_meta(abs, 0, ACC_WRITE, "mkdirat", NULL)) { dbox_free(abs); return -1; }
        dbox_free(abs);
        errno = ENOENT;
        return -1;
    }
    char *real = NULL;
    if (!gate1(abs, 0, ACC_WRITE, "mkdirat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_mkdirat, dirfd, path, abs, real, mode);
    dbox_free(abs); dbox_free(real);
    return r;
}

int chmod(const char *path, mode_t mode)
{
    char *real = NULL;
    if (!gate1(path, 0, ACC_WRITE, "chmod", &real)) return -1;
    int r = real_chmod(xpath(path, real), mode);

    return r;
}

int fchmodat(int dirfd, const char *path, mode_t mode, int flags)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_fchmodat(dirfd, path, mode, flags);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    int nofollow = (flags & AT_SYMLINK_NOFOLLOW) ? 1 : 0;
    if (!gate1(abs, nofollow, ACC_WRITE, "fchmodat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_fchmodat, dirfd, path, abs, real, mode, flags);
    dbox_free(abs); dbox_free(real);
    return r;
}

/* BUG-025：纯 fd 属性入口（fchmod/fchown/futimens）此前无 hook，write-deny 的
 * 文件经"已打开的只读 fd"仍可被改权限位/属主/时间戳，与路径版 chmod/chown/
 * utimensat 的 write 判定不一致（策略一致性破坏）。三者统一按 fd 指向的路径做
 * ACC_WRITE 判定：取不到路径（fd 不可归属）时 fail-closed。 */
static int fd_attr_gate(int fd, const char *what)
{
    ensure_ready();
    if (!g_ready) return 1;
    char *rp = fd_path(fd);
    if (!rp) {
        /* fd 无法归属（理论上不可达：fd_path 会回退 /proc/self/fd）：保守拒绝，
         * 与 fexecve 的不可归属即拒一致 */
        dbox_logf("DENY %s(fd=%d) 无法归属路径", what, fd);
        errno = EACCES;
        return 0;
    }
    char *real = NULL;
    int ok = gate1(rp, 0, ACC_WRITE, what, &real);
    dbox_free(real);
    dbox_free(rp);
    return ok;
}

int fchmod(int fd, mode_t mode)
{
    if (!fd_attr_gate(fd, "fchmod")) return -1;
    return real_fchmod(fd, mode);
}

int fchown(int fd, uid_t u, gid_t g)
{
    if (!fd_attr_gate(fd, "fchown")) return -1;
    return real_fchown(fd, u, g);
}

int futimens(int fd, const struct timespec times[2])
{
    if (!fd_attr_gate(fd, "futimens")) return -1;
    return real_futimens(fd, times);
}

int chown(const char *path, uid_t u, gid_t g)
{
    char *real = NULL;
    if (!gate1(path, 0, ACC_WRITE, "chown", &real)) return -1;
    int r = real_chown(xpath(path, real), u, g);

    return r;
}

int lchown(const char *path, uid_t u, gid_t g)
{
    char *real = NULL;
    if (!gate1(path, 1, ACC_WRITE, "lchown", &real)) return -1;
    int r = real_lchown(xpath(path, real), u, g);

    return r;
}

int fchownat(int dirfd, const char *path, uid_t u, gid_t g, int flags)
{
    if (!g_ready || !dbox_path_has_content(path) || (flags & AT_EMPTY_PATH))
        return real_fchownat(dirfd, path, u, g, flags);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    int nofollow = (flags & AT_SYMLINK_NOFOLLOW) ? 1 : 0;
    if (!gate1(abs, nofollow, ACC_WRITE, "fchownat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_fchownat, dirfd, path, abs, real, u, g, flags);
    dbox_free(abs); dbox_free(real);
    return r;
}

int truncate(const char *path, off_t len)
{
    char *real = NULL;
    if (!gate1(path, 0, ACC_WRITE, "truncate", &real)) return -1;
    int r = real_truncate(xpath(path, real), len);

    return r;
}

#ifndef DBOX_LFS64_ARE_MACROS
int truncate64(const char *path, off64_t len)
{
    char *real = NULL;
    if (!gate1(path, 0, ACC_WRITE, "truncate64", &real)) return -1;
    int r = real_truncate64(xpath(path, real), len);

    return r;
}
#endif

int link(const char *old, const char *newp)
{
    char *oreal = NULL;
    char *nreal = NULL;
    /* hardlink source: the built-in system allowlist must NOT count as
     * read access here, or a system file could be hardlinked into a
     * writable area and exfiltrated */
    if (!gate1x(old, 1, ACC_READ, "link", 0, &oreal)) return -1;
    if (!gate1(newp, 1, ACC_WRITE, "link", &nreal)) {
        dbox_free(oreal); dbox_free(nreal); return -1;
    }
    int r = real_link(xpath(old, oreal), xpath(newp, nreal));
    dbox_free(oreal); dbox_free(nreal);
    return r;
}

int linkat(int oldfd, const char *old, int newfd, const char *newp, int flags)
{
    if (!g_ready || !old || !old[0] || !newp || !newp[0])
        return real_linkat(oldfd, old, newfd, newp, flags);
    char *ao = at_abs(oldfd, old);
    char *an = at_abs(newfd, newp);
    if (!ao || !an) { dbox_free(ao); dbox_free(an); errno = EBADF; return -1; }
    char *oreal = NULL;
    char *nreal = NULL;
    int nofollow_old = (flags & AT_SYMLINK_FOLLOW) ? 0 : 1;
    /* hardlink source: system allowlist must not grant this (see link) */
    if (!gate1x(ao, nofollow_old, ACC_READ, "linkat", 0, &oreal)) {
        dbox_free(ao); dbox_free(an); return -1;
    }
    if (!gate1(an, 1, ACC_WRITE, "linkat", &nreal)) {
        dbox_free(ao); dbox_free(an);
        dbox_free(oreal); dbox_free(nreal);
        return -1;
    }
    int old_mapped = tmp_path_mapped(ao) && oreal && oreal[0];
    int new_mapped = tmp_path_mapped(an) && nreal && nreal[0];
    int r = real_linkat(old_mapped ? AT_FDCWD : oldfd, old_mapped ? oreal : old,
                        new_mapped ? AT_FDCWD : newfd, new_mapped ? nreal : newp, flags);
    dbox_free(ao); dbox_free(an);
    dbox_free(oreal); dbox_free(nreal);
    return r;
}

/* symlink targets are used exactly as the program wrote them: in the
 * identity namespace there is nothing to translate, and dangling links are
 * the kernel's business. Escape attempts are caught at open time via
 * resolved-path attribution. */
int symlink(const char *target, const char *linkpath)
{
    char *real = NULL;
    if (!gate1(linkpath, 1, ACC_WRITE, "symlink", &real)) return -1;
    int r = real_symlink(target, xpath(linkpath, real));
    int e = errno;

    errno = e;
    return r;
}

int symlinkat(const char *target, int newdirfd, const char *linkpath)
{
    if (!g_ready || !dbox_path_has_content(linkpath))
        return real_symlinkat(target, newdirfd, linkpath);
    char *an = at_abs(newdirfd, linkpath);
    if (!an) { errno = EBADF; return -1; }
    char *real = NULL;
    if (!gate1(an, 1, ACC_WRITE, "symlinkat", &real)) { dbox_free(an); return -1; }
    int r = (tmp_path_mapped(an) && real)
                ? real_symlinkat(target, AT_FDCWD, real)
                : real_symlinkat(target, newdirfd, linkpath);
    int e = errno;
    dbox_free(an); dbox_free(real);
    errno = e;
    return r;
}

int mknod(const char *path, mode_t mode, dev_t dev)
{
    char *real = NULL;
    if (!gate1(path, 1, ACC_WRITE, "mknod", &real)) return -1;
    int r = real_mknod(xpath(path, real), mode, dev);

    return r;
}

int mknodat(int dirfd, const char *path, mode_t mode, dev_t dev)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_mknodat(dirfd, path, mode, dev);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    if (!gate1(abs, 1, ACC_WRITE, "mknodat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_mknodat, dirfd, path, abs, real, mode, dev);
    dbox_free(abs); dbox_free(real);
    return r;
}

int mkfifo(const char *path, mode_t mode)
{
    char *real = NULL;
    if (!gate1(path, 1, ACC_WRITE, "mkfifo", &real)) return -1;
    int r = real_mkfifo(xpath(path, real), mode);

    return r;
}

int mkfifoat(int dirfd, const char *path, mode_t mode)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_mkfifoat(dirfd, path, mode);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    if (!gate1(abs, 1, ACC_WRITE, "mkfifoat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_mkfifoat, dirfd, path, abs, real, mode);
    dbox_free(abs); dbox_free(real);
    return r;
}

int utime(const char *path, const struct utimbuf *t)
{
    char *real = NULL;
    if (!gate1(path, 0, ACC_WRITE, "utime", &real)) return -1;
    int r = real_utime(xpath(path, real), t);

    return r;
}

int utimes(const char *path, const struct timeval t[2])
{
    char *real = NULL;
    if (!gate1(path, 0, ACC_WRITE, "utimes", &real)) return -1;
    int r = real_utimes(xpath(path, real), t);

    return r;
}

int lutimes(const char *path, const struct timeval t[2])
{
    char *real = NULL;
    if (!gate1(path, 1, ACC_WRITE, "lutimes", &real)) return -1;
    int r = real_lutimes(xpath(path, real), t);

    return r;
}

int futimesat(int dirfd, const char *path, const struct timeval t[2])
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_futimesat(dirfd, path, t);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    if (!gate1(abs, 0, ACC_WRITE, "futimesat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_futimesat, dirfd, path, abs, real, t);
    dbox_free(abs); dbox_free(real);
    return r;
}

int utimensat(int dirfd, const char *path, const struct timespec t[2], int flags)
{
    if (!g_ready || !dbox_path_has_content(path))
        return real_utimensat(dirfd, path, t, flags);
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    char *real = NULL;
    int nofollow = (flags & AT_SYMLINK_NOFOLLOW) ? 1 : 0;
    if (!gate1(abs, nofollow, ACC_WRITE, "utimensat", &real)) { dbox_free(abs); return -1; }
    int r = XPAT_EXEC(real_utimensat, dirfd, path, abs, real, t, flags);
    dbox_free(abs); dbox_free(real);
    return r;
}

/* ------------------------------------------------------------------ */
/* exec family                                                         */
/* ------------------------------------------------------------------ */

int execve(const char *path, char *const argv[], char *const envp[])
{
    ensure_ready();
    if (!g_ready || g_in_spawn) return real_execve(path, argv, envp);
    if (gate_exec(path) != 0) { errno = EACCES; return -1; }
    /* identity namespace: no argv rewriting */
    size_t env_owned = 0;
    char **env = build_envp(envp, &env_owned);
    char ebuf[DBOX_PATH_MAX];
    const char *ep = xtmp_prefix(path, ebuf, sizeof ebuf);
    int r = real_execve(ep, argv, env);
    int e = errno;
    free_envp(env, env_owned);

    errno = e;
    return r;
}

#ifdef DBOX_EXTRA_HOOKS
int execveat(int dirfd, const char *path, char *const argv[],
             char *const envp[], int flags)
{
    ensure_ready();
    if (!g_ready || g_in_spawn) return real_execveat(dirfd, path, argv, envp, flags);
    if (!path || !path[0]) {   /* AT_EMPTY_PATH: fd-based */
        errno = EACCES;
        return -1;
    }
    char *abs = at_abs(dirfd, path);
    if (!abs) { errno = EBADF; return -1; }
    /* 解析符号链接后的真实路径：XPAT_EXEC 需要它做 tmp 映射下改用绝对路径调用 */
    char *real = NULL;
    int nofollow = (flags & AT_SYMLINK_NOFOLLOW) ? 1 : 0;
    if (!gate1(abs, nofollow, ACC_EXEC, "execveat", &real)) { dbox_free(abs); return -1; }
    /* identity namespace: no argv rewriting */
    size_t env_owned = 0;
    char **env = build_envp(envp, &env_owned);
    int r = XPAT_EXEC(real_execveat, dirfd, path, abs, real, argv, env, flags);
    int e = errno;
    free_envp(env, env_owned);
    dbox_free(abs);
    dbox_free(real);

    errno = e;
    return r;
}
#endif

int fexecve(int fd, char *const argv[], char *const envp[])
{
    /* /proc/self/fd/<fd> re-open would dodge attribution; refuse fd-based
     * exec unless the fd is one we opened and can name */
    ensure_ready();
    if (g_ready && !g_in_spawn) {
        char *rp = fd_path(fd);
        if (!rp) { errno = EACCES; return -1; }
        if (gate_exec(rp) != 0) { dbox_free(rp); errno = EACCES; return -1; }
        size_t env_owned = 0;
    char **env = build_envp(envp, &env_owned);
        const char *pp = rp;
        int r = real_execve(pp, argv, env);
        int e = errno;
        free_envp(env, env_owned);
        dbox_free(rp);
        errno = e;
        return r;
    }
    return real_fexecve(fd, argv, envp);
}

int execv(const char *path, char *const argv[])
{
    return execve(path, argv, environ);
}

int execvp(const char *file, char *const argv[])
{
    ensure_ready();
    if (!g_ready || g_in_spawn) return real_execvp(file, argv);
    if (strchr(file, '/'))
        return execve(file, argv, environ);   /* gate + translate */
    char *cand = find_in_path(file, environ);
    if (!cand) return -1;   /* errno from search (EACCES or ENOENT) */
    /* identity namespace: no argv rewriting */
    size_t env_owned = 0;
    char **env = build_envp(environ, &env_owned);
    int r = real_execve(cand, argv, env);
    int e = errno;
    free_envp(env, env_owned);
    dbox_free(cand);
    errno = e;
    return r;
}

int execvpe(const char *file, char *const argv[], char *const envp[])
{
    ensure_ready();
    if (!g_ready || g_in_spawn) return real_execvpe(file, argv, envp);
    if (strchr(file, '/'))
        return execve(file, argv, envp);      /* gate + translate */
    char *cand = find_in_path(file, envp);
    if (!cand) return -1;
    /* identity namespace: no argv rewriting */
    size_t env_owned = 0;
    char **env = build_envp(envp, &env_owned);
    int r = real_execve(cand, argv, env);
    int e = errno;
    free_envp(env, env_owned);
    dbox_free(cand);
    errno = e;
    return r;
}

/* execl/execlp/execle are libc-internal execve callers in glibc, so they
 * must be gated here rather than relying on the execve hook */
static int execv_gate(const char *path, char *const argv[], char *const envp[])
{
    return execve(path, argv, envp);
}

int execl(const char *path, const char *arg, ...)
{
    va_list ap;
    size_t n = 0;
    va_start(ap, arg);
    for (const char *a = arg; a; a = va_arg(ap, const char *)) n++;
    va_end(ap);
    char **argv = dbox_malloc(sizeof(char *) * (n + 2));
    va_start(ap, arg);
    size_t i = 0;
    for (const char *a = arg; a; a = va_arg(ap, const char *)) argv[i++] = (char *)a;
    argv[i] = NULL;
    va_end(ap);
    int r = execv_gate(path, argv, environ);
    int e = errno;
    dbox_free(argv);
    errno = e;
    return r;
}

int execle(const char *path, const char *arg, ...)
{
    va_list ap;
    size_t n = 0;
    va_start(ap, arg);
    for (const char *a = arg; a; a = va_arg(ap, const char *)) n++;
    va_end(ap);
    char **argv = dbox_malloc(sizeof(char *) * (n + 2));
    va_start(ap, arg);
    size_t i = 0;
    for (const char *a = arg; a; a = va_arg(ap, const char *)) argv[i++] = (char *)a;
    argv[i] = NULL;
    char *const *envp = va_arg(ap, char *const *);
    va_end(ap);
    int r = execv_gate(path, argv, envp);
    int e = errno;
    dbox_free(argv);
    errno = e;
    return r;
}

int execlp(const char *file, const char *arg, ...)
{
    va_list ap;
    size_t n = 0;
    va_start(ap, arg);
    for (const char *a = arg; a; a = va_arg(ap, const char *)) n++;
    va_end(ap);
    char **argv = dbox_malloc(sizeof(char *) * (n + 2));
    va_start(ap, arg);
    size_t i = 0;
    for (const char *a = arg; a; a = va_arg(ap, const char *)) argv[i++] = (char *)a;
    argv[i] = NULL;
    va_end(ap);
    int r = execvp(file, argv);
    int e = errno;
    dbox_free(argv);
    errno = e;
    return r;
}

int system(const char *cmd)
{
    ensure_ready();
    if (!g_ready) return real_system(cmd);
    if (gate_exec("/bin/sh") != 0) return -1;

    /* the shell execs its children through our hooks, so the command line
     * is governed per-program; /bin/sh itself was just gated */
    return real_system(cmd);
}

FILE *popen(const char *cmd, const char *type)
{
    ensure_ready();
    if (!g_ready) return real_popen(cmd, type);
    if (gate_exec("/bin/sh") != 0) return NULL;

    return real_popen(cmd, type);
}

int posix_spawn(pid_t *pid, const char *path,
                const posix_spawn_file_actions_t *fa,
                const posix_spawnattr_t *attr,
                char *const argv[], char *const envp[])
{
    ensure_ready();
    if (!g_ready) return real_posix_spawn(pid, path, fa, attr, argv, envp);
    if (gate_exec(path) != 0) return EACCES;
    /* identity namespace: no argv rewriting */
    size_t env_owned = 0;
    char **env = build_envp(envp, &env_owned);
    g_in_spawn = 1;
    int r = real_posix_spawn(pid, path, fa, attr, argv, env);
    g_in_spawn = 0;
    int e = errno;
    free_envp(env, env_owned);
    errno = e;
    return r;
}

int posix_spawnp(pid_t *pid, const char *file,
                 const posix_spawn_file_actions_t *fa,
                 const posix_spawnattr_t *attr,
                 char *const argv[], char *const envp[])
{
    ensure_ready();
    if (!g_ready) return real_posix_spawnp(pid, file, fa, attr, argv, envp);
    if (strchr(file, '/'))
        return posix_spawn(pid, file, fa, attr, argv, envp);
    char *cand = find_in_path(file, envp);
    if (!cand) return EACCES;
    /* identity namespace: no argv rewriting */
    size_t env_owned = 0;
    char **env = build_envp(envp, &env_owned);
    g_in_spawn = 1;
    int r = real_posix_spawn(pid, cand, fa, attr, argv, env);
    g_in_spawn = 0;
    int e = errno;
    free_envp(env, env_owned);
    dbox_free(cand);
    errno = e;
    return r;
}

/* ------------------------------------------------------------------ */
/* cwd                                                                 */
/* ------------------------------------------------------------------ */

static void ctx_set_cwd(const char *real)
{
    pthread_mutex_lock(&g_ctx_mu);
    snprintf(g_ctx.rpwd, sizeof g_ctx.rpwd, "%s", real);
    pthread_mutex_unlock(&g_ctx_mu);
}

int chdir(const char *path)
{
    ensure_ready();
    if (!g_ready) return real_chdir(path);
    char *real = NULL;
    if (!gate1(path, 0, ACC_READ, "chdir", &real)) return -1;
    int r = real_chdir(xpath(path, real));
    if (r == 0 && real) ctx_set_cwd(real);

    dbox_free(real);
    return r;
}

int fchdir(int fd)
{
    ensure_ready();
    if (!g_ready) return real_fchdir(fd);
    char *rp = fd_path(fd);
    if (!rp) { errno = EACCES; return -1; }
    /* gate the directory the fd refers to */
    char *real = NULL;
    if (!gate1(rp, 0, ACC_READ, "fchdir", &real)) {
        dbox_free(rp);
        return -1;
    }
    int r = real_fchdir(fd);
    if (r == 0) ctx_set_cwd(real ? real : rp);
    dbox_free(rp);

    dbox_free(real);
    return r;
}

char *getcwd(char *buf, size_t size)
{
    ensure_ready();
    if (!g_ready) return real_getcwd(buf, size);
    pthread_mutex_lock(&g_ctx_mu);
    char v[DBOX_PATH_MAX];
    snprintf(v, sizeof v, "%s", g_ctx.rpwd);
    pthread_mutex_unlock(&g_ctx_mu);
    size_t vl = strlen(v);
    if (!buf) {
        size_t alloc = size > vl + 1 ? size : vl + 1;
        char *m = malloc(alloc);
        if (!m) { errno = ENOMEM; return NULL; }
        memcpy(m, v, vl + 1);
        return m;
    }
    if (size < vl + 1) { errno = ERANGE; return NULL; }
    memcpy(buf, v, vl + 1);
    return buf;
}

/* ------------------------------------------------------------------ */
/* dlopen + exec-mapping gate                                          */
/* ------------------------------------------------------------------ */

void *dlopen(const char *path, int flags)
{
    ensure_ready();
    if (g_ready && dbox_path_has_content(path) && !(flags & RTLD_NOLOAD)) {
        /* a shared object is code: treat loading it as execute */
        char *real = NULL;
        if (!gate1(path, 0, ACC_EXEC, "dlopen", &real)) return NULL;
        void *h = real_dlopen(xpath(path, real), flags);
        dbox_free(real);
        return h;
    }
    return real_dlopen(path, flags);
}

#ifdef DBOX_EXTRA_HOOKS
void *dlmopen(Lmid_t lmid, const char *path, int flags)
{
    ensure_ready();
    if (g_ready && dbox_path_has_content(path) && !(flags & RTLD_NOLOAD)) {
        char *real = NULL;
        if (!gate1(path, 0, ACC_EXEC, "dlmopen", &real)) return NULL;
        void *h = real_dlmopen(lmid, path, flags);
        dbox_free(real);
        return h;
    }
    return real_dlmopen(lmid, path, flags);
}
#endif

/* mmap(PROT_EXEC) on a file-backed fd is gated by the CURRENT policy on
 * the fd's path (not by the access recorded at open time), so JIT-style
 * read-then-exec flows work wherever execute is allowed. Untracked fds
 * (dynamic loader) are allowed; a path that cannot be attributed is
 * allowed too (documented boundary). Returns 1 = allow, 0 = deny. */
static int mmap_exec_allowed(int fd)
{
    if (!g_ready) return 1;
    char *rp = fd_path(fd);
    if (!rp) return 1;
    char *real = NULL;
    int ok = gate1x(rp, 0, ACC_EXEC, "mmap-exec", 1, &real);
    if (!ok)
        dbox_logf("DENY mmap(PROT_EXEC) on %s (no execute grant)", rp);
    dbox_free(rp);
    return ok;
}

void *mmap(void *addr, size_t len, int prot, int flags, int fd, off_t off)
{
    ensure_ready();
    if ((prot & PROT_EXEC) && fd >= 0 && !(flags & MAP_ANONYMOUS)) {
        if (!mmap_exec_allowed(fd)) { errno = EPERM; return MAP_FAILED; }
    }
    return real_mmap(addr, len, prot, flags, fd, off);
}

#ifndef DBOX_LFS64_ARE_MACROS
void *mmap64(void *addr, size_t len, int prot, int flags, int fd, off64_t off)
{
    ensure_ready();
    if ((prot & PROT_EXEC) && fd >= 0 && !(flags & MAP_ANONYMOUS)) {
        if (!mmap_exec_allowed(fd)) { errno = EPERM; return MAP_FAILED; }
    }
    return real_mmap64(addr, len, prot, flags, fd, off);
}
#endif

/* ------------------------------------------------------------------ */
/* fd lifecycle                                                        */
/* ------------------------------------------------------------------ */

int close(int fd)
{
    fd_clear(fd);
    return real_close(fd);
}

#ifdef DBOX_EXTRA_HOOKS
int close_range(unsigned int first, unsigned int last, int flags)
{
    ensure_ready();
    if (g_ready && !(flags & CLOSE_RANGE_UNSHARE)) {
        for (unsigned int f = first; f <= last && f < MAX_FD; f++)
            fd_clear((int)f);
    }
    if (real_close_range) return real_close_range(first, last, flags);
    return (int)syscall(SYS_close_range, first, last, flags);
}
#endif

int dup(int fd)
{
    int r = real_dup(fd);
    if (r >= 0 && g_ready) fd_copy(fd, r);
    return r;
}

int dup2(int oldfd, int newfd)
{
    int r = real_dup2(oldfd, newfd);
    if (r >= 0 && g_ready) {
        fd_clear(newfd);
        fd_copy(oldfd, newfd);
    }
    return r;
}

int dup3(int oldfd, int newfd, int flags)
{
    int r = real_dup3(oldfd, newfd, flags);
    if (r >= 0 && g_ready) {
        fd_clear(newfd);
        fd_copy(oldfd, newfd);
    }
    return r;
}

int fcntl(int fd, int cmd, ...)
{
    if (cmd == F_DUPFD || cmd == F_DUPFD_CLOEXEC) {
        va_list ap; va_start(ap, cmd);
        long arg = va_arg(ap, long);
        va_end(ap);
        int r = real_fcntl(fd, cmd, arg);
        if (r >= 0 && g_ready) fd_copy(fd, r);
        return r;
    }
    switch (cmd) {
    case F_GETFD: case F_GETFL: case F_GETOWN: case F_GETSIG:
    case F_GETLEASE: case F_GETPIPE_SZ: case F_GET_SEALS:
        return real_fcntl(fd, cmd);
    case F_SETFD: case F_SETFL: case F_SETOWN: case F_SETSIG:
    case F_SETLEASE: case F_NOTIFY: case F_SETPIPE_SZ: case F_ADD_SEALS:
    case F_SET_RW_HINT: case F_GET_RW_HINT: case F_SET_FILE_RW_HINT:
    case F_GET_FILE_RW_HINT: {
        va_list ap; va_start(ap, cmd);
        long arg = va_arg(ap, long);
        va_end(ap);
        return real_fcntl(fd, cmd, arg);
    }
    default: {   /* F_GETLK / F_SETLK / F_SETLKW / F_OFD_*: pointer arg */
        va_list ap; va_start(ap, cmd);
        void *arg = va_arg(ap, void *);
        va_end(ap);
        return real_fcntl(fd, cmd, arg);
    }
    }
}

/* ------------------------------------------------------------------ */
/* network gating                                                      */
/* ------------------------------------------------------------------ */

static int sockaddr_is_loopback(const struct sockaddr *sa)
{
    if (sa->sa_family == AF_INET) {
        const struct sockaddr_in *s4 = (const struct sockaddr_in *)sa;
        return (ntohl(s4->sin_addr.s_addr) >> 24) == 127;
    }
    if (sa->sa_family == AF_INET6) {
        const struct sockaddr_in6 *s6 = (const struct sockaddr_in6 *)sa;
        return IN6_IS_ADDR_LOOPBACK(&s6->sin6_addr);
    }
    return 0;
}

int socket(int domain, int type, int protocol)
{
    ensure_ready();
    if (g_ready && (domain == AF_INET || domain == AF_INET6) &&
        g_ctx.pol.net_mode == NET_DENY) {
        dbox_logf("DENY socket(inet) — [network] deny");
        errno = EACCES;
        return -1;
    }
    return real_socket(domain, type, protocol);
}

int connect(int fd, const struct sockaddr *sa, socklen_t sl)
{
    ensure_ready();
    if (g_ready && sa && (sa->sa_family == AF_INET || sa->sa_family == AF_INET6) &&
        g_ctx.pol.net_mode == NET_LOOPBACK && !sockaddr_is_loopback(sa)) {
        dbox_logf("DENY connect(non-loopback) — [network] loopback");
        errno = EACCES;
        return -1;
    }
    return real_connect(fd, sa, sl);
}

int bind(int fd, const struct sockaddr *sa, socklen_t sl)
{
    ensure_ready();
    if (g_ready && sa && (sa->sa_family == AF_INET || sa->sa_family == AF_INET6) &&
        g_ctx.pol.net_mode == NET_LOOPBACK && !sockaddr_is_loopback(sa)) {
        dbox_logf("DENY bind(non-loopback) — [network] loopback");
        errno = EACCES;
        return -1;
    }
    return real_bind(fd, sa, sl);
}
