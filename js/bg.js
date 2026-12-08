/* ============================================================
   Savart — Animated dot-grid background canvas
   Draws on three canvases simultaneously:
     #bg-dots      — global fixed background (behind all page content)
     #bg-dots-exp  — inside #player-expanded (above its solid dark bg,
                     below its in-flow content via z-index: -1)
     #bg-dots-ds   — inside #screen-deep-scan (same layering as exp)
   Each blob has its own speed multiplier + dual-frequency drift
   so motion stays organic and never fully repeats.
   ============================================================ */

(() => {
  const canvasMain = document.getElementById('bg-dots');
  const canvasExp  = document.getElementById('bg-dots-exp');
  const canvasDs   = document.getElementById('bg-dots-ds');
  if (!canvasMain) return;

  const ctxMain = canvasMain.getContext('2d');
  const ctxExp  = canvasExp ? canvasExp.getContext('2d') : null;
  const ctxDs   = canvasDs  ? canvasDs.getContext('2d')  : null;

  const SPACING = 11;
  const DOT_R   = 0.9;
  const SPEED   = 0.0625; // base cycles/s — 16 s per full cycle

  /* v3.5.552 (themes): el color de los puntos viene del theme activo vía la
     variable CSS --dot-color (tripleta "r,g,b"). Se lee al boot y se re-lee
     cuando app.js dispara 'savart:theme-changed' al cambiar de tema. */
  let _dotRGB = '80,150,255';
  function _readDotColor() {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--dot-color').trim();
      if (v) _dotRGB = v;
    } catch (_) {}
  }
  _readDotColor();
  document.addEventListener('savart:theme-changed', _readDotColor);

  const blobs = [
    { bx:0.20, by:0.20, r:0.20, ax:0.25, ay:0.22, px:0.00, py:1.00, sp:1.00, ax2:0.10, ay2:0.08, px2:0.50, py2:1.30 },
    { bx:0.75, by:0.15, r:0.18, ax:0.22, ay:0.18, px:1.20, py:0.30, sp:1.37, ax2:0.08, ay2:0.10, px2:2.10, py2:0.70 },
    { bx:0.80, by:0.55, r:0.20, ax:0.22, ay:0.35, px:2.10, py:0.80, sp:0.83, ax2:0.08, ay2:0.08, px2:0.90, py2:2.00 },
    { bx:0.20, by:0.65, r:0.20, ax:0.22, ay:0.32, px:1.80, py:0.20, sp:0.74, ax2:0.08, ay2:0.10, px2:2.80, py2:1.10 },
    { bx:0.50, by:0.45, r:0.24, ax:0.42, ay:0.42, px:0.40, py:2.00, sp:1.55, ax2:0.08, ay2:0.08, px2:0.30, py2:1.80 },
    { bx:0.25, by:0.85, r:0.20, ax:0.28, ay:0.18, px:1.00, py:1.20, sp:1.18, ax2:0.08, ay2:0.08, px2:0.70, py2:0.60 },
    { bx:0.75, by:0.80, r:0.20, ax:0.28, ay:0.22, px:1.60, py:0.40, sp:1.43, ax2:0.08, ay2:0.08, px2:0.50, py2:2.10 },
  ];

  // Global canvas state
  let W, H, cols, rows, gridX, gridY;
  // Expanded-player canvas state
  let Wexp = 0, Hexp = 0, colsExp, rowsExp, gridXexp, gridYexp;
  // Deep-scan screen canvas state
  let Wds = 0, Hds = 0, colsDs, rowsDs, gridXds, gridYds;
  let then = null, t = 0;

  /* ── Resize helpers ──────────────────────────────────────── */

  function resizeMain() {
    W = canvasMain.width  = window.innerWidth;
    H = canvasMain.height = window.innerHeight;
    cols = Math.ceil(W / SPACING) + 1;
    rows = Math.ceil(H / SPACING) + 1;
    gridX = new Float32Array(cols);
    gridY = new Float32Array(rows);
    for (let c = 0; c < cols; c++) gridX[c] = c * SPACING + SPACING / 2;
    for (let r = 0; r < rows; r++) gridY[r] = r * SPACING + SPACING / 2;
  }

  function resizeExp(w, h) {
    if (!canvasExp) return;
    Wexp = canvasExp.width  = w;
    Hexp = canvasExp.height = h;
    colsExp = Math.ceil(Wexp / SPACING) + 1;
    rowsExp = Math.ceil(Hexp / SPACING) + 1;
    gridXexp = new Float32Array(colsExp);
    gridYexp = new Float32Array(rowsExp);
    for (let c = 0; c < colsExp; c++) gridXexp[c] = c * SPACING + SPACING / 2;
    for (let r = 0; r < rowsExp; r++) gridYexp[r] = r * SPACING + SPACING / 2;
  }

  function resizeDs(w, h) {
    if (!canvasDs) return;
    Wds = canvasDs.width  = w;
    Hds = canvasDs.height = h;
    colsDs = Math.ceil(Wds / SPACING) + 1;
    rowsDs = Math.ceil(Hds / SPACING) + 1;
    gridXds = new Float32Array(colsDs);
    gridYds = new Float32Array(rowsDs);
    for (let c = 0; c < colsDs; c++) gridXds[c] = c * SPACING + SPACING / 2;
    for (let r = 0; r < rowsDs; r++) gridYds[r] = r * SPACING + SPACING / 2;
  }

  /* ResizeObserver watches container elements — fires whenever they become
     visible or change size, even if window.resize hasn't fired.
     Key fix for mobile: sections are display:none at boot. */
  if (window.ResizeObserver) {
    if (canvasExp) {
      const ro = new ResizeObserver(entries => {
        for (const entry of entries) {
          const { inlineSize: w, blockSize: h } = entry.contentBoxSize?.[0] ||
            { inlineSize: entry.contentRect.width, blockSize: entry.contentRect.height };
          if (w > 0 && h > 0) resizeExp(Math.round(w), Math.round(h));
          // Contenedor oculto (0×0) → desactivar su grid. Sin esto, una vez
          // abierto el player expandido se seguía dibujando su grid completo
          // en cada frame para siempre aunque estuviera invisible (CPU/batería).
          else { Wexp = 0; Hexp = 0; }
        }
      });
      ro.observe(canvasExp.parentElement); // observe #player-expanded
    }
    if (canvasDs) {
      const ro = new ResizeObserver(entries => {
        for (const entry of entries) {
          const { inlineSize: w, blockSize: h } = entry.contentBoxSize?.[0] ||
            { inlineSize: entry.contentRect.width, blockSize: entry.contentRect.height };
          if (w > 0 && h > 0) resizeDs(Math.round(w), Math.round(h));
          else { Wds = 0; Hds = 0; } // oculto → no dibujar (ver comentario arriba)
        }
      });
      ro.observe(canvasDs.parentElement); // observe #screen-deep-scan
    }
  }

  /* ── Draw grid on any canvas ─────────────────────────────── */

  function drawGrid(ctx, gW, gH, gCols, gRows, gX, gY, bPos) {
    ctx.clearRect(0, 0, gW, gH);
    const maxDim = Math.max(gW, gH);
    const localBPos = bPos.map((p, i) => ({
      x:  p.nx * gW,
      y:  p.ny * gH,
      r2: (blobs[i].r * maxDim) ** 2,
    }));

    ctx.fillStyle = `rgb(${_dotRGB})`;
    for (let c = 0; c < gCols; c++) {
      const x = gX[c];
      for (let r = 0; r < gRows; r++) {
        const y = gY[r];
        let minRatio = Infinity;
        for (const b of localBPos) {
          const dx = x - b.x, dy = y - b.y;
          const ratio = (dx * dx + dy * dy) / b.r2;
          if (ratio < minRatio) minRatio = ratio;
        }
        let alpha;
        if      (minRatio < 0.25) alpha = 0;
        else if (minRatio < 1.00) alpha = (minRatio - 0.25) / 0.75;
        else                      alpha = 1;
        if (alpha <= 0.01) continue;
        ctx.globalAlpha = alpha * 0.5;
        ctx.beginPath();
        ctx.arc(x, y, DOT_R, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /* ── Animation loop ──────────────────────────────────────── */

  // v3.5.641 (audit R1): el fondo animado era el mayor consumidor de CPU de
  // la app (hasta 100% de un hilo en 1920×1080) — sin throttling de frame
  // rate, sin pausa cuando la pestaña está oculta, y sin respetar
  // prefers-reduced-motion. Los tres se agregan abajo sin tocar el look del
  // dot-grid cuando SÍ está visible y animado.
  const FRAME_INTERVAL   = 1000 / 30; // cap a ~30fps — el drift es lento, no se nota
  const _reducedMotionMq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let _reducedMotion     = !!_reducedMotionMq?.matches;
  let _pageHidden        = (typeof document !== 'undefined') && document.hidden;
  let _rafId             = null;
  let _lastDrawTime      = 0;

  function _drawStaticFrame() {
    // prefers-reduced-motion: un solo frame quieto (t=0), sin loop de rAF.
    const bPos = blobs.map(b => ({ nx: b.bx, ny: b.by }));
    drawGrid(ctxMain, W, H, cols, rows, gridX, gridY, bPos);
    if (ctxExp && Wexp > 0 && Hexp > 0) drawGrid(ctxExp, Wexp, Hexp, colsExp, rowsExp, gridXexp, gridYexp, bPos);
    if (ctxDs  && Wds  > 0 && Hds  > 0) drawGrid(ctxDs,  Wds,  Hds,  colsDs,  rowsDs,  gridXds,  gridYds,  bPos);
  }

  function frame(now) {
    _rafId = requestAnimationFrame(frame);

    // Cap de frame rate: si no pasó suficiente tiempo desde el último dibujo,
    // salir sin tocar canvas/CPU — el rAF sigue pidiéndose (mantiene el reloj
    // sincronizado con el refresh del monitor) pero el trabajo real se saltea.
    if (now - _lastDrawTime < FRAME_INTERVAL) return;
    _lastDrawTime = now;

    // v3.5.744: con el tema Aura los puntos están ocultos (fondo de foto) — no dibujar
    if (document.documentElement.dataset.skin === 'aura') return;

    if (then === null) then = now;
    t += (now - then) / 1000;
    then = now;

    // Compute normalised blob positions once — shared by all canvases
    const bPos = blobs.map(b => {
      const f  = t * SPEED * Math.PI * 2 * b.sp;
      const f2 = t * SPEED * Math.PI * 2 * b.sp * 1.618;
      return {
        nx: b.bx + Math.sin(f  + b.px)  * b.ax + Math.sin(f2 + b.px2) * b.ax2,
        ny: b.by + Math.cos(f  + b.py)  * b.ay + Math.cos(f2 + b.py2) * b.ay2,
      };
    });

    drawGrid(ctxMain, W, H, cols, rows, gridX, gridY, bPos);

    if (ctxExp && Wexp > 0 && Hexp > 0) {
      drawGrid(ctxExp, Wexp, Hexp, colsExp, rowsExp, gridXexp, gridYexp, bPos);
    }

    if (ctxDs && Wds > 0 && Hds > 0) {
      drawGrid(ctxDs, Wds, Hds, colsDs, rowsDs, gridXds, gridYds, bPos);
    }
  }

  function _startLoop() {
    if (_rafId !== null) return; // ya corriendo
    then = null; // resync del reloj de animación tras una pausa
    _rafId = requestAnimationFrame(frame);
  }

  function _stopLoop() {
    if (_rafId === null) return;
    cancelAnimationFrame(_rafId);
    _rafId = null;
  }

  function _applyMotionPreference() {
    if (_reducedMotion) {
      _stopLoop();
      _drawStaticFrame();
    } else if (!_pageHidden) {
      _startLoop();
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      _pageHidden = document.hidden;
      if (_pageHidden) {
        _stopLoop(); // pestaña/app en background — no hay nada que pintar
      } else if (!_reducedMotion) {
        _startLoop();
      }
    });
  }

  _reducedMotionMq?.addEventListener?.('change', (e) => {
    _reducedMotion = e.matches;
    _applyMotionPreference();
  });

  window.addEventListener('resize', resizeMain);
  resizeMain();
  _applyMotionPreference();
})();
