// The same agent as HQ, revealed through the dial of a studio level meter.
const Barrel = (() => {
  class Sequence {
    constructor(canvas) {
      this.ctx = canvas.getContext('2d', { alpha: false });
      canvas.width = 2560;
      canvas.height = 1600;
      this.agent = new Agent();
      this.inner = document.createElement('canvas');
      this.view = new Portrait(this.inner, 480, 480);
      this.start = this.last = performance.now();
      this.done = false;
    }

    finish() {
      if (this.done) return;
      this.done = true;
      this.onTitle?.();
    }

    frame(now) {
      if (this.done) return;
      const t = (now - this.start) / 1000;
      if (t >= 5.3 || Fx.reducedMotion()) return this.finish();
      const c = this.ctx;
      c.setTransform(2, 0, 0, 2, 1280, 764);
      c.fillStyle = '#060e15';
      c.fillRect(-640, -382, 1280, 800);
      if (t < 1.55) return;
      const ease = (x) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
      const radius = 282 * ease((t - 1.55) / 1.15) * (1 - ease((t - 4.8) / 0.5));
      const agent = this.agent;
      agent.update(Math.min(0.05, (now - this.last) / 1000));
      this.last = now;
      agent.setMood('aim');
      agent.aimAt(ease((t - 2.35) / 1.35) * 0.84);
      if (t >= 3.7 && !this.fired) {
        this.fired = true;
        agent.setMood('fire');
      }
      this.view.render(agent);
      c.save();
      c.beginPath();
      c.arc(0, 0, radius, 0, Math.PI * 2);
      c.clip();
      c.drawImage(this.inner, -299, -285, 570, 570);
      c.restore();
      c.strokeStyle = '#f2c978';
      c.lineWidth = 3;
      c.stroke();
      c.save();
      c.rotate(-Math.PI * 0.75);
      for (let i = 0; i <= 120; i++) {
        c.fillStyle = i <= 120 * agent.aim ? '#f2c978' : '#38515c';
        c.fillRect(-1, radius + 12, 2, i % 10 ? 8 : 24);
        c.rotate(Math.PI / 80);
      }
      c.restore();
      if (this.fired) {
        c.beginPath();
        c.arc(0, 0, radius + 480 * (t - 3.7), 0, Math.PI * 2);
        c.strokeStyle = 'rgba(242,201,120,' + Math.max(0, 1 - (t - 3.7)) + ')';
        c.stroke();
      }
    }
  }
  return { Sequence };
})();
