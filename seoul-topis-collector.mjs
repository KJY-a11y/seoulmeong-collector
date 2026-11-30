const SEOUL_PROJECTIONS = [
  { longitude: 127, scale: 1, east: 200000, north: 500000 },
  { longitude: 127, scale: 1, east: 200000, north: 600000 },
  { longitude: 127.5, scale: .9996, east: 1000000, north: 2000000 },
];
const RAD = Math.PI / 180;
const A = 6378137;
const F = 1 / 298.257222101;
const E2 = F * (2 - F);
const EP = E2 / (1 - E2);
const E1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
const MERIDIAN = [
  1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256,
  3 * E2 / 8 + 3 * E2 ** 2 / 32 + 45 * E2 ** 3 / 1024,
  15 * E2 ** 2 / 256 + 45 * E2 ** 3 / 1024,
  35 * E2 ** 3 / 3072,
];
const origin = 38 * RAD;
const ORIGIN_DISTANCE = A * (MERIDIAN[0] * origin - MERIDIAN[1] * Math.sin(2 * origin) +
  MERIDIAN[2] * Math.sin(4 * origin) - MERIDIAN[3] * Math.sin(6 * origin));

function inverseKoreanTM(east, north, projection) {
  const m = ORIGIN_DISTANCE + (north - projection.north) / projection.scale;
  const mu = m / (A * MERIDIAN[0]);
  const foot = mu + (3 * E1 / 2 - 27 * E1 ** 3 / 32) * Math.sin(2 * mu) +
    (21 * E1 ** 2 / 16 - 55 * E1 ** 4 / 32) * Math.sin(4 * mu) +
    151 * E1 ** 3 / 96 * Math.sin(6 * mu) + 1097 * E1 ** 4 / 512 * Math.sin(8 * mu);
  const tan = Math.tan(foot), cos = Math.cos(foot);
  const base = 1 - E2 * Math.sin(foot) ** 2;
  const n = A / Math.sqrt(base), r = A * (1 - E2) / base ** 1.5;
  const t = tan ** 2, c = EP * cos ** 2, d = (east - projection.east) / (n * projection.scale);
  const lat = (foot - n * tan / r * (d ** 2 / 2 - (5 + 3 * t + 10 * c - 4 * c ** 2 - 9 * EP) * d ** 4 / 24 +
    (61 + 90 * t + 298 * c + 45 * t ** 2 - 252 * EP - 3 * c ** 2) * d ** 6 / 720)) / RAD;
  const lon = projection.longitude + (d - (1 + 2 * t + c) * d ** 3 / 6 +
    (5 - 2 * c + 28 * t - 3 * c ** 2 + 8 * EP + 24 * t ** 2) * d ** 5 / 120) / (cos * RAD);
  return [lat, lon];
}

export function pointInSeoul(lat, lon) {
  return lat >= 37.34 && lat <= 37.74 && lon >= 126.70 && lon <= 127.22;
}

export function topisCoordinates(x, y, calibration) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (pointInSeoul(y, x)) return [y, x];
  if (pointInSeoul(x, y)) return [x, y];
  if (!calibration) return null;
  const { projection, reversed } = calibration;
  const result = inverseKoreanTM(reversed ? y : x, reversed ? x : y, SEOUL_PROJECTIONS[projection]);
  return pointInSeoul(...result) ? result : null;
}

export function calibrateTopisPoints(spots, archiveSites) {
  const anchors = new Map(archiveSites.map(site => [site.id, site]));
  const residuals = [];
  for (const projection of SEOUL_PROJECTIONS.keys()) for (const reversed of [false, true]) {
    const calibration = { projection, reversed };
    const errors = [];
    for (const spot of spots) {
      const known = anchors.get(spot.id);
      if (!known || !Number.isFinite(spot.x) || !Number.isFinite(spot.y) ||
          pointInSeoul(spot.y, spot.x) || pointInSeoul(spot.x, spot.y)) continue;
      const point = topisCoordinates(spot.x, spot.y, calibration);
      errors.push(point ? Math.hypot((point[0] - known.lat) * 111200, (point[1] - known.lon) * 88300) : Infinity);
    }
    if (errors.length >= 3) {
      errors.sort((a, b) => a - b);
      residuals.push({ ...calibration, error: errors[Math.floor(errors.length / 2)] });
    }
  }
  residuals.sort((a, b) => a.error - b.error);
  const best = residuals[0];
  return best && best.error < 450 && (residuals[1]?.error ?? Infinity) > best.error + 1000
    ? { projection: best.projection, reversed: best.reversed } : null;
}

const TOPIS_NAMES = new Map([
  ['동부간선도로', '동부간선로'], ['경인고속국도', '경인고속도로'],
  ['북부간선도로', '북부간선로'], ['우면산터널', '우면산로'],
]);
export function topisRoadName(name) {
  const key = String(name ?? '').split('(')[0].replace(/[\s·-]+/g, '');
  return TOPIS_NAMES.get(key) ?? key;
}

function shapeLegs(points) {
  const legs = [];
  let [x, z] = points[0] ?? [0, 0];
  let start = 0;
  for (const [nextX, nextZ] of points.slice(1)) {
    const dx = nextX - x, dz = nextZ - z, length = Math.hypot(dx, dz);
    if (length < .25) continue;
    legs.push({ x, z, ux: dx / length, uz: dz / length, length, start });
    start += length;
    x = nextX;
    z = nextZ;
  }
  return legs;
}

export function indexTopisRoads(ways) {
  const roads = new Map();
  for (const [way, [name, kind, grade, oneway, packed]] of ways.entries()) {
    const key = topisRoadName(name);
    if (!key) continue;
    if (!roads.has(key)) roads.set(key, { kind, legs: [] });
    const road = roads.get(key);
    road.kind = Math.max(road.kind, kind);
    const points = [];
    for (let i = 0; i + 1 < packed.length; i += 2) points.push([packed[i] / 4, packed[i + 1] / 4]);
    for (const leg of shapeLegs(points)) road.legs.push({ ...leg, way, grade, oneway });
  }
  return roads;
}

export function matchTopisLink(points, name, roads) {
  const road = roads.get(topisRoadName(name));
  if (!road || points.length < 2) return [];
  const shape = shapeLegs(points.map(([lat, lon]) => [(lon - 126.990) * 8500, (37.558 - lat) * 10700]));
  const spans = new Map();
  let sampled = 0, covered = 0;
  for (const leg of shape) {
    const steps = Math.ceil(leg.length / 3);
    const weight = leg.length / steps;
    for (let step = 0; step < steps; step++) {
      const distance = (step + .5) * weight;
      const x = leg.x + leg.ux * distance, z = leg.z + leg.uz * distance;
      sampled += weight;
      let best = null, cost = 2.7, second = null, nextCost = 2.7;
      for (const route of road.legs) {
        const dot = route.ux * leg.ux + route.uz * leg.uz;
        if (Math.abs(dot) < .86 || (route.oneway && dot < 0)) continue;
        const dx = x - route.x, dz = z - route.z;
        const projection = route.ux * dx + route.uz * dz;
        if (projection < -.55 || projection > route.length + .55) continue;
        const offset = Math.abs(route.uz * dx - route.ux * dz);
        const score = offset + 1.7 * (1 - Math.abs(dot));
        const track = [route.way, dot > 0 ? 1 : 0, route.start + Math.max(0, Math.min(route.length, projection)), route.grade, route.start + route.length];
        if (score < cost) {
          second = best;
          nextCost = cost;
          best = track;
          cost = score;
        } else if (score < nextCost) {
          second = track;
          nextCost = score;
        }
      }
      if (!best || (second && second[3] !== best[3] && nextCost - cost < .35)) continue;
      covered += weight;
      const [way, forward, at] = best;
      const key = way + ':' + forward;
      const range = spans.get(key) ?? [way, forward, at, at];
      range[2] = Math.min(range[2], Math.max(0, at - weight / 2));
      range[3] = Math.max(range[3], Math.min(best[4], at + weight / 2));
      spans.set(key, range);
    }
  }
  return covered >= sampled * .65 && sampled >= 1.5
    ? [...spans.values()].filter(span => span[3] - span[2] >= .6)
      .map(([way, forward, from, to]) => [way, forward, +from.toFixed(2), +to.toFixed(2)])
    : [];
}


const TOPIS_HOUR = 3_600_000;
const TOPIS_MINUTE = 60_000;
const TOPIS_DAY = 24 * TOPIS_HOUR;
const SPEED_INTERVAL = 5 * TOPIS_MINUTE;
const VOLUME_RETRY = 15 * TOPIS_MINUTE;
const WORK_INTERVAL = 15_000;
const LEASE_LENGTH = 29_000;
const TOPIS_DOCUMENT = 'topis/current-v1.json';
export const COLLECTOR_DOCUMENT = 'topis/collector-v1.json';
export const TOPIS_FORECAST_SITES = new Set(['C-04', 'F-02', 'D-35', 'A-09', 'F-08', 'F-09', 'D-03']);
const STATION_ID = /^[A-Z0-9]+(?:-[A-Z0-9]+){1,3}$/;
const LINK_ID = /^[0-9]{5,16}$/;
const AXIS_ID = /^[A-Za-z0-9_-]{1,16}$/;
const TOPIS_ENDPOINT = 'http://openapi.seoul.go.kr:8088/';
const MAX_BODY = 1_250_000;

class TopisError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function topisHour(timestamp) {
  const iso = new Date(timestamp + 9 * TOPIS_HOUR).toISOString();
  return { ymd: iso.slice(0, 10).replaceAll('-', ''), hour: iso.slice(11, 13) };
}

function field(xml, name) {
  const raw = xml.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '\\s*>', 'i'))?.[1]?.trim();
  if (!raw) return null;
  if (raw.startsWith('<![CDATA[') && raw.endsWith(']]>')) return raw.slice(9, -3).trim() || null;
  if (raw.includes('<')) return null;
  return raw.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-f]+|#\d+);/gi, (original, entity) => {
    if (entity[0] === '#') {
      const cp = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return cp >= 32 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : '';
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[entity] ?? original;
  });
}

function integer(value) {
  return value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

function decimal(value) {
  return value !== null && /^-?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) ? Number(value) : null;
}

function xmlPage(xml) {
  const code = field(xml, 'CODE');
  if (code === 'INFO-200') return { total: 0, rows: [] };
  if (code === 'INFO-100') throw new TopisError('key_rejected');
  if (code === 'ERROR-337') throw new TopisError('quota_exceeded');
  if (code !== 'INFO-000') throw new TopisError('upstream_response');
  const total = integer(field(xml, 'list_total_count'));
  const rows = [...xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row\s*>/gi)].map(match => match[1]);
  if (total === null || total < rows.length) throw new TopisError('incomplete_response');
  return { total, rows };
}

function completeRows(xml) {
  const page = xmlPage(xml);
  if (page.total !== page.rows.length) throw new TopisError('incomplete_response');
  return page.rows;
}

export function parseVolume(xml, site, start) {
  const { ymd, hour } = topisHour(start);
  const lanes = [new Map(), new Map()];
  const invalid = [false, false];
  for (const row of completeRows(xml)) {
    if (field(row, 'SPOT_NUM') !== site || field(row, 'YMD') !== ymd ||
        field(row, 'HH')?.padStart(2, '0') !== hour) throw new TopisError('unexpected_observation');
    const direction = integer(field(row, 'IO_TYPE'));
    if (direction !== 1 && direction !== 2) throw new TopisError('unknown_direction');
    const i = direction - 1;
    const lane = integer(field(row, 'LANE_NUM')), volume = integer(field(row, 'VOL'));
    if (lane === null || lane < 1 || lane > 50 || volume === null || lanes[i].has(lane)) {
      invalid[i] = true;
    } else {
      lanes[i].set(lane, volume);
    }
  }
  const values = [null, null], signatures = [null, null];
  for (const [i, list] of lanes.entries()) {
    if (invalid[i] || !list.size || Math.max(...list.keys()) !== list.size) continue;
    const sum = [...list.values()].reduce((a, b) => a + b, 0);
    if (!Number.isSafeInteger(sum)) continue;
    values[i] = sum;
    signatures[i] = [...list.keys()].sort((a, b) => a - b).join(',');
  }
  return { start, values, lanes: signatures };
}

export function parseTopisSpeed(xml, id, checkedAt) {
  const rows = completeRows(xml);
  if (!rows.length) return null;
  if (rows.length !== 1 || field(rows[0], 'LINK_ID') !== id) throw new TopisError('unexpected_observation');
  const speed = decimal(field(rows[0], 'PRCS_SPD')), travelTime = decimal(field(rows[0], 'PRCS_TRV_TIME'));
  if (!(speed > 0 && speed <= 180) || !(travelTime > 0)) return null;
  // TrafficInfo supplies speed and travel time, without an observation timestamp.
  return { speed, travelTime, checkedAt, observedAt: null };
}

function spotFromRow(row) {
  const id = field(row, 'SPOT_NUM'), name = field(row, 'SPOT_NM');
  if (!STATION_ID.test(id ?? '') || id.length > 20 || !name) return null;
  return { id, name: name.slice(0, 100), x: decimal(field(row, 'GRS80TM_X')), y: decimal(field(row, 'GRS80TM_Y')) };
}

function mergeStations(rows, archiveSites) {
  const spots = rows.map(spotFromRow).filter(Boolean);
  if (spots.length !== rows.length || !spots.length || new Set(spots.map(s => s.id)).size !== spots.length) {
    throw new TopisError('incomplete_response');
  }
  const calibration = calibrateTopisPoints(spots, archiveSites);
  const archive = new Map(archiveSites.map(site => [site.id, site]));
  return {
    calibration,
    list: spots.map(spot => {
      const known = archive.get(spot.id);
      const at = topisCoordinates(spot.x, spot.y, calibration) ?? (known && [known.lat, known.lon]);
      return { id: spot.id, name: spot.name, lat: at?.[0] ?? null, lon: at?.[1] ?? null,
        tunnel: known?.tunnel ?? /터널|지하/.test(spot.name), directions: known?.directions ?? {} };
    }).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

async function boundedXML(fetchTopis, url, timeout, headers = {}) {
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await fetchTopis(url, {
      headers: { Accept: 'application/xml, text/xml', ...headers }, redirect: 'error', signal,
    });
    if (response.status === 429) throw new TopisError('quota_exceeded');
    if (!response.ok) throw new TopisError('upstream_http_' + response.status);
    if (Number(response.headers.get('content-length')) > MAX_BODY || !response.body) throw new TopisError('upstream_response');
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let body = '', size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw new TopisError('upstream_response');
      }
      body += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    // Fetch errors and provider bodies can contain credentials or request URLs.
    if (error instanceof TopisError) throw error;
    if (signal.aborted || /timed?\s*out|timeout/i.test(error?.message ?? '')) throw new TopisError('upstream_timeout');
    if (/disallowed|not allowed|blocked by|prohibited/i.test(error?.message ?? '')) throw new TopisError('upstream_policy');
    throw new TopisError('upstream_unreachable');
  }
}

function topisClient(key, fetchTopis, relay) {
  const deadline = Date.now() + 22_000;
  let calls = 0;
  let stop = null;

  async function read(service, parts = [], first = 1, last = 1000) {
    if (stop) throw new TopisError(stop);
    const path = [service, first, last, ...parts.map(encodeURIComponent)].join('/') + '/';
    const endpoint = relay ? new URL(path, relay.url).href : TOPIS_ENDPOINT + encodeURIComponent(key) + '/xml/' + path;
    for (let attempt = 0; attempt < 2; attempt++) {
      const timeLeft = deadline - Date.now();
      if (calls >= 44 || timeLeft < 800) throw new TopisError('work_budget');
      calls++;
      try {
        const xml = await boundedXML(fetchTopis, endpoint, Math.min(timeLeft, service === 'SpotInfo' ? 8000 : 5000),
          relay ? { Authorization: 'Bearer ' + relay.token } : {});
        // Validate provider status once here so a key rejection stops the whole batch.
        xmlPage(xml);
        if (key && xml.includes(key) || relay && xml.includes(relay.token)) throw new TopisError('upstream_response');
        return xml;
      } catch (error) {
        if (['key_rejected', 'quota_exceeded'].includes(error.code)) stop = error.code;
        if (attempt || !/^upstream_(unreachable|timeout|http_5)/.test(error.code)) throw error;
      }
    }
  }

  async function all(service, parts) {
    let rows = [], total = null;
    for (let first = 1; total === null || first <= total; first += 1000) {
      const page = xmlPage(await read(service, parts, first, first + 999));
      total ??= page.total;
      if (total !== page.total || total > 20_000 || page.rows.length !== Math.min(1000, total - first + 1)) {
        throw new TopisError('incomplete_response');
      }
      rows = rows.concat(page.rows);
    }
    return rows;
  }
  return { read, all, get stop() { return stop; }, get remaining() { return Math.max(0, 44 - calls); } };
}

function newTopisDocument() {
  return { nextRun: 0, lockedUntil: 0, checkedAt: null, updatedAt: null, catalogAt: null, catalog: [], calibration: null,
    volume: {}, discovery: { at: 0, divisions: null, axes: {}, queue: {}, matched: {} }, speed: {}, problems: {}, probes: null };
}

function keepVolume(row, history) {
  const same = history.find(item => item.start === row.start);
  const zeroConfirmed = row.values.map((volume, i) =>
    volume === 0 && same?.values[i] === 0 && same.lanes[i] === row.lanes[i]);
  const accepted = { ...row, zeroConfirmed, checkedAt: same?.checkedAt ?? row.checkedAt };
  // A repeated incomplete response must not overwrite the previously stored lanes.
  if (same) {
    for (const [i, count] of row.values.entries()) {
      const hadVerifiedZero = same.values[i] === 0 && same.zeroConfirmed[i];
      if (count === null || (count === 0 && !zeroConfirmed[i] && same.values[i] > 0) ||
          (same.lanes[i]?.length ?? 0) > (row.lanes[i]?.length ?? 0)) {
        accepted.values[i] = same.values[i];
        accepted.lanes[i] = same.lanes[i];
        accepted.zeroConfirmed[i] = hadVerifiedZero;
      }
    }
  }
  return [...history.filter(item => item.start !== row.start), accepted].sort((a, b) => b.start - a.start).slice(0, 28);
}

export function confirmedTopisHistory(rows) {
  const expected = [0, 1].map(i => {
    const positive = rows.filter(row => row.values[i] > 0 && row.lanes[i]);
    const largest = positive.reduce((best, row) => row.lanes[i].length > best.length ? row.lanes[i] : best, '');
    // Confirm the full lane set on two separate hourly replies. A shrinking set is
    // treated as incomplete until the published lane layout can be verified.
    return positive.filter(row => row.lanes[i] === largest).length >= 2 ? largest : null;
  });
  return rows.map(row => ({
    start: row.start, checkedAt: row.checkedAt,
    values: row.values.map((volume, i) =>
      expected[i] && row.lanes[i] === expected[i] && (volume !== 0 || row.zeroConfirmed?.[i]) ? volume : null),
    lanes: expected.map((lanes, i) => row.lanes[i] === lanes ? lanes : null),
  }));
}

function volumeWork(doc, stations, start, now, forecastSites, historyHours) {
  const work = [];
  for (const { id } of stations) {
    const slot = doc.volume[id] ?? { attempts: {}, rows: [] };
    const rows = confirmedTopisHistory(slot.rows);
    const latest = rows.find(row => row.start === start);
    const last = slot.attempts[start];
    let hour, priority;
    if (!last || (!latest?.values.some(Number.isFinite) && now - last >= VOLUME_RETRY)) {
      hour = start;
      priority = last ? 1 : 0;
    } else if (!latest?.values.some(Number.isFinite)) {
      hour = [1, 2, 3].map(i => start - i * TOPIS_HOUR).find(time => !slot.attempts[time]);
      priority = 2;
    }
    if (hour === undefined && historyHours > 1 && forecastSites.has(id)) {
      hour = Array.from({ length: historyHours - 1 }, (_, i) => start - (i + 1) * TOPIS_HOUR)
        .find(time => !slot.attempts[time]);
      priority = 3;
    }
    if (hour !== undefined) work.push({ id, hour, priority, slot });
  }
  return work.sort((a, b) => a.priority - b.priority);
}

async function batches(items, action) {
  const errors = [];
  let results = 0;
  for (let first = 0; first < items.length; first += 5) {
    const settled = await Promise.allSettled(items.slice(first, first + 5).map(action));
    for (const result of settled) {
      if (result.status === 'fulfilled') results++;
      else errors.push(result.reason?.code ?? 'upstream_response');
    }
    if (!results && errors.length && errors.every(code => code === errors[0] &&
        (/^upstream_(unreachable|timeout|policy|http_)/.test(code) || ['key_rejected', 'quota_exceeded', 'work_budget'].includes(code)))) break;
  }
  return { results, error: errors.find(code => code !== 'work_budget') ?? null };
}

function newDiscovery(now) {
  return { at: now, divisions: null, axes: {}, queue: {}, matched: {} };
}

async function discoverLinks(doc, client, roads, now, maximum) {
  const discovery = doc.discovery;
  if (!discovery.divisions) {
    const list = await client.all('RoadDivInfo');
    discovery.divisions = list.map(row => ({ id: field(row, 'ROAD_DIV_CD'), done: false }))
      .filter(division => AXIS_ID.test(division.id ?? ''));
    if (!discovery.divisions.length) throw new TopisError('road_catalog_empty');
    return true;
  }
  const divisions = discovery.divisions.filter(division => !division.done).slice(0, Math.min(maximum, 3));
  if (divisions.length) {
    const result = await batches(divisions, async division => {
      const list = await client.all('RoadInfo', [division.id]);
      for (const row of list) {
        const name = field(row, 'AXIS_NAME'), id = field(row, 'AXIS_CD');
        const road = roads.get(topisRoadName(name));
        if (road && AXIS_ID.test(id ?? '')) discovery.axes[id] ??= { id, name, kind: road.kind, done: false };
      }
      division.done = true;
    });
    if (result.error) throw new TopisError(result.error);
    return true;
  }
  const axes = Object.values(discovery.axes).filter(axis => !axis.done).sort((a, b) => b.kind - a.kind);
  const pending = Object.entries(discovery.queue).filter(([, link]) => !link.done && (link.next ?? 0) <= now);
  if (!pending.length && !axes.length) return false;
  if (axes.length && pending.length < 24) {
    const result = await batches(axes.slice(0, 3), async axis => {
      const rows = await client.all('LinkWithLoad', [axis.id]);
      for (const row of rows) {
        const id = field(row, 'LINK_ID');
        if (LINK_ID.test(id ?? '')) discovery.queue[id] ??= { name: axis.name, done: false };
      }
      axis.done = true;
    });
    if (result.error) throw new TopisError(result.error);
  }
  const result = await batches(Object.entries(discovery.queue)
    .filter(([, link]) => !link.done && (link.next ?? 0) <= now).slice(0, Math.min(maximum, client.remaining)), async ([id, link]) => {
    try {
      const list = await client.all('LinkVerInfo', [id]);
      const vertices = new Map();
      for (const row of list) {
        const seq = integer(field(row, 'VER_SEQ'));
        const point = topisCoordinates(decimal(field(row, 'GRS80TM_X')), decimal(field(row, 'GRS80TM_Y')), doc.calibration);
        if (field(row, 'LINK_ID') !== id || seq === null || !point || vertices.has(seq)) throw new TopisError('invalid_link_geometry');
        vertices.set(seq, point);
      }
      const points = [...vertices.entries()].sort(([a], [b]) => a - b).map(([, point]) => point);
      const spans = matchTopisLink(points, link.name, roads);
      if (spans.length) discovery.matched[id] = { name: link.name, spans };
      link.done = true;
    } catch (error) {
      if (error.code === 'invalid_link_geometry') {
        link.done = true;
      } else {
        if (error.code !== 'work_budget') link.next = now + VOLUME_RETRY;
        throw error;
      }
    }
  });
  if (result.error) throw new TopisError(result.error);
  return true;
}

function collectionStatus(doc, busy, observed, speeds, latest, now) {
  const error = doc.problems.catalog ?? doc.problems.volume;
  if (error) return observed || speeds ? 'partial' : error;
  if (observed || speeds) return latest || speeds ? 'ok' : 'delayed';
  if (busy || !doc.checkedAt || now - doc.checkedAt < WORK_INTERVAL && doc.nextRun - now <= WORK_INTERVAL) return 'collecting';
  return 'no_observation';
}

export function topisSnapshot(doc, { now, site, archiveSites, bundle, forecastForSite }) {
  const target = Math.floor(now / TOPIS_HOUR) * TOPIS_HOUR, latest = target - TOPIS_HOUR;
  const catalog = doc.catalog;
  const observations = {};
  let observed = 0, current = 0, newest = null;
  let selectedHistory = [];
  for (const { id } of catalog) {
    const history = confirmedTopisHistory(doc.volume[id]?.rows ?? []);
    if (id === site) selectedHistory = history;
    const directions = [0, 1].map(i => {
      const sample = history.find(row => Number.isFinite(row.values[i]));
      return sample ? { value: sample.values[i], start: sample.start, end: sample.start + TOPIS_HOUR,
        receivedAt: sample.checkedAt ?? null } : null;
    });
    if (directions.every(row => row === null)) continue;
    observations[id] = directions;
    observed++;
    if (directions.some(sample => sample?.start === latest)) current++;
    for (const sample of directions) if (sample) newest = Math.max(newest ?? 0, sample.end);
  }
  const links = Object.entries(doc.discovery.matched).flatMap(([id, link]) => {
    const sample = doc.speed[id]?.last;
    return sample ? [{ id, ...link, ...sample }] : [];
  });
  const freshSpeeds = links.filter(link => now - link.checkedAt <= 3 * SPEED_INTERVAL).length;
  const forecast = {
    start: target, end: target + TOPIS_HOUR,
    ...(selectedHistory.some(row => row.start === latest && row.values.some(Number.isFinite))
      ? forecastForSite(bundle, site, selectedHistory, target)
      : { status: 'observation_delayed', values: [null, null] }),
  };
  return {
    status: collectionStatus(doc, doc.lockedUntil > now, observed, freshSpeeds, current, now),
    checkedAt: doc.checkedAt, updatedAt: doc.updatedAt, catalogAt: doc.catalogAt, catalog,
    catalogSource: doc.catalogAt ? 'SpotInfo' : catalog.length ? 'archive' : null,
    checks: doc.probes,
    observations, speeds: links, speedStatus: doc.problems.speed ?? doc.problems.links ?? null, forecast, site,
    coverage: { stations: catalog.length, mapped: catalog.filter(spot => spot.lat !== null).length,
      observed, current, newestEnd: newest, speedLinks: Object.keys(doc.discovery.matched).length, freshSpeeds },
    retryAfter: doc.nextRun - now <= 2 * WORK_INTERVAL ? 20 : Math.min(60, Math.max(20, Math.ceil((doc.nextRun - now) / 1000))),
    source: 'TOPIS',
  };
}

async function checkProviderEndpoints(key, fetchTopis, relay, checkedAt) {
  const probe = topisClient(key, fetchTopis, relay);
  const earlier = Date.UTC(2026, 9, 15, 9); // The historical interval previously checked on TOPIS.
  const { ymd, hour } = topisHour(earlier);
  const results = await Promise.allSettled([
    probe.read('VolInfo', ['C-04', ymd, hour], 1, 100).then(xml => parseVolume(xml, 'C-04', earlier)),
    probe.read('TrafficInfo', ['1220003800'], 1, 10).then(xml => parseTopisSpeed(xml, '1220003800', checkedAt)),
  ]);
  return {
    checkedAt,
    volume: results[0].status === 'fulfilled'
      ? results[0].value.values.some(Number.isFinite) ? 'ok' : 'no_data' : results[0].reason.code ?? 'upstream_response',
    speed: results[1].status === 'fulfilled' ? results[1].value ? 'ok' : 'no_data' : results[1].reason.code ?? 'upstream_response',
  };
}

export async function probeLocalTopis({ key, fetchTopis = fetch, now = Date.now() }) {
  const client = topisClient(key, fetchTopis, null);
  async function probe(action) {
    try {
      const data = await action();
      return data === null ? { status: 'no_data' } : { status: 'ok', data };
    } catch (error) {
      return { status: error?.code ?? 'upstream_response' };
    }
  }
  const catalogPromise = probe(async () => {
    const list = await client.all('SpotInfo');
    return list.length || null;
  });
  const speedPromise = probe(async () => parseTopisSpeed(
    await client.read('TrafficInfo', ['1220003800'], 1, 10), '1220003800', now,
  ));
  const volumeAt = start => probe(async () => {
    const { ymd, hour } = topisHour(start);
    const row = parseVolume(await client.read('VolInfo', ['C-04', ymd, hour], 1, 100), 'C-04', start);
    return row.values.some(Number.isFinite) ? row : null;
  });
  const latest = Math.floor(now / TOPIS_HOUR) * TOPIS_HOUR - TOPIS_HOUR;
  let volume = await volumeAt(latest);
  for (let lag = 1; lag <= 3 && volume.status === 'no_data'; lag++) {
    volume = await volumeAt(latest - lag * TOPIS_HOUR);
  }
  const archive = volume.status === 'no_data' ? await volumeAt(Date.UTC(2026, 9, 15, 9)) : null;
  return { catalog: await catalogPromise, speed: await speedPromise, latest, volume, archive };
}

export function createTopisService({ archiveSites, loadWays, fetchTopis, now, getModel, forecastForSite, forecastSites }) {
  let roadIndex;
  async function collect(doc, key, checkedAt, relay) {
    const client = topisClient(key, fetchTopis, relay);
    doc.checkedAt = checkedAt;
    let writeData = false;
    if ((!doc.catalogAt || checkedAt - doc.catalogAt >= TOPIS_DAY) && (doc.nextCatalogRun ?? 0) <= checkedAt) {
      try {
        const { list, calibration } = mergeStations(await client.all('SpotInfo'), archiveSites);
        doc.catalog = list;
        doc.catalogAt = checkedAt;
        doc.calibration = calibration;
        doc.nextCatalogRun = 0;
        for (const id of Object.keys(doc.volume)) if (!list.some(s => s.id === id)) delete doc.volume[id];
        doc.problems.catalog = null;
        writeData = true;
      } catch (error) {
        doc.problems.catalog = error?.code ?? 'upstream_response';
        doc.nextCatalogRun = checkedAt + (client.stop === 'quota_exceeded' ? 30 : 4) * TOPIS_MINUTE;
        if (!client.stop && !doc.catalogAt && (!doc.probes || checkedAt - doc.probes.checkedAt >= TOPIS_HOUR)) {
          doc.probes = await checkProviderEndpoints(key, fetchTopis, relay, checkedAt);
          if (['ok', 'no_data'].includes(doc.probes.volume)) doc.catalog = archiveSites;
        }
        if (client.stop || !doc.catalog.length) {
          doc.nextRun = doc.nextCatalogRun;
          return;
        }
      }
    }
    const start = Math.floor(checkedAt / TOPIS_HOUR) * TOPIS_HOUR - TOPIS_HOUR;
    const model = await getModel().catch(() => null);
    const work = volumeWork(doc, doc.catalog, start, checkedAt, forecastSites, model?.length ?? 0);
    if (work.length) {
      const result = await batches(work.slice(0, 24), async ({ id, hour, slot }) => {
        const { ymd, hour: hh } = topisHour(hour);
        const row = { ...parseVolume(await client.read('VolInfo', [id, ymd, hh]), id, hour), checkedAt: now() };
        slot.attempts[hour] = checkedAt;
        for (const at of Object.keys(slot.attempts)) if (Number(at) < start - 27 * TOPIS_HOUR) delete slot.attempts[at];
        if (row.values.some(Number.isFinite)) {
          slot.rows = keepVolume(row, slot.rows);
          writeData = true;
        }
        doc.volume[id] = slot;
      });
      doc.problems.volume = result.error;
    }
    if (!client.stop && client.remaining >= 5) {
      const due = Object.keys(doc.discovery.matched).filter(id => (doc.speed[id]?.next ?? 0) <= checkedAt);
      due.sort((a, b) => (doc.speed[a]?.next ?? 0) - (doc.speed[b]?.next ?? 0));
      if (due.length) {
        const batch = await batches(due.slice(0, Math.min(16, client.remaining - 3)), async id => {
          const slot = doc.speed[id] ?? { last: null };
          try {
            const sample = parseTopisSpeed(await client.read('TrafficInfo', [id]), id, now());
            if (sample) {
              slot.last = sample;
              writeData = true;
            }
            slot.next = now() + SPEED_INTERVAL;
          } catch (error) {
            if (error.code !== 'work_budget') slot.next = checkedAt + SPEED_INTERVAL;
            throw error;
          } finally {
            doc.speed[id] = slot;
          }
        });
        doc.problems.speed = batch.error;
      }
    }
    let finding = false;
    if (!client.stop && client.remaining >= 5) {
      try {
        roadIndex ??= loadWays().then(indexTopisRoads).catch(error => { roadIndex = null; throw error; });
        const roads = await roadIndex;
        if (!doc.discovery.at) doc.discovery = newDiscovery(checkedAt);
        finding = await discoverLinks(doc, client, roads, checkedAt, Math.min(7, client.remaining - 3));
        doc.problems.links = null;
      } catch (error) {
        if (error.code !== 'work_budget') doc.problems.links = error.code ?? 'map_unavailable';
      }
    }
    if (writeData) doc.updatedAt = now();
    const nextVolume = volumeWork(doc, doc.catalog, start, now(), forecastSites, model?.length ?? 0);
    const speedDue = Object.keys(doc.discovery.matched).reduce((soon, id) => Math.min(soon, doc.speed[id]?.next ?? 0), Infinity);
    const next = Math.min((Math.floor(checkedAt / VOLUME_RETRY) + 1) * VOLUME_RETRY, speedDue);
    const pause = client.stop === 'quota_exceeded' ? 30 * TOPIS_MINUTE : client.stop ? 5 * TOPIS_MINUTE :
      doc.problems.volume && !writeData ? 2 * TOPIS_MINUTE : WORK_INTERVAL;
    doc.nextRun = Math.max(now() + pause, nextVolume.length || finding ? 0 : next);
  }

  return async function getTopis({ site, bucket, key, relayURL, relayToken, context, mode = 'direct' }) {
    const timestamp = now();
    const empty = newTopisDocument();
    if (!bucket) return { status: 'storage_missing' };
    let relay = null;
    if (mode === 'direct' && relayURL) {
      try {
        const url = new URL(relayURL.endsWith('/') ? relayURL : relayURL + '/');
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
            !/^[A-Za-z0-9_-]{32,128}$/.test(relayToken ?? '')) return { status: 'relay_config_invalid' };
        relay = { url, token: relayToken };
      } catch {
        return { status: 'relay_config_invalid' };
      }
    } else if (mode !== 'read-collector') {
      if (!key || key.toLowerCase() === 'sample') return { status: 'key_missing' };
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) return { status: 'key_invalid' };
    }
    try {
      const document = mode === 'direct' ? TOPIS_DOCUMENT : COLLECTOR_DOCUMENT;
      const object = await bucket.get(document);
      const doc = object ? await object.json() : empty;
      const bundle = await getModel().catch(() => null);
      const snapshot = value => topisSnapshot(value, { now: timestamp, site, archiveSites, bundle, forecastForSite });
      if (mode === 'read-collector') {
        const payload = snapshot(doc);
        if (!doc.checkedAt) payload.status = 'collector_waiting';
        else if (timestamp > doc.nextRun + 2 * TOPIS_MINUTE && timestamp >= doc.lockedUntil) {
          payload.status = 'collector_delayed';
        }
        return payload;
      }
      if (doc.nextRun > timestamp || doc.lockedUntil > timestamp) return snapshot(doc);
      const claim = await bucket.put(document, JSON.stringify({ ...doc, lockedUntil: timestamp + LEASE_LENGTH }), {
        onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: '*' },
      });
      if (!claim) return snapshot({ ...doc, lockedUntil: timestamp + WORK_INTERVAL });
      const refresh = async () => {
        try {
          await collect(doc, key, timestamp, relay);
        } catch {
          doc.problems.catalog = 'upstream_response';
          doc.nextRun = now() + 2 * TOPIS_MINUTE;
        }
        doc.lockedUntil = 0;
        const saved = await bucket.put(document, JSON.stringify(doc), { onlyIf: { etagMatches: claim.etag } });
        if (!saved) throw new TopisError('cache_write_conflict');
      };
      if (context?.waitUntil) {
        // Readers get the previous confirmed values while the shared job runs.
        const payload = snapshot({ ...doc, lockedUntil: timestamp + LEASE_LENGTH });
        context.waitUntil(refresh().catch(() => {}));
        return payload;
      }
      await refresh();
      return snapshot(doc);
    } catch {
      return { status: 'storage_error' };
    }
  };
}

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const SITE_URL = 'https://seoul-meong-traffic-2026.novelbush64.chatgpt.site/';
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const HOUR_MS = 3_600_000;
const statusText = {
  ok: '응답 확인', no_data: '해당 시간 또는 구간에 자료 없음',
  key_rejected: '서울시에서 인증키를 거부함', quota_exceeded: '서울시 API 호출 한도 도달',
  upstream_unreachable: 'TOPIS에 연결하지 못함', upstream_timeout: 'TOPIS 응답 시간 초과',
  upstream_policy: '이 실행 환경에서 TOPIS 접근이 제한됨', upstream_response: 'TOPIS 응답 형식 확인 필요',
  incomplete_response: '일부 행이 누락된 응답', work_budget: '연결 확인 제한 시간 초과',
  collecting: '수집 중', partial: '일부 조회 지연', delayed: '최신 시간대 집계 대기',
  no_observation: '아직 검증된 시간대가 없음', storage_error: '서울멍과 동기화 실패',
};

class CollectorRequestError extends Error {
  constructor(status) {
    super('collector_request_failed');
    this.status = status;
  }
}

export function createCollectorBucket(base, token, request = fetch) {
  const url = new URL('api/topis-collector', base);
  const send = (method, options = {}) => request(url, {
    method, body: options.body, headers: { Authorization: 'Bearer ' + token, ...options.headers },
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  function etag(response) {
    const tag = response.headers.get('ETag')?.match(/^"([A-Za-z0-9_-]{1,128})"$/)?.[1];
    if (!tag) throw new CollectorRequestError(502);
    return tag;
  }
  return {
    async get(key) {
      if (key !== COLLECTOR_DOCUMENT) throw new Error('invalid_cache_key');
      const response = await send('GET');
      if (response.status === 204) return null;
      if (response.status === 200) return { etag: etag(response), json: () => response.json() };
      await response.body?.cancel();
      throw new CollectorRequestError(response.status);
    },
    async put(key, body, { onlyIf } = {}) {
      if (key !== COLLECTOR_DOCUMENT) throw new Error('invalid_cache_key');
      const headers = { 'Content-Type': 'application/json' };
      if (onlyIf?.etagMatches) headers['If-Match'] = '"' + onlyIf.etagMatches + '"';
      if (onlyIf?.etagDoesNotMatch === '*') headers['If-None-Match'] = '*';
      const response = await send('PUT', { headers, body });
      if (response.status === 204) return { etag: etag(response) };
      await response.body?.cancel();
      if (response.status === 412) return null;
      throw new CollectorRequestError(response.status);
    },
  };
}

function kst(timestamp) {
  return new Date(timestamp + 9 * HOUR_MS).toISOString().slice(0, 16).replace('T', ' ') + ' KST';
}

async function readKey() {
  const fromEnvironment = process.env.SEOUL_API_KEY?.trim();
  if (fromEnvironment) return fromEnvironment;
  if (!process.stdin.isTTY) throw new Error('key_env_required');
  process.stdout.write('서울시 API 인증키를 붙여넣고 Enter를 누르세요. 입력은 화면에 표시되지 않습니다.\n');
  const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const terminal = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 });
  try {
    return (await terminal.question('')).trim();
  } finally {
    terminal.close();
  }
}

async function readCollectorToken() {
  const configured = process.env.TOPIS_COLLECTOR_TOKEN?.trim();
  if (configured) {
    if (!TOKEN_FORMAT.test(configured)) throw new Error('token_invalid');
    return configured;
  }
  const directory = join(homedir(), '.seoulmeong');
  const filename = join(directory, 'collector-token');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(filename, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw new Error('token_storage_error');
  }
  const token = (await readFile(filename, 'utf8')).trim();
  if (!TOKEN_FORMAT.test(token)) throw new Error('token_invalid');
  return token;
}

async function showChecks(key) {
  console.log('서울시 TOPIS 공식 API에 연결하는 중입니다.');
  const { catalog, speed, latest, volume, archive } = await probeLocalTopis({ key });
  console.log('관측망 SpotInfo · ' + (catalog.data ? catalog.data + '개 지점 응답' : statusText[catalog.status] ?? catalog.status));
  console.log('최신 완료 시간대 시작 · ' + kst(latest));
  for (const [name, result] of [['성산대교 최근 4시간 VolInfo', volume], ['성산대교 10월 15일 VolInfo', archive]]) {
    if (!result) continue;
    const row = result.data;
    console.log(name + ' · ' + (row
      ? kst(row.start) + '부터 1시간 · 응답에 포함된 차로 합계 ' + row.values.map(value => value ?? '—').join(' / ')
      : statusText[result.status] ?? result.status));
  }
  console.log('공식 예제 링크 TrafficInfo · ' + (speed.data
    ? speed.data.speed + ' km/h · ' + kst(speed.data.checkedAt) + ' 조회'
    : statusText[speed.status] ?? speed.status));
  if (volume.data?.start !== latest) process.exitCode = 2;
}

async function readSiteAsset(path, convert) {
  const response = await fetch(new URL(path, SITE_URL), { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error('site_assets_unavailable');
  return convert(response);
}

async function runCollector(key) {
  const token = await readCollectorToken();
  const fingerprint = createHash('sha256').update(token).digest('hex');
  const bucket = createCollectorBucket(SITE_URL, token);
  let waiting = null;
  for (;;) {
    try {
      const existing = await bucket.get(COLLECTOR_DOCUMENT);
      // A GET returns the current document only after the Site accepts this collector's token.
      if (existing) await existing.json();
      break;
    } catch (error) {
      const reason = error.status === 401 || error.status === 404 ? 'pairing' : 'connection';
      if (waiting !== reason) {
        if (reason === 'pairing') {
          console.log('이 기기의 서울멍 연결 지문을 등록하면 수집이 시작됩니다. 아래 지문만 공유하세요.');
          console.log(fingerprint);
        } else {
          console.log('서울멍 연결을 기다리고 있습니다. 30초마다 다시 확인합니다.');
        }
        waiting = reason;
      }
      await delay(30_000);
    }
  }
  console.log('서울멍 수집기 연결 확인. 종료하려면 Ctrl+C를 누르세요.');
  const archiveSites = await readSiteAsset('assets/traffic-catalog-2026.json', async response => (await response.json()).sites);
  const collect = createTopisService({
    archiveSites,
    loadWays: () => readSiteAsset('assets/seoul-osm-network.bin', async response =>
      JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer()), { maxOutputLength: 32 * 1024 * 1024 })).ways),
    fetchTopis: fetch,
    now: Date.now,
    getModel: async () => ({ length: 24 }),
    forecastForSite: () => ({ status: 'model_missing', values: [null, null] }),
    forecastSites: TOPIS_FORECAST_SITES,
  });
  let lastLog = 0, lastResult = '';
  for (;;) {
    const snapshot = await collect({ site: null, key, bucket, mode: 'collector' });
    const { current = 0, stations = 0, observed = 0, freshSpeeds = 0 } = snapshot.coverage ?? {};
    const message = [statusText[snapshot.status] ?? snapshot.status,
      '최신 교통량 ' + current + '/' + stations + '개 지점',
      '유효 관측 ' + observed + '개 지점',
      '최근 속도 ' + freshSpeeds + '개 구간'].join(' · ');
    if (message !== lastResult || Date.now() - lastLog > 5 * 60_000) {
      console.log(kst(Date.now()) + ' · ' + message);
      lastResult = message;
      lastLog = Date.now();
    }
    await delay((snapshot.retryAfter ?? 30) * 1000);
  }
}

async function main([option]) {
  if (option === '--help' || option === '-h') {
    console.log('node seoul-topis-collector.mjs --check  최근 관측과 TOPIS 연결 확인\n' +
      'node seoul-topis-collector.mjs          서울멍에 관측 보내기');
    return;
  }
  if (option && option !== '--check') throw new Error('option_invalid');
  const key = await readKey();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(key) || key.toLowerCase() === 'sample') throw new Error('key_invalid');
  if (option === '--check') await showChecks(key);
  else await runCollector(key);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    const messages = {
      key_invalid: '서울시에서 발급받은 실제 인증키를 입력해 주세요.',
      key_env_required: '이 실행 환경에서는 SEOUL_API_KEY를 환경변수로 설정해 주세요.',
      token_invalid: '이 기기의 서울멍 연결 토큰을 읽지 못했습니다.',
      token_storage_error: '사용자 홈 폴더에 서울멍 연결 토큰을 저장하지 못했습니다.',
      site_assets_unavailable: '서울멍을 열 수 있는 네트워크에서 다시 실행해 주세요.',
      option_invalid: '명령 형식은 --help로 확인할 수 있습니다.',
    };
    console.error(messages[error.message] ?? '수집기를 실행하는 중 오류가 발생했습니다.');
    process.exitCode = 1;
  });
}
