# ASVA 工作台

> **AI 研发协作入口**：所有开发 AI 请先阅读 [AGENTS.md](AGENTS.md) 和 [`.ai/README.md`](.ai/README.md)，按照 [AI 研发意图编译与验收协议 V1.0](.ai/protocol/PROTOCOL.md) 执行和回执；当前任务须在 `.ai/tasks/` 内单独批准。

ASVA 内部客户服务与经营管理 H5 的第一版可运行原型。

## 当前版本：V1.0 管理员工作台与只读 AI 数据查询

当前只服务一条状态驱动链路：预约进入 → 管理员分配导师 → 线下真人沟通 → 管理员代录反馈 → AI 整理确认 → 预约完成。

当前实现：

- 演示登录：手机号 + 验证码（默认管理员手机号 `15021512537`，验证码固定为 `888888`）
- 本地演示账号：管理员 `15021512537`、`15021512538`；导师账号仅保留为业务归属数据，不能登录
- 登录规则：只有 `role=ADMIN`、`status=ACTIVE`、`login_enabled=true` 才能进入工作台；导师登录统一提示“导师端暂未开放，请联系管理员。”
- API / Repository 权限边界：所有业务数据读取和写入均由服务端校验 ADMIN；导师仍可作为分配对象
- 三项底部导航：首页、客户、我的
- 管理员首页：待分配、待跟进、待反馈和已完成状态卡片
- 客户列表：搜索、待处理、待跟进、已完成
- 客户单页：基础信息、当前困扰、帮助期待、AI Brief、历史预约、历史服务和服务判断信息
- 服务反馈：管理员代导师填写沟通主题、结果、核心需要等信息，确认 AI 整理后保存
- 客户画像：管理员可用自然语言或浏览器支持的语音输入描述客户，AI 生成新增 / 更新草稿；冲突信息先提示，只有管理员确认后才写入
- 画像来源：`USER_EXPLICIT`、`MENTOR_CONFIRMED`、`MENTOR_OBSERVATION`、`AI_INFERENCE`，AI 推测默认 `confirmed=false`
- 客户详情：按“TA是谁、工作与事业、家庭与关系、兴趣与生活、价值观与特点、当前状态”展示已记录信息，不展示底层大字段表
- Appointment 作为 Case 承载的状态机：`WAIT_ASSIGN` → `WAIT_FOLLOW_UP` → `WAIT_FEEDBACK` → `COMPLETED`
- 导师账户管理：管理员可新增、编辑和软停用导师；导师账户 `login_enabled=false`，停用账户保留历史记录且不能承接新分配
- 服务记录审计：`mentor_id` 表示实际服务导师，`operator_id` 表示在系统中录入记录的管理员
- 管理员专属：团队管理和基础数据看板
- 浏览器 `localStorage` 持久化演示操作

暂时隐藏：独立预约页、复杂 Follow-up、销售 AI、课程中心、复杂课程推荐和完整经营驾驶舱。

## 启动本地演示

```bash
npm install
npm run dev
```

打开终端输出的本地地址即可。生产构建：

```bash
npm run build
npm run typecheck
npm test
```

## GitHub Pages

项目通过 `.github/workflows/deploy-pages.yml` 自动发布到 GitHub Pages。Pages 不包含飞书或 DeepSeek 密钥，前端请求统一发送到 CloudBase 上的 ASVA HTTP 服务。

当前线上 HTTP 服务已部署到腾讯云 CloudBase `root-journey-prod`，地址为：

```text
https://root-journey-prod-d4d7pzd0a8f805-1304965105.ap-shanghai.app.tcloudbase.com/asva-api
```

部署命令：

```bash
npm run deploy:cloudbase
```

`npm run deploy:cloudbase` 已改为安全拒绝本机直发，并明确指向 `asva-api` 的 GitHub Actions 手动环境级 API Key 工作流；它不会部署 Worker、触发器或修改函数环境变量。生产发布方式详见 [`docs/CLOUDBASE_API_RELEASE.md`](docs/CLOUDBASE_API_RELEASE.md)。

需要单独发布 Worker 时，必须显式执行 `npm run deploy:cloudbase:worker`；旧的全量行为仅保留在显式的 `npm run deploy:cloudbase:all`，不得用于常规 API 发布。

## 接入真实 HTTP / 飞书 / DeepSeek

已接入服务端 Repository，使用解忧小屋同一套飞书应用和 DeepSeek 配置。先复制环境变量模板：

```bash
cp .env.example .env.local
# 在 .env.local 填写 FEISHU_APP_SECRET 和 DEEPSEEK_API_KEY
npm run dev:server
VITE_API_BASE_URL=http://127.0.0.1:8788 npm run dev
```

服务端入口是 `server/index.mjs`，前端只通过 `/api` 调用；DeepSeek 密钥和飞书应用密钥不会进入浏览器。`/api/health` 会显示配置状态但不会返回密钥。开发环境默认要求真实 HTTP API，不会自动切换到 localStorage Demo；只有明确设置 `VITE_APP_ENV=mock` 才启用本地演示。

当前 Base 结构：原预约表继续作为预约主表，并使用 Customers、Appointments、ServiceRecords、Staff、Products 五类数据；结构化客户档案字段已并入 `ASVA 客户`，每条 Customer Record 表示客户当前完整档案。`ASVA 画像变更历史`（`tblTH3OmBuzUsBVu`）保留用于重要字段审计，并在其中维护 `field_key`、`field_name`、`operator_id`、`changed_at`。旧 `ASVA 客户画像` 已改名为 `ASVA 客户画像（已停用）`，当前为 0 条记录。

飞书显示字段与内部 key 由 `server/field-mapping.mjs` 统一维护：Repository 始终使用英文 key，飞书写入使用中文显示名；字段改名迁移期间，读取层集中兼容旧字段名，避免逐个业务模块散落兼容逻辑。

## 架构边界

页面不直接依赖飞书字段。当前页面 → `src/clientApi.ts` → HTTP `/api` → `server/repository.mjs` → 飞书多维表；环境由 `VITE_APP_ENV` 明确决定：`development` 与 `production` 使用真实 API，`mock` 才使用本地演示数据。

发布纪律：ASVA Production 已进入真实用户阶段。后续功能、Bug 修复和交互调整必须经过自动化测试、独立 Staging 部署、Staging synthetic data 测试和人工验收；只有 `STAGING_VERIFIED = YES` 才允许发布 Production。Production 只做版本、健康、页面、登录和必要的只读确认，不作为功能测试环境。Staging 必须使用独立 API / 数据表、`APP_ENV=staging`、`DATA_MODE=staging` 和 `PRODUCTION_WRITE_PROTECTION=ON`，连接 Production API 或 Production 表 ID 时立即失败。

当前页面实际依赖的业务数据只有 Customers、Appointments、ServiceRecords（代码中的 `sessions`）、Staff、简单 Products，以及 Customer 内嵌档案字段和画像变更历史；旧画像表不再参与读取、写入或查询。

服务端职责：

- `server/repository.mjs`：读取/更新 Customer 完整档案、画像历史和服务记录，并在服务端执行仅 ADMIN 可用的权限校验
- `server/deepseek.mjs`：接待前 Brief、跟进后总结、当前状态、下一步建议和画像草稿提取
- `server/index.mjs`：HTTP API 与动作状态迁移

当前真实接入仍有一个明确边界：`X-Staff-Id` 只是当前内部联调身份头，不是生产登录认证。正式部署前需要接入手机号验证码、飞书身份或现有解忧小屋会话，并由服务端签发会话。

## V0.6 全局 AI 助手

- 管理员可从所有业务页面打开全局悬浮 AI 助手，查询客户、预约状态、导师、报名和已记录营收
- 助手只读，不执行客户、预约、服务记录或画像写入；服务端 `/api/ai/query` 只允许 ACTIVE ADMIN 调用
- 支持浏览器能力范围内的中文一次性语音输入、异步语音回复、重播和停止播放；不支持时可继续使用文字输入
- 支持当前客户详情上下文、简单追问和浏览器本地最近对话；真实数据缺失时明确提示，不编造营收或报名数据

## V0.7 AI 查询机制

查询链路已升级为：`自然语言 → QueryPlanner → EntityResolver / DateRangeResolver → 权限校验 → Repository Query → Aggregator → ResultValidator → AnswerGenerator`。

- 客户姓名支持空格、全半角、昵称后缀、手机号和一字符近似匹配；多个候选会明确要求确认
- 支持客户详情从 Customers 当前完整档案直接读取，并聚合预约、服务记录、报名和课程表
- 支持时间范围：今天、昨天、本周、上周、本月、上个月、今年、去年、最近 N 天 / N 个月
- “上个月客户数据”会进入 `CUSTOMER_SUMMARY`，不再当作客户姓名搜索
- 只统计 `payment_status = PAID` 的报名金额；报名表未配置、字段缺失、结果重复或关联异常会返回数据源错误，不伪装成“没有数据”
- 每次查询返回 QueryPlan 和 QueryExecutionContext；服务端管理员可通过 `/api/ai/query-logs` 查看最近 100 条调试记录

真实飞书环境的手动新增客户会从 `ASVA 产品` 读取有效课程，并把选择写入 `ASVA 报名记录` 的结构化关系。当前解忧小屋 Base 已配置 `FEISHU_ENROLLMENTS_TABLE_ID`；字段显示名使用中文，代码仍通过内部英文 key 映射。报名关系按 `客户ID + 产品ID` 去重，已报名课程与客户的意向课程分开保存。

## V1.0 自然语言全业务数据引擎

V1 保留 V0.7 的本地演示和 HTTP 查询入口，但将查询能力收敛到同一套共享语义引擎 `shared/semantic-engine.mjs`：

- `SCHEMA_REGISTRY`：Customers（含完整结构化客户档案字段）、Appointments、ServiceRecords、Staff、Products、Enrollments 的字段、数据类型、时间字段、搜索 / 筛选 / 分组和敏感字段元数据
- `ENTITY_REGISTRY` 与 `RELATIONSHIP_GRAPH`：客户、导师、课程、预约、服务记录、报名记录及其关联关系
- `BUSINESS_GLOSSARY`、`METRIC_REGISTRY`、`DIMENSION_REGISTRY`：业务术语、固定指标公式和可分组维度；指标计算不交给模型
- QueryDSL：`ENTITY_DETAIL`、`ENTITY_LIST`、`COUNT`、`AGGREGATE`、`GROUP_AGGREGATE`、`SUMMARY`、`RANK`、`TREND`、`COMPARE`
- 上下文槽位：只在代词、省略和明确承接表达出现时继承；独立问题会清空上轮客户、课程、时间和筛选条件
- 数据依据与质量：返回使用的数据源、时间字段、聚合方式、匹配行数、覆盖率和异常提示；缺失报名表会区分为数据源不可用
- 服务端 DeepSeek（已配置时）：只发送问题和语义注册表用于自然语言理解，不发送客户明细，不计算指标，不执行写入；不可用时由确定性 QueryPlanner 安全降级
- 管理员只读：AI 查询没有创建、修改、删除正式业务数据的工具入口

V1 黄金查询集包含 59 条用例，覆盖实体解析、模糊匹配、时间范围、筛选、分组、排名、趋势、对比、上下文继承、独立问题清空、歧义、无数据和缺失数据源。

## V1.1 客户理解引擎验收样本

客户详情页的 AI 核心摘要与 AI 接待前 Brief 现在共用 `CustomerContextAssembler`，会读取当前客户档案、当前 Case、最近 3 次服务记录、最近画像变化和报名关系。核心摘要负责理解客户处境，Brief 负责本次如何接住客户；AI 推断不会覆盖已确认事实，信息不足时会降级为“待澄清”。

本地演示数据中新增了几组可直接打开客户详情验证的样本：

- `C00001319` 匿名测试一号：`1111 / 哈哈哈哈`，验证低信息不编造画像。
- `C00001320` 赵明澄：离婚、职业选择、睡眠和孩子照顾叠加，验证核心矛盾归纳与关系/职业切入。
- `C00001321` 周青禾：孩子反复生病、照护和工作压力，验证自然关怀入口。
- `C00001322` 何简宁：表达简短、想换工作，验证具体场景化提问。
- `C00001323` 沈砚之：明确自伤念头，验证高安全风险时暂停普通课程推荐并转真人安全核实。

对应自动验收在 `src/customer-ai.test.ts`，覆盖低信息、关系与职业关联、孩子关怀、少表达、高风险、客户差异化和历史服务衔接。

## 目录

```text
src/
  App.tsx          V0.4 页面、交互和演示工作流
  domain.ts        领域类型与权限相关数据结构
  data.ts          可替换的演示数据
  api.ts           页面使用的 API 边界
  clientApi.ts     本地 API / HTTP API 统一客户端
  repositories.ts  数据 Repository 边界与本地实现
  profile.ts       Customer 内嵌档案字段、自然语言本地兜底和展示分组
  styles.css       移动优先界面样式
server/
  index.mjs        ASVA HTTP 服务
  repository.mjs   飞书数据 Repository 与权限裁剪
  field-mapping.mjs 飞书中文显示名与内部英文 key 的统一映射
  deepseek.mjs     DeepSeek 服务端调用
  feishu.mjs       飞书 token 和多维表 API 客户端
shared/
  semantic-engine.mjs  浏览器与 HTTP 服务共用的 Schema / DSL / Planner / Compiler / Aggregator
```

## 生产基线（R048.17）

**当前稳定版本：** Git `12aa238` / SCF v37 / 906 个测试通过

自动归档和保存性能已恢复并固化。核心机制包括：

- **Stage 4 自动归档：** 导师保存资料后自动提取 Evidence 并更新客户正式字段
- **保存性能：** ≤ 200ms（实测 64-79ms）
- **费用安全：** PG 每日 100 次上限、并发 2、幂等防重、紧急暂停
- **异步解耦：** 保存与 AI 处理分离，前端递增退避轮询

详细基线文档：[`docs/stage4/11-R048-17-PRODUCTION-BASELINE.md`](docs/stage4/11-R048-17-PRODUCTION-BASELINE.md)

### ⚠️ 保护规则

后续开发**不得随意修改**以下核心机制：

1. Stage 4 归档逻辑（`server/repository.mjs`）
2. PG 费用守门（`server/ai-budget-guard.mjs`）
3. 异步 AUTO 触发（`server/index.mjs`）
4. 前端递增退避轮询（`src/App.tsx`）

如需修改，须明确审批并更新基线文档。
