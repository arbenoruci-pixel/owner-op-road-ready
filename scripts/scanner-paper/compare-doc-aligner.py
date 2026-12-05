"""Make labelled BOL/POD scenes for the browser comparison. Optional real scanned
pages stay local; their photographed backgrounds and perspective remain simulated."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

parser = argparse.ArgumentParser()
parser.add_argument("output", type=Path)
parser.add_argument("--bol", type=Path)
parser.add_argument("--pod", type=Path)
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
w, h = 700, 900
yy, xx = np.mgrid[:h, :w]
rng = np.random.default_rng(20261204)


def form(purpose):
    page = Image.new("RGB", (680, 880), "white")
    ink = ImageDraw.Draw(page)
    font = lambda size: ImageFont.truetype("DejaVuSans.ttf", size)
    ink.text((24, 19), "BILL OF LADING" if purpose == "bol" else "PROOF OF DELIVERY", font=font(35), fill=24)
    ink.text((26, 78), "Reference   DEMO-12345678", font=font(23), fill=32)
    ink.line((18, 113, 664, 113), fill="black", width=3)
    for i, heading in enumerate(("Shipper", "Receiver", "Carrier")):
        x = 20 + i * 215
        ink.rectangle((x, 132, x+210, 300), outline="black", width=2)
        ink.text((x+8, 141), heading, font=font(20), fill=38)
        for j, line in enumerate(("Sample office", "Freight division", "100 Sample Street")):
            ink.text((x+8, 185+27*j), line, font=font(15), fill=44)
    for y in range(350, 675, 45):
        ink.line((18, y, 664, y), fill="black", width=2)
        ink.text((28, y+8), "Goods           Pallets          Gross weight         Received", font=font(16), fill=40)
    ink.rectangle((22, 709, 658, 858), outline="black", width=2)
    ink.text((30, 721), "Driver / receiver signature", font=font(20), fill=20)
    ink.line([(139, 820), (163, 799), (145, 841), (180, 806), (175, 828), (215, 814), (252, 821), (277, 810)], fill=(20, 32, 90), width=3)
    ink.text((35, 842), "DEMO 12345678       DRIVER COPY", font=font(11), fill=40)
    return page


def homography(a, b):
    rows, values = [], []
    for (x,y),(u,v) in zip(a,b):
        rows.extend(([x,y,1,0,0,0,-x*u,-y*u],[0,0,0,x,y,1,-x*v,-y*v]))
        values.extend([u,v])
    return np.linalg.solve(rows, values)


scenes = [
    ("dark", [[100,80],[581,100],[610,811],[85,805]], 65, 0, 4),
    ("pale-shadow", [[89,116],[595,81],[634,778],[113,825]], 221, 63, 6),
    ("seat-texture", [[103,122],[603,161],[569,835],[58,759]], 108, 46, 18),
    ("steep-perspective", [[227,157],[546,61],[635,762],[52,831]], 160, 33, 8),
    ("small-sheet", [[234,278],[506,252],[528,636],[220,650]], 128, 8, 9),
    ("partial-page", [[-72,154],[544,82],[618,856],[-42,870]], 128, 25, 9),
    ("no-page", [], 135, 30, 6),
]
rows=[]
for purpose in ("bol", "pod"):
    original = getattr(args,purpose)
    page = Image.open(original).convert("RGB").resize((680,880)) if original else form(purpose)
    for name, quad, gray, shade, texture in scenes:
        base = gray + 6*np.sin(xx/117)+4*np.cos(yy/91)+rng.uniform(-texture,texture,(h,w))
        if name == "seat-texture":
            base += 9*np.sin(xx/2.1)+4*np.sin(yy/2.8)
        rgb = np.stack([base+3,base+1,base-3], axis=-1)
        critical=[]
        if quad:
            paper = [(0,0),(679,0),(679,879),(0,879)]
            # For constructed forms these bound the printed reference and footer/signature.
            # For imported pages they are only near-margin probes.
            forward = np.append(homography(paper,quad),1).reshape(3,3)
            for px,py in ((25,73),(540,109),(28,846),(382,856),(137,800),(280,842)):
                x,y,z=forward @ [px,py,1]
                critical.append(dict(x=x/z/(w-1),y=y/z/(h-1)))
            matrix = homography(quad, paper)
            out = np.asarray(page.transform((w,h),Image.Transform.PERSPECTIVE,matrix,
                                             Image.Resampling.BICUBIC), dtype=float)
            cut = Image.new("L",(w,h))
            ImageDraw.Draw(cut).polygon([tuple(p) for p in quad],fill=255)
            mask = np.asarray(cut)>0
            light = 1 - (shade/255)*np.clip(1-(xx-.42*yy)/420,0,1)
            rgb[mask] = (out*light[...,None]+rng.normal(0,1.7,(h,w,1)))[mask]
        target = f"{purpose}-{name}.jpg"
        Image.fromarray(np.uint8(np.clip(rgb,0,255))).save(args.output/target,quality=92)
        rows.append(dict(purpose=purpose,name=name,file=target,annotated=bool(quad and name!="partial-page"),
                         critical=critical,source="local filed scan + simulated scene" if original else "synthetic",
                         corners=[dict(x=x/(w-1),y=y/(h-1)) for x,y in quad]))
(args.output/"labels.json").write_text(json.dumps(rows))
