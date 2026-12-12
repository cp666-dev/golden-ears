// Golden Ears: a software 3D renderer the size of a PS1's, and the agent it draws.
//
// No WebGL, no library. Triangles are flat-shaded, sorted back to front and drawn with
// canvas paths at a tiny resolution the page scales up. Vertices snap to whole pixels, so
// edges crawl as the model moves, and colours are cut to 15 bits, so shading bands. Those
// two things are most of what makes a 1997 console look the way it does.

const Poly = (() => {
  // Matrices: column-major 4x4 in flat arrays ---------------------------------------------
  const I = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  function mul(a, b) {
    const o = new Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  const T = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  const S = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
  function RX(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  }
  function RY(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  }
  function RZ(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  const chain = (...ms) => ms.reduce((acc, m) => mul(acc, m), I());
  function apply(m, v) {
    const [x, y, z] = v;
    return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
  }

  // Primitives: every mesh is { verts: [[x,y,z]], faces: [[i, j, k, color]] } ---------------
  function box(w, h, d, color, { taper = 1, y0 = -h / 2 } = {}) {
    const hw = w / 2;
    const hd = d / 2;
    const tw = hw * taper;
    const td = hd * taper;
    const y1 = y0 + h;
    const verts = [
      [-hw, y0, -hd], [hw, y0, -hd], [hw, y0, hd], [-hw, y0, hd],
      [-tw, y1, -td], [tw, y1, -td], [tw, y1, td], [-tw, y1, td],
    ];
    const quads = [
      [3, 2, 6, 7], // front (+z)
      [1, 0, 4, 5], // back
      [0, 3, 7, 4], // left
      [2, 1, 5, 6], // right
      [7, 6, 5, 4], // top
      [0, 1, 2, 3], // bottom
    ];
    const faces = [];
    for (const [a, b, c, d2] of quads) faces.push([a, b, c, color], [a, c, d2, color]);
    return { verts, faces };
  }

  function cylinder(r, h, segs, color, { axis = 'y', r2 = r, cap = true } = {}) {
    const verts = [];
    const faces = [];
    const ring = (y, rad) => {
      const start = verts.length;
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const p = [Math.cos(a) * rad, y, Math.sin(a) * rad];
        verts.push(axis === 'x' ? [p[1], p[0], p[2]] : axis === 'z' ? [p[0], p[2], p[1]] : p);
      }
      return start;
    };
    const b = ring(-h / 2, r);
    const t = ring(h / 2, r2);
    // A y-axis ring runs the other way round, so its faces wind the other way too.
    const flip = axis === 'y';
    const tri = (p, q, r2) => (flip ? [p, r2, q, color] : [p, q, r2, color]);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      faces.push(tri(b + i, b + j, t + j), tri(b + i, t + j, t + i));
    }
    if (cap) {
      const cb = verts.push(axis === 'x' ? [-h / 2, 0, 0] : axis === 'z' ? [0, 0, -h / 2] : [0, -h / 2, 0]) - 1;
      const ct = verts.push(axis === 'x' ? [h / 2, 0, 0] : axis === 'z' ? [0, 0, h / 2] : [0, h / 2, 0]) - 1;
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        faces.push(tri(cb, b + j, b + i), tri(ct, t + i, t + j));
      }
    }
    return { verts, faces };
  }

  function sphere(r, color, lat = 4, lon = 7) {
    const verts = [];
    const faces = [];
    for (let i = 0; i <= lat; i++) {
      const phi = (i / lat) * Math.PI;
      for (let j = 0; j < lon; j++) {
        const th = (j / lon) * Math.PI * 2;
        verts.push([Math.sin(phi) * Math.cos(th) * r, Math.cos(phi) * r, Math.sin(phi) * Math.sin(th) * r]);
      }
    }
    for (let i = 0; i < lat; i++) {
      for (let j = 0; j < lon; j++) {
        const a = i * lon + j;
        const b = i * lon + ((j + 1) % lon);
        const c = (i + 1) * lon + ((j + 1) % lon);
        const d = (i + 1) * lon + j;
        if (i > 0) faces.push([a, b, c, color]);
        if (i < lat - 1) faces.push([a, c, d, color]);
      }
    }
    return { verts, faces };
  }

  function merge(...meshes) {
    const verts = [];
    const faces = [];
    for (const m of meshes) {
      const off = verts.length;
      verts.push(...m.verts);
      for (const f of m.faces) faces.push([f[0] + off, f[1] + off, f[2] + off, f[3]]);
    }
    return { verts, faces };
  }

  function transformed(mesh, m) {
    return { verts: mesh.verts.map((v) => apply(m, v)), faces: mesh.faces };
  }

  // Colour -----------------------------------------------------------------------------------
  const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
  /** 5 bits per channel, the PlayStation's frame buffer. */
  const to15 = (v) => Math.round(Math.max(0, Math.min(255, v)) / 8.226) * 8.226;
  function shade(rgb, k, fog, fogRgb) {
    const out = [0, 0, 0];
    for (let i = 0; i < 3; i++) out[i] = to15(rgb[i] * k * (1 - fog) + fogRgb[i] * fog);
    return `rgb(${out[0] | 0},${out[1] | 0},${out[2] | 0})`;
  }

  // Renderer -----------------------------------------------------------------------------------
  class Renderer {
    constructor(canvas, width, height, { background = '#070907', fog = [0.55, 1] } = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      canvas.width = width;
      canvas.height = height;
      this.w = width;
      this.h = height;
      this.background = background;
      this.bgRgb = hex(background);
      this.fog = fog; // [start, end] as fractions of camera far
      this.far = 9;
      this.light = norm([0.45, 0.8, 0.4]);
      this.setCamera([0, 1.1, 3.4], [0, 1, 0], 52);
      this.colorCache = new Map();
    }

    setCamera(pos, target, fovDeg) {
      this.camPos = pos;
      this.camTarget = target;
      this.focal = this.h / 2 / Math.tan((fovDeg * Math.PI) / 360);
      // Look-at basis: z forward, x right, y up.
      const f = norm(sub(target, pos));
      const r = norm(cross(f, [0, 1, 0]));
      const u = cross(r, f);
      this.view = (v) => {
        const d = sub(v, pos);
        return [dot(d, r), dot(d, u), dot(d, f)];
      };
    }

    project(v) {
      const [x, y, z] = this.view(v);
      if (z < 0.05) return null;
      const s = this.focal / z;
      // Snap to the pixel grid: this is the PS1 wobble.
      return [Math.round(this.w / 2 + x * s), Math.round(this.h / 2 - y * s), z];
    }

    /** Draw meshes (already in world space) and optional line sets. */
    render(meshes, lines = [], { silhouette } = {}) {
      const { ctx, w, h } = this;
      ctx.fillStyle = this.background;
      ctx.fillRect(0, 0, w, h);
      const tris = [];
      for (const mesh of meshes) {
        const pv = mesh.verts.map((v) => this.project(v));
        for (const f of mesh.faces) {
          const a = pv[f[0]];
          const b = pv[f[1]];
          const c = pv[f[2]];
          if (!a || !b || !c) continue;
          // Back-face cull in screen space.
          const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
          if (area >= 0) continue;
          if (Math.max(a[0], b[0], c[0]) < 0 || Math.min(a[0], b[0], c[0]) > w || Math.max(a[1], b[1], c[1]) < 0 || Math.min(a[1], b[1], c[1]) > h) continue;
          const z = (a[2] + b[2] + c[2]) / 3;
          let fill;
          if (silhouette) fill = silhouette;
          else {
            const n = norm(cross(sub(mesh.verts[f[1]], mesh.verts[f[0]]), sub(mesh.verts[f[2]], mesh.verts[f[0]])));
            const lambert = Math.max(0, dot(n, this.light));
            // Three steps of light, like a console with no per-pixel anything.
            const k = 0.48 + 0.52 * (Math.round(lambert * 3) / 3);
            const fogAmt = clamp((z / this.far - this.fog[0]) / (this.fog[1] - this.fog[0]), 0, 1);
            const key = `${f[3]}|${k.toFixed(2)}|${fogAmt.toFixed(2)}`;
            fill = this.colorCache.get(key);
            if (!fill) {
              fill = shade(hex(f[3]), k, fogAmt, this.bgRgb);
              this.colorCache.set(key, fill);
            }
          }
          tris.push({ a, b, c, z, fill });
        }
      }
      tris.sort((p, q) => q.z - p.z);
      for (const t of tris) {
        ctx.fillStyle = t.fill;
        ctx.beginPath();
        ctx.moveTo(t.a[0], t.a[1]);
        ctx.lineTo(t.b[0], t.b[1]);
        ctx.lineTo(t.c[0], t.c[1]);
        ctx.closePath();
        ctx.fill();
        // Hairline stroke in the same colour hides the seams canvas anti-aliasing leaves.
        ctx.strokeStyle = t.fill;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      for (const line of lines) {
        const a = this.project(line.a);
        const b = this.project(line.b);
        if (!a || !b) continue;
        const fogAmt = clamp(((a[2] + b[2]) / 2 / this.far - this.fog[0]) / (this.fog[1] - this.fog[0]), 0, 1);
        ctx.strokeStyle = shade(hex(line.color), 1, fogAmt, this.bgRgb);
        ctx.beginPath();
        ctx.moveTo(a[0] + 0.5, a[1] + 0.5);
        ctx.lineTo(b[0] + 0.5, b[1] + 0.5);
        ctx.stroke();
      }
    }
  }

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  // The agent --------------------------------------------------------------------------------
  const C = {
    suit: '#1c2033',
    suitDark: '#141726',
    shirt: '#e8e4d8',
    tie: '#7a1d22',
    skin: '#d5a277',
    hair: '#2a1a12',
    eye: '#15110f',
    phones: '#171717',
    ring: '#d2a94a',
    gold: '#e4bd5a',
    micHandle: '#6f7480',
    micGrille: '#b9bec8',
    shoe: '#0f0f12',
    cuff: '#e8e4d8',
  };

  /** Idle, aiming, firing, celebrating, failing: each is a set of joint angles. */
  const POSES = {
    // Shoulder angles are [pitch, yaw, roll]: pitch toward the camera is negative, roll out from the body
    // is positive on the right arm and negative on the left.
    idle: { bodyYaw: 0.35, headYaw: -0.2, headPitch: 0.05, rShoulder: [-0.4, 0, 0.45], rElbow: 0.9, lShoulder: [-0.5, 0.1, 2.3], lElbow: 2.5, lean: 0 },
    listen: { bodyYaw: 0.5, headYaw: -0.35, headPitch: 0.12, rShoulder: [-0.6, 0, 0.5], rElbow: 1.0, lShoulder: [-0.5, 0.1, 2.3], lElbow: 2.5, lean: 0.04 },
    aim: { bodyYaw: 0.1, headYaw: 0, headPitch: 0, rShoulder: [-1.5, 0, 0.1], rElbow: 0.1, lShoulder: [-0.5, 0.1, 2.3], lElbow: 2.5, lean: -0.03 },
    fire: { bodyYaw: 0.05, headYaw: 0, headPitch: -0.05, rShoulder: [-1.65, 0, 0.1], rElbow: 0.3, lShoulder: [-0.5, 0.1, 2.3], lElbow: 2.5, lean: -0.1 },
    celebrate: { bodyYaw: 0, headYaw: 0, headPitch: -0.3, rShoulder: [-2.7, 0, -0.7], rElbow: 0.4, lShoulder: [-2.7, 0, 0.7], lElbow: 0.4, lean: -0.06 },
    facepalm: { bodyYaw: 0.2, headYaw: 0.1, headPitch: 0.45, rShoulder: [0.3, 0, 0.1], rElbow: 1.0, lShoulder: [-1.6, -0.3, -0.2], lElbow: 2.7, lean: 0.08 },
    shrug: { bodyYaw: 0.1, headYaw: 0.15, headPitch: 0.1, rShoulder: [0.1, 0, 1.0], rElbow: 1.7, lShoulder: [0.1, 0, -1.0], lElbow: 1.7, lean: 0 },
    walk: { bodyYaw: -Math.PI / 2, headYaw: 0, headPitch: 0, rShoulder: [0.2, 0, 0.1], rElbow: 0.6, lShoulder: [-0.2, 0, -0.1], lElbow: 0.4, lean: 0 },
  };

  class Agent {
    constructor() {
      this.pose = { ...POSES.idle, rShoulder: [...POSES.idle.rShoulder], lShoulder: [...POSES.idle.lShoulder] };
      this.target = POSES.idle;
      this.mood = 'idle';
      this.aim = 0.5;
      this.level = 0;
      this.t = 0;
      this.cheats = { bigHead: false, goldenMic: false };
      this.walkPhase = 0;
      this.spin = 0;
      this.recoil = 0;
      this.buildParts();
    }

    buildParts() {
      const p = {};
      p.torso = merge(
        box(0.52, 0.62, 0.3, C.suit, { taper: 0.82, y0: 0 }),
        transformed(box(0.1, 0.44, 0.03, C.shirt, { y0: 0.12, taper: 2.4 }), T(0, 0, 0.15)),
        transformed(box(0.07, 0.3, 0.025, C.tie, { y0: 0.2, taper: 0.5 }), T(0, 0, 0.17)),
        transformed(box(0.06, 0.05, 0.03, C.tie, { y0: 0.5 }), T(0, 0, 0.17)),
        transformed(box(0.56, 0.08, 0.34, C.suitDark, { y0: 0.58 }), T(0, 0, 0)),
      );
      p.hips = box(0.46, 0.2, 0.28, C.suitDark, { y0: -0.2 });
      p.neck = box(0.12, 0.1, 0.12, C.skin, { y0: 0 });
      p.head = merge(
        box(0.3, 0.34, 0.3, C.skin, { y0: 0 }),
        transformed(box(0.33, 0.1, 0.33, C.hair, { y0: 0.28 }), T(0, 0, -0.02)),
        transformed(box(0.33, 0.1, 0.08, C.hair, { y0: 0.22 }), T(0, 0, -0.14)),
        transformed(box(0.05, 0.04, 0.02, C.eye), T(-0.07, 0.2, 0.155)),
        transformed(box(0.05, 0.04, 0.02, C.eye), T(0.07, 0.2, 0.155)),
        transformed(box(0.08, 0.02, 0.02, C.hair), T(0.03, 0.09, 0.155)),
      );
      // Headphones: a band of short boxes over the hair and a cup at each ear with a gold ring.
      const band = [];
      for (let i = 0; i <= 6; i++) {
        const a = Math.PI * (i / 6);
        const x = Math.cos(a) * 0.2;
        const y = 0.2 + Math.sin(a) * 0.27;
        band.push(transformed(box(0.05, 0.06, 0.06, C.phones), chain(T(x, y, 0), RZ(-a + Math.PI / 2))));
      }
      const cup = (sx) => merge(
        transformed(cylinder(0.11, 0.07, 8, C.phones, { axis: 'x' }), T(sx * 0.19, 0.17, 0)),
        transformed(cylinder(0.115, 0.02, 8, C.ring, { axis: 'x' }), T(sx * 0.225, 0.17, 0)),
      );
      p.phones = merge(...band, cup(-1), cup(1));
      p.upperArm = box(0.15, 0.34, 0.15, C.suit, { y0: -0.34 });
      p.foreArm = merge(box(0.13, 0.3, 0.13, C.suit, { y0: -0.3 }), transformed(box(0.14, 0.04, 0.14, C.cuff), T(0, -0.29, 0)));
      p.hand = box(0.11, 0.12, 0.1, C.skin, { y0: -0.12 });
      p.micHandle = cylinder(0.035, 0.28, 7, C.micHandle);
      p.micHead = sphere(0.085, C.micGrille);
      p.micHeadGold = sphere(0.085, C.gold);
      p.upperLeg = box(0.19, 0.46, 0.2, C.suit, { y0: -0.46 });
      p.lowerLeg = box(0.17, 0.44, 0.18, C.suit, { y0: -0.44 });
      p.shoe = box(0.17, 0.08, 0.3, C.shoe, { y0: -0.08 });
      this.parts = p;
    }

    setMood(mood) {
      if (!POSES[mood]) return;
      this.mood = mood;
      this.target = POSES[mood];
      if (mood === 'fire') this.recoil = 1;
      if (mood === 'celebrate') this.spin = 1;
    }

    /** 0..1 across the field; the agent turns to point the mic there. */
    aimAt(u) {
      this.aim = clamp(u, 0, 1);
    }

    setLevel(l) {
      this.level = clamp(l, 0, 1);
    }

    update(dt) {
      this.t += dt;
      const ease = 1 - Math.exp(-dt * 7);
      const p = this.pose;
      const q = this.target;
      for (const k of ['bodyYaw', 'headYaw', 'headPitch', 'rElbow', 'lElbow', 'lean']) p[k] = lerp(p[k], q[k], ease);
      for (let i = 0; i < 3; i++) {
        p.rShoulder[i] = lerp(p.rShoulder[i], q.rShoulder[i], ease);
        p.lShoulder[i] = lerp(p.lShoulder[i], q.lShoulder[i], ease);
      }
      this.recoil = Math.max(0, this.recoil - dt * 4);
      this.spin = Math.max(0, this.spin - dt * 0.9);
      if (this.mood === 'walk') this.walkPhase += dt * 7;
    }

    /** World-space meshes for this frame. */
    meshes() {
      const p = this.pose;
      const parts = this.parts;
      const bob = Math.sin(this.t * 2.2) * 0.012 + this.level * 0.03 * Math.sin(this.t * 14);
      const aimYaw = (this.aim - 0.5) * 1.6;
      const pointing = this.mood === 'aim' || this.mood === 'fire';
      const spinYaw = this.spin > 0 ? (1 - this.spin) * Math.PI * 2 : 0;
      const yaw = (this.yawOverride ?? p.bodyYaw + (pointing ? aimYaw * 0.6 : 0)) + spinYaw;
      const root = chain(T(0, 0.98 + bob, 0), RY(yaw), RZ(p.lean));
      const out = [];
      const put = (mesh, m) => out.push(transformed(mesh, m));

      put(parts.hips, root);
      const chest = chain(root, RX(-0.02));
      put(parts.torso, chest);
      const neckM = chain(chest, T(0, 0.64, 0));
      put(parts.neck, neckM);
      const headScale = this.cheats.bigHead ? 1.9 : 1;
      const headM = chain(neckM, T(0, 0.1, 0), RY(p.headYaw + (pointing ? aimYaw * 0.4 : 0)), RX(p.headPitch), S(headScale, headScale, headScale));
      put(parts.head, headM);
      put(parts.phones, headM);

      // Arms: shoulder pivot, then elbow bend around x.
      const shoulder = (side, angles, elbow) => {
        const sM = chain(chest, T(side * 0.33, 0.56, 0), RZ(angles[2]), RY(angles[1]), RX(angles[0]));
        put(parts.upperArm, sM);
        const eM = chain(sM, T(0, -0.34, 0), RX(-elbow));
        put(parts.foreArm, eM);
        const hM = chain(eM, T(0, -0.3, 0));
        put(parts.hand, hM);
        return hM;
      };
      const rightHand = shoulder(1, p.rShoulder, p.rElbow + this.recoil * 0.5);
      shoulder(-1, p.lShoulder, p.lElbow);
      // The microphone continues the line of the forearm out of the fist.
      put(parts.micHandle, chain(rightHand, T(0, -0.14, 0)));
      put(this.cheats.goldenMic ? parts.micHeadGold : parts.micHead, chain(rightHand, T(0, -0.36, 0)));

      // Legs: a walk cycle when walking, else a slight stance.
      const leg = (side, phase) => {
        const swing = this.mood === 'walk' ? Math.sin(this.walkPhase + phase) * 0.5 : side * -0.04;
        const hM = chain(root, T(side * 0.12, -0.18, 0), RX(swing));
        put(parts.upperLeg, hM);
        const knee = this.mood === 'walk' ? Math.max(0, -Math.sin(this.walkPhase + phase)) * 0.9 : 0.05;
        const kM = chain(hM, T(0, -0.46, 0), RX(knee));
        put(parts.lowerLeg, kM);
        put(parts.shoe, chain(kM, T(0, -0.44, 0.05)));
      };
      leg(1, 0);
      leg(-1, Math.PI);
      return out;
    }
  }

  /** Floor grid lines around the agent, in world space. */
  function floorGrid(size = 3, step = 0.5, color = '#1e3a28') {
    const lines = [];
    for (let i = -size; i <= size + 1e-9; i += step) {
      lines.push({ a: [i, 0, -size], b: [i, 0, size], color }, { a: [-size, 0, i], b: [size, 0, i], color });
    }
    return lines;
  }

  return { Renderer, Agent, POSES, floorGrid, box, cylinder, sphere, merge, transformed, T, RX, RY, RZ, S, chain };
})();

globalThis.Poly = Poly;
