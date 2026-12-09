# Folio API 契约

除 `/healthz`（本地直连探活）与精确声明的图标文件外，所有 `/folio/` 路径均受 ServerPortal 设备认证保护。写请求同时校验本地回环与受信任 HTTPS `Origin`（由 `FOLIO_ORIGINS` 声明）。

## 1. 书库与书籍管理

| 方法与路径 | 职责 | 关键参数与行为 |
| --- | --- | --- |
| `GET /healthz` | 本地健康检查 | 校验 SQLite 连通性 |
| `GET /folio/healthz` | 前缀健康检查 | 经认证入口校验服务可用性 |
| `GET /folio/api/library` | 书库概览 | 支持 `?scope=normal\|hidden`（默认 `normal`）；返回当前模式下的藏书列表（含 `tocCount`、分卷数 `volumeCount`、实际章节数 `chapterCount`、精细阅读进度 `progressExact` 与在读分卷 `currentVolumeTitle`/`currentVolumePercent`，完整目录树由单书详情按需返回）、书签、划线批注 `highlights`、自由笔记 `bookNotes`（整书总结与章节随笔）、近 7 天阅读统计、年度目标、标签列表、系列汇总、状态统计及今日/本周阅读时长；保持 `Cache-Control: no-store`（不落浏览器磁盘缓存）并提供弱 `ETag` / `If-None-Match` 条件 `304` 校验 |
| `GET /folio/api/books` | 查询书籍 | 支持 `?scope=normal\|hidden`；`q` 支持书名、作者和系列的文字匹配，以及书名的拼音匹配；另支持 `status`、`format`、`tag`、`series`、`trashed`、`sort`、`limit`/`offset` |
| `GET /folio/api/books/{id}` | 书籍详情 | 支持 `?scope=normal\|hidden` 作用域校验（跨模式返回 404）；返回完整元数据、标签、增强目录树 `toc`（含层级 `depth`、节点分类 `kind`、`wordCount`、`chapterCount` 与分卷扉页插图 `coverEntry`）、分卷/章节统计、最新阅读进度、书签、划线批注 `highlights` 与自由笔记 `bookNotes` |
| `PATCH /folio/api/books/{id}` | 更新元数据与状态 | 支持 `?scope=normal\|hidden` 校验；修改书名、作者、系列、卷号、出版信息、简介、标签、`shelfStatus`、`hidden`，保持原件字节不变；将 `shelfStatus` 设为 `unread` 时同步清除该书的 `reading_progress`（保留书签、划线批注与累计阅读时长），设为 `archived` 时保留阅读进度 |
| `POST /folio/api/books/{id}/reindex-toc` | 重刷目录与 PDF 索引 | 支持 `?scope=normal\|hidden` 校验；从不可变原件只读重新解析目录层级、分卷扉页插图与字数/章数统计；对 PDF 同步刷新页数、非自定义内嵌封面（`cover_source != 'custom'`）与逐页 `book_chapters` / FTS5 全文索引；保留原件、自定义封面、元数据编辑、进度、书签与划线 |
| `POST /folio/api/books/{id}/cover` | 替换封面 | 支持 `?scope=normal\|hidden` 校验；接收 `multipart/form-data` 图片并规范化缩放为安全 JPEG 存入 `derived/`，置 `cover_source='custom'` 并刷新调色板 |
| `DELETE /folio/api/books/{id}` | 移入回收站 | 支持 `?scope=normal\|hidden` 校验；写入 `trashed_at`，保留原件、进度、书签与划线 |
| `POST /folio/api/books/{id}/restore` | 恢复书籍 | 支持 `?scope=normal\|hidden` 校验；清空 `trashed_at` |
| `POST /folio/api/books/purge` | 永久删除 | 支持 `?scope=normal\|hidden` 校验；明确确认后删除回收站条目，并清理无其他引用的原件与封面派生 |

搜索书名时，可输入全拼、首字母或混合写法（如用 `sanguoyanyi`、`sgyy`、`sanguoyy` 查找《三国演义》），支持从书名中间开始匹配。拼音忽略大小写、空格和分音符 `'`，支持多音字及 `ü` 的 `v`、`u` 写法。藏书列表在书籍对象中提供从当前书名生成的可选字段 `titlePinyin`，供顶部搜索框和系列选书弹窗即时筛选。书籍搜索只读取藏书元数据。

## 2. 原件流式读取与章节拉取

| 方法与路径 | 职责 | 关键行为 |
| --- | --- | --- |
| `GET \| HEAD /folio/api/books/{id}/file` | 流式读取原件 | 供非 EPUB 原件（PDF / MOBI / AZW3）及本地下载使用；完整支持 `Range`、`ETag` 与 `Content-Length`；附带匹配 `?v=<sha前缀>` 时返回不可变缓存，无版本参数时返回 `private, no-cache` |
| `GET /folio/api/books/{id}/epub/init` | EPUB 按需启动包 | 接受可选 `?v=<sha前缀>&chapter=<章节索引>`；单次返回归档条目大小清单 `entries`、内联元文件（`container.xml`、OPF、NAV/NCX、加密清单、显示配置、小体积 CSS 与目标起始章节文本）及加密路径列表 `encrypted`；匹配 `?v=` 时返回不可变缓存 |
| `GET \| HEAD /folio/api/books/{id}/epub/entry/{path}` | EPUB 单条目按需读取 | 只读提取原件 ZIP 内单个章节 XHTML、样式、图片或字体；支持 `ETag` / `If-None-Match` 与匹配 `?v=<sha前缀>` 的不可变缓存，并按内容类型自动启用 HTTP gzip 压缩 |
| `GET /folio/api/books/{id}/download` | 下载原件 | 附带原始文件名与 `Content-Disposition: attachment`，返回未改写字节 |
| `GET /folio/api/books/{id}/cover` | 读取封面 | 返回归一化后的 JPEG 封面缩略图 |
| `GET /folio/api/books/{id}/chapters` | 读取全部章节 | 返回 TXT/MD 解析后的全部章节标题与分段正文 |
| `GET /folio/api/books/{id}/chapters/{index}` | 读取单章 | 返回指定章节的 UTF-8 标题与分段正文 |

## 3. 阅读进度、书签、划线批注、全文检索与统计

| 方法与路径 | 职责 | 关键行为 |
| --- | --- | --- |
| `PUT /folio/api/books/{id}/progress` | 同步阅读进度 | 传入 `locator`/`cfi`、`chapterIndex`、`chapterTitle`、`percent`（支持小数精度如 `12.4`，同时在响应返回取整 `progressPercent` 与精确值 `progressExact` 以及实时 `currentVolumeTitle`/`currentVolumePercent`）、`deviceLabel`；校验时间戳防止旧端覆盖 |
| `POST /folio/api/books/{id}/bookmarks` | 添加书签 | 传入 `locator`/`cfi`、`chapterIndex`、`chapterTitle`、`pageNumber`、`sectionPage`、`excerpt`、`percent` |
| `DELETE /folio/api/books/{id}/bookmarks/{bid}` | 删除书签 | 移除指定书签 |
| `POST /folio/api/books/{id}/highlights` | 新增或更新划线 | 传入 `chapterIndex`、`cfi`（支持 EPUB CFI 或 PDF 归一化矩形定位 `pdf:p=<页>;r=...`）、`chapterTitle`、`pageNumber`、`percent`、`text`、`note`、`color`（`yellow`/`green`/`blue`/`pink`/`purple`/`red`）、`style`（`highlight`/`underline`/`squiggly`）、`tags`、`pinned`（同书同 `cfi` 原地更新） |
| `PATCH /folio/api/books/{id}/highlights/{hid}` | 修改划线与笔记 | 按可选字段局部更新指定划线的 `note`、`color`、`style`、`tags`、`pinned` 并返回最新记录 |
| `DELETE /folio/api/books/{id}/highlights/{hid}` | 删除划线 | 移除指定划线批注 |
| `POST /folio/api/books/{id}/notes` | 新增自由笔记 | 传入 `kind`（`book` 整书总结 / `chapter` 章节随笔）、`chapterIndex`、`chapterTitle`、`title`、`content`（支持 Markdown）、`tags`、`pinned` |
| `PATCH /folio/api/books/{id}/notes/{nid}` | 修改自由笔记 | 按可选字段局部更新指定自由笔记的 `title`、`content`、`chapterIndex`、`chapterTitle`、`tags`、`pinned` |
| `DELETE /folio/api/books/{id}/notes/{nid}` | 删除自由笔记 | 移除指定自由笔记 |
| `GET /folio/api/books/{id}/search?q=...` | 书内全文检索 | 返回命中列表（`chapterIndex`、`chapterTitle`、`snippet`）；支持可选 `fromChapter` 与 `toChapter`（闭区间章节范围，用于按分卷或仅已读防剧透检索）；`>=3` 字符且 `indexStatus='ready'` 时走 FTS5 trigram，短词或索引构建中自动回退 `book_chapters` `LIKE` 检索 |
| `POST /folio/api/stats/sessions` | 上报阅读时长 | 支持 `?scope=normal\|hidden`；按会话 UUID 幂等更新 `activeSeconds` 与完读标记，并返回对应模式的最新近 7 天统计 |
| `GET /folio/api/stats?range=7d\|30d\|all` | 获取阅读统计 | 支持 `?scope=normal\|hidden`；返回对应模式的按日分布、年度目标、已读书籍数与累计时长 |
| `PUT /folio/api/settings/goal` | 设置年度目标 | 更新 `kv_settings` 中的 `annual_goal`（1–365 本） |

## 4. 分片断点续传

| 方法与路径 | 职责 | 关键行为 |
| --- | --- | --- |
| `GET /folio/api/uploads` | 查询未完成上传 | 支持 `?scope=normal\|hidden` 过滤；返回服务端持久偏移 `uploadedOffset` 与目标 `scope` |
| `POST /folio/api/uploads` | 初始化上传 | 校验完整 `sha256`、`filename`、`totalSize` 及可选 `scope`（查询参数或 JSON 体，默认 `normal`）；若全库已存在同字节原件直接返回既有书籍及 `existingHidden`、`trashed`，不改写其可见性与回收站状态 |
| `PATCH /folio/api/uploads/{id}` | 上传分片 | 单片上限 32 MiB，落盘 `fsync` 后返回最新权威偏移 |
| `POST /folio/api/uploads/{id}/complete` | 提交入库 / 原地替换 | 校验总大小与服务端 SHA-256，移入 `originals/` 并同步写入元数据、封面、章节文本与可见性（按上传任务的 `scope` 写入 `hidden`）；命中全库去重时同样返回 `existingHidden` 与 `trashed` 且保留原书状态；中小体量书籍同步构建 FTS5 索引，大体积书籍（章节文本 `> 512 KiB`）立即入库并由后台队列分批构建 FTS5 索引（`indexStatus='indexing' -> 'ready'`）；可选 JSON 请求体传入 `replaceBookId`、`preserveCustomCover`、`preserveTags` 以原地升级既有书籍原件（保留 `book_id`、`hidden`、书架状态、阅读进度、书签、划线与阅读时长统计，并清理无其他引用的旧原件与旧封面） |
| `DELETE /folio/api/uploads/{id}` | 丢弃未完成上传 | 支持 `?scope=normal\|hidden` 校验；清理暂存分片与上传记录，不影响已入库原件 |
