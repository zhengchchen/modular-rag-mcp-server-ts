# 推送远程 & 打包运行

> 对应仓库：`https://github.com/zhengchchen/modular-rag-mcp-server-ts`
> 远端已添加：`git remote -v` → `origin https://github.com/zhengchchen/modular-rag-mcp-server-ts.git`
> 若要换名字：`git remote set-url origin <新地址>`

## 0. 本机现状（已确认）

| 项 | 状态 |
|---|---|
| `gh` CLI | ❌ 未安装（brew 可用：`/opt/homebrew/bin/brew`） |
| SSH key | ❌ `~/.ssh` 不存在 |
| SSH 22 端口 | ❌ 被代理拦截（`Connection closed by 198.18.0.189 port 22`）→ **不建议走 SSH** |
| git 身份 | 仓库级：`zhengchchen <zhengchchen@users.noreply.github.com>`（全局 `~/.gitconfig` 不存在） |
| 远端 | ✅ 已 `git remote add origin`（HTTPS） |

> 提示：前 5 个 commit 的作者邮箱是 `zhengchengchen@users.noreply.github.com`（拼写多了 `g`），
> GitHub 可能不把它们算到你的头像下。若在意，可在首次推送前重写作者（见文末「可选：重写作者邮箱」）。

## 0.5 首次推送前：先建空仓库（网页，不用命令行）

> 报错 `remote: Repository not found` 就是这一步还没做。

1. 打开 <https://github.com/new>（或 GitHub 右上角 `+` → New repository）
2. **Repository name 填 `modular-rag-mcp-server-ts`**（要和本地 remote 的 URL 一字不差）
3. 选 Private 或 Public
4. ⚠️ **Initialization 三项都不要勾**：不勾 Add a README、不勾 .gitignore、不勾 license
   （勾了远程就有提交，本地 push 会报 `rejected / fetch first`）
5. 点 **Create repository**

### 建好之后推送（不用命令行）

**VS Code 源代码管理面板**：
1. 打开「源代码管理」（⌃⇧G）
2. 点 `...` 菜单 → **Publish Branch**（没有远端分支时）或 **Push / Sync Changes**
3. 首次会提示登录 GitHub → 允许 VS Code 内置 GitHub 认证（浏览器授权一次即可，之后自动带 token 走 HTTPS）
4. 成功后 GitHub 页面刷新就能看到文件与提交

**如果远程已存在分支（不小心勾了 README）**：
在 VS Code 里先 `...` → **Pull**（本地与远程合并，可能出现无共同祖先的合并提示，确认即可），
再 Push；或者删掉刚建的仓库重新建（更干净）。

## 0.6 常见报错：403 `Permission to ... denied to zhengchchen`

**现象**：`remote: Permission to zhengchchen/modular-rag-mcp-server-ts.git denied to zhengchchen.` + `fatal: ... returned error: 403`

**已确认（2026-12-27）**：仓库存在、**public**、空仓库、owner 是 `zhengchchen`；本机系统 gitconfig 是 `credential.helper=osxkeychain`，
且钥匙串里**没有** github.com 条目 → 这次 push 用的是 **VS Code 的 GitHub 登录凭据**，该凭据权限不足 / 已失效。
（`denied to zhengchchen` 表示认证身份对，但**这个 token 没有该仓库写权限**。）

**排查顺序（全图形界面）**：

1. VS Code 左下角 **Accounts** → 看当前登录的 GitHub 是不是 `zhengchchen`
2. 是的话：在该账号上 **Sign out** → 源代码管理 → Push → 按提示 **Sign in with GitHub**（浏览器里点 Authorize）
3. 仍 403 → 改用 **PAT**：
   - GitHub → Settings → Developer settings → Personal access tokens → **Tokens (classic)** → Generate new token (classic) → 勾 **`repo`** → 生成并复制
   - VS Code 里先 Sign out GitHub（避免它再注入旧 token）→ Push → 此时 git 会提示输入 `Username` / `Password`
   - Username 填 `zhengchchen`，Password 粘贴 PAT → 成功后自动存进 macOS 钥匙串
4. 或者用 **GitHub Desktop**：登录 `zhengchchen` → Add local repository → 选 `MODULAR-RAG-MCP-SERVER-TS` → **Publish**

**注意**：fine-grained token 需要在 Repository access 里选该仓库并给 `Contents: Read and write`，否则同样 403。

**最终解决（2026-12-27）**：之前用的是 **fine-grained token（没有写权限）** → 换成 **Personal access token (classic)，Scopes 勾满 `repo`** 后 `git push` 成功。
教训：给 git push 用的 PAT，classic + `repo` 最省事；fine-grained 必须逐个仓库点开 `Contents: Read and write`。

## 1. 推送方案 A：装 gh（推荐，交互最少）

```bash
brew install gh
gh auth login                 # 选 GitHub.com → HTTPS → Login with a web browser
gh auth setup-git             # 让 git 走 gh 的 HTTPS 凭据
gh repo create zhengchchen/modular-rag-mcp-server-ts --private   # 先建空仓库（不加 README）
git push -u origin main
```

`--private` 换 `--public` 即为公开仓库。

## 2. 推送方案 B：网页建仓库 + PAT（不装 gh）

1. GitHub 网页 → New repository → 名称 `modular-rag-mcp-server-ts`，**不要**勾 README / .gitignore（避免非空仓库冲突）
2. 生成 token：Settings → Developer settings → Personal access tokens
   - Classic：勾 `repo`
   - 或 Fine-grained：Repository access 选该仓库，权限给 `Contents: Read and write`
3. 本机执行：

```bash
git config --global credential.helper osxkeychain   # 让 macOS keychain 记住 token
git push -u origin main
# 提示 Username: zhengchchen   Password: <粘贴 PAT（不是登录密码）>
```

## 3. 推送后自检

```bash
git log --oneline -5          # 本地
git ls-remote origin          # 看远端是否有 main
# 或 gh repo view --web
```

## 4. 打包与运行

| 命令 | 做什么 |
|---|---|
| `pnpm install` | 装依赖（pnpm 10，`packageManager` 已锁 `pnpm@10.32.1`） |
| `pnpm dev` | 开发运行：`tsx src/cli.ts`（TS 直跑，不打包） |
| `pnpm test` / `pnpm test:unit` | vitest 全量 / 只跑单测 |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm build` | `tsup` 打包 → `dist/index.js`（ESM 单文件 + `.map`） |
| `pnpm start` | 跑打包产物：`node dist/index.js` |
| `pnpm link --global` | 把 `modular-rag-mcp` 命令链接到全局（`bin` 字段 → `dist/index.js`） |

### 为什么需要打包器

- Node 的 ESM **不认** `tsconfig.json` 的 `paths`（`@/core/settings` 会解析失败）
- esbuild（tsup 内核）原生支持 paths，顺带产出可执行单文件 + shebang，后面给 MCP Client 当命令用最省事

### 配置文件的路径约定

`src/main.ts` 用 `new URL('../config/settings.yaml', import.meta.url)` 找配置：
- 开发时在 `src/` → 向上是仓库根 ✅
- 打包后在 `dist/index.js` → 向上还是仓库根 ✅
- 也可以显式传路径：`node dist/index.js /abs/path/settings.yaml`
- ⚠️ 因此**不要把 `dist/` 单独拷走**（否则找不到 `config/settings.yaml`）；要分发就带整个仓库或把 config 一起带上

### 课 1 之后（占位，届时补）

MCP Client 配置会是类似这样（等课 1 真正实现 MCP 后再写准确内容）：

```jsonc
{
  "mcpServers": {
    "rag-knowledge-hub": {
      "command": "node",
      "args": ["/Users/zhengchengchen/Workspace/Personal/AI/MODULAR-RAG-MCP-SERVER-TS/dist/index.js"]
    }
  }
}
```

## 5. 提交信息约定（本项目）

- **类型用英文缩写**：`feat` / `fix` / `docs` / `refactor` / `test` / `chore`
- **描述用中文**，例如：`feat: 新增 MCP Server 最小实现`、`fix: 修正配置缺失时的错误提示`
- 可带范围：`feat(mcp): 注册 query_knowledge_hub 工具`

## 6. （可选）重写作者邮箱

只在**首次推送前**做（推送后重写需要 force push）：

```bash
git rebase --root --exec 'git commit --amend --no-edit --author="zhengchchen <zhengchchen@users.noreply.github.com>"'
```

注意：重写会改变所有 commit hash，文档里引用的旧 hash 会失效。
