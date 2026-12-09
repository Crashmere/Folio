# Folio 架构与数据设计

## 1. 整体定位与技术选型

Folio 采用 **Go 1.24 + 嵌入式 React 19 前端**编译为单个静态 Linux amd64 二进制，沿用 `Lilt` 与 `Curio` 的单机架构与运维体系：

- **服务端**：Go 标准库 HTTP 服务 + `modernc.org/sqlite`（无 CGo 依赖），负责原件托管、元数据与章节提取、封面派生、FTS5 全文检索、阅读状态持久化与断点续传。
- **前端**：React 19 + TypeScript + Vite，编译产物通过 `go:embed` 嵌入二进制。流式电子书（EPUB / MOBI / AZW3）使用 `foliate-js` 渲染，版式文档（PDF）使用 `pdf.js` 渲染，TXT / Markdown 使用自研章节阅读器。

---

## 2. 格式支持与处理边界

阅读排版与渲染全部在浏览器端完成，服务端只负责入库解析、索引构建与原件分发。

| 格式 | 前端阅读引擎 | 服务端入库解析 | 核心边界 |
| --- | --- | --- | --- |
| **EPUB** | `foliate-js` | 解析 OPF/NAV/NCX（兼容 `<li><span>卷名</span><ol>` 分组、单根包装解包、共享 spine 与分卷扉页插图提取）生成增强目录树、分卷/章数与字数统计、章节纯文本及封面；阅读时由后端只读 ZIP LRU 缓存提供 `/epub/init` 单次启动包与 `/epub/entry/{path}` 按需资源直链 | 支持分页与连续滚动、自定义字体/字号/行高/主题、分卷目录树与分卷进度条、按章预取与全书/分卷/防剧透 FTS5 检索直达，避免公网打开整本下载 |
| **MOBI / AZW3** | `foliate-js` | 入库时提取元数据、封面与可读文本写入章节表与 FTS5 索引 | 由 `foliate-js` 原生解析，不在 `nas` 维护 Calibre 转码环境 |
| **TXT / Markdown** | 自研轻量章节阅读器 | 统一检测编码（UTF-8 / GB18030）并区分分卷标题（如 `第X卷`/`卷一`/Markdown `#`）与章节标题（`第X章`/Markdown `##`），生成两级分卷目录树并存入 `book_chapters` | 服务端预切分章节，前端按需拉取单章，避免大体积文本一次性载入卡顿 |
| **PDF** | `pdf.js` 5.x（内嵌 worker、`cmaps`、`standard_fonts`、`wasm`、`iccs`） | 纯 Go `pdfcpu` 解析页数、元数据与层级书签目录树；调用 `poppler-utils` + `poppler-data`（`pdftoppm` / `pdftotext` / `pdfinfo`）渲染首页 JPEG 封面并提取逐页文本写入 `book_chapters` 与 FTS5（纯扫描版自动跳过文本索引，加密 PDF 保留入库与浏览器端解锁） | 支持连续滚动 / 适应宽度 / 适应整页 / 双页视图（封面独立）、自动白边裁剪、页面旋转、原色 / 护眼柔光 / 夜间反色滤镜、底部缩略图条、TextLayer 划词高亮批注、书签与安全跳转、HTTP `Range` 分片加载与浏览器端全文检索兜底 |

> **原件不可变原则**：所有上传电子书按完整 SHA-256 存入 `data/originals/`，保留原始字节。修改书名、作者、标签或替换封面仅更新 `folio.sqlite` 与 `data/derived/`，绝不改写原件。

---

## 3. 目录与存储布局

本地源码仓库位于 `~/ali/Folio`，`nas` 运行目录位于 `/opt/folio/`：

| `nas` 路径 | 属主与权限 | 用途与备份范围 |
| --- | --- | --- |
| `/opt/folio/bin/folio` | `root:root` `0755` | 静态主程序（内嵌 `web/dist`） |
| `/opt/folio/config/` | `root:folio` `0750` | `env`、systemd 单元源、`nginx-location.conf`、`portal.json` |
| `/opt/folio/data/folio.sqlite` | `folio:folio` `0700` | 单一 WAL 模式数据库，纳入 `server-recovery` 全量备份 |
| `/opt/folio/data/originals/` | `folio:folio` `0700` | 按 SHA-256 前缀分桶存放的电子书原件，纳入全量备份 |
| `/opt/folio/data/uploads/` | `folio:folio` `0700` | 断点续传分片暂存，纳入全量备份 |
| `/opt/folio/data/derived/` | `folio:folio` `0700` | 提取或自定义生成的 JPEG 封面缩略图，可从原件再生 |

---

## 4. SQLite 数据库设计（`folio.sqlite`）

启动时强制启用 `PRAGMA journal_mode = WAL;` 与 `PRAGMA foreign_keys = ON;`。

### 4.1 核心业务表

| 表名 | 关键字段与约束 | 说明 |
| --- | --- | --- |
| `books` | `id TEXT PK`, `sha256 TEXT UNIQUE NOT NULL`, `format TEXT NOT NULL`, `original_filename TEXT NOT NULL`, `file_size INTEGER NOT NULL`, `title TEXT NOT NULL`, `author TEXT NOT NULL`, `series TEXT`, `series_index REAL`, `publisher TEXT`, `published_date TEXT`, `language TEXT`, `description TEXT`, `shelf_status TEXT NOT NULL DEFAULT 'unread'`, `cover_source TEXT NOT NULL DEFAULT 'none'`, `cover_path TEXT`, `page_count INTEGER DEFAULT 0`, `word_count INTEGER DEFAULT 0`, `volume_count INTEGER NOT NULL DEFAULT 0`, `chapter_count INTEGER NOT NULL DEFAULT 0`, `toc_json TEXT NOT NULL DEFAULT '[]'`, `index_status TEXT NOT NULL DEFAULT 'pending'`, `index_error TEXT`, `hidden INTEGER NOT NULL DEFAULT 0`, `trashed_at TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` | `format` 限定 `epub`/`pdf`/`mobi`/`azw3`/`txt`/`md`；`shelf_status` 限定 `unread`/`reading`/`finished`/`archived`；`volume_count` / `chapter_count` 缓存分卷数与叶章数；`toc_json` 存储含 `depth`、`kind`、`wordCount`、`chapterCount`、`coverEntry` 的结构化目录树；`hidden` 区分普通模式（`0`）与隐藏模式（`1`）；`trashed_at` 非空表示在回收站 |
| `tags` | `id TEXT PK`, `name TEXT UNIQUE NOT NULL`, `created_at TEXT NOT NULL` | 书库标签 |
| `book_tags` | `book_id TEXT`, `tag_id TEXT`, `PRIMARY KEY(book_id, tag_id)` | 书籍与标签关联，级联删除 |
| `reading_progress` | `book_id TEXT PK`, `locator TEXT NOT NULL`, `chapter_index INTEGER DEFAULT 0`, `chapter_title TEXT`, `percent REAL NOT NULL DEFAULT 0`, `device_label TEXT`, `updated_at TEXT NOT NULL` | 每本书一条最新进度（EPUB/MOBI 存 CFI，PDF 存 `pdf:p=<页>;y=<纵向比例>`，TXT 存章节号与滚动比例） |
| `bookmarks` | `id TEXT PK`, `book_id TEXT NOT NULL`, `chapter_index INTEGER DEFAULT 0`, `section_page INTEGER`, `page_number INTEGER`, `cfi TEXT`, `locator TEXT NOT NULL`, `chapter_title TEXT`, `excerpt TEXT`, `percent INTEGER DEFAULT 0`, `created_at TEXT NOT NULL` | 书签与位置摘录 |
| `highlights` | `id TEXT PK`, `book_id TEXT NOT NULL`, `chapter_index INTEGER DEFAULT 0`, `cfi TEXT`, `chapter_title TEXT`, `page_number INTEGER DEFAULT 1`, `percent REAL NOT NULL DEFAULT 0`, `text TEXT NOT NULL`, `note TEXT`, `color TEXT NOT NULL DEFAULT 'yellow'`, `style TEXT NOT NULL DEFAULT 'highlight'`, `tags_json TEXT NOT NULL DEFAULT '[]'`, `pinned INTEGER NOT NULL DEFAULT 0`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` | 划线与批注笔记（`cfi` 兼容 EPUB CFI 与 PDF 归一化矩形定位 `pdf:p=<页>;r=...`，解耦 6 色与 `highlight`/`underline`/`squiggly` 三种样式、独立笔记标签、精选星标与精准进度百分比） |
| `book_notes` | `id TEXT PK`, `book_id TEXT NOT NULL`, `kind TEXT NOT NULL DEFAULT 'chapter'`, `chapter_index INTEGER NOT NULL DEFAULT 0`, `chapter_title TEXT NOT NULL DEFAULT ''`, `title TEXT NOT NULL DEFAULT ''`, `content TEXT NOT NULL`, `tags_json TEXT NOT NULL DEFAULT '[]'`, `pinned INTEGER NOT NULL DEFAULT 0`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` | 独立自由读书笔记（`kind='book'` 为整书总结/读后感，`kind='chapter'` 为章节随笔，支持轻量 Markdown 与独立标签，随书籍级联删除） |
| `reading_sessions` | `id TEXT PK`, `book_id TEXT NOT NULL`, `started_at TEXT NOT NULL`, `ended_at TEXT NOT NULL`, `active_seconds INTEGER NOT NULL DEFAULT 0`, `completed INTEGER NOT NULL DEFAULT 0`, `updated_at TEXT NOT NULL` | 客户端按会话 UUID 幂等上报阅读时长，防止重复累加 |
| `uploads` | `id TEXT PK`, `sha256 TEXT NOT NULL`, `filename TEXT NOT NULL`, `format TEXT NOT NULL`, `total_size INTEGER NOT NULL`, `uploaded_offset INTEGER NOT NULL DEFAULT 0`, `status TEXT NOT NULL DEFAULT 'uploading'`, `scope TEXT NOT NULL DEFAULT 'normal'`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` | 持久化分片上传偏移、校验状态与目标可见性模式 |
| `kv_settings` | `key TEXT PK`, `value TEXT NOT NULL`, `updated_at TEXT NOT NULL` | 全局设置（如年度阅读目标 `annual_goal`） |

### 4.2 章节内容与全文检索

- **`book_chapters`**：`id INTEGER PK`, `book_id TEXT NOT NULL`, `chapter_index INTEGER NOT NULL`, `title TEXT NOT NULL`, `content TEXT NOT NULL`。保存按章节切分后的纯文本，供 TXT/MD 阅读器按章拉取与短词兜底检索。
- **`book_fts`**：`CREATE VIRTUAL TABLE book_fts USING fts5(book_id UNINDEXED, chapter_index UNINDEXED, title, content, tokenize='trigram')`。
  - 章节文本总量 `<= 512 KiB` 的书籍在入库事务内同步构建 `book_fts` 并置 `index_status = 'ready'`；超出阈值的大体积书籍先同步提交 `book_chapters` 并置 `index_status = 'indexing'`，由后台单协程按小事务分批写入 `book_fts` 并在完成后切换为 `ready`（进程重启时自动恢复未完成条目）。SQLite WAL 采用单写连接 + 并发只读连接池分离，大书替换、后台 FTS5 构建与 WAL 检查点不阻塞书库与阅读只读请求。
  - 查询词长度 `>= 3` 字符且 `index_status = 'ready'` 时走 `book_fts` 倒排检索。
  - 查询词为 `1～2` 个字符（如短中文词）或后台索引尚未就绪时，服务端自动对该书的 `book_chapters` 退化为 `LIKE '%词%'` 扫描并截取上下文片段。

---

## 5. 多端阅读与共享交互规范

1. **三端布局适配**：
   - **桌面端**：可折叠侧边目录/书签栏 + 单栏或双栏仿真翻页 + 方向键/空格翻页与快捷键唤起书内搜索。
   - **平板（横竖屏）**：横屏支持双页视图，竖屏自动切换单页，适配点击热区与滑动翻页。
   - **手机端**：全屏沉浸阅读（点击中央呼出上下控制栏，左右热区翻页），配置 180×180 不透明 PNG 图标支持添加到 iPhone 主屏幕。
2. **键盘与焦点策略**：启动时全局拦截普通 `Tab` / `Shift+Tab` 控件焦点切换，CSS 移除所有控件的焦点高亮外框；保留文本输入框光标、选区、IME 组合态与 `Ctrl`/`Cmd`/`Alt` 快捷键。
3. **页面连续性**：切换书籍、翻章、增删书签、编辑元数据与同步进度均在单页内原地更新状态，避免整页重载或骨架屏闪烁。
4. **导航隔离**：应用内不提供任何返回 ServerPortal 的按钮或链接。
5. **页面 URL**：书房为 `/folio/`，全部藏书、读书笔记、阅读统计和回收站分别为 `/folio/library`、`/folio/notes`、`/folio/stats` 和 `/folio/trash`，书籍详情为 `/folio/books/<书籍 ID>`（支持 `?tab=toc|notes|bookmarks|file`）。读书笔记支持 `view=books|stream`（按书归档双栏 / 全部笔记流）、`book`、`tag`、`q` 查询参数与跨书检索/导出（Markdown / 纯文本 / JSON）。系列合集已并入 `/folio/library`，支持 `grid`（函套叠册 × 行间书槽）/ `shelf`（实体书脊 × 封面展台）/ `list`（折叠分组 / 单册平铺）三视图及 `scope`、`series`、`q`、`tag`、`status`、`format`、`sort` 查询参数恢复；旧链接 `/folio/series` 与 `/folio/series?name=...` 自动归并到 `/folio/library` 并定位展开对应合集。阅读器沿用全屏覆盖层（支持点击已有高亮原地弹出批注气泡，以及宽屏固定右侧可调宽伴读笔记栏），打开和关闭时保留底层页面 URL。
6. **隐藏模式**：前端仅在内存维护 `normal` / `hidden` 可见性作用域及其已访问作用域的快照与 `ETag`（不写入 URL、`localStorage` 或浏览器磁盘缓存，未进入前不预拉取 `hidden`，刷新固定回归普通模式）。可通过全局 1.5 秒内双击 `q`（兼容阅读器 `foliate-js` iframe）、桌面端长按侧栏 `Folio` 品牌 800ms（展开与收起态均可用）或移动端长按底部导航「书房」800ms 切换；切换回已加载作用域时零等待切回界面并静默条件校验（`304`），同时中止旧详情页未消费的预取请求；进入后顶部展示「隐藏模式」横幅并完全隔离书库列表、搜索、计数、书签、划线、自由笔记、回收站、阅读统计与未完成上传。单书隐藏在书籍详情页操作；上传沿用全局 SHA-256 去重且不改写既有书籍的 `hidden` 或回收站状态。

---

## 6. 分阶段开发路线

1. **阶段一（MVP 可用闭环）**：Go 后端骨架与 React 基础界面，完成分片断点上传、SHA-256 落盘、`EPUB`/`TXT`/`PDF` 解析与基础阅读器、跨设备阅读进度同步、ServerPortal 认证与三入口上线。
2. **阶段二（完整核心能力）**：接入 `MOBI`/`AZW3` 渲染、SQLite FTS5 书内全文检索与直达跳转、书签管理、阅读时长统计面板、书籍元数据与封面编辑。
3. **阶段三（体验打磨）**：大 PDF 分片加载与缩略图缓存、大 TXT 编码与分章容错、字体/配色主题持久化与手机端手势翻页细节优化。
