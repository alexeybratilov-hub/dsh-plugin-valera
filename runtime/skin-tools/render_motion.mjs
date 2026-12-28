#!/usr/bin/env node
// Render animated Telegram stickers (TGS Lottie / WebM VP9-alpha) to PNG frames
// with the Edge/Chromium that is already present on this machine (Playwright).
// Usage: node render_motion.mjs <jobs.json>
// jobs.json: { jobs: [{ id, kind: 'tgs'|'webm', src, framesDir }] }
// Prints one JSON object to stdout: { ok, jobs: [{ id, ok, frames, fps, width, height, durationMs, error? }] }
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import http from 'node:http';
import os from 'node:os';

const here = path.dirname(fileURLToPath(import.meta.url));
const LOTTIE = path.join(here, 'lottie.min.js');
const SIZE = 512;
const FPS = 15;
const MAX_FRAMES = 90;
const MAX_MS = 5000;

function loadJobs(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).jobs || [];
}
function saveFrames(dir, dataUrls) {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (/^frame-\d+\.png$/.test(f)) fs.unlinkSync(path.join(dir, f));
  let n = 0;
  for (const url of dataUrls) {
    const b64 = String(url).split(',')[1];
    if (!b64) continue;
    fs.writeFileSync(path.join(dir, 'frame-' + String(n).padStart(4, '0') + '.png'), Buffer.from(b64, 'base64'));
    n += 1;
  }
  return n;
}
async function renderTgs(page, job) {
  const raw = fs.readFileSync(job.src);
  const json = raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
  const animationData = JSON.parse(json.toString('utf8'));
  await page.setContent('<!doctype html><html><body style="margin:0;background:transparent"><div id="stage" style="width:512px;height:512px"></div><canvas id="out" width="512" height="512"></canvas></body></html>');
  await page.addScriptTag({ path: LOTTIE });
  const res = await page.evaluate(async ({ animationData, size, fps, maxFrames, maxMs }) => {
    const stage = document.getElementById('stage');
    const out = document.getElementById('out');
    const anim = lottie.loadAnimation({ container: stage, renderer: 'canvas', loop: false, autoplay: false, animationData });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Lottie load timeout')), 8000);
      anim.addEventListener('DOMLoaded', () => { clearTimeout(t); resolve(); });
    });
    const src = stage.querySelector('canvas');
    const w = src ? src.width : 0, h = src ? src.height : 0;
    if (!w || !h) return { error: 'no lottie canvas' };
    const totalMs = Math.min(maxMs, Math.max(1, anim.totalFrames / anim.frameRate * 1000));
    const n = Math.max(2, Math.min(maxFrames, Math.round(totalMs / 1000 * fps)));
    const ctx = out.getContext('2d');
    const urls = [];
    for (let i = 0; i < n; i += 1) {
      const p = i / n;
      anim.goToAndStop(Math.min(anim.totalFrames - 1, p * anim.totalFrames), true);
      ctx.clearRect(0, 0, size, size);
      const s = Math.min(size / w, size / h);
      ctx.drawImage(src, (size - w * s) / 2, (size - h * s) / 2, w * s, h * s);
      urls.push(out.toDataURL('image/png'));
    }
    anim.destroy();
    return { frames: urls, width: w, height: h, originalDurationMs: Math.round(anim.totalFrames / anim.frameRate * 1000), durationMs: Math.round(totalMs) };
  }, { animationData, size: SIZE, fps: FPS, maxFrames: MAX_FRAMES, maxMs: MAX_MS });
  if (res.error) throw new Error(res.error);
  const count = saveFrames(job.framesDir, res.frames);
  return { frames: count, fps: FPS, width: SIZE, height: SIZE, durationMs: res.durationMs };
}
let localServer = null;
let localBase = '';
let servedWebm = '';
async function startLocalServer() {
  if (localServer) return;
  localServer = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/player') {
      const srcUrl = '/file';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body style="margin:0;background:transparent">' +
        '<video id="v" src="' + srcUrl + '" muted playsinline preload="auto" style="display:none"></video>' +
        '<canvas id="out" width="512" height="512"></canvas></body></html>');
      return;
    }
    if (u.pathname === '/file') {
      try {
        const p = servedWebm;
        if (!p || !fs.existsSync(p)) throw new Error('missing');
        res.writeHead(200, { 'Content-Type': 'video/webm', 'Cache-Control': 'no-store' });
        fs.createReadStream(p).pipe(res);
      } catch { res.writeHead(404); res.end('missing'); }
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  await new Promise((resolve) => localServer.listen(0, '127.0.0.1', resolve));
  localBase = 'http://127.0.0.1:' + localServer.address().port;
}
async function renderWebm(page, job) {
  await startLocalServer();
  // Копируем во временный файл с коротким ASCII-путём: Edge на Windows иногда не открывает видео по длинному пути с юникодом.
  const shortSrc = path.join(os.tmpdir(), 'valera-skin-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.webm');
  fs.copyFileSync(job.src, shortSrc);
  try {
  servedWebm = shortSrc;
  await page.goto(localBase + '/player', { waitUntil: 'load' });
  const meta = await page.evaluate(async () => {
    const v = document.getElementById('v');
    if (v.readyState < 1) await new Promise((res, rej) => { v.addEventListener('loadedmetadata', res, { once: true }); setTimeout(() => rej(new Error('video metadata timeout')), 8000); });
    try { v.currentTime = 0.0001; } catch {}
    return { width: v.videoWidth, height: v.videoHeight, duration: v.duration };
  });
  if (!meta.width || !meta.height) throw new Error('video metadata unavailable');
  const durMs = Number.isFinite(meta.duration) ? Math.min(MAX_MS, Math.max(1, meta.duration * 1000)) : MAX_MS;
  const n = Math.max(2, Math.min(MAX_FRAMES, Math.round(durMs / 1000 * FPS)));
  const urls = [];
  for (let i = 0; i < n; i += 1) {
    const t = Math.min(Math.max(0, (meta.duration || durMs / 1000) - 0.001), (i / n) * durMs / 1000);
    const url = await page.evaluate(async ({ t, size }) => {
      const v = document.getElementById('v');
      const out = document.getElementById('out');
      await new Promise((res, rej) => {
        if (Math.abs(v.currentTime - t) < 0.0005 && v.readyState >= 2) { res(); return; }
        const on = () => { cleanup(); res(); };
        const onErr = () => { cleanup(); rej(new Error('seek error')); };
        const cleanup = () => { v.removeEventListener('seeked', on); v.removeEventListener('error', onErr); };
        v.addEventListener('seeked', on, { once: true });
        v.addEventListener('error', onErr, { once: true });
        try { v.currentTime = t; } catch (e) { cleanup(); rej(e); }
        setTimeout(() => { if (v.readyState >= 2) { cleanup(); res(); } }, 2500);
      });
      const ctx = out.getContext('2d');
      ctx.clearRect(0, 0, size, size);
      const s = Math.min(size / v.videoWidth, size / v.videoHeight);
      const w = v.videoWidth * s, h = v.videoHeight * s;
      ctx.drawImage(v, (size - w) / 2, (size - h) / 2, w, h);
      return out.toDataURL('image/png');
    }, { t, size: SIZE });
    urls.push(url);
  }
  const count = saveFrames(job.framesDir, urls);
  return { frames: count, fps: FPS, width: SIZE, height: SIZE, durationMs: Math.round(durMs) };
  } finally { servedWebm = ''; try { fs.unlinkSync(shortSrc); } catch {} }
}

async function main() {
  const jobs = loadJobs(process.argv[2]);
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
  } catch (e) {
    try { browser = await chromium.launch({ executablePath: process.env.VALERA_EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: true }); }
    catch (e2) { console.log(JSON.stringify({ ok: false, error: 'Edge/Playwright недоступен: ' + String(e2).slice(0, 200) })); process.exit(1); }
  }
  const results = [];
  for (const job of jobs) {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
    try {
      if (job.kind === 'tgs') results.push({ id: job.id, ok: true, ...(await renderTgs(page, job)) });
      else if (job.kind === 'webm') results.push({ id: job.id, ok: true, ...(await renderWebm(page, job)) });
      else results.push({ id: job.id, ok: false, error: 'unsupported motion kind' });
    } catch (e) {
      results.push({ id: job.id, ok: false, error: String(e && e.message || e).slice(0, 300) });
    } finally { await page.close().catch(() => {}); }
  }
  await browser.close().catch(() => {});
  try { localServer && localServer.close(); } catch {}
  console.log(JSON.stringify({ ok: true, jobs: results }));
}
main().catch((e) => { console.log(JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 500) })); process.exit(1); });
