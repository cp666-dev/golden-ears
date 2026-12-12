// Golden Ears: the mission report card (1200 x 630 PNG) and the copy-to-clipboard text.

const Share = (() => {
  const G = globalThis.GoldenGame;

  async function card({ mode, total, rank, results, rounds, day }) {
    await document.fonts.ready;
    const W = 1200;
    const H = 630;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#05080a';
    ctx.fillRect(0, 0, W, H);
    // A console frame buffer: a soft green vignette and scanlines.
    const g = ctx.createRadialGradient(W / 2, H / 2, 100, W / 2, H / 2, 760);
    g.addColorStop(0, 'rgba(20, 50, 30, 0.55)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#e4bd5a';
    ctx.font = '400 54px Michroma';
    ctx.fillText('GOLDEN EARS', 80, 130);
    ctx.fillStyle = '#9ad39b';
    ctx.font = '400 22px Michroma';
    ctx.fillText('MISSION REPORT', 82, 170);

    ctx.fillStyle = '#d7d2c4';
    ctx.font = '400 40px "Jersey 20"';
    const label = day ? `TODAY'S MISSION  #${G.dayNumber(day)}` : mode.name.toUpperCase();
    ctx.fillText(label, 82, 232);

    // Status, GoldenEye style.
    ctx.font = '400 24px Michroma';
    ctx.fillStyle = rank.status === 'FAILED' ? '#d9534f' : '#f0f0e6';
    ctx.fillText(`MISSION STATUS: ${rank.status}`, 82, 290);

    // Score
    ctx.fillStyle = '#f6e7b6';
    ctx.font = '400 150px "Jersey 20"';
    const scoreText = total.toLocaleString('en-GB');
    ctx.fillText(scoreText, 76, 440);
    const sw = ctx.measureText(scoreText).width;
    ctx.fillStyle = '#9ad39b';
    ctx.font = '400 30px "Jersey 20"';
    ctx.fillText('PTS', 90 + sw, 440);

    ctx.fillStyle = '#e4bd5a';
    ctx.font = '400 26px Michroma';
    ctx.fillText(`RANK: ${rank.title.toUpperCase()}`, 82, 500);

    // One bar per round, in 6 px blocks.
    const bx = 760;
    const by = 470;
    const bw = 36;
    const gap = 14;
    results.forEach((r, i) => {
      const blocks = Math.max(1, Math.round(r.accuracy * 14));
      const x = bx + i * (bw + gap);
      for (let b = 0; b < 14; b++) {
        ctx.fillStyle = b < blocks ? (r.accuracy > 0.5 ? '#e4bd5a' : '#7a6a3a') : '#1b2a20';
        ctx.fillRect(x, by - b * 12, bw, 8);
      }
    });
    ctx.fillStyle = '#5f7a66';
    ctx.font = '400 22px "Jersey 20"';
    ctx.fillText(`${rounds.length} ROUNDS`, bx, by + 40);

    ctx.fillStyle = '#5f7a66';
    ctx.font = '400 20px "Jersey 20"';
    ctx.fillText('PLAYED ON THE LUNA ENGINE', 82, 580);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#9ad39b';
    ctx.fillText('LICENSED TO EQ', W - 80, 580);

    for (let y = 0; y < H; y += 3) {
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(0, y, W, 1);
    }
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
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
