#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseArgs } = require('node:util');
const { execFileSync, spawnSync } = require('node:child_process');

const help = [
  'node scripts/mosaic.cjs --tiles DIR --target PHOTO --out NEW_DIR',
  '  --tiles PATH          repeat for folders and individual files',
  '  --match TEXT          literal substring in file name, ignoring case',
  '  --focus x,y,rx,ry[,s] ellipse on final canvas, all values 0..1, repeatable',
  '  --ratio W:H           centered crop, default follows target',
  '  --long-edge PX        default 12800, use 1800 for a quick proof',
  '  --rotate FILE.json    map selected relative names to 90, 180 or 270 degrees clockwise',
  '  --count               show selection counts without rendering',
  '  --help                show this summary'
].join('\n');
if (process.argv.length === 2 || process.argv.includes('--help')) {
  console.log(help);
  process.exit(0);
}

// Prefer the project dependency. A desktop installation may already supply both modules.
function loadSharp() {
  const base = path.join(os.homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'node');
  const bundled = path.join(base, 'node_modules', 'sharp');
  const runtime = path.join(base, 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major > 20 || (major === 20 && minor >= 9)) {
    try { return require('sharp'); } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e;
    }
    if (fs.existsSync(bundled)) {
      try { return require(bundled); } catch (e) {
        if (process.execPath === runtime) throw e;
      }
    }
  }
  if (fs.existsSync(runtime) && fs.existsSync(bundled) && !process.env.MOSAIC_KEEPER_RELAUNCH) {
    const child = spawnSync(runtime, [__filename, ...process.argv.slice(2)], {
      stdio: 'inherit', env: { ...process.env, MOSAIC_KEEPER_RELAUNCH: '1' }
    });
    if (child.error) throw child.error;
    process.exit(child.status ?? 1);
  }
  throw Error('Use Node.js 20.9+ and run npm install in the mosaic-keeper folder.');
}

const imageExt = /\.(?:jpe?g|jfif|png|webp|heic|heif|avif|tiff?|gif)$/i;
const text = { type: 'string' };
const repeat = { ...text, multiple: true, default: [] };
function readOptions() {
  const { values: o } = parseArgs({ options: {
    tiles: repeat, target: text, out: text, match: text, rotate: text, ratio: text,
    focus: repeat, count: { type: 'boolean' }, 'long-edge': text
  } });
  o.tiles ??= [];
  o.focus ??= [];
  if (!o.tiles.length || (!o.count && (!o.out || !o.target))) throw Error(help);
  o.edge = Number(o['long-edge'] ?? 12800);
  if (!Number.isInteger(o.edge) || o.edge < 256 || o.edge > 16384)
    throw Error('Choose a long edge between 256 and 16384 pixels.');
  if (o.ratio) {
    const parts = o.ratio.split(':').map(Number);
    if (parts.length !== 2 || !parts.every(v => Number.isFinite(v) && v > 0))
      throw Error('Use a positive width:height pair such as 9:16.');
    o.ratio = parts[0] / parts[1];
  }
  o.focus = o.focus.map(s => {
    const fields = s.split(',');
    const v = fields.map(Number);
    if (![4,5].includes(v.length) || fields.some(x => !x.trim()) ||
        !v.every(n => n >= 0 && n <= 1) || !v[2] || !v[3])
      throw Error('Invalid focus ellipse: ' + s);
    if (v.length === 4) v.push(1);
    return v;
  });
  if (o.out && fs.existsSync(o.out)) throw Error('Choose a new output directory: ' + o.out);
  if (o.target) o.target = fs.realpathSync(o.target);
  return o;
}

function select(o) {
  const seen = new Set(), tiles = [], ignored = new Set();
  const filter = (o.match || '').normalize('NFC').toLowerCase();
  function walk(file, label, explicit = false) {
    if (fs.statSync(file).isDirectory()) {
      if (fs.existsSync(path.join(file, '.mosaic-keeper-output'))) return;
      const entries = fs.readdirSync(file, {withFileTypes:true}).sort((a,b) =>
        a.name.localeCompare(b.name, 'en', {numeric:true}) || (a.name < b.name ? -1 : 1));
      for (const e of entries) {
        if (e.name.startsWith('.') || e.isSymbolicLink() || !(e.isDirectory() || e.isFile())) continue;
        walk(path.join(file,e.name), label ? label+'/'+e.name : e.name);
      }
      return;
    }
    if (seen.has(file) || file === o.target) return;
    if (!imageExt.test(file)) {
      if (explicit) throw Error('Unsupported tile: ' + label);
      ignored.add(path.extname(file).toLowerCase() || '(no suffix)');
      return;
    }
    if (!path.basename(file).normalize('NFC').toLowerCase().includes(filter)) return;
    seen.add(file);
    tiles.push({file, name:label.normalize('NFC'), rotation:0});
  }
  o.tiles.forEach((root,i) => {
    const file = fs.realpathSync(root);
    const prefix = o.tiles.length > 1 ? String(i+1) : '';
    const label = fs.statSync(file).isDirectory() ? prefix : [prefix,path.basename(file)].filter(Boolean).join('/');
    walk(file,label,true);
  });
  if (!tiles.length) throw Error('No supported tiles match the selection.');
  if (new Set(tiles.map(t=>t.name)).size !== tiles.length) throw Error('Ambiguous normalized file names.');
  if (o.rotate) {
    const turns = JSON.parse(fs.readFileSync(o.rotate,'utf8'));
    for (const [key,angle] of Object.entries(turns)) {
      const t = tiles.find(item=>item.name===key.normalize('NFC'));
      if (!t || ![0,90,180,270].includes(angle)) throw Error('Unknown name or rotation: '+key);
      t.rotation = angle;
    }
  }
  if (ignored.size) console.error('Other extensions skipped:', [...ignored].join(', '));
  return tiles;
}

// Only attempt the system HEIC decoder when the native library cannot read the input.
async function raster(sharp,file,bounds,turn=0) {
  async function decode(src) {
    let im = sharp(src,{failOn:'error'}).autoOrient();
    if (turn) im = im.rotate(turn);
    if (bounds) im = im.resize(bounds);
    return im.flatten({background:'#101318'}).toColourspace('srgb').removeAlpha()
      .raw().toBuffer({resolveWithObject:true});
  }
  try { return await decode(file); }
  catch (e) {
    if (process.platform !== 'darwin' || !/\.hei[cf]$/i.test(file)) throw Error(path.basename(file)+': '+e.message);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(),'mosaic-keeper-'));
    const png = path.join(temp,'decoded.png');
    try {
      execFileSync('/usr/bin/sips',['-s','format','png',file,'--out',png],{stdio:'pipe'});
      return await decode(png);
    } finally {
      fs.rmSync(temp,{recursive:true,force:true});
    }
  }
}

async function run() {
  const opts = readOptions();
  const sharp = opts.count ? null : loadSharp();
  const tiles = select(opts);
  console.log('Selected files:',tiles.length);
  if (opts.count) return;
  const { describe, arrange, render } = require('./poster.cjs');
  sharp.cache(false);
  sharp.concurrency(3);
  const source = await raster(sharp,opts.target);
  const aspect = opts.ratio || source.info.width / source.info.height;
  const width = Math.round(opts.edge * Math.min(1,aspect));
  const height = Math.round(opts.edge * Math.min(1,1/aspect));
  if (Math.min(width,height) < 16 || !Number.isFinite(width+height))
    throw Error('Ratio too extreme for chosen size.');
  const cache = new Map();
  for (const t of tiles) {
    t.hash = crypto.createHash('sha256').update(fs.readFileSync(t.file)).digest('hex');
    const key = t.hash+'-'+t.rotation;
    if (!cache.has(key)) {
      const thumb = await raster(sharp,t.file,{width:112,height:112,fit:'inside'},t.rotation);
      cache.set(key,{aspect:thumb.info.width/thumb.info.height,ft:describe(thumb)});
    }
    Object.assign(t,cache.get(key));
  }
  const frame = sharp(source.data,{raw:source.info}).resize(width,height,{fit:'cover',position:'centre'});
  const photo = await frame.raw().toBuffer({resolveWithObject:true});
  const placements = arrange(tiles,photo);
  const raw = await render(placements,photo,opts.focus,(tile,bounds)=>raster(sharp,tile.file,bounds,tile.rotation));
  const mapped = placements.map(({x,y,w,h,tile})=>({file:tile.name,x,y,width:w,height:h,rotation:tile.rotation}));
  const assigned = new Set(mapped.map(g=>g.file));
  if (mapped.length !== tiles.length || !tiles.every(t=>assigned.has(t.name))) throw Error('Coverage mismatch.');
  const report = {width,height,selected:tiles.length,placed:mapped.length,
    distinctFileContents:new Set(tiles.map(t=>t.hash)).size,focus:opts.focus,tiles:mapped};
  const out = path.resolve(opts.out), parent = path.dirname(out);
  fs.mkdirSync(parent,{recursive:true});
  const tmp = fs.mkdtempSync(path.join(parent,'.mosaic-keeper-'));
  try {
    fs.writeFileSync(path.join(tmp,'.mosaic-keeper-output'),'1\n');
    const image = sharp(raw,{raw:{width,height,channels:3}});
    await image.clone().withIccProfile('srgb').withMetadata({density:300})
      .jpeg({quality:96,chromaSubsampling:'4:4:4'}).toFile(path.join(tmp,'poster.jpg'));
    await image.clone().resize({width:3072,height:3072,fit:'inside',withoutEnlargement:true})
      .withIccProfile('srgb').jpeg({quality:93,chromaSubsampling:'4:4:4'}).toFile(path.join(tmp,'preview.jpg'));
    fs.writeFileSync(path.join(tmp,'placements.json'),JSON.stringify(report,null,2)+'\n');
    if(fs.existsSync(out)) throw Error('Destination already exists.');
    fs.renameSync(tmp,out);
  } finally {
    if(fs.existsSync(tmp)) fs.rmSync(tmp,{recursive:true,force:true});
  }
  console.log('Placed '+mapped.length+' files once each. '+width+' x '+height+' px. '+out);
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
