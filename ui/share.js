// Golden Ears: the mission report card (1200 x 630 PNG) and the copy-to-clipboard text.

const Share = (() => {
  const G = globalThis.GoldenGame;

  /**
   * Draw the card and resolve to a PNG Blob. `agent` is a canvas with the agent already
   * rendered in his rank pose; it is blown up with no smoothing, as the game draws him.
   */
  async function card({ mode, total, rank, results, rounds, day, agent }) {
    await document.fonts.ready;
    const W = 1200;
    const H = 630;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    ctx.fillStyle = '#05080a';
    ctx.fillRect(0, 0, W, H);
    // The floor grid in perspective, like the agent cam.
    ctx.strokeStyle = '#143322';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 12; i++) {
      const x = 40 + i * 32;
      ctx.beginPath();
      ctx.moveTo(x, 520);
      ctx.lineTo(240 + (x - 240) * 2.6, H);
      ctx.stroke();
    }
    for (let y = 520; y < H; y += 28) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(480, y);
      ctx.stroke();
    }
    if (agent) ctx.drawImage(agent, 0, 0, agent.width, agent.height, 40, 110, agent.width * 2.1, agent.height * 2.1);

    // The HQ lockup: GOLDEN in white, EARS in gold, 00dB beside it.
    ctx.textBaseline = 'alphabetic';
    ctx.font = '400 56px Michroma';
    ctx.fillStyle = '#efeee4';
    ctx.fillText('GOLDEN', 500, 110);
    const g = ctx.createLinearGradient(0, 120, 0, 170);
    g.addColorStop(0, '#f6e7b6');
    g.addColorStop(0.45, '#e4bd5a');
    g.addColorStop(1, '#9e7b2a');
    ctx.fillStyle = g;
    ctx.fillText('EARS', 500, 168);
    const earsW = ctx.measureText('EARS').width;
    ctx.fillStyle = '#efeee4';
    ctx.font = '400 34px Michroma';
    ctx.fillText('00', 516 + earsW, 168);
    ctx.fillStyle = '#e4bd5a';
    ctx.font = '400 20px Michroma';
    ctx.fillText('dB', 516 + earsW + 66, 168);

    ctx.fillStyle = '#9ad39b';
    ctx.font = '400 22px "Jersey 20"';
    const label = day ? `TODAY'S MISSION #${G.dayNumber(day)}` : mode.name.toUpperCase();
    ctx.fillText(`${label} · ${rounds.length} ROUNDS`, 502, 212);

    // Mission status stamp, tilted like the ones in the game.
    ctx.save();
    ctx.translate(520, 285);
    ctx.rotate(-0.14);
    const statusColor = rank.status === 'FAILED' ? '#ff5a4d' : rank.status === 'INCOMPLETE' ? '#e4bd5a' : '#8fdf9a';
    ctx.font = '400 26px Michroma';
    const text = `MISSION STATUS: ${rank.status}`;
    const tw = ctx.measureText(text).width;
    ctx.strokeStyle = statusColor;
    ctx.lineWidth = 3;
    ctx.strokeRect(-14, -34, tw + 28, 50);
    ctx.strokeRect(-8, -28, tw + 16, 38);
    ctx.fillStyle = statusColor;
    ctx.fillText(text, 0, 0);
    ctx.restore();

    ctx.fillStyle = '#f6e7b6';
    ctx.font = '400 150px "Jersey 20"';
    const scoreText = total.toLocaleString('en-GB');
    ctx.fillText(scoreText, 496, 440);
    const sw = ctx.measureText(scoreText).width;
    ctx.fillStyle = '#9ad39b';
    ctx.font = '400 30px "Jersey 20"';
    ctx.fillText('PTS', 510 + sw, 440);
    ctx.fillStyle = '#e4bd5a';
    ctx.font = '400 24px Michroma';
    ctx.fillText(`RANK: ${rank.title.toUpperCase()}`, 502, 492);

    // One bar per round, coloured by grade as the debrief is.
    const colors = { golden: '#f6e7b6', sharp: '#e4bd5a', close: '#8fdf9a', warm: '#6a5a36', off: '#c8322a' };
    const bx = 500;
    const by = 585;
    const bw = 30;
    const gap = 12;
    results.forEach((r, i) => {
      const blocks = Math.max(1, Math.round(r.accuracy * 7));
      const x = bx + i * (bw + gap);
      for (let b = 0; b < 7; b++) {
        ctx.fillStyle = b < blocks ? colors[r.grade?.id] ?? '#e4bd5a' : '#1b2a20';
        ctx.fillRect(x, by - b * 10, bw, 7);
      }
    });

    ctx.font = '400 20px "Jersey 20"';
    ctx.fillStyle = '#66706a';
    ctx.textAlign = 'right';
    ctx.fillText('PLAYED ON THE LUNA ENGINE', W - 40, 575);
    ctx.fillStyle = '#9ad39b';
    ctx.fillText('LICENSED TO EQ', W - 40, 600);
    ctx.textAlign = 'left';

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
