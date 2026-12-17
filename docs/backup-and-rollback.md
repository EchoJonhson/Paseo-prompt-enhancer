# 备份与回滚

[返回 README](../README.md) · [本地安装](../README.md#本地安装)

**已有安装先停在这里。** 切换前让正在运行的 Bot 对话和例行任务结束，避开下一次触发时间，确认连接的是本机 daemon。不要为扩展版另起一个 ID，也不要直接删除原目录。备份可能含私人数据，请留在仓库外。

<details>
<summary><strong>备份当前安装</strong> · 在目标主机的同一个终端中执行</summary>

以下示例针对本地 daemon。确认 `PASEO_HOME` 与 `paseo daemon status` 一致，使用自定义主目录时先设置正确路径。记下原安装来源、版本或 Git 提交，保留原目录。若原来是托管安装，也要保存可重装的来源和版本。

```bash
export PASEO_HOME="${PASEO_HOME:-$HOME/.paseo}"
paseo daemon status
paseo plugin ls paseo-bots
paseo ls -g --background
```

```bash
umask 077
backup="$(mktemp -d "$HOME/paseo-bots-backup.XXXXXXXX")" && (
  set -eu
  paseo plugin ls paseo-bots --json > "$backup/installation.json"
  for group in plugin-data plugin-settings; do
    dir="$PASEO_HOME/$group/paseo-bots"
    if [ -d "$dir" ]; then
      cp -Rp "$dir" "$backup/$group"
      diff -qr "$dir" "$backup/$group"
    fi
  done
  printf 'Backup OK  %s\n' "$backup"
)
```

看到 `Backup OK` 后核对备份目录内容。若找不到预期的数据或设置，先检查主机和路径，暂停切换。

</details>

<details>
<summary><strong>切换两个本地目录版本</strong> · 保留数据，支持反向切换</summary>

仅用于当前来源和目标均为独立的本地目录、原插件正在运行且已完成备份的情况。若原安装由 npm、Git 或注册表托管，先确认能从原来源恢复，别套用目录切换步骤。以下操作会短暂停用 Bots。先在新仓库根目录记录路径，把 `old` 改为上一步列出的真实旧目录。

```bash
old="/absolute/path/to/previous/paseo-bots"
new="$PWD"
```

同 ID 不能覆盖安装。先停用，临时移开现有数据和设置，移除旧注册后归位，再安装目标。函数内部使用 Bash 执行恢复逻辑。请在同一终端定义并执行。

```bash
switch_bots() {
  bash -s -- "$1" "$backup" <<'BASH'
  set -eu
  backup="$2"
  id=paseo-bots
  h="${PASEO_HOME:?}"
  test -f "$1/paseo-plugin.json"
  test -d "$1/node_modules"
  test -f "${backup:?}/installation.json"
  test ! -e "$h/plugins/$id"
  hold="$(mktemp -d "$h/bots-switch.XXXXXXXX")"
  printf 'Temporary directory  %s\n' "$hold"
  restore_bots() {
    for group in plugin-data plugin-settings; do
      if [ -d "$hold/$group" ]; then
        test ! -e "$h/$group/$id" || return 1
        mkdir -p "$h/$group"
        mv "$hold/$group" "$h/$group/$id"
      fi
    done
  }
  paseo plugin disable "$id"
  paseo plugin ls "$id" | grep -E '^paseo-bots[[:space:]]+disabled[[:space:]]'
  trap restore_bots EXIT
  for group in plugin-data plugin-settings; do
    if [ -d "$h/$group/$id" ]; then
      mv "$h/$group/$id" "$hold/$group"
    fi
  done
  paseo plugin remove "$id"
  restore_bots
  trap - EXIT
  paseo plugin install "$1" --id "$id"
  paseo plugin ls "$id" | grep -E '^paseo-bots[[:space:]]+running[[:space:]]'
BASH
}
test -f "$old/paseo-plugin.json" && test "$old" != "$new" && switch_bots "$new"
```

检查 `paseo plugin logs paseo-bots`、原有机器人和项目开关。若新版已注册且需要回退，确认无活动任务后执行以下命令，保留当前数据。

```bash
switch_bots "$old"
paseo plugin ls paseo-bots
paseo plugin logs paseo-bots
```

如果中途失败，先检查插件列表及临时目录。若数据尚在临时目录，请先核对并归位，保留冲突副本。若已经移除注册且数据已归位，用 `paseo plugin install "$old" --id paseo-bots` 恢复。若旧版仍注册但已停用，用 `paseo plugin enable paseo-bots`。不要用旧备份直接覆盖新增数据。

</details>
