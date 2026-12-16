# fit-evaluator

本地试穿视觉评分与 A/B 偏好汇总服务。需要 Python 3.10+、Pillow 和 NumPy。在本目录执行以下命令。

```powershell
python -m pip install .
python -m fit_evaluator.server --host 127.0.0.1 --port 8765
```

服务提供 `GET /health`、`POST /v1/score/candidates` 和 `POST /v1/preferences/summarize`。图像接受裸 Base64 或图片 Data URI，锚点采用自上向下的归一化坐标。请求体上限为 32 MiB。评分和汇总在本地内存中执行，服务日志只记录启动地址和错误类型。

环境中已有 `insightface`、`onnxruntime` 和可用的人脸检测及识别权重时，服务自动启用嵌入余弦评分。默认读取 `~/.insightface/models/buffalo_l`，可用 `FIT_EVALUATOR_INSIGHTFACE_ROOT` 和 `FIT_EVALUATOR_INSIGHTFACE_MODEL` 指定已有权重。启动时使用本地模型。后端或单次检测不可用时采用区域结构与肤色回退。健康检查的 `faceEmbedding` 反映后端初始化结果。模型独立授权信息见 [InsightFace Model Zoo](https://github.com/deepinsight/insightface/blob/master/model_zoo/README.md)。

```powershell
python -m unittest -v
python -m pytest -q
```
