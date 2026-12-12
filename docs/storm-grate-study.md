# Highlands storm-grate study

The borough map book shows **478 inlet symbols**. The physical pipe trace reaches a tidal outlet or a gated tidal channel from **114 grates**, across 13 receiving outlets. A further 345 grates touch a mapped pipe whose receiving outlet could not be established. The remaining 19 lack a coincident mapped pipe endpoint. The inventory represents the published map dated July 25, 2022. New, private or omitted assets may exist. [Borough map book](https://highlandsnj.gov/wp-content/uploads/2024/08/Stormwater-Map-Booklet-Street-2.pdf)

**Explore the inventory.** Blue marks a grate with a modeled backup route, amber marks an unresolved outlet and gray marks a missing pipe endpoint. Click a point for its source sheet, coordinates, nearest street, receiving outlet, local surface elevation and modeled activation level. [Map of all 478 grates](https://github.com/hondrospj/Highlands-Borough-floodmapper/blob/main/assets/highlands-hydraulics/grate-study.geojson) · [Download the GIS inventory](https://hondrospj.github.io/Highlands-Borough-floodmapper/assets/highlands-hydraulics/grate-study.geojson) · [Live flood mapper](https://hondrospj.github.io/Highlands-Borough-floodmapper/)

## John Street at Jackson Street

Four grates around this intersection connect to the Jackson Street outlet, **NJG0147885O0063581**. The lower grate can start to bubble during a smaller tide than the higher grates. Water from that first grate can also travel over the pavement to a neighboring corner. These values are terrain-based estimates of each grate's own activation. [Borough map, sheet 12](https://highlandsnj.gov/wp-content/uploads/2024/08/Stormwater-Map-Booklet-Street-2.pdf#page=13)

| Grate location (latitude, longitude) | Outside level, ft NAVD88 | Mapper equivalent, ft MLLW |
| --- | ---: | ---: |
| 40.400974, −73.984518 | 2.9 | 5.03 |
| 40.400919, −73.984588 | 3.0 | 5.13 |
| 40.400869, −73.984521 | 3.2 | 5.33 |
| 40.400924, −73.984453 | 3.5 | 5.63 |

The Jackson outlet serves 23 of the mapped grates. South Street near Veterans Memorial Park has a separate outlet, **NJG0147885O0063582**, with 17. The park survey records a shore pipe invert of 0.41 ft NAVD88. That is the bottom of the outlet pipe. Street flooding requires water in the system to rise to a grate rim. [Existing park survey, sheet 3](https://highlandsnj.gov/wp-content/uploads/2024/07/240725_Permit-Set-Signed.pdf#page=3)

The borough added the Jackson Street check valve to its installation contract in February 2026 and accepted the completed contract on May 20. A sealing valve blocks reverse river flow. Rainfall or other upstream inflow can still fill a tide-locked pipe until water escapes through a low grate. A leaking or stuck-open valve provides a different potential source of water. The public records do not establish which mechanism occurred during a particular storm. [February change order](https://ecode360.com/HI4100/document/753234501.pdf#page=17) · [May acceptance](https://highlandsnj.gov/wp-content/uploads/2026/05/R-26-121-Acceptance-of-Tide-Valve-Installations-Contract.pdf)

## How the townwide trace was made

The trace uses the georeferenced inlet, gravity-main, culvert and outfall geometry across all 19 detail sheets. Pipe endpoints within 0.25 metre are treated as a junction to accommodate cartographic rounding. Connections follow continuous linework across sheets and in either direction along a pipe. Crossing lines only join at a common endpoint. A street name or a nearby outlet does not establish a route. The 27 state inlet records found under Highlands are county records without assigned outlet IDs. Each lies within five metres of a municipal inlet. Their IDs are included as nearby corroborating records. [Borough stormwater map](https://highlandsnj.gov/departments/stormwater-sewer-street-map-2/) · [NJDEP inlets](https://mapsdep.nj.gov/arcgis/rest/services/applications/MS4_Map/MapServer/3) · [NJDEP outfalls](https://mapsdep.nj.gov/arcgis/rest/services/applications/MS4_Map/MapServer/5)

Eight existing grate rims could be matched to elevations on the 2023 and 2024 surveys. The other 470 use local bare-earth elevation as a proxy. One-foot calculation spacing refines terrain routing. It cannot establish the height of an individual grate to one-foot survey accuracy. A proposed park inlet is excluded. Borough records identify pump stations at North and Valley streets. Unresolved components there and elsewhere are left without a tidal source. The borough map has 23 outlet symbols, while the November 2026 draft environmental assessment describes 25 outfall structures. [Veterans Park survey](https://highlandsnj.gov/wp-content/uploads/2024/07/240725_Permit-Set-Signed.pdf#page=3) · [60 Bay Avenue survey](https://mccmeetingspublic.blob.core.usgovcloudapi.net/hboroughnj-meet-e2c29a91508042b38587aed59247e644/ITEM-Attachment-001-19357a76b0bf40069ab1f299d03e7395.pdf#page=14) · [Borough pump inventory](https://highlandsnj.gov/wp-content/uploads/2023/02/22-06-02-SPPP-Highlands.pdf#page=26) · [Draft environmental assessment](https://highlandsnj.gov/wp-content/uploads/2026/11/EMN-2022-BR-002-0033_Highlands_Monmouth_EA_508.pdf#page=9)

## Receiving outlets and activation ranges

Each range gives the lowest and highest activation level among the connected grates at that outlet. All elevations are feet NAVD88.

| Outlet | Map sheet | Grates | Control evidence | Activation range |
| --- | ---: | ---: | --- | ---: |
| Municipal sheet 1 outlet at −74.000567, 40.409948 | 1 | 7 | Unverified | 6.0–9.2 |
| NJG0147885O0063685 | 3 | 2 | Unverified | 7.5–8.2 |
| NJG0147885O0063687 | 3 | 2 | Unverified | 7.1–8.0 |
| NJG0147885O0063689 | 3 | 3 | Unverified | 6.9–8.1 |
| NJG0147885O0063600 | 6 | 9 | Via the Jones Creek gate | 3.6–4.3 |
| NJG0147885O0063601 | 6 | 7 | Via the Jones Creek gate | 3.7–4.3 |
| NJG0147885O0063584 | 7 | 15 | Check valve recorded | 2.9–3.9 |
| NJG0147885O0063591 | 7 | 11 | Via the Jones Creek gate | 2.9–4.1 |
| NJG0147885O0063708 | 7 | 11 | Check valve recorded | 3.7–7.0 |
| NJG0147885O0063709 | 7 | 4 | Check valve recorded | 4.0–5.6 |
| NJG0147885O0063581 | 12 | 23 | Jackson Street valve contract accepted | 2.9–4.1 |
| NJG0147885O0063582 | 12 | 17 | Unverified | 3.6–12.5 |
| NJG0147885O0063691 | 16 | 3 | Unverified | 7.6–8.2 |

## How to read the flood map

The default map now includes a **possible grate-backup scenario**. At a traced grate, the external water level serves as a proxy for pressure in the pipe. Admission requires the tide to rise above the grate rim, local terrain and any higher receiving-water control. Equality provides zero driving head at the rim. On a timed replay the depth starts at zero and grows at up to **0.6 ft/hour** while head is available. That rate is an assumed local depth-rise limit. Grate discharge, pipe diameters and runoff volumes would be needed for a calibrated flow rate.

Water spreading over land must follow a continuous, four-neighbor route on the one-foot, bulkhead-conditioned terrain. A higher saddle must be crossed and more distant cells receive the pulse later. The five-foot display uses the same terrain sample for the surface and grate calculations. Where both routes supply a cell, the map displays the greater depth. Existing overland filling and drainage rates remain in use. Stored water can persist on the ebb. An isolated historical crest without a timed series shows the potential equilibrium footprint.

The grates are possible sources under the stated assumption, including where a valve or gated channel is documented. The model does not independently calculate internal pipe pressure, local rainfall, a pump operating cycle, pipe storage or valve leakage. A high tide alone can leave a sealed, dry system dry. Field measurements of simultaneous outside level, water inside a connected structure, grate overflow and timed rainfall would distinguish those mechanisms and allow the timing to be calibrated. [Borough flood mitigation plan](https://highlandsnj.gov/wp-content/uploads/2021/09/2021-Flood-Mitigation-Resiliancy-Plan.pdf#page=3)

The source files and build programs are available for reproducing the inventory and the grate-only terrain calculation. [Network extractor](../tools/highlands_hydraulics/grates.py) · [Grate routing calculation](../tools/highlands_hydraulics/surcharge.py) · [Source references](../tools/highlands_hydraulics/inputs/pipes/sources.json)
