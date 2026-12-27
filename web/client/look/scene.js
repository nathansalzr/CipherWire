// The board in 3D. Only client/look/depth.js loads this file, because it brings three with it.
//
// Nothing loops: a picture is drawn while something is on its way, and then no more.
import {
  AmbientLight, BoxGeometry, CanvasTexture, CapsuleGeometry, CatmullRomCurve3, CircleGeometry, Color, CubicBezierCurve3,
  CylinderGeometry, DirectionalLight, DoubleSide, ExtrudeGeometry, Group, InstancedMesh, LatheGeometry, Matrix4, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PCFShadowMap, PlaneGeometry, PMREMGenerator, Quaternion,
  RepeatWrapping, Scene, ShadowMaterial, Shape, SphereGeometry, SRGBColorSpace, TorusGeometry, TubeGeometry, Vector2, Vector3,
  WebGLRenderer,
} from 'three';
import { cordCurve, step } from './cord.js';

const LEAN = 0.16; // how far the view follows the mouse
const TRAVEL_MS = 1500; // a message on its way, in the story

const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
const clamp = (value) => Math.min(1, Math.max(0, value));
const ease = (t) => t * t * (3 - 2 * t);
const Z = new Vector3(0, 0, 1);

// --- what things are made of ---

function drawn(width, height, draw) {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width, height });
  draw(canvas.getContext('2d'), width, height);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function lettering(text, { color = token('ink'), paper = null, size = 84 } = {}) {
  return drawn(384, 128, (context, width, height) => {
    if (paper) {
      context.fillStyle = paper;
      context.fillRect(0, 0, width, height);
    }
    context.fillStyle = color;
    context.font = `600 ${size}px ${token('type')}`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, width / 2, height / 2 + 4);
  });
}

function createPaints() {
  const metal = (color, roughness) => new MeshStandardMaterial({ color, metalness: 1, roughness });
  const braid = drawn(32, 32, (context) => {
    context.fillStyle = token('cord');
    context.fillRect(0, 0, 32, 32);
    context.strokeStyle = token('cord-dark');
    context.lineWidth = 5;
    for (const x of [-32, 0, 32]) {
      context.beginPath();
      context.moveTo(x, 32);
      context.lineTo(x + 32, 0);
      context.stroke();
    }
  });
  braid.wrapS = RepeatWrapping;
  braid.wrapT = RepeatWrapping;
  return {
    brass: metal(token('brass'), 0.28),
    worn: metal(token('brass-dark'), 0.45),
    hole: new MeshBasicMaterial({ color: '#030806' }),
    cord: new MeshStandardMaterial({ map: braid, roughness: 0.75 }),
    grip: new MeshStandardMaterial({ color: '#1d1613', roughness: 0.35 }),
    off: new MeshStandardMaterial({ color: token('lamp-off'), roughness: 0.2 }),
    on: new MeshStandardMaterial({ color: token('lamp'), emissive: token('lamp'), emissiveIntensity: 0.9 }),
    glow: new MeshBasicMaterial({ color: token('lamp'), transparent: true, opacity: 0.25 }),
    board: new MeshStandardMaterial({ color: token('raised'), roughness: 0.55 }),
    shadow: new ShadowMaterial({ opacity: 0.38 }),
  };
}

// What the brass mirrors: a dark room with a warm lamp, a window and a strip of light above.
function createRoom(renderer) {
  const room = new Scene();
  room.background = new Color('#14251e');
  const wall = (color, strength, [width, height], at) => {
    const panel = new Mesh(new PlaneGeometry(width, height), new MeshBasicMaterial({ color: new Color(color).multiplyScalar(strength), side: DoubleSide }));
    panel.position.set(...at);
    panel.lookAt(0, 0, 0);
    room.add(panel);
  };
  wall(token('lamp'), 3, [6, 6], [-5, 4, 5]);
  wall('#cfe4da', 2.2, [4, 8], [7, 1, 3]);
  wall('#ffffff', 4, [10, 1.6], [0, 7, 1]);
  wall('#f3e6c8', 0.9, [9, 5], [-1, 1.5, 9]); // behind the viewer, for what is flat and faces them
  const generator = new PMREMGenerator(renderer);
  const { texture } = generator.fromScene(room, 0.04);
  generator.dispose();
  return texture;
}

// --- the parts, in pixels as on the flat board, and looking towards the viewer ---

const profile = [[10, -8], [10, 3], [12, 6.5], [16, 6.5], [18.5, 4], [19, 0]].map(([r, z]) => new Vector2(r, z)).reverse(); // from the outside in, or its faces look inwards
const jackShape = () => new LatheGeometry(profile, 40).rotateX(Math.PI / 2);
const holeShape = () => new CircleGeometry(10.5, 24).translate(0, 0, 0.6);
const bezelShape = () => new TorusGeometry(7.4, 1.7, 10, 28).translate(0, 0, 1.5);
const bulbShape = () => new SphereGeometry(6.6, 20, 12).scale(1, 1, 0.75);

// A cord along a curve. follow() moves it, and keeps the material: a new one for every picture
// would make the graphics card start over each time.
function createCordMesh(paint, radius, pieces) {
  const mesh = new Mesh(new TubeGeometry(), paint.clone());
  mesh.material.map = paint.map.clone();
  mesh.castShadow = true;
  return {
    mesh,
    follow(curve) {
      mesh.geometry.dispose();
      mesh.geometry = new TubeGeometry(curve, pieces, radius, 10);
      mesh.material.map.repeat.set(curve.getLength() / (radius * 3.4), 2);
      return mesh;
    },
  };
}
const tube = (curve, radius, paint, pieces) => createCordMesh(paint, radius, pieces).follow(curve);

// Points along z, with its tip at the origin. The cord comes out at its end.
const PLUG = 56;
function createPlug(paints) {
  const plug = new Group();
  const part = (geometry, paint, z) => {
    const mesh = new Mesh(geometry.rotateX(Math.PI / 2), paint);
    mesh.position.z = z;
    mesh.castShadow = true;
    plug.add(mesh);
  };
  part(new CapsuleGeometry(3.4, 14, 6, 14), paints.brass, 8);
  part(new CylinderGeometry(6.5, 6.5, 6, 24), paints.brass, 20);
  part(new CylinderGeometry(9.5, 8.5, 28, 28), paints.grip, 37);
  part(new CylinderGeometry(6.5, 9.5, 5, 28), paints.grip, 53.5);
  return plug;
}

// --- a scene on a canvas: sizes, the mouse, and drawing only when something moves ---

const HELD_BACK_MS = 900; // browsers give a covered window about one picture a second

function createView(canvas, { slowMs, onMade, onSlow, onFail, onReady }, { place, move }) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  // Asking for errors makes the page wait for the graphics card, over a second in Firefox.
  renderer.debug.checkShaderErrors = false;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  scene.environment = createRoom(renderer);
  scene.environmentIntensity = 0.9;
  scene.add(new AmbientLight('#cfe4da', 0.5));
  const camera = new PerspectiveCamera(30, 1, 0.1, 10_000);
  const sun = new DirectionalLight('#fff1d6', 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 5;
  scene.add(sun, sun.target);

  const lean = { x: 0, y: 0, toX: 0, toY: 0 };
  let frame = 0;
  let last = 0;
  let visible = true;
  let gone = false;
  let placed = false;
  let prepared = false;
  let drawnOnce = false;
  let pictures = 0;
  let slow = 0; // how many in a row

  // Trouble in here must never reach the page.
  const safely = (work) => (...args) => {
    if (gone) return;
    try {
      work(...args);
    } catch {
      onFail();
    }
  };

  const ask = () => {
    if (!frame && placed && prepared && (visible || !drawnOnce) && !gone) frame = requestAnimationFrame(draw);
  };
  const draw = safely((time) => {
    frame = 0;
    const passed = last ? time - last : 16;
    // The first ones prepare everything. One long wait can be a computer that was asleep, and
    // a wait of a second behind another window is the browser saving power.
    pictures += 1;
    const heldBack = passed > HELD_BACK_MS && !document.hasFocus();
    if (pictures > 3) slow = passed > slowMs && !heldBack ? slow + 1 : 0;
    if (slow === 3) return onSlow();
    const seconds = Math.min(passed, 50) / 1000;
    const share = 1 - Math.exp(-seconds * 9);
    lean.x += (lean.toX - lean.x) * share;
    lean.y += (lean.toY - lean.y) * share;
    const leaning = Math.abs(lean.toX - lean.x) + Math.abs(lean.toY - lean.y) > 0.002;
    const moving = move({ seconds, lean, camera });
    renderer.render(scene, camera);
    if (!drawnOnce) {
      drawnOnce = true;
      onReady();
    }
    last = leaning || moving ? time : 0;
    if (last) ask();
    return undefined;
  });

  const resize = safely(() => {
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    if (width === 0 || height === 0) return;
    const most = matchMedia('(pointer: coarse)').matches ? 1.5 : 2;
    renderer.setPixelRatio(Math.min(devicePixelRatio, most, Math.sqrt(5e6 / (width * height))));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    place({ width, height, camera, sun });
    camera.updateProjectionMatrix();
    placed = true;
    // A new size empties the canvas, and the next picture would come one frame too late.
    if (drawnOnce) {
      move({ seconds: 0, lean, camera });
      renderer.render(scene, camera);
    }
    ask();
  });

  const onMouse = ({ pointerType, clientX, clientY }) => {
    if (pointerType !== 'mouse') return;
    lean.toX = (clientX / innerWidth) * 2 - 1;
    lean.toY = (clientY / innerHeight) * 2 - 1;
    ask();
  };
  const sizes = new ResizeObserver(resize);
  const sight = new IntersectionObserver(([{ isIntersecting }]) => {
    visible = isIntersecting;
    ask();
  });
  const lost = (event) => {
    event.preventDefault();
    onFail();
  };
  canvas.addEventListener('webglcontextlost', lost);
  addEventListener('pointermove', onMouse, { passive: true });
  sizes.observe(canvas);
  sight.observe(canvas);

  function dispose() {
    if (gone) return;
    gone = true;
    cancelAnimationFrame(frame);
    canvas.removeEventListener('webglcontextlost', lost);
    removeEventListener('pointermove', onMouse);
    sizes.disconnect();
    sight.disconnect();
    scene.traverse(({ geometry, material }) => {
      geometry?.dispose();
      material?.map?.dispose();
      material?.dispose();
    });
    scene.environment.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  onMade(dispose);

  return {
    scene,
    ask,
    safely,
    // Once everything is in the scene: lets the graphics card get ready without holding up the page.
    async prepare() {
      try {
        await renderer.compileAsync(scene, camera);
      } catch {
        if (!gone) onFail();
      }
      prepared = true;
      ask();
    },
  };
}

// --- the field of jacks behind the first pages ---

// The same places as in the flat drawing, so one takes over from the other unseen. show(layout)
// gets them from createField in cord.js.
export function createFieldScene(canvas, options) {
  const paints = createPaints();
  const plug = createPlug(paints);
  let size = { width: 1, height: 1 };
  let layout = null;
  let fixed = null; // everything that stays where it is
  const cord = createCordMesh(paints.cord, 5.6, 96);
  let now = null; // the tip of the plug: { x, y, angle, … } as in cord.js
  let begun = false;

  const at = (x, y, z = 0) => new Vector3(x - size.width / 2, size.height / 2 - y, z);

  function many(geometry, paint, places) {
    const mesh = new InstancedMesh(geometry, paint, places.length);
    places.forEach(([x, y], i) => mesh.setMatrixAt(i, new Matrix4().setPosition(at(x, y))));
    mesh.castShadow = paint === paints.brass;
    return mesh;
  }

  function build() {
    if (fixed) {
      view.scene.remove(fixed);
      for (const part of fixed.children) {
        part.geometry.dispose();
        if (part.isInstancedMesh) part.dispose();
      }
    }
    fixed = new Group();
    const { jacks, lit } = layout;
    const lamps = jacks.map(([x, y]) => [x, y - 36]);
    const bright = lamps[lit];
    fixed.add(
      many(jackShape(), paints.brass, jacks),
      many(holeShape(), paints.hole, jacks),
      many(bezelShape(), paints.worn, lamps),
      many(bulbShape(), paints.off, lamps.filter((lamp) => lamp !== bright)),
      many(bulbShape(), paints.on, [bright]),
    );
    const glow = new Mesh(new CircleGeometry(17, 32), paints.glow);
    glow.position.copy(at(...bright, 0.5));
    const wall = new Mesh(new PlaneGeometry(size.width, size.height), paints.shadow);
    wall.receiveShadow = true;
    fixed.add(glow, wall);
    view.scene.add(fixed);
  }

  function drawCord() {
    const { from, to, length, floor, plugged, angle } = layout;
    // Flat against the board while it is carried, and straight into the jack at the end.
    const near = plugged ? ease(clamp(1 - Math.hypot(to[0] - now.x, to[1] - now.y) / 110)) : 0;
    const turn = ((90 - (plugged ? now.angle : angle)) * Math.PI) / 180;
    const carried = new Vector3(-Math.cos(turn), -Math.sin(turn), 0.35).normalize();
    const back = carried.lerp(new Vector3(0, -0.28, 1), near).normalize();
    const tip = at(now.x, now.y, 26 - 34 * near);
    plug.position.copy(tip);
    plug.quaternion.copy(new Quaternion().setFromUnitVectors(Z, back));
    const end = tip.clone().addScaledVector(back, PLUG);
    const flatEnd = [end.x + size.width / 2, size.height / 2 - end.y];
    const [a, b, c] = cordCurve(from, flatEnd, length, floor - 8);
    const curve = new CubicBezierCurve3(at(...a, 2), at(...b, 70), at(...c, 60 + 50 * near), end);
    cord.follow(curve);
  }

  const view = createView(canvas, options, {
    place({ width, height, camera, sun }) {
      size = { width, height };
      camera.userData.away = height / 2 / Math.tan((camera.fov * Math.PI) / 360);
      camera.near = camera.userData.away / 4;
      camera.far = camera.userData.away * 2;
      const reach = Math.max(width, height) * 0.6;
      sun.position.set(-reach * 0.45, reach * 0.7, reach);
      Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 3 });
      sun.shadow.camera.updateProjectionMatrix();
      sun.shadow.bias = -0.002;
      if (layout) build();
    },
    move({ seconds, lean, camera }) {
      // As through a window: whoever moves sees the depth change, while everything on the board
      // itself stays exactly where the page has it, like the cord's start on the button.
      const { away } = camera.userData;
      const [x, y] = [lean.x * away * LEAN, -lean.y * away * LEAN * 0.6];
      camera.position.set(x, y, away);
      camera.updateProjectionMatrix();
      camera.projectionMatrix.elements[8] = (-2 * x) / size.width;
      camera.projectionMatrix.elements[9] = (-2 * y) / size.height;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      if (!begun) {
        begun = true;
        now = { ...layout.where(), still: false }; // goes on from where the flat one is
      }
      if (now.still) return false;
      now = step(now, { x: layout.to[0], y: layout.to[1], angle: layout.angle }, seconds);
      drawCord();
      return !now.still;
    },
  });
  view.scene.add(plug, cord.mesh);

  return {
    show: view.safely((next) => {
      const first = !layout;
      layout = next;
      if (first) now = next.where();
      else now = { ...now, x: next.to[0], y: next.to[1], angle: next.angle, still: true };
      size = { width: canvas.clientWidth, height: canvas.clientHeight };
      build();
      drawCord();
      if (first) view.prepare();
      else view.ask();
    }),
  };
}

// --- the story: one board, and what happens to a message on it ---

const plate = (teeth, side) => {
  const shape = new Shape();
  shape.moveTo(side * 1.25, -0.42);
  shape.lineTo(side * 1.25, 0.42);
  teeth.forEach((x, i) => shape.lineTo(side * x, 0.42 - (i * 0.84) / (teeth.length - 1)));
  shape.closePath();
  return new ExtrudeGeometry(shape, { depth: 0.07, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2 });
};

export function createStoryScene(canvas, options) {
  const paints = createPaints();
  const PX = 1 / 34; // from the sizes above to this scene's
  const [LEFT, RIGHT, GATE] = [new Vector3(-2.5, 0.75, 0.15), new Vector3(2.5, 0.75, 0.15), new Vector3(0, -0.62, 0.95)];
  const TAPS = [new Vector3(-0.75, -0.55, 0.15), new Vector3(0.75, -0.55, 0.15)];
  let current = 0;
  let progress = 1; // of the present step
  let turn = 0;

  const all = new Group();
  const show = (geometry, paint, at, parent = all) => {
    const mesh = new Mesh(geometry, paint);
    if (at) mesh.position.copy(at);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const label = (text, at, width = 1.3, style = { paper: token('cream') }) => {
    const paint = new MeshStandardMaterial({ map: lettering(text, style), roughness: 0.8, transparent: !style.paper });
    const mesh = show(new PlaneGeometry(width, width / 3), paint, at);
    mesh.receiveShadow = false; // it is there to be read
    return mesh;
  };

  const board = new Shape();
  const [w, h, r] = [3.7, 2.05, 0.18];
  board.moveTo(-w + r, -h).lineTo(w - r, -h).quadraticCurveTo(w, -h, w, -h + r).lineTo(w, h - r).quadraticCurveTo(w, h, w - r, h);
  board.lineTo(-w + r, h).quadraticCurveTo(-w, h, -w, h - r).lineTo(-w, -h + r).quadraticCurveTo(-w, -h, -w + r, -h);
  show(new ExtrudeGeometry(board, { depth: 0.22, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 4 }), paints.board, new Vector3(0, 0, -0.17));
  for (const x of [-w + 0.25, w - 0.25]) for (const y of [-h + 0.25, h - 0.25]) show(new SphereGeometry(0.07, 16, 8).scale(1, 1, 0.5), paints.worn, new Vector3(x, y, 0.1));

  const jack = (at, parent) => {
    const place = new Vector3(at.x, at.y, 0.1);
    show(jackShape().scale(PX, PX, PX), paints.brass, place, parent);
    show(holeShape().scale(PX, PX, PX), paints.hole, place, parent);
  };
  const lamp = (at) => {
    const place = new Vector3(at.x, at.y + 0.95, 0.1);
    show(bezelShape().scale(PX, PX, PX), paints.worn, place);
    return show(bulbShape().scale(PX, PX, PX), paints.on, place);
  };
  jack(LEFT);
  jack(RIGHT);
  lamp(LEFT);
  const samLamp = lamp(RIGHT);
  label('You', new Vector3(-1.45, 1.68, 0.12), 1.05);
  label('Sam', new Vector3(1.45, 1.68, 0.12), 1.05);
  label('Operator', new Vector3(0, -1.72, 0.12), 1.35);

  // The whole line goes through the operator's hands: a brass ring on a post.
  const joined = new Group();
  const line = new CatmullRomCurve3([LEFT, new Vector3(-2.3, 0.35, 0.95), new Vector3(-1.3, -0.55, 1.05), GATE, new Vector3(1.3, -0.55, 1.05), new Vector3(2.3, 0.35, 0.95), RIGHT]);
  joined.add(tube(line, 0.105, paints.cord, 140));
  show(new TorusGeometry(0.52, 0.06, 14, 48).rotateY(Math.PI / 2.6), paints.brass, GATE, joined);
  show(new CylinderGeometry(0.06, 0.09, 0.85, 20).rotateX(Math.PI / 2), paints.brass, new Vector3(0, -0.08, 0.52), joined);

  // Or the operator ends both lines.
  const split = new Group();
  TAPS.forEach((tap, i) => {
    jack(tap, split);
    const [from, side] = [[LEFT, RIGHT][i], i ? 1 : -1];
    split.add(tube(new CatmullRomCurve3([from, new Vector3(side * 2.45, 0.2, 0.9), new Vector3(side * 1.7, -1.05, 1), new Vector3(side * 0.95, -0.85, 0.85), tap]), 0.105, paints.cord, 90));
  });
  const halves = [[-1, [0.2, 0.02, 0.2, 0.02, 0.2], '48213'], [1, [0.02, 0.1, 0.22, 0.3, 0.02], '90155']].map(([side, teeth, digits]) => {
    const half = new Group();
    show(plate(teeth, side), paints.brass, null, half);
    const text = new Mesh(new PlaneGeometry(1.02, 0.34), new MeshBasicMaterial({ map: lettering(digits, { color: token('on-brass'), size: 118 }), transparent: true }));
    text.position.set(side * 0.74, 0, 0.1);
    half.add(text);
    split.add(half);
    return { half, side };
  });

  // What travels: a letter anyone can read, or a sealed capsule in two parts.
  const letter = new Group();
  const page = new MeshStandardMaterial({ map: lettering('Meet at noon', { paper: token('cream'), size: 60 }), roughness: 0.8 });
  show(new BoxGeometry(1.75, 0.58, 0.02), page, null, letter);
  const capsule = new Group();
  const shells = [-1, 1].map((side) => {
    const shell = new Group();
    const turned = (geometry) => geometry.rotateZ(Math.PI / 2);
    show(turned(new CylinderGeometry(0.25, 0.25, 0.46, 32)), paints.brass, new Vector3(side * 0.24, 0, 0), shell);
    show(new SphereGeometry(0.25, 32, 16), paints.brass, new Vector3(side * 0.47, 0, 0), shell);
    show(turned(new CylinderGeometry(0.275, 0.275, 0.07, 32)), paints.worn, new Vector3(side * 0.05, 0, 0), shell);
    show(turned(new CylinderGeometry(0.265, 0.265, 0.04, 32)), paints.worn, new Vector3(side * 0.4, 0, 0), shell);
    capsule.add(shell);
    return { shell, side };
  });
  all.add(joined, split, letter, capsule);

  // Everything for one moment of one step. At 1 it is the finished picture.
  function pose() {
    const p = ease(clamp(progress));
    joined.visible = current < 3;
    split.visible = current === 3;
    letter.visible = current === 0;
    capsule.visible = current === 1 || current === 2;
    const broken = current === 2 ? ease(clamp((progress - 0.55) / 0.45)) : 0;
    samLamp.material = broken > 0.3 ? paints.off : paints.on;
    const t = current === 2 ? 0.5 + 0.19 * ease(clamp(progress / 0.55)) : 0.1 + 0.4 * p;
    const cargo = current === 0 ? letter : capsule;
    line.getPointAt(t, cargo.position);
    const along = line.getTangentAt(t);
    cargo.position.z += current === 0 ? 0.3 + 0.35 * p : 0; // in front of the ring, to be read
    cargo.rotation.set(0, 0, Math.atan2(along.y, along.x) * (current === 0 ? 1 - p : 1));
    cargo.scale.setScalar(0.5 + 0.5 * clamp(progress * 4 + (current === 2 ? 1 : 0)));
    for (const { shell, side } of shells) {
      shell.position.set(side * 0.2 * broken, side * 0.13 * broken, 0.35 * broken);
      shell.rotation.set(0, side * 0.35 * broken, side * 0.5 * broken);
    }
    for (const { half, side } of halves) half.position.set(side * (0.95 - 0.83 * p), 0.55 + side * 0.03, 0.75);
  }

  const view = createView(canvas, options, {
    place({ width, height, camera, sun }) {
      // Everything in view, whatever the shape of the space.
      const tall = Math.max(4.7, 8 / (width / height));
      camera.userData.away = tall / 2 / Math.tan((camera.fov * Math.PI) / 360) + 0.6;
      sun.position.set(-3, 5, 7);
      Object.assign(sun.shadow.camera, { left: -4.5, right: 4.5, top: 4, bottom: -4, near: 1, far: 16 });
      sun.shadow.camera.updateProjectionMatrix();
      sun.shadow.bias = -0.0015;
      sun.shadow.normalBias = 0.02;
    },
    move({ seconds, lean, camera }) {
      progress = Math.min(1, progress + (seconds * 1000) / TRAVEL_MS);
      const goal = [-0.2, 0.06, 0.24, 0][current]; // each step from a side of its own
      turn += (goal - turn) * (1 - Math.exp(-seconds * 4));
      const angle = turn + lean.x * LEAN;
      const { away } = camera.userData;
      camera.position.set(Math.sin(angle) * away, away * (0.12 - lean.y * 0.07), Math.cos(angle) * away);
      camera.lookAt(0, -0.05, 0.2);
      pose();
      return progress < 1 || Math.abs(goal - turn) > 0.002;
    },
  });
  view.scene.add(all);
  pose();
  view.prepare();

  return {
    show: view.safely((next) => {
      if (next === current && progress === 1 && next !== 0) return;
      current = next;
      progress = 0;
      view.ask();
    }),
  };
}
