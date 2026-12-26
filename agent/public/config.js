const protocol = window.location.protocol === 'file:' ? 'http:' : window.location.protocol;
const hostname = window.location.hostname || 'localhost';
window.TWIGGY_CONFIG = {
  apiUrl: `${protocol}//${hostname}:3000/api`,
};
