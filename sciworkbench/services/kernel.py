"""Built-in analysis templates that accept data on stdin and emit a JSON receipt."""
import json
import math
import re
import sys


def observation(raw):
    value = str(raw).strip()
    if re.fullmatch(r"0\s*\(sank immediately\)|sank immediately|立即下沉", value, re.I):
        return {"kind": "immediate", "raw": value, "value": None}
    match = re.fullmatch(r"(>=|<=|>|<|≥|≤)?\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*\(sank\))?", value)
    if not match or not math.isfinite(float(match[2])):
        return {"kind": "missing" if value in {"", "-", "—", "NA", "N/A"} else "unknown",
                "raw": value, "value": None}
    limit = {">": "lower", ">=": "lower", "≥": "lower", "<": "upper", "<=": "upper", "≤": "upper"}
    return {"kind": limit.get(match[1], "exact"), "raw": value, "value": float(match[2])}


def paired(rows):
    output, omitted = [], []
    items = {}
    for index, row in enumerate(rows):
        label = row[0].strip()
        items.setdefault(label.casefold(), []).append((index, label, row[1:]))
    for key, pairs in items.items():
        for index, label, values in pairs:
            before, after = (observation(value) for value in values)
            if not key or len(pairs) > 1:
                omitted.append({"sourceRow": index, "reason": "对象缺失" if not key else "对象重复，配对口径需核对"})
                continue
            usable = {"exact", "lower", "upper", "immediate"}
            if before["kind"] not in usable or after["kind"] not in usable:
                omitted.append({"sourceRow": index, "reason": "两列缺少可比的成对读数"})
                continue
            diff = after["value"] - before["value"] if before["kind"] == after["kind"] == "exact" else None
            output.append({"label": label, "sourceRow": index, "x": before, "y": after,
                           "delta": diff if diff is not None and math.isfinite(diff) else None})
    return output, omitted


def series(rows):
    output, omitted = [], []
    for index, row in enumerate(rows):
        x, y = (observation(value) for value in row)
        if x["kind"] != "exact" or y["kind"] != "exact":
            omitted.append({"sourceRow": index, "reason": "横纵坐标需为精确数字"})
            continue
        output.append({"label": row[0], "sourceRow": index, "x": x, "y": y, "delta": None})
    return sorted(output, key=lambda row: row["x"]["value"]), omitted


payload = json.load(sys.stdin)
print("LOCUS_PYTHON_READY", flush=True)
result, omissions = {"paired_values": paired, "series": series}[payload["recipe"]](payload["rows"])
json.dump({"python": sys.version.split()[0], "rows": result, "omitted": omissions}, sys.stdout, ensure_ascii=False, allow_nan=False)
