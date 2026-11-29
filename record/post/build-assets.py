# 参赛帖子配图生成脚本
# 用法：python record/post/build-assets.py
# 产出：record/post/assets/*.jpg|*.png（等比缩放 + 隐私裁切 + JPEG 压缩）

import os
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "record", "post", "assets")
os.makedirs(OUT, exist_ok=True)


def find(*parts):
    """按路径片段查找文件，避开 Git Bash 控制台的编码问题。"""
    for dirpath, _dirnames, filenames in os.walk(ROOT):
        rel = os.path.relpath(dirpath, ROOT)
        for fn in filenames:
            p = os.path.join(rel, fn).replace("\\", "/")
            if all(part in p for part in parts) and p.lower().endswith((".png", ".jpg")):
                return os.path.join(dirpath, fn)
    raise FileNotFoundError(parts)


def save_jpg(img, name, width, quality=80):
    if img.width > width:
        h = round(img.height * width / img.width)
        img = img.resize((width, h), Image.LANCZOS)
    path = os.path.join(OUT, name)
    img.convert("RGB").save(path, "JPEG", quality=quality, optimize=True, progressive=True)
    print(f"{name:20s} {img.width}x{img.height} {os.path.getsize(path)//1024} KB")


# 1) 工作台界面（1440x900 展示稿）
UI = [
    ("01-home.jpg", ("acceptance-s10", "r06_downloads")),
    ("02-cards.jpg", ("acceptance-s09", "e2_cards")),
    ("03-backtrace.jpg", ("acceptance-s09", "e2_backtrace")),
    ("04-compare.jpg", ("acceptance-s09", "e2_compare")),
    ("05-protocol.jpg", ("acceptance-s10", "r08_protocol")),
    ("06-record.jpg", ("acceptance-s10", "r08_record")),
    ("07-analysis.jpg", ("acceptance-s09", "e3_analysis")),
    ("08-table.jpg", ("acceptance-s09", "e3_table")),
    ("09-contextmap.jpg", ("acceptance-s09", "e4_contextmap")),
    ("10-chat.jpg", ("acceptance-s10", "r05_public")),
]
for name, key in UI:
    save_jpg(Image.open(find(*key)), name, 1200, 80)

# 2) 早期界面：裁掉浏览器标签栏与书签栏（含个人书签），保留工作区画面
p = find("frontend-fix", "B2_")
img = Image.open(p)
img = img.crop((0, 165, img.width, img.height))
save_jpg(img, "11-early-ui.jpg", 1500, 82)

# 3) Qoder 会话评审（无隐私内容，原样缩放）
save_jpg(Image.open(find("review", "review01")), "12-qoder-review.jpg", 1200, 82)

# 4) 阶段推进：裁掉右侧面板（残留另一工作区路径）
p = find("stage1-9", "stage3")
img = Image.open(p)
save_jpg(img.crop((0, 0, 2100, img.height)), "13-stage-push.jpg", 1500, 82)

# 5) 仓库初始化：裁掉左侧工作区栏（含其它项目名与账号名）
p = find("initiate", "git_init")
img = Image.open(p)
save_jpg(img.crop((385, 0, img.width, img.height)), "14-git-init.jpg", 1500, 82)

# 6) 吉祥物「迹芽」
p = find("proposals", "组装预览")
img = Image.open(p).convert("RGBA")
img = img.resize((420, 420), Image.LANCZOS)
path = os.path.join(OUT, "00-mascot.png")
img.save(path, "PNG", optimize=True)
print(f"{'00-mascot.png':20s} {img.width}x{img.height} {os.path.getsize(path)//1024} KB")
