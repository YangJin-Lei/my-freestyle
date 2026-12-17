# fit-evaluator

本地试穿视觉评分与 A/B 偏好汇总服务。需要 Python 3.10+、Pillow 和 NumPy。在本目录执行以下命令。

```powershell
python -m pip install .
python -m fit_evaluator.server --host 127.0.0.1 --port 8765
```

图像接受裸 Base64 或图片 Data URI，锚点采用自上向下的归一化坐标。请求体上限为 32 MiB。评分、图像裁切和拼图在本地内存中执行，服务日志记录启动地址和错误类型。

| 路由 | 请求与响应 |
| --- | --- |
| `GET /health` | JSON 健康状态和人脸嵌入可用性。 |
| `POST /v1/score/candidates` | 按 `stage` 评测 `candidates`，对照可选 `subjectBase64`。候选接收 `variantIndex`、`imageBase64` 及可选标尺。上装可传顶层 `garmentBase64` 引导衣摆检测，候选级 `garmentBase64` 优先。上装返回 `observedBottomY`，无法测量时为 `null`。双候选目标差的绝对值达到 0.02 时，按 `variantIndex` 升序计算 `hemDeltaComparison`。有可比人脸时返回 `faceEngine`，有双侧嵌入时追加 `faceCosineSimilarity`。 |
| `POST /v1/preferences/summarize` | 按可选 `category` 和 `records` 汇总用户偏好。 |
| `POST /v1/face/compare` | 接收 `subjectBase64`、可选 `headTopY` / `anchorTopY`、`returnCrops` 和 `candidates`。每个候选传 `variantIndex`、`imageBase64` 及可选头肩锚点。JSON 返回 `candidates`，包含引擎、身份分、几何漂移、肤色差、清晰度比和判定。有双侧嵌入时追加 `cosineSimilarity`。开启 `returnCrops` 追加顶层 `subjectCropBase64` 和候选 `alignedCropBase64`，均为 256×256 PNG 的裸 Base64。 |
| `POST /v1/eval/contact-sheet` | 接收同评分接口的候选、必填 `subjectBase64` 和可选 `garmentBase64`，默认 `stage=apparel`。接受 1–12 个候选。成功时直接返回 `image/png`，请求失败时返回 JSON 错误。 |

可选 ArcFace 后端加载本地检测和识别模型，按 CUDA、CPU 顺序尝试。权重默认放在 `~/.insightface/models/buffalo_l`，可用 `FIT_EVALUATOR_INSIGHTFACE_ROOT` 和 `FIT_EVALUATOR_INSIGHTFACE_MODEL` 改用本地目录。后端初始化或人脸检测不可用时，评分自动使用本地回退。健康检查的 `faceEmbedding` 反映后端初始化结果。模型授权见 [InsightFace Model Zoo](https://github.com/deepinsight/insightface/blob/master/model_zoo/README.md)。

服务默认在开始监听前，以合成输入分别预热检测和识别图。模型未安装则跳过。可用 `--no-face-warmup` 或 `EvaluatorServer(..., warmup_face=False)` 关闭启动推理。预热失败后服务仍可启动并提供本地图像回退。

按运行设备选择一种依赖安装方式，解压已有权重后运行本机自检。

```powershell
python -m pip install insightface onnxruntime-gpu
python -m pip install insightface onnxruntime
python scripts/setup_face_models.py
python scripts/setup_face_models.py --image C:/path/to/portrait.png
```

上装分割扩展可通过 `EvaluatorServer(..., upper_body_parser=parser)` 或 `score_candidates(..., upper_body_parser=parser)` 注入。插件实现 `upper_garment_mask(rgb)`，接收配准后值域为 `[0, 1]` 的 H×W×3 RGB 数组，返回同网格的 H×W 布尔上装掩膜或 `None`。
衣摆诊断由 `notes` 返回。颜色引导成功时记录 `garment_hem_method:garment_guided`，使用原图差异时记录 `garment_hem_method:diff_profile`。
高背景重合和未变化下装会分别记录 `hem_gate:background_palette_overlap` 与 `hem_gate:unchanged_lower_garment`。颜色路径延伸进近乎未变化的下装，且差分结果有横向边缘支持时，记录 `hem_fallback:unchanged_lower_garment`。

```powershell
python -m unittest -v
python -m pytest -q
```
