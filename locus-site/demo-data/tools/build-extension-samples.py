from pathlib import Path
from csv import writer
from PIL import Image, ImageDraw, ImageFont
import fitz

root = Path(__file__).resolve().parent.parent / "originals" / "extension"
root.mkdir(parents=True, exist_ok=True)
times = [0, 60, 120, 180, 300]
runs = [
    [(10, 10, 10, 10), (9, 8, 10, 9), (8, 6, 9, 8), (7, 5, 9, 7), (5, 3, 8, 6)],
    [(10, 10, 10, 10), (9, 7, 10, 9), (7, 6, 9, 8), (6, 4, 8, 7), (4, "", 7, 5)],
    [(10, 10, 10, 10), (8, 8, 10, 9), (7, 5, 9, 7), (6, 4, 8, 6), (4, 2, 7, 5)],
]
headers = ["批次", "重复", "观测时间", "鲜样静水漂浮数", "鲜样扰动漂浮数", "干样静水漂浮数", "干样扰动漂浮数", "每组起始数", "水温", "资料性质", "配对标识"]
rows = [["DW-EXT-01", rep, t, *counts, 10, temp, "教学模拟", f"DW-EXT-01 / R{rep} / {t} 秒"]
        for rep, (series, temp) in enumerate(zip(runs, (22.1, 22.0, 22.2)), 1)
        for t, counts in zip(times, series)]
with (root/"measurements.csv").open("w", encoding="utf-8", newline="") as f:
    writer(f, lineterminator="\n").writerows([headers, *rows])
with (root/"database-observations.csv").open("w", encoding="utf-8", newline="") as f:
    csv = writer(f, lineterminator="\n")
    csv.writerow(["实验批次与重复", "观察时间（秒）", "处理组", "水面条件", "仍漂浮数量（个）", "资料性质"])
    for batch, rep, t, fs, fw, ds, dw, *_ in rows:
        for treatment, surface, value in [("新鲜组","静水",fs),("新鲜组","扰动",fw),("干燥组","静水",ds),("干燥组","扰动",dw)]:
            csv.writerow([f"{batch} / R{rep}", t, treatment, surface, value, "教学模拟"])

font_path = Path("C:/Windows/Fonts/segoepr.ttf")
if not font_path.exists():
    font_path = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf")
font = ImageFont.truetype(str(font_path), 37)
small = ImageFont.truetype(str(font_path), 24)
img = Image.new("RGB", (1100,835), "#fff9eb")
ink = ImageDraw.Draw(img)
ink.text((80,43), "LOCUS · TEACHING SIMULATION / LAB NOTES", fill="#875842", font=small)
lines = ["Batch: DW-EXT-01", "Repeat: 1     Time: 90 s", "Initial count: 10 per group", "Fresh still: 8     Fresh disturbed: 7",
         "Dried still: 10     Dried disturbed: 8", "Water temperature: 22.1 C",
         "One extra time point, recorded by hand.", "At 300 s, repeat 2, fresh disturbed was not read."]
for i,line in enumerate(lines):
    y=101+84*i
    ink.line((76,y+59,1023,y+59), fill="#e3d5b9", width=2)
    size = small if i >= 6 else font
    ink.text((86+i%3*5,y),line,font=size,fill="#40384a")
img.save(root/"handwritten.png", optimize=True)

doc=fitz.open()
p=doc.new_page(width=595,height=842)
p.draw_rect(fitz.Rect(0,0,595,842), color=None, fill=(0.984,0.963,0.917))
p.draw_rect(fitz.Rect(43,43,552,796), color=(0.73,0.61,0.47), width=0.8)
pdf_font_path = Path("C:/Windows/Fonts/simhei.ttf")
pdf_font = "locus-cn" if pdf_font_path.exists() else "china-s"
if pdf_font_path.exists():
    p.insert_font(fontname=pdf_font, fontfile=str(pdf_font_path))
def write(label,y,size=12,color=(0.25,0.20,0.17)):
    p.insert_text((62,y),label,fontsize=size,fontname=pdf_font,color=color)
def block(title,y,lines):
    write(title,y,15,(0.54,0.27,0.20))
    for index,text in enumerate(lines):
        write(text,y+24+19*index,11.5)
write("研迹 LOCUS · 评委实操样例",77,12,(0.54,0.27,0.20))
write("海水漂浮延伸实验方案",114,25)
write("批次 DW-EXT-01  ·  版本 1  ·  数据为教学模拟",145,12)
block("一、研究问题",184,[
    "在相同观测时点，干燥处理和水面扰动是否改变仍漂浮的样本数？",
    "依据达尔文对漂浮时间的观察提出延伸问题。读数仅用于工作台试用。",
])
block("二、分组与可比条件",258,[
    "四组为鲜样静水、鲜样扰动、干样静水、干样扰动。各组起始 10 个。",
    "共 3 次独立重复，同次重复内四组使用同种材料与相同容器、水深。",
    "模拟海水盐度为 35 克/升，水温约 22 摄氏度。静水组保持静置。",
    "扰动组按统一节律轻摇。在指定时点计数仍至少部分露出水面的样本。",
])
block("三、执行步骤",372,[
    "1. 编制样本批次与重复编号，确认每组起始数，记下实际水温。",
    "2. 同时入水并启动计时。分别维持静水和受扰动条件。",
    "3. 在 0、60、120、180、300 秒读取四组仍漂浮数。读取后保存原表。",
    "4. 第 1 次重复在 90 秒另作手写观察。第 2 次重复的 300 秒",
    "   鲜样扰动组因遮挡未完成读数，原表保留空白，记录中标为未测。",
])
block("四、记录字段与核对判据",503,[
    "文本：批次、资料性质。整数：重复、观测时间（秒）、每组起始数（个）。",
    "数值：水温（摄氏度）、鲜样静水漂浮数（个）、鲜样扰动漂浮数（个）、",
    "干样静水漂浮数（个）、干样扰动漂浮数（个）。四项读数分别保留。",
    "手写别名：Batch、Repeat、Time、Initial count、Water temp。",
    "Fresh still、Fresh disturbed、Dried still、Dried disturbed。",
    "另见手写全称 Water temperature，单位为摄氏度。",
    "所有记录的性质填为方案说明所标注的教学模拟。计数范围为 0 至起始数。",
])
block("五、配套记录与分析",668,[
    "本批有手写观察图片和计数 CSV。对表头与字段后保留每次重复的原始行。",
    "仅有手写材料时，可使用其明确读数生成记录表。其他时点保持缺失。",
    "比较前确认时点与重复。缺读数的组合保留缺测信息，按可用配对描述。",
    "报告以漂浮计数为指标。此样包没有萌发读数。",
])
write("DW-EXT-01   /   公开样例   /   保存依据与原始读数",775,10,(0.54,0.27,0.20))
doc.set_metadata({"title":"研迹 LOCUS · 海水漂浮延伸实验方案","author":"LOCUS","subject":"DW-EXT-01 教学模拟"})
if pdf_font_path.exists():
    doc.subset_fonts()
doc.save(root/"protocol.pdf",garbage=4,deflate=True)
print("3 files generated; 15 instrument rows, 1 handwritten row; one instrument readout missing")

