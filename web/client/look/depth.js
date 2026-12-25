// Puts the 3D board over the flat one on the first pages, when it is worth it. The flat one is
// complete, so whatever goes wrong here only means that it stays.
const SLOW_MS = 70; // a device that takes this long for a picture is better off without

// Drawing without a graphics card keeps the whole page busy, so that not even buttons work.
// Browsers are meant to say so when asked, but not all of them do.
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

const calm = matchMedia('(prefers-reduced-motion: reduce)');

let able; // asked once
function wanted() {
  if (calm.matches || navigator.connection?.saveData || sessionStorage.getItem('flat')) return false;
  able ??= hasCard();
  return able;
}

function hasCard() {
  const context = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  if (!context) return false;
  let card = context.getParameter(context.RENDERER);
  // Some give only their own name, and the card's when asked in this older way.
  if (/^webkit/i.test(card)) card = context.getParameter(context.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? context.RENDERER);
  return !SOFTWARE.test(card);
}

// With the page itself first: 3D only once nothing else is waiting.
const whenIdle = () => new Promise((resolve) => {
  if (globalThis.requestIdleCallback) requestIdleCallback(resolve, { timeout: 2000 });
  else setTimeout(resolve, 300);
});

// Not before the person gets close to it.
const whenNear = (element) => new Promise((resolve) => {
  const sight = new IntersectionObserver(([{ isIntersecting }]) => {
    if (!isIntersecting) return;
    sight.disconnect();
    resolve();
  }, { rootMargin: '400px' });
  sight.observe(element);
});

// One board at a time: getting one ready is the most work the page ever does.
let turn = Promise.resolve();
const boards = new Set(); // for each one there is, what brings its drawing back

// host gets a canvas and the class "deep", which hides the flat drawing (style.css).
// make(three-dimensional code, canvas, options) builds the scene.
export async function addDepth(host, make) {
  if (!wanted()) return;
  await whenNear(host.querySelector('svg')); // on a phone with chats, there is no drawing to replace
  const before = turn;
  let done;
  turn = new Promise((resolve) => { done = resolve; });
  await before;
  await whenIdle();
  await build(host, make).catch(() => {});
  done();
}

// Settles once the board is there, or is known not to come.
async function build(host, make) {
  if (!wanted()) return; // another board may have turned out to be too slow
  const code = await import('./scene.js');
  if (!wanted()) return; // that took a while
  const canvas = document.createElement('canvas');
  canvas.className = 'depth';
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  await new Promise((resolve) => {
    let dispose = () => {};
    const flat = () => {
      boards.delete(flat);
      host.classList.remove('deep');
      canvas.remove();
      dispose();
      resolve();
    };
    boards.add(flat);
    const tooLong = setTimeout(flat, 15_000);
    calm.addEventListener('change', flat, { once: true });
    try {
      make(code, canvas, {
        slowMs: SLOW_MS,
        onMade: (work) => { dispose = work; },
        onFail: flat,
        onSlow() {
          sessionStorage.setItem('flat', 'slow');
          for (const each of boards) each();
        },
        onReady() {
          clearTimeout(tooLong);
          host.classList.add('deep');
          resolve();
        },
      });
    } catch {
      flat();
    }
  });
}
