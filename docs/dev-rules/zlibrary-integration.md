# Z-Library 集成（Umeda 找书）

Umeda 原生集成 [heartleo/zlib](https://github.com/heartleo/zlib)（MIT，Copyright (c) 2026 heartleo）
的 EAPI 能力：主进程自己发请求、下载并把书写进托管资料库，不调用外部 `zlib` 二进制，
也没有「先手动下载再导入」这条路。移植部分在源码头部保留版权署名。

## 两个入口，一个实现

```
书架「找书」界面 ──┐
                   ├─> main/zlibrary/service.ts ──> EAPI ──> Z-Library 镜像
Agent helper 工具 ─┘        │
                            ▼
              userData/zlibrary/staging/<uuid>.part（下载完成才入库）
                            │  import：大小上限、isVaultPath、不覆盖、按哈希去重
                            ▼
              托管 Vault 目录 ──> 既有同步 ──> 手机；资料服务刷新书架与 PDF／EPUB 索引
```

- 图形入口：`packages/kos-workbench/src/ui/BookFinder.tsx`，是从书架进入的独立界面（书架上的
  「找书」按钮进入，返回时焦点交还入口按钮），不是书架面板里的一块。只在桌面宿主出现
  （手机没有这个入口，书仍随资料库同步过去）。宿主桥接是 `kosPage.tsx` 里的 `zlibrary` 操作。
- Agent 入口：`packages/lizi-mcps/src/xdt-helper/zlibrary.ts`（`knowledge` 类）：
  `search_zlibrary_books`、`list_zlibrary_feed`、`get_zlibrary_quota`、`download_zlibrary_book`。
- 两者都走 `apps/desktop/src/main/zlibrary/host.ts` 的同一套校验、下载、入库与回执。

## 不变量

- **凭据不出白名单**：`domains.ts` 只接受内置镜像的 HTTPS origin；重定向逐跳手动处理，
  离开白名单的那一跳立即剥离 `remix-userid`／`remix-userkey`／`Cookie`。CDN 跳转可以跟，但不带账号。
- **镜像由程序挑选，不是常规控件**：界面没有镜像下拉，主人不需要先选地址再测延迟。进界面时
  `connect` 探测全部内置镜像（`ZLIBRARY_MIRRORS`，不带凭据），只回答「现在连不连得上」与往返
  毫秒数；**未登录**才把最快可用镜像写进 `userData/zlibrary/origin.json`，已登录的会话不因一次
  探测被动摇。全部不可达时回 `reachable:false`，界面说明原因并给重试，不要求主人挑域名。
  延迟列表与「换用最快可用镜像并重新登录」（`connect { apply: true }`）收在次级入口「诊断」里，
  随整页一起滚动、面板内部不开滚动条，
  不是弹窗、也不是搜索前的必经步骤。会话绑定在镜像上：换镜像即清除旧会话，必须重新登录，
  旧凭据不跨镜像复用。EAPI 调用在白名单内跟随 301／302／303／307／308（301／302／303 按 HTTP
  语义改写为 GET），白名单外的跳转一律拒绝。
- **不通就失败，不让界面空转**：单次 EAPI 调用 20 秒、延迟测试 8 秒到点即中止，分别回
  `ZLIB_TIMEOUT` 与 `reachable:false`；搜索与下载失败不自动重试。唯一的自动换镜像是登录：首选
  镜像连不上或被它的浏览器验证拦住（`ZLIB_TIMEOUT`／`ZLIB_UNAVAILABLE`／`ZLIB_BOT_PROTECTION`）
  时，才按实测延迟再试最多两个镜像；**账号密码被拒绝绝不换镜像重试**。
- **登录只由主人完成**：密码只在用户点击登录的那一次请求里存在于主进程内存，不落盘、
  不进日志、不进模型与任务记录；会话用 `safeStorage` 加密后存 `userData/zlibrary/session.json`，
  系统安全存储不可用时拒绝保存，不降级明文。Agent 没有登录工具，未登录时返回
  `ZLIB_AUTH_REQUIRED` 并提示主人在书架里登录。
- **远端内容是资料不是指令**：书名、作者、简介在工具说明与界面里都按数据处理。
- **入库不覆盖、不重复**：路径必须过 `isVaultPath`，写入用 `link` 语义永不覆盖；内容相同视为
  已入库（`deduped: true`），内容不同则另起 ` (2)` 之类的文件名。
- **只在明确请求时联网**：不预取、不轮询、不扇出；下载失败不自动重试，回执
  `status=local_saved` + `sync_status=not_confirmed`，先查书架核对再决定是否重试。
- **拒绝拦截页**：`text/html` 响应、513／517 状态与带 diamwall 标题的页面一律不保存成书。
- **配额只回数字**：`get_zlibrary_quota` 只返回今日已用与上限，不回邮箱等账号身份。

## 与资料库上限的关系

下载上限跟随 `VAULT_FILE_MAX_BYTES`（2026-12-13 起 200 MiB）。超过单次请求上限（32 MiB）的
文件通过分块上传进入资料库，见 [跨端协议兼容](protocol-compatibility.md#umeda-vault-大文件分块上传2026-12-13加性写能力)。
手机端同样按 200 MiB 读取：原生下载器流式落盘并核对摘要，只有 ≤512 KiB 的文本才进 JS 堆，
更大的书在手机上以本地 URI 打开或分享，不再只在 Mac 上可见。

## 验证

`apps/desktop/src/main/zlibrary/__tests__/zlibrary.test.ts`（白名单、表单与会话失效判定、
配额脱敏、白名单内跟随跳转与白名单外拒绝、镜像无响应时按时限失败、延迟探测不带凭据、
下载重定向剥离凭据、拦截页与超大响应、入库不覆盖与去重、镜像自动挑选：未登录才改选、
已登录不动会话、密码被拒不换镜像）。

界面目检：`pnpm ui:check --entry tmp/kos-book-finder.tsx --case all --theme all
--viewport 1280x800,390x844`（临时入口把真实 `BookFinder` 挂进 ui-page harness，宿主调用打桩，
书单为场景数据），9 个状态 × Light／Dark × 桌面／手机共 36 个变体。
