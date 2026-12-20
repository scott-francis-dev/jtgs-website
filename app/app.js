/* Just the Good Stuff, web edition.
 *
 * A browser port of the iOS app's study player. It reads the same
 * jtgs.study.json the app bundles and plays it the same way:
 *
 *  - Each section's narration is read from the recording on R2 where there is
 *    one, and by the browser's own voice where there isn't.
 *  - The section's infographics come up above it in turn, each holding the
 *    screen for an even share of the section's words (ScriptStore.swift).
 *  - Swipe up / down moves between sections; Listen or Read; a section list.
 */
(() => {
  'use strict';

  // The R2 bucket the recordings are served from, on its own domain. `?audioBase=` points it elsewhere for
  // testing, as JTGS_AUDIO_BASE does for the app (an address that doesn't
  // answer shows the device-voice fallback).
  const AUDIO_BASE = new URLSearchParams(location.search).get('audioBase')
    || 'https://jtgsaudio.451.info/';
  const STUDY_URL = '../data/study.json';
  const IMG_BASE = '../infographics/';
  const SPLASH_MS = 6000;
  const SWIPE_PX = 80;
  const SPEECH_WPS = 2.6; // words a second, for a browser with no voices at all

  // ------------------------------------------------------------ Icons
  const svg = (d, size = 22, extra = '') =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" ${extra}>${d}</svg>`;
  const I = {
    list: svg('<g fill="#fff"><circle cx="4.5" cy="6.5" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="4.5" cy="17.5" r="1.5"/></g><g stroke="#fff" stroke-width="2.2" stroke-linecap="round"><path d="M9 6.5h11M9 12h11M9 17.5h11"/></g>', 18),
    chevDown: (c = '#fff', s = 12) => svg(`<path d="m5 9 7 7 7-7" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`, s),
    chevUp: (c = '#fff', s = 18) => svg(`<path d="m5 15 7-7 7 7" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`, s),
    back: svg('<path d="M11.5 6v12L3 12zM21 6v12l-8.5-6z" fill="#fff"/>', 28),
    fwd: svg('<path d="M12.5 6v12l8.5-6zM3 6v12l8.5-6z" fill="#fff"/>', 28),
    play: svg('<circle cx="12" cy="12" r="12" fill="#fff"/><path d="M9.6 7.4v9.2l7.4-4.6z" fill="#A47A22"/>', 64),
    pause: svg('<circle cx="12" cy="12" r="12" fill="#fff"/><rect x="8.2" y="7.4" width="2.7" height="9.2" rx=".8" fill="#A47A22"/><rect x="13.1" y="7.4" width="2.7" height="9.2" rx=".8" fill="#A47A22"/>', 64),
    speaker: svg('<path d="M3 9.5h3.5L11 5.5v13l-4.5-4H3z" fill="currentColor"/><path d="M14.5 9a4 4 0 0 1 0 6M17 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>', 15),
    text: svg('<path d="M4 6h16M4 10.5h11M4 15h16M4 19.5h9" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>', 15),
    photo: svg('<rect x="2.5" y="4.5" width="19" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8" cy="9.5" r="1.8" fill="currentColor"/><path d="m3.5 18 5.5-5.5 3.5 3.5 3-3 5 5z" fill="currentColor"/>', 22),
    close: svg('<path d="M6 6l12 12M18 6 6 18" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>', 16),
    wifiOff: svg('<path d="M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M3 3l18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="19" r="1.3" fill="currentColor"/>', 14),
  };

  // -------------------------------------------------------- The study
  const words = (t) => (t.trim() ? t.trim().split(/\s+/).length : 0);

  /** Mirrors ScriptSection.init: the word clock, its paragraphs, its visuals. */
  function buildSection(raw, index, parts) {
    const steps = [];
    let spoken = 0;
    for (const b of raw.beats) {
      if (b.kind !== 'narration') continue;
      const n = words(b.text);
      steps.push({ text: b.text, wordOffset: spoken, wordCount: n });
      spoken += n;
    }
    const visualBeats = raw.beats.filter((b) => b.kind === 'image');
    const clock = spoken > 0 ? spoken : visualBeats.length;
    const visuals = visualBeats.map((b, i) => ({
      name: b.name,
      from: (clock * i) / visualBeats.length,
      to: (clock * (i + 1)) / visualBeats.length,
    }));
    return {
      index,
      id: raw.id,
      number: raw.number || null,
      title: raw.title,
      part: raw.part ? parts.find((p) => p.number === raw.part) : null,
      beats: raw.beats,
      steps,
      visuals,
      wordCount: spoken,
      audioName: raw.number ? `Section ${raw.number}` : raw.title,
    };
  }

  const visualAt = (sec, pos) => {
    let found = null;
    for (const v of sec.visuals) if (v.from <= pos) found = v;
    return found || sec.visuals[0] || null;
  };
  const stepAt = (sec, pos) => {
    let i = 0;
    sec.steps.forEach((s, k) => { if (s.wordOffset <= pos) i = k; });
    return i;
  };

  // -------------------------------------------------------- Playback
  /**
   * Plays one section: a recording when there is one, the browser's voice
   * when there isn't. Reports how far through the section's words it is.
   */
  class Playback {
    constructor(onChange) {
      this.onChange = onChange;
      this.onFinished = null;
      this.section = null;
      this.audio = null;
      this.mode = null;          // 'recording' | 'speech'
      this.fallback = null;      // null | 'notRecorded' | 'unreachable'
      this.isPlaying = false;
      this.isLoading = false;
      this.wordPosition = 0;
      this.raf = 0;
      this.voice = null;
      this.pickVoice();
      if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => this.pickVoice();
    }

    pickVoice() {
      if (!('speechSynthesis' in window)) return;
      const vs = speechSynthesis.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
      const prefer = [/natural/i, /premium|enhanced/i, /Samantha/, /Google US English/, /Daniel/, /en-US/];
      for (const re of prefer) {
        const v = vs.find((x) => re.test(x.name) || re.test(x.lang));
        if (v) { this.voice = v; return; }
      }
      this.voice = vs[0] || null;
    }

    audioURL(sec) { return AUDIO_BASE + encodeURIComponent(sec.audioName) + '.m4a'; }

    emit() { this.onChange && this.onChange(this); }

    /** One element for every section: iOS only lets an element play once a tap
     *  has started it, so the element the first tap unlocked is kept. */
    element() {
      if (this.audio) return this.audio;
      const a = (this.audio = new Audio());
      a.preload = 'auto';
      const live = () => this.mode === 'recording' && a.getAttribute('src');
      a.onloadedmetadata = () => {
        if (!live()) return;
        this.isLoading = false;
        if (this.pendingFraction != null) { a.currentTime = this.pendingFraction * a.duration; this.pendingFraction = null; }
        this.emit();
      };
      a.oncanplay = () => { if (live()) { this.isLoading = false; this.emit(); } };
      a.onwaiting = () => { if (live()) { this.isLoading = true; this.emit(); } };
      a.onplaying = () => { if (live()) { this.isLoading = false; this.isPlaying = true; this.loop(); this.emit(); } };
      a.onpause = () => { if (live()) { this.isPlaying = false; this.emit(); } };
      a.onended = () => {
        if (!live()) return;
        this.isPlaying = false; this.wordPosition = this.section.wordCount; this.emit(); this.finish();
      };
      a.onerror = () => {
        if (!live()) return;
        a.removeAttribute('src');
        this.toSpeech(navigator.onLine === false ? 'unreachable' : 'notRecorded');
      };
      return a;
    }

    begin(sec, { autoplay }) {
      this.stop();
      this.section = sec;
      this.wordPosition = 0;
      this.pendingFraction = null;
      this.fallback = null;
      this.mode = 'recording';
      this.isLoading = true;
      this.wantPlay = autoplay;
      const a = this.element();
      a.src = this.audioURL(sec);
      if (autoplay) this.play();
      this.emit();
    }

    toSpeech(reason) {
      this.mode = 'speech';
      this.fallback = reason;
      this.isLoading = false;
      const was = this.wantPlay;
      this.isPlaying = false;
      if (was) this.play(); else this.emit();
    }

    retryRecording() {
      const sec = this.section;
      const pos = this.wordPosition;
      const playing = this.isPlaying || this.wantPlay;
      this.begin(sec, { autoplay: playing });
      if (sec.wordCount) this.seekFraction(pos / sec.wordCount);
    }

    /** Warm the cache for the next section: its recording and its pictures. */
    prefetch(sec) {
      if (!sec) return;
      if (!this.warm) { this.warm = new Audio(); this.warm.preload = 'auto'; this.warm.muted = true; }
      this.warm.src = this.audioURL(sec);
      for (const v of sec.visuals) { const im = new Image(); im.src = IMG_BASE + v.name + '.jpg'; }
    }

    play() {
      this.wantPlay = true;
      if (this.mode === 'recording' && this.audio && this.audio.getAttribute('src')) {
        if (this.audio.ended || this.wordPosition >= this.section.wordCount) this.audio.currentTime = 0;
        const p = this.audio.play();
        if (p && p.catch) p.catch((e) => {
          if (e && e.name === 'NotAllowedError') { this.wantPlay = false; this.isPlaying = false; this.emit(); }
        });
      } else if (this.mode === 'speech') {
        this.isPlaying = true;
        this.speakFrom(this.wordPosition >= this.section.wordCount ? 0 : this.wordPosition);
        this.emit();
      }
    }

    pause() {
      this.wantPlay = false;
      if (this.mode === 'recording' && this.audio) this.audio.pause();
      else if (this.mode === 'speech') { this.stopSpeech(); this.isPlaying = false; this.emit(); }
    }

    toggle() { (this.isPlaying || (this.isLoading && this.wantPlay)) ? this.pause() : this.play(); }

    stop() {
      cancelAnimationFrame(this.raf);
      const was = this.mode;
      this.mode = null;
      if (this.audio && was === 'recording') this.audio.pause();
      this.stopSpeech();
      this.isPlaying = false;
      this.wantPlay = false;
    }

    finish() { this.onFinished && this.onFinished(); }

    loop() {
      cancelAnimationFrame(this.raf);
      const tick = () => {
        const a = this.audio;
        if (!a || this.mode !== 'recording') return;
        if (a.duration > 0 && isFinite(a.duration)) {
          this.wordPosition = (a.currentTime / a.duration) * this.section.wordCount;
          this.emit();
        }
        if (!a.paused) this.raf = requestAnimationFrame(tick);
      };
      this.raf = requestAnimationFrame(tick);
    }

    seekWord(pos) {
      const sec = this.section;
      pos = Math.max(0, Math.min(pos, sec.wordCount));
      this.wordPosition = pos;
      if (this.mode === 'recording' && this.audio) {
        const f = sec.wordCount ? pos / sec.wordCount : 0;
        if (this.audio.duration > 0 && isFinite(this.audio.duration)) this.audio.currentTime = f * this.audio.duration;
        else this.pendingFraction = f;
      } else if (this.mode === 'speech' && this.isPlaying) {
        this.speakFrom(pos);
      }
      this.emit();
    }

    seekFraction(f) { this.seekWord(f * this.section.wordCount); }

    /** Forward one paragraph; off the end of the last finishes the section. */
    next() {
      const sec = this.section;
      const i = stepAt(sec, this.wordPosition + 0.01);
      if (i + 1 >= sec.steps.length) { this.stop(); this.finish(); return; }
      this.seekWord(sec.steps[i + 1].wordOffset);
    }

    /** Back one paragraph. False at the first, so the caller goes back a section. */
    previous() {
      const sec = this.section;
      const i = stepAt(sec, this.wordPosition);
      const into = this.wordPosition - (sec.steps[i] ? sec.steps[i].wordOffset : 0);
      if (into > 3 && sec.steps[i]) { this.seekWord(sec.steps[i].wordOffset); return true; }
      if (i === 0) return false;
      this.seekWord(sec.steps[i - 1].wordOffset);
      return true;
    }

    // ---- The browser's voice
    stopSpeech() {
      this.speechGen = (this.speechGen || 0) + 1;
      clearTimeout(this.speechTimer);
      if ('speechSynthesis' in window) speechSynthesis.cancel();
    }

    speakFrom(pos) {
      this.stopSpeech();
      const gen = this.speechGen;
      const sec = this.section;
      if (!sec.steps.length) { this.isPlaying = false; this.finish(); return; }
      const i = stepAt(sec, pos);
      const step = sec.steps[i];
      const skip = Math.max(0, Math.floor(pos - step.wordOffset));
      const ws = step.text.trim().split(/\s+/).slice(skip);
      // Short utterances, a sentence or so: Chrome drops long ones mid-way.
      const chunks = [];
      let cur = [];
      ws.forEach((w) => { cur.push(w); if (/[.!?…][”"’)]*$/.test(w) || cur.length >= 28) { chunks.push(cur); cur = []; } });
      if (cur.length) chunks.push(cur);

      const base = step.wordOffset + skip;
      let done = 0;
      const live = () => gen === this.speechGen && this.isPlaying && this.section === sec;
      const nextStep = () => {
        if (!live()) return;
        if (i + 1 < sec.steps.length) this.speakFrom(sec.steps[i + 1].wordOffset);
        else { this.isPlaying = false; this.wordPosition = sec.wordCount; this.emit(); this.finish(); }
      };

      if (!('speechSynthesis' in window)) {
        // No voice at all: keep time at a speaking pace so the visuals still turn.
        const t0 = performance.now();
        const n = ws.length;
        const run = () => {
          if (!live()) return;
          const k = Math.min(n, ((performance.now() - t0) / 1000) * SPEECH_WPS);
          this.wordPosition = base + k;
          this.emit();
          if (k >= n) nextStep(); else this.speechTimer = setTimeout(run, 120);
        };
        run();
        return;
      }

      const speakChunk = (c) => {
        if (!live()) return;
        if (c >= chunks.length) { nextStep(); return; }
        const text = chunks[c].join(' ');
        const startWord = base + done;
        const u = new SpeechSynthesisUtterance(text);
        if (this.voice) u.voice = this.voice;
        u.rate = 1.0;
        u.onstart = () => { if (live()) { this.wordPosition = startWord; this.emit(); } };
        u.onboundary = (e) => {
          if (!live() || e.name !== 'word') return;
          this.wordPosition = startWord + words(text.slice(0, e.charIndex));
          this.emit();
        };
        u.onend = () => { done += chunks[c].length; speakChunk(c + 1); };
        u.onerror = (e) => {
          if (!live()) return;
          if (e.error === 'not-allowed') { this.isPlaying = false; this.wantPlay = false; this.emit(); return; }
          if (e.error !== 'interrupted' && e.error !== 'canceled') { done += chunks[c].length; speakChunk(c + 1); }
        };
        speechSynthesis.speak(u);
      };
      this.wordPosition = base;
      // Chrome can swallow a speak() issued straight after cancel().
      this.speechTimer = setTimeout(() => speakChunk(0), 60);
    }
  }

  // ------------------------------------------------------------- App
  const app = document.getElementById('app');
  const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  };
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const store = {
    get reading() { return localStorage.getItem('jtgs.readingMode') === '1'; },
    set reading(v) { localStorage.setItem('jtgs.readingMode', v ? '1' : '0'); },
    get last() { return parseInt(localStorage.getItem('jtgs.lastSection') || '0', 10) || 0; },
    set last(v) { localStorage.setItem('jtgs.lastSection', String(v)); },
  };

  let study, sections = [];
  let index = 0;
  let page = null;        // current page element and its parts
  let ui = {};
  let busy = false;
  let overlayPaused = false;
  const playback = new Playback(() => render());

  playback.onFinished = () => {
    if (index + 1 < sections.length) go(index + 1, 'fwd', { autoplay: true });
    else render();
  };

  function sectionFromHash() {
    const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
    if (!h) return null;
    const i = sections.findIndex((s) => s.number === h || s.id === h);
    return i >= 0 ? i : null;
  }

  // --------------------------------------------------------- Splash
  function showSplash(onDone) {
    const s = el('div', 'splash', `
      <div class="splash__bg"></div>
      <div class="splash__text">
        <h1>Just the Good Stuff</h1>
        <p>Bible truths for skeptics</p>
      </div>
      <div class="splash__hint">${I.chevUp('#fff', 18)}<span>Tap or swipe up to begin</span></div>`);
    app.appendChild(s);
    let finished = false;
    const finish = (gesture) => {
      if (finished) return;
      finished = true;
      s.classList.add('out');
      setTimeout(() => s.remove(), 700);
      onDone(gesture);
    };
    s.addEventListener('click', () => finish(true));
    let y0 = null;
    s.addEventListener('pointerdown', (e) => { y0 = e.clientY; });
    s.addEventListener('pointerup', (e) => { if (y0 != null && y0 - e.clientY > 60) finish(true); y0 = null; });
    const key = (e) => { if ([' ', 'Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); finish(true); window.removeEventListener('keydown', key, true); } };
    window.addEventListener('keydown', key, true);
    setTimeout(() => { window.removeEventListener('keydown', key, true); finish(false); }, SPLASH_MS);
  }

  // ----------------------------------------------------- Section page
  function buildPage(sec) {
    const reading = store.reading;
    const p = el('div', 'page');
    const titleHTML = `
      <button class="titlebtn" type="button" aria-label="${esc((sec.number ? sec.number + '  ' : '') + sec.title)}. Show all sections">
        ${sec.part ? `<span class="part">Part ${sec.part.number} · ${esc(sec.part.title)}</span>` : ''}
        <span class="title">
          ${sec.number ? `<span class="num">${sec.number}</span>` : ''}
          <span class="name">${esc(sec.title)}</span>
          ${I.chevDown()}
        </span>
      </button>
      ${sec.number ? '' : `<span class="count">Section ${sec.index + 1} of ${sections.length}</span>`}`;
    const top = el('div', 'topbar', titleHTML);
    p.appendChild(top);

    const parts = { page: p, top, sec };

    if (!reading) {
      const prog = el('div', 'progress');
      prog.setAttribute('role', 'slider');
      prog.setAttribute('aria-label', 'Progress through section');
      prog.tabIndex = 0;
      if (sec.steps.length <= 24) {
        const t = el('div', 'ticks');
        parts.ticks = sec.steps.map(() => t.appendChild(el('span', 'tick')));
        prog.appendChild(t);
      } else {
        prog.appendChild(el('div', 'bar-bg'));
        parts.fill = prog.appendChild(el('div', 'bar-fill'));
      }
      parts.thumb = prog.appendChild(el('div', 'thumb'));
      top.appendChild(prog);
      parts.progress = prog;
      wireScrub(prog, parts);

      parts.stage = p.appendChild(el('div', 'stage'));

      const controls = el('div', 'controls', `
        <button class="skip" type="button" aria-label="Back">${I.back}</button>
        <button class="playbtn" type="button" aria-label="Play">${I.play}<span class="spinner"></span></button>
        <button class="skip" type="button" aria-label="Forward">${I.fwd}</button>`);
      const [bBack, bPlay, bFwd] = controls.querySelectorAll('button');
      bBack.onclick = stepBack;
      bPlay.onclick = () => playback.toggle();
      bFwd.onclick = () => playback.next();
      parts.playBtn = bPlay;
      p.appendChild(controls);
      parts.caption = p.appendChild(el('div', 'caption'));
    } else {
      const rv = el('div', 'reading-view');
      const col = el('div', 'reading-col');
      for (const b of sec.beats) {
        if (b.kind === 'narration') col.appendChild(el('p', null, esc(b.text)));
        else if (b.kind === 'image') col.appendChild(infographic(b.name, true));
      }
      const pager = el('div', 'pager');
      if (sec.index > 0) {
        const prev = el('button', 'pill', `${I.chevUp('#fff', 14)} Previous`);
        prev.onclick = () => go(sec.index - 1, 'back');
        pager.appendChild(prev);
      } else pager.appendChild(el('span'));
      if (sec.index + 1 < sections.length) {
        const nx = el('button', 'pill', `Next ${I.chevDown('#fff', 14)}`);
        nx.onclick = () => go(sec.index + 1, 'fwd');
        pager.appendChild(nx);
      }
      col.appendChild(pager);
      rv.appendChild(col);
      p.appendChild(rv);
    }

    const mode = el('div', 'mode', `
      <button type="button" aria-pressed="${!reading}">${I.speaker} Listen</button>
      <button type="button" aria-pressed="${reading}">${I.text} Read</button>`);
    const [mListen, mRead] = mode.querySelectorAll('button');
    mListen.onclick = () => setReading(false);
    mRead.onclick = () => setReading(true);
    p.appendChild(mode);

    const corner = el('div', 'corner', `<button class="circle" type="button" aria-label="Sections">${I.list}</button>`);
    corner.firstElementChild.onclick = openSheet;
    p.appendChild(corner);
    top.querySelector('.titlebtn').onclick = openSheet;

    parts.visualName = undefined;
    parts.stepIndex = -1;
    return parts;
  }

  function infographic(name, inline) {
    const img = new Image();
    img.alt = `Infographic ${name}`;
    img.decoding = 'async';
    if (inline) { img.loading = 'lazy'; img.width = 1080; img.height = 1350; }
    img.src = IMG_BASE + name + '.jpg';
    img.onclick = () => openZoom(name);
    img.onerror = () => img.replaceWith(el('div', 'missing', `Infographic ${esc(name)}<br>is on its way`));
    return img;
  }

  /** Bring the page's moving parts up to date with the voice. */
  function render() {
    if (!page || store.reading) return;
    const sec = page.sec;
    if (playback.section !== sec) return;
    const pos = page.scrub != null ? page.scrub * sec.wordCount : playback.wordPosition;
    const frac = sec.wordCount ? Math.min(1, Math.max(0, pos / sec.wordCount)) : 0;

    if (page.ticks) page.ticks.forEach((t, k) => t.classList.toggle('on', sec.steps[k].wordOffset <= pos));
    if (page.fill) page.fill.style.width = frac * 100 + '%';
    page.thumb.style.left = frac * 100 + '%';
    page.progress.setAttribute('aria-valuenow', Math.round(frac * 100));

    const v = visualAt(sec, pos);
    if (v) {
      if (page.visualName !== v.name) {
        page.visualName = v.name;
        swapVisual(infographic(v.name, false));
      }
    } else {
      const i = stepAt(sec, pos);
      if (page.stepIndex !== i && sec.steps[i]) {
        page.stepIndex = i;
        const n = el('div', 'narration');
        n.appendChild(el('p', null, esc(sec.steps[i].text)));
        page.stage.replaceChildren(n);
      }
    }

    const pb = page.playBtn;
    const playing = playback.isPlaying || (playback.isLoading && playback.wantPlay);
    if (page.playing !== playing) {
      page.playing = playing;
      pb.firstElementChild.outerHTML = playing ? I.pause : I.play;
      pb.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    }
    pb.classList.toggle('loading', playback.isLoading && playback.wantPlay);

    const cap = playback.fallback === 'unreachable'
      ? `${I.wifiOff}<span>Offline — reading with the device voice</span><button type="button">Retry</button>`
      : '';
    if (page.caption.dataset.html !== cap) {
      page.caption.dataset.html = cap;
      page.caption.innerHTML = cap;
      const r = page.caption.querySelector('button');
      if (r) r.onclick = () => playback.retryRecording();
    }

    if ('mediaSession' in navigator && navigator.mediaSession.metadata?.title !== mediaTitle(sec)) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: mediaTitle(sec), artist: 'Just the Good Stuff',
          album: sec.part ? `Part ${sec.part.number} · ${sec.part.title}` : 'Intro',
          artwork: [{ src: '../img/icon-512.png', sizes: '512x512', type: 'image/png' }],
        });
      } catch (_) { /* older browsers */ }
    }
  }
  const mediaTitle = (sec) => (sec.number ? sec.number + ' ' : '') + sec.title;

  function swapVisual(node) {
    const old = page.stage.querySelectorAll('.visual:not(.leave), .narration');
    old.forEach((o) => { o.classList.add('leave'); setTimeout(() => o.remove(), 320); });
    const wrap = el('div', 'visual enter');
    wrap.appendChild(node);
    page.stage.appendChild(wrap);
  }

  // ------------------------------------------------------ Navigation
  function show(i, dir, { autoplay }) {
    index = i;
    store.last = i;
    const sec = sections[i];
    history.replaceState(null, '', '#/' + (sec.number || sec.id));
    document.title = `${mediaTitle(sec)} · Just the Good Stuff`;

    const oldPage = page && page.page;
    page = buildPage(sec);
    app.classList.toggle('reading', store.reading);
    const pg = page.page;
    pg.classList.add(dir === 'fwd' ? 'enter-fwd' : dir === 'back' ? 'enter-back' : 'enter-fade');
    app.appendChild(pg);
    if (oldPage) {
      oldPage.classList.add(dir === 'back' ? 'leave-back' : 'leave-fwd');
      busy = true;
      setTimeout(() => { oldPage.remove(); busy = false; }, 320);
    }

    playback.begin(sec, { autoplay: autoplay && !store.reading });
    playback.prefetch(sections[i + 1]);
    render();
  }

  function go(i, dir, opts = {}) {
    if (busy || i < 0 || i >= sections.length) return;
    const autoplay = opts.autoplay ?? true;
    show(i, dir, { autoplay });
  }

  function stepBack() {
    if (playback.previous()) return;
    if (index > 0) go(index - 1, 'back');
  }

  function setReading(r) {
    if (store.reading === r) return;
    store.reading = r;
    const pos = playback.wordPosition;
    const sec = sections[index];
    page.page.remove();
    page = buildPage(sec);
    app.classList.toggle('reading', r);
    page.page.classList.add('enter-fade');
    app.appendChild(page.page);
    if (r) playback.pause();
    else { if (sec.wordCount) playback.seekWord(pos); playback.play(); }
    render();
  }

  // -------------------------------------------------------- Gestures
  function wireSwipe() {
    let start = null;
    const hintTop = el('div', 'swipe-hint top', `${I.chevDown('#fff', 16)}<span></span>`);
    const hintBot = el('div', 'swipe-hint bottom', `${I.chevUp('#fff', 16)}<span></span>`);
    app.append(hintTop, hintBot);

    const reset = () => {
      if (page) { page.page.style.transition = 'transform .25s cubic-bezier(.34,1.36,.64,1)'; page.page.style.transform = ''; }
      hintTop.style.opacity = hintBot.style.opacity = 0;
      start = null;
    };

    app.addEventListener('pointerdown', (e) => {
      if (!page || store.reading || document.querySelector('.sheet.open, .zoom, .splash')) return;
      if (e.target.closest('.progress, button, .reading-view')) return;
      start = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
    });
    app.addEventListener('pointermove', (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!start.moved && Math.abs(dy) < 10) return;
      if (Math.abs(dy) < Math.abs(dx)) return;
      start.moved = true;
      const atEdge = (dy > 0 && index === 0) || (dy < 0 && index === sections.length - 1);
      const off = atEdge ? dy * 0.25 : dy * 0.6;
      page.page.style.transition = 'none';
      page.page.style.transform = `translateY(${off}px)`;
      const prog = Math.min(1, Math.abs(dy) / SWIPE_PX);
      if (dy < 0 && !atEdge) {
        hintBot.querySelector('span').textContent = 'Next: ' + mediaTitle(sections[index + 1]);
        hintBot.style.opacity = prog; hintTop.style.opacity = 0;
      } else if (dy > 0 && !atEdge) {
        hintTop.querySelector('span').textContent = 'Previous: ' + mediaTitle(sections[index - 1]);
        hintTop.style.opacity = prog; hintBot.style.opacity = 0;
      }
    });
    const end = (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dy = e.clientY - start.y, dx = e.clientX - start.x;
      const moved = start.moved;
      reset();
      if (moved) {
        const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        window.addEventListener('click', eat, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', eat, true), 50);
      }
      if (!moved || Math.abs(dy) < Math.abs(dx)) return;
      if (dy < -SWIPE_PX && index + 1 < sections.length) { page.page.style.transform = ''; go(index + 1, 'fwd'); }
      else if (dy > SWIPE_PX && index > 0) { page.page.style.transform = ''; go(index - 1, 'back'); }
    };
    app.addEventListener('pointerup', end);
    app.addEventListener('pointercancel', reset);

    // Trackpad / mouse wheel: one section per deliberate scroll.
    let wheelAcc = 0, wheelLock = 0;
    app.addEventListener('wheel', (e) => {
      if (store.reading || document.querySelector('.sheet.open, .zoom, .splash')) return;
      e.preventDefault();
      const now = performance.now();
      if (now < wheelLock) return;
      wheelAcc += e.deltaY;
      if (Math.abs(wheelAcc) > 120) {
        const d = wheelAcc > 0 ? 1 : -1;
        wheelAcc = 0;
        wheelLock = now + 900;
        go(index + d, d > 0 ? 'fwd' : 'back');
      }
      setTimeout(() => { if (performance.now() > wheelLock) wheelAcc = 0; }, 250);
    }, { passive: false });
  }

  function wireScrub(prog, parts) {
    const frac = (e) => {
      const r = prog.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    };
    prog.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      prog.setPointerCapture(e.pointerId);
      prog.classList.add('scrubbing');
      parts.scrub = frac(e);
      render();
    });
    prog.addEventListener('pointermove', (e) => {
      if (parts.scrub == null) return;
      parts.scrub = frac(e);
      render();
    });
    const up = (e) => {
      if (parts.scrub == null) return;
      const f = frac(e);
      parts.scrub = null;
      prog.classList.remove('scrubbing');
      playback.seekFraction(f);
    };
    prog.addEventListener('pointerup', up);
    prog.addEventListener('pointercancel', () => { parts.scrub = null; prog.classList.remove('scrubbing'); render(); });
    prog.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); playback.next(); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepBack(); }
    });
  }

  function wireKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('.zoom')) { if (e.key === 'Escape' || e.key === ' ') { e.preventDefault(); closeZoom(); } return; }
      if (document.querySelector('.sheet.open')) { if (e.key === 'Escape') closeSheet(); return; }
      if (document.querySelector('.splash')) return;
      const inRead = store.reading;
      switch (e.key) {
        case ' ':
        case 'k':
          if (inRead || e.target.closest('button')) return;
          e.preventDefault(); playback.toggle(); break;
        case 'ArrowDown': case 'PageDown': case 'j':
          if (inRead) return; e.preventDefault(); go(index + 1, 'fwd'); break;
        case 'ArrowUp': case 'PageUp':
          if (inRead) return; e.preventDefault(); go(index - 1, 'back'); break;
        case 'ArrowRight': if (!inRead) playback.next(); break;
        case 'ArrowLeft': if (!inRead) stepBack(); break;
        case 's': openSheet(); break;
        case 'r': setReading(!store.reading); break;
      }
    });
  }

  // -------------------------------------------------------- Overlays
  function pauseForOverlay() {
    overlayPaused = playback.isPlaying || !!playback.wantPlay;
    playback.pause();
  }
  function resumeAfterOverlay() {
    if (overlayPaused && !store.reading) playback.play();
    overlayPaused = false;
  }

  let sheet, scrim;
  function buildSheet() {
    scrim = el('div', 'scrim');
    sheet = el('div', 'sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', 'Sections');
    sheet.innerHTML = `<div class="sheet__head"><h2>Sections</h2><button class="done" type="button">Done</button></div><div class="sheet__list"></div>`;
    const list = sheet.querySelector('.sheet__list');
    let group = null, lastPart;
    sections.forEach((s) => {
      const partNo = s.part ? s.part.number : 0;
      if (!group || partNo !== lastPart) {
        lastPart = partNo;
        if (s.part) list.appendChild(el('div', 'group-head', `<small>Part ${s.part.number}</small><b>${esc(s.part.title)}</b>`));
        group = list.appendChild(el('div', 'group'));
      }
      const row = el('button', 'row', `
        <span class="n">${s.number || ''}</span>
        <span class="t">${esc(s.title)}</span>
        <span class="ic">${s.visuals.length ? I.photo : ''}</span>
        <span class="c">${s.visuals.length || ''}</span>`);
      row.type = 'button';
      row.dataset.index = s.index;
      row.onclick = () => {
        const target = s.index;
        closeSheet(target !== index);
        if (target !== index) setTimeout(() => go(target, target > index ? 'fwd' : 'back', { autoplay: true }), 200);
      };
      group.appendChild(row);
    });
    sheet.querySelector('.done').onclick = () => closeSheet();
    scrim.onclick = () => closeSheet();

    // Drag the sheet down to dismiss it.
    let y0 = null;
    const head = sheet.querySelector('.sheet__head');
    head.addEventListener('pointerdown', (e) => { if (!e.target.closest('button')) { y0 = e.clientY; head.setPointerCapture(e.pointerId); sheet.style.transition = 'none'; } });
    head.addEventListener('pointermove', (e) => { if (y0 != null) sheet.style.transform = `translateY(${Math.max(0, e.clientY - y0)}px)`; });
    head.addEventListener('pointerup', (e) => {
      if (y0 == null) return;
      const dy = e.clientY - y0; y0 = null;
      sheet.style.transition = ''; sheet.style.transform = '';
      if (dy > 120) closeSheet();
    });
    app.append(scrim, sheet);
    scrim.hidden = true;
  }

  function openSheet() {
    pauseForOverlay();
    scrim.hidden = false;
    sheet.querySelectorAll('.row').forEach((r) => r.classList.toggle('current', +r.dataset.index === index));
    requestAnimationFrame(() => {
      scrim.classList.add('open');
      sheet.classList.add('open');
      const cur = sheet.querySelector('.row.current');
      if (cur) cur.scrollIntoView({ block: 'center' });
    });
  }

  function closeSheet(navigating) {
    scrim.classList.remove('open');
    sheet.classList.remove('open');
    setTimeout(() => { scrim.hidden = true; }, 300);
    if (navigating) overlayPaused = false; else resumeAfterOverlay();
  }

  function openZoom(name) {
    pauseForOverlay();
    const z = el('div', 'zoom', `<button class="circle" type="button" aria-label="Close">${I.close}</button>`);
    const img = new Image();
    img.src = IMG_BASE + name + '.jpg';
    img.alt = `Infographic ${name}`;
    z.appendChild(img);
    z.onclick = closeZoom;
    app.appendChild(z);
  }
  function closeZoom() {
    const z = document.querySelector('.zoom');
    if (z) z.remove();
    resumeAfterOverlay();
  }

  function toast(text) {
    const t = el('div', 'toast', text);
    app.appendChild(t);
    setTimeout(() => t.remove(), 5200);
  }

  // ------------------------------------------------------------ Boot
  async function boot() {
    // The splash runs while the study loads. A tap on it starts the first
    // section in the same tick, which is what lets the browser play sound.
    let ready = false, pending = null;
    const start = (gesture) => {
      const from = sectionFromHash() ?? store.last;
      show(Math.min(from, sections.length - 1), 'fade', { autoplay: true });
      if (matchMedia('(hover: hover) and (pointer: fine) and (min-width: 900px)').matches) {
        setTimeout(() => toast('Space to play · ↑ ↓ to change section · S for sections'), 800);
      }
    };
    showSplash((gesture) => { if (ready) start(gesture); else pending = gesture; });

    try {
      if (window.JTGS_STUDY) study = window.JTGS_STUDY;
      else {
        const res = await fetch(STUDY_URL);
        if (!res.ok) throw new Error(res.status);
        study = await res.json();
      }
    } catch (e) {
      app.innerHTML = '<p style="padding:40px;text-align:center">The study could not be loaded. Check your connection and reload.</p>';
      return;
    }
    sections = study.sections.map((s, i) => buildSection(s, i, study.parts));
    buildSheet();
    wireSwipe();
    wireKeys();

    if ('mediaSession' in navigator) {
      const ms = navigator.mediaSession;
      ms.setActionHandler('play', () => playback.play());
      ms.setActionHandler('pause', () => playback.pause());
      ms.setActionHandler('previoustrack', () => go(index - 1, 'back'));
      ms.setActionHandler('nexttrack', () => go(index + 1, 'fwd'));
    }
    window.addEventListener('hashchange', () => {
      const h = sectionFromHash();
      if (h != null && h !== index) go(h, h > index ? 'fwd' : 'back');
    });

    ready = true;
    if (pending !== null) start(pending);
  }

  boot();
})();
