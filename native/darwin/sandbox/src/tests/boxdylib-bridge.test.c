/*
 * boxdylib.c 重签副本「同级资源镜像」的 C harness 测试。
 *
 * 背景：重签副本只复制二进制本体，Go/Rust/自包含发布的 CLI 运行时会按
 * 自身可执行路径读取同级资源（typescript-go 的 lib.d.ts 与 lib/ 下的声明文件），
 * 缺失即 panic——沙箱内表现为"命令莫名崩溃"。本 harness 用真实临时目录
 * 验证 bridge_sibling_resources 的镜像、过滤、迁移与预算语义。
 *
 * 与 boxdylib-matching.test.c 相同：直接 #include boxdylib.c 调用内部
 * 函数，编译产物是一次性可执行文件，与 dylib 构建互不影响。
 */
#include "boxdylib.c"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static void make_dir(const char *path)
{
    char buf[PATH_MAX];
    snprintf(buf, sizeof(buf), "%s", path);
    for (char *p = buf + 1; *p; p++) {
        if (*p != '/') continue;
        *p = '\0';
        mkdir(buf, 0755);
        *p = '/';
    }
    mkdir(buf, 0755);
}

static void write_file_mode(const char *path, const char *content, mode_t mode)
{
    FILE *f = fopen(path, "w");
    assert(f != NULL);
    fputs(content, f);
    fclose(f);
    if (chmod(path, mode) != 0) fprintf(stderr, "chmod failed: %s\n", path);
}

static void write_file(const char *path, const char *content)
{
    write_file_mode(path, content, 0644);
}

static bool link_points_to(const char *link_path, const char *target)
{
    struct stat st;
    if (lstat(link_path, &st) != 0 || !S_ISLNK(st.st_mode)) return false;
    char buf[PATH_MAX];
    ssize_t n = readlink(link_path, buf, sizeof(buf) - 1);
    if (n <= 0) return false;
    buf[n] = '\0';
    return strcmp(buf, target) == 0;
}

static bool path_exists(const char *path)
{
    struct stat st;
    return lstat(path, &st) == 0;
}

static bool is_real_dir(const char *path)
{
    struct stat st;
    return lstat(path, &st) == 0 && S_ISDIR(st.st_mode);
}

/* 显式递归删除：不再通过 system("rm -rf") 依赖 shell */
static void remove_tree(const char *path)
{
    struct stat st;
    if (lstat(path, &st) != 0) return;
    if (!S_ISDIR(st.st_mode)) {
        unlink(path);
        return;
    }
    DIR *dir = opendir(path);
    if (dir) {
        struct dirent *entry;
        while ((entry = readdir(dir)) != NULL) {
            if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")) continue;
            char child[PATH_MAX];
            snprintf(child, sizeof(child), "%s/%s", path, entry->d_name);
            remove_tree(child);
        }
        closedir(dir);
    }
    rmdir(path);
}

static bool marker_first_line(const char *copy_dir, char *out, size_t cap)
{
    char path[PATH_MAX];
    snprintf(path, sizeof(path), "%s/%s", copy_dir, BRIDGE_MARKER_NAME);
    FILE *f = fopen(path, "r");
    if (!f) return false;
    bool ok = fgets(out, (int)cap, f) != NULL;
    fclose(f);
    if (!ok) return false;
    char *nl = strchr(out, '\n');
    if (nl) *nl = '\0';
    return true;
}

/* 同级数据资源镜像：lib.d.ts 可见、子目录是真实目录、可执行/隐藏条目不镜像 */
static void test_bridge_mirrors_data_resources(void)
{
    char root[] = "/private/tmp/boxdylib-bridge-a-XXXXXX";
    assert(mkdtemp(root) != NULL);
    char orig[PATH_MAX], hash_dir[PATH_MAX];
    snprintf(orig, sizeof(orig), "%s/orig", root);
    snprintf(hash_dir, sizeof(hash_dir), "%s/cache/hash", root);
    make_dir(orig);
    make_dir(hash_dir);

    char tool[PATH_MAX], lib_dir[PATH_MAX], copy_tool[PATH_MAX];
    snprintf(tool, sizeof(tool), "%s/tool", orig);
    snprintf(lib_dir, sizeof(lib_dir), "%s/lib", orig);
    snprintf(copy_tool, sizeof(copy_tool), "%s/tool", hash_dir);
    write_file(tool, "binary");
    write_file(copy_tool, "resigned");
    make_dir(lib_dir);
    char nested[PATH_MAX];
    snprintf(nested, sizeof(nested), "%s/lib/es2022.d.ts", orig);
    write_file(nested, "nested");
    char lib_dts[PATH_MAX];
    snprintf(lib_dts, sizeof(lib_dts), "%s/lib.d.ts", orig);
    write_file(lib_dts, "reference");
    char tmp_entry[PATH_MAX];
    snprintf(tmp_entry, sizeof(tmp_entry), "%s/.tmp.42", orig);
    write_file(tmp_entry, "tmp");
    char marker_entry[PATH_MAX];
    snprintf(marker_entry, sizeof(marker_entry), "%s/.opendesk-framework-home", orig);
    write_file(marker_entry, "/x");
    char env_entry[PATH_MAX];
    snprintf(env_entry, sizeof(env_entry), "%s/.env", orig);
    write_file(env_entry, "SECRET=1");
    char helper[PATH_MAX];
    snprintf(helper, sizeof(helper), "%s/helper", orig);
    write_file_mode(helper, "#!/bin/sh\n", 0755);

    assert(bridge_sibling_resources(tool, hash_dir, hash_dir, 0));

    char expect[PATH_MAX], link[PATH_MAX];
    /* 数据文件：symlink 指回原文件 */
    snprintf(expect, sizeof(expect), "%s/lib.d.ts", orig);
    snprintf(link, sizeof(link), "%s/lib.d.ts", hash_dir);
    assert(link_points_to(link, expect));
    /* 子目录：真实目录（不能让目录穿透，否则过滤形同虚设） */
    snprintf(link, sizeof(link), "%s/lib", hash_dir);
    assert(is_real_dir(link));
    snprintf(expect, sizeof(expect), "%s/lib/es2022.d.ts", orig);
    snprintf(link, sizeof(link), "%s/lib/es2022.d.ts", hash_dir);
    assert(link_points_to(link, expect));
    /* 可执行文件与隐藏条目不镜像（安全面：不经缓存路径执行未重签程序） */
    snprintf(link, sizeof(link), "%s/helper", hash_dir);
    assert(!path_exists(link));
    snprintf(link, sizeof(link), "%s/.tmp.42", hash_dir);
    assert(!path_exists(link));
    snprintf(link, sizeof(link), "%s/.opendesk-framework-home", hash_dir);
    assert(!path_exists(link));
    snprintf(link, sizeof(link), "%s/.env", hash_dir);
    assert(!path_exists(link));
    /* 副本二进制本体不被替换 */
    struct stat st;
    assert(lstat(copy_tool, &st) == 0 && S_ISREG(st.st_mode));
    /* marker 建立且版本正确；二次调用短路（删掉的链接不会被重建） */
    char version[32];
    assert(marker_first_line(hash_dir, version, sizeof(version)));
    assert(strcmp(version, BRIDGE_MARKER_VERSION) == 0);
    snprintf(link, sizeof(link), "%s/lib.d.ts", hash_dir);
    unlink(link);
    assert(!bridge_sibling_resources(tool, hash_dir, hash_dir, 0));
    assert(!path_exists(link));

    remove_tree(root);
}

/* 同一 hash 被另一个原目录复用：旧链接改指新目录、旧目录独有条目清掉 */
static void test_bridge_retargets_on_origin_change(void)
{
    char root[] = "/private/tmp/boxdylib-bridge-b-XXXXXX";
    assert(mkdtemp(root) != NULL);
    char orig_a[PATH_MAX], orig_b[PATH_MAX], hash_dir[PATH_MAX];
    snprintf(orig_a, sizeof(orig_a), "%s/a", root);
    snprintf(orig_b, sizeof(orig_b), "%s/b", root);
    snprintf(hash_dir, sizeof(hash_dir), "%s/cache/hash", root);
    make_dir(orig_a);
    make_dir(orig_b);
    make_dir(hash_dir);

    char tool_a[PATH_MAX], tool_b[PATH_MAX], copy_tool[PATH_MAX];
    snprintf(tool_a, sizeof(tool_a), "%s/tool", orig_a);
    snprintf(tool_b, sizeof(tool_b), "%s/tool", orig_b);
    snprintf(copy_tool, sizeof(copy_tool), "%s/tool", hash_dir);
    write_file(tool_a, "binary");
    write_file(tool_b, "binary");
    write_file(copy_tool, "resigned");
    char dts_a[PATH_MAX], dts_b[PATH_MAX], extra_a[PATH_MAX];
    snprintf(dts_a, sizeof(dts_a), "%s/lib.d.ts", orig_a);
    snprintf(dts_b, sizeof(dts_b), "%s/lib.d.ts", orig_b);
    snprintf(extra_a, sizeof(extra_a), "%s/extra.d.ts", orig_a);
    write_file(dts_a, "A");
    write_file(dts_b, "B");
    write_file(extra_a, "extra");

    assert(bridge_sibling_resources(tool_a, hash_dir, hash_dir, 0));
    assert(bridge_sibling_resources(tool_b, hash_dir, hash_dir, 0));

    char expect[PATH_MAX], link[PATH_MAX];
    snprintf(expect, sizeof(expect), "%s/lib.d.ts", orig_b);
    snprintf(link, sizeof(link), "%s/lib.d.ts", hash_dir);
    assert(link_points_to(link, expect));
    snprintf(link, sizeof(link), "%s/extra.d.ts", hash_dir);
    assert(!path_exists(link));

    remove_tree(root);
}

/* 镜像祖先级：<exe>/../share 也要可见，且不得向缓存根扩散 */
static void test_bridge_mirror_ancestors(void)
{
    char root[] = "/private/tmp/boxdylib-bridge-c-XXXXXX";
    assert(mkdtemp(root) != NULL);
    char prefix[PATH_MAX], bin_dir[PATH_MAX], cache_root[PATH_MAX], hash_dir[PATH_MAX], full_dir[PATH_MAX];
    snprintf(prefix, sizeof(prefix), "%s/prefix", root);
    snprintf(bin_dir, sizeof(bin_dir), "%s/prefix/bin", root);
    snprintf(cache_root, sizeof(cache_root), "%s/cache", root);
    snprintf(hash_dir, sizeof(hash_dir), "%s/cache/hash", root);
    snprintf(full_dir, sizeof(full_dir), "%s/cache/hash/prefix/bin", root);
    make_dir(bin_dir);
    make_dir(full_dir);
    make_dir(cache_root);

    char tool[PATH_MAX], copy_tool[PATH_MAX], share_file[PATH_MAX], decoy[PATH_MAX], share_dir[PATH_MAX];
    snprintf(tool, sizeof(tool), "%s/tool", bin_dir);
    snprintf(copy_tool, sizeof(copy_tool), "%s/tool", full_dir);
    snprintf(share_dir, sizeof(share_dir), "%s/share", prefix);
    snprintf(share_file, sizeof(share_file), "%s/data", share_dir);
    snprintf(decoy, sizeof(decoy), "%s/decoy", cache_root);
    make_dir(share_dir);
    write_file(tool, "binary");
    write_file(copy_tool, "resigned");
    write_file(share_file, "shared");
    write_file(decoy, "cache-root");

    assert(bridge_sibling_resources(tool, full_dir, hash_dir, 1));

    /* 祖先级：<hash>/prefix/share 是真实目录，其中的数据文件指回原共享资源 */
    char link[PATH_MAX], expect[PATH_MAX];
    snprintf(link, sizeof(link), "%s/prefix/share", hash_dir);
    assert(is_real_dir(link));
    snprintf(link, sizeof(link), "%s/prefix/share/data", hash_dir);
    snprintf(expect, sizeof(expect), "%s/share/data", prefix);
    assert(link_points_to(link, expect));
    /* 缓存根不被污染 */
    snprintf(link, sizeof(link), "%s/share", cache_root);
    assert(!path_exists(link));
    snprintf(link, sizeof(link), "%s/prefix", cache_root);
    assert(!path_exists(link));

    remove_tree(root);
}

/* v1 marker（扁平 symlink 语义）→ 重建：目录换成真实目录、可执行链接摘掉 */
static void test_bridge_rebuilds_v1_marker(void)
{
    char root[] = "/private/tmp/boxdylib-bridge-d-XXXXXX";
    assert(mkdtemp(root) != NULL);
    char orig[PATH_MAX], hash_dir[PATH_MAX];
    snprintf(orig, sizeof(orig), "%s/orig", root);
    snprintf(hash_dir, sizeof(hash_dir), "%s/cache/hash", root);
    make_dir(orig);
    make_dir(hash_dir);

    char tool[PATH_MAX], copy_tool[PATH_MAX], lib_dir[PATH_MAX], helper[PATH_MAX];
    snprintf(tool, sizeof(tool), "%s/tool", orig);
    snprintf(copy_tool, sizeof(copy_tool), "%s/tool", hash_dir);
    snprintf(lib_dir, sizeof(lib_dir), "%s/lib", orig);
    snprintf(helper, sizeof(helper), "%s/helper", orig);
    write_file(tool, "binary");
    write_file(copy_tool, "resigned");
    make_dir(lib_dir);
    char nested[PATH_MAX];
    snprintf(nested, sizeof(nested), "%s/lib/es2022.d.ts", orig);
    write_file(nested, "nested");
    write_file_mode(helper, "#!/bin/sh\n", 0755);
    char lib_dts[PATH_MAX];
    snprintf(lib_dts, sizeof(lib_dts), "%s/lib.d.ts", orig);
    write_file(lib_dts, "reference");

    /* 造 v1 现场：目录、可执行文件、隐藏条目都是指向原目录的 symlink */
    char link[PATH_MAX], target[PATH_MAX];
    snprintf(link, sizeof(link), "%s/lib", hash_dir);
    snprintf(target, sizeof(target), "%s/lib", orig);
    assert(symlink(target, link) == 0);
    snprintf(link, sizeof(link), "%s/lib.d.ts", hash_dir);
    snprintf(target, sizeof(target), "%s/lib.d.ts", orig);
    assert(symlink(target, link) == 0);
    snprintf(link, sizeof(link), "%s/helper", hash_dir);
    snprintf(target, sizeof(target), "%s/helper", orig);
    assert(symlink(target, link) == 0);
    char env_file[PATH_MAX], git_dir[PATH_MAX];
    snprintf(env_file, sizeof(env_file), "%s/.env", orig);
    write_file(env_file, "SECRET=1");
    snprintf(link, sizeof(link), "%s/.env", hash_dir);
    snprintf(target, sizeof(target), "%s/.env", orig);
    assert(symlink(target, link) == 0);
    snprintf(git_dir, sizeof(git_dir), "%s/.git", orig);
    make_dir(git_dir);
    snprintf(link, sizeof(link), "%s/.git", hash_dir);
    snprintf(target, sizeof(target), "%s/.git", orig);
    assert(symlink(target, link) == 0);
    char marker_path[PATH_MAX];
    snprintf(marker_path, sizeof(marker_path), "%s/%s", hash_dir, BRIDGE_MARKER_NAME);
    char orig_real[PATH_MAX];
    assert(realpath(orig, orig_real) != NULL);
    char v1_body[PATH_MAX + 8];
    snprintf(v1_body, sizeof(v1_body), "v1\n%s\n", orig_real);
    write_file(marker_path, v1_body);

    assert(bridge_sibling_resources(tool, hash_dir, hash_dir, 0));

    snprintf(link, sizeof(link), "%s/lib", hash_dir);
    assert(is_real_dir(link));
    snprintf(link, sizeof(link), "%s/lib/es2022.d.ts", hash_dir);
    snprintf(target, sizeof(target), "%s/lib/es2022.d.ts", orig);
    assert(link_points_to(link, target));
    snprintf(link, sizeof(link), "%s/helper", hash_dir);
    assert(!path_exists(link));
    /* v1 把隐藏条目也做成了链接：迁移时必须一并摘掉（安全面） */
    snprintf(link, sizeof(link), "%s/.env", hash_dir);
    assert(!path_exists(link));
    snprintf(link, sizeof(link), "%s/.git", hash_dir);
    assert(!path_exists(link));
    char version[32];
    assert(marker_first_line(hash_dir, version, sizeof(version)));
    assert(strcmp(version, BRIDGE_MARKER_VERSION) == 0);

    remove_tree(root);
}

/* 镜像条目超预算：整体放弃，不建半套、不写 marker */
static void test_bridge_over_budget_skips(void)
{
    char root[] = "/private/tmp/boxdylib-bridge-e-XXXXXX";
    assert(mkdtemp(root) != NULL);
    char orig[PATH_MAX], hash_dir[PATH_MAX];
    snprintf(orig, sizeof(orig), "%s/orig", root);
    snprintf(hash_dir, sizeof(hash_dir), "%s/cache/hash", root);
    make_dir(orig);
    make_dir(hash_dir);

    char tool[PATH_MAX], copy_tool[PATH_MAX];
    snprintf(tool, sizeof(tool), "%s/tool", orig);
    snprintf(copy_tool, sizeof(copy_tool), "%s/tool", hash_dir);
    write_file(tool, "binary");
    write_file(copy_tool, "resigned");
    for (int i = 0; i < BRIDGE_MAX_ENTRIES + 8; i++) {
        char name[PATH_MAX];
        snprintf(name, sizeof(name), "%s/data-%d.bin", orig, i);
        write_file(name, "x");
    }

    assert(!bridge_sibling_resources(tool, hash_dir, hash_dir, 0));
    char marker_path[PATH_MAX];
    snprintf(marker_path, sizeof(marker_path), "%s/%s", hash_dir, BRIDGE_MARKER_NAME);
    assert(!path_exists(marker_path));
    char link[PATH_MAX];
    snprintf(link, sizeof(link), "%s/data-0.bin", hash_dir);
    assert(!path_exists(link));

    remove_tree(root);
}

/* 非镜像语义的 symlink（dylib / @rpath 依赖桥接）不得被删除阶段误摘 */
static void test_bridge_keeps_foreign_links(void)
{
    char root[] = "/private/tmp/boxdylib-bridge-f-XXXXXX";
    assert(mkdtemp(root) != NULL);
    char orig[PATH_MAX], hash_dir[PATH_MAX], syslib[PATH_MAX];
    snprintf(orig, sizeof(orig), "%s/orig", root);
    snprintf(hash_dir, sizeof(hash_dir), "%s/cache/hash", root);
    snprintf(syslib, sizeof(syslib), "%s/syslib", root);
    make_dir(orig);
    make_dir(hash_dir);
    make_dir(syslib);

    char tool[PATH_MAX], copy_tool[PATH_MAX];
    snprintf(tool, sizeof(tool), "%s/tool", orig);
    snprintf(copy_tool, sizeof(copy_tool), "%s/tool", hash_dir);
    write_file(tool, "binary");
    write_file(copy_tool, "resigned");
    char dts[PATH_MAX];
    snprintf(dts, sizeof(dts), "%s/lib.d.ts", orig);
    write_file(dts, "reference");
    char dylib[PATH_MAX];
    snprintf(dylib, sizeof(dylib), "%s/libfoo.dylib", syslib);
    write_file_mode(dylib, "dylib", 0755);

    /* 模拟依赖桥接：副本目录里的 dylib 链接指向原目录树之外 */
    char link[PATH_MAX];
    snprintf(link, sizeof(link), "%s/libfoo.dylib", hash_dir);
    assert(symlink(dylib, link) == 0);
    /* v1 marker 触发重建 */
    char marker_path[PATH_MAX];
    snprintf(marker_path, sizeof(marker_path), "%s/%s", hash_dir, BRIDGE_MARKER_NAME);
    write_file(marker_path, "v1\n/tmp/orig\n");

    assert(bridge_sibling_resources(tool, hash_dir, hash_dir, 0));
    assert(link_points_to(link, dylib));

    remove_tree(root);
}

/* 祖先层超预算只跳过该层，不拖累 level 0 的同级资源 */
static void test_bridge_ancestor_budget_is_independent(void)
{
    char root[] = "/private/tmp/boxdylib-bridge-g-XXXXXX";
    assert(mkdtemp(root) != NULL);
    char prefix[PATH_MAX], bin_dir[PATH_MAX], share_dir[PATH_MAX], hash_dir[PATH_MAX], full_dir[PATH_MAX];
    snprintf(prefix, sizeof(prefix), "%s/prefix", root);
    snprintf(bin_dir, sizeof(bin_dir), "%s/prefix/bin", root);
    snprintf(share_dir, sizeof(share_dir), "%s/prefix/share", root);
    snprintf(hash_dir, sizeof(hash_dir), "%s/cache/hash", root);
    snprintf(full_dir, sizeof(full_dir), "%s/cache/hash/prefix/bin", root);
    make_dir(bin_dir);
    make_dir(share_dir);
    make_dir(full_dir);

    char tool[PATH_MAX], copy_tool[PATH_MAX], dts[PATH_MAX], share_file[PATH_MAX];
    snprintf(tool, sizeof(tool), "%s/tool", bin_dir);
    snprintf(copy_tool, sizeof(copy_tool), "%s/tool", full_dir);
    snprintf(dts, sizeof(dts), "%s/lib.d.ts", bin_dir);
    snprintf(share_file, sizeof(share_file), "%s/data", share_dir);
    write_file(tool, "binary");
    write_file(copy_tool, "resigned");
    write_file(dts, "reference");
    write_file(share_file, "shared");
    for (int i = 0; i < BRIDGE_MAX_ENTRIES + 8; i++) {
        char name[PATH_MAX];
        snprintf(name, sizeof(name), "%s/bulk-%d.dat", prefix, i);
        write_file(name, "x");
    }

    assert(bridge_sibling_resources(tool, full_dir, hash_dir, 1));

    /* level 0 照常镜像 */
    char link[PATH_MAX], expect[PATH_MAX];
    snprintf(link, sizeof(link), "%s/lib.d.ts", full_dir);
    snprintf(expect, sizeof(expect), "%s/lib.d.ts", bin_dir);
    assert(link_points_to(link, expect));
    /* 超限的祖先层被跳过（不建半套） */
    snprintf(link, sizeof(link), "%s/prefix/share", hash_dir);
    assert(!path_exists(link));

    remove_tree(root);
}

/* mkdir_parents：依赖链接落在未镜像的祖先层（该层超预算被跳过）时补齐父目录 */
static void test_mkdir_parents(void)
{
    char root[] = "/private/tmp/boxdylib-bridge-h-XXXXXX";
    assert(mkdtemp(root) != NULL);
    char deep[PATH_MAX], dir[PATH_MAX];
    snprintf(deep, sizeof(deep), "%s/a/b/c/file.dylib", root);
    snprintf(dir, sizeof(dir), "%s/a/b/c", root);
    assert(!path_exists(dir));
    mkdir_parents(deep);
    assert(is_real_dir(dir));
    /* 幂等：已存在的层级不报错 */
    mkdir_parents(deep);
    assert(is_real_dir(dir));
    /* 根目录与无父目录的路径不得越界 */
    mkdir_parents("/");
    mkdir_parents("relative.dylib");
    remove_tree(root);
}

int main(void)
{
    test_bridge_mirrors_data_resources();
    test_bridge_retargets_on_origin_change();
    test_bridge_mirror_ancestors();
    test_bridge_rebuilds_v1_marker();
    test_bridge_over_budget_skips();
    test_bridge_keeps_foreign_links();
    test_bridge_ancestor_budget_is_independent();
    test_mkdir_parents();
    fprintf(stdout, "boxdylib-bridge: all tests passed\n");
    return 0;
}
