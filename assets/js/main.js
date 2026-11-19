/* =====================================================================
   Patrick Vu — portfolio interactions
   - A WebGL dot field (three.js) with a copper "signal" staircase that
     matches the LinkedIn banner. It draws itself in during the intro, turns
     into a floor as you scroll, and stands back up at the contact section.
   - GSAP + ScrollTrigger for the intro and scroll reveals, Lenis for smooth
     scrolling. Everything degrades to a static, readable page.
   ===================================================================== */

(() => {
'use strict';

const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

const root = document.documentElement;
const { gsap, ScrollTrigger, Lenis } = window;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
const introSeen = root.classList.contains('intro-seen');

const $ = (sel, ctx = document) => ctx.querySelector(sel);
const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

/* ------------------------------------------------------------ Clock */

function startClock() {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const els = $$('[data-clock]');
  const tick = () => {
    const t = `${fmt.format(new Date())} ET`;
    els.forEach((el) => { el.textContent = t; });
  };
  tick();
  setInterval(tick, 15000);
}

/* ------------------------------------------------------- Text split */

// Wraps words (or characters) in spans while keeping inline elements such
// as <em> intact, so italic copper accents survive the split.
function splitText(el, mode) {
  const pieces = [];
  const walk = (node) => {
    Array.from(node.childNodes).forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        const frag = document.createDocumentFragment();
        child.textContent.split(/(\s+)/).forEach((tok) => {
          if (!tok) return;
          if (/^\s+$/.test(tok)) {
            frag.appendChild(document.createTextNode(' '));
            return;
          }
          if (mode === 'chars') {
            const word = document.createElement('span');
            word.style.display = 'inline-block';
            word.style.whiteSpace = 'nowrap';
            Array.from(tok).forEach((ch) => {
              const c = document.createElement('span');
              c.className = 'char';
              c.textContent = ch;
              word.appendChild(c);
              pieces.push(c);
            });
            frag.appendChild(word);
          } else {
            const w = document.createElement('span');
            w.className = 'word';
            w.textContent = tok;
            frag.appendChild(w);
            pieces.push(w);
          }
        });
        child.replaceWith(frag);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        walk(child);
      }
    });
  };
  walk(el);
  return pieces;
}

/* ------------------------------------------------------- Dot field */

const fieldState = {
  intro: 0,     // 0..1, how much of the copper staircase is drawn
  tilt: 0,      // grid rotation around X (0 = facing you, negative = floor)
  lift: 0,      // grid vertical offset
  dist: 1,      // camera distance multiplier
  travel: 0,    // forward camera travel while reading
  opacity: 0,   // overall field opacity
  wave: 0.05,   // surface wave amplitude
  signal: 1,    // copper staircase strength (dimmed behind body text)
};

async function createField(canvas) {
  const THREE = await import(THREE_URL);
  THREE.ColorManagement.enabled = false;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setClearColor(0x14100d, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 200);
  const group = new THREE.Group();
  scene.add(group);

  // Grid of dots, with a three-wide staircase that steps two columns per row
  // (the same rhythm as the banner).
  const COLS = 150;
  const ROWS = 84;
  const SP = 0.42;
  const STEPS = 18;
  const R0 = 33;
  const C0 = 76;

  const count = COLS * ROWS;
  const positions = new Float32Array(count * 3);
  const signal = new Float32Array(count);
  const seed = new Float32Array(count);

  let i = 0;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      positions[i * 3] = (c - (COLS - 1) / 2) * SP;
      positions[i * 3 + 1] = ((ROWS - 1) / 2 - r) * SP;
      positions[i * 3 + 2] = 0;

      signal[i] = -1;
      const step = r - R0;
      if (step >= 0 && step < STEPS) {
        const centre = C0 + step * 2;
        const k = c - (centre - 1);
        if (k >= 0 && k <= 2) signal[i] = (step * 3 + k) / (STEPS * 3 - 1);
      }
      seed[i] = Math.random();
      i++;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSignal', new THREE.BufferAttribute(signal, 1));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));

  const uniforms = {
    uTime: { value: 0 },
    uIntro: { value: 0 },
    uSignal: { value: 1 },
    uWave: { value: 0.05 },
    uScale: { value: 1 },
    uSizeMul: { value: 1 },
    uMouse: { value: new THREE.Vector2(999, 999) },
    uMouseStr: { value: 0 },
    uOpacity: { value: 0 },
    uGrid: { value: new THREE.Color('#3b3029') },
    uDim: { value: new THREE.Color('#6e4429') },
    uCopper: { value: new THREE.Color('#f2a465') },
    uBg: { value: new THREE.Color('#14100d') },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uIntro;
      uniform float uSignal;
      uniform float uWave;
      uniform float uScale;
      uniform float uSizeMul;
      uniform vec2 uMouse;
      uniform float uMouseStr;
      attribute float aSignal;
      attribute float aSeed;
      varying float vSignal;
      varying float vLit;
      varying float vPulse;
      varying float vHover;
      varying float vFog;
      varying float vTwinkle;

      void main() {
        vec3 p = position;

        // Slow surface wave; stronger once the grid becomes a floor.
        float w = sin(p.x * 0.33 + uTime * 0.55) * cos(p.y * 0.29 - uTime * 0.4);
        w += 0.5 * sin((p.x + p.y) * 0.21 + uTime * 0.3);
        p.z += w * uWave;

        // Cursor lifts nearby dots.
        float d = distance(p.xy, uMouse);
        float hover = smoothstep(2.6, 0.0, d) * uMouseStr;
        p.z += hover * 0.9;
        vHover = hover;

        vSignal = aSignal;
        float lit = 0.0;
        float pulse = 0.0;
        if (aSignal >= 0.0) {
          lit = clamp((uIntro * 1.06 - aSignal) * 18.0, 0.0, 1.0) * uSignal;
          // A pulse that keeps travelling along the staircase.
          float head = fract(uTime * 0.11) * 1.6 - 0.3;
          pulse = exp(-pow((head - aSignal) * 9.0, 2.0)) * lit;
          p.z += pulse * 0.35;
        }
        vLit = lit;
        vPulse = pulse;
        vTwinkle = 0.85 + 0.15 * sin(uTime * (0.6 + aSeed) + aSeed * 40.0);

        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;

        float size = 0.05;
        if (aSignal >= 0.0) size = mix(0.05, 0.112, lit) * (1.0 + pulse * 0.35);
        size *= 1.0 + hover * 1.1;
        gl_PointSize = size * uSizeMul * uScale / -mv.z;

        vFog = smoothstep(62.0, 16.0, -mv.z);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uGrid;
      uniform vec3 uDim;
      uniform vec3 uCopper;
      uniform float uOpacity;
      varying float vSignal;
      varying float vLit;
      varying float vPulse;
      varying float vHover;
      varying float vFog;
      varying float vTwinkle;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r = length(c);
        float a = 1.0 - smoothstep(0.38, 0.5, r);
        if (a <= 0.0) discard;

        vec3 col = uGrid * vTwinkle;
        float alpha = 0.9;

        if (vSignal >= 0.0) {
          // Dim copper at the start of the staircase, bright at the end.
          vec3 copper = mix(uDim, uCopper, smoothstep(0.0, 0.62, vSignal));
          col = mix(col, copper, vLit);
          col += vec3(0.35, 0.2, 0.1) * vPulse;
          alpha = mix(0.9, 1.0, vLit);
        }

        col = mix(col, uCopper, vHover * 0.55);
        gl_FragColor = vec4(col, a * alpha * vFog * uOpacity);
      }
    `,
  });

  const points = new THREE.Points(geometry, material);
  group.add(points);

  // Layout: frame the staircase differently on wide and tall screens.
  const view = { camX: 0, camY: 0, dist: 18 };
  let lastWidth = 0;

  function resize(force) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // On phones the URL bar changes innerHeight while scrolling; only react
    // to real width changes there to avoid jumps.
    if (!force && !finePointer && w === lastWidth) return;
    lastWidth = w;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();

    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const aspect = w / h;
    // Wide screens: staircase on the right, text on the left.
    // Tall screens: zoom in and centre the staircase above the name.
    const minWidth = aspect < 1 ? 8.2 : 13;
    view.dist = Math.max(18, minWidth / (2 * tanHalf * aspect));
    view.camX = aspect < 1 ? 3.4 : aspect < 1.4 ? 2.2 : 0;
    view.camY = aspect < 1 ? -1.2 : 0;
    uniforms.uScale.value = (h * dpr) / (2 * tanHalf);
    // Keep dots a similar on-screen size when the camera moves back.
    uniforms.uSizeMul.value = (view.dist / 18) * Math.min(1, Math.max(0.8, h / 900));
  }

  resize(true);
  window.addEventListener('resize', () => resize(false));

  // Pointer → position on the (possibly tilted) grid plane.
  const pointer = new THREE.Vector2(0, 0);
  const mouseTarget = new THREE.Vector2(999, 999);
  const raycaster = new THREE.Raycaster();
  const plane = new THREE.Plane();
  const normal = new THREE.Vector3();
  const hit = new THREE.Vector3();
  let pointerActive = false;
  let lastMove = 0;

  if (finePointer && !reduceMotion) {
    window.addEventListener('pointermove', (e) => {
      pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
      pointerActive = true;
      lastMove = performance.now();
    }, { passive: true });
    document.addEventListener('pointerleave', () => { pointerActive = false; });
  }

  const parallax = new THREE.Vector2();

  function render(time) {
    const t = time / 1000;
    uniforms.uTime.value = reduceMotion ? 12 : t;
    uniforms.uIntro.value = fieldState.intro;
    uniforms.uSignal.value = fieldState.signal;
    uniforms.uWave.value = fieldState.wave;
    uniforms.uOpacity.value = fieldState.opacity;

    parallax.lerp(pointerActive ? pointer : new THREE.Vector2(), 0.04);

    const dist = view.dist * fieldState.dist - fieldState.travel;
    camera.position.set(view.camX + parallax.x * 0.45, view.camY + parallax.y * 0.3, dist);
    camera.lookAt(view.camX, view.camY, 0);

    group.rotation.x = fieldState.tilt;
    group.position.y = fieldState.lift;
    group.updateMatrixWorld();

    if (pointerActive) {
      normal.set(0, 0, 1).applyQuaternion(group.quaternion);
      plane.setFromNormalAndCoplanarPoint(normal, group.position);
      raycaster.setFromCamera(pointer, camera);
      if (raycaster.ray.intersectPlane(plane, hit)) {
        group.worldToLocal(hit);
        mouseTarget.set(hit.x, hit.y);
      }
    }
    const idle = performance.now() - lastMove > 1800;
    const strTarget = pointerActive && !idle ? 1 : 0;
    uniforms.uMouseStr.value += (strTarget - uniforms.uMouseStr.value) * 0.06;
    uniforms.uMouse.value.lerp(mouseTarget, 0.12);

    renderer.render(scene, camera);
  }

  return { render, resize };
}

/* ------------------------------------------------------------ Intro */

const showLoader = !introSeen && !reduceMotion;

// Counts up while fonts and scripts settle. Resolves when it reaches 100.
function startLoader() {
  const loader = $('.loader');
  if (!showLoader) {
    if (loader) loader.style.display = 'none';
    return Promise.resolve();
  }
  const count = $('.loader-count');
  const dots = $$('.loader-dots i');
  const counter = { v: 0 };
  return new Promise((resolve) => {
    gsap.to(counter, {
      v: 100,
      duration: 1.8,
      ease: 'power2.inOut',
      onUpdate() {
        const v = Math.round(counter.v);
        count.textContent = String(v).padStart(3, '0');
        const lit = Math.floor((v / 100) * dots.length);
        dots.forEach((d, n) => d.classList.toggle('on', n < lit));
      },
      onComplete: resolve,
    });
  });
}

function runIntro(heroChars) {
  const loader = $('.loader');
  const intro = $$('[data-intro]');
  const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });

  if (showLoader) {
    tl.to(loader, { clipPath: 'inset(0% 0% 100% 0%)', duration: 1.1, ease: 'expo.inOut' }, 0.15);
    tl.set(loader, { display: 'none' });
    tl.addLabel('reveal', 0.7);
  } else {
    tl.addLabel('reveal', 0.1);
  }

  if (reduceMotion) {
    gsap.set(heroChars, { yPercent: 0 });
    gsap.set(intro, { opacity: 1, y: 0 });
    fieldState.intro = 1;
    fieldState.opacity = 1;
    return tl;
  }

  tl.fromTo(heroChars, { yPercent: 115 }, { yPercent: 0, duration: 1.5, stagger: 0.05 }, 'reveal');
  tl.fromTo(intro, { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 1.2, stagger: 0.09 }, 'reveal+=0.45');
  tl.fromTo(fieldState, { opacity: 0 }, { opacity: 1, duration: 1.6, ease: 'power2.out' }, 'reveal-=0.2');
  tl.fromTo(fieldState, { dist: 1.45 }, { dist: 1, duration: 3, ease: 'expo.out' }, 'reveal-=0.2');
  tl.fromTo(fieldState, { intro: 0 }, { intro: 1, duration: 2.8, ease: 'power2.inOut' }, 'reveal+=0.15');

  tl.call(() => sessionStorage.setItem('pv-intro-seen', '1'));
  return tl;
}

/* ------------------------------------------------------ Scroll work */

function setupScroll(lenis) {
  // Section headings: words rise out of their line masks.
  $$('.section-title, .contact-title').forEach((title) => {
    const words = $$('.line-inner', title).flatMap((li) => {
      const w = splitText(li, 'words');
      li.style.opacity = 1;
      return w;
    });
    gsap.set(words, { yPercent: 115 });
    ScrollTrigger.create({
      trigger: title,
      start: 'top 85%',
      once: true,
      onEnter: () => gsap.to(words, { yPercent: 0, duration: 1.4, ease: 'expo.out', stagger: 0.07 }),
    });
  });

  // Generic fade-up reveals, batched so siblings stagger.
  gsap.set('[data-reveal]', { y: 28 });
  ScrollTrigger.batch('[data-reveal]', {
    start: 'top 90%',
    once: true,
    onEnter: (batch) => gsap.to(batch, {
      opacity: 1, y: 0, duration: 1.2, ease: 'expo.out', stagger: 0.08, overwrite: true,
    }),
  });

  // Prologue: words light up as you read.
  const prologue = $('[data-scrub-words]');
  if (prologue) {
    const words = splitText(prologue, 'words');
    gsap.fromTo(words, { opacity: 0.13 }, {
      opacity: 1,
      ease: 'none',
      stagger: 0.1,
      scrollTrigger: {
        trigger: prologue,
        start: 'top 78%',
        end: 'bottom 45%',
        scrub: 0.6,
      },
    });
  }

  // Current chapter highlight.
  $$('.chapter').forEach((ch) => {
    ScrollTrigger.create({ trigger: ch, start: 'top 60%', end: 'bottom 40%', toggleClass: 'is-current' });
  });

  // Screenshot fan spreads open as it scrolls into view.
  const fan = $('.fan');
  if (fan) {
    const cards = $$('.fan-card', fan);
    const mm = gsap.matchMedia();
    mm.add({ wide: '(min-width: 761px)', narrow: '(max-width: 760px)' }, (ctx) => {
      const spread = ctx.conditions.wide ? 52 : 40;
      const xs = [-1.5, -0.5, 0.5, 1.5].map((n) => n * spread);
      const rots = [-11, -3.5, 3.5, 11];
      const ys = [-42, -51, -51, -42];
      gsap.fromTo(cards, {
        xPercent: -50, yPercent: -46, rotation: 0, opacity: 0.0, scale: 0.92,
      }, {
        xPercent: (n) => -50 + xs[n],
        yPercent: (n) => ys[n],
        rotation: (n) => rots[n],
        opacity: 1,
        scale: 1,
        ease: 'power2.out',
        stagger: 0.04,
        scrollTrigger: { trigger: fan, start: 'top 92%', end: 'center 52%', scrub: 0.8 },
      });
    });
    // Cards are positioned via xPercent; clear the CSS offset.
    gsap.set(cards, { marginLeft: 0, left: '50%', top: '50%', y: 0 });
  }

  // Skills marquee: constant drift that speeds up with scroll velocity.
  const rows = $$('[data-marquee]');
  const tweens = rows.map((row) => {
    const track = $('.marquee-track', row);
    track.innerHTML += track.innerHTML; // seamless loop
    const dir = Number(row.dataset.marquee);
    return dir > 0
      ? gsap.fromTo(track, { xPercent: 0 }, { xPercent: -50, duration: 46, ease: 'none', repeat: -1 })
      : gsap.fromTo(track, { xPercent: -50 }, { xPercent: 0, duration: 52, ease: 'none', repeat: -1 });
  });
  if (lenis) {
    let boost = 1;
    lenis.on('scroll', ({ velocity }) => {
      boost = 1 + Math.min(Math.abs(velocity) * 0.12, 5);
    });
    gsap.ticker.add(() => {
      tweens.forEach((tw) => {
        const cur = tw.timeScale();
        tw.timeScale(cur + (boost - cur) * 0.08);
      });
      boost += (1 - boost) * 0.05;
    });
  }

  // Field choreography: face-on in the hero, a receding floor while you
  // read, and back up again for the contact section.
  const FLOOR = { tilt: -1.18, lift: -3.4, wave: 0.42, signal: 0.22 };
  // On narrow screens the contact text sits where the staircase is.
  const contactSignal = window.innerWidth > 760 ? 1 : 0.3;
  gsap.fromTo(fieldState, { tilt: 0, lift: 0, wave: 0.05, signal: 1 }, {
    ...FLOOR,
    ease: 'power1.inOut',
    immediateRender: false,
    scrollTrigger: { trigger: '.hero', start: 'top top', endTrigger: '.prologue', end: 'bottom 80%', scrub: 1 },
  });

  gsap.fromTo(fieldState, { travel: 0, opacity: 1 }, {
    travel: 7,
    opacity: 0.55,
    ease: 'none',
    immediateRender: false,
    scrollTrigger: { trigger: '.work', start: 'top 60%', endTrigger: '.skills', end: 'bottom bottom', scrub: 1 },
  });

  gsap.fromTo(fieldState, { ...FLOOR, travel: 7, opacity: 0.55 }, {
    tilt: 0, lift: 0, wave: 0.05, travel: 0, opacity: 1, signal: contactSignal,
    ease: 'power2.inOut',
    immediateRender: false,
    scrollTrigger: { trigger: '.contact', start: 'top bottom', end: 'top 15%', scrub: 1 },
  });

  ScrollTrigger.create({
    trigger: '.contact',
    start: 'top 40%',
    onEnter: () => gsap.fromTo(fieldState, { intro: 0 }, { intro: 1, duration: 2.4, ease: 'power2.inOut', overwrite: 'auto' }),
    onLeaveBack: () => gsap.to(fieldState, { intro: 1, duration: 0.3, overwrite: 'auto' }),
  });

  // Active nav link.
  $$('[data-nav-link]').forEach((link) => {
    const target = $(link.getAttribute('href'));
    if (!target) return;
    ScrollTrigger.create({
      trigger: target,
      start: 'top 50%',
      end: 'bottom 50%',
      onToggle: (self) => link.classList.toggle('is-active', self.isActive),
    });
  });
}

/* -------------------------------------------------------------- Nav */

// Background once you leave the top; hides on scroll down, returns on
// scroll up. Uses native scroll events, which Lenis also fires.
function setupNav() {
  const nav = $('[data-nav]');
  let lastY = window.scrollY;
  const onScroll = () => {
    const y = window.scrollY;
    nav.classList.toggle('is-scrolled', y > 40);
    if (!reduceMotion) {
      if (y > lastY + 2 && y > 160) nav.classList.add('is-hidden');
      if (y < lastY - 2) nav.classList.remove('is-hidden');
    }
    lastY = y;
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}

/* --------------------------------------------------------- Magnetic */

function setupMagnetic() {
  if (!finePointer || reduceMotion) return;
  $$('[data-magnetic]').forEach((el) => {
    const xTo = gsap.quickTo(el, 'x', { duration: 0.6, ease: 'power3.out' });
    const yTo = gsap.quickTo(el, 'y', { duration: 0.6, ease: 'power3.out' });
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      xTo((e.clientX - (r.left + r.width / 2)) * 0.28);
      yTo((e.clientY - (r.top + r.height / 2)) * 0.38);
    });
    el.addEventListener('pointerleave', () => { xTo(0); yTo(0); });
  });
}

/* ------------------------------------------------------------- Init */

async function init() {
  startClock();
  setupNav();

  if (!gsap || !ScrollTrigger || reduceMotion || root.classList.contains('fallback')) {
    // Static page (libraries missing, too slow, or reduced motion requested):
    // all content is visible; the dot field is shown face-on without motion.
    window.__pvReady = true;
    root.classList.add('fallback');
    fieldState.intro = 1;
    fieldState.opacity = 1;
    const canvas = $('.field');
    canvas.style.transition = 'opacity 0.6s ease';
    const dimField = () => {
      canvas.style.opacity = window.scrollY > window.innerHeight * 0.6 ? '0.35' : '1';
    };
    window.addEventListener('scroll', dimField, { passive: true });
    dimField();
    createField(canvas)
      .then((field) => {
        const loop = (t) => { field.render(t); requestAnimationFrame(loop); };
        requestAnimationFrame(loop);
      })
      .catch(() => { canvas.style.display = 'none'; });
    return;
  }
  window.__pvReady = true;
  gsap.registerPlugin(ScrollTrigger);

  // Smooth scrolling (skipped for reduced motion).
  let lenis = null;
  if (Lenis && !reduceMotion) {
    lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 0.95 });
    lenis.on('scroll', ScrollTrigger.update);
    gsap.ticker.add((time) => lenis.raf(time * 1000));
    gsap.ticker.lagSmoothing(0);
    lenis.stop();
  }

  // In-page links.
  $$('a[href^="#"]:not(.skip-link)').forEach((a) => {
    a.addEventListener('click', (e) => {
      const id = a.getAttribute('href');
      const target = id === '#top' ? 0 : $(id);
      if (target === null) return;
      e.preventDefault();
      if (lenis) lenis.scrollTo(target, { duration: 1.6 });
      else if (target === 0) window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      else target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' });
    });
  });

  // Loader counts while fonts load, so text splits are measured correctly.
  const loaderDone = startLoader();
  await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2500))]);

  const heroChars = $$('.hero-name .line-inner').flatMap((li) => {
    const c = splitText(li, 'chars');
    li.style.opacity = 1;
    return c;
  });
  gsap.set(heroChars, { yPercent: 115 });

  // Start the field in parallel; the page never waits on WebGL.
  const canvas = $('.field');
  createField(canvas)
    .then((field) => {
      gsap.ticker.add((time) => field.render(time * 1000));
    })
    .catch(() => { canvas.style.display = 'none'; });

  setupScroll(lenis);
  setupMagnetic();

  await loaderDone;
  const intro = runIntro(heroChars);
  intro.call(() => lenis && lenis.start(), null, '>-1.4');

  // Recalculate trigger positions once images and fonts settle.
  window.addEventListener('load', () => ScrollTrigger.refresh());
}

init();
})();
