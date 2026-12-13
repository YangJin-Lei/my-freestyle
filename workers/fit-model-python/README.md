# `fit-model-python` 可选数值合身侧车

纯 Python 3 标准库实现的 `FitModel` 可选参考侧车（零第三方 `pip` 依赖），为 TypeScript 主服务提供确定性多维加权余量与历史偏差收缩打分，供上层 LLM 合身顾问作为量化依据。主流程不强依赖本侧车即可开箱即用。

## 快速启动

### 1. HTTP 侧车模式（推荐本地常驻）

```bash
python workers/fit-model-python/server.py --host 127.0.0.1 --port 8765
```

### 2. JSON-Lines `stdio` 子进程模式

```bash
python workers/fit-model-python/server.py --stdio
```

## 协议 JSON Schema

### `GET /health`（或 stdio `action: "health"`）

响应：
```json
{
  "ok": true,
  "status": "ready",
  "modelVersion": "py-fit-v1.0.0",
  "algorithm": "weighted-margin-shrinkage"
}
```

### `POST /fit/score`（或 stdio `action: "score"`）

请求：
```json
{
  "model": { "id": "python-fit-sidecar", "version": "latest" },
  "category": "apparel",
  "offer": {
    "kind": "product",
    "id": "item-1",
    "category": "apparel",
    "title": "牛津纺衬衫",
    "brand": "Sample",
    "sizeChart": {
      "unit": "cm",
      "rows": [
        { "label": "M", "measurements": { "chestCm": 112, "shoulderWidthCm": 47 } },
        { "label": "L", "measurements": { "chestCm": 116, "shoulderWidthCm": 49 } }
      ]
    },
    "attributes": { "fit": "regular" }
  },
  "profile": {
    "body": { "heightCm": 175, "weightKg": 70, "chestCm": 104, "shoulderWidthCm": 46 }
  },
  "history": {
    "feedback": [{ "brand": "Sample", "feedback": "偏小" }]
  }
}
```

响应：
```json
{
  "score": 0.9412,
  "recommendedSize": "M",
  "confidence": 0.72,
  "featureContributions": [
    {
      "feature": "chestCm",
      "weight": 0.42,
      "contribution": 0.4102,
      "detail": "胸围（M码）余量 +8.0cm，目标余量 +6.0cm，得分 0.98"
    }
  ],
  "modelVersion": "py-fit-v1.0.0",
  "notes": ["最优匹配尺码 M（综合加权余量得分 0.94）"]
}
```

### `POST /fit/train`（或 stdio `action: "train"`）

请求：`{ "samples": FitSample[] }`，响应：`{ "id": "python-fit-sidecar", "version": "py-fit-v1.0.0+n..." }`。

## 扩展自定义算法（scikit-learn / LightGBM）

直接在 `workers/fit-model-python/server.py` 中替换 `score_offer(payload: Dict[str, Any]) -> Dict[str, Any]` 与 `train_samples(payload: Dict[str, Any]) -> Dict[str, Any]`，保持返回字段（`score`、`recommendedSize`、`confidence`、`featureContributions`、`modelVersion`）不变即可与 `@freestyle/adapter-fit-python` 无缝对接。
