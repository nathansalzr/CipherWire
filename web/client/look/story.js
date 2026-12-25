// "How it keeps the operator out", on the start page: four steps and one picture that follows
// them. The encrypted lines are no drawing. This browser makes them when the page is opened.

// Encrypts a text and opens it again, then changes one byte and tries to open that. The chat itself uses the same
// cipher, inside a handshake (client/crypto/noise.js). This is only the sample.
export async function sealExample(text) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const how = { name: 'AES-GCM', iv: crypto.getRandomValues(new Uint8Array(12)) };
  const sealed = new Uint8Array(await crypto.subtle.encrypt(how, key, new TextEncoder().encode(text)));
  const opened = new TextDecoder().decode(await crypto.subtle.decrypt(how, key, sealed));
  const altered = sealed.slice();
  const at = 5;
  altered[at] ^= 1;
  const refused = await crypto.subtle.decrypt(how, key, altered).then(() => false, () => true);
  return { sealed: [...sealed], altered: [...altered], at, works: opened === text && refused };
}

const hex = (bytes) => bytes.map((byte) => byte.toString(16).padStart(2, '0')).join(' ');

// onStep(n) is told which of the steps is being read: 0 to 3.
export async function createStory(section, onStep = () => {}) {
  const stage = section.querySelector('.stage');
  const steps = [...section.querySelectorAll('.steps > li')];
  const show = (n) => {
    stage.dataset.step = n;
    onStep(n);
  };
  // A step counts from when it crosses a line in the middle of where the words are. On small
  // screens the picture takes the upper third.
  const small = matchMedia('(max-width: 50rem)');
  let line;
  const watch = () => {
    line?.disconnect();
    line = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) if (isIntersecting) show(steps.indexOf(target));
    }, { rootMargin: small.matches ? '-68% 0px -31% 0px' : '-55% 0px -44% 0px' });
    for (const step of steps) line.observe(step);
  };
  small.addEventListener('change', watch);
  watch();
  show(0);

  const { sealed, altered, at, works } = await sealExample('Meet at noon');
  if (!works) throw new Error('This browser does not encrypt as it should');
  section.querySelector('#sealed').textContent = hex(sealed);
  const changed = document.createElement('mark');
  changed.textContent = hex([altered[at]]);
  section.querySelector('#altered').replaceChildren(`${hex(altered.slice(0, at))} `, changed, ` ${hex(altered.slice(at + 1))}`);
}
