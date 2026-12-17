# 插件市场收录 / Plugin directories

规则最后核查 / Rules last checked: 2026-12-17。目录规则可能更新，以各站当前公开规则为准。

DSH NUL Guard 的 npm 发布与第三方市场收录是两个独立步骤。此文档和投稿 YAML 是准备材料，不代表任何目录已经接收、审核或收录本插件。

Publishing DSH NUL Guard to npm does not submit it to third-party directories. This document and the YAML entry are preparation material, not a claim of acceptance or listing.

## Awesome DSH Plugin

来源：[贡献指南](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)、[目录说明](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin#readme)。

- 投稿只增加 `data/plugins/ViCrack__dsh-nul-guard.yml`，不要手工编辑该仓库的中英文 README。
- 本仓库已准备[条目 YAML](https://github.com/ViCrack/dsh-nul-guard/blob/main/marketplace/ViCrack__dsh-nul-guard.yml)：准确的仓库 URL 和名称、`security` 分类、中英文一句话介绍，以及 GitHub 托管的 PNG 图标。
- 条目不添加未经 schema 允许的 `npm` 字段。npm 包的 `repository` 已指向本仓库，目录可据此关联；本包提供 `dsh.bundle.patch`、实际实现、可直接运行的 JavaScript 和公开安装步骤。
- 仓库已带 `dsh-plugin` topic。图标为 `assets/icon-180.png`；根目录的 `screenshots.json` 只列仓库内图片路径。实机截图已裁去本机路径、请求 URL 和旧版说明，未伪造功能演示。
- 贡献指南要求仓库创建满一天。本仓库创建于 **2026-12-01 03:05:51 UTC**，因此最早在 **2026-12-02 03:05:51 UTC（Asia/Shanghai 11:05:51）**满足这个条件。达到时间门槛不等于通过审核。
- 投稿记录（2026-12-17）：已向 [awesome-dsh-plugin/awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 提交 [PR #23838](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/23838)，仅新增 `data/plugins/ViCrack__dsh-nul-guard.yml` 一个文件。提交时 PR 状态为 OPEN，等待维护者审核；提交 PR 不等于已被收录。

Submit one YAML file under `data/plugins/` and leave generated READMEs alone. The prepared entry uses the `security` category, bilingual descriptions and a GitHub-hosted PNG icon. Do not add an `npm` field to the entry; the package's `repository` supplies that mapping. The repository must be at least one day old, which is no earlier than **2026-12-02 03:05:51 UTC** for this project. Eligibility does not guarantee acceptance.

Submission record (2026-12-17): [PR #23838](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/23838) was opened against `awesome-dsh-plugin/awesome-dsh-plugin`. It adds only `data/plugins/ViCrack__dsh-nul-guard.yml`. The PR was OPEN and awaiting review when submitted; a submission is not a listing.

## 共用 Awesome 目录的入口 / Consumers of the Awesome catalog

[dsh-market/dsh-market 的投稿说明](https://github.com/dsh-market/dsh-market#submit-your-plugin)要求向 Awesome 仓库提交条目，不要向市场应用仓库投稿；合并后通常在一天内同步。Awesome 网站、dshmarket.com 和 `dsh-plugin-catalog` 索引共用目录，不需要逐站重复投稿。Awesome 也公开说明 DSH 0.2.1+ 可消费其 format-1 索引，npm 包名和已知版本有助于进入该分发路径。

The market application directs submissions to Awesome rather than its own repository. Its documentation says merged entries normally sync within a day. Consumers share the catalog; separate submissions to each consumer are unnecessary. This is a documented propagation path, not a promise that the current plugin is already listed.

## dsh.market：独立采集 / Independent collection

来源：[2BingLing/dsh-market 收录说明](https://github.com/2BingLing/dsh-market#收录机制)、[投稿模板](https://github.com/2BingLing/dsh-market/blob/master/.github/ISSUE_TEMPLATE/submit_plugin.md)、[特征检测](https://github.com/2BingLing/dsh-market/blob/master/collector/src/detect.ts)。

- 这是独立于上述同名仓库的市场。`dsh-plugin` topic 可进入其每日采集候选池，也可通过模板提交 Issue；topic 不保证收录。
- 仓库需要公开、非 fork、非 archived，并通过真实插件特征检测。当前检测支持 `dsh.bundle.patch`、DSH/Cordis 标记等；本插件不需要为收录添加无关的 `SKILL.md`。
- 若人工投稿，类型为 `cordis-plugin`，仓库 URL 为 `https://github.com/ViCrack/dsh-nul-guard`。一句话介绍可使用：**Windows NUL 文件防护：拦截常见 shell 输出错误，AI 忙时不扫，工作区空闲后只查执行目录里的裸 nul。**

This directory has its own collection pipeline. Its topic discovery and issue template feed a real-plugin detector; a topic is not guaranteed acceptance. Use `cordis-plugin` if submitting manually. This package already has a bundle declaration and does not need an unrelated skill file.

## 其他入口 / Other directories

- [deepseek.club/plugins](https://deepseek.club/plugins)：有[投稿页](https://deepseek.club/plugins/submit)，未登录仅显示需要登录。公开页面不足以确认审核流程、所有必填项或自动同步来源；不作额外保证。Its submission form requires sign-in; detailed rules were not publicly visible during this check.
- [deepseekplugins.com](https://deepseekplugins.com/)：公开定位为独立人工核验目录，强调仓库有效、未归档和清楚的 DSH 安装说明。未发现公开投稿表单或机器元数据 schema；不能认定会自动采集 Awesome。An independent curated directory; no public submission schema or automatic Awesome relationship was verified.
- [dshplugins.com](https://dshplugins.com/submit)：与上一个域名不同。根据[条款](https://dshplugins.com/terms)，提交需要 Google 登录，并由管理员决定是否接收。使用公开、规范的仓库地址，说明安装 profile、前提、平台、权限和限制；私库、重复、冒充或侵权内容可能被拒。It requires Google sign-in and administrative review; public repository metadata and clear installation, permission and platform documentation are the useful inputs.

## 本项目已备齐 / Included material

- npm 包名 `dsh-nul-guard`，仓库映射、主页、Issues、MIT 许可证、匿名贡献者署名、检索关键词和官方 registry 发布设置。
- 中英文首页介绍功能与安装；[中文使用说明](usage.md)和 [English guide](usage.en.md)提供 Node/DSH 前提、配置、权限与清理细节。
- 无运行时依赖、无需安装期构建、无需 API Key；插件本身不发网络请求、不上传文件或命令。
- 方形 PNG 图标、实机截图和根目录截图清单；没有未取得的市场收录徽章。

The package includes bilingual documentation, registry/repository metadata, an anonymous contributor attribution, an icon, a cropped real capture and a screenshot manifest. It requires no runtime dependency, install-time build, API key or external service. No unearned listing badge is used.
