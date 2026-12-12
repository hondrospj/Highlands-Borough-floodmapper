"""Reconcile every published municipal inlet with physical pipe routes to a receiving outlet."""
import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path

import pipes

INVENTORY = pipes.INPUT / 'grate_routes.geojson'
TOLERANCE_M = 0.25  # PDF symbol/endpoint rounding, including adjoining sheets.


def read(path):
    return json.loads(path.read_text())


def inventory(pdf):
    from pypdf import PdfReader
    if hashlib.sha256(pdf.read_bytes()).hexdigest() != pipes.PDF_SHA256:
        raise ValueError('Unexpected version of the georeferenced municipal network')
    pages = PdfReader(pdf).pages
    segments, inlets = [], []
    for sheet in range(1, len(pages)):
        for layer, geom in pipes.extract_page(pages[sheet], include_undirected=True):
            if layer in ('Gravity Main', 'Culvert'):
                segments.append((geom[0], geom[-1]))
            elif layer == 'Inlet':
                inlets.append((sheet, geom))
    endpoints = sorted({a for line in segments for a in line})
    graph = defaultdict(set)
    for a, b in segments:
        graph[a].add(b)
        graph[b].add(a)
    for i, a in enumerate(endpoints):
        for b in endpoints[i+1:]:
            if (b[0] - a[0]) * 84000 > TOLERANCE_M:
                break
            if pipes.metres(a, b) <= TOLERANCE_M:
                graph[a].add(b)
                graph[b].add(a)
    # Only endpoints form junctions. A road crossing or a nearby unconnected grate
    # cannot join pipes. Gravity arrows describe discharge and do not break continuity.
    def matches(xy):
        return [p for p in endpoints if pipes.metres(p, xy) <= TOLERANCE_M]
    def component(nodes):
        visited = set(nodes)
        queue = list(visited)
        while queue:
            new = graph[queue.pop()] - visited
            visited.update(new)
            queue.extend(new)
        return visited
    routes = defaultdict(set)
    outlets = read(pipes.INPUT / 'outfall_review.json')['outfalls']
    for o in outlets:
        for end in component(matches(o['coordinates'])):
            routes[end].add(o['outfallId'])
    state = read(pipes.INPUT / 'njdep_inlets.json')['records']
    peers = defaultdict(list)
    for row in state:
        distance, position = min((pipes.metres(row['xy'], pt), pt) for _, pt in inlets)
        peers[position].append({'id':row['id'], 'distanceM':round(distance, 1)})
    surveys = {tuple(r['coordinates']): r for r in read(pipes.INPUT / 'surveyed_rims.json')['records']}
    if not surveys.keys() <= {xy for _,xy in inlets}:
        raise ValueError('Unmatched surveyed grate')
    out = []
    for sheet, xy in inlets:
        attached = matches(xy)
        ids = sorted({oid for node in attached for oid in routes[node]})
        props = {'id':f's{sheet:02d}/{xy[0]:.7f},{xy[1]:.7f}', 'sheet':sheet,
                 'onPipeEndpoint':bool(attached), 'mappedOutfalls':ids}
        if xy in peers:
            props['nearbyStateRecords'] = peers[xy]
        if xy in surveys:
            rec = surveys[xy]
            props.update(surveyRimFtNAVD88=rec['rimFtNAVD88'], rimSource=rec['source'])
        out.append({'type':'Feature', 'geometry':{'type':'Point','coordinates':xy}, 'properties':props})
    if len(out) != 478 or len(outlets) != 23:
        raise ValueError('Municipal inventory coverage changed')
    return {'type':'FeatureCollection', 'features':out}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pdf', type=Path)
    pipes.write_json(INVENTORY, inventory(parser.parse_args().pdf))
