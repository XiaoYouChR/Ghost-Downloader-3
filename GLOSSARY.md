# Ghost Downloader

基于 PySide6 的多协议下载器。桌面端（Windows、macOS、Linux）和 Android 共享同一业务引擎，浏览器扩展捕获资源并发送到应用。

## Language

### 任务

**Task**:
用户可见的下载项。拥有 Name（成品文件的基本名）和 Output Folder（下载目标目录）。
五个状态：WAITING、RUNNING、PAUSED、COMPLETED、FAILED。持久化为 Task Record。
状态只看尚未完成的 Task Step：部分 Step 已完成的 Task 被暂停，仍是 PAUSED。
_Avoid_: download、job；Name 不叫 title 或 filename；Output Folder 不叫 directory

**Saved Tasks**:
应用启动时从上次运行加载的 Task Record。退出时处于 WAITING 或 RUNNING 且可暂停的 Task 在启动时自动继续；PAUSED 和 FAILED 的保持原状。

**Task Files**:
一个 Task 产生的下载文件和分片临时文件。
_Avoid_: 与 Selectable File 混淆

**Name Conflict**:
新 Task 的 Name 在 Output Folder 中已被占用。以磁盘为准：路径上有文件或文件夹即被占用。
处理方式（Choice）有三种：保留两者（新 Task 改用带序号的 Name）、覆盖（旧文件移到回收站；移不了则退回保留两者）、询问（弹出对话框由用户选择）。
占用者是未完成的 Task 时不适用 Choice，总是保留两者。
Name 在 Task 加入时确定，Task Run 不改 Name。
_Avoid_: 重名、duplicate（留给重复链接）

**Placeholder**:
Task 加入时为它将产出的每个最终路径（成品和 Side File）创建的空文件或空文件夹，用来占住 Name。
任一路径被占用即为 Name Conflict。Task 存在期间一直持有，Task 被移除时释放。
_Avoid_: 占位符文件、lock file

**Default Folder**:
用户在设置中指定的基准下载目录，用于 Category 的 `{default}` 模板，并在未开启 "使用上次使用的文件夹" 或尚无记录时作为新 Task 的初始 Output Folder；开启该设置时优先使用上次通过界面成功确认或修改的 Output Folder，修改 Default Folder 后回到新的 Default Folder。
文件夹不存在（如移动硬盘未接入）时保持原样，应用不替用户改动。
_Avoid_: 下载路径、默认目录

**Recent Folders**:
用户最近作为 Output Folder 真正使用过的文件夹列表，供快速选择；只由用户逐条移除，文件夹暂时不存在不影响列表。
Task 加入时、Default Folder 被改为某文件夹时记入。
_Avoid_: 历史路径、memory folders

**Side File**:
随成品一起产出、以成品 Name 为前缀的附属文件——字幕、弹幕、封面、种子文件。
_Avoid_: side product、sidecar；与 Selectable File 混淆

**Part Path**:
最终路径旁存放其未完成数据的 `{最终路径}.ghd`。只有进度记录时是文件，还有中间文件时是文件夹。
成品原地写入 Placeholder。Task 完成后 Part Path 被删除；Task 被移除时 Part Path 总是删除，"删除文件"决定全部输出，包括未完成的。
_Avoid_: Part Folder、work folder、temp、cache、Staging（Staging 指更新下载物）

**Replace**:
新 Task 取得旧 Task Record 的路径时，旧 Task Record 被移除、由新 Task 顶替。只移除记录，不删磁盘。
_Avoid_: merge、overwrite（覆盖指磁盘文件）

**Relink**:
为同一个文件换一个新地址，通常因为原链接失效。保留原有进度继续下载；新链接对应另一种 Task 或文件内容不同时拒绝。只有地址会失效的 Task 提供 Relink。
_Avoid_: 编辑链接、替换任务（与 Replace 混淆）

**Missing**:
已完成 Task 的成品不在磁盘上。原因可能是删除、移走或改名，应用不区分。
Missing 的 Task 仍是 COMPLETED，用户可以移除它，也可以开启自动移除。
_Avoid_: 已删除、文件不存在

**Pausable**:
Task 的可暂停性，派生属性。取决于当前运行 Step 是否支持断点恢复。一旦在 Task Run 中证实支持断点恢复，中途传输异常不降级为不可暂停，也不清空已有进度。
不可暂停的 Task Run 中断（退出、崩溃、断网）后 Task 为 FAILED，不会自动重来；重试从头开始。M3U8 直播除外：中断即录制结束，Task 为 COMPLETED。

**Finish**:
用户结束不可暂停、没有 File Size 的 Task Run，已写入的内容即成品，Task 变为 COMPLETED。界面文案为"停止并定案"。
_Avoid_: stop（指停止执行，不含转为完成）

**Checksum**:
用户为已完成的单文件成品按选定算法算出的校验值。每种算法各存一份，随 Task Record 持久化，重新下载或成品路径变化时清空。
计算 Checksum 不是 Task Run，不改变 Task 状态。
_Avoid_: hash、digest、哈希值

**Task Error**:
任务执行过程中的已知失败——服务器错误、磁盘空间不足、运行时未安装等。Task 有单一错误边界。

**File Size**:
成品在磁盘上的字节数，即未经传输压缩的长度。浏览器报来的大小可能是压缩后的长度，只作初值，以 Task Run 开始时服务器的回答为准；服务器的 Range 若切的是压缩后的字节，它报的总长同样不可信。
_Avoid_: totalBytes、content-length

### 文件选择

**Selectable File**:
多文件 Task 内的一个可勾选下载单元——仓库文件、播放列表视频、多分 P 页面或种子文件。
任何 Task 状态下都允许改变选择；取消选择的文件保留部分进度。
Task 有多于一个 Selectable File 时，成品是以 Name 命名的文件夹；只有一个时，成品就是这个文件本身。
压缩包例外：全部选中时，成品是压缩包本身；部分选中时，成品是以去掉扩展名的 Name 命名的文件夹。
_Avoid_: 与 Task Files 混淆

**Revive**:
已完成的 Task 因新选中的文件或新启用的 Side File 有待下载工作而回到下载状态。仅对 COMPLETED 状态的 Task 生效。

**Trim**:
只下载音视频在指定起止时间内的片段。单文件 Task 启用时 Name 附加起止时间，多文件 Task 启用时对应 Selectable File 的文件名附加起止时间。
_Avoid_: clip、cut、slice、剪辑

### 任务创建

**Task Options**:
用于解析、创建或编辑 Task 的应用层选项。
_Avoid_: payload（仅在原始传输 seam 使用）

**Task Parser**:
FeaturePack 提供的能力，将 Task Options 转为 Task。声明优先级和匹配规则。

**Task Draft**:
用户确认前的未确认任务状态。内含一个或多个 Draft Item，每个 Draft Item 跟踪一条 URL，
处于三个状态之一：Parsing、Resolved（持有 Task）、Failed。Failed 不是终态。
确认时 Resolved 的加入；Failed 的留在 Task Draft，用户关闭才算放弃；Parsing 的在后台继续，失败时退回 Task Draft。
Task 加入失败（如 Output Folder 无法创建）时退回 Task Draft，由用户修改后重新确认。
_Avoid_: pending task、unconfirmed task

**Wrapped Link**:
把另一条可下载链接编码包裹起来的链接：迅雷（thunder）、QQ 旋风（qqdl）、快车（flashget）。解出的链接称 Inner Link。
在任何入口，Wrapped Link 的表现都与直接给出它的 Inner Link 相同；Task 只记 Inner Link。只解一层。
_Avoid_: 加密链接（Base64 不是加密）、专用链、转换

**Info Hash**:
种子内容的标识，写作 40 位十六进制或 32 位 Base32。主动添加时单独给出 Info Hash，表现与只含它的 magnet 链接相同；Task 记 magnet 链接。Passive Capture 不识别。
_Avoid_: 特征码、哈希链接

**Resource**:
浏览器扩展捕获的可下载物。由 Browser Service 转换为 Task Options 进入任务创建流程。
_Avoid_: 与泛义"资源"混淆

**Scheme Association**:
让系统把某个链接协议（magnet、ed2k、ftp 等）交给 Ghost Downloader 打开。协议由 FeaturePack 声明。
Windows、Linux 在运行时注册、用户可开关；macOS、Android 在安装时声明、常驻，只进入"打开方式"候选，不抢默认程序。
_Avoid_: URL 注册、协议注册

**File Association**:
让系统把某类本地文件（.torrent、.m3u8 等）交给 Ghost Downloader 打开，进入任务创建流程。文件类型由 FeaturePack 声明；平台差异同 Scheme Association。
_Avoid_: 文件注册

**Passive Capture**:
用户没有主动添加任务时（目前只有剪贴板），把一条带协议头的链接识别为可下载链接，本地路径不算。由最终负责解析它的 FeaturePack 判断；用户可以按 FeaturePack 关掉。
_Avoid_: 自动识别、协议过滤

**Wake Link**:
浏览器扩展拉起 Ghost Downloader 的 `ghostdownloader://` 链接。launch 打开界面；wake 只让 Browser Service、Aria2 RPC Service 和任务运行起来，不打断用户。
_Avoid_: URL Scheme（会和 Scheme Association 混淆）

### 任务执行

**Task Run**:
Task 在下载循环中的当前执行。一个 Task 同时只有零或一个活跃的 Task Run。
_Avoid_: execution、session

**Seeding**:
已完成的 Task 继续向他人提供其成品。不是 Task Run，不占任务槽，Task 保持 COMPLETED。
用户可随时开关；到达上限或用户关掉后不再自动恢复，否则随应用启动恢复。
_Avoid_: 与 Seed（Pack 同步）混淆；sharing；第六个 Task 状态

**Bootstrap List**:
Pack 从订阅地址拉取、用来发现对等方的列表：BT 的 Tracker 列表，eD2k 的服务器列表和 KAD 节点列表。
由应用拉取并缓存，Pack 自带内置快照，任何时候都有一份可用；刷新只在后台进行，Task 从不等它。
_Avoid_: Source（指更新分发）、节点源、mirror

**Task Step**:
Task 内的一个可执行步骤。一个 Task 可能有一个或多个 Step。
_Avoid_: stage、phase、action

**Overall Progress**:
所有 RUNNING 状态、大小已知的 Task 按字节加权的进度。有 Task 在运行但都不知道大小时，进度不确定；没有 Task 在运行时，不显示进度。
显示在 Dock 图标和任务栏按钮上。
_Avoid_: 任务栏进度、总下载进度

**Subworker**:
HTTP 或 FTP Step 内的一个分片传输单元，负责一个 byte-range 区间。
_Avoid_: worker、thread、chunk

### 用户告知

**Notice**:
一次性的、需要告知用户的事件。发出即完成，不可撤回也不需要消解。视觉送达经由 Popup 或系统通知，用户在设置里二选一，也可以关闭；下载完成的提示音独立开关，关闭视觉送达时仍可单独播放。需要用户处理、或错过就无从查起的 Notice 不自动消失，其余的到时自动消失。
_Avoid_: message、alert、event

**Popup**:
在屏幕右下角堆叠显示的置顶卡片，不抢焦点。承载 Notice、Request 或 Task Popup；同一件事在屏幕上只有一张。
_Avoid_: dialog、toast、alert

**Request**:
等待用户决定的询问，用户决定后消解。同类 Request 同时只有零或一个。
_Avoid_: 与 Notice 混淆（Notice 发出即完成，Request 会被消解）

**Pair Request**:
待决的浏览器配对请求，用户批准或拒绝后消解。
_Avoid_: 配对弹窗

**Clipboard Request**:
剪贴板监听在主窗口不在屏幕上、且用户打开了询问时，询问是否接管链接的 Request。用户关掉询问时不产生此 Request。新识别的链接替换未决的旧请求。
_Avoid_: 剪贴板弹窗

**Task Popup**:
新建任务第一次开始下载时显示其进度的 Popup，拥有自己的任务栏按钮，按钮显示该任务的文件图标，可最小化。用户可以让它通过弹窗显示，或只显示于任务栏。任务完成或失败时，由结果提示原地取代。从弹出到 Task Popup 或结果提示关闭之前，该任务是被跟踪的任务，它完成时不另发 Notice。
_Avoid_: 进度窗口、progress dialog、下载弹窗

**Pair Token**:
Browser Service 与浏览器扩展共享的连接凭证，Pairing 的产物。
_Avoid_: 密钥、密码、token

### 应用角色

**Primary Instance**:
桌面上唯一持有任务和服务的 Ghost Downloader 进程。之后启动的进程把自己的命令行（argv 与工作目录）交给它执行，转达它的回复后退出；没有 Primary Instance 时，由启动的进程或它拉起的进程成为 Primary Instance。
_Avoid_: 主进程、running instance、server

**Command Line Tool**:
放在 PATH 上的 `ghd` 命令，供终端和 AI Agent 控制 Ghost Downloader。由用户在设置中安装和卸载。
_Avoid_: CLI 插件、shell command

**Engine**:
与平台无关的全部服务及其启动、关闭顺序。桌面和 Android 共用同一个 Engine，平台差异在构造时注入。
_Avoid_: core、backend；不指 Android 的 Bridge

**Bridge**:
Android 上 Kotlin 与 Engine 之间的适配层：把 JVM 调用送进 Engine，把状态推给界面。
_Avoid_: Engine（Bridge 不拥有服务）

**Task Service**:
拥有用户可见任务工作流的唯一公共入口。
_Avoid_: 直接操作 Task 的状态转换

**Feature Service**:
拥有 pack 发现、parser 优先级分派和 pack 生命周期。将 Task Options 分派到匹配的 Parser。

**FeaturePack**:
全栈垂直切片——从 parser 到 card 自包含。可提供 task parser、card、file type、binary runtime、page 或 setting group。
_Avoid_: module、extension

**Binary Runtime**:
FeaturePack 可探测、安装和卸载的外部可执行文件家族。安装由 Binary Runtime 自己完成，不是 Task。
_Avoid_: 安装任务

**Install Folder**:
用户为一个 Binary Runtime 选定的文件夹。应用不独占它：安装只覆盖该 Runtime 自己的文件，卸载只删除这些文件，其他内容不动。
_Avoid_: 运行时目录、安装路径

**Browser Service**:
浏览器扩展的协议适配器：接收扩展消息，翻译为 Task Service 动词，返回结果。

**Aria2 RPC Service**:
aria2 JSON-RPC 的最小兼容协议适配器，只接收网页和脚本投递的任务并提供必要的只读握手，不提供任务查询与控制。行为以 aria2 原始实现为准。
_Avoid_: aria2 服务（Ghost 不运行 aria2）；监听端口的是它的 Port Listener

**Port Listener**:
在本机回环地址的端口上按配置监听、并拥有全部连接的应用 actor。Browser Service 和 Aria2 RPC Service 各有一个。
_Avoid_: Loopback Server、socket server

**Listen State**:
Port Listener 是否在监听的唯一事实：关闭、监听中、失败（附原因）。
_Avoid_: 用绑定端口或任务句柄推断是否在监听

**Clipboard Listener**:
剪贴板监听器。监控剪贴板变化，把其中符合 Passive Capture 的链接通知出去。

**Notifier**:
桌面端用户告知的统一入口。负责按用户设置派发 Notice、跟踪新建任务的 Task Popup 并在结束时原地替换为结果提示，以及在主窗口不在屏幕上时以 Popup 承载 Request。

**Category**:
下载分类和目标目录规则。将文件扩展名匹配到分类并解析下载目录。
任务未指定分类时按扩展名自动匹配；未分类指用户明确不分类，或自动匹配不到任何分类。
_Avoid_: group、tag、type

**Coroutine Runner**:
运行异步工作并桥接回 UI 线程的应用 actor。

**Download Speed Limit**:
全局下载速率上限，由是否启用和记住的速率组成。关掉启用时速率仍保留。
_Avoid_: 上传限速、某个协议自己的最大速度

**Speed Meter**:
全局下载速度监视器。按 Download Speed Limit 决定任务是否等待。

**Signal Bus**:
进程级事件总线。只承载跨模块的应用级事件，不承载任务或业务信号。

**Client**:
带可选 TLS 指纹模拟的 HTTP 客户端。

**Plan**:
"所有任务完成后做 X" 的意图：关机、重启、睡眠、退出程序或打开文件。

**Settings**:
应用级用户配置。
_Avoid_: options（options 是每个 Task 的输入，不是应用配置）

### 应用更新

**App Dir**:
正在使用的安装目录。
_Avoid_: install dir、program folder

**Portable Folder**:
App Dir 内名为 `GhostDownloader` 的目录。Portable 模式下数据住在这里。
_Avoid_: 单独说 GhostDownloader 文件夹

**Data Folder**:
应用数据所在的文件夹。Portable 模式下就是 Portable Folder，否则是系统用户数据目录下的 `GhostDownloader`。Data Folder 内的路径随它一起搬迁。
_Avoid_: APP_DATA_DIR、数据目录、AppData

**Seed Features**:
App Dir 内 `features/` 目录。只读的出厂默认 Pack 集合，运行时不修改。
_Avoid_: factory packs、bundled packs

**Features Dir**:
Data Folder 内 `features/` 目录。可变的 Pack 运行时目录。
_Avoid_: 与 Seed Features 混淆

**Seed**:
启动时按版本号将 Seed Features 同步到 Features Dir。版本低于种子的 Pack 被覆盖，高于或等于种子的保留。
_Avoid_: copy、sync、migrate

**Uninstaller**:
Inno Setup 写在 App Dir 里的卸载程序与日志。
_Avoid_: setup、installer

**Patch**:
一份应用增量文件：桌面端按目录生成，Android 按安装包生成。
_Avoid_: delta、diff

**Staging**:
更新下载物的落地目录。
_Avoid_: cache、temp

**New Dir**:
App Dir 旁已经打好的新树。
_Avoid_: dest、out

**Backup Dir**:
App Dir 改名让出后的旧树。
_Avoid_: old、prev

**Updater**:
进程外的更新程序：等应用退出后做 Patch 与 Install。
_Avoid_: helper、installer

**Apply**:
把已就绪的更新交出去：桌面端在退出时暂存 Pack 并启动 Updater，Android 调起系统安装器。
_Avoid_: install、commit

**Install**:
Updater 把 New Dir 换成 App Dir。
_Avoid_: swap、rename、deploy

**Restructure**:
macOS 上 Install 后，Updater 在 `Contents/MacOS/` 为 `Contents/Resources/` 的每个条目创建 symlink。
_Avoid_: relocate、move

### 更新分发

**Origin**:
应用更新与附属二进制的权威托管方。当前是 GitHub。
_Avoid_: source of truth 单独当术语；不叫 primary / 主镜像

**Source**:
客户端竞速拉取更新元数据和资产的一个托管端点。当前集合是 github 与 gitcode。
_Avoid_: Mirror、CDN、channel

**Publish**:
把一个 Pack 的新版本放到 Origin，客户端从此能收到它。只在 Pack 版本号变化时发生，与 App 的发版无关。
_Avoid_: 发版、打包、release（指 App）

### 功能包市场

**Market**:
桌面端发现、安装、管理与更新第三方 FeaturePack 的机制与界面。仅存在于桌面端，不涉及 Android。
_Avoid_: 插件市场、store、extension marketplace

**Registry**:
提供 FeaturePack 目录索引的远端清单地址，包含官方维护的中心 Registry 与用户添加的自定义 Registry。
_Avoid_: Source（指官方更新竞速端点）、Mirror、repository

**Market Features Dir**:
Data Folder 内存放第三方 FeaturePack 的独立运行时目录，与官方 Features Dir 和 Seed Features 物理隔离。
_Avoid_: 与 Features Dir、Seed Features 混淆

### 网络

**Proxy**:
下载连接经过的代理服务器。三种模式：不使用、自动检测系统代理、自定义。
用户最近一次填写的自定义地址独立保存，切换到其他模式再切回时仍在。
_Avoid_: 与 Proxy Site 混淆

**Headers Preset**:
可复用的默认 HTTP 请求头集合。当前选中的一份在新建 Task 时作为初始请求头拷贝进 Task；修改或删除预设不影响已有 Task。
_Avoid_: 默认请求头、header template

**Identity Preset**:
按域名通配规则为请求匹配客户端指纹与 User-Agent 的预设。启用时按主机名自动生效，也可在 Task 选项中显式指定。
_Avoid_: Identity Rule、client preset、UA 规则

### GitHub 加速

**Proxy Site**:
把 GitHub 文件 URL 作为路径前缀转发下载的第三方反向代理。
_Avoid_: Mirror、Source、CDN；不简称「代理」（留给 Proxy）

**Auto Site**:
选站方式之一：每个任务解析时让直连与全部 Proxy Site 竞速，取第一个合格响应。不跨任务记忆胜出者。
_Avoid_: 测速、最快站（不比较全部结果）

### HuggingFace 加速

**Mirror Site**:
完整复刻 HuggingFace 接口的第三方站点，以替换域名的方式访问，如 hf-mirror.com。
_Avoid_: Proxy Site（那是路径前缀转发）、镜像源

**Gated Repo**:
须由用户在 HuggingFace 网页上同意条款并获批后，才能下载其中文件的仓库。
_Avoid_: 私有仓库（那是另一种权限）、受保护仓库

**Access Token**:
用户在 HuggingFace 生成、代表其身份访问 Gated Repo 与私有仓库的凭据。
_Avoid_: 与 Pair Token 混淆；密钥、API Key

## Example dialogue

> **Dev:** "用户按暂停时，我们删除 Task 吗？"
> **Domain expert:** "不。Pause 停止 Task Run。Task Record 和 Task Files 保留。"

> **Dev:** "用户按重新下载时，我们创建新 Task 吗？"
> **Domain expert:** "不。Redownload 停止 Task Run、删除 Task Files、重置同一个 Task、启动新的 Task Run。"
