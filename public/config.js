const isFile = window.location.protocol === 'file:';
const protocol = isFile ? 'http:' : window.location.protocol;
const hostname = window.location.hostname || 'localhost';
window.TWIGGY_CONFIG = {
  apiUrl: isFile ? `${protocol}//${hostname}:3000/api` : `${window.location.origin}/api`,
};
