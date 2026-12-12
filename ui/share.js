// Golden Ears: the result card, drawn on a canvas at 1200 x 630 (the size social sites
// preview), and the copy-to-clipboard text.

const Share = (() => {
  const G = globalThis.GoldenGame;

  function goldGradient(ctx, y0, y1) {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, '#fff1cc');
    g.addColorStop(0.45, '#f4cf7c');
    g.addColorStop(1, '#c99238');
    return g;
  }

  /** Draw the card and resolve to a PNG Blob. */
  async function card({ mode, total, rank, results, rounds, day }) {
    await document.fonts.ready;
    const W = 1200;
    const H = 630;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#0b0a09';
    ctx.fillRect(0, 0, W, H);
    const glow = (x, y, r, color) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, color);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    };
    glow(260, 120, 520, 'rgba(240,180,90,0.22)');
    glow(1050, 600, 480, 'rgba(190,110,60,0.16)');

    ctx.strokeStyle = 'rgba(255,236,204,0.12)';
    ctx.lineWidth = 1;
    ctx.strokeRect(24.5, 24.5, W - 49, H - 49);

    // Brand
    ctx.fillStyle = '#f5efe4';
    ctx.font = '400 40px "Instrument Serif"';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('Golden', 72, 110);
    const goldenW = ctx.measureText('Golden ').width;
    ctx.font = 'italic 400 40px "Instrument Serif"';
    ctx.fillStyle = goldGradient(ctx, 80, 112);
    ctx.fillText('Ears', 72 + goldenW, 110);

    ctx.font = '500 15px "JetBrains Mono"';
    ctx.fillStyle = '#8a8276';
    const label = (day ? `DAILY EAR #${G.dayNumber(day)}` : mode.name.toUpperCase()) + `  ·  ${rounds.length} ROUNDS`;
    ctx.fillText(label.split('').join(String.fromCharCode(8202)), 72, 150);

    // Rank medallion
    const cx = 960;
    const cy = 250;
    ctx.beginPath();
    ctx.arc(cx, cy, 120, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,236,204,0.1)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.beginPath();
    const share = Math.min(1, total / G.maxScore(mode));
    ctx.arc(cx, cy, 120, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share);
    ctx.strokeStyle = goldGradient(ctx, cy - 120, cy + 120);
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(240,198,107,0.6)';
    ctx.shadowBlur = 18;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.font = 'italic 400 150px "Instrument Serif"';
    ctx.textAlign = 'center';
    ctx.fillStyle = goldGradient(ctx, cy - 70, cy + 50);
    ctx.fillText(rank.letter, cx, cy + 48);
    ctx.font = '400 30px "Instrument Serif"';
    ctx.fillStyle = '#c4bbad';
    ctx.fillText(rank.title, cx, cy + 178);
    ctx.textAlign = 'left';

    // Score
    ctx.font = '200 132px Inter';
    ctx.fillStyle = '#f5efe4';
    const scoreText = total.toLocaleString('en-GB');
    ctx.fillText(scoreText, 66, 330);
    const sw = ctx.measureText(scoreText).width;
    ctx.font = '500 18px "JetBrains Mono"';
    ctx.fillStyle = '#8a8276';
    ctx.fillText('PTS', 66 + sw + 16, 330);

    // One bar per round: height is accuracy, no answers given away.
    const bx = 72;
    const by = 520;
    const bw = 54;
    const gap = 14;
    results.forEach((r, i) => {
      const h = 16 + r.accuracy * 120;
      const x = bx + i * (bw + gap);
      ctx.fillStyle = 'rgba(255,236,204,0.06)';
      roundRect(ctx, x, by - 136, bw, 136, 8);
      ctx.fill();
      ctx.fillStyle = r.accuracy > 0.5 ? goldGradient(ctx, by - h, by) : 'rgba(240,198,107,0.35)';
      roundRect(ctx, x, by - h, bw, h, 8);
      ctx.fill();
    });
    ctx.font = '500 15px "JetBrains Mono"';
    ctx.fillStyle = '#5a544c';
    ctx.fillText('Played on the LUNA engine', 72, 568);
    ctx.textAlign = 'right';
    ctx.fillText('Can you hear it?', W - 72, 568);

    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // LUNA's web view and some browsers refuse the async clipboard; fall back to a selection.
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      area.remove();
      return ok;
    }
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  return { card, copy, download };
})();

globalThis.Share = Share;
