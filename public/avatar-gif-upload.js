import { inspectGif, gifURL, MAX_AVATAR_CHARS } from './avatar-gif.js';
import { parseGIF, decompressFrame, GIFEncoder, quantize, applyPalette } from './vendor/avatar-gif-codecs.js';

const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const canvas = (w,h=w) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
};
// Re-encode rather than save the original. This strips metadata, limits
// resource use, center-crops every frame, and retains the full loop timing.
export async function prepareGif(file, cancelled = () => false) {
  const buffer = await file.arrayBuffer();
  const source = inspectGif(new Uint8Array(buffer));
  if (source.duration > 20000) throw new Error('Choose a GIF with a loop of 20 seconds or less.');
  const parsed = parseGIF(buffer);
  const frames = parsed.frames.filter(f => f.image);
  if (frames.length !== source.frames) throw new Error('This GIF could not be read.');
  const full = canvas(source.width,source.height), ctx = full.getContext('2d',{willReadFrequently:true});
  const patch = canvas(1), resized = canvas(160), preview = resized.getContext('2d',{willReadFrequently:true});
  const crop = Math.min(source.width,source.height);
  const background = parsed.gct?.[parsed.lsd.backgroundColorIndex];
  const bg = background ? 'rgb(' + background.join(',') + ')' : '#fff';
  const transparentBackground = frames[0].gce?.extras.transparentColorGiven;
  if (!transparentBackground) { ctx.fillStyle = bg; ctx.fillRect(0,0,full.width,full.height); }
  let saved = null, last = null, elapsed = 0, nextSample = 0;
  const samples = [], interval = Math.max(80, source.duration / 60);
  for (let i=0; i<frames.length; i++) {
    if (cancelled()) throw new Error('Photo preparation cancelled.');
    if (i % 8 === 0) await pause();
    const frame = decompressFrame(frames[i],parsed.gct,true);
    if (last?.disposalType === 2) {
      const {left,top,width,height} = last.dims;
      ctx.clearRect(left,top,width,height);
      if (last.transparentIndex == null && !transparentBackground) { ctx.fillStyle = bg; ctx.fillRect(left,top,width,height); }
    } else if (last?.disposalType === 3 && saved) ctx.putImageData(saved,0,0);
    saved = frame.disposalType === 3 ? ctx.getImageData(0,0,full.width,full.height) : null;
    const {left,top,width,height} = frame.dims;
    patch.width = width; patch.height = height;
    patch.getContext('2d').putImageData(new ImageData(frame.patch,width,height),0,0);
    ctx.drawImage(patch,left,top);
    const end = elapsed + Math.max(20,frame.delay || 100);
    if (nextSample < end) {
      preview.fillStyle = '#fff'; preview.fillRect(0,0,160,160);
      preview.drawImage(full,(full.width-crop)/2,(full.height-crop)/2,crop,crop,0,0,160,160);
      const start = samples.length ? nextSample : 0;
      if (samples.length) samples.at(-1).delay = start - samples.at(-1).start;
      samples.push({pixels:preview.getImageData(0,0,160,160),start,delay:end-start});
      do { nextSample += interval; } while (nextSample < end);
    }
    elapsed = end;
    last = frame;
  }
  samples.at(-1).delay = elapsed - samples.at(-1).start;
  // Keep a single global palette and encode only changed pixels. Static badge
  // lettering/backgrounds cost very little in subsequent frames.
  const master = canvas(160), masterCtx = master.getContext('2d');
  for (const [size, colors, skip] of [[160,96,1],[128,80,1],[112,64,1],[96,64,1],[112,48,2],[96,48,2],[80,32,2],[80,24,3],[64,16,4]]) {
    if (cancelled()) throw new Error('Photo preparation cancelled.');
    await pause();
    const out = canvas(size), outCtx = out.getContext('2d',{willReadFrequently:true});
    const selected = samples.filter((_,i) => i % skip === 0);
    if (samples.length > 1 && selected.length < 2) selected.push(samples.at(-1));
    const rgba = selected.map(s => {
      masterCtx.putImageData(s.pixels,0,0);
      outCtx.drawImage(master,0,0,size,size);
      return outCtx.getImageData(0,0,size,size).data;
    });
    let paletteSample = new Uint8ClampedArray(Math.ceil(rgba.length/Math.max(1,Math.floor(rgba.length/8))) * size*size*4);
    let position = 0;
    for (let i=0;i<rgba.length;i+=Math.max(1,Math.floor(rgba.length/8))) {
      paletteSample.set(rgba[i],position); position += rgba[i].length;
    }
    const palette = quantize(paletteSample.subarray(0,position),colors-1);
    const transparentIndex = palette.length;
    const global = [...palette,[0,0,0]];
    const colorDepth = Math.max(2, Math.ceil(Math.log2(global.length)));
    const encoder = GIFEncoder();
    let previous = null, failed = false;
    for (let i=0;i<rgba.length;i++) {
      const indexed = applyPalette(rgba[i],palette);
      const delta = indexed.slice();
      if (previous) for (let j=0;j<delta.length;j++) if (delta[j] === previous[j]) delta[j] = transparentIndex;
      const start = Math.round(selected[i].start/10)*10;
      const end = Math.round((selected[i+1]?.start ?? elapsed)/10)*10;
      encoder.writeFrame(delta,size,size,{palette: i===0 ? global : null, colorDepth, delay:Math.max(20,end-start),
        repeat:0, transparent:!!previous, transparentIndex, dispose:1});
      previous = indexed;
      if (encoder.bytesView().length > 59980) { failed = true; break; }
      if (i % 8 === 0) { await pause(); if (cancelled()) throw new Error('Photo preparation cancelled.'); }
    }
    if (!failed) {
      encoder.finish();
      const bytes = encoder.bytes();
      const result = gifURL(bytes);
      if (result.length <= MAX_AVATAR_CHARS) {
        inspectGif(bytes,{avatar:true});
        return result;
      }
    }
  }
  throw new Error('This GIF is too detailed to fit. Try a simpler or shorter loop.');
}
