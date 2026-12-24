// Shared, bounded GIF inspection: used before decoding uploads and again
// by the Worker before storing/serving them. Never trust a file extension.
export const GIF_PREFIX = 'data:image/gif;base64,';
export const MAX_AVATAR_CHARS = 80000;
export function inspectGif(bytes, { avatar = false } = {}) {
  const n = bytes.length;
  const fail = () => { throw new Error('Invalid or oversized GIF.'); };
  if (n < 14 || !/^GIF8[79]a$/.test(String.fromCharCode(...bytes.subarray(0, 6)))) fail();
  const u16 = p => bytes[p] + bytes[p+1] * 256;
  const width = u16(6), height = u16(8), limit = avatar ? 256 : 2048;
  if (!width || !height || width > limit || height > limit || (avatar && width !== height)) fail();
  let p = 13, firstEnd = 0, frames = 0, pixels = 0, duration = 0, delay = 100;
  const globalColors = bytes[10] & 128 ? 2 << (bytes[10] & 7) : 0;
  p += globalColors * 3;
  function blocks() {
    while (p < n) {
      const size = bytes[p++];
      if (!size) return;
      p += size;
      if (p > n) fail();
    }
    fail();
  }
  while (p < n) {
    const tag = bytes[p++];
    if (tag === 0x3b) {
      if (!frames || p !== n) fail();
      return { width, height, firstEnd, frames, duration };
    }
    if (tag === 0x21) {
      const kind = bytes[p++];
      if (kind === 0xf9) {
        if (p + 6 > n || bytes[p] !== 4 || bytes[p+5] !== 0 || ((bytes[p+1] >> 2) & 7) > 3) fail();
        delay = Math.max(20, u16(p+2)*10 || 100);
        p += 6;
      } else if (kind === 0xff) {
        if (p + 12 > n || bytes[p] !== 11) fail();
        const name = String.fromCharCode(...bytes.subarray(p+1,p+12));
        p += 12;
        if (avatar && (name !== 'NETSCAPE2.0' || bytes[p] !== 3 || bytes[p+1] !== 1 || bytes[p+4] !== 0)) fail();
        blocks();
      } else if (!avatar && kind === 0xfe) blocks();
      else fail();
      continue;
    }
    if (tag !== 0x2c || p + 9 > n) fail();
    const x = u16(p), y = u16(p+2), w = u16(p+4), h = u16(p+6), packed = bytes[p+8];
    if (!w || !h || x+w > width || y+h > height || (avatar && (x || y || w !== width || h !== height))) fail();
    p += 9;
    const localColors = packed & 128 ? 2 << (packed & 7) : 0;
    if (!globalColors && !localColors) fail();
    p += localColors*3;
    if (p >= n || bytes[p] < 2 || bytes[p] > 8) fail();
    p++;
    if (!bytes[p]) fail();
    blocks();
    frames++;
    pixels += w*h;
    duration += delay;
    delay = 100;
    if (frames > (avatar ? 80 : 300) || pixels > (avatar ? 80*256*256 : 100000000) || duration > (avatar ? 20000 : 120000)) fail();
    if (frames === 1) firstEnd = p;
  }
  fail();
}
export function gifBytes(url) {
  if (typeof url !== 'string' || !url.startsWith(GIF_PREFIX) || url.length > MAX_AVATAR_CHARS) return null;
  const payload = url.slice(GIF_PREFIX.length);
  if (!payload || payload.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return null;
  try {
    const bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
    inspectGif(bytes, { avatar: true });
    return bytes;
  } catch { return null; }
}
export function gifURL(bytes) {
  // Keep argument sizes bounded when serializing to base64.
  let binary = '';
  for (let p = 0; p < bytes.length; p += 8192) binary += String.fromCharCode(...bytes.subarray(p,p+8192));
  return GIF_PREFIX + btoa(binary);
}
export function stillGif(bytes) {
  const { firstEnd } = inspectGif(bytes, { avatar: true });
  const still = new Uint8Array(firstEnd+1);
  still.set(bytes.subarray(0,firstEnd));
  still[firstEnd] = 0x3b;
  return still;
}
