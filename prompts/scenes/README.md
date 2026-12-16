# 自定义试穿场景

将 UTF-8 的 `.md`、`.txt` 或 `.json` 放在本目录顶层，每个文件最多 32 KiB。保存后，下一次请求场景列表或姿势图时会重新读取。

`.txt` 直接写提示词，`.md` 可在正文前用 `---` 包住 `id`、`name`、`description` 和 `tags` 等可选字段。没有元数据时，使用文件名作为 ID 和显示名称。JSON 的 `prompt` 为必填，其余字段可省略。例如：

```json
{"id":"my_scene","name":"我的场景","prompt":"Describe the setting and lighting here."}
```

ID 支持中文和空格，最多 128 字符。请避免路径分隔符、重复 ID 和保留项 `keep_original`、`minimal_studio`。若希望自定义文件仅留在本机，可将 `FREESTYLE_SCENES_DIR` 或 `config.toml` 中的 `[scenes].dir` 指向仓库外的目录。
