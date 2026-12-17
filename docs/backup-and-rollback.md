# 备份与回滚

[返回 README](../README.md) · [安装方式](../README.md#install) · [模型连接](../README.md#models)

## 先确认插件身份

| 插件 | 安装 ID | 数据归属 |
| --- | --- | --- |
| 提示词优化 · Prompt Enhancer 1.0.0 | `paseo-prompt-enhancer` | 新版独立的数据和设置 |
| 原版 Bots 或早期沿用 Bots ID 的扩展版 | `paseo-bots` | 保留在原安装下，不自动迁移 |

从旧 ID 开始使用独立版时，在新目录按 [README](../README.md#install) 安装即可。保留旧版来源、目录和注册信息。首次打开看不到旧机器人或项目开关是预期行为。请按需重新选择模型和启用项目，不要把两个 ID 的目录互相覆盖。

## 更新前备份

在运行目标 daemon 的主机上操作。下面的命令适用于 Bash 或 Zsh。先核对本地主目录、插件来源与状态。等待相关对话和优化请求结束，避开例行任务触发时间。若使用自定义主目录，请先设置正确的 `PASEO_HOME`。

```bash
export PASEO_HOME="${PASEO_HOME:-$HOME/.paseo}"
paseo daemon status
paseo plugin ls
paseo ls -g --background
```

选择要备份的 ID。若两份插件都在用，请分别执行。保存安装记录和两类目录后，脚本会逐项比较副本。备份可能含私人数据，请放在仓库外，不要上传。

```bash
id=paseo-prompt-enhancer
# 备份旧版时改为 id=paseo-bots
(
  set -eu
  umask 077
  backup="$(mktemp -d "$HOME/${id}-backup.XXXXXXXX")"
  paseo plugin ls "$id" --json > "$backup/installation.json"
  for group in plugin-data plugin-settings; do
    src="$PASEO_HOME/$group/$id"
    if [ -d "$src" ]; then
      cp -Rp "$src" "$backup/$group"
      diff -qr "$src" "$backup/$group"
    else
      printf 'Missing  %s\n' "$src"
    fi
  done
  printf 'Backup  %s\n' "$backup"
)
```

核对输出目录。若缺少预期文件，先查明原因再更新。目录安装还需在源码目录记录 `git rev-parse HEAD` 并单独保存未提交改动。托管 Git 安装请记录安装来源和原始提交号。以上备份只含插件安装记录、数据和设置，不含完整 daemon 数据库、CLI 配置或内存中的会话密钥。

## 更新独立版

- **托管 Git 安装**　确认来源后运行 `paseo plugin update paseo-prompt-enhancer`。Paseo 管理安装目录和依赖，不要在托管目录里手工修改文件。
- **本地目录安装**　在已登记的源码目录中确认工作区干净，保留上一提交号。切换到已审查的目标提交后，在该目录运行 `npm ci --omit=dev --ignore-scripts`，再运行 `paseo plugin reload paseo-prompt-enhancer`。若依赖准备失败，请先恢复旧代码与依赖。

## 选择回滚方式

### 回到保留的 Bots 或早期扩展版

仅在旧版仍已注册且需要恢复使用时执行。若旧版一直处于运行状态，可跳过启用步骤。停用独立版不会把新数据写入旧版。

```bash
paseo plugin disable paseo-prompt-enhancer
paseo plugin ls paseo-prompt-enhancer
paseo plugin enable paseo-bots
paseo plugin ls paseo-bots
```

### 回到独立版的上一提交

先备份当前数据，保留更新后新增的内容。以下两种情况都应使用 **同一插件 ID**。

- **本地目录**　确认没有未提交改动，回到原安装目录，用 `git switch --detach <原提交号>` 切回已记录的版本。将占位符替换为真实提交号。重新准备运行依赖并重载插件。
- **托管 Git**　先停用现有版本。若需要保留现有注册和目录，可在独立的临时主机上用原始提交号验证恢复来源。移除托管安装会删除其托管目录，不能当作停用操作。只有在确认备份、来源和恢复路径齐全后，才考虑移除注册并用原 Git 来源及 `--ref` 指定旧提交重装。

如果还需要恢复数据，先停用对应插件，保留当前目录的独立副本，再将同一 ID 的备份分别恢复到 `$PASEO_HOME/plugin-data/<id>` 和 `$PASEO_HOME/plugin-settings/<id>`。不要合并不同版本的目录或直接覆盖新增数据。确认目录归属和访问权限后再重新启用。

## 复核

```bash
paseo plugin ls paseo-prompt-enhancer
paseo plugin logs paseo-prompt-enhancer
```

若已回到旧版，请将上述 ID 换成 `paseo-bots`。确认运行状态、来源、机器人、项目开关和模型连接符合预期。插件重载后需要重新输入会话密钥。先用无隐私的合成草稿验证，真实模型请求可能产生费用。
