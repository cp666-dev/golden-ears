class Agent {
  mood = 'listen';
  cheats = {};
  aim = 0.5;
  level = 0;
  t = 0;
  recoil = 0;

  setMood(mood) {
    this.mood = mood;
    if (mood === 'fire') this.recoil = 1;
  }
  aimAt(u) { this.aim = Math.max(0, Math.min(1, u)); }
  setLevel(level) { this.level = Math.max(0, Math.min(1, level)); }
  update(dt) {
    this.t += dt;
    this.recoil = Math.max(0, this.recoil - 4 * dt);
  }
}

// Agent portrait in 380 × 470 poster coordinates. Cache the ink paths across frames.
class Portrait {
  static paths = new Map();

  constructor(canvas, w, h) {
    canvas.width = w * 2;
    canvas.height = h * 2;
    this.ctx = canvas.getContext('2d');
    this.scale = canvas.width / 380;
    this.crop = (470 - 380 * h / w) * 0.38;
    this.turn = this.tilt = this.lift = 0;
  }

  render(agent) {
    const c = this.ctx;
    const ink = '#081117', gold = '#f2c978', steel = '#466275';
    const paint = (color, d, width) => {
      if (!Portrait.paths.has(d)) Portrait.paths.set(d, new Path2D(d));
      const path = Portrait.paths.get(d);
      if (width) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke(path);
      } else {
        c.fillStyle = color;
        c.fill(path);
      }
    };
    const oval = (color, x, y, rx, ry, width) => {
      c.beginPath();
      c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      if (width) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke();
      } else {
        c.fillStyle = color;
        c.fill();
      }
    };
    const { mood, level, aim, cheats, t } = agent;
    const tracking = mood === 'aim' || mood === 'fire';
    const win = mood === 'celebrate';
    const miss = mood === 'facepalm';
    const tilt = miss ? 0.23 : win ? -0.15 : mood === 'shrug' ? -0.09 : 0;
    this.turn += ((tracking ? aim - 0.5 : 0) - this.turn) * 0.18;
    this.tilt += (tilt - this.tilt) * 0.16;
    this.lift += ((tracking ? 28 : win ? 40 : 0) - this.lift) * 0.2;
    c.setTransform(this.scale, 0, 0, this.scale, 0, -this.crop * this.scale);
    c.fillStyle = '#102731';
    c.fillRect(0, 0, 380, 470);
    oval('#19434a', 204, 217, 171, 171);
    oval('#467475', 204, 217, 183, 183, 1);
    oval(win ? '#ffda87' : '#dca954', 204, 217, 149, 149);
    // Horizontal slits of light through the studio blinds.
    paint('#102731', 'M0 237H380V241H0Z M0 257H380V265H0Z M0 277H380V289H0Z M0 297H380V317H0Z');
    c.save();
    c.translate(0, Math.sin(t * 2) * 2 - level * 4);
    c.save();
    c.translate(-13, 19);
    c.scale(0.87, 0.87);
    // Dinner jacket and satin lapels.
    paint(ink, 'M-15 542L9 373Q13 352 44 338L135 296L235 294L330 343Q356 354 363 391L393 542Z');
    paint('#263e50', 'M0 530L14 371Q20 351 52 340L135 299L64 359L39 458L42 383Z M276 327L337 354L356 383L316 357L292 402Z');
    paint('#e5e3d7', 'M123 301L144 263L227 270L260 318L225 475Z');
    paint('#97b1b5', 'M135 292L221 337L246 304L240 371L219 347L191 388Z');
    paint('#304957', 'M126 285L69 334L100 340L70 356L213 467Z M247 298L291 337L269 343L292 358L231 459Z');
    paint('#122330', 'M126 291L89 331L202 451Z M247 304L278 334L235 435Z');
    paint(ink, 'M178 330L218 342L249 326L252 366L220 354L183 373Z');
    paint(steel, 'M183 335L208 344L185 341Z M214 342H226V346H214Z');
    paint(gold, 'M297 396L330 383L339 393Z');
    paint('#754233', 'M137 207L234 250L229 305L217 331L136 284Z');

    c.save();
    c.translate(181 + this.turn * 22, 269 + this.tilt * 40);
    c.rotate(this.tilt + this.turn * 0.14 + Math.sin(t * 2.6) * 0.013);
    if (cheats.bigHead) c.scale(1.2, 1.2);
    c.translate(-181, -269);
    // Three-quarter profile, lit from the right.
    paint('#ad6241', 'M109 135L227 87L267 120L277 170L268 202L274 226L260 269L235 293L204 289L144 249L117 216Z');
    paint('#f2ac70', 'M172 124L246 104L266 126L274 170L258 204L270 226L257 266L236 286L218 281L201 251L209 220L181 203Z');
    paint('#ffd69a', 'M208 123L248 110L266 130L272 161L254 158L249 137Z M221 212L240 201L232 220L205 233Z M234 264L254 258L240 277Z');
    paint('#69392f', 'M241 182L263 218L241 226L229 219L244 218Z M177 219L201 241L196 256L213 279L163 242Z');
    paint('#ffce8d', 'M248 183L271 215L249 219Z');
    paint(ink, win ? 'M207 237Q234 247 261 234Q230 261 207 237Z' : 'M211 242L235 237L259 238L248 242Z');
    paint('#a15c41', 'M227 248H250L235 253Z');
    // Swept hair, temple and rim light.
    paint(ink, 'M136 237Q90 216 87 145L76 151L91 116L79 119Q97 77 152 69Q191 49 247 67L274 58L265 77L289 71Q279 109 237 115L174 121L158 151L157 202L139 183Z');
    paint('#345260', 'M92 119Q132 64 233 78L265 72Q220 93 167 89L190 94Q128 93 92 119Z M145 122L195 100L156 124L146 163Z');
    paint('#668992', 'M112 96Q156 58 223 76Q156 73 112 96Z');
    // Smoked lenses.
    paint(ink, 'M116 155L171 163Q203 156 236 164L247 164Q266 157 286 161L281 176L273 198Q257 204 251 193L242 174L235 175L223 198Q208 210 183 199L165 174L116 164Z');
    paint(steel, 'M174 168L221 167L190 193Z M251 167L278 165L258 185Z');
    paint('#b8dbd8', 'M181 169L194 168L184 177Z M199 168H203L190 183Z M255 168H263L257 174Z');
    paint(gold, 'M153 162L176 165V168L153 166Z');
    // Over-ear monitors.
    paint(ink, 'M100 184Q66 55 191 53Q243 54 260 79Q203 58 159 88Q117 116 121 183Z');
    paint(gold, 'M100 166Q81 60 189 57Q109 70 109 164Z');
    oval(ink, 117, 193, 42, 54);
    oval('#345260', 108, 192, 33, 47);
    oval(gold, 105, 192, 29, 43);
    oval('#91602d', 101, 193, 24, 38);
    oval(ink, 104, 191, 23, 35);
    oval('#233d4b', 101, 191, 18, 30);
    paint(gold, 'M92 187H95V197H92Z M99 179H102V204H99Z M106 184H109V199H106Z');

    c.restore();
    c.restore();

    // Arm thrust forward. The studio mic pivots with the wrist, clear of the face.
    c.translate(190, 345 - this.lift * 0.65 + agent.recoil * 8);
    c.rotate(1.06 + this.turn * 0.44 + this.tilt + this.lift * 0.003);
    paint(ink, 'M-52 171L-45 42L38 35L90 179Z');
    paint('#304957', 'M-47 145L-42 45L27 43L-21 60Z');
    paint('#e3dfce', 'M-40 44L-39 23L32 19L36 43L-18 52Z');
    oval(gold, -28, 38, 4, 4);
    paint('#814332', 'M-39 28L-47 -12L-29 -48L7 -61L27 -47L37 6L24 31L-17 38Z');
    const metal = cheats.goldenMic ? '#e8ac4d' : '#95b0bb';
    paint(ink, 'M-31 -104H31L16 65Q0 76 -16 65Z');
    paint(cheats.goldenMic ? '#956121' : '#2e4557', 'M-26 -95H25L13 62L-5 67Z');
    paint(metal, 'M-23 -93H-15L-7 64H-12Z M-16 53H15V58H-16Z');
    paint(gold, 'M-28 -88H28V-82H-28Z');
    c.save();
    c.translate(0, -127);
    const reach = 1 + this.lift * 0.005;
    c.scale(reach, reach);
    c.translate(0, 127);
    // Wire grille, central seam and rim light.
    oval(ink, 0, -127, 48, 48);
    oval(metal, 0, -128, 44, 44);
    oval(cheats.goldenMic ? '#986523' : '#405b6b', 5, -123, 38, 38);
    c.save();
    c.beginPath();
    c.arc(0, -128, 42, 0, Math.PI * 2);
    c.clip();
    c.translate(0, -128);
    c.rotate(Math.PI / 4);
    c.beginPath();
    for (let i = -42; i <= 42; i += 6) {
      c.moveTo(i, -44); c.lineTo(i, 44);
      c.moveTo(-44, i); c.lineTo(44, i);
    }
    c.strokeStyle = ink;
    c.lineWidth = 2;
    c.stroke();
    c.restore();
    paint(ink, 'M-46 -135Q0 -121 46 -135V-124Q0 -109 -46 -124Z');
    paint(metal, 'M-45 -132Q0 -118 45 -132V-127Q0 -113 -45 -127Z');
    paint('#fff4cc', 'M-40 -144Q-29 -174 5 -170Q-23 -164 -40 -144Z');
    c.restore();
    // Knuckles wrap around the handle, with the thumb crossing the grip.
    for (let i = 0; i < 4; i++) {
      c.save();
      c.translate(i * 2, i * 19);
      c.scale(1 - i * 0.085, 1);
      paint('#663729', 'M-13 -46Q-9 -59 32 -52Q48 -49 41 -31L-4 -29Q-16 -30 -13 -46Z');
      paint('#e7925c', 'M-10 -44Q-6 -54 30 -49L39 -42L33 -36L-5 -33Z');
      paint('#ffcb8d', 'M-8 -43Q-6 -51 27 -48L18 -44Z');
      c.restore();
    }
    paint('#a35436', 'M-43 14L-45 -19L-31 -40L-6 -43L9 -23L-5 -14L-17 -21L-21 1Z');
    paint('#f2ac70', 'M-44 -12L-31 -41L-8 -42L6 -25L-4 -19L-18 -29Z');
    c.restore();
  }
}
