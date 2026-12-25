// The red cord: one drawing that shows how the line stands, on the start page and in a chat.
// It is only a picture. The words beside it say the same, and are what screen readers get.
export const CORD = {
  length: 1.22, // of the way between the two jacks: more hangs lower
  pull: 120, // how fast the plug gets where it goes
  swing: 15, // how soon it stops swinging; lower swings longer
  travelMs: 600, // a message, from one end to the other
};
const JACK = 44; // size in pixels

const SVG = 'http://www.w3.org/2000/svg';
const make = (name, attributes = {}) => {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
};

// Where the free end is for a state of the conversation. 'in' only for a line that works.
export function endOf({ status, trust }) {
  if (status === 'open') return trust === 'changed' ? 'out' : 'in';
  if (status === 'securing') return 'near';
  return status === 'stopped' ? 'down' : 'loose';
}

// A cord of a given length between two points. The shorter the way, the lower it hangs, but
// never below the floor.
// -> the four points of a Bézier curve
export function cordCurve([x1, y1], [x2, y2], length, floor) {
  const sag = Math.sqrt(Math.max(0, length ** 2 - (x2 - x1) ** 2 - (y2 - y1) ** 2)) * 0.75;
  // A curve like this comes three quarters of the way to the points that pull it down.
  const lower = Math.max(y1, y2);
  const low = lower + Math.min(sag, Math.max(0, floor - lower) / 0.75);
  const lean = (x2 - x1) * 0.18;
  return [[x1, y1], [x1 + lean, low], [x2 - lean, low], [x2, y2]];
}

export function cordPath(from, to, length, floor) {
  const [start, ...rest] = cordCurve(from, to, length, floor);
  return `M${start.join(' ')}C${rest.flat().join(' ')}`;
}

// One moment further towards the goal, as on a spring.
export function step(now, goal, seconds) {
  const time = Math.min(seconds, 1 / 30); // after a pause, go on as if there was none
  const next = {};
  let still = true;
  for (const [at, speed] of [['x', 'vx'], ['y', 'vy'], ['angle', 'va']]) {
    next[speed] = now[speed] + ((goal[at] - now[at]) * CORD.pull - now[speed] * CORD.swing) * time;
    next[at] = now[at] + next[speed] * time;
    if (Math.abs(goal[at] - next[at]) > 0.4 || Math.abs(next[speed]) > 6) still = false;
  }
  return still ? { ...goal, vx: 0, vy: 0, va: 0, still } : { ...next, still };
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden;

// Draws the cord into an <svg>. show(goal) moves its free end: { from, to, angle, length, floor }.
export function createCord(svg) {
  const cord = make('g', { class: 'cord' });
  const layers = ['cord-edge', 'cord-body', 'cord-weave'].map((name) => make('path', { class: name }));
  const plug = make('use', { href: '#plug' });
  cord.append(...layers, plug);
  svg.append(cord);
  let now;
  let goal;
  let running = false;
  let before;

  function draw() {
    const path = cordPath(goal.from, [now.x, now.y], goal.length, goal.floor ?? svg.clientHeight - 12);
    for (const layer of layers) layer.setAttribute('d', path);
    plug.setAttribute('transform', `translate(${now.x} ${now.y}) rotate(${now.angle})`);
    svg.classList.toggle('plugged', Boolean(goal.plugged && now.still));
  }

  function frame(time) {
    now = step(now, { x: goal.to[0], y: goal.to[1], angle: goal.angle }, (time - before) / 1000);
    before = time;
    draw();
    running = !now.still;
    if (running) requestAnimationFrame(frame);
  }

  return {
    where: () => now,
    show(next, { atOnce = false } = {}) {
      goal = next;
      if (!now || atOnce || calm()) {
        now = { x: goal.to[0], y: goal.to[1], angle: goal.angle, vx: 0, vy: 0, va: 0, still: true };
        return draw();
      }
      now.still = false;
      if (running) return undefined;
      running = true;
      before = performance.now();
      return requestAnimationFrame(frame);
    },
  };
}

const jackAt = (x, y) => make('use', { href: '#jack', x: x - JACK / 2, y: y - JACK / 2, width: JACK, height: JACK });
const lampAt = (x, y) => make('use', { href: '#lamp', x: x - 16, y: y - 16, width: 32, height: 32, class: 'lamp' });

// The two jacks above a chat. show(state) follows the conversation. Messages run
// along the cord: carry() starts one from 'me' or 'them', which goes no further than `until`
// (0.5 is the relay, 1 the other end). arrive() lets it go on to the end, drop() takes it off.
// A few are enough to show what happens, so in a burst some messages go without.
export function createBoard(element) {
  const svg = element.querySelector('svg');
  const parts = { jacks: [jackAt(0, 0), jackAt(0, 0)], lamps: [lampAt(0, 0), lampAt(0, 0)] };
  svg.append(...parts.lamps, ...parts.jacks);
  const cord = createCord(svg);
  const row = make('g', { class: 'capsules' });
  svg.append(row);
  const capsules = new Map(); // message -> { shape, from, at, until }
  let before = null;
  let state = { status: 'connecting', trust: null };

  function place({ shape, from, at }) {
    const path = svg.querySelector('.cord-body');
    const whole = path.getTotalLength();
    const [here, next] = [0, 1].map((ahead) => path.getPointAtLength((from === 'me' ? at : 1 - at) * whole + ahead));
    shape.setAttribute('transform', `translate(${here.x} ${here.y}) rotate(${(Math.atan2(next.y - here.y, next.x - here.x) * 180) / Math.PI})`);
  }

  function drop(message) {
    capsules.get(message)?.shape.remove();
    capsules.delete(message);
  }

  function move(time) {
    const share = before === null ? 0 : Math.min(time - before, 50) / CORD.travelMs;
    before = time;
    let moving = false;
    if (calm()) for (const message of capsules.keys()) drop(message);
    for (const [message, capsule] of capsules) {
      capsule.at = Math.min(capsule.until, capsule.at + share);
      if (capsule.at === 1) drop(message);
      else {
        place(capsule);
        moving ||= capsule.at < capsule.until;
      }
    }
    if (moving) requestAnimationFrame(move);
    else before = null;
  }

  function run() {
    if (before !== null) return;
    before = performance.now();
    requestAnimationFrame(move);
  }

  function carry(message, from, until) {
    if (calm() || svg.clientWidth === 0 || capsules.size >= 3) return;
    if ([...capsules.values()].some((other) => other.from === from && other.at < 0.2)) return; // too close behind
    const shape = make('use', { href: '#capsule' });
    row.append(shape);
    capsules.set(message, { shape, from, until, at: 0 });
    run();
  }

  function arrive(message) {
    if (!capsules.has(message)) return;
    capsules.get(message).until = 1;
    run();
  }

  function draw(options) {
    const [width, height] = [svg.clientWidth, svg.clientHeight];
    if (width === 0) return;
    const [left, right, y] = [width * 0.2, width * 0.8, 58];
    [left, right].forEach((x, i) => {
      parts.jacks[i].setAttribute('x', x - JACK / 2);
      parts.jacks[i].setAttribute('y', y - JACK / 2);
      parts.lamps[i].setAttribute('x', x - 16);
      parts.lamps[i].setAttribute('y', y - 56);
    });
    const middle = width / 2;
    const end = endOf(state);
    const ends = {
      in: { to: [right, y], angle: 0 },
      near: { to: [right - 34, y + 20], angle: 40 },
      loose: { to: [middle + 24, y + 30], angle: 8 },
      out: { to: [middle + Math.min(34, width * 0.04), height - 26], angle: 80 },
      down: { to: [middle - 10, height - 18], angle: 96 },
    };
    cord.show({ from: [left, y], length: (right - left) * CORD.length, plugged: end === 'in', ...ends[end] }, options);
    for (const capsule of capsules.values()) place(capsule);
    element.dataset.end = end;
    parts.lamps[0].classList.toggle('on', !['stopped', 'lost', 'connecting'].includes(state.status));
    parts.lamps[1].classList.toggle('on', state.status === 'open');
  }

  new ResizeObserver(() => draw({ atOnce: true })).observe(svg);
  return {
    show(next) {
      if (next.status === state.status && next.trust === state.trust) return;
      state = { status: next.status, trust: next.trust };
      if (endOf(state) !== 'in') for (const message of capsules.keys()) drop(message); // no line, no way
      draw();
    },
    carry,
    arrive,
    drop,
  };
}

// Behind the first pages: a field of jacks, and a cord that comes out of the button.
// onLayout is told where everything is: for the 3D version (scene.js).
export function createField({ field, line, button, plugged, onLayout = () => {} }) {
  const SPACE = 88;
  const cord = createCord(line);
  let lit;
  let first = true;

  function draw() {
    if (field.clientWidth === 0) return; // not shown on a phone that has a list of chats
    const [columns, rows] = [Math.max(1, Math.floor(field.clientWidth / SPACE)), Math.max(1, Math.floor(field.clientHeight / SPACE))];
    const [dx, dy] = [field.clientWidth / columns, field.clientHeight / rows];
    const target = [columns - Math.min(2, columns), rows > 3 ? 2 : 0];
    const parts = [];
    const jacks = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const [x, y] = [dx * (column + 0.5), dy * (row + 0.5) + 12];
        const lamp = lampAt(x, y - 36);
        if (column === target[0] && row === target[1]) lit = { lamp, x, y };
        parts.push(lamp, jackAt(x, y));
        jacks.push([x, y]);
      }
    }
    field.replaceChildren(...parts);

    const [area, from, to] = [line, button, field].map((element) => element.getBoundingClientRect());
    const below = to.top >= from.bottom; // on a phone the jacks are under the button
    const start = below
      ? [from.left + from.width / 2 - area.left, from.bottom - area.top - 4]
      : [from.right - area.left - 4, from.top + from.height / 2 - area.top];
    const end = [to.left - area.left + lit.x, to.top - area.top + lit.y];
    const length = Math.hypot(end[0] - start[0], end[1] - start[1]) * (below ? 1.5 : 1.12);
    const floor = to.bottom - area.top - 12;
    // For an invite: not in yet. The cord has to have room for its bend.
    const loose = below ? { to: [end[0] + 46, end[1] + 44], angle: -30 } : { to: [end[0] - 46, end[1] + 40], angle: 40 };
    const goal = { from: start, to: end, angle: 0, length, floor, plugged, ...(!plugged && loose) };
    lit.lamp.classList.add('on');
    const entry = [end[0] - 90, end[1] + 120]; // comes in from below
    if (first) cord.show({ ...goal, to: entry, angle: 50, plugged: false }, { atOnce: true });
    cord.show(goal, { atOnce: !first });
    first = false;
    const inLine = ([x, y]) => [x + to.left - area.left, y + to.top - area.top];
    onLayout({ ...goal, where: cord.where, jacks: jacks.map(inLine), lit: target[1] * columns + target[0] });
  }

  new ResizeObserver(draw).observe(line);
}
