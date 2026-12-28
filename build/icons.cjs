// Genera los iconos: NODE_PATH=$(npm root -g) node build/icons.cjs (necesita Playwright).
const path = require('node:path');
const { chromium } = require('playwright');

const icon = ({ back, screen, camera, tiles }) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${back[0]}"/><stop offset="1" stop-color="${back[1]}"/></linearGradient>
    <linearGradient id="s" x1="0" y1="0" x2=".5" y2="1"><stop stop-color="${screen[0]}"/><stop offset="1" stop-color="${screen[1]}"/></linearGradient>
    <clipPath id="c"><rect x="100" y="100" width="824" height="824" rx="186"/></clipPath>
  </defs>
  <g clip-path="url(#c)">
    <rect x="100" y="100" width="824" height="824" fill="url(#b)"/>
    <rect x="178" y="236" width="668" height="700" rx="44" fill="#fff" opacity=".16"/>
    <path d="M178 330V280a44 44 0 0 1 44-44h580a44 44 0 0 1 44 44v50z" fill="#fff" opacity=".3"/>
    <circle cx="232" cy="283" r="17" fill="#ff5f57"/><circle cx="284" cy="283" r="17" fill="#febc2e"/><circle cx="336" cy="283" r="17" fill="#28c840"/>
  </g>
  <rect x="352" y="176" width="320" height="672" rx="68" fill="#101318"/>
  <rect x="370" y="194" width="284" height="636" rx="52" fill="url(#s)"/>
  ${camera}
  ${tiles.map((fill, i) => `<rect x="${404 + (i % 3) * 77}" y="${330 + Math.floor(i / 3) * 84}" width="62" height="62" rx="17" fill="${fill}"/>`).join('')}
  <path d="M478 664v92l78-46z" fill="#fff" stroke="#fff" stroke-width="16" stroke-linejoin="round"/>
</svg>`;

const icons = {
  ios: icon({
    back: ['#3a4660', '#161c2b'], screen: ['#2f7df0', '#7fd6e8'],
    camera: '<rect x="464" y="214" width="96" height="28" rx="14" fill="#101318"/>',
    tiles: ['#fff', '#ffd84d', '#ff6b5e', '#8ff0b0', '#fff', '#c9b6ff'],
  }),
  android: icon({
    back: ['#1f5f49', '#0b2a22'], screen: ['#2fbf71', '#c9f26b'],
    camera: '<circle cx="512" cy="228" r="14" fill="#101318"/>',
    tiles: ['#fff', '#12382c', '#fff', '#12382c', '#fff', '#12382c'],
  }),
};

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  for (const [name, svg] of Object.entries(icons)) {
    await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
    await page.screenshot({ path: path.join(__dirname, `${name}.png`), omitBackground: true });
  }
  await browser.close();
})();
