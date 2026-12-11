# Umeda Web Clipper

## 桌面：预览后保存到本机 Umeda

打开文章或 X 帖子详情，点工具栏的 Umeda Web Clipper，或按 `Alt+Shift+U`。也可以右键保存选中的文字；在 X 信息流，右键帖子的时间链接可保存那一帖。
扩展先显示标题、来源、抓取类型和可滚动的正文或摘录。仅抓到链接时会明确标注。点「保存到 Umeda」才传给本机应用，取消或直接关闭预览都不会写入。右键会打开独立的预览小窗口；预览底部的「复制以手动导入」仍可用。
X 长文以当前页面是否已经显示正文为准，包括仍使用发布帖地址的阅读页。对同一个发布帖地址重新剪藏正文，会补到之前仅保存链接的记录。
扩展显示 ✓ 才表示本机已入库（或该网页已经存在）。Umeda 用已有的持久队列同步云端，✓ 不代表云端已经同步。成功时不用切回 Umeda，不经过剪贴板。

### 开发版接入（macOS、Chrome 116+、Node.js 22+）

1. 在仓库根目录运行 `node apps/desktop/extensions/umeda-web-clipper/build.mjs`，构建本地正文提取代码。
2. 在 `chrome://extensions` 打开开发者模式，加载本目录（已有 0.1 则重新加载），允许新版的「与本机应用通信」权限。开发扩展尚未发布到商店。
3. 用 `pnpm desktop:whoami --all` 确认目标 Umeda 实例的 `userData` 绝对路径，再注册 Chrome 的本机桥接。扩展 ID 从 Chrome 扩展详情复制：

   ```sh
   node apps/desktop/extensions/umeda-web-clipper/native/install.mjs "/absolute/path/to/Umeda/userData" "扩展 ID"
   ```

4. 每次启动需要接收剪藏的个人 Umeda 开发实例时启用 `UMEDA_WEB_CLIPPER=1`。若要用已确认的 Global 共享资料运行：

   ```sh
   UMEDA_WEB_CLIPPER=1 pnpm restart:desktop:remote --region=global --shared --passive
   ```

Chrome 只允许登记的扩展通过 Native Messaging 连接本机助手；助手只向当前系统用户的私有 Unix socket 发送剪藏，不开 TCP 端口。不使用浏览器云端令牌，不自动启动 Umeda 或后台补传。Umeda 未运行、没有可用默认库或保存未确认时，预览面板会说明原因，仍可点「复制以手动导入」，在「KOS → 收件箱 → 导入网页」粘贴。其他浏览器或系统未接入自动保存时，也可直接在 Umeda 粘贴链接。

扩展只提取用户明确操作的当前页，不读取 Cookie 或其他标签页。普通文章的正文识别复用 [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper/tree/048e5ba7d392b580818da71da97f0eb82d1e9207) 使用的 [Defuddle](https://github.com/kepano/defuddle)（MIT）同步解析。正文保持纯文本，X 长文封面与正文图片、普通文章的正文图片按位置保存为 Markdown HTTPS 外链，不打包图片文件。打开预览或阅读时才匿名加载图片，不传 Cookie 或 Referer；原图站不允许匿名跨域加载、链接失效或离线时仍可阅读正文。已保存的纯文字文章可在同一地址重剪补图。整页无法提取时只保存链接；选区只保存文字，X 选区必须位于同一帖正文。不抓取视频、评论线程或动态网页内容，不绕过登录或付费墙。手动备用入口使用系统剪贴板，留意其中私人内容的跨设备同步。

## iOS：系统分享

在 X、Safari 或其他应用选择「分享 → Umeda」。来件包含一条网页链接时，个人模式会保存链接和随附摘录，不另外联网抓正文。选择默认资料库（个人默认库或唯一库）；若资料库未就绪，来件不确认，可重试。多个库且没有个人默认库时，也可直接在目标资料库粘贴链接。

依赖已包含系统分享扩展的 iOS 安装包；本功能没有改动原生扩展，也未新增 Android 系统分享接收。原生信箱目前为单槽，建议看到保存提示后再分享下一条。Android 可使用资料库内的手动链接导入。

剪藏是带原网页链接的 Markdown 材料，在 KOS 一级「收件箱」和「卡片库」展示为同一份资料；新文件使用托管路径，旧 `10_收件箱/` 仅兼容读取。同一资料库再次导入同一原网页时不会重复创建，X 帖子按帖子 ID 去重；更完整的捕获内容会附在现有正文后，不覆盖手写内容。尚未同步的两个设备若同时创建同一剪藏，仍走正常的资料同步冲突处理。
