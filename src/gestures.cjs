// Convierte el gesto del trackpad o la rueda en un deslizamiento táctil, solo cuando
// la página no lo aprovecha (feeds de vídeo vertical, carruseles…). Vive en un mundo
// aislado: el sitio no puede verlo ni usarlo.
const { ipcRenderer } = require('electron');

const IDLE_MS = 180; // pausa que separa dos gestos
const COOLDOWN_MS = 450; // la inercia del trackpad no debe pasar varios vídeos
const TRIGGER_PX = 15;

let total = { x: 0, y: 0 };
let lastEvent = 0;
let lastSwipe = 0;
let lastSize = 0;
let swiped = false;

function canScroll(element, axis, direction) {
  const [scroll, client, pos, overflow] = axis === 'y'
    ? ['scrollHeight', 'clientHeight', 'scrollTop', 'overflowY']
    : ['scrollWidth', 'clientWidth', 'scrollLeft', 'overflowX'];
  const range = element[scroll] - element[client];
  if (range <= 1) return false;
  const style = getComputedStyle(element)[overflow];
  if (element === document.scrollingElement) {
    const body = document.body ? getComputedStyle(document.body)[overflow] : 'visible';
    if (/hidden|clip/.test(style === 'visible' ? body : style)) return false;
  } else if (!/auto|scroll|overlay/.test(style)) {
    return false;
  }
  return direction > 0 ? element[pos] < range - 1 : element[pos] > 1;
}

addEventListener('wheel', (event) => {
  if (!event.isTrusted || event.ctrlKey) return; // ctrl = zoom con dos dedos
  const path = event.composedPath().filter((node) => node instanceof Element);
  const axis = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? 'x' : 'y';
  const delta = axis === 'x' ? event.deltaX : event.deltaY;
  if (!delta) return;
  const direction = Math.sign(delta);
  const size = Math.abs(delta);
  const now = performance.now();

  // Gesto nuevo: hubo una pausa, o un empujón más fuerte que la inercia que quedaba.
  const push = swiped && now - lastSwipe > COOLDOWN_MS && size > 12 && size > lastSize * 1.5;
  if (now - lastEvent > IDLE_MS || push) {
    total = { x: 0, y: 0 };
    swiped = false;
  }
  lastEvent = now;
  lastSize = size;
  if (swiped || path.some((element) => canScroll(element, axis, direction))) return;

  const { clientX: x, clientY: y } = event;
  setTimeout(() => { // después de que la página decida si usa la rueda (mapas, visores…)
    if (event.defaultPrevented || swiped) return;
    total[axis] += delta;
    if (Math.abs(total[axis]) < TRIGGER_PX || performance.now() - lastSwipe < COOLDOWN_MS) return;
    swiped = true;
    lastSwipe = performance.now();
    ipcRenderer.send('swipe', { x, y, axis, direction: Math.sign(total[axis]) });
  });
}, { passive: true });
