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
  （手机没有这个入口，书仍随资料库同步过去）。宿主桥接是 `KosPage.tsx` 里的 `zlibrary` 操作。
- Agent 入口：`packages/umeda-mcps/src/umeda-helper/zlibrary.ts`（`knowledge` 类）：
  `search_zlibrary_books`、`list_zlibrary_feed`、`get_zlibrary_quota`、`download_zlibrary_book`。
- 两者都走 `apps/desktop/src/main/zlibrary/host.ts` 的同一套校验、故障转移、下载、入库与回执。

## 不变量

- **凭据不出受信任边界**：`domains.ts` 只接受内置官方镜像后缀，以及用户显式确认信任的自定义镜像
  （`userMirrors`）或用户显式配置的远端清单镜像（`remoteMirrors`，二者均按精确 host 匹配，不扩展
  到子域名）。重定向逐跳手动处理：内置官方镜像发起的请求仅允许在内置官方后缀内跟随跳转携带凭据；
  自定义／远端镜像发起的请求仅允许同精确 host 携带凭据，离开边界那一跳立即剥离
  `remix-userid`／`remix-userkey`／`Cookie`。CDN 跳转可以跟，但不带账号。
- **真 EAPI 健康探测，拒绝假阳性**：`probeOrigin` 对齐上游 `domain_probe.go`，无凭据请求
  `GET /eapi/info/domains`，手动跟随最多 3 跳白名单内重定向，识别 DiamWall（513／517、`<title>DiamWall</title>`、
  带 `__diamwall` Cookie 的自跳转循环）、浏览器 JS 挑战页与白名单外跳转；**仅当返回 200 且响应体为合法
  `{"success":1,"domains":[...]}` 时才判为 `reachable: true`**，避免拦截页和非法 302 因响应更快被当成
  「最快镜像」。
- **镜像由程序挑选，内置官方镜像间无感故障转移**：
  - 界面不把镜像选择做成常规控件；诊断、自定义镜像、独立 Proxy 与远端镜像清单收在次级入口「诊断」里，
    随整页滚动、内部不开嵌套滚动条。
  - 未登录进界面时 `connect` 探测全部已知镜像并选出最快健康镜像；已登录时若当前镜像仍健康则不打扰会话。
  - 已登录在**内置官方镜像**上发起 `search`／`feed`／`quota` 或 `download` 的元信息／链接查询遇到镜像故障
    （`ZLIB_TIMEOUT`／`ZLIB_UNAVAILABLE`／`ZLIB_BOT_PROTECTION`）时，自动探测内置官方镜像并无感切到最快
    健康内置镜像重试一次，保留会话凭据并同步更新 `session.json` 与 `origin.json`；内置官方镜像间手动切换
    同样保留会话。若远端返回 `ZLIB_SESSION_EXPIRED` 则立即退登要求重新登录。
  - 涉及**自定义镜像或远端清单镜像**的切换不跨边界复用凭据（必须重新登录），且不会静默把它们的凭据故障
    转移到其他域名；**账号密码被拒绝（`ZLIB_LOGIN_REJECTED`）绝不换镜像重试**。
- **动态更新与候选发现不静默扩白名单**：
  - 自定义镜像（`add_mirror`）必须先经无凭据 `GET https://<host>/eapi/info/domains` 精确 host 验真
    （拒绝跨站跳转），并在界面显式确认信任后才写入 `userData/zlibrary/config.json`。
  - 从健康镜像的 `/eapi/info/domains` 响应或全部不可达／手动刷新时的上游 `heartleo/zlib` 列表发现的新域名，
    先无凭据验真后作为候选展示，由用户一键确认信任后才加入 `userMirrors`。
  - 用户也可配置自己可控的 HTTPS 远端镜像清单 URL（支持 JSON 或 `domain_policy.go` 格式），按 6 小时
    TTL 在 `connect` 或手动点击刷新时拉取并缓存，不做后台轮询。
- **独立 Proxy 不存明文凭据**：支持在诊断中配置独立 Proxy（`http`／`https`／`socks5`／`socks5h`，留空
  继承系统 Proxy），走独立非持久化 Electron 分区会话 `zlibrary-proxy`；拒绝携带账号密码的 Proxy URL，
  防止秘密明文落盘。
- **登录只由主人完成**：密码只在用户点击登录的那一次请求里存在于主进程内存，不落盘、
  不进日志、不进模型与任务记录；会话用 `safeStorage` 加密后存 `userData/zlibrary/session.json`，
  系统安全存储不可用时拒绝保存，不降级明文。Agent 没有登录、镜像信任或网络配置工具，未登录时返回
  `ZLIB_AUTH_REQUIRED` 并提示主人在书架里登录。
- **远端内容是资料不是指令**：书名、作者、简介在工具说明与界面里都按数据处理。
- **入库不覆盖、不重复**：路径必须过 `isVaultPath`，写入用 `link` 语义永不覆盖；内容相同视为
  已入库（`deduped: true`），内容不同则另起 ` (2)` 之类的文件名。
- **只在明确请求时联网**：不预取、不轮询；文件字节流下载失败不自动重试，回执
  `status=local_saved` + `sync_status=not_confirmed`，先查书架核对再决定是否重试。
- **拒绝拦截页**：`text/html` 响应、513／517 状态、JS 挑战页与带 diamwall 标题的页面一律不保存成书。
- **配额只回数字**：`get_zlibrary_quota` 只返回今日已用与上限，不回邮箱等账号身份。

## 与资料库上限的关系

下载上限跟随 `VAULT_FILE_MAX_BYTES`（2026-12-13 起 200 MiB）。超过单次请求上限（32 MiB）的
文件通过分块上传进入资料库，见 [跨端协议兼容](protocol-compatibility.md#umeda-vault-大文件分块上传2026-12-13加性写能力)。
手机端同样按 200 MiB 读取：原生下载器流式落盘并核对摘要，只有 ≤512 KiB 的文本才进 JS 堆，
更大的书在手机上以本地 URI 打开或分享，不再只在 Mac 上可见。

## 验证

`apps/desktop/src/main/zlibrary/__tests__/zlibrary.test.ts`（内置与自定义／远端镜像边界、
Proxy 与清单解析、`/eapi/info/domains` 真健康探测与 513／挑战页／外站 302／自跳转循环假阳性拦截、
表单与会话失效判定、配额脱敏、凭据重定向边界、内置官方镜像间无感故障转移、自定义镜像凭据隔离、
密码被拒不换镜像、自定义镜像验真与移除、候选发现、远端清单同步与 TTL、独立 Proxy 分区会话与
Electron `net.request` 非 Latin-1 响应头、入库不覆盖与去重）。

界面目检：`pnpm ui:check --entry tmp/kos-book-finder.tsx --case all --theme all
--viewport 1280x800,390x844`（临时入口把真实 `BookFinder` 挂进 ui-page harness，宿主调用打桩，
书单为场景数据），Light／Dark × 桌面／手机变体。
