// WE SEE YOU
// Photos exist only as canvases in this tab's memory. Nothing here saves them, and the only thing
// that can leave is the postcard, when someone types their own email address and presses send.

const SETTINGS = {
  answerTime: 12000,      // opening questions move on without an answer after this long (ms)
  answerNudges: [4000, 8000],  // "ANSWER THE QUESTION." shows at these times, then again
  scanTime: 10000,        // how long the loading bar takes while they face the screen
  savePhotoEvery: 5000,   // photos on the left side of the homepage
  maxPhotos: 14,          // photos for the file; one more is taken at the reveal, 15 in all
  photoGap: 2500,         // shortest time between any two photos (ms)
  repeatGap: 12000,       // shortest time before the same trigger fires again
  lookAway: 0.17,         // how far the head turns before it counts
  lookAwayTime: 700,
  leanIn: 1.25,           // face gets this much bigger than when they arrived
  smile: 0.5,
  stillTime: 8000,        // no mouse, scroll or keys
  idleReset: 180000,      // wipe everything if someone walks away
};

const $ = (s) => document.querySelector(s);
// SHOW: running on Liam's computer (localhost) for the grad show: camera pre-allowed, postcards emailed, NEXT PERSON resets.
// Anywhere else (the website) it's one visitor on their own device, who has to allow the camera.
const SHOW = ['localhost', '127.0.0.1'].includes(location.hostname);
const PHONE = matchMedia('(pointer: coarse)').matches;
const DEVICE = PHONE ? 'PHONE' : 'COMPUTER', TAP = PHONE ? 'TAP' : 'CLICK';
const video = $('#cam');
const screens = ['read', 'file', 'deid', 'end', 'post'];

let shots = [], log = [], answers = {}, seenAt = {};
let stats = { blinks: 0, away: 0, leans: 0, smiles: 0, left: 0, back: 0, still: 0 };
let phase = 'read', stream = null, tracker = null, FL = null;
let face = null, shapes = {}, faceAt = 0, baseWidths = [], baseWidth = 0;
let trackerState = 'loading', cameraState = 'off', wiped = false;
let lastShot = -1e9, lastBy = {}, awaySince = 0, isAway = false, isLean = false, isSmile = false, isBlink = false;
let lastInput = performance.now(), wasStill = false, deepest = 0, backFrom = null;
let contour = [], oval = [], mesh = [];
let persona = [], personaAt = 0, foundAt = 0, reading = null, gazeSince = 0, gazeWas = '', mouthMoved = false;
let stage = 'ask', liveAt = 0, pending = [], blinksBefore = 0;
const started = performance.now(), startedClock = new Date();
let firstSeen = null, watchedFor = '';   // when the camera first found a face (the subject number); how long they were watched

const secs = (ms) => (ms / 1000).toFixed(1);
const stamp = (t = performance.now()) => {
  const s = Math.floor(Math.max(0, t - started) / 100) / 10;
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};
const note = (text) => { if (!wiped && phase === 'read') log.push({ t: stamp(), text }); };
const plural = (n, one, many = one + 'S') => `${n} ${n === 1 ? one : many}`;

/* ---------- camera ---------- */

async function startCamera() {
  if (stream || wiped) return;
  if (!navigator.mediaDevices?.getUserMedia) { cameraState = 'unsupported'; return; }
  cameraState = 'starting';
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
    if (wiped) { s.getTracks().forEach((t) => t.stop()); return; }
    stream = s;
    s.getVideoTracks()[0].addEventListener('ended', () => { cameraState = 'ended'; });
    video.srcObject = s;
    await video.play();
    cameraState = 'on';
  } catch (e) {
    cameraState = `failed (${e.name})`;
  }
}

function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  cameraState = 'off';
  face = null;
}

const cameraLive = () => !!stream && cameraState === 'on' && video.videoWidth > 0;

async function startTracker() {
  try {
    const mp = await import('./vendor/vision_bundle.mjs');
    FL = mp.FaceLandmarker;
    const files = await mp.FilesetResolver.forVisionTasks('./vendor/wasm');
    const make = (delegate) => FL.createFromOptions(files, {
      baseOptions: { modelAssetPath: './vendor/models/face_landmarker.task', delegate },
      runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true,
    });
    try { tracker = await make('GPU'); } catch { tracker = await make('CPU'); }
    mesh = FL.FACE_LANDMARKS_TESSELATION;
    contour = [...new Set(FL.FACE_LANDMARKS_CONTOURS.flatMap((c) => [c.start, c.end]))];
    // put the face outline in drawing order
    const next = new Map(FL.FACE_LANDMARKS_FACE_OVAL.map((c) => [c.start, c.end]));
    let p = FL.FACE_LANDMARKS_FACE_OVAL[0].start;
    for (let i = 0; i < next.size && p !== undefined; i++) { oval.push(p); p = next.get(p); }
    trackerState = 'on';
  } catch (e) {
    trackerState = `failed (${e.message})`;
  }
}

/* ---------- watching ---------- */

let lastVideoTime = -1;
function look() {
  if (!tracker || !cameraLive() || video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  const now = performance.now();
  let r;
  try { r = tracker.detectForVideo(video, now); } catch (e) { tracker = null; trackerState = `failed (${e.message})`; return; }
  face = r.faceLandmarks?.[0] || null;
  if (!face) {
    awaySince = 0;
    if (foundAt && now - faceAt > 1500) { foundAt = 0; reading = null; homeCanvases.slice(1).forEach(blank); }
    return;
  }
  faceAt = now;
  shapes = Object.fromEntries((r.faceBlendshapes?.[0]?.categories || []).map((c) => [c.categoryName, c.score]));
  if (phase === 'read') { readFace(now); measure(now); if (stage === 'live') think(now); }
}

function readFace(now) {
  firstSeen ||= new Date();
  const a = face[234], b = face[454], nose = face[1];
  const width = Math.abs(b.x - a.x);

  if (!lastBy.ARRIVED) capture('ARRIVED', 'YOU GOT HERE.');
  if (!baseWidth) {
    baseWidths.push(width);
    if (baseWidths.length >= 20) baseWidth = baseWidths.sort((x, y) => x - y)[10];
  }

  const turn = width > 0.001 ? Math.abs((nose.x - Math.min(a.x, b.x)) / width - 0.5) : 0.5;
  if (turn > SETTINGS.lookAway) {
    awaySince ||= now;
    if (!isAway && now - awaySince > SETTINGS.lookAwayTime) {
      isAway = true; stats.away++; note('TURNED AWAY');
      capture('TURNED AWAY', 'YOUR HEAD TURNED FROM THE SCREEN.');
    }
  } else { awaySince = 0; isAway = false; }

  if (baseWidth) {
    const size = width / baseWidth;
    if (!isLean && !isAway && size > SETTINGS.leanIn) {
      isLean = true; stats.leans++; note('LEANED IN');
      capture('LEANED IN', 'YOU MOVED CLOSER.');
    } else if (size < 1.1) isLean = false;
  }

  const smile = ((shapes.mouthSmileLeft || 0) + (shapes.mouthSmileRight || 0)) / 2;
  if (!isSmile && smile > SETTINGS.smile) {
    isSmile = true; stats.smiles++; note('MOUTH CORNERS ROSE');
    capture('MOUTH MOVED', 'THE CORNERS OF YOUR MOUTH ROSE.');
  } else if (smile < 0.25) isSmile = false;

  const blink = ((shapes.eyeBlinkLeft || 0) + (shapes.eyeBlinkRight || 0)) / 2;
  if (!isBlink && blink > 0.5) { isBlink = true; stats.blinks++; } else if (blink < 0.3) isBlink = false;
}

// Crops to the tracked face so people in the background are mostly left out.
function capture(kind, why, force = false) {
  const now = performance.now();
  if (wiped || !cameraLive()) return;
  if (trackerState === 'loading') return;
  if (trackerState === 'on' && (!face || now - faceAt > 1000)) return;
  if (!force && (shots.length >= SETTINGS.maxPhotos || now - lastShot < SETTINGS.photoGap
    || now - (lastBy[kind] ?? -1e9) < SETTINGS.repeatGap)) return;
  lastShot = now; lastBy[kind] = now;

  const vw = video.videoWidth, vh = video.videoHeight;
  const pts = trackerState === 'on' ? face : null;
  let cx = vw / 2, cy = vh / 2, h = vh * 0.9;
  if (pts) {
    const xs = pts.map((p) => p.x * vw), ys = pts.map((p) => p.y * vh);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
    h = Math.max((y1 - y0) * 1.35, (x1 - x0) * 1.5);
  }
  h = Math.min(h, vh, vw / 0.8);
  const w = h * 0.8;
  const x = Math.max(0, Math.min(vw - w, cx - w / 2)), y = Math.max(0, Math.min(vh - h, cy - h / 2));

  const raw = document.createElement('canvas');
  raw.width = 400; raw.height = 500; raw.className = 'raw';
  const c = raw.getContext('2d', { willReadFrequently: true });
  c.translate(400, 0); c.scale(-1, 1);
  c.drawImage(video, x, y, w, h, 0, 0, 400, 500);

  const ring = pts && oval.map((i) => [1 - (pts[i].x * vw - x) / w, (pts[i].y * vh - y) / h]);
  shots.push({
    kind, why, t: stamp(now), raw, neg: negative(raw, c), ring,
    points: pts && contour.map((i) => [1 - (pts[i].x * vw - x) / w, (pts[i].y * vh - y) / h]),
  });
  addToGhost(raw, ring);
}

/* ---------- image treatments ---------- */

function negative(src, sctx) {
  const out = document.createElement('canvas');
  out.width = src.width; out.height = src.height;
  const ctx = out.getContext('2d');
  const img = sctx.getImageData(0, 0, src.width, src.height), d = img.data;
  const hist = new Uint32Array(256), n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) hist[(d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11) | 0]++;
  let lo = 0, hi = 255, sum = 0;
  while (lo < 254 && (sum += hist[lo]) < n * 0.02) lo++;
  sum = 0;
  while (hi > lo + 1 && (sum += hist[hi]) < n * 0.02) hi--;
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 - lo) / (hi - lo);
    const v = Math.pow(1 - Math.max(0, Math.min(1, l)), 1.35) * 255 + (Math.random() - 0.5) * 26;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

const HEAT = (() => {
  const stops = [[0, 20, 8, 70], [0.25, 110, 10, 150], [0.5, 225, 40, 90], [0.72, 255, 130, 10], [0.9, 255, 215, 40], [1, 255, 250, 190]];
  const lut = new Uint8Array(768);
  for (let i = 0; i < 256; i++) {
    const t = Math.pow(i / 255, 1.6);
    let k = 1;
    while (k < stops.length - 1 && t > stops[k][0]) k++;
    const a = stops[k - 1], b = stops[k], f = (t - a[0]) / (b[0] - a[0]);
    for (let j = 0; j < 3; j++) lut[i * 3 + j] = a[j + 1] + (b[j + 1] - a[j + 1]) * f;
  }
  return lut;
})();

// the homepage's three looks (camera, thermal, negative) as ready-made pixels, so the big face stays smooth
const LOOKS = [
  (l) => [l * 0.74, l * 0.74, l * 0.74],
  (l) => [HEAT[l * 3], HEAT[l * 3 + 1], HEAT[l * 3 + 2]],
  (l) => [255 - l, 255 - l, 255 - l],
].map((color) => {
  const px = new Uint8ClampedArray(1024);
  for (let l = 0; l < 256; l++) px.set([...color(l), 255], l * 4);
  return new Uint32Array(px.buffer);
});

const live = $('#live'), lctx = live.getContext('2d');
const work = document.createElement('canvas'), heat = document.createElement('canvas');
work.width = heat.width = 640; work.height = heat.height = 480;
const wctx = work.getContext('2d', { willReadFrequently: true }), hctx = heat.getContext('2d');

// Gray room, thermal face: the treatment from the protest spread.
function drawLive() {
  if (phase !== 'file') return;
  requestAnimationFrame(drawLive);
  $('#nosignal').hidden = cameraLive();
  if (!cameraLive()) return;
  look();

  const vw = video.videoWidth, vh = video.videoHeight, W = live.width, H = live.height;
  const ww = work.width, wh = work.height, A = ww / wh;
  const sw = Math.min(vw, vh * A), sh = sw / A, sx = (vw - sw) / 2, sy = (vh - sh) / 2;
  wctx.save(); wctx.translate(ww, 0); wctx.scale(-1, 1);
  wctx.drawImage(video, sx, sy, sw, sh, 0, 0, ww, wh);
  wctx.restore();
  const img = wctx.getImageData(0, 0, ww, wh), hot = hctx.createImageData(ww, wh);
  for (let i = 0; i < img.data.length; i += 4) {
    const l = (img.data[i] * 0.3 + img.data[i + 1] * 0.59 + img.data[i + 2] * 0.11) | 0;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = l;
    hot.data[i] = HEAT[l * 3]; hot.data[i + 1] = HEAT[l * 3 + 1]; hot.data[i + 2] = HEAT[l * 3 + 2]; hot.data[i + 3] = 255;
  }
  wctx.putImageData(img, 0, 0); hctx.putImageData(hot, 0, 0);
  lctx.drawImage(work, 0, 0, W, H);
  if (!face) return;

  const at = (p) => [(1 - (p.x * vw - sx) / sw) * W, ((p.y * vh - sy) / sh) * H];
  if (oval.length) {
    lctx.save(); lctx.beginPath();
    oval.forEach((i, k) => { const [x, y] = at(face[i]); k ? lctx.lineTo(x, y) : lctx.moveTo(x, y); });
    lctx.closePath(); lctx.clip();
    lctx.drawImage(heat, 0, 0, W, H);
    lctx.restore();
  }
  lctx.fillStyle = '#fff';
  for (const i of contour) { const [x, y] = at(face[i]); lctx.fillRect(x - 1.5, y - 1.5, 3, 3); }

  const ps = face.map(at), xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
  const x0 = Math.min(...xs) - 30, x1 = Math.max(...xs) + 30, y0 = Math.min(...ys) - 40, y1 = Math.max(...ys) + 30, k = 34;
  lctx.strokeStyle = '#fff'; lctx.lineWidth = 3; lctx.beginPath();
  for (const [x, y, dx, dy] of [[x0, y0, k, k], [x1, y0, -k, k], [x0, y1, k, -k], [x1, y1, -k, -k]]) {
    lctx.moveTo(x + dx, y); lctx.lineTo(x, y); lctx.lineTo(x, y + dy);
  }
  lctx.stroke();
}

function drawDots(points) {
  const cv = $('#dots'), c = cv.getContext('2d');
  c.clearRect(0, 0, cv.width, cv.height);
  c.fillStyle = '#000';
  c.font = '500 20px Basier, Menlo, monospace';
  points.forEach(([x, y], i) => {
    const px = x * cv.width, py = y * cv.height;
    c.fillRect(px - 3, py - 3, 6, 6);
    if (i % 3 === 0) c.fillText(String(i + 1), px + 6, py - 4);
  });
}

/* ---------- the homepage: live face, measurements, persona ---------- */

const homeface = $('#homeface'), home2d = homeface.getContext('2d', { willReadFrequently: true });
const homeCanvases = [homeface, $('#eyeA'), $('#eyeB'), $('#lips')];
// "left" and "right" are the viewer's own left and right
const PARTS = {
  eyeA: { label: 'LEFT EYE', color: '#00A3DA', ids: [362, 263, 386, 374], delay: 900, scan: 0.3 },
  eyeB: { label: 'RIGHT EYE', color: '#3EA447', ids: [33, 133, 159, 145], delay: 1500, scan: 0.45 },
  lips: { label: 'MOUTH', color: '#BD252C', ids: [61, 291, 0, 17], delay: 2100, scan: 0.6 },
};
const small = document.createElement('canvas');
small.width = 64; small.height = 36;
const small2d = small.getContext('2d', { willReadFrequently: true });
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let homeVisible = true, view = null, metaAt = 0, light = 0, lightAt = 0;
new IntersectionObserver(([e]) => { homeVisible = e.isIntersecting; }).observe($('#home'));
// on a phone the live face is taller (3:4) than on a computer (9:10)
const NARROW = matchMedia('(max-width: 900px)');
const fitFace = () => {
  homeface.height = NARROW.matches ? 1200 : 1000; view = null;
  // the file page's live view: 3:4 on a phone, 4:3 on a computer
  [live.width, live.height] = NARROW.matches ? [900, 1200] : [960, 720];
  [work.width, work.height] = [heat.width, heat.height] = NARROW.matches ? [480, 640] : [640, 480];
};
fitFace();
NARROW.addEventListener('change', fitFace);

// Room light only: skips the area around the face, so it isn't reading anyone's skin.
function roomLight(now) {
  if (now - lightAt < 1000) return light;
  lightAt = now;
  small2d.drawImage(video, 0, 0, 64, 36);
  const d = small2d.getImageData(0, 0, 64, 36).data;
  const xs = face.map((p) => p.x * 64), ys = face.map((p) => p.y * 36);
  const x0 = Math.min(...xs) - 6, x1 = Math.max(...xs) + 6, y0 = Math.min(...ys) - 8;
  let sum = 0, n = 0;
  for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) {
    if (x > x0 && x < x1 && y > y0) continue;
    const i = (y * 64 + x) * 4;
    sum += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; n++;
  }
  light = n ? Math.round(sum / n / 2.55) : 0;
  return light;
}

function measure(now) {
  if (!foundAt) { foundAt = now; blinksBefore = stats.blinks; }
  const vw = video.videoWidth, vh = video.videoHeight;
  const dist = (i, j) => Math.hypot((face[i].x - face[j].x) * vw, (face[i].y - face[j].y) * vh);
  const both = (k) => ((shapes[k + 'Left'] || 0) + (shapes[k + 'Right'] || 0)) / 2;
  const iris = (c, a, b) => {
    const lo = Math.min(face[a].x, face[b].x), w = Math.abs(face[a].x - face[b].x);
    return w ? (face[c].x - lo) / w : 0.5;
  };
  const side = (iris(468, 33, 133) + iris(473, 362, 263)) / 2;
  const gaze = both('eyeLookDown') > 0.55 ? 'DOWN' : both('eyeLookUp') > 0.4 ? 'UP'
    : side > 0.6 ? 'LEFT' : side < 0.4 ? 'RIGHT' : 'CENTER';
  if (gaze !== gazeWas) { gazeWas = gaze; gazeSince = now; }
  const a = face[234], b = face[454], w = Math.abs(a.x - b.x) || 1;
  if (both('mouthSmile') > 0.3 || (shapes.jawOpen || 0) > 0.2) mouthMoved = true;
  reading = {
    gaze, held: now - gazeSince,
    openA: dist(386, 374) / (dist(362, 263) || 1), openB: dist(159, 145) / (dist(33, 133) || 1),
    mouth: Math.round((shapes.jawOpen || 0) * 100), smile: both('mouthSmile'),
    browUp: shapes.browInnerUp || 0, browDown: both('browDown'),
    tilt: Math.round(Math.abs(Math.atan2((face[263].y - face[33].y) * vh, (face[263].x - face[33].x) * vw) * 180 / Math.PI)),
    turn: Math.round(Math.abs((face[1].x - Math.min(a.x, b.x)) / w - 0.5) * 200),
    size: Math.round(dist(10, 152) / vh * 100), light: roomLight(now),
  };
}

// LIVE PERSONA: [claim, evidence, made-up confidence, when it's true].
// The evidence is always measured. Don't add claims about who someone is (race, gender, age, health...).
const RULES = [
  ['HIDING SOMETHING', (r) => `EYES MOVED ${r.gaze}`, 93.1, (r) => r.gaze !== 'CENTER' && r.held > 400],
  ['MASKING A REACTION', () => 'MOUTH CORNERS ROSE', 91.8, (r) => r.smile > 0.45],
  ['ABOUT TO TALK', (r) => `MOUTH OPENED ${r.mouth}%`, 88.4, (r) => r.mouth > 25],
  ['DID NOT EXPECT THIS', () => 'EYEBROWS ROSE', 96.2, (r) => r.browUp > 0.45],
  ['DISAGREES WITH THIS PAGE', () => 'EYEBROWS LOWERED', 90.7, (r) => r.browDown > 0.45],
  ['LOOKING FOR AN EXIT', (r) => `HEAD TURNED ${r.turn}%`, 94.9, (r) => r.turn > 34],
  ['QUESTIONS AUTHORITY', (r) => `HEAD TILTED ${r.tilt}°`, 87.5, (r) => r.tilt > 8],
  ['WANTS TO BE SEEN', (r) => `LOOKED AHEAD FOR ${secs(r.held)} SECONDS`, 97.3, (r) => r.gaze === 'CENTER' && r.held > 3000],
  ['TOO INTERESTED', (r) => `FACE FILLS ${r.size}% OF THE CAMERA’S HEIGHT`, 92.6, (r) => r.size >= 50],
  ['KEEPING A SAFE DISTANCE', (r) => `FACE FILLS ONLY ${r.size}% OF THE CAMERA’S HEIGHT`, 89.2, (r) => r.size < 50],
  ['PREFERS THE DARK', (r) => `ROOM LIGHT: ${r.light}%`, 85.9, (r) => r.light < 35],
  ['NOWHERE TO HIDE', (r) => `ROOM LIGHT: ${r.light}%`, 98.8, (r) => r.light >= 35],
  ['NERVOUS WHEN WATCHED', (r, s) => `BLINKED ${plural(stats.blinks - blinksBefore, 'TIME')} IN ${s} SECONDS`, 95.5, (r, s) => s >= 10 && stats.blinks - blinksBefore >= 3],
  ['TRAINED NOT TO REACT', (r, s) => `MOUTH BARELY MOVED IN ${s} SECONDS`, 90.1, (r, s) => s >= 14 && !mouthMoved],
];

function think(now) {
  if (!homeVisible || now - Math.max(foundAt, liveAt) < 1500 || now - personaAt < 2200) return;
  const s = Math.round((now - foundAt) / 1000);
  let p = pending.shift();   // what they answered at the start comes first
  if (!p) {
    const rule = RULES.find(([claim, , , test]) => !persona.some((q) => q.claim === claim) && test(reading, s));
    if (!rule) return;
    p = { claim: rule[0], evidence: rule[1](reading, s), score: rule[2] };
  }
  personaAt = now;
  persona.push(p);
  note(`PERSONA UPDATED: ${p.claim}`);
  const li = el('li');
  li.append(el('b', p.claim), el('p', p.evidence), el('p', `${p.score.toFixed(1)}% CONFIDENCE`));
  $('#persona').prepend(li);
  while ($('#persona').children.length > 6) $('#persona').lastChild.remove();
}

function showMeta(now) {
  if (now - metaAt < 150) return;
  metaAt = now;
  const r = face && reading;
  const rows = [
    ['TIME', stamp(now)], ['FACE', r ? 'FOUND' : 'SEARCHING'], ['POINTS', r ? face.length : '-'],
    ['EYES', r ? r.gaze : '-'], ['L EYE OPEN', r ? r.openA.toFixed(2) : '-'], ['R EYE OPEN', r ? r.openB.toFixed(2) : '-'],
    ['BLINKS', stats.blinks], ['MOUTH OPEN', r ? `${r.mouth}%` : '-'], ['HEAD TURN', r ? `${r.turn}%` : '-'],
    ['HEAD TILT', r ? `${r.tilt}°` : '-'], ['FACE SIZE', r ? `${r.size}%` : '-'], ['ROOM LIGHT', r ? `${r.light}%` : '-'],
    ['PHOTOS', saved], ['NEXT PHOTO', r && stage === 'live' ? secs(Math.max(0, nextSave - now)) : '-'],
  ];
  $('#meta').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', k), el('dd', String(v))]));
}

function drawHome() {
  if (phase !== 'read' || wiped) return;
  requestAnimationFrame(drawHome);
  const now = performance.now();
  if (stage === 'ask') { look(); return; }
  if (stage === 'scan') { look(); updateScan(now); }
  if (!homeVisible) return;
  showMeta(now);
  $('#searching').hidden = !!face;
  $('#searching').textContent = cameraState.startsWith('failed') || cameraState === 'ended' || cameraState === 'unsupported'
    ? 'NO CAMERA SIGNAL' : 'LOOKING FOR YOU';
  if (!cameraLive()) return;
  look();

  // the frame follows their face
  const W = homeface.width, H = homeface.height, vw = video.videoWidth, vh = video.videoHeight, full = Math.min(vh, vw / (W / H));
  let goal = { x: vw / 2, y: vh / 2, h: full };
  if (face) {
    const top = face[10], chin = face[152];
    const tall = Math.hypot((top.x - chin.x) * vw, (top.y - chin.y) * vh);
    goal = { x: (top.x + chin.x) / 2 * vw, y: (top.y + chin.y) / 2 * vh, h: Math.min(full, Math.max(tall * 1.45, full * 0.4)) };
  }
  view ||= { ...goal };
  const ease = calm.matches ? 1 : 0.12;
  for (const k of ['x', 'y', 'h']) view[k] += (goal[k] - view[k]) * ease;
  const h = view.h, w = h * W / H;
  const x = Math.max(0, Math.min(vw - w, view.x - w / 2)), y = Math.max(0, Math.min(vh - h, view.y - h / 2));
  const at = (p) => [(1 - (p.x * vw - x) / w) * W, (p.y * vh - y) / h * H];
  const c = home2d, age = face ? now - foundAt : 0, scanning = stage === 'scan';

  c.save(); c.translate(W, 0); c.scale(-1, 1);
  c.drawImage(video, x, y, w, h, 0, 0, W, H);
  c.restore();

  // cuts between camera, thermal and negative every 4 seconds once it has locked on
  const look3 = !face || scanning || now - Math.max(foundAt, liveAt) < 5000 ? 0
    : Math.floor((now - Math.max(foundAt, liveAt) - 1000) / 4000) % 3;
  const img = c.getImageData(0, 0, W, H), d = img.data, out = new Uint32Array(d.buffer), tone = LOOKS[look3];
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = tone[(d[i] * 77 + d[i + 1] * 151 + d[i + 2] * 28) >> 8];
  c.putImageData(img, 0, 0);
  if (!face) return;

  // the mesh is drawn from the top of the frame down
  const pts = face.map(at), scan = scanning ? Math.min(H, scanned / 0.3 * H) : calm.matches ? H : Math.min(H, age / 2400 * H);
  c.strokeStyle = 'rgba(255,255,255,.34)'; c.lineWidth = 1; c.beginPath();
  for (const { start, end } of mesh) {
    if (pts[start][1] > scan || pts[end][1] > scan) continue;
    c.moveTo(...pts[start]); c.lineTo(...pts[end]);
  }
  c.stroke();
  c.fillStyle = '#fff'; c.font = '500 13px Basier, Menlo, monospace';
  contour.forEach((i, k) => {
    const [px, py] = pts[i];
    if (py > scan) return;
    c.fillRect(px - 2, py - 2, 4, 4);
    if (k % 5 === 0) c.fillText(String(i), px + 6, py - 5);
  });
  if (scan < H) c.fillRect(0, scan, W, 3);

  const values = reading && {
    eyeA: `OPEN ${reading.openA.toFixed(2)}`, eyeB: `OPEN ${reading.openB.toFixed(2)}`, lips: `OPEN ${reading.mouth}%`,
  };
  for (const [id, part] of Object.entries(PARTS)) {
    if (scanning ? scanned < part.scan : !calm.matches && age < part.delay) continue;
    const xs = part.ids.map((i) => pts[i][0]), ys = part.ids.map((i) => pts[i][1]);
    const mx = (Math.min(...xs) + Math.max(...xs)) / 2, my = (Math.min(...ys) + Math.max(...ys)) / 2;
    const bw = (Math.max(...xs) - Math.min(...xs)) * 1.5, bh = Math.max(bw * 2 / 3, (Math.max(...ys) - Math.min(...ys)) * 1.3);
    const bx = mx - bw / 2, by = my - bh / 2;

    // color blocks over the features, like the book cover
    c.globalCompositeOperation = look3 === 1 ? 'source-over' : 'multiply';
    if (look3 !== 1) { c.fillStyle = part.color; c.fillRect(bx, by, bw, bh); }
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = '#fff'; c.lineWidth = 2; c.strokeRect(bx, by, bw, bh);
    c.font = '500 17px Basier, Menlo, monospace';
    const text = `${part.label} ${values ? values[id] : ''}`, tw = c.measureText(text).width + 14;
    const eye = id !== 'lips';
    const tx = Math.max(0, Math.min(W - tw, id === 'eyeB' ? bx + bw - tw : bx));
    const ty = eye ? by - 28 - (id === 'eyeB' ? 30 : 0) : by + bh + 2;
    c.fillStyle = '#000'; c.fillRect(tx, ty, tw, 26);
    c.fillStyle = '#fff'; c.fillText(text, tx + 7, ty + 19);

    // close-up straight from the camera
    const cv = $('#' + id), k = cv.getContext('2d');
    const sw = bw / W * w, sh = sw * 2 / 3, sx = x + (1 - mx / W) * w - sw / 2, sy = y + my / H * h - sh / 2;
    k.save(); k.filter = 'grayscale(1) contrast(1.25)';
    k.translate(cv.width, 0); k.scale(-1, 1);
    k.clearRect(0, 0, cv.width, cv.height);
    k.drawImage(video, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
    k.restore();
  }
}

/* ---------- opening questions ---------- */

// Each answer gets a reply, then a persona claim. "none" is for people who don't answer.
const OPENING = [
  { text: 'DO YOU FEEL SECURE?',
    YES: ['GOOD. STAY THAT WAY.', 'FALSE SENSE OF SECURITY', 96.4], NO: ['WE CAN TELL.', 'HAS A REASON TO BE AFRAID', 93.8],
    none: ['SILENCE IS ALSO AN ANSWER.', 'REFUSED TO ANSWER', 98.1] },
  { text: 'ARE YOU ALONE RIGHT NOW?',
    YES: ['NOT ANYMORE.', 'NO WITNESSES', 91.2], NO: ['DO YOU TRUST THEM?', 'HAS ACCOMPLICES', 88.9],
    none: ['WE WILL FIND OUT.', 'PROTECTING SOMEONE', 94.3] },
  { text: 'WOULD YOU KNOW IF SOMEONE WAS WATCHING YOU?',
    YES: ['THEN YOU ALREADY KNOW.', 'OVERCONFIDENT', 97.7], NO: ['MOST PEOPLE WOULDN’T.', 'WILL NOT NOTICE US', 95.6],
    none: ['YOU DIDN’T HAVE TO ANSWER.', 'PRETENDING NOT TO NOTICE', 92.5] },
];
// Plays after the questions, right before the scan. '' leaves a gap.
const MESSAGE = [
  'EVERY DAY, YOU ARE TRACKED BY', '',
  'THE PRODUCTS YOU BUY,', 'THE SERVICES YOU USE,', 'THE PUBLIC PLACES YOU PASS THROUGH.', '',
  'YOU JUST DON’T SEE IT.', 'NOW YOU WILL.',
];
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let answerOpening = null;

document.querySelectorAll('#askanswers button').forEach((b) => b.addEventListener('click', (e) => {
  answerOpening?.(b.textContent, e.detail === 0);
}));

// Types one line into a box. The last two words never split, so no word is left alone
// on a line (on a phone, 'PASS THROUGH.' drops down together); the untyped rest is laid
// out but invisible, so a word never jumps to the next line halfway through typing.
// Types even with Reduce Motion on: it's the piece. False if it was stopped.
async function typeLine(box, line, gap, going) {
  const p = el('p', '', gap ? 'gap' : undefined);
  const text = line.replace(/ (\S+)$/, '\u00a0$1');
  const typed = el('span'), rest = el('span', text, 'rest');
  p.append(typed, rest);
  box.append(p);
  for (let i = 1; i <= text.length; i++) {
    if (!going()) return false;
    typed.textContent = text.slice(0, i);
    rest.textContent = text.slice(i);
    await wait(40);
  }
  return true;
}

async function runOpening() {
  const box = $('#ask'), asking = () => stage === 'ask' && !wiped;
  let byKeyboard = false;
  await wait(700);
  if (!SHOW && !(await cameraGate())) return;
  for (const q of OPENING) {
    if (!asking()) return;
    $('#askreply').textContent = '';
    $('#askfull').textContent = q.text;
    for (let i = 1; i <= q.text.length && asking(); i++) {   // types even with Reduce Motion on: it's the piece
      $('#asktext').textContent = q.text.slice(0, i);
      await wait(55);
    }
    if (!asking()) return;
    box.classList.add('open');
    if (byKeyboard) $('#askanswers button').focus();
    const from = performance.now();
    let waited = 0;
    // the clock only runs while it can see a face, so an empty room stays on the first question
    const value = await new Promise((done) => {
      const timer = setInterval(() => {
        if (!asking()) finish(null);
        if (face) waited += 200;
        const nudge = SETTINGS.answerNudges.indexOf(waited);
        if (nudge >= 0) $('#askreply').append(el(nudge ? 'b' : 'span', 'ANSWER THE QUESTION.'));
        if (waited >= SETTINGS.answerTime) finish('none');
      }, 200);
      function finish(v) { clearInterval(timer); answerOpening = null; done(v); }
      answerOpening = (v, keyboard) => { byKeyboard = keyboard; finish(v); };
    });
    if (!asking() || !value) return;
    box.classList.remove('open');
    const [reply, claim, score] = q[value];
    const did = value === 'none' ? 'DID NOT ANSWER' : `ANSWERED ${value} TO`;
    pending.push({ claim, evidence: `${did} “${q.text}”`, score });
    note(`${did} “${q.text}” [${secs(performance.now() - from)} SECONDS]`);
    if (value !== 'none') capture('ANSWERED', `YOU SAID ${value}. ${q.text}`);
    $('#askreply').textContent = reply;
    await wait(1800);
  }
  if (!asking()) return;
  box.classList.add('telling');
  $('#askfull').textContent = MESSAGE.filter(Boolean).join(' ');
  let gap = false;
  for (const line of MESSAGE) {
    if (!line) { gap = true; await wait(500); continue; }
    if (!(await typeLine($('#tell'), line, gap, asking))) return;
    gap = false;
    await wait(650);
  }
  await wait(1400);
  if (asking()) setStage('scan');
}

// Website only: nothing here works without the camera, so ask for it before the questions.
// shown all at once, not typed, so it doesn't hold anyone up
const typeAsk = async (text) => { $('#askfull').textContent = $('#asktext').textContent = text; };
let refused = 0;
$('#camon').addEventListener('click', () => { sessionStorage.removeItem('wait'); startCamera(); });

async function cameraGate() {
  const waiting = () => stage === 'ask' && !wiped && !cameraLive();
  const from = performance.now();
  let said = '', failedBefore = false;
  $('#ask').classList.add('gate');
  while (waiting()) {
    const st = cameraState, failed = st.startsWith('failed') || st === 'ended';
    if (failed && !failedBefore) refused++;
    failedBefore = failed;
    let text = `THIS ONLY WORKS IF WE CAN SEE YOU. ${TAP} ALLOW.`, button = '';
    if (st === 'unsupported') text = 'THIS BROWSER WON’T SHARE ITS CAMERA. OPEN THIS PAGE IN SAFARI OR CHROME.';
    else if (failed && refused > 1) { text = 'YOUR BROWSER IS BLOCKING THE CAMERA. ALLOW IT IN THIS SITE’S SETTINGS, THEN RELOAD THE PAGE.'; button = 'TRY AGAIN'; }
    else if (failed) { text = 'WE CAN’T SEE YOU. THIS ONLY WORKS WITH YOUR CAMERA ON.'; button = 'TRY AGAIN'; }
    else if (st === 'off') { text = 'THIS ONLY WORKS IF WE CAN SEE YOU.'; button = 'TURN ON MY CAMERA'; }
    $('#camon').hidden = !button;
    if (button) $('#camon').textContent = button;
    if (text !== said) { said = text; await typeAsk(text, waiting); }
    await wait(200);
  }
  $('#camon').hidden = true;
  $('#ask').classList.remove('gate');
  if (stage !== 'ask' || wiped) return false;
  if (!said) return true;   // it was already allowed
  const took = secs(performance.now() - from);
  note(refused ? `REFUSED THE CAMERA, THEN ALLOWED IT [${took} SECONDS]` : `ALLOWED THE CAMERA [${took} SECONDS]`);
  pending.push(refused
    ? { claim: 'GIVES IN EVENTUALLY', evidence: 'REFUSED THE CAMERA, THEN ALLOWED IT', score: 96.8 }
    : { claim: 'GRANTS ACCESS EASILY', evidence: `ALLOWED THE CAMERA IN ${took} SECONDS`, score: 97.4 });
  $('#asktext').textContent = '';
  $('#askreply').textContent = 'COOPERATION IS APPRECIATED.';
  await wait(1800);
  return stage === 'ask' && !wiped;
}

function setStage(name) {
  stage = name;
  $('#read').dataset.stage = name;
  if (name === 'scan') { scanLast = performance.now(); note('SCAN STARTED'); }
  if (name === 'live') { liveAt = performance.now(); nextSave = liveAt + SETTINGS.savePhotoEvery; note('SCAN COMPLETE'); }
}

/* ---------- the loading bar ---------- */

// [how full the bar is, what it says]. Numbers come from the live reading.
const SCAN_STEPS = [
  [0, () => 'FACE FOUND'],
  [0.1, () => `MAPPING ${face.length} POINTS`],
  [0.3, (r) => `MEASURING LEFT EYE: ${r.openA.toFixed(2)}`],
  [0.45, (r) => `MEASURING RIGHT EYE: ${r.openB.toFixed(2)}`],
  [0.6, (r) => `MEASURING MOUTH: ${r.mouth}%`],
  [0.75, () => `BLINKS SO FAR: ${stats.blinks}`],
  [0.88, () => 'DECIDING WHO YOU ARE'],
];
let scanned = 0, scanLast = 0, scanTurned = 0, scanMissing = 0, scanBlinks = -1, scanSmiles = -1, scanSay = '', scanSayUntil = 0;

function updateScan(now) {
  const dt = Math.min(100, now - scanLast);
  scanLast = now;
  if (scanBlinks < 0) { scanBlinks = stats.blinks; scanSmiles = stats.smiles; }
  const broken = cameraState.startsWith('failed') || cameraState === 'unsupported' || cameraState === 'ended' || trackerState.startsWith('failed');
  let text, moving = true;
  if (broken) text = 'SCANNING';
  else if (!face || !reading) {
    // no face: the bar stops, but never for more than 20 seconds
    scanMissing += dt; moving = scanMissing > 20000;
    text = scanned ? 'COME BACK.' : 'LOOKING FOR YOU';
  } else if (awaySince && scanTurned < 6000) {
    // head turned: same idea, 6 seconds at most
    scanTurned += dt; moving = false; text = 'LOOK AT THE SCREEN.';
  } else {
    if (stats.smiles > scanSmiles) { scanSay = 'WHY ARE YOU SMILING?'; scanSayUntil = now + 1600; }
    else if (stats.blinks > scanBlinks && now > scanSayUntil) { scanSay = 'YOU BLINKED.'; scanSayUntil = now + 700; }
    scanBlinks = stats.blinks; scanSmiles = stats.smiles;
    text = now < scanSayUntil ? scanSay : SCAN_STEPS.findLast(([at]) => scanned >= at)[1](reading);
  }
  if (moving) scanned = Math.min(1, scanned + dt / SETTINGS.scanTime);
  const pct = Math.floor(scanned * 100);
  $('#scantext').textContent = text;
  $('#scannum').textContent = `${pct}%`;
  $('#bar').setAttribute('aria-valuenow', pct);
  $('#bar i').style.transform = `scaleX(${scanned})`;
  if (scanned >= 1) setStage('live');
}

/* ---------- a photo every 5 seconds ---------- */

// Photos fill the 12 spaces, then average into one face that takes up 4 of them.
// After that, every 8 new photos get averaged in too. Like everything else, they only exist in this tab.
const SPACES = 12, BLEND_SPACES = 4, PW = 360, PH = 450;
let tiles = [], blend = null, saved = 0, nextSave = 0;
$('#slots').append(...Array.from({ length: SPACES }, () => document.createElement('i')));

function savePhoto(now) {
  if (wiped || phase !== 'read' || stage !== 'live' || now < nextSave) return;
  if (document.hidden || !cameraLive() || !face || now - faceAt > 1000) return;
  nextSave = now + SETTINGS.savePhotoEvery;
  if (tiles.length >= SPACES - (blend ? BLEND_SPACES : 0)) combine();

  const vw = video.videoWidth, vh = video.videoHeight, top = face[10], chin = face[152];
  const tall = Math.hypot((top.x - chin.x) * vw, (top.y - chin.y) * vh);
  const h = Math.min(vh, vw / 0.8, tall * 1.4), w = h * 0.8;
  const x = Math.max(0, Math.min(vw - w, (top.x + chin.x) / 2 * vw - w / 2));
  const y = Math.max(0, Math.min(vh - h, (top.y + chin.y) / 2 * vh - h / 2));
  const cv = document.createElement('canvas');
  cv.width = PW; cv.height = PH;
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.filter = 'grayscale(1) brightness(.82)';
  c.translate(PW, 0); c.scale(-1, 1);
  c.drawImage(video, x, y, w, h, 0, 0, PW, PH);

  const fig = el('figure', undefined, 'new');
  fig.append(cv, el('figcaption', stamp(now)));
  $('#strip').append(fig);
  const ring = oval.map((i) => [1 - (face[i].x * vw - x) / w, (face[i].y * vh - y) / h]);
  tiles.push({ fig, cv, t: stamp(now), ring });
  addToGhost(cv, ring);
  saved++;
}

function combine() {
  const strip = $('#strip'), old = tiles, base = strip.getBoundingClientRect();
  const places = old.map(({ fig }) => fig.getBoundingClientRect());
  tiles = [];
  if (!blend) {
    const fig = el('figure', undefined, 'blend'), cv = document.createElement('canvas');
    cv.width = PW; cv.height = PH;
    fig.append(cv, el('figcaption'));
    blend = { fig, cv, sum: new Float32Array(PW * PH), n: 0 };
    strip.prepend(fig);
  }
  for (const { cv } of old) {
    const d = cv.getContext('2d').getImageData(0, 0, PW, PH).data;
    for (let i = 0; i < blend.sum.length; i++) blend.sum[i] += d[i * 4];
    blend.n++;
  }
  // averaging flattens the contrast, so stretch it back out
  const hist = new Uint32Array(256), cut = blend.sum.length * 0.01;
  for (const v of blend.sum) hist[(v / blend.n) | 0]++;
  let lo = 0, hi = 255, count = 0;
  while (lo < 254 && (count += hist[lo]) < cut) lo++;
  count = 0;
  while (hi > lo + 1 && (count += hist[hi]) < cut) hi--;
  const ctx = blend.cv.getContext('2d'), img = ctx.createImageData(PW, PH);
  blend.sum.forEach((v, i) => {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = (v / blend.n - lo) / (hi - lo) * 255;
    img.data[i * 4 + 3] = 255;
  });
  ctx.putImageData(img, 0, 0);
  blend.fig.querySelector('figcaption').textContent = `${blend.n} PHOTOS COMBINED`;

  // the old photos slide into the combined one, then they're cleared
  const to = blend.fig.getBoundingClientRect(), move = !calm.matches;
  old.forEach(({ fig }, i) => {
    const p = places[i];
    fig.classList.remove('new');
    Object.assign(fig.style, { position: 'absolute', left: `${p.x - base.x}px`, top: `${p.y - base.y}px`, width: `${p.width}px`, height: `${p.height}px` });
    if (move && p.width) fig.animate([
      { transform: 'none', transformOrigin: '0 0', opacity: 1 },
      { transform: `translate(${to.x - p.x}px,${to.y - p.y}px) scale(${to.width / p.width},${to.height / p.height})`, transformOrigin: '0 0', opacity: 0 },
    ], { duration: 1400, delay: i * 60, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'both' });
  });
  setTimeout(() => old.forEach(({ fig, cv }) => { cv.width = cv.height = 0; fig.remove(); }), move ? 2200 : 0);
}

function dropStrip() {
  document.querySelectorAll('#strip canvas').forEach((c) => { c.width = c.height = 0; });
  tiles.forEach(({ cv }) => { cv.width = cv.height = 0; });
  blend?.sum.fill(0);
  tiles = []; blend = null;
  $('#strip').replaceChildren();
}

/* ---------- behavior ---------- */

function touched(e) {
  if (e?.type === 'pointermove' && !e.movementX && !e.movementY) return;
  const now = performance.now();
  lastInput = now; wasStill = false;
  if (sessionStorage.getItem('wait')) { sessionStorage.removeItem('wait'); startCamera(); }
}
for (const e of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(e, touched, { passive: true });

addEventListener('scroll', () => {
  if (phase !== 'read') return;
  touched();
  const y = scrollY;
  if (y >= deepest) { deepest = y; backFrom = null; }
  else if (backFrom === null && deepest - y > 400) {
    backFrom = deepest; deepest = y; stats.back++; note('WENT BACK');
    capture('WENT BACK', 'YOU SCROLLED BACK UP.');
  }
}, { passive: true });

document.addEventListener('visibilitychange', () => {
  if (phase !== 'read') return;
  if (document.hidden) { stats.left++; note('LEFT THE PAGE'); } else {
    note('CAME BACK');
    setTimeout(() => phase === 'read' && capture('CAME BACK', 'YOU LEFT, THEN RETURNED.'), 900);
  }
});

const watchQuestions = new IntersectionObserver((list) => {
  for (const e of list) {
    const q = e.target.dataset.q;
    if (e.isIntersecting && !seenAt[q]) { seenAt[q] = performance.now(); note(`SAW: ${e.target.querySelector('p').textContent}`); }
  }
}, { threshold: 0.6 });

document.querySelectorAll('.question').forEach((box) => {
  const q = box.dataset.q, text = box.querySelector('p').textContent;
  const buttons = [...box.querySelectorAll('button')];
  watchQuestions.observe(box);
  buttons.forEach((b) => {
    let timer;
    b.addEventListener('pointerenter', () => {
      timer = setTimeout(() => {
        if (answers[q] || phase !== 'read') return;
        note(`HOVERED OVER ${b.textContent}`);
        capture('HESITATED', `YOU HOVERED OVER ${b.textContent} WITHOUT ANSWERING.`);
      }, 1500);
    });
    b.addEventListener('pointerleave', () => clearTimeout(timer));
    b.addEventListener('click', () => {
      clearTimeout(timer);
      if (answers[q]) return;
      const ms = performance.now() - (seenAt[q] || performance.now());
      answers[q] = { text, value: b.textContent, ms };
      b.setAttribute('aria-pressed', 'true');
      buttons.forEach((x) => { x.disabled = true; });
      box.querySelector('.thanks').textContent = 'COOPERATION IS APPRECIATED.';
      note(`ANSWERED ${b.textContent} AFTER ${secs(ms)} SECONDS`);
      capture('ANSWERED', `YOU SAID ${b.textContent}. ${text}`);
    });
  });
});

/* ---------- the file ---------- */

// Claims come only from what someone did, never from what they look like.
function decide() {
  // what they answered while scrolling comes first, and leads the postcard
  const asked = [], said = (claim, evidence, score) => asked.push({ claim, evidence, score, asked: true });
  const out = [...persona, ...pending].map((p) => ({ ...p })), add = (claim, evidence, score) => out.push({ claim, evidence, score });
  const { hide, trade, silence } = answers;
  const yes = [hide, trade, silence].filter((a) => a?.value === 'YES').length, n = [hide, trade, silence].filter(Boolean).length;
  if (n === 3) {
    yes === 3 ? said('IDEAL SUBJECT', 'SAID YES TO ALL THREE QUESTIONS', 99.6)
      : yes === 0 ? said('IN DENIAL', 'SAID NO TO ALL THREE QUESTIONS', 98.9)
      : said('INCONSISTENT', `SAID YES TO ${yes} OF 3 QUESTIONS`, 97.9);
  }
  if (hide) {
    hide.value === 'YES'
      ? said('CONCEALING INFORMATION', `ANSWERED YES TO “${hide.text}”`, 98.2)
      : said('UNUSUALLY CERTAIN OF INNOCENCE', `ANSWERED NO TO “${hide.text}”`, 94.7);
  }
  const all = Object.values(answers);
  if (all.length) {
    const slow = all.reduce((a, b) => (b.ms > a.ms ? b : a));
    slow.ms > 4000
      ? add('RESISTANT TO QUESTIONING', `TOOK ${secs(slow.ms)} SECONDS TO ANSWER “${slow.text}”`, 91.4)
      : add('ANSWERS WITHOUT THINKING', `NEVER TOOK LONGER THAN ${secs(slow.ms)} SECONDS TO ANSWER`, 89.9);
  }
  if (all.length < 3) add('UNCOOPERATIVE', `LEFT ${plural(3 - all.length, 'QUESTION')} UNANSWERED`, 99.1);
  if (trade) {
    trade.value === 'YES'
      ? said('WILL ACCEPT MORE', `ANSWERED YES TO “${trade.text}”`, 97.6)
      : said('OPPOSED TO PROTECTION', `ANSWERED NO TO “${trade.text}”`, 96.3);
  }
  if (silence) {
    silence.value === 'YES'
      ? said('ALREADY SELF-CENSORING', `ANSWERED YES TO “${silence.text}”`, 99.4)
      : said('NOT YET DETERRED', `ANSWERED NO TO “${silence.text}”`, 92.8);
  }
  if (stats.away) add('AVOIDS OBSERVATION', `TURNED AWAY FROM THE SCREEN ${plural(stats.away, 'TIME')}`, 88.5);
  else if (faceAt) add('EASY TO MONITOR', 'NEVER TURNED AWAY FROM THE SCREEN', 95.0);
  if (stats.leans) add('EXCESSIVELY CURIOUS', `LEANED IN ${plural(stats.leans, 'TIME')}`, 86.1);
  if (stats.smiles) add('DOES NOT TAKE THIS SERIOUSLY', `MOUTH CORNERS ROSE ${plural(stats.smiles, 'TIME')}`, 83.7);
  if (stats.left) add('DIVIDED LOYALTY', `LEFT THE PAGE ${plural(stats.left, 'TIME')}`, 90.2);
  if (stats.back) add('CHECKING OUR WORK', `SCROLLED BACK UP ${plural(stats.back, 'TIME')}`, 87.3);
  if (stats.still) add('PLANNING SOMETHING', `STOPPED USING THE ${DEVICE} FOR ${SETTINGS.stillTime / 1000} SECONDS, ${plural(stats.still, 'TIME')}`, 84.6);
  return [...asked, ...out];
}

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function show(id) {
  phase = id;
  screens.forEach((s) => { $('#' + s).hidden = s !== id; });
  scrollTo(0, 0);
  $('#' + id + ' h2')?.focus({ preventScroll: true });
}

function addShot(s, i) {
  const fig = el('div', undefined, 'shot' + (Math.floor(i / 3) % 2 ? ' rev' : ''));
  const pic = el('div', undefined, 'pic'), cap = el('div', undefined, 'cap');
  pic.append(s.neg, s.raw);
  cap.append(el('b', s.kind), el('span', `[${String(i + 1).padStart(2, '0')}] ${s.t}`), el('span', s.why));
  fig.append(pic, cap);
  $('#shots').append(fig);
}

function facts(watched) {
  const rows = [
    ['SUBJECT', subjectId()],
    ['WATCHED FOR', watched],
    [`PHOTOS TAKEN EVERY ${SETTINGS.savePhotoEvery / 1000} SECONDS`, String(saved)],
    ['PHOTOS TAKEN WHEN YOU DID SOMETHING', String(shots.length)],
  ];
  if (faceAt) rows.push(['BLINKS COUNTED', String(stats.blinks)]);
  $('#facts').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));
}

$('#turn').addEventListener('click', () => {
  if (phase !== 'read') return;
  note('PRESSED CONTINUE');
  const watched = stamp();
  watchedFor = watched;
  show('file');
  homeCanvases.forEach(blank);
  shots.forEach(addShot);
  $('#shots-wrap').hidden = !shots.length;
  facts(watched);
  $('#claims').replaceChildren(...decide().map((c) => {
    const li = el('li');
    li.append(el('b', c.claim), el('p', `${c.score.toFixed(1)}% CONFIDENCE`), el('p', c.evidence));
    return li;
  }));
  $('#log').replaceChildren(...log.map((l) => {
    const li = el('li');
    li.append(el('time', l.t), el('span', l.text));
    return li;
  }));
  drawLive();
  // one last photo, as they see the file
  setTimeout(() => {
    if (phase !== 'file') return;
    const before = shots.length;
    capture('OPENED YOUR FILE', 'YOU SAW WHAT WE KEPT.', true);
    if (shots.length > before) { addShot(shots[before], before); $('#shots-wrap').hidden = false; facts(watched); }
  }, 1400);
});

/* ---------- every photo, laid over each other ---------- */

// Each photo is lined up by the outline of the face and added to a running average, so the postcard
// can show all of them as one. Like the photos, it only exists in this tab's memory.
const GW = 480, GH = 600, ghostTmp = document.createElement('canvas');
ghostTmp.width = GW; ghostTmp.height = GH;
const ghostCtx = ghostTmp.getContext('2d', { willReadFrequently: true });
let ghost = null;

function addToGhost(src, ring) {
  if (!ring?.length || wiped) return;
  const xs = ring.map(([u]) => u * src.width), ys = ring.map(([, v]) => v * src.height);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y1 - y0 < 10) return;
  const k = GH * 0.7 / (y1 - y0), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  ghost ||= { sum: new Float32Array(GW * GH), weight: new Float32Array(GW * GH), ring: ring.map(() => [0, 0]), n: 0 };
  ghostCtx.setTransform(1, 0, 0, 1, 0, 0);
  ghostCtx.clearRect(0, 0, GW, GH);
  ghostCtx.setTransform(k, 0, 0, k, GW / 2 - cx * k, GH / 2 - cy * k);
  ghostCtx.drawImage(src, 0, 0);
  const d = ghostCtx.getImageData(0, 0, GW, GH).data;
  for (let i = 0; i < ghost.sum.length; i++) {
    const a = d[i * 4 + 3] / 255;
    ghost.sum[i] += (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) * a;
    ghost.weight[i] += a;
  }
  ring.forEach(([u, v], i) => {
    ghost.ring[i][0] += (GW / 2 + (u * src.width - cx) * k) / GW;
    ghost.ring[i][1] += (GH / 2 + (v * src.height - cy) * k) / GH;
  });
  ghost.n++;
}

// the average as a picture (edges no photo reached get the average gray)
function ghostPicture() {
  if (!ghost?.n) return null;
  const c = document.createElement('canvas');
  c.width = GW; c.height = GH;
  const ctx = c.getContext('2d'), img = ctx.createImageData(GW, GH);
  let total = 0, count = 0;
  for (let i = 0; i < ghost.sum.length; i++) if (ghost.weight[i] > 0.5) { total += ghost.sum[i] / ghost.weight[i]; count++; }
  const mean = count ? total / count : 128;
  for (let i = 0; i < ghost.sum.length; i++) {
    const w = ghost.weight[i], v = w > 0.5 ? ghost.sum[i] / w : mean;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return { src: c, ring: ghost.ring.map(([u, v]) => [u / ghost.n, v / ghost.n]), n: ghost.n };
}

/* ---------- the postcard ---------- */

// 4x6 inches at 300 dpi. When they delete their file, everything the postcard
// needs is copied out first (up to six photos and a few numbers), so it's the
// one thing kept past the ending, until NEXT PERSON. They pick how it looks.
// It only leaves this computer if they type an email address and press send.
const CARD = $('#card');
let card = null, mailedTo = '';
// what the visitor picks: the words on top (every line is one the piece already says to them),
// how the photos look, and the paper. The words start on a different line for each person.
// Headlines: short, ominous, and big on the card. Each prediction about them has one;
// the card offers the ones that match their file, plus the plainest one.
const WORDS = { watched: ['YOU WERE', 'WATCHED.'] };
const HEADLINES = {
  'HIDING SOMETHING': ['WHAT ARE', 'YOU HIDING?'], 'CONCEALING INFORMATION': ['WHAT ARE', 'YOU HIDING?'],
  'MASKING A REACTION': ['NICE', 'SMILE.'], 'DOES NOT TAKE THIS SERIOUSLY': ['SMILE', 'MORE.'],
  'ABOUT TO TALK': ['GO ON,', 'SAY IT.'], 'DID NOT EXPECT THIS': ['WHY SO', 'SURPRISED?'],
  'DISAGREES WITH THIS PAGE': ['YOU SEEM', 'UPSET.'], 'LOOKING FOR AN EXIT': ['GOING', 'SOMEWHERE?'],
  'QUESTIONS AUTHORITY': ['CURIOUS?', 'DON’T BE.'], 'WANTS TO BE SEEN': ['KEEP', 'LOOKING.'],
  'TOO INTERESTED': ['TOO', 'CLOSE.'], 'EXCESSIVELY CURIOUS': ['TOO', 'CLOSE.'],
  'KEEPING A SAFE DISTANCE': ['COME', 'CLOSER.'], 'PREFERS THE DARK': ['LIGHTS', 'ON.'],
  'NOWHERE TO HIDE': ['NOWHERE', 'TO HIDE.'], 'NERVOUS WHEN WATCHED': ['YOU SEEM', 'NERVOUS.'],
  'TRAINED NOT TO REACT': ['STAY', 'CALM.'], 'FALSE SENSE OF SECURITY': ['FEEL', 'SECURE?'],
  'HAS A REASON TO BE AFRAID': ['YOU SEEM', 'WORRIED.'], 'REFUSED TO ANSWER': ['SILENCE', 'IS NOTED.'],
  'NO WITNESSES': ['ARE YOU', 'ALONE?'], 'PROTECTING SOMEONE': ['ARE YOU', 'ALONE?'],
  'HAS ACCOMPLICES': ['WHO’S', 'WITH YOU?'], 'OVERCONFIDENT': ['ARE YOU', 'SURE?'],
  'WILL NOT NOTICE US': ['DON’T', 'LOOK UP.'], 'PRETENDING NOT TO NOTICE': ['YOU', 'NOTICED.'],
  'GIVES IN EVENTUALLY': ['YOU GAVE', 'IN.'], 'GRANTS ACCESS EASILY': ['THAT WAS', 'EASY.'],
  'IDEAL SUBJECT': ['GOOD', 'SUBJECT.'], 'IN DENIAL': ['DENY', 'EVERYTHING.'], 'INCONSISTENT': ['WHICH', 'IS IT?'],
  'UNUSUALLY CERTAIN OF INNOCENCE': ['NOTHING', 'TO HIDE?'], 'RESISTANT TO QUESTIONING': ['JUST', 'ANSWER.'],
  'ANSWERS WITHOUT THINKING': ['DON’T', 'THINK.'], 'UNCOOPERATIVE': ['JUST', 'COOPERATE.'],
  'WILL ACCEPT MORE': ['ALWAYS', 'SAY YES.'], 'OPPOSED TO PROTECTION': ['SAFETY', 'FIRST?'],
  'ALREADY SELF-CENSORING': ['CAREFUL', 'NOW.'], 'NOT YET DETERRED': ['NOT', 'YET.'],
  'AVOIDS OBSERVATION': ['EYES', 'UP.'], 'EASY TO MONITOR': ['EASY', 'TO WATCH.'],
  'DIVIDED LOYALTY': ['WHERE', 'DID YOU GO?'], 'CHECKING OUR WORK': ['LOST', 'SOMETHING?'],
};
// the four headline buttons: theirs first (from the card's claims, then the rest of the file), then the plain one
function fillHeadlines(claims) {
  for (const k of Object.keys(WORDS)) if (k !== 'watched') delete WORDS[k];
  const seen = new Set(), mine = [];
  for (const c of claims) {
    const h = HEADLINES[c.claim];
    if (h && !seen.has(h.join(' ')) && mine.length < 3) { seen.add(h.join(' ')); mine.push(h); }
  }
  const buttons = [...document.querySelectorAll('#words button')];
  mine.forEach((h, i) => { WORDS['h' + i] = h; });
  const keys = [...mine.map((_, i) => 'h' + i), 'watched'];
  buttons.forEach((b, i) => {
    b.hidden = i >= keys.length;
    if (b.hidden) return;
    b.dataset.pick = keys[i];
    b.textContent = WORDS[keys[i]].join(' ');
  });
  return keys[0];
}
const PAPER = { white: ['#fff', '#000'], black: ['#000', '#fff'], green: ['--green', '#fff'], red: ['--red', '#fff'], blue: ['--blue', '#fff'] };
const chosen = { words: 'watched', shows: 'six', looks: 'negative', paper: 'white', format: 'jpg' };
const cssVar = (v) => (v.startsWith('--') ? getComputedStyle(document.documentElement).getPropertyValue(v).trim() : v);
function setPick(group, value) {
  chosen[group] = value;
  document.querySelectorAll(`#${group} button`).forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.pick === value)));
}

// "MM:SS.s" from stamp() back to milliseconds, to put the photos in order
const stampMs = (t) => { const [m, s] = t.split(':'); return (+m * 60 + +s) * 1000; };

// The moment the camera first found their face, in universal time: 20261210T094908Z
function subjectId() {
  const d = firstSeen || startedClock, p2 = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}Z`;
}

const copyCanvas = (src) => {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
};

// Copies everything the postcard needs before the file is deleted.
function keepCard(watched) {
  // photos from when they did something, then the every-5-seconds photos, six at most, spread across the visit
  const did = shots.filter((s) => s.raw).map((s) => ({ src: s.raw, ring: s.ring, label: `${s.kind} ${s.t}`, ms: stampMs(s.t) }));
  const routine = tiles.map((t) => ({ src: t.cv, ring: t.ring, label: `EVERY ${SETTINGS.savePhotoEvery / 1000} SEC ${t.t}`, ms: stampMs(t.t) }));
  const spread = (list, n) => (list.length > n ? Array.from({ length: n }, (_, i) => list[Math.round(i * (list.length - 1) / (n - 1))]) : list);
  const pick = [...spread(did, 6), ...spread(routine, Math.max(0, 6 - Math.min(6, did.length)))]
    .sort((a, b) => a.ms - b.ms)
    .map((p) => ({ ...p, src: copyCanvas(p.src) }));
  const mapped = shots.filter((s) => s.points);
  card = {
    photos: pick, subject: subjectId(), watched,
    all: ghostPicture(), dots: mapped.at(-1)?.points || null, total: saved + shots.length,
    rows: [['WATCHED FOR', watched], ['PHOTOS TAKEN', String(saved + shots.length)],
      ['BLINKS COUNTED', String(stats.blinks ?? 0)], ['LOOKED AWAY', plural(stats.away ?? 0, 'TIME')]],
    claims: decide().sort((a, b) => (b.asked ? 1 : 0) - (a.asked ? 1 : 0) || b.score - a.score).slice(0, 3),
  };
  setPick('words', fillHeadlines([...card.claims, ...decide().sort((a, b) => b.score - a.score)]));
  setPick('looks', 'negative'); setPick('paper', 'white'); setPick('shows', 'six');
  document.querySelector('#shows [data-pick=all]').disabled = !card.all;
  document.querySelector('#shows [data-pick=deid]').disabled = !card.dots;
  showLooks();
}

// the photo looks don't apply to the de-identified face
function showLooks() {
  $('#lookname').hidden = $('#looks').hidden = chosen.shows === 'deid';
}

function dropCard() {
  card?.photos.forEach((p) => { p.src.width = p.src.height = 0; });
  if (card?.all) card.all.src.width = card.all.src.height = 0;
  card = null; blank(CARD);
}

// The site's looks, for one photo: brightness only, so nothing is read from skin color.
function lookTile(c, p, x, y, tw, th, look) {
  const t = document.createElement('canvas');
  t.width = Math.round(tw); t.height = Math.round(th);
  const tc = t.getContext('2d', { willReadFrequently: true });
  const r = Math.max(t.width / p.src.width, t.height / p.src.height), sw = t.width / r, sh = t.height / r;
  const sx = (p.src.width - sw) / 2, sy = (p.src.height - sh) / 2;
  tc.drawImage(p.src, sx, sy, sw, sh, 0, 0, t.width, t.height);
  const img = tc.getImageData(0, 0, t.width, t.height), d = img.data, n = d.length / 4;
  const L = new Float32Array(n), hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) { L[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11; hist[L[i] | 0]++; }
  let lo = 0, hi = 255, sum = 0;
  while (lo < 254 && (sum += hist[lo]) < n * 0.02) lo++;
  sum = 0;
  while (hi > lo + 1 && (sum += hist[hi]) < n * 0.02) hi--;
  const put = (fn) => {
    for (let i = 0; i < n; i++) {
      const l = Math.max(0, Math.min(1, (L[i] - lo) / (hi - lo)));
      const [rr, gg, bb] = fn(l);
      d[i * 4] = rr; d[i * 4 + 1] = gg; d[i * 4 + 2] = bb; d[i * 4 + 3] = 255;
    }
    tc.putImageData(img, 0, 0);
  };
  const heat = (l) => { const k = Math.round(l * 255) * 3; return [HEAT[k], HEAT[k + 1], HEAT[k + 2]]; };
  const gray = (l) => { const v = l * 255; return [v, v, v]; };
  if (look === 'negative') {
    // the file's treatment: inverted, darker mids, film grain
    put((l) => { const v = Math.pow(1 - l, 1.35) * 255 + (Math.random() - 0.5) * 26; return [v, v, v]; });
  } else if (look === 'bw') {
    put(gray);
  } else if (look === 'thermal') {
    put(heat);
  } else {
    // gray room, thermal face: the file's live view
    put(gray);
    if (p.ring?.length) {
      const hot = document.createElement('canvas');
      hot.width = t.width; hot.height = t.height;
      const hc = hot.getContext('2d');
      put(heat); hc.drawImage(t, 0, 0);
      put(gray);
      tc.save(); tc.beginPath();
      p.ring.forEach(([u, v], k) => {
        const px = (u * p.src.width - sx) * r, py = (v * p.src.height - sy) * r;
        k ? tc.lineTo(px, py) : tc.moveTo(px, py);
      });
      tc.closePath(); tc.clip(); tc.drawImage(hot, 0, 0); tc.restore();
      hot.width = hot.height = 0;
    }
  }
  c.drawImage(t, x, y, tw, th);
  t.width = t.height = 0;
}

function wrap(c, text, x, y, width, lead) {
  const words = text.split(' ');
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (line && c.measureText(test).width > width) { c.fillText(line, x, y); y += lead; line = w; } else line = test;
  }
  if (line) c.fillText(line, x, y);
  return y + lead;
}

function drawCard() {
  if (!card) return;
  const c = CARD.getContext('2d'), W = CARD.width, H = CARD.height, M = 72;
  const [paperVar, ink] = PAPER[chosen.paper], paper = cssVar(paperVar);
  // one ink: color only comes from the background they choose
  const blue = ink;
  const mono = (w, px) => `${w} ${px}px Basier, Menlo, monospace`;
  c.fillStyle = paper; c.fillRect(0, 0, W, H);
  c.fillStyle = ink; c.textBaseline = 'alphabetic';

  // the words, as big as they fit: the first line clears the subject number
  const [l1, l2] = WORDS[chosen.words];
  c.font = '400 132px Plot, "Basier Square Mono", monospace';
  const size = Math.min(132, Math.floor(132 * (W - 2 * M - 360) / c.measureText(l1).width),
    Math.floor(132 * (W - 2 * M) / c.measureText(l2).width));
  c.font = `400 ${size}px Plot, "Basier Square Mono", monospace`;
  c.fillText(l1, M - 6, M + 102);
  c.fillText(l2, M - 6, M + 102 + Math.round(size * 0.977));
  c.textAlign = 'right';
  // no type smaller than 6 pt printed: 25 px on this 300 dpi card
  c.font = mono(700, 25); c.fillText('SUBJECT', W - M, M + 20);
  c.font = mono(500, 25); c.fillText(card.subject, W - M, M + 52);
  c.fillText('FIRST SEEN,', W - M, M + 84); c.fillText('UNIVERSAL TIME', W - M, M + 114);
  c.textAlign = 'left';

  // photos, 3 x 2, in the order they were taken; or one picture with words beside it
  const top = 372, gap = 16, tw = (W - 2 * M - 2 * gap) / 3, th = tw * 1.12, areaH = 2 * th + gap;
  const one = chosen.shows === 'all' ? card.all : chosen.shows === 'deid' ? card.dots : null;
  // a dark tab with words, along the bottom of a picture; too long for one line, it takes two
  const label = (text, x, y, maxW) => {
    c.font = mono(500, 25);
    let lines = [text];
    if (c.measureText(text).width + 16 > maxW) {
      const cut = text.lastIndexOf(' ');
      lines = [text.slice(0, cut), text.slice(cut + 1)];
    }
    const lw = Math.max(...lines.map((l) => c.measureText(l).width)) + 16, lh = 30;
    c.fillStyle = ink; c.fillRect(x, y - lines.length * lh - 6, Math.min(lw, maxW), lines.length * lh + 6);
    c.fillStyle = paper;
    lines.forEach((l, i) => c.fillText(l, x + 8, y - (lines.length - 1 - i) * lh - 9));
    c.fillStyle = ink;
  };
  let gx0 = M - 12, gx1 = W - M + 12;
  if (one) {
    const iw = areaH * 0.8, tx = M + iw + 44, txw = W - M - tx;
    let words, small;
    if (chosen.shows === 'all') {
      lookTile(c, one, M, top, iw, areaH, chosen.looks);
      label(`${plural(one.n, 'PHOTO')} COMBINED`, M, top + areaH, iw);
      words = one.n === 1 ? 'THE ONLY PHOTO TAKEN OF YOU.' : 'EVERY PHOTO TAKEN OF YOU, LAID OVER EACH OTHER.';
      small = `${plural(one.n, 'PHOTO')}, ONE FACE`;
    } else {
      // the shape of their face from the last photo, with the photo removed (as on the DE-IDENTIFIED page)
      c.fillStyle = ink; c.font = mono(500, 25);
      one.forEach(([u, v], i) => {
        const px = M + u * iw, py = top + v * areaH;
        if (px < M || px > M + iw || py < top || py > top + areaH) return;
        c.fillRect(px - 3, py - 3, 6, 6);
        if (i % 6 === 0) c.fillText(String(i + 1), px + 5, py - 4);
      });
      label('DE-IDENTIFIED', M, top + areaH, iw);
      words = 'YOUR PHOTOS ARE GONE. THE SHAPE OF YOUR FACE IS STILL HERE.';
      small = `${one.length} POINTS, NO NAME NEEDED`;
    }
    c.fillStyle = ink; c.font = '400 46px Plot, monospace';
    const after = wrap(c, words, tx, top + 40, txw, 48);
    c.font = mono(700, 25); c.fillText(small, tx, after + 14);
    gx1 = M + iw + 12;
  } else card.photos.forEach((p, i) => {
    const x = M + (i % 3) * (tw + gap), y = top + Math.floor(i / 3) * (th + gap);
    lookTile(c, p, x, y, tw, th, chosen.looks);
    label(p.label, x, y + th, tw);
  });
  if (!one && !card.photos.length) {
    c.font = '400 54px Plot, monospace';
    wrap(c, 'NO PHOTOS. WHAT YOU DID IS STILL KNOWN.', M, top + 300, W - 2 * M, 60);
  }
  // corner brackets around the photos, from the book
  const gy0 = top - 12, gy1 = top + areaH + 12, k = 34;
  c.lineWidth = 3; c.strokeStyle = ink; c.beginPath();
  for (const [x, y, dx, dy] of [[gx0, gy0, k, k], [gx1, gy0, -k, k], [gx0, gy1, k, -k], [gx1, gy1, -k, -k]]) {
    c.moveTo(x + dx, y); c.lineTo(x, y); c.lineTo(x, y + dy);
  }
  c.stroke();

  // the numbers, all measured
  let y = gy1 + 66;
  for (const [name, value] of card.rows) {
    c.font = mono(700, 25); c.fillText(name, M, y);
    c.font = mono(500, 30); c.fillText(value, M, y + 36);
    y += 84;
  }

  // what we decided: the three surest claims
  const X = 520, CW = W - M - X;
  let cy = gy1 + 70;
  c.font = mono(700, 25); c.fillText('WHAT THE MODEL DECIDED', X, cy);
  cy += 52;
  for (const claim of card.claims) {
    c.fillStyle = blue; c.font = '400 40px Plot, monospace';
    cy = wrap(c, claim.claim, X, cy, CW, 40);
    c.fillStyle = ink; c.font = mono(500, 25);
    c.fillText(`${claim.score.toFixed(1)}% CONFIDENCE`, X, cy - 4);
    cy += 50;
  }

  // the book on two lines, the address on the last
  c.fillRect(M, H - M - 82, W - 2 * M, 2);
  c.font = mono(500, 25);
  c.fillText('CENTRAL SURVEILLANCE: HOW THE U.S.', M, H - M - 40);
  c.fillText('BECAME A SURVEILLANCE STATE', M, H - M - 8);
  c.textAlign = 'right'; c.fillText('LIAMKENGLA.COM', W - M, H - M - 8); c.textAlign = 'left';
  prepareFile();
}

/* ---------- the profile as a file: a JPEG, or a 2-sided 8.5 x 11 PDF to print and trim ---------- */

const choiceKey = () => [chosen.words, chosen.shows, chosen.looks, chosen.paper, chosen.format].join();
const cardName = () => 'user-profile-' + ({ six: 'six-photos', all: 'all-as-one', deid: 'de-identified' })[chosen.shows] + (chosen.format === 'pdf' ? '-print.pdf' : '.jpg');
const toJpeg = (cv, q = 0.9) => new Promise((done) => cv.toBlob(done, 'image/jpeg', q));

// Letter paper at 300 dpi, the 4 x 6 card centered with 0.25 in of bleed and crop marks.
// Centered on both sides, so printing 2-sided (flip on long edge) lines the back up with the front.
const DPI = 300, SHEET = [8.5 * DPI, 11 * DPI], BLEED = 0.25 * DPI;
const back = new Image();
let backReady = false;
back.onload = () => { backReady = true; };
back.src = 'img/card-back.jpg';   // portrait, 4 x 6 in (1200 x 1800 px), or 4.5 x 6.5 in with bleed (1350 x 1950)

function sheet(side) {
  const cv = document.createElement('canvas');
  [cv.width, cv.height] = SHEET;
  const c = cv.getContext('2d'), [SW, SH] = SHEET, TW = CARD.width, TH = CARD.height;
  const x = (SW - TW) / 2, y = (SH - TH) / 2;
  const [paperVar, ink] = PAPER[chosen.paper], paper = cssVar(paperVar);
  c.fillStyle = '#fff'; c.fillRect(0, 0, SW, SH);
  if (side === 'front') {
    c.fillStyle = paper; c.fillRect(x - BLEED, y - BLEED, TW + 2 * BLEED, TH + 2 * BLEED);   // the background runs into the bleed
    c.drawImage(CARD, x, y);
  } else if (backReady) {
    // with bleed if the file has it, otherwise its edge color carries into the bleed
    // Liam's back (img/card-back.jpg): 4 x 6 at 300 dpi, turned to portrait; its white runs into the bleed
    const withBleed = Math.abs(back.naturalWidth / back.naturalHeight - 4.5 / 6.5) < 0.01;
    if (withBleed) c.drawImage(back, x - BLEED, y - BLEED, TW + 2 * BLEED, TH + 2 * BLEED);
    else c.drawImage(back, x, y, TW, TH);
  } else {
    // stand-in until the back design is added
    c.fillStyle = paper; c.fillRect(x - BLEED, y - BLEED, TW + 2 * BLEED, TH + 2 * BLEED);
    c.fillStyle = ink; c.font = '400 76px Plot, "Basier Square Mono", monospace';
    ['CENTRAL', 'SURVEILLANCE'].forEach((l, i) => c.fillText(l, x + 72, y + 160 + i * 76));
    c.font = '500 25px Basier, Menlo, monospace';
    c.fillText('HOW THE U.S. BECAME A SURVEILLANCE STATE', x + 72, y + 290);
    c.fillText('LIAMKENGLA.COM', x + 72, y + TH - 84);
  }
  // crop marks at the trim, starting just outside the bleed
  c.strokeStyle = '#000'; c.lineWidth = 2; c.beginPath();
  const gap = BLEED + 12, len = 70;
  for (const [cx, cy, dx, dy] of [[x, y, -1, -1], [x + TW, y, 1, -1], [x, y + TH, -1, 1], [x + TW, y + TH, 1, 1]]) {
    c.moveTo(cx + dx * gap, cy); c.lineTo(cx + dx * (gap + len), cy);
    c.moveTo(cx, cy + dy * gap); c.lineTo(cx, cy + dy * (gap + len));
  }
  c.stroke();
  if (side === 'front') {
    // all of this is on the paper that gets trimmed away
    c.fillStyle = '#000'; c.textAlign = 'center'; c.font = '500 34px Basier, Menlo, monospace';
    c.fillText('PRINT AT ACTUAL SIZE [100%] ON 8.5 × 11 IN, BOTH SIDES, FLIP ON LONG EDGE.', SW / 2, 330);
    c.fillText('THEN TRIM ALONG THE CROP MARKS TO CUT AWAY THE BLEED.', SW / 2, 380);
    c.font = '700 34px Basier, Menlo, monospace';
    c.fillText('THANK YOU FOR YOUR PARTICIPATION :)', SW / 2, SH - 380);
    c.font = '500 34px Basier, Menlo, monospace';
    c.fillText('LIAMKENGLA.COM', SW / 2, SH - 330);
    c.textAlign = 'left';
  }
  return cv;
}

// A small PDF made by hand: one full-page JPEG per side.
function pdfOf(jpegs, w, h, pw, ph) {
  const enc = new TextEncoder(), parts = [], at = [];
  let len = 0;
  const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
  const obj = (n, fill) => { at[n] = len; put(`${n} 0 obj\n`); fill(); put('\nendobj\n'); };
  put('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
  obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => put(`<< /Type /Pages /Kids [${jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${jpegs.length} >>`));
  jpegs.forEach((j, i) => {
    const p = 3 + i * 3, draw = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    obj(p, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${p + 2} 0 R >> >> /Contents ${p + 1} 0 R >>`));
    obj(p + 1, () => put(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    obj(p + 2, () => { put(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${j.length} >>\nstream\n`); put(j); put('\nendstream'); });
  });
  const xref = len, size = 3 + jpegs.length * 3;
  put(`xref\n0 ${size}\n0000000000 65535 f \n` + at.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join(''));
  put(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}

async function makeFile() {
  if (chosen.format !== 'pdf') return new File([await toJpeg(CARD)], cardName(), { type: 'image/jpeg' });
  const pages = [];
  for (const side of ['front', 'back']) {
    const cv = sheet(side);
    pages.push(new Uint8Array(await (await toJpeg(cv, 0.88)).arrayBuffer()));
    cv.width = cv.height = 0;
  }
  return new File([pdfOf(pages, SHEET[0], SHEET[1], 612, 792)], cardName(), { type: 'application/pdf' });
}

// a phone's share sheet has to open straight from the tap, so the file is made ahead of time
let cardFile = null, cardFileKey = '', prepTimer = 0;
function prepareFile() {
  cardFile = null;
  clearTimeout(prepTimer);
  if (SHOW || !card) return;
  prepTimer = setTimeout(async () => {
    const key = choiceKey(), f = await makeFile();
    if (card && key === choiceKey()) { cardFile = f; cardFileKey = key; }
  }, 350);
}

// "02:31.4" as words: "2 MINUTES"
function howLong(t) {
  const ms = stampMs(t || '00:00.0'), m = Math.round(ms / 60000);
  return ms < 60000 ? plural(Math.max(1, Math.round(ms / 1000)), 'SECOND') : plural(Math.max(1, m), 'MINUTE');
}

async function showCard() {
  show('post');
  $('#mailhead').textContent = 'YOUR PHOTOS, YOUR FACE AND YOUR FILE WERE ERASED. THIS PROFILE IS WHAT’S LEFT.';
  await Promise.all(['400 132px Plot', '500 20px Basier', '700 20px Basier'].map((f) => document.fonts.load(f).catch(() => {})));
  drawCard();
}

document.querySelectorAll('#mail .pick button').forEach((b) => b.addEventListener('click', () => {
  setPick(b.parentElement.id, b.dataset.pick);
  showLooks();
  if (b.parentElement.id === 'format') { $('#send').textContent = sendLabel(); prepareFile(); } else drawCard();
}));

// Emailing needs the little server on Liam's computer (serve.py). Anywhere else, such as
// the website, there is no sender yet, so the postcard is saved to their computer instead.
const CAN_MAIL = SHOW;
function sendLabel() { return `${PHONE ? 'SAVE' : 'DOWNLOAD'} YOUR PROFILE${chosen.format === 'pdf' ? ' [PDF]' : ''}`; }
if (!SHOW) {
  // the website: one visitor, alone, who allowed the camera themselves
  $('#mailwhy').textContent = 'TAKE IT WITH YOU. OR DON’T, AND IT’S ERASED WITH EVERYTHING ELSE.';
  $('#mailtoname').hidden = $('#mailto').hidden = true;
  $('#send').textContent = sendLabel();
  $('#formatname').hidden = $('#format').hidden = false;
  $('#shotshead').textContent = 'YOU AGREED TO THIS.';
  $('#shotssub').hidden = false;
  $('#shotssub').textContent = 'EVERY “ALLOW.” EVERY “I AGREE.” EVERY TERMS AND CONDITIONS YOU SCROLLED PAST WITHOUT READING. THIS IS WHAT YOU HANDED OVER.';
  $('#done').textContent = 'START OVER';
  $('#back').hidden = false;
}

$('#mail').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!CAN_MAIL) {
    const done = () => { $('#mailsay').textContent = `SAVED. THAT COPY IS ON YOUR ${DEVICE} NOW, SO IT’S YOURS.`; };
    // phones: the share sheet, so it can go to Photos or Files
    const ready = cardFile && cardFileKey === choiceKey() ? cardFile : null;
    if (PHONE && ready && navigator.canShare?.({ files: [ready] })) {
      navigator.share({ files: [ready] }).then(done, () => {});
      return;
    }
    $('#mailsay').textContent = 'MAKING YOUR FILE…';
    const file = ready || await makeFile();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    done();
    return;
  }
  const to = $('#mailto').value.trim(), say = (t) => { $('#mailsay').textContent = t; };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { say('THAT IS NOT AN EMAIL ADDRESS.'); $('#mailto').focus(); return; }
  const lock = (on) => { $('#send').disabled = on; $('#mailto').disabled = on; document.querySelectorAll('#mail .pick button').forEach((b) => { b.disabled = on; }); };
  lock(true);
  say('SENDING…');
  let res = null;
  try {
    res = await fetch('/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, image: CARD.toDataURL('image/jpeg', 0.9) }) });
  } catch {}
  if (res?.ok) {
    mailedTo = to;
    say(`SENT TO ${to.toUpperCase()}. THAT COPY HAS LEFT THIS COMPUTER, SO IT’S YOURS NOW.`);
    return;
  }
  lock(false);
  say(res?.status === 503 ? 'SENDING IS TURNED OFF RIGHT NOW.' : 'IT DIDN’T GO THROUGH. TRY AGAIN.');
});

/* ---------- deleting ---------- */

let photoCount = 0;
const blank = (c) => { c.width = c.width; };   // resizing a canvas clears its pixels

function dropPhotos() {
  stopCamera();
  shots.forEach((s) => {
    for (const k of ['raw', 'neg']) if (s[k]) { s[k].width = s[k].height = 0; s[k].remove(); s[k] = null; }
  });
  $('#shots').replaceChildren();
  dropStrip();
  if (ghost) { ghost.sum.fill(0); ghost = null; }
  [live, work, heat, small, ghostTmp, ...homeCanvases].forEach(blank);
}

function wipe() {
  wiped = true;
  dropPhotos();
  mailedTo = '';
  shots = []; log = []; answers = {}; seenAt = {}; stats = {}; shapes = {}; baseWidths = []; baseWidth = 0; face = null;
  persona = []; pending = []; reading = null;
  ['#facts', '#claims', '#log', '#meta', '#persona'].forEach((s) => $(s).replaceChildren());
  blank($('#dots'));
  tracker?.close?.();
  tracker = null;
}

$('#delete').addEventListener('click', () => {
  keepCard(watchedFor || stamp());   // before the photos go
  photoCount = shots.length + saved;
  const mapped = shots.filter((s) => s.points);
  dropPhotos();
  show('deid');
  $('.dots').hidden = !mapped.length;
  if (mapped.length) drawDots(mapped[mapped.length - 1].points);
  $('#left').textContent = mapped.length
    ? 'YOUR PHOTOS ARE GONE. THE SHAPE OF YOUR FACE IS STILL HERE.'
    : 'YOUR NAME WAS NEVER NEEDED. WHAT YOU DID IS STILL HERE.';
});

// erased: the profile, if there's one, then the closing words
$('#erase').addEventListener('click', () => {
  wipe();
  card ? showCard() : closing();
});
$('#finish').addEventListener('click', closing);

// The very end: typed out like the opening, then the way out.
async function closing() {
  const time = howLong(watchedFor), n = plural(photoCount, 'PHOTO');
  // short lines on a computer; '+' marks a line that, on a narrow phone, runs on from the
  // one before as one sentence, so the screen's own wrapping never strands a word or two
  const parts = [
    'THANK YOU FOR YOUR COOPERATION.', '',
    ...(photoCount ? [`IN ${time}, THIS PAGE TOOK ${n}`, ...(SHOW ? ['+OF YOU WITHOUT ASKING,', '+AND LOGGED EVERYTHING YOU DID.'] : ['+OF YOU AND LOGGED EVERYTHING YOU DID.'])]
                   : [`IN ${time}, THIS PAGE LOGGED`, `+EVERYTHING YOU DID${SHOW ? ' WITHOUT ASKING' : ''}.`]),
    ...(SHOW ? [] : [`ALL IT TOOK WAS ONE ${TAP}.`]), '',
    'THAT’S NOTHING COMPARED TO WHAT', '+COMPANIES AND AGENCIES HAVE ON YOU:',
    '+YEARS OF YOUR LOCATION, YOUR CONTACTS,', '+YOUR FACE, YOUR VOICE, YOUR SLEEP.', '',
    'THIS COPY IS GONE NOW.', 'THEIRS ISN’T.',
  ];
  const lines = [];
  for (const l of parts) {
    if (l.startsWith('+') && NARROW.matches) lines[lines.length - 1] += ' ' + l.slice(1);
    else lines.push(l.replace(/^\+/, ''));
  }
  dropCard(); $('#mailto').value = '';
  $('#closing').replaceChildren(); $('#leave').hidden = true;
  $('#closingfull').textContent = lines.filter(Boolean).join(' ');
  show('end');
  const here = () => phase === 'end';
  let gap = false;
  for (const line of lines) {
    if (!line) { gap = true; await wait(500); continue; }
    if (!(await typeLine($('#closing'), line, gap, here))) return;
    gap = false;
    await wait(650);
  }
  await wait(600);
  if (here()) $('#leave').hidden = false;
}

function restart(wait) {
  wipe();
  dropCard(); $('#mailto').value = '';
  if (wait) sessionStorage.setItem('wait', '1');   // camera stays off until someone touches the computer
  location.reload();
}
// at the show the camera waits for the next person; on the website they're starting over themselves
$('#done').addEventListener('click', () => restart(SHOW));

addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape') restart(true);                                      // instant wipe
  if (e.target.closest?.('input, textarea')) return;                          // typing an email address
  if (e.key.toLowerCase() === 's' && phase === 'read' && stage !== 'live') setStage('live');  // skip to the live page
  if (e.key.toLowerCase() === 'd') $('#debug').hidden = !$('#debug').hidden;  // status panel
});
addEventListener('pagehide', wipe);
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

/* ---------- run ---------- */

setInterval(() => {
  if (phase === 'read') { look(); savePhoto(performance.now()); }
  if (trackerState.startsWith('failed') && phase === 'read' && !lastBy.ARRIVED) capture('ARRIVED', 'YOU GOT HERE.');
}, 100);

setInterval(() => {
  const quiet = performance.now() - lastInput;
  if (phase === 'read' && !wasStill && quiet > SETTINGS.stillTime && face) {
    wasStill = true; stats.still++; note('WENT STILL');
    capture('WENT STILL', `YOU STOPPED USING THE ${DEVICE}.`);
  }
  // on the first screens, someone watching without touching anything still counts as activity
  const idle = phase === 'read' ? performance.now() - Math.max(lastInput, faceAt) : quiet;
  if (idle > SETTINGS.idleReset && !sessionStorage.getItem('wait')) restart(true);
  if (!$('#debug').hidden) {
    $('#debug').textContent = [
      `CAMERA   ${cameraState}`, `TRACKER  ${trackerState}`, `FACE     ${face ? 'yes' : 'no'}`,
      `STAGE    ${stage}`, `SAVED    ${saved} (every ${SETTINGS.savePhotoEvery / 1000}s)`,
      `PHOTOS   ${shots.length}`, `LAST     ${shots.at(-1)?.kind || '-'}`,
      `AWAY ${stats.away}  LEAN ${stats.leans}  SMILE ${stats.smiles}  BLINK ${stats.blinks}`,
    ].join('\n');
  }
}, 500);

history.scrollRestoration = 'manual';
scrollTo(0, 0);
startTracker();
requestAnimationFrame(drawHome);
runOpening();
if (!sessionStorage.getItem('wait')) startCamera();
