"""Render one comparison row per case without altering any source images."""

import json
from pathlib import Path
from random import SystemRandom
import sys

from PIL import Image, ImageDraw, ImageFont, ImageOps


root = Path(sys.argv[1]).resolve()
rows = json.loads((root / "matrix-ranked.json").read_text(encoding="utf-8"))
order_path = root / "blind-order.json"
orders = json.loads(order_path.read_text(encoding="utf-8")) if order_path.exists() else {}
width, height = 378, 620
try:
    font = ImageFont.truetype("DejaVuSans.ttf", 17)
except OSError:
    font = ImageFont.load_default()

outputs = []
for case in dict.fromkeys(row["caseId"] for row in rows):
    cases = [row for row in rows if row["caseId"] == case]
    images = [row for row in cases if row.get("image") and row["status"] in {"baseline", "generated"}]
    if not images:
        continue
    results = []
    for blind in (False, True):
        ordered = cases
        if blind:
            by_config = {row["config"]: row for row in images}
            if set(orders.get(case, [])) != set(by_config):
                order = list(by_config)
                SystemRandom().shuffle(order)
                orders[case] = order
            ordered = [by_config[key] for key in orders[case]]
        panel = Image.new("RGB", (width * len(ordered), height), "#192330")
        draw = ImageDraw.Draw(panel)
        for index, row in enumerate(ordered):
            x = index * width
            title = f"Candidate {index + 1}" if blind else row["config"]
            draw.text((x + 12, 10), title, font=font, fill="#f5f8ff")
            if not row.get("image") or row["status"] not in {"baseline", "generated"}:
                status = row.get("receipt", {}).get("httpStatus")
                message = f"HTTP {status} - no image" if status else row["status"].capitalize()
                draw.text((x + 12, height // 2), message, font=font, fill="#b6c5d8")
                continue
            path = (root / row["image"]).resolve()
            if not path.is_relative_to(root.parent):
                raise ValueError("matrix image is outside eval-runs")
            with Image.open(path) as image:
                photo = ImageOps.contain(image.convert("RGB"), (width - 18, 566), Image.Resampling.LANCZOS)
            panel.paste(photo, (x + (width - photo.width) // 2, 39))
        path = f"{case}-{'blind' if blind else 'matrix'}.png"
        panel.save(root / path)
        results.append(path)
    outputs.append({"id": case, "path": results[0], "blind": results[1]})
order_path.write_text(json.dumps(orders, indent=2), encoding="utf-8")
print(json.dumps(outputs))
