# 职采 · 招聘采集管理后台

面向每日维护企业在聘岗位的团队。上传企业名单即可建立调研和采集任务。任务页显示每家企业的进度、完整性、异常和本批岗位。企业库和岗位库可复核、修订、筛选、导出 Excel。

## 使用 Docker 部署

需要 Docker Engine 和 Docker Compose。根目录已有 `.env` 时沿用现有配置。首次安装可用本机 Node 24 运行 `npm run setup`，也可以只用 Docker。

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/app" -w /app node:24.17.0-bookworm-slim node scripts/setup.mjs
# 在 .env 配置 AI，或从当前终端传入 DEEPSEEK_API_KEY
docker compose up --build -d --wait
docker compose ps
```

打开 [管理后台](http://127.0.0.1:3100)，浏览器登录名为 `admin`，密码见本机 `.env` 的 `ADMIN_PASSWORD`。初始化脚本只在文件不存在时生成随机密码。应用对外只绑定本机端口，PostgreSQL 没有发布端口。若需多人远程使用，在反向代理上启用 HTTPS 并保留原始 Host，限制可访问人员。不要公开 `.env`、容器环境或带凭据的 Compose 配置输出。

```bash
docker compose logs --tail 100 -f app
docker compose up -d --force-recreate app   # 仅在修改部署环境变量后使用
docker compose stop                         # 停止服务并保留数据库
docker compose start
docker compose exec -T db pg_dump -U zhicai -Fc zhicai > zhicai.dump
```

数据保存在 `zhicai-db` 命名卷。备份文件需单独妥善存放。切勿删除卷或直接更换已初始化数据库的 `DB_PASSWORD`。日常升级保留 `.env`，备份数据库后重新构建启动。`GET /health` 仅检测服务和数据库连接。

## 在管理后台调整设置

点击左下角「AI 服务」或打开 [系统设置](http://127.0.0.1:3100/#settings)。保存后不需要重启容器，正在采集的企业沿用启动时的模型和采集上限。任务和 AI 请求的全局并发度在后续分配时生效，不中断正在执行的请求。

1. 选择「DeepSeek 官方」或「自定义 API」。后者使用 Responses API，填写网关提供的 HTTPS 基址（如 `https://gateway.example.com/v1`）或完整的 `/responses` 网址。基址缺少 `/v1` 时系统不会自行添加该路径。请求不跟随重定向，地址中不能含凭据、查询参数和片段。内网网关须由部署人员通过 `RESPONSES_BASE_URL` 预先指定。
2. 输入模型 ID 与对应的 API 密钥。已有密钥不回显，留空即可沿用。地址变更后需重新输入密钥。「联网搜索」对 DeepSeek 启用官方检索，对第三方启用 web_search 工具，请按网关能力选择。
3. 点击「测试连接」会发送一条实际的模型请求，检查 JSON 输出，不验证联网搜索或网站访问权限。测试成功后点「保存 AI 设置」才会切换服务。两套服务分别保留上次保存的模型、推理强度、搜索选项和密钥。请求超时与并发上限由两者共用。
4. 「采集策略」可设置同时采集企业数、同站请求间隔、每个入口的岗位及页数上限、浏览器渲染开关。修改后点「保存采集策略」。每日执行时间和开关仍在「采集概览」。

后台保存的值优先于环境默认值。每组可以独立恢复部署默认值，恢复 AI 默认值会清除后台保存的两套服务配置及密钥。设置存入 PostgreSQL 的 `admin_settings`，后台录入的密钥使用 AES-256-GCM 加密，绑定服务商和地址。默认从 `ADMIN_PASSWORD` 派生加密密钥，亦可在首次保存前单独设置随机的 `SETTINGS_SECRET`。应妥善备份对应部署凭据，变更加密凭据后需重新录入后台密钥。部署环境提供的 API 密钥不会复制到配置表。

### 推理强度和上下文长度

- 使用 [DeepSeek 官方接口](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)时，职采默认关闭思考。可选低、高、最高，分别发送 `low`、`high`、`max` 并启用思考。选择「跟随模型默认」时不指定思考开关和强度。
- [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) 用 `reasoning.effort` 传递所选值。网关和模型的可用档位可能不同，默认随模型，不发送该参数。切换模型后可先测试连接，遇到不支持的档位请选择「跟随模型默认」。
- 自定义 API 的「上下文长度」填写模型支持的总 token 数，例如 `32768`。可填 2048 至 10000000 的整数，留空保留原来的采样与分批上限。程序用 o200k_base 估算指令与输入的 token 数，约 25% 留给推理和回答，并额外预留 64 tokens。必要时缩短调研资料和 HTML 样本、将岗位拆成更小的批次。不同模型分词和工具调用的开销有差异，发生超限可适当调低该值。这个设置只约束本地请求组装，无法扩展供应商的窗口。

## 通过部署环境设置 AI 默认值

**DeepSeek 官方**使用 Chat Completions。默认启用官方搜索，供应商可能对检索和模型分别计费。名称、公开网页片段及岗位摘要会发送给配置的供应商。已提供入口时仍会尝试调研公司。调研、采集和入库分开处理，AI 暂时不可用时已适配的平台和规则仍能运行。

```dotenv
AI_PROVIDER=deepseek
DEEPSEEK_API_KEY=替换为实际密钥
DEEPSEEK_MODEL=deepseek-flash
DEEPSEEK_REASONING_EFFORT=none
AI_SEARCH=true
```

**第三方 Responses API** 支持基址或以 `/responses` 结尾的完整地址。使用 Bearer 认证。连接测试和采集均以消息列表传递 `input`，设置 `stream: true` 和 `store: false`，兼容 New API 的 Codex 渠道。流式响应须收到 `response.completed` 或 `response.done` 才会使用结果。网关直接返回普通 JSON 时也可解析 `output_text` 或 `output[].content[].text`。模型名按网关填写。仅在网关支持内置搜索工具时开启 `RESPONSES_WEB_SEARCH`。

```dotenv
AI_PROVIDER=responses
RESPONSES_BASE_URL=https://gateway.example.com/v1
RESPONSES_API_KEY=替换为网关密钥
RESPONSES_MODEL=deepseek-flash
RESPONSES_REASONING_EFFORT=auto
RESPONSES_CONTEXT_LENGTH=
RESPONSES_WEB_SEARCH=false
```

终端同名密钥优先于 `.env`。后台展示供应商、模型及配置是否齐全，连通性以实际任务日志为准。无搜索工具时，模型可提议候选网址，程序读取网页后再提取信息。对于同名企业、子公司和定制网站，建议同时提供全称和招聘列表入口。

## 操作流程

1. 在「导入企业」下载模板或上传 .xlsx、UTF-8 .csv，也可以粘贴文本。第一列为企业名称，后续列可填写一个或多个公开招聘网址。支持原公司导入模板第一张表的 15 列和 A 列锚定图片。单文件上限 16 MiB，解压上限 80 MiB，建议每批不超过 1 万行。结构错误整批拒绝，名单内相同名称合并入口。

   ```csv
   企业名称,招聘入口,招聘入口2
   腾讯,,
   上海百房客智能科技有限公司,https://www.ncss.cn/student/jobs/V97iiQCeQyHZbJjy1KtEaz/corp.html,
   ```

2. 后台立即返回批次编号。进入「采集任务」查看逐企业日志，点击批次岗位查看本次实际采到的记录。结果按来源提交，其他企业失败不会阻断本批。调研依据在企业详情中。重复导入会合并已有企业并重新调研，移除入口需编辑企业详情。
3. 「部分完成」表示已有可用数据，但部分来源、分页或详情没有确认。可在企业详情编辑**招聘入口**并重新采集，或者在批次中重试失败和部分完成的企业。校招官网、社招官网是资料字段，实际抓取使用招聘入口列表。已移除来源的历史岗位保留，不凭移除操作推断下架。
4. 「采集概览」中开启每日采集并保存时间。默认关闭，时间采用北京时间。覆盖已成功或部分完成过、仍有入口且已启用的企业。每天生成一次批次，过点启动会补当天，未适配成功的企业需手动重试。「立即采集」覆盖所有已启用企业。每家企业同一时刻最多一个采集任务。
5. 在企业库、岗位库查看原文和待复核项。岗位字段的人工修改在重采时保留。导出应用当前筛选条件，包含所有页，可选择排除待复核记录。要导出当前在聘岗位请选「在聘」。批次筛选按当时发现的岗位 ID 关联，导出的是当前修订值。

## 数据口径

- [字段和枚举](src/catalog.ts) 对应上传的两个工作簿，包含 13 个岗位字段、15 个公司字段、20 组一级分类与 113 个二级分类、162 个行业。下拉项和层级关系由前后端共同约束。无可靠依据时留空，待复核项标黄。排除待复核只能过滤已检测出的缺失和冲突，不能保证外部数据真实无误。
- 发布时间取源站，缺失时不以抓取时间替代。日期统一为 `YYYY-MM-DD`，带时区的时间换算到北京日期。省市区按行政区划中唯一匹配的路径补全。没有明确区县时不猜测。工作类型与标题冲突时保留来源类型并提示复核。
- 校招岗位总数按当前已采到且仍在聘的「校招」记录统计为文本，不含实习。部分完成时只反映已知记录。公司图样优先使用上传图片或调研候选，缺少时普通导出使用标黄并批注的非官方简称头像，仍列为待复核。可手动上传 PNG、JPEG、WebP。
- 岗位按企业、来源和外部 ID 匹配，缺少 ID 时使用链接，公告内多岗位使用链接与标题。不同入口的同名岗位保留各自出处。相同内容复用解析结果，未获分类的岗位可重试。记录首次发现、最近在招、来源正文、人工修订和版本历史。
- 详情缺失、采集达到上限、分页异常、已知来源突然清零、原有至少 10 条且数量跌逾一半时，保留未见岗位状态。连续两次可信的完整采集未发现才下架，明确截止时间已过的岗位采到时直接标为下架。源站持续清空或大幅缩减时需人工核查。
- 数据库保留原文，Excel 单元格超过 32767 个字符时仅导出前 32767 字符并标记。岗位导出通过数据库游标分批读取，用容器临时目录生成压缩文件，传输结束即清理。含图片的企业导出建议分批。

## 采集能力与边界

TypeScript、Node 24、Fastify、React、PostgreSQL 16、Cheerio、Playwright Chromium、Sharp、ExcelJS。单个应用容器承载 API、调度器和并发任务，队列用 PostgreSQL 行锁和租约防重。心跳中断超过 3 分钟的任务重新入队，同一任务已提交的来源跳过。数据库表和索引见 [schema.sql](src/schema.sql)。

| 场景 | 处理方式 |
| --- | --- |
| 腾讯招聘、国家大学生就业服务平台企业页 | 平台列表与详情，核对总量和重复项 |
| 百度招聘 | 读取校招、实习和社招的公开页面，分页受限时标为部分完成 |
| Greenhouse、Lever | 识别标准租户入口并调用公开接口 |
| 自建列表或详情 | JSON-LD JobPosting、常见 HTML 结构、同源分页和受限浏览器渲染 |
| 招聘文章或公告 | 提取原文可核验的岗位名称，覆盖未知时保留部分完成状态 |
| 结构改版 | 旧列表或正文选择器未命中时尝试重新识别，AI 只提议受限选择器，校验且采集完整后保存新规则。历史规则保存在 source_runs 中 |

通用流程不执行 AI 生成的任意程序。专用平台 API 协议改版需维护 [平台适配器](src/crawl/platforms.ts)。名称搜索、招聘入口及岗位字段均可能需要复核。验证码、登录、禁止访问、依赖特殊 POST 交互的单页应用、图片海报、PDF 或 Office 附件没有通用自动适配保证。网易游戏招聘页实测 robots 请求返回 403，字节动态页和 Lever 连接未稳定通过，需提供可访问的授权来源。

采集器仅接受公开 HTTP(S) 标准端口，检查 DNS、重定向、robots 和响应大小。浏览器只加载受控 GET 资源。使用可信代理时还须在代理侧限制内网目标。仅添加有权采集的来源。

| 参数 | 默认 | 用途 |
| --- | --- | --- |
| WORKERS | 3 | 同时执行的企业任务数，最大 16 |
| CRAWL_DELAY_MS | 350 | 单进程同主机请求的最小间隔，尊重更长的站点间隔 |
| MAX_JOBS_PER_SOURCE | 5000 | 单入口岗位上限，试运行可设小值 |
| MAX_CRAWL_PAGES | 100 | 每个来源的页数上限 |
| CRAWL_BROWSER | true | 设为 false 禁用浏览器 |
| AI_CONCURRENCY | 3 | 模型和搜索合计并发数 |
| AI_TIMEOUT_MS | 90000 | 单次请求超时毫秒数 |

## 开发与验收

```bash
npm ci
npm run check
npm test
npm run build
```

可用 `PGHOST`、`PGUSER`、`PGPASSWORD`、`PGDATABASE` 指向测试 PostgreSQL，设置 `DB_CHECK=1` 后运行 `npm test`。数据库测试创建并回收独立 schema，使用具备创建 schema 权限的测试账号。工作簿回读检查仅在 `reference/公司导入模板-2026-12-15.xlsx` 存在时执行。日常测试没有在线模型开销。

[后台接口类型](src/api-types.ts) · [采集接口](src/contracts.ts) · [调度](src/queue.ts) · [任务与入库](src/worker.ts) · [验收记录](ACCEPTANCE.md)
