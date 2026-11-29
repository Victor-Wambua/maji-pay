/**
 * Draws the app icons and the social preview from HTML with the system fonts, using the browser Playwright drives.
 * Run: `npm run assets`. Output: public/icons/*.png and docs/social-preview.png (1280x640, under 400 KB).
 */
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { chromium } from '@playwright/test';

const launchOptions = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
mkdirSync('public/icons', { recursive: true });
mkdirSync('docs', { recursive: true });

const BLUE = '#0a5c8f';
const mark = (
  size: number,
  pad: number,
  bg: string,
) => `<!doctype html><meta charset="utf-8"><body style="margin:0;width:${size}px;height:${size}px;background:${bg};display:grid;place-items:center">
<svg width="${size - pad * 2}" height="${size - pad * 2}" viewBox="0 0 64 64"><path d="M32 8C22 22 15 31 15 40a17 17 0 0 0 34 0c0-9-7-18-17-32z" fill="none" stroke="#f2f5f6" stroke-width="5" stroke-linejoin="round"/><path d="M24 42a8 8 0 0 0 8 8" fill="none" stroke="#f2f5f6" stroke-width="5" stroke-linecap="round"/></svg></body>`;

const social = `<!doctype html><meta charset="utf-8"><body style="margin:0;width:1280px;height:640px;background:#f2f5f6;color:#14191c;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;display:grid;grid-template-columns:1fr 540px;gap:48px;padding:64px 72px;box-sizing:border-box">
<div style="display:flex;flex-direction:column;justify-content:space-between">
  <div>
    <div style="font:700 28px 'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif;letter-spacing:.01em;color:${BLUE}">Maji.Pay</div>
    <h1 style="font:600 62px/1.08 'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif;margin:28px 0 0;max-width:640px">From the meter to the M-Pesa receipt.</h1>
    <p style="font-size:26px;line-height:1.4;margin:26px 0 0;color:#46535a;max-width:600px">Meter readings become tiered bills, paid by prompt, with the water that was never billed on the dashboard.</p>
  </div>
  <div style="font-size:22px;color:#46535a">Demo with sample data &middot; SQLite runs in the browser</div>
</div>
<div style="align-self:center;background:#fcfdfd;border:1px solid #76868e;padding:28px 30px">
  <div style="font:600 20px 'Iowan Old Style',Georgia,serif;border-bottom:2px solid #14191c;padding-bottom:10px;margin-bottom:6px">Bill &middot; KJ-0103 &middot; November</div>
  <table style="border-collapse:collapse;width:100%;font-size:21px;font-variant-numeric:tabular-nums">
    <tr style="color:#46535a;font-size:16px"><td style="padding:10px 0">Charge</td><td>m&sup3;</td><td style="text-align:right">KES</td></tr>
    <tr style="border-top:1px solid #c9d4d8"><td style="padding:14px 0">Standing charge</td><td></td><td style="text-align:right">120</td></tr>
    <tr style="border-top:1px solid #c9d4d8"><td style="padding:14px 0">First 6 m&sup3; at 40</td><td>6</td><td style="text-align:right">240</td></tr>
    <tr style="border-top:1px solid #c9d4d8"><td style="padding:14px 0">7 to 20 m&sup3; at 80</td><td>3</td><td style="text-align:right">240</td></tr>
  </table>
  <div style="margin-top:16px;border-top:2px solid #14191c;padding-top:12px;display:flex;justify-content:space-between;font-size:19px"><span>Water not billed this month</span><span style="font-weight:700;color:${BLUE}">28.9 %</span></div>
</div></body>`;

const browser = await chromium.launch(launchOptions);
const shoot = async (html: string, w: number, h: number, file: string) => {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await page.setContent(html);
  const buf = await page.screenshot({ type: 'png' });
  writeFileSync(file, buf);
  await page.close();
  console.log(file, Math.round(statSync(file).size / 1024), 'KB');
};
await shoot(mark(192, 28, BLUE), 192, 192, 'public/icons/icon-192.png');
await shoot(mark(512, 76, BLUE), 512, 512, 'public/icons/icon-512.png');
await shoot(mark(512, 140, BLUE), 512, 512, 'public/icons/icon-maskable-512.png');
await shoot(social, 1280, 640, 'docs/social-preview.png');
await browser.close();
