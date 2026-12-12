// Golden Ears: the opening. White dots cross the screen, the last one opens into a
// microphone grille, the agent walks in, turns, raises the mic, and gold runs down the lens.
// Drawn at 320 x 200 and scaled up, so the dots are proper fat pixels.

const Barrel = (() => {
  const W = 320;
  const H = 200;

  class Sequence {
    constructor(canvas, agent) {
      this.canvas = canvas;
      canvas.width = W;
      canvas.height = H;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.ctx.imageSmoothingEnabled = false;
      this.agent = agent;
      // The agent is drawn as a silhouette into its own buffer, then clipped into the barrel.
      this.inner = document.createElement('canvas');
      this.renderer = new Poly.Renderer(this.inner, 120, 120, { background: '#ffffff' });
      this.renderer.setCamera([0, 1.0, 5.6], [0, 0.95, 0], 40);
      this.start = performance.now();
      this.phase = 'dots';
      this.fired = false;
      this.onFire = undefined;
      this.onTitle = undefined;
      this.done = false;
      this.last = this.start;
      this.walkX = 1.9;
    }

    get t() { return (performance.now() - this.start) / 1000; }

    /** Skip ahead to the resting title state. */
    finish() {
      this.start = performance.now() - 7000;
    }

    frame(now) {
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      const t = this.t;
      const { ctx } = this;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);

      // 0 to 1.8 s: dots. Each one steps across; the newest is the only solid one.
      const dotR = 9;
      const cy = H / 2;
      if (t < 1.8) {
        const steps = 7;
        const k = Math.min(steps, Math.floor(t / 0.24));
        for (let i = 0; i <= k; i++) {
          const x = 40 + i * 40;
          ctx.fillStyle = i === k ? '#fff' : '#fff';
          ctx.beginPath();
          ctx.arc(x, cy, dotR, 0, Math.PI * 2);
          ctx.fill();
          if (i < k) {
            // Older dots are rings: the barrel's rifling in miniature.
            ctx.fillStyle = '#000';
            ctx.beginPath();
            ctx.arc(x, cy, dotR - 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        return;
      }

      // 1.8 s on: the barrel. It slides from the last dot's spot to centre and grows.
      const grow = Math.min(1, (t - 1.8) / 0.7);
      const ease = 1 - (1 - grow) ** 3;
      const bx = 280 + (W / 2 - 280) * ease;
      const r = dotR + (78 - dotR) * ease;
      // Rifling rings.
      for (let i = 6; i >= 0; i--) {
        ctx.fillStyle = i % 2 ? '#0a0a0a' : '#1a1a1a';
        ctx.beginPath();
        ctx.arc(bx, cy, r + 6 + i * 7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(bx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      if (grow >= 1) {
        // Inside the lens: the agent walks in from the right, stops, turns, aims.
        const a = this.agent;
        const since = t - 2.5;
        if (since < 1.6) {
          a.setMood('walk');
          a.yawOverride = undefined;
          this.walkX = Math.max(0, 1.9 - since * 1.3);
        } else if (since < 2.4) {
          // He stops, turns side-on and raises the mic: the classic profile, mic in silhouette.
          if (a.mood !== 'aim') a.setMood('aim');
          a.yawOverride = -1.2;
        } else if (!this.fired) {
          a.setMood('fire');
          a.yawOverride = -1.2;
          this.fired = true;
          this.onFire?.();
        }
        a.update(dt);
        const meshes = a.meshes().map((m) => ({ verts: m.verts.map(([x, y, z]) => [x + this.walkX, y, z]), faces: m.faces }));
        this.renderer.render(meshes, [], { silhouette: '#000' });
        ctx.save();
        ctx.beginPath();
        ctx.arc(bx, cy, r - 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(this.inner, bx - 76, cy - 76, 152, 152);
        // The grille: a hex-ish dot lattice over the lens, dark, like a mic head seen end-on.
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        for (let yy = -r; yy < r; yy += 8) {
          const off = (Math.round(yy / 8) % 2) * 4;
          for (let xx = -r; xx < r; xx += 8) {
            if (xx * xx + yy * yy > r * r) continue;
            ctx.fillRect(Math.round(bx + xx + off), Math.round(cy + yy), 2, 2);
          }
        }
        ctx.restore();

        // The shot: a flash, then gold runs down from the top of the frame.
        if (this.fired) {
          const f = t - 4.9;
          if (f < 0.12) {
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, W, H);
          } else {
            const drip = Math.min(1.25, (f - 0.12) / 1.4);
            ctx.fillStyle = '#d9ad3c';
            for (let x = 0; x < W; x += 4) {
              const col = Math.floor(x / 4);
              const speed = 0.75 + 0.5 * Math.abs(Math.sin(col * 12.9898) * 43758.5453 % 1);
              const h = Math.max(0, drip * speed * H * 1.1 - (col % 3) * 6);
              ctx.fillRect(x, 0, 4, Math.round(h));
            }
            // A lighter streak on every fourth column, so the wash reads as liquid.
            ctx.fillStyle = '#f0cf6a';
            for (let x = 8; x < W; x += 16) {
              const col = Math.floor(x / 4);
              const speed = 0.75 + 0.5 * Math.abs(Math.sin(col * 12.9898) * 43758.5453 % 1);
              const h = Math.max(0, drip * speed * H * 1.1 - 10);
              ctx.fillRect(x, 0, 2, Math.round(h));
            }
            if (drip >= 1 && !this.done) {
              this.done = true;
              this.onTitle?.();
            }
          }
        }
      }
    }
  }

  return { Sequence };
})();

globalThis.Barrel = Barrel;
