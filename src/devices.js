// Medidas en puntos CSS. Safari congela la versión del sistema en el user agent.
const userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

export const DEVICES = {
  'iphone-17-pro': { name: 'iPhone 17 Pro', width: 402, height: 874, dpr: 3, userAgent },
  'iphone-17-pro-max': { name: 'iPhone 17 Pro Max', width: 440, height: 956, dpr: 3, userAgent },
  'iphone-16': { name: 'iPhone 16', width: 393, height: 852, dpr: 3, userAgent },
  'iphone-16e': { name: 'iPhone 16e', width: 390, height: 844, dpr: 3, userAgent },
};
export const DEFAULT_DEVICE = 'iphone-17-pro';
