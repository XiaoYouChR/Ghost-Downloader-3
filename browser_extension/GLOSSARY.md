# Ghost Downloader Browser Extension

Chromium / Firefox 浏览器扩展。捕获页面中的可下载资源，通过持久连接发送到 Ghost Downloader（桌面端与 Android 端）。

与桌面应用共享 **Resource** 和 **Task Options** 的定义（见根目录 GLOSSARY.md）。

## Language

### 上游依赖

**cat-catch**:
嵌入的第三方开源扩展，提供两个能力面：媒体播放控制，以及按 tab 手动开启的页面工具（录制、缓存捕捉、Deep Search 等）。
不参与 Media Button 的默认路径；MSE Probe 参照 cat-catch 重写为独立实现，只发信号不缓存数据。
_Avoid_: 把 cat-catch 功能与自研 Page Media 系统混为一谈

**Deep Search**:
cat-catch 的页面工具：检查页面脚本处理的数据，找出不以媒体请求形式出现的媒体 URL 和 HLS 密钥。
发现的媒体作为 Resource 进入 Tab Resources。
_Avoid_: 深度嗅探

### 桌面连接

**Desktop Bridge**:
与桌面 Browser Service 的持久连接。支持断线自动重连和离线排队。
离线期间下载请求排入 Task Queue，重连后自动 flush。
_Avoid_: desktop connection、socket

**Pairing**:
Desktop Bridge 建立连接前的授权流程。用户在桌面端确认授权后，扩展获得连接凭证。

**Task Queue**:
扩展侧的离线发送队列。Desktop Bridge 不可达时缓存下载请求，重连后逐条发送。
_Avoid_: 与桌面应用的 Task Queue 混淆，这里是扩展侧的离线缓冲

**Connection State**:
Desktop Bridge 的连接状态：missing\_token、connecting、authenticating、
connected、unauthorized、disconnected。Popup UI 据此显示连接指示器。

**Task Summary**:
桌面推送的任务摘要。扩展不拥有 Task，只拥有 Task Summary 作为任务状态的只读视图。

### 资源捕获

**Resource Bridge**:
资源捕获器。从网络请求捕获可下载资源（开启 Deep Search 时也接收页面脚本发现的资源），
汇总到按标签页隔离的 Tab Resources 并维护会话级请求头快照（让桌面端能复用浏览器的认证凭据下载需要登录的资源；已观测到浏览器出站请求时按实际发出的请求头为准，未观测到出站请求时以所在页面地址作为兜底 Referer），最终转换为桌面可理解的 Task Options。
_Avoid_: resource manager

**Tab Resources**:
单个浏览器标签页内已捕获 Resource 的聚合根，随主框架导航或关闭标签页整块销毁。负责同一标签页内 Master Manifest 子清单归并、Stream Part 标记与 DASH 音视频轨配对。
_Avoid_: resource store、resource map、resource cache

**Resource Kind**:
Resource 所属的类别：视频、音频、PDF、图片、压缩包、文档、表格、其他。
Popup 资源面板按它筛选。媒体文件按它喂的轨道归为视频或音频；Manifest 不是轨道，始终归为视频。
_Avoid_: category、filter type

**Manifest**:
流媒体清单（m3u8、mpd），描述一个流。它可以归属某个视频，但它的字节不进 SourceBuffer，所以永远不是轨道。Master Manifest 包含多个清晰度或音轨变体，捕获到 Master 时其下属子清单合并归属于该 Master。
_Avoid_: playlist、stream URL

**Stream Part**:
流媒体内部组件，包括被 Manifest 引用的媒体分片（.ts、.m4s）、初始化段（#EXT-X-MAP）以及仅含盒头无媒体帧的独立 init 文件。不可单独作为完整视频交付，不参与 DASH 音视频配对，在资源面板底部默认折叠。
_Avoid_: 把 HLS .m4s 分片与 DASH 完整轨道混为一谈

**DASH Track**:
不属于任何流媒体清单、可完整交付的单轨视频或音频文件（如 Bilibili、YouTube、抖音、Instagram 的分轨 .m4s 或 Range 切片 .mp4）。视频轨与同会话音频轨配对后在资源面板合并呈现，支持一键合并发送。
_Avoid_: dash segment（容易与流媒体短分片混淆）

**Thumbnail**:
代表一条视频 Resource 内容的静止画面，优先取自页面已有解码帧，缺失时在打开资源面板进入视口后由 Resource Probe 懒加载截取。
_Avoid_: poster、cover

**Media Label**:
从页面 DOM 中与媒体元素存在明确语义归属的节点提取的内容标题，优先于页面标题用于资源面板展示与生成下载任务 Name；缺失时回退页面标题，不通过启发式猜测文本。
TikTok、Instagram、Facebook 的页面标题不随正在播放的视频变化，这些站点按各自布局读取该视频自身的文案，没有文案时用作者。
_Avoid_: video title、page title（页面标签页标题只是兜底）

**Resource Probe**:
在用户打开弹窗资源面板、视频 Resource 进入视口且缺失 Thumbnail、分辨率或时长时触发的低并发懒加载探测（Manifest 资源在缺失分辨率或时长时触发）。区别于浏览网页期零额外请求的 MSE Probe。
_Avoid_: auto probe、preload preview

### 页面媒体

**Page Media**:
Content script 侧的媒体检测和归因系统。检测页面中正在播放的媒体，将网络 URL
归因到具体的 video 元素，为用户提供下载按钮。由四个协作层组成：
MSE Probe -> Attribution Engine -> Media Button，Resolution Strategy 提供按站点的解析逻辑。
Page Media 与 Resource 不是两条独立路径：Media Button 以本 tab 的 Resource 作为兜底候选，
发送时复用 Resource 的请求头；Page Media 也为 Resource 补充时长、尺寸、编码和 Thumbnail。
Media Button 失败时，Popup 资源面板是用户手动挑选的兜底。

**MSE Probe**:
观察浏览器媒体流内部机制，将事件通过 Attribution Signal 报告给 Attribution Engine。
拦截对象 URL 创建、缓冲区添加、数据追加和网络请求，
以建立"哪个网络请求喂了哪个播放器"的关联。

**Attribution Signal**:
MSE Probe 与 Attribution Engine 之间的跨执行环境通信通道。
两者运行在不同的脚本隔离环境中，Signal 是唯一桥接机制。

**Attribution Engine**:
将网络 URL 归因到播放中的 video 元素。核心数据模型是 Video Session。
使用 Attribution Tier 判断归因置信度，使用 Attribution Ledger 仲裁 URL 所有权争议。

**Video Session**:
Attribution Engine 中一个 video 元素的生命周期追踪单元。
状态：inert -> armed -> ready -> waiting -> resolving -> dispatched / failed / refused。
追踪归因到该视频的所有 URL。
_Avoid_: video tracker、media session

**Attribution Tier**:
归因置信度分级。决定 URL 归属的优先级，从最高置信（缓冲追加确认）
到最低（唯一 session 兜底）。高 tier 可以从低 tier 夺取 URL 所有权。

**MSE Lock**:
URL 的归属已由 MSE 证据确认（典型证据：字节进入了该视频的 SourceBuffer）。
锁定后归属不再转移。
_Avoid_: confirmed、bound

**Clicked Video Match**:
判断一个 URL 是否装着用户点击的那个视频：same / other / unknown。
证据是精确的：页面上的视频 id 与 URL 里的视频 id 相同，或文件时长与该 video 元素的时长相差不超过一帧；文件比该 video 元素长出一秒以上才判为 other。
解析时 Clicked Video Match 优先于 MSE Lock，MSE Lock 优先于捕获时间。
_Avoid_: page video

**Source File**:
SourceBuffer 里正在播放的样本所在的文件，播放器追加的样本字节在该文件里原样出现。
共用同一段音乐的视频，音频可能有多个 Source File。
Source File 已知时直接决定下载内容，优先于 Clicked Video Match 和 MSE Lock。
_Avoid_: content lock、origin file

**Attribution Ledger**:
跨 session 的 URL 所有权账本。仲裁多个 Video Session 争抢同一 URL 的情况
（如预加载场景中多个视频共享相同的 CDN URL）。

**Media Button**:
悬浮在活跃媒体上的下载按钮，支持相对媒体自由拖动并按站点记住位置。点击时请求 Attribution Engine 解析，
获取 Resolution 后发送到 Resource Bridge 转发给桌面。用户可在 Popup 中全局开关。
_Avoid_: Download Button、下载按钮

**Media Button Style**:
Media Button 的全局外观偏好：标准（图标加文字）或精简（仅图标）。对所有网站生效。
_Avoid_: 精简模式、compact mode

**Resolution Strategy**:
按站点分发的下载解析逻辑（YouTube、Instagram/Facebook、generic）。
纯函数，不能回调 Attribution Engine。输出 Resolution。

**Resolution**:
Resolution Strategy 的输出。三种结果：
selection（下载决定）、pending（等待更多信息）、refused（拒绝处理）。

**Selection**:
Resolution 中的下载决定。四种形态：
single（单文件）、stream（流媒体段）、merge（视频+音频合并）、external（交给桌面端外部工具处理）。

### 媒体控制

**Media Bridge**:
媒体播放控制。通过 `content-script.ts` 的 `media_subscribe` 接收页面播放状态推送更新，并通过 `cat-catch` 分发播放控制命令。
Media Snapshot 是单一真相源。

**Media Snapshot**:
当前 tab 的媒体播放状态快照。包含播放列表、当前索引、播放/暂停状态。
消除多数据源的状态分裂。

### 功能开关

**Feature Bridge**:
每个 tab 的功能开关管理。开关分两类：动态注入型（切换后立即生效）
和需要刷新型（切换后需重新加载页面）。持久化到本地存储；加载时与活跃 tab 列表调和。

### Popup 通信

**Popup Protocol**:
Popup 与 background 之间的类型化通信协议。状态同步通过单向 Port 事件流（PopupEvent）推送，用户操作通过扁平的一次性命令（PopupCommand）发送。
_Avoid_: popup API、popup bridge
