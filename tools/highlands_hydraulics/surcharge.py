"""Build a separate rim-controlled, grate-only source grid for the live screening map."""
import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess

import numpy as np
from osgeo import gdal

import build as b
import pipes
import terrain as t


def closest_street(xy, roads):
    best = (float('inf'), '')
    for name, vertices in roads:
        for (ax, ay), (bx, by) in zip(vertices, vertices[1:]):
            x, y = (ax-xy[0])*84880, (ay-xy[1])*111045
            dx, dy = (bx-ax)*84880, (by-ay)*111045
            d2 = dx*dx+dy*dy
            fraction = max(0, min(1, -(x*dx+y*dy)/d2)) if d2 else 0
            best = min(best, ((x+fraction*dx)**2+(y+fraction*dy)**2, name))
    return best[1]


def build(work, out):
    inventory = json.loads((pipes.INPUT/'grate_routes.geojson').read_text())
    outlets = {r['outfallId']:r for r in json.loads((pipes.INPUT/'outfall_review.json').read_text())['outfalls']}
    state = {r['id']:r for r in json.loads((pipes.INPUT/'njdep_outfalls.json').read_text())['outfalls']}
    gate = json.loads((pipes.INPUT/'sources.json').read_text())['jonesCreek']
    roads = [(f['properties']['PRIMENAME'], f['geometry']['coordinates']) for f in
             json.loads(b.ROAD_CENTERLINES.read_text())['features'] if f['properties']['PRIMENAME'] != 'Unnamed Segment']
    ground = gdal.Open(str(work/'bare_earth_navd88_ft.tif')).ReadAsArray()
    ground[ground == t.NO_DATA] = np.nan
    np.round(ground,2,out=ground)
    surface = np.memmap(work/'surface.i16',dtype='<i2',mode='r',shape=t.SHAPE)
    physical = np.memmap(work/'terrain.i16',dtype='<i2',mode='r',shape=t.SHAPE)
    seeds, counts = {}, Counter()
    def receiving_head(oid):
        o = outlets[oid]
        if oid in pipes.JONES_OUTFALLS:
            tail = b.locate(gate['seawardSample'])
            return int(surface[tail]), 'Jones Creek tidal gate'
        if o['distanceToTidalPolygonM'] > 10:
            return b.UNREACHED, 'receiving water unresolved'
        if oid == 'NJG0147885O0063582':
            return 5, 'shore pipe invert 0.41 ft NAVD88, rounded up'
        if (state.get(oid,{}).get('outfallStructure') or '').strip().lower() == 'bulkhead':
            return -32767, 'tidal bulkhead outlet'
        terminal = b.locate(o['coordinates'])
        if terminal is None:
            return b.UNREACHED, 'off grid'
        if o['distanceToTidalPolygonM'] > 0 or o['sheet'] in (3,16):
            return int(surface[terminal]), 'modeled shore access'
        return -32767, 'mapped tidal water'
    for f in inventory['features']:
        p=f['properties']
        xy=f['geometry']['coordinates']
        rc=b.locate(xy)
        z=float(ground[rc]) if rc is not None else float('nan')
        p['street']=closest_street(xy,roads)
        p['groundFtNAVD88']=round(z,2) if np.isfinite(z) else None
        p['rimBasis']='existing-condition survey' if 'surveyRimFtNAVD88' in p else 'bare-earth DEM at inlet'
        p['rimFtNAVD88']=p.get('surveyRimFtNAVD88',p['groundFtNAVD88'])
        p['status']='pipe_endpoint_missing' if not p['onPipeEndpoint'] else 'receiving_outlet_unresolved'
        p['activationFtNAVD88']=None
        candidates=[]
        for oid in p['mappedOutfalls']:
            tail, basis = receiving_head(oid)
            p.setdefault('terminalEvidence',[]).append({'outfall':oid,'control':outlets[oid].get('control','unknown'),
                'exposure':basis,'minimumExternalFtNAVD88':tail/10 if -32767<tail<b.UNREACHED else None})
            if tail != b.UNREACHED:
                candidates.append(tail)
        if candidates and np.isfinite(z):
            rim10 = int(np.ceil(p['surveyRimFtNAVD88']*10-1e-8)) if 'surveyRimFtNAVD88' in p else int(np.rint(z*10))
            sill = max(rim10,int(physical[rc]),min(candidates))
            if sill <= b.MAX_STAGE:
                i=int(rc[0]*t.SHAPE[1]+rc[1]);seeds[i]=min(seeds.get(i,b.UNREACHED),sill)
                p.update(status='connected_surcharge',activationFtNAVD88=sill/10)
            else:
                p['status']='above_model_range'
        elif candidates:
            p['status']='missing_terrain'
        p['marker-color'] = {'connected_surcharge':'#176ab1', 'receiving_outlet_unresolved':'#cc861f'}.get(p['status'], '#697582')
        counts[p['status']]+=1
    # Isolate these sources from coastal surface inflow. Permanent tidal-water
    # interiors cannot carry an inland grate pulse around the shoreline.
    dry = work/'surcharge-no-coast.u8'
    with dry.open('wb') as f:
        f.truncate(int(np.prod(t.SHAPE)))
    _, core = t.water_masks()
    terrain_file = work/'surcharge-land.i16'
    with terrain_file.open('wb') as stream:
        for r in range(0,t.SHAPE[0],128):
            tile=physical[r:r+128].copy()
            tile[core[r:r+128]]=b.MISSING
            stream.write(tile.tobytes())
    del core
    head = b.solve(work,'surcharge',seeds,terrain_file,boundary_path=dry)
    sec_path=work/'surcharge.seconds.i16'
    subprocess.run([str(work/'travel'),str(t.SHAPE[1]),str(t.SHAPE[0]),str(head.filename),str(dry),
                    str(work/'travel_roads.u8'),str(work/'surcharge.txt'),str(sec_path)],check=True)
    seconds=np.memmap(sec_path,dtype='<i2',mode='r',shape=t.SHAPE)
    for i,sill in seeds.items():
        if head.flat[i] > sill:
            raise ValueError(f'Enabled grate {i} has no land route at its activation elevation')
    mask=gdal.Open(str(t.INPUTS/'display_mask.tif')).ReadAsArray()>0
    # Reuse the live surface sample selection so ground, spill and time coincide.
    pooled=b.pool(ground,[surface,head,seconds],mask)
    if not np.array_equal(pooled[:,:,2][mask]==b.UNREACHED, pooled[:,:,3][mask]==b.UNREACHED):
        raise ValueError('Inconsistent surcharge entry and travel time')
    grid=out/'grate-surcharge.i16.gz'
    b.write_controls(pooled[:,:,2:],grid)
    summary={'sourceMapDate':'2022-07-25','inputSymbols':len(inventory['features']),'mapOutfalls':len(outlets),
             'byStatus':dict(counts),'uniqueGrateSeeds':len(seeds),'surveyedRims':sum('surveyRimFtNAVD88' in f['properties'] for f in inventory['features']),
             'gridSha256':t.digest(grid),'bands':['entryTenthsFtNAVD88','travelSecondsAtReferenceSpeed']}
    inventory['study']=summary
    pipes.write_json(out/'grate-study.geojson',inventory)
    print(json.dumps(summary,indent=2))
    return summary


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work',type=Path,required=True)
    parser.add_argument('--out',type=Path,default=b.ROOT/'assets/highlands-hydraulics')
    args=parser.parse_args()
    build(args.work.resolve(),args.out.resolve())
