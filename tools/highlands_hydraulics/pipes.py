"""Trace the Borough's mapped gravity drains to coastal outfalls for sensitivity runs.

Runtime only needs links.geojson. To reproduce the extraction, download the source
PDF identified in inputs/pipes/sources.json and run python pipes.py path/to/map.pdf
with pypdf installed. Never join crossing lines or fill gaps between a drain and a pipe.
"""
import argparse
import hashlib
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
INPUT = HERE / 'inputs' / 'pipes'
PDF_SHA256 = '51a88d2fd0222fe4f36dd39cd5555ba31fc7f1e3c8a7e76f20d1d4d6da88fea3'
IDENTITY = (1, 0, 0, 1, 0, 0)
# Borough map sheets 6 and 7 distinguish the engineered Jones Creek channel
# from the separate Captain's Cove marina. These are the six ditch outlets
# upstream of the crossing, including records without traceable inlet branches.
JONES_OUTFALLS = {f'NJG0147885O00{s}' for s in
                  ('63588', '63589', '63591', '63600', '63601', '63697')}
JONES_GATE = 'NJG0147885O0063596'



def model_records():
    """Candidate inlet/outfall pairs. Each hydraulic direction is explicitly opt-in."""
    features = json.loads((INPUT / 'links.geojson').read_text())['features']
    return [dict(f['properties'], inlet=f['geometry']['coordinates']) for f in features]


def compose(m, n):
    a, b, c, d, e, f = m
    g, h, i, j, k, l = n
    return a*g+c*h, b*g+d*h, a*i+c*j, b*i+d*j, a*k+c*l+e, b*k+d*l+f


def transform(matrix, x, y):
    a, b, c, d, e, f = matrix
    return a*x+c*y+e, b*x+d*y+f


def metres(a, b):
    # Local ground scales at 40.4 N; used only for sub-metre geometry reconciliation.
    return math.hypot((a[0]-b[0])*84880, (a[1]-b[1])*111045)


def extract_page(page, *, include_undirected=False):
    # The embedded /VP defines the lon/lat of the four corners of the map frame.
    # Layout margin, legend symbols and annotation never enter the network.
    viewport = page['/VP'][0]
    measure = viewport['/Measure']
    if list(measure['/LPTS']) != [0, 0, 0, 1, 1, 1, 1, 0]:
        raise ValueError('Unexpected georeferencing of the Borough map')
    corners = list(map(float, measure['/GPTS']))
    left, bottom, right, top = map(float, viewport['/BBox'])

    def inside(xy):
        return left <= xy[0] <= right and bottom <= xy[1] <= top

    def geographic(xy):
        x, y = (xy[0]-left)/(right-left), (xy[1]-bottom)/(top-bottom)
        weights = ((1-x)*(1-y), (1-x)*y, x*y, x*(1-y))
        return tuple(round(sum(weights[i]*corners[2*i+k] for i in range(4)), 8)
                     for k in (1, 0))

    form = next(iter(page['/Resources']['/XObject'].values())).get_object()
    names = {k: v.get_object()['/Name'] for k, v in form['/Resources']['/Properties'].items()}
    drawn = []
    layers, stack = [], []
    matrix = IDENTITY
    path, stroke = [], None
    pipe_layers = {'Gravity Main', 'Culvert'} if include_undirected else {'Gravity Main'}
    for raw in form.get_data().splitlines():
        tokens = raw.split()
        if not tokens:
            continue
        op = tokens[-1]
        layer = layers[-1] if layers else None
        if op == b'BDC':
            layers.append(names.get(tokens[-2].decode()))
        elif op == b'EMC':
            layers.pop()
            stroke = None
        elif op == b'q':
            stack.append(matrix)
        elif op == b'Q':
            matrix = stack.pop()
        elif op == b'cm':
            matrix = compose(matrix, map(float, tokens[-7:-1]))
            if layer in pipe_layers and stroke:
                # ArcGIS shortens the drawn stroke to make room for its
                # arrowhead. The glyph origin is the true downstream endpoint.
                tip = transform(matrix, 0, 0)
                length = math.dist(stroke[-1], tip)
                if 0 < length < 8 and any(inside(pt) for pt in stroke):
                    dx, dy = tip[0]-stroke[-1][0], tip[1]-stroke[-1][1]
                    ux, uy = matrix[0], matrix[1]
                    alignment = (dx*ux+dy*uy)/(length*math.hypot(ux, uy))
                    if alignment > .995:
                        coords = [geographic(pt) for pt in [*stroke[:-1], tip]]
                        if include_undirected:
                            drawn[-1] = (layer, coords)
                        else:
                            drawn.append((layer, coords))
                stroke = None
        elif layer in ('Inlet', 'Outfall') and op == b'Do':
            # These layers use centred raster symbols for individual assets.
            center = transform(matrix, .5, .5)
            if inside(center):
                drawn.append((layer, geographic(center)))
        elif layer in pipe_layers:
            if op == b'm':
                path = [transform(matrix, *map(float, tokens[-3:-1]))]
            elif op == b'l':
                path.append(transform(matrix, *map(float, tokens[-3:-1])))
            elif op == b'S' and len(path) >= 2:
                stroke, path = path, []
                if include_undirected:
                    if any(inside(pt) for pt in stroke):
                        drawn.append((layer, [geographic(pt) for pt in stroke]))
                    else:
                        stroke = None
    return drawn


def on_ring(point, ring):
    x, y = point
    inside = False
    for a, b in zip(ring, ring[1:]):
        if (a[1] > y) != (b[1] > y):
            cross_x = a[0] + (y-a[1]) * (b[0]-a[0]) / (b[1]-a[1])
            if x < cross_x:
                inside = not inside
    return inside


def contains(point, rings):
    return on_ring(point, rings[0]) and not any(on_ring(point, hole) for hole in rings[1:])


def shore_distance(point, water):
    if any(contains(point, rings) for rings in water):
        return 0.
    best = math.inf
    for rings in water:
        for ring in rings:
            for a, b in zip(ring, ring[1:]):
                ax, ay = (a[0]-point[0])*84880, (a[1]-point[1])*111045
                dx, dy = (b[0]-a[0])*84880, (b[1]-a[1])*111045
                dot = dx*dx+dy*dy
                t = max(0, min(1, -(ax*dx+ay*dy)/dot)) if dot else 0
                best = min(best, math.hypot(ax+t*dx, ay+t*dy))
    return best


def trace(pages, state, boundary, water):
    # Within each sheet use an 8-cm *drawing* tolerance. This resolves PDF
    # rounding of identical features, not survey accuracy. Cross-sheet joins require either duplicate
    # drawn pipes or a uniquely coincident, explicitly marked inlet junction.
    nodes, page_nodes, edges = [], defaultdict(list), []

    def existing(sheet, xy):
        matches = [i for i in page_nodes[sheet] if metres(xy, nodes[i]) <= .08]
        return matches[0] if len(matches) == 1 else None

    def endpoint(sheet, xy):
        found = existing(sheet, xy)
        if found is not None:
            return found
        page_nodes[sheet].append(len(nodes))
        nodes.append(xy)
        return len(nodes)-1

    for sheet, features in pages.items():
        for kind, geom in features:
            if kind == 'Gravity Main':
                a, b = endpoint(sheet, geom[0]), endpoint(sheet, geom[-1])
                edges.append((sheet, a, b))
    upstream = defaultdict(set)
    for idx, (sheet, a, b) in enumerate(edges):
        upstream[b].add(a)
        for other, c, d in edges[:idx]:
            if sheet != other and metres(nodes[a], nodes[c]) < 1.5 and metres(nodes[b], nodes[d]) < 1.5:
                upstream[a].add(c)
                upstream[c].add(a)
                upstream[b].add(d)
                upstream[d].add(b)

    # Adjacent map sheets have rounded georeferencing. Some original line
    # endpoints just beyond a sheet edge are shared with the next sheet. Link
    # to an explicitly drawn inlet only when a single endpoint in the other
    # sheet coincides within 25 cm (well below the digitized symbol width).
    for sheet, features in pages.items():
        for kind, xy in features:
            if kind != 'Inlet':
                continue
            here = existing(sheet, xy)
            if here is None:
                continue
            for other, candidates in page_nodes.items():
                if other == sheet:
                    continue
                matches = [n for n in candidates if metres(nodes[n], xy) <= .25]
                if len(matches) == 1:
                    there = matches[0]
                    if sum(metres(nodes[there], nodes[n]) <= .25 for n in page_nodes[sheet]) == 1:
                        upstream[here].add(there)
                        upstream[there].add(here)

    inlets = defaultdict(list)
    outfalls = []
    for sheet, features in pages.items():
        for kind, geom in features:
            if kind == 'Inlet' and contains(geom, boundary):
                pos = existing(sheet, geom)
                if pos is not None:
                    inlets[pos].append((sheet, geom))
            elif kind == 'Outfall':
                node = existing(sheet, geom)
                if node is None:
                    # A symbol on a sheet edge may have its connecting pipe
                    # drawn only on the next sheet. Accept a unique sub-25cm
                    # coincidence with the downstream arrow tip.
                    terminals = {b for other, _, b in edges if other != sheet and metres(geom, nodes[b]) <= .25}
                    if len(terminals) == 1:
                        node = terminals.pop()
                outfalls.append((sheet, geom, node))

    # These are the wet sides of the short wall, not its crest or a pipe
    # invert. The 2025 ortho wall midpoint agrees with the registered check
    # valve within 1 m. The opposing samples avoid the 2.5-ft wall raster.
    gate = json.loads((INPUT/'sources.json').read_text())['jonesCreek']
    tail = gate['seawardSample']
    inner = gate['landwardSample']
    links, audit = [], []
    for sheet, xy, node in outfalls:
        # IDs/controls are joined to an OUTFALL symbol, never used to connect
        # a pipe to an inlet. Allow only a unique (<1.5m) state inventory match.
        matches = [s for s in state if metres(s['coordinates'], xy) <= 1.5]
        record = matches[0] if len(matches) == 1 else {}
        identifier = record.get('id') or f'book-{sheet:02d}-{xy[0]:.6f}-{xy[1]:.6f}'
        shore = shore_distance(xy, water)
        account = {'sheet': sheet, 'outfallId': identifier, 'coordinates': xy,
                   'distanceToTidalPolygonM': round(shore, 1), 'matchedInlets': 0,
                   'stateRecordMatched': bool(record)}
        audit.append(account)
        gated_channel = identifier in JONES_OUTFALLS
        if identifier == JONES_GATE:
            account.update(status='gated_channel_boundary', control='recorded_check_valve')
            continue
        if len(matches) > 1 or node is None or (shore > 10 and not gated_channel):
            account['status'] = ('ambiguous_state_outfall' if len(matches) > 1 else
                                 'no_coincident_gravity_endpoint' if node is None else
                                 'receiving_ditch_or_inland_water_unresolved')
            continue
        known_check = bool(record.get('backflowDevice'))
        # The Borough reports tidal-valve replacement at Jackson; missing
        # NJDEP control attributes are insufficient to assert free backflow.
        jackson = identifier == 'NJG0147885O0063581'
        control = 'recorded_check_valve' if known_check else 'municipal_valve_replacement' if jackson else 'unknown'
        seen, todo = set(), [node]
        while todo:
            n = todo.pop()
            if n not in seen:
                seen.add(n)
                todo.extend(upstream[n] - seen)
        chosen = []
        for n in sorted(seen):
            for inlet_sheet, inlet in inlets[n]:
                if any(metres(inlet, old) < 1.5 and inlet_sheet != prev_sheet
                       for prev_sheet, old in chosen):
                    continue
                chosen.append((inlet_sheet, inlet))
        account['status'] = 'traced' if chosen else 'no_mapped_inlet_on_directed_path'
        account['control'] = 'gated_channel' if gated_channel else control
        account['matchedInlets'] = len(chosen)
        for inlet_sheet, inlet in sorted(chosen):
            # Report every shoreline terminal as a potential bank exposure
            # unless the independent NHD water polygon covers its mapped site.
            # Beach outfalls on sheet 3 sit landward of the normal water
            # line shown in the municipal map, as do the riverbank on sheet
            # 16 and the southern shoreline outlet on sheet 12. NHD alone
            # can place these sites on the wet side of the bank.
            beach = sheet in (3, 16) or identifier.endswith('0063582')
            outlet_class = 'beach_bank' if shore or beach or gated_channel else 'waterfront'
            props = dict(id=f'{identifier}:{inlet[0]:.7f},{inlet[1]:.7f}',
                         outfallId=identifier, control=control, sheet=inlet_sheet,
                         outletSheet=sheet, outlet=tail if gated_channel else xy,
                         outletClass=outlet_class, fill=None, outletStage=None,
                         possiblePipeOutlet='rim_proxy',
                         possiblePipeFill=None if (known_check or jackson or gated_channel) else 'rim_proxy',
                         failedGateFill='rim_proxy' if gated_channel else None,
                         failedGateOutlet='rim_proxy' if gated_channel else None)
            if gated_channel:
                props.update(localDischarge=xy, via=JONES_GATE, control='gated_channel')
            links.append({'type':'Feature', 'geometry':{'type':'Point','coordinates':inlet},
                          'properties':props})
    links.append({'type':'Feature', 'geometry':{'type':'Point','coordinates':inner},
                  'properties':dict(id='jones-creek-pool', outfallId=JONES_GATE, control='recorded_check_valve',
                                    kind='channel_pool', sheet=7, outletSheet=7, outlet=tail,
                                    outletClass='beach_bank', fill=None, outletStage=None,
                                    possiblePipeOutlet='rim_proxy', possiblePipeFill=None,
                                    failedGateFill='rim_proxy', failedGateOutlet='rim_proxy')})
    return links, audit


def write_json(path, data):
    path.write_text(json.dumps(data, separators=(',', ':'), allow_nan=False)+'\n')


def main(filename):
    from pypdf import PdfReader

    if hashlib.sha256(filename.read_bytes()).hexdigest() != PDF_SHA256:
        raise ValueError('Different municipal PDF. Review the layers and controls before rebuilding.')
    reader = PdfReader(filename)
    pages = {i: extract_page(p) for i, p in enumerate(reader.pages) if i}
    state = json.loads((INPUT/'njdep_outfalls.json').read_text())['outfalls']
    boundary_file = HERE.parents[1] / 'Boundaries' / 'Highlands Borough.geojson'
    boundary = json.loads(boundary_file.read_text())['geometry']['coordinates']
    water_records = json.loads((HERE/'inputs'/'tidal_water.geojson').read_text())['features']
    water = [f['geometry']['coordinates'] for f in water_records]
    links, audit = trace(pages, state, boundary, water)
    layers = Counter(kind for features in pages.values() for kind, _ in features)
    if len(audit) != 23 or len(state) != 21 or not links:
        raise ValueError('Incomplete source extraction')
    write_json(INPUT/'links.geojson', {'type':'FeatureCollection','features':links})
    active_inlets = {tuple(f['geometry']['coordinates']) for f in links
                     if f['properties'].get('kind') != 'channel_pool'}
    candidate_records = [f for f in links if f['properties'].get('kind') != 'channel_pool']
    eligibility = Counter()
    for features in pages.values():
        for kind, xy in features:
            if kind == 'Inlet':
                if not contains(xy, boundary):
                    eligibility['outside_model_boundary'] += 1
                elif xy in active_inlets:
                    eligibility['matched_tidal_gravity_route'] += 1
                else:
                    eligibility['unresolved_or_non_tidal_route'] += 1
    write_json(INPUT/'outfall_review.json', {'drawnFeaturesByType':dict(layers),
                    'municipalInletReview':dict(eligibility), 'outfalls':audit})
    print(f'{len(candidate_records)} inlet routes plus one channel gate; {len(audit)} outfalls reviewed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('municipal_pdf', type=Path)
    main(parser.parse_args().municipal_pdf)
