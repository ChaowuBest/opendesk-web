/*
 * OpenDesk CI Pipeline（脚本式）
 *
 * 触发方式：GitCode PR 或 test ci 评论 → Generic Webhook Trigger Plugin
 * 流程：拉取 main → merge PR 分支 → build → test → 回报结果（含日志）到 GitCode PR
 */

// ── 配置区（按实际修改） ──
def GITCODE_API_BASE = 'https://api.gitcode.com/api/v5'
def NODEJS_HOME      = '/root/.nvm/versions/node/v25.9.0/'

// 使用合并 PR 之前从 main 读取的脚本。只在发送通知时绑定机器人凭据。
def notifyGitCode(String scriptText, String result, String reason = '') {
    withCredentials([string(credentialsId: 'gitcode-ci-bot-token', variable: 'GITCODE_TOKEN')]) {
        if (reason) {
            notifyGitCodeFallback(reason)
            return
        }
        def args = result == 'start' ?
            'comment "⏳ CI 流水线已启动... [查看进度](${BUILD_URL})"' :
            "comment-with-logs ${result}"
        def output = sh(returnStdout: true, script: '#!/usr/bin/env bash\ncd / || exit 1\nset -- ' + args + '\n' + scriptText)
        if (output.contains('[gitcode-notify] PR 评论发布成功')) {
            echo "PR #${env.PR_NUMBER} 评论发布成功 (${result})"
        } else {
            echo "PR #${env.PR_NUMBER} 评论未确认送达 (${result})，请核对机器人权限"
            if (result == 'success') {
                currentBuild.result = 'UNSTABLE'
            }
        }
    }
}

// 检出失败时不能依赖工作区中的通知脚本，它可能缺失或来自上次构建。
def notifyGitCodeFallback(String reason) {
    if (!env.GITCODE_OWNER || !env.GITCODE_REPO || !(env.PR_NUMBER ==~ /[0-9]+/)) {
        echo '缺少仓库或有效的 PR 编号，跳过兜底通知'
        return
    }
    withEnv(["CI_FAILURE_REASON=${reason}"]) {
        sh '''#!/bin/sh
            node --input-type=module -e '
                const { GITCODE_API_BASE, GITCODE_OWNER, GITCODE_REPO, GITCODE_TOKEN,
                        PR_NUMBER, BUILD_NUMBER, BUILD_URL, CI_FAILURE_REASON } = process.env;
                const repo = [GITCODE_OWNER, GITCODE_REPO].map(encodeURIComponent).join("/");
                const url = new URL(`${GITCODE_API_BASE}/repos/${repo}/pulls/${PR_NUMBER}/comments`);
                url.searchParams.set("access_token", GITCODE_TOKEN);
                const body = `❌ CI #${BUILD_NUMBER} 失败：${CI_FAILURE_REASON}。[查看 Jenkins 日志](${BUILD_URL})`;
                const response = await fetch(url, {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ body }), signal: AbortSignal.timeout(10000), redirect: "error"
                }).catch(() => null);
                if (!response?.ok) {
                    console.error("GitCode 兜底通知失败", response?.status ?? "网络错误或超时");
                    process.exitCode = 1;
                }
            '
        '''
    }
}

def withBuildWorkspace(String buildDir, Closure body) {
    try {
        ws(buildDir) {
            if (pwd() != buildDir) {
                error('工作区路径不符合预期，停止构建')
            }
            sh '''
                test "$(pwd -P)" = "$WORKSPACE"
                first_entry=$(find . -mindepth 1 -maxdepth 1 -print -quit)
                test -z "$first_entry"
            '''
            echo "独立工作区 ${buildDir}"
            body()
        }
    } finally {
        // 等 ws 释放后再处理 Jenkins 的同级临时目录，只回收空目录。
        withEnv(["BUILD_TMP=${buildDir}@tmp"]) {
            sh '''
                if [ -d "$BUILD_TMP" ]; then
                    rmdir -- "$BUILD_TMP" || echo "保留未能清理的临时目录 $BUILD_TMP"
                fi
            '''
        }
    }
}

node {
    def base = pwd()
    def buildDir = "${base}@build-${env.BUILD_NUMBER}".toString()
    // 同一任务的构建共享主线缓存。Jenkins 任务须禁止并发构建，启用并发前需为缓存更新加锁。
    def cacheDir = "${base}@main-cache.git".toString()
    def ciLogDir = "${buildDir}/ci-logs"
    def buildResult = 'success'
    def notifyScript = ''
    def checkoutFailure = 'Webhook 的 PR 参数缺失或无效'

    // 评论事件的 object_attributes 描述评论，PR 数据来自 merge_request。
    def noteEnv = []
    if (env.EVENT_KIND == 'note') {
        noteEnv = [
            "PR_NUMBER=${env.NOTE_PR_NUMBER ?: ''}",
            "PR_SOURCE_BRANCH=${env.NOTE_PR_SOURCE_BRANCH ?: ''}",
            "PR_TARGET_BRANCH=${env.NOTE_PR_TARGET_BRANCH ?: ''}",
            "PR_COMMIT_SHA=${env.NOTE_PR_COMMIT_SHA ?: ''}",
            "PR_SOURCE_REPO_URL=${env.NOTE_PR_SOURCE_REPO_URL ?: ''}"
        ]
    }

    // 从 Webhook 注入的 PR_REPO_URL 自动解析 owner/repo
    // PR_REPO_URL 格式：https://gitcode.com/owner/repo.git
    // 也可在 Generic Webhook Trigger 中额外配置 GITCODE_OWNER / GITCODE_REPO 变量
    def repoOwner = env.GITCODE_OWNER ?: ''
    def repoName  = env.GITCODE_REPO  ?: ''
    if ((!repoOwner || !repoName) && env.PR_REPO_URL) {
        def m = (env.PR_REPO_URL =~ /gitcode\.com\/([^\/]+)\/([^\/]+?)(\.git)?$/)
        if (m.find()) {
            repoOwner = repoOwner ?: m.group(1)
            repoName  = repoName  ?: m.group(2)
        }
    }

    withEnv([
        "GITCODE_OWNER=${repoOwner}",
        "GITCODE_REPO=${repoName}",
        "GITCODE_API_BASE=${GITCODE_API_BASE}",
        "CI_LOG_DIR=${ciLogDir}",
        "MAIN_CACHE=${cacheDir}",
        "PATH=${NODEJS_HOME}/bin:${env.PATH}"
    ] + noteEnv) {
        withBuildWorkspace(buildDir) {

            timeout(time: 30, unit: 'MINUTES') {
                timestamps {
                    try {
                        stage('Checkout') {
                            if (!(env.PR_NUMBER ==~ /[1-9][0-9]*/) ||
                                !env.PR_SOURCE_BRANCH?.trim() || !env.PR_TARGET_BRANCH?.trim() ||
                                !(env.PR_COMMIT_SHA ==~ /[0-9a-fA-F]{40}/) ||
                                (env.EVENT_KIND == 'note' && !env.PR_SOURCE_REPO_URL?.trim())) {
                                error(checkoutFailure)
                            }
                            // 缓存只拉取可信 main，要求仓库支持匿名 HTTPS 访问。独立检出沿用 SCM 凭据。
                            checkoutFailure = '主线 Git 缓存更新失败'
                            def remote = scm.userRemoteConfigs[0]
                            withEnv(["SCM_URL=${remote.url}"]) {
                                sh '''#!/usr/bin/env bash
                                    set -euo pipefail
                                    export GIT_TERMINAL_PROMPT=0
                                    test ! -L "$MAIN_CACHE"
                                    if [[ ! -e "$MAIN_CACHE" ]]; then
                                        echo 'Git cache: initialize'
                                        git init --bare --initial-branch=main "$MAIN_CACHE"
                                    else
                                        echo 'Git cache: reuse'
                                    fi
                                    test "$(git --git-dir="$MAIN_CACHE" rev-parse --is-bare-repository)" = true
                                    git --git-dir="$MAIN_CACHE" -c credential.helper= fetch --no-tags --no-auto-gc "$SCM_URL" '+refs/heads/main:refs/heads/main'
                                '''
                            }
                            checkoutFailure = '独立工作区检出或缓存校验失败'
                            checkout([
                                $class: 'GitSCM',
                                branches: scm.branches,
                                userRemoteConfigs: [[
                                    url: remote.url,
                                    credentialsId: remote.credentialsId,
                                    refspec: '+refs/heads/main:refs/remotes/origin/main'
                                ]],
                                extensions: [[
                                    $class: 'CloneOption', reference: cacheDir,
                                    shallow: false, noTags: true, honorRefspec: true
                                ]]
                            ])
                            sh '''
                                test "$(git rev-parse --is-shallow-repository)" = false
                                grep -Fx -- "$MAIN_CACHE/objects" .git/objects/info/alternates
                            '''
                            checkoutFailure = '通知脚本缺失'
                            notifyScript = readFile(file: 'ci/scripts/gitcode-notify.sh', encoding: 'UTF-8')
                            if (!notifyScript.trim()) {
                                error(checkoutFailure)
                            }
                            checkoutFailure = null
                            sh '''
                                git config user.email "ci@jenkins"
                                git config user.name "Jenkins CI"
                            '''
                        }

                        stage('Prepare') {
                            sh '''
                                echo "=== 环境检查 ==="
                                node --version || { echo "错误: node 未找到，请检查 NODEJS_HOME"; exit 1; }
                                npm --version
                                git --version

                                echo ""
                                echo "=== Webhook 变量检查 ==="
                                echo "GITCODE_OWNER   = ${GITCODE_OWNER:-<未设置>}"
                                echo "GITCODE_REPO    = ${GITCODE_REPO:-<未设置>}"
                                echo "PR_NUMBER       = ${PR_NUMBER:-<未设置>}"
                                echo "PR_SOURCE_BRANCH= ${PR_SOURCE_BRANCH:-<未设置>}"
                                echo "PR_TARGET_BRANCH= ${PR_TARGET_BRANCH:-<未设置>}"
                                echo "PR_COMMIT_SHA   = ${PR_COMMIT_SHA:-<未设置>}"
                                echo "PR_REPO_URL     = ${PR_REPO_URL:-<未设置>}"
                                echo "PR_SOURCE_REPO  = ${PR_SOURCE_REPO_URL:-<未设置>}"

                                mkdir -p "${CI_LOG_DIR}"
                            '''
                            notifyGitCode(notifyScript, 'start')
                        }

                        def buildStatus = 'success'
                        def testStatus = 'skipped'

                        stage('Build') {
                            echo "=== Stage: Build ==="

                            try {
                                withCredentials([string(credentialsId: 'gitcode-api-token', variable: 'GIT_FETCH_TOKEN')]) {
                                    sh '''#!/usr/bin/env bash
                                        set +x
                                        set -euo pipefail
                                        echo "PR #${PR_NUMBER}: ${PR_SOURCE_BRANCH} → ${PR_TARGET_BRANCH}"
                                        # 仅为本次 GitCode fetch 提供凭据，避免把令牌存入 .git/config。
                                        export GIT_CONFIG_COUNT=1
                                        export GIT_CONFIG_KEY_0=http.https://gitcode.com/.extraHeader
                                        export GIT_CONFIG_VALUE_0="Authorization: Basic $(printf 'oauth2:%s' "$GIT_FETCH_TOKEN" | base64 -w0)"
                                        git check-ref-format "refs/heads/$PR_TARGET_BRANCH"
                                        git check-ref-format "refs/heads/$PR_SOURCE_BRANCH"
                                        git fetch origin "refs/heads/${PR_TARGET_BRANCH}"
                                        git checkout -B "ci-merge-${PR_NUMBER}" FETCH_HEAD
                                        # 同仓 PR 可使用 origin，其他地址仅接受 GitCode 的 HTTPS owner/repo 格式（可带 .git）。
                                        source_repo="${PR_SOURCE_REPO_URL:-origin}"
                                        if [[ "$source_repo" != origin && ! "$source_repo" =~ ^https://gitcode[.]com/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$ ]]; then
                                            echo "无效的 GitCode 源仓库地址"
                                            exit 1
                                        fi
                                        git fetch "$source_repo" "refs/heads/${PR_SOURCE_BRANCH}"
                                        source_sha=$(git rev-parse FETCH_HEAD)
                                        echo "Test target $(git rev-parse HEAD), source $source_sha"
                                        if [[ "$source_sha" != "$PR_COMMIT_SHA" ]]; then
                                            echo 'PR 源提交已变化，请重新评论 test ci'
                                            exit 1
                                        fi
                                    '''
                                }
                                sh '''#!/usr/bin/env bash
                                    set -euo pipefail
                                    git merge --no-ff "$PR_COMMIT_SHA" \
                                        -m "CI: merge PR #${PR_NUMBER} (${PR_SOURCE_BRANCH}) into ${PR_TARGET_BRANCH}"

                                    rm -rf dist || true
                                    npm install --prefer-offline 2>&1 | tee "${CI_LOG_DIR}/npm-install.log"
                                    # CI 的类型门禁用官方 tsc（本地默认走 tsgo 加速）
                                    OPENDESK_TYPECHECK_ENGINE=tsc npm run build-cli 2>&1 | tee "${CI_LOG_DIR}/build.log"

                                    echo "success" > "${CI_LOG_DIR}/build.status"
                                '''
                                archiveArtifacts artifacts: 'dist/cli/*', allowEmptyArchive: true, fingerprint: true
                            } catch (e) {
                                buildStatus = 'failure'
                                sh 'echo "failure" > "${CI_LOG_DIR}/build.status"'
                                throw e
                            }
                        }

                        stage('Test') {
                            echo "=== Stage: Test ==="

                            if (buildStatus == 'success') {
                                try {
                                    sh '''#!/usr/bin/env bash
                                        set -euo pipefail

                                        {
	                                        echo "=== docs freshness check ==="
	                                        npm run check:docs
	                                        echo ""
	                                        echo "=== builtin plugin ZIP tests ==="
	                                        node --import tsx scripts/run-tests.ts node --import tsx --test \
	                                          --import ./src/tests/test-env.ts \
	                                          src/tests/ut/node/packaging/builtin-plugin-zip.test.ts
	                                        echo ""
	                                        echo "=== LanceDB storage tests (cases needing the native package are skipped on platforms without one) ==="
	                                        node --import tsx scripts/run-tests.ts node --import tsx --test \
	                                          --import ./src/tests/test-env.ts \
	                                          src/tests/ut/node/services/storage/lance-native-available.test.ts \
	                                          src/tests/ut/node/services/storage/lance-dedupe.test.ts \
	                                          src/tests/ut/node/services/storage/lance-backend-behavior.test.ts
	                                        echo ""
	                                        echo "=== unit tests ==="
 	                                        npm run test:unit -- \
 	                                          --json \
 	                                          --outputFile "${CI_LOG_DIR}/jest-unit-results.json"
 	                                    } 2>&1 | tee "${CI_LOG_DIR}/test.log"
                                    '''
                                    testStatus = 'success'
                                    sh 'echo "success" > "${CI_LOG_DIR}/test.status"'
                                } catch (e) {
                                    testStatus = 'failure'
                                    sh 'echo "failure" > "${CI_LOG_DIR}/test.status"'
                                    buildResult = 'failure'
                                    currentBuild.result = 'FAILURE'
                                }
                            } else {
                                testStatus = 'skipped'
                                sh 'echo "skipped" > "${CI_LOG_DIR}/test.status"'
                            }
                        }

                    } catch (err) {
                        buildResult = 'failure'
                        currentBuild.result = 'FAILURE'
                        echo "Pipeline 失败: ${err.getMessage()}"

                    } finally {
                        try {
                            stage('Report') {
                                notifyGitCode(notifyScript, buildResult, checkoutFailure)
                            }
                        } finally {
                            stage('Cleanup') {
                                deleteDir()
                                echo "已清理独立工作区 ${env.WORKSPACE}"
                            }
                        }
                    }
                }
            }

        }
    }
}
