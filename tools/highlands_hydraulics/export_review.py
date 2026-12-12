"""Package the new hydraulic grid, evaluator and a local cartographic base in one review file."""
import base64
import io
import json
import argparse
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from osgeo import gdal, osr
import terrain as t
here = Path(__file__).resolve().parent
repo = here.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--work', type=Path, required=True)
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
work = args.work
width,height = t.WIDTH,t.HEIGHT
tran = osr.CoordinateTransformation(t.srs(4326), t.srs(6527))
def points(coords):
    return [(round((x-629945)/5,1),round((575195-y)/5,1)) for x,y,*_ in tran.TransformPoints(coords)]
water,_=t.water_masks()
water=water[t.BUFFER+2:t.BUFFER+5*height:5,t.BUFFER+2:t.BUFFER+5*width:5]
mask=gdal.Open(str(t.INPUTS/'display_mask.tif')).ReadAsArray()>0
land=mask & ~water
shade=np.empty((height,width,3),np.uint8)
shade[:]=[229,230,222]
shade[mask]=[244,242,231]
shade[water]=[191,218,223]
base=Image.fromarray(shade)
draw=ImageDraw.Draw(base)
roads=json.loads((repo/'assets/highlands-data/roads.geojson').read_text())
for f in roads['features']:
    g=f['geometry']
    for line in (g['coordinates'] if g['type']=='MultiLineString' else [g['coordinates']]):
        pts=points(line)
        if len(pts)>1: draw.line(pts,fill=(193,191,178),width=2)
# A few street names locate the waterfront without covering the modeled depths.
labels=[]
for name in ['Waterwitch Avenue','Bay Avenue','Shore Drive','Memorial Parkway','Portland Road']:
    parts=[]
    for f in roads['features']:
        if f['properties']['PRIMENAME'].lower()!=name.lower(): continue
        geom=f['geometry']
        for line in (geom['coordinates'] if geom['type']=='MultiLineString' else [geom['coordinates']]):
            xy=np.asarray(points(line))
            if len(xy)>1: parts.append(xy)
    if not parts: continue
    center=np.median(np.vstack(parts),axis=0)
    line=min(parts,key=lambda v: np.linalg.norm(v.mean(axis=0)-center))
    mid=line.mean(axis=0)
    dx,dy=line[-1]-line[0]
    angle=(np.degrees(np.arctan2(dy,dx))+90)%180-90
    if 70<mid[0]<width-85 and 35<mid[1]<height-35:
        labels.append([name,round(mid[0]),round(mid[1]),round(float(angle),1)])
border=json.loads((repo/'Boundaries/Highlands Borough.geojson').read_text())['geometry']
for ring in border['coordinates']:
    draw.line(points(ring),fill=(155,152,136),width=1)
# Display the same per-cell evidence classification used to produce the DEM.
# Widen the one-foot marks for legibility in the review; the solver uses their native width.
native=gdal.Open(str(work/'bulkhead_status_1ft.tif')).ReadAsArray()
native=native[t.BUFFER:t.BUFFER+height*5,t.BUFFER:t.BUFFER+width*5]
classes=native.reshape(height,5,width,5).max(axis=(1,3))
overlay=np.zeros((height,width,4),np.uint8)
for code,rgb in [(1,(170,105,33)), (2,(112,58,92)), (3,(24,52,55)), (4,(24,52,55)), (5,(24,52,55))]:
    shown=np.asarray(Image.fromarray((classes==code).astype(np.uint8)*255).filter(ImageFilter.MaxFilter(3)))>0
    overlay[shown]=[*rgb,255]
def png_base64(im):
    out=io.BytesIO(); im.save(out,format='PNG'); return base64.b64encode(out.getvalue()).decode()
out=(here/'review.template.html').read_text()
for k,v in {'__EVALUATOR__':(repo/'assets/highlands-hydraulics.js').read_text(),
           '__CONTROL__':base64.b64encode((repo/'assets/highlands-hydraulics/controls.i16.gz').read_bytes()).decode(),
           '__BASE__':png_base64(base),'__LAND__':png_base64(Image.fromarray(land).convert('1')),
           '__WALLIMG__':png_base64(Image.fromarray(overlay)), '__STREET_LABELS__':json.dumps(labels)}.items():
    out=out.replace(k,v)
args.output.parent.mkdir(parents=True,exist_ok=True)
args.output.write_text(out)
