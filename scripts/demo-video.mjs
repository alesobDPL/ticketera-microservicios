// Graba la demo real y la convierte en los dos GIF del README.
// Uso: pnpm demo:video, con la pila de compose arriba y ffmpeg instalado.
// Cada corrida entra como 2 invitados nuevos (límite: 5 cada 10 minutos).
import { spawnSync } from 'node:child_process';
import { rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const WEB_DIR = fileURLToPath(new URL('../apps/web/', import.meta.url));
const OUTPUT_DIR = fileURLToPath(new URL('../apps/web/.next/playwright-video/', import.meta.url));
const LOGIN_URL = 'http://localhost:3000/login';
const HTTP_TIMEOUT_MS = 10_000;
const SCENES = ['compra', 'pago-tardio'];
const MAX_GIF_BYTES = 5 * 1024 * 1024;
// El ruido de compresión del WebM deja los GIF en unos 10 MB. Para no pasar de 5 MB se quitan los
// cuadros repetidos (mpdecimate) y se reduce a 960 px de ancho y 64 colores.
// final_delay repone la pausa del último cuadro, que mpdecimate se lleva.
const GIF_FILTER = 'fps=8,mpdecimate,scale=960:-1:flags=lanczos,split[frames][copy];'
  + '[frames]palettegen=max_colors=64[palette];[copy][palette]paletteuse=dither=none:diff_mode=rectangle';
const FINAL_DELAY_CS = '250';

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return { ok: !result.error && result.status === 0, output: result.stdout ?? '' };
}

function findPlaywright() {
  try {
    return createRequire(`${WEB_DIR}package.json`).resolve('@playwright/test/cli');
  } catch {
    return null;
  }
}

async function findWebProblem() {
  try {
    const response = await fetch(LOGIN_URL, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
    return response.ok ? null : `${LOGIN_URL} responde ${response.status}`;
  } catch {
    return `${LOGIN_URL} no responde`;
  }
}

async function findMissing(playwright) {
  const missing = [];
  const encoders = capture('ffmpeg', ['-hide_banner', '-encoders']);
  if (!encoders.ok) missing.push('ffmpeg: instálalo y déjalo en el PATH.');
  else if (!/^\s*V\S*\s+gif\s/m.test(encoders.output)) missing.push('El codificador "gif" en ffmpeg.');
  if (!capture('ffprobe', ['-version']).ok) missing.push('ffprobe (viene con ffmpeg): déjalo en el PATH.');
  if (!playwright) missing.push('Las dependencias del proyecto: corre "pnpm install --frozen-lockfile".');
  const web = await findWebProblem();
  if (web) missing.push(`La web (${web}): levanta la pila con "docker compose up --build --wait".`);
  return missing;
}

function toGif(scene) {
  const gif = `${OUTPUT_DIR}${scene}.gif`;
  const converted = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-i', `${OUTPUT_DIR}${scene}.webm`, '-vf', GIF_FILTER,
    '-loop', '0', '-final_delay', FINAL_DELAY_CS, gif,
  ], { stdio: 'inherit' });
  if (converted.error || converted.status !== 0) throw new Error(`ffmpeg no pudo convertir ${scene}.webm.`);

  const probe = capture('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', gif]);
  if (!probe.ok) throw new Error(`ffprobe no pudo leer ${scene}.gif.`);
  return { seconds: Number(probe.output), bytes: statSync(gif).size };
}

async function main() {
  const playwright = findPlaywright();
  const missing = await findMissing(playwright);
  if (missing.length) throw new Error(['No se puede grabar. Falta:', ...missing].join('\n- '));

  // Sin restos de una corrida anterior: lo que quede en la carpeta es de esta.
  rmSync(OUTPUT_DIR, { recursive: true, force: true });
  const recording = spawnSync(process.execPath, [playwright, 'test', '--project=video', '--workers=1'], {
    cwd: WEB_DIR, stdio: 'inherit',
  });
  if (recording.error || recording.status !== 0) {
    // Una grabación a medias no se publica.
    rmSync(OUTPUT_DIR, { recursive: true, force: true });
    throw new Error('Falló la grabación; no se generaron los GIF.');
  }

  const tooBig = [];
  for (const scene of SCENES) {
    const { seconds, bytes } = toGif(scene);
    console.log(`${scene}.gif: ${seconds.toFixed(1)} s, ${(bytes / 1024 / 1024).toFixed(2)} MB`);
    if (bytes > MAX_GIF_BYTES) tooBig.push(`${scene}.gif`);
  }
  if (tooBig.length) throw new Error(`Pasan de 5 MB: ${tooBig.join(', ')}.`);
  console.log(`Listo en ${OUTPUT_DIR}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
