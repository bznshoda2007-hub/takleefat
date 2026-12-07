/* مؤثرات الصفحة الرئيسية: جسيمات ضوئية + عمق مع حركة الماوس. Developer: Mahmoud Rapea */
(() => {
  "use strict";
  const landing = document.getElementById("home");
  const canvas = document.getElementById("fx");
  if (!landing || !canvas) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0, dpr = 1, particles = [], raf = 0, running = false;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = landing.clientWidth; h = landing.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.round(Math.min(70, Math.max(22, w / 24)));
    particles = Array.from({ length: count }, () => spawn(true));
  }
  function spawn(anywhere) {
    const warm = Math.random() < .25;
    return {
      x: Math.random() * w, y: anywhere ? Math.random() * h : h + 10,
      r: .6 + Math.random() * 2.2, v: .12 + Math.random() * .42,
      drift: (Math.random() - .5) * .25, ph: Math.random() * 6.28,
      hue: warm ? "150,120,255" : "90,190,255", a: .25 + Math.random() * .5
    };
  }
  function frame(t) {
    ctx.clearRect(0, 0, w, h);
    for (const p of particles) {
      p.y -= p.v; p.x += p.drift + Math.sin(t / 1800 + p.ph) * .15;
      if (p.y < -10) Object.assign(p, spawn(false));
      const tw = .55 + .45 * Math.sin(t / 700 + p.ph);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5);
      g.addColorStop(0, `rgba(${p.hue},${p.a * tw})`); g.addColorStop(1, `rgba(${p.hue},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 5, 0, 6.2832); ctx.fill();
    }
    raf = requestAnimationFrame(frame);
  }
  function start() { if (!running && !reduce.matches && !document.hidden) { running = true; raf = requestAnimationFrame(frame); } }
  function stop() { running = false; cancelAnimationFrame(raf); }

  // عمق خفيف مع حركة المؤشر
  let tx = 0, ty = 0, cx = 0, cy = 0, pr = 0;
  function follow() {
    cx += (tx - cx) * .08; cy += (ty - cy) * .08;
    landing.style.setProperty("--mx", cx.toFixed(3)); landing.style.setProperty("--my", cy.toFixed(3));
    pr = (Math.abs(tx - cx) > .001 || Math.abs(ty - cy) > .001) ? requestAnimationFrame(follow) : 0;
  }
  landing.addEventListener("pointermove", (e) => {
    if (reduce.matches || e.pointerType === "touch") return;
    const r = landing.getBoundingClientRect();
    tx = ((e.clientX - r.left) / r.width - .5) * 2; ty = ((e.clientY - r.top) / r.height - .5) * 2;
    if (!pr) pr = requestAnimationFrame(follow);
  }, { passive: true });
  landing.addEventListener("pointerleave", () => { tx = 0; ty = 0; if (!pr) pr = requestAnimationFrame(follow); });

  window.addEventListener("resize", resize, { passive: true });
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
  reduce.addEventListener?.("change", () => { if (reduce.matches) { stop(); ctx.clearRect(0, 0, w, h); } else start(); });
  resize(); start();
})();
