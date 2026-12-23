// The first desktop window's eight logo tiles form a waveform, then settle into
// the editor's mark. The editor starts underneath and keeps its own focus.
import './splash.css';

export function showSplash() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (reduced.matches) return;
  return new Promise<void>(resolve => play(reduced, resolve));
}

// Holding Enter through the transition must not open the selected work.
function ignoreRepeats(code: string) {
  const held = new AbortController();
  const options = { capture: true, signal: held.signal };
  window.addEventListener(
    'keydown',
    event => {
      if (event.code !== code) return;
      if (!event.repeat) return held.abort();
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    options,
  );
  window.addEventListener(
    'keyup',
    event => {
      if (event.code === code) held.abort();
    },
    options,
  );
  window.addEventListener('blur', () => held.abort(), { signal: held.signal });
}

function play(reduced: MediaQueryList, done: () => void) {
  const splash = document.createElement('div');
  splash.className = 'launch-splash';
  splash.dataset.testid = 'launch-splash';
  splash.setAttribute('aria-hidden', 'true');
  const logo = document.createElement('span');
  logo.className = 'logo';
  const name = document.createElement('b');
  name.textContent = 'den-kit';
  splash.append(logo, name);
  document.body.append(splash);

  const stop = new AbortController();
  const { signal } = stop;
  const finish = () => {
    clearTimeout(timeout);
    stop.abort();
    splash.remove();
    done();
  };
  const timeout = setTimeout(finish, 1600);
  reduced.addEventListener('change', finish, { signal });
  // A skip must not choose a work, dismiss the start screen or start audio.
  const skip = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    finish();
  };
  splash.addEventListener('pointerdown', skip, { signal });
  window.addEventListener(
    'keydown',
    event => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        ignoreRepeats(event.code);
        skip(event);
      } else finish(); // Keep the first character if someone has already started typing.
    },
    { capture: true, signal },
  );

  // Unfold the two rows of four into a single line, one half-row to each side.
  const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
  [2, 4, 8, 5, 3, 6, 3.5, 1.5].forEach((peak, i) => {
    const tile = document.createElement('i');
    logo.append(tile);
    const row = i < 4 ? -1 : 1;
    const line = `translate(${row * 300}%, ${-row * 75}%)`;
    const flat = `${line} scaleY(0)`;
    tile.animate(
      [
        { transform: flat },
        { transform: flat, offset: i * 0.02, easing: ease },
        { transform: `${line} scaleY(${peak})`, offset: 0.3 + i * 0.02, easing: 'ease-in-out' },
        { transform: line, offset: 0.6, easing: 'ease-out' },
        { transform: `translateX(${row * 285}%)`, offset: 0.72, easing: ease },
        { transform: 'none' },
      ],
      800,
    );
  });
  logo.animate([{ transform: 'translateY(28px)' }, { transform: 'none' }], {
    duration: 320,
    delay: 520,
    easing: ease,
    fill: 'backwards',
  });
  name.animate(
    [
      { opacity: 0, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'none' },
    ],
    {
      duration: 260,
      delay: 650,
      easing: ease,
      fill: 'backwards',
    },
  );
  // Clear the lettering before the work previews come through the background.
  const out = [{ opacity: 1 }, { opacity: 0 }];
  for (const part of [logo, name])
    part.animate(out, { duration: 140, delay: 1010, fill: 'forwards' });
  const fade = splash.animate(out, {
    duration: 220,
    delay: 1100,
    easing: 'ease-in-out',
    fill: 'forwards',
  });
  fade.onfinish = fade.oncancel = finish;
}
